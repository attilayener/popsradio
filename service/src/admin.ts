// The admin API for the Account's Channels (#203), which the Portal (#205) uses.
// Pop's Radio's own, not Overline. Every answer is JSON.
//
// The Portal reaches it at popsradio.chrisbarlow.nz/portal/api/channels, behind
// Cloudflare Access, and the service checks Access's token on every request (#204),
// through the identity seam (src/identity.ts): a Person or a Steward gets in. The
// paths below are relative to that, or to /admin/channels.
//
//   GET    /admin/channels              {"list": [Channel, …]} in order, archived ones included
//   POST   /admin/channels              {"name"} → 201 Channel, last in the order; 409 if the name is taken
//   PATCH  /admin/channels/<ref>        {"name"} renames; {"archived": true|false} archives or brings back
//   PUT    /admin/channels/order        {"refs": [every Channel's ref, each once]} → {"list"}
//   DELETE /admin/channels/<ref>        204; 409 unless archived. Removes its Transcripts
//
// A Channel is {"ref", "name", "position", "archived"}. Names follow the join URL's
// rule: 1 to 32 of a-z, 0-9 and '-'. 400 for a bad body, 404 for an unknown ref.
//
// Each change above is recorded in the Account with the Admin who made it (#252):
//
//   GET    /portal/api/changes?limit=N  {"list": [ChangeEntry, …]} newest first; N 1 to 500, default 50
//   GET    /admin/changes?limit=N       the same, under the local-only rule below
//
// And the Account's Radios (#206, RFC 0003, "The Admin's claim"):
//
//   GET    /portal/api/radios                 {"list": [Radio, …]} the paired Radios, by name
//   GET    /portal/api/radios/code/<code>     {"model", "name", "registered"}: what a live Pairing code belongs to
//   POST   /portal/api/radios                 {"code", "name", "channels": [ref, …]} → 201 Radio. 404 for an
//                                             unknown or expired code; 409 if a Radio has the name
//   DELETE /portal/api/radios/<ref>           204: removed, and its key refused for good. 404 if unknown
//   POST   /portal/api/radios/forget-waiting  {"forgot": n}: every Radio still waiting for an Admin
//
// A Radio is {"ref", "name", "model", "channels": [{"ref", "name"}, …], "addedBy", "addedAt"}.
// A code may be typed in either case, with spaces or hyphens; a character outside its
// alphabet is 400. The same routes are under /admin/radios, by the local-only rule below.
//
// ChangeEntry is in src/account.ts. The Admin is the email from Access's token,
// `service:<client id>` for an Access service token, or `local` for /admin/channels.
//
// TEMPORARY(hack day): /admin/channels, without Access, for local checks only. It's off
// unless the ADMIN_PLACEHOLDER var is "on", and then it needs the test token, `?token=`. Turn
// it on only for `wrangler dev`: `--var ADMIN_PLACEHOLDER:on` (CI does), or a line in
// .dev.vars. wrangler.jsonc never sets it, so the deployed service answers 404, as if
// there were no admin API. (Under `wrangler dev` the request's host is the deployed
// domain, so the host can't tell this laptop from production.)

import type { Change } from "./account.ts";
import type { Refused } from "./radios.ts";
import { account, CHANNEL_RE } from "./params.ts";
import { hasTestToken, identify } from "./identity.ts";

const json = (body: object | null, status = 200) =>
  new Response(body === null ? null : JSON.stringify(body), { status, headers: body === null ? {} : { "Content-Type": "application/json" } });

const REFUSED: Record<Exclude<Change, object>, [number, string]> = {
  taken: [409, "That name is taken in the Account"],
  unknown: [404, "No such Channel"],
  "not archived": [409, "Archive the Channel before deleting it"],
  "bad order": [400, "Give every Channel's ref, each once"],
  deleting: [409, "The Channel is being deleted"],
};

function answer(result: Change): Response {
  if (typeof result === "string") {
    const [status, error] = REFUSED[result];
    return json({ error }, status);
  }
  return json(result);
}

async function body(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = await request.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const goodName = (n: unknown): n is string => typeof n === "string" && CHANNEL_RE.test(n);

/** /admin/channels and /admin/changes: the local-only way in, behind ADMIN_PLACEHOLDER and the test token. */
export async function admin(request: Request, env: Env, url: URL): Promise<Response> {
  const on = (env as Env & { ADMIN_PLACEHOLDER?: string }).ADMIN_PLACEHOLDER === "on";
  if (!on || !hasTestToken(await identify(request, env))) return new Response("Not found\n", { status: 404 });
  if (url.pathname === "/admin/changes") return changes(request, env, url);
  if (url.pathname.startsWith("/admin/radios")) return radios(request, env, url.pathname.replace(/^\/admin\/radios/, ""), "local");
  return channels(request, env, url.pathname.replace(/^\/admin\/channels/, ""), "local");
}

/** /portal/api/channels and /portal/api/changes: the Portal's way in, for Admins that Access let through. */
export async function portalApi(request: Request, env: Env, url: URL): Promise<Response> {
  const who = await identify(request, env);
  if (who.kind !== "person" && who.kind !== "steward") return json({ error: "Sign in through the Portal" }, 401);
  const by = who.who;
  if (url.pathname === "/portal/api/changes") return changes(request, env, url);
  if (url.pathname.startsWith("/portal/api/radios")) return radios(request, env, url.pathname.replace(/^\/portal\/api\/radios/, ""), by);
  return channels(request, env, url.pathname.replace(/^\/portal\/api\/channels/, ""), by);
}

const RADIO_REFUSED: Record<Refused, [number, string]> = {
  "bad code": [400, "Check the code: six of 2-9 and A-Z, without 0 O 1 I L U"],
  "no code": [404, "No Radio is waiting with that code. It may have run out: the Radio shows a new one"],
  "bad name": [400, "Give a name: 1 to 32 characters"],
  taken: [409, "A Radio in the Account has that name"],
  "bad channels": [400, "Tick at least one Channel, each once, none archived"],
  unknown: [404, "No such Radio"],
};

const refusedRadio = (why: Refused) => json({ error: RADIO_REFUSED[why][1] }, RADIO_REFUSED[why][0]);

/** The routes, given the path after .../radios, for the Admin `by`. */
async function radios(request: Request, env: Env, path: string, by: string): Promise<Response> {
  const reg = account(env);
  const method = request.method;
  if (path === "" && method === "GET") return json({ list: await reg.listRadios() });
  if (path === "" && method === "POST") {
    const b = await body(request);
    const chosen = b?.channels;
    if (typeof b?.code !== "string" || typeof b.name !== "string" || !Array.isArray(chosen) || !chosen.every((c) => typeof c === "string")) {
      return json({ error: "Give code, name and channels: a list of Channel refs" }, 400);
    }
    const added = await reg.addRadio(b.code, b.name, chosen, by);
    return typeof added === "string" ? refusedRadio(added) : json(added, 201);
  }
  if (path === "/forget-waiting" && method === "POST") return json({ forgot: await reg.forgetWaiting() });
  const code = /^\/code\/([^/]{1,32})$/.exec(path)?.[1];
  if (code !== undefined && method === "GET") {
    const found = await reg.peekCode(decodeURIComponent(code));
    return typeof found === "string" ? refusedRadio(found) : json(found);
  }
  const ref = /^\/([0-9a-f]{32})$/.exec(path)?.[1];
  if (ref && method === "DELETE") {
    const gone = await reg.removeRadio(ref, by);
    return gone === true ? json(null, 204) : refusedRadio(gone);
  }
  return json({ error: "No such admin route" }, 404);
}

/** The record of changes, newest first: `limit` of them, 50 unless it says, 500 at most. */
async function changes(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== "GET") return json({ error: "Only GET" }, 405);
  const given = url.searchParams.get("limit");
  if (given !== null && !/^[1-9]\d{0,8}$/.test(given)) return json({ error: "limit is a whole number from 1" }, 400);
  const limit = given === null ? 50 : Math.min(Number(given), 500);
  return json({ list: await account(env).changes(limit) });
}

/** The routes, given the path after .../channels, for the Admin `by`. */
async function channels(request: Request, env: Env, path: string, by: string): Promise<Response> {
  const reg = account(env);
  const method = request.method;

  if (path === "" && method === "GET") return json({ list: await reg.list() });
  if (path === "" && method === "POST") {
    const b = await body(request);
    if (!goodName(b?.name)) return json({ error: "Give a name: 1 to 32 of a-z, 0-9 and -" }, 400);
    const made = await reg.create(b.name, by);
    return typeof made === "string" ? answer(made) : json(made, 201);
  }
  if (path === "/order" && method === "PUT") {
    const b = await body(request);
    if (!Array.isArray(b?.refs) || !b.refs.every((r) => typeof r === "string")) return json({ error: "Give refs: a list" }, 400);
    const list = await reg.reorder(b.refs, by);
    return typeof list === "string" ? answer(list) : json({ list });
  }

  const ref = /^\/([0-9a-f]{32})$/.exec(path)?.[1];
  if (ref && method === "PATCH") {
    const b = await body(request);
    if (!b || (b.name === undefined) === (b.archived === undefined)) return json({ error: "Give one of name or archived" }, 400);
    if (b.name !== undefined) return goodName(b.name) ? answer(await reg.rename(ref, b.name, by)) : json({ error: "Give a name: 1 to 32 of a-z, 0-9 and -" }, 400);
    if (typeof b.archived !== "boolean") return json({ error: "archived is true or false" }, 400);
    const done = await reg.setArchived(ref, b.archived, by);
    if (typeof done === "string") return answer(done);
    // The object closes every Member and refuses joins and Transcripts while archived, so
    // a join looked up just before the register changed can't get in after. It applies
    // only the newest change, so two requests that cross leave it as the register is
    // (#256). Brought back, joins are refused until this call lands: a Radio tries again.
    await env.CHANNEL.get(env.CHANNEL.idFromName(done.object)).setArchived(b.archived, done.change);
    return json(done.entry);
  }
  if (ref && method === "DELETE") {
    // From here the Channel can't be brought back, so the delete can't half happen.
    const gone = await reg.startDelete(ref);
    if (typeof gone === "string") return answer(gone);
    // Transcripts first: if that fails, the Channel is still listed and can be deleted again.
    await env.CHANNEL.get(env.CHANNEL.idFromName(gone.object)).erase();
    return (await reg.remove(ref, by)) ? json(null, 204) : answer("unknown");
  }
  return json({ error: "No such admin route" }, 404);
}
