// Codec 1 (Opus) on the browser Radio: docs/protocol.md "Codecs" and "Codec 1",
// RFC 0002. Pure: the WebCodecs encoder and decoder are handed in (talk-opus.js),
// so node --test can check this with fakes.
//
// Receiving: a Receiver sits between the Radio and the player. Codec 0 Frames pass
// through; codec 1 Frames are decoded to the same 16 kHz PCM, with a fresh decoder
// for each Turn. Decoding is asynchronous, so everything (Frames of either codec, and
// each Turn's end) leaves in the order it came.
//
// Sending: codecSource wraps the microphone. Each press it asks which codec to send.
// For codec 1 it starts a fresh encoder and pushes { codec: 1, audio: packet, pcm }
// for each 20 ms; the Turn holds those as Pre-roll and sends them, and keeps the PCM
// for the Transcript. For codec 0 it pushes the PCM as before.

import { SAMPLE_RATE, FRAME_SAMPLES, PCM_BYTES, CODEC_PCM } from "./talk-wire.js";

export const CODEC_OPUS = 1;

/** The decoder settings: Opus packets carry no rate, so ask for 16 kHz mono, the player's input. */
export const OPUS_DECODER_CONFIG = { codec: "opus", sampleRate: SAMPLE_RATE, numberOfChannels: 1 };

/** The encoder settings, from the spec's codec 1 table. */
export const OPUS_ENCODER_CONFIG = {
  codec: "opus",
  sampleRate: SAMPLE_RATE, // 16 kHz in, so wideband
  numberOfChannels: 1,
  bitrate: 24_000,
  bitrateMode: "constant", // CBR: every Frame the same size
  opus: {
    format: "opus", // raw packets, no Ogg
    frameDuration: 20_000, // µs: one packet per Frame
    application: "voip",
    complexity: 10,
    useinbandfec: false,
    usedtx: false, // MUST be off: a Frame every 20 ms while the button is held
    packetlossperc: 0,
  },
};

/**
 * Which codec this Radio sends, from the page's ?codec= and the value remembered in
 * localStorage. Codec 0 unless switched to 1. ?codec=0 or ?codec=1 is remembered
 * (save), so it holds on later visits until switched back.
 */
export function chooseSendCodec(param, stored) {
  if (param === "0" || param === "1") return { codec: Number(param), save: param };
  return { codec: stored === "1" ? CODEC_OPUS : CODEC_PCM, save: null };
}

/** Decoded float samples at `rate` to one 640-byte Frame of 16 kHz 16-bit PCM, as codec 0 carries. */
export function toPcm16(samples, rate) {
  const out = new Uint8Array(PCM_BYTES);
  const v = new DataView(out.buffer);
  const step = rate / SAMPLE_RATE;
  for (let i = 0; i < FRAME_SAMPLES; i++) {
    const at = i * step;
    const i0 = Math.floor(at);
    const a = samples[i0] ?? 0;
    const b = samples[i0 + 1] ?? a;
    const s = a + (b - a) * (at - i0);
    v.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(s * 32768))), true);
  }
  return out;
}

/**
 * Heard Frames in, the player's codec 0 Frames and ends out, in order.
 *
 *   new Receiver({ out: { frame, end }, makeDecoder, onUnsupported })
 *
 * makeDecoder(output, error) gives { decode(seq, bytes), flush(), close() }, calling
 * output(seq, floats, rate) for each decoded packet, in order, and error() when it
 * rejects one. null means this browser can't decode Opus: codec 1 Frames are then
 * dropped and onUnsupported is called once.
 */
export class Receiver {
  constructor({ out, makeDecoder, onUnsupported = () => {} }) {
    Object.assign(this, { out, makeDecoder, onUnsupported });
    this.queue = []; // { f, pcm } or { end: who } or { f, gen, pending }, in arrival order
    this.decoder = null; // { d, gen, sender, spurt }
    this.gen = 0;
    this.told = false;
  }

  frame(f) {
    if (f.codec === CODEC_PCM) {
      this.queue.push({ f, pcm: f.audio });
    } else if (f.codec === CODEC_OPUS) {
      if (!this.makeDecoder) {
        if (!this.told) {
          this.told = true;
          this.onUnsupported();
        }
        return;
      }
      const dec = this.#decoderFor(f);
      this.queue.push({ f, gen: dec.gen, pending: true });
      dec.d.decode(f.seq, f.audio);
    } else {
      return; // an unknown codec: dropped
    }
    this.#drain();
  }

  end(who) {
    this.queue.push({ end: who });
    // A packet the decoder never gives back must not hold up what follows: once
    // it has given back all it will, anything still pending is dropped.
    const dec = this.decoder;
    if (dec && this.queue.some((e) => e.pending && e.gen === dec.gen)) {
      Promise.resolve(dec.d.flush?.()).catch(() => {}).then(() => this.#dropPending(dec.gen));
    }
    this.#drain();
  }

  /** The decoder for this Frame's Turn: a fresh one whenever sender or spurt changes (or after an error). */
  #decoderFor({ sender, spurt }) {
    const cur = this.decoder;
    if (cur && cur.sender === sender && cur.spurt === spurt) return cur;
    if (cur) this.#retire(cur);
    const gen = ++this.gen;
    const d = this.makeDecoder(
      (seq, samples, rate) => this.#decoded(gen, seq, samples, rate),
      () => this.#failed(gen),
    );
    return (this.decoder = { d, gen, sender, spurt });
  }

  /** The last Turn's decoder: let it give back what it holds, then close it. */
  #retire(dec) {
    const close = () => {
      try { dec.d.close(); } catch {}
      this.#dropPending(dec.gen);
    };
    Promise.resolve(dec.d.flush?.()).catch(() => {}).then(close);
  }

  #decoded(gen, seq, samples, rate) {
    // Outputs come in decode order; anything of this decoder still pending before
    // this seq was swallowed, so it is dropped.
    for (const e of this.queue) {
      if (!e.pending || e.gen !== gen) continue;
      e.pending = false;
      if (e.f.seq === seq) {
        e.pcm = toPcm16(samples, rate);
        break;
      }
    }
    this.#drain();
  }

  /** The decoder rejected a packet and closed: drop what it held. The next Frame gets a new one. */
  #failed(gen) {
    if (this.decoder?.gen === gen) this.decoder = null;
    this.#dropPending(gen);
  }

  #dropPending(gen) {
    for (const e of this.queue) if (e.pending && e.gen === gen) e.pending = false;
    this.#drain();
  }

  #drain() {
    while (this.queue.length && !this.queue[0].pending) {
      const e = this.queue.shift();
      if ("end" in e) this.out.end(e.end);
      else if (e.pcm) this.out.frame({ ...e.f, codec: CODEC_PCM, audio: e.pcm });
    }
  }
}

/**
 * The microphone, sending the codec chosen at each press.
 *
 *   codecSource(mic, { codec: () => 0 or 1, makeEncoder })
 *
 * makeEncoder(onPacket, onError) gives { encode(pcm), flush(), close() }, calling
 * onPacket with one Opus packet per 20 ms of PCM, in order. null means this browser
 * can't encode Opus: codec 0 is sent instead.
 *
 * stop() drops whatever the encoder still holds (denied, a drop). finish(), for the
 * button coming up, stops the microphone at once but lets the encoder give back
 * the last packets first; it returns a promise for that, or null for codec 0.
 */
export const FINISH_MS = 250; // the most a let-go waits for the encoder's last packets

export function codecSource(mic, { codec, makeEncoder }) {
  let enc = null; // this Turn's encoder: its packets are pushed
  let warned = false;
  const close = (e) => {
    try { e?.close(); } catch {}
  };
  return {
    get label() { return mic.label; },
    start(push) {
      close(enc);
      enc = null;
      let sending = codec() === CODEC_OPUS ? CODEC_OPUS : CODEC_PCM;
      if (sending === CODEC_OPUS && !makeEncoder) {
        if (!warned) {
          warned = true;
          console.warn("talk: this browser can't encode Opus, so it sends codec 0");
        }
        sending = CODEC_PCM;
      }
      if (sending === CODEC_PCM) return mic.start(push);
      // Each Turn is its own Opus stream: a fresh encoder for each press.
      const waiting = []; // the PCM of each 20 ms the encoder hasn't given back yet
      let failed = false;
      const mine = makeEncoder(
        (packet) => {
          if (enc !== mine) return;
          const pcm = waiting.shift();
          if (pcm) push({ codec: CODEC_OPUS, audio: packet, pcm });
        },
        (e) => {
          if (enc !== mine || failed) return;
          // Carry on in codec 0 for the rest of the Turn rather than go quiet: every
          // Radio plays both, Frame by Frame.
          console.warn("talk: Opus encoder failed, sending codec 0 for the rest of this Turn:", e?.message ?? e);
          failed = true;
        },
      );
      enc = mine;
      mic.start((pcm) => {
        if (failed) return push(pcm);
        waiting.push(pcm);
        mine.encode(pcm);
      });
    },
    stop() {
      mic.stop();
      close(enc);
      enc = null;
    },
    finish() {
      mic.stop();
      const mine = enc;
      if (!mine) return null;
      let timer;
      const timeout = new Promise((res) => { timer = setTimeout(res, FINISH_MS); });
      // Until a new press replaces it, the encoder's last packets still go to this Turn.
      return Promise.race([Promise.resolve(mine.flush?.()).catch(() => {}), timeout]).then(() => {
        clearTimeout(timer);
        if (enc === mine) enc = null;
        close(mine);
      });
    },
    close() {
      this.stop();
      mic.close?.();
    },
  };
}
