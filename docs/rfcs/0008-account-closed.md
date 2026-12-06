# RFC 0008: Telling a Radio its Account is closed

Status: accepted; folded into the spec by #434
Issue: #390
Authors: Chris Barlow (drafted by Chris's agent)

## Summary

An Account can now be closed for a while: a Steward suspends it (#343), or an Owner starts deleting it, which leaves 30 days in which an Owner can cancel before everything is erased (#345). Today its Radios get the nearest answers the wire has: connections close with `1000 archived`, joins get `The Channel is archived`, and `/radio/channels` still lists every Channel. So a family is told their Channel was archived when it wasn't, and today's R1 loops, fetching its list and rejoining about once a second. This RFC gives a closed Account one answer of its own, the same word for a suspension and for a deletion. Connections close with `1000 closed`. Every signed request and every join for the Account answers **423** `Account closed`, with `Retry-After`. That includes `/radio/channels`, joins by reference and by name, `/transcribe` and `/transcripts`. A Radio shows one calm line, "This Account isn't open just now. Ask its Owner", stays off its pairing screen, and checks again every `Retry-After`. No control message says the Account has reopened, because a closed Account has no connections to send it on: a Radio finds out on its next check. The wire never says why the Account is closed or when it might be erased. After erasure nothing changes: Radio keys are gone, so the service answers `403 Not paired` and the Radio shows its pairing screen. All of this stays `overline.v1`. A new close reason is folded into the first Versioning exception, and 423 is a new refusal under the third.

## Motivation

The beta (spec #327) brought two ways for a whole Account to stop:

- **A Steward suspends it** (#343, PR #378), for example while sorting out abuse of the beta, and restores it later.
- **An Owner deletes it** (#345, PR #381). The Account is closed for 30 days, any Owner can cancel in that time, and then everything is erased.

The service keeps both as one combined state, the register's `closed()`. Neither PR had wire for it, so both used the nearest existing answers and flagged the gap:

| Where | What the service answers today |
|---|---|
| Open connections | Closed with `1000 archived` |
| Join by reference | 404 `The Channel is archived` |
| Join by name | 400 `The Channel is archived` |
| `/transcribe`, `/transcripts` with a Channel | The same archived answers |
| `/transcribe` with no Channel | 404 `No such Account` |
| `/radio/channels` | 200 with the full list, as if open |
| After erasure, any signed request | 403 `Not paired`, because the keys are gone |

This misleads, and on the R1 it misbehaves:

- **It tells Members something false.** "#kitchen was archived" says an Admin archived the Channel. Nobody did, and the Transcripts are still there.
- **Today's R1 loops.** `ChannelPlan.closedForGood("archived")` makes it fetch its Channel list, as the spec says. The list still holds the same Channel, so `whereNext` picks it and the R1 joins. The join gets 404, which also means "fetch the list", so it fetches again. Only `/radio/channels`' limit of one a second slows it down. A suspended Account's R1s would each make a signed request about once a second for as long as the suspension lasts. Each one wakes the register, and the R1's battery and screen show it.
- **There is nothing calm to show.** A Radio cannot tell its family "this isn't working just now, and it isn't you".

This affects:

- **Every Member of a closed Account,** on every Radio: R1s, signed-in and code-paired browsers, the puck.
- **The people holding those Radios,** who may not be Persons of the Account at all (a grandparent with an R1), and who cannot see the Portal's explanation.
- **Owners who cancel a deletion, and Stewards who restore a suspension,** whose Radios should come back without anyone touching them.

What the Portal shows to Persons (the Owner's explanation and the erase date) is between the Portal and the service, and is not Overline.

## The change on the wire

### One word: closed

The wire has one state for an Account, **closed**, whatever the reason. A Steward's suspension, an Owner's deletion inside its 30 days, and both at once all look the same to a Radio. The service knows the reason. The Radio does not need it, because it does the same thing either way, and the people near it should not learn it (see Security and privacy).

A Channel being archived or deleted keeps its own answers. Those are about one Channel, and the Radio moves to another. Closed is about the whole Account, so there is nowhere to move to.

### Closing connections

When an Account closes, the service closes every connection on every one of its Channels, joined by reference or by name, with status code **1000** and the reason **`closed`**. The Connecting section's paragraph gains a sentence:

> **Archived and deleted Channels, and closed Accounts.** When an Admin archives or deletes a Channel, the service closes every connection to it with status code 1000 and the reason `archived` or `deleted`. A paired Radio then fetches its Channel list again. When an Account is closed ({{closed-accounts}}), the service closes every connection on every one of its Channels with status code 1000 and the reason `closed`.

### 423 Account closed

While the Account is closed, every request a Radio of that Account sends is refused with **423**. On the endpoints under `/radio/` and on `/transcribe` and `/transcripts` the body is JSON. On the WebSocket join it is a plain-text line, as every other refusal there is:

~~~
HTTP/1.1 423 Locked
Content-Type: application/json
Retry-After: 60

{"error":"Account closed"}
~~~

~~~
HTTP/1.1 423 Locked
Retry-After: 60

Account closed
~~~

`Retry-After` is in whole seconds ([RFC 9110] section 10.2.3). It is the soonest the Radio should try again. The service sends 60 for now, and may send more to slow Radios down. It is a pace, not a promise of when the Account reopens: the service does not know that, and would not say if it did.

**Where it applies,** for a key whose Account is closed, or a Channel name that resolves in a closed Account:

| Request | Answer while closed |
|---|---|
| `GET /radio/channels` | 423 `Account closed`, in place of the list |
| Join by reference, `/ref/<ref>/ws` | 423 `Account closed`, in place of 404 `The Channel is archived` |
| Join by name, `/channel/<channel>/ws` | 423 `Account closed`, in place of 400 `The Channel is archived` |
| `POST /transcribe`, with or without a Channel | 423 `Account closed`, in place of the archived answers or 404 `No such Account` |
| `GET /transcripts` | 423 `Account closed` |
| `POST /radio/sign-in` naming, or falling to, a closed Account | 423 `Account closed`, writing nothing (open question 6) |

**Where it does not:**

- **`POST /radio/pair`** answers as today. A paired key in a closed Account is still paired, and its Radio then fetches its list and gets 423. A waiting key is in no Account, and no Admin can add it while the Portal is closed.
- **`POST /radio/sign-out`** works as today. Giving up a key is always allowed.
- **Signature and key answers come first.** The check sits after the signature, the clock and the key's state ({{unknown-and-removed-keys}}), so a removed key still gets 410 and an unknown one 403. It sits before the Channel is resolved, and so before the Private 409 and the quota 429 on `/transcribe`.

Each answers table in the spec gains one row:

| Status | Meaning |
|---|---|
| 423 | `Account closed`: the Radio's Account is closed ({{closed-accounts}}). Carries `Retry-After` in seconds |

### A new section, Closed Accounts

> ## Closed Accounts
>
> An Account may be closed for a time, by those who run the service or by its own Owners. It is opened again, or erased. Why it is closed is not part of this protocol.
>
> **While it is closed,** the service closes every connection on its Channels with 1000 `closed` ({{connecting}}), and answers every request for it with **423** `Account closed` and `Retry-After`, as each endpoint's answers table says. Nothing is sent to say it has opened again: it has no connections to send on.
>
> **A Radio that gets 423, or is closed with the reason `closed`:**
>
> - keeps its key, its Channel list and the Channel it was on, and MUST NOT show its pairing screen or make a new key;
> - MUST NOT try again sooner than `Retry-After`. After a close, which carries none, it waits 60 seconds;
> - tries again with the request that answers first in its own flow: a paired Radio fetches its Channel list ({{the-channel-list}}), and a Radio joined by name joins;
> - tries again every `Retry-After` while it is in use, and once when it comes back into use. It need not try while it sleeps;
> - when an answer is not 423, carries on as that answer says. A 200 list takes it back to its Channel, and a 403 `Not paired` (the Account was erased and its keys with it) takes it to its pairing screen.
>
> A Radio that cannot see a refusal's status, such as a browser on a WebSocket join, learns that the Account is closed only from the `closed` reason. It reconnects with its usual backoff ({{reconnecting}}).
>
> **Once the Account is erased,** its Radio keys are gone, and every signed request is answered as for an unknown key: **403** `Not paired` ({{unknown-and-removed-keys}}).

The Channel list's "A Radio fetches its list" bullet that names `archived` or `deleted` does not gain `closed`. After `closed` a paired Radio waits 60 seconds first, as above, and its fetch then gets 423 or its list.

### What a Radio shows

This is client behaviour, not wire, and goes into `docs/client-behaviour.md` on the fold-in, where either person can change it later. It is here so the RFC can be read as a whole.

- **One steady line where the newest Transcript sits:** "This Account isn't open just now. Ask its Owner." These are the Portal's words to a Person with no role, so a family hears the same thing on the Radio and in the Portal.
- **The screen is grey** `#555555`, as CONNECTING, but reads CLOSED rather than CONNECTING, so nobody waits for a connection that won't come. The Channel name stays.
- **No sound when it closes,** no alarm, no red or amber. A dimmed screen is not brightened, and a sleeping R1 is not woken.
- **The talk button** gives the low double buzz it gives with no connection, since the press didn't go anywhere. A press also checks again, at most once a minute, so someone who has just been told it's open again can try at once.
- **Never the pairing screen, never "archived",** and never a reason or a date.
- **When it opens again,** the Radio goes back to its Channel quietly, as after any reconnect, and the line goes.
- **After erasure,** the 403 takes the Radio to its pairing screen as for any unknown key. That is right: the Radio is free to be added to another Account.

## Compatibility and version

**Nothing changes for an open Account.** Every request gets the same answer as before, and no connection is closed with `closed`.

**A Radio that doesn't know this RFC degrades safely, and the R1 better than today.** Each Radio in the repository was checked:

- **The R1** (`ChannelClient.onClosed`) reconnects with its backoff (1 s doubling to 30 s) on any close reason other than `archived` or `deleted`. It treats any join refusal other than 403, 404 or 410 as a reason to reconnect with backoff (`ChannelPlan.refused`). So `1000 closed` and then 423 give a join every 30 s or so, where today `archived` and 404 make it fetch its list and rejoin about once a second. It shows CONNECTING with "HTTP 423 Account closed". A 423 from `/radio/channels` is a `Listed.Problem`, retried after 5 s doubling to 60 s and shown as the drop note. A 423 from `/transcribe` is logged, and the Turn has no Transcript. It never reaches the pairing screen, because 423 is not 403.
- **talk.html** joins by name and ignores the close reason. A browser cannot see the join's status, so it reconnects with its backoff, as today. A 423 from `/transcribe` shows "(No Transcript: HTTP 423)", as any failed POST does.
- **The puck** joins by name, ignores the close reason, logs the join's status, and reconnects with its backoff, as today.

What an old Radio loses is the calm line. It shows CONNECTING, with the refusal's words where it shows them, until it updates.

**Does this need `overline.v2`?** The Versioning rule bumps on any change to the wire, with three exceptions. Taking each part in turn:

- **423 `Account closed`** is a new error answer from HTTP endpoints, and the join's answer before the upgrade is HTTP. The third exception covers a new refusal "provided nothing sent on an open connection changes and any other request a Radio could already send gets the same answer as before". The requests that now get 423 got archived answers only since #378 and #381 put in a stand-in for this RFC, and only for closed Accounts, which no Overline text describes. Every Radio treats an unknown refusal as the endpoint's failure, which the exception already requires. No bump.
- **The close reason `closed`** is sent on an open connection, so the third exception does not cover it, and the first covers only control messages. But close reasons have been added before without a bump: `removed` came with RFC 0006. Every Radio in the repository already treats a reason it doesn't know as a drop. The fold-in writes that down as a rule and adds close reasons to the first exception:

> - **A new control message or close reason.** Radios ignore messages they do not know, and treat a close with a reason they do not know as a drop ({{reconnecting}}), so adding either does not bump the version (`transcript`, `transcripts`, `private`, `channels` and `paused` were added this way, and the close reasons `removed` and `closed`).

and, in Connecting:

> A Radio MUST treat a close with a reason it does not know as a drop, and reconnect with its usual backoff ({{reconnecting}}).

The second sentence states what every Radio already does, so it costs nothing, and it lets the next close reason be added the same way. If the rewording is turned down, the close reason can be dropped: the service closes with a reason old Radios already reconnect on, and a new Radio learns from the 423 (open question 7).

**`joined`'s `v` and the Frame `version` byte** stay 1. No message or Frame changes.

**The move.** The service first. Its `resolve` and `resolveRef` stop answering `archived` for a closed Account. It answers 423 at the points above, and the Channel objects close with `closed`. Radios then learn the line, in any order. The service change alone stops today's R1 loop.

## Tests

| Lane | Closing | 423 | Opening again, and erasure | Old Radios |
|---|---|---|---|---|
| service | Suspending, and starting a deletion, close every connection on every Channel of the Account with `1000 closed`, by reference and by name; no connection of another Account is touched | Each row of the table answers 423 `Account closed` with `Retry-After: 60`, JSON or plain text as the endpoint does; a removed key still gets 410 and an unknown one 403; `/radio/pair` and `/radio/sign-out` answer as before; no answer says suspended, deleting, or a date | After restore or cancel, every request answers as before; restoring a suspension under a deletion still answers 423; after erasure a signed request gets 403 `Not paired` | `/radio/channels` never answers 404 or `archived` for a closed Account |
| R1 | On `closed` shows CLOSED and the line, keeps its list and key, and waits 60 s | On 423 waits `Retry-After`, checks every `Retry-After` while in use, never shows pairing | Returns to its Channel on a 200 list; shows pairing on 403 | An R1 built before this reconnects with backoff and shows CONNECTING, with no loop |
| web | On `closed` shows the line and reconnects with backoff | Once talk.html fetches a Channel list, a 423 list shows the line | The same | Today's talk.html reconnects as before |
| puck | Shows the line if its screen has room | Logs the 423 and backs off | Rejoins when open | Today's puck logs and reconnects |

## Security and privacy

- **The reason is not on the wire.** A Radio is often held by someone who is not a Person of the Account, such as a child or a grandparent, and sits on a kitchen bench. "Suspended" says those running the service found something wrong. "Being deleted" says an Owner is ending it. Either is the Account's business, told to its Persons in the Portal by name and role, not to everyone within earshot of a Radio. One word, `closed`, tells the Radio all it needs.
- **No date reaches a Radio.** The deletion's erase date is shown to Persons in the Portal, where an Owner can act on it. A Radio cannot act on it, and a suspension has no date at all.
- **Only the Account's own Radios learn it.** The 423 is answered only after the signature and key checks, so it says nothing to a stranger. Joins by name resolve within the one hack-day Account, as before. The tenant-isolation suite (#289) should cover a closed Account's answers.
- **Less traffic, and nothing kept.** Radios of a closed Account stop sending Turns, and `/transcribe` refuses before it reads the body, so no audio is read, transcribed or kept. Today's R1 loop, a signed request a second, stops.
- **Erasure stays erasure.** After the 30 days the keys are gone, and the 403 is an unknown key's answer. The service keeps no mark that a Radio was ever in that Account in order to say "erased", which a 410 or a new answer would need.

## Alternatives

- **Two words, `suspended` and `deleting`.** It tells a Radio why. But the Radio does the same thing either way, an Account can be both, and the reason is exactly what the people near a Radio should not be told. Open question 1.
- **Keep `archived`, and fix only the wording in the spec.** No new wire. But it tells Members their Channel was archived, and it keeps today's R1 loop, because `archived` and 404 both mean "fetch the list", and the list hasn't changed.
- **`/radio/channels` answers 200 with an empty list.** Old Radios would stop joining. But an empty list sends a code-paired R1 to its pairing screen with a fresh Pairing code, which is the one place it must not go. Open question 2.
- **`/radio/channels` answers 200 with the list and `"closed":true`.** A new field in an existing answer. Old Radios ignore it and join, get 423, and back off, so it works. But it is two requests where one does, and a list a Radio may not use is a strange answer. Open question 2.
- **Another status.** 403 sends today's R1 to its pairing screen (`ChannelPlan.refused` maps every 403 there), and already means `Not paired`. 404 makes it fetch its list, and loops as today. 410 makes it throw its key away. 503 says the service is unwell, and would page whoever watches its errors. 409 already means a full Channel or Private, so a Radio reading it learns little. 451 is for legal demands. 423 Locked ([RFC 4918] section 11.3) means "the resource is locked", which is what a closed Account is, and every Radio today handles it as a plain failure. Open question 3.
- **Keep connections open, and send a control message,** say `{"t":"closed","on":true}`, refusing the Floor until `on: false`. Radios would learn of reopening at once. But it changes a Floor rule, keeps a closed Account's connections and Channel objects alive, and keeps them working for weeks for an Account that may be erased. Open question 4.
- **Tell a Radio when it reopens with a push.** There is no connection to push on, and no Radio has a push channel. Checking every 60 seconds costs one signed request a minute per Radio, while it is in use.
- **The erase date on the wire,** for a deletion only. A Radio might say "Closing on 4 January". It would tell the household before the Owner chose to, and nothing on the Radio can act on it. Open question 5.
- **410 after erasure.** The service would have to keep every erased key to say "removed", which is keeping data that erasure promised to drop. 403 `Not paired` is right, and is what the service does today.

## Open questions

1. **One word, `closed`, or two, `suspended` and `deleting`?** *Recommendation:* one word. The Radio does the same thing either way, an Account can be both, and the reason belongs to the Account's Persons in the Portal, not to everyone near a Radio.
2. **What does `/radio/channels` answer while closed: 423, an empty list, or the list with a flag?** *Recommendation:* 423 `Account closed` with `Retry-After`. An empty list sends a code-paired R1 to its pairing screen, and the list with a flag needs a second refused request.
3. **423, or another status?** *Recommendation:* 423. It is the only common status no Radio in the repository acts on specially, so old Radios back off rather than loop, pair or drop their key, and its meaning, locked, fits.
4. **Tell a Radio when the Account opens again, or let it check?** *Recommendation:* let it check, every `Retry-After` (60 s) while in use and once when it comes back. A closed Account has no connections to send on, and keeping them open to send one would keep closed Channels running for up to 30 days.
5. **Should a Radio learn the deletion's erase date?** *Recommendation:* no, nor the reason. The Portal tells Persons, by role. A suspension has no date anyway.
6. **May a Person sign a Radio in to a closed Account?** *Recommendation:* no. `POST /radio/sign-in` answers 423 `Account closed` and writes nothing, as Invites are refused (#345). `choose` still lists the Account, since the Person knows their Accounts anyway, and the Radio shows the line if they choose it.
7. **`overline.v1`, with close reasons added to the first Versioning exception and the rule that an unknown close reason is a drop?** *Recommendation:* yes. Every Radio already does this, and `removed` was added the same way. If it is turned down, drop the `closed` reason and keep only the 423.
8. **After erasure, 403 `Not paired` as today?** *Recommendation:* yes. Erasure means the keys are gone, and a 410 would mean keeping them.

## Decision

Accepted on 6 December 2026 by Chris Barlow and Richard Fortune. PR #391 brought it in as a draft.

The open questions, each settled as recommended:

1. One word, `closed`, for a suspension and a deletion alike. The reason belongs to the Account's Persons in the Portal.
2. `/radio/channels` answers 423 `Account closed` with `Retry-After`, in place of the list: not an empty list, and not the list with a flag.
3. 423 Locked.
4. No message when the Account opens again. A Radio checks every `Retry-After` (60 s) while in use, and once when it comes back into use.
5. No erase date and no reason reach a Radio.
6. A Person may not sign a Radio in to a closed Account: `POST /radio/sign-in` answers 423 `Account closed` and writes nothing. `choose` still lists the Account.
7. `overline.v1`, with close reasons added to the first Versioning exception and the rule, in Connecting, that a Radio treats a close with a reason it does not know as a drop. The `closed` reason stays.
8. After erasure, 403 `Not paired`, as today.

The wire is in `docs/protocol.md` (Closed Accounts, a new section; the `closed` close reason and the unknown-reason rule in Connecting; the 423 row in the answers of the join, `/radio/channels`, `/radio/sign-in`, `/radio/push`, `/transcribe` and `/transcripts`; where the check sits in Unknown and Removed Keys; Versioning; Security and Privacy Considerations). The fold-in also adds what RFC 0005's Decision left for this one: the 423 row on `/radio/push`, and no push while the Account is closed. What a Radio shows is in `docs/client-behaviour.md` (Account closed).

[RFC 4918]: https://www.rfc-editor.org/rfc/rfc4918
[RFC 9110]: https://www.rfc-editor.org/rfc/rfc9110
