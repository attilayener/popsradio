// Tests for the browser Radio's Transcript log (talk-log.js). Run: node --test talk/talk-log.test.mjs
// The list itself and its times are checked in talk-history.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { who } from "./talk-log.js";

test("who marks your own lines", () => {
  assert.equal(who({ name: "Nana", you: false }), "Nana");
  assert.equal(who({ name: "Chris", you: true }), "Chris (you)");
});
