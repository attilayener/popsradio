#!/usr/bin/env bash
# Hold an R1's side button for a while, at the kernel, so the press goes through the
# Magisk remap (scancode 116 on mtk-kpd -> F9) exactly as a person's thumb does.
# Needs root on the R1 (Magisk), and the Pop's Radio screen open.
#
# Usage: hold-talk.sh <adb serial> [seconds=2]       e.g. hold-talk.sh 9191... 3
set -euo pipefail
serial=${1:?Usage: $0 <adb serial> [seconds]}
secs=${2:-2}
dev=/dev/input/event0   # mtk-kpd: scancode 116 is the side button (keylayout mtk-kpd.kl)
adb -s "$serial" shell "su -c 'sendevent $dev 1 116 1; sendevent $dev 0 0 0; sleep $secs; sendevent $dev 1 116 0; sendevent $dev 0 0 0'"
