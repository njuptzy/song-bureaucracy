"""Stage 1: Per-entry verbatim grounding (1A) and parallel 4-axis claim extraction (1B).

Outputs immutable entry artifacts. Downstream stages NEVER edit claims emitted here.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from extraction_agent.v5.core.models import AXES, save_json
from extraction_agent.v5.core.validator import validate_claim, validate_ground_output
from extraction_agent.v5.runtime.runner import TaskRunner, load_prompt


def _extract_single_entry(
    entry: dict[str, Any],
    runner: TaskRunner,
    *,
    ground_prompt: str,
    claims_base_prompt: str,
    axis_prompts: dict[str, str],
    out_dir: Path,
    min_coverage: float,
    max_rounds: int,
) -> dict[str, Any]:
    eid = int(entry["id"])
    ground_payload = {
        "id": eid,
        "title": entry.get("title"),
        "page": entry.get("page"),
        "catalog": entry.get("catalog"),
        "text": entry.get("text") or "",
        "fields": entry.get("fields") or {},
    }

    ground_run = runner.run_task(
        f"s1a_{eid}",
        ground_prompt,
        ground_payload,
        validator=lambda raw: validate_ground_output(entry, raw, min_coverage=min_coverage),
        max_rounds=max_rounds,
        allow_tools=True,
    )
    ground = ground_run["result"]
    excerpts_by_id = {ex["id"]: ex for ex in ground["excerpts"]}
    mentions_by_local_id = {m["id"]: m for m in ground["mentions"]}

    axis_tasks: list[tuple[str, list[dict[str, Any]]]] = []
    for axis in AXES:
        routed = [ex for ex in ground["excerpts"] if axis in ex["axes"]]
        if routed:
            axis_tasks.append((axis, routed))

    def _run_axis(pair: tuple[str, list[dict[str, Any]]]) -> tuple[str, list[dict[str, Any]], dict[str, Any]]:
        axis, routed_excerpts = pair
        instruction = claims_base_prompt + "\n\n" + axis_prompts[axis]
        axis_input = {
            "entry_id": eid,
            "title": entry.get("title"),
            "axis": axis,
            "excerpts": routed_excerpts,
            "mentions": ground["mentions"],
        }

        def _validate_axis(raw: dict[str, Any]) -> list[dict[str, Any]]:
            if not isinstance(raw, dict) or not isinstance(raw.get("claims"), list):
                raise ValueError("本轴输出必须为包含 claims 数组的对象")
            validated: list[dict[str, Any]] = []
            errors: list[str] = []
            for idx, item in enumerate(raw["claims"]):
                try:
                    clean = validate_claim(
                        item,
                        mentions_by_local_id,
                        axis=axis,
                        entry=entry,
                        excerpts_by_id=excerpts_by_id,
                    )
                    if clean not in validated:
                        validated.append(clean)
                except (ValueError, KeyError, TypeError) as err:
                    errors.append(f"第 {idx + 1} 条：{err}")
            if errors:
                raise ValueError("以下事实未通过校验，请修正后重新提交完整 claims：\n" + "\n".join(errors))
            return validated

        run_out = runner.run_task(
            f"s1b_{eid}_{axis}",
            instruction,
            axis_input,
            validator=_validate_axis,
            max_rounds=max_rounds,
            allow_tools=True,
        )
        return axis, run_out["result"], run_out["meta"]

    # Run active axes in parallel for this entry.
    axis_results = runner.run_parallel(axis_tasks, _run_axis)

    # Namespace mention IDs, claim IDs, cannot_link pairs, and local_event_key with entry_id.
    namespaced_mentions: list[dict[str, Any]] = []
    for m in ground["mentions"]:
        namespaced = dict(m)
        namespaced["id"] = f"{eid}:{m['id']}"
        namespaced["local_id"] = m["id"]
        namespaced["entry_id"] = eid
        namespaced_mentions.append(namespaced)

    namespaced_cannot_link = [
        sorted([f"{eid}:{a}", f"{eid}:{b}"]) for a, b in ground["cannot_link"]
    ]

    claims: list[dict[str, Any]] = []
    axis_meta: dict[str, Any] = {}
    for axis, axis_claims, meta in axis_results:
        axis_meta[axis] = meta
        for idx, claim in enumerate(axis_claims, 1):
            ns_claim = dict(claim)
            ns_claim["id"] = f"c_{eid}_{axis}_{idx}"
            ns_claim["entry_id"] = eid
            ns_claim["axis"] = axis
            ns_claim["a"] = f"{eid}:{claim['a']}"
            if "b" in claim:
                ns_claim["b"] = f"{eid}:{claim['b']}"
            if "local_event_key" in claim:
                ns_claim["local_event_key"] = f"{eid}:{axis}:{claim['local_event_key']}"
            claims.append(ns_claim)

    entry_artifact = {
        "entry_id": eid,
        "title": entry.get("title"),
        "ground": {
            "excerpts": ground["excerpts"],
            "skipped": ground["skipped"],
            "coverage": ground["coverage"],
        },
        "mentions": namespaced_mentions,
        "cannot_link": namespaced_cannot_link,
        "claims": claims,
        "meta": {
            "s1a": ground_run["meta"],
            "s1b": axis_meta,
        },
    }
    save_json(out_dir / f"{eid}.json", entry_artifact, indent=2)
    return entry_artifact


def run_stage1(
    entries: list[dict[str, Any]],
    runner: TaskRunner,
    work_dir: Path,
    *,
    min_coverage: float = 0.85,
    max_rounds: int = 6,
) -> dict[str, Any]:
    """Execute Stage 1 across all target entries and write immutable 01_extract.json."""
    ground_prompt = load_prompt("s1_ground.txt")
    claims_base_prompt = load_prompt("s1_claims_base.txt")
    axis_prompts = {axis: load_prompt(f"s1_axis_{axis}.txt") for axis in AXES}
    out_dir = Path(work_dir) / "01_extract"
    out_dir.mkdir(parents=True, exist_ok=True)

    entry_artifacts = runner.run_parallel(
        entries,
        lambda e: _extract_single_entry(
            e,
            runner,
            ground_prompt=ground_prompt,
            claims_base_prompt=claims_base_prompt,
            axis_prompts=axis_prompts,
            out_dir=out_dir,
            min_coverage=min_coverage,
            max_rounds=max_rounds,
        ),
    )

    mentions: dict[str, dict[str, Any]] = {}
    cannot_link: list[list[str]] = []
    claims: list[dict[str, Any]] = []
    for artifact in entry_artifacts:
        for m in artifact["mentions"]:
            mentions[m["id"]] = m
        cannot_link.extend(artifact["cannot_link"])
        claims.extend(artifact["claims"])

    stage1_output = {
        "stage": "s1_extract",
        "entry_count": len(entries),
        "mentions": mentions,
        "cannot_link": cannot_link,
        "claims": claims,
        "entries": [
            {
                "entry_id": a["entry_id"],
                "title": a["title"],
                "coverage": a["ground"]["coverage"],
                "claim_count": len(a["claims"]),
                "meta": a["meta"],
            }
            for a in entry_artifacts
        ],
    }
    save_json(Path(work_dir) / "01_extract.json", stage1_output, indent=2)
    return stage1_output
