// A scripted Member that flips a Channel's Private mode for the iOS simulator checks (#305):
// joins by name, sends {"t":"private","on":...}, waits for the service's `private` back, and
// leaves. If the Channel is already in that mode it leaves at once, since the service sends
// nothing for a flip that changes nothing.
//
//   BASE=http://127.0.0.1:8787 TOKEN=... node ios/ci/flip-private.mjs <channel> <name> on|off
//
// TEMPORARY(hack day): the shared test token, sent in the URL. Needs Node 22's WebSocket.
const [channel, name, mode] = process.argv.slice(2);
const base = (process.env.BASE ?? "http://127.0.0.1:8787").replace(/\/$/, "").replace(/^http/, "ws");
const token = process.env.TOKEN ?? "";
if (!channel || !name || !["on", "off"].includes(mode)) {
  console.error("usage: node flip-private.mjs <channel> <name> on|off");
  process.exit(2);
}
const on = mode === "on";

setTimeout(() => {
  console.error(`${name}: no private back within 10 s`);
  process.exit(1);
}, 10_000);

const ws = new WebSocket(`${base}/channel/${channel}/ws?token=${encodeURIComponent(token)}&name=${encodeURIComponent(name)}`, ["overline.v1"]);
ws.addEventListener("message", (e) => {
  if (typeof e.data !== "string") return;
  const m = JSON.parse(e.data);
  if (m.t === "joined") {
    console.log(`${name} joined #${channel}; it was ${m.private ? "Private" : "Transcribe"}`);
    if (m.private === on) {
      ws.close(1000);
      process.exit(0);
    }
    ws.send(JSON.stringify({ t: "private", on }));
  } else if (m.t === "private") {
    console.log(`${name} heard ${e.data}`);
    if (m.on === on) {
      ws.close(1000);
      process.exit(0);
    }
  }
});
ws.addEventListener("close", (e) => {
  console.error(`${name} closed: ${e.code} ${e.reason}`);
  process.exit(1);
});
