# Pop's Radio R1 app

The app for the flashed Rabbit R1s. It talks to the [channel service](../service) using [protocol v0.1](../docs/protocol.md). This is the skeleton from task 7 of the [Hack Day plan](../docs/Hack%20Day%20Action%20Plan.md), built and installed on both R1s on 29 November 2026. On the hack day it gained real audio: microphone capture with Pre-roll, and playback.

## What it does

- **The radio screen** (`MainActivity`) shows one big state word, with the colours from the protocol doc's "What clients show and play" table:
  - grey **READY**
  - red **TALKING**
  - green **LISTENING** and who's talking
  - amber **WAIT** and **NOT CONNECTED**

  Under it are the channel and the members.
- **Talking:** hold the **side button** (F9, from our [Magisk module](../tools/r1/magisk-module-ptt)) or the on-screen **HOLD TO TALK**. That sends `floor`, and the microphone's Frames go out once `granted` until release, then `end`. Frames keep coming while the button is held, quiet or not, because the service ends a turn after 1.5 s with no frames.
- **Listening:** plays the Talker's voice, and shows their name and counts their frames.
- **The audio seam** (`AudioSeam.kt`, #63). The Channel client (`ChannelClient`) has no audio code. While the Talker holds the Floor it sends whatever a **Frame source** gives it every 20 ms, and it hands each heard Frame's audio, with its header, to a **Frame sink**. The source starts when the button goes down, so Pre-roll can live in it. `TurnSender` holds the Talker's side of a Turn (Pre-roll out from `seq` 0 on `granted`, thrown away on `denied`, sent then `end` if the button comes up before `granted`), and `FrameHeader` the 8-byte header. Both are plain Kotlin with JVM tests: `./gradlew testR1DebugUnitTest testPhoneDebugUnitTest`.

- **Playback** (`PlaybackSink`, `Playout`, #43). Each heard Turn plays on the **media stream**, whose volume the home screen pins on every R1, so both R1s play at the same loudness. A Turn starts 80 ms after its first Frame arrives, gaps in `seq` play as silence, and a new `sender` or `spurt` is a new Turn, played once the one before has drained. If the network stalls, it plays silence and waits for the late Frame rather than skipping it, because Frames arrive in order over one WebSocket. After `end`, it plays out what's left and stops the AudioTrack. Each Turn's counts go to logcat: `adb logcat -s PopsPlayback` gives lines like `Turn played: 150 Frames, 0 gaps, 0 stalls, 0 underruns`.

- **Capture** (`MicSource`, `PreRollBuffer`, #44). The microphone sends 16 kHz mono 16-bit Frames of 320 samples (20 ms) in place of silent Frames. It opens with the radio screen, because opening it takes about 200 ms on the R1, longer than `granted` takes to arrive. Audio is kept only from button down to button up (the first kept Frame is 1 to 20 ms after the press), and anything read while the button is up is thrown away at once. The kept Frames wait in the Pre-roll buffer, up to 50 of them, until `granted`. Then they go out from `seq` 0, or are thrown away on `denied`.
  - **The microphone source** is VOICE_COMMUNICATION, with the platform's noise suppression and gain control. It came out about 4 dB louder than MIC, with an SNR of 23 to 34 dB against MIC's 14 to 20 dB on the R1. Change it with `--es mic mic` or `--es mic voice`.
  - **The microphone permission** is granted at install (`adb install -g`, in `tools/r1/install-app.sh`), so nobody taps a dialog on the R1.
  - `adb logcat -s PopsCapture PopsChannel` shows each press: when the first Frame was kept, the Frames and level, and what went out (`→ end, after 254 Frames`, or `denied: 0 Frames sent`).
  - **A test tone in place of the microphone:** `--es mic tone` sends a 440 Hz tone for as long as the button is held, so a Turn can be sent from the laptop with `tools/r1/hold-talk.sh` without recording the room. `--es mic voice` puts the microphone back. It is remembered, so put it back.
- **Opus, codec 1** (`TurnCapture`, `FrameDecoder`, `MediaCodecOpus.kt`, #55, RFC 0002). The R1 **plays both codecs whatever it sends**, and **sends codec 0 unless switched**, so nothing sends Opus until every Radio decodes it.
  - **The send-codec switch** is a remembered setting, changed over adb with no rebuild, and takes effect from the next press:

    ```
    adb shell am start -n nz.chrisbarlow.popsradio/.MainActivity --es codec 1   # send Opus (codec 1)
    adb shell am start -n nz.chrisbarlow.popsradio/.MainActivity --es codec 0   # back to raw PCM (codec 0), the default
    ```

    `adb logcat -s PopsChannel` says which at every join (`Sending codec 1 (Opus); playing codec 0 and codec 1`) and when it changes (`Send codec: codec 0 (raw PCM), from the next press`).
  - **Sending** uses the platform encoder (`c2.android.opus.encoder` on the R1): 16 kHz mono, 20 ms, 24 kbit/s CBR, so every Frame is 68 bytes. FEC and DTX are libopus's default, off. Each press gets a fresh encoder, made ahead on its own thread because making one takes about 100 ms. Pre-roll is kept as encoded Frames and thrown away with its encoder on `denied`. The WAV POSTed for transcribing is still the 16 kHz PCM that was fed to the encoder. If no encoder can be made, that Turn goes as codec 0.
  - **Playing** uses `c2.android.opus.decoder`, a fresh one for each Turn (new `sender` or `spurt`). It decodes at 48 kHz, which a low-pass filter brings down to 16 kHz for playback. A Frame it rejects is dropped, and a lost or dropped Frame plays as silence, since MediaCodec has no packet loss concealment. `adb logcat -s PopsPlayback PopsOpus` shows each heard Turn: `Turn heard from 2: codec 1: 136 Frames decoded (43520 samples, RMS -24.2 dBFS), 0 rejected`.
  - **To test playback without a person talking,** `node test/opus-talker.mjs` in `service/` sends a WAV or a tone as codec 1 Frames (`--drop 10,11` leaves Frames out). It needs ffmpeg with libopus.
- **Sounds** (`Sounds`, `CuePlayer`, #46), made in code and played on the media stream, as protocol v0.1's "What clients show and play" table sets out:
  - a squelch chirp on `granted`, but none if the button came up first
  - a low double buzz when the button goes down with no connection
  - a busy tone on `denied`
  - a kerchunk before each heard Turn
  - a roger beep and squelch tail after it

  The kerchunk and roger beep go through playback, which only ever plays other people's Turns, so the Talker never hears their own roger beep. `adb logcat -s PopsSounds PopsPlayback` shows each one. The screen shows amber **NOT CONNECTED** (with "Connecting…" below) until it has joined.
- **The wheel changes Channel** (`Wheel`, #57). It moves through the Radio's Channel list in the Portal's order (#208, below), leaving the old Channel and joining the new one, whose name shows under the state word. The wheel turns smoothly, with no clicks to feel, and sends DPAD up and down about 100 ms apart; a short deliberate turn is 5 or 6 events (measured on R1 B). So the app counts events: the first move comes after 4, then one per 6 more, a leftover part-turn is forgotten after 600 ms, and each move plays a short tick so it's heard. Down moves forward through the list, up moves back. It does nothing while the talk button is down. To turn it from the laptop: `tools/r1/turn-wheel.sh <adb serial> <up|down> [events]`.
- **Pairing and Channels from the Portal** (#208, RFC 0003 and 0004). The R1 is a paired Radio, with no hard-coded Channels.
  - **The Radio key** (`RadioKeys`) is Ed25519, made the first time it's needed. On the R1 the Android Keystore makes it, non-exportable, but at the Keystore's **software** security level: the R1's hardware is Keymaster 4.1, which has no Ed25519. Where the Keystore can't make one, the seed is kept in the app's storage, encrypted with an AES key in the Keystore, and Bouncy Castle signs. `adb logcat -s PopsKey` says which.
  - **Signing** (`SignedUrl`, checked against the spec's test vector) and the requests (`RadioLink`): `POST /radio/pair`, `GET /radio/channels` with `If-None-Match`, the join by reference (`/ref/<ref>/ws`, no name: the service takes the Admin's name for the Radio) and `/transcribe` with `ref`, all signed. Every answer's `Date` sets the clock; on 401 Clock it retries once; on 410 it makes a new key; 403 or an empty list is the pairing screen; 429 waits for `Retry-After`. What it does with each answer is `ChannelPlan`. All plain Kotlin with JVM tests.
  - **The pairing screen** (`PairingScreen`): the Pairing code as `K7P 2XM`, its QR code (the service's `qr`, made on the R1), and "Ask an Admin to add this Radio". It asks `POST /radio/pair` every 5 s while the screen is on, and once an Admin has added it, fetches the list and joins the first Channel.
  - **The Channel list** is fetched at start, after a `channels` message, after a join refused with 404, after the service closes the Channel as `archived` or `deleted`, and every hour. It stays on its Channel while that's listed (showing a new name), else joins the first; an empty list is the pairing screen. A join refused with 410 (the Radio was removed) makes a new key and goes back to the pairing screen.
  - **To test against `wrangler dev` on the laptop** (debug builds only, remembered; `default` goes back): `adb -s <ip>:5555 reverse tcp:8803 tcp:8803`, then `--es service ws://127.0.0.1:8803`. The reverse tunnel goes through adb, so the laptop's firewall needn't open the port. Add the R1 through the local admin API: `POST /admin/radios {"code","name","channels"}` with the token.
  - `adb logcat -s PopsRadio PopsKey PopsChannel` shows the key, the Pairing code, "Added as R1 A", the list and each join.
- **Transcripts paused** (`TranscriptsPaused`, #371, RFC 0007). When the Account's daily quota of transcribed minutes is used up, the top of the Transcripts says "Transcripts paused until 13:00" (with "tomorrow" if it's the next day here), in the R1's own time. It comes from a `paused` message or from /transcribe's 429, which the R1 reads `resumes` from; the line goes at `resumes` by the service's clock, on `paused` with `on: false`, and on every `joined`. While it shows, the R1 doesn't POST its Turns to /transcribe, and a refused Turn is never sent again. Turns, sounds and the Private chip are as before, and the line makes no sound and doesn't brighten a dimmed screen. `adb logcat -s PopsChannel` shows `The Account's Transcripts are paused until …`.
- **Wi-Fi** is kept out of power save with a low-latency Wi-Fi lock while the radio screen is in front.

To press the side button from the laptop, at the kernel so it goes through the Magisk remap: `tools/r1/hold-talk.sh <adb serial> <seconds>`.
- **Connection:** follows the protocol. It pings every 30 s exactly as `{"t":"ping"}`, so the service's automatic reply answers. It treats the link as down if no pong arrives within 10 s, and reconnects after 1 s, doubling up to 30 s, with up to 1 s of jitter. The backoff goes back to 1 s only on a good `joined`.
- **The subprotocol** (`Subprotocol`, #151, RFC 0001). The R1 offers `Sec-WebSocket-Protocol: overline.v1`. OkHttp doesn't check the 101's answer, so the app does: a subprotocol it didn't offer fails the connection (not connected, reconnect with backoff), and a `joined` whose `v` isn't the agreed version is closed with 1002 and reconnected. If the 101 carries no subprotocol, `joined`'s `v` must be 1. `adb logcat -s PopsChannel` shows `Subprotocol: offered overline.v1, the service answered overline.v1` and `Joined #test as id 1, Overline v1`.
- **The same sound levels on every R1.** The home screen sets them each time it starts, including at boot: media 19/25, ring 5/7, notifications 5/7, alarm 5/7 and calls 3/5. It also puts the ringer back to normal if it has been left on vibrate or silent. On the R1, the system volume is linked to ring, so it isn't set separately: setting it to 3 had pulled ring down to 3.
- **The home screen** (`HomeActivity`) has two big buttons: **Pop's Radio** (orange) and **Zello** (grey, the hack-day fallback). It replaces Olauncher as the R1's home app. Settings and the power menu stay in Quick Settings: swipe down twice.

**Screen asleep (#97):** the screen dims after 30 s and sleeps after the R1's normal timeout (60 s), and the radio stays on the Channel. A foreground service (`RadioService`, with the notification "Pop's Radio is on") holds a partial wake lock and the Wi-Fi lock. A heard Turn wakes the screen and plays. Holding the side button on a sleeping R1 wakes it and takes the Floor in one press: Android swallows a press that wakes the screen, so `SideButton` reads the button's input device (`mtk-kpd`) as root while the screen is asleep. `install-app.sh` grants the app root in Magisk; without it, the press only wakes the screen. Pressing Home, or opening Zello, with the screen on still takes the radio off the Channel, so two radios never talk at once.

## Build

The toolchain needs no Android Studio and no sudo:

| Piece | Version | Where from |
|---|---|---|
| JDK | Temurin 21.0.13 | `mise install` in this folder (`mise.toml`) |
| Android SDK | Platform 37.0, Build-Tools 37.0.0 | Google's command-line tools in `~/Android/Sdk` |
| Gradle | 9.9.3 | the wrapper, `./gradlew` |
| Android Gradle Plugin | 9.5.3 | `build.gradle.kts`. Kotlin is built in, so no Kotlin plugin is applied |
| OkHttp | 5.5.1 | the WebSocket, and the pairing and Channel list requests |
| Bouncy Castle | `bcprov-jdk18on` 1.80 | Ed25519, for a Radio key kept outside the Keystore (#208) |
| ZXing | `core` 3.5.3 | the pairing screen's QR code (#208) |

`compileSdk` and `targetSdk` are 37. `minSdk` is 29, so the same app can become the family app on phones later. The R1 runs Android 14 (API 34).

First time on a new laptop:

```
cd android
mise install                                   # JDK 21
mkdir -p ~/Android/Sdk/cmdline-tools && cd ~/Android/Sdk
curl -fLO https://dl.google.com/android/repository/commandlinetools-linux-9862592_latest.zip
#   check its SHA-1 against https://dl.google.com/android/repository/repository2-3.xml
unzip commandlinetools-linux-*_latest.zip && mv cmdline-tools cmdline-tools/latest 2>/dev/null || true
cd -
JAVA_HOME=$(mise where java) ~/Android/Sdk/cmdline-tools/latest/bin/sdkmanager --licenses   # you accept Google's licences
JAVA_HOME=$(mise where java) ~/Android/Sdk/cmdline-tools/latest/bin/sdkmanager --install "platforms;android-37.0" "build-tools;37.0.0"
echo "sdk.dir=$HOME/Android/Sdk" > local.properties
echo "popsradio.token=<the shared test token>" > secrets.properties   # ask Chris; never commit it
```

- **Accepting the SDK licences** is agreeing to Google's terms, so the owner of the laptop does that step.
- **The newer `sdkmanager`** now calls itself the "Android CLI" (`android sdk`). It still works.
- **If `sdkmanager` updates itself into `cmdline-tools/latest-2`,** move that over `latest`.
- **`local.properties` and `secrets.properties` are gitignored.** The token is baked into the APK at build time, so the R1s never need it typed in.

Then build:

```
JAVA_HOME=$(mise where java) ANDROID_HOME=~/Android/Sdk ./gradlew assembleR1Debug
```

That gives `app/build/outputs/apk/r1/debug/app-r1-debug.apk`, about 11 MB (4 MB before Bouncy Castle and ZXing). The first build downloads Gradle and the plugin. After that it takes about 30 s.

### Two flavours: `r1` and `phone`

The same code builds two apps (#427, #428), both with the application id `nz.chrisbarlow.popsradio`, so an R1 updated from an older build keeps its Radio key:

| Flavour | What it is | Its own code |
|---|---|---|
| `r1` | This app, for the R1: the radio screen, home screen, wheel, side button and `RadioService` | `app/src/r1/`, with its JVM tests in `app/src/testR1/` |
| `phone` | The app for an ordinary Android phone: pairing, the Channel list, a big HOLD TO TALK button and the Transcripts (#429). See below | `app/src/phone/`, with its JVM tests in `app/src/testPhone/` |

Everything else, the Channel client, Radio key, pairing screen, screen states and colours (`RadioState`), audio, sounds and Transcripts, is shared in `app/src/main/`, with its tests in `app/src/test/`. A change there is checked on both flavours:

```
./gradlew testR1DebugUnitTest testPhoneDebugUnitTest assembleR1Debug assemblePhoneDebug
```

CI runs that and keeps both debug APKs with the run (`app-r1-debug`, `app-phone-debug`). Then [`ci/phone-on-channel.sh`](ci/phone-on-channel.sh) runs the phone APK on an emulator against `wrangler dev`: it pairs through the admin API, joins its first Channel by reference, hears a scripted Member's Turn, sends its own, hears and plays one with the screen off and talks there with a headset button, changes Channel with a swipe and leaves. [`ci/phone-sign-in.sh`](ci/phone-sign-in.sh) then signs in (#435), with Access and its Managed OAuth played by [`ci/play-access.mjs`](ci/play-access.mjs), through Chrome's Custom Tab: no Channels yet, then given one, a Turn on it, and Sign out to the pairing screen with a new key. Its screenshots and logs are the `phone-emulator` artifact. `wrangler dev` needs `--var ACCESS_CERTS_URL:http://127.0.0.1:8798/certs` for the sign-in.

### The phone app

The same Radio as the R1, laid out for a touch screen in portrait, from 320 dp wide and with large text:

- **Pairing:** with no Channels it shows its Pairing code, large, and its QR code. Once an Admin adds it in the Portal it joins the first Channel on its Channel list. It sends `model` `Android`.
- **Sign in** (#435, RFC 0006), beneath the code: "Or sign in, if an Admin has added you", a name for the Radio (the phone's model to start with) and **Sign in**. Pairing stays first. The words and states are talk.html's (#324).
  - **The provider** is Cloudflare Access's Managed OAuth, as #319 found it (`ManagedOAuth`): the sign-in URL's 401 names its `resource_metadata`, which names the authorization server; the app registers itself there once as a public client for `nz.chrisbarlow.popsradio:/oauth/callback`, then runs the authorization-code flow with PKCE S256 in a Custom Tab (the browser's own sheet, opened with the Custom Tabs extra, so no library). Access sends the Custom Tab back to the app with the code, which it swaps for a token.
  - **Then** it sends `POST /radio/sign-in` to `https://popsradio.chrisbarlow.nz/radio/sign-in` with the token as `Authorization: Bearer`, signed with the Radio key and with no `Origin`, and revokes the token. It never stores the token or asks for a refresh token. `choose` shows the Person's Accounts; every refusal has talk.html's words.
  - **Signed in,** its Channels are the Person's. Tap the Channel name: the list says "Signed in as …, in …", with **Sign out**, which asks once ("This Radio will leave all your Channels"), leaves the Channel, gives up the key with `POST /radio/sign-out`, makes a new one and shows the pairing screen. With no Channels it says "Signed in as …. Ask an Admin to give you Channels", never a Pairing code, and looks again every 15 s. Removed (410), it forgets the sign-in and never signs in again by itself.
  - A debug build takes `--es signin <url>` for another sign-in URL (`default` goes back), as `--es service` does.
- **Channels:** swipe left for the next Channel on the list, right for the one before. Tap the Channel name for the whole list, and **Leave**.
- **Talking:** hold HOLD TO TALK. Every state's word and colour is the R1's. The microphone is asked for at the first press, and opened only while the button is down. Turns go out as Opus (codec 1).
- **Transcripts:** newest first, with the paused line where the newest sits, and the Private chip.
- **With the screen off** (#430): once on a Channel it stays on, with the screen off or the app in the background, until the person leaves. `RadioService`, a foreground service typed `microphone|mediaPlayback` (`mediaPlayback` alone until the microphone is allowed), keeps it going; `PhoneRadio` holds the Channel connection, and the screen draws it. Heard Turns play, holding the audio focus so music ducks under them, and not while another app has taken it, such as a phone call. The service's notification names the Channel and the Talker, with **Talk** (press, then press **End**) and **Leave**. Notifications are asked for the first time it's on a Channel.
- **A headset's button** talks: a wired headset's button or a Bluetooth one's play/pause, through a MediaSession. Press to talk, press again to end. A Turn left talking ends at 60 s.

A debug build takes the same `--es service` as the R1, and `--es mic tone` sends a 440 Hz tone in place of the microphone, for an emulator with none:

```
./gradlew assemblePhoneDebug
adb install -r app/build/outputs/apk/phone/debug/app-phone-debug.apk
adb shell am start -n nz.chrisbarlow.popsradio/.MainActivity --es service ws://10.0.2.2:8787 --es mic tone
```

Install the phone APK only on a phone: it has the same application id as the R1 app, so on an R1 it would replace it.

### The phone's release APK (#431)

Family install the phone app from [android.html](https://popsradio.chrisbarlow.nz/android.html), which links to the newest GitHub Release tagged `android-phone-v<n>`. To make one, run the **Android phone release** workflow by hand, from `main` (Actions → Android phone release → Run workflow, or `gh workflow run android-phone-release.yml --ref main`). It runs [`ci/phone-release.sh`](ci/phone-release.sh): `assemblePhoneRelease` with the run number as `versionCode`, `apksigner verify`, then a Release with `pops-radio-phone.apk` and its SHA-256.

- **The release key** is four GitHub secrets: `ANDROID_KEYSTORE_B64` (the keystore, base64), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`. Gradle reads them from the environment only. Without all four there's no release signing config, and a release build comes out unsigned; debug builds never use it.
- **Keep the same key for good.** Android installs a new APK over an old one only if the same key signed both, and Play's upload key will be this one too. Chris keeps the keystore and its passwords outside the repo, in `~/.popsradio-keys/`, with a backup.
- **A release APK carries no test token** (`TEST_TOKEN` is set in debug builds only): it's public, and the phone signs every request with its Radio key. `phone-release.sh` fails if the token from `secrets.properties` is in it.
- **Over a debug build:** the debug key isn't the release key, so Android refuses to install a release over a debug build (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`). Uninstall the debug build first; the phone then needs adding again.
- **CI checks the same steps** on every pull request, with a throwaway key made on the runner (`ci.yml`, the android job).

To build one here with the real key, without printing it. The brackets are a subshell, so the key leaves your shell with it, and no later `./gradlew` (with its daemon and configuration cache) sees it:

```
( set -a; . ~/.popsradio-keys/android-release.txt
  ANDROID_KEYSTORE_B64=$(base64 -w0 ~/.popsradio-keys/android-release.jks)
  VERSION_CODE=2 OUT=build/release bash android/ci/phone-release.sh )   # from the repo root, with ANDROID_HOME set
```

## Install on an R1

```
tools/r1/install-app.sh <adb serial>
```

This installs the APK, makes the two-button screen the home app, turns off the lock screen and LineageOS's "Discover Trust" hint, and stops the R1 waking itself after screen-off (Trust warnings and dozing off). It sets the display size and text size to small, as on R1 A and B, so more of a Transcript fits a line and the R1's small dialogs fit on screen, and turns on adb over Wi-Fi (below). It then opens the radio screen, which shows the pairing screen until an Admin adds the R1 in the Portal (#208), who names it then. The script takes no name or Channel. Restart the R1 afterwards to clear any Trust alert already showing.

**While the radio screen is open, the R1 stays awake on purpose,** because the skeleton disconnects when its screen turns off. To save battery it dims to its lowest brightness after 30 s with nothing happening, and brightens at once when someone talks, a Member comes or goes, or the button, wheel or screen is touched (#96). Letting it sleep properly is #97. On the home buttons it sleeps after the normal 60 seconds. Its name and Channels are an Admin's, in the Portal (#208).

The R1 needs Wi-Fi first. To add a network without the password passing through adb, open the Wi-Fi settings on its screen with `adb shell am start -a android.settings.WIFI_SETTINGS`, then type the password on the R1.

## Update an R1 over Wi-Fi

An R1's USB port and cables are unreliable (R1 B's own cable only charges), so each R1 can also take adb over Wi-Fi. Switch it on once, while the R1 is on USB:

```
adb -s <serial> shell su -c "'setprop persist.adb.tcp.port 5555'"   # kept across restarts
adb -s <serial> tcpip 5555                                          # listen now, without a restart
```

There's no switch for it in Settings: the R1's Developer options page is hidden and won't scroll, and its adb was turned on at setup rather than there. So the first time needs a cable that carries data.

From then on, with the R1 and the laptop on **the same network** (an R1 on a phone's hotspot can't be reached from the home network), connect and install by address:

```
adb connect <ip>:5555
adb -s <ip>:5555 install -r -g app/build/outputs/apk/r1/debug/app-r1-debug.apk
```

To find an R1 whose address you don't know, look for the port on the network, then check which R1 answered:

```
for i in $(seq 1 254); do (timeout 1 bash -c "</dev/tcp/192.168.178.$i/5555" 2>/dev/null && echo 192.168.178.$i) & done; wait
adb -s <ip>:5555 shell getprop ro.serialno
```

A reserved address for each R1 in the router saves the search.

**The trade-off:** anyone on the same network can reach the R1's adb, which has root. That's acceptable on a home network. On a network you don't trust, switch it off with `adb shell su -c "'setprop persist.adb.tcp.port \"\"'"` and restart the R1.

Checked on 4 December 2026: R1 A, set up over USB, then reached and checked at `192.168.178.81:5555` with no cable.

## Checked on 29 November 2026

- **Side button to the laptop.** A laptop client listened on `#family` while R1 "A"'s side button was held for 2 s. The press was injected at the kernel with `sendevent`, so it went through the Magisk remap. The laptop got:
  - `talking` from R1 A
  - frames of 648 bytes, header `01 00 0001 0000 0000` onward, with `spurt` and `seq` counting
  - `end` with reason `end`, 2.0 s later

  A second press on the on-screen button came through as the next turn (`spurt` 1).
- **R1 to R1.** Both R1s in `#family` on the live service saw each other. Holding a button on one turned the other green, with **LISTENING** and a rising frame count. Releasing it brought both back to **READY**.
- **The home screen,** on both R1s: the buttons open the radio and Zello, Home returns to the buttons, and there's no lock screen.
