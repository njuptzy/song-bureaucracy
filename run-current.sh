#!/usr/bin/env bash
# 从统一 main 代码启动当前系统；数据路径独立于代码工作区。
set -euo pipefail
REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
DATA_ROOT="${SONG_DATA_ROOT:-${HOME}/.codex/worktrees/e77f/song-bureaucracy}"
ENTRIES_DB="${SONG_ENTRIES_DB:-${DATA_ROOT}/data/database/song_bureaucracy_entries_ch1t12.db}"
DICT_DB="${SONG_DICT_DB:-${DATA_ROOT}/data/database/song_bureaucracy_dictionary_ch1t12.db}"
SOURCE_DB="${SONG_SOURCE_LINKS_DB:-${DATA_ROOT}/source_linking/.runtime/expanded-1020.db}"
HOST="${SONG_HOST:-127.0.0.1}"
PORT="${SONG_PORT:-8150}"
for db in "$ENTRIES_DB" "$DICT_DB" "$SOURCE_DB"; do
  if [[ ! -f "$db" ]]; then
    echo "数据文件不存在：$db" >&2
    exit 1
  fi
done
if [[ "${SONG_SKIP_BUILD:-0}" != "1" ]]; then
  if command -v pnpm >/dev/null 2>&1; then
    pnpm --dir "$REPO_DIR/vis/frontend" build
  else
    (cd "$REPO_DIR/vis/frontend" && node node_modules/vite/bin/vite.js build)
  fi
fi
exec python3 "$REPO_DIR/vis/backend/server.py" --host "$HOST" --port "$PORT" \
  --entries-db "$ENTRIES_DB" --dict-db "$DICT_DB" --dict-table chapter1t12 \
  --source-links-db "$SOURCE_DB" "$@"
