// The admin API for the Account's Channels (#203), which the Portal (#205) uses.
// Pop's Radio's own, not Overline. Every answer is JSON.
//
// The Portal reaches it at popsradio.chrisbarlow.nz/portal/api/channels, behind
// Cloudflare Access, and the service checks Access's token on every request (#204,
// src/access.ts). The paths below are relative to that, or to /admin/channels.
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
// TEMPORARY(hack day): /admin/channels, without Access, for local checks only. It's off
// unless the ADMIN_PLACEHOLDER var is "on", and then it needs the test token, `?token=`. Turn
// it on only for `wrangler dev`: `--var ADMIN_PLACEHOLDER:on` (CI does), or a line in
// .dev.vars. wrangler.jsonc never sets it, so the deployed service answers 404, as if
// there were no admin API. (Under `wrangler dev` the request's host is the deployed
// domain, so the host can't tell this laptop from production.)

import type { Change } from "./account";
import { account, CHANNEL_RE } from "./params";
import { tokenOk } from "./token";
import { accessAdmin } from "./access";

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

/** /admin/channels: the local-only way in, behind ADMIN_PLACEHOLDER and the test token. */
export async function admin(request: Request, env: Env, url: URL): Promise<Response> {
  const on = (env as Env & { ADMIN_PLACEHOLDER?: string }).ADMIN_PLACEHOLDER === "on";
  if (!on || !(await tokenOk(url.searchParams.get("token"), env))) return new Response("Not found\n", { status: 404 });
  return channels(request, env, url.pathname.replace(/^\/admin\/channels/, ""));
}

/** /portal/api/channels: the Portal's way in, for Admins that Access let through. */
export async function portalApi(request: Request, env: Env, url: URL): Promise<Response> {
  if (!(await accessAdmin(request, env))) return json({ error: "Sign in through the Portal" }, 401);
  return channels(request, env, url.pathname.replace(/^\/portal\/api\/channels/, ""));
}

/** The routes, given the path after .../channels. */
async function channels(request: Request, env: Env, path: string): Promise<Response> {
  const reg = account(env);
  const method = request.method;

  if (path === "" && method === "GET") return json({ list: await reg.list() });
  if (path === "" && method === "POST") {
    const b = await body(request);
    if (!goodName(b?.name)) return json({ error: "Give a name: 1 to 32 of a-z, 0-9 and -" }, 400);
    const made = await reg.create(b.name);
    return typeof made === "string" ? answer(made) : json(made, 201);
  }
  if (path === "/order" && method === "PUT") {
    const b = await body(request);
    if (!Array.isArray(b?.refs) || !b.refs.every((r) => typeof r === "string")) return json({ error: "Give refs: a list" }, 400);
    const list = await reg.reorder(b.refs as string[]);
    return typeof list === "string" ? answer(list) : json({ list });
  }

  const ref = /^\/([0-9a-f]{32})$/.exec(path)?.[1];
  if (ref && method === "PATCH") {
    const b = await body(request);
    if (!b || (b.name === undefined) === (b.archived === undefined)) return json({ error: "Give one of name or archived" }, 400);
    if (b.name !== undefined) return goodName(b.name) ? answer(await reg.rename(ref, b.name)) : json({ error: "Give a name: 1 to 32 of a-z, 0-9 and -" }, 400);
    if (typeof b.archived !== "boolean") return json({ error: "archived is true or false" }, 400);
    const found = await reg.objectOf(ref);
    if (found === "unknown") return answer(found);
    if (found.deleting) return answer("deleting");
    const channel = env.CHANNEL.get(env.CHANNEL.idFromName(found.object));
    // The Channel's object refuses joins and Transcripts while it's archived, so a
    // join that was looked up just before the register changed can't get in after.
    if (!b.archived) await channel.reopen(); // before the register lets joins through again
    const done = await reg.setArchived(ref, b.archived);
    // An archived Channel leaves every Radio: whoever is on it now is closed.
    if (b.archived && typeof done !== "string") await channel.closeAll("archived");
    return answer(done);
  }
  if (ref && method === "DELETE") {
    // From here the Channel can't be brought back, so the delete can't half happen.
    const gone = await reg.startDelete(ref);
    if (typeof gone === "string") return answer(gone);
    // Transcripts first: if that fails, the Channel is still listed and can be deleted again.
    await env.CHANNEL.get(env.CHANNEL.idFromName(gone.object)).erase();
    return (await reg.remove(ref)) ? json(null, 204) : answer("unknown");
  }
  return json({ error: "No such admin route" }, 404);
}
