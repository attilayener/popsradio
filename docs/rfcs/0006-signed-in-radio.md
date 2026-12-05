# RFC 0006: A signed-in Person's Radio

Status: accepted; folded into the spec by #PRNUM
Issue: #317
Authors: Chris Barlow (drafted by Chris's agent)

## Summary

A Radio that a Person can sign in on (talk.html, the iOS app, a later Android app) gets a second way in beside the Pairing code. It sends one new signed request, `POST /radio/sign-in`, with its own Radio key as RFC 0003 says, to a URL that the sign-in provider stands in front of. The provider (Cloudflare Access for now) hands the service a signed token naming the Person, and the service binds the Radio's key to that Person in one of their Accounts, with no Pairing code and no Admin. From then on the Radio is a paired Radio like any other: it fetches `/radio/channels`, joins by reference and hears `channels`, exactly as RFC 0004 says. Its list is the Person's Channels and follows them live. A second new signed request, `POST /radio/sign-out`, removes the Radio, which then makes a new key. Removing the Person removes their Radios in that Account, which answer **410** `Removed` as RFC 0003 says. Both endpoints are new, nothing an existing Radio sends gets a different answer, and nothing on a connection changes, so this stays `overline.v1` under the third Versioning exception. The R1 and the puck never sign in and see no change.

## Motivation

Today a Radio gets its Channels only through an Admin: it shows a Pairing code, an Owner or Admin types it into the Portal, chooses a name and ticks Channels (RFC 0003). That suits an R1 on a kitchen bench. It doesn't suit a Person with a phone and a laptop who has already been given Channels in the Portal (#338, by email or by Invite): they want to sign in once and see them, on each Radio they use, and they want a Channel an Admin gives them later to turn up on all of those Radios. Spec #313 asks for exactly that:

> A person signs in once on talk.html or the iOS app and sees all the Channels an Admin has given them. Signing in on a second browser or phone gives that Radio the same Channels. When an Admin gives the person a new Channel, or takes one away, every Radio they're signed in on follows.

Chris decided spec #313's two wire questions in the tenancy grilling (5 December 2026), and this RFC records them:

- **Decision 2: the Radio follows the Person's Channels live.** Its list is the Person's Channels, and a change to them sends `channels` to every one of the Person's Radios. It is not a copy taken at sign-in.
- **Decision 3: sign-in skips the Pairing code.** The Radio proves the Person's sign-in together with its own key, and the service adds it straight away. The Admin already chose to trust the Person when they gave them Channels.

Spec #327 and ADR 0002 settled the rest that this builds on: a **Person** can be in several Accounts; one identity seam turns a request into a Person, a Steward, a Radio or nobody; Cloudflare Access is the sign-in for now, opened to any email, and the seam is where it gets replaced later; removing a Person removes their Radios in that Account only (#339). The service side is already built without a route: PR #360's `signIn(env, {key, who, account, name, model})` and `signOut(env, key)` in `service/src/sign-in.ts`. This RFC is the wire that calls them.

It meets:

- **talk.html in a browser,** served from `popsradio.chrisbarlow.nz` (GitHub Pages), whose Radio requests go to `pops-api.chrisbarlow.nz` (the Channel service) and which already pairs with its own WebCrypto key (#284).
- **The iOS app (#293) and a later Android app,** which hold their key in the platform's key store and can open a system browser sheet for a sign-in.
- **Not the R1 or the puck.** Neither has a browser or a keyboard to sign in with, and the Pairing code already does what a device sign-in code would. They pair as they do now (spec #313, Out of scope).

## The change on the wire

### Two hosts, and what each one sees

Every Overline endpoint so far is on the **service host**. Sign-in adds a **sign-in URL**: the URL of `POST /radio/sign-in`, which the sign-in provider stands in front of. A Radio is configured with it as it is with the service host. For Pop's Radio it is on the site's own host:

~~~
https://popsradio.chrisbarlow.nz/radio/sign-in
~~~

routed to the Channel service as `/portal/api/*` already is (#204), and covered by a Cloudflare Access application of its own (#319). Putting it on the site's host means talk.html calls it **same-origin**: the browser sends its Access cookie with no CORS and no third-party cookie, and Access turns that cookie into the token the service checks. Every other request the Radio makes, `/radio/sign-out` included, stays on the service host, `pops-api.chrisbarlow.nz`, exactly as today.

The signed text (RFC 0003) covers the path, not the host, so the same signature rules apply on either host. `POST /radio/sign-in` sent to the service host directly reaches the Worker with no provider in front, so it carries no token and is refused 401: the service never trusts the path, only the token (as `src/access.ts` does for the Portal).

### The sign-in proof

The service learns the Person only through its identity seam (ADR 0002): **a signed token from a trusted issuer, for the sign-in audience, naming the Person by email.** On this deployment that is Cloudflare Access's `Cf-Access-Jwt-Assertion` header, an RS256 JWT whose `iss` is the team domain and whose `aud` is the sign-in application's audience tag. It is checked as `src/access.ts` checks the Portal's, against a new variable beside `ACCESS_AUD` (#319). A token for the Portal's audience is refused here, and the other way round.

**How a Radio gets the proof is the provider's business, not Overline's.** Overline says only that the request to the sign-in URL reaches the service carrying it. On this deployment:

- **A browser** (talk.html) navigates the page, top level, to a sign-in page on the site that the same Access application covers. Access asks for the Person's email and a one-time PIN (or Google, or Apple, as #319 sets up), sets its `CF_Authorization` cookie for the site, and lets the page through, which sends the browser back to talk.html. talk.html then calls `POST /radio/sign-in` same-origin. The browser sends the cookie; Access adds `Cf-Access-Jwt-Assertion` on the way to the Worker. The page's script never sees either.
- **A native app** runs Access's **Managed OAuth** on the sign-in application: an OAuth 2.0 authorization-code flow in the system's browser sheet (`ASWebAuthenticationSession` on iOS, Custom Tabs on Android), with its private-use redirect URI registered exactly. It gets an opaque access token, and sends it to the sign-in URL as `Authorization: Bearer <token>`. Access checks it and adds the same `Cf-Access-Jwt-Assertion`. #319 confirms the header Access reads and whether PKCE is required; if Access wants something other than `Authorization: Bearer`, only the app changes, not the service.

**When the provider is replaced** (ADR 0002: our own sign-in, or a hosted OIDC provider), nothing stands in front of the sign-in URL. A Radio then sends the provider's token itself, as `Authorization: Bearer <token>`, and the identity seam checks it. That is the same header a native app sends today, so a native Radio does not change; a browser gets its token from the new provider's flow instead of a cookie. The endpoint, its body and its answers stay as below.

### POST /radio/sign-in

A signed request (RFC 0003), method `POST`, to the sign-in URL. It carries no shared test token.

~~~
POST /radio/sign-in?key=<key>&ts=<ts>&nonce=<nonce>&sig=<sig> HTTP/1.1
Host: popsradio.chrisbarlow.nz
Origin: https://popsradio.chrisbarlow.nz
Content-Type: application/json
Cookie: CF_Authorization=...

{"alg":"Ed25519","model":"browser","name":"Pat's laptop"}
~~~

From a native app, the `Origin` and `Cookie` lines are replaced by `Authorization: Bearer <token>`.

| Field | Type | Meaning |
|---|---|---|
| `alg` | string | `Ed25519`. Anything else gets **400** |
| `model` | string, optional | What kind of Radio this is, 1 to 32 characters, such as `browser`, `iPhone` or `Android`, shown to the Person and their Admins. Not trusted for anything, as in `/radio/pair` |
| `name` | string, optional | The name the Radio asks for, which Members will see and hear: 1 to 32 characters, no control characters, as an Admin's name for a Radio. Absent, the service chooses one (below) |
| `account` | string, optional | The Account to sign in to, as a `choose` answer gave it. Absent, the service uses the Person's only Account, or answers `choose` |
{: title="/radio/sign-in request"}

**The key may be new.** RFC 0003's check step 4 ("the key is paired") does not apply here, as it does not to `/radio/pair`: `/radio/sign-in` accepts a key the service has never seen, and a key that is waiting with a Pairing code, whose code then goes. The nonce check (step 5) covers the key from this request on. A key that is already paired, or removed, is refused (below).

**Signed in.** The service binds the key to the Person in the Account, links the Radio to the Person (as PR #360's `signIn` does), and writes one `signed in Radio` entry in the Account's record of changes, by the Person:

~~~ json
{"state":"signed-in","radio":"Pat's laptop","person":"pat@example.com",
 "account":{"id":"a7c41f0e","name":"The Barlows"}}
~~~

**Signing in again** with the same key, for the same Person and Account, gives the same answer and writes nothing. A Radio that lost the answer just asks again.

**Several Accounts.** If the Person is in more than one Account and `account` is absent, the service binds nothing, writes nothing, and answers:

~~~ json
{"state":"choose","accounts":[{"id":"a7c41f0e","name":"The Barlows"},
                              {"id":"5d02b9c3","name":"Harbour Running Club"}]}
~~~

The Radio shows the names, and sends the request again, signed afresh, with the chosen `id` in `account`. A Radio acts for exactly one Account (CONTEXT.md), so a Person who wants a Radio in each of two Accounts signs in on two Radios. Moving a signed-in Radio to another Account is signing out and signing in again.

| Field | Type | Meaning |
|---|---|---|
| `state` | string | `signed-in` or `choose` |
| `radio` | string | The Radio's name: the Member name it joins with, as `radio` in `/radio/channels` |
| `person` | string | The Person the Radio now follows, by the email they signed in with, for the Radio to show ("Signed in as …") |
| `account` | object | The Account the Radio is now in: its `id` and `name` |
| `accounts` | array of `{"id":string,"name":string}` | With `choose`: the Person's Accounts, in the order the Portal lists them |
| `id` | string | An Account's id: opaque, like a reference. A Radio stores and sends it as given |
{: title="/radio/sign-in answer"}

**Its name.** When the request carries `name`, the service uses it, or refuses it if another Radio in the Account already has it. When it doesn't, the service chooses a free one from the Person's name as the Account shows it and the `model`, such as `Pat's iPhone`, adding ` 2`, ` 3` until it is free. It never builds a name from the Person's email, because every Member on a Channel hears it. A Person or an Admin can rename the Radio in the Portal later, as any Radio.

**Then.** The Radio fetches `/radio/channels` from the service host (RFC 0004), joins the first Channel by reference, and from here on is a paired Radio.

| Status | Body | When | What the Radio does |
|---|---|---|---|
| 200 | `signed-in` or `choose` | Above | Above |
| 400 | | A bad body or `alg`, or a signature parameter missing or malformed | Its own fault: log it |
| 400 | `Bad name` | `name` is empty, too long or has control characters | Asks the person for another name |
| 401 | `Bad signature`, `Clock`, `Replayed` | As RFC 0003 | As RFC 0003 |
| 401 | `Not signed in` | No token, or one that fails: wrong issuer or audience, expired, not yet valid, bad signature, or too old (Security) | Starts the provider's sign-in again |
| 403 | `Not in an Account` | A good token, but the Person is in no Account | Shows "Ask an Admin to add you", with the email |
| 403 | `Bad origin` | An `Origin` header that isn't the site's (Security) | Nothing: a Radio on the site never gets it |
| 404 | `No such Account` | `account` names an Account the Person isn't in, whether or not it exists | Signs in again without `account` |
| 409 | `Already paired` | The key is already in an Account: paired by code, signed in for another Person, or in another Account | Shows "This Radio is already set up. Ask an Admin to link it to you" (open question 4) |
| 409 | `Name taken` | `name` is another Radio's in the Account | Asks the person for another name |
| 410 | `Removed` | The key was removed, or signed out | Makes a new key and signs in with that, once |
| 415 | | `Content-Type` isn't `application/json` | Its own fault: log it |
| 429 | `Too many` | The limits below. Carries `Retry-After` in seconds | Waits |
{: title="/radio/sign-in answers"}

Every answer is JSON, `{"error":"…"}` for a refusal, with a `Date` header, as on the other `/radio/` endpoints. A refusal binds nothing and writes nothing.

**Not signed in at the provider.** With Access in front, a request with no session never reaches the service: Access answers it, typically with a redirect to its sign-in page, or a 401 to a native app with Managed OAuth. A Radio MUST treat any answer from the sign-in URL that isn't JSON from the table above as "not signed in at the provider", and start the provider's sign-in. talk.html calls it with `redirect: "manual"` so it sees the redirect instead of following it.

**Limits.** `/radio/sign-in` counts with `/radio/pair` towards RFC 0003's limit of 10 new keys an hour from one IP address, and a key may send it at most once every 2 seconds. Over either, **429** with `Retry-After`.

**No CORS.** The service MUST NOT send any `Access-Control-Allow-*` header on `/radio/sign-in`, and answers its `OPTIONS` with **405**. A browser Radio calls it same-origin, so it needs none, and a page on any other origin then cannot read an answer or send a JSON body at all.

### POST /radio/sign-out

A signed request, method `POST`, to the **service host**, with an empty JSON body `{}`. It needs no sign-in token: holding the key is enough to give up the key.

~~~
POST /radio/sign-out?key=<key>&ts=<ts>&nonce=<nonce>&sig=<sig> HTTP/1.1
Host: pops-api.chrisbarlow.nz
Content-Type: application/json

{}
~~~

The service removes the Radio, as an Admin removing it does (#280) and as PR #360's `signOut` does: its key is marked removed for good, its open connections are closed with `1000 removed`, and one `signed out Radio` entry is written by its Person. It answers:

~~~ json
{"state":"signed-out"}
~~~

The Radio then forgets its key, makes a new one, and shows its pairing and sign-in screen, as it does after a 410.

| Status | Body | When |
|---|---|---|
| 200 | `signed-out` | Above |
| 400, 401 | | A signature problem, as RFC 0003 |
| 403 | `Not paired` | The key is in no Account (RFC 0003's table) |
| 409 | `Not signed in` | The Radio follows no Person: it was paired by code and not linked. Only an Admin removes it |
| 410 | `Removed` | Already removed or signed out. The Radio makes a new key, as for any 410 |
{: title="/radio/sign-out answers"}

A Radio an Admin linked to a Person in the Portal (#340) follows that Person too, so it can sign itself out in the same way. `/radio/sign-out` carries the same CORS as `/radio/pair` (`POST, OPTIONS`, `Content-Type`, exposing `Date` and `Retry-After`), because talk.html calls it across origins, as it calls `/radio/pair`. That is safe here, as it is there: no other page holds the Radio's private key, so no other page can sign the request.

### Following the Person

Nothing changes in RFC 0004's wire; this section says how it applies.

- **The list is the Person's Channels** in the Account, in the Account's order, archived ones left out. `radio` is the Radio's own name. The `ETag` changes whenever the Person's Channels do.
- **`channels`** is sent, as RFC 0004 says, on every connection a signed-in Radio has open by reference whenever its list changes, which now includes an Admin giving the Person a Channel or taking one away. Each of the Person's Radios fetches its list again and acts on it as `docs/client-behaviour.md` says.
- **An empty list.** A signed-in Person with no Channels yet gets `{"radio":"…","list":[]}`. RFC 0004 says a Radio with an empty list shows its pairing screen and polls `/radio/pair`. **A signed-in Radio MUST NOT.** A Pairing code would let an Admin give this one Radio Channels of its own, which is not what following a Person means. It shows "Signed in as pat@example.com. Ask an Admin to give you Channels", and fetches `/radio/channels` every 15 seconds while that screen is up and the Radio is in use, and once when it comes back to it. A `/radio/pair` from a key that follows a Person is answered `{"state":"paired","name":"…"}`, with no code.
- **Removing the Person** from the Account (#339) removes all their Radios in that Account: each key is marked removed, its connections are closed with `1000 removed`, and its next signed request gets **410** `Removed` (RFC 0003). The Radio forgets its key, makes a new one, and shows its pairing and sign-in screen. Their Radios in other Accounts carry on.
- **After a 410, a Radio MUST NOT sign in again by itself,** even if it still could. A person has to choose Sign in again. Otherwise an Admin removing a lost phone would see it come straight back.

### What a Radio shows

This is client behaviour, not wire, and goes into `docs/client-behaviour.md` on the fold-in, where either person can change it later. It is here so the RFC can be read as a whole:

- **The pairing screen gains a second way in.** The Pairing code stays first; beneath it, "Or sign in, if an Admin has added you". A Radio that can't sign in (the R1, the puck) shows only the code.
- **While signed in,** the Radio's settings show "Signed in as pat@example.com, in The Barlows" and a **Sign out** button. Sign out asks once ("This Radio will leave all your Channels"), then calls `/radio/sign-out`.
- **Choosing an Account** shows the `choose` names as a plain list.
- **The refusals** show their words from the answers table, in the site's voice.

## Compatibility and version

**Nothing an existing Radio sends gets a different answer.** `/radio/pair`, `/radio/channels`, the joins, `/transcribe` and `/transcripts` answer as before for every key that exists today. The only new answer on an old endpoint is `/radio/pair` from a key that follows a Person, and no such key exists until a Radio that knows this RFC signs in.

- **The R1 and the puck** never call either endpoint. Nothing changes for them.
- **talk.html and the iOS app as they are today** never sign in, so they keep pairing by code as RFC 0003 says.
- **An Admin-linked Radio (#340) that doesn't know this RFC** follows its Person through `channels` as RFC 0004 already says, and gets 410 when the Person is removed, which it already handles. It just has no Sign out button.
- **A signed-in Radio is a paired Radio** to every other part of the wire: on a Channel, nothing says how a Member came to be one.

**Does this need `overline.v2`?** No. Both endpoints are new paths, which the third Versioning exception covers: "a new path or query parameter does not bump the version, provided every request a Radio could already send gets the same answer as before and nothing sent on an open connection changes." Every request a Radio could already send gets the same answer, `channels` is RFC 0004's message unchanged, and `joined`, the control messages and the Frames don't change. The exception's own list (signed requests, pairing, the Channel list, joining by reference) gains sign-in. RFC 0007's proposed rewording of that exception, if accepted, covers this too: this RFC needs only the wording as it stands. `joined`'s `v` and the Frame `version` byte stay 1.

**The sign-in URL** is a new thing a Radio is configured with. It doesn't change the service host, and a Radio that doesn't sign in never needs it.

**Hack Day Shortcuts.** The shared test token is not taken by either endpoint: the signature, and for sign-in the provider's token, are enough, as for `/radio/pair` and `/radio/channels`. A signed-in Radio still sends the token in its join by reference while that shortcut lasts, as every paired Radio does. This RFC brings nearer the shortcut "A Radio may join by Channel name", whose row says talk.html joining by reference "waits for browsers to sign in": with it, a browser can be added with no Admin at the keyboard.

**The move.** The service first (#321, on top of #360), then the Access application and Managed OAuth (#319), then talk.html (#324) and the iOS app (#325), in any order.

## Tests

| Lane | Sign in | Following | Sign out and removal | Old Radios |
|---|---|---|---|---|
| service | With a test-signed Access token for the sign-in audience: a new key, and a waiting key whose code goes, sign in and list the Person's Channels; one entry; signing in again writes nothing; `choose` for a Person in two Accounts, then with `account`; each refusal in the table gives its status and writes nothing, including a Portal-audience token, an old `iat`, a foreign `Origin`, `text/plain`, and a request to the service host with no token; no CORS header on any answer | Giving the Person a Channel sends `channels` to each of their Radios and changes the list and `ETag`; an empty list stays empty with no code from `/radio/pair` | Sign-out gives 200, then 410; the connection closes with `1000 removed`; removing the Person gives 410 to their Radios in that Account only; a code-paired Radio gets 409 `Not signed in` | `/radio/pair` and `/radio/channels` answer as before for code-paired keys; the smoke suite passes unchanged |
| web | Navigates through Access, signs in same-origin, handles `choose`, every refusal and a redirect | Follows `channels`; the empty-list screen polls the list, not `/radio/pair` | Sign out makes a new key; after a 410 it doesn't sign in again by itself | Today's talk.html pairs by code as before |
| iOS, Android | Managed OAuth in the system browser sheet, then `Authorization: Bearer`; the token is dropped after the call | As web | As web | |
| R1, puck | None: they never sign in | As today | As today | Unchanged |

## Security and privacy

**Binding the key to the Person.** The service binds whatever key signed the request to whoever the token names. Each half is proved separately: the signature proves the Radio holds the key (RFC 0003), and the token proves the Person signed in. The token is not inside the signature, because a browser's script cannot read the Access cookie. So the risks are a stolen token, and a request the Person didn't mean to send:

- **Cross-site sign-in (CSRF).** An attacker's page could hold a key of its own and get a Person's browser to send `POST /radio/sign-in` with that key and the Person's Access cookie. The attacker's key would then follow the Person, and hear their Channels. This is the main threat, and four things stop it:
  1. **The service checks `Origin`.** A request with an `Origin` header that isn't `https://popsradio.chrisbarlow.nz` is refused 403 `Bad origin`. Browsers always send `Origin` on a cross-origin POST. Native apps send none, and carry their own token rather than a cookie, so they can't be ridden this way.
  2. **The body must be `application/json`**, which no form can send, so a cross-origin request needs a CORS preflight, and
  3. **there is no CORS on the endpoint**, so that preflight fails and the POST is never sent.
  4. **The Access cookie is `SameSite=Lax`** or stricter on the sign-in application (#319), so a cross-site POST doesn't carry it anyway.
- **A stolen or lingering token.** An Access token is good until it expires, and a browser left signed in to Access could sign a new key in after its Radio was removed. So the sign-in application is separate from the Portal's, with its own audience (a Portal token can't sign a Radio in) and a **short session**, such as 15 minutes (#319). The service also refuses a token **issued more than 10 minutes ago** (its `iat`) with 401 `Not signed in`, so a sign-in is always a fresh one, whatever the session says (open question 6).
- **Replay.** A signed request can't be replayed after 5 minutes, or within them (its nonce), as RFC 0003 says. Replaying the whole request, token and all, within that time would give the same answer and bind nothing new.
- **Fail closed.** A request reaching the service by the service host, around Access, has no token and is refused. The identity seam is the only code that reads the token. For this one request it returns both the Person and the Radio, where everywhere else the first credential that checks out decides (#330); that is an implementation note for #321, not wire.

**The Radio never keeps the token.** A browser Radio never sees it: Access keeps it in an HttpOnly cookie, and talk.html SHOULD end the Access session for the sign-in application once it has signed in, so that the next person on a shared browser can't sign in as Pat. A native Radio MUST NOT store the access token or ask for a refresh token: it holds the token only for the one `/radio/sign-in` call, and drops it after. Once signed in, a Radio proves itself only with its own key, as every paired Radio does. The Person's sign-in is not needed again until a new Radio, or this one after sign-out or removal, signs in.

**Removal sticks.** A removed or signed-out key is refused for good (RFC 0003), and a Radio MUST NOT sign in again by itself after a 410. Removing a Person reaches all their Radios in that Account at once.

**What the Person's email reaches** (for Privacy Considerations, #158):

- **The service** already holds each Person's email in the directory (#327). This RFC adds the link from a Radio's key to its Person, held in the Account's register and indexed in the directory (#360). It is removed with the Radio.
- **The Radio** gets the Person's email back in the `signed-in` answer, to show who is signed in. Only the holder of the key, with a good token for that Person, gets it.
- **Members don't.** A Member is known on a Channel only by the Radio's name. The service never makes a Radio's name from the email, and a Radio SHOULD NOT suggest one from it.
- **Owners and Admins** of the Account see which of a Person's Radios are signed in, in the Radios tab, as they see every Radio today.
- **Cloudflare** sees the email and sign-in time as the identity provider, under its own terms, and a Person who signs in takes one of Access's seats (spec #313, decision 6).
- **The `account` id and name** go only to a Person in that Account. A `choose` answer never lists an Account the Person isn't in, and `No such Account` doesn't say whether an Account exists (the tenant-isolation suite, #289, covers it).

## Alternatives

- **The sign-in endpoint on the service host,** `pops-api.chrisbarlow.nz/radio/sign-in`, behind an Access application there. One host for the whole wire. But the browser would have to sign in to Access on `pops-api` by a top-level visit, then call it cross-origin with `credentials: "include"`, and the service would need CORS with `Access-Control-Allow-Credentials` on the one endpoint that most needs none. Same-origin on the site is simpler and safer. Open question 1.
- **The token in the body,** covered by the Radio's signature: `{"token":"eyJ…"}`. That binds the token to the key and the request, and works with no provider in front. But a browser's script can't read Access's HttpOnly cookie, so talk.html couldn't send it; and with Access in front the service would be checking a token it was already handed. The `Authorization: Bearer` header leaves room for this when Access is replaced. Open question 2.
- **A device-code flow** (RFC 8628) for native apps: the app shows a code and the Person approves it in a browser. That's what the Pairing code already is, and Access doesn't offer one. Managed OAuth in the system browser sheet is one tap shorter.
- **A copy of the Person's Channels at sign-in** (spec #313, decision 2b). Simpler for the service, but "see all their channels" would go stale on every Radio the next time an Admin gave them one. Decided against.
- **Sign-in only after a Pairing code** (spec #313, decision 3b). Keeps the Admin in every step, but a Person given Channels by email or Invite would still need an Admin at the keyboard for each new phone. Decided against.
- **A Radio in every Account of its Person.** One sign-in, every Channel. But a Radio acts for exactly one Account (CONTEXT.md, ADR 0002), and one key in two registers is the shared register by another name. `choose` keeps the model.
- **`GET /radio/accounts`** to list the Person's Accounts before signing in. A second endpoint and a second request for every sign-in, where `choose` costs one round trip only for a Person in several. Open question 3.
- **Sign-out keeps the key, unlinked,** as a paired Radio with no Channels. It would then show a Pairing code, and the same key would carry on under another Person or an Admin. Removing it is what spec #313's decision 7 and #339 chose, and RFC 0003 already says what a Radio does after.
- **A `person` field in `/radio/channels`,** so a Radio linked by an Admin (#340) knows whom it follows and can offer Sign out. Useful, but a new field in an existing answer isn't one of the Versioning exceptions as worded, and the Radio that signed in already knows. Open question 10.

## Open questions

1. **The sign-in URL on the site's host, same-origin, or on the service host with CORS?** *Recommendation:* the site's host, `popsradio.chrisbarlow.nz/radio/sign-in`, routed to the Worker as `/portal/api/*` is, with no CORS. `/radio/sign-out` stays on the service host.
2. **The proof: Access's header, added by Access, or a token the Radio sends and the service checks?** *Recommendation:* Access's `Cf-Access-Jwt-Assertion` now, from the cookie (browser) or `Authorization: Bearer` (native, through Managed OAuth). When Access is replaced, the Radio sends the new provider's token as `Authorization: Bearer` and the seam checks it; the endpoint doesn't change.
3. **Choosing an Account: a `choose` answer, or a separate list endpoint?** *Recommendation:* `choose`, with `account` on the second request.
4. **A key already paired by code** (spec #327, user story 49: "signing in on a browser or phone that was paired by code to link it to me and keep it paired"). Refuse with 409 `Already paired`, as PR #360's `signIn` does, or link it to the Person? Linking changes the Radio's Channels to the Person's, which story 50 says an Admin confirms when Channels are added. *Recommendation:* refuse for now, and an Admin links it in the Portal (#340), which has that confirm. A later RFC can allow it when the Radio is in the Person's Account and linking adds no Channel the Radio didn't have. This leaves story 49 to #340 for now. **Accepted as recommended** (see Decision): 409 `Already paired`, and story 49 is met by an Admin linking the Radio in the Portal (#340).
5. **Who names the Radio?** *Recommendation:* the Radio may send `name` (409 `Name taken`, 400 `Bad name`); without it, the service chooses from the Person's name as the Account shows it and the `model`, never from the email.
6. **How fresh must the sign-in be?** *Recommendation:* the sign-in Access application's session at 15 minutes, and the service refusing a token whose `iat` is more than 10 minutes old. #319 checks that Access sets `iat` at the sign-in and not on every request; if it doesn't, the short session alone.
7. **One Access application for the Portal and sign-in, or two?** *Recommendation:* two, so a sign-in token has its own audience and a short session, while the Portal keeps a longer one.
8. **Does sign-out remove the Radio?** *Recommendation:* yes, as spec #313 decision 7 and #339 say: 410 from then on, and a new key.
9. **Ending the provider's session after sign-in.** *Recommendation:* talk.html SHOULD end the sign-in application's Access session once signed in; a native Radio MUST drop its token after the call and never ask for a refresh token.
10. **Tell a Radio whom it follows in `/radio/channels`?** *Recommendation:* not in this RFC. A Radio that signed in knows from the `signed-in` answer; an Admin-linked one (#340) can be signed out in the Portal. Add it with the next change that needs a field there.
11. **The empty list.** *Recommendation:* a signed-in Radio with no Channels never asks `/radio/pair`, and polls `/radio/channels` every 15 seconds while that screen is up, within RFC 0004's one-a-second limit.
12. **`Origin` from native apps.** *Recommendation:* refuse a present `Origin` that isn't the site's, and accept none, since a native Radio carries a token rather than a cookie and can't be ridden by another page.

## Decision

Accepted on 5 December 2026 by Chris Barlow and Richard Fortune.

The open questions, each settled as recommended:

1. The sign-in URL is on the site's host, `popsradio.chrisbarlow.nz/radio/sign-in`, routed to the Worker as `/portal/api/*` is, with no CORS. `/radio/sign-out` stays on the service host.
2. The proof is Access's `Cf-Access-Jwt-Assertion`, from the cookie (browser) or `Authorization: Bearer` (native, through Managed OAuth). When Access is replaced, the Radio sends the new provider's token as `Authorization: Bearer` and the identity seam checks it; the endpoint doesn't change.
3. Choosing an Account is a `choose` answer, with `account` on the second request. No list endpoint.
4. **A key already paired by code is refused** with 409 `Already paired`, as PR #360's `signIn` does. Spec #327's story 49 is met by an Admin linking the Radio to the Person in the Portal (#340), which has the confirm that story 50 asks for. A later RFC can allow linking by sign-in when the Radio is in the Person's Account and linking adds no Channel the Radio didn't have.
5. The Radio may send `name` (409 `Name taken`, 400 `Bad name`). Without it, the service chooses one from the Person's name as the Account shows it and the `model`, never from the email.
6. The sign-in Access application's session is 15 minutes, and the service refuses a token whose `iat` is more than 10 minutes old. #319 checks that Access sets `iat` at the sign-in and not on every request; if it doesn't, the short session alone.
7. Two Access applications: the Portal's, and one for Radio sign-in with its own audience and a short session.
8. Sign-out removes the Radio: 410 from then on, and a new key.
9. talk.html SHOULD end the sign-in application's Access session once signed in; a native Radio MUST drop its token after the call and never ask for a refresh token.
10. `/radio/channels` gains no `person` field in this RFC. Add it with the next change that needs a field there.
11. A signed-in Radio with no Channels never asks `/radio/pair`, and polls `/radio/channels` every 15 seconds while that screen is up.
12. The service refuses a present `Origin` that isn't the site's, and accepts none.

The wire is in `docs/protocol.md` (Signing In, Signing Out, Following a Person), and what a Radio shows is in `docs/client-behaviour.md`.
