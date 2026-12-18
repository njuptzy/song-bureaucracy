#!/usr/bin/env python3
"""把大模型重判的 event_type / lifecycle_effect 写回主库（2026-11-06 审定）。

口径：
- 采用 rejudge-v3 的判断；
- review/verdicts.tsv 中“错”的条目改用人工核定值；
- “疑”“需定规则”与今日人工改过的时间点保留库中现值；
- 每个时间点的依据、理由、把握、模型与是否采用写入 EventTypeJudgments 追溯表；
- 最后用 timeline_contract.migrate 同步 TimelineEvents（类型、泳道、E: 状态记录）。

用法：python3 archive/db_scripts/post_extraction/apply_event_type_rejudge.py [--db 路径] [--dry-run]
补抽新时间点（2026-11-08）：--prompt-version rejudge-v3-supp --min-timepoint-id 15877
  只写回 id 大于下限、有该版本判断的时间点，全部采用模型判断；
  已在 EventTypeJudgments 里人工核定（reviewed/kept）的不动；
  低把握（confidence=low）的保留现值，记为 kept。
"""
import argparse
import csv
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "vis/backend"))
from timeline_contract import migrate  # noqa: E402

PROMPT_VERSION = "rejudge-v3"
MASTER_DB = ROOT / "data/database/song_bureaucracy_entries_ch1t12.db"
REJUDGE_DB = ROOT / "data/database/event_type_rejudge.db"
REVIEW_DIR = ROOT / "output/event-type-rejudge/rejudge-v3"
TYPE_BY_LABEL = {
    "始置": "establish", "复置": "restore", "罢废": "abolish", "改名": "rename", "改置": "reorganize",
    "合并": "merge", "分拆": "split", "并入": "incorporate", "职能移交": "duty_transfer",
    "隶属变化": "affiliation_change", "编制变化": "staffing_change", "一般记载": "record",
}
EFFECT_BY_LABEL = {"启用": "activate", "见存": "attest", "存续": "preserve", "罢废": "deactivate", "拟议未行": "ignore"}

PROVENANCE_SCHEMA = """CREATE TABLE IF NOT EXISTS EventTypeJudgments (
  timepoint_id INTEGER PRIMARY KEY,
  event_type TEXT NOT NULL,
  lifecycle_effect TEXT NOT NULL,
  decision TEXT NOT NULL,          -- model / reviewed / kept
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  model_event_type TEXT,
  model_lifecycle_effect TEXT,
  evidence TEXT,
  evidence_verbatim INTEGER,
  reason TEXT,
  confidence TEXT,
  old_event_type TEXT,
  old_lifecycle_effect TEXT,
  review_note TEXT,
  applied_at TEXT NOT NULL
)"""


def load_reviews():
    """读取人工复核结论表（verdicts.tsv），按时间点 ID 建立映射。

    Returns:
        以时间点整数 ID 为键、TSV 行字典为值的复核映射。
    """
    reviews = {}
    with open(REVIEW_DIR / "review/verdicts.tsv", encoding="utf-8") as handle:
        for row in csv.DictReader(handle, delimiter="\t"):
            reviews[int(row["时间点id"])] = row
    return reviews


def load_manual_ids():
    """从差异清单（differences.csv）中提取当日已人工修改过的时间点 ID 集合。

    Returns:
        当日已由人工修订的时间点整数 ID 集合。
    """
    with open(REVIEW_DIR / "differences.csv", encoding="utf-8-sig") as handle:
        return {int(r["时间点id"]) for r in csv.DictReader(handle) if r["今日人工改过"] not in ("", "否", "0")}


def parse_suggestion(text):
    """将人工复核建议文本（如“始置/启用”）解析为标准事件类型与存废影响枚举。

    Args:
        text: 形如“事件类型中文名/存废状态中文名”的人工建议字符串。

    Returns:
        二元组 `(event_type, lifecycle_effect)`。
    """
    type_label, effect_label = text.split("/")
    return TYPE_BY_LABEL[type_label], EFFECT_BY_LABEL[effect_label.rstrip("?")]


def apply_supplement(db_path, prompt_version, min_id, dry_run=False):
    """将指定提示词版本对补抽新增时间点的重判结果写回目标库，并同步 TimelineEvents。

    Args:
        db_path: 目标结果库 SQLite 路径。
        prompt_version: 补抽重判使用的提示词版本号。
        min_id: 仅处理大于该 ID 的新增时间点下限。
        dry_run: 为 True 时在事务末尾回滚，仅演练统计不落盘。

    Returns:
        二元组 `(stats, timeline)`，分别为时间点写回统计字典与 TimelineEvents 同步统计。
    """
    judgments = sqlite3.connect(REJUDGE_DB)
    judgments.row_factory = sqlite3.Row
    rows = {r["timepoint_id"]: dict(r) for r in judgments.execute(
        "SELECT * FROM Judgments WHERE prompt_version=? AND timepoint_id>?", (prompt_version, min_id))}
    conn = sqlite3.connect(db_path)
    conn.execute("BEGIN")
    conn.execute(PROVENANCE_SCHEMA)
    locked = {i for (i,) in conn.execute(
        "SELECT timepoint_id FROM EventTypeJudgments WHERE decision IN ('reviewed','kept')")}
    now = datetime.now().isoformat(timespec="seconds")
    stats = {"model": 0, "skipped_reviewed": 0, "missing": 0, "changed": 0}
    for tid, j in rows.items():
        cur = conn.execute("SELECT event_type, lifecycle_effect FROM Timepoints WHERE id=?", (tid,)).fetchone()
        if cur is None:
            stats["missing"] += 1
            continue
        if tid in locked:
            stats["skipped_reviewed"] += 1
            continue
        old_type, old_effect = cur
        if j["confidence"] == "low":
            # 低把握的判断不写回，保留现值，判断仍记入追溯表
            new_type, new_effect, decision = old_type, old_effect, "kept"
            stats["kept_low"] = stats.get("kept_low", 0) + 1
        else:
            new_type, new_effect, decision = j["event_type"], j["lifecycle_effect"], "model"
            stats["model"] += 1
        if (new_type, new_effect) != (old_type, old_effect):
            stats["changed"] += 1
            conn.execute("UPDATE Timepoints SET event_type=?, lifecycle_effect=? WHERE id=?", (new_type, new_effect, tid))
        conn.execute(
            "INSERT OR REPLACE INTO EventTypeJudgments VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (tid, new_type, new_effect, decision, j["model"], prompt_version, j["event_type"], j["lifecycle_effect"],
             j["evidence"], j["evidence_verbatim"], j["reason"], j["confidence"], old_type, old_effect, None, now))
    timeline = migrate(conn)
    if dry_run:
        conn.rollback()
    else:
        conn.commit()
    return stats, timeline


def apply(db_path, dry_run=False):
    """结合大模型重判结果与人工审定结论，全量写回时间点事件类型与存废状态并记录追溯表。

    Args:
        db_path: 目标结果库 SQLite 路径。
        dry_run: 为 True 时在事务末尾回滚，仅校验和统计不落盘。

    Returns:
        二元组 `(stats, timeline)`，分别为时间点决策统计字典与 TimelineEvents 同步统计。
    """
    reviews, manual = load_reviews(), load_manual_ids()
    judgments = sqlite3.connect(REJUDGE_DB)
    judgments.row_factory = sqlite3.Row
    rows = {r["timepoint_id"]: dict(r) for r in judgments.execute(
        "SELECT * FROM Judgments WHERE prompt_version=?", (PROMPT_VERSION,))}
    conn = sqlite3.connect(db_path)
    conn.execute("BEGIN")
    conn.execute(PROVENANCE_SCHEMA)
    current = {i: (t, e) for i, t, e in conn.execute("SELECT id, event_type, lifecycle_effect FROM Timepoints")}
    missing = set(current) - set(rows)
    if missing:
        raise SystemExit(f"有 {len(missing)} 个时间点没有重判结果，停止写回")
    now = datetime.now().isoformat(timespec="seconds")
    stats = {"model": 0, "reviewed": 0, "kept": 0, "changed": 0}
    for tid, (old_type, old_effect) in current.items():
        j = rows[tid]
        review = reviews.get(tid)
        note = None
        if review and review["结论"] == "错":
            new_type, new_effect = parse_suggestion(review["建议"])
            decision, note = "reviewed", review["说明"]
        elif (review and review["结论"] in ("疑", "需定规则")) or tid in manual:
            new_type, new_effect = old_type, old_effect
            decision = "kept"
            note = review["说明"] if review else "今日人工改过，保留现值"
        else:
            new_type, new_effect = j["event_type"], j["lifecycle_effect"]
            decision = "model"
        stats[decision] += 1
        if (new_type, new_effect) != (old_type, old_effect):
            stats["changed"] += 1
            conn.execute("UPDATE Timepoints SET event_type=?, lifecycle_effect=? WHERE id=?", (new_type, new_effect, tid))
        conn.execute(
            "INSERT OR REPLACE INTO EventTypeJudgments VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (tid, new_type, new_effect, decision, j["model"], PROMPT_VERSION, j["event_type"], j["lifecycle_effect"],
             j["evidence"], j["evidence_verbatim"], j["reason"], j["confidence"], old_type, old_effect, note, now))
    timeline = migrate(conn)
    if dry_run:
        conn.rollback()
    else:
        conn.commit()
    return stats, timeline


def main():
    """命令行入口：解析参数并执行全量或补抽增量的事件类型重判结果写回。"""
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", default=str(MASTER_DB))
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--prompt-version", help="只写回该版本的补判结果（需同时给 --min-timepoint-id）")
    parser.add_argument("--min-timepoint-id", type=int)
    args = parser.parse_args()
    if args.prompt_version:
        if args.min_timepoint_id is None:
            parser.error("--prompt-version 需同时给 --min-timepoint-id")
        stats, timeline = apply_supplement(args.db, args.prompt_version, args.min_timepoint_id, args.dry_run)
    else:
        stats, timeline = apply(args.db, args.dry_run)
    print("时间点：", stats)
    print("时间线：", timeline)


if __name__ == "__main__":
    main()
