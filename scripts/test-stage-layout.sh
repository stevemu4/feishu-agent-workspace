#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p .build
xcrun swiftc -swift-version 5 -parse-as-library -module-cache-path /tmp/agent-console-plan-swift-cache macos/Sources/AgentConsole/StageLayout.swift tests/StageLayoutTests.swift -o .build/stage-layout-tests
.build/stage-layout-tests
