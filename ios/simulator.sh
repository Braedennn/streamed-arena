#!/bin/bash
set -euo pipefail
out="$RUNNER_TEMP/simulator"
device=$(xcrun simctl list devices available -j | python3 -c 'import json,sys; print(next(d["udid"] for k,devices in json.load(sys.stdin)["devices"].items() if "iOS" in k for d in devices if d["name"].startswith("iPhone")))')
xcrun simctl bootstatus "$device" -b
xcodebuild -quiet -project ios/App/App.xcodeproj -scheme App -configuration Release \
  -destination "platform=iOS Simulator,id=$device" -derivedDataPath "$out" \
  ONLY_ACTIVE_ARCH=YES ARCHS=arm64 build
xcrun simctl install "$device" "$out/Build/Products/Release-iphonesimulator/App.app"
xcrun simctl launch --stdout="$RUNNER_TEMP/arena.out" --stderr="$RUNNER_TEMP/arena.err" "$device" com.streamed.arena
for attempt in {1..45}; do
  if curl -fs --max-time 4 http://127.0.0.1:3002/phone | grep 'Search teams or leagues' >/dev/null; then
    sleep 10
    xcrun simctl io "$device" screenshot "$RUNNER_TEMP/iphone.png"
    exit 0
  fi
  sleep 2
done
xcrun simctl io "$device" screenshot "$RUNNER_TEMP/iphone.png"
tail -60 "$RUNNER_TEMP/arena.err" "$RUNNER_TEMP/arena.out" || true
xcrun simctl spawn "$device" log show --last 2m --predicate 'process == "App"' | tail -80
exit 1
