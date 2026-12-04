// The browser Radio's player: an AudioWorklet that plays heard Frames on the audio
// clock, using the Playout (80 ms start, gaps as silence, 16 kHz resampled).
//
// Messages in:  { t: "frame", sender, spurt, seq, audio }  (audio: 640 bytes of codec 0)
//               { t: "end", who }      { t: "record", on }
// Messages out: { t: "stats", turns, frames, stalls, gaps, playing }  when they change
//               { t: "audio", samples }  while recording (for checking what was played)

import { Playout } from "./talk-playout.js";

class TalkPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.playout = new Playout(sampleRate);
    this.recording = false;
    this.last = "";
    this.port.onmessage = ({ data: m }) => {
      if (m.t === "frame") this.playout.push(m);
      else if (m.t === "end") this.playout.end(m.who);
      else if (m.t === "record") this.recording = m.on;
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0][0];
    out.set(this.playout.pull(out.length));
    if (this.recording) this.port.postMessage({ t: "audio", samples: out.slice() });
    const { turns, stalls, gaps } = this.playout.stats;
    const key = `${turns} ${stalls} ${gaps} ${this.playout.playing}`;
    if (key !== this.last) {
      this.last = key;
      this.port.postMessage({ t: "stats", ...this.playout.stats, playing: this.playout.playing });
    }
    return true;
  }
}

registerProcessor("talk-player", TalkPlayer);
