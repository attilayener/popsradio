// Transcripts by reference (#207, RFC 0004 "Transcripts by reference"): `ref=` in place
// of `channel=` on POST /transcribe and GET /transcripts, signed as RFC 0003 says (for
// /transcribe the body hash is the WAV's, which the route hands the identity seam), through
// the real Worker. 404 for an unknown or archived reference, or another Account's; both
// `ref` and `channel` is 400.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, B, FIRST, TOKEN } from "./paired-world.mjs";

/** A second of silence as a WAV: ASCII and zeros, as the test Radio signs it. */
function wav() {
  const b = Buffer.alloc(44 + 32000);
  b.write("RIFF", 0);
  b.write("WAVE", 8);
  return b;
}
const AUDIO = { "Content-Type": "audio/wav" };
const MAX = Number.MAX_SAFE_INTEGER;

async function kitchen() {
  const w = await world();
  const c = await w.make("kitchen");
  const radio = await w.pair("Kitchen R1", [c.ref]);
  const post = (query, opts = {}) => radio.call(`/transcribe?${query}`, { method: "POST", rawBody: wav(), headers: AUDIO, ...opts });
  const list = (query) => radio.call(`/transcripts?${query}`);
  return { w, kitchen: c, radio, post, list };
}

test("POST /transcribe with ref= sends the Turn's words to that Channel, signed over the WAV", async () => {
  const { w, kitchen: c, post } = await kitchen();
  const talker = await w.object("kitchen").join("Kitchen R1");
  const r = await post(`ref=${c.ref}&who=1&spurt=3`);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { text: "Dinner's at six" });
  assert.equal(talker.sent.at(-1).t, "transcript");
  assert.equal(talker.sent.at(-1).text, "Dinner's at six");
});

test("a signature over another body is refused 401: the seam hashes the WAV it was sent", async () => {
  const { kitchen: c, post } = await kitchen();
  const other = wav();
  other.write("x", 100);
  const r = await post(`ref=${c.ref}&who=1&spurt=3`, { signedBody: other });
  assert.equal(r.status, 401);
  assert.deepEqual(await r.json(), { error: "Bad signature" });
});

test("GET /transcripts with ref= lists that Channel's kept Transcripts", async () => {
  const { w, kitchen: c, list } = await kitchen();
  await w.object("kitchen").join("Kitchen R1");
  await w.object("kitchen").ch.transcript(1, 0, "kept");
  const r = await list(`ref=${c.ref}&before=${MAX}`);
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).list.map((t) => t.text), ["kept"]);
});

test("an unknown reference is 404 No such Channel, an archived one 404 The Channel is archived", async () => {
  const { w, kitchen: c, post, list } = await kitchen();
  w.register(FIRST).setArchived(c.ref, true, "local");
  for (const [ref, error] of [
    ["f".repeat(32), "No such Channel"],
    [c.ref, "The Channel is archived"],
  ]) {
    let r = await post(`ref=${ref}&who=1&spurt=3`);
    assert.equal(r.status, 404, `/transcribe ${error}`);
    assert.deepEqual(await r.json(), { error });
    r = await list(`ref=${ref}&before=1`);
    assert.equal(r.status, 404, `/transcripts ${error}`);
    assert.deepEqual(await r.json(), { error });
  }
});

test("another Account's reference is as one in no Account, and nothing is sent there", async () => {
  const { w, post, list } = await kitchen();
  const bKitchen = await w.make("kitchen", B);
  const listener = await w.object("kitchen", B).join("Bea");
  const sent = listener.sent.length;
  for (const ref of [bKitchen.ref, "0".repeat(32)]) {
    const r = await post(`ref=${ref}&who=1&spurt=3`);
    assert.equal(`${r.status} ${await r.text()}`, '404 {"error":"No such Channel"}');
    assert.equal((await list(`ref=${ref}&before=${MAX}`)).status, 404);
  }
  assert.equal(listener.sent.length, sent);
});

test("both ref and channel is 400, and so is a ref that breaks its syntax", async () => {
  const { kitchen: c, post, list } = await kitchen();
  assert.equal((await post(`ref=${c.ref}&channel=kitchen&who=1&spurt=3`)).status, 400);
  assert.equal((await list(`ref=${c.ref}&channel=kitchen&before=1`)).status, 400);
  assert.equal((await post(`ref=no.dots&who=1&spurt=3`)).status, 400);
  assert.equal((await list(`ref=no.dots&before=1`)).status, 400);
});

test("by reference it must be a Radio's own key: the token alone 400, a removed key 410", async () => {
  const { w, kitchen: c, radio, list } = await kitchen();
  assert.equal((await w.call(`/transcripts?ref=${c.ref}&before=1`, { token: TOKEN })).status, 400);
  assert.equal((await w.call(`/transcripts?ref=${c.ref}&before=1`)).status, 400);
  assert.equal((await w.call(`/portal/api/radios/${radio.ref}`, { method: "DELETE", as: "chris@example.com" })).status, 204);
  const r = await list(`ref=${c.ref}&before=1`);
  assert.equal(r.status, 410);
  assert.deepEqual(await r.json(), { error: "Removed" });
});

test("channel= is unchanged: the token's Radio, or a paired Radio by name in its own Account", async () => {
  const { w, post } = await kitchen();
  assert.equal((await w.call(`/transcripts?channel=kitchen&before=1`, { token: TOKEN })).status, 200);
  assert.equal((await post("channel=kitchen&who=1&spurt=3")).status, 200, "signed over the WAV, by name");
});
