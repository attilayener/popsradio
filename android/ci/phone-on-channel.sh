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
# 4. With the screen off (#430): the app stays on the Channel through its foreground service,
#    whose notification names the Channel. A scripted Member's Turn is played: the app's log
#    counts its Frames, and the player's says it played them. A headset button press talks and
#    a second ends the Turn; Nana counts its Frames.
# 5. A swipe left moves it to the second Channel.
# 6. A screenshot at twice the font size on a screen 320 dp wide.
# 7. The Account closed (#465): CLOSED with its line, the notification saying so; restored,
#    back on its Channel. Screenshots: closed, closed-notification.
# 8. Leave, from the Channel list: the service stops.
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
# Nana hears every Turn on #$CH1, the tone talker's too (#473), so the app's are picked out by
# its id, as Nana saw it come on, and by being newer than the line count `nana_mark` took.
nana_from=0
nana_mark() { nana_from=$(wc -l < "$OUT/nana.log"); }
# Waits up to 10 s for Nana to log a Turn from the app after the last `nana_mark`, and prints it.
nana_heard_app() {
  local id l
  id=$(sed -nE 's/.*"t":"member","id":([0-9]+),"name":"'"$NAME"'","present":true.*/\1/p' "$OUT/nana.log" | tail -1)
  [ -n "$id" ] || return 1
  for _ in $(seq 1 20); do
    l=$(tail -n +"$(( nana_from + 1 ))" "$OUT/nana.log" | grep -E "^Nana heard a Turn from id $id, " | head -1)
    [ -n "$l" ] && { echo "$l"; return 0; }
    sleep 0.5
  done
  return 1
}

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
suspended=""
cleanup() {
  # Step 7's suspension, undone even if it failed.
  [ -z "$suspended" ] || admin POST /beta/accounts/first/restore > /dev/null || true
  kill "$nana" 2>/dev/null || true
  [ -z "$logcat" ] || kill "$logcat" 2>/dev/null || true
  # Step 5's settings, put back even if it failed.
  adb shell wm density reset > /dev/null 2>&1 || true
  adb shell input keyevent KEYCODE_WAKEUP > /dev/null 2>&1 || true # step 4's screen
  adb shell settings put system font_scale 1.0 > /dev/null 2>&1 || true
}
trap cleanup EXIT

# 1. Pairing. -g grants the microphone, so no dialog covers the screen; the test tone is used anyway.
adb install -r -g "$APK"
adb shell pm clear nz.chrisbarlow.popsradio > /dev/null # a new Radio key, never paired
# pm clear takes back what -g granted: the microphone (so the service is typed for it, as on a
# phone that allowed it) and notifications (#430), whose dialog would cover the screen.
adb shell pm grant nz.chrisbarlow.popsradio android.permission.RECORD_AUDIO
adb shell pm grant nz.chrisbarlow.popsradio android.permission.POST_NOTIFICATIONS
adb logcat -c
adb logcat -v tag -s PopsRadio:I PopsChannel:I PopsService:I PopsPlayback:I > "$log" 2>&1 &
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
nana_mark
down=$(date +%s%N)
adb shell input motionevent DOWN "$x" "$y"
seen 5 "Screen: TALKING$" || { adb shell input motionevent UP "$x" "$y"; fail "no TALKING"; }
sleep 1
shot talking
# Up 3 s after down, however long the screenshot took.
left=$(( 3000 - ($(date +%s%N) - down) / 1000000 ))
[ "$left" -gt 0 ] && sleep "$(awk -v ms="$left" 'BEGIN { printf "%.3f", ms / 1000 }')"
adb shell input motionevent UP "$x" "$y"
line=$(nana_heard_app) || true
echo "${line:-Nana heard nothing from the app}"
frames=$(echo "$line" | sed -nE 's/.*: ([0-9]+) Frames.*/\1/p')
# 3 s held, from button down: Pre-roll and all, about 150 Frames.
[ -n "$frames" ] && [ "$frames" -ge 135 ] && [ "$frames" -le 170 ] || fail "Nana heard ${frames:-no} Frames, expected about 150"
echo "$line" | grep -q "codec 1$" || fail "the app's Turn wasn't codec 1"
# Its words come back from the service (FAKE_TRANSCRIPT under --local), newest first.
seen 20 "Transcript of [0-9]+'s Turn 0: $NAME: " || fail "no Transcript of the app's Turn"
sleep 1
shot transcripts

# 4. The screen off, and the app in the background with it (#430).
grep -E "Radio service: on" "$log" || fail "no foreground service on the Channel"
grep -q "Radio service: on, microphone|mediaPlayback$" "$log" || fail "the service isn't typed microphone|mediaPlayback"
adb shell dumpsys activity services nz.chrisbarlow.popsradio/.RadioService > "$OUT/service.txt"
grep -q "isForeground=true" "$OUT/service.txt" || { cat "$OUT/service.txt"; fail "RadioService isn't in the foreground"; }
grep -oE "isForeground=true foregroundId=[0-9]+ types=[0-9a-f]+" "$OUT/service.txt" || true
mark
adb shell input keyevent KEYCODE_SLEEP
asleep=""
for _ in $(seq 1 20); do
  adb shell dumpsys power | grep -qE "mWakefulness=(Asleep|Dozing)" && { asleep=yes; break; }
  sleep 0.5
done
[ -n "$asleep" ] || fail "the screen didn't go off"
echo "The screen is off: $(adb shell dumpsys power | grep -oE 'mWakefulness=[A-Za-z]+')"
sleep 2 # the screen stopped; anything it would drop goes now
tone 3 > "$OUT/tone-talker-3.log" 2>&1 || { cat "$OUT/tone-talker-3.log"; fail "the screen-off tone talker's Turn failed"; }
seen 10 "Heard a Turn from [0-9]+, spurt 0: 150 Frames, seq 0 to 149, codec 0$" || fail "with the screen off, the app didn't hear all 150 Frames"
seen 10 "Turn played: [0-9]+ Frames" || fail "with the screen off, the player didn't play the Turn"
tail -n +"$from" "$log" | grep -E "Heard a Turn from|Turn played:|Notification: "
adb shell dumpsys power | grep -qE "mWakefulness=(Asleep|Dozing)" || fail "the screen came on"
grep -qE "Notification: #$CH1, " "$log" || fail "the notification didn't name #$CH1"
# A headset's button, with the screen off: press to talk, press again 3 s later to end. Sent
# through the media session service, as a Bluetooth headset's are: `input keyevent` would
# queue them for the stopped screen.
mark
nana_mark
adb shell cmd media_session dispatch headsethook # a wired headset's button
seen 5 "Headset button: talk$" || fail "the headset button didn't talk"
seen 5 "Screen: TALKING$" || fail "the headset button's Turn wasn't granted"
sleep 3
adb shell cmd media_session dispatch play-pause # a Bluetooth one's
seen 5 "Headset button: end$" || fail "the second press didn't end the Turn"
line=$(nana_heard_app) || fail "Nana didn't hear the headset's Turn"
echo "$line"
frames=$(echo "$line" | sed -nE 's/.*: ([0-9]+) Frames.*/\1/p')
# 3 s between TALKING and the second press, and the Pre-roll before it: 150 Frames and more.
[ -n "$frames" ] && [ "$frames" -ge 140 ] && [ "$frames" -le 250 ] || fail "Nana heard ${frames:-no} Frames from the headset's Turn, expected 140 to 250"
# The screen on again: the notification, then the app back in front.
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
sleep 1
adb shell cmd statusbar expand-notifications
sleep 2
shot notification
adb shell cmd statusbar collapse
adb shell am start -W -n nz.chrisbarlow.popsradio/.MainActivity > /dev/null
sleep 2

# 5. A swipe left, across the middle of the screen: the next Channel.
w=$(adb shell wm size | grep -oE '[0-9]+x[0-9]+' | tail -1)
sw=${w%x*}; sh=${w#*x}
adb shell input swipe $(( sw * 4 / 5 )) $(( sh * 2 / 5 )) $(( sw / 5 )) $(( sh * 2 / 5 )) 200
seen 10 "Swipe: #$CH1 -> #$CH2$" || fail "the swipe didn't change Channel"
seen 10 "On #$CH2 as $NAME, with 1 on$" || fail "it didn't join #$CH2"

# 6. Large text on a phone 320 dp wide: twice the font size, and the density that makes 320 dp.
adb shell settings put system font_scale 2.0
adb shell wm density $(( sw * 160 / 320 ))
sleep 5
shot large-text-320dp
adb shell wm density reset
adb shell settings put system font_scale 1.0
sleep 3

# 7. The Account closed (#465, RFC 0008): a Steward suspends it through the admin API's local
#    twin. The connection closes with `closed`: CLOSED, its line where the newest Transcript
#    sits, the service let go and its notification saying CLOSED. A press only buzzes, since the
#    wait isn't over. Restored, it's back on #$CH2 at the next check, a minute after the close.
mark
status=$(admin POST /beta/accounts/first/suspend)
[ "$status" = 200 ] || { cat "$OUT/admin.json"; fail "couldn't suspend the Account: HTTP $status"; }
suspended=yes
seen 15 "The Account is closed \(closed with \`closed\`\): checking again in 60 s$" || fail "the app didn't see the Account close"
seen 5 "Screen: CLOSED$" || fail "no CLOSED"
seen 5 "Notification: #$CH2, CLOSED\. This Account isn't open just now\. Ask its Owner\., and the service lets go$" || fail "the notification didn't say CLOSED"
seen 5 "Radio service: off$" || fail "the service didn't let go"
adb shell uiautomator dump /sdcard/ui.xml > /dev/null
adb shell cat /sdcard/ui.xml | grep -qF "text=\"This Account isn't open just now. Ask its Owner.\"" || fail "no closed line on the screen"
sleep 1
shot closed
adb shell cmd statusbar expand-notifications
sleep 2
shot closed-notification
adb shell cmd statusbar collapse
sleep 1
mark
adb shell input swipe "$x" "$y" "$x" "$y" 300 # a press of the talk button
sleep 2
tail -n +"$from" "$log" | grep -q "Fetching the Channel list" && fail "a press fetched the list before Retry-After"
status=$(admin POST /beta/accounts/first/restore)
[ "$status" = 200 ] || { cat "$OUT/admin.json"; fail "couldn't restore the Account: HTTP $status"; }
suspended=""
seen 75 "The Account is open again$" || fail "it didn't see the Account open again"
seen 15 "On #$CH2 as $NAME, with 1 on$" || fail "it isn't back on #$CH2"
echo "Closed, then open again:"
grep -E "Account is (closed|open)|Not fetching|Screen: CLOSED|lets go" "$log" | tail -n 8

# 8. Leave, from the Channel list under the Channel's name: off the Channel, the service stopped.
mark
tap() {
  adb shell uiautomator dump /sdcard/ui.xml > /dev/null
  b=$(adb shell cat /sdcard/ui.xml | grep -oiE "text=\"$1[^\"]*\"[^>]*bounds=\"\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]\"" | grep -oE '\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]' | head -1)
  [ -n "$b" ] || return 1
  read -r x1 y1 x2 y2 <<< "$(echo "$b" | tr -c '0-9' ' ')"
  adb shell input tap $(( (x1 + x2) / 2 )) $(( (y1 + y2) / 2 ))
}
tap "#$CH2" || fail "no Channel name to tap"
sleep 1
shot channel-list
tap "Leave" || fail "no Leave in the Channel list"
seen 5 "Leaving #$CH2$" || fail "it didn't leave"
seen 5 "Radio service: off$" || fail "the service didn't stop"
sleep 1
! adb shell dumpsys activity services nz.chrisbarlow.popsradio/.RadioService | grep -q "ServiceRecord" || fail "RadioService is still running"

echo "--- the app"; cat "$log"
echo "All checks passed"
