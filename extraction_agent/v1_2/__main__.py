"""Run with python3 -m extraction_agent.v1_2 (separate candidate DB only)."""
import argparse
import json
from contextlib import closing
from pathlib import Path

from extraction_agent.v3.llm_runner import LLMRunner
from .pipeline import archive, build, graph, order_entry_ids_primary_first
from .reader import read_ordered


def main():
    parser = argparse.ArgumentParser(description="V1.2 并行读词条，按序增量建图")
    parser.add_argument("--dictionary", type=Path,
                        default=Path("data/database/song_bureaucracy_dictionary_ch1t12.db"))
    parser.add_argument("--run", required=True, type=Path)
    parser.add_argument("--ids", type=int, nargs="+", required=True)
    parser.add_argument("--archive", type=Path, help="复用整批已签名的词条材料，不使用旧消歧结论")
    parser.add_argument("--primary-first", action="store_true", help="机构主词条优先于官职/从属词条入库")
    parser.add_argument("--resume", action="store_true", help="按 OrderedEntries 断点续跑未提交词条")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--provider", choices=("gpt6sol", "deepseek", "sub2api", "luna"), default="gpt6sol")
    args = parser.parse_args()
    by_id, by_title = graph.load_dictionary_index(args.dictionary)
    if len(set(args.ids)) != len(args.ids) or not set(args.ids) <= by_id.keys():
        parser.error("词条 ID 重复或不存在")
    ordered_ids = order_entry_ids_primary_first(args.ids, by_id) if args.primary_first else list(args.ids)
    folder = args.run
    folder.mkdir(parents=True, exist_ok=True)
    db = folder / "song_bureaucracy_v1_2.db"
    if db.exists() and not args.resume:
        parser.error("请选择新目录，或加 --resume 断点续跑已存在的候选库")
    runner = LLMRunner(args.provider, run_seed="v1_2")
    runner.cache_dir = folder / "requests"
    runner.cache_dir.mkdir(exist_ok=True)
    if args.archive:
        saved = archive(args.archive, by_id)
        queue = (saved[i] for i in ordered_ids)
    else:
        queue = read_ordered([by_id[i] for i in ordered_ids], by_title, runner,
                             folder / "stage1", workers=args.workers)
    with closing(queue):
        report = build(db, queue, {i: by_id[i] for i in ordered_ids}, by_title, runner, resume=args.resume)
    (folder / "acceptance.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print("V1.2", db, report["counts"])


if __name__ == "__main__":
    main()
