// The one Account's register of Channels (#203, spec #200, ADR 0001). Each Channel
// has an opaque reference, which never changes; a Channel name, unique within the
// Account, which an Admin can change; an order; and an archived flag.
//
// It is one Durable Object, `Account` from the name "account", with a SQLite table.
// Each row also names the Channel's Durable Object. For `family` and `test`, moved in
// on first use, that is the object they have always had (made from their name), so
// their kept Transcripts stay. A new Channel's object is made from its reference, so
// a rename never moves its data.

import { DurableObject } from "cloudflare:workers";

export interface ChannelEntry {
  ref: string;
  name: string;
  position: number;
  archived: boolean;
}

/** What a Channel name means in the Account: its Durable Object, or why there is none. */
export type Resolved = { object: string; ref: string } | "unknown" | "archived";

/** Why an Admin's change was refused, or the Channel it made or changed. */
export type Change = ChannelEntry | "taken" | "unknown" | "not archived" | "bad order";

// Today's Channels, moved in with the objects that hold their Transcripts.
const MOVED_IN = ["family", "test"];

interface Row {
  ref: string;
  name: string;
  position: number;
  archived: number;
  object: string;
  [key: string]: SqlStorageValue;
}

const entry = (r: Row): ChannelEntry => ({ ref: r.ref, name: r.name, position: r.position, archived: r.archived === 1 });

export class Account extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS channels (
      ref TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      position INTEGER NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      object TEXT NOT NULL UNIQUE)`);
    // Once only, so a deleted `family` stays deleted.
    this.sql.exec("CREATE TABLE IF NOT EXISTS moves (name TEXT PRIMARY KEY)");
    if (this.sql.exec("SELECT 1 FROM moves WHERE name = 'moved-in'").toArray().length === 0) {
      MOVED_IN.forEach((name, position) =>
        this.sql.exec("INSERT INTO channels (ref, name, position, object) VALUES (?, ?, ?, ?)", newRef(), name, position, name),
      );
      this.sql.exec("INSERT INTO moves (name) VALUES ('moved-in')");
    }
  }

  /** A Channel name, resolved within the Account. */
  resolve(name: string): Resolved {
    const row = this.byName(name);
    if (!row) return "unknown";
    return row.archived ? "archived" : { object: row.object, ref: row.ref };
  }

  /** Every Channel, archived ones included, in order. */
  list(): ChannelEntry[] {
    return this.sql.exec<Row>("SELECT * FROM channels ORDER BY position").toArray().map(entry);
  }

  /** A new Channel, last in the order. Its name must be free, archived Channels' names included. */
  create(name: string): Change {
    if (this.byName(name)) return "taken";
    const ref = newRef();
    const position = this.sql.exec<{ n: number }>("SELECT COALESCE(MAX(position) + 1, 0) AS n FROM channels").one().n;
    this.sql.exec("INSERT INTO channels (ref, name, position, object) VALUES (?, ?, ?, ?)", ref, name, position, ref);
    return entry(this.byRef(ref)!);
  }

  /** A new name: its reference, object and Transcripts stay. */
  rename(ref: string, name: string): Change {
    const row = this.byRef(ref);
    if (!row) return "unknown";
    const other = this.byName(name);
    if (other && other.ref !== ref) return "taken";
    this.sql.exec("UPDATE channels SET name = ? WHERE ref = ?", name, ref);
    return entry(this.byRef(ref)!);
  }

  /** Archives a Channel, or brings it back. Returns the object, so its Members can be closed. */
  setArchived(ref: string, archived: boolean): { entry: ChannelEntry; object: string } | "unknown" {
    const row = this.byRef(ref);
    if (!row) return "unknown";
    this.sql.exec("UPDATE channels SET archived = ? WHERE ref = ?", archived ? 1 : 0, ref);
    return { entry: entry(this.byRef(ref)!), object: row.object };
  }

  /** The new order: every Channel's reference, each once. */
  reorder(refs: string[]): ChannelEntry[] | "bad order" {
    const all = this.list().map((c) => c.ref);
    if (refs.length !== all.length || new Set(refs).size !== refs.length || !refs.every((r) => all.includes(r))) return "bad order";
    refs.forEach((ref, position) => this.sql.exec("UPDATE channels SET position = ? WHERE ref = ?", position, ref));
    return this.list();
  }

  /** An archived Channel's object, so the caller can remove its Transcripts before remove(). */
  deletable(ref: string): { object: string } | "unknown" | "not archived" {
    const row = this.byRef(ref);
    if (!row) return "unknown";
    return row.archived ? { object: row.object } : "not archived";
  }

  /** Forgets an archived Channel. */
  remove(ref: string): void {
    this.sql.exec("DELETE FROM channels WHERE ref = ? AND archived = 1", ref);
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
