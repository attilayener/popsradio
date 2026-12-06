// A world for the paired-Radio tests (#207): the real Worker, directory and registers
// of accounts-world.mjs, with real Channel objects (fake-channel.mjs) so a test can see
// what each connection hears. Radios pair as real ones do (#206): a key registers through
// POST /radio/pair and an Owner adds it in their Account through the Portal, and every
// request the Radio makes is signed with its key (RFC 0003).
import assert from "node:assert/strict";
import { channel } from "./fake-channel.mjs";
import { world as accountsWorld, FIRST, TOKEN } from "./accounts-world.mjs";
import { testRadio } from "./pair-radio.mjs";

export { FIRST, TOKEN };
/** A second Account, with Bea as its Owner. */
export const B = "id(bea)";
export const WS = { Upgrade: "websocket", "Sec-WebSocket-Protocol": "overline.v1" };
const OWNER = { [FIRST]: "chris@example.com", [B]: "bea@example.com" };

export async function world() {
  const w = accountsWorld();
  assert.equal((await w.call("/admin/channels", { token: TOKEN })).status, 200, "the first Account moves in");
  await w.seat("bea@example.com", B, "owner");

  const objects = new Map(); // a Channel's object name -> fake-channel
  for (const name of ["family", "test", "puck-test"]) objects.set(name, await channel(new Map(), w.env));
  w.env.CHANNEL = { idFromName: (n) => n, get: (n) => objects.get(n).ch };

  /** A new Channel in `account`, with its object. */
  const make = async (name, account = FIRST) => {
    const c = w.register(account).create(name, OWNER[account]);
    objects.set(w.register(account).resolve(name).object, await channel(new Map(), w.env));
    return c;
  };
  /** The fake-channel of the Channel `name` in `account`. */
  const object = (name, account = FIRST) => objects.get(w.register(account).resolve(name).object);

  /** A Radio paired in `account` as `name` with `channels` (refs, in order): its key, its ref, and a way to send signed requests. */
  async function pair(name, channels, account = FIRST) {
    const radio = await testRadio();
    const body = JSON.stringify({ alg: "Ed25519", model: "R1" });
    const url = new URL(await radio.signUrl("POST", "https://pops-api.chrisbarlow.nz/radio/pair", body));
    const { code } = await (await w.call(url.pathname + url.search, { method: "POST", rawBody: body, headers: { "Content-Type": "application/json" } })).json();
    const added = await w.call("/portal/api/radios", { method: "POST", as: OWNER[account], headers: { "Pops-Account": account }, body: { code, name, channels } });
    assert.equal(added.status, 201, `${name} is added`);
    const { ref } = await added.json();
    return { key: radio.key, ref, radio, call: signer(radio) };
  }

  /** A way to send `path` (with any query of its own) signed with `radio`'s key. `signedBody`: sign over this instead of what is sent. */
  const signer =
    (radio) =>
    async (path, { method = "GET", rawBody, headers, token, signedBody = rawBody } = {}) => {
      const u = new URL(path, "https://pops-api.chrisbarlow.nz");
      if (token) u.searchParams.set("token", token);
      // The test Radio hashes a string's UTF-8: a body here is ASCII and zeros, as a silent WAV is.
      const text = signedBody === undefined ? "" : Buffer.from(signedBody).toString("utf8");
      const signed = new URL(await radio.signUrl(method, u.href, text, { query: u.search.slice(1) }));
      return w.call(signed.pathname + signed.search, { method, rawBody, headers });
    };

  return { ...w, make, object, pair, signer, objects };
}

/** Lets a test move the clock on, past the Channel list's one-a-second limit. */
export function clock() {
  const real = Date.now;
  let ahead = 0;
  Date.now = () => real() + ahead;
  return {
    tick: (ms = 1001) => void (ahead += ms),
    restore: () => void (Date.now = real),
  };
}
