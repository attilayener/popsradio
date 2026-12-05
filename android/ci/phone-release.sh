#!/usr/bin/env bash
# Builds the phone flavour's signed release APK and checks it (#431). The release workflow
# (.github/workflows/android-phone-release.yml) runs it with the release key from GitHub
# secrets; CI runs it with a throwaway key made on the runner, so the same steps are checked
# on every pull request. Run from the repo root:
#
#   ANDROID_KEYSTORE_B64=... ANDROID_KEYSTORE_PASSWORD=... ANDROID_KEY_ALIAS=... \
#     ANDROID_KEY_PASSWORD=... VERSION_CODE=7 OUT=build/release bash android/ci/phone-release.sh
#
#   ANDROID_*     the release key: the keystore, base64, and its passwords and alias.
#                 Gradle reads them from the environment (app/build.gradle.kts)
#   VERSION_CODE  the APK's versionCode, which must go up with every release; 1 unless given
#   OUT           where the signed APK goes, as pops-radio-phone.apk, with its SHA-256
#   ANDROID_HOME  the Android SDK, with build-tools 37.0.0 (for apksigner)
#
# It fails if the APK isn't signed, if apksigner doesn't verify it, or if it carries the
# shared test token from android/secrets.properties (TEMPORARY(hack day)): a release APK is
# public. It never prints the key or its passwords.
set -euo pipefail

for v in ANDROID_KEYSTORE_B64 ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_ALIAS ANDROID_KEY_PASSWORD; do
  [[ -n ${!v:-} ]] || { echo "FAILED: $v isn't set, so the APK would come out unsigned"; exit 1; }
done
: "${OUT:?}" "${ANDROID_HOME:?}"
VERSION_CODE=${VERSION_CODE:-1}
here=$(cd "$(dirname "$0")/../.." && pwd)
apksigner="$ANDROID_HOME/build-tools/37.0.0/apksigner"

# No daemon and no configuration cache, so the decoded keystore and its passwords end with
# this build (app/build.gradle.kts).
(cd "$here/android" && ./gradlew assemblePhoneRelease \
  -Ppopsradio.versionCode="$VERSION_CODE" -Ppopsradio.versionName="phone-$VERSION_CODE" \
  --no-daemon --no-configuration-cache)

apk="$here/android/app/build/outputs/apk/phone/release/app-phone-release.apk"
[[ -f $apk ]] || { echo "FAILED: no signed APK at $apk"; ls "$(dirname "$apk")" || true; exit 1; }

echo "--- apksigner verify"
"$apksigner" verify --verbose --print-certs "$apk" | grep -v -i '^WARNING:'

# TEMPORARY(hack day): the shared test token is baked into debug builds only.
token=$(sed -n 's/^popsradio\.token=//p' "$here/android/secrets.properties" 2>/dev/null || true)
if [[ -n $token ]]; then
  # A count, not grep -q: -q stops at the first match, and unzip's SIGPIPE would then fail the
  # pipe and pass the check.
  found=$(unzip -p "$apk" 'classes*.dex' | grep -a -c -F -- "$token" || true)
  [[ $found == 0 ]] || { echo "FAILED: the release APK carries the test token"; exit 1; }
  echo "The test token isn't in the APK"
else
  echo "No test token in android/secrets.properties, so none to look for"
fi

mkdir -p "$OUT"
cp "$apk" "$OUT/pops-radio-phone.apk"
(cd "$OUT" && sha256sum pops-radio-phone.apk > pops-radio-phone.apk.sha256)
echo "--- $OUT"
cat "$OUT/pops-radio-phone.apk.sha256"
