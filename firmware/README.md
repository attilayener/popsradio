# Pop's Radio on the puck

The firmware for the puck: a Waveshare ESP32-S3-Touch-AMOLED-1.75C, a round 466 × 466 touch screen with a microphone and a speaker behind it. It is a Radio like the R1 and [talk.html](../talk.html): an Admin adds it to an Account in the Portal, it joins the first of its Channels on the [Channel service](../service), and you hold the screen to talk.

It speaks [Overline](../docs/protocol.md) through the plain C in [`core/`](../core), the same files any other C build of a Radio would use.

![The puck's screens: CONNECTING, READY, the wait for the Floor, TALKING, LISTENING, WAIT, Private, NOT CONNECTED, CLOSED, the pairing screen, SET UP WI-FI, and settings](render/puck-screens.png)

*Drawn on a computer by [`render/`](render), from the same code the puck runs. Not a photo.*

## Using it

- **The first time it starts,** the puck makes its own key and shows its pairing screen: a Pairing code, its QR code, and "Ask an Admin to add this Radio". An Admin adds it in the Portal by the code or the QR code, and gives it a name and its Channels. Within a few seconds the puck joins the first of them. It follows the Portal from then on: a renamed Channel keeps it where it is, and a reordered or archived one moves it to the new first Channel. Removed in the Portal, it makes a new key and shows a new code ([RFC 0003](../docs/rfcs), [RFC 0004](../docs/rfcs)).
- **Hold the screen to talk,** anywhere on the glass, or hold the lower button on the edge. Let go to listen.
- **A short press of the upper button** opens settings: the speaker's volume with minus and plus, the Channel, **Set up Wi-Fi**, and which build this is. Another press closes them, and so does 8 seconds untouched or any Turn. Touching settings never starts a Turn; the lower button still talks. Volume doesn't go low enough to leave the puck silent, and the puck keeps it across restarts. The microphone's gain is fixed at its highest, 37 dB: every lower setting measured only quieter. A long press of the upper button switches the puck off, as the power chip does by itself.
- **The screen** shows one word in one colour, as [client behaviour](../docs/client-behaviour.md) sets out for every Radio. While you talk, a row of bars moves with your voice, so you can see the microphone hears you.
- **CLOSED, in grey,** means the Account is closed: "This Account isn't open just now. Ask its Owner." The puck checks again every minute, or when you press after a minute has passed, and goes back to its Channel quietly once the Account opens.
- **The screen sleeps** after 30 seconds with no touch and no Turn. The puck stays on the Channel, and a Turn coming in lights the screen again.
- **Touching a dark screen only wakes it,** because you can't see what you're pressing. Touch again to talk. The lower button wakes it and talks in one press.
- **On battery the screen is dimmer** than on USB power.

## Setting up Wi-Fi from a phone

A puck with no Wi-Fi shows **SET UP WI-FI**, with the name of its own network (`Pop's Radio` and four letters and numbers) and a QR code. Nothing needs installing.

1. Point the phone's camera at the QR code and tap to join the network. Or join `Pop's Radio ...` in the phone's Wi-Fi settings: it has no password.
2. The phone opens the puck's page by itself. If it doesn't, open any web address, such as `http://192.168.4.1`.
3. Choose the Wi-Fi name, or type it, and its password, then tap Connect. The network must be 2.4 GHz.
4. The puck shows CONNECTING, then the Channel. It keeps the network once it has joined it, so it joins by itself after a restart.

- **The setup page** lists the networks the puck can see, with a box under the list for one it can't. A typed name that differs from a network in sight only in capitals, or in spaces at either end, is taken as that network.
- **A wrong name or password** brings SET UP WI-FI back after about 30 seconds, saying which it was in amber under the QR code: "wrong password" or "not found". Join the puck's network again and try again.
- **When the saved network goes away,** for example a new router, the puck shows SET UP WI-FI after about 30 seconds off it. While it waits, it tries the old network again every minute, so a router that is slow to come back after a power cut still gets the puck back.
- **To change networks while the old one still works,** open settings with the upper button and tap **Set up Wi-Fi**. Holding the lower button just after the screen lights at power-on does the same; don't hold it while plugging in, as the lower button is the chip's BOOT pin and held as power arrives the chip waits to be flashed instead of starting.
- **The puck's network is open,** with no password. It is up only while SET UP WI-FI shows or a phone is still on it, and the setup page is the only thing on it.

## Build and flash

You need [ESP-IDF](https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/get-started/) 5.5 or later (we use 5.5.6), and the puck on a USB-C cable.

```sh
. ~/esp/esp-idf/export.sh     # wherever ESP-IDF is installed
cd firmware
idf.py build                  # the first build fetches the board's components and makes sdkconfig
python3 set-wifi.py           # optional: a Wi-Fi for development, used only when none is saved on the puck
idf.py menuconfig             # "Pop's Radio": the token, and the Channel service if not the deployed one
./puck.sh idf.py flash        # or plain `idf.py flash monitor`; Ctrl-] leaves the monitor
./puck.sh log 20              # the puck's log for 20 s, without resetting it
```

- **Use `./puck.sh` when more than one shell or agent might reach the puck.** It runs one command on the puck's serial port at a time, and the others wait. Without it, a log read can land in the middle of someone else's flash and leave the puck unbootable ("Factory app partition is not bootable"). Flashing again fixes that.

- **Wi-Fi is set from a phone** (above). `set-wifi.py` is the development fallback: the puck uses its network only when it has none saved, which saves flashing and then setting it up by phone each time. Leave it out to try the phone setup.
- **An `sdkconfig` made before SET UP WI-FI** needs `CONFIG_LV_USE_QRCODE=y` set by hand, or a fresh one (delete `sdkconfig` and build again).
- **Everything you set lands in `sdkconfig`,** which git ignores. Nothing secret goes in the repo.
- **The token** is the shared test token, for now. Ask Chris or Richard for it. `TEMPORARY(hack day):` it goes on the join and `/transcribe`, inside the signed query, as the protocol's hack day shortcuts allow.
- **The key is in plain NVS.** `TEMPORARY(hack day):` encrypting it needs an eFuse burnt, which can't be undone ([#285](https://github.com/cgbarlow/popsradio/issues/285)). Erasing the flash loses the key, and the puck pairs again as a new Radio.
- **"Development: join one Channel by name, without pairing"** in menuconfig skips pairing and joins the Channel and name set there, as an unpaired Radio still may during the move to references.
- **To use your own service,** set "Channel service URL" to `wss://your-host`, or to `ws://<this computer's LAN address>:8787` for `wrangler dev`, as [`service/README.md`](../service/README.md) describes.
- **Each build stamps itself** with its commit and the time. The stamp shows on the CONNECTING screen and in the log every 10 seconds, so you can tell which build a puck is running.
- **"Check the microphone and speaker at boot"** in menuconfig logs the microphone's level and plays one chirp. Use it when a puck is silent.

## Picking the board

One firmware builds for two boards. "Board" in menuconfig's "Pop's Radio" picks one:

- **puck**, the default. Everything above is the puck, and its build is as it was.
- **radio**, the radio Pop will hold, built from modules ([#452](https://github.com/cgbarlow/popsradio/issues/452)). So far it has its screen and no audio or inputs, and its log says "radio board". It sets up Wi-Fi from a phone as the puck does, with no QR code yet (the log names its network), pairs as the puck does, and shows its Channel list as the Portal sets it.

Build the radio in its own build folder, with `sdkconfig.radio` on top of the defaults. That picks the board and sets the radio's 16 MB of flash, and leaves the puck's `build/` and `sdkconfig` alone:

```sh
idf.py -B build-radio -D SDKCONFIG=build-radio/sdkconfig -D SDKCONFIG_DEFAULTS="sdkconfig.defaults;sdkconfig.radio" build
```

![The radio's screens: CONNECTING, READY, the wait for the Floor, TALKING, LISTENING, WAIT, Private, NOT CONNECTED, a drop, CLOSED, one Channel, the mode row, and the pairing screen](render/radio-screens.png)

*The radio's 320 × 240 screen, drawn on a computer by [`render/`](render). Not a photo.*

The radio's screen is black and white: the word says what the puck's colours say, and the four states that want noticing (TALKING, LISTENING, WAIT and NOT CONNECTED) turn the band round the word white. Under it is the Channel list with the current Channel highlighted. The mode row shows only when more than one mode is switched on, so with Talk alone there's none. The screen is a 2.4 inch SPI TFT, an ST7789 or an ILI9341, with its backlight dimmed by LEDC: menuconfig's "Pop's Radio" → "Radio screen" picks the chip and its pins. **The pins there are placeholders until the bench radio's pin map is on [#453](https://github.com/cgbarlow/popsradio/issues/453).**

## Where things are

| File | What it does |
| --- | --- |
| `main/main.c` | The talk button, and starting the rest |
| `main/wifi.c` | Wi-Fi: the saved network, and the Radio's own network and setup page when there is none. The same on every board |
| `main/form.c` | Reads the setup page's form |
| `main/session.c` | The connection to the Channel: joining, the Floor, Frames in and out, and sending each Turn for its Transcript |
| `main/radio.c` | The Radio's key, pairing, and its Channel list: which Channel the session joins, by reference and signed |
| `main/audio.c` | The playout buffer and the Radio sounds, between the session and the board's microphone and speaker |
| `main/board.h` | The board layer: what each board gives the rest. Only a board's own folder knows its pins and parts |
| `main/board/puck/board.c` | The puck's lower button (BOOT) and its audio codec |
| `main/board/puck/ui.c` | The puck's screen and touch |
| `main/board/radio/board.c` | The radio: its screen so far, and stubs for its audio and inputs |
| `main/board/radio/ui.c` | The radio's screen: the mode row, the state word and the Channel list |
| `main/board/radio/lcd.c` | The radio's SPI TFT, its backlight, and LVGL's task |
| `render/` | Draws every screen on a computer, with no puck or radio |

## Checking a change without a puck

```sh
make -C core test          # the protocol, signing and pairing, turn-taking, playout, sounds, what the screen shows off the Channel, and a closed Account
make -C firmware/render    # checks the setup form, writes render/puck-screens.png and render/radio-screens.png, and checks touches and the backlight
make -C firmware/render live   # the screen in a window to press and play with
```

`render/` builds the real `main/board/puck/ui.c` and `main/board/radio/ui.c` against LVGL, so each picture is what the board would draw. It needs `idf.py build` to have run once, to fetch LVGL (or `make LVGL=<a checkout of LVGL 9.6>`). It turns the pictures into PNGs with `sips` on macOS and ImageMagick's `magick` elsewhere. When a change alters a screen, run it and put the new picture in the pull request.

`make live` opens the same `ui.c` in a window, cut to the round glass. It needs SDL2 (`brew install sdl2`). The mouse is the finger, and the window plays the Channel with keys, which it lists when it starts: space is the lower button (hold it), `o` is a short press of the upper button, `c` joins or drops the Channel, `t` starts or ends another Member's Turn, `p` is Private, `a` closes the Account or opens it again, `w` is Wi-Fi, `u` is USB power, and `s` saves the glass to `render/build/live-N.bmp`. `render/build/live "c s"` plays keys a second apart and quits after the last, for a picture without touching anything. The Channel here is a stand-in for `session.c`, enough to reach every screen, and there's no sound.

## Not done yet

- **Opus.** The puck sends and plays raw audio (codec 0) only (#187).
- **The `overline.v1` subprotocol.** The puck doesn't offer it yet. The service still accepts a Radio that offers none.
- **Transcripts on the screen.** The puck sends its Turns for Transcripts and follows Private, but shows no Transcripts itself.
- **Sign-in.** One shared token, as above.
