// Waking a Radio (#312, RFC 0005, protocol "Waking a Radio"): a paired Radio registers its
// Push token for one of its Channels, and when a Turn is granted there the service pushes
// to each registered Radio that isn't on the Channel.
//
//   POST /radio/push?key=…&ts=…&nonce=…&sig=…       signed as RFC 0003 says
//   {"kind":"apns-ptt","token":"<hex>","env":"production"|"sandbox","ref":"<Channel ref>"}
//   {"kind":"apns-ptt","token":null}                 clears it
//
//   200 {"state":"registered"} or {"state":"cleared"}; 400 Bad push; 400, 401, 403 Not
//   paired, 410 Removed from the signature; 423 Account closed with Retry-After: 60 while
//   the Account is closed (#447); 404 No such Channel for a ref not on the Radio's list;
//   429 Too many past 10 a minute from a key, with Retry-After.
//
// No push goes out while the Account is closed (#447): its register wakes no one.
//
// The token is kept with the Radio's record in its Account (src/radios.ts), one per Radio,
// and forgotten when the Radio is removed or signed out, when its Channel leaves its list
// (channel-list.ts's changed() prunes them), and when APNs says it is no good.
//
// wake() is the Channel's half: after `granted` and `talking` have gone, it asks the
// Account for the tokens to push to and hands each to the APNs sender (src/apns.ts). It
// never retries, and never logs a token.

import { senderOf, type ApnsEnv } from "./apns.ts";
import { byKey, identify } from "./identity.ts";
import type { PushToken } from "./radios.ts";
import { allowedOrigin } from "./transcribe.ts";
import { accountOf, registerOf } from "./which-account.ts";
import { ACCOUNT_CLOSED, CLOSED_STATUS, RETRY_AFTER } from "./closed.ts";

/** An `apns-ptt` token: the bytes in lowercase hex, 2 to 400 characters. */
const APNS_TOKEN_RE = /^[0-9a-f]{2,400}$/;
const ENVS = new Set(["production", "sandbox"]);

function cors(request: Request): Record<string, string> {
  const origin = allowedOrigin(request.headers.get("Origin"));
  return origin
    ? {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Expose-Headers": "Date, Retry-After",
        Vary: "Origin",
      }
    : { Vary: "Origin" };
}

const json = (request: Request, body: object, status = 200, more: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", Date: new Date().toUTCString(), ...cors(request), ...more } });

/** The registration a body asks for: a token, null to clear, or undefined if it breaks a rule. */
export function parsePush(body: Uint8Array): PushToken | null | undefined {
  let b: unknown;
  try {
    b = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return undefined;
  }
  if (!b || typeof b !== "object") return undefined;
  const { kind, token, env, ref } = b as Record<string, unknown>;
  if (kind !== "apns-ptt") return undefined;
  if (token === null) return null;
  if (typeof token !== "string" || !APNS_TOKEN_RE.test(token)) return undefined;
  if (typeof env !== "string" || !ENVS.has(env) || typeof ref !== "string") return undefined;
  return { kind, token, env: env as ApnsEnv, ref };
}

/** POST /radio/push: the signed Radio registers or clears its Push token. */
export async function radioPush(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });
  if (request.method !== "POST") return json(request, { error: "Only POST" }, 405, { Allow: "POST, OPTIONS" });
  const body = new Uint8Array(await request.arrayBuffer());
  const signed = byKey(await identify(request, env, { body }));
  if ("error" in signed) return json(request, { error: signed.error }, signed.status);
  const account = await accountOf(signed.who, env);
  if (account === null) return json(request, { error: "Not paired" }, 403); // the key left its Account since the check
  if (await registerOf(env, account).closed()) return json(request, { error: ACCOUNT_CLOSED }, CLOSED_STATUS, RETRY_AFTER);
  const push = parsePush(body);
  if (push === undefined) return json(request, { error: "Bad push" }, 400);
  const done = await registerOf(env, account).registerPush(signed.radio.ref, signed.who.key, push);
  if (typeof done === "object") return json(request, { error: "Too many" }, 429, { "Retry-After": String(done.retryAfter) });
  if (done === "no channel") return json(request, { error: "No such Channel" }, 404);
  if (done === "unknown") return json(request, { error: "Not paired" }, 403); // removed since the check
  return json(request, { state: done });
}

/** APNs' answers that mean the token is no good: forget it (RFC 0005). */
const deadToken = (status: number, reason?: string) => status === 410 || (status === 400 && (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic"));

/**
 * A Turn was granted on the Channel `ref` in `account`: one push to each Radio with a
 * token registered for it, except the Radios `on` the Channel now. Sent once, never
 * retried; a token APNs refuses for good is forgotten. Without an APNs key it logs one
 * line and pushes nothing.
 */
export async function wake(env: Env, account: string, ref: string, on: string[]): Promise<void> {
  const reg = registerOf(env, account);
  const sender = senderOf(env);
  const targets = await reg.toWake(ref, on, sender !== null);
  if (targets.length === 0) return;
  if (sender === null) {
    console.log(`push: skipped ${targets.length}, no APNs key (APNS_KEY_P8, APNS_KEY_ID, APPLE_TEAM_ID unset)`);
    return;
  }
  await Promise.all(
    targets.map(async (t) => {
      const got = await sender.send({ token: t.token, env: t.env, payload: { ref } });
      if (got.status === 200) return;
      console.log(`push: APNs ${got.status} ${got.reason ?? ""} for Radio ${t.radio} (${t.env})`);
      if (deadToken(got.status, got.reason)) await reg.forgetPush(t.radio, t.token);
    }),
  );
}
