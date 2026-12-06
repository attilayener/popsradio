// Laptop Opus talker: joins a Channel, takes the Floor, and sends a WAV or a test tone
// as codec 1 Frames (one 20 ms Opus packet each, docs/protocol.md "Codec 1"), in real
// time, then `end`. It tests any Radio's codec 1 playback without a second Radio
// talking, and without anyone speaking into a microphone (#55).
//
//   node test/opus-talker.mjs [--channel test] [--name Opus] [--wav test/fixtures/turns/tts-hello.wav]
//                             [--seconds 3] [--freq 440] [--drop 10,11,12]
//
//   --wav      a WAV to send (any rate; ffmpeg makes it 16 kHz mono). Without it, a tone
//   --drop     seq numbers to leave out, to check the receiver plays the gap as silence
//   BASE, TOKEN as for the tone talker (BASE=https://pops-api.chrisbarlow.nz for the live service)
//
// It needs ffmpeg with libopus. The settings are the spec's: 16 kHz mono, 20 ms, 24 kbit/s
// CBR, VoIP application, FEC and DTX off. It offers overline.v1. Exits 0 once its Turn has
// ended, 1 if denied or cut short, 2 if it can't join or encode.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { radio, frame, sleep, BASE, FRAME_MS, FRAME_SAMPLES } from "./radio.mjs";
import { toneSamples, frameCount, dueAt } from "./tone-talker.mjs";

export const CODEC_OPUS = 1;

/** The packets in an Ogg stream (RFC 3533), in order. */
export function oggPackets(buf) {
  const packets = [];
  let partial = [];
  for (let at = 0; at + 27 <= buf.length; ) {
    if (buf.toString("latin1", at, at + 4) !== "OggS") throw new Error(`no Ogg page at byte ${at}`);
    const segments = buf[at + 26];
    const table = buf.subarray(at + 27, at + 27 + segments);
    let body = at + 27 + segments;
    for (const len of table) {
      partial.push(buf.subarray(body, body + len));
      body += len;
      if (len < 255) { packets.push(Buffer.concat(partial)); partial = []; }
    }
    at = body;
  }
  return packets;
}

/** Ogg's CRC-32 (RFC 3533): polynomial 0x04c11db7, not reflected, starting from 0. */
const OGG_CRC = Array.from({ length: 256 }, (_, i) => {
  let r = i << 24;
  for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
  return r >>> 0;
});

function oggPage(packet, { granule, serial, page, flags }) {
  const lacing = [...Array(Math.floor(packet.length / 255)).fill(255), packet.length % 255];
  const head = Buffer.alloc(27 + lacing.length);
  head.write("OggS", 0, "latin1");
  head[5] = flags;
  head.writeBigInt64LE(BigInt(granule), 6);
  head.writeUInt32LE(serial, 14);
  head.writeUInt32LE(page, 18);
  head[26] = lacing.length;
  Buffer.from(lacing).copy(head, 27);
  const out = Buffer.concat([head, packet]);
  let crc = 0;
  for (const b of out) crc = ((crc << 8) ^ OGG_CRC[((crc >>> 24) ^ b) & 0xff]) >>> 0;
  out.writeUInt32LE(crc, 22);
  return out;
}

/**
 * An Ogg Opus stream (RFC 7845) of codec 1 packets, one page each, so ffmpeg can decode a
 * Turn heard off the wire: mono, 16 kHz input, no pre-skip. The reverse of oggPackets.
 */
export function oggOpus(packets) {
  const head = Buffer.alloc(19);
  head.write("OpusHead", 0, "latin1");
  head[8] = 1; // version
  head[9] = 1; // channels
  head.writeUInt32LE(16000, 12); // the input rate; pre-skip, gain and mapping stay 0
  const tags = Buffer.alloc(16);
  tags.write("OpusTags", 0, "latin1"); // no vendor string, no comments
  const serial = 0x0303;
  const pages = [oggPage(head, { granule: 0, serial, page: 0, flags: 2 }), oggPage(tags, { granule: 0, serial, page: 1, flags: 0 })];
  packets.forEach((p, i) =>
    pages.push(oggPage(Buffer.from(p), { granule: 960 * (i + 1), serial, page: i + 2, flags: i === packets.length - 1 ? 4 : 0 })),
  );
  return Buffer.concat(pages);
}

/** Codec 1 packets, in order, to 16 kHz samples, 320 a packet, through ffmpeg's libopus decoder. */
export function decode(packets) {
  if (!packets.length) return new Int16Array(0);
  const r = spawnSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-c:a", "libopus", "-f", "ogg", "-i", "pipe:0",
    "-ar", "16000", "-ac", "1", "-f", "s16le", "pipe:1",
  ], { input: oggOpus(packets), maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
  // Resampling from libopus's 48 kHz can leave the length a few samples off: make it exact.
  const out = new Int16Array(packets.length * FRAME_SAMPLES);
  const got = new Int16Array(Uint8Array.from(r.stdout).buffer, 0, Math.min(out.length, r.stdout.length >> 1));
  out.set(got);
  return out;
}

/** 20 ms Opus packets of `input` (a WAV path, or raw 16 kHz s16le samples), as the spec sets codec 1. */
export function encode(input) {
  const source = typeof input === "string" ? ["-i", input] : ["-f", "s16le", "-ar", "16000", "-ac", "1", "-i", "pipe:0"];
  const r = spawnSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", ...source,
    "-ar", "16000", "-ac", "1",
    "-c:a", "libopus", "-b:a", "24k", "-vbr", "off", "-frame_duration", "20",
    "-application", "voip", "-fec", "0", "-packet_loss", "0",
    "-f", "ogg", "pipe:1",
  ], { input: typeof input === "string" ? undefined : Buffer.from(input.buffer), maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
  // The first two packets are the OpusHead and OpusTags headers, which Overline doesn't send.
  return oggPackets(r.stdout).slice(2);
}

export function parseArgs(argv) {
  const opts = { channel: "test", name: "Opus", wav: null, seconds: 3, freq: 440, drop: [] };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, "");
    const value = argv[i + 1];
    if (!(key in opts) || value === undefined) throw new Error(`unknown or incomplete option ${argv[i]}`);
    if (key === "drop") opts.drop = value.split(",").map(Number);
    else if (typeof opts[key] === "number") {
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0) throw new Error(`--${key} needs a positive number, not ${value}`);
      opts[key] = n;
    } else opts[key] = value;
  }
  return opts;
}

export async function talk({ channel, name, wav, seconds, freq, drop }, log = console.log) {
  let packets;
  if (wav) packets = encode(wav);
  else {
    const n = frameCount(seconds);
    const pcm = new Int16Array(n * FRAME_SAMPLES);
    for (let seq = 0; seq < n; seq++) pcm.set(toneSamples(seq, freq), seq * FRAME_SAMPLES);
    packets = encode(pcm);
  }
  const sizes = packets.map((p) => p.length);
  log(`Encoded ${packets.length} Opus packets (${(packets.length * FRAME_MS) / 1000} s), ${Math.min(...sizes)} to ${Math.max(...sizes)} bytes each`);

  const r = radio(channel, name, { protocols: ["overline.v1"] });
  if (!(await r.opened)) { log(`Couldn't join #${channel} at ${BASE}: check BASE and TOKEN`); return 2; }
  const joined = await r.waitFor((m) => m.t === "joined", 5000);
  if (!joined) { log("No joined message"); await r.close(); return 2; }
  const you = joined.you;
  log(`Joined #${channel} at ${BASE} as ${name} (id ${you}), subprotocol ${r.ws.protocol || "none"}, joined v ${joined.v}`);

  r.send({ t: "floor" });
  const answer = await r.waitFor((m) => m.t === "granted" || m.t === "denied", 5000);
  if (answer?.t !== "granted") {
    log(answer ? `Denied: Member ${answer.who} holds the Floor` : "No answer to floor");
    await r.close();
    return 1;
  }
  const spurt = 0; // a fresh connection: our first Turn
  const skip = new Set(drop);
  const cutShort = () => r.got.find((m) => m.t === "end" && m.who === you);
  const start = performance.now();
  let sent = 0;
  for (let seq = 0; seq < packets.length && !cutShort(); seq++) {
    const wait = dueAt(start, seq) - performance.now();
    if (wait > 0) await sleep(wait);
    if (skip.has(seq)) continue;
    r.ws.send(frame(you, spurt, seq, packets[seq], CODEC_OPUS));
    sent++;
  }
  log(`Sent ${sent} codec 1 Frames${skip.size ? `, left out seq ${[...skip].join(",")}` : ""}`);
  if (cutShort()) { log(`The Turn was cut short: ${cutShort().reason}`); await r.close(); return 1; }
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
    console.error(`${e.message}\nUsage: node test/opus-talker.mjs [--channel test] [--name Opus] [--wav file.wav] [--seconds 3] [--freq 440] [--drop 10,11]`);
    process.exit(2);
  }
  process.exit(await talk(opts));
}
