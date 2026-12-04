// The note under the state word when a Turn ends. Run: node --test talk/talk-end-note.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { endNote } from "./talk-radio.js";

test("someone else's Turn: a let-go just says they finished", () => {
  assert.equal(endNote("R1 B", "end"), "R1 B finished");
});

test("someone else's Turn ended by the service says why, in words", () => {
  assert.equal(endNote("R1 B", "silence"), "R1 B's Turn ended: 1.5 s of quiet");
  assert.equal(endNote("R1 B", "limit"), "R1 B's Turn ended: 60 s is the most");
  assert.equal(endNote("R1 B", "left"), "R1 B dropped off");
});

test("a reason we don't know still reads as a sentence", () => {
  assert.equal(endNote("R1 B", "something-new"), "R1 B's Turn ended");
  assert.equal(endNote(undefined, "end"), "Turn finished");
});

test("our own Turn, ended by the service while held, says why and what to do", () => {
  assert.equal(endNote(null, "silence", { yours: true }), "Your Turn ended: 1.5 s of quiet. Let go and press again");
  assert.equal(endNote(null, "limit", { yours: true }), "Your Turn ended: 60 s is the most. Let go and press again");
});
