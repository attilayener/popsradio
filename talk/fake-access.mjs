// Cloudflare Access, played locally for talk.html's sign-in tests (#324), as
// service/test/sign-in.mjs plays it for the service's: a signing key of this run's own,
// its public half served as the team's certs, and tokens signed as Access signs them, for
// the sign-in app (SIGN_IN_AUD) and the Portal (ACCESS_AUD), from service/wrangler.jsonc.
// `wrangler dev` takes the certs from here when started with ADMIN_PLACEHOLDER on and
// ACCESS_CERTS_URL=http://127.0.0.1:<certsPort>/certs (never deployed).
//
//   const access = await playAccess({ certsPort: 8798 });
//   await access.token(access.SIGN_IN_AUD, "pat@example.com");
//   await access.site({ port: 8094, base: "http://127.0.0.1:8787" });  // the site, with Access in front of /radio/sign-in
//   access.close();
//
// The site serves this repo's files, as GitHub Pages does, and stands in front of
// /radio/sign-in as the "Pop's Radio sign-in" Access app does: with no session it sends a
// browser to a login page (an email, and any PIN), sets an HttpOnly CF_Authorization
// cookie, and sends it back; with one, it passes the request to the Worker at `base` with
// Cf-Access-Jwt-Assertion added. /cdn-cgi/access/logout ends the session.

import http from "node:http";
import { readFileSync, createReadStream, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { randomBytes, webcrypto } from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const config = readFileSync(new URL("../service/wrangler.jsonc", import.meta.url), "utf8");
const varOf = (name) => config.match(new RegExp(`"${name}":\\s*"([^"]*)"`))?.[1] ?? "";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".wasm": "application/wasm" };
const part = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const listen = (server, port) => new Promise((ok, fail) => server.once("error", fail).listen(port, "127.0.0.1", ok));

export async function playAccess({ certsPort = 8798 } = {}) {
  const TEAM = varOf("ACCESS_TEAM_DOMAIN");
  const KID = `talk-${randomBytes(4).toString("hex")}`;
  const pair = await webcrypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = { ...(await webcrypto.subtle.exportKey("jwk", pair.publicKey)), kid: KID, alg: "RS256", use: "sig" };
  const servers = [http.createServer((_, res) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ keys: [jwk] })))];
  await listen(servers[0], certsPort);

  /** A token as Access signs one, for `aud`, naming `email`. */
  async function token(aud, email) {
    const now = Math.floor(Date.now() / 1000);
    const head = `${part({ alg: "RS256", kid: KID, typ: "JWT" })}.${part({ aud: [aud], iss: `https://${TEAM}`, email, iat: now, exp: now + 600 })}`;
    const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(head));
    return `${head}.${Buffer.from(sig).toString("base64url")}`;
  }

  const sessions = new Map(); // CF_Authorization cookie → email
  const seen = { signIns: 0, logouts: 0 };

  /** The site on `port`, with Access in front of /radio/sign-in, passing it on to `base`. */
  async function site({ port, base }) {
    // As Cloudflare would set it: an address of this run's own, so runs don't share the limit on new keys.
    const ip = `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url, `http://127.0.0.1:${port}`);
        const cookie = /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
        const email = cookie && sessions.get(cookie);
        if (url.pathname === "/cdn-cgi/access/login") {
          if (req.method === "POST") {
            const form = new URLSearchParams((await body(req)).toString());
            const sid = randomBytes(18).toString("base64url");
            sessions.set(sid, form.get("email"));
            const back = form.get("redirect_url")?.startsWith("/") ? form.get("redirect_url") : "/radio/sign-in";
            return res.writeHead(302, { Location: back, "Set-Cookie": `CF_Authorization=${sid}; Path=/; HttpOnly; SameSite=Lax` }).end();
          }
          return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(loginPage(url.searchParams.get("redirect_url") ?? "/radio/sign-in"));
        }
        if (url.pathname === "/cdn-cgi/access/logout") {
          if (cookie) sessions.delete(cookie);
          seen.logouts++;
          return res.writeHead(200, { "Content-Type": "text/html", "Set-Cookie": "CF_Authorization=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax" }).end("<p>You have been logged out.</p>");
        }
        if (url.pathname === "/radio/sign-in") {
          if (!email) return res.writeHead(302, { Location: `/cdn-cgi/access/login?redirect_url=${encodeURIComponent("/radio/sign-in")}`, "Content-Type": "text/html" }).end("<p>Sign in</p>");
          seen.signIns++;
          const r = await fetch(`${base}${url.pathname}${url.search}`, {
            method: req.method,
            redirect: "manual",
            headers: {
              ...(req.headers["content-type"] && { "Content-Type": req.headers["content-type"] }),
              ...(req.headers.origin && { Origin: req.headers.origin }),
              "Cf-Access-Jwt-Assertion": await token(varOf("SIGN_IN_AUD"), email),
              "CF-Connecting-IP": ip,
            },
            body: req.method === "POST" ? await body(req) : undefined,
          });
          const headers = {};
          for (const h of ["content-type", "date", "location", "retry-after"]) if (r.headers.get(h)) headers[h] = r.headers.get(h);
          return res.writeHead(r.status, headers).end(Buffer.from(await r.arrayBuffer()));
        }
        // The rest is the site's files.
        const file = normalize(join(ROOT, decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname)));
        if (!file.startsWith(ROOT) || !statSync(file, { throwIfNoEntry: false })?.isFile()) return res.writeHead(404).end("Not found");
        res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" });
        createReadStream(file).pipe(res);
      } catch (e) {
        res.writeHead(502).end(String(e));
      }
    });
    await listen(server, port);
    servers.push(server);
  }

  return {
    TEAM,
    PORTAL_AUD: varOf("ACCESS_AUD"),
    SIGN_IN_AUD: varOf("SIGN_IN_AUD"),
    OWNER: varOf("FIRST_ACCOUNT_OWNERS").split(/[\s,]+/)[0],
    token,
    site,
    seen,
    /** Whether anyone is signed in at the site's Access now. */
    sessions: () => sessions.size,
    close: () => servers.forEach((s) => s.close()),
  };
}

const body = (req) => new Promise((ok, fail) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c)).on("end", () => ok(Buffer.concat(chunks))).on("error", fail);
});

const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

function loginPage(back) {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in (local stand-in for Access)</title>
<style>body{font-family:system-ui;background:#f4f4f4;margin:0;padding:2rem}form{background:#fff;max-width:22rem;margin:auto;padding:1.5rem;border-radius:.6rem;display:flex;flex-direction:column;gap:.8rem}input,button{font:inherit;padding:.6rem}</style>
<form method="post" action="/cdn-cgi/access/login">
<h1 style="margin:0;font-size:1.2rem">Pop's Radio sign-in</h1>
<p style="margin:0;color:#555">A local stand-in for Cloudflare Access: an email, and any PIN.</p>
<input type="hidden" name="redirect_url" value="${esc(back)}">
<label>Email <input id="email" name="email" type="email" required></label>
<label>One-time PIN <input id="pin" name="pin" inputmode="numeric"></label>
<button id="go" type="submit">Sign in</button>
</form>`;
}
