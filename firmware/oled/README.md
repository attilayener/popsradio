# Pop's Radio on a 128 x 64 OLED

A test rig for a panel, not a Radio. It shows the platform Radio's screens on a 2.42 inch 128 x 64 one-colour OLED, so you can put the panel beside a TFT at the bedside or by a window and judge it. The panel has an SSD1309 controller and the common 7-pin SPI header (GND VCC SCK SDA RES DC CS). It is driven by an ESP32-S3-DevKitC-1.

![The ten screens: Talk with every mode in a row, Talk, FM and Play one mode at a time, TALKING, LISTENING, WAIT, NOT CONNECTED, a chess clock and Pong](render/oled-screens.png)

*Drawn on a computer by [`render/`](render), from the same code the board runs. Not a photo.*

## Buying the panel

No NZ shop stocked a 2.42 inch SSD1309 when we looked. [This module on AliExpress](https://www.aliexpress.com/item/4000002579405.html) has the 7-pin header. Pick the variant "2.42 SPI White Weld", which looks to come with the header pins soldered on. On 5 December 2026 it cost NZ$7.29 with the new-shopper deal (one per shopper), or about NZ$17.50 normally, plus GST, with free shipping. Get an SPI variant. The I2C ones come set up for I2C, and this rig only speaks SPI.

## Wiring

| OLED pin | ESP32-S3 pin |
| --- | --- |
| GND | GND |
| VCC | 3V3 |
| SCK | GPIO 12 |
| SDA | GPIO 11 |
| RES | GPIO 8 |
| DC | GPIO 9 |
| CS | GPIO 10 |

The pins are set in menuconfig under "OLED panel". So is "Turn the picture upside down", for a panel mounted with its pins at the bottom.

## Build and flash

You need [ESP-IDF](https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/get-started/) 5.5 or later.

```sh
. ~/esp/esp-idf/export.sh     # wherever ESP-IDF is installed
cd firmware/oled
idf.py set-target esp32s3     # once
idf.py build flash monitor    # Ctrl-] leaves the monitor
```

## Using it

- **A short press of BOOT** shows the next screen, and goes back to the first after the last. The log names each screen.
- **A press of BOOT held for 600 ms or more** steps the contrast through 0x10, 0x40, 0x9F and 0xFF, then round again. It starts at 0x9F. The log gives the level.

## Checking a change without a panel

```sh
make -C firmware/oled/render    # writes render/oled-screens.png
```

`render/` builds the real `main/oled_ui.c` against LVGL and turns each screen into the panel's page layout, the way the board does. It checks every screen lights something, TALKING is mostly lit and the others are mostly dark, and a few pixels, such as the ends of the thin lines and the Pong ball, come out lit or dark as they should. It needs `idf.py build` to have run once in `firmware/oled`, to fetch LVGL, and it uses `sips`, so it runs on macOS.

## What it does not do

It joins no Channel and has no session, knobs or audio. The screens are fixed pictures. LVGL draws in 8-bit grey and the code turns that into one bit per pixel, because LVGL's own one-bit drawing breaks up white text. `main/oled_ui.h` says more.
