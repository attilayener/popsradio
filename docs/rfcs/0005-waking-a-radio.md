# RFC 0005: Waking a Radio for a Turn

Status: accepted; folded into the spec by #410
Issue: #296
Authors: Chris Barlow (drafted by Chris's agent)

## Summary

A phone that isn't in front holds no connection, so today it hears nothing. This RFC lets the Channel service wake it for a Turn, and lets it hear that Turn from its first word once it is on the Channel. It adds three things. A paired Radio registers a push token for one of its Channels with a new signed request, `POST /radio/push`; the first kind is Apple's Push to Talk token, `apns-ptt`. When a Turn starts on that Channel, the service sends a small push, carrying only the Channel's reference, to every registered Radio that isn't on the Channel, never to the Talker and never more than once per Turn. And a Radio that joins by reference with the new query parameter `replay=1` gets a new control message, `replay`, then the Frames of the Turn in progress from `seq` 0, sent at once, then the live ones, in order, with nothing doubled or skipped. A Turn that ended less than 10 seconds ago is replayed the same way, so a short Turn isn't over before the phone gets there. The service keeps at most one Turn per Channel, in memory only. The Floor doesn't change: the late Member is a listener. All of this stays `overline.v1` under the first and third Versioning exceptions. A Radio that knows none of it never registers and never asks, and sees no change.

## Motivation

The iOS Radio (spec #293) works while its app is open. Once it leaves the foreground, iOS suspends it within seconds and its WebSocket goes with it; keeping it alive with silent audio breaks App Review Guideline 2.5.4. Apple's answer for a walkie-talkie is the Push to Talk framework (iOS 16 and later): the app joins a Push to Talk channel with a person's tap, the system gives it an ephemeral APNs token, and a server wakes it with a push of type `pushtotalk`. The app then has to say at once who is talking, and the system turns on the audio session so it can play ([Creating a Push to Talk app](https://developer.apple.com/documentation/pushtotalk/creating-a-push-to-talk-app)). Chris decided on #294 to build foreground first, structured so Push to Talk plugs in (#310, #311).

Overline has nothing for either half of that:

- **No way to hand over a token.** The service doesn't know the phone exists while it is off the Channel, so it has nothing to push to.
- **A late Member hears only the rest.** The service forwards a Frame only to the Members on the Channel when it arrives. A push, the wake-up, a TLS handshake and a signed join take one to three seconds, so a woken phone would miss the first words of every Turn, and the whole of a short one. "Dinner's ready" is about a second long.

It meets:

- **A family member with an iPhone in their pocket,** who should hear Pop on the R1 without opening the app.
- **The tickets it feeds:** #312 (the service keeps tokens and pushes), #314 (the service replays a Turn to a late Member), #311 (the iPhone wakes for a push).
- **Later Radios that sleep:** an Android phone app with a high-priority FCM message, and possibly the puck, could use the same endpoint with another `kind` and the same `replay=1`.
- **Not the R1, talk.html or the puck today.** They stay on the Channel while in use, and never register or ask.

## The change on the wire

A new section, Waking a Radio, goes into `docs/protocol.md` after The Channel List, with the three parts below. `POST /radio/push` joins the Signed requests table, and `replay` joins Control Messages.

### Registering a push token

A paired Radio registers a token with a signed request ({{signing-a-request}}) to the service host. It carries no shared test token: the signature is enough, as for `/radio/channels`.

~~~
POST /radio/push?key=<key>&ts=<ts>&nonce=<nonce>&sig=<sig>
Content-Type: application/json

{"kind":"apns-ptt","token":"5f1c0e...9a","env":"production",
 "ref":"3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21"}
~~~

| Field | Type | Meaning |
|---|---|---|
| `kind` | string | What the token is for. `apns-ptt`: an APNs token from Apple's Push to Talk framework. Other kinds come by RFC |
| `token` | string or `null` | The token, as the platform gave it: for `apns-ptt`, its bytes in lowercase hex, 2 to 400 characters. `null` clears the Radio's token |
| `env` | string | `apns-ptt` only: `production` or `sandbox`, the APNs environment the app was signed for. A TestFlight or App Store build is `production`; a development build from Xcode is `sandbox` |
| `ref` | string | The Channel to be woken for, exactly as the Radio's Channel list gave it ({{the-channel-list}}). Absent when `token` is `null` |
{: title="/radio/push request"}

**One token per Radio, for one Channel.** A Radio has at most one token. A new registration replaces the old one, whatever its `kind`, `env` or `ref`. Apple's framework joins one Push to Talk channel at a time and gives a new token for it, so one is all a phone can use. A Radio that wants another Channel registers again with that `ref`.

The service answers:

~~~ json
{"state":"registered"}
~~~

or, for `"token":null`, `{"state":"cleared"}`. Clearing a Radio that has no token is not an error.

| Status | Body | When |
|---|---|---|
| 200 | `registered` or `cleared` | Above |
| 400 | `Bad push` | The body isn't JSON, a field is missing or breaks its rule, or `kind` is one the service doesn't know |
| 400, 401 | | A signature problem ({{signing-a-request}}) |
| 403 | `Not paired` | ({{unknown-and-removed-keys}}) |
| 404 | `No such Channel` | `ref` isn't on the Radio's Channel list. The Radio fetches its list again ({{the-channel-list}}) |
| 410 | `Removed` | ({{unknown-and-removed-keys}}) |
| 423 | `Account closed` | The Radio's Account is closed (RFC 0008) |
| 429 | `Too many` | More than 10 a minute from this key. Carries `Retry-After` in seconds |
{: title="/radio/push answers"}

**When a Radio registers.** A Radio SHOULD register each time the platform gives it a new token, each time it changes the Channel it is to be woken for, and each time it comes to the foreground with a token, so the service's copy stays fresh. It clears its token when it leaves the Push to Talk channel, or turns waking off. On a `410` from the service it makes a new key, as always, and needs to clear nothing: the service has already forgotten the token.

**When the service forgets a token,** without being asked:

- the Radio is removed, signs out, or is removed with its Person ({{unknown-and-removed-keys}});
- `ref` leaves the Radio's Channel list: unlinked, archived or deleted;
- the Account is erased (RFC 0008);
- APNs answers `410`, or `400` with `BadDeviceToken` or `DeviceTokenNotForTopic`.

Only paired Radios register. A Radio that joins by name has no key and no Channel list, and can't be woken.

### When the service pushes

When it sends `granted` for a Turn, the service sends one push to every Radio with a token registered for that Channel's reference that has no open connection to the Channel. It never pushes:

- to the Talker's Radio;
- to a Radio on the Channel now, joined by reference;
- more than once to a Radio for one Turn;
- more than 20 times to one Radio in any minute. Pushes past that are dropped, not queued;
- while the Account is closed (RFC 0008).

The push goes out after `granted` and `talking` have been sent, and MUST NOT delay them. It is sent once: the service does not retry a failed push, because `apns-expiration` is 0 and a late wake is no use.

**For `apns-ptt`,** the push is an APNs request ([Sending notification requests to APNs](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns)) to `api.push.apple.com`, or `api.sandbox.push.apple.com` for `env` `sandbox`, with token-based auth:

| Header | Value |
|---|---|
| `apns-push-type` | `pushtotalk` |
| `apns-topic` | The app's bundle id with `.voip-ptt` added, such as `nz.chrisbarlow.popsradio.voip-ptt`. The service's setting, not the Radio's |
| `apns-priority` | `10` |
| `apns-expiration` | `0` |
{: title="APNs headers for a Push to Talk push"}

and the body:

~~~ json
{"ref":"3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21"}
~~~

| Field | Type | Meaning |
|---|---|---|
| `ref` | string | The Channel a Turn has started on |
{: title="Push payload"}

That is all it carries: no Talker's name, no sender id, no `spurt`, no words, and never audio. A Radio MUST ignore payload fields it doesn't know, so later RFCs can add to it.

**What the woken Radio does** is client behaviour, but it shapes the payload, so here it is. Apple requires the app to answer the push at once, without the network, with the participant to show. The Radio shows the Channel name from its own Channel list ("kitchen") as the participant. It then joins `ref` with `replay=1`, and as soon as `replay` names the Talker it shows their name instead. A payload with a `ref` that isn't on its list, or that it can't read, it answers by leaving the Push to Talk channel, as Apple asks.

### Hearing a Turn from its start

**The service keeps one Turn per Channel.** From `granted`, it keeps a copy of each Frame it forwards for the Turn, in order, exactly as forwarded. It keeps them while the Turn goes on and for **10 seconds after its `end`**, then drops them. A new `granted` drops the last Turn's Frames at once, so it never holds more than one Turn. It keeps at most **3,000 Frames** (60 seconds, the Turn limit), and none past that. The copy is kept in memory only, never written to storage, and a service restart loses it.

**A Radio asks by joining with `replay=1`.** It is a new query parameter on the join by reference, inside the signed query like any other:

~~~
wss://<service host>/ref/<ref>/ws?token=<token>&replay=1&key=<key>&ts=<ts>
                                 &nonce=<nonce>&sig=<sig>
~~~

| Part | Rule |
|---|---|
| `replay` | By reference only. `1`: send me the kept Turn. Any other value is **400**. The join by name ignores it |
{: title="New connection URL part"}

**What the asking Radio gets.** Straight after `joined`, `transcripts` and, while paused, `paused`, the service sends `replay`, then the kept Frames from `seq` 0, all at once, then carries on as for any Member: the live Frames, `end`, and the rest. Nothing goes between `joined` and the last kept Frame, so no Frame is doubled or skipped at the join. A Radio that doesn't ask gets exactly what it gets today.

~~~ json
{"t":"replay","who":1,"name":"Pop","spurt":7,"frames":96}
~~~

~~~ json
{"t":"replay","who":1,"name":"Pop","spurt":7,"frames":61,"ended":"end"}
~~~

~~~ json
{"t":"replay","frames":0}
~~~

| Field | Type | Meaning |
|---|---|---|
| `frames` | integer | How many kept Frames follow straight after this message. `0` when no Turn is kept, and then no other field is sent |
| `who` | integer | The Talker's sender id, as in the Frames' `sender` |
| `name` | string | The Talker's name. For an ended Turn the Talker may be off the Channel, and their sender id given to someone else, so the Radio shows this name for this Turn |
| `spurt` | integer | The Turn's number, as in the Frames' `spurt` |
| `ended` | string | Only for a Turn that has already ended: its `end` reason. No `end` message follows for it: the last kept Frame is the end of the Turn |
{: title="replay"}

**How the Radio plays it.** The Radio plays the kept Frames from `seq` 0 at normal speed, starting 80 ms after the first one arrives, as for any Turn, then the live Frames straight after them. So it hears the whole Turn, a little behind the other Members: by as long as it took to come on the Channel. Its playout MUST be able to hold `frames` and every live Frame behind them, up to 3,000, and MUST NOT drop a kept Frame as late. For a Turn in progress it knows it has caught up when `end` comes and its playout runs dry; for an ended Turn, after the last kept Frame. Playing faster to catch up is client behaviour, and a later page may allow it.

**The Floor doesn't change.** The late Member is a listener. `joined`'s `talking` names the Talker while the Turn goes on, and `floor` is answered as for any Member: `denied` while someone holds the Floor, `granted` when it is free. The Floor can be free while the Radio is still playing what it was sent; what the Radio does if its person presses then is client behaviour (open question 6). Transcripts don't change: the Turn's `transcript` comes to every Member on the Channel, the late one included.

**Memory.** At most one Turn of at most 3,000 Frames per Channel: about 200 KB at codec 1, 1.9 MB at codec 0, and 4.5 MB in the worst case of 1,500-byte Frames, well inside a Durable Object's 128 MB. The burst to the late Radio is the same size, once.

## The APNs assumption

APNs takes HTTP/2 only ([Establishing a connection to APNs](https://developer.apple.com/documentation/usernotifications/establishing-a-connection-to-apns)). Whether a Cloudflare Worker's `fetch` reaches it over HTTP/2 is **not confirmed**; a Workers fork of `apns2` (`@fivesheepco/cloudflare-apns2`) suggests it can. This RFC assumes the service can send the push somehow. #312 proves the path against the sandbox first and posts what it finds on the issue before building on it. If a Worker can't, the fallback is a small relay that speaks HTTP/2, which the Worker calls with the token, headers and payload. That relay is inside the Channel service, so nothing in this RFC changes either way: the Radio's endpoint, the payload and the join stay as written.

A note for #312: a TestFlight build is signed for distribution, so its tokens are `production`, not `sandbox`. The sandbox needs a development build installed from Xcode, which needs a Mac. #312's "one real push reaches a TestFlight build in the sandbox" should read "in production".

## Compatibility and version

**Nothing changes for a Radio that doesn't use this.** The R1, talk.html and the puck never call `/radio/push` and never send `replay=1`, so every request they send gets the same answer as before, and nothing more is sent on their connections. The push goes to APNs, not to any Radio's connection.

**A Radio that knows this, with a service that doesn't:** `/radio/push` gets 404 (an unknown path), so the Radio can't be woken and says so. Today's service ignores query parameters it doesn't know, so a join with `replay=1` is accepted as a plain join: the Radio gets no `replay` and hears the live Frames only. A Radio that asked treats a first Frame or control message with no `replay` before it as "not replayed".

**Does this need `overline.v2`?** Taking each part in turn:

- **`replay`** is a new control message, sent only to a Radio that asked. The first exception covers it.
- **`POST /radio/push`** is a new endpoint, and its answers new refusals. The third exception covers it.
- **`replay=1`** is a new query parameter. The third exception covers it as long as "nothing sent on an open connection changes" is read, as RFC 0007 reads it, for the connections of Radios that don't send the parameter. For one that does, the Frames are the same Frames, byte for byte, in the same order, after a message it asked for. The only difference is that some arrive sooner than real time, which every Radio already has to absorb from uneven delivery.
- **The push payload** isn't sent on a connection at all. It is a new message to the Radio by another road, and like a control message a Radio MUST ignore fields it doesn't know.

**So: `overline.v1`, no bump.** `joined`'s `v` and the Frame `version` byte stay 1. The fold-in adds `replay` and `/radio/push` to the third exception's list of things "added this way", and notes that the exception allows a parameter that changes what its own sender gets on the connection, as long as no one else's connection changes.

**The move.** The service first: #314 (keeping and replaying, testable with any Radio that sends `replay=1`) and #312 (tokens and pushes). Then the iPhone, #311. Nothing else has to move.

## Tests

| Lane | Registering | Pushing | Replaying |
|---|---|---|---|
| service | Register, replace with a new token or `ref`, clear; 404 for a `ref` not on the list; 400 for a bad body; 429 past 10 a minute; the token is gone after the Radio is removed, the Channel leaves its list, or a fake APNs answers 410 or `BadDeviceToken` | A Turn start pushes once to each registered Radio off the Channel and to none on it, not to the Talker, never twice for one Turn, at most 20 a minute; `granted` isn't delayed; headers and JWT checked against a fake APNs | A Radio joining 1 s into a 3 s Turn with `replay=1` gets `replay` with the kept count, then every Frame from `seq` 0, with no gap or repeat; one without gets only the live ones; one joining 5 s after `end` gets the Turn with `ended`; at 11 s it gets `frames: 0`; a new `granted` drops the last Turn; nothing past 3,000 Frames; `replay=2` is 400; the smoke suite passes |
| ios | The token is registered with the right `env` and `ref`, again after a new token, and cleared on leaving | Payload parsing, and the push result for a known `ref`, an unknown one and a bad payload (`swift test`) | Plays the kept Frames then the live ones without a gap; shows `name`; with `frames: 0`, leaves; a locked iPhone hears an R1's Turn from its first word (a person's video, #311) |
| R1, web, puck | | | Unchanged: they never ask |

## Security and privacy

- **Tokens never leave the service.** A push token is kept with the Radio's record, is never logged, never shown in the Portal or to any Member, and never sent back on the wire. It is erased with the Radio and with the Account.
- **What Apple learns:** the token, that a push for this app went to this phone at this time, and the Channel's reference. Not who is talking, not their name, not the Channel name, and no audio or words: audio never goes through APNs. The reference is opaque and not a secret ({{security-considerations}}), but it is stable, so Apple could tell that pushes to several phones are for the same Channel. Leaving the Talker's name out costs a second or two of the lock screen showing "kitchen" instead of "Pop" (open question 3).
- **A Radio can only be woken for its own Channels.** The service checks `ref` against the Radio's Channel list at registration, and forgets the token when the Channel leaves it.
- **Waking can't be used to pester.** Pushes go only on a granted Turn, which only a Member on the Channel can start, once per Turn per Radio and at most 20 a minute. A Member tapping the button over and over wakes a phone that many times, as the R1 on the bench chirps that many times; the limit stops it becoming a flood.
- **Replay lets a late Member hear what was said before it came.** That is the point, and it is no more than it would have heard on the Channel: only a Member that joins by reference, with its own key, can ask, and it comes on the Channel like any other, so every Member sees it arrive with `member`. A Member can't ask for an older Turn than the last, or one more than 10 seconds over.
- **Audio is held a little longer.** The service already passes every Frame through its memory. Now it holds one Turn for as long as the Turn plus 10 seconds, in memory only, never in storage or a log. This applies on a Private Channel too: Private means no Turn is transcribed or kept, and a copy that lives in memory for seconds so a woken Member can hear it isn't keeping it (open question 7). With end-to-end sealing (#156), the kept Frames are sealed bytes like any others, and replay works unchanged.
- **The APNs key** (`.p8`) is a service secret, never in the repo, and its JWT is reused for up to an hour as Apple asks.

## Alternatives

- **No replay: the woken Radio hears only the rest of the Turn.** Simplest, and #311 would still work for long Turns. But a woken phone would miss the first words of every Turn and the whole of most short ones, which is most of what a family says.
- **Replay only a Turn in progress, dropping it at `end`,** as #314 was first written. It misses any Turn shorter than the time to wake and join, which for "Dinner's ready" is the whole Turn. Keeping it 10 seconds more costs one Turn's memory for 10 seconds. Open question 4.
- **A missed-message store:** keep the last Turn for 24 hours, as the Hack day shortcuts table hopes. It is a bigger privacy decision, wants storage rather than memory, and doesn't need a wake. It can grow from this later.
- **The service paces the replay** at 50 Frames a second instead of sending at once. The late Radio would stay just as far behind, and the service would need a timer per late Member. Sending at once lets the Radio choose, and is a few hundred kilobytes at most.
- **The Radio infers the catch-up,** with no `replay` message, from Frames arriving in a burst. It couldn't tell a replay from an old service, couldn't show the Talker of an ended Turn, and couldn't leave at once when nothing is kept. Open question 5.
- **Replay for everyone who joins mid-Turn,** with no parameter. An R1 coming on the Channel would suddenly hear a Turn from its start, behind the others, and a Radio rejoining after a short drop would hear words twice. Asking keeps it to Radios that need it.
- **A field in `joined`** instead of a `replay` message. A new field in an existing message isn't one of the Versioning exceptions, and the message is only for Radios that asked anyway.
- **The Talker's name in the push.** The lock screen shows "Pop" at once instead of the Channel name first. It gives Apple every Member's name and who talks when. Open question 3.
- **Several tokens, or several Channels, per Radio.** Apple's framework joins one channel at a time, so a phone can't use more than one. Another `kind` on another Radio is another Radio's token. Open question 2.
- **`DELETE /radio/push`** to clear. The signed text allows only `GET` and `POST`, and `"token":null` needs no change to it.
- **Pushes through a third-party service** (such as a push gateway). Another company would hold every token and see every wake.

## Open questions

1. **`POST /radio/push` with a JSON body, `kind` and `"token":null` to clear?** *Recommendation:* yes, as written, with `kind` so an Android `fcm` token can come later without a new endpoint.
2. **One token per Radio, for one Channel?** *Recommendation:* yes. Apple's framework allows one channel at a time; a phone that wants another Channel registers again.
3. **The Talker's name in the push?** *Recommendation:* no. The payload is only `ref`; the Radio shows the Channel name, then the Talker's name from `replay` a second or two later. Apple learns nothing about who is talking. Revisit if the first family beta finds the Channel name on the lock screen confusing.
4. **Keep the last Turn 10 seconds after `end`?** *Recommendation:* yes, 10 seconds, so a short Turn isn't over before a woken phone joins. It changes #314's "nothing is kept after `end`" to "nothing is kept 10 seconds after `end`". #311's video measures the real wake time; if it's often over 5 s, make it 15.
5. **A `replay` message, with `frames: 0` when nothing is kept?** *Recommendation:* yes. It names the Talker of an ended Turn, tells the Radio when it has the backlog, and lets a woken phone that has nothing to hear leave at once.
6. **What happens when a Member presses while still playing a replay?** *Recommendation:* client behaviour, not wire: the press cuts off what is left of the replay, as the person has chosen to talk, and the Floor is asked for as usual. A line in `docs/client-behaviour.md` on the fold-in.
7. **Replay on a Private Channel?** *Recommendation:* yes. The copy lives in memory for the Turn plus 10 seconds, is never stored, and a woken Member of a Private Channel should still hear the Turn. Private stays about Transcripts.
8. **Limits: 10 registrations a minute per key, one push per Radio per Turn, 20 a minute?** *Recommendation:* yes, as starting values the service can tune; none of them are seen by a Radio that behaves.
9. **`overline.v1`, with the third exception's note that a parameter may change what its own sender gets?** *Recommendation:* v1, as in Compatibility.

## Decision

Accepted on 5 December 2026 by Chris Barlow and Richard Fortune, in PR #395.

The open questions, each settled as recommended:

1. `POST /radio/push` with a JSON body, `kind`, and `"token":null` to clear.
2. One token per Radio, for one Channel. A phone that wants another Channel registers again.
3. No Talker's name in the push. The payload is only `ref`; the Radio shows the Channel name, then the Talker's name from `replay`. Revisit if the first family beta finds the Channel name on the lock screen confusing.
4. The last Turn is kept 10 seconds after `end`, in memory only. This changes #314's "nothing is kept after `end`" to "nothing is kept 10 seconds after `end`". If #311's video often measures a wake over 5 s, make it 15.
5. The `replay` message, with `frames: 0` when nothing is kept.
6. A press while playing a replay is client behaviour: the press cuts off what is left of the replay, and the Floor is asked for as usual.
7. Replay on a Private Channel: yes. Private stays about Transcripts.
8. The limits as proposed: 10 registrations a minute per key, one push per Radio per Turn, 20 a minute. The service may tune them.
9. `overline.v1`, with the third Versioning exception's note that a query parameter may change what its own sender gets on its connection.

#312 proves that APNs over HTTP/2 from a Worker works before anything depends on it, and its TestFlight check uses `production` tokens.

The wire is in `docs/protocol.md` (Waking a Radio, the `replay` message, the join's `replay` parameter, the Signed requests table and Versioning), and what a Radio shows is in `docs/client-behaviour.md` (Waking for a Turn). RFC 0008 (Account closed) is still a draft, so its 423 `Account closed` answer and "never while the Account is closed" for `/radio/push` and pushes are left for its fold-in.
