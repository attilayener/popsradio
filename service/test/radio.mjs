// The shared test Radio: a small protocol v0.1 Member (docs/protocol.md) for the
// smoke checks and the laptop tools (tone talker, recorder). It joins a Channel,
// keeps every control message and Frame it hears, and builds Frames.
//
//   import { radio, pcmFrame, readFrame } from "./radio.mjs";
//
//   const r = radio("test", "Laptop");             // BASE and TOKEN from the environment
//   if (!(await r.opened)) throw new Error("couldn't join");
//   const joined = await r.waitFor((m) => m.t === "joined");
//   r.send({ t: "floor" });
//   if (await r.waitFor((m) => m.t === "granted")) {
//     r.ws.send(pcmFrame(joined.you, 0, 0, new Int16Array(320)));   // 20 ms of silence
//     r.send({ t: "end" });
//   }
//   r.onFrame((bytes) => console.log(readFrame(bytes)));            // or read r.frames
//   await r.close();
//
// It pings every 30 s, as protocol v0.1 asks, so the Channel service doesn't drop it
// as silent. Pass `ping: false` for a Member that goes silent, or `ping: <ms>` for
// another interval.
//
// BASE defaults to `wrangler dev` (http://127.0.0.1:8787); set BASE=https://pops-api.chrisbarlow.nz
// for the live Channel service. TOKEN comes from $TOKEN, or TEST_TOKEN in service/.dev.vars.
// TEMPORARY(hack day): the shared test token, sent in the URL.

import { readFileSync } from "node:fs";
import { writeHeader, readHeader, HEADER_BYTES } from "../src/frame.ts";

export { writeHeader, readHeader, HEADER_BYTES };

export const BASE = (process.env.BASE ?? "http://127.0.0.1:8787").replace(/\/$/, "");
export const TOKEN = process.env.TOKEN ?? devToken();

function devToken() {
  try {
    return readFileSync(new URL("../.dev.vars", import.meta.url), "utf8").match(/^TEST_TOKEN=(.*)$/m)?.[1];
  } catch {
    return undefined;
  }
}

/**
 * Makes a Channel through the admin API (#203), as a check needs one before a Radio
 * can join it. Returns its reference. Throws with the reason if the API refuses: it is
 * on only under `wrangler dev` with ADMIN_PLACEHOLDER=on, and needs the test token.
 */
export async function makeChannel(name, { base = BASE, token = TOKEN } = {}) {
  const res = await fetch(`${base}/admin/channels?token=${encodeURIComponent(token ?? "")}`, {
    method: "POST",
    body: JSON.stringify({ name }),
    headers: { "Content-Type": "application/json" },
  });
  if (res.status !== 201) {
    throw new Error(`couldn't make Channel ${name} through the admin API (HTTP ${res.status}): it needs wrangler dev with --var ADMIN_PLACEHOLDER:on, and the test token`);
  }
  return (await res.json()).ref;
}

/** Archives and deletes a Channel that makeChannel made, with its Transcripts. */
export async function dropChannel(ref, { base = BASE, token = TOKEN } = {}) {
  const at = `${base}/admin/channels/${ref}?token=${encodeURIComponent(token ?? "")}`;
  await fetch(at, { method: "PATCH", body: JSON.stringify({ archived: true }), headers: { "Content-Type": "application/json" } });
  await fetch(at, { method: "DELETE" });
}

/** How often a Radio pings: every 30 s (protocol v0.1). */
export const PING_MS = 30_000;

// TEMPORARY(hack day): codec 0 is raw audio, 16 kHz mono signed 16-bit little-endian.
export const CODEC_PCM = 0;
export const SAMPLE_RATE = 16000;
export const FRAME_MS = 20;
export const FRAME_SAMPLES = 320;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const hex = (b) => [...new Uint8Array(b.buffer ?? b, b.byteOffset ?? 0, b.byteLength)].map((x) => x.toString(16).padStart(2, "0")).join(" ");

/**
 * A Frame: the 8-byte header, then `audio`, which is either a length (filled with
 * recognisable bytes, as the smoke checks use) or the payload bytes themselves.
 */
export function frame(sender, spurt, seq, audio = 640, codec = CODEC_PCM) {
  const payload = typeof audio === "number" ? null : new Uint8Array(audio.buffer ?? audio, audio.byteOffset ?? 0, audio.byteLength);
  const f = new Uint8Array(HEADER_BYTES + (payload ? payload.byteLength : audio));
  f.set(writeHeader({ codec, sender, spurt, seq }));
  if (payload) f.set(payload, HEADER_BYTES);
  else for (let i = HEADER_BYTES; i < f.length; i++) f[i] = (seq * 7 + i) & 0xff;
  return f;
}

/** A codec 0 Frame from 16-bit samples (320 for 20 ms), written little-endian. */
export function pcmFrame(sender, spurt, seq, samples) {
  const payload = new Uint8Array(samples.length * 2);
  const v = new DataView(payload.buffer);
  samples.forEach((s, i) => v.setInt16(i * 2, s, true));
  return frame(sender, spurt, seq, payload);
}

/** Reads a heard Frame: its header plus, for codec 0, its samples. Null if a decoder must reject it. */
export function readFrame(bytes) {
  const u8 = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const h = readHeader(u8.slice().buffer);
  if (!h) return null;
  const n = (u8.byteLength - HEADER_BYTES) >> 1;
  const v = new DataView(u8.buffer, u8.byteOffset + HEADER_BYTES, n * 2);
  const samples = new Int16Array(n);
  for (let i = 0; i < n; i++) samples[i] = v.getInt16(i * 2, true);
  return { ...h, samples };
}

/**
 * A test Radio: connects and records everything it receives in `got` (control
 * messages) and `frames` (binary Frames, as ArrayBuffers). `onControl` and
 * `onFrame` add listeners for tools that handle each message as it comes.
 * Pass `keep: false` for a long-running tool that doesn't want them kept.
 * It sends `{"t":"ping"}` every `ping` ms (30 s, as the protocol asks); `ping: false` never pings.
 * `protocols` is the Sec-WebSocket-Protocol offer, such as ["overline.v1"] (RFC 0001);
 * left out, it offers none, as today's Radios do. `ws.protocol` is what the service chose.
 * `url` joins there instead of by name, such as a signed join by reference (RFC 0004).
 */
export function radio(channel, name, { base = BASE, token = TOKEN, keep = true, ping = PING_MS, protocols, url: given } = {}) {
  const wsBase = base.replace(/\/$/, "").replace(/^http/, "ws");
  const url = given?.replace(/^http/, "ws") ?? `${wsBase}/channel/${channel}/ws?token=${encodeURIComponent(token ?? "")}&name=${encodeURIComponent(name)}`;
  const ws = new WebSocket(url, protocols);
  ws.binaryType = "arraybuffer";
  const controlListeners = [];
  const frameListeners = [];
  const r = { ws, name, got: [], frames: [] };
  ws.addEventListener("message", (e) => {
    if (typeof e.data === "string") {
      const m = JSON.parse(e.data);
      if (keep) r.got.push(m);
      for (const fn of controlListeners) fn(m);
    } else {
      if (keep) r.frames.push(e.data);
      for (const fn of frameListeners) fn(e.data);
    }
  });
  r.opened = new Promise((ok) => {
    ws.addEventListener("open", () => ok(true));
    ws.addEventListener("error", () => ok(false));
    ws.addEventListener("close", () => ok(false));
  });
  r.closed = new Promise((ok) => ws.addEventListener("close", () => ok()));
  if (ping) {
    ws.addEventListener("open", () => {
      const timer = setInterval(() => ws.readyState === 1 && ws.send('{"t":"ping"}'), ping);
      timer.unref?.();
      ws.addEventListener("close", () => clearInterval(timer));
    });
  }
  r.onControl = (fn) => controlListeners.push(fn);
  r.onFrame = (fn) => frameListeners.push(fn);
  r.send = (m) => ws.send(typeof m === "string" ? m : JSON.stringify(m));
  r.waitFor = async (pred, ms = 3000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) {
      const hit = r.got.find(pred);
      if (hit) return hit;
    }
    return null;
  };
  // Close with 1000, as the R1 does: a close with no code reaches the service as
  // 1005, which it can't echo back, so the close would wait 10 s and end in 1006.
  r.close = () => new Promise((ok) => (ws.readyState === 3 ? ok() : (ws.addEventListener("close", ok), ws.close(1000, "bye"))));
  return r;
}
