// A small world for the paired-Radio tests (#207): the real Account on Node's SQLite,
// real Channel objects on fake-channel's storage, and a stand-in for pairing (#206)
// whose Radios the test sets. The signature checks are #206's, so the stand-in
// answers what the test tells it to.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { channel } from "./fake-channel.mjs"; // also lets Node load the service's .ts files

const { Account } = await import("../src/account.ts");
// Workers has it, Node doesn't; the token check uses it.
crypto.subtle.timingSafeEqual ??= (a, b) => Buffer.from(a).equals(Buffer.from(b));

export const TOKEN = "t";
export const KEY = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo";
export const SIGNED = `key=${KEY}&ts=1764792000000&nonce=AAECAwQFBgcICQoLDA0ODw&sig=${"s".repeat(86)}`;

/** SqlStorage over an in-memory SQLite, as much of it as the Account uses. */
function sqlStorage() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query, ...params) {
      const rows = db.prepare(query).all(...params);
      return { toArray: () => rows, one: () => (assert.equal(rows.length, 1), rows[0]) };
    },
  };
}

export async function world() {
  const reg = new Account({ storage: { sql: sqlStorage() } }, {});
  const objects = new Map(); // Channel object name -> fake-channel
  const object = async (name) => {
    if (!objects.has(name)) objects.set(name, await channel(new Map()));
    return objects.get(name);
  };
  // Every object the Account has, made up front so CHANNEL.get can be synchronous.
  const make = async (name) => {
    const c = reg.create(name, "local");
    await object(c.ref);
    return c;
  };
  for (const name of ["family", "test", "puck-test"]) await object(name);

  const radios = new Map(); // key -> record
  let refusal = null;
  const verified = [];
  const pairing = {
    async verify(request, url, body) {
      verified.push({ url: request.url, body });
      if (refusal) return refusal;
      const radio = radios.get(new URL(request.url).searchParams.get("key"));
      return radio ? { radio } : { status: 403, error: "not paired" };
    },
    radios: async () => [...radios.values()],
    allow: async () => true,
  };
  const pair = (name, channels, key = KEY) => radios.set(key, { ref: `radio-${key.slice(0, 4)}`, key, name, channels });

  const env = {
    TEST_TOKEN: TOKEN,
    ADMIN_PLACEHOLDER: "on",
    FAKE_TRANSCRIPT: "Dinner's at six",
    ACCOUNT: { idFromName: (n) => n, get: () => reg },
    CHANNEL: { idFromName: (n) => n, get: (n) => objects.get(n).ch },
  };
  return {
    reg,
    env,
    pairing,
    pair,
    radios,
    verified,
    refuse: (r) => (refusal = r),
    make,
    object: (name) => objects.get(name),
  };
}
