// Laptop test client for the channel service: checks protocol v0.1
// (docs/protocol.md) end to end, the way two radios would use it.
//
//   node test/smoke.mjs                          # against `wrangler dev` on :8787
//   BASE=https://<worker>.workers.dev node test/smoke.mjs
//
// The token comes from $TOKEN, or TEST_TOKEN in .dev.vars.

import { readFileSync } from "node:fs";
import { writeHeader, readHeader } from "../src/frame.ts";

const BASE = (process.env.BASE ?? "http://127.0.0.1:8787").replace(/\/$/, "");
const WS_BASE = BASE.replace(/^http/, "ws");
const TOKEN =
  process.env.TOKEN ??
  readFileSync(new URL("../.dev.vars", import.meta.url), "utf8").match(/^TEST_TOKEN=(.*)$/m)?.[1];
const RUN = Math.random().toString(36).slice(2, 8); // fresh channels each run

let passed = 0;
let failed = 0;
function check(ok, what) {
  ok ? passed++ : failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join(" ");

/** A test radio: connects and records everything it receives. */
function radio(channel, name, token = TOKEN) {
  const url = `${WS_BASE}/channel/${channel}/ws?token=${encodeURIComponent(token)}&name=${encodeURIComponent(name)}`;
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  const r = { ws, name, got: [], frames: [] };
  ws.addEventListener("message", (e) => {
    if (typeof e.data === "string") r.got.push(JSON.parse(e.data));
    else r.frames.push(e.data);
  });
  r.opened = new Promise((ok) => {
    ws.addEventListener("open", () => ok(true));
    ws.addEventListener("error", () => ok(false));
    ws.addEventListener("close", () => ok(false));
  });
  r.send = (m) => ws.send(typeof m === "string" ? m : JSON.stringify(m));
  r.waitFor = async (pred, ms = 3000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) {
      const hit = r.got.find(pred);
      if (hit) return hit;
    }
    return null;
  };
  r.close = () => new Promise((ok) => (ws.readyState === 3 ? ok() : (ws.addEventListener("close", ok), ws.close())));
  return r;
}

function frame(sender, spurt, seq, payloadBytes = 640) {
  const f = new Uint8Array(8 + payloadBytes);
  f.set(writeHeader({ codec: 0, sender, spurt, seq }));
  for (let i = 8; i < f.length; i++) f[i] = (seq * 7 + i) & 0xff; // recognisable audio bytes
  return f;
}

console.log(`Channel service checks against ${BASE}\n`);

console.log("Test vectors (protocol.md)");
check(hex(writeHeader({ codec: 0, sender: 1, spurt: 0, seq: 0 })) === "01 00 00 01 00 00 00 00", "header: codec 0, sender 1, spurt 0, seq 0");
check(hex(writeHeader({ codec: 0, sender: 3, spurt: 65535, seq: 49 })) === "01 00 00 03 ff ff 00 31", "header: codec 0, sender 3, spurt 65535, seq 49");
check(frame(1, 0, 0).byteLength === 648, "a codec 0 frame is 648 bytes");
check(readHeader(new Uint8Array(7).buffer) === null, "rejects 7 bytes");
check(readHeader(new Uint8Array(1501).fill(1).buffer) === null, "rejects 1,501 bytes");
check(readHeader(new Uint8Array([2, 0, 0, 1, 0, 0, 0, 0]).buffer) === null, "rejects a first byte that isn't 01");

console.log("\nHTTP answers before the upgrade");
const get = (path) => fetch(`${BASE}${path}`).then((r) => r.status);
check((await get("/")) === 200, "GET / is 200");
check((await get(`/channel/fam/ws?token=wrong&name=Pop`)) === 401, "wrong token is 401");
check((await get(`/channel/Bad_Name/ws?token=${TOKEN}&name=Pop`)) === 400, "bad channel is 400");
check((await get(`/channel/fam/ws?token=${TOKEN}&name=`)) === 400, "empty name is 400");
check((await get(`/channel/fam/ws?token=${TOKEN}&name=${"x".repeat(33)}`)) === 400, "33-character name is 400");
check((await get(`/channel/fam/ws?token=${TOKEN}&name=Pop`)) === 426, "a plain request (not a WebSocket) is 426");
check(!(await radio(`t-${RUN}`, "Nope", "wrong").opened), "a WebSocket with the wrong token doesn't open");

console.log("\nJoining and presence");
const ch = `t-${RUN}`;
const pop = radio(ch, "Pop");
check(await pop.opened, "Pop connects");
const popJoined = await pop.waitFor((m) => m.t === "joined");
check(popJoined?.v === 1 && popJoined.you === 1 && popJoined.talking === null && popJoined.members?.length === 1, "Pop gets joined: v 1, you 1, alone, nobody talking");
const chris = radio(ch, "Chris");
await chris.opened;
const chrisJoined = await chris.waitFor((m) => m.t === "joined");
check(chrisJoined?.you === 2 && chrisJoined.members?.map((m) => m.name).join() === "Pop,Chris", "Chris gets joined: you 2, members Pop and Chris");
check(!!(await pop.waitFor((m) => m.t === "member" && m.id === 2 && m.name === "Chris" && m.present === true)), "Pop is told Chris joined");

console.log("\nKeep-alive");
pop.send('{"t":"ping"}');
check(!!(await pop.waitFor((m) => m.t === "pong")), 'ping gets pong (the automatic reply)');
pop.got.length = 0;
pop.send({ t: "ping", extra: 1 });
check(!!(await pop.waitFor((m) => m.t === "pong")), "a ping with extra fields still gets pong");

console.log("\nThe floor");
chris.ws.send(frame(2, 0, 0));
await sleep(300);
check(pop.frames.length === 0, "audio without the floor is dropped");
pop.send({ t: "floor" });
check(!!(await pop.waitFor((m) => m.t === "granted")), "Pop asks for the floor and gets granted");
check(!!(await chris.waitFor((m) => m.t === "talking" && m.who === 1)), "Chris is told Pop is talking");
const sent = [0, 1, 2, 3, 4].map((seq) => frame(1, 0, seq));
for (const f of sent) pop.ws.send(f);
await sleep(400);
check(chris.frames.length === 5 && chris.frames.every((f, i) => hex(f) === hex(sent[i])), "Chris gets Pop's 5 frames, byte for byte and in order");
check(pop.frames.length === 0, "Pop doesn't get his own audio back");
pop.ws.send(frame(2, 0, 9)); // claims to be Chris
pop.ws.send(new Uint8Array(1501).fill(1)); // too big
pop.ws.send(new Uint8Array([2, 0, 0, 1, 0, 0, 0, 0])); // wrong version
await sleep(300);
check(chris.frames.length === 5, "spoofed, oversized and wrong-version frames are dropped");
chris.send({ t: "floor" });
check(!!(await chris.waitFor((m) => m.t === "denied" && m.who === 1)), "Chris asks while Pop talks and is denied (who 1)");
pop.got.length = 0;
pop.send({ t: "floor" });
check(!!(await pop.waitFor((m) => m.t === "granted")), "asking again while holding the floor gets granted again");
pop.send({ t: "end" });
check(!!(await pop.waitFor((m) => m.t === "end" && m.who === 1 && m.reason === "end")), "Pop ends: Pop gets end (reason end)");
check(!!(await chris.waitFor((m) => m.t === "end" && m.who === 1 && m.reason === "end")), "and so does Chris");
const before = chris.frames.length;
pop.ws.send(frame(1, 0, 5));
await sleep(300);
check(chris.frames.length === before, "a frame after the end is dropped");

console.log("\nTurns that end on their own");
chris.got.length = 0;
pop.got.length = 0;
chris.send({ t: "floor" });
await chris.waitFor((m) => m.t === "granted");
const t0 = Date.now();
const silence = await pop.waitFor((m) => m.t === "end" && m.who === 2 && m.reason === "silence", 4000);
const took = Date.now() - t0;
check(!!silence && took >= 1300 && took <= 2500, `no audio for 1.5 s ends the turn (reason silence, after ${took} ms)`);
pop.got.length = 0;
pop.send({ t: "floor" });
await pop.waitFor((m) => m.t === "granted");
for (let seq = 0; seq < 6; seq++) {
  pop.ws.send(frame(1, 1, seq)); // keep talking for 1.8 s: frames reset the silence timer
  await sleep(300);
}
check(!pop.got.some((m) => m.t === "end"), "frames keep the turn alive past 1.5 s");
chris.got.length = 0;
await pop.close();
check(!!(await chris.waitFor((m) => m.t === "end" && m.who === 1 && m.reason === "left")), "the talker disconnecting ends the turn (reason left)");
check(!!(await chris.waitFor((m) => m.t === "member" && m.id === 1 && m.present === false)), "and Chris is told Pop left");

console.log("\nIds and the ten-member limit");
const pop2 = radio(ch, "Pop again");
await pop2.opened;
const pop2Joined = await pop2.waitFor((m) => m.t === "joined");
check(pop2Joined?.you === 1, "the freed id 1 is reused");
const crowd = [];
for (let i = 3; i <= 10; i++) crowd.push(radio(ch, `R${i}`));
const opened = await Promise.all(crowd.map((r) => r.opened));
check(opened.every(Boolean), "the channel takes ten members");
check(!(await radio(ch, "Eleventh").opened), "an eleventh member is refused (409)");

for (const r of [chris, pop2, ...crowd]) await r.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
