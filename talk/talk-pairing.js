// talk.html as a paired Radio (#284): its own key, the Pairing code, the Channel list,
// and the signed URLs for joining and Transcripts by reference. RFC 0003 (keys and
// pairing) and RFC 0004 (the Channel list and joining by reference) are the contract.
// No DOM, so node --test checks it against a stand-in service.
//
//   const service = new RadioService({ base, store: idbStore() });
//   await service.pair();      // { state: "waiting", code, expires, qr } | { state: "paired", name }
//                              // | { state: "removed" } (a new key is made) | { state: "error", why }
//                              // | { state: "busy", retryAfter } (asked too soon: 429)
//   await service.channels();  // { state: "list", radio, list } | { state: "pairing" }
//                              // | { state: "removed" } | { state: "error", why } | { state: "busy", retryAfter }
//   await service.joinUrl(ref, token);  // wss://…/ref/<ref>/ws?token=…&key=…&ts=…&nonce=…&sig=…

import { signUrl, q } from "./talk-sign.js";
import { radioKey, newRadioKey } from "./talk-key.js";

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
  constructor({ base, store, fetchImpl = (...a) => globalThis.fetch(...a), now = () => Date.now() }) {
    Object.assign(this, { base: base.replace(/\/+$/, ""), store, fetchImpl, now });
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
  async #request(method, path, json) {
    const body = json === undefined ? undefined : JSON.stringify(json);
    for (let attempt = 0; ; attempt++) {
      let r;
      try {
        const url = await this.sign(method, this.base + path, body);
        r = await this.fetchImpl(url, { method, body, ...(body && { headers: { "Content-Type": "application/json" } }) });
      } catch (e) {
        return { status: 0, why: e.message || String(e) };
      }
      const date = Date.parse(r.headers.get("date") ?? "");
      const learnt = !Number.isNaN(date);
      if (learnt) this.offset = date - this.now();
      const answer = { status: r.status, body: await r.json().catch(() => null), retryAfter: Number(r.headers.get("retry-after")) || 0 };
      if (answer.status === 401 && isClock(answer.body) && attempt === 0 && learnt) continue;
      if (answer.status === 410) {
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
      return list.length ? { state: "list", radio: a.body.radio, list } : { state: "pairing" };
    }
    if (a.status === 403) return { state: "pairing" };
    if (a.status === 410) return { state: "removed" };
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

/** The clock refusal: the protocol writes `Clock`, the service sends `clock`, so case is ignored. */
const isClock = (body) => typeof body?.error === "string" && body.error.toLowerCase() === "clock";

/** What an answer that isn't the one hoped for means. A 429 is "busy": ask again after retryAfter s. */
function problem(a) {
  // The service's rates: one /radio/pair every 2 s, one list a second. The service exposes
  // Retry-After to the page (CORS); without one, 2 s covers both.
  if (a.status === 429) return { state: "busy", retryAfter: a.retryAfter || 2 };
  if (a.status === 0) return { state: "error", why: `can't reach the Channel service (${a.why})` };
  if (a.status === 401 && isClock(a.body)) return { state: "error", why: "this device's clock is more than 5 minutes out: set it right and reload" };
  const why = a.body?.error ? `${a.status} ${a.body.error}` : `HTTP ${a.status}`;
  return { state: "error", why, retryAfter: a.retryAfter };
}

/**
 * The pairing screen's loop: register, show the code, and ask again every 5 s until an
 * Admin has added this Radio, then fetch the Channel list and hand it over.
 * onCode({ code, expires, qr }) each answer; onPaired({ radio, list }) once; onProblem(why).
 */
export class Pairing {
  constructor({ service, onCode, onPaired, onProblem, timers = globalThis }) {
    Object.assign(this, { service, onCode, onPaired, onProblem, timers });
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
    if (a.state === "waiting") this.onCode(a);
    else if (a.state === "removed") wait = 0; // a new key was made: register it now
    else if (a.state === "busy") wait = a.retryAfter * 1000; // asked too soon (a reload, say): not a problem to show
    else if (a.state === "error") {
      this.onProblem(a.why);
      wait = Math.max(POLL_MS, (a.retryAfter || 0) * 1000);
    } else if (a.state === "paired") {
      const got = await this.service.channels().catch((e) => ({ state: "error", why: e.message || String(e) }));
      if (!live()) return;
      if (got.state === "list") {
        this.running = false;
        return this.onPaired(got);
      }
      if (got.state === "error") this.onProblem(got.why);
    }
    this.timer = this.timers.setTimeout(() => this.#poll(run), wait);
  }
}
