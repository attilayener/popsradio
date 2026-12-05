// A second scripted Member for the iOS simulator checks (#299, #300): joins a Channel by name,
// offering overline.v1, pings every 30 s, and stays on until it's killed. It counts the Frames
// of each Turn it hears, and logs them at the Turn's `end`:
//
//   Nana heard a Turn from id 2, spurt 0: 145 Frames, seq 0 to 144, codec 0
//
//   BASE=http://127.0.0.1:8787 TOKEN=... node ios/ci/second-member.mjs <channel> <name>
//
// TEMPORARY(hack day): the shared test token, sent in the URL. Needs Node 22's WebSocket.
const [channel, name] = process.argv.slice(2);
const base = (process.env.BASE ?? "http://127.0.0.1:8787").replace(/\/$/, "").replace(/^http/, "ws");
const token = process.env.TOKEN ?? "";
if (!channel || !name) {
  console.error("usage: node second-member.mjs <channel> <name>");
  process.exit(2);
}

/** Turns being heard, by sender id: { spurt, frames, first, last, codecs }. */
const turns = new Map();

const ws = new WebSocket(`${base}/channel/${channel}/ws?token=${encodeURIComponent(token)}&name=${encodeURIComponent(name)}`, ["overline.v1"]);
ws.binaryType = "arraybuffer";
ws.addEventListener("open", () => {
  console.log(`${name} is on #${channel}`);
  setInterval(() => ws.send('{"t":"ping"}'), 30_000);
});
ws.addEventListener("message", (e) => {
  if (typeof e.data !== "string") return frame(new DataView(e.data));
  if (e.data.includes('"pong"')) return;
  console.log(`${name} heard ${e.data}`);
  const m = JSON.parse(e.data);
  if (m.t === "end") report(m.who);
});
ws.addEventListener("close", (e) => {
  console.log(`${name} closed: ${e.code} ${e.reason}`);
  process.exit(1);
});

function frame(v) {
  if (v.byteLength < 8) return;
  const codec = v.getUint8(1), sender = v.getUint16(2), spurt = v.getUint16(4), seq = v.getUint16(6);
  let t = turns.get(sender);
  if (t && t.spurt !== spurt) report(sender);
  t = turns.get(sender) ?? { spurt, frames: 0, first: seq, last: seq, codecs: new Set() };
  t.frames++;
  t.last = seq;
  t.codecs.add(codec);
  turns.set(sender, t);
}

function report(sender) {
  const t = turns.get(sender);
  if (!t) return;
  turns.delete(sender);
  console.log(`${name} heard a Turn from id ${sender}, spurt ${t.spurt}: ${t.frames} Frames, seq ${t.first} to ${t.last}, codec ${[...t.codecs].join(",")}`);
}
