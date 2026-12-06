// The Portal page's logic (#205): an Admin manages the Account's Channels through the
// admin API (service/src/admin.ts). The page (portal/page.js) draws it; the tests
// (portal/portal.test.mjs) check it without a browser.
//
// The API is at the same origin, behind the same Cloudflare Access sign-in as the page,
// so there's no token and no CORS. Every answer is JSON; an error is {"error": "..."}.

import { regionText } from "./region.js?v=491-sign-in";

const API = "/portal/api/channels";
const CHANGES = "/portal/api/changes"; // the record of Admins' changes (#252)
const ACCOUNTS = "/portal/api/accounts"; // the Accounts the Person is in, with their role in each (#337)
const PEOPLE = "/portal/api/people"; // the Account's Persons (#337, #338)
const INVITES = "/portal/api/invites"; // the Account's pending Invites (#338)
const ACCEPT = "/portal/api/invites/accept"; // accepting an Invite: names no Account (#338)
const OPEN = "/portal/api/invites/open"; // what an Invite's link is: names no Account (#333)
/** The header each call names the chosen Account in (#337). */
export const ACCOUNT_HEADER = "Pops-Account";
const RADIOS = "/portal/api/radios"; // the Account's Radios (#206)
const ME = "/portal/api/me"; // a Person's own view: My Channels, and signing their Radios out (#339)
const QUOTA = "/portal/api/quota"; // today's use of the daily quota of transcribed minutes (#342)
const DELETION = "/portal/api/account/deletion"; // deleting the Account, and cancelling that (#345)
const REGION = "/portal/api/region"; // the Account's region, where its new Channels are made (#344)
const SIGN_IN = "/portal/api/sign-in"; // whether the Account's people can sign in yet (#491)
const NAME_RE = /^[a-z0-9-]{1,32}$/;

/** What the Admin is told when Access's sign-in has run out. */
export const SIGNED_OUT = "Your sign-in has run out. Reload the page to sign in again.";

/** An answer the Admin should see: the service's words, and its status. */
export class PortalError extends Error {
  /** `data`: the answer's JSON, for a refusal that carries more than its words (#340's extra Channels). */
  constructor(message, status, data = null) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

/**
 * The admin API's calls. Each gives the answer's JSON, or throws a PortalError. Each
 * but accounts() names the Account `account()` gives, if it gives one (#337).
 */
export function portalApi(fetchImpl = globalThis.fetch.bind(globalThis), account = () => null) {
  async function call(method, path = "", body, base = API) {
    const headers = body === undefined ? {} : { "Content-Type": "application/json" };
    const named = base === ACCOUNTS || base === ACCEPT || base === OPEN ? null : account();
    if (named) headers[ACCOUNT_HEADER] = named;
    let res;
    try {
      res = await fetchImpl(base + path, {
        method,
        credentials: "same-origin",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      // A fetch that fails outright is most often Access sending us to its sign-in page
      // on another origin, which fetch can't follow.
      throw new PortalError("Couldn't reach the Portal. Reload the page to sign in again.", 0);
    }
    if (res.status === 401) throw new PortalError(SIGNED_OUT, 401);
    if (res.status === 204) return null;
    const json = (res.headers.get("content-type") ?? "").includes("application/json");
    // A page that isn't JSON is Access's sign-in page, served in place of the API.
    if (!json && res.ok) throw new PortalError(SIGNED_OUT, res.status);
    const data = json ? await res.json().catch(() => null) : null;
    if (!res.ok) throw new PortalError(data?.error ?? `The Portal answered ${res.status}`, res.status, data);
    return data;
  }
  return {
    list: async () => (await call("GET")).list,
    create: (name, region) => call("POST", "", { name, ...(region && { region }) }), // in the Account's region unless one is chosen (#414)
    rename: (ref, name) => call("PATCH", `/${ref}`, { name }),
    archive: (ref, archived) => call("PATCH", `/${ref}`, { archived }),
    move: (ref, region) => call("PUT", `/${ref}/region`, { region }), // to another region (#415)
    reorder: async (refs) => (await call("PUT", "/order", { refs })).list,
    remove: (ref) => call("DELETE", `/${ref}`),
    changes: async (limit) => (await call("GET", `?limit=${limit}`, undefined, CHANGES)).list,
    accounts: () => call("GET", "", undefined, ACCOUNTS),
    people: async () => (await call("GET", "", undefined, PEOPLE)).list,
    addPerson: (who, role, channels) => call("POST", "", { who, role, channels }, PEOPLE),
    setRole: (who, role) => call("PATCH", `/${encodeURIComponent(who)}`, { role }, PEOPLE),
    removePerson: (who) => call("DELETE", `/${encodeURIComponent(who)}`, undefined, PEOPLE),
    me: () => call("GET", "", undefined, ME),
    signOut: (ref) => call("DELETE", `/radios/${ref}`, undefined, ME),
    invites: async () => (await call("GET", "", undefined, INVITES)).list,
    invite: (email, role, channels) => call("POST", "", { email, role, channels }, INVITES),
    revoke: (id) => call("DELETE", `/${id}`, undefined, INVITES),
    // An Invite to start a new Account (#336) also takes the Account's name and region.
    accept: (token, start) => call("POST", "", start ? { token, name: start.name, region: start.region } : { token }, ACCEPT),
    openInvite: (token) => call("POST", "", { token }, OPEN),
    radios: async () => (await call("GET", "", undefined, RADIOS)).list,
    peekCode: (code) => call("GET", `/code/${encodeURIComponent(code)}`, undefined, RADIOS),
    addRadio: (code, name, channels) => call("POST", "", { code, name, channels }, RADIOS),
    removeRadio: (ref) => call("DELETE", `/${ref}`, undefined, RADIOS),
    // An Admin's changes to a paired Radio, and a Channel's Members (#280).
    renameRadio: (ref, name) => call("PATCH", `/${ref}`, { name }, RADIOS),
    setRadioChannels: (ref, channels) => call("PATCH", `/${ref}`, { channels }, RADIOS),
    members: async (channel) => (await call("GET", `/${channel}/members`)).list,
    addMember: (channel, radio) => call("PUT", `/${channel}/members/${radio}`),
    takeOff: (channel, radio) => call("DELETE", `/${channel}/members/${radio}`),
    // Linking a paired Radio to a Person, and a Person's Channels (#340).
    linkRadio: (ref, who, confirm = false) => call("PUT", `/${ref}/person`, confirm ? { who, confirm: true } : { who }, RADIOS),
    unlinkRadio: (ref) => call("DELETE", `/${ref}/person`, undefined, RADIOS),
    setPersonChannels: (who, channels) => call("PUT", `/${encodeURIComponent(who)}/channels`, { channels }, PEOPLE),
    // Today's use of the quota (#342): {minutes, usedSeconds, paused, resumes}.
    quota: () => call("GET", "", undefined, QUOTA),
    // Deleting the Account, Owners only (#345): {started, erases}; and cancelling that.
    startDeletion: (confirm) => call("POST", "", { confirm }, DELETION),
    cancelDeletion: () => call("DELETE", "", undefined, DELETION),
    // The Account's region (#344): an Owner or Admin sees it; only an Owner changes it.
    region: async () => (await call("GET", "", undefined, REGION)).region,
    setRegion: (region) => call("PUT", "", { region }, REGION),
    // Whether the Account's people can sign in yet (#491): {on, failed, waiting}; and an Owner's "Try again".
    signIn: () => call("GET", "", undefined, SIGN_IN),
    retrySignIn: () => call("POST", "/retry", undefined, SIGN_IN),
  };
}

// Deleting the Account (#345, spec #327 "Deleting an Account"): an Owner types its name, or
// its id while it has none; it closes for 30 days, when an Owner can cancel, and is then
// erased. GET /portal/api/accounts gives each Account's "deleting": {started, erases} meanwhile.

/** What an Owner types to delete Account `a`: its name, or its id while it has none. */
export function deletionTarget(a) {
  return a.name ?? a.account;
}

/** The typed confirmation's label. */
export function deletionConfirmLabel(a) {
  return `Type the Account's ${a.name ? "name" : "id"}, ${deletionTarget(a)}, to confirm`;
}

/** Why the typed confirmation won't do, or null if it will. The service checks it the same way. */
export function deletionProblem(typed, a) {
  const want = deletionTarget(a);
  const t = typed.trim();
  if (t === want) return null;
  return t ? `That isn't it. Type ${want} exactly.` : `Type ${want} to confirm.`;
}

/** The warning above it: what goes, when, and that it can be undone until then. */
export function deleteAccountWarning(label) {
  return `Deleting ${label} closes it at once: its Radios are disconnected, and no one can use it in the Portal. After 30 days its Channels, Transcripts, Radios and people are erased for good. Until then an Owner can cancel, and everything comes back as it was.`;
}

/**
 * What everyone in an Account being deleted sees in place of it: when it is erased, in the
 * browser's own time, and who can cancel. `timeZone` is for the tests.
 */
export function deletingText(deleting, role, locale = "en-NZ", timeZone = undefined) {
  const t = new Date(deleting.erases);
  const day = t.toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone }).replace(",", "");
  const time = t.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit", hour12: true, timeZone }).replace(/\s?([ap])\.?m\.?/i, (_, x) => ` ${x.toLowerCase()}m`);
  const who = role === "owner" ? "You can" : "An Owner can";
  return `This Account is being deleted. On ${day} at ${time}, its Channels, Transcripts, Radios and people are erased for good. ${who} cancel that until then.`;
}

const minutesText = (n) => `${n} minute${n === 1 ? "" : "s"}`;

/**
 * Today's use of the Account's daily quota of transcribed minutes (#342), as one small
 * line for Owners and Admins. Paused, it says until when in the browser's own time, as
 * Radios do (RFC 0007): 00:00 UTC is 1:00 pm in New Zealand in summer.
 */
export function quotaText(q, now = new Date()) {
  const used = Math.round(q.usedSeconds / 60);
  if (!q.paused) {
    if (used === 0 && q.usedSeconds > 0) return `Transcribed today: under 1 of ${minutesText(q.minutes)}`;
    return `Transcribed today: ${used} of ${minutesText(q.minutes)}`;
  }
  const t = new Date(q.resumes);
  const h = t.getHours();
  const time = `${h % 12 || 12}:${String(t.getMinutes()).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
  const tomorrow = t.toDateString() !== now.toDateString() ? " tomorrow" : "";
  return `Transcripts paused until ${time}${tomorrow}: ${Math.min(used, q.minutes)} of ${minutesText(q.minutes)} used`;
}

// The Account switcher (#337): GET /portal/api/accounts gives {who, list}, each
// {account, name, role}, oldest first; every other call names the chosen one.

/** Where the browser keeps the chosen Account, so a reload opens it. */
export const ACCOUNT_KEY = "portal.account";

/** The Account to show: `saved` if the Person is still in it, otherwise their first; null in none. */
export function chooseAccount(list, saved) {
  return list.some((a) => a.account === saved) ? saved : (list[0]?.account ?? null);
}

/** A role as the Portal says it. */
export function roleText(role) {
  return { owner: "Owner", admin: "Admin" }[role] ?? "No role";
}

/** An Account's name, or its place in the list until it has one. */
export function accountLabel(a, i) {
  return a.name ?? `Account ${i + 1}`;
}

/** The switcher's choices: each Account and the Person's role in it. */
export function switcherOptions(list) {
  return list.map((a, i) => ({ value: a.account, text: `${accountLabel(a, i)} (${roleText(a.role)})` }));
}

/** Whether `role` manages the Account's Channels: Owners and Admins do. */
export function canManage(role) {
  return role === "owner" || role === "admin";
}

// The People tab (#338): who is in the Account, bringing someone in by email or by
// Invite, and the pending Invites.

/** The roles someone with `role` can give (spec #327, "Roles"): an Owner any, an Admin no role only. */
export function rolesToGive(role) {
  return { owner: ["none", "admin", "owner"], admin: ["none"] }[role] ?? [];
}

/** A role as a choice when bringing someone in. */
export function roleChoice(role) {
  return { owner: "Owner", admin: "Admin", none: "No role: just their Channels" }[role];
}

/** Why a typed email won't do, or null if it will. The service has a looser rule; this catches typos. */
export function emailProblem(typed) {
  const email = typed.trim();
  if (!email) return "Type their email.";
  if (/\s/.test(email)) return "An email has no spaces.";
  if (!/^[^@]+@[^@]+\.[^@]+$/.test(email)) return "That doesn't look like an email: it needs an @ and a domain, like nan@example.com.";
  return null;
}

/** A Person's (or an Invite's) Channels as words: Owners and Admins have every Channel. */
export function channelsText(role, refs, channels) {
  if (role === "owner" || role === "admin") return "Every Channel";
  const names = refs.map((r) => channels.find((c) => c.ref === r)?.name).filter(Boolean);
  return names.length ? names.join(", ") : "No Channels yet";
}

/** The Account's Persons, Owners first, then Admins, then everyone else, each by email. */
export function peopleInOrder(list) {
  const rank = { owner: 0, admin: 1, none: 2 };
  return [...list].sort((a, b) => rank[a.role] - rank[b.role] || a.who.localeCompare(b.who));
}

/** What the Owner or Admin is told once an Invite is made: emailed, or the link to copy. */
export function inviteMadeText(inv) {
  return inv.emailed
    ? `Emailed an Invite to ${inv.email}. It works once, within 7 days. You can copy its link too:`
    : `Email isn't set up yet, so copy this link and send it to ${inv.email} yourself. It works once, within 7 days, and only for them:`;
}

// Whether each person can sign in yet (#491). Bringing someone in puts their email in the
// Access group the service keeps (#490), a few seconds later; until then Access won't send
// them a PIN. GET /portal/api/sign-in says whose emails the group hasn't taken yet.

/** A Person's or an Invite's sign-in, as a badge: null while the sync is off or not known, or for a script. */
export function signInState(email, status) {
  if (!status?.on || !email.includes("@") || email.startsWith("service:")) return null;
  return status.waiting.includes(email.toLowerCase()) ? { key: "waiting", text: "Setting up sign-in…" } : { key: "ready", text: "Can sign in" };
}

/** After a failed sync that someone here waits on: what to say, and whether to offer "Try again" (an Owner's). Null otherwise. */
export function signInTrouble(status, role) {
  if (!status?.on || !status.failed || status.waiting.length === 0) return null;
  const owner = role === "owner";
  return { text: `Setting up sign-in hasn't worked yet. It tries again by itself, or ${owner ? "you" : "an Owner"} can try now.`, retry: owner };
}

/** Whether anyone is still waiting, so the People tab looks again in a while. */
export function stillSettingUp(status) {
  return Boolean(status?.on && status.waiting.length > 0);
}

/** What the Owner or Admin is told once they've added someone: where and how they sign in. */
export function addedText(email, portal, emailed) {
  return `Added ${email}. They sign in at ${portal} with a one-time PIN sent to that email, once the list says they can. ${emailed ? "We've emailed them to say so." : "We couldn't email them, so tell them yourself."}`;
}

/** When an Invite runs out, plainly: "Expires today", "Expires tomorrow", "Expires in 6 days". */
export function expiresText(iso, now = new Date()) {
  const days = Math.round((new Date(iso) - now) / 86400000);
  if (days <= 0) return "Expires today";
  if (days === 1) return "Expires tomorrow";
  return `Expires in ${days} days`;
}

/** The words of the revoke confirm. */
export function revokeWarning(email) {
  return `Revoke the Invite for ${email}? Its link stops working. You can make another.`;
}

/** The Invite's token in the page's address (/portal/?invite=…), or null. */
export function inviteFromUrl(search = "") {
  return new URLSearchParams(search).get("invite") || null;
}

/** The page's address without its Invite token, so a reload doesn't try it again. */
export function withoutInvite(href) {
  const u = new URL(href);
  u.searchParams.delete("invite");
  return u.pathname + u.search + u.hash;
}

/** What an Owner is told once they've given someone a role. */
export function roleSetText(who, role) {
  return role === "none" ? `${who} has no role now: just their Channels.` : `${who} is now ${role === "owner" ? "an Owner" : "an Admin"}.`;
}

/** What a Person is told once they've accepted an Invite. */
export function acceptedText(label, role) {
  return role === "none" ? `You're in ${label} now, with your Channels.` : `You're in ${label} now, as ${role === "owner" ? "an Owner" : "an Admin"}.`;
}

/**
 * An Invite to start a new Account (#333), from the beta, as its link's page says it:
 * who it's for, what comes next, and until when. Accepting it, the Person names the
 * Account and confirms its region (#336: start.js). `timeZone` is for the tests; the
 * page uses the browser's.
 */
export function newAccountInvite(inv, locale = "en-NZ", timeZone = undefined) {
  const until = new Date(inv.expires).toLocaleDateString(locale, { day: "numeric", month: "long", timeZone });
  return {
    title: "You're invited to the Pop's Radio beta",
    lead: `This Invite is for ${inv.email}: to start your own Account on Pop's Radio, as its Owner.`,
    steps: [
      "Accept the Invite, then name your Account and confirm its region. That makes your Account.",
      "Add a Channel or two: one for each group who talk together.",
      "Add your Radios, and invite your people.",
    ],
    until: `The link works once, until ${until}.`,
  };
}

/** What a Person with no role in the Account sees in place of its Channels. */
export function noRoleNote(label) {
  return `You have no role in ${label}, so you can't change its Channels. Its Owners and Admins can.`;
}

// Removing a Person (#339): an Owner removes anyone, an Admin a Person with no role only.
// Their Radios in the Account go with them; the service keeps the last Owner.

/** Whether someone with `role` may remove `person`. Never yourself: that's leaving. */
export function mayRemove(role, person, me) {
  if (person.who === me) return false;
  return role === "owner" || (role === "admin" && person.role === "none");
}

/** The words of the remove-a-Person confirm. */
export function removePersonWarning(who) {
  return `Remove ${who} from the Account? Their Radios in this Account are removed too and go back to their pairing screen. Their Radios in other Accounts carry on.`;
}

// My Channels (#339): a Person's own view. GET /portal/api/me gives {who, role, channels:
// [{ref, name}], radios: [Radio]} for the Account; the switcher's list gives their Accounts.

/** The Person's Accounts, each with their role in it (and in words), and which one is open. */
export function myAccounts(list, current) {
  return list.map((a, i) => ({ account: a.account, label: accountLabel(a, i), role: a.role, roleText: roleText(a.role), open: a.account === current }));
}

/** What My Channels says with no Channels, or "". */
export function myChannelsNote(channels) {
  return channels.length ? "" : "You have no Channels in this Account yet. Its Owners and Admins can give you some.";
}

/** What My Channels says with no Radios, or "". */
export function myRadiosNote(radios) {
  return radios.length ? "" : "No Radios of yours in this Account.";
}

/** The words of the sign-out confirm. */
export function signOutWarning(name) {
  return `Sign out ${name}? It comes off every Channel and goes back to its pairing screen. To use it again, pair it again with a new code.`;
}

/** What the Admin typed, as a Channel name: names are lower case, so a capital never fails one. */
export function asName(typed) {
  return typed.trim().toLowerCase();
}

/** Why a Channel name won't do, or null if it will. The service has the same rule. */
export function nameProblem(name) {
  if (NAME_RE.test(name)) return null;
  if (!name) return "Type a name for the Channel.";
  if (name.length > 32) return `That's ${name.length} characters. A Channel name is up to 32.`;
  if (/\s/.test(name)) return "A Channel name can't have a space. Use - instead.";
  const bad = [...new Set(name.replace(/[a-z0-9-]/g, ""))].map((c) => `"${c}"`).join(" ");
  return `A Channel name can't have ${bad}. Use a-z, 0-9 and -.`;
}

/** The Channel's talk.html link. It grants nothing: it only fills in the Channel name. */
export function talkLink(name) {
  return `https://popsradio.chrisbarlow.nz/talk.html?channel=${encodeURIComponent(name)}`;
}

/** The Channels in order, live ones apart from archived ones. */
export function inOrder(list) {
  const sorted = [...list].sort((a, b) => a.position - b.position);
  return { live: sorted.filter((c) => !c.archived), archived: sorted.filter((c) => c.archived) };
}

/**
 * Every ref in the new order after moving one live Channel up (-1) or down (+1) past its
 * next live neighbour; archived Channels keep their places. null if it's already at that end.
 */
export function moved(list, ref, step) {
  const refs = [...list].sort((a, b) => a.position - b.position);
  const from = refs.findIndex((c) => c.ref === ref);
  if (from < 0) return null;
  let to = from + step;
  while (to >= 0 && to < refs.length && refs[to].archived) to += step;
  if (to < 0 || to >= refs.length) return null;
  [refs[from], refs[to]] = [refs[to], refs[from]];
  return refs.map((c) => c.ref);
}

/** The words of the delete confirm: what goes, for good. */
export function deleteWarning(name) {
  return `Delete ${name}? The Channel and all its Transcripts go for good. This can't be undone.`;
}

// The recent changes (#253): GET /portal/api/changes gives entries newest first, each
// {at, admin, action, ref, name, from?, order?} (service/README.md, "The record of changes").

/** How many changes the page shows first. */
export const CHANGES_FIRST = 20;
const CHANGES_MAX = 500; // the most the service gives

/** The limit for "Show more", or null if there's no more: the last page wasn't full, or it's at the most. */
export function moreLimit(limit, got) {
  if (got < limit || limit >= CHANGES_MAX) return null;
  return Math.min(limit + CHANGES_FIRST, CHANGES_MAX);
}

const ROLE_GIVEN = { owner: " an Owner", admin: " an Admin" };

/** A list of Channel names, as parts: a, b, c. */
const nameList = (names) => names.flatMap((n, i) => (i ? [", ", { name: n }] : [{ name: n }]));

/**
 * What the Admin did, as words, Channel names ({name}), Persons ({person}) and Radio
 * names ({radio}), so the page can set those apart.
 */
export function changeParts(e) {
  const name = { name: e.name };
  const person = { person: e.name };
  const radio = { radio: e.name };
  switch (e.action) {
    case "added Radio":
      return ["added Radio ", radio];
    case "removed Radio":
      return e.person ? ["removed Radio ", radio, " with ", { person: e.person }] : ["removed Radio ", radio];
    case "signed in Radio":
      return ["signed in on Radio ", radio];
    case "signed out Radio":
      return ["signed out Radio ", radio];
    case "linked Radio":
      return ["linked Radio ", radio, " to ", { person: e.person }, ...(e.order?.length ? [", giving them ", ...nameList(e.order)] : [])];
    case "unlinked Radio":
      return ["unlinked Radio ", radio, " from ", { person: e.person }];
    case "changed Person Channels":
      return e.order?.length ? ["gave ", person, " the Channels ", ...nameList(e.order)] : ["took ", person, "'s Channels away"];
    case "removed":
      return ["removed ", person, ...(ROLE_GIVEN[e.role] ? [",", ROLE_GIVEN[e.role], ","] : []), " from the Account"];
    case "renamed Radio":
      return ["renamed Radio ", { radio: e.from }, " to ", radio];
    case "changed Radio Channels":
      return e.order?.length ? ["put Radio ", radio, " on ", ...nameList(e.order)] : ["took Radio ", radio, " off every Channel"];
    case "role changed":
      return ROLE_GIVEN[e.role] ? ["made ", person, ROLE_GIVEN[e.role]] : ["took ", person, "'s role away"];
    case "left":
      return ["left the Account"];
    case "added":
      return ["added ", person, ...(ROLE_GIVEN[e.role] ? [" as", ROLE_GIVEN[e.role]] : [])];
    case "invite made":
      return ["made an Invite for ", person, ...(ROLE_GIVEN[e.role] ? [" as", ROLE_GIVEN[e.role]] : [])];
    case "invite sent":
      return ["emailed an Invite to ", person];
    case "invite revoked":
      return ["revoked the Invite for ", person];
    case "invite used":
      return ["joined with an Invite", ...(ROLE_GIVEN[e.role] ? [" as", ROLE_GIVEN[e.role]] : [])];
    case "moved in":
      return ["moved the Account in"];
    case "deletion started": // by an Owner (#345)
      return ["started deleting the Account"];
    case "deletion cancelled":
      return ["cancelled deleting the Account"];
    case "created Account": // its first entry (#336), by its first Owner
      return ["started the Account ", name, ...(e.region ? [` in ${regionText(e.region)}`] : [])];
    case "region changed": // by an Owner (#344): for new Channels only; or a Channel moved (#415)
      if (e.ref) return ["moved ", name, ` from ${regionText(e.from)} to ${regionText(e.region)}`];
      return e.from
        ? [`changed the Account's region from ${regionText(e.from)} to ${regionText(e.region)}, for new Channels`]
        : [`set the Account's region to ${regionText(e.region)}, for new Channels`];
    case "quota changed": // by a Steward (#342)
      return [`set the daily Transcripts quota from ${e.from} to ${minutesText(e.minutes)}`];
    case "created": // in its region (#414); older entries name none
      return ["created ", name, ...(e.region ? [` in ${regionText(e.region)}`] : [])];
    case "renamed":
      return ["renamed ", { name: e.from }, " to ", name];
    case "reordered": {
      if (!e.order?.length) return ["put the Channels in a new order"];
      return ["put the Channels in the order ", ...nameList(e.order)];
    }
    default: // created, archived, brought back, deleted, and anything newer
      return [`${e.action} `, name];
  }
}

/** The change as plain words. */
export function changeText(e) {
  return changeParts(e).map((p) => (typeof p === "string" ? p : (p.name ?? p.person ?? p.radio))).join("");
}

/** Who made the change: an Admin's email, a script with an Access service token, or a local test. */
export function adminText(admin = "") {
  if (admin === "local") return "a local test";
  if (admin.startsWith("service:")) return `a script (${admin.slice("service:".length)})`;
  return admin;
}

// The menu (#253): the page's parts, one shown at a time, the chosen one kept in
// the URL's hash so a reload or a link opens it.

/** The menu's tabs, in order; each is also its hash (#channels, #radios, #people, #changes). */
export const TABS = ["channels", "radios", "people", "changes"];

/** The tab a URL's hash names, or Channels when it names none (an old #archived link among them). */
export function tabFromHash(hash = "") {
  const tab = String(hash).replace(/^#/, "");
  return TABS.includes(tab) ? tab : TABS[0];
}

/** The tab a key moves to from this one (arrows wrap; Home and End go to the ends), or null. */
export function tabAfterKey(tab, key) {
  const i = TABS.indexOf(tab);
  const n = TABS.length;
  switch (key) {
    case "ArrowRight": return TABS[(i + 1) % n];
    case "ArrowLeft": return TABS[(i - 1 + n) % n];
    case "Home": return TABS[0];
    case "End": return TABS[n - 1];
    default: return null;
  }
}

// Archived Channels (#417): a section at the bottom of the Channels tab, closed at first.

/** Whether a URL's hash is an old link to the Archived tab, which opens the section. */
export function opensArchived(hash = "") {
  return String(hash).replace(/^#/, "") === "archived";
}

/** The section's title, with its count; null when none are archived, so it's left out. */
export function archivedTitle(count) {
  return count > 0 ? `Archived Channels (${count})` : null;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** When, in the browser's own time: "Today, 2:02 pm", "Yesterday, …", "Thu 3 Dec, …", with the year if it isn't this one. */
export function whenText(iso, now = new Date()) {
  const t = new Date(iso);
  if (isNaN(t)) return iso;
  const h = t.getHours();
  const time = `${h % 12 || 12}:${String(t.getMinutes()).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
  const dayOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  if (dayOf(t) === dayOf(now)) return `Today, ${time}`;
  if (dayOf(t) === yesterday) return `Yesterday, ${time}`;
  const year = t.getFullYear() === now.getFullYear() ? "" : ` ${t.getFullYear()}`;
  return `${DAYS[t.getDay()]} ${t.getDate()} ${MONTHS[t.getMonth()]}${year}, ${time}`;
}

// Radios (#206, RFC 0003): an Admin adds a Radio by the Pairing code on its screen, names
// it and ticks its Channels. GET /portal/api/radios gives each paired Radio as
// {ref, name, model, channels: [{ref, name}], addedBy, addedAt} (service/README.md).

/** The Pairing code's 30 characters: no 0 O 1 I L U, so none can be mistaken for another. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A Pairing code as typed: any case, with spaces or hyphens anywhere. */
export function asCode(typed) {
  return String(typed ?? "").toUpperCase().replace(/[\s-]/g, "");
}

/** Why a Pairing code won't do, or null. A character outside the alphabet is never guessed at. */
export function codeProblem(code) {
  if (!code) return "Type the code on the Radio's screen.";
  if ([...code].some((c) => !CODE_ALPHABET.includes(c))) return "Check the code. There's no 0, O, 1, I, L or U in a Pairing code.";
  if (code.length !== 6) return `A Pairing code is six characters. That's ${code.length}.`;
  return null;
}

/** Why a Radio's name won't do, or null. The service has the same rule: 1 to 32 characters, no control characters. */
export function radioNameProblem(name) {
  const n = [...name].length;
  if (n === 0) return "Give the Radio a name, such as Kitchen R1.";
  if (n > 32) return `That's ${n} characters. A Radio's name is up to 32.`;
  if (/[\u0000-\u001f\u007f]/.test(name)) return "A Radio's name can't have that character.";
  return null;
}

/** "2 minutes ago", for when a Radio registered. */
export function agoText(iso, now = new Date()) {
  const minutes = Math.floor((now - new Date(iso)) / 60_000);
  if (!(minutes >= 1)) return "just now";
  return minutes === 1 ? "a minute ago" : `${minutes} minutes ago`;
}

/** What a live code belongs to, in words: a new Radio, or a paired one left with no Channels. */
export function foundText(found, now = new Date()) {
  if (found.name) return `This is ${found.name}, which has no Channels now. Tick its Channels to put it back.`;
  return `A new ${found.model ?? "Radio"}, registered ${agoText(found.registered, now)}.`;
}

/** The ticked Channels' refs, in the Account's order, which is the order on the Radio. */
export function tickedInOrder(list, ticked) {
  return inOrder(list).live.filter((c) => ticked.has(c.ref)).map((c) => c.ref);
}

/** A Radio's Channels, as words. */
export function radioChannelsText(radio) {
  return radio.channels.length ? radio.channels.map((c) => c.name).join(", ") : "No Channels. It shows its pairing screen.";
}

/** The words of the remove confirm. */
export function removeWarning(name) {
  return `Remove ${name}? It comes off every Channel and goes back to its pairing screen. Its key is refused from now on, so it has to be paired again with a new code. This can't be undone.`;
}

// An Admin's changes to a paired Radio (#280): its Channels and its name, and a Channel's
// Members, the Radios with it, each {ref, name, model, on}, `on` if on it now.
// A Radio's Channels are in the Account's order, which is the order on the Radio (RFC 0004).

/** Whether the Radio has the Channel `ref`. */
export function hasChannel(radio, ref) {
  return radio.channels.some((c) => c.ref === ref);
}

/** The Radios a Channel can add: those without it and with Channels of their own (not linked, #340), by name. */
export function notMembers(radios, channel) {
  return radios.filter((r) => !hasChannel(r, channel) && editsOwnChannels(r)).sort((a, b) => a.name.localeCompare(b.name));
}

// Linking a paired Radio to a Person (#340): it follows their Channels, live, so its own
// Channels aren't edited. PUT /portal/api/radios/<ref>/person refuses with 409 and
// {extra: [{ref, name}]} when the link would give the Person Channels they don't have, and
// the Admin confirms first.

/** A linked Radio's Channels, as the Radios tab heads them: "Channels from <Person>"; null for one not linked. */
export function linkedText(radio) {
  return radio.person ? `Channels from ${radio.person}` : null;
}

/** Whether the Radio's own Channels are edited here: not a linked one's, which are its Person's. */
export function editsOwnChannels(radio) {
  return !radio.person;
}

/** The Channels a refused link would give the Person, for the confirm; null for any other refusal. */
export function linkExtra(error) {
  return error?.status === 409 && Array.isArray(error.data?.extra) ? error.data.extra : null;
}

/** The Persons a Radio can be linked to: everyone in the Account but the one it follows, Owners first. */
export function linkChoices(people, radio) {
  return peopleInOrder(people.filter((p) => p.who !== radio.person));
}

/** The words of the link confirm. */
export function linkConfirmText(radioName, who, extra) {
  const names = extra.map((c) => c.name);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  return `Linking ${radioName} gives ${who} ${list} too, and every Radio linked to them follows. Give them ${names.length > 1 ? "these Channels" : "this Channel"}?`;
}

/** A Channel's Members in words: how many, and how many are on it now. */
export function membersText(members) {
  const n = members.length;
  if (n === 0) return "No Radios have this Channel yet.";
  const on = members.filter((m) => m.on).length;
  if (n === 1) return on ? "1 Radio, on it now." : "1 Radio, not on it now.";
  const now = on === 0 ? "none" : on === n ? (n === 2 ? "both" : "all") : String(on);
  return `${n} Radios, ${now} on it now.`;
}

/** What the Channels editor says, given the Channels ticked: none takes the Radio to its pairing screen. */
export function channelsEditorNote(ticked) {
  return ticked.size ? "Tick the Channels it's on. It has them in the Account's order." : "With no Channels it goes back to its pairing screen, showing a code to add it again.";
}
