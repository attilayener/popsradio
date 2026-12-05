// The Portal's Beta area (#331, spec #327 "Steward area"): Stewards see the Applications
// to the beta. The page (portal/beta-page.js) draws it; the tests (portal/beta.test.mjs)
// check it without a browser. The API (service/src/beta.ts) is at /portal/api/beta, at
// this origin, behind the same Access sign-in as the rest of the Portal. Anyone but a
// Steward gets 404 there, as if it weren't.
import { countryName } from "../beta/form.js?v=331-apply";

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

/** The note under an empty list. */
export function emptyText(list) {
  return list.length ? "" : "No Applications yet.";
}

/** An Application's id, short, as the Steward record shows it. */
export const shortId = (id) => id.slice(0, 8);

const ACTION_WORDS = { applied: "applied" };

/** An entry in the Steward record as words: who, what, and to which Application. */
export function recordText(e, names = new Map()) {
  const who = e.by === "applicant" ? "The applicant" : e.by === "service" ? "The service" : e.by;
  const which = names.get(e.application) ?? `Application ${shortId(e.application)}`;
  return `${who} ${ACTION_WORDS[e.action] ?? e.action}: ${which}`;
}
