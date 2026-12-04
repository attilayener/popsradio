// Shared Transcripts (#105), checked as two Members of a real Channel: a Turn from one
// Radio comes back as a `transcript` to both, sent by the Talker as the page does.
// Needs the Channel service running with its local stand-in for Whisper (see
// service/README.md), as `wrangler dev --local` has no Workers AI:
//   BASE=http://127.0.0.1:8793 TOKEN=… node --test talk/talk-transcripts.test.mjs
// The token comes from $TOKEN, or TEST_TOKEN in service/.dev.vars.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Radio, STATES, silentSource } from "./talk-radio.js";
import { sendTurn } from "./talk-transcript.js";
import { makeChannel } from "../service/test/radio.mjs";

const BASE = process.env.BASE ?? "http://127.0.0.1:8793";
const TOKEN =
  process.env.TOKEN ??
  (() => { try { return readFileSync(new URL("../service/.dev.vars", import.meta.url), "utf8").match(/^TEST_TOKEN=(.*)$/m)?.[1]; } catch {} })();
const CH = `words-${Math.random().toString(36).slice(2, 8)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reachable = await fetch(BASE).then(() => true, () => false);
// #203: a Channel must exist before a Radio joins it. Made through the admin API (on under wrangler dev with ADMIN_PLACEHOLDER).
// Throws, failing the file with the reason, if the admin API refuses.
if (reachable) await makeChannel(CH, { base: BASE, token: TOKEN });

const radios = [];
function make(name) {
  const r = new Radio({
    base: BASE, token: TOKEN, channel: CH, name,
    source: silentSource(),
    // As talk.js does: our own Turn always goes for transcription.
    onSent: (turn) => { r.sentTurns.push(turn); sendTurn(BASE, TOKEN, CH, turn).then((t) => r.answers.push(t), (e) => r.answers.push(e)); },
    onTranscript: (t) => r.transcripts.push(t),
  });
  Object.assign(r, { sentTurns: [], answers: [], transcripts: [] });
  radios.push(r);
  r.start();
  return r;
}
async function until(pred, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (pred()) return true;
  return false;
}
after(() => radios.forEach((r) => r.stop()));

test("a Turn from one Radio shows its Transcript on both, with the Talker's name", { skip: !reachable && `no service at ${BASE}` }, async () => {
  const a = make("Tab A");
  const b = make("Tab B");
  assert.ok(await until(() => a.view().members.length === 2 && b.view().members.length === 2), "each sees the other join");

  a.press();
  assert.ok(await until(() => a.view().state === STATES.TALKING), "A is talking");
  await sleep(600);
  a.release();

  assert.ok(await until(() => a.sentTurns.length === 1), "A sends its own Turn once it ends");
  const turn = a.sentTurns[0];
  assert.equal(turn.who, a.you);
  assert.ok(turn.frames.length >= 25, `with the Frames it sent (${turn.frames.length})`);
  assert.equal(b.sentTurns.length, 0, "B sends nothing: it only heard the Turn");

  assert.ok(await until(() => a.transcripts.length && b.transcripts.length), "the transcript reaches both");
  for (const r of [a, b]) {
    const t = r.transcripts[0];
    console.log(`  ${r.name} shows: ${t.name}: ${JSON.stringify(t.text)}`);
    assert.equal(t.who, a.you);
    assert.equal(t.spurt, turn.spurt);
    assert.equal(t.name, "Tab A");
    assert.equal(typeof t.text, "string");
  }
  assert.equal(a.transcripts[0].you, true);
  assert.equal(b.transcripts[0].you, false);
  assert.ok(await until(() => a.answers.length === 1));
  assert.equal(typeof a.answers[0], "string", `the POST is answered with the text (${a.answers[0]})`);
  assert.equal(a.answers[0], a.transcripts[0].text);
});
