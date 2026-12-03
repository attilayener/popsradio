// Unit tests for the Channel's Transcribe / Private mode (#123): the mode is kept
// in the Channel's storage, so a fresh Channel instance (after the old one is
// evicted with everyone off) still has it. The Durable Object runs here against a
// small fake of its state, since `wrangler dev` can't be told to evict one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// Lets Node load src/channel.ts: a stand-in for cloudflare:workers, and ".ts" on its imports.
register(
  "data:text/javascript," +
    encodeURIComponent(`
      export function resolve(spec, ctx, next) {
        if (spec === "cloudflare:workers")
          return { shortCircuit: true, url: "data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }" };
        return next(/^\\.\\/\\w+$/.test(spec) ? spec + ".ts" : spec, ctx);
      }`),
);
globalThis.WebSocketRequestResponsePair = class {};
globalThis.WebSocketPair = function () {
  return [socket(), socket()];
};
globalThis.Response = class {
  constructor(_body, init) {
    Object.assign(this, init);
  }
};
const { Channel } = await import("../src/channel.ts");

function socket() {
  return {
    readyState: 1,
    sent: [],
    send(m) {
      this.sent.push(JSON.parse(m));
    },
    serializeAttachment(a) {
      this.attachment = a;
    },
    deserializeAttachment() {
      return this.attachment ?? null;
    },
    close() {},
  };
}

/** A Channel instance over `stored`, with nobody on it yet. */
async function channel(stored) {
  const sockets = [];
  const ctx = {
    storage: {
      get: async (k) => stored.get(k),
      put: async (k, v) => void stored.set(k, v),
      delete: async (k) => stored.delete(k),
      setAlarm: async () => {},
      deleteAlarm: async () => {},
    },
    setWebSocketAutoResponse() {},
    getWebSocketAutoResponseTimestamp: () => null,
    blockConcurrencyWhile: (fn) => fn(),
    acceptWebSocket: (ws) => sockets.push(ws),
    getWebSockets: () => sockets,
  };
  const ch = new Channel(ctx, {});
  await new Promise((r) => setImmediate(r)); // the constructor's storage read
  return { ch, join: async (name) => (await ch.fetch({ url: `http://x/?name=${name}` }), sockets.at(-1)) };
}

test("the mode survives a fresh Channel instance", async () => {
  const stored = new Map();
  const first = await channel(stored);
  const pop = await first.join("Pop");
  const chris = await first.join("Chris");
  assert.equal(pop.sent[0].private, false, "a new Channel starts as Transcribe");
  assert.equal(await first.ch.transcript(1, 0, "before"), "sent");

  await first.ch.webSocketMessage(chris, '{"t":"private","on":true}');
  const told = { t: "private", on: true, who: 2, name: "Chris" };
  assert.deepEqual(pop.sent.at(-1), told);
  assert.deepEqual(chris.sent.at(-1), told);

  const fresh = await channel(stored);
  assert.equal(await fresh.ch.isPrivate(), true, "/transcribe's check, with nobody on");
  const later = await fresh.join("Later");
  assert.equal(later.sent[0].t, "joined");
  assert.equal(later.sent[0].private, true);
  assert.equal(await fresh.ch.transcript(1, 1, "hush"), "private");
  assert.ok(!later.sent.some((m) => m.t === "transcript"));

  await fresh.ch.webSocketMessage(later, '{"t":"private","on":false}');
  assert.deepEqual(later.sent.at(-1), { t: "private", on: false, who: 1, name: "Later" });
  assert.equal(await (await channel(stored)).ch.isPrivate(), false);
});
