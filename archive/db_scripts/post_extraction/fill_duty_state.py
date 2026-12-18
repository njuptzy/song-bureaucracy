#!/usr/bin/env python3
"""使用 GPT-5.6-sol 批量判定机构时间点的 duty_state 与 duty_holder，并支持在线备份后安全回填主库。

阶段 1（--judge）：只读主库与辞典库，产出 JSON 判定文件（含逐字引文校验）。
阶段 2（--apply --backup <path>）：在线一致性备份主库后，在事务内回填 Timepoints.duty_state 与
TimepointFacts(fact_type='duty_holder')，并校验全部定法约束与 SQLite 完整性。
"""

from __future__ import annotations

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import closing
import json
import os
import re
import sqlite3
import sys
import threading
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
TOOLS_DIR = REPO_ROOT / "tools" / "post_extraction"
sys.path.insert(0, str(TOOLS_DIR))
sys.path.insert(0, str(REPO_ROOT / "vis" / "backend"))

import change_taxonomy as CT  # noqa: E402
from evidence_review import _citation_entry_title  # noqa: E402

DEFAULT_ENTRIES_DB = Path(
    "/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_entries_ch1t12.db"
)
DEFAULT_DICT_DB = Path(
    "/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_dictionary_ch1t12.db"
)
DICT_TABLE = "chapter1t12"
VALID_DUTY_STATES = {"none", "full", "residual", "added", None}

_PAGE_RE = re.compile(r"第\s*(\d+)\s*页")
_EMPTY_DUTY_CONTENT_RE = re.compile(
    r"无职事|无所掌|名存|空存|空架|有名无实|虚设|实废|无实职|职事归|事归|归.+掌|分隶|不治事|无事可掌"
)

SYSTEM_PROMPT = """你是宋代制度史研究者，正在为《宋代官制辞典》的机构时间点核定职事状态（duty_state）与实际承担方（duty_holder）。
请严格仅依据提供的辞典原文与记录摘要判断，不要编造原文未载的内容。

【duty_state 唯一允许取值】
- "full"：机构实际履职，所记职掌代表该时期的全部/主要职事（含“元丰正名举职”“专掌某事”“重建始振举其职事”）。
- "residual"：名存实废但仍有少量残余职事（如“职事多归某处，仅掌某某”“止掌……”）。
- "none"：名存实废、完全无职事（如“空存其名”“名存实废”“无职事”“无所掌”“虚设”“仅存官印而事废”）。
- "added"：原文明确只写新增/兼增了一项职掌，且不能确定这就是该机构全部职事（推算时叠在前值上）。
- null：该时间点原文根本没谈此时本机构的职事状况，或机构在该时间点已罢废结束（“罢某司，以其事归某处”属罢废而非名存实废，duty_state 应为 null）。

【关键边界】
1. “无”("none")与“空”(null)严格区分：只有原文明说无职事/空存其名才填 "none"；只是未载职掌或记录稀少填 null。
2. 机构已罢废（lifecycle_effect = deactivate）时，不填 "none" 或 "residual"，填 null。
3. 仅当 duty_state 为 "none" 或 "residual" 且原文明载职事归何机构承担时，才在 duty_holders 中列出承担方；原文未载去向时 duty_holders 为空数组 []。
4. 若 duty_state 为 "full" / "residual" / "added" 且该时间点当前没有真实职掌内容，请在 duty_content 中给出简明职掌要点（来自原文），否则可为 null。
5. 若信息不足以确定具体取值，请将 duty_state 设为 null 并在 uncertain 中说明。

【输出格式】
只输出一个合法 JSON 对象（字符串内部半角英文双引号必须转义为 \\"）：
{
  "duty_state": "none" | "full" | "residual" | "added" | null,
  "duty_content": "若为 full/residual/added 且库内缺 duty 行时可补的简明职掌，否则 null",
  "duty_holders": [
    {"holder_name": "实际承担机构名", "content": "承担的具体事务", "quote": "逐字原文短句"}
  ],
  "reason": "简明判断依据",
  "uncertain": null 或 "待核说明",
  "quote": {"entry": "辞典词条名", "page": "页码字符串", "text": "支撑判断的逐字原文片段"}
}"""


def load_dictionary_index(dict_db: Path) -> dict[str, list[tuple[str, str, str]]]:
    index: dict[str, list[tuple[str, str, str]]] = {}
    with closing(sqlite3.connect(f"file:{dict_db.resolve()}?mode=ro", uri=True)) as conn:
        for title, page, text, fields in conn.execute(
            f'SELECT title, page, text, fields FROM "{DICT_TABLE}"'
        ):
            key = (title or "").strip()
            if key:
                index.setdefault(key, []).append((str(page or "").strip(), text or "", fields or ""))
    return index


def format_dict_entries(dict_index: dict, titles_pages: list[tuple[str, str | None]], max_chars: int = 6500) -> str:
    seen: set[tuple[str, str]] = set()
    chunks: list[str] = []
    total = 0
    for raw_title, page in titles_pages:
        title = (raw_title or "").strip("《》「」\"' ")
        rows = dict_index.get(title)
        if not rows:
            continue
        matched = [r for r in rows if page and r[0] == str(page)] or rows[:2]
        for pg, text, fields in matched:
            if (title, pg) in seen:
                continue
            seen.add((title, pg))
            parts = [f"《{title}》（第{pg}页）{text}"]
            if fields:
                try:
                    for k, v in json.loads(fields).items():
                        if v:
                            parts.append(f"【{k}】{v}")
                except Exception:
                    pass
            block = "\n".join(parts)
            if total + len(block) > max_chars and chunks:
                break
            chunks.append(block)
            total += len(block)
    return "\n\n".join(chunks) if chunks else "（辞典中未检出对应词条全文）"


def load_candidates(entries_db: Path) -> list[dict]:
    with closing(sqlite3.connect(f"file:{entries_db.resolve()}?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        tp_ids = [
            int(r[0]) for r in db.execute("""
                SELECT DISTINCT t.id FROM Timepoints t
                JOIN Entities e ON e.id = t.entity_id
                LEFT JOIN TimepointFacts f ON f.timepoint_id = t.id AND f.fact_type = 'duty'
                LEFT JOIN Citations c ON c.target_table = 'Timepoints' AND c.target_id = t.id
                WHERE e.type = '机构' AND t.duty_state IS NULL
                  AND (
                    f.id IS NOT NULL
                    OR COALESCE(t.change_type, '') LIKE '%名存实废%'
                    OR COALESCE(t.change_type, '') LIKE '%职掌扩大%'
                    OR COALESCE(t.change_type, '') LIKE '%职掌收窄%'
                    OR COALESCE(t.event, '') GLOB '*名存*' OR COALESCE(t.event, '') GLOB '*空存*'
                    OR COALESCE(t.event, '') GLOB '*无职事*' OR COALESCE(t.event, '') GLOB '*虚设*'
                    OR COALESCE(t.event, '') GLOB '*实废*' OR COALESCE(t.event, '') GLOB '*举职*'
                    OR COALESCE(c.quotation, '') GLOB '*名存*' OR COALESCE(c.quotation, '') GLOB '*空存*'
                    OR COALESCE(c.quotation, '') GLOB '*无职事*' OR COALESCE(c.quotation, '') GLOB '*虚设*'
                    OR COALESCE(c.quotation, '') GLOB '*实废*' OR COALESCE(c.quotation, '') GLOB '*举职*'
                  )
                ORDER BY t.id
            """)
        ]
        if not tp_ids:
            return []

        placeholders = ",".join("?" * len(tp_ids))
        facts_by_tp: dict[int, list[dict]] = {}
        for row in db.execute(f"""
            SELECT id, timepoint_id, fact_type, content, quotation
            FROM TimepointFacts
            WHERE timepoint_id IN ({placeholders})
            ORDER BY id
        """, tp_ids):
            facts_by_tp.setdefault(int(row["timepoint_id"]), []).append(dict(row))

        cites_by_tp: dict[int, list[dict]] = {}
        for row in db.execute(f"""
            SELECT target_id, citation, quotation
            FROM Citations
            WHERE target_table = 'Timepoints' AND target_id IN ({placeholders})
            ORDER BY id
        """, tp_ids):
            cites_by_tp.setdefault(int(row["target_id"]), []).append(dict(row))

        candidates = []
        for row in db.execute(f"""
            SELECT t.id, t.entity_id, e.title, t.time, t.event, t.event_type,
                   t.lifecycle_effect, t.change_group, t.change_type
            FROM Timepoints t JOIN Entities e ON e.id = t.entity_id
            WHERE t.id IN ({placeholders})
            ORDER BY t.id
        """, tp_ids):
            tid = int(row["id"])
            candidates.append({
                "id": tid,
                "entity_id": int(row["entity_id"]),
                "title": row["title"] or "",
                "time": row["time"] or "",
                "event": row["event"] or "",
                "event_type": row["event_type"] or "",
                "lifecycle_effect": row["lifecycle_effect"] or "",
                "change_type": row["change_type"] or "",
                "facts": facts_by_tp.get(tid, []),
                "citations": cites_by_tp.get(tid, []),
            })
    return candidates


def parse_json_response(raw: str) -> dict:
    text = (raw or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    m = re.search(r"\{.*\}", text, flags=re.S)
    if not m:
        raise ValueError("回复中未找到 JSON")
    return json.loads(m.group(0))


def verify_quote(quote: dict | None, dict_index: dict) -> bool:
    if not isinstance(quote, dict) or not (quote.get("text") or "").strip():
        return False
    entry = (quote.get("entry") or "").strip("《》「」 ")
    rows = dict_index.get(entry)
    if not rows:
        return False
    page = str(quote.get("page") or "").strip()
    matched = [r for r in rows if page and r[0] == page] or rows
    body = []
    for _, text, fields in matched:
        body.append(text)
        if fields:
            try:
                body.extend(str(v) for v in json.loads(fields).values())
            except Exception:
                pass
    return CT.normalize_quote_text(quote["text"]) in CT.normalize_quote_text("".join(body))


def judge_candidates(
    entries_db: Path,
    dict_db: Path,
    output_json: Path,
    *,
    workers: int = 5,
    model: str | None = None,
) -> dict:
    import rejudge_event_types as R

    api_key = R.read_env_key("SUB2API_API_KEY")
    if not api_key:
        raise SystemExit("缺少 SUB2API_API_KEY")
    api_url = R.DEFAULT_URL
    use_model = model or R.DEFAULT_MODEL

    results: dict[str, dict] = {}
    if output_json.exists():
        results = json.loads(output_json.read_text(encoding="utf-8"))

    candidates = load_candidates(entries_db)
    dict_index = load_dictionary_index(dict_db)
    todo = [c for c in candidates if str(c["id"]) not in results]

    print(f"[duty_state 判定] 候选={len(candidates)}，已有={len(results)}，本次待跑={len(todo)}，并发={workers}", flush=True)
    if not todo:
        return results

    lock = threading.Lock()
    ok = err = 0
    started = time.time()

    def build_messages(item: dict) -> list[dict]:
        titles_pages: list[tuple[str, str | None]] = [(item["title"], None)]
        for c in item["citations"]:
            t = _citation_entry_title(c.get("citation") or "")
            if t:
                pm = _PAGE_RE.search(c.get("citation") or "")
                titles_pages.append((t, pm.group(1) if pm else None))
        dict_text = format_dict_entries(dict_index, titles_pages)
        fact_lines = [
            f"- [{f['fact_type']}] {f['content']}（原文：{f.get('quotation') or ''}）"
            for f in item["facts"]
        ] or ["（无）"]
        cite_lines = [
            f"- [{c.get('citation') or ''}] {c.get('quotation') or ''}"
            for c in item["citations"] if c.get("quotation")
        ] or ["（无）"]
        user_msg = (
            f"【待核机构时间点】T{item['id']}\n"
            f"机构：{item['title']}｜时间：{item['time']}｜存续：{item['lifecycle_effect']}｜"
            f"原事件类型：{item['event_type']}｜规范细类：{item['change_type'] or '未标'}\n"
            f"事件摘要：{item['event']}\n"
            f"当前挂在 TimepointFacts 的职掌事实：\n" + "\n".join(fact_lines) + "\n"
            f"库内引文：\n" + "\n".join(cite_lines) + "\n\n"
            f"【辞典原文】\n{dict_text}\n\n"
            f"请严格按 JSON 格式给出该时间点的 duty_state 与 duty_holders。"
        )
        return [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": user_msg},
        ]

    def process_one(item: dict) -> tuple[dict, dict | None, str | None]:
        try:
            raw = R.call_model(build_messages(item), url=api_url, key=api_key, model=use_model, attempts=3)
            parsed = parse_json_response(raw)
            ds = parsed.get("duty_state")
            if ds not in VALID_DUTY_STATES:
                raise ValueError(f"非法 duty_state: {ds}")
            if item["lifecycle_effect"] == "deactivate":
                ds = None
            quote = parsed.get("quote") if isinstance(parsed.get("quote"), dict) else None
            q_ok = verify_quote(quote, dict_index) if quote else False
            holders = []
            if ds in ("none", "residual"):
                for h in parsed.get("duty_holders") or []:
                    if isinstance(h, dict) and (h.get("holder_name") or h.get("content")):
                        holders.append({
                            "holder_name": str(h.get("holder_name") or "").strip(),
                            "content": str(h.get("content") or "").strip(),
                            "quote": str(h.get("quote") or "").strip(),
                        })
            record = {
                "id": item["id"],
                "title": item["title"],
                "time": item["time"],
                "duty_state": ds,
                "duty_content": str(parsed.get("duty_content") or "").strip() or None,
                "duty_holders": holders,
                "reason": str(parsed.get("reason") or "").strip(),
                "uncertain": parsed.get("uncertain"),
                "quote": quote,
                "quote_verified": q_ok,
            }
            return item, record, None
        except Exception as exc:
            return item, None, str(exc)

    def save_now() -> None:
        output_json.parent.mkdir(parents=True, exist_ok=True)
        tmp = output_json.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, output_json)

    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = [pool.submit(process_one, item) for item in todo]
        for fut in as_completed(futs):
            item, rec, e = fut.result()
            with lock:
                if e or rec is None:
                    err += 1
                    print(f"[失败] T{item['id']}: {e}", flush=True)
                else:
                    ok += 1
                    results[str(item["id"])] = rec
                done = ok + err
                if done % 10 == 0 or done == len(todo):
                    save_now()
                    rate = done / max(0.1, time.time() - started)
                    print(f"[进度] {done}/{len(todo)}（成功 {ok}，失败 {err}，{rate:.2f} 条/秒）", flush=True)

    return results


def online_backup(src_db: Path, backup_path: Path) -> None:
    backup_path.parent.mkdir(parents=True, exist_ok=True)
    if backup_path.exists():
        raise FileExistsError(f"备份已存在：{backup_path}")
    with closing(sqlite3.connect(f"file:{src_db.resolve()}?mode=ro", uri=True)) as src, \
         closing(sqlite3.connect(str(backup_path))) as dst:
        src.backup(dst)


def apply_judgments(
    entries_db: Path,
    judgments_json: Path,
    *,
    backup_path: Path | None = None,
    dry_run: bool = False,
) -> dict:
    entries_db = entries_db.resolve(strict=True)
    judgments: dict[str, dict] = json.loads(judgments_json.read_text(encoding="utf-8"))

    if not dry_run:
        if backup_path is None:
            raise ValueError("正式写库必须提供 --backup")
        online_backup(entries_db, backup_path)

    conn_uri = f"file:{entries_db}?mode=ro" if dry_run else str(entries_db)
    stats = Counter()

    with closing(sqlite3.connect(conn_uri, uri=dry_run)) as db:
        db.row_factory = sqlite3.Row
        if not dry_run:
            db.execute("PRAGMA foreign_keys = ON")

        org_id_by_title = {
            r["title"]: int(r["id"])
            for r in db.execute("SELECT id, title FROM Entities WHERE type='机构'")
        }

        tp_updates: list[tuple[str, int]] = []
        delete_pseudo_duty_ids: list[int] = []
        insert_duties: list[tuple[int, str, str]] = []
        insert_holders: list[tuple[int, str, int | None, str]] = []

        for tid_str, rec in sorted(judgments.items(), key=lambda kv: int(kv[0])):
            tid = int(tid_str)
            ds = rec.get("duty_state")
            if ds is None:
                stats["skipped_null"] += 1
                continue
            if rec.get("uncertain"):
                stats["skipped_uncertain"] += 1
                continue

            tp = db.execute(
                "SELECT t.id, t.duty_state, t.lifecycle_effect, e.type FROM Timepoints t JOIN Entities e ON e.id=t.entity_id WHERE t.id=?",
                (tid,),
            ).fetchone()
            if not tp or tp["type"] != "机构" or tp["duty_state"] is not None or tp["lifecycle_effect"] == "deactivate":
                stats["skipped_ineligible"] += 1
                continue

            existing_duties = db.execute(
                "SELECT id, content, quotation FROM TimepointFacts WHERE timepoint_id=? AND fact_type='duty'",
                (tid,),
            ).fetchall()
            existing_holders = {
                (r["content"], r["ref_entity_id"])
                for r in db.execute(
                    "SELECT content, ref_entity_id FROM TimepointFacts WHERE timepoint_id=? AND fact_type='duty_holder'",
                    (tid,),
                )
            }
            quote_text = (rec.get("quote") or {}).get("text") or ""

            if ds == "none":
                # 约束：duty_state='none' 时不挂 duty；仅当现有 duty 全部是空壳/无职事描述时清理，否则跳过留待人工
                if existing_duties:
                    if all(_EMPTY_DUTY_CONTENT_RE.search(f["content"] or "") for f in existing_duties):
                        delete_pseudo_duty_ids.extend(int(f["id"]) for f in existing_duties)
                    else:
                        stats["skipped_none_with_real_duty"] += 1
                        continue
                tp_updates.append(("none", tid))
                stats["applied_none"] += 1
            elif ds in ("full", "residual", "added"):
                # 约束：至少挂一行 duty
                if not existing_duties:
                    duty_content = (rec.get("duty_content") or "").strip()
                    if duty_content and quote_text:
                        insert_duties.append((tid, duty_content, quote_text))
                    else:
                        stats[f"skipped_{ds}_no_duty_fact"] += 1
                        continue
                tp_updates.append((ds, tid))
                stats[f"applied_{ds}"] += 1

            if ds in ("none", "residual"):
                for h in rec.get("duty_holders") or []:
                    h_name = (h.get("holder_name") or "").strip()
                    h_content = (h.get("content") or "").strip() or f"承担原职事（{h_name}）"
                    h_quote = (h.get("quote") or "").strip() or quote_text
                    if not h_quote:
                        continue
                    ref_id = org_id_by_title.get(h_name)
                    if (h_content, ref_id) not in existing_holders:
                        insert_holders.append((tid, h_content, ref_id, h_quote))
                        existing_holders.add((h_content, ref_id))
                        stats["inserted_duty_holder"] += 1

        integrity_ok = "dry_run"
        fk_violations = 0
        if not dry_run:
            with db:
                if delete_pseudo_duty_ids:
                    db.executemany("DELETE FROM TimepointFacts WHERE id=?", [(i,) for i in delete_pseudo_duty_ids])
                if insert_duties:
                    db.executemany(
                        "INSERT INTO TimepointFacts (timepoint_id, fact_type, content, quotation) VALUES (?, 'duty', ?, ?)",
                        insert_duties,
                    )
                if tp_updates:
                    db.executemany("UPDATE Timepoints SET duty_state=? WHERE id=?", tp_updates)
                if insert_holders:
                    db.executemany(
                        "INSERT INTO TimepointFacts (timepoint_id, fact_type, content, ref_entity_id, quotation) VALUES (?, 'duty_holder', ?, ?, ?)",
                        insert_holders,
                    )
            integrity_ok = db.execute("PRAGMA integrity_check").fetchone()[0]
            fk_violations = len(db.execute("PRAGMA foreign_key_check").fetchall())
            if integrity_ok != "ok" or fk_violations != 0:
                raise RuntimeError(f"完整性校验失败: integrity={integrity_ok}, fk={fk_violations}")

    return {
        "dry_run": dry_run,
        "updated_duty_states": len(tp_updates),
        "deleted_pseudo_duties": len(delete_pseudo_duty_ids),
        "inserted_duties": len(insert_duties),
        "inserted_duty_holders": len(insert_holders),
        "integrity_check": integrity_ok,
        "foreign_key_violations": fk_violations,
        "stats": dict(sorted(stats.items())),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--entries-db", type=Path, default=DEFAULT_ENTRIES_DB)
    parser.add_argument("--dictionary-db", type=Path, default=DEFAULT_DICT_DB)
    parser.add_argument("--judgments", type=Path, required=True)
    parser.add_argument("--judge", action="store_true")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--backup", type=Path)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--workers", type=int, default=5)
    parser.add_argument("--model")
    args = parser.parse_args(argv)

    if args.judge:
        judge_candidates(args.entries_db, args.dictionary_db, args.judgments, workers=args.workers, model=args.model)
    if args.apply:
        res = apply_judgments(args.entries_db, args.judgments, backup_path=args.backup, dry_run=args.dry_run)
        print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
