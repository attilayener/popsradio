// Cloudflare Access with Managed OAuth, played locally for the phone's sign-in check (#435),
// as #319 found the real one, so the app's whole flow runs on an emulator with no PIN to type:
//
//   GET  /radio/sign-in with no token        401, WWW-Authenticate: Bearer ... resource_metadata="…"
//   GET  /.well-known/cloudflare-access-protected-resource/radio/sign-in   names the authorization server
//   GET  /.well-known/oauth-authorization-server                           its endpoints, S256 only
//   POST /cdn-cgi/access/oauth/registration  a public client, for the app's redirect URI only
//   GET  /cdn-cgi/access/oauth/authorization PKCE S256 required; the Person is already signed in at
//                                            "Access", so it redirects straight back with a code
//   POST /cdn-cgi/access/oauth/token         the code and verifier for an opaque oauth:… token
//   POST /cdn-cgi/access/oauth/revoke
//   POST /radio/sign-in with Authorization: Bearer <token>
//        passed to the Worker at BASE with Cf-Access-Jwt-Assertion, a token signed as Access signs
//        one, for the sign-in app's audience, naming EMAIL. Without a good token: Access's 401.
//   GET  /_test/state                        what happened, for the check's asserts (no tokens)
//
// Before serving, it adds EMAIL to the first Account as a Person with no role and no Channels,
// through the Portal API as the Account's Owner. POST /_test/give then gives them the Channels
// in CHANNELS (refs, comma-separated), as the Owner would in the Portal.
// `wrangler dev` takes the certs from here when started with ADMIN_PLACEHOLDER on and
// ACCESS_CERTS_URL=http://127.0.0.1:<CERTS_PORT>/certs (never deployed).
//
//   BASE=http://127.0.0.1:8787 PORT=8799 CERTS_PORT=8798 PUBLIC=http://10.0.2.2:8799 \
//     EMAIL=pat@example.com CHANNELS=<ref> node android/ci/play-access.mjs
//
// PUBLIC is this server as the emulator reaches it. Prints "Access is up" once it's serving.

import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { playAccess } from "../../talk/fake-access.mjs";

const BASE = (process.env.BASE ?? "http://127.0.0.1:8787").replace(/\/$/, "");
const PORT = Number(process.env.PORT ?? 8799);
const CERTS_PORT = Number(process.env.CERTS_PORT ?? 8798);
const PUBLIC = (process.env.PUBLIC ?? `http://10.0.2.2:${PORT}`).replace(/\/$/, "");
const EMAIL = process.env.EMAIL;
const CHANNELS = (process.env.CHANNELS ?? "").split(",").filter(Boolean);
const REDIRECT = "nz.chrisbarlow.popsradio:/oauth/callback";
if (!EMAIL) throw new Error("EMAIL is the Person to sign in as");

const access = await playAccess({ certsPort: CERTS_PORT });

// The Person, added by the Account's Owner, with no Channels yet.
const portal = await fetch(`${BASE}/portal/api/people`, {
  method: "POST",
  headers: { "Cf-Access-Jwt-Assertion": await access.token(access.PORTAL_AUD, access.OWNER), "Content-Type": "application/json" },
  body: JSON.stringify({ who: EMAIL, role: "none", channels: [] }),
});
if (portal.status !== 201) throw new Error(`adding ${EMAIL}: HTTP ${portal.status} ${await portal.text()}`);
console.log(`${EMAIL} added to the first Account, with no Channels yet`);

const SIGN_IN = `${PUBLIC}/radio/sign-in`;
const RESOURCE_DOC = `${PUBLIC}/.well-known/cloudflare-access-protected-resource/radio/sign-in`;
const OAUTH = `${PUBLIC}/cdn-cgi/access/oauth`;
const ip = `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;

const clients = new Set();
const codes = new Map(); // code → { client, challenge, redirect, resource }
const tokens = new Set();
const state = { discovered: 0, registered: 0, authorized: 0, refusedAuthorize: [], tokens: 0, revoked: 0, signIns: [], refusedSignIns: 0 };

const json = (res, status, body, headers = {}) => res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(body));
const read = (req) => new Promise((ok, fail) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c)).on("end", () => ok(Buffer.concat(chunks))).on("error", fail);
});
const s256 = (v) => createHash("sha256").update(v).digest("base64url");
const challenge401 = (res) => res.writeHead(401, {
  "WWW-Authenticate": `Bearer realm="OAuth", error="invalid_token", error_description="Missing or invalid access token", resource_metadata="${RESOURCE_DOC}"`,
  "Content-Type": "text/html",
}).end("<p>Unauthorized</p>");

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, PUBLIC);
    const p = url.pathname;
    if (p === "/_test/state") return json(res, 200, state);
    if (p === "/_test/give" && req.method === "POST") {
      // The Owner gives the Person their Channels, in the Portal.
      const r = await fetch(`${BASE}/portal/api/people/${encodeURIComponent(EMAIL)}/channels`, {
        method: "PUT",
        headers: { "Cf-Access-Jwt-Assertion": await access.token(access.PORTAL_AUD, access.OWNER), "Content-Type": "application/json" },
        body: JSON.stringify({ channels: CHANNELS }),
      });
      return json(res, r.status, { status: r.status });
    }
    if (p === "/.well-known/cloudflare-access-protected-resource/radio/sign-in") {
      state.discovered++;
      return json(res, 200, { resource: SIGN_IN, authorization_servers: [PUBLIC] });
    }
    if (p === "/.well-known/oauth-authorization-server") {
      return json(res, 200, {
        issuer: PUBLIC,
        authorization_endpoint: `${OAUTH}/authorization`,
        token_endpoint: `${OAUTH}/token`,
        registration_endpoint: `${OAUTH}/registration`,
        revocation_endpoint: `${OAUTH}/revoke`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
      });
    }
    if (p === "/cdn-cgi/access/oauth/registration" && req.method === "POST") {
      // As Access: a browser's registration is refused; an app sends no Origin.
      if (req.headers.origin) return json(res, 400, { error: "invalid_client_metadata", error_description: "Origin not allowed" });
      const b = JSON.parse((await read(req)).toString());
      if (JSON.stringify(b.redirect_uris) !== JSON.stringify([REDIRECT])) return json(res, 400, { error: "invalid_redirect_uri" });
      if (b.token_endpoint_auth_method !== "none") return json(res, 400, { error: "invalid_client_metadata" });
      const client = randomBytes(12).toString("hex");
      clients.add(client);
      state.registered++;
      return json(res, 201, { client_id: client, client_name: b.client_name, redirect_uris: b.redirect_uris, token_endpoint_auth_method: "none" });
    }
    if (p === "/cdn-cgi/access/oauth/authorization") {
      const q = url.searchParams;
      const refuse = (why) => {
        state.refusedAuthorize.push(why);
        return res.writeHead(400, { "Content-Type": "text/plain" }).end(`refused: ${why}`);
      };
      if (!clients.has(q.get("client_id"))) return refuse("unknown client");
      if (q.get("redirect_uri") !== REDIRECT) return refuse("redirect_uri");
      if (q.get("response_type") !== "code") return refuse("response_type");
      if (!q.get("code_challenge") || q.get("code_challenge_method") !== "S256") return refuse("PKCE S256 is required");
      if (!q.get("state")) return refuse("state");
      const code = randomBytes(16).toString("base64url");
      codes.set(code, { client: q.get("client_id"), challenge: q.get("code_challenge"), resource: q.get("resource") });
      state.authorized++;
      // Signed in at "Access" already, and consent given: straight back to the app.
      const back = `${REDIRECT}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(q.get("state"))}`;
      return res.writeHead(302, { Location: back }).end();
    }
    if (p === "/cdn-cgi/access/oauth/token" && req.method === "POST") {
      const f = new URLSearchParams((await read(req)).toString());
      const c = codes.get(f.get("code"));
      codes.delete(f.get("code"));
      if (!c || f.get("grant_type") !== "authorization_code" || f.get("client_id") !== c.client || f.get("redirect_uri") !== REDIRECT) return json(res, 400, { error: "invalid_grant" });
      if (s256(f.get("code_verifier") ?? "") !== c.challenge) return json(res, 400, { error: "invalid_grant", error_description: "PKCE verification failed" });
      const token = `oauth:${randomBytes(24).toString("base64url")}`;
      tokens.add(token);
      state.tokens++;
      return json(res, 200, { access_token: token, token_type: "Bearer", expires_in: 3600 });
    }
    if (p === "/cdn-cgi/access/oauth/revoke" && req.method === "POST") {
      const f = new URLSearchParams((await read(req)).toString());
      if (tokens.delete(f.get("token"))) state.revoked++;
      return res.writeHead(200).end();
    }
    if (p === "/radio/sign-in") {
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
      if (!bearer || !tokens.has(bearer)) {
        state.refusedSignIns++;
        return challenge401(res);
      }
      const body = req.method === "POST" ? await read(req) : undefined;
      // Access swaps the token for its own JWT on the way to the origin, as Cf-Access-Jwt-Assertion.
      const r = await fetch(`${BASE}${p}${url.search}`, {
        method: req.method,
        redirect: "manual",
        headers: {
          ...(req.headers["content-type"] && { "Content-Type": req.headers["content-type"] }),
          ...(req.headers.origin && { Origin: req.headers.origin }),
          "Cf-Access-Jwt-Assertion": await access.token(access.SIGN_IN_AUD, EMAIL),
          "CF-Connecting-IP": ip,
        },
        body,
      });
      state.signIns.push({ status: r.status, origin: req.headers.origin ?? null });
      const headers = {};
      for (const h of ["content-type", "date", "retry-after"]) if (r.headers.get(h)) headers[h] = r.headers.get(h);
      return res.writeHead(r.status, headers).end(Buffer.from(await r.arrayBuffer()));
    }
    res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
  } catch (e) {
    res.writeHead(502, { "Content-Type": "text/plain" }).end(String(e));
  }
});
await new Promise((ok, fail) => server.once("error", fail).listen(PORT, "127.0.0.1", ok));
console.log(`Access is up on ${PORT}, as ${PUBLIC} from the emulator, certs on ${CERTS_PORT}`);

const stop = () => { server.close(); access.close(); process.exit(0); };
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
