// Reviewing Applications (#332, spec #327 "Steward area"): a Steward reads one in full,
// filters the list, adds private notes, approves and declines; the applicant withdraws by
// their link; declined and withdrawn ones are erased after 90 days. Through the Worker's
// HTTP surface, with Access tokens signed here and a stand-in clock.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TOKEN } from "./accounts-world.mjs";
import { testRadio } from "./pair-radio.mjs";
import { beta, json, APPLICATION, STEWARD, SITE } from "./beta-world.mjs";

const DAY = 24 * 60 * 60 * 1000;
/** The other Steward: a script's Access service token on the Steward list. */
const SCRIPT = "service:steward-script.access";

/** A Steward's call: its HTTP status as `code`, and its JSON as `body` (an Application has a `status` of its own). */
async function call(b, path, { as = STEWARD, ...rest } = {}) {
  const r = await b.w.call(`/portal/api/beta${path}`, { as, ...rest });
  return { code: r.status, body: (r.headers.get("content-type") ?? "").includes("json") ? await r.json() : null };
}

/** Applies as each of `people` ({name, country}), a minute apart; their ids and withdraw tokens, by name. */
async function applied(b, people) {
  const got = {};
  for (const [i, p] of people.entries()) {
    b.w.clock.ahead += 60_000;
    const r = await b.apply({ ...APPLICATION, ...p }, { ip: `198.51.100.${i}` });
    assert.equal(r.status, 201);
    got[p.name] = { withdraw: (await r.json()).withdraw };
  }
  for (const a of (await b.steward("/applications")).list) got[a.name].id = a.id;
  return got;
}

/** The Steward record's entries from the `from`th on, as [by, action, application]. */
const entries = (b, from = 0) => b.record().slice(from).map((e) => [e.by, e.action, e.application]);

/** What a refused request must leave as it was. */
const state = (b) => ({
  applications: b.rows(),
  notes: b.w.directorySql().exec("SELECT * FROM beta_notes").toArray(),
  record: b.record(),
});

test("a Steward reads an Application in full, with its notes", async () => {
  const b = beta();
  const { Pat } = await applied(b, [{ name: "Pat" }]);
  const { code, body } = await call(b, `/applications/${Pat.id}`);
  assert.equal(code, 200);
  const { consent, turnstile, ...answers } = APPLICATION;
  assert.deepEqual({ ...body, made: 0, changed: 0 }, { id: Pat.id, made: 0, changed: 0, ...answers, name: "Pat", email: "pat@example.com", status: "new", notes: [], invite: null });
  assert.equal((await call(b, `/applications/${"0".repeat(32)}`)).code, 404);
});

test("a Steward filters the list by status and by country, newest first", async () => {
  const b = beta();
  const ids = await applied(b, [{ name: "Ana", country: "NZ" }, { name: "Ben", country: "AU" }, { name: "Cat", country: "NZ" }, { name: "Dan", country: "NZ" }]);
  await b.steward(`/applications/${ids.Ana.id}`, { method: "PATCH", body: { status: "approved" } });
  await b.steward(`/applications/${ids.Cat.id}`, { method: "PATCH", body: { status: "declined" } });
  const names = async (q) => (await b.steward(`/applications${q}`)).list.map((a) => a.name);
  assert.deepEqual(await names(""), ["Dan", "Cat", "Ben", "Ana"]);
  assert.deepEqual(await names("?status=new"), ["Dan", "Ben"]);
  assert.deepEqual(await names("?country=NZ"), ["Dan", "Cat", "Ana"]);
  assert.deepEqual(await names("?status=new&country=NZ"), ["Dan"]);
  assert.deepEqual(await names("?status=withdrawn"), []);
  assert.equal((await b.steward("/applications?status=maybe")).status, 400);
  assert.equal((await b.steward("/applications?country=nz")).status, 400);
});

test("a Steward adds private notes; each writes one noted entry, by them, without the words", async () => {
  const b = beta();
  const { Pat } = await applied(b, [{ name: "Pat" }]);
  const was = b.record().length;
  const n1 = await b.steward(`/applications/${Pat.id}/notes`, { method: "POST", body: { text: "  Lovely family, Wi-Fi at Nan's.  " } });
  assert.equal(n1.status, 201);
  assert.equal(n1.by, STEWARD);
  assert.equal(n1.text, "Lovely family, Wi-Fi at Nan's.");
  await b.steward(`/applications/${Pat.id}/notes`, { method: "POST", as: SCRIPT, body: { text: "Agreed" } });
  const { body } = await call(b, `/applications/${Pat.id}`);
  assert.deepEqual(body.notes.map((n) => [n.by, n.text]), [[STEWARD, "Lovely family, Wi-Fi at Nan's."], [SCRIPT, "Agreed"]]);
  assert.deepEqual(entries(b, was), [[STEWARD, "noted", Pat.id], [SCRIPT, "noted", Pat.id]]);
  assert.ok(!JSON.stringify(b.record()).includes("Lovely"), "the record holds no note's words");
  // The list shows no notes.
  assert.ok(!JSON.stringify(await b.steward("/applications")).includes("Lovely"));
});

test("a refused note writes nothing: empty, too long, or for no such Application", async () => {
  const b = beta();
  const { Pat } = await applied(b, [{ name: "Pat" }]);
  const before = state(b);
  for (const [path, body, status] of [
    [`/applications/${Pat.id}/notes`, { text: "   " }, 400],
    [`/applications/${Pat.id}/notes`, { text: "x".repeat(2001) }, 400],
    [`/applications/${Pat.id}/notes`, {}, 400],
    [`/applications/${"0".repeat(32)}/notes`, { text: "hi" }, 404],
  ]) assert.equal((await b.steward(path, { method: "POST", body })).status, status, JSON.stringify(body));
  assert.deepEqual(state(b), before);
});

test("a Steward approves and declines, each with one entry; a change that can't be made writes nothing", async () => {
  const b = beta();
  const { Pat } = await applied(b, [{ name: "Pat" }]);
  const was = b.record().length;
  const ok = await call(b, `/applications/${Pat.id}`, { method: "PATCH", body: { status: "approved" } });
  assert.deepEqual([ok.code, ok.body.id, ok.body.status], [200, Pat.id, "approved"]);
  assert.equal(ok.body.changed > ok.body.made, true, "changed is when it was approved");
  const declined = await call(b, `/applications/${Pat.id}`, { method: "PATCH", body: { status: "declined" }, as: SCRIPT });
  assert.deepEqual([declined.code, declined.body.status], [200, "declined"]);
  assert.deepEqual(entries(b, was), [[STEWARD, "approved", Pat.id], [SCRIPT, "declined", Pat.id]]);
  assert.equal((await b.steward(`/applications?status=declined`)).list[0].id, Pat.id);

  const before = state(b);
  for (const [path, body, status] of [
    [`/applications/${Pat.id}`, { status: "declined" }, 409], // already
    [`/applications/${Pat.id}`, { status: "joined" }, 400],
    [`/applications/${Pat.id}`, {}, 400],
    [`/applications/${"0".repeat(32)}`, { status: "approved" }, 404],
  ]) assert.equal((await b.steward(path, { method: "PATCH", body })).status, status, JSON.stringify(body));
  assert.deepEqual(state(b), before);
});

test("the applicant withdraws by their link: withdrawn, with one entry by the applicant; a wrong or reused link changes nothing", async () => {
  const b = beta();
  const { Pat, Sam } = await applied(b, [{ name: "Pat" }, { name: "Sam" }]);
  const withdraw = (token) => b.w.call("/beta/withdraw", { method: "POST", body: { token }, headers: { Origin: SITE } });
  const was = b.record().length;

  for (const [token, status] of [["not-the-token", 404], [Pat.withdraw.slice(0, -1) + (Pat.withdraw.endsWith("A") ? "B" : "A"), 404], ["", 400]]) {
    const before = state(b);
    const r = await withdraw(token);
    assert.equal(r.status, status, token);
    assert.equal(r.headers.get("Access-Control-Allow-Origin"), SITE);
    assert.deepEqual(state(b), before, `a wrong link changes nothing: ${token}`);
  }

  const r = await withdraw(Pat.withdraw);
  assert.deepEqual(await json(r), { status: "withdrawn" });
  assert.equal((await call(b, `/applications/${Pat.id}`)).body.status, "withdrawn");
  const pat = (await b.steward("/applications")).list.find((a) => a.id === Pat.id);
  assert.equal(pat.status, "withdrawn");
  assert.equal((await b.steward("/applications")).list.find((a) => a.id === Sam.id).status, "new", "another's is as it was");
  assert.deepEqual(entries(b, was), [["applicant", "withdrawn", Pat.id]]);

  const before = state(b);
  const again = await withdraw(Pat.withdraw);
  assert.equal(again.status, 410);
  assert.deepEqual(state(b), before, "a reused link changes nothing");
  // A withdrawn one can't be approved or declined.
  assert.equal((await b.steward(`/applications/${Pat.id}`, { method: "PATCH", body: { status: "approved" } })).status, 409);
  assert.deepEqual(state(b), before);
  // The preflight from the site.
  const pre = await b.w.call("/beta/withdraw", { method: "OPTIONS", headers: { Origin: SITE } });
  assert.equal(pre.status, 204);
});

test("with a stand-in clock: declined and withdrawn Applications 90 days old are erased with their notes, the rest kept", async () => {
  const b = beta();
  const ids = await applied(b, [{ name: "Old declined" }, { name: "Old withdrawn" }, { name: "New" }, { name: "Approved" }, { name: "Young declined" }]);
  const day0 = b.w.clock.ahead;
  await b.steward(`/applications/${ids["Old declined"].id}/notes`, { method: "POST", body: { text: "Not yet" } });
  await b.steward(`/applications/${ids["Old declined"].id}`, { method: "PATCH", body: { status: "declined" } });
  await b.w.call("/beta/withdraw", { method: "POST", body: { token: ids["Old withdrawn"].withdraw } });
  await b.steward(`/applications/${ids.Approved.id}`, { method: "PATCH", body: { status: "approved" } });
  b.w.clock.ahead = day0 + 30 * DAY;
  await b.steward(`/applications/${ids["Young declined"].id}`, { method: "PATCH", body: { status: "declined" } });

  const names = async () => (await b.steward("/applications")).list.map((a) => a.name).sort();
  b.w.clock.ahead = day0 + 90 * DAY - 60_000;
  assert.deepEqual(await names(), ["Approved", "New", "Old declined", "Old withdrawn", "Young declined"], "a minute before 90 days, all are kept");

  const was = b.record().length;
  b.w.clock.ahead = day0 + 90 * DAY;
  assert.deepEqual(await names(), ["Approved", "New", "Young declined"]);
  assert.deepEqual(entries(b, was).sort(), [["service", "erased", ids["Old declined"].id], ["service", "erased", ids["Old withdrawn"].id]].sort());
  assert.equal(b.w.directorySql().exec("SELECT * FROM beta_notes").toArray().length, 0, "its notes go with it");
  const kept = JSON.stringify([b.rows(), b.record()]);
  for (const gone of ["Old declined", "Old withdrawn"]) assert.ok(!kept.includes(gone), `nothing of ${gone}'s is kept`);
  // Erased, its id and its link reach nothing.
  assert.equal((await b.steward(`/applications/${ids["Old declined"].id}`)).status, 404);
  assert.equal((await b.w.call("/beta/withdraw", { method: "POST", body: { token: ids["Old withdrawn"].withdraw } })).status, 404);

  b.w.clock.ahead = day0 + 120 * DAY;
  assert.deepEqual(await names(), ["Approved", "New"], "a declined one goes 90 days after it was declined, not after it applied");
});

test("withdrawing a declined Application doesn't put off its erasure: it goes 90 days after it was declined", async () => {
  const b = beta();
  const { Pat } = await applied(b, [{ name: "Pat" }]);
  const day0 = b.w.clock.ahead;
  await b.steward(`/applications/${Pat.id}`, { method: "PATCH", body: { status: "declined" } });
  b.w.clock.ahead = day0 + 60 * DAY;
  assert.equal((await b.w.call("/beta/withdraw", { method: "POST", body: { token: Pat.withdraw } })).status, 200);
  assert.equal((await call(b, `/applications/${Pat.id}`)).body.status, "withdrawn");
  b.w.clock.ahead = day0 + 90 * DAY;
  assert.deepEqual((await b.steward("/applications")).list, []);
});

test("the directory's alarm is set for the next erasure, and erases when it rings, with nobody asking", async () => {
  const b = beta();
  const { Pat, Sam } = await applied(b, [{ name: "Pat" }, { name: "Sam" }]);
  assert.equal(b.w.alarms.directory, null, "nothing to erase, no alarm");
  const t0 = Date.now() + b.w.clock.ahead;
  await b.steward(`/applications/${Pat.id}`, { method: "PATCH", body: { status: "declined" } });
  assert.ok(Math.abs(b.w.alarms.directory - (t0 + 90 * DAY)) < 5000, "the alarm is for 90 days after the decline");
  b.w.clock.ahead += 10 * DAY;
  await b.w.call("/beta/withdraw", { method: "POST", body: { token: Sam.withdraw } });
  assert.ok(Math.abs(b.w.alarms.directory - (t0 + 90 * DAY)) < 5000, "still the earliest");

  b.w.clock.ahead += 80 * DAY; // Pat's 90 days are up; Sam's aren't
  await b.w.env.DIRECTORY.get().alarm();
  assert.deepEqual(b.rows().map((r) => r.id), [Sam.id]);
  assert.ok(Math.abs(b.w.alarms.directory - (t0 + 100 * DAY)) < 5000, "then Sam's");
  assert.deepEqual(entries(b).at(-1), ["service", "erased", Pat.id]);
});

test("a non-Steward Person, a Radio and nobody get 404 for each review route, and nothing changes", async () => {
  const b = beta();
  const { Pat } = await applied(b, [{ name: "Pat" }]);
  const before = state(b);
  const radio = await testRadio();
  const routes = [
    ["GET", `/portal/api/beta/applications?status=new`],
    ["GET", `/portal/api/beta/applications/${Pat.id}`],
    ["PATCH", `/portal/api/beta/applications/${Pat.id}`, { status: "approved" }],
    ["POST", `/portal/api/beta/applications/${Pat.id}/notes`, { text: "hi" }],
  ];
  for (const [method, path, body] of routes) {
    const raw = body === undefined ? "" : JSON.stringify(body);
    const signed = new URL(await radio.signUrl(method, `https://pops-api.chrisbarlow.nz${path}`, raw));
    for (const [who, opts] of [
      ["an Owner", { as: "chris@example.com" }],
      ["a Person in no Account", { as: "pat@example.com" }],
      ["the test token", { token: TOKEN }],
      ["nobody", {}],
    ]) {
      const r = await b.w.call(path, { method, body, ...opts });
      assert.equal(`${r.status} ${await r.text()}`, "404 Not found\n", `${who}: ${method} ${path}`);
    }
    const r = await b.w.call(signed.pathname + signed.search, { method, ...(body && { rawBody: raw, headers: { "Content-Type": "application/json" } }) });
    assert.equal(r.status, 404, `a Radio: ${method} ${path}`);
  }
  assert.deepEqual(state(b), before);
});
