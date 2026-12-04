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

  /**
   * Archives a Channel, or brings it back. Not one being deleted. Returns its object, and
   * this change's number, which rises with every change: the caller passes both on to
   * the object, which applies only the newest (#256).
   */
  setArchived(ref: string, archived: boolean): { entry: ChannelEntry; object: string; change: number } | "unknown" | "deleting" {
    const row = this.byRef(ref);
    if (!row) return "unknown";
    if (row.archived === DELETING) return "deleting";
    this.sql.exec("UPDATE channels SET archived = ? WHERE ref = ?", archived ? ARCHIVED : IN_USE, ref);
    this.sql.exec("INSERT INTO changes (n) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM changes)");
    const change = this.sql.exec<{ n: number }>("UPDATE changes SET n = n + 1 RETURNING n").one().n;
    return { entry: entry(this.byRef(ref)!), object: row.object, change };
  }

  /** The new order: every Channel's reference, each once. */
  reorder(refs: string[]): ChannelEntry[] | "bad order" {
    const all = this.list().map((c) => c.ref);
    if (refs.length !== all.length || new Set(refs).size !== refs.length || !refs.every((r) => all.includes(r))) return "bad order";
    refs.forEach((ref, position) => this.sql.exec("UPDATE channels SET position = ? WHERE ref = ?", position, ref));
    return this.list();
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
  remove(ref: string): boolean {
    return this.sql.exec("DELETE FROM channels WHERE ref = ? AND archived = ?", ref, DELETING).rowsWritten > 0;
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
