"""Rebuild a candidate from archived extractions and ER decisions, without model calls."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from . import pipeline_v3 as pipe


def rebuild(silver: Path, output: Path, dictionary: Path, staffing: Path | None = None, *,
            entry_ids: list[int] | None = None, allow_unmanifested: bool = False):
    if output.exists():
        raise FileExistsError(output)
    by_id, by_title = pipe.load_dictionary_index(dictionary)
    ids = sorted(by_id) if entry_ids is None else dict.fromkeys(entry_ids)
    bundles, plan, verified = pipe._load_graph_inputs(
        silver, [by_id[eid] for eid in ids], allow_unmanifested=allow_unmanifested)
    staffing_sha = None
    if staffing is not None:
        raw = staffing.read_bytes()
        comparison = json.loads(raw)
        if not isinstance(comparison, dict) or not isinstance(comparison.get("review"), dict):
            raise ValueError("替换编制复核结果必须含有 review 对象")
        plan["staffing_identity_review"] = comparison["review"]
        staffing_sha = hashlib.sha256(raw).hexdigest()
    bundles, blocked, conflicts, aliases = pipe.resolve_identities(bundles, plan, by_id)
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as tmp:
        candidate = Path(tmp) / "candidate.db"
        conn, stats = pipe.materialize_v3_db(candidate, bundles, by_title, blocked_pairs=blocked,
                                             conflicts=conflicts, extra_aliases=aliases)
        conn.close()
        report = pipe.verify_acceptance(candidate, by_id)
        pipe.require_acceptance(report)
        # Publish without overwriting a result created by another run.
        os.link(candidate, output)
    print(json.dumps({"output": str(output), "stages": "archived Stage 1 and ER proposals, rebuilt Stage 2",
                      "archive_manifest_verified": verified, "staffing_override_sha256": staffing_sha,
                      "entries": len(bundles), "guardrails": stats,
                      "counts": report["counts"], "violations": report["contract_violations"]},
                     ensure_ascii=False, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("silver", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--dictionary", type=Path, default=pipe.DICT_DB_DEFAULT)
    parser.add_argument("--entry-ids", type=int, nargs="+", help="Original subset in run order (default: all by ID)")
    parser.add_argument("--allow-unmanifested", action="store_true",
                        help="Allow old archives missing stage2_manifest.json; never ignore an invalid manifest")
    parser.add_argument("--staffing-review", type=Path, help="Experiment: replace staffing after archive validation")
    args = parser.parse_args()
    rebuild(args.silver, args.output, args.dictionary, args.staffing_review,
            entry_ids=args.entry_ids, allow_unmanifested=args.allow_unmanifested)
