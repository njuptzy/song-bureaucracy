#!/usr/bin/env python3
"""宋代职官设计稿可视化：数据服务、修订工作区与 dist 静态托管。

用法:
    python3 server.py [--port 8650] [--entries-db PATH] [--dict-db PATH]

接口:
    GET /data/song-bureaucracy-core.json  返回首屏结构数据
    GET /api/details/entity/{id}          按机构或官职返回原文与引文
    GET /api/details/relation/{id}        按关系返回其构建来源词条原文
    GET /api/institution-evolution/{id}   按机构生成沿革图数据（只读，内存缓存）
    GET /api/data                         兼容旧客户端的完整 JSON
    GET /           dist/index.html（需先 pnpm build）
"""

import argparse
import gzip
import json
import re
import sqlite3
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parents[1]
sys.path.insert(0, str(REPO_ROOT))
from source_linking.service import lookup as lookup_source_links
SOURCE_LINKS_DB = None

sys.path.insert(0, str(HERE))
sys.path.insert(0, str(REPO_ROOT / "vis/backend"))

# dictionary_pages lives beside this file, so it must be imported after HERE is
# added to sys.path. Importing it earlier broke `unittest discover -s vis/tests`
# from the repository root, which loads this module via importlib by path.
from dictionary_pages import entry_pages, page_image  # noqa: E402
from institution_evolution import InstitutionEvolutionService, InstitutionEvolutionError  # noqa: E402
from phase_evidence import build_phase_evidence_package
from phase_summary import PhaseSummaryService, PhaseSummaryError
from normalize_times import (  # noqa: E402
    ERA_YEARS,
    REFERENCE_SOURCES,
    SONG_EMPEROR_REIGNS,
    normalize_time,
)
from institution_categories import (  # noqa: E402
    INSTITUTION_GROUP_NAMES,
    classify_institution,
    classify_institution_group,
    resolve_source_catalogs,
    resolve_source_order,
)
from timeline_contract import decode_event
from revision_store import RevisionError, RevisionStore  # noqa: E402
from evidence_review import (  # noqa: E402
    EvidenceReviewError,
    EvidenceReviewService,
    TimelineEvidenceReviewService,
)
ENTRIES_DB = REPO_ROOT / "data/database/song_bureaucracy_entries_ch1t12.db"
EVIDENCE_REVIEWS_DB = ENTRIES_DB.with_name(f"{ENTRIES_DB.stem}.evidence-reviews.db")
DICT_DB = REPO_ROOT / "data/database/song_bureaucracy_dictionary_ch1t12.db"
# CBDB 宋代官名与任官记录（只读，旁证用）：data/external/cbdb/cbdb_*.sqlite3，缺失时接口返回 enabled=false
from cbdb_offices import CbdbOffices, find_cbdb_database  # noqa: E402
CBDB = CbdbOffices(find_cbdb_database(REPO_ROOT))
DICT_TABLE = "chapter1t12"
DIST_DIR = HERE / "dist"
DESIGN_DIR = REPO_ROOT / "vis/宋代职官体系可视化打包文件 /svg格式"
DESIGN_HIERARCHY_SVG = DESIGN_DIR / "宋代职官体系可视化界面_画板 1 副本 4-01.svg"
DESIGN_COMPOSITION_SVG = DESIGN_DIR / "宋代职官体系可视化界面_画板 1 副本 4-02.svg"
DESIGN_TIMELINE_SVG = (
    REPO_ROOT
    / "vis/宋代职官体系可视化打包文件 /svg格式/宋代职官体系可视化界面字体转曲_画板 1 副本 4-01.svg"
)
DESIGN_FZQING_FONT = HERE / "src/assets/FZQingKBYSJW-M.TTF"
DESIGN_ADOBE_SONG_FONT = REPO_ROOT / "vis/宋代职官体系可视化打包文件 /字体/AdobeSongStd-Light.otf"

SUMMARY_LEN = 400
SECTION_LEN = 300
CHANGE_RELATION_OPTIONAL_COLUMNS = (
    "relation_subtype",
    "change_event_id",
    "relation_group_id",
    "relation_scope",
)
# 数据库文件没有变化时，前端仍可能命中旧的 immutable 首屏缓存。
# 每次改变首屏数据契约时递增此版本，确保新字段立即进入浏览器。
PAYLOAD_SCHEMA_VERSION = "20260915-dictionary-pages-v2"

_cache = {}
_cache_lock = threading.Lock()
_revision_store = None
_evidence_review_service = None
_evidence_rate_lock = threading.Lock()
_evidence_rate_hits = {}


def get_evidence_review_service() -> EvidenceReviewService:
    global _evidence_review_service
    if _evidence_review_service is None:
        _evidence_review_service = EvidenceReviewService(
            ENTRIES_DB,
            dictionary_db_path=DICT_DB,
            dictionary_table=DICT_TABLE,
            cache_db_path=EVIDENCE_REVIEWS_DB,
        )
    return _evidence_review_service


_timeline_evidence_review_service = None

def get_timeline_evidence_review_service():
    global _timeline_evidence_review_service
    if _timeline_evidence_review_service is None:
        _timeline_evidence_review_service = TimelineEvidenceReviewService(ENTRIES_DB,
            dictionary_db_path=DICT_DB, dictionary_table=DICT_TABLE, cache_db_path=EVIDENCE_REVIEWS_DB)
    return _timeline_evidence_review_service


def allow_evidence_request(client_ip: str, cookie: str) -> bool:
    identity = (client_ip, hash(cookie) if cookie else None)
    now = time.monotonic()
    with _evidence_rate_lock:
        hits = [stamp for stamp in _evidence_rate_hits.get(identity, []) if now - stamp < 60]
        if len(hits) >= 10:
            _evidence_rate_hits[identity] = hits
            return False
        hits.append(now)
        _evidence_rate_hits[identity] = hits
        if len(_evidence_rate_hits) > 2048:
            stale = [key for key, values in _evidence_rate_hits.items() if not values or now - values[-1] >= 60]
            for key in stale:
                _evidence_rate_hits.pop(key, None)
        return True


def _database_fingerprint() -> str:
    parts = [PAYLOAD_SCHEMA_VERSION]
    for path in (ENTRIES_DB, DICT_DB):
        for candidate in (path, Path(f"{path}-wal")):
            try:
                stat = candidate.stat()
                # mtime 和文件大小可能在同尺寸数据库替换、原位更新后保持不变；
                # ctime 与 inode 一并进入指纹，避免实时服务继续发送旧 payload。
                parts.append(
                    f"{candidate.name}:{stat.st_ino}:{stat.st_mtime_ns}:"
                    f"{stat.st_ctime_ns}:{stat.st_size}"
                )
            except FileNotFoundError:
                parts.append(f"{candidate.name}:missing")
    return "|".join(parts)


def _connect(path: Path) -> sqlite3.Connection:
    if not path.exists():
        sys.exit(f"数据库不存在: {path}")
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def soft_deleted_relationship_ids(entries: sqlite3.Connection) -> set[int]:
    """审查工具（visualization/）写在本库的关系软删除状态。

    visualization/relationship_edits.py 在同一个结果库里追加 RelationshipDeletions
    日志，最新一条 action 决定关系是否失效；表不存在时返回空集合，历史分编库照常读取。
    """
    if not entries.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='RelationshipDeletions'"
    ).fetchone():
        return set()
    rows = entries.execute(
        """
        SELECT d.relationship_id
        FROM RelationshipDeletions d
        WHERE d.id = (
          SELECT MAX(x.id) FROM RelationshipDeletions x
          WHERE x.relationship_id = d.relationship_id
        ) AND d.action = 'delete'
        """
    ).fetchall()
    return {int(row[0]) for row in rows}


def _event_relationship_refs(event: dict) -> set[int]:
    refs = event.get("source_record_ids") or []
    if isinstance(refs, str):
        try:
            refs = json.loads(refs)
        except (TypeError, ValueError):
            return set()
    if not isinstance(refs, list):
        return set()
    result = set()
    for ref in refs:
        if not isinstance(ref, dict) or ref.get("table") != "Relationships":
            continue
        try:
            result.add(int(ref.get("id")))
        except (TypeError, ValueError):
            continue
    return result


def _normalized_time_payload(raw_time: str) -> dict:
    normalized = normalize_time(raw_time or "")
    # 只写“宋代/北宋/南宋”的记载：库里记为整个朝代的区间，但不能据此确定某一年的存废或隶属，
    # 发给前端时年份留空、不参与截面计算；区间放在 period_start/period_end 供显示。
    dynasty_only = (normalized.parse_note or "").startswith("仅知属于")
    return {
        "raw_time": raw_time or "",
        "year_start": None if dynasty_only else normalized.year_start,
        "year_end": None if dynasty_only else normalized.year_end,
        "period_start": normalized.year_start,
        "period_end": normalized.year_end,
        "month": normalized.month,
        "is_leap_month": normalized.is_leap_month,
        "day": normalized.day,
        "end_month": normalized.end_month,
        "end_is_leap_month": normalized.end_is_leap_month,
        "end_day": normalized.end_day,
        "month_text": normalized.month_text or "",
        "day_text": normalized.day_text or "",
        "end_month_text": normalized.end_month_text or "",
        "end_day_text": normalized.end_day_text or "",
        "sort_order": None if dynasty_only else normalized.sort_order,
        "time_type": normalized.time_type,
        "parse_note": normalized.parse_note or "",
    }


def _relationship_columns(entries: sqlite3.Connection) -> set[str]:
    return {row["name"] for row in entries.execute("PRAGMA table_info(Relationships)")}


def _table_columns(entries: sqlite3.Connection, table: str) -> set[str]:
    return {row["name"] for row in entries.execute(f"PRAGMA table_info({table})")}


def _has_table(entries: sqlite3.Connection, table: str) -> bool:
    return entries.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)
    ).fetchone() is not None


# 补抽新增的列（tools/post-extraction/migrate_supplement_schema.py）；旧库没有时按空值处理。
SUPPLEMENT_TIMEPOINT_COLUMNS = ("attr_nature", "attr_system")
SUPPLEMENT_RELATION_COLUMNS = ("staff_role", "quota_text", "quantity_kind")
# 官职之间的正副、僚属关系；层级树沿用“上下级机构”的画法一并读取。
HIERARCHY_RELATION_TYPES = ("上下级机构", "官职上下级")


def _entity_profile(entries: sqlite3.Connection, entity_id: int) -> tuple[dict, dict]:
    """实体的别称、职掌与任职形态（补抽新表），连同各自的引用。旧库返回空。"""
    profile = {"aliases": [], "facts": []}
    citations: dict[str, list] = {}

    def cite(table: str, prefix: str, target_id: int) -> None:
        rows = entries.execute(
            "SELECT id, citation, quotation, note, conflict_flag FROM Citations"
            " WHERE target_table = ? AND target_id = ? ORDER BY id",
            (table, target_id),
        )
        values = [
            {"id": r["id"], "citation": r["citation"] or "", "quotation": r["quotation"] or "",
             "note": r["note"] or "", "conflict_flag": r["conflict_flag"] or 0}
            for r in rows
        ]
        if values:
            citations[prefix + str(target_id)] = values

    if _has_table(entries, "EntityAliases"):
        for r in entries.execute(
            "SELECT id, alias, kind, period, time_role, scope, quotation FROM EntityAliases"
            " WHERE entity_id = ? ORDER BY id", (entity_id,)
        ):
            profile["aliases"].append({key: (r[key] if r[key] is not None else "") for key in r.keys()})
            cite("EntityAliases", "A", r["id"])
    if _has_table(entries, "TimepointFacts"):
        for r in entries.execute(
            """SELECT f.id, f.timepoint_id, f.fact_type, f.content, f.holder, f.held_office,
                      f.ref_entity_id, f.quotation, f.raw_time, e.title AS ref_title
               FROM TimepointFacts f JOIN Timepoints t ON t.id = f.timepoint_id
               LEFT JOIN Entities e ON e.id = f.ref_entity_id
               WHERE t.entity_id = ? ORDER BY t.id, f.id""", (entity_id,)
        ):
            profile["facts"].append({key: (r[key] if r[key] is not None else "") for key in r.keys()})
            cite("TimepointFacts", "F", r["id"])
    return profile, citations


def _build_change_relations(
    entries: sqlite3.Connection,
    normalized_by_id: dict[int, dict],
    *,
    include_quotation: bool = True,
) -> list[dict]:
    """Return atomic evolution/transfer edges without inferring time or grouping."""
    columns = _relationship_columns(entries)
    optional_selects = [
        f"r.{column} AS {column}" if column in columns else f"NULL AS {column}"
        for column in CHANGE_RELATION_OPTIONAL_COLUMNS
    ]
    rows = entries.execute(
        f"""
        SELECT r.id AS rid, r.subject_id, r.object_id, r.relation_type,
               r.quotation, s.entity_id AS subj, o.entity_id AS obj,
               {", ".join(optional_selects)}
        FROM Relationships r
        JOIN Timepoints s ON r.subject_id = s.id
        JOIN Timepoints o ON r.object_id = o.id
        WHERE r.relation_type = ?
           OR r.relation_type LIKE ?
           OR r.relation_type = ?
        ORDER BY r.id
        """,
        ("前后演变", "演变·%", "职掌·移交"),
    )

    relations = []
    for row in rows:
        subtype = row["relation_subtype"] or None
        is_unclassified = row["relation_type"] == "前后演变" and subtype is None
        relation = {
                "id": row["rid"],
                "relation_type": row["relation_type"],
                "relation_subtype": subtype,
                "classification_status": "unclassified" if is_unclassified else "classified",
                "display_relation_type": (
                    "前后演变（未分类）" if is_unclassified else subtype or row["relation_type"]
                ),
                "source": row["subj"],
                "target": row["obj"],
                "source_timepoint_id": row["subject_id"],
                "target_timepoint_id": row["object_id"],
                "source_time": dict(normalized_by_id.get(row["subject_id"]) or {}),
                "target_time": dict(normalized_by_id.get(row["object_id"]) or {}),
                "evidence_key": f"R{row['rid']}",
                "change_event_id": row["change_event_id"],
                "relation_group_id": row["relation_group_id"],
                "relation_scope": row["relation_scope"] or None,
            }
        if include_quotation:
            relation["quotation"] = row["quotation"] or ""
        relations.append(relation)
    return relations


# 辞典分栏：字段名写法不一（“职掌”“职能”“简称与别称”……），还有合写字段
# （“职源与沿革、职掌”“职掌与编制”）。按字段名中的关键词归栏，合写字段归入它覆盖的
# 每一栏，并记下与哪一栏合写；无法归栏的字段原样保留，不丢原文。
DICTIONARY_SECTION_RULES = (
    ("origin", "职源与沿革", ("职源", "沿革", "改革")),
    ("duty", "职掌", ("职掌", "职能", "职责")),
    ("rank", "品位", ("品位", "官品", "品阶", "品秩", "位遇", "序位")),
    ("composition", "编制", ("编制", "官额", "吏额")),
    ("aliases", "简称与别名", ("简称", "别名", "别称", "省称", "旧称", "旧名", "通称", "合称", "追称")),
    ("children", "下级机构", ("下级机构", "所辖机构", "所属机构")),
    ("office", "衙署", ("衙署", "办公地点")),
)


def _parse_dictionary_fields(raw) -> dict:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except (ValueError, TypeError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def dictionary_sections(fields: dict) -> dict:
    """返回 {sections: {栏: 原文}, merged: {栏: {key, with}}, extra: [(字段名, 原文)]}。

    同一栏有多个单独字段（如“简称”“别称”）时逐条以“字段名：原文”合并；
    只有合写字段时，该字段归入其覆盖的第一栏，其余栏记为与第一栏合写。
    """
    single = {section: [] for section, _, _ in DICTIONARY_SECTION_RULES}
    combined = []
    extra = []
    for key, value in fields.items():
        if not isinstance(value, str) or not value.strip() or str(key).startswith("_"):
            continue
        covered = [section for section, _, words in DICTIONARY_SECTION_RULES if any(word in key for word in words)]
        if not covered:
            extra.append((key, value.strip()))
        elif len(covered) == 1:
            single[covered[0]].append((key, value.strip()))
        else:
            combined.append((key, value.strip(), covered))
    sections = {}
    merged = {}
    for section, items in single.items():
        if len(items) == 1:
            sections[section] = items[0][1]
        elif items:
            sections[section] = "\n".join(f"{key}：{value}" for key, value in items)
    for key, value, covered in combined:
        missing = [section for section in covered if section not in sections]
        if not missing:
            continue
        primary = missing[0]
        sections[primary] = value
        for section in missing[1:]:
            sections[section] = value
            merged[section] = {"key": key, "with": primary}
    return {"sections": sections, "merged": merged, "extra": extra}


def _dictionary_row_payload(row: sqlite3.Row, *, full_sections: bool = False) -> dict:
    fields = _parse_dictionary_fields(row["fields"])
    parsed = dictionary_sections(fields)
    text = (row["text"] or "").strip()
    full_catalog = row["catalog"] or ""
    limit = None if full_sections else SECTION_LEN
    clip = (lambda value: value) if limit is None else (lambda value: value[:limit])
    payload = {
        "page": row["page"],
        "imagePages": entry_pages(row["title"], row["page"]),
        "catalog": full_catalog.split("/")[-1],
        "summary": text[:SUMMARY_LEN],
        "text": text,
        "orderedSections": [
            {"label": label, "text": clip(value)}
            for label, value in _ordered_dictionary_sections(fields)
        ],
    }
    for section, _, _ in DICTIONARY_SECTION_RULES:
        payload[section] = clip(parsed["sections"].get(section, ""))
    if parsed["merged"]:
        payload["mergedSections"] = parsed["merged"]
    if parsed["extra"]:
        payload["extraSections"] = [[key, clip(value)] for key, value in parsed["extra"]]
    return payload


def _ordered_dictionary_sections(fields: dict) -> list[tuple[str, str]]:
    """保留已存 fields 的键顺序及合写标题，不推断原书中未保存的次序。"""
    return [
        (label, value.strip())
        for label, value in fields.items()
        if not label.startswith("_") and isinstance(value, str) and value.strip()
    ]


def _dictionary_full_original(row: sqlite3.Row) -> str:
    """返回辞典行的完整原文内容，不使用详情摘要的截断上限。合写字段只出现一次。"""
    parts = []
    head = (row["text"] or "").strip()
    if head:
        parts.append(head)
    for label, value in _ordered_dictionary_sections(_parse_dictionary_fields(row["fields"])):
        parts.append(f"{label}：{value}")
    return "\n".join(parts)


def build_payload(*, include_details: bool = True, entries_db: Path | None = None) -> dict:
    entries = _connect(entries_db or ENTRIES_DB)
    dictionary = _connect(DICT_DB)

    # 审查工具软删除的关系不再进入任何视图；它派生的事件已由删除操作置 active=0。
    deleted_relationship_ids = soft_deleted_relationship_ids(entries)

    entities = [
        {"id": r["id"], "title": r["title"], "type": r["type"]}
        for r in entries.execute("SELECT id, title, type FROM Entities ORDER BY id")
    ]

    timepoints = {}
    normalized_by_id = {}
    supplement_point_columns = [
        column for column in SUPPLEMENT_TIMEPOINT_COLUMNS
        if column in _table_columns(entries, "Timepoints")
    ]
    for r in entries.execute(
        "SELECT id, entity_id, time, event, event_type, lifecycle_effect,"
        " prev_id, succ_id, attr_category, attr_officer_type, attr_grade, quotation"
        + "".join(f", {column}" for column in supplement_point_columns)
        + " FROM Timepoints ORDER BY entity_id, id"
    ):
        normalized_payload = _normalized_time_payload(r["time"] or "")
        normalized_by_id[r["id"]] = normalized_payload
        timepoint = {
                "id": r["id"],
                "prev_id": r["prev_id"],
                "succ_id": r["succ_id"],
                "time": r["time"] or "",
                "event": r["event"] or "",
                "event_type": r["event_type"] or "record",
                "lifecycle_effect": r["lifecycle_effect"] or "preserve",
                "attr_category": r["attr_category"] or "",
                "attr_officer_type": r["attr_officer_type"] or "",
                "attr_grade": r["attr_grade"] or "",
                **{column: (r[column] if column in supplement_point_columns else None) or ""
                   for column in SUPPLEMENT_TIMEPOINT_COLUMNS},
                **normalized_payload,
            }
        if include_details:
            timepoint["quotation"] = r["quotation"] or ""
        timepoints.setdefault(r["entity_id"], []).append(timepoint)

    def entity_edges(relation_type: str):
        rows = entries.execute(
            """
            SELECT r.id AS rid, r.subject_id, r.object_id,
                   s.entity_id AS subj, o.entity_id AS obj,
                   r.staff_quota, r.staff_type
            FROM Relationships r
            JOIN Timepoints s ON r.subject_id = s.id
            JOIN Timepoints o ON r.object_id = o.id
            WHERE r.relation_type = ? AND s.entity_id != o.entity_id
            """,
            (relation_type,),
        )
        return [r for r in rows if r["rid"] not in deleted_relationship_ids]

    def periods_for(row):
        periods = []
        seen_periods = set()
        for timepoint_id in (row["subject_id"], row["object_id"]):
            item = normalized_by_id.get(timepoint_id) or {}
            start = item.get("year_start")
            end = item.get("year_end")
            if start is None or end is None:
                continue
            key = (start, end, item.get("time_type"))
            if key in seen_periods:
                continue
            seen_periods.add(key)
            periods.append(
                {"start": start, "end": end, "time_type": item.get("time_type", "")}
            )
        return periods

    # 统称主体仍保留在数据中供检索和详情使用；前端仅在它没有明确
    # 上下级机构边时，避免把它作为独立机构挂到虚拟分类根下。
    collective_rows = entity_edges("统称与实例")
    collective_entity_ids = {row["subj"] for row in collective_rows}
    collective_instance_edges = [
        {
            "id": row["rid"],
            "collective": row["subj"],
            "instance": row["obj"],
            "periods": periods_for(row),
            "states": [
                {
                    "id": row["rid"],
                    "subject_timepoint_id": row["subject_id"],
                    "object_timepoint_id": row["object_id"],
                }
            ],
        }
        for row in collective_rows
    ]

    # 上下级机构：映射回实体 id 对并去重（subject=上级 → object=下级）
    hierarchy_by_key = {}
    for r in [row for relation_type in HIERARCHY_RELATION_TYPES for row in entity_edges(relation_type)]:
        key = (r["subj"], r["obj"])
        if key not in hierarchy_by_key:
            hierarchy_by_key[key] = {
                "id": r["rid"],
                "parent": r["subj"],
                "child": r["obj"],
                "periods": [],
                "states": [],
            }
        hierarchy_by_key[key]["states"].append(
            {
                "id": r["rid"],
                "subject_timepoint_id": r["subject_id"],
                "object_timepoint_id": r["object_id"],
            }
        )
        existing = hierarchy_by_key[key]["periods"]
        for period in periods_for(r):
            if period not in existing:
                existing.append(period)
    hierarchy_edges = list(hierarchy_by_key.values())

    # 编制隶属：subject=机构时间点 → object=官职时间点；同一实体对可能有多条
    # （不同时间点的员额变化），全部保留，按 (org, official, quota, type) 去重
    staff_by_key = {}
    for r in entity_edges("编制隶属"):
        key = (r["subj"], r["obj"], r["staff_quota"] or "", r["staff_type"] or "")
        if key not in staff_by_key:
            staff_by_key[key] = {
                "id": r["rid"],
                "org": r["subj"],
                "official": r["obj"],
                "staff_quota": r["staff_quota"] or "",
                "staff_type": r["staff_type"] or "",
                "periods": [],
                "states": [],
            }
        staff_by_key[key]["states"].append(
            {
                "id": r["rid"],
                "subject_timepoint_id": r["subject_id"],
                "object_timepoint_id": r["object_id"],
            }
        )
        existing = staff_by_key[key]["periods"]
        for period in periods_for(r):
            if period not in existing:
                existing.append(period)
    staff_edges = list(staff_by_key.values())

    # 前后演变：供年度截面执行同一机构不同名称的互斥切换。
    # 与上下级边不同，这些边不参与层级树，只携带端点时间证据。
    evolution_edges = []
    for r in entity_edges("前后演变"):
        evolution_edges.append(
            {
                "id": r["rid"],
                "source": r["subj"],
                "target": r["obj"],
                "periods": periods_for(r),
                "states": [
                    {
                        "id": r["rid"],
                        "subject_timepoint_id": r["subject_id"],
                        "object_timepoint_id": r["object_id"],
                    }
                ],
            }
        )

    # 演变视图读取逐条关系，不借用 periods_for() 将两端时间合并，也不从
    # 自由文本推断子类型或关系组。旧“前后演变”明确标为未分类；将来数据库
    # 增加结构化子类型和组字段后，接口会通过 PRAGMA 自动透传。
    change_relations = _build_change_relations(
        entries, normalized_by_id, include_quotation=include_details
    )
    if deleted_relationship_ids:
        change_relations = [
            item for item in change_relations if item.get("id") not in deleted_relationship_ids
        ]

    citations = {}
    if include_details:
        for r in entries.execute(
            "SELECT id, target_table, target_id, citation, quotation, note, conflict_flag"
            " FROM Citations ORDER BY target_table, target_id, id"
        ):
            key = ({"Timepoints":"T","Relationships":"R","TimelineEvents":"V","TimepointFacts":"F","EntityAliases":"A"}.get(r["target_table"],"E")) + str(r["target_id"])
            citations.setdefault(key, []).append(
                {
                    "id": r["id"],
                    "citation": r["citation"] or "",
                    "quotation": r["quotation"] or "",
                    "note": r["note"] or "",
                    "conflict_flag": r["conflict_flag"] or 0,
                }
            )

    # 辞典匹配：按 title 精确匹配当前辞典表，抽取摘要与 fields 中的职源/职掌
    dict_rows = {}
    dictionary_definitions = {}
    catalogs_by_title = {}
    catalogs_by_page = {}
    catalogs_by_reference = {}
    orders_by_title = {}
    orders_by_page = {}
    orders_by_reference = {}
    query = f'SELECT id, title, catalog, page, text, fields FROM "{DICT_TABLE}"'
    for r in dictionary.execute(query):
        title = r["title"]
        dictionary_definitions.setdefault(title, {
            "page": r["page"], "summary": (r["text"] or "").strip()[:120],
        })
        page = str(r["page"] or "").strip()
        source_order = int(r["id"])
        full_catalog = r["catalog"] or ""
        catalogs_by_title.setdefault(title, set()).add(full_catalog)
        orders_by_title.setdefault(title, set()).add(source_order)
        if page:
            catalogs_by_page.setdefault(page, set()).add(full_catalog)
            catalogs_by_reference.setdefault((title, page), set()).add(full_catalog)
            orders_by_page.setdefault(page, set()).add(source_order)
            orders_by_reference.setdefault((title, page), set()).add(source_order)
        if title in dict_rows or not include_details:
            continue
        dict_rows[title] = _dictionary_row_payload(r)

    sources_by_entity = {}
    for r in entries.execute(
        "SELECT target_id, source_entry, source_page"
        " FROM BuildRecords WHERE target_table = 'Entities'"
    ):
        source = (r["source_entry"] or "").strip()
        page = str(r["source_page"] or "").strip()
        sources_by_entity.setdefault(r["target_id"], set()).add((source, page))

    category_by_entity = {}
    source_order_by_entity = {}
    source_catalogs_by_entity = {}
    attr_categories_by_entity = {}
    for entity in entities:
        if entity["type"] != "机构":
            continue
        source_catalogs = resolve_source_catalogs(
            entity["title"],
            sources_by_entity.get(entity["id"], ()),
            catalogs_by_reference,
            catalogs_by_page,
            catalogs_by_title,
        )
        attr_categories = sorted({
            item["attr_category"]
            for item in timepoints.get(entity["id"], ())
            if item["attr_category"]
        })
        source_catalogs_by_entity[entity["id"]] = sorted(source_catalogs)
        source_order_by_entity[entity["id"]] = resolve_source_order(
            entity["title"],
            sources_by_entity.get(entity["id"], ()),
            orders_by_reference,
            orders_by_page,
            orders_by_title,
        )
        attr_categories_by_entity[entity["id"]] = attr_categories
        category_by_entity[entity["id"]] = classify_institution(
            attr_categories, sorted(source_catalogs), entity["title"]
        )

    # Derived instances and renamed successors may have no direct BuildRecord.
    # They inherit only across semantic identity edges, never from hierarchy.
    identity_edges = [
        (edge["collective"], edge["instance"], "统称与实例")
        for edge in collective_instance_edges
    ] + [
        (edge["source"], edge["target"], "前后演变")
        for edge in evolution_edges
    ]
    changed = True
    while changed:
        changed = False
        for source_id, target_id, relation_type in identity_edges:
            source_category = category_by_entity.get(source_id, (None, ""))[0]
            target_category = category_by_entity.get(target_id, (None, ""))[0]
            if source_category and target_id in category_by_entity and not target_category:
                category_by_entity[target_id] = (
                    source_category,
                    f"沿{relation_type}继承自实体 #{source_id}",
                )
                changed = True
            elif target_category and source_id in category_by_entity and not source_category:
                category_by_entity[source_id] = (
                    target_category,
                    f"沿{relation_type}继承自实体 #{target_id}",
                )
                changed = True
            source_order = source_order_by_entity.get(source_id, (None, ""))[0]
            target_order = source_order_by_entity.get(target_id, (None, ""))[0]
            if (
                source_order is not None
                and target_id in source_order_by_entity
                and target_order is None
            ):
                source_order_by_entity[target_id] = (
                    source_order,
                    f"沿{relation_type}继承辞典顺序自实体 #{source_id}",
                )
                changed = True
            elif (
                target_order is not None
                and source_id in source_order_by_entity
                and source_order is None
            ):
                source_order_by_entity[source_id] = (
                    target_order,
                    f"沿{relation_type}继承辞典顺序自实体 #{target_id}",
                )
                changed = True

    unresolved_category_ids = [
        entity_id
        for entity_id, (category, _) in category_by_entity.items()
        if category is None
    ]
    if unresolved_category_ids:
        sample = ", ".join(str(entity_id) for entity_id in unresolved_category_ids[:20])
        raise ValueError(
            f"有 {len(unresolved_category_ids)} 个机构缺少分类证据，示例实体 ID: {sample}"
        )

    institution_group_by_entity = {}
    for entity in entities:
        if entity["type"] != "机构":
            continue
        category = category_by_entity[entity["id"]][0]
        institution_group_by_entity[entity["id"]] = classify_institution_group(
            category,
            entity["title"],
            attr_categories_by_entity.get(entity["id"], ()),
            source_catalogs_by_entity.get(entity["id"], ()),
        )

    # 分组同样只沿语义身份边继承；不沿历史上下级边传播，避免把虚拟分类
    # 误当成真实隶属，也避免改隶时静默改变实体的长期分组。
    changed = True
    while changed:
        changed = False
        for source_id, target_id, relation_type in identity_edges:
            source_group = institution_group_by_entity.get(source_id, (None, ""))[0]
            target_group = institution_group_by_entity.get(target_id, (None, ""))[0]
            source_category = category_by_entity.get(source_id, (None, ""))[0]
            target_category = category_by_entity.get(target_id, (None, ""))[0]
            if source_category != target_category:
                continue
            if source_group and target_id in institution_group_by_entity and not target_group:
                institution_group_by_entity[target_id] = (
                    source_group,
                    f"沿{relation_type}继承分组自实体 #{source_id}",
                )
                changed = True
            elif target_group and source_id in institution_group_by_entity and not source_group:
                institution_group_by_entity[source_id] = (
                    target_group,
                    f"沿{relation_type}继承分组自实体 #{target_id}",
                )
                changed = True

    category_counts = {}
    institution_group_counts = {}
    institution_group_unresolved_ids = {}
    central_group_counts = {}
    central_group_unresolved_ids = []
    for entity in entities:
        if entity["type"] != "机构":
            continue
        category, category_basis = category_by_entity[entity["id"]]
        entity["category"] = category
        entity["category_basis"] = category_basis
        source_order, source_order_basis = source_order_by_entity[entity["id"]]
        entity["source_order"] = source_order
        entity["source_order_basis"] = source_order_basis
        category_counts[category] = category_counts.get(category, 0) + 1
        institution_group, institution_group_basis = institution_group_by_entity[entity["id"]]
        resolved_group = institution_group or f"其他{category}"
        entity["institution_group"] = resolved_group
        entity["institution_group_basis"] = institution_group_basis
        category_groups = institution_group_counts.setdefault(category, {})
        category_groups[resolved_group] = category_groups.get(resolved_group, 0) + 1
        if not institution_group:
            institution_group_unresolved_ids.setdefault(category, []).append(entity["id"])
        if category == "中央机构":
            entity["central_group"] = institution_group or ""
            entity["central_group_basis"] = institution_group_basis
            if institution_group:
                central_group_counts[institution_group] = central_group_counts.get(institution_group, 0) + 1
            else:
                central_group_unresolved_ids.append(entity["id"])

    # 四泳道粗分类读取逐条关系，保留自关系和原始 ID；不从聚合边重建事实。
    supplement_relation_columns = [
        column for column in SUPPLEMENT_RELATION_COLUMNS
        if column in _relationship_columns(entries)
    ]
    timeline_relations = [
        {**{column: None for column in SUPPLEMENT_RELATION_COLUMNS}, **dict(row)}
        for row in entries.execute(
            "SELECT id, subject_id, object_id, relation_type, staff_quota, staff_type"
            + "".join(f", {column}" for column in supplement_relation_columns)
            + " FROM Relationships ORDER BY id"
        )
        if row["id"] not in deleted_relationship_ids
    ]
    timeline_events = [decode_event(row) for row in entries.execute("SELECT * FROM TimelineEvents WHERE active=1 ORDER BY id")] if entries.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='TimelineEvents'").fetchone() else None
    if timeline_events is not None and deleted_relationship_ids:
        # 兜底：即使有人重跑迁移把事件 active 重新置 1，也不让它回到视图。
        timeline_events = [
            event
            for event in timeline_events
            if not (_event_relationship_refs(event) & deleted_relationship_ids)
        ]
    entries.close()
    dictionary.close()

    entity_titles = {e["title"] for e in entities}
    dictionary_payload = {t: v for t, v in dict_rows.items() if t in entity_titles}

    return {
        "entities": entities,
        "timepoints": timepoints,
        "timelineRelations": timeline_relations,
        **({"timelineEvents": timeline_events} if timeline_events is not None else {}),
        "hierarchyEdges": hierarchy_edges,
        "staffEdges": staff_edges,
        "evolutionEdges": evolution_edges,
        "changeRelations": change_relations,
        "collectiveEntityIds": sorted(collective_entity_ids),
        "collectiveInstanceEdges": collective_instance_edges,
        "citations": citations,
        "dictionary": dictionary_payload,
        "dictionaryDefinitions": {t: v for t, v in dictionary_definitions.items() if t in entity_titles},
        "meta": {
            "entities": len(entities),
            "hierarchyEdges": len(hierarchy_edges),
            "staffEdges": len(staff_edges),
            "evolutionEdges": len(evolution_edges),
            "changeRelations": len(change_relations),
            "collectiveEntities": len(collective_entity_ids),
            "collectiveInstanceEdges": len(collective_instance_edges),
            "dictionaryMatched": len(dictionary_payload),
            "categoryCounts": category_counts,
            "categoryUnresolved": len(unresolved_category_ids),
            "categoryUnresolvedIds": unresolved_category_ids,
            "sourceOrderMatched": sum(
                1
                for order, _ in source_order_by_entity.values()
                if order is not None
            ),
            "institutionGroupNames": {
                category: list(groups)
                for category, groups in INSTITUTION_GROUP_NAMES.items()
            },
            "institutionGroupCounts": institution_group_counts,
            "institutionGroupUnresolved": {
                category: len(ids)
                for category, ids in institution_group_unresolved_ids.items()
            },
            "institutionGroupUnresolvedIds": institution_group_unresolved_ids,
            "centralGroupCounts": central_group_counts,
            "centralGroupUnresolved": len(central_group_unresolved_ids),
            "centralGroupUnresolvedIds": central_group_unresolved_ids,
            "source": ENTRIES_DB.name,
            "yearMin": 960,
            "yearMax": 1279,
            # 年号范围与 normalize_times.py 共用同一份可追溯表，避免前端
            # 重新维护一份静态列表，也避免把原设计 SVG 的示意文字当作数据。
            "eras": [
                {"name": name, "start": start, "end": end}
                for name, (start, end) in ERA_YEARS.items()
                if 960 <= start <= 1279
            ],
            "emperorReigns": [dict(reign) for reign in SONG_EMPEROR_REIGNS],
            "emperorReignsSource": {
                "title": REFERENCE_SOURCES["emperor_reign_table"][0],
                "url": REFERENCE_SOURCES["emperor_reign_table"][1],
            },
        },
    }


def build_dictionary_entry(title: str) -> dict:
    """按词条标题返回辞典原文，供时间点显示其引文出处的词条（如三司时间点引用“布库”条）。"""
    wanted = (title or "").strip()
    if not wanted:
        raise ValueError("缺少词条标题")
    if not DICT_TABLE.replace("_", "a").isalnum() or DICT_TABLE[0].isdigit():
        raise ValueError("辞典表配置不合法")
    dictionary = _connect(DICT_DB)
    try:
        row = dictionary.execute(
            f'SELECT title, catalog, page, text, fields FROM "{DICT_TABLE}" '
            "WHERE trim(title) = ? ORDER BY rowid LIMIT 1",
            (wanted,),
        ).fetchone()
    finally:
        dictionary.close()
    if row is None:
        raise ValueError(f"辞典中没有词条: {wanted}")
    payload = _dictionary_row_payload(row, full_sections=True)
    payload["title"] = row["title"]
    return payload


def build_entity_details(entity_id: int) -> dict:
    entries = _connect(ENTRIES_DB)
    dictionary = _connect(DICT_DB)
    try:
        deleted_relationship_ids = soft_deleted_relationship_ids(entries)
        entity = entries.execute(
            "SELECT id, title FROM Entities WHERE id = ?", (entity_id,)
        ).fetchone()
        if entity is None:
            raise ValueError(f"机构或官职不存在: {entity_id}")

        timepoint_rows = list(entries.execute(
            "SELECT id, quotation FROM Timepoints WHERE entity_id = ? ORDER BY id",
            (entity_id,),
        ))
        timepoint_ids = [row["id"] for row in timepoint_rows]
        relation_rows = list(entries.execute(
            """
            SELECT DISTINCT r.id, r.quotation
            FROM Relationships r
            JOIN Timepoints s ON s.id = r.subject_id
            JOIN Timepoints o ON o.id = r.object_id
            WHERE s.entity_id = ? OR o.entity_id = ?
            ORDER BY r.id
            """,
            (entity_id, entity_id),
        ))
        if deleted_relationship_ids:
            relation_rows = [
                row for row in relation_rows if row["id"] not in deleted_relationship_ids
            ]
        relation_ids = [row["id"] for row in relation_rows]

        citations = {}
        targets = [("Timepoints", target_id) for target_id in timepoint_ids]
        targets.extend(("Relationships", target_id) for target_id in relation_ids)
        if entries.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='TimelineEvents'").fetchone():
            event_rows = entries.execute("SELECT id,event_evidence_ids FROM TimelineEvents WHERE entity_id=? OR source_entity_id=? OR target_entity_id=?", (entity_id,entity_id,entity_id)).fetchall()
            targets.extend(('TimelineEvents',r['id']) for r in event_rows)
            evidence_ids = {i for r in event_rows for i in json.loads(r['event_evidence_ids'])}
            if evidence_ids:
                targets.extend((r['target_table'],r['target_id']) for r in entries.execute('SELECT DISTINCT target_table,target_id FROM Citations WHERE id IN ('+','.join('?' for _ in evidence_ids)+')',list(evidence_ids)))
        for target_table, target_id in set(targets):
            key = ({"Timepoints":"T","Relationships":"R","TimelineEvents":"V","TimepointFacts":"F","EntityAliases":"A"}.get(target_table,"E")) + str(target_id)
            rows = entries.execute(
                """
                SELECT id, citation, quotation, note, conflict_flag
                FROM Citations
                WHERE target_table = ? AND target_id = ?
                ORDER BY id
                """,
                (target_table, target_id),
            )
            values = [
                {
                    "id": row["id"],
                    "citation": row["citation"] or "",
                    "quotation": row["quotation"] or "",
                    "note": row["note"] or "",
                    "conflict_flag": row["conflict_flag"] or 0,
                }
                for row in rows
            ]
            if values:
                citations[key] = values

        dictionary_row = dictionary.execute(
            f'SELECT title, catalog, page, text, fields FROM "{DICT_TABLE}" WHERE title = ? ORDER BY rowid LIMIT 1',
            (entity["title"],),
        ).fetchone()
        # 没有同名词条的实体（如只在“勾院”条中出现的“盐铁、户部勾院”），
        # 沿实体自己的 BuildRecords 找到真实来源词条，不按名称猜测。
        entity_sources = [] if dictionary_row else _build_record_sources(
            entries, dictionary, "Entities", entity_id, full_sections=True
        )
        profile, profile_citations = _entity_profile(entries, entity_id)
        citations.update(profile_citations)
        return {
            "entityId": entity_id,
            "entityProfiles": {str(entity_id): profile},
            "entityDictionarySources": {str(entity_id): entity_sources},
            "dictionary": {
                entity["title"]: _dictionary_row_payload(
                    dictionary_row, full_sections=True
                )
            } if dictionary_row else {},
            "citations": citations,
            "timepointQuotations": {
                str(row["id"]): row["quotation"] or ""
                for row in timepoint_rows if row["quotation"]
            },
            "relationQuotations": {
                str(row["id"]): row["quotation"] or ""
                for row in relation_rows if row["quotation"]
            },
        }
    finally:
        entries.close()
        dictionary.close()


def _relationship_source_records(
    entries: sqlite3.Connection,
    dictionary: sqlite3.Connection,
    relation_id: int,
) -> list[dict]:
    """沿 BuildRecords 还原一条关系的辞典来源。"""
    return _build_record_sources(entries, dictionary, "Relationships", relation_id)


def _build_record_sources(
    entries: sqlite3.Connection,
    dictionary: sqlite3.Connection,
    target_table: str,
    target_id: int,
    *,
    full_sections: bool = False,
) -> list[dict]:
    """沿 BuildRecords 还原一条记录的辞典来源词条。

    优先用「词条名 + 页码」精确匹配；只有标题唯一时才允许
    仅按标题回退。汇总标记或无法匹配的来源原样返回，不猜测词条。
    """
    build_rows = list(entries.execute(
        """
        SELECT source_entry, source_page, decision
        FROM BuildRecords
        WHERE target_table = ? AND target_id = ?
        ORDER BY id
        """,
        (target_table, target_id),
    ))
    records = []
    seen_records = set()
    for build_row in build_rows:
        source_entry = (build_row["source_entry"] or "").strip()
        source_page = str(build_row["source_page"] or "").strip()
        decision = (build_row["decision"] or "").strip()
        record_key = (source_entry, source_page, decision)
        if record_key in seen_records:
            continue
        seen_records.add(record_key)

        exact_rows = []
        if source_entry and source_page:
            exact_rows = list(dictionary.execute(
                f'''SELECT id, title, catalog, page, text, fields
                    FROM "{DICT_TABLE}"
                    WHERE trim(title) = ? AND trim(CAST(page AS TEXT)) = ?
                    ORDER BY id''',
                (source_entry, source_page),
            ))

        matched_rows = exact_rows
        match_status = "exact" if exact_rows else "unmatched"
        if not matched_rows and source_entry:
            title_rows = list(dictionary.execute(
                f'''SELECT id, title, catalog, page, text, fields
                    FROM "{DICT_TABLE}"
                    WHERE trim(title) = ?
                    ORDER BY id''',
                (source_entry,),
            ))
            if len(title_rows) == 1:
                matched_rows = title_rows
                match_status = "title_unique"
        if not matched_rows and "/" in source_entry:
            composite_rows = []
            composite_complete = True
            page_range_match = re.fullmatch(r"(\d+)\s*[-–—]\s*(\d+)", source_page)
            page_range = (
                range(int(page_range_match.group(1)), int(page_range_match.group(2)) + 1)
                if page_range_match else ()
            )
            for title in (part.strip() for part in source_entry.split("/")):
                if not title:
                    continue
                title_rows = list(dictionary.execute(
                    f'''SELECT id, title, catalog, page, text, fields
                        FROM "{DICT_TABLE}"
                        WHERE trim(title) = ?
                        ORDER BY id''',
                    (title,),
                ))
                if page_range:
                    title_rows = [
                        row for row in title_rows
                        if str(row["page"] or "").strip().isdigit()
                        and int(str(row["page"]).strip()) in page_range
                    ]
                if len(title_rows) != 1:
                    composite_complete = False
                    break
                composite_rows.extend(title_rows)
            if composite_complete and composite_rows:
                matched_rows = composite_rows
                match_status = "composite_titles"

        entries_payload = []
        for row in matched_rows:
            payload = _dictionary_row_payload(row, full_sections=full_sections)
            payload["id"] = row["id"]
            payload["title"] = row["title"]
            payload["originalText"] = _dictionary_full_original(row)
            entries_payload.append(payload)
        records.append({
            "sourceEntry": source_entry,
            "sourcePage": source_page,
            "decision": decision,
            "matchStatus": match_status,
            "entries": entries_payload,
        })
    return records


def build_relation_details(relation_id: int) -> dict:
    entries = _connect(ENTRIES_DB)
    dictionary = _connect(DICT_DB)
    try:
        exists = entries.execute(
            "SELECT 1 FROM Relationships WHERE id = ?", (relation_id,)
        ).fetchone()
        if exists is None:
            raise ValueError(f"关系不存在: {relation_id}")
        if relation_id in soft_deleted_relationship_ids(entries):
            raise ValueError(f"关系已在审查工具中删除: {relation_id}")
        return {
            "relationId": relation_id,
            "relationshipSources": {
                str(relation_id): _relationship_source_records(
                    entries, dictionary, relation_id
                )
            },
        }
    finally:
        entries.close()
        dictionary.close()


def get_payload() -> bytes:
    fingerprint = _database_fingerprint()
    with _cache_lock:
        if _cache.get("fingerprint") != fingerprint:
            _cache.clear()
            _cache["fingerprint"] = fingerprint
            print("[server] 数据库已更新，重建 /api/data payload ...", flush=True)
            _cache["data"] = json.dumps(build_payload(), ensure_ascii=False).encode("utf-8")
            print(f"[server] payload 大小 {len(_cache['data']) / 1024 / 1024:.1f} MB", flush=True)
        elif "data" not in _cache:
            _cache["data"] = json.dumps(build_payload(), ensure_ascii=False).encode("utf-8")
        return _cache["data"]


def get_core_payload() -> bytes:
    fingerprint = _database_fingerprint()
    with _cache_lock:
        if _cache.get("fingerprint") != fingerprint:
            _cache.clear()
            _cache["fingerprint"] = fingerprint
        if "core" not in _cache:
            print("[server] 构建首屏核心数据 ...", flush=True)
            _cache["core"] = json.dumps(
                build_payload(include_details=False), ensure_ascii=False
            ).encode("utf-8")
            print(f"[server] 核心数据大小 {len(_cache['core']) / 1024 / 1024:.1f} MB", flush=True)
        return _cache["core"]


try:  # Python 3.14+ 标准库
    from compression import zstd as _zstd
    _zstd_compress = lambda body: _zstd.compress(body, 15)
except ImportError:
    try:
        import zstandard as _zstandard
        _zstd_compress = lambda body: _zstandard.ZstdCompressor(level=15).compress(body)
    except ImportError:
        _zstd_compress = None


def get_core_encoded(accept_encoding: str) -> tuple[bytes, str | None]:
    """首屏核心数据按数据版本只压缩一次（zstd 15 / gzip 9）。

    公网服务器出口带宽小，交给反向代理逐次现压既慢（40 MB 约 3–4 秒）、压缩率也低。
    """
    body = get_core_payload()
    accepted = {item.split(";")[0].strip() for item in (accept_encoding or "").lower().split(",")}
    encoding = "zstd" if _zstd_compress and "zstd" in accepted else "gzip" if "gzip" in accepted else None
    if encoding is None:
        return body, None
    key = f"core.{encoding}"
    with _cache_lock:
        if _cache.get("core") is body and key in _cache:
            return _cache[key], encoding
    compressed = _zstd_compress(body) if encoding == "zstd" else gzip.compress(body, 9, mtime=0)
    with _cache_lock:
        if _cache.get("core") is body:
            _cache[key] = compressed
    return compressed, encoding


def _warm_core_encodings():
    try:
        for accept in ("zstd", "gzip"):
            get_core_encoded(accept)
        print("[server] 首屏核心数据已预压缩", flush=True)
    except Exception as exc:  # noqa: BLE001
        print(f"[server] 首屏核心数据预压缩失败：{exc}", flush=True)


def _period_active(period: dict, year: int | None) -> bool:
    if year is None:
        return True
    start = period.get("start")
    end = period.get("end")
    if start is None or end is None:
        return False
    return int(start) <= year <= int(end)


def _edge_active(edge: dict, year: int | None) -> bool:
    periods = edge.get("periods") or []
    return any(_period_active(period, year) for period in periods) if year is not None else True


def _hierarchy_change_records(payload: dict) -> list[dict]:
    """Derive unambiguous parent changes from consecutive hierarchy states."""
    point_by_id = {}
    for points in (payload.get("timepoints") or {}).values():
        for point in points or []:
            point_by_id[point.get("id")] = point

    histories = {}
    for edge in payload.get("hierarchyEdges") or []:
        states = edge.get("states") or [
            {"effective_year": period.get("start")}
            for period in edge.get("periods") or []
        ]
        for state in states:
            year = state.get("effective_year")
            if year is None:
                endpoint_years = [
                    (point_by_id.get(state.get(point_key)) or {}).get("year_start")
                    for point_key in ("subject_timepoint_id", "object_timepoint_id")
                ]
                endpoint_years = [item for item in endpoint_years if item is not None]
                year = max(endpoint_years) if endpoint_years else None
            if year is None or edge.get("parent") is None or edge.get("child") is None:
                continue
            histories.setdefault(int(edge["child"]), []).append({
                "year": int(year),
                "parentId": int(edge["parent"]),
                "relationId": state.get("id", edge.get("id")),
                "parentTimepointId": state.get("subject_timepoint_id"),
                "childTimepointId": state.get("object_timepoint_id"),
            })

    changes = []
    for child_id, records in histories.items():
        records.sort(key=lambda item: (item["year"], str(item.get("relationId") or "")))
        records_by_year = {}
        for record in records:
            records_by_year.setdefault(record["year"], []).append(record)
        previous = None
        for record_year in sorted(records_by_year):
            year_records = records_by_year[record_year]
            if len({record["parentId"] for record in year_records}) != 1:
                # 同年存在多个上级时不能判断改隶方向，也不能跨过该年继续推断。
                previous = None
                continue
            current = year_records[-1]
            if previous is not None and current["parentId"] != previous["parentId"]:
                changes.append({
                    "key": (
                        f"reparent:{child_id}:{current['year']}:"
                        f"{previous['parentId']}:{current['parentId']}"
                    ),
                    "childId": child_id,
                    "previousParentId": previous["parentId"],
                    "nextParentId": current["parentId"],
                    "year": current["year"],
                    "previousRelationId": previous.get("relationId"),
                    "relationId": current.get("relationId"),
                    "parentTimepointId": current.get("parentTimepointId"),
                    "childTimepointId": current.get("childTimepointId"),
                })
            previous = current
    return changes


def _composite_event_band(relation_type: str, text: str, subject_type: str) -> tuple[str, str]:
    combined = f"{relation_type} {text}"
    if (
        "职掌" in combined
        or "职责" in combined
        or "移交" in combined
        or re.search(r"(?:职事|事务).{0,8}(?:并入|转归|移交)", combined)
        or re.search(r"掌[\u4e00-\u9fff]{1,8}", combined)
    ):
        return "duty", "duty_transfer"
    if subject_type == "官职" or any(token in combined for token in ("编制", "官员", "职级")):
        return "staff", "staff_change"
    if any(token in combined for token in ("改称", "改名", "更名")):
        return "institution", "rename"
    if any(token in combined for token in ("改隶", "改置", "始置", "初置", "复置", "罢置", "罢废", "废置")):
        return "institution", "structure_change"
    return "institution", "evolution"


def _relation_event_time(relation: dict) -> dict | None:
    """Use the successor state as the effective time of a directed change."""
    source_time = relation.get("source_time") or {}
    target_time = relation.get("target_time") or {}
    endpoint_times = [time for time in (source_time, target_time) if time]
    if endpoint_times and all(time.get("time_type") == "pre_song" for time in endpoint_times):
        return None
    if target_time and target_time.get("time_type") != "pre_song":
        return target_time
    if source_time and source_time.get("time_type") != "pre_song":
        return source_time
    return target_time or source_time or {}


def build_composite_events_payload(focus_entity_id: int, year: int | None, include_details: bool) -> dict:
    """Build a compact, read-only event contract for the three-band view."""
    payload = build_payload(include_details=include_details)
    entities = {int(entity["id"]): entity for entity in payload.get("entities", [])}
    focus = entities.get(int(focus_entity_id))
    if focus is None:
        raise ValueError(f"机构或官职不存在: {focus_entity_id}")
    hierarchy_edges = [edge for edge in payload.get("hierarchyEdges", []) if _edge_active(edge, year)]
    staff_edges = [edge for edge in payload.get("staffEdges", []) if _edge_active(edge, year)]
    children = {}
    parent_by_child = {}
    for edge in hierarchy_edges:
        children.setdefault(edge["parent"], []).append(edge["child"])
        parent_by_child.setdefault(edge["child"], edge["parent"])
    visible = {int(focus_entity_id)}
    queue = [int(focus_entity_id)]
    while queue:
        parent = queue.pop(0)
        for child in children.get(parent, []):
            if child in visible:
                continue
            visible.add(child)
            queue.append(child)
    nodes = [
        {
            "entityId": entity_id,
            "title": entities[entity_id].get("title", ""),
            "type": entities[entity_id].get("type", "机构"),
            "parentId": parent_by_child.get(entity_id),
        }
        for entity_id in visible if entity_id in entities
    ]
    path = [int(focus_entity_id)]
    while path[0] in parent_by_child and len(path) < len(entities):
        path.insert(0, parent_by_child[path[0]])
    hierarchy_path = [
        {"entityId": entity_id, "title": entities[entity_id].get("title", "")}
        for entity_id in path if entity_id in entities
    ]
    citations = payload.get("citations", {})
    bands = {"institution": [], "staff": [], "duty": []}
    hierarchy_changes = _hierarchy_change_records(payload)
    hierarchy_change_by_timepoint = {
        change["childTimepointId"]: change
        for change in hierarchy_changes
        if change.get("childTimepointId") is not None
    }
    consumed_hierarchy_changes = set()
    explicit_institution_timepoint_ids = set()

    def endpoint(entity_id):
        entity = entities.get(int(entity_id), {})
        return {
            "entityId": int(entity_id),
            "title": entity.get("title", f"#{entity_id}"),
            "type": entity.get("type", "机构"),
        }

    def add_event(event):
        bands[event["band"]].append(event)

    def transition_title(sources, targets):
        source_title = "、".join(item["title"] for item in sources) or "来源未定"
        target_title = "、".join(item["title"] for item in targets) or "去向未定"
        return f"{source_title} → {target_title}"

    # Explicit evolution and duty-transfer relations retain every endpoint.
    for relation in payload.get("changeRelations", []):
        source_id = relation.get("source")
        target_id = relation.get("target")
        if source_id not in visible and target_id not in visible:
            continue
        source = endpoint(source_id) if source_id is not None else None
        target = endpoint(target_id) if target_id is not None else None
        relation_type = relation.get("display_relation_type") or relation.get("relation_type") or "前后演变"
        unclassified_evolution = (
            relation.get("classification_status") == "unclassified"
            or "未分类" in relation_type
        )
        display_relation_type = "前后演变" if unclassified_evolution else relation_type
        text = relation.get("quotation") or relation_type
        band, subtype = _composite_event_band(
            relation_type,
            text,
            (source or {}).get("type", "机构"),
        )
        relation_time = _relation_event_time(relation)
        if relation_time is None:
            continue
        if band == "institution":
            explicit_institution_timepoint_ids.update(filter(None, [
                relation.get("source_timepoint_id"),
                relation.get("target_timepoint_id"),
            ]))
        evidence_key = relation.get("evidence_key") or f"R{relation.get('id')}"
        source_endpoints = [source] if source else []
        target_endpoints = [target] if target else []
        add_event({
            "id": f"R{relation.get('id')}",
            "band": band,
            "category": subtype,
            "subtype": relation.get("relation_subtype") or relation_type,
            "subject": source or target,
            "sourceEndpoints": source_endpoints,
            "targetEndpoints": target_endpoints,
            "yearStart": relation_time.get("year_start"),
            "yearEnd": relation_time.get("year_end") or relation_time.get("year_start"),
            "month": relation_time.get("month"),
            "day": relation_time.get("day"),
            "isLeapMonth": bool(relation_time.get("is_leap_month")),
            "eventTime": relation_time.get("raw_time") or "",
            "displayTitle": (
                transition_title(source_endpoints, target_endpoints)
                if band == "institution" else relation_type
            ),
            "displaySummary": display_relation_type,
            # 机构关系在信息带以原主线的菱形表示；它不仅包括字面写明的
            # “改隶”，也包括“秘书监 → 秘书省”这类明确前后演变。
            "iconType": "affiliation_change" if band == "institution" else "record",
            "evidenceKeys": [evidence_key],
            "citations": citations.get(evidence_key, []) if include_details else [],
            "revisionStatus": relation.get("_revision_status") or "",
            "revisionId": relation.get("_revision_original_id"),
            "editableTarget": {
                "table": "Relationships",
                "id": relation.get("_revision_original_id") or relation.get("id"),
                "editorType": "institution_relation" if band == "institution" else "staff_relation",
                "values": {
                    "subject_id": relation.get("source_timepoint_id"),
                    "object_id": relation.get("target_timepoint_id"),
                    "relation_type": relation.get("relation_type") or "前后演变",
                    "quotation": relation.get("quotation") or "",
                },
            },
            "uncertainty": "；".join(filter(None, [
                "方向未定" if source_id is None or target_id is None else "",
                "具体类型未定" if unclassified_evolution else "",
            ])),
        })

    # Timepoints supply lifecycle, ordinary duty records and official/rank changes.
    # 机构树的 visible 不包含官职，但编制带必须继续读取当前可见机构所属官职
    # 的时间点，否则职级和官/吏类型变化永远不会进入事件带。
    event_entity_ids = set(visible)
    official_orgs = {}
    for edge in staff_edges:
        if edge.get("org") not in visible or edge.get("official") is None:
            continue
        official_orgs.setdefault(int(edge["official"]), set()).add(int(edge["org"]))
    event_entity_ids.update(
        int(edge["official"])
        for edge in staff_edges
        if edge.get("org") in visible and edge.get("official") is not None
    )
    for entity_id in event_entity_ids:
        entity = entities.get(entity_id, {})
        point_buckets = payload.get("timepoints", {})
        entity_points = point_buckets.get(entity_id)
        if entity_points is None:
            entity_points = point_buckets.get(str(entity_id), [])
        for point in entity_points or []:
            if point.get("time_type") == "pre_song":
                continue
            if (
                entity.get("type") == "机构"
                and point.get("event_type") in {"establish", "restore", "abolish"}
            ):
                # 机构存废由上方主线的三角形完整表达，信息带不再重复。
                continue
            event = str(point.get("event") or point.get("quotation") or "").strip()
            if not event:
                continue
            hierarchy_change = hierarchy_change_by_timepoint.get(point.get("id"))
            if hierarchy_change is not None:
                consumed_hierarchy_changes.add(hierarchy_change["key"])
                band, subtype = "institution", "structure_change"
            else:
                band, subtype = _composite_event_band(
                    str(point.get("event_type") or ""), event, entity.get("type", "机构")
                )
                if entity.get("type") == "机构" and band == "institution" and subtype == "evolution":
                    # 普通机构记载不是结构演变，不能仅因主体是机构就放上结构时间轴。
                    continue
            if band == "institution" and point.get("id") in explicit_institution_timepoint_ids:
                # 同一演变已有关系级事件时，关系优先；时间点只作为该关系的端点证据。
                continue
            key = f"T{point.get('id')}"
            is_official = entity.get("type") == "官职"
            if hierarchy_change is not None:
                source_endpoints = [endpoint(hierarchy_change["previousParentId"])]
                target_endpoints = [endpoint(hierarchy_change["nextParentId"])]
                evidence_keys = list(dict.fromkeys(filter(None, [
                    key,
                    f"R{hierarchy_change['previousRelationId']}"
                    if hierarchy_change.get("previousRelationId") is not None else None,
                    f"R{hierarchy_change['relationId']}"
                    if hierarchy_change.get("relationId") is not None else None,
                ])))
            else:
                source_endpoints = (
                    [endpoint(org_id) for org_id in sorted(official_orgs.get(entity_id, set()))]
                    if is_official else [endpoint(entity_id)]
                )
                target_endpoints = [endpoint(entity_id)] if is_official else []
                evidence_keys = [key]
            add_event({
                "id": key,
                "band": band,
                "category": subtype,
                "subtype": "改隶" if hierarchy_change is not None else point.get("event_type") or subtype,
                "subject": endpoint(entity_id),
                "sourceEndpoints": source_endpoints,
                "targetEndpoints": target_endpoints,
                "yearStart": point.get("year_start"),
                "yearEnd": point.get("year_end") or point.get("year_start"),
                "month": point.get("month"),
                "day": point.get("day"),
                "isLeapMonth": bool(point.get("is_leap_month")),
                "eventTime": point.get("raw_time") or point.get("time") or "",
                "displayTitle": (
                    transition_title(source_endpoints, target_endpoints)
                    if hierarchy_change is not None else event
                ),
                "displaySummary": "改隶" if hierarchy_change is not None else event,
                "iconType": (
                    "affiliation_change"
                    if hierarchy_change is not None or point.get("event_type") == "affiliation_change"
                    else "record"
                ),
                "evidenceKeys": evidence_keys,
                "citations": [
                    citation
                    for evidence_key in evidence_keys
                    for citation in citations.get(evidence_key, [])
                ] if include_details else [],
                "revisionStatus": point.get("_revision_status") or "",
                "revisionId": point.get("_revision_original_id"),
                "editableTarget": {
                    "table": "Timepoints",
                    "id": point.get("_revision_original_id") or point.get("id"),
                    "editorType": (
                        "staff_timepoint" if band == "staff" else "institution_timepoint"
                    ),
                    "values": {
                        "entity_id": point.get("entity_id") or entity_id,
                        "time": point.get("time") or point.get("raw_time") or "",
                        "event": point.get("event") or "",
                        "event_type": point.get("event_type") or "record",
                        "lifecycle_effect": point.get("lifecycle_effect") or "preserve",
                        "attr_category": point.get("attr_category") or "",
                        "attr_officer_type": point.get("attr_officer_type") or "",
                        "attr_grade": point.get("attr_grade") or "",
                        "quotation": point.get("quotation") or "",
                    },
                },
                "uncertainty": "",
            })

    # 若上下级关系已经明确发生变更、但新的下级时间点没有可显示文字，仍在
    # 机构信息带生成一条只读事件；不要把它重新塞回机构演变主线。
    for change in hierarchy_changes:
        if change["key"] in consumed_hierarchy_changes or change["childId"] not in visible:
            continue
        child = endpoint(change["childId"])
        source_endpoints = [endpoint(change["previousParentId"])]
        target_endpoints = [endpoint(change["nextParentId"])]
        evidence_keys = list(dict.fromkeys(filter(None, [
            f"R{change['previousRelationId']}"
            if change.get("previousRelationId") is not None else None,
            f"R{change['relationId']}" if change.get("relationId") is not None else None,
            f"T{change['childTimepointId']}"
            if change.get("childTimepointId") is not None else None,
        ])))
        add_event({
            "id": f"H:{change['key']}",
            "band": "institution",
            "category": "structure_change",
            "subtype": "改隶",
            "subject": child,
            "sourceEndpoints": source_endpoints,
            "targetEndpoints": target_endpoints,
            "yearStart": change["year"],
            "yearEnd": change["year"],
            "eventTime": f"{change['year']}年",
            "displayTitle": transition_title(source_endpoints, target_endpoints),
            "displaySummary": "改隶",
            "iconType": "affiliation_change",
            "evidenceKeys": evidence_keys,
            "citations": [
                citation
                for evidence_key in evidence_keys
                for citation in citations.get(evidence_key, [])
            ] if include_details else [],
            "revisionStatus": "",
            "revisionId": None,
            "editableTarget": None,
            "uncertainty": "",
        })

    for edge in payload.get("staffEdges", []):
        if edge.get("org") not in visible:
            continue
        official = endpoint(edge["official"])
        key = f"R{edge.get('id')}"
        states = edge.get("states") or []
        editable_state = next(
            (state for state in states if state.get("id") == edge.get("id")),
            states[0] if states else {},
        )
        add_event({
            "id": f"S{edge.get('id')}",
            "band": "staff",
            "category": "staff_composition",
            "subtype": "编制隶属",
            "subject": official,
            "sourceEndpoints": [endpoint(edge["org"])],
            "targetEndpoints": [official],
            "yearStart": (edge.get("periods") or [{}])[0].get("start"),
            "yearEnd": (edge.get("periods") or [{}])[0].get("end"),
            "eventTime": "",
            "displayTitle": f"{official['title']}编制",
            "displaySummary": f"{edge.get('staff_quota') or '员额未载'}，{edge.get('staff_type') or '人员类型未定'}",
            "iconType": "record",
            "evidenceKeys": [key],
            "citations": citations.get(key, []) if include_details else [],
            "revisionStatus": edge.get("_revision_status") or "",
            "revisionId": edge.get("_revision_original_id"),
            "editableTarget": {
                "table": "Relationships",
                "id": edge.get("_revision_original_id") or editable_state.get("id") or edge.get("id"),
                "editorType": "staff_relation",
                "values": {
                    "subject_id": editable_state.get("subject_timepoint_id"),
                    "object_id": editable_state.get("object_timepoint_id"),
                    "relation_type": "编制隶属",
                    "staff_quota": edge.get("staff_quota") or "",
                    "staff_type": edge.get("staff_type") or "",
                },
            },
            "uncertainty": "年代未定" if not edge.get("periods") else "",
        })

    for band in bands.values():
        band.sort(key=lambda event: (event.get("yearStart") is None, event.get("yearStart") or 0, str(event["id"])))
    return {
        "focus": {
            "entityId": int(focus["id"]),
            "title": focus.get("title", ""),
            "type": focus.get("type", "机构"),
            "hierarchyPath": hierarchy_path,
        },
        "snapshotYear": year,
        "nodes": nodes,
        "bands": bands,
    }


def get_composite_events_payload(
    focus_entity_id: int,
    year: int | None,
    include_details: bool,
) -> bytes:
    fingerprint = _database_fingerprint()
    cache_key = (int(focus_entity_id), year, bool(include_details))
    with _cache_lock:
        if _cache.get("fingerprint") != fingerprint:
            _cache.clear()
            _cache["fingerprint"] = fingerprint
        composite_cache = _cache.setdefault("composite_events", {})
        if cache_key not in composite_cache:
            composite_cache[cache_key] = json.dumps(
                build_composite_events_payload(
                    int(focus_entity_id), year, bool(include_details)
                ),
                ensure_ascii=False,
            ).encode("utf-8")
            # Keep recent navigation fast without retaining an unbounded set
            # of focus/year combinations for the lifetime of the service.
            while len(composite_cache) > 96:
                composite_cache.pop(next(iter(composite_cache)))
        return composite_cache[cache_key]


_institution_evolution_service = InstitutionEvolutionService(
    script=HERE / "scripts/build_institution_direct.mjs",
    entries_db=lambda: ENTRIES_DB,
    fingerprint=lambda: _database_fingerprint(),
    core_payload=lambda: get_core_payload(),
    entity_details=lambda entity_id: get_entity_details_payload(entity_id),
)


# 草稿预览：有未提交的草稿时，沿革图从“正式库 + 当前草稿”的临时副本生成，加入草稿即可看到，
# 不必先提交；正式库不动。副本按“正式库指纹 + 草稿指纹”缓存，草稿或正式库一变就重建。
_draft_preview_lock = threading.Lock()
_draft_preview = {"key": None, "db": None, "core": None}


def _current_draft_preview():
    store = get_revision_store()
    draft = store.draft_key()
    if draft is None:
        return None
    key = f"{_database_fingerprint()}:{draft}"
    with _draft_preview_lock:
        if _draft_preview["key"] != key:
            folder = Path(tempfile.gettempdir()) / "song-bureaucracy-draft-preview"
            folder.mkdir(exist_ok=True)
            target = folder / f"{ENTRIES_DB.stem}.draft-{draft}.db"
            if not store.write_draft_database(target):
                return None
            core = json.dumps(build_payload(include_details=False, entries_db=target), ensure_ascii=False).encode("utf-8")
            previous = _draft_preview["db"]
            _draft_preview.update(key=key, db=target, core=core)
            if previous and previous != target:
                previous.unlink(missing_ok=True)
        return dict(_draft_preview)


_draft_evolution_service = InstitutionEvolutionService(
    script=HERE / "scripts/build_institution_direct.mjs",
    entries_db=lambda: _draft_preview["db"],
    fingerprint=lambda: _draft_preview["key"],
    core_payload=lambda: _draft_preview["core"],
    entity_details=lambda entity_id: get_entity_details_payload(entity_id),
)


def get_institution_evolution_payload(entity_id: int) -> bytes:
    if _current_draft_preview() is not None:
        return _draft_evolution_service.get(entity_id)
    return _institution_evolution_service.get(entity_id)


_phase_summary_services = {}
_phase_summary_lock = threading.Lock()


def get_phase_summary_payload(entity_id: int, *, generate=False, force=False, calls=False) -> dict:
    package = json.loads(get_phase_evidence_payload(entity_id))
    cache_path = ENTRIES_DB.with_name(f"{ENTRIES_DB.stem}.phase-summaries.db")
    with _phase_summary_lock:
        service = _phase_summary_services.get(str(cache_path))
        if service is None:
            service = PhaseSummaryService(cache_path)
            _phase_summary_services[str(cache_path)] = service
    result = service.calls(package) if calls else service.get(package, generate=generate, force=force)
    if package["sourceVersion"] != _database_fingerprint():
        raise InstitutionEvolutionError("数据已更新，请重试", status=409,
                                        code="source_changed", retryable=True)
    return {**result, "rootEntityId": entity_id, "sourceVersion": package["sourceVersion"]}


def get_phase_evidence_payload(entity_id: int) -> bytes:
    version = _database_fingerprint()
    bundle = json.loads(get_institution_evolution_payload(entity_id))
    package = build_phase_evidence_package(bundle["data"], bundle["entries"], source_version=version)
    if _database_fingerprint() != version:
        raise InstitutionEvolutionError("数据已更新，请重试", status=409,
                                        code="source_changed", retryable=True)
    return json.dumps(package, ensure_ascii=False, allow_nan=False).encode("utf-8")


def get_entity_details_payload(entity_id: int) -> bytes:
    fingerprint = _database_fingerprint()
    with _cache_lock:
        if _cache.get("fingerprint") != fingerprint:
            _cache.clear()
            _cache["fingerprint"] = fingerprint
        details = _cache.setdefault("entity_details", {})
        if entity_id not in details:
            details[entity_id] = json.dumps(
                build_entity_details(entity_id), ensure_ascii=False
            ).encode("utf-8")
        return details[entity_id]


def get_relation_details_payload(relation_id: int) -> bytes:
    fingerprint = _database_fingerprint()
    with _cache_lock:
        if _cache.get("fingerprint") != fingerprint:
            _cache.clear()
            _cache["fingerprint"] = fingerprint
        details = _cache.setdefault("relation_details", {})
        if relation_id not in details:
            details[relation_id] = json.dumps(
                build_relation_details(relation_id), ensure_ascii=False
            ).encode("utf-8")
        return details[relation_id]


def get_version() -> bytes:
    details = {"version": _database_fingerprint()}
    # 便于确认审查工具的关系软删除是否写进了本服务正在读取的这个库。
    try:
        entries = _connect(ENTRIES_DB)
        try:
            details["softDeletedRelationships"] = len(soft_deleted_relationship_ids(entries))
        finally:
            entries.close()
    except (sqlite3.Error, SystemExit):
        details["softDeletedRelationships"] = None
    return json.dumps(details, ensure_ascii=False).encode("utf-8")


def get_revision_store() -> RevisionStore:
    if _revision_store is None:
        raise RuntimeError("修订工作区尚未初始化")
    return _revision_store


CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
}


class Handler(BaseHTTPRequestHandler):
    server_version = "Ch1t12DesignVis/0.1"

    def log_message(self, fmt, *args):  # 安静一点
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _send(
        self,
        code: int,
        body: bytes,
        content_type: str,
        cache_control: str = "no-store",
        content_encoding: str | None = None,
    ):
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache_control)
        if content_encoding:
            self.send_header("Content-Encoding", content_encoding)
            self.send_header("Vary", "Accept-Encoding")
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, code: int, payload):
        self._send(
            code,
            json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            "application/json; charset=utf-8",
        )

    def _read_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as exc:
            raise RevisionError("Content-Length 不合法", code="INVALID_CONTENT_LENGTH") from exc
        if length <= 0:
            return {}
        if length > 2 * 1024 * 1024:
            raise RevisionError("请求体超过 2 MB", code="PAYLOAD_TOO_LARGE", status=413)
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise RevisionError("请求体不是有效 JSON", code="INVALID_JSON") from exc
        if not isinstance(payload, dict):
            raise RevisionError("请求体必须是 JSON 对象", code="INVALID_JSON_OBJECT")
        return payload

    def _revision_call(self, callback):
        try:
            self._send_json(200, callback())
        except RevisionError as exc:
            self._send_json(exc.status, exc.payload())
        except Exception as exc:  # noqa: BLE001
            import traceback
            traceback.print_exc()
            self._send_json(500, {"error": str(exc), "code": "INTERNAL_ERROR"})

    def _evidence_call(self, callback):
        try:
            self._send_json(200, callback())
        except EvidenceReviewError as exc:
            self._send_json(exc.status, exc.payload())
        except Exception:  # noqa: BLE001
            import traceback
            traceback.print_exc()
            self._send_json(500, {
                "error": "引文核验暂时无法完成",
                "code": "service_unavailable",
                "retryable": True,
            })

    def do_GET(self):
        request_url = urlparse(self.path)
        path = request_url.path
        query = parse_qs(request_url.query)
        if path == "/api/source-links":
            try:
                payload = lookup_source_links(SOURCE_LINKS_DB, query.get("text", [""])[0],
                                              query.get("book", [""])[0], query.get("locator", [""])[0])
                self._send_json(200, payload)
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)})
            except Exception:
                self._send_json(503, {"error": "古籍关联库暂时不可用"})
            return
        scan_match = re.fullmatch(r"/api/dictionary-page/(\d+)\.png", path)
        if scan_match:
            try:
                body = page_image(int(scan_match[1]), REPO_ROOT)
                self.send_response(200)
                self.send_header("Content-Type", "image/png")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except (FileNotFoundError, OSError, RuntimeError) as exc:
                self._send_json(404, {"error": str(exc)})
            return
        delete_entity_match = re.fullmatch(r"/api/revisions/entities/([0-9]+)/delete-preview", path)
        if delete_entity_match:
            self._revision_call(lambda: get_revision_store().delete_entity_preview(int(delete_entity_match.group(1))))
            return
        if path == "/api/revisions/state":
            self._revision_call(lambda: get_revision_store().state())
            return
        if path == "/api/revisions/draft/preview":
            self._revision_call(lambda: get_revision_store().preview())
            return
        if path == "/api/revisions/commits":
            self._revision_call(lambda: get_revision_store().list_commits())
            return
        commit_match = re.fullmatch(r"/api/revisions/commits/([0-9a-f]{64})", path)
        if commit_match:
            self._revision_call(lambda: get_revision_store().get_commit(commit_match.group(1)))
            return
        design_files = {
            "/api/design/hierarchy.svg": DESIGN_HIERARCHY_SVG,
            "/api/design/composition.svg": DESIGN_COMPOSITION_SVG,
            "/api/design/timeline.svg": DESIGN_TIMELINE_SVG,
            "/api/design/fzqing.ttf": DESIGN_FZQING_FONT,
            "/api/design/adobe-song.otf": DESIGN_ADOBE_SONG_FONT,
        }
        if path in design_files:
            content_type = {
                ".svg": "image/svg+xml",
                ".ttf": "font/ttf",
                ".otf": "font/otf",
            }.get(design_files[path].suffix.lower(), "application/octet-stream")
            cache_control = (
                "public, max-age=31536000, immutable"
                if query.get("v")
                else "public, max-age=300"
            )
            self._send(
                200,
                design_files[path].read_bytes(),
                content_type,
                cache_control=cache_control,
            )
            return
        calls_match = re.fullmatch(r"/api/institution-evolution/(\d+)/phases/calls", path)
        if calls_match:
            try:
                self._send_json(200, get_phase_summary_payload(int(calls_match.group(1)), calls=True))
            except (PhaseSummaryError, InstitutionEvolutionError) as exc:
                self._send_json(exc.status, {"error": str(exc), "code": exc.code, "retryable": exc.retryable})
            except Exception:
                self._send_json(500, {"error": "模型调用记录暂时不可用", "code": "call_history_failed", "retryable": True})
            return
        phase_match = re.fullmatch(r"/api/institution-evolution/(\d+)/phases", path)
        if phase_match:
            try:
                self._send_json(200, get_phase_summary_payload(int(phase_match.group(1))))
            except (PhaseSummaryError, InstitutionEvolutionError) as exc:
                self._send_json(exc.status, {"error": str(exc), "code": exc.code, "retryable": exc.retryable})
            except Exception:
                self._send_json(500, {"error": "阶段摘要暂时不可用", "code": "phase_failed", "retryable": True})
            return
        evolution_match = re.fullmatch(r"/api/institution-evolution/(\d+)(/phase-evidence)?", path)
        if evolution_match:
            try:
                payload_fn = get_phase_evidence_payload if evolution_match.group(2) else get_institution_evolution_payload
                self._send(200, payload_fn(int(evolution_match.group(1))),
                           "application/json; charset=utf-8", cache_control="no-store")
            except InstitutionEvolutionError as exc:
                self._send_json(exc.status, {"error": str(exc), "code": exc.code, "retryable": exc.retryable})
            except Exception:
                self._send_json(500, {"error": "沿革数据暂时无法生成", "code": "generation_failed", "retryable": True})
            return
        detail_match = re.fullmatch(r"/api/details/entity/(\d+)", path)
        if detail_match:
            try:
                requested_version = query.get("v", [""])[0]
                current_version = _database_fingerprint()
                self._send(
                    200,
                    get_entity_details_payload(int(detail_match.group(1))),
                    "application/json; charset=utf-8",
                    cache_control=(
                        "public, max-age=31536000, immutable"
                        if requested_version == current_version
                        else "no-store"
                    ),
                )
            except Exception as exc:  # noqa: BLE001
                self._send_json(404 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
            return
        cbdb_match = re.fullmatch(r"/api/cbdb/entity/(\d+)", path)
        if cbdb_match:
            try:
                entity_id = int(cbdb_match.group(1))
                connection = _connect(ENTRIES_DB)
                try:
                    row = connection.execute("SELECT title FROM Entities WHERE id = ?", (entity_id,)).fetchone()
                finally:
                    connection.close()
                if row is None:
                    raise ValueError(f"实体不存在: {entity_id}")
                self._send_json(200, CBDB.entity_payload(entity_id, row[0]))
            except Exception as exc:  # noqa: BLE001
                self._send_json(404 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
            return
        cbdb_posting_match = re.fullmatch(r"/api/cbdb/posting/(\d+)/(\d+)", path)
        if cbdb_posting_match:
            try:
                self._send_json(200, CBDB.posting_record(int(cbdb_posting_match.group(1)), int(cbdb_posting_match.group(2))))
            except Exception as exc:  # noqa: BLE001
                self._send_json(404 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
            return
        relation_detail_match = re.fullmatch(r"/api/details/relation/(\d+)", path)
        if relation_detail_match:
            try:
                requested_version = query.get("v", [""])[0]
                current_version = _database_fingerprint()
                self._send(
                    200,
                    get_relation_details_payload(int(relation_detail_match.group(1))),
                    "application/json; charset=utf-8",
                    cache_control=(
                        "public, max-age=31536000, immutable"
                        if requested_version == current_version
                        else "no-store"
                    ),
                )
            except Exception as exc:  # noqa: BLE001
                self._send_json(404 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
            return
        if path == "/api/dictionary/entry":
            try:
                self._send_json(200, build_dictionary_entry(query.get("title", [""])[0]))
            except Exception as exc:  # noqa: BLE001
                self._send_json(404 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
            return
        if path == "/data/song-bureaucracy-core.json":
            try:
                requested_version = query.get("v", [""])[0]
                current_version = _database_fingerprint()
                body, encoding = get_core_encoded(self.headers.get("Accept-Encoding", ""))
                self._send(
                    200,
                    body,
                    "application/json; charset=utf-8",
                    cache_control=(
                        "public, max-age=31536000, immutable"
                        if requested_version == current_version
                        else "no-store"
                    ),
                    content_encoding=encoding,
                )
            except Exception as exc:  # noqa: BLE001
                import traceback
                traceback.print_exc()
                self._send(500, json.dumps({"error": str(exc)}).encode(), "application/json")
            return
        if path in (
            "/api/data",
            "/api/data.json",
            "/data/song-bureaucracy.json",
        ):
            try:
                requested_version = query.get("v", [""])[0]
                current_version = _database_fingerprint()
                cache_control = (
                    "public, max-age=31536000, immutable"
                    if requested_version == current_version
                    else "no-store"
                )
                self._send(
                    200,
                    get_payload(),
                    "application/json; charset=utf-8",
                    cache_control=cache_control,
                )
            except Exception as exc:  # noqa: BLE001
                import traceback
                traceback.print_exc()
                self._send(500, json.dumps({"error": str(exc)}).encode(), "application/json")
            return
        if path == "/api/version":
            self._send(200, get_version(), "application/json; charset=utf-8")
            return
        if path == "/api/composite-events":
            try:
                focus_text = query.get("focus_entity_id", [""])[0]
                if not focus_text or not re.fullmatch(r"\d+", focus_text):
                    raise ValueError("focus_entity_id 必须是机构或官职 ID")
                year_text = query.get("year", [""])[0]
                year = int(year_text) if year_text and re.fullmatch(r"-?\d+", year_text) else None
                include_details = query.get("include_details", ["0"])[0] in {"1", "true", "yes"}
                self._send(
                    200,
                    get_composite_events_payload(int(focus_text), year, include_details),
                    "application/json; charset=utf-8",
                    cache_control="no-store",
                )
            except Exception as exc:  # noqa: BLE001
                self._send_json(404 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
            return
        if path == "/api/health":
            self._send(200, b'{"ok":true}', "application/json")
            return
        if path in {"/api/evidence-review", "/api/timeline-evidence-review"}:
            timeline_review = path == "/api/timeline-evidence-review"
            target_field = "timeline_event_id" if timeline_review else "timepoint_id"
            review_service = get_timeline_evidence_review_service if timeline_review else get_evidence_review_service
            timepoint_text = query.get(target_field, [""])[0]
            citation_text = query.get("citation_row_id", [""])[0]
            if not re.fullmatch(r"[1-9]\d*", timepoint_text) or not re.fullmatch(r"[1-9]\d*", citation_text):
                self._send_json(400, {
                    "error": "时间点或引文标识不合法",
                    "code": "invalid_request",
                    "retryable": False,
                })
                return
            overrides = None
            if timeline_review and query.get("fields", [""])[0]:
                try:
                    parsed_fields = json.loads(query.get("fields", [""])[0])
                except (UnicodeDecodeError, json.JSONDecodeError):
                    parsed_fields = None
                if isinstance(parsed_fields, dict):
                    overrides = parsed_fields
            try:
                cached = review_service().cached_review(
                    int(timepoint_text), int(citation_text), overrides
                )
            except EvidenceReviewError as exc:
                self._send_json(exc.status, exc.payload())
                return
            if cached is None:
                self._send_json(404, {
                    "error": "尚无持久化核验结果",
                    "code": "review_not_found",
                    "retryable": False,
                })
                return
            self._send_json(200, cached)
            return

        # 静态文件：dist/
        if path in ("", "/"):
            path = "/index.html"
        safe = Path(*[p for p in path.split("/") if p not in ("", "..")])
        target = (DIST_DIR / safe).resolve()
        if not str(target).startswith(str(DIST_DIR.resolve())) or not target.is_file():
            # 缺失的构建资源必须直接 404：不能回退成 index.html。否则浏览器会把
            # HTML 当作脚本执行（还按 assets 规则缓存一年），页面会一直白屏，
            # 而且刷新也救不回来。
            if path.startswith("/assets/"):
                self._send(
                    404,
                    "构建资源不存在，请刷新页面；若仍失败请重新构建 dist/".encode(),
                    "text/plain; charset=utf-8",
                    cache_control="no-store",
                )
                return
            # SPA 回退
            target = DIST_DIR / "index.html"
            if not target.is_file():
                self._send(503, "dist/ 不存在，请先运行 pnpm build".encode(), "text/plain; charset=utf-8")
                return
        ctype = CONTENT_TYPES.get(target.suffix.lower(), "application/octet-stream")
        cache_control = "no-cache"
        if path.startswith("/assets/"):
            cache_control = "public, max-age=31536000, immutable"
        elif target.name == "index.html":
            # 入口 HTML 每次回源：否则刷新可能拿到引用旧资源的旧入口。
            cache_control = "no-store"
        elif target.name == "favicon.svg":
            cache_control = "public, max-age=86400"
        self._send(200, target.read_bytes(), ctype, cache_control=cache_control)

    def do_POST(self):
        path = urlparse(self.path).path
        phase_match = re.fullmatch(r"/api/institution-evolution/(\d+)/phases", path)
        if phase_match:
            origin = self.headers.get("Origin", "")
            if self.headers.get("Sec-Fetch-Site", "").lower() == "cross-site" or (origin and urlparse(origin).netloc != self.headers.get("Host", "")):
                self._send_json(403, {"error": "不允许跨站生成阶段摘要", "code": "forbidden"})
                return
            try:
                body = self._read_json()
                force = body.get("force", False)
                if not isinstance(force, bool):
                    self._send_json(400, {"error": "force 必须为布尔值", "code": "invalid_force", "retryable": False})
                    return
                self._send_json(200, get_phase_summary_payload(int(phase_match.group(1)), generate=True, force=force))
            except RevisionError as exc:
                self._send_json(exc.status, exc.payload())
            except (PhaseSummaryError, InstitutionEvolutionError) as exc:
                self._send_json(exc.status, {"error": str(exc), "code": exc.code, "retryable": exc.retryable})
            except Exception:
                self._send_json(500, {"error": "阶段生成失败，请重试", "code": "phase_failed", "retryable": True})
            return
        if path in {"/api/evidence-review", "/api/timeline-evidence-review"}:
            timeline_review = path == "/api/timeline-evidence-review"
            target_field = "timeline_event_id" if timeline_review else "timepoint_id"
            review_service = get_timeline_evidence_review_service if timeline_review else get_evidence_review_service
            fetch_site = self.headers.get("Sec-Fetch-Site", "").lower()
            origin = self.headers.get("Origin", "")
            host = self.headers.get("Host", "")
            if fetch_site == "cross-site" or (origin and urlparse(origin).netloc != host):
                self._send_json(403, {
                    "error": "不允许跨站调用引文核验",
                    "code": "forbidden",
                    "retryable": False,
                })
                return
            if not allow_evidence_request(self.client_address[0], self.headers.get("Cookie", "")):
                self._send_json(429, {
                    "error": "引文核验请求过于频繁，请稍后重试",
                    "code": "busy",
                    "retryable": True,
                })
                return
            content_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
            if content_type != "application/json":
                self._send_json(415, {
                    "error": "请求必须使用 application/json",
                    "code": "invalid_content_type",
                    "retryable": False,
                })
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                length = 0
            if length <= 0 or length > 8192:
                self._send_json(413 if length > 8192 else 400, {
                    "error": "引文核验请求体不合法",
                    "code": "invalid_request",
                    "retryable": False,
                })
                return
            try:
                payload = json.loads(self.rfile.read(length).decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self._send_json(400, {
                    "error": "引文核验请求体不合法",
                    "code": "invalid_request",
                    "retryable": False,
                })
                return
            required_keys = {target_field, "citation_row_id"}
            allowed_keys = required_keys | ({"fields"} if timeline_review else set())
            if (not isinstance(payload, dict) or not required_keys.issubset(payload)
                    or not set(payload).issubset(allowed_keys)):
                self._send_json(400, {
                    "error": "引文核验请求字段不合法",
                    "code": "invalid_request",
                    "retryable": False,
                })
                return
            # fields 是界面上的当前值（可能含未提交修订）：只允许覆盖被核验字段，
            # 引文、词条原文与对象名称仍由服务端从库里读。
            overrides = payload.get("fields") if timeline_review else None
            if overrides is not None and not isinstance(overrides, dict):
                self._send_json(400, {
                    "error": "字段当前值格式不合法",
                    "code": "invalid_request",
                    "retryable": False,
                })
                return
            timepoint_id = payload.get(target_field)
            citation_row_id = payload.get("citation_row_id")
            if (
                isinstance(timepoint_id, bool) or not isinstance(timepoint_id, int)
                or isinstance(citation_row_id, bool) or not isinstance(citation_row_id, int)
                or timepoint_id <= 0 or citation_row_id <= 0
            ):
                self._send_json(400, {
                    "error": "时间点或引文标识不合法",
                    "code": "invalid_request",
                    "retryable": False,
                })
                return
            self._evidence_call(lambda: review_service().review(
                timepoint_id, citation_row_id, overrides
            ))
            return
        payload_cache = None

        def body():
            nonlocal payload_cache
            if payload_cache is None:
                payload_cache = self._read_json()
            return payload_cache

        routes = {
            "/api/revisions/draft/operations": lambda: get_revision_store().add_group(body()),
            "/api/revisions/draft/undo": lambda: get_revision_store().undo(),
            "/api/revisions/draft/redo": lambda: get_revision_store().redo(),
            "/api/revisions/draft/discard": lambda: get_revision_store().discard(),
            "/api/revisions/commit": lambda: get_revision_store().commit(body().get("summary", ""), origin="manual"),
            "/api/revisions/restore-preview": lambda: get_revision_store().restore_preview(
                body().get("target_hash", "")
            ),
            "/api/revisions/restore": lambda: get_revision_store().restore(
                body().get("target_hash", ""), body().get("summary")
            ),
            "/api/revisions/normalize-time": lambda: _normalized_time_payload(
                str(body().get("time", ""))
            ),
        }
        callback = routes.get(path)
        if callback is None:
            self._send_json(404, {"error": "接口不存在", "code": "NOT_FOUND"})
            return
        self._revision_call(callback)

    def do_DELETE(self):
        path = urlparse(self.path).path
        commit_match = re.fullmatch(r"/api/revisions/commits/([0-9a-f]{64})", path)
        if commit_match:
            self._revision_call(lambda: get_revision_store().delete_commit(commit_match.group(1)))
            return
        match = re.fullmatch(r"/api/revisions/draft/operations/([A-Za-z0-9:_-]+)", path)
        if not match:
            self._send_json(404, {"error": "接口不存在", "code": "NOT_FOUND"})
            return
        self._revision_call(lambda: get_revision_store().remove_group(match.group(1)))


class BoundedThreadingHTTPServer(ThreadingHTTPServer):
    """在创建处理线程前执行有界准入，避免慢请求无限堆积线程。"""

    daemon_threads = True

    def __init__(self, *args, max_workers=32, **kwargs):
        super().__init__(*args, **kwargs)
        self._worker_slots = threading.BoundedSemaphore(max_workers)

    def process_request(self, request, client_address):
        if not self._worker_slots.acquire(timeout=0.25):
            body = json.dumps({
                "error": "服务正忙，请稍后重试",
                "code": "busy",
                "retryable": True,
            }, ensure_ascii=False).encode("utf-8")
            response = (
                b"HTTP/1.1 503 Service Unavailable\r\n"
                b"Content-Type: application/json; charset=utf-8\r\n"
                b"Cache-Control: no-store\r\n"
                + f"Content-Length: {len(body)}\r\n".encode("ascii")
                + b"Connection: close\r\n\r\n"
                + body
            )
            try:
                request.sendall(response)
            finally:
                self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self._worker_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._worker_slots.release()


def main():
    global ENTRIES_DB, DICT_DB, DICT_TABLE, EVIDENCE_REVIEWS_DB, SOURCE_LINKS_DB
    global _revision_store, _evidence_review_service

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8650)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--entries-db", type=Path, default=ENTRIES_DB)
    parser.add_argument("--dict-db", type=Path, default=DICT_DB)
    parser.add_argument("--dict-table", default=DICT_TABLE)
    parser.add_argument(
        "--revisions-db",
        type=Path,
        help="旁路版本库路径；默认由 --entries-db 推导为 *.revisions.db",
    )
    parser.add_argument(
        "--evidence-reviews-db",
        type=Path,
        help="引文核验旁路缓存库；默认由 --entries-db 推导为 *.evidence-reviews.db",
    )
    parser.add_argument("--source-links-db", type=Path, help="预计算古籍关联库（只读）")
    args = parser.parse_args()
    SOURCE_LINKS_DB = args.source_links_db.expanduser().resolve() if args.source_links_db else None
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", args.dict_table):
        parser.error("--dict-table 必须是合法的 SQLite 表名")
    ENTRIES_DB = args.entries_db.expanduser().resolve()
    DICT_DB = args.dict_db.expanduser().resolve()
    DICT_TABLE = args.dict_table
    EVIDENCE_REVIEWS_DB = (
        args.evidence_reviews_db.expanduser().resolve()
        if args.evidence_reviews_db
        else ENTRIES_DB.with_name(f"{ENTRIES_DB.stem}.evidence-reviews.db")
    )
    revisions_db = args.revisions_db.expanduser().resolve() if args.revisions_db else None
    _revision_store = RevisionStore(ENTRIES_DB, _normalized_time_payload, revisions_db)
    _evidence_review_service = EvidenceReviewService(
        ENTRIES_DB,
        dictionary_db_path=DICT_DB,
        dictionary_table=DICT_TABLE,
        cache_db_path=EVIDENCE_REVIEWS_DB,
    )
    server = BoundedThreadingHTTPServer((args.host, args.port), Handler)
    print(f"[server] 结构化数据源: {ENTRIES_DB}")
    print(f"[server] 辞典数据源: {DICT_DB}（表 {DICT_TABLE}）")
    print(f"[server] 版本工作区: {_revision_store.revisions_db}")
    print(f"[server] 引文核验缓存: {EVIDENCE_REVIEWS_DB}")
    print(f"[server] 古籍关联库（只读）: {SOURCE_LINKS_DB or '未启用'}")
    print(f"[server] 服务地址: http://{args.host}:{args.port}/", flush=True)
    threading.Thread(target=_warm_core_encodings, daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
