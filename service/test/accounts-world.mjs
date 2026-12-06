// The service with many Accounts, under Node (#334): the real Worker, the real
// directory and each Account's real register on Node's SQLite, and stand-in Channel
// objects that keep Transcripts. Access tokens are signed here, as Access signs them.
// `restart()` makes fresh instances over the same storage, as a deploy does.
import assert from "node:assert/strict";
import { register } from "node:module";
import { sqlStorage } from "./sql-storage.mjs";

// Lets Node load the Worker: a stand-in for cloudflare:workers, and ".ts" on its imports.
register(
  "data:text/javascript," +
    encodeURIComponent(`
      export function resolve(spec, ctx, next) {
        if (spec === "cloudflare:workers")
          return { shortCircuit: true, url: "data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }" };
        return next(/^\\.\\/[\\w-]+$/.test(spec) ? spec + ".ts" : spec, ctx);
      }`),
);
// Workers' own, for the test token; Node has none.
crypto.subtle.timingSafeEqual ??= (a, b) => Buffer.from(a).equals(Buffer.from(b));

const { Account } = await import("../src/account.ts");
const { Directory } = await import("../src/directory.ts");
const worker = (await import("../src/index.ts")).default;

export const TOKEN = "the-test-token";
/** The service's sender, as the EMAIL_FROM var gives it, and stand-ins for the MAILJET_API_KEY and MAILJET_SECRET_KEY secrets (#496). */
export const SENDER = "popsradio@example.com";
export const MAILJET_KEYS = { MAILJET_API_KEY: "mj-test-key", MAILJET_SECRET_KEY: "mj-test-secret" };
const TEAM = "team.cloudflareaccess.com";
const AUD = "aud-of-the-portal-app";

const pair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const keys = [{ ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" }];
globalThis.fetch = async (url) => {
  assert.equal(String(url), `https://${TEAM}/cdn-cgi/access/certs`);
  return Response.json({ keys });
};
const b64url = (bytes) => Buffer.from(bytes).toString("base64url");
const part = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));

/** The "Pop's Radio sign-in" Access app's audience (#319, #321), apart from the Portal's. */
export const SIGN_IN_AUD = "aud-of-the-sign-in-app";

/** An Access token for `claims`, such as {email} or {common_name} for a service token. `key`: sign with another key instead. */
export async function accessToken(claims, { key = pair.privateKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = `${part({ alg: "RS256", kid: "k1", typ: "JWT" })}.${part({ aud: [AUD], iss: `https://${TEAM}`, iat: now, exp: now + 3600, ...claims })}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head));
  return `${head}.${b64url(new Uint8Array(sig))}`;
}

/** An Access token from the sign-in app (#321) for `email`, as Access hands it to POST /radio/sign-in. `claims` override any. */
export const signInToken = (email, claims = {}, opts) => accessToken({ aud: [SIGN_IN_AUD], email, ...claims }, opts);

/** ctx.storage.transactionSync, on Node's SQLite: `fn` whole, or rolled back if it throws (#336). */
function transaction(s, fn) {
  s.exec("SAVEPOINT tx");
  try {
    const r = fn();
    s.exec("RELEASE tx");
    return r;
  } catch (e) {
    s.exec("ROLLBACK TO tx");
    s.exec("RELEASE tx");
    throw e;
  }
}

/** The id the stand-in namespace gives the object named `name`, as `idFromName(name).toString()` would. */
export const idOf = (name) => `id(${name})`;
/** The first Account's id: its register is the object today's one Account has always had. */
export const FIRST = idOf("account");

/**
 * A service. `vars` are its plain vars and secrets. `stores` holds each object's SQL
 * storage by id, and `transcripts` each Channel object's kept Transcripts by its name;
 * pass in another world's to carry them over.
 */
export function world(vars = {}, { stores = new Map(), transcripts = new Map(), channelCalls = [], hints = new Map(), made = { n: 0 } } = {}) {
  const sql = (id) => {
    if (!stores.has(id)) stores.set(id, sqlStorage());
    return stores.get(id);
  };
  const registers = new Map();
  /** When each object's alarm is set for (#332: the directory's, for erasing Applications). */
  const alarms = { directory: null };
  let dir = null;
  /**
   * The recording stand-in for Mailjet's Send API (#338, #496): every email the outbox
   * sent, in order, as {from, to, subject, text, html}, and each request as Mailjet got it
   * in `requests`. While not `up`, it answers 201 with the message's Status "error", as
   * Mailjet does for a message it won't send. `fetch` may be replaced, say to throw as a
   * network failure does.
   */
  const outbox = {
    sent: [],
    requests: [],
    up: true,
    async fetch(url, init) {
      const body = JSON.parse(init.body);
      outbox.requests.push({ url, method: init.method, headers: init.headers, body });
      if (!outbox.up) return Response.json({ Messages: [{ Status: "error", Errors: [{ ErrorCode: "send-0008", StatusCode: 403 }] }] }, { status: 201 });
      for (const m of body.Messages) {
        outbox.sent.push({ from: m.From.Email, to: m.To[0].Email, subject: m.Subject, text: m.TextPart, html: m.HTMLPart });
      }
      return Response.json({ Messages: body.Messages.map((m) => ({ Status: "success", To: [{ Email: m.To[0].Email, MessageUUID: "u", MessageID: 1 }] })) }, { status: 201 });
    },
  };
  /**
   * The stand-in clock for Invites (#338): `clock.ahead` ms past the real time, or `clock.at`
   * when set, for a quota's day (#342). Access tokens keep the real time.
   */
  const clock = { ahead: 0, at: undefined };
  /** Turnstile's stand-in (#331): passes the token "good" while `up`; null (couldn't ask) when not. Every check, in order. */
  const turnstile = { up: true, seen: [], verify: async (token, ip) => (turnstile.seen.push([token, ip]), turnstile.up ? token === "good" : null) };
  const env = {
    TURNSTILE: turnstile,
    MAILJET: (url, init) => outbox.fetch(url, init),
    ...MAILJET_KEYS,
    EMAIL_FROM: SENDER,
    CLOCK: () => clock.at ?? Date.now() + clock.ahead,
    ACCESS_AUD: AUD,
    SIGN_IN_AUD,
    ACCESS_TEAM_DOMAIN: TEAM,
    TEST_TOKEN: TOKEN,
    ADMIN_PLACEHOLDER: "on",
    FAKE_TRANSCRIPT: "Dinner's at six",
    FIRST_ACCOUNT_OWNERS: "chris@example.com Richard@Example.com",
    ...vars,
    ACCOUNT: {
      idFromName: (name) => ({ toString: () => idOf(name) }),
      idFromString: (id) => id,
      /** A new Account's id (#336): a new object's, never one that exists. */
      newUniqueId: () => ({ toString: () => idOf(`unique-${++made.n}`) }),
      get(id, options) {
        assert.equal(typeof id, "string", "a register is reached by its Account's id");
        // The location hint each object was first got with (#336): only the first get() places it.
        if (!hints.has(id)) hints.set(id, options?.locationHint ?? null);
        if (!registers.has(id)) registers.set(id, new Account({ storage: { sql: sql(id) } }, env));
        return registers.get(id);
      },
    },
    DIRECTORY: {
      idFromName: (name) => (assert.equal(name, "directory"), name),
      get: () => (dir ??= new Directory({ storage: { sql: sql("directory"), setAlarm: async (at) => void (alarms.directory = at), transactionSync: (fn) => transaction(sql("directory"), fn) } }, env)),
    },
    CHANNEL: {
      idFromName: (name) => name,
      get: (object, options) => (hints.has(object) || hints.set(object, options?.locationHint ?? null), {
        place: async (region) => void channelCalls.push(["place", object, region]),
        suspend: async (on) => void channelCalls.push(["suspend", object, on]),
        fetch: async (request) => (channelCalls.push(["join", object, new URL(request.url).searchParams.get("name")]), new Response(`joined ${object}`)),
        transcripts: async (before) => (transcripts.get(object) ?? []).filter((t) => t.at < before),
        isPrivate: async () => false,
        channels: async (radios) => (channelCalls.push(["channels", object, radios]), 0),
        transcript: async (who, spurt, text) => (channelCalls.push(["transcript", object, who, spurt, text]), "sent"),
        setArchived: async (archived) => void channelCalls.push(["setArchived", object, archived]),
        erase: async () => (channelCalls.push(["erase", object]), void transcripts.delete(object)),
        radiosOn: async () => [],
        closeRadio: async (radio) => (channelCalls.push(["closeRadio", object, radio]), 0),
        suspend: async (closed) => void channelCalls.push(["suspend", object, closed]),
      }),
    },
  };

  /** The Worker's answer to `path`, as the test token, a Person (`as` an email) or a service token (`as` `service:<id>`). */
  async function call(path, { method = "GET", body, rawBody, as, token, headers = {}, cf } = {}) {
    const h = { ...headers };
    if (as) h["Cf-Access-Jwt-Assertion"] = await accessToken(as.startsWith("service:") ? { common_name: as.slice(8) } : { email: as });
    if (body !== undefined) h["Content-Type"] = "application/json";
    const url = new URL(`https://pops-api.chrisbarlow.nz${path}`);
    if (token) url.searchParams.set("token", token);
    const sent = rawBody ?? (body !== undefined ? JSON.stringify(body) : undefined);
    const request = new Request(url, { method, headers: h, ...(sent !== undefined && { body: sent }), ...(sent instanceof ReadableStream && { duplex: "half" }) });
    // Where Cloudflare says the request came from (#336: an Account's default region).
    if (cf) Object.defineProperty(request, "cf", { value: cf });
    return worker.fetch(request, env);
  }

  /** Joins a Channel by name as the test token, as a Radio does; the object it reached, or the refusal. */
  async function join(channel, name = "Pop", token = TOKEN) {
    const before = channelCalls.length;
    const r = await call(`/channel/${channel}/ws?name=${name}`, { token, headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "overline.v1" } });
    const reached = channelCalls.slice(before).find((c) => c[0] === "join");
    return reached ? reached[1] : `${r.status} ${(await r.text()).trim()}`;
  }

  return {
    env,
    call,
    join,
    stores,
    transcripts,
    channelCalls,
    /** The location hint each object (an Account's register, a Channel's object) was first got with, or null for none (#336). */
    hints,
    outbox,
    clock,
    turnstile,
    alarms,
    /** The register of Account `id`, as its object sees itself. */
    register: (id) => env.ACCOUNT.get(id),
    /** The directory's own storage, for setting up Accounts this ticket can't make yet. */
    directorySql: () => sql("directory"),
    /**
     * Puts `who` in Account `account` with `role`, in both the register and the directory,
     * as adding a Person (#338) will. For setting up tests: the Account's record of
     * changes gets the register's `added` entry.
     */
    async seat(who, account, role) {
      await env.DIRECTORY.get().firstAccount(); // the first Account moves in before anyone is seated
      env.ACCOUNT.get(account).addPerson(who, role);
      sql("directory").exec("INSERT OR IGNORE INTO accounts (id, created) VALUES (?, 0)", account);
      sql("directory").exec("INSERT INTO persons (who, account, role) VALUES (?, ?, ?)", who.toLowerCase(), account, role);
    },
    /** A fresh service over the same storage, as after a deploy. */
    restart: (more = {}) => world({ ...vars, ...more }, { stores, transcripts, channelCalls, hints, made }),
  };
}
