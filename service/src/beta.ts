// The beta programme (spec #327, "Beta Applications" and "Steward area"): anyone applies
// from the site's beta page, and Stewards review the Applications in the Portal's Beta
// area. Applications live in the directory, outside every Account (ADR 0002); every
// Steward action, every Application made or withdrawn, and every erasure writes one entry in the Steward record,
// which is separate from every Account's record of changes. Pop's Radio's own, not
// Overline. Every answer is JSON, but a refused Steward route's.
//
// The public side, at pops-api.chrisbarlow.nz, with CORS for the site (as /transcribe has):
//
//   GET  /beta/turnstile   {"siteKey"}: the key the page shows the Turnstile widget with
//   POST /beta/apply       an Application (below) → 201 {"withdraw": token}: kept, status new.
//                          The token is the applicant's withdraw link's; the service keeps
//                          only its SHA-256. 400 {"error", "field"} for a missing or bad
//                          answer, or no consent; then 429 with Retry-After past the rate
//                          limit (BETA_TRIES tries an hour from one IP address, counting
//                          every one with good answers, refused or not); 403 if Turnstile
//                          says no; 503 if Turnstile couldn't be asked. A refused one keeps
//                          nothing of the applicant's and records nothing; a counted try is
//                          kept for the hour, by its address's salted hash only
//   POST /beta/withdraw    {"token"} (from the withdraw link) → 200 {"status": "withdrawn"} (#332).
//                          404 for no such link; 410 if withdrawn already; 409 once joined.
//                          A wrong or used link changes nothing
//
// Declined and withdrawn Applications are erased, with their notes, 90 days after they
// became so (#332): every Applications call in the directory sweeps first, so none is read
// after its time, and a Durable Object alarm sweeps when the next is due, so one nobody
// asks about is erased on time too. Each erasure writes an `erased` entry by `service`.
//
// An Application is {"name", "email", "country" (ISO 3166 alpha-2, such as "NZ"), "city",
// "heard" (how they heard of Pop's Radio), "group" (family, team, friends or other),
// "size" (how many people, 2 to 500), "ages" (roughly), "languages", "radios" (some of
// browser, iphone, android, r1, puck), "wifi" (yes, no or unsure: at the older person's
// home), "hopes" (what they hope it solves), "feedback" and "call" (true or false: will
// they give feedback, join a short call), "consent" (true), "turnstile" (the widget's token)}.
//
// The Steward side, in the Portal at /portal/api/beta, behind Cloudflare Access like the
// rest, for Stewards only: anyone else, signed in or not, a Radio or nobody, gets the 404
// a path in no route gets, as if there were no Beta area.
//
//   GET   /beta/applications?status=&country=
//                                     {"list": [Summary, …]}, newest first: with a status or a
//                                     country (its code), those only (#332). 400 for another
//   GET   /beta/applications/<id>     Application in full, with "notes": [{"by", "at", "text"}, …],
//                                     oldest first (#332), and "invite": its Invite or null (#333)
//   PATCH /beta/applications/<id>     {"status": "approved"|"declined"} → Application. 409 if it has
//                                     that status already, or is withdrawn or joined; and while
//                                     it's invited: revoke its Invite first, which approves it again
//   POST  /beta/applications/<id>/notes  {"text"} (1 to 2000) → 201 Note: private, Stewards only
//   POST  /beta/applications/<id>/invite         → 201 Invite with "link" and "emailed" (#333): an
//                                     Invite to start a new Account, emailed to the applicant; the
//                                     Application is invited. 409 unless it's approved, or if the
//                                     email has a pending Invite to start one already
//   POST  /beta/applications/<id>/invite/resend  → Invite with "link" and "emailed": a new link,
//                                     for 7 days from now, emailed again; the old link dies. An
//                                     expired one may be resent. 409 unless it's invited
//   DELETE /beta/applications/<id>/invite        → Application: its Invite revoked, pending or
//                                     expired, and it's approved again. 409 unless it's invited
//   GET  /beta/record?limit=N         {"list": [{"at", "by", "action", "application"}, …]}: the
//                                     Steward record, newest first; N 1 to 500, default 50. A
//                                     `set quota` entry has "account", "minutes" and "from" in
//                                     place of "application"; a `suspended` or `restored` entry
//                                     has "account" (#343). A `joined` entry (#336), by
//                                     `applicant`, has "account" too: the Account they started
//                                     An `access synced` entry (#490), by `service`, has "added" and
//                                     "removed" (emails) in place of "application"
//   PUT  /beta/accounts/<id>/quota    {"minutes"}: sets an Account's daily quota of transcribed
//                                     minutes (#342; see src/quota.ts)
//   GET  /beta/access                 {"on", "emails", "last", "retry"}: the Access group's sync
//                                     (#490, src/access-group.ts). "on" is false with no token or
//                                     ids; "emails" how many the group took at the last good sync;
//                                     "last" {"at", "ok", "error"} or null for none yet; "retry"
//                                     when the next try is, after a failure, or null
//
// The Accounts view (#343, ADR 0002): every Account's usage counts, and nothing else of it.
//
//   GET  /beta/accounts               {"list": [AccountUsage, …], "erased": [Erased, …]}, oldest first
//   POST /beta/accounts/<id>/suspend  → AccountUsage: suspended. 409 if it is already
//   POST /beta/accounts/<id>/restore  → AccountUsage: open again. 409 unless it's suspended
//
// An AccountUsage is {"account", "created", "suspended", "radios", "channels", "archived",
// "persons", "today": {"turns", "seconds"}, "week": {"turns", "seconds"}, "quota": Quota}:
// its id, when the directory first had it, and counts only (src/account.ts, usage()).
// `turns` are the Turns transcribed (with a Channel or without), the only Turns the
// service counts; `week` is the last 7 UTC days, today's included. Never a Channel's or
// a Radio's name, a Person's email, the Account's name, or a Transcript. "deleting" is
// {"started", "erases"} while an Owner is deleting it (#345), or null: dates only, never who.
// An Erased is {"account", "created", "deletionStarted", "erased"}: an Account an Owner
// deleted, erased 30 days on (#345), of which the directory keeps only that, and who
// deleted it, which no Steward answer gives. An erased Account is no Account to the routes
// that name one: 404.
//
// Suspended (#343), the Account is closed to its Radios (#447, RFC 0008, src/closed.ts):
// their connections are closed with 1000 `closed`, and every request for it gets 423
// `Account closed` with Retry-After, until a Steward restores it. The Portal refuses its
// Persons, 403 (src/admin.ts). Suspending or restoring writes one entry in the Steward record and one in the Account's record of changes; a
// refused one writes none. It is apart from an Owner deleting the Account (#345): restoring
// one being deleted leaves it closed until the Owner cancels, and the other way round.
//
// Erasing a deleted Account (#345) writes an `erased` entry by `service` in the Steward
// record, with "account" in place of "application".
//
// An Invite here (#333, spec #327 "Invites") is {"id", "email", "role", "by", "made",
// "expires", "state"}: one use, 7 days, to start a new Account as its Owner; "state" is
// pending, used or expired. Its link, /portal/?invite=<token>, is in the answer that makes
// or resends it and in its email, and nowhere else: the directory keeps only the token's
// SHA-256. "emailed" is false when the outbox couldn't send it (until #329, always), and
// the Beta area shows the link to copy. Opening and accepting the link are admin.ts's.
//
// A Summary is {"id", "made", "status", "changed", "name", "email", "country", "city",
// "group", "size"}: `changed` is when its status last changed. Statuses: new, approved,
// declined, invited, joined, withdrawn.
//
// TEMPORARY(hack day): /admin/beta/…, the same Steward routes without Access, for local
// checks only, as /admin/channels: behind ADMIN_PLACEHOLDER and the test token, acting as
// the Steward `local`. Like the test token everywhere (#334), it reaches the first Account
// only, by its id or as `first`: any other Account is 404 to it, as one that doesn't exist.

import { identify, hasTestToken } from "./identity.ts";
import { allowedOrigin } from "./transcribe.ts";
import { directory, registerOf } from "./which-account.ts";
import { closeChannels } from "./admin.ts";
import { goodMinutes, MAX_MINUTES, tellPaused } from "./quota.ts";
import type { Usage } from "./account.ts";
import { INVITE_DAYS, now } from "./clock.ts";
import { hashOf, newId, newToken } from "./random.ts";
import { humanCheckOf, siteKey } from "./turnstile.ts";
import { outboxOf, type Email } from "./outbox.ts";
import type { Invite } from "./directory.ts";

export const STATUSES = ["new", "approved", "declined", "invited", "joined", "withdrawn"] as const;
export type Status = (typeof STATUSES)[number];

export const GROUPS = ["family", "team", "friends", "other"] as const;
export const RADIOS = ["browser", "iphone", "android", "r1", "puck"] as const;
export const WIFI = ["yes", "no", "unsure"] as const;

/** What an applicant says. */
export interface Answers {
  name: string;
  email: string;
  country: string;
  city: string;
  heard: string;
  group: (typeof GROUPS)[number];
  size: number;
  ages: string;
  languages: string;
  radios: (typeof RADIOS)[number][];
  wifi: (typeof WIFI)[number];
  hopes: string;
  feedback: boolean;
  call: boolean;
}

/**
 * An Application in full, as a Steward reads it. A joined one (#336) keeps only its name,
 * email, country, city, group and size: the rest of its answers are erased.
 */
export interface Application extends Pick<Answers, "name" | "email" | "country" | "city" | "group" | "size">, Partial<Omit<Answers, "name" | "email" | "country" | "city" | "group" | "size">> {
  id: string;
  made: string; // ISO time
  status: Status;
  changed: string; // ISO time its status last changed
}

/** An Application as the Beta list shows it. */
export type Summary = Pick<Application, "id" | "made" | "status" | "changed" | "name" | "email" | "country" | "city" | "group" | "size">;

/** What a Steward record entry about an Application says was done to it: its Invite's too (#333). */
export type ApplicationAction = "applied" | "noted" | "approved" | "declined" | "withdrawn" | "erased" | "invited" | "resent" | "revoked" | "joined";

/**
 * An entry in the Steward record: by a Steward's email, `applicant`, or `service`. About an
 * Application, by its id; or (#342) a Steward setting an Account's daily quota, by the
 * Account's id, with the minutes before in `from` and after in `minutes`. `joined` (#336)
 * names the Account the applicant started in `account`.
 */
export type RecordEntry =
  | { at: string; by: string; action: ApplicationAction; application: string; account?: string }
  | { at: string; by: string; action: "set quota"; account: string; minutes: number; from: number }
  | { at: string; by: string; action: "suspended" | "restored"; account: string }
  | { at: string; by: "service"; action: "erased"; account: string }
  | { at: string; by: "service"; action: "access synced"; added: string[]; removed: string[] };

/** A Steward's private note on an Application: who wrote it, when, and what. */
export interface Note {
  by: string;
  at: string;
  text: string;
}

/** The longest a note may be. */
export const NOTE_MAX = 2000;

/** How many tries to apply one IP address gets in an hour. */
export const BETA_TRIES = 5;

const EMAIL_RE = /^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/;

/** The longest each free-text answer may be (beta/form.js has the same: test/beta.test.mjs checks). */
export const TEXT: Record<"name" | "city" | "heard" | "ages" | "languages" | "hopes", number> = {
  name: 100,
  city: 100,
  heard: 200,
  ages: 100,
  languages: 200,
  hopes: 2000,
};

type Bad = { error: string; field: string };

/** The answers in a body, checked; or why not, naming the field. */
export function answers(b: Record<string, unknown> | null): Answers | Bad {
  const bad = (field: string, error: string): Bad => ({ field, error });
  if (b === null) return bad("", "Send the form's answers as JSON");
  const text: Partial<Record<keyof typeof TEXT, string>> = {};
  for (const [field, max] of Object.entries(TEXT) as [keyof typeof TEXT, number][]) {
    const v = typeof b[field] === "string" ? (b[field] as string).trim() : "";
    if (v.length === 0 || v.length > max) return bad(field, `Give ${field}: up to ${max} characters`);
    text[field] = v;
  }
  const email = typeof b.email === "string" ? b.email.trim() : "";
  if (email.length > 254 || !EMAIL_RE.test(email)) return bad("email", "Give an email address, such as pat@example.com");
  if (typeof b.country !== "string" || !/^[A-Z]{2}$/.test(b.country)) return bad("country", "Give a country: its two-letter code, such as NZ");
  if (!GROUPS.includes(b.group as Answers["group"])) return bad("group", `Give group: one of ${GROUPS.join(", ")}`);
  if (typeof b.size !== "number" || !Number.isInteger(b.size) || b.size < 2 || b.size > 500) return bad("size", "Give size: how many people, 2 to 500");
  const radios = b.radios;
  if (!Array.isArray(radios) || radios.length === 0 || !radios.every((r) => RADIOS.includes(r)) || new Set(radios).size !== radios.length) {
    return bad("radios", `Give radios: one or more of ${RADIOS.join(", ")}, each once`);
  }
  if (!WIFI.includes(b.wifi as Answers["wifi"])) return bad("wifi", `Give wifi: one of ${WIFI.join(", ")}`);
  for (const f of ["feedback", "call"]) if (typeof b[f] !== "boolean") return bad(f, `Give ${f}: true or false`);
  if (b.consent !== true) return bad("consent", "Tick the box to agree to how your application is used");
  return {
    name: text.name!,
    email: email.toLowerCase(),
    country: b.country,
    city: text.city!,
    heard: text.heard!,
    group: b.group as Answers["group"],
    size: b.size,
    ages: text.ages!,
    languages: text.languages!,
    radios: radios as Answers["radios"],
    wifi: b.wifi as Answers["wifi"],
    hopes: text.hopes!,
    feedback: b.feedback as boolean,
    call: b.call as boolean,
  };
}

function cors(request: Request): Record<string, string> {
  const origin = allowedOrigin(request.headers.get("Origin"));
  return origin
    ? {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Expose-Headers": "Retry-After",
        Vary: "Origin",
      }
    : { Vary: "Origin" };
}

const json = (body: object | null, status = 200, headers: Record<string, string> = {}) =>
  new Response(body === null ? null : JSON.stringify(body), { status, headers: { ...(body === null ? {} : { "Content-Type": "application/json" }), ...headers } });

async function body(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = await request.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** /beta/…: the public side, which the site's beta page calls. */
export async function betaPublic(request: Request, env: Env, url: URL): Promise<Response> {
  const h = cors(request);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
  switch (url.pathname) {
    case "/beta/turnstile":
      return request.method === "GET" ? json({ siteKey: siteKey(env) }, 200, h) : json({ error: "Only GET" }, 405, h);
    case "/beta/apply":
      return request.method === "POST" ? apply(request, env, h) : json({ error: "Only POST" }, 405, h);
    case "/beta/withdraw":
      return request.method === "POST" ? withdraw(request, env, h) : json({ error: "Only POST" }, 405, h);
    default:
      return json({ error: "Not found" }, 404, h);
  }
}

/**
 * An Application arrives: checked, then counted against the rate limit, then Turnstile,
 * then kept. Each refusal keeps nothing of the applicant's.
 */
async function apply(request: Request, env: Env, h: Record<string, string>): Promise<Response> {
  const b = await body(request);
  const got = answers(b);
  if ("error" in got) return json(got, 400, h);
  const token = b?.turnstile;
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) return json({ error: "The check that you're a person didn't finish. Try again", field: "turnstile" }, 400, h);
  const ip = request.headers.get("CF-Connecting-IP");
  const dir = directory(env);
  const t = now(env);
  if (!(await dir.tryToApply(ip ?? "unknown", t, BETA_TRIES))) {
    return json({ error: "Too many applications from here. Try again in an hour" }, 429, { ...h, "Retry-After": "3600" });
  }
  const human = await humanCheckOf(env).verify(token, ip);
  if (human === null) return json({ error: "Couldn't check that you're a person. Try again in a minute" }, 503, h);
  if (!human) return json({ error: "The check that you're a person didn't pass. Reload the page and try again", field: "turnstile" }, 403, h);
  const withdraw = newToken();
  await dir.apply(newId(), await hashOf(withdraw), got, t);
  return json({ withdraw }, 201, h);
}

const WITHDRAW_REFUSED = {
  unknown: [404, "No such application. Check the link: it may have been erased"],
  withdrawn: [410, "This application was withdrawn already"],
  joined: [409, "You've joined already, so there's no application to withdraw"],
} as const;

/**
 * The applicant withdraws by their link's token (#332): the Application is withdrawn, and
 * erased 90 days later. A wrong token, or one used already, changes nothing.
 */
async function withdraw(request: Request, env: Env, h: Record<string, string>): Promise<Response> {
  const b = await body(request);
  if (typeof b?.token !== "string" || b.token.length === 0 || b.token.length > 100) return json({ error: "Give token: the one in your withdraw link" }, 400, h);
  const done = await directory(env).withdraw(await hashOf(b.token), now(env));
  if (done !== "done") return json({ error: WITHDRAW_REFUSED[done][1] }, WITHDRAW_REFUSED[done][0], h);
  return json({ status: "withdrawn" }, 200, h);
}

/** A Steward's request: who, as the Steward record names them. */
export interface StewardCtx {
  request: Request;
  env: Env;
  url: URL;
  by: string;
  /** TEMPORARY(hack day): the local Steward of /admin/beta, which reaches the first Account only. */
  local: boolean;
}

/** One Steward route: its method and path (after /portal/api/beta or /admin/beta). */
export interface StewardRoute {
  method: string;
  path: RegExp;
  run(c: StewardCtx, match: RegExpExecArray): Promise<Response>;
}

/** Every Steward route. */
const ID = "([0-9a-f]{32})";

export const STEWARD_ROUTES: readonly StewardRoute[] = [
  { method: "GET", path: /^\/applications$/, run: list },
  { method: "GET", path: new RegExp(`^/applications/${ID}$`), run: read },
  { method: "PATCH", path: new RegExp(`^/applications/${ID}$`), run: decide },
  { method: "POST", path: new RegExp(`^/applications/${ID}/notes$`), run: note },
  { method: "POST", path: new RegExp(`^/applications/${ID}/invite$`), run: invite },
  { method: "DELETE", path: new RegExp(`^/applications/${ID}/invite$`), run: revokeInvite },
  { method: "POST", path: new RegExp(`^/applications/${ID}/invite/resend$`), run: resend },
  { method: "GET", path: /^\/record$/, run: record },
  { method: "PUT", path: /^\/accounts\/([^/]+)\/quota$/, run: setQuota },
  { method: "GET", path: /^\/accounts$/, run: listAccounts },
  { method: "POST", path: /^\/accounts\/([^/]+)\/suspend$/, run: (c, m) => suspend(c, m, true) },
  { method: "POST", path: /^\/accounts\/([^/]+)\/restore$/, run: (c, m) => suspend(c, m, false) },
  // The Access group's sync (#490), for the Portal to show (#491).
  { method: "GET", path: /^\/access$/, run: async (c) => json(await directory(c.env).accessStatus()) },
];

const NO_APPLICATION = () => json({ error: "No such Application" }, 404);

/** The Applications, newest first: with `?status=` and `?country=`, those only (#332). */
async function list(c: StewardCtx): Promise<Response> {
  const status = c.url.searchParams.get("status");
  const country = c.url.searchParams.get("country");
  if (status !== null && !STATUSES.includes(status as Status)) return json({ error: `status is one of ${STATUSES.join(", ")}` }, 400);
  if (country !== null && !/^[A-Z]{2}$/.test(country)) return json({ error: "country is a two-letter code, such as NZ" }, 400);
  const filter = { ...(status !== null && { status: status as Status }), ...(country !== null && { country }) };
  return json({ list: await directory(c.env).applications(now(c.env), filter) });
}

/** An Application in full, with its notes (#332). */
async function read(c: StewardCtx, [, id]: RegExpExecArray): Promise<Response> {
  const a = await directory(c.env).readApplication(id, now(c.env));
  return a ? json({ ...a, invite: a.invite && shown(a.invite) }) : NO_APPLICATION();
}

/** A Steward approves or declines (#332): {"status": "approved"|"declined"} → the Application. */
async function decide(c: StewardCtx, [, id]: RegExpExecArray): Promise<Response> {
  const b = await body(c.request);
  if (b?.status !== "approved" && b?.status !== "declined") return json({ error: "Give status: approved or declined" }, 400);
  const done = await directory(c.env).decide(id, b.status, c.by, now(c.env));
  if (done === "unknown") return NO_APPLICATION();
  if (done === "already") return json({ error: `It's ${b.status} already` }, 409);
  if (done === "invited") return json({ error: "It's invited: revoke its Invite first, then you can decline it" }, 409);
  if (done === "too late") return json({ error: "It's withdrawn or joined: it can't be approved or declined now" }, 409);
  return json(done);
}

/** A Steward adds a private note (#332): {"text"} → 201 Note. */
async function note(c: StewardCtx, [, id]: RegExpExecArray): Promise<Response> {
  const b = await body(c.request);
  const text = typeof b?.text === "string" ? b.text.trim() : "";
  if (text.length === 0 || text.length > NOTE_MAX) return json({ error: `Give text: 1 to ${NOTE_MAX} characters` }, 400);
  const done = await directory(c.env).addNote(id, c.by, text, now(c.env));
  return done === "unknown" ? NO_APPLICATION() : json(done, 201);
}

const notFound = () => new Response("Not found\n", { status: 404 });

/** /portal/api/beta/… for Stewards, and its local-only twin /admin/beta/…. Anyone else: 404, as a path in no route. */
export async function stewardApi(request: Request, env: Env, url: URL): Promise<Response> {
  let by: string;
  if (url.pathname.startsWith("/admin/")) {
    const on = (env as Env & { ADMIN_PLACEHOLDER?: string }).ADMIN_PLACEHOLDER === "on";
    const who = on ? await identify(request, env) : null;
    if (!who || !hasTestToken(who)) return notFound();
    by = "local";
  } else {
    const who = await identify(request, env);
    if (who.kind !== "steward") return notFound();
    by = who.who;
  }
  const path = url.pathname.replace(/^\/(portal\/api|admin)\/beta/, "");
  const here = STEWARD_ROUTES.filter((r) => r.path.test(path));
  if (here.length === 0) return notFound();
  const route = here.find((r) => r.method === request.method);
  if (!route) return json({ error: `Only ${here.map((r) => r.method).join(" or ")}` }, 405);
  return route.run({ request, env, url, by, local: by === "local" }, route.path.exec(path)!);
}

/**
 * A Steward sets an Account's daily quota of transcribed minutes (#342): checked, set, then
 * an entry in the Steward record (the register writes the Account's), then the Account's
 * Radios are told if that paused or resumed its Transcripts. The same quota writes nothing.
 */
async function setQuota(c: StewardCtx, [, encoded]: RegExpExecArray): Promise<Response> {
  const account = await accountNamed(c, encoded);
  if (account === null) return NO_ACCOUNT();
  const dir = directory(c.env);
  const b = await body(c.request);
  if (!goodMinutes(b?.minutes)) return json({ error: `Give minutes: a whole number from 0 to ${MAX_MINUTES}` }, 400);
  const reg = registerOf(c.env, account);
  const t = now(c.env);
  const set = await reg.setQuota(b.minutes, c.by, t);
  if (set.from !== set.quota.minutes) await dir.noteQuota(t, c.by, account, set.quota.minutes, set.from);
  if (set.tell !== undefined) await tellPaused(c.env, reg, set.tell);
  return json(set.quota);
}

const NO_ACCOUNT = () => json({ error: "No such Account" }, 404);

/**
 * The Account a Steward route names, by its URL-encoded id; null for none. TEMPORARY(hack
 * day): the local Steward reaches the first Account only, by its id or as `first`.
 */
async function accountNamed(c: StewardCtx, encoded: string): Promise<string | null> {
  let account: string;
  try {
    account = decodeURIComponent(encoded);
  } catch {
    return null;
  }
  const dir = directory(c.env);
  if (c.local && account === "first") account = await dir.firstAccount();
  const reaches = c.local ? account === (await dir.firstAccount()) : await dir.hasAccount(account);
  return reaches ? account : null;
}

/** An Account's usage counts as the Accounts view shows them (#343). */
async function usageOf(env: Env, id: string, created: number): Promise<{ account: string; created: string } & Usage> {
  return { account: id, created: new Date(created).toISOString(), ...(await registerOf(env, id).usage(now(env))) };
}

/** Every Account's usage counts, oldest first (#343). TEMPORARY(hack day): the local Steward's, the first Account's only. */
async function listAccounts(c: StewardCtx): Promise<Response> {
  const dir = directory(c.env);
  let all = await dir.accounts();
  if (c.local) {
    const first = await dir.firstAccount();
    all = all.filter((a) => a.id === first);
  }
  const iso = (t: number) => new Date(t).toISOString();
  const erased = c.local
    ? []
    : (await dir.erasedAccounts()).map((a) => ({ account: a.id, created: iso(a.created), deletionStarted: iso(a.deletionStarted), erased: iso(a.erased) }));
  return json({ list: await Promise.all(all.map((a) => usageOf(c.env, a.id, a.created))), erased });
}

/**
 * A Steward suspends an Account, or restores it (#343): the register first, with its entry
 * in the record of changes, then the Steward record's, then every Channel's object, which
 * closes its Members and refuses joins while suspended. 409, writing nothing, if it is so
 * already; its Channels' objects are told again all the same, in case one missed it.
 */
async function suspend(c: StewardCtx, [, encoded]: RegExpExecArray, on: boolean): Promise<Response> {
  const account = await accountNamed(c, encoded);
  if (account === null) return NO_ACCOUNT();
  const done = await registerOf(c.env, account).setSuspended(on, c.by);
  const dir = directory(c.env);
  if (done.changed) await dir.noteSuspended(now(c.env), c.by, account, on);
  // Restored, it opens only if no Owner is deleting it (#345).
  await closeChannels(c.env, done.objects, done.closed);
  if (!done.changed) return json({ error: on ? "It's suspended already" : "It isn't suspended" }, 409);
  const created = (await dir.accounts()).find((a) => a.id === account)?.created ?? 0;
  return json(await usageOf(c.env, account, created));
}

/** The Steward record, newest first: `limit` entries, 50 unless it says, 500 at most. */
async function record(c: StewardCtx): Promise<Response> {
  const given = c.url.searchParams.get("limit");
  if (given !== null && !/^[1-9]\d{0,8}$/.test(given)) return json({ error: "limit is a whole number from 1" }, 400);
  return json({ list: await directory(c.env).stewardRecord(given === null ? 50 : Math.min(Number(given), 500)) });
}

// Inviting an applicant (#333): an Invite to start a new Account, from an approved Application.

/** An Invite as the Beta area sees it: never its token. */
const shown = ({ id, email, role, by, made, expires, state }: Invite) => ({ id, email, role, by, made, expires, state });

/** The applicant's email: what the Invite is, what comes next, and its link. */
function inviteEmail(name: string, email: string, link: string): Email {
  return {
    to: email,
    subject: "You're invited to the Pop's Radio beta",
    text: [
      `Hello ${name},`,
      "",
      "Thanks for applying to the Pop's Radio beta. You're invited to start your own Account, as its Owner:",
      "you'll add its Channels and Radios, and bring your people in.",
      "",
      `Open this link and sign in as ${email}. It works once, within ${INVITE_DAYS} days:`,
      link,
      "",
      "If you'd rather not, ignore this email: nothing happens.",
    ].join("\n"),
  };
}

/**
 * Emails the Invite's link to the applicant through the outbox, and answers with it, so
 * the Beta area can show it to copy. An outbox that fails outright is one that didn't send.
 */
async function emailInvite(c: StewardCtx, a: Application, i: Invite, token: string, status: number): Promise<Response> {
  const link = new URL(`/portal/?invite=${token}`, c.url.origin).href;
  const emailed = await outboxOf(c.env).send(inviteEmail(a.name, i.email, link)).catch(() => false);
  return json({ ...shown(i), link, emailed }, status);
}

/** A Steward invites an approved applicant (#333): 201 Invite, with its link and whether it was emailed. */
async function invite(c: StewardCtx, [, id]: RegExpExecArray): Promise<Response> {
  const token = newToken();
  const done = await directory(c.env).inviteApplicant(id, await hashOf(token), newId(), c.by, now(c.env));
  if (done === "unknown") return NO_APPLICATION();
  if (done === "not approved") return json({ error: "Only an approved Application can be invited" }, 409);
  if (done === "pending") return json({ error: "That email has a pending Invite to start an Account already" }, 409);
  return emailInvite(c, done.application, done.invite, token, 201);
}

const NO_INVITE = () => json({ error: "It isn't invited: there's no Invite to change" }, 409);
const USED = () => json({ error: "Its Invite has been used already" }, 409);

/** A Steward resends an Invite (#333): a new link, for 7 days, emailed again; the old link dies. */
async function resend(c: StewardCtx, [, id]: RegExpExecArray): Promise<Response> {
  const token = newToken();
  const done = await directory(c.env).resendInvite(id, await hashOf(token), c.by, now(c.env));
  if (done === "unknown") return NO_APPLICATION();
  if (done === "no invite") return NO_INVITE();
  if (done === "used") return USED();
  if (done === "pending") return json({ error: "That email has another pending Invite to start an Account: revoke this one" }, 409);
  return emailInvite(c, done.application, done.invite, token, 200);
}

/** A Steward revokes an Invite (#333): its link stops working, and the Application is approved again. */
async function revokeInvite(c: StewardCtx, [, id]: RegExpExecArray): Promise<Response> {
  const done = await directory(c.env).revokeApplicantInvite(id, c.by, now(c.env));
  if (done === "unknown") return NO_APPLICATION();
  if (done === "no invite") return NO_INVITE();
  if (done === "used") return USED();
  return json({ ...done, invite: null });
}
