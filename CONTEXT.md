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
A group of Radios that hear each other. Each Channel has its own opaque reference; its **Channel name**, such as `kitchen`, is only a label, so two people's Channels may share a name and still be different Channels. Its Account tells the Channel service which Channel a name means. An Owner or Admin archives a Channel before it can be deleted; an archived Channel leaves every Radio but keeps its Transcripts. Each Channel has a region, where the Channel service made it: its Account's when it was made, unless an Owner or Admin picked another. An Owner or Admin can move it to another region later; it keeps its reference, name, Transcripts and Private.
_Avoid_: room, group, chat

**Channel name**:
The label people see and type for a Channel, such as `kitchen`. Unique within its Account, not on its own; never the Channel's identity.
_Avoid_: channel id, slug

**Member**:
A Radio linked to a Channel. It stays a Member while it is off the Channel. One Person's browser and R1 are two Members.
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

## People

**Account**:
A group of people, such as a family, a team or friends. It owns Channels and Radios, has a region its new Channels are made in by default, and every Radio acts for exactly one Account.
_Avoid_: tenant, organisation, household, workspace

**Person**:
Someone who signs in. A Person can be in several Accounts, with a role or none in each. A Person is not a Member: a Member is a Radio on a Channel, and one Person's Radios are several Members.
_Avoid_: user, member, login, account holder, profile

**Owner**:
A Person's role in an Account that lets them do everything in it, including making Owners and Admins, choosing its region and deleting it. Every Account has at least one Owner.
_Avoid_: superuser, operator, account holder

**Admin**:
A Person's role in an Account that lets them manage its Channels, its Radios and the Persons with no role. A Person with no role just uses their Channels.
_Avoid_: user, superuser, operator

**Steward**:
Someone who runs the service for every Account: approves Applications, sees each Account's usage and quota, and can suspend an Account. A Steward belongs to no Account through that role and never sees any Account's Channels or Transcripts.
_Avoid_: superuser, moderator, admin, operator

**Invite**:
A one-use link, lasting 7 days, that brings a Person into an Account with a role and, for a Person with no role, their Channels; or, from an approved Application, has them start a new Account as its Owner.
_Avoid_: invitation code, Pairing code, invite code

**Application**:
A request to join the beta, reviewed by a Steward.
_Avoid_: signup, waitlist entry, registration

## Building

**Portal**:
The website, at `/portal` on the site, where a Person sees their Accounts and Channels, an Owner or Admin manages an Account's Channels, Radios and Persons, and a Steward reviews Applications.
_Avoid_: admin, dashboard, console

**Pairing code**:
The short code a Radio that hasn't been added shows, as six characters and as a QR code, so an Owner or Admin can add it in the Portal. It proves the Radio's own key and lasts ten minutes.
_Avoid_: activation code, PIN, invite

**Radio key**:
The key pair a Radio makes for itself and signs its requests with. The private half never leaves the Radio; the Channel service knows the Radio by the public half. A removed Radio makes a new one.
_Avoid_: device key, credential, identity

**RFC**:
A numbered proposal to change Overline's wire, in `docs/rfcs/`. Both people accept it before it goes into the spec.
_Avoid_: proposal, change request, PEP

**Channel service**:
The Cloudflare Worker and its one Durable Object per Channel, which runs the Floor and passes Frames between Members.
_Avoid_: server, backend, relay, gateway

**Overline**:
The open push-to-talk radio protocol between every Radio and the Channel service: its wire only, specified in `docs/protocol.md`. Code and app names stay popsradio.
_Avoid_: walkie-talkie protocol, protocol v0.1
