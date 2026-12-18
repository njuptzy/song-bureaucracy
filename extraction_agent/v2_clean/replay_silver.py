"""Rebuild a candidate from archived extractions and ER decisions, without model calls."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from . import pipeline_v2 as pipe


def rebuild(silver: Path, output: Path, dictionary: Path, staffing: Path | None = None):
    if output.exists():
        raise FileExistsError(output)
    by_id, by_title = pipe.load_dictionary_index(dictionary)
    with (silver / "stage1_bundles.jsonl").open(encoding="utf-8") as fh:
        bundles = [json.loads(line) for line in fh if line.strip()]
    bundles = pipe.validate_stage1_bundles(bundles, list(by_id.values()))
    plan = json.loads((silver / "er_plan.json").read_text())
    bundles, blocked, conflicts, aliases = pipe.apply_er_plan(bundles, plan)
    protected = [set(g) for g in plan.get("surviving_split_groups", [])]
    steps = [{"synonym_merges": plan.get("pass2b_synonym_merges", [])}]
    if staffing:
        steps.append(dict(json.loads(staffing.read_text())["review"], stage="2C"))
    elif plan.get("staffing_identity_review"):
        steps.append(dict(plan["staffing_identity_review"], stage="2C"))
    for step in steps:
        bundles, blocked, aliases, _ = pipe.apply_pass2b_merges(
            bundles, step, blocked_pairs=blocked, extra_aliases=aliases, protected_split_groups=protected)
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as tmp:
        candidate = Path(tmp) / "candidate.db"
        conn, stats = pipe.materialize_v2_db(candidate, bundles, by_title, blocked_pairs=blocked,
                                             conflicts=conflicts, extra_aliases=aliases)
        conn.close()
        report = pipe.verify_acceptance(candidate, by_id)
        pipe.require_acceptance(report)
        # Publish without overwriting a result created by another run.
        os.link(candidate, output)
    print(json.dumps({"output": str(output), "stages": "archived Stage 1 and ER proposals, rebuilt Stage 2–3",
                      "entries": len(bundles), "guardrails": stats,
                      "counts": report["counts"], "violations": report["contract_violations"]},
                     ensure_ascii=False, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("silver", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--dictionary", type=Path, default=pipe.DICT_DB_DEFAULT)
    parser.add_argument("--staffing-review", type=Path, help="Optional archived staffing comparison JSON")
    args = parser.parse_args()
    rebuild(args.silver, args.output, args.dictionary, args.staffing_review)
