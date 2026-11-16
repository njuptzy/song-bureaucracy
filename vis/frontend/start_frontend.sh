#!/usr/bin/env bash
# 构建前端并启动数据与修订服务；正式入口推荐仓库根 start_vis_server.sh
set -euo pipefail
cd "$(dirname "$0")"
if command -v pnpm >/dev/null 2>&1; then
  pnpm build
else
  node node_modules/vite/bin/vite.js build
fi
exec python3 ../backend/server.py "$@"
