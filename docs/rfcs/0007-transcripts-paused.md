# RFC 0007: Telling a Radio its Account's Transcripts are paused

Status: accepted; folded into the spec by #PRNUM
Issue: #341
Authors: Chris Barlow (drafted by Chris's agent)

## Summary

Each Account gets a daily quota of transcribed minutes (spec #327: 15 by default, set by a Steward, counted per UTC day). Once it is used up, `/transcribe` answers **429** with `{"error":"Transcripts paused","resumes":<ms>}` and a `Retry-After` header, and transcribes, sends and keeps nothing. A new control message, `paused`, tells every Member on every Channel of the Account that Transcripts are paused and when they resume, and tells them again if they resume early, so every Radio can show "Transcripts paused until 1:00 pm" without first sending a Turn. Turns don't change: the Floor, Frames and sounds work exactly as before, and the radio never goes quiet because of cost. All of this stays `overline.v1`, under a reworded third Versioning exception. A Radio that knows none of it ignores `paused`, and treats the 429 as it treats any failed transcription today: that Turn has no Transcript.

## Motivation

Pop's Radio is opening a beta to other families, teams and friend groups (spec #327). Transcription runs on Workers AI and costs money by the minute of audio, so each Account gets a daily quota. Spec #327 decided what happens past it:

> Past it, Turns still go through; transcription is skipped and Radios are told Transcripts are paused until 00:00 UTC. Owners see today's use.

and user story 51:

> As a Person in an Account over its daily quota, I want to keep talking, with the Radio saying Transcripts are paused until tomorrow, so that the radio never goes silent because of cost.

Today the wire has no way to say this. Every Radio would see its Transcripts stop without a reason: the Talker's Radio would get an error it reads as "transcription failed" (talk.html shows "(No Transcript: HTTP 502)" in its list today, the R1 and the puck only log it), and listening Members would see nothing at all, and might think the service is broken or that Private was turned on.

It meets:

- **Every Member of a busy Account,** on any Radio, once the day's minutes are used.
- **The Talker,** whose Turn's POST is the one refused.
- **Members who are only listening,** who send nothing to `/transcribe` and so would otherwise never find out.
- **Older Radios** that miss the update: R1 builds, the puck and talk.html as they are today.

Owners seeing today's use is the Portal's business, between the Portal and the service, and is not Overline.

## The change on the wire

### Past the quota, /transcribe answers 429

When the Account a `/transcribe` request resolves to has used up today's quota, the service answers:

~~~
HTTP/1.1 429 Too Many Requests
Content-Type: application/json
Retry-After: 9960
Date: Sat, 05 Dec 2026 21:14:00 GMT

{"error":"Transcripts paused","resumes":1796515200000}
~~~

| Field | Type | Meaning |
|---|---|---|
| `error` | string | `Transcripts paused`, in sentence case as the service's other errors |
| `resumes` | integer | When the Account's Transcripts resume, in milliseconds since 1970-01-01T00:00:00Z: the next 00:00 UTC. Here 2026-12-06T00:00:00Z |

`Retry-After` is in whole seconds, rounded up, to `resumes` ([RFC 9110] section 10.2.3), as the other 429s on the wire are. It is there for anything generic that reads it. A Radio reads `resumes`.

The service transcribes, sends and keeps nothing for a refused Turn. Every `/transcribe` that would run transcription counts against the Account it resolves to: with `ref` or `channel`, and without them (the words-only answer), signed or with the token.

**Where the check sits.** The service checks the quota after the request is authorised and its Channel resolved, and after the Private check, before it reads the body:

1. The token, or the signature and the key: 401, 403, 410 as today.
2. The parameters and the Channel: 400, 404 as today.
3. The Channel is Private: **409**, as today. Private wins, because a Private Turn should never have been sent at all.
4. The Account's quota is used up: **429** `Transcripts paused`. New.
5. The body: 413, 400 `Not a WAV`, as today.
6. Transcription: 200, or 502.

So the row added to the `/transcribe` answers table is:

| Status | Meaning |
|---|---|
| 429 | `Transcripts paused`: the Account's quota of transcribed minutes for today is used up. The body carries `resumes`, and `Retry-After` the seconds to it. The Turn has no Transcript, and the Radio MUST NOT send it again ({{transcripts-paused}}) |

**The Turn that crosses the line is transcribed in full.** The service decides by the Account's use when the POST arrives. A Turn that starts inside the quota is transcribed and sent, even if its minutes take the Account past it; the next one is refused. A Member never gets half a Transcript.

**`/transcripts` doesn't change.** Reading kept Transcripts costs no transcription and isn't limited by the quota. Neither do `transcript` and `transcripts` on the connection, nor `joined`.

### The `paused` control message

Sent from the service, on every connection on every Channel of the Account, joined by reference or by name:

~~~ json
{"t":"paused","on":true,"resumes":1796515200000}
~~~

~~~ json
{"t":"paused","on":false}
~~~

| Field | Type | Meaning |
|---|---|---|
| `on` | boolean | `true`: the Account's Transcripts are paused. `false`: they have resumed early |
| `resumes` | integer | With `on: true` only: when they resume, in milliseconds since 1970, as in the 429. Absent with `on: false` |
{: title="paused"}

**When the service sends it:**

- **`on: true`, to everyone,** as soon as the Account's quota is used up: when the Turn that crosses the line has been transcribed, and when a Steward lowers the quota below today's use.
- **`on: true`, to the Radio coming on the Channel,** straight after `joined` and `transcripts`, while the Account is paused. Nothing is sent on joining when it isn't.
- **`on: false`, to everyone,** only when Transcripts resume before `resumes`: a Steward raises the quota above today's use. The service does not send it at 00:00 UTC.

**What a Radio does with it** (a new subsection of Transcripts, `{{transcripts-paused}}` above):

- A Radio keeps one piece of state for the Account: paused until `resumes`, or not paused.
- **`paused` with `on: true`** sets it, with that `resumes`. **`on: false`** clears it.
- **At `resumes`** the Radio clears it by itself. It reads the time by the service's clock: its own clock plus the difference from the last `Date` it saw ({{signing-a-request}}). That is why the service needs no alarm on every Channel at midnight.
- **Coming on the Channel** (every `joined`), a Radio clears it first: if the Account is still paused, the service's `paused` follows straight after `transcripts`. So a Radio that was away when Transcripts resumed early doesn't keep a stale pause.
- **A 429 `Transcripts paused` from `/transcribe`** sets it too, with the answer's `resumes`, so the Talker knows even if it missed the message.
- **While it is set,** a Radio SHOULD NOT POST its Turns to `/transcribe`. It saves sending up to 2 MB that the service will refuse. It is SHOULD, not MUST as for Private, because the service refuses by its own count either way, and a Radio whose clock is off would at worst send one Turn that is refused.
- **A Radio MUST NOT send a refused Turn again,** at `resumes` or ever. Sent tomorrow, it would land in the Channel hours late, out of order, and on tomorrow's minutes.
- **The Floor, Frames, Turns and sounds don't change.** A Radio MUST NOT stop, delay or refuse a Turn because Transcripts are paused.

### What a Radio shows

This is client behaviour, not wire, and goes into `docs/client-behaviour.md` on the fold-in, where either person can change it later. It is here so the RFC can be read as a whole:

- **A steady line where the newest Transcript sits:** "Transcripts paused until 1:00 pm". The time is `resumes` in the Radio's own time zone, in the format it shows Transcript times in, with "tomorrow" when it falls on the next day there. 00:00 UTC is 1:00 pm in New Zealand in summer, and 4:00 pm the day before in California, so the Radio never says "until midnight" or "until tomorrow" on its own. Older Transcripts stay listed above it.
- **No sound, no colour, nothing on the talk button.** Nobody on the Channel did anything, so there is no chime as there is for Private. The screen states and sounds of every Turn are as before.
- **The Talker whose Turn was refused** sees the same line, not an error. talk.html's "(No Transcript: HTTP 429)" is what an old talk.html shows; a new one shows the line.
- **When it clears,** at `resumes` or on `on: false`, the line goes quietly, and the next Turn's Transcript appears as usual.
- **A dimmed screen is not brightened** for it, and a sleeping R1 is not woken.
- **The Private chip is separate.** A Private Channel shows its chip as before; the paused line shows as well, since it is about the Account, and matters as soon as Private is turned off.

## Compatibility and version

**Nothing changes for an Account under its quota.** Every request gets the same answer as before, and no `paused` is ever sent.

**A Radio that doesn't know this RFC degrades safely.** All three Radios in the repository today were checked:

- **It ignores `paused`,** as every Radio MUST ignore a message with a `t` it doesn't know ({{control-messages}}).
- **It treats the 429 as any other failed POST,** and none of them retries: the R1 (`Transcriber.post` throws on anything but 200, and `ChannelClient` logs it), the puck (`rec_task` logs the status), and talk.html (`sendTurn` throws, and `talk.js` shows "(No Transcript: HTTP 429)" in the Talker's own list). So the Turn has no Transcript, which is exactly what the service decided.
- **Its Turns are untouched,** because transcription happens over HTTP after the Turn has ended, never on the connection.

What an old Radio loses is only the reason: listening Members see Transcripts stop without being told why, until they update.

**Does this need `overline.v2`?** The spec's Versioning rule says any change to the wire bumps the version, with three exceptions. Taking each part in turn:

- **`paused`** is a new control message. The first exception covers it: no bump.
- **The 429 on `/transcribe`** is a new answer to a request a Radio could already send. The third exception, as worded today, covers a new endpoint or parameter "provided every request a Radio could already send gets the same answer as before". A POST from a Radio that knows nothing of quotas now gets 429 where it got 200. Read strictly, that bumps.

But a bump buys nothing here, for the same reason RFC 0004 gave. The version is the subprotocol agreed in the handshake, so both ends know what the messages and Frames on that connection mean. The 429 is an HTTP answer outside any connection, and nothing on the connection changes. `/transcribe` already has refusals that any Radio must handle and that mean "this Turn has no Transcript": 409 for Private, 413 for too long, 502 for a failed transcription. The 429 asks an old Radio to do nothing it doesn't already do for those. And a bump would cost a second subprotocol with identical messages and Frames, and the still unsettled question of how Radios of two versions share a Channel, for a difference that doesn't exist on the connection. Nothing has shipped outside our own Radios, and `overline.v1` isn't submitted yet (#159).

**So: `overline.v1`, no bump.** The fold-in rewords the third exception to cover a new refusal, and adds the rule that makes new refusals safe:

> - **A new endpoint, query parameter or refusal.** A new path or query parameter, or a new error answer from an HTTP endpoint, does not bump the version, provided nothing sent on an open connection changes and any other request a Radio could already send gets the same answer as before. A Radio that doesn't know a new path or parameter never uses it, and a service that doesn't know it refuses it before any upgrade. A Radio that doesn't know a new error answer treats it as the endpoint's failure (signed requests, pairing, the Channel list and joining by reference were added this way, and the quota's 429 on `/transcribe`).

and, under Transcripts:

> A Radio MUST treat an answer from `/transcribe` that it doesn't know as a failure for that Turn: the Turn has no Transcript, and the Radio does not send it again.

The second sentence states what every Radio already does, so it costs nothing, and it is what lets the next refusal be added the same way. If the rewording is turned down, this RFC is `overline.v2` on its own (open question 6).

**`joined`'s `v` and the Frame `version` byte** stay 1. No field is added to `joined`: the state arrives as a `paused` straight after it, as `transcripts` does, so the change is only a new message.

**The move.** The service first: the quota, the 429 and `paused`. Radios then learn to show the line, in any order. Until each does, it behaves as above.

## Tests

| Lane | Past the quota | `paused` | Old Radios |
|---|---|---|---|
| service | `/transcribe` answers 429 `Transcripts paused` with `resumes` at the next 00:00 UTC and `Retry-After` the seconds to it; Whisper isn't called and nothing is sent or kept; a Private Channel still answers 409; the Turn that crosses the line is transcribed and sent in full; `/transcripts` still answers 200; another Account's Radios are still transcribed | Crossing the line sends `on: true` to every connection on every Channel of the Account, by reference and by name, and to none of another Account; a join while paused gets `joined`, `transcripts`, then `paused`; a join while not paused gets no `paused`; a Steward raising the quota sends `on: false`, lowering it below use sends `on: true` | |
| R1 | On 429 shows the line and doesn't resend | Shows the line in local time, stops POSTing, clears at `resumes` by the service's clock and on `on: false`, clears on rejoin unless `paused` follows; Turns and sounds unchanged | An R1 built before this logs the 429 and carries on talking |
| web | The same | The same | Today's talk.html shows "(No Transcript: HTTP 429)" and carries on |
| puck | Logs it and doesn't resend | Stops POSTing while paused; shows the line if its screen has room | Today's puck logs the 429 |

## Security and privacy

- **What `paused` tells a Member:** that their own Account has used today's minutes, and when it resumes. Every Account resumes at the same 00:00 UTC, so `resumes` says nothing about the Account. It carries no counts: today's use is for Owners in the Portal.
- **It goes only to the Account's own Channels.** A Radio in one Account never learns anything about another Account's quota. The tenant-isolation suite (#289) should include it.
- **A refused Turn's audio** is not read, not transcribed and not kept. The service refuses before it reads the body.
- **Fewer uploads.** Radios that know they are paused stop sending their audio to the service for the rest of the day, which is a small privacy gain.
- **Nothing new is logged** beyond the per-Account count of transcribed minutes, which the quota needs anyway.

## Alternatives

- **200 with `{"text":""}`,** as for a Turn with no speech. Safest of all for old Radios, which would show nothing. But it says the Turn was heard and had no words, which is false; it hides the reason from Radios that know; and a 2xx for a refusal misleads logs and monitoring. A `"paused"` field in a 200 would fix the second point but not the others. Open question 1.
- **Another status.** 403 already means `Not paired`, and a Radio acts on it by showing its pairing screen, which would be wrong. 402 Payment Required suggests the beta costs money, which it doesn't. 503 says the service is unwell, and invites retrying. 429 is the HTTP status for "you have sent too many requests in a given amount of time" ([RFC 6585] section 4), which is what a daily quota is, and the wire already uses it with `Retry-After`.
- **No `Retry-After`.** It would stop a naive client from waiting and resending a Turn tomorrow. But no Radio in the repository acts on it, the rule against resending is explicit, and leaving it off a 429 is surprising. Open question 2.
- **`resumes` as an ISO 8601 string,** `"2026-12-06T00:00:00Z"`. Easier for a person reading a log, but every other time on the wire (`at`, `expires`) is milliseconds since 1970, and the puck would have to parse a date. Open question 3.
- **No message: a Radio learns only from the 429.** Simpler, and the Talker finds out. But Members who only listen would never know, and every Radio would keep uploading Turns all day only to be refused. Open question 4.
- **A field in `joined`** (`"paused":1796515200000`) instead of a message after it. One message fewer, but a new field in an existing message isn't one of the Versioning exceptions, and the message is needed anyway for the change while Members are on.
- **The service sends `on: false` at 00:00 UTC.** Exact, but needs an alarm on every Channel of every paused Account at the same moment, every day. Every Radio already has the service's clock and `resumes`, so it can clear itself.
- **Radios MUST NOT POST while paused,** as for Private. Saves the same uploads, but a Radio with a stale pause would then drop a Turn the service would have transcribed. With SHOULD, the service's 429 is the one rule that matters. Open question 5.

## Open questions

1. **429 with a JSON body, or 200 with empty words?** *Recommendation:* 429 `Transcripts paused` with `resumes`, as written. Every Radio in the repository handles it safely today.
2. **Send `Retry-After`?** *Recommendation:* yes, in seconds to `resumes`, as on the other 429s, with the rule that a Radio MUST NOT resend a refused Turn.
3. **`resumes` as milliseconds since 1970, or an ISO 8601 string?** *Recommendation:* milliseconds, as every other time on the wire.
4. **A `paused` control message, or only the 429?** *Recommendation:* the message, sent on crossing the line, after `joined` while paused, and `on: false` only when Transcripts resume early.
5. **Should a Radio stop POSTing while paused?** *Recommendation:* SHOULD NOT POST, as written; the service's 429 is the rule.
6. **`overline.v1` with the third exception reworded to cover a new refusal, or `overline.v2`?** *Recommendation:* v1, with the wording and the "unknown answer is a failure" rule in Compatibility.
7. **Is the Turn that crosses the line transcribed?** *Recommendation:* yes, in full, so no Member gets half a Transcript and the service needs no audio length before it starts. The quota code counts it.
8. **The UTC day, or the Account's own day?** Spec #327 decided 00:00 UTC, which for a New Zealand family is 1:00 pm. *Recommendation:* keep UTC, since `resumes` lets every Radio show the right local time, and an Account's day could be an RFC of its own later without changing this message's shape.

## Decision

Accepted on 5 December 2026 by Chris Barlow and Richard Fortune.

The open questions, each settled as recommended:

1. Past the quota, `/transcribe` answers 429 `Transcripts paused` with `resumes`, not 200 with empty words.
2. The 429 carries `Retry-After`, in seconds to `resumes`, with the rule that a Radio MUST NOT resend a refused Turn.
3. `resumes` is milliseconds since 1970, as every other time on the wire.
4. The `paused` control message, sent on crossing the line, after `joined` and `transcripts` while paused, and `on: false` only when Transcripts resume early.
5. A Radio SHOULD NOT POST while paused; the service's 429 is the rule.
6. `overline.v1`, with the third Versioning exception reworded to cover a new refusal, and the rule that a Radio treats an answer from `/transcribe` it doesn't know as a failure for that Turn.
7. The Turn that crosses the line is transcribed in full, and the quota counts it.
8. The quota's day is the UTC day. An Account's own day could be an RFC of its own later, without changing this message's shape.

The wire is in `docs/protocol.md` (the `paused` message, Transcripts Paused, the `/transcribe` answers and Versioning), and what a Radio shows is in `docs/client-behaviour.md`.

[RFC 6585]: https://www.rfc-editor.org/rfc/rfc6585
[RFC 9110]: https://www.rfc-editor.org/rfc/rfc9110
