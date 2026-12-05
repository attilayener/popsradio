// The Channel's Durable Object, run under Node against a small fake of its state,
// since `wrangler dev` can't be told to evict one. `channel(stored)` makes a fresh
// instance over the Map `stored`, which stands for the storage that outlasts it.
import { register } from "node:module";

// Lets Node load src/channel.ts: a stand-in for cloudflare:workers, and ".ts" on its imports.
register(
  "data:text/javascript," +
    encodeURIComponent(`
      export function resolve(spec, ctx, next) {
        if (spec === "cloudflare:workers")
          return { shortCircuit: true, url: "data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }" };
        return next(/^\\.\\/[\\w-]+$/.test(spec) ? spec + ".ts" : spec, ctx);
      }`),
);
globalThis.WebSocketRequestResponsePair = class {};
globalThis.WebSocketPair = function () {
  return [socket(), socket()];
};
// Node's Response refuses a 101, so a 101 is a plain object; any other is a real Response.
globalThis.Response = new Proxy(globalThis.Response, {
  construct: (Real, [body, init]) => (init?.status === 101 ? { ...init, body } : new Real(body, init)),
});
const { Channel } = await import("../src/channel.ts");

function socket() {
  return {
    readyState: 1,
    sent: [],
    send(m) {
      this.sent.push(typeof m === "string" ? JSON.parse(m) : m); // a Frame is kept as its ArrayBuffer
    },
    serializeAttachment(a) {
      this.attachment = a;
    },
    deserializeAttachment() {
      return this.attachment ?? null;
    },
    close(code, reason) {
      this.readyState = 3;
      this.closedWith = [code, reason];
    },
  };
}

/**
 * A Channel instance over `stored`, with nobody on it yet. `env`: the service's, for a
 * Channel that reaches its Account (#312's pushes); none by default. `settle()` waits for
 * what it handed to waitUntil, such as a Turn's pushes.
 */
export async function channel(stored, env = {}) {
  const sockets = [];
  const pending = [];
  const ctx = {
    storage: {
      get: async (k) => stored.get(k),
      put: async (k, v) => void stored.set(k, v),
      delete: async (k) => stored.delete(k),
      list: async ({ prefix = "", end, reverse, limit } = {}) => {
        const keys = [...stored.keys()].filter((k) => k.startsWith(prefix) && (end === undefined || k < end)).sort();
        if (reverse) keys.reverse();
        return new Map(keys.slice(0, limit).map((k) => [k, stored.get(k)]));
      },
      deleteAll: async () => stored.clear(),
      setAlarm: async () => {},
      deleteAlarm: async () => {},
    },
    setWebSocketAutoResponse() {},
    getWebSocketAutoResponseTimestamp: () => null,
    blockConcurrencyWhile: (fn) => fn(),
    waitUntil: (p) => void pending.push(p),
    acceptWebSocket: (ws) => sockets.push(ws),
    getWebSockets: () => sockets,
  };
  const ch = new Channel(ctx, env);
  await new Promise((r) => setImmediate(r)); // the constructor's storage read
  // `connect` gives the Channel's Response; `join` the Member's socket. `more` is any
  // more of the query, such as `&radio=<ref>` for a join by reference.
  const connect = (name, headers = {}, more = "") => ch.fetch({ url: `http://x/?name=${encodeURIComponent(name)}${more}`, headers: new Headers(headers) });
  const settle = async () => {
    while (pending.length) await Promise.allSettled(pending.splice(0));
  };
  return { ch, connect, sockets, settle, join: async (name, more) => (await connect(name, {}, more), sockets.at(-1)) };
}
