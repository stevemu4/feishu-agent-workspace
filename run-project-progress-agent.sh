#!/bin/zsh
set -euo pipefail
cd "/Users/fiora/Applications/agent项目库/项目管理代码库"
exec /Users/fiora/.local/node/node-v26.2.0-darwin-arm64/bin/node --experimental-strip-types src/feishu/main.ts
