#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p .build
xcrun swiftc -swift-version 5 -parse-as-library -module-cache-path /tmp/agent-console-plan-swift-cache macos/Sources/AgentConsole/SSHTransport.swift tests/SSHTransportTests.swift -o .build/ssh-transport-tests
.build/ssh-transport-tests tests/ssh_fixture.py
