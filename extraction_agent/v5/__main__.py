"""CLI entrypoint for V5 extraction pipeline.

Example:
    python3 -m extraction_agent.v5 --ids 1860 1861 --output output/v5/trial
"""

from __future__ import annotations

import argparse
from pathlib import Path

from extraction_agent.v5.pipeline import run_pipeline
from extraction_agent.v5.runtime.dict_ref import DictionaryIndex


def main() -> None:
    parser = argparse.ArgumentParser(description="Song Bureaucracy V5 four-stage zero-fallback extraction pipeline")
    parser.add_argument("--ids", nargs="+", type=int, required=True, help="Dictionary entry IDs to extract")
    parser.add_argument("--output", type=Path, required=True, help="Isolated output directory")
    parser.add_argument("--workers", type=int, default=6, help="Max concurrent LLM workers")
    parser.add_argument("--model", type=str, default=None, help="Override model name")
    parser.add_argument(
        "--dictionary",
        type=Path,
        default=Path("data/database/song_bureaucracy_dictionary_ch1t12.db"),
        help="Read-only SQLite dictionary database",
    )
    parser.add_argument("--min-coverage", type=float, default=0.85, help="Minimum Stage 1A excerpt coverage ratio")
    parser.add_argument("--max-rounds", type=int, default=6, help="Max tool/validation rounds per task")
    opts = parser.parse_args()

    entries, ref_index = DictionaryIndex.load_from_sqlite(opts.dictionary, ids=opts.ids)
    summary = run_pipeline(
        entries,
        opts.output,
        references=ref_index,
        workers=opts.workers,
        min_coverage=opts.min_coverage,
        max_rounds=opts.max_rounds,
        model=opts.model,
    )
    print(
        f"V5 完成：{summary['database']} | 词条 {summary['entry_count']} | "
        f"实体 {summary['counts']['Entities']} | 关系 {summary['counts']['Relationships']} | "
        f"原子操作 {summary['counts']['AtomicOperations']} | 诊断 {summary['diagnostic_count']} | "
        f"耗时 {summary['elapsed_seconds']}s"
    )


if __name__ == "__main__":
    main()
