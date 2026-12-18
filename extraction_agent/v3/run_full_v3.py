#!/usr/bin/env python3
"""SongKG-v3 独立目录全辞典抽取入口（支持 --stage1-only 与 --resume-from-silver）。

安全边界：
- 只读打开《宋代官制辞典》chapter1t12，绝不触碰任何历史正式库。
- 每次运行使用 output/v3 下的独立目录。--legacy-stage1 只导入完整的早期抽取记录。
- --resume-stage3 校验已有词条及身份决定，重建临时图后只做结构核查。
"""

from __future__ import annotations

import argparse
import fcntl
from datetime import datetime
import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from extraction_agent.v3 import pipeline_v3  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="Run SongKG-v3 full-dictionary extraction in an isolated directory.")
    parser.add_argument("--run-name", default=None, help="Isolated output subdir under output/v3/")
    parser.add_argument("--provider", default="gpt6sol", choices=["gpt6sol", "deepseek", "sub2api"])
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--dynamic-identities", action="store_true",
                        help="Experiment: review remaining identities with dictionary retrieval in Stage 2.")
    parser.add_argument("--adaptive-min-chars", type=int, default=300)
    parser.add_argument("--run-seed", default="v3c0")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--stage1-only", action="store_true", help="Stop after extracting the requested entries.")
    mode.add_argument("--resume-from-silver", action="store_true", help="Validate Stage 1 and run Stages 2 and 3.")
    mode.add_argument("--legacy-stage1", type=Path, help="Import completed original V3 entries into a fresh run.")
    mode.add_argument("--resume-stage3", action="store_true", help="Replay saved identities and resume graph review.")
    mode.add_argument("--review-identities-from", type=Path, metavar="SILVER",
                      help="Reuse archived Stage 1 and global ER; review pending occurrences and run Stage 3 in a fresh directory.")
    parser.add_argument("--dict-db", default=str(pipeline_v3.DICT_DB_DEFAULT), help="Read-only path to song_bureaucracy_dictionary_ch1t12.db")
    parser.add_argument("--limit", type=int, default=0, help="Optional limit for smoke testing (0 = all 5,252 entries).")
    parser.add_argument("--entry-ids", type=int, nargs="+", help="Run only these dictionary entries")
    args = parser.parse_args()
    if args.workers < 1 or args.limit < 0:
        parser.error("workers 必须为正，limit 不能为负")
    if (args.resume_stage3 or args.resume_from_silver) and not args.run_name:
        parser.error("继续运行时请用 --run-name 指定已有运行目录")
    if args.entry_ids and args.limit:
        parser.error("--entry-ids 与 --limit 只选一个")
    args.run_name = args.run_name or datetime.now().strftime("full_v3_%Y%m%d_%H%M%S_%f")
    if Path(args.run_name).name != args.run_name or args.run_name in ("", ".", ".."):
        parser.error("run-name 必须是独立目录名")
    run_dir = pipeline_v3.OUT_ROOT / args.run_name
    run_dir.mkdir(parents=True, exist_ok=True)
    with (run_dir / ".extraction.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            parser.error("此目录已有抽取进程")
        run(args)


def run(args) -> None:
    dict_db_path = Path(args.dict_db)
    by_id, _ = pipeline_v3.load_dictionary_index(dict_db_path)
    entries = [by_id[eid] for eid in sorted(by_id)]
    if args.entry_ids:
        entries = [by_id[k] for k in dict.fromkeys(args.entry_ids)]
    if args.limit > 0:
        entries = entries[: args.limit]

    cfg = pipeline_v3.V3Config(
        run_name=args.run_name,
        provider=args.provider,
        temperature=0.0,
        run_seed=args.run_seed,
        max_workers=args.workers,
        adaptive_min_chars=args.adaptive_min_chars,
        dict_db_path=dict_db_path,
    )
    print(
        f"=== SongKG-v3 FULL RUN START | run_name={args.run_name} | entries={len(entries)} "
        f"| stage1_only={args.stage1_only} | resume_from_silver={args.resume_from_silver} | workers={args.workers} ===",
        flush=True,
    )
    res = pipeline_v3.run_v3(
        entries, cfg, stage1_only=args.stage1_only, resume_from_silver=args.resume_from_silver,
        legacy_stage1=args.legacy_stage1, resume_stage3=args.resume_stage3,
        review_identities_from=args.review_identities_from, dynamic_identities=args.dynamic_identities,
    )
    print("=== SongKG-v3 RUN COMPLETE ===", flush=True)
    print(json.dumps(res, ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    main()
