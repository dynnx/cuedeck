#!/bin/sh
# Builds CueDeck for TestFlight and uploads it to App Store Connect, in one command.
#
#   ios/scripts/testflight.sh            build, check and upload
#   ios/scripts/testflight.sh --check    build and check only; nothing is uploaded
#
# Before the first upload, create the app on appstoreconnect.apple.com (docs/STORE.md).
# It signs in with the App Store Connect key in ~/.secrets/asc.env (ASC_KEY_PATH, ASC_KEY_ID,
# ASC_ISSUER_ID). Each upload gets a new build number, the date and time, and a new temporary folder.
set -eu

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
[ -f "$HOME/.secrets/asc.env" ] || { echo "No App Store Connect key: ~/.secrets/asc.env is missing"; exit 1; }
# shellcheck disable=SC1091
. "$HOME/.secrets/asc.env"
OUT=$(mktemp -d -t cuedeck-testflight)
BUILD=$(date +%Y%m%d%H%M)

echo "== Web parts"
(cd "$ROOT" && node scripts/safari.mjs)

run() { # the step's name, then the xcodebuild arguments
  what=$1
  shift
  if ! xcodebuild "$@" -allowProvisioningUpdates -authenticationKeyPath "$ASC_KEY_PATH" \
    -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID" > "$OUT/$what.log" 2>&1; then
    grep -E "error:" "$OUT/$what.log" | sort -u | head -20
    echo "The $what step failed; full log: $OUT/$what.log"
    exit 1
  fi
}

echo "== Building (build $BUILD)"
run archive -project "$ROOT/ios/CueDeck.xcodeproj" -scheme CueDeck -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$OUT/CueDeck.xcarchive" CURRENT_PROJECT_VERSION="$BUILD" archive

APP="$OUT/CueDeck.xcarchive/Products/Applications/CueDeck.app"
[ -f "$APP/PrivacyInfo.xcprivacy" ] || { echo "The app has no privacy manifest; Apple refuses uploads without one"; exit 1; }
codesign --verify --deep --strict "$APP"
echo "   $(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Info.plist") ($BUILD), $(du -sh "$APP" | cut -f1)"
if [ "${1:-}" = "--check" ]; then
  echo "Checked; nothing was uploaded: $OUT/CueDeck.xcarchive"
  exit 0
fi

cat > "$OUT/export.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>signingStyle</key><string>automatic</string>
</dict></plist>
PLIST
echo "== Uploading to App Store Connect"
run upload -exportArchive -archivePath "$OUT/CueDeck.xcarchive" -exportOptionsPlist "$OUT/export.plist" -exportPath "$OUT/export"
echo "Uploaded. It shows under TestFlight on appstoreconnect.apple.com in a few minutes."
