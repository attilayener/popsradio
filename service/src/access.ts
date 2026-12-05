// The Cloudflare Access check on the Portal's admin API (#204).
//
// Access stands in front of popsradio.chrisbarlow.nz/portal and lets in only the
// Admins its policy names. It hands each request it lets through a signed token in
// the Cf-Access-Jwt-Assertion header. The service checks that token itself, so a
// request that reaches the Worker some other way (pops-api.chrisbarlow.nz directly)
// is refused: Access is not trusted just because the path is right.
//
// The token is RS256, signed with one of the keys the team publishes at
// <team>/cdn-cgi/access/certs. Its aud must be the Portal app's audience tag
// (ACCESS_AUD) and its iss the team domain (ACCESS_TEAM_DOMAIN); both are plain vars
// in wrangler.jsonc.
//
// A Person signing in on a Radio (#321, docs/protocol.md "Signing In") is the same check
// against another Access app, "Pop's Radio sign-in" on /radio/sign-in (#319): its audience
// tag is SIGN_IN_AUD, and its token must name an email and have been issued in the last
// 10 minutes. A Portal token is refused there, and a sign-in token on the Portal.

export type Refusal =
  | "missing"
  | "malformed"
  | "unknown key"
  | "bad signature"
  | "wrong audience"
  | "wrong issuer"
  | "expired"
  | "not yet valid"
  | "too old"
  | "not set up";

export interface VerifyOpts {
  aud: string;
  issuer: string; // https://<team>.cloudflareaccess.com
  keys: JsonWebKey[]; // each with its kid
  now: number; // seconds
  /** If set, a token issued (its iat) more than this many seconds ago is refused, as is one with no iat. */
  maxAge?: number;
}

const SKEW = 60; // seconds of clock difference allowed either way

const fromB64url = (s: string): Uint8Array => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};

function parse(s: string): Record<string, unknown> | null {
  try {
    const o = JSON.parse(new TextDecoder().decode(fromB64url(s)));
    return o && typeof o === "object" && !Array.isArray(o) ? o : null;
  } catch {
    return null;
  }
}

/** Who `jwt` names (and their email, if it has one) if it is a good Access token for the app `o.aud`, else why not. */
export async function verifyAccess(jwt: string | null, o: VerifyOpts): Promise<{ admin: string; email?: string } | Refusal> {
  if (!o.aud || !o.issuer) return "not set up";
  if (!jwt) return "missing";
  const parts = jwt.split(".");
  if (parts.length !== 3) return "malformed";
  const [h, p, s] = parts;
  const head = parse(h);
  const claims = parse(p);
  if (!head || !claims || head.alg !== "RS256") return "malformed";

  const jwk = o.keys.find((k) => (k as JsonWebKey & { kid?: string }).kid === head.kid);
  if (!jwk) return "unknown key";
  let ok = false;
  try {
    const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, fromB64url(s), new TextEncoder().encode(`${h}.${p}`));
  } catch {
    ok = false;
  }
  if (!ok) return "bad signature";

  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(o.aud)) return "wrong audience";
  if (claims.iss !== o.issuer) return "wrong issuer";
  if (typeof claims.exp !== "number" || claims.exp + SKEW <= o.now) return "expired";
  if (typeof claims.nbf === "number" && claims.nbf - SKEW > o.now) return "not yet valid";
  if (o.maxAge !== undefined) {
    if (typeof claims.iat !== "number" || claims.iat + o.maxAge < o.now) return "too old";
    if (claims.iat - SKEW > o.now) return "not yet valid";
  }
  return { admin: adminOf(claims), ...(typeof claims.email === "string" && claims.email && { email: claims.email }) };
}

/**
 * Who the token is for, as the record of changes names them (#252): the person's email,
 * or `service:<client id>` for an Access service token, which has no email but carries
 * its client ID as common_name. `admin` if it has neither.
 */
function adminOf(claims: Record<string, unknown>): string {
  if (typeof claims.email === "string" && claims.email) return claims.email;
  if (typeof claims.common_name === "string" && claims.common_name) return `service:${claims.common_name}`;
  return "admin";
}

// The team's public keys, fetched once and kept for ten minutes. Access rotates
// them every few weeks and publishes the next one ahead of time; an unknown kid
// fetches them again at once.
let cached: { url: string; keys: JsonWebKey[]; at: number } | null = null;
const KEEP_MS = 10 * 60 * 1000;

/**
 * Where the team's keys are: <team>/cdn-cgi/access/certs. Local only: under `wrangler dev`
 * with ADMIN_PLACEHOLDER on, ACCESS_CERTS_URL may name a stand-in, such as the smoke
 * checks' own key at http://127.0.0.1:8798/certs, so they can sign Access tokens. Never set
 * on the deployed service, where ADMIN_PLACEHOLDER is off and it is ignored.
 */
function certsUrl(issuer: string, env: Env): string {
  const e = env as Env & { ADMIN_PLACEHOLDER?: string; ACCESS_CERTS_URL?: string };
  return e.ADMIN_PLACEHOLDER === "on" && e.ACCESS_CERTS_URL ? e.ACCESS_CERTS_URL : `${issuer}/cdn-cgi/access/certs`;
}

async function teamKeys(url: string, fresh: boolean): Promise<JsonWebKey[]> {
  if (!fresh && cached && cached.url === url && Date.now() - cached.at < KEEP_MS) return cached.keys;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Access certs: ${r.status}`);
  const keys = ((await r.json()) as { keys?: JsonWebKey[] }).keys ?? [];
  cached = { url, keys, at: Date.now() };
  return keys;
}

/** `jwt` checked against the Access app `aud` of the team in ACCESS_TEAM_DOMAIN: who it names, or null, logging why. */
async function verified(jwt: string, env: Env, aud: string, what: string, maxAge?: number): Promise<{ admin: string; email?: string } | null> {
  const team = env.ACCESS_TEAM_DOMAIN ?? "";
  const issuer = team ? `https://${team}` : "";
  const url = certsUrl(issuer, env);
  const now = Math.floor(Date.now() / 1000);
  try {
    let got = await verifyAccess(jwt, { aud, issuer, keys: issuer ? await teamKeys(url, false) : [], now, maxAge });
    if (got === "unknown key") got = await verifyAccess(jwt, { aud, issuer, keys: await teamKeys(url, true), now, maxAge });
    if (typeof got === "string") {
      console.log(`${what} refused: ${got}`);
      return null;
    }
    return got;
  } catch (e) {
    console.log(`${what} refused: ${e}`);
    return null;
  }
}

/**
 * Who a Cf-Access-Jwt-Assertion token names (their email, or service:<client id>) if it
 * is a good Access token for the Portal app, else null. Only the identity seam
 * (src/identity.ts) asks: it reads the header.
 */
export async function accessPerson(jwt: string, env: Env): Promise<string | null> {
  return (await verified(jwt, env, env.ACCESS_AUD ?? "", "access token"))?.admin ?? null;
}

/** How long ago a sign-in token may have been issued: 10 minutes (docs/protocol.md "Signing In"). */
export const SIGN_IN_MAX_AGE = 10 * 60;

/**
 * The email a Cf-Access-Jwt-Assertion token names if it is a good token from the sign-in
 * app (SIGN_IN_AUD, #319), issued in the last 10 minutes, else null. A service token,
 * which names no email, is no Person signing in. Only the identity seam asks.
 */
export async function signInPerson(jwt: string, env: Env): Promise<string | null> {
  const aud = (env as Env & { SIGN_IN_AUD?: string }).SIGN_IN_AUD ?? "";
  return (await verified(jwt, env, aud, "sign-in token", SIGN_IN_MAX_AGE))?.email ?? null;
}
