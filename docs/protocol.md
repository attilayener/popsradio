---
title: "Overline: A Lightweight Push-to-Talk Radio Protocol"
abbrev: Overline
docname: draft-barlow-overline-00
category: exp
submissiontype: independent
ipr: trust200902
# Independent Stream: no IETF area or working group.
keyword:
  - push-to-talk
  - WebSocket
  - voice
stand_alone: yes
pi: [toc, sortrefs, symrefs]

author:
  - name: Chris Barlow
  - name: Richard Fortune

normative:
  RFC3986:
  RFC5234:
  RFC6455:
  RFC8259:
  RFC9110:

informative:
  RFC6716:
  RFC8446:
  CLIENT-BEHAVIOUR:
    title: "Overline client behaviour"
    target: https://github.com/cgbarlow/popsradio/blob/main/docs/client-behaviour.md
    date: false

--- abstract

Overline is a lightweight push-to-talk radio protocol. A person holds a button,
speaks, and every other Radio on the same Channel hears them. Each Radio keeps one
WebSocket to a Channel service, which grants the Floor to one Talker at a time and
passes that Talker's audio Frames to every other Member unchanged. This document
specifies the connection, the JSON control messages, the binary audio Frame, the
turn-taking rules, and the Transcript and Private features.

--- middle

# Introduction

Overline is the wire protocol between every Radio and the Channel service. Any
Radio that follows it can talk to any other, whatever its hardware: a phone app, a
small embedded radio, or a web browser.

In outline:

- **One WebSocket per Radio per Channel,** over TLS on port 443, to the Channel
  service.
- **JSON text messages for control, binary messages for audio.** The control
  messages `floor`, `granted`, `denied`, `talking` and `end` carry the
  turn-taking, and `joined` and `member` say who is on the Channel.
- **An 8-byte header on every audio Frame,** readable by the service, followed by
  the audio.
- **The service enforces the Floor:** one Talker at a time, and it drops audio
  from anyone else. It passes audio on byte for byte and never changes it.

This version carries some shortcuts taken for early testing: raw 16 kHz audio
instead of Opus, TLS only with no end-to-end sealing, and a shared test token
instead of per-Radio sign-in. {{hack-day-shortcuts}} lists each one and what
replaces it. They must all be replaced before this document is submitted.

What a Radio shows on its screen and which sounds it plays are not part of this
specification. They are described in {{CLIENT-BEHAVIOUR}}.

Open (hands-free) mode, in which a Radio talks without a button held, needs its
own Floor rule and is not part of this version.

## Requirements Language

{::boilerplate bcp14-tagged}

## Terminology

Radio:
: Any device a person talks and listens through, such as a phone app, an
  embedded radio or a web browser. The client side of this protocol.

Channel:
: A named group of Radios that hear each other.

Member:
: A Radio linked to a Channel. A Member is **on the Channel** while it has an
  open connection to it.

Channel service (the service):
: The server side of this protocol. It runs the Floor and passes Frames between
  the Members of each Channel.

Floor:
: The right to talk on a Channel. Only one Member holds it at a time.

Talker:
: The Member that holds the Floor.

Turn:
: One hold of the talk button by the Talker, from `granted` to `end`. Numbered on
  the wire by the `spurt` field.

Frame:
: 20 ms of audio in one binary WebSocket message, with its 8-byte header.

Talk button:
: The control a person holds to talk: a physical button, or one on a screen.

Pre-roll:
: The audio a Radio captures between the talk button going down and `granted`
  arriving, sent at the start of the Turn.

Transcript:
: The words of one Turn, made once from the Talker's recording and sent to every
  Member of the Channel.

Sender id:
: A small integer the service gives each connection, used in control messages
  (`id`, `who`, `you`) and in the Frame header (`sender`).

The ABNF in this document uses the notation of {{RFC5234}}.

# Connecting

A Radio opens one WebSocket {{RFC6455}}:

~~~
wss://<service host>/channel/<channel>/ws?token=<token>&name=<name>
~~~

| Part | Rule |
|---|---|
| `channel` | 1 to 32 characters from `a-z`, `0-9` and `-` |
| `name` | The name others see and hear, 1 to 32 characters, percent-encoded {{RFC3986}} |
| `token` | The shared test token ({{hack-day-shortcuts}}). Sent in the query because browsers cannot set headers on a WebSocket |
{: title="Connection URL parts"}

~~~ abnf
channel = 1*32( %x61-7A / DIGIT / "-" )
~~~

The service MUST answer before the upgrade with HTTP {{RFC9110}} status **401**
for a wrong token, **400** for a bad channel or name, and **409** when ten
Members are already on the Channel. (A browser cannot see these codes, only that
the connection failed.)

**One connection is one Channel.** To change Channel, a Radio closes its
connection and opens a new one. A Channel holds up to ten Members.

There is no client "join" message: the Channel and name in the URL do that job,
and `joined` ({{joined}}) is the answer.

## Keeping the Connection Alive

A Radio MUST send the text message `{"t":"ping"}` every 30 seconds. The service
MUST answer `{"t":"pong"}`. If no `pong` arrives within 10 seconds, the Radio
MUST treat the link as down and reconnect.

The service answers `ping` without waking any per-Channel state, so that idle
Radios cost nothing. The 30-second interval keeps mobile network address
mappings open, which expire after a median of 65 seconds.

## Reconnecting

After any drop, a Radio MUST wait 1 second before reconnecting, doubling the wait
each time up to 30 seconds, and MUST add up to 1 second of random delay each
time, so that a service restart does not bring every Radio back at the same
instant.

# Control Messages

Every control message is a JSON {{RFC8259}} object in a WebSocket text message,
with its type in the field `t`. Radios and the service MUST ignore fields they
do not know, and MUST ignore messages with a `t` they do not know, so that later
versions can add to them.

In the tables below, a "field" is a member of the JSON object, and "integer" is
a JSON number with no fraction. A sender id is the same number that appears in
the Frame's 2-byte `sender` field ({{audio-frames}}).

## From the Service

### joined

Sent to the new Radio straight after it connects.

~~~ json
{"t":"joined","v":1,"you":3,
 "members":[{"id":1,"name":"Alice"},{"id":3,"name":"Bob"}],
 "talking":null,"private":false}
~~~

| Field | Type | Meaning |
|---|---|---|
| `v` | integer | The protocol version: 1 for this document |
| `you` | integer | This Radio's sender id |
| `members` | array of `{"id":integer,"name":string}` | The Members on the Channel now, this Radio included |
| `talking` | integer or `null` | The sender id of whoever holds the Floor, or `null` |
| `private` | boolean | The Channel's mode: `true` for Private, `false` for Transcribe ({{private}}) |
{: title="joined"}

### member

Sent to every other Member when a Member comes on the Channel or goes off it.

~~~ json
{"t":"member","id":3,"name":"Bob","present":true}
~~~

| Field | Type | Meaning |
|---|---|---|
| `id` | integer | The Member's sender id |
| `name` | string | The Member's name |
| `present` | boolean | `true` when it comes on the Channel, `false` when it goes off |
{: title="member"}

### granted

Sent to the requester: the Floor is now theirs.

~~~ json
{"t":"granted"}
~~~

### denied

Sent to the requester: someone else holds the Floor.

~~~ json
{"t":"denied","who":1}
~~~

| Field | Type | Meaning |
|---|---|---|
| `who` | integer | The sender id of the Member holding the Floor |
{: title="denied"}

### talking

Sent to everyone except the Talker: a Turn has started.

~~~ json
{"t":"talking","who":1}
~~~

| Field | Type | Meaning |
|---|---|---|
| `who` | integer | The Talker's sender id |
{: title="talking"}

### end (from the service)

Sent to everyone, the Talker included: a Turn has ended.

~~~ json
{"t":"end","who":1,"reason":"end"}
~~~

| Field | Type | Meaning |
|---|---|---|
| `who` | integer | The Talker's sender id |
| `reason` | string | One of `end`, `silence`, `limit`, `left` ({{turn-taking}}) |
{: title="end"}

### transcript

Sent to everyone, the Talker included, a few seconds after a Turn ended: the
words of `who`'s Turn `spurt`. See {{transcripts}}.

~~~ json
{"t":"transcript","who":1,"name":"Alice","spurt":12,
 "text":"Lunch is at noon","at":1764792000000}
~~~

| Field | Type | Meaning |
|---|---|---|
| `who` | integer | The Talker's sender id |
| `name` | string | The Talker's name at the time |
| `spurt` | integer | The Turn's `spurt` |
| `text` | string | The words |
| `at` | integer | When the Turn ended, in milliseconds since 1970-01-01T00:00:00Z. Unique within a Channel |
{: title="transcript"}

### transcripts (list)

Sent to the new Radio straight after `joined`: the Channel's last 20
Transcripts, oldest first. See {{transcripts}}.

~~~ json
{"t":"transcripts","list":[
 {"who":1,"name":"Alice","spurt":12,
  "text":"Lunch is at noon","at":1764792000000}]}
~~~

| Field | Type | Meaning |
|---|---|---|
| `list` | array | Up to 20 Transcripts, oldest first, each shaped like a `transcript` message without its `t`. An empty array if there are none |
{: title="transcripts"}

### private (from the service)

Sent to everyone, the Member who flipped it included: the Channel's mode changed.
See {{private}}.

~~~ json
{"t":"private","on":true,"who":3,"name":"Bob"}
~~~

| Field | Type | Meaning |
|---|---|---|
| `on` | boolean | `true` for Private, `false` for Transcribe |
| `who` | integer | The sender id of the Member who flipped it |
| `name` | string | That Member's name |
{: title="private (from the service)"}

### pong

Sent to the Radio that pinged, in reply to `ping`.

~~~ json
{"t":"pong"}
~~~

## From a Radio

| Message | When |
|---|---|
| `{"t":"floor"}` | The talk button went down |
| `{"t":"end"}` | The talk button came up, after the last audio Frame has been sent |
| `{"t":"private","on":true}` | The Member flipped the Channel's Private control. `on` is a boolean: `true` for Private, `false` for Transcribe |
| `{"t":"ping"}` | Every 30 seconds ({{keeping-the-connection-alive}}) |
{: title="Messages from a Radio"}

# Audio Frames

Each audio Frame is one binary WebSocket message: an 8-byte header, then the
audio. All header fields are unsigned integers in network byte order
(big-endian).

~~~
 0                   1                   2                   3
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|    version    |     codec     |            sender             |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|             spurt             |              seq              |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                         audio (payload) ...
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
~~~
{: title="Audio Frame"}

| Offset | Size | Field | Meaning |
|---|---|---|---|
| 0 | 1 | `version` | 1 for this document |
| 1 | 1 | `codec` | 0 = raw PCM ({{codec-0}}). 1 = Opus {{RFC6716}}, reserved for a later version |
| 2 | 2 | `sender` | The sender's id from `joined` |
| 4 | 2 | `spurt` | The sender's Turn number. The Radio adds one each time it sends `floor`. Wraps from 65535 to 0 |
| 6 | 2 | `seq` | Frame number within the Turn, from 0, one per Frame |
{: title="Audio Frame header"}

A Frame MUST NOT be larger than 1,500 bytes.

## Codec 0

Codec 0 is mono, 16,000 samples a second, signed 16-bit little-endian, 20 ms per
Frame. That is 320 samples, a 640-byte payload and a 648-byte message, 50 a
second: about 260 kbit/s each way while talking.

## What the Service Does with a Frame

The service MUST drop a Frame, without telling anyone, if the header is short or
the wrong version, if the Frame is over 1,500 bytes, if `sender` is not the
connection's own sender id, or if the sender does not hold the Floor. Otherwise it
MUST forward the exact bytes to every other Member on the Channel, in the order
received. The Talker never gets their own audio back.

## Receiving Frames

A receiver knows a new Turn has started when `sender` or `spurt` changes. Gaps in
`seq` mean lost or dropped Frames; the receiver plays silence for them.

# Turn-Taking

- **One Talker per Channel.** When the Floor is free, `floor` MUST be answered
  with `granted`. When someone else holds it, `floor` MUST be answered with
  `denied` carrying their sender id. When the requester already holds it, `floor`
  MUST be answered with `granted` again.
- **A Turn ends** when the Talker sends `end` (reason `end`), when **1.5 seconds**
  pass with no audio from the Talker, counted from the grant or the last Frame
  (reason `silence`), after **60 seconds** in total from the grant (reason
  `limit`), or when the Talker's connection closes (reason `left`).
- **The Floor is free as soon as a Turn ends.** There is no queue and no
  priority. Pre-emption is not part of this version.
- **Order is guaranteed.** The service MUST send `granted` before it accepts any
  of that Turn's Frames, MUST forward Frames in order, and MUST send `end` after
  the last Frame it forwarded for the Turn. Frames arriving after the end MUST be
  dropped.

## Pre-roll

A Radio starts capturing the moment the talk button goes down, before `granted`
arrives, so that the first word is never clipped. It keeps up to 1 second (50
Frames) and, once granted, sends them in order from `seq` 0 and carries on live.
If denied, it MUST discard them. If the button comes up before `granted` arrives,
it still sends what it captured, then `end`.

## The Silence Rule Counts Frames

The 1.5-second silence rule counts Frames, not speech. A Radio MUST send Frames
for as long as the button is held, quiet or not, so that a pause does not end the
Turn. The rule only catches a Radio that has stopped sending.

# Transcripts

Every Member sees every Turn's words, its own included. One Transcript is made
per Turn, from the Talker's own recording. The service sends it to every Member
on the Channel, and keeps it, so that Members coming on later see what they
missed.

## Sending a Turn for Transcription

When a Turn ends, the **Talker's** Radio POSTs its own recording of the Turn to
the service, unless the Channel is Private ({{private}}):

~~~
POST https://<service host>/transcribe?token=<token>&channel=<channel>
                                     &who=<sender id>&spurt=<spurt>
Content-Type: audio/wav
~~~

The request target is one line; it is folded above to fit the page.

| Parameter | Meaning |
|---|---|
| `token` | The shared test token ({{hack-day-shortcuts}}) |
| `channel` | The Channel the Turn was on |
| `who` | The Talker's sender id |
| `spurt` | The Turn's `spurt` |
{: title="/transcribe parameters"}

The body is a WAV of the Turn as sent: 16 kHz mono 16-bit, the Pre-roll
included, at most 62 seconds.

The service transcribes it once. If `who` is on `channel`, the service stores the
Transcript and sends a `transcript` message ({{transcript}}) to every Member on
the Channel, the Talker included. `name` is the Talker's name at the time; `at`
is when the Turn ended. Only one Turn happens at a time, so `at` is unique within
a Channel. The service answers the POST with `{"text":...}`, the words as a JSON
string.

Without `channel`, `/transcribe` only answers with the words and sends nothing.

| Status | Meaning |
|---|---|
| 200 | Transcribed |
| 401 | Wrong token |
| 400 | Not a WAV, or bad parameters |
| 409 | The Channel is Private ({{private}}) |
| 413 | Too long |
| 502 | Transcription failed |
{: title="/transcribe answers"}

The Channel's mode ({{private}}) decides whether Turns are transcribed at all. How a Radio shows them is in
{{CLIENT-BEHAVIOUR}}.

## Coming on the Channel

A Radio coming on the Channel gets a `transcripts` message
({{transcripts-list}}) straight after `joined`: the last 20, oldest first. It
replaces whatever Transcripts the Radio was showing. A Radio that does not know
the message ignores it ({{control-messages}}).

## Older Transcripts

A Radio with room to scroll back fetches older Transcripts over HTTP:

~~~
GET https://<service host>/transcripts?token=<token>&channel=<channel>
                                      &before=<at>
~~~

The request target is one line; it is folded above to fit the page.

The service answers `{"list":[...]}`: up to 20 Transcripts that ended before
`before`, oldest first, each shaped as in the `transcripts` message. An empty list
means there are no more.

| Status | Meaning |
|---|---|
| 200 | The list |
| 401 | Wrong token |
| 400 | Bad parameters |
{: title="/transcripts answers"}

## Keeping Transcripts

The service keeps every Transcript of a Channel, words only, never audio, until
a way to clear them is specified ({{hack-day-shortcuts}}). An entry is at most
about 1 KB, since a Turn is at most 62 seconds.

The service already hears the audio (TLS only, {{hack-day-shortcuts}}), so
transcription changes nothing about who can hear a Turn. When end-to-end sealing
arrives, transcription moves to a Member's device.

# Private

Each Channel has one mode, kept by the service: **Transcribe** (the default) or
**Private**. While it is Private, no Turn on the Channel is transcribed or kept,
for anyone. Transcripts from before stay listed; Private Turns leave no
Transcript.

- **Any Member flips it** by sending `{"t":"private","on":true}` or
  `{"t":"private","on":false}`. The mode stays until a Member flips it back, even
  after every Member goes off the Channel.
- **The service tells every Member on the Channel** with a `private` message
  ({{private-from-the-service}}), and gives the current mode in `joined`'s `private`.
- **Both ends enforce it.** While the Channel is Private, Radios MUST NOT POST
  their Turns to `/transcribe`, and the service MUST answer **409** to any that
  arrive (from an older Radio, or one sent just as the mode flipped) and store and
  send nothing.
- **A Turn is Private if the Channel was Private at any moment from the press to
  the Turn's end.** The Radio MUST NOT POST such a Turn, even if the Channel is
  back in Transcribe when it ends. The service does not track this: it refuses by
  the mode at the moment the POST arrives.

How a Radio shows the mode and the change is in {{CLIENT-BEHAVIOUR}}.

# Example Turn

Alice (sender id 1) and Bob (sender id 2) are on Channel `kitchen`. Alice holds
the button for one second.

| # | Direction | Message |
|---|---|---|
| 1 | Alice → service | `{"t":"floor"}` |
| 2 | service → Alice | `{"t":"granted"}` |
| 3 | service → Bob | `{"t":"talking","who":1}` |
| 4 | Alice → service → Bob | 50 binary Frames, `spurt` 0, `seq` 0 to 49 |
| 5 | Alice → service | `{"t":"end"}` |
| 6 | service → both | `{"t":"end","who":1,"reason":"end"}` |
{: title="Example Turn"}

If Bob presses while Alice is talking, he gets `{"t":"denied","who":1}`.

# Test Vectors

Every implementation's tests check these exact bytes, so that separately built
Radios cannot drift apart.

| Header | Bytes (hex) |
|---|---|
| codec 0, sender 1, spurt 0, seq 0 | `01 00 00 01 00 00 00 00` |
| codec 0, sender 3, spurt 65535, seq 49 | `01 00 00 03 ff ff 00 31` |
{: title="Frame header test vectors"}

A full codec 0 Frame is those 8 bytes followed by 640 bytes of audio, 648 bytes
in all. A decoder MUST reject 7 bytes, 1,501 bytes, and any Frame whose first
byte is not `01`.

# Versioning

Any change to the wire format MUST bump the `version` byte and the `v` in
`joined`. A new control message is the exception: Radios ignore messages they do
not know, so adding one does not bump the version (`transcript`, `transcripts`
and `private` were added this way). The service MUST accept every version that
has shipped, so a Radio that missed an update keeps talking.

# Changing This Specification

This section is to be removed before publication.

Wire changes go through a numbered RFC in `docs/rfcs/` of the repository, accepted
by both authors (issue #146). Wording fixes, and the client behaviour in
{{CLIENT-BEHAVIOUR}}, may be changed by either author.

# Security Considerations

To be written (issue #157). This version relies on TLS {{RFC8446}} alone and on a
shared token; see {{hack-day-shortcuts}}.

# Privacy Considerations

To be written (issue #158).

# IANA Considerations

To be written (issue #159). This document will register the WebSocket
subprotocol name `overline.v1` (RFC 0001, issue #149). Until then it has no IANA
actions.

--- back

# Hack Day Shortcuts

This version carries the shortcuts below, taken for early testing. Each must be
replaced before this document is submitted. The Issue column names the
issue in the authors' repository where the replacement is decided.

| Shortcut | Replaced by | Issue |
|---|---|---|
| Raw 16 kHz PCM (codec 0) | Opus, codec 1: 20 ms Frames, 16 to 24 kbit/s, in-band FEC | #155 |
| TLS only; the service can hear audio | End-to-end sealing with XChaCha20-Poly1305 and the Channel key. The header stays readable and becomes the associated data, with the Channel bound in | #156 |
| Shared test token in the URL | Each Radio signs a challenge with its own key pair | #153 |
| The service hands out sender ids from 1 and reuses them after someone leaves | Ids fixed to each device's key, because the sealing nonce includes the sender | #156 |
| Kept Transcripts are readable with the shared token, and nothing clears them | Decided access to kept Transcripts, and a way to clear them | #154 |
| No missed-message replay | The service keeps the last Turn for 24 hours | |
{: title="Hack day shortcuts"}

# Design Rationale

These choices were made for the first version and can still change through an
RFC ({{changing-this-specification}}).

1. **No Channel field in the header.** One connection carries one Channel, so the
   service already knows the Channel without it. When sealing arrives, the Channel
   is bound into the associated data, which gives the same protection without
   spending header bytes on every Frame.
2. **Joining is in the URL, not a message.** The service has to know the Channel
   before it can hand the connection to the right per-Channel state, so the
   Channel must be in the URL anyway. Putting the name there too means the
   connection is usable as soon as it opens, one round trip sooner.
3. **A `spurt` field.** Added so receivers can tell Turns apart, and because the
   planned sealing nonce is (sender, spurt, Frame).
4. **The service assigns sender ids,** until key pairs exist.
5. **Beyond the core turn-taking messages:** `joined`, `member`, the `reason` on
   `end`, `ping` and `pong`, `transcript`, `transcripts` and `private`.

# Implementation Notes
{: removeInRFC="true"}

The reference service runs on Cloudflare Workers with one Durable Object per
Channel, and transcribes with Workers AI Whisper. The reference Radios are an
Android app, a web page, and a shared C core for embedded builds. All live at
<https://github.com/cgbarlow/popsradio>.
