// Cloudflare Turnstile (#331, spec #327 "Beta Applications"): the beta form's check that a
// person, not a bot, sent it, with no puzzle for people. The page shows the widget with
// the site key (GET /beta/turnstile) and sends the token it gives; the service asks
// Cloudflare's siteverify whether the token is good, with the secret.
//
// The site key is the TURNSTILE_SITE_KEY var, and the secret the TURNSTILE_SECRET secret.
// Tests give the Worker a stand-in as TURNSTILE (test/accounts-world.mjs), so they never
// reach Cloudflare.
//
// TEMPORARY(#329): until #329 makes the live widget, TURNSTILE_SITE_KEY is Cloudflare's
// published test site key, which always passes, and with that key and no secret set the
// service uses the matching test secret, which passes only the test token. With any other
// site key and no secret, every check fails closed. #329 swaps the var and puts the secret.

/** TEMPORARY(#329): Cloudflare's test site key: a visible widget that always passes. */
export const TEST_SITE_KEY = "1x00000000000000000000AA";
/** TEMPORARY(#329): Cloudflare's test secret that passes the test token. */
const TEST_SECRET = "1x0000000000000000000000000000000AA";

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** Asks whether a widget's token is good. True or false; null if it couldn't be asked. */
export interface HumanCheck {
  verify(token: string, ip: string | null): Promise<boolean | null>;
}

/** The site key the beta page shows the widget with. */
export function siteKey(env: Env): string {
  return (env as Env & { TURNSTILE_SITE_KEY?: string }).TURNSTILE_SITE_KEY || TEST_SITE_KEY;
}

/** The secret for siteverify, or null if there is none to use. */
function secret(env: Env): string | null {
  const set = (env as Env & { TURNSTILE_SECRET?: string }).TURNSTILE_SECRET;
  if (set) return set;
  return siteKey(env) === TEST_SITE_KEY ? TEST_SECRET : null; // TEMPORARY(#329)
}

/** The service's check: the TURNSTILE stand-in if there is one, otherwise Cloudflare's siteverify. */
export function humanCheckOf(env: Env): HumanCheck {
  const standIn = (env as Env & { TURNSTILE?: HumanCheck }).TURNSTILE;
  if (standIn) return standIn;
  return {
    async verify(token, ip) {
      const key = secret(env);
      if (key === null) {
        console.error("turnstile: no TURNSTILE_SECRET for this site key (#329)");
        return null;
      }
      const form = new FormData();
      form.append("secret", key);
      form.append("response", token);
      if (ip) form.append("remoteip", ip);
      try {
        const r = await fetch(SITEVERIFY, { method: "POST", body: form });
        if (!r.ok) return null;
        const got = (await r.json()) as { success?: boolean; "error-codes"?: string[] };
        if (!got.success) console.log(`turnstile: refused ${(got["error-codes"] ?? []).join(" ")}`);
        return got.success === true;
      } catch (e) {
        console.error("turnstile: siteverify unreachable", e);
        return null;
      }
    },
  };
}
