# Hack Day Action Plan

Nov 14, 2026 · @Chris Barlow

## Summary

**The goal for Friday 4 December: the two R1s talking to each other with our own app.** Hold to talk on one, hear it on the other, through our channel service. Nothing more is required.

That fits in one day only if the slow, risky setup is done beforehand. So the next three weeks bring forward everything that isn't the app itself:

- **Reflash and root both R1s before the day,** at a bench night. It is the riskiest step, and it involves waiting on tools, so it should not eat the hack day.
- **Get a fallback working on the same night.** Zello on both flashed R1s means they are already talking, whatever happens on the day.
- **Have the service running and an app skeleton installed** before the day, so the day is spent on audio and the button, not setup.
- **Bring your own network:** a 2.4 GHz phone hotspot, because venue Wi-Fi with a sign-in page will not work.

> **Update, 29 November.** The plan is now in three parts, matching the README:
>
> - **Stage 1a, done 28 November:** tasks 2 and 3 (both R1s ready, Zello fallback) and task 4 (protocol v0.1 draft).
> - **Stage 1b, done 29 November:** the backend and the app skeleton. Task 5 (Cloudflare and Wrangler), task 6 (channel service v0, deployed and checked from the laptop) and task 7 (the app skeleton on both R1s, which was brought forward from the day).
> - **Stage 1c, the day:** real audio. Task 8 (the dry run over the phone hotspot), then capture, playback, the chirp and roger beep, and the delay measurement. The side button already works as push-to-talk in our app, so that "Should" is done. Zello stays the fallback.

> **Update, 3 December: the register replaces the timetable.** From the [Team Sync on 2 December](Popsradio%20%E2%80%93%202026_12_02%2014_14%20NZDT%20%E2%80%93%20Notes%20by%20Gemini.md) and a grilling session the night before:
>
> - **Richard joins remotely,** from about 10:40 until just before 3:00, without an R1. The side button he would have taken is already done.
> - **The work is the repo's [GitHub issues](https://github.com/cgbarlow/popsradio/issues).** Both of us point a coding agent at the same register, and the agents claim issues and report on them there. The rules are in [`AGENTS.md`](../AGENTS.md) and the words in [`CONTEXT.md`](../CONTEXT.md). Who takes which lane is decided together when Richard arrives.
> - **A new Should: a browser Radio,** `talk.html` on the site, so someone offsite can talk with an R1 over the web.
> - **The Coulds are now** Opus, the wheel changing Channel, and a Transcript of each Turn on `talk.html`. LTE is out of the day.
> - **Side quests,** as `human` issues: a 3D-printed face for a top-down photo, and an old Kindle showing the site in a frame.
>
> The timetable in "The day" below is kept as a record; the register replaces it.

Deliberately left out of the day: the ESP32 radio, end-to-end encryption, kiosk lock-down, automatic updates, key-pair sign-in and the family app. They all come later, as planned in the R1 doc and service design.

This is a plan, not sourced research. Effort figures are my estimates.

## What the day must prove

| Tier | Outcome |
|---|---|
| Must | Two R1s running our app. Hold an on-screen button on one, and the other plays it, through the channel service on Wi-Fi |
| Should | The side button works as push-to-talk (done 29 November). One talker at a time, with a busy tone. Chirp and roger beep. Mouth-to-ear delay measured. A browser Radio, `talk.html`, talks with an R1 from offsite |
| Could | Opus in place of raw audio. The wheel changes channel. A Transcript of each Turn on `talk.html`. ~~A try on LTE~~ (out of the day, 3 December) |

**The fallback:** if the app isn't working by the afternoon, Zello from the bench night is the demo, and what we learned is the result.

**Shortcuts for the day.** These are allowed on the day only, and each is marked in the code as temporary:

- **Raw 16 kHz audio** rather than Opus. That is 256 kbit/s, which is fine on Wi-Fi. Opus is a stretch goal.
- **TLS only, no sealing.** The WebSocket's TLS protects the audio in transit, but the service can hear it. End-to-end sealing comes after the day.
- **A shared test token** in place of key-pair sign-in.
- **An on-screen button first.** The side button needs root, so it is a "Should".

## Before the day

### Week 1: 14 to 22 November

| # | Task | Owner | Effort |
|---|---|---|---|
| 1 | **Brief your teammate.** Share the repo and this plan, and ask whether they can make the bench night | Chris | 30 minutes |
| 2 | **Bench night**, following the [R1 Flashing Runbook](R1%20Flashing%20Runbook.md). On Chris's Omarchy laptop (Arch Linux), not the Mac mini: adb, fastboot and [mtkclient](https://github.com/bkerler/mtkclient), with the R1 plugged straight in. Back up each R1, nvram and the preloader included, and label the backups. Unlock, flash the LineageOS GSI and root with Magisk. Then run `getevent -lt` and press everything, and write down the real scancodes. **Done for both R1s:** R1 "A" on 25 November, R1 "B" on 28 November. Rooted LineageOS 21, with the side button sending F9. The scancodes are in the runbook | Chris and teammate | 1 evening each |
| 3 | **Zello smoke test** on the same night. Install it on both R1s and talk over Wi-Fi, then over LTE if there is a SIM. Note how loud they are and roughly how much delay there is. **The R1s are now talking:** this is the guaranteed fallback. **Done 28 November** over Wi-Fi: both ways, with the side button as the talk button, about 0.5 s delay. LTE not tried yet. See the [Zello smoke test](R1%20Zello%20Smoke%20Test.md) | Chris and teammate | 30 minutes |
| 4 | **Protocol spec v0.1** in `docs/protocol.md`, kept short. The WebSocket messages (join, floor request, granted, denied, talking, end) and the binary audio frame with its header (channel, sender, sequence, codec). Pick the cipher for later too: XChaCha20-Poly1305, as the service design says. **Drafted 20 November** as v0.1 | Chris | 1 evening |
| 5 | **Cloudflare account and Wrangler** installed **Stage 1b: before the day. Done 29 November:** Wrangler 4.169.0 in `service/`, logged in to the Cloudflare account. See [`service/README.md`](../service/README.md) | Chris | 30 minutes |

### Week 2: 23 to 29 November

| # | Task | Owner | Effort |
|---|---|---|---|
| 6 | **Channel service v0.** One Worker and one Durable Object per channel: join, fan out binary frames unchanged, floor control, "who is talking", and a shared test token. Deploy it. Check it with `websocat` or a small script from the laptop **Stage 1b: before the day. Done 29 November:** live at `wss://pops-api.chrisbarlow.nz/channel/<channel>/ws`, and passes all 37 checks of `service/test/smoke.mjs` there. Also checked by hand with `websocat` from two terminals (presence, floor, silence, leave), as this task asked. See [`service/README.md`](../service/README.md). | Chris | 2 evenings |
| 7 | **App skeleton on both R1s.** A Kotlin project that installs on the flashed R1, shows one big state word and an on-screen talk button, and opens the WebSocket to the service. No audio yet **Done 29 November, before the day (brought forward into Stage 1b):** the [R1 app](../android/README.md) is on both R1s. It shows the state word, talks with the on-screen button **and the side button (F9)**, and sends silent frames while talking. R1 to R1 through `pops-api.chrisbarlow.nz` works. It also has a two-button home screen (Pop's Radio, Zello) | Chris | 1 to 2 evenings |

### Week 3: 30 November to 3 December

| # | Task | Owner | Effort |
|---|---|---|---|
| 8 | **Dry run.** Both R1s join the deployed service over the phone hotspot and show each other's join and leave **Stage 1c: on the day.** Half done: on 29 November both R1s joined the live service over home Wi-Fi and saw each other join and leave. The phone hotspot is still to try. | Chris | 1 hour |
| 9 | **Pack.** Android Studio and adb on both laptops, with the R1s authorised for adb. Hotspot tested at 2.4 GHz. Both R1s charged, with cables. Bench night notes and scancodes in the repo | Both | 1 hour |
| 10 | **Push everything,** and give your teammate write access to the repo | Chris | 10 minutes |

**The critical path** is the bench night (2), because a stuck unlock needs time to sort out. Do it this week. Then the spec (4) → service (6) → app skeleton (7) → dry run (8). The rest can slip a few days.

## The day: Friday 4 December

The hack day page could not be read from this session, so times are counted from the start of the day, assuming about seven working hours.

**Using your teammate's ESP32 experience.** The R1s are Android, but most of the hard parts are low level, and that is where an embedded developer pays off:

- **The side button.** Remap scancode 116 in a key layout file, or write the small root daemon that reads the input device. The R1 doc covers both.
- **Audio timing.** Buffer sizes, the 20 ms framing, why playback stutters, and measuring delay.
- **Debugging on the device:** `adb logcat`, `getevent`, and reading the service's frames byte by byte.

You take the app's audio path, the service and integration. Pair up whenever one of you is stuck.

| Time | Teammate | Chris | Together |
|---|---|---|---|
| 0:00 to 0:30 | Check both R1s, adb and the hotspot | Service health check; skeleton app on both R1s | Agree the tiers |
| 0:30 to 2:30 | **Side button:** try the key layout remap first; if it fails, the root daemon. Report presses to the app | **Audio:** capture 16 kHz on button down, send 20 ms frames, play what arrives | |
| 2:30 to 3:00 | Break | Break | |
| 3:00 to 4:30 | Help with stutter and buffering on the receiving side | Fix the service's floor control and fan-out | **Must reached:** one R1 talks, the other hears |
| 4:30 to 6:00 | Wire the side button in place of the on-screen one | Busy tone, chirp and roger beep | **Measure delay:** film a clap heard on both R1s with one phone and count the frames |
| 6:00 to 6:30 | Stretch: Opus, LTE, or the wheel | Write findings in `docs/measurements.md` | |
| 6:30 to 7:00 | Demo | Demo, then push | List what's next |

**Rules for the day.**

- **If the spec is wrong, fix it in the repo first,** then the code.
- **Fall back, don't stall.** If the deployed service misbehaves, run it on the laptop with `wrangler dev`, with both R1s on the laptop's hotspot. If the app isn't working by 4:30, demo Zello and spend the rest of the day writing down what was learned.
- **Write measurements down as they happen.**

**If your teammate brings an ESP32 with a mic and amp they already own,** an unmodified xiaozhi-esp32 flash gives a quick loudness comparison with the R1. It is optional, and nothing gets integrated on the day.

## Risks to the day

| Risk | Mitigation |
|---|---|
| An R1 won't unlock or flash | Done in week 1, with time to sort it out; the mtkclient route is in the R1 doc |
| mtkclient won't see the R1 | Start mtk first, then power the R1 up with nothing pressed, plugged straight into the laptop. Unload `cdc_acm` if it holds the R1. See the [runbook](R1%20Flashing%20Runbook.md#the-one-thing-to-know-first). Your teammate's laptop is a second Linux machine |
| Venue Wi-Fi has a sign-in page | Own 2.4 GHz hotspot |
| Service not ready | `wrangler dev` on the laptop |
| Side button remap fails | On-screen button; the side button is only a "Should" |
| The app isn't finished | Zello from the bench night is the demo |

## After the day

From the [council review](../.campaign/council-report.md), in order:

1. **Replace the shortcuts:** Opus, end-to-end sealing to the spec, and key-pair sign-in.
2. **Lock the R1s down** as Device Owner with kiosk mode, ready for Pop.
3. **Write a one-page Pop trial plan.** Before that, sit with him in front of the [site's simulator](https://popsradio.chrisbarlow.nz/) on a tablet, which can happen any time.
4. **Sweep the docs for drift** and **soften the public promises** ("NZ$0 Subscription, ever", "for life") until the legal review.
5. **Breadboard an ESP32 with your teammate,** once the R1s work. The [Stage 2 doc](Walkie-Talkie%20Beyond%20the%20R1%20Minimum%20Hardware.md) has the parts list.
