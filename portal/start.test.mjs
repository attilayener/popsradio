// Starting an Account from an Invite (#336): the default region, naming the Account, and
// what the page says. No service needed.
//   node --test portal/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { portalApi, changeText } from "./portal.js";
import { answerRows, recordText } from "./beta.js";
import { REGIONS, regionFromTimeZone, defaultRegion, regionChoices, regionText, regionNote, accountNameProblem, startedText, ACCOUNT_NAME_MAX } from "./start.js";

test("the regions are the service's: Cloudflare's nine location hints", async () => {
  const src = await readFile(new URL("../service/src/region.ts", import.meta.url), "utf8");
  const theirs = JSON.parse(/REGIONS = (\[[^\]]+\])/.exec(src)[1]);
  assert.deepEqual(REGIONS.map((r) => r.value).sort(), [...theirs].sort());
  const admin = await readFile(new URL("../service/src/admin.ts", import.meta.url), "utf8");
  assert.equal(Number(/ACCOUNT_NAME_MAX = (\d+)/.exec(admin)[1]), ACCOUNT_NAME_MAX);
});

test("the default region is the service's suggestion, when it has one", () => {
  assert.equal(defaultRegion("weur", "Pacific/Auckland"), "weur");
  assert.equal(defaultRegion("oc", "America/New_York"), "oc");
});

test("with no suggestion, the browser's time zone picks the default, and Eastern North America if it can't", () => {
  assert.equal(defaultRegion(null, "Pacific/Auckland"), "oc");
  assert.equal(defaultRegion(undefined, "Australia/Sydney"), "oc");
  assert.equal(defaultRegion("nowhere", "Europe/London"), "weur");
  assert.equal(defaultRegion(null, "UTC"), "enam");
  assert.equal(defaultRegion(null, ""), "enam");
});

test("each time zone's region", () => {
  const cases = {
    "Pacific/Auckland": "oc", "Pacific/Chatham": "oc", "Australia/Perth": "oc", "Pacific/Honolulu": "wnam",
    "America/Los_Angeles": "wnam", "America/Vancouver": "wnam", "America/Denver": "wnam", "America/Chicago": "enam", "America/New_York": "enam", "America/Toronto": "enam",
    "America/Sao_Paulo": "sam", "America/Argentina/Buenos_Aires": "sam", "America/Bogota": "sam",
    "Europe/London": "weur", "Europe/Paris": "weur", "Atlantic/Reykjavik": "weur", "Europe/Warsaw": "eeur", "Europe/Kyiv": "eeur", "Europe/Istanbul": "eeur",
    "Asia/Dubai": "me", "Asia/Jerusalem": "me", "Asia/Tbilisi": "eeur", "Asia/Tokyo": "apac", "Asia/Kolkata": "apac", "Indian/Maldives": "apac",
    "Africa/Johannesburg": "afr", "Africa/Lagos": "afr", "UTC": null, "Etc/GMT+5": null,
  };
  for (const [tz, want] of Object.entries(cases)) assert.equal(regionFromTimeZone(tz), want, tz);
});

test("the region's choices: every region by name, the default chosen", () => {
  const c = regionChoices("oc");
  assert.equal(c.length, 9);
  assert.deepEqual(c.filter((r) => r.selected).map((r) => r.value), ["oc"]);
  assert.equal(regionText("eeur"), "Eastern Europe");
  assert.equal(regionText("wnam"), "Western North America");
});

test("where Cloudflare serves a region from somewhere else, the Portal says so", () => {
  assert.match(regionNote("sam"), /relayed from Eastern North America/);
  assert.match(regionNote("afr"), /Africa yet/);
  assert.match(regionNote("me"), /Middle East yet/);
  for (const r of ["oc", "apac", "weur", "eeur", "enam", "wnam"]) assert.equal(regionNote(r), null, r);
});

test("naming the Account: 1 to 60 characters, trimmed, and no control characters", () => {
  assert.equal(accountNameProblem("The Barlows"), null);
  assert.equal(accountNameProblem("  Ngā Tūpuna  "), null);
  assert.equal(accountNameProblem(""), "Give your Account a name.");
  assert.equal(accountNameProblem("   "), "Give your Account a name.");
  assert.equal(accountNameProblem("x".repeat(60)), null);
  assert.equal(accountNameProblem("x".repeat(61)), "That's too long: up to 60 characters.");
  assert.equal(accountNameProblem("tab\there"), "Use letters, numbers, spaces and punctuation only.");
});

test("once it's made, the new Owner is told where it is and what's next", () => {
  assert.equal(startedText("The Barlows", "oc"), "The Barlows is ready, in Oceania, and you're its Owner. Next, add a Channel.");
});

test("accepting an Invite to start an Account sends its name and region, naming no Account; one into an Account sends the token only", async () => {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url, method: init.method, body: JSON.parse(init.body), account: init.headers?.["Pops-Account"] });
    return { status: 201, ok: true, headers: { get: () => "application/json" }, json: async () => ({ account: "new", role: "owner" }) };
  };
  const api = portalApi(f, () => "acct-1");
  await api.accept("the-token", { name: "The Barlows", region: "oc" });
  await api.accept("other-token");
  assert.deepEqual(calls, [
    { url: "/portal/api/invites/accept", method: "POST", body: { token: "the-token", name: "The Barlows", region: "oc" }, account: undefined },
    { url: "/portal/api/invites/accept", method: "POST", body: { token: "other-token" }, account: undefined },
  ]);
});

test("the new Account's first entry in Recent changes: started, with its name and region", () => {
  const e = { at: "2026-12-05T01:02:03.000Z", admin: "pat@x.nz", action: "created Account", ref: null, name: "The Barlows", region: "oc" };
  assert.equal(changeText(e), "started the Account The Barlows in Oceania");
});

test("the Beta area: a joined Application shows only what's kept, and the Steward record says they started their Account", () => {
  const joined = { id: "a".repeat(32), status: "joined", name: "Pat", email: "pat@example.com", country: "NZ", city: "Dunedin", group: "family", size: 6 };
  assert.deepEqual(answerRows(joined, "en-NZ"), [
    ["Name", "Pat"],
    ["Email", "pat@example.com"],
    ["Where", "Dunedin, New Zealand"],
    ["Group", "A family of 6"],
  ]);
  const e = { at: "2026-12-05T01:02:03.000Z", by: "applicant", action: "joined", application: joined.id, account: "c".repeat(64) };
  assert.equal(recordText(e, new Map([[joined.id, "Pat's Application"]])), "The applicant started their Account: Pat's Application");
});
