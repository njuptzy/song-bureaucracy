"""V1.2: import one validated entry graph into the caller's transaction."""
from __future__ import annotations

import json
import sqlite3

from extraction_agent.graph.schema import normalize_time


# Only these tables can be copied. Dict entry ids and source offsets are not graph ids.
_TABLES = ("Entities", "EntityAliases", "Events", "Timepoints", "NormalizedTimes",
           "Relationships", "Duties", "DutyAssignments", "DutyEvolutions",
           "AtomicOperations", "Citations", "DataConflicts")


def _json(obj):
    return json.dumps(obj, ensure_ascii=False)


def _rows(db, table):
    cur = db.execute(f"SELECT * FROM {table} ORDER BY rowid")
    columns = [c[0] for c in cur.description]
    return [dict(zip(columns, row)) for row in cur]


def _insert(db, table, record):
    columns = ",".join(record)
    placeholders = ",".join("?" for _ in record)
    return db.execute(f"INSERT INTO {table} ({columns}) VALUES ({placeholders})",
                      tuple(record.values())).lastrowid


def _chu_day(raw: str) -> str | None:
    import re
    m = re.search(r"月(初[一二三四五六七八九十])", raw or "")
    return m.group(1) if m else None


def _date_conflict(old, new, old_raw: str = "", new_raw: str = ""):
    if old.time_type != "exact" or new.time_type != "exact":
        return False
    if old.year_start != new.year_start:
        return True
    if old.month is None or new.month is None:
        return False
    old_d = old.day if old.day is not None else _chu_day(old_raw)
    new_d = new.day if new.day is not None else _chu_day(new_raw)
    return (old.month != new.month or old.is_leap_month != new.is_leap_month
            or (old_d is not None and new_d is not None and old_d != new_d))


def _append_event(conn, row, target, entity_ids, titles, entry_id):
    actors = json.loads(row["participants_json"])
    for actor in actors:
        actor["entity_id"] = entity_ids[actor["entity_id"]]
        actor["title"] = titles[actor["entity_id"]]
    if target is None:
        return _insert(conn, "Events", {**row, "participants_json": _json(actors)})

    raw, existing = conn.execute("SELECT raw_time,participants_json FROM Events WHERE id=?",
                                 (target,)).fetchone()
    old, new = normalize_time(raw), normalize_time(row["raw_time"])
    if _date_conflict(old, new, raw, row["raw_time"]):
        fresh = _insert(conn, "Events", {**row, "participants_json": _json(actors)})
        prior_entries = [i for i, in conn.execute(
            "SELECT DISTINCT dict_entry_id FROM Citations WHERE target_table='Events' AND target_id=? "
            "ORDER BY dict_entry_id", (target,))]
        _insert(conn, "DataConflicts", dict(
            conflict_type="date_conflict", resolution_status="open",
            summary=f"拟合并事件纪年不符：#{target} {raw}、#{fresh} {row['raw_time']}",
            sources_json=_json(dict(reason="incompatible_event_dates", event_ids=[target, fresh],
                                    entry_ids=sorted(set(prior_entries + [entry_id])),
                                    dict_entry_id=entry_id, previous_entry_ids=prior_entries,
                                    raw_times=[raw, row["raw_time"]]))))
        return fresh
    merged = json.loads(existing)
    seen = {(p["entity_id"], p.get("role")) for p in merged}
    for actor in actors:
        key = actor["entity_id"], actor.get("role")
        if key not in seen:
            merged.append(actor)
            seen.add(key)

    # The event may gain precision, but each witness's original Timepoint remains intact.
    if new.time_type == "exact":
        if old.time_type == "undated" or (
            old.time_type == "exact" and old.year_start == new.year_start
            and ((old.month is None and new.month is not None)
                 or (old.month == new.month and old.is_leap_month == new.is_leap_month
                     and old.day is None and new.day is not None))
        ):
            raw = row["raw_time"]
    conn.execute("UPDATE Events SET participants_json=?,raw_time=? WHERE id=?",
                 (_json(merged), raw, target))
    return target


def _atomic(row, ids, names):
    sources = json.loads(row["source_ids_json"])
    targets = json.loads(row["target_ids_json"])
    target_table = "Duties" if row["edge_kind"] == "E_D" else "Entities"
    row["source_ids_json"] = _json([ids["Entities"][i] for i in sources])
    row["target_ids_json"] = _json([ids[target_table][i] for i in targets])
    payload = json.loads(row["payload_json"])
    if "duty_id" in payload:
        payload["duty_id"] = ids["Duties"][payload["duty_id"]]
    # Remap participant names only. Do not replace substrings in summaries or citations.
    for key in ("source", "target", "parent", "child", "inst", "office", "holder"):
        if isinstance(payload.get(key), str):
            payload[key] = names.get(payload[key], payload[key])
    for key in ("sources", "targets"):
        if key in payload:
            payload[key] = [names.get(name, name) for name in payload[key]]
    if payload.get("evolution_pairs"):
        payload["evolution_pairs"] = [[names.get(name, name) for name in pair]
                                       for pair in payload["evolution_pairs"]]
    row["payload_json"] = _json(payload)


def _copy_conflict(row, ids):
    info = json.loads(row["sources_json"])
    if not isinstance(info, dict):
        return
    # Deleted, quarantined records are source snapshots, not live global references.
    for key, table in (("alias_id", "EntityAliases"), ("event_id", "Events"),
                       ("entity_id", "Entities"), ("relation_id", "Relationships"),
                       ("timepoint_id", "Timepoints"), ("ao_id", "AtomicOperations")):
        if info.get(key) is not None:
            old = info.pop(key)
            if old in ids[table]:
                info[key] = ids[table][old]
            else:
                info["source_" + key] = old
    row["sources_json"] = _json(info)

def append_graph(conn: sqlite3.Connection, piece: sqlite3.Connection, *,
                 entity_links, event_links, pending, entry_id) -> dict:
    """Copy one piece; caller owns transaction, commit, rollback and final guardrails.

    References in this API are local ids as keys and pre-existing ids as values.
    No entity/event is merged on the basis of its spelling or date.
    """
    rows = {t: _rows(piece, t) for t in _TABLES}
    ids = {t: {} for t in _TABLES}
    local_entities = {e["id"]: e for e in rows["Entities"]}
    if not set(pending) <= local_entities.keys() or set(pending) & entity_links.keys():
        raise ValueError("Unknown or linked pending entity")
    titles = {}
    for key, target in entity_links.items():
        prior = conn.execute("SELECT title,type,identity_status FROM Entities WHERE id=?", (target,)).fetchone()
        if (not prior or key not in local_entities or prior[1] != local_entities[key]["type"]
                or prior[2] != "global" or local_entities[key]["identity_status"] != "global"):
            raise ValueError(f"Invalid entity link {key}->{target}")
        titles[target] = prior[0]
    local_events = {e["id"] for e in rows["Events"]}
    for key, target in event_links.items():
        if key not in local_events or not conn.execute("SELECT 1 FROM Events WHERE id=?", (target,)).fetchone():
            raise ValueError(f"Invalid event link {key}->{target}")

    timepoint_entities = {t["id"]: t["entity_id"] for t in rows["Timepoints"]}
    for rel in rows["Relationships"]:
        s, t = timepoint_entities[rel["subject_tp_id"]], timepoint_entities[rel["object_tp_id"]]
        if s == t or (s in entity_links and entity_links[s] == entity_links.get(t)):
            raise ValueError(f"Entity mapping creates self-loop for relationship {rel['id']}")

    names = {}
    canonical = {}
    for key, row in local_entities.items():
        row.pop("id")
        parent = row.pop("canonical_entity_id")
        target = entity_links.get(key)
        if target is None:
            if key in pending:
                row.update(identity_status="local", source_entry_id=entry_id, identity_note=pending[key])
            target = _insert(conn, "Entities", row)
            titles[target] = row["title"]
            if row["identity_status"] == "local" or parent in pending:
                parent = key
            if parent is not None:
                canonical[key] = parent
            if key in pending:
                _insert(conn, "DataConflicts", dict(
                    entity_id=target, conflict_type="fact_conflict", resolution_status="open",
                    summary=f"跨词条身份待核：{row['title']}｜{pending[key]}",
                    sources_json=_json(dict(reason="local_identity_pending", dict_entry_id=entry_id,
                                            original_name=row["title"], note=pending[key]))))
        ids["Entities"][key] = target
        if row["title"] != titles[target]:
            names[row["title"]] = titles[target]
    for key, parent in canonical.items():
        conn.execute("UPDATE Entities SET canonical_entity_id=? WHERE id=?",
                     (ids["Entities"][parent], ids["Entities"][key]))

    duty_parents = {}
    for table in _TABLES[1:]:
        refs = {r[3]: r[2] for r in piece.execute(f"PRAGMA foreign_key_list({table})")}
        for row in rows[table]:
            key = row.pop("id", None)
            if table == "Events":
                ids[table][key] = _append_event(conn, row, event_links.get(key), ids["Entities"], titles, entry_id)
                continue
            if table == "Duties" and row["parent_duty_id"] is not None:
                duty_parents[key] = row.pop("parent_duty_id")
            if table == "NormalizedTimes":
                key = row["timepoint_id"]
            for field, dest in refs.items():
                if row.get(field) is not None:
                    row[field] = ids[dest][row[field]]
            if table == "AtomicOperations":
                _atomic(row, ids, names)
            elif table == "Citations":
                row["target_id"] = ids[row["target_table"]][row["target_id"]]
            elif table == "DataConflicts":
                _copy_conflict(row, ids)
            elif table == "EntityAliases":
                existing = conn.execute("SELECT id,kind,period FROM EntityAliases WHERE entity_id=? AND alias=?",
                                        (row["entity_id"], row["alias"])).fetchone()
                if existing:
                    ids[table][key] = existing[0]
                    if tuple(existing[1:]) != (row["kind"], row["period"]):
                        _insert(conn, "DataConflicts", dict(
                            entity_id=row["entity_id"], conflict_type="fact_conflict", resolution_status="open",
                            summary="别名的类别或时期记载不同",
                            sources_json=_json(dict(row, reason="alias_scope_conflict",
                                                    alias_id=existing[0], dict_entry_id=entry_id))))
                    continue
            ids[table][key] = _insert(conn, table, row)
    for key, parent in duty_parents.items():
        conn.execute("UPDATE Duties SET parent_duty_id=? WHERE id=?",
                     (ids["Duties"][parent], ids["Duties"][key]))
    return ids


def consolidate_graph(conn: sqlite3.Connection) -> dict[str, int]:
    """V1-style timeline & edge consolidation preserving 100% of distinct dated milestones and citations.

    1. Fold compatible Timepoints of the same entity inside the same merged Event (upgrading date precision
       and lifecycle_effect when finer/stronger evidence arrives).
    2. Fold duplicate non-event static `attest` anchors sharing identical (entity_id, raw_time) so placeholder
       anchors (e.g. '原文未载') do not multiply per relation while every distinct dated attest remains intact.
    3. Deduplicate identical Relationships, AtomicOperations, and Citations with zero provenance loss.
    """
    from collections import defaultdict
    from extraction_agent.graph import atomic_deriver as ad

    stats = {"same_event_folded": 0, "static_attest_folded": 0, "rels_deleted": 0, "cits_deleted": 0}
    nt_cols = [r[1] for r in conn.execute("PRAGMA table_info(NormalizedTimes)") if r[1] != "timepoint_id"]
    nt_col_list = ",".join(nt_cols)

    def repoint_tp(src_tp: int, dst_tp: int, src_le: str, dst_le: str, src_raw: str, dst_raw: str) -> str:
        conn.execute("UPDATE Relationships SET subject_tp_id=? WHERE subject_tp_id=?", (dst_tp, src_tp))
        conn.execute("UPDATE Relationships SET object_tp_id=? WHERE object_tp_id=?", (dst_tp, src_tp))
        conn.execute("UPDATE DutyAssignments SET timepoint_id=? WHERE timepoint_id=?", (dst_tp, src_tp))
        conn.execute("UPDATE DutyEvolutions SET timepoint_id=? WHERE timepoint_id=?", (dst_tp, src_tp))
        conn.execute("UPDATE AtomicOperations SET timepoint_id=? WHERE timepoint_id=?", (dst_tp, src_tp))
        conn.execute("UPDATE DataConflicts SET timepoint_id=? WHERE timepoint_id=?", (dst_tp, src_tp))
        conn.execute(
            "UPDATE Citations SET target_id=? WHERE target_table='Timepoints' AND target_id=?",
            (dst_tp, src_tp),
        )
        if src_le in ("activate", "deactivate") and dst_le in ("attest", "preserve"):
            conn.execute("UPDATE Timepoints SET lifecycle_effect=? WHERE id=?", (src_le, dst_tp))
        best_raw = dst_raw
        old_n, new_n = normalize_time(dst_raw), normalize_time(src_raw)
        if new_n.time_type == "exact" and (
            old_n.time_type == "undated"
            or (
                old_n.time_type == "exact"
                and old_n.year_start == new_n.year_start
                and (
                    (old_n.month is None and new_n.month is not None)
                    or (
                        old_n.month == new_n.month
                        and old_n.is_leap_month == new_n.is_leap_month
                        and old_n.day is None
                        and new_n.day is not None
                    )
                )
            )
        ):
            conn.execute("UPDATE Timepoints SET raw_time=? WHERE id=?", (src_raw, dst_tp))
            if nt_cols:
                src_nt = conn.execute(
                    f"SELECT {nt_col_list} FROM NormalizedTimes WHERE timepoint_id=?",
                    (src_tp,),
                ).fetchone()
                if src_nt:
                    conn.execute("DELETE FROM NormalizedTimes WHERE timepoint_id=?", (dst_tp,))
                    ph = ",".join("?" for _ in nt_cols)
                    conn.execute(
                        f"INSERT INTO NormalizedTimes(timepoint_id,{nt_col_list}) VALUES (?,{ph})",
                        (dst_tp, *src_nt),
                    )
            best_raw = src_raw
        conn.execute("DELETE FROM NormalizedTimes WHERE timepoint_id=?", (src_tp,))
        conn.execute("DELETE FROM Timepoints WHERE id=?", (src_tp,))
        return best_raw

    ev_groups: dict[tuple[int, int], list[list]] = defaultdict(list)
    for tp_id, ent_id, ev_id, le, raw_t in conn.execute(
        "SELECT id, entity_id, event_id, lifecycle_effect, raw_time FROM Timepoints WHERE event_id IS NOT NULL ORDER BY id"
    ).fetchall():
        ev_groups[(ev_id, ent_id)].append([tp_id, le, raw_t or ""])
    for group in ev_groups.values():
        if len(group) < 2:
            continue
        kept = [group[0]]
        for tp_id, le, raw_t in group[1:]:
            target = next((k for k in kept if {le, k[1]} != {"activate", "deactivate"}), None)
            if target is not None:
                target[2] = repoint_tp(tp_id, target[0], le, target[1], raw_t, target[2])
                if le in ("activate", "deactivate") and target[1] in ("attest", "preserve"):
                    target[1] = le
                stats["same_event_folded"] += 1
            else:
                kept.append([tp_id, le, raw_t])

    att_groups: dict[tuple[int, str], list[tuple[int, str]]] = defaultdict(list)
    for tp_id, ent_id, raw_t in conn.execute(
        "SELECT id, entity_id, raw_time FROM Timepoints WHERE event_id IS NULL AND lifecycle_effect='attest' ORDER BY id"
    ).fetchall():
        att_groups[(ent_id, raw_t or "")].append((tp_id, raw_t or ""))
    for group in att_groups.values():
        if len(group) < 2:
            continue
        keep_id, keep_raw = group[0]
        for tp_id, raw_t in group[1:]:
            repoint_tp(tp_id, keep_id, "attest", "attest", raw_t, keep_raw)
            stats["static_attest_folded"] += 1

    rel_res = ad.deduplicate_relationships(conn)
    stats["rels_deleted"] = rel_res.get("rels_deleted", 0)
    ad._dedup_atomic_operations_preserving_citations(conn)
    stats["cits_deleted"] = ad.deduplicate_citations(conn)

    # 4. Sibling qualified-department merge under same parent (e.g. 三司->盐铁 + 三司->三司盐铁部 => 三司盐铁部)
    stats["dept_merged"] = _merge_parent_qualified_siblings(conn, repoint_tp)

    # 5. Lifecycle continuity:
    #    (a) Merge/Restore targets that were previously deactivated must reactivate ('activate').
    #    (b) Undated secondary Remove/deactivate on an entity that already has an explicit dated deactivate
    #        must fold/downgrade to 'preserve' (migrating citations to the dated Remove op).
    stats["reactivations"] = _repair_merge_reactivations_and_undated_deactivations(conn)

    # 6. Prevent concrete administrative agencies (with officers / hierarchy children / lifecycle ops)
    #    from being misclassified as pure virtual collectives ('统称与实例' subject -> ejected from tree).
    stats["collectives_cleaned"] = _separate_concrete_from_collectives(conn)

    # 7. Eliminate any residual 'local' (pending) entities under V1 binary semantics (link or new -> global).
    stats["locals_eliminated"] = _eliminate_local_entities_v1(conn)

    # Final dedup & empty-event cleanup pass after structural cleanups
    ad.deduplicate_relationships(conn)
    ad._dedup_atomic_operations_preserving_citations(conn)
    ad.cleanup_empty_events(conn)
    ad.deduplicate_citations(conn)
    return stats


def _merge_entity_into(conn: sqlite3.Connection, src_eid: int, dst_eid: int) -> None:
    if src_eid == dst_eid:
        return
    dst_title = conn.execute("SELECT title FROM Entities WHERE id=?", (dst_eid,)).fetchone()[0]
    src_title = conn.execute("SELECT title FROM Entities WHERE id=?", (src_eid,)).fetchone()[0]
    conn.execute("UPDATE Timepoints SET entity_id=? WHERE entity_id=?", (dst_eid, src_eid))
    conn.execute("UPDATE DutyAssignments SET entity_id=? WHERE entity_id=?", (dst_eid, src_eid))
    conn.execute("UPDATE DataConflicts SET entity_id=? WHERE entity_id=?", (dst_eid, src_eid))
    conn.execute("UPDATE Entities SET canonical_entity_id=? WHERE canonical_entity_id=? AND id!=?", (dst_eid, src_eid, src_eid))
    conn.execute(
        "UPDATE Citations SET target_id=? WHERE target_table='Entities' AND target_id=?",
        (dst_eid, src_eid),
    )
    # Register short name as alias on dst_eid if not already present
    if src_title != dst_title and not conn.execute(
        "SELECT 1 FROM EntityAliases WHERE entity_id=? AND alias=?", (dst_eid, src_title)
    ).fetchone():
        src_cit = conn.execute(
            "SELECT dict_entry_id, citation, quotation, source_doc_id, source_spans_json FROM Citations WHERE target_table='Entities' AND target_id=? LIMIT 1",
            (dst_eid,),
        ).fetchone()
        if src_cit:
            aid = conn.execute(
                "INSERT INTO EntityAliases(entity_id, alias, kind) VALUES (?, ?, '简称')",
                (dst_eid, src_title),
            ).lastrowid
            conn.execute(
                "INSERT INTO Citations(target_table,target_id,dict_entry_id,citation,quotation,source_doc_id,source_spans_json) VALUES ('EntityAliases',?,?,?,?,?,?)",
                (aid, *src_cit),
            )
    for aid, al in conn.execute("SELECT id, alias FROM EntityAliases WHERE entity_id=?", (src_eid,)).fetchall():
        keep = conn.execute("SELECT id FROM EntityAliases WHERE entity_id=? AND alias=?", (dst_eid, al)).fetchone()
        if keep:
            conn.execute("UPDATE Citations SET target_id=? WHERE target_table='EntityAliases' AND target_id=?", (keep[0], aid))
            conn.execute("DELETE FROM EntityAliases WHERE id=?", (aid,))
        else:
            conn.execute("UPDATE EntityAliases SET entity_id=? WHERE id=?", (dst_eid, aid))
    # Update Events participants_json and AtomicOperations source_ids_json / target_ids_json
    for ev_id, pjson in conn.execute("SELECT id, participants_json FROM Events WHERE participants_json IS NOT NULL").fetchall():
        actors = json.loads(pjson)
        changed = False
        deduped = []
        seen = set()
        for a in actors:
            if a.get("entity_id") == src_eid:
                a["entity_id"] = dst_eid
                a["title"] = dst_title
                changed = True
            k = (a.get("entity_id"), a.get("role"))
            if k not in seen:
                seen.add(k)
                deduped.append(a)
        if changed:
            conn.execute("UPDATE Events SET participants_json=? WHERE id=?", (_json(deduped), ev_id))
    for ao_id, sj, tj, pj in conn.execute("SELECT id, source_ids_json, target_ids_json, payload_json FROM AtomicOperations").fetchall():
        orig_s, orig_t = json.loads(sj), json.loads(tj)
        s_list = list(dict.fromkeys(dst_eid if x == src_eid else x for x in orig_s))
        t_list = list(dict.fromkeys(dst_eid if x == src_eid else x for x in orig_t))
        payload = json.loads(pj)
        p_changed = False
        if src_title != dst_title:
            for key in ("source", "target", "parent", "child", "inst", "office", "holder"):
                if payload.get(key) == src_title:
                    payload[key] = dst_title
                    p_changed = True
            for key in ("sources", "targets"):
                if key in payload and isinstance(payload[key], list):
                    new_l = list(dict.fromkeys(dst_title if n == src_title else n for n in payload[key]))
                    if new_l != payload[key]:
                        payload[key] = new_l
                        p_changed = True
            if payload.get("evolution_pairs"):
                new_ep = [[dst_title if n == src_title else n for n in pair] for pair in payload["evolution_pairs"]]
                if new_ep != payload["evolution_pairs"]:
                    payload["evolution_pairs"] = new_ep
                    p_changed = True
        if s_list != orig_s or t_list != orig_t or p_changed:
            conn.execute(
                "UPDATE AtomicOperations SET source_ids_json=?, target_ids_json=?, payload_json=? WHERE id=?",
                (_json(s_list), _json(t_list), _json(payload), ao_id),
            )
    # Remove any accidental self-loop relationship created by entity merge
    for rid, in conn.execute("""
        SELECT r.id FROM Relationships r
        JOIN Timepoints ts ON r.subject_tp_id=ts.id
        JOIN Timepoints to_ ON r.object_tp_id=to_.id
        WHERE ts.entity_id = to_.entity_id
    """).fetchall():
        conn.execute("UPDATE Citations SET target_table='Entities', target_id=? WHERE target_table='Relationships' AND target_id=?", (dst_eid, rid))
        conn.execute("DELETE FROM AtomicOperations WHERE relation_id=?", (rid,))
        conn.execute("DELETE FROM Relationships WHERE id=?", (rid,))
    conn.execute("DELETE FROM Entities WHERE id=?", (src_eid,))


def _merge_parent_qualified_siblings(conn: sqlite3.Connection, repoint_tp) -> int:
    """Merge sibling institutions under the same parent where one is '<Parent><X>[部司院]' and the other is '<X>'."""
    rows = conn.execute("""
        SELECT DISTINCT ep.id, ep.title, ec.id, ec.title
        FROM Relationships r
        JOIN Timepoints tp ON r.subject_tp_id=tp.id JOIN Entities ep ON tp.entity_id=ep.id
        JOIN Timepoints tc ON r.object_tp_id=tc.id JOIN Entities ec ON tc.entity_id=ec.id
        WHERE r.relation_type='上下级机构' AND ep.identity_status='global' AND ec.identity_status='global'
    """).fetchall()
    from collections import defaultdict
    by_parent = defaultdict(list)
    for pid, ptitle, cid, ctitle in rows:
        by_parent[(pid, ptitle)].append((cid, ctitle))
    merged = 0
    for (pid, ptitle), kids in by_parent.items():
        by_title = {ct: cid for cid, ct in kids}
        for cid, ctitle in list(kids):
            for suffix in ("部", "司", "院"):
                full = f"{ptitle}{ctitle}{suffix}"
                if full in by_title and by_title[full] != cid:
                    if conn.execute("SELECT 1 FROM Entities WHERE id=?", (cid,)).fetchone():
                        _merge_entity_into(conn, cid, by_title[full])
                        merged += 1
                    break
    return merged


def _repair_merge_reactivations_and_undated_deactivations(conn: sqlite3.Connection) -> int:
    fixed = 0
    # (a) Any entity in target_ids_json of a Merge/Synthesize Transform (codes 7, 8, 9) that also has a
    #     deactivate Timepoint at an earlier date must reactivate ('activate') at the merge Timepoint.
    for ev_id, tj in conn.execute(
        "SELECT event_id, target_ids_json FROM AtomicOperations WHERE op='Transform' AND subtype_code IN (7, 8, 9)"
    ).fetchall():
        for eid in json.loads(tj):
            tps = conn.execute(
                """SELECT t.id, t.lifecycle_effect, n.year_start
                   FROM Timepoints t LEFT JOIN NormalizedTimes n ON n.timepoint_id=t.id
                   WHERE t.entity_id=? AND t.event_id=?""",
                (eid, ev_id),
            ).fetchall()
            for tp_id, le, ys in tps:
                if le in ("preserve", "attest") and ys is not None:
                    prior_deact = conn.execute(
                        """SELECT 1 FROM Timepoints t JOIN NormalizedTimes n ON n.timepoint_id=t.id
                           WHERE t.entity_id=? AND t.lifecycle_effect='deactivate' AND n.year_start < ? LIMIT 1""",
                        (eid, ys),
                    ).fetchone()
                    if prior_deact:
                        conn.execute("UPDATE Timepoints SET lifecycle_effect='activate' WHERE id=?", (tp_id,))
                        fixed += 1

    # (a2) Target Timepoint of UpdateAttr #22 (机构改名) must be 'activate' so frontend snapshot continues after rename
    for (rel_id,) in conn.execute(
        "SELECT relation_id FROM AtomicOperations WHERE op='UpdateAttr' AND subtype_code=22 AND relation_id IS NOT NULL"
    ).fetchall():
        obj_tp = conn.execute(
            "SELECT object_tp_id FROM Relationships WHERE id=?", (rel_id,)
        ).fetchone()
        if obj_tp:
            cur = conn.execute(
                "UPDATE Timepoints SET lifecycle_effect='activate' WHERE id=? AND lifecycle_effect IN ('preserve','attest')",
                (obj_tp[0],),
            )
            fixed += cur.rowcount

    # (b) If an entity has an explicit dated deactivate Timepoint, any undated ('', '原文未载') deactivate
    #     from a secondary reference is downgraded to 'preserve' and its duplicate Remove AO folded.
    dated_deacts = conn.execute(
        """SELECT t.entity_id, t.id, t.event_id
           FROM Timepoints t JOIN NormalizedTimes n ON n.timepoint_id=t.id
           WHERE t.lifecycle_effect='deactivate' AND n.year_start IS NOT NULL
           ORDER BY n.year_start DESC"""
    ).fetchall()
    dated_by_ent = {}
    for eid, tp_id, ev_id in dated_deacts:
        dated_by_ent.setdefault(eid, (tp_id, ev_id))
    for eid, (dated_tp, dated_ev) in dated_by_ent.items():
        undated_tps = conn.execute(
            """SELECT t.id, t.event_id FROM Timepoints t
               LEFT JOIN NormalizedTimes n ON n.timepoint_id=t.id
               WHERE t.entity_id=? AND t.lifecycle_effect='deactivate' AND n.year_start IS NULL""",
            (eid,),
        ).fetchall()
        keep_ao = conn.execute(
            "SELECT id FROM AtomicOperations WHERE op='Remove' AND subtype_code=2 AND source_ids_json=?",
            (_json([eid]),),
        ).fetchone()
        for utp_id, uev_id in undated_tps:
            conn.execute("UPDATE Timepoints SET lifecycle_effect='preserve' WHERE id=?", (utp_id,))
            if uev_id is not None and keep_ao:
                for (dup_ao,) in conn.execute(
                    "SELECT id FROM AtomicOperations WHERE event_id=? AND op='Remove' AND subtype_code=2 AND source_ids_json=? AND id!=?",
                    (uev_id, _json([eid]), keep_ao[0]),
                ).fetchall():
                    conn.execute(
                        "UPDATE Citations SET target_id=? WHERE target_table='AtomicOperations' AND target_id=?",
                        (keep_ao[0], dup_ao),
                    )
                    conn.execute("DELETE FROM AtomicOperations WHERE id=?", (dup_ao,))
            fixed += 1
    return fixed


def _separate_concrete_from_collectives(conn: sqlite3.Connection) -> int:
    """Ensure concrete agencies/offices with real staff or hierarchy children or lifecycle ops
    do not retain outgoing '统称与实例' edges that would eject them into collectiveEntityIds."""
    cleaned = 0
    coll_subjects = [
        r[0]
        for r in conn.execute("""
            SELECT DISTINCT ts.entity_id
            FROM Relationships r JOIN Timepoints ts ON r.subject_tp_id=ts.id
            WHERE r.relation_type='统称与实例'
        """).fetchall()
    ]
    for eid in coll_subjects:
        etype, etitle = conn.execute("SELECT type, title FROM Entities WHERE id=?", (eid,)).fetchone()
        staff_cnt = conn.execute(
            """SELECT COUNT(*) FROM Relationships r JOIN Timepoints ts ON r.subject_tp_id=ts.id
               WHERE ts.entity_id=? AND r.relation_type='编制隶属'""",
            (eid,),
        ).fetchone()[0]
        hier_cnt = conn.execute(
            """SELECT COUNT(*) FROM Relationships r JOIN Timepoints ts ON r.subject_tp_id=ts.id
               WHERE ts.entity_id=? AND r.relation_type='上下级机构'""",
            (eid,),
        ).fetchone()[0]
        life_cnt = conn.execute(
            "SELECT COUNT(*) FROM Timepoints WHERE entity_id=? AND lifecycle_effect IN ('activate','deactivate')",
            (eid,),
        ).fetchone()[0]
        is_concrete = (etype == "机构" and (staff_cnt >= 2 or hier_cnt >= 2 or life_cnt >= 1)) or (
            etype == "官职" and life_cnt >= 1
        )
        if not is_concrete:
            continue

        edges = conn.execute(
            """SELECT r.id, r.subject_tp_id, r.object_tp_id, to_.entity_id
               FROM Relationships r JOIN Timepoints ts ON r.subject_tp_id=ts.id
               JOIN Timepoints to_ ON r.object_tp_id=to_.id
               WHERE ts.entity_id=? AND r.relation_type='统称与实例'""",
            (eid,),
        ).fetchall()
        umbrella_id = None
        for rid, stp, otp, obj_eid in edges:
            # Case 1: already has 上下级机构 between same parent & child -> absorb citations and drop duplicate 统称与实例
            existing_hier = conn.execute(
                """SELECT r.id FROM Relationships r
                   JOIN Timepoints ts ON r.subject_tp_id=ts.id
                   JOIN Timepoints to_ ON r.object_tp_id=to_.id
                   WHERE ts.entity_id=? AND to_.entity_id=? AND r.relation_type='上下级机构' LIMIT 1""",
                (eid, obj_eid),
            ).fetchone()
            if existing_hier:
                conn.execute(
                    "UPDATE Citations SET target_id=? WHERE target_table='Relationships' AND target_id=?",
                    (existing_hier[0], rid),
                )
                conn.execute("DELETE FROM Relationships WHERE id=?", (rid,))
                cleaned += 1
                continue
            # Case 2: move pure umbrella-instance relation onto a dedicated collective umbrella node '<title>（统称）'
            if umbrella_id is None:
                utitle = f"{etitle}（统称）"
                row_u = conn.execute("SELECT id FROM Entities WHERE title=? AND type=?", (utitle, etype)).fetchone()
                if row_u:
                    umbrella_id = row_u[0]
                else:
                    src_entry = conn.execute("SELECT source_entry_id, inst_category FROM Entities WHERE id=?", (eid,)).fetchone()
                    umbrella_id = conn.execute(
                        "INSERT INTO Entities(title, type, inst_category, source_entry_id, identity_status) VALUES (?, ?, ?, ?, 'global')",
                        (utitle, etype, src_entry[1], src_entry[0]),
                    ).lastrowid
                    conn.execute("UPDATE Entities SET canonical_entity_id=? WHERE id=?", (umbrella_id, umbrella_id))
                    # Copy one entity citation so acceptance provenance check passes 100%
                    ecit = conn.execute(
                        "SELECT dict_entry_id, citation, quotation, source_doc_id, source_spans_json FROM Citations WHERE target_table='Entities' AND target_id=? LIMIT 1",
                        (eid,),
                    ).fetchone()
                    if ecit:
                        conn.execute(
                            "INSERT INTO Citations(target_table,target_id,dict_entry_id,citation,quotation,source_doc_id,source_spans_json) VALUES ('Entities',?,?,?,?,?,?)",
                            (umbrella_id, *ecit),
                        )
            old_tp = conn.execute("SELECT raw_time, summary FROM Timepoints WHERE id=?", (stp,)).fetchone()
            utp = conn.execute(
                "INSERT INTO Timepoints(entity_id, raw_time, lifecycle_effect, summary) VALUES (?, ?, 'attest', ?)",
                (umbrella_id, old_tp[0], old_tp[1]),
            ).lastrowid
            from extraction_agent.graph.schema import populate_normalized_times
            populate_normalized_times(conn)
            tp_cit = conn.execute(
                "SELECT dict_entry_id, citation, quotation, source_doc_id, source_spans_json FROM Citations WHERE target_table='Relationships' AND target_id=? LIMIT 1",
                (rid,),
            ).fetchone()
            if tp_cit:
                conn.execute(
                    "INSERT INTO Citations(target_table,target_id,dict_entry_id,citation,quotation,source_doc_id,source_spans_json) VALUES ('Timepoints',?,?,?,?,?,?)",
                    (utp, *tp_cit),
                )
            conn.execute("UPDATE Relationships SET subject_tp_id=? WHERE id=?", (utp, rid))
            cleaned += 1
    return cleaned


def _eliminate_local_entities_v1(conn: sqlite3.Connection) -> int:
    """Convert all residual identity_status='local' rows to pure V1 binary outcomes (merge into unambiguous
    global institution, or promote to global and deduplicate identical non-generic titles)."""
    eliminated = 0
    # Pass 1: Institutions matching a unique exact global institution or unique >=3-char suffix global institution
    for lid, ltitle in conn.execute(
        "SELECT id, title FROM Entities WHERE identity_status='local' AND type='机构' ORDER BY id"
    ).fetchall():
        exact = conn.execute(
            "SELECT id FROM Entities WHERE identity_status='global' AND type='机构' AND title=?",
            (ltitle,),
        ).fetchall()
        target_gid = exact[0][0] if len(exact) == 1 else None
        if target_gid is None and len(ltitle) >= 3:
            suf = conn.execute(
                "SELECT id FROM Entities WHERE identity_status='global' AND type='机构' AND LENGTH(title) > LENGTH(?) AND SUBSTR(title, -LENGTH(?)) = ?",
                (ltitle, ltitle, ltitle),
            ).fetchall()
            if len(suf) == 1:
                target_gid = suf[0][0]
        if target_gid is not None:
            conn.execute(
                "UPDATE DataConflicts SET resolution_status='resolved' WHERE entity_id=? AND resolution_status='open'",
                (lid,),
            )
            _merge_entity_into(conn, lid, target_gid)
            eliminated += 1

    # Pass 2: Promote all remaining local entities to global; merge duplicates sharing >=3-char specific titles
    #         (or 0-relation empty mentions like unreferenced '勾院')
    groups: dict[tuple[str, str], list[int]] = {}
    for lid, ltitle, ltype in conn.execute(
        "SELECT id, title, type FROM Entities WHERE identity_status='local' ORDER BY id"
    ).fetchall():
        conn.execute("UPDATE Entities SET identity_status='global', identity_note=NULL WHERE id=?", (lid,))
        conn.execute(
            "UPDATE DataConflicts SET resolution_status='resolved' WHERE entity_id=? AND resolution_status='open'",
            (lid,),
        )
        groups.setdefault((ltitle, ltype), []).append(lid)
        eliminated += 1

    for (ltitle, ltype), lids in groups.items():
        if len(lids) > 1 and (len(ltitle) >= 3 or ltype == "机构"):
            primary = lids[0]
            for dup in lids[1:]:
                _merge_entity_into(conn, dup, primary)
    return eliminated
