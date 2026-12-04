# RFC 0004: The Channel list and joining by reference

Status: accepted; folded into the spec by #283
Issue: #202
Authors: Chris Barlow, Richard Fortune (drafted by Chris's agent)

## Summary

A paired Radio fetches its Channel list from the service: each Channel's opaque reference and Channel name, in the order the Radio uses them, the first being where it starts. A new control message, `channels`, tells a Radio on a Channel that its list has changed, so it fetches it again. The Radio joins a Channel by reference, at `/ref/<ref>/ws`, and sends its Transcripts by reference too. The name URL, `/channel/<name>/ws`, keeps working for unpaired Radios and talk.html during the move, resolved within the one Account, until every Radio joins by reference. All of this stays `overline.v1`: the RFC proposes that the Versioning rule say so for new endpoints, as it already does for new control messages. A Member sees the Channels an Admin chose for its Radio, in the Admin's order, and nothing changes when a Channel is renamed.

## Motivation

Today a Channel is its name: `/channel/family/ws` joins the Durable Object made from `family`. ADR 0001 (#199) decided that a Channel is identified by an opaque reference, and its Channel name is only a label, unique within its Account, so that two Accounts may each have a `kitchen` and a rename moves nothing. The service already keeps that register (#203): every Channel has a reference, and the name URL is resolved within the one Account.

What is missing is the Radio's side, decided in the Portal spec (#200):

- **Paired Radios get their Channels' references with their list and join by reference.** An R1's wheel and the puck's Channel today come from a settings screen or `menuconfig`. After pairing (RFC 0003), the Admin chooses them in the Portal, in an order that is the R1's wheel order, first being where it starts.
- **The name URL keeps working** for unpaired Radios and talk.html during the move, resolved within the one Account.
- **Renaming a Channel must not move anyone.** By name, an R1 on `kitchen` would lose its Channel when an Admin renames it `kitchen-upstairs`. By reference, it only changes a label.

It meets R1s and the puck once paired, the Admin changing their Channels in the Portal, and talk.html, which keeps the name URL for now.

## The change on the wire

### The Channel list

A paired Radio asks for its list with a request signed as in RFC 0003:

~~~
GET /radio/channels?key=…&ts=…&nonce=…&sig=…
If-None-Match: "7"
~~~

The service answers with the Radio's Channels:

~~~ json
{"radio":"Kitchen R1",
 "list":[{"ref":"3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21","name":"kitchen"},
         {"ref":"a01b6c2d8e9f40718293a4b5c6d7e8f9","name":"family"}]}
~~~

~~~
ETag: "8"
~~~

| Field | Type | Meaning |
|---|---|---|
| `radio` | string | The Radio's name, as the Admin chose it in the Portal. It is the Member name the Radio joins with |
| `list` | array of `{"ref":string,"name":string}` | The Radio's Channels, in the order the Radio uses them. The first is where it starts. Archived Channels are left out. Empty if it has none |
| `ref` | string | The Channel's reference (see "A reference" below): opaque, never changes |
| `name` | string | The Channel name: a label to show, which an Admin may change |

| Status | Meaning |
|---|---|
| 200 | The list, with an `ETag` |
| 304 | Unchanged since the `ETag` in `If-None-Match`; no body |
| 400, 401 | A signature problem, as in RFC 0003 |
| 403 | `not paired` (RFC 0003): show the pairing screen |
| 410 | `removed` (RFC 0003): make a new key and show the pairing screen |
| 429 | Too many: at most one a second per key. Carries `Retry-After` |

**The `ETag`** is opaque and strong ([RFC 9110] section 8.8.3). It changes whenever anything in the answer changes: a Channel added, removed, renamed, archived or brought back, the order, or the Radio's name. A Radio sends the last one it saw in `If-None-Match` and gets 304 if nothing changed. A Radio that can't send headers simply fetches the whole list; it is a few hundred bytes.

**The order** is the one the Radio uses. How the Admin sets it, once for the Account or for each Radio, is the Portal's choice and doesn't change the wire. (Today the register keeps one order for the Account, and a Radio's list is that order with only its Channels.)

**An empty list** means the Radio is paired but has no Channels. It shows its pairing screen, and RFC 0003's `POST /radio/pair` gives it a code that, claimed, updates this Radio.

**A reference** is opaque. A Radio MUST store and send it exactly as given, and MUST NOT read anything into it. Today it is 32 lowercase hex digits; that may change.

~~~ abnf
ref = 1*64( ALPHA / DIGIT / "-" / "_" )
~~~

### Learning that the list changed

**The `channels` message.** When anything in a Radio's list changes, the service sends this to every connection that Radio has open, that is, every signed join by reference with its key:

~~~ json
{"t":"channels"}
~~~

It carries nothing more. The Radio fetches `/radio/channels` again, with its `ETag`. Unpaired Radios and joins by name never get it. A Radio that doesn't know it ignores it, as it does any message it doesn't know.

**And it fetches the list again:**

- when it starts, and when it comes back from its pairing screen;
- after a `channels` message;
- after a join by reference is refused with 404 (below);
- after the service closes its connection with the reason `archived` or `deleted`, as it does today when an Admin archives or deletes a Channel;
- at least once an hour while it is running, with `If-None-Match`, in case it missed a `channels` message while it was off every Channel or reconnecting.

**What the Radio does with a new list** is client behaviour, for `docs/client-behaviour.md`. In outline: a renamed Channel changes its label and the Radio stays on it; a new order changes the wheel and the Radio stays where it is; if the Channel it is on has gone from the list, it leaves it and joins the first; an empty list takes it to its pairing screen.

Removing a Radio from a Channel in the Portal does not, in v1, throw it off: the service sends `channels` and the Radio leaves by itself. The Radio is likely still on the Channel it was removed from, so the service sends `channels` on its connection there too, not only on the Channels in its new list. Enforcing it is part of "only Members can join", later.

### Joining by reference

A paired Radio joins a Channel by its reference:

~~~
wss://<service host>/ref/<ref>/ws?token=<token>&key=…&ts=…&nonce=…&sig=…
~~~

| Part | Rule |
|---|---|
| `ref` | The Channel's reference, from the list |
| `token` | The shared test token, while it lasts (the spec's shortcuts appendix), checked as today |
| `key`, `ts`, `nonce`, `sig` | The signature, as in RFC 0003. Method `GET`, path `/ref/<ref>/ws`, no body |
| `name` | Not sent. The service takes the Member name from the Radio's record: the `radio` in its list. If a Radio sends `name` anyway, the service ignores it |

Everything else about the connection is as today: the subprotocol (`overline.v1`), `joined`, the control messages, the Frames, ten Members at most. A Radio joined by reference and a Radio joined by name land on the same Channel when the name resolves to that reference, and hear each other: nothing on the connection says which way either came.

~~~
GET /ref/3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21/ws?token=...&key=11qY...&ts=...&nonce=...&sig=... HTTP/1.1
Upgrade: websocket
Sec-WebSocket-Protocol: overline.v1

HTTP/1.1 101 Switching Protocols
Sec-WebSocket-Protocol: overline.v1
~~~

The service answers before the upgrade:

| Status | Body | When | What the Radio does |
|---|---|---|---|
| 400 | `Bad reference` | `ref` doesn't match the syntax above | Its own fault: log it |
| 400 | `No supported Overline version` | As RFC 0001 | As RFC 0001 |
| 400, 401 | | The token or the signature, as today and as RFC 0003 | As RFC 0003 |
| 403 | `Not paired` | The key isn't paired (RFC 0003) | Pairing screen |
| 404 | `No such Channel` | No Channel has this reference, or it was deleted | Fetch the list again |
| 404 | `The Channel is archived` | It is archived | Fetch the list again |
| 409 | `Channel full` | Ten Members are on it | As today |
| 410 | `Removed` | The key was removed (RFC 0003) | New key, pairing screen |

A Channel the Radio isn't a Member of is not refused in v1, since the token still lets anyone in. Later, with "only Members can join", it gets 403 `Not a Member`.

404 rather than the name URL's 400 because the request is well formed and the Radio's list is out of date, and the Radio should act on that (fetch the list) rather than treat it as its own bug.

### Transcripts by reference

`POST /transcribe` and `GET /transcripts` take `ref=<ref>` in place of `channel=<name>`, with the same meaning, and a paired Radio signs them (RFC 0003; for `/transcribe` the body hash is the WAV's):

~~~
POST /transcribe?token=…&ref=3f9c…&who=3&spurt=12&key=…&ts=…&nonce=…&sig=…
GET  /transcripts?token=…&ref=3f9c…&before=1764792000000&key=…&ts=…&nonce=…&sig=…
~~~

A request with both `ref` and `channel` gets **400**. An unknown or deleted reference gets **404** `No such Channel`, and an archived one **404** `The Channel is archived`, as on the join, so the Radio fetches its list again. Their other answers don't change.

### The name URL during the move

`/channel/<name>/ws`, and `channel=<name>` on `/transcribe` and `/transcripts`, stay exactly as today for **unpaired Radios and talk.html**. The name is resolved within the one Account, as the service already does (#203). A paired Radio MUST join and send Transcripts by reference.

The service logs `joined by name` with the Member name and the Channel name for each join by name, as it logs `no subprotocol` for RFC 0001, so we can see who still uses it.

**Until when.** The name URL is accepted until all of these hold:

1. Both R1s and the puck are paired and join by reference.
2. talk.html joins by reference. That waits for browsers to sign in through Cloudflare Access (#153, #200), so a browser can fetch its Account's Channels. Its page link can stay `talk.html?channel=<name>`: the page looks the name up in the list it fetched and joins by reference, so people still share readable links.
3. The service's `joined by name` log is empty for 7 days.

Then a spec PR, citing this RFC, removes the name URL and `channel=`, and the service answers them 404. That PR needs no new RFC. Joining by name goes into the spec's shortcuts appendix now, so it must be gone before the draft is submitted (open question 4). Since condition 2 waits for browser sign-in, which is after v1, submitting Overline (#159) waits for it too:

| Shortcut | Replaced by | Issue |
|---|---|---|
| A Radio may join, and send Transcripts, by Channel name, resolved within the one Account | Joining by reference only (RFC 0004), once every Radio does | #202 |

The protocol's Connecting section keeps the name URL, marked as the move's, and gains the reference URL; its `channel` rule becomes the Channel name's rule.

## Compatibility and version

**Nothing changes for a Radio that doesn't know this RFC.** The name URL, `/transcribe` and `/transcripts` answer as today. The `channels` message only reaches signed joins by reference, and would be ignored anyway.

**Does this need `overline.v2`?** The spec's Versioning rule says any change to the wire MUST bump the version (the subprotocol, the Frame `version` byte and `joined`'s `v`), with two exceptions: a new control message, and a new codec every Radio must decode. Taking each part of this RFC in turn:

- **`channels`** is a new control message, so by the rule it doesn't bump.
- **`/radio/channels`, `/ref/<ref>/ws`, and `ref=`** are new endpoints and parameters. The rule as written doesn't exempt them, so read strictly it would bump.

But a bump buys nothing here. RFC 0001 made the version the subprotocol agreed in the handshake, so both ends know, before anything is sent, what the messages and Frames on that connection mean. That is what a version is for. A connection made through `/ref/<ref>/ws` carries exactly the messages and Frames of one made through `/channel/<name>/ws`. There is nothing for the two ends to disagree on: a Radio that uses the new path knows it, and a service that doesn't know it answers 404 before any upgrade, so a mismatch can never reach an open connection. The two existing exceptions rest on the same idea, that a Radio which doesn't know an addition never meets it.

A bump would cost: the service would speak `overline.v1` and `overline.v2` with identical messages and Frames; every Radio would offer both; and the spec says how Radios of different versions share a Channel is for the version that brings `overline.v2` to settle, which here would be settling a difference that doesn't exist. Better to keep `overline.v2` for a change that needs it, which is likely sealing (#156), where Frames and sender ids do change.

And nothing has shipped outside our own Radios: `overline.v1` isn't submitted or registered with IANA yet (#159), so the `overline.v1` that is submitted will simply include joining by reference.

**So: `overline.v1`, no bump**, and the fold-in adds a third exception to Versioning:

> - **A new endpoint or query parameter.** A new path or query parameter does not bump the version, provided every request a Radio could already send gets the same answer as before and nothing sent on an open connection changes. A Radio that doesn't know it never uses it, and a service that doesn't know it refuses it before any upgrade (joining by reference was added this way).

RFC 0003 relies on the same exception for `/radio/pair` and the signature parameters. Whichever of the two is folded in first adds it. If it is turned down, RFCs 0003 and 0004 together are `overline.v2` (open question 1).

**`joined`'s `v` and the Frame `version` byte** stay 1. No field is added to `joined`: the Radio already has its Channel's name and reference from its list.

**The move.** The service first (`/radio/channels`, `/ref/`, `ref=`, and `channels`), then the R1 and the puck, each with RFC 0003's pairing, then talk.html once browsers sign in. During it, a paired R1 joined by reference and talk.html joined by name share a Channel and hear each other.

## Tests

| Lane | List | Join by reference | Name URL |
|---|---|---|---|
| service | A paired key gets its Channels in order with `radio` and an `ETag`; the same `ETag` gives 304; renaming a Channel, reordering, archiving and renaming the Radio each change the `ETag`; archived Channels are left out; a paired key with no Channels gets `[]` | 101 and `joined` with the recorded name, `name` ignored; unknown ref 404 `No such Channel`; archived 404 `The Channel is archived`; bad ref 400; a Radio by reference and a Radio by name on the same Channel hear each other; an Admin's change sends `{"t":"channels"}` to that Radio's connection and to no other; `/transcribe` and `/transcripts` with `ref=`, and 404 for an unknown or archived `ref`; both `ref` and `channel` 400 | Unchanged answers; `joined by name` logged |
| R1 | Fetches on start, after `channels`, after 404; uses `If-None-Match` | Joins the first Channel by reference; on 404 fetches and moves to the first; a rename changes only the label | Unpaired, still joins by name |
| puck | The same | The same | The same |
| web | | | Unchanged until browser sign-in |

## Security and privacy

- **A reference is not a secret.** It is 128 random bits today, so not guessable, but it grants nothing: while the token lasts the token is the gate, and later, membership is. Radios and Admins may see and log it.
- **The list tells a Radio only its own Channels** and its own name, and only to the holder of its key. Other Members' names still come only from `joined` and `member`, as today.
- **A rename leaks nothing on the wire.** The reference stays; only Radios on the list learn the new name.
- **The name URL stays as open as today** until it goes: anyone with the token can join any Channel of the one Account by name. That is the shortcut, listed in the appendix.
- **The `channels` message carries no data,** so a connection that shouldn't see a list can learn only that something changed. It goes only to the Radio whose list changed.

## Alternatives

- **`/channel/<ref>/ws`, the same path as the name.** Tidier once names go, but a 32-hex reference is also a valid Channel name, so the service would have to guess or forbid names that look like references. Rejected. `/channels/<ref>/ws` (plural, as the admin API) is one letter away from the name URL and easy to misread. Open question 3.
- **References on the wire as Account and name** (`/channel/<account>/<name>/ws`). Rejected in ADR 0001: a rename would move the Channel, and the Account would be in every link.
- **The list inside `joined`, or the `channels` message carrying the list.** Saves a fetch, but the Radio needs its list before it has joined anything, and two places to get it from means two to keep in step. The message is only a nudge.
- **Polling only, no `channels` message.** Simpler: fetch every few minutes with `If-None-Match`. But an Admin's change would take minutes to reach the R1 in their hand, and the service already knows exactly which connections to tell. Open question 2.
- **A separate WebSocket for the Radio's own events** (list changes, removal, later updates). Useful once a Radio has more to hear about than its list; for one nudge, the connection it already has does the job.
- **`overline.v2`.** See Compatibility. Open question 1.
- **Keep the name URL for good,** for signed-in callers, resolved within their Account. Readable, but two ways in to keep forever, and an unsigned name has no Account. Open question 4.

## Open questions for Chris and Richard

1. **`overline.v1` with a third Versioning exception, or `overline.v2`?** *Recommendation:* v1, as reasoned in Compatibility, with the exception text above.
2. **The `channels` message, or polling only?** *Recommendation:* the message, plus an hourly fetch with `If-None-Match` as a backstop.
3. **The path: `/ref/<ref>/ws`?** *Recommendation:* yes. It's short, can't be mistaken for the name URL, and can stay once names go.
4. **Is joining by name a shortcut to retire before submission, or a lasting convenience?** *Recommendation:* a shortcut, in the appendix now, retired by the three conditions above; talk.html's page links keep names and resolve them in the page.

## Decision

Accepted on 5 December 2026 by Chris Barlow and Richard Fortune.

Changed from the draft after review (#202): Transcripts by reference answer 404 for an unknown or archived reference, as the join does; the Versioning exception is worded by request rather than endpoint, since RFC 0003 changes how signed requests to existing endpoints are answered; the RFC says that submitting Overline (#159) waits for browser sign-in; `channels` also reaches the Channel a Radio was just removed from.

The open questions, each settled as recommended:

1. `overline.v1`, with the third Versioning exception as worded above.
2. The `channels` message, with an hourly fetch using `If-None-Match` as a backstop.
3. The path is `/ref/<ref>/ws`.
4. Joining by name is a shortcut, listed in the appendix and retired by the three conditions above.

Clarified when folded in, 5 December 2026, by Chris Barlow (#283, #PRNUM):

- `GET /radio/channels` takes no token: the signature is enough.
- Error texts are in sentence case everywhere: `Not paired` and `Removed` on the Channel list and on Transcripts by reference as on the join.
- The name URL keeps answering **400** for an unknown name (`No such Channel`) and an archived one (`The Channel is archived`), and the spec says so in its table of answers. With `channel=`, `/transcribe` and `/transcripts` answer the same.
- What a Radio does when its list changes is client behaviour, written up in `docs/client-behaviour.md` by its own issue.

[RFC 9110]: https://www.rfc-editor.org/rfc/rfc9110
