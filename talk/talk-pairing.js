// talk.html as a paired Radio (#284): its own key, the Pairing code, the Channel list,
// and the signed URLs for joining and Transcripts by reference. RFC 0003 (keys and
// pairing) and RFC 0004 (the Channel list and joining by reference) are the contract.
// Signing in for a Person and signing out (#324) are RFC 0006's.
// No DOM, so node --test checks it against a stand-in service.
//
//   const service = new RadioService({ base, signInUrl, store: idbStore() });
//   await service.pair();      // { state: "waiting", code, expires, qr } | { state: "paired", name }
//                              // | { state: "removed" } (a new key is made) | { state: "error", why }
//                              // | { state: "busy", retryAfter } (asked too soon: 429)
//   await service.channels();  // { state: "list", radio, list } | { state: "pairing" } (with empty: true
//                              // and radio for an empty list) | { state: "removed" } | { state: "error", why }
//                              // | { state: "busy", retryAfter } | { state: "closed", retryAfter } (the
//                              // Account is closed: 423, RFC 0008; any signed request can answer it)
//   await service.signIn({ account, name });  // { state: "signed-in", radio, person, account: { id, name } }
//                              // | { state: "choose", accounts } | { state: "provider" } (sign in there first)
//                              // | { state: "refused", error } | { state: "busy", retryAfter } | { state: "error", why }
//   await service.signOut();   // { state: "signed-out" } (a new key is made) | { state: "error", why }
//   await service.joinUrl(ref, token);  // wss://…/ref/<ref>/ws?token=…&key=…&ts=…&nonce=…&sig=…

import { signUrl, q } from "./talk-sign.js";
import { radioKey, newRadioKey } from "./talk-key.js";
import { REFUSALS } from "./talk-sign-in.js";

/** How often the pairing screen asks whether an Admin has added it (RFC 0003). */
export const POLL_MS = 5000;

/** What this Radio is, shown to the Admin in the Portal. */
export const MODEL = "browser";

/** A Pairing code as a Radio shows it: two groups of three, "K7P 2XM". */
export const showCode = (code) => `${code.slice(0, 3)} ${code.slice(3)}`;

/**
 * Which Channel to be on with a new list: the one it's on if it's still there (renamed
 * or moved makes no difference), else the one a ?channel= link names, else the first.
 * null for an empty list, which means the pairing screen.
 */
export function whereNext(list, onRef, linkName = null) {
  if (!list.length) return null;
  if (onRef && list.some((c) => c.ref === onRef)) return onRef;
  return (linkName && list.find((c) => c.name === linkName)?.ref) || list[0].ref;
}

export class RadioService {
  /**
   * `base`: the service host. `signInUrl`: where POST /radio/sign-in goes, which the sign-in
   * provider stands in front of: on the site, the page's own origin (RFC 0006).
   */
  constructor({ base, signInUrl = `${base.replace(/\/+$/, "")}/radio/sign-in`, store, fetchImpl = (...a) => globalThis.fetch(...a), now = () => Date.now() }) {
    Object.assign(this, { base: base.replace(/\/+$/, ""), signInUrl, store, fetchImpl, now });
    this.offset = 0; // the service's clock minus ours, from the last Date we could read (RFC 0003, "Clocks")
    this.kept = null;
  }

  /** The Radio's key pair: { privateKey, pub }. */
  async key() {
    this.kept ??= await radioKey(this.store);
    return this.kept;
  }

  async #renew() {
    this.kept = await newRadioKey(this.store);
  }

  /** `url` with the signature added, timed by the service's clock as far as we know it. */
  async sign(method, url, body) {
    return signUrl(await this.key(), method, url, { ts: this.now() + this.offset, body });
  }

  /**
   * A signed request: { status, body }, or { status: 0, why } if it never got an answer.
   * On 401 clock it takes the time from that answer's Date and tries once more. On 410 it
   * makes a new key, since the old one is refused for good.
   */
  async #request(method, path, json, init = {}) {
    const body = json === undefined ? undefined : JSON.stringify(json);
    for (let attempt = 0; ; attempt++) {
      let r;
      try {
        const url = await this.sign(method, /^https?:/.test(path) ? path : this.base + path, body);
        r = await this.fetchImpl(url, { method, body, ...init, ...(body && { headers: { "Content-Type": "application/json" } }) });
      } catch (e) {
        return { status: 0, why: e.message || String(e) };
      }
      const date = Date.parse(r.headers.get("date") ?? "");
      const learnt = !Number.isNaN(date);
      if (learnt) this.offset = date - this.now();
      const json = /^application\/json\b/i.test(r.headers.get("content-type") ?? "");
      const answer = {
        status: r.status,
        body: await r.json().catch(() => null),
        retryAfter: Number(r.headers.get("retry-after")) || 0,
        // A redirect not followed (a browser's opaqueredirect), or an answer that isn't JSON:
        // not the service's own, but something standing in front of it.
        theirs: r.type === "opaqueredirect" || !json,
      };
      if (answer.status === 401 && !answer.theirs && isClock(answer.body) && attempt === 0 && learnt) continue;
      if (answer.status === 410 && !answer.theirs) {
        try {
          await this.#renew();
        } catch (e) {
          return { status: 0, why: e.message || String(e) }; // the key store failed: a problem, tried again later
        }
      }
      return answer;
    }
  }

  async pair() {
    const a = await this.#request("POST", "/radio/pair", { alg: "Ed25519", model: MODEL });
    if (a.status === 200 && a.body?.state === "waiting" && typeof a.body.code === "string") {
      const { code, expires, qr } = a.body;
      return { state: "waiting", code, expires, qr };
    }
    if (a.status === 200 && a.body?.state === "paired") return { state: "paired", name: a.body.name };
    if (a.status === 410) return { state: "removed" };
    return problem(a);
  }

  async channels() {
    const a = await this.#request("GET", "/radio/channels");
    if (a.status === 200 && Array.isArray(a.body?.list)) {
      const list = a.body.list.filter((c) => typeof c?.ref === "string" && typeof c.name === "string").map(({ ref, name }) => ({ ref, name }));
      // Empty: the pairing screen for a Radio paired by code; a signed-in one asks for Channels.
      return list.length ? { state: "list", radio: a.body.radio, list } : { state: "pairing", empty: true, radio: a.body.radio };
    }
    if (a.status === 403) return { state: "pairing" };
    if (a.status === 410) return { state: "removed" };
    return problem(a);
  }

  /**
   * POST /radio/sign-in (RFC 0006), to the sign-in URL, without following redirects. Any
   * answer that isn't the service's own JSON from its table is the provider's: "provider",
   * sign in there first. 410: the key was removed, so a new one signs in instead, once.
   * `account`: as a choose answer gave it. `name`: the Member name asked for, or none.
   */
  async signIn({ account, name } = {}) {
    const asked = name?.trim();
    const body = { alg: "Ed25519", model: MODEL, ...(asked && { name: asked }), ...(account && { account }) };
    for (let attempt = 0; ; attempt++) {
      const a = await this.#request("POST", this.signInUrl, body, { redirect: "manual", credentials: "same-origin" });
      if (a.status === 0 && !a.theirs) return problem(a);
      if (a.theirs || !fromSignIn(a)) return { state: "provider" };
      const b = a.body;
      if (a.status === 200 && b.state === "signed-in") return { state: "signed-in", radio: b.radio, person: b.person, account: { id: b.account.id, name: b.account.name } };
      if (a.status === 200) return { state: "choose", accounts: b.accounts.map(({ id, name }) => ({ id, name })) };
      if (a.status === 410 && attempt === 0) continue; // #request made the new key
      if (REFUSED.includes(b.error)) return { state: "refused", error: b.error };
      return problem(a);
    }
  }

  /** POST /radio/sign-out (RFC 0006): the key is given up and a new one made, as after a 410. */
  async signOut() {
    const a = await this.#request("POST", "/radio/sign-out", {});
    if (a.status === 410) return { state: "signed-out" }; // removed already: #request made the new key
    // 403 Not paired: the service doesn't know the key, so it's no one's; a new one is right too.
    if ((a.status === 200 && a.body?.state === "signed-out") || a.status === 403) {
      try {
        await this.#renew();
      } catch (e) {
        return { state: "error", why: e.message || String(e) };
      }
      return { state: "signed-out" };
    }
    return problem(a);
  }

  /** The WebSocket join by reference (RFC 0004): signed, with the token while it lasts, and no name. */
  joinUrl(ref, token) {
    // TEMPORARY(hack day): the shared test token, inside the signed query.
    return this.sign("GET", `${this.base.replace(/^http/, "ws")}/ref/${q(ref)}/ws?token=${q(token)}`);
  }

  /** POST /transcribe by reference, signed over the WAV. */
  transcribeUrl(token, { ref, who, spurt }, wav) {
    // TEMPORARY(hack day): the shared test token, as on the join.
    return this.sign("POST", `${this.base}/transcribe?token=${q(token)}&ref=${q(ref)}&who=${who}&spurt=${spurt}`, wav);
  }

  /** GET /transcripts by reference, signed. */
  transcriptsUrl(token, ref, before) {
    // TEMPORARY(hack day): the shared test token, as on the join.
    return this.sign("GET", `${this.base}/transcripts?token=${q(token)}&ref=${q(ref)}&before=${before}`);
  }
}

/** The sign-in refusals a person can act on: the ones the page words. */
const REFUSED = Object.keys(REFUSALS);

/** /radio/sign-in's own refusals by status, as its table has them; null: any JSON error. */
const SIGN_IN_ERRORS = {
  400: null,
  401: ["bad signature", "clock", "replayed"],
  403: ["not in an account", "bad origin"],
  404: ["no such account"],
  409: ["already paired", "name taken"],
  410: ["removed"],
  415: null,
  423: ["account closed"],
  429: ["too many"],
};

/**
 * Whether a sign-in answer is the service's own, from its table: a signed-in or choose
 * answer, or a refusal it lists. Anything else, such as the provider's own 401, 403 or 404,
 * means "not signed in at the provider". So does 401 Not signed in: its token was refused.
 */
function fromSignIn({ status, body: b }) {
  if (status === 200) {
    if (b?.state === "signed-in") return typeof b.radio === "string" && typeof b.person === "string" && typeof b.account?.id === "string" && typeof b.account.name === "string";
    return b?.state === "choose" && Array.isArray(b.accounts) && b.accounts.every((x) => typeof x?.id === "string" && typeof x.name === "string");
  }
  if (typeof b?.error !== "string" || !(status in SIGN_IN_ERRORS)) return false;
  const known = SIGN_IN_ERRORS[status];
  return known === null || known.includes(b.error.toLowerCase());
}

/** The clock refusal: the protocol writes `Clock`, the service sends `clock`, so case is ignored. */
const isClock = (body) => typeof body?.error === "string" && body.error.toLowerCase() === "clock";

/** What an answer that isn't the one hoped for means. A 429 is "busy": ask again after retryAfter s. */
function problem(a) {
  // The service's rates: one /radio/pair every 2 s, one list a second. The service exposes
  // Retry-After to the page (CORS); without one, 2 s covers both.
  if (a.status === 429) return { state: "busy", retryAfter: a.retryAfter || 2 };
  // The Account is closed (RFC 0008): check again after Retry-After, keeping the key.
  if (a.status === 423 && !a.theirs) return { state: "closed", retryAfter: a.retryAfter };
  if (a.status === 0) return { state: "error", why: `can't reach the Channel service (${a.why})` };
  if (a.status === 401 && isClock(a.body)) return { state: "error", why: "this device's clock is more than 5 minutes out: set it right and reload" };
  const why = a.body?.error ? `${a.status} ${a.body.error}` : `HTTP ${a.status}`;
  return { state: "error", why, retryAfter: a.retryAfter };
}

/**
 * The pairing screen's loop: register, show the code, and ask again every 5 s until an
 * Admin has added this Radio, then fetch the Channel list and hand it over.
 * onCode({ code, expires, qr }) each answer; onPaired({ radio, list }) once; onProblem(why);
 * onClosed({ retryAfter }) once, if it was added to an Account that is closed (RFC 0008).
 */
export class Pairing {
  constructor({ service, onCode, onPaired, onProblem, onClosed = () => {}, timers = globalThis }) {
    Object.assign(this, { service, onCode, onPaired, onProblem, onClosed, timers });
    this.timer = null;
    this.run = 0; // goes up at each start and stop, so a poll still out from before is dropped
    this.running = false;
  }

  async start() {
    this.stop();
    this.running = true;
    await this.#poll(this.run);
  }

  stop() {
    this.run++;
    this.running = false;
    if (this.timer) this.timers.clearTimeout(this.timer);
    this.timer = null;
  }

  async #poll(run) {
    const live = () => this.running && this.run === run;
    this.timer = null;
    if (!live()) return;
    let wait = POLL_MS;
    let a;
    try {
      a = await this.service.pair();
    } catch (e) {
      a = { state: "error", why: e.message || String(e) }; // the key store failed, say
    }
    if (!live()) return;
    if (a.state === "closed") {
      this.running = false;
      return this.onClosed(a);
    }
    if (a.state === "waiting") this.onCode(a);
    else if (a.state === "removed") wait = 0; // a new key was made: register it now
    else if (a.state === "busy") wait = a.retryAfter * 1000; // asked too soon (a reload, say): not a problem to show
    else if (a.state === "error") {
      this.onProblem(a.why);
      wait = Math.max(POLL_MS, (a.retryAfter || 0) * 1000);
    } else if (a.state === "paired") {
      const got = await this.service.channels().catch((e) => ({ state: "error", why: e.message || String(e) }));
      if (!live()) return;
      if (got.state === "list" || got.state === "closed") {
        this.running = false;
        return got.state === "list" ? this.onPaired(got) : this.onClosed(got);
      }
      if (got.state === "error") this.onProblem(got.why);
    }
    this.timer = this.timers.setTimeout(() => this.#poll(run), wait);
  }
}
