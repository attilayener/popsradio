# Architecture

How Pop's Radio is put together on `main` today: the Radios, the site, the Channel service and where things are kept. It uses the words in [CONTEXT.md](../CONTEXT.md). For the detail, read:

- [Overline](protocol.md), the wire between every Radio and the Channel service
- [Client behaviour](client-behaviour.md), what every Radio shows and plays
- [The service's README](../service/README.md), every route, the Cloudflare set-up and how to run it
- The decisions: [ADR 0001](adr/0001-channel-identity-is-a-reference.md) (a Channel is known by its reference, not its name) and [ADR 0002](adr/0002-one-register-per-account.md) (one register per Account, one identity seam, Stewards outside every Account)
- The [RFCs](rfcs/README.md), each change to the wire

When a change alters the architecture, this page and its diagrams change in the same pull request ([AGENTS.md](../AGENTS.md)).

## The whole system

There are two hosts. `popsradio.chrisbarlow.nz` is the site: plain HTML, CSS and JavaScript on GitHub Pages ([`CNAME`](../CNAME)), with no build step, published when a change is merged to `main`. Cloudflare proxies that name, so two Cloudflare Access apps can stand in front of parts of it, and Worker routes can send two paths to the Channel service. `pops-api.chrisbarlow.nz` is the Channel service's own custom domain, where Radios join Channels and make their signed requests.

The Channel service is one Cloudflare Worker, `popsradio-channel` ([`service/wrangler.jsonc`](../service/wrangler.jsonc)), with three kinds of Durable Object, all stored in SQLite. It calls Workers AI for Transcripts, Apple's push service (APNs) to wake a phone when a Turn starts ([RFC 0005](rfcs/0005-waking-a-radio.md)), Cloudflare Turnstile to check a beta Application, Cloudflare's API to keep the Access group "Pop's Radio people" in step with who is in an Account ([#490](https://github.com/cgbarlow/popsradio/issues/490)), with the secret `CF_ACCESS_API_TOKEN`, and Mailjet's Send API v3.1 to send its emails: Invites and "You've been added" ([`service/src/outbox.ts`](../service/src/outbox.ts), #496). There is no D1, KV or R2, and audio is never stored: a Channel keeps the last Turn's Frames in memory only, for a Radio that comes on late.

```mermaid
flowchart LR
  subgraph Radios
    R1["R1 app<br/>(Android, r1 flavour)"]
    Phone["Android phone app<br/>(phone flavour)"]
    IOS["iOS app"]
    Talk["talk.html<br/>(browser Radio)"]
    Puck["ESP32 puck and radio<br/>(firmware)"]
  end
  Person(["A Person in a browser<br/>(Portal, beta page)"])

  subgraph CF["Cloudflare"]
    Access["Access<br/>(Portal app, sign-in app)"]
    Worker["Worker<br/>popsradio-channel"]
    DOs[("Durable Objects, SQLite<br/>Directory, Account, Channel")]
    AI["Workers AI<br/>(Whisper)"]
    Turnstile["Turnstile"]
    CFAPI["Cloudflare API<br/>(Access groups)"]
  end
  Pages["GitHub Pages<br/>(the static site)"]
  APNs["Apple push service<br/>(APNs)"]
  Mailjet["Mailjet<br/>(Send API v3.1)"]

  Person -->|"popsradio.chrisbarlow.nz"| Access
  Person -->|"pages"| Pages
  Talk -->|"/radio/sign-in"| Access
  Access -->|"/portal/api/*, /radio/*"| Worker
  R1 & Phone & IOS & Talk & Puck -->|"pops-api.chrisbarlow.nz<br/>WebSocket and signed HTTPS"| Worker
  Worker --> DOs
  Worker --> AI
  Worker --> Turnstile
  Worker -->|"sync the group<br/>Pop's Radio people"| CFAPI
  CFAPI -->|"who gets past"| Access
  Worker -->|"wake a Radio"| APNs
  Worker -->|"emails"| Mailjet
  APNs -.-> IOS
```

## Which request goes where

The Worker answers only the paths in its route table (`ROUTES` in [`service/src/index.ts`](../service/src/index.ts)); anything else is 404.

- **On the site's host,** Cloudflare looks at the path. `/portal/api/*` and `/radio/*` go to the Worker; everything else, `/portal/` itself included, is GitHub Pages. The Access app "Pop's Radio Portal" guards `/portal` and everything under it: one-time PIN by email, with an "Admins" policy for people and a "Portal CLI (service token)" policy for scripts. The Access app "Pop's Radio sign-in" guards only `/radio/sign-in`: one-time PIN, a "Family" policy, and Managed OAuth for the phone apps. The Admins and Family policies both include the Access group "Pop's Radio people", which the service keeps (see Signing in and Invites). Access hands the Worker a signed token (`Cf-Access-Jwt-Assertion`), and the Worker checks it against the right app's audience (`ACCESS_AUD` or `SIGN_IN_AUD`).
- **On `pops-api.chrisbarlow.nz`** everything goes to the Worker. A Radio joins a Channel with a WebSocket, offering the `overline.v1` subprotocol ([RFC 0001](rfcs/0001-overline-subprotocol.md)), by reference (`/ref/<reference>/ws`, [RFC 0004](rfcs/0004-channel-list-and-join-by-reference.md)) or still by name (`/channel/<name>/ws`). Its other requests (`/radio/pair`, `/radio/channels`, `/radio/push`, `/radio/sign-out`, `/transcribe`, `/transcripts`) are signed with its Radio key ([RFC 0003](rfcs/0003-radio-keys-and-pairing.md)). The beta page applies at `/beta/apply`, with CORS for the site.

```mermaid
flowchart TD
  Req["A request"] --> Host{"Which host?"}
  Host -->|"popsradio.chrisbarlow.nz"| Path{"Which path?"}
  Host -->|"pops-api.chrisbarlow.nz"| W

  Path -->|"/portal/api/*"| AP["Access: Pop's Radio Portal<br/>(PIN; Admins, service tokens)"]
  Path -->|"/radio/sign-in"| AS["Access: Pop's Radio sign-in<br/>(PIN; Family; Managed OAuth)"]
  Path -->|"/radio/* (other)"| W
  Path -->|"/portal/ pages"| APG["Access: Pop's Radio Portal"]
  Path -->|"everything else"| GH["GitHub Pages"]
  APG --> GH
  AP --> W
  AS --> W

  W["Worker popsradio-channel<br/>ROUTES in src/index.ts"] --> Who["identify(): a Person, a Steward,<br/>a Radio by its key, or nobody"]
  Who --> Which["accountOf(): which Account,<br/>from the Directory"]
  Which --> Reg["that Account's register"]
  Reg -->|"a WebSocket join"| Ch["the Channel's object"]
```

Every route asks one seam, `identify` in [`service/src/identity.ts`](../service/src/identity.ts), who is asking, then [`which-account.ts`](../service/src/which-account.ts) which Account that is, and uses only that Account's register ([ADR 0002](adr/0002-one-register-per-account.md)). The Steward routes (`/portal/api/beta/…`) name no Account.

## What is kept where

All storage is Durable Objects with SQLite (migrations `v1` Channel, `v2` Account, `v3` Directory, as the free plan requires). Each Account's register and each Channel's object is made in a region, by a Durable Object location hint: the Account's region, chosen when it starts ([`service/src/region.ts`](../service/src/region.ts)). An Owner or Admin can move a Channel to another region later.

- **One Directory,** for the whole service: the index that says which Accounts a Person is in, and with what role; which Account a paired Radio key is in, and its Person; keys still waiting to be added, with their Pairing codes; Invites; beta Applications with Stewards' notes; the Steward record; and the Access group sync's state (when the next sync is due, the emails last synced, and the last outcome). It never holds Channels, Transcripts or a Radio's details.
- **One Account object for each Account,** its register: its Channels (reference, name, order, archived, and which Channel object holds each), its Persons and their roles (the truth; the Directory only indexes them), its Radios and their push tokens, its region, its daily quota and usage, whether it is suspended or being deleted, and its record of changes.
- **One Channel object for each Channel:** the Members on it now, the Floor, the kept Transcripts, whether it is Private, and, in memory only, the last Turn's Frames.

The Stewards are the `STEWARDS` var, not stored. Secrets (the test token, the APNs key, Turnstile's secret, Mailjet's key pair, the Access API token, the scripts' service-token ids) are Worker secrets, never in the repo. Each Account's register also counts the emails it sent in the last 24 hours, for the outbox's limit of 20.

```mermaid
flowchart LR
  subgraph D["Directory (one)"]
    D1["Person → Accounts and roles"]
    D2["Radio key → Account, Person"]
    D3["waiting keys and Pairing codes"]
    D4["Invites"]
    D5["beta Applications, notes"]
    D6["Steward record"]
    D7["Access group sync state"]
  end
  subgraph A["Account (one per Account, in its region)"]
    A1["Channels: ref, name, order,<br/>archived, its Channel object"]
    A2["Persons and roles"]
    A3["Radios and push tokens"]
    A4["region, quota, usage"]
    A5["suspended or deleting"]
    A6["record of changes"]
  end
  subgraph C["Channel (one per Channel, in its region)"]
    C1["Members on the Channel<br/>(hibernating WebSockets)"]
    C2["the Floor"]
    C3["kept Transcripts"]
    C4["Private or Transcribe"]
    C5["last Turn's Frames<br/>(memory only)"]
  end
  D -->|"names the Account"| A
  A -->|"names the object"| C
```

## A Turn

A Radio sends `floor` when the talk button goes down, and starts capturing straight away, so the Pre-roll keeps the first word. The Channel's object grants the Floor if it is free, tells the other Members who is talking, and passes each Frame on, byte for byte. If the Channel has Radios that registered a push token and aren't on it now, it wakes them through APNs without holding up `granted`. After `end`, the Talker's Radio sends its own recording to `/transcribe`, unless the Channel is Private. The Worker asks Workers AI's Whisper for the words, and the Channel's object keeps the Transcript and sends it to every Member. The Channel's object never reads audio. [Overline](protocol.md) has the rules: Turn-Taking, Transcripts, Private and Waking a Radio.

```mermaid
sequenceDiagram
  participant T as Talker's Radio
  participant W as Worker
  participant C as Channel object
  participant L as Other Members
  participant P as APNs
  participant WAI as Workers AI

  T->>C: {"t":"floor"} (button down, Pre-roll starts)
  C->>T: {"t":"granted"}
  C->>L: {"t":"talking","who":1}
  C-->>P: wake Radios with a push token that aren't on (not waited for)
  loop every 20 ms while the button is held
    T->>C: a binary Frame (Pre-roll first, from seq 0)
    C->>L: the same bytes
  end
  T->>C: {"t":"end"} (button up)
  C->>T: {"t":"end","who":1,"reason":"end"}
  C->>L: {"t":"end","who":1,"reason":"end"}
  T->>W: POST /transcribe (the Turn as a WAV, not if Private)
  W->>WAI: Whisper
  WAI->>W: the words
  W->>C: keep and send the Transcript
  C->>T: {"t":"transcript",...}
  C->>L: {"t":"transcript",...}
```

A Turn also ends after 1.5 seconds with no Frames, after 60 seconds, or when the Talker's connection closes. While an Account is past its daily quota, `/transcribe` answers 429 and the Channel hears `paused` ([RFC 0007](rfcs/0007-transcripts-paused.md)); while it is suspended or being deleted, joins and Transcripts are refused ([RFC 0008](rfcs/0008-account-closed.md)).

## Signing in and Invites

A Person signs in to the Portal with a one-time PIN from Cloudflare Access, and the service then decides what they may do: Access only says who they are. An Owner or Admin brings someone in by email, and Mailjet sends them a "You've been added" email, or with an Invite, a one-use link that lasts 7 days, kept in the Directory and emailed the same way. An Account sends at most 20 emails in 24 hours; an email that doesn't go never stops the action, and the Portal shows the link to copy. On a browser Radio, a Person signs in at `/radio/sign-in` behind the second Access app, and the Radio then acts for them ([RFC 0006](rfcs/0006-signed-in-radio.md)); the iOS app does the same through Access's Managed OAuth.

Both Access apps' people policies (the Portal's Admins and the sign-in app's Family) include the Access group "Pop's Radio people", and the service owns that group ([#490](https://github.com/cgbarlow/popsradio/issues/490)). The Directory keeps the sync's state, and works out the group's emails: every Person in any Account, every pending Invite's email, and the Stewards. After a change to that list, the Directory's alarm calls Cloudflare's API (Access groups) with `CF_ACCESS_API_TOKEN`, debounced and retried with backoff, and rebuilds the group's whole include list. So bringing someone in from the Portal is enough for them to get past Access, and nobody edits the group by hand. Without the token and ids, as under `wrangler dev`, the sync is off. An Owner or Admin sees in the Portal whether each of their people can sign in yet, from `GET /portal/api/sign-in` (#491), and an Owner can make a failed sync try again at once. The service's README, "Getting past Access", has the detail.

```mermaid
sequenceDiagram
  participant O as Owner or Admin
  participant N as New Person
  participant A as Cloudflare Access
  participant W as Worker
  participant D as Directory
  participant R as Account register
  participant G as Access group (Cloudflare API)
  participant M as Mailjet

  O->>A: open /portal/ (one-time PIN)
  A->>W: /portal/api/invites with the Access token
  W->>R: check the role (Owner or Admin)
  W->>D: make the Invite (only its SHA-256 is kept)
  W->>M: email the link (#496)
  W-->>O: the link /portal/?invite=..., and whether it was emailed
  D->>G: sync from the alarm: add the email
  M->>N: the Invite email (or the Owner passes the link on)
  N->>A: open the link (one-time PIN)
  A->>W: /portal/api/invites/accept with the Access token
  W->>D: use the Invite, once only
  W->>R: add the Person with their role and Channels
  W->>D: index the Person
  W-->>N: the Account is now theirs to see
```

A beta Application comes in from `beta.html` (checked by Turnstile) and waits in the Directory. A Steward approves it in the Portal's Beta area and makes an Invite to start a new Account, which its applicant accepts as that Account's first Owner.

## The clients

Every Radio speaks Overline to the same Channel service, and follows [client behaviour](client-behaviour.md) for what it shows and plays. They share the wire and the behaviour, not code, except that every C build shares [`core/`](../core).

- **[`android/`](../android):** one Kotlin app with two flavours. `r1` is the flashed Rabbit R1, with its side button, wheel and home screen; `phone` is an ordinary Android phone, released as a signed APK. Shared code is in `src/main`.
- **[`ios/`](../ios):** `PopsRadioKit`, a Swift package with the Radio's logic (the wire, the Floor, playout, signing) that builds and tests on Linux, and `App/`, the SwiftUI app around it. It vendors libopus.
- **[`talk.html`](../talk.html) and [`talk/`](../talk):** the browser Radio, plain JavaScript modules served by GitHub Pages.
- **[`firmware/`](../firmware):** ESP-IDF firmware for ESP32-S3 boards. A board layer (`main/board/`) picks one board at build time: `puck`, the round-screen puck, or `radio`, the radio built from modules (screen only so far).
- **[`core/`](../core):** plain C that the firmware compiles in: Frames, push-to-talk, Pre-roll, playout, sounds, the screen states, signing, pairing, JSON and the closed state. Tested on the host with `make -C core test`.
- **The site's other pages:** [`portal/`](../portal) (the Portal, behind Access), [`beta.html`](../beta.html) with [`beta/`](../beta), and [`android.html`](../android.html), which links to the newest phone APK.

```mermaid
flowchart TB
  Spec["Overline (docs/protocol.md)<br/>and client behaviour"]

  subgraph Android["android/ (Kotlin)"]
    Main["src/main: shared"]
    R1f["r1 flavour"]
    Phf["phone flavour"]
    Main --- R1f
    Main --- Phf
  end
  subgraph iOS["ios/ (Swift)"]
    Kit["PopsRadioKit"]
    App["App (SwiftUI)"]
    Kit --- App
  end
  subgraph Web["talk.html + talk/ (JavaScript)"]
    TalkJS["browser Radio"]
  end
  subgraph FW["firmware/ (C, ESP-IDF)"]
    Board["board layer"]
    PuckB["puck"]
    RadioB["radio"]
    Board --- PuckB
    Board --- RadioB
  end
  Core["core/ (plain C)"]

  Core -->|"compiled in"| FW
  Spec -.->|"each implements"| Android
  Spec -.-> iOS
  Spec -.-> Web
  Spec -.-> FW
```

## Checks and releases

[`.github/workflows/`](../.github/workflows) runs on every pull request and every push to `main`:

- **CI** ([`ci.yml`](../.github/workflows/ci.yml)): the core's C tests under the sanitizers; the firmware for both boards; the Channel service's typecheck, unit tests and smoke checks against `wrangler dev`, with the talk, Portal, beta and Android page tests; both Android flavours; and the phone app on an emulator against `wrangler dev`.
- **iOS** ([`ios.yml`](../.github/workflows/ios.yml)): PopsRadioKit on Linux, and the app on the iOS simulator.
- **Draft** ([`draft.yml`](../.github/workflows/draft.yml)): builds Overline as an Internet-Draft.
- **Android phone release** ([`android-phone-release.yml`](../.github/workflows/android-phone-release.yml)): run by hand, it makes a GitHub Release with the signed APK.

The site publishes itself from `main`. The Worker is deployed by hand, with `npm run deploy` in `service/`.

## Temporary, and planned

`TEMPORARY(hack day):` in the code marks the shortcuts the protocol's [Hack Day Shortcuts](protocol.md#hack-day-shortcuts) lists: TLS only, so the service can hear the audio and makes the Transcripts from it; a shared test token beside each Radio's own key; joining by Channel name; and raw 16 kHz audio unless a Radio is switched to Opus. `TEMPORARY(#329)` marks the beta's test Turnstile key. The outbox sends through Mailjet once the `MAILJET_API_KEY` and `MAILJET_SECRET_KEY` secrets and the `EMAIL_FROM` var are set, and sends nothing without them, as under `wrangler dev`.

Planned, not built:

- **Notifications through the push path:** RFC 0009, a draft.
- **Its own domain** before the beta ([#437](https://github.com/cgbarlow/popsradio/issues/437)), in place of the two `chrisbarlow.nz` hosts.
