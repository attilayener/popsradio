// The Portal's Beta area (#331, spec #327 "Steward area"): Stewards see the Applications
// to the beta. The page (portal/beta-page.js) draws it; the tests (portal/beta.test.mjs)
// check it without a browser. The API (service/src/beta.ts) is at /portal/api/beta, at
// this origin, behind the same Access sign-in as the rest of the Portal. Anyone but a
// Steward gets 404 there, as if it weren't.
import { countryName, RADIOS, WIFI } from "../beta/form.js?v=332-review";
import { expiresText, inviteMadeText } from "./portal.js?v=417-archived";

const API = "/portal/api/beta";

/** What a Steward is told when Access's sign-in has run out. */
export const SIGNED_OUT = "Your sign-in has run out. Reload the page to sign in again.";
/** What anyone else is told. */
export const NOT_STEWARD = "The Beta area is for Stewards only.";

export class BetaError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** The Beta area's calls. Each gives the answer's JSON, or throws a BetaError. */
export function betaApi(fetchImpl = globalThis.fetch.bind(globalThis)) {
  async function call(method, path, body) {
    let res;
    try {
      res = await fetchImpl(API + path, {
        method,
        credentials: "same-origin",
        headers: body === undefined ? {} : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new BetaError("Couldn't reach the Portal. Reload the page to sign in again.", 0);
    }
    if (res.status === 401) throw new BetaError(SIGNED_OUT, 401);
    if (res.status === 404) throw new BetaError(NOT_STEWARD, 404);
    if (res.status === 204) return null;
    const json = (res.headers.get("content-type") ?? "").includes("application/json");
    if (!json && res.ok) throw new BetaError(SIGNED_OUT, res.status); // Access's sign-in page, in place of the API
    const data = json ? await res.json().catch(() => null) : null;
    if (!res.ok) throw new BetaError(data?.error ?? `The Portal answered ${res.status}`, res.status);
    return data;
  }
  return {
    applications: async () => (await call("GET", "/applications")).list,
    record: async (limit = 50) => (await call("GET", `/record?limit=${limit}`)).list,
    // Reviewing (#332): one in full with its notes, a note, and approving or declining.
    application: (id) => call("GET", `/applications/${id}`),
    note: (id, text) => call("POST", `/applications/${id}/notes`, { text }),
    decide: (id, status) => call("PATCH", `/applications/${id}`, { status }),
    // Inviting the applicant to start an Account (#333): each answers with the Invite and its link, or (revoke) the Application.
    invite: (id) => call("POST", `/applications/${id}/invite`),
    resend: (id) => call("POST", `/applications/${id}/invite/resend`),
    revokeInvite: (id) => call("DELETE", `/applications/${id}/invite`),
    // The Accounts view (#343): each Account's usage counts; its quota; suspending and restoring it.
    // And the Accounts its Owners deleted and the service erased (#345): {list, erased}.
    accounts: async () => {
      const { list, erased = [] } = await call("GET", "/accounts");
      return { list, erased };
    },
    setQuota: (account, minutes) => call("PUT", `/accounts/${encodeURIComponent(account)}/quota`, { minutes }),
    suspend: (account) => call("POST", `/accounts/${encodeURIComponent(account)}/suspend`),
    restore: (account) => call("POST", `/accounts/${encodeURIComponent(account)}/restore`),
  };
}

const STATUS = { new: "New", approved: "Approved", declined: "Declined", invited: "Invited", joined: "Joined", withdrawn: "Withdrawn" };
const GROUP = { family: "A family", team: "A team", friends: "Friends", other: "A group" };

/** A status as the Beta area says it. */
export function statusText(status) {
  return STATUS[status] ?? status;
}

/** Where an applicant is: "Dunedin, New Zealand". */
export function placeText(a, locale = "en-NZ") {
  return `${a.city}, ${countryName(a.country, locale)}`;
}

/** Who an applicant's group is: "A family of 6". */
export function groupText(a) {
  return `${GROUP[a.group] ?? "A group"} of ${a.size}`;
}

/** The note under an empty list: none at all, or none that fit the filters. */
export function emptyText(list, shown = list) {
  if (list.length === 0) return "No Applications yet.";
  return shown.length ? "" : "None fit these filters.";
}

// Reviewing (#332): filters, an Application in full, notes, and approving or declining.

/** Every status, in the order an Application goes through them. */
export const STATUSES = Object.keys(STATUS);

/** The Applications with `status` and in `country` ("" for any), in the list's order. */
export function filtered(list, { status = "", country = "" } = {}) {
  return list.filter((a) => (!status || a.status === status) && (!country || a.country === country));
}

/** The status filter's choices: any, then each status with how many have it. */
export function statusChoices(list) {
  return [{ value: "", text: `Any status (${list.length})` }, ...STATUSES.map((s) => ({ value: s, text: `${STATUS[s]} (${list.filter((a) => a.status === s).length})` }))];
}

/** The country filter's choices: any, then each country an Application is from, by name, with how many. */
export function countryChoices(list, locale = "en-NZ") {
  const counts = new Map();
  for (const a of list) counts.set(a.country, (counts.get(a.country) ?? 0) + 1);
  const each = [...counts].map(([code, n]) => ({ value: code, text: `${countryName(code, locale)} (${n})` })).sort((a, b) => a.text.localeCompare(b.text, locale));
  return [{ value: "", text: "Any country" }, ...each];
}

const RADIO_WORDS = Object.fromEntries(RADIOS.map((r) => [r.value, r.text]));
const WIFI_WORDS = Object.fromEntries(WIFI.map((w) => [w.value, w.text]));
const yes = (b) => (b ? "Yes" : "No");

/**
 * An Application in full, as label and answer, in the form's order. A joined one (#336)
 * keeps only its name, email, place, group and size: the rest is erased, so has no row.
 */
export function answerRows(a, locale = "en-NZ") {
  return [
    ["Name", a.name],
    ["Email", a.email],
    ["Where", placeText(a, locale)],
    ["Heard of us", a.heard],
    ["Group", groupText(a)],
    ["Ages", a.ages],
    ["Languages", a.languages],
    ["Radios", a.radios?.map((r) => RADIO_WORDS[r] ?? r).join("; ")],
    ["Wi-Fi at the older person's home", a.wifi === undefined ? undefined : (WIFI_WORDS[a.wifi] ?? a.wifi)],
    ["Hopes it solves", a.hopes],
    ["Will give feedback", a.feedback === undefined ? undefined : yes(a.feedback)],
    ["Will join a short call", a.call === undefined ? undefined : yes(a.call)],
  ].filter(([, answer]) => answer !== undefined);
}

/** What a Steward may do to an Application with `status`: approve, decline, both or neither. */
export function decisions(status) {
  return { new: ["approved", "declined"], approved: ["declined"], declined: ["approved"] }[status] ?? [];
}

/** A decision's button words. */
export function decisionText(status) {
  return status === "approved" ? "Approve" : "Decline";
}

/** What a Steward is told once it's done. */
export function decidedText(a) {
  return a.status === "approved" ? `Approved ${a.name}'s Application.` : `Declined ${a.name}'s Application. It's erased in 90 days unless it's approved first.`;
}

/** A note's problem, or null if it can be added. */
export function noteProblem(text) {
  const t = text.trim();
  if (!t) return "Write a note first.";
  if (t.length > 2000) return "That's too long: up to 2000 characters.";
  return null;
}

/** The Application a hash opens: #<its id>, or null. */
export function idFromHash(hash = "") {
  return /^#([0-9a-f]{32})$/.exec(hash)?.[1] ?? null;
}

/** An Application's id, short, as the Steward record shows it. */
export const shortId = (id) => id.slice(0, 8);

const ACTION_WORDS = {
  applied: "applied",
  noted: "noted",
  approved: "approved",
  declined: "declined",
  withdrawn: "withdrew",
  erased: "erased",
  invited: "sent an Invite",
  resent: "resent the Invite",
  revoked: "revoked the Invite",
  joined: "started their Account", // #336
};

/** An entry in the Steward record as words: who, what, and to which Application or Account (#342, #343). */
export function recordText(e, names = new Map()) {
  const who = e.by === "applicant" ? "The applicant" : e.by === "service" ? "The service" : e.by;
  // An Account's entry (#342, #343). A `joined` one (#336) names its Account too, but is about its Application.
  if (e.account !== undefined && e.action !== "joined") {
    const what = e.action === "set quota" ? `set the quota from ${e.from} to ${minutesText(e.minutes)}` : e.action;
    return `${who} ${what}: ${accountTitle(e)}`;
  }
  const which = names.get(e.application) ?? `Application ${shortId(e.application)}`;
  if (e.action === "noted") return `${who} added a note: ${which}`;
  return `${who} ${ACTION_WORDS[e.action] ?? e.action}: ${which}`;
}

// Inviting the applicant (#333): an Invite to start a new Account, as its Owner, from an
// approved Application; resending it (a new link) and revoking it while it's invited.

/** What a Steward may do about an Application's Invite: invite an approved one; resend or revoke one not used yet. */
export function inviteActions(a) {
  if (a.status === "approved") return ["invite"];
  if (a.status === "invited" && a.invite && a.invite.state !== "used") return ["resend", "revoke"];
  return [];
}

const INVITE_ACTION_WORDS = { invite: "Send an Invite", resend: "Resend", revoke: "Revoke…" };

/** An Invite control's button words. */
export function inviteActionText(action) {
  return INVITE_ACTION_WORDS[action];
}

/** Where an Application's Invite is, in a line. */
export function inviteStateText(inv, now = new Date()) {
  if (inv.state === "used") return `${inv.email} has used the Invite.`;
  if (inv.state === "expired") return `The Invite to ${inv.email} has expired. Resend it for a new link that lasts 7 days, or revoke it.`;
  return `Invited ${inv.email} to start an Account. ${expiresText(inv.expires, now)}.`;
}

/** Under an invited Application, as it can't be declined. */
export const INVITED_NOTE = "To decline it, revoke the Invite first.";

/** What a Steward is told once an Invite is sent (or `resent`): emailed, or the link to copy. */
export function invitedText(inv, resent = false) {
  if (!resent) return inviteMadeText(inv);
  return inv.emailed
    ? `Emailed a new link to ${inv.email}. The old one no longer works. You can copy it too:`
    : `Email isn't set up yet, so copy this new link and send it to ${inv.email} yourself. The old one no longer works:`;
}

/** The words of the revoke confirm. */
export function revokeInviteWarning(a) {
  return `Revoke ${a.name}'s Invite? Its link stops working, and the Application goes back to Approved.`;
}

/** What a Steward is told once it's revoked. */
export function revokedText(a) {
  return `Revoked ${a.name}'s Invite. The Application is approved again.`;
}

// The Accounts view (#343, spec #327 "Steward area"): each Account's usage counts only,
// never a name, an email, a Channel or a Transcript (ADR 0002); its daily quota of
// transcribed minutes (#342); and suspending and restoring it.

const minutesText = (n) => `${n} minute${n === 1 ? "" : "s"}`;
const turnsText = (n) => `${n} Turn${n === 1 ? "" : "s"}`;

/** An Account as the view names it: by its id, short, since it shows nothing else of it. */
export function accountTitle(a) {
  return `Account ${shortId(a.account)}`;
}

/** Seconds as whole minutes, or "under 1" for a few seconds. */
const minutesOf = (seconds) => (seconds > 0 && seconds < 30 ? "under 1" : String(Math.round(seconds / 60)));

/** An Account's counts, as label and value. Today's minutes are out of its quota. */
export function usageRows(a) {
  const today = a.today.turns === 0 ? "No Turns" : `${turnsText(a.today.turns)}, ${minutesOf(a.today.seconds)} of ${minutesText(a.quota.minutes)}`;
  const week = a.week.turns === 0 ? "No Turns" : `${turnsText(a.week.turns)}, ${minutesOf(a.week.seconds)} minute${minutesOf(a.week.seconds) === "1" ? "" : "s"}`;
  return [
    ["Radios", String(a.radios)],
    ["Channels", a.archived ? `${a.channels}, and ${a.archived} archived` : String(a.channels)],
    ["Persons", String(a.persons)],
    ["Today", today],
    ["Last 7 days", week],
  ];
}

/** Where an Account is: suspended (which wins), being deleted by its Owner (#345), its Transcripts paused for the day, or open. */
export function accountStatus(a) {
  if (a.suspended) return { key: "suspended", text: "Suspended" };
  if (a.deleting) return { key: "deleting", text: "Being deleted" };
  if (a.quota.paused) return { key: "paused", text: "Transcripts paused" };
  return { key: "open", text: "Open" };
}

/** A day as the Accounts view says it, such as "4 January 2027". `timeZone` is for the tests. */
const dayText = (iso, locale, timeZone) => new Date(iso).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric", timeZone });

/**
 * While its Owner is deleting an Account (#345): when it's erased, and, while a Steward has
 * it suspended too, that restoring it doesn't open it. Null otherwise. Dates only: never who.
 */
export function deletionText(a, locale = "en-NZ", timeZone = undefined) {
  if (!a.deleting) return null;
  const text = `Its Owner is deleting it: it's erased on ${dayText(a.deleting.erases, locale, timeZone)}, unless they cancel first.`;
  return a.suspended ? `${text} Restoring it leaves it closed until then.` : text;
}

/** An erased Account (#345), as the directory keeps it: its id and three dates. */
export function erasedText(e, locale = "en-NZ", timeZone = undefined) {
  const day = (iso) => dayText(iso, locale, timeZone);
  return `${accountTitle(e)}: began ${day(e.created)}, deleted ${day(e.deletionStarted)}, erased ${day(e.erased)}.`;
}

/** The most a quota may be: every minute of the day. */
export const MAX_QUOTA = 1440;

/** Why a typed quota won't do, or null if it will. */
export function quotaProblem(typed) {
  const t = String(typed).trim();
  return /^\d{1,4}$/.test(t) && Number(t) <= MAX_QUOTA ? null : `Give a whole number of minutes, 0 to ${MAX_QUOTA}.`;
}

/** A typed quota's minutes. */
export const quotaMinutes = (typed) => Number(String(typed).trim());

/** What a Steward may do to an Account: suspend an open one, restore a suspended one. */
export function accountActions(a) {
  return a.suspended ? ["restore"] : ["suspend"];
}

/** The words of the suspend confirm. */
export function suspendWarning(a) {
  return `Suspend ${accountTitle(a)}? Its Radios are disconnected and can't join its Channels, and its Persons can't use the Portal, until a Steward restores it.`;
}

/** What a Steward is told once it's suspended. */
export function suspendedText(a) {
  return `Suspended ${accountTitle(a)}.`;
}

/** What a Steward is told once it's restored. */
export function restoredText(a) {
  return `Restored ${accountTitle(a)}. Its Radios can join again.`;
}

/** What a Steward is told once its quota is set. */
export function quotaSetText(a) {
  return `${accountTitle(a)}'s quota is now ${minutesText(a.quota.minutes)} a day.`;
}
