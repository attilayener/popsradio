// Unit tests for choosing the Overline version from a Radio's Sec-WebSocket-Protocol
// offer (RFC 0001, docs/rfcs/0001-overline-subprotocol.md; #150).
import { test } from "node:test";
import assert from "node:assert/strict";
import { agree, NO_VERSION } from "../src/subprotocol.ts";

test("overline.v1 offered: answers overline.v1, version 1", () => {
  assert.deepEqual(agree("overline.v1"), { version: 1, protocol: "overline.v1" });
});

test("several offered, newest first: picks the highest it speaks", () => {
  assert.deepEqual(agree("overline.v9, overline.v1"), { version: 1, protocol: "overline.v1" });
  assert.deepEqual(agree("overline.v1,overline.v9"), { version: 1, protocol: "overline.v1" });
});

test("unknown values beside overline.v1 are ignored", () => {
  assert.deepEqual(agree("chat, overline.v1"), { version: 1, protocol: "overline.v1" });
});

test("nothing offered (the move period): version 1, no subprotocol sent back", () => {
  assert.deepEqual(agree(null), { version: 1, protocol: null });
  assert.deepEqual(agree(""), { version: 1, protocol: null });
  assert.deepEqual(agree(" , "), { version: 1, protocol: null });
});

test("only unknown versions or other protocols: refused", () => {
  assert.equal(agree("overline.v9"), null);
  assert.equal(agree("chat"), null);
  assert.equal(agree("overline.v2, chat"), null);
});

test("names that aren't exactly overline.v<N> don't count", () => {
  for (const bad of ["overline.v01", "Overline.v1", "overline.v", "overline.v1.0", "overline", "overline.v0"]) {
    assert.equal(agree(bad), null, bad);
  }
});

test("the refusal's body is the RFC's text", () => {
  assert.equal(NO_VERSION, "No supported Overline version");
});

// The Channel's Durable Object, under Node (fake-channel.mjs): what its 101 carries.
const { channel } = await import("./fake-channel.mjs");

test("the Channel's 101 carries overline.v1 when offered, and joined says v 1", async () => {
  const { connect, ch } = await channel(new Map());
  const res = await connect("Pop", { "Sec-WebSocket-Protocol": "overline.v9, overline.v1" });
  assert.equal(res.status, 101);
  assert.equal(res.headers?.["Sec-WebSocket-Protocol"], "overline.v1");
  assert.equal(ch.ctx.getWebSockets()[0].sent[0].v, 1);
});

test("the Channel's 101 has no subprotocol when none was offered, and joined still says v 1", async () => {
  const { connect, ch } = await channel(new Map());
  const res = await connect("Pop");
  assert.equal(res.status, 101);
  assert.equal(res.headers, undefined);
  assert.equal(ch.ctx.getWebSockets()[0].sent[0].v, 1);
});

test("the Channel refuses an offer it can't speak and adds no Member", async () => {
  const { connect, ch } = await channel(new Map());
  const res = await connect("Pop", { "Sec-WebSocket-Protocol": "overline.v9" });
  assert.equal(res.status, 400);
  assert.equal(ch.ctx.getWebSockets().length, 0);
});
