// Transcripts by reference (#207, RFC 0004 "Transcripts by reference"): `ref=` in place
// of `channel=` on POST /transcribe and GET /transcripts, signed as RFC 0003 says (for
// /transcribe the body hash is the WAV's). 404 for an unknown or archived reference;
// both `ref` and `channel` is 400. Pairing (#206) is a stand-in here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, SIGNED, TOKEN } from "./paired-world.mjs";
import { wav } from "./recorder.mjs";

const { transcribe, transcripts } = await import("../src/transcribe.ts");

const WAV = wav(new Int16Array(1600));

function post(w, query, body = WAV) {
  const url = new URL(`https://pops-api.example/transcribe?token=${TOKEN}&${query}&${SIGNED}`);
  return transcribe(new Request(url, { method: "POST", body, headers: { "Content-Type": "audio/wav" } }), w.env, url, w.pairing);
}
function list(w, query) {
  const url = new URL(`https://pops-api.example/transcripts?token=${TOKEN}&${query}&${SIGNED}`);
  return transcripts(new Request(url), w.env, url, w.pairing);
}

test("POST /transcribe with ref= sends the Turn's words to that Channel, signed over the WAV", async () => {
  const w = await world();
  const kitchen = await w.make("kitchen");
  w.pair("Kitchen R1", [kitchen.ref]);
  const talker = await w.object(kitchen.ref).join("Kitchen R1", "&radio=radio-11qY");
  const r = await post(w, `ref=${kitchen.ref}&who=1&spurt=3`);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { text: "Dinner's at six" });
  assert.equal(talker.sent.at(-1).t, "transcript");
  assert.equal(talker.sent.at(-1).text, "Dinner's at six");
  assert.deepEqual(w.verified.at(-1).body, new Uint8Array(WAV), "the signature is checked over the WAV");
});

test("GET /transcripts with ref= lists that Channel's kept Transcripts", async () => {
  const w = await world();
  const kitchen = await w.make("kitchen");
  w.pair("Kitchen R1", [kitchen.ref]);
  await w.object(kitchen.ref).join("Kitchen R1");
  await w.object(kitchen.ref).ch.transcript(1, 0, "kept");
  const r = await list(w, `ref=${kitchen.ref}&before=${Number.MAX_SAFE_INTEGER}`);
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).list.map((t) => t.text), ["kept"]);
  assert.equal(w.verified.at(-1).body, null);
});

test("an unknown reference is 404 No such Channel, an archived one 404 The Channel is archived", async () => {
  const w = await world();
  w.pair("Kitchen R1", []);
  const kitchen = await w.make("kitchen");
  w.reg.setArchived(kitchen.ref, true, "local");
  for (const [ref, error] of [
    ["f".repeat(32), "No such Channel"],
    [kitchen.ref, "The Channel is archived"],
  ]) {
    let r = await post(w, `ref=${ref}&who=1&spurt=3`);
    assert.equal(r.status, 404, `/transcribe ${error}`);
    assert.deepEqual(await r.json(), { error });
    r = await list(w, `ref=${ref}&before=1`);
    assert.equal(r.status, 404, `/transcripts ${error}`);
    assert.deepEqual(await r.json(), { error });
  }
});

test("both ref and channel is 400, and so is a ref that breaks its syntax", async () => {
  const w = await world();
  w.pair("Kitchen R1", []);
  const family = w.reg.resolve("family").ref;
  assert.equal((await post(w, `ref=${family}&channel=family&who=1&spurt=3`)).status, 400);
  assert.equal((await list(w, `ref=${family}&channel=family&before=1`)).status, 400);
  assert.equal((await post(w, `ref=no.dots&who=1&spurt=3`)).status, 400);
  assert.equal((await list(w, `ref=no.dots&before=1`)).status, 400);
});

test("a refused signature is answered as pairing says, and nothing is sent", async () => {
  const w = await world();
  const family = w.reg.resolve("family").ref;
  let r = await post(w, `ref=${family}&who=1&spurt=3`);
  assert.equal(r.status, 403);
  assert.deepEqual(await r.json(), { error: "not paired" });
  w.refuse({ status: 410, error: "removed" });
  r = await list(w, `ref=${family}&before=1`);
  assert.equal(r.status, 410);
  assert.deepEqual(await r.json(), { error: "removed" });
});

test("channel= is unchanged and needs no signature", async () => {
  const w = await world();
  const url = new URL(`https://pops-api.example/transcripts?token=${TOKEN}&channel=family&before=1`);
  assert.equal((await transcripts(new Request(url), w.env, url, w.pairing)).status, 200);
  assert.equal(w.verified.length, 0);
});
