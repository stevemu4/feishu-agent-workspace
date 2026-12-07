#!/bin/zsh
set -euo pipefail

ROOT="/Users/fiora/Applications/agent项目库/消费日报代码库"
NODE="/Users/fiora/.local/node/node-v26.2.0-darwin-arm64/bin/node"

cd "$ROOT"
mkdir -p runtime
echo "$$" > runtime/bot.pid

exec "$NODE" src/index.js
