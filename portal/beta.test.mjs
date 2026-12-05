// The Portal's Beta area logic (#331), without a browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { betaApi, BetaError, NOT_STEWARD, SIGNED_OUT, statusText, placeText, groupText, emptyText, recordText, shortId } from "./beta.js";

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
