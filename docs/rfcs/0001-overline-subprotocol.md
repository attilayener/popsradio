# RFC 0001: Radios offer the overline.v1 WebSocket subprotocol

Status: accepted; folded into the spec by #189
Issue: #149
Authors: Chris Barlow, Richard Fortune

## Summary

Every Radio offers the WebSocket subprotocol `overline.v1` when it connects, and the Channel service answers with it. The subprotocol becomes the one place a connection's Overline version is agreed; the Frame `version` byte and `joined`'s `v` repeat it. Radios that offer nothing keep working until every Radio we ship offers it. A Member notices nothing.

## Motivation

Today the version is only known after the connection is up: `joined` says `v`, and each Frame carries a `version` byte. Nothing in the handshake says "this is Overline", so the service can't turn away a Radio it can't serve before it takes a Member slot, and other WebSocket software on the same host can't tell our traffic apart. RFC 6455 §1.9 gives the handshake a field for exactly this, and an Experimental RFC is expected to register its name with IANA (#159). Deciding it now, while only our own R1s, browsers and the ESP32 build connect, is cheap.

## The change on the wire

**Connecting.** A Radio MUST send `Sec-WebSocket-Protocol: overline.v1` in its opening handshake (RFC 6455 §4.1). The URL and its query stay as they are. A Radio that speaks several versions lists them all, newest first, for example `overline.v2, overline.v1`.

**The service's answer.** The service picks the highest version it speaks from those offered and sends it back in the 101 response, `Sec-WebSocket-Protocol: overline.v1` (RFC 6455 §4.2.2). It ignores offered values it doesn't know.

**Nothing it knows.** If the Radio offered one or more subprotocols and none is an `overline.v<N>` the service speaks, the service MUST refuse before the upgrade with HTTP **400** and the body `No supported Overline version`, as it does for a bad channel or name. It MUST NOT accept without a subprotocol: a browser fails that connection anyway (WHATWG WebSockets, "establish a WebSocket connection", step 11.2), and an R1 or ESP32 would connect speaking a version the service doesn't.

**Offered nothing (during the move).** If the Radio sends no `Sec-WebSocket-Protocol` header, the service accepts it as `overline.v1`, sends no subprotocol back, and logs `no subprotocol` with the Radio's name. See Compatibility for when this ends.

Examples:

~~~
GET /channel/family/ws?token=…&name=Bob HTTP/1.1
Upgrade: websocket
Sec-WebSocket-Protocol: overline.v1

HTTP/1.1 101 Switching Protocols
Sec-WebSocket-Protocol: overline.v1
~~~

~~~
GET /channel/family/ws?token=…&name=Bob HTTP/1.1
Sec-WebSocket-Protocol: overline.v9

HTTP/1.1 400 Bad Request

No supported Overline version
~~~

The token never goes in `Sec-WebSocket-Protocol`.

## Compatibility and version

**Naming.** Version N of Overline is `overline.v<N>`, with N a decimal integer and no leading zeros: `overline.v1`, `overline.v2`. A version is bumped by the rule in the spec's Versioning section, which doesn't change: a new control message doesn't bump it, any other wire change does. Whether Opus (#54, RFC 0002) bumps the version is for that RFC; if it does, it is `overline.v2`.

**One source of truth.** The subprotocol the service selected is the connection's version. `joined`'s `v` MUST equal N, and every Frame on that connection, in both directions, MUST carry `version` = N. The subprotocol wins because it is agreed first, before either side sends anything. The service drops a Frame whose `version` isn't its connection's N, as it drops a wrong version today.

**When they disagree.** If a Radio gets a subprotocol it didn't offer, it fails the connection (RFC 6455 §4.1). Browsers do this themselves; OkHttp and `esp_websocket_client` don't, so the R1 app checks it and the ESP32 relies on `joined`. If `joined`'s `v` isn't the selected N, the Radio closes with code 1002 (protocol error), logs it, and reconnects with its usual backoff: it is a service bug, not something to work round. A Radio that sent no subprotocol takes `joined`'s `v` as its version, as today.

**The move.** The order is the tickets' order: the service first (#150), then the R1 (#151) and the web (#152), then the ESP32 firmware (a ticket to open). The service must go first because a browser that offers `overline.v1` and gets nothing back fails the connection. Radios that offer nothing are accepted until all of these hold:

1. #150, #151 and #152 are merged and deployed, and the ESP32 firmware offers it;
2. both R1s run a build that offers it;
3. the service's `no subprotocol` log is empty for 7 days.

Then a spec PR, citing this RFC, makes the header required: a Radio without it gets HTTP 400 `No supported Overline version`. That PR needs no new RFC, since this one agrees it. It MUST land before the draft is submitted to the RFC Editor, so the published spec has no fallback. The service still accepts every shipped version, as Versioning requires; `overline.v1` is one.

**Mixed versions on one Channel** (a v1 R1 and a v2 browser) are for the RFC that brings `overline.v2` to settle. This RFC only makes sure the service knows each connection's version.

## Platforms

| Radio or service | How | Checked |
|---|---|---|
| Channel service (Cloudflare Worker and Durable Object) | `request.headers.get("Sec-WebSocket-Protocol")` in `Channel.fetch`; return `new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": "overline.v1" } })`. The Worker already passes the request through untouched | Cloudflare's WebSocket and Durable Object docs don't mention subprotocols; the runtime doesn't add the header for us. The #150 test against `wrangler dev` is the proof |
| Browser (`talk-radio.js`) | `new WebSocket(url, ["overline.v1"])`; read `ws.protocol` on open | WHATWG WebSockets: the constructor takes `protocols`, and fails the connection if the server answers none |
| R1 (`ChannelClient.kt`, OkHttp 5.5.1) | `Request.Builder().url(url).header("Sec-WebSocket-Protocol", "overline.v1")`; check `response.header("Sec-WebSocket-Protocol")` in `onOpen` | OkHttp's `checkUpgradeSuccess` doesn't check the subprotocol, so the app must |
| ESP32 (`firmware/main/session.c`, `esp_websocket_client` ^1.5.0) | `.subprotocol = "overline.v1"` in `esp_websocket_client_config_t` | Espressif's docs: the client "does not do any subprotocol related checks" on the reply, so it relies on `joined`'s `v` |

No platform blocks this.

## Tests

| Lane | Offered | Not offered | Only unknown (`overline.v9`) |
|---|---|---|---|
| service (#150) | 101 with `Sec-WebSocket-Protocol: overline.v1`; `joined` `v` = 1 | 101 with no subprotocol; `joined` `v` = 1; `no subprotocol` logged | 400 `No supported Overline version`; no Member added |
| service, also | `overline.v9, overline.v1` → selects `overline.v1` | | `chat` alone → 400 |
| web (#152) | `ws.protocol === "overline.v1"` against the local service | — | a fake socket answering a protocol not offered: the Radio reports the failure |
| R1 (#151) | JVM test: the request carries the header; log line shows it answered; still connects to the deployed service | — | `joined` `v` = 2 on a v1 connection: closes 1002 and reconnects |
| ESP32 (to open) | log shows `overline.v1` offered; connects to the deployed service | — | — |

## Security and privacy

The subprotocol names the protocol and version, nothing about the Member. It travels inside TLS, like the rest of the handshake. Refusing an unknown version before the upgrade costs the service no Member slot and no Durable Object state. Putting the token in `Sec-WebSocket-Protocol`, a known trick for browsers, is ruled out: subprotocol values get logged as ordinary headers and are not meant to be secret.

## IANA

Register in the WebSocket Subprotocol Name Registry (First Come First Served; checked 4 December, no `overline` entry). The template, filled in through #159 when the draft is submitted:

| Field | Value |
|---|---|
| Subprotocol Identifier | `overline.v1` |
| Subprotocol Common Name | Overline, version 1 |
| Subprotocol Definition | draft-barlow-overline (this document) |
| Reference | the published RFC, once it has a number |
| Change Controller | the authors, Chris Barlow and Richard Fortune |

Later versions register their own name (`overline.v2`) in the RFC that brings them.

## Alternatives

- **One name, `overline`, with the version only in `joined` and the Frame.** Simpler to register, but the service learns the version too late to refuse cleanly, and two versions can't be offered side by side.
- **Accept unknown-only offers without a subprotocol.** RFC 6455 allows it, but browsers fail the connection anyway and the R1 and ESP32 would carry on with the wrong version.
- **426 Upgrade Required for an unknown version.** 426 asks the client to upgrade to a different protocol (RFC 9110 §15.5.22); the problem here is a version, and 400 matches the service's other refusals.
- **No fallback at all.** Would break both R1s and the ESP32 the moment the service deploys.

## Decision

Accepted by Chris (cgbarlow) and Richard (richardofortune) together on 4 December 2026, as written; they expect to amend it later by a new RFC if needed.
