// Joining by reference (#207, RFC 0004 "Joining by reference"):
//
//   wss://<host>/ref/<ref>/ws?token=<token>&key=…&ts=…&nonce=…&sig=…
//
// A paired Radio joins a Channel by its reference, signed as RFC 0003 says. The Member
// name is the Radio's own, from its record; a `name` it sends is ignored. Once joined,
// the connection is the same as one by name, and it hears {"t":"channels"} when its
// Radio's list changes (channel-list.ts). Answers before the upgrade, as the RFC lists:
//
//   400 Bad reference                  the reference breaks its syntax
//   401 Unauthorised                   the token (TEMPORARY(hack day), as on every route)
//   426                                not a WebSocket
//   400 No supported Overline version  RFC 0001
//   400, 401, 403 Not paired, 410 Removed   the signature (RFC 0003, #206)
//   404 No such Channel                no Channel has this reference, or it was deleted
//   404 The Channel is archived        it is archived
//   409 Channel full                   from the Channel's object, as today

import { account, REF_RE } from "./params.ts";
import { pairing as pairingFor, type Pairing } from "./paired.ts";
import { agree, NO_VERSION } from "./subprotocol.ts";
import { tokenOk } from "./token.ts";

export const BY_REFERENCE = /^\/ref\/([^/]+)\/ws$/;

const text = (body: string, status: number) => new Response(`${body}\n`, { status });

// The signature's refusals, as the join words them (RFC 0004's table).
const REFUSAL: Record<number, string> = { 403: "Not paired", 410: "Removed" };

export async function joinByReference(request: Request, env: Env, url: URL, pairing: Pairing = pairingFor(env)): Promise<Response> {
  const ref = BY_REFERENCE.exec(url.pathname)?.[1] ?? "";
  if (!REF_RE.test(ref)) return text("Bad reference", 400);
  if (!(await tokenOk(url.searchParams.get("token"), env))) return text("Unauthorised", 401);
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return text("Expected a WebSocket", 426);
  const agreed = agree(request.headers.get("Sec-WebSocket-Protocol"));
  if (!agreed) return text(NO_VERSION, 400);

  const signed = await pairing.verify(request, url, null);
  if (!("radio" in signed)) return text(REFUSAL[signed.status] ?? signed.error, signed.status);
  const { radio } = signed;
  if (!agreed.protocol) console.log(`no subprotocol: name=${JSON.stringify(radio.name)} ref=${ref}`);

  const found = await account(env).resolveRef(ref);
  if (found === "unknown") return text("No such Channel", 404);
  if (found === "archived") return text("The Channel is archived", 404);

  // The Channel's object reads the Member name and the Radio from the query it is given.
  const inner = new URL("https://channel/ws");
  inner.searchParams.set("name", radio.name);
  inner.searchParams.set("radio", radio.ref);
  return env.CHANNEL.get(env.CHANNEL.idFromName(found.object)).fetch(new Request(inner, request));
}
