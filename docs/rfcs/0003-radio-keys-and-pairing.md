# RFC 0003: Radio keys and pairing

Status: accepted; folded into the spec by #283
Issue: #201
Authors: Chris Barlow, Richard Fortune (drafted by Chris's agent)

## Summary

Each Radio makes its own Ed25519 key pair and keeps the private half on the Radio. It registers the public key with the Channel service and gets back a **Pairing code**: six characters, valid ten minutes, shown on its screen as text and as a QR code. An Admin enters the code in the Portal, names the Radio and ticks its Channels, which binds the key to the Account. The Radio polls until it is told it has been added. From then on it signs its requests to the service (the Channel list, joining, Transcripts) with that key, with a timestamp and a nonce against replay. A removed key is refused for good, and the Radio makes a new one. A Member notices only the pairing screen, once. The shared test token stays for now: this RFC records keys and uses them, and a later RFC makes them the only way in.

## Motivation

Today every Radio carries one shared test token, and any Radio with it can join any Channel under any name. The Portal (spec #200) needs to know which Radio is which, so an Admin can choose each Radio's name and Channels and so a Radio can fetch its own Channel list (RFC 0004). The decisions in #200, made in the Portal grilling on 4 December 2026, are:

- One Account for now, managed by a few Admins (whoever Cloudflare Access lets into `/portal`), with room for an Account per person later.
- Each Radio makes its own key pair. With no Channels, never added or once removed, a Radio shows its pairing screen. A removed Radio makes a new key.
- The Pairing code is six characters and a QR code carrying the same, valid ten minutes. It proves the Radio's key. An Admin enters it in the Portal and chooses the Radio's name and Channels.
- Keys are recorded now and enforced later. "Only Members can join", which retires the shared token, is a later step.

It meets:

- **R1s,** which today get their name and Channel from a settings screen and the token from `secrets.properties` at build time. After pairing, the Portal sets both, and a new R1 needs no build with a secret in it.
- **The ESP32 puck,** which today has its Channel, name and token compiled in through `menuconfig`.
- **Admins,** who get one place to see every Radio and to remove a lost one.

Browsers are not paired. A person will later sign in to talk.html through Cloudflare Access (#153, #200), which is not part of this RFC.

The spec's shortcuts appendix already says the shared token is replaced by "each Radio signs a challenge with its own key pair" (#153). This RFC is the Radio half of that.

## The change on the wire

### The key pair

**Algorithm.** A Radio's key pair is **Ed25519** ([RFC 8032]). The public key goes on the wire as its 32 raw bytes in base64url without padding ([RFC 4648] section 5), 43 characters. Signatures are 64 bytes, also base64url without padding, 86 characters. Where a field names the algorithm, its value is `Ed25519`, so that a later RFC can add another without changing the shape.

Why Ed25519 (the platforms are in "Platforms" below):

- **No per-signature randomness.** Ed25519 signatures are deterministic. ECDSA needs a fresh secret nonce for every signature, and a weak or repeated one gives the private key away. That matters most on the ESP32, the Radio we are least sure about.
- **One encoding.** A public key is 32 bytes and a signature 64 bytes, with nothing to parse. P-256 keys come compressed, uncompressed or in SPKI, and signatures as DER (Java, Android, mbedTLS) or as raw r‖s (WebCrypto), a known source of interoperability bugs.
- **Every Radio and the service can do it.** Cloudflare Workers, current browsers and libsodium on the ESP32 all sign and verify Ed25519. The R1 can always do it in software; whether its Keystore can do it in hardware is to be checked (open question 1).
- **The same curve family as sealing.** End-to-end sealing (#156) is planned with XChaCha20-Poly1305, which is usually paired with X25519 key agreement. Ed25519 and X25519 share a curve.

**Where it's kept.** The private key MUST stay on the Radio and SHOULD be non-exportable: in the platform's key store where there is one, otherwise in the Radio's encrypted storage. It is never sent anywhere, backed up, or shared between Radios. See "Platforms" for each Radio.

**A new key.** A Radio makes a key pair the first time it starts with none. It MUST make a new one, and forget the old, when:

- the service answers **410** (removed) to any request it signs (below); or
- a person resets the Radio to how it came (clearing the R1 app's data, or erasing the puck's storage), which loses the key anyway.

A Radio never reuses a removed key. The service refuses a removed key for good, so the Radio could not anyway.

### Signing a request

Every request a Radio signs carries four query parameters, **with `sig` last**:

| Parameter | Value |
|---|---|
| `key` | The Radio's public key: 43 characters of base64url |
| `ts` | When the Radio signed it, in milliseconds since 1970-01-01T00:00:00Z, as a decimal integer |
| `nonce` | 16 random bytes, base64url without padding: 22 characters. New for every request |
| `sig` | The Ed25519 signature of the signed text below: 86 characters of base64url. MUST be the last parameter, and appear once |

Query parameters, not headers, because a browser cannot set headers on a WebSocket, and the same rule then serves every request, the WebSocket join included (as the token does today).

**The signed text** is these five lines, joined by a single line feed (`%x0A`), with no line feed at the end, encoded as UTF-8:

~~~
overline-v1
<method>
<path>
<query>
<body hash>
~~~

| Line | Value |
|---|---|
| 1 | The literal `overline-v1`, so a signature made for Overline can't be passed off as anything else |
| 2 | The HTTP method in capitals: `GET`, `POST`. The WebSocket join is `GET` |
| 3 | The request path exactly as sent, percent-encoding and all, without the query: `/radio/channels` |
| 4 | The query exactly as sent, from after the `?` up to but not including `&sig=`. It includes `key`, `ts` and `nonce`, and any other parameters, such as `token` while it lasts |
| 5 | The SHA-256 of the request body, base64url without padding. For a request with no body (`GET`, the WebSocket join) it is the hash of no bytes: `47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU` |

Signing the query as sent, rather than a rebuilt and sorted one, leaves nothing to canonicalise: the service takes the raw query from the request line and cuts it at `&sig=`. A Radio MUST NOT add parameters after `sig`, and the service MUST refuse a request in which `sig` is not last or appears more than once.

**The service checks**, in this order, and answers the first that fails:

1. `key`, `ts`, `nonce` and `sig` are present and well formed, and `sig` is last and appears once: otherwise **400**.
2. The signature verifies over the signed text with `key`: otherwise **401** `bad signature`.
3. `ts` is within **5 minutes** of the service's clock, either way: otherwise **401** `clock`.
4. What the key is: see "Answers for an unknown or removed key". An unknown or removed key is answered here, except on `POST /radio/pair`, which registers an unknown key.
5. This `nonce` has not been seen with this `key` before (the service remembers each for 10 minutes, twice the window): otherwise **401** `replayed`.

The service remembers nonces only for keys it has registered, after the key check, so making keys costs nothing but doesn't let anyone fill its nonce memory. Registering is limited (see "Limits").

**Clocks.** A Radio needs the service's time to within 5 minutes, and the puck has no clock of its own. Every answer from the service carries an HTTP `Date` header ([RFC 9110] section 6.6.1). A Radio SHOULD keep the difference between its own clock and the last `Date` it saw, and sign with its own clock plus that difference. On **401** `clock`, it MUST take the difference from that answer's `Date` and retry once with a new `ts` and `nonce`.

**Example** (a test vector: the key is RFC 8032's test 1, secret key `9d61b19d…7f60`, so the signature is reproducible):

~~~
key   = 11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo
ts    = 1764792000000
nonce = AAECAwQFBgcICQoLDA0ODw     (bytes 00 01 … 0f)
~~~

Signed text, with each line feed shown as a line break:

~~~
overline-v1
GET
/radio/channels
key=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo&ts=1764792000000&nonce=AAECAwQFBgcICQoLDA0ODw
47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU
~~~

The request (one line; folded to fit):

~~~
GET /radio/channels?key=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo
    &ts=1764792000000&nonce=AAECAwQFBgcICQoLDA0ODw
    &sig=w-YQNopQEVxXJKB3DLP3U9W2cR7Ll32t8K_AAQn3HxX4G9cTpc20Tc4KEoBzcZhDcFivNT5S72M35ywTzh8OAA
~~~

**Which requests are signed.** A paired Radio signs every request it makes to the service:

| Request | Defined in |
|---|---|
| `POST /radio/pair` | Here, below |
| `GET /radio/channels` | RFC 0004 |
| The WebSocket join by reference, `/ref/<ref>/ws` | RFC 0004 |
| `POST /transcribe` and `GET /transcripts` with `ref=` | RFC 0004 |

While the shared token lasts, a signed request carries `token` as well, inside the signed query. The service checks the token as today and the signature as above; a request with a signature that fails is refused even if the token is right, so a Radio finds out about a broken key at once rather than on the day the token goes.

### Registering and getting a Pairing code

A Radio with no Channels, never added or once removed, shows its pairing screen. To fill it, it sends a signed request:

~~~
POST /radio/pair?key=…&ts=…&nonce=…&sig=…
Content-Type: application/json

{"alg":"Ed25519","model":"R1"}
~~~

| Field | Type | Meaning |
|---|---|---|
| `alg` | string | `Ed25519`. Anything else gets **400** |
| `model` | string, optional | What kind of Radio this is, 1 to 32 characters, such as `R1` or `puck`, shown to the Admin in the Portal so they know what they are adding. Not trusted for anything |

Signing the registration proves the Radio holds the private key, so no one can register a key that isn't theirs. The token is not needed (open question 4).

**The answers.** The service registers a key it hasn't seen, and answers by the key's state:

Waiting for an Admin (a key not yet added, or a paired Radio with no Channels):

~~~ json
{"state":"waiting","code":"K7P2XM","expires":1764792600000,
 "qr":"https://popsradio.chrisbarlow.nz/portal/add?code=K7P2XM"}
~~~

Added, with at least one Channel:

~~~ json
{"state":"paired","name":"Kitchen R1"}
~~~

| Field | Type | Meaning |
|---|---|---|
| `state` | string | `waiting` or `paired` |
| `code` | string | The Pairing code: six characters from the alphabet below |
| `expires` | integer | When the code stops working, in milliseconds since 1970 |
| `qr` | string | What the QR code carries. The Radio encodes it as given and needs to know nothing about the Portal |
| `name` | string | The Radio's name, as the Admin chose it |

| Status | Meaning |
|---|---|
| 200 | One of the answers above |
| 400 | Bad body, or a signature parameter missing or malformed |
| 401 | `bad signature`, `clock` or `replayed`, as in "Signing a request" |
| 410 | `removed`: this key was removed. Make a new one and register that |
| 429 | Too many: see "Limits". Carries `Retry-After` |

Error answers on `/radio/*` are JSON, `{"error":"removed"}`.

**One code at a time.** While a key's code is live, asking again gives the same code and `expires`, so the Radio can poll without its screen changing. Once it has expired, the next request gives a new code. A code is used once: claiming it ends it.

**The Pairing code.** Six characters drawn uniformly at random from this alphabet of 30, which leaves out the look-alikes `0 O 1 I L` and `U`:

~~~
2 3 4 5 6 7 8 9 A B C D E F G H J K M N P Q R S T V W X Y Z
~~~

~~~ abnf
pairing-code = 6code-char
code-char    = %x32-39 / %x41-48 / %x4A-4B / %x4D-4E / %x50-54 / %x56-5A
               ; 2-9, A-H, J, K, M, N, P-T, V-Z
~~~

The service makes sure no two live codes are the same. A Radio SHOULD show it as two groups of three, `K7P 2XM`. The Portal SHOULD accept it in either case and with spaces or a hyphen anywhere, and refuse a character outside the alphabet with "check the code" rather than guess. 30⁶ is about 7 × 10⁸ codes; the code needs to be hard to mistype, not hard to guess, since only an Admin who got through Cloudflare Access can claim one.

**Expiry.** A code lasts **10 minutes**. A waiting key is forgotten an hour after its last code expired; a Radio that comes back after that is simply registered again, so forgetting it costs nothing.

**Limits.** Registering needs no secret, so the service limits it:

- at most 10 new keys an hour from one IP address;
- at most 100 waiting keys at once for the service;
- at most one `/radio/pair` every 2 seconds per key, so a Radio polling every 5 seconds never meets it.

Over the limit on new keys or on requests per key, the service answers **429** with `Retry-After` in seconds.

**When the waiting keys are full,** a new key still registers: the service forgets the waiting key registered longest ago to make room, and that Radio is registered again with a new code on its next poll. So someone filling the waiting list can delay a real Radio's code by a poll, but can't stop pairing. The Portal also lets an Admin forget every waiting key at once.

### The Admin's claim

The claim is between the Portal and the service, behind Cloudflare Access. It is Pop's Radio's own API, not Overline, and is set by the Portal tickets; it is here so the whole flow can be read in one place.

1. The Admin enters the code, or scans the QR with a phone and lands on the Portal's add page with the code filled in.
2. The Portal shows what the code belongs to: a new Radio and its `model`, or, for a paired Radio with no Channels, that Radio's name.
3. The Admin types the Radio's name (1 to 32 characters, no control characters, as a Member name) and ticks its Channels, in order.
4. The service binds the key to the Admin's Account, with the name and the Channels, ends the code, and records which Admin added it and when. For a paired Radio with no Channels, it updates that Radio rather than adding another.

Informative sketch: `POST /portal/api/radios {"code","name","channels":[ref, …]}` gives 201 and the Radio; 404 for an unknown or expired code; 409 for a name already used by a Radio in the Account. `DELETE /portal/api/radios/<radio ref>` removes a Radio. The Portal names Radios by their own opaque reference, never by key.

A Radio's record: an opaque reference, its public key and `alg`, its Account, its name, its Channels in order, its state (`waiting`, `paired` or `removed`), and when and by whom it was added.

### How the Radio learns it was added

**It polls.** While its pairing screen is up, a Radio sends `POST /radio/pair` every **5 seconds**, signed afresh each time. When the answer is `paired`, it fetches its Channel list (RFC 0004) and goes to the first Channel. Polling costs at most 120 small requests per ten-minute code, and an Admin takes longer than 5 seconds to type a name and tick Channels, so nobody waits on the poll. A socket is considered in Alternatives and open question 3.

A Radio SHOULD stop polling when the person leaves the pairing screen, and while its screen is off, and poll once as it comes back.

### Answers for an unknown or removed key

After the signature and clock checks pass, the service answers by the key's state, before it checks the nonce. This applies to every signed request except `POST /radio/pair`, which registers an unknown key instead:

| Key | Status | Body | What the Radio does |
|---|---|---|---|
| Unknown (never registered, or a waiting key forgotten) | **403** | `not paired` | Shows its pairing screen: `POST /radio/pair` |
| Waiting (registered, not yet claimed) | **403** | `not paired` | The same |
| Paired | As the request | | |
| Removed | **410** | `removed` | Forgets its key, makes a new one, shows its pairing screen |

The body is JSON (`{"error":"not paired"}`) on `/radio/*`, and a plain-text line on the WebSocket join and `/transcribe`, as their other refusals are today. 410 Gone is "this key is gone for good", which is exactly what the Radio must act on. An R1 and the puck can read the status of a refused WebSocket handshake; a browser can't, but browsers don't pair.

**Removal.** When an Admin removes a Radio, the service marks its key removed and keeps that mark for good (a key and a date, a few dozen bytes). It SHOULD close the Radio's open connections; when the Radio reconnects it gets 410 and starts again with a new key.

## Compatibility and version

**Nothing changes for a Radio that doesn't sign.** The name URL, `/transcribe` and `/transcripts` take the token exactly as today. Today's R1s, talk.html and the puck keep working, unpaired, until each is updated. The move for each paired Radio is in RFC 0004.

**No version bump.** This RFC adds two endpoints under `/radio/`, four query parameters that only a signing Radio sends, and refusals (403, 410) that only a signing Radio can meet. Nothing on an open connection changes: no message, field or Frame. The Versioning rule in the spec says any change to the wire bumps the version, with exceptions for a new control message and a new codec. Both exceptions rest on the same idea, that a Radio which doesn't know the addition never meets it, and that holds here too. RFC 0004 sets out the reasoning in full and proposes a third exception for new endpoints and parameters; whichever of 0003 and 0004 is folded in first adds it. If that exception is turned down, this RFC and 0004 together are `overline.v2`.

**The shared token.** Stays, as #200 decided, and its row in the shortcuts appendix changes from "each Radio signs a challenge with its own key pair" to "each Radio signs its requests with its own key pair (RFC 0003); only a Member of a Channel may join it". Retiring the token is a later RFC, which also settles talk.html's sign-in through Cloudflare Access.

**Sender ids.** Still handed out by the service per connection. Fixing them to a Radio's key, which sealing needs (#156), is for that RFC; this one gives it the key.

## Platforms

| Radio or service | Make and keep the key | Checked |
|---|---|---|
| Channel service (Cloudflare Workers) | Verifies with WebCrypto: `crypto.subtle.importKey("raw", key, "Ed25519", false, ["verify"])`, then `verify("Ed25519", …)`. Radios and nonces live in the Account's Durable Object, or one Durable Object per Radio as the service design has it; that is the service ticket's choice | Workers' WebCrypto lists Ed25519. To prove in the service ticket's tests against `wrangler dev` |
| R1 (Android 14, API 34; app `minSdk` 29) | Android Keystore, non-exportable, if the R1's KeyMint supports Ed25519: `KeyPairGenerator.getInstance("EC", "AndroidKeyStore")` with `ECGenParameterSpec("ed25519")`, which needs API 33 and KeyMint 2. Otherwise a software Ed25519 key (Tink, or BouncyCastle) kept in app-private storage, encrypted with an AES key that lives in the Keystore. Clearing the app's data loses it, which is a reset | **Not checked on an R1**: the R1 runs a LineageOS GSI over rabbitOS's vendor KeyMint, whose version we don't know. Check with `adb shell pm list features \| grep hardware_keystore` (200 or more is KeyMint 2) and by making a test key. Open question 1 |
| iPhone (iOS 17 and later) | CryptoKit's `Curve25519.Signing.PrivateKey`, a software key, because the Secure Enclave holds only P-256 keys. Its 32-byte seed is kept in the Keychain as a generic password, as Apple's "Storing CryptoKit Keys in the Keychain" does, with `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, not synchronizable, in the data protection Keychain: never synced to iCloud Keychain or restored to another phone, and readable while the phone is locked, so a Push to Talk wake can sign its join. Not hardware-bound, so it meets the SHOULD (non-exportable) as the R1's software fallback does. Deleting the app loses it, which is a reset. CryptoKit's Ed25519 signatures are randomised, so they verify but don't match RFC 8032's bytes | `swift test` on macOS and Linux checks the spec's vector by signed text and verification (#306); a simulator test checks the Keychain item's access class and that the key survives a restart. Added 5 December 2026, from #306, accepted by Chris |
| Phones later (`minSdk` 29) | Below API 33 the Keystore has no Ed25519, so the same software fallback | Same code path as the R1 fallback |
| Browser | `crypto.subtle.generateKey("Ed25519", false, ["sign","verify"])`: a non-extractable `CryptoKey`, kept in IndexedDB | Chrome and Edge 137+, Firefox 129+, Safari 17+. Browsers don't pair in v1; noted so a later browser Radio can |
| ESP32-S3 puck (ESP-IDF 5.5) | mbedTLS has no Ed25519, so libsodium from Espressif's component registry (`crypto_sign_keypair`, `crypto_sign_detached`), or a small library such as Monocypher. Seeded from the hardware random number generator (`esp_fill_random`, with Wi-Fi or Bluetooth on, or the bootloader's entropy source). Kept in NVS. NVS encryption keyed from an eFuse HMAC key would protect it, but burning an eFuse can't be undone, so the hack day puck keeps it in plain NVS, marked `TEMPORARY(hack day):` | Not built yet. Richard confirmed plain NVS for the hack day puck (#201). The S3's Digital Signature peripheral is RSA only, so it doesn't help here |

No platform blocks Ed25519. If the R1's Keystore can't do it, the R1 uses the software fallback (open question 1).

## Tests

| Lane | Pairs | Signs | Refused |
|---|---|---|---|
| service | `POST /radio/pair` registers a new key and answers `waiting` with a code from the alphabet; asking again gives the same code; after expiry a new one; claimed through the Portal API, the next answer is `paired` with the name | The test vector above verifies; `/radio/channels` answers 200 for a paired key | Wrong signature 401 `bad signature`; `ts` 6 minutes off 401 `clock` with a `Date` header; the same nonce twice 401 `replayed`; `sig` not last 400; unknown key 403 `not paired`; removed key 410 on every signed route, `/radio/pair` included; the 11th new key in an hour from one address 429; with 100 keys waiting, a new key registers and the oldest waiting key is forgotten; a replayed request from an unknown key gets 403 and its nonce isn't kept |
| R1 | Shows the code and QR, polls, and goes to its first Channel when an Admin adds it | JVM test: the signed text and signature match the test vector | On 410 it makes a new key and shows the pairing screen; on 401 `clock` it takes the offset from `Date` and retries once |
| puck | The same, on its round screen | The test vector, on the device | On 410 a new key |
| C core, if signing goes there | | The test vector | |

## Security and privacy

- **The private key never leaves the Radio.** The service holds only public keys, so a copy of its storage lets no one pose as a Radio.
- **A Pairing code is not a secret worth stealing.** Claiming one needs an Admin's Cloudflare Access sign-in. Someone who reads a code off a screen can do nothing with it. Someone who registers their own key gets a code that only an Admin can claim; the risk is an Admin adding a Radio they don't recognise, which the Portal's `model` and "registered 2 minutes ago" help with, and the Admin can remove it after.
- **What the service learns at registration:** a public key, a `model` string, the IP address (for the limit, not kept), and the time. A waiting key is forgotten after an hour.
- **Replay.** A signed request can't be replayed after 5 minutes (`ts`), or within them (`nonce`). The signature covers the method, path, query and body, so it can't be moved to another request. It doesn't cover the host: a key is registered with one service only, and `overline-v1` keeps it from being used for anything but Overline.
- **The signature is in the URL,** as the token is today, so it may be logged. A logged signature is useless after 5 minutes and is already used within them. The token is worse, and goes later.
- **A removed key stays refused for good,** so a lost or stolen Radio, once removed, can't come back with its old key. It could register a new key, which an Admin would have to add.
- **Keys and identity.** A public key is a stable identifier for a Radio. It is sent only to the Account's own service and shown to no other Member: Members still see each other only by name.
- **Not covered yet:** a stolen Radio that hasn't been removed is still that Radio. Removing it in the Portal is the answer, and in v1 the shared token still lets anyone with it join by name.

## Alternatives

- **ECDSA P-256.** Hardware-backed in every Android Keystore since API 23 and every browser for years, so it would need no fallback anywhere. But it needs good randomness for every signature, and its encodings differ by platform (DER from Java and mbedTLS, raw from WebCrypto). Rejected as the default; the fallback if the R1 check goes badly and we'd rather have hardware keys everywhere (open question 1).
- **A challenge from the service** (the shortcuts appendix's wording): the Radio asks for a single-use challenge, then signs it. No clock is needed, but every signed request takes an extra round trip, the WebSocket join included, and the service must remember challenges handed out as well as used. With the `Date` header giving every Radio the service's clock for free, a timestamp and a nonce do the same job in one trip. Open question 2.
- **A session token after one signed sign-in:** the Radio signs once and gets a bearer token for an hour. Fewer signatures, but a bearer token in a URL is the problem we are replacing, now with an expiry. Rejected.
- **HTTP Message Signatures ([RFC 9421]).** The standard way, with headers and a structured signature base. Browsers can't set headers on a WebSocket, and its canonicalisation is a lot for an ESP32. Our five-line text does the same job for our few requests. Worth a look if Overline goes to other services.
- **A socket to learn it was added:** the Radio opens a WebSocket while pairing and the service pushes `paired`. Instant, and cheap with hibernation, but another endpoint, another reconnect loop on every Radio, and a pairing state in a Durable Object, to save at most 5 seconds. Open question 3.
- **A longer code** (8 characters) or **digits only** (6 digits, 10⁶). Longer is harder to type on a phone for no gain, since only Admins can claim; digits only would be easier on a phone keypad but closer to guessable if claiming ever opened up. Six from 30 is the middle.
- **The Radio shows a code it made itself** (from its key) and the Admin types it, with no registration call. Saves a request, but the service could not show the Admin what the code belongs to, check it is live, or rate-limit anything. Rejected.

## Open questions for Chris and Richard

1. **Ed25519, or P-256 everywhere?** Hinges on whether the R1's Keystore does Ed25519. *Recommendation:* Ed25519. Check the R1 (`hardware_keystore` ≥ 200 and a test key) before accepting. If it can't, the R1 uses the software key wrapped by a Keystore AES key, rather than everyone moving to P-256.
2. **Timestamp and nonce, or a challenge round trip?** *Recommendation:* timestamp and nonce, with the clock taken from `Date`, as written.
3. **Polling, or a socket, for "you've been added"?** *Recommendation:* poll every 5 seconds, as written.
4. **Does `POST /radio/pair` need the shared token while it lasts?** It would keep strangers from filling the waiting list, but a new Radio would then need the secret built in, which is what pairing is meant to end. *Recommendation:* no token; the limits above.
5. **Can a Radio remove itself** (a signed `DELETE /radio`, for a person resetting it), so its old record doesn't linger in the Portal? *Recommendation:* not in v1; the Admin removes the old record, and the Portal can offer "this replaces R1 A" when a new code arrives with the same name.
6. **What the QR carries.** *Recommendation:* the Portal's add URL with the code, given by the service in `qr`, so a phone camera opens the Portal with the code filled in. The alternative is the bare code, which needs the Portal to have a scanner.

## Decision

Accepted on 5 December 2026 by Chris Barlow and Richard Fortune.

Changed from the draft after review (#201): the service checks the key before the nonce and remembers nonces only for registered keys; `sig` appears once; the per-key limit on `/radio/pair` is one every 2 seconds, below the 5-second poll; a full waiting list forgets its oldest key rather than refusing new ones; the hack day puck keeps its key in plain NVS.

The open questions, each settled as recommended:

1. Ed25519. If the R1's Keystore can't make an Ed25519 key, the R1 uses the software key wrapped by a Keystore AES key. The check on an R1 decides only which of the two the R1 uses, not the wire.
2. A timestamp and nonce, with the clock taken from `Date`.
3. Polling every 5 seconds.
4. `POST /radio/pair` takes no token; the limits above protect it.
5. A Radio can't remove itself in v1.
6. The QR carries the Portal's add URL with the code, as the service gives it in `qr`.

Clarified when folded in, 5 December 2026, by Chris Barlow (#283, #290):

- The shared token rides only on the requests that took it before: the WebSocket join, `/transcribe` and `/transcripts`. `GET /radio/channels` takes no token, as `POST /radio/pair` doesn't: the signature is enough. The examples above were right; "a signed request carries `token` as well" means a signed request to one of those three.
- Error texts are in sentence case everywhere, as the service's other errors are: `Not paired`, `Removed`, `Bad signature`, `Clock`, `Replayed`.
- On `/transcribe` and `/transcripts` an error body is JSON, `{"error":"Not paired"}`, as their other refusals already are; `/transcripts` answers exactly as `/transcribe` does. Only the WebSocket join answers with a plain-text line.

[RFC 8032]: https://www.rfc-editor.org/rfc/rfc8032
[RFC 4648]: https://www.rfc-editor.org/rfc/rfc4648
[RFC 9110]: https://www.rfc-editor.org/rfc/rfc9110
[RFC 9421]: https://www.rfc-editor.org/rfc/rfc9421
