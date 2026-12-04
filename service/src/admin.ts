// The admin API for an Account (#203), which the Portal (#205) uses: its Channels, its
// record of changes, its Persons' roles, and the Accounts a Person is in (#337). Pop's
// Radio's own, not Overline. Every answer is JSON.
//
// The Portal reaches it at popsradio.chrisbarlow.nz/portal/api, behind Cloudflare Access,
// and the service checks Access's token on every request (#204), through the identity
// seam (src/identity.ts): a Person or a Steward gets in. The paths below are relative to
// that, or to /admin for the local-only way in.
//
//   GET    /accounts                {"who", "list": [{"account", "name", "role"}, …]} the Accounts the
//                                   Person is in, oldest first, with their role in each. Not in an Account:
//                                   any Person, and a Person in none gets an empty list
//
// Every other route acts in one Account (#334, #337): the one the request names in its
// Pops-Account header (the Account's id, from /accounts), or, with none named, the one
// Account the Person is in. A Person in several who names none gets 400; one not in the
// Account named, or in none, gets 404 `No such Account`, as if it didn't exist, and no
// register is asked. Then each route checks the Person's role in that Account, deny by
// default (spec #327, "Roles"): a route with no role rule is refused, 403, as is a role
// the rule doesn't name. A refused request writes nothing.
//
//   GET    /channels                {"list": [Channel, …]} in order, archived ones included     Owner, Admin
//   POST   /channels                {"name"} → 201 Channel, last in the order; 409 if taken      Owner, Admin
//   PATCH  /channels/<ref>          {"name"} renames; {"archived": true|false}                  Owner, Admin
//   PUT    /channels/order          {"refs": [every Channel's ref, each once]} → {"list"}       Owner, Admin
//   DELETE /channels/<ref>          204; 409 unless archived. Removes its Transcripts           Owner, Admin
//   GET    /changes?limit=N         {"list": [ChangeEntry, …]} newest first; N 1 to 500, def. 50 Owner, Admin
//   GET    /people                  {"list": [{"who", "role"}, …]}                              Owner, Admin
//   PATCH  /people/<who>            {"role": "owner"|"admin"|"none"} → {"who", "role"}           Owner
//   DELETE /people/<who>            204: the Person leaves the Account. Their own only, for now Anyone
//
// A Channel is {"ref", "name", "position", "archived"}. Names follow the join URL's
// rule: 1 to 32 of a-z, 0-9 and '-'. 400 for a bad body, 404 for an unknown ref or
// Person, 405 for a method a path doesn't have. <who> is the Person's email (or
// `service:<client id>`), URL-encoded. An Account always has an Owner: making the last
// Owner anything else, or the last Owner leaving, is 409.
//
// Each change above is recorded in the Account with who made it (#252, #337); see
// ChangeEntry in src/account.ts. That's the email from Access's token, `service:<client
// id>` for an Access service token, or `local` for /admin.
//
// And the Account's Radios (#206, RFC 0003, "The Admin's claim"):
//
//   GET    /radios                 {"list": [Radio, …]} the paired Radios, by name                Owner, Admin
//   GET    /radios/code/<code>     {"model", "name", "registered"}: what a live Pairing code      Owner, Admin
//                                  belongs to
//   POST   /radios                 {"code", "name", "channels": [ref, …]} → 201 Radio. 404 for an  Owner, Admin
//                                  unknown or expired code; 409 if a Radio in the Account has the name
//   DELETE /radios/<ref>           204: removed, and its key refused for good. 404 if unknown.     Owner, Admin
//                                  Its connections on every Channel in use are closed (#280)
//   POST   /radios/forget-waiting  {"forgot": n}: every key still waiting for an Admin             Owner, Admin
//
// And an Admin's changes to a paired Radio (#280), from the Radio's side and the Channel's:
//
//   PATCH  /radios/<ref>           {"name"} renames it; {"channels": [ref, …]} sets the Channels   Owner, Admin
//                                  it is on → Radio. 409 if another Radio has the name
//   GET    /channels/<ref>/members {"list": [{"ref", "name", "model", "on"}, …]}: the paired       Owner, Admin
//                                  Radios with the Channel, by name; `on` if on it now
//   PUT    /channels/<ref>/members/<radio ref>  adds the Radio to the Channel → Radio            Owner, Admin
//   DELETE /channels/<ref>/members/<radio ref>  takes the Radio off the Channel → Radio          Owner, Admin
//
// A Radio's Channels are Channels in use, each once, and may be none (then it shows a
// Pairing code again, as #206 has it); 400 otherwise. They are kept in the Account's
// order, which is the order on the Radio (RFC 0004). An archived Channel it was on stays
// on it. A change that changes nothing writes no entry and tells the Radio nothing.
//
// Every change that alters a paired Radio's Channel list sends {"t":"channels"} to that
// Radio's connections by reference, within the Account (#207, RFC 0004; see src/channel-list.ts).
//
// A Radio is {"ref", "name", "model", "channels": [{"ref", "name"}, …], "addedBy", "addedAt"}.
// A code may be typed in either case, with spaces or hyphens; a character outside its
// alphabet is 400. A key waiting for an Admin is in no Account: it waits in the directory
// (src/directory.ts). Adding it moves it into the Account the request is in, and from then
// the directory sends the Radio's key to that Account only (#334).
//
// TEMPORARY(hack day): /admin/channels, /admin/changes and /admin/radios, without Access, for local
// checks only. Off unless the ADMIN_PLACEHOLDER var is "on", and then it needs the test
// token, `?token=`, and acts on the first Account as an Owner, as the test token does
// everywhere (#334). Turn it on only for `wrangler dev`: `--var ADMIN_PLACEHOLDER:on` (CI
// does), or a line in .dev.vars. wrangler.jsonc never sets it, so the deployed service
// answers 404, as if there were no admin API. (Under `wrangler dev` the request's host is
// the deployed domain, so the host can't tell this laptop from production.)

import type { Account, Change, PersonRefusal, Role } from "./account.ts";
import type { Refused } from "./radios.ts";
import { CHANNEL_RE } from "./params.ts";
import { hasTestToken, identify } from "./identity.ts";
import { ACCOUNT_HEADER, accountOf, directory, registerOf, seatOf } from "./which-account.ts";
import { changed } from "./channel-list.ts";

type Register = DurableObjectStub<Account>;

const json = (body: object | null, status = 200) =>
  new Response(body === null ? null : JSON.stringify(body), { status, headers: body === null ? {} : { "Content-Type": "application/json" } });

const REFUSED: Record<Exclude<Change, object> | PersonRefusal, [number, string]> = {
  taken: [409, "That name is taken in the Account"],
  unknown: [404, "No such Channel"],
  "not archived": [409, "Archive the Channel before deleting it"],
  "bad order": [400, "Give every Channel's ref, each once"],
  deleting: [409, "The Channel is being deleted"],
  "no person": [404, "No such Person in the Account"],
  "last owner": [409, "An Account always has an Owner: make someone else an Owner first"],
};

function answer(result: Change): Response {
  return typeof result === "string" ? refused(result) : json(result);
}

function refused(why: keyof typeof REFUSED): Response {
  const [status, error] = REFUSED[why];
  return json({ error }, status);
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
const ROLES: readonly Role[] = ["owner", "admin", "none"];
const isRole = (r: unknown): r is Role => ROLES.includes(r as Role);

/** A request in one Account, by someone with a role there. */
export interface Ctx {
  request: Request;
  env: Env;
  url: URL;
  /** The Account's id, and its register. */
  account: string;
  reg: Register;
  /** Who is asking, as the record of changes names them, and their role in the Account. */
  by: string;
  role: Role;
}

/** One admin route: its method and path (after /portal/api or /admin), and the roles it lets in. */
export interface Route {
  method: string;
  path: RegExp;
  /** Who may use it (spec #327, "Roles"). A route without one is refused to everyone. */
  roles?: readonly Role[];
  run(c: Ctx, match: RegExpExecArray): Promise<Response>;
}

const OWNERS: readonly Role[] = ["owner"];
const ADMINS: readonly Role[] = ["owner", "admin"];
const ANYONE: readonly Role[] = ROLES;
const REF = "([0-9a-f]{32})";
const CODE = "([^/]{1,32})";

/** Every route in an Account, each with its role rule. */
export const ROUTES: readonly Route[] = [
  { method: "GET", path: /^\/channels$/, roles: ADMINS, run: async (c) => json({ list: await c.reg.list() }) },
  { method: "POST", path: /^\/channels$/, roles: ADMINS, run: create },
  { method: "PUT", path: /^\/channels\/order$/, roles: ADMINS, run: reorder },
  { method: "PATCH", path: new RegExp(`^/channels/${REF}$`), roles: ADMINS, run: patchChannel },
  { method: "DELETE", path: new RegExp(`^/channels/${REF}$`), roles: ADMINS, run: deleteChannel },
  { method: "GET", path: /^\/changes$/, roles: ADMINS, run: changes },
  { method: "GET", path: /^\/people$/, roles: ADMINS, run: async (c) => json({ list: await c.reg.people() }) },
  { method: "PATCH", path: /^\/people\/([^/]+)$/, roles: OWNERS, run: setRole },
  { method: "DELETE", path: /^\/people\/([^/]+)$/, roles: ANYONE, run: leave },
  { method: "GET", path: /^\/radios$/, roles: ADMINS, run: async (c) => json({ list: await c.reg.listRadios() }) },
  { method: "POST", path: /^\/radios$/, roles: ADMINS, run: addRadio },
  { method: "GET", path: new RegExp(`^/radios/code/${CODE}$`), roles: ADMINS, run: peekCode },
  { method: "DELETE", path: new RegExp(`^/radios/${REF}$`), roles: ADMINS, run: removeRadio },
  { method: "POST", path: /^\/radios\/forget-waiting$/, roles: ADMINS, run: forgetWaiting },
  { method: "PATCH", path: new RegExp(`^/radios/${REF}$`), roles: ADMINS, run: editRadio },
  { method: "GET", path: new RegExp(`^/channels/${REF}/members$`), roles: ADMINS, run: members },
  { method: "PUT", path: new RegExp(`^/channels/${REF}/members/${REF}$`), roles: ADMINS, run: (c, m) => setMember(c, m, true) },
  { method: "DELETE", path: new RegExp(`^/channels/${REF}/members/${REF}$`), roles: ADMINS, run: (c, m) => setMember(c, m, false) },
];

/** /admin/channels, /admin/changes and /admin/radios: the local-only way in, behind ADMIN_PLACEHOLDER and the test token. */
export async function admin(request: Request, env: Env, url: URL): Promise<Response> {
  const on = (env as Env & { ADMIN_PLACEHOLDER?: string }).ADMIN_PLACEHOLDER === "on";
  const who = on ? await identify(request, env) : null;
  if (!who || !hasTestToken(who)) return new Response("Not found\n", { status: 404 });
  const account = await accountOf(who, env);
  if (account === null) return json({ error: "No such Account" }, 404);
  const c = { request, env, url, account, reg: registerOf(env, account), by: "local", role: "owner" as const };
  return serve(ROUTES, c, url.pathname.replace(/^\/admin/, ""));
}

/** /portal/api/…: the Portal's way in, for Persons that Access let through. `routes` is for the tests. */
export async function portalApi(request: Request, env: Env, url: URL, routes: readonly Route[] = ROUTES): Promise<Response> {
  const who = await identify(request, env);
  if (who.kind !== "person" && who.kind !== "steward") return json({ error: "Sign in through the Portal" }, 401);
  const path = url.pathname.replace(/^\/portal\/api/, "");
  if (path === "/accounts") return request.method === "GET" ? accounts(env, who.who) : json({ error: "Only GET" }, 405);

  const seat = await seatOf(who.who, request, env);
  if (seat === "unnamed") return json({ error: `You're in more than one Account: say which, in the ${ACCOUNT_HEADER} header` }, 400);
  if (seat === null) return json({ error: "No such Account" }, 404);
  return serve(routes, { request, env, url, ...seat, reg: registerOf(env, seat.account), by: who.who }, path);
}

/** The route for `path`, if `c.role` may use it. */
function serve(routes: readonly Route[], c: Ctx, path: string): Promise<Response> | Response {
  const here = routes.filter((r) => r.path.test(path));
  if (here.length === 0) return json({ error: "No such admin route" }, 404);
  const route = here.find((r) => r.method === c.request.method);
  if (!route) return json({ error: `Only ${here.map((r) => r.method).join(" or ")}` }, 405);
  if (!route.roles?.includes(c.role)) return json({ error: "Your role in this Account can't do that" }, 403);
  const run = () => route.run(c, route.path.exec(path)!);
  // A change may alter a paired Radio's Channel list, which it then hears (#207). A GET changes nothing.
  return c.request.method === "GET" ? run() : changed(c.env, c.account, run);
}

/** The Accounts `who` is in, oldest first, with their role in each as its register has it. */
async function accounts(env: Env, who: string): Promise<Response> {
  const list = await Promise.all(
    (await directory(env).accountsOf(who)).map(async ({ account }) => {
      const reg = registerOf(env, account);
      const role = await reg.roleOf(who);
      return role === null ? null : { account, name: await reg.name(), role };
    }),
  );
  return json({ who: who.toLowerCase(), list: list.filter((a) => a !== null) });
}

const RADIO_REFUSED: Record<Refused | "bad edit", [number, string]> = {
  "bad edit": [400, "Give Channels in use in the Account, each once"],
  "bad code": [400, "Check the code: six of 2-9 and A-Z, without 0 O 1 I L U"],
  "no code": [404, "No Radio is waiting with that code. It may have run out: the Radio shows a new one"],
  "bad name": [400, "Give a name: 1 to 32 characters"],
  taken: [409, "A Radio in the Account has that name"],
  "bad channels": [400, "Tick at least one Channel, each once, none archived"],
  unknown: [404, "No such Radio"],
};

const refusedRadio = (why: keyof typeof RADIO_REFUSED) => json({ error: RADIO_REFUSED[why][1] }, RADIO_REFUSED[why][0]);


/**
 * An Admin adds the Radio a Pairing code belongs to, in the Account the request is in.
 * A paired Radio of this Account's with no Channels left shows its code from the Account
 * itself, so that is tried first. Otherwise the code is a waiting key's, in the directory:
 * the name and Channels are checked here first, then the directory hands the key over and
 * names this Account as its own, and then the Account adds it. If the Account refuses it
 * after all (a name taken in between), the directory has the key waiting again.
 */
async function addRadio(c: Ctx): Promise<Response> {
  const b = await body(c.request);
  const chosen = b?.channels;
  if (typeof b?.code !== "string" || typeof b.name !== "string" || !Array.isArray(chosen) || !chosen.every((x) => typeof x === "string")) {
    return json({ error: "Give code, name and channels: a list of Channel refs" }, 400);
  }
  const own = await c.reg.addRadio(b.code, b.name, chosen, c.by);
  if (own !== "no code") return typeof own === "string" ? refusedRadio(own) : json(own, 201);
  const dir = directory(c.env);
  const peeked = await dir.peekCode(b.code);
  if (typeof peeked === "string") return refusedRadio(peeked);
  const unfit = await c.reg.checkClaim(b.name, chosen);
  if (unfit !== null) return refusedRadio(unfit);
  const waiting = await dir.claimCode(b.code, c.account);
  if (typeof waiting === "string") return refusedRadio(waiting);
  const added = await c.reg.adopt(waiting, b.name, chosen, c.by);
  if (typeof added !== "string") return json(added, 201);
  await dir.unclaim(waiting);
  return refusedRadio(added);
}

/** What a live Pairing code belongs to: one of this Account's Radios, or a key waiting in the directory. */
async function peekCode(c: Ctx, [, encoded]: RegExpExecArray): Promise<Response> {
  let code: string;
  try {
    code = decodeURIComponent(encoded);
  } catch {
    return refusedRadio("bad code");
  }
  const own = await c.reg.peekCode(code);
  if (own !== "no code") return typeof own === "string" ? refusedRadio(own) : json(own);
  const waiting = await directory(c.env).peekCode(code);
  return typeof waiting === "string" ? refusedRadio(waiting) : json(waiting);
}

/**
 * Removes a Radio (#206), then closes its connections on every Channel in use (#280, RFC
 * 0003 "Removal"): it reconnects, meets 410 `removed`, and goes back to its pairing screen.
 */
async function removeRadio(c: Ctx, [, ref]: RegExpExecArray): Promise<Response> {
  const gone = await c.reg.removeRadio(ref, c.by);
  if (gone !== true) return refusedRadio(gone);
  await Promise.all(
    (await c.reg.objectsInUse()).map(async (object) => {
      try {
        await c.env.CHANNEL.get(c.env.CHANNEL.idFromName(object)).closeRadio(ref);
      } catch (e) {
        // The removal stands: its key is refused, so its next join meets the 410.
        console.error("removed Radio not closed", ref, object, e);
      }
    }),
  );
  return json(null, 204);
}

/** An Admin renames a paired Radio, or sets its Channels (#280). */
async function editRadio(c: Ctx, [, ref]: RegExpExecArray): Promise<Response> {
  const b = await body(c.request);
  if (!b || (b.name === undefined) === (b.channels === undefined)) return json({ error: "Give one of name or channels" }, 400);
  if (b.name !== undefined) {
    if (typeof b.name !== "string") return refusedRadio("bad name");
    const done = await c.reg.editRadio(ref, { name: b.name }, c.by);
    return typeof done === "string" ? refusedRadio(done) : json(done);
  }
  if (!Array.isArray(b.channels) || !b.channels.every((x) => typeof x === "string")) return json({ error: "Give channels: a list of Channel refs" }, 400);
  const done = await c.reg.editRadio(ref, { channels: b.channels }, c.by);
  return typeof done === "string" ? refusedRadio(done === "bad channels" ? "bad edit" : done) : json(done);
}

/** A Channel's Members (#280): the paired Radios with it, and which are on it now. */
async function members(c: Ctx, [, channel]: RegExpExecArray): Promise<Response> {
  const found = await c.reg.members(channel);
  if (found === "unknown") return refused("unknown");
  const on = new Set(await c.env.CHANNEL.get(c.env.CHANNEL.idFromName(found.object)).radiosOn().catch(() => [] as string[]));
  return json({ list: found.radios.map((r) => ({ ...r, on: on.has(r.ref) })) });
}

/** Adds a paired Radio to a Channel, or takes it off (#280). */
async function setMember(c: Ctx, [, channel, ref]: RegExpExecArray, member: boolean): Promise<Response> {
  const done = await c.reg.setMember(channel, ref, member, c.by);
  if (done === "no channel") return refused("unknown");
  return typeof done === "string" ? refusedRadio(done === "bad channels" ? "bad edit" : done) : json(done);
}

/**
 * Forgets every key still waiting for an Admin (RFC 0003, "When the waiting keys are
 * full"). Waiting keys are in no Account yet, so this is the directory's list, which every
 * Account's Radios wait in: a Radio whose key is forgotten registers again on its next
 * poll, with a new code.
 */
async function forgetWaiting(c: Ctx): Promise<Response> {
  return json({ forgot: await directory(c.env).forgetWaiting() });
}

/** The record of changes, newest first: `limit` of them, 50 unless it says, 500 at most. */
async function changes(c: Ctx): Promise<Response> {
  const given = c.url.searchParams.get("limit");
  if (given !== null && !/^[1-9]\d{0,8}$/.test(given)) return json({ error: "limit is a whole number from 1" }, 400);
  const limit = given === null ? 50 : Math.min(Number(given), 500);
  return json({ list: await c.reg.changes(limit) });
}

async function create(c: Ctx): Promise<Response> {
  const b = await body(c.request);
  if (!goodName(b?.name)) return json({ error: "Give a name: 1 to 32 of a-z, 0-9 and -" }, 400);
  const made = await c.reg.create(b.name, c.by);
  return typeof made === "string" ? answer(made) : json(made, 201);
}

async function reorder(c: Ctx): Promise<Response> {
  const b = await body(c.request);
  if (!Array.isArray(b?.refs) || !b.refs.every((r) => typeof r === "string")) return json({ error: "Give refs: a list" }, 400);
  const list = await c.reg.reorder(b.refs, c.by);
  return typeof list === "string" ? answer(list) : json({ list });
}

async function patchChannel(c: Ctx, [, ref]: RegExpExecArray): Promise<Response> {
  const b = await body(c.request);
  if (!b || (b.name === undefined) === (b.archived === undefined)) return json({ error: "Give one of name or archived" }, 400);
  if (b.name !== undefined) return goodName(b.name) ? answer(await c.reg.rename(ref, b.name, c.by)) : json({ error: "Give a name: 1 to 32 of a-z, 0-9 and -" }, 400);
  if (typeof b.archived !== "boolean") return json({ error: "archived is true or false" }, 400);
  const done = await c.reg.setArchived(ref, b.archived, c.by);
  if (typeof done === "string") return answer(done);
  // The object closes every Member and refuses joins and Transcripts while archived, so
  // a join looked up just before the register changed can't get in after. It applies
  // only the newest change, so two requests that cross leave it as the register is
  // (#256). Brought back, joins are refused until this call lands: a Radio tries again.
  await c.env.CHANNEL.get(c.env.CHANNEL.idFromName(done.object)).setArchived(b.archived, done.change);
  return json(done.entry);
}

async function deleteChannel(c: Ctx, [, ref]: RegExpExecArray): Promise<Response> {
  // From here the Channel can't be brought back, so the delete can't half happen.
  const gone = await c.reg.startDelete(ref);
  if (typeof gone === "string") return answer(gone);
  // Transcripts first: if that fails, the Channel is still listed and can be deleted again.
  await c.env.CHANNEL.get(c.env.CHANNEL.idFromName(gone.object)).erase();
  return (await c.reg.remove(ref, c.by)) ? json(null, 204) : answer("unknown");
}

/** <who> from the path, in lower case; null if it isn't good URL-encoding. */
function person(encoded: string): string | null {
  try {
    return decodeURIComponent(encoded).toLowerCase();
  } catch {
    return null;
  }
}

/**
 * An Owner gives a Person a role (#337). The register changes first, with its entry; then
 * the directory's index of it, so a retry after the index failed puts it right.
 */
async function setRole(c: Ctx, [, encoded]: RegExpExecArray): Promise<Response> {
  const who = person(encoded);
  const b = await body(c.request);
  if (who === null || !isRole(b?.role)) return json({ error: "Give a role: owner, admin or none" }, 400);
  const done = await c.reg.setRole(who, b.role, c.by);
  if (typeof done === "string") return refused(done);
  await directory(c.env).index(who, c.account, done.role);
  return json(done);
}

/**
 * A Person leaves the Account (#337). Only themselves for now: removing someone else,
 * and their Radios with them, is #339. The last Owner can't leave.
 */
async function leave(c: Ctx, [, encoded]: RegExpExecArray): Promise<Response> {
  const who = person(encoded);
  if (who === null) return json({ error: "Give the Person as their URL-encoded email" }, 400);
  if (who !== c.by.toLowerCase()) return json({ error: "Only leaving the Account yourself, for now" }, 403);
  const gone = await c.reg.leave(who);
  if (gone === true) await directory(c.env).forget(who, c.account);
  return gone === true ? json(null, 204) : refused(gone);
}
