#!/usr/bin/env bash
# The phone app signing in on an emulator (#435), against a local Channel service with
# Cloudflare Access played by android/ci/play-access.mjs. Run from the repo root with the
# emulator up and `wrangler dev` started with ADMIN_PLACEHOLDER on and
# ACCESS_CERTS_URL=http://127.0.0.1:$CERTS_PORT/certs:
#
#   BASE=http://127.0.0.1:8787 TOKEN=... APK=app-phone-debug.apk EMU_BASE=ws://10.0.2.2:8787 \
#     OUT=build/phone-sign-in bash android/ci/phone-sign-in.sh
#
#   BASE, TOKEN, APK, EMU_BASE, OUT  as for phone-on-channel.sh
#   ACCESS_PORT  where Access is played, 8799 unless set; the emulator reaches it at 10.0.2.2
#   CERTS_PORT   where its certs are served, 8798 unless set: wrangler dev's ACCESS_CERTS_URL
#   ANDROID_SERIAL  picks the emulator, if adb sees more than one device
#
# 1. The pairing screen, with "Or sign in, if an Admin has added you" and Sign in beneath the code.
# 2. Sign in, tapped: the app finds Access from the sign-in URL's 401, registers, and opens the
#    authorization-code flow with PKCE S256 in a Custom Tab (Chrome). Access, played, sends it
#    straight back with a code; the app swaps it for a token, sends POST /radio/sign-in with
#    `Authorization: Bearer` and no Origin, and revokes the token. The Person has no Channels
#    yet: "Signed in as …. Ask an Admin to give you Channels", and no Pairing code.
# 3. The Owner gives the Person a Channel: within 15 s the app joins it by reference.
# 4. A Turn, held 3 s on the talk button: the scripted Member Nana hears it.
# 5. Sign out, from the Channel list's settings, asked once: off the Channel, a new Radio key,
#    and the pairing screen with a new code. Nana sees it leave.
set -euo pipefail

: "${BASE:?}" "${TOKEN:?}" "${APK:?}" "${EMU_BASE:?}" "${OUT:?}"
ACCESS_PORT=${ACCESS_PORT:-8799}
CERTS_PORT=${CERTS_PORT:-8798}
here=$(cd "$(dirname "$0")/../.." && pwd)
mkdir -p "$OUT"
log="$OUT/app.log"
CH=android-435
RUN=$(head -c 4 /dev/urandom | od -An -tx1 | tr -d ' \n')
EMAIL="pat-$RUN@example.com"

fail() { echo "FAILED: $*"; echo "--- the app"; cat "$log" || true; echo "--- Access"; cat "$OUT/access.log" || true; exit 1; }
from=1
mark() { from=$(( $(wc -l < "$log") + 1 )); }
seen() { for _ in $(seq 1 $(( $1 * 2 ))); do tail -n +"$from" "$log" | grep -qE "$2" && return 0; sleep 0.5; done; return 1; }
shot() { adb exec-out screencap -p > "$OUT/$1.png"; echo "Screenshot $1.png"; }
ui() { adb shell uiautomator dump /sdcard/ui.xml > /dev/null; adb shell cat /sdcard/ui.xml; }
# Taps the view whose text is exactly $1, in any case (a dialog's buttons may be in capitals).
tap() {
  local b
  b=$(ui | grep -oiE "text=\"$1\"[^>]*bounds=\"\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]\"" | grep -oE '\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]' | head -1)
  [ -n "$b" ] || return 1
  read -r x1 y1 x2 y2 <<< "$(echo "$b" | tr -c '0-9' ' ')"
  adb shell input tap $(( (x1 + x2) / 2 )) $(( (y1 + y2) / 2 ))
}
# Back puts the keyboard away, but only while it shows: otherwise it would close the app.
hideKeyboard() { adb shell dumpsys input_method | grep -q "mInputShown=true" && adb shell input keyevent KEYCODE_BACK; return 0; }
accessState() { curl -s "http://127.0.0.1:$ACCESS_PORT/_test/state"; }

# A Channel of this run's own, and Nana on it.
status=$(curl -s -o "$OUT/admin.json" -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data "{\"name\":\"$CH-$RUN\"}" "$BASE/admin/channels?token=$TOKEN")
[ "$status" = 201 ] || { cat "$OUT/admin.json"; fail "couldn't make #$CH-$RUN: HTTP $status"; }
CH="$CH-$RUN"
ref=$(jq -r .ref "$OUT/admin.json")
BASE=$BASE TOKEN=$TOKEN nohup node "$here/ios/ci/second-member.mjs" "$CH" Nana > "$OUT/nana.log" 2>&1 &
nana=$!

# Access, played, with the Person in the first Account and no Channels yet.
BASE=$BASE PORT=$ACCESS_PORT CERTS_PORT=$CERTS_PORT PUBLIC="http://10.0.2.2:$ACCESS_PORT" EMAIL="$EMAIL" CHANNELS="$ref" \
  nohup node "$here/android/ci/play-access.mjs" > "$OUT/access.log" 2>&1 &
access=$!
logcat=""
cleanup() {
  kill "$nana" "$access" 2>/dev/null || true
  [ -z "$logcat" ] || kill "$logcat" 2>/dev/null || true
}
trap cleanup EXIT
for _ in $(seq 1 30); do grep -q "Access is up" "$OUT/access.log" && break; kill -0 "$access" 2>/dev/null || break; sleep 0.5; done
grep -q "Access is up" "$OUT/access.log" || fail "Access didn't start"
cat "$OUT/access.log"

# Chrome without its first-run screens, so the Custom Tab goes straight to the page.
adb shell am set-debug-app --persistent com.android.chrome
adb shell "echo '_ --disable-fre --no-default-browser-check --no-first-run' > /data/local/tmp/chrome-command-line"

# 1. A new Radio: the pairing screen with the sign-in beneath.
adb install -r -g "$APK" > /dev/null
adb shell pm clear nz.chrisbarlow.popsradio > /dev/null
adb shell pm grant nz.chrisbarlow.popsradio android.permission.RECORD_AUDIO
adb shell pm grant nz.chrisbarlow.popsradio android.permission.POST_NOTIFICATIONS
adb logcat -c
adb logcat -v tag -s PopsRadio:I PopsKey:I PopsChannel:I > "$log" 2>&1 &
logcat=$!
adb shell am start -W -n nz.chrisbarlow.popsradio/.MainActivity --es service "$EMU_BASE" \
  --es signin "http://10.0.2.2:$ACCESS_PORT/radio/sign-in" --es mic tone > /dev/null
seen 30 "Pairing code [2-9A-HJKMNP-TV-Z]{6}$" || fail "no Pairing code"
key1=$(sed -nE 's/.*New Radio key ([A-Za-z0-9_-]{43}),.*/\1/p' "$log" | tail -1)
[ -n "$key1" ] || fail "no Radio key in the log"
echo "The pairing screen, key ${key1:0:8}…"
ui | grep -qF 'text="Or sign in, if an Admin has added you"' || fail "no sign-in beneath the Pairing code"
hideKeyboard
sleep 1
shot sign-in-1-pairing

# 2. Sign in, through the Custom Tab. The name: the phone's model to start with; this run's own,
#    so runs don't share it.
nameBounds=$(ui | grep -oE 'class="android.widget.EditText"[^>]*bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' | grep -oE '\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]' | head -1)
[ -n "$nameBounds" ] || fail "no name field"
read -r x1 y1 x2 y2 <<< "$(echo "$nameBounds" | tr -c '0-9' ' ')"
adb shell input tap $(( (x1 + x2) / 2 )) $(( (y1 + y2) / 2 ))
adb shell input keyevent KEYCODE_MOVE_END
for _ in $(seq 1 40); do adb shell input keyevent KEYCODE_DEL; done
adb shell input text "Pat%sphone%s$RUN"
hideKeyboard
sleep 1
NAME="Pat phone $RUN"
mark
tap "Sign in" || fail "no Sign in button"
seen 30 "Sign in: the provider gave a token$" || fail "the Custom Tab didn't come back with a code"
seen 15 "Signed in as $EMAIL, in .+, as $NAME$" || fail "didn't sign in"
seen 15 "No Channels yet: Signed in as $EMAIL\. Ask an Admin to give you Channels$" || fail "no 'Ask an Admin to give you Channels'"
tail -n +"$from" "$log" | grep -E "^I/PopsRadio.*(Sign in|Signed in|No Channels)"
sleep 2
ui | grep -qF "text=\"Signed in as $EMAIL. Ask an Admin to give you Channels\"" || fail "the line isn't on the screen"
ui | grep -qE 'text="[2-9A-HJKMNP-TV-Z]{3} [2-9A-HJKMNP-TV-Z]{3}"' && fail "a Pairing code shows while signed in"
shot sign-in-2-no-channels
state=$(accessState)
echo "Access saw: $state"
[ "$(echo "$state" | jq '.registered')" = 1 ] || fail "the app didn't register once"
[ "$(echo "$state" | jq '.authorized')" = 1 ] || fail "no authorization with PKCE S256"
[ "$(echo "$state" | jq '.tokens')" = 1 ] || fail "no token swapped for the code"
[ "$(echo "$state" | jq '.signIns | length')" = 1 ] || fail "not one sign-in with a Bearer token"
[ "$(echo "$state" | jq '.signIns[0].status')" = 200 ] || fail "the sign-in wasn't 200"
[ "$(echo "$state" | jq '.signIns[0].origin')" = null ] || fail "the app sent an Origin"
[ "$(echo "$state" | jq '.refusedSignIns')" = 1 ] || fail "discovery didn't start from the sign-in URL's 401"
for _ in $(seq 1 10); do [ "$(accessState | jq '.revoked')" = 1 ] && break; sleep 0.5; done
[ "$(accessState | jq '.revoked')" = 1 ] || fail "the token wasn't revoked"
echo "Discovery from the 401, a public client, PKCE S256, Bearer with no Origin, and the token revoked"

# 3. The Owner gives the Person the Channel: the app looks again within 15 s and joins it.
mark
[ "$(curl -s -X POST "http://127.0.0.1:$ACCESS_PORT/_test/give" | jq .status)" = 200 ] || fail "the Owner couldn't give the Channel"
seen 25 "Joining #$CH \($ref\) of #$CH$" || fail "it didn't join #$CH by reference"
seen 15 "On #$CH as $NAME, with 2 on$" || fail "it isn't on #$CH with Nana"
seen 10 "Screen: READY$" || fail "no READY"
sleep 1
shot sign-in-3-channel

# 4. A Turn: the talk button held 3 s.
bounds=$(ui | grep -oE 'text="HOLD TO TALK"[^>]*bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' | grep -oE '\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]')
[ -n "$bounds" ] || fail "no HOLD TO TALK button on screen"
read -r x1 y1 x2 y2 <<< "$(echo "$bounds" | tr -c '0-9' ' ')"
x=$(( (x1 + x2) / 2 )); y=$(( (y1 + y2) / 2 ))
mark
adb shell input motionevent DOWN "$x" "$y"
seen 5 "Screen: TALKING$" || { adb shell input motionevent UP "$x" "$y"; fail "no TALKING"; }
sleep 3
adb shell input motionevent UP "$x" "$y"
for _ in $(seq 1 20); do grep -q "Nana heard a Turn from" "$OUT/nana.log" && break; sleep 0.5; done
line=$(grep -E "Nana heard a Turn from id [0-9]+, spurt 0: [0-9]+ Frames" "$OUT/nana.log" | tail -1) || true
echo "${line:-Nana heard nothing}"
frames=$(echo "$line" | sed -nE 's/.*spurt 0: ([0-9]+) Frames.*/\1/p')
[ -n "$frames" ] && [ "$frames" -ge 120 ] || fail "Nana heard ${frames:-no} Frames, expected about 150"

# 5. Sign out, from the settings under the Channel's name: asked once.
tap "#$CH ▾" || fail "no Channel name to tap"
sleep 1
ui | grep -qF "Signed in as $EMAIL, in " || fail "the settings don't say who is signed in"
shot sign-in-4-settings
tap "Sign out" || fail "no Sign out in the settings"
sleep 1
ui | grep -qF 'text="This Radio will leave all your Channels"' || fail "Sign out didn't ask"
shot sign-in-5-sign-out-asks
mark
tap "Sign out" || fail "no Sign out to confirm"
seen 10 "Signed out: a new Radio key$" || fail "didn't sign out"
seen 10 "Leaving #$CH$" || fail "it didn't leave the Channel"
seen 20 "Pairing code [2-9A-HJKMNP-TV-Z]{6}$" || fail "no pairing screen after signing out"
key2=$(sed -nE 's/.*New Radio key ([A-Za-z0-9_-]{43}),.*/\1/p' "$log" | tail -1)
[ -n "$key2" ] && [ "$key2" != "$key1" ] || fail "no new Radio key"
echo "Signed out: new key ${key2:0:8}… (was ${key1:0:8}…)"
for _ in $(seq 1 20); do grep -qF "\"name\":\"$NAME\",\"present\":false" "$OUT/nana.log" && break; sleep 0.5; done
grep -qF "\"name\":\"$NAME\",\"present\":false" "$OUT/nana.log" || fail "Nana didn't see it leave"
sleep 1
ui | grep -qF 'text="Or sign in, if an Admin has added you"' || fail "no sign-in beneath the new code"
shot sign-in-6-signed-out

echo "--- the app"; cat "$log"
echo "All checks passed"
