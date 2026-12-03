// Transcripts on the browser Radio: collect each heard Turn, and when it ends,
// send it as a WAV to the Channel service's /transcribe endpoint.
//
// Only a listening page asks, and only with its "Show Transcripts" switch on (off
// by default), so nobody's voice goes to transcription unless a listener asks.

import { CODEC_PCM, FRAME_SAMPLES, PCM_BYTES, SAMPLE_RATE } from "./talk-wire.js";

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

/** Keeps the Frames of the Turn being heard; end(who) gives it back as a WAV. */
export class TurnCollector {
  constructor() {
    this.turn = null;
  }

  frame({ codec, sender, spurt, seq, audio }) {
    // TEMPORARY(hack day): codec 0 only, and only whole 20 ms Frames.
    if (codec !== CODEC_PCM || audio.byteLength !== PCM_BYTES) return;
    if (!this.turn || this.turn.sender !== sender || this.turn.spurt !== spurt) {
      // From the first seq heard: switched on mid-Turn, the WAV starts there.
      this.turn = { sender, spurt, base: seq, frames: new Map() };
    }
    if (seq < this.turn.base) return;
    this.turn.frames.set(seq - this.turn.base, audio.slice());
  }

  /**
   * The finished Turn from `who` as { sender, spurt, frames, seconds, wav }, or null.
   * end(null) is a dropped connection: the half-heard Turn is thrown away.
   */
  end(who) {
    const t = this.turn;
    if (who == null) { this.turn = null; return null; }
    if (!t || t.sender !== who || !t.frames.size) return null;
    this.turn = null;
    const count = Math.max(...t.frames.keys()) + 1;
    const bytes = new Uint8Array(count * PCM_BYTES); // gaps stay silent
    for (const [i, a] of t.frames) bytes.set(a, i * PCM_BYTES);
    return { sender: t.sender, spurt: t.spurt, frames: t.frames.size, seconds: (count * FRAME_SAMPLES) / SAMPLE_RATE, wav: wav(bytes) };
  }
}

export function transcribeUrl(base, token) {
  // TEMPORARY(hack day): the shared test token, as on the Channel route.
  return `${base.replace(/\/+$/, "")}/transcribe?token=${encodeURIComponent(token)}`;
}

/** Sends one Turn's WAV for transcription and returns its text. */
export async function transcribe(base, token, wavBytes) {
  const r = await fetch(transcribeUrl(base, token), { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wavBytes });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const { text } = await r.json();
  return (text ?? "").trim();
}
