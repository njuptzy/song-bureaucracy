#!/usr/bin/env python3
"""运行完整的 Song Bureaucracy V2 消融实验 + ATOM 多次运行稳定性对比 + 跨基座验证。

用法：
    python3 -m extraction_agent.v2_ablation.run_ablation --provider deepseek
    python3 -m extraction_agent.v2_ablation.run_ablation --provider deepseek --with-stability --with-sub2api
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from extraction_agent.v2_ablation import evaluator, pipeline
from extraction_agent.v2_ablation.pipeline import OUT_ROOT, PRESET_CONFIGS, PipelineConfig

FORMAL_DB = Path("/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_entries_ch1t12.db")
HARD5_ENTRY_IDS = {578, 2304, 2994, 2964, 809}  # 御药院(p.70), 内药局, 在京市易西务下界, 左藏南库, 太常礼院


def _print_row(res: dict[str, Any]) -> None:
    la = res["layer_a"]
    lb = res["layer_b"]
    lc = res.get("layer_c") or {}
    tok = lc.get("total_tokens", 0)
    usd = lc.get("est_full_4936_usd", 0.0)
    calls = lc.get("api_calls", 0)
    print(
        f"{res['label']:28s} | Comp={res['composite_score']:.4f} | "
        f"Strict={lb['strict_hits']:2d}/{lb['total_positive_facts']} ({lb['strict_recall']*100:5.1f}%) | "
        f"Part={lb['partial_hits']:2d}/{lb['total_positive_facts']} ({lb['partial_recall']*100:5.1f}%) | "
        f"Trap={lb['negative_traps_passed']:2d}/{lb['negative_traps_total']} ({lb['trap_avoidance_rate']*100:5.1f}%) | "
        f"Verb={la['quote_strict_verbatim_rate']*100:5.1f}% | "
        f"Dup={la['dup_rel_clusters']} | PreS={la['pre_song_cross_count']} | "
        f"Conf={lb['dictionary_conflicts_detected']}/{lb['dictionary_conflicts_total']} | "
        f"Calls={calls:2d} | Tok={tok:6d} | 4936≈${usd:.1f}",
        flush=True,
    )


def run_all(provider: str, *, with_stability: bool, with_sub2api: bool) -> dict[str, Any]:
    entries = json.loads(pipeline.BENCHMARK_PATH.read_text(encoding="utf-8"))
    summary: dict[str, Any] = {"provider": provider, "variants": [], "stability": {}, "cross_backbone": []}

    print("=" * 140, flush=True)
    print(f"Song Bureaucracy V2 Ablation Study | Backbone={provider} | Entries={len(entries)}", flush=True)
    print("=" * 140, flush=True)

    # 0. B1-Legacy Formal DB Slice
    b1 = evaluator.evaluate_database(FORMAL_DB, scope_benchmark_only=True, label="B1-Legacy (现库切片)")
    summary["variants"].append(b1)
    _print_row(b1)

    # 1. All 6 controlled variants on primary backbone
    order = [
        "B0-Direct",
        "V2-Full",
        "V2-wo-Atomic",
        "V2-wo-Guardrails",
        "V2-wo-GlobalER",
        "V2-wo-GraphJudge",
    ]
    workers = 4 if provider in ("gpt6sol", "sub2api") else 8
    for vname in order:
        spec = PRESET_CONFIGS[vname]
        cfg = PipelineConfig(name=vname, provider=provider, temperature=0.0, run_seed="s0", max_workers=workers, **spec)
        res = pipeline.run_variant(cfg, entries=entries)
        summary["variants"].append(res)
        _print_row(res)

    # 2. ATOM Multi-Run Stability Test (3 independent runs @ temp=0.3 on 5 hardest entries)
    if with_stability:
        print("\n--- ATOM Multi-Run Stability Test (5 hardest entries × 3 runs @ temp=0.3) ---", flush=True)
        hard_entries = [e for e in entries if e["entry_id"] in HARD5_ENTRY_IDS]
        for vname in ("B0-Direct", "V2-Full"):
            spec = PRESET_CONFIGS[vname]
            db_paths = []
            for seed in ("stab1", "stab2", "stab3"):
                cfg = PipelineConfig(name=vname, provider=provider, temperature=0.3, run_seed=seed, max_workers=workers, **spec)
                out_dir = OUT_ROOT / f"stability_{provider}_{vname}_{seed}"
                pipeline.run_variant(cfg, entries=hard_entries, out_dir=out_dir)
                db_paths.append(out_dir / "extracted.db")
            st = evaluator.jaccard_stability(db_paths)
            summary["stability"][vname] = st
            print(f"  {vname:12s} stability: {json.dumps(st)}", flush=True)

    # 3. Cross-Backbone Replication (B0-Direct vs V2-Full on gpt-5.6-sol via sub2api)
    if with_sub2api:
        print("\n--- Cross-Backbone Replication (sub2api / gpt-5.6-sol) ---", flush=True)
        for vname in ("B0-Direct", "V2-Full"):
            spec = PRESET_CONFIGS[vname]
            cfg = PipelineConfig(name=vname, provider="sub2api", temperature=0.0, run_seed="s0", max_workers=6, **spec)
            res = pipeline.run_variant(cfg, entries=entries)
            summary["cross_backbone"].append(res)
            _print_row(res)

    out_path = OUT_ROOT / f"ablation_summary_{provider}.json"
    out_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nSaved full summary to {out_path}", flush=True)
    return summary


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--provider", default="gpt6sol", choices=("gpt6sol", "deepseek", "sub2api"))
    ap.add_argument("--with-stability", action="store_true")
    ap.add_argument("--with-sub2api", action="store_true")
    args = ap.parse_args()
    run_all(args.provider, with_stability=args.with_stability, with_sub2api=args.with_sub2api)


if __name__ == "__main__":
    main()
