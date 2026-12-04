// The one Account's register of Channels (#203, spec #200, ADR 0001). Each Channel
// has an opaque reference, which never changes; a Channel name, unique within the
// Account, which an Admin can change; an order; and an archived flag.
//
// It is one Durable Object, `Account` from the name "account", with a SQLite table.
// Each row also names the Channel's Durable Object. For `family` and `test`, moved in
// on first use, that is the object they have always had (made from their name), so
// their kept Transcripts stay. A new Channel's object is made from its reference, so
// a rename never moves its data.
//
// It also keeps the record of Admins' changes (#252): one entry for each change an
// Admin makes, written in the same call as the change, so a refused change writes
// none. Deleting a Channel keeps its entries.

import { DurableObject } from "cloudflare:workers";
import { editRadio, NO_RADIOS, removeRadio, view, type RadioEdit, type RadioRefusal, type RadioStore, type RadioView } from "./radios.ts";

export interface ChannelEntry {
  ref: string;
  name: string;
  position: number;
  archived: boolean;
}

/** What a Channel name means in the Account: its Durable Object, or why there is none. */
export type Resolved = { object: string; ref: string } | "unknown" | "archived";

/**
 * What an Admin did to a Channel, or to a Radio (#280), as the record of changes says it.
 * `renamed` is either: an entry about a Radio says so with `radio`.
 */
export type Action = "created" | "renamed" | "reordered" | "archived" | "brought back" | "deleted" | "paired" | "channels changed" | "removed";

/**
 * One entry in the record of changes (#252). `ref` and `name` are the Channel's, its
 * name after the change; `from` is its name before a rename. A reorder is about every
 * Channel, so its `ref` and `name` are null and `order` gives their names in the new order.
 *
 * An entry about a Radio (#280) has `radio: true`, and its `ref` and `name` are the
 * Radio's; on `paired` and `channels changed`, `order` gives its Channels' names in its order.
 */
export interface ChangeEntry {
  at: string; // ISO time
  admin: string; // the Admin's email from Access, `service:<id>` for a service token, or `local`
  action: Action;
  ref: string | null;
  name: string | null;
  from?: string;
  order?: string[];
  radio?: true;
}

/** Why an Admin's change was refused, or the Channel it made or changed. */
export type Change = ChannelEntry | "taken" | "unknown" | "not archived" | "bad order" | "deleting";

// Today's Channels, moved in with the objects that hold their Transcripts. A name
// added here later is moved in when the register next starts, if it is still free.
// `puck-test` is the Channel the puck joins (firmware's CONFIG_PR_CHANNEL).
const MOVED_IN = ["family", "test", "puck-test"];
// The first version (#203) moved in these two and wrote one `moved-in` row for both.
const FIRST_MOVE = ["family", "test"];

// `archived` is 0 for a Channel in use, 1 once archived, and 2 while it is being
// deleted: from then it can't be brought back, so a delete can't half happen.
const IN_USE = 0;
const ARCHIVED = 1;
const DELETING = 2;

interface ChangeRow {
  at: number;
  admin: string;
  action: string;
  ref: string | null;
  name: string | null;
  from_name: string | null;
  order_names: string | null;
  radio: number;
  [key: string]: SqlStorageValue;
}

const changeEntry = (r: ChangeRow): ChangeEntry => ({
  at: new Date(r.at).toISOString(),
  admin: r.admin,
  action: r.action as Action,
  ref: r.ref,
  name: r.name,
  ...(r.from_name !== null && { from: r.from_name }),
  ...(r.order_names !== null && { order: JSON.parse(r.order_names) as string[] }),
  ...(r.radio === 1 && { radio: true as const }),
});

interface Row {
  ref: string;
  name: string;
  position: number;
  archived: number;
  object: string;
  [key: string]: SqlStorageValue;
}

const entry = (r: Row): ChannelEntry => ({ ref: r.ref, name: r.name, position: r.position, archived: r.archived !== IN_USE });

export class Account extends DurableObject<Env> {
  private sql: SqlStorage;
  /** The Account's Radios. TEMPORARY(#206): none until pairing lands; then pairing's own store. */
  radioStore: RadioStore = NO_RADIOS;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS channels (
      ref TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      position INTEGER NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      object TEXT NOT NULL UNIQUE)`);
    // One number for every archive change, so each Channel's object can tell the newest (#256).
    this.sql.exec("CREATE TABLE IF NOT EXISTS changes (n INTEGER NOT NULL)");
    // The record of Admins' changes, newest last (#252). Not `changes`, which #256 took for
    // its counter. Added after the register: CREATE TABLE IF NOT EXISTS adds it to an
    // Account that has been running without it.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      admin TEXT NOT NULL,
      action TEXT NOT NULL,
      ref TEXT,
      name TEXT,
      from_name TEXT,
      order_names TEXT)`);
    // 1 for an entry about a Radio (#280). Added to a record that was written without it.
    const auditColumns = this.sql.exec<{ name: string }>("PRAGMA table_info(audit)").toArray().map((c) => c.name);
    if (!auditColumns.includes("radio")) this.sql.exec("ALTER TABLE audit ADD COLUMN radio INTEGER NOT NULL DEFAULT 0");
    // Each name once only, so a deleted `family` stays deleted.
    this.sql.exec("CREATE TABLE IF NOT EXISTS moves (name TEXT PRIMARY KEY)");
    const moved = new Set(this.sql.exec<{ name: string }>("SELECT name FROM moves").toArray().map((r) => r.name));
    if (moved.has("moved-in")) FIRST_MOVE.forEach((name) => moved.add(name));
    for (const name of MOVED_IN.filter((n) => !moved.has(n))) {
      const taken = this.sql.exec("SELECT 1 FROM channels WHERE name = ? OR object = ?", name, name).toArray().length > 0;
      if (!taken) {
        const position = this.sql.exec<{ n: number }>("SELECT COALESCE(MAX(position) + 1, 0) AS n FROM channels").one().n;
        this.sql.exec("INSERT INTO channels (ref, name, position, object) VALUES (?, ?, ?, ?)", newRef(), name, position, name);
      }
      this.sql.exec("INSERT OR IGNORE INTO moves (name) VALUES (?)", name);
    }
  }

  /** A Channel name, resolved within the Account. */
  resolve(name: string): Resolved {
    const row = this.byName(name);
    if (!row) return "unknown";
    return row.archived ? "archived" : { object: row.object, ref: row.ref };
  }

  /** A Channel's reference, as a Radio joins by (RFC 0004): its object and name, or why there is none. */
  resolveRef(ref: string): { object: string; ref: string; name: string } | "unknown" | "archived" {
    const row = this.byRef(ref);
    if (!row) return "unknown";
    return row.archived ? "archived" : { object: row.object, ref: row.ref, name: row.name };
  }

  /** Every Channel, archived ones included, in order. */
  list(): ChannelEntry[] {
    return this.sql.exec<Row>("SELECT * FROM channels ORDER BY position").toArray().map(entry);
  }

  /** A new Channel, last in the order. Its name must be free, archived Channels' names included. */
  create(name: string, admin: string): Change {
    if (this.byName(name)) return "taken";
    const ref = newRef();
    const position = this.sql.exec<{ n: number }>("SELECT COALESCE(MAX(position) + 1, 0) AS n FROM channels").one().n;
    this.sql.exec("INSERT INTO channels (ref, name, position, object) VALUES (?, ?, ?, ?)", ref, name, position, ref);
    this.record(admin, "created", { ref, name });
    return entry(this.byRef(ref)!);
  }

  /** A new name: its reference, object and Transcripts stay. */
  rename(ref: string, name: string, admin: string): Change {
    const row = this.byRef(ref);
    if (!row) return "unknown";
    const other = this.byName(name);
    if (other && other.ref !== ref) return "taken";
    this.sql.exec("UPDATE channels SET name = ? WHERE ref = ?", name, ref);
    this.record(admin, "renamed", { ref, name, from: row.name });
    return entry(this.byRef(ref)!);
  }

  /**
   * Archives a Channel, or brings it back. Not one being deleted. Returns its object, and
   * this change's number, which rises with every change: the caller passes both on to
   * the object, which applies only the newest (#256).
   */
  setArchived(ref: string, archived: boolean, admin: string): { entry: ChannelEntry; object: string; change: number } | "unknown" | "deleting" {
    const row = this.byRef(ref);
    if (!row) return "unknown";
    if (row.archived === DELETING) return "deleting";
    this.sql.exec("UPDATE channels SET archived = ? WHERE ref = ?", archived ? ARCHIVED : IN_USE, ref);
    this.sql.exec("INSERT INTO changes (n) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM changes)");
    const change = this.sql.exec<{ n: number }>("UPDATE changes SET n = n + 1 RETURNING n").one().n;
    this.record(admin, archived ? "archived" : "brought back", { ref, name: row.name });
    return { entry: entry(this.byRef(ref)!), object: row.object, change };
  }

  /** The new order: every Channel's reference, each once. */
  reorder(refs: string[], admin: string): ChannelEntry[] | "bad order" {
    const all = this.list().map((c) => c.ref);
    if (refs.length !== all.length || new Set(refs).size !== refs.length || !refs.every((r) => all.includes(r))) return "bad order";
    refs.forEach((ref, position) => this.sql.exec("UPDATE channels SET position = ? WHERE ref = ?", position, ref));
    const list = this.list();
    this.record(admin, "reordered", { order: list.map((c) => c.name) });
    return list;
  }

  /**
   * Starts deleting an archived Channel: from now it can't be brought back. Returns its
   * object, so the caller can remove its Transcripts before remove(). A delete that
   * failed part way can start again.
   */
  startDelete(ref: string): { object: string } | "unknown" | "not archived" {
    const row = this.byRef(ref);
    if (!row) return "unknown";
    if (row.archived === IN_USE) return "not archived";
    this.sql.exec("UPDATE channels SET archived = ? WHERE ref = ?", DELETING, ref);
    return { object: row.object };
  }

  /** Forgets a Channel that startDelete() began on. True if it was still listed. */
  remove(ref: string, admin: string): boolean {
    const row = this.byRef(ref);
    if (!row || row.archived !== DELETING) return false;
    this.sql.exec("DELETE FROM channels WHERE ref = ?", ref);
    this.record(admin, "deleted", { ref, name: row.name });
    return true;
  }

  /** Every paired Radio in the Account (#280), by name. */
  radios(): RadioView[] {
    return this.radioStore.paired().sort((a, b) => a.name.localeCompare(b.name)).map(view);
  }

  /** A Channel's Members (#280): the paired Radios with it on their list, by name, and its object. */
  members(channel: string): { object: string; radios: RadioView[] } | "unknown" {
    const row = this.byRef(channel);
    if (!row) return "unknown";
    return { object: row.object, radios: this.radios().filter((r) => r.channels.includes(channel)) };
  }

  /**
   * Adds the Radio `ref` to a Channel, last on its list, or takes it off (#280): the same
   * change as editRadio() with its Channels.
   */
  setMember(channel: string, ref: string, member: boolean, admin: string): RadioView | RadioRefusal | "no channel" {
    if (!this.byRef(channel)) return "no channel";
    const radio = this.radioStore.byRef(ref);
    if (!radio || radio.state !== "paired") return "unknown";
    const rest = radio.channels.filter((c) => c !== channel);
    const channels = member ? (radio.channels.includes(channel) ? radio.channels : [...rest, channel]) : rest;
    return this.editRadio(ref, { channels }, admin);
  }

  /** An Admin's change to a paired Radio's name or Channels (#280), recorded if it changed anything. */
  editRadio(ref: string, edit: RadioEdit, admin: string): RadioView | RadioRefusal {
    const done = editRadio(this.radioStore, this.list(), ref, edit);
    if (typeof done === "string") return done;
    if (done.note) this.record(admin, done.note.action, { ref, name: done.radio.name, from: done.note.from, order: done.note.order, radio: true });
    return view(done.radio);
  }

  /**
   * Removes a paired Radio for good (#280, RFC 0003). Returns the objects of the Channels in
   * use, so the caller can close the Radio's connections on any of them.
   */
  removeRadio(ref: string, admin: string): { objects: string[] } | "unknown" {
    const gone = removeRadio(this.radioStore, ref);
    if (typeof gone === "string") return gone;
    this.record(admin, "removed", { ref, name: gone.name, radio: true });
    return { objects: this.sql.exec<{ object: string }>("SELECT object FROM channels WHERE archived = ?", IN_USE).toArray().map((r) => r.object) };
  }

  /** The newest `limit` entries in the record of changes, newest first. */
  changes(limit: number): ChangeEntry[] {
    return this.sql.exec<ChangeRow>("SELECT * FROM audit ORDER BY id DESC LIMIT ?", limit).toArray().map(changeEntry);
  }

  /** Writes one entry in the record of changes, and a line in the Worker's logs. */
  private record(admin: string, action: Action, c: { ref?: string; name?: string; from?: string; order?: string[]; radio?: boolean }): void {
    this.sql.exec(
      "INSERT INTO audit (at, admin, action, ref, name, from_name, order_names, radio) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      Date.now(),
      admin,
      action,
      c.ref ?? null,
      c.name ?? null,
      c.from ?? null,
      c.order ? JSON.stringify(c.order) : null,
      c.radio ? 1 : 0,
    );
    const subject = `${c.radio ? "Radio " : ""}${c.ref} ${c.from !== undefined ? `${c.from} -> ` : ""}${c.name}`;
    const what = c.order ? (c.ref ? `${subject}: ${c.order.join(", ")}` : c.order.join(", ")) : subject;
    console.log(`portal change: ${admin} ${action} ${what}`);
  }

  private byName(name: string): Row | undefined {
    return this.sql.exec<Row>("SELECT * FROM channels WHERE name = ?", name).toArray()[0];
  }

  private byRef(ref: string): Row | undefined {
    return this.sql.exec<Row>("SELECT * FROM channels WHERE ref = ?", ref).toArray()[0];
  }
}

/** An opaque reference: 128 random bits as 32 hex digits. */
function newRef(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
