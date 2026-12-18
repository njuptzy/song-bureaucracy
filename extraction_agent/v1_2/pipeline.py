"""V1.2: consume parallel or archived bundles in order, committing one entry at a time."""
from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3

from extraction_agent.v3 import pipeline_v3 as graph
from . import VERSION
from .resolve import resolve
from .writer import append_graph, consolidate_graph


def order_entry_ids_primary_first(entry_ids, by_id):
    """Order central/institution primary entries ahead of subordinate/office/cross-ref entries
    so global parent backbones (e.g. 尚书省户部, 三司) exist before short abbreviations arrive."""
    def rank(eid):
        rec = by_id[eid]
        cat = str(rec.get("catalog") or "")
        title = str(rec.get("title") or "")
        # Prefer institution-like entries & general chapters first, keeping original relative order within tiers
        is_office_suffix = title.endswith(("使", "官", "郎", "卿", "丞", "簿", "尉", "史", "手分", "库子", "大将", "军将"))
        tier = 1 if is_office_suffix else 0
        return (tier, eid)
    return sorted(entry_ids, key=rank)


def archive(directory, by_id):
    expected = [by_id[i] for i in sorted(by_id)]
    bundles, digest = graph._read_stage1_silver(directory / "stage1_bundles.jsonl", expected)
    manifest = json.loads((directory / "stage2_manifest.json").read_bytes())
    if manifest.get("stage1_bundles.jsonl") != digest:
        raise ValueError("第一阶段归档校验失败")
    for b in bundles:
        if (b.get("contract_version") not in (graph.LEGACY_STAGE1_CONTRACT, graph.STAGE1_CONTRACT)
                or not isinstance(b.get("compiled"), dict)
                or not all(isinstance(b["compiled"].get(k), list) for k in ("entities", "events"))
                or not isinstance(b["compiled"].get("static_attestations"), dict)):
            raise ValueError(f"第一阶段记录不完整：{b['entry']['entry_id']}")
    return {b["entry"]["entry_id"]: b for b in bundles}


def commit_entry(conn, bundle, by_title, runner):
    entry = bundle["entry"]
    eid = entry["entry_id"]
    piece, _ = graph.materialize_v3_db(Path(":memory:"), [bundle], by_title, blocked_pairs=[],
                                       conflicts=[], extra_aliases=[])
    with closing(piece):
        entities, events = resolve(conn, piece, entry, runner)

        def links(results):
            return {i: d["target"] for i, d in results.items() if d["action"] == "link"}

        with conn:
            conn.execute("BEGIN IMMEDIATE")
            append_graph(conn, piece, entity_links=links(entities), event_links=links(events),
                         pending={}, entry_id=eid)
            record = {"entry": eid, "entities": entities, "events": events,
                      "sha256": hashlib.sha256(json.dumps(bundle, sort_keys=True).encode()).hexdigest()}
            conn.execute("INSERT INTO OrderedEntries(entry_id,record) VALUES(?,?)",
                         (eid, json.dumps(record, ensure_ascii=False)))
        return record


def build(db_path, bundles, by_id, by_title, runner, *, resume=False):
    if resume and Path(db_path).exists():
        conn = sqlite3.connect(db_path)
        conn.execute("PRAGMA foreign_keys = ON")
    else:
        conn = graph.schema_v3.init_v3_db(db_path, pipeline_version=VERSION)
    with closing(conn):
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS OrderedEntries (
                seq INTEGER PRIMARY KEY, entry_id INTEGER UNIQUE NOT NULL, record TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_lookup_title ON Entities(title);
            CREATE INDEX IF NOT EXISTS idx_lookup_alias ON EntityAliases(alias);
        """)
        done_ids = {r[0] for r in conn.execute("SELECT entry_id FROM OrderedEntries")}
        bundles_list = list(bundles)
        total = len(bundles_list)
        for idx, bundle in enumerate(bundles_list, 1):
            eid = bundle["entry"]["entry_id"]
            if eid in done_ids:
                continue
            commit_entry(conn, bundle, by_title, runner)
            if idx == 1 or idx % 5 == 0 or idx == total:
                title = bundle["entry"].get("title", "")
                meter = getattr(runner, "meter", None)
                calls = f" api={meter.api_calls} cache={meter.cache_hits}" if meter else ""
                print(f"[V1.2 {idx}/{total}] committed {eid} {title}{calls}", flush=True)
        with conn:
            consolidate_graph(conn)
        conn.execute("INSERT OR REPLACE INTO SchemaMeta VALUES('ordered_state','review')")
        conn.commit()
    report = graph.verify_acceptance(db_path, by_id)
    graph.require_acceptance(report)
    return report
