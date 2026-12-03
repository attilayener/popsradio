// Unit tests for /transcribe's channel, who and spurt (#104): which Channel a
// Transcript goes to, or why the request is a 400.
import { test } from "node:test";
import assert from "node:assert/strict";
import { transcriptTarget, CHANNEL_RE } from "../src/params.ts";

const target = (query) => transcriptTarget(new URLSearchParams(query));

test("without channel there's no Channel to send to, whatever else is given", () => {
  assert.equal(target("token=x"), null);
  assert.equal(target("token=x&who=1&spurt=2"), null);
  assert.equal(target("who=nonsense"), null);
});

test("channel, who and spurt give the Channel and the Turn", () => {
  assert.deepEqual(target("channel=family&who=1&spurt=12"), { channel: "family", who: 1, spurt: 12 });
  assert.deepEqual(target("channel=a-1&who=0&spurt=0"), { channel: "a-1", who: 0, spurt: 0 });
  assert.deepEqual(target("channel=x&who=65535&spurt=65535"), { channel: "x", who: 65535, spurt: 65535 });
});

test("a channel the Channel route wouldn't take is bad", () => {
  for (const channel of ["", "Bad_Name", "UPPER", "a b", "x".repeat(33)]) {
    assert.equal(target(`channel=${encodeURIComponent(channel)}&who=1&spurt=1`), "bad", JSON.stringify(channel));
  }
  assert.ok(CHANNEL_RE.test("x".repeat(32)));
});

test("who and spurt must be whole numbers from 0 to 65535", () => {
  for (const n of ["", "-1", "65536", "1.5", "1e2", "0x10", " 1", "abc", "01x"]) {
    assert.equal(target(`channel=x&who=${encodeURIComponent(n)}&spurt=1`), "bad", `who ${JSON.stringify(n)}`);
    assert.equal(target(`channel=x&who=1&spurt=${encodeURIComponent(n)}`), "bad", `spurt ${JSON.stringify(n)}`);
  }
  assert.equal(target("channel=x&spurt=1"), "bad", "who missing");
  assert.equal(target("channel=x&who=1"), "bad", "spurt missing");
});
