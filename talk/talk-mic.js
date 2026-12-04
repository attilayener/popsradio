// The browser Radio's Frame source: the microphone, through the mic worklet.
//
//   const mic = await openMic(ctx);   // on the Join tap, so pressing to talk has no delay
//   radio = new Radio({ ..., source: mic });
//
// source.start(push) is called when the talk button goes down, and push gets a
// 640-byte Frame every 20 ms until source.stop(). Pre-roll is kept by the Turn.
// If the microphone can't be opened, openMic rejects and the page says so.

export async function openMic(ctx, { raw = false } = {}) {
  // The browser's voice processing suits speech. raw turns it off, for checks with
  // test tones, which noise suppression and gain control would squash.
  const voice = !raw;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: voice, noiseSuppression: voice, autoGainControl: voice },
  });
  await ctx.audioWorklet.addModule(new URL("./talk-mic-worklet.js", import.meta.url));
  const input = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, "talk-mic", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
  // The worklet outputs nothing, but is connected so the browser keeps running it.
  input.connect(node).connect(ctx.destination);
  let push = null;
  node.port.onmessage = ({ data: m }) => {
    if (m.t === "frame" && push) push(new Uint8Array(m.pcm));
  };
  const track = stream.getAudioTracks()[0];
  return {
    label: track?.label ?? "microphone",
    start(p) {
      push = p;
      node.port.postMessage({ t: "on" });
    },
    stop() {
      push = null;
      node.port.postMessage({ t: "off" });
    },
    close() {
      this.stop();
      stream.getTracks().forEach((t) => t.stop());
      node.disconnect();
      input.disconnect();
    },
  };
}
