// The Account's region in the Portal (#344): the one list of regions start.js shares, what
// the line under the Account says, the "served from" notes, and changing it. No service needed.
//   node --test portal/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { portalApi, changeText } from "./portal.js";
import * as start from "./start.js";
import { REGIONS, regionText, regionNote, regionChoices, regionLine, regionChangeNote, regionChangedText } from "./region.js";

test("one list of regions: start.js's is region.js's, and it is the service's nine hints", async () => {
  // start.js re-exports region.js's (with its ?v=, so a copy of the same module under Node).
  assert.deepEqual(start.REGIONS, REGIONS);
  for (const r of REGIONS) {
    assert.equal(start.regionText(r.value), regionText(r.value));
    assert.equal(start.regionNote(r.value), regionNote(r.value));
  }
  assert.deepEqual(start.regionChoices("oc"), regionChoices("oc"));
  const own = await readFile(new URL("./start.js", import.meta.url), "utf8");
  assert.doesNotMatch(own, /value: "oc"/, "start.js keeps no list of its own");
  const src = await readFile(new URL("../service/src/region.ts", import.meta.url), "utf8");
  const theirs = JSON.parse(/REGIONS = (\[[^\]]+\])/.exec(src)[1]);
  assert.deepEqual(REGIONS.map((r) => r.value).sort(), [...theirs].sort());
});

test("the line under the Account: its region, and that new Channels are made there", () => {
  assert.equal(regionLine("oc"), "Region: Oceania. New Channels are made here.");
  assert.equal(regionLine("weur"), "Region: Western Europe. New Channels are made here.");
});

test("a region served from somewhere else says so, in the line and when changing", () => {
  assert.match(regionLine("sam"), /^Region: South America\. New Channels are made here\. Cloudflare doesn't run .* relayed from Eastern North America/);
  assert.match(regionLine("afr"), /Africa yet/);
  assert.match(regionLine("me"), /Middle East yet/);
  assert.match(regionChangeNote("oc", "sam"), /relayed from Eastern North America/);
  assert.doesNotMatch(regionChangeNote("sam", "oc"), /Cloudflare/);
});

test("changing it says new Channels go there and existing Channels stay where they are", () => {
  assert.equal(
    regionChangeNote("oc", "weur"),
    "New Channels will be made in Western Europe. The Account's existing Channels stay where they are.",
  );
  assert.equal(regionChangeNote("oc", "oc"), "This is the Account's region now.");
  assert.equal(
    regionChangedText("weur"),
    "The Account's region is now Western Europe. New Channels are made there; existing Channels stay where they are.",
  );
});

test("the region's calls: GET and PUT /portal/api/region, naming the Account", async () => {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url, method: init.method, body: init.body && JSON.parse(init.body), account: init.headers?.["Pops-Account"] });
    return { status: 200, ok: true, headers: { get: () => "application/json" }, json: async () => ({ region: "weur" }) };
  };
  const api = portalApi(f, () => "acct-1");
  assert.equal(await api.region(), "weur");
  assert.deepEqual(await api.setRegion("weur"), { region: "weur" });
  assert.deepEqual(calls, [
    { url: "/portal/api/region", method: "GET", body: undefined, account: "acct-1" },
    { url: "/portal/api/region", method: "PUT", body: { region: "weur" }, account: "acct-1" },
  ]);
});

test("Recent changes: the region changed, from and to, for new Channels", () => {
  const e = { at: "2026-12-05T01:02:03.000Z", admin: "chris@example.com", action: "region changed", ref: null, name: null, from: "oc", region: "weur" };
  assert.equal(changeText(e), "changed the Account's region from Oceania to Western Europe, for new Channels");
  // An Account that had no region before says only where it is now.
  const { from, ...first } = e;
  assert.equal(changeText(first), "set the Account's region to Western Europe, for new Channels");
});
