// The /transcribe HTTP contract (seam 2 of spec #61), as talk.html uses it.
// Needs the Channel service running (cd service && npx wrangler dev):
//   BASE=http://127.0.0.1:8787 node --test talk/talk-transcribe.test.mjs
//   WAV=turn.wav BASE=… node --test talk/talk-transcribe.test.mjs   # also one real Whisper call
// The token comes from $TOKEN, or TEST_TOKEN in service/.dev.vars.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { wav, transcribeUrl } from "./talk-transcript.js";

const BASE = process.env.BASE ?? "http://127.0.0.1:8787";
const TOKEN =
  process.env.TOKEN ??
  readFileSync(new URL("../service/.dev.vars", import.meta.url), "utf8").match(/^TEST_TOKEN=(.*)$/m)?.[1];
const reachable = await fetch(BASE).then(() => true, () => false);
const skip = !reachable && `no service at ${BASE}`;
const SITE = "https://popsradio.chrisbarlow.nz";
const post = (url, body, headers = {}) => fetch(url, { method: "POST", body, headers: { "Content-Type": "audio/wav", ...headers } });
const short = wav(new Uint8Array(640));

test("a wrong token is 401, and checked before any audio is read", { skip }, async () => {
  const r = await post(transcribeUrl(BASE, "wrong"), short, { Origin: SITE });
  assert.equal(r.status, 401);
  assert.equal(r.headers.get("access-control-allow-origin"), SITE, "with CORS, so the page can see why");
  assert.equal((await post(`${BASE}/transcribe`, short)).status, 401, "no token");
});

test("the site's origin passes the CORS preflight; others don't", { skip }, async () => {
  const pre = (origin) => fetch(`${BASE}/transcribe?token=x`, {
    method: "OPTIONS",
    headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" },
  });
  const ok = await pre(SITE);
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get("access-control-allow-origin"), SITE);
  assert.match(ok.headers.get("access-control-allow-headers") ?? "", /content-type/i);
  assert.equal((await pre("http://localhost:8090")).headers.get("access-control-allow-origin"), "http://localhost:8090");
  assert.equal((await pre("https://evil.example")).headers.get("access-control-allow-origin"), null);
});

test("not a WAV is 400, over 62 s is 413, and GET is 405", { skip }, async () => {
  assert.equal((await post(transcribeUrl(BASE, TOKEN), new Uint8Array(100))).status, 400);
  assert.equal((await post(transcribeUrl(BASE, TOKEN), wav(new Uint8Array(63 * 32000)))).status, 413);
  assert.equal((await fetch(transcribeUrl(BASE, TOKEN))).status, 405);
});

test("a full Turn fits: 60 s from the grant, plus up to 1 s of Pre-roll and a little more", { skip }, async () => {
  // 61.5 s of bytes that aren't a WAV: refused as not a WAV (400), not for size (413),
  // so this checks the limit without a Whisper call.
  const body = new Uint8Array(44 + 61.5 * 32000);
  assert.equal((await post(transcribeUrl(BASE, TOKEN), body)).status, 400);
});

test("the Channel route still refuses a wrong token", { skip }, async () => {
  assert.equal((await fetch(`${BASE}/channel/fam/ws?token=wrong&name=Pop`)).status, 401);
});

test("a Turn's WAV comes back as its text", { skip: skip || (!process.env.WAV && "set WAV=<file> to make one real Whisper call") }, async () => {
  const r = await post(transcribeUrl(BASE, TOKEN), readFileSync(process.env.WAV), { Origin: SITE });
  assert.equal(r.status, 200);
  const { text } = await r.json();
  console.log(`  text: ${JSON.stringify(text)}`);
  assert.ok(typeof text === "string" && text.length > 0);
});
