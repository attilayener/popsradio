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
  RFC4648:
  RFC5234:
  RFC6234:
  RFC6455:
  RFC6716:
  RFC8032:
  RFC8259:
  RFC9110:

informative:
  RFC6562:
  RFC4918:
  RFC6585:
  RFC8446:
  CLIENT-BEHAVIOUR:
    title: "Overline client behaviour"
    target: https://github.com/cgbarlow/popsradio/blob/main/docs/client-behaviour.md
    date: false
  OVERLINE-RFC0003:
    title: "Overline RFC 0003: Radio keys and pairing"
    target: https://github.com/cgbarlow/popsradio/blob/main/docs/rfcs/0003-radio-keys-and-pairing.md
    date: 2026-12-05
  OVERLINE-RFC0004:
    title: "Overline RFC 0004: The Channel list and joining by reference"
    target: https://github.com/cgbarlow/popsradio/blob/main/docs/rfcs/0004-channel-list-and-join-by-reference.md
    date: 2026-12-05
  OVERLINE-RFC0005:
    title: "Overline RFC 0005: Waking a Radio for a Turn"
    target: https://github.com/cgbarlow/popsradio/blob/main/docs/rfcs/0005-waking-a-radio.md
    date: 2026-12-05
  OVERLINE-RFC0006:
    title: "Overline RFC 0006: A signed-in Person's Radio"
    target: https://github.com/cgbarlow/popsradio/blob/main/docs/rfcs/0006-signed-in-radio.md
    date: 2026-12-05
  OVERLINE-RFC0007:
    title: "Overline RFC 0007: Telling a Radio its Account's Transcripts are paused"
    target: https://github.com/cgbarlow/popsradio/blob/main/docs/rfcs/0007-transcripts-paused.md
    date: 2026-12-05
  OVERLINE-RFC0008:
    title: "Overline RFC 0008: Telling a Radio its Account is closed"
    target: https://github.com/cgbarlow/popsradio/blob/main/docs/rfcs/0008-account-closed.md
    date: 2026-12-06
  APNS:
    title: "Sending notification requests to APNs"
    target: https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns
    author:
      - org: Apple Inc.
    date: false
  APPLE-PTT:
    title: "Creating a Push to Talk app"
    target: https://developer.apple.com/documentation/pushtotalk/creating-a-push-to-talk-app
    author:
      - org: Apple Inc.
    date: false

--- abstract

Overline is a lightweight push-to-talk radio protocol. A person holds a button,
speaks, and every other Radio on the same Channel hears them. Each Radio keeps one
WebSocket to a Channel service, which grants the Floor to one Talker at a time and
passes that Talker's audio Frames to every other Member unchanged. This document
specifies the connection, the JSON control messages, the binary audio Frame, the
turn-taking rules, the Transcript and Private features, and how a Radio signs its
requests with its own key, is paired or signed in, learns its Channels, is
woken to hear a Turn from its start, and is told when its Account is closed.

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
- **Each Radio has its own key pair** and signs its requests with it. An Admin
  adds a Radio to an Account with the Pairing code it shows, or a Person signs
  in on it. The Radio then fetches its Channel list and joins each Channel by
  the Channel's reference.

This version carries some shortcuts taken for early testing: TLS only with no
end-to-end sealing, a shared test token alongside the Radio's own key, joining
by Channel name, and accepting a Radio that offers no subprotocol. Each is
listed in {{hack-day-shortcuts}} with what replaces it, and all must be replaced
before this document is submitted.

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
: A group of Radios that hear each other. A Channel is identified by its
  reference; its Channel name is only a label.

Reference:
: The opaque string the service gives a Channel. It never changes, whatever the
  Channel is called.

Channel name:
: The label people see and type for a Channel, such as `kitchen`. Unique within
  its Account, not on its own, and never the Channel's identity. An Admin may
  change it.

Account:
: What owns Channels and Radios. Channel names are unique within an Account.

Admin:
: A person who manages an Account: its Channels, and which Radios are Members of
  which Channels.

Person:
: Someone who signs in. A Person can be in several Accounts. A Person is not a
  Member: one Person's Radios are several Members.

Radio key:
: The Ed25519 key pair a Radio makes for itself ({{radio-keys}}). Its private half
  never leaves the Radio.

Pairing code:
: The six-character code a Radio that has not been added shows, so that an Admin
  can add it to an Account ({{pairing}}).

Paired:
: A Radio whose key is bound to an Account, with a name: added by an Admin with
  its Pairing code ({{pairing}}), or signed in by a Person ({{signing-in}}).

Signed in:
: A paired Radio that a Person bound to themselves by signing in on it
  ({{signing-in}}). Its Channels are that Person's Channels in the Account.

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

Push token:
: A token a platform's push service gives a Radio, which the service uses to
  wake that Radio when a Turn starts ({{waking-a-radio}}).

Sender id:
: A small integer the service gives each connection, used in control messages
  (`id`, `who`, `you`) and in the Frame header (`sender`).

The ABNF in this document uses the notation of {{RFC5234}}.

# Connecting

A Radio opens one WebSocket {{RFC6455}}. A paired Radio joins a Channel by its
reference, taken from its Channel list ({{the-channel-list}}), and signs the
request ({{signing-a-request}}):

~~~
wss://<service host>/ref/<ref>/ws?token=<token>&key=<key>&ts=<ts>
                                 &nonce=<nonce>&sig=<sig>
~~~

A Radio that is not paired joins by Channel name:

~~~
wss://<service host>/channel/<channel>/ws?token=<token>&name=<name>
~~~

Each URL is one line; the first is folded above to fit the page. Joining by
Channel name is accepted only during the move to references
({{hack-day-shortcuts}}). A paired Radio MUST join by reference.

| Part | Rule |
|---|---|
| `ref` | The Channel's reference, exactly as the Channel list gave it ({{the-channel-list}}) |
| `channel` | The Channel name: 1 to 32 characters from `a-z`, `0-9` and `-`. The service resolves it within the one Account |
| `name` | By name only: the name others see and hear, 1 to 32 characters, percent-encoded {{RFC3986}}. By reference it is not sent: the service takes the Member's name from the Radio's record, the `radio` of its Channel list, and ignores a `name` sent anyway |
| `token` | The shared test token ({{hack-day-shortcuts}}). Sent in the query because browsers cannot set headers on a WebSocket |
| `replay` | By reference only, optional: `1` asks for the Channel's kept Turn from its start ({{hearing-a-turn-from-its-start}}). Inside the signed query like any other parameter. The join by name ignores it |
| `key`, `ts`, `nonce`, `sig` | By reference only: the signature ({{signing-a-request}}), with method `GET`, path `/ref/<ref>/ws` and no body |
{: title="Connection URL parts"}

~~~ abnf
ref     = 1*64( ALPHA / DIGIT / "-" / "_" )
channel = 1*32( %x61-7A / DIGIT / "-" )
~~~

A reference is opaque. A Radio MUST store and send it exactly as given and MUST
NOT read anything into it.

The service MUST answer before the upgrade with HTTP {{RFC9110}} status:

| Status | Body | When |
|---|---|---|
| 400 | | A bad Channel name or `name` |
| 400 | `No such Channel` | By name, no Channel of that name in the Account |
| 400 | `The Channel is archived` | By name, the Channel is archived |
| 400 | `Bad reference` | `ref` does not match the rule above |
| 400 | `No supported Overline version` | No supported Overline version ({{subprotocol}}) |
| 400 | | By reference, a signature parameter missing or malformed ({{signing-a-request}}), or `replay` with a value other than `1` |
| 401 | | A wrong token; or, by reference, `Bad signature`, `Clock` or `Replayed` ({{signing-a-request}}) |
| 403 | `Not paired` | By reference, the key is not paired ({{unknown-and-removed-keys}}) |
| 404 | `No such Channel` | By reference, no Channel has this reference, or it was deleted |
| 404 | `The Channel is archived` | By reference, the Channel is archived |
| 409 | `Channel full` | Ten Members are already on the Channel |
| 410 | `Removed` | By reference, the key was removed ({{unknown-and-removed-keys}}) |
| 423 | `Account closed` | The Radio's Account is closed, or by name, the Channel is in a closed Account ({{closed-accounts}}). Carries `Retry-After` in seconds |
{: title="Answers before the upgrade"}

A browser cannot see these codes, only that the connection failed. On 404 a
Radio fetches its Channel list again ({{the-channel-list}}). On 423 it waits
`Retry-After` ({{closed-accounts}}).

A Radio that joins by reference and a Radio that joins by name land on the same
Channel when the name resolves to that reference, and hear each other. Nothing
on the connection says which way either came: the subprotocol, `joined`, the
control messages and the Frames are the same.

**One connection is one Channel.** To change Channel, a Radio closes its
connection and opens a new one. A Channel holds up to ten Members.

There is no client "join" message: the URL does that job, and `joined`
({{joined}}) is the answer.

**Archived and deleted Channels, and closed Accounts.** When an Admin archives or
deletes a Channel, the service closes every connection to it with status code
1000 and the reason `archived` or `deleted`. A paired Radio then fetches its
Channel list again. When an Account is closed ({{closed-accounts}}), the service
closes every connection on every one of its Channels with status code 1000 and
the reason `closed`.

A Radio MUST treat a close with a reason it does not know as a drop, and
reconnect with its usual backoff ({{reconnecting}}).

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

# Radio Keys

Each Radio makes its own key pair and signs its requests to the service with it.
The reasons for the choices below are in {{OVERLINE-RFC0003}}, and for signing
in and out in {{OVERLINE-RFC0006}}.

## The Key Pair

A Radio's key pair is Ed25519 {{RFC8032}}. On the wire, a public key is its 32
raw bytes in base64url without padding (Section 5 of {{RFC4648}}), 43
characters, and a signature is its 64 bytes, also base64url without padding, 86
characters. Where a field names the algorithm, its value is `Ed25519`.

The private key MUST stay on the Radio and SHOULD be non-exportable: in the
platform's key store where there is one, otherwise in the Radio's encrypted
storage. It is never sent anywhere, backed up, or shared between Radios.

A Radio makes a key pair the first time it starts with none. It MUST make a new
one, and forget the old, when the service answers **410** to any request it
signs ({{unknown-and-removed-keys}}), when it signs out ({{signing-out}}), and when
a person resets the Radio to how it came, which loses the key anyway. A Radio
never reuses a removed key.

## Signing a Request

A signed request carries four query parameters, with `sig` last:

| Parameter | Value |
|---|---|
| `key` | The Radio's public key: 43 characters of base64url |
| `ts` | When the Radio signed it, in milliseconds since 1970-01-01T00:00:00Z, as a decimal integer |
| `nonce` | 16 random bytes, base64url without padding: 22 characters. New for every request |
| `sig` | The Ed25519 signature of the signed text below: 86 characters of base64url. MUST be the last parameter, and appear once |
{: title="Signature parameters"}

The **signed text** is these five lines, joined by a single line feed (`%x0A`),
with no line feed at the end, encoded as UTF-8:

| Line | Value |
|---|---|
| 1 | The literal `overline-v1` |
| 2 | The HTTP method in capitals: `GET` or `POST`. The WebSocket join is `GET` |
| 3 | The request path exactly as sent, percent-encoding and all, without the query, such as `/radio/channels` |
| 4 | The query exactly as sent, from after the `?` up to but not including `&sig=`. It includes `key`, `ts` and `nonce`, and any other parameters, such as `token` |
| 5 | The SHA-256 {{RFC6234}} of the request body, base64url without padding. For a request with no body (`GET`, the WebSocket join) it is the hash of no bytes: `47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU` |
{: title="The signed text"}

The service takes the raw query from the request line and cuts it at `&sig=`. A
Radio MUST NOT add parameters after `sig`. A test vector is in {{test-vectors}}.

The service checks, in this order, and answers the first that fails:

1. `key`, `ts`, `nonce` and `sig` are present and well formed, and `sig` is last
   and appears once: otherwise **400**.
2. The signature verifies over the signed text with `key`: otherwise **401**
   `Bad signature`.
3. `ts` is within **5 minutes** of the service's clock, either way: otherwise
   **401** `Clock`.
4. The key is paired: otherwise **403** or **410**
   ({{unknown-and-removed-keys}}). `POST /radio/pair` ({{pairing}}) registers an
   unknown key here instead, and `POST /radio/sign-in` ({{signing-in}}) accepts
   one.
5. This `nonce` has not been seen with this `key` before: otherwise **401**
   `Replayed`. The service remembers each nonce for 10 minutes, and only for keys
   it has registered.

**The shared test token.** While it lasts ({{hack-day-shortcuts}}), only the
requests that took it before keyed Radios take it now: the WebSocket join,
`/transcribe` and `/transcripts`. A signed request to one of those carries the
token as well, inside the signed query. The service checks the token as before
and the signature as above, and refuses a request whose signature fails even if
the token is right. `POST /radio/pair`, `POST /radio/sign-in`,
`POST /radio/sign-out`, `GET /radio/channels` and `POST /radio/push` take no
token: the signature is enough, with the Person's sign-in for `/radio/sign-in`.

**Clocks.** Every answer from the service MUST carry an HTTP `Date` header
(Section 6.6.1 of {{RFC9110}}). A Radio SHOULD keep the difference between its
own clock and the last `Date` it saw, and sign with its own clock plus that
difference. On **401** `Clock`, it MUST take the difference from that answer's
`Date` and retry once with a new `ts` and `nonce`.

**Which requests are signed.** A paired Radio signs every request it makes to the
service:

| Request | Defined in |
|---|---|
| `POST /radio/pair` | {{pairing}} |
| `POST /radio/sign-in` | {{signing-in}} |
| `POST /radio/sign-out` | {{signing-out}} |
| `GET /radio/channels` | {{the-channel-list}} |
| `POST /radio/push` | {{registering-a-push-token}} |
| The WebSocket join by reference, `/ref/<ref>/ws` | {{connecting}} |
| `POST /transcribe` and `GET /transcripts` with `ref` | {{transcripts}} |
{: title="Signed requests"}

## Unknown and Removed Keys

After the signature and clock checks pass, the service answers by the key's
state, before it checks the nonce. This applies to every signed request except
`POST /radio/pair`, which registers an unknown key instead, and
`POST /radio/sign-in`, which answers by the key's state itself ({{signing-in}}):

| Key | Status | Reason | What the Radio does |
|---|---|---|---|
| Unknown: never registered, or a waiting key forgotten | 403 | `Not paired` | Shows its pairing screen and registers ({{pairing}}) |
| Waiting: registered, not yet added | 403 | `Not paired` | The same |
| Paired | As the request | | |
| Removed | 410 | `Removed` | Forgets its key, makes a new one, and registers that |
{: title="Answers by the key's state"}

Every error body in this document is in sentence case, the same on every
endpoint: `Not paired`, `Removed`, `Bad signature`, `No such Channel`. On the
endpoints under `/radio/` and on `/transcribe` and `/transcripts`, an error
answer is JSON, as in `{"error":"Not paired"}`. On the WebSocket join it is a
plain-text line. Each is how that endpoint's other refusals already are.

**A closed Account comes after the key.** For a paired key whose Account is
closed, the service answers **423** `Account closed` with `Retry-After`
({{closed-accounts}}), after the checks above and before it looks at the
Channel or anything else the request asks for. A removed key still gets 410,
and an unknown one 403.

When an Admin removes a Radio, the service marks its key removed and keeps that
mark for good. It SHOULD close the Radio's open connections. A Radio that signs
out ({{signing-out}}), and every Radio of a Person removed from the Account
({{following-a-person}}), is removed the same way.

## Pairing

A Radio that is not paired, or is paired with no Channels, shows its pairing
screen. To fill it, it sends a signed request:

~~~
POST /radio/pair?key=<key>&ts=<ts>&nonce=<nonce>&sig=<sig>
Content-Type: application/json

{"alg":"Ed25519","model":"R1"}
~~~

It carries no token.

| Field | Type | Meaning |
|---|---|---|
| `alg` | string | `Ed25519`. Anything else gets **400** |
| `model` | string, optional | What kind of Radio this is, 1 to 32 characters, such as `R1` or `puck`, shown to the Admin. Not trusted for anything |
{: title="/radio/pair request"}

The service registers a key it has not seen, and answers by the key's state.
While the key waits for an Admin, because it has not been added or is paired with
no Channels:

~~~ json
{"state":"waiting","code":"K7P2XM","expires":1764792600000,
 "qr":"https://popsradio.chrisbarlow.nz/portal/add?code=K7P2XM"}
~~~

Once it is paired with at least one Channel, or is signed in ({{signing-in}})
with or without Channels:

~~~ json
{"state":"paired","name":"Kitchen R1"}
~~~

| Field | Type | Meaning |
|---|---|---|
| `state` | string | `waiting` or `paired` |
| `code` | string | The Pairing code |
| `expires` | integer | When the code stops working, in milliseconds since 1970-01-01T00:00:00Z |
| `qr` | string | What the Radio's QR code carries. The Radio encodes it as given |
| `name` | string | The Radio's name, as the Admin chose it |
{: title="/radio/pair answer"}

| Status | Meaning |
|---|---|
| 200 | One of the answers above |
| 400 | Bad body, or a signature parameter missing or malformed |
| 401 | `Bad signature`, `Clock` or `Replayed` ({{signing-a-request}}) |
| 410 | `Removed`: this key was removed. Make a new one and register that |
| 429 | `Too many` (below). Carries `Retry-After` in seconds |
{: title="/radio/pair answers"}

`/radio/pair` answers the same while a key's Account is closed
({{closed-accounts}}): a paired key is still paired, and its Radio then gets
423 from its Channel list.

**The Pairing code** is six characters drawn uniformly at random from this
alphabet of 30:

~~~
2 3 4 5 6 7 8 9 A B C D E F G H J K M N P Q R S T V W X Y Z
~~~

~~~ abnf
pairing-code = 6code-char
code-char    = %x32-39 / %x41-48 / %x4A-4B / %x4D-4E
             / %x50-54 / %x56-5A
               ; 2-9, A-H, J, K, M, N, P-T, V-Z
~~~

No two live codes are the same. A Radio SHOULD show it as two groups of three,
`K7P 2XM`, and as a QR code carrying `qr`.

**One code at a time.** A code lasts 10 minutes. While a key's code is live,
asking again gives the same code and `expires`. Once it has expired, the next
request gives a new code. A code is used once: an Admin adding the Radio ends
it. A waiting key is forgotten an hour after its last code expired; a Radio that
comes back after that is registered again.

**Limits.** The service allows:

- at most 10 new keys an hour from one IP address;
- at most one `/radio/pair` every 2 seconds per key;
- at most 100 waiting keys at once. When they are full, a new key still
  registers, and the service forgets the waiting key registered longest ago.

Over the limit on new keys or on requests per key, the service answers **429**
with `Retry-After`.

**Adding the Radio.** An Admin enters the code in the Portal, or scans the QR
code, chooses the Radio's name (1 to 32 characters, no control characters) and
its Channels in order. The service binds the key to the Admin's Account with that
name and those Channels. For a paired Radio with no Channels it updates that
Radio. How the Portal does this is not part of this protocol.

**Learning it was added.** While its pairing screen is up, a Radio sends
`POST /radio/pair` every **5 seconds**, signed afresh each time. When the answer
is `paired`, it fetches its Channel list ({{the-channel-list}}) and joins the
first Channel. A Radio SHOULD stop polling when the person leaves the pairing
screen and while its screen is off, and poll once as it comes back.

## Signing In

A Radio that a Person can sign in on, such as a web page or a phone app, has a
second way in beside the Pairing code. It sends one signed request, carrying
proof that the Person signed in, and the service binds the Radio's key to that
Person in one of their Accounts, with no Pairing code and no Admin. From then on
it is a paired Radio, and its Channels are the Person's ({{following-a-person}}).
A Radio with no way for a person to sign in, such as one with no keyboard or
browser, pairs by code only.

**The sign-in URL.** `POST /radio/sign-in` is sent to the sign-in URL, which a
Radio is configured with beside the service host, and which a sign-in provider
stands in front of. It may be on another host, routed to the same service: the
signed text covers the path and not the host ({{signing-a-request}}), so the
same rules apply. On the reference deployment it is on the host that serves the
web Radio, so that a browser Radio calls it from the same origin:

~~~
https://popsradio.chrisbarlow.nz/radio/sign-in
~~~

Every other request, `/radio/sign-out` included, stays on the service host.

**The sign-in proof.** The service learns the Person only from a signed token
issued by a sign-in provider it trusts, for the sign-in audience, naming the
Person by email. A token for any other audience, such as an Admin's sign-in to
the Portal, is refused. How a Radio gets the token is the provider's business,
not this protocol's. A Radio that holds the token itself, such as a phone app
after an OAuth 2.0 sign-in in the system's browser sheet, sends it as
`Authorization: Bearer <token>`. A browser Radio may instead carry the
provider's cookie, which a provider in front of the sign-in URL turns into the
token on the way to the service, so that the page's script never sees either.
A request that reaches the service with no token, such as one sent to the
service host directly, around the provider, is refused 401 `Not signed in`: the
service trusts only the token, never the path or the host.

~~~
POST /radio/sign-in?key=<key>&ts=<ts>&nonce=<nonce>&sig=<sig>
Host: popsradio.chrisbarlow.nz
Origin: https://popsradio.chrisbarlow.nz
Content-Type: application/json

{"alg":"Ed25519","model":"browser","name":"Pat's laptop"}
~~~

The request is signed ({{signing-a-request}}) and carries no shared test token.
From a phone app, `Authorization: Bearer <token>` takes the place of `Origin`
and the cookie.

| Field | Type | Meaning |
|---|---|---|
| `alg` | string | `Ed25519`. Anything else gets **400** |
| `model` | string, optional | What kind of Radio this is, 1 to 32 characters, such as `browser`, `iPhone` or `Android`, shown to the Person and their Admins. Not trusted for anything |
| `name` | string, optional | The name the Radio asks for, which Members will see and hear: 1 to 32 characters, no control characters. Absent, the service chooses one (below) |
| `account` | string, optional | The Account to sign in to, as a `choose` answer gave it. Absent, the service uses the Person's only Account, or answers `choose` |
{: title="/radio/sign-in request"}

**The key may be new.** Check 4 of {{signing-a-request}} does not apply: the
service accepts a key it has never seen, and a key waiting with a Pairing code,
whose code then ends. The nonce check covers the key from this request on. A key
that is already paired, or removed, is refused (below).

**Signed in.** The service binds the key to the Person in the Account, with its
name, and answers:

~~~ json
{"state":"signed-in","radio":"Pat's laptop",
 "person":"pat@example.com",
 "account":{"id":"a7c41f0e","name":"The Barlows"}}
~~~

Signing in again with the same key, for the same Person and Account, gives the
same answer and changes nothing, so a Radio that lost the answer asks again.

**Several Accounts.** If the Person is in more than one Account and `account` is
absent, the service binds nothing and answers:

~~~ json
{"state":"choose",
 "accounts":[{"id":"a7c41f0e","name":"The Barlows"},
             {"id":"5d02b9c3","name":"Harbour Running Club"}]}
~~~

The Radio shows the names and sends the request again, signed afresh, with the
chosen `id` in `account`. A Radio acts for exactly one Account. Moving a
signed-in Radio to another Account is signing out and signing in again.

| Field | Type | Meaning |
|---|---|---|
| `state` | string | `signed-in` or `choose` |
| `radio` | string | The Radio's name: the Member name it joins with, as `radio` in the Channel list ({{the-channel-list}}) |
| `person` | string | The Person the Radio now follows, by the email they signed in with, for the Radio to show |
| `account` | object | The Account the Radio is now in: its `id` and `name` |
| `accounts` | array of `{"id":string,"name":string}` | With `choose`: the Person's Accounts |
| `id` | string | An Account's id. Opaque: a Radio stores and sends it exactly as given |
{: title="/radio/sign-in answer"}

**Its name.** When the request carries `name`, the service uses it, or refuses it
if another Radio in the Account already has it. Without `name`, the service
chooses a free one from the Person's name in the Account and the `model`, such
as `Pat's iPhone`, adding ` 2`, ` 3` until it is free. It MUST NOT make a name
from the Person's email, since every Member on a Channel sees and hears it.

**Then** the Radio fetches its Channel list from the service host
({{the-channel-list}}) and joins the first Channel by reference.

| Status | Body | When | What the Radio does |
|---|---|---|---|
| 200 | `signed-in` or `choose` | Above | Above |
| 400 | | A bad body or `alg`, or a signature parameter missing or malformed | Its own fault: logs it |
| 400 | `Bad name` | `name` is empty, too long or has control characters | Asks the person for another name |
| 401 | `Bad signature`, `Clock`, `Replayed` | As in {{signing-a-request}} | As there |
| 401 | `Not signed in` | No token, or one that fails: wrong issuer or audience, expired, not yet valid, a bad signature, or issued more than 10 minutes ago | Starts the provider's sign-in again |
| 403 | `Not in an Account` | A good token, but the Person is in no Account | Asks the person to get an Admin to add them |
| 403 | `Bad origin` | An `Origin` header that is not the web Radio's own origin | Nothing: a Radio on that origin never gets it |
| 404 | `No such Account` | `account` names an Account the Person is not in, whether or not it exists | Signs in again without `account` |
| 409 | `Already paired` | The key is already in an Account: paired by code, signed in for another Person, or in another Account | Asks the person to get an Admin to link it to them |
| 409 | `Name taken` | `name` is another Radio's in the Account | Asks the person for another name |
| 410 | `Removed` | The key was removed, or signed out | Makes a new key and signs in with that, once |
| 415 | | `Content-Type` is not `application/json` | Its own fault: logs it |
| 423 | `Account closed` | `account` names a closed Account, or it is absent and the Person's only Account is closed ({{closed-accounts}}). Carries `Retry-After` in seconds | Shows that the Account is closed |
| 429 | `Too many` | Over the limits below. Carries `Retry-After` in seconds | Waits |
{: title="/radio/sign-in answers"}

Every answer is JSON, with a `Date` header, as on the other endpoints under
`/radio/` ({{unknown-and-removed-keys}}). A refusal binds nothing.

**A closed Account is refused.** A Person cannot sign a Radio in to an Account
while it is closed ({{closed-accounts}}): the service answers 423 and binds
nothing. A `choose` answer still lists a closed Account, since the Person knows
their Accounts anyway, and choosing it gets the 423.

**A key paired by code is refused.** A Radio already paired with a Pairing code
gets 409 `Already paired`, and is not linked to the Person by signing in. An
Admin links it to the Person instead, as they add a Radio, outside this
protocol. Signing in would change its Channels to the Person's without an Admin
confirming it.

**Not signed in at the provider.** With a provider in front of the sign-in URL,
a request with no sign-in may never reach the service: the provider answers it,
typically with a redirect to its sign-in page, or a 401. A Radio MUST treat any
answer from the sign-in URL that is not JSON from the table above as "not signed
in at the provider", and start the provider's sign-in. A browser Radio makes
the request without following redirects, so that it sees one.

**Limits.** `/radio/sign-in` counts with `/radio/pair` towards the limit of 10 new
keys an hour from one IP address ({{pairing}}), and a key may send it at most
once every 2 seconds. Over either, the service answers **429** with
`Retry-After`.

**Cross-origin requests.** The service MUST refuse with 403 `Bad origin` a
request whose `Origin` header is present and is not the web Radio's own origin,
and accepts one with no `Origin`, as a phone app sends. It MUST NOT send any
`Access-Control-Allow-*` header on `/radio/sign-in`, and answers its `OPTIONS`
with **405**. A browser Radio calls it from the same origin, so it needs none,
and a page on any other origin cannot then send a JSON body to it at all.

**The Radio never keeps the token.** A Radio holds the provider's token only for
the one `/radio/sign-in`, and MUST NOT store it or ask for a refresh token. A
browser Radio SHOULD end its session with the provider once it has signed in,
so that the next person on a shared browser does not sign in as the last one.
Once signed in, a Radio proves itself with its own key alone.

## Signing Out

A signed-in Radio signs out with a signed request to the service host, with an
empty JSON body. It carries no sign-in token and no shared test token: holding
the key is enough to give up the key.

~~~
POST /radio/sign-out?key=<key>&ts=<ts>&nonce=<nonce>&sig=<sig>
Content-Type: application/json

{}
~~~

The service removes the Radio, as an Admin removing it does: it marks the key
removed for good and closes its open connections with status code 1000 and the
reason `removed`. It answers:

~~~ json
{"state":"signed-out"}
~~~

The Radio then forgets its key, makes a new one ({{the-key-pair}}), and shows
its pairing screen, as after a 410. A Radio may sign out while its Account is
closed ({{closed-accounts}}): giving up a key is always allowed.

| Status | Body | When |
|---|---|---|
| 200 | `signed-out` | Above |
| 400, 401 | | A signature problem ({{signing-a-request}}) |
| 403 | `Not paired` | The key is in no Account ({{unknown-and-removed-keys}}) |
| 409 | `Not signed in` | The Radio follows no Person: it was paired by code and not linked to one. Only an Admin removes it |
| 410 | `Removed` | Already removed or signed out. The Radio makes a new key ({{unknown-and-removed-keys}}) |
{: title="/radio/sign-out answers"}

A Radio that an Admin linked to a Person follows that Person too, and signs out
the same way. `/radio/sign-out` allows the same cross-origin requests as
`/radio/pair`, since a browser Radio calls the service host from another
origin. That is safe: no other page holds the Radio's private key, so no other
page can sign the request.

## Following a Person

A signed-in Radio is a paired Radio to every other part of this protocol. On a
Channel, nothing says how a Member came to be one.

- **Its Channel list** ({{the-channel-list}}) is the Person's Channels in the
  Account, in the Account's order, archived ones left out. `radio` is the
  Radio's own name. The `ETag` changes whenever the Person's Channels do.
- **`channels`** ({{channels}}) is sent on every connection the Person's Radios
  have open by reference whenever their list changes, which includes an Admin
  giving the Person a Channel or taking one away. Each of the Person's Radios
  then fetches its list again.
- **An empty list.** A signed-in Radio whose Person has no Channels yet gets an
  empty `list`. Unlike a Radio paired by code, it MUST NOT show a Pairing code
  or poll `/radio/pair`: a Pairing code would give this one Radio Channels of
  its own, which is not following the Person. It fetches its Channel list every
  15 seconds while that screen is up and the Radio is in use, and once when it
  comes back to it.
- **Removing the Person** from the Account removes all their Radios in that
  Account, as signing out does ({{signing-out}}): each key is marked removed,
  its connections are closed with status code 1000 and the reason `removed`,
  and its next signed request gets **410** `Removed`. Their Radios in other
  Accounts carry on.
- **After a 410, a Radio MUST NOT sign in again by itself,** even if it still
  could. A person has to choose to sign in again. Otherwise a Radio an Admin
  removed, such as a lost phone, would come straight back.

# The Channel List

A paired Radio fetches its Channels from the service. The reasons for the choices
below are in {{OVERLINE-RFC0004}}.

~~~
GET /radio/channels?key=<key>&ts=<ts>&nonce=<nonce>&sig=<sig>
If-None-Match: "7"
~~~

The request is signed ({{signing-a-request}}) and carries no token: the signature
is enough. The service answers with the Radio's Channels and an `ETag`:

~~~ json
{"radio":"Kitchen R1",
 "list":[{"ref":"3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21","name":"kitchen"},
         {"ref":"a01b6c2d8e9f40718293a4b5c6d7e8f9","name":"family"}]}
~~~

| Field | Type | Meaning |
|---|---|---|
| `radio` | string | The Radio's name, as the Admin chose it. It is the Member name the Radio joins with |
| `list` | array of `{"ref":string,"name":string}` | The Radio's Channels, in the order the Radio uses them. The first is where it starts. Archived Channels are left out. Empty if it has none |
| `ref` | string | The Channel's reference ({{connecting}}) |
| `name` | string | The Channel name: a label to show, which an Admin may change |
{: title="/radio/channels answer"}

| Status | Meaning |
|---|---|
| 200 | The list, with an `ETag` |
| 304 | Unchanged since the `ETag` in `If-None-Match`; no body |
| 400, 401 | A signature problem ({{signing-a-request}}) |
| 403 | `Not paired`: show the pairing screen ({{unknown-and-removed-keys}}) |
| 410 | `Removed`: make a new key and show the pairing screen ({{unknown-and-removed-keys}}) |
| 423 | `Account closed`: the Radio's Account is closed ({{closed-accounts}}), in place of the list. Carries `Retry-After` in seconds |
| 429 | `Too many`: at most one a second per key. Carries `Retry-After` in seconds |
{: title="/radio/channels answers"}

**The `ETag`** is opaque and strong (Section 8.8.3 of {{RFC9110}}). It changes
whenever anything in the answer changes: a Channel added, removed, renamed,
archived or brought back, the order, or the Radio's name. A Radio SHOULD send the
last one it saw in `If-None-Match`; one that cannot send headers fetches the
whole list.

**An empty list** means the Radio is paired with no Channels. A Radio paired by
code shows its pairing screen ({{pairing}}), and the code it gets, once an Admin
uses it, updates this Radio. A signed-in Radio does not: it waits for its
Person's Channels ({{following-a-person}}).

**A Radio fetches its list:**

- when it starts, and when it comes back from its pairing screen;
- when it has signed in ({{signing-in}}), and every 15 seconds while a
  signed-in Radio's list is empty and that screen is up
  ({{following-a-person}});
- after a `channels` message ({{channels}});
- after a join by reference is refused with 404 ({{connecting}}), or a
  `/transcribe` or `/transcripts` by reference is ({{transcripts}}), or a
  `/radio/push` is ({{registering-a-push-token}});
- after the service closes its connection with the reason `archived` or
  `deleted` ({{connecting}});
- while its Account is closed, every `Retry-After`, as {{closed-accounts}}
  says;
- at least once an hour while it is running, with `If-None-Match`.

What a Radio does with a new list, such as staying on a renamed Channel, is
client behaviour and not part of this specification. It is in {{CLIENT-BEHAVIOUR}}.

# Waking a Radio

A Radio that is not in use may hold no connection: a phone suspends an app soon
after it leaves the screen, and its WebSocket goes with it. Such a Radio hears
nothing. This section lets the service wake it when a Turn starts, and lets it
hear that Turn from its first word once it is on the Channel. It has three parts:
a paired Radio registers a Push token for one of its Channels
({{registering-a-push-token}}); the service pushes to it when a Turn starts there
({{when-the-service-pushes}}); and the woken Radio joins asking for the Turn from
its start ({{hearing-a-turn-from-its-start}}). The reasons for the choices below
are in {{OVERLINE-RFC0005}}.

A Radio that does none of this, such as one that stays on the Channel while in
use, never registers and never asks, and sees no change.

## Registering a Push Token

A paired Radio registers a token with a signed request ({{signing-a-request}})
to the service host. It carries no shared test token: the signature is enough,
as for `/radio/channels`.

~~~
POST /radio/push?key=<key>&ts=<ts>&nonce=<nonce>&sig=<sig>
Content-Type: application/json

{"kind":"apns-ptt","token":"5f1c0e...9a","env":"production",
 "ref":"3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21"}
~~~

| Field | Type | Meaning |
|---|---|---|
| `kind` | string | What the token is for. `apns-ptt`: an APNs token from Apple's Push to Talk framework {{APPLE-PTT}}. Other kinds come by RFC |
| `token` | string or `null` | The token, as the platform gave it: for `apns-ptt`, its bytes in lowercase hex, 2 to 400 characters. `null` clears the Radio's token |
| `env` | string | `apns-ptt` only: `production` or `sandbox`, the APNs environment the app was signed for. A TestFlight or App Store build is `production`; a development build is `sandbox` |
| `ref` | string | The Channel to be woken for, exactly as the Radio's Channel list gave it ({{the-channel-list}}). Absent when `token` is `null` |
{: title="/radio/push request"}

**One token per Radio, for one Channel.** A Radio has at most one token. A new
registration replaces the old one, whatever its `kind`, `env` or `ref`. A Radio
that wants to be woken for another Channel registers again with that `ref`.

The service answers:

~~~ json
{"state":"registered"}
~~~

or, for `"token":null`, `{"state":"cleared"}`. Clearing a Radio that has no
token is not an error.

| Status | Body | When |
|---|---|---|
| 200 | `registered` or `cleared` | Above |
| 400 | `Bad push` | The body is not JSON, a field is missing or breaks its rule, or `kind` is one the service does not know |
| 400, 401 | | A signature problem ({{signing-a-request}}) |
| 403 | `Not paired` | ({{unknown-and-removed-keys}}) |
| 404 | `No such Channel` | `ref` is not on the Radio's Channel list. The Radio fetches its list again ({{the-channel-list}}) |
| 410 | `Removed` | ({{unknown-and-removed-keys}}) |
| 423 | `Account closed` | The Radio's Account is closed ({{closed-accounts}}). Carries `Retry-After` in seconds |
| 429 | `Too many` | More than 10 a minute from this key. Carries `Retry-After` in seconds |
{: title="/radio/push answers"}

**When a Radio registers.** A Radio SHOULD register each time the platform
gives it a new token, each time it changes the Channel it is to be woken for,
and each time it comes to the foreground with a token, so that the service's
copy stays fresh. It clears its token when it stops being woken, such as on
leaving the Push to Talk channel. On a **410** it makes a new key, as always
({{the-key-pair}}), and needs to clear nothing: the service has already
forgotten the token.

**When the service forgets a token,** without being asked:

- the Radio is removed, signs out, or is removed with its Person
  ({{unknown-and-removed-keys}});
- `ref` leaves the Radio's Channel list: unlinked, archived or deleted;
- the Account is erased;
- for `apns-ptt`, APNs answers `410`, or `400` with `BadDeviceToken` or
  `DeviceTokenNotForTopic`.

Only paired Radios register. A Radio that joins by name has no key and no
Channel list, and cannot be woken.

## When the Service Pushes

When it sends `granted` for a Turn, the service sends one push to every Radio
with a token registered for that Channel's reference that has no open
connection to the Channel. It never pushes:

- to the Talker's Radio;
- to a Radio on the Channel now, joined by reference;
- more than once to a Radio for one Turn;
- more than 20 times to one Radio in any minute. Pushes past that are dropped,
  not queued;
- while the Account is closed ({{closed-accounts}}).

The push goes out after `granted` and `talking` have been sent, and MUST NOT
delay them. It is sent once: the service does not retry a failed push, because
a late wake is no use.

**For `apns-ptt`,** the push is an APNs request {{APNS}} to
`api.push.apple.com`, or `api.sandbox.push.apple.com` for `env` `sandbox`, with
token-based authentication:

| Header | Value |
|---|---|
| `apns-push-type` | `pushtotalk` |
| `apns-topic` | The app's bundle id with `.voip-ptt` added, such as `nz.chrisbarlow.popsradio.voip-ptt`. The service's setting, not the Radio's |
| `apns-priority` | `10` |
| `apns-expiration` | `0` |
{: title="APNs headers for a Push to Talk push"}

The push payload is the same for every kind:

~~~ json
{"ref":"3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21"}
~~~

| Field | Type | Meaning |
|---|---|---|
| `ref` | string | The Channel a Turn has started on |
{: title="Push payload"}

That is all it carries: no Talker's name, no sender id, no `spurt`, no words,
and never audio. A Radio MUST ignore payload fields it does not know, so that
later RFCs can add to them.

**The woken Radio.** Apple's framework requires the app to answer the push at
once, without the network, with the participant to show {{APPLE-PTT}}. The
Radio shows the Channel name from its own Channel list as the participant. It
then joins `ref` with `replay=1` ({{hearing-a-turn-from-its-start}}), and once
`replay` names the Talker it shows their name instead. A Radio answers a payload
whose `ref` is not on its list, or that it cannot read, by leaving the Push to
Talk channel. What it shows is in {{CLIENT-BEHAVIOUR}}.

## Hearing a Turn from Its Start

**The service keeps one Turn per Channel.** From `granted`, it keeps a copy of
each Frame it forwards for the Turn, in order, exactly as forwarded. It keeps
them while the Turn goes on and for **10 seconds after its `end`**, then drops
them. A new `granted` drops the last Turn's Frames at once, so it never holds
more than one Turn. It keeps at most **3,000 Frames** (60 seconds, the Turn
limit, {{turn-taking}}), and none past that. The copy is kept in memory only,
never written to storage, and a service restart loses it. This applies on a
Private Channel too ({{private}}).

**A Radio asks by joining with `replay=1`** ({{connecting}}):

~~~
wss://<service host>/ref/<ref>/ws?token=<token>&replay=1&key=<key>
                                 &ts=<ts>&nonce=<nonce>&sig=<sig>
~~~

**What the asking Radio gets.** Straight after `joined`, `transcripts` and,
while the Account's Transcripts are paused, `paused`, the service sends
`replay` ({{replay}}), then the kept Frames from `seq` 0, all at once, then
carries on as for any Member: the live Frames, `end`, and the rest. Nothing goes
between `joined` and the last kept Frame, so no Frame is doubled or skipped at
the join. With no Turn kept, `replay` says `frames: 0` and no kept Frame
follows. A Radio that does not ask gets no `replay` and no kept Frames.

**How the Radio plays it.** The Radio plays the kept Frames from `seq` 0 at
normal speed, starting as for any Turn ({{CLIENT-BEHAVIOUR}}), then the live
Frames straight after them. It hears the whole Turn, behind the other Members by
as long as it took to come on the Channel. Its playout MUST be able to hold
`frames` and every live Frame behind them, up to 3,000, and MUST NOT drop a kept
Frame as late. For a Turn in progress it has caught up when `end` comes and its
playout runs dry; for an ended Turn, after the last kept Frame.

**The Floor does not change.** The late Member is a listener. `joined`'s
`talking` names the Talker while the Turn goes on, and `floor` is answered as
for any Member ({{turn-taking}}). The Floor can be free while the Radio is still
playing what it was sent; what it does if its person presses then is in
{{CLIENT-BEHAVIOUR}}. The Turn's `transcript` comes to every Member on the
Channel, the late one included.

**An older service.** A service that does not know `replay=1` may accept the
join as a plain one ({{versioning}}). A Radio that asked treats a Frame, or any control message other
than `transcripts` and `paused`, arriving after `joined` with no `replay` before
it as "not replayed", and hears the live Frames only. A service that does not
know `/radio/push` answers it 404, and the Radio cannot be woken.

At most one Turn of at most 3,000 Frames is kept per Channel: about 200 KB at
codec 1, 1.9 MB at codec 0, and 4.5 MB in the worst case of 1,500-byte Frames.
The burst to the late Radio is the same size, once.

# Closed Accounts

An Account may be closed for a time, by those who run the service or by its own
Owners. It is opened again, or erased. Why it is closed is not part of this
protocol, and the wire has one word for it, `closed`, whatever the reason. The
reasons for the choices below are in {{OVERLINE-RFC0008}}.

**While it is closed,** the service closes every connection on its Channels with
1000 `closed` ({{connecting}}), and answers every request for it with **423**
`Account closed` (Section 11.3 of {{RFC4918}}) and `Retry-After`, as each
endpoint's answers table says: the Channel list, the joins by reference and by
name, `/transcribe` with or without a Channel, `/transcripts`, `/radio/push`
and `/radio/sign-in`. On the endpoints under `/radio/` and on `/transcribe` and
`/transcripts` the body is JSON. On the WebSocket join it is a plain-text line,
as every other refusal there is:

~~~
HTTP/1.1 423 Locked
Content-Type: application/json
Retry-After: 60

{"error":"Account closed"}
~~~
{: title="A signed request while the Account is closed"}

~~~
HTTP/1.1 423 Locked
Retry-After: 60

Account closed
~~~
{: title="A join while the Account is closed"}

`Retry-After` is in whole seconds (Section 10.2.3 of {{RFC9110}}). It is the
soonest the Radio should try again. The service sends 60 for now, and may send
more to slow Radios down. It is a pace, not a promise of when the Account
reopens. No answer says why the Account is closed, or when it might be erased.

`POST /radio/pair` ({{pairing}}) and `POST /radio/sign-out` ({{signing-out}})
answer as before. A signed request's signature, clock and key are checked first
({{unknown-and-removed-keys}}), so a removed key still gets 410 and an unknown
one 403. Nothing is sent to say the Account has opened again: it has no
connections to send on.

**A Radio that gets 423, or is closed with the reason `closed`:**

- keeps its key, its Channel list and the Channel it was on, and MUST NOT show
  its pairing screen or make a new key;
- MUST NOT try again sooner than `Retry-After`. After a close, which carries
  none, it waits 60 seconds;
- tries again with the request that answers first in its own flow: a paired
  Radio fetches its Channel list ({{the-channel-list}}), and a Radio joined by
  name joins;
- tries again every `Retry-After` while it is in use, and once when it comes
  back into use. It need not try while it sleeps;
- when an answer is not 423, carries on as that answer says. A 200 list takes
  it back to its Channel, and a 403 `Not paired` (the Account was erased and its
  keys with it) takes it to its pairing screen.

A Radio that cannot see a refusal's status, such as a browser on a WebSocket
join, learns that the Account is closed only from the `closed` reason. It
reconnects with its usual backoff ({{reconnecting}}).

**Once the Account is erased,** its Radio keys are gone, and every signed request
is answered as for an unknown key: **403** `Not paired`
({{unknown-and-removed-keys}}).

What a Radio shows while its Account is closed is in {{CLIENT-BEHAVIOUR}}.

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

### channels

Sent when anything in a paired Radio's Channel list changes, on every connection
that Radio has open by reference with its key, the Channel it was just removed
from included. It carries nothing more: the Radio fetches its list again
({{the-channel-list}}). A connection joined by name never gets it. The service
does not close the connection to a Channel the Radio was removed from: the Radio
leaves by itself.

~~~ json
{"t":"channels"}
~~~

### paused

Sent on every connection on every Channel of an Account, joined by reference or
by name: the Account's Transcripts are paused, or have resumed early. See
{{transcripts-paused}}.

~~~ json
{"t":"paused","on":true,"resumes":1796515200000}
~~~

~~~ json
{"t":"paused","on":false}
~~~

| Field | Type | Meaning |
|---|---|---|
| `on` | boolean | `true`: the Account's Transcripts are paused. `false`: they have resumed early |
| `resumes` | integer | With `on: true` only: when they resume, in milliseconds since 1970-01-01T00:00:00Z. Absent with `on: false` |
{: title="paused"}

### replay

Sent only to a Radio that joined with `replay=1`, after `joined`, `transcripts`
and any `paused`: how many kept Frames of the Channel's last Turn follow
straight after it. See {{hearing-a-turn-from-its-start}}.

~~~ json
{"t":"replay","who":1,"name":"Pop","spurt":7,"frames":96}
~~~

~~~ json
{"t":"replay","who":1,"name":"Pop","spurt":7,"frames":61,
 "ended":"end"}
~~~

~~~ json
{"t":"replay","frames":0}
~~~

| Field | Type | Meaning |
|---|---|---|
| `frames` | integer | How many kept Frames follow straight after this message. `0` when no Turn is kept, and then no other field is sent |
| `who` | integer | The Talker's sender id, as in the Frames' `sender` |
| `name` | string | The Talker's name. For an ended Turn the Talker may be off the Channel and their sender id given to someone else, so the Radio shows this name for this Turn |
| `spurt` | integer | The Turn's `spurt`, as in the Frames |
| `ended` | string | Only for a Turn that has already ended: its `end` reason ({{end-from-the-service}}). No `end` follows for it: the last kept Frame is the end of the Turn |
{: title="replay"}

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
received, and keep a copy for a Radio that comes on the Channel late
({{hearing-a-turn-from-its-start}}). The Talker never gets their own audio back.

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
the service, unless the Channel is Private ({{private}}) or the Account's
Transcripts are paused ({{transcripts-paused}}):

~~~
POST https://<service host>/transcribe?token=<token>&ref=<ref>
                    &who=<sender id>&spurt=<spurt>
                    &key=<key>&ts=<ts>&nonce=<nonce>&sig=<sig>
Content-Type: audio/wav
~~~

The request target is one line; it is folded above to fit the page. A Radio that
is not paired sends `channel=<channel>` in place of `ref` and does not sign
({{hack-day-shortcuts}}). A paired Radio MUST send `ref` and sign the request,
with the WAV as the body it hashes ({{signing-a-request}}).

| Parameter | Meaning |
|---|---|
| `token` | The shared test token ({{hack-day-shortcuts}}) |
| `ref` | The reference of the Channel the Turn was on ({{connecting}}) |
| `channel` | Not paired only: the Channel name of the Channel the Turn was on |
| `who` | The Talker's sender id |
| `spurt` | The Turn's `spurt` |
| `key`, `ts`, `nonce`, `sig` | Paired only: the signature ({{signing-a-request}}) |
{: title="/transcribe parameters"}

The body is a WAV of the Turn's audio as captured, at 16 kHz: mono 16-bit, the
Pre-roll included, at most 62 seconds. With codec 1 it is made from the audio the
Talker fed its encoder.

The service transcribes it once. If `who` is on the Channel, the service stores the
Transcript and sends a `transcript` message ({{transcript}}) to every Member on
the Channel, the Talker included. `name` is the Talker's name at the time; `at`
is when the Turn ended. Only one Turn happens at a time, so `at` is unique within
a Channel. The service answers the POST with `{"text":...}`, the words as a JSON
string.

Without `ref` or `channel`, `/transcribe` only answers with the words and sends
nothing.

| Status | Meaning |
|---|---|
| 200 | Transcribed |
| 401 | Wrong token; or `Bad signature`, `Clock` or `Replayed` ({{signing-a-request}}) |
| 400 | Not a WAV, or bad parameters, such as both `ref` and `channel` or a signature parameter missing or malformed. With `channel`: `No such Channel` if the Account has no Channel of that name, `The Channel is archived` if it is archived |
| 403 | `Not paired` ({{unknown-and-removed-keys}}) |
| 404 | `No such Channel`: no Channel has this `ref`, or it was deleted. `The Channel is archived`: it is archived. The Radio fetches its Channel list again ({{the-channel-list}}) |
| 409 | The Channel is Private ({{private}}) |
| 410 | `Removed` ({{unknown-and-removed-keys}}) |
| 413 | Too long |
| 423 | `Account closed`: the Account is closed ({{closed-accounts}}), with or without `ref` or `channel`. Carries `Retry-After` in seconds. The Turn has no Transcript |
| 429 | `Transcripts paused`: the Account's quota of transcribed minutes for today is used up. The body carries `resumes`, and `Retry-After` the seconds to it. The Turn has no Transcript, and the Radio MUST NOT send it again ({{transcripts-paused}}) |
| 502 | Transcription failed |
{: title="/transcribe answers"}

The service checks a request in this order, and answers the first that fails:
a body over the limit (413), by its `Content-Length` before anything is read,
or for a signed Turn once read; the token or the signature and the key (401,
403, 410); the Account (423); the parameters and the Channel (400, 404); the Channel's mode (409);
the Account's quota (429); the body (413, 400); then transcription (200, 502). The service reads the body only to check a signature
before the quota check.

A Radio MUST treat an answer from `/transcribe` that it does not know as a
failure for that Turn: the Turn has no Transcript, and the Radio does not send
it again.

The Channel's mode ({{private}}) decides whether Turns are transcribed at all,
and the Account's quota whether they are transcribed today
({{transcripts-paused}}). How a Radio shows them is in {{CLIENT-BEHAVIOUR}}.

## Coming on the Channel

A Radio coming on the Channel gets a `transcripts` message
({{transcripts-list}}) straight after `joined`: the last 20, oldest first. It
replaces whatever Transcripts the Radio was showing. A Radio that does not know
the message ignores it ({{control-messages}}). While the Account's Transcripts
are paused, a `paused` message follows straight after `transcripts`
({{transcripts-paused}}). A Radio that joined with `replay=1` then gets `replay`
and the kept Frames ({{hearing-a-turn-from-its-start}}).

## Older Transcripts

A Radio with room to scroll back fetches older Transcripts over HTTP:

~~~
GET https://<service host>/transcripts?token=<token>&ref=<ref>
                    &before=<at>
                    &key=<key>&ts=<ts>&nonce=<nonce>&sig=<sig>
~~~

The request target is one line; it is folded above to fit the page. As for
`/transcribe`, a paired Radio MUST send `ref` and sign the request, and a Radio
that is not paired sends `channel=<channel>` in place of `ref` and does not sign.

The service answers `{"list":[...]}`: up to 20 Transcripts that ended before
`before`, oldest first, each shaped as in the `transcripts` message. An empty list
means there are no more.

| Status | Meaning |
|---|---|
| 200 | The list |
| 401 | Wrong token; or `Bad signature`, `Clock` or `Replayed` ({{signing-a-request}}) |
| 400 | Bad parameters, such as both `ref` and `channel` or a signature parameter missing or malformed. With `channel`: `No such Channel` or `The Channel is archived`, as for `/transcribe` |
| 403 | `Not paired` ({{unknown-and-removed-keys}}) |
| 404 | `No such Channel` or `The Channel is archived`, as for `/transcribe` |
| 410 | `Removed` ({{unknown-and-removed-keys}}) |
| 423 | `Account closed`, as for `/transcribe` ({{closed-accounts}}) |
{: title="/transcripts answers"}

## Keeping Transcripts

The service keeps every Transcript of a Channel, words only, never audio, until
a way to clear them is specified ({{hack-day-shortcuts}}). An entry is at most
about 1 KB, since a Turn is at most 62 seconds.

The service already hears the audio (TLS only, {{hack-day-shortcuts}}), so
transcription changes nothing about who can hear a Turn. When end-to-end sealing
arrives, transcription moves to a Member's device.

## Transcripts Paused

Each Account has a daily quota of transcribed minutes, counted per UTC day. It is
used up once today's use reaches it, and then the Account's Transcripts are
paused until the next 00:00 UTC. A quota of 0 is always used up.
Turns do not change: the Floor, Frames and Turns work exactly as before, and a
Radio never goes quiet because Transcripts are paused. How the quota is set is
not part of this protocol. The reasons for the choices below are in
{{OVERLINE-RFC0007}}.

**Past the quota, `/transcribe` answers 429** ({{RFC6585}}):

~~~
HTTP/1.1 429 Too Many Requests
Content-Type: application/json
Retry-After: 9960
Date: Sat, 05 Dec 2026 21:14:00 GMT

{"error":"Transcripts paused","resumes":1796515200000}
~~~

| Field | Type | Meaning |
|---|---|---|
| `error` | string | `Transcripts paused` |
| `resumes` | integer | When the Account's Transcripts resume, in milliseconds since 1970-01-01T00:00:00Z: the next 00:00 UTC |
{: title="/transcribe paused answer"}

`Retry-After` is the whole seconds to `resumes`, rounded up (Section 10.2.3 of
{{RFC9110}}). It is there for anything generic that reads it; a Radio reads
`resumes`. The service transcribes, sends, keeps and counts nothing for a
refused Turn, and reads its body only to check a signature. Every `/transcribe`
that would run transcription counts against the Account it resolves to, with
`ref` or `channel` or without either, signed or with the token.

**The Turn that crosses the line is transcribed in full.** The service decides
by the Account's use when the POST arrives. A Turn that starts inside the quota
is transcribed and sent, even if its minutes take the Account past it; the next
one is refused. `/transcripts`, `transcript`, `transcripts` and `joined` are not
limited by the quota.

**The service sends `paused`** ({{paused}}) only to the connections on the
Account's own Channels:

- `on: true` to every connection as soon as the quota is used up: when the
  Turn that crosses the line has been transcribed, and when the quota is
  lowered to today's use or below;
- `on: true` to a Radio coming on a Channel while the Account is paused,
  straight after `joined` and `transcripts`. Nothing is sent on joining when it
  is not;
- `on: false` to every connection only when Transcripts resume before
  `resumes`, because the quota was raised above today's use. The service does
  not send it at 00:00 UTC.

**A Radio keeps one piece of state** for the Account: paused until `resumes`, or
not paused.

- `paused` with `on: true` sets it, with that `resumes`; `on: false` clears it.
- A 429 `Transcripts paused` from `/transcribe` sets it too, with the answer's
  `resumes`.
- At `resumes` the Radio clears it by itself, reading the time by the service's
  clock: its own clock plus the difference from the last `Date` it saw
  ({{signing-a-request}}).
- On every `joined`, a Radio clears it first. If the Account is still paused,
  a `paused` follows straight after `transcripts`.
- While it is set, a Radio SHOULD NOT POST its Turns to `/transcribe`. The
  service refuses them by its own count either way.
- A Radio MUST NOT send a refused Turn again, at `resumes` or ever. Sent later,
  it would land in the Channel late, out of order, and on the next day's
  minutes.
- A Radio MUST NOT stop, delay or refuse a Turn because Transcripts are paused.

How a Radio shows that Transcripts are paused is in {{CLIENT-BEHAVIOUR}}.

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

A signed request ({{signing-a-request}}) with the key of test 1 in Section 7.1 of
{{RFC8032}} (secret key `9d61b19d...7f60`), so that the signature can be
reproduced:

~~~
key   = 11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo
ts    = 1764792000000
nonce = AAECAwQFBgcICQoLDA0ODw     (bytes 00 01 ... 0f)
~~~

The signed text, with each line feed shown as a line break and the fourth line
folded to fit the page:

~~~
overline-v1
GET
/radio/channels
key=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo&ts=1764792000000
  &nonce=AAECAwQFBgcICQoLDA0ODw
47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU
~~~

The signature, one string folded to fit the page:

~~~
sig = w-YQNopQEVxXJKB3DLP3U9W2cR7Ll32t8K_AAQn3HxX4G9cTpc20Tc4K
      EoBzcZhDcFivNT5S72M35ywTzh8OAA
~~~

The request is `GET /radio/channels?`, then the fourth line of the signed text,
then `&sig=` and the signature.

Some Ed25519 signers add randomness to each signature, as Apple's CryptoKit
does, so their signature of this text differs from `sig` above, and from one
signing to the next, while still verifying with `key`. Such a Radio checks its
signed text byte for byte against the vector, that `sig` verifies with `key`,
and that its own signature verifies. The service only verifies.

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
`version` byte and the `v` in `joined`. Three changes are exceptions:

- **A new control message or close reason.** Radios ignore messages they do not
  know, and treat a close with a reason they do not know as a drop
  ({{reconnecting}}), so adding either does not bump the version (`transcript`,
  `transcripts`, `private`, `channels`, `paused` and `replay` were added this
  way, and the close reasons `removed` and `closed`).
- **A new codec value.** A codec value added by an RFC does not bump the version,
  provided every conforming Radio is required to decode it (codec 1 was added
  this way).
- **A new endpoint, query parameter or refusal.** A new path or query
  parameter, or a new error answer from an HTTP endpoint, does not bump the
  version, provided nothing sent on the open connection of a Radio that does
  not use it changes, and any other request a Radio could already send gets
  the same answer as before. A Radio that does not know a new path or
  parameter never uses it, and a service that does not know it refuses it
  before any upgrade or, for a query parameter, ignores it. A Radio that does
  not know a new error answer treats it as the endpoint's failure. A new query
  parameter may change what its own sender gets on its connection, as
  `replay=1` does, provided no other Radio's connection changes. Signed
  requests, pairing, the Channel list, joining by reference, signing in and
  out, the quota's 429 on `/transcribe`, `/radio/push`, `replay=1` and 423
  `Account closed` were added this way.

The service MUST accept every version that has shipped, so a Radio that missed an
update keeps talking. How Radios of different versions share one Channel is for
the version that brings `overline.v2` to settle.

# Changing This Specification

This section is to be removed before publication.

Wire changes go through a numbered RFC in `docs/rfcs/` of the repository, accepted
by both authors (issue #146). Wording fixes, and the client behaviour in
{{CLIENT-BEHAVIOUR}}, may be changed by either author.

This version folds in eight accepted RFCs: RFC 0001 from issue #149, the
`overline.v1` subprotocol; RFC 0002 from issue #54, Opus as codec 1; RFC 0003
from issue #201, Radio keys and pairing {{OVERLINE-RFC0003}}; RFC 0004 from
issue #202, the Channel list and joining by reference {{OVERLINE-RFC0004}};
RFC 0005 from issue #296, waking a Radio for a Turn {{OVERLINE-RFC0005}};
RFC 0006 from issue #317, a signed-in Person's Radio {{OVERLINE-RFC0006}};
RFC 0007 from issue #341, telling a Radio its Account's Transcripts are paused
{{OVERLINE-RFC0007}}; and RFC 0008 from issue #390, telling a Radio its Account
is closed {{OVERLINE-RFC0008}}.

# Security Considerations

To be written (issue #157). This version relies on TLS {{RFC8446}} alone, and on
a shared token alongside each Radio's own key ({{hack-day-shortcuts}}).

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
- **The private key never leaves the Radio** ({{the-key-pair}}). The service
  holds only public keys, so a copy of its storage lets no one pose as a Radio.
- **A signed request cannot be replayed** after 5 minutes (`ts`) or within them
  (`nonce`), and cannot be moved to another request, since the signed text
  covers the method, path, query and body ({{signing-a-request}}). It does not
  cover the host: a key is registered with one service only, and the first line,
  `overline-v1`, keeps a signature from being used for anything but Overline.
- **The signature is in the URL,** as the token is, so it may be logged. A
  logged signature is useless after 5 minutes and already used within them.
- **A Pairing code is not a secret.** Only an Admin signed in to the Portal can
  use one to add a Radio. The code needs to be hard to mistype, not hard to
  guess. Registering needs no secret, so the service limits it ({{pairing}}).
- **A removed key is refused for good** ({{unknown-and-removed-keys}}), so a lost
  Radio, once removed, cannot come back with its old key. A Radio that has not
  been removed is still that Radio.
- **A reference is not a secret.** It grants nothing: while the shared token
  lasts the token is the gate. The `channels` message carries no data and goes
  only to the Radio whose list changed.
- **Signing in binds a key to a Person** ({{signing-in}}). The signature proves
  the Radio holds the key, and the provider's token proves the Person signed
  in. The token is not inside the signature, because a browser's script cannot
  read the provider's cookie. The main threat is another page getting a
  Person's browser to sign in a key of its own. The `Origin` check, the JSON
  body, no cross-origin headers on `/radio/sign-in`, and a provider cookie that
  is `SameSite=Lax` or stricter each stop it. A phone app sends no cookie, so it
  cannot be ridden this way.
- **A sign-in is always fresh.** The service refuses a token issued more than
  10 minutes ago, and the sign-in provider's session for Radios SHOULD be short,
  such as 15 minutes, and separate from the Portal's. A Radio never keeps the
  token ({{signing-in}}).
- **Removal sticks.** A Radio removed, signed out, or removed with its Person
  gets 410 for good, and MUST NOT sign in again by itself
  ({{following-a-person}}).
- **A refused Turn's audio is not used** ({{transcripts-paused}}): the service
  refuses on the quota before it reads the body, except to check a signed Turn's
  signature, which covers the body. That audio is not transcribed, kept or
  counted.
- **A Radio can only be woken for its own Channels.** The service checks `ref`
  against the Radio's Channel list when it registers a Push token, and forgets
  the token when the Channel leaves it ({{registering-a-push-token}}).
- **Waking cannot be used to pester.** Pushes go only on a granted Turn, which
  only a Member on the Channel can start, once per Turn per Radio and at most 20
  a minute ({{when-the-service-pushes}}).
- **Audio is held a little longer.** The service already passes every Frame
  through its memory. It now holds one Turn per Channel for as long as the Turn
  plus 10 seconds, in memory only, never in storage or a log, on a Private
  Channel too ({{hearing-a-turn-from-its-start}}). With end-to-end sealing, the
  kept Frames are sealed bytes like any others.
- **The push service's key** is a service secret, never sent to a Radio.
- **Only a closed Account's own Radios learn it is closed.** The 423 comes after
  the signature and key checks ({{unknown-and-removed-keys}}), so it says
  nothing to a stranger. `/transcribe` refuses before it reads the body, so no
  audio of a closed Account is read, transcribed or kept, and its Radios check
  once a `Retry-After` rather than looping ({{closed-accounts}}).
- **Erasure stays erasure.** Once an Account is erased its keys are gone, and
  the 403 is an unknown key's answer. The service keeps no mark that a key was
  ever in that Account, which a 410 or an answer of its own would need.

# Privacy Considerations

To be written (issue #158).

Points already decided:

- **A public key is a stable identifier for a Radio.** It is sent only to the
  service and shown to no Member: Members still see each other only by name.
- **At registration** ({{pairing}}) the service learns a public key, a `model`
  string, the IP address (for the limit, not kept), and the time. A waiting key
  is forgotten an hour after its last code expired.
- **The Channel list** ({{the-channel-list}}) tells a Radio only its own Channels
  and its own name, and only to the holder of its key. A renamed Channel keeps
  its reference, so only Radios with it on their list learn the new name.
- **A Person's email** reaches the Radio they sign in on, in the `signed-in`
  answer, and only the holder of the key with a good token for that Person
  gets it. Members never do: a Member is known only by the Radio's name, which
  the service never makes from the email ({{signing-in}}). A `choose` answer
  lists only the Person's own Accounts, and `No such Account` does not say
  whether an Account exists.
- **A Push token** is kept with the Radio's record, never logged, never shown
  to any Member, and never sent back on the wire. It is forgotten with the
  Radio and with the Account ({{registering-a-push-token}}).
- **What the push service learns:** the token, that a push for this app went to
  this Radio at this time, and the Channel's reference. Not who is talking, not
  their name, not the Channel name, and no audio or words
  ({{when-the-service-pushes}}). The reference is opaque, but it is stable, so
  the push service could tell that pushes to several Radios are for the same
  Channel.
- **Replay lets a late Member hear a Turn from before it came,** and no more
  than it would have heard on the Channel. Only a Member that joins by
  reference, with its own key, can ask, and every Member sees it arrive with
  `member`. It cannot ask for an older Turn than the last, or one more than 10
  seconds over ({{hearing-a-turn-from-its-start}}).
- **`paused`** ({{paused}}) goes only to the Account's own Channels and carries
  no counts. Every Account resumes at the same 00:00 UTC, so `resumes` says
  nothing about the Account.
- **Why an Account is closed is not on the wire** ({{closed-accounts}}). A Radio
  is often held by someone who is not a Person of the Account, such as a child
  or a grandparent. Whether those running the service suspended it or an Owner
  is deleting it, and when it might be erased, is told to its Persons in the
  Portal, not to everyone within earshot of a Radio. One word, `closed`, tells
  the Radio all it needs.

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
| Shared test token in the URL | Each Radio signs its requests with its own key pair ({{radio-keys}}); only a Member of a Channel may join it | #153 |
| A Radio may join, and send Transcripts, by Channel name, resolved within the one Account ({{connecting}}) | Joining by reference only ({{OVERLINE-RFC0004}}). The name URL and `channel` go once both R1s and the puck are paired and join by reference, talk.html joins by reference (which waits for browsers to sign in, {{signing-in}}, so this document is not submitted before then), and the service's `joined by name` log has been empty for 7 days; the service then answers them 404. The service logs `joined by name`, with the Member name and the Channel name, for each join by name | #202 |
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
   Channel must be in the URL anyway. Putting the rest there too means the
   connection is usable as soon as it opens, one round trip sooner.
3. **A `spurt` field.** Added so receivers can tell Turns apart, and because the
   planned sealing nonce is (sender, spurt, Frame).
4. **The service assigns sender ids,** until sealing fixes them to a Radio's
   key.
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
11. **Radio keys, pairing, the Channel list and joining by reference.** Ed25519,
    a timestamp and nonce rather than a challenge, polling to learn a Radio was
    added, the `channels` message, the `/ref/<ref>/ws` path, and staying
    `overline.v1`: the reasons and the alternatives are in {{OVERLINE-RFC0003}}
    and {{OVERLINE-RFC0004}}.
12. **Signing in, and pausing Transcripts.** The sign-in URL on the web Radio's
    own host, the `choose` answer, refusing a key paired by code, removing a
    Radio on sign-out, the 429 with `resumes`, the `paused` message, and
    rewording the third Versioning exception rather than moving to
    `overline.v2`: the reasons and the alternatives are in {{OVERLINE-RFC0006}}
    and {{OVERLINE-RFC0007}}.
13. **Waking a Radio.** One Push token per Radio for one Channel, a payload
    with only the Channel's reference, keeping the last Turn 10 seconds past its
    `end`, the `replay` message with `frames: 0`, and staying `overline.v1`:
    the reasons and the alternatives are in {{OVERLINE-RFC0005}}.
14. **Closed Accounts.** One word, `closed`, for a suspension and a deletion,
    423 on every request in place of the list, checking every `Retry-After`
    rather than a message on reopening, no reason or date on the wire, 403
    after erasure, and staying `overline.v1`: the reasons and the alternatives
    are in {{OVERLINE-RFC0008}}.

# Implementation Notes
{: removeInRFC="true"}

The reference service runs on Cloudflare Workers with one Durable Object per
Channel, and transcribes with Workers AI Whisper. The reference Radios are an
Android app, a web page, and a shared C core for embedded builds. All live at
<https://github.com/cgbarlow/popsradio>.

Some WebSocket client libraries do not check the subprotocol in the server's
answer (OkHttp and Espressif's `esp_websocket_client` among them). A Radio built
on one checks it itself, or relies on `joined`'s `v` ({{subprotocol}}).

The reference deployment's sign-in provider is Cloudflare Access, with an
application for Radio sign-in of its own, separate from the Portal's. Access
hands the service its `Cf-Access-Jwt-Assertion` header, an RS256 JWT whose `iss`
is the team domain and whose `aud` is that application's audience tag. A
browser Radio gets Access's `CF_Authorization` cookie by visiting a sign-in page
on the site, top level; a phone app runs Access's Managed OAuth in the system's
browser sheet and sends the access token it gets as `Authorization: Bearer`.
When Access is replaced, the Radio sends the new provider's token the same way,
and the endpoint does not change ({{signing-in}}).

The reference service sends APNs pushes with token-based authentication: a
`.p8` key kept as a service secret, never in the repository, and a JWT made
from it reused for up to an hour, as Apple asks. APNs takes HTTP/2 only;
whether a Cloudflare Worker's `fetch` reaches it over HTTP/2 is proved in the
service's own tests before anything depends on it. If it cannot, a small relay
inside the Channel service that speaks HTTP/2 sends the push, and nothing on
the wire changes ({{when-the-service-pushes}}).
