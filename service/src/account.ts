// An Account's register of Channels (#203, spec #200, ADR 0001). Each Channel has an
// opaque reference, which never changes; a Channel name, unique within the Account,
// which an Admin can change; an order; and an archived flag.
//
// Each Account has its own register (#334, ADR 0002): one Durable Object, keyed by the
// Account's id, with SQLite tables. The directory (src/directory.ts) says which Account
// a request is for; nothing here is shared between Accounts. The first Account's
// register is the object today's one Account has always had, `Account` from the name
// "account", so its Channels and record of changes stay where they are.
//
// Each Channel row also names the Channel's Durable Object. For today's `family`, `test`
// and `puck-test`, moved into the first Account only, that is the object they have
// always had (made from their name), so their kept Transcripts stay. A new Channel's
// object is made from its reference, so a rename never moves its data, and no two
// Accounts' Channels share one. A Channel moved to another region (#415) gets a new
// object there, named afresh, and keeps its reference.
//
// It also keeps the record of Admins' changes (#252): one entry for each change an
// Admin makes, written in the same call as the change, so a refused change writes
// none. Deleting a Channel keeps its entries.
//
// It also holds the Account's region (spec #327, "Regions") and its Persons with their
// roles; the directory only indexes them (#334). The roles here are the truth: every
// Portal route checks the caller's role here, not in the directory (#337). An Account
// always has an Owner: the last one can't stop being one or leave.
//
// A Person with no role has their Channels (#338): the ones an Owner or Admin gave them
// when adding them, by email or by Invite. Owners and Admins have every Channel. The
// Invites themselves are in the directory, which a link reaches with no Account in hand;
// the register writes their entries in the record of changes.
//
// It also keeps the Account's daily quota of transcribed minutes and today's use (#342,
// RFC 0007; see src/quota.ts): the quota in `settings` once a Steward sets one, and the
// ms of audio transcribed on each UTC day in `usage`, with how many Turns: the last 7 days'
// only, for the Steward's Accounts view (#343), which shows today's and the week's.
//
// And whether a Steward has suspended the Account (#343, ADR 0002), in `settings`. While
// it is, the Account is closed: every Channel resolves as "closed", so its Radios' joins and
// Transcripts meet 423 `Account closed` (#447, src/closed.ts), and it wakes no Radio; the
// Portal refuses its Persons (src/admin.ts).
//
// And whether an Owner is deleting the Account (#345, spec #327 "Deleting an Account"), in
// `settings`: when it started, and who started it. For its 30 days it is closed just as a
// suspended Account is, and apart from that: a Steward restoring it doesn't cancel the
// deletion, and an Owner cancelling it doesn't restore a suspension. Once they're up the
// directory erases it (src/directory.ts): every Channel's object, then everything here.
//
// And each Channel's move to another region while it is under way (#415, spec #327
// "Regions"), in `channel_moves`: the object it is leaving, the new one it is going to,
// and the region. A move copies, then switches the Channel's row to the new object, then
// forgets the old one, in that order, as a delete keeps to its order; so one that stops
// part way is started again from its row, to the same new object, and loses nothing.

import { DurableObject } from "cloudflare:workers";
import { DELETE_MS } from "./clock.ts";
import { EMAILS_A_DAY } from "./outbox.ts";
import { DAY_MS, dayOf, DEFAULT_MINUTES, nextMidnight, type Quota } from "./quota.ts";
import { Radios, type KeptPush, type PushToken, type CodeEntry, type MemberEntry, type PairAnswer, type PairedRadio, type RadioAction, type RadioEdit, type RadioEntry, type RadioStore, type Refused, type Waiting } from "./radios.ts";

export interface ChannelEntry {
  ref: string;
  name: string;
  position: number;
  archived: boolean;
  /** Where its Channel object was made (#414): one of src/region.ts's hints; null only in a register with no region yet. */
  region: string | null;
}

/** What a Channel name means in the Account: its Durable Object, or why there is none; "closed" while the Account is (#447). */
export type Resolved = { object: string; ref: string } | "unknown" | "archived" | "closed";

/**
 * What was done, as the record of changes says it: an Admin's change to a Channel; (by
 * `system`) the move and an Owner added from the config; an Owner's change to a Person's
 * role, and a Person leaving the Account (#337); an Admin adding or removing a Radio (#206),
 * and renaming one or changing its Channels (#280); an Owner or Admin adding a Person, and an
 * Invite made, sent, revoked or used (#338); an Owner or Admin removing a Person, and a
 * Person signing one of their Radios out (#339); an Owner or Admin linking a Radio to a
 * Person or unlinking it, and setting a Person's Channels (#340); a Person signing in on a
 * Radio (#320).
 */
export type Action =
  | "created"
  | "renamed"
  | "reordered"
  | "archived"
  | "brought back"
  | "deleted"
  | "moved in"
  | "added"
  | "role changed"
  | "left"
  | "removed"
  | "changed Person Channels"
  | "quota changed"
  | "created Account"
  | "region changed"
  | "suspended"
  | "restored"
  | "deletion started"
  | "deletion cancelled"
  | RadioAction
  | InviteAction;

/** What happened to an Invite (#338), as the record of changes says it. */
export type InviteAction = "invite made" | "invite sent" | "invite revoked" | "invite used";

/** A Person's role in the Account (CONTEXT.md): an Owner, an Admin, or none. */
export type Role = "owner" | "admin" | "none";

/**
 * One of the Account's Persons: their email, or `service:<client id>` for an Access
 * service token; their role; and, for a Person with no role, their Channels' refs (#338).
 */
export interface PersonEntry {
  who: string;
  role: Role;
  channels: string[];
}

/**
 * One entry in the record of changes (#252). `ref` and `name` are the Channel's, its
 * name after the change; `from` is its name before a rename. A reorder is about every
 * Channel, so its `ref` and `name` are null and `order` gives their names in the new order.
 * The Account's move into its own register (#334) is one `moved in` entry by `system`,
 * with `ref` and `name` null. `created` names the Channel's region in `region` (#414),
 * when the Account has one. A Person added later from the service's config is one
 * `added` entry by `system`, whose `name` is who was added.
 *
 * A change to a Person (#337) has `ref` null and `name` the Person: `role changed` has
 * their role before in `from` and after in `role`; `left` is by the Person who left.
 *
 * A change to a Radio (#206, #280) has `ref` and `name` the Radio's, its name after the
 * change: `renamed Radio` has its name before in `from`, and `changed Radio Channels` has
 * `order`, the names of the Channels in use it is now on, in order (empty for none).
 * `added` by a Person (#338) has the role they were given in `role`. An Invite's entry
 * has `name` the email it is for and `role` the role it gives; `invite used` is by the
 * Person who accepted it.
 *
 * `removed` (#339) has `name` the Person an Owner or Admin removed and `role` the role
 * they had. A Radio linked to a Person names them in `person`: `removed Radio` when it
 * went with its Person (removed, or left), and `signed out Radio`, by the Person.
 * `signed in Radio` (#320), by the Person, names them in `person` too: a Radio they signed
 * in on, which follows their Channels.
 *
 * `linked Radio` (#340) names the Person in `person`, and has `order` the names of the
 * Channels the Person was given with it (empty for none); `unlinked Radio` names the
 * Person it followed. `changed Person Channels` has `ref` null, `name` the Person, and
 * `order` the names of their Channels now, in the Account's order.
 *
 * `quota changed` (#342), by the Steward who set it, has `ref` and `name` null, the daily
 * quota before in `from` (its minutes, as text, as `from` always is) and after in `minutes`.
 *
 * `created Account` (#336) is an Account's first entry, by the Person who started it from
 * their Invite, its first Owner: `ref` null, `name` the Account's name, and `region` its region.
 *
 * `region changed` (#344), by the Owner who changed it, has `ref` and `name` null, the
 * region before in `from` and after in `region`. It applies to new Channels only. A
 * Channel moved to another region (#415), by the Owner or Admin who moved it, has the same
 * entry with the Channel's `ref` and `name`.
 *
 * `suspended` and `restored` (#343), by the Steward who did it, have `ref` and `name` null.
 *
 * `deletion started` and `deletion cancelled` (#345), by the Owner who did it, have `ref` and
 * `name` null. Erasing the Account erases the record too: the directory keeps the trace.
 */
export interface ChangeEntry {
  at: string; // ISO time
  admin: string; // the Admin's email from Access, `service:<id>` for a service token, `local`, or `system`
  action: Action;
  ref: string | null;
  name: string | null;
  from?: string;
  order?: string[];
  role?: Role;
  person?: string;
  minutes?: number;
  region?: string;
}

/**
 * A Channel's move to another region (#415), under way: the object it is leaving (`from`),
 * the one made for it in `region` (`to`), and whether the Channel's row has switched to it.
 */
export interface Move {
  from: string;
  to: string;
  region: string;
  switched: boolean;
}

/**
 * Why a move can't start (#415): no such Channel; archived, or being deleted; in that
 * region already; or another move of it, to the region named, isn't finished.
 */
export type MoveRefusal = "unknown" | "archived" | "deleting" | "same" | { moving: string };

/** Why an Admin's change was refused, or the Channel it made or changed. */
export type Change = ChannelEntry | "taken" | "unknown" | "not archived" | "bad order" | "deleting";

/** Why a change to a Person was refused (#337): not in the Account, or the Account's last Owner. */
export type PersonRefusal = "no person" | "last owner";

/**
 * Linking a Radio to a Person was refused (#340) because it would give them Channels
 * they don't have: these, for an Admin to confirm.
 */
export interface LinkExtra {
  extra: { ref: string; name: string }[];
}

/** A Person's own view of the Account (#339, "My Channels"): their role, their Channels in use, and their Radios. */
export interface Mine {
  who: string;
  role: Role;
  channels: { ref: string; name: string }[];
  radios: RadioEntry[];
}

/** Why adding a Person was refused (#338): they're in the Account already, or a Channel given isn't in it. */
export type AddRefusal = "in already" | "bad channels";

// Today's Channels, moved into the first Account only, with the objects that hold their
// Transcripts (moveIn). `puck-test` is the Channel the puck joins (firmware's
// CONFIG_PR_CHANNEL). Closed since #334: a Channel now is made by an Admin.
const MOVED_IN = ["family", "test", "puck-test"];
// The first version (#203) moved in these two and wrote one `moved-in` row for both.
const FIRST_MOVE = ["family", "test"];

// `archived` is 0 for a Channel in use, 1 once archived, and 2 while it is being
// deleted: from then it can't be brought back, so a delete can't half happen.
const IN_USE = 0;
const ARCHIVED = 1;
const DELETING = 2;

// The `moves` row that says the Account has moved into its own register (#334). A
// Channel name can't hold a colon, so no Channel's row can be taken for it.
const ACCOUNT_MOVED = "account:moved-in";
// Who the record of changes names for what the service does by itself.
const SYSTEM = "system";

interface ChangeRow {
  at: number;
  admin: string;
  action: string;
  ref: string | null;
  name: string | null;
  from_name: string | null;
  order_names: string | null;
  role: string | null;
  person: string | null;
  minutes: number | null;
  region: string | null;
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
  ...(r.role !== null && { role: r.role as Role }),
  ...(r.person !== null && { person: r.person }),
  ...(r.minutes !== null && { minutes: r.minutes }),
  ...(r.region !== null && { region: r.region }),
});

interface Row {
  ref: string;
  name: string;
  position: number;
  archived: number;
  object: string;
  region: string | null;
  [key: string]: SqlStorageValue;
}

/** RFC 0005's limits: 10 Push token registrations a minute from a key, and 20 pushes a minute to a Radio. */
const REGISTER_LIMIT = 10;
const PUSH_LIMIT = 20;
const MINUTE = 60_000;

/**
 * Counts one more for `who` in `times` (the last minute's, by who) if it is under `limit`,
 * and returns null; otherwise the seconds until it would be, and counts nothing.
 */
function overLimit(times: Map<string, number[]>, who: string, limit: number, now: number): number | null {
  const recent = (times.get(who) ?? []).filter((t) => now - t < MINUTE);
  if (recent.length >= limit) {
    times.set(who, recent);
    return Math.max(1, Math.ceil((recent[0] + MINUTE - now) / 1000));
  }
  recent.push(now);
  times.set(who, recent);
  return null;
}

const entry = (r: Row): ChannelEntry => ({ ref: r.ref, name: r.name, position: r.position, archived: r.archived !== IN_USE, region: r.region });

export class Account extends DurableObject<Env> {
  private sql: SqlStorage;
  private radios: Radios;
  /** When each key last had its Channel list (#207). */
  private lastList = new Map<string, number>();
  /** When each key registered a Push token, in the last minute (#312). */
  private registrations = new Map<string, number[]>();
  /** When each Radio was pushed to, in the last minute (#312). */
  private pushes = new Map<string, number[]>();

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
    // A Person's role after a `role changed` entry (#337): added to a record made before it.
    if (!this.sql.exec<{ name: string }>("PRAGMA table_info(audit)").toArray().some((c) => c.name === "role")) {
      this.sql.exec("ALTER TABLE audit ADD COLUMN role TEXT");
    }
    // The Person a Radio's entry names (#339).
    if (!this.sql.exec<{ name: string }>("PRAGMA table_info(audit)").toArray().some((c) => c.name === "person")) {
      this.sql.exec("ALTER TABLE audit ADD COLUMN person TEXT");
    }
    // A quota's minutes after a `quota changed` entry (#342).
    if (!this.sql.exec<{ name: string }>("PRAGMA table_info(audit)").toArray().some((c) => c.name === "minutes")) {
      this.sql.exec("ALTER TABLE audit ADD COLUMN minutes INTEGER");
    }
    // The region a `created Account` entry names (#336).
    if (!this.sql.exec<{ name: string }>("PRAGMA table_info(audit)").toArray().some((c) => c.name === "region")) {
      this.sql.exec("ALTER TABLE audit ADD COLUMN region TEXT");
    }
    // Today's use of the quota (#342): the UTC day, by its first ms, and the ms of audio transcribed on it.
    this.sql.exec("CREATE TABLE IF NOT EXISTS usage (day INTEGER PRIMARY KEY, ms INTEGER NOT NULL)");
    // How many Turns were transcribed each day (#343): added to a table made before it.
    if (!this.sql.exec<{ name: string }>("PRAGMA table_info(usage)").toArray().some((c) => c.name === "turns")) {
      this.sql.exec("ALTER TABLE usage ADD COLUMN turns INTEGER NOT NULL DEFAULT 0");
    }
    // Each name once only, so a deleted `family` stays deleted.
    this.sql.exec("CREATE TABLE IF NOT EXISTS moves (name TEXT PRIMARY KEY)");
    // The Account's own settings (its region) and its Persons with their roles (#334).
    this.sql.exec("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS people (who TEXT PRIMARY KEY, role TEXT NOT NULL)");
    // Each Channel's region (#414): where its object was made. Added to a register made before
    // it, whose Channels take the Account's region at the time, once. A register with no region
    // yet (the first Account before it moves in) leaves them null, and moveIn fills them.
    if (!this.sql.exec<{ name: string }>("PRAGMA table_info(channels)").toArray().some((c) => c.name === "region")) {
      this.sql.exec("ALTER TABLE channels ADD COLUMN region TEXT");
      this.sql.exec("UPDATE channels SET region = (SELECT value FROM settings WHERE key = 'region') WHERE region IS NULL");
    }
    // A Person's Channels (#338), by ref: for a Person with no role.
    this.sql.exec("CREATE TABLE IF NOT EXISTS person_channels (who TEXT NOT NULL, ref TEXT NOT NULL, PRIMARY KEY (who, ref))");
    // Each Channel's move to another region while it is under way (#415): one row a Channel.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS channel_moves (
      ref TEXT PRIMARY KEY,
      from_object TEXT NOT NULL,
      to_object TEXT NOT NULL,
      region TEXT NOT NULL,
      switched INTEGER NOT NULL DEFAULT 0)`);
    // When each of the Account's emails was sent, for the outbox's limit (#496): the last day's only.
    this.sql.exec("CREATE TABLE IF NOT EXISTS emails (at INTEGER NOT NULL)");
    // The Account's Radios (#206), in the same storage so their Channels are these.
    this.radios = new Radios(this.sql, (admin, action, c) => this.record(admin, action, c));
  }

  /**
   * Moves today's one Account into its own register, as the first Account (#334): today's
   * Channels if they aren't here yet, its region, its first Owners, and one `moved in`
   * entry in the record of changes. The Channels it already has, their objects and its
   * record so far stay as they are. Only the directory calls it, and only for the first
   * Account: today's Channels' objects are its own, so no other Account may name them.
   * Once only: true if this call moved it; false if it had moved already, and then it
   * changes nothing.
   */
  moveIn(owners: string[], region: string): boolean {
    if (this.sql.exec("SELECT 1 FROM moves WHERE name = ?", ACCOUNT_MOVED).toArray().length > 0) return false;
    this.moveTodaysChannels();
    this.sql.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('region', ?)", region);
    this.sql.exec("UPDATE channels SET region = ? WHERE region IS NULL", region); // today's Channels are in it (#414)
    for (const who of owners) this.sql.exec("INSERT OR IGNORE INTO people (who, role) VALUES (?, 'owner')", who.toLowerCase());
    this.sql.exec("INSERT INTO moves (name) VALUES (?)", ACCOUNT_MOVED);
    this.record(SYSTEM, "moved in", {});
    return true;
  }

  /**
   * Today's Channels, mapped to the objects they have always had (made from their names),
   * each once only, so a deleted `family` stays deleted. Until #334 every register did
   * this as it started, so on the deployed first Account they are all here already.
   */
  private moveTodaysChannels(): void {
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

  /**
   * POST /radio/pair from a key this Account has (the directory sends it here), once the
   * signature and clock have passed (RFC 0003). A new key registers in the directory.
   */
  pair(key: string, nonce: string, model: string | null, ip: string): PairAnswer {
    return this.radios.pair(key, nonce, model, ip);
  }

  /** RFC 0003's steps 4 and 5 for a signed route other than /radio/pair. */
  admit(key: string, nonce: string): ReturnType<Radios["admit"]> {
    return this.radios.admit(key, nonce);
  }

  /** The Account's Radio records, for #280's edits inside this object (the RadioStore seam). */
  radioStore(): RadioStore {
    return this.radios.store();
  }

  /**
   * What a live Pairing code belongs to, if it is one of this Account's Radios (a paired
   * Radio with no Channels left shows one). A key waiting for an Admin is in the
   * directory, in no Account (#334), so its code is "no code" here.
   */
  peekCode(code: string): CodeEntry | Refused {
    return this.radios.peek(code, true);
  }

  /** An Admin gives one of this Account's Radios with a code its name and Channels again; "no code" for any other code. */
  addRadio(code: string, name: string, channels: string[], admin: string): RadioEntry | Refused {
    return this.radios.claim(code, name, channels, admin, true);
  }

  /** Why a Radio can't be added with this name and these Channels, or null if it can. */
  checkClaim(name: string, channels: string[]): Refused | null {
    return this.radios.checkClaim(name, channels);
  }

  /** An Admin adds a waiting key the directory handed this Account (Directory.claimCode), with its name and Channels. */
  adopt(waiting: Waiting, name: string, channels: string[], admin: string): RadioEntry | Refused {
    return this.radios.adopt(waiting, name, channels, admin);
  }

  /** The key of every Radio paired or removed here: for the directory, when today's Account moves in (#334). */
  radioKeys(): string[] {
    return this.radios.keys();
  }

  /** Every paired Radio, with its Channels. */
  listRadios(): RadioEntry[] {
    return this.radios.list();
  }

  /** Removes a Radio: its key is refused for good. */
  removeRadio(ref: string, admin: string): true | Refused {
    return this.radios.remove(ref, admin);
  }

  /** An Admin renames a paired Radio or sets its Channels (#280): one entry if it changed anything. */
  editRadio(ref: string, change: RadioEdit, admin: string): RadioEntry | Refused {
    return this.radios.edit(ref, change, admin);
  }

  /** A Channel's Members (#280): the paired Radios with it, and the Channel's object, to ask who is on now. */
  members(channel: string): { object: string; radios: MemberEntry[] } | "unknown" {
    const row = this.byRef(channel);
    return row ? { object: row.object, radios: this.radios.members(channel) } : "unknown";
  }

  /**
   * Adds the paired Radio `ref` to a Channel, or takes it off (#280): the same change as
   * editRadio() with its Channels, seen from the Channel's side.
   */
  setMember(channel: string, ref: string, member: boolean, admin: string): RadioEntry | Refused | "no channel" {
    if (!this.byRef(channel)) return "no channel";
    const has = this.radios.channelsOf(ref);
    if (has === "unknown") return has;
    const rest = has.filter((c) => c !== channel);
    return this.radios.edit(ref, { channels: member ? [...rest, channel] : rest }, admin);
  }

  /** Every paired Radio as a signed route knows it, for telling them their lists changed (#207). */
  pairedRadios(): PairedRadio[] {
    return this.radios.store().paired().map(({ ref, key, name, channels }) => ({ ref, key, name, channels }));
  }

  /**
   * RFC 0004's limit on GET /radio/channels: false if `key` had a list within the last
   * `ms`. Kept in memory: a new instance forgets it, which lets one more list through.
   */
  allowList(key: string, ms: number): boolean {
    const now = Date.now();
    if (now - (this.lastList.get(key) ?? -Infinity) < ms) return false;
    this.lastList.set(key, now);
    return true;
  }

  /**
   * POST /radio/push from the paired Radio `radio`, signed with `key` (#312, RFC 0005): its
   * Push token registered, replacing any it had, or cleared with null. "no channel" if the
   * token's Channel isn't on its list; `retryAfter` (seconds) past 10 a minute from the key.
   * The limit is kept in memory, as allowList()'s is.
   */
  registerPush(radio: string, key: string, push: PushToken | null): "registered" | "cleared" | "no channel" | "unknown" | { retryAfter: number } {
    const wait = overLimit(this.registrations, key, REGISTER_LIMIT, Date.now());
    if (wait !== null) return { retryAfter: wait };
    return this.radios.setPush(radio, push);
  }

  /** Every Push token the Account keeps, by Radio. */
  pushTokens(): KeptPush[] {
    return this.radios.pushTokens();
  }

  /**
   * The Push tokens to push to for a Turn granted on the Channel `channel` (#312): each one
   * registered for it, but not those of the Radios `on` it now, nor of a Radio pushed to 20
   * times in the last minute, whose push is dropped. `count`: false while there is no way to
   * send, so pushes that never went don't use up a Radio's 20.
   */
  toWake(channel: string, on: string[], count = true): KeptPush[] {
    if (this.closed()) return []; // no push while the Account is closed (#447)
    const now = Date.now();
    const all = this.radios.pushFor(channel, on);
    return count ? all.filter((t) => overLimit(this.pushes, t.radio, PUSH_LIMIT, now) === null) : all;
  }

  /** Forgets the Radio `radio`'s Push token if it is still `token`: APNs said it is no good. */
  forgetPush(radio: string, token: string): void {
    this.radios.forgetPush(radio, token);
  }

  /** Forgets the Push tokens whose Channel has left their Radio's list, after an Admin's change (#312). */
  prunePush(): void {
    this.radios.prunePush();
  }

  /** The objects of the Channels in use, for telling their Members something (#207). */
  objectsInUse(): string[] {
    return this.sql.exec<Row>("SELECT * FROM channels WHERE archived = 0 ORDER BY position").toArray().map((r) => r.object);
  }

  /**
   * Adds a Person with `role`, from the service's own config (#334): one `added` entry.
   * A Person already in the Account keeps their role, and nothing is written.
   */
  addPerson(who: string, role: Role): boolean {
    const added = this.sql.exec("INSERT OR IGNORE INTO people (who, role) VALUES (?, ?)", who.toLowerCase(), role).rowsWritten > 0;
    if (added) this.record(SYSTEM, "added", { name: who.toLowerCase() });
    return added;
  }

  /**
   * Adds `who` with `role` and, for a Person with no role, `channels` (#338), for `by`: one
   * entry, `added`, or `invite used` when `by` accepted an Invite. Refused, writing
   * nothing, if they're in the Account already or a Channel isn't one of its live ones
   * (archived, being deleted, or not there). Who may give which role is the caller's check.
   */
  add(who: string, role: Role, channels: string[], by: string, action: "added" | "invite used" = "added"): PersonEntry | AddRefusal {
    who = who.toLowerCase();
    if (this.roleOf(who) !== null) return "in already";
    const given = role === "none" ? channels : [];
    if (given.some((ref) => this.byRef(ref)?.archived !== IN_USE)) return "bad channels";
    this.sql.exec("INSERT INTO people (who, role) VALUES (?, ?)", who, role);
    for (const ref of given) this.sql.exec("INSERT OR IGNORE INTO person_channels (who, ref) VALUES (?, ?)", who, ref);
    this.record(by, action, { name: who, role });
    return { who, role, channels: this.channelsOf(who) };
  }

  /** Those of `refs` that are still live Channels: an Invite's Channels, when it is used (#338). */
  stillHere(refs: string[]): string[] {
    return refs.filter((ref) => this.byRef(ref)?.archived === IN_USE);
  }

  /** One entry about an Invite (#338): `email` is who it is for, `role` the role it gives. */
  noteInvite(by: string, action: InviteAction, email: string, role: Role): void {
    this.record(by, action, { name: email.toLowerCase(), role });
  }

  /**
   * Whether the Account may send another email at `now` (#496): it has sent fewer than
   * EMAILS_A_DAY in the 24 hours before. So the Portal can't be used to flood anyone, or
   * to spend all of the service's. Only emails that went count (`emailSent`).
   */
  mayEmail(now: number): boolean {
    this.sql.exec("DELETE FROM emails WHERE at <= ?", now - DAY_MS);
    return this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM emails").one().n < EMAILS_A_DAY;
  }

  /** Counts an email the Account sent at `now`, for mayEmail(). */
  emailSent(now: number): void {
    this.sql.exec("INSERT INTO emails (at) VALUES (?)", now);
  }

  /** `who`'s role in the Account, or null if they aren't in it. The directory only indexes this (#337). */
  roleOf(who: string): Role | null {
    return (this.sql.exec<{ role: string }>("SELECT role FROM people WHERE who = ?", who.toLowerCase()).toArray()[0]?.role as Role) ?? null;
  }

  /**
   * Gives a Person in the Account `role`, for the Owner `by` (#337): one `role changed`
   * entry, or none if it was their role already. The last Owner can't stop being one.
   */
  setRole(who: string, role: Role, by: string): Omit<PersonEntry, "channels"> | PersonRefusal {
    who = who.toLowerCase();
    const was = this.roleOf(who);
    if (was === null) return "no person";
    if (was === role) return { who, role };
    if (was === "owner" && this.owners() === 1) return "last owner";
    this.sql.exec("UPDATE people SET role = ? WHERE who = ?", role, who);
    // An Owner or Admin has every Channel, so the ones given to a Person with no role go.
    if (role !== "none") this.sql.exec("DELETE FROM person_channels WHERE who = ?", who);
    this.record(by, "role changed", { name: who, from: was, role });
    return { who, role };
  }

  /**
   * `who` leaves the Account (#337), or `by` removes them (#339), if `may` holds the role
   * they have: one `left` or `removed` entry. Their Radios here go with them, one `removed
   * Radio` entry each; their Radios in other Accounts are those Accounts' own. The last
   * Owner can't go. The refs of the Radios removed, for the caller to close.
   */
  removePerson(who: string, by: string, may: readonly Role[]): { radios: string[] } | PersonRefusal | "not yours" {
    who = who.toLowerCase();
    by = by.toLowerCase();
    const was = this.roleOf(who);
    if (was === null) return "no person";
    if (!may.includes(was)) return "not yours";
    if (was === "owner" && this.owners() === 1) return "last owner";
    this.sql.exec("DELETE FROM people WHERE who = ?", who);
    this.sql.exec("DELETE FROM person_channels WHERE who = ?", who);
    this.record(by, by === who ? "left" : "removed", by === who ? { name: who } : { name: who, role: was });
    return { radios: this.radios.removeOf(who, by) };
  }

  /**
   * Links the paired Radio `ref` to `who` (#340), for `by`: it follows their Channels from
   * now on. Its Channels the Person (with no role) doesn't have are refused as `extra`,
   * unless `confirm`; confirmed, the Person is given them, in the same step as the link and
   * its one entry. Linking it to the Person it follows already changes nothing.
   */
  linkRadio(ref: string, who: string, confirm: boolean, by: string): RadioEntry | LinkExtra | "unknown" | "no person" {
    who = who.toLowerCase();
    const has = this.radios.channelsOf(ref);
    if (has === "unknown") return has;
    const role = this.roleOf(who);
    if (role === null) return "no person";
    if (this.radios.personOf(ref) === who) return this.radios.of(who).find((r) => r.ref === ref)!;
    const theirs = new Set(this.channelsOf(who));
    const extra = role === "none" ? has.filter((c) => !theirs.has(c)).map((c) => ({ ref: c, name: this.byRef(c)!.name })) : [];
    if (extra.length > 0 && !confirm) return { extra };
    for (const c of extra) this.sql.exec("INSERT OR IGNORE INTO person_channels (who, ref) VALUES (?, ?)", who, c.ref);
    return this.radios.link(ref, who, by, extra.map((c) => c.name)) as RadioEntry;
  }

  /** Unlinks the paired Radio `ref` from its Person (#340): it keeps the Channels it has. */
  unlinkRadio(ref: string, by: string): RadioEntry | "unknown" | "not linked" {
    return this.radios.unlink(ref, by);
  }

  /**
   * Sets a Person with no role's Channels (#340), for `by`: live Channels of the Account,
   * each once. One `changed Person Channels` entry, or none if they're the same. Every
   * Radio linked to them follows. An Owner or Admin has every Channel: "every one".
   */
  setPersonChannels(who: string, refs: string[], by: string): PersonEntry | "no person" | "every one" | "bad channels" {
    who = who.toLowerCase();
    const role = this.roleOf(who);
    if (role === null) return "no person";
    if (role !== "none") return "every one";
    if (new Set(refs).size !== refs.length || this.stillHere(refs).length !== refs.length) return "bad channels";
    const was = this.channelsOf(who);
    const want = new Set(refs);
    if (was.length === want.size && was.every((c) => want.has(c))) return { who, role, channels: was };
    this.sql.exec("DELETE FROM person_channels WHERE who = ?", who);
    for (const ref of refs) this.sql.exec("INSERT INTO person_channels (who, ref) VALUES (?, ?)", who, ref);
    const now = this.channelsOf(who);
    this.record(by, "changed Person Channels", { name: who, order: now.map((c) => this.byRef(c)!.name) });
    return { who, role, channels: now };
  }

  /** `person` signs one of their own Radios out (#339): removed as removeRadio() does. "unknown" for any Radio not theirs. */
  signOut(ref: string, person: string): true | "unknown" {
    return this.radios.signOut(ref, person);
  }

  /**
   * Adds the key the directory handed over (Directory.signIn) as a Radio signed in for
   * `who` (#320), named `name`: it follows their Channels live, as a linked Radio does
   * (#340). One `signed in Radio` entry, by them. "no person" if they aren't in the
   * Account, as the register has it; refused, the directory takes the key back (unclaim).
   */
  signIn(w: Waiting, who: string, name: string | null): RadioEntry | "no person" | "bad name" | "taken" | "in an Account" {
    if (this.roleOf(who) === null) return "no person";
    return this.radios.signIn(w, name, who);
  }

  /** The paired Radio with the key `key` as the Portal lists it, and the Person it follows; null if none is paired here. */
  radioOfKey(key: string): { radio: RadioEntry; person: string | null } | null {
    const found = this.radios.ofKey(key);
    if (found?.state !== "paired") return null;
    return { radio: this.radios.list().find((r) => r.ref === found.ref)!, person: found.person };
  }

  /**
   * A signed-in Radio signs itself out, by its key (#320, for #321's exchange): removed as
   * signOut() does, with its `signed out Radio` entry by its Person. Its ref, for closing
   * it; "unknown" for a key with no Person here, or not paired here.
   */
  signOutKey(key: string): { ref: string } | "unknown" {
    const found = this.radios.ofKey(key);
    if (found?.state !== "paired" || found.person === null) return "unknown";
    return this.radios.signOut(found.ref, found.person) === true ? { ref: found.ref } : "unknown";
  }

  /** The keys of the Radios with these refs, in any state: for the directory's index of their Persons (#320). */
  radioKeysOf(refs: string[]): string[] {
    return this.radios.keysOf(refs);
  }

  /** `who`'s own view of the Account (#339): their Channels in use (an Owner's or Admin's are every one), and their Radios; null if not in it. */
  mine(who: string): Mine | null {
    who = who.toLowerCase();
    const role = this.roleOf(who);
    if (role === null) return null;
    const live = this.sql.exec<Row>("SELECT * FROM channels WHERE archived = 0 ORDER BY position").toArray();
    const theirs = role === "none" ? new Set(this.channelsOf(who)) : null;
    const channels = live.filter((c) => theirs === null || theirs.has(c.ref)).map((c) => ({ ref: c.ref, name: c.name }));
    return { who, role, channels, radios: this.radios.of(who) };
  }

  /**
   * Starts a new Account from an Invite (#336): its name, its region and `who` as its first
   * Owner, with its first entry, `created Account`. Only the Worker's accept calls it, on
   * a register it has just made with a new id. Once only: false, changing nothing, for a
   * register that has started or moved in already.
   */
  start(who: string, name: string, region: string): boolean {
    const started = this.sql.exec("SELECT 1 FROM settings WHERE key IN ('name', 'region')").toArray().length > 0;
    if (started || this.sql.exec("SELECT 1 FROM people").toArray().length > 0) return false;
    who = who.toLowerCase();
    this.sql.exec("INSERT INTO settings (key, value) VALUES ('name', ?), ('region', ?)", name, region);
    this.sql.exec("INSERT INTO people (who, role) VALUES (?, 'owner')", who);
    this.record(who, "created Account", { name, region });
    return true;
  }

  /**
   * The Account's name, or null until it has one: the first Account has none; a new one is named as it starts (#336).
   * Not `name()`: a Durable Object stub has its own `name` property, which hides a method of that name over RPC.
   */
  accountName(): string | null {
    return this.sql.exec<{ value: string }>("SELECT value FROM settings WHERE key = 'name'").toArray()[0]?.value ?? null;
  }

  private owners(): number {
    return this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM people WHERE role = 'owner'").one().n;
  }

  /** The Account's region, one of Cloudflare's location hints; null before it moved in. */
  region(): string | null {
    return this.sql.exec<{ value: string }>("SELECT value FROM settings WHERE key = 'region'").toArray()[0]?.value ?? null;
  }

  /**
   * An Owner changes the Account's region (#344, spec #327 "Regions"), with one `region
   * changed` entry: new Channels are made there from now on. Existing Channels stay where
   * they are. "same" if it is that region already, which writes nothing.
   */
  setRegion(region: string, by: string): { region: string } | "same" {
    const from = this.region();
    if (region === from) return "same";
    this.sql.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('region', ?)", region);
    this.record(by, "region changed", { ...(from !== null && { from }), region });
    return { region };
  }

  /** The Account's Persons, their roles, and their Channels in the Account's order. */
  people(): PersonEntry[] {
    return this.sql
      .exec<{ who: string; role: string }>("SELECT who, role FROM people ORDER BY who")
      .toArray()
      .map((r) => ({ who: r.who, role: r.role as Role, channels: this.channelsOf(r.who) }));
  }

  private channelsOf(who: string): string[] {
    return this.sql
      .exec<{ ref: string }>("SELECT c.ref FROM person_channels p JOIN channels c ON c.ref = p.ref WHERE p.who = ? ORDER BY c.position", who)
      .toArray()
      .map((r) => r.ref);
  }

  /**
   * A Channel name, resolved within the Account. While the Account is closed (#343, #345)
   * every name is "closed", known or not: the Account comes before the Channel (#447).
   */
  resolve(name: string): Resolved {
    if (this.closed()) return "closed";
    const row = this.byName(name);
    if (!row) return "unknown";
    return row.archived ? "archived" : { object: row.object, ref: row.ref };
  }

  /** A Channel's reference, as a Radio joins by (RFC 0004): its object and name, or why there is none. "closed" first, as resolve(). */
  resolveRef(ref: string): { object: string; ref: string; name: string } | "unknown" | "archived" | "closed" {
    if (this.closed()) return "closed";
    const row = this.byRef(ref);
    if (!row) return "unknown";
    return row.archived ? "archived" : { object: row.object, ref: row.ref, name: row.name };
  }

  /** Every Channel, archived ones included, in order. */
  list(): ChannelEntry[] {
    return this.sql.exec<Row>("SELECT * FROM channels ORDER BY position").toArray().map(entry);
  }

  /**
   * A new Channel, last in the order. Its name must be free, archived Channels' names included.
   * It is in `region` (#414), one of src/region.ts's the caller has checked, or with none the
   * Account's region: its `created` entry names it.
   */
  create(name: string, admin: string, region?: string): Change {
    if (this.byName(name)) return "taken";
    const ref = newRef();
    const position = this.sql.exec<{ n: number }>("SELECT COALESCE(MAX(position) + 1, 0) AS n FROM channels").one().n;
    const where = region ?? this.region();
    this.sql.exec("INSERT INTO channels (ref, name, position, object, region) VALUES (?, ?, ?, ?, ?)", ref, name, position, ref, where);
    this.record(admin, "created", { ref, name, ...(where !== null && { region: where }) });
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
  setArchived(ref: string, archived: boolean, admin: string): { entry: ChannelEntry; object: string; change: number } | "unknown" | "deleting" | "moving" {
    const row = this.byRef(ref);
    if (!row) return "unknown";
    if (row.archived === DELETING) return "deleting";
    if (this.moveOf(ref)) return "moving"; // its objects are changing hands (#415): finish the move first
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
    this.sql.exec("DELETE FROM person_channels WHERE ref = ?", ref);
    this.radios.dropChannel(ref);
    this.record(admin, "deleted", { ref, name: row.name });
    return true;
  }

  /**
   * Starts moving a Channel in use to `region` (#415), one of src/region.ts's the caller
   * has checked, or goes on with its move under way: the objects it is leaving and going
   * to, the new one named once here, so a move started again goes to the same object. A
   * move under way to another region is refused until it is finished.
   */
  startMove(ref: string, region: string): Move | MoveRefusal {
    const row = this.byRef(ref);
    if (!row) return "unknown";
    const going = this.moveOf(ref);
    if (going) return going.region === region ? going : { moving: going.region };
    if (row.archived === DELETING) return "deleting";
    if (row.archived) return "archived";
    if (row.region === region) return "same";
    this.sql.exec("INSERT INTO channel_moves (ref, from_object, to_object, region) VALUES (?, ?, ?, ?)", ref, row.object, newRef(), region);
    return this.moveOf(ref)!;
  }

  /**
   * Switches a Channel's row to its move's new object, in the move's region, once its kept
   * things are there (#415): from now its joins and Transcripts go there. One `region
   * changed` entry, naming the region before and after. Done already, it writes nothing.
   */
  switchMove(ref: string, admin: string): ChannelEntry | "unknown" {
    const row = this.byRef(ref);
    const move = this.moveOf(ref);
    if (!row || !move) return "unknown";
    if (move.switched) return entry(row);
    this.sql.exec("UPDATE channels SET object = ?, region = ? WHERE ref = ?", move.to, move.region, ref);
    this.sql.exec("UPDATE channel_moves SET switched = 1 WHERE ref = ?", ref);
    this.record(admin, "region changed", { ref, name: row.name, ...(row.region !== null && { from: row.region }), region: move.region });
    return entry(this.byRef(ref)!);
  }

  /** Ends a switched move once its old object is forgotten (#415): the Channel as it is now. */
  endMove(ref: string): ChannelEntry | "unknown" {
    const row = this.byRef(ref);
    if (!row || !this.moveOf(ref)?.switched) return "unknown";
    this.sql.exec("DELETE FROM channel_moves WHERE ref = ?", ref);
    return entry(row);
  }

  private moveOf(ref: string): Move | null {
    const m = this.sql
      .exec<{ from_object: string; to_object: string; region: string; switched: number }>("SELECT from_object, to_object, region, switched FROM channel_moves WHERE ref = ?", ref)
      .toArray()[0];
    return m ? { from: m.from_object, to: m.to_object, region: m.region, switched: m.switched === 1 } : null;
  }

  /** The daily quota of transcribed minutes (#342): a Steward's, or the default. */
  private quotaMinutes(): number {
    const set = this.sql.exec<{ value: string }>("SELECT value FROM settings WHERE key = 'quota'").toArray()[0];
    return set ? Number(set.value) : DEFAULT_MINUTES;
  }

  /** The ms of audio transcribed on the UTC day `now` falls on. */
  private usedMs(now: number): number {
    return this.sql.exec<{ ms: number }>("SELECT ms FROM usage WHERE day = ?", dayOf(now)).toArray()[0]?.ms ?? 0;
  }

  /** The quota and today's use at `now` (#342), as the Portal and the Steward see them. */
  quota(now: number): Quota {
    const minutes = this.quotaMinutes();
    const used = this.usedMs(now);
    return { minutes, usedSeconds: Math.round(used / 1000), paused: used >= minutes * 60_000, resumes: nextMidnight(now) };
  }

  /** When the Account's Transcripts resume, if they are paused at `now` (RFC 0007); otherwise null. */
  pausedUntil(now: number): number | null {
    const q = this.quota(now);
    return q.paused ? q.resumes : null;
  }

  /**
   * Counts one Turn of `ms` of transcribed audio against the UTC day `now` falls on (#342).
   * Returns when Transcripts resume if this Turn took the Account to its quota, so its
   * Radios must be told; otherwise null. Use before the last 7 days is forgotten (#343).
   */
  useTranscribed(ms: number, now: number): number | null {
    const wasPaused = this.quota(now).paused;
    this.sql.exec("DELETE FROM usage WHERE day < ?", weekOf(now));
    this.sql.exec("INSERT INTO usage (day, ms, turns) VALUES (?, ?, 1) ON CONFLICT (day) DO UPDATE SET ms = ms + excluded.ms, turns = turns + 1", dayOf(now), ms);
    const q = this.quota(now);
    return q.paused && !wasPaused ? q.resumes : null;
  }

  /**
   * A Steward sets the daily quota (#342), with one `quota changed` entry, unless it is the
   * same. Returns the quota now, what it was, and what the Account's Radios must be told:
   * paused until `resumes`, resumed (null), or nothing (undefined).
   */
  setQuota(minutes: number, by: string, now: number): { quota: Quota; from: number; tell?: number | null } {
    const before = this.quota(now);
    if (minutes === before.minutes) return { quota: before, from: before.minutes };
    this.sql.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('quota', ?)", String(minutes));
    this.record(by, "quota changed", { from: String(before.minutes), minutes });
    const quota = this.quota(now);
    const tell = quota.paused === before.paused ? undefined : quota.paused ? quota.resumes : null;
    return { quota, from: before.minutes, ...(tell !== undefined && { tell }) };
  }

  /** Whether a Steward has suspended the Account (#343). */
  suspended(): boolean {
    return this.sql.exec("SELECT 1 FROM settings WHERE key = 'suspended'").toArray().length > 0;
  }

  /**
   * A Steward suspends the Account, or restores it (#343), with one `suspended` or
   * `restored` entry; `changed` false if it was so already, which writes nothing. And the
   * objects of all its Channels, for the caller to close or open: suspended, each refuses
   * joins itself too, so none the Worker let through just before gets on. They're given
   * either way, so asking again puts right an object that missed the first time.
   */
  setSuspended(on: boolean, by: string): { changed: boolean; objects: string[]; closed: boolean } {
    const changed = on !== this.suspended();
    if (changed) {
      if (on) this.sql.exec("INSERT INTO settings (key, value) VALUES ('suspended', '1')");
      else this.sql.exec("DELETE FROM settings WHERE key = 'suspended'");
      this.record(by, on ? "suspended" : "restored", {});
    }
    return { changed, objects: this.channelObjects(), closed: this.closed() };
  }

  /**
   * Whether the Account is closed to its Radios and Persons: suspended by a Steward (#343),
   * or being deleted by an Owner (#345). Each is kept apart, so undoing one leaves the other.
   */
  closed(): boolean {
    return this.suspended() || this.deletion() !== null;
  }

  /** When an Owner started deleting the Account (#345), in ms, and who; null if no one is. */
  deletion(): Deletion | null {
    const row = this.sql.exec<{ value: string }>("SELECT value FROM settings WHERE key = 'deleting'").toArray()[0];
    return row ? (JSON.parse(row.value) as Deletion) : null;
  }

  /** Whether the Account has been erased (#345): the one thing its register keeps, so a retried erasure can finish. */
  erased(): boolean {
    return this.sql.exec("SELECT 1 FROM settings WHERE key = 'erased'").toArray().length > 0;
  }

  /**
   * An Owner starts deleting the Account at `now` (#345), having typed `typed`: its name,
   * or with none, its id `id` (spaces round it forgiven). One `deletion started` entry. If
   * it is being deleted already, `changed` is false and nothing is written; the caller's
   * role check comes first. The deletion as it stands (who started it, not who asked again),
   * and every Channel's object, for the caller to close; they're given either way, so asking
   * again puts right one that missed.
   */
  startDeletion(typed: unknown, id: string, by: string, now: number): { changed: boolean; deletion: Deletion; objects: string[] } | { wrong: string } {
    const was = this.deletion();
    if (was !== null) return { changed: false, deletion: was, objects: this.channelObjects() };
    const want = this.accountName() ?? id;
    if (typeof typed !== "string" || typed.trim() !== want) return { wrong: want };
    const deletion: Deletion = { started: now, by: by.toLowerCase() };
    this.sql.exec("INSERT INTO settings (key, value) VALUES ('deleting', ?)", JSON.stringify(deletion));
    this.record(by, "deletion started", {});
    return { changed: true, deletion, objects: this.channelObjects() };
  }

  /**
   * An Owner cancels the deletion (#345): one `deletion cancelled` entry. "not deleting" if
   * no one is deleting it, which writes nothing. Every Channel's object, for the caller to
   * open again, and whether the Account is still closed (a Steward's suspension stays).
   */
  cancelDeletion(by: string, now: number): { objects: string[]; closed: boolean } | "not deleting" | "too late" {
    if (this.deletion() === null) return "not deleting";
    // From the end of the 30 days it is being erased: too late to cancel, so the two can't cross.
    if (this.dueForErasure(now)) return "too late";
    this.sql.exec("DELETE FROM settings WHERE key = 'deleting'");
    this.record(by, "deletion cancelled", {});
    return { objects: this.channelObjects(), closed: this.closed() };
  }

  /** The deletion as the Portal and the Steward see it (#345), or null. */
  deleting(): Deleting | null {
    const d = this.deletion();
    return d && { started: new Date(d.started).toISOString(), erases: new Date(d.started + DELETE_MS).toISOString() };
  }

  /**
   * Every Channel's object, archived ones and any being deleted included, and both of a
   * Channel's while it is moving (#415): for closing, opening and erasing them all.
   */
  channelObjects(): string[] {
    return this.sql
      .exec<{ object: string }>("SELECT object FROM channels UNION SELECT from_object FROM channel_moves UNION SELECT to_object FROM channel_moves")
      .toArray()
      .map((r) => r.object);
  }

  /**
   * Erases everything the Account holds (#345): its Channels, Radios and their keys'
   * state, Persons, settings, usage and record of changes. Only the directory calls it,
   * once every Channel's object has erased its own; false, erasing nothing, unless its 30
   * days are up at `now`. Every table is emptied, so nothing is left to read; the tables
   * stay, so a late call answers as an empty Account rather than failing; one `erased`
   * setting is left, so the directory knows to finish if it failed after this. Once erased,
   * nothing reaches it: the directory holds none of its Persons or Radio keys.
   */
  erase(now: number): boolean {
    if (!this.dueForErasure(now)) return false;
    const tables = this.sql
      .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' AND substr(name, 1, 4) <> '_cf_'")
      .toArray()
      .map((t) => t.name);
    for (const t of tables) this.sql.exec(`DELETE FROM "${t}"`);
    this.sql.exec("INSERT INTO settings (key, value) VALUES ('erased', ?)", String(now));
    this.lastList.clear();
    this.registrations.clear();
    this.pushes.clear();
    console.log("account erased");
    return true;
  }

  /** Whether an Owner's deletion's 30 days are up at `now` (#345), so it is to be erased and can't be cancelled. */
  dueForErasure(now: number): boolean {
    const d = this.deletion();
    return d !== null && d.started + DELETE_MS <= now;
  }

  /**
   * The Account's usage counts at `now`, for the Steward's Accounts view (#343): how many
   * paired Radios, Channels in use and archived, and Persons; Turns transcribed and their
   * seconds today and over the last 7 UTC days (today's included); the quota; and whether
   * it is suspended. Counts only: never a name, an email or a Transcript (ADR 0002).
   */
  usage(now: number): Usage {
    const count = (q: string) => this.sql.exec<{ n: number }>(q).one().n;
    const used = (from: number) => {
      const r = this.sql.exec<{ turns: number; ms: number }>("SELECT COALESCE(SUM(turns), 0) AS turns, COALESCE(SUM(ms), 0) AS ms FROM usage WHERE day >= ? AND day <= ?", from, dayOf(now)).one();
      return { turns: r.turns, seconds: Math.round(r.ms / 1000) };
    };
    return {
      suspended: this.suspended(),
      deleting: this.deleting(),
      radios: this.radios.list().length,
      channels: count("SELECT COUNT(*) AS n FROM channels WHERE archived = 0"),
      archived: count("SELECT COUNT(*) AS n FROM channels WHERE archived <> 0"),
      persons: count("SELECT COUNT(*) AS n FROM people"),
      today: used(dayOf(now)),
      week: used(weekOf(now)),
      quota: this.quota(now),
    };
  }

  /** The newest `limit` entries in the record of changes, newest first. */
  changes(limit: number): ChangeEntry[] {
    return this.sql.exec<ChangeRow>("SELECT * FROM audit ORDER BY id DESC LIMIT ?", limit).toArray().map(changeEntry);
  }

  /** Writes one entry in the record of changes, and a line in the Worker's logs. */
  private record(admin: string, action: Action, c: { ref?: string; name?: string; from?: string; order?: string[]; role?: Role; person?: string; minutes?: number; region?: string }): void {
    this.sql.exec(
      "INSERT INTO audit (at, admin, action, ref, name, from_name, order_names, role, person, minutes, region) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      Date.now(),
      admin,
      action,
      c.ref ?? null,
      c.name ?? null,
      c.from ?? null,
      c.order ? JSON.stringify(c.order) : null,
      c.role ?? null,
      c.person ?? null,
      c.minutes ?? null,
      c.region ?? null,
    );
    const what = c.region !== undefined
      ? c.name === undefined ? `${c.from ?? "none"} -> ${c.region}` : c.from !== undefined ? `${c.ref} ${c.name} ${c.from} -> ${c.region}` : `${c.name} in ${c.region}`
      : c.minutes !== undefined
      ? `${c.from} -> ${c.minutes} minutes`
      : c.order
      ? `${c.ref ? `${c.ref} ${c.name}: ` : ""}${c.order.join(", ")}`
      : c.role !== undefined
        ? c.from !== undefined ? `${c.name} ${c.from} -> ${c.role}` : `${c.name} as ${c.role}`
        : [c.ref, c.from !== undefined ? `${c.from} -> ${c.name}` : c.name, c.person && `of ${c.person}`].filter((x) => x !== undefined).join(" ");
    console.log(`portal change: ${admin} ${action}${what ? ` ${what}` : ""}`);
  }

  private byName(name: string): Row | undefined {
    return this.sql.exec<Row>("SELECT * FROM channels WHERE name = ?", name).toArray()[0];
  }

  private byRef(ref: string): Row | undefined {
    return this.sql.exec<Row>("SELECT * FROM channels WHERE ref = ?", ref).toArray()[0];
  }
}

/** A deletion as the Portal and the Steward see it (#345): when it started, and when the Account is erased, as ISO times. */
/** An Owner's deletion as the register keeps it (#345): when it started, in ms, and which Owner. */
export interface Deletion {
  started: number;
  by: string;
}

export interface Deleting {
  started: string;
  erases: string;
}

/** The first ms of the oldest of the last 7 UTC days at `now`, today's included (#343). */
const weekOf = (now: number): number => dayOf(now) - 6 * DAY_MS;

/** An Account's usage counts (#343), as Account.usage() gives them. */
export interface Usage {
  suspended: boolean;
  /** While an Owner is deleting it (#345): when that started, and when it is erased. Dates only, never who. */
  deleting: Deleting | null;
  radios: number;
  channels: number;
  archived: number;
  persons: number;
  today: { turns: number; seconds: number };
  week: { turns: number; seconds: number };
  quota: Quota;
}

/** An opaque reference: 128 random bits as 32 hex digits. */
function newRef(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
