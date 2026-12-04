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

export type Refusal =
  | "missing"
  | "malformed"
  | "unknown key"
  | "bad signature"
  | "wrong audience"
  | "wrong issuer"
  | "expired"
  | "not yet valid"
  | "not set up";

export interface VerifyOpts {
  aud: string;
  issuer: string; // https://<team>.cloudflareaccess.com
  keys: JsonWebKey[]; // each with its kid
  now: number; // seconds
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

/** The Admin if `jwt` is a good Access token for the Portal app, else why not. */
export async function verifyAccess(jwt: string | null, o: VerifyOpts): Promise<{ admin: string } | Refusal> {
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
  return { admin: adminOf(claims) };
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
let cached: { issuer: string; keys: JsonWebKey[]; at: number } | null = null;
const KEEP_MS = 10 * 60 * 1000;

async function teamKeys(issuer: string, fresh: boolean): Promise<JsonWebKey[]> {
  if (!fresh && cached && cached.issuer === issuer && Date.now() - cached.at < KEEP_MS) return cached.keys;
  const r = await fetch(`${issuer}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error(`Access certs: ${r.status}`);
  const keys = ((await r.json()) as { keys?: JsonWebKey[] }).keys ?? [];
  cached = { issuer, keys, at: Date.now() };
  return keys;
}

type AccessEnv = Env & { ACCESS_AUD?: string; ACCESS_TEAM_DOMAIN?: string };

/** The Admin (email, or service:<client id>) if the request came through Access for the Portal app, else null. */
export async function accessAdmin(request: Request, env: Env): Promise<string | null> {
  const { ACCESS_AUD: aud = "", ACCESS_TEAM_DOMAIN: team = "" } = env as AccessEnv;
  const issuer = team ? `https://${team}` : "";
  const jwt = request.headers.get("Cf-Access-Jwt-Assertion");
  const now = Math.floor(Date.now() / 1000);
  try {
    let got = await verifyAccess(jwt, { aud, issuer, keys: issuer && jwt ? await teamKeys(issuer, false) : [], now });
    if (got === "unknown key") got = await verifyAccess(jwt, { aud, issuer, keys: await teamKeys(issuer, true), now });
    if (typeof got === "string") {
      console.log(`portal api refused: ${got}`);
      return null;
    }
    return got.admin;
  } catch (e) {
    console.log(`portal api refused: ${e}`);
    return null;
  }
}
