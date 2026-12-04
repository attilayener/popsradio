// The Account's Radios (#206, RFC 0003): each Radio's public key, its Pairing code while
// it waits, and once an Admin adds it, its name and Channels. It lives in the Account's
// Durable Object, beside the Channels, so a Radio's Channels are always the Account's.
//
// The signature and the clock are checked before this (src/signed.ts). Here are the
// steps that need state: what the key is (unknown, waiting, paired or removed), whether
// its nonce was seen, the limits, and the Admin's claim.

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

/** A paired Radio as the Portal lists it. */
export interface RadioEntry {
  ref: string;
  name: string;
  model: string | null;
  channels: { ref: string; name: string }[];
  addedBy: string;
  addedAt: string; // ISO time
}

/** What a live Pairing code belongs to, for the Portal to show before the Admin names it. */
export interface CodeEntry {
  model: string | null;
  name: string | null; // a paired Radio with no Channels has one
  registered: string; // ISO time
}

/** Why an Admin's claim or removal was refused. */
export type Refused = "bad code" | "no code" | "bad name" | "taken" | "bad channels" | "unknown";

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
  [k: string]: SqlStorageValue;
}

/** The SQL a Durable Object has, as much of it as this uses. */
export interface Sql {
  exec<T extends Record<string, SqlStorageValue>>(query: string, ...bindings: SqlStorageValue[]): { toArray(): T[]; one(): T };
}

/** What the Account records when an Admin adds or removes a Radio. */
export type Recorder = (admin: string, action: "added Radio" | "removed Radio", c: { ref: string; name: string }) => void;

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
    sql.exec("CREATE TABLE IF NOT EXISTS nonces (key TEXT NOT NULL, nonce TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (key, nonce))");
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
    if (row?.state === REMOVED) return { status: 410, body: { error: "removed" } };
    if (!row) {
      const hits = this.sql.exec<{ n: number; first: number | null }>("SELECT COUNT(*) AS n, MIN(at) AS first FROM registrations WHERE ip = ?", ip).one();
      if (hits.n >= KEYS_PER_HOUR) return { status: 429, body: { error: "too many new keys" }, retryAfter: Math.ceil((hits.first! + FORGET_MS - now) / 1000) };
      // A full waiting list forgets its oldest key, so filling it can't stop pairing.
      const waiting = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM radios WHERE state = ?", WAITING).one().n;
      if (waiting >= MOST_WAITING) {
        this.sql.exec("DELETE FROM radios WHERE ref IN (SELECT ref FROM radios WHERE state = ? ORDER BY registered LIMIT ?)", WAITING, waiting - MOST_WAITING + 1);
      }
      this.sql.exec("INSERT INTO registrations (ip, at) VALUES (?, ?)", ip, now);
      this.sql.exec("INSERT INTO radios (ref, key, model, state, registered, last_pair) VALUES (?, ?, ?, ?, ?, 0)", newRef(), key, model, WAITING, now);
      row = this.byKey(key)!;
    } else {
      if (this.sql.exec("SELECT 1 FROM nonces WHERE key = ? AND nonce = ?", key, nonce).toArray().length) return { status: 401, body: { error: "replayed" } };
      if (now - row.last_pair < POLL_MS) return { status: 429, body: { error: "too often" }, retryAfter: Math.ceil((row.last_pair + POLL_MS - now) / 1000) };
    }
    this.sql.exec("INSERT INTO nonces (key, nonce, at) VALUES (?, ?, ?)", key, nonce, now);
    this.sql.exec("UPDATE radios SET last_pair = ? WHERE ref = ?", now, row.ref);

    if (row.state === PAIRED && this.liveChannels(row).length > 0) return { status: 200, body: { state: "paired", name: row.name! } };
    // Waiting: the same code while it's live, so a polling Radio's screen doesn't change.
    let { code, expires } = row;
    if (code === null || expires === null || expires <= now) {
      code = this.newCode(now);
      expires = now + CODE_MS;
      this.sql.exec("UPDATE radios SET code = ?, expires = ? WHERE ref = ?", code, expires, row.ref);
    }
    return { status: 200, body: { state: "waiting", code, expires, qr: ADD_URL + code } };
  }

  /** What a live code belongs to, so the Portal can show it before the Admin names the Radio. */
  peek(typed: string): CodeEntry | "bad code" | "no code" {
    const row = this.byCode(typed);
    if (typeof row === "string") return row;
    return { model: row.model, name: row.name, registered: new Date(row.registered).toISOString() };
  }

  /**
   * An Admin adds the Radio a live code belongs to, with a name and Channels in order.
   * A paired Radio with no Channels is updated rather than added again.
   */
  claim(typed: string, name: string, channels: string[], admin: string): RadioEntry | Refused {
    const row = this.byCode(typed);
    if (typeof row === "string") return row;
    if (!validName(name)) return "bad name";
    if (this.sql.exec("SELECT 1 FROM radios WHERE name = ? AND state = ? AND ref != ?", name, PAIRED, row.ref).toArray().length) return "taken";
    const live = new Set(this.sql.exec<{ ref: string }>("SELECT ref FROM channels WHERE archived = 0").toArray().map((c) => c.ref));
    if (channels.length === 0 || new Set(channels).size !== channels.length || !channels.every((c) => live.has(c))) return "bad channels";
    const now = this.now();
    this.sql.exec(
      "UPDATE radios SET state = ?, name = ?, channels = ?, code = NULL, expires = NULL, added_by = ?, added_at = ? WHERE ref = ?",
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

  /** Every paired Radio, by name, with its Channels in order. */
  list(): RadioEntry[] {
    return this.sql.exec<Row>("SELECT * FROM radios WHERE state = ? ORDER BY name", PAIRED).toArray().map((r) => this.entry(r));
  }

  /** Removes a paired Radio: its key is refused for good from now. */
  remove(ref: string, admin: string): true | "unknown" {
    const row = this.byRef(ref);
    if (!row || row.state !== PAIRED) return "unknown";
    this.sql.exec("UPDATE radios SET state = ?, name = NULL, channels = '[]', code = NULL, expires = NULL WHERE ref = ?", REMOVED, ref);
    this.sql.exec("DELETE FROM nonces WHERE key = ?", row.key);
    this.record(admin, "removed Radio", { ref, name: row.name! });
    return true;
  }

  /** Forgets every waiting key, for an Admin who thinks someone is filling the list. How many it forgot. */
  forgetWaiting(): number {
    return this.sql.exec("DELETE FROM radios WHERE state = ? RETURNING ref", WAITING).toArray().length;
  }

  /** Takes a deleted Channel off every Radio. */
  dropChannel(channelRef: string): void {
    for (const r of this.sql.exec<Row>("SELECT * FROM radios WHERE channels LIKE ?", `%${channelRef}%`).toArray()) {
      const kept = (JSON.parse(r.channels) as string[]).filter((c) => c !== channelRef);
      this.sql.exec("UPDATE radios SET channels = ? WHERE ref = ?", JSON.stringify(kept), r.ref);
    }
  }

  /** A Radio's Channels that are still in use, in its order: an archived Channel is off every Radio. */
  private liveChannels(row: Row): { ref: string; name: string }[] {
    const names = new Map(this.sql.exec<{ ref: string; name: string }>("SELECT ref, name FROM channels WHERE archived = 0").toArray().map((c) => [c.ref, c.name]));
    return (JSON.parse(row.channels) as string[]).filter((c) => names.has(c)).map((ref) => ({ ref, name: names.get(ref)! }));
  }

  private entry(r: Row): RadioEntry {
    return { ref: r.ref, name: r.name!, model: r.model, channels: this.liveChannels(r), addedBy: r.added_by!, addedAt: new Date(r.added_at!).toISOString() };
  }

  /** The Radio a live code belongs to. The code as typed: either case, spaces or hyphens anywhere. */
  private byCode(typed: string): Row | "bad code" | "no code" {
    const code = typed.toUpperCase().replace(/[\s-]/g, "");
    if (!CODE_RE.test(code)) return "bad code";
    const row = this.sql.exec<Row>("SELECT * FROM radios WHERE code = ? AND expires > ? AND state != ?", code, this.now(), REMOVED).toArray()[0];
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

  private byKey(key: string): Row | undefined {
    return this.sql.exec<Row>("SELECT * FROM radios WHERE key = ?", key).toArray()[0];
  }

  private byRef(ref: string): Row | undefined {
    return this.sql.exec<Row>("SELECT * FROM radios WHERE ref = ?", ref).toArray()[0];
  }
}

/** An opaque reference: 128 random bits as 32 hex digits. */
function newRef(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
