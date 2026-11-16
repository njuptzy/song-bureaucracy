#!/usr/bin/env python3
"""可视化首屏核心负载与全量数据负载组装模块（兼容重导出实体／关系详情入口）。

本模块负责组装 `/data/song-bureaucracy-core.json` 与 `/api/data` 所需的实体、时间点、
层级／编制／演变边及机构分类元数据；单实体与单关系的按需详情实现拆分至 `detail_payloads.py`
并在此重导出以保持 100% 向后兼容。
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

from detail_payloads import (  # noqa: E402
    CITATION_PREFIX_BY_TABLE,
    _connect,
    _entity_profile,
    _has_table,
    _relationship_columns,
    _table_columns,
    build_entity_details_from_dbs,
    build_entity_dictionary_bundle_from_dbs,
    build_relation_details_from_dbs,
    soft_deleted_relationship_ids,
)
from dictionary_entries import _dictionary_row_payload  # noqa: E402
from institution_categories import (  # noqa: E402
    INSTITUTION_GROUP_NAMES,
    classify_institution,
    classify_institution_group,
    resolve_source_catalogs,
    resolve_source_order,
)
from normalize_times import (  # noqa: E402
    ERA_YEARS,
    REFERENCE_SOURCES,
    SONG_EMPEROR_REIGNS,
    normalize_time,
)
from timeline_contract import decode_event  # noqa: E402

CHANGE_RELATION_OPTIONAL_COLUMNS = (
    "relation_subtype",
    "change_event_id",
    "relation_group_id",
    "relation_scope",
)
# 数据库文件没有变化时，前端仍可能命中旧的 immutable 首屏缓存。
# 每次改变首屏数据契约时递增此版本，确保新字段立即进入浏览器。
PAYLOAD_SCHEMA_VERSION = "20260915-dictionary-pages-v2"

# 补抽新增的列（tools/post-extraction/migrate_supplement_schema.py）；旧库没有时按空值处理。
SUPPLEMENT_TIMEPOINT_COLUMNS = ("attr_nature", "attr_system")
SUPPLEMENT_RELATION_COLUMNS = ("staff_role", "quota_text", "quantity_kind")
# 官职之间的正副、僚属关系；层级树沿用“上下级机构”的画法一并读取。
HIERARCHY_RELATION_TYPES = ("上下级机构", "官职上下级")


def _event_relationship_refs(event: dict) -> set[int]:
    """从单条统一时间线事件的 `source_record_ids` 字段中提取其引用的 `Relationships` 主键集合。

    Args:
        event: `TimelineEvents` 行或字典。

    Returns:
        关联的关系整数主键集合。
    """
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
    """当结果库缺少 `NormalizedTimes` 表时，实时调用 `normalize_time` 生成前端兼容的时间标准化字典。

    仅泛指整个朝代的记载清空 `year_start`/`year_end` 以避免误参与年度截面计算，仅保留 `period_start`/`period_end` 供展示。

    Args:
        raw_time: 原始纪年文本字符串。

    Returns:
        与前端时间点协议一致的标准化时间字段字典。
    """
    normalized = normalize_time(raw_time or "")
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


def _build_change_relations(
    entries: sqlite3.Connection,
    normalized_by_id: dict[int, dict],
    *,
    include_quotation: bool = True,
) -> list[dict]:
    """从结果库查询全部前后演变及演变子类型关系边，保留双端原始时间结构而不推断缺失年份或分组。

    Args:
        entries: 结果库 SQLite 连接。
        normalized_by_id: `timepoint_id -> 标准化时间字典` 映射。
        include_quotation: 是否包含关系自身的原文引文文本（首屏核心负载设为 False 以减小体积）。

    Returns:
        结构化演变／转移关系字典列表。
    """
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


def build_payload_from_dbs(
    *,
    entries_db: Path,
    dict_db: Path,
    dict_table: str = "chapter1t12",
    include_details: bool = True,
    source_name: str | None = None,
) -> dict:
    """从指定结果库与辞典库组装可视化前端所需的全量（`/api/data`）或首屏核心（`/api/core`）数据负载。

    Args:
        entries_db: 结构化结果库 SQLite 文件路径。
        dict_db: 《宋代官制辞典》SQLite 文件路径。
        dict_table: 辞典表名（默认 `'chapter1t12'`）。
        include_details: 是否附带全量引文、辞典原文与溯源详情（首屏 `/api/core` 传 False）。
        source_name: 可选元数据来源文件名（草稿预览副本库时保留正式库文件名）；省略时取 `entries_db.name`。

    Returns:
        符合前端数据契约的顶层字典负载。
    """
    with closing(_connect(entries_db)) as entries, closing(_connect(dict_db)) as dictionary:
        return _build_payload_from_connections(
            entries,
            dictionary,
            entries_db_name=source_name or entries_db.name,
            dict_table=dict_table,
            include_details=include_details,
        )


def _build_payload_from_connections(
    entries: sqlite3.Connection,
    dictionary: sqlite3.Connection,
    *,
    entries_db_name: str,
    dict_table: str = "chapter1t12",
    include_details: bool = True,
) -> dict:
    """在已打开的结果库与辞典库只读连接上组装前端全量或首屏核心数据负载。

    Args:
        entries: 正式结果库只读连接。
        dictionary: 辞典库只读连接。
        entries_db_name: 写入 `meta.source` 的结果库文件名。
        dict_table: 辞典表名。
        include_details: 是否附带全量详情字段。

    Returns:
        符合前端数据契约的顶层字典负载。

    Raises:
        ValueError: 当存在无法判定分类证据的机构实体时抛出。
    """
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
            **{
                column: (r[column] if column in supplement_point_columns else None) or ""
                for column in SUPPLEMENT_TIMEPOINT_COLUMNS
            },
            **normalized_payload,
        }
        if include_details:
            timepoint["quotation"] = r["quotation"] or ""
        timepoints.setdefault(r["entity_id"], []).append(timepoint)

    def entity_edges(relation_type: str):
        """查询指定关系类型中跨实体的未软删除关系边。"""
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
        """提取关系双端时间点的非空起止年份区间并去重。"""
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
            periods.append({"start": start, "end": end, "time_type": item.get("time_type", "")})
        return periods

    collective_rows = entity_edges("统称与实例")
    collective_entity_ids = {row["subj"] for row in collective_rows}
    collective_instance_edges = [
        {
            "id": row["rid"],
            "collective": row["subj"],
            "instance": row["obj"],
            "periods": periods_for(row),
            "states": [{
                "id": row["rid"],
                "subject_timepoint_id": row["subject_id"],
                "object_timepoint_id": row["object_id"],
            }],
        }
        for row in collective_rows
    ]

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
        hierarchy_by_key[key]["states"].append({
            "id": r["rid"],
            "subject_timepoint_id": r["subject_id"],
            "object_timepoint_id": r["object_id"],
        })
        existing = hierarchy_by_key[key]["periods"]
        for period in periods_for(r):
            if period not in existing:
                existing.append(period)
    hierarchy_edges = list(hierarchy_by_key.values())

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
        staff_by_key[key]["states"].append({
            "id": r["rid"],
            "subject_timepoint_id": r["subject_id"],
            "object_timepoint_id": r["object_id"],
        })
        existing = staff_by_key[key]["periods"]
        for period in periods_for(r):
            if period not in existing:
                existing.append(period)
    staff_edges = list(staff_by_key.values())

    evolution_edges = [
        {
            "id": r["rid"],
            "source": r["subj"],
            "target": r["obj"],
            "periods": periods_for(r),
            "states": [{
                "id": r["rid"],
                "subject_timepoint_id": r["subject_id"],
                "object_timepoint_id": r["object_id"],
            }],
        }
        for r in entity_edges("前后演变")
    ]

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
            key = CITATION_PREFIX_BY_TABLE.get(r["target_table"], "E") + str(r["target_id"])
            citations.setdefault(key, []).append({
                "id": r["id"],
                "citation": r["citation"] or "",
                "quotation": r["quotation"] or "",
                "note": r["note"] or "",
                "conflict_flag": r["conflict_flag"] or 0,
            })

    dict_rows = {}
    dictionary_definitions = {}
    catalogs_by_title = {}
    catalogs_by_page = {}
    catalogs_by_reference = {}
    orders_by_title = {}
    orders_by_page = {}
    orders_by_reference = {}
    query = f'SELECT id, title, catalog, page, text, fields FROM "{dict_table}"'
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
            if source_order is not None and target_id in source_order_by_entity and target_order is None:
                source_order_by_entity[target_id] = (
                    source_order,
                    f"沿{relation_type}继承辞典顺序自实体 #{source_id}",
                )
                changed = True
            elif target_order is not None and source_id in source_order_by_entity and source_order is None:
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
    timeline_events = (
        [decode_event(row) for row in entries.execute("SELECT * FROM TimelineEvents WHERE active=1 ORDER BY id")]
        if _has_table(entries, "TimelineEvents")
        else None
    )
    if timeline_events is not None and deleted_relationship_ids:
        timeline_events = [
            event
            for event in timeline_events
            if not (_event_relationship_refs(event) & deleted_relationship_ids)
        ]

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
                1 for order, _ in source_order_by_entity.values() if order is not None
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
            "source": entries_db_name,
            "yearMin": 960,
            "yearMax": 1279,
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


__all__ = [
    "CHANGE_RELATION_OPTIONAL_COLUMNS",
    "CITATION_PREFIX_BY_TABLE",
    "HIERARCHY_RELATION_TYPES",
    "PAYLOAD_SCHEMA_VERSION",
    "SUPPLEMENT_RELATION_COLUMNS",
    "SUPPLEMENT_TIMEPOINT_COLUMNS",
    "_build_change_relations",
    "_build_payload_from_connections",
    "_connect",
    "_entity_profile",
    "_event_relationship_refs",
    "_has_table",
    "_normalized_time_payload",
    "_relationship_columns",
    "_table_columns",
    "build_entity_details_from_dbs",
    "build_entity_dictionary_bundle_from_dbs",
    "build_payload_from_dbs",
    "build_relation_details_from_dbs",
    "soft_deleted_relationship_ids",
]
