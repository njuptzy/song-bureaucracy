#!/usr/bin/env bash
# 从统一 main 代码启动当前系统；数据路径独立于代码工作区。
set -euo pipefail
REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
DATA_ROOT="${SONG_DATA_ROOT:-${HOME}/.codex/worktrees/e77f/song-bureaucracy}"
PORT="${SONG_PORT:-8156}"
# 固定各工作区的入口，缺库时由下方检查报错，避免把旧实体编号带到另一版。
case "$PORT" in
  8150) DEFAULT_DB="${DATA_ROOT}/data/database/song_bureaucracy_entries_ch1t12.db" ;;
  8155) DEFAULT_DB="${REPO_DIR}/output/v2_clean/full_ch1t12_v2_final/song_bureaucracy_v2.db" ;;
  *) DEFAULT_DB="${REPO_DIR}/output/v3/workspace/song_bureaucracy_v3.db" ;;
esac
ENTRIES_DB="${SONG_ENTRIES_DB:-$DEFAULT_DB}"
DICT_DB="${SONG_DICT_DB:-${DATA_ROOT}/data/database/song_bureaucracy_dictionary_ch1t12.db}"
SOURCE_DB="${SONG_SOURCE_LINKS_DB:-${DATA_ROOT}/source_linking/.runtime/expanded-1020.db}"
HOST="${SONG_HOST:-127.0.0.1}"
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
if [[ -z "${SONG_EVIDENCE_LLM_ENV_FILE:-}" && -f "${REPO_DIR}/extraction_agent/.env" ]]; then
  export SONG_EVIDENCE_LLM_ENV_FILE="${REPO_DIR}/extraction_agent/.env"
fi
export SONG_PHASE_LLM_MODEL="${SONG_PHASE_LLM_MODEL:-deepseek-chat}"
export SONG_AGENT_LLM_PROVIDER="${SONG_AGENT_LLM_PROVIDER:-deepseek}"
exec python3 "$REPO_DIR/vis/backend/server.py" --host "$HOST" --port "$PORT" \
  --entries-db "$ENTRIES_DB" --dict-db "$DICT_DB" --dict-table chapter1t12 \
  --source-links-db "$SOURCE_DB" "$@"
