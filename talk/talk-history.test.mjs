// Transcript history on the browser Radio (#121; docs/protocol.md, "Transcripts"):
// the list a Radio gets coming on the Channel, the older ones it scrolls back for,
// and the time each shows.   node --test talk/talk-history.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeLines, timeOf } from "./talk-log.js";
import { keptList, olderTranscripts, transcriptsUrl } from "./talk-transcript.js";
import { Radio } from "./talk-radio.js";

const line = (at, text = `t${at}`) => ({ name: "Pop", text, at });
const ats = (lines) => lines.map((l) => l.at);

test("on join the list replaces what was shown, newest first", () => {
  const shown = [line(900), line(800)];
  const joined = [line(1), line(2), line(3)]; // the service sends oldest first
  const lines = mergeLines([], joined);
  assert.deepEqual(ats(lines), [3, 2, 1]);
  assert.deepEqual(ats(shown), [900, 800], "the old list isn't changed");
});

test("a page of older ones goes below, without repeats (by at)", () => {
  const shown = mergeLines([], [line(21), line(22), line(23)]);
  const page = [line(19), line(20), line(21, "again"), line(22, "again")];
  const lines = mergeLines(shown, page);
  assert.deepEqual(ats(lines), [23, 22, 21, 20, 19]);
  assert.equal(lines[2].text, "t21", "the one already shown stays");
});

test("a new Transcript goes on top, and the list has no cap", () => {
  let lines = [];
  for (let at = 1; at <= 45; at++) lines = mergeLines(lines, [line(at)]);
  assert.equal(lines.length, 45);
  assert.equal(lines[0].at, 45);
  assert.equal(lines.at(-1).at, 1);
  assert.equal(mergeLines(lines, [line(45, "again")]).length, 45, "the same Transcript twice is one line");
});

test("timeOf: the time today, Yesterday, then the day and date", () => {
  // Local times, as the page shows them: these read the same in any time zone.
  const now = new Date(2026, 11, 4, 9, 30).getTime(); // Fri 4 Dec 2026, 9:30
  const at = (...d) => new Date(...d).getTime();
  assert.equal(timeOf(at(2026, 11, 4, 7, 51), now), "7:51");
  assert.equal(timeOf(at(2026, 11, 4, 0, 5), now), "0:05");
  assert.equal(timeOf(at(2026, 11, 3, 19, 51), now), "Yesterday 19:51");
  assert.equal(timeOf(at(2026, 11, 3, 0, 0), now), "Yesterday 0:00");
  assert.equal(timeOf(at(2026, 11, 2, 23, 59), now), "Wed 2 Dec 23:59");
  assert.equal(timeOf(at(2026, 0, 1, 7, 51), now), "Thu 1 Jan 7:51");
  assert.equal(timeOf(at(2026, 11, 4, 9, 31), now), "9:31", "a clock a little ahead, same day");
});

test("timeOf: Yesterday is the calendar day before, not 24 hours", () => {
  const justAfterMidnight = new Date(2026, 11, 4, 0, 1).getTime();
  assert.equal(timeOf(new Date(2026, 11, 3, 23, 58).getTime(), justAfterMidnight), "Yesterday 23:58");
  const firstOfMonth = new Date(2026, 11, 1, 8, 0).getTime();
  assert.equal(timeOf(new Date(2026, 10, 30, 8, 0).getTime(), firstOfMonth), "Yesterday 8:00");
});

test("keptList: each entry's own name and time; ones without words or a time are dropped", () => {
  const list = [
    { who: 1, name: "Pop", spurt: 12, text: " Dinner's at six ", at: 1764792000000 },
    { who: 2, spurt: 0, text: "Hello", at: 5 },
    { who: 2, name: "Nana", spurt: 0, at: 6 },
    { who: 2, name: "Nana", spurt: 0, text: "No time" },
    null,
  ];
  assert.deepEqual(keptList(list), [
    { who: 1, spurt: 12, name: "Pop", text: "Dinner's at six", at: 1764792000000 },
    { who: 2, spurt: 0, name: "Someone", text: "Hello", at: 5 },
  ]);
  assert.deepEqual(keptList(undefined), []);
  assert.deepEqual(keptList("nope"), []);
});

test("transcriptsUrl names the Channel and the time to go back from", () => {
  assert.equal(
    transcriptsUrl("http://127.0.0.1:8787/", "a b", "family", 1764792000000),
    "http://127.0.0.1:8787/transcripts?token=a%20b&channel=family&before=1764792000000",
  );
});

test("olderTranscripts gives the page's entries, and an empty list when there are no more", async () => {
  const asked = [];
  const answer = (list) => async (url) => { asked.push(url); return { ok: true, json: async () => ({ list }) }; };
  const page = await olderTranscripts("http://x", "t", "c", 50, answer([{ who: 1, name: "Pop", spurt: 0, text: "Hi", at: 40 }]));
  assert.deepEqual(page, [{ who: 1, spurt: 0, name: "Pop", text: "Hi", at: 40 }]);
  assert.deepEqual(asked, ["http://x/transcripts?token=t&channel=c&before=50"]);
  assert.deepEqual(await olderTranscripts("http://x", "t", "c", 40, answer([])), []);
  await assert.rejects(olderTranscripts("http://x", "t", "c", 40, async () => ({ ok: false, status: 401 })), /HTTP 401/);
});

class FakeWS {
  static last = null;
  constructor() { this.readyState = 1; this.protocol = "overline.v1"; FakeWS.last = this; }
  send() {}
  close() { this.readyState = 3; }
  from(m) { this.onmessage?.({ data: JSON.stringify(m) }); }
}

function fakeRadio() {
  const lists = [];
  const live = [];
  const r = new Radio({
    base: "http://x", token: "t", channel: "c", name: "Me", source: null, WebSocketImpl: FakeWS,
    onTranscripts: (l) => lists.push(l), onTranscript: (t) => live.push(t),
  });
  r.start();
  const ws = FakeWS.last;
  ws.onopen?.();
  ws.from({ t: "joined", v: 1, you: 1, members: [{ id: 1, name: "Me" }, { id: 2, name: "Chris" }], talking: null });
  return { r, ws, lists, live };
}

test("the Radio hands on the transcripts list it gets coming on the Channel", () => {
  const { r, ws, lists } = fakeRadio();
  ws.from({ t: "transcripts", list: [
    { who: 2, name: "Nana", spurt: 3, text: "Morning", at: 10 }, // id 2 was Nana then, Chris now
    { who: 7, name: "Pop", spurt: 0, text: "Dinner's at six", at: 20 },
  ] });
  ws.from({ t: "transcripts", list: [] });
  assert.deepEqual(lists, [
    [
      { who: 2, spurt: 3, name: "Nana", text: "Morning", at: 10 },
      { who: 7, spurt: 0, name: "Pop", text: "Dinner's at six", at: 20 },
    ],
    [],
  ]);
  r.stop();
});

test("a live transcript carries the service's name and time", () => {
  const { r, ws, live } = fakeRadio();
  ws.from({ t: "transcript", who: 2, name: "Chris", spurt: 4, text: "On my way", at: 1764792000000 });
  assert.deepEqual(live, [{ who: 2, spurt: 4, name: "Chris", text: "On my way", at: 1764792000000, you: false }]);
  r.stop();
});
