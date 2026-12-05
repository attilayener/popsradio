// The beta page's logic (#331), without a browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { serviceBase, COUNTRIES, countryOptions, countryName, guessCountry, toApplication, problems, refusalText, withdrawLink, LIMITS, withdrawFromUrl, withoutWithdraw, withdrawnText } from "./form.js";

/** The form as a person fills it in. */
const FILLED = {
  name: " Pat Example ", email: "pat@example.com", country: "NZ", city: "Dunedin", heard: "A friend", group: "family", size: "6",
  ages: "8 to 91", languages: "English", radios: ["browser", "r1"], wifi: "yes", hopes: "Nan misses the grandkids.", feedback: true, call: false, consent: true,
};

test("the form's values become the Application the service takes", () => {
  assert.deepEqual(toApplication(FILLED), {
    name: "Pat Example", email: "pat@example.com", country: "NZ", city: "Dunedin", heard: "A friend", group: "family", size: 6,
    ages: "8 to 91", languages: "English", radios: ["browser", "r1"], wifi: "yes", hopes: "Nan misses the grandkids.", feedback: true, call: false, consent: true,
  });
  assert.deepEqual(problems(toApplication(FILLED)), []);
});

test("a form left empty asks for each answer, in the form's order", () => {
  const got = problems(toApplication({}));
  assert.deepEqual(got.map((p) => p.field), ["name", "email", "country", "city", "heard", "group", "size", "ages", "languages", "radios", "wifi", "hopes", "consent"]);
  assert.equal(got.find((p) => p.field === "consent").text, "Tick the box to agree, so we can keep your application.");
});

test("each answer is checked as the service checks it", () => {
  const one = (change) => problems(toApplication({ ...FILLED, ...change })).map((p) => p.field);
  assert.deepEqual(one({ email: "pat at example" }), ["email"]);
  assert.deepEqual(one({ country: "New Zealand" }), ["country"]);
  assert.deepEqual(one({ size: "1" }), ["size"]);
  assert.deepEqual(one({ size: "501" }), ["size"]);
  assert.deepEqual(one({ size: "six" }), ["size"]);
  assert.deepEqual(one({ size: "2" }), []);
  assert.deepEqual(one({ radios: [] }), ["radios"]);
  assert.deepEqual(one({ wifi: "" }), ["wifi"]);
  assert.deepEqual(one({ group: "club" }), ["group"]);
  assert.deepEqual(one({ hopes: "x".repeat(LIMITS.hopes + 1) }), ["hopes"]);
  assert.deepEqual(one({ hopes: "x".repeat(LIMITS.hopes) }), []);
  assert.deepEqual(one({ name: "   " }), ["name"]);
  assert.deepEqual(one({ consent: false }), ["consent"]);
  assert.equal(toApplication({ ...FILLED, feedback: "on" }).feedback, false, "only a tick is true");
});

test("countries: every code is two capitals, each once, named in the browser's language and sorted by name", () => {
  assert.ok(COUNTRIES.every((c) => /^[A-Z]{2}$/.test(c)));
  assert.equal(new Set(COUNTRIES).size, COUNTRIES.length);
  assert.ok(COUNTRIES.includes("NZ") && !COUNTRIES.includes("EU") && !COUNTRIES.includes("UK"));
  assert.equal(countryName("NZ"), "New Zealand");
  const opts = countryOptions("en-NZ");
  assert.equal(opts.length, COUNTRIES.length);
  const names = opts.map((o) => o.text);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, "en-NZ")));
});

test("the country starts as the browser's region, if it's one of ours", () => {
  assert.equal(guessCountry(["en-NZ", "en"]), "NZ");
  assert.equal(guessCountry(["mi-nz"]), "NZ");
  assert.equal(guessCountry(["en", "fr-CA"]), "CA");
  assert.equal(guessCountry(["en"]), "");
  assert.equal(guessCountry(["es-419"]), "");
});

test("the form goes to the live service, or to this laptop's wrangler dev with ?base=", () => {
  assert.equal(serviceBase(""), "https://pops-api.chrisbarlow.nz");
  assert.equal(serviceBase("?base=http://127.0.0.1:8800"), "http://127.0.0.1:8800");
  assert.equal(serviceBase("?base=http://localhost:8787/"), "http://localhost:8787");
  assert.equal(serviceBase("?base=https://evil.example"), "https://pops-api.chrisbarlow.nz");
  assert.equal(serviceBase("?base=http://127.0.0.1:8800/x"), "https://pops-api.chrisbarlow.nz");
});

test("a refusal from the service says what to do, by its field if it names one", () => {
  assert.deepEqual(refusalText(400, { error: "Give an email address, such as pat@example.com", field: "email" }), { field: "email", text: "Give an email address, such as pat@example.com." });
  assert.equal(refusalText(400, { error: "x", field: "turnstile" }).field, null);
  assert.match(refusalText(429, null).text, /Try again in an hour/);
  assert.match(refusalText(403, { error: "no" }).text, /Reload the page/);
  assert.match(refusalText(0, null).text, /Couldn't reach/);
  assert.match(refusalText(503, { error: "Couldn't check that you're a person. Try again in a minute" }).text, /in a minute\.$/);
  assert.match(refusalText(500, null).text, /\(500\)/);
});

test("a withdraw link's token is read off the address, which is then left without it (#332)", () => {
  assert.equal(withdrawFromUrl("?withdraw=abc_-1"), "abc_-1");
  assert.equal(withdrawFromUrl("?withdraw=abc&base=http://127.0.0.1:8800"), "abc");
  assert.equal(withdrawFromUrl(""), null);
  assert.equal(withdrawFromUrl("?withdraw="), null);
  assert.equal(withdrawFromUrl("?withdraw=a%20b"), null);
  assert.equal(withoutWithdraw("https://popsradio.chrisbarlow.nz/beta.html?withdraw=abc"), "https://popsradio.chrisbarlow.nz/beta.html");
  assert.equal(withoutWithdraw("http://127.0.0.1:8000/beta.html?withdraw=abc&base=x"), "http://127.0.0.1:8000/beta.html?base=x");
});

test("withdrawing says what happened: done, done already, or what to do (#332)", () => {
  assert.deepEqual(withdrawnText(200), { done: true, text: "Your application is withdrawn. We'll erase it 90 days from now, and won't contact you about it again." });
  assert.equal(withdrawnText(410).done, true);
  assert.match(withdrawnText(404).text, /whole link/);
  assert.equal(withdrawnText(404).done, false);
  assert.match(withdrawnText(409).text, /joined/);
  assert.match(withdrawnText(0).text, /Couldn't reach/);
  assert.match(withdrawnText(500).text, /\(500\)/);
});

test("the withdraw link is this page with the token, keeping a local ?base=", () => {
  assert.equal(withdrawLink("https://popsradio.chrisbarlow.nz/beta.html#apply", "abc_-1"), "https://popsradio.chrisbarlow.nz/beta.html?withdraw=abc_-1");
  assert.equal(withdrawLink("http://127.0.0.1:8000/beta.html?base=http://127.0.0.1:8800", "t"), "http://127.0.0.1:8000/beta.html?withdraw=t&base=http%3A%2F%2F127.0.0.1%3A8800");
});
