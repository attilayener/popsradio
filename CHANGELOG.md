# Changelog

What Pop's Radio could do, and when. One entry for each day something changed for a person using or building it, newest first. Dates are New Zealand time.

This is the short version. Every pull request, with pictures, is in the [changes view](https://popsradio.chrisbarlow.nz/tools/changes.html), and where the project stands now is in the [README](README.md#where-its-at).

**Keeping it:** when a pull request changes what a Radio, the service or the site can do, or finishes a stage, add a line under today's date in the same pull request. Say what someone can now do, not what the code does. Fixes, refactors and review changes don't go here.

## 4 December 2026: hack day

Stage 1c is done: the two R1s talk through our own app.

- **Real audio between R1s.** The R1 app captures the microphone, with Pre-roll so the first word isn't lost, plays the Talker, and makes the Radio sounds. Chris checked it with the R1s in different rooms, and over a phone hotspot: speech is clear both ways and the delay feels about half a second. The measured delay is still to come (#47).
- **The browser Radio talks with the R1s,** with the same audio, sounds and Transcripts.
- **An ESP32 puck is a Radio.** A Waveshare ESP32-S3 board with a round touch screen talks and listens on a Channel with the others ([video](images/hack-day/hack-day-video1.mp4)). Its microphone and speaker code is still in review (#141).
- **Transcripts.** The service writes each Turn's words and sends them to every Radio on the Channel. It keeps the last 20 for a Radio coming on. Very short or near-silent Turns get none.
- **Private.** Any Member can turn a Channel Private, and no Turn is transcribed while it is.
- **One look for every Radio.** The same words, colours and sounds on the R1, the browser and the puck, in [client behaviour](docs/client-behaviour.md).
- **The protocol is Overline.** The spec is now an Internet-Draft, and changes to it go through [RFCs](docs/rfcs/README.md). The first two were accepted and folded in: Radios offer the `overline.v1` subprotocol, and Opus is codec 1.
- **Opus.** The R1 and the browser play Opus, and send it behind a switch that is off by default.
- **On the R1:** the screen dims and sleeps while the Radio stays on the Channel, a panel shows who's on, and Transcripts scroll back by touch.
- **The Portal is planned:** an Account's Channels and pairing a Radio, in place of the shared test token (#200).
- **[The film](images/hack-day/pops-radio-film.mp4):** 93 seconds of the day.

## 3 December 2026

- **A browser is a Radio.** [talk.html](https://popsradio.chrisbarlow.nz/talk.html) joins a Channel, shows who's on, and takes the Floor.
- **Ready for two people and two agents.** The working rules ([AGENTS.md](AGENTS.md)), the glossary ([CONTEXT.md](CONTEXT.md)), and the hack day's work as issues under one spec (#61).

## 29 November 2026

Stage 1b is done.

- **The Channel service is live** at `pops-api.chrisbarlow.nz`: joining a Channel and taking turns.
- **Our app is on both R1s.** They take turns through the service with the side button. No audio yet.
- **On the site:** a ham radio card, and two aerial sockets on the back of the radio.

## 28 November 2026

Stage 1a is done.

- **Both R1s are ready:** reflashed, rooted, and the side button remapped as push-to-talk, following the [runbook](docs/R1%20Flashing%20Runbook.md).
- **The fallback works.** Both R1s talk over Wi-Fi through Zello, with about half a second of delay ([smoke test](docs/R1%20Zello%20Smoke%20Test.md)).

## 25 November 2026

- **The first R1 is reflashed and rooted,** and the steps are written down as the runbook.

## 20 November 2026

- **Protocol spec v0.1,** as a draft for both of us to agree.

## 14 to 16 November 2026

- **The project site** is up at [popsradio.chrisbarlow.nz](https://popsradio.chrisbarlow.nz/), with a simulator and open channel mode.
- **Free for non-commercial use,** with a licence needed to sell.
- **Research reports:** running without a central relay, the New Zealand market, similar products, and the custom board's costs.
- **The hack day plan** for 4 December.
- **The design is locked on 16 November:** the platform radio with three knobs, the custom board with plug-in cards, and the always-on mesh ([Design Decisions](docs/Design%20Decisions.md)).
