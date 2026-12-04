// The browser Radio's connection, checked as a Member of a real Channel (seam 1).
// Needs the Channel service running:
//   cd service && npx wrangler dev --port 8788       (in another terminal)
//   BASE=http://127.0.0.1:8788 node --test talk/talk-radio.test.mjs
// The token comes from $TOKEN, or TEST_TOKEN in service/.dev.vars.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Radio, STATES, silentSource } from "./talk-radio.js";
import { makeChannel } from "../service/test/radio.mjs";

const BASE = process.env.BASE ?? "http://127.0.0.1:8788";
const TOKEN =
  process.env.TOKEN ??
  readFileSync(new URL("../service/.dev.vars", import.meta.url), "utf8").match(/^TEST_TOKEN=(.*)$/m)?.[1];
const CH = `talk-${Math.random().toString(36).slice(2, 8)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reachable = await fetch(BASE).then(() => true, () => false);
// #203: a Channel must exist before a Radio joins it. Made through the admin API (on under wrangler dev with ADMIN_PLACEHOLDER).
// Throws, failing the file with the reason, if the admin API refuses.
if (reachable) await makeChannel(CH, { base: BASE, token: TOKEN });

const radios = [];
function make(name) {
  const heard = [];
  const r = new Radio({
    base: BASE, token: TOKEN, channel: CH, name,
    source: silentSource(),
    sink: { frame: (f) => heard.push(f), end: () => {} },
  });
  r.heard = heard;
  radios.push(r);
  r.start();
  return r;
}
async function until(pred, ms = 4000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (pred()) return true;
  return false;
}
after(() => radios.forEach((r) => r.stop()));

test("two Radios join, hold the Floor, and hear each other", { skip: !reachable && `no service at ${BASE}` }, async () => {
  const a = make("Tab A");
  const b = make("Tab B");
  assert.ok(await until(() => a.view().members.length === 2 && b.view().members.length === 2), "each sees the other join");
  assert.equal(a.view().state, STATES.READY);
  assert.equal(a.ws.protocol, "overline.v1", "overline.v1 offered and answered (#152)");
  assert.equal(a.version, 1);

  a.press();
  assert.ok(await until(() => a.view().state === STATES.TALKING), "A shows TALKING once granted");
  assert.ok(await until(() => b.view().state === STATES.LISTENING && b.view().talkerName === "Tab A"), "B shows LISTENING with A's name");
  await sleep(500);
  assert.ok(b.heard.length >= 20, `B hears A's Frames (${b.heard.length})`);
  assert.deepEqual(b.heard.slice(0, 5).map((f) => f.seq), [0, 1, 2, 3, 4], "seq from 0");
  assert.ok(b.heard.every((f) => f.sender === a.you && f.audio.byteLength === 640));

  b.press();
  assert.ok(await until(() => b.view().state === STATES.WAIT), "B pressing while A talks shows WAIT");
  b.release();
  assert.ok(await until(() => b.view().state === STATES.LISTENING), "B lets go: back to LISTENING");

  a.release();
  assert.ok(await until(() => a.view().state === STATES.READY && b.view().state === STATES.READY), "A lets go: both READY");
  const n = b.heard.length;
  await sleep(200);
  assert.equal(b.heard.length, n, "no Frames after the end");

  // A second Turn has the next spurt.
  const spurt0 = b.heard[0].spurt;
  a.press();
  assert.ok(await until(() => b.heard.length > n + 5));
  a.release();
  assert.equal(b.heard[n].spurt, (spurt0 + 1) & 0xffff);
  assert.equal(b.heard[n].seq, 0);
});

test("a released press before granted still sends its Pre-roll, then end", { skip: !reachable }, async () => {
  const c = make("Tab C");
  const d = radios.find((r) => r.name === "Tab B");
  assert.ok(await until(() => c.you && c.view().state === STATES.READY));
  const n = d.heard.length;
  c.press();
  c.release(); // straight away: the silent source pushed one Frame on press
  assert.ok(await until(() => d.heard.length > n), "D hears the Pre-roll");
  assert.equal(d.heard[n].seq, 0);
  assert.ok(await until(() => d.view().state === STATES.READY));
});

test("after the connection drops, the Radio reconnects by itself", { skip: !reachable }, async () => {
  const a = radios.find((r) => r.name === "Tab A");
  const b = radios.find((r) => r.name === "Tab B");
  a.ws.close(1000); // as if the network dropped
  assert.ok(await until(() => a.view().you === 0, 1000), "it is no longer a Member");
  assert.notEqual(a.view().state, STATES.NOT_CONNECTED, "the drop alone never shows NOT CONNECTED");
  assert.ok(await until(() => !b.view().members.some((m) => m.name === "Tab A")), "others see it leave");
  assert.ok(await until(() => a.view().state === STATES.READY, 4000), "back to READY after 1 to 2 s");
  assert.ok(await until(() => b.view().members.some((m) => m.name === "Tab A")), "others see it join again");
});
