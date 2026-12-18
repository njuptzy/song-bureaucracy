"""Route A minimal 3-step closed-loop automated extraction runner (`gpt-6-sol`).

Step 1: Single full-cluster read -> unified duplicate-free entity skeleton + macro chronology.
Step 2: Parallel thematic batches -> direct V2 10-table JSON ops with immediate dry-run validation & retry.
Step 3: Materialize all batches -> real system verification (DB + buildYearSnapshot + R1-R16 + track_view) -> targeted LLM repair rounds -> comparison vs Gold DB.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import copy
import json
import os
from pathlib import Path
import shutil
import sys
import threading
import time
from typing import Any

from dotenv import load_dotenv
import httpx

from extraction_agent.v5.runtime.llm import parse_json_object
from extraction_agent.v6_route_a.db_materializer import (
    DICT_DB_PATH,
    RouteAMaterializer,
    load_dict_blobs,
    validate_batch_ops,
)
from extraction_agent.v6_route_a.prompts import (
    STEP1_SKELETON_PROMPT,
    STEP1_SYSTEM,
    STEP2_BATCH_PROMPT,
    STEP2_SYSTEM,
    STEP3_REPAIR_PROMPT,
    STEP3_SYSTEM,
)
from extraction_agent.v6_route_a.verifier import (
    GOLD_DB,
    compare_with_gold,
    format_diagnostics_for_llm,
    run_full_verification,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT_DIR = REPO_ROOT / "output/v6_route_a/sansi_97"

SANSI_97_BATCHES: list[tuple[str, list[int]]] = [
    ("batch_01", [851, 978, 979, 980, 981, 982, 983, 984, 1004, 1005, 1006, 1007]),
    ("batch_02", [1040, 1041, 1042, 1043, 1044, 1045, 1046, 1047, 1048, 1049, 1050]),
    ("batch_03", [1051, 1052, 1053, 1054, 1055, 1056, 1057, 1058, 1059, 1060, 1061, 1062, 1063, 1064, 1065]),
    ("batch_04", [1067, 1068, 1070, 1072, 1074, 1076, 1078, 1080]),
    ("batch_05", [1083, 1085, 1088, 1089, 1090, 1091, 1092, 1093, 1094, 1095]),
    ("batch_06", [1096, 1097, 1098, 1101, 1102, 1103, 1105, 1106, 1107, 1110]),
    ("batch_07", [1114, 1117, 1119, 1121, 1123, 1129, 1130, 1137]),
    ("batch_08", [1757, 1931, 2835, 2901, 2916]),
    ("batch_09", [2957, 2973, 2977, 2978, 2981, 2984, 2991, 3033]),
    ("batch_10", [3214, 3241, 3259, 3262, 3269, 3286, 3292, 3294, 3296, 3299]),
]
ALL_97_IDS: list[int] = [eid for _, ids in SANSI_97_BATCHES for eid in ids]

SANSI_MINI20_BATCHES: list[tuple[str, list[int]]] = [
    ("mini_01", [851, 978, 979, 980, 981, 982]),
    ("mini_02", [983, 984, 1004, 1005, 1006, 1007]),
    ("mini_03", [1067, 1068, 1070, 1072, 1074, 1076, 1078, 1080]),
]

_PRINT_LOCK = threading.Lock()


def _log(msg: str) -> None:
    with _PRINT_LOCK:
        ts = time.strftime("%H:%M:%S")
        print(f"[{ts}] {msg}", flush=True)


def _resolve_api_config(model: str, provider: str = "auto") -> tuple[str, str, str, int]:
    env_path = REPO_ROOT / "extraction_agent/.env"
    if env_path.exists():
        load_dotenv(env_path)
    prov = (provider or "auto").strip().lower()
    if prov == "auto":
        prov = "deepseek" if "deepseek" in (model or "").lower() else "sub2api"

    if prov == "deepseek":
        api_key = os.environ.get("DEEPSEEK_API_KEY") or ""
        if not api_key:
            raise RuntimeError("未检测到 DEEPSEEK_API_KEY 环境变量")
        base_url = os.environ.get("DEEPSEEK_BASE_URL") or "https://api.deepseek.com/chat/completions"
        chosen_model = model or os.environ.get("DEEPSEEK_MODEL") or "deepseek-chat"
        max_tok = 32768 if "reasoner" in chosen_model.lower() else 8192
        return chosen_model, api_key, base_url, max_tok
    if prov == "sub2api":
        api_key = os.environ.get("SUB2API_API_KEY") or ""
        if not api_key:
            raise RuntimeError("未检测到 SUB2API_API_KEY 环境变量")
        base_url = os.environ.get("SUB2API_URL") or "https://sub2api.zywingspan.com/v1/chat/completions"
        return model, api_key, base_url, 32768
    if prov == "openai":
        api_key = os.environ.get("OPENAI_API_KEY") or ""
        if not api_key:
            raise RuntimeError("未检测到 OPENAI_API_KEY 环境变量")
        base_url = os.environ.get("OPENAI_BASE_URL") or "https://api.openai.com/v1/chat/completions"
        return model, api_key, base_url, 32768
    raise RuntimeError(f"不支持的 provider: {provider}")


def call_llm_json(
    *,
    model: str,
    provider: str = "auto",
    system: str,
    prompt: str,
    max_tokens: int | None = None,
    wall_timeout: float = 360.0,
    max_retries: int = 3,
    label: str = "llm",
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Stream OpenAI-compatible Chat Completions with strict monotonic wall-clock timeout and JSON parsing."""
    chosen_model, api_key, base_url, default_max_tok = _resolve_api_config(model, provider)
    eff_max_tokens = min(max_tokens, default_max_tok) if max_tokens else default_max_tok
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": prompt},
    ]
    payload: dict[str, Any] = {
        "model": chosen_model,
        "messages": messages,
        "max_tokens": eff_max_tokens,
        "stream": True,
    }
    if "reasoner" not in chosen_model.lower():
        payload["temperature"] = 0.0
    last_err: Exception | None = None
    for attempt in range(1, max_retries + 1):
        started = time.monotonic()
        content_parts: list[str] = []
        finish_reason = ""
        saw_done = False
        usage: dict[str, Any] = {}
        try:
            timeout = httpx.Timeout(connect=30.0, read=180.0, write=30.0, pool=30.0)
            with httpx.Client(timeout=timeout) as client:
                with client.stream("POST", base_url, json=payload, headers=headers) as resp:
                    if resp.status_code >= 400:
                        body = resp.read().decode("utf-8", errors="replace")[:400]
                        if 400 <= resp.status_code < 500 and resp.status_code != 429:
                            raise RuntimeError(f"HTTP {resp.status_code} (不重试): {body}")
                        raise RuntimeError(f"HTTP {resp.status_code}: {body}")
                    for line in resp.iter_lines():
                        if time.monotonic() - started > wall_timeout:
                            raise TimeoutError(f"{label} 超过墙钟上限 {wall_timeout:.0f}s")
                        if not line or not line.startswith("data:"):
                            continue
                        raw = line[5:].strip()
                        if not raw:
                            continue
                        if raw == "[DONE]":
                            saw_done = True
                            break
                        data = json.loads(raw)
                        if data.get("usage"):
                            usage = data["usage"]
                        choices = data.get("choices") or []
                        if not choices:
                            continue
                        ch = choices[0]
                        finish_reason = ch.get("finish_reason") or finish_reason
                        delta = ch.get("delta") or {}
                        piece = delta.get("content")
                        if piece:
                            content_parts.append(piece)
            elapsed = time.monotonic() - started
            content = "".join(content_parts)
            if finish_reason == "length":
                raise RuntimeError(f"{label} 达到 max_tokens={eff_max_tokens} 截断 (finish_reason=length)")
            if not content.strip():
                raise RuntimeError(f"{label} 返回正文为空 (saw_done={saw_done}, finish_reason={finish_reason})")
            parsed = parse_json_object(content)
            meta = {
                "model": chosen_model,
                "elapsed_sec": round(elapsed, 2),
                "attempt": attempt,
                "saw_done": saw_done,
                "finish_reason": finish_reason,
                "chars_out": len(content),
                "usage": usage,
            }
            return parsed, meta
        except Exception as exc:
            last_err = exc
            elapsed = time.monotonic() - started
            _log(f"[WARN] {label} 第 {attempt}/{max_retries} 次失败 ({elapsed:.1f}s): {exc}")
            if "不重试" in str(exc) or attempt >= max_retries:
                break
            time.sleep(min(2.0 * (2 ** (attempt - 1)), 20.0))
    raise RuntimeError(f"{label} 在 {max_retries} 次尝试后仍失败: {last_err}")


def _render(template: str, **kwargs: Any) -> str:
    out = template
    for k, v in kwargs.items():
        out = out.replace("{" + k + "}", str(v))
    return out


def format_corpus_entries(entry_ids: list[int], dict_entries: dict[int, dict[str, Any]]) -> str:
    blocks: list[str] = []
    for eid in entry_ids:
        e = dict_entries[eid]
        header = f"=== 词条 #{eid} 《{e['title']}》 (p.{e.get('page') or '?'} | 目录: {e.get('catalog') or ''}) ==="
        body_lines = [str(e.get("text") or "").strip()]
        fields = e.get("fields") or {}
        if fields:
            for k, v in fields.items():
                if v and str(v).strip() and str(v).strip() not in body_lines[0]:
                    body_lines.append(f"{k}{v}")
        blocks.append(header + "\n" + "\n".join(x for x in body_lines if x))
    return "\n\n".join(blocks)


def _validate_skeleton(skel: dict[str, Any], min_entities: int = 10) -> list[str]:
    errs: list[str] = []
    ents = skel.get("entities")
    if not isinstance(ents, list) or len(ents) < min_entities:
        errs.append(f"entities 必须是非空机构列表（至少覆盖主要机构，当前仅 {len(ents) if isinstance(ents, list) else 0} 条）")
        return errs
    keys: set[str] = set()
    titles: set[str] = set()
    for i, e in enumerate(ents):
        if not isinstance(e, dict):
            errs.append(f"entities[{i}] 不是对象")
            continue
        k = str(e.get("key") or "").strip()
        t = str(e.get("title") or "").strip()
        if not k or not t:
            errs.append(f"entities[{i}] 缺少 key 或 title")
            continue
        if k in keys:
            errs.append(f"entities[{i}] 重复 key: {k}")
        keys.add(k)
        if t in titles:
            errs.append(f"entities[{i}] 重复 title（请加括号消歧）: {t}")
        titles.add(t)
    for i, e in enumerate(ents):
        if not isinstance(e, dict):
            continue
        co = e.get("canonical_of")
        if co and str(co).strip() not in keys:
            errs.append(f"entities[{i}] ({e.get('key')}) 的 canonical_of={co!r} 不在 entities key 中")
        if co and str(co).strip() == str(e.get("key") or "").strip():
            errs.append(f"entities[{i}] ({e.get('key')}) 的 canonical_of 指向自身")
    return errs


def run_step1_skeleton(
    *,
    model: str,
    provider: str,
    entry_ids: list[int],
    out_dir: Path,
    dict_entries: dict[int, dict[str, Any]],
    force: bool = False,
) -> tuple[dict[str, Any], dict[str, Any]]:
    cache_path = out_dir / "01_skeleton.json"
    meta_path = out_dir / "01_skeleton.meta.json"
    if cache_path.is_file() and not force:
        skel = json.loads(cache_path.read_text(encoding="utf-8"))
        meta = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.is_file() else {"cached": True}
        _log(f"[Step 1] 复用缓存骨架: {len(skel.get('entities', []))} 个机构")
        return skel, meta

    corpus_text = format_corpus_entries(entry_ids, dict_entries)
    prompt = _render(STEP1_SKELETON_PROMPT, entry_count=len(entry_ids), corpus_text=corpus_text)
    _log(f"[Step 1] 开始整门定骨架（{len(entry_ids)} 条词条，{len(corpus_text)} 字符）...")
    skel, meta = call_llm_json(
        model=model,
        provider=provider,
        system=STEP1_SYSTEM,
        prompt=prompt,
        wall_timeout=360.0,
        label="step1_skeleton",
    )
    errs = _validate_skeleton(skel, min_entities=min(15, max(5, len(entry_ids) // 2)))
    if errs:
        _log(f"[Step 1] 骨架校验发现 {len(errs)} 处问题，自动要求模型修正...")
        fix_prompt = (
            "你刚才输出的全局机构名录存在以下格式/唯一性错误，请直接输出修正后的完整 JSON 对象：\n"
            + "\n".join(f"- {e}" for e in errs[:30])
            + "\n\n【原输出 JSON】\n"
            + json.dumps(skel, ensure_ascii=False)
        )
        skel, meta2 = call_llm_json(
            model=model,
            provider=provider,
            system=STEP1_SYSTEM,
            prompt=fix_prompt,
            wall_timeout=360.0,
            label="step1_skeleton_fix",
        )
        meta["retry_meta"] = meta2
        errs = _validate_skeleton(skel, min_entities=min(15, max(5, len(entry_ids) // 2)))
        if errs:
            # Auto-deduplicate any lingering collision deterministically as last resort
            _log(f"[Step 1] 修正后仍剩 {len(errs)} 处小问题，执行确定性去重清理: {errs[:5]}")
            seen_k: set[str] = set()
            seen_t: set[str] = set()
            cleaned = []
            for e in skel.get("entities") or []:
                k = str(e.get("key") or "").strip()
                t = str(e.get("title") or "").strip()
                if not k or not t or k in seen_k or t in seen_t:
                    continue
                seen_k.add(k)
                seen_t.add(t)
                cleaned.append(e)
            for e in cleaned:
                co = e.get("canonical_of")
                if co and (co not in seen_k or co == e["key"]):
                    e["canonical_of"] = None
            skel["entities"] = cleaned

    cache_path.write_text(json.dumps(skel, ensure_ascii=False, indent=2), encoding="utf-8")
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    _log(
        f"[Step 1] 完成！共定出 {len(skel.get('entities', []))} 个机构、"
        f"{len(skel.get('macro_chronology', []))} 条宏观大事、"
        f"{len(skel.get('cross_entry_notes', []))} 条跨词条备忘 ({meta.get('elapsed_sec')}s)"
    )
    return skel, meta


def _compact_skeleton_for_batch(skel: dict[str, Any]) -> tuple[str, str]:
    compact_ents = [
        {
            k: e[k]
            for k in ("key", "title", "dict_id", "inst_category", "canonical_of", "note")
            if e.get(k) not in (None, "", False)
        }
        for e in (skel.get("entities") or [])
    ]
    chron_lines = ["【宏观大事年表】"] + [f"- {c}" for c in (skel.get("macro_chronology") or [])]
    notes = skel.get("cross_entry_notes") or []
    if notes:
        chron_lines.append("【跨词条异说与误印备忘】")
        chron_lines.extend(f"- {n}" for n in notes)
    return json.dumps(compact_ents, ensure_ascii=False), "\n".join(chron_lines)


def _summarize_prior_events(batch_records: dict[str, dict[str, Any]], completed_order: list[str]) -> str:
    lines: list[str] = []
    for bid in completed_order:
        rec = batch_records.get(bid) or {}
        for op in rec.get("ops") or []:
            kind = str(op.get("op") or "")
            if kind.startswith("ev_") or kind in ("hierarchy",):
                rt = op.get("raw_time") or "原文未载"
                sm = str(op.get("summary") or "")[:60]
                lines.append(f"- [{bid}] {rt} | {kind}: {sm}")
    if not lines:
        return "（本批为首个批次，尚无前序事件）"
    return "\n".join(lines[-45:])


def _run_one_batch(
    *,
    batch_id: str,
    entry_ids: list[int],
    skeleton: dict[str, Any],
    entities_json: str,
    chronology_text: str,
    prior_events_text: str,
    dict_entries: dict[int, dict[str, Any]],
    entry_blobs: dict[int, str],
    model: str,
    provider: str,
    batches_dir: Path,
    force: bool = False,
) -> dict[str, Any]:
    cache_path = batches_dir / f"{batch_id}.json"
    if cache_path.is_file() and not force:
        cached = json.loads(cache_path.read_text(encoding="utf-8"))
        _log(f"[Step 2] {batch_id} 复用缓存: {len(cached.get('ops', []))} ops")
        return cached

    batch_corpus = format_corpus_entries(entry_ids, dict_entries)
    prompt = _render(
        STEP2_BATCH_PROMPT,
        batch_id=batch_id,
        entities_json=entities_json,
        chronology_text=chronology_text,
        prior_events_text=prior_events_text,
        batch_count=len(entry_ids),
        batch_corpus=batch_corpus,
    )
    _log(f"[Step 2] 启动 {batch_id} ({len(entry_ids)} 条词条, {len(batch_corpus)} 字符)...")
    t0 = time.monotonic()
    res, meta = call_llm_json(
        model=model,
        provider=provider,
        system=STEP2_SYSTEM,
        prompt=prompt,
        wall_timeout=360.0,
        label=f"step2_{batch_id}",
    )
    ops = list(res.get("ops") or [])
    scratch_db = batches_dir / f"_dryrun_{batch_id}.db"
    val_errors = validate_batch_ops(skeleton, ops, dict_entries, entry_blobs, scratch_db)
    retry_logs: list[dict[str, Any]] = []

    for retry_idx in range(1, 3):
        if not val_errors:
            break
        _log(f"[Step 2] {batch_id} 校验发现 {len(val_errors)} 条错误，第 {retry_idx}/2 次自动回修...")
        fix_prompt = (
            f"你的 `{batch_id}` 输出在真实十表入库预检时出现以下 {len(val_errors)} 条错误：\n"
            + "\n".join(f"- {e}" for e in val_errors[:40])
            + "\n\n请严格对照下方原词条原文，修复上述错误（尤其是逐字引文必须是原文连续一字不改的子串、实体 key 必须存在于全局名录或用 `entity` 操作创建），"
            + "然后直接输出修复后的完整 JSON 对象 `{\"batch_id\": \"" + batch_id + "\", \"ops\": [...]}`。\n\n"
            + "【当前 ops 列表】\n"
            + json.dumps(ops, ensure_ascii=False)
            + "\n\n【本批原词条原文】\n"
            + batch_corpus
        )
        res2, meta2 = call_llm_json(
            model=model,
            provider=provider,
            system=STEP2_SYSTEM,
            prompt=fix_prompt,
            wall_timeout=360.0,
            label=f"step2_{batch_id}_fix{retry_idx}",
        )
        ops = list(res2.get("ops") or [])
        val_errors = validate_batch_ops(skeleton, ops, dict_entries, entry_blobs, scratch_db)
        retry_logs.append({"retry": retry_idx, "remaining_errors": len(val_errors), "meta": meta2})

    dropped_ops: list[dict[str, Any]] = []
    if val_errors:
        # Filter out only the stubborn failing ops so valid ops still materialize cleanly
        bad_indices: set[int] = set()
        for err in val_errors:
            if err.startswith("ops["):
                end_b = err.find("]")
                if end_b > 4 and err[4:end_b].isdigit():
                    bad_indices.add(int(err[4:end_b]))
        if bad_indices:
            kept: list[dict[str, Any]] = []
            for idx, op in enumerate(ops):
                if idx in bad_indices:
                    dropped_ops.append({"index": idx, "op": op})
                else:
                    kept.append(op)
            ops = kept
            val_errors = validate_batch_ops(skeleton, ops, dict_entries, entry_blobs, scratch_db)

    total_sec = round(time.monotonic() - t0, 2)
    record = {
        "batch_id": batch_id,
        "entry_ids": entry_ids,
        "ops": ops,
        "dropped_invalid_ops": dropped_ops,
        "remaining_validation_errors": val_errors,
        "meta": meta,
        "retry_logs": retry_logs,
        "total_elapsed_sec": total_sec,
    }
    cache_path.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
    _log(
        f"[Step 2] {batch_id} 完成 ({total_sec}s): 有效 ops={len(ops)}, "
        f"重试={len(retry_logs)}, 丢弃非法={len(dropped_ops)}, 剩余错误={len(val_errors)}"
    )
    return record


def materialize_batches(
    *,
    batches: list[tuple[str, list[int]]],
    skeleton: dict[str, Any],
    batch_records: dict[str, dict[str, Any]],
    dict_entries: dict[int, dict[str, Any]],
    entry_blobs: dict[int, str],
    out_db: Path,
) -> tuple[dict[str, Any], list[str]]:
    mat = RouteAMaterializer(out_db, dict_entries, entry_blobs)
    mat.apply_skeleton(skeleton)
    mat_errors: list[str] = []

    # Pass 1: all entity ops across all batches (so cross-batch newly declared entities/offices resolve cleanly)
    for bid, _ in batches:
        ops = batch_records[bid].get("ops") or []
        for idx, item in enumerate(ops):
            if isinstance(item, dict) and str(item.get("op") or "").strip() == "entity":
                try:
                    mat.apply_op(item, op_label=f"{bid}.ops[{idx}]")
                except Exception as exc:
                    mat_errors.append(str(exc))

    # Pass 2: all non-entity ops
    for bid, _ in batches:
        ops = batch_records[bid].get("ops") or []
        for idx, item in enumerate(ops):
            if isinstance(item, dict) and str(item.get("op") or "").strip() == "entity":
                continue
            try:
                mat.apply_op(item, op_label=f"{bid}.ops[{idx}]")
            except Exception as exc:
                mat_errors.append(str(exc))

    stats = mat.finalize()
    return stats, mat_errors


def _select_affected_batches(
    batches: list[tuple[str, list[int]]],
    report: dict[str, Any],
    skeleton: dict[str, Any],
    batch_records: dict[str, dict[str, Any]],
) -> tuple[list[str], list[int]]:
    """Find batches most relevant to the current verification diagnostics (general heuristic, max 6 batches)."""
    title_to_key = {str(e["title"]): str(e["key"]) for e in (skeleton.get("entities") or [])}
    error_text = "\n".join(
        [e.get("message", "") + " " + e.get("hub", "") for e in report.get("unique_r_errors", [])]
        + list(report.get("snapshot_anomalies", []))
        + [f"{r[1]} {r[2]}" for r in report.get("unresolved_times", [])]
    )
    hit_keys: set[str] = set()
    for title, key in title_to_key.items():
        if title and title in error_text:
            hit_keys.add(key)
    missing_set = set(report.get("missing_entries") or [])

    scores: list[tuple[int, str]] = []
    for bid, eids in batches:
        sc = 0
        if missing_set & set(eids):
            sc += 50
        ops_str = json.dumps(batch_records[bid].get("ops") or [], ensure_ascii=False)
        for k in hit_keys:
            if f'"{k}"' in ops_str:
                sc += 5
        if sc > 0:
            scores.append((sc, bid))
    scores.sort(key=lambda x: (-x[0], x[1]))
    chosen_bids = [bid for _, bid in scores[:6]]
    if not chosen_bids:
        # Semantic read-back audit when mechanical score==0: include all batches (up to 6) so auditor can inspect full cluster
        chosen_bids = [bid for bid, _ in batches[:6]]

    batch_map = dict(batches)
    relevant_eids: list[int] = []
    seen_e: set[int] = set()
    for bid in chosen_bids:
        for eid in batch_map[bid]:
            if eid not in seen_e:
                seen_e.add(eid)
                relevant_eids.append(eid)
    return chosen_bids, relevant_eids


def _apply_patch_to_ops(orig_ops: list[dict[str, Any]], patch: dict[str, Any]) -> list[dict[str, Any]]:
    delete_set = {int(i) for i in (patch.get("delete_indices") or []) if isinstance(i, int) or str(i).isdigit()}
    replace_map: dict[int, dict[str, Any]] = {}
    for rep in patch.get("replace_ops") or []:
        if isinstance(rep, dict) and "index" in rep and isinstance(rep.get("op"), dict):
            replace_map[int(rep["index"])] = rep["op"]
    new_ops: list[dict[str, Any]] = []
    for idx, op in enumerate(orig_ops):
        if idx in delete_set:
            continue
        if idx in replace_map:
            new_ops.append(replace_map[idx])
        else:
            new_ops.append(copy.deepcopy(op))
    for app in patch.get("append_ops") or []:
        if isinstance(app, dict):
            new_ops.append(app)
    return new_ops


def _score_report(rep: dict[str, Any], mat_errors_count: int = 0) -> int:
    return (
        mat_errors_count * 10
        + len(rep.get("unique_r_errors", [])) * 10
        + len(rep.get("snapshot_anomalies", [])) * 8
        + len(rep.get("missing_entries", [])) * 10
        + len(rep.get("unresolved_times", [])) * 5
        + len(rep.get("duplicate_titles", [])) * 10
        + int(rep.get("total_geom_errors", 0)) * 5
        + len(rep.get("fk_violations", [])) * 20
    )


def run_step3_closed_loop(
    *,
    batches: list[tuple[str, list[int]]],
    target_entry_ids: list[int],
    skeleton: dict[str, Any],
    batch_records: dict[str, dict[str, Any]],
    dict_entries: dict[int, dict[str, Any]],
    entry_blobs: dict[int, str],
    model: str,
    provider: str,
    out_dir: Path,
    max_repair_rounds: int = 2,
    min_audit_rounds: int = 1,
) -> tuple[Path, list[dict[str, Any]], dict[str, Any]]:
    entities_json, _ = _compact_skeleton_for_batch(skeleton)
    current_batches = copy.deepcopy(batch_records)
    batch_map = dict(batches)
    rounds_history: list[dict[str, Any]] = []
    best_db: Path | None = None
    best_score = 10**9
    best_report: dict[str, Any] = {}

    for rnd in range(0, max_repair_rounds + 1):
        round_db = out_dir / f"final_round{rnd}.db"
        verify_dir = out_dir / f"verify_round{rnd}"
        verify_dir.mkdir(parents=True, exist_ok=True)
        _log(f"[Step 3 · Round {rnd}] 物化全库 -> {round_db.name} ...")
        mat_stats, mat_errors = materialize_batches(
            batches=batches,
            skeleton=skeleton,
            batch_records=current_batches,
            dict_entries=dict_entries,
            entry_blobs=entry_blobs,
            out_db=round_db,
        )
        _log(f"[Step 3 · Round {rnd}] 运行真实系统体检（payload + 12时代截面 + 自动枢纽 R1–R16 + 几何审计）...")
        report = run_full_verification(round_db, target_entry_ids, verify_dir)
        score = _score_report(report, len(mat_errors))
        _log(
            f"[Step 3 · Round {rnd}] 体检结果: "
            f"物化错={len(mat_errors)}, 覆盖={report['covered_entries']}/{len(target_entry_ids)}, 缺失={len(report['missing_entries'])}, "
            f"重名={len(report['duplicate_titles'])}, 未解析时间={len(report['unresolved_times'])}, "
            f"R1-R16硬错={len(report['unique_r_errors'])}, 通用时序异常={len(report['snapshot_anomalies'])}, "
            f"几何错={report['total_geom_errors']}, 综合扣分={score}"
        )
        rounds_history.append({
            "round": rnd,
            "db_path": str(round_db),
            "mat_stats": mat_stats,
            "mat_errors": mat_errors,
            "score": score,
            "summary": {
                "covered_entries": report["covered_entries"],
                "missing_entries": report["missing_entries"],
                "duplicate_titles": report["duplicate_titles"],
                "unresolved_times_count": len(report["unresolved_times"]),
                "unique_r_errors_count": len(report["unique_r_errors"]),
                "snapshot_anomalies_count": len(report["snapshot_anomalies"]),
                "total_geom_errors": report["total_geom_errors"],
                "unique_r_errors": report["unique_r_errors"],
                "snapshot_anomalies": report["snapshot_anomalies"],
                "table_counts": report["table_counts"],
                "entity_types": report["entity_types"],
                "rel_types": report["rel_types"],
            },
        })
        if score <= best_score:
            best_score = score
            best_db = round_db
            best_report = report

        if score == 0 and rnd >= min_audit_rounds:
            _log(f"[Step 3 · Round {rnd}] 已完成语义回读审校且零硬错，结束闭环！")
            break
        if rnd >= max_repair_rounds:
            _log(f"[Step 3 · Round {rnd}] 已达到最大修复轮数 ({max_repair_rounds})，结束闭环。")
            break

        # Build semantic read-back audit + targeted repair prompt
        if score == 0:
            affected_bids = [bid for bid, _ in batches[:6]]
            relevant_eids = [eid for bid in affected_bids for eid in batch_map[bid]]
            _log(f"[Step 3 · Round {rnd} -> {rnd+1}] 触发强制语义回读审校（将渲染出的历年层级树与逐机构台账回显给 {model} 对照原文查错）...")
        else:
            affected_bids, relevant_eids = _select_affected_batches(batches, report, skeleton, current_batches)
            _log(f"[Step 3 · Round {rnd} -> {rnd+1}] 调用 {model} 靶向审校与修复批次: {affected_bids} (涉及 {len(relevant_eids)} 条原文)...")
        affected_payload = {
            bid: [{"index": idx, "op": op} for idx, op in enumerate(current_batches[bid].get("ops") or [])]
            for bid in affected_bids
        }
        diag_text = format_diagnostics_for_llm(report, db_path=round_db)
        rel_corpus = format_corpus_entries(relevant_eids, dict_entries)
        repair_prompt = _render(
            STEP3_REPAIR_PROMPT,
            entities_json=entities_json,
            diagnostics_text=diag_text,
            affected_batches_json=json.dumps(affected_payload, ensure_ascii=False),
            relevant_corpus=rel_corpus,
        )
        patch_resp, patch_meta = call_llm_json(
            model=model,
            provider=provider,
            system=STEP3_SYSTEM,
            prompt=repair_prompt,
            wall_timeout=420.0,
            label=f"step3_audit_r{rnd+1}",
        )
        (out_dir / f"repair_round{rnd+1}.json").write_text(
            json.dumps({"response": patch_resp, "meta": patch_meta}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        _log(f"[Step 3 · Round {rnd+1}] 审校诊断: {patch_resp.get('diagnosis_summary', '(无)')}")
        if patch_resp.get("all_verified_ok") and not (patch_resp.get("batch_patches") or []):
            _log(f"[Step 3 · Round {rnd+1}] 审校官确认历年层级与史实已核对无误，结束闭环。")
            break

        # Apply and validate each patched batch; revert any batch whose patch breaks schema/quotes
        applied_count = 0
        patch_dir = out_dir / f"batches_round{rnd+1}"
        patch_dir.mkdir(parents=True, exist_ok=True)
        for bp in patch_resp.get("batch_patches") or []:
            bid = str(bp.get("batch_id") or "")
            if bid not in current_batches:
                continue
            cand_ops = _apply_patch_to_ops(current_batches[bid].get("ops") or [], bp)
            scratch_db = patch_dir / f"_dryrun_{bid}.db"
            val_errs = validate_batch_ops(skeleton, cand_ops, dict_entries, entry_blobs, scratch_db)
            if val_errs:
                _log(f"[Step 3 · Round {rnd+1}] {bid} 补丁出现 {len(val_errs)} 条入库错误，自动回修补丁...")
                fix_p = (
                    f"你在修复 `{bid}` 时产生的补丁有以下入库校验错误：\n"
                    + "\n".join(f"- {e}" for e in val_errs[:30])
                    + "\n请严格对照原文修正后输出完整 `{\"batch_id\": \"" + bid + "\", \"ops\": [...]}`。\n\n"
                    + "【待修正 ops】\n" + json.dumps(cand_ops, ensure_ascii=False)
                    + "\n\n【本批原词条原文】\n" + format_corpus_entries(batch_map[bid], dict_entries)
                )
                try:
                    fix_resp, _ = call_llm_json(
                        model=model,
                        provider=provider,
                        system=STEP2_SYSTEM,
                        prompt=fix_p,
                        wall_timeout=300.0,
                        label=f"step3_patchfix_{bid}_r{rnd+1}",
                    )
                    cand_ops2 = list(fix_resp.get("ops") or [])
                    val_errs2 = validate_batch_ops(skeleton, cand_ops2, dict_entries, entry_blobs, scratch_db)
                    if not val_errs2:
                        cand_ops = cand_ops2
                        val_errs = []
                except Exception as exc:
                    _log(f"[Step 3 · Round {rnd+1}] {bid} 补丁回修异常: {exc}")
            if not val_errs:
                current_batches[bid]["ops"] = cand_ops
                (patch_dir / f"{bid}.json").write_text(
                    json.dumps(current_batches[bid], ensure_ascii=False, indent=2), encoding="utf-8"
                )
                applied_count += 1
                _log(f"[Step 3 · Round {rnd+1}] {bid} 补丁校验通过并生效 (ops={len(cand_ops)})")
            else:
                _log(f"[Step 3 · Round {rnd+1}] {bid} 补丁仍含 {len(val_errs)} 条校验错误，保留该批上一轮版本")

        rounds_history[-1]["repair_applied_batches"] = applied_count
        if applied_count == 0:
            _log(f"[Step 3 · Round {rnd+1}] 无有效补丁可应用，提前终止修复循环。")
            break

    assert best_db is not None
    final_db = out_dir / "final.db"
    shutil.copy2(best_db, final_db)
    return final_db, rounds_history, best_report


def main() -> int:
    ap = argparse.ArgumentParser(description="Route A 3-step closed-loop extraction")
    ap.add_argument("--provider", default="auto", choices=["auto", "deepseek", "sub2api", "openai"])
    ap.add_argument("--model", default="deepseek-chat", help="LLM model name (e.g. deepseek-chat, deepseek-reasoner, gpt-6-sol)")
    ap.add_argument("--subset", default="mini20", choices=["mini20", "all97"], help="Entry subset to run")
    ap.add_argument("--out-dir", type=Path, default=None, help="Output directory")
    ap.add_argument("--workers", type=int, default=1, help="Parallel batch workers for Step 2 (1 = sequential handoff with prior events)")
    ap.add_argument("--max-repair-rounds", type=int, default=2, help="Max Step 3 closed-loop repair rounds")
    ap.add_argument("--min-audit-rounds", type=int, default=1, help="Minimum mandatory semantic read-back audit rounds")
    ap.add_argument("--force-step1", action="store_true", help="Ignore Step 1 cache")
    ap.add_argument("--force-step2", action="store_true", help="Ignore Step 2 batch caches")
    args = ap.parse_args()

    batches = SANSI_MINI20_BATCHES if args.subset == "mini20" else SANSI_97_BATCHES
    target_entry_ids = [eid for _, ids in batches for eid in ids]
    out_dir: Path = (
        args.out_dir
        if args.out_dir is not None
        else REPO_ROOT / f"output/v6_route_a/sansi_{args.subset}_{args.model.replace('/', '_')}"
    ).resolve()
    batches_dir = out_dir / "batches"
    batches_dir.mkdir(parents=True, exist_ok=True)
    run_t0 = time.monotonic()

    _log(
        f"=== Route A 启动 | subset={args.subset} ({len(target_entry_ids)}条) | "
        f"provider={args.provider} | model={args.model} | workers={args.workers} | out={out_dir} ==="
    )
    dict_entries, entry_blobs = load_dict_blobs(DICT_DB_PATH)
    missing_from_dict = [eid for eid in target_entry_ids if eid not in dict_entries]
    if missing_from_dict:
        raise RuntimeError(f"目标词条在辞典库缺失: {missing_from_dict}")

    # Step 1
    skel, step1_meta = run_step1_skeleton(
        model=args.model,
        provider=args.provider,
        entry_ids=target_entry_ids,
        out_dir=out_dir,
        dict_entries=dict_entries,
        force=args.force_step1,
    )

    # Step 2
    entities_json, chronology_text = _compact_skeleton_for_batch(skel)
    step2_t0 = time.monotonic()
    batch_records: dict[str, dict[str, Any]] = {}
    if args.workers <= 1:
        _log(f"[Step 2] 开始串行交接执行 {len(batches)} 个专题批次（携带前序已落库事件摘要防打架）...")
        completed_order: list[str] = []
        for bid, eids in batches:
            prior_text = _summarize_prior_events(batch_records, completed_order)
            batch_records[bid] = _run_one_batch(
                batch_id=bid,
                entry_ids=eids,
                skeleton=skel,
                entities_json=entities_json,
                chronology_text=chronology_text,
                prior_events_text=prior_text,
                dict_entries=dict_entries,
                entry_blobs=entry_blobs,
                model=args.model,
                provider=args.provider,
                batches_dir=batches_dir,
                force=args.force_step2,
            )
            completed_order.append(bid)
    else:
        _log(f"[Step 2] 开始并行执行 {len(batches)} 个专题批次（并发={args.workers}）...")
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            futs = {
                pool.submit(
                    _run_one_batch,
                    batch_id=bid,
                    entry_ids=eids,
                    skeleton=skel,
                    entities_json=entities_json,
                    chronology_text=chronology_text,
                    prior_events_text="（并行批次模式）",
                    dict_entries=dict_entries,
                    entry_blobs=entry_blobs,
                    model=args.model,
                    provider=args.provider,
                    batches_dir=batches_dir,
                    force=args.force_step2,
                ): bid
                for bid, eids in batches
            }
            for fut in as_completed(futs):
                bid = futs[fut]
                batch_records[bid] = fut.result()
    step2_sec = round(time.monotonic() - step2_t0, 2)
    total_ops = sum(len(r.get("ops") or []) for r in batch_records.values())
    _log(f"[Step 2] 全部 {len(batches)} 批完成！总耗时 {step2_sec}s，共生成有效 ops={total_ops}")

    # Step 3
    final_db, rounds_history, best_report = run_step3_closed_loop(
        batches=batches,
        target_entry_ids=target_entry_ids,
        skeleton=skel,
        batch_records=batch_records,
        dict_entries=dict_entries,
        entry_blobs=entry_blobs,
        model=args.model,
        provider=args.provider,
        out_dir=out_dir,
        max_repair_rounds=args.max_repair_rounds,
        min_audit_rounds=args.min_audit_rounds,
    )

    # Comparison vs Gold DB
    gold_cmp = compare_with_gold(best_report, final_db, GOLD_DB)
    total_wall = round(time.monotonic() - run_t0, 2)
    full_report = {
        "subset": args.subset,
        "target_entry_ids": target_entry_ids,
        "provider": args.provider,
        "model": args.model,
        "total_wall_sec": total_wall,
        "step1_meta": step1_meta,
        "step2_elapsed_sec": step2_sec,
        "step2_batches": {
            bid: {
                "ops_count": len(rec.get("ops") or []),
                "dropped_count": len(rec.get("dropped_invalid_ops") or []),
                "retries": len(rec.get("retry_logs") or []),
                "elapsed_sec": rec.get("total_elapsed_sec"),
            }
            for bid, rec in sorted(batch_records.items())
        },
        "rounds_history": rounds_history,
        "final_db": str(final_db),
        "gold_comparison": gold_cmp,
    }
    report_path = out_dir / "report.json"
    report_path.write_text(json.dumps(full_report, ensure_ascii=False, indent=2), encoding="utf-8")
    _log(f"=== Route A 全流程结束 ({total_wall}s) | final_db={final_db} | report={report_path} ===")
    print(json.dumps(gold_cmp, ensure_ascii=False, indent=2), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
