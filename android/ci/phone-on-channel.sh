#!/usr/bin/env bash
# The phone app on an emulator, against a local Channel service (#429). Run from the repo root
# with the emulator up and `wrangler dev` started with ADMIN_PLACEHOLDER on:
#
#   BASE=http://127.0.0.1:8787 TOKEN=... APK=app-phone-debug.apk \
#     EMU_BASE=ws://10.0.2.2:8787 OUT=build/phone bash android/ci/phone-on-channel.sh
#
#   BASE      the service from this machine; EMU_BASE the same one from the emulator
#   TOKEN     the service's TEST_TOKEN, for the admin API and the scripted Members
#   APK       the phone flavour's debug APK
#   OUT       where the logs and screenshots go
#   NAME      the name the Admin gives the Radio, "Pop's phone" unless another run took it
#   ANDROID_SERIAL  picks the emulator, if adb sees more than one device
#
# 1. The app shows its Pairing code; an Admin adds it through the admin API, as ios.yml does,
#    with two Channels; it joins the first by reference. Screenshots: pairing, READY.
# 2. A scripted Member's Turn (service/test/tone-talker.mjs, 150 codec 0 Frames) is heard:
#    the app logs each heard Turn's Frames. Screenshot: LISTENING.
# 3. The app's own Turn: the debug build's test tone in place of the microphone (`--es mic
#    tone`; the emulator has none), the talk button held 3 s by touch. The scripted Member
#    Nana (ios/ci/second-member.mjs) counts its Frames. Screenshot: TALKING.
# 4. A swipe left moves it to the second Channel.
# 5. A screenshot at twice the font size on a screen 320 dp wide.
set -euo pipefail

: "${BASE:?}" "${TOKEN:?}" "${APK:?}" "${EMU_BASE:?}" "${OUT:?}"
here=$(cd "$(dirname "$0")/../.." && pwd)
mkdir -p "$OUT"
log="$OUT/app.log"
CH1=android-429
CH2=android-429-b
NAME=${NAME:-"Pop's phone"}

fail() { echo "FAILED: $*"; echo "--- the app"; cat "$log" || true; exit 1; }
# Waits up to $1 s for the app's log to have a line matching $2, after the last `mark`.
from=1
mark() { from=$(( $(wc -l < "$log") + 1 )); }
seen() { for _ in $(seq 1 $(( $1 * 2 ))); do tail -n +"$from" "$log" | grep -qE "$2" && return 0; sleep 0.5; done; return 1; }
admin() { curl -s -o "$OUT/admin.json" -w '%{http_code}' -X "$1" -H 'Content-Type: application/json' \
  ${3:+--data "$3"} "$BASE/admin$2?token=$TOKEN"; }
shot() { adb exec-out screencap -p > "$OUT/$1.png"; echo "Screenshot $1.png"; }

# Two Channels, made through the admin API, and Nana on the first.
for ch in "$CH1" "$CH2"; do
  status=$(admin POST /channels "{\"name\":\"$ch\"}")
  # 409: made by an earlier run against the same service.
  [ "$status" = 201 ] || [ "$status" = 409 ] || { cat "$OUT/admin.json"; fail "couldn't make #$ch: HTTP $status"; }
done
refs=$(curl -s "$BASE/admin/channels?token=$TOKEN")
ref1=$(echo "$refs" | jq -r --arg n "$CH1" '.list[] | select(.name == $n) | .ref')
ref2=$(echo "$refs" | jq -r --arg n "$CH2" '.list[] | select(.name == $n) | .ref')
BASE=$BASE TOKEN=$TOKEN nohup node "$here/ios/ci/second-member.mjs" "$CH1" Nana > "$OUT/nana.log" 2>&1 &
nana=$!
logcat=""
cleanup() {
  kill "$nana" 2>/dev/null || true
  [ -z "$logcat" ] || kill "$logcat" 2>/dev/null || true
  # Step 5's settings, put back even if it failed.
  adb shell wm density reset > /dev/null 2>&1 || true
  adb shell settings put system font_scale 1.0 > /dev/null 2>&1 || true
}
trap cleanup EXIT

# 1. Pairing. -g grants the microphone, so no dialog covers the screen; the test tone is used anyway.
adb install -r -g "$APK"
adb shell pm clear nz.chrisbarlow.popsradio > /dev/null # a new Radio key, never paired
adb logcat -c
adb logcat -v tag -s PopsRadio:I PopsChannel:I > "$log" 2>&1 &
logcat=$!
adb shell am start -W -n nz.chrisbarlow.popsradio/.MainActivity --es service "$EMU_BASE" --es mic tone
seen 30 "Pairing code [2-9A-HJKMNP-TV-Z]{6}$" || fail "no Pairing code"
code=$(sed -nE 's/.*Pairing code ([2-9A-HJKMNP-TV-Z]{6})$/\1/p' "$log" | tail -1)
echo "The app shows Pairing code $code"
sleep 1
shot pairing
status=$(admin POST /radios "{\"code\":\"$code\",\"name\":\"$NAME\",\"channels\":[\"$ref1\",\"$ref2\"]}")
echo "POST /admin/radios with code $code: HTTP $status $(cat "$OUT/admin.json")"
[ "$status" = 201 ] || fail "the Admin couldn't add it"
seen 20 "Added as $NAME$" || fail "it didn't see it was added"
seen 20 "Joining #$CH1 \($ref1\) of #$CH1, #$CH2$" || fail "it didn't join #$CH1 by reference"
seen 20 "On #$CH1 as $NAME, with 2 on$" || fail "it isn't on #$CH1 with Nana"
seen 10 "Screen: READY$" || fail "no READY"
grep -q '"t":"member","id":[0-9]*,"name":"'"$NAME"'","present":true' "$OUT/nana.log" || fail "Nana didn't see it come on"
sleep 1
shot ready

# 2. A scripted Member's Turn, heard. 3 s of tone is 150 Frames.
tone() { (cd "$here/service" && BASE=$BASE TOKEN=$TOKEN node test/tone-talker.mjs --channel "$CH1" --name Tone --seconds "$1"); }
tone 3 > "$OUT/tone-talker.log" 2>&1 || { cat "$OUT/tone-talker.log"; fail "the tone talker's Turn failed"; }
seen 10 "Heard a Turn from [0-9]+, spurt 0: 150 Frames, seq 0 to 149, codec 0$" || fail "the app didn't hear all 150 Frames"
grep -E "Heard a Turn from" "$log"
mark
tone 8 > "$OUT/tone-talker-2.log" 2>&1 &
talker=$!
seen 10 "Screen: LISTENING$" || fail "no LISTENING"
mark # READY from here on is the Turn's end
sleep 2
shot listening
wait $talker || true
seen 10 "Screen: READY$" || fail "no READY after the Turn" || fail "no READY after the Turn"

# 3. The app's own Turn: the talk button held 3 s, found on screen by its words.
adb shell uiautomator dump /sdcard/ui.xml > /dev/null
bounds=$(adb shell cat /sdcard/ui.xml | grep -oE 'text="HOLD TO TALK"[^>]*bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' | grep -oE '\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]')
[ -n "$bounds" ] || fail "no HOLD TO TALK button on screen"
read -r x1 y1 x2 y2 <<< "$(echo "$bounds" | tr -c '0-9' ' ')"
x=$(( (x1 + x2) / 2 )); y=$(( (y1 + y2) / 2 ))
echo "HOLD TO TALK at $bounds: holding ($x, $y) for 3 s"
mark
down=$(date +%s%N)
adb shell input motionevent DOWN "$x" "$y"
seen 5 "Screen: TALKING$" || { adb shell input motionevent UP "$x" "$y"; fail "no TALKING"; }
sleep 1
shot talking
# Up 3 s after down, however long the screenshot took.
left=$(( 3000 - ($(date +%s%N) - down) / 1000000 ))
[ "$left" -gt 0 ] && sleep "$(awk -v ms="$left" 'BEGIN { printf "%.3f", ms / 1000 }')"
adb shell input motionevent UP "$x" "$y"
for _ in $(seq 1 20); do grep -q "Nana heard a Turn from" "$OUT/nana.log" && break; sleep 0.5; done
line=$(grep -E "Nana heard a Turn from id [0-9]+, spurt 0: [0-9]+ Frames" "$OUT/nana.log" | tail -1) || true
echo "${line:-Nana heard nothing}"
frames=$(echo "$line" | sed -nE 's/.*spurt 0: ([0-9]+) Frames.*/\1/p')
# 3 s held, from button down: Pre-roll and all, about 150 Frames.
[ -n "$frames" ] && [ "$frames" -ge 135 ] && [ "$frames" -le 170 ] || fail "Nana heard ${frames:-no} Frames, expected about 150"
echo "$line" | grep -q "codec 1$" || fail "the app's Turn wasn't codec 1"
# Its words come back from the service (FAKE_TRANSCRIPT under --local), newest first.
seen 20 "Transcript of [0-9]+'s Turn 0: $NAME: " || fail "no Transcript of the app's Turn"
sleep 1
shot transcripts

# 4. A swipe left, across the middle of the screen: the next Channel.
w=$(adb shell wm size | grep -oE '[0-9]+x[0-9]+' | tail -1)
sw=${w%x*}; sh=${w#*x}
adb shell input swipe $(( sw * 4 / 5 )) $(( sh * 2 / 5 )) $(( sw / 5 )) $(( sh * 2 / 5 )) 200
seen 10 "Swipe: #$CH1 -> #$CH2$" || fail "the swipe didn't change Channel"
seen 10 "On #$CH2 as $NAME, with 1 on$" || fail "it didn't join #$CH2"

# 5. Large text on a phone 320 dp wide: twice the font size, and the density that makes 320 dp.
adb shell settings put system font_scale 2.0
adb shell wm density $(( sw * 160 / 320 ))
sleep 5
shot large-text-320dp
adb shell wm density reset
adb shell settings put system font_scale 1.0

echo "--- the app"; cat "$log"
echo "All checks passed"
