// A Durable Object stub has its own `id`, `name`, `fetch` and `connect`, which hide a
// method of the same name called over RPC: `/portal/api/accounts` answered 500 with
// "reg.name is not a function" when the Account had a `name()` method. The test world's
// stand-in stubs are the objects themselves, so only this catches it.
import { test } from "node:test";
import assert from "node:assert/strict";
import "./accounts-world.mjs";

const { Account } = await import("../src/account.ts");
const { Directory } = await import("../src/directory.ts");
const { Channel } = await import("../src/index.ts");

const STUB_OWN = ["id", "name", "fetch", "connect", "dup"];

for (const [label, cls] of [["Account", Account], ["Directory", Directory], ["Channel", Channel]]) {
  test(`${label} has no RPC method a stub's own property would hide`, () => {
    const own = Object.getOwnPropertyNames(cls.prototype).filter((m) => m !== "fetch");
    assert.deepEqual(own.filter((m) => STUB_OWN.includes(m)), []);
  });
}
