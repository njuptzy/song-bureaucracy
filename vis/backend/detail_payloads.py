#!/usr/bin/env python3
"""实体与关系按需详情负载构建模块（支撑 `/api/details/entity/*`、`/api/details/relation/*` 与沿革侧栏词条包）。

本模块提供结果库只读连接、软删除关系集合查询、补抽档案（别称与时间点事实）提取，
以及按单个实体或单条关系按需组装引文、原文与辞典来源记录的查询函数。
"""

from __future__ import annotations

import json
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

_BACKEND_DIR = Path(__file__).resolve().parent
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from dictionary_entries import (  # noqa: E402
    _build_record_sources,
    _dictionary_row_payload,
    _relationship_source_records,
)

CITATION_PREFIX_BY_TABLE = {
    "Timepoints": "T",
    "Relationships": "R",
    "TimelineEvents": "V",
    "TimepointFacts": "F",
    "EntityAliases": "A",
}


def _connect(path: Path) -> sqlite3.Connection:
    """以 URI 只读模式打开指定 SQLite 数据库文件（文件不存在时终止进程）。

    Args:
        path: SQLite 数据库文件路径。

    Returns:
        配置好 `sqlite3.Row` 的只读 SQLite 连接。
    """
    if not path.exists():
        sys.exit(f"数据库不存在: {path}")
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def soft_deleted_relationship_ids(entries: sqlite3.Connection) -> set[int]:
    """读取旧审查工具在结果库 `RelationshipDeletions` 表中标记为软删除的关系 ID 集合。

    表不存在时安全返回空集合以兼容历史分编库。

    Args:
        entries: 正式结果库只读连接。

    Returns:
        最新动作处于 `'delete'` 状态的关系整数 ID 集合。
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


def _relationship_columns(entries: sqlite3.Connection) -> set[str]:
    """查询结果库 `Relationships` 表当前实际包含的列名集合。

    Args:
        entries: 结果库 SQLite 连接。

    Returns:
        `Relationships` 表的列名字符串集合。
    """
    return {row["name"] for row in entries.execute("PRAGMA table_info(Relationships)")}


def _table_columns(entries: sqlite3.Connection, table: str) -> set[str]:
    """查询结果库中指定数据表实际存在的列名集合。

    Args:
        entries: 结果库 SQLite 连接。
        table: 目标表名。

    Returns:
        该表的列名字符串集合。
    """
    return {row["name"] for row in entries.execute(f"PRAGMA table_info({table})")}


def _has_table(entries: sqlite3.Connection, table: str) -> bool:
    """判断结果库中是否存在给定名称的数据表。

    Args:
        entries: 结果库 SQLite 连接。
        table: 目标表名。

    Returns:
        表存在时返回 True，否则返回 False。
    """
    return entries.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)
    ).fetchone() is not None


def _entity_profile(entries: sqlite3.Connection, entity_id: int) -> tuple[dict, dict]:
    """读取指定实体在补抽表（`EntityAliases`、`TimepointFacts`）中的别称、职掌与任职事实及其关联引文。

    Args:
        entries: 结果库 SQLite 连接。
        entity_id: 目标实体整数主键。

    Returns:
        二元组 `(profile, citations)`，分别为 `{aliases, facts}` 档案字典与按前缀键索引的引文列表字典。
    """
    profile = {"aliases": [], "facts": []}
    citations: dict[str, list] = {}

    def cite(table: str, prefix: str, target_id: int) -> None:
        """按表名与目标主键收集关联引文并写入 `citations` 字典。"""
        rows = entries.execute(
            "SELECT id, citation, quotation, note, conflict_flag FROM Citations"
            " WHERE target_table = ? AND target_id = ? ORDER BY id",
            (table, target_id),
        )
        values = [
            {
                "id": r["id"],
                "citation": r["citation"] or "",
                "quotation": r["quotation"] or "",
                "note": r["note"] or "",
                "conflict_flag": r["conflict_flag"] or 0,
            }
            for r in rows
        ]
        if values:
            citations[prefix + str(target_id)] = values

    if _has_table(entries, "EntityAliases"):
        for r in entries.execute(
            "SELECT id, alias, kind, period, time_role, scope, quotation FROM EntityAliases"
            " WHERE entity_id = ? ORDER BY id",
            (entity_id,),
        ):
            profile["aliases"].append({key: (r[key] if r[key] is not None else "") for key in r.keys()})
            cite("EntityAliases", "A", r["id"])
    if _has_table(entries, "TimepointFacts"):
        for r in entries.execute(
            """SELECT f.id, f.timepoint_id, f.fact_type, f.content, f.holder, f.held_office,
                      f.ref_entity_id, f.quotation, f.raw_time, e.title AS ref_title
               FROM TimepointFacts f JOIN Timepoints t ON t.id = f.timepoint_id
               LEFT JOIN Entities e ON e.id = f.ref_entity_id
               WHERE t.entity_id = ? ORDER BY t.id, f.id""",
            (entity_id,),
        ):
            profile["facts"].append({key: (r[key] if r[key] is not None else "") for key in r.keys()})
            cite("TimepointFacts", "F", r["id"])
    return profile, citations


def build_entity_details_from_dbs(
    entity_id: int,
    *,
    entries_db: Path,
    dict_db: Path,
    dict_table: str = "chapter1t12",
) -> dict:
    """从指定结果库与辞典库构建单个机构或官职实体的完整详情负载。

    Args:
        entity_id: 目标实体整数主键。
        entries_db: 结构化结果库 SQLite 文件路径。
        dict_db: 《宋代官制辞典》SQLite 文件路径。
        dict_table: 辞典表名（默认 `'chapter1t12'`）。

    Returns:
        供 `/api/details/entity/<id>` 返回的实体详情字典。

    Raises:
        ValueError: 当指定的机构或官职实体不存在时抛出。
    """
    with closing(_connect(entries_db)) as entries, closing(_connect(dict_db)) as dictionary:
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
        if _has_table(entries, "TimelineEvents"):
            event_rows = entries.execute(
                "SELECT id, event_evidence_ids FROM TimelineEvents "
                "WHERE entity_id=? OR source_entity_id=? OR target_entity_id=?",
                (entity_id, entity_id, entity_id),
            ).fetchall()
            targets.extend(("TimelineEvents", r["id"]) for r in event_rows)
            evidence_ids = {i for r in event_rows for i in json.loads(r["event_evidence_ids"])}
            if evidence_ids:
                placeholders = ",".join("?" for _ in evidence_ids)
                targets.extend(
                    (r["target_table"], r["target_id"])
                    for r in entries.execute(
                        f"SELECT DISTINCT target_table, target_id FROM Citations WHERE id IN ({placeholders})",
                        list(evidence_ids),
                    )
                )
        for target_table, target_id in set(targets):
            key = CITATION_PREFIX_BY_TABLE.get(target_table, "E") + str(target_id)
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
            f'SELECT title, catalog, page, text, fields FROM "{dict_table}" WHERE title = ? ORDER BY rowid LIMIT 1',
            (entity["title"],),
        ).fetchone()
        # 没有同名词条的实体（如只在“勾院”条中出现的“盐铁、户部勾院”），
        # 沿实体自己的 BuildRecords 找到真实来源词条，不按名称猜测。
        entity_sources = [] if dictionary_row else _build_record_sources(
            entries, dictionary, "Entities", entity_id, dict_table=dict_table, full_sections=True
        )
        profile, profile_citations = _entity_profile(entries, entity_id)
        citations.update(profile_citations)
        return {
            "entityId": entity_id,
            "entityProfiles": {str(entity_id): profile},
            "entityDictionarySources": {str(entity_id): entity_sources},
            "dictionary": {
                entity["title"]: _dictionary_row_payload(dictionary_row, full_sections=True)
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


def build_relation_details_from_dbs(
    relation_id: int,
    *,
    entries_db: Path,
    dict_db: Path,
    dict_table: str = "chapter1t12",
) -> dict:
    """从指定结果库与辞典库构建单条关系的引文与辞典构建来源详情。

    Args:
        relation_id: 目标关系整数主键。
        entries_db: 结构化结果库 SQLite 文件路径。
        dict_db: 《宋代官制辞典》SQLite 文件路径。
        dict_table: 辞典表名（默认 `'chapter1t12'`）。

    Returns:
        供 `/api/details/relation/<id>` 返回的关系详情字典。

    Raises:
        ValueError: 当关系不存在或已被软删除时抛出。
    """
    with closing(_connect(entries_db)) as entries, closing(_connect(dict_db)) as dictionary:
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
                    entries, dictionary, relation_id, dict_table=dict_table
                )
            },
        }


def build_entity_dictionary_bundle_from_dbs(
    entity_id: int,
    *,
    entries_db: Path,
    dict_db: Path,
    dict_table: str = "chapter1t12",
) -> dict:
    """轻量查询沿革图侧栏所需的单个实体本条辞典内容及其 `BuildRecords` 来源词条。

    Args:
        entity_id: 目标实体整数主键。
        entries_db: 结构化结果库 SQLite 文件路径。
        dict_db: 《宋代官制辞典》SQLite 文件路径。
        dict_table: 辞典表名（默认 `'chapter1t12'`）。

    Returns:
        含实体辞典词条与 `entityDictionarySources` 列表的轻量字典。

    Raises:
        ValueError: 当指定的机构或官职实体不存在时抛出。
    """
    with closing(_connect(entries_db)) as entries, closing(_connect(dict_db)) as dictionary:
        entity = entries.execute(
            "SELECT id, title FROM Entities WHERE id = ?", (entity_id,)
        ).fetchone()
        if entity is None:
            raise ValueError(f"机构或官职不存在: {entity_id}")
        dictionary_row = dictionary.execute(
            f'SELECT title, catalog, page, text, fields FROM "{dict_table}" WHERE title = ? ORDER BY rowid LIMIT 1',
            (entity["title"],),
        ).fetchone()
        entity_sources = [] if dictionary_row else _build_record_sources(
            entries, dictionary, "Entities", entity_id, dict_table=dict_table, full_sections=True
        )
        return {
            "entityDictionarySources": {str(entity_id): entity_sources},
            "dictionary": {
                entity["title"]: _dictionary_row_payload(dictionary_row, full_sections=True)
            } if dictionary_row else {},
        }
