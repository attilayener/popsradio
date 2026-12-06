// talk.html as a paired Radio, end to end in headless Chromium (#284): it shows its Pairing
// code, an Admin claims it through the admin API, it joins its Channel by reference, sends
// a Turn (with its Transcript) and plays one, follows a rename, and when removed goes back
// to its pairing screen with a new key. Chromium is muted, with a fake microphone: nothing
// is played aloud or recorded.
//
// Needs the Channel service with pairing (#206) and joining by reference (#207), under
// `wrangler dev` with ADMIN_PLACEHOLDER on, the site served on port 8091, and chromium:
//   (cd service && npx wrangler dev --local --port 8787 --ip 127.0.0.1 --var "FAKE_TRANSCRIPT:Dinner's at six" --var ADMIN_PLACEHOLDER:on)
//   python3 -m http.server 8091 --bind 127.0.0.1
//   node talk/talk-pairing-e2e.mjs        (BASE=http://127.0.0.1:<port> for another port)
// It prints each step; screenshots go to $SHOTS (default: the system temp folder).
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { radio, makeChannel, pcmFrame, sleep, TOKEN, BASE } from "../service/test/radio.mjs";

const SHOTS = process.env.SHOTS ?? tmpdir();

const PAGE = `http://127.0.0.1:8091/talk.html?base=${BASE}&debug`;
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);
const admin = (path, init = {}) => fetch(`${BASE}/admin/${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(TOKEN)}`, { ...init, headers: { "Content-Type": "application/json" } });

const name = `e2e-${Math.random().toString(36).slice(2, 7)}`;
const ref = await makeChannel(name);
log("Channel", name, ref);

const profile = mkdtempSync(join(tmpdir(), "talk-e2e-"));
const chrome = spawn("chromium", [
  "--headless=new", "--remote-debugging-port=9333", `--user-data-dir=${profile}`, "--no-first-run",
  "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--mute-audio",
  "--autoplay-policy=no-user-gesture-required", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling", "about:blank",
], { stdio: "ignore" });
process.on("exit", () => chrome.kill());
// The pairing screen stops polling while the page is hidden (RFC 0003), and a headless
// page can count as hidden: the flags above and focus emulation below keep it visible.
let targets;
for (let i = 0; i < 50; i++) {
  try { targets = await (await fetch("http://127.0.0.1:9333/json")).json(); break; } catch { await sleep(200); }
}
const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
const consoleLines = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Runtime.consoleAPICalled") consoleLines.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
  if (m.method === "Runtime.exceptionThrown") consoleLines.push("EXCEPTION " + JSON.stringify(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
};
const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
const evaluate = async (expr) => (await cdp("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
async function until(expr, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { const v = await evaluate(expr); if (v) return v; }
  throw new Error(`timed out waiting for ${expr}\n${consoleLines.join("\n")}`);
}
const keyPub = () => evaluate(`new Promise((ok) => { const q = indexedDB.open("popsradio-talk", 1); q.onsuccess = () => { const g = q.result.transaction("keys").objectStore("keys").get("radio"); g.onsuccess = () => ok(g.result?.pub ?? null); }; })`);

const shot = (file) => cdp("Page.captureScreenshot", { format: "png" }).then((r) => writeFileSync(join(SHOTS, file), Buffer.from(r.result.data, "base64")));

await cdp("Runtime.enable");
await cdp("Page.enable");
await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
await cdp("Emulation.setDeviceMetricsOverride", { width: 400, height: 820, deviceScaleFactor: 2, mobile: false });
await cdp("Page.navigate", { url: PAGE });

// 1. Unpaired: the pairing screen, with a code and a QR code.
const code = await until(`!document.getElementById("pairing").hidden && /^[2-9A-Z]{3} [2-9A-Z]{3}$/.test(document.getElementById("code").textContent) && document.getElementById("code").textContent`);
const qr = await evaluate(`document.querySelector("#qr svg") ? document.querySelector("#qr svg").outerHTML.length : 0`);
const note = await evaluate(`document.getElementById("pair-note").textContent`);
const firstKey = await keyPub();
log("1. pairing screen shows code", code, "| QR svg bytes", qr, "|", note, "| key", firstKey.slice(0, 8) + "…");
await shot("talk-e2e-pairing.png");

// 2. The Admin adds it (the admin API's claim, as the Portal does).
const claim = await admin("radios", { method: "POST", body: JSON.stringify({ code: code.replace(" ", "").toLowerCase(), name: `E2E browser ${name.slice(4)}`, channels: [ref] }) });
const added = await claim.json();
log("2. Admin claims the code:", claim.status, added.name, added.ref);

// 3. Within a poll (5 s), the page hears it was added, gets its list and offers the Channel.
const options = await until(`!document.getElementById("setup").hidden && [...document.getElementById("pick").options].map((o) => o.text + "=" + o.value).join(",")`, 12000);
const intro = await evaluate(`document.getElementById("intro").textContent`);
log("3. list offered:", options, "|", intro);
await shot("talk-e2e-list.png");

// 4. Join by reference (the Join tap), with no test token: the signature is enough (#503).
if (!(await evaluate(`document.getElementById("token-label").hidden`))) throw new Error("the paired setup asks for the test token");
await evaluate(`document.getElementById("token").value = ""; document.getElementById("setup").requestSubmit(); true`);
await until(`document.getElementById("word").textContent === "READY"`);
log("4. joined:", await evaluate(`document.getElementById("where").textContent`));
const joinLine = (await evaluate(`talkDebug.radio().ws.url`)).replace(/token=[^&]*/, "token=…");
log("   join URL:", joinLine.replace(/sig=.*/, "sig=…"));

// A second Member, by name, on the same Channel.
const other = radio(name, "Laptop");
await other.opened;
const joined = await other.waitFor((m) => m.t === "joined");
log("   second Member by name sees:", joined.members.map((m) => m.name).join(", "));

// 5. The browser talks: hold the space bar for 1.5 s.
await cdp("Input.dispatchKeyEvent", { type: "keyDown", code: "Space", key: " ", windowsVirtualKeyCode: 32 });
await until(`document.getElementById("word").textContent === "TALKING"`, 5000);
await sleep(1500);
await cdp("Input.dispatchKeyEvent", { type: "keyUp", code: "Space", key: " ", windowsVirtualKeyCode: 32 });
const heardTalking = await other.waitFor((m) => m.t === "talking", 3000);
await other.waitFor((m) => m.t === "end", 5000);
const browserFrames = other.frames.length;
const tr = await other.waitFor((m) => m.t === "transcript", 10000);
log("5. browser's Turn: second Member heard", browserFrames, "Frames from", heardTalking && joined.members.find((m) => m.id === heardTalking.who)?.name, "| transcript:", tr && JSON.stringify(tr.text));
const pageTranscript = await until(`document.querySelector("#transcripts li .said")?.textContent`, 8000);
log("   the page shows its own Transcript:", JSON.stringify(pageTranscript));
await shot("talk-e2e-joined.png");

// 6. The other Member talks: the browser plays it.
other.send({ t: "floor" });
await other.waitFor((m) => m.t === "granted", 3000);
for (let seq = 0; seq < 50; seq++) {
  const s = new Int16Array(320).map((_, i) => Math.round(3000 * Math.sin((2 * Math.PI * 440 * (seq * 320 + i)) / 16000)));
  other.ws.send(pcmFrame(joined.you, 0, seq, s));
  await sleep(20);
}
const listening = await evaluate(`document.getElementById("word").textContent + " " + document.getElementById("who").textContent + " " + document.getElementById("detail").textContent`);
other.send({ t: "end" });
await sleep(500);
const stats = await evaluate(`JSON.stringify(talkDebug.stats())`);
log("6. browser while the other talked:", listening, "| player stats:", stats);

// 7. A rename only relabels; the channels message reaches the page.
await admin(`channels/${ref}`, { method: "PATCH", body: JSON.stringify({ name: `${name}-x` }) });
await until(`document.getElementById("where").textContent.includes(${JSON.stringify(`#${name}-x`)})`, 8000);
log("7. renamed in the Portal; the page now says:", await evaluate(`document.getElementById("where").textContent`));

// Two changes within a second: the second list is refused (429, one a second), and the
// page asks again when it may, so it ends on the last name.
await admin(`channels/${ref}`, { method: "PATCH", body: JSON.stringify({ name: `${name}-y` }) });
await admin(`channels/${ref}`, { method: "PATCH", body: JSON.stringify({ name: `${name}-z` }) });
await until(`document.getElementById("where").textContent.includes(${JSON.stringify(`#${name}-z`)})`, 8000);
log("   renamed twice within a second; the page now says:", await evaluate(`document.getElementById("where").textContent`));

// Older Transcripts by reference: reloaded, the page joins again (a tap), the joined
// message brings the last Transcripts, and the end of the list asks /transcripts?ref= for
// older ones, signed. None are older, so "more" ends.
await cdp("Page.reload");
await until(`!document.getElementById("setup").hidden && document.getElementById("pick").options.length > 0`, 10000);
await evaluate(`document.getElementById("setup").requestSubmit(); true`);
await until(`document.getElementById("word").textContent === "READY"`);
const shown = await until(`document.querySelector("#transcripts li .said")?.textContent`, 8000);
await until(`!document.getElementById("older")?.isConnected`, 8000);
log("   reloaded and joined again: Transcripts shown", JSON.stringify(shown), "| older ones asked for by ref=, and none left");

// 8. The Admin removes it: back to the pairing screen with a new key.
const del = await admin(`radios/${added.ref}`, { method: "DELETE" });
const code2 = await until(`!document.getElementById("pairing").hidden && /^[2-9A-Z]{3} [2-9A-Z]{3}$/.test(document.getElementById("code").textContent) && document.getElementById("code").textContent`, 15000);
const secondKey = await keyPub();
log("8. removed:", del.status, "→ pairing screen, code", code2, "| new key:", secondKey !== firstKey, secondKey.slice(0, 8) + "…");
await shot("talk-e2e-repairing.png");

// 9. Unpaired again, a Channel's link from the Portal (?channel=) shows the pairing screen and
// its sign-in, naming the Channel (#503); its "by name" link joins by name, with the token.
await cdp("Page.navigate", { url: `${PAGE}&channel=${name}` });
const forChannel = await until(`!document.getElementById("pairing").hidden && !document.getElementById("for-channel").hidden && document.getElementById("for-channel").textContent`, 10000);
if (!forChannel.includes(`#${name}`)) throw new Error(`the pairing screen names the wrong Channel: ${forChannel}`);
log("9. unpaired, ?channel=:", forChannel);
await shot("talk-e2e-from-portal.png");
await evaluate(`document.getElementById("by-name").click(); true`);
await until(`!document.getElementById("setup").hidden && !document.getElementById("token-label").hidden && document.getElementById("channel").value === ${JSON.stringify(name)}`, 10000);
log("   by name:", await evaluate(`document.getElementById("intro").textContent`));
await shot("talk-e2e-by-name.png");

console.log("--- page console ---\n" + consoleLines.join("\n"));
await other.close();
chrome.kill();
process.exit(0);
