// The Access group (#490, spec #327; set up by hand in #489): the Cloudflare Access group
// "Pop's Radio people", on both Access apps, whose emails are everyone who should get past
// Access. The directory keeps it in step with who's in an Account (src/directory.ts); this
// is the one way the service reaches it. Its interface is two calls: the group's emails
// now, and make them exactly these.
//
// Tests give the Worker a recording stand-in as the ACCESS_GROUP binding (test/access-sync.test.mjs),
// as they do the outbox, and see what the group would hold.
//
// The real one is Cloudflare's API, with CF_ACCESS_API_TOKEN (a secret), CF_ACCOUNT_ID and
// ACCESS_GROUP_ID (plain vars). Without all three, as under `wrangler dev` and before #489
// is done, there is no group: the sync is off, and the directory says so once in the log.
//
// The group's include rules are one `{"email": {"email": …}}` rule per email, as the
// dashboard's Emails selector makes them; a group holds at most 1,000 rules (Cloudflare's
// account limits), which is plenty for the beta. The service owns the group outright: each
// sync rebuilds its whole include list from the directory, so an email or any other rule
// added by hand is gone at the next sync. Only its name, exclude and require rules are
// kept as they are. The token never leaves the Authorization header: it is in no log,
// error or entry.

/** The Access group the service keeps. */
export interface AccessGroup {
  /** The group's include rules now: each email in lower case, and any rule that isn't an email as `rule:<its JSON>`. */
  emails(): Promise<string[]>;
  /** Makes the group's include rules exactly one per email of `emails`, and no other. Throws if Cloudflare refuses. */
  setEmails(emails: string[]): Promise<void>;
}

/** The most email rules a group may hold (Cloudflare's "Rules per rule group"). */
export const MOST_EMAILS = 1000;

interface AccessVars {
  ACCESS_GROUP?: AccessGroup;
  CF_ACCESS_API_TOKEN?: string;
  CF_ACCOUNT_ID?: string;
  ACCESS_GROUP_ID?: string;
}

/** The service's Access group: the ACCESS_GROUP binding if there is one, Cloudflare's with the token and both ids, otherwise null (the sync is off). */
export function accessGroupOf(env: Env): AccessGroup | null {
  const e = env as Env & AccessVars;
  if (e.ACCESS_GROUP) return e.ACCESS_GROUP;
  if (!e.CF_ACCESS_API_TOKEN || !e.CF_ACCOUNT_ID || !e.ACCESS_GROUP_ID) return null;
  return cloudflareGroup(e.CF_ACCESS_API_TOKEN, e.CF_ACCOUNT_ID, e.ACCESS_GROUP_ID);
}

/** The Stewards' emails, from STEWARDS as src/identity.ts reads it: not a service token's `service:<client id>`. */
export function stewardEmails(env: Env): string[] {
  const list = (env as Env & { STEWARDS?: string }).STEWARDS ?? "";
  return list.toLowerCase().split(/[\s,]+/).filter((w) => w.includes("@") && !w.startsWith("service:"));
}

type Rule = Record<string, unknown>;
interface Group {
  name: string;
  include: Rule[];
  exclude?: Rule[];
  require?: Rule[];
  is_default?: boolean;
}

const emailOf = (r: Rule): string | null => {
  const e = (r.email as { email?: unknown } | undefined)?.email;
  return typeof e === "string" ? e.toLowerCase() : null;
};

/**
 * The group through Cloudflare's API: GET and PUT /accounts/{account}/access/groups/{group}.
 * One instance reads the group once: setEmails() after emails() PUTs its name and other
 * rules as read, with the include list rebuilt, so a sync is one GET and at most one PUT.
 */
function cloudflareGroup(token: string, account: string, group: string): AccessGroup {
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/access/groups/${encodeURIComponent(group)}`;
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  let read: Group | null = null;
  async function call(method: "GET" | "PUT", body?: Group): Promise<Group> {
    const r = await fetch(url, { method, headers, ...(body && { body: JSON.stringify(body) }) });
    const answer = (await r.json().catch(() => null)) as { success?: boolean; result?: Group; errors?: { code?: number; message?: string }[] } | null;
    if (!r.ok || !answer?.success || !answer.result) {
      // Cloudflare's own words, which never hold the token.
      const why = (answer?.errors ?? []).map((e) => `${e.code ?? "?"} ${e.message ?? ""}`.trim()).join("; ");
      throw new Error(`Cloudflare ${method} of the Access group: ${r.status}${why ? ` (${why})` : ""}`);
    }
    return answer.result;
  }
  const current = async () => (read ??= await call("GET"));
  return {
    async emails() {
      return (await current()).include.map((r) => emailOf(r) ?? `rule:${JSON.stringify(r)}`);
    },
    async setEmails(emails) {
      if (emails.length > MOST_EMAILS) throw new Error(`${emails.length} emails: an Access group holds ${MOST_EMAILS} rules at most`);
      const g = await current();
      const body: Group = {
        name: g.name,
        include: emails.map((email) => ({ email: { email } })),
        ...(g.exclude && { exclude: g.exclude }),
        ...(g.require && { require: g.require }),
        ...(g.is_default !== undefined && { is_default: g.is_default }),
      };
      read = await call("PUT", body);
    },
  };
}
