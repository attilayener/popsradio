// Laptop test client for the channel service: checks protocol v0.1
// (docs/protocol.md) end to end, the way two radios would use it.
//
//   node test/smoke.mjs                          # against `wrangler dev` on :8787
//   BASE=https://<worker>.workers.dev node test/smoke.mjs
//
// The token comes from $TOKEN, or TEST_TOKEN in .dev.vars. The test Radio it
// uses is in radio.mjs, shared with the laptop tools.
//
// The service drops a Member that sends nothing for STALE_MS (75 s, set in
// wrangler.jsonc). That check waits for it, so the run takes over a minute.
// For a quick local run, shorten it on both sides:
//
//   npx wrangler dev --var STALE_MS:3000      # and in another terminal:
//   STALE_MS=3000 npm test

import { radio as testRadio, frame, writeHeader, readHeader, BASE, TOKEN, sleep, hex } from "./radio.mjs";
import { testRadio as keyedRadio } from "./pair-radio.mjs";
import { wav } from "./recorder.mjs";
import http from "node:http";
import https from "node:https";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

const STALE_MS = Number(process.env.STALE_MS ?? 75_000);
// Every Member here pings well inside STALE_MS, as a Radio does, unless it's told not to.
const PING_MS = Math.min(30_000, Math.floor(STALE_MS / 3));
const radio = (channel, name, opts = {}) => testRadio(channel, name, { ping: PING_MS, ...opts });

const RUN = Math.random().toString(36).slice(2, 8); // fresh channels each run

let passed = 0;
let failed = 0;
function check(ok, what) {
  ok ? passed++ : failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
}

/**
 * A bare WebSocket opening handshake, offering `protocol` if given, so the raw answer
 * can be read: the status, the Sec-WebSocket-Protocol header on a 101, and the body
 * of a refusal. An upgraded socket is closed straight away.
 */
function handshake(channel, name, protocol) {
  return handshakeAt(`${BASE}/channel/${channel}/ws?token=${encodeURIComponent(TOKEN ?? "")}&name=${encodeURIComponent(name)}`, protocol);
}

/** The same, at any URL, such as a signed join by reference. */
function handshakeAt(at, protocol) {
  const url = new URL(at);
  const headers = { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": randomBytes(16).toString("base64") };
  if (protocol) headers["Sec-WebSocket-Protocol"] = protocol;
  return new Promise((ok, fail) => {
    const req = (url.protocol === "https:" ? https : http).request(url, { headers });
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      ok({ status: res.statusCode, protocol: res.headers["sec-websocket-protocol"] });
    });
    req.on("response", (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (body += d));
      res.on("end", () => ok({ status: res.statusCode, body, retryAfter: res.headers["retry-after"] }));
    });
    req.on("error", fail);
    req.end();
  });
}

// The wrangler dev log, for the service's `no subprotocol` line: $WRANGLER_LOG, or
// wrangler-dev.log here, where CI writes it. Null when there's no log to read.
const WRANGLER_LOG = process.env.WRANGLER_LOG ?? new URL("../wrangler-dev.log", import.meta.url).pathname;
async function logHas(text, ms = 3000) {
  if (!existsSync(WRANGLER_LOG)) return null;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    if (readFileSync(WRANGLER_LOG, "utf8").includes(text)) return true;
  }
  return false;
}

console.log(`Channel service checks against ${BASE}\n`);

// Today's Account moves into its own register as the first Account (#334) on the
// service's first request after the deploy. On a fresh `wrangler dev` (as in CI) this
// Radio's join is that request: it joins a moved-in Channel by name with the test token,
// and stays on through the run, which checks near the end that it still works. (A Radio
// that was already on before a deploy is a socket in the Channel's object, which the move
// doesn't touch: test/which-account.test.mjs checks its Turns still reach that object.)
console.log("A Radio on today's Channel, joined as the Account moves in (#334)");
const mover = radio("puck-test", `Mover-${RUN}`);
check((await mover.opened) && !!(await mover.waitFor((m) => m.t === "joined")), "a Radio joins puck-test by name with the test token");

// The Account's register (#203): a Channel must exist before a Radio can join it by
// name, so this run's fresh Channels are made first, through the admin API. That API
// answers only on this laptop until #4, so these checks run against `wrangler dev`.
const adminApi = (path, method = "GET", body, token = TOKEN) =>
  fetch(`${BASE}/admin/channels${path}?token=${encodeURIComponent(token ?? "")}`, {
    method,
    ...(body !== undefined && { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
  });
const made = await Promise.all(["t", "s", "s2", "q", "x", "y", "h"].map((p) => adminApi("", "POST", { name: `${p}-${RUN}` }).then((r) => r.status)));
if (!made.every((s) => s === 201)) {
  console.log(`  FAIL making this run's Channels through the admin API (${made.join(", ")}): it answers only under wrangler dev, with the test token`);
  process.exit(1);
}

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
check((await handshake(`nope-${RUN}`, "Pop", "overline.v1")).body === "No such Channel\n", "a Channel the Account doesn't have is 400 No such Channel");
check(!(await radio(`t-${RUN}`, "Nope", { token: "wrong" }).opened), "a WebSocket with the wrong token doesn't open");

console.log("\nThe Overline subprotocol (RFC 0001)");
const sub = `s-${RUN}`; // raw handshakes that upgrade
const sub2 = `s2-${RUN}`; // refusals, then Radios that check none of them joined
let shake = await handshake(sub, "Offered", "overline.v1");
check(shake.status === 101 && shake.protocol === "overline.v1", "offered overline.v1: the 101 says Sec-WebSocket-Protocol: overline.v1");
shake = await handshake(sub, "Several", "overline.v9, overline.v1");
check(shake.status === 101 && shake.protocol === "overline.v1", "offered overline.v9, overline.v1: the 101 picks overline.v1");
shake = await handshake(sub, "None");
check(shake.status === 101 && shake.protocol === undefined, "offered nothing: 101 with no subprotocol");
shake = await handshake(sub2, "Future", "overline.v9");
check(shake.status === 400 && shake.body === "No supported Overline version\n", "offered only overline.v9: 400 No supported Overline version");
shake = await handshake(sub2, "Chat", "chat");
check(shake.status === 400 && shake.body === "No supported Overline version\n", "offered only chat: 400");
const offers = radio(sub2, "Offers", { protocols: ["overline.v1"] });
check((await offers.opened) && offers.ws.protocol === "overline.v1", "a WebSocket offering overline.v1 opens, and its protocol is overline.v1");
const offersJoined = await offers.waitFor((m) => m.t === "joined");
check(offersJoined?.v === 1, "and joined says v 1");
check(offersJoined?.members?.map((m) => m.name).join() === "Offers", "the refused offers added no Member");
const plain = radio(sub2, `Plain-${RUN}`);
check((await plain.opened) && plain.ws.protocol === "", "a WebSocket offering nothing still opens, with no protocol");
check((await plain.waitFor((m) => m.t === "joined"))?.v === 1, "and joined says v 1");
check(!(await radio(sub2, "Refused", { protocols: ["overline.v9"] }).opened), "a WebSocket offering only overline.v9 doesn't open");
const logged = await logHas(`no subprotocol: name="Plain-${RUN}"`);
if (logged !== null) check(logged, "the service logs no subprotocol with the Radio's name");
else console.log("  (skipped: no wrangler dev log to read; set WRANGLER_LOG to check the no subprotocol line)");
await offers.close();
await plain.close();

// Started now and checked at the end, so the wait for it overlaps the other checks.
const quiet = `q-${RUN}`;
const watcher = radio(quiet, "Watcher");
await watcher.opened;
await watcher.waitFor((m) => m.t === "joined");
let ghostGoneAt = null; // when Watcher hears Ghost left
watcher.onControl((m) => m.t === "member" && m.id === 2 && m.present === false && (ghostGoneAt ??= Date.now()));
const ghost = radio(quiet, "Ghost", { ping: false }); // joins, then never pings and never closes
const ghostOpened = await ghost.opened;
const ghostJoined = await ghost.waitFor((m) => m.t === "joined");
const ghostAt = Date.now();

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

// Under `wrangler dev --local` there's no Workers AI: run it with --var FAKE_TRANSCRIPT:<words>
// (CI does), so /transcribe answers those words instead of calling Whisper.
console.log("\nTranscripts (POST /transcribe with channel, who and spurt)");
const tch = `x-${RUN}`;
const ann = radio(tch, "Ann");
await ann.opened;
const annJoined = await ann.waitFor((m) => m.t === "joined");
const annList = await ann.waitFor((m) => m.t === "transcripts");
check(ann.got[0]?.t === "joined" && ann.got[1] === annList && Array.isArray(annList?.list) && annList.list.length === 0, "a new Channel gives transcripts straight after joined, with an empty list");
const bob = radio(tch, "Bob");
await bob.opened;
const bobJoined = await bob.waitFor((m) => m.t === "joined");
const elsewhere = radio(`y-${RUN}`, "Elsewhere");
await elsewhere.opened;
await elsewhere.waitFor((m) => m.t === "joined");
const turnWav = wav(new Int16Array(16000)); // a second of silence
const transcribe = (query, token = TOKEN) =>
  fetch(`${BASE}/transcribe?token=${encodeURIComponent(token)}&${query}`, { method: "POST", body: turnWav, headers: { "Content-Type": "audio/wav" } });
const said = await transcribe(`channel=${tch}&who=${annJoined?.you}&spurt=7`);
const saidText = said.status === 200 ? (await said.json()).text : null;
check(said.status === 200 && typeof saidText === "string", `Ann's Turn is answered with its words (${said.status} ${JSON.stringify(saidText)})`);
if (said.status === 502) console.log("        (502: no Workers AI here. Start wrangler dev with --var FAKE_TRANSCRIPT:<words>)");
const isAnns = (m) => m.t === "transcript" && m.who === annJoined?.you && m.spurt === 7 && m.text === saidText;
check(!!(await bob.waitFor(isAnns)), "Bob gets transcript: who, spurt and the same words");
const annsOwn = await ann.waitFor(isAnns);
check(!!annsOwn, "and so does Ann, the Talker");
check(annsOwn?.name === "Ann" && Number.isInteger(annsOwn?.at) && Math.abs(annsOwn.at - Date.now()) < 3_600_000, `transcript carries the Talker's name and at, in ms since 1970 (${annsOwn?.name}, ${annsOwn?.at})`);
const stranger = await transcribe(`channel=${tch}&who=9&spurt=8`);
check(stranger.status === 200 && typeof (await stranger.json()).text === "string", "a who that isn't a Member still gets the words back");
const noChannel = await transcribe(`who=${annJoined?.you}&spurt=9`);
check(noChannel.status === 200 && typeof (await noChannel.json()).text === "string", "without channel, the words come back as before");
await sleep(500);
const transcripts = (r) => r.got.filter((m) => m.t === "transcript");
check(![ann, bob].some((r) => transcripts(r).some((m) => m.spurt === 8)), "a who that isn't a Member sends nothing");
check(![ann, bob].some((r) => transcripts(r).some((m) => m.spurt === 9)), "without channel, nothing is sent");
check(transcripts(elsewhere).length === 0, "a Member of another Channel gets nothing");
check([ann, bob].every((r) => transcripts(r).length === 1), "each Member gets the Transcript once");
const bad = await Promise.all(
  ["channel=Bad_Name&who=1&spurt=1", `channel=${tch}&who=-1&spurt=1`, `channel=${tch}&who=65536&spurt=1`, `channel=${tch}&who=1&spurt=1.5`, `channel=${tch}&spurt=1`]
    .map((q) => transcribe(q).then((r) => r.status)),
);
check(bad.every((s) => s === 400), `a bad channel, who or spurt is 400 (${bad.join(", ")})`);
check((await transcribe(`channel=${tch}&who=1&spurt=1`, "wrong")).status === 401, "a wrong token is still 401");

console.log("\nKept Transcripts (transcripts on join, GET /transcripts)");
const spurts = (list) => (list ?? []).map((e) => e.spurt).join();
const upTo = (n, from = 0) => Array.from({ length: n - from }, (_, i) => i + from).join();
const older = (query, token = TOKEN, init) => fetch(`${BASE}/transcripts?token=${encodeURIComponent(token)}&${query}`, init);
const hch = `h-${RUN}`;
const hal = radio(hch, "Hal");
await hal.opened;
const halJoined = await hal.waitFor((m) => m.t === "joined");
for (let spurt = 0; spurt < 45; spurt++) await transcribe(`channel=${hch}&who=${halJoined?.you}&spurt=${spurt}`);
const ivy = radio(hch, "Ivy");
await ivy.opened;
const ivyList = (await ivy.waitFor((m) => m.t === "transcripts"))?.list;
check(!!ivyList && ivy.got[0]?.t === "joined" && ivy.got[1]?.list === ivyList, "after 45 Turns, a Member coming on gets transcripts straight after joined");
check(spurts(ivyList) === upTo(45, 25), `with the last 20, oldest first (${spurts(ivyList)})`);
check(
  !!ivyList?.every((e) => JSON.stringify(Object.keys(e).sort()) === '["at","name","spurt","text","who"]' && e.who === halJoined?.you && e.name === "Hal" && e.text === saidText),
  "each shaped like a transcript without its t: who, name, spurt, text and at",
);
const pages = [];
for (let before = Number.MAX_SAFE_INTEGER; pages.length < 6; before = pages.at(-1)[0].at) {
  const res = await older(`channel=${hch}&before=${before}`);
  pages.push(res.status === 200 ? (await res.json()).list : []);
  if (pages.at(-1).length === 0) break;
}
check(JSON.stringify(pages[0]) === JSON.stringify(ivyList), "GET /transcripts before a time after them all gives the same last 20");
const walked = pages.toReversed().flat();
check(pages.map((p) => p.length).join() === "20,20,5,0", `paging back with before gives 20, 20, 5, then an empty list (${pages.map((p) => p.length).join()})`);
check(spurts(walked) === upTo(45), "and walks the whole history, oldest first, with no gaps or repeats");
check(walked.length > 0 && walked.every((e, i) => i === 0 || e.at > walked[i - 1].at), "every at is later than the one before it");
hal.send({ t: "floor" });
await hal.waitFor((m) => m.t === "granted");
hal.ws.send(frame(halJoined?.you, 50, 0));
hal.send({ t: "end" });
await hal.waitFor((m) => m.t === "end");
await sleep(50);
await transcribe(`channel=${hch}&who=${halJoined?.you}&spurt=99`); // no such Turn: timed as it arrives
await transcribe(`channel=${hch}&who=${halJoined?.you}&spurt=50`);
const turn50 = await hal.waitFor((m) => m.t === "transcript" && m.spurt === 50);
const turn99 = await hal.waitFor((m) => m.t === "transcript" && m.spurt === 99);
check(!!turn50 && !!turn99 && turn50.at < turn99.at, "a real Turn's at is when it ended, not when its words arrived");
for (const r of [hal, ivy]) await r.close();
const afterAll = await older(`channel=${hch}&before=${Number.MAX_SAFE_INTEGER}`).then((r) => (r.status === 200 ? r.json() : {}));
check(spurts(afterAll.list) === `${upTo(45, 27)},50,99`, "with everyone off, GET /transcripts still lists them, in the order the Turns ended");
check((await older(`channel=${hch}&before=1`).then((r) => (r.status === 200 ? r.json() : {}))).list?.length === 0, "before a time earlier than them all gives an empty list");
check((await older(`channel=${hch}&before=5`, "wrong")).status === 401, "GET /transcripts with a wrong token is 401");
const badGet = await Promise.all(
  ["before=5", "channel=Bad_Name&before=5", `channel=${hch}`, `channel=${hch}&before=`, `channel=${hch}&before=abc`, `channel=${hch}&before=-1`, `channel=${hch}&before=1.5`]
    .map((q) => older(q).then((r) => r.status)),
);
check(badGet.every((s) => s === 400), `a missing or bad channel or before is 400 (${badGet.join(", ")})`);
check((await older(`channel=${hch}&before=5`, TOKEN, { method: "POST" })).status === 405, "anything but GET is 405");
const site = "https://popsradio.chrisbarlow.nz";
const fromSite = await older(`channel=${hch}&before=5`, TOKEN, { headers: { Origin: site } });
check(fromSite.headers.get("Access-Control-Allow-Origin") === site, "CORS lets the site call it, as /transcribe");

console.log("\nPrivate (the Channel's Transcribe / Private mode)");
const flip = (on, by) => (m) => m.t === "private" && m.on === on && m.who === by?.you && m.name === by?.members?.at(-1)?.name;
check(annJoined?.private === false && bobJoined?.private === false, "joined reports a new Channel as Transcribe (private false)");
bob.send({ t: "private", on: true });
check(!!(await ann.waitFor(flip(true, bobJoined))), "Bob flips to Private: Ann is told, with who and name");
check(!!(await bob.waitFor(flip(true, bobJoined))), "and so is Bob, who flipped it");
const hushed = await transcribe(`channel=${tch}&who=${annJoined?.you}&spurt=10`);
check(hushed.status === 409, `while Private, /transcribe for the Channel is 409 (${hushed.status})`);
check((await transcribe("")).status === 200, "without channel, the words still come back");
const cat = radio(tch, "Cat");
await cat.opened;
check((await cat.waitFor((m) => m.t === "joined"))?.private === true, "joined reports Private to a Member coming on");
check(spurts((await cat.waitFor((m) => m.t === "transcripts"))?.list) === "7", "who still gets the Transcripts from before");
await sleep(500);
check(![ann, bob, cat].some((r) => transcripts(r).some((m) => m.spurt === 10)), "and the Private Turn's words are sent to nobody");
check(![ann, bob, elsewhere].some((r) => r.got.some((m) => m.t === "private" && !flip(true, bobJoined)(m))), "the flip is told only on its own Channel");
check([ann, bob].every((r) => r.got.filter((m) => m.t === "private").length === 1), "and once to each Member");
const keptList = await older(`channel=${tch}&before=${Number.MAX_SAFE_INTEGER}`).then((r) => (r.status === 200 ? r.json() : {}));
check(spurts(keptList.list) === "7", `only Ann's Turn was kept: not the Private Turn, nor words with no Member or no Channel (${spurts(keptList.list)})`);
for (const r of [ann, bob, cat]) await r.close();
const dee = radio(tch, "Dee");
await dee.opened;
const deeJoined = await dee.waitFor((m) => m.t === "joined");
check(deeJoined?.members?.length === 1 && deeJoined.private === true, "the Channel stays Private after everyone goes off");
dee.send({ t: "private", on: "no" });
dee.send({ t: "private" });
dee.send({ t: "private", on: true });
await sleep(300);
check(!dee.got.some((m) => m.t === "private"), "a private without a true or false, or one that changes nothing, tells nobody");
dee.send({ t: "private", on: false });
check(!!(await dee.waitFor(flip(false, deeJoined))), "Dee flips back to Transcribe and is told, with who and name");
const again = await transcribe(`channel=${tch}&who=${deeJoined?.you}&spurt=11`);
check(again.status === 200, `/transcribe works again (${again.status})`);
check(!!(await dee.waitFor((m) => m.t === "transcript" && m.spurt === 11)), "and Dee gets the Transcript");
for (const r of [dee, elsewhere]) await r.close();

console.log("\nThe Account's Channels (#203)");
const all = () => adminApi("").then((r) => r.json()).then((b) => b.list ?? []);
const named = async (n) => (await all()).find((c) => c.name === n);
const start = await all();
check(["family", "test", "puck-test"].every((n) => start.some((c) => c.name === n && !c.archived && /^[0-9a-f]{32}$/.test(c.ref))), "family, test and puck-test are in the Account, each with a reference");
for (const n of ["family", "test", "puck-test"]) {
  const r = radio(n, `Check-${RUN}`);
  check((await r.opened) && !!(await r.waitFor((m) => m.t === "joined")), `${n} still joins by name`);
  await r.close();
}
check((await adminApi("", "GET", undefined, "wrong")).status === 404, "the admin API with a wrong token is 404, as if it weren't there");
const kitchen = `k-${RUN}`;
const made1 = await adminApi("", "POST", { name: kitchen });
const k = made1.status === 201 ? await made1.json() : {};
check(made1.status === 201 && k.name === kitchen && /^[0-9a-f]{32}$/.test(k.ref) && k.archived === false, "create: 201, with a reference");
check(k.position === Math.max(...(await all()).map((c) => c.position)), "and it goes last in the order");
check((await adminApi("", "POST", { name: kitchen })).status === 409, "a name already in the Account is 409");
check((await adminApi("", "POST", { name: "Bad_Name" })).status === 400, "a bad name is 400");
const kr = radio(kitchen, "Kit");
await kr.opened;
const krJoined = await kr.waitFor((m) => m.t === "joined");
await transcribe(`channel=${kitchen}&who=${krJoined?.you}&spurt=3`);
const kept = (n) => older(`channel=${n}&before=${Number.MAX_SAFE_INTEGER}`).then((r) => (r.status === 200 ? r.json() : { status: r.status }));
check((await kept(kitchen)).list?.length === 1, "a Turn on it is kept");
const pantry = `p-${RUN}`;
check((await adminApi(`/${k.ref}`, "PATCH", { name: "family" })).status === 409, "renaming to a name in use is 409");
const renamed = await adminApi(`/${k.ref}`, "PATCH", { name: pantry });
check(renamed.status === 200 && (await renamed.json()).ref === k.ref, "rename: 200, the reference unchanged");
check((await kept(pantry)).list?.[0]?.spurt === 3, "the Transcripts follow the rename");
check((await kept(kitchen)).status === 400, "and the old name is 400 for /transcripts");
check((await handshake(kitchen, "Late", "overline.v1")).body === "No such Channel\n", "and for joining");
const order = (await all()).map((c) => c.ref);
const moved = await adminApi("/order", "PUT", { refs: [k.ref, ...order.filter((r) => r !== k.ref)] });
check(moved.status === 200 && (await all())[0]?.ref === k.ref, "reorder: it is first");
check((await adminApi("/order", "PUT", { refs: [k.ref] })).status === 400, "an order without every Channel is 400");
check((await adminApi(`/${k.ref}`, "DELETE")).status === 409, "deleting a Channel that isn't archived is 409");
const archived = await adminApi(`/${k.ref}`, "PATCH", { archived: true });
check(archived.status === 200 && (await archived.json()).archived === true, "archive: 200");
// CLOSING is enough, as for Ghost below: wrangler dev doesn't then drop the TCP link.
for (let i = 0; i < 50 && kr.ws.readyState < 2; i++) await sleep(100);
check(kr.ws.readyState >= 2, "and the Member on it is closed");
check((await handshake(pantry, "Late", "overline.v1")).body === "The Channel is archived\n", "an archived Channel is 400 The Channel is archived");
check((await named(pantry))?.archived === true, "it is still listed, as archived");
const back = await adminApi(`/${k.ref}`, "PATCH", { archived: false });
check(back.status === 200 && (await back.json()).archived === false, "brought back: 200");
const kr2 = radio(pantry, "Kit again");
check((await kr2.opened) && !!(await kr2.waitFor((m) => m.t === "joined")), "and it joins again");
check((await kept(pantry)).list?.[0]?.spurt === 3, "with its Transcripts");
await kr2.close();
await adminApi(`/${k.ref}`, "PATCH", { archived: true });
check((await adminApi(`/${k.ref}`, "DELETE")).status === 204, "delete once archived: 204");
check(!(await named(pantry)), "and it is gone from the list");
check((await adminApi(`/${k.ref}`, "DELETE")).status === 404, "deleting it again is 404");
const anew = await adminApi("", "POST", { name: pantry }).then((r) => r.json());
check(anew.ref !== k.ref && (await kept(pantry)).list?.length === 0, "a new Channel with its name is a new reference, with no Transcripts");
await adminApi(`/${anew.ref}`, "PATCH", { archived: true });
await adminApi(`/${anew.ref}`, "DELETE");

console.log("\nThe record of Admins' changes (#252)");
const changes = (q = "", token = TOKEN) => fetch(`${BASE}/admin/changes?token=${encodeURIComponent(token ?? "")}${q}`);
const record = await changes("&limit=500").then((r) => (r.status === 200 ? r.json() : { status: r.status }));
// The move (#334) is the service's own entry, by system; every other here is by local.
// Entries by an email are the Portal's and Persons' from an earlier run of sign-in.mjs (#321).
const allEntries = record.list ?? [];
const entries = allEntries.filter((e) => e.admin !== "system" && !e.admin.includes("@"));
check(entries.length > 0 && entries.every((e) => e.admin === "local"), `GET /admin/changes lists the changes, each by the Admin local (${entries.length})`);
const movedIn = allEntries.filter((e) => e.action === "moved in");
// A long-lived local service may have pushed it out of the newest 500; a fresh one can't have.
const moveShown = movedIn.length === 1 ? movedIn[0].admin === "system" && movedIn[0].ref === null : movedIn.length === 0 && allEntries.length === 500;
check(moveShown, `the move of today's Account is one entry, by system (${movedIn.length})`);
check(entries.every((e, i) => typeof e.at === "string" && !isNaN(Date.parse(e.at)) && (i === 0 || Date.parse(e.at) <= Date.parse(entries[i - 1].at))), "newest first, each at an ISO time");
const told = (e) => [e.action, e.name, e.from].filter((x) => x !== undefined).join(" ");
const ofK = entries.filter((e) => e.ref === k.ref).reverse().map(told);
check(
  ofK.join(", ") === `created ${kitchen}, renamed ${pantry} ${kitchen}, archived ${pantry}, brought back ${pantry}, archived ${pantry}, deleted ${pantry}`,
  `each change to it is one entry, and the refused ones (409, 400, 404) none: ${ofK.join(", ")}`,
);
const ofNew = entries.filter((e) => e.ref === anew.ref).reverse().map(told);
check(ofNew.join(", ") === `created ${pantry}, archived ${pantry}, deleted ${pantry}`, `a deleted Channel keeps its entries, by its last name (${ofNew.join(", ")})`);
const renamedAt = entries.findIndex((e) => e.ref === k.ref && e.action === "renamed");
const archivedAt = entries.findLastIndex((e) => e.ref === k.ref && e.action === "archived");
const reorders = entries.slice(archivedAt + 1, renamedAt).filter((e) => e.action === "reordered");
check(reorders.length === 1 && reorders[0].ref === null && reorders[0].order?.[0] === pantry, "a reorder is one entry, with the new order of names");
check(entries.filter((e) => e.action === "created" && e.name === kitchen).length === 1, "creating a name in use writes nothing");
const two = await changes("&limit=2").then((r) => r.json());
check(two.list?.length === 2 && two.list.map(told).join(", ") === `deleted ${pantry}, archived ${pantry}`, "limit=2 gives the newest two");
const byDefault = await changes().then((r) => r.json());
check(byDefault.list?.length === Math.min(50, allEntries.length), `with no limit, the newest 50 at most (${byDefault.list?.length})`);
const badLimit = await Promise.all(["&limit=0", "&limit=abc", "&limit=-1", "&limit=1.5"].map((q) => changes(q).then((r) => r.status)));
check(badLimit.every((s) => s === 400), `a bad limit is 400 (${badLimit.join(", ")})`);
check((await changes("&limit=501")).status === 200, "a limit over 500 gives 500 at most");
check((await changes("", "wrong")).status === 404, "/admin/changes with a wrong token is 404, as the admin API");
check((await fetch(`${BASE}/portal/api/changes`)).status === 401, "GET /portal/api/changes without an Access token is 401");
const loggedChange = await logHas(`portal change: local renamed ${k.ref} ${kitchen} -> ${pantry}`);
if (loggedChange !== null) check(loggedChange, "the Worker logs each change");
// #336: each new Channel's object is made at once in its Account's region (oc for the first).
const placeFailed = await logHas("placing Channel", 500);
if (placeFailed !== null) check(!placeFailed, "each new Channel's object is made in the Account's region: no placing failure logged");
// #414: each Channel has a region: the Account's, or one chosen for it.
const inOwn = await adminApi("", "POST", { name: `r-${RUN}` });
check(inOwn.status === 201 && (await inOwn.json()).region === "oc", "a Channel made with no region is in the Account's (oc)");
const inWest = await adminApi("", "POST", { name: `rw-${RUN}`, region: "weur" });
const west = await inWest.json();
check(inWest.status === 201 && west.region === "weur", "a Channel made with region weur is in weur");
check((await adminApi("", "POST", { name: `rx-${RUN}`, region: "mars" })).status === 400, "a Channel made with a bad region is 400");
const regionsListed = (await (await adminApi("")).json()).list;
check(regionsListed.every((c) => typeof c.region === "string") && regionsListed.find((c) => c.ref === west.ref)?.region === "weur", "every Channel in the list has its region");
const createdEntry = (await (await changes("&limit=20")).json()).list.find((e) => e.action === "created" && e.ref === west.ref);
check(createdEntry?.region === "weur", "its `created` entry names its region");
// #415: moving a Channel to another region: a new object there, with its Transcripts and Private.
const own = (await adminApi("")).ok && regionsListed.find((c) => c.name === `r-${RUN}`);
const mv = radio(own.name, "Mo");
const mvClosed = new Promise((ok) => mv.ws.addEventListener("close", (e) => ok(e.code)));
await mv.opened;
const mvJoined = await mv.waitFor((m) => m.t === "joined");
await transcribe(`channel=${own.name}&who=${mvJoined?.you}&spurt=4`);
mv.send({ t: "private", on: true });
await mv.waitFor((m) => m.t === "private");
const movedTo = await adminApi(`/${own.ref}/region`, "PUT", { region: "weur" });
const movedBody = await movedTo.json();
check(movedTo.status === 200 && movedBody.ref === own.ref && movedBody.name === own.name && movedBody.region === "weur", `moving it to weur: 200, the same reference and name, in weur (${movedTo.status})`);
check((await mvClosed) === 1012, "its Member is closed with 1012, a drop it rejoins after");
const mv2 = radio(own.name, "Mo");
await mv2.opened;
const mv2Joined = await mv2.waitFor((m) => m.t === "joined");
check(mv2Joined !== null && mv2Joined.private === true, "it rejoins, and the Channel is still Private");
check((await kept(own.name)).list?.[0]?.spurt === 4, "its kept Transcript came across");
const mvHear = radio(own.name, "Ear");
await mvHear.opened;
await mvHear.waitFor((m) => m.t === "joined");
mv2.send({ t: "floor" });
await mv2.waitFor((m) => m.t === "granted");
mv2.ws.send(frame(mv2Joined?.you ?? 0, 1, 0));
for (const end = Date.now() + 3000; mvHear.frames.length === 0 && Date.now() < end; ) await sleep(20);
check(mvHear.frames.length === 1, "a Radio on it now hears another's Frame");
for (const r of [mv2, mvHear]) await r.close();
const movedEntry = (await (await changes("&limit=20")).json()).list.find((e) => e.action === "region changed" && e.ref === own.ref);
check(movedEntry?.from === "oc" && movedEntry?.region === "weur" && movedEntry?.name === own.name, "a `region changed` entry for the Channel, from oc to weur");
check((await adminApi(`/${own.ref}/region`, "PUT", { region: "weur" })).status === 409, "moving it to the region it's in is 409");
check((await adminApi(`/${own.ref}/region`, "PUT", { region: "mars" })).status === 400, "moving it to a bad region is 400");
check((await fetch(`${BASE}/portal/api/channels/${own.ref}/region`, { method: "PUT", body: JSON.stringify({ region: "oc" }) })).status === 401, "PUT /portal/api/channels/<ref>/region without an Access token is 401");
const startNoAccess = await fetch(`${BASE}/portal/api/invites/accept`, { method: "POST", body: JSON.stringify({ token: "x", name: "Mine", region: "oc" }) });
check(startNoAccess.status === 401, "POST /portal/api/invites/accept (starting an Account) without an Access token is 401");

console.log("\nThe Radio that joined as the Account moved in, later (#334)");
const moverJoined = mover.got.find((m) => m.t === "joined");
check(mover.ws.readyState === 1, "it is still on puck-test");
const moverSaid = await transcribe(`channel=puck-test&who=${moverJoined?.you}&spurt=1`);
check(moverSaid.status === 200, `its Turn is transcribed (${moverSaid.status})`);
check(!!(await mover.waitFor((m) => m.t === "transcript" && m.spurt === 1)), "and it gets the Transcript on puck-test");
const moverKept = await older(`channel=puck-test&before=${Number.MAX_SAFE_INTEGER}`).then((r) => r.json());
check(!!moverKept.list?.some((e) => e.name === `Mover-${RUN}` && e.spurt === 1), "puck-test keeps it, as it always has");
await mover.close();

// RFC 0004: a paired Radio fetches its list, hears when it changes, and joins by reference.
// It pairs as a real one does (#206): it registers through POST /radio/pair, and the Admin
// adds it with its code through /admin/radios, the local-only twin of the Portal's. Every
// request it makes is signed with its key (RFC 0003).
console.log("\nA paired Radio's Channel list, and joining by reference (RFC 0004)");
const me = await keyedRadio({ ip: `10.207.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
const myName = `R1 ${RUN}`;
const tokenQuery = `token=${encodeURIComponent(TOKEN ?? "")}`;
const signedGet = (path, query = "") => me.signUrl("GET", `${BASE}${path}`, "", { query });
const myList = async (etag) => fetch(await signedGet("/radio/channels"), etag ? { headers: { "If-None-Match": etag } } : {});
const unpaired = await myList();
check(unpaired.status === 403 && (await unpaired.json()).error === "Not paired", "before it is paired, GET /radio/channels is 403 Not paired");
const [lounge, porch] = await Promise.all([`la-${RUN}`, `lb-${RUN}`].map((n) => adminApi("", "POST", { name: n }).then((r) => r.json())));
const waiting = await me.pair("R1");
const claimed = await fetch(`${BASE}/admin/radios?${tokenQuery}`, {
  method: "POST",
  body: JSON.stringify({ code: waiting.body?.code, name: myName, channels: [porch.ref, lounge.ref] }),
  headers: { "Content-Type": "application/json" },
});
const myRef = claimed.status === 201 ? (await claimed.json()).ref : null;
check(waiting.body?.state === "waiting" && !!myRef, `paired through /radio/pair and the Admin's claim, with two Channels (${claimed.status})`);
let listed = await myList();
let etag = listed.headers.get("ETag");
let body = await listed.json();
check(listed.status === 200 && /^"[^"]+"$/.test(etag ?? ""), `200 with a strong ETag (${etag})`);
check(body.radio === myName && body.list.map((c) => c.name).join() === `${lounge.name},${porch.name}`, `its name, and its Channels in the Account's order (${body.list.map((c) => c.name)})`);
check(body.list[0].ref === lounge.ref, "each with its reference");
await sleep(1000); // one list a second per key
check((await myList(etag)).status === 304, "the same ETag in If-None-Match: 304");
const tooSoon = await myList(etag);
check(tooSoon.status === 429 && !!tooSoon.headers.get("Retry-After"), "a second list within the second: 429 with Retry-After");

const byRef = (ref, query = tokenQuery) => signedGet(`/ref/${ref}/ws`, query);
const kitchenR1 = radio(null, myName, { url: await byRef(lounge.ref, `${tokenQuery}&name=Ignored`), protocols: ["overline.v1"] });
check(await kitchenR1.opened, "it joins its first Channel by reference");
const krJ = await kitchenR1.waitFor((m) => m.t === "joined");
check(krJ?.members?.map((m) => m.name).join() === myName, "as the name in its record; the name it sent is ignored");
const byName = radio(lounge.name, "Pop");
await byName.opened;
check(!!(await kitchenR1.waitFor((m) => m.t === "member" && m.name === "Pop" && m.present)), "a Radio by name on the same Channel lands beside it");
byName.send({ t: "floor" });
await byName.waitFor((m) => m.t === "granted");
byName.ws.send(frame((await byName.waitFor((m) => m.t === "joined")).you, 0, 0));
await sleep(300);
check(kitchenR1.frames.length === 1, "and the Radio by reference hears its Frames");
byName.send({ t: "end" });
await byName.waitFor((m) => m.t === "end");

// RFC 0005 (#314): a Radio joining 1 s into a 3 s Turn with replay=1 hears it from seq 0.
console.log("\nHearing a Turn from its start (#314)");
/** Joins and records what it hears, in order: control messages by `t`, Frames as their seq. */
const recorded = (r) => {
  const order = [];
  r.onControl((m) => order.push(m.t));
  r.onFrame((b) => order.push(readHeader(b).seq));
  return order;
};
const talkerId = (await byName.waitFor((m) => m.t === "joined")).you;
byName.got.length = 0;
byName.send({ t: "floor" });
check(!!(await byName.waitFor((m) => m.t === "granted")), "Pop takes the Floor for a 3 s Turn");
let lateAsking, lateOrder, plainLate, plainOrder;
for (let seq = 0; seq < 150; seq++) {
  if (seq === 50) {
    lateAsking = radio(null, myName, { url: await byRef(lounge.ref, `${tokenQuery}&replay=1`), protocols: ["overline.v1"] });
    lateOrder = recorded(lateAsking);
    plainLate = radio(lounge.name, "Plain");
    plainOrder = recorded(plainLate);
  }
  byName.ws.send(frame(talkerId, 9, seq));
  await sleep(20);
}
byName.send({ t: "end" });
await lateAsking.waitFor((m) => m.t === "end");
await plainLate.waitFor((m) => m.t === "end");
const lateReplay = lateAsking.got.find((m) => m.t === "replay");
const lateSeqs = lateOrder.filter((x) => typeof x === "number");
check(lateOrder.slice(0, 3).join() === "joined,transcripts,replay", `the asking Radio gets joined, transcripts, then replay (${lateOrder.slice(0, 3)})`);
check(lateReplay?.who === talkerId && lateReplay?.name === "Pop" && lateReplay?.spurt === 9 && lateReplay?.frames > 0 && !("ended" in lateReplay), `replay names the Talker, the spurt and how many kept Frames follow (${JSON.stringify(lateReplay)})`);
check(lateSeqs.length === 150 && lateSeqs.every((s, i) => s === i), `then every Frame from seq 0, in order, no gap or repeat (${lateSeqs.length} Frames, ${lateReplay?.frames} kept)`);
check(lateOrder.at(-1) === "end", "then the Turn's end");
const plainSeqs = plainOrder.filter((x) => typeof x === "number");
check(!plainLate.got.some((m) => m.t === "replay") && plainSeqs.length > 0 && plainSeqs[0] > 0 && plainSeqs.every((s, i) => s === plainSeqs[0] + i), `one that doesn't ask gets no replay and only the live Frames (from seq ${plainSeqs[0]})`);
const endedJoin = radio(null, myName, { url: await byRef(lounge.ref, `${tokenQuery}&replay=1`), protocols: ["overline.v1"] });
const endedReplay = await endedJoin.waitFor((m) => m.t === "replay");
await sleep(300);
check(endedReplay?.frames === 150 && endedReplay?.ended === "end" && endedJoin.frames.length === 150, `just after end, the Turn is still kept: replay with ended "end" and all 150 Frames (${JSON.stringify(endedReplay)})`);
const badReplay = await handshakeAt(await byRef(lounge.ref, `${tokenQuery}&replay=2`), "overline.v1");
check(badReplay.status === 400, `replay with a value other than 1: 400 (${badReplay.status})`);
await Promise.all([lateAsking, plainLate, endedJoin].map((r) => r.close()));

const heardChannels = () => kitchenR1.got.filter((m) => m.t === "channels").length;
const everyRef = (await all()).map((c) => c.ref);
await adminApi("/order", "PUT", { refs: [porch.ref, ...everyRef.filter((r) => r !== porch.ref)] });
check(!!(await kitchenR1.waitFor((m) => m.t === "channels")) && JSON.stringify(kitchenR1.got.find((m) => m.t === "channels")) === '{"t":"channels"}', 'a reorder: its connection hears {"t":"channels"}');
check(!byName.got.some((m) => m.t === "channels"), "and a join by name doesn't");
await sleep(1000);
listed = await myList(etag);
body = listed.status === 200 ? await listed.json() : {};
check(listed.status === 200 && listed.headers.get("ETag") !== etag && body.list?.map((c) => c.name).join() === `${porch.name},${lounge.name}`, "the old ETag now gets 200 and the new order");
etag = listed.headers.get("ETag");
let heardBefore = heardChannels();
await adminApi(`/${porch.ref}`, "PATCH", { archived: true });
for (let i = 0; i < 30 && heardChannels() === heardBefore; i++) await sleep(100);
check(heardChannels() === heardBefore + 1, "archiving one of its Channels: it hears channels again");
await sleep(1000);
body = await (await myList(etag)).json();
check(body.list?.map((c) => c.name).join() === lounge.name, "and the archived Channel is left out of its list");
const archivedJoin = await handshakeAt(await byRef(porch.ref), "overline.v1");
check(archivedJoin.status === 404 && archivedJoin.body === "The Channel is archived\n", "joining the archived one by reference: 404 The Channel is archived");
const unknownJoin = await handshakeAt(await byRef("f".repeat(32)), "overline.v1");
check(unknownJoin.status === 404 && unknownJoin.body === "No such Channel\n", "an unknown reference: 404 No such Channel");
check((await handshakeAt(await byRef("not.a.ref"), "overline.v1")).status === 400, "a reference that breaks its syntax: 400");
const unpairedKey = await keyedRadio();
const strangerJoin = await handshakeAt(await unpairedKey.signUrl("GET", `${BASE}/ref/${lounge.ref}/ws`, "", { query: tokenQuery }), "overline.v1");
check(strangerJoin.status === 403 && strangerJoin.body === "Not paired\n", "a key that isn't paired: 403 Not paired");

const kJoined = await kitchenR1.waitFor((m) => m.t === "joined");
const wavBytes = wav(new Int16Array(1600));
const byRefTranscribe = async (ref, extra = "") =>
  fetch(await me.signUrl("POST", `${BASE}/transcribe`, wavBytes, { query: `${tokenQuery}&ref=${ref}&who=${kJoined?.you}&spurt=4${extra}` }), {
    method: "POST",
    body: wavBytes,
    headers: { "Content-Type": "audio/wav" },
  });
const sentByRef = await byRefTranscribe(lounge.ref);
check(sentByRef.status === 200 && !!(await byName.waitFor((m) => m.t === "transcript" && m.spurt === 4)), "POST /transcribe with ref=, signed over the WAV: the Channel gets the transcript");
const keptByRef = await fetch(await signedGet("/transcripts", `${tokenQuery}&ref=${lounge.ref}&before=${Number.MAX_SAFE_INTEGER}`));
check(keptByRef.status === 200 && (await keptByRef.json()).list?.some((t) => t.spurt === 4 && t.name === myName), "GET /transcripts with ref= lists it");
check((await byRefTranscribe(porch.ref)).status === 404, "/transcribe with an archived ref: 404");
const unknownKept = await fetch(await signedGet("/transcripts", `${tokenQuery}&ref=${"f".repeat(32)}&before=1`));
check(unknownKept.status === 404, "/transcripts with an unknown ref: 404");
check((await byRefTranscribe(lounge.ref, `&channel=${lounge.name}`)).status === 400, "both ref and channel: 400");
const loggedByName = await logHas(`joined by name: name="Pop" channel=${lounge.name}`);
if (loggedByName !== null) check(loggedByName, "the Worker logs joined by name for the join by name");

// The Admin's changes to the same paired Radio, from its side and from a Channel's (#280),
// through /admin, the local-only twin of the Portal's routes. Each one it hears as
// {"t":"channels"}, and each writes one entry in the record of changes.
console.log("\nAn Admin changes the paired Radio, and a Channel's Members (#280)");
const radiosApi = (path, method = "GET", body) =>
  fetch(`${BASE}/admin/radios${path}?${tokenQuery}`, {
    method,
    ...(body !== undefined && { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
  });
/** Waits for the Radio to hear channels once more than `before`. */
const hearsAgain = async (before) => {
  for (let i = 0; i < 30 && heardChannels() === before; i++) await sleep(100);
  return heardChannels() === before + 1;
};
const listNames = async () => {
  await sleep(1000); // one list a second per key
  const r = await myList();
  const b = r.status === 200 ? await r.json() : {};
  return { radio: b.radio, names: b.list?.map((c) => c.name).join() };
};
const loungeMembers = await adminApi(`/${lounge.ref}/members`).then((r) => r.json());
check(JSON.stringify(loungeMembers.list) === JSON.stringify([{ ref: myRef, name: myName, model: "R1", person: null, on: true }]), `GET /admin/channels/<ref>/members: the Radio, on it now (${JSON.stringify(loungeMembers.list)})`);
const den = await adminApi("", "POST", { name: `lc-${RUN}` }).then((r) => r.json());
const before280 = (await changes("&limit=500").then((r) => r.json())).list.length;
heardBefore = heardChannels();
const addedTo = await adminApi(`/${den.ref}/members/${myRef}`, "PUT");
check(addedTo.status === 200 && (await hearsAgain(heardBefore)), `adding it to a new Channel from the Channel's side: 200, and it hears channels (${addedTo.status})`);
check((await listNames()).names === `${lounge.name},${den.name}`, "its list now has that Channel too");
heardBefore = heardChannels();
const takenOff = await adminApi(`/${den.ref}/members/${myRef}`, "DELETE");
check(takenOff.status === 200 && (await hearsAgain(heardBefore)), "taking it off again: 200, and it hears channels");
check((await listNames()).names === lounge.name, "and that Channel is gone from its list");
heardBefore = heardChannels();
const setTo = await radiosApi(`/${myRef}`, "PATCH", { channels: [den.ref, lounge.ref] });
const setBody = setTo.status === 200 ? await setTo.json() : {};
check(setTo.status === 200 && setBody.channels?.map((c) => c.name).join() === `${lounge.name},${den.name}` && (await hearsAgain(heardBefore)), "setting its Channels from its own side: 200, in the Account's order, and it hears channels");
const newName = `R1b ${RUN}`;
heardBefore = heardChannels();
const radioRenamed = await radiosApi(`/${myRef}`, "PATCH", { name: newName });
check(radioRenamed.status === 200 && (await hearsAgain(heardBefore)), "renaming it: 200, and it hears channels");
check((await listNames()).radio === newName, "its list says its new name");
const rejoined = radio(null, "Ignored", { url: await byRef(den.ref), protocols: ["overline.v1"] });
const rejoinedJ = (await rejoined.opened) ? await rejoined.waitFor((m) => m.t === "joined") : null;
check(rejoinedJ?.members?.map((m) => m.name).join() === newName, "and its next join is by that name");
await rejoined.close();
const nobody = "f".repeat(32);
const refused280 = [
  (await radiosApi(`/${myRef}`, "PATCH", { name: "" })).status,
  (await radiosApi(`/${myRef}`, "PATCH", { channels: [porch.ref] })).status, // archived
  (await radiosApi(`/${nobody}`, "PATCH", { name: "Nobody" })).status,
  (await adminApi(`/${lounge.ref}/members/${nobody}`, "PUT")).status,
];
check(refused280.join() === "400,400,404,404", `refused changes: a bad name or Channel 400, a Radio that isn't paired 404 (${refused280.join(", ")})`);
const after280 = (await changes("&limit=500").then((r) => r.json())).list;
const entries280 = after280.slice(0, after280.length - before280);
check(
  entries280.map((e) => e.action).reverse().join() === "changed Radio Channels,changed Radio Channels,changed Radio Channels,renamed Radio" && entries280.every((e) => e.ref === myRef && e.admin === "local"),
  `one entry each in the record of changes, none for the refused ones (${entries280.map((e) => e.action).reverse().join(", ")})`,
);

heardBefore = heardChannels();
const removedBy = await radiosApi(`/${myRef}`, "DELETE");
// CLOSING is enough, as for Ghost below: the service has sent its close.
for (let i = 0; i < 30 && kitchenR1.ws.readyState < 2; i++) await sleep(100);
check(removedBy.status === 204 && kitchenR1.ws.readyState >= 2, `removed by the Admin: 204, and the service closes its connection (${removedBy.status}, readyState ${kitchenR1.ws.readyState})`);
check(!byName.got.some((m) => m.t === "channels") && byName.ws.readyState === 1, "a join by name on the same Channel stays, and hears no channels");
await sleep(1000);
const removed = await myList();
check(removed.status === 410 && (await removed.json()).error === "Removed", "and its list is 410 Removed");
const removedJoin = await handshakeAt(await byRef(lounge.ref), "overline.v1");
check(removedJoin.status === 410, `joining again by reference: 410 (${removedJoin.status})`);
check((await changes("&limit=1").then((r) => r.json())).list[0]?.action === "removed Radio", "and one removed Radio entry");
for (const r of [kitchenR1, byName]) await r.close();
check((await fetch(`${BASE}/portal/api/radios`)).status === 401, "GET /portal/api/radios without an Access token is 401");
// My Channels and signing a Radio out (#339) are a Person's own, behind Access.
check((await fetch(`${BASE}/portal/api/me`)).status === 401, "GET /portal/api/me without an Access token is 401");
// Linking a Radio to a Person and a Person's Channels (#340) are an Owner's or Admin's, behind Access.
check((await fetch(`${BASE}/portal/api/radios/${myRef}/person`, { method: "PUT", body: "{}" })).status === 401, "PUT /portal/api/radios/<ref>/person without an Access token is 401");
check((await fetch(`${BASE}/portal/api/people/x%40example.com/channels`, { method: "PUT", body: "{}" })).status === 401, "PUT /portal/api/people/<who>/channels without an Access token is 401");
// The Account's region (#344) is an Owner's or Admin's to see and an Owner's to change, behind Access.
check((await fetch(`${BASE}/portal/api/region`)).status === 401, "GET /portal/api/region without an Access token is 401");
check((await fetch(`${BASE}/portal/api/region`, { method: "PUT", body: JSON.stringify({ region: "weur" }) })).status === 401, "PUT /portal/api/region without an Access token is 401");
check((await fetch(`${BASE}/portal/api/me/radios/${"0".repeat(32)}`, { method: "DELETE" })).status === 401, "DELETE /portal/api/me/radios/<ref> without an Access token is 401");

// The beta (#331): an Application from the site, with Turnstile's test keys
// (TEMPORARY(#329)): the test site key's widget gives this token, and the service's test
// secret passes it at Cloudflare's siteverify. A Steward lists it, through /admin/beta, the
// local-only twin of the Portal's Beta area.
console.log("\nThe beta: applying, and a Steward listing it (#331)");
const BETA_SITE = "https://popsradio.chrisbarlow.nz";
const betaSite = await fetch(`${BASE}/beta/turnstile`, { headers: { Origin: BETA_SITE } });
check(betaSite.headers.get("access-control-allow-origin") === BETA_SITE && (await betaSite.json()).siteKey === "1x00000000000000000000AA", "GET /beta/turnstile: the test site key, with CORS for the site");
const betaName = `Smoke ${RUN}`;
const application = {
  name: betaName, email: `smoke-${RUN}@example.com`, country: "NZ", city: "Dunedin", heard: "The smoke checks", group: "family", size: 4,
  ages: "8 to 90", languages: "English", radios: ["browser", "r1"], wifi: "yes", hopes: "That it works", feedback: true, call: false, consent: true,
  turnstile: "XXXX.DUMMY.TOKEN.XXXX",
};
const betaPost = (body) => fetch(`${BASE}/beta/apply`, { method: "POST", headers: { "Content-Type": "application/json", Origin: BETA_SITE }, body: JSON.stringify(body) });
const noConsent = await betaPost({ ...application, consent: false });
check(noConsent.status === 400 && (await noConsent.json()).field === "consent", "an Application without consent is 400");
const applied = await betaPost(application);
const appliedBody = await applied.json().catch(() => ({}));
check(applied.status === 201 && typeof appliedBody.withdraw === "string", `POST /beta/apply: 201 with a withdraw token (${applied.status} ${JSON.stringify(appliedBody.error ?? "")})`);
const betaList = await fetch(`${BASE}/admin/beta/applications?${tokenQuery}`).then((r) => r.json());
const betaListed = betaList.list?.find((a) => a.name === betaName);
check(betaListed?.status === "new" && betaListed.email === application.email, "a Steward lists it, status new");
const stewardRecord = await fetch(`${BASE}/admin/beta/record?${tokenQuery}&limit=50`).then((r) => r.json());
check(stewardRecord.list?.some((e) => e.action === "applied" && e.application === betaListed?.id && e.by === "applicant"), "and the Steward record has its applied entry");
check((await fetch(`${BASE}/portal/api/beta/applications`)).status === 404, "the Portal's Beta area without an Access token is 404, as if it weren't there");

// Reviewing it (#332), through /admin/beta as the Steward `local`, and withdrawing by the link.
const stewardCall = (path, method = "GET", body) =>
  fetch(`${BASE}/admin/beta${path}${path.includes("?") ? "&" : "?"}${tokenQuery}`, { method, ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
const appPath = `/applications/${betaListed?.id}`;
const noted = await stewardCall(`${appPath}/notes`, "POST", { text: "Smoke note" });
check(noted.status === 201, `a Steward adds a note: 201 (${noted.status})`);
const full = await stewardCall(appPath).then((r) => r.json());
check(full.hopes === application.hopes && full.notes?.[0]?.text === "Smoke note" && full.notes[0].by === "local", "and reads the Application in full, with the note");
const approvedApp = await stewardCall(appPath, "PATCH", { status: "approved" }).then((r) => r.json());
check(approvedApp.status === "approved", "approves it");
const byStatus = await stewardCall("/applications?status=approved&country=NZ").then((r) => r.json());
check(byStatus.list?.some((a) => a.id === betaListed?.id) && byStatus.list.every((a) => a.status === "approved" && a.country === "NZ"), "and finds it filtered by status and country");
// Inviting the applicant (#333): an Invite to start a new Account; resent, revoked, and made again.
// Under `wrangler dev` there are no Mailjet keys (#496), so the outbox sends nothing: the link comes back to copy.
const invited = await stewardCall(`${appPath}/invite`, "POST");
const invitedBody = await invited.json();
check(invited.status === 201 && invitedBody.role === "owner" && invitedBody.emailed === false && /\/portal\/\?invite=[\w-]{43}$/.test(invitedBody.link ?? ""), `a Steward invites it: 201, as an Owner, with the link to copy (${invited.status})`);
check((await stewardCall(appPath).then((r) => r.json())).status === "invited", "and it's invited");
check((await stewardCall(appPath, "PATCH", { status: "declined" })).status === 409, "an invited one can't be declined: 409");
const resent = await stewardCall(`${appPath}/invite/resend`, "POST").then((r) => r.json());
check(resent.id === invitedBody.id && resent.link !== invitedBody.link, "resending gives the same Invite a new link");
const revokedApp = await stewardCall(`${appPath}/invite`, "DELETE").then((r) => r.json());
check(revokedApp.status === "approved" && revokedApp.invite === null, "revoking it approves the Application again");
check((await stewardCall(`${appPath}/invite`, "POST")).status === 201, "and it can be invited afresh");
const withdrawBeta = (token) => fetch(`${BASE}/beta/withdraw`, { method: "POST", headers: { "Content-Type": "application/json", Origin: BETA_SITE }, body: JSON.stringify({ token }) });
check((await withdrawBeta("not-the-token")).status === 404, "a wrong withdraw link is 404");
const withdrawn = await withdrawBeta(appliedBody.withdraw);
check(withdrawn.status === 200 && withdrawn.headers.get("access-control-allow-origin") === BETA_SITE, `the applicant withdraws by their link: 200 (${withdrawn.status})`);
check((await withdrawBeta(appliedBody.withdraw)).status === 410, "the same link again is 410, and changes nothing");
const afterRecord = await fetch(`${BASE}/admin/beta/record?${tokenQuery}&limit=50`).then((r) => r.json());
const mine = afterRecord.list.filter((e) => e.application === betaListed?.id).map((e) => `${e.by} ${e.action}`).reverse();
check((await stewardCall(`${appPath}/invite/resend`, "POST")).status === 409, "withdrawn, its Invite is revoked: nothing to resend");
check(mine.join() === "applicant applied,local noted,local approved,local invited,local resent,local revoked,local invited,applicant withdrawn",`the Steward record has one entry for each (${mine.join()})`);

console.log(`\nA Member that goes silent (no pings, no close; dropped after ${STALE_MS / 1000} s)`);
check(ghostOpened && ghostJoined?.you === 2, "Ghost joins as 2, after Watcher");
// At least one look: on a slow run the time left can be under 0, and Watcher has heard it already.
const gone = await watcher.waitFor((m) => m.t === "member" && m.id === 2 && m.present === false, Math.max(20, STALE_MS + 15_000 - (Date.now() - ghostAt)));
const goneAfter = (ghostGoneAt ?? Date.now()) - ghostAt;
check(!!gone && goneAfter >= STALE_MS - 1000, `Watcher is told Ghost left (present false), after ${(goneAfter / 1000).toFixed(1)} s`);
check(!!gone && goneAfter <= STALE_MS + 15_000, `within ${(STALE_MS + 15_000) / 1000} s of Ghost joining`);
// CLOSING is enough: the service has sent its close (`wrangler dev` doesn't then drop the TCP link).
// Over the internet the close can reach Ghost after Watcher hears it left, so give it 10 s (#94).
for (let i = 0; i < 100 && ghost.ws.readyState < 2; i++) await new Promise((r) => setTimeout(r, 100));
check(ghost.ws.readyState >= 2, "the service closes Ghost's connection");
const later = radio(quiet, "Later");
await later.opened;
const laterJoined = await later.waitFor((m) => m.t === "joined");
check(laterJoined?.members?.map((m) => m.name).join() === "Watcher,Later" && laterJoined.you === 2, "a later joined lists Watcher and Later, not Ghost (and reuses id 2)");
check(watcher.ws.readyState === 1, "Watcher, who pings, is never dropped");
for (const r of [watcher, later]) await r.close();

// The Accounts view (#343), through /admin/beta as the Steward `local`, who reaches the first
// Account only. Last, as suspending it closes every Radio in it.
console.log("\nThe Accounts view: usage counts, suspend and restore");
const accountsList = await stewardCall("/accounts").then((r) => r.json());
const firstUsage = accountsList.list?.[0];
check(accountsList.list?.length === 1 && firstUsage.suspended === false && firstUsage.channels > 0 && typeof firstUsage.today?.turns === "number", "a Steward lists the first Account's usage counts");
check(!JSON.stringify(accountsList).includes(quiet), "and no Channel's name");
// A Radio paired on the lounge, to see what a closed Account's paired Radios get (#447).
const shut = await keyedRadio({ ip: `10.44.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
const shutWaiting = await shut.pair("R1");
const shutClaimed = await fetch(`${BASE}/admin/radios?${tokenQuery}`, {
  method: "POST",
  body: JSON.stringify({ code: shutWaiting.body?.code, name: `Shut ${RUN}`, channels: [lounge.ref] }),
  headers: { "Content-Type": "application/json" },
});
check(shutClaimed.status === 201, `a second Radio is paired on the lounge (${shutClaimed.status})`);
const onQuiet = radio(quiet, "Suspended");
await onQuiet.opened;
await onQuiet.waitFor((m) => m.t === "joined");
let quietClose = null;
onQuiet.ws.addEventListener("close", (e) => (quietClose = `${e.code} ${e.reason}`));
const suspended = await stewardCall("/accounts/first/suspend", "POST");
check(suspended.status === 200 && (await suspended.json()).suspended === true, `it suspends the Account: 200 (${suspended.status})`);
for (let i = 0; i < 50 && onQuiet.ws.readyState < 2; i++) await sleep(100);
check(onQuiet.ws.readyState >= 2, "its Radio's connection is closed");
// The Account is closed (#447, RFC 0008): 423 `Account closed`, Retry-After: 60, and no reason or date.
const refusedJoin = await handshake(quiet, "Late", "overline.v1");
check(refusedJoin.status === 423 && refusedJoin.body.trim() === "Account closed" && refusedJoin.retryAfter === "60", `a join by name is 423 Account closed, Retry-After ${refusedJoin.retryAfter} (${refusedJoin.status} ${refusedJoin.body?.trim()})`);
const shutList = await fetch(await shut.signUrl("GET", `${BASE}/radio/channels`));
const shutListBody = await shutList.text();
check(shutList.status === 423 && shutListBody === '{"error":"Account closed"}' && shutList.headers.get("Retry-After") === "60", `a paired Radio's list is 423 in place of the list (${shutList.status} ${shutListBody})`);
const shutJoin = await handshakeAt(await shut.signUrl("GET", `${BASE}/ref/${lounge.ref}/ws`, "", { query: tokenQuery }), "overline.v1");
check(shutJoin.status === 423 && shutJoin.body.trim() === "Account closed" && shutJoin.retryAfter === "60", `and its join by reference too (${shutJoin.status} ${shutJoin.body?.trim()})`);
const removedWhileClosed = await myList();
check(removedWhileClosed.status === 410, `a removed key still gets 410 (${removedWhileClosed.status})`);
// The close frame came at once, but under wrangler dev the handshake ends only after workerd's 10 s wait.
await Promise.race([onQuiet.closed, sleep(15000)]);
check(quietClose === "1000 closed", `the connection's close was 1000 closed (${quietClose})`);
check((await stewardCall("/accounts/first/suspend", "POST")).status === 409, "suspending it again is 409");
check((await stewardCall("/accounts/first/restore", "POST")).status === 200, "a Steward restores it");
check((await handshake(quiet, "Back", "overline.v1")).status === 101, "and a join works again");
const reopened = await fetch(await shut.signUrl("GET", `${BASE}/radio/channels`));
check(reopened.status === 200 && (await reopened.json()).list?.[0]?.ref === lounge.ref, `and the paired Radio's list is 200 again (${reopened.status})`);
const accountRecord = await stewardCall("/record?limit=5").then((r) => r.json());
check(accountRecord.list?.slice(0, 2).map((e) => e.action).join() === "restored,suspended", "the Steward record has one entry each");

// Deleting an Account (#345), through /admin as the local Owner of the first Account: it is
// started and cancelled, never left to be erased, so the local service keeps its Account.
console.log("\nDeleting an Account: started with the typed id, then cancelled");
const deletion = (method, confirm) =>
  fetch(`${BASE}/admin/account/deletion?${tokenQuery}`, { method, ...(confirm !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirm }) }) });
check((await deletion("POST", "not its id")).status === 400, "a wrong confirmation is 400");
const onDoomed = radio(quiet, "Doomed");
await onDoomed.opened;
await onDoomed.waitFor((m) => m.t === "joined");
const started = await deletion("POST", firstUsage?.account);
const startedBody = await started.json();
check(started.status === 200 && Date.parse(startedBody.erases) - Date.parse(startedBody.started) === 30 * 86_400_000, `typing the Account's id starts it, for 30 days (${started.status})`);
for (let i = 0; i < 50 && onDoomed.ws.readyState < 2; i++) await sleep(100);
check(onDoomed.ws.readyState >= 2, "its Radio's connection is closed");
const doomedJoin = await handshake(quiet, "Late", "overline.v1");
check(doomedJoin.status === 423 && doomedJoin.body.trim() === "Account closed", `and a join is 423 Account closed, as for a suspension (${doomedJoin.status} ${doomedJoin.body?.trim()})`);
const blocked = await changes();
check(blocked.status === 403 && /being deleted/.test((await blocked.json()).error), "and the rest of the Account is closed, saying when it goes");
const deletingUsage = (await stewardCall("/accounts").then((r) => r.json())).list?.[0];
check(deletingUsage?.deleting?.erases === startedBody.erases, "a Steward sees it being deleted, and when it goes");
check((await deletion("POST", firstUsage?.account)).status === 409, "starting it again is 409");
check((await deletion("DELETE")).status === 200, "the Owner cancels it");
check((await handshake(quiet, "Back again", "overline.v1")).status === 101, "and a join works again");
const deletionEntries = await changes("&limit=2").then((r) => r.json());
check(deletionEntries.list?.map((e) => e.action).join() === "deletion cancelled,deletion started", "the record of changes has one entry each");
check((await deletion("DELETE")).status === 409, "cancelling it again is 409");
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
