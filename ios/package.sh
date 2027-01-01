#!/bin/bash
set -euo pipefail
version=$(node -p "require('./package.json').version")
out="$RUNNER_TEMP/device"
xcodebuild -quiet -project ios/App/App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath "$out" \
  MARKETING_VERSION="$version" CODE_SIGNING_ALLOWED=NO build
mkdir -p release/Payload
app=release/Payload/App.app
ditto "$out/Build/Products/Release-iphoneos/App.app" "$app"
test "$(plutil -extract CFBundleShortVersionString raw "$app/Info.plist")" = "$version"
test "$(plutil -extract CFBundleIdentifier raw "$app/Info.plist")" = com.streamed.arena
test -f "$app/public/nodejs-project/.next-standalone/server/app/phone.html"
test -f "$app/public/nodejs-project/phone.flag"
test -f "$app/Frameworks/NodeMobile.framework/NodeMobile"
lipo -verify_arch arm64 "$app/App"
if find "$app" \( -name personal-sources.json -o -name mirror-schedule.json -o -name '.env*' -o -name '*.p12' -o -name '*.node' \) | grep .; then
  echo "Unexpected local data or native build files" >&2
  exit 1
fi
cd release
zip -qry Streamed-Arena-iPhone.ipa Payload
unzip -tq Streamed-Arena-iPhone.ipa
shasum -a 256 Streamed-Arena-iPhone.ipa
