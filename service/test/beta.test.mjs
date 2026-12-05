// The beta (#331, spec #327 "Beta Applications" and "Steward area"): applying from the
// site, and Stewards listing the Applications. Through the Worker's HTTP surface, with
// Access tokens signed here, the real directory on Node's SQLite, and Turnstile's stand-in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, TOKEN } from "./accounts-world.mjs";
import { testRadio } from "./pair-radio.mjs";

const STEWARD = "steve@example.com";
const SITE = "https://popsradio.chrisbarlow.nz";

/** A complete Application, as the beta page sends it. */
export const APPLICATION = {
  name: "Pat Example",
  email: "Pat@Example.com",
  country: "NZ",
  city: "Dunedin",
  heard: "A friend at bowls",
  group: "family",
  size: 6,
  ages: "8 to 91",
  languages: "English, te reo Māori",
  radios: ["browser", "r1"],
  wifi: "yes",
  hopes: "Nan can't manage her phone, and misses the grandkids.",
  feedback: true,
  call: false,
  consent: true,
  turnstile: "good",
};

const json = async (r) => ({ status: r.status, ...(r.status === 204 || !(r.headers.get("content-type") ?? "").includes("json") ? {} : await r.json()) });

export function beta(vars = {}) {
  const w = world({ STEWARDS: `${STEWARD} service:steward-script.access`, ...vars });
  const apply = (body = APPLICATION, { ip = "203.0.113.7", headers = {} } = {}) =>
    w.call("/beta/apply", { method: "POST", body, headers: { Origin: SITE, "CF-Connecting-IP": ip, ...headers } });
  const steward = (path, { as = STEWARD, ...rest } = {}) => w.call(`/portal/api/beta${path}`, { as, ...rest }).then(json);
  w.env.DIRECTORY.get(); // its tables exist before anything is asked of it
  const rows = () => w.directorySql().exec("SELECT * FROM applications").toArray();
  const record = () => w.directorySql().exec("SELECT * FROM steward_record ORDER BY rowid").toArray();
  return { w, apply, steward, rows, record };
}

test("a complete Application is kept with status new, outside every Account, and a Steward lists it", async () => {
  const { w, apply, steward, rows } = beta();
  const r = await apply();
  assert.equal(r.status, 201);
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), SITE);
  const { withdraw } = await r.json();
  assert.match(withdraw, /^[A-Za-z0-9_-]{43}$/, "a withdraw link's token: 32 random bytes");
  assert.deepEqual(w.turnstile.seen, [["good", "203.0.113.7"]], "Turnstile is asked, with the sender's address");

  const { list } = await steward("/applications");
  assert.equal(list.length, 1);
  const [a] = list;
  assert.match(a.id, /^[0-9a-f]{32}$/);
  assert.equal(a.made, a.changed);
  assert.deepEqual({ ...a, id: 0, made: 0, changed: 0 }, { id: 0, made: 0, changed: 0, status: "new", name: "Pat Example", email: "pat@example.com", country: "NZ", city: "Dunedin", group: "family", size: 6 });

  const [row] = rows();
  assert.ok(!JSON.stringify(row).includes(withdraw), "the withdraw token is kept only as its hash");
  assert.equal(JSON.parse(row.answers).hopes, APPLICATION.hopes);
  assert.ok(!("turnstile" in JSON.parse(row.answers)) && !("consent" in JSON.parse(row.answers)), "only the answers are kept");
  // No Account has it: the Persons and Accounts are as before.
  assert.equal(w.directorySql().exec("SELECT * FROM persons WHERE who = 'pat@example.com'").toArray().length, 0);
});

test("applying writes one applied entry in the Steward record, by the applicant", async () => {
  const { apply, steward, record } = beta();
  await apply();
  const [a] = (await steward("/applications")).list;
  assert.deepEqual(record().map((e) => [e.by, e.action, e.application]), [["applicant", "applied", a.id]]);
  const shown = await steward("/record");
  assert.equal(shown.status, 200);
  assert.deepEqual(shown.list.map((e) => [e.by, e.action, e.application]), [["applicant", "applied", a.id]]);
  assert.ok(!JSON.stringify(shown).includes("pat@example.com"), "the record names the Application, not the applicant");
});

test("Stewards see Applications newest first", async () => {
  const { w, apply, steward } = beta();
  for (const [i, name] of ["First", "Second", "Third"].entries()) {
    w.clock.ahead = i * 60_000;
    assert.equal((await apply({ ...APPLICATION, name }, { ip: `198.51.100.${i}` })).status, 201);
  }
  assert.deepEqual((await steward("/applications")).list.map((a) => a.name), ["Third", "Second", "First"]);
  // A service token on the Steward list is a Steward too.
  assert.equal((await steward("/applications", { as: "service:steward-script.access" })).list.length, 3);
});

const REFUSED = [
  ["no consent", { consent: false }, "consent"],
  ["consent left out", { consent: undefined }, "consent"],
  ["a bad email", { email: "pat at example" }, "email"],
  ["no name", { name: "  " }, "name"],
  ["a country that isn't a code", { country: "New Zealand" }, "country"],
  ["a group not on the list", { group: "club" }, "group"],
  ["a size of one", { size: 1 }, "size"],
  ["no Radios", { radios: [] }, "radios"],
  ["a Radio not on the list", { radios: ["pager"] }, "radios"],
  ["Wi-Fi left out", { wifi: undefined }, "wifi"],
  ["hopes too long", { hopes: "x".repeat(2001) }, "hopes"],
  ["feedback not true or false", { feedback: "yes" }, "feedback"],
  ["no Turnstile token", { turnstile: undefined }, "turnstile"],
];

for (const [what, change, field] of REFUSED) {
  test(`an Application with ${what} is refused, 400, keeping and recording nothing`, async () => {
    const { w, apply, rows, record } = beta();
    const r = await apply({ ...APPLICATION, ...change });
    assert.equal(r.status, 400);
    assert.equal(r.headers.get("Access-Control-Allow-Origin"), SITE, "a refusal carries CORS, so the page can say why");
    assert.equal((await r.json()).field, field);
    assert.deepEqual([rows(), record(), w.turnstile.seen], [[], [], []]);
  });
}

test("a failed Turnstile check is refused, 403, keeping and recording nothing", async () => {
  const { apply, rows, record } = beta();
  const r = await apply({ ...APPLICATION, turnstile: "bad" });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).field, "turnstile");
  assert.deepEqual([rows(), record()], [[], []]);
});

test("when Turnstile can't be asked, the Application is refused, 503, keeping nothing", async () => {
  const { w, apply, rows, record } = beta();
  w.turnstile.up = false;
  assert.equal((await apply()).status, 503);
  assert.deepEqual([rows(), record()], [[], []]);
});

test("past the rate limit, one address is refused, 429 with Retry-After, keeping nothing; another address still applies", async () => {
  const { w, apply, rows, record } = beta();
  // Five tries an hour, refused ones included.
  assert.equal((await apply({ ...APPLICATION, turnstile: "bad" })).status, 403);
  for (let i = 0; i < 4; i++) assert.equal((await apply()).status, 201, `try ${i + 2}`);
  const r = await apply();
  assert.equal(r.status, 429);
  assert.equal(r.headers.get("Retry-After"), "3600");
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), SITE);
  assert.equal(rows().length, 4);
  assert.equal(record().length, 4);
  const asked = w.turnstile.seen.length;
  assert.equal((await apply()).status, 429);
  assert.equal(w.turnstile.seen.length, asked, "past the limit, Turnstile isn't asked");
  assert.equal((await apply(APPLICATION, { ip: "203.0.113.8" })).status, 201, "another address");
  // An hour later, the first address may try again.
  w.clock.ahead = 60 * 60 * 1000 + 1;
  assert.equal((await apply()).status, 201);
});

test("GET /beta/turnstile gives the site key; TEMPORARY(#329): Cloudflare's test key until #329", async () => {
  const { w } = beta();
  const got = await w.call("/beta/turnstile", { headers: { Origin: SITE } });
  assert.equal(got.headers.get("Access-Control-Allow-Origin"), SITE);
  assert.deepEqual(await got.json(), { siteKey: "1x00000000000000000000AA" });
  const live = await beta({ TURNSTILE_SITE_KEY: "0x4AAAAAAAlive" }).w.call("/beta/turnstile");
  assert.deepEqual(await live.json(), { siteKey: "0x4AAAAAAAlive" });
});

test("the public routes answer a preflight from the site, 204", async () => {
  const { w } = beta();
  for (const path of ["/beta/apply", "/beta/turnstile"]) {
    const r = await w.call(path, { method: "OPTIONS", headers: { Origin: SITE, "Access-Control-Request-Method": "POST" } });
    assert.equal(r.status, 204);
    assert.equal(r.headers.get("Access-Control-Allow-Origin"), SITE);
    assert.match(r.headers.get("Access-Control-Allow-Headers"), /Content-Type/);
  }
  const other = await w.call("/beta/apply", { method: "OPTIONS", headers: { Origin: "https://evil.example" } });
  assert.equal(other.headers.get("Access-Control-Allow-Origin"), null);
});

test("a Person who isn't a Steward, a Radio and nobody get 404 for the Steward routes, as for a path in no route", async () => {
  const { w, apply } = beta();
  await apply();
  const radio = await testRadio();
  for (const path of ["/portal/api/beta/applications", "/portal/api/beta/record"]) {
    const signed = new URL(await radio.signUrl("GET", `https://pops-api.chrisbarlow.nz${path}`));
    for (const [who, r] of [
      ["an Owner", await w.call(path, { as: "chris@example.com" })],
      ["a Person in no Account", await w.call(path, { as: "pat@example.com" })],
      ["a service token not on the list", await w.call(path, { as: "service:a-script.access" })],
      ["a Radio's key", await w.call(signed.pathname + signed.search)],
      ["the test token", await w.call(path, { token: TOKEN })],
      ["nobody", await w.call(path)],
    ]) {
      assert.equal(`${r.status} ${await r.text()}`, "404 Not found\n", `${who}: ${path}`);
    }
  }
});

test("TEMPORARY(hack day): /admin/beta/… lists for the test token only, behind ADMIN_PLACEHOLDER", async () => {
  const { w, apply } = beta();
  await apply();
  const list = await w.call("/admin/beta/applications", { token: TOKEN });
  assert.equal((await list.json()).list.length, 1);
  assert.equal((await w.call("/admin/beta/applications", { token: "wrong" })).status, 404);
  assert.equal((await w.call("/admin/beta/applications", { as: STEWARD })).status, 404);
  const off = beta({ ADMIN_PLACEHOLDER: "" });
  assert.equal((await off.w.call("/admin/beta/record", { token: TOKEN })).status, 404);
});

test("a Steward route with another method is 405 for a Steward", async () => {
  const { steward } = beta();
  assert.equal((await steward("/applications", { method: "POST", body: {} })).status, 405);
  assert.equal((await steward("/record?limit=0")).status, 400);
});

test("GET /portal/api/accounts says whether the Person is a Steward, so the Portal shows the Beta area", async () => {
  const { w } = beta();
  const as = async (who) => (await (await w.call("/portal/api/accounts", { as: who })).json()).steward;
  assert.equal(await as(STEWARD), true);
  assert.equal(await as("chris@example.com"), false);
});

test("the beta page checks the answers by the service's own rules: the same choices and limits", async () => {
  const service = await import("../src/beta.ts");
  const page = await import("../../beta/form.js");
  assert.deepEqual(page.GROUPS.map((g) => g.value), [...service.GROUPS]);
  assert.deepEqual(page.RADIOS.map((r) => r.value), [...service.RADIOS]);
  assert.deepEqual(page.WIFI.map((x) => x.value), [...service.WIFI]);
  assert.deepEqual(page.LIMITS, service.TEXT);
});

test("the rate limit keeps no address: only a salted hash, and the salt changes every hour", async () => {
  const { w, apply } = beta();
  await apply();
  const kept = JSON.stringify(w.directorySql().exec("SELECT * FROM beta_tries").toArray());
  assert.ok(!kept.includes("203.0.113.7"));
  const { createHash } = await import("node:crypto");
  for (const guess of ["203.0.113.7", "beta:203.0.113.7"]) assert.ok(!kept.includes(createHash("sha256").update(guess).digest("hex")), "not an unsalted hash");
  const salt = () => w.directorySql().exec("SELECT salt FROM beta_salt").toArray()[0].salt;
  const first = salt();
  w.clock.ahead = 60 * 60 * 1000 + 1;
  await apply();
  assert.notEqual(salt(), first);
});
