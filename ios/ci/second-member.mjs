// A second scripted Member for the iOS simulator check (#299): joins a Channel by name,
// offering overline.v1, pings every 30 s, and stays on until it's killed.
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

const ws = new WebSocket(`${base}/channel/${channel}/ws?token=${encodeURIComponent(token)}&name=${encodeURIComponent(name)}`, ["overline.v1"]);
ws.addEventListener("open", () => {
  console.log(`${name} is on #${channel}`);
  setInterval(() => ws.send('{"t":"ping"}'), 30_000);
});
ws.addEventListener("message", (e) => {
  if (typeof e.data === "string" && !e.data.includes('"pong"')) console.log(`${name} heard ${e.data}`);
});
ws.addEventListener("close", (e) => {
  console.log(`${name} closed: ${e.code} ${e.reason}`);
  process.exit(1);
});
