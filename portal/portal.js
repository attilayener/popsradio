// The Portal page's logic (#205): an Admin manages the Account's Channels through the
// admin API (service/src/admin.ts). The page (portal/page.js) draws it; the tests
// (portal/portal.test.mjs) check it without a browser.
//
// The API is at the same origin, behind the same Cloudflare Access sign-in as the page,
// so there's no token and no CORS. Every answer is JSON; an error is {"error": "..."}.

const API = "/portal/api/channels";
const NAME_RE = /^[a-z0-9-]{1,32}$/;

/** What the Admin is told when Access's sign-in has run out. */
export const SIGNED_OUT = "Your sign-in has run out. Reload the page to sign in again.";

/** An answer the Admin should see: the service's words, and its status. */
export class PortalError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** The admin API's calls. Each gives the answer's JSON, or throws a PortalError. */
export function portalApi(fetchImpl = globalThis.fetch.bind(globalThis)) {
  async function call(method, path = "", body) {
    let res;
    try {
      res = await fetchImpl(API + path, {
        method,
        credentials: "same-origin",
        headers: body === undefined ? {} : { "Content-Type": "application/json" },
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
    if (!res.ok) throw new PortalError(data?.error ?? `The Portal answered ${res.status}`, res.status);
    return data;
  }
  return {
    list: async () => (await call("GET")).list,
    create: (name) => call("POST", "", { name }),
    rename: (ref, name) => call("PATCH", `/${ref}`, { name }),
    archive: (ref, archived) => call("PATCH", `/${ref}`, { archived }),
    reorder: async (refs) => (await call("PUT", "/order", { refs })).list,
    remove: (ref) => call("DELETE", `/${ref}`),
  };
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
