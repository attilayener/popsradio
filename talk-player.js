// The browser Radio's Frame sink: plays heard Frames through the player worklet.
//
//   const ctx = new AudioContext();       // inside a tap: browsers need one before audio
//   const sink = createPlayer(ctx);       // give it to the Radio as its sink
//
// Frames that arrive before the worklet has loaded are dropped.

import { CODEC_PCM } from "./talk-wire.js";

export function createPlayer(ctx, { onStats = () => {} } = {}) {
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

  return {
    ready,
    frame({ codec, sender, spurt, seq, audio }) {
      if (!node || codec !== CODEC_PCM) return; // TEMPORARY(hack day): codec 0 only, until Opus
      const copy = audio.slice(); // its own buffer, so it can be handed over
      node.port.postMessage({ t: "frame", sender, spurt, seq, audio: copy }, [copy.buffer]);
    },
    end(who) {
      node?.port.postMessage({ t: "end", who });
    },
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
