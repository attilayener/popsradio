// Inviting an applicant (#333, spec #327 "Invites" and "Steward area"): from an approved
// Application, a Steward makes an Invite to start a new Account, emailed through the
// outbox with a link to copy; resends it (a new link: the old one dies) and revokes it;
// the link, opened, says what it is. Through the Worker's HTTP surface, with Access
// tokens signed here, the outbox's recording stand-in and a stand-in clock.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TOKEN } from "./accounts-world.mjs";
import { testRadio } from "./pair-radio.mjs";
import { beta, APPLICATION, STEWARD, SITE } from "./beta-world.mjs";

const DAY = 24 * 60 * 60 * 1000;
const SCRIPT = "service:steward-script.access";

/** A call: its HTTP status as `code`, and its JSON as `body`. */
async function call(b, path, { as = STEWARD, ...rest } = {}) {
  const r = await b.w.call(path.startsWith("/") && !path.startsWith("/portal") && !path.startsWith("/admin") ? `/portal/api/beta${path}` : path, { as, ...rest });
  return { code: r.status, body: (r.headers.get("content-type") ?? "").includes("json") ? await r.json() : await r.text() };
}

/** Applies as each of `people` ({name, email}), a minute apart; their ids, by name. */
async function applied(b, people) {
  for (const [i, p] of people.entries()) {
    b.w.clock.ahead += 60_000;
    assert.equal((await b.apply({ ...APPLICATION, email: `${p.name.toLowerCase()}@example.com`, ...p }, { ip: `198.51.100.${i}` })).status, 201);
  }
  const got = {};
  for (const a of (await b.steward("/applications")).list) got[a.name] = a.id;
  return got;
}

const approve = (b, id) => b.steward(`/applications/${id}`, { method: "PATCH", body: { status: "approved" } });
const invite = (b, id, opts = {}) => call(b, `/applications/${id}/invite`, { method: "POST", ...opts });
const resend = (b, id, opts = {}) => call(b, `/applications/${id}/invite/resend`, { method: "POST", ...opts });
const revoke = (b, id, opts = {}) => call(b, `/applications/${id}/invite`, { method: "DELETE", ...opts });
/** Opens an Invite's link as `as` (POST /portal/api/invites/open), as the Portal does. */
const open = (b, token, as) => call(b, "/portal/api/invites/open", { method: "POST", as, body: { token } });
const accept = (b, token, as) => call(b, "/portal/api/invites/accept", { method: "POST", as, body: { token } });
const tokenOf = (link) => new URL(link).searchParams.get("invite");

/** The Steward record's entries from the `from`th on, as [by, action, application]. */
const entries = (b, from = 0) => b.record().slice(from).map((e) => [e.by, e.action, e.application]);

/** What a refused request must leave as it was: and nothing sent. */
const state = (b) => ({
  applications: b.rows(),
  invites: b.w.directorySql().exec("SELECT * FROM invites ORDER BY rowid").toArray(),
  record: b.record(),
  sent: b.w.outbox.sent.length,
});

test("a Steward invites an approved applicant: one Invite to a new Account, as its Owner, for 7 days, emailed with its link", async () => {
  const b = beta();
  const { Pat } = await applied(b, [{ name: "Pat" }]);
  await approve(b, Pat);
  const was = b.record().length;
  const { code, body } = await invite(b, Pat);
  assert.equal(code, 201);
  assert.equal(body.email, "pat@example.com");
  assert.equal(body.role, "owner");
  assert.equal(body.by, STEWARD);
  assert.equal(body.state, "pending");
  assert.equal(body.emailed, true);
  assert.equal(new Date(body.expires) - new Date(body.made), 7 * DAY);
  assert.match(body.link, /^https:\/\/[^/]+\/portal\/\?invite=[\w-]{43}$/);
  assert.equal(body.account, undefined, "an Invite to a new Account names none");

  // One email, to the applicant, with the link, and nothing else.
  assert.equal(b.w.outbox.sent.length, 1);
  const [email] = b.w.outbox.sent;
  assert.equal(email.to, "pat@example.com");
  assert.ok(email.text.includes(body.link), "the email has the link");
  assert.match(email.subject, /invited/i);
  assert.match(email.text, /Pat/);

  // Its Application is invited now, and shows the Invite (never its link).
  const a = await b.steward(`/applications/${Pat}`);
  assert.equal(a.status, "invited");
  assert.deepEqual({ ...a.invite }, { id: body.id, email: "pat@example.com", role: "owner", by: STEWARD, made: body.made, expires: body.expires, state: "pending" });
  assert.ok(!JSON.stringify(a).includes(tokenOf(body.link)));
  assert.equal((await b.steward("/applications?status=invited")).list[0].id, Pat);

  // One entry, by the Steward; the directory keeps only the token's hash, in no Account.
  assert.deepEqual(entries(b, was), [[STEWARD, "invited", Pat]]);
  const [row] = b.w.directorySql().exec("SELECT * FROM invites").toArray();
  assert.equal(row.account, null);
  assert.equal(row.application, Pat);
  assert.ok(!JSON.stringify(row).includes(tokenOf(body.link)));
});

test("with the outbox down, inviting still makes the Invite, says it wasn't emailed, and gives the link to copy", async () => {
  const b = beta();
  const { Pat } = await applied(b, [{ name: "Pat" }]);
  await approve(b, Pat);
  b.w.outbox.up = false;
  const { code, body } = await invite(b, Pat);
  assert.equal(code, 201);
  assert.equal(body.emailed, false);
  assert.ok(tokenOf(body.link));
  assert.equal(b.w.outbox.sent.length, 0);
  assert.equal((await b.steward(`/applications/${Pat}`)).status, "invited");
});

test("an Application that isn't approved can't be invited, nor one invited already; each refusal sends and writes nothing", async () => {
  const b = beta();
  const ids = await applied(b, [{ name: "New" }, { name: "Declined" }, { name: "Invited" }, { name: "Withdrawn" }, { name: "Twin", email: "invited@example.com" }]);
  await b.steward(`/applications/${ids.Declined}`, { method: "PATCH", body: { status: "declined" } });
  await approve(b, ids.Invited);
  await invite(b, ids.Invited);
  await approve(b, ids.Twin);
  const before = state(b);
  for (const [id, code, why] of [
    [ids.New, 409, "new"],
    [ids.Declined, 409, "declined"],
    [ids.Invited, 409, "invited already"],
    [ids.Twin, 409, "the same email has a pending Invite"],
    ["0".repeat(32), 404, "no such Application"],
  ]) assert.equal((await invite(b, id)).code, code, why);
  assert.deepEqual(state(b), before);
});

test("resend: a new link that lasts 7 days from now, emailed again to the applicant; the old link dies", async () => {
  const b = beta();
  const { Pat } = await applied(b, [{ name: "Pat" }]);
  await approve(b, Pat);
  const first = (await invite(b, Pat)).body;
  b.w.clock.ahead += 2 * DAY;
  const was = b.record().length;
  const { code, body } = await resend(b, Pat, { as: SCRIPT });
  assert.equal(code, 200);
  assert.equal(body.id, first.id, "the same Invite");
  assert.equal(body.by, SCRIPT, "sent by the Steward who resent it");
  assert.notEqual(body.link, first.link, "with a new link");
  assert.equal(body.emailed, true);
  assert.ok(Math.abs(new Date(body.expires) - new Date(first.expires) - 2 * DAY) < 5000, "7 days from the resend");
  assert.equal(b.w.outbox.sent.length, 2);
  assert.equal(b.w.outbox.sent[1].to, "pat@example.com");
  assert.ok(b.w.outbox.sent[1].text.includes(body.link));
  assert.deepEqual(entries(b, was), [[SCRIPT, "resent", Pat]]);
  assert.equal((await b.steward(`/applications/${Pat}`)).status, "invited");

  // The old link is no Invite now; the new one opens.
  assert.equal((await open(b, tokenOf(first.link), "pat@example.com")).code, 404);
  assert.equal((await open(b, tokenOf(body.link), "pat@example.com")).code, 200);
});

test("an expired Invite can be resent, for a new 7 days; one revoked, or an Application never invited, can't", async () => {
  const b = beta();
  const { Pat, Sam, Ann } = await applied(b, [{ name: "Pat" }, { name: "Sam" }, { name: "Ann" }]);
  for (const id of [Pat, Sam, Ann]) await approve(b, id);
  const pat = (await invite(b, Pat)).body;
  await invite(b, Sam);
  await revoke(b, Sam);
  b.w.clock.ahead += 8 * DAY;
  assert.equal((await b.steward(`/applications/${Pat}`)).invite.state, "expired");
  const before = state(b);
  for (const [id, code, why] of [[Sam, 409, "revoked: approved again"], [Ann, 409, "never invited"], ["0".repeat(32), 404, "none"]]) {
    assert.equal((await resend(b, id)).code, code, why);
  }
  assert.deepEqual(state(b), before);
  const again = await resend(b, Pat);
  assert.equal(again.code, 200);
  assert.equal(again.body.state, "pending");
  assert.notEqual(again.body.link, pat.link);
});

test("an expired Invite isn't resent if the same email has another pending one since: that would make two", async () => {
  const b = beta();
  const { Pat, Twin } = await applied(b, [{ name: "Pat" }, { name: "Twin", email: "pat@example.com" }]);
  await approve(b, Pat);
  await approve(b, Twin);
  await invite(b, Pat);
  b.w.clock.ahead += 8 * DAY;
  assert.equal((await invite(b, Twin)).code, 201, "Pat's has expired, so the twin may be invited");
  const before = state(b);
  assert.equal((await resend(b, Pat)).code, 409);
  assert.deepEqual(state(b), before);
});

test("an Application erased after 90 days takes its Invites, and so the applicant's email, with it", async () => {
  const b = beta();
  const { Pat } = await applied(b, [{ name: "Pat" }]);
  await approve(b, Pat);
  await invite(b, Pat);
  await revoke(b, Pat);
  await b.steward(`/applications/${Pat}`, { method: "PATCH", body: { status: "declined" } });
  b.w.clock.ahead += 90 * DAY;
  assert.deepEqual((await b.steward("/applications")).list, []);
  assert.deepEqual(b.w.directorySql().exec("SELECT * FROM invites").toArray(), []);
});

test("revoke: the link stops working, the Application is approved again, and can be invited afresh or declined", async () => {
  const b = beta();
  const { Pat } = await applied(b, [{ name: "Pat" }]);
  await approve(b, Pat);
  const first = (await invite(b, Pat)).body;
  const was = b.record().length;
  const { code, body } = await revoke(b, Pat);
  assert.equal(code, 200);
  assert.equal(body.status, "approved");
  assert.equal(body.invite, null);
  assert.deepEqual(entries(b, was), [[STEWARD, "revoked", Pat]]);
  assert.equal(b.w.outbox.sent.length, 1, "revoking sends nothing");
  const opened = await open(b, tokenOf(first.link), "pat@example.com");
  assert.equal(opened.code, 410);
  assert.match(opened.body.error, /revoked/);

  const before = state(b);
  assert.equal((await revoke(b, Pat)).code, 409, "nothing to revoke now");
  assert.equal((await revoke(b, "0".repeat(32))).code, 404);
  assert.deepEqual(state(b), before);

  const second = await invite(b, Pat);
  assert.equal(second.code, 201);
  assert.notEqual(second.body.id, first.id);
  await revoke(b, Pat);
  assert.equal((await b.steward(`/applications/${Pat}`, { method: "PATCH", body: { status: "declined" } })).status, "declined");
});

test("an invited Application can't be declined until its Invite is revoked: the refusal writes nothing", async () => {
  const b = beta();
  const { Pat } = await applied(b, [{ name: "Pat" }]);
  await approve(b, Pat);
  const { body } = await invite(b, Pat);
  const before = state(b);
  const r = await b.steward(`/applications/${Pat}`, { method: "PATCH", body: { status: "declined" } });
  assert.equal(r.status, 409);
  assert.match(r.error, /[Rr]evoke/);
  assert.deepEqual(state(b), before);
  assert.equal((await open(b, tokenOf(body.link), "pat@example.com")).code, 200, "the link still works");
});

test("the applicant withdrawing an invited Application revokes its Invite, in the one withdrawn entry", async () => {
  const b = beta();
  const r = await b.apply({ ...APPLICATION, name: "Pat" });
  const { withdraw } = await r.json();
  const [{ id }] = (await b.steward("/applications")).list;
  await approve(b, id);
  const { body } = await invite(b, id);
  const was = b.record().length;
  assert.equal((await b.w.call("/beta/withdraw", { method: "POST", body: { token: withdraw }, headers: { Origin: SITE } })).status, 200);
  assert.deepEqual(entries(b, was), [["applicant", "withdrawn", id]]);
  assert.equal((await open(b, tokenOf(body.link), "pat@example.com")).code, 410);
  assert.equal((await resend(b, id)).code, 409);
});

test("opening the link: the invited Person sees it's an Invite to start a new Account; anyone else, and spent links, are told so", async () => {
  const b = beta();
  const { Pat } = await applied(b, [{ name: "Pat" }]);
  await approve(b, Pat);
  const { body } = await invite(b, Pat);
  const token = tokenOf(body.link);
  const before = state(b);

  const mine = await open(b, token, "Pat@Example.com");
  assert.equal(mine.code, 200);
  assert.deepEqual(mine.body, { newAccount: true, email: "pat@example.com", role: "owner", expires: body.expires, region: null });
  assert.equal((await open(b, token, "sam@example.com")).code, 403, "someone else learns only that it isn't theirs");
  assert.equal((await open(b, "not-a-token", "pat@example.com")).code, 404);
  assert.equal((await call(b, "/portal/api/invites/open", { method: "POST", as: "pat@example.com", body: {} })).code, 400);
  assert.equal((await call(b, "/portal/api/invites/open", { method: "POST", as: "", body: { token } })).code, 401, "signed in only");

  // Accepting it needs a name and a region (#336: test/start-account.test.mjs); without them it's refused, and nothing changes.
  const accepted = await accept(b, token, "pat@example.com");
  assert.equal(accepted.code, 400);
  assert.match(accepted.body.error, /name/);
  assert.equal((await accept(b, token, "sam@example.com")).code, 403);
  assert.deepEqual(state(b), before, "opening and the refused accepts change nothing");
  assert.deepEqual(await (await b.w.call("/portal/api/accounts", { as: "pat@example.com" })).json().then((a) => a.list), []);

  // With the stand-in clock past its 7 days, it says it has expired.
  b.w.clock.ahead += 7 * DAY;
  const expired = await open(b, token, "pat@example.com");
  assert.equal(expired.code, 410);
  assert.match(expired.body.error, /expired/);
});

test("opening an Invite into an Account (#338) says which: not a new Account, its role and when it runs out", async () => {
  const b = beta();
  const made = await (await b.w.call("/portal/api/invites", { method: "POST", as: "chris@example.com", body: { email: "nan@example.com", role: "none", channels: [] } })).json();
  const r = await open(b, tokenOf(made.link), "nan@example.com");
  assert.equal(r.code, 200);
  assert.deepEqual(r.body, { newAccount: false, email: "nan@example.com", role: "none", expires: made.expires });
});

test("only a Steward invites, resends or revokes: everyone else gets 404, as for a path in no route, and nothing is sent or written", async () => {
  const b = beta();
  const { Pat, Sam } = await applied(b, [{ name: "Pat" }, { name: "Sam" }]);
  await approve(b, Pat);
  await approve(b, Sam);
  await invite(b, Sam);
  const before = state(b);
  const radio = await testRadio();
  const routes = [
    ["POST", `/portal/api/beta/applications/${Pat}/invite`],
    ["POST", `/portal/api/beta/applications/${Sam}/invite/resend`],
    ["DELETE", `/portal/api/beta/applications/${Sam}/invite`],
  ];
  for (const [method, path] of routes) {
    for (const [who, opts] of [
      ["an Owner", { as: "chris@example.com" }],
      ["a Person in no Account", { as: "pat@example.com" }],
      ["the test token", { token: TOKEN }],
      ["nobody", {}],
    ]) {
      const r = await b.w.call(path, { method, ...opts });
      assert.equal(`${r.status} ${await r.text()}`, "404 Not found\n", `${who}: ${method} ${path}`);
    }
    const signed = new URL(await radio.signUrl(method, `https://pops-api.chrisbarlow.nz${path}`, ""));
    assert.equal((await b.w.call(signed.pathname + signed.search, { method })).status, 404, `a Radio: ${method} ${path}`);
  }
  assert.deepEqual(state(b), before);
});
