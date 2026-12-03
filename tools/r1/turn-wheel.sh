#!/usr/bin/env bash
# Turn an R1's wheel from the laptop, at the kernel, so the events go through the same
# path as a real turn: och1970_holl_key (event2), KEY_UP 103 / KEY_DOWN 108, which
# Android reads as DPAD up and down. The wheel turns smoothly (no clicks to feel);
# one Channel move is a short turn of 5 or 6 events (measured on R1 B; the R1
# Flashing Runbook said about 23), so the default is one move. Needs root on the R1 (Magisk).
#
# Usage: turn-wheel.sh <adb serial> <up|down> [events=6]     e.g. turn-wheel.sh 9191... down
set -euo pipefail
serial=${1:?Usage: $0 <adb serial> <up|down> [events]}
case ${2:?Usage: $0 <adb serial> <up|down> [events]} in
  up) code=103 ;;
  down) code=108 ;;
  *) echo "Direction must be up or down" >&2; exit 1 ;;
esac
events=${3:-6}
dev=/dev/input/event2   # och1970_holl_key: the hall-sensor wheel
adb -s "$serial" shell "su -c 'for i in \$(seq $events); do sendevent $dev 1 $code 1; sendevent $dev 0 0 0; sendevent $dev 1 $code 0; sendevent $dev 0 0 0; done'"
