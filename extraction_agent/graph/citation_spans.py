"""Offsets refer to the exact full_text sent to the model, in Unicode code points."""
import json
import re


def spans(text, quote):
    if not quote:
        return []
    sections = list(re.finditer(r"^\[([^\]\n]+)\] ", text, re.MULTILINE))
    matches = []
    start = text.find(quote)
    while start >= 0:
        section = next((m[1] for m in reversed(sections) if m.start() <= start), "正文")
        matches.append({"field": section, "start": start, "end": start + len(quote)})
        start = text.find(quote, start + 1)
    return matches


def locate(conn, entries):
    cache = {}
    updates = []
    for cid, eid, quotation in conn.execute(
        "SELECT id,dict_entry_id,quotation FROM Citations WHERE source_spans_json IS NULL"
    ):
        key = (eid, quotation)
        if key not in cache:
            cache[key] = json.dumps(spans(entries.get(eid, {}).get("full_text", ""), quotation), ensure_ascii=False)
        updates.append((cache[key], cid))
    conn.executemany("UPDATE Citations SET source_spans_json=? WHERE id=?", updates)
    conn.commit()
