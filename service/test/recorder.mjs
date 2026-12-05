// Laptop recorder: joins a Channel as a listening Member and writes each Turn it
// hears to a WAV file (16 kHz, mono, 16-bit), named after the Talker and the
// spurt. Gaps in seq become silence, and each Turn's Frames, gaps and length are
// logged. It tests any Radio's capture without a second Radio listening (#42).
//
//   node test/recorder.mjs [--channel test] [--name Recorder] [--out ./recordings] [--turns N] [--opus decode]
//
//   --opus decode   decode codec 1 (Opus) Turns into the WAV too, with ffmpeg's libopus
//                   (#303). Without it, codec 1 Frames are skipped as before.
//
//   BASE   the Channel service, default http://127.0.0.1:8787 (`wrangler dev`).
//          For the live service: BASE=https://pops-api.chrisbarlow.nz
//   TOKEN  the shared test token, default TEST_TOKEN from service/.dev.vars
//
// Without --turns it records until Ctrl+C. With --turns N it exits 0 after N Turns.
// It exits 2 if it can't join, and 1 if the connection drops.

import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { radio, readFrame, sleep, BASE, CODEC_PCM, FRAME_MS, FRAME_SAMPLES, SAMPLE_RATE, HEADER_BYTES } from "./radio.mjs";
import { CODEC_OPUS, decode } from "./opus-talker.mjs";

export const PING_MS = 30_000;
export const PONG_TIMEOUT_MS = 10_000;

/**
 * Keeps the link alive as protocol v0.1 asks: `{"t":"ping"}` every 30 s, and if no
 * pong arrives within 10 s, the link is down. Call pong() on each pong, stop() at the end.
 */
export function keepAlive(send, onDown) {
  let waiting = null;
  const ping = setInterval(() => {
    send('{"t":"ping"}');
    clearTimeout(waiting);
    waiting = setTimeout(onDown, PONG_TIMEOUT_MS);
  }, PING_MS);
  return {
    pong: () => clearTimeout(waiting),
    stop: () => (clearInterval(ping), clearTimeout(waiting)),
  };
}

/** A WAV file of 16 kHz mono signed 16-bit samples. TEMPORARY(hack day): codec 0 only. */
export function wav(samples, rate = SAMPLE_RATE) {
  const out = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(out.buffer);
  const text = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => v.setInt16(44 + i * 2, s, true));
  return out;
}

/**
 * One Turn's audio from its Frames (a Map of seq to samples): each Frame at its
 * seq, silence for any seq that didn't arrive, and the gaps that were filled.
 */
export function assembleTurn(bySeq) {
  const last = Math.max(...bySeq.keys());
  const samples = new Int16Array((last + 1) * FRAME_SAMPLES);
  const gaps = [];
  for (let seq = 0; seq <= last; seq++) {
    const got = bySeq.get(seq);
    if (got) samples.set(got.subarray(0, FRAME_SAMPLES), seq * FRAME_SAMPLES);
    else if (gaps.at(-1)?.to === seq - 1) gaps.at(-1).to = seq;
    else gaps.push({ from: seq, to: seq });
  }
  return { samples, frames: bySeq.size, gaps, seconds: ((last + 1) * FRAME_MS) / 1000 };
}

export const fileName = (talker, spurt) => `${talker.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")}-spurt${spurt}.wav`;

/**
 * Splits what a listening Member hears into Turns. A Turn ends on `end` for its
 * Talker, or when a Frame with a new sender or spurt arrives, or on flush().
 * Feed it every control message and Frame; it calls onTurn with each finished Turn.
 */
export class Recorder {
  /** `decodeOpus`, if given, turns a Turn's codec 1 packets (in seq order) into 320 samples each. */
  constructor(onTurn, onSkip = () => {}, decodeOpus = null) {
    this.onTurn = onTurn;
    this.onSkip = onSkip;
    this.decodeOpus = decodeOpus;
    this.names = new Map();
    this.turn = null; // { sender, spurt, bySeq }
  }

  control(m) {
    if (m.t === "joined") for (const { id, name } of m.members ?? []) this.names.set(id, name);
    else if (m.t === "member" && m.present) this.names.set(m.id, m.name);
    else if (m.t === "end" && this.turn?.sender === m.who) this.finish(m.reason);
  }

  frame(bytes) {
    const f = readFrame(bytes);
    if (!f) return;
    const opus = f.codec === CODEC_OPUS && this.decodeOpus;
    // TEMPORARY(hack day): codec 0 (raw 16 kHz PCM) is written as it came, and codec 1 only
    // with --opus decode. Anything else would be noise, so it's left out and becomes silence.
    if (f.codec !== CODEC_PCM && !opus) {
      this.onSkip(`Skipped a codec ${f.codec} Frame (sender ${f.sender}, spurt ${f.spurt}, seq ${f.seq}): the recorder only writes codec 0`);
      return;
    }
    if (this.turn && (this.turn.sender !== f.sender || this.turn.spurt !== f.spurt)) this.finish(null);
    this.turn ??= { sender: f.sender, spurt: f.spurt, bySeq: new Map(), packets: new Map() };
    if (this.turn.bySeq.has(f.seq) || this.turn.packets.has(f.seq)) return;
    if (opus) {
      const u8 = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      this.turn.packets.set(f.seq, u8.slice(HEADER_BYTES));
    } else this.turn.bySeq.set(f.seq, f.samples);
  }

  flush() {
    if (this.turn) this.finish(null);
  }

  finish(reason) {
    const { sender, spurt, bySeq, packets } = this.turn;
    this.turn = null;
    // A Turn's codec 1 packets are one Opus stream: decoded together, in seq order, then
    // each 320 samples go back to their seq. A missing seq is silence, as for codec 0.
    const seqs = [...packets.keys()].sort((a, b) => a - b);
    let opus = 0;
    if (seqs.length) {
      const samples = this.decodeOpus(seqs.map((s) => packets.get(s)));
      seqs.forEach((s, i) => bySeq.set(s, samples.subarray(i * FRAME_SAMPLES, (i + 1) * FRAME_SAMPLES)));
      opus = seqs.length;
    }
    this.onTurn({ talker: this.names.get(sender) ?? `id ${sender}`, sender, spurt, reason, opus, ...assembleTurn(bySeq) });
  }
}

/** Peak and RMS level in dB below full scale, so a silent or clipped capture shows in the log. */
function levels(samples) {
  let peak = 0;
  let sum = 0;
  for (const s of samples) {
    peak = Math.max(peak, Math.abs(s));
    sum += s * s;
  }
  const db = (x) => (x > 0 ? (20 * Math.log10(x / 32768)).toFixed(1) : "-inf");
  return `peak ${db(peak)} dBFS, RMS ${db(Math.sqrt(sum / (samples.length || 1)))} dBFS`;
}

export function parseArgs(argv) {
  const opts = { channel: "test", name: "Recorder", out: "./recordings", turns: 0, opus: "skip" };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, "");
    const value = argv[i + 1];
    if (!(key in opts) || value === undefined) throw new Error(`unknown or incomplete option ${argv[i]}`);
    if (key === "turns") {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1) throw new Error(`--turns needs a whole number from 1, not ${value}`);
      opts.turns = n;
    } else if (key === "opus" && value !== "decode" && value !== "skip") {
      throw new Error(`--opus takes decode or skip, not ${value}`);
    } else opts[key] = value;
  }
  return opts;
}

/** Records until N Turns (or Ctrl+C), and returns an exit code. */
export async function record({ channel, name, out, turns, opus }, log = console.log) {
  mkdirSync(out, { recursive: true });
  const r = radio(channel, name, { keep: false });
  let written = 0;
  let done;
  const finished = new Promise((ok) => (done = ok));

  const rec = new Recorder((turn) => {
    let path = join(out, fileName(turn.talker, turn.spurt));
    for (let n = 2; existsSync(path); n++) path = join(out, fileName(turn.talker, turn.spurt).replace(/\.wav$/, `-${n}.wav`));
    writeFileSync(path, wav(turn.samples));
    const missing = turn.gaps.reduce((sum, g) => sum + g.to - g.from + 1, 0);
    log(
      `${turn.talker}, spurt ${turn.spurt}: ${turn.frames} Frames, ` +
        `${turn.gaps.length ? `${turn.gaps.length} gap(s), ${missing} Frame(s) missing` : "no gaps"}, ` +
        `${turn.seconds.toFixed(2)} s, ${levels(turn.samples)}${turn.opus ? `, ${turn.opus} codec 1 decoded` : ""}` +
        `${turn.reason ? `, ended (${turn.reason})` : ""} -> ${path}`,
    );
    for (const g of turn.gaps) {
      const n = g.to - g.from + 1;
      log(`  gap: seq ${g.from}${n > 1 ? ` to ${g.to}` : ""}, ${n * FRAME_MS} ms of silence`);
    }
    if (turns && ++written >= turns) done(0);
  }, log, opus === "decode" ? decode : null);

  r.onControl((m) => {
    rec.control(m);
    if (m.t === "joined") log(`Listening on #${channel} at ${BASE} as ${name} (id ${m.you}). Turns go to ${out}`);
    if (m.t === "talking") log(`${rec.names.get(m.who) ?? `id ${m.who}`} is talking...`);
    if (m.t === "member") log(`${m.name} ${m.present ? "joined" : "left"}`);
  });
  r.onFrame((bytes) => rec.frame(bytes));

  if (!(await r.opened)) {
    log(`Couldn't join #${channel} at ${BASE}: check BASE and TOKEN`);
    return 2;
  }
  let why = "The connection closed";
  const alive = keepAlive(
    (m) => r.send(m),
    () => {
      why = `The link is down: no pong within ${PONG_TIMEOUT_MS / 1000} s`;
      done(1);
    },
  );
  r.onControl((m) => m.t === "pong" && alive.pong());
  r.closed.then(() => done(1));
  process.once("SIGINT", () => done(0));

  const code = await finished;
  alive.stop();
  rec.flush();
  if (code === 1) log(why);
  await Promise.race([r.close(), sleep(2000)]); // a dead link may never answer the close
  return code;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`${e.message}\nUsage: node test/recorder.mjs [--channel test] [--name Recorder] [--out ./recordings] [--turns N] [--opus decode]`);
    process.exit(2);
  }
  process.exit(await record(opts));
}
