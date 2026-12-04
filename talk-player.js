// The browser Radio's Frame sink: plays heard Frames through the player worklet.
//
//   const ctx = new AudioContext();       // inside a tap: browsers need one before audio
//   const sink = createPlayer(ctx, { makeDecoder });  // give it to the Radio as its sink
//
// It plays codec 0 and codec 1 (Opus) Frames, whatever this Radio sends. Codec 1 is
// decoded here, on the page (WebCodecs isn't in worklets), by a Receiver that keeps
// Frames and ends in order; the worklet only ever gets 16 kHz PCM. makeDecoder is
// from talk-opus.js; null where this browser can't decode Opus, and then codec 1
// Frames are dropped and onUnsupported is called once.
// Frames that arrive before the worklet has loaded are dropped.

import { Receiver } from "./talk-codec.js";

export function createPlayer(ctx, { onStats = () => {}, makeDecoder = null, onUnsupported = () => {} } = {}) {
  let node = null;
  let recorded = null;
  const ready = ctx.audioWorklet.addModule(new URL("./talk-player-worklet.js", import.meta.url)).then(() => {
    node = new AudioWorkletNode(ctx, "talk-player", { numberOfInputs: 0, outputChannelCount: [1] });
    node.port.onmessage = ({ data: m }) => {
      if (m.t === "stats") onStats(m);
      else if (m.t === "audio" && recorded) recorded.push(m.samples);
    };
    node.connect(ctx.destination);
  });

  const receiver = new Receiver({
    out: {
      frame({ sender, spurt, seq, audio }) {
        if (!node) return;
        const copy = audio.slice(); // its own buffer, so it can be handed over
        node.port.postMessage({ t: "frame", sender, spurt, seq, audio: copy }, [copy.buffer]);
      },
      end: (who) => node?.port.postMessage({ t: "end", who }),
    },
    makeDecoder,
    onUnsupported,
  });

  return {
    ready,
    frame: (f) => receiver.frame(f),
    end: (who) => receiver.end(who),
    /** For checking: keep a copy of everything played, until stopRecording(). */
    startRecording() {
      recorded = [];
      node?.port.postMessage({ t: "record", on: true });
    },
    stopRecording() {
      node?.port.postMessage({ t: "record", on: false });
      const blocks = recorded ?? [];
      recorded = null;
      const out = new Float32Array(blocks.reduce((n, b) => n + b.length, 0));
      let at = 0;
      for (const b of blocks) out.set(b, at), (at += b.length);
      return out;
    },
  };
}
