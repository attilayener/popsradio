// An Account's default region (#336): where Cloudflare says a request came from, mapped
// to one of its Durable Object location hints (src/region.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import "./accounts-world.mjs"; // Node's loader for the Worker's ".ts" imports
const { regionFrom, isRegion, REGIONS } = await import("../src/region.ts");

test("each continent's default region, and the countries that go elsewhere", () => {
  const cases = [
    [{ continent: "OC", country: "NZ" }, "oc"],
    [{ continent: "OC", country: "AU" }, "oc"],
    [{ continent: "AN" }, "oc"],
    [{ continent: "SA", country: "BR" }, "sam"],
    [{ continent: "NA", country: "US", longitude: "-122.42" }, "wnam"],
    [{ continent: "NA", country: "CA", longitude: "-123.1" }, "wnam"],
    [{ continent: "NA", country: "US", longitude: "-74.0" }, "enam"],
    [{ continent: "NA", country: "US" }, "enam"],
    [{ continent: "NA", country: "JM", longitude: "-76.8" }, "enam"],
    [{ continent: "EU", country: "GB" }, "weur"],
    [{ continent: "EU", country: "DE" }, "weur"],
    [{ continent: "EU", country: "PL" }, "eeur"],
    [{ continent: "EU", country: "UA" }, "eeur"],
    [{ continent: "AS", country: "AE" }, "me"],
    [{ continent: "AS", country: "IL" }, "me"],
    [{ continent: "AS", country: "TR" }, "eeur"],
    [{ continent: "AS", country: "JP" }, "apac"],
    [{ continent: "AS", country: "IN" }, "apac"],
    [{ continent: "AF", country: "ZA" }, "afr"],
    [{ continent: "AF", country: "EG" }, "afr"],
  ];
  for (const [cf, want] of cases) assert.equal(regionFrom(cf), want, JSON.stringify(cf));
});

test("nothing known gives no region: the Portal guesses from the browser", () => {
  for (const cf of [undefined, null, {}, { continent: "T1" }, { country: "NZ" }]) assert.equal(regionFrom(cf), null);
});

test("the regions are Cloudflare's nine location hints, and nothing else is one", () => {
  assert.deepEqual([...REGIONS], ["wnam", "enam", "sam", "weur", "eeur", "apac", "oc", "afr", "me"]);
  for (const r of REGIONS) assert.ok(isRegion(r));
  for (const r of ["", "OC", "apac-ne", "nz", null, 1]) assert.ok(!isRegion(r));
});
