// Two admin requests that archive and bring back the same Channel at the same moment
// (#256): whatever the order of their steps, the register and the Channel's object
// must agree at the end. Runs the real admin route over the real Account (on Node's
// SQLite) and the real Channel (on fake-channel's storage).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { channel } from "./fake-channel.mjs"; // also lets Node load the service's .ts files

const { Account } = await import("../src/account.ts");
const { admin } = await import("../src/admin.ts");
// Workers has it, Node doesn't; the admin route checks the token with it.
crypto.subtle.timingSafeEqual ??= (a, b) => Buffer.from(a).equals(Buffer.from(b));

/** SqlStorage over an in-memory SQLite, as much of it as the Account uses. */
function sqlStorage() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query, ...params) {
      const rows = db.prepare(query).all(...params);
      const rowsWritten = /^\s*(INSERT|UPDATE|DELETE)/i.test(query) ? db.prepare("SELECT changes() AS n").get().n : 0;
      return { toArray: () => rows, one: () => (assert.equal(rows.length, 1), rows[0]), rowsWritten };
    },
  };
}

/** A stub that holds the request before its `holdAt`-th call (1-based) until `gate` resolves. */
function stubs(target, counter) {
  return new Proxy(target, {
    get: (t, method) => async (...args) => {
      if (++counter.calls === counter.holdAt) {
        counter.held();
        await counter.gate;
      }
      return t[method](...args);
    },
  });
}

async function world() {
  const reg = new Account({ storage: { sql: sqlStorage() } }, {});
  const { ref } = reg.create("kitchen", "local");
  const c = await channel(new Map());
  // One request's env: its own counter, the shared register and Channel object.
  const env = (counter) => ({
    ADMIN_PLACEHOLDER: "on",
    TEST_TOKEN: "t",
    ACCOUNT: { idFromString: (id) => id, get: () => stubs(reg, counter) },
    // The test token's Account is the first (#334); asking the directory isn't a step that's held.
    DIRECTORY: { idFromName: (n) => n, get: () => ({ firstAccount: async () => "first" }) },
    CHANNEL: { idFromName: (n) => n, get: (n) => (assert.equal(n, ref), stubs(c.ch, counter)) },
  });
  const patch = (archived, counter = {}) => {
    const url = new URL(`http://x/admin/channels/${ref}?token=t`);
    return admin(new Request(url, { method: "PATCH", body: JSON.stringify({ archived }) }), env(counter), url);
  };
  const listed = () => reg.list().find((e) => e.ref === ref).archived;
  const refused = async () => (await c.connect("Probe")).status === 400;
  // The record of changes (#252), oldest first, without the creating.
  const recorded = () => reg.changes(500).reverse().slice(1).map((e) => e.action);
  return { patch, listed, refused, recorded };
}

for (const [a, b] of [
  [false, true],
  [true, false],
]) {
  for (const start of [true, false]) {
    test(`A sets archived ${a} and B sets ${b}, from ${start}: B runs whole at each of A's steps, and both sides agree`, async () => {
      for (let holdAt = 1; holdAt <= 4; holdAt++) {
        const { patch, listed, refused, recorded } = await world();
        assert.equal((await patch(start)).status, 200);

        let release, held;
        const reached = new Promise((r) => (held = r));
        const counter = { calls: 0, holdAt, gate: new Promise((r) => (release = r)), held: () => held(true) };
        const doneA = patch(a, counter);
        if (!(await Promise.race([reached, doneA.then(() => false)]))) break; // A made fewer calls: every step tried
        assert.equal((await patch(b)).status, 200, "B goes through");
        release();
        assert.equal((await doneA).status, 200, "A goes through");

        assert.equal(await refused(), listed(), `held before A's call ${holdAt}: the register says archived ${listed()}, the object ${(await refused()) ? "refuses" : "lets in"} joins`);
        // Each PATCH that got through is one entry (#252), in the order the register took
        // them, so the newest says what the register says.
        const said = (on) => (on ? "archived" : "brought back");
        const log = recorded();
        assert.equal(log.length, 3, `held before A's call ${holdAt}: one entry for each of the three PATCHes (${log.join(", ")})`);
        assert.equal(log[0], said(start));
        assert.deepEqual(log.slice(1).sort(), [said(a), said(b)].sort());
        assert.equal(log[2], said(listed()), "the newest entry is what the register says");
      }
    });
  }
}
