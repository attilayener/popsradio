// A stand-in for the Channel service's Radio routes, for talk.html's tests: POST /radio/pair
// (RFC 0003), GET /radio/channels (RFC 0004), and POST /radio/sign-in and /radio/sign-out
// (RFC 0006), with the signature, clock, key and nonce checks in RFC 0003's order. It is
// fetch-shaped: fakeService().fetch(url, init).
// The Admin's side is a method each: claim(code, name, list, account), setList(pub, list), remove(pub),
// and for Persons addPerson(email, account, list), setPersonChannels and removePerson.
// It also plays the sign-in provider in front of /radio/sign-in: provider(email) is who has
// signed in there; with no one, it answers as Access does, with a redirect to its own page.

const ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const EMPTY = "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU";
const b64 = (bytes) => Buffer.from(bytes).toString("base64url");

export function fakeService({ clock = () => Date.now(), exposeDate = true, limits = false, words = "lower" } = {}) {
  const radios = new Map(); // pub → { state, code, expires, name, list, person?, account? }
  const people = new Map(); // email → [{ account: { id, name }, list }]
  const closed = new Set(); // Account ids
  const taken = new Set(); // Member names other Radios have
  let signedIn = null; // who has signed in at the provider
  let refused = false; // the provider's token is refused: 401 Not signed in
  let busyFor = 0; // answer /radio/sign-in 429 with this Retry-After
  const signInBodies = [];
  const nonces = new Set();
  const calls = [];
  let serviceSkew = 0; // the service's clock minus the test's

  // With `limits`, the service's own rates: one /radio/pair every 2 s and one list a second,
  // per key. Answers how many seconds to wait, or 0 to go ahead.
  const last = new Map(); // "<path> <key>" → when it was last answered
  const tooSoon = (path, key, ms) => {
    if (!limits) return 0;
    const at = last.get(`${path} ${key}`);
    if (at !== undefined && clock() - at < ms) return Math.ceil((at + ms - clock()) / 1000);
    last.set(`${path} ${key}`, clock());
    return 0;
  };

  const reply = (status, body, more = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json", ...(exposeDate && { Date: new Date(clock() + serviceSkew).toUTCString() }), ...more },
    });

  async function fetch(url, init = {}) {
    const method = init.method ?? "GET";
    const body = init.body == null ? new Uint8Array(0) : typeof init.body === "string" ? new TextEncoder().encode(init.body) : new Uint8Array(init.body);
    const [head, query = ""] = url.split("?");
    const path = new URL(head).pathname;
    calls.push({ method, path, url, redirect: init.redirect, body: init.body });
    // The provider in front of the sign-in URL: with no session, the service never sees it.
    if (path === "/radio/sign-in" && !signedIn) return new Response("<html>Sign in</html>", { status: 302, headers: { Location: "https://team.example/login", "Content-Type": "text/html" } });
    const parts = query.split("&");
    const last = parts.at(-1);
    if (!last.startsWith("sig=") || parts.filter((p) => p.startsWith("sig=")).length !== 1) return reply(400, { error: "sig must come last, once" });
    const p = new URLSearchParams(query);
    const signed = query.slice(0, query.length - last.length - 1);
    const hash = body.length ? b64(await crypto.subtle.digest("SHA-256", body)) : EMPTY;
    const text = ["overline-v1", method, path, signed, hash].join("\n");
    let good = false;
    try {
      const pub = await crypto.subtle.importKey("raw", Buffer.from(p.get("key"), "base64url"), { name: "Ed25519" }, false, ["verify"]);
      good = await crypto.subtle.verify({ name: "Ed25519" }, pub, Buffer.from(last.slice(4), "base64url"), new TextEncoder().encode(text));
    } catch {}
    if (!good) return reply(401, { error: "bad signature" });
    if (Math.abs(Number(p.get("ts")) - (clock() + serviceSkew)) > 5 * 60 * 1000) return reply(401, { error: words === "sentence" ? "Clock" : "clock" });
    const key = p.get("key");
    const r = radios.get(key);
    if (r?.state === "removed") return reply(410, { error: path.startsWith("/radio/sign-") ? "Removed" : "removed" });
    if (path === "/radio/sign-in" && method === "POST") return signIn(key, r, p.get("nonce"), JSON.parse(new TextDecoder().decode(body)));
    if (path === "/radio/sign-out" && method === "POST") {
      if (r?.state !== "paired") return reply(403, { error: "Not paired" });
      if (!seen(key, p.get("nonce"))) return reply(401, { error: "Replayed" });
      if (!r.person) return reply(409, { error: "Not signed in" });
      r.state = "removed";
      return reply(200, { state: "signed-out" });
    }
    if (path === "/radio/pair" && method === "POST") {
      if (JSON.parse(new TextDecoder().decode(body)).alg !== "Ed25519") return reply(400, { error: "alg is Ed25519" });
      if (!seen(key, p.get("nonce"))) return reply(401, { error: "replayed" });
      const wait = tooSoon(path, key, 2000);
      if (wait) return reply(429, { error: "too often" }, { "Retry-After": String(wait) });
      const radio = r ?? { state: "waiting", list: [] };
      radios.set(key, radio);
      if (radio.state === "paired" && (radio.list.length || radio.person)) return reply(200, { state: "paired", name: radio.name });
      if (!radio.code || radio.expires <= clock()) {
        radio.code = Array.from({ length: 6 }, () => ALPHABET[Math.floor(Math.random() * 30)]).join("");
        radio.expires = clock() + 600_000;
      }
      return reply(200, { state: "waiting", code: radio.code, expires: radio.expires, qr: `https://popsradio.chrisbarlow.nz/portal/add?code=${radio.code}` });
    }
    if (path === "/radio/channels" && method === "GET") {
      if (r?.state !== "paired") return reply(403, { error: "not paired" });
      if (!seen(key, p.get("nonce"))) return reply(401, { error: "replayed" });
      if (tooSoon(path, key, 1000)) return reply(429, { error: "too many" }, { "Retry-After": "1" });
      if (closed.has(r.account)) return reply(423, { error: "Account closed" }, { "Retry-After": "60" });
      return reply(200, { radio: r.name, list: r.list });
    }
    return reply(404, { error: "no such route" });
  }

  function signIn(key, r, nonce, b) {
    signInBodies.push(b);
    if (refused) return reply(401, { error: "Not signed in" });
    if (b.alg !== "Ed25519") return reply(400, { error: "alg is Ed25519" });
    if (busyFor) return reply(429, { error: "Too many" }, { "Retry-After": String(busyFor) });
    if (b.name !== undefined && taken.has(b.name)) return reply(409, { error: "Name taken" });
    const theirs = people.get(signedIn) ?? [];
    if (!theirs.length) return reply(403, { error: "Not in an Account" });
    let a;
    if (b.account !== undefined) {
      a = theirs.find((x) => x.account.id === b.account);
      if (!a) return reply(404, { error: "No such Account" });
    } else if (theirs.length === 1) a = theirs[0];
    else return reply(200, { state: "choose", accounts: theirs.map((x) => x.account) });
    if (closed.has(a.account.id)) return reply(423, { error: "Account closed" }, { "Retry-After": "60" });
    if (r?.state === "paired") {
      if (r.person !== signedIn || r.account !== a.account.id) return reply(409, { error: "Already paired" });
      return reply(200, { state: "signed-in", radio: r.name, person: signedIn, account: a.account });
    }
    if (!seen(key, nonce)) return reply(401, { error: "Replayed" });
    radios.set(key, { state: "paired", code: null, name: b.name ?? "browser", list: a.list, person: signedIn, account: a.account.id });
    return reply(200, { state: "signed-in", radio: b.name ?? "browser", person: signedIn, account: a.account });
  }

  function seen(key, nonce) {
    if (nonces.has(`${key} ${nonce}`)) return false;
    nonces.add(`${key} ${nonce}`);
    return true;
  }

  return {
    fetch,
    calls,
    /** The Admin adds the Radio showing `code`, to the Account `account` if given. */
    claim(code, name, list, account) {
      for (const r of radios.values()) {
        if (r.code === code) Object.assign(r, { state: "paired", name, list, code: null, ...(account && { account }) });
      }
    },
    setList(pub, list) {
      radios.get(pub).list = list;
    },
    remove(pub) {
      radios.get(pub).state = "removed";
    },
    radio: (pub) => radios.get(pub),
    /** Who has signed in at the provider, or null for no one. */
    provider(email) {
      signedIn = email;
    },
    /** `email` is in `account` ({ id, name }) with these Channels. */
    addPerson(email, account, list) {
      people.set(email, [...(people.get(email) ?? []), { account, list }]);
    },
    /** An Admin changes the Person's Channels: every Radio of theirs in the Account follows. */
    setPersonChannels(email, id, list) {
      for (const x of people.get(email) ?? []) if (x.account.id === id) x.list = list;
      for (const r of radios.values()) if (r.person === email && r.account === id) r.list = list;
    },
    /** Removing the Person removes their Radios in the Account. */
    removePerson(email, id) {
      people.set(email, (people.get(email) ?? []).filter((x) => x.account.id !== id));
      for (const r of radios.values()) if (r.person === email && r.account === id) r.state = "removed";
    },
    removeKey(pub) {
      radios.set(pub, { ...radios.get(pub), state: "removed" });
    },
    /** The Account is closed: its sign-ins and Channel lists answer 423 (RFC 0008). open(id) undoes it. */
    close: (id) => closed.add(id),
    open: (id) => closed.delete(id),
    nameTaken: (name) => taken.add(name),
    refuseToken: (on) => { refused = on; },
    busy: (s) => { busyFor = s; },
    lastSignIn: () => signInBodies.at(-1),
    signIns: () => signInBodies.length,
    /** Put the service's clock `ms` ahead of the Radio's. */
    skew(ms) {
      serviceSkew = ms;
    },
  };
}
