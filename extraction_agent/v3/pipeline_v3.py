#!/usr/bin/env python3
"""SongKG V3 抽取与建图。

1. 词条原文 → 实体清单、事实编译与复核；也可显式导入早期 V3 的完成记录。
2. 跨词条消歧并构建时序图，保存每个身份判断及其依据。
3. 对高风险事实做一轮核查，保留仍有争议的记录及原文。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import sys
import threading
from tempfile import NamedTemporaryFile, TemporaryDirectory
import time
from collections import Counter, defaultdict
from copy import deepcopy
from itertools import combinations
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT / "vis" / "backend") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "vis" / "backend"))

import institution_categories as IC  # noqa: E402
import normalize_times as NT  # noqa: E402
from extraction_agent.v3.llm_runner import LLMRunner  # noqa: E402
from extraction_agent.v3 import citation_spans, graph_conflicts
from extraction_agent.v3.contract import atomic_spec_error
from extraction_agent.v3.entity_admission import prepare_entity_admission
from extraction_agent.v3 import atomic_deriver, contract, entity_admission, prompts_v3, schema_v3, scoped_identity
from extraction_agent.v3 import entry_review, local_identity, local_references, occurrence_review, review_queue

_CODEX_DICT_DB = Path("/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_dictionary_ch1t12.db")
_REPO_DICT_DB = REPO_ROOT / "data" / "database" / "song_bureaucracy_dictionary_ch1t12.db"
DICT_DB_DEFAULT = Path(
    os.environ.get(
        "SONG_DICT_DB",
        str(_CODEX_DICT_DB if _CODEX_DICT_DB.exists() else _REPO_DICT_DB),
    )
)
OUT_ROOT = REPO_ROOT / "output" / "v3"

COMPLEX_CUES_RE = re.compile(r"寄禄|以阶易官|置局|旧舍|治所|避.{0,4}讳|并入|分为|合为|划归|兼管|改名|改称|易为")
XREF_TOKEN = r"""[“"「『]([^”"」』\n]+)[”"」』]"""
XREF_RE = re.compile(
    rf"(?:详参|并参|另参|参见|参看|详见|参)\s*"
    rf"(?P<quoted>{XREF_TOKEN}(?:[\s、，,及与和]+{XREF_TOKEN})*)"
)
XREF_UNQUOTED_RE = re.compile(r"(?:详参|并参|另参|参见|参看|详见)\s*(?P<title>[^“\"「『《，。；\n]+?)条")
STAGE1_CONTRACT = "v3-stage1-inventory-review-1"
# 原始 V3 检查点沿用当时写入的格式标识，仅用于只读导入。
LEGACY_STAGE1_CONTRACT = "v2-stage1-evidence-1"

VALID_INST_CATS = set(IC.CATEGORY_NAMES)
VALID_OFFICE_ROLES = {"职事官", "差遣", "寄禄官", "职名", "勋爵", "吏役"}
VALID_TRACKS = {"文官", "武官", "内侍", "吏人", "技术官", "女官", "宗室", "僧道"}
VALID_ALIAS_KINDS = {"简称", "全称", "别称", "旧称"}
VALID_DUTY_CATS = {"财赋", "综合政务", "军政", "礼乐", "文书机要", "宫禁供奉", "司法监察", "铨选", "营造"}
VALID_STAFF_ROLES = {"长官", "副贰", "属官", "吏人", "兵匠"}
VALID_REL_TYPES = {"上下级机构", "官职上下级", "编制隶属", "兼管", "官职兼任", "前后演变", "统称与实例"}
VALID_CONTROL_MODES = {"actual", "nominal", "dual"}
VALID_DUTY_STATES = {"full", "residual", "none", "added"}


@dataclass
class V3Config:
    run_name: str = "v3_pilot25"
    provider: str = "gpt6sol"
    temperature: float = 0.0
    run_seed: str = "v3c0"
    max_workers: int = 4
    adaptive_min_chars: int = 300
    dict_db_path: Path = DICT_DB_DEFAULT
    xref_budget_chars: int = 18000


def _clean_name(s: str) -> str:
    return re.sub(r'[“”"「」『』\s]', "", (s or "").strip())


def _safe_choice(val: Any, allowed: set[str], default: str | None = None) -> str | None:
    s = str(val or "").strip()
    return s if s in allowed else default


def load_dictionary_index(dict_db: Path) -> tuple[dict[int, dict], dict[str, list[dict]]]:
    """Read-only index of chapter1t12 for cross-reference expansion & catalog priority classification."""
    conn = sqlite3.connect(f"file:{dict_db}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    by_id: dict[int, dict] = {}
    by_title: dict[str, list[dict]] = defaultdict(list)
    for row in conn.execute("SELECT id, title, catalog, page, text, fields FROM chapter1t12").fetchall():
        fields = json.loads(row["fields"]) if row["fields"] else {}
        parts = [(row["text"] or "").strip()] if row["text"] else []
        for k, v in fields.items():
            if not k.startswith("_") and isinstance(v, str) and v.strip():
                parts.append(f"[{k}] {v.strip()}")
        rec = {
            "entry_id": row["id"],
            "title": row["title"],
            "catalog": row["catalog"] or "",
            "page": str(row["page"]),
            "full_text": "\n".join(parts),
        }
        by_id[rec["entry_id"]] = rec
        by_title[_clean_name(rec["title"])].append(rec)
    conn.close()
    return by_id, by_title


def resolve_cross_references(
    entry: dict, by_title: dict[str, list[dict]], budget_chars: int = 18000,
) -> tuple[list[dict], list[dict]]:
    """Resolve explicit dictionary references and record how much of each the model sees."""
    text = entry["full_text"]
    mentions = []
    for reference in XREF_RE.finditer(text):
        for title in re.finditer(XREF_TOKEN, reference["quoted"]):
            offset = reference.start("quoted")
            mentions.append((offset + title.start(1), offset + title.end(1), title[1]))
    for reference in XREF_UNQUOTED_RE.finditer(text):
        mentions.append((reference.start("title"), reference.end("title"), reference["title"]))

    references, audit = [], []
    supplied = {}
    remaining = max(0, budget_chars)
    for start, end, source_title in sorted(mentions):
        title = _clean_name(source_title)
        matches = by_title.get(title)
        if not matches and "·" in title:
            matches = by_title.get(title.rsplit("·", 1)[1])
        record = {"source_title": source_title, "start": start, "end": end, "targets": []}
        audit.append(record)
        if not matches:
            record["status"] = "unresolved"
            record["reason"] = "dictionary_title_not_found"
            continue
        record["status"] = "matched"
        for target in sorted(matches, key=lambda rec: rec["entry_id"]):
            target_id = target["entry_id"]
            if target_id in supplied:
                record["targets"].append(supplied[target_id])
                continue
            body = target.get("full_text") or ""
            included = 0
            if target_id == entry["entry_id"]:
                status, reason = "current_entry", "full_text_already_in_prompt"
            elif not body:
                status, reason = "unavailable", "empty_reference_text"
            elif remaining <= 0:
                status, reason = "unread", "reference_context_budget"
            else:
                included = min(len(body), remaining)
                remaining -= included
                status = "read" if included == len(body) else "truncated"
                reason = None if status == "read" else "reference_context_budget"
                references.append({**target, "full_text": body[:included], "truncated": status == "truncated"})
            target_row = {"entry_id": target_id, "title": target["title"], "status": status,
                          "included_chars": included, "total_chars": len(body), "reason": reason}
            supplied[target_id] = target_row
            record["targets"].append(target_row)
    return references, audit


def should_use_atomic_two_step(entry: dict, min_chars: int = 300) -> bool:
    txt = entry["full_text"]
    return len(txt) >= min_chars or bool(COMPLEX_CUES_RE.search(txt))


def _format_user_prompt(entry: dict, xrefs: list[dict]) -> str:
    lines = [
        f"当前词条ID：{entry['entry_id']}",
        f"当前词条标题：{entry['title']}",
        f"页码：第{entry['page']}页",
        f"辞典编章目录：{entry.get('catalog', '')}",
        f"辞典正文：\n{entry['full_text']}",
    ]
    if xrefs:
        lines.append("\n--- 以下为只读交叉引用参考词条（仅辅助理解上下文，请优先抽取当前词条事实，引文务必逐字出自当前词条）---")
        for xr in xrefs:
            status = "，仅显示开头" if xr.get("truncated") else ""
            lines.append(f"[参考词条ID={xr['entry_id']} 「{xr['title']}」 第{xr['page']}页{status}]\n{xr['full_text']}")
    return "\n".join(lines)


# =============================================================================
# Stage 1: Parallel Adaptive Event-Centric 7-Verb Extraction
# =============================================================================
def _prepare_stage1(
    entry: dict, by_title: dict[str, list[dict]], cfg: V3Config, runner: LLMRunner,
) -> tuple[str, dict[str, Any]]:
    xrefs, xref_audit = resolve_cross_references(entry, by_title, cfg.xref_budget_chars)
    prompt = _format_user_prompt(entry, xrefs)
    if not entry["full_text"].strip():
        route = "empty_skip"
    elif should_use_atomic_two_step(entry, cfg.adaptive_min_chars):
        route = "inventory_decompose_compile_review"
    else:
        route = "inventory_compile_review"

    # Do not make a checkpoint reusable merely because its dictionary ID matches.
    model = getattr(runner, "model", None)
    runner_cfg = getattr(runner, "cfg", {})
    fingerprint = hashlib.sha256(json.dumps({
        "contract": STAGE1_CONTRACT,
        "entry": entry,
        "user_prompt": prompt,
        "cross_references": xref_audit,
        "decomposition_prompt": prompts_v3.A1A_ATOM_DECOMPOSE_V3_SYSTEM,
        "compilation_prompt": prompts_v3.A1_EVENT_COMPILE_V3_SYSTEM,
        "inventory_prompt": prompts_v3.A1_INVENTORY_SYSTEM,
        "review_prompt": prompts_v3.A1_REVIEW_SYSTEM,
        "route": route,
        "adaptive_min_chars": cfg.adaptive_min_chars,
        "xref_budget_chars": cfg.xref_budget_chars,
        "provider": cfg.provider,
        "model": model if isinstance(model, str) else None,
        "temperature": cfg.temperature,
        "run_seed": cfg.run_seed,
        "max_tokens": runner_cfg.get("max_tokens") if isinstance(runner_cfg, dict) else None,
    }, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()
    return prompt, {
        "entry": entry,
        "route": route,
        "xref_ids": [x["entry_id"] for x in xrefs],
        "cross_references": xref_audit,
        "contract_version": STAGE1_CONTRACT,
        "input_sha256": fingerprint,
    }


def _ground_stage1_span(quote: Any, full_text: str) -> str | None:
    """Anchor a Stage 1 quote to a single-section exact verbatim span in full_text (blocking cross-[field] splices)."""
    if not isinstance(quote, str) or not full_text:
        return None
    q_strip = quote.strip()
    if not q_strip:
        return None
    first_line = full_text.splitlines()[0].strip() if full_text else ""
    matched = atomic_deriver.strict_ground_quote(q_strip, full_text)
    if matched and "\n[" not in matched and (len(matched.strip()) >= 4 or matched.strip() == first_line):
        return matched
    return None


def _stage1_exact_span(quote: Any, full_text: str) -> bool:
    return _ground_stage1_span(quote, full_text) is not None


def _stage1_audit_issue(issues: list[dict], path: str, reason: str, payload: Any, **details: Any) -> None:
    issues.append({"path": path, "reason": reason, "payload": payload, **details})


def _prepare_stage1_items(decomp: dict, full_text: str, issues: list[dict]) -> tuple[dict, dict]:
    if not isinstance(decomp, dict) or not isinstance(decomp.get("items"), list):
        raise ValueError("Stage 1 decomposition must return an items array")
    usable, ledger = [], {}
    for index, item in enumerate(decomp["items"]):
        evidence_id = f"E{index + 1}"
        path = f"decomp.items[{index}]"
        grounded_q = _ground_stage1_span(item.get("quote"), full_text) if isinstance(item, dict) else None
        norm_item = {**item, "quote": grounded_q} if grounded_q is not None else item
        ledger[evidence_id] = {"path": path, "item": norm_item, "status": "pending" if grounded_q else "unverified"}
        if grounded_q:
            usable.append({**norm_item, "evidence_id": evidence_id})
        else:
            _stage1_audit_issue(issues, path, "unverified_decomposition_quote", item, evidence_id=evidence_id)
    return {**decomp, "items": usable}, ledger


def _validate_compiled_evidence(
    raw: dict, full_text: str, ledger: dict[str, dict], issues: list[dict],
) -> dict:
    if not isinstance(raw, dict):
        raise ValueError("Stage 1 compiler must return an object")

    facts: list[tuple[str, dict]] = []

    def items(container: dict, key: str, path: str) -> list:
        value = container.get(key, [])
        if isinstance(value, list):
            return value
        _stage1_audit_issue(issues, path, "invalid_record_group", value)
        return []

    def ground(row: Any, path: str, *, event_quote: str | None = None) -> dict | None:
        if not isinstance(row, dict):
            _stage1_audit_issue(issues, path, "invalid_record", row)
            return None
        quote = row.get("quote")
        if quote in (None, "") and row.get("use_event_quote") is True:
            quote = event_quote
        grounded_q = _ground_stage1_span(quote, full_text)
        if grounded_q is None:
            _stage1_audit_issue(issues, path, "unverified_record_quote", row)
            return None
        supporting = row.get("supporting_quotes", [])
        if not isinstance(supporting, list):
            _stage1_audit_issue(issues, path, "unverified_supporting_quote", row)
            return None
        grounded_sup = [_ground_stage1_span(q, full_text) for q in supporting]
        if any(q is None for q in grounded_sup):
            _stage1_audit_issue(issues, path, "unverified_supporting_quote", row)
            return None
        out_row = {**row, "quote": grounded_q}
        if "supporting_quotes" in row:
            out_row["supporting_quotes"] = grounded_sup
        return out_row

    def group(container: dict, key: str, prefix: str = "") -> list[dict]:
        path = f"{prefix}{key}"
        kept = []
        for index, row in enumerate(items(container, key, path)):
            row_path = f"{path}[{index}]"
            if valid := ground(row, row_path):
                kept.append(valid)
                facts.append((row_path, valid))
        return kept

    compiled = dict(raw)
    for key in ("entities", "non_entity_mentions", "aliases"):
        if key in raw:
            compiled[key] = group(raw, key)
    static = raw.get("static_attestations", {})
    if not isinstance(static, dict):
        _stage1_audit_issue(issues, "static_attestations", "invalid_record_group", static)
        static = {}
    if "static_attestations" in raw:
        compiled["static_attestations"] = {
            key: group(static, key, "static_attestations.")
            for key in ("entities_attest", "relations_attest", "duties_attest") if key in static
        }
    if "events" in raw:
        compiled["events"] = []
        for index, row in enumerate(items(raw, "events", "events")):
            path = f"events[{index}]"
            event = ground(row, path)
            if event is None:
                continue
            ops = items(row, "atomic_ops", f"{path}.atomic_ops")
            event_ops = []
            for op_index, op in enumerate(ops):
                op_path = f"{path}.atomic_ops[{op_index}]"
                if valid := ground(op, op_path, event_quote=event["quote"]):
                    event_ops.append(valid)
                    facts.append((op_path, valid))
            if not event_ops:
                _stage1_audit_issue(issues, path, "event_without_verified_operations", row)
                continue
            if len(event_ops) != len(ops):
                event["summary"] = event["quote"]
            event["atomic_ops"] = event_ops
            compiled["events"].append(event)
            # Event evidence can support the event as a whole without being
            # evidence for each individual operation. Never copy it down.
            facts.append((path, event))

    # The quote match checks traceability. Historical meaning still depends on the
    # compiler's reading of the source and later historical review.
    for path, record in facts:
        if "source_item_ids" not in record:
            continue
        declared = items(record, "source_item_ids", f"{path}.source_item_ids")
        verified = []
        for evidence_id in declared:
            item = ledger.get(evidence_id) if isinstance(evidence_id, str) else None
            if item is None or item["status"] == "unverified":
                _stage1_audit_issue(issues, path, "unknown_source_item", dict(record), evidence_id=evidence_id)
                continue
            if not any(item["item"]["quote"] in quote for quote in (record["quote"], *record.get("supporting_quotes", []))):
                _stage1_audit_issue(issues, path, "source_item_quote_not_attached", dict(record), evidence_id=evidence_id)
                continue
            if evidence_id not in verified:
                verified.append(evidence_id)
                item["status"] = "preserved"
                item.setdefault("records", []).append(path)
        record["source_item_ids"] = verified

    for index, disposition in enumerate(items(raw, "evidence_dispositions", "evidence_dispositions")):
        path = f"evidence_dispositions[{index}]"
        evidence_id = disposition.get("source_item_id") if isinstance(disposition, dict) else None
        reason = disposition.get("reason") if isinstance(disposition, dict) else None
        item = ledger.get(evidence_id) if isinstance(evidence_id, str) else None
        if item is None or item["status"] != "pending" or not isinstance(reason, str) or not reason.strip():
            _stage1_audit_issue(issues, path, "invalid_evidence_disposition", disposition)
            continue
        item.update(status="excluded", reason=reason)
        _stage1_audit_issue(issues, item["path"], "compiler_excluded_evidence", item["item"],
                            evidence_id=evidence_id, compiler_reason=reason)

    for evidence_id, item in ledger.items():
        if item["status"] == "pending":
            _stage1_audit_issue(issues, item["path"], "compiler_did_not_account_for_evidence", item["item"],
                                evidence_id=evidence_id)
    for index, omission in enumerate(items(raw, "omitted_facts", "omitted_facts")):
        grounded = isinstance(omission, dict) and _stage1_exact_span(omission.get("quote"), full_text)
        reason = omission.get("reason") if isinstance(omission, dict) else None
        code = "compiler_omitted_fact" if grounded and isinstance(reason, str) and reason.strip() else "unverified_omission"
        _stage1_audit_issue(issues, f"omitted_facts[{index}]", code, omission)
    return compiled


def _check_draft(raw, text, ledger, issues):
    ledger, issues = deepcopy(ledger), list(issues)
    bound = local_references.bind(raw, text, _ground_stage1_span, issues)
    compiled = _validate_compiled_evidence(bound, text, ledger, issues)
    return compiled, {"items": ledger, "issues": issues}


def _regressions(before, after):
    # Account for index changes caused by a legitimate removal. Do not let a
    # changed row replace a different row's existing error of the same kind.
    def errors(audit):
        return Counter((i["reason"], i.get("evidence_id") if isinstance(i.get("evidence_id"), str) else "",
                        json.dumps(i.get("payload"), ensure_ascii=False, sort_keys=True))
                       for i in audit["issues"] if i["reason"] not in
                       {"compiler_excluded_evidence", "compiler_omitted_fact"})
    return errors(after) - errors(before)


def _extract_one(
    entry: dict,
    by_title: dict[str, list[dict]],
    cfg: V3Config,
    runner: LLMRunner,
    *,
    prepared: tuple[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    user_text, metadata = prepared if prepared is not None else _prepare_stage1(entry, by_title, cfg, runner)
    eid, text = entry["entry_id"], entry["full_text"]
    if metadata["route"] == "empty_skip":
        return {**metadata, "decomp": None,
                "compiled": {"entities": [], "aliases": [], "static_attestations": {}, "events": []},
                "evidence_audit": {"items": {}, "issues": [], "review": {"status": "skipped"}}}

    def ask(task, system, **context):
        content = user_text
        if context:
            content += "\n\n" + json.dumps(context, ensure_ascii=False)
        reply = runner.call_json([{"role": "system", "content": system},
                                  {"role": "user", "content": content}], tag=f"v3_{task}_{eid}")
        if not isinstance(reply, dict):
            raise ValueError(f"Stage 1 {task} must return an object")
        return reply

    inventory = ask("inventory", prompts_v3.A1_INVENTORY_SYSTEM)
    if not all(isinstance(inventory.get(k), list) for k in ("entities", "non_entity_mentions")):
        raise ValueError("Stage 1 requires both declaration lists")
    inventory = {k: inventory[k] for k in ("entities", "non_entity_mentions")}
    context = {"inventory": inventory}
    decomp, ledger, issues = None, {}, []
    if metadata["route"] == "inventory_decompose_compile_review":
        decomp = ask("decompose", prompts_v3.A1A_ATOM_DECOMPOSE_V3_SYSTEM)
        context["evidence"], ledger = _prepare_stage1_items(decomp, text, issues)
    draft = ask("compile", prompts_v3.A1_EVENT_COMPILE_V3_SYSTEM, **context)
    if not isinstance(draft.get("events"), list) or not isinstance(draft.get("static_attestations"), dict):
        raise ValueError("Stage 1 compiler must provide events and static_attestations")
    for key in inventory:
        if key in draft:
            _stage1_audit_issue(issues, key, "compiler_redeclared_inventory", draft.pop(key))
    raw = {**draft, **inventory}
    compiled, audit = _check_draft(raw, text, ledger, issues)

    review_prompt = "\n\n".join((prompts_v3.A1_REVIEW_SYSTEM, prompts_v3.A1_INVENTORY_SYSTEM,
                                  prompts_v3.A1_EVENT_COMPILE_V3_SYSTEM,
                                  "本轮仅按开头的复核要求返回 changes 和 pending 两个数组。"))
    receipt = ask("review", review_prompt, **context, draft=draft, issues=audit["issues"])
    revised, review = entry_review.apply_review(raw, receipt, text, _ground_stage1_span)
    if review["status"] == "applied":
        candidate, checked = _check_draft(revised, text, ledger, issues)
        if _regressions(audit, checked):
            review["status"] = "pending"
            review["pending"].append({"reason": "review_introduced_validation_errors",
                                      "issues": checked["issues"]})
        else:
            review["initial_issues"] = audit["issues"]
            compiled, audit = candidate, checked
    audit["review"] = review
    return {**metadata, "decomp": decomp, "compiled": compiled, "evidence_audit": audit}


def validate_stage1_bundles(
    bundles: list[dict[str, Any]],
    expected_entries: list[dict[str, Any]],
    *,
    expected_fingerprints: dict[int, str] | None = None,
) -> list[dict[str, Any]]:
    """Match requested dictionary records in order and, for a resume, verify the input contract."""
    expected_ids = [int(e["entry_id"]) for e in expected_entries]
    expected_set = set(expected_ids)
    if len(expected_set) != len(expected_ids):
        raise ValueError("Duplicate entry_ids in requested input entries")

    by_eid: dict[int, dict[str, Any]] = {}
    dup_ids: list[int] = []
    for b in bundles:
        if not isinstance(b, dict) or not isinstance(b.get("entry"), dict) or "entry_id" not in b["entry"]:
            raise ValueError("Malformed Stage 1 bundle missing entry.entry_id")
        eid = int(b["entry"]["entry_id"])
        if eid in by_eid:
            dup_ids.append(eid)
        else:
            by_eid[eid] = b

    loaded_set = set(by_eid.keys())
    missing_ids = sorted(expected_set - loaded_set)
    extra_ids = sorted(loaded_set - expected_set)
    if dup_ids or missing_ids or extra_ids:
        raise ValueError(
            "Stage 1 bundle entry_id mismatch: "
            f"expected={len(expected_ids)}, loaded_unique={len(loaded_set)}, "
            f"duplicates={len(dup_ids)} (sample={dup_ids[:5]}), "
            f"missing={len(missing_ids)} (sample={missing_ids[:5]}), "
            f"extra={len(extra_ids)} (sample={extra_ids[:5]})"
        )
    for eid, entry in zip(expected_ids, expected_entries):
        bundle = by_eid[eid]
        if bundle["entry"] != entry:
            raise ValueError(f"Stage 1 bundle dictionary content mismatch for entry {eid}")
        if expected_fingerprints is not None and not _matches_stage1_contract(bundle, expected_fingerprints[eid]):
            raise ValueError(f"Stage 1 bundle input/contract mismatch for entry {eid}; rerun Stage 1")
    return [by_eid[eid] for eid in expected_ids]


def _matches_stage1_contract(bundle: dict, fingerprint: str) -> bool:
    return (bundle.get("contract_version") == STAGE1_CONTRACT
            and bundle.get("input_sha256") == fingerprint
            and isinstance(bundle.get("compiled"), dict)
            and isinstance(bundle.get("evidence_audit"), dict))


def _write_stage1_silver(path: Path, bundles: list[dict]) -> str:
    digest = hashlib.sha256()
    tmp_path = None
    try:
        with NamedTemporaryFile(mode="wb", dir=path.parent, delete=False) as fh:
            tmp_path = Path(fh.name)
            for bundle in bundles:
                line = (json.dumps(bundle, ensure_ascii=False) + "\n").encode("utf-8")
                digest.update(line)
                fh.write(line)
            fh.flush()
            os.fsync(fh.fileno())
        tmp_path.replace(path)
        return digest.hexdigest()
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


def run_stage1(
    entries: list[dict],
    by_title: dict[str, list[dict]],
    cfg: V3Config,
    runner: LLMRunner,
    *,
    checkpoint_path: Path | None = None,
    progress_path: Path | None = None,
    errors_path: Path | None = None,
    log_every: int = 25,
) -> list[dict[str, Any]]:
    prepared = {int(e["entry_id"]): _prepare_stage1(e, by_title, cfg, runner) for e in entries}
    if len(prepared) != len(entries):
        raise ValueError("Duplicate entry_ids in requested input entries")
    fingerprints = {eid: metadata["input_sha256"] for eid, (_, metadata) in prepared.items()}
    out_by_id: dict[int, dict[str, Any]] = {}

    # A stopped writer can leave a partial JSON or UTF-8 line. Keep complete rows.
    checkpoint_has_partial_line = False
    if checkpoint_path and checkpoint_path.exists():
        with checkpoint_path.open("rb") as checkpoint:
            for line in checkpoint:
                checkpoint_has_partial_line = not line.endswith(b"\n")
                try:
                    b = json.loads(line.decode("utf-8"))
                    eid = int(b["entry"]["entry_id"])
                except (ValueError, TypeError, KeyError, OverflowError):
                    continue
                if (eid in prepared and _matches_stage1_contract(b, fingerprints[eid])
                        and b["entry"] == prepared[eid][1]["entry"]):
                    out_by_id[eid] = b

    pending = [e for e in entries if int(e["entry_id"]) not in out_by_id]
    total = len(entries)
    t_start = time.time()
    write_lock = threading.Lock()
    failed: dict[int, str] = {}

    def _write_progress(done_cnt: int, err_cnt: int) -> None:
        elapsed = max(0.001, time.time() - t_start)
        newly_done = max(0, done_cnt - (total - len(pending)))
        rate = newly_done / elapsed if newly_done > 0 else 0.0
        rem = total - done_cnt
        eta_min = round((rem / rate) / 60.0, 1) if rate > 0 else None
        payload = {
            "total": total,
            "done": done_cnt,
            "remaining": rem,
            "failed": err_cnt,
            "pct": round(done_cnt / max(1, total) * 100.0, 2),
            "elapsed_sec": round(elapsed, 1),
            "rate_entries_per_sec": round(rate, 3),
            "eta_min": eta_min,
            "api_calls": runner.meter.api_calls,
            "cache_hits": runner.meter.cache_hits,
            "retries": runner.meter.retries,
            "total_tokens": runner.meter.prompt_tokens + runner.meter.completion_tokens,
        }
        if progress_path:
            progress_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        print(
            f"[Stage1] {done_cnt}/{total} ({payload['pct']}%) | failed={err_cnt} | "
            f"calls={runner.meter.api_calls} (cache={runner.meter.cache_hits}, retry={runner.meter.retries}) | "
            f"elapsed={payload['elapsed_sec']}s eta={eta_min}m",
            flush=True,
        )

    def _run_batch(batch_entries: list[dict], *, pass_name: str) -> None:
        nonlocal checkpoint_has_partial_line
        if not batch_entries:
            return
        with ThreadPoolExecutor(max_workers=cfg.max_workers) as pool:
            futs = {
                pool.submit(_extract_one, e, by_title, cfg, runner, prepared=prepared[int(e["entry_id"])]): e
                for e in batch_entries
            }
            for fut in as_completed(futs):
                e = futs[fut]
                eid = int(e["entry_id"])
                try:
                    bundle = fut.result()
                except Exception as exc:
                    with write_lock:
                        failed[eid] = f"{type(exc).__name__}: {exc}"
                        if errors_path:
                            with errors_path.open("a", encoding="utf-8") as efh:
                                efh.write(
                                    json.dumps(
                                        {"pass": pass_name, "entry_id": eid, "title": e["title"], "error": failed[eid]},
                                        ensure_ascii=False,
                                    )
                                    + "\n"
                                )
                    continue
                with write_lock:
                    out_by_id[eid] = bundle
                    failed.pop(eid, None)
                    if checkpoint_path:
                        with checkpoint_path.open("a", encoding="utf-8") as cfh:
                            if checkpoint_has_partial_line:
                                cfh.write("\n")
                                checkpoint_has_partial_line = False
                            cfh.write(json.dumps(bundle, ensure_ascii=False) + "\n")
                            cfh.flush()
                            os.fsync(cfh.fileno())
                    done_now = len(out_by_id)
                    if total >= 20 and (done_now % log_every == 0 or done_now == total):
                        _write_progress(done_now, len(failed))

    if total >= 20 and out_by_id:
        _write_progress(len(out_by_id), 0)
    _run_batch(pending, pass_name="pass1")
    if failed:
        retry_entries = [e for e in entries if int(e["entry_id"]) in failed]
        print(f"[Stage1] Retrying {len(retry_entries)} failed entries...", flush=True)
        _run_batch(retry_entries, pass_name="retry")
    if failed:
        raise RuntimeError(
            f"Stage 1 incomplete: {len(failed)} entries failed after retry; "
            f"sample={list(failed.items())[:5]}"
        )
    if total >= 20:
        _write_progress(len(out_by_id), 0)
    return validate_stage1_bundles(list(out_by_id.values()), entries, expected_fingerprints=fingerprints)


# =============================================================================
# Stage 2: Bounded Candidate Blocking and Occurrence Resolution
# =============================================================================
GENERIC_BLOCKING_TITLES = {
    "司", "院", "局", "务", "监", "寺", "部", "省", "府", "州", "军", "县",
    "库", "仓", "场", "坊", "署", "馆", "阁", "堂", "房", "所", "案", "科",
    "指挥", "主簿", "判官", "推官", "录事", "令史", "书令史", "手分", "贴书",
    "库子", "专知官", "押司官", "法司", "知事", "主管", "提举", "提点", "监官",
    "使臣", "勾当官", "管勾", "干办", "都监", "巡检", "通判", "长史", "司马",
    "参军", "博士", "助教", "学正", "学录", "直学", "教授", "丞", "尉", "令",
    "簿", "郎", "使", "官", "副使", "判", "知", "同知", "签书", "副知",
    "尚书", "侍郎", "郎中", "员外郎", "典史", "孔目官", "勾押官", "前行", "后行",
    "都虞候", "指挥使", "副指挥使", "军使", "副兵马使", "都头", "副都头", "十将",
}


def _is_subseq(short: str, long_: str) -> bool:
    it = iter(long_)
    return all(ch in it for ch in short)


def _identity_quotes(bundles: list[dict]) -> dict[str, list[dict]]:
    """Spend the former three-excerpt allowance across distinct source entries."""
    samples = defaultdict(list)
    # Three 140-character excerpts plus their JSON fields, including separators.
    remaining = defaultdict(lambda: 540)
    for bundle in bundles:
        entry = bundle["entry"]
        comp = bundle.get("compiled") or {}
        for group in ("aliases", "entities"):
            for row in comp.get(group) or []:
                if not isinstance(row, dict):
                    continue
                title = _clean_name(row.get("entity") or row.get("title") or "")
                quote = row.get("quote")
                if not title or not isinstance(quote, str) or not quote or quote not in entry.get("full_text", ""):
                    continue
                bucket = samples[title]
                if any(s["entry_id"] == entry["entry_id"] for s in bucket):
                    continue
                start = 0
                if len(quote) > 140 and title not in quote[:140] and title in quote:
                    start = min(len(quote) - 140, max(0, quote.index(title) - (140 - len(title)) // 2))
                item = {"entry_id": entry["entry_id"], "quotation": quote[start:start + 140]}
                cost = len(json.dumps(item, ensure_ascii=False)) + 2
                if cost <= remaining[title]:
                    bucket.append(item)
                    remaining[title] -= cost
    return samples


def _static_identity_samples(bundles: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    """Keep a small sample of attested relation endpoints for the ER reviewers."""
    contexts: dict[str, dict[tuple[str, str], tuple[int, dict[str, Any]]]] = defaultdict(dict)
    for bundle in bundles:
        entry = bundle["entry"]
        static = (bundle.get("compiled") or {}).get("static_attestations") or {}
        if not isinstance(static, dict):
            continue
        for row in static.get("relations_attest") or []:
            if not isinstance(row, dict):
                continue
            quote = str(row.get("quote") or "").strip()
            if len(quote) < 4 or quote not in entry.get("full_text", ""):
                continue
            subject, object_ = (_clean_name(row.get(key) or "") for key in ("subject", "object"))
            if not subject or not object_ or subject == object_:
                continue
            context = {
                "entry_id": entry["entry_id"], "page": entry.get("page", ""),
                "subject": subject, "object": object_, "relation_type": row.get("relation_type"),
                "raw_time": str(row.get("raw_time") or "")[:60], "quotation_excerpt": quote[:140],
            }
            for title, peer, role in ((subject, object_, "subject"), (object_, subject, "object")):
                key = peer, role
                # Parent assertions of the named unit carry more identity
                # information than staffing or membership in a named group.
                priority = 0 if role == "object" and row.get("relation_type") == "上下级机构" else 1
                prior = contexts[title].get(key)
                if prior is None or priority < prior[0]:
                    contexts[title][key] = priority, context
    return {
        title: [context for _, context in sorted(by_peer.values(), key=lambda item: item[0])[:6]]
        for title, by_peer in contexts.items()
    }


def build_er_blocks(
    bundles: list[dict[str, Any]],
    *,
    max_entities_per_batch: int = 60,
    max_events_per_batch: int = 80,
    max_chars_per_batch: int = 24000,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Deterministically partition Stage 1 bundles into capacity-bounded Candidate Blocking batches
    for Stage 2 Global ER so 5,252-entry full-corpus runs NEVER overflow model context limits.

    Blocking edges (high-recall, anti-mega-component):
      B1: Homonym headwords (>=2 dict entries with same title) / multi-entry mentions / type-role conflicts
      B2: Explicit Stage 1 alias links (entity <-> alias, or shared alias owners)
      B3: Punctuation/enumeration equivalence (e.g. '东、西八作司' <-> '东西八作司')
      B4: Evolution co-occurrence on Rename/Convert/Split/Merge (degree-capped <= 12)
      B5: Bounded suffix & first/last-char contraction matches (e.g. '榷货务'⊂'在京榷货务', '入内省'⊂'入内内侍省')
    """
    static_identity_samples = _static_identity_samples(bundles)
    ent_info: dict[str, dict[str, Any]] = {}
    headwords_by_title: dict[str, list[dict[str, Any]]] = defaultdict(list)
    events_by_ent: dict[str, list[str]] = defaultdict(list)
    evo_pairs: list[tuple[str, str]] = []
    evo_deg: dict[str, int] = defaultdict(int)

    def touch(name: str, etype: str = "", role: str = "", entry_id: int = 0) -> dict[str, Any]:
        cn = _clean_name(name)
        if not cn:
            return {}
        if cn not in ent_info:
            ent_info[cn] = {
                "title": cn,
                "types": set(),
                "roles": set(),
                "entry_ids": set(),
                "aliases": set(),
                "sample_events": [],
            }
        if etype:
            ent_info[cn]["types"].add(etype)
        if role:
            ent_info[cn]["roles"].add(role)
        if entry_id:
            ent_info[cn]["entry_ids"].add(entry_id)
        return ent_info[cn]

    for b in bundles:
        entry = b["entry"]
        eid = entry["entry_id"]
        hw_cn = _clean_name(entry["title"])
        if hw_cn:
            headwords_by_title[hw_cn].append({"entry_id": eid, "title": entry["title"], "page": entry["page"]})
            touch(hw_cn, entry_id=eid)
        c = b["compiled"] or {}
        for title, kind in scoped_identity.model_type_claims(b):
            touch(title, kind, entry_id=eid)
        for e in c.get("entities") or []:
            if isinstance(e, dict) and e.get("title"):
                touch(e["title"], role=e.get("office_role", ""), entry_id=eid)
        for a in c.get("aliases") or []:
            if isinstance(a, dict) and a.get("entity") and a.get("alias"):
                al = _clean_name(a["alias"])
                if al:
                    touch(a["entity"], entry_id=eid)["aliases"].add(al)
        for ev in c.get("events") or []:
            if not isinstance(ev, dict):
                continue
            ops_short = []
            ev_ents: set[str] = set()
            for op in ev.get("atomic_ops") or []:
                if not isinstance(op, dict):
                    continue
                op_name = op.get("op", "")
                names = []
                for k in ("source", "target", "parent", "child", "holder", "inst", "office"):
                    if op.get(k):
                        cn = _clean_name(op[k])
                        if cn:
                            names.append(cn)
                            ev_ents.add(cn)
                            touch(cn, entry_id=eid)
                for k in ("sources", "targets"):
                    for x in op.get(k) or []:
                        if x:
                            cn = _clean_name(x)
                            if cn:
                                names.append(cn)
                                ev_ents.add(cn)
                                touch(cn, entry_id=eid)
                ops_short.append(f"{op_name}({','.join(names)})")
                if op_name in ("Rename", "Convert", "Split", "Merge"):
                    srcs = [_clean_name(x) for x in ([op.get("source")] if op.get("source") else (op.get("sources") or [])) if _clean_name(x)]
                    tgts = [_clean_name(x) for x in ([op.get("target")] if op.get("target") else (op.get("targets") or [])) if _clean_name(x)]
                    for s in srcs:
                        for t in tgts:
                            if s != t:
                                evo_pairs.append((s, t))
                                evo_deg[s] += 1
                                evo_deg[t] += 1
            ev_line = f"[e{eid} {entry['title']} p.{entry['page']}] @ {ev.get('raw_time','')} | {ev.get('summary','')[:50]} | ops={ops_short}"
            for cn in ev_ents:
                rec = ent_info.get(cn)
                if rec and len(rec["sample_events"]) < 5:
                    rec["sample_events"].append(ev_line[:110])
                if len(events_by_ent[cn]) < 8:
                    events_by_ent[cn].append(ev_line[:140])

    for title, samples in static_identity_samples.items():
        for sample in samples:
            touch(title, entry_id=sample["entry_id"])

    all_names = sorted(ent_info.keys())
    parent = {cn: cn for cn in all_names}
    comp_size = {cn: 1 for cn in all_names}
    adj: dict[str, set[str]] = defaultdict(set)

    def find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: str, b: str) -> bool:
        if a not in parent or b not in parent or a == b:
            return False
        ra, rb = find(a), find(b)
        if ra == rb:
            adj[a].add(b)
            adj[b].add(a)
            return True
        # Hard anti-mega-component guard: never snowball two clusters past max_entities_per_batch!
        if comp_size[ra] + comp_size[rb] > max_entities_per_batch:
            return False
        if ra < rb:
            parent[rb] = ra
            comp_size[ra] += comp_size[rb]
        else:
            parent[ra] = rb
            comp_size[rb] += comp_size[ra]
        adj[a].add(b)
        adj[b].add(a)
        return True

    active_nodes: set[str] = set()

    # B1: Homonym headwords, multi-entry mentions, or conflicting types/roles
    for cn, rec in ent_info.items():
        if len(headwords_by_title.get(cn, [])) >= 2 or len(rec["entry_ids"]) >= 2 or len(rec["types"]) >= 2 or len(rec["roles"]) >= 2:
            active_nodes.add(cn)

    # Priority 1 (Strongest): B3 Punctuation/'、'/'·' equivalence (e.g. 东、西八作司 == 东西八作司)
    by_punct_free: dict[str, list[str]] = defaultdict(list)
    for cn in all_names:
        pf = re.sub(r"[、·（）()]", "", cn)
        if pf:
            by_punct_free[pf].append(cn)
    for grp in by_punct_free.values():
        if len(grp) >= 2:
            for other in grp[1:]:
                union(grp[0], other)
            active_nodes.update(grp)

    # Priority 2: B2 Explicit alias links (direct entity <-> alias first, then shared-alias owners)
    alias_owners: dict[str, set[str]] = defaultdict(set)
    for cn, rec in sorted(ent_info.items()):
        for al in sorted(rec["aliases"]):
            alias_owners[al].add(cn)
            if al in ent_info and al != cn:
                union(cn, al)
                active_nodes.update({cn, al})
    for al, owners in sorted(alias_owners.items(), key=lambda kv: (len(kv[1]), kv[0])):
        if 2 <= len(owners) <= 8:
            ol = sorted(owners)
            for other in ol[1:]:
                union(ol[0], other)
            active_nodes.update(ol)

    # Priority 3: B4 Evolution co-occurrence on Rename/Convert/Split/Merge (lowest-degree pairs first!)
    evo_pairs_sorted = sorted(
        {(min(s, t), max(s, t)) for s, t in evo_pairs if s != t and evo_deg[s] <= 12 and evo_deg[t] <= 12},
        key=lambda p: (evo_deg[p[0]] + evo_deg[p[1]], p[0], p[1]),
    )
    for s, t in evo_pairs_sorted:
        union(s, t)
        active_nodes.update({s, t})

    # Priority 4: B5a O(N) suffix containment blocking (longest/most-specific suffix first!)
    suffix_index: dict[str, list[str]] = defaultdict(list)
    for cn in all_names:
        n = len(cn)
        for k in range(1, min(7, n - 1)):
            suf = cn[k:]
            if len(suf) >= 2 and suf in ent_info and suf not in GENERIC_BLOCKING_TITLES:
                suffix_index[suf].append(cn)
    for suf, supers in sorted(suffix_index.items(), key=lambda kv: (-len(kv[0]), len(kv[1]), kv[0])):
        if 1 <= len(supers) <= 10:
            for sup in sorted(supers):
                union(suf, sup)
                active_nodes.update({suf, sup})

    # Priority 5: B5b Bounded first+last char contraction blocking (e.g. 入内省 ⊂ 入内内侍省)
    fl_buckets: dict[tuple[str, str], list[str]] = defaultdict(list)
    for cn in all_names:
        if len(cn) >= 3 and cn not in GENERIC_BLOCKING_TITLES:
            fl_buckets[(cn[0], cn[-1])].append(cn)
    for bucket in fl_buckets.values():
        if len(bucket) < 2 or len(bucket) > 40:
            continue
        by_len = sorted(bucket, key=lambda x: (len(x), x))
        for i, short in enumerate(by_len):
            matches = [
                long_
                for long_ in by_len[i + 1 :]
                if 1 <= len(long_) - len(short) <= 3 and _is_subseq(short, long_)
            ]
            if 1 <= len(matches) <= 4:
                for m in matches:
                    union(short, m)
                    active_nodes.update({short, m})

    # Collect active connected components
    comp_map: dict[str, list[str]] = defaultdict(list)
    for cn in all_names:
        comp_map[find(cn)].append(cn)
    active_comps = [sorted(c) for c in comp_map.values() if len(c) >= 2 or any(x in active_nodes for x in c)]

    def bfs_order(comp: list[str]) -> list[str]:
        """Edge-locality ordering so if a component must split on char budget, direct neighbors stay together."""
        comp_set = set(comp)
        visited: set[str] = set()
        order: list[str] = []
        for start in comp:
            if start in visited:
                continue
            q = [start]
            visited.add(start)
            while q:
                u = q.pop(0)
                order.append(u)
                for v in sorted(adj.get(u, ())):
                    if v in comp_set and v not in visited:
                        visited.add(v)
                        q.append(v)
        return order

    identity_quotes = _identity_quotes(bundles)

    def build_payload(ent_names: list[str]) -> dict[str, Any]:
        catalog = [
            {
                "title": cn,
                "types": sorted(ent_info[cn]["types"]),
                "roles": sorted(ent_info[cn]["roles"]),
                "entry_ids": sorted(ent_info[cn]["entry_ids"])[:12],
                "aliases": sorted(ent_info[cn]["aliases"])[:8],
                "sample_events": ent_info[cn]["sample_events"][:5],
                "static_relation_samples": static_identity_samples.get(cn, []),
                "evidence": identity_quotes.get(cn, []),
            }
            for cn in ent_names
        ]
        seen_hw: set[tuple[int, str]] = set()
        hws: list[dict[str, Any]] = []
        for cn in ent_names:
            for hw in headwords_by_title.get(cn, []):
                key = (hw["entry_id"], hw["title"])
                if key not in seen_hw:
                    seen_hw.add(key)
                    hws.append(hw)
        seen_ev: set[str] = set()
        evs: list[str] = []
        for cn in ent_names:
            for evl in events_by_ent.get(cn, []):
                if evl not in seen_ev:
                    seen_ev.add(evl)
                    evs.append(evl)
                    if len(evs) >= max_events_per_batch:
                        break
            if len(evs) >= max_events_per_batch:
                break
        return {
            "headwords": hws,
            "candidate_entities": catalog,
            "all_events": evs,
        }

    def payload_size(ent_names: list[str]) -> int:
        return len(json.dumps(build_payload(ent_names), ensure_ascii=False))

    # Split any oversized component deterministically by BFS locality so EVERY unit strictly fits capacity limits
    bounded_units: list[list[str]] = []
    for comp in sorted(active_comps, key=lambda c: (-len(c), c[0])):
        if len(comp) <= max_entities_per_batch and payload_size(comp) <= max_chars_per_batch:
            bounded_units.append(comp)
            continue
        cur: list[str] = []
        for cn in bfs_order(comp):
            trial = cur + [cn]
            if cur and (len(trial) > max_entities_per_batch or payload_size(trial) > max_chars_per_batch):
                bounded_units.append(cur)
                cur = [cn]
            else:
                cur = trial
        if cur:
            bounded_units.append(cur)

    # First-Fit Decreasing bin packing into capacity-bounded batches
    batches_ents: list[list[str]] = []
    for unit in sorted(bounded_units, key=lambda u: (-len(u), u[0])):
        placed = False
        for idx, b_ents in enumerate(batches_ents):
            if len(b_ents) + len(unit) <= max_entities_per_batch:
                cand = b_ents + unit
                if payload_size(cand) <= max_chars_per_batch:
                    batches_ents[idx] = cand
                    placed = True
                    break
        if not placed:
            batches_ents.append(list(unit))

    blocks: list[dict[str, Any]] = []
    max_e, max_ev, max_ch = 0, 0, 0
    for idx, b_ents in enumerate(batches_ents):
        p = build_payload(b_ents)
        ch = len(json.dumps(p, ensure_ascii=False))
        max_e = max(max_e, len(p["candidate_entities"]))
        max_ev = max(max_ev, len(p["all_events"]))
        max_ch = max(max_ch, ch)
        blocks.append({"block_id": idx, "entity_titles": b_ents, "payload": p, "chars": ch})

    stats = {
        "total_entities": len(all_names),
        "active_entities": sum(len(b["entity_titles"]) for b in blocks),
        "skipped_singletons": len(all_names) - sum(len(b["entity_titles"]) for b in blocks),
        "num_blocks": len(blocks),
        "max_entities_in_block": max_e,
        "max_events_in_block": max_ev,
        "max_chars_in_block": max_ch,
        "limits": {
            "max_entities_per_batch": max_entities_per_batch,
            "max_events_per_batch": max_events_per_batch,
            "max_chars_per_batch": max_chars_per_batch,
        },
        "overflow_blocks": sum(
            1
            for b in blocks
            if len(b["payload"]["candidate_entities"]) > max_entities_per_batch
            or len(b["payload"]["all_events"]) > max_events_per_batch
            or b["chars"] > max_chars_per_batch
        ),
    }
    return blocks, stats


def _run_batches(label, batches, process, max_workers):
    """Collect independent model decisions in input order regardless of completion order."""
    if not batches:
        return []
    if len(batches) == 1:
        return [process(batches[0])]
    results = [None] * len(batches)
    start = time.monotonic()
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        pending = {pool.submit(process, batch): i for i, batch in enumerate(batches)}
        for done, future in enumerate(as_completed(pending), 1):
            results[pending[future]] = future.result()
            if done % 10 == 0 or done == len(batches):
                print(f"[{label}] {done}/{len(batches)} | elapsed={time.monotonic()-start:.1f}s", flush=True)
    return results


def _distinct_proposals(results, group, *required):
    """Identical labels can have different source evidence and scopes."""
    seen = set()
    for result in results:
        rows = result.get(group) if isinstance(result, dict) else None
        if not isinstance(rows, list):
            continue
        for row in rows:
            if not isinstance(row, dict) or not all(
                isinstance(row.get(k), str) and row[k].strip() for k in required
            ):
                continue
            signature = json.dumps(row, ensure_ascii=False, sort_keys=True)
            if signature not in seen:
                seen.add(signature)
                yield row


def run_stage2_global_er(
    bundles: list[dict[str, Any]],
    runner: LLMRunner,
    *,
    max_workers: int = 4,
    max_entities_per_batch: int = 60,
    max_events_per_batch: int = 80,
    max_chars_per_batch: int = 24000,
    prepared: tuple[list[dict], dict] | None = None,
) -> dict[str, Any]:
    blocks, b_stats = prepared if prepared is not None else build_er_blocks(
        bundles,
        max_entities_per_batch=max_entities_per_batch,
        max_events_per_batch=max_events_per_batch,
        max_chars_per_batch=max_chars_per_batch,
    )
    if b_stats.get("overflow_blocks", 0) > 0:
        raise RuntimeError(
            f"Refusing to run Stage 2 Global ER with {b_stats['overflow_blocks']} overflow block(s): {b_stats}"
        )
    def run_block(blk: dict[str, Any]) -> dict[str, Any]:
        return runner.call_json(
            [
                {"role": "system", "content": prompts_v3.A2_GLOBAL_ER_V3_SYSTEM},
                {
                    "role": "user",
                    "content": "请对以下分块候选实体与事件执行跨词条消歧与冲突检测：\n\n"
                    + json.dumps(blk["payload"], ensure_ascii=False),
                },
            ],
            tag=f"v3c_a2_global_er_b{blk['block_id']}",
        )

    results = _run_batches("Stage2A", blocks, run_block, max_workers)

    return {
        "synonym_merges": list(_distinct_proposals(results, "synonym_merges", "from_title", "to_title")),
        "homonym_splits": [s for s in _distinct_proposals(results, "homonym_splits", "original_title")
                           if isinstance(s.get("splits"), list)],
        "blocked_identity_pairs": [
            row for row in _distinct_proposals(results, "blocked_identity_pairs", "entity_a", "entity_b")
            if _clean_name(row["entity_a"]) != _clean_name(row["entity_b"])],
        "dictionary_conflicts": list(_distinct_proposals(results, "dictionary_conflicts", "summary")),
        "blocking_stats": b_stats,
    }


def _collect_bundle_entity_titles(bundles: list[dict[str, Any]]) -> set[str]:
    titles: set[str] = set()
    for b in bundles:
        c = b.get("compiled") or {}
        for e in c.get("entities") or []:
            if isinstance(e, dict) and isinstance(e.get("title"), str) and e.get("title"):
                titles.add(_clean_name(e["title"]))
        sa = c.get("static_attestations") if isinstance(c.get("static_attestations"), dict) else {}
        for x in sa.get("entities_attest") or []:
            if isinstance(x, dict) and isinstance(x.get("entity"), str) and x.get("entity"):
                titles.add(_clean_name(x["entity"]))
        for x in sa.get("relations_attest") or []:
            if isinstance(x, dict):
                for k in ("subject", "object"):
                    if isinstance(x.get(k), str) and x.get(k):
                        titles.add(_clean_name(x[k]))
        for x in sa.get("duties_attest") or []:
            if isinstance(x, dict) and isinstance(x.get("holder"), str) and x.get("holder"):
                titles.add(_clean_name(x["holder"]))
        for ev in c.get("events") or []:
            if not isinstance(ev, dict):
                continue
            for op in ev.get("atomic_ops") or []:
                if not isinstance(op, dict):
                    continue
                for k in ("source", "target", "parent", "child", "holder", "inst", "office"):
                    if isinstance(op.get(k), str) and op.get(k):
                        titles.add(_clean_name(op[k]))
                for k in ("sources", "targets"):
                    if isinstance(op.get(k), list):
                        for v in op[k]:
                            if isinstance(v, str) and v:
                                titles.add(_clean_name(v))
    titles.discard("")
    return titles


def apply_er_plan(
    bundles: list[dict[str, Any]],
    er_plan: dict[str, Any],
) -> tuple[list[dict[str, Any]], list[tuple[str, str]], list[dict], list[tuple[str, str, str, int]]]:
    blocked = [
        (scoped_identity.name(pair["entity_a"]), scoped_identity.name(pair["entity_b"]))
        for pair in er_plan.get("blocked_identity_pairs") or []
        if isinstance(pair, dict) and pair.get("entity_a") and pair.get("entity_b")
    ]
    rewritten, stats, groups = scoped_identity.apply_occurrence_plan(
        bundles, er_plan, stage="2A", blocked_pairs=blocked,
    )
    # Even one grounded branch retains its qualifier. A missing branch does
    # not prove that the supported branch and the unqualified name are identical.
    er_plan["pruned_singleton_splits"] = []
    er_plan["surviving_split_groups"] = groups
    er_plan["occurrence_stats"] = stats
    for group in groups:
        blocked.extend(combinations(group, 2))
    conflicts = [x for x in (er_plan.get("dictionary_conflicts") or []) if isinstance(x, dict)]
    return rewritten, blocked, conflicts, []


# =============================================================================
# Stage 2 Pass 2B: Cross-Block Global Canonical Consolidation
# =============================================================================
PASS2B_MAJOR_HUB_PREFIXES: tuple[str, ...] = tuple(
    sorted(
        {
            "尚书省户部", "尚书省刑部", "尚书省礼部", "尚书省兵部", "尚书省工部", "尚书省吏部",
            "侍卫亲军马军司", "侍卫亲军步军司", "入内内侍省", "军头引见司",
            "中书门下", "尚书省", "中书省", "门下省", "枢密院", "秘书省", "内侍省",
            "御史台", "太常寺", "大理寺", "太府寺", "司农寺", "光禄寺", "鸿胪寺",
            "卫尉寺", "太仆寺", "宗正寺", "国子监", "将作监", "少府监", "军器监",
            "都水监", "殿前司", "开封府", "临安府", "翰林院", "集贤院", "昭文馆",
            "崇文院", "宣徽院", "审官院", "审刑院", "三班院", "皇城司", "仪鸾司",
            "三司", "户部", "刑部", "礼部", "兵部", "工部", "吏部",
        },
        key=len,
        reverse=True,
    )
)

PASS2B_GENERIC_OFFICE_STEMS: frozenset[str] = frozenset({
    "判官", "推官", "主簿", "令史", "书令史", "提举", "管勾", "检法", "干办",
    "勾当", "副使", "使", "郎中", "员外郎", "尚书", "侍郎", "丞", "卿", "少卿",
    "博士", "录事", "孔目官", "勾押官", "前行", "后行", "贴司", "守当官",
    "押司官", "总监", "监官", "都事", "主事", "检正", "勾当官", "干办公事",
    "提举官", "主管官", "判事", "知事", "长官", "属官", "吏人", "官吏",
})


def _strip_parens_title(title: str) -> str:
    return re.sub(r"[（(][^（）()]*[）)]$", "", _clean_name(title)).strip()


def _normalize_pass2b_stem(name: str, *, allow_strip_du: bool = True) -> str:
    s = _strip_parens_title(name)
    if allow_strip_du and s.startswith("都") and len(s) >= 3:
        s = s[1:]
    if len(s) >= 3 and s[-1] in ("部", "司"):
        s = s[:-1]
    return s


def _strip_major_hub_prefix(base_title: str) -> tuple[str, bool]:
    for pref in PASS2B_MAJOR_HUB_PREFIXES:
        if base_title.startswith(pref) and len(base_title) - len(pref) >= 2:
            return base_title[len(pref):], True
    return base_title, False


def _collect_pass2b_profiles(bundles: list[dict[str, Any]]) -> tuple[dict[str, dict[str, Any]], set[frozenset[str]]]:
    """Build per-entity profiles and extract existing Rename/Convert pairs from post-Pass-2A bundles."""
    headwords = {_clean_name(b["entry"]["title"]) for b in bundles}
    type_claims: dict[str, set[str]] = defaultdict(set)
    parents: dict[str, set[str]] = defaultdict(set)
    entry_ids: dict[str, set[int]] = defaultdict(set)
    years: dict[str, list[int]] = defaultdict(list)
    samples: dict[str, list[str]] = defaultdict(list)
    rename_or_convert_pairs: set[frozenset[str]] = set()

    def _note_year(title: str, raw_time: str) -> None:
        if not raw_time:
            return
        nt = NT.normalize_time(raw_time)
        if nt.year_start is not None and nt.year_start >= 960:
            years[title].append(nt.year_start)

    def _note_sample(title: str, text: str) -> None:
        txt = re.sub(r"\s+", " ", (text or "")).strip()[:50]
        if txt and len(samples[title]) < 3 and txt not in samples[title]:
            samples[title].append(txt)

    for b in bundles:
        eid = b["entry"]["entry_id"]
        c = b.get("compiled") or {}
        for title, kind in scoped_identity.model_type_claims(b):
            t = _clean_name(title)
            type_claims[t].add(kind)
            entry_ids[t].add(eid)
        for e in c.get("entities") or []:
            if not isinstance(e, dict):
                continue
            t = _clean_name(e.get("title", ""))
            if not t:
                continue
            entry_ids[t].add(eid)
        sa = c.get("static_attestations") if isinstance(c.get("static_attestations"), dict) else {}
        for x in sa.get("entities_attest") or []:
            if not isinstance(x, dict):
                continue
            t = _clean_name(x.get("entity", ""))
            if t:
                entry_ids[t].add(eid)
                _note_year(t, str(x.get("raw_time", "")))
                _note_sample(t, str(x.get("summary") or x.get("quote") or ""))
        for x in sa.get("relations_attest") or []:
            if not isinstance(x, dict):
                continue
            sub = _clean_name(x.get("subject", ""))
            obj = _clean_name(x.get("object", ""))
            rt = str(x.get("relation_type") or "")
            raw_t = str(x.get("raw_time", ""))
            if sub:
                entry_ids[sub].add(eid)
                _note_year(sub, raw_t)
            if obj:
                entry_ids[obj].add(eid)
                _note_year(obj, raw_t)
            if sub and obj and sub != obj:
                if rt in ("上下级机构", "统称与实例", "编制隶属"):
                    parents[obj].add(sub)
        for x in sa.get("duties_attest") or []:
            if isinstance(x, dict):
                h = _clean_name(x.get("holder", ""))
                if h:
                    entry_ids[h].add(eid)
                    _note_year(h, str(x.get("raw_time", "")))
        for ev in c.get("events") or []:
            if not isinstance(ev, dict):
                continue
            raw_t = str(ev.get("raw_time", ""))
            summ = str(ev.get("summary") or ev.get("quote") or "")
            for op in ev.get("atomic_ops") or []:
                if not isinstance(op, dict):
                    continue
                op_name = op.get("op", "")
                ek = op.get("edge_kind", "")
                if op_name in ("Rename", "Convert"):
                    s = _clean_name(op.get("source", ""))
                    t = _clean_name(op.get("target", ""))
                    if s and t and s != t:
                        rename_or_convert_pairs.add(frozenset({s, t}))
                if op_name in ("Attach", "Detach") and ek == "E_H":
                    p = _clean_name(op.get("parent", ""))
                    ch = _clean_name(op.get("child", ""))
                    if p and ch and p != ch:
                        parents[ch].add(p)
                if op_name in ("Assign", "Revoke") and ek == "E_S":
                    inst = _clean_name(op.get("inst", ""))
                    off = _clean_name(op.get("office", ""))
                    if inst and off and inst != off:
                        parents[off].add(inst)
                for k in ("source", "target", "parent", "child", "holder", "inst", "office"):
                    v = _clean_name(op.get(k, "")) if isinstance(op.get(k), str) else ""
                    if v:
                        entry_ids[v].add(eid)
                        _note_year(v, raw_t)
                        _note_sample(v, f"{raw_t}:{summ}" if raw_t else summ)
                for k in ("sources", "targets"):
                    if isinstance(op.get(k), list):
                        for raw_v in op[k]:
                            v = _clean_name(raw_v) if isinstance(raw_v, str) else ""
                            if v:
                                entry_ids[v].add(eid)
                                _note_year(v, raw_t)
                                _note_sample(v, f"{raw_t}:{summ}" if raw_t else summ)

    static_identity_samples = _static_identity_samples(bundles)
    profiles: dict[str, dict[str, Any]] = {}
    identity_quotes = _identity_quotes(bundles)

    for t in sorted(entry_ids):
        if not t:
            continue
        claims = sorted(type_claims.get(t, ()))
        etype = claims[0] if len(claims) == 1 else ""
        ys = years.get(t) or []
        profiles[t] = {
            "title": t,
            "type": etype,
            "type_claims": claims,
            "is_headword": t in headwords,
            "parents": sorted(parents.get(t, ()))[:8],
            "entry_ids": sorted(entry_ids.get(t, ()))[:8],
            "year_min": min(ys) if ys else None,
            "year_max": max(ys) if ys else None,
            "samples": samples.get(t, [])[:3],
            "static_relation_samples": static_identity_samples.get(t, []),
            "evidence": identity_quotes.get(t, []),
        }
    return profiles, rename_or_convert_pairs


# Reuse this index only while the underlying entity mentions have not changed.
IdentityIndex = tuple[dict[str, dict[str, Any]], set[frozenset[str]]]


def build_cross_block_canonical_blocks(
    bundles: list[dict[str, Any]],
    *,
    protected_split_groups: list[set[str]] | None = None,
    max_entities_per_batch: int = 45,
    max_chars_per_batch: int = 18000,
    index: IdentityIndex | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Build capacity-bounded Pass 2B cross-block candidate clusters for mega-hub prefix/suffix consolidation."""
    profiles, _ = index or _collect_pass2b_profiles(bundles)
    prot_sets = [set(g) for g in (protected_split_groups or []) if len(g) >= 2]

    def _all_in_one_protected_group(titles: set[str]) -> bool:
        return any(titles.issubset(g) for g in prot_sets)

    # Buckets strictly partitioned by entity type so 机构 and 官职 are NEVER mixed
    raw_buckets: dict[tuple[str, ...], set[str]] = defaultdict(set)

    # Key A: Same-parent prefix/suffix stem (covers arbitrary parent P -> C & P+C)
    for t, prof in profiles.items():
        etype = prof["type"]
        if not etype:
            continue
        c_base = _strip_parens_title(t)
        for p in prof["parents"]:
            p_base = _strip_parens_title(p)
            if not p_base:
                continue
            rem = c_base[len(p_base):] if (c_base.startswith(p_base) and len(c_base) - len(p_base) >= 2) else c_base
            stem = _normalize_pass2b_stem(rem, allow_strip_du=(etype == "机构"))
            if len(stem) >= 2:
                raw_buckets[("A", p_base, etype, stem)].add(t)
            if len(rem) >= 2:
                raw_buckets[("A_RAW", p_base, etype, rem)].add(t)

    # Key B: Global major-hub prefix-stripped core stem (bridges variants lacking explicit parent edges)
    for t, prof in profiles.items():
        etype = prof["type"]
        if not etype:
            continue
        c_base = _strip_parens_title(t)
        rem, had_hub_pref = _strip_major_hub_prefix(c_base)
        if etype == "机构":
            stem = _normalize_pass2b_stem(rem, allow_strip_du=True)
            if len(stem) >= 2:
                raw_buckets[("B_INST", etype, stem)].add(t)
        else:
            # For 官职, avoid collapsing unrelated generic titles (e.g. 判官/主簿 across 50 ministries):
            # only group globally when stem is specific (len >= 4 and not generic suffix) OR exact base matches
            if rem not in PASS2B_GENERIC_OFFICE_STEMS and len(rem) >= 4:
                raw_buckets[("B_OFF", etype, rem)].add(t)
            if len(c_base) >= 2 and c_base != t:
                # Same base with different parenthetical disambiguation / prefix
                raw_buckets[("B_BASE", etype, c_base)].add(t)
                if c_base in profiles and profiles[c_base]["type"] == etype:
                    raw_buckets[("B_BASE", etype, c_base)].add(c_base)

    # Filter meaningful clusters (>=2 titles, not purely a single protected split group, cap <= 25)
    valid_clusters: list[tuple[str, set[str]]] = []
    skipped_oversized = 0
    for key, members in sorted(raw_buckets.items()):
        if len(members) < 2:
            continue
        if _all_in_one_protected_group(members):
            continue
        # For Key B_INST, require at least one member to have a hub prefix, parenthetical, or 部/司/都 variance
        if key[0] == "B_INST":
            bases = {_strip_parens_title(m) for m in members}
            has_pref = any(_strip_major_hub_prefix(b)[1] for b in bases)
            has_paren = any(m != _strip_parens_title(m) for m in members)
            has_suf_var = len({b for b in bases}) >= 2
            if not (has_pref or has_paren or has_suf_var):
                continue
        if len(members) > 25:
            # Refine oversized bucket by exact paren-stripped remainder (without 都/部/司 stripping)
            sub_map: dict[str, set[str]] = defaultdict(set)
            for m in members:
                rem, _ = _strip_major_hub_prefix(_strip_parens_title(m))
                sub_map[rem].add(m)
            added_sub = False
            for rem_k, subm in sorted(sub_map.items()):
                if 2 <= len(subm) <= 25 and not _all_in_one_protected_group(subm):
                    valid_clusters.append((f"{key[0]}:{rem_k}", subm))
                    added_sub = True
            if not added_sub:
                skipped_oversized += 1
            continue
        valid_clusters.append((":".join(key), members))

    # Union overlapping clusters of the same entity type (respecting size cap <= 25)
    by_type_clusters: dict[str, list[set[str]]] = defaultdict(list)
    for _, members in valid_clusters:
        et = profiles[next(iter(members))]["type"]
        by_type_clusters[et].append(set(members))

    merged_clusters: list[list[str]] = []
    for et in ("机构", "官职"):
        cl_list = by_type_clusters.get(et) or []
        if not cl_list:
            continue
        # Union-find only when resulting component stays <= 25
        comps: list[set[str]] = []
        for s in sorted(cl_list, key=lambda x: (-len(x), sorted(x))):
            placed = False
            for comp in comps:
                if (comp & s) and len(comp | s) <= 25:
                    comp |= s
                    placed = True
                    break
            if not placed:
                comps.append(set(s))
        # Deduplicate exact subset clusters
        deduped: list[set[str]] = []
        for comp in sorted(comps, key=lambda x: (-len(x), sorted(x))):
            if any(comp.issubset(prev) for prev in deduped):
                continue
            if not _all_in_one_protected_group(comp):
                deduped.append(comp)
        for comp in deduped:
            merged_clusters.append(sorted(comp))

    # Pack clusters into capacity-bounded Pass 2B LLM batches
    blocks: list[dict[str, Any]] = []
    cur_clusters: list[dict[str, Any]] = []
    cur_ents: set[str] = set()

    def _flush() -> None:
        if not cur_clusters:
            return
        payload = {"candidate_clusters": list(cur_clusters)}
        chars = len(json.dumps(payload, ensure_ascii=False))
        blocks.append({
            "block_id": len(blocks),
            "cluster_count": len(cur_clusters),
            "entity_count": len(cur_ents),
            "serialized_chars": chars,
            "payload": payload,
        })

    for cid, titles in enumerate(merged_clusters):
        cl_obj = {
            "cluster_id": cid,
            "type": profiles[titles[0]]["type"],
            "entities": [profiles[t] for t in titles],
        }
        cand_clusters = cur_clusters + [cl_obj]
        cand_ents = cur_ents | set(titles)
        cand_chars = len(json.dumps({"candidate_clusters": cand_clusters}, ensure_ascii=False))
        if cur_clusters and (len(cand_ents) > max_entities_per_batch or cand_chars > max_chars_per_batch):
            _flush()
            cur_clusters = [cl_obj]
            cur_ents = set(titles)
        else:
            cur_clusters = cand_clusters
            cur_ents = cand_ents
    _flush()

    stats = {
        "total_profiles": len(profiles),
        "total_clusters": len(merged_clusters),
        "total_blocks": len(blocks),
        "total_candidate_entities": len({t for cl in merged_clusters for t in cl}),
        "skipped_oversized_buckets": skipped_oversized,
        "max_entities_in_block": max((b["entity_count"] for b in blocks), default=0),
        "max_chars_in_block": max((b["serialized_chars"] for b in blocks), default=0),
    }
    return blocks, stats


def run_stage2_cross_block_er(
    rewritten_2a: list[dict[str, Any]],
    runner: LLMRunner,
    *,
    protected_split_groups: list[set[str]] | None = None,
    max_workers: int = 4,
    max_entities_per_batch: int = 45,
    max_chars_per_batch: int = 18000,
    index: IdentityIndex | None = None,
) -> dict[str, Any]:
    blocks, b_stats = build_cross_block_canonical_blocks(
        rewritten_2a, index=index,
        protected_split_groups=protected_split_groups,
        max_entities_per_batch=max_entities_per_batch,
        max_chars_per_batch=max_chars_per_batch,
    )
    if not blocks:
        return {"synonym_merges": [], "blocking_stats": b_stats}

    def run_block(blk: dict[str, Any]) -> dict[str, Any]:
        return runner.call_json(
            [
                {"role": "system", "content": prompts_v3.A2B_CROSS_BLOCK_MERGE_SYSTEM},
                {
                    "role": "user",
                    "content": "请对以下跨分块候选实体簇执行同义全称/简称归一化判定：\n\n"
                    + json.dumps(blk["payload"], ensure_ascii=False),
                },
            ],
            tag=f"v3c_a2b_cross_er_b{blk['block_id']}",
        )

    results = _run_batches("Stage2B", blocks, run_block, max_workers)
    merges = [row for row in _distinct_proposals(results, "synonym_merges", "from_title", "to_title")
              if _clean_name(row["from_title"]) != _clean_name(row["to_title"])]
    return {"synonym_merges": merges, "blocking_stats": b_stats}


def build_staffing_identity_candidates(
    bundles: list[dict[str, Any]],
    dictionary: dict[int, dict],
    *, index: IdentityIndex | None = None,
) -> list[dict[str, Any]]:
    """Find institution name variants that share a dated, named staffing event."""
    profiles, _ = index or _collect_pass2b_profiles(bundles)
    staffing = defaultdict(lambda: defaultdict(set))
    for bundle in bundles:
        eid = bundle["entry"]["entry_id"]
        source = dictionary.get(eid, {}).get("full_text", "")
        for raw_title, key, quote in scoped_identity.staffing_accounts(bundle):
            institution = _clean_name(raw_title)
            if len(quote) >= 8 and quote in source and profiles.get(institution, {}).get("type") == "机构":
                staffing[key][institution].add(eid)

    hits = defaultdict(list)
    for (year, month, leap, office), mentions in sorted(staffing.items()):
        if not 2 <= len(mentions) <= 4:
            continue
        for a, b in combinations(sorted(mentions), 2):
            base_a, base_b = _strip_parens_title(a), _strip_parens_title(b)
            if min(len(base_a), len(base_b)) < 2 or base_a[-2:] != base_b[-2:]:
                continue
            if not mentions[a].isdisjoint(mentions[b]):
                continue
            hits[(a, b)].append({
                "year": year, "month": month, "is_leap_month": leap, "office": office,
                "entry_ids": {a: sorted(mentions[a]), b: sorted(mentions[b])},
            })

    entries_by_page = defaultdict(list)
    for entry in dictionary.values():
        if str(entry.get("page", "")).isdigit():
            entries_by_page[int(entry["page"])].append(entry)

    candidates = []
    for (a, b), events in sorted(hits.items()):
        direct_ids = {title: sorted({eid for ev in events for eid in ev["entry_ids"][title]})[:2] for title in (a, b)}
        source_ids = set(direct_ids[a] + direct_ids[b])
        direct_entries = [dictionary[eid] for eid in sorted(source_ids)]
        parents = sorted(set(profiles[a]["parents"] + profiles[b]["parents"]), key=lambda p: (-len(p), p))
        suffix = _strip_parens_title(a)[-2:]
        nearby = {}
        for entry in direct_entries:
            page = str(entry.get("page", ""))
            if not page.isdigit():
                continue
            for candidate_page in range(int(page) - 1, int(page) + 2):
                for neighbor in entries_by_page[candidate_page]:
                    eid = neighbor["entry_id"]
                    body = neighbor["full_text"]
                    if eid in source_ids or suffix not in body or not any(p in body for p in parents):
                        continue
                    score = (sum(p in body for p in parents), -abs(candidate_page - int(page)), -abs(eid - entry["entry_id"]))
                    nearby[eid] = max(score, nearby.get(eid, score))
        adjacent_ids = sorted(nearby, key=lambda eid: (nearby[eid], -eid), reverse=True)[:3]
        sources = [
            {"entry_id": row["entry_id"], "title": row["title"], "page": row.get("page", ""),
             "text": row["full_text"][:1200]}
            for row in direct_entries + [dictionary[eid] for eid in adjacent_ids]
        ]
        candidates.append({
            "entities": [profiles[a], profiles[b]], "shared_events": events[:3],
            "direct_entry_ids": direct_ids, "sources": sources,
        })
    return candidates


def review_staffing_identity_candidates(
    candidates: list[dict[str, Any]], runner: LLMRunner, *, max_workers: int = 4,
) -> dict[str, Any]:
    """Review each pair against the supplied dictionary text, preserving the verdict and quotations."""
    def review(candidate: dict[str, Any]) -> dict[str, Any]:
        a, b = (item["title"] for item in candidate["entities"])
        result = runner.call_json(
            [
                {"role": "system", "content": prompts_v3.A2C_STAFFING_IDENTITY_SYSTEM},
                {"role": "user", "content": json.dumps(candidate, ensure_ascii=False)},
            ],
            tag=f"v3c_a2c_{a}_{b}",
        )
        sources = {item["entry_id"]: item["text"] for item in candidate["sources"]}
        evidence = result.get("evidence")

        def is_verbatim(item: Any) -> bool:
            if not isinstance(item, dict):
                return False
            eid, quote = item.get("entry_id"), item.get("quotation")
            if type(eid) is not int or not isinstance(quote, str):
                return False
            quote = quote.strip()
            return len(quote) >= 6 and quote in sources.get(eid, "")

        valid_ids = (
            {item["entry_id"] for item in evidence}
            if isinstance(evidence, list) and all(is_verbatim(item) for item in evidence)
            else set()
        )
        accepted = (
            result.get("verdict") == "same"
            and all(valid_ids.intersection(candidate["direct_entry_ids"][t]) for t in (a, b))
        )
        canonical = sorted(candidate["entities"], key=lambda p: (not p["is_headword"], p["title"]))[0]["title"]
        return {
            "entities": [a, b], "verdict": result.get("verdict"), "reason": result.get("reason", ""),
            "evidence": evidence, "verified": accepted, "canonical": canonical,
        }

    with ThreadPoolExecutor(max_workers=max(1, max_workers)) as pool:
        verdicts = list(pool.map(review, candidates))
    # Limit this pass to unambiguous pairs. Overlapping model verdicts remain reviewable in the log.
    counts = defaultdict(int)
    for item in verdicts:
        if item["verified"]:
            for title in item["entities"]:
                counts[title] += 1
    merges = [
        {"from_title": next(t for t in item["entities"] if t != item["canonical"]),
         "to_title": item["canonical"], "reason": item["reason"], "evidence": item["evidence"]}
        for item in verdicts if item["verified"] and all(counts[t] == 1 for t in item["entities"])
    ]
    return {"stage": "2C", "candidate_count": len(candidates), "verdicts": verdicts, "synonym_merges": merges}


def apply_pass2b_merges(
    bundles: list[dict[str, Any]],
    pass2b_plan: dict[str, Any],
    *,
    blocked_pairs: list[tuple[str, str]],
    extra_aliases: list[tuple[str, str, str, int]],
    protected_split_groups: list[set[str]] | None = None,
    index: IdentityIndex | None = None,
) -> tuple[list[dict[str, Any]], list[tuple[str, str]], list[tuple[str, str, str, int]], dict[str, Any]]:
    """Keep cross-block proposals and rewrite only locally corroborated occurrences."""
    profiles, succession_pairs = index or _collect_pass2b_profiles(bundles)
    normalized_profiles = {scoped_identity.name(k): profile for k, profile in profiles.items()}
    blocked_set = {frozenset(map(scoped_identity.name, pair)) for pair in blocked_pairs}
    succession = {frozenset(map(scoped_identity.name, pair)) for pair in succession_pairs}
    groups = [set(map(scoped_identity.name, group)) for group in (protected_split_groups or [])]
    protected = {frozenset(pair) for group in groups for pair in combinations(group, 2)}
    denied = list(blocked_pairs)
    stats = dict.fromkeys((
        "proposed", "accepted", "rejected_unknown", "rejected_cross_type", "rejected_parent_child",
        "rejected_blocked", "rejected_split_sibling", "rejected_rename_pair", "rejected_cycle",
    ), 0)
    if not pass2b_plan.get("synonym_merges"):
        stats.update(accepted_merges=0, resolved_merges=0, resolved_occurrences=0,
                     unresolved_occurrences=0, preserved_proposals=0, rejected_no_evidence=0)
        return bundles, blocked_pairs, extra_aliases, stats
    for proposal in pass2b_plan.get("synonym_merges") or []:
        if not isinstance(proposal, dict):
            continue
        src, dst = (scoped_identity.name(proposal.get(key)) for key in ("from_title", "to_title"))
        if not src or not dst or src == dst:
            continue
        stats["proposed"] += 1
        pair = frozenset((src, dst))
        if src not in normalized_profiles or dst not in normalized_profiles:
            reason = "rejected_unknown"
        elif pair in protected:
            reason = "rejected_split_sibling"
        elif pair in blocked_set:
            reason = "rejected_blocked"
        elif pair in succession:
            reason = "rejected_rename_pair"
        elif not normalized_profiles[src]["type"] or not normalized_profiles[dst]["type"]:
            reason = "rejected_unknown"
        elif normalized_profiles[src]["type"] != normalized_profiles[dst]["type"]:
            reason = "rejected_cross_type"
        elif (src in map(scoped_identity.name, normalized_profiles[dst]["parents"])
              or dst in map(scoped_identity.name, normalized_profiles[src]["parents"])):
            reason = "rejected_parent_child"
        else:
            continue
        stats[reason] += 1
        denied.append((src, dst))

    rewritten, occurrence_stats, _ = scoped_identity.apply_occurrence_plan(
        bundles, pass2b_plan, stage=pass2b_plan.get("stage", "2B"),
        blocked_pairs=denied, protected_groups=groups,
    )
    stats.update(occurrence_stats)
    stats["accepted"] = stats["resolved_merges"] = occurrence_stats["accepted_merges"]
    stats["rejected_no_evidence"] = stats["proposed"] - stats["accepted"] - sum(
        count for key, count in stats.items() if key.startswith("rejected_")
    )
    return rewritten, blocked_pairs, extra_aliases, stats


# =============================================================================
def resolve_identities(bundles, plan, dictionary, *, runner=None, max_workers=4, occurrence_runner=None,
                       dynamic_runner=None):
    """Apply one identity policy. Without a runner, use only archived decisions."""
    current, blocked, conflicts, aliases = apply_er_plan(bundles, plan)
    groups = [set(group) for group in plan["surviving_split_groups"]]
    stats = {"2A": plan["occurrence_stats"]}
    index = _collect_pass2b_profiles(current)
    for stage in ("2B", "2C"):
        if stage == "2B":
            if runner is not None:
                review = run_stage2_cross_block_er(
                    current, runner, protected_split_groups=groups, max_workers=max_workers, index=index)
                plan["pass2b_synonym_merges"] = review["synonym_merges"]
                plan["pass2b_blocking_stats"] = review["blocking_stats"]
            step = {"synonym_merges": plan.get("pass2b_synonym_merges", [])}
        else:
            if runner is not None:
                candidates = build_staffing_identity_candidates(current, dictionary, index=index)
                plan["staffing_identity_review"] = review_staffing_identity_candidates(
                    candidates, runner, max_workers=max_workers)
            step = plan.get("staffing_identity_review") or {}
        current, blocked, aliases, stats[stage] = apply_pass2b_merges(
            current, dict(step, stage=stage), blocked_pairs=blocked, extra_aliases=aliases,
            protected_split_groups=groups, index=index)
        if stage == "2B" and (stats[stage]["resolved_occurrences"] or stats[stage]["unresolved_occurrences"]):
            index = _collect_pass2b_profiles(current)
    reviewer = occurrence_runner if occurrence_runner is not None else runner
    if reviewer is not None or "occurrence_review" in plan:
        stats["review"] = occurrence_review.complete(
            bundles, current, plan, blocked, reviewer, _run_batches, max_workers)
    if dynamic_runner is not None or (reviewer is None and "dynamic_review" in plan):
        from . import dynamic_review
        stats["dynamic"] = dynamic_review.complete(
            bundles, current, plan, blocked, dynamic_runner, _run_batches, max_workers)
    elif reviewer is not None:
        plan.pop("dynamic_review", None)
    plan["occurrence_stats"] = stats
    return current, blocked, conflicts, aliases


# Stage 2: Materialize the V3 graph and enforce its evidence constraints
# =============================================================================
def materialize_v3_db(
    db_path: Path,
    bundles: list[dict[str, Any]],
    by_title: dict[str, list[dict]],
    *,
    blocked_pairs: list[tuple[str, str]],
    conflicts: list[dict],
    extra_aliases: list[tuple[str, str, str, int]],
) -> tuple[sqlite3.Connection, dict[str, Any]]:
    bundles, local = local_identity.localize(bundles)
    admission = prepare_entity_admission(bundles, by_title)
    bundles = admission.bundles
    conn = schema_v3.init_v3_db(db_path)

    ent_id_by_title: dict[str, int] = {}
    ent_type_by_title = admission.types
    duty_ids: dict[tuple[str, str | None, str], int] = {}

    def dict_catalog_category(title: str, *, source_eid: int | None = None) -> tuple[str | None, int | None]:
        cleaned = _clean_name(title)
        records = by_title.get(cleaned, [])
        if not records:
            stripped = _strip_parens_title(cleaned)
            if stripped and stripped != cleaned:
                records = by_title.get(stripped, [])
        own = next((r for r in records if r["entry_id"] == source_eid), None)
        record = own or (records[0] if len(records) == 1 else None)
        if not record:
            category, _ = IC.classify_institution([], [], cleaned)
            return category, None
        category, _ = IC.classify_institution([], [record.get("catalog", "")], cleaned)
        return category, record["entry_id"]

    def get_or_create_entity(
        title: str,
        *,
        source_eid: int | None = None,
    ) -> int:
        ct = _clean_name(title)
        if ct not in ent_type_by_title:
            raise ValueError(f"Entity passed to materialization without admission: {ct!r}")
        if ct in ent_id_by_title:
            return ent_id_by_title[ct]
        safe_type = ent_type_by_title[ct]
        pending = local.get(ct)
        note = None
        display_title = ct
        if pending:
            entry = pending.entry
            source_eid = entry["entry_id"]
            display_title = pending.title
            note = f"《宋代官制辞典》「{entry['title']}」条"
            if entry.get("page"):
                note += f"（第{entry['page']}页）"
            cat_from_dict, dict_eid = None, None
        else:
            cat_from_dict, dict_eid = dict_catalog_category(ct, source_eid=source_eid)
        final_cat = (admission.categories.get(ct) or cat_from_dict) if safe_type == "机构" else None
        cur = conn.execute(
            "INSERT INTO Entities (title, type, inst_category, source_entry_id, identity_status, identity_note) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (display_title, safe_type, final_cat, source_eid if source_eid is not None else dict_eid,
             "local" if pending else "global", note),
        )
        eid = cur.lastrowid
        ent_id_by_title[ct] = eid
        if pending:
            data = {"review_scope": "entity_admission", "reason": "local_identity_pending",
                    "record_kind": "Entities", "dict_entry_id": source_eid, "entry_title": entry["title"],
                    "page": entry.get("page"), "original_name": display_title,
                    "identity_decisions": pending.decisions}
            conn.execute("INSERT INTO DataConflicts(entity_id, conflict_type, summary, sources_json, resolution_status)"
                         " VALUES (?, 'fact_conflict', ?, ?, 'open')",
                         (eid, f"跨词条身份待核：{display_title}｜{note}", json.dumps(data, ensure_ascii=False)))
        return eid

    def get_or_create_duty(operation: dict, entry_id: int) -> int:
        title, category, scope = atomic_deriver.duty_identity_parts(operation)
        if not title:
            raise ValueError("职事名称缺失")
        category = _safe_choice(category, VALID_DUTY_CATS)
        # Duty names do not establish identity across independent dictionary accounts.
        identity_scope = json.dumps([entry_id, scope], ensure_ascii=False)
        key = (title, category, identity_scope)
        if key not in duty_ids:
            description = (operation.get("description") or "").strip() or None
            cursor = conn.execute(
                "INSERT INTO Duties (canonical_name, category, description, identity_scope) VALUES (?, ?, ?, ?)",
                (title, category, description, identity_scope),
            )
            duty_ids[key] = cursor.lastrowid
        return duty_ids[key]

    ungrounded_quarantined = admission.stats.get("ungrounded_quote", 0)
    bundle_entries = [b["entry"] for b in bundles]
    bundle_by_eid = {e["entry_id"]: e for e in bundle_entries}

    def quarantine_ungrounded(
        record_kind: str,
        entry: dict,
        raw_quote: str,
        payload: dict[str, Any],
        *,
        entity_title: str | None = None,
    ) -> None:
        nonlocal ungrounded_quarantined
        ungrounded_quarantined += 1
        ent_id = ent_id_by_title.get(_clean_name(entity_title)) if entity_title else None
        summary = f"待核（引文未逐字命中原文）：{record_kind}｜辞典第{entry['page']}页「{entry['title']}」条"
        src_obj = {
            "reason": "ungrounded_quote",
            "record_kind": record_kind,
            "dict_entry_id": entry["entry_id"],
            "entry_title": entry["title"],
            "page": entry["page"],
            "raw_quote": raw_quote or "",
            "record": payload,
        }
        conn.execute(
            "INSERT INTO DataConflicts (entity_id, conflict_type, summary, sources_json, resolution_status) VALUES (?, 'fact_conflict', ?, ?, 'open')",
            (ent_id, summary, json.dumps(src_obj, ensure_ascii=False)),
        )

    def add_citation(
        target_table: str, target_id: int, entry: dict, quote: str, supporting_quotes: list[str] | tuple[str, ...] = (),
    ) -> None:
        source = entry["full_text"]
        q = quote if _stage1_exact_span(quote, source) else atomic_deriver.strict_ground_quote(quote or "", source)
        if not q or q not in source:
            raise ValueError(f"Refusing to write ungrounded citation for {target_table}#{target_id} (entry={entry['entry_id']})")
        if any(not _stage1_exact_span(quote, source) for quote in supporting_quotes):
            raise ValueError(f"Refusing to write ungrounded supporting citation for {target_table}#{target_id} (entry={entry['entry_id']})")
        cite = f"《宋代官制辞典》第{entry['page']}页「{entry['title']}」条"
        for matched in dict.fromkeys((q, *supporting_quotes)):
            exists = conn.execute(
                "SELECT 1 FROM Citations WHERE target_table=? AND target_id=? AND dict_entry_id=? AND quotation=? LIMIT 1",
                (target_table, target_id, entry["entry_id"], matched),
            ).fetchone()
            if not exists:
                conn.execute(
                    "INSERT INTO Citations (target_table, target_id, dict_entry_id, citation, quotation) VALUES (?, ?, ?, ?, ?)",
                    (target_table, target_id, entry["entry_id"], cite, matched),
                )

    def add_alias(
        entity_id: int, alias: str, kind: str, period: str | None, entry: dict, quote: str,
        supporting_quotes: list[str] | tuple[str, ...] = (),
    ) -> None:
        cursor = conn.execute(
            "INSERT OR IGNORE INTO EntityAliases (entity_id, alias, kind, period) VALUES (?, ?, ?, ?)",
            (entity_id, alias, kind, period),
        )
        if cursor.rowcount:
            alias_id = cursor.lastrowid
        else:
            alias_id, saved_kind, saved_period = conn.execute(
                "SELECT id, kind, period FROM EntityAliases WHERE entity_id=? AND alias=?", (entity_id, alias),
            ).fetchone()
            if (saved_kind, saved_period) != (kind, period):
                source = {"review_scope": "entity_admission", "reason": "alias_scope_conflict", "alias_id": alias_id,
                          "alias": alias, "kind": kind, "period": period, "dict_entry_id": entry["entry_id"],
                          "quote": quote, "supporting_quotes": list(supporting_quotes)}
                conn.execute("INSERT INTO DataConflicts(entity_id,conflict_type,summary,sources_json,resolution_status)"
                             " VALUES (?,'fact_conflict','别名的类别或时期记载不同',?,'open')",
                             (entity_id, json.dumps(source, ensure_ascii=False)))
                return
        add_citation("EntityAliases", alias_id, entry, quote, supporting_quotes)

    def create_tp(
        entity_title: str,
        raw_time: str,
        summary: str,
        *,
        event_id: int | None,
        lifecycle_effect: str = "attest",
        duty_state: str | None = None,
        office_role: str | None = None,
        personnel_track: str | None = None,
        grade: str | None = None,
        appointment_note: str | None = None,
        entry: dict,
        quote: str,
        supporting_quotes: list[str] | tuple[str, ...] = (),
    ) -> int:
        eid = get_or_create_entity(entity_title)
        le = lifecycle_effect if lifecycle_effect in ("activate", "attest", "preserve", "deactivate", "ignore") else "attest"
        cur = conn.execute(
            """
            INSERT INTO Timepoints (
                entity_id, event_id, raw_time, summary, lifecycle_effect,
                duty_state, office_role, personnel_track, grade, appointment_note
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                eid, event_id, atomic_deriver.clean_raw_time_text(raw_time), (summary or "").strip() or "辞典记载",
                le,
                _safe_choice(duty_state, VALID_DUTY_STATES),
                _safe_choice(office_role, VALID_OFFICE_ROLES),
                _safe_choice(personnel_track, VALID_TRACKS),
                (grade or "").strip() or None,
                (appointment_note or "").strip() or None,
            ),
        )
        tp_id = cur.lastrowid
        add_citation("Timepoints", tp_id, entry, quote, supporting_quotes)
        return tp_id

    # Pass 0: Register all explicit Entities & store unambiguous entry-local / global office attributes
    local_office_vals: dict[tuple[int, str], dict[str, set[str]]] = defaultdict(lambda: defaultdict(set))
    global_office_vals: dict[str, dict[str, set[str]]] = defaultdict(lambda: defaultdict(set))
    for b in bundles:
        entry = b["entry"]
        for e in (b["compiled"] or {}).get("entities") or []:
            if not isinstance(e, dict) or not e.get("title"):
                continue
            ct = _clean_name(e["title"])
            if not ct:
                continue
            headword = _clean_name(entry["title"])
            is_headword = ct == headword or ct.startswith((headword + "(", headword + "（"))
            eid = get_or_create_entity(
                ct,
                source_eid=entry["entry_id"] if is_headword else None,
            )
            if ent_type_by_title.get(ct) == "官职":
                for k, allowed in (("office_role", VALID_OFFICE_ROLES), ("personnel_track", VALID_TRACKS), ("grade", None)):
                    raw_v = str(e.get(k) or "").strip()
                    if not raw_v:
                        continue
                    if allowed is not None and raw_v not in allowed:
                        continue
                    local_office_vals[(entry["entry_id"], ct)][k].add(raw_v)
                    global_office_vals[ct][k].add(raw_v)
            grounded_definition = atomic_deriver.strict_ground_quote(e.get("quote") or "", entry["full_text"])
            if grounded_definition:
                add_citation("Entities", eid, entry, grounded_definition, e.get("supporting_quotes") or ())

    def default_office_attrs(entry_id: int, title: str) -> dict[str, str]:
        ct = _clean_name(title)
        if ent_type_by_title.get(ct) != "官职":
            return {}
        out: dict[str, str] = {}
        loc = local_office_vals.get((entry_id, ct), {})
        glob = global_office_vals.get(ct, {})
        for k in ("office_role", "personnel_track", "grade"):
            lvals = loc.get(k, set())
            gvals = glob.get(k, set())
            if len(lvals) == 1:
                out[k] = next(iter(lvals))
            elif not lvals and len(gvals) == 1:
                out[k] = next(iter(gvals))
        return out

    for decision in admission.decisions:
        status = decision.get("status", "open")
        title = decision.get("resolved_name") or decision.get("problem_participant")
        entity_id = ent_id_by_title.get(_clean_name(title)) if isinstance(title, str) else None
        label = "身份已核" if status == "resolved" else "待核"
        summary = (
            f"{label}（{decision['reason']}）{decision['record_kind']}｜"
            f"辞典第{decision['page']}页「{decision['entry_title']}」条"
        )
        conn.execute(
            "INSERT INTO DataConflicts (entity_id, conflict_type, summary, sources_json, resolution_status) "
            "VALUES (?, 'fact_conflict', ?, ?, ?)",
            (entity_id, summary, json.dumps(local_identity.display(decision, local), ensure_ascii=False), status),
        )

    evidence_issues = 0
    # Pass 1: Aliases, Static Attestations (event_id = NULL), and First-Class Events!
    # Strict grounding admission gate: ungrounded or empty quotes NEVER enter formal tables or Citations;
    # they are quarantined in DataConflicts(resolution_status='open') for human review.
    for b in bundles:
        entry = b["entry"]
        c = b["compiled"] or {}
        evidence_issues += len((b.get("evidence_audit") or {}).get("issues") or ())

        # Aliases
        for a in c.get("aliases") or []:
            if not isinstance(a, dict) or not a.get("entity") or not a.get("alias"):
                continue
            al = _clean_name(a["alias"])
            if not al or al == _clean_name(a["entity"]):
                continue
            grounded_q = atomic_deriver.strict_ground_quote(a.get("quote", ""), entry["full_text"])
            if not grounded_q:
                quarantine_ungrounded("EntityAliases", entry, a.get("quote", ""), a, entity_title=a.get("entity"))
                continue
            eid = get_or_create_entity(a["entity"])
            period = a.get("period")
            add_alias(eid, al, a["kind"], period.strip() or None if isinstance(period, str) else None,
                      entry, grounded_q, a.get("supporting_quotes") or ())

        # Static Attestations (non-change, event_id = NULL)
        sa = c.get("static_attestations") or {}
        for x in sa.get("entities_attest") or []:
            if not isinstance(x, dict) or not x.get("entity"):
                continue
            grounded_q = atomic_deriver.strict_ground_quote(x.get("quote", ""), entry["full_text"])
            if not grounded_q:
                quarantine_ungrounded("Timepoints(attest)", entry, x.get("quote", ""), x, entity_title=x.get("entity"))
                continue
            ct = _clean_name(x["entity"])
            oa = default_office_attrs(entry["entry_id"], ct)
            create_tp(
                ct, x.get("raw_time") or "原文未载", x.get("summary", "见存记载"),
                event_id=None, lifecycle_effect="attest",
                duty_state=x.get("duty_state"),
                office_role=x.get("office_role") or oa.get("office_role"),
                personnel_track=x.get("personnel_track") or oa.get("personnel_track"),
                grade=x.get("grade") or oa.get("grade"),
                appointment_note=x.get("appointment_note"),
                entry=entry, quote=grounded_q, supporting_quotes=x.get("supporting_quotes") or (),
            )

        for x in sa.get("relations_attest") or []:
            if not isinstance(x, dict) or not x.get("subject") or not x.get("object"):
                continue
            rt = _safe_choice(x.get("relation_type"), VALID_REL_TYPES)
            if not rt:
                continue
            grounded_q = atomic_deriver.strict_ground_quote(x.get("quote", ""), entry["full_text"])
            if not grounded_q:
                quarantine_ungrounded("Relationships(attest)", entry, x.get("quote", ""), x, entity_title=x.get("subject"))
                continue
            s_oa = default_office_attrs(entry["entry_id"], x["subject"])
            o_oa = default_office_attrs(entry["entry_id"], x["object"])
            s_tp = create_tp(
                x["subject"], x.get("raw_time") or "原文未载", f"{rt}见存：{x['subject']}→{x['object']}",
                event_id=None, lifecycle_effect="attest",
                office_role=s_oa.get("office_role"), personnel_track=s_oa.get("personnel_track"), grade=s_oa.get("grade"),
                entry=entry, quote=grounded_q,
                supporting_quotes=x.get("supporting_quotes") or (),
            )
            o_tp = create_tp(
                x["object"], x.get("raw_time") or "原文未载", f"{rt}见存：{x['subject']}→{x['object']}",
                event_id=None, lifecycle_effect="attest",
                office_role=o_oa.get("office_role"), personnel_track=o_oa.get("personnel_track"), grade=o_oa.get("grade"),
                entry=entry, quote=grounded_q,
                supporting_quotes=x.get("supporting_quotes") or (),
            )
            qmin, qmax, qscope = schema_v3.parse_quota(x.get("quota_text"), x.get("quota_scope")) if rt == "编制隶属" else (None, None, None)
            cur = conn.execute(
                """
                INSERT INTO Relationships (
                    event_id, subject_tp_id, object_tp_id, relation_type, edge_action,
                    control_mode, staff_role, quota_min, quota_max, quota_text, quota_scope
                ) VALUES (NULL, ?, ?, ?, 'attest', ?, ?, ?, ?, ?, ?)
                """,
                (
                    s_tp, o_tp, rt,
                    _safe_choice(x.get("control_mode"), VALID_CONTROL_MODES, "actual") if rt == "上下级机构" else None,
                    _safe_choice(x.get("staff_role"), VALID_STAFF_ROLES) if rt == "编制隶属" else None,
                    qmin, qmax, (x.get("quota_text") or "").strip() or None if rt == "编制隶属" else None, qscope,
                ),
            )
            add_citation("Relationships", cur.lastrowid, entry, grounded_q, x.get("supporting_quotes") or ())

        documented_shared = defaultdict(set)
        for duty in sa.get("duties_attest") or []:
            if not isinstance(duty, dict) or duty.get("is_shared") is not True:
                continue
            time = atomic_deriver.clean_raw_time_text(duty.get("raw_time"))
            holder = _clean_name(duty.get("holder") or "")
            if (holder and time != "原文未载"
                    and atomic_deriver.strict_ground_quote(duty.get("quote", ""), entry["full_text"])):
                documented_shared[atomic_deriver.duty_identity_parts(duty), time].add(holder)
        for x in sa.get("duties_attest") or []:
            if not isinstance(x, dict) or not x.get("holder"):
                continue
            grounded_q = atomic_deriver.strict_ground_quote(x.get("quote", ""), entry["full_text"])
            if not grounded_q:
                quarantine_ungrounded("DutyAssignments(attest)", entry, x.get("quote", ""), x, entity_title=x.get("holder"))
                continue
            holder_eid = get_or_create_entity(x["holder"])
            did = get_or_create_duty(x, entry["entry_id"])
            duty_time = atomic_deriver.clean_raw_time_text(x.get("raw_time"))
            is_shared = x.get("is_shared") is True and len(documented_shared[atomic_deriver.duty_identity_parts(x), duty_time]) > 1
            h_oa = default_office_attrs(entry["entry_id"], x["holder"])
            tp_id = create_tp(
                x["holder"], x.get("raw_time") or "原文未载", f"职掌见存：{x.get('duty_name','')}",
                event_id=None, lifecycle_effect="attest",
                office_role=h_oa.get("office_role"), personnel_track=h_oa.get("personnel_track"), grade=h_oa.get("grade"),
                entry=entry, quote=grounded_q,
                supporting_quotes=x.get("supporting_quotes") or (),
            )
            cur = conn.execute(
                "INSERT INTO DutyAssignments (event_id, duty_id, timepoint_id, entity_id, action, is_shared, scope_note) VALUES (NULL, ?, ?, ?, 'attest', ?, ?)",
                (did, tp_id, holder_eid, int(is_shared), (x.get("scope_note") or x.get("description") or "").strip() or None),
            )
            add_citation("DutyAssignments", cur.lastrowid, entry, grounded_q, x.get("supporting_quotes") or ())

        # First-Class Events!
        for ev in c.get("events") or []:
            if not isinstance(ev, dict):
                continue
            raw_ops = [o for o in (ev.get("atomic_ops") or []) if isinstance(o, dict) and o.get("op")]
            if not raw_ops:
                continue
            rt_ev = atomic_deriver.clean_raw_time_text(ev.get("raw_time"))
            ev_sum = (ev.get("summary") or "").strip() or "制度变动"
            raw_ev_quote = (ev.get("quote") or "").strip()
            ev_quote = atomic_deriver.strict_ground_quote(raw_ev_quote, entry["full_text"])
            if not ev_quote:
                quarantine_ungrounded("Events", entry, raw_ev_quote, ev, entity_title=entry["title"])
                continue

            sanitized_ops: list[dict[str, Any]] = []
            for operation in raw_ops:
                quote = operation.get("quote")
                if quote:
                    grounded_quote = atomic_deriver.strict_ground_quote(quote, entry["full_text"])
                    if grounded_quote is None:
                        quarantine_ungrounded("AtomicOperations", entry, quote, operation, entity_title=entry["title"])
                        continue
                    operation = {**operation, "quote": grounded_quote}
                sanitized_ops.append(operation)

            unresolved_ops: list[tuple[dict[str, Any], str]] = []
            derived_ops = atomic_deriver.derive_event_atomic_subtypes(
                sanitized_ops, ent_type_by_title, unresolved=unresolved_ops,
            )
            for unresolved_op, reason in unresolved_ops:
                conn.execute(
                    "INSERT INTO DataConflicts (conflict_type, summary, sources_json, resolution_status) VALUES ('fact_conflict', ?, ?, 'open')",
                    (reason, json.dumps({
                        "reason": "unclassified_operation", "dict_entry_id": entry["entry_id"],
                        "raw_time": rt_ev, "quotation": unresolved_op.get("quote") or ev_quote,
                        "original_op": local_identity.display(unresolved_op, local),
                    }, ensure_ascii=False)),
                )
            if not derived_ops:
                continue

            cur_ev = conn.execute(
                "INSERT INTO Events (raw_time, summary, participants_json) VALUES (?, ?, '[]')",
                (rt_ev, ev_sum),
            )
            event_id = cur_ev.lastrowid
            add_citation("Events", event_id, entry, ev_quote, ev.get("supporting_quotes") or ())

            # Reuse Timepoint per (event_id, entity_id), keeping activate & deactivate separate for same-event '事毕即罢'
            ev_tps: dict[int, list[tuple[int, str]]] = defaultdict(list)
            participants: list[dict[str, Any]] = []

            def ensure_ev_tp(
                ent_name: str, le: str, role_label: str, op_quote: str, supporting_quotes: list[str] | tuple[str, ...],
            ) -> tuple[int, int]:
                ct = _clean_name(ent_name)
                eid = get_or_create_entity(ct)
                participants.append({"entity_id": eid, "title": local_identity.display(ct, local), "role": role_label})
                signed = bool(b.get("contract_version"))
                quote = op_quote if signed else ev_quote
                existing = ev_tps[eid]
                match_idx: int | None = None
                for idx, (cand_tp, cur_le) in enumerate(existing):
                    if cur_le == le:
                        match_idx = idx
                        break
                    if le in ("attest", "preserve") and match_idx is None:
                        match_idx = idx
                    elif le in ("activate", "deactivate") and cur_le in ("attest", "preserve") and match_idx is None:
                        match_idx = idx
                if match_idx is not None:
                    tp_id, cur_le = existing[match_idx]
                    if le in ("activate", "deactivate") and cur_le in ("attest", "preserve"):
                        conn.execute("UPDATE Timepoints SET lifecycle_effect = ? WHERE id = ?", (le, tp_id))
                        existing[match_idx] = (tp_id, le)
                    add_citation("Timepoints", tp_id, entry, quote, supporting_quotes)
                    return eid, tp_id
                oa = default_office_attrs(entry["entry_id"], ct)
                tp_id = create_tp(
                    ct, rt_ev, ev_sum, event_id=event_id, lifecycle_effect=le,
                    office_role=oa.get("office_role"), personnel_track=oa.get("personnel_track"), grade=oa.get("grade"),
                    entry=entry, quote=quote, supporting_quotes=supporting_quotes,
                )
                if signed and quote != ev_quote:
                    add_citation("Timepoints", tp_id, entry, ev_quote)
                existing.append((tp_id, le))
                return eid, tp_id

            for dop in derived_ops:
                op = dop["op"]
                axis = dop["axis"]
                ek = dop["edge_kind"]
                code = dop["subtype_code"]
                label = dop["subtype_label"]
                op_quote = dop.get("quote") or ev_quote
                op_support = dop.get("supporting_quotes") or ()
                if error := atomic_spec_error(axis, op, code):
                    raise ValueError(error)
                src_ids: list[int] = []
                tgt_ids: list[int] = []
                link_tp_id: int | None = None
                link_rel_id: int | None = None

                if op == "Add":
                    eid, link_tp_id = ensure_ev_tp(dop["target"], "activate", "added", op_quote, op_support)
                    tgt_ids = [eid]
                elif op == "Remove":
                    eid, link_tp_id = ensure_ev_tp(dop["target"], "deactivate", "removed", op_quote, op_support)
                    src_ids = [eid]
                elif op == "Transform":
                    source_names, target_names = dop["sources"], dop["targets"]
                    source_nodes = {
                        name: ensure_ev_tp(name, "preserve" if name in target_names else "deactivate",
                                           "transform_source", op_quote, op_support)
                        for name in source_names
                    }
                    target_nodes = {
                        name: ensure_ev_tp(name, "preserve" if name in source_nodes else "activate",
                                           "transform_target", op_quote, op_support)
                        for name in target_names
                    }
                    src_ids = [eid for eid, _ in source_nodes.values()]
                    tgt_ids = [eid for eid, _ in target_nodes.values()]
                    link_tp_id = next(iter(source_nodes.values()))[1]
                    for source_name, target_name in dop["evolution_pairs"]:
                        _, source_tp = source_nodes[source_name]
                        _, target_tp = target_nodes[target_name]
                        rid = conn.execute(
                            "INSERT INTO Relationships (event_id, subject_tp_id, object_tp_id, relation_type, edge_action) VALUES (?, ?, ?, '前后演变', 'evolve')",
                            (event_id, source_tp, target_tp),
                        ).lastrowid
                        link_rel_id = link_rel_id or rid
                        add_citation("Relationships", rid, entry, op_quote, op_support)
                elif op == "UpdateAttr" and dop.get("attr_key") == "name":
                    s_eid, s_tp = ensure_ev_tp(dop["source"], "preserve", "renamed_from", op_quote, op_support)
                    t_eid, t_tp = ensure_ev_tp(dop["target"], "preserve", "renamed_to", op_quote, op_support)
                    link_rel_id = conn.execute(
                        "INSERT INTO Relationships (event_id, subject_tp_id, object_tp_id, relation_type, edge_action) VALUES (?, ?, ?, '前后演变', 'evolve')",
                        (event_id, s_tp, t_tp),
                    ).lastrowid
                    add_citation("Relationships", link_rel_id, entry, op_quote, op_support)
                    src_ids, tgt_ids, link_tp_id = [s_eid], [t_eid], s_tp
                elif op in ("Attach", "Detach") and dop.get("parent") and dop.get("child"):
                    p_eid, p_tp = ensure_ev_tp(dop["parent"], "preserve", "parent", op_quote, op_support)
                    c_eid, c_tp = ensure_ev_tp(dop["child"], "preserve", "child", op_quote, op_support)
                    if p_eid != c_eid:
                        is_off_h = ent_type_by_title.get(_clean_name(dop["parent"])) == "官职" and ent_type_by_title.get(_clean_name(dop["child"])) == "官职"
                        rel_t = "官职上下级" if is_off_h else ("兼管" if dop.get("is_concurrent") else "上下级机构")
                        ctrl = _safe_choice(dop.get("control_mode"), VALID_CONTROL_MODES, "dual" if dop.get("is_multi_parent") else "actual") if rel_t == "上下级机构" else None
                        cur_r = conn.execute(
                            "INSERT INTO Relationships (event_id, subject_tp_id, object_tp_id, relation_type, edge_action, control_mode) VALUES (?, ?, ?, ?, ?, ?)",
                            (event_id, p_tp, c_tp, rel_t, "attach" if op == "Attach" else "detach", ctrl),
                        )
                        link_rel_id = cur_r.lastrowid
                        add_citation("Relationships", link_rel_id, entry, op_quote, op_support)
                    src_ids, tgt_ids, link_tp_id = [p_eid], [c_eid], c_tp
                elif op in ("Assign", "Revoke") and ek == "E_D" and dop.get("holder") and dop.get("duty"):
                    h_eid, h_tp = ensure_ev_tp(dop["holder"], "preserve", "duty_sender" if op == "Revoke" else "duty_receiver",
                                               op_quote, op_support)
                    did = get_or_create_duty(dop, entry["entry_id"])
                    cur_da = conn.execute(
                        "INSERT INTO DutyAssignments (event_id, duty_id, timepoint_id, entity_id, action, is_shared, scope_note) VALUES (?, ?, ?, ?, ?, ?, ?)",
                        (event_id, did, h_tp, h_eid, "assign" if op == "Assign" else "revoke", 1 if dop.get("is_shared") else 0, (dop.get("scope_note") or dop.get("description") or "").strip() or None),
                    )
                    add_citation("DutyAssignments", cur_da.lastrowid, entry, op_quote, op_support)
                    src_ids, tgt_ids, link_tp_id = [h_eid], [did], h_tp
                    dop["duty_id"] = did
                elif op in ("Assign", "Revoke") and ek == "E_S" and dop.get("inst") and dop.get("office"):
                    rel_t = _safe_choice(dop.get("relation_type"), {"编制隶属", "兼管", "官职兼任"}, "编制隶属")
                    if dop.get("is_concurrent") and rel_t == "编制隶属":
                        rel_t = "兼管"
                    if rel_t == "兼管":
                        # 官职 -> 机构
                        s_eid, s_tp = ensure_ev_tp(dop["office"], "preserve", "concurrent_head", op_quote, op_support)
                        o_eid, o_tp = ensure_ev_tp(dop["inst"], "preserve", "managed_inst", op_quote, op_support)
                    elif rel_t == "官职兼任":
                        s_eid, s_tp = ensure_ev_tp(dop["inst"], "preserve", "primary_office", op_quote, op_support)
                        o_eid, o_tp = ensure_ev_tp(dop["office"], "preserve", "concurrent_office", op_quote, op_support)
                    else:
                        s_eid, s_tp = ensure_ev_tp(dop["inst"], "preserve", "staffing_inst", op_quote, op_support)
                        o_eid, o_tp = ensure_ev_tp(dop["office"], "preserve", "staffed_office", op_quote, op_support)
                    qmin, qmax, qscope = schema_v3.parse_quota(dop.get("quota_text"), dop.get("quota_scope")) if rel_t == "编制隶属" else (None, None, None)
                    cur_r = conn.execute(
                        """
                        INSERT INTO Relationships (
                            event_id, subject_tp_id, object_tp_id, relation_type, edge_action,
                            staff_role, quota_min, quota_max, quota_text, quota_scope
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            event_id, s_tp, o_tp, rel_t, "assign" if op == "Assign" else "revoke",
                            _safe_choice(dop.get("staff_role"), VALID_STAFF_ROLES) if rel_t == "编制隶属" else None,
                            qmin, qmax, (dop.get("quota_text") or "").strip() or None if rel_t == "编制隶属" else None, qscope,
                        ),
                    )
                    link_rel_id = cur_r.lastrowid
                    add_citation("Relationships", link_rel_id, entry, op_quote, op_support)
                    dop["relation_type"] = rel_t
                    src_ids, tgt_ids, link_tp_id = [s_eid], [o_eid], s_tp
                elif op == "UpdateAttr" and dop.get("attr_key") == "quota":
                    i_eid, i_tp = ensure_ev_tp(dop["inst"], "preserve", "reweight_inst", op_quote, op_support)
                    o_eid, o_tp = ensure_ev_tp(dop["office"], "preserve", "reweight_office", op_quote, op_support)
                    src_ids, tgt_ids, link_tp_id = [i_eid], [o_eid], o_tp
                elif op == "UpdateAttr" and dop.get("attr_key") == "grade/type":
                    t_eid, t_tp = ensure_ev_tp(dop["target"], "preserve", "retyped_office", op_quote, op_support)
                    if dop.get("grade_after"):
                        conn.execute("UPDATE Timepoints SET grade = ? WHERE id = ?", (dop["grade_after"], t_tp))
                    if _safe_choice(dop.get("role_after"), VALID_OFFICE_ROLES):
                        conn.execute("UPDATE Timepoints SET office_role = ? WHERE id = ?", (dop["role_after"], t_tp))
                    src_ids, tgt_ids, link_tp_id = [t_eid], [t_eid], t_tp
                else:
                    continue

                cur_ao = conn.execute(
                    """
                    INSERT INTO AtomicOperations (
                        event_id, timepoint_id, relation_id, axis, op, edge_kind,
                        subtype_code, subtype_label, source_ids_json, target_ids_json, payload_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        event_id, link_tp_id, link_rel_id, axis, op, ek, code, label,
                        json.dumps(src_ids, ensure_ascii=False),
                        json.dumps(tgt_ids, ensure_ascii=False),
                        json.dumps(local_identity.display(dop, local), ensure_ascii=False),
                    ),
                )
                add_citation("AtomicOperations", cur_ao.lastrowid, entry, op_quote, op_support)

            # Save deduplicated participants_json on Events
            seen_p = set()
            uniq_p = []
            for p in participants:
                k = (p["entity_id"], p["role"])
                if k not in seen_p:
                    seen_p.add(k)
                    uniq_p.append(p)
            conn.execute("UPDATE Events SET participants_json = ? WHERE id = ?", (json.dumps(uniq_p, ensure_ascii=False), event_id))

    # Extra aliases from Stage 2 ER: ONLY admit if alias literally appears in a dictionary entry (strict verbatim quote!)
    for canon_t, al, reason, src_eid in extra_aliases:
        if canon_t not in ent_id_by_title or al == canon_t or src_eid not in bundle_by_eid:
            continue
        matched_entry: dict | None = None
        matched_quote: str | None = None
        # Only the resolved occurrence can support an alias; no dictionary-wide substring fallback.
        cand_e = bundle_by_eid[src_eid]
        q = atomic_deriver.find_verbatim_clause_for_term(al, cand_e["full_text"])
        if q:
            matched_entry, matched_quote = cand_e, q
        if not matched_entry or not matched_quote:
            continue
        add_alias(ent_id_by_title[canon_t], al, "简称", None, matched_entry, matched_quote)

    # DataConflicts from Stage 2 ER
    for dc in conflicts:
        ents_list = dc.get("entities") or []
        first_eid = next((ent_id_by_title[_clean_name(en)] for en in ents_list if _clean_name(en) in ent_id_by_title), None)
        ctype = _safe_choice(dc.get("conflict_type"), {"date_conflict", "lifecycle_conflict", "fact_conflict"}, "date_conflict")
        conn.execute(
            "INSERT INTO DataConflicts (entity_id, conflict_type, summary, sources_json, resolution_status) VALUES (?, ?, ?, ?, 'coexist')",
            (first_eid, ctype, str(dc.get("summary") or ""), json.dumps({"entities": ents_list, "entry_ids": dc.get("entry_ids") or []}, ensure_ascii=False)),
        )

    conn.commit()
    schema_v3.populate_normalized_times(conn)
    g_stats = atomic_deriver.enforce_v3_guardrails(conn, blocked_pairs=blocked_pairs)
    g_stats["deactivations_reconciled"] = atomic_deriver.reconcile_event_deactivations(conn)
    g_stats["ungrounded_quarantined"] = ungrounded_quarantined
    g_stats["extraction_evidence_issues"] = evidence_issues
    g_stats["entity_admission"] = admission.stats
    g_stats["local_entities"] = sum(key in local for key in ent_id_by_title)
    g_stats["dropped_self_collective"] = g_stats.get("dropped_self_collective", 0) + admission.stats.get(
        "dropped_self_collective", 0
    )
    citation_spans.locate(conn, {b["entry"]["entry_id"]: b["entry"] for b in bundles})
    return conn, g_stats


# =============================================================================
# Stage 3: Capacity-Bounded Sparse High-Risk Judge (KARMA + GraphJudge)
# =============================================================================
def run_stage3_judge(conn, by_id, runner, *, blocked_pairs, max_items_per_batch=15,
                     max_chars_per_batch=20000, max_workers=4):
    """Review each flagged fact once. Leave unresolved claims on the graph for experts."""
    stats = _review_graph_items(
        conn, by_id, runner, blocked_pairs=blocked_pairs, max_items_per_batch=max_items_per_batch,
        max_chars_per_batch=max_chars_per_batch, max_workers=max_workers)
    stats["rename_hierarchy_added"] = graph_conflicts.record_graph_conflicts(conn)
    stats["conflicts_by_status"] = dict(conn.execute(
        "SELECT resolution_status, COUNT(*) FROM DataConflicts GROUP BY resolution_status"))
    citation_spans.locate(conn, by_id)
    conn.commit()
    return stats


def _review_graph_items(
    conn: sqlite3.Connection,
    by_id: dict[int, dict],
    runner: LLMRunner,
    *,
    blocked_pairs: list[tuple[str, str]],
    max_items_per_batch: int = 15,
    max_chars_per_batch: int = 20000,
    max_workers: int = 4,
) -> dict[str, Any]:
    if min(max_items_per_batch, max_chars_per_batch, max_workers) < 1:
        raise ValueError("Stage3 批次参数必须为正数")
    entities = conn.execute("SELECT id, title, type FROM Entities").fetchall()
    ent_title_by_id = {eid: title for eid, title, _ in entities}
    ent_type_by_id = {eid: etype for eid, _, etype in entities}
    deact_by_event: dict[int, set[int]] = defaultdict(set)
    for event_id, entity_id in conn.execute(
        "SELECT event_id, entity_id FROM Timepoints WHERE lifecycle_effect='deactivate' AND event_id IS NOT NULL"
    ):
        deact_by_event[event_id].add(entity_id)

    def record_citations(table: str, target_id: int, source_entries: dict) -> tuple[list[dict], list[dict]]:
        evidence, unverified = [], []
        for deid, quote in conn.execute(
            "SELECT dict_entry_id, quotation FROM Citations WHERE target_table=? AND target_id=? ORDER BY id",
            (table, target_id),
        ):
            entry = by_id.get(deid)
            if entry and quote and quote in entry["full_text"]:
                key = f"{deid}:{entry['title']}"
                source_entries[key] = entry["full_text"]
                evidence.append({"source_entry_key": key, "quotation": quote})
            else:
                unverified.append({"target_table": table, "target_id": target_id, "dict_entry_id": deid, "quotation": quote})
        return evidence, unverified

    def relation_item(relation_id: int, source_entries: dict) -> tuple[dict, list[dict]]:
        cursor = conn.execute("""
            SELECT r.*, s.entity_id AS source_entity_id, t.entity_id AS target_entity_id,
                   s.raw_time AS source_raw_time, t.raw_time AS target_raw_time
            FROM Relationships r JOIN Timepoints s ON s.id=r.subject_tp_id
            JOIN Timepoints t ON t.id=r.object_tp_id WHERE r.id=?
        """, (relation_id,))
        relation = dict(zip((col[0] for col in cursor.description), cursor.fetchone()))
        relation["source"] = ent_title_by_id[relation["source_entity_id"]]
        relation["target"] = ent_title_by_id[relation["target_entity_id"]]
        relation["evidence"], unverified = record_citations("Relationships", relation_id, source_entries)
        if not relation["evidence"]:
            unverified.append({"target_table": "Relationships", "target_id": relation_id, "problem": "missing_quotation"})
        return relation, unverified

    suspicious = []
    for ao_id, ev_id, op, code, label, src_j, tgt_j, pay_j, ev_time, ev_sum in conn.execute("""
        SELECT ao.id, ao.event_id, ao.op, ao.subtype_code, ao.subtype_label,
               ao.source_ids_json, ao.target_ids_json, ao.payload_json, e.raw_time, e.summary
        FROM AtomicOperations ao JOIN Events e ON e.id = ao.event_id
        WHERE ao.op IN ('Transform', 'Remove') OR ao.subtype_code IN (10, 11, 12, 13, 20, 21)
        ORDER BY ao.id
    """):
        source_entries = {}
        evidence, unverified = record_citations("AtomicOperations", ao_id, source_entries)
        operation = atomic_deriver.atomic_operation_record(conn, ao_id)
        linked_relations = []
        for relation_id in sorted(atomic_deriver.operation_relations(conn, operation)):
            linked, missing = relation_item(relation_id, source_entries)
            linked_relations.append(linked)
            unverified.extend(missing)
        src_ids = json.loads(src_j)
        tgt_ids = json.loads(tgt_j)
        ended = atomic_deriver.terminated_sources(op, src_ids, tgt_ids, json.loads(pay_j))
        op_deacts = [ent_title_by_id[x] for x in src_ids if x in ended and x in deact_by_event[ev_id]]
        sibling_ops = [
            f"{sop}({scode}:{slabel})"
            for sop, scode, slabel in conn.execute(
                "SELECT op, subtype_code, subtype_label FROM AtomicOperations WHERE event_id=? AND id!=?",
                (ev_id, ao_id),
            ).fetchall()
        ]
        suspicious.append({
            "item_id": f"AO:{ao_id}",
            "ao_id": ao_id,
            "operation": operation,
            "event_id": ev_id,
            "record_kind": "AtomicOperations",
            "linked_relations": linked_relations,
            "unverified_evidence": unverified,
            "op": op,
            "subtype_code": code,
            "subtype_label": label,
            "sources": [ent_title_by_id[x] for x in src_ids if x in ent_title_by_id],
            "targets": [ent_title_by_id[x] for x in tgt_ids if x in ent_title_by_id],
            "deactivated_entities": op_deacts,
            "event_sibling_ops": sibling_ops,
            "raw_time": ev_time,
            "summary": ev_sum,
            "evidence": evidence,
            "source_entries": source_entries,
        })

    # Index actual edges once. A structural overlap requests review; it never
    # establishes historical identity, contemporaneity or an error by itself.
    edges = list(conn.execute("""
        SELECT r.id, r.relation_type, s.entity_id, t.entity_id,
               r.edge_action='attest' AND r.event_id IS NULL AND
               NOT EXISTS (SELECT 1 FROM AtomicOperations a WHERE a.relation_id=r.id)
        FROM Relationships r JOIN Timepoints s ON s.id=r.subject_tp_id
        JOIN Timepoints t ON t.id=r.object_tp_id ORDER BY r.id
    """))
    parents, members, staffed = defaultdict(set), defaultdict(set), defaultdict(set)
    for _, kind, src, dst, _ in edges:
        if kind in ("上下级机构", "官职上下级"):
            parents[dst].add(src)
        elif kind == "统称与实例":
            members[src].add(dst)
        elif kind == "编制隶属":
            staffed[src].add(dst)
    overlaps = defaultdict(set)
    for group, children in members.items():
        for child in children:
            if group in staffed and child in staffed:
                overlaps[group].add(child)
                overlaps[child].add(group)
    for relation_id, rtype, src, dst, static in edges:
        if not static:
            continue
        source_entries = {}
        relation, unverified = relation_item(relation_id, source_entries)
        signals = {}
        if rtype in ("兼管", "官职兼任", "前后演变"):
            signals["special_relation"] = rtype
        if rtype in ("上下级机构", "官职上下级"):
            if len(parents[dst]) > 1:
                signals["other_parents"] = sorted(ent_title_by_id[i] for i in parents[dst] - {src})
            if src in members or dst in members:
                signals["collective_in_hierarchy"] = True
        if rtype == "统称与实例" and (src in parents[dst] or dst in parents[src]):
            signals["also_hierarchy"] = True
        if rtype == "编制隶属" and src in overlaps:
            signals["related_staffing"] = {
                ent_title_by_id[i]: sorted(ent_title_by_id[x] for x in staffed[i])
                for i in sorted(overlaps[src])
            }
        if not signals and not unverified:
            continue
        suspicious.append({
            "item_id": f"R:{relation_id}",
            "record_kind": "Relationships",
            "review_context": signals,
            "relation": relation,
            "evidence": relation["evidence"],
            "unverified_evidence": unverified,
            "source_entries": source_entries,
        })

    stats = {"flagged": len(suspicious), "batches": 0, "approved": 0, "revised": 0, "rejected": 0,
             "pending": 0, "over_limit": 0, "missing_evidence": 0, "out_of_batch_verdicts": 0, "verdicts": []}
    stats["review_signals"] = dict(Counter(
        key for item in suspicious for key in item.get("review_context", {})))
    if not suspicious:
        return stats

    def judge_payload(batch_items: list[dict]) -> dict[str, Any]:
        source_entries = {key: value for it in batch_items for key, value in it["source_entries"].items()}
        items = [{key: value for key, value in it.items() if key not in {"ao_id", "event_id", "operation", "source_entries", "unverified_evidence"}}
                 for it in batch_items]
        return {"items": items, "source_entries": source_entries}

    def batch_size(items: list[dict]) -> int:
        return len(json.dumps(judge_payload(items), ensure_ascii=False))

    preflight_holds = []
    batches: list[list[dict]] = []
    cur_b: list[dict] = []
    for it in suspicious:
        if it["unverified_evidence"] or not it["evidence"]:
            stats["missing_evidence"] += 1
            preflight_holds.append((it, "本项部分逐字引文未核实"))
            continue
        if batch_size([it]) > max_chars_per_batch:
            stats["over_limit"] += 1
            preflight_holds.append((it, f"本项完整案情超过 {max_chars_per_batch} 字符的裁决输入上限"))
            continue
        trial = cur_b + [it]
        if cur_b and (len(trial) > max_items_per_batch or batch_size(trial) > max_chars_per_batch):
            batches.append(cur_b)
            cur_b = [it]
        else:
            cur_b = trial
    if cur_b:
        batches.append(cur_b)
    stats["batches"] = len(batches)

    def run_jbatch(indexed_batch):
        idx, batch_items = indexed_batch
        return runner.call_json(
            [
                {"role": "system", "content": prompts_v3.A3_GRAPH_JUDGE_V3_SYSTEM},
                {"role": "user", "content": json.dumps(judge_payload(batch_items), ensure_ascii=False)},
            ],
            tag=f"v3c_a3_scoped_b{idx}",
        )

    batch_results = _run_batches("Stage3", list(enumerate(batches)), run_jbatch, max_workers)

    def revise_operation(operation: dict, revision: dict, reason: str) -> bool:
        ao_id, rel_id, op, code = (
            operation[k] for k in ("id", "relation_id", "op", "subtype_code")
        )
        src_ids = json.loads(operation["source_ids_json"])
        tgt_ids = json.loads(operation["target_ids_json"])
        payload = json.loads(operation["payload_json"])
        if (
            revision.get("op") == "UpdateAttr" and revision.get("attr_key") == "name"
            and op == "Transform" and len(src_ids) == len(tgt_ids) == 1
            and ent_type_by_id[src_ids[0]] == ent_type_by_id[tgt_ids[0]]
            and atomic_deriver.unshared_operation_relations(conn, operation) == {rel_id}
        ):
            rename, = atomic_deriver.derive_event_atomic_subtypes([{
                "op": "UpdateAttr", "attr_key": "name",
                "source": ent_title_by_id[src_ids[0]], "target": ent_title_by_id[tgt_ids[0]],
                "identity_uncertain": bool(revision.get("identity_uncertain")),
            }], {ent_title_by_id[key]: ent_type_by_id[key] for key in (src_ids[0], tgt_ids[0])})
            atomic_deriver.rewrite_linked_operation(conn, ao_id, rel_id, rename)
            return True
        if revision.get("downgrade_to_attest") and op == "Attach" and code in (10, 12) and rel_id:
            if atomic_deriver.unshared_operation_relations(conn, operation) != {rel_id}:
                return False
            conn.execute(
                "UPDATE Citations SET target_table='Relationships', target_id=? "
                "WHERE target_table='AtomicOperations' AND target_id=?",
                (rel_id, ao_id),
            )
            conn.execute("DELETE FROM AtomicOperations WHERE id=?", (ao_id,))
            conn.execute(
                "UPDATE Relationships SET event_id=NULL, edge_action='attest' WHERE id=?", (rel_id,),
            )
            return True
        if (
            revision.get("relation_type") in ("编制隶属", "上下级机构", "官职上下级")
            and rel_id and code in (13, 20)
            and atomic_deriver.unshared_operation_relations(conn, operation) == {rel_id}
        ):
            stp, otp, source, target, original_type = conn.execute("""
                SELECT r.subject_tp_id, r.object_tp_id, ts.entity_id, ot.entity_id, r.relation_type
                FROM Relationships r JOIN Timepoints ts ON ts.id=r.subject_tp_id
                JOIN Timepoints ot ON ot.id=r.object_tp_id WHERE r.id=?
            """, (rel_id,)).fetchone()
            if original_type != "兼管":
                return False
            source_type, target_type = ent_type_by_id[source], ent_type_by_id[target]
            is_attach = op in ("Assign", "Attach")
            if source_type != target_type:
                if source_type == "官职":
                    stp, otp, source, target = otp, stp, target, source
                relation_type, action = "编制隶属", "assign" if is_attach else "revoke"
                base = {
                    "op": "Assign" if is_attach else "Revoke", "edge_kind": "E_S",
                    "inst": ent_title_by_id[source], "office": ent_title_by_id[target],
                    "relation_type": relation_type, "staff_role": payload.get("staff_role"),
                    "quota_text": payload.get("quota_text"), "quota_scope": payload.get("quota_scope"),
                }
            else:
                relation_type = "上下级机构" if source_type == "机构" else "官职上下级"
                action = "attach" if is_attach else "detach"
                base = {
                    "op": "Attach" if is_attach else "Detach", "edge_kind": "E_H",
                    "parent": ent_title_by_id[source], "child": ent_title_by_id[target],
                    "relation_type": relation_type,
                }
            if source_type != target_type and ent_title_by_id[source] == ent_title_by_id[target]:
                return False
            spec, = atomic_deriver.derive_event_atomic_subtypes(
                [base], {ent_title_by_id[key]: ent_type_by_id[key] for key in (source, target)})
            qmin, qmax, qscope = schema_v3.parse_quota(base.get("quota_text"), base.get("quota_scope")) if relation_type == "编制隶属" else (None, None, None)
            if relation_type != revision["relation_type"]:
                return False
            conn.execute("""
                UPDATE Relationships SET relation_type=?, edge_action=?, subject_tp_id=?, object_tp_id=?,
                control_mode=?, staff_role=?, quota_min=?, quota_max=?, quota_scope=?, quota_text=? WHERE id=?
            """, (relation_type, action, stp, otp, "actual" if relation_type == "上下级机构" else None,
                  _safe_choice(base.get("staff_role"), VALID_STAFF_ROLES), qmin, qmax, qscope, base.get("quota_text"), rel_id))
            atomic_deriver.rewrite_linked_operation(conn, ao_id, rel_id, spec)
            return True
        if revision.get("clear_deactivate") and op == "Remove" and len(src_ids) == 1:
            atomic_deriver.quarantine_operation(conn, operation, reason)
            return True
        return False

    def hold(it: dict, reason: str, receipt: dict | None = None, *, validated: bool = False) -> None:
        stats["pending"] += 1
        stats["verdicts"].append({"item_id": it["item_id"], "action": "PENDING", "reason": reason})
        relations = [it["relation"]] if it.get("relation") else it.get("linked_relations", [])
        operation = it.get("operation")
        # Keep the original snapshot for review. A previous decision in this
        # batch may already have quarantined the live target.
        relation_id = relations[0]["id"] if len(relations) == 1 else None
        timepoint_id = operation.get("timepoint_id") if operation else None
        sources = {
            "review_scope": "stage3", "item_id": it["item_id"],
            "review_context": it.get("review_context", {}),
            "operation": operation,
            "evidence": it["evidence"], "unverified_evidence": it["unverified_evidence"],
            "linked_relations": it.get("linked_relations", []), "relation": it.get("relation"),
            "entry_ids": sorted(int(key.split(":", 1)[0]) for key in it["source_entries"]),
            "receipt": receipt,
        }
        if validated:
            sources["receipt_validated"] = True
            sources["entry_sha256"] = {
                key.split(":", 1)[0]: hashlib.sha256(text.encode()).hexdigest()
                for key, text in it["source_entries"].items()
            }
        encoded = json.dumps(sources, ensure_ascii=False, sort_keys=True)
        summary = f"Stage 3 裁决待核：{reason}"
        conn.execute("""
            INSERT INTO DataConflicts (conflict_type, summary, sources_json, resolution_status, relation_id, timepoint_id)
            SELECT 'fact_conflict', ?, ?, 'open',
                   (SELECT id FROM Relationships WHERE id=?),
                   (SELECT id FROM Timepoints WHERE id=?)
            WHERE NOT EXISTS (SELECT 1 FROM DataConflicts WHERE summary=? AND sources_json=?)
        """, (summary, encoded, relation_id, timepoint_id, summary, encoded))

    def validate_verdict(it: dict, verdict: dict) -> str | None:
        action = verdict.get("action")
        if action not in ("APPROVE", "REVISE", "REJECT"):
            return "裁决动作无效"
        if not isinstance(verdict.get("reason"), str) or not verdict["reason"].strip():
            return "裁决缺少理由"
        evidence = verdict.get("evidence")
        if not isinstance(evidence, list) or not evidence:
            return "裁决缺少本项逐字引文"
        for citation in evidence:
            if not isinstance(citation, dict):
                return "裁决引文格式无效"
            key, quote = citation.get("source_entry_key"), citation.get("quotation")
            if (not isinstance(key, str) or not isinstance(quote, str) or len(quote.strip()) < 2
                    or quote not in it["source_entries"].get(key, "")):
                return "裁决引文未逐字匹配本项提供的辞典来源"
        revision = verdict.get("revised", {})
        boolean_keys = ("downgrade_to_attest", "clear_deactivate", "identity_uncertain", "open_conflict")
        if not isinstance(revision, dict) or set(revision) - {
            "op", "attr_key", "relation_type", "clear_deactivate_entities", *boolean_keys,
        }:
            return "修订字段超出本项授权范围"
        for key in boolean_keys:
            if key in revision and type(revision[key]) is not bool:
                return "修订布尔字段无效"
        requested = revision.get("clear_deactivate_entities", [])
        if not isinstance(requested, list) or any(not isinstance(name, str) for name in requested):
            return "终止修订须列出具体实体"
        clears = revision.get("clear_deactivate", False)
        if requested or clears:
            if not clears or not requested or set(requested) != set(it.get("deactivated_entities", [])):
                return "变更涉及部分或不在本项终止范围的实体，保留原待核事实"
        rename = revision.get("op") == "UpdateAttr" and revision.get("attr_key") == "name"
        if (revision.get("op") or revision.get("attr_key") or revision.get("identity_uncertain")) and not rename:
            return "修订指定了未支持的操作"
        edit_count = sum((rename, bool(revision.get("relation_type")), bool(revision.get("downgrade_to_attest")),
                          clears and not rename))
        if edit_count > 1:
            return "单个裁决提出多项不相容的修订"
        if action == "REVISE":
            if not edit_count and not revision.get("open_conflict"):
                return "修订未给出可核查的变更或疑点"
        elif any(revision.values()):
            return "裁决动作与修订内容不一致"
        return None

    def is_protected(relation_ids: set[int]) -> bool:
        return any(conn.execute("SELECT 1 FROM DataConflicts WHERE relation_id=? LIMIT 1", (rid,)).fetchone()
                   for rid in relation_ids)

    touched_events: set[int] = set()
    lifecycle_scope: dict[int, dict[str, set[int]]] = defaultdict(lambda: {"activate": set(), "deactivate": set()})
    added_rename = False

    def lifecycle_effects(op: str, sources: list[int], targets: list[int], payload: dict) -> dict[str, set[int]]:
        introduced = set(targets) if op == "Add" else set(targets) - set(sources) if op == "Transform" else set()
        return {"activate": introduced, "deactivate": atomic_deriver.terminated_sources(op, sources, targets, payload)}

    def remember_operation(operation: dict) -> None:
        eid = operation["event_id"]
        touched_events.add(eid)
        effects = lifecycle_effects(operation["op"], json.loads(operation["source_ids_json"]),
                                    json.loads(operation["target_ids_json"]), json.loads(operation["payload_json"]))
        for effect, actors in effects.items():
            lifecycle_scope[eid][effect].update(actors)

    for it, reason in preflight_holds:
        hold(it, reason)
    for batch, result in zip(batches, batch_results):
        by_iid = {it["item_id"]: it for it in batch}
        by_verdict = defaultdict(list)
        verdicts = result.get("verdicts") if isinstance(result, dict) else None
        if isinstance(verdicts, list):
            for verdict in verdicts:
                item_id = verdict.get("item_id") if isinstance(verdict, dict) else None
                if not isinstance(item_id, str) or item_id not in by_iid:
                    stats["out_of_batch_verdicts"] += 1
                    continue
                by_verdict[item_id].append(verdict)
        for item_id, it in by_iid.items():
            received = by_verdict[item_id]
            if len(received) != 1:
                hold(it, "本项未收到唯一裁决回执")
                continue
            verdict = received[0]
            if problem := validate_verdict(it, verdict):
                hold(it, problem, verdict)
                continue
            action, reason = verdict["action"], verdict["reason"]
            revision = verdict.get("revised", {})
            if action == "APPROVE":
                stats["approved"] += 1
            elif it["record_kind"] == "Relationships":
                relation_id = it["relation"]["id"]
                if action != "REJECT" or is_protected({relation_id}):
                    hold(it, "静态关系修订或既有裁决记录需人工核查", verdict, validated=True)
                    continue
                contract.quarantine_relations(conn, {relation_id: f"Stage 3 裁决驳回：{reason}"})
                stats["rejected"] += 1
            else:
                operation = atomic_deriver.atomic_operation_record(conn, it["ao_id"])
                if not operation or is_protected(atomic_deriver.operation_relations(conn, operation)):
                    hold(it, "本项关联事实已变化或有既有裁决记录", verdict)
                    continue
                if action == "REJECT":
                    atomic_deriver.quarantine_operation(conn, operation, f"Stage 3 裁决驳回：{reason}")
                    stats["rejected"] += 1
                elif revision.get("open_conflict") or not revise_operation(operation, revision, f"Stage 3 裁决待核：{reason}"):
                    hold(it, reason, verdict, validated=True)
                    continue
                else:
                    stats["revised"] += 1
                    added_rename = added_rename or revision.get("op") == "UpdateAttr"
                remember_operation(operation)
            stats["verdicts"].append({**verdict, "revised": revision})

    stats["deactivations_reconciled"] = stats["activations_reconciled"] = 0
    for event_id, scope in lifecycle_scope.items():
        supported = {"activate": set(), "deactivate": set()}
        for op, sj, tj, payload in conn.execute("""
            SELECT op, source_ids_json, target_ids_json, payload_json FROM AtomicOperations WHERE event_id=?
        """, (event_id,)):
            for effect, actors in lifecycle_effects(op, json.loads(sj), json.loads(tj), json.loads(payload)).items():
                supported[effect].update(actors)
        for effect, targets in scope.items():
            for entity_id in targets - supported[effect]:
                changed = conn.execute("""
                    UPDATE Timepoints SET lifecycle_effect='preserve'
                    WHERE event_id=? AND entity_id=? AND lifecycle_effect=?
                """, (event_id, entity_id, effect)).rowcount
                key = "activations_reconciled" if effect == "activate" else "deactivations_reconciled"
                stats[key] += changed

    stats["empty_events_cleaned"] = atomic_deriver.cleanup_empty_events(conn, event_ids=touched_events)
    conn.commit()
    if added_rename:
        atomic_deriver.recompute_v3_canonical_entities(conn, blocked_pairs=blocked_pairs)
    return stats


# =============================================================================
# End-to-End Runner & Concrete Acceptance Check
# =============================================================================
CRITICAL_ER_COLOCATION_PAIRS: tuple[tuple[str, str], ...] = (
    ("在京榷货务", "榷货务"),
    ("在京榷货务", "在京市易西务下界"),
    ("东、西广备指挥", "广备指挥"),
    ("东、西八作司", "东西八作司"),
    ("太常礼院", "礼院"),
    ("入内内侍省", "入内省"),
    ("御药院", "内药局"),
    ("登仕郎", "修职郎"),
    ("假承务郎", "登仕郎"),
)


def audit_er_blocks(
    blocks: list[dict[str, Any]],
    block_stats: dict[str, Any],
    bundles: list[dict[str, Any]],
    expected_entries: list[dict[str, Any]],
) -> dict[str, Any]:
    """Compute a complete auditable blocking + entry-coverage report on real Stage 1 bundles."""
    ent_to_blk = {t: blk["block_id"] for blk in blocks for t in blk["entity_titles"]}
    pair_checks = []
    for a, b in CRITICAL_ER_COLOCATION_PAIRS:
        ba, bb = ent_to_blk.get(a), ent_to_blk.get(b)
        pair_checks.append({
            "entity_a": a,
            "entity_b": b,
            "block_a": ba,
            "block_b": bb,
            "status": "same_block" if (ba is not None and ba == bb) else ("missing" if (ba is None or bb is None) else "separate"),
        })
    route_counts = dict(Counter(b["route"] for b in bundles))

    # Comprehensive Stage 1 Quality Audit across all real extracted bundles
    total_items = 0
    ungrounded_samples: list[dict[str, Any]] = []
    ungrounded_cnt = 0
    unresolved_time_samples: list[dict[str, Any]] = []
    unresolved_time_cnt = 0
    empty_ops_cnt = 0
    fabricated_songdai_cnt = 0
    op_dist: dict[str, int] = defaultdict(int)

    for b in bundles:
        e = b["entry"]
        ft = e.get("full_text") or ""
        c = b.get("compiled") or {}
        sa = c.get("static_attestations") or {}
        for kind, lst in (
            ("alias", c.get("aliases") or []),
            ("ent_att", sa.get("entities_attest") or []),
            ("rel_att", sa.get("relations_attest") or []),
            ("duty_att", sa.get("duties_attest") or []),
            ("event", c.get("events") or []),
        ):
            for it in lst:
                if not isinstance(it, dict):
                    continue
                total_items += 1
                q = it.get("quote") or ""
                if not atomic_deriver.strict_ground_quote(q, ft):
                    ungrounded_cnt += 1
                    if len(ungrounded_samples) < 20:
                        ungrounded_samples.append({"entry_id": e["entry_id"], "title": e["title"], "kind": kind, "quote": q[:80]})
                rt = (it.get("raw_time") or "").strip()
                if rt == "宋代" and "宋" not in q:
                    fabricated_songdai_cnt += 1
                if kind != "alias" and rt:
                    n = schema_v3.normalize_v3_time(rt)
                    if n.time_type == "unresolved":
                        unresolved_time_cnt += 1
                        if len(unresolved_time_samples) < 20:
                            unresolved_time_samples.append({"entry_id": e["entry_id"], "title": e["title"], "kind": kind, "raw_time": rt, "quote": q[:50]})
                if kind == "event":
                    ops = it.get("atomic_ops") or []
                    if not ops:
                        empty_ops_cnt += 1
                    for o in ops:
                        if isinstance(o, dict) and o.get("op"):
                            op_dist[o["op"]] += 1

    return {
        **block_stats,
        "entry_coverage": {
            "expected_entries": len(expected_entries),
            "loaded_entries": len(bundles),
            "exact_id_match": True,
            "route_counts": route_counts,
        },
        "stage1_quality_audit": {
            "total_items": total_items,
            "verbatim_grounded_rate": round((total_items - ungrounded_cnt) / max(1, total_items), 4),
            "ungrounded_count": ungrounded_cnt,
            "ungrounded_samples": ungrounded_samples,
            "unresolved_time_count": unresolved_time_cnt,
            "unresolved_time_samples": unresolved_time_samples,
            "empty_ops_event_count": empty_ops_cnt,
            "fabricated_songdai_count": fabricated_songdai_cnt,
            "op_distribution": dict(sorted(op_dist.items(), key=lambda kv: -kv[1])),
        },
        "critical_pair_colocation": pair_checks,
    }


def load_legacy_stage1(path: Path, entries: list[dict]) -> list[dict]:
    """Import completed V3 originals explicitly. Never treat these as reviewed checkpoints."""
    with path.open(encoding="utf-8") as stream:
        rows = [json.loads(line) for line in stream if line.strip()]
    bundles = validate_stage1_bundles(rows, entries)
    for b in bundles:
        entry, c = b["entry"], b.get("compiled")
        routes = ("1step", "2step") if entry["full_text"].strip() else ("empty_skip",)
        if (b.get("contract_version") != LEGACY_STAGE1_CONTRACT
                or b.get("route") not in routes
                or not re.fullmatch("[a-f0-9]{64}", str(b.get("input_sha256")))
                or not isinstance(c, dict) or not isinstance(c.get("static_attestations"), dict)
                or not all(isinstance(c.get(k), list) for k in ("entities", "events"))
                or not isinstance(b.get("evidence_audit"), dict)):
            raise ValueError(f"Invalid legacy Stage 1 record: {entry['entry_id']}")
    return bundles


_GRAPH_INPUTS = ("stage1_bundles.jsonl", "er_plan.json")


def _graph_fingerprints(silver: Path) -> dict:
    hashes = {}
    for filename in _GRAPH_INPUTS:
        digest = hashlib.sha256()
        with (silver / filename).open("rb") as fh:
            for chunk in iter(lambda: fh.read(1024 * 1024), b""):
                digest.update(chunk)
        hashes[filename] = digest.hexdigest()
    return hashes


def _read_stage1_silver(path: Path, entries: list[dict], *, expected_fingerprints=None) -> tuple[list[dict], str]:
    """Hash the exact bytes being parsed. Graph IDs depend on the archived order."""
    digest = hashlib.sha256()
    bundles = []
    with path.open("rb") as fh:
        for line in fh:
            digest.update(line)
            if line.strip():
                bundles.append(json.loads(line))
    ordered = validate_stage1_bundles(bundles, entries, expected_fingerprints=expected_fingerprints)
    if ordered != bundles:
        raise ValueError("词条顺序与归档不符，请按原批次顺序指定词条")
    return bundles, digest.hexdigest()


def _load_graph_inputs(
    silver: Path, entries: list[dict], *, allow_unmanifested: bool = False,
) -> tuple[list[dict], dict, bool]:
    manifest = silver / "stage2_manifest.json"
    try:
        expected = json.loads(manifest.read_text(encoding="utf-8"))
    except FileNotFoundError:
        if not allow_unmanifested or manifest.is_symlink():
            raise
        expected = None
    else:
        if not isinstance(expected, dict):
            raise ValueError("第二阶段清单格式错误")
    bundles, stage1_sha = _read_stage1_silver(silver / "stage1_bundles.jsonl", entries)
    raw_plan = (silver / "er_plan.json").read_bytes()
    hashes = {"stage1_bundles.jsonl": stage1_sha, "er_plan.json": hashlib.sha256(raw_plan).hexdigest()}
    if expected is not None and expected != hashes:
        raise ValueError("第二阶段词条或消歧记录已改变，不能复用")
    plan = json.loads(raw_plan)
    if not isinstance(plan, dict):
        raise ValueError("第二阶段消歧记录格式错误")
    return bundles, plan, expected is not None


def _plan_graph(bundles, entries, runner, cfg, silver_dir, max_entities, max_events, max_chars):
    prepared = build_er_blocks(bundles, max_entities_per_batch=max_entities,
                               max_events_per_batch=max_events, max_chars_per_batch=max_chars)
    audit = audit_er_blocks(*prepared, bundles, entries)
    path = silver_dir / "er_blocking_audit.json"
    path.write_text(json.dumps(audit, ensure_ascii=False, indent=2), encoding="utf-8")
    if prepared[1].get("overflow_blocks", 0):
        raise RuntimeError(f"Stage 2 aborted: ER blocking overflow; inspect {path}")
    return run_stage2_global_er(bundles, runner, max_workers=cfg.max_workers, prepared=prepared)


def run_v3(
    entries: list[dict],
    cfg: V3Config,
    *,
    stage1_only: bool = False,
    resume_from_silver: bool = False,
    legacy_stage1: Path | None = None,
    er_max_entities: int = 60,
    er_max_events: int = 80,
    er_max_chars: int = 24000,
    resume_stage3: bool = False,
    review_identities_from: Path | None = None,
    dynamic_identities: bool = False,
) -> dict[str, Any]:
    if Path(cfg.run_name).name != cfg.run_name or cfg.run_name in ("", ".", ".."):
        raise ValueError("运行名必须是独立目录名")
    if dynamic_identities and (resume_stage3 or stage1_only):
        raise ValueError("动态复判需要运行第二阶段")
    if sum((stage1_only, resume_from_silver, legacy_stage1 is not None, resume_stage3,
            review_identities_from is not None)) > 1:
        raise ValueError("选择一种启动方式")
    run_dir = OUT_ROOT / cfg.run_name
    silver_dir = run_dir / "silver"
    db_path = run_dir / "song_bureaucracy_v3.db"
    if db_path.exists():
        raise FileExistsError(f"请选择新运行目录，已有数据库：{db_path}")
    silver_dir.mkdir(parents=True, exist_ok=True)
    s1_path = silver_dir / "stage1_bundles.jsonl"
    manifest = silver_dir / "stage2_manifest.json"
    if not resume_stage3 and (manifest.exists() or manifest.is_symlink()):
        raise FileExistsError("第二阶段已有清单，请使用 --resume-stage3 或选择新运行目录")

    by_id, by_title = load_dictionary_index(cfg.dict_db_path)
    for entry in entries:
        if by_id.get(entry["entry_id"]) != entry:
            raise ValueError(f"词条与当前辞典内容不符：{entry['entry_id']}")
    runner = LLMRunner(provider=cfg.provider, temperature=cfg.temperature, run_seed=cfg.run_seed, use_cache=True)
    runner.cache_dir = run_dir / "responses" / cfg.provider
    runner.cache_dir.mkdir(parents=True, exist_ok=True)
    t0 = time.time()

    if resume_stage3:
        bundles, er_plan, _ = _load_graph_inputs(silver_dir, entries)
    elif review_identities_from is not None:
        if silver_dir.resolve() == review_identities_from.resolve() or any(silver_dir.iterdir()):
            raise FileExistsError("复用旧消歧结果必须选择新的运行目录")
        bundles, er_plan, _ = _load_graph_inputs(review_identities_from, entries)
        stage1_sha = _write_stage1_silver(s1_path, bundles)
    elif legacy_stage1 is not None:
        if s1_path.exists() or (silver_dir / "stage1_checkpoint.jsonl").exists():
            raise FileExistsError("Import into a new run directory; preserve existing Stage 1 outputs")
        bundles = load_legacy_stage1(legacy_stage1, entries)
        stage1_sha = _write_stage1_silver(s1_path, bundles)
    elif resume_from_silver:
        if not s1_path.exists():
            raise FileNotFoundError(f"resume_from_silver=True requires existing {s1_path}")
        fingerprints = {
            int(e["entry_id"]): _prepare_stage1(e, by_title, cfg, runner)[1]["input_sha256"] for e in entries
        }
        bundles, stage1_sha = _read_stage1_silver(s1_path, entries, expected_fingerprints=fingerprints)
    else:
        bundles = run_stage1(
            entries,
            by_title,
            cfg,
            runner,
            checkpoint_path=silver_dir / "stage1_checkpoint.jsonl",
            progress_path=silver_dir / "stage1_progress.json",
            errors_path=silver_dir / "stage1_errors.jsonl",
        )
        stage1_sha = _write_stage1_silver(s1_path, bundles)

    if stage1_only:
        runner.meter.wall_sec = time.time() - t0
        usage = runner.meter.to_dict(num_entries=len(entries))
        (run_dir / "usage_stage1.json").write_text(json.dumps(usage, ensure_ascii=False, indent=2), encoding="utf-8")
        return {"stage1_only": True, "run_dir": str(run_dir), "silver_dir": str(silver_dir), "usage": usage}

    if not resume_stage3 and review_identities_from is None:
        er_plan = _plan_graph(bundles, entries, runner, cfg, silver_dir,
                              er_max_entities, er_max_events, er_max_chars)
    rewritten, blocked, conflicts, extra_aliases = resolve_identities(
        bundles, er_plan, by_id, runner=None if resume_stage3 or review_identities_from is not None else runner,
        occurrence_runner=runner if review_identities_from is not None else None,
        dynamic_runner=runner if dynamic_identities else None, max_workers=cfg.max_workers)
    identity_stats = er_plan["occurrence_stats"]
    if not resume_stage3:
        (silver_dir / "identity_decisions.jsonl").write_text(
            "".join(json.dumps(d, ensure_ascii=False) + "\n" for b in rewritten for d in b.get("identity_decisions", [])),
            encoding="utf-8")
        raw_plan = json.dumps(er_plan, ensure_ascii=False).encode("utf-8")
        (silver_dir / "er_plan.json").write_bytes(raw_plan)
        hashes = {"stage1_bundles.jsonl": stage1_sha, "er_plan.json": hashlib.sha256(raw_plan).hexdigest()}
        del raw_plan

    print(f"[Stage2] Building graph from {len(rewritten)} entries", flush=True)
    with TemporaryDirectory(prefix="build-", dir=run_dir) as tmp:
        candidate = Path(tmp) / db_path.name
        conn, g_stats = materialize_v3_db(
            candidate, rewritten, by_title, blocked_pairs=blocked, conflicts=conflicts, extra_aliases=extra_aliases
        )
        try:
            if not resume_stage3:
                if hashes != _graph_fingerprints(silver_dir):
                    raise ValueError("建图期间词条或消歧记录已改变，不能生成第二阶段清单")
                with manifest.open("x", encoding="utf-8") as fh:
                    json.dump(hashes, fh)
            print("[Stage3] Reviewing high-risk graph records", flush=True)
            j_stats = run_stage3_judge(conn, by_id, runner, blocked_pairs=blocked, max_workers=cfg.max_workers)
            review = review_queue.write_review_queue(conn, Path(tmp) / "review_queue.jsonl")
        finally:
            conn.close()

        (silver_dir / "judge_verdicts.json").write_text(json.dumps(j_stats, ensure_ascii=False, indent=2), encoding="utf-8")
        runner.meter.wall_sec = time.time() - t0
        usage = runner.meter.to_dict(num_entries=len(entries))
        (run_dir / "usage.json").write_text(json.dumps(usage, ensure_ascii=False, indent=2), encoding="utf-8")

        acceptance = verify_acceptance(candidate, by_id)
        require_acceptance(acceptance)
        (Path(tmp) / "review_queue.jsonl").replace(silver_dir / "review_queue.jsonl")
        os.link(candidate, db_path)
    summary = {
        "db_path": str(db_path),
        "silver_dir": str(silver_dir),
        "route_counts": dict(Counter(b["route"] for b in bundles)),
        "stage1_contract": dict(Counter(b.get("contract_version") for b in bundles)),
        "er_blocking": er_plan.get("blocking_stats", {}),
        "er_pass2b": {
            "pruned_singleton_splits": len(er_plan.get("pruned_singleton_splits") or []),
            "blocking_stats": er_plan["pass2b_blocking_stats"],
            "apply_stats": identity_stats["2B"],
        },
        "staffing_identity_review": {"candidates": er_plan["staffing_identity_review"]["candidate_count"],
                                     "apply_stats": identity_stats["2C"]},
        "guardrails": g_stats,
        "review_queue": review,
        "identity_review": identity_stats.get("review"),
        "dynamic_review": identity_stats.get("dynamic"),
        "judge": {k: v for k, v in j_stats.items() if k != "verdicts"},
        "usage": usage,
        "acceptance": acceptance,
    }
    (run_dir / "run_summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    return summary


def verify_acceptance(db_path: Path, by_id: dict[int, dict]) -> dict[str, Any]:
    """Run concrete SQL acceptance queries verifying every structural & semantic requirement of 03 + 09."""
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        fk_errs = conn.execute("PRAGMA foreign_key_check").fetchall()
        integrity = conn.execute("PRAGMA integrity_check").fetchall()
        tables = sorted(r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall())
        counts = {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in tables}

        # 1. Strict 100% verbatim quotation check across ALL Citations rows (ZERO exemptions!)
        cite_rows = conn.execute("SELECT dict_entry_id, quotation FROM Citations").fetchall()
        verbatim_ok = sum(1 for deid, q in cite_rows if deid in by_id and len(q) >= 2 and q in by_id[deid]["full_text"])
        verbatim_rate = round(verbatim_ok / len(cite_rows), 4) if cite_rows else 1.0

        # 2. Zero citation-less Events & zero empty Events invariants
        events_without_citations = conn.execute(
            """
            SELECT COUNT(*) FROM Events e
            WHERE NOT EXISTS (SELECT 1 FROM Citations c WHERE c.target_table='Events' AND c.target_id=e.id)
            """
        ).fetchone()[0]
        empty_events = conn.execute(
            """
            SELECT COUNT(*) FROM Events e
            WHERE NOT EXISTS (SELECT 1 FROM AtomicOperations ao WHERE ao.event_id=e.id)
              AND NOT EXISTS (SELECT 1 FROM Relationships r WHERE r.event_id=e.id)
              AND NOT EXISTS (SELECT 1 FROM DutyAssignments da WHERE da.event_id=e.id)
              AND NOT EXISTS (SELECT 1 FROM DutyEvolutions de WHERE de.event_id=e.id)
            """
        ).fetchone()[0]
        ungrounded_quarantined = conn.execute(
            "SELECT COUNT(*) FROM DataConflicts WHERE resolution_status='open' AND sources_json LIKE '%\"ungrounded_quote\"%'"
        ).fetchone()[0]

        # 3. Dateless raw_time integrity ('原文未载' -> undated with NULL years; ZERO ungrounded fabricated '宋代')
        dateless_undated_count = conn.execute(
            """
            SELECT COUNT(*) FROM Timepoints t
            JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
            WHERE t.raw_time = '原文未载' AND nt.time_type = 'undated' AND nt.year_start IS NULL AND nt.year_end IS NULL
            """
        ).fetchone()[0]
        dateless_wrong_type_count = conn.execute(
            """
            SELECT COUNT(*) FROM Timepoints t
            JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
            WHERE t.raw_time = '原文未载' AND (nt.time_type != 'undated' OR nt.year_start IS NOT NULL OR nt.year_end IS NOT NULL)
            """
        ).fetchone()[0]
        ungrounded_songdai_raw_time = conn.execute(
            """
            SELECT COUNT(*) FROM Timepoints t
            WHERE t.raw_time = '宋代'
              AND NOT EXISTS (
                  SELECT 1 FROM Citations c
                  WHERE c.target_table='Timepoints' AND c.target_id=t.id AND c.quotation LIKE '%宋%'
              )
            """
        ).fetchone()[0]

        # 4. Check classification, participants and event links against the operation payload.
        entities = conn.execute("SELECT id, title, type FROM Entities").fetchall()
        ent_title_by_id = {eid: title for eid, title, _ in entities}
        ent_type_by_id = {eid: kind for eid, _, kind in entities}
        duty_name_by_id = dict(conn.execute("SELECT id, canonical_name FROM Duties").fetchall())
        op_payload_mismatches: list[dict[str, Any]] = []
        transform_contract_errors = 0
        expected_evolution_pairs = set()
        termination_support = defaultdict(set)
        atomic_columns = ("axis", "op", "edge_kind", "subtype_code", "subtype_label")
        for ao_id, ev_id, axis, op, edge_kind, code, label, sj, tj, pj in conn.execute("""
            SELECT id, event_id, axis, op, edge_kind, subtype_code, subtype_label, source_ids_json, target_ids_json, payload_json
            FROM AtomicOperations
        """):
            source_ids = json.loads(sj)
            target_ids = json.loads(tj)
            payload = json.loads(pj)
            termination_support[ev_id].update(contract.terminated_sources(op, source_ids, target_ids, payload))
            sources = {ent_title_by_id.get(eid) for eid in source_ids}
            targets = {(duty_name_by_id if edge_kind == "E_D" else ent_title_by_id).get(eid) for eid in target_ids}
            expected_sources, expected_targets = set(), set()
            if op == "Add":
                expected_targets = {payload.get("target")}
            elif op == "Remove":
                expected_sources = {payload.get("target")}
            elif op == "Transform":
                expected_sources, expected_targets = set(payload.get("sources", [])), set(payload.get("targets", []))
                kinds = {ent_type_by_id.get(eid) for eid in source_ids + target_ids}
                participants_match = len(kinds) == 1 and None not in kinds
                computed = atomic_deriver._transform_code(source_ids, target_ids, kinds == {"官职"})
                declared = payload.get("evolution_pairs")
                projection = atomic_deriver.transform_projection(
                    payload.get("sources", []), payload.get("targets", []), code, declared,
                )
                if not (participants_match and computed == code and projection):
                    transform_contract_errors += 1
                elif (list(map(ent_title_by_id.get, source_ids)) == payload["sources"]
                      and list(map(ent_title_by_id.get, target_ids)) == payload["targets"]):
                    source_by_name = dict(zip(payload["sources"], source_ids))
                    target_by_name = dict(zip(payload["targets"], target_ids))
                    expected_evolution_pairs.update(
                        (ev_id, source_by_name[source], target_by_name[target]) for source, target in projection
                    )
                else:
                    transform_contract_errors += 1
            elif op in ("Attach", "Detach"):
                expected_sources, expected_targets = {payload.get("parent")}, {payload.get("child")}
            elif edge_kind == "E_D":
                duty_name, _, _ = atomic_deriver.duty_identity_parts(payload)
                expected_sources, expected_targets = {payload.get("holder")}, {duty_name}
            elif op in ("Assign", "Revoke") or payload.get("attr_key") == "quota":
                expected_sources, expected_targets = {payload.get("inst")}, {payload.get("office")}
                if payload.get("relation_type") == "兼管":
                    expected_sources, expected_targets = expected_targets, expected_sources
            elif payload.get("attr_key") == "name":
                expected_sources, expected_targets = {payload.get("source")}, {payload.get("target")}
                if len(source_ids) == len(target_ids) == 1:
                    expected_evolution_pairs.add((ev_id, source_ids[0], target_ids[0]))
            elif payload.get("attr_key") == "grade/type":
                expected_sources = expected_targets = {payload.get("target")}
            classification = tuple(payload.get(k) for k in atomic_columns)
            if (classification != (axis, op, edge_kind, code, label)
                    or None in sources | targets | expected_sources | expected_targets
                    or sources != expected_sources or targets != expected_targets
                    or len(source_ids) != len(sources) or len(target_ids) != len(targets)):
                op_payload_mismatches.append({"ao_id": ao_id, "op": op, "subtype_code": code})
        evolution_projection = set(conn.execute("""
            SELECT r.event_id, s.entity_id, t.entity_id FROM Relationships r
            JOIN Timepoints s ON s.id=r.subject_tp_id JOIN Timepoints t ON t.id=r.object_tp_id
            WHERE r.relation_type='前后演变' AND r.edge_action='evolve'
        """).fetchall())
        projection_mismatches = len(evolution_projection.symmetric_difference(expected_evolution_pairs))
        op_event_mismatches = conn.execute("""
            SELECT COUNT(*) FROM AtomicOperations ao
            LEFT JOIN Timepoints t ON t.id=ao.timepoint_id
            LEFT JOIN Relationships r ON r.id=ao.relation_id
            WHERE (ao.timepoint_id IS NOT NULL AND t.event_id IS NOT ao.event_id)
               OR (ao.relation_id IS NOT NULL AND r.event_id IS NOT ao.event_id)
        """).fetchone()[0]

        # 5. Check that an admitted operation marks each deactivated entity as a terminating source.
        deactivation_audit: list[dict[str, Any]] = []
        unsupported_deactivations = 0
        for tp_id, entity_id, etitle, etype, ev_id, rt, ops_s, quot in conn.execute(
            """
            SELECT t.id, e.id, e.title, e.type, t.event_id, t.raw_time,
                   (SELECT GROUP_CONCAT(ao.op || ':' || COALESCE(ao.subtype_code, '') || ':' || COALESCE(ao.subtype_label, ''))
                    FROM AtomicOperations ao WHERE ao.event_id = t.event_id) AS ops_s,
                   (SELECT c.quotation FROM Citations c WHERE c.target_table='Timepoints' AND c.target_id=t.id LIMIT 1) AS quot
            FROM Timepoints t
            JOIN Entities e ON e.id = t.entity_id
            WHERE t.lifecycle_effect = 'deactivate'
            ORDER BY t.event_id, t.id
            """
        ).fetchall():
            unsupported = entity_id not in termination_support[ev_id]
            unsupported_deactivations += int(unsupported)
            deactivation_audit.append({
                "tp_id": tp_id,
                "entity": etitle,
                "type": etype,
                "event_id": ev_id,
                "raw_time": rt,
                "ops": ops_s,
                "quotation": quot or "",
                "unsupported_deactivate": unsupported,
            })

        # Multi-op composite events traceability check: events having >=2 atomic ops
        comp_events = []
        for ev_id, rt, sm, pj, op_cnt in conn.execute(
            """
            SELECT e.id, e.raw_time, e.summary, e.participants_json, COUNT(ao.id) AS c
            FROM Events e
            JOIN AtomicOperations ao ON ao.event_id = e.id
            GROUP BY e.id
            HAVING c >= 2
            ORDER BY c DESC, e.id
            LIMIT 10
            """
        ).fetchall():
            ops = conn.execute(
                "SELECT axis, op, edge_kind, subtype_code, subtype_label FROM AtomicOperations WHERE event_id=? ORDER BY id",
                (ev_id,),
            ).fetchall()
            rels = conn.execute(
                """
                SELECT es.title, eo.title, r.relation_type, r.edge_action
                FROM Relationships r
                JOIN Timepoints ts ON ts.id=r.subject_tp_id
                JOIN Timepoints to_ ON to_.id=r.object_tp_id
                JOIN Entities es ON es.id=ts.entity_id
                JOIN Entities eo ON eo.id=to_.entity_id
                WHERE r.event_id=?
                """,
                (ev_id,),
            ).fetchall()
            das = conn.execute(
                """
                SELECT en.title, d.canonical_name, da.action
                FROM DutyAssignments da
                JOIN Entities en ON en.id=da.entity_id
                JOIN Duties d ON d.id=da.duty_id
                WHERE da.event_id=?
                """,
                (ev_id,),
            ).fetchall()
            cites = conn.execute(
                "SELECT dict_entry_id, citation, quotation FROM Citations WHERE target_table='Events' AND target_id=?",
                (ev_id,),
            ).fetchall()
            comp_events.append({
                "event_id": ev_id,
                "raw_time": rt,
                "summary": sm,
                "participants": json.loads(pj or "[]"),
                "atomic_ops": [{"axis": o[0], "op": o[1], "edge_kind": o[2], "code": o[3], "label": o[4]} for o in ops],
                "relationships": [{"sub": r[0], "obj": r[1], "type": r[2], "action": r[3]} for r in rels],
                "duty_assignments": [{"holder": d[0], "duty": d[1], "action": d[2]} for d in das],
                "citations": [{"dict_entry_id": c[0], "citation": c[1], "quotation": c[2]} for c in cites],
            })

        # Canonical entity groups (non-trivial chains)
        canon_groups = defaultdict(list)
        for eid, title, cid in conn.execute("SELECT id, title, canonical_entity_id FROM Entities").fetchall():
            canon_groups[cid].append((eid, title))
        merged_chains = {cid: grp for cid, grp in canon_groups.items() if len(grp) > 1}

        return {
            "contract_violations": {
                **contract.hard_errors(conn),
                "transform_contract_errors": transform_contract_errors,
                "evolution_projection_mismatches": projection_mismatches,
                "unsupported_deactivations": unsupported_deactivations,
            },
            "unsupported_deactivations": unsupported_deactivations,
            "nonverbatim_citations": len(cite_rows) - verbatim_ok,
            "fk_violations": len(fk_errs),
            "integrity_ok": integrity == [("ok",)],
            "tables": tables,
            "counts": counts,
            "citations_checked": len(cite_rows),
            "verbatim_exact_rate": verbatim_rate,
            "events_without_citations": events_without_citations,
            "empty_events": empty_events,
            "ungrounded_quarantined": ungrounded_quarantined,
            "dateless_undated_count": dateless_undated_count,
            "dateless_wrong_type_count": dateless_wrong_type_count,
            "ungrounded_songdai_raw_time": ungrounded_songdai_raw_time,
            "op_payload_mismatches": op_payload_mismatches,
            "op_event_mismatches": op_event_mismatches,
            "deactivation_audit": deactivation_audit,
            "canonical_chains": merged_chains,
            "composite_events_sample": comp_events,
        }
    finally:
        conn.close()


def require_acceptance(report: dict) -> None:
    errors = dict(report["contract_violations"])
    errors.update({k: report[k] for k in ("fk_violations", "events_without_citations",
                                         "empty_events", "dateless_wrong_type_count", "nonverbatim_citations",
                                         "op_event_mismatches", "op_payload_mismatches")})
    errors["integrity"] = not report["integrity_ok"]
    failures = {k: v for k, v in errors.items() if v}
    if failures:
        raise ValueError(f"V3 数据库验收未通过：{failures}")
