// The service-wide directory (#334, spec #327, ADR 0002): a small index outside every
// Account that says which Account a request is for. One Durable Object, `Directory`
// from the name "directory", with SQLite tables:
//
//   accounts    every Account's id, and when the directory first had it. While an Owner is
//               deleting it (#345), when that started and who started it; once it is erased,
//               when. An erased Account's row is all that is left of it
//   persons     a Person (email, lower case; or `service:<client id>`) → each Account they're in, and their role
//   radio_keys  a paired Radio's key → its Account, and the Person it belongs to, if any.
//               An Admin adding a Radio writes it (#206), as does a Person signing in on
//               one (#320). Its Person is an index of the register's link (#339, #340):
//               linking, unlinking, removing and signing out update it after the register
//   radios, nonces, registrations
//               keys waiting for an Admin (RFC 0003), which are in no Account yet: each
//               one's Pairing code, and the limits on registering (src/radios.ts)
//   invites     every Invite (#338): its target Account, the email it is for, the role
//               and Channels (by ref) it gives, who made it, and when it was made,
//               expires, and was used or revoked. An Invite to start a new Account (#333)
//               has no target Account, and names the Application it came from
//   applications
//               every beta Application (#331, spec #327 "Beta Applications"): its id, when
//               it was made, its status and when that last changed, its country (to filter
//               by), its withdraw link's token as SHA-256 only, and what the applicant said
//   steward_record
//               the Steward record (#331, ADR 0002): who did what to which Application, and
//               when. By an Application's id only, so it keeps nothing of an applicant's
//               once their Application is erased. Separate from every Account's record.
//               Also a Steward setting an Account's quota (#342), and suspending or
//               restoring one (#343), by the Account's id; and an applicant joining
//               (#336), naming the Account they started
//   beta_notes  each Steward's private notes on an Application (#332), erased with it
//   beta_tries, beta_salt
//               when each sender tried to apply, for the rate limit, by their IP address's
//               SHA-256 with a random salt that changes every hour, when the tries go too.
//               The only thing a refused Application leaves (#331)
//
// It never holds Channels, Transcripts or a paired Radio's details: those stay in the
// Account's own register (src/account.ts). An Invite names its Channels by ref only.
// Applications are here, outside every Account (#331). The Stewards are the STEWARDS var
// (src/identity.ts).
//
// A key waits here until an Admin types its code in the Portal; then the directory hands
// it to the Account the Admin is acting in, which keeps the Radio's name and Channels,
// and from then on the key reaches that Account and no other. A removed Radio's key stays
// in radio_keys, so its Account goes on refusing it (410).
//
// Invites are here, not in the Account's register, because a link is opened with no
// Account in hand, and because an Invite to start a new Account (#333) has no Account
// yet: such an Invite's `account` is null, and it names its Application (#333). Accepting
// one (#336) uses it here first, once only; then the Worker makes the new Account's
// register; then joined() names the Account here, with its Owner, and the Application is
// joined. If making the Account fails, the Invite is handed back unused. A Steward makes
// one from an approved Application, which is then invited; resending gives it a new link,
// so the old one dies; revoking it, or the applicant withdrawing, puts an end to it, and a
// revoked one's Application is approved again. The link's token is kept only as its
// SHA-256, so the directory can find an Invite from its link but nothing here can rebuild one. An Invite's entries in the record of changes
// are its Account's (src/account.ts).
//
// An Account's id is its register's Durable Object id, so `idFromString(id)` reaches
// it. The first Account is today's one Account (spec #327, "Today's Account"): its id
// is the id of the object it has always had, `idFromName("account")`, so its Channels,
// record of changes and the Channels' objects (with their Transcripts) are not copied
// or moved. The directory adds it the first time it is asked anything, after the
// register has taken its region and Owners (Account.moveIn, once only, which writes the
// one `moved in` entry). Owners named in the config later are added once each, so one
// an Owner removes later (#337) stays removed.
//
// An Account an Owner deleted (#345, spec #327 "Deleting an Account") is erased 30 days on:
// every Channel's object erases its Transcripts and state, then the register erases
// everything it holds, then the directory forgets its Persons, Radio keys and Invites, and
// keeps only the row in `accounts`, with one `erased` entry by `service` in the Steward
// record. Its Radios' keys are then in no Account, so they get the protocol's 403 `Not
// paired` and may register again. An alarm erases it on time; every lookup here erases any
// that is due first too, so none is reached after its time if the alarm is late.

import { DurableObject } from "cloudflare:workers";
import type { Deletion, Role } from "./account.ts";
import { Radios, newRef, type CodeEntry, type PairAnswer, type Waiting } from "./radios.ts";
import { INVITE_MS, ERASE_MS, DELETE_MS, now } from "./clock.ts";
import { hashOf, newToken } from "./random.ts";
import type { Answers, Application, ApplicationAction, Note, RecordEntry, Status, Summary } from "./beta.ts";
import { accessGroupOf, stewardEmails } from "./access-group.ts";

/** A burst of changes within this long is one sync of the Access group (#490). */
const ACCESS_DEBOUNCE_MS = 5000;
/** After a failed sync, the first retry is this long on, doubling each time, to ACCESS_RETRY_MAX_MS. */
const ACCESS_RETRY_MS = 60_000;
const ACCESS_RETRY_MAX_MS = 60 * 60 * 1000;
/** Said once per instance when the Access group's sync is off (#490). */
let toldAccessOff = false;

/** The Access group sync's status, for the Portal (#490, #491). Never the token or anyone's email. */
export interface AccessStatus {
  /** False with no token or ids (local dev, tests, before #489): the sync is off. */
  on: boolean;
  /** How many emails the group took at the last good sync. */
  emails: number;
  /** The last sync's outcome, or null for none yet. */
  last: { at: string; ok: boolean; error: string | null } | null;
  /** When the next try is, after a failure (or a pending change); null for none. */
  retry: string | null;
}

/** Whether an Account's people can sign in yet, for its Owners and Admins (#491). */
export interface SignInStatus {
  /** False while the sync is off: nothing is known, so nothing is shown. */
  on: boolean;
  /** The last sync failed: it is tried again with backoff, or at once by an Owner. */
  failed: boolean;
  /** The emails the group didn't take at its last good sync, lower case, sorted. */
  waiting: string[];
}

/** Whether `email` (lower case) is one the Access group takes: an email, not a service token (`service:<client id>`). */
const signsInByEmail = (email: string) => email.includes("@") && !email.startsWith("service:");

interface AccessRow {
  due: number | null;
  tries: number;
  synced: string | null;
  at: number | null;
  ok: number | null;
  error: string | null;
  [key: string]: SqlStorageValue;
}

/** Where an Invite is: waiting to be used, or used, revoked or expired. */
export type InviteState = "pending" | "used" | "revoked" | "expired";

/** An Invite, as the Portal sees it: never its token. */
export interface Invite {
  id: string;
  /** The Application an Invite to start a new Account came from (#333); null for one into an Account. */
  application: string | null;
  /** The Account it brings someone into; null for an Invite to start a new Account (#333). */
  account: string | null;
  email: string;
  role: Role;
  channels: string[];
  by: string;
  made: string; // ISO time
  expires: string; // ISO time
  state: InviteState;
}

/** A new Invite: everything but its times and state, and its token's SHA-256. */
export type NewInvite = Pick<Invite, "id" | "account" | "email" | "role" | "channels" | "by"> & { hash: string; application?: string };

interface InviteRow {
  id: string;
  account: string | null;
  application: string | null;
  email: string;
  role: string;
  channels: string;
  by: string;
  made: number;
  expires: number;
  used: number | null;
  revoked: number | null;
  [key: string]: SqlStorageValue;
}

const inviteOf = (r: InviteRow, now: number): Invite => ({
  id: r.id,
  application: r.application,
  account: r.account,
  email: r.email,
  role: r.role as Role,
  channels: JSON.parse(r.channels) as string[],
  by: r.by,
  made: new Date(r.made).toISOString(),
  expires: new Date(r.expires).toISOString(),
  state: r.used !== null ? "used" : r.revoked !== null ? "revoked" : r.expires <= now ? "expired" : "pending",
});

const HOUR_MS = 60 * 60 * 1000;
/** A key may ask POST /radio/sign-in once every 2 seconds (#321). */
const SIGN_IN_MS = 2000;
/** The statuses a Steward may approve or decline from (#332). */
const DECIDABLE: readonly Status[] = ["new", "approved", "declined"];

interface ApplicationRow {
  id: string;
  made: number;
  status: string;
  status_at: number;
  answers: string;
  [key: string]: SqlStorageValue;
}

const applicationOf = (r: ApplicationRow): Application => ({
  id: r.id,
  made: new Date(r.made).toISOString(),
  status: r.status as Status,
  changed: new Date(r.status_at).toISOString(),
  ...(JSON.parse(r.answers) as Answers),
});

/**
 * What an Application keeps once its applicant has joined (#336, spec #327: "on joining,
 * only what the new Account needs is kept"): the Account needs none of it (its Owner's
 * email is in `persons`), so only what the Beta list shows a Steward. The rest, such as
 * their hopes, ages and languages, is erased.
 */
const KEPT = ["name", "email", "country", "city", "group", "size"] as const satisfies readonly (keyof Summary)[];

const summaryOf = ({ id, made, status, changed, name, email, country, city, group, size }: Application): Summary => ({ id, made, status, changed, name, email, country, city, group, size });

/** An Account a Person is in, by its id, and their role in it. */
export interface Membership {
  account: string;
  role: Role;
}

/** The name today's one Account's register has always had. */
export const FIRST_ACCOUNT_OBJECT = "account";
/** The first Account's region (spec #327): Oceania. */
export const FIRST_ACCOUNT_REGION = "oc";

/**
 * The first Account's Owners from the config: FIRST_ACCOUNT_OWNERS (a plain var: emails)
 * and FIRST_ACCOUNT_SCRIPTS (a secret, if set: `service:<client id>`s, for the Access
 * service tokens that scripts use, which stay out of the repo). Each is separated by
 * commas or spaces and kept in lower case.
 */
export function firstOwners(env: Env): string[] {
  const { FIRST_ACCOUNT_OWNERS: owners = "", FIRST_ACCOUNT_SCRIPTS: scripts = "" } = env as Env & { FIRST_ACCOUNT_OWNERS?: string; FIRST_ACCOUNT_SCRIPTS?: string };
  return [...new Set(`${owners} ${scripts}`.toLowerCase().split(/[\s,]+/).filter(Boolean))];
}

export class Directory extends DurableObject<Env> {
  private sql: SqlStorage;
  private settled: Promise<string> | null = null;
  /**
   * Each Account's deletion work in hand (#345): its syncs from the register and its
   * erasure run one at a time, so an older answer from the register can't land over a
   * newer one, and two lookups at once erase it once.
   */
  private deletionWork = new Map<string, Promise<void>>();
  /** When each Account's erasure last failed (#345): a lookup leaves it to the alarm for a minute, so one stuck Channel slows nothing else. */
  private eraseFailed = new Map<string, number>();
  /** Keys waiting for an Admin. They have no Account yet, so nothing is recorded for them. */
  private waiting: Radios;
  /** When each key last asked POST /radio/sign-in (#321), for its 2 s limit. In memory: a new instance forgets it, which lets one more through. */
  private lastSignIn = new Map<string, number>();
  /** The Access group's sync in hand (#490): one at a time. */
  private accessSyncing: Promise<void> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, created INTEGER NOT NULL)");
    // An Account's deletion (#345): added to a directory made before it.
    if (!this.sql.exec<{ name: string }>("PRAGMA table_info(accounts)").toArray().some((c) => c.name === "erased")) {
      this.sql.exec("ALTER TABLE accounts ADD COLUMN deletion_started INTEGER");
      this.sql.exec("ALTER TABLE accounts ADD COLUMN deleted_by TEXT");
      this.sql.exec("ALTER TABLE accounts ADD COLUMN erased INTEGER");
    }
    this.sql.exec(`CREATE TABLE IF NOT EXISTS persons (
      who TEXT NOT NULL,
      account TEXT NOT NULL,
      role TEXT NOT NULL,
      PRIMARY KEY (who, account))`);
    this.sql.exec("CREATE TABLE IF NOT EXISTS radio_keys (key TEXT PRIMARY KEY, account TEXT NOT NULL)");
    // The Person a key's Radio belongs to (#320): added to a directory made before it.
    if (!this.sql.exec<{ name: string }>("PRAGMA table_info(radio_keys)").toArray().some((c) => c.name === "person")) {
      this.sql.exec("ALTER TABLE radio_keys ADD COLUMN person TEXT");
    }
    this.sql.exec(`CREATE TABLE IF NOT EXISTS invites (
      id TEXT PRIMARY KEY,
      hash TEXT NOT NULL UNIQUE,
      account TEXT,
      email TEXT NOT NULL,
      role TEXT NOT NULL,
      channels TEXT NOT NULL,
      by TEXT NOT NULL,
      made INTEGER NOT NULL,
      expires INTEGER NOT NULL,
      used INTEGER,
      used_by TEXT,
      revoked INTEGER)`);
    // The Application an Invite to start a new Account came from (#333): added to a directory made before it.
    if (!this.sql.exec<{ name: string }>("PRAGMA table_info(invites)").toArray().some((c) => c.name === "application")) {
      this.sql.exec("ALTER TABLE invites ADD COLUMN application TEXT");
    }
    // The first Account's Owners from the config already added, each once only.
    this.sql.exec("CREATE TABLE IF NOT EXISTS seeded (who TEXT PRIMARY KEY)");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS applications (
      id TEXT PRIMARY KEY,
      made INTEGER NOT NULL,
      status TEXT NOT NULL,
      status_at INTEGER NOT NULL,
      country TEXT NOT NULL,
      hash TEXT NOT NULL UNIQUE,
      answers TEXT NOT NULL)`);
    this.sql.exec("CREATE TABLE IF NOT EXISTS steward_record (at INTEGER NOT NULL, by TEXT NOT NULL, action TEXT NOT NULL, application TEXT NOT NULL)");
    // A `set quota` entry's Account and minutes (#342). Its `application` is "".
    if (!this.sql.exec<{ name: string }>("PRAGMA table_info(steward_record)").toArray().some((c) => c.name === "account")) {
      this.sql.exec("ALTER TABLE steward_record ADD COLUMN account TEXT");
      this.sql.exec("ALTER TABLE steward_record ADD COLUMN minutes INTEGER");
      this.sql.exec("ALTER TABLE steward_record ADD COLUMN from_minutes INTEGER");
    }
    // An `access synced` entry's emails added and removed (#490), as JSON. Its `application` is "".
    if (!this.sql.exec<{ name: string }>("PRAGMA table_info(steward_record)").toArray().some((c) => c.name === "emails")) {
      this.sql.exec("ALTER TABLE steward_record ADD COLUMN emails TEXT");
    }
    // The Access group's sync (#490): one row. When the next sync is due (null: none
    // pending), how many tries in a row have failed, the emails the group last took, and
    // the last sync's outcome.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS access_sync (
      one INTEGER PRIMARY KEY CHECK (one = 1),
      due INTEGER,
      tries INTEGER NOT NULL DEFAULT 0,
      synced TEXT,
      at INTEGER,
      ok INTEGER,
      error TEXT)`);
    this.sql.exec("INSERT OR IGNORE INTO access_sync (one) VALUES (1)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS beta_tries (sender TEXT NOT NULL, at INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS beta_notes (application TEXT NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL, text TEXT NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS beta_salt (salt TEXT NOT NULL, made INTEGER NOT NULL)");
    this.waiting = new Radios(this.sql, () => {});
  }

  /**
   * One more try to apply from the IP address `ip`, at `now`: false, writing nothing, if
   * it has tried `limit` times in the hour before. The address is kept only as its
   * SHA-256 with a random salt that changes every hour, when every try is forgotten, so
   * nothing kept can be turned back into an address.
   */
  async tryToApply(ip: string, now: number, limit: number): Promise<boolean> {
    let salt = this.sql.exec<{ salt: string; made: number }>("SELECT salt, made FROM beta_salt").toArray()[0];
    if (!salt || salt.made <= now - HOUR_MS) {
      salt = { salt: newToken(), made: now };
      this.sql.exec("DELETE FROM beta_salt");
      this.sql.exec("DELETE FROM beta_tries");
      this.sql.exec("INSERT INTO beta_salt (salt, made) VALUES (?, ?)", salt.salt, salt.made);
    }
    const sender = await hashOf(`${salt.salt}:${ip}`);
    this.sql.exec("DELETE FROM beta_tries WHERE at <= ?", now - HOUR_MS);
    const n = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM beta_tries WHERE sender = ?", sender).one().n;
    if (n >= limit) return false;
    this.sql.exec("INSERT INTO beta_tries (sender, at) VALUES (?, ?)", sender, now);
    return true;
  }

  /** Keeps a new Application, status new, with its `applied` entry in the Steward record. */
  async apply(id: string, hash: string, answers: Answers, now: number): Promise<Application> {
    this.sql.exec(
      "INSERT INTO applications (id, made, status, status_at, country, hash, answers) VALUES (?, ?, 'new', ?, ?, ?, ?)",
      id, now, now, answers.country, hash, JSON.stringify(answers),
    );
    this.record(now, "applicant", "applied", id);
    return this.application(id)!;
  }

  /**
   * The Applications, newest first, as the Beta list shows them (#332): those with
   * `status` and in `country`, if given. Erased ones due at `now` go first.
   */
  async applications(now: number, filter: { status?: Status; country?: string } = {}): Promise<Summary[]> {
    this.sweep(now);
    return this.sql
      .exec<ApplicationRow>(
        "SELECT * FROM applications WHERE (? IS NULL OR status = ?) AND (? IS NULL OR country = ?) ORDER BY made DESC, rowid DESC",
        filter.status ?? null, filter.status ?? null, filter.country ?? null, filter.country ?? null,
      )
      .toArray()
      .map((r) => summaryOf(applicationOf(r)));
  }

  /**
   * An Application in full, with its Steward notes, oldest first (#332), and its Invite
   * (#333): the one made since it was last approved, or null. Null if there's none, or it
   * was erased by `now`.
   */
  async readApplication(id: string, now: number): Promise<(Application & { notes: Note[]; invite: Invite | null }) | null> {
    this.sweep(now);
    const a = this.application(id);
    if (!a) return null;
    const notes = this.sql
      .exec<{ by: string; at: number; text: string }>("SELECT by, at, text FROM beta_notes WHERE application = ? ORDER BY rowid", id)
      .toArray()
      .map((n) => ({ by: n.by, at: new Date(n.at).toISOString(), text: n.text }));
    return { ...a, notes, invite: this.applicantInvite(id, now) };
  }

  /** A Steward's private note on an Application (#332), with its `noted` entry; "unknown" for none. */
  async addNote(id: string, by: string, text: string, now: number): Promise<Note | "unknown"> {
    this.sweep(now);
    if (!this.application(id)) return "unknown";
    this.sql.exec("INSERT INTO beta_notes (application, by, at, text) VALUES (?, ?, ?, ?)", id, by, now, text);
    this.record(now, by, "noted", id);
    return { by, at: new Date(now).toISOString(), text };
  }

  /**
   * A Steward approves or declines an Application (#332), with its entry: a new one either
   * way, an approved one declined, a declined one approved. Refused, writing nothing:
   * "unknown"; "already" if it has that status; "invited" while its Invite is out (#333: a
   * Steward revokes that first, which approves it again); "too late" once it's withdrawn or joined.
   */
  async decide(id: string, status: "approved" | "declined", by: string, now: number): Promise<Application | "unknown" | "already" | "invited" | "too late"> {
    this.sweep(now);
    const a = this.application(id);
    if (!a) return "unknown";
    if (a.status === status) return "already";
    if (a.status === "invited") return "invited";
    if (!DECIDABLE.includes(a.status)) return "too late";
    this.sql.exec("UPDATE applications SET status = ?, status_at = ? WHERE id = ?", status, now, id);
    this.record(now, by, status, id);
    await this.schedule();
    return this.application(id)!;
  }

  /**
   * The applicant withdraws, by their link's token's SHA-256 (#332), with a `withdrawn`
   * entry by `applicant`. Refused, writing nothing: "unknown" for no such link (or one
   * erased); "withdrawn" if it is already; "joined" once they've joined. A declined one
   * keeps the day it was declined, so withdrawing it doesn't put off its erasure.
   */
  async withdraw(hash: string, now: number): Promise<"done" | "unknown" | "withdrawn" | "joined"> {
    this.sweep(now);
    const row = this.sql.exec<ApplicationRow>("SELECT * FROM applications WHERE hash = ?", hash).toArray()[0];
    if (!row) return "unknown";
    if (row.status === "withdrawn" || row.status === "joined") return row.status;
    const since = row.status === "declined" ? row.status_at : now;
    this.sql.exec("UPDATE applications SET status = 'withdrawn', status_at = ? WHERE id = ?", since, row.id);
    // Withdrawn, its Invite (#333) is no use: it dies with the one entry.
    this.sql.exec("UPDATE invites SET revoked = ? WHERE application = ? AND used IS NULL AND revoked IS NULL", now, row.id);
    this.record(now, "applicant", "withdrawn", row.id);
    await this.accessChanged();
    await this.schedule();
    return "done";
  }

  /**
   * Erases every Application declined or withdrawn 90 days or more before `now`, with its
   * notes (#332, spec #327): one `erased` entry by `service` each, naming it by id only.
   * Every Applications call sweeps first, so none is ever read after its time; the alarm
   * sweeps too, so one nobody asks about doesn't wait for a visit. How many it erased.
   */
  sweep(now: number): number {
    const due = this.sql
      .exec<{ id: string }>("SELECT id FROM applications WHERE status IN ('declined', 'withdrawn') AND status_at <= ?", now - ERASE_MS)
      .toArray();
    for (const { id } of due) {
      this.sql.exec("DELETE FROM beta_notes WHERE application = ?", id);
      // Its Invites (#333) hold the applicant's email: they go too. Only a revoked one can be left.
      this.sql.exec("DELETE FROM invites WHERE application = ?", id);
      this.sql.exec("DELETE FROM applications WHERE id = ?", id);
      this.record(now, "service", "erased", id);
    }
    return due.length;
  }

  /**
   * The alarm: erases the Applications (#332) and Accounts (#345) that are due, then waits
   * for the next one. An Account that couldn't be erased (a Channel's object didn't answer)
   * is tried again a minute later; it stays closed meanwhile.
   */
  async alarm(): Promise<void> {
    const t = now(this.env);
    this.sweep(t);
    await this.sweepAccounts(t, false);
    await this.syncAccess(t);
    await this.schedule();
  }

  /**
   * Sets the alarm for the next thing due: a declined or withdrawn Application's erasure, a
   * deleted Account's, a sync of the Access group (#490), or, while the sync is on, the next
   * pending Invite's expiry, which drops its email from the group. A minute on, if one is overdue.
   */
  private async schedule(): Promise<void> {
    const t = now(this.env);
    const app = this.sql
      .exec<{ at: number | null }>("SELECT MIN(status_at) AS at FROM applications WHERE status IN ('declined', 'withdrawn')")
      .one().at;
    const account = this.sql.exec<{ at: number | null }>("SELECT MIN(deletion_started) AS at FROM accounts WHERE deletion_started IS NOT NULL AND erased IS NULL").one().at;
    const due = [app === null ? null : app + ERASE_MS, account === null ? null : account + DELETE_MS];
    if (accessGroupOf(this.env) !== null) {
      const sync = this.accessRow().due;
      // A sync due now is a moment on, not a minute: it's the debounce's.
      due.push(sync === null ? null : Math.max(sync, t + 1));
      due.push(this.sql.exec<{ at: number | null }>("SELECT MIN(expires) AS at FROM invites WHERE used IS NULL AND revoked IS NULL AND expires > ?", t).one().at);
    }
    // Each overdue one a minute on, so one stuck erasure doesn't hold back a sync due sooner.
    const times = due.filter((d): d is number => d !== null).map((d) => (d > t ? d : t + 60_000));
    if (times.length === 0) return;
    await this.ctx.storage.setAlarm(Math.min(...times));
  }

  // The Access group (#490, src/access-group.ts): kept in step with the directory. After
  // each change, accessChanged() sees whether the group's emails would change; if so, a
  // sync is due a few seconds on (the debounce: a burst is one sync), and the alarm does
  // it. A failed sync is tried again from the alarm with backoff, and never blocks the
  // action that caused it. Without a group (no token or ids), the sync is off.

  /** Everyone who should get past Access, in lower case, sorted: every Person in any Account, every email with a pending Invite at `t`, and the Stewards. */
  private accessEmails(t: number): string[] {
    const persons = this.sql.exec<{ who: string }>("SELECT DISTINCT who FROM persons").toArray().map((r) => r.who);
    const invited = this.sql
      .exec<{ email: string }>("SELECT DISTINCT email FROM invites WHERE used IS NULL AND revoked IS NULL AND expires > ?", t)
      .toArray()
      .map((r) => r.email);
    const all = [...persons, ...invited, ...stewardEmails(this.env)].map((e) => e.toLowerCase()).filter(signsInByEmail);
    return [...new Set(all)].sort();
  }

  private accessRow(): AccessRow {
    return this.sql.exec<AccessRow>("SELECT * FROM access_sync WHERE one = 1").one();
  }

  /**
   * After a change to who's in an Account or invited: if the group's emails would change,
   * a sync is due ACCESS_DEBOUNCE_MS on, unless one is due already (pending, or a retry's
   * backoff). Off without a group: says so once.
   */
  private async accessChanged(): Promise<void> {
    if (accessGroupOf(this.env) === null) {
      if (!toldAccessOff) console.log("Access group sync is off: no CF_ACCESS_API_TOKEN, CF_ACCOUNT_ID and ACCESS_GROUP_ID (#490)");
      toldAccessOff = true;
      return;
    }
    const t = now(this.env);
    const row = this.accessRow();
    if (row.synced === JSON.stringify(this.accessEmails(t))) return;
    // A sync due sooner stays; one due later (a retry's backoff) is brought forward, so a
    // Person added during a failure waits seconds, not an hour. Failures still back off.
    if (row.due !== null && row.due <= t + ACCESS_DEBOUNCE_MS) return;
    this.sql.exec("UPDATE access_sync SET due = ? WHERE one = 1", t + ACCESS_DEBOUNCE_MS);
    await this.schedule();
  }

  /** The alarm's sync of the Access group at `t`: one at a time. */
  private async syncAccess(t: number): Promise<void> {
    if (this.accessSyncing) return this.accessSyncing;
    this.accessSyncing = this.syncAccessNow(t).finally(() => (this.accessSyncing = null));
    return this.accessSyncing;
  }

  /**
   * Sets the group's emails to the directory's, if a sync is due by `t`, or none is pending
   * and they changed since the last (an Invite expired). Reads the group first: if it holds
   * just those, nothing is set; otherwise the whole list is set, and one `access synced`
   * entry names the emails added and removed. A failure is kept as the status, logged, and
   * tried again with backoff.
   */
  private async syncAccessNow(t: number): Promise<void> {
    const group = accessGroupOf(this.env);
    if (group === null) return;
    // The first Account's Owners are in before anyone is worked out.
    await this.settle();
    const row = this.accessRow();
    const wanted = this.accessEmails(t);
    if (row.due !== null ? row.due > t : row.synced === JSON.stringify(wanted)) return;
    // Cleared first: a change while the call is out makes a new sync due.
    this.sql.exec("UPDATE access_sync SET due = NULL WHERE one = 1");
    try {
      const held = await group.emails();
      const added = wanted.filter((e) => !held.includes(e));
      const removed = held.filter((e) => !wanted.includes(e));
      if (added.length > 0 || removed.length > 0 || held.length !== wanted.length) {
        await group.setEmails(wanted);
        this.sql.exec(
          "INSERT INTO steward_record (at, by, action, application, emails) VALUES (?, 'service', 'access synced', '', ?)",
          t, JSON.stringify({ added, removed }),
        );
      }
      this.sql.exec("UPDATE access_sync SET tries = 0, synced = ?, at = ?, ok = 1, error = NULL WHERE one = 1", JSON.stringify(wanted), t);
      // A change while the call was out (an Invite made and revoked) may have matched the
      // old list, and set nothing: checked again against what the group now holds.
      await this.accessChanged();
    } catch (e) {
      const tries = this.accessRow().tries + 1;
      const wait = Math.min(ACCESS_RETRY_MS * 2 ** (tries - 1), ACCESS_RETRY_MAX_MS);
      const error = e instanceof Error ? e.message : String(e);
      console.error(`Access group sync failed (try ${tries}); trying again in ${wait / 1000} s: ${error}`);
      // A change while the call was out keeps its sooner time.
      this.sql.exec("UPDATE access_sync SET tries = ?, due = MIN(COALESCE(due, ?), ?), at = ?, ok = 0, error = ? WHERE one = 1", tries, t + wait, t + wait, t, error);
    }
  }

  /** The Access group sync's status (#490), for the Portal (#491): counts and times only. */
  async accessStatus(): Promise<AccessStatus> {
    const row = this.accessRow();
    const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString());
    return {
      on: accessGroupOf(this.env) !== null,
      emails: row.synced === null ? 0 : (JSON.parse(row.synced) as string[]).length,
      last: row.at === null ? null : { at: iso(row.at)!, ok: row.ok === 1, error: row.error },
      retry: iso(row.due),
    };
  }

  /**
   * Whether `emails` (an Account's Persons and pending Invites) can sign in yet (#491): those
   * the group didn't take at its last good sync are `waiting`, in lower case, sorted;
   * `failed` if the last sync failed. Never Cloudflare's words: those are for Stewards.
   * A service token isn't an email, so never waits.
   */
  async signInOf(emails: string[]): Promise<SignInStatus> {
    if (accessGroupOf(this.env) === null) return { on: false, failed: false, waiting: [] };
    const row = this.accessRow();
    const synced = new Set<string>(row.synced === null ? [] : JSON.parse(row.synced));
    const waiting = [...new Set(emails.map((e) => e.toLowerCase()))].filter((e) => signsInByEmail(e) && !synced.has(e)).sort();
    return { on: true, failed: row.ok === 0, waiting };
  }

  /** An Owner's "Try again" (#491): after a failed sync, the next try is now, not the backoff's. */
  async retryAccess(): Promise<void> {
    if (accessGroupOf(this.env) === null || this.accessRow().ok !== 0) return;
    this.sql.exec("UPDATE access_sync SET due = ? WHERE one = 1", now(this.env));
    await this.schedule();
  }

  /**
   * An Owner started or cancelled deleting Account `account` (#345): the directory takes
   * the deletion from the register, which has the truth, and keeps when it started and
   * who started it, so it is erased 30 days on; or forgets it. The register changes first,
   * then this, so a retry puts it right, and two Owners at once leave it as the register is.
   */
  async deletionChanged(account: string): Promise<void> {
    await this.inTurn(account, async () => {
      const reg = this.env.ACCOUNT.get(this.env.ACCOUNT.idFromString(account));
      this.keepDeletion(account, await reg.deletion());
    });
    await this.schedule();
  }

  /** The directory's copy of Account `account`'s deletion (#345), as its register has it; unchanged once it is erased. */
  private keepDeletion(account: string, d: Deletion | null): void {
    this.sql.exec("UPDATE accounts SET deletion_started = ?, deleted_by = ? WHERE id = ? AND erased IS NULL", d?.started ?? null, d?.by ?? null, account);
  }

  /** Runs `work` on Account `account`'s deletion once what's in hand for it is done (#345). */
  private inTurn(account: string, work: () => Promise<void>): Promise<void> {
    const next = (this.deletionWork.get(account) ?? Promise.resolve()).catch(() => {}).then(work);
    // Held without its failure, which `next` hands the caller.
    const held: Promise<void> = next
      .catch(() => {})
      .finally(() => {
        if (this.deletionWork.get(account) === held) this.deletionWork.delete(account);
      });
    this.deletionWork.set(account, held);
    return next;
  }

  /**
   * Erases every Account whose 30 days were up by `now` (#345), each in its turn. One that
   * fails is logged and the rest go on; a `lazy` sweep (a lookup's) skips one that failed
   * in the last minute, and one with other work in hand, leaving them to the alarm.
   */
  private async sweepAccounts(now: number, lazy: boolean): Promise<void> {
    const due = this.sql
      .exec<{ id: string }>("SELECT id FROM accounts WHERE deletion_started IS NOT NULL AND erased IS NULL AND deletion_started <= ?", now - DELETE_MS)
      .toArray();
    for (const { id } of due) {
      if (lazy && (this.deletionWork.has(id) || now - (this.eraseFailed.get(id) ?? -Infinity) < 60_000)) continue;
      try {
        await this.inTurn(id, () => this.eraseAccount(id, now));
        this.eraseFailed.delete(id);
      } catch (e) {
        this.eraseFailed.set(id, now);
        console.error("an Account wasn't erased; the alarm tries again", e);
      }
    }
  }

  /**
   * Erases Account `id` (#345): every Channel's object first, then the register, which
   * checks for itself that its deletion is due (so a cancel can't cross it) and keeps a
   * mark that it was erased, then the directory's Persons, Radio keys and Invites of it,
   * keeping only its row, with one `erased` entry. If a step fails, the next try picks up
   * where it stopped. If the register isn't being deleted after all, the directory takes
   * the register's word for it and keeps no erasure.
   */
  private async eraseAccount(id: string, now: number): Promise<void> {
    if (this.sql.exec("SELECT 1 FROM accounts WHERE id = ? AND erased IS NULL", id).toArray().length === 0) return;
    const reg = this.env.ACCOUNT.get(this.env.ACCOUNT.idFromString(id));
    if (!(await reg.erased())) {
      if (!(await reg.dueForErasure(now))) return this.keepDeletion(id, await reg.deletion());
      for (const object of await reg.channelObjects()) await this.env.CHANNEL.get(this.env.CHANNEL.idFromName(object)).erase();
      if (!(await reg.erase(now))) return;
    }
    this.sql.exec("DELETE FROM persons WHERE account = ?", id);
    this.sql.exec("DELETE FROM radio_keys WHERE account = ?", id);
    this.sql.exec("DELETE FROM invites WHERE account = ?", id);
    this.sql.exec("UPDATE accounts SET erased = ? WHERE id = ?", now, id);
    this.sql.exec("INSERT INTO steward_record (at, by, action, application, account) VALUES (?, 'service', 'erased', '', ?)", now, id);
    await this.accessChanged();
  }

  /**
   * The first Account settled, and every deleted Account that is due erased: what every
   * lookup waits for, so no Account is reached after its time. An erasure that fails here
   * is logged and left to the alarm: the Account stays closed meanwhile, and the lookup goes on.
   */
  private async ready(): Promise<string> {
    const first = await this.settle();
    await this.sweepAccounts(now(this.env), true);
    return first;
  }

  /**
   * A Steward invites an approved Application's applicant to start a new Account (#333):
   * an Invite for their email, as an Owner, lasting 7 days, whose link's token has SHA-256
   * `hash`; the Application is invited, with one `invited` entry. Refused, writing nothing:
   * "unknown"; "not approved" for any other status; "pending" if the email has a pending
   * Invite to start a new Account already (from another Application of theirs).
   */
  async inviteApplicant(id: string, hash: string, inviteId: string, by: string, now: number): Promise<{ application: Application; invite: Invite } | "unknown" | "not approved" | "pending"> {
    this.sweep(now);
    const a = this.application(id);
    if (!a) return "unknown";
    if (a.status !== "approved") return "not approved";
    const made = await this.makeInvite({ id: inviteId, hash, account: null, application: id, email: a.email, role: "owner", channels: [], by }, now);
    if (made === "pending") return "pending";
    this.sql.exec("UPDATE applications SET status = 'invited', status_at = ? WHERE id = ?", now, id);
    this.record(now, by, "invited", id);
    return { application: this.application(id)!, invite: made };
  }

  /**
   * A Steward resends an invited Application's Invite (#333): a new link, whose token has
   * SHA-256 `hash`, from `by`, lasting 7 days from `now`, so the old link dies; one `resent` entry.
   * One that expired may be resent. Refused, writing nothing: "unknown"; "no invite" if the
   * Application isn't invited (never, or its Invite was revoked); "used" once it's used;
   * "pending" if, while it was expired, the same email got another pending Invite to start
   * an Account, so resending would make two.
   */
  async resendInvite(id: string, hash: string, by: string, now: number): Promise<{ application: Application; invite: Invite } | "unknown" | "no invite" | "used" | "pending"> {
    this.sweep(now);
    const a = this.application(id);
    if (!a) return "unknown";
    const inv = this.applicantInvite(id, now);
    if (a.status !== "invited" || !inv) return "no invite";
    if (inv.state === "used") return "used";
    const other = this.sql
      .exec("SELECT 1 FROM invites WHERE account IS NULL AND email = ? AND id != ? AND used IS NULL AND revoked IS NULL AND expires > ?", inv.email, inv.id, now)
      .toArray();
    if (other.length > 0) return "pending";
    this.sql.exec("UPDATE invites SET hash = ?, by = ?, made = ?, expires = ? WHERE id = ?", hash, by, now, now + INVITE_MS, inv.id);
    this.record(now, by, "resent", id);
    await this.accessChanged();
    return { application: a, invite: this.invite(inv.id, now)! };
  }

  /**
   * A Steward revokes an invited Application's Invite (#333), pending or expired: its link
   * stops working, and the Application is approved again, with one `revoked` entry. Refused,
   * writing nothing: "unknown"; "no invite" if it isn't invited; "used" once it's used.
   */
  async revokeApplicantInvite(id: string, by: string, now: number): Promise<Application | "unknown" | "no invite" | "used"> {
    this.sweep(now);
    const a = this.application(id);
    if (!a) return "unknown";
    const inv = this.applicantInvite(id, now);
    if (a.status !== "invited" || !inv) return "no invite";
    if (inv.state === "used") return "used";
    this.sql.exec("UPDATE invites SET revoked = ? WHERE id = ?", now, inv.id);
    this.sql.exec("UPDATE applications SET status = 'approved', status_at = ? WHERE id = ?", now, id);
    this.record(now, by, "revoked", id);
    await this.accessChanged();
    return this.application(id)!;
  }

  /** An Application's Invite (#333): the newest not revoked, or null. */
  private applicantInvite(id: string, now: number): Invite | null {
    const row = this.sql.exec<InviteRow>("SELECT * FROM invites WHERE application = ? AND revoked IS NULL ORDER BY rowid DESC LIMIT 1", id).toArray()[0];
    return row ? inviteOf(row, now) : null;
  }

  /** The Steward record, newest first: `limit` entries. */
  async stewardRecord(limit: number): Promise<RecordEntry[]> {
    type Row = { at: number; by: string; action: string; application: string; account: string | null; minutes: number | null; from_minutes: number | null; emails: string | null };
    return this.sql
      .exec<Row>("SELECT * FROM steward_record ORDER BY rowid DESC LIMIT ?", limit)
      .toArray()
      .map((r): RecordEntry => {
        const at = new Date(r.at).toISOString();
        if (r.action === "access synced") return { at, by: "service", action: "access synced", ...(JSON.parse(r.emails!) as { added: string[]; removed: string[] }) };
        if (r.action === "set quota") return { at, by: r.by, action: "set quota", account: r.account!, minutes: r.minutes!, from: r.from_minutes! };
        if (r.action === "suspended" || r.action === "restored") return { at, by: r.by, action: r.action, account: r.account! };
        // An Account erased (#345) names no Application; an erased Application names no Account.
        if (r.action === "erased" && r.application === "" && r.account) return { at, by: "service", action: "erased", account: r.account };
        return { at, by: r.by, action: r.action as ApplicationAction, application: r.application, ...(r.account !== null && { account: r.account }) };
      });
  }

  /** A Steward set Account `account`'s daily quota from `from` minutes to `minutes` (#342): its entry in the Steward record. */
  async noteQuota(now: number, by: string, account: string, minutes: number, from: number): Promise<void> {
    this.sql.exec(
      "INSERT INTO steward_record (at, by, action, application, account, minutes, from_minutes) VALUES (?, ?, 'set quota', '', ?, ?, ?)",
      now, by, account, minutes, from,
    );
  }

  /** A Steward suspended or restored Account `account` (#343): its entry in the Steward record. */
  async noteSuspended(now: number, by: string, account: string, on: boolean): Promise<void> {
    this.sql.exec("INSERT INTO steward_record (at, by, action, application, account) VALUES (?, ?, ?, '', ?)", now, by, on ? "suspended" : "restored", account);
  }

  /** Every Account's id and when the directory first had it, oldest first (#343: the Steward's Accounts view). Not an erased one (#345). */
  async accounts(): Promise<{ id: string; created: number }[]> {
    await this.ready();
    return this.sql.exec<{ id: string; created: number }>("SELECT id, created FROM accounts WHERE erased IS NULL ORDER BY created, rowid").toArray();
  }

  /** Every erased Account (#345), oldest first: what the directory keeps of it, but who deleted it, which stays here. */
  async erasedAccounts(): Promise<{ id: string; created: number; deletionStarted: number; erased: number }[]> {
    await this.ready();
    return this.sql
      .exec<{ id: string; created: number; deletionStarted: number; erased: number }>(
        "SELECT id, created, deletion_started AS deletionStarted, erased FROM accounts WHERE erased IS NOT NULL ORDER BY created, rowid",
      )
      .toArray();
  }

  /** Whether `id` is an Account's (#342: a Steward names one by its id). An erased one isn't (#345). */
  async hasAccount(id: string): Promise<boolean> {
    await this.ready();
    return this.sql.exec("SELECT 1 FROM accounts WHERE id = ? AND erased IS NULL", id).toArray().length > 0;
  }

  private record(now: number, by: string, action: ApplicationAction, application: string): void {
    this.sql.exec("INSERT INTO steward_record (at, by, action, application) VALUES (?, ?, ?, ?)", now, by, action, application);
  }

  private application(id: string): Application | null {
    const row = this.sql.exec<ApplicationRow>("SELECT * FROM applications WHERE id = ?", id).toArray()[0];
    return row ? applicationOf(row) : null;
  }

  /** TEMPORARY(hack day): the first Account's id, which the shared test token acts for. */
  async firstAccount(): Promise<string> {
    return this.settle();
  }

  /** Every Account `who` is in, with their role, oldest first. */
  async accountsOf(who: string): Promise<Membership[]> {
    await this.ready();
    return this.sql
      .exec<{ account: string; role: string }>("SELECT account, role FROM persons WHERE who = ? ORDER BY rowid", who.toLowerCase())
      .toArray()
      .map((r) => ({ account: r.account, role: r.role as Role }));
  }

  /** The Account a Radio key is in, or null. */
  async accountOfKey(key: string): Promise<string | null> {
    await this.ready();
    return this.sql.exec<{ account: string }>("SELECT account FROM radio_keys WHERE key = ?", key).toArray()[0]?.account ?? null;
  }

  /** The Account a Radio key is in, and the Person its Radio belongs to (#320), or null for a key in no Account. */
  async radioOfKey(key: string): Promise<{ account: string; person: string | null } | null> {
    await this.ready();
    const row = this.sql.exec<{ account: string; person: string | null }>("SELECT account, person FROM radio_keys WHERE key = ?", key).toArray()[0];
    return row ? { account: row.account, person: row.person } : null;
  }

  /**
   * A Person signs in on a Radio (#320; #321's exchange calls this, through src/sign-in.ts):
   * the key, waiting for an Admin or never seen, now reaches `account` only, as `who`'s.
   * The Account adds it next (Account.signIn); if that refuses, unclaim() puts it back. The
   * key as handed over (with `model` for one that never registered); or, refused, writing
   * nothing: "no person" if `who` isn't in `account`; "in an Account" for a key that is in
   * one already (paired, removed, or signed in), except "signed in" when it is `who`'s in
   * `account`, which changes nothing.
   *
   * From POST /radio/sign-in (#321), `signed` is the request's nonce and its address
   * (hashed): the nonce is checked against a waiting key's, "replayed", and kept with the
   * key from now on; a key never seen counts towards the address's 10 new keys an hour,
   * shared with /radio/pair, or is refused with the seconds to wait.
   */
  async signIn(
    key: string,
    who: string,
    account: string,
    model: string | null,
    signed?: { nonce: string; ip: string },
  ): Promise<Waiting | "no person" | "in an Account" | "signed in" | "replayed" | { retryAfter: number }> {
    await this.settle();
    who = who.toLowerCase();
    if (this.sql.exec("SELECT 1 FROM persons WHERE who = ? AND account = ?", who, account).toArray().length === 0) return "no person";
    const known = await this.radioOfKey(key);
    if (known !== null) return known.account === account && known.person === who ? "signed in" : "in an Account";
    const now = Date.now();
    let w = this.waiting.takeKey(key);
    if (w !== null && signed && w.nonces.some((n) => n.nonce === signed.nonce)) {
      this.waiting.restore(w);
      return "replayed";
    }
    if (w === null && signed) {
      const wait = this.waiting.newKeyFrom(signed.ip, now);
      if (wait !== null) return { retryAfter: wait };
    }
    w ??= { ref: newRef(), key, model, code: null, expires: null, registered: now, lastPair: 0, nonces: [] };
    if (signed) w.nonces.push({ nonce: signed.nonce, at: now });
    this.sql.exec("INSERT INTO radio_keys (key, account, person) VALUES (?, ?, ?)", key, account, who);
    return w;
  }

  /**
   * POST /radio/sign-in's limit per key (#321): once every 2 seconds. Null, and noted; or
   * the seconds to wait.
   */
  async paceSignIn(key: string): Promise<number | null> {
    const now = Date.now();
    const last = this.lastSignIn.get(key);
    if (last !== undefined && now - last < SIGN_IN_MS) return Math.max(1, Math.ceil((last + SIGN_IN_MS - now) / 1000));
    for (const [k, at] of this.lastSignIn) if (now - at >= SIGN_IN_MS) this.lastSignIn.delete(k);
    this.lastSignIn.set(key, now);
    return null;
  }

  /**
   * Indexes the Person the Radios with these keys in `account` belong to, or none, as the
   * Account's register has it (#320): the register changes first, then this, as for roles.
   */
  async indexRadios(account: string, keys: string[], person: string | null): Promise<void> {
    await this.settle();
    for (const key of keys) this.sql.exec("UPDATE radio_keys SET person = ? WHERE key = ? AND account = ?", person?.toLowerCase() ?? null, key, account);
  }

  /**
   * POST /radio/pair, once the signature and clock have passed (RFC 0003): a key in an
   * Account is that Account's to answer, `{account}`; any other key waits here for an
   * Admin, and gets its Pairing code.
   */
  async pair(key: string, nonce: string, model: string | null, ip: string): Promise<PairAnswer | { account: string }> {
    const account = await this.accountOfKey(key);
    return account !== null ? { account } : this.waiting.pair(key, nonce, model, ip);
  }

  /** What a waiting key's live Pairing code belongs to. */
  async peekCode(code: string): Promise<CodeEntry | "bad code" | "no code"> {
    return this.waiting.peek(code);
  }

  /**
   * An Admin in `account` adds the waiting key a live code belongs to: it stops waiting,
   * and from now on reaches `account` only. The Account adds it next (Account.adopt);
   * if that refuses, unclaim() puts it back.
   */
  async claimCode(code: string, account: string): Promise<Waiting | "bad code" | "no code"> {
    const taken = this.waiting.take(code);
    if (typeof taken !== "string") this.sql.exec("INSERT INTO radio_keys (key, account) VALUES (?, ?)", taken.key, account);
    return taken;
  }

  /** Puts a key claimCode() handed out back to waiting, in no Account. */
  async unclaim(w: Waiting): Promise<void> {
    this.sql.exec("DELETE FROM radio_keys WHERE key = ?", w.key);
    this.waiting.restore(w);
  }

  /** Forgets every key still waiting for an Admin (RFC 0003). How many. */
  async forgetWaiting(): Promise<number> {
    return this.waiting.forgetWaiting();
  }

  /**
   * Indexes `who`'s role in `account` as the Account's register has it (#337): the
   * register changes first, then this, so a retry after a failure here puts it right.
   * Their place in the order of their Accounts stays.
   */
  async index(who: string, account: string, role: Role): Promise<void> {
    who = who.toLowerCase();
    if (this.sql.exec("UPDATE persons SET role = ? WHERE who = ? AND account = ?", role, who, account).rowsWritten === 0) {
      this.sql.exec("INSERT INTO persons (who, account, role) VALUES (?, ?, ?)", who, account, role);
    }
    await this.accessChanged();
  }

  /** Forgets that `who` is in `account`, once the register has them gone (#337), and that any Radio there is theirs (#320). */
  async forget(who: string, account: string): Promise<void> {
    this.sql.exec("DELETE FROM persons WHERE who = ? AND account = ?", who.toLowerCase(), account);
    this.sql.exec("UPDATE radio_keys SET person = NULL WHERE person = ? AND account = ?", who.toLowerCase(), account);
    await this.accessChanged();
  }

  /**
   * Keeps a new Invite, made `now`, lasting 7 days (#338). Refused with "pending" if the
   * same Account has a pending Invite for the same email already.
   */
  async makeInvite(i: NewInvite, now: number): Promise<Invite | "pending"> {
    const email = i.email.toLowerCase();
    const open = this.sql
      .exec("SELECT 1 FROM invites WHERE account IS ? AND email = ? AND used IS NULL AND revoked IS NULL AND expires > ?", i.account, email, now)
      .toArray();
    if (open.length > 0) return "pending";
    this.sql.exec(
      "INSERT INTO invites (id, hash, account, application, email, role, channels, by, made, expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      i.id, i.hash, i.account, i.application ?? null, email, i.role, JSON.stringify(i.channels), i.by, now, now + INVITE_MS,
    );
    await this.accessChanged();
    return this.invite(i.id, now)!;
  }

  /** The Account's pending Invites, oldest first. */
  async invitesOf(account: string, now: number): Promise<Invite[]> {
    return this.sql
      .exec<InviteRow>("SELECT * FROM invites WHERE account = ? AND used IS NULL AND revoked IS NULL AND expires > ? ORDER BY made, rowid", account, now)
      .toArray()
      .map((r) => inviteOf(r, now));
  }

  /** The Invite whose link's token has SHA-256 `hash`, or null. */
  async inviteByHash(hash: string, now: number): Promise<Invite | null> {
    const row = this.sql.exec<InviteRow>("SELECT * FROM invites WHERE hash = ?", hash).toArray()[0];
    return row ? inviteOf(row, now) : null;
  }

  /**
   * Revokes the Account's pending Invite `id`, if `may` lets the caller revoke it. The
   * Invite as it was; "unknown" if the Account has none with that id; or, refused, why.
   */
  async revokeInvite(account: string, id: string, now: number, may: Role[]): Promise<Invite | "unknown" | "not yours" | Exclude<InviteState, "pending">> {
    const found = this.invite(id, now);
    if (!found || found.account !== account) return "unknown";
    if (found.state !== "pending") return found.state;
    if (!may.includes(found.role)) return "not yours";
    this.sql.exec("UPDATE invites SET revoked = ? WHERE id = ?", now, id);
    await this.accessChanged();
    return found;
  }

  /**
   * Uses the Invite whose token has SHA-256 `hash`, for `who`: once only, so of two
   * at once only one gets it. The Invite; or, refused, why.
   */
  async useInvite(hash: string, who: string, now: number): Promise<Invite | "unknown" | Exclude<InviteState, "pending">> {
    // No await between the look-up and the write: of two at once, the second sees it used.
    const row = this.sql.exec<InviteRow>("SELECT * FROM invites WHERE hash = ?", hash).toArray()[0];
    const found = row ? inviteOf(row, now) : null;
    if (!found) return "unknown";
    if (found.state !== "pending") return found.state;
    this.sql.exec("UPDATE invites SET used = ?, used_by = ? WHERE id = ?", now, who.toLowerCase(), found.id);
    await this.accessChanged();
    return found;
  }

  /** Hands back an Invite that useInvite() used up, when the register then refused the Person. */
  async releaseInvite(hash: string): Promise<void> {
    this.sql.exec("UPDATE invites SET used = NULL, used_by = NULL WHERE hash = ?", hash);
    await this.accessChanged();
  }

  /**
   * A new Account started from Invite `invite` (#336), whose register has `who` as its
   * Owner already: the directory now names the Account and indexes `who` there. The
   * Invite's Application becomes joined, keeping only what KEPT names, with one `joined`
   * entry in the Steward record, by `applicant`, naming the Account. In one transaction,
   * so it happens whole or not at all; once only, so a retry changes nothing.
   */
  async joined(account: string, who: string, invite: Pick<Invite, "application">, now: number): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      if (this.sql.exec("SELECT 1 FROM accounts WHERE id = ?", account).toArray().length > 0) return;
      this.sql.exec("INSERT INTO accounts (id, created) VALUES (?, ?)", account, now);
      this.sql.exec("INSERT INTO persons (who, account, role) VALUES (?, ?, 'owner')", who.toLowerCase(), account);
      const application = invite.application === null ? null : this.application(invite.application);
      if (application === null) return;
      const kept = Object.fromEntries(KEPT.map((k) => [k, application[k]]));
      this.sql.exec("UPDATE applications SET status = 'joined', status_at = ?, answers = ? WHERE id = ?", now, JSON.stringify(kept), application.id);
      this.sql.exec("INSERT INTO steward_record (at, by, action, application, account) VALUES (?, 'applicant', 'joined', ?, ?)", now, application.id, account);
    });
    await this.accessChanged();
  }

  /** Revokes the Account's pending Invites for `email`, once they're in it by another way; the ones it revoked. */
  async revokeInvitesFor(account: string, email: string, now: number): Promise<Invite[]> {
    const open = (await this.invitesOf(account, now)).filter((i) => i.email === email.toLowerCase());
    for (const i of open) this.sql.exec("UPDATE invites SET revoked = ? WHERE id = ?", now, i.id);
    await this.accessChanged();
    return open;
  }

  private invite(id: string, now: number): Invite | null {
    const row = this.sql.exec<InviteRow>("SELECT * FROM invites WHERE id = ?", id).toArray()[0];
    return row ? inviteOf(row, now) : null;
  }

  /** The first Account, moved in if it hasn't been; tried again on the next call if that fails. */
  private settle(): Promise<string> {
    this.settled ??= this.moveIn().catch((e) => {
      this.settled = null;
      throw e;
    });
    return this.settled;
  }

  private async moveIn(): Promise<string> {
    const ns = this.env.ACCOUNT;
    const id = ns.idFromName(FIRST_ACCOUNT_OBJECT).toString();
    const register = ns.get(ns.idFromString(id));
    const owners = firstOwners(this.env);
    const known = this.sql.exec("SELECT 1 FROM accounts WHERE id = ?", id).toArray().length > 0;
    if (!known) {
      // The register first: if this fails, the directory doesn't name the Account yet, and
      // the next call tries again. moveIn() is once only, so that writes no second entry.
      await register.moveIn(owners, FIRST_ACCOUNT_REGION);
      this.sql.exec("INSERT OR IGNORE INTO accounts (id, created) VALUES (?, ?)", id, Date.now());
      for (const who of owners) this.seat(who, id);
      // Radios paired before the directory (#206 on main) are today's Account's.
      for (const key of await register.radioKeys()) this.sql.exec("INSERT OR IGNORE INTO radio_keys (key, account) VALUES (?, ?)", key, id);
    } else if (this.sql.exec("SELECT 1 FROM accounts WHERE id = ? AND erased IS NOT NULL", id).toArray().length === 0) {
      // Not once the first Account is erased (#345): no one is added to an Account that is gone.
      const seeded = new Set(this.sql.exec<{ who: string }>("SELECT who FROM seeded").toArray().map((r) => r.who));
      for (const who of owners.filter((w) => !seeded.has(w))) {
        await register.addPerson(who, "owner");
        this.seat(who, id);
      }
    }
    await this.accessChanged();
    return id;
  }

  /** Indexes a first Owner from the config, once. */
  private seat(who: string, account: string): void {
    this.sql.exec("INSERT OR IGNORE INTO persons (who, account, role) VALUES (?, ?, 'owner')", who, account);
    this.sql.exec("INSERT OR IGNORE INTO seeded (who) VALUES (?)", who);
  }
}
