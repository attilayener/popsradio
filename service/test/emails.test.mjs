// The service's emails (#496, spec #327): every one goes through the one outbox, to
// Mailjet's Send API v3.1 with the MAILJET_API_KEY and MAILJET_SECRET_KEY secrets, from
// the EMAIL_FROM sender, as plain text and simple HTML. An Invite to an Account, an Invite
// to start a new Account and its resend, and "You've been added". At most 20 in 24 hours
// from an Account; a send that fails never blocks what the Portal asked for. Through the
// Worker's HTTP surface with the recording stand-in for Mailjet, and the outbox on its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, FIRST, SENDER, MAILJET_KEYS } from "./accounts-world.mjs";
import { beta, APPLICATION, STEWARD } from "./beta-world.mjs";

const { outboxOf, letter, redacted } = await import("../src/outbox.ts");

const json = async (r) => ({ status: r.status, ...(r.status === 204 ? {} : await r.json()) });
const OWNER = "chris@example.com";
const DAY = 24 * 60 * 60 * 1000;

async function account() {
  const w = world();
  const reg = w.register(FIRST);
  const kitchen = reg.create("kitchen", "setup");
  const api = (path, { as = OWNER, ...rest } = {}) => w.call(`/portal/api${path}`, { as, ...rest }).then(json);
  return { w, reg, kitchen, api, entries: () => reg.changes(500) };
}

/** What every email must be: from the sender, to one address, text and simple HTML, no images. */
function wellMade(email, to) {
  assert.equal(email.from, SENDER);
  assert.equal(email.to, to);
  assert.equal(typeof email.text, "string");
  assert.match(email.html, /^<!DOCTYPE html>/);
  assert.doesNotMatch(email.html, /<img|<script|<link|url\(/i, "no images, scripts or styles from elsewhere");
  for (const href of email.html.matchAll(/href="([^"]*)"/g)) assert.ok(email.text.includes(href[1].replaceAll("&#38;", "&")), `the HTML links only to what the text says: ${href[1]}`);
}

// The outbox on its own.

const ENV = { EMAIL_FROM: SENDER, ...MAILJET_KEYS };

/** A stand-in for Mailjet that answers `status` with the message's `Status`, keeping each request. */
function mailjet(status = 201, Status = "success") {
  const requests = [];
  const post = async (url, init) => (
    requests.push({ url, ...init, body: JSON.parse(init.body) }),
    Response.json({ Messages: [{ Status, ...(Status === "error" && { Errors: [{ ErrorCode: "send-0008", StatusCode: 403 }] }) }] }, { status })
  );
  return { requests, post };
}

test("without both keys and a sender, the outbox sends nothing and says it didn't", async () => {
  const email = letter("nan@example.com", "Hi", ["Hello"]);
  for (const leftOut of ["EMAIL_FROM", "MAILJET_API_KEY", "MAILJET_SECRET_KEY"]) {
    const m = mailjet();
    const { [leftOut]: _, ...env } = ENV;
    assert.equal(await outboxOf({ ...env, MAILJET: m.post }).send(email), false, leftOut);
    assert.deepEqual(m.requests, []);
  }
});

test("the outbox posts one message to Mailjet with the keys, from EMAIL_FROM as Pop's Radio, with tracking off", async () => {
  const m = mailjet();
  const email = letter("nan@example.com", "Hi", ["Hello"]);
  assert.equal(await outboxOf({ ...ENV, MAILJET: m.post }).send(email), true);
  assert.equal(m.requests.length, 1);
  const [req] = m.requests;
  assert.equal(req.url, "https://api.mailjet.com/v3.1/send");
  assert.equal(req.method, "POST");
  assert.equal(req.headers.Authorization, `Basic ${btoa("mj-test-key:mj-test-secret")}`);
  assert.equal(req.headers["Content-Type"], "application/json");
  assert.deepEqual(req.body, {
    Messages: [
      {
        From: { Email: SENDER, Name: "Pop's Radio" },
        To: [{ Email: "nan@example.com" }],
        Subject: "Hi",
        TextPart: email.text,
        HTMLPart: email.html,
        TrackOpens: "disabled",
        TrackClicks: "disabled",
      },
    ],
  });
});

test("only a 2xx with the message's Status \"success\" went: an error status (429 too), a 2xx with \"error\", or no answer didn't; the log never has a key or the whole address", async () => {
  const email = letter("nan@example.com", "Hi", ["Hello"]);
  const logged = [];
  const log = console.log;
  console.log = (...a) => logged.push(a.join(" "));
  try {
    for (const [status, Status] of [[201, "error"], [200, "error"], [400, "error"], [401, "error"], [403, "error"], [429, "error"], [500, "error"]]) {
      assert.equal(await outboxOf({ ...ENV, MAILJET: mailjet(status, Status).post }).send(email), false, `${status} ${Status}`);
    }
    const notJson = async () => new Response("Too Many Requests", { status: 429 });
    assert.equal(await outboxOf({ ...ENV, MAILJET: notJson }).send(email), false);
    const down = async () => {
      throw new TypeError("network");
    };
    assert.equal(await outboxOf({ ...ENV, MAILJET: down }).send(email), false);
  } finally {
    console.log = log;
  }
  assert.equal(logged.length, 9);
  assert.match(logged[0], /\(201 send-0008\)/);
  for (const line of logged) {
    assert.ok(!line.includes("mj-test") && !line.includes(btoa("mj-test-key:mj-test-secret")) && !line.includes("nan@"), line);
    assert.ok(line.includes("example.com"), line);
  }
  assert.equal(redacted("nan@example.com"), "…@example.com");
});

test("a letter: the same paragraphs as plain text and as HTML, with what it quotes escaped", () => {
  const e = letter("a@example.com", "Hi <you>", ["Hello <b>Pat</b> & co", { link: "https://x.example/?a=1&b=2" }]);
  assert.equal(e.text, "Hello <b>Pat</b> & co\n\nhttps://x.example/?a=1&b=2");
  assert.match(e.html, /<p>Hello &#60;b&#62;Pat&#60;\/b&#62; &#38; co<\/p>/);
  assert.match(e.html, /<a href="https:\/\/x.example\/\?a=1&#38;b=2">/);
  assert.match(e.html, /<title>Hi &#60;you&#62;<\/title>/);
});

// Each email.

test("an Invite to an Account: who sent it, the role, the link, in text and HTML", async () => {
  const { w, api } = await account();
  const made = await api("/invites", { method: "POST", body: { email: "nan@example.com", role: "admin" } });
  assert.equal(made.emailed, true);
  const [email] = w.outbox.sent;
  wellMade(email, "nan@example.com");
  assert.equal(email.subject, "You're invited to Pop's Radio");
  for (const part of [OWNER, "an Admin", made.link, "7 days", "sign in as nan@example.com"]) {
    assert.ok(email.text.includes(part), part);
  }
  assert.ok(email.html.includes(`href="${made.link}"`));
});

test("\"You've been added\": which Account and role, the Portal's address, and how they sign in", async () => {
  const { w, reg, kitchen, api } = await account();
  reg.sql.exec("INSERT INTO settings (key, value) VALUES ('name', 'The Barlows')");
  const added = await api("/people", { method: "POST", body: { who: "Nan@Example.com", role: "none", channels: [kitchen.ref] } });
  assert.equal(added.status, 201);
  assert.equal(added.emailed, true);
  assert.equal(w.outbox.sent.length, 1);
  const [email] = w.outbox.sent;
  wellMade(email, "nan@example.com");
  assert.equal(email.subject, "You've been added to Pop's Radio");
  for (const part of [OWNER, "The Barlows", "a Person with their Channels", "https://pops-api.chrisbarlow.nz/portal/", "one-time PIN", "nan@example.com"]) {
    assert.ok(email.text.includes(part), part);
  }
  assert.ok(email.html.includes('href="https://pops-api.chrisbarlow.nz/portal/"'));
});

test("\"You've been added\" to the first Account, which has no name, says \"their Account\"", async () => {
  const { w, api } = await account();
  await api("/people", { method: "POST", body: { who: "nan@example.com", role: "admin" } });
  assert.match(w.outbox.sent[0].text, /added you to their Account on Pop's Radio, as an Admin/);
});

test("an Invite to start a new Account, and its resend: the applicant's name and the link, in text and HTML", async () => {
  const b = beta();
  b.w.clock.ahead += 60_000;
  assert.equal((await b.apply({ ...APPLICATION, name: "Pat", email: "pat@example.com" })).status, 201);
  const [{ id }] = (await b.steward("/applications")).list;
  await b.steward(`/applications/${id}`, { method: "PATCH", body: { status: "approved" } });
  const first = await b.w.call(`/portal/api/beta/applications/${id}/invite`, { as: STEWARD, method: "POST" }).then(json);
  const again = await b.w.call(`/portal/api/beta/applications/${id}/invite/resend`, { as: STEWARD, method: "POST" }).then(json);
  assert.equal(b.w.outbox.sent.length, 2);
  for (const [email, { link }] of [[b.w.outbox.sent[0], first], [b.w.outbox.sent[1], again]]) {
    wellMade(email, "pat@example.com");
    assert.equal(email.subject, "You're invited to the Pop's Radio beta");
    for (const part of ["Hello Pat", link, "sign in as pat@example.com", "7 days"]) assert.ok(email.text.includes(part), part);
    assert.ok(email.html.includes(`href="${link}"`));
  }
});

// Failing, and the limit.

test("a failed \"You've been added\" doesn't block adding: 201, the Person is in, emailed false", async () => {
  const { w, api, entries } = await account();
  w.outbox.up = false;
  await api("/people"); // the first Account moves in on its first request
  const was = entries().length;
  const added = await api("/people", { method: "POST", body: { who: "nan@example.com", role: "none" } });
  assert.equal(added.status, 201);
  assert.equal(added.emailed, false);
  assert.deepEqual(entries().slice(0, entries().length - was).map((e) => e.action), ["added"]);
  assert.deepEqual((await api("/accounts", { as: "nan@example.com" })).list.map((a) => a.account), [FIRST]);
});

test("at most 20 emails in 24 hours from an Account: then Invites are made with their link to copy, unsent and with no `invite sent`; a day on, they go again", async () => {
  const { w, api, entries } = await account();
  for (let i = 0; i < 15; i++) assert.equal((await api("/invites", { method: "POST", body: { email: `i${i}@example.com`, role: "none" } })).emailed, true);
  for (let i = 0; i < 5; i++) assert.equal((await api("/people", { method: "POST", body: { who: `p${i}@example.com`, role: "none" } })).emailed, true);
  assert.equal(w.outbox.sent.length, 20);

  const was = entries().length;
  const over = await api("/invites", { method: "POST", body: { email: "late@example.com", role: "none" } });
  assert.equal(over.status, 201);
  assert.equal(over.emailed, false);
  assert.ok(over.link);
  assert.deepEqual(entries().slice(0, entries().length - was).map((e) => e.action), ["invite made"]);
  const added = await api("/people", { method: "POST", body: { who: "late2@example.com", role: "none" } });
  assert.deepEqual([added.status, added.emailed], [201, false]);
  assert.equal(w.outbox.sent.length, 20);

  // Within the day, still none; a day on, the first of them no longer count.
  w.clock.ahead += DAY - 60_000;
  assert.equal((await api("/invites", { method: "POST", body: { email: "still@example.com", role: "none" } })).emailed, false);
  w.clock.ahead += 60_001;
  assert.equal((await api("/invites", { method: "POST", body: { email: "next@example.com", role: "none" } })).emailed, true);
  assert.equal(w.outbox.sent.length, 21);
});

test("only emails that went count against the limit: 20 failed sends, then 20 that go", async () => {
  const { w, api } = await account();
  w.outbox.up = false;
  for (let i = 0; i < 20; i++) assert.equal((await api("/invites", { method: "POST", body: { email: `f${i}@example.com`, role: "none" } })).emailed, false);
  w.outbox.up = true;
  for (let i = 0; i < 20; i++) assert.equal((await api("/invites", { method: "POST", body: { email: `g${i}@example.com`, role: "none" } })).emailed, true);
  assert.equal((await api("/invites", { method: "POST", body: { email: "h@example.com", role: "none" } })).emailed, false);
});

test("an email that fails before it reaches the outbox still doesn't block adding", async () => {
  const { reg, api } = await account();
  reg.accountName = () => {
    throw new Error("register down");
  };
  const added = await api("/people", { method: "POST", body: { who: "nan@example.com", role: "none" } });
  assert.deepEqual([added.status, added.emailed], [201, false]);
});
