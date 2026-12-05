// Smoke checks for signing in on a Radio (#321, docs/protocol.md "Signing In", "Signing
// Out", "Following a Person"), end to end against `wrangler dev`: a scripted Radio with its
// own key signs in for a Person with an Access token, lists and joins the Person's
// Channels, hears `channels` when an Owner gives the Person another, and is removed with
// the Person. Run by `npm test` after pairing.mjs.
//
//   node test/sign-in.mjs        # BASE and TOKEN as for smoke.mjs
//
// Access is played here: this script makes a signing key, serves its public half at
// http://127.0.0.1:$CERTS_PORT/certs (8798 unless set), and signs tokens as Access would,
// for the sign-in app (SIGN_IN_AUD) and for the Portal (ACCESS_AUD), from the audiences in
// wrangler.jsonc. So wrangler dev needs ADMIN_PLACEHOLDER on and that URL as its keys:
//
//   npx wrangler dev --local --var ADMIN_PLACEHOLDER:on --var ACCESS_CERTS_URL:http://127.0.0.1:8798/certs

import http from "node:http";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { testRadio } from "./pair-radio.mjs";
import { BASE, TOKEN, sleep, radio as member } from "./radio.mjs";

let passed = 0;
let failed = 0;
function check(ok, what) {
  ok ? passed++ : failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
}

const RUN = Math.random().toString(36).slice(2, 8);
const PORT = Number(process.env.CERTS_PORT ?? 8798);
const ip = () => `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;

// The audiences, team and first Account's Owner, as wrangler.jsonc has them.
const config = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const varOf = (name) => config.match(new RegExp(`"${name}":\\s*"([^"]*)"`))?.[1] ?? "";
const TEAM = varOf("ACCESS_TEAM_DOMAIN");
const PORTAL_AUD = varOf("ACCESS_AUD");
const SIGN_IN_AUD = varOf("SIGN_IN_AUD");
const OWNER = varOf("FIRST_ACCOUNT_OWNERS").split(/[\s,]+/)[0];

// Access, played: a key of this run's own, its public half served as the team's certs.
const KID = `smoke-${RUN}`;
const pair = await webcrypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await webcrypto.subtle.exportKey("jwk", pair.publicKey)), kid: KID, alg: "RS256", use: "sig" };
const certs = http.createServer((_, res) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ keys: [jwk] })));
await new Promise((ok, fail) => certs.once("error", fail).listen(PORT, "127.0.0.1", ok));

const part = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
/** A token as Access signs one, for `aud`, naming `email`. `claims` override any. */
async function accessToken(aud, email, claims = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = `${part({ alg: "RS256", kid: KID, typ: "JWT" })}.${part({ aud: [aud], iss: `https://${TEAM}`, email, iat: now, exp: now + 600, ...claims })}`;
  const sig = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(head));
  return `${head}.${Buffer.from(sig).toString("base64url")}`;
}

/** The Portal API as the first Account's Owner. */
async function portal(path, method = "GET", body) {
  const res = await fetch(`${BASE}/portal/api${path}`, {
    method,
    headers: { "Cf-Access-Jwt-Assertion": await accessToken(PORTAL_AUD, OWNER), ...(body !== undefined && { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: res.status === 204 ? null : await res.json().catch(() => null) };
}
const adminChannel = (name) =>
  fetch(`${BASE}/admin/channels?token=${encodeURIComponent(TOKEN ?? "")}`, { method: "POST", body: JSON.stringify({ name }), headers: { "Content-Type": "application/json" } }).then((r) => r.json());

/** POST /radio/sign-in from `radio`, carrying `token` (none for null), as the sign-in app passes it on. */
async function signIn(radio, token, body = { alg: "Ed25519", model: "smoke" }) {
  const text = JSON.stringify(body);
  const url = await radio.signUrl("POST", `${BASE}/radio/sign-in`, text);
  const res = await fetch(url, {
    method: "POST",
    body: text,
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": IP, ...(token && { "Cf-Access-Jwt-Assertion": token }) },
  });
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
}

const IP = ip();
const PAT = `pat-${RUN}@example.com`;

try {
  console.log("Signing in on a Radio (#321)");
  const [kitchen, hall] = await Promise.all([`sk-${RUN}`, `sh-${RUN}`].map(adminChannel));
  if (!kitchen?.ref || !hall?.ref) throw new Error("making this run's Channels through the admin API: it answers only under wrangler dev, with ADMIN_PLACEHOLDER on");
  const me = await portal("/me");
  if (me.status !== 200) throw new Error(`the Portal refused this script's Access token (${me.status}): start wrangler dev with --var ACCESS_CERTS_URL:http://127.0.0.1:${PORT}/certs`);
  const added = await portal("/people", "POST", { who: PAT, role: "none", channels: [kitchen.ref] });
  check(added.status === 201, `the Owner adds ${PAT} on ${kitchen.name} (${added.status})`);

  const radio = await testRadio({ ip: IP });
  const none = await signIn(radio, null);
  check(none.status === 401 && none.body?.error === "Not signed in", "no sign-in token: 401 Not signed in");
  const portalToken = await signIn(radio, await accessToken(PORTAL_AUD, PAT));
  check(portalToken.status === 401 && portalToken.body?.error === "Not signed in", "a Portal token instead: 401 Not signed in");
  await sleep(2100);
  const stale = await signIn(radio, await accessToken(SIGN_IN_AUD, PAT, { iat: Math.floor(Date.now() / 1000) - 660 }));
  check(stale.status === 401 && stale.body?.error === "Not signed in", "a sign-in token issued 11 minutes ago: 401 Not signed in");
  await sleep(2100);
  const nobody = await signIn(radio, await accessToken(SIGN_IN_AUD, `nobody-${RUN}@example.com`));
  check(nobody.status === 403 && nobody.body?.error === "Not in an Account", "a Person in no Account: 403 Not in an Account");

  await sleep(2100);
  const name = `Pat's ${RUN}`;
  const done = await signIn(radio, await accessToken(SIGN_IN_AUD, PAT), { alg: "Ed25519", model: "smoke", name });
  check(done.status === 200 && done.body?.state === "signed-in" && done.body.radio === name && done.body.person === PAT && !!done.body.account?.id, `the Radio signs in for Pat with its own key: ${JSON.stringify(done.body)}`);
  check(!!done.headers.get("date") && ![...done.headers.keys()].some((h) => h.startsWith("access-control-")), "with a Date header and no CORS");
  const record = (await portal("/changes")).body?.list ?? [];
  check(record.filter((e) => e.action === "signed in Radio" && e.name === name).length === 1, "one signed in Radio entry in the Account's record");

  const signedGet = async (path, query = "") => radio.signUrl("GET", `${BASE}${path}`, "", { query });
  const list = async () => {
    await sleep(1100); // one list a second per key
    const r = await fetch(await signedGet("/radio/channels"));
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  let listed = await list();
  check(listed.status === 200 && listed.body?.radio === name && listed.body.list.map((c) => c.ref).join() === kitchen.ref, `its list is Pat's Channels: ${listed.body?.list?.map((c) => c.name)}`);

  const tokenQuery = `token=${encodeURIComponent(TOKEN ?? "")}`;
  const on = member(null, name, { url: await signedGet(`/ref/${kitchen.ref}/ws`, tokenQuery), protocols: ["overline.v1"], ping: 10_000 });
  check(await on.opened, "it joins Pat's first Channel by reference");
  let closedWith = null;
  on.ws.addEventListener("close", (e) => (closedWith = [e.code, e.reason]));
  const joined = await on.waitFor((m) => m.t === "joined");
  check(joined?.members?.some((m) => m.name === name), "as its own name");

  const given = await portal(`/people/${encodeURIComponent(PAT)}/channels`, "PUT", { channels: [kitchen.ref, hall.ref] });
  check(given.status === 200, `the Owner gives Pat ${hall.name} too (${given.status})`);
  check(!!(await on.waitFor((m) => m.t === "channels")), 'the signed-in Radio hears {"t":"channels"}');
  listed = await list();
  check(listed.status === 200 && listed.body?.list.map((c) => c.ref).join() === `${kitchen.ref},${hall.ref}`, `and its list is the new one: ${listed.body?.list?.map((c) => c.name)}`);

  const gone = await portal(`/people/${encodeURIComponent(PAT)}`, "DELETE");
  check(gone.status === 204, `the Owner removes Pat (${gone.status})`);
  // The service's close frame comes at once, but under wrangler dev the close handshake
  // ends only after workerd's 10 s wait, so the reason is read once it has.
  await Promise.race([on.closed, sleep(15000)]);
  check(closedWith?.[0] === 1000 && closedWith[1] === "removed", `the Radio's connection is closed with 1000 removed (${JSON.stringify(closedWith)}, readyState ${on.ws.readyState})`);
  listed = await list();
  check(listed.status === 410 && listed.body?.error === "Removed", `its next signed request: 410 Removed (${listed.status})`);

  // Signing out, from a second Radio of a second Person.
  const sam = `sam-${RUN}@example.com`;
  check((await portal("/people", "POST", { who: sam, role: "none", channels: [kitchen.ref] })).status === 201, `the Owner adds ${sam}`);
  const other = await testRadio({ ip: IP });
  const samIn = await signIn(other, await accessToken(SIGN_IN_AUD, sam), { alg: "Ed25519", model: "smoke" });
  check(samIn.status === 200 && samIn.body?.radio && !samIn.body.radio.includes("@"), `Sam's Radio signs in without a name, and is named from its model (${samIn.body?.radio})`);
  const out = await other.request("POST", "/radio/sign-out", {});
  check(out.status === 200 && out.body?.state === "signed-out", "it signs out: 200 signed-out");
  const again = await other.request("POST", "/radio/sign-out", {});
  check(again.status === 410 && again.body?.error === "Removed", "and again: 410 Removed");
  await portal(`/people/${encodeURIComponent(sam)}`, "DELETE");

  await on.close();
} catch (e) {
  check(false, String(e?.message ?? e));
} finally {
  certs.close();
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
