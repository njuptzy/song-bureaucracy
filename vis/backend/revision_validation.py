#!/usr/bin/env python3
"""修订存储的层级不变量校验、变更后状态检查与数据库完整性核验混入类。"""

from __future__ import annotations

import json
import re
import sqlite3
import sys
from pathlib import Path

_BACKEND_DIR = Path(__file__).resolve().parent
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from revision_schema import (  # noqa: E402
    EVENT_TYPES,
    LIFECYCLE_EFFECTS,
    ROW_KEYS,
    SUPPORTED_TABLES,
    RevisionError,
    check_relation_subtype,
    editable_relation_kind,
    token,
    validate_event,
)


class RevisionValidationMixin:
    """封装机构层级环路与自指检查、草稿变更后跨表不变量校验及提交前后 SQLite 完整性核验。"""

    def _hierarchy_errors(self, state: dict, changed_ids: set[str]) -> list[str]:
        """按年份有向图校验本次编辑涉及的上下级机构关系是否引入同代循环隶属或悬空端点。

        仅阻止由本次编辑边参与构成的环路或含未定年边的潜在环路，忽略无关历史旧数据。

        Args:
            state: 重放草稿后的内存态全表字典。
            changed_ids: 本次变更涉及的关系 ID 字符串集合。

        Returns:
            检测到的层级校验错误消息列表；全部合法时返回空列表。
        """
        changed = {key: state["Relationships"][key] for key in changed_ids
                   if key in state["Relationships"]
                   and state["Relationships"][key].get("relation_type") == "上下级机构"}
        if not changed:
            return []
        errors = []
        for key, row in changed.items():
            points = [state["Timepoints"].get(token(row.get(field))) for field in ("subject_id", "object_id")]
            if not all(points):
                errors.append(f"上下级关系 {key} 的端点不存在")
                continue
            entities = [state["Entities"].get(token(point.get("entity_id"))) for point in points]
            if not all(entity and entity.get("type") == "机构" for entity in entities):
                errors.append(f"上下级关系 {key} 两端必须都是机构")
            elif token(points[0]["entity_id"]) == token(points[1]["entity_id"]):
                errors.append(f"上下级关系 {key} 不能将机构设为自己的上级")
        if errors:
            return errors
        moments, normalized_cache, normalized_points = {}, {}, {}
        for key, point in state["Timepoints"].items():
            raw_time = point.get("time") or ""
            if raw_time not in normalized_cache:
                normalized_cache[raw_time] = self.normalizer(raw_time)
            normalized = normalized_cache[raw_time]
            normalized_points[key] = normalized
            year = normalized.get("year_start")
            if year is not None and normalized.get("time_type") in {"exact", "range", "bounded"}:
                if normalized.get("time_type") == "bounded":
                    moments[key] = (normalized.get("year_end") or year, 0, 0, 0)
                else:
                    month = normalized.get("month") or 0
                    moments[key] = (year, month, (normalized.get("is_leap_month") or 0) if month else 0,
                                    (normalized.get("day") or 0) if month else 0)
        edges, possible_graph, unknown_edges = [], {}, set()
        for key, row in state["Relationships"].items():
            if row.get("relation_type") != "上下级机构":
                continue
            s, o = token(row.get("subject_id")), token(row.get("object_id"))
            if s not in state["Timepoints"] or o not in state["Timepoints"]:
                continue
            parent = token(state["Timepoints"][s]["entity_id"])
            child = token(state["Timepoints"][o]["entity_id"])
            # snapshot.relationEffectiveYear uses whichever endpoints are dated;
            # a single dated endpoint already supplies the relationship moment.
            endpoint_moments = [moments[key] for key in (s, o) if key in moments]
            unknown = not endpoint_moments
            possible_graph.setdefault(parent, []).append((child, unknown))
            if unknown:
                unknown_edges.add(key)
            if unknown:
                continue
            child_event = state["Timepoints"][o].get("event") or ""
            additive = "附属机构" in child_event and not re.search(r"改隶|转隶|改归", child_event)
            group = (child, parent if additive else None)
            edges.append((key, parent, child, max(endpoint_moments), group))
        if unknown_edges:
            for key, row in changed.items():
                parent = token(state["Timepoints"][token(row["subject_id"])]["entity_id"])
                child = token(state["Timepoints"][token(row["object_id"])]["entity_id"])
                pending, seen = [(child, key in unknown_edges)], set()
                while pending:
                    node, unknown = pending.pop()
                    if node == parent and unknown:
                        return [f"上下级关系 {key} 可能形成循环，相关关系时间未明，请先核定时间"]
                    if (node, unknown) not in seen:
                        seen.add((node, unknown))
                        pending.extend((target, unknown or undated) for target, undated in possible_graph.get(node, ()))
        edited_edges = [edge for edge in edges if edge[0] in changed]
        if not edited_edges:
            return []
        earliest = min(edge[3] for edge in edited_edges)
        # Entity deactivation can end a path before a later reverse affiliation.
        lifecycle = {}
        def chain_depth(key):
            depth, seen = 0, set()
            point = state["Timepoints"][key]
            entity = point.get("entity_id")
            while point.get("prev_id") is not None:
                previous = token(point["prev_id"])
                if previous in seen:
                    break
                seen.add(previous)
                point = state["Timepoints"].get(previous)
                if not point or point.get("entity_id") != entity:
                    break
                depth += 1
            return depth
        for key, point in state["Timepoints"].items():
            effect = point.get("lifecycle_effect")
            if key in moments and effect in {"activate", "deactivate"}:
                normalized = normalized_points[key]
                point_id = point.get("id")
                order = int(point_id) if str(point_id).isdigit() else 0
                lifecycle.setdefault(token(point["entity_id"]), []).append((moments[key],
                    normalized.get("year_end") or normalized.get("year_start"), chain_depth(key), order, effect))
        boundaries = sorted({edge[3] for edge in edges if edge[3] >= earliest}
                            | {event[0] for events in lifecycle.values() for event in events if event[0] >= earliest})
        for cutoff in boundaries:
            inactive = set()
            for entity, events in lifecycle.items():
                past = [event for event in events if event[0] <= cutoff]
                if past and max(past)[-1] == "deactivate":
                    inactive.add(entity)
            latest = {}
            for _, parent, child, moment, group in edges:
                if moment <= cutoff:
                    latest[group] = max(latest.get(group, moment), moment)
            graph = {}
            active = []
            for edge in edges:
                key, parent, child, moment, group = edge
                if moment == latest.get(group) and parent not in inactive and child not in inactive:
                    graph.setdefault(parent, set()).add(child)
                    if key in changed:
                        active.append(edge)
            for key, parent, child, _, _ in active:
                pending, seen = [child], set()
                while pending:
                    node = pending.pop()
                    if node == parent:
                        return [f"上下级关系 {key} 在 {cutoff[0]} 年形成层级循环"]
                    if node not in seen:
                        seen.add(node)
                        pending.extend(graph.get(node, ()))
        return []

    def _validate_changed_state(self, state: dict, operations: list[dict]) -> list[str]:
        """对草稿重放后的变更记录执行时间点链表、关系端点类型匹配、上下级无环及统一事件契约校验。

        Args:
            state: 重放草稿后的内存态全表字典。
            operations: 待校验的原子操作列表。

        Returns:
            校验错误说明字符串列表；无错误时返回空列表。
        """
        errors = []
        for operation in operations:
            if operation['target_table'] == 'TimelineEvents' and operation['action'] != 'delete':
                errors.extend(validate_event(state['TimelineEvents'][token(operation['target_id'])], set(state['Entities'])))
        changed_timepoints = {
            token(operation["target_id"])
            for operation in operations
            if operation["target_table"] == "Timepoints"
        }
        changed_relations = {
            token(operation["target_id"])
            for operation in operations
            if operation["target_table"] == "Relationships" and operation["action"] != "delete"
        }
        for point_id in changed_timepoints:
            row = state["Timepoints"].get(point_id)
            if not row:
                continue
            if row.get("event_type") not in EVENT_TYPES:
                errors.append(f"时间点 {point_id} 的事件类型无效")
            if row.get("lifecycle_effect") not in LIFECYCLE_EFFECTS:
                errors.append(f"时间点 {point_id} 的存废影响无效")
            for field, reverse in (("prev_id", "succ_id"), ("succ_id", "prev_id")):
                neighbor_id = row.get(field)
                if neighbor_id is None:
                    continue
                neighbor = state["Timepoints"].get(token(neighbor_id))
                if not neighbor:
                    errors.append(f"时间点 {point_id} 的 {field} 指向不存在记录")
                elif token(neighbor.get("entity_id")) != token(row.get("entity_id")):
                    errors.append(f"时间点 {point_id} 的链指针跨越了实体")
                elif token(neighbor.get(reverse)) != point_id:
                    errors.append(f"时间点 {point_id} 与 {neighbor_id} 的链指针不互反")
        for relation_id in changed_relations:
            row = state["Relationships"].get(relation_id)
            if not row:
                continue
            relation_kind = editable_relation_kind(row.get("relation_type"))
            if relation_kind is None:
                errors.append(f"关系 {relation_id} 不属于可校订的层级、演变或编制关系")
                continue
            source = state["Timepoints"].get(token(row.get("subject_id")))
            target = state["Timepoints"].get(token(row.get("object_id")))
            if not source or not target:
                errors.append(f"关系 {relation_id} 的端点不存在")
                continue
            source_entity = state["Entities"].get(token(source.get("entity_id")))
            target_entity = state["Entities"].get(token(target.get("entity_id")))
            if relation_kind == "staff":
                if not source_entity or source_entity.get("type") != "机构":
                    errors.append(f"编制关系 {relation_id} 的来源必须是机构")
                if not target_entity or target_entity.get("type") != "官职":
                    errors.append(f"编制关系 {relation_id} 的目标必须是官职")
            elif source_entity and target_entity and source_entity.get("type") != target_entity.get("type"):
                errors.append(f"关系 {relation_id} 两端实体类型不一致")
        errors.extend(self._hierarchy_errors(state, changed_relations))
        return errors

    def _database_checks(self, connection: sqlite3.Connection, realized: list[dict]) -> None:
        """在正式提交落盘前对 `data` 库执行外键约束检查、SQLite 完整性检查、孤儿引文／时间点链表及非变更表零改动核验。

        Args:
            connection: 已附加目标库为 `data` 的 SQLite 连接。
            realized: 本次事务已实化执行的原子操作列表。
        """
        fk_rows = list(connection.execute("PRAGMA data.foreign_key_check"))
        if fk_rows:
            raise RevisionError(f"外键检查失败：{fk_rows[:3]}", code="FOREIGN_KEY_CHECK_FAILED")
        integrity = connection.execute("PRAGMA data.integrity_check").fetchone()[0]
        if integrity != "ok":
            raise RevisionError(f"数据库完整性检查失败：{integrity}", code="INTEGRITY_CHECK_FAILED")
        orphan_citations = connection.execute(
            """
            SELECT COUNT(*) FROM data.Citations c
            WHERE (c.target_table='Entities' AND NOT EXISTS(
                    SELECT 1 FROM data.Entities e WHERE e.id=c.target_id))
               OR (c.target_table='Timepoints' AND NOT EXISTS(
                    SELECT 1 FROM data.Timepoints t WHERE t.id=c.target_id))
               OR (c.target_table='Relationships' AND NOT EXISTS(
                    SELECT 1 FROM data.Relationships r WHERE r.id=c.target_id))
               OR c.target_table NOT IN ('Entities','Timepoints','Relationships','TimelineEvents')
            """
        ).fetchone()[0]
        if self._table_exists(connection, 'TimelineEvents', 'data'):
            orphan_citations += connection.execute("SELECT count(*) FROM data.Citations c WHERE c.target_table='TimelineEvents' AND NOT EXISTS (SELECT 1 FROM data.TimelineEvents e WHERE e.id=c.target_id)").fetchone()[0]
        else:
            orphan_citations += connection.execute("SELECT count(*) FROM data.Citations WHERE target_table='TimelineEvents'").fetchone()[0]
        if orphan_citations:
            raise RevisionError("引用孤儿检查失败", code="ORPHAN_CITATION_CHECK_FAILED")
        chain_error = connection.execute(
            """
            SELECT COUNT(*) FROM data.Timepoints t
            LEFT JOIN data.Timepoints p ON p.id=t.prev_id
            LEFT JOIN data.Timepoints s ON s.id=t.succ_id
            WHERE (t.prev_id IS NOT NULL AND (p.id IS NULL OR p.succ_id IS NOT t.id))
               OR (t.succ_id IS NOT NULL AND (s.id IS NULL OR s.prev_id IS NOT t.id))
            """
        ).fetchone()[0]
        if chain_error:
            raise RevisionError("时间点链指针检查失败", code="CHAIN_CHECK_FAILED")
        changed_relation_ids = [
            int(operation["target_id"])
            for operation in realized
            if operation["target_table"] == "Relationships"
            and operation["action"] != "delete"
            and not operation["automatic"]
        ]
        # 与草稿校验同一规则：编制为机构→官职，层级为机构→机构且无同时段循环。
        changed_hierarchy_ids = set()
        for relation_id in changed_relation_ids:
            row = connection.execute(
                """
                SELECT r.relation_type, es.type, eo.type
                FROM data.Relationships r
                JOIN data.Timepoints s ON s.id=r.subject_id
                JOIN data.Timepoints o ON o.id=r.object_id
                JOIN data.Entities es ON es.id=s.entity_id
                JOIN data.Entities eo ON eo.id=o.entity_id
                WHERE r.id=?
                """,
                (relation_id,),
            ).fetchone()
            kind = editable_relation_kind(row[0]) if row else None
            if kind == "staff":
                if row[1] != "机构" or row[2] != "官职":
                    raise RevisionError("编制隶属关系必须由机构指向官职", code="INVALID_RELATION_ENDPOINTS")
            elif kind == "hierarchy":
                changed_hierarchy_ids.add(token(relation_id))
                if row[1] != "机构" or row[2] != "机构":
                    raise RevisionError("上下级关系两端必须都是机构", code="INVALID_RELATION_ENDPOINTS")
            elif kind != "evolution" or row[0] != "前后演变" or row[1] != row[2]:
                raise RevisionError("前后演变关系端点类型或方向非法", code="INVALID_RELATION_ENDPOINTS")
        hierarchy_state = {table: {} for table in SUPPORTED_TABLES}
        if changed_hierarchy_ids:
            for table in ("Entities", "Timepoints", "Relationships"):
                hierarchy_state[table] = {token(row["id"]): dict(row)
                    for row in connection.execute(f'SELECT * FROM data."{table}"')}
            errors = self._hierarchy_errors(hierarchy_state, changed_hierarchy_ids)
            if errors:
                raise RevisionError(errors[0], code="INVALID_HIERARCHY")
        if self._table_exists(connection, "NormalizedTimes", "data"):
            mismatch = connection.execute(
                """
                SELECT COUNT(*) FROM data.Timepoints t
                LEFT JOIN data.NormalizedTimes n ON n.timepoint_id=t.id
                WHERE n.timepoint_id IS NULL OR n.raw_time IS NOT t.time
                """
            ).fetchone()[0]
            orphan = connection.execute(
                """
                SELECT COUNT(*) FROM data.NormalizedTimes n
                LEFT JOIN data.Timepoints t ON t.id=n.timepoint_id WHERE t.id IS NULL
                """
            ).fetchone()[0]
            if mismatch or orphan:
                raise RevisionError("标准化时间与时间点不一致", code="NORMALIZED_TIME_MISMATCH")
