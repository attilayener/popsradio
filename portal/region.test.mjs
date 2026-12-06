// The Account's region in the Portal (#344): the one list of regions start.js shares, what
// the line under the Account says, the "served from" notes, and changing it. No service needed.
//   node --test portal/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { portalApi, changeText } from "./portal.js";
import * as start from "./start.js";
import { REGIONS, regionText, regionNote, regionChoices, regionLine, regionChangeNote, regionChangedText, channelRegionLine, newChannelChoices, newChannelRegionNote, moveChoices, moveWarning } from "./region.js";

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

// Each Channel's region (#414): where its object was made, and choosing one when making a Channel.

test("each Channel's region in words, with the note when Cloudflare serves it from elsewhere", () => {
  assert.equal(channelRegionLine("oc"), "Region: Oceania.");
  assert.equal(channelRegionLine("weur"), "Region: Western Europe.");
  assert.equal(channelRegionLine("sam"), `Region: South America. ${regionNote("sam")}`);
  assert.equal(channelRegionLine("afr"), `Region: Africa. ${regionNote("afr")}`);
  assert.equal(channelRegionLine(null), null, "a Channel with no region shows no line");
  assert.equal(channelRegionLine(undefined), null);
});

test("Making a Channel: the Account's region is the default, and marked so", () => {
  const choices = newChannelChoices("weur");
  assert.deepEqual(choices.map((c) => c.value), REGIONS.map((r) => r.value), "every region, in the Portal's order");
  assert.deepEqual(choices.filter((c) => c.selected).map((c) => c.value), ["weur"]);
  assert.equal(choices.find((c) => c.value === "weur").text, "Western Europe (the Account's region)");
  assert.equal(choices.find((c) => c.value === "oc").text, "Oceania");
  assert.deepEqual(newChannelChoices("oc").filter((c) => c.selected).map((c) => c.text), ["Oceania (the Account's region)"]);
});

test("Making a Channel: what picking a region says", () => {
  assert.equal(newChannelRegionNote("oc", "oc"), null, "the default says nothing more");
  assert.equal(newChannelRegionNote("sam", "sam"), regionNote("sam"), "the default served from elsewhere says so");
  assert.equal(newChannelRegionNote("oc", "weur"), "This Channel will be made in Western Europe, not the Account's region, Oceania. It stays there until an Owner or Admin moves it.");
  assert.equal(newChannelRegionNote("oc", "me"), `This Channel will be made in Middle East, not the Account's region, Oceania. It stays there until an Owner or Admin moves it. ${regionNote("me")}`);
});

test("making a Channel sends its region when one is chosen, and none otherwise", async () => {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url, method: init.method, body: init.body && JSON.parse(init.body) });
    return { status: 201, ok: true, headers: { get: () => "application/json" }, json: async () => ({}) };
  };
  const api = portalApi(f, () => "acct-1");
  await api.create("kitchen", "weur");
  await api.create("garden");
  assert.deepEqual(calls, [
    { url: "/portal/api/channels", method: "POST", body: { name: "kitchen", region: "weur" } },
    { url: "/portal/api/channels", method: "POST", body: { name: "garden" } },
  ]);
});

test("Recent changes: a Channel created names its region", () => {
  const e = { at: "2026-12-05T01:02:03.000Z", admin: "chris@example.com", action: "created", ref: "a".repeat(32), name: "kitchen", region: "weur" };
  assert.equal(changeText(e), "created kitchen in Western Europe");
  const { region, ...older } = e;
  assert.equal(changeText(older), "created kitchen", "an entry from before #414 names none");
});

// Moving a Channel to another region (#415): its Move control, its confirm, its call and its entry.

test("Moving a Channel: every region but its own, the Account's marked, and chosen first when it's another", () => {
  const choices = moveChoices("oc", "weur");
  assert.deepEqual(choices.map((c) => c.value), REGIONS.map((r) => r.value).filter((r) => r !== "oc"), "every other region, in the Portal's order");
  assert.deepEqual(choices.filter((c) => c.selected).map((c) => c.text), ["Western Europe (the Account's region)"]);
  // A Channel in the Account's region: the first other region is chosen, and nothing is marked.
  const home = moveChoices("oc", "oc");
  assert.equal(home.filter((c) => c.selected).length, 1);
  assert.equal(home[0].selected, true);
  assert.ok(home.every((c) => !c.text.includes("Account's")));
});

test("Moving a Channel: the confirm says it goes off the air for a moment, and what it keeps", () => {
  assert.equal(
    moveWarning("kitchen", "oc", "weur"),
    "Move kitchen from Oceania to Western Europe? It goes off the air for a moment: every Radio on it is dropped and joins again at once. It keeps its name, Radios, Transcripts and Private setting.",
  );
  assert.equal(moveWarning("kitchen", "oc", "sam"), `${moveWarning("kitchen", "oc", "weur").replace("Western Europe", "South America")} ${regionNote("sam")}`);
});

test("moving a Channel is PUT /portal/api/channels/<ref>/region, naming the Account", async () => {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url, method: init.method, body: init.body && JSON.parse(init.body), account: init.headers?.["Pops-Account"] });
    return { status: 200, ok: true, headers: { get: () => "application/json" }, json: async () => ({ ref: "a".repeat(32), region: "weur" }) };
  };
  const api = portalApi(f, () => "acct-1");
  assert.equal((await api.move("a".repeat(32), "weur")).region, "weur");
  assert.deepEqual(calls, [{ url: `/portal/api/channels/${"a".repeat(32)}/region`, method: "PUT", body: { region: "weur" }, account: "acct-1" }]);
});

test("Recent changes: a Channel moved, from and to", () => {
  const e = { at: "2026-12-05T01:02:03.000Z", admin: "ada@example.com", action: "region changed", ref: "a".repeat(32), name: "kitchen", from: "oc", region: "weur" };
  assert.equal(changeText(e), "moved kitchen from Oceania to Western Europe");
});
