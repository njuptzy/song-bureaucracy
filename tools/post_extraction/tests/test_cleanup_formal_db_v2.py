import sqlite3
import tempfile
import unittest
from pathlib import Path

from tools.post_extraction import cleanup_formal_db_v2 as C


def _build_fixture(db: Path) -> None:
    conn = sqlite3.connect(db)
    conn.executescript(
        """
        CREATE TABLE Entities (id INTEGER PRIMARY KEY, title TEXT NOT NULL, type TEXT);
        CREATE TABLE Timepoints (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entity_id INTEGER NOT NULL REFERENCES Entities(id),
            time TEXT, event TEXT,
            prev_id INTEGER REFERENCES Timepoints(id),
            succ_id INTEGER REFERENCES Timepoints(id),
            attr_officer_type TEXT, attr_grade TEXT,
            event_type TEXT NOT NULL DEFAULT 'record',
            lifecycle_effect TEXT NOT NULL DEFAULT 'preserve',
            change_group TEXT, change_type TEXT, change_review_status TEXT
        );
        CREATE TABLE Relationships (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            subject_id INTEGER NOT NULL REFERENCES Timepoints(id),
            object_id INTEGER NOT NULL REFERENCES Timepoints(id),
            relation_type TEXT, staff_quota INTEGER, staff_type TEXT,
            staff_role TEXT, staff_group TEXT, quantity_kind TEXT, quota_scope TEXT,
            edge_action TEXT
        );
        CREATE TABLE Citations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            target_table TEXT NOT NULL, target_id INTEGER NOT NULL,
            citation TEXT, quotation TEXT, source_tier TEXT
        );
        CREATE TABLE NormalizedTimes (
            timepoint_id INTEGER PRIMARY KEY REFERENCES Timepoints(id),
            raw_time TEXT NOT NULL, year_start INTEGER, year_end INTEGER,
            month INTEGER, is_leap_month INTEGER NOT NULL DEFAULT 0, day INTEGER,
            end_month INTEGER, end_is_leap_month INTEGER NOT NULL DEFAULT 0, end_day INTEGER,
            month_text TEXT, day_text TEXT, end_month_text TEXT, end_day_text TEXT,
            sort_order INTEGER, time_type TEXT NOT NULL, parse_note TEXT
        );
        CREATE TABLE TimepointFacts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timepoint_id INTEGER NOT NULL REFERENCES Timepoints(id),
            fact_type TEXT NOT NULL, content TEXT NOT NULL, quotation TEXT NOT NULL
        );
        CREATE TABLE AtomicOperations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timepoint_id INTEGER REFERENCES Timepoints(id),
            relation_id INTEGER REFERENCES Relationships(id),
            axis TEXT NOT NULL, op TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE TABLE Duties (id INTEGER PRIMARY KEY, canonical_name TEXT NOT NULL);
        CREATE TABLE DutyAssignments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            duty_id INTEGER NOT NULL REFERENCES Duties(id),
            holder_timepoint_id INTEGER REFERENCES Timepoints(id),
            holder_entity_id INTEGER NOT NULL REFERENCES Entities(id),
            holder_type TEXT NOT NULL, edge_action TEXT NOT NULL,
            is_shared INTEGER NOT NULL DEFAULT 0, scope_note TEXT,
            evidence_precision TEXT, citation_id INTEGER REFERENCES Citations(id),
            created_at TEXT NOT NULL
        );
        CREATE TABLE DutyEvolutions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_duty_id INTEGER NOT NULL REFERENCES Duties(id),
            target_duty_id INTEGER NOT NULL REFERENCES Duties(id),
            timepoint_id INTEGER REFERENCES Timepoints(id),
            op_type TEXT NOT NULL, citation_id INTEGER REFERENCES Citations(id),
            created_at TEXT NOT NULL
        );
        CREATE TABLE DataConflicts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timepoint_id INTEGER REFERENCES Timepoints(id),
            relation_id INTEGER REFERENCES Relationships(id),
            conflict_type TEXT NOT NULL, summary TEXT NOT NULL
        );
        CREATE TABLE BuildRecords (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            target_table TEXT NOT NULL, target_id INTEGER NOT NULL,
            source_entry TEXT NOT NULL, decision TEXT NOT NULL
        );
        CREATE TABLE TimeNormalizationMetadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        """
    )

    conn.executemany(
        "INSERT INTO Entities (id, title, type) VALUES (?,?,?)",
        [
            (227, "都大提举在京诸司库务司", "机构"),
            (1377, "税赋案", "机构"),
            (2311, "太医局堂长", "官职"),
            (6053, "管勾学事", "官职"),
            (6204, "西京留守司", "机构"),
            (6193, "西京守", "官职"),
            (9999, "修内司", "机构"),
        ],
    )
    conn.executemany(
        "INSERT INTO Timepoints (id, entity_id, time, event, attr_grade, event_type, lifecycle_effect, change_review_status) VALUES (?,?,?,?,?,?,?,?)",
        [
            (458, 227, "北宋景德二年十月十五日", "始置主点", None, "establish", "activate", "已归类"),
            (5315, 227, "北宋景德二年十月十五日", "始置重复点", None, "establish", "activate", "已归类"),
            (9900, 9999, "北宋景德二年十月十五日", "隶诸司库务司", None, "record", "attest", None),
            (2781, 1377, "宋代", "税赋案分三窠", None, "split", "attest", "已归类"),
            (4746, 2311, "北宋", "掌讲堂", "每月在学生食钱外增给一贯", "record", "attest", None),
            (12446, 6053, "宋代（未载具体年月）", "南宋绍兴十三年九月二十日复旧制", None, "staffing_change", "attest", "已归类"),
            (12325, 6204, "北宋", "西京留守司", None, "record", "attest", None),
            (12314, 6193, "北宋", "西京守", None, "record", "attest", None),
        ],
    )
    conn.execute("UPDATE Timepoints SET succ_id=5315 WHERE id=458")
    conn.execute("UPDATE Timepoints SET prev_id=458 WHERE id=5315")

    conn.executemany(
        "INSERT INTO NormalizedTimes (timepoint_id, raw_time, year_start, year_end, sort_order, time_type) VALUES (?,?,?,?,?,?)",
        [
            (458, "北宋景德二年十月十五日", 1005, 1005, 100502015, "exact"),
            (5315, "北宋景德二年十月十五日", 1005, 1005, 100502015, "exact"),
            (9900, "北宋景德二年十月十五日", 1005, 1005, 100502015, "exact"),
            (2781, "宋代", 960, 1279, 96000000, "bounded"),
            (4746, "北宋", 960, 1127, 96000000, "bounded"),
            (12446, "宋代（未载具体年月）", 960, 1279, 96000000, "bounded"),
            (12325, "北宋", 960, 1127, 96000000, "bounded"),
            (12314, "北宋", 960, 1127, 96000000, "bounded"),
        ],
    )

    # Relationships: duplicate edge produced when 5315 merges into 458 + R10315 mislabeled 统称与实例
    conn.executemany(
        "INSERT INTO Relationships (id, subject_id, object_id, relation_type) VALUES (?,?,?,?)",
        [
            (1, 458, 9900, "上下级机构"),
            (2, 5315, 9900, "上下级机构"),
            (10315, 12325, 12314, "统称与实例"),
        ],
    )

    conn.executemany(
        "INSERT INTO Citations (id, target_table, target_id, citation, quotation, source_tier) VALUES (?,?,?,?,?,?)",
        [
            (10, "Timepoints", 458, "《宋代官制辞典》第1页", "景德二年置", None),
            (11, "Timepoints", 458, "《宋代官制辞典》第1页", "景德二年置", "dictionary"),
            (12, "Timepoints", 5315, "《宋代官制辞典》第2页", "领修内司", "dictionary"),
            (6745, "Timepoints", 2781, "《宋代官制辞典》第3页", "分设三窠", "dictionary"),
        ],
    )
    conn.execute("INSERT INTO Duties (id, canonical_name) VALUES (1529, '课利窠课利事务')")
    conn.execute("INSERT INTO AtomicOperations (timepoint_id, axis, op, created_at) VALUES (458, 'A', 'Add', '2026-12-02')")
    conn.execute("INSERT INTO AtomicOperations (timepoint_id, axis, op, created_at) VALUES (5315, 'A', 'Add', '2026-12-02')")
    conn.execute("INSERT INTO TimeNormalizationMetadata VALUES ('normalization_version', '1.6.2')")
    conn.commit()
    conn.close()


class CleanupFormalDbV2Test(unittest.TestCase):
    def test_cleanup_and_idempotency(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "test.db"
            _build_fixture(db)

            rep1 = C.run_cleanup(db)
            self.assertEqual(rep1["integrity"]["foreign_key_errors"], 0)
            self.assertEqual(rep1["integrity"]["integrity_check"], ["ok"])

            conn = sqlite3.connect(db)
            # C1: source_tier filled & dup citation removed
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM Citations WHERE source_tier IS NULL").fetchone()[0], 0)
            # 10 & 11 deduped -> 10 kept, 12 migrated from 5315 -> 458
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM Citations WHERE target_table='Timepoints' AND target_id=458").fetchone()[0], 2)
            # C2: D1529 DutyAssignment inserted
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM DutyAssignments WHERE duty_id=1529").fetchone()[0], 1)
            # C3: T12446 updated to exact 1143-09-20
            self.assertEqual(
                conn.execute("SELECT time_type, year_start, month, day FROM NormalizedTimes WHERE timepoint_id=12446").fetchone(),
                ("exact", 1143, 9, 20),
            )
            # C4: T4746 dirty attr_grade cleared
            self.assertIsNone(conn.execute("SELECT attr_grade FROM Timepoints WHERE id=4746").fetchone()[0])
            # C5: R10315 converted to 编制隶属
            self.assertEqual(
                conn.execute("SELECT relation_type, staff_role, staff_group FROM Relationships WHERE id=10315").fetchone(),
                ("编制隶属", "长官", "official"),
            )
            # C6: T5315 merged into T458, dup edge R2 removed, prev/succ clean
            self.assertIsNone(conn.execute("SELECT id FROM Timepoints WHERE id=5315").fetchone())
            self.assertIsNone(conn.execute("SELECT id FROM Relationships WHERE id=2").fetchone())
            self.assertEqual(conn.execute("SELECT prev_id, succ_id FROM Timepoints WHERE id=458").fetchone(), (None, None))
            # C7: TimeNormalizationMetadata updated to 1.7.0
            self.assertEqual(
                conn.execute("SELECT value FROM TimeNormalizationMetadata WHERE key='normalization_version'").fetchone()[0],
                "1.7.0",
            )
            # C8: TimelineEvents active for all surviving TPs and 0 for merged T5315
            self.assertEqual(
                conn.execute("SELECT COUNT(*) FROM TimelineEvents WHERE source_key='T5315' AND active=1").fetchone()[0],
                0,
            )
            self.assertEqual(
                conn.execute("SELECT COUNT(*) FROM TimelineEvents WHERE source_key='T458' AND active=1").fetchone()[0],
                1,
            )
            conn.close()

            # Second run must be strictly idempotent
            rep2 = C.run_cleanup(db)
            self.assertEqual(rep2["c1_citations"], {"source_tier_filled": 0, "duplicate_citations_removed": 0})
            self.assertEqual(rep2["c2_orphan_duty"], {"duty_assignments_added": 0})
            self.assertEqual(rep2["c3_c5_attrs_and_rels"], {"t12446_time_fixed": 0, "dirty_attr_grade_cleared": 0, "cross_type_staffing_fixed": 0})
            self.assertEqual(rep2["c6_dup_timepoints"]["duplicate_tps_merged"], 0)
            self.assertEqual(rep2["c7_time_meta"]["metadata_updated"], 0)


if __name__ == "__main__":
    unittest.main()
