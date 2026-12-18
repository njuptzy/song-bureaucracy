"""python3 -m extraction_agent.v1_3"""
import argparse
from contextlib import closing
import json
from pathlib import Path

from extraction_agent.v1_2.pipeline import archive, order_entry_ids_primary_first
from extraction_agent.v1_2.reader import read_ordered
from extraction_agent.v3.llm_runner import LLMRunner
from . import VERSION
from .pipeline import build, graph


def main():
    parser = argparse.ArgumentParser(description="V1.3 逐词条自主查证、修订与增量建图")
    parser.add_argument("--dictionary", type=Path, default=Path("data/database/song_bureaucracy_dictionary_ch1t12.db"))
    parser.add_argument("--run", required=True, type=Path, help="独立运行目录")
    parser.add_argument("--ids", type=int, nargs="+", required=True)
    parser.add_argument("--archive", type=Path, help="已签名的第一阶段归档目录")
    parser.add_argument("--primary-first", action="store_true")
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--max-rounds", type=int, default=40)
    parser.add_argument("--provider", choices=("gpt6sol", "deepseek", "sub2api", "luna"), default="gpt6sol")
    parser.add_argument("--non-stream", action="store_true", help="直接使用非流式请求，跳过流式首试")
    args = parser.parse_args()
    folder = args.run
    db = folder / "song_bureaucracy_v1_3.db"
    if args.resume and not db.is_file():
        parser.error("未找到 V1.3 断点")
    if not args.resume and folder.exists() and any(folder.iterdir()):
        parser.error("请使用新的空目录，恢复 V1.3 断点请加 --resume")
    if args.workers < 1 or args.max_rounds < 1:
        parser.error("并发数和轮数必须为正")
    by_id, by_title = graph.load_dictionary_index(args.dictionary)
    if len(set(args.ids)) != len(args.ids) or not set(args.ids) <= by_id.keys():
        parser.error("词条 ID 重复或不存在")
    ids = order_entry_ids_primary_first(args.ids, by_id) if args.primary_first else args.ids
    runner = LLMRunner(args.provider, run_seed="v1_3")
    if args.provider == "luna":
        effort = runner.cfg["extra_body"]["reasoning_effort"]
        if effort != "none":
            runner.run_seed = f"v1_3_luna_{effort}"
    runner.non_stream = args.non_stream
    runner.cache_dir = folder / "requests"
    runner.cache_dir.mkdir(parents=True, exist_ok=True)
    if args.archive:
        # 归档可覆盖完整辞典或本轮子集。都须通过原始清单的逐字、顺序与散列校验。
        with (args.archive / "stage1_bundles.jsonl").open("rb") as stream:
            size = sum(1 for line in stream if line.strip())
        saved = archive(args.archive, by_id if size == len(by_id) else {i: by_id[i] for i in ids})
        queue = (saved[i] for i in ids)
    else:
        queue = read_ordered([by_id[i] for i in ids], by_title, runner,
                             folder / "stage1", workers=args.workers)
    with closing(queue):
        report = build(db, queue, by_id, by_title, runner, ordered_ids=ids,
                       resume=args.resume, max_rounds=args.max_rounds)
    target = folder / "acceptance.json"
    if target.is_symlink() or (target.exists() and target.stat().st_nlink != 1):
        parser.error("验收报告必须是独立文件")
    target.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(VERSION, db, report["counts"])


if __name__ == "__main__":
    main()
