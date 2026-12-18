"""Stage 4. Materialize resolved facts, preserving the evidence on each target."""
from contextlib import closing
from pathlib import Path
import json
import sqlite3

from extraction_agent.graph.citation_spans import spans
from extraction_agent.graph.contract import hard_errors
from extraction_agent.graph.schema import NT, normalize_time, parse_quota
from extraction_agent.v1_4.events import finalize_entry
from extraction_agent.v2_clean.schema_v2 import init_v2_db

from .agents import check


def _anchored_time(raw, anchor):
    """只从明确单年继承年份或年号，不借用上文的月日。"""
    import re

    base = anchor["time"]
    date = normalize_time(base)
    if date.time_type != "exact" or date.year_start is None or date.year_start != date.year_end:
        return None
    relative = re.fullmatch(
        rf"(是岁|是年|同年|次年|明年|翌年|[{NT.NUMBER_CHARS}]+年)"
        rf"((?:闰?[正冬腊{NT.NUMBER_CHARS}]+月)?(?:[初{NT.NUMBER_CHARS}]+日)?)", raw)
    if not relative:
        return None
    term, suffix = relative.groups()
    if term in ("是岁", "是年", "同年", "次年", "明年", "翌年"):
        year = date.year_start + int(term in ("次年", "明年", "翌年"))
    else:
        origin = NT.parse_endpoint(base)
        target = NT.parse_endpoint(term, origin.era) if origin else None
        if target is None:
            return None
        year = target.year
    month, leap, day, *_ = NT.parse_month_day(suffix)
    return ("exact", year, year, month, day, leap, None, None, 0,
            NT.make_sort_order(year, month, leap, day),
            f"据上文 {anchor['id']}「{base}」推得「{raw}」的年份，原文未直书完整纪年")


def _normalized(fact):
    import re

    raw = fact["time"]
    if fact.get("time_anchor"):
        anchored = _anchored_time(raw, fact["time_anchor"])
        if anchored is not None:
            return anchored
    n = normalize_time(raw)
    start, end = fact.get("start"), fact.get("end")
    # The shared splitter requires a year on both sides. A period name on
    # the left can therefore make the parser return just the final date.
    for i, char in enumerate(raw):
        if char != "至" or not i or NT.ERA_PATTERN.match(raw, i):
            continue
        left, right = raw[:i].strip(), raw[i + 1:].strip()
        lower, upper = normalize_time(left), normalize_time(right)
        if lower.time_type not in ("bounded", "exact") or upper.time_type not in ("exact", "bounded"):
            continue
        if lower.time_type == upper.time_type == "exact":
            continue
        first, last = lower.year_start, upper.year_end
        if first is None or last is None or first > last:
            continue
        pair = re.search(r"[（(]\s*(\d{3,4})\s*[-–—~～]\s*(\d{3,4})\s*[）)]", raw)
        if pair and tuple(map(int, pair.groups())) == (first, last):
            kind, note = "range", "原文括注给出起止年"
        else:
            kind, note = "bounded", "模糊端点采用计算边界，非确切发生年"
        return (kind, first, last, lower.month, lower.day, lower.is_leap_month,
                upper.end_month, upper.end_day, upper.end_is_leap_month, lower.sort_order,
                left + (f"（{lower.parse_note}）" if lower.parse_note else "")
                + f"，{note}，止于{right}" + (f"（{upper.parse_note}）" if upper.parse_note else ""))
    if start is None or n.time_type in ("undated", "bounded") or (start, end) == (n.year_start, n.year_end):
        return (n.time_type, n.year_start, n.year_end, n.month, n.day, n.is_leap_month,
                n.end_month, n.end_day, n.end_is_leap_month, n.sort_order, n.parse_note)
    # A parser may have recognized just the right endpoint of a range. Never
    # copy its month and day over to the left endpoint.
    if start == end:
        left = right = raw
    else:
        left, right = NT.range_split(raw) or ("", "")
        if not left and raw.count("至") == 1 and not raw.startswith("至"):
            left, right = raw.split("至")
    month, leap, day, *_ = NT.parse_month_day(left)
    emonth, eleap, eday, *_ = NT.parse_month_day(right)
    kind = "pre_song" if end < 960 else ("range" if start != end else "exact")
    return (kind, start, end, month, day, leap, emonth, eday, eleap,
            NT.make_sort_order(start, month, leap, day),
            f"模型按原文上下文换算，独立解析为 {n.time_type} {n.year_start}–{n.year_end}")


def _source(entry, quote):
    parts = [("正文", "", entry.get("text") or "")]
    parts.extend((key, f"[{key}] ", value) for key, value in entry["fields"].items()
                 if not key.startswith("_") and isinstance(value, str))
    result = []
    offset = 0
    for field, prefix, text in parts:
        text = text.strip()
        if not text:
            continue
        offset += len(prefix)
        for pos in spans(text, quote):
            result.append(dict(field=field, start=offset + pos["start"], end=offset + pos["end"]))
        offset += len(text) + 1
    if not result or not quote.strip():
        raise ValueError(f"引文未在词条 {entry['id']} 中逐字定位")
    label = f"《宋代官制辞典》{entry['page']}页“{entry['title']}”词条“{result[0]['field']}”标签"
    return label, json.dumps(result, ensure_ascii=False)


def materialize(path: Path, entries: list[dict], entities: dict, facts: list[dict]):
    """Write once to a fresh candidate database. Abort the transaction on violation."""
    sources = {int(e["id"]): e for e in entries}
    ids, events, subtypes, by_tid = {}, {}, {}, {}
    duties = []
    anchors, links = {}, []
    cited = set()
    with closing(init_v2_db(Path(path), pipeline_version="V4")) as db, db:
        db.row_factory = sqlite3.Row

        def cite(table, key, evidence):
            for item in evidence:
                eid, quote = int(item["id"]), item["quote"]
                identity = (table, key, eid, quote)
                if identity in cited:
                    continue
                label, where = _source(sources[eid], quote)
                db.execute("""INSERT INTO Citations(target_table,target_id,dict_entry_id,
                              quotation,citation,source_spans_json) VALUES(?,?,?,?,?,?)""",
                           (*identity, label, where))
                cited.add(identity)

        def point(f, side):
            key = f[side]
            evidence = f["evidence"]
            if key not in ids:
                entity = entities[key]
                eid = db.execute("""INSERT INTO Entities(title,type,source_entry_id)
                                    VALUES(?,?,?)""", (entity["title"], entity["type"],
                                                      evidence[0]["id"])).lastrowid
                db.execute("UPDATE Entities SET canonical_entity_id=id WHERE id=?", (eid,))
                ids[key] = eid
            eid = ids[key]
            cite("Entities", eid, evidence)
            effect = f.get("effect" if f["kind"] == "实体状态" else side + "_effect", "attest")
            grade = f.get("grade") if f["kind"] == "实体状态" else None
            role = f.get("nature") if f["kind"] == "实体状态" else None
            tid = db.execute("""INSERT INTO Timepoints(entity_id,raw_time,summary,lifecycle_effect,grade,office_role)
                                VALUES(?,?,?,?,?,?)""", (eid, f["time"], f["summary"], effect, grade, role)).lastrowid
            by_tid[tid] = f
            db.execute("""INSERT INTO NormalizedTimes(timepoint_id,time_type,year_start,year_end,
                          month,day,is_leap_month,end_month,end_day,end_is_leap_month,sort_order,
                          parse_note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""", (tid, *_normalized(f)))
            cite("Timepoints", tid, evidence)
            if f["kind"] == "实体状态":
                events[tid] = f.get("event_type")
            return tid

        for f in facts:
            check(f, entities)
            if not f["evidence"]:
                raise ValueError("事实必须提供逐字引文")
            a = point(f, "a")
            group = f.get("event_group")
            if group:
                if group in anchors:
                    links.append((anchors[group], a))
                else:
                    anchors[group] = a
            kind = f["kind"]
            if kind == "实体状态":
                continue
            action = f.get("action", "attest")
            if kind == "职事":
                b = point(f, "b") if f.get("b") else None
                duties.append((f, a, b))
                if action != "attest":
                    events[a] = "duty_change"
                    if b is not None:
                        links.append((a, b))
                continue
            b = point(f, "b")
            if action == "quota_change":
                events[a] = "quota_change"
                links.append((a, b))
                action = "attest"
            if kind == "兼管" and entities[f["a"]]["type"] == "机构":
                action = {"assign": "attach", "revoke": "detach"}.get(action, action)
            quota = f.get("quota") if kind == "编制隶属" else None
            low, high, scope = parse_quota(quota, f.get("quota_scope")) if kind == "编制隶属" else (None, None, None)
            rid = db.execute("""INSERT INTO Relationships(subject_tp_id,object_tp_id,relation_type,
                                edge_action,quota_min,quota_max,quota_text,quota_scope,control_mode)
                                VALUES(?,?,?,?,?,?,?,?,?)""",
                             (a, b, kind, action, low, high, quota, scope, f.get("control_mode"))).lastrowid
            subtypes[rid] = "quota_change" if f.get("action") == "quota_change" else f.get("event_type")
            cite("Relationships", rid, f["evidence"])

        finalize_entry(db, events, subtypes, event_links=links, facts_by_tid=by_tid)
        if duties:
            from .duties import write_duties
            write_duties(db, duties, cite)
        checks = hard_errors(db)
        if any(checks.values()) or db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError(f"V4 物化未通过完整性检查 {checks}")
        return checks
