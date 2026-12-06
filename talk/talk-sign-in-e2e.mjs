// talk.html signed in for a Person, end to end in headless Chromium (#324): from the
// pairing screen, Sign in goes through the site's sign-in (Access, played locally, with an
// email and a PIN) and back; Pat, in two Accounts, chooses one; with no Channels yet the
// page asks for them, and an Owner giving Pat one brings it in; the page joins it by
// reference, sends a Turn and plays one; and Sign out lands back on the pairing screen
// with a new key. Chromium is muted, with a fake microphone: nothing is played aloud or
// recorded.
//
// Needs the Channel service under `wrangler dev` with ADMIN_PLACEHOLDER on and this
// script's Access key, and chromium:
//   (cd service && npx wrangler dev --local --port 8787 --ip 127.0.0.1 --var "FAKE_TRANSCRIPT:Dinner's at six" --var ADMIN_PLACEHOLDER:on --var ACCESS_CERTS_URL:http://127.0.0.1:8798/certs)
//   node talk/talk-sign-in-e2e.mjs      (BASE, CERTS_PORT, SITE_PORT and DEBUG_PORT for other ports)
// It serves the site itself on SITE_PORT (8094), with Access in front of /radio/sign-in
// (fake-access.mjs), prints each step, and puts screenshots in $SHOTS (default: the system
// temp folder). The page's own /radio/pair calls come from 127.0.0.1, which the service
// lets register 10 new keys an hour; each run makes two, so after a few runs start
// `wrangler dev` afresh (a new --persist-to folder) if step 1 shows no code.
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { radio, makeChannel, pcmFrame, sleep, TOKEN, BASE } from "../service/test/radio.mjs";
import { playAccess } from "./fake-access.mjs";

const SHOTS = process.env.SHOTS ?? tmpdir();
const SITE_PORT = Number(process.env.SITE_PORT ?? 8094);
const DEBUG_PORT = Number(process.env.DEBUG_PORT ?? 9334);
const PAGE = `http://127.0.0.1:${SITE_PORT}/talk.html?base=${BASE}&debug`;
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);

const access = await playAccess({ certsPort: Number(process.env.CERTS_PORT ?? 8798) });
await access.site({ port: SITE_PORT, base: BASE });
const RUN = Math.random().toString(36).slice(2, 7);
const PAT = `pat-${RUN}@example.com`;
const IP = `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;

const call = async (url, method, body, headers = {}) => {
  const r = await fetch(url, { method, headers: { ...(body !== undefined && { "Content-Type": "application/json" }), "CF-Connecting-IP": IP, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
/** The Portal API as `who`. */
const portal = async (who, path, method = "GET", body) => call(`${BASE}/portal/api${path}`, method, body, { "Cf-Access-Jwt-Assertion": await access.token(access.PORTAL_AUD, who) });
const steward = (path, method = "GET", body) => call(`${BASE}/admin/beta${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(TOKEN)}`, method, body);

// Pat: a Person with no role, and no Channels yet, in the first Account; and the Owner of
// an Account of their own, started from the beta (an Application, approved and invited).
const name = `si-${RUN}`;
const ref = await makeChannel(name);
const me = await portal(access.OWNER, "/me");
if (me.status !== 200) throw new Error(`the Portal refused this script's Access token (${me.status}): start wrangler dev with ACCESS_CERTS_URL pointing at this script's certs`);
const added = await portal(access.OWNER, "/people", "POST", { who: PAT, role: "none", channels: [] });
const site = { Origin: "https://popsradio.chrisbarlow.nz" };
const applied = await call(`${BASE}/beta/apply`, "POST", {
  name: `Pat ${RUN}`, email: PAT, country: "NZ", city: "Dunedin", heard: "talk.html's sign-in run", group: "friends", size: 4,
  ages: "30 to 60", languages: "English", radios: ["browser"], wifi: "yes", hopes: "That it works", feedback: true, call: false, consent: true,
  turnstile: "XXXX.DUMMY.TOKEN.XXXX",
}, site);
if (applied.status !== 201) throw new Error(`applying to the beta: ${applied.status} ${JSON.stringify(applied.body)}`);
const app = (await steward("/applications")).body.list.find((a) => a.email === PAT);
await steward(`/applications/${app.id}`, "PATCH", { status: "approved" });
const invite = (await steward(`/applications/${app.id}/invite`, "POST")).body;
const CLUB = `Pat's club ${RUN}`;
const started = await portal(PAT, "/invites/accept", "POST", { token: new URL(invite.link).searchParams.get("invite"), name: CLUB, region: "oc" });
log("0. Pat added to the first Account with no Channels:", added.status, "| and started", JSON.stringify(started.body?.name), started.status, "| Channel", name);

const profile = mkdtempSync(join(tmpdir(), "talk-sign-in-e2e-"));
const chrome = spawn("chromium", [
  "--headless=new", `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, "--no-first-run",
  "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--mute-audio",
  "--autoplay-policy=no-user-gesture-required", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling", "about:blank",
], { stdio: "ignore" });
process.on("exit", () => { chrome.kill(); access.close(); });
let targets;
for (let i = 0; i < 50; i++) {
  try { targets = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json(); break; } catch { await sleep(200); }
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
  // Sign out asks once ("This Radio will leave all your Channels"): say yes.
  if (m.method === "Page.javascriptDialogOpening") { consoleLines.push(`DIALOG ${m.params.message}`); cdp("Page.handleJavaScriptDialog", { accept: true }); }
};
const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
const evaluate = async (expr) => (await cdp("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
async function until(expr, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { const v = await evaluate(expr).catch(() => null); if (v) return v; }
  const where = await evaluate(`location.href + "\\n" + document.body.innerText.slice(0, 600)`).catch(() => "?");
  throw new Error(`timed out waiting for ${expr}\nat ${where}\n${consoleLines.join("\n")}`);
}
const keyPub = () => evaluate(`new Promise((ok) => { const q = indexedDB.open("popsradio-talk", 1); q.onsuccess = () => { const g = q.result.transaction("keys").objectStore("keys").get("radio"); g.onsuccess = () => ok(g.result?.pub ?? null); }; })`);
const text = (id) => evaluate(`document.getElementById(${JSON.stringify(id)}).textContent`);
const shot = (file) => cdp("Page.captureScreenshot", { format: "png" }).then((r) => writeFileSync(join(SHOTS, file), Buffer.from(r.result.data, "base64")));
const showing = (id) => `!document.getElementById(${JSON.stringify(id)}).hidden`;

await cdp("Runtime.enable");
await cdp("Page.enable");
await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
await cdp("Emulation.setDeviceMetricsOverride", { width: 400, height: 900, deviceScaleFactor: 2, mobile: false });
await cdp("Page.navigate", { url: PAGE });

// 1. Not signed in: the pairing screen, its code first, and Sign in beneath.
const code = await until(`${showing("pairing")} && /^[2-9A-Z]{3} [2-9A-Z]{3}$/.test(document.getElementById("code").textContent) && document.getElementById("code").textContent`);
const firstKey = await keyPub();
log("1. pairing screen: code", code, "|", await evaluate(`document.querySelector("#sign-in-box .or").textContent`), "| key", firstKey.slice(0, 8) + "…");
await shot("talk-sign-in-1-pairing.png");

// 2. Sign in, with a name: not signed in at Access, so the page goes to its sign-in.
const radioName = `Pat's laptop ${RUN}`;
await evaluate(`document.getElementById("sign-in-name").value = ${JSON.stringify(radioName)}; document.getElementById("sign-in").click(); true`);
await until(`location.pathname === "/cdn-cgi/access/login" && document.getElementById("email")`);
log("2. at the sign-in page:", await evaluate("location.pathname + location.search"));
await evaluate(`document.getElementById("email").value = ${JSON.stringify(PAT)}; document.getElementById("pin").value = "123456"; true`);
await shot("talk-sign-in-2-access.png");
await evaluate(`document.getElementById("go").click(); true`);

// 3. Back on talk.html, with its query put back: Pat is in two Accounts, so chooses.
const choices = await until(`location.pathname === "/talk.html" && ${showing("choose")} && [...document.querySelectorAll("#accounts button")].map((b) => b.textContent).join(" | ")`, 20000);
log("3. back at", await evaluate("location.pathname + location.search"), "| choose:", choices);
await until(`/^[2-9A-Z]{3} [2-9A-Z]{3}$/.test(document.getElementById("code").textContent)`); // the Pairing code stays first, beside the choice
await shot("talk-sign-in-3-choose.png");

// 4. The first Account: signed in, with no Channels yet, so no Pairing code, and Access's session is ended.
await evaluate(`[...document.querySelectorAll("#accounts button")].find((b) => b.textContent !== ${JSON.stringify(CLUB)}).click(); true`);
await until(showing("empty"));
const signedKey = await keyPub();
log("4. signed in, no Channels:", JSON.stringify(await text("empty-line")), "|", await text("empty-note"), "| same key:", signedKey === firstKey, "| Access sessions left:", access.sessions());
await shot("talk-sign-in-4-no-channels.png");

// 5. The Owner gives Pat the Channel: within the 15 s look, the page offers it.
const given = await portal(access.OWNER, `/people/${encodeURIComponent(PAT)}/channels`, "PUT", { channels: [ref] });
const options = await until(`${showing("setup")} && [...document.getElementById("pick").options].map((o) => o.text + "=" + o.value).join(",")`, 25000);
log("5. Owner gives Pat", name, given.status, "→ offered:", options, "|", await text("intro"), "|", await text("signed-in-line"));
await shot("talk-sign-in-5-channels.png");

// 6. Join by reference, with no test token (#503), send a Turn, play one.
if (!(await evaluate(`document.getElementById("token-label").hidden`))) throw new Error("the signed-in setup asks for the test token");
await evaluate(`document.getElementById("token").value = ""; document.getElementById("setup").requestSubmit(); true`);
await until(`document.getElementById("word").textContent === "READY"`);
log("6. joined:", await text("where"), "| join URL:", (await evaluate(`talkDebug.radio().ws.url`)).replace(/token=[^&]*/, "token=…").replace(/sig=.*/, "sig=…"));
const other = radio(name, "Laptop");
await other.opened;
const joined = await other.waitFor((m) => m.t === "joined");
log("   second Member by name sees:", joined.members.map((m) => m.name).join(", "));
await cdp("Input.dispatchKeyEvent", { type: "keyDown", code: "Space", key: " ", windowsVirtualKeyCode: 32 });
await until(`document.getElementById("word").textContent === "TALKING"`, 5000);
await sleep(1500);
await cdp("Input.dispatchKeyEvent", { type: "keyUp", code: "Space", key: " ", windowsVirtualKeyCode: 32 });
const heard = await other.waitFor((m) => m.t === "talking", 3000);
await other.waitFor((m) => m.t === "end", 5000);
const tr = await other.waitFor((m) => m.t === "transcript", 10000);
log("   the browser's Turn: heard", other.frames.length, "Frames from", joined.members.find((m) => m.id === heard?.who)?.name, "| transcript:", JSON.stringify(tr?.text));
other.send({ t: "floor" });
await other.waitFor((m) => m.t === "granted", 3000);
for (let seq = 0; seq < 50; seq++) {
  const s = new Int16Array(320).map((_, i) => Math.round(3000 * Math.sin((2 * Math.PI * 440 * (seq * 320 + i)) / 16000)));
  other.ws.send(pcmFrame(joined.you, 0, seq, s));
  await sleep(20);
}
const listening = await evaluate(`document.getElementById("word").textContent + " " + document.getElementById("who").textContent`);
other.send({ t: "end" });
await sleep(500);
log("   while the other talked:", listening, "| player stats:", await evaluate(`JSON.stringify(talkDebug.stats())`));
await shot("talk-sign-in-6-joined.png");

// 7. Sign out, from the settings: the pairing screen again, with a new key and a new code.
await evaluate(`document.getElementById("change").click(); true`);
await until(showing("setup"));
log("   left the Channel for the settings:", await text("signed-in-line"));
await evaluate(`document.querySelector("#signed-in .sign-out").click(); true`);
const code2 = await until(`${showing("pairing")} && /^[2-9A-Z]{3} [2-9A-Z]{3}$/.test(document.getElementById("code").textContent) && document.getElementById("code").textContent`);
const newKey = await keyPub();
const closed = await other.waitFor((m) => m.t === "member" && m.present === false, 5000);
log("7. signed out → pairing screen, code", code2, "| new key:", newKey !== signedKey, newKey.slice(0, 8) + "…", "| the other Member saw it leave:", !!closed, "| signed-in kept:", JSON.stringify(await evaluate(`localStorage.getItem("talk-signed-in")`)));
await shot("talk-sign-in-7-signed-out.png");

console.log("--- page console ---\n" + consoleLines.join("\n"));
await other.close();
process.exit(0);
