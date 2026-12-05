// The Portal's Beta area logic (#331), without a browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { betaApi, BetaError, NOT_STEWARD, SIGNED_OUT, statusText, placeText, groupText, emptyText, recordText, shortId } from "./beta.js";
import { filtered, statusChoices, countryChoices, answerRows, decisions, decisionText, decidedText, noteProblem, idFromHash, STATUSES } from "./beta.js";

const A = { id: "0123456789abcdef0123456789abcdef", made: "2026-12-05T01:00:00.000Z", changed: "2026-12-05T01:00:00.000Z", status: "new", name: "Pat", email: "pat@example.com", country: "NZ", city: "Dunedin", group: "family", size: 6 };

/** A stand-in fetch: answers each call with `answer(url, init)`, and keeps the calls. */
function fake(answer) {
  const calls = [];
  const f = async (url, init) => {
    calls.push([url, init.method, init.body === undefined ? undefined : JSON.parse(init.body)]);
    const { status = 200, body = null, type = "application/json" } = answer(url, init);
    return new Response(status === 204 ? null : typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": type } });
  };
  return { f, calls };
}

test("the Beta list asks the service for the Applications and the Steward record", async () => {
  const { f, calls } = fake((url) => ({ body: { list: url.includes("record") ? [] : [A] } }));
  const api = betaApi(f);
  assert.deepEqual(await api.applications(), [A]);
  assert.deepEqual(await api.record(50), []);
  assert.deepEqual(calls.map((c) => c.slice(0, 2)), [["/portal/api/beta/applications", "GET"], ["/portal/api/beta/record?limit=50", "GET"]]);
});

test("someone who isn't a Steward is told the Beta area is for Stewards; a run-out sign-in says to reload", async () => {
  const notSteward = betaApi(fake(() => ({ status: 404, body: "Not found\n", type: "text/plain" })).f);
  await assert.rejects(notSteward.applications(), (e) => e instanceof BetaError && e.message === NOT_STEWARD);
  const signedOut = betaApi(fake(() => ({ status: 401, body: {} })).f);
  await assert.rejects(signedOut.applications(), { message: SIGNED_OUT });
  const accessPage = betaApi(fake(() => ({ status: 200, body: "<html>", type: "text/html" })).f);
  await assert.rejects(accessPage.applications(), { message: SIGNED_OUT });
  const down = betaApi(async () => { throw new TypeError("failed"); });
  await assert.rejects(down.applications(), { status: 0 });
});

test("an Application in the list: its status, its group and where it is", () => {
  assert.equal(statusText("new"), "New");
  assert.equal(statusText("withdrawn"), "Withdrawn");
  assert.equal(groupText(A), "A family of 6");
  assert.equal(groupText({ ...A, group: "friends", size: 3 }), "Friends of 3");
  assert.equal(placeText(A), "Dunedin, New Zealand");
  assert.equal(emptyText([]), "No Applications yet.");
  assert.equal(emptyText([A]), "");
});

test("the Steward record says who did what to which Application", () => {
  const e = { at: A.made, by: "applicant", action: "applied", application: A.id };
  assert.equal(recordText(e), `The applicant applied: Application ${shortId(A.id)}`);
  assert.equal(recordText(e, new Map([[A.id, "Pat's Application"]])), "The applicant applied: Pat's Application");
  assert.equal(shortId(A.id), "01234567");
});

// Reviewing (#332).

const LIST = [
  { ...A, id: "1".repeat(32), name: "Ana", country: "NZ", status: "new" },
  { ...A, id: "2".repeat(32), name: "Ben", country: "AU", status: "approved" },
  { ...A, id: "3".repeat(32), name: "Cat", country: "NZ", status: "declined" },
  { ...A, id: "4".repeat(32), name: "Dan", country: "NZ", status: "new" },
];

test("the filters: by status and country, keeping the list's order, with counts", () => {
  const names = (f) => filtered(LIST, f).map((a) => a.name);
  assert.deepEqual(names({}), ["Ana", "Ben", "Cat", "Dan"]);
  assert.deepEqual(names({ status: "new" }), ["Ana", "Dan"]);
  assert.deepEqual(names({ country: "NZ" }), ["Ana", "Cat", "Dan"]);
  assert.deepEqual(names({ status: "new", country: "AU" }), []);
  assert.deepEqual(STATUSES, ["new", "approved", "declined", "invited", "joined", "withdrawn"]);
  assert.deepEqual(statusChoices(LIST).map((c) => c.text), ["Any status (4)", "New (2)", "Approved (1)", "Declined (1)", "Invited (0)", "Joined (0)", "Withdrawn (0)"]);
  assert.deepEqual(countryChoices(LIST, "en-NZ"), [{ value: "", text: "Any country" }, { value: "AU", text: "Australia (1)" }, { value: "NZ", text: "New Zealand (3)" }]);
  assert.equal(emptyText(LIST, []), "None fit these filters.");
  assert.equal(emptyText([], []), "No Applications yet.");
});

test("an Application in full: every answer, in the form's order, in words", () => {
  const full = { ...A, heard: "A friend", ages: "8 to 90", languages: "English", radios: ["browser", "r1"], wifi: "unsure", hopes: "Nan", feedback: true, call: false };
  assert.deepEqual(answerRows(full, "en-NZ"), [
    ["Name", "Pat"],
    ["Email", "pat@example.com"],
    ["Where", "Dunedin, New Zealand"],
    ["Heard of us", "A friend"],
    ["Group", "A family of 6"],
    ["Ages", "8 to 90"],
    ["Languages", "English"],
    ["Radios", "A web browser, on a computer, tablet or phone; A Rabbit R1"],
    ["Wi-Fi at the older person's home", "Not sure"],
    ["Hopes it solves", "Nan"],
    ["Will give feedback", "Yes"],
    ["Will join a short call", "No"],
  ]);
});

test("approving and declining: what each status may become, and what the Steward is told", () => {
  assert.deepEqual(decisions("new"), ["approved", "declined"]);
  assert.deepEqual(decisions("approved"), ["declined"]);
  assert.deepEqual(decisions("declined"), ["approved"]);
  for (const s of ["invited", "joined", "withdrawn"]) assert.deepEqual(decisions(s), [], s);
  assert.equal(decisionText("approved"), "Approve");
  assert.equal(decisionText("declined"), "Decline");
  assert.equal(decidedText({ name: "Pat", status: "approved" }), "Approved Pat's Application.");
  assert.match(decidedText({ name: "Pat", status: "declined" }), /erased in 90 days/);
});

test("notes: a note needs words, up to 2000", () => {
  assert.equal(noteProblem("  "), "Write a note first.");
  assert.match(noteProblem("x".repeat(2001)), /too long/);
  assert.equal(noteProblem(" Good fit "), null);
});

test("the review calls: one in full, a note, a decision", async () => {
  const { f, calls } = fake(() => ({ status: 200, body: { ...A, notes: [] } }));
  const api = betaApi(f);
  await api.application(A.id);
  await api.note(A.id, "Good fit");
  await api.decide(A.id, "approved");
  assert.deepEqual(calls, [
    [`/portal/api/beta/applications/${A.id}`, "GET", undefined],
    [`/portal/api/beta/applications/${A.id}/notes`, "POST", { text: "Good fit" }],
    [`/portal/api/beta/applications/${A.id}`, "PATCH", { status: "approved" }],
  ]);
  const refused = betaApi(fake(() => ({ status: 409, body: { error: "It's approved already" } })).f);
  await assert.rejects(refused.decide(A.id, "approved"), { message: "It's approved already", status: 409 });
});

test("an Application opens from the hash, #<its id>", () => {
  assert.equal(idFromHash(`#${A.id}`), A.id);
  assert.equal(idFromHash(""), null);
  assert.equal(idFromHash("#people"), null);
});

test("the Steward record words each action", () => {
  const e = (by, action) => recordText({ at: A.made, by, action, application: A.id }, new Map([[A.id, "Pat's Application"]]));
  assert.equal(e("steve@example.com", "noted"), "steve@example.com added a note: Pat's Application");
  assert.equal(e("steve@example.com", "approved"), "steve@example.com approved: Pat's Application");
  assert.equal(e("applicant", "withdrawn"), "The applicant withdrew: Pat's Application");
  assert.equal(e("service", "erased"), "The service erased: Pat's Application");
});
