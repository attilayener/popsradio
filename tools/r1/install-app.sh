#!/usr/bin/env bash
# Install the Pop's Radio app on a flashed R1, name it, make its two-button home
# screen (Pop's Radio, Zello) the R1's home app, grant it root (for the side button),
# and turn off the lock screen and LineageOS's "Discover Trust" hint, and stop it waking itself after screen-off.
# It also sets the display and text size to small, and turns on adb over Wi-Fi (port 5555).
# Restart the R1 afterwards to clear any Trust alert already showing.
#
# Usage: install-app.sh <adb serial> "<name>" [channel]     e.g. install-app.sh 9191... "R1 B" family
# Build the APK first: cd android && ./gradlew assembleDebug
# Undo the lock screen: adb shell locksettings set-disabled false
# Undo the home screen: adb shell cmd role add-role-holder android.app.role.HOME app.olauncher 0
#   (or remove the app: adb shell pm uninstall nz.chrisbarlow.popsradio)
set -euo pipefail
serial=${1:?Usage: $0 <adb serial> "<name>" [channel]}
name=${2:?Usage: $0 <adb serial> "<name>" [channel]}
channel=${3:-family}
adb=(adb -s "$serial")
apk="$(cd "$(dirname "$0")/../../android" && pwd)/app/build/outputs/apk/debug/app-debug.apk"
pkg=nz.chrisbarlow.popsradio

[[ -f $apk ]] || { echo "No APK at $apk. Build it first: cd android && ./gradlew assembleDebug" >&2; exit 1; }
# -g grants the microphone (RECORD_AUDIO) at install, so nobody taps a dialog on the R1.
"${adb[@]}" install -r -g "$apk"
"${adb[@]}" shell cmd role add-role-holder android.app.role.HOME "$pkg" 0
# Root for the app, so the side button can wake a sleeping R1 and start a Turn in one
# press (#97: the app reads the button's input device while the screen is asleep).
uid=$("${adb[@]}" shell pm list packages -U "$pkg" | sed -n 's/.*uid://p' | tr -d '\r')
[[ $uid =~ ^[0-9]+$ ]] || { echo "No uid for $pkg, so it can't be granted root" >&2; exit 1; }
"${adb[@]}" shell su -c "'magisk --sqlite \"REPLACE INTO policies (uid,policy,until,logging,notification) VALUES($uid,2,0,1,0)\"'"
# No lock screen: waking the R1 goes straight to the buttons. (No PIN is set on these R1s.)
"${adb[@]}" shell locksettings set-disabled true
# Hide LineageOS's "Discover Trust" hint, which sat on the lock screen. It clears
# after the next restart; Trust's security checks stay on.
"${adb[@]}" shell content insert --uri content://lineagesettings/system --bind name:s:trust_interface_hinted --bind value:s:1
"${adb[@]}" shell content insert --uri content://lineagesettings/secure --bind name:s:trust_notifications --bind value:s:0
# Let it sleep. Without these, it woke 5 s after every screen-off: SystemUI woke from
# "dozing" (WAKE_REASON_GESTURE, BOUNCER_DOZING), apparently to show Trust's
# "This build was signed with public keys" warning. Trust's warnings off, dozing off,
# and no staying awake on charge.
"${adb[@]}" shell content insert --uri content://lineagesettings/secure --bind name:s:trust_warnings --bind value:s:0
for k in doze_enabled doze_always_on doze_pulse_on_pick_up doze_tap_gesture doze_double_tap_gesture doze_wake_screen_gesture doze_wake_display_gesture; do
  "${adb[@]}" shell settings put secure "$k" 0
done
"${adb[@]}" shell settings put global stay_on_while_plugged_in 0
# Display size and text size "small" (Android's 0.85 steps), as on R1 A and B: more of a
# Transcript fits a line, and the R1's small dialogs (such as "Allow wireless debugging")
# fit with their buttons on screen. Undo: adb shell wm density reset; settings put system font_scale 1.0
"${adb[@]}" shell wm density 272
"${adb[@]}" shell settings put system font_scale 0.85
# adb over Wi-Fi on port 5555 from now on, kept across restarts, so the R1 updates without
# a cable (see android/README.md, "Update an R1 over Wi-Fi", for the trade-off and undo).
"${adb[@]}" shell su -c "'setprop persist.adb.tcp.port 5555'"
"${adb[@]}" shell input keyevent KEYCODE_WAKEUP
"${adb[@]}" shell wm dismiss-keyguard
# The name and channel are remembered by the app. Spaces must be escaped for adb's shell.
"${adb[@]}" shell am start -n "$pkg/.MainActivity" --es name "'${name//\'/}'" --es channel "$channel" >/dev/null
sleep 5
echo "Home app: $("${adb[@]}" shell cmd role get-role-holders android.app.role.HOME)"
"${adb[@]}" shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1
echo "Radio screen: $("${adb[@]}" shell cat /sdcard/ui.xml | grep -oE 'text="[^"]+"' | head -3 | tr '\n' ' ')"
"${adb[@]}" shell input keyevent KEYCODE_HOME
