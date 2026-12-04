// A stand-in for the Channel service's Radio routes, for talk.html's tests: POST /radio/pair
// (RFC 0003) and GET /radio/channels (RFC 0004), with the signature, clock, key and nonce
// checks in RFC 0003's order. It is fetch-shaped: fakeService().fetch(url, init).
// The Admin's side is a method each: claim(code, name, list), setList(pub, list), remove(pub).

const ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const EMPTY = "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU";
const b64 = (bytes) => Buffer.from(bytes).toString("base64url");

export function fakeService({ clock = () => Date.now(), exposeDate = true, limits = false, words = "lower" } = {}) {
  const radios = new Map(); // pub → { state, code, expires, name, list }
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
    calls.push({ method, path });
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
    if (r?.state === "removed") return reply(410, { error: "removed" });
    if (path === "/radio/pair" && method === "POST") {
      if (JSON.parse(new TextDecoder().decode(body)).alg !== "Ed25519") return reply(400, { error: "alg is Ed25519" });
      if (!seen(key, p.get("nonce"))) return reply(401, { error: "replayed" });
      const wait = tooSoon(path, key, 2000);
      if (wait) return reply(429, { error: "too often" }, { "Retry-After": String(wait) });
      const radio = r ?? { state: "waiting", list: [] };
      radios.set(key, radio);
      if (radio.state === "paired" && radio.list.length) return reply(200, { state: "paired", name: radio.name });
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
      return reply(200, { radio: r.name, list: r.list });
    }
    return reply(404, { error: "no such route" });
  }

  function seen(key, nonce) {
    if (nonces.has(`${key} ${nonce}`)) return false;
    nonces.add(`${key} ${nonce}`);
    return true;
  }

  return {
    fetch,
    calls,
    /** The Admin adds the Radio showing `code`. */
    claim(code, name, list) {
      for (const r of radios.values()) {
        if (r.code === code) Object.assign(r, { state: "paired", name, list, code: null });
      }
    },
    setList(pub, list) {
      radios.get(pub).list = list;
    },
    remove(pub) {
      radios.get(pub).state = "removed";
    },
    radio: (pub) => radios.get(pub),
    /** Put the service's clock `ms` ahead of the Radio's. */
    skew(ms) {
      serviceSkew = ms;
    },
  };
}
