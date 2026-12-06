// The browser Radio's own key pair (RFC 0003, "The key pair"). Run: node --test talk/talk-key.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { radioKey, newRadioKey } from "./talk-key.js";
import { signUrl } from "./talk-sign.js";

/** A stand-in for IndexedDB: one value, kept as the structured clone a browser keeps. */
function memoryStore() {
  let kept;
  return { get: async () => kept, set: async (v) => { kept = structuredClone(v); }, peek: () => kept };
}

test("the first start makes an Ed25519 key pair whose private half can't be exported", async () => {
  const store = memoryStore();
  const key = await radioKey(store);
  assert.match(key.pub, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(key.privateKey.algorithm.name, "Ed25519");
  assert.equal(key.privateKey.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("pkcs8", key.privateKey));
  assert.ok(store.peek(), "kept in the store");
});

test("the next start uses the kept key, not a new one", async () => {
  const store = memoryStore();
  const first = await radioKey(store);
  const again = await radioKey(store);
  assert.equal(again.pub, first.pub);
});

test("the kept key signs requests the public key verifies", async () => {
  const store = memoryStore();
  await radioKey(store);
  const key = await radioKey(store); // read back from the store
  const url = await signUrl(key, "GET", "http://localhost/radio/channels");
  const [signed, sig] = url.split("?")[1].split("&sig=");
  const text = ["overline-v1", "GET", "/radio/channels", signed, "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU"].join("\n");
  const pub = await crypto.subtle.importKey("raw", Buffer.from(key.pub, "base64url"), { name: "Ed25519" }, false, ["verify"]);
  assert.ok(await crypto.subtle.verify({ name: "Ed25519" }, pub, Buffer.from(sig, "base64url"), new TextEncoder().encode(text)));
});

test("a removed Radio makes a new key and forgets the old", async () => {
  const store = memoryStore();
  const old = await radioKey(store);
  const made = await newRadioKey(store);
  assert.notEqual(made.pub, old.pub);
  assert.equal((await radioKey(store)).pub, made.pub);
});

test("a kept value that isn't a key pair is replaced by a new key", async () => {
  const store = memoryStore();
  await store.set({ junk: true });
  const key = await radioKey(store);
  assert.match(key.pub, /^[A-Za-z0-9_-]{43}$/);
});
