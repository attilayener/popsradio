# Channel service

The Pop's Radio channel service: a Cloudflare Worker with one Durable Object per channel. It handles join, floor control and fan-out of audio frames, as set out in the [protocol spec](../docs/protocol.md) and the [service design](../docs/Walkie-Talkie%20Service%20Design.md). It was built and deployed on 29 November 2026, as Stage 1b, task 6 of the [Hack Day plan](../docs/Hack%20Day%20Action%20Plan.md).

**Live at `wss://pops-api.chrisbarlow.nz/channel/<channel>/ws?token=<token>&name=<name>`**

The shared test token isn't in the repo. Ask Chris for it.

| File | What it does |
|---|---|
| `src/index.ts` | The Worker. It checks the path, token, channel, name and Overline subprotocol (401, 400 or 426 before the upgrade), logs `no subprotocol` for a Radio that offers none, then hands the WebSocket to the channel's Durable Object |
| `src/channel.ts` | One Durable Object per channel. It handles `joined` and `member`, gives out sender ids from 1 and reuses them, and enforces the ten-member limit (409). It runs the floor (`granted`, `denied`, `talking`), and ends turns on `end`, 1.5 s of silence, the 60 s limit, or the talker leaving. It sends each Turn's `transcript`, which `/transcribe` hands it, to every Member, keeps it, and sends the last 20 as `transcripts` to a Member coming on (see [Kept Transcripts](#kept-transcripts-119)). It keeps the Channel's Transcribe / Private mode, reports it in `joined`, and tells every Member when one of them flips it (see [Private](#private-123)). It keeps the current Turn's Frames in memory for a Radio that joins with `replay=1` (see [Hearing a Turn from its start](#hearing-a-turn-from-its-start-314-rfc-0005)). It forwards audio byte for byte and never echoes it back. It uses hibernating WebSockets, with an automatic `ping`→`pong` reply that doesn't wake the channel. A Member it hasn't heard from for 75 s (`STALE_MS` in `wrangler.jsonc`: no ping, message or Frame) is closed and let go, so a Radio that vanishes without closing doesn't stay listed |
| `src/transcribe.ts` | `POST /transcribe`: a Turn's WAV in, its words out, from Workers AI Whisper. With `channel`, `who` and `spurt` it also has the Channel send them to every Member as `transcript`, unless the Channel is Private (409). See [Transcripts](#transcripts-post-transcribe-52-104). Also `GET /transcripts`: the Channel's kept Transcripts, 20 at a time |
| `src/words.ts` | A Turn's words from Whisper, or none for a Turn with no real speech in it (#164). See [No speech, no Transcript](#no-speech-no-transcript-164) |
| `src/turn-level.ts` | Reads a Turn's WAV and measures its length, peak and RMS level, and roughly how much of it is speech (#169). `words.ts` uses it, and `test/turn-level.mjs` hands it to the laptop tools |
| `src/params.ts` | The rules for a Channel's name and a Member's name, `/transcribe`'s `channel`, `who` and `spurt`, `/transcripts`' `channel` and `before`, and `ref` in place of `channel` (RFC 0004) |
| `src/account.ts` | The Account's register of Channels: each one's reference, Channel name, order and archived flag, and the Durable Object that holds it. See [The Account's Channels](#the-accounts-channels-203) |
| `src/channel-list.ts` | A paired Radio's Channel list, `GET /radio/channels`, from its own Account, and telling a Radio its list changed with `{"t":"channels"}`, within the Account. See [A paired Radio's Channel list](#a-paired-radios-channel-list-and-joining-by-reference-207) |
| `src/push.ts` | `POST /radio/push`, a paired Radio's Push token (#312, RFC 0005), and `wake()`, which pushes to each registered Radio off the Channel when a Turn is granted. See [Waking a Radio](#waking-a-radio-312-rfc-0005) |
| `src/apns.ts` | The APNs sender: one Push to Talk push, with an ES256 JWT from the `.p8` key, behind the `ApnsSender` seam |
| `src/closed.ts` | A closed Account's answers (#447, RFC 0008): the 423 `Account closed`, its `Retry-After: 60`, and the `closed` close reason. See [Deleting an Account](#deleting-an-account-345) |
| `src/by-reference.ts` | Joining by reference, `/ref/<ref>/ws` (RFC 0004), looked up in the Radio's own Account, with `replay=1` to hear the kept Turn from its start (#314) |
| `src/admin.ts` | The admin API for an Account: its Channels (list, create, rename, reorder, archive and delete), its record of changes, its Persons' roles, adding Persons and Invites (#338), its Radios, each route with its role rule, and the Accounts a Person is in. Deployed only behind Cloudflare Access, under `/portal/api` |
| `src/outbox.ts` | The outbox (#338, #496): send an email, through Mailjet, or nothing when it isn't set up. See [Email](#email-496) |
| `src/beta.ts` | The beta (#331): applying from the site's beta page, and the Steward routes of the Portal's Beta area. See [The beta](#the-beta-331-spec-327) |
| `src/turnstile.ts` | The check that a beta Application came from a person: Cloudflare Turnstile's siteverify. TEMPORARY(#329): Cloudflare's test keys |
| `src/clock.ts` | The time, for what lasts a while (an Invite's 7 days), with a stand-in for tests |
| `src/radios.ts` | A store of Radios (#206): each one's public key, its Pairing code while it waits, and its name and Channels once an Admin adds it. Also the nonces and the limits. Keys waiting for an Admin are in the directory's; paired Radios in their Account's. See [Pairing a Radio](#pairing-a-radio-206) |
| `src/radio.ts` | `POST /radio/pair`, the Radio-facing route ([RFC 0003](../docs/rfcs/0003-radio-keys-and-pairing.md)), and `pairing(env)`, the check of a signed request that the identity seam asks: the directory says which Account has the key, and that Account's register knows the Radio |
| `src/signed.ts` | The checks on a Radio's signed request that need no state: the four parameters, the Ed25519 signature over the signed text, and the clock. Only the pairing calls it |
| `src/identity.ts` | The identity seam (#330): turns any request into a Person, a Steward, a Radio or nobody. Every route asks it; nothing else reads a token or signature. See [Who is asking](#who-is-asking-330) |
| `src/access.ts` | The check on Cloudflare Access's token, which the identity seam uses (#204) |
| `src/subprotocol.ts` | Picks the connection's Overline version from the Radio's `Sec-WebSocket-Protocol` offer, as [RFC 0001](../docs/rfcs/0001-overline-subprotocol.md) agrees: the highest `overline.v<N>` it speaks (only `overline.v1`), version 1 with nothing sent back if nothing was offered, or a refusal (400 `No supported Overline version`) if none it speaks was offered. The Durable Object puts the choice on its 101 itself, since the runtime doesn't, and `joined`'s `v` follows it. `test/subprotocol.test.mjs` tests it |
| `src/frame.ts` | The 8-byte audio header: read it, or drop the frame |
| `worker-configuration.d.ts` | Generated by `wrangler types` (run by `npm run typecheck`), so it is not committed |
| `test/smoke.mjs` | The smoke checks: 267 checks of protocol v0.1, the Account's Channels, a paired Radio's Channel list and joining by reference, the `overline.v1` subprotocol, Transcripts, kept Transcripts and Private included, including the spec's test vectors. One waits for a silent Member to be dropped, so a run takes about 75 s |
| `test/radio.mjs` | The shared test Radio, used by the smoke checks and the laptop tools. It joins a Channel, keeps the control messages and Frames it hears, and builds and reads Frames. How to use it is at the top of the file |
| `test/pair-radio.mjs` | The scripted Radio for pairing: its own Ed25519 key, signed requests, and `POST /radio/pair`. Run on its own, it shows a Pairing code and polls until an Admin adds it in the Portal (`node test/pair-radio.mjs`) |
| `test/pairing.mjs` | The pairing smoke checks: 39 checks of a scripted Radio paired end to end, its Push token included (#312), run by `npm test` after `smoke.mjs` |
| `test/fake-sql.mjs` | A Durable Object's SQL over Node's own SQLite, for `radios.test.mjs` |
| `test/tone-talker.mjs` | The laptop tone talker: takes the Floor and sends a real-time tone as Frames, to test any Radio's playback. See [Laptop test tools](#laptop-test-tools) |
| `test/tone-talker-check.mjs` | Checks the tone talker from a second Member (`npm run check:tone`) |
| `test/recorder.mjs` | The laptop recorder: a listening Member that saves each Turn as a WAV file, to test any Radio's capture. See [Laptop test tools](#laptop-test-tools) |
| `test/recorder-check.mjs` | Checks the recorder with a clean Turn and a Turn with Frames missing (`npm run check:recorder`) |
| `test/radio-check.mjs` | The laptop Radio check: a listening Member that checks one Radio's Turns against Overline, the Radio half of the conformance checks (#215). See [Laptop test tools](#laptop-test-tools) |
| `test/fixtures/turns/` | Noise and short-speech Turns as WAVs, each with Whisper's full answer saved beside it (#169, for #164). Where each one came from is in its [README](test/fixtures/turns/README.md) |
| `test/whisper-probe.mjs` | Sends each Turn WAV to Workers AI Whisper from this laptop, in four ways (as the service does now, with `vad_filter`, and each of those in English). It saves the answers and prints a table of length, level and words. It uses `test/workers-ai.mjs`, which needs a `wrangler login` or `CLOUDFLARE_API_TOKEN` |
| `test/turn-level.mjs` | `src/turn-level.ts` for the laptop tools and tests |
| `test/no-speech.test.mjs` | POSTs every Turn in `test/fixtures/turns/` to `/transcribe`, with the model's saved answers standing in for Workers AI: noise gives no Transcript, speech does (#164) |
| `test/turn-fixtures.mjs` | Makes the synthetic noise Turns, and with `--tts` the spoken ones (needs ffmpeg) |
| `test/*.test.mjs` | Unit tests for the test Radio and the laptop tools, and `private.test.mjs` and `transcripts.test.mjs`, which run the Channel's Durable Object against a fake of its state (`fake-channel.mjs`) to check the mode and the kept Transcripts survive a fresh instance; and `access.test.mjs` and `admin.test.mjs`, for the Access check and which Admin a change through the Portal is recorded as; `which-account.test.mjs`, `roles.test.mjs` and `pairing-accounts.test.mjs`, for Accounts, roles and pairing a Radio in an Account; `replay.test.mjs`, for hearing a Turn from its start (#314); and `channel-list`, `list-changed`, `channels-message`, `join-by-reference` and `transcripts-by-reference`, for #207, which pair Radios for real and run real Channel objects (`paired-world.mjs`) (`npm run test:unit`) |


## Setup (task 5, done 29 November 2026)

You need Node 22.18 or later (the tests load `src/*.ts` with Node's own type stripping). Wrangler is installed here, pinned in `package.json`, rather than globally, so everyone gets the same version.

```
cd service
npm install          # wrangler 4.169.0
npx wrangler login   # opens the browser: sign in to Cloudflare and click Allow
npx wrangler whoami  # shows the account
```

- **npm 11 holds back install scripts.** It lists `esbuild` and `workerd` under "install-scripts". You don't need to approve them: both ship ready-built Linux programs, and `npx esbuild --version` and `npx workerd --version` work without them.
- **The login token is saved in `~/.config/.wrangler/`,** not in the repo. `wrangler login` asks for Wrangler's default permissions, which include billing. If that's too broad, use a scoped API token instead (`CLOUDFLARE_API_TOKEN`).
- **The free Workers plan is enough** for the service, including Durable Objects. They must be the SQLite-backed kind (`new_sqlite_classes`).

## Run it locally

```
echo "TEST_TOKEN=<any long random string>" > .dev.vars   # gitignored
echo "ADMIN_PLACEHOLDER=on" >> .dev.vars                  # the admin API, which the smoke checks need
npm run dev          # wrangler dev on http://localhost:8787
echo "ACCESS_CERTS_URL=http://127.0.0.1:8798/certs" >> .dev.vars  # the sign-in checks' own Access key (#321)
npm test             # the smoke checks, the 39 pairing checks, then the 21 sign-in checks, against localhost (about 100 s)
# the `no subprotocol` log check reads wrangler dev's output from wrangler-dev.log, or $WRANGLER_LOG; it is skipped without one
# or quicker: shorten the silent-Member timeout on both sides
npx wrangler dev --var STALE_MS:3000
STALE_MS=3000 npm test
# the Transcript checks need words without Workers AI, as CI does it:
npx wrangler dev --local --var "FAKE_TRANSCRIPT:Dinner's at six" --var ADMIN_PLACEHOLDER:on
npm run test:unit    # the unit tests, no service needed
npm run typecheck
```

## Laptop test tools

Small tools for testing a Radio's playback and capture without a second Radio. They use the shared test Radio in `test/radio.mjs`. Each one reads `BASE` (default `wrangler dev` on `http://127.0.0.1:8787`) and `TOKEN` (default `TEST_TOKEN` in `.dev.vars`) from the environment. For the live Channel service:

```
export BASE=https://pops-api.chrisbarlow.nz TOKEN=<the shared test token>
```

**Tone talker** tests a Radio's playback. It joins a Channel and takes the Floor. Then it sends a 440 Hz sine at about a third of full scale, one codec 0 Frame every 20 ms in real time, and ends with `end`. Put the Radio under test on the same Channel, run the talker, and listen for a steady tone with no stutter.

```
node test/tone-talker.mjs [--channel test] [--name Tone] [--seconds 3] [--freq 440]
npm run tone -- --channel family --seconds 5      # the same, through npm
npm run check:tone                                # check it from a second Member
```

It exits 0 once the Turn ends, 1 if the Floor is denied or the Turn is cut short, and 2 if it can't join. Each Frame is sent at its due time counted from the start, so one late Frame doesn't push back the rest.

**Recorder** tests a Radio's capture. It joins a Channel as a listening Member and writes each Turn it hears to a WAV file (16 kHz, mono, 16-bit), named after the Talker and the `spurt`, such as `recordings/R1-B-spurt3.wav`. Gaps in `seq` become silence, so a Turn keeps its true length. For each Turn it logs the Frame count, any gaps, the length and the level:

```
node test/recorder.mjs [--channel test] [--name Recorder] [--out ./recordings] [--turns N]
npm run record -- --channel family --turns 1      # the same, through npm
npm run check:recorder                            # check it with a clean Turn and a gappy one
```

```
R1 B, spurt 3: 148 Frames, 1 gap(s), 2 Frame(s) missing, 3.00 s, peak -6.2 dBFS, RMS -24.0 dBFS, ended (end) -> recordings/R1-B-spurt3.wav
  gap: seq 40 to 41, 40 ms of silence
```

Without `--turns` it records until Ctrl+C. A Turn ends on `end`, or when a Frame with a new sender or `spurt` arrives. If a file name is already taken (a Radio that reconnected starts again at `spurt` 0), it adds `-2`, `-3` and so on. A peak near 0 dBFS means the capture is clipping, and an RMS near `-inf` means it's silent.

**Radio check** tests that a Radio follows Overline. `test/smoke.mjs` checks the Channel service; this checks a Radio, such as the R1, talk.html or the ESP32. It joins a Channel as a listening Member and watches the Radio named by `--name`. Start it, then hold that Radio's talk button `--turns` times:

```
node test/radio-check.mjs --name <the Radio's name> [--channel test] [--turns 3] [--stay 90] [--as "Radio check"]
npm run check:radio -- --name Puck --channel family    # the same, through npm
```

For each Turn it prints one `ok` or `FAIL` line per check: every Frame has version 1, codec 0 or 1, the Radio's own sender id and the right size; `spurt` stays the same through the Turn and moves on from the last one; `seq` starts at 0 and never repeats or goes backwards; and the Turn ends with `end`, reason `end`. `note` lines report what the spec allows but is worth knowing: skipped spurts (a press that was denied), missing Frames, and codec 1 Frames of different sizes (constant bitrate is a SHOULD). After the Turns it waits until the Radio has been on the Channel for `--stay` seconds. The service drops a Member that sends nothing for 75 s, so staying on shows that the Radio pings. `--stay 0` skips that, for a talker that leaves after each Turn, such as the tone talker.

```
Turn 2 of 3: spurt 1, 75 Frames (1.50 s), codec 1
  ok   spurt moved on from the last Turn (0 to 1)
  ok   seq starts at 0 (got 0)
  ok   the Turn ends with end, reason end (got end)
  ...
  ok   the Radio stays on the Channel for 90 s, so it pings
30 passed, 0 failed
```

It exits 0 if every check passed, 1 if any failed or it was stopped early, and 2 if it can't join. It can't see everything. The service drops a Frame with the wrong version, the wrong sender or over 1,500 bytes before any Member hears it, so a Radio that sends those shows up as missing Frames or a Turn that ends on `silence`. The Radio's subprotocol offer and its pings go to the service only: with `wrangler dev`, the service's log shows `no subprotocol <name>` for a Radio that offers none.

## Deploy

```
npm run deploy                              # to pops-api.chrisbarlow.nz
npx wrangler secret put TEST_TOKEN          # once, or to change the token
npx wrangler secret put MAILJET_API_KEY     # Mailjet's key pair, for the outbox's emails (#496)
npx wrangler secret put MAILJET_SECRET_KEY
```

The smoke checks can't run against the deployed service. They make their own Channels through `/admin/channels` first, and that is off there.

Deploying puts the Worker on `popsradio.chrisbarlow.nz/radio/*` as well as `/portal/api/*` (#321). The site's DNS record is already proxied for the Portal, and the "Pop's Radio sign-in" Access app (#319) already stands on `/radio/sign-in`, so nothing else changes on the Cloudflare side. Afterwards, `https://popsradio.chrisbarlow.nz/radio/sign-in` with no sign-in is Access's 401 (or its login page in a browser), and after a PIN a browser is sent on to `/talk.html`.

What we learned on the first deploy:

- **The account needs a `workers.dev` subdomain** before Cloudflare runs any Worker, even one served only at a custom domain (error 10063). Ours is `popsradio.workers.dev`, registered through the API. The service doesn't answer there, because `workers_dev` is `false`.
- **The custom domain** `pops-api.chrisbarlow.nz` is set in `wrangler.jsonc`. Cloudflare made the DNS record and certificate on deploy. It must be one level under `chrisbarlow.nz`, so the free certificate covers it.
- **Don't look the name up before it exists.** We checked `pops-api.chrisbarlow.nz` before deploying. The home router then cached "no such name" for up to 30 minutes, because the zone's negative-cache time is 1800 s. Public resolvers had the new record straight away. To get round it, ask Cloudflare's resolver over HTTPS for the address (`dig` isn't installed on Omarchy) and add a temporary hosts line. Remove the line once the cache clears:
  ```
  curl -s -H 'accept: application/dns-json' 'https://cloudflare-dns.com/dns-query?name=pops-api.chrisbarlow.nz&type=A' | grep -oE '"data":"[0-9.]+"'
  echo "<one of those addresses> pops-api.chrisbarlow.nz" | sudo tee -a /etc/hosts
  sudo sed -i '/pops-api.chrisbarlow.nz/d' /etc/hosts   # afterwards
  ```
  Check the line has an address before adding it. A command that comes back empty leaves a broken line behind.

## Accounts and the directory (#334)

Each Account has its own register, as spec #327 and ADR 0002 set out: one `Account` Durable Object, keyed by the Account's id, holding its Channels, its record of changes, its region and its Persons with their roles. A small service-wide **directory**, one `Directory` object (`src/directory.ts`), sits outside every Account: it says which Accounts a Person (by email, or `service:<client id>` for an Access service token) is in and with what role, and which Account a Radio key is in. It never holds Channels, Transcripts or a Radio's details. It also keeps the Invites (#338, see Bringing people in). Stewards and Applications join it with their tickets; the Stewards stay the `STEWARDS` var for now.

Every route asks the identity seam who is asking, then `accountOf` in `src/which-account.ts` which Account that is, and uses only that Account's register:

- a **Person** or **Steward**: the Account the request names in its `Pops-Account` header, if the directory has them in it; with none named, the one Account they're in. In none, or not in the one named: **404 `No such Account`**, and nothing is read or written. In several with none named: **400** (see Roles below)
- a **Radio** by its key: the Account the directory has its key in; in none, 404. No key is in it until pairing (#206) writes it there
- `TEMPORARY(hack day):` the **test token**: the first Account. So `/admin/*`, joining by name, `/transcribe` and `/transcripts` with the token work as before

**Today's Account is the first Account.** Its id is the id of the object today's one Account has always had (`idFromName("account")`), so nothing is copied or moved: its Channels, their objects with their Transcripts, and its record of changes stay where they are. The first time the directory is asked anything after a deploy, it has that register move in, once only: `family`, `test` and `puck-test` if they aren't there yet (only the first Account gets them: they name today's objects), region `oc`, and its Owners from the `FIRST_ACCOUNT_OWNERS` var (Chris and Richard), with one `moved in` entry by `system` in its record of changes. A restart writes nothing more. An Owner added to `FIRST_ACCOUNT_OWNERS` later is added once, with one `added` entry; one removed from it later stays in the Account.

**Scripts' Access service tokens** need to be in the Account too. Their client IDs stay out of the repo, so they go in an optional secret, `FIRST_ACCOUNT_SCRIPTS`, as `service:<client id>`s separated by spaces: `npx wrangler secret put FIRST_ACCOUNT_SCRIPTS`. Without it, a script's request is 404 `No such Account`. Set it any time: the next start adds each one once.

`test/which-account.test.mjs` runs the real Worker, directory and registers (on Node's SQLite) with Access tokens signed in the test: today's Account, built as the deployed service stores it, is reachable the same way before and after the move, and two Accounts' Persons and Radio keys reach only their own.

### Roles (#337)

Each Person has a role in each Account they're in, kept in the Account's own register (the truth; the directory indexes it): **Owner**, **Admin**, or none (a plain Person). Every Portal route checks it, deny by default: a route with no role rule is refused to everyone, **403**, as is a role its rule doesn't name, and nothing is written.

| Route (under `/portal/api`) | Owner | Admin | Plain Person |
|---|---|---|---|
| `GET /accounts` | yes | yes | yes |
| Every `/channels` route, `GET /changes`, `GET /people` | yes | yes | 403 |
| `POST /people`, `GET`/`POST /invites`, `DELETE /invites/<id>` (#338): an Admin gives no role only | yes | yes | 403 |
| `PATCH /people/<who>` `{"role": "owner"\|"admin"\|"none"}` | yes | 403 | 403 |
| `DELETE /people/<who>`: leaving (yourself) | yes | yes | yes |
| `DELETE /people/<who>`: removing someone else (#339): an Admin, a plain Person only | yes | yes | 403 |
| `GET /me`, `DELETE /me/radios/<ref>` (#339): your own view and your own Radios | yes | yes | yes |
| `PUT`/`DELETE /radios/<ref>/person`, `PUT /people/<who>/channels` (#340) | yes | yes | 403 |
| `GET /sign-in` (#491): whether its people can sign in yet | yes | yes | 403 |
| `POST /sign-in/retry` (#491): after a failed sync, try now | yes | 403 | 403 |
| `POST`/`DELETE /account/deletion` (#345): deleting the Account, and cancelling that | yes | 403 | 403 |

- **`GET /portal/api/accounts`** answers `{"who", "list": [{"account", "name", "role"}, …]}`: every Account the Person is in, oldest first, with their role in each. `name` is null until naming an Account arrives with its Invite. It acts in no Account, so a Person in none gets an empty list.
- **Every other route acts in one Account**: the one named in the **`Pops-Account`** header (its `account` id from the list), or, with none named, the one Account the Person is in. In several and naming none: **400**. Naming one they aren't in, or one that doesn't exist: **404 `No such Account`**, the same as an Account that isn't there.
- **`PATCH /people/<who>`**: `<who>` is the Person's email (or `service:<client id>`), URL-encoded. 200 `{"who", "role"}`; 404 if they aren't in the Account; 400 for a bad role. The same role again changes nothing and writes nothing.
- **An Account always has an Owner.** Making the last Owner an Admin or plain, or the last Owner leaving, is **409**, and writes nothing.
- A role change writes one `role changed` entry (`name` is the Person, `from` their role before, `role` after); leaving writes one `left` entry, by the Person. The register changes first and the directory's index after, so a retry after a failed index puts it right.

`test/roles.test.mjs` runs every route as each role, makes and removes Admins and Owners, refuses the last Owner, and lists and names a Person's two Accounts.

### Bringing people in (#338)

An Owner or Admin brings a Person into the Account, either directly by email or with an **Invite**. An Owner can give any role. An Admin can bring in only Persons with no role: asking for another role is **403**, and nothing is written or sent. A Person with no role has **their Channels**, given as a list of the Account's live Channels' refs (not archived ones). An Owner or Admin has every Channel, so giving them Channels is 400.

| Request (under `/portal/api`) | Does |
|---|---|
| `POST /people` `{"who", "role", "channels"}` | Adds the Person: 201 `{"who", "role", "channels", "emailed"}`, and one `added` entry. They're sent a "You've been added" email through the outbox; `emailed` says whether it went, and one that didn't changes nothing else. Next time they sign in, the Account is in their `/accounts`. A pending Invite of theirs to the Account is revoked, with its `invite revoked` entry. 409 if they're in the Account already; 400 for a bad email or role, or a Channel ref that isn't the Account's |
| `GET /people` | `{"list": [{"who", "role", "channels"}, …]}` |
| `POST /invites` `{"email", "role", "channels"}` | Makes an Invite and emails it through the outbox: 201 Invite, with its `link` and `emailed` (true if the outbox sent it). One `invite made` entry, and one `invite sent` entry if it was emailed. 409 if they're in the Account, or already have a pending Invite to it |
| `GET /invites` | `{"list": [Invite, …]}`: the pending ones, oldest first |
| `DELETE /invites/<id>` | Revokes a pending Invite: 204, and one `invite revoked` entry. An Admin can revoke only an Invite for a Person with no role (403 otherwise). 404 for no such Invite in the Account; 409 if it has been used, revoked or has expired |
| `POST /invites/accept` `{"token"}` | Any Person signed in, naming no Account. 200 `{"account", "role", "channels"}`: the Account is now among theirs, with one `invite used` entry by them. 403 if the Invite is for another email; 404 for no such Invite; 410 if it has expired, been used or been revoked, saying which; 409 if they're in the Account already. An Invite to start a new Account (#333) takes `{"token", "name", "region"}` and answers 201 `{"account", "name", "region", "role": "owner", "channels": []}`: see Starting an Account. A refused accept changes nothing. The Invite's owner is checked before its state, so someone else holding the link learns only that it isn't theirs |

- **An Invite** is `{"id", "email", "role", "channels", "by", "made", "expires"}`. It works once, within 7 days, and only for the Person signed in with its email. Its link is `/portal/?invite=<token>`, where the token is 32 random bytes. The link appears only in the answer that makes the Invite and in its email: the directory keeps just the token's SHA-256, so the list never shows a link. A Channel archived or deleted before the Invite is used is left out.
- **The Invite store is in the directory** (`invites`), not in the Account's register. A link is opened with no Account in hand, and an Invite to start a new Account (#333) has no Account yet: its `account` is null, and it names the Application it came from (see The beta). A Steward's actions on one go in the Steward record. Each Invite's entries in the record of changes are its Account's.
- **The outbox** (`src/outbox.ts`, #496) is one interface: send an email, which reports whether it went. Every email the service sends goes through it. See [Email](#email-496).
- **Both stores stay in step,** as for roles. Adding a Person writes the register first (the truth, with its entry), then the directory's index. Accepting an Invite first uses it up in the directory (once only, so two accepts at once can't both get in), then adds the Person in the register, then indexes them. If the register refuses after that, the Invite is handed back unused.
- Tests give the Worker a stand-in clock, `CLOCK`, so an Invite can expire in a test while Access tokens keep the real time (`src/clock.ts`).

`test/people.test.mjs` covers adding by email, Invites (made, emailed, refused, accepted, expired, used and revoked), and accepting into a second Account, through the Worker with signed Access tokens and the recording outbox.

### Email (#496)

The service sends three emails, all through the one outbox (`src/outbox.ts`), each as plain text plus simple HTML made from the same paragraphs, in the site's words, with no images, no styles from elsewhere and no tracking:

| Email | Subject | Sent by |
|---|---|---|
| An Invite to an Account (#338) | You're invited to Pop's Radio | `POST /invites`: who sent it, the role, the link, and that it works once within 7 days |
| "You've been added" | You've been added to Pop's Radio | `POST /people`: who added them, to which Account (by its name, or "their Account" for the first, which has none), the role, the Portal's address, and that they sign in with a one-time PIN sent to that email |
| An Invite to start a new Account (#333) | You're invited to the Pop's Radio beta | A Steward's `…/invite` and `…/invite/resend` |

There is no beta confirmation or withdraw-link email yet.

- **Mailjet.** The outbox posts each email, one message a request, to [Mailjet's Send API v3.1](https://dev.mailjet.com/email/guides/send-api-v31/) (`POST https://api.mailjet.com/v3.1/send`, HTTP Basic with the `MAILJET_API_KEY` and `MAILJET_SECRET_KEY` secrets), from the `EMAIL_FROM` var in `wrangler.jsonc`, `popsradio@chrisbarlow.nz`, named "Pop's Radio". It turns Mailjet's open and click tracking off on each message (`TrackOpens` and `TrackClicks` `disabled`). The address must be a validated sender in Mailjet (Account settings → Sender domains & addresses), with Mailjet's SPF and DKIM records on chrisbarlow.nz. Moving domain (#437) changes only that var and Mailjet's sender. Set the keys with `npx wrangler secret put MAILJET_API_KEY` and `npx wrangler secret put MAILJET_SECRET_KEY`; never commit or print them.
- **Off when not set up.** Without both keys and the var, as under `wrangler dev` and in CI, the outbox sends nothing and says so: `emailed` is false, and the Portal shows the link to copy. To send real email from `wrangler dev`, put both keys in `.dev.vars` (the smoke checks then fail, as they expect `emailed` false).
- **Not sent is never a failure of the action.** Only a 2xx answer whose message has `Status` `"success"` is an email that went. Any other status (a 429 included), a 2xx whose message has `"error"`, or no answer at all, is one that didn't: `emailed` is false, an Invite has no `invite sent` entry, and the Invite or the Person is made just the same. The log says the status, Mailjet's error codes and the recipient's domain only, never their whole address, the email's words (an Invite's link is a secret) or a key.
- **Mailjet's free plan** sends **200 emails a day** and **6,000 a month** for the whole service. So **an Account sends at most 20 emails in any 24 hours** (`EMAILS_A_DAY` in `src/outbox.ts`), a tenth of the day's: the Portal can't be used to flood anyone, or to spend all of the service's. Its register counts the ones that went (`emails`, `mayEmail`, `emailSent`): a failed send costs nothing. Past that, Invites and adds still work, with `emailed` false and the link to copy. A Steward's beta Invites aren't counted against any Account, and nothing caps the service as a whole: eleven Accounts at their limit would pass Mailjet's 200, and Mailjet would then refuse the rest of the day's (not sent, as above).
- **Tests** give the Worker a stand-in for Mailjet's API as `MAILJET`, a fetch that records each request (`test/accounts-world.mjs`: `outbox.requests`, and `outbox.sent` as `{from, to, subject, text, html}`), with stand-in keys and sender. `test/emails.test.mjs` covers each email's words in text and HTML, the request Mailjet gets, failing sends, and the limit.

### Removing a Person, and My Channels (#339)

A paired Radio can be **linked to a Person**: its `person` (the Person's email, lower case, or null) is kept with the Radio in the Account's own register, and shown on each Radio in `GET /radios` and `GET /me`. An Admin links one from the Portal (#340); a Radio signed in for a Person (#320) is the same link. The directory indexes it beside the Radio's key (see A Radio signed in for a Person).

| Request (under `/portal/api`) | Does |
|---|---|
| `DELETE /people/<who>` | Yourself: you leave the Account. Someone else: an Owner removes anyone; an Admin a Person with no role only (403 otherwise); a plain Person no one (403). 204, one `removed` entry (`name` the Person, `role` the role they had; or `left`, by you), and one `removed Radio` entry for each of their Radios in this Account, naming them in `person`. Those Radios are removed as `DELETE /radios/<ref>` removes one: refused with 410 `Removed` from their next signed request, and closed on every Channel in use, so they go back to pairing. Their Radios in other Accounts carry on. 404 if they aren't in the Account (another Account's Persons answer the same); 409 for the last Owner |
| `GET /me` | My Channels: `{"who", "role", "channels": [{"ref", "name"}, …], "radios": [Radio, …]}`. A plain Person's Channels in use in the Account's order (an Owner's or Admin's are every one in use), and the Radios linked to them. Their Accounts are `GET /accounts` |
| `DELETE /me/radios/<ref>` | Signs one of your own Radios out: 204, removed and closed as above, and one `signed out Radio` entry by you. 404 for a Radio that isn't linked to you in this Account, whatever your role |

The register removes the Person, their Radios and writes every entry in one call, then the Radios' connections are closed, then the directory forgets the Person in that Account. A refused request writes nothing. `test/remove-person.test.mjs` runs these through the Worker with Radios paired for real and real Channel objects.

### Linking a paired Radio to a Person (#340)

A Radio linked to a Person **follows their Channels, live**: a Person with no role's given Channels, or, for an Owner or Admin, every Channel in use, in the Account's order. Its list, ETag and `{"t":"channels"}` come from theirs, through `changed()` like any other change. Its own Channels can't be set while it is linked: `PATCH /radios/<ref>` with `channels`, and a Channel's `PUT`/`DELETE …/members/<ref>`, are **409**. Renaming it works as for any Radio. Adding it again by its Pairing code, with Channels of its own, unlinks it.

| Request (under `/portal/api`) | Who | Does |
|---|---|---|
| `PUT /radios/<ref>/person` `{"who", "confirm"?}` | Owner, Admin | Links it: 200 Radio, with `person`. If that would give a Person with no role Channels they don't have, **409** `{"error", "extra": [{"ref", "name"}, …]}` and nothing is written, unless `"confirm": true`, which gives them those Channels in the same step. One `linked Radio` entry (`person`, and `order` the names of the Channels they were given, empty for none). Linking it to the Person it follows already changes nothing. 404 for no such Radio or Person in the Account |
| `DELETE /radios/<ref>/person` | Owner, Admin | Unlinks it: 200 Radio. It keeps the Channels it had from them, as its own, so its list doesn't change. One `unlinked Radio` entry. 409 if it follows no one |
| `PUT /people/<who>/channels` `{"channels": [ref, …]}` | Owner, Admin | A Person with no role's Channels, live ones each once: 200 `{"who", "role", "channels"}`. One `changed Person Channels` entry (`name` the Person, `order` their Channels' names now), or none if they're the same. Every Radio linked to them follows and hears `channels`. 409 for an Owner or Admin, who has every Channel; 404 not in the Account |

A Channel's Members (`GET /channels/<ref>/members`) carry `person` too. `test/link-radio.test.mjs` runs these through the Worker with Radios paired for real and real Channel objects.

### A Radio signed in for a Person (#320)

A Person can sign in on a Radio instead of an Admin typing its Pairing code (spec #313). The exchange on the wire, in which the Radio proves the Person's sign-in together with its own key, is #321 (below). This is the service's side of it, which that exchange calls.

A signed-in Radio is a paired Radio with its own key, as RFC 0003 has it, linked to its Person as #340 links one, so it follows their Channels live. Its list, ETag and `{"t":"channels"}` follow theirs.

| Call (`src/sign-in.ts`) | Does |
|---|---|
| `signIn(env, {key, who, account, name, model})` | Signs the key in for `who` in `account`: the Radio as `GET /radios` lists it, with `person`. The key can be waiting with a Pairing code, which goes, or never seen. One `signed in Radio` entry by the Person, naming them in `person`. The same key for the same Person again is that Radio, and writes nothing. Refused, writing nothing: `"no person"` (`who` isn't in the Account, or there's no such Account), `"in an Account"` (the key is paired, signed in for someone else, in another Account, or removed), `"bad name"` or `"taken"` (a Member name, free in the Account) |
| `signOut(env, key)` | The Radio signs itself out: removed and closed as `DELETE /me/radios/<ref>` does, with one `signed out Radio` entry by its Person. `"unknown"`, writing nothing, for a key in no Account or a Radio that follows no one |

**The directory** keeps each Radio key's Person beside its Account (`radio_keys.person`), as an index of the register's link. The register changes first, then the index, as for roles. Signing in writes both, the directory first: if the Account then refuses, the directory takes the key back, and a key that was waiting waits again with its code. Linking, unlinking, adding a Radio again by its code, removing it, signing it out and removing its Person all update the index.

**The identity seam** resolves a signed-in Radio's signed requests to its Account (the directory's) and its Person (the register's, which is the truth). The same goes for a Radio an Admin linked. A key in no Account is refused as before, 403 `Not paired` (RFC 0003), and resolves to no Account.

**Removal reaches it.** Removing the Person (#339) removes their signed-in Radios in that Account with them. Signing out does the same: in the Portal (`DELETE /me/radios/<ref>`) or from the Radio (`POST /radio/sign-out`). Either way the Radio gets 410 `Removed` on its next signed request, and is closed on every Channel in use. A removed key stays refused, so a Radio signing in again makes a new key.

`test/signed-in-radio.test.mjs` runs these through the Worker with real Channel objects, the Radios' requests signed with their own keys. `test/isolation.test.mjs` has a signed-in Radio among B's Radios that every route aims at, and checks that signing in never reaches another Account or moves a key between Accounts.

### Signing in on a Radio: `POST /radio/sign-in` and `POST /radio/sign-out` (#321)

The wire for #320's calls, as `docs/protocol.md` "Signing In", "Signing Out" and "Following a Person" have it (RFC 0006). Code in `src/sign-in.ts`, the token check in `src/access.ts`, the signature in `src/identity.ts` (`signingIn`).

- **`POST /radio/sign-in`** is signed with the Radio's key as on `/radio/pair` (the key may be new, or waiting with a Pairing code, which then goes), and carries the Person's sign-in as `Cf-Access-Jwt-Assertion`. The token must be from the "Pop's Radio sign-in" Access app (`SIGN_IN_AUD`), name an email, and have been issued (`iat`) in the last 10 minutes; a Portal token (`ACCESS_AUD`), a service token, or none is 401 `Not signed in`, and a sign-in token is refused on the Portal in turn. The answer is `signed-in`, or `choose` with the Person's Accounts when they're in several and the body names none. Every refusal in the protocol's table, binding nothing: 400, 400 `Bad name`, 401, 403 `Not in an Account`, 403 `Bad origin`, 404 `No such Account` (an Account they aren't in, whether or not it exists), 409 `Already paired` (paired by code, or another Person's, or in another Account), 409 `Name taken`, 410 `Removed`, 415, and 429 `Too many` with `Retry-After` (a key once every 2 s; new keys count with `/radio/pair`'s 10 an hour per address). No CORS: `OPTIONS` is 405, and an `Origin` other than `https://popsradio.chrisbarlow.nz` is 403. A browser's top-level `GET`, as Access's sign-in page sends it back, is 303 to `/talk.html`.
- **Its name.** Without `name`, the Radio is named from its `model` (`iPhone`, `iPhone 2`, …), or `Radio`. A Person has no name in the Account but their email, which a Member name must never be.
- **`POST /radio/sign-out`**, on the service host with `/radio/pair`'s CORS: 200 `signed-out`, removing and closing the Radio as `signOut` does; 409 `Not signed in` for a Radio paired by code that follows no one; 403 `Not paired`, 410 `Removed` from the signature.
- A signed-in Radio with no Channels polling `/radio/pair` hears `paired`, never a Pairing code.

`test/sign-in.test.mjs` runs each case through the Worker, with sign-in tokens signed by a test key as Access signs them (`signInToken` in `test/accounts-world.mjs`); `test/isolation.test.mjs` checks a Person in A can't sign in to B, or move B's keys. `test/sign-in.mjs` is the end-to-end check against `wrangler dev`, run by `npm test`: it plays Access with a key of its own, served at `http://127.0.0.1:8798/certs` (`CERTS_PORT` to change it), which `wrangler dev` uses when started with `ACCESS_CERTS_URL` set and `ADMIN_PLACEHOLDER` on. The service ignores `ACCESS_CERTS_URL` with `ADMIN_PLACEHOLDER` off, as deployed.

#### The Cloudflare side (#319, set up 6 December 2026)

- **Login method:** one-time PIN by email, and nothing else (no Google or Apple, so App Store guideline 4.8 doesn't apply).
- **Access app "Pop's Radio sign-in"**, self-hosted, on `popsradio.chrisbarlow.nz/radio/sign-in` only; session 24 h. Its audience tag is `SIGN_IN_AUD` in `wrangler.jsonc`, `739a59f3f0badf2c0e5b6dcf0d00fb8b8ebc8a14934b2f41fea3b2ee1a6c48a6` (not a secret). Team domain `cgbarlow.cloudflareaccess.com`, as the Portal's. The "Pop's Radio Portal" app is unchanged.
- **Policy "Family"** (Allow): Chris's and Richard's emails, as the Portal's Admins policy, until gate #289. The service still decides who is a Person in an Account: anyone else Access let in is 403 `Not in an Account`.
- **The route.** `wrangler.jsonc` routes `popsradio.chrisbarlow.nz/radio/*` to the Worker (zone `chrisbarlow.nz`), beside `/portal/api/*`; the rest of the site stays GitHub Pages. So a browser Radio on the site calls `/radio/sign-in` same-origin, through Access, with no CORS. Every other request, `/radio/sign-out` included, goes to `pops-api.chrisbarlow.nz`.
- **A browser** signs in with Access's cookie on that path; Access passes the token on as `Cf-Access-Jwt-Assertion`. A browser token carries the email and the app's audience, and `iss` `https://cgbarlow.cloudflareaccess.com`.
- **Managed OAuth**, for the iOS app (#325): on, with the one redirect URI `nz.chrisbarlow.popsradio:/oauth/callback`, exact (localhost and loopback clients off). Access token 1 h, grant session 30 days. Found by `service/scripts/check-sign-in.py` (#425):
  - Discovery: `/radio/sign-in` with no token is 401 with a `WWW-Authenticate: Bearer` challenge naming `/.well-known/cloudflare-access-protected-resource/radio/sign-in`, which leads to `https://cgbarlow.cloudflareaccess.com/.well-known/oauth-authorization-server` (authorize, token, registration and revoke under `/cdn-cgi/access/oauth/`). The site has no `/.well-known/oauth-authorization-server` of its own.
  - Dynamic registration works from a script (a public client, auth method `none`), and is refused from a browser page (`Origin not allowed`).
  - PKCE is required, `S256` only: an authorize request with no `code_challenge` is `invalid_request`.
  - The token is opaque (`oauth:…`), not a JWT. Access swaps it for `Cf-Access-Jwt-Assertion` on the way to the Worker, so the service reads only that header and checks it as it checks the browser's.
  - The app sends it as `Authorization: Bearer <token>`, as the 401's challenge and the docs say. Not yet confirmed with a real token: the iOS sign-in (#325) confirms it on a device, and if Access wants another header only the app changes.
- **Seats:** the free plan's 50. A seat is taken at a person's first sign-in and held until they're removed or go inactive; seat expiry is on at 2 months (longer than the 30-day grant). To free a removed person's seat at once: Zero Trust → Team & Resources → Users → the user → Remove, or `PATCH /accounts/{account_id}/access/seats` with `access_seat: false` and `gateway_seat: false`. Two of 50 are in use. What happens at 50 is still to decide; it can't be reached before #289.

### Deleting an Account (#345)

An Owner deletes the Account (spec #327, "Deleting an Account"). For **30 days** it is closed and an Owner can cancel; then everything in it is erased.

| Request (under `/portal/api`) | Who | Does |
|---|---|---|
| `POST /account/deletion` `{"confirm"}` | Owner | Starts it: 200 `{"started", "erases"}` (ISO times, 30 days apart), and one `deletion started` entry. `confirm` is the Account's name, or its id if it has none, exactly (spaces round it forgiven): 400 otherwise, saying which to type. 409 if it is being deleted already |
| `DELETE /account/deletion` | Owner | Cancels it: 200 `{"cancelled": true}`, and one `deletion cancelled` entry. 409 if it isn't being deleted; 410 once the 30 days are up |

- **While it is being deleted** every other Portal route in it is **403** for every role, `{"error", "deleting": {"started", "erases"}}`: the error says the day it is erased and that an Owner can cancel. `GET /accounts` adds `"deleting"` to every role's entry. Its Invites can't be used (403, as its routes answer, the Invite left unused); they work again if it is cancelled. Nothing in it can change, so the last-Owner rules hold.
- **Its Radios** see what a suspended Account's see (#343): the Account is closed (#447, [RFC 0008](../docs/rfcs/0008-account-closed.md), the protocol's "Closed Accounts", `src/closed.ts`). Every connection on its Channels is closed with 1000 `closed`. `GET /radio/channels` (in place of the list), the joins by reference and by name, `/transcribe` with or without a Channel, `/transcripts`, `POST /radio/push` and `POST /radio/sign-in` into it all answer **423** `Account closed` with `Retry-After: 60`: JSON on `/radio/` and the Transcript endpoints, a plain-text line on the joins. The check comes after the signature, clock and key (a removed key still gets 410, an unknown one 403) and before the Channel, Private's 409 and the quota's 429. `/radio/pair` and `/radio/sign-out` answer as before. No push goes out. No answer says suspended, deleting, or a date. `test/account-closed.test.mjs` runs each answer through the Worker, and the isolation suite checks that B closed changes nothing A sees.
- **Apart from a Steward's suspension.** The register keeps the two apart (`suspended` and `deleting` in `settings`), and the Account is closed while either holds. A Steward restoring a deleting Account leaves it closed; an Owner cancelling a suspended one leaves it suspended. The deletion routes stay open while suspended, so an Owner can always delete or cancel. Each Channel object is told only whether the Account is closed.
- **Erasing.** The directory keeps `deletion_started` and `deleted_by` on the Account's row and sets its Durable Object alarm (shared with the Applications' 90 days) for the end of the 30 days. Then it erases, in this order, each step safe to repeat: every Channel's object (its Transcripts and state, closed for good as a deleted Channel's); the register, every table emptied (Channels, Radios, Persons, settings, usage, record of changes), which checks for itself that the 30 days are up, so a cancel can't cross it; and in the directory, the Account's Persons, Radio keys and Invites. The row keeps only `id`, `created`, `deletion_started`, `deleted_by` and `erased`, with one `erased` entry by `service` in the Steward record. **Every directory lookup erases any Account that is due first**, so a late or failed alarm never lets one be reached after its time; a failed erasure is tried again a minute later, and the Account stays closed meanwhile.
- **After erasure** its Radios' keys are in no Account, so every signed request gets **403 `Not paired`** (docs/protocol.md, "Unknown and Removed Keys": an unknown key), and the Radio shows its pairing screen and may register again. Not 410 `Removed`: that needs the key kept, and the directory keeps nothing of the Account but its row. Its Persons no longer have it in `GET /accounts`.
- **Stewards** see `"deleting"` (dates only) on the Account in `GET /portal/api/beta/accounts`, and erased Accounts in its `"erased"` list: `{"account", "created", "deletionStarted", "erased"}`. Who deleted it stays in the directory. An erased Account is 404 to the routes that name one.
- `TEMPORARY(hack day):` `/admin/account/deletion` is the local-only twin, as the local Owner of the first Account.

`test/delete-account.test.mjs` runs these through the Worker with Radios paired for real, real Channel objects and a stand-in clock: the typed confirmation, the roles, cancelling, keeping a suspension apart, the alarm and the lazy erasure, and what the Steward sees.

### Getting past Access: the Access group (#490)

Bringing a Person in from the Portal is enough for them to sign in: no Cloudflare step by hand. Both Access apps, **Pop's Radio Portal** and **Pop's Radio sign-in**, include the Access group **Pop's Radio people** (#489), and the service keeps that group in step with the directory (`src/access-group.ts`, and the sync in `src/directory.ts`).

- **Who is in the group:** every Person in any Account, any role; every email with a pending Invite, including an Invite to start a new Account from the beta; and the Stewards (`STEWARDS`). A Person in two Accounts stays in while they're in either. Service tokens (`service:<client id>`) aren't emails and are left out: they have their own Access policy.
- **The service owns the group outright. Never edit the group by hand.** Each sync rebuilds its whole include list from the directory, one `{"email": {"email": …}}` rule per email, so an email or any other rule added in the dashboard is gone at the next sync, which comes with the next change of who's in (there is no sync on a timer). Only the group's name, exclude and require rules are kept. To let someone in, add them or invite them in the Portal. A group holds at most 1,000 rules (Cloudflare's account limits).
- **When it syncs:** after each change that adds or drops an email: adding a Person, making, accepting, resending or revoking an Invite, an Invite expiring, removing a Person, leaving, an Account erased, and the first Account's Owners or the Stewards changing (checked when the directory starts after a deploy). The directory works out the emails, and if they differ from the last sync's, a sync is due **5 seconds on**, so a burst of changes is one sync. Its Durable Object alarm does it, and also wakes when the next pending Invite expires. A sync reads the group (`GET /accounts/{CF_ACCOUNT_ID}/access/groups/{ACCESS_GROUP_ID}`) and, only if it differs, sets it (`PUT`, same path).
- **Failures** never block the Portal action that caused them. A failed sync is logged, in Cloudflare's own words, and tried again from the alarm after 1 minute, then 2, 4 and so on, up to an hour between tries. A new change during the wait brings the next try forward to 5 seconds on, so a Person added then doesn't wait an hour. A change made while a sync's call is out is synced straight after it.
- **The record:** each sync that changes the group writes one `access synced` entry by `service` in the Steward record, `{"added": […], "removed": […]}`: emails, and in `removed`, any rule added by hand that wasn't an email, as `rule:<its JSON>`. Never the token. These entries stay in the Steward record like the rest of it; they aren't erased with an Application (#332) or an Account (#345).
- **The status,** for the Portal (#491): `GET /portal/api/beta/access` (Stewards only, as the rest of the Beta area) answers `{"on", "emails", "last", "retry"}`. `on` is false while the sync is off; `emails` is how many the group took at the last good sync; `last` is `{"at", "ok", "error"}`, or null before the first sync; `retry` is when the next try is due (after a failure, or a change waiting out its 5 seconds), or null. Counts and times only, never anyone's email.
- **For an Account's Owners and Admins** (#491): `GET /portal/api/sign-in` answers `{"on", "failed", "waiting"}`. `waiting` is the Account's Persons and pending Invites, by email, lower case, whom the group didn't take at its last good sync: they can't get past Access yet. `failed` is the last sync's outcome, without Cloudflare's words, which are for Stewards. While the sync is off, `on` is false and nobody waits. `POST /portal/api/sign-in/retry`, an Owner's "Try again", makes the next try now after a failed sync (otherwise it changes nothing), and answers the same. The Portal's People tab shows "Can sign in" or "Setting up sign-in…" on each Person and Invite, and looks again every 10 seconds while someone waits.
- **Off without its settings.** The sync needs the secret `CF_ACCESS_API_TOKEN` and the vars `CF_ACCOUNT_ID` and `ACCESS_GROUP_ID`. Without all three, as under `wrangler dev`, in the smoke checks and before #489, the sync is off: the directory says so once in the log, sets no alarm for it, and changes nothing. Tests give the Worker a stand-in group as `ACCESS_GROUP`, as they do the outbox.
- **Seats:** removing an email from the group doesn't free its Access seat. A seat is freed when it expires, after two months unused, as #319 set it.

**The token.** `CF_ACCESS_API_TOKEN` is an API token scoped to this Cloudflare account only, with one permission: **Access: Organizations, Identity Providers, and Groups — Edit**. It needs nothing on Access apps or policies. Cloudflare can't scope it to one group, so it can edit every Access group in the account: **Pop's Radio people must be the only group the two apps rely on.** A leaked token alone lets someone add an email to the group and get past Access, but no further: the service still answers them 403 `Not in an Account`, because getting past Access is not being in an Account. The token is never logged, recorded or answered.

**When the token is renewed** (or leaked):

1. In the Cloudflare dashboard, **My Profile → API Tokens**, roll the token, or make a new one with the same account and the one permission above (and delete the old one).
2. In `service/`, `npx wrangler secret put CF_ACCESS_API_TOKEN` and paste the new token. Setting a secret takes effect at once; no deploy is needed.
3. Check the sync: a Steward opens the Portal's Beta area, or `GET /portal/api/beta/access`, and sees `last.ok` true after the next change. If it failed meanwhile (a 403 `Authentication error` while the old token was gone), the alarm's retry picks up the new token on its own.
4. If it leaked: look over the group in the dashboard for emails the directory doesn't have (the next sync removes them anyway), and the Access logs for sign-ins by them.

`test/access-sync.test.mjs` covers each action above against a stand-in group, a person in two Accounts, a hand edit put back, a burst as one call, a failed call retried with backoff, and Cloudflare's API with `fetch` stood in, checking that the token is in no log, entry or status.

## The beta (#331, spec #327)

Anyone applies to the beta from the site's beta page, `beta.html`, and Stewards review the Applications in the Portal's Beta area, `/portal/beta/`. `src/beta.ts` has the routes and their shapes. Applications live in the directory, outside every Account (ADR 0002). Each Application made, and every Steward action, writes one entry in the **Steward record**, which names Applications by id only and is separate from every Account's record of changes.

**Applying.** `POST /beta/apply` at `pops-api.chrisbarlow.nz`, with CORS for the site. The service checks the answers (400 `{"error", "field"}`), then the rate limit (5 tries an hour from one IP address, counting every try with good answers, refused or not: 429 with `Retry-After`; the address is kept only as a hash with a random salt that changes every hour, when the tries go too), then Turnstile (403 if it says no, 503 if it couldn't be asked), and only then keeps the Application, status `new`, and answers 201 `{"withdraw": token}`. The token is for the applicant's withdraw link; the directory keeps only its SHA-256. A refused Application keeps nothing of the applicant's and writes no entry; a counted try stays for the hour, by that salted hash.

**Turnstile.** The page shows Cloudflare's Turnstile widget with the site key from `GET /beta/turnstile`, which is the `TURNSTILE_SITE_KEY` var; the service checks the token at Cloudflare's siteverify with the `TURNSTILE_SECRET` secret (`src/turnstile.ts`). `TEMPORARY(#329):` until #329 makes the live widget, the var is Cloudflare's test site key `1x00000000000000000000AA` (always passes), and with it and no secret set the service uses Cloudflare's test secret. #329 then swaps the var and runs `npx wrangler secret put TURNSTILE_SECRET`. With any other site key and no secret, every check fails closed (503). Tests give the Worker a stand-in, `TURNSTILE`.

**Stewards** are the `STEWARDS` var (see [Who is asking](#who-is-asking-330)). The Steward routes, `/portal/api/beta/…`, answer 404 `Not found` to anyone else (an Account's Owner, a Radio, nobody), as for a path in no route. `GET /portal/api/accounts` says `"steward": true` for a Steward, so the Portal shows the Beta link. `TEMPORARY(hack day):` `/admin/beta/…` is the local-only twin, behind `ADMIN_PLACEHOLDER` and the test token, as the Steward `local`; the smoke checks list through it.

**Reviewing (#332).** A Steward reads an Application in full with its notes (`GET /portal/api/beta/applications/<id>`), filters the list (`?status=` one of new, approved, declined, invited, joined, withdrawn, and `?country=` a two-letter code), adds a private note (`POST …/<id>/notes {"text"}`), and approves or declines (`PATCH …/<id> {"status": "approved"|"declined"}`: from new, or one to the other; 409 once withdrawn or joined, while invited (revoke its Invite first), or if it has that status already). The applicant withdraws by the link the confirmation gave, `beta.html?withdraw=<token>`, which posts the token to `POST /beta/withdraw`: 200 withdrawn; 404 for a wrong link; 410 if used already; 409 once joined. Each writes one entry in the Steward record (`noted`, `approved`, `declined` by the Steward; `withdrawn` by `applicant`); a refused one writes none.

**Erased after 90 days.** A declined or withdrawn Application is erased, with its notes, 90 days after it became so (`ERASE_DAYS` in `src/clock.ts`), with one `erased` entry by `service` that names it by id only. Two things do it, both in the directory: every Applications call sweeps first, so none is ever read, listed or withdrawn after its time; and a Durable Object alarm, set for when the next one is due whenever one is declined or withdrawn, sweeps with nobody asking, then sets itself for the next. The tests run both against a stand-in clock (`CLOCK`) and alarm.

**Inviting (#333).** From an approved Application, a Steward makes an **Invite to start a new Account** (`POST …/<id>/invite`): one use, 7 days, role Owner, and no Account yet (its `account` is null; it names its Application). It lives in the directory's Invite store with #338's, and is emailed to the applicant through the outbox; the answer, 201, has its `link` and `emailed`, so the Beta area shows the link to copy when the outbox couldn't send it (see Email). The Application is then `invited`. **Resend** (`POST …/<id>/invite/resend`) gives the same Invite a new link that lasts 7 days from then and emails it again; the old link stops working, because the directory keeps only the token's SHA-256 and can't send the same link twice. An expired Invite may be resent. **Revoke** (`DELETE …/<id>/invite`) kills the link, pending or expired, and approves the Application again, so it can be invited afresh or declined. Each writes one entry (`invited`, `resent`, `revoked`); a refused one (not approved, not invited, used, or the email already has a pending Invite to start an Account) writes and sends nothing. An invited Application can't be declined (409): revoke its Invite first, so a link out never dies without the Steward saying so. The applicant withdrawing revokes it, inside the one `withdrawn` entry. `GET …/<id>` shows the Invite (never its link) as `invite`.

**Opening the link.** `/portal/?invite=<token>` asks `POST /portal/api/invites/open {"token"}` what it is: `{"newAccount", "email", "role", "expires"}`, refused as accepting is (404, 403 for someone else's, 410 spent, saying which), changing nothing. For an Invite to start a new Account the Portal says "You're invited" and what comes next, and the answer also has `region`: the one to suggest, from where the request came from (`request.cf`), or null.

**Starting an Account (#336).** Accepting an Invite to start a new Account (`POST /portal/api/invites/accept {"token", "name", "region"}`) makes the Account: a new id (`newUniqueId()`), so its own register, never the first Account's; the Person as its first Owner; the name they gave (1 to 60 characters); and the region they confirmed, one of Cloudflare's location hints (`src/region.ts`). The Portal asks for both in a short step after Accept, the region defaulting to the service's suggestion, else the browser's time zone's. It happens in three steps, so it is atomic: the directory uses the Invite first, once only (of two accepts at once, one gets 410); then the register is got with the region as its location hint and starts, with its first entry, `created Account` (by the Owner, with `name` and `region`); then, in one directory call, the directory names the Account, indexes the Owner, and the Application becomes `joined`, with one `joined` entry in the Steward record naming the Account. If either of the last two fails, the Invite is handed back unused and the answer is 503; a register made by then is left with no way in. On joining, the Application keeps only its name, email, country, city, group and size; the rest of its answers is erased. A refused accept (400 for a bad name or region, 403, 404, 410) writes nothing.

**Regions.** A new Channel's object is made in its Account's region: as the Channel is created, its object is got with the region as its `locationHint` (which only counts on an object's first `get()`) and keeps the region, so it exists there at once. An existing Channel moves only when an Owner or Admin moves it (#415, below). The default region from `request.cf`: Oceania and Antarctica `oc`; South America `sam`; North America `wnam` west of 100°W, else `enam`; Europe `eeur` for the countries east of Germany, Austria and Italy (and Greece, Cyprus), else `weur`; Asia `me` for the Middle East, `eeur` for Türkiye and the Caucasus, else `apac`; Africa `afr`. Cloudflare doesn't run Durable Objects in South America, Africa or the Middle East yet, so those are served from somewhere near; the Portal says so.

**Moving a Channel (#415).** `PUT /portal/api/channels/<ref>/region {"region"}` → the Channel, for an Owner or Admin, moves one Channel in use to another region. The service gets a new object for it, with the region as its `locationHint` so it is made there; the new object takes over the old one's kept Transcripts, Private setting and Account; the register switches the Channel's row to the new object, with one `region changed` entry naming the Channel and the region before (`from`) and after (`region`); the old object closes its Members with status 1012 (Service Restart), which a Radio treats as any drop and rejoins after its usual second, now at the new object, and hands over what it kept since the copy; then the old object is erased. The Channel keeps its reference and name, so Radios, Persons' Channels and Push tokens need nothing. Each step is in that order, as a delete keeps to its order, and the move under way is a row in the register's `channel_moves`, so a move that stopped part way answers 503 and, sent again, goes on to the same new object: no Transcript is ever in neither object, and none is copied twice. Until it is finished, archiving the Channel or moving it to another region is 409. The region it's in already, or an archived Channel, is 409; a bad region 400. No Overline change: the close is a drop the protocol already has. `test/move-channel.test.mjs` covers it through the Worker with real Channel objects, a step failing at each point; `test/isolation.test.mjs` has the route.

**Changing the region (#344).** `GET /portal/api/region` → `{"region"}` for an Owner or Admin; `PUT /portal/api/region {"region"}` → `{"region"}` for an Owner only (403 for anyone else). From then, new Channels are made in the new region; existing Channels stay where they are (nothing is placed again). It writes one `region changed` entry, by the Owner, with the region before in `from` and after in `region`. A region not one of the nine (400), the region it has already (409), or a refused role writes none. The Portal shows the region as a line under the Account, with "Change region" for an Owner, and says where a hint is really served from when that differs. `portal/region.js` is the Portal's one list of regions, which starting an Account (`portal/start.js`) shares. `test/region-change.test.mjs` covers it through the Worker; `test/isolation.test.mjs` has both routes.

`test/beta.test.mjs` covers applying, the refusals, the rate limit and who may list, `test/beta-review.test.mjs` reviewing, withdrawing and erasing, and `test/beta-invite.test.mjs` inviting, resending, revoking and opening the link, through the Worker with Turnstile's and the outbox's stand-ins and a stand-in clock. The smoke checks apply against `wrangler dev` with the real test keys, then list, note, approve and filter as a Steward, invite, resend, revoke and invite again, and withdraw.

## The daily quota of transcribed minutes (#342, RFC 0007)

Each Account has a daily quota of transcribed minutes: **15** unless a Steward sets another. `src/quota.ts` has the rules and shapes; the Account's register keeps the quota and today's use. The day is the **UTC** day, 00:00 to 00:00 UTC.

**What counts.** The seconds of audio in every Turn `POST /transcribe` answers 200 for, with a Channel or without, by the WAV's length, against the Account the request resolves to. Refused Turns (Private, past the quota, not a WAV, a failed transcription) count nothing.

**Past it.** The Turn that takes the Account to its quota is transcribed and sent in full, and then every connection on every Channel in use of the Account hears `{"t":"paused","on":true,"resumes":<ms>}`. From then `/transcribe` answers **429** `{"error":"Transcripts paused","resumes":<ms>}` with `Retry-After`, the whole seconds to `resumes` (the next 00:00 UTC), and transcribes, sends, keeps and counts nothing. RFC 0007's order: the credential, the parameters and the Channel, Private's 409, then the 429, then the body's 413 and `Not a WAV`; an unsigned request's audio isn't read before the 429. A Radio that joins while paused hears `paused` straight after `joined` and `transcripts`. Nothing is sent at 00:00 UTC: Radios clear the pause at `resumes`. `/transcripts` and the Turns themselves never change.

**A Steward sets it:** `PUT /portal/api/beta/accounts/<account id>/quota` `{"minutes": 0 to 1440}` → `{"minutes", "usedSeconds", "paused", "resumes"}`. It writes a `set quota` entry in the Steward record and a `quota changed` entry, by the Steward, in the Account's record of changes; the same quota again, or a refused request, writes none. Lowering it to today's use or below sends `paused` on; raising it above today's use while paused sends `{"t":"paused","on":false}`. 404 to anyone but a Steward, and for an Account that doesn't exist. `TEMPORARY(hack day):` `/admin/beta/accounts/<id>/quota`, as the local Steward, reaches the first Account only, by its id or as `first`.

**Owners and Admins see today's use:** `GET /portal/api/quota` → the same shape; the Portal shows it as one small line under the Account.

`test/quota.test.mjs` covers all of this through the Worker, with real Channel objects, a stand-in clock (`CLOCK`) and `FAKE_TRANSCRIPT`; `test/isolation.test.mjs` has both routes.

## The Account's Channels (#203)

The service keeps a register of each Account's Channels, as spec #200 and [ADR 0001](../docs/adr/0001-channel-identity-is-a-reference.md) set out. Each Channel has:

- an opaque reference, 32 hex digits, which never changes
- a Channel name, unique within the Account, archived Channels' names included
- a position in the order, from 0
- an archived flag

**Joining by name.** `/channel/<name>/ws` looks the name up in the register. An unknown name is **400 `No such Channel`**, and an archived one is **400 `The Channel is archived`**. The spec already answers 400 for a bad channel, so this needs no wire change. The register checks the name after the token, name, WebSocket and subprotocol checks, so those answers are as before. `/transcribe` and `/transcripts` look the name up the same way, and answer 400 with the same errors. A Radio can no longer make a Channel by naming it: an Admin creates it.

**`family`, `test` and `puck-test` moved in**, into the first Account only (see above), mapped to the Durable Objects they always had (made from their names). So their kept Transcripts stay, and Radios join them as before. A Channel created later is held in an object made from its reference, so renaming it moves nothing.

**The admin API** is Pop's Radio's own, not Overline. Every answer is JSON:

| Request | Does |
|---|---|
| `GET /admin/channels` | `{"list": [Channel, …]}` in order, archived Channels included |
| `POST /admin/channels` `{"name"}` | 201 and the new Channel, last in the order. 409 if the name is taken |
| `PATCH /admin/channels/<ref>` `{"name"}` | Renames it. 409 if the name is taken |
| `PATCH /admin/channels/<ref>` `{"archived": true}` | Archives it, and closes every Member on it. `false` brings it back |
| `PUT /admin/channels/order` `{"refs": […]}` | The new order: every Channel's ref, each once, or 400 |
| `DELETE /admin/channels/<ref>` | 204. Only an archived Channel: otherwise 409. It removes the Channel's Transcripts and mode |
| `PUT /admin/channels/<ref>/region` `{"region"}` | Moves a Channel in use to another region (#415): see Moving a Channel |

A Channel is `{"ref", "name", "position", "archived"}`. A name follows the join URL's rule: 1 to 32 of `a-z`, `0-9` and `-`. A bad body is 400, and an unknown ref is 404.

**Behind Cloudflare Access on the deployed service (#204).** The Portal reaches the API at `https://popsradio.chrisbarlow.nz/portal/api/channels`, with the same routes below that. A Worker route sends that path to this service; the site's DNS record is proxied so it can. Cloudflare Access guards `popsradio.chrisbarlow.nz/portal` and everything under it with the "Pop's Radio Portal" app: its "Admins" policy names the Admins' emails, who sign in with a one-time code. The service then checks the token Access adds (`Cf-Access-Jwt-Assertion`): signed by the team's key (RS256), for the app's audience tag (`ACCESS_AUD`), from the team (`ACCESS_TEAM_DOMAIN`), and not expired. Anything else is **401**, so going round Access, say to `pops-api.chrisbarlow.nz/portal/api/channels`, gets nowhere. To add or remove an Admin, change the policy in Zero Trust → Access → Applications.

**Scripts and agents** call the same API with a Cloudflare Access service token instead of a browser sign-in. Each person has their own token, `popsradio-portal-cli` (Chris) and `popsradio-portal-richard`, both valid to 4 December 2027, so either can be revoked alone. Both are let in by the app's second policy, "Portal CLI (service token)" (Service Auth). Each person keeps their own client ID and secret in the gitignored `service/.portal-service-token`; never print or commit them. Revoke or renew it in Zero Trust → Access → Service credentials.

### Who is asking (#330)

Every route asks one function, `identify` in `src/identity.ts`, who sent the request, and gets exactly one of:

- a **Person**: Access's token checked out; their email, or `service:<client id>` for a service token
- a **Steward**: a Person on the `STEWARDS` list, a plain var in `wrangler.jsonc` of emails or `service:<client id>`s, separated by commas or spaces. Chris and Richard, the first Stewards (#334)
- a **Radio**: by its key, from a request signed as RFC 0003 says, checked by the pairing: the directory says which Account has the key, and that Account knows the Radio (#206, #334). It comes with that Account and the Person it belongs to (signed in for them, #320, or linked to them, #340), or null. A refused signature is nobody, with the refusal. `TEMPORARY(hack day):` the shared test token is a Radio with no key of its own; beside a refused signature it carries the refusal, which a route that needs a Radio's own key answers with (#207)
- **nobody**

The first credential that checks out decides, in this order: the `Cf-Access-Jwt-Assertion` header, then a `sig` parameter, then `token`. So the test token still works beside a refused signature or a junk Access header, as it did before the seam; a route that needs a Radio's own key will ask for one (`key !== null`). The Portal API lets in a Person or a Steward; the Channel route, `/transcribe` and `/transcripts` a Radio; `/admin/*` only the test token. Replacing Access with the service's own sign-in changes only this seam. `test/identity.test.mjs` checks it with tokens signed in the test, and fails if any other file in `src/` reads a token or signature.

```
set -a; . service/.portal-service-token; set +a
curl -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  https://popsradio.chrisbarlow.nz/portal/api/channels
```

**The record of changes (#252).** Every change an Admin makes through the API above is recorded in the Account, in its own table beside the register, so it survives deploys. Each change writes one entry, in the same call to the register as the change itself, so a refused change (400, 404, 409) writes none. Deleting a Channel keeps its entries. Each change is also one line in the Worker's logs, such as `portal change: chris@example.com renamed <ref> dave -> hello-dave`.

| Request | Does |
|---|---|
| `GET /portal/api/changes?limit=N` | `{"list": [Change, …]}`, newest first. `limit` is 50 if left out, and 500 at most; one that isn't a whole number from 1 is 400. Behind the same Access check: 401 otherwise |
| `GET /admin/changes?limit=N` | The same, under the local-only rule below |

A Change is `{"at", "admin", "action", "ref", "name"}`, and sometimes `from`, `order` or `role`:

- `at`: when, as an ISO time (`2026-12-05T01:02:03.456Z`)
- `admin`: who. The email from Access's token; `service:<client id>` for an Access service token, which has no email; `local` for `/admin/channels`; or `system` for what the service does itself (#334)
- `action`: `created`, `renamed`, `reordered`, `archived`, `brought back` or `deleted`; for a Radio, `added Radio` or `removed Radio`; `role changed` or `left` (#337, see Roles); `removed`, and `signed out Radio` (#339, see Removing a Person: a Radio's entry names its Person in `person`); `linked Radio`, `unlinked Radio` and `changed Person Channels` (#340, see Linking a paired Radio); `signed in Radio`, by the Person, naming them in `person` (#320, see A Radio signed in for a Person); `added`, `invite made`, `invite sent`, `invite revoked` or `invite used` (#338, see Bringing people in: `name` is the Person or the Invite's email, `role` the role given); and, by `system`, `moved in` (once, when today's Account moved into its own register; `ref` and `name` null) or `added` (an Owner added from `FIRST_ACCOUNT_OWNERS` or `FIRST_ACCOUNT_SCRIPTS`; `name` is who)
- `ref` and `name`: the Channel (or the Radio), by its reference and its name after the change (on `deleted`, its name when it was deleted). On `role changed` and `left`, `ref` is null and `name` is the Person
- `from`: on `renamed`, its name before; on `role changed`, the Person's role before
- `role`: on `role changed`, the Person's role after; on `added` by a Person and on an Invite's entries, the role given
- `order`: on `reordered` only, every Channel's name in the new order. A reorder is one entry about every Channel, so its `ref` and `name` are `null`

**`/admin/channels` is for local checks.** It answers only when the `ADMIN_PLACEHOLDER` var is `on`, and then only with the test token as `?token=`. Otherwise it answers 404 for everything, as if it weren't there. `wrangler.jsonc` never sets the var, so a deploy has it off. Set it for `wrangler dev` only, with `--var ADMIN_PLACEHOLDER:on` (CI does) or a line in `.dev.vars`. Under `wrangler dev`, the request's host is the deployed domain, so the service can't use the host to tell this laptop from production.

```
curl 'http://127.0.0.1:8787/admin/channels?token=<token>'
curl -X POST -d '{"name":"kitchen"}' 'http://127.0.0.1:8787/admin/channels?token=<token>'
curl 'http://127.0.0.1:8787/admin/changes?token=<token>&limit=10'
```

**The laptop test tools** join `test` unless told otherwise. A run on another Channel needs that Channel to be created first.

## A paired Radio's Channel list, and joining by reference (#207)

As [RFC 0004](../docs/rfcs/0004-channel-list-and-join-by-reference.md) sets out. Every request here is signed as [RFC 0003](../docs/rfcs/0003-radio-keys-and-pairing.md) says (`key`, `ts`, `nonce`, `sig` last). The identity seam checks the signature, and the directory says which Account has the key (#334): everything below happens in that Account only. A Channel in another Account answers as one in no Account does.

**The list.** `GET /radio/channels?key=…&ts=…&nonce=…&sig=…` answers `{"radio": <its name>, "list": [{"ref", "name"}, …]}` with an `ETag`. The list is the Radio's Account's order with only the Radio's Channels, archived ones left out; empty if it has none, which takes the Radio to its pairing screen. The `ETag` is a hash of the answer, so it changes whenever anything in it does: a rename, a reorder, an archive or bring-back, the Radio's Channels or its name. The same `ETag` in `If-None-Match` gets 304. More than one list a second for a key is 429 `Too many` with `Retry-After`. A signature refusal is 400, 401, 403 `{"error":"Not paired"}` or 410 `{"error":"Removed"}`. talk.html lists from the site (#284), so the route has the same CORS as `/radio/pair`: every answer, 304 and refusals included, carries `Access-Control-Allow-Origin` for the site or a local page and exposes `ETag`, `Date` and `Retry-After`; `OPTIONS` answers a preflight 204, allowing `If-None-Match`. Joining by reference is a WebSocket, which needs no CORS.

**`{"t":"channels"}`.** Every Admin change through the admin API (`src/admin.ts`, every method but GET, Radios included) runs through `changed()` in `src/channel-list.ts`, in the Account the change is in: it takes each of that Account's paired Radios' `ETag` before and after, and for each Radio whose answer changed, every one of that Account's Channels in use sends `{"t":"channels"}` to that Radio's connections by reference. So a Radio just taken off a Channel hears it there too, and a join by name never hears it. No other Account's Radio hears it, and none of its Channels is asked. An Admin's change to a Radio's Channels or name, from its side or a Channel's (#280), goes through `changed()` the same way.

**Joining by reference.** `/ref/<ref>/ws?token=…&key=…&ts=…&nonce=…&sig=…`. The Member name is the Radio's own, from its record; a `name` it sends is ignored. Once joined it is like any other Member, and a Radio by reference and one by name on the same Channel hear each other. Before the upgrade: 400 `Bad reference` (not 1 to 64 of `A-Z a-z 0-9 - _`), 426 not a WebSocket, 400 no Overline version, then the signature (400 unsigned, the test token alone included, 401 for a Person or a bad signature, 403 `Not paired`, 410 `Removed`), then 404 `No such Channel` or 404 `The Channel is archived`, and 409 `Channel full` as today. 404 rather than the name URL's 400, so the Radio fetches its list again.

**Transcripts by reference.** `POST /transcribe` and `GET /transcripts` take `ref=<ref>` in place of `channel=<name>`, signed (for `/transcribe` the body hash is the WAV's). Both `ref` and `channel` is 400; an unknown or deleted `ref` 404 `No such Channel`, an archived one 404 `The Channel is archived`. With `channel=` nothing changes. `/transcribe` hands the WAV to the identity seam, so a signed Radio is accepted by name too.

**The name URL** stays as it was for unpaired Radios and talk.html, and the Worker logs `joined by name: name="Pop" channel=family` for each join by name, so we can see who still uses it (RFC 0004, "Until when").

**The token beside a signature.** The identity seam takes the first credential that checks out, so a good signature is enough and the test token beside it isn't checked. `TEMPORARY(hack day):` as on every route since #330. A refused signature is answered as such, even with the right token beside it.

## Waking a Radio (#312, RFC 0005)

As the protocol's "Waking a Radio" sets out ([RFC 0005](../docs/rfcs/0005-waking-a-radio.md)). A phone suspends an app soon after it leaves the screen, and its WebSocket goes with it; Apple's Push to Talk framework lets the service wake it when a Turn starts.

**Registering.** `POST /radio/push?key=…&ts=…&nonce=…&sig=…`, signed, no test token, with `{"kind":"apns-ptt","token":"<lowercase hex>","env":"production"|"sandbox","ref":"<Channel ref>"}`, or `{"kind":"apns-ptt","token":null}` to clear. 200 `{"state":"registered"}` or `{"state":"cleared"}` (clearing none is fine); 400 `Bad push`; the signature's 400, 401, 403 `Not paired`, 410 `Removed`; 404 `No such Channel` for a `ref` not on the Radio's list; 429 `Too many` past 10 a minute from a key, with `Retry-After`. Same CORS as `/radio/pair`. `src/push.ts`.

**Kept with the Radio.** One token per Radio, in its Account's `push_tokens` table beside its record (`src/radios.ts`); a new one replaces the old, whatever its `env` or `ref`. Forgotten when the Radio is removed, signed out or removed with its Person; when its Channel leaves its list (taken off, unlinked, archived or deleted: `changed()` prunes them after every Admin change, so a Channel brought back doesn't bring the token back); when the Account is erased; and when APNs answers 410, or 400 `BadDeviceToken` or `DeviceTokenNotForTopic` (only if the Radio hasn't registered a new token since).

**Pushing.** The Worker tells the Channel's object its Account and reference on each join. When the Channel sends `granted` for a new Turn, it then hands `wake()` to `waitUntil`, so the push never delays `granted` or `talking`: one push to each Radio with a token for the Channel that has no connection to it by reference (the Talker's own Radio included), at most 20 a minute to a Radio (more are dropped), never retried. `src/apns.ts` sends it: `POST https://api.push.apple.com/3/device/<token>` (or `api.sandbox.push.apple.com` for `sandbox`) with `apns-push-type: pushtotalk`, `apns-topic: nz.chrisbarlow.popsradio.voip-ptt` (the `APNS_TOPIC` var overrides it), `apns-priority: 10`, `apns-expiration: 0`, and the body `{"ref":"<ref>"}` alone. Logs name the Radio's reference, never the token.

**The key.** Token-based auth: an ES256 JWT signed with the `.p8` key from the Apple Developer account, made once and reused for 50 minutes in the isolate (Apple asks for under an hour, and no more often than every 20 minutes), and made again at once if APNs refuses it. Never logged. The three secrets, once #295 has made the key:

```
npx wrangler secret put APNS_KEY_P8 < AuthKey_<key id>.p8   # the whole file, PEM lines included
npx wrangler secret put APNS_KEY_ID                         # the key's 10-character id
npx wrangler secret put APPLE_TEAM_ID                       # the team's 10-character id
```

Until all three are set, a Turn that would push logs `push: skipped <n>, no APNs key (APNS_KEY_P8, APNS_KEY_ID, APPLE_TEAM_ID unset)` once and pushes nothing. Tests give the Worker a fake APNs as the `APNS` binding (`test/push.test.mjs`), and test the sender against a stand-in for `fetch` (`test/apns.test.mjs`).

**HTTP/2.** APNs speaks HTTP/2 only. Under `wrangler dev`, local workerd's `fetch` speaks HTTP/1.1, and a push fails with `Server returned invalid HTTP response: ... invalid HTTP version parsed` (checked 5 December 2026 with wrangler 4.169.0; `curl --http2` from the same laptop gets APNs' own `403 {"reason":"MissingProviderToken"}`). Whether Cloudflare's edge reaches APNs over HTTP/2 is the first thing to check once deployed with the key: a Turn to a registered Radio logs `push: APNs 0 <error>` if it can't. If it can't, the fallback is a small HTTP/2 relay elsewhere that takes the same request; only the URL in `src/apns.ts` changes, behind the `ApnsSender` seam.
### Hearing a Turn from its start (#314, RFC 0005)

As the protocol's "Hearing a Turn from Its Start" sets out, so a Radio woken by a push misses nothing. The Channel's object keeps one Turn per Channel, in memory only (a restart or hibernation loses it): from `granted`, a copy of each Frame it forwards, at most 3,000 (`KEPT_FRAMES`), until 10 s after the Turn's `end` (`KEEP_AFTER_END_MS`). A new `granted` drops the last Turn's at once. A join by reference with `replay=1` (inside the signed query) gets `joined`, `transcripts`, any `paused`, then `{"t":"replay","who","name","spurt","frames"}` and the kept Frames, all sent with no `await` between them, so no live Frame lands in between and none is doubled or skipped. An ended Turn's `replay` carries `ended` (its `end` reason) and no `end` follows; with nothing kept it is `{"t":"replay","frames":0}`. `replay` with any value other than `1` is 400 before the upgrade; the join by name ignores it. The Floor doesn't change: the late Member is a listener. `test/replay.test.mjs` tests it, and the smoke checks join 1 s into a real 3 s Turn.

## Pairing a Radio (#206)

A Radio makes its own Ed25519 key pair, registers the public key, and shows a Pairing code. An Admin types the code in the Portal, names the Radio and ticks its Channels. [RFC 0003](../docs/rfcs/0003-radio-keys-and-pairing.md) is the contract; this is what the service does.

**`POST /radio/pair`**, signed with the Radio's key (RFC 0003, "Signing a request"), body `{"alg":"Ed25519","model":"R1"}`. It needs no token. The service checks, in order: the parameters (400), the signature (401 `Bad signature`), the clock, 5 minutes either way (401 `Clock`), the key (410 `Removed`), the nonce (401 `Replayed`), then the limits (429 `Too many` with `Retry-After`). It answers:

- `{"state":"waiting","code","expires","qr"}` for a new key, or a paired Radio left with no Channels. The same code comes back while it's live; once its ten minutes are up, the next poll gets a new one
- `{"state":"paired","name"}` once an Admin has added it with at least one Channel

Every answer on `/radio/` is JSON and carries `Date`, which the Radio sets its clock by. talk.html pairs from the site (#284), so the route has the same CORS as `/transcribe`: `OPTIONS` is 204, and every answer, refusals included, carries `Access-Control-Allow-Origin` for the site or a local page, and exposes `Date` and `Retry-After`.

**Through the identity seam.** `/radio/pair` asks `identify` who is calling, like every route. The seam hands the signed request to the pairing, which checks the parameters, the signature and the clock; the registration then does the key and the nonce. The shared token alone can't pair: without a signature it is 400.

**The limits.** At most 10 new keys an hour from one address; at most 100 keys waiting, after which a new key pushes out the one registered longest ago; at most one `/radio/pair` every 2 seconds per key. The address is kept only as a hash, and only for the hour. A waiting key is forgotten an hour after its last code ran out.

**Per Account (#334).** A new key is in no Account: it waits in the directory, with its code. An Admin adds it in the Account their Portal request is in (the `Pops-Account` header, or their one Account), and the directory then has the key in that Account, which keeps the Radio's name and Channels. From then on the key reaches that Account only: a signed request is checked against the directory first (a key in no Account, waiting or unknown, is 403 `Not paired`), then against its Account's register (410 `Removed`, 401 `Replayed`). Its Channel names are that Account's, so another Account's Channel is to it as a Channel in no Account. Radios paired in today's Account before the directory existed are put in it when it moves in.

**The Admin's side**, behind Cloudflare Access like the Channels (and under `/admin/radios` by the local-only rule), for an Owner or an Admin:

| Request | Does |
|---|---|
| `GET /portal/api/radios` | `{"list": [Radio, …]}`: the paired Radios, by name |
| `GET /portal/api/radios/code/<code>` | What a live code belongs to: `{"model", "name", "registered"}`. `name` is set for a paired Radio left with no Channels |
| `POST /portal/api/radios` `{"code", "name", "channels": [ref, …]}` | 201 and the Radio. 404 for a wrong, expired or used code; 400 for a code with a character outside the alphabet, a bad name, or Channels that are empty, repeated, unknown or archived; 409 if another Radio has the name |
| `DELETE /portal/api/radios/<ref>` | 204. The Radio's key is refused with 410 from then on, for good, and its connections on every Channel in use are closed (#280), so it reconnects, meets the 410 and goes back to its pairing screen |
| `PATCH /portal/api/radios/<ref>` `{"name"}` | Renames it (#280): its Member name from its next join. 200 and the Radio; 400 for a bad name, 409 if another Radio in the Account has it |
| `PATCH /portal/api/radios/<ref>` `{"channels": [ref, …]}` | Sets the Channels it is on (#280). 200 and the Radio; 400 for Channels repeated, unknown or archived. None is allowed: the Radio then shows a Pairing code again |
| `GET /portal/api/channels/<ref>/members` | `{"list": [{"ref", "name", "model", "on"}, …]}`: the paired Radios with the Channel, by name, `on` if on it now (#280) |
| `PUT` / `DELETE /portal/api/channels/<ref>/members/<radio ref>` | Adds the Radio to the Channel, or takes it off (#280): the same change as setting its Channels. 200 and the Radio; 404 for no such Channel or Radio; 400 to add it to an archived Channel |
| `POST /portal/api/radios/forget-waiting` | `{"forgot": n}`: forgets every key still waiting for an Admin. Waiting keys are in no Account, so this is the directory's whole list |

A Radio is `{"ref", "name", "model", "channels": [{"ref", "name"}, …], "addedBy", "addedAt"}`. A code may be typed in either case, with spaces or hyphens anywhere. Claiming a code ends it. Claiming the code of a paired Radio with no Channels updates that Radio rather than adding another.

**An Admin's changes (#280).** A Radio's Channels are kept in the Account's order, which is the order on the Radio (RFC 0004, "The order"), so the Portal shows them as the Radio has them. An archived Channel a Radio was on stays on it through an edit, for when it is brought back. Each change writes one entry in the record of changes, in the same Account call: `renamed Radio` (with `from`) and `changed Radio Channels` (with `order`, the names of the Channels in use it is now on), beside #206's `added Radio` and `removed Radio`. A refused change, or one that changes nothing, writes none and tells the Radio nothing. Every change goes through `changed()`, so the Radio hears `{"t":"channels"}`, the Channel it was taken off included.

**Channels and Radios.** A Radio's Channels are references into the register. An archived Channel is off every Radio: it drops out of the Radio's list, and a Radio left with none waits for an Admin again. A deleted Channel is taken off every Radio for good.

**For the tickets that build on this.** `pairing(env)` in `src/radio.ts` is the real check for #207's signed routes: all five of RFC 0003's steps, giving #207's PairedRadio (`{ref, key, name, channels}`) or the refusal (403 `Not paired`, 410 `Removed`, 401 `Replayed`). The seam uses it for every route, so a paired Radio can already join by name with its own key. `/transcribe` doesn't hand the seam its body yet, so a signed Turn is refused (#207). `Account.radioStore()` gives whole Radio records (`byRef`, `byName`, `save`, `paired`); saving a record as `removed` refuses its key with 410.

**Not yet.** The shared token still lets any Radio join by name.

**Try it with a laptop Radio.** `node test/pair-radio.mjs` registers a new key and prints its code. Add it in the Portal, and it prints the name you gave it.

## Checked by hand with websocat (29 November 2026)

Two terminals on this laptop, both joined to channel `test` on the live service:

```
websocat 'wss://pops-api.chrisbarlow.nz/channel/test/ws?token=<token>&name=Chris'
```

What each saw:

| Step | Left (id 1) | Right (id 2) |
|---|---|---|
| Both connect | `{"t":"joined","v":1,"you":1,"members":[{"id":1,...}],"talking":null}`, then `{"t":"member","id":2,...,"present":true}` | `{"t":"joined","v":1,"you":2,"members":[{"id":1,...},{"id":2,...}],"talking":null}` |
| Left types `{"t":"floor"}` | `{"t":"granted"}` | `{"t":"talking","who":1}` |
| 1.5 s with no audio | `{"t":"end","who":1,"reason":"silence"}` | the same |
| Right types `{"t":"floor"}` | `{"t":"talking","who":2}` | `{"t":"granted"}` |
| 1.5 s with no audio | `{"t":"end","who":2,"reason":"silence"}` | the same |
| Ctrl+C on the right | `{"t":"member","id":2,...,"present":false}` | closed |

All of it matches [protocol v0.1](../docs/protocol.md). Right got `granted`, not `denied`, because left's turn had already ended on silence. With no audio, a turn lasts only 1.5 s, which is too quick to see `denied` by hand. `test/smoke.mjs` checks that case.

`websocat` is in Arch's `extra` repository (`sudo pacman -S websocat`, version 1.14.1). If it says `WebSocketError: I/O failure` straight away, the name didn't resolve or the token was wrong. A 401 shows as a failed connection, with no status code.

## Transcripts: `POST /transcribe` (#52, #104)

A Worker route apart from the Channel's Durable Object, which still never reads audio. A client sends it one finished Turn as a 16 kHz mono 16-bit WAV. It answers `{"text": …}` from Workers AI Whisper (`@cf/openai/whisper-large-v3-turbo`).

**Shared Transcripts (#104),** as the protocol's [Transcripts](../docs/protocol.md#transcripts) section sets out: the Talker sends its own Turn with `&channel=<channel>&who=<its id>&spurt=<spurt>`. The words are made once, and if `who` is a Member of that Channel, the Channel's Durable Object sends `{"t":"transcript","who","name","spurt","text","at"}` to every Member, the Talker included, and keeps it (see [Kept Transcripts](#kept-transcripts-119)). The POST is answered with `{"text": …}` either way. A bad `channel` (the Channel route's rule) or a `who` or `spurt` that isn't a whole number from 0 to 65535 is 400. Without `channel`, nothing is sent.

**`FAKE_TRANSCRIPT`, for `wrangler dev --local` only.** Local runs and CI have no Workers AI, so when this var is set its value is every Turn's words and Whisper isn't called. Pass it with `--var "FAKE_TRANSCRIPT:Dinner's at six"` (CI does), or a line in `.dev.vars`. Never put it in `wrangler.jsonc` or on the deployed service.

```
curl -X POST --data-binary @turn.wav -H 'Content-Type: audio/wav' "http://127.0.0.1:8787/transcribe?token=$TOKEN"
curl -X POST --data-binary @turn.wav -H 'Content-Type: audio/wav' "http://127.0.0.1:8787/transcribe?token=$TOKEN&channel=family&who=1&spurt=12"
```

- **Token:** the same check as the Channel route, in `src/token.ts` (`TEMPORARY(hack day):`). A wrong token is 401.
- **Other answers:** 400 if the body isn't a WAV or a parameter is bad, 409 while the Channel is Private (below), 413 over 60 s of audio, 405 for anything but POST and OPTIONS, and 502 if Whisper fails.
- **CORS** allows `https://popsradio.chrisbarlow.nz`, and `localhost` or `127.0.0.1` on any port for testing.
- **Workers AI runs on Cloudflare even under `wrangler dev`,** so a local check makes real, small calls on the account. The binding is `"ai"` in `wrangler.jsonc`.
- **The contract** is checked by `talk/talk-transcribe.test.mjs`: from the repo root, `BASE=http://127.0.0.1:8787 node --test talk/talk-transcribe.test.mjs`. Add `WAV=<file>` for one real Whisper call.

### No speech, no Transcript (#164)

Given a Turn with no speech in it (a click, a breath, room hum, silence), Whisper makes up a stock phrase such as "Thank you." or "You". `src/words.ts` keeps those out, using what #169 measured on the Turns in `test/fixtures/turns/`:

- **A very short or near-silent Turn isn't sent to the model** (#171): under 0.25 s of speech by level, or a peak under -30 dBFS, as `src/turn-level.ts` measures it. That skips 13 of the 14 noise Turns measured, and no speech Turn. A WAV that can't be measured (not 16-bit mono PCM) still goes to the model.
- **The model is asked with `vad_filter: true`,** its voice-activity filter. It empties every noise Turn measured.
- **If the filter empties a loud Turn with enough speech in it** (peak at least -10 dBFS and at least 0.3 s of speech by level, as `src/turn-level.ts` measures it), the model is asked again without the filter. The filter dropped one loud, clear "Chris?" through an R1's mic. No noise Turn measured was that loud for that long.
- **The model's `no_speech_prob` isn't used:** Workers AI gives 0 for every segment, speech or noise.
- **A Turn with no words left** is answered `{"text": ""}`. Nothing is sent to the Channel and nothing is kept.

`FAKE_TRANSCRIPT` stands in for all of this, as before: under `wrangler dev --local` every Turn gets its words, silence included, since the smoke checks and the web tests send silent Turns. So the gate and the filter are tested by `test/no-speech.test.mjs`, not by the smoke checks.

## Kept Transcripts (#119)

The Channel keeps every Transcript it sends, words only and with no limit, as the protocol's [Transcripts](../docs/protocol.md#transcripts) section sets out (decided on #117). Nothing clears them yet: that comes with the Portal.

- **An entry** is `{"who","name","spurt","text","at"}`: a `transcript` without its `t`. `name` is the Talker's name at the time. `at` is when the Turn ended, in ms since 1970.
- **On join,** straight after `joined`, the Channel sends `{"t":"transcripts","list":[…]}`: the last 20, oldest first, or an empty list.
- **`GET /transcripts?token=<token>&channel=<channel>&before=<at>`** answers `{"list":[…]}`: up to 20 that ended before `before`, oldest first. To page back, pass the `at` of the oldest entry you have. An empty list means there are no more. `before` must be given: a time later than now, such as `9999999999999`, gives the last 20.
- **Answers:** 200, 401 for a wrong token, 400 for a missing or bad `channel` or `before` (a whole number in plain digits), and 405 for anything but GET and OPTIONS. CORS is the same as `/transcribe`.
- **They are kept in the Durable Object's storage,** one record per Turn under the key `transcript:<at, zero-padded to 16 digits>`. A new Turn adds one record and rewrites none, and the keys sort by time, so each list is one read of at most 20 records. They stay after everyone goes off the Channel, and after Cloudflare evicts the object.
- **`at` comes from the Channel's own clock.** It notes when each Turn ends and which `spurt` its Frames carried, and uses that time when the words for that Member and `spurt` arrive. Words for a Turn it didn't see end are timed as they arrive. If that time is already taken, it uses the next free millisecond, so `at` is always unique within a Channel.
- **Nothing is kept while the Channel is Private,** or for a `who` that isn't on the Channel: only what is sent is kept.

```
curl "http://127.0.0.1:8787/transcripts?token=$TOKEN&channel=family&before=9999999999999"
```

## Private (#123)

Each Channel has one mode, Transcribe or Private, as the protocol's [Private](../docs/protocol.md#private) section sets out. It starts as Transcribe.

- **Flipping it:** any Member on the Channel sends `{"t":"private","on":true}` (or `false`). The Channel keeps the mode and sends `{"t":"private","on":…,"who":…,"name":…}` to every Member, the one who flipped it included. An `on` that isn't `true` or `false` is ignored. So is one that asks for the mode the Channel is already in: nothing changed, so nobody is told.
- **`joined`** carries `"private":true|false`.
- **It is kept in the Durable Object's storage** (the key `private`), and nowhere else. So it stays after everyone goes off the Channel, and after Cloudflare evicts the object.
- **While Private, `/transcribe` with that `channel` answers 409.** It checks before Whisper is called, so no words are made. It checks again before sending, so a Turn whose mode flipped while Whisper was working is also 409 and sent to nobody. Without `channel` it answers with the words as before, since there is no Channel to ask.
