// Transcripts on the browser Radio, as docs/protocol.md's "Transcripts" sets out.
//
// When our own Turn ends, the page sends it (the Frames it sent, Pre-roll included)
// as a WAV to the Channel service's /transcribe, naming the Channel, who we are and
// the spurt. The service transcribes it once and sends a `transcript` to every
// Member, us included. Heard Turns are not sent: their Talker does it. While the
// Channel is Private, no Turn is sent (protocol, "Private").
//
// The service keeps every Transcript. A Radio coming on the Channel gets the last 20
// in `transcripts`, and the page asks /transcripts for older ones, 20 at a time.

import { PCM_BYTES, SAMPLE_RATE } from "./talk-wire.js";
import { AccountIsClosed } from "./talk-closed.js";

/** 62 s of 20 ms Frames: the most /transcribe takes (a 60 s Turn, plus Pre-roll). */
export const MAX_TURN_FRAMES = 3100;

/** A 16 kHz mono 16-bit WAV of the given little-endian sample bytes. */
export function wav(bytes) {
  const out = new Uint8Array(44 + bytes.byteLength);
  const v = new DataView(out.buffer);
  const text = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + bytes.byteLength, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, SAMPLE_RATE, true);
  v.setUint32(28, SAMPLE_RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, bytes.byteLength, true);
  out.set(bytes, 44);
  return out;
}

/** Our own Turn's sent Frames (640 bytes each, in seq order) as one WAV, at most 62 s. */
export function turnWav(frames) {
  const kept = frames.slice(0, MAX_TURN_FRAMES);
  const bytes = new Uint8Array(kept.length * PCM_BYTES);
  kept.forEach((pcm, i) => bytes.set(pcm.subarray(0, PCM_BYTES), i * PCM_BYTES));
  return wav(bytes);
}

/** /transcribe on the service; with { channel, who, spurt } its transcript goes to the Channel. */
export function transcribeUrl(base, token, turn) {
  // TEMPORARY(hack day): the shared test token, as on the Channel route.
  let url = `${base.replace(/\/+$/, "")}/transcribe?token=${encodeURIComponent(token)}`;
  if (turn) url += `&channel=${encodeURIComponent(turn.channel)}&who=${turn.who}&spurt=${turn.spurt}`;
  return url;
}

/** /transcribe refused the Turn because the Account's Transcripts are paused until `resumes` (ms since 1970). */
export class TranscriptsPaused extends Error {
  constructor(resumes) {
    super("Transcripts paused");
    this.resumes = resumes;
  }
}

/** Sends our own ended Turn ({ who, spurt, frames }) for its Transcript, and returns the text. */
export function sendTurn(base, token, channel, { who, spurt, frames }, fetchImpl = globalThis.fetch) {
  return postTurn(transcribeUrl(base, token, { channel, who, spurt }), turnWav(frames), fetchImpl);
}

/** An HTTP refusal, with its status, so a paired Radio can act on 404 and 410 (RFC 0004). */
export class Refused extends Error {
  constructor(status) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

/**
 * POSTs a Turn's WAV to a /transcribe URL already made (by name, or signed by reference),
 * and returns the text.
 */
export async function postTurn(url, wav, fetchImpl = globalThis.fetch) {
  const r = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav });
  if (r.status === 409) return ""; // the Channel went Private as this was sent: no Transcript, no error
  if (r.status === 429) {
    // The Account's quota is used up (protocol, "Transcripts Paused"). Never sent again.
    const { error, resumes } = await r.json().catch(() => ({}));
    if (error === "Transcripts paused" && Number.isFinite(resumes)) throw new TranscriptsPaused(resumes);
  }
  closedCheck(r); // never sent again: the Turn goes without a Transcript
  if (!r.ok) throw new Refused(r.status);
  const { text } = await r.json();
  return (text ?? "").trim();
}

/**
 * The entries of a `transcripts` message or a /transcripts answer, oldest first as sent:
 * { who, spurt, name, text, at }. `name` is the Talker's name at the time, which is not
 * who holds that sender id now. An entry without words or a time is left out.
 */
export function keptList(list) {
  return (Array.isArray(list) ? list : [])
    .filter((e) => typeof e?.text === "string" && Number.isFinite(e.at))
    .map(({ who, spurt, name, text, at }) => ({ who, spurt, name: name || "Someone", text: text.trim(), at }));
}

/** /transcripts on the service: the Channel's 20 Transcripts before the time `before`. */
export function transcriptsUrl(base, token, channel, before) {
  // TEMPORARY(hack day): the shared test token, as on the Channel route.
  return `${base.replace(/\/+$/, "")}/transcripts?token=${encodeURIComponent(token)}&channel=${encodeURIComponent(channel)}&before=${before}`;
}

/** The Channel's Transcripts before `before`, up to 20, oldest first. An empty list means there are no more. */
export function olderTranscripts(base, token, channel, before, fetchImpl = globalThis.fetch) {
  return fetchOlder(transcriptsUrl(base, token, channel, before), fetchImpl);
}

/** The Transcripts from a /transcripts URL already made (by name, or signed by reference). */
export async function fetchOlder(url, fetchImpl = globalThis.fetch) {
  const r = await fetchImpl(url);
  closedCheck(r);
  if (!r.ok) throw new Refused(r.status);
  return keptList((await r.json()).list);
}

/** A 423 is the Account closed (RFC 0008): thrown with its Retry-After, so the page shows the line, not an error. */
function closedCheck(r) {
  if (r.status === 423) throw new AccountIsClosed(Number(r.headers?.get?.("retry-after")) || 0);
}
