// The Portal page's logic (#205): the admin API calls, names, order and words.
//   node --test portal/*.test.mjs
// No service needed: fetch is faked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { portalApi, nameProblem, asName, talkLink, inOrder, moved, deleteWarning, SIGNED_OUT } from "./portal.js";
import { changeText, changeParts, adminText, whenText, moreLimit, CHANGES_FIRST } from "./portal.js";
import { TABS, tabFromHash, tabAfterKey, archivedLabel } from "./portal.js";
import { radioNameProblem, wheel, wheelText, wheelToggled, wheelMoved, notMembers, membersText, removeRadioWarning } from "./portal.js";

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

// The record of changes (#253), from GET /portal/api/changes (#252).
const change = (action, name, more = {}) => ({ at: "2026-12-05T01:02:03.000Z", admin: "chris@example.com", action, ref: "a".repeat(32), name, ...more });

test("changes asks for the newest `limit` changes and gives them back", async () => {
  const list = [change("created", "kitchen")];
  const f = fakeFetch({ body: { list } }, { body: { list: [] } });
  const api = portalApi(f);
  assert.deepEqual(await api.changes(20), list);
  await api.changes(40);
  assert.deepEqual(f.calls.map((c) => `${c.method} ${c.url}`), ["GET /portal/api/changes?limit=20", "GET /portal/api/changes?limit=40"]);
});

test("each change says what happened to which Channel, by name", () => {
  assert.equal(changeText(change("created", "kitchen")), "created kitchen");
  assert.equal(changeText(change("renamed", "hello-dave", { from: "dave" })), "renamed dave to hello-dave");
  assert.equal(changeText(change("archived", "shed")), "archived shed");
  assert.equal(changeText(change("brought back", "shed")), "brought back shed");
  assert.equal(changeText(change("deleted", "shed")), "deleted shed");
  assert.equal(changeText(change("reordered", null, { ref: null, order: ["garden", "family", "test"] })), "put the Channels in the order garden, family, test");
  assert.equal(changeText(change("reordered", null, { ref: null })), "put the Channels in a new order");
});

test("the Channel names are marked out, so the page can set them as names", () => {
  assert.deepEqual(changeParts(change("renamed", "hello-dave", { from: "dave" })), ["renamed ", { name: "dave" }, " to ", { name: "hello-dave" }]);
  assert.deepEqual(changeParts(change("reordered", null, { ref: null, order: ["a", "b"] })), ["put the Channels in the order ", { name: "a" }, ", ", { name: "b" }]);
});

test("an action the page doesn't know yet is still shown, as the service words it", () => {
  assert.equal(changeText(change("muted", "shed")), "muted shed");
});

test("who: the Admin's email; a script's service token; or a local test", () => {
  assert.equal(adminText("chris@example.com"), "chris@example.com");
  assert.equal(adminText("service:abc123.access"), "a script (abc123.access)");
  assert.equal(adminText("local"), "a local test");
});

test("when: the local time, plainly, with Today and Yesterday", () => {
  process.env.TZ = "Pacific/Auckland";
  const now = new Date("2026-12-05T03:00:00Z"); // Sat 5 Dec, 4 pm in Auckland
  assert.equal(whenText("2026-12-05T01:02:03Z", now), "Today, 2:02 pm");
  assert.equal(whenText("2026-12-04T20:30:00Z", now), "Today, 9:30 am");
  assert.equal(whenText("2026-12-04T10:00:00Z", now), "Yesterday, 11:00 pm");
  assert.equal(whenText("2026-12-02T23:05:00Z", now), "Thu 3 Dec, 12:05 pm");
  assert.equal(whenText("2025-12-31T11:00:00Z", now), "Thu 1 Jan, 12:00 am");
  assert.equal(whenText("2025-06-01T00:00:00Z", now), "Sun 1 Jun 2025, 12:00 pm");
  assert.equal(whenText("not a time", now), "not a time");
});

test("Show more: 20 more each time, up to 500, while a page came back full", () => {
  assert.equal(CHANGES_FIRST, 20);
  assert.equal(moreLimit(20, 20), 40);
  assert.equal(moreLimit(40, 40), 60);
  assert.equal(moreLimit(20, 13), null);
  assert.equal(moreLimit(490, 490), 500);
  assert.equal(moreLimit(500, 500), null);
});

// The menu (#253): Channels, Radios (#280), Archived and Recent changes, one shown at a time.

test("the tab comes from the URL's hash, and is Channels for anything else", () => {
  assert.deepEqual(TABS, ["channels", "radios", "archived", "changes"]);
  assert.equal(tabFromHash("#radios"), "radios");
  assert.equal(tabFromHash("#channels"), "channels");
  assert.equal(tabFromHash("#archived"), "archived");
  assert.equal(tabFromHash("#changes"), "changes");
  assert.equal(tabFromHash(""), "channels");
  assert.equal(tabFromHash("#"), "channels");
  assert.equal(tabFromHash("#nonsense"), "channels");
  assert.equal(tabFromHash("#Archived"), "channels");
  assert.equal(tabFromHash(undefined), "channels");
});

test("arrow keys move between the tabs and wrap; Home and End go to the ends", () => {
  assert.equal(tabAfterKey("channels", "ArrowRight"), "radios");
  assert.equal(tabAfterKey("radios", "ArrowRight"), "archived");
  assert.equal(tabAfterKey("archived", "ArrowRight"), "changes");
  assert.equal(tabAfterKey("changes", "ArrowRight"), "channels");
  assert.equal(tabAfterKey("channels", "ArrowLeft"), "changes");
  assert.equal(tabAfterKey("changes", "ArrowLeft"), "archived");
  assert.equal(tabAfterKey("archived", "ArrowLeft"), "radios");
  assert.equal(tabAfterKey("archived", "Home"), "channels");
  assert.equal(tabAfterKey("archived", "End"), "changes");
});

test("other keys don't move between the tabs", () => {
  assert.equal(tabAfterKey("channels", "Enter"), null);
  assert.equal(tabAfterKey("channels", "ArrowDown"), null);
  assert.equal(tabAfterKey("channels", "a"), null);
});

test("the Archived tab counts the archived Channels when there are any", () => {
  assert.equal(archivedLabel(0), "Archived");
  assert.equal(archivedLabel(1), "Archived (1)");
  assert.equal(archivedLabel(2), "Archived (2)");
});

// Paired Radios (#280): the Radios tab, and a Channel's Members in the Channels tab.

const K = "1".repeat(32), G = "2".repeat(32), S = "3".repeat(32);
const account = [ch(K, "kitchen", 0), ch(G, "garage", 1), ch(S, "shed", 2, true)];
const kitchenR1 = { ref: "a".repeat(32), name: "Kitchen R1", model: "R1", channels: [G, K] };
const puck = { ref: "b".repeat(32), name: "Puck", model: "puck", channels: [] };

test("the Radio calls go to their routes with their bodies", async () => {
  const r = kitchenR1.ref;
  const f = fakeFetch({ body: { list: [kitchenR1] } }, { body: kitchenR1 }, { body: kitchenR1 }, { status: 204 },
    { body: { list: [] } }, { body: kitchenR1 }, { body: kitchenR1 });
  const api = portalApi(f);
  assert.deepEqual(await api.radios(), [kitchenR1]);
  await api.renameRadio(r, "Den R1");
  await api.setRadioChannels(r, [K, G]);
  assert.equal(await api.removeRadio(r), null);
  assert.deepEqual(await api.members(K), []);
  await api.addMember(K, r);
  await api.takeOff(K, r);
  assert.deepEqual(f.calls, [
    { url: "/portal/api/radios", method: "GET", body: undefined },
    { url: `/portal/api/radios/${r}`, method: "PATCH", body: { name: "Den R1" } },
    { url: `/portal/api/radios/${r}`, method: "PATCH", body: { channels: [K, G] } },
    { url: `/portal/api/radios/${r}`, method: "DELETE", body: undefined },
    { url: `/portal/api/channels/${K}/members`, method: "GET", body: undefined },
    { url: `/portal/api/channels/${K}/members/${r}`, method: "PUT", body: undefined },
    { url: `/portal/api/channels/${K}/members/${r}`, method: "DELETE", body: undefined },
  ]);
});

test("a Radio's name is a Member name: 1 to 32 characters, none of them control characters", () => {
  assert.equal(radioNameProblem("Kitchen R1"), null);
  assert.equal(radioNameProblem("Nana's R1 🎙"), null);
  assert.equal(radioNameProblem("x".repeat(32)), null);
  assert.equal(radioNameProblem(""), "Type a name for the Radio.");
  assert.equal(radioNameProblem("x".repeat(33)), "That's 33 characters. A Radio's name is up to 32.");
  assert.equal(radioNameProblem("a\tb"), "A Radio's name can't have a tab or other control character.");
});

test("a Radio's wheel is its Channels in its order, by name, archived ones marked", () => {
  assert.deepEqual(wheel({ ...kitchenR1, channels: [S, G, "9".repeat(32)] }, account), [
    { ref: S, name: "shed", archived: true },
    { ref: G, name: "garage", archived: false },
  ]);
});

test("the wheel in words: where it starts, then the rest; none sends it to its pairing screen", () => {
  assert.equal(wheelText(kitchenR1, account), "Starts on garage, then kitchen.");
  assert.equal(wheelText({ ...kitchenR1, channels: [K] }, account), "Only on kitchen.");
  assert.equal(wheelText({ ...kitchenR1, channels: [S, K] }, account), "Starts on kitchen. Also on shed, which is archived.");
  assert.equal(wheelText(puck, account), "On no Channels, so it shows its pairing screen.");
});

test("ticking a Channel puts it last on the wheel; unticking takes it off and keeps the rest in order", () => {
  assert.deepEqual(wheelToggled([G, K], S, true), [G, K, S]);
  assert.deepEqual(wheelToggled([G, K], K, true), [G, K]);
  assert.deepEqual(wheelToggled([G, K, S], K, false), [G, S]);
  assert.deepEqual(wheelToggled([G], K, false), [G]);
});

test("moving a Channel on the wheel swaps it with its neighbour; null at either end", () => {
  assert.deepEqual(wheelMoved([G, K, S], K, -1), [K, G, S]);
  assert.deepEqual(wheelMoved([G, K, S], K, +1), [G, S, K]);
  assert.equal(wheelMoved([G, K, S], G, -1), null);
  assert.equal(wheelMoved([G, K, S], S, +1), null);
  assert.equal(wheelMoved([G, K], S, +1), null);
});

test("a Channel can add the Radios that aren't its Members yet, by name", () => {
  const zed = { ref: "c".repeat(32), name: "Zed", channels: [] };
  assert.deepEqual(notMembers([zed, kitchenR1, puck], K).map((r) => r.name), ["Puck", "Zed"]);
  assert.deepEqual(notMembers([kitchenR1], K), []);
});

test("a Channel's Members in words: how many, and how many are on now", () => {
  assert.equal(membersText([]), "No Radios are Members yet.");
  assert.equal(membersText([{ on: false }]), "1 Member, none on now.");
  assert.equal(membersText([{ on: true }, { on: false }]), "2 Members, 1 on now.");
  assert.equal(membersText([{ on: true }, { on: true }]), "2 Members, both on now.");
  assert.equal(membersText([{ on: true }, { on: true }, { on: true }]), "3 Members, all on now.");
});

test("the remove confirm says what happens to the Radio", () => {
  assert.equal(
    removeRadioWarning("Kitchen R1"),
    "Remove Kitchen R1? It comes off every Channel and goes back to its pairing screen. To use it again, add it with its new Pairing code.",
  );
});

test("each change to a Radio says what happened to which Radio, and its Channels by name", () => {
  const radio = (action, name, more = {}) => change(action, name, { radio: true, ...more });
  assert.equal(changeText(radio("paired", "Kitchen R1", { order: ["kitchen", "garage"] })), "paired Radio Kitchen R1 on kitchen, garage");
  assert.equal(changeText(radio("channels changed", "Kitchen R1", { order: ["garage", "kitchen"] })), "put Radio Kitchen R1 on garage, kitchen");
  assert.equal(changeText(radio("channels changed", "Kitchen R1", { order: [] })), "took Radio Kitchen R1 off every Channel");
  assert.equal(changeText(radio("renamed", "Den R1", { from: "Kitchen R1" })), "renamed Radio Kitchen R1 to Den R1");
  assert.equal(changeText(radio("removed", "Kitchen R1")), "removed Radio Kitchen R1");
  // Radio names are marked apart from Channel names.
  assert.deepEqual(changeParts(radio("channels changed", "Kitchen R1", { order: ["garage"] })), ["put Radio ", { radio: "Kitchen R1" }, " on ", { name: "garage" }]);
  // A Channel's rename is still a Channel's.
  assert.equal(changeText(change("renamed", "hello-dave", { from: "dave" })), "renamed dave to hello-dave");
});
