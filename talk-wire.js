// Protocol v0.1 (docs/protocol.md) for the browser Radio: the Frame header,
// the Channel URL and the reconnect delay. No DOM, so node --test can check it.

export const VERSION = 1;
/** The WebSocket subprotocol offered for VERSION (docs/protocol.md "Subprotocol"). */
export const SUBPROTOCOL = `overline.v${VERSION}`;

/**
 * The version a connection agreed, from the subprotocol the service answered:
 * VERSION for ours, null for none (then joined's v says), or undefined for one we
 * didn't offer, which fails the connection.
 */
export function agreedVersion(answered) {
  if (!answered) return null;
  return answered === SUBPROTOCOL ? VERSION : undefined;
}
export const CODEC_PCM = 0; // TEMPORARY(hack day): raw 16 kHz PCM until Opus (codec 1) is agreed
export const HEADER_BYTES = 8;
export const SAMPLE_RATE = 16000;
export const FRAME_SAMPLES = 320; // 20 ms
export const FRAME_MS = 20;
export const PCM_BYTES = FRAME_SAMPLES * 2;
export const FRAME_BYTES = HEADER_BYTES + PCM_BYTES;
export const MAX_FRAME_BYTES = 1500;
export const PING_MS = 30_000;
export const PONG_TIMEOUT_MS = 10_000;

/** A whole Frame: the 8-byte big-endian header, then the audio (silence if none is given). */
export function writeFrame({ sender, spurt, seq, codec = CODEC_PCM }, audio = new Uint8Array(PCM_BYTES)) {
  const f = new Uint8Array(HEADER_BYTES + audio.byteLength);
  const v = new DataView(f.buffer);
  v.setUint8(0, VERSION);
  v.setUint8(1, codec);
  v.setUint16(2, sender & 0xffff);
  v.setUint16(4, spurt & 0xffff);
  v.setUint16(6, seq & 0xffff);
  f.set(audio, HEADER_BYTES);
  return f;
}

/** Reads a heard Frame, or null for one a decoder must reject. */
export function readFrame(buf) {
  if (buf.byteLength < HEADER_BYTES || buf.byteLength > MAX_FRAME_BYTES) return null;
  const v = new DataView(buf);
  if (v.getUint8(0) !== VERSION) return null;
  return {
    codec: v.getUint8(1),
    sender: v.getUint16(2),
    spurt: v.getUint16(4),
    seq: v.getUint16(6),
    audio: new Uint8Array(buf, HEADER_BYTES),
  };
}

export const DEFAULT_BASE = "https://pops-api.chrisbarlow.nz";

/**
 * The service to connect to, from the page's ?base=. The token goes wherever this
 * points, so only our service (over TLS) or this laptop (for `wrangler dev`) is
 * accepted. Anything else gets the live service.
 */
export function safeBase(raw) {
  if (!raw) return DEFAULT_BASE;
  let u;
  try { u = new URL(raw); } catch { return DEFAULT_BASE; }
  if (u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) return DEFAULT_BASE;
  const live = u.hostname === "pops-api.chrisbarlow.nz" && !u.port && (u.protocol === "https:" || u.protocol === "wss:");
  const local = (u.hostname === "localhost" || u.hostname === "127.0.0.1") && (u.protocol === "http:" || u.protocol === "ws:");
  return live || local ? `${u.protocol}//${u.host}` : DEFAULT_BASE;
}

/** wss://host/channel/<channel>/ws?token=…&name=… from the service's https (or http) base. */
export function channelUrl(base, channel, token, name) {
  const ws = base.replace(/\/+$/, "").replace(/^http/, "ws");
  // TEMPORARY(hack day): the shared test token goes in the query, as protocol v0.1 says.
  return `${ws}/channel/${channel}/ws?token=${encodeURIComponent(token)}&name=${encodeURIComponent(name)}`;
}

/** Delay before reconnect attempt n (from 0): 1 s doubling to 30 s, plus up to 1 s of jitter. */
export function backoffMs(n, random = Math.random) {
  return Math.min(1000 * 2 ** n, 30_000) + Math.floor(random() * 1000);
}
