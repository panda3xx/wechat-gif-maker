#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
echo "正在启动 微信 GIF 表情包制作工具 (WeChat GIF Maker)..."
node src/server.js --open
