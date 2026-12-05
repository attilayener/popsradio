// The scripted Radio for pairing (#206, RFC 0003): a Radio with its own Ed25519 key,
// which signs its requests and pairs through POST /radio/pair. The smoke checks use it,
// and run on its own it pairs with a real Portal:
//
//   node test/pair-radio.mjs [model]      # BASE as for the other laptop tools
//
// It prints its Pairing code, polls every 5 seconds as a Radio does, and ends when an
// Admin has added it, printing the name they chose. Each run is a new key, a new Radio.
//
// As a module:
//
//   const radio = await testRadio({ base });          // or { seed } for a fixed key
//   const { status, body } = await radio.pair("R1");  // a signed POST /radio/pair
//   radio.signUrl(method, url, body)                  // the URL with key, ts, nonce and sig

import { createPrivateKey, createPublicKey, randomBytes, webcrypto } from "node:crypto";

// PKCS #8 for an Ed25519 key is this prefix and the 32-byte seed (RFC 8410).
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

const b64url = (bytes) => Buffer.from(bytes).toString("base64url");

/** A Radio with its own key. `seed`: 32 bytes for a fixed key, or a new one each time. */
// `ip`: sent as CF-Connecting-IP, so a local run can stand in for many addresses. Only
// `wrangler dev` takes it from the client; Cloudflare sets it from the real address.
export async function testRadio({ seed = randomBytes(32), base = process.env.BASE ?? "http://127.0.0.1:8787", ip } = {}) {
  const der = Buffer.concat([PKCS8_PREFIX, seed]);
  const key = createPublicKey(createPrivateKey({ key: der, format: "der", type: "pkcs8" })).export({ format: "jwk" }).x;
  const signer = await webcrypto.subtle.importKey("pkcs8", der, { name: "Ed25519" }, false, ["sign"]);
  let offset = 0; // the service's clock minus ours, from the last Date header (RFC 0003, "Clocks")

  /** The URL with key, ts, nonce and sig added, sig last. `extra` fixes ts and nonce, for the test vector. */
  async function signUrl(method, url, body = "", { ts = Date.now() + offset, nonce = randomBytes(16), query = "" } = {}) {
    const u = new URL(url);
    const signedQuery = `${query ? `${query}&` : ""}key=${key}&ts=${ts}&nonce=${b64url(nonce)}`;
    const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body; // a string, or the bytes themselves (a WAV)
    const hash = b64url(await webcrypto.subtle.digest("SHA-256", bytes));
    const text = ["overline-v1", method, u.pathname, signedQuery, hash].join("\n");
    const sig = b64url(await webcrypto.subtle.sign({ name: "Ed25519" }, signer, new TextEncoder().encode(text)));
    return `${u.origin}${u.pathname}?${signedQuery}&sig=${sig}`;
  }

  /** A signed request. On 401 clock it takes the service's time from Date and tries once more, as a Radio must. */
  async function request(method, path, body, opts = {}) {
    const text = body === undefined ? "" : JSON.stringify(body);
    for (let attempt = 0; ; attempt++) {
      const url = await signUrl(method, base + path, text, opts);
      const headers = { ...(body !== undefined && { "Content-Type": "application/json" }), ...(ip && { "CF-Connecting-IP": ip }) };
      const res = await fetch(url, { method, headers, body: body === undefined ? undefined : text });
      const date = Date.parse(res.headers.get("date") ?? "");
      if (!Number.isNaN(date)) offset = date - Date.now();
      const answer = { status: res.status, body: await res.json().catch(() => null), headers: res.headers, url };
      if (answer.status === 401 && answer.body?.error === "clock" && attempt === 0 && opts.ts === undefined) continue;
      return answer;
    }
  }

  return {
    key,
    signUrl,
    request,
    /** POST /radio/pair, as a Radio's pairing screen sends it. */
    pair: (model) => request("POST", "/radio/pair", { alg: "Ed25519", ...(model && { model }) }),
    /** Pretend our clock is wrong by `ms`, to meet 401 clock. */
    skew(ms) {
      offset += ms;
    },
  };
}

// Run on its own: pair with the Portal, as a Radio's pairing screen would.
if (import.meta.url === `file://${process.argv[1]}`) {
  const radio = await testRadio();
  console.log(`A new Radio, key ${radio.key}`);
  let shown = "";
  for (;;) {
    const { status, body, headers } = await radio.pair(process.argv[2] ?? "laptop");
    if (status === 200 && body.state === "paired") {
      console.log(`Added as "${body.name}".`);
      break;
    }
    if (status === 200 && body.code !== shown) {
      shown = body.code;
      console.log(`Pairing code ${body.code.slice(0, 3)} ${body.code.slice(3)}, until ${new Date(body.expires).toLocaleTimeString()}. QR: ${body.qr}`);
    } else if (status !== 200) {
      console.log(`${status} ${JSON.stringify(body)}`);
      if (status !== 429) process.exit(1);
      await new Promise((r) => setTimeout(r, Number(headers.get("retry-after") ?? 5) * 1000));
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
}
