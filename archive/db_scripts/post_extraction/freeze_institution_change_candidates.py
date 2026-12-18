"""Freeze the source records for reviewing existing institutional changes."""

import argparse
from contextlib import closing
import json
from pathlib import Path
import sqlite3
from tempfile import NamedTemporaryFile


CHANGE_TYPES = (
    "establish", "restore", "abolish", "rename", "reorganize",
    "split", "merge", "incorporate", "affiliation_change",
    "duty_transfer", "duty_change", "staffing_change",
)


def freeze_candidates(database: Path) -> dict:
    database = database.resolve(strict=True)
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        citations = {}
        for row in db.execute("""
            SELECT id, target_table, target_id, citation, quotation, conflict_flag
            FROM Citations
            WHERE target_table IN ('Timepoints', 'Relationships')
            ORDER BY id
        """):
            citations.setdefault((row["target_table"], row["target_id"]), []).append({
                "id": row["id"], "citation": row["citation"], "quotation": row["quotation"],
                "conflict_flag": row["conflict_flag"],
            })
        points = {}
        for row in db.execute("""
            SELECT t.id, t.entity_id, e.title, t.time, t.event,
                   t.event_type, t.lifecycle_effect
            FROM Timepoints t JOIN Entities e ON e.id = t.entity_id
            WHERE e.type = '机构'
            ORDER BY t.id
        """):
            point_id = row["id"]
            points[point_id] = dict(
                row, ref=f"T{point_id}", citations=citations.get(("Timepoints", point_id), []),
            )
        timepoints = [point for point in points.values() if point["event_type"] in CHANGE_TYPES]
        relationships = []
        for row in db.execute("""
            SELECT r.id, r.subject_id, r.object_id, r.relation_type, r.relation_subtype
            FROM Relationships r
            JOIN Timepoints a ON a.id = r.subject_id
            JOIN Timepoints b ON b.id = r.object_id
            JOIN Entities ea ON ea.id = a.entity_id
            JOIN Entities eb ON eb.id = b.entity_id
            WHERE r.relation_type = '前后演变' AND ea.type = '机构' AND eb.type = '机构'
            ORDER BY r.id
        """):
            relation_id = row["id"]
            relationships.append(dict(
                row, ref=f"R{relation_id}",
                subject=points[row["subject_id"]], object=points[row["object_id"]],
                citations=citations.get(("Relationships", relation_id), []),
            ))
    return {
        "format_version": 1,
        "database": str(database),
        "counts": {
            "timepoints": len(timepoints),
            "relationships": len(relationships),
            "relationships_with_subtype": sum(
                bool((row["relation_subtype"] or "").strip()) for row in relationships
            ),
        },
        "timepoints": timepoints,
        "relationships": relationships,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()

    manifest = freeze_candidates(args.database)
    with NamedTemporaryFile(
        mode="w", encoding="utf-8", dir=args.output.parent, prefix=".change-candidates.",
    ) as temporary:
        json.dump(manifest, temporary, ensure_ascii=False, indent=2)
        temporary.write("\n")
        temporary.flush()
        try:
            args.output.hardlink_to(temporary.name)
        except FileExistsError:
            parser.exit(2, f"候选清单已存在：{args.output}\n")
    print(json.dumps(manifest["counts"], ensure_ascii=False))


if __name__ == "__main__":
    main()
