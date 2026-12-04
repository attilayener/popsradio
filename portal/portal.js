// The Portal page's logic (#205): an Admin manages the Account's Channels through the
// admin API (service/src/admin.ts). The page (portal/page.js) draws it; the tests
// (portal/portal.test.mjs) check it without a browser.
//
// The API is at the same origin, behind the same Cloudflare Access sign-in as the page,
// so there's no token and no CORS. Every answer is JSON; an error is {"error": "..."}.

const API = "/portal/api/channels";
const CHANGES = "/portal/api/changes"; // the record of Admins' changes (#252)
const RADIOS = "/portal/api/radios"; // the Account's paired Radios (#280)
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
  async function call(method, path = "", body, base = API) {
    let res;
    try {
      res = await fetchImpl(base + path, {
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
    changes: async (limit) => (await call("GET", `?limit=${limit}`, undefined, CHANGES)).list,
    // Paired Radios (#280), and a Channel's Members: the Radios with it on their list.
    radios: async () => (await call("GET", "", undefined, RADIOS)).list,
    renameRadio: (ref, name) => call("PATCH", `/${ref}`, { name }, RADIOS),
    setRadioChannels: (ref, channels) => call("PATCH", `/${ref}`, { channels }, RADIOS),
    removeRadio: (ref) => call("DELETE", `/${ref}`, undefined, RADIOS),
    members: async (channel) => (await call("GET", `/${channel}/members`)).list,
    addMember: (channel, radio) => call("PUT", `/${channel}/members/${radio}`),
    takeOff: (channel, radio) => call("DELETE", `/${channel}/members/${radio}`),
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

/** A list of Channel names, as parts: a, b, c. */
const nameList = (names) => names.flatMap((n, i) => (i ? [", ", { name: n }] : [{ name: n }]));

/**
 * What the Admin did, as words, Channel names ({name}) and Radio names ({radio}), so the
 * page can set the names apart.
 */
export function changeParts(e) {
  if (e.radio) return radioChangeParts(e);
  const name = { name: e.name };
  switch (e.action) {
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

/** A change to a Radio (#280): `radio` is set, and `order` is its Channels' names in its order. */
function radioChangeParts(e) {
  const radio = { radio: e.name };
  const on = e.order?.length ? [" on ", ...nameList(e.order)] : [];
  switch (e.action) {
    case "paired":
      return ["paired Radio ", radio, ...on];
    case "channels changed":
      return on.length ? ["put Radio ", radio, ...on] : ["took Radio ", radio, " off every Channel"];
    case "renamed":
      return ["renamed Radio ", { radio: e.from }, " to ", radio];
    default: // removed, and anything newer
      return [`${e.action} Radio `, radio];
  }
}

/** The change as plain words. */
export function changeText(e) {
  return changeParts(e).map((p) => (typeof p === "string" ? p : p.name ?? p.radio)).join("");
}

/** Who made the change: an Admin's email, a script with an Access service token, or a local test. */
export function adminText(admin = "") {
  if (admin === "local") return "a local test";
  if (admin.startsWith("service:")) return `a script (${admin.slice("service:".length)})`;
  return admin;
}

// Paired Radios (#280). GET /portal/api/radios gives each as {ref, name, model?, channels},
// `channels` being its Channels' refs in the order it uses them: its wheel, the first
// where it starts (RFC 0004). A Channel's Members are the Radios with it on their wheel,
// each {ref, name, model?, on}, `on` if it's on the Channel now.

/** Why a Radio's name won't do, or null if it will: a Member name. The service has the same rule. */
export function radioNameProblem(name) {
  const length = [...name].length;
  if (length === 0) return "Type a name for the Radio.";
  if (length > 32) return `That's ${length} characters. A Radio's name is up to 32.`;
  if (/[\u0000-\u001f\u007f]/.test(name)) return "A Radio's name can't have a tab or other control character.";
  return null;
}

/** A Radio's wheel: its Channels in its order, by name, archived ones marked. A Channel the page doesn't know is left out. */
export function wheel(radio, channels) {
  const byRef = new Map(channels.map((c) => [c.ref, c]));
  return radio.channels.filter((r) => byRef.has(r)).map((r) => ({ ref: r, name: byRef.get(r).name, archived: byRef.get(r).archived }));
}

/** The wheel in words. Archived Channels are off every Radio until brought back, so they come last. */
export function wheelText(radio, channels) {
  const all = wheel(radio, channels);
  const live = all.filter((c) => !c.archived).map((c) => c.name);
  const archived = all.filter((c) => c.archived).map((c) => c.name);
  if (all.length === 0) return "On no Channels, so it shows its pairing screen.";
  const also = archived.length ? ` Also on ${archived.join(", ")}, which ${archived.length > 1 ? "are" : "is"} archived.` : "";
  if (live.length === 0) return `On no Channels in use, so it shows its pairing screen.${also}`;
  if (live.length === 1) return `${also ? "Starts on" : "Only on"} ${live[0]}.${also}`;
  return `Starts on ${live[0]}, then ${live.slice(1).join(", ")}.${also}`;
}

/** The wheel with a Channel ticked (last, if it wasn't on) or unticked (the rest in order). */
export function wheelToggled(refs, ref, on) {
  const rest = refs.filter((r) => r !== ref);
  return on && !refs.includes(ref) ? [...refs, ref] : on ? refs : rest;
}

/** The wheel with one Channel swapped with its neighbour, up (-1) or down (+1); null if it can't move. */
export function wheelMoved(refs, ref, step) {
  const from = refs.indexOf(ref);
  const to = from + step;
  if (from < 0 || to < 0 || to >= refs.length) return null;
  const out = [...refs];
  [out[from], out[to]] = [out[to], out[from]];
  return out;
}

/** The Radios a Channel can add: those without it on their wheel, by name. */
export function notMembers(radios, channel) {
  return radios.filter((r) => !r.channels.includes(channel)).sort((a, b) => a.name.localeCompare(b.name));
}

/** A Channel's Members in words: how many, and how many are on it now. */
export function membersText(members) {
  const n = members.length;
  if (n === 0) return "No Radios are Members yet.";
  const on = members.filter((m) => m.on).length;
  const now = on === 0 ? "none" : on === n ? (n === 2 ? "both" : n === 1 ? "1" : "all") : String(on);
  return `${n} Member${n === 1 ? "" : "s"}, ${now} on now.`;
}

/** The words of the remove confirm: what happens to the Radio. */
export function removeRadioWarning(name) {
  return `Remove ${name}? It comes off every Channel and goes back to its pairing screen. To use it again, add it with its new Pairing code.`;
}

// The menu (#253): the page's parts, one shown at a time, the chosen one kept in
// the URL's hash so a reload or a link opens it.

/** The menu's tabs, in order; each is also its hash (#channels, #radios, #archived, #changes). */
export const TABS = ["channels", "radios", "archived", "changes"];

/** The tab a URL's hash names, or Channels when it names none. */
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

/** The Archived tab's words: with a count when there are any. */
export function archivedLabel(count) {
  return count > 0 ? `Archived (${count})` : "Archived";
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
