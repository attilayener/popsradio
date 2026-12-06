// The Account's Radios (#206, RFC 0003): each Radio's public key, its Pairing code while
// it waits, and once an Admin adds it, its name and Channels. It lives in the Account's
// Durable Object, beside the Channels, so a Radio's Channels are always the Account's.
//
// The signature and the clock are checked before this (src/signed.ts). Here are the
// steps that need state: what the key is (unknown, waiting, paired or removed), whether
// its nonce was seen, the limits, and the Admin's claim.

import type { ApnsEnv } from "./apns.ts";
import { validName } from "./params.ts";

export const CODE_MS = 10 * 60 * 1000; // a Pairing code lasts ten minutes
const FORGET_MS = 60 * 60 * 1000; // a waiting key is forgotten an hour after its last code expired
const NONCE_MS = 10 * 60 * 1000; // twice the clock window
const KEYS_PER_HOUR = 10; // new keys an hour from one IP address
const MOST_WAITING = 100;
const POLL_MS = 2000; // one /radio/pair every 2 s per key

/** The Pairing code's 30 characters: no 0 O 1 I L U. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_RE = new RegExp(`^[${CODE_ALPHABET}]{6}$`);

/** The Portal's link the QR code carries. */
const ADD_URL = "https://popsradio.chrisbarlow.nz/portal/add?code=";

const WAITING = "waiting";
const PAIRED = "paired";
const REMOVED = "removed";

/** What POST /radio/pair answers: its status and JSON, and Retry-After for a 429. */
export type PairAnswer =
  | { status: 200; body: { state: "waiting"; code: string; expires: number; qr: string } | { state: "paired"; name: string } }
  | { status: 401 | 410 | 429; body: { error: string }; retryAfter?: number };

/** A paired Radio as a signed route knows it: #207's PairedRadio (RFC 0004). */
export interface PairedRadio {
  ref: string;
  key: string;
  name: string;
  channels: string[]; // its Channels' refs, in order, archived ones left out
}

/** A Radio's whole record, for #280's edits (the RadioStore seam). */
export interface RadioRecord extends PairedRadio {
  state: "waiting" | "paired" | "removed";
  model?: string;
  /** The Person it is linked to (#339), lower case: by an Admin (#340), or by signing in on it (#320). */
  person?: string;
}

/** Whole Radio records, read and written inside the Account (#207's tests change a Radio's Channels through it). */
export interface RadioStore {
  byRef(ref: string): RadioRecord | undefined;
  byName(name: string): RadioRecord | undefined; // paired Radios only: removed and waiting ones have no name
  save(radio: RadioRecord): void;
  paired(): RadioRecord[];
}

/** A paired Radio as the Portal lists it. */
export interface RadioEntry {
  ref: string;
  name: string;
  model: string | null;
  channels: { ref: string; name: string }[];
  addedBy: string;
  addedAt: string; // ISO time
  person: string | null; // the Person it is linked to (#339), or null
}

/** What a live Pairing code belongs to, for the Portal to show before the Admin names it. */
export interface CodeEntry {
  model: string | null;
  name: string | null; // a paired Radio with no Channels has one
  registered: string; // ISO time
}

/**
 * A key waiting for an Admin, as the directory hands it to the Account an Admin adds it to
 * (#334); or a key signing in for a Person (#320), which may never have waited: then its
 * code and expiry are null, and it has no nonces yet.
 */
export interface Waiting {
  ref: string;
  key: string;
  model: string | null;
  code: string | null;
  expires: number | null;
  registered: number;
  lastPair: number;
  nonces: { nonce: string; at: number }[];
}

/** Why an Admin's claim, change or removal was refused. "linked": its Channels are its Person's (#340), not its own to change. */
export type Refused = "bad code" | "no code" | "bad name" | "taken" | "bad channels" | "unknown" | "linked";

/** An Admin's change to a paired Radio (#280): a new name, or the Channels it is on. */
export type RadioEdit = { name: string } | { channels: string[] };

/** A Channel's Member, as the Portal lists it: a paired Radio with the Channel. */
export interface MemberEntry {
  ref: string;
  name: string;
  model: string | null;
  person: string | null; // the Person whose Channels it follows (#340), or null
}

/** A Radio's Push token (#312, RFC 0005): an APNs Push to Talk token, its APNs environment, and the Channel it is to be woken for. */
export interface PushToken {
  kind: "apns-ptt";
  token: string;
  env: ApnsEnv;
  ref: string;
}

/** A Push token as the Account keeps it: with its Radio's reference. */
export interface KeptPush extends PushToken {
  radio: string;
}

interface PushRow {
  radio: string;
  kind: string;
  token: string;
  env: string;
  ref: string;
  [k: string]: SqlStorageValue;
}

const asPush = (r: PushRow): KeptPush => ({ radio: r.radio, kind: r.kind as "apns-ptt", token: r.token, env: r.env as ApnsEnv, ref: r.ref });

interface Row {
  ref: string;
  key: string;
  model: string | null;
  name: string | null;
  channels: string; // JSON: Channel refs, in order
  state: string;
  code: string | null;
  expires: number | null;
  registered: number;
  last_pair: number;
  added_by: string | null;
  added_at: number | null;
  person: string | null;
  [k: string]: SqlStorageValue;
}

/** The SQL a Durable Object has, as much of it as this uses. */
export interface Sql {
  exec<T extends Record<string, SqlStorageValue>>(query: string, ...bindings: SqlStorageValue[]): { toArray(): T[]; one(): T };
}

/** What the Account records when an Admin adds, changes or removes a Radio, or a Person signs one in (#320) or out (#339). */
export type Recorder = (
  admin: string,
  action: RadioAction,
  c: { ref: string; name: string; from?: string; order?: string[]; person?: string },
) => void;

/** What happened to a Radio, as the record of changes says it. */
export type RadioAction = "added Radio" | "removed Radio" | "renamed Radio" | "changed Radio Channels" | "signed in Radio" | "signed out Radio" | "linked Radio" | "unlinked Radio";

export class Radios {
  private sql: Sql;
  private record: Recorder;
  private now: () => number;

  constructor(sql: Sql, record: Recorder, now: () => number = Date.now) {
    this.sql = sql;
    this.record = record;
    this.now = now;
    sql.exec(`CREATE TABLE IF NOT EXISTS radios (
      ref TEXT PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      model TEXT,
      name TEXT,
      channels TEXT NOT NULL DEFAULT '[]',
      state TEXT NOT NULL,
      code TEXT,
      expires INTEGER,
      registered INTEGER NOT NULL,
      last_pair INTEGER NOT NULL,
      added_by TEXT,
      added_at INTEGER)`);
    // The Person a Radio is linked to (#339): added to a store made before it.
    if (!sql.exec<{ name: string }>("PRAGMA table_info(radios)").toArray().some((c) => c.name === "person")) sql.exec("ALTER TABLE radios ADD COLUMN person TEXT");
    sql.exec("CREATE TABLE IF NOT EXISTS nonces (key TEXT NOT NULL, nonce TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (key, nonce))");
    // Each paired Radio's Push token (#312, RFC 0005): at most one, for one of its Channels.
    sql.exec("CREATE TABLE IF NOT EXISTS push_tokens (radio TEXT PRIMARY KEY, kind TEXT NOT NULL, token TEXT NOT NULL, env TEXT NOT NULL, ref TEXT NOT NULL)");
    // A hash of the address, not the address, and only for the hour the limit needs.
    sql.exec("CREATE TABLE IF NOT EXISTS registrations (ip TEXT NOT NULL, at INTEGER NOT NULL)");
  }

  /**
   * POST /radio/pair, once the signature and clock have passed: registers an unknown
   * key, and answers by the key's state (RFC 0003, "Registering and getting a Pairing code").
   */
  pair(key: string, nonce: string, model: string | null, ip: string): PairAnswer {
    const now = this.now();
    this.tidy(now);
    let row = this.byKey(key);
    if (row?.state === REMOVED) return { status: 410, body: { error: "Removed" } };
    if (!row) {
      const wait = this.newKeyFrom(ip, now);
      if (wait !== null) return { status: 429, body: { error: "Too many" }, retryAfter: wait };
      // A full waiting list forgets its oldest key, so filling it can't stop pairing.
      const waiting = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM radios WHERE state = ?", WAITING).one().n;
      if (waiting >= MOST_WAITING) {
        this.sql.exec("DELETE FROM radios WHERE ref IN (SELECT ref FROM radios WHERE state = ? ORDER BY registered LIMIT ?)", WAITING, waiting - MOST_WAITING + 1);
      }
      this.sql.exec("INSERT INTO radios (ref, key, model, state, registered, last_pair) VALUES (?, ?, ?, ?, ?, 0)", newRef(), key, model, WAITING, now);
      row = this.byKey(key)!;
    } else {
      if (this.sql.exec("SELECT 1 FROM nonces WHERE key = ? AND nonce = ?", key, nonce).toArray().length) return { status: 401, body: { error: "Replayed" } };
      if (now - row.last_pair < POLL_MS) return { status: 429, body: { error: "Too many" }, retryAfter: Math.ceil((row.last_pair + POLL_MS - now) / 1000) };
    }
    this.sql.exec("INSERT INTO nonces (key, nonce, at) VALUES (?, ?, ?)", key, nonce, now);
    this.sql.exec("UPDATE radios SET last_pair = ? WHERE ref = ?", now, row.ref);

    // A Radio that follows a Person (signed in, #321, or linked, #340) is paired with or
    // without Channels: a Pairing code would give it Channels of its own (docs/protocol.md
    // "Following a Person").
    if (row.state === PAIRED && (row.person !== null || this.liveChannels(row).length > 0)) return { status: 200, body: { state: "paired", name: row.name! } };
    // Waiting: the same code while it's live, so a polling Radio's screen doesn't change.
    let { code, expires } = row;
    if (code === null || expires === null || expires <= now) {
      code = this.newCode(now);
      expires = now + CODE_MS;
      this.sql.exec("UPDATE radios SET code = ?, expires = ? WHERE ref = ?", code, expires, row.ref);
    }
    return { status: 200, body: { state: "waiting", code, expires, qr: ADD_URL + code } };
  }

  /**
   * A new key from the address `ip` (hashed), for /radio/pair and /radio/sign-in together:
   * counted, and null; or, past 10 in the hour, the seconds to wait, counting nothing.
   */
  newKeyFrom(ip: string, now: number = this.now()): number | null {
    const hits = this.sql.exec<{ n: number; first: number | null }>("SELECT COUNT(*) AS n, MIN(at) AS first FROM registrations WHERE ip = ? AND at > ?", ip, now - FORGET_MS).one();
    if (hits.n >= KEYS_PER_HOUR) return Math.max(1, Math.ceil((hits.first! + FORGET_MS - now) / 1000));
    this.sql.exec("INSERT INTO registrations (ip, at) VALUES (?, ?)", ip, now);
    return null;
  }

  /**
   * Steps 4 and 5 of RFC 0003 for every signed route but /radio/pair: what the key is,
   * then the nonce. Nonces are kept only for paired keys, so unknown keys cost nothing.
   */
  admit(key: string, nonce: string): { radio: PairedRadio; person: string | null } | { status: 401 | 403 | 410; error: string } {
    const now = this.now();
    this.tidy(now);
    const row = this.byKey(key);
    if (!row || row.state === WAITING) return { status: 403, error: "Not paired" };
    if (row.state === REMOVED) return { status: 410, error: "Removed" };
    if (this.sql.exec("SELECT 1 FROM nonces WHERE key = ? AND nonce = ?", key, nonce).toArray().length) return { status: 401, error: "Replayed" };
    this.sql.exec("INSERT INTO nonces (key, nonce, at) VALUES (?, ?, ?)", key, nonce, now);
    // The Person it belongs to (#320): signed in for them, or linked to them (#340).
    return { radio: this.asPaired(row), person: row.person };
  }

  /**
   * The RadioStore seam (#280): whole records, read and written inside the Account, so an
   * edit and its entry in the record of changes are one step. Saving a record as removed
   * refuses its key with 410 from then on, as remove() does.
   */
  store(): RadioStore {
    return {
      byRef: (ref) => {
        const row = this.byRef(ref);
        return row && this.asRecord(row);
      },
      byName: (name) => {
        const row = this.sql.exec<Row>("SELECT * FROM radios WHERE name = ? AND state = ?", name, PAIRED).toArray()[0];
        return row && this.asRecord(row);
      },
      save: (radio) => {
        const gone = radio.state === REMOVED;
        this.sql.exec(
          "UPDATE radios SET name = ?, channels = ?, state = ?, person = ? WHERE ref = ?",
          gone ? null : radio.name,
          JSON.stringify(gone ? [] : radio.channels),
          radio.state,
          gone ? null : (radio.person?.toLowerCase() ?? null),
          radio.ref,
        );
        if (gone) {
          this.sql.exec("DELETE FROM nonces WHERE key = ?", radio.key);
          this.sql.exec("DELETE FROM push_tokens WHERE radio = ?", radio.ref);
        }
      },
      paired: () => this.sql.exec<Row>("SELECT * FROM radios WHERE state = ? ORDER BY name", PAIRED).toArray().map((r) => this.asRecord(r)),
    };
  }

  /** What a live code belongs to, so the Portal can show it before the Admin names the Radio. */
  peek(typed: string, pairedOnly = false): CodeEntry | "bad code" | "no code" {
    const row = this.byCode(typed, pairedOnly);
    if (typeof row === "string") return row;
    return { model: row.model, name: row.name, registered: new Date(row.registered).toISOString() };
  }

  /**
   * An Admin adds the Radio a live code belongs to, with a name and Channels in order.
   * A paired Radio with no Channels is updated rather than added again. `pairedOnly`: only
   * such a Radio, as in an Account, where a key waits in the directory instead (#334).
   */
  claim(typed: string, name: string, channels: string[], admin: string, pairedOnly = false): RadioEntry | Refused {
    const row = this.byCode(typed, pairedOnly);
    if (typeof row === "string") return row;
    const unfit = this.checkClaim(name, channels, row.ref);
    if (unfit !== null) return unfit;
    const now = this.now();
    // Added again by its code with Channels of its own, it no longer follows a Person (#340): that is its own entry.
    if (row.person !== null) this.record(admin, "unlinked Radio", { ref: row.ref, name: row.name ?? name, person: row.person });
    this.sql.exec(
      "UPDATE radios SET state = ?, name = ?, channels = ?, code = NULL, expires = NULL, added_by = ?, added_at = ?, person = NULL WHERE ref = ?",
      PAIRED,
      name,
      JSON.stringify(channels),
      admin,
      now,
      row.ref,
    );
    this.record(admin, "added Radio", { ref: row.ref, name });
    return this.entry(this.byRef(row.ref)!);
  }

  /** Why a Radio (other than `ref`) can't be added with this name and these Channels, or null if it can. */
  checkClaim(name: string, channels: string[], ref = ""): "bad name" | "taken" | "bad channels" | null {
    if (!validName(name)) return "bad name";
    if (this.nameTaken(name, ref)) return "taken";
    const live = new Set(this.sql.exec<{ ref: string }>("SELECT ref FROM channels WHERE archived = 0").toArray().map((c) => c.ref));
    if (channels.length === 0 || new Set(channels).size !== channels.length || !channels.every((c) => live.has(c))) return "bad channels";
    return null;
  }

  /**
   * The waiting key a live code belongs to, taken out of this store with its nonces, for
   * the Account an Admin adds it to (#334): the directory's side of a claim.
   */
  take(typed: string): Waiting | "bad code" | "no code" {
    const row = this.byCode(typed);
    return typeof row === "string" ? row : this.takeRow(row);
  }

  /** The key `key`, if it waits for an Admin, taken out of this store as take() does: for a Radio that signs in instead (#320). */
  takeKey(key: string): Waiting | null {
    const row = this.byKey(key);
    return row?.state === WAITING ? this.takeRow(row) : null;
  }

  private takeRow(row: Row): Waiting {
    const nonces = this.sql.exec<{ nonce: string; at: number }>("SELECT nonce, at FROM nonces WHERE key = ?", row.key).toArray().map((n) => ({ nonce: n.nonce, at: n.at }));
    this.sql.exec("DELETE FROM nonces WHERE key = ?", row.key);
    this.sql.exec("DELETE FROM radios WHERE ref = ?", row.ref);
    return { ref: row.ref, key: row.key, model: row.model, code: row.code, expires: row.expires, registered: row.registered, lastPair: row.last_pair, nonces };
  }

  /** Puts back a waiting key that take() handed out, when the Account refused it after all. A key that never waited (#320) isn't put anywhere. */
  restore(w: Waiting): void {
    if (w.code === null) return;
    this.sql.exec(
      "INSERT OR IGNORE INTO radios (ref, key, model, state, code, expires, registered, last_pair) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      w.ref,
      w.key,
      w.model,
      WAITING,
      w.code,
      w.expires,
      w.registered,
      w.lastPair,
    );
    for (const n of w.nonces) this.sql.exec("INSERT OR IGNORE INTO nonces (key, nonce, at) VALUES (?, ?, ?)", w.key, n.nonce, n.at);
  }

  /**
   * An Admin adds a waiting key the directory handed over (take()), with a name and
   * Channels in order: the Account's side of a claim. Its ref, model and seen nonces come with it.
   */
  adopt(w: Waiting, name: string, channels: string[], admin: string): RadioEntry | Refused {
    const unfit = this.checkClaim(name, channels, w.ref);
    if (unfit !== null) return unfit;
    if (this.byKey(w.key) || this.byRef(w.ref)) return "no code"; // not a key this Account has seen
    this.insert(w, name, channels, admin, null);
    this.record(admin, "added Radio", { ref: w.ref, name });
    return this.entry(this.byRef(w.ref)!);
  }

  /**
   * A key the directory handed over for `person` (Directory.signIn), added as a paired Radio
   * signed in for them (#320): named `name`, a Member name free in the Account, it follows
   * their Channels live, as a Radio linked to them does (#340), and has none of its own.
   * One `signed in Radio` entry, by the Person. The caller checks they're in the Account.
   */
  signIn(w: Waiting, name: string | null, person: string): RadioEntry | "bad name" | "taken" | "in an Account" {
    name ??= this.freeName(w.model, w.ref);
    if (!validName(name)) return "bad name";
    if (this.nameTaken(name, w.ref)) return "taken";
    if (this.byKey(w.key) || this.byRef(w.ref)) return "in an Account";
    person = person.toLowerCase();
    this.insert(w, name, [], person, person);
    this.record(person, "signed in Radio", { ref: w.ref, name, person });
    return this.entry(this.byRef(w.ref)!);
  }

  /** Adds a key handed over by the directory as a paired Radio, with its ref, model and seen nonces. */
  private insert(w: Waiting, name: string, channels: string[], by: string, person: string | null): void {
    this.sql.exec(
      "INSERT INTO radios (ref, key, model, name, channels, state, registered, last_pair, added_by, added_at, person) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      w.ref,
      w.key,
      w.model,
      name,
      JSON.stringify(channels),
      PAIRED,
      w.registered,
      w.lastPair,
      by,
      this.now(),
      person,
    );
    for (const n of w.nonces) this.sql.exec("INSERT OR IGNORE INTO nonces (key, nonce, at) VALUES (?, ?, ?)", w.key, n.nonce, n.at);
  }

  /** The Radio with the key `key` in this store, in any state, by its ref and what it is now; or null. */
  ofKey(key: string): { ref: string; state: RadioRecord["state"]; person: string | null } | null {
    const row = this.byKey(key);
    return row ? { ref: row.ref, state: row.state as RadioRecord["state"], person: row.person } : null;
  }

  /** The keys of the Radios with these refs, in any state: for the directory's index of their Persons (#320). */
  keysOf(refs: string[]): string[] {
    return refs.map((ref) => this.byRef(ref)?.key).filter((k): k is string => k !== undefined);
  }

  /** The key of every Radio that isn't waiting: paired, or removed and refused. */
  keys(): string[] {
    return this.sql.exec<{ key: string }>("SELECT key FROM radios WHERE state != ?", WAITING).toArray().map((r) => r.key);
  }

  /** Every paired Radio, by name, with its Channels in order. */
  list(): RadioEntry[] {
    return this.sql.exec<Row>("SELECT * FROM radios WHERE state = ? ORDER BY name", PAIRED).toArray().map((r) => this.entry(r));
  }

  /** Removes a paired Radio: its key is refused for good from now. */
  remove(ref: string, admin: string): true | "unknown" {
    const row = this.byRef(ref);
    if (!row || row.state !== PAIRED) return "unknown";
    this.drop(row, admin, "removed Radio");
    return true;
  }

  /** The paired Radios linked to `person` (#339), by name. */
  of(person: string): RadioEntry[] {
    return this.linkedTo(person).map((r) => this.entry(r));
  }

  /**
   * Removes every paired Radio linked to `person`, as `admin` removes the Person from the
   * Account (#339): one `removed Radio` entry each, naming the Person. Their refs.
   */
  removeOf(person: string, admin: string): string[] {
    const rows = this.linkedTo(person);
    for (const row of rows) this.drop(row, admin, "removed Radio");
    return rows.map((r) => r.ref);
  }

  /** `person` signs out one of their own Radios (#339): removed as remove() does, with a `signed out Radio` entry. */
  signOut(ref: string, person: string): true | "unknown" {
    const row = this.byRef(ref);
    if (!row || row.state !== PAIRED || row.person !== person.toLowerCase()) return "unknown";
    this.drop(row, person.toLowerCase(), "signed out Radio");
    return true;
  }

  private linkedTo(person: string): Row[] {
    return this.sql.exec<Row>("SELECT * FROM radios WHERE state = ? AND person = ? ORDER BY name", PAIRED, person.toLowerCase()).toArray();
  }

  /** Refuses a paired Radio's key for good, with one entry by `by` (an Admin, or the Person signing it out), naming its Person if it has one. */
  private drop(row: Row, by: string, action: "removed Radio" | "signed out Radio"): void {
    this.sql.exec("UPDATE radios SET state = ?, name = NULL, channels = '[]', code = NULL, expires = NULL, person = NULL WHERE ref = ?", REMOVED, row.ref);
    this.sql.exec("DELETE FROM nonces WHERE key = ?", row.key);
    this.sql.exec("DELETE FROM push_tokens WHERE radio = ?", row.ref);
    this.record(by, action, { ref: row.ref, name: row.name!, ...(row.person !== null && { person: row.person }) });
  }

  /**
   * An Admin's change to a paired Radio (#280): a new name (a Member name, free among the
   * Account's Radios), or the Channels it is on. The Channels given are Channels in use,
   * each once, and may be none; they are kept in the Account's order, which is the order
   * on the Radio (RFC 0004). An archived Channel it was on stays on it, for when the
   * Channel is brought back. One entry in the record of changes, or none if nothing changed.
   */
  edit(ref: string, change: RadioEdit, admin: string): RadioEntry | Refused {
    const row = this.byRef(ref);
    if (!row || row.state !== PAIRED) return "unknown";
    if ("name" in change) {
      if (!validName(change.name)) return "bad name";
      if (change.name === row.name) return this.entry(row);
      if (this.nameTaken(change.name, ref)) return "taken";
      this.sql.exec("UPDATE radios SET name = ? WHERE ref = ?", change.name, ref);
      this.record(admin, "renamed Radio", { ref, name: change.name, from: row.name! });
      return this.entry(this.byRef(ref)!);
    }
    if (row.person !== null) return "linked";
    const all = this.sql.exec<{ ref: string; name: string; archived: number }>("SELECT ref, name, archived FROM channels ORDER BY position").toArray();
    const wanted = new Set(change.channels);
    if (wanted.size !== change.channels.length || ![...wanted].every((c) => all.some((a) => a.ref === c && a.archived === 0))) return "bad channels";
    const was = new Set(this.liveChannels(row).map((c) => c.ref));
    const now = all.filter((c) => wanted.has(c.ref));
    if (now.length === was.size && now.every((c) => was.has(c.ref))) return this.entry(row);
    const had = new Set(JSON.parse(row.channels) as string[]);
    const kept = all.filter((c) => wanted.has(c.ref) || (c.archived !== 0 && had.has(c.ref))).map((c) => c.ref);
    this.sql.exec("UPDATE radios SET channels = ? WHERE ref = ?", JSON.stringify(kept), ref);
    this.record(admin, "changed Radio Channels", { ref, name: row.name!, order: now.map((c) => c.name) });
    return this.entry(this.byRef(ref)!);
  }

  /** A Channel's Members (#280): the paired Radios with it, by name. */
  members(channelRef: string): MemberEntry[] {
    return this.sql
      .exec<Row>("SELECT * FROM radios WHERE state = ? ORDER BY name", PAIRED)
      .toArray()
      .filter((r) => this.channelRefs(r).includes(channelRef))
      .map((r) => ({ ref: r.ref, name: r.name!, model: r.model, person: r.person }));
  }

  /** Whether the paired Radio `ref` follows a Person's Channels (#340): "unknown" for no such paired Radio. */
  personOf(ref: string): string | null | "unknown" {
    const row = this.byRef(ref);
    return row && row.state === PAIRED ? row.person : "unknown";
  }

  /**
   * Links a paired Radio to `person` (#340): from now on its Channels are theirs, live. Its
   * own Channels are kept, unused, until it is unlinked. One `linked Radio` entry, with
   * `order` the names of the Channels the Person was given with it (the caller gave them).
   * #320's Radio signed in for a Person is the same link.
   */
  link(ref: string, person: string, by: string, gave: string[]): RadioEntry | "unknown" {
    const row = this.byRef(ref);
    if (!row || row.state !== PAIRED) return "unknown";
    this.sql.exec("UPDATE radios SET person = ? WHERE ref = ?", person.toLowerCase(), ref);
    this.record(by, "linked Radio", { ref, name: row.name!, person: person.toLowerCase(), order: gave });
    return this.entry(this.byRef(ref)!);
  }

  /**
   * Unlinks a paired Radio from its Person (#340): it keeps the Channels it had from them,
   * as its own, so its list doesn't change. One `unlinked Radio` entry.
   */
  unlink(ref: string, by: string): RadioEntry | "unknown" | "not linked" {
    const row = this.byRef(ref);
    if (!row || row.state !== PAIRED) return "unknown";
    if (row.person === null) return "not linked";
    this.sql.exec("UPDATE radios SET channels = ?, person = NULL WHERE ref = ?", JSON.stringify(this.channelRefs(row)), ref);
    this.record(by, "unlinked Radio", { ref, name: row.name!, person: row.person });
    return this.entry(this.byRef(ref)!);
  }

  /** The refs of a paired Radio's Channels in use, or "unknown" for no such paired Radio. */
  channelsOf(ref: string): string[] | "unknown" {
    const row = this.byRef(ref);
    return row && row.state === PAIRED ? this.liveChannels(row).map((c) => c.ref) : "unknown";
  }

  /**
   * The paired Radio `ref` registers its Push token (#312, RFC 0005), replacing any it had,
   * whatever its kind, env or Channel; or, with null, clears it. "no channel" if the
   * token's `ref` isn't on the Radio's list now; "unknown" for no such paired Radio.
   */
  setPush(ref: string, push: PushToken | null): "registered" | "cleared" | "no channel" | "unknown" {
    const row = this.byRef(ref);
    if (!row || row.state !== PAIRED) return "unknown";
    if (push === null) {
      this.sql.exec("DELETE FROM push_tokens WHERE radio = ?", ref);
      return "cleared";
    }
    if (!this.liveChannels(row).some((c) => c.ref === push.ref)) return "no channel";
    this.sql.exec("INSERT OR REPLACE INTO push_tokens (radio, kind, token, env, ref) VALUES (?, ?, ?, ?, ?)", ref, push.kind, push.token, push.env, push.ref);
    return "registered";
  }

  /** Every Push token kept, by Radio. */
  pushTokens(): KeptPush[] {
    this.prunePush();
    return this.sql.exec<PushRow>("SELECT * FROM push_tokens ORDER BY radio").toArray().map(asPush);
  }

  /** The Push tokens registered for the Channel `channelRef`, but not those of the Radios `except` (on it now). */
  pushFor(channelRef: string, except: string[]): KeptPush[] {
    this.prunePush();
    const on = new Set(except);
    return this.sql.exec<PushRow>("SELECT * FROM push_tokens WHERE ref = ? ORDER BY radio", channelRef).toArray().filter((r) => !on.has(r.radio)).map(asPush);
  }

  /** Forgets the Radio `ref`'s Push token if it is still `token`: APNs refused it, and a new one registered since is kept. */
  forgetPush(ref: string, token: string): void {
    this.sql.exec("DELETE FROM push_tokens WHERE radio = ? AND token = ?", ref, token);
  }

  /**
   * Forgets every Push token whose Channel has left its Radio's list (taken off it,
   * unlinked, archived or deleted), or whose Radio is no longer paired (RFC 0005). The
   * Account calls it after each change an Admin makes, so a Channel that comes back
   * doesn't bring the token back with it.
   */
  prunePush(): void {
    for (const t of this.sql.exec<PushRow>("SELECT * FROM push_tokens").toArray()) {
      const row = this.byRef(t.radio);
      if (!row || row.state !== PAIRED || !this.liveChannels(row).some((c) => c.ref === t.ref)) this.sql.exec("DELETE FROM push_tokens WHERE radio = ?", t.radio);
    }
  }

  /** Forgets every waiting key, for an Admin who thinks someone is filling the list. How many it forgot. */
  forgetWaiting(): number {
    return this.sql.exec("DELETE FROM radios WHERE state = ? RETURNING ref", WAITING).toArray().length;
  }

  /** Takes a deleted Channel off every Radio, and forgets the Push tokens for it. */
  dropChannel(channelRef: string): void {
    this.sql.exec("DELETE FROM push_tokens WHERE ref = ?", channelRef);
    for (const r of this.sql.exec<Row>("SELECT * FROM radios WHERE channels LIKE ?", `%${channelRef}%`).toArray()) {
      const kept = (JSON.parse(r.channels) as string[]).filter((c) => c !== channelRef);
      this.sql.exec("UPDATE radios SET channels = ? WHERE ref = ?", JSON.stringify(kept), r.ref);
    }
  }

  /** A Radio's Channels that are still in use, in its order: an archived Channel is off every Radio. */
  private liveChannels(row: Row): { ref: string; name: string }[] {
    const names = new Map(this.sql.exec<{ ref: string; name: string }>("SELECT ref, name FROM channels WHERE archived = 0").toArray().map((c) => [c.ref, c.name]));
    return this.channelRefs(row).filter((c) => names.has(c)).map((ref) => ({ ref, name: names.get(ref)! }));
  }

  /**
   * A Radio's Channels' refs: its own, or, linked to a Person (#340), theirs, live, in the
   * Account's order. A Person with no role has the Channels they were given; an Owner or
   * Admin has every one in use (an archived one isn't theirs to keep through an unlink).
   * Only an Account's store has Persons: a waiting key is never linked.
   */
  private channelRefs(row: Row): string[] {
    if (row.person === null) return JSON.parse(row.channels) as string[];
    const role = this.sql.exec<{ role: string }>("SELECT role FROM people WHERE who = ?", row.person).toArray()[0]?.role;
    if (role === undefined) return [];
    const q =
      role === "none"
        ? this.sql.exec<{ ref: string }>("SELECT c.ref FROM person_channels p JOIN channels c ON c.ref = p.ref WHERE p.who = ? ORDER BY c.position", row.person)
        : this.sql.exec<{ ref: string }>("SELECT ref FROM channels WHERE archived = 0 ORDER BY position");
    return q.toArray().map((r) => r.ref);
  }

  private asPaired(r: Row): PairedRadio {
    return { ref: r.ref, key: r.key, name: r.name ?? "", channels: this.liveChannels(r).map((c) => c.ref) };
  }

  private asRecord(r: Row): RadioRecord {
    return { ...this.asPaired(r), state: r.state as RadioRecord["state"], ...(r.model !== null && { model: r.model }), ...(r.person !== null && { person: r.person }) };
  }

  private entry(r: Row): RadioEntry {
    return { ref: r.ref, name: r.name!, model: r.model, channels: this.liveChannels(r), addedBy: r.added_by!, addedAt: new Date(r.added_at!).toISOString(), person: r.person };
  }

  /** The Radio a live code belongs to. The code as typed: either case, spaces or hyphens anywhere. */
  private byCode(typed: string, pairedOnly = false): Row | "bad code" | "no code" {
    const code = typed.toUpperCase().replace(/[\s-]/g, "");
    if (!CODE_RE.test(code)) return "bad code";
    const [a, b] = pairedOnly ? [PAIRED, PAIRED] : [WAITING, PAIRED];
    const row = this.sql.exec<Row>("SELECT * FROM radios WHERE code = ? AND expires > ? AND state IN (?, ?)", code, this.now(), a, b).toArray()[0];
    return row ?? "no code";
  }

  /** A code no live code has. */
  private newCode(now: number): string {
    for (;;) {
      // Bytes from 240 up are thrown away, so each of the 30 characters is equally likely.
      const fair = [...crypto.getRandomValues(new Uint8Array(16))].filter((b) => b < 240);
      if (fair.length < 6) continue;
      const code = fair.slice(0, 6).map((b) => CODE_ALPHABET[b % 30]).join("");
      if (!this.sql.exec("SELECT 1 FROM radios WHERE code = ? AND expires > ?", code, now).toArray().length) return code;
    }
  }

  /** Forgets old nonces, old registrations, and waiting keys whose last code expired an hour ago. */
  private tidy(now: number): void {
    this.sql.exec("DELETE FROM nonces WHERE at < ?", now - NONCE_MS);
    this.sql.exec("DELETE FROM registrations WHERE at < ?", now - FORGET_MS);
    this.sql.exec("DELETE FROM radios WHERE state = ? AND expires < ?", WAITING, now - FORGET_MS);
  }

  /**
   * A Member name free in the Account for a Radio that asked for none (docs/protocol.md
   * "Signing In"): its model, or "Radio", then with " 2", " 3" until it is free. Never from
   * the Person's email, which every Member would hear; a Person has no other name here.
   */
  private freeName(model: string | null, ref: string): string {
    const base = model !== null && validName(model) ? model : "Radio";
    for (let n = 1; ; n++) {
      const end = n === 1 ? "" : ` ${n}`;
      const name = [...base].slice(0, 32 - end.length).join("") + end;
      if (!this.nameTaken(name, ref)) return name;
    }
  }

  /** Whether a paired Radio other than `ref` has the name: a Member name is unique in the Account. */
  private nameTaken(name: string, ref: string): boolean {
    return this.sql.exec("SELECT 1 FROM radios WHERE name = ? AND state = ? AND ref != ?", name, PAIRED, ref).toArray().length > 0;
  }

  private byKey(key: string): Row | undefined {
    return this.sql.exec<Row>("SELECT * FROM radios WHERE key = ?", key).toArray()[0];
  }

  private byRef(ref: string): Row | undefined {
    return this.sql.exec<Row>("SELECT * FROM radios WHERE ref = ?", ref).toArray()[0];
  }
}

/** An opaque reference: 128 random bits as 32 hex digits. */
export function newRef(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
