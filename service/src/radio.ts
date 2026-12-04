// The Radio-facing routes under /radio/ (RFC 0003). For now only POST /radio/pair: a
// Radio registers its key and gets a Pairing code, or hears it has been added.
//
// Every answer is JSON, errors as {"error": "..."}, and carries Date, which a Radio
// sets its clock by (RFC 0003, "Clocks").

import { checkSigned } from "./signed.ts";
import { account } from "./params.ts";

const json = (body: object, status = 200, more: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", Date: new Date().toUTCString(), ...more } });

/** POST /radio/pair. */
export async function radioPair(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return json({ error: "Only POST" }, 405, { Allow: "POST" });
  const signed = await checkSigned(request);
  if ("status" in signed) return json({ error: signed.error }, signed.status);

  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(signed.body));
  } catch {
    return json({ error: "The body is JSON" }, 400);
  }
  const b = body as { alg?: unknown; model?: unknown } | null;
  if (!b || typeof b !== "object" || b.alg !== "Ed25519") return json({ error: "alg is Ed25519" }, 400);
  const model = b.model ?? null;
  if (model !== null && (typeof model !== "string" || [...model].length < 1 || [...model].length > 32 || /[\u0000-\u001f\u007f]/.test(model))) {
    return json({ error: "model is 1 to 32 characters" }, 400);
  }

  const answer = await account(env).pair(signed.key, signed.nonce, model, await ipHash(request));
  return json(answer.body, answer.status, "retryAfter" in answer && answer.retryAfter ? { "Retry-After": String(Math.max(1, answer.retryAfter)) } : {});
}

/** The caller's address, hashed: the limit on new keys needs to tell addresses apart, not know them. */
async function ipHash(request: Request): Promise<string> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`overline-pair:${ip}`));
  return [...new Uint8Array(digest).slice(0, 12)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
