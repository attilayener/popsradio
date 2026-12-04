// An Admin's changes to a paired Radio (#280): its Channels and their order, its name,
// and removing it. Pop's Radio's own API, not Overline, beside the Channels' in
// src/admin.ts, and under the same Access check:
//
//   PATCH  /portal/api/radios/<radio ref>   {"channels": [Channel ref, …]} sets its Channels, in order
//                                           (first = where it starts); {"name"} renames it
//   DELETE /portal/api/radios/<radio ref>   204: removed for good
//
// and the same under /admin/radios, local only, as /admin/channels is. The Portal names a
// Radio by its own reference, never by its key (RFC 0003, "The Admin's claim"). A Radio is
// answered as {"ref", "name", "model", "channels"}.
//
// 400 for a bad body, a name that isn't a Member name, or Channels that aren't the
// Account's, each once (an archived one only if the Radio is on it already); 404 for no
// such paired Radio; 409 for a name another Radio in the Account has. Each change writes
// one entry in the record of changes (#252), in the same call as the change, so a refused
// one writes none, and so does one that changes nothing.
//
// What the Radio learns: a new list or name changes its Channel list's answer, so it
// hears {"t":"channels"} (RFC 0004) and fetches it again, its new name being the Member
// name it joins with next. Removed, its key is answered 410 `removed` from then on (RFC
// 0003), and its connections are closed on every Channel, so it reconnects, meets the
// 410, and goes back to its pairing screen with a new key.

import type { ChannelEntry } from "./account.ts";
import { changed } from "./channel-list.ts";
import type { PairedRadio } from "./paired.ts";
import { account, validName } from "./params.ts";

/**
 * A Radio's record, as much of it as an Admin's changes need (RFC 0003, "The Admin's
 * claim"): what the Channel list reads (#207's PairedRadio), its state and its model.
 */
export interface RadioRecord extends PairedRadio {
  state: "waiting" | "paired" | "removed";
  model?: string;
}

/**
 * Where the Account keeps its Radios: pairing's (#206). Every call is synchronous, inside
 * the Account's Durable Object, so a change and its entry in the record are one step.
 */
export interface RadioStore {
  byRef(ref: string): RadioRecord | undefined;
  /** The Radio in the Account with this name, removed ones left out. */
  byName(name: string): RadioRecord | undefined;
  save(radio: RadioRecord): void;
  /** Every paired Radio in the Account. */
  paired(): RadioRecord[];
}

/** TEMPORARY(#206): no Radio can pair until pairing lands, so the Account has none. */
export const NO_RADIOS: RadioStore = { byRef: () => undefined, byName: () => undefined, save: () => {}, paired: () => [] };

/** What the Admin asks: one of a new name or new Channels. */
export type RadioEdit = { name: string } | { channels: string[] };

/** Why an Admin's change to a Radio was refused. */
export type RadioRefusal = "unknown" | "taken" | "bad channels";

/** A Radio as the Portal sees it: never its key. */
export interface RadioView {
  ref: string;
  name: string;
  model?: string;
  channels: string[];
}

export const view = (r: RadioRecord): RadioView => ({ ref: r.ref, name: r.name, ...(r.model !== undefined && { model: r.model }), channels: r.channels });

/** What the record of changes says about a change to a Radio, if it changed anything. */
export interface RadioNote {
  action: "renamed" | "channels changed";
  from?: string;
  order?: string[];
}

/**
 * Applies `edit` to the paired Radio `ref` in `store`, given the Account's Channels. The
 * Radio after it and what to record, with no note if nothing changed; or why not.
 */
export function editRadio(store: RadioStore, channels: ChannelEntry[], ref: string, edit: RadioEdit): { radio: RadioRecord; note: RadioNote | null } | RadioRefusal {
  const radio = store.byRef(ref);
  if (!radio || radio.state !== "paired") return "unknown";
  if ("name" in edit) {
    if (edit.name === radio.name) return { radio, note: null };
    const other = store.byName(edit.name);
    if (other && other.ref !== ref) return "taken";
    const after = { ...radio, name: edit.name };
    store.save(after);
    return { radio: after, note: { action: "renamed", from: radio.name } };
  }
  const byRef = new Map(channels.map((c) => [c.ref, c]));
  const ok =
    new Set(edit.channels).size === edit.channels.length &&
    edit.channels.every((c) => byRef.has(c) && (!byRef.get(c)!.archived || radio.channels.includes(c)));
  if (!ok) return "bad channels";
  if (edit.channels.join() === radio.channels.join()) return { radio, note: null };
  const after = { ...radio, channels: [...edit.channels] };
  store.save(after);
  return { radio: after, note: { action: "channels changed", order: after.channels.map((c) => byRef.get(c)!.name) } };
}

/** Marks the paired Radio `ref` removed: its key is refused for good (RFC 0003). The Radio as it was, or "unknown". */
export function removeRadio(store: RadioStore, ref: string): RadioRecord | "unknown" {
  const radio = store.byRef(ref);
  if (!radio || radio.state !== "paired") return "unknown";
  store.save({ ...radio, state: "removed" });
  return radio;
}

/** How a change reaches the Radio's connections. */
export interface RadioLinks {
  /**
   * Runs an Admin's change, then tells each Radio whose Channel list it altered: every
   * connection that Radio joined by reference hears {"t":"channels"}. #207's changed().
   */
  changed(change: () => Promise<Response>): Promise<Response>;
  /** Closes every connection the Radio `ref` has on these Channel objects. */
  close(ref: string, objects: string[]): Promise<void>;
  /** The references of the paired Radios on this Channel object now. */
  on(object: string): Promise<string[]>;
}

/** The links for the deployed service. */
export function radioLinks(env: Env): RadioLinks {
  return {
    changed: (change) => changed(env, change),
    async close(ref, objects) {
      await Promise.all(
        objects.map(async (object) => {
          try {
            await env.CHANNEL.get(env.CHANNEL.idFromName(object)).closeRadio(ref);
          } catch (e) {
            // The removal stands: the key is refused, so the Radio's next join meets the 410.
            console.error("removed Radio not closed", ref, object, e);
          }
        }),
      );
    },
    on: async (object) => env.CHANNEL.get(env.CHANNEL.idFromName(object)).radiosOn(),
  };
}

const json = (body: object | null, status = 200) =>
  new Response(body === null ? null : JSON.stringify(body), { status, headers: body === null ? {} : { "Content-Type": "application/json" } });

const REFUSED: Record<RadioRefusal, [number, string]> = {
  unknown: [404, "No such Radio"],
  taken: [409, "Another Radio in the Account has that name"],
  "bad channels": [400, "Give Channels of the Account, each once"],
};

const refused = (why: RadioRefusal) => json({ error: REFUSED[why][1] }, REFUSED[why][0]);

async function body(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = await request.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A Radio's reference, as RFC 0004 writes a reference. */
const REF_RE = /^\/([A-Za-z0-9_-]{1,64})$/;

/** The routes, given the path after .../radios, for the Admin `by`. */
export async function radioRoutes(request: Request, env: Env, path: string, by: string, links: RadioLinks = radioLinks(env)): Promise<Response> {
  const reg = account(env);
  if (path === "" && request.method === "GET") return json({ list: await reg.radios() });
  const ref = REF_RE.exec(path)?.[1];
  if (!ref) return json({ error: "No such admin route" }, 404);

  if (request.method === "PATCH") {
    const b = await body(request);
    if (!b || (b.name === undefined) === (b.channels === undefined)) return json({ error: "Give one of name or channels" }, 400);
    let edit: RadioEdit;
    if (b.name !== undefined) {
      if (typeof b.name !== "string" || !validName(b.name)) return json({ error: "Give a name: 1 to 32 characters, no control characters" }, 400);
      edit = { name: b.name };
    } else {
      if (!Array.isArray(b.channels) || !b.channels.every((c) => typeof c === "string")) return json({ error: "Give channels: a list of Channel refs" }, 400);
      edit = { channels: b.channels };
    }
    return links.changed(async () => {
      const done = await reg.editRadio(ref, edit, by);
      return typeof done === "string" ? refused(done) : json(done);
    });
  }
  if (request.method === "DELETE") {
    const gone = await reg.removeRadio(ref, by);
    if (typeof gone === "string") return refused(gone);
    await links.close(ref, gone.objects);
    return json(null, 204);
  }
  return json({ error: "PATCH or DELETE" }, 405);
}

/**
 * A Channel's Members, from the Channel's side: the routes after
 * .../channels/<channel ref>/members, given the Channel's ref.
 *
 *   GET                  {"list": [{"ref", "name", "model", "on"}, …]}: the paired Radios with
 *                        this Channel on their list, by name; `on` if on it now
 *   PUT    /<radio ref>  adds the Radio: this Channel goes last on its list. The Radio
 *   DELETE /<radio ref>  takes it off: gone from its list, the rest in order. The Radio
 *
 * The same change as PATCH .../radios/<ref> {"channels"}, and answered the same; a Radio
 * already on it, or not, changes nothing.
 */
export async function memberRoutes(request: Request, env: Env, channel: string, path: string, by: string, links: RadioLinks = radioLinks(env)): Promise<Response> {
  const reg = account(env);
  if (path === "") {
    if (request.method !== "GET") return json({ error: "GET only" }, 405);
    const found = await reg.members(channel);
    if (typeof found === "string") return json({ error: "No such Channel" }, 404);
    const on = new Set(await links.on(found.object).catch(() => [] as string[]));
    return json({ list: found.radios.map(({ ref, name, model }) => ({ ref, name, ...(model !== undefined && { model }), on: on.has(ref) })) });
  }
  const ref = REF_RE.exec(path)?.[1];
  if (!ref) return json({ error: "No such admin route" }, 404);
  if (request.method !== "PUT" && request.method !== "DELETE") return json({ error: "PUT or DELETE" }, 405);
  const member = request.method === "PUT";
  return links.changed(async () => {
    const done = await reg.setMember(channel, ref, member, by);
    if (done === "no channel") return json({ error: "No such Channel" }, 404);
    return typeof done === "string" ? refused(done) : json(done);
  });
}
