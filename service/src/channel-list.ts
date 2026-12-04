// A paired Radio's Channel list (#207, RFC 0004 "The Channel list"), and telling it
// when its list changes ("Learning that the list changed").
//
//   GET /radio/channels?key=…&ts=…&nonce=…&sig=…     signed as RFC 0003 says
//   If-None-Match: "<etag>"
//
//   200 {"radio": <its name>, "list": [{"ref","name"}, …]} with an ETag
//   304 unchanged; 400, 401, 403 `not paired`, 410 `removed` from the signature (#206);
//   429 more than one a second for a key, with Retry-After. Errors are {"error": …}.
//
// The list is the Account's order with only the Radio's Channels, archived ones left
// out. The ETag is a hash of the answer, so it changes whenever anything in it does.
//
// When an Admin's change alters any paired Radio's answer, every connection that Radio
// has open by reference, on any Channel, hears {"t":"channels"} (changed(), below). So
// a Radio just taken off a Channel hears it on that Channel too.

import type { ChannelEntry } from "./account.ts";
import { account } from "./params.ts";
import { pairing as pairingFor, type Pairing, type PairedRadio } from "./paired.ts";

export interface ChannelList {
  radio: string;
  list: { ref: string; name: string }[];
}

const json = (body: object, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

/** The Radio's answer, given the Account's Channels in order. */
export function listFor(radio: PairedRadio, channels: ChannelEntry[]): ChannelList {
  const mine = new Set(radio.channels);
  return { radio: radio.name, list: channels.filter((c) => mine.has(c.ref) && !c.archived).map(({ ref, name }) => ({ ref, name })) };
}

/** A strong ETag: the answer's SHA-256, base64url, cut to 22 characters (132 bits). */
async function etagOf(list: ChannelList): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(list))));
  return `"${btoa(String.fromCharCode(...hash)).replace(/\+/g, "-").replace(/\//g, "_").slice(0, 22)}"`;
}

/** If-None-Match names this ETag (compared weakly, as RFC 9110 has it for If-None-Match). */
function unchanged(ifNoneMatch: string | null, etag: string): boolean {
  if (ifNoneMatch === null) return false;
  return ifNoneMatch.split(",").some((t) => {
    const tag = t.trim().replace(/^W\//, "");
    return tag === "*" || tag === etag;
  });
}

/** Each paired Radio's ETag, by its reference. */
async function etags(env: Env, pairing: Pairing): Promise<Map<string, string>> {
  const radios = await pairing.radios();
  if (radios.length === 0) return new Map();
  const channels = await account(env).list();
  return new Map(await Promise.all(radios.map(async (r) => [r.ref, await etagOf(listFor(r, channels))] as const)));
}

/**
 * Runs an Admin's change, then tells every paired Radio whose answer it altered: on every
 * Channel in use, each connection that Radio joined by reference hears {"t":"channels"}.
 * Every Channel, not only those on its lists, so a Radio just taken off one hears it
 * there. An archived Channel has closed its Members already. Returns the change's answer.
 */
export async function changed(env: Env, change: () => Promise<Response>, pairing: Pairing = pairingFor(env)): Promise<Response> {
  const before = await etags(env, pairing);
  const answer = await change();
  const after = await etags(env, pairing);
  const radios = [...new Set([...before.keys(), ...after.keys()])].filter((r) => before.get(r) !== after.get(r));
  if (radios.length === 0) return answer;
  const reg = account(env);
  const inUse = (await reg.list()).filter((c) => !c.archived);
  await Promise.all(
    inUse.map(async (c) => {
      const found = await reg.resolveRef(c.ref);
      if (typeof found === "string") return;
      try {
        await env.CHANNEL.get(env.CHANNEL.idFromName(found.object)).channels(radios);
      } catch (e) {
        console.error("channels not sent", c.ref, e); // the change stands; the hourly fetch catches it up
      }
    }),
  );
  return answer;
}

export async function radioChannels(request: Request, env: Env, url: URL, pairing: Pairing = pairingFor(env)): Promise<Response> {
  if (request.method !== "GET") return json({ error: "GET only" }, 405);
  const signed = await pairing.verify(request, url, null);
  if (!("radio" in signed)) return json({ error: signed.error }, signed.status);
  if (!(await pairing.allow(signed.radio.key, 1000))) return json({ error: "too many" }, 429, { "Retry-After": "1" });
  const answer = listFor(signed.radio, await account(env).list());
  const etag = await etagOf(answer);
  if (unchanged(request.headers.get("If-None-Match"), etag)) return new Response(null, { status: 304, headers: { ETag: etag } });
  return json(answer, 200, { ETag: etag });
}
