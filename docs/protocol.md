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
  RFC6716:
  RFC8259:
  RFC9110:

informative:
  RFC6562:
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
  service, with the subprotocol `overline.v1` naming the version.
- **JSON text messages for control, binary messages for audio.** The control
  messages `floor`, `granted`, `denied`, `talking` and `end` carry the
  turn-taking, and `joined` and `member` say who is on the Channel.
- **An 8-byte header on every audio Frame,** readable by the service, followed by
  the audio: one 20 ms Opus packet, or 20 ms of raw samples.
- **The service enforces the Floor:** one Talker at a time, and it drops audio
  from anyone else. It passes audio on byte for byte and never changes it.

This version carries some shortcuts taken for early testing: TLS only with no
end-to-end sealing, a shared test token instead of per-Radio sign-in, and
accepting a Radio that offers no subprotocol. Each is listed, with what replaces
it, in {{hack-day-shortcuts}}. They must all be replaced before this document is
submitted.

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
for a wrong token, **400** for a bad channel or name or for no supported Overline
version ({{subprotocol}}), and **409** when ten Members are already on the
Channel. (A browser cannot see these codes, only that the connection failed.)

**One connection is one Channel.** To change Channel, a Radio closes its
connection and opens a new one. A Channel holds up to ten Members.

There is no client "join" message: the Channel and name in the URL do that job,
and `joined` ({{joined}}) is the answer.

## Subprotocol

The WebSocket subprotocol {{RFC6455}} agrees the connection's Overline version
before either side sends anything. Version N of Overline is the subprotocol
`overline.v<N>` ({{versioning}}); this document is `overline.v1`.

**The Radio offers.** A Radio MUST send `Sec-WebSocket-Protocol: overline.v1` in
its opening handshake (Section 4.1 of {{RFC6455}}). A Radio that speaks several
versions lists them all, newest first, for example `overline.v2, overline.v1`.
The URL and its query are the same as without it. The token never goes in
`Sec-WebSocket-Protocol`.

**The service selects.** The service picks the highest version it speaks from
those offered and sends it back in the 101 response, as in
`Sec-WebSocket-Protocol: overline.v1` (Section 4.2.2 of {{RFC6455}}). It ignores
offered values it does not know.

**Nothing it knows.** If the Radio offered one or more subprotocols and none is an
`overline.v<N>` the service speaks, the service MUST refuse before the upgrade
with HTTP status **400** and the body `No supported Overline version`. It MUST NOT
accept the connection without a subprotocol: a browser fails that connection
anyway, and other Radios would connect speaking a version the service does not.

**Offered nothing.** If the Radio sends no `Sec-WebSocket-Protocol` header, the
service accepts it as `overline.v1`, sends no subprotocol back, and logs
`no subprotocol` with the Radio's name. This is a temporary fallback
({{hack-day-shortcuts}}).

~~~
GET /channel/kitchen/ws?token=...&name=Bob HTTP/1.1
Upgrade: websocket
Sec-WebSocket-Protocol: overline.v1

HTTP/1.1 101 Switching Protocols
Sec-WebSocket-Protocol: overline.v1
~~~
{: title="A Radio offers overline.v1 and the service selects it"}

~~~
GET /channel/kitchen/ws?token=...&name=Bob HTTP/1.1
Sec-WebSocket-Protocol: overline.v9

HTTP/1.1 400 Bad Request

No supported Overline version
~~~
{: title="A Radio offers only a version the service does not speak"}

**When they disagree.** If a Radio gets back a subprotocol it did not offer, it
fails the connection (Section 4.1 of {{RFC6455}}). If `joined`'s `v` ({{joined}})
is not the selected N, the Radio closes the connection with status code 1002
(protocol error), logs it, and reconnects with its usual backoff
({{reconnecting}}): it is a service fault, not something to work round. A Radio
that sent no subprotocol takes `joined`'s `v` as its version.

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
| `v` | integer | The connection's version N, which MUST equal the N of the selected subprotocol `overline.v<N>` ({{subprotocol}}): 1 for this document |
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
| 0 | 1 | `version` | The connection's version N ({{subprotocol}}): 1 for this document. Every Frame on a connection, in both directions, MUST carry it |
| 1 | 1 | `codec` | 0 = raw PCM ({{codec-0}}). 1 = Opus ({{codec-1}}) |
| 2 | 2 | `sender` | The sender's id from `joined` |
| 4 | 2 | `spurt` | The sender's Turn number. The Radio adds one each time it sends `floor`. Wraps from 65535 to 0 |
| 6 | 2 | `seq` | Frame number within the Turn, from 0, one per Frame |
{: title="Audio Frame header"}

A Frame MUST NOT be larger than 1,500 bytes.

## Codecs

Every Radio MUST decode codec 0 and codec 1, and SHOULD send codec 1. A Radio MAY
send codec 0. There is no codec negotiation on the wire: since every Radio decodes
both, a sender need not know what each Member decodes.

## Codec 0

Codec 0 is mono, 16,000 samples a second, signed 16-bit little-endian, 20 ms per
Frame. That is 320 samples, a 640-byte payload and a 648-byte message, 50 a
second: about 260 kbit/s each way while talking.

## Codec 1

A codec 1 Frame is the 8-byte header with `codec` = 1, then exactly one Opus
packet (Section 3 of {{RFC6716}}) holding 20 ms of audio. There is no Ogg or
other container and no length prefix: the WebSocket message length is the packet
length. At 24 kbit/s that is a 60-byte payload and a 68-byte message, 50 a
second: about 27 kbit/s each way while talking.

| Setting | Rule |
|---|---|
| Channels | Mono. A receiver MAY drop a stereo packet |
| Duration | Each packet MUST hold 20 ms of audio, so that `seq` stays one per 20 ms and 50 Frames a second, as for codec 0. A receiver MAY drop a packet of any other duration |
| Payload | 1 to 1,275 bytes, the largest Opus packet for one 20 ms frame. The 1,500-byte Frame limit is never reached |
| Encoder input rate | 16 kHz SHOULD be used, which caps the audio at wideband (8 kHz audio bandwidth). Opus packets carry no sample rate, so a decoder MAY output any rate, such as 48 kHz |
| Bitrate | 24 kbit/s constant bitrate (CBR) SHOULD be used. A sender MAY go down to 16 kbit/s, a 48-byte message |
| Application | The encoder's VoIP application (`OPUS_APPLICATION_VOIP` in libopus) SHOULD be used. The audio application is allowed |
| Complexity | The sender's choice. It changes nothing on the wire |
| In-band FEC | SHOULD be off, with expected packet loss 0% |
| DTX | MUST be off: a Frame every 20 ms while the talk button is held ({{the-silence-rule-counts-frames}}) |
{: title="Codec 1 settings"}

**Each Turn is its own Opus stream.** A Talker starts a fresh encoder (or resets
its encoder) at each press of the talk button, and encodes as it captures. A
receiver resets its decoder whenever `sender` or `spurt` changes.

**Decoders parse other Members' bytes.** A Radio MUST use a maintained Opus
decoder, and MUST drop a Frame its decoder rejects.

## What the Service Does with a Frame

The service MUST drop a Frame, without telling anyone, if the header is short or
a `version` other than the connection's N ({{versioning}}), if the Frame is over 1,500 bytes, if `sender` is not the
connection's own sender id, or if the sender does not hold the Floor. Otherwise it
MUST forward the exact bytes to every other Member on the Channel, in the order
received. The Talker never gets their own audio back.

## Receiving Frames

A receiver knows a new Turn has started when `sender` or `spurt` changes. Gaps in
`seq` mean lost or dropped Frames. For codec 0 the receiver plays silence for
them. For codec 1 it SHOULD run its decoder's packet loss concealment for 20 ms
for each missing `seq`, and MAY play silence instead where its decoder offers no
concealment.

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
Frames, as encoded Frames in the codec it sends) and, once granted, sends them in
order from `seq` 0 and carries on live. If denied, it MUST discard them, and with
codec 1 its encoder state too. If the button comes up before `granted` arrives,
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

The body is a WAV of the Turn's audio as captured, at 16 kHz: mono 16-bit, the
Pre-roll included, at most 62 seconds. With codec 1 it is made from the audio the
Talker fed its encoder.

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
| codec 1, sender 2, spurt 7, seq 0 | `01 01 00 02 00 07 00 00` |
{: title="Frame header test vectors"}

A full codec 0 Frame is those 8 bytes followed by 640 bytes of audio, 648 bytes
in all. A decoder MUST reject 7 bytes, 1,501 bytes, and any Frame whose first
byte is not `01`.

# Versioning

Version N of Overline is the WebSocket subprotocol `overline.v<N>`, with N a
decimal integer and no leading zeros:

~~~ abnf
overline-subprotocol = "overline.v" %x31-39 *DIGIT
~~~

The subprotocol the service selected ({{subprotocol}}) is the connection's
version. `joined`'s `v` MUST equal N, and every Frame on that connection, in both
directions, MUST carry `version` = N. The subprotocol wins because it is agreed
first, before either side sends anything. The service drops a Frame whose
`version` is not its connection's N ({{what-the-service-does-with-a-frame}}).

Any change to the wire format MUST bump the version: the subprotocol, the
`version` byte and the `v` in `joined`. Two changes are exceptions:

- **A new control message.** Radios ignore messages they do not know, so adding
  one does not bump the version (`transcript`, `transcripts` and `private` were
  added this way).
- **A new codec value.** A codec value added by an RFC does not bump the version,
  provided every conforming Radio is required to decode it (codec 1 was added
  this way).

The service MUST accept every version that has shipped, so a Radio that missed an
update keeps talking. How Radios of different versions share one Channel is for
the version that brings `overline.v2` to settle.

# Changing This Specification

This section is to be removed before publication.

Wire changes go through a numbered RFC in `docs/rfcs/` of the repository, accepted
by both authors (issue #146). Wording fixes, and the client behaviour in
{{CLIENT-BEHAVIOUR}}, may be changed by either author.

This version folds in two accepted RFCs: RFC 0001 from issue #149, the
`overline.v1` subprotocol, and RFC 0002 from issue #54, Opus as codec 1.

# Security Considerations

To be written (issue #157). This version relies on TLS {{RFC8446}} alone and on a
shared token; see {{hack-day-shortcuts}}.

Points already decided:

- **The subprotocol carries no secret.** It names the protocol and version,
  nothing about the Member. Refusing an unknown version before the upgrade costs
  the service no Member slot. The token is never put in
  `Sec-WebSocket-Protocol`, since subprotocol values are logged as ordinary
  headers.
- **Constant bitrate hides the shape of speech.** With variable bitrate, packet
  sizes follow the speech, and phrases have been recovered from packet lengths
  alone, even through encryption {{RFC6562}}. Codec 1's constant bitrate
  ({{codec-1}}) keeps every Frame the same size.
- **A decoder parses bytes from other Members.** Radios use a maintained Opus
  decoder and drop a Frame it rejects ({{codec-1}}). The service never parses
  audio.

# Privacy Considerations

To be written (issue #158).

# IANA Considerations

This document asks IANA to register the following in the WebSocket
Subprotocol Name Registry established by {{RFC6455}}:

Subprotocol Identifier:
: `overline.v1`

Subprotocol Common Name:
: Overline, version 1

Subprotocol Definition:
: This document

Reference:
: This document

Change Controller:
: The authors, Chris Barlow and Richard Fortune

Later versions of Overline register their own names (`overline.v2` and so on) in
the documents that define them.

--- back

# Hack Day Shortcuts

This version carries the shortcuts below, taken for early testing. Each must be
replaced before this document is submitted. The Issue column names the
issue in the authors' repository where the replacement is decided.

| Shortcut | Replaced by | Issue |
|---|---|---|
| The service accepts a Radio that offers no subprotocol, as `overline.v1` ({{subprotocol}}) | The `Sec-WebSocket-Protocol` header is required: a Radio without it gets HTTP 400 `No supported Overline version`. This happens once every Radio offers it and the service's `no subprotocol` log has been empty for 7 days | #149 |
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
6. **The version is in the subprotocol.** The handshake says "this is Overline"
   and which version, so the service can refuse a version it cannot serve before
   the connection takes a Member slot, and several versions can be offered side
   by side. One name, `overline`, with the version only in `joined` and the
   Frame, would leave the service learning the version too late. An unknown
   version gets HTTP 400 rather than 426, which asks for a different protocol
   rather than a different version.
7. **Opus at 16 kHz, 20 ms, 24 kbit/s CBR.** Wideband is enough for speech at this
   bitrate and matches capture, Pre-roll and transcription, all at 16 kHz.
   20 ms Frames keep `seq` at one per 20 ms and the header overhead at 8 bytes in
   68. Constant bitrate does not leak the shape of speech
   ({{security-considerations}}).
8. **No in-band FEC.** In-band FEC puts a low-bitrate copy of Frame N inside Frame
   N+1. Overline runs over one WebSocket on TCP, which delivers in order or not at
   all, so whenever N+1 arrives, N has already arrived, and the copy is never
   used. If Overline ever runs over a lossy transport, a later RFC can turn it
   on; decoders that ignore FEC still play such packets.
9. **No DTX.** The service ends a Turn after 1.5 seconds without a Frame. With DTX
   an encoder may skip Frames in pauses, leaving `seq` gaps that look like loss
   and, in a long pause, risking the silence rule.
10. **No codec negotiation.** Every Radio decodes both codecs, so a Talker never
    needs to know what each Member decodes.

# Implementation Notes
{: removeInRFC="true"}

The reference service runs on Cloudflare Workers with one Durable Object per
Channel, and transcribes with Workers AI Whisper. The reference Radios are an
Android app, a web page, and a shared C core for embedded builds. All live at
<https://github.com/cgbarlow/popsradio>.

Some WebSocket client libraries do not check the subprotocol in the server's
answer (OkHttp and Espressif's `esp_websocket_client` among them). A Radio built
on one checks it itself, or relies on `joined`'s `v` ({{subprotocol}}).
