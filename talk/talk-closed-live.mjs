// talk.html with its Account closed, live against `wrangler dev` (#449, #450; RFC 0008,
// docs/client-behaviour.md "Account closed"). Two pages in headless Chrome, one joined by
// name and one paired and joined by reference, both on one Channel of the first Account.
// A Steward suspends the Account through the local Steward API: both pages show CLOSED with
// the closed line, the paired one through its Channel list's 423 too. Then the Steward
// restores it, and both go back to READY on their Channel by themselves.
//
// It suspends the first Account, so it runs on its own, never beside the other live tests:
// it isn't a *.test.mjs, and CI runs it in a step after them.
//   (cd service && npx wrangler dev --local --port 8823 --ip 127.0.0.1 --var ADMIN_PLACEHOLDER:on)
//   BASE=http://127.0.0.1:8823 node --test talk/talk-closed-live.mjs
// The token comes from $TOKEN, or TEST_TOKEN in service/.dev.vars. It needs Chrome or
// Chromium ($CHROME, or one on the PATH). Without one, or the service, it skips, except in
// CI, where it fails. SHOTS=<folder> saves screenshots there. It takes about two minutes,
// as nothing may check sooner than the 60 s Retry-After.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { spawn, execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, extname, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { makeChannel, BASE, TOKEN } from "../service/test/radio.mjs";
import { CLOSED_LINE } from "./talk-closed.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = process.env.SHOTS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s`, ...a);

/** The local Steward API (`/admin/beta`, TEMPORARY(hack day)), as the first Account's Steward. */
const steward = (what) =>
  fetch(`${BASE}/admin/beta/accounts/first/${what}?token=${encodeURIComponent(TOKEN ?? "")}`, { method: "POST" }).then((r) => r.status);
const admin = (path, body) =>
  fetch(`${BASE}/admin/${path}?token=${encodeURIComponent(TOKEN ?? "")}`, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });

const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png" };

/** The repo's files, as GitHub Pages serves them. */
function serve() {
  const server = createServer(async (req, res) => {
    try {
      let path = normalize(decodeURIComponent(new URL(req.url, "http://localhost").pathname)); // the leading / keeps .. inside the repo
      if (path.endsWith("/")) path += "index.html";
      const body = await readFile(join(ROOT, path));
      res.writeHead(200, { "Content-Type": TYPES[extname(path)] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/** Chrome or Chromium: $CHROME, or the first on the PATH. */
function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    try {
      return execFileSync("which", [name], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {}
  }
  return null;
}

/**
 * One headless Chrome, with its own profile (so its own key), and a DevTools session on one
 * page: its console kept, muted, with a fake microphone, and kept visible and in focus.
 */
async function launch(bin, label) {
  const profile = await mkdtemp(join(tmpdir(), "talk-closed-live-"));
  const proc = spawn(bin, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--no-sandbox", "--disable-gpu", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--mute-audio",
    "--autoplay-policy=no-user-gesture-required", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"], detached: true });
  const kill = async () => {
    proc.stderr.destroy();
    try { process.kill(-proc.pid, "SIGKILL"); } catch {}
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  };
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let err = "";
      const timer = setTimeout(() => reject(new Error(`Chrome didn't start:\n${err}`)), 30000);
      proc.stderr.on("data", (d) => {
        err += d;
        const m = err.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) clearTimeout(timer), resolve(m[1]);
      });
      proc.on("exit", (code) => reject(new Error(`Chrome exited (${code}):\n${err}`)));
    });
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));
    let id = 0;
    const pending = new Map();
    const consoleLines = [];
    ws.onclose = () => { for (const p of pending.values()) p.reject(new Error("Chrome closed the DevTools connection")); pending.clear(); };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.method === "Runtime.consoleAPICalled") consoleLines.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
      if (m.method === "Runtime.exceptionThrown") consoleLines.push(`EXCEPTION ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`);
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      clearTimeout(p.timer);
      m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
    };
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const n = ++id;
      const timer = setTimeout(() => pending.delete(n) && reject(new Error(`Chrome didn't answer ${method} within 30 s`)), 30000);
      pending.set(n, { resolve, reject, timer });
      ws.send(JSON.stringify({ id: n, method, params, ...(sessionId && { sessionId }) }));
    });
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const page = (method, params) => send(method, params, sessionId);
    await page("Page.enable");
    await page("Runtime.enable");
    await page("Emulation.setFocusEmulationEnabled", { enabled: true });
    await page("Emulation.setDeviceMetricsOverride", { width: 400, height: 820, deviceScaleFactor: 2, mobile: false });
    const evaluate = async (expression) => {
      const r = await page("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    return {
      label,
      consoleLines,
      evaluate,
      open: (url) => page("Page.navigate", { url }),
      /** Waits for `expression` to be truthy in the page, up to `ms`, and gives its value. */
      async until(expression, ms = 15000) {
        for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
          const v = await evaluate(expression).catch(() => null);
          if (v) return v;
        }
        throw new Error(`${label}: timed out after ${ms / 1000} s waiting for ${expression}\nThe page's console:\n${consoleLines.join("\n")}`);
      },
      /** Waits for a console line starting with `start`. */
      async heard(start, ms) {
        for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
          const line = consoleLines.find((l) => l.startsWith(start));
          if (line) return line;
        }
        throw new Error(`${label}: no console line "${start}…" within ${ms / 1000} s\nThe page's console:\n${consoleLines.join("\n")}`);
      },
      /** A screenshot to $SHOTS, for the PR. Not the check: a page that draws no frame just goes without. */
      async shot(file) {
        if (!SHOTS) return;
        try {
          await page("Page.bringToFront");
          const r = await page("Page.captureScreenshot", { format: "png" });
          await writeFile(join(SHOTS, file), Buffer.from(r.data, "base64"));
        } catch (e) {
          log(`${label}: no screenshot ${file}: ${e.message}`);
        }
      },
      async close() { ws.close(); await kill(); },
    };
  } catch (e) {
    await kill();
    throw e;
  }
}

/** What the page shows: the state word, the face's colour, the steady line, and whether the pairing screen shows. */
const SCREEN = `({
  word: document.getElementById("word").textContent,
  face: getComputedStyle(document.getElementById("face")).backgroundColor,
  line: document.querySelector("#transcripts li.steady")?.textContent ?? null,
  where: document.getElementById("where").textContent,
  radio: !document.getElementById("radio").hidden,
  pairing: !document.getElementById("pairing").hidden,
})`;
const word = (w) => `document.getElementById("word").textContent === ${JSON.stringify(w)} && !document.getElementById("radio").hidden`;

const chrome = findChrome();
if (!chrome && process.env.CI) throw new Error("No Chrome or Chromium for talk.html's live CLOSED check: set $CHROME");
const up = await fetch(`${BASE}/`).then((r) => r.ok, () => false);
if (!up && process.env.CI) throw new Error(`No Channel service at ${BASE} for talk.html's live CLOSED check`);

test("suspended, talk.html shows CLOSED by name and by reference; restored, it rejoins by itself", {
  skip: (!chrome && "no Chrome or Chromium on this machine") || (!up && `no Channel service at ${BASE}`),
  timeout: 300000,
}, async (t) => {
  if (SHOTS) await mkdir(SHOTS, { recursive: true });
  const server = await serve();
  t.after(() => { server.closeAllConnections(); server.close(); });
  const page = `http://127.0.0.1:${server.address().port}/talk.html?base=${encodeURIComponent(BASE)}&debug`;
  // Whatever happens, the first Account is open again for whatever runs next (409 if it is).
  t.after(() => steward("restore"));

  const name = `closed-${Math.random().toString(36).slice(2, 7)}`;
  const ref = await makeChannel(name);
  log(`Channel #${name} (${ref}) in the first Account`);

  const byName = await launch(chrome, "by name");
  t.after(() => byName.close());
  const byRef = await launch(chrome, "by reference");
  t.after(() => byRef.close());

  // By name: the setup's name and test token, and Join.
  await byName.open(`${page}&channel=${name}&by-name`);
  await byName.until(`!document.getElementById("setup").hidden && !document.getElementById("name-label").hidden`);
  await byName.evaluate(`document.getElementById("name").value = "Nana"; document.getElementById("token").value = ${JSON.stringify(TOKEN)}; document.getElementById("setup").requestSubmit(); true`);
  await byName.until(word("READY"));
  log("by name: READY,", await byName.evaluate(`document.getElementById("where").textContent`));

  // By reference: its Pairing code, claimed onto the Channel through the admin API, then Join.
  await byRef.open(page);
  const code = await byRef.until(`!document.getElementById("pairing").hidden && /^[2-9A-Z]{3} [2-9A-Z]{3}$/.test(document.getElementById("code").textContent) && document.getElementById("code").textContent`);
  const claim = await admin("radios", { code: code.replace(" ", "").toLowerCase(), name: `Browser ${name}`, channels: [ref] });
  assert.equal(claim.status, 201, `claiming ${code}: HTTP ${claim.status} ${await claim.text()}`);
  await byRef.until(`!document.getElementById("setup").hidden && document.getElementById("pick").value === ${JSON.stringify(ref)}`);
  assert.ok(await byRef.evaluate(`document.getElementById("token-label").hidden`), "no test token asked for by reference (#503)");
  await byRef.evaluate(`document.getElementById("token").value = ""; document.getElementById("setup").requestSubmit(); true`);
  await byRef.until(word("READY"));
  assert.ok((await byRef.evaluate(`talkDebug.radio().ws.url`)).includes(`/ref/${ref}/ws?`), "joined by reference");
  log("by reference: READY,", await byRef.evaluate(`document.getElementById("where").textContent`), `(joined by /ref/${ref})`);

  // Suspended: every connection closes with `closed`, and both show CLOSED with the line at once.
  assert.equal(await steward("suspend"), 200, "the Steward's suspend");
  const suspended = Date.now();
  log("Steward suspend: 200");
  for (const p of [byName, byRef]) {
    await p.until(word("CLOSED"), 10000);
    const s = await p.evaluate(SCREEN);
    log(`${p.label}: ${s.word} | face ${s.face} | line ${JSON.stringify(s.line)} | ${s.where}`);
    assert.equal(s.line, CLOSED_LINE, `${p.label}: the closed line`);
    assert.equal(s.face, "rgb(85, 85, 85)", `${p.label}: CLOSED's grey`);
    assert.equal(s.pairing, false, `${p.label}: never the pairing screen`);
  }
  await byName.shot("talk-closed-by-name.png");
  await byRef.shot("talk-closed-by-ref.png");

  // By reference, its check is the Channel list, 60 s after the close: it answers 423, and
  // the page stays CLOSED with its Channel kept. By name, the check is a join, refused alike.
  const listed = await byRef.heard("talk: the Account is closed (the Channel list", 90000);
  log(`by reference, ${((Date.now() - suspended) / 1000).toFixed(1)} s after the suspend: "${listed}"`);
  assert.ok(Date.now() - suspended >= 59000, "no list fetched sooner than the 60 s after the close");
  for (const p of [byName, byRef]) {
    const s = await p.evaluate(SCREEN);
    assert.equal(s.word, "CLOSED", `${p.label}: still CLOSED`);
    assert.equal(s.line, CLOSED_LINE, `${p.label}: still the closed line`);
    assert.equal(s.pairing, false, `${p.label}: never the pairing screen`);
  }
  await byRef.shot("talk-closed-by-ref-listed.png");

  // Restored: the next check (60 s after the last) finds it open, and each rejoins its Channel.
  assert.equal(await steward("restore"), 200, "the Steward's restore");
  const restored = Date.now();
  log("Steward restore: 200");
  for (const p of [byName, byRef]) {
    await p.until(`${word("READY")} && !document.querySelector("#transcripts li.steady")`, 100000);
    const s = await p.evaluate(SCREEN);
    log(`${p.label}: back to ${s.word} on ${s.where}, ${((Date.now() - restored) / 1000).toFixed(1)} s after the restore | line ${JSON.stringify(s.line)}`);
    assert.ok(s.where.includes(name), `${p.label}: back on #${name}`);
  }
  await byRef.heard("talk: the Account is open again", 1000);
  await byName.shot("talk-reopened-by-name.png");
  await byRef.shot("talk-reopened-by-ref.png");
});
