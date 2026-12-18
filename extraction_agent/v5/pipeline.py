"""Thin V5 orchestrator chaining the four orthogonal zero-fallback stages: S1 -> S2 -> S3 -> S4."""

from __future__ import annotations

from hashlib import sha256
from pathlib import Path
import time
from typing import Any, Callable

from extraction_agent.v5.core.models import dump_json, save_json
from extraction_agent.v5.runtime.dict_ref import DictionaryIndex
from extraction_agent.v5.runtime.llm import default_llm_factory
from extraction_agent.v5.runtime.runner import TaskRunner, compute_v5_code_fingerprint
from extraction_agent.v5.stages.s1_extract import run_stage1
from extraction_agent.v5.stages.s2_resolve import run_stage2
from extraction_agent.v5.stages.s3_align import run_stage3
from extraction_agent.v5.stages.s4_materialize import run_stage4


def run_pipeline(
    entries: list[dict[str, Any]],
    work_dir: Path,
    *,
    references: list[dict[str, Any]] | DictionaryIndex | None = None,
    llm_factory: Callable[[], Any] | None = None,
    workers: int = 6,
    min_coverage: float = 0.85,
    max_rounds: int = 6,
    max_cluster_size: int = 40,
    max_bucket_size: int = 50,
    model: str | None = None,
) -> dict[str, Any]:
    """Run S1 -> S2 -> S3 -> S4 over a frozen batch of dictionary entries."""
    started = time.monotonic()
    work_dir = Path(work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)

    if isinstance(references, DictionaryIndex):
        dict_index = references
    elif references is not None:
        dict_index = DictionaryIndex(references)
    else:
        dict_index = DictionaryIndex(entries)

    factory = llm_factory or default_llm_factory(model=model)
    manifest = {
        "pipeline": "v5",
        "code_fingerprint": compute_v5_code_fingerprint(),
        "inputs_hash": sha256(dump_json(entries).encode("utf-8")).hexdigest(),
        "entry_ids": [int(e["id"]) for e in entries],
        "min_coverage": float(min_coverage),
        "model": model or "default",
    }

    runner = TaskRunner(
        work_dir,
        factory,
        dict_index,
        manifest=manifest,
        max_workers=workers,
    )

    print(f"[v5] === Stage 1: Extract ({len(entries)} entries) ===", flush=True)
    s1 = run_stage1(entries, runner, work_dir, min_coverage=min_coverage, max_rounds=max_rounds)
    print(f"[v5] Stage 1 done: mentions={len(s1['mentions'])} claims={len(s1['claims'])}", flush=True)

    print("[v5] === Stage 2: Resolve (Dictionary-Anchored) ===", flush=True)
    s2 = run_stage2(s1, runner, work_dir, max_cluster_size=max_cluster_size, max_rounds=max_rounds)
    print(
        f"[v5] Stage 2 done: link={s2['link_task_count']} consolidate={s2['consolidate_cluster_count']} "
        f"entities={len(s2['entities'])} (dict={s2['anchored_entity_count']}, unlisted={s2['unlisted_entity_count']}, "
        f"dropped_mentions={s2['dropped_mention_count']})",
        flush=True,
    )

    print("[v5] === Stage 3: Align ===", flush=True)
    s3 = run_stage3(s2, runner, work_dir, max_bucket_size=max_bucket_size, max_rounds=max_rounds)
    print(
        f"[v5] Stage 3 done: buckets={s3['bucket_count']} "
        f"claims={s3['input_claim_count']}->{s3['aligned_claim_count']} "
        f"dedup={len(s3['dedup_groups'])} events={len(s3['event_groups'])}",
        flush=True,
    )

    print("[v5] === Stage 4: Materialize & Diagnose ===", flush=True)
    s4 = run_stage4(entries, s3, work_dir, db_name="final.db")
    print(
        f"[v5] Stage 4 done: Entities={s4['counts']['Entities']} Timepoints={s4['counts']['Timepoints']} "
        f"Relationships={s4['counts']['Relationships']} Events={s4['counts']['Events']} "
        f"AtomicOps={s4['counts']['AtomicOperations']} Diagnostics={s4['diagnostic_count']}",
        flush=True,
    )

    summary = {
        "pipeline": "v5",
        "database": s4["database"],
        "entry_count": len(entries),
        "mention_count": len(s1["mentions"]),
        "raw_claim_count": len(s1["claims"]),
        "entity_count": len(s2["entities"]),
        "aligned_claim_count": s3["aligned_claim_count"],
        "counts": s4["counts"],
        "taxonomy": s4["taxonomy"],
        "diagnostic_count": s4["diagnostic_count"],
        "elapsed_seconds": round(time.monotonic() - started, 3),
    }
    save_json(work_dir / "summary.json", summary, indent=2)
    return summary
