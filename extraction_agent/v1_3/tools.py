"""Paged, read-only tools. SQL and table names are always selected by the host."""
from itertools import islice


def number(value, minimum=1):
    if type(value) is not int or not minimum <= value <= 2**63 - 1:
        raise ValueError(f"需要 {minimum} 到 2^63-1 范围内的整数")
    return value


def query_text(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("请提供非空字符串")
    return value.strip()


def rows(db, sql, args=()):
    cur = db.execute(sql, args)
    keys = [column[0] for column in cur.description]
    return [dict(zip(keys, row)) for row in cur]


def read_tool(db, dictionary, tool, args):
    offset = number(args.get("offset", 0), 0)
    if tool == "search_dictionary":
        q = query_text(args.get("query"))
        hits = ({"id": i, "title": e["title"], "page": e.get("page")}
                for i, e in dictionary.items() if q in e["title"] or q in e["full_text"])
        return list(islice(hits, offset, offset + 20))
    if tool == "search_graph":
        q = query_text(args.get("query"))
        return rows(db, """SELECT id,title,type,identity_status FROM Entities
            WHERE instr(title,?) OR id IN (SELECT entity_id FROM EntityAliases WHERE instr(alias,?))
            ORDER BY title=? DESC,id LIMIT 20 OFFSET ?""", (q, q, q, offset))
    key = number(args.get("id"))
    if tool == "read_entry":
        if key not in dictionary:
            raise ValueError("辞典编号不存在")
        entry = dictionary[key]
        text = entry["full_text"]
        return dict(title=entry["title"], page=entry.get("page"), length=len(text),
                    text=text[offset:offset + 4000])
    if tool == "get_entity":
        entity = rows(db, "SELECT * FROM Entities WHERE id=?", (key,))
        if not entity:
            raise ValueError("实体编号不存在")
        return dict(entity=entity[0], timeline=rows(db, """
            SELECT t.id,t.raw_time,t.lifecycle_effect,t.summary,t.event_id,n.time_type
            FROM Timepoints t LEFT JOIN NormalizedTimes n ON n.timepoint_id=t.id
            WHERE t.entity_id=? ORDER BY n.sort_order,t.id LIMIT 20 OFFSET ?""", (key, offset)),
            relations=rows(db, """
            SELECT r.id,r.relation_type,r.edge_action,r.event_id,r.quota_text,
                   a.id source_id,a.title source,s.raw_time source_time,
                   b.id target_id,b.title target,t.raw_time target_time
            FROM Relationships r JOIN Timepoints s ON s.id=r.subject_tp_id
            JOIN Timepoints t ON t.id=r.object_tp_id JOIN Entities a ON a.id=s.entity_id
            JOIN Entities b ON b.id=t.entity_id WHERE a.id=? OR b.id=?
            ORDER BY r.id LIMIT 20 OFFSET ?""", (key, key, offset)))
    if tool == "get_event":
        result = rows(db, "SELECT * FROM Events WHERE id=?", (key,))
        if not result:
            raise ValueError("事件编号不存在")
        return result[0]
    if tool == "citations":
        table = args.get("table")
        if table not in ("Entities", "Events", "Relationships", "Timepoints"):
            raise ValueError("未知引文目标")
        return rows(db, """SELECT dict_entry_id,citation,quotation FROM Citations
            WHERE target_table=? AND target_id=? ORDER BY id LIMIT 20 OFFSET ?""", (table, key, offset))
    raise ValueError("未知工具")
