#!/usr/bin/env python3
"""SongKG-v2 独立目录全辞典抽取入口（支持 --stage1-only 与 --resume-from-silver）。

安全边界：
- 只读打开《宋代官制辞典》chapter1t12，绝不触碰任何历史正式库。
- 强制独立 run_name 目录（默认 full_ch1t12_gpt6sol），严禁复用 pilot 试抽目录。
- Stage 1 支持逐条追加 checkpoint 断点续跑；落盘后强制校验 5,252 条词条 ID 零遗漏/零重复，
  并基于真实 Stage 1 产出生成 silver/er_blocking_audit.json；overflow_blocks > 0 时硬熔断禁入 Stage 2。
"""

from __future__ import annotations

import argparse
import fcntl
import os
from tempfile import TemporaryDirectory
from datetime import datetime
import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from extraction_agent.v2_clean import pipeline_v2, stage5_conflict_adjudicator  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="Run SongKG-v2 full-dictionary extraction in an isolated directory.")
    parser.add_argument("--run-name", default=None, help="Isolated output subdir under output/v2_clean/")
    parser.add_argument("--provider", default="gpt6sol", choices=["gpt6sol", "deepseek", "sub2api"])
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--adaptive-min-chars", type=int, default=300)
    parser.add_argument("--run-seed", default="v2c0")
    parser.add_argument("--stage1-only", action="store_true", help="Stop after Stage 1 + real ER blocking audit.")
    parser.add_argument("--resume-from-silver", action="store_true", help="Validate existing stage1_bundles.jsonl and run Stage 2-4.")
    parser.add_argument("--skip-stage5", action="store_true", help="Skip Stage 5 LLM conflict adjudication after Stage 4.")
    parser.add_argument("--dict-db", default=str(pipeline_v2.DICT_DB_DEFAULT), help="Read-only path to song_bureaucracy_dictionary_ch1t12.db")
    parser.add_argument("--limit", type=int, default=0, help="Optional limit for smoke testing (0 = all 5,252 entries).")
    parser.add_argument("--entry-ids", type=int, nargs="+", help="Run only these dictionary entries")
    parser.add_argument("--resume-stage5", action="store_true", help="Continue adjudication from a completed Stage 4")
    args = parser.parse_args()
    if args.workers < 1 or args.limit < 0:
        parser.error("workers 必须为正，limit 不能为负")
    if args.resume_stage5 and (args.skip_stage5 or args.stage1_only or args.resume_from_silver):
        parser.error("--resume-stage5 需要直接运行第 5 阶段")
    if args.entry_ids and args.limit:
        parser.error("--entry-ids 与 --limit 只选一个")
    args.run_name = args.run_name or datetime.now().strftime("full_v2_%Y%m%d_%H%M%S_%f")
    if Path(args.run_name).name != args.run_name or args.run_name in ("", ".", ".."):
        parser.error("run-name 必须是独立目录名")
    run_dir = pipeline_v2.OUT_ROOT / args.run_name
    run_dir.mkdir(parents=True, exist_ok=True)
    with (run_dir / ".extraction.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            parser.error("此目录已有抽取进程")
        run(args, run_dir)


def run(args, run_dir: Path) -> None:
    final = run_dir / "song_bureaucracy_v2.db"
    snapshot = run_dir / "stage4.db"
    if final.exists():
        raise FileExistsError(f"此目录已有成品库：{final}")
    if not args.resume_stage5 and snapshot.exists():
        raise FileExistsError(f"已有阶段四结果；继续请用 --run-name {args.run_name} --resume-stage5")

    dict_db_path = Path(args.dict_db)
    by_id, _ = pipeline_v2.load_dictionary_index(dict_db_path)
    entries = [by_id[eid] for eid in sorted(by_id)]
    if args.entry_ids:
        entries = [by_id[k] for k in dict.fromkeys(args.entry_ids)]
    if args.limit > 0:
        entries = entries[: args.limit]

    cfg = pipeline_v2.CleanPipelineConfig(
        run_name=args.run_name,
        provider=args.provider,
        temperature=0.0,
        run_seed=args.run_seed,
        max_workers=args.workers,
        adaptive_min_chars=args.adaptive_min_chars,
        dict_db_path=dict_db_path,
    )
    print(
        f"=== SongKG-v2 FULL RUN START | run_name={args.run_name} | entries={len(entries)} "
        f"| stage1_only={args.stage1_only} | resume_from_silver={args.resume_from_silver} | workers={args.workers} ===",
        flush=True,
    )
    if args.resume_stage5:
        if not snapshot.is_file():
            raise FileNotFoundError(f"缺少阶段四结果 {snapshot}")
        res = json.loads((run_dir / "run_summary.json").read_text())
    else:
        res = pipeline_v2.run_v2_clean(entries, cfg, stage1_only=args.stage1_only,
                resume_from_silver=args.resume_from_silver,
                output_filename=final.name if args.skip_stage5 else snapshot.name)
    if not args.stage1_only and not args.skip_stage5:
        with TemporaryDirectory(dir=run_dir, prefix="judge-") as tmp:
            candidate = Path(tmp) / final.name
            stage5 = stage5_conflict_adjudicator.run_stage5_adjudication(
                snapshot, dict_db_path, provider=args.provider, workers=args.workers,
                candidate_db=candidate, in_place=False)
            if stage5["errors"]:
                raise RuntimeError(f"阶段五有未完成的裁决；可用 --run-name {args.run_name} --resume-stage5 继续")
            pipeline_v2.require_acceptance(pipeline_v2.verify_acceptance(candidate, by_id))
            os.link(candidate, final)
        res["stage5_adjudication"] = {**stage5, "target_db": str(final)}
        res["db_path"] = str(final)
        (run_dir / "run_summary.json").write_text(json.dumps(res, ensure_ascii=False, indent=2))
    print("=== SongKG-v2 RUN COMPLETE ===", flush=True)
    print(json.dumps(res, ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    main()
