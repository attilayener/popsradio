// The Portal page's logic (#205): the admin API calls, names, order and words.
//   node --test portal/*.test.mjs
// No service needed: fetch is faked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { portalApi, nameProblem, asName, talkLink, inOrder, moved, deleteWarning, SIGNED_OUT } from "./portal.js";
import { changeText, changeParts, adminText, whenText, moreLimit, CHANGES_FIRST } from "./portal.js";
import { TABS, tabFromHash, tabAfterKey, archivedTitle, opensArchived } from "./portal.js";
import { chooseAccount, switcherOptions, roleText, canManage, noRoleNote } from "./portal.js";
import { rolesToGive, roleChoice, emailProblem, channelsText, peopleInOrder, inviteMadeText, expiresText, revokeWarning, inviteFromUrl, withoutInvite, acceptedText, roleSetText, newAccountInvite } from "./portal.js";
import { asCode, codeProblem, radioNameProblem, agoText, foundText, tickedInOrder, radioChannelsText, removeWarning, CODE_ALPHABET } from "./portal.js";
import { hasChannel, notMembers, membersText, channelsEditorNote } from "./portal.js";
import { mayRemove, removePersonWarning, signOutWarning, myAccounts, myChannelsNote, myRadiosNote } from "./portal.js";
import { linkExtra, linkedText, editsOwnChannels, linkChoices, linkConfirmText } from "./portal.js";
import { quotaText, deletionTarget, deletionConfirmLabel, deletionProblem, deleteAccountWarning, deletingText } from "./portal.js";
import { signInState, signInTrouble, stillSettingUp, addedText } from "./portal.js";

const ch = (ref, name, position, archived = false) => ({ ref, name, position, archived });

/** A fetch that answers each call with the next reply, and keeps what it was asked. */
function fakeFetch(...replies) {
  const calls = [];
  const f = async (url, init = {}) => {
    const account = init.headers?.["Pops-Account"];
    calls.push({ url, method: init.method ?? "GET", body: init.body === undefined ? undefined : JSON.parse(init.body), ...(account && { account }) });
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

// The menu (#253): Channels, Radios, People (#338) and Recent changes, one shown at a time.
// Archived Channels are a section at the bottom of the Channels tab (#417), not a tab.

test("the tab comes from the URL's hash, and is Channels for anything else", () => {
  assert.deepEqual(TABS, ["channels", "radios", "people", "changes"]);
  assert.equal(tabFromHash("#channels"), "channels");
  assert.equal(tabFromHash("#radios"), "radios");
  assert.equal(tabFromHash("#people"), "people");
  assert.equal(tabFromHash("#changes"), "changes");
  assert.equal(tabFromHash(""), "channels");
  assert.equal(tabFromHash("#"), "channels");
  assert.equal(tabFromHash("#nonsense"), "channels");
  assert.equal(tabFromHash("#Archived"), "channels");
  assert.equal(tabFromHash(undefined), "channels");
});

test("an old #archived link opens the Channels tab with the Archived Channels section open", () => {
  assert.equal(tabFromHash("#archived"), "channels");
  assert.equal(opensArchived("#archived"), true);
  assert.equal(opensArchived("archived"), true);
  assert.equal(opensArchived("#channels"), false);
  assert.equal(opensArchived("#Archived"), false);
  assert.equal(opensArchived(""), false);
  assert.equal(opensArchived(undefined), false);
});

test("arrow keys move between the tabs and wrap; Home and End go to the ends", () => {
  assert.equal(tabAfterKey("channels", "ArrowRight"), "radios");
  assert.equal(tabAfterKey("radios", "ArrowRight"), "people");
  assert.equal(tabAfterKey("people", "ArrowRight"), "changes");
  assert.equal(tabAfterKey("changes", "ArrowRight"), "channels");
  assert.equal(tabAfterKey("channels", "ArrowLeft"), "changes");
  assert.equal(tabAfterKey("changes", "ArrowLeft"), "people");
  assert.equal(tabAfterKey("radios", "Home"), "channels");
  assert.equal(tabAfterKey("radios", "End"), "changes");
});

test("other keys don't move between the tabs", () => {
  assert.equal(tabAfterKey("channels", "Enter"), null);
  assert.equal(tabAfterKey("channels", "ArrowDown"), null);
  assert.equal(tabAfterKey("channels", "a"), null);
});

test("the Archived Channels section's title counts them, and there's no section when none are archived", () => {
  assert.equal(archivedTitle(0), null);
  assert.equal(archivedTitle(1), "Archived Channels (1)");
  assert.equal(archivedTitle(2), "Archived Channels (2)");
});

// The Account switcher (#337).
const FAMILY = { account: "f".repeat(64), name: "Family", role: "owner" };
const CLUB = { account: "c".repeat(64), name: null, role: "none" };

test("accounts asks for the Person's Accounts, naming none; every other call names the chosen Account", async () => {
  const f = fakeFetch({ body: { who: "pat@example.com", list: [FAMILY, CLUB] } }, { body: { list: [] } }, { body: { list: [] } }, { status: 204 });
  let chosen = FAMILY.account;
  const api = portalApi(f, () => chosen);
  assert.deepEqual(await api.accounts(), { who: "pat@example.com", list: [FAMILY, CLUB] });
  await api.list();
  chosen = CLUB.account;
  await api.changes(20);
  await api.remove("b".repeat(32));
  assert.deepEqual(f.calls.map((c) => `${c.method} ${c.url} ${c.account ?? "-"}`), [
    "GET /portal/api/accounts -",
    `GET /portal/api/channels ${FAMILY.account}`,
    `GET /portal/api/changes?limit=20 ${CLUB.account}`,
    `DELETE /portal/api/channels/${"b".repeat(32)} ${CLUB.account}`,
  ]);
});

test("the Account shown is the one chosen before, if the Person is still in it; otherwise their first", () => {
  assert.equal(chooseAccount([FAMILY, CLUB], CLUB.account), CLUB.account);
  assert.equal(chooseAccount([FAMILY, CLUB], "gone"), FAMILY.account);
  assert.equal(chooseAccount([FAMILY, CLUB], null), FAMILY.account);
  assert.equal(chooseAccount([], FAMILY.account), null);
});

test("each Account is shown by its name, or by its place in the list until it has one, with the Person's role", () => {
  assert.deepEqual(switcherOptions([FAMILY, CLUB, { ...CLUB, account: "d".repeat(64), role: "admin" }]), [
    { value: FAMILY.account, text: "Family (Owner)" },
    { value: CLUB.account, text: "Account 2 (No role)" },
    { value: "d".repeat(64), text: "Account 3 (Admin)" },
  ]);
  assert.equal(roleText("owner"), "Owner");
  assert.equal(roleText("admin"), "Admin");
  assert.equal(roleText("none"), "No role");
});

test("Owners and Admins manage the Account's Channels; a Person with no role is told who does", () => {
  assert.equal(canManage("owner"), true);
  assert.equal(canManage("admin"), true);
  assert.equal(canManage("none"), false);
  assert.equal(canManage(undefined), false);
  assert.equal(noRoleNote("Family"), "You have no role in Family, so you can't change its Channels. Its Owners and Admins can.");
});

test("role changes and leaving are worded, with the Person marked out", () => {
  const person = (action, more) => change(action, "pat@example.com", { ref: null, ...more });
  assert.equal(changeText(person("role changed", { from: "none", role: "admin" })), "made pat@example.com an Admin");
  assert.equal(changeText(person("role changed", { from: "admin", role: "owner" })), "made pat@example.com an Owner");
  assert.equal(changeText(person("role changed", { from: "owner", role: "none" })), "took pat@example.com's role away");
  assert.equal(changeText(person("left")), "left the Account");
  assert.equal(changeText(person("added")), "added pat@example.com");
  assert.equal(changeText(change("moved in", null, { ref: null })), "moved the Account in");
  assert.deepEqual(changeParts(person("role changed", { from: "none", role: "admin" })), ["made ", { person: "pat@example.com" }, " an Admin"]);
});

// The People tab (#338).

test("the People calls go to their routes, naming the chosen Account; accepting an Invite names none", async () => {
  const id = "c".repeat(32);
  const f = fakeFetch({ body: { list: [] } }, { status: 201, body: {} }, { body: {} }, { body: { list: [] } }, { status: 201, body: {} }, { status: 204 }, { body: {} });
  const api = portalApi(f, () => "acct-1");
  assert.deepEqual(await api.people(), []);
  await api.addPerson("nan@example.com", "none", ["a".repeat(32)]);
  await api.setRole("pat+radio@example.com", "admin");
  assert.deepEqual(await api.invites(), []);
  await api.invite("nan@example.com", "admin", []);
  assert.equal(await api.revoke(id), null);
  await api.accept("the-token");
  assert.deepEqual(f.calls, [
    { url: "/portal/api/people", method: "GET", body: undefined, account: "acct-1" },
    { url: "/portal/api/people", method: "POST", body: { who: "nan@example.com", role: "none", channels: ["a".repeat(32)] }, account: "acct-1" },
    { url: "/portal/api/people/pat%2Bradio%40example.com", method: "PATCH", body: { role: "admin" }, account: "acct-1" },
    { url: "/portal/api/invites", method: "GET", body: undefined, account: "acct-1" },
    { url: "/portal/api/invites", method: "POST", body: { email: "nan@example.com", role: "admin", channels: [] }, account: "acct-1" },
    { url: `/portal/api/invites/${id}`, method: "DELETE", body: undefined, account: "acct-1" },
    { url: "/portal/api/invites/accept", method: "POST", body: { token: "the-token" } },
  ]);
});

test("an Owner can give any role; an Admin no role only; a Person with no role none", () => {
  assert.deepEqual(rolesToGive("owner"), ["none", "admin", "owner"]);
  assert.deepEqual(rolesToGive("admin"), ["none"]);
  assert.deepEqual(rolesToGive("none"), []);
  assert.deepEqual(rolesToGive("owner").map(roleChoice), ["No role: just their Channels", "Admin", "Owner"]);
});

test("an email's problem says what's wrong with it", () => {
  assert.equal(emailProblem(" nan@example.com "), null);
  assert.equal(emailProblem(""), "Type their email.");
  assert.equal(emailProblem("nan @example.com"), "An email has no spaces.");
  assert.match(emailProblem("nan"), /needs an @ and a domain/);
  assert.match(emailProblem("nan@example"), /needs an @ and a domain/);
});

test("a Person's Channels by name, in the Account's words; Owners and Admins have every Channel", () => {
  const channels = [ch("a".repeat(32), "kitchen", 0), ch("b".repeat(32), "garden", 1)];
  assert.equal(channelsText("none", ["b".repeat(32), "a".repeat(32)], channels), "garden, kitchen");
  assert.equal(channelsText("none", ["d".repeat(32)], channels), "No Channels yet", "a Channel no longer here is left out");
  assert.equal(channelsText("none", [], channels), "No Channels yet");
  assert.equal(channelsText("admin", [], channels), "Every Channel");
  assert.equal(channelsText("owner", [], channels), "Every Channel");
});

test("the People list: Owners, then Admins, then everyone else, each by email", () => {
  const list = [{ who: "zed@x.nz", role: "none" }, { who: "bo@x.nz", role: "admin" }, { who: "al@x.nz", role: "none" }, { who: "yo@x.nz", role: "owner" }];
  assert.deepEqual(peopleInOrder(list).map((p) => p.who), ["yo@x.nz", "bo@x.nz", "al@x.nz", "zed@x.nz"]);
});

test("a made Invite says whether it was emailed, and either way offers its link", () => {
  assert.equal(inviteMadeText({ email: "nan@x.nz", emailed: true }), "Emailed an Invite to nan@x.nz. It works once, within 7 days. You can copy its link too:");
  assert.equal(inviteMadeText({ email: "nan@x.nz", emailed: false }), "Email isn't set up yet, so copy this link and send it to nan@x.nz yourself. It works once, within 7 days, and only for them:");
});

test("when a pending Invite runs out, plainly", () => {
  const now = new Date("2026-12-05T00:00:00Z");
  assert.equal(expiresText("2026-12-12T00:00:00Z", now), "Expires in 7 days");
  assert.equal(expiresText("2026-12-11T23:59:00Z", now), "Expires in 7 days", "one made a moment ago says 7");
  assert.equal(expiresText("2026-12-06T06:00:00Z", now), "Expires tomorrow");
  assert.equal(expiresText("2026-12-05T08:00:00Z", now), "Expires today");
  assert.equal(revokeWarning("nan@x.nz"), "Revoke the Invite for nan@x.nz? Its link stops working. You can make another.");
});

test("an Invite's link: the token comes from the address, and comes off it once tried", () => {
  assert.equal(inviteFromUrl("?invite=abc-123_x"), "abc-123_x");
  assert.equal(inviteFromUrl("?other=1"), null);
  assert.equal(inviteFromUrl(""), null);
  assert.equal(withoutInvite("https://popsradio.chrisbarlow.nz/portal/?invite=abc#people"), "/portal/#people");
  assert.equal(withoutInvite("https://popsradio.chrisbarlow.nz/portal/?x=1&invite=abc"), "/portal/?x=1");
  assert.equal(acceptedText("Barlow family", "none"), "You're in Barlow family now, with your Channels.");
  assert.equal(acceptedText("Account 2", "admin"), "You're in Account 2 now, as an Admin.");
  assert.equal(acceptedText("Account 2", "owner"), "You're in Account 2 now, as an Owner.");
  assert.equal(roleSetText("pat@x.nz", "admin"), "pat@x.nz is now an Admin.");
  assert.equal(roleSetText("pat@x.nz", "none"), "pat@x.nz has no role now: just their Channels.");
});

// Opening an Invite's link (#333): what it is, and for one to start a new Account, what's next.

test("opening an Invite's link asks the service what it is, naming no Account", async () => {
  const f = fakeFetch({ body: { newAccount: true, email: "pat@x.nz", role: "owner", expires: "2026-12-12T01:00:00.000Z" } });
  const api = portalApi(f, () => "acct-1");
  assert.equal((await api.openInvite("the-token")).newAccount, true);
  assert.deepEqual(f.calls, [{ url: "/portal/api/invites/open", method: "POST", body: { token: "the-token" } }]);
});

test("an Invite to start a new Account says it's for them, until when, and what comes next", () => {
  const v = newAccountInvite({ newAccount: true, email: "pat@x.nz", role: "owner", expires: "2026-12-12T01:00:00.000Z" }, "en-NZ", "UTC");
  assert.equal(v.title, "You're invited to the Pop's Radio beta");
  assert.equal(v.lead, "This Invite is for pat@x.nz: to start your own Account on Pop's Radio, as its Owner.");
  assert.deepEqual(v.steps, [
    "Accept the Invite, then name your Account and confirm its region. That makes your Account.",
    "Add a Channel or two: one for each group who talk together.",
    "Add your Radios, and invite your people.",
  ]);
  assert.equal(v.until, "The link works once, until 12 December.");
});

test("bringing people in is worded in Recent changes, with the Person marked out", () => {
  const p = (action, more) => change(action, "nan@x.nz", { ref: null, ...more });
  assert.equal(changeText(p("added", { role: "none" })), "added nan@x.nz");
  assert.equal(changeText(p("added", { role: "admin" })), "added nan@x.nz as an Admin");
  assert.equal(changeText(p("invite made", { role: "none" })), "made an Invite for nan@x.nz");
  assert.equal(changeText(p("invite made", { role: "owner" })), "made an Invite for nan@x.nz as an Owner");
  assert.equal(changeText(p("invite sent", { role: "none" })), "emailed an Invite to nan@x.nz");
  assert.equal(changeText(p("invite revoked", { role: "none" })), "revoked the Invite for nan@x.nz");
  assert.equal(changeText(p("invite used", { role: "none" })), "joined with an Invite");
  assert.equal(changeText(p("invite used", { role: "admin" })), "joined with an Invite as an Admin");
  assert.deepEqual(changeParts(p("invite made", { role: "none" })), ["made an Invite for ", { person: "nan@x.nz" }]);
});

// Radios (#206)

test("the Radio calls go to /portal/api/radios with their bodies", async () => {
  const ref = "c".repeat(32);
  const radio = { ref, name: "Kitchen R1", model: "R1", channels: [], addedBy: "a", addedAt: "2026-12-05T01:00:00.000Z" };
  const f = fakeFetch({ body: { list: [radio] } }, { body: { model: "R1", name: null, registered: "x" } }, { status: 201, body: radio }, { status: 204 });
  const api = portalApi(f);
  assert.deepEqual(await api.radios(), [radio]);
  await api.peekCode("K7P2XM");
  await api.addRadio("K7P2XM", "Kitchen R1", ["a".repeat(32)]);
  assert.equal(await api.removeRadio(ref), null);
  assert.deepEqual(f.calls, [
    { url: "/portal/api/radios", method: "GET", body: undefined },
    { url: "/portal/api/radios/code/K7P2XM", method: "GET", body: undefined },
    { url: "/portal/api/radios", method: "POST", body: { code: "K7P2XM", name: "Kitchen R1", channels: ["a".repeat(32)] } },
    { url: `/portal/api/radios/${ref}`, method: "DELETE", body: undefined },
  ]);
});

test("an expired or wrong code comes back as the service's words", async () => {
  const f = fakeFetch({ status: 404, body: { error: "No Radio is waiting with that code" } });
  await assert.rejects(portalApi(f).peekCode("K7P2XM"), { message: "No Radio is waiting with that code", status: 404 });
});

test("a code is read in either case, with spaces or hyphens", () => {
  assert.equal(asCode("k7p 2xm"), "K7P2XM");
  assert.equal(asCode(" K7P-2XM "), "K7P2XM");
  assert.equal(codeProblem("K7P2XM"), null);
});

test("a code outside the alphabet is refused with 'check the code', never guessed at", () => {
  assert.equal(CODE_ALPHABET.length, 30);
  for (const c of ["K7P2X0", "K7P2XO", "K7P2X1", "K7P2XI", "K7P2XL", "K7P2XU"]) assert.match(codeProblem(c), /^Check the code/, c);
  assert.match(codeProblem(""), /Type the code/);
  assert.match(codeProblem("K7P2X"), /six characters. That's 5/);
  assert.match(codeProblem("K7P2XMM"), /That's 7/);
});

test("a Radio's name is 1 to 32 characters with no control characters", () => {
  assert.equal(radioNameProblem("Kitchen R1"), null);
  assert.equal(radioNameProblem("x".repeat(32)), null);
  assert.match(radioNameProblem(""), /Give the Radio a name/);
  assert.match(radioNameProblem("x".repeat(33)), /33 characters/);
  assert.match(radioNameProblem("a\tb"), /can't have/);
});

test("what a code belongs to, in words", () => {
  const now = new Date("2026-12-05T01:10:00Z");
  assert.equal(foundText({ model: "R1", name: null, registered: "2026-12-05T01:08:00Z" }, now), "A new R1, registered 2 minutes ago.");
  assert.equal(foundText({ model: null, name: null, registered: "2026-12-05T01:09:59Z" }, now), "A new Radio, registered just now.");
  assert.match(foundText({ model: "R1", name: "Kitchen R1", registered: "2026-12-05T01:00:00Z" }, now), /^This is Kitchen R1, which has no Channels now/);
  assert.equal(agoText("2026-12-05T01:09:00Z", now), "a minute ago");
});

test("the ticked Channels go in the Account's order, without archived ones", () => {
  const list = [ch("b", "kitchen", 1), ch("a", "family", 0), ch("c", "old", 2, true)];
  assert.deepEqual(tickedInOrder(list, new Set(["b", "a", "c"])), ["a", "b"]);
  assert.deepEqual(tickedInOrder(list, new Set()), []);
});

test("a Radio's Channels and the remove warning, in words", () => {
  assert.equal(radioChannelsText({ channels: [{ ref: "a", name: "family" }, { ref: "b", name: "kitchen" }] }), "family, kitchen");
  assert.match(radioChannelsText({ channels: [] }), /pairing screen/);
  assert.match(removeWarning("Kitchen R1"), /^Remove Kitchen R1\? It comes off every Channel and goes back to its pairing screen\. Its key is refused/);
});

// An Admin's changes to a paired Radio, and a Channel's Members (#280).

const K = "1".repeat(32), G = "2".repeat(32);
const kitchenR1 = { ref: "a".repeat(32), name: "Kitchen R1", model: "R1", channels: [{ ref: K, name: "kitchen" }, { ref: G, name: "garage" }] };
const puck = { ref: "b".repeat(32), name: "Puck", model: "puck", channels: [] };

test("the calls that change a Radio, and a Channel's Members, go to their routes with their bodies", async () => {
  const r = kitchenR1.ref;
  const f = fakeFetch({ body: kitchenR1 }, { body: kitchenR1 }, { body: { list: [] } }, { body: kitchenR1 }, { body: kitchenR1 });
  const api = portalApi(f);
  await api.renameRadio(r, "Den R1");
  await api.setRadioChannels(r, [K, G]);
  assert.deepEqual(await api.members(K), []);
  await api.addMember(K, r);
  await api.takeOff(K, r);
  assert.deepEqual(f.calls, [
    { url: `/portal/api/radios/${r}`, method: "PATCH", body: { name: "Den R1" } },
    { url: `/portal/api/radios/${r}`, method: "PATCH", body: { channels: [K, G] } },
    { url: `/portal/api/channels/${K}/members`, method: "GET", body: undefined },
    { url: `/portal/api/channels/${K}/members/${r}`, method: "PUT", body: undefined },
    { url: `/portal/api/channels/${K}/members/${r}`, method: "DELETE", body: undefined },
  ]);
});

test("a Channel can add the Radios that don't have it yet, by name", () => {
  const zed = { ref: "c".repeat(32), name: "Zed", channels: [] };
  assert.deepEqual(notMembers([zed, kitchenR1, puck], K).map((r) => r.name), ["Puck", "Zed"]);
  assert.deepEqual(notMembers([kitchenR1], K), []);
  assert.equal(hasChannel(kitchenR1, G), true);
  assert.equal(hasChannel(puck, G), false);
});

test("a Channel's Members in words: how many Radios, and how many are on it now", () => {
  assert.equal(membersText([]), "No Radios have this Channel yet.");
  assert.equal(membersText([{ on: false }]), "1 Radio, not on it now.");
  assert.equal(membersText([{ on: true }]), "1 Radio, on it now.");
  assert.equal(membersText([{ on: true }, { on: false }]), "2 Radios, 1 on it now.");
  assert.equal(membersText([{ on: true }, { on: true }]), "2 Radios, both on it now.");
  assert.equal(membersText([{ on: true }, { on: true }, { on: true }]), "3 Radios, all on it now.");
  assert.equal(membersText([{ on: false }, { on: false }]), "2 Radios, none on it now.");
});

test("the Channels editor warns when no Channel is ticked", () => {
  assert.match(channelsEditorNote(new Set([K])), /Account's order/);
  assert.match(channelsEditorNote(new Set()), /pairing screen/);
});

test("each change to a Radio says what happened to which Radio, with its Channels by name", () => {
  const radio = (action, name, more = {}) => change(action, name, more);
  assert.equal(changeText(radio("added Radio", "Kitchen R1")), "added Radio Kitchen R1");
  assert.equal(changeText(radio("changed Radio Channels", "Kitchen R1", { order: ["kitchen", "garage"] })), "put Radio Kitchen R1 on kitchen, garage");
  assert.equal(changeText(radio("changed Radio Channels", "Kitchen R1", { order: [] })), "took Radio Kitchen R1 off every Channel");
  assert.equal(changeText(radio("renamed Radio", "Den R1", { from: "Kitchen R1" })), "renamed Radio Kitchen R1 to Den R1");
  assert.equal(changeText(radio("removed Radio", "Kitchen R1")), "removed Radio Kitchen R1");
  // Radio names are marked apart from Channel names.
  assert.deepEqual(changeParts(radio("changed Radio Channels", "Kitchen R1", { order: ["garage"] })), ["put Radio ", { radio: "Kitchen R1" }, " on ", { name: "garage" }]);
  // A Channel's rename is still a Channel's.
  assert.equal(changeText(change("renamed", "hello-dave", { from: "dave" })), "renamed dave to hello-dave");
});

// Removing a Person, and My Channels (#339).

test("removing a Person, My Channels and signing a Radio out go to their routes", async () => {
  const ref = "d".repeat(32);
  const me = { who: "pat@x.nz", role: "none", channels: [], radios: [] };
  const f = fakeFetch({ status: 204 }, { body: me }, { status: 204 });
  const api = portalApi(f, () => "acct");
  assert.equal(await api.removePerson("Nan+1@x.nz"), null);
  assert.deepEqual(await api.me(), me);
  assert.equal(await api.signOut(ref), null);
  assert.deepEqual(f.calls, [
    { url: "/portal/api/people/Nan%2B1%40x.nz", method: "DELETE", body: undefined, account: "acct" },
    { url: "/portal/api/me", method: "GET", body: undefined, account: "acct" },
    { url: `/portal/api/me/radios/${ref}`, method: "DELETE", body: undefined, account: "acct" },
  ]);
});

test("who you may remove: an Owner anyone else, an Admin plain Persons only, a plain Person no one; never yourself here", () => {
  const p = (who, role) => ({ who, role, channels: [] });
  const me = "me@x.nz";
  assert.equal(mayRemove("owner", p("o2@x.nz", "owner"), me), true);
  assert.equal(mayRemove("owner", p("a@x.nz", "admin"), me), true);
  assert.equal(mayRemove("owner", p("n@x.nz", "none"), me), true);
  assert.equal(mayRemove("admin", p("a@x.nz", "admin"), me), false);
  assert.equal(mayRemove("admin", p("o@x.nz", "owner"), me), false);
  assert.equal(mayRemove("admin", p("n@x.nz", "none"), me), true);
  assert.equal(mayRemove("none", p("n@x.nz", "none"), me), false);
  assert.equal(mayRemove("owner", p(me, "owner"), me), false, "leaving isn't removing");
});

test("the remove and sign-out confirms say what goes, and what stays", () => {
  assert.equal(
    removePersonWarning("nan@x.nz"),
    "Remove nan@x.nz from the Account? Their Radios in this Account are removed too and go back to their pairing screen. Their Radios in other Accounts carry on.",
  );
  assert.equal(
    signOutWarning("Pat's R1"),
    "Sign out Pat's R1? It comes off every Channel and goes back to its pairing screen. To use it again, pair it again with a new code.",
  );
});

test("My Channels: your Accounts with your role in each, the one open marked", () => {
  const list = [{ account: "a", name: "Family", role: "none" }, { account: "b", name: null, role: "admin" }];
  assert.deepEqual(myAccounts(list, "b"), [
    { account: "a", label: "Family", role: "none", roleText: "No role", open: false },
    { account: "b", label: "Account 2", role: "admin", roleText: "Admin", open: true },
  ]);
});

test("My Channels says so when you have no Channels or no Radios in the Account", () => {
  assert.equal(myChannelsNote([]), "You have no Channels in this Account yet. Its Owners and Admins can give you some.");
  assert.equal(myChannelsNote([{ ref: "r", name: "kitchen" }]), "");
  assert.equal(myRadiosNote([]), "No Radios of yours in this Account.");
  assert.equal(myRadiosNote([{ name: "Pat's R1" }]), "");
});

test("removing a Person, their Radios going with them, and signing out are worded in Recent changes", () => {
  const e = (action, name, more = {}) => ({ at: "2026-12-05T01:00:00.000Z", admin: "ada@x.nz", action, ref: null, name, ...more });
  assert.equal(changeText(e("removed", "nan@x.nz", { role: "none" })), "removed nan@x.nz from the Account");
  assert.equal(changeText(e("removed", "al@x.nz", { role: "admin" })), "removed al@x.nz, an Admin, from the Account");
  assert.deepEqual(changeParts(e("removed", "nan@x.nz", { role: "none" })), ["removed ", { person: "nan@x.nz" }, " from the Account"]);
  assert.equal(changeText(e("removed Radio", "Pat's R1", { person: "pat@x.nz" })), "removed Radio Pat's R1 with pat@x.nz");
  assert.deepEqual(changeParts(e("removed Radio", "Pat's R1", { person: "pat@x.nz" })), ["removed Radio ", { radio: "Pat's R1" }, " with ", { person: "pat@x.nz" }]);
  assert.equal(changeText(e("signed out Radio", "Pat's R1", { person: "pat@x.nz" })), "signed out Radio Pat's R1");
});

test("signing in on a Radio (#320) is worded in Recent changes", () => {
  const e = { at: "2026-12-05T01:00:00.000Z", admin: "pat@x.nz", action: "signed in Radio", ref: "r", name: "Pat's phone", person: "pat@x.nz" };
  assert.equal(changeText(e), "signed in on Radio Pat's phone");
  assert.deepEqual(changeParts(e), ["signed in on Radio ", { radio: "Pat's phone" }]);
});

// Linking a paired Radio to a Person (#340).

test("linking, unlinking and a Person's Channels go to their routes; a refused link carries its extra Channels", async () => {
  const ref = "e".repeat(32);
  const extra = [{ ref: "s".repeat(32), name: "shed" }];
  const f = fakeFetch({ status: 409, body: { error: "Linking gives them Channels they don't have: confirm to give them these too", extra } }, { body: { ref } }, { body: { ref } }, { body: { who: "pat@x.nz", role: "none", channels: [] } });
  const api = portalApi(f, () => "acct");
  const refused = await api.linkRadio(ref, "pat@x.nz").catch((e) => e);
  assert.equal(refused.status, 409);
  assert.deepEqual(linkExtra(refused), extra);
  assert.deepEqual(await api.linkRadio(ref, "pat@x.nz", true), { ref });
  await api.unlinkRadio(ref);
  await api.setPersonChannels("pat@x.nz", ["k".repeat(32)]);
  assert.deepEqual(f.calls, [
    { url: `/portal/api/radios/${ref}/person`, method: "PUT", body: { who: "pat@x.nz" }, account: "acct" },
    { url: `/portal/api/radios/${ref}/person`, method: "PUT", body: { who: "pat@x.nz", confirm: true }, account: "acct" },
    { url: `/portal/api/radios/${ref}/person`, method: "DELETE", body: undefined, account: "acct" },
    { url: "/portal/api/people/pat%40x.nz/channels", method: "PUT", body: { channels: ["k".repeat(32)] }, account: "acct" },
  ]);
  assert.equal(linkExtra(new Error("other")), null, "any other refusal has no extra Channels");
});

test("a linked Radio says whose Channels it has; per-Radio editing is off for it", () => {
  const radio = { name: "Pat's R1", channels: [{ ref: "k", name: "kitchen" }], person: "pat@x.nz" };
  assert.equal(linkedText(radio), "Channels from pat@x.nz");
  assert.equal(linkedText({ ...radio, person: null }), null);
  assert.equal(editsOwnChannels(radio), false);
  assert.equal(editsOwnChannels({ ...radio, person: null }), true);
  // A Channel can't add a linked Radio: it follows its Person's Channels.
  const radios = [{ ref: "a", name: "Spare", channels: [], person: null }, { ref: "b", name: "Pat's R1", channels: [], person: "pat@x.nz" }];
  assert.deepEqual(notMembers(radios, "k").map((r) => r.name), ["Spare"]);
});

test("the Persons a Radio can be linked to: everyone but the one it follows, Owners first", () => {
  const people = [{ who: "pat@x.nz", role: "none" }, { who: "chris@x.nz", role: "owner" }, { who: "nan@x.nz", role: "none" }];
  assert.deepEqual(linkChoices(people, { person: null }).map((p) => p.who), ["chris@x.nz", "nan@x.nz", "pat@x.nz"]);
  assert.deepEqual(linkChoices(people, { person: "pat@x.nz" }).map((p) => p.who), ["chris@x.nz", "nan@x.nz"]);
});

test("the link confirm names the Channels the Person would gain", () => {
  assert.equal(
    linkConfirmText("Spare", "pat@x.nz", [{ name: "shed" }, { name: "loft" }]),
    "Linking Spare gives pat@x.nz shed and loft too, and every Radio linked to them follows. Give them these Channels?",
  );
  assert.equal(
    linkConfirmText("Spare", "pat@x.nz", [{ name: "shed" }]),
    "Linking Spare gives pat@x.nz shed too, and every Radio linked to them follows. Give them this Channel?",
  );
});

test("linking, unlinking and a Person's Channels are worded in Recent changes", () => {
  const e = (action, name, more = {}) => ({ at: "2026-12-05T01:00:00.000Z", admin: "ada@x.nz", action, ref: "r", name, ...more });
  assert.equal(changeText(e("linked Radio", "Spare", { person: "pat@x.nz", order: [] })), "linked Radio Spare to pat@x.nz");
  assert.equal(changeText(e("linked Radio", "Spare", { person: "pat@x.nz", order: ["shed"] })), "linked Radio Spare to pat@x.nz, giving them shed");
  assert.deepEqual(changeParts(e("linked Radio", "Spare", { person: "pat@x.nz", order: ["shed"] })), ["linked Radio ", { radio: "Spare" }, " to ", { person: "pat@x.nz" }, ", giving them ", { name: "shed" }]);
  assert.equal(changeText(e("unlinked Radio", "Spare", { person: "pat@x.nz" })), "unlinked Radio Spare from pat@x.nz");
  assert.equal(changeText(e("changed Person Channels", "pat@x.nz", { ref: null, order: ["kitchen", "hall"] })), "gave pat@x.nz the Channels kitchen, hall");
  assert.equal(changeText(e("changed Person Channels", "pat@x.nz", { ref: null, order: [] })), "took pat@x.nz's Channels away");
});

test("today's use of the quota (#342) is fetched from /portal/api/quota, naming the Account", async () => {
  const q = { minutes: 15, usedSeconds: 200, paused: false, resumes: 1796515200000 };
  const f = fakeFetch({ body: q });
  assert.deepEqual(await portalApi(f, () => "acct").quota(), q);
  assert.deepEqual(f.calls, [{ url: "/portal/api/quota", method: "GET", body: undefined, account: "acct" }]);
});

test("today's use is one small line: minutes used of the quota, or paused until when, in local time", () => {
  const now = new Date(2026, 11, 6, 9, 30);
  const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
  assert.equal(quotaText({ minutes: 15, usedSeconds: 0, paused: false, resumes: at(6, 13) }, now), "Transcribed today: 0 of 15 minutes");
  assert.equal(quotaText({ minutes: 15, usedSeconds: 20, paused: false, resumes: at(6, 13) }, now), "Transcribed today: under 1 of 15 minutes");
  assert.equal(quotaText({ minutes: 15, usedSeconds: 200, paused: false, resumes: at(6, 13) }, now), "Transcribed today: 3 of 15 minutes");
  assert.equal(quotaText({ minutes: 1, usedSeconds: 61, paused: true, resumes: at(6, 13) }, now), "Transcripts paused until 1:00 pm: 1 of 1 minute used");
  assert.equal(quotaText({ minutes: 15, usedSeconds: 905, paused: true, resumes: at(7, 9, 5) }, now), "Transcripts paused until 9:05 am tomorrow: 15 of 15 minutes used");
});

test("a Steward changing the quota is worded in Recent changes", () => {
  const e = { at: "2026-12-05T01:00:00.000Z", admin: "stew@x.nz", action: "quota changed", ref: null, name: null, from: "15", minutes: 30 };
  assert.equal(changeText(e), "set the daily Transcripts quota from 15 to 30 minutes");
  assert.equal(changeText({ ...e, from: "30", minutes: 1 }), "set the daily Transcripts quota from 30 to 1 minute");
});

test("deleting the Account (#345) and cancelling it go to /portal/api/account/deletion, naming the Account", async () => {
  const got = { started: "2026-12-05T21:14:00.000Z", erases: "2027-01-04T21:14:00.000Z" };
  const f = fakeFetch({ body: got }, { body: { cancelled: true } });
  const api = portalApi(f, () => "acct");
  assert.deepEqual(await api.startDeletion("The Bees"), got);
  assert.deepEqual(await api.cancelDeletion(), { cancelled: true });
  assert.deepEqual(f.calls, [
    { url: "/portal/api/account/deletion", method: "POST", body: { confirm: "The Bees" }, account: "acct" },
    { url: "/portal/api/account/deletion", method: "DELETE", body: undefined, account: "acct" },
  ]);
});

test("deleting the Account is confirmed by typing its name, or its id while it has none", () => {
  const named = { account: "0123abcd", name: "The Bees", role: "owner" };
  const unnamed = { account: "0123abcd", name: null, role: "owner" };
  assert.equal(deletionTarget(named), "The Bees");
  assert.equal(deletionTarget(unnamed), "0123abcd");
  assert.equal(deletionConfirmLabel(named), "Type the Account's name, The Bees, to confirm");
  assert.equal(deletionConfirmLabel(unnamed), "Type the Account's id, 0123abcd, to confirm");
  assert.equal(deletionProblem(" The Bees ", named), null);
  assert.equal(deletionProblem("the bees", named), "That isn't it. Type The Bees exactly.");
  assert.equal(deletionProblem("", unnamed), "Type 0123abcd to confirm.");
  assert.match(deleteAccountWarning("The Bees"), /^Deleting The Bees closes it at once/);
  assert.match(deleteAccountWarning("The Bees"), /30 days/);
  assert.match(deleteAccountWarning("The Bees"), /Channels, Transcripts, Radios and people/);
});

test("an Account being deleted says when it goes, in local time, and who can cancel", () => {
  const deleting = { started: "2026-12-05T21:14:00.000Z", erases: "2027-01-04T21:14:00.000Z" };
  assert.equal(
    deletingText(deleting, "owner", "en-NZ", "Pacific/Auckland"),
    "This Account is being deleted. On Tuesday 5 January 2027 at 10:14 am, its Channels, Transcripts, Radios and people are erased for good. You can cancel that until then.",
  );
  for (const role of ["admin", "none"]) {
    assert.equal(
      deletingText(deleting, role, "en-NZ", "UTC"),
      "This Account is being deleted. On Monday 4 January 2027 at 9:14 pm, its Channels, Transcripts, Radios and people are erased for good. An Owner can cancel that until then.",
    );
  }
});

test("starting and cancelling a deletion are worded in Recent changes", () => {
  const e = (action) => ({ at: "2026-12-05T01:00:00.000Z", admin: "bea@x.nz", action, ref: null, name: null });
  assert.equal(changeText(e("deletion started")), "started deleting the Account");
  assert.equal(changeText(e("deletion cancelled")), "cancelled deleting the Account");
});

// Whether each person can sign in yet (#491): the service's sync of the Access group (#490).

const waitingFor = (...waiting) => ({ on: true, failed: false, waiting });

test("the sign-in status and an Owner's retry go to their routes, naming the chosen Account", async () => {
  const f = fakeFetch({ body: waitingFor("nan@x.nz") }, { body: { ...waitingFor("nan@x.nz"), failed: true } });
  const api = portalApi(f, () => "acct-1");
  assert.deepEqual(await api.signIn(), waitingFor("nan@x.nz"));
  assert.equal((await api.retrySignIn()).failed, true);
  assert.deepEqual(f.calls, [
    { url: "/portal/api/sign-in", method: "GET", body: undefined, account: "acct-1" },
    { url: "/portal/api/sign-in/retry", method: "POST", body: undefined, account: "acct-1" },
  ]);
});

test("each person: Can sign in once the group has them; Setting up sign-in… while it's pending or retrying", () => {
  assert.deepEqual(signInState("pat@x.nz", waitingFor("nan@x.nz")), { key: "ready", text: "Can sign in" });
  assert.deepEqual(signInState("Nan@X.nz", waitingFor("nan@x.nz")), { key: "waiting", text: "Setting up sign-in…" });
  assert.deepEqual(signInState("nan@x.nz", { on: true, failed: true, waiting: ["nan@x.nz"] }), { key: "waiting", text: "Setting up sign-in…" }, "retrying");
  assert.equal(signInState("nan@x.nz", { on: false, failed: false, waiting: [] }), null, "the sync is off: nothing to say");
  assert.equal(signInState("nan@x.nz", null), null, "not known yet");
  assert.equal(signInState("service:a-script.access", waitingFor()), null, "a script signs in its own way");
});

test("after a failed sync with someone waiting, the Owner gets Try again; an Admin is told an Owner can", () => {
  const failed = { on: true, failed: true, waiting: ["nan@x.nz"] };
  assert.deepEqual(signInTrouble(failed, "owner"), { text: "Setting up sign-in hasn't worked yet. It tries again by itself, or you can try now.", retry: true });
  assert.deepEqual(signInTrouble(failed, "admin"), { text: "Setting up sign-in hasn't worked yet. It tries again by itself, or an Owner can try now.", retry: false });
  assert.equal(signInTrouble(waitingFor("nan@x.nz"), "owner"), null, "pending, not failed");
  assert.equal(signInTrouble({ on: true, failed: true, waiting: [] }, "owner"), null, "nobody here waits on it");
  assert.equal(signInTrouble({ on: false, failed: false, waiting: [] }, "owner"), null);
  assert.equal(signInTrouble(null, "owner"), null);
});

test("the People tab looks again while someone waits, and stops once everyone can sign in", () => {
  assert.equal(stillSettingUp(waitingFor("nan@x.nz")), true);
  assert.equal(stillSettingUp({ on: true, failed: true, waiting: ["nan@x.nz"] }), true);
  assert.equal(stillSettingUp(waitingFor()), false);
  assert.equal(stillSettingUp({ on: false, failed: false, waiting: [] }), false);
  assert.equal(stillSettingUp(null), false);
});

test("after adding someone, the Portal says where and how they sign in", () => {
  const portal = "https://popsradio.chrisbarlow.nz/portal/";
  assert.equal(addedText("nan@x.nz", portal, true),
    "Added nan@x.nz. They sign in at https://popsradio.chrisbarlow.nz/portal/ with a one-time PIN sent to that email, once the list says they can. We've emailed them to say so.");
  assert.equal(addedText("nan@x.nz", portal, false),
    "Added nan@x.nz. They sign in at https://popsradio.chrisbarlow.nz/portal/ with a one-time PIN sent to that email, once the list says they can. We couldn't email them, so tell them yourself.");
});
