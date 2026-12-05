# Pop's Radio for iOS

The native iOS Radio (spec #293). Two parts:

| Folder | What it is | Where it runs |
|---|---|---|
| `PopsRadioKit/` | A Swift package with the Radio's logic: the wire, the Floor, playout, signing. No UIKit or AVFoundation, so it builds anywhere Swift does | Linux or macOS: `swift test` |
| `App/` + `project.yml` | The SwiftUI app, "Pop's Radio" (`nz.chrisbarlow.popsradio`, iOS 17 and later), which draws PopsRadioKit and drives the microphone and loudspeaker | macOS with Xcode only |

The decisions behind this shape are on #294: foreground first, structured so Apple's Push to Talk framework plugs in later; pure Swift in the package; XcodeGen rather than a checked-in `.xcodeproj`.

## There's no Mac in the usual setup

This project is worked on from Linux. **CI is the iOS build**: [`.github/workflows/ios.yml`](../.github/workflows/ios.yml) runs on every pull request that touches `ios/` or the workflow, and on pushes to `main`:

- **PopsRadioKit on Linux**: `swift test` in the `swift:6.4-noble` container.
- **App on the iOS simulator** (`macos-15`): `swift test` for the package again, then XcodeGen, `xcodebuild test` on an iPhone simulator, and a screenshot of the app. The screenshot and the test log are the run's `ios-simulator` artifact.

So an agent changes `App/` blind and reads the result off CI. Keep logic in PopsRadioKit, where it can be tested locally.

## PopsRadioKit on Linux

Install Swift 6 from [swift.org](https://www.swift.org/install/linux/) (for example with `swiftly`, or by unpacking the Ubuntu 24.04 tarball and putting its `usr/bin` on `PATH`), then:

```sh
cd ios/PopsRadioKit
swift test
```

On Arch (Omarchy), the Ubuntu 24.04 tarball looks for `libncurses.so.6` and `libxml2.so.2`, which Arch names differently. Link them into the toolchain's own lib folders and it works (`LD_LIBRARY_PATH` is not enough, because the build drops it):

```sh
T=/path/to/swift-6.x-RELEASE-ubuntu24.04/usr
for d in lib lib/swift/linux; do
  ln -sf /usr/lib/libncursesw.so.6 "$T/$d/libncurses.so.6"
  ln -sf /usr/lib/libxml2.so.16 "$T/$d/libxml2.so.2"
done
```

The Radio key and signed requests (#306) use CryptoKit on Apple platforms and `swift-crypto` on Linux, which has the same API: each file that needs them imports `CryptoKit` if it can, otherwise `Crypto`. The package depends on `swift-crypto` for Linux only, so the app doesn't link it. The first `swift test` fetches and builds it, which takes a few minutes.

CryptoKit's Ed25519 signatures may be randomised, unlike RFC 8032's, so the tests check the spec's signing vector by its signed text and by verifying signatures, never by comparing signature bytes. `SigningTests` prints a line starting `ED25519-REPORT` that says which this platform does.

The key itself lives in the Keychain (`App/Sources/KeychainRadioKeyStore.swift`), this device only and readable after first unlock; PopsRadioKit sees it through the `RadioKeyStore` protocol, with `InMemoryRadioKeyStore` for tests.

### Joining a real Channel from `swift test`

`LiveChannelTests` join a running Channel service through `URLSessionWebSocketTask` (#299). They skip unless three variables say where. Against a local `wrangler dev` (see [`service/README.md`](../service/README.md), with `--var ADMIN_PLACEHOLDER:on` and a Channel made through the admin API):

```sh
POPSRADIO_LIVE_BASE=http://127.0.0.1:8787 POPSRADIO_LIVE_CHANNEL=ios-299 \
POPSRADIO_LIVE_TOKEN="$(sed -n 's/^TEST_TOKEN=//p' ../../service/.dev.vars)" swift test
```

CI's macOS job does this, and fails if they skip. They pass on Linux too.

## The app, on a Mac

```sh
brew install xcodegen
cd ios
xcodegen generate              # makes PopsRadio.xcodeproj, which git ignores
open PopsRadio.xcodeproj       # or build and test from the command line:
xcodebuild test -project PopsRadio.xcodeproj -scheme PopsRadio \
  -destination 'platform=iOS Simulator,name=iPhone 16' CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM=
```

Change targets, settings and Info.plist keys in `project.yml`, never in the generated project: it is thrown away on the next `xcodegen generate`. `App/Info-Debug.plist` holds only what build settings can't say, for debug builds: App Transport Security's local-network allowance, for a local `wrangler dev` over `ws://`.

### The pairing screen

An iPhone that isn't set up for the hack day path shows its pairing screen (#307, RFC 0003): the Pairing code in large type as two groups of three, its QR code (Core Image's `CIQRCodeGenerator`, carrying the service's `qr` string, the Portal's add link) and "Ask an Admin to add this Radio". `PairingController` in PopsRadioKit does the asking: a signed `POST /radio/pair` with `{"alg":"Ed25519","model":"iPhone"}` and no token, every 5 s while the screen is in front and the app active, once straight away on coming back, no sooner than a 429's `Retry-After`, and at once with a new key after a 410. Once an Admin adds it, the screen says PAIRED and "Added as" its name, until the Channel list arrives (#308).

`LivePairingTests` pair a new key against a local `wrangler dev`, claiming its code through the local-only `/admin/radios`, with the same three variables as `LiveChannelTests`. CI's macOS job runs them, then launches the app with only `POPSRADIO_SERVICE`, screenshots the pairing screen, adds the Radio through the admin API with the code the debug build writes to stderr (`PAIRING waiting K7P2XM`), and screenshots it paired.

### The Channel list

A paired iPhone talks on the Channels an Admin gave it, in the Portal's order (#308, RFC 0004). `ChannelsController` in PopsRadioKit fetches the list with a signed `GET /radio/channels` and the last `ETag` in `If-None-Match`: on start, once paired, after a `channels` message, after a join refused with 404, after its Channel is archived or deleted under it, and hourly. It joins by reference (`/ref/<ref>/ws`, signed afresh for each try, with no `name`) the Channel it was last on while that is still listed, else the first. A rename is shown and a new order changes the picker without touching the connection; a Channel gone from the list is left for the first. An empty list, `Not paired` or `Removed` (from the list or the join) shows the pairing screen again, after `Removed` with a new key. A 429 waits for its `Retry-After`.

On the screen, swipe left or right across the state area for the next Channel or the one before, and tap the Channel's name for the whole list (#294); not while the button is held. Dots under the name show where it is in the list.

`LiveChannelListTests` pair a new key with two new Channels against a local `wrangler dev` and follow a reorder, a rename and an archive, printing `LIVE-CHANNELS` lines. CI's macOS job runs them, then adds the app itself with two Channels, follows the same changes through the debug build's `CHANNELS` lines, and screenshots the first Channel, the renamed one, the whole list (`POPSRADIO_SHOW_CHANNELS=1` opens it) and the second Channel after the first is archived.

### Settings and the token

The settings hold the hack day path: your name, the Channel name and the shared test token. With all three, the app joins that Channel by name instead of its Channel list (TEMPORARY(hack day), until #289). The token is typed once and kept in the Keychain; it is never built into the app or committed. A debug build also takes a local Channel service, such as `http://127.0.0.1:8787`; anything but this machine or the live service is ignored, since the token goes wherever it points.

A debug build also reads `POPSRADIO_NAME`, `POPSRADIO_CHANNEL`, `POPSRADIO_TOKEN` and `POPSRADIO_SERVICE` from its environment for that run, without saving them. CI passes them with `SIMCTL_CHILD_` to take the READY screenshot, with [`ci/second-member.mjs`](ci/second-member.mjs) as the second Member.

### Talking

Hold to talk (#300) is `TalkController` in PopsRadioKit: `press()` and `release()` in, with the service's messages (`heard(_:)`) and the link (`linkChanged(up:)`); `floor`, `end` and Frames out through the session, codec 1 unless settings say codec 0 (see below). The Floor itself is `Floor`, a port of `core/ptt.c`, and the Pre-roll is `PreRoll`, a port of `core/preroll.c`, both with core's test cases. The microphone is an `AudioCapture`: `MicrophoneCapture` in the app (an `AVAudioEngine` tap, resampled to 16 kHz mono 16-bit, opened at each press), a fake in `swift test`, and `ToneCapture` (a 440 Hz tone) where there's no microphone.

The app logs how long the microphone took to give its first Frame after the button went down (`Microphone: first Frame N ms after the button went down`), and each Turn it sends.

CI's simulator has no microphone, so a debug build launched with `POPSRADIO_TEST_TURN=<seconds>` takes one Turn by itself, a second after it joins, with `ToneCapture` in place of the microphone. CI records it with `service/test/recorder.mjs --opus decode`, which decodes it with ffmpeg's libopus, and checks its length and level, and `ci/second-member.mjs` counts its Frames. `LiveChannelTests` sends a tone Turn from one session to another through the same local service, and decodes it.

### Codec 1, Opus

Turns go out as codec 1 (#303, RFC 0002, docs/protocol.md "Codec 1"), and the iPhone plays both codecs whichever it sends.

- **libopus 1.5.2 is vendored** in `PopsRadioKit/Sources/COpus` as a plain C target: the portable floating-point C, no SIMD, none of 1.5's optional neural network parts. The same sources build on Linux and iOS, with no package to fetch. `Sources/COpus/README.md` says how to update it. Apple's own Opus converter isn't used: it gives no control over constant bitrate, the VoIP application, FEC or DTX.
- **`Codec1Encoder`** has RFC 0002's settings: 16 kHz mono, 20 ms, 24 kbit/s constant bitrate, `OPUS_APPLICATION_VOIP`, in-band FEC off with 0% expected loss, DTX off. So every packet is 60 bytes, a 68-byte Frame. `COpusControl` wraps `opus_encoder_ctl`, which Swift can't call because it's variadic.
- **Sending:** `TalkController` makes a fresh encoder at each `floor`. The Pre-roll holds encoded Frames and is thrown away with the encoder on `denied`. If no encoder can be made, that Turn goes as codec 0. It logs `Sending codec 1 (Opus)` at each join, and `Turn sent: … codec 1` after each Turn.
- **The setting:** "Send Opus" in the settings sheet, on by default, switches to codec 0 from the next Turn. A debug build also takes `POPSRADIO_CODEC=0` or `1` from its environment.
- **Playing:** `HeardFrames`, on the session's queue, makes every heard Frame into 16 kHz PCM for the playout. It uses a fresh `Codec1Decoder` for each Turn (a new `sender` or `spurt`). A Frame the decoder rejects is dropped. Each missing `seq` before a codec 1 Frame gets 20 ms of libopus's packet loss concealment, up to 100 ms; past that, the playout plays the gap as silence. A codec 1 Turn's log line adds `codec 1, N concealed`.

CI sends a codec 1 Turn with `service/test/opus-talker.mjs --drop 10,11` and checks the app played it with `0 gaps` and `2 concealed`.

### Transcripts

Each Turn's words (#304) are `TranscriptsController` in PopsRadioKit. `TalkController.onTurn` hands over this Radio's own Turn as it was sent, Pre-roll included, when it ends, as the 16 kHz PCM it captured whichever codec the Frames went in (#303); `OwnTurn.wav` makes it a 16 kHz mono 16-bit WAV, cut at 62 s; and `turnEnded(_:)` POSTs it to `/transcribe` once, inside a `beginBackgroundTask` (`App/Sources/BackgroundWork.swift`). It isn't sent if the Channel was Private at any moment since the press (see Private, below) or while the Account's Transcripts are paused, and a refused Turn is never sent again. `TranscriptsService` makes the requests: by Channel name with the token for now, or by reference and signed through `ServiceSigner`, which is the same call with the other initialiser (#308).

The controller keeps the list oldest first (#408): oldest at the top, newest at the bottom. A `transcripts` message on joining replaces it, each `transcript` goes at the bottom, and `loadOlder()`, when the list is scrolled to its top, fetches older ones in above with `GET /transcripts?before=` until it gets an empty list. `lines(timeZone:)` is what the screen draws: the Transcripts, then the paused line below the newest. `TranscriptsScroll` says where the list scrolls when its lines change: to a new line at the bottom while the person is at the bottom (not if they've scrolled up to read), to the bottom for a new list, and nowhere for older ones coming in at the top, so the screen doesn't jump. It also keeps the paused state: `paused` and a 429 `Transcripts paused` set it; `paused` off, every `joined`, and reaching `resumes` by the service's clock clear it. `SaidAt` formats the times ("7:51", "Yesterday 7:51", "Tue 3 Dec 7:51") and the "Transcripts paused until 13:00" line in the phone's time zone, as the R1 and talk.html do.

`LiveTranscriptsTests` sends a tone Turn through a local `wrangler dev` started with `--var "FAKE_TRANSCRIPT:Dinner's at six"`, and checks that both Members get its `transcript`. Set `POPSRADIO_LIVE_TRANSCRIPT` to those words to check the text too. CI does both. CI then checks that the app's own test Turn comes back with those words and shows on screen. It also sets the Account's quota to 0 to screenshot the paused line.

### Private

The Channel's mode (#305) is `ChannelMode` in PopsRadioKit, kept by `TranscriptsController` from `joined` and `private`. `TalkController.onTurnStarted` fires when a press sends `floor`, and from then to the Turn's end any moment of Private marks the Turn, so `turnEnded(_:)` never POSTs it, even if the Channel is back in Transcribe by then. A 409 from `/transcribe` is quiet. On screen, the Private chip sits beside Settings ("Private: off" with an open padlock, or "Private: on" filled with a closed one); a tap sends `{"t":"private","on":…}` and the chip changes when the service's `private` comes back. Each flip shows "Bob turned Private on" or "Bob turned transcripts back on" for 5 s and plays `Chime` (falling for Private, rising for Transcribe) through `Playback.play`.

CI turns Private on as a scripted Member ([`ci/flip-private.mjs`](ci/flip-private.mjs)), checks that the app's next test Turn goes out but isn't POSTed, then has the app tap its own chip (`POPSRADIO_TEST_TAP_PRIVATE`) and screenshots both chip states.

## What needs a person

- **A Mac**, to run the app in Xcode or a simulator by hand.
- **An iPhone**, to hear real audio and try the talk button: the real microphone, its start-up time, the echo cancelling and the speaker are only on a device. Running on an iPhone needs signing, which is #309; TestFlight goes to family testers by email (#294).
