// Tests for the browser Radio's Transcript log (talk-log.js). Run: node --test talk-log.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { addLine, timeAgo, who, LOG_MAX } from "./talk-log.js";

test("addLine puts the newest first and keeps at most LOG_MAX", () => {
  assert.equal(LOG_MAX, 20);
  let lines = [];
  for (let i = 0; i < 25; i++) lines = addLine(lines, { text: `t${i}` });
  assert.equal(lines.length, 20);
  assert.equal(lines[0].text, "t24");
  assert.equal(lines.at(-1).text, "t5");
});

test("addLine doesn't change the list it was given", () => {
  const a = [{ text: "old" }];
  const b = addLine(a, { text: "new" }, 1);
  assert.deepEqual(a, [{ text: "old" }]);
  assert.deepEqual(b, [{ text: "new" }]);
});

test("who marks your own lines", () => {
  assert.equal(who({ name: "Nana", you: false }), "Nana");
  assert.equal(who({ name: "Chris", you: true }), "Chris (you)");
});

test("timeAgo is short and plain", () => {
  assert.equal(timeAgo(0), "just now");
  assert.equal(timeAgo(9_000), "just now");
  assert.equal(timeAgo(12_000), "10 s ago");
  assert.equal(timeAgo(59_000), "50 s ago");
  assert.equal(timeAgo(60_000), "1 min ago");
  assert.equal(timeAgo(59 * 60_000), "59 min ago");
  assert.equal(timeAgo(2 * 3600_000 + 5), "2 h ago");
  assert.equal(timeAgo(-5_000), "just now", "a clock that runs back a little");
});
