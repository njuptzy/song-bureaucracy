#!/usr/bin/env python3
"""Read-only dictionary staging and lookup tool for song-historiography-extract.

STRICT ISOLATION:
- Reads ONLY the read-only Song bureaucracy dictionary SQLite table (`chapter1t12`).
- NEVER reads primary-source RAG DBs (`historical_sources_rag.db`), `data/` primary texts,
  live visualization DBs (`8155`/`8156`), or baseline DBs.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sqlite3
from typing import Any

DEFAULT_DICT_DB = Path(
    "/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_dictionary_ch1t12.db"
)


def _open_dict_ro(db_path: Path) -> sqlite3.Connection:
    if not db_path.is_file():
        raise FileNotFoundError(f"只读辞典库不存在: {db_path}")
    return sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)


def _row_to_entry(row: tuple[Any, ...]) -> dict[str, Any]:
    eid, title, catalog, page, text, fields_raw = row
    fields: dict[str, Any] = {}
    if fields_raw:
        try:
            parsed = json.loads(fields_raw)
            if isinstance(parsed, dict):
                fields = parsed
        except Exception:
            fields = {"_raw_fields": str(fields_raw)}
    parts = [p for p in str(catalog or "").split("/") if p]
    chapter = next((p for p in parts if p.startswith("第") and "编" in p), "")
    gate = parts[-1] if parts else ""
    return {
        "id": int(eid),
        "title": str(title or "").strip(),
        "catalog": str(catalog or "").strip(),
        "chapter": chapter,
        "gate": gate,
        "page": str(page or "").strip(),
        "text": str(text or ""),
        "fields": fields,
    }


def load_entries(
    db_path: Path,
    *,
    ids: list[int] | None = None,
    catalog_like: str | None = None,
    id_range: tuple[int, int] | None = None,
) -> list[dict[str, Any]]:
    con = _open_dict_ro(db_path)
    try:
        sql = "SELECT id, title, catalog, page, text, fields FROM chapter1t12"
        clauses: list[str] = []
        params: list[Any] = []
        if ids:
            placeholders = ",".join("?" for _ in ids)
            clauses.append(f"id IN ({placeholders})")
            params.extend(ids)
        if catalog_like:
            clauses.append("catalog LIKE ?")
            params.append(catalog_like)
        if id_range:
            clauses.append("id BETWEEN ? AND ?")
            params.extend([id_range[0], id_range[1]])
        if clauses:
            sql += " WHERE " + " AND ".join(clauses)
        sql += " ORDER BY id ASC"
        return [_row_to_entry(r) for r in con.execute(sql, params).fetchall()]
    finally:
        con.close()


def export_title_index(db_path: Path, out_file: Path) -> int:
    """Export lightweight (id, title, chapter, gate, page) index for read-only subagent lookup."""
    con = _open_dict_ro(db_path)
    try:
        rows = con.execute("SELECT id, title, catalog, page FROM chapter1t12 ORDER BY id ASC").fetchall()
    finally:
        con.close()
    items = []
    for eid, title, catalog, page in rows:
        parts = [p for p in str(catalog or "").split("/") if p]
        chapter = next((p for p in parts if p.startswith("第") and "编" in p), "")
        gate = parts[-1] if parts else ""
        items.append({"id": int(eid), "title": str(title or "").strip(), "chapter": chapter, "gate": gate, "page": str(page or "")})
    out_file.parent.mkdir(parents=True, exist_ok=True)
    out_file.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
    return len(items)


def cmd_stage(args: argparse.Namespace) -> None:
    ids = [int(x.strip()) for x in args.ids.split(",") if x.strip()] if args.ids else None
    id_range = None
    if args.id_range:
        lo, hi = args.id_range.split("-", 1)
        id_range = (int(lo.strip()), int(hi.strip()))
    entries = load_entries(
        Path(args.dict_db),
        ids=ids,
        catalog_like=args.catalog_like,
        id_range=id_range,
    )
    if not entries:
        raise SystemExit("未匹配到任何辞典词条，请检查 --ids / --catalog-like / --id-range。")

    cluster_dir = Path(args.cluster_dir)
    cluster_dir.mkdir(parents=True, exist_ok=True)

    # Full entries payload for the cluster
    meta = {
        "cluster_id": args.cluster_id or cluster_dir.name,
        "entry_count": len(entries),
        "entry_ids": [e["id"] for e in entries],
        "chapters": sorted({e["chapter"] for e in entries if e["chapter"]}),
        "gates": sorted({e["gate"] for e in entries if e["gate"]}),
        "total_chars": sum(len(e["text"]) + sum(len(str(v)) for v in e["fields"].values()) for e in entries),
        "batch_size": args.batch_size,
    }
    (cluster_dir / "cluster_meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    (cluster_dir / "input_entries.json").write_text(json.dumps(entries, ensure_ascii=False, indent=2), encoding="utf-8")

    # Compact index of entries in this cluster (for 01_entity_identity overview)
    compact = [
        {
            "id": e["id"],
            "title": e["title"],
            "gate": e["gate"],
            "page": e["page"],
            "field_keys": list(e["fields"].keys()),
            "opening": (e["text"] or "").replace("\n", " ")[:160],
        }
        for e in entries
    ]
    (cluster_dir / "entry_index.json").write_text(json.dumps(compact, ensure_ascii=False, indent=2), encoding="utf-8")

    # Deterministic sub-batch chunking (preserves dictionary order, never needs an LLM to chunk)
    batches_dir = cluster_dir / "batches"
    batches_dir.mkdir(exist_ok=True)
    for old in batches_dir.glob("batch_*.json"):
        old.unlink()
    bs = max(5, int(args.batch_size))
    batch_manifest = []
    for idx in range(0, len(entries), bs):
        sub = entries[idx : idx + bs]
        bnum = idx // bs + 1
        bfile = batches_dir / f"batch_{bnum:02d}.json"
        bfile.write_text(json.dumps(sub, ensure_ascii=False, indent=2), encoding="utf-8")
        batch_manifest.append({
            "batch_no": bnum,
            "file": str(bfile.relative_to(cluster_dir)),
            "count": len(sub),
            "entry_ids": [e["id"] for e in sub],
            "titles": [e["title"] for e in sub],
        })
    (cluster_dir / "batch_manifest.json").write_text(json.dumps(batch_manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    if args.title_index_out:
        export_title_index(Path(args.dict_db), Path(args.title_index_out))

    print(json.dumps({
        "status": "ok",
        "cluster_dir": str(cluster_dir),
        "entry_count": len(entries),
        "batch_count": len(batch_manifest),
        "total_chars": meta["total_chars"],
    }, ensure_ascii=False))


def cmd_lookup(args: argparse.Namespace) -> None:
    con = _open_dict_ro(Path(args.dict_db))
    try:
        if args.id is not None:
            rows = con.execute(
                "SELECT id, title, catalog, page, text, fields FROM chapter1t12 WHERE id = ?",
                (int(args.id),),
            ).fetchall()
            out = [_row_to_entry(r) for r in rows]
        else:
            q = f"%{args.query.strip()}%"
            rows = con.execute(
                "SELECT id, title, catalog, page, substr(text, 1, 140) FROM chapter1t12 WHERE title LIKE ? ORDER BY length(title) ASC, id ASC LIMIT ?",
                (q, int(args.limit)),
            ).fetchall()
            out = [
                {"id": int(r[0]), "title": r[1], "catalog": r[2], "page": r[3], "opening": r[4]}
                for r in rows
            ]
    finally:
        con.close()
    print(json.dumps(out, ensure_ascii=False, indent=2))


def cmd_export_index(args: argparse.Namespace) -> None:
    n = export_title_index(Path(args.dict_db), Path(args.out))
    print(json.dumps({"status": "ok", "count": n, "out": args.out}, ensure_ascii=False))


def main() -> None:
    ap = argparse.ArgumentParser(description="Read-only Song dictionary query and cluster staging tool.")
    ap.add_argument("--dict-db", default=str(DEFAULT_DICT_DB), help="Path to read-only dictionary SQLite DB.")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_stage = sub.add_parser("stage", help="Stage a cluster's entries and deterministic sub-batches.")
    p_stage.add_argument("--cluster-dir", required=True)
    p_stage.add_argument("--cluster-id", default="")
    p_stage.add_argument("--ids", default="", help="Comma-separated dictionary entry IDs.")
    p_stage.add_argument("--id-range", default="", help="Inclusive ID range, e.g. 978-1007.")
    p_stage.add_argument("--catalog-like", default="", help="SQL LIKE pattern on catalog, e.g. '%%四、三司门%%'.")
    p_stage.add_argument("--batch-size", type=int, default=20)
    p_stage.add_argument("--title-index-out", default="", help="Optional path to write full read-only title index JSON.")
    p_stage.set_defaults(func=cmd_stage)

    p_look = sub.add_parser("lookup", help="Read-only lookup by exact ID or title substring.")
    p_look.add_argument("--id", type=int, default=None)
    p_look.add_argument("--query", default="")
    p_look.add_argument("--limit", type=int, default=15)
    p_look.set_defaults(func=cmd_lookup)

    p_idx = sub.add_parser("export-index", help="Export lightweight 5,252-entry read-only title index.")
    p_idx.add_argument("--out", required=True)
    p_idx.set_defaults(func=cmd_export_index)

    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
