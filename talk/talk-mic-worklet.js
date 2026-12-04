// The browser Radio's microphone: an AudioWorklet that turns the microphone into
// codec 0 Frames (talk-framer.js), and posts them only while the talk button is down.
//
// Messages in:  { t: "on" }  the button went down: a new Turn, from a clean Frame
//               { t: "off" } the button came up
// Messages out: { t: "frame", pcm }  640 bytes, 20 ms

import { Framer } from "./talk-framer.js";

class TalkMic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.framer = new Framer(sampleRate);
    this.on = false;
    this.port.onmessage = ({ data: m }) => {
      if (m.t === "on") { this.framer.reset(); this.on = true; }
      else if (m.t === "off") this.on = false;
    };
  }

  process(inputs) {
    const ch = inputs[0]?.[0];
    if (this.on && ch) {
      for (const pcm of this.framer.push(ch)) this.port.postMessage({ t: "frame", pcm }, [pcm.buffer]);
    }
    return true;
  }
}

registerProcessor("talk-mic", TalkMic);
