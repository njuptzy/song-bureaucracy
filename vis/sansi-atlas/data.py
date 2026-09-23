"""Read-only, source-preserving data for the independent 三司 explorer."""

from __future__ import annotations

import json
import re
import sqlite3
import sys
from collections import defaultdict, deque
from contextlib import closing
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_ENTRIES = ROOT / "data/database/song_bureaucracy_entries_ch1t12.db"
DEFAULT_DICTIONARY = ROOT / "data/database/song_bureaucracy_dictionary_ch1t12.db"
sys.path.insert(0, str(ROOT / "vis/backend"))
from normalize_times import ERA_YEARS, SONG_EMPEROR_REIGNS, normalize_time  # noqa: E402

FOCUS_ID = 406
ENTRY_CITATION = re.compile(r'第\s*(\d+)\s*页\s*[“"]([^”"]+)[”"]条')


def _open_readonly(path: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(f"file:{path.resolve()}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    return connection


@lru_cache(maxsize=4096)
def _date(raw: str | None) -> dict:
    value = normalize_time(raw or "")
    return {
        "raw": raw or "时间未载",
        "start": value.year_start,
        "end": value.year_end,
        "type": value.time_type,
        "note": value.parse_note or "",
    }


def _rows(connection: sqlite3.Connection, query: str, ids: set[int]) -> list[dict]:
    if not ids:
        return []
    marks = ",".join("?" for _ in ids)
    return [dict(row) for row in connection.execute(query.format(ids=marks), sorted(ids) * query.count("{ids}"))]


def _depths(edges: list[dict], root: int, maximum: int = 3) -> dict[int, int]:
    children: dict[int, set[int]] = defaultdict(set)
    for edge in edges:
        children[edge["source_entity_id"]].add(edge["target_entity_id"])
    depths = {root: 0}
    queue = deque([root])
    while queue:
        parent = queue.popleft()
        if depths[parent] >= maximum:
            continue
        for child in sorted(children[parent]):
            if child not in depths:
                depths[child] = depths[parent] + 1
                queue.append(child)
    return depths


def _event_date(event: dict) -> dict:
    raw = event.get("raw_time") or "时间未定"
    value = str(event.get("event_time") or "")
    kind = event.get("time_type")
    if kind == "exact" and re.fullmatch(r"-?\d{1,4}", value):
        return {"raw": raw, "start": int(value), "end": int(value), "type": "exact", "note": "结构化事件时间"}
    match = re.fullmatch(r"(-?\d{1,4})—(-?\d{1,4})", value)
    if kind == "range" and match and int(match[1]) < int(match[2]):
        return {"raw": raw, "start": int(match[1]), "end": int(match[2]), "type": "range", "note": "事件时间范围"}
    return {"raw": raw, "start": None, "end": None, "type": "unknown", "note": "结构化事件时间未定"}


def load_atlas(entries_path: Path = DEFAULT_ENTRIES, dictionary_path: Path = DEFAULT_DICTIONARY) -> dict:
    """Include every hierarchy path through depth three; never invent a lifespan."""
    with closing(_open_readonly(entries_path)) as entries, closing(_open_readonly(dictionary_path)) as dictionary:
        relationship_rows = [dict(row) for row in entries.execute("""
            SELECT r.*, source.entity_id AS source_entity_id,
                   target.entity_id AS target_entity_id,
                   source.time AS source_time, target.time AS target_time
            FROM Relationships r
            JOIN Timepoints source ON source.id = r.subject_id
            JOIN Timepoints target ON target.id = r.object_id
            WHERE r.relation_type IN ('上下级机构', '编制隶属')
            ORDER BY r.id
        """)]
        hierarchy_all = [row for row in relationship_rows if row["relation_type"] == "上下级机构"]
        depths = _depths(hierarchy_all, FOCUS_ID)
        institution_ids = set(depths)
        hierarchy = [row for row in hierarchy_all if row["source_entity_id"] in institution_ids
                     and row["target_entity_id"] in institution_ids
                     and depths[row["source_entity_id"]] < 3]
        staffing = [row for row in relationship_rows if row["relation_type"] == "编制隶属"
                    and row["source_entity_id"] in institution_ids]
        staff_ids = {row["target_entity_id"] for row in staffing}
        entity_ids = institution_ids | staff_ids
        # Snapshot comparison needs competing parents/employers too. Otherwise a later
        # transfer outside the atlas would leave an obsolete 三司 edge looking current.
        extra_hierarchy = [row for row in hierarchy_all if row["target_entity_id"] in institution_ids
                           and row not in hierarchy]
        extra_staffing = [row for row in relationship_rows if row["relation_type"] == "编制隶属"
                          and row["target_entity_id"] in staff_ids and row not in staffing]
        context_relations = extra_hierarchy + extra_staffing
        transition_rows = [dict(row) for row in entries.execute("""
            SELECT r.*, source.entity_id AS source_entity_id, target.entity_id AS target_entity_id
            FROM Relationships r
            JOIN Timepoints source ON source.id = r.subject_id
            JOIN Timepoints target ON target.id = r.object_id
            WHERE r.relation_type IN ('前后演变', '统称与实例')
            ORDER BY r.id
        """)]
        transitions = [row for row in transition_rows if row["source_entity_id"] in entity_ids
                       or row["target_entity_id"] in entity_ids]
        snapshot_ids = entity_ids | {row["source_entity_id"] for row in context_relations + transitions} \
            | {row["target_entity_id"] for row in context_relations + transitions}
        extra_ids = snapshot_ids - entity_ids
        entities = _rows(entries, "SELECT id,title,type,quotation FROM Entities WHERE id IN ({ids}) ORDER BY id", entity_ids)
        timepoints = _rows(entries, """SELECT id,entity_id,time,event,event_type,lifecycle_effect,
                   attr_category,attr_officer_type,attr_grade,quotation,prev_id,succ_id
                   FROM Timepoints WHERE entity_id IN ({ids}) ORDER BY id""", entity_ids)
        for point in timepoints:
            point["date"] = _date(point["time"])
        snapshot_entities = _rows(entries, "SELECT id,title,type FROM Entities WHERE id IN ({ids}) ORDER BY id", extra_ids)
        snapshot_points = _rows(entries, """SELECT id,entity_id,time,event,event_type,lifecycle_effect,
                   attr_category,attr_officer_type,attr_grade,prev_id,succ_id
                   FROM Timepoints WHERE entity_id IN ({ids}) ORDER BY id""", extra_ids)
        for point in snapshot_points:
            point["date"] = _date(point["time"])
        points_by_id = {point["id"]: point for point in timepoints}
        events = _rows(entries, """SELECT * FROM TimelineEvents
            WHERE active=1 AND (entity_id IN ({ids}) OR source_entity_id IN ({ids}) OR target_entity_id IN ({ids}))
            ORDER BY id""", entity_ids) if entries.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='TimelineEvents'").fetchone() else []
        for event in events:
            for key in ("source_record_ids", "event_evidence_ids", "field_overrides"):
                try:
                    event[key] = json.loads(event[key] or ("{}" if key == "field_overrides" else "[]"))
                except (TypeError, json.JSONDecodeError):
                    event[key] = {} if key == "field_overrides" else []
            event["date"] = _event_date(event)
        relationships = hierarchy + staffing
        for relation in relationships:
            source_date = points_by_id.get(relation["subject_id"], {}).get("date", _date(relation["source_time"]))
            target_date = points_by_id.get(relation["object_id"], {}).get("date", _date(relation["target_time"]))
            # A relation is one recorded fact. Two endpoint dates are not a continuous existence interval.
            relation["date"] = source_date if source_date["type"] == target_date["type"] == "exact" and source_date["start"] is not None and source_date["start"] == source_date["end"] == target_date["start"] == target_date["end"] else None
            relation["source_date"] = source_date
            relation["target_date"] = target_date
        relation_ids = {row["id"] for row in relationships}
        point_ids = set(points_by_id)
        citations = []
        if point_ids:
            citations += _rows(entries, "SELECT * FROM Citations WHERE target_table='Timepoints' AND target_id IN ({ids}) ORDER BY id", point_ids)
        if relation_ids:
            citations += _rows(entries, "SELECT * FROM Citations WHERE target_table='Relationships' AND target_id IN ({ids}) ORDER BY id", relation_ids)
        evidence_ids = {int(value) for event in events for value in event["event_evidence_ids"] if str(value).isdigit()}
        existing_citations = {row["id"] for row in citations}
        if evidence_ids - existing_citations:
            citations += _rows(entries, "SELECT * FROM Citations WHERE id IN ({ids}) ORDER BY id", evidence_ids - existing_citations)
        titles = {row["title"] for row in entities}
        cited_entries = {}
        for citation in citations:
            match = ENTRY_CITATION.search(citation.get("citation") or "")
            if match:
                cited_entries[citation["id"]] = {"page": match[1], "title": match[2]}
                titles.add(match[2])
        dictionary_rows = [dict(row) for row in dictionary.execute("SELECT id,title,page,text,fields FROM chapter1t12") if row["title"] in titles]
        dictionary_by_title = {}
        for row in dictionary_rows:
            try:
                row["fields"] = json.loads(row["fields"] or "{}")
            except json.JSONDecodeError:
                row["fields"] = {}
            dictionary_by_title.setdefault(row["title"], []).append(row)
        for entity in entities:
            entity["depth"] = depths.get(entity["id"])
            entity["dictionary"] = dictionary_by_title.get(entity["title"], [])
        for citation_id, reference in list(cited_entries.items()):
            candidates = dictionary_by_title.get(reference["title"], [])
            cited_entries[citation_id] = [row for row in candidates if str(row["page"]) == reference["page"]] or candidates
        return {
            "focus_id": FOCUS_ID,
            "entities": entities,
            "timepoints": timepoints,
            "hierarchy": hierarchy,
            "staffing": staffing,
            "events": events,
            "citations": citations,
            "cited_entries": cited_entries,
            "snapshot_context": {
                "entities": snapshot_entities,
                "timepoints": snapshot_points,
                "hierarchy": extra_hierarchy,
                "staffing": extra_staffing,
                "transitions": transitions,
            },
            "calendar": {
                "eras": [{"name": name, "start": start, "end": end}
                         for name, (start, end) in ERA_YEARS.items()],
                "reigns": [dict(reign) for reign in SONG_EMPEROR_REIGNS],
                "source": "vis/backend/normalize_times.py · ERA_YEARS / SONG_EMPEROR_REIGNS",
            },
            "summary": {
                "direct_institutions": sum(1 for depth in depths.values() if depth == 1),
                "descendant_institutions": len(institution_ids) - 1,
                "staff_entities": len(staff_ids),
                "hierarchy_records": len(hierarchy),
                "staffing_records": len(staffing),
                "mapped_events": len(events),
            },
            "disclaimer": "关系时间只表示该条记录所附时间；无法据此直接推定完整存续区间。",
        }
