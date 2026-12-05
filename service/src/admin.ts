// The admin API for an Account (#203), which the Portal (#205) uses: its Channels, its
// record of changes, its Persons' roles, and the Accounts a Person is in (#337). Pop's
// Radio's own, not Overline. Every answer is JSON.
//
// The Portal reaches it at popsradio.chrisbarlow.nz/portal/api, behind Cloudflare Access,
// and the service checks Access's token on every request (#204), through the identity
// seam (src/identity.ts): a Person or a Steward gets in. The paths below are relative to
// that, or to /admin for the local-only way in.
//
//   GET    /accounts                {"who", "steward", "list": [{"account", "name", "role"}, …]} the Accounts
//                                   the Person is in, oldest first, with their role in each, and whether
//                                   they're a Steward (#331). Not in an Account: any Person, and a Person
//                                   in none gets an empty list. An Owner's entries also say "suspended" (#343)
//
// Every other route acts in one Account (#334, #337): the one the request names in its
// Pops-Account header (the Account's id, from /accounts), or, with none named, the one
// Account the Person is in. A Person in several who names none gets 400; one not in the
// Account named, or in none, gets 404 `No such Account`, as if it didn't exist, and no
// register is asked. Then each route checks the Person's role in that Account, deny by
// default (spec #327, "Roles"): a route with no role rule is refused, 403, as is a role
// the rule doesn't name. A refused request writes nothing.
//
// While a Steward has the Account suspended (#343, src/beta.ts), every route in it is
// refused, 403, whatever the role: an Owner's answer says so, {"error", "suspended": true};
// anyone else's only that the Account isn't open. Restored, they work again.
//
// While an Owner is deleting the Account (#345), every route in it but the deletion's own
// is refused too, 403, whatever the role: {"error", "deleting": {"started", "erases"}}, the
// day it is erased and that an Owner can cancel until then. GET /accounts says the same,
// "deleting", on every role's entry. A Steward's suspension and an Owner's deletion are
// apart: each is undone on its own, and the Account opens once neither holds.
//
// Deleting the Account (#345, spec #327 "Deleting an Account"), Owners only, and open while
// it is closed, so an Owner can always delete it or cancel:
//
//   POST   /account/deletion        {"confirm"} → {"started", "erases"}: the Account closes for     Owner
//                                   30 days, then everything in it is erased. "confirm" is its
//                                   name, or with none, its id: 400 otherwise, saying which.
//                                   409 if it is being deleted already
//   DELETE /account/deletion        → {"cancelled": true}: open again (unless a Steward has it      Owner
//                                   suspended). 409 if it isn't being deleted; 410 once the 30
//                                   days are up and it is being erased
//
// Its Radios see it closed, as a suspended Account's do (#447, RFC 0008, src/closed.ts):
// every connection closed with 1000 `closed`, and every request answered 423 `Account
// closed` with Retry-After, saying neither why nor when. Once erased, their keys are in no
// Account: 403 `Not paired` (docs/protocol.md, "Unknown and Removed Keys"), and they show
// their pairing screen.
//
//   GET    /channels                {"list": [Channel, …]} in order, archived ones included     Owner, Admin
//   POST   /channels                {"name", "region"?} → 201 Channel, last in the order, made   Owner, Admin
//                                   in "region" (#414), or with none the Account's region. 400
//                                   for a region not one of src/region.ts's; 409 if taken
//   PATCH  /channels/<ref>          {"name"} renames; {"archived": true|false}                  Owner, Admin
//   PUT    /channels/order          {"refs": [every Channel's ref, each once]} → {"list"}       Owner, Admin
//   DELETE /channels/<ref>          204; 409 unless archived. Removes its Transcripts           Owner, Admin
//   PUT    /channels/<ref>/region   {"region"} → Channel: moves the Channel in use to another     Owner, Admin
//                                   region (#415). Its new object there keeps its reference, name,
//                                   Transcripts and Private; its Members are closed and join again
//                                   at once. 400 for a region not one of src/region.ts's; 409 if
//                                   it is in that region already, archived, or still moving to
//                                   another region; 503 if the move stopped part way: send it
//                                   again to finish, and nothing is lost. Archiving it is 409 until
//                                   then
//   GET    /changes?limit=N         {"list": [ChangeEntry, …]} newest first; N 1 to 500, def. 50 Owner, Admin
//   GET    /people                  {"list": [{"who", "role", "channels"}, …]}                  Owner, Admin
//   POST   /people                  {"who", "role", "channels"} → 201 {"who", "role", "channels", "emailed"}: Owner, Admin
//                                   adds a Person by email (#338). 409 if they're in the Account
//   GET    /invites                 {"list": [Invite, …]} the pending ones, oldest first         Owner, Admin
//   POST   /invites                 {"email", "role", "channels"} → 201 Invite with "link" and    Owner, Admin
//                                   "emailed": made, and emailed through the outbox. 409 if
//                                   they're in the Account, or have a pending Invite to it
//   DELETE /invites/<id>             204: revoked. 409 if used, revoked or expired already         Owner, Admin
//   GET    /sign-in                 {"on", "failed", "waiting": [email, …]}: whether its Persons   Owner, Admin
//                                   and pending Invites can sign in yet (#491): "waiting" are
//                                   those the Access group didn't take at its last good sync
//                                   (#490); "failed" if the last sync failed; "on" false, and
//                                   nobody waiting, while the sync is off
//   POST   /sign-in/retry           → the same: after a failed sync, the next try is now          Owner
//
// An Invite (#338, spec #327 "Invites") is {"id", "email", "role", "channels", "by",
// "made", "expires"}: one use, for 7 days. Its link, /portal/?invite=<token>, is in the
// answer that makes it and in its email, and nowhere else: the service keeps only the
// token's SHA-256. "emailed" is false when the outbox didn't send it (src/outbox.ts),
// and the Portal shows the link to copy.
//
// Accepting an Invite names no Account, like /accounts: any Person signed in may try.
//
//   POST   /invites/accept          {"token"} → {"account", "role", "channels"}: the Account is
//                                   now among theirs. 403 if the Invite is for another email;
//                                   404 for no such Invite; 410 if it has expired, been used or
//                                   been revoked, saying which; 409 if they're in the Account;
//                                   403, as its routes answer, while the Account is suspended
//                                   (#343) or being deleted (#345), the Invite left unused. An Invite to start a new Account (#333, #336) takes
//                                   {"token", "name", "region"} → 201 {"account", "name", "region",
//                                   "role": "owner", "channels": []}: a new Account, its own
//                                   register, with them its Owner. 400 for a name not 1 to 60
//                                   characters or a region not one of src/region.ts's; 503,
//                                   the Invite handed back unused, if making it failed
//   POST   /invites/open            {"token"} → {"newAccount", "email", "role", "expires"}: what an
//                                   Invite's link is, for the Portal to say (#333); `newAccount`
//                                   for one to start a new Account, which also has "region": the
//                                   one to suggest, from where the request came from, or null
//                                   (#336). Refused as accept is; changes nothing
//   PATCH  /people/<who>            {"role": "owner"|"admin"|"none"} → {"who", "role"}           Owner
//   DELETE /people/<who>            204: the Person leaves the Account, or is removed (#339).      Anyone
//                                   Themselves: anyone. Someone else: an Owner, or an Admin for
//                                   a Person with no role (403 otherwise). Their Radios in this
//                                   Account are removed with them and closed; 404 not in it
//
// A Person's own view (#339, "My Channels"), whatever their role:
//
//   GET    /me                      {"who", "role", "channels": [{"ref", "name"}, …], "radios":    Anyone
//                                   [Radio, …]}: their Channels in use, in order (an Owner's or
//                                   Admin's are every one), and the Radios linked to them
//   DELETE /me/radios/<ref>         204: signs one of their own Radios out. It is removed as       Anyone
//                                   DELETE /radios/<ref> does. 404 for any Radio not theirs
//
// The Account's daily quota of transcribed minutes (#342; see src/quota.ts):
//
//   GET    /quota                   {"minutes", "usedSeconds", "paused", "resumes"}: the quota,  Owner, Admin
//                                   today's use (the UTC day), and the next 00:00 UTC. Only a
//                                   Steward sets the quota
//
// A Channel is {"ref", "name", "position", "archived", "region"}: "region" is where its
// object is (#414), which changes only when an Owner or Admin moves it (#415); Channels
// made before #414 have the Account's region then. Names follow the join URL's rule: 1 to 32 of a-z, 0-9 and '-'.
// 400 for a bad body, 404 for an unknown ref or Person, 405 for a method a path doesn't have. <who> is the Person's email (or
// `service:<client id>`), URL-encoded. An Account always has an Owner: making the last
// Owner anything else, or the last Owner leaving, is 409.
//
// Giving a role (#338): an Owner gives any role; an Admin gives no role only, so a role
// an Admin may not give is 403. "channels" is a list of the Account's Channel refs, each
// once, for a Person with no role; an Owner or Admin has every Channel, so theirs is [].
//
// Each change above is recorded in the Account with who made it (#252, #337); see
// ChangeEntry in src/account.ts. That's the email from Access's token, `service:<client
// id>` for an Access service token, or `local` for /admin.
//
// The Account's region (#344, spec #327 "Regions"): one of Cloudflare's location hints
// (src/region.ts), where its new Channels are made. Existing Channels stay where they are.
//
//   GET    /region                  {"region"}                                                  Owner, Admin
//   PUT    /region                  {"region"} → {"region"}: new Channels are made there from   Owner
//                                   now on. 400 for a region not one of src/region.ts's; 409
//                                   if it is that region already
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
// Linking a paired Radio to a Person (#340, spec #327 "Linking paired Radios to Persons"):
//
//   PUT    /radios/<ref>/person    {"who", "confirm"?} → Radio: from now on it follows the        Owner, Admin
//                                  Person's Channels, live. 409 {"error", "extra": [{"ref",
//                                  "name"}, …]} if that gives a Person with no role Channels
//                                  they don't have, unless "confirm": true, which gives them
//                                  those too. 404 for no such Radio or Person
//   DELETE /radios/<ref>/person    → Radio: unlinked. It keeps the Channels it has. 409 if it      Owner, Admin
//                                  follows no one
//   PUT    /people/<who>/channels  {"channels": [ref, …]} → {"who", "role", "channels"}: a Person  Owner, Admin
//                                  with no role's Channels, live ones each once. 409 for an Owner
//                                  or Admin, who has every Channel. Their linked Radios follow
//
// A linked Radio's own Channels can't be set (PATCH /radios/<ref> with channels, or a
// Channel's members): 409. Renaming it is as for any Radio.
//
// A Radio's Channels are Channels in use, each once, and may be none (then it shows a
// Pairing code again, as #206 has it); 400 otherwise. They are kept in the Account's
// order, which is the order on the Radio (RFC 0004). An archived Channel it was on stays
// on it. A change that changes nothing writes no entry and tells the Radio nothing.
//
// Every change that alters a paired Radio's Channel list sends {"t":"channels"} to that
// Radio's connections by reference, within the Account (#207, RFC 0004; see src/channel-list.ts).
//
// A Radio is {"ref", "name", "model", "channels": [{"ref", "name"}, …], "addedBy", "addedAt",
// "person"}: `person` is the Person it is linked to (#339), whose Channels it follows (#340), or null.
// A code may be typed in either case, with spaces or hyphens; a character outside its
// alphabet is 400. A key waiting for an Admin is in no Account: it waits in the directory
// (src/directory.ts). Adding it moves it into the Account the request is in, and from then
// the directory sends the Radio's key to that Account only (#334).
//
// TEMPORARY(hack day): /admin/channels, /admin/changes, /admin/radios and /admin/account/deletion
// (#345), without Access, for local checks only. Off unless the ADMIN_PLACEHOLDER var is "on", and then it needs the test
// token, `?token=`, and acts on the first Account as an Owner, as the test token does
// everywhere (#334). Turn it on only for `wrangler dev`: `--var ADMIN_PLACEHOLDER:on` (CI
// does), or a line in .dev.vars. wrangler.jsonc never sets it, so the deployed service
// answers 404, as if there were no admin API. (Under `wrangler dev` the request's host is
// the deployed domain, so the host can't tell this laptop from production.)

import type { Account, AddRefusal, Change, ChannelEntry, Deleting, Move, MoveRefusal, PersonRefusal, Role } from "./account.ts";
import type { Refused } from "./radios.ts";
import { CHANNEL_RE } from "./params.ts";
import { hasTestToken, identify } from "./identity.ts";
import { ACCOUNT_HEADER, accountOf, directory, registerOf, seatOf } from "./which-account.ts";
import { changed } from "./channel-list.ts";
import type { Invite, InviteState } from "./directory.ts";
import { INVITE_DAYS, now } from "./clock.ts";
import { EMAILS_A_DAY, letter, outboxOf, redacted, type Email } from "./outbox.ts";
import { hashOf, newId, newToken } from "./random.ts";
import { isRegion, regionFrom, REGIONS, type Whereabouts } from "./region.ts";

type Register = DurableObjectStub<Account>;

const json = (body: object | null, status = 200) =>
  new Response(body === null ? null : JSON.stringify(body), { status, headers: body === null ? {} : { "Content-Type": "application/json" } });

const REFUSED: Record<Exclude<Change, object> | PersonRefusal | AddRefusal | Exclude<MoveRefusal, object> | "moving", [number, string]> = {
  taken: [409, "That name is taken in the Account"],
  unknown: [404, "No such Channel"],
  "not archived": [409, "Archive the Channel before deleting it"],
  "bad order": [400, "Give every Channel's ref, each once"],
  deleting: [409, "The Channel is being deleted"],
  moving: [409, "The Channel is moving to another region: move it there again to finish"], // #415
  same: [409, "The Channel is in that region already"],
  archived: [409, "Bring the Channel back before moving it"],
  "no person": [404, "No such Person in the Account"],
  "last owner": [409, "An Account always has an Owner: make someone else an Owner first"],
  "in already": [409, "They're already in the Account"],
  "bad channels": [400, "Give channels: a list of the Account's Channel refs, each once"],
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
const EMAIL_RE = /^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/;
const isEmail = (e: unknown): e is string => typeof e === "string" && e.length <= 254 && EMAIL_RE.test(e);
/** Whether someone with role `by` may give `role` (spec #327, "Roles"): Owners any, Admins none only. */
const mayGive = (by: Role, role: Role) => by === "owner" || (by === "admin" && role === "none");

/**
 * The role and Channels a request gives a Person (#338), checked; or the answer refusing
 * it. A role the caller may not give is 403; the rest is 400.
 */
function given(c: Ctx, b: Record<string, unknown> | null): { role: Role; channels: string[] } | Response {
  if (!isRole(b?.role)) return json({ error: "Give a role: owner, admin or none" }, 400);
  const channels = b.channels ?? [];
  const refs = Array.isArray(channels) && channels.every((r) => typeof r === "string" && REF_RE.test(r)) ? (channels as string[]) : null;
  if (refs === null || new Set(refs).size !== refs.length) return refused("bad channels");
  if (b.role !== "none" && refs.length > 0) return json({ error: "Owners and Admins have every Channel: give channels only for a Person with no role" }, 400);
  if (!mayGive(c.role, b.role)) return json({ error: "An Admin brings in Persons with no role only: an Owner can give a role" }, 403);
  return { role: b.role, channels: refs };
}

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
  /** Open while the Account is suspended or being deleted (#345): only deleting it, and cancelling that. */
  whileClosed?: true;
  run(c: Ctx, match: RegExpExecArray): Promise<Response>;
}

const OWNERS: readonly Role[] = ["owner"];
const ADMINS: readonly Role[] = ["owner", "admin"];
const ANYONE: readonly Role[] = ROLES;
const REF = "([0-9a-f]{32})";
const REF_RE = /^[0-9a-f]{32}$/;
const CODE = "([^/]{1,32})";

/** Every route in an Account, each with its role rule. */
export const ROUTES: readonly Route[] = [
  { method: "GET", path: /^\/channels$/, roles: ADMINS, run: async (c) => json({ list: await c.reg.list() }) },
  { method: "POST", path: /^\/channels$/, roles: ADMINS, run: create },
  { method: "PUT", path: /^\/channels\/order$/, roles: ADMINS, run: reorder },
  { method: "PATCH", path: new RegExp(`^/channels/${REF}$`), roles: ADMINS, run: patchChannel },
  { method: "DELETE", path: new RegExp(`^/channels/${REF}$`), roles: ADMINS, run: deleteChannel },
  // Moving a Channel to another region (#415).
  { method: "PUT", path: new RegExp(`^/channels/${REF}/region$`), roles: ADMINS, run: moveChannel },
  { method: "GET", path: /^\/changes$/, roles: ADMINS, run: changes },
  { method: "GET", path: /^\/people$/, roles: ADMINS, run: async (c) => json({ list: await c.reg.people() }) },
  { method: "POST", path: /^\/people$/, roles: ADMINS, run: addPerson },
  { method: "GET", path: /^\/invites$/, roles: ADMINS, run: async (c) => json({ list: (await directory(c.env).invitesOf(c.account, now(c.env))).map(shown) }) },
  { method: "POST", path: /^\/invites$/, roles: ADMINS, run: makeInvite },
  { method: "DELETE", path: new RegExp(`^/invites/${REF}$`), roles: ADMINS, run: revokeInvite },
  // Whether its people can sign in yet (#491), and an Owner's "Try again" after a failed sync.
  { method: "GET", path: /^\/sign-in$/, roles: ADMINS, run: signIn },
  { method: "POST", path: /^\/sign-in\/retry$/, roles: OWNERS, run: retrySignIn },
  { method: "PATCH", path: /^\/people\/([^/]+)$/, roles: OWNERS, run: setRole },
  { method: "DELETE", path: /^\/people\/([^/]+)$/, roles: ANYONE, run: removePerson },
  { method: "GET", path: /^\/me$/, roles: ANYONE, run: async (c) => json(await c.reg.mine(c.by)) },
  { method: "DELETE", path: new RegExp(`^/me/radios/${REF}$`), roles: ANYONE, run: signOut },
  { method: "GET", path: /^\/radios$/, roles: ADMINS, run: async (c) => json({ list: await c.reg.listRadios() }) },
  { method: "POST", path: /^\/radios$/, roles: ADMINS, run: addRadio },
  { method: "GET", path: new RegExp(`^/radios/code/${CODE}$`), roles: ADMINS, run: peekCode },
  { method: "DELETE", path: new RegExp(`^/radios/${REF}$`), roles: ADMINS, run: removeRadio },
  { method: "POST", path: /^\/radios\/forget-waiting$/, roles: ADMINS, run: forgetWaiting },
  { method: "PATCH", path: new RegExp(`^/radios/${REF}$`), roles: ADMINS, run: editRadio },
  { method: "PUT", path: new RegExp(`^/radios/${REF}/person$`), roles: ADMINS, run: linkRadio },
  { method: "DELETE", path: new RegExp(`^/radios/${REF}/person$`), roles: ADMINS, run: unlinkRadio },
  { method: "PUT", path: /^\/people\/([^/]+)\/channels$/, roles: ADMINS, run: setPersonChannels },
  { method: "GET", path: new RegExp(`^/channels/${REF}/members$`), roles: ADMINS, run: members },
  { method: "PUT", path: new RegExp(`^/channels/${REF}/members/${REF}$`), roles: ADMINS, run: (c, m) => setMember(c, m, true) },
  { method: "DELETE", path: new RegExp(`^/channels/${REF}/members/${REF}$`), roles: ADMINS, run: (c, m) => setMember(c, m, false) },
  // Today's use of the daily quota of transcribed minutes (#342, src/quota.ts).
  { method: "GET", path: /^\/quota$/, roles: ADMINS, run: async (c) => json(await c.reg.quota(now(c.env))) },
  // Deleting the Account, and cancelling that (#345).
  { method: "POST", path: /^\/account\/deletion$/, roles: OWNERS, whileClosed: true, run: startDeletion },
  { method: "DELETE", path: /^\/account\/deletion$/, roles: OWNERS, whileClosed: true, run: cancelDeletion },
  // The Account's region (#344): where its new Channels are made.
  { method: "GET", path: /^\/region$/, roles: ADMINS, run: async (c) => json({ region: await c.reg.region() }) },
  { method: "PUT", path: /^\/region$/, roles: OWNERS, run: setRegion },
];

/** /admin/channels, /admin/changes, /admin/radios and /admin/account/deletion: the local-only way in, behind ADMIN_PLACEHOLDER and the test token. */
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
  if (path === "/accounts") return request.method === "GET" ? accounts(env, who.who, who.kind === "steward") : json({ error: "Only GET" }, 405);
  if (path === "/invites/accept") return request.method === "POST" ? accept(request, env, who.who) : json({ error: "Only POST" }, 405);
  if (path === "/invites/open") return request.method === "POST" ? openInvite(request, env, who.who) : json({ error: "Only POST" }, 405);

  const seat = await seatOf(who.who, request, env);
  if (seat === "unnamed") return json({ error: `You're in more than one Account: say which, in the ${ACCOUNT_HEADER} header` }, 400);
  if (seat === null) return json({ error: "No such Account" }, 404);
  return serve(routes, { request, env, url, ...seat, reg: registerOf(env, seat.account), by: who.who }, path);
}

/** What a Person is told in a suspended Account (#343): an Owner, why; anyone else, only that it isn't open. */
export const SUSPENDED = "This Account is suspended by Pop's Radio's Stewards: its Radios can't join its Channels, and nothing in it can be changed. Ask them to restore it";
export const NOT_OPEN = "This Account isn't open just now. Ask its Owner";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** What everyone in an Account being deleted is told (#345): when it is erased (UTC), and that an Owner can cancel. */
export function deletingText(d: Deleting): string {
  const t = new Date(d.erases);
  const time = `${String(t.getUTCHours()).padStart(2, "0")}:${String(t.getUTCMinutes()).padStart(2, "0")} UTC`;
  return `This Account is being deleted: everything in it is erased on ${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]} ${t.getUTCFullYear()} at ${time}. An Owner can cancel that until then`;
}

/**
 * The 403 for someone with `role` while the Account is closed, or null if it's open: a
 * Steward's suspension (#343), which an Owner is told of; then an Owner's deletion (#345),
 * which everyone is told the day of.
 */
async function closedAnswer(reg: Register, role: Role): Promise<Response | null> {
  if (await reg.suspended()) return json(role === "owner" ? { error: SUSPENDED, suspended: true } : { error: NOT_OPEN }, 403);
  const deleting = await reg.deleting();
  return deleting ? json({ error: deletingText(deleting), deleting }, 403) : null;
}

/**
 * The route for `path`, if `c.role` may use it, and the Account isn't suspended (#343) or
 * being deleted (#345); a route open while it's closed (deleting it, or cancelling that) either way.
 */
async function serve(routes: readonly Route[], c: Ctx, path: string): Promise<Response> {
  const here = routes.filter((r) => r.path.test(path));
  if (here.length === 0) return json({ error: "No such admin route" }, 404);
  const route = here.find((r) => r.method === c.request.method);
  if (!route) return json({ error: `Only ${here.map((r) => r.method).join(" or ")}` }, 405);
  if (!route.roles?.includes(c.role)) return json({ error: "Your role in this Account can't do that" }, 403);
  const closed = route.whileClosed ? null : await closedAnswer(c.reg, c.role);
  if (closed) return closed;
  const run = () => route.run(c, route.path.exec(path)!);
  // A change may alter a paired Radio's Channel list, which it then hears (#207). A GET changes nothing.
  return c.request.method === "GET" ? run() : changed(c.env, c.account, run);
}

/**
 * The Accounts `who` is in, oldest first, with their role in each as its register has it,
 * and whether they're a Steward, so the Portal shows them the Beta area (#331).
 */
async function accounts(env: Env, who: string, steward: boolean): Promise<Response> {
  const list = await Promise.all(
    (await directory(env).accountsOf(who)).map(async ({ account }) => {
      const reg = registerOf(env, account);
      const role = await reg.roleOf(who);
      if (role === null) return null;
      const deleting = await reg.deleting();
      return { account, name: await reg.accountName(), role, ...(role === "owner" && { suspended: await reg.suspended() }), ...(deleting && { deleting }) };
    }),
  );
  return json({ who: who.toLowerCase(), steward, list: list.filter((a) => a !== null) });
}

const RADIO_REFUSED: Record<Refused | "bad edit", [number, string]> = {
  linked: [409, "This Radio follows its Person's Channels: change theirs, or unlink it"],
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
  if (typeof own !== "string") {
    // Added again with Channels of its own, it follows no Person now (#340).
    await reindex(c, [own.ref], null);
    return json(own, 201);
  }
  if (own !== "no code") return refusedRadio(own);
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
 * 0003 "Removal"): it reconnects, meets 410 `Removed`, and goes back to its pairing screen.
 */
async function removeRadio(c: Ctx, [, ref]: RegExpExecArray): Promise<Response> {
  const gone = await c.reg.removeRadio(ref, c.by);
  if (gone !== true) return refusedRadio(gone);
  await closeRadios(c, [ref]);
  return json(null, 204);
}

/**
 * Closes removed Radios' connections on every Channel in use in the Account (#280, RFC 0003
 * "Removal"), and clears their Person in the directory's index (#320).
 */
async function closeRadios(c: Ctx, refs: string[]): Promise<void> {
  await reindex(c, refs, null);
  await closeIn(c.env, c.reg, refs);
}

/** The directory's index of the Person these Radios belong to, after the register changed it (#320). */
async function reindex(c: Ctx, refs: string[], person: string | null): Promise<void> {
  if (refs.length === 0) return;
  await directory(c.env).indexRadios(c.account, await c.reg.radioKeysOf(refs), person);
}

/** Closes removed Radios' connections on every Channel in use in the Account `reg` (#280, RFC 0003 "Removal"). */
export async function closeIn(env: Env, reg: Register, refs: string[]): Promise<void> {
  if (refs.length === 0) return;
  const objects = await reg.objectsInUse();
  await Promise.all(
    objects.flatMap((object) =>
      refs.map(async (ref) => {
        try {
          await env.CHANNEL.get(env.CHANNEL.idFromName(object)).closeRadio(ref);
        } catch (e) {
          // The removal stands: its key is refused, so its next join meets the 410.
          console.error("removed Radio not closed", ref, object, e);
        }
      }),
    ),
  );
}

/** A Person signs one of their own Radios out (#339): removed and closed, as removeRadio() does. */
async function signOut(c: Ctx, [, ref]: RegExpExecArray): Promise<Response> {
  if ((await c.reg.signOut(ref, c.by)) !== true) return json({ error: "No such Radio of yours in the Account" }, 404);
  await closeRadios(c, [ref]);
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

/**
 * An Owner or Admin links a paired Radio to a Person (#340). If that would give a Person
 * with no role Channels they don't have, it is refused with them, writing nothing, until
 * the Admin confirms. Linked, its list changes to the Person's, and serve()'s changed()
 * tells it.
 */
async function linkRadio(c: Ctx, [, ref]: RegExpExecArray): Promise<Response> {
  const b = await body(c.request);
  if (typeof b?.who !== "string" || (b.confirm !== undefined && typeof b.confirm !== "boolean")) {
    return json({ error: "Give who: the Person's email, and confirm: true to give them the Radio's Channels" }, 400);
  }
  const done = await c.reg.linkRadio(ref, b.who, b.confirm === true, c.by);
  if (done === "unknown") return refusedRadio("unknown");
  if (done === "no person") return refused("no person");
  if ("extra" in done) {
    return json({ error: "Linking gives them Channels they don't have: confirm to give them these too", extra: done.extra }, 409);
  }
  await reindex(c, [ref], done.person);
  return json(done);
}

/** An Owner or Admin unlinks a Radio from its Person (#340): it keeps the Channels it has. */
async function unlinkRadio(c: Ctx, [, ref]: RegExpExecArray): Promise<Response> {
  const done = await c.reg.unlinkRadio(ref, c.by);
  if (done === "unknown") return refusedRadio("unknown");
  if (done === "not linked") return json({ error: "This Radio follows no one's Channels" }, 409);
  await reindex(c, [ref], null);
  return json(done);
}

/** An Owner or Admin sets a Person with no role's Channels (#340); their linked Radios follow, and hear it. */
async function setPersonChannels(c: Ctx, [, encoded]: RegExpExecArray): Promise<Response> {
  const who = person(encoded);
  const b = await body(c.request);
  const chosen = b?.channels;
  if (who === null || !Array.isArray(chosen) || !chosen.every((r) => typeof r === "string" && REF_RE.test(r))) return refused("bad channels");
  const done = await c.reg.setPersonChannels(who, chosen, c.by);
  if (done === "every one") return json({ error: "Owners and Admins have every Channel" }, 409);
  return typeof done === "string" ? refused(done) : json(done);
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

/** The answer to a region not one of src/region.ts's (#336, #344). */
const badRegion = () => json({ error: `Give a region: one of ${REGIONS.join(", ")}` }, 400);

/** An Owner changes the Account's region (#344): new Channels only; existing ones stay where they are. */
async function setRegion(c: Ctx): Promise<Response> {
  const b = await body(c.request);
  if (!isRegion(b?.region)) return badRegion();
  const done = await c.reg.setRegion(b.region, c.by);
  return done === "same" ? json({ error: "The Account is in that region already" }, 409) : json(done);
}

async function create(c: Ctx): Promise<Response> {
  const b = await body(c.request);
  if (!goodName(b?.name)) return json({ error: "Give a name: 1 to 32 of a-z, 0-9 and -" }, 400);
  const region = b?.region;
  if (region !== undefined && !isRegion(region)) return badRegion();
  const made = await c.reg.create(b.name, c.by, region);
  if (typeof made === "string") return answer(made);
  await place(c, made);
  return json(made, 201);
}

/**
 * Makes a new Channel's object in its region (#336, #414, spec #327 "Regions"): the
 * Account's, or the one chosen for it. The location hint counts only on an object's first
 * get(), so it is got here, at once, and keeps the region, so it exists where the hint put
 * it. An existing Channel moves only when an Owner or Admin moves it (#415). If this
 * fails, the Channel is made anyway, and its object where its first join is.
 */
async function place(c: Ctx, { ref, region }: ChannelEntry): Promise<void> {
  try {
    if (!isRegion(region)) return;
    const found = await c.reg.resolveRef(ref);
    if (typeof found === "string") return;
    await c.env.CHANNEL.get(c.env.CHANNEL.idFromName(found.object), { locationHint: region }).place(region);
  } catch (e) {
    console.log(`placing Channel ${ref} failed: ${e}`);
  }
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
  if (typeof done === "string") return done === "moving" ? refused(done) : answer(done);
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

/**
 * Moves a Channel to another region (#415, spec #327 "Regions"), in the order that lets a
 * move that stopped part way start again and lose nothing, as a delete keeps to its order:
 *
 * 1. The register names the new object (once: a move started again gets the same one).
 * 2. The new object, got first with the region as its hint so it is made there, takes over
 *    what the old one keeps: its Transcripts, Private and Account. The Channel stays on the
 *    air meanwhile, in the old object.
 * 3. The register switches the Channel's row to the new object, with its `region changed`
 *    entry: joins and Transcripts go there from now.
 * 4. The old object closes its Members, who join again at the new one, and hands over what
 *    it kept since step 2, which the new one adds.
 * 5. The old object is erased, and the register ends the move.
 *
 * Until step 5 the old object holds every Transcript it had, so a failure anywhere leaves
 * them in one object or both, never neither. Sent again, the move goes on from its step.
 */
async function moveChannel(c: Ctx, [, ref]: RegExpExecArray): Promise<Response> {
  const b = await body(c.request);
  if (!isRegion(b?.region)) return badRegion();
  const move = await c.reg.startMove(ref, b.region);
  if (typeof move === "string") return refused(move);
  if ("moving" in move) return json({ error: `${REFUSED.moving[1]} (${move.moving})` }, 409);
  try {
    return json(await carryOut(c, ref, move));
  } catch (e) {
    console.log(`moving Channel ${ref} to ${move.region} stopped: ${e}`);
    return json({ error: "The move stopped part way. Move it again to finish: nothing is lost" }, 503);
  }
}

/** Steps 2 to 5 of moveChannel, from wherever `move` is. */
async function carryOut(c: Ctx, ref: string, move: Move): Promise<ChannelEntry> {
  const old = c.env.CHANNEL.get(c.env.CHANNEL.idFromName(move.from));
  const made = c.env.CHANNEL.get(c.env.CHANNEL.idFromName(move.to), { locationHint: move.region as DurableObjectLocationHint });
  if (!move.switched) {
    await made.takeOver(await old.keptForMove(), move.region);
    if ((await c.reg.switchMove(ref, c.by)) === "unknown") throw new Error("not moving");
  }
  await made.takeOver(await old.moveOut(), move.region);
  await old.erase(true); // anyone who reached it late is closed as a drop too
  const done = await c.reg.endMove(ref);
  if (done === "unknown") throw new Error("not moving");
  return done;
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
 * An Owner or Admin adds a Person by email, with their role and Channels (#338): next
 * time they sign in, the Account is among theirs. The register first (the truth, with its
 * `added` entry), then the directory's index of it, as for a role change. A pending
 * Invite of theirs to the Account is revoked, with its own entry.
 */
async function addPerson(c: Ctx): Promise<Response> {
  const b = await body(c.request);
  if (!isEmail(b?.who)) return json({ error: "Give who: the Person's email" }, 400);
  const g = given(c, b);
  if (g instanceof Response) return g;
  const done = await c.reg.add(b.who, g.role, g.channels, c.by);
  if (typeof done === "string") return refused(done);
  const dir = directory(c.env);
  await dir.index(done.who, c.account, done.role);
  // They're in now, so a pending Invite of theirs to the Account is no use: revoked, with its entry.
  for (const gone of await dir.revokeInvitesFor(c.account, done.who, now(c.env))) await c.reg.noteInvite(c.by, "invite revoked", gone.email, gone.role);
  // They're told (#496); one that didn't go changes nothing: they're in either way.
  const emailed = await emailFrom(c, async () => addedEmail(c, done.who, done.role, await c.reg.accountName()));
  return json({ ...done, emailed }, 201);
}

/**
 * Sends one of the Account's emails through the outbox, if the Account is under its limit
 * (EMAILS_A_DAY, src/outbox.ts): whether it went. Over the limit, or failing anywhere on
 * the way, it didn't, and the caller carries on without it: the action is done already.
 */
async function emailFrom(c: Ctx, make: () => Email | Promise<Email>): Promise<boolean> {
  try {
    const email = await make();
    const t = now(c.env);
    if (!(await c.reg.mayEmail(t))) {
      console.log(`outbox: not sent, the Account has sent ${EMAILS_A_DAY} emails in 24 hours: to ${redacted(email.to)}`);
      return false;
    }
    const sent = await outboxOf(c.env).send(email);
    if (sent) await c.reg.emailSent(t);
    return sent;
  } catch (e) {
    console.log(`outbox: not sent (${(e as Error).name})`);
    return false;
  }
}

/** The Account as an email names it: by its name, or "their Account" for the first, which has none. */
const accountWords = (name: string | null) => (name === null ? "their Account" : `the Account "${name}"`);

/** "You've been added" (#496): who added them, to which Account, as what, and how to sign in. */
function addedEmail(c: Ctx, who: string, role: Role, name: string | null): Email {
  return letter(who, "You've been added to Pop's Radio", [
    `${c.by} has added you to ${accountWords(name)} on Pop's Radio, as ${ROLE_WORDS[role]}.`,
    "To see it, open the Portal:",
    { link: new URL("/portal/", c.url.origin).href },
    `Sign in there as ${who}. There's no password: each time, a one-time PIN is sent to this email.`,
    "If you weren't expecting this, you can ignore it, or ask whoever added you to take you out.",
  ]);
}

/** An Invite as the Portal sees it: its target Account and state are the route's to say. */
const shown = ({ id, email, role, channels, by, made, expires }: Invite) => ({ id, email, role, channels, by, made, expires });

const ROLE_WORDS: Record<Role, string> = { owner: "an Owner", admin: "an Admin", none: "a Person with their Channels" };

/** The Invite's email: who sent it, what it gives, and its link. */
function inviteEmail(i: Invite, link: string): Email {
  return letter(i.email, "You're invited to Pop's Radio", [
    `${i.by} has invited you into their Account on Pop's Radio, as ${ROLE_WORDS[i.role]}.`,
    `To accept, open this link and sign in as ${i.email}. It works once, within ${INVITE_DAYS} days:`,
    { link },
    "If you weren't expecting this, you can ignore it.",
  ]);
}

/** Whether the Account's Persons and pending Invites can sign in yet (#491). */
async function signIn(c: Ctx): Promise<Response> {
  const dir = directory(c.env);
  const [people, invites] = await Promise.all([c.reg.people(), dir.invitesOf(c.account, now(c.env))]);
  return json(await dir.signInOf([...people.map((p) => p.who), ...invites.map((i) => i.email)]));
}

/** An Owner's "Try again" (#491): after a failed sync, the next try is now. Answers the status, as GET /sign-in. */
async function retrySignIn(c: Ctx): Promise<Response> {
  await directory(c.env).retryAccess();
  return signIn(c);
}

/**
 * An Owner or Admin makes an Invite (#338): one `invite made` entry, and, if the outbox
 * sent its email, one `invite sent`. Refused, sending and writing nothing, for someone
 * in the Account already or with a pending Invite to it.
 */
async function makeInvite(c: Ctx): Promise<Response> {
  const b = await body(c.request);
  if (!isEmail(b?.email)) return json({ error: "Give email: the Person's email" }, 400);
  const g = given(c, b);
  if (g instanceof Response) return g;
  if ((await c.reg.roleOf(b.email)) !== null) return refused("in already");
  if (g.channels.length !== (await c.reg.stillHere(g.channels)).length) return refused("bad channels");
  const token = newToken();
  const made = await directory(c.env).makeInvite(
    { id: newId(), hash: await hashOf(token), account: c.account, email: b.email, role: g.role, channels: g.channels, by: c.by },
    now(c.env),
  );
  if (made === "pending") return json({ error: "They have a pending Invite already: revoke it to make another" }, 409);
  await c.reg.noteInvite(c.by, "invite made", made.email, made.role);
  const link = new URL(`/portal/?invite=${token}`, c.url.origin).href;
  // An email that didn't go leaves the link to copy.
  const emailed = await emailFrom(c, () => inviteEmail(made, link));
  if (emailed) await c.reg.noteInvite(c.by, "invite sent", made.email, made.role);
  return json({ ...shown(made), link, emailed }, 201);
}

const SPENT: Record<Exclude<InviteState, "pending">, string> = {
  used: "This Invite has been used already",
  revoked: "This Invite was revoked",
  expired: "This Invite has expired",
};

/** An Owner or Admin revokes a pending Invite (#338): one `invite revoked` entry. An Admin only one for a Person with no role. */
async function revokeInvite(c: Ctx, [, id]: RegExpExecArray): Promise<Response> {
  const done = await directory(c.env).revokeInvite(c.account, id, now(c.env), c.role === "owner" ? [...ROLES] : ["none"]);
  if (done === "unknown") return json({ error: "No such Invite" }, 404);
  if (done === "not yours") return json({ error: "An Admin revokes Invites for Persons with no role only" }, 403);
  if (typeof done === "string") return json({ error: SPENT[done] }, 409);
  await c.reg.noteInvite(c.by, "invite revoked", done.email, done.role);
  return json(null, 204);
}

const ASK = ". Ask whoever sent it for a new one.";
/** The longest an Account's name may be (#336). */
export const ACCOUNT_NAME_MAX = 60;

/**
 * Invite `found`, if `who` may use it; or why not: none (404); someone else's (403); used,
 * revoked or expired (410). Whose it is before what became of it: only the invited Person
 * learns that.
 */
function usable(found: Invite | null, who: string): Invite | Response {
  if (!found) return json({ error: "No such Invite. Check the link, or ask for a new one" }, 404);
  if (found.email !== who.toLowerCase()) return json({ error: "This Invite is for someone else. Sign in with the email it was sent to" }, 403);
  if (found.state !== "pending") return json({ error: SPENT[found.state] + ASK }, 410);
  return found;
}

/**
 * `who` opens an Invite's link (#333): what it is, so the Portal can say. Changes nothing.
 * {"newAccount": true} for an Invite to start a new Account (from the beta), false for one
 * into an Account; refused as accepting it would be.
 */
async function openInvite(request: Request, env: Env, who: string): Promise<Response> {
  const b = await body(request);
  if (typeof b?.token !== "string" || b.token.length === 0 || b.token.length > 100) return json({ error: "Give token: the one in the Invite's link" }, 400);
  const inv = usable(await directory(env).inviteByHash(await hashOf(b.token), now(env)), who);
  if (inv instanceof Response) return inv;
  const { account, email, role, expires } = inv;
  if (account !== null) return json({ newAccount: false, email, role, expires });
  // The region to suggest (#336): from where Cloudflare says the request came from, or null.
  return json({ newAccount: true, email, role, expires, region: regionFrom(request.cf as Whereabouts | undefined) });
}

/** An Account's name as given, trimmed; or null if it isn't 1 to 60 characters with no control characters. */
function accountName(n: unknown): string | null {
  if (typeof n !== "string") return null;
  const name = n.trim();
  return name.length >= 1 && name.length <= ACCOUNT_NAME_MAX && !/\p{Cc}/u.test(name) ? name : null;
}

/**
 * `who` accepts an Invite to start a new Account (#336): it becomes the Account's first
 * Owner, with the name and region they gave. Atomic in three steps:
 *
 * 1. The directory uses the Invite up, once only: of two accepts at once, one gets it.
 * 2. A register with a new id is made in the region (the hint on its first get()), and
 *    starts: name, region, Owner, and its first entry, `created Account`.
 * 3. The directory names the Account, indexes the Owner, and the Application is joined,
 *    with its one `joined` entry, all in one call.
 *
 * If 2 or 3 fails, the Invite is handed back unused, so the link works again: a register
 * made in 2 is then left with no way in, as the directory never names it.
 */
async function startAccount(env: Env, who: string, hash: string, b: Record<string, unknown> | null, t: number): Promise<Response> {
  const name = accountName(b?.name);
  if (name === null) return json({ error: `Give the Account a name: 1 to ${ACCOUNT_NAME_MAX} characters` }, 400);
  if (!isRegion(b?.region)) return badRegion();
  const region = b.region;
  const dir = directory(env);
  const used = await dir.useInvite(hash, who, t);
  if (typeof used === "string") return used === "unknown" ? json({ error: "No such Invite" }, 404) : json({ error: SPENT[used] + ASK }, 410);
  const account = env.ACCOUNT.newUniqueId().toString();
  try {
    const reg = env.ACCOUNT.get(env.ACCOUNT.idFromString(account), { locationHint: region });
    if (!(await reg.start(who, name, region))) throw new Error(`a new register ${account} had started already`);
    await dir.joined(account, who, used, t);
  } catch (e) {
    console.log(`starting an Account failed: ${e}`);
    // If joined() did its work and only its answer was lost, the Account is made: keep the Invite used.
    if (await dir.hasAccount(account).catch(() => false)) return json({ account, name, region, role: "owner", channels: [] }, 201);
    await dir.releaseInvite(hash);
    return json({ error: "Your Account couldn't be made just now. Try again: the Invite still works" }, 503);
  }
  return json({ account, name, region, role: "owner", channels: [] }, 201);
}

/**
 * `who` accepts an Invite (#338) by its link's token: it must be for them. The directory
 * uses it up first, once only; then the register adds them, with its `invite used`
 * entry; then the directory's index of that. A refused accept changes nothing: one the
 * register refuses after the directory used the Invite up hands it back.
 */
async function accept(request: Request, env: Env, who: string): Promise<Response> {
  const b = await body(request);
  if (typeof b?.token !== "string" || b.token.length === 0 || b.token.length > 100) return json({ error: "Give token: the one in the Invite's link" }, 400);
  const hash = await hashOf(b.token);
  const t = now(env);
  const dir = directory(env);
  const found = usable(await dir.inviteByHash(hash, t), who);
  if (found instanceof Response) return found;
  if (found.account === null) return startAccount(env, who, hash, b, t);
  const reg = registerOf(env, found.account);
  if ((await reg.roleOf(who)) !== null) return refused("in already");
  // Into a suspended Account (#343) or one being deleted (#345): refused as its routes are,
  // by the role the Invite gives, and the Invite stays unused.
  const closed = await closedAnswer(reg, found.role);
  if (closed) return closed;
  const used = await dir.useInvite(hash, who, t);
  if (typeof used === "string") return used === "unknown" ? json({ error: "No such Invite" }, 404) : json({ error: SPENT[used] + ASK }, 410);
  const done = await reg.add(who, used.role, await reg.stillHere(used.channels), who.toLowerCase(), "invite used");
  if (typeof done === "string") {
    // Added meanwhile, or a Channel went between the two calls: hand the Invite back unused.
    await dir.releaseInvite(hash);
    return refused(done);
  }
  await dir.index(done.who, found.account, done.role);
  return json({ account: found.account, role: done.role, channels: done.channels });
}

/**
 * A Person leaves the Account (#337), or an Owner or Admin removes them (#339, spec #327
 * "Roles"): an Owner anyone, an Admin a Person with no role only, and the last Owner
 * no one. Someone not in the Account is 404, whatever role they'd have, so another
 * Account's Persons answer as no one's. The register first (the truth, with its entries);
 * then their Radios here are closed (each close may fail alone: the key is refused anyway,
 * so the next request is 410); then the directory's index, so a retry after it failed puts
 * it right.
 */
async function removePerson(c: Ctx, [, encoded]: RegExpExecArray): Promise<Response> {
  const who = person(encoded);
  if (who === null) return json({ error: "Give the Person as their URL-encoded email" }, 400);
  const self = who === c.by.toLowerCase();
  if (!self && c.role === "none") return json({ error: "Only an Owner or Admin removes someone from the Account" }, 403);
  const done = await c.reg.removePerson(who, c.by, self || c.role === "owner" ? ROLES : ["none"]);
  if (done === "not yours") return json({ error: "An Admin removes Persons with no role only: an Owner can remove an Admin or Owner" }, 403);
  if (typeof done === "string") return refused(done);
  await closeRadios(c, done.radios);
  await directory(c.env).forget(who, c.account);
  return json(null, 204);
}

/**
 * An Owner starts deleting the Account (#345), having typed its name, or its id if it has
 * none. The register first (the truth, with its `deletion started` entry), then the
 * directory, which erases it 30 days on, then every Channel's object, which closes its
 * Members and refuses joins. Asked again, 409, writing nothing, but the directory and
 * the objects are told again, so a retry puts right one that missed.
 */
async function startDeletion(c: Ctx): Promise<Response> {
  const b = await body(c.request);
  const done = await c.reg.startDeletion(b?.confirm, c.account, c.by, now(c.env));
  if ("wrong" in done) return json({ error: `To delete the Account, type its ${done.wrong === c.account ? "id" : "name"} exactly: ${done.wrong}` }, 400);
  await directory(c.env).deletionChanged(c.account);
  await closeChannels(c.env, done.objects, true);
  if (!done.changed) return json({ error: "The Account is being deleted already" }, 409);
  return json((await c.reg.deleting())!);
}

/**
 * An Owner cancels deleting the Account (#345): the register first, with its entry, then
 * the directory, then every Channel's object opens again, unless a Steward has the
 * Account suspended, which stays.
 */
async function cancelDeletion(c: Ctx): Promise<Response> {
  const done = await c.reg.cancelDeletion(c.by, now(c.env));
  if (done === "too late") return json({ error: "Too late: the Account's 30 days are up, and it is being erased" }, 410);
  // Not being deleted: the directory still takes the register's word, so a cancel whose
  // directory call failed is put right by asking again.
  await directory(c.env).deletionChanged(c.account);
  if (done === "not deleting") return json({ error: "The Account isn't being deleted" }, 409);
  await closeChannels(c.env, done.objects, done.closed);
  return json({ cancelled: true });
}

/**
 * Tells each of these Channel objects whether its Account is closed (#343, #345): closed, it
 * closes its Members with 1000 `closed` and refuses joins 423 (#447); open, it lets them in again.
 */
export async function closeChannels(env: Env, objects: string[], closed: boolean): Promise<void> {
  await Promise.all(
    objects.map(async (object) => {
      try {
        await env.CHANNEL.get(env.CHANNEL.idFromName(object)).suspend(closed);
      } catch (e) {
        // The register refuses its joins all the same; only a connection open now stays on.
        console.error(closed ? "not closed" : "not opened", object, e);
      }
    }),
  );
}
