#!/usr/bin/env bash
# Install the Pop's Radio app on a flashed R1, name it, make its two-button home
# screen (Pop's Radio, Zello) the R1's home app, and turn off the lock screen and
# LineageOS's "Discover Trust" hint.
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
"${adb[@]}" install -r "$apk"
"${adb[@]}" shell cmd role add-role-holder android.app.role.HOME "$pkg" 0
# No lock screen: waking the R1 goes straight to the buttons. (No PIN is set on these R1s.)
"${adb[@]}" shell locksettings set-disabled true
# Hide LineageOS's "Discover Trust" hint, which sat on the lock screen. It clears
# after the next restart; Trust's security checks stay on.
"${adb[@]}" shell content insert --uri content://lineagesettings/system --bind name:s:trust_interface_hinted --bind value:s:1
"${adb[@]}" shell content insert --uri content://lineagesettings/secure --bind name:s:trust_notifications --bind value:s:0
"${adb[@]}" shell input keyevent KEYCODE_WAKEUP
"${adb[@]}" shell wm dismiss-keyguard
# The name and channel are remembered by the app. Spaces must be escaped for adb's shell.
"${adb[@]}" shell am start -n "$pkg/.MainActivity" --es name "'${name//\'/}'" --es channel "$channel" >/dev/null
sleep 5
echo "Home app: $("${adb[@]}" shell cmd role get-role-holders android.app.role.HOME)"
"${adb[@]}" shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1
echo "Radio screen: $("${adb[@]}" shell cat /sdcard/ui.xml | grep -oE 'text="[^"]+"' | head -3 | tr '\n' ' ')"
"${adb[@]}" shell input keyevent KEYCODE_HOME
