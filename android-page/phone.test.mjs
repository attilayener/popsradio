// The Android install page on a phone (#431): at 320, 360 and 412 px, at every text size,
// nothing is wider than the screen; the download button points at the newest phone Release
// and names its version (before the first one, it's no link at all); the warning about the R1 is there; the computer-only hint isn't.
//   node --test android-page/phone.test.mjs
// It serves the repo, answers GitHub's Releases API with test data (no network needed), and
// drives headless Chrome over the DevTools protocol: $CHROME, or one on the PATH. Without
// one it skips, except in CI, where it fails. ANDROID_SHOTS=<folder> saves screenshots at 360 px.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { spawn, execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, extname, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WIDTHS = [320, 360, 412];
const SHOTS = process.env.ANDROID_SHOTS;
const RELEASES = [
  { tag_name: "hack-day-evidence", draft: true, prerelease: false, assets: [] },
  { tag_name: "android-phone-v7", draft: false, prerelease: false, published_at: "2026-12-06T01:00:00Z",
    assets: [{ name: "pops-radio-phone.apk", browser_download_url: "https://github.com/cgbarlow/popsradio/releases/download/android-phone-v7/pops-radio-phone.apk" }] },
  { tag_name: "android-phone-v6", draft: false, prerelease: false, published_at: "2026-12-05T01:00:00Z",
    assets: [{ name: "pops-radio-phone.apk", browser_download_url: "https://example.test/v6.apk" }] },
];
/** What the fake GitHub API answers: RELEASES, or no phone Release for the page before the first. */
let answer = RELEASES;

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

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    try {
      return execFileSync("which", [name], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {}
  }
  return null;
}

/** A headless Chrome, one page, and the DevTools protocol to it. GitHub's API is answered with `answer`. */
async function launch(bin) {
  const profile = await mkdtemp(join(tmpdir(), "android-page-"));
  const proc = spawn(bin, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run",
    "--no-default-browser-check", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "about:blank",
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
    const listeners = [];
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.method) return listeners.forEach((f) => f(m));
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
    await page("Fetch.enable", { patterns: [{ urlPattern: "https://api.github.com/*" }] });
    let loaded = null;
    listeners.push((m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === "Page.loadEventFired") loaded?.();
      if (m.method === "Fetch.requestPaused") {
        const body = Buffer.from(JSON.stringify(answer)).toString("base64");
        page("Fetch.fulfillRequest", { requestId: m.params.requestId, responseCode: 200, body,
          responseHeaders: [{ name: "Content-Type", value: "application/json" }, { name: "Access-Control-Allow-Origin", value: "*" }] }).catch(() => {});
      }
    });
    return {
      page,
      async open(url) {
        const done = new Promise((resolve, reject) => {
          loaded = resolve;
          setTimeout(() => reject(new Error(`${url} didn't load`)), 15000);
        });
        await page("Page.navigate", { url });
        await done;
      },
      async eval(expression) {
        const r = await page("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
      },
      async close() {
        ws.close();
        await kill();
      },
    };
  } catch (e) {
    await kill();
    throw e;
  }
}

const until = (condition) => `new Promise((resolve, reject) => {
  const t0 = Date.now();
  (function check() {
    if (${condition}) return resolve(true);
    if (Date.now() - t0 > 15000) return reject(new Error("Timed out waiting for: " + ${JSON.stringify(condition)}));
    setTimeout(check, 50);
  })();
})`;

/** How wide the page is, and what sticks out past the right edge of a screen `w` px wide. */
const measure = (w) => `(() => {
  const out = [...document.querySelectorAll("body *")].filter((e) => e.getClientRects().length && e.getBoundingClientRect().right > ${w} + 0.5)
    .map((e) => e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (typeof e.className === "string" && e.className ? "." + e.className.trim().split(/\\s+/).join(".") : ""));
  return { scrollWidth: document.documentElement.scrollWidth, out: out.slice(0, 8) };
})()`;

const chrome = findChrome();
if (!chrome && process.env.CI) throw new Error("No Chrome or Chromium for the install page's phone check: set $CHROME");

test("android.html fits a phone, and offers the newest phone APK", { skip: !chrome && "no Chrome or Chromium on this machine", timeout: 120000 }, async (t) => {
  const server = await serve();
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const browser = await launch(chrome);
  t.after(() => browser.close());
  if (SHOTS) await mkdir(SHOTS, { recursive: true });
  const url = `http://127.0.0.1:${server.address().port}/android.html`;

  for (const width of WIDTHS) {
    await browser.page("Emulation.setDeviceMetricsOverride", { width, height: 780, deviceScaleFactor: 2, mobile: true });
    for (const size of ["0", "1", "2"]) {
      await browser.open(url);
      await browser.eval(`document.documentElement.dataset.size = ${JSON.stringify(size)}`);
      await browser.eval(until(`document.getElementById("version").textContent.startsWith("Version 7")`));

      const m = await browser.eval(measure(width));
      assert.ok(m.scrollWidth <= width, `at ${width} px, text size ${size}, the page is ${m.scrollWidth} px wide. Past the edge: ${m.out.join(", ")}`);
      assert.equal(await browser.eval(`document.getElementById("download").href`), RELEASES[1].assets[0].browser_download_url);
      assert.equal(await browser.eval(`getComputedStyle(document.querySelector(".on-computer")).display`), "none", "a phone isn't told to open the page on a phone");
      assert.match(await browser.eval(`document.getElementById("never-title").textContent`), /Never install this on a Rabbit R1/);

      if (SHOTS && width === 360) {
        const height = await browser.eval("document.documentElement.scrollHeight");
        const shot = await browser.page("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } });
        await writeFile(join(SHOTS, `android-360-size${size}.png`), Buffer.from(shot.data, "base64"));
      }
    }
  }

  // Before the first phone Release: the button isn't a dead link.
  answer = [RELEASES[0]];
  t.after(() => (answer = RELEASES));
  await browser.open(url);
  await browser.eval(until(`document.getElementById("version").textContent.includes("isn't out yet")`));
  assert.equal(await browser.eval(`document.getElementById("download").hasAttribute("href")`), false);
  assert.equal(await browser.eval(`document.getElementById("download").getAttribute("aria-disabled")`), "true");
});
