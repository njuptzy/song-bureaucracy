#!/usr/bin/env python3
"""只读三泳道复合事件视图的数据聚合与时间带归类构建器。"""

from __future__ import annotations

import re

def _period_active(period: dict, year: int | None) -> bool:
    """判断单个 `{start, end}` 时间段在给定截面年份是否处于生效区间内。

    Args:
        period: 含 `start` 与 `end` 键的时间段字典。
        year: 目标截面年份；为 None 时视为不按年份过滤（恒返回 True）。

    Returns:
        在该年份生效时返回 True，否则返回 False。
    """
    if year is None:
        return True
    start = period.get("start")
    end = period.get("end")
    if start is None or end is None:
        return False
    return int(start) <= year <= int(end)


def _edge_active(edge: dict, year: int | None) -> bool:
    """判断一条聚合层级边或编制边在给定截面年份是否有任意时间段处于生效状态。

    Args:
        edge: 含 `periods` 列表的聚合边字典。
        year: 目标截面年份或 None。

    Returns:
        边在该年份有效时返回 True，否则返回 False。
    """
    periods = edge.get("periods") or []
    return any(_period_active(period, year) for period in periods) if year is not None else True


def _hierarchy_change_records(payload: dict) -> list[dict]:
    """从同一子机构的连续有年号上下级隶属状态中推导明确的上级改隶事件记录。

    Args:
        payload: 由 `build_payload` 生成的数据字典。

    Returns:
        推导出的上下级改隶记录字典列表。
    """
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
    """根据关系类型、事件文本与主体实体类型将复合事件归入三带视图对应的泳道与细分子类。

    Args:
        relation_type: 关系类型文本。
        text: 事件或引文描述文本。
        subject_type: 主体实体类型（`'机构'` 或 `'官职'`）。

    Returns:
        二元组 `(band, kind)`，分别为泳道标识（`'duty'`/`'staff'`/`'institution'`）与事件子类型。
    """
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
    """选取有向演变／转移关系的生效时间（优先取非宋前的后继端时间，双端均为宋前时返回 None）。

    Args:
        relation: 单条由 `_build_change_relations` 构造的关系字典。

    Returns:
        选中的时间字典；双端均为宋前背景时返回 None。
    """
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


def build_composite_events_from_payload(
    payload: dict,
    focus_entity_id: int,
    year: int | None,
    include_details: bool = False,
) -> dict:
    """基于已构建的结构化数据负载，为指定焦点实体生成三泳道复合事件视图数据。

    Args:
        payload: `build_payload` 返回的结构化数据字典。
        focus_entity_id: 焦点机构或官职实体整数 ID。
        year: 可选截面过滤年份；为 None 时不按单年过滤树结构。
        include_details: 是否在复合事件中附带底层引文详情字段。

    Returns:
        符合三泳道复合事件契约的响应字典。
    """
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
