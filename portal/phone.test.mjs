// The Portal on a phone (#420): nothing is wider than the screen, so the page never
// scrolls sideways, at 320, 375 and 430 px, on every tab, the region form, a Radio's
// Channels editor, the Start page, and My Channels for a Person with no role.
//   node --test portal/phone.test.mjs
// It serves the repo with a fake /portal/api of test data (no service needed) and drives
// headless Chrome over the DevTools protocol, so it needs Chrome or Chromium: $CHROME, or
// one on the PATH. Without one it skips, except in CI, where it fails.
// The fake API copies the service's answers' shapes by hand (service/README.md): enough
// to draw the page, not a check of the API.
// PORTAL_SHOTS=<folder> also saves full-page screenshots at 375 px there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { spawn, execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, extname, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WIDTHS = [320, 375, 430];
const SHOTS = process.env.PORTAL_SHOTS;

// Test data, with the long things a phone has to fit: an email, a Channel name of 32, a Radio's name.
const LONG_EMAIL = "margaret.featherstonehaugh-wilberforce@example-family.co.nz";
const ME = "chris.barlow.at.home@example.co.nz";
const ref = (c) => c.repeat(32);
const CHANNELS = [
  { ref: ref("a"), name: "family", position: 0, archived: false },
  { ref: ref("b"), name: "the-grandchildren-at-nanas-house", position: 1, archived: false },
  { ref: ref("c"), name: "kitchen", position: 2, archived: false },
  { ref: ref("d"), name: "the-old-shed-down-by-the-orchard", position: 3, archived: true },
];
const live = CHANNELS.filter((c) => !c.archived).map(({ ref, name }) => ({ ref, name }));
const RADIOS = [
  { ref: ref("1"), name: "Nana's kitchen by the back door", model: "R1", channels: live, addedBy: ME, addedAt: new Date().toISOString(), person: LONG_EMAIL },
  { ref: ref("2"), name: "Workshop", model: "R1", channels: live.slice(0, 1), addedBy: "service:popsradio-portal-cli", addedAt: "2026-11-30T21:00:00Z" },
];
const PEOPLE = [
  { who: ME, role: "owner", channels: [] },
  { who: "richard.someone@example.com", role: "admin", channels: [] },
  { who: LONG_EMAIL, role: "none", channels: [ref("a"), ref("b")] },
];
const INVITES = [
  { id: "inv1", email: "another.very.long.address.indeed@example-family.co.nz", role: "none", channels: [ref("b")], by: ME, made: "2026-12-04T00:00:00Z", expires: new Date(Date.now() + 5 * 86400000).toISOString() },
];
const CHANGES = [
  { at: new Date().toISOString(), admin: ME, action: "linked Radio", ref: ref("1"), name: "Nana's kitchen by the back door", to: LONG_EMAIL },
  { at: "2026-12-04T03:00:00Z", admin: LONG_EMAIL, action: "renamed", ref: ref("b"), name: "the-grandchildren-at-nanas-house", from: "grandchildren" },
  { at: "2026-12-03T03:00:00Z", admin: "service:popsradio-portal-cli", action: "added", ref: "", name: LONG_EMAIL, role: "none" },
];

/** The fake admin API: GET answers from the data above; anything else is a 404. */
function api(method, path) {
  const json = (body, status = 200) => ({ status, body });
  if (method === "POST" && path === "/portal/api/invites/open") {
    return json({ newAccount: true, email: LONG_EMAIL, role: "owner", expires: new Date(Date.now() + 7 * 86400000).toISOString(), region: "oc" });
  }
  if (method !== "GET") return json({ error: "Not in the test data" }, 404);
  const members = path.match(/^\/portal\/api\/channels\/(\w+)\/members$/);
  if (members) return json({ list: RADIOS.filter((r) => r.channels.some((c) => c.ref === members[1])).map((r) => ({ ref: r.ref, name: r.name, model: r.model, on: r.ref === ref("1") })) });
  const routes = {
    "/portal/api/accounts": { who: ME, steward: true, list: [
      { account: "acct-1", name: "The Featherstonehaugh-Wilberforces", role: "owner" },
      { account: "acct-2", name: "Grandma's place", role: "admin" },
      { account: "acct-3", name: "The neighbours down the long gravel road", role: "none" },
    ] },
    "/portal/api/me": { who: ME, role: "none", channels: live, radios: RADIOS },
    "/portal/api/channels": { list: CHANNELS },
    "/portal/api/radios": { list: RADIOS },
    "/portal/api/people": { list: PEOPLE },
    "/portal/api/invites": { list: INVITES },
    "/portal/api/changes": { list: CHANGES },
    "/portal/api/quota": { minutes: 60, usedSeconds: 1260, paused: false, resumes: null },
    "/portal/api/region": { region: "oc" },
  };
  return routes[path] ? json(routes[path]) : json({ error: "Not found" }, 404);
}

const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png" };

/** The repo's files, as GitHub Pages serves them, and the fake API under /portal/api. */
function serve() {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/portal/api/")) {
      const { status, body } = api(req.method, url.pathname);
      res.writeHead(status, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(body));
    }
    try {
      let path = normalize(decodeURIComponent(url.pathname)); // the leading / keeps .. inside the repo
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

/** A headless Chrome and a DevTools protocol session on one page. */
async function launch(bin) {
  const profile = await mkdtemp(join(tmpdir(), "portal-phone-"));
  const proc = spawn(bin, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run",
    "--no-default-browser-check", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"], detached: true }); // its own group, so closing ends its helpers too
  const kill = async () => {
    proc.stderr.destroy();
    try {
      process.kill(-proc.pid, "SIGKILL");
    } catch {} // gone already
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  };
  try {
    return await connect(proc, kill);
  } catch (e) {
    await kill();
    throw e;
  }
}

async function connect(proc, kill) {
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
  // Chrome gone mid-run: every call waiting on it fails, rather than hang.
  ws.onclose = () => {
    for (const p of pending.values()) p.reject(new Error("Chrome closed the DevTools connection"));
    pending.clear();
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
  };
  // Every call answers within 30 s or fails, so a stuck page fails the test rather than hang it.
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
  let loaded = null;
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.method === "Page.loadEventFired" && m.sessionId === sessionId) loaded?.();
  });
  return {
    page,
    /** Opens `url` and waits for its load event, so nothing is asked of the page it left. */
    async open(url) {
      let timer;
      const done = new Promise((resolve, reject) => {
        loaded = resolve;
        timer = setTimeout(() => reject(new Error(`${url} didn't load`)), 15000);
      });
      await page("Page.navigate", { url });
      await done.finally(() => clearTimeout(timer));
    },
    /** The value of `expression` in the page, awaited. */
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
}

/** Waits in the page until `condition` holds. No animation frames: a headless page may not draw any, and measuring lays the page out anyway. */
const until = (condition) => `new Promise((resolve, reject) => {
  const t0 = Date.now();
  (function check() {
    if (${condition}) return resolve(true);
    if (Date.now() - t0 > 15000) return reject(new Error("Timed out at " + innerWidth + " px on " + location.href + " waiting for: " + ${JSON.stringify(condition)} + ". The page says: " + (document.getElementById("status")?.textContent ?? "") + " " + JSON.stringify([...document.querySelectorAll("main > [id], #manage")].filter((e) => !e.hidden).map((e) => e.id))));
    setTimeout(check, 50);
  })();
})`;

/**
 * How wide the page is, and what sticks out past the screen's right edge at `w` px. A phone
 * zooms out to show a page wider than its screen, so innerWidth alone can't tell.
 */
const measure = (w) => `(() => {
  const w = ${w};
  const out = [...document.querySelectorAll("body *")].filter((e) => {
    if (!e.getClientRects().length) return false;
    return e.getBoundingClientRect().right > w + 0.5;
  }).map((e) => e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (e.className && typeof e.className === "string" ? "." + e.className.trim().split(/\\s+/).join(".") : ""));
  return { scrollWidth: document.documentElement.scrollWidth, out: out.slice(0, 8) };
})()`;

const chrome = findChrome();
if (!chrome && process.env.CI) throw new Error("No Chrome or Chromium for the Portal's phone check: set $CHROME");

test("the Portal fits a phone's screen: nothing scrolls sideways", { skip: !chrome && "no Chrome or Chromium on this machine", timeout: 120000 }, async (t) => {
  const server = await serve();
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await launch(chrome);
  t.after(() => browser.close());
  if (SHOTS) await mkdir(SHOTS, { recursive: true });

  for (const width of WIDTHS) {
    await browser.page("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 2, mobile: true });

    /** Checks the page as it is now; `what` names it. */
    const fits = async (what) => {
      const m = await browser.eval(measure(width));
      assert.ok(m.scrollWidth <= width, `${what} at ${width} px is ${m.scrollWidth} px wide. Past the edge: ${m.out.join(", ")}`);
      if (SHOTS && width === 375) {
        const height = await browser.eval("document.documentElement.scrollHeight");
        const shot = await browser.page("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } });
        await writeFile(join(SHOTS, `${what.replace(/\W+/g, "-").toLowerCase()}-375.png`), Buffer.from(shot.data, "base64"));
      }
    };

    // The Account's page, with every tab's data drawn.
    await browser.eval(`localStorage.removeItem("portal.account")`).catch(() => {}); // about:blank has none
    await browser.open(`${base}/portal/`);
    await browser.eval(until(`document.querySelector("#live li") && document.querySelector("#radios li") && document.querySelector("#people-list li") && !document.getElementById("region-bar").hidden`));
    const tabs = await browser.eval(`[...document.querySelectorAll('[role="tab"]')].map((b) => b.id)`);
    assert.ok(tabs.length >= 4, "the tabs are there");
    for (const tab of tabs) {
      await browser.eval(`document.getElementById(${JSON.stringify(tab)}).click()`);
      const panel = await browser.eval(`document.getElementById(${JSON.stringify(tab)}).getAttribute("aria-controls")`);
      await browser.eval(until(`!document.getElementById(${JSON.stringify(panel)}).hidden && (${JSON.stringify(tab)} !== "tab-changes" || document.querySelector("#changes li"))`));
      await fits(tab.replace(/^tab-/, ""));
    }

    // The Channels tab's Archived Channels section (#417), open, from an old #archived link.
    await browser.open("about:blank"); // from /portal/ itself, a new hash would load nothing
    await browser.open(`${base}/portal/#archived`);
    await browser.eval(until(`document.querySelector("#archived li") && !document.getElementById("archived-section").hidden`));
    assert.equal(await browser.eval(`!document.getElementById("panel-channels").hidden && document.getElementById("archived-section").open`), true, "#archived opens Channels with the section open");
    await fits("channels archived open");

    // A Radio's Channels editor, open.
    await browser.eval(`document.getElementById("tab-radios").click()`);
    await browser.eval(`[...document.querySelectorAll("#radios button")].find((b) => b.textContent === "Channels…").click()`);
    await browser.eval(until(`document.querySelector("#radios .channels-editor")`));
    await fits("radios channels editor");

    // The Owner's region form, open.
    await browser.eval(`document.getElementById("region-change").click()`);
    await browser.eval(until(`!document.getElementById("region-form").hidden`));
    await fits("region form");

    // The Start page: an Invite to start a new Account, accepted, asking for its name and region.
    await browser.open(`${base}/portal/?invite=test-token`);
    await browser.eval(until(`!document.getElementById("new-invite").hidden`));
    await browser.eval(`document.getElementById("start-accept").click()`);
    await browser.eval(until(`!document.getElementById("start-form").hidden`));
    await fits("start");

    // My Channels: what a Person with no role in the Account sees.
    await browser.eval(`localStorage.setItem("portal.account", "acct-3")`);
    await browser.open(`${base}/portal/`);
    await browser.eval(until(`document.querySelector("#my-radios li")`));
    await fits("my channels");
  }
});
