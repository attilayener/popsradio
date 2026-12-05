# Pop's Radio on the puck

The firmware for the puck: a Waveshare ESP32-S3-Touch-AMOLED-1.75C, a round 466 × 466 touch screen with a microphone and a speaker behind it. It is a Radio like the R1 and [talk.html](../talk.html): it joins one Channel on the [Channel service](../service), and you hold the screen to talk.

It speaks [Overline](../docs/protocol.md) through the plain C in [`core/`](../core), the same files any other C build of a Radio would use.

![The puck's screens: CONNECTING, READY, the wait for the Floor, TALKING, LISTENING, WAIT, Private, and NOT CONNECTED](render/puck-screens.png)

*Drawn on a computer by [`render/`](render), from the same code the puck runs. Not a photo.*

## Using it

- **Hold the screen to talk,** anywhere between the two rows of buttons, or hold the BOOT button on the edge. Let go to listen.
- **The buttons at the top** set the speaker's volume, and the ones at the bottom the microphone's gain. Neither goes low enough to leave the puck silent or deaf. The puck keeps both across restarts. Touching a row never starts a Turn.
- **The screen** shows one word in one colour, as [client behaviour](../docs/client-behaviour.md) sets out for every Radio. While you talk, a row of bars moves with your voice, so you can see the microphone hears you.
- **The screen sleeps** after 30 seconds with no touch and no Turn. The puck stays on the Channel, and a Turn coming in lights the screen again.
- **Touching a dark screen only wakes it,** because you can't see what you're pressing. Touch again to talk. BOOT wakes it and talks in one press.
- **On battery the screen is dimmer** than on USB power.

## Build and flash

You need [ESP-IDF](https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/get-started/) 5.5 or later (we use 5.5.6), and the puck on a USB-C cable.

```sh
. ~/esp/esp-idf/export.sh     # wherever ESP-IDF is installed
cd firmware
idf.py build                  # the first build fetches the board's components and makes sdkconfig
python3 set-wifi.py           # asks for the Wi-Fi name and password; the network must be 2.4 GHz
idf.py menuconfig             # "Pop's Radio": the Channel, this Radio's name, and the token
./puck.sh idf.py flash        # or plain `idf.py flash monitor`; Ctrl-] leaves the monitor
./puck.sh log 20              # the puck's log for 20 s, without resetting it
```

- **Use `./puck.sh` when more than one shell or agent might reach the puck.** It runs one command on the puck's serial port at a time, and the others wait. Without it, a log read can land in the middle of someone else's flash and leave the puck unbootable ("Factory app partition is not bootable"). Flashing again fixes that.

- **Everything you set lands in `sdkconfig`,** which git ignores. Nothing secret goes in the repo.
- **The token** is the shared test token, for now. Ask Chris or Richard for it. `TEMPORARY(hack day):` the Portal's pairing will replace it (#200).
- **To use your own service,** set "Channel service URL" to `wss://your-host`, or to `ws://<this computer's LAN address>:8787` for `wrangler dev`, as [`service/README.md`](../service/README.md) describes.
- **Each build stamps itself** with its commit and the time. The stamp shows on the CONNECTING screen and in the log every 10 seconds, so you can tell which build a puck is running.
- **"Check the microphone and speaker at boot"** in menuconfig logs the microphone's level and plays one chirp. Use it when a puck is silent.

## Picking the board

One firmware builds for two boards. "Board" in menuconfig's "Pop's Radio" picks one:

- **puck**, the default. Everything above is the puck, and its build is as it was.
- **radio**, the radio Pop will hold, built from modules ([#452](https://github.com/cgbarlow/popsradio/issues/452)). For now it's a stub with no screen, audio or inputs, and its log says "radio board".

Build the radio in its own build folder, with `sdkconfig.radio` on top of the defaults. That picks the board and sets the radio's 16 MB of flash, and leaves the puck's `build/` and `sdkconfig` alone:

```sh
idf.py -B build-radio -D SDKCONFIG=build-radio/sdkconfig -D SDKCONFIG_DEFAULTS="sdkconfig.defaults;sdkconfig.radio" build
```

## Where things are

| File | What it does |
| --- | --- |
| `main/main.c` | Wi-Fi, the talk button, and starting the rest |
| `main/session.c` | The connection to the Channel: joining, the Floor, Frames in and out, and sending each Turn for its Transcript |
| `main/audio.c` | The playout buffer and the Radio sounds, between the session and the board's microphone and speaker |
| `main/board.h` | The board layer: what each board gives the rest. Only a board's own folder knows its pins and parts |
| `main/board/puck/board.c` | The puck's BOOT button and its audio codec |
| `main/board/puck/ui.c` | The puck's screen and touch |
| `main/board/radio/board.c` | The radio: a stub for now |
| `render/` | Draws every screen on a computer, with no puck |

## Checking a change without a puck

```sh
make -C core test          # the protocol, turn-taking, playout and sounds
make -C firmware/render    # writes render/puck-screens.png, and checks which touches reach the talk button
make -C firmware/render live   # the screen in a window to press and play with
```

`render/` builds the real `main/board/puck/ui.c` against LVGL, so the picture is what the puck would draw. It needs `idf.py build` to have run once, to fetch LVGL, and it uses `sips`, so it runs on macOS. When a change alters a screen, run it and put the new picture in the pull request.

`make live` opens the same `ui.c` in a window, cut to the round glass. It needs SDL2 (`brew install sdl2`). The mouse is the finger, and the window plays the Channel with keys, which it lists when it starts: space is BOOT (hold it), `c` joins or drops the Channel, `t` starts or ends another Member's Turn, `p` is Private, `w` is Wi-Fi, `u` is USB power, and `s` saves the glass to `render/build/live-N.bmp`. `render/build/live "c s"` plays keys a second apart and quits after the last, for a picture without touching anything. The Channel here is a stand-in for `session.c`, enough to reach every screen, and there's no sound.

## Not done yet

- **Opus.** The puck sends and plays raw audio (codec 0) only (#187).
- **The `overline.v1` subprotocol.** The puck doesn't offer it yet. The service still accepts a Radio that offers none.
- **Transcripts on the screen.** The puck sends its Turns for Transcripts and follows Private, but shows no Transcripts itself.
- **Sign-in.** One shared token, as above.
