// The browser Radio's own Ed25519 key pair (RFC 0003, "The key pair" and "Platforms").
// The private half is a non-extractable CryptoKey: it signs, and nothing can read it out.
// It is kept in this browser's IndexedDB, which holds CryptoKeys as they are.
//
//   const store = idbStore();
//   const key = await radioKey(store);      // { privateKey, pub }: made the first time
//   const fresh = await newRadioKey(store); // after 410 removed: forget the old, make a new one

import { b64url } from "./talk-sign.js";

async function make() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
  // A public key can always be exported, whatever `extractable` says.
  const pub = b64url(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { privateKey: pair.privateKey, pub };
}

/** A new key pair, kept in place of any old one. */
export async function newRadioKey(store) {
  const key = await make();
  await store.set(key);
  return key;
}

/** The kept key pair, or a new one the first time. */
export async function radioKey(store) {
  const kept = await store.get();
  if (kept?.privateKey?.algorithm?.name === "Ed25519" && /^[A-Za-z0-9_-]{43}$/.test(kept.pub ?? "")) return kept;
  return newRadioKey(store);
}

/** The key's place in this browser: IndexedDB `popsradio-talk`, store `keys`, entry `radio`. */
export function idbStore(indexedDB = globalThis.indexedDB) {
  const open = () =>
    new Promise((resolve, reject) => {
      const req = indexedDB.open("popsradio-talk", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("keys");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  const run = async (mode, act) => {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("keys", mode);
        const req = act(tx.objectStore("keys"));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  };
  return {
    get: () => run("readonly", (s) => s.get("radio")),
    set: (v) => run("readwrite", (s) => s.put(v, "radio")),
  };
}
