// The browser's own Opus, through WebCodecs, in the shapes talk-codec.js takes.
//
//   const { makeDecoder, makeEncoder } = await opusCodecs();
//
// Each is null where this browser can't do it: WebCodecs is in Chrome and Edge 94+,
// Firefox 130+ on the desktop (not Firefox for Android) and Safari 26+, and Opus
// support within it is optional, so it is checked with isConfigSupported.

import { OPUS_DECODER_CONFIG, OPUS_ENCODER_CONFIG } from "./talk-codec.js";
import { SAMPLE_RATE, FRAME_SAMPLES, FRAME_MS } from "./talk-wire.js";

const US = FRAME_MS * 1000; // one Frame in µs, WebCodecs' time unit

async function supported(Kind, config) {
  if (typeof Kind === "undefined") return false;
  try {
    return (await Kind.isConfigSupported(config)).supported === true;
  } catch {
    return false;
  }
}

export async function opusCodecs() {
  const [dec, enc] = await Promise.all([
    supported(globalThis.AudioDecoder, OPUS_DECODER_CONFIG),
    supported(globalThis.AudioEncoder, OPUS_ENCODER_CONFIG),
  ]);
  return { makeDecoder: dec ? makeDecoder : null, makeEncoder: enc ? makeEncoder : null };
}

/** An Opus decoder for one Turn. Each packet's timestamp is its seq, so output can be matched to it. */
function makeDecoder(output, error) {
  const d = new AudioDecoder({
    output(data) {
      try {
        const samples = new Float32Array(data.numberOfFrames);
        data.copyTo(samples, { planeIndex: 0, format: "f32-planar" });
        output(Math.round(data.timestamp / US), samples, data.sampleRate);
      } finally {
        data.close();
      }
    },
    error, // the decoder rejected a packet, and has closed
  });
  d.configure(OPUS_DECODER_CONFIG);
  return {
    decode(seq, bytes) {
      if (d.state !== "configured") return;
      try {
        d.decode(new EncodedAudioChunk({ type: "key", timestamp: seq * US, data: bytes }));
      } catch (e) {
        error(e);
      }
    },
    flush: () => (d.state === "configured" ? d.flush() : Promise.resolve()),
    close: () => { if (d.state !== "closed") d.close(); },
  };
}

/** A fresh Opus encoder for one Turn: 640 bytes of 16 kHz PCM in, one packet out. */
function makeEncoder(onPacket, onError) {
  let n = 0;
  const e = new AudioEncoder({
    output(chunk) {
      const packet = new Uint8Array(chunk.byteLength);
      chunk.copyTo(packet);
      onPacket(packet);
    },
    error: onError,
  });
  e.configure(OPUS_ENCODER_CONFIG);
  return {
    encode(pcm) {
      if (e.state !== "configured") return;
      const data = new AudioData({
        format: "s16", sampleRate: SAMPLE_RATE, numberOfFrames: FRAME_SAMPLES, numberOfChannels: 1,
        timestamp: n++ * US, data: pcm,
      });
      try {
        e.encode(data);
      } catch (err) {
        onError(err);
      } finally {
        data.close();
      }
    },
    flush: () => (e.state === "configured" ? e.flush() : Promise.resolve()),
    close: () => { if (e.state !== "closed") e.close(); },
  };
}
