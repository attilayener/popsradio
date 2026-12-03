# Pop's Radio

A push-to-talk family radio: a person holds a button, speaks, and everyone else on the channel hears them. These are the words the docs, the code, the issues and the coding agents all use.

## Talking

**Radio**:
Any device a person talks and listens through: a flashed R1, a browser, and later an ESP32 build.
_Avoid_: client, device, endpoint, handset

**R1**:
The Rabbit R1 hardware, flashed with LineageOS and running our app. One kind of Radio.
_Avoid_: rabbit, handset

**Channel**:
A named group of Radios that hear each other, such as `family`.
_Avoid_: room, group, chat

**Member**:
A Radio linked to a Channel. It stays a Member while it is off the Channel. One person's browser and R1 are two Members.
_Avoid_: participant, peer, user

**On the Channel**:
A Member connected to its Channel right now, as in "3 on".
_Avoid_: online, present, joined (except for the wire messages)

**Floor**:
The right to talk on a Channel. Only one Member holds it at a time.
_Avoid_: lock, token, mic

**Talker**:
The Member that holds the Floor.
_Avoid_: speaker, sender

**Turn**:
One hold of the talk button by the Talker, from `granted` to `end`. Numbered on the wire by the `spurt` field.
_Avoid_: spurt (except for the wire field itself), transmission, message, over

**Frame**:
20 ms of audio in one binary message, with its 8-byte header.
_Avoid_: packet, chunk, buffer

**Pre-roll**:
The audio a Radio captures between the button going down and `granted` arriving, sent at the start of the Turn.
_Avoid_: pre-buffer, lead-in

**Transcript**:
The words of one Turn, made once from the Talker's recording and sent to every Member of the Channel.
_Avoid_: caption, subtitles, voice-to-text

**Private**:
A Channel mode in which no Turn is transcribed or kept. Its opposite is Transcribe, the default.
_Avoid_: incognito, off the record, mute

## Building

**Portal**:
The website, not built yet, where the family manages Channels and their Members.
_Avoid_: admin, dashboard, console

**RFC**:
A numbered proposal to change Overline's wire, in `docs/rfcs/`. Both people accept it before it goes into the spec.
_Avoid_: proposal, change request, PEP

**Channel service**:
The Cloudflare Worker and its one Durable Object per Channel, which runs the Floor and passes Frames between Members.
_Avoid_: server, backend, relay, gateway

**Overline**:
The open push-to-talk radio protocol between every Radio and the Channel service: its wire only, specified in `docs/protocol.md`. Code and app names stay popsradio.
_Avoid_: walkie-talkie protocol, protocol v0.1
