// The Portal page's logic (#205): the admin API calls, names, order and words.
//   node --test portal/*.test.mjs
// No service needed: fetch is faked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { portalApi, nameProblem, asName, talkLink, inOrder, moved, deleteWarning, SIGNED_OUT } from "./portal.js";

const ch = (ref, name, position, archived = false) => ({ ref, name, position, archived });

/** A fetch that answers each call with the next reply, and keeps what it was asked. */
function fakeFetch(...replies) {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body === undefined ? undefined : JSON.parse(init.body) });
    const r = replies.shift();
    if (r instanceof Error) throw r;
    const { status = 200, body = null, type = "application/json" } = r;
    return {
      status, ok: status >= 200 && status < 300,
      headers: { get: (h) => (h.toLowerCase() === "content-type" && body !== null ? type : null) },
      json: async () => (typeof body === "string" ? JSON.parse(body) : body),
      text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
    };
  };
  f.calls = calls;
  return f;
}

test("list asks for the Channels and gives them back", async () => {
  const list = [ch("a".repeat(32), "family", 0)];
  const f = fakeFetch({ body: { list } });
  assert.deepEqual(await portalApi(f).list(), list);
  assert.deepEqual(f.calls, [{ url: "/portal/api/channels", method: "GET", body: undefined }]);
});

test("each change goes to its route with its body", async () => {
  const ref = "b".repeat(32);
  const f = fakeFetch({ status: 201, body: ch(ref, "kitchen", 1) }, { body: ch(ref, "shed", 1) },
    { body: ch(ref, "shed", 1, true) }, { body: ch(ref, "shed", 1) }, { body: { list: [] } }, { status: 204 });
  const api = portalApi(f);
  assert.equal((await api.create("kitchen")).name, "kitchen");
  await api.rename(ref, "shed");
  await api.archive(ref, true);
  await api.archive(ref, false);
  assert.deepEqual(await api.reorder([ref]), []);
  assert.equal(await api.remove(ref), null);
  assert.deepEqual(f.calls, [
    { url: "/portal/api/channels", method: "POST", body: { name: "kitchen" } },
    { url: `/portal/api/channels/${ref}`, method: "PATCH", body: { name: "shed" } },
    { url: `/portal/api/channels/${ref}`, method: "PATCH", body: { archived: true } },
    { url: `/portal/api/channels/${ref}`, method: "PATCH", body: { archived: false } },
    { url: "/portal/api/channels/order", method: "PUT", body: { refs: [ref] } },
    { url: `/portal/api/channels/${ref}`, method: "DELETE", body: undefined },
  ]);
});

test("the service's error is what the Admin sees", async () => {
  const f = fakeFetch({ status: 409, body: { error: "That name is taken in the Account" } });
  await assert.rejects(portalApi(f).create("family"), { message: "That name is taken in the Account", status: 409 });
});

test("a 401 says to reload and sign in again", async () => {
  const f = fakeFetch({ status: 401, body: { error: "Sign in through the Portal" } });
  await assert.rejects(portalApi(f).list(), { message: SIGNED_OUT, status: 401 });
  assert.match(SIGNED_OUT, /reload/i);
});

test("an answer that isn't JSON, such as Access's sign-in page, counts as signed out", async () => {
  const f = fakeFetch({ status: 200, body: "<!doctype html><title>Sign in</title>", type: "text/html" });
  await assert.rejects(portalApi(f).list(), { message: SIGNED_OUT });
});

test("a fetch that fails, as when Access redirects to its sign-in, says to reload", async () => {
  const f = fakeFetch(new TypeError("Failed to fetch"));
  await assert.rejects(portalApi(f).list(), (e) => /reload/i.test(e.message));
});

test("another error with no words still says what happened", async () => {
  const f = fakeFetch({ status: 500, body: null });
  await assert.rejects(portalApi(f).list(), { message: /500/ });
});

test("Channel names: 1 to 32 of a-z, 0-9 and -", () => {
  assert.equal(nameProblem("kitchen"), null);
  assert.equal(nameProblem("a-1"), null);
  assert.equal(nameProblem("x".repeat(32)), null);
  assert.ok(nameProblem(""));
  assert.ok(nameProblem("x".repeat(33)));
  assert.ok(nameProblem("Kitchen"));
  assert.ok(nameProblem("the shed"));
});

test("asName lower-cases what the Admin typed, so a capital letter never stops a Channel", () => {
  assert.equal(asName("Kitchen"), "kitchen");
  assert.equal(asName("  Back-Room "), "back-room");
  assert.equal(nameProblem(asName("Kitchen")), null);
});

test("a Channel name's problem says what's wrong with it", () => {
  assert.match(nameProblem(""), /Type a name/);
  assert.match(nameProblem("x".repeat(33)), /32/);
  assert.match(nameProblem("the shed"), /space/);
  assert.match(nameProblem("the_shed"), /"_"/);
});

test("the talk.html link names the Channel and nothing else", () => {
  assert.equal(talkLink("family"), "https://popsradio.chrisbarlow.nz/talk.html?channel=family");
});

test("inOrder splits the list by position into live and archived", () => {
  const list = [ch("c", "c", 2, true), ch("b", "b", 1), ch("a", "a", 0), ch("d", "d", 3)];
  const { live, archived } = inOrder(list);
  assert.deepEqual(live.map((c) => c.name), ["a", "b", "d"]);
  assert.deepEqual(archived.map((c) => c.name), ["c"]);
});

test("moved swaps a Channel with its next live neighbour, passing archived ones, and keeps every ref", () => {
  const list = [ch("a", "a", 0), ch("x", "x", 1, true), ch("b", "b", 2), ch("c", "c", 3)];
  assert.deepEqual(moved(list, "b", -1), ["b", "x", "a", "c"]);
  assert.deepEqual(moved(list, "a", +1), ["b", "x", "a", "c"]);
  assert.deepEqual(moved(list, "b", +1), ["a", "x", "c", "b"]);
});

test("moved at either end gives null: nothing to do", () => {
  const list = [ch("a", "a", 0), ch("b", "b", 1)];
  assert.equal(moved(list, "a", -1), null);
  assert.equal(moved(list, "b", +1), null);
});

test("the delete confirm names the Channel and its Transcripts", () => {
  const w = deleteWarning("shed");
  assert.match(w, /shed/);
  assert.match(w, /Transcripts/);
  assert.match(w, /can't be undone/i);
});
