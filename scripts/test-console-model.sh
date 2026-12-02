#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
app="$fixture/ModelTests.app/Contents"
mkdir -p "$app/MacOS" "$app/Resources"
if [ "$#" -gt 0 ]; then
  ln -s "$1/Contents/Resources/Resources" "$app/Resources/Resources"
else
  demo="$app/Resources/Resources/demo"
  mkdir -p "$demo/bin"
  ln -s "$(pwd)/server" "$demo/server"
  ln -s "$(pwd)/shared" "$demo/shared"
  ln -s "$(command -v node)" "$demo/bin/node"
fi
/usr/bin/plutil -create xml1 "$app/Info.plist"
/usr/bin/plutil -insert CFBundleIdentifier -string 'cn.linlee.agent-console.model-tests' "$app/Info.plist"
/usr/bin/plutil -insert CFBundleExecutable -string 'ModelTests' "$app/Info.plist"
/usr/bin/plutil -insert CFBundlePackageType -string 'APPL' "$app/Info.plist"
mac=macos/Sources/AgentConsole
xcrun swiftc -target arm64-apple-macosx14.0 -swift-version 5 -parse-as-library \
  -module-cache-path /tmp/agent-console-plan-swift-cache \
  "$mac/Connection.swift" "$mac/Models.swift" "$mac/Design.swift" "$mac/PublicAccess.swift" \
  "$mac/SSHTransport.swift" tests/ConsoleModelTests.swift -o "$app/MacOS/ModelTests"
"$app/MacOS/ModelTests" "$(pwd)/tests/model_ssh_fixture.py" "$fixture"
