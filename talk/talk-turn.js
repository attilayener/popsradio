// One Turn on the browser Radio: the Floor and Pre-roll, as protocol v0.1 sets out.
// Each method returns what to send, in order: control messages as objects, Frames as bytes.
//
//   press()    the talk button went down: send floor, start keeping Pre-roll
//   frame(x)   20 ms of captured audio: held as Pre-roll, or sent live. x is 640 bytes of
//              PCM for codec 0, or { codec: 1, audio: an Opus packet, pcm } (talk-codec.js)
//   granted()  the Pre-roll from seq 0 (and end, if the button already came up)
//   denied()   throw the Pre-roll away
//   release()  the talk button came up: end, or wait for the answer to floor
//   ended()    the service ended our Turn (silence, limit)
//
// sent holds the 16 kHz PCM of every Frame this Turn sent, in seq order, for its
// Transcript, whatever codec carried it.

import { writeFrame, CODEC_PCM } from "./talk-wire.js";

export const PREROLL_FRAMES = 50; // 1 s

export class Turn {
  constructor(sender) {
    this.sender = sender;
    this.spurt = -1;
    this.state = "idle"; // idle | asking | talking | released (asked, button up) | done
    this.seq = 0;
    this.preroll = [];
    this.sent = [];
    this.wasEarlyRelease = false;
  }

  press() {
    this.spurt = (this.spurt + 1) & 0xffff; // one more each time we send floor
    this.seq = 0;
    this.preroll = [];
    this.sent = [];
    this.wasEarlyRelease = false;
    this.state = "asking";
    return [{ t: "floor" }];
  }

  frame(x) {
    if (this.state === "asking") {
      this.preroll.push(x); // as encoded, in the codec it is sent in
      if (this.preroll.length > PREROLL_FRAMES) this.preroll.shift();
      return [];
    }
    if (this.state === "talking") return [this.#out(x)];
    return [];
  }

  granted() {
    if (this.state !== "asking" && this.state !== "released") return [];
    const out = this.preroll.map((p) => this.#out(p));
    this.preroll = [];
    if (this.state === "released") {
      this.state = "done";
      out.push({ t: "end" });
    } else {
      this.state = "talking";
    }
    return out;
  }

  denied() {
    this.preroll = [];
    if (this.state === "asking" || this.state === "released") this.state = "done";
    return [];
  }

  release() {
    if (this.state === "talking") {
      this.state = "done";
      return [{ t: "end" }];
    }
    if (this.state === "asking") {
      this.state = "released";
      this.wasEarlyRelease = true;
    }
    return [];
  }

  ended() {
    this.preroll = [];
    this.state = "done";
  }

  /** True while the button is down and the Turn hasn't finished. */
  get capturing() {
    return this.state === "asking" || this.state === "talking";
  }

  #out(x) {
    const { codec, audio, pcm } = x instanceof Uint8Array ? { codec: CODEC_PCM, audio: x, pcm: x } : x;
    this.sent.push(pcm);
    return writeFrame({ sender: this.sender, spurt: this.spurt, seq: this.seq++, codec }, audio);
  }
}
