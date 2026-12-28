#!/usr/bin/env bash
# Installs EarnTime on a phone connected over USB and makes it Device Owner.
# The phone must have NO accounts signed in (fresh factory reset, skip Google sign-in).
#   usage: scripts/setup-device.sh path/to/earntime.apk [adb-serial]
set -euo pipefail
APK=${1:?usage: $0 path/to/earntime.apk [adb-serial]}
ADB=(adb)
[ -n "${2:-}" ] && ADB+=(-s "$2")
PKG=com.earntime.app

echo "==> Phone: $("${ADB[@]}" shell getprop ro.product.manufacturer) $("${ADB[@]}" shell getprop ro.product.model), Android $("${ADB[@]}" shell getprop ro.build.version.release)"
owners=$("${ADB[@]}" shell dpm list-owners)
if ! grep -q "no owners" <<<"$owners" && ! grep -q "$PKG" <<<"$owners"; then
  echo "!! Another admin already manages this phone (e.g. Family Link):"
  echo "$owners"
  echo "   Remove it and factory reset first."
  exit 1
fi

echo "==> Installing app"
"${ADB[@]}" install -r -t "$APK"

echo "==> Making EarnTime Device Owner"
# Shortly after boot, Android may refuse with "already some accounts" even with no accounts;
# it accepts after a short while, so keep retrying for up to 2 minutes.
ok=0
for attempt in $(seq 1 12); do
  out=$("${ADB[@]}" shell dpm set-device-owner "$PKG/.AdminReceiver" 2>&1 || true)
  if grep -q "Success" <<<"$out" || "${ADB[@]}" shell dpm list-owners | grep -q "$PKG"; then ok=1; break; fi
  echo "    attempt $attempt: $(grep -m1 -oE 'IllegalStateException: .*|already an admin.*|Error.*' <<<"$out" || echo 'not yet')"
  sleep 10
done
[ $ok = 1 ] || { echo "!! Could not set Device Owner. Make sure no accounts are on the phone."; exit 1; }
echo "    Device Owner set"

echo "==> Allowing usage access and background running"
"${ADB[@]}" shell appops set "$PKG" GET_USAGE_STATS allow
"${ADB[@]}" shell dumpsys deviceidle whitelist "+$PKG" >/dev/null || true

echo "==> Opening the app"
"${ADB[@]}" shell am start -n "$PKG/.MainActivity" >/dev/null
echo "Done. Enter your server address and a pairing code from the control panel on the phone."
