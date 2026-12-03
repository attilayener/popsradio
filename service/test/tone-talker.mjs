// Laptop tone talker: joins a Channel, takes the Floor, and sends a 440 Hz tone as
// codec 0 Frames, one every 20 ms in real time, then `end`. It tests any Radio's
// playback without a second Radio talking (#41).
//
//   node test/tone-talker.mjs [--channel test] [--name Tone] [--seconds 3] [--freq 440]
//
//   BASE   the Channel service, default http://127.0.0.1:8787 (`wrangler dev`).
//          For the live service: BASE=https://pops-api.chrisbarlow.nz
//   TOKEN  the shared test token, default TEST_TOKEN from service/.dev.vars
//
// It exits 0 once its Turn has ended, 1 if the Floor is denied or the Turn is cut
// short, and 2 if it can't join.

import { fileURLToPath } from "node:url";
import { radio, pcmFrame, sleep, BASE, FRAME_MS, FRAME_SAMPLES, SAMPLE_RATE } from "./radio.mjs";

/** About a third of full scale: clearly heard, never clipped. */
export const TONE_LEVEL = 10000;

/** How many 20 ms Frames make `seconds` of tone. */
export const frameCount = (seconds) => Math.round((seconds * 1000) / FRAME_MS);

/** When Frame `seq` is due, counted from the start, so a late Frame doesn't push the rest back. */
export const dueAt = (start, seq) => start + seq * FRAME_MS;

/** The samples of Frame `seq`: one sine across the whole Turn, so Frames join without a click. */
export function toneSamples(seq, freq, level = TONE_LEVEL) {
  const out = new Int16Array(FRAME_SAMPLES);
  for (let i = 0; i < FRAME_SAMPLES; i++) {
    out[i] = Math.round(level * Math.sin((2 * Math.PI * freq * (seq * FRAME_SAMPLES + i)) / SAMPLE_RATE));
  }
  return out;
}

export function parseArgs(argv) {
  const opts = { channel: "test", name: "Tone", seconds: 3, freq: 440 };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, "");
    const value = argv[i + 1];
    if (!(key in opts) || value === undefined) throw new Error(`unknown or incomplete option ${argv[i]}`);
    if (typeof opts[key] === "number") {
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0) throw new Error(`--${key} needs a positive number, not ${value}`);
      opts[key] = n;
    } else opts[key] = value;
  }
  return opts;
}

/** Joins, sends one tone Turn, and returns an exit code. */
export async function talk({ channel, name, seconds, freq }, log = console.log) {
  const r = radio(channel, name);
  if (!(await r.opened)) {
    log(`Couldn't join #${channel} at ${BASE}: check BASE and TOKEN`);
    return 2;
  }
  const joined = await r.waitFor((m) => m.t === "joined", 5000);
  if (!joined) {
    log("No joined message");
    await r.close();
    return 2;
  }
  const you = joined.you;
  log(`Joined #${channel} at ${BASE} as ${name} (id ${you}), with ${joined.members.length - 1} other Member(s)`);

  r.send({ t: "floor" });
  const answer = await r.waitFor((m) => m.t === "granted" || m.t === "denied", 5000);
  if (answer?.t !== "granted") {
    log(answer ? `Denied: Member ${answer.who} holds the Floor` : "No answer to floor");
    await r.close();
    return 1;
  }

  // A fresh connection, so this is the Radio's first Turn: spurt 0.
  const spurt = 0;
  const frames = frameCount(seconds);
  log(`Granted. Sending ${frames} Frames of ${freq} Hz (${seconds} s), spurt ${spurt}`);
  const cutShort = () => r.got.find((m) => m.t === "end" && m.who === you);
  const start = performance.now();
  let worstLate = 0;
  let seq = 0;
  for (; seq < frames && !cutShort(); seq++) {
    const wait = dueAt(start, seq) - performance.now();
    if (wait > 0) await sleep(wait);
    worstLate = Math.max(worstLate, performance.now() - dueAt(start, seq));
    // TEMPORARY(hack day): raw codec 0 audio (16 kHz PCM). Opus (codec 1) replaces it in v0.2.
    r.ws.send(pcmFrame(you, spurt, seq, toneSamples(seq, freq)));
  }
  const took = (performance.now() - start) / 1000;
  log(`Sent ${seq} Frames, seq 0 to ${seq - 1}, over ${took.toFixed(2)} s. The latest Frame went ${worstLate.toFixed(1)} ms after it was due`);

  const early = cutShort();
  if (early) {
    log(`The Turn was cut short: end, reason ${early.reason}`);
    await r.close();
    return 1;
  }
  r.send({ t: "end" });
  const end = await r.waitFor((m) => m.t === "end" && m.who === you, 3000);
  log(end ? `Turn ended (reason ${end.reason})` : "No end came back");
  await r.close();
  return end?.reason === "end" ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`${e.message}\nUsage: node test/tone-talker.mjs [--channel test] [--name Tone] [--seconds 3] [--freq 440]`);
    process.exit(2);
  }
  process.exit(await talk(opts));
}
