// Joining by reference (#207, RFC 0004 "Joining by reference"):
//
//   wss://<host>/ref/<ref>/ws?token=<token>&key=…&ts=…&nonce=…&sig=…
//
// A paired Radio joins a Channel by its reference, signed as RFC 0003 says. The identity
// seam checks the signature (src/identity.ts), and the reference is looked up in the
// Radio's own Account only (#334): another Account's reference answers as one in no
// Account does. The Member name is the Radio's own, from its record; a `name` it sends is
// ignored. Once joined, the connection is the same as one by name, and it hears
// {"t":"channels"} when its Radio's list changes (channel-list.ts). Answers before the
// upgrade, as the RFC lists:
//
//   400 Bad reference                  the reference breaks its syntax
//   426                                not a WebSocket
//   400 No supported Overline version  RFC 0001
//   400, 401, 403 Not paired, 410 Removed   the signature (RFC 0003); 400 unsigned; 401 for a Person
//   423 Account closed                 the Radio's Account is closed (#447), with Retry-After: 60
//   404 No such Channel                no Channel in the Radio's Account has this reference
//   404 The Channel is archived        it is archived
//   409 Channel full                   from the Channel's object, as today
//   400                                `replay` other than 1 (RFC 0005)
//
// With `replay=1` (RFC 0005, #314) the Channel's object sends the kept Turn after `joined`.
//
// TEMPORARY(hack day): the seam takes a good signature on its own, so the test token
// beside it isn't checked, as on /transcribe.

import { byKey, identify } from "./identity.ts";
import { REF_RE } from "./params.ts";
import { agree, NO_VERSION } from "./subprotocol.ts";
import { accountOf, registerOf } from "./which-account.ts";
import { addPaused } from "./quota.ts";
import { closedJoin } from "./closed.ts";

const text = (body: string, status: number) => new Response(`${body}\n`, { status });

/** GET /ref/<ref>/ws: a paired Radio joins one of its Account's Channels by reference. */
export async function joinByReference(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== "GET") return text("Only GET", 405);
  const ref = url.pathname.split("/")[2]; // the route is /ref/:reference/ws
  if (!REF_RE.test(ref)) return text("Bad reference", 400);
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return text("Expected a WebSocket", 426);
  const agreed = agree(request.headers.get("Sec-WebSocket-Protocol"));
  if (!agreed) return text(NO_VERSION, 400);
  // RFC 0005: `replay=1` asks for the Channel's kept Turn from its start; any other value,
  // or more than one, is 400 with no body, as the protocol's table has it.
  const replays = url.searchParams.getAll("replay");
  if (replays.length > 1 || (replays.length === 1 && replays[0] !== "1")) return new Response(null, { status: 400 });
  const replay = replays.length === 1;

  const signed = byKey(await identify(request, env));
  if ("error" in signed) return text(signed.error, signed.status);
  const { radio } = signed;
  if (!agreed.protocol) console.log(`no subprotocol: name=${JSON.stringify(radio.name)} ref=${ref}`);

  const account = await accountOf(signed.who, env);
  if (account === null) return text("Not paired", 403); // the key left its Account since the check
  const reg = registerOf(env, account);
  const found = await reg.resolveRef(ref);
  if (found === "closed") return closedJoin();
  if (found === "unknown") return text("No such Channel", 404);
  if (found === "archived") return text("The Channel is archived", 404);

  // The Channel's object reads the Member name and the Radio from the query it is given,
  // and, while the Account's Transcripts are paused, when they resume (RFC 0007).
  const inner = new URL("https://channel/ws");
  inner.searchParams.set("name", radio.name);
  inner.searchParams.set("radio", radio.ref);
  // Where the Channel is, so a Turn on it can wake its Radios (#312).
  inner.searchParams.set("account", account);
  inner.searchParams.set("ref", found.ref);
  if (replay) inner.searchParams.set("replay", "1");
  await addPaused(inner, reg, env);
  return env.CHANNEL.get(env.CHANNEL.idFromName(found.object)).fetch(new Request(inner, request));
}
