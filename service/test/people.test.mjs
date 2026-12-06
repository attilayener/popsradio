// Bringing people into an Account (#338, spec #327 "Bringing people in"): adding a Person
// by email with their Channels, and Invites. Through the Worker's HTTP surface, with
// Access tokens signed here, the real directory and registers on Node's SQLite, and the
// outbox's recording stand-in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, FIRST } from "./accounts-world.mjs";

const json = async (r) => ({ status: r.status, ...(r.status === 204 ? {} : await r.json()) });
const AS = { owner: "chris@example.com", admin: "ada@example.com", none: "pat@example.com" };

/** The first Account, with an Owner (Chris), an Admin (Ada), a plain Person (Pat), and two Channels. */
async function account() {
  const w = world();
  await w.seat("ada@example.com", FIRST, "admin");
  await w.seat("pat@example.com", FIRST, "none");
  const reg = w.register(FIRST);
  const kitchen = reg.create("kitchen", "setup");
  const garden = reg.create("garden", "setup");
  const entries = () => reg.changes(500);
  const api = (path, { as = AS.owner, ...rest } = {}) => w.call(`/portal/api${path}`, { as, ...rest }).then(json);
  return { w, reg, kitchen, garden, entries, api };
}

test("an Admin adds a plain Person by email with their Channels; next time they sign in, the Account is there", async () => {
  const { w, kitchen, entries, api } = await account();
  const was = entries().length;
  const added = await api("/people", { as: AS.admin, method: "POST", body: { who: "Nan@Example.com", role: "none", channels: [kitchen.ref] } });
  assert.deepEqual(added, { status: 201, who: "nan@example.com", role: "none", channels: [kitchen.ref], emailed: true });

  const people = await api("/people");
  assert.deepEqual(people.list.find((p) => p.who === "nan@example.com"), { who: "nan@example.com", role: "none", channels: [kitchen.ref] });
  const mine = await api("/accounts", { as: "nan@example.com" });
  assert.deepEqual(mine.list.map((a) => [a.account, a.role]), [[FIRST, "none"]]);

  const made = entries().slice(0, entries().length - was);
  assert.deepEqual(made.map((e) => [e.admin, e.action, e.name, e.role]), [["ada@example.com", "added", "nan@example.com", "none"]]);
  assert.deepEqual(w.outbox.sent.map((e) => [e.to, e.subject]), [["nan@example.com", "You've been added to Pop's Radio"]], "they are told");
});

test("adding someone already in the Account is refused, and writes nothing", async () => {
  const { entries, api } = await account();
  const was = entries().length;
  const r = await api("/people", { method: "POST", body: { who: "PAT@example.com", role: "admin", channels: [] } });
  assert.equal(r.status, 409);
  assert.match(r.error, /already in the Account/);
  assert.equal(entries().length, was);
});

test("an Admin adds plain Persons only; an Owner adds Admins and Owners too", async () => {
  const { w, entries, api } = await account();
  const was = entries().length;
  for (const role of ["admin", "owner"]) {
    const r = await api("/people", { as: AS.admin, method: "POST", body: { who: `a-${role}@example.com`, role, channels: [] } });
    assert.equal(r.status, 403, role);
  }
  assert.equal(entries().length, was);
  assert.deepEqual((await w.call("/portal/api/accounts", { as: "a-admin@example.com" }).then(json)).list, []);
  for (const role of ["admin", "owner"]) {
    const r = await api("/people", { method: "POST", body: { who: `o-${role}@example.com`, role, channels: [] } });
    assert.deepEqual(r, { status: 201, who: `o-${role}@example.com`, role, channels: [], emailed: true });
  }
  assert.equal(entries().length, was + 2);
  assert.equal((await api("/people", { as: "o-owner@example.com" })).status, 200, "the new Owner gets in");
});

test("a plain Person can't add anyone", async () => {
  const { entries, api } = await account();
  const was = entries().length;
  assert.equal((await api("/people", { as: AS.none, method: "POST", body: { who: "x@example.com", role: "none", channels: [] } })).status, 403);
  assert.equal(entries().length, was);
});

test("a bad Person to add is refused, and writes nothing: no email, a bad role, a Channel not in the Account, Channels for an Admin", async () => {
  const { kitchen, entries, api } = await account();
  const was = entries().length;
  for (const body of [
    { role: "none", channels: [] },
    { who: "not an email", role: "none", channels: [] },
    { who: "x@example.com", role: "boss", channels: [] },
    { who: "x@example.com", role: "none", channels: ["0123456789abcdef0123456789abcdef"] },
    { who: "x@example.com", role: "none", channels: [kitchen.ref, kitchen.ref] },
    { who: "x@example.com", role: "none", channels: "kitchen" },
    { who: "x@example.com", role: "admin", channels: [kitchen.ref] },
  ]) {
    const r = await api("/people", { method: "POST", body });
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.equal(entries().length, was);
});

test("a Person's Channels go when the Channel is deleted, and when they leave", async () => {
  const { reg, kitchen, garden, api } = await account();
  await api("/people", { method: "POST", body: { who: "nan@example.com", role: "none", channels: [kitchen.ref, garden.ref] } });
  reg.setArchived(garden.ref, true, "setup");
  assert.equal((await api(`/channels/${garden.ref}`, { method: "DELETE" })).status, 204);
  assert.deepEqual(reg.people().find((p) => p.who === "nan@example.com").channels, [kitchen.ref]);
  assert.equal((await api("/people/nan%40example.com", { as: "nan@example.com", method: "DELETE" })).status, 204);
  await api("/people", { method: "POST", body: { who: "nan@example.com", role: "none", channels: [] } });
  assert.deepEqual(reg.people().find((p) => p.who === "nan@example.com").channels, []);
});

// Invites (#338): one use, 7 days, carrying a role and Channels.

const DAY = 24 * 60 * 60 * 1000;
/** The token in an Invite's link. */
const tokenOf = (link) => new URL(link).searchParams.get("invite");
/** What the record of changes gained since `was` entries, oldest first, as [by, action, name, role]. */
const since = (entries, was) => entries().slice(0, entries().length - was).reverse().map((e) => [e.admin, e.action, e.name, e.role]);

test("an Admin's Invite for a plain Person is emailed to them with its link, lasts 7 days, and is listed as pending", async () => {
  const { w, kitchen, entries, api } = await account();
  const was = entries().length;
  const made = await api("/invites", { as: AS.admin, method: "POST", body: { email: "Nan@Example.com", role: "none", channels: [kitchen.ref] } });
  assert.equal(made.status, 201);
  assert.equal(made.email, "nan@example.com");
  assert.equal(made.role, "none");
  assert.deepEqual(made.channels, [kitchen.ref]);
  assert.equal(made.emailed, true);
  assert.match(made.id, /^[0-9a-f]{32}$/);
  assert.equal(Date.parse(made.expires) - Date.parse(made.made), 7 * DAY);
  const link = new URL(made.link);
  assert.equal(link.pathname, "/portal/");
  assert.match(tokenOf(made.link), /^[\w-]{40,}$/);

  assert.equal(w.outbox.sent.length, 1);
  const [email] = w.outbox.sent;
  assert.equal(email.to, "nan@example.com");
  assert.ok(email.text.includes(made.link), "the email carries the link");
  assert.match(email.subject, /invited/i);

  const pending = await api("/invites");
  assert.deepEqual(pending.list.map((i) => [i.id, i.email, i.role, i.channels, i.by]), [[made.id, "nan@example.com", "none", [kitchen.ref], "ada@example.com"]]);
  assert.ok(!JSON.stringify(pending).includes(tokenOf(made.link)), "the list never shows the link's token");
  assert.deepEqual(since(entries, was), [
    ["ada@example.com", "invite made", "nan@example.com", "none"],
    ["ada@example.com", "invite sent", "nan@example.com", "none"],
  ]);
});

test("when the email can't be sent, the Invite is still made, with its link to copy, and no `invite sent` entry", async () => {
  const { w, entries, api } = await account();
  w.outbox.up = false;
  const was = entries().length;
  const made = await api("/invites", { method: "POST", body: { email: "nan@example.com", role: "none", channels: [] } });
  assert.equal(made.status, 201);
  assert.equal(made.emailed, false);
  assert.ok(tokenOf(made.link));
  assert.deepEqual(since(entries, was), [["chris@example.com", "invite made", "nan@example.com", "none"]]);
});

test("an Admin inviting an Admin or an Owner is refused and sends nothing; an Owner's is allowed", async () => {
  const { w, entries, api } = await account();
  const was = entries().length;
  for (const role of ["admin", "owner"]) assert.equal((await api("/invites", { as: AS.admin, method: "POST", body: { email: `a-${role}@example.com`, role } })).status, 403, role);
  assert.equal((await api("/invites", { as: AS.none, method: "POST", body: { email: "p@example.com", role: "none" } })).status, 403);
  assert.equal(w.outbox.sent.length, 0);
  assert.equal(entries().length, was);
  for (const role of ["admin", "owner"]) assert.equal((await api("/invites", { method: "POST", body: { email: `o-${role}@example.com`, role } })).status, 201, role);
  assert.deepEqual(w.outbox.sent.map((e) => e.to), ["o-admin@example.com", "o-owner@example.com"]);
});

test("refused Invites send nothing and write nothing: someone in the Account, one already pending, a bad body", async () => {
  const { w, kitchen, entries, api } = await account();
  await api("/invites", { method: "POST", body: { email: "nan@example.com", role: "none" } });
  const [was, sent] = [entries().length, w.outbox.sent.length];
  for (const [body, status] of [
    [{ email: "pat@example.com", role: "none" }, 409],
    [{ email: "NAN@example.com", role: "none" }, 409],
    [{ email: "nope", role: "none" }, 400],
    [{ email: "x@example.com", role: "boss" }, 400],
    [{ email: "x@example.com", role: "admin", channels: [kitchen.ref] }, 400],
    [{ email: "x@example.com", role: "none", channels: ["0123456789abcdef0123456789abcdef"] }, 400],
  ]) {
    assert.equal((await api("/invites", { method: "POST", body })).status, status, JSON.stringify(body));
  }
  assert.equal(entries().length, was);
  assert.equal(w.outbox.sent.length, sent);
});

/** An Invite for `email`, made by the Owner, and its token. */
async function invite(api, email, role = "none", channels = []) {
  const made = await api("/invites", { method: "POST", body: { email, role, channels } });
  assert.equal(made.status, 201);
  return { ...made, token: tokenOf(made.link) };
}

test("accepting an Invite needs the invited Person signed in, and adds the Account with its role and Channels", async () => {
  const { w, kitchen, entries, api } = await account();
  const inv = await invite(api, "nan@example.com", "none", [kitchen.ref]);
  const was = entries().length;
  const wrong = await api("/invites/accept", { as: "pat@example.com", method: "POST", body: { token: inv.token } });
  assert.equal(wrong.status, 403);
  assert.match(wrong.error, /someone else/);
  const nobody = await w.call("/portal/api/invites/accept", { method: "POST", body: { token: inv.token } });
  assert.equal(nobody.status, 401);
  assert.equal(entries().length, was);

  const ok = await api("/invites/accept", { as: "Nan@example.com", method: "POST", body: { token: inv.token } });
  assert.deepEqual(ok, { status: 200, account: FIRST, role: "none", channels: [kitchen.ref] });
  assert.deepEqual((await api("/accounts", { as: "nan@example.com" })).list.map((a) => [a.account, a.role]), [[FIRST, "none"]]);
  assert.deepEqual(since(entries, was), [["nan@example.com", "invite used", "nan@example.com", "none"]]);
  assert.deepEqual((await api("/invites")).list, [], "no longer pending");
});

test("an Invite to another Account adds it to the Person's Accounts, and they keep the first", async () => {
  const { w, api } = await account();
  const B = "id(bea)";
  await w.seat("bea@example.com", B, "owner");
  const made = await w.call("/portal/api/invites", { as: "bea@example.com", method: "POST", body: { email: "pat@example.com", role: "admin" } }).then(json);
  assert.equal(made.status, 201);
  const ok = await api("/invites/accept", { as: AS.none, method: "POST", body: { token: tokenOf(made.link) } });
  assert.equal(ok.status, 200);
  assert.equal(ok.account, B);
  const mine = await api("/accounts", { as: AS.none });
  assert.deepEqual(mine.list.map((a) => [a.account, a.role]), [[FIRST, "none"], [B, "admin"]]);
});

test("an expired, used or revoked Invite says which, plainly, and writes nothing", async () => {
  const { w, entries, api } = await account();
  const used = await invite(api, "u@example.com");
  assert.equal((await api("/invites/accept", { as: "u@example.com", method: "POST", body: { token: used.token } })).status, 200);
  const revoked = await invite(api, "r@example.com");
  assert.equal((await api(`/invites/${revoked.id}`, { method: "DELETE" })).status, 204);
  const old = await invite(api, "e@example.com");
  w.clock.ahead = 7 * DAY + 1;
  const was = entries().length;

  const tries = [
    [used, "u@example.com", 410, /been used/],
    [revoked, "r@example.com", 410, /revoked/],
    [old, "e@example.com", 410, /expired/],
    [{ token: "not-a-real-token-at-all-0000000000000000000" }, "x@example.com", 404, /No such Invite/],
  ];
  for (const [inv, as, status, words] of tries) {
    const r = await api("/invites/accept", { as, method: "POST", body: { token: inv.token } });
    assert.equal(r.status, status, as);
    assert.match(r.error, words);
  }
  assert.equal(entries().length, was);
  assert.deepEqual((await api("/accounts", { as: "e@example.com" })).list, []);
});

test("an Invite expires after 7 days, not before; an expired one isn't pending", async () => {
  const { w, api } = await account();
  const inv = await invite(api, "nan@example.com");
  w.clock.ahead = 7 * DAY - 1000;
  assert.equal((await api("/invites")).list.length, 1);
  w.clock.ahead = 7 * DAY;
  assert.deepEqual((await api("/invites")).list, []);
  assert.equal((await api("/invites/accept", { as: "nan@example.com", method: "POST", body: { token: inv.token } })).status, 410);
});

test("revoking: one `invite revoked` entry; an Admin can't revoke an Owner's Invite for an Admin; a used one can't be", async () => {
  const { entries, api } = await account();
  const admins = await invite(api, "boss@example.com", "admin");
  const plain = await invite(api, "nan@example.com");
  const was = entries().length;
  assert.equal((await api(`/invites/${admins.id}`, { as: AS.admin, method: "DELETE" })).status, 403);
  assert.equal((await api(`/invites/${plain.id}`, { as: AS.none, method: "DELETE" })).status, 403);
  assert.equal(entries().length, was);
  assert.equal((await api(`/invites/${plain.id}`, { as: AS.admin, method: "DELETE" })).status, 204);
  assert.deepEqual(since(entries, was), [["ada@example.com", "invite revoked", "nan@example.com", "none"]]);
  const again = await api(`/invites/${plain.id}`, { method: "DELETE" });
  assert.equal(again.status, 409);
  assert.equal((await api("/invites/0123456789abcdef0123456789abcdef", { method: "DELETE" })).status, 404);
  assert.equal((await api("/invites/accept", { as: "boss@example.com", method: "POST", body: { token: admins.token } })).status, 200);
  assert.equal((await api(`/invites/${admins.id}`, { method: "DELETE" })).status, 409);
  assert.deepEqual((await api("/invites")).list, []);
});

test("adding someone by email revokes their pending Invite to the Account, with its entry", async () => {
  const { entries, api } = await account();
  const inv = await invite(api, "nan@example.com");
  const was = entries().length;
  await api("/people", { as: AS.admin, method: "POST", body: { who: "nan@example.com", role: "none", channels: [] } });
  assert.deepEqual(since(entries, was), [
    ["ada@example.com", "added", "nan@example.com", "none"],
    ["ada@example.com", "invite revoked", "nan@example.com", "none"],
  ]);
  assert.deepEqual((await api("/invites")).list, []);
  const r = await api("/invites/accept", { as: "nan@example.com", method: "POST", body: { token: inv.token } });
  assert.equal(r.status, 410);
});

test("someone else holding an Invite's link learns only that it isn't theirs, not what became of it", async () => {
  const { api } = await account();
  const inv = await invite(api, "nan@example.com");
  assert.equal((await api(`/invites/${inv.id}`, { method: "DELETE" })).status, 204);
  const r = await api("/invites/accept", { as: AS.none, method: "POST", body: { token: inv.token } });
  assert.equal(r.status, 403);
  assert.match(r.error, /someone else/);
});

test("an archived Channel can't be given; an Invite's Channel archived before it's used is left out", async () => {
  const { reg, kitchen, garden, entries, api } = await account();
  const inv = await invite(api, "nan@example.com", "none", [kitchen.ref, garden.ref]);
  reg.setArchived(garden.ref, true, "setup");
  const was = entries().length;
  assert.equal((await api("/people", { method: "POST", body: { who: "x@example.com", role: "none", channels: [garden.ref] } })).status, 400);
  assert.equal((await api("/invites", { method: "POST", body: { email: "x@example.com", role: "none", channels: [garden.ref] } })).status, 400);
  assert.equal(entries().length, was);
  const ok = await api("/invites/accept", { as: "nan@example.com", method: "POST", body: { token: inv.token } });
  assert.deepEqual(ok.channels, [kitchen.ref]);
});

test("an outbox that fails outright counts as not sent: the Invite is made, with its link", async () => {
  const { w, api } = await account();
  w.outbox.fetch = async () => {
    throw new Error("down");
  };
  const made = await api("/invites", { method: "POST", body: { email: "nan@example.com", role: "none" } });
  assert.equal(made.status, 201);
  assert.equal(made.emailed, false);
  assert.ok(tokenOf(made.link));
});

test("an Invite's Channels deleted before it's used are left out", async () => {
  const { reg, kitchen, garden, api } = await account();
  const inv = await invite(api, "nan@example.com", "none", [kitchen.ref, garden.ref]);
  reg.setArchived(garden.ref, true, "setup");
  await api(`/channels/${garden.ref}`, { method: "DELETE" });
  const ok = await api("/invites/accept", { as: "nan@example.com", method: "POST", body: { token: inv.token } });
  assert.deepEqual(ok.channels, [kitchen.ref]);
});
