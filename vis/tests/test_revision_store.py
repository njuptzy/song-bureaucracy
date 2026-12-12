from contextlib import closing
import importlib.util
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from extraction_agent.v2_clean.schema_v2 import SCHEMA_V2_SQL  # noqa: E402

MODULE_PATH = ROOT / "vis/backend/revision_store.py"
SPEC = importlib.util.spec_from_file_location("revision_store", MODULE_PATH)
REVISION = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(REVISION)


def normalize_time(raw_time: str) -> dict:
    raw = (raw_time or "").strip()
    if raw in ("", "原文未载", "未载", "无纪年", "不详", "无"):
        return {
            "time_type": "undated",
            "year_start": None,
            "year_end": None,
            "month": None,
            "day": None,
            "is_leap_month": 0,
            "end_month": None,
            "end_day": None,
            "end_is_leap_month": 0,
            "sort_order": None,
            "parse_note": "原文未载时间",
        }
    digits = "".join(character for character in raw if character.isdigit())
    year = int(digits[:4]) if len(digits) >= 4 else None
    time_type = "unresolved"
    if year is not None:
        time_type = "pre_song" if year < 960 else "exact"
    return {
        "time_type": time_type,
        "year_start": year,
        "year_end": year,
        "month": None,
        "day": None,
        "is_leap_month": 0,
        "end_month": None,
        "end_day": None,
        "end_is_leap_month": 0,
        "sort_order": year * 10000 if year is not None else None,
        "parse_note": "测试标准化",
    }


def insert_normalized_time(connection: sqlite3.Connection, tp_id: int, raw_time: str) -> None:
    nt = normalize_time(raw_time)
    connection.execute(
        """
        INSERT INTO NormalizedTimes(
            timepoint_id,time_type,year_start,year_end,
            month,day,is_leap_month,end_month,end_day,end_is_leap_month,
            sort_order,parse_note
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        """,
        (
            tp_id,
            nt["time_type"],
            nt["year_start"],
            nt["year_end"],
            nt["month"],
            nt["day"],
            nt["is_leap_month"],
            nt["end_month"],
            nt["end_day"],
            nt["end_is_leap_month"],
            nt["sort_order"],
            nt["parse_note"],
        ),
    )


def make_database(path: Path) -> None:
    """Create a temporary V2 10-table SQLite fixture database."""
    connection = sqlite3.connect(path)
    connection.executescript(SCHEMA_V2_SQL)
    connection.executemany(
        "INSERT INTO SchemaMeta(key, value) VALUES (?, ?)",
        [
            ("schema_version", "v2.0-clean-10tables"),
            ("pipeline_version", "test-v2"),
        ],
    )
    connection.executemany(
        """
        INSERT INTO Entities(id,title,type,canonical_entity_id,inst_category,identity_note,source_entry_id)
        VALUES (?,?,?,?,?,?,?)
        """,
        [
            (1, "甲司", "机构", 1, "中央机构", None, 101),
            (2, "乙司", "机构", 2, "中央机构", None, 102),
            (3, "甲官", "官职", 3, None, None, 103),
        ],
    )
    connection.execute(
        "INSERT INTO Events(id,raw_time,summary,participants_json) VALUES (?,?,?,?)",
        (
            1,
            "1010年",
            "甲司改置乙司",
            json.dumps(
                [
                    {"entity_id": 1, "title": "甲司", "role": "source"},
                    {"entity_id": 2, "title": "乙司", "role": "target"},
                ],
                ensure_ascii=False,
            ),
        ),
    )
    connection.executemany(
        """
        INSERT INTO Timepoints(
            id,entity_id,event_id,raw_time,summary,lifecycle_effect,
            duty_state,office_role,personnel_track,grade,appointment_note
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?)
        """,
        [
            (10, 1, 1, "1000年", "甲司初置", "preserve", None, None, None, None, None),
            (11, 1, None, "1020年", "甲司后续", "preserve", None, None, None, None, None),
            (20, 2, 1, "1010年", "乙司初置", "preserve", None, None, None, None, None),
            (30, 3, None, "1010年", "甲官设置", "preserve", None, "职事官", "文官", None, None),
        ],
    )
    for tp_id, raw in [(10, "1000年"), (11, "1020年"), (20, "1010年"), (30, "1010年")]:
        insert_normalized_time(connection, tp_id, raw)

    connection.executemany(
        """
        INSERT INTO Relationships(
            id,event_id,subject_tp_id,object_tp_id,relation_type,edge_action,
            control_mode,staff_role,quota_min,quota_max,quota_text,quota_scope
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        """,
        [
            (100, 1, 10, 20, "前后演变", "evolve", None, None, None, None, None, None),
            (101, None, 10, 30, "前后演变", "evolve", None, None, None, None, None, None),
        ],
    )
    connection.execute(
        """
        INSERT INTO AtomicOperations(
            id,event_id,timepoint_id,relation_id,axis,op,edge_kind,
            subtype_code,subtype_label,source_ids_json,target_ids_json,payload_json
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        """,
        (
            500,
            1,
            20,
            100,
            "A",
            "Transform",
            "E_T",
            3,
            "机构改置",
            "[1]",
            "[2]",
            json.dumps(
                {
                    "op": "Transform",
                    "source": "甲司",
                    "target": "乙司",
                    "axis": "A",
                    "edge_kind": "E_T",
                    "subtype_code": 3,
                    "subtype_label": "机构改置",
                },
                ensure_ascii=False,
            ),
        ),
    )
    connection.executemany(
        """
        INSERT INTO Citations(id,target_table,target_id,dict_entry_id,citation,quotation,source_doc_id)
        VALUES (?,?,?,?,?,?,?)
        """,
        [
            (1000, "Timepoints", 10, 101, "《测试志》卷一", "甲司初置", None),
            (1001, "Relationships", 100, 101, "《测试志》卷一", "甲司改为乙司", None),
            (1002, "Entities", 1, 101, "《测试志》卷一", "甲司条原文", None),
        ],
    )
    connection.commit()
    connection.close()


class RevisionStoreTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.database = self.root / "entries_v2.db"
        make_database(self.database)
        self.store = REVISION.RevisionStore(self.database, normalize_time)

    def tearDown(self):
        self.temporary.cleanup()

    @staticmethod
    def existing_evidence(citation_id=1000):
        return [{"mode": "existing", "citation_id": citation_id}]

    def fresh_store(self, setup_sql: list[tuple[str, tuple]]):
        database = self.root / f"extra-{len(list(self.root.iterdir()))}.db"
        make_database(database)
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute("PRAGMA foreign_keys = ON")
            for sql, params in setup_sql:
                connection.execute(sql, params)
        return database, REVISION.RevisionStore(database, normalize_time)

    def snapshot_all_tables(self, db_path: Path) -> dict[str, list[tuple]]:
        with closing(sqlite3.connect(db_path)) as connection, connection:
            existing = {r[0] for r in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            return {
                table: connection.execute(
                    f'SELECT * FROM "{table}" ORDER BY "{REVISION.ROW_KEYS[table]}"'
                ).fetchall()
                for table in REVISION.SUPPORTED_TABLES
                if table in existing
            }

    def test_empty_preview_skips_full_database_materialization(self):
        with patch.object(self.store, "_materialize", side_effect=AssertionError("full read")):
            preview = self.store.preview()
        self.assertEqual(preview["state"], self.store.state())
        self.assertEqual(preview["differences"], [])
        self.assertEqual(preview["affected_entity_ids"], [])
        self.assertEqual(preview["affected_years"], [])
        self.assertEqual(preview["validation"], {"valid": True, "errors": []})
        self.assertEqual(
            set(preview["patch"]),
            {
                "entities",
                "timepoints",
                "relationships",
                "citations",
                "normalized_times",
                "atomic_operations",
                "events",
            },
        )
        self.assertTrue(all(value == {"upsert": [], "delete": []} for value in preview["patch"].values()))

    def test_preview_replays_entity_group_before_projecting_mixed_group(self):
        self.store.add_group({"reason": "校订机构分类", "operations": [
            {"action": "update", "target_table": "Entities", "target_id": 1,
             "after": {"inst_category": "内廷机构"}, "evidence": self.existing_evidence(1002)},
        ]})
        self.store.add_group({"reason": "补引并修正纪年", "operations": [
            {"action": "update", "target_table": "Citations", "target_id": 1000,
             "after": {"quotation": "甲司始置"}},
            {"action": "update", "target_table": "Timepoints", "target_id": 10,
             "after": {"time": "1005年"}, "evidence": self.existing_evidence()},
        ]})
        diffs = self.store.preview()["differences"]
        tp = next(d for d in diffs if d["target_table"] == "Timepoints")
        self.assertEqual((tp["before"]["year_start"], tp["after"]["year_start"]), (1000, 1005))
        for row in (tp["before"], tp["after"]):
            self.assertEqual(row["attr_category"], "内廷机构")
        self.store.undo()
        self.assertEqual([d["target_table"] for d in self.store.preview()["differences"]], ["Entities"])
        self.store.redo()
        self.assertEqual(self.store.preview()["differences"], diffs)

    def test_draft_preview_undo_redo_and_refresh_do_not_write_formal_database(self):
        self.store.add_group({
            "label": "校正甲司纪年",
            "reason": "原时间录入错误",
            "operations": [{
                "action": "update",
                "target_table": "Timepoints",
                "target_id": 10,
                "after": {"time": "1005年", "event": "甲司设置"},
                "evidence": self.existing_evidence(),
            }],
        })
        with closing(sqlite3.connect(self.database)) as connection, connection:
            self.assertEqual(
                connection.execute("SELECT raw_time, summary FROM Timepoints WHERE id=10").fetchone(),
                ("1000年", "甲司初置"),
            )

        preview = self.store.preview()
        self.assertTrue(preview["validation"]["valid"])
        changed = preview["patch"]["timepoints"]["upsert"][0]
        self.assertEqual(changed["raw_time"], "1005年")
        self.assertEqual(changed["time"], "1005年")
        self.assertEqual(changed["summary"], "甲司设置")
        self.assertEqual(changed["event"], "甲司设置")
        self.assertEqual(changed["year_start"], 1005)
        self.assertLess(len(REVISION.canonical_json(preview)), 100_000)

        # DraftOperations in SQLite keeps pure V2 columns
        with closing(sqlite3.connect(self.store.revisions_db)) as rev_conn:
            after_raw = json.loads(
                rev_conn.execute(
                    "SELECT after_json FROM DraftOperations WHERE target_table='Timepoints'"
                ).fetchone()[0]
            )
            self.assertIn("raw_time", after_raw)
            self.assertIn("summary", after_raw)
            self.assertNotIn("time", after_raw)
            self.assertNotIn("event", after_raw)

        self.store.undo()
        self.assertEqual(self.store.preview()["patch"]["timepoints"]["upsert"], [])
        refreshed = REVISION.RevisionStore(self.database, normalize_time)
        self.assertTrue(refreshed.state()["draft"]["can_redo"])
        refreshed.redo()
        self.assertEqual(refreshed.preview()["patch"]["timepoints"]["upsert"][0]["time"], "1005年")

    def test_draft_group_accepts_empty_reason(self):
        self.store.add_group({
            "label": "校正甲司纪年",
            "reason": "   ",
            "operations": [{
                "action": "update",
                "target_table": "Timepoints",
                "target_id": 10,
                "after": {"time": "1005年", "event": "甲司设置"},
                "evidence": self.existing_evidence(),
            }],
        })
        draft = self.store.state()["draft"]
        self.assertEqual(draft["groups"][-1].get("reason") or "", "")
        self.assertTrue(self.store.preview()["validation"]["valid"])

    def test_commit_validates_all_eight_v2_citation_target_tables_and_rejects_orphans(self):
        database, store = self.fresh_store([
            ("INSERT INTO EntityAliases(id,entity_id,alias,kind) VALUES (1,1,'甲省','简称')", ()),
            ("INSERT INTO Duties(id,canonical_name,category) VALUES (1,'财赋勾考','财赋'),(2,'钱谷审计','财赋')", ()),
            ("INSERT INTO DutyAssignments(id,event_id,duty_id,timepoint_id,entity_id,action) VALUES (1,1,1,10,1,'assign')", ()),
            ("INSERT INTO DutyEvolutions(id,event_id,source_duty_id,target_duty_id,timepoint_id,op_type) VALUES (1,1,1,2,10,'split')", ()),
            ("INSERT INTO Citations(id,target_table,target_id,dict_entry_id,citation,quotation) VALUES (1101,'EntityAliases',1,101,'志','引文')", ()),
            ("INSERT INTO Citations(id,target_table,target_id,dict_entry_id,citation,quotation) VALUES (1102,'Events',1,101,'志','引文')", ()),
            ("INSERT INTO Citations(id,target_table,target_id,dict_entry_id,citation,quotation) VALUES (1103,'DutyAssignments',1,101,'志','引文')", ()),
            ("INSERT INTO Citations(id,target_table,target_id,dict_entry_id,citation,quotation) VALUES (1104,'DutyEvolutions',1,101,'志','引文')", ()),
            ("INSERT INTO Citations(id,target_table,target_id,dict_entry_id,citation,quotation) VALUES (1105,'AtomicOperations',500,101,'志','引文')", ()),
        ])
        store.add_group({
            "operations": [{
                "action": "update",
                "target_table": "Timepoints",
                "target_id": 10,
                "after": {"time": "1005年"},
            }]
        })
        store.commit("校验八类引文目标表均合法", origin="manual")
        with closing(sqlite3.connect(database)) as connection:
            self.assertEqual(
                connection.execute("SELECT raw_time FROM Timepoints WHERE id=10").fetchone()[0],
                "1005年",
            )

        # Orphan citation on DutyAssignments must fail ORPHAN_CITATION_CHECK_FAILED
        bad_db, bad_store = self.fresh_store([
            ("INSERT INTO Citations(id,target_table,target_id,dict_entry_id,citation,quotation) VALUES (1999,'DutyAssignments',999,101,'志','孤儿')", ()),
        ])
        bad_store.add_group({
            "operations": [{
                "action": "update",
                "target_table": "Timepoints",
                "target_id": 10,
                "after": {"time": "1006年"},
            }]
        })
        with self.assertRaises(REVISION.RevisionError) as raised:
            bad_store.commit("不应提交孤儿引用", origin="manual")
        self.assertEqual(raised.exception.code, "ORPHAN_CITATION_CHECK_FAILED")
        with closing(sqlite3.connect(bad_db)) as connection:
            self.assertEqual(
                connection.execute("SELECT raw_time FROM Timepoints WHERE id=10").fetchone()[0],
                "1000年",
            )

    def test_commit_updates_v2_tables_inherits_dict_entry_id_and_creates_rollback(self):
        self.store.add_group({
            "reason": "依据新核对的原文校正纪年",
            "operations": [{
                "action": "update",
                "target_table": "Timepoints",
                "target_id": 10,
                "after": {"time": "1005年"},
                "evidence": [{
                    "mode": "new",
                    "citation": "《测试志》卷二",
                    "quotation": "景德二年置甲司",
                    "note": "新证据",
                }],
            }],
        })
        result = self.store.commit("校正甲司设置纪年", origin="manual")
        history = self.store.list_commits()["commits"]
        self.assertEqual(history[0]["origin"], "manual")
        self.assertEqual(history[0]["origin_source"], "修订界面")
        self.assertEqual(history[-1]["origin"], "baseline")
        self.assertEqual(result["commit"]["parent_hash"], self.store.state()["baseline"])
        with closing(sqlite3.connect(self.database)) as connection, connection:
            self.assertEqual(
                connection.execute("SELECT raw_time FROM Timepoints WHERE id=10").fetchone()[0],
                "1005年",
            )
            self.assertEqual(
                connection.execute("SELECT year_start FROM NormalizedTimes WHERE timepoint_id=10").fetchone()[0],
                1005,
            )
            cites = connection.execute(
                "SELECT dict_entry_id, citation, quotation FROM Citations WHERE target_table='Timepoints' AND target_id=10 ORDER BY id"
            ).fetchall()
            self.assertEqual(len(cites), 2)
            self.assertEqual(cites[-1], (101, "《测试志》卷二", "景德二年置甲司"))
            self.assertEqual(connection.execute("PRAGMA integrity_check").fetchone()[0], "ok")
        self.assertTrue(self.store.rollback_db.exists())
        self.assertTrue(self.store.rollback_revisions_db.exists())

    def test_delete_latest_commit_reverts_database_and_removes_history(self):
        baseline = self.store.state()["baseline"]
        self.store.add_group({
            "label": "校正甲司纪年",
            "reason": "原时间录入错误",
            "operations": [{
                "action": "update",
                "target_table": "Timepoints",
                "target_id": 10,
                "after": {"time": "1005年"},
                "evidence": self.existing_evidence(),
            }],
        })
        commit_hash = self.store.commit("校正甲司设置纪年")["commit"]["hash"]

        result = self.store.delete_commit(commit_hash)
        self.assertEqual(result["deleted_hash"], commit_hash)
        self.assertEqual(result["head"], baseline)
        self.assertEqual(self.store.state()["head"], baseline)
        self.assertEqual(len(self.store.list_commits()["commits"]), 1)
        with self.assertRaises(REVISION.RevisionError) as context:
            self.store.get_commit(commit_hash)
        self.assertEqual(context.exception.code, "COMMIT_NOT_FOUND")
        with closing(sqlite3.connect(self.database)) as connection, connection:
            self.assertEqual(
                connection.execute("SELECT raw_time FROM Timepoints WHERE id=10").fetchone()[0],
                "1000年",
            )
            self.assertEqual(
                connection.execute("SELECT year_start FROM NormalizedTimes WHERE timepoint_id=10").fetchone()[0],
                1000,
            )
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])
            self.assertEqual(connection.execute("PRAGMA integrity_check").fetchone()[0], "ok")

    def test_merge_entity_retargets_v2_tables_deduplicates_aliases_and_reverts(self):
        database, store = self.fresh_store([
            ("INSERT INTO Entities(id,title,type,canonical_entity_id) VALUES (4,'乙司后身','机构',2)", ()),
            # The valid merge case uses an independent precursor. A direct edge between the
            # merged identities would become a self-loop and belongs in the rejection test.
            ("UPDATE Timepoints SET entity_id=4 WHERE id=10", ()),
            ("UPDATE AtomicOperations SET source_ids_json='[4]' WHERE id=500", ()),
            ("INSERT INTO EntityAliases(id,entity_id,alias,kind) VALUES (1,1,'共称','简称'),(2,2,'共称','简称'),(3,2,'乙省','别称')", ()),
            ("INSERT INTO Citations(id,target_table,target_id,dict_entry_id,citation,quotation) VALUES (1200,'Entities',2,102,'《测试志》卷二','乙司')", ()),
            ("INSERT INTO Citations(id,target_table,target_id,dict_entry_id,citation,quotation) VALUES (1201,'EntityAliases',2,102,'《测试志》卷二','共称引文')", ()),
            ("INSERT INTO Duties(id,canonical_name,category) VALUES (1,'掌乙事','综合政务')", ()),
            ("INSERT INTO DutyAssignments(id,event_id,duty_id,timepoint_id,entity_id,action) VALUES (1,1,1,20,2,'assign')", ()),
            ("INSERT INTO DataConflicts(id,entity_id,timepoint_id,conflict_type,summary) VALUES (1,2,20,'fact_conflict','冲突记载')", ()),
        ])
        original = self.snapshot_all_tables(database)
        store.add_group({
            "label": "合并重复实体",
            "operations": [{
                "action": "merge",
                "target_table": "Entities",
                "target_id": 2,
                "after": {"into": 1},
                "evidence": [{"mode": "new", "citation": "《测试志》卷三", "quotation": "乙司即甲司"}],
            }],
        })
        self.assertTrue(store.preview()["validation"]["valid"])
        commit_hash = store.commit("合并乙司入甲司")["commit"]["hash"]
        with closing(sqlite3.connect(database)) as connection, connection:
            self.assertIsNone(connection.execute("SELECT 1 FROM Entities WHERE id=2").fetchone())
            self.assertEqual(
                connection.execute("SELECT canonical_entity_id FROM Entities WHERE id=4").fetchone()[0],
                1,
            )
            self.assertEqual(
                connection.execute("SELECT entity_id FROM Timepoints WHERE id=20").fetchone()[0],
                1,
            )
            self.assertEqual(
                connection.execute("SELECT alias FROM EntityAliases WHERE entity_id=1 ORDER BY alias").fetchall(),
                [("乙省",), ("共称",)],
            )
            self.assertEqual(
                connection.execute("SELECT target_id FROM Citations WHERE id=1201").fetchone()[0],
                1,
            )
            self.assertEqual(
                connection.execute("SELECT entity_id FROM DutyAssignments WHERE id=1").fetchone()[0],
                1,
            )
            self.assertEqual(
                connection.execute("SELECT entity_id FROM DataConflicts WHERE id=1").fetchone()[0],
                1,
            )
            self.assertEqual(
                json.loads(connection.execute("SELECT target_ids_json FROM AtomicOperations WHERE id=500").fetchone()[0]),
                [1],
            )
            self.assertEqual(
                connection.execute(
                    "SELECT COUNT(*) FROM Citations WHERE target_table='Entities' AND target_id=1 AND quotation='乙司即甲司'"
                ).fetchone()[0],
                1,
            )
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])

        store.delete_commit(commit_hash)
        self.assertEqual(self.snapshot_all_tables(database), original)

    def test_merge_with_existing_evolution_between_identities_requires_edge_review(self):
        with self.assertRaisesRegex(REVISION.RevisionError, "不能指向自身"):
            self.store.add_group({"operations": [{
                "action": "merge", "target_table": "Entities", "target_id": 2, "after": {"into": 1},
                "evidence": [{"mode": "new", "citation": "测试", "quotation": "乙司即甲司"}],
            }]})

    def test_merge_entity_rejects_self_and_cross_type(self):
        evidence = [{"mode": "new", "citation": "《测试志》", "quotation": "测试"}]
        for source, into in ((1, 1), (2, 3)):
            with self.assertRaises(REVISION.RevisionError) as context:
                self.store.add_group({
                    "operations": [{
                        "action": "merge",
                        "target_table": "Entities",
                        "target_id": source,
                        "after": {"into": into},
                        "evidence": evidence,
                    }]
                })
            self.assertEqual(context.exception.code, "INVALID_MERGE")
        with self.assertRaises(REVISION.RevisionError) as context:
            self.store.add_group({
                "operations": [{
                    "action": "update",
                    "target_table": "Entities",
                    "target_id": 1,
                    "after": {"type": "官职"},
                    "evidence": evidence,
                }]
            })
        self.assertEqual(context.exception.code, "FIELD_NOT_EDITABLE")
        updated = self.store.add_group({
            "operations": [{
                "action": "update",
                "target_table": "Entities",
                "target_id": 1,
                "after": {"title": "改名"},
                "evidence": evidence,
            }]
        })
        self.assertEqual(updated["preview"]["patch"]["entities"]["upsert"][0]["title"], "改名")

    def test_hierarchy_relation_can_be_deleted(self):
        database, store = self.fresh_store([
            (
                "INSERT INTO Relationships(id,subject_tp_id,object_tp_id,relation_type,edge_action) "
                "VALUES (102,20,11,'上下级机构','attach')",
                (),
            ),
        ])
        store.add_group({
            "operations": [{
                "action": "delete",
                "target_table": "Relationships",
                "target_id": 102,
                "evidence": [{"mode": "new", "citation": "《测试志》卷四", "quotation": "甲司不隶乙司"}],
            }]
        })
        store.commit("删除误建的上下级关系")
        with closing(sqlite3.connect(database)) as connection, connection:
            self.assertIsNone(connection.execute("SELECT 1 FROM Relationships WHERE id=102").fetchone())

    def test_delete_commit_rejects_baseline_middle_history_and_nonempty_draft(self):
        baseline = self.store.state()["baseline"]
        with self.assertRaises(REVISION.RevisionError) as baseline_error:
            self.store.delete_commit(baseline)
        self.assertEqual(baseline_error.exception.code, "BASELINE_DELETE_FORBIDDEN")

        def commit_time(raw_time, summary):
            self.store.add_group({
                "label": summary,
                "reason": "测试连续提交",
                "operations": [{
                    "action": "update",
                    "target_table": "Timepoints",
                    "target_id": 10,
                    "after": {"time": raw_time},
                    "evidence": self.existing_evidence(),
                }],
            })
            return self.store.commit(summary)["commit"]["hash"]

        first_hash = commit_time("1005年", "第一次校正")
        second_hash = commit_time("1006年", "第二次校正")
        with self.assertRaises(REVISION.RevisionError) as middle_error:
            self.store.delete_commit(first_hash)
        self.assertEqual(middle_error.exception.code, "NOT_HEAD_COMMIT")

        self.store.add_group({
            "label": "未提交校正",
            "reason": "测试草稿保护",
            "operations": [{
                "action": "update",
                "target_table": "Timepoints",
                "target_id": 10,
                "after": {"time": "1007年"},
                "evidence": self.existing_evidence(),
            }],
        })
        with self.assertRaises(REVISION.RevisionError) as draft_error:
            self.store.delete_commit(second_hash)
        self.assertEqual(draft_error.exception.code, "DRAFT_NOT_EMPTY")

    def test_event_type_and_lifecycle_effect_sync_atomic_operations_and_validate(self):
        self.store.add_group({
            "reason": "明确区分事件语义与存废影响",
            "operations": [{
                "action": "update",
                "target_table": "Timepoints",
                "target_id": 11,
                "after": {"event_type": "establish", "lifecycle_effect": "activate"},
            }],
        })
        changed = next(
            r for r in self.store.preview()["patch"]["timepoints"]["upsert"] if r["id"] == 11
        )
        self.assertEqual(changed["event_type"], "establish")
        self.assertEqual(changed["change_type"], "设置")
        self.assertEqual(changed["lifecycle_effect"], "activate")

        self.store.discard()
        with self.assertRaises(REVISION.RevisionError) as error:
            self.store.add_group({
                "reason": "测试非法事件类型",
                "operations": [{
                    "action": "update",
                    "target_table": "Timepoints",
                    "target_id": 11,
                    "after": {"event_type": "unknown"},
                }],
            })
        self.assertEqual(error.exception.code, "DRAFT_VALIDATION_FAILED")

    def test_entity_delete_preview_draft_commit_and_full_restore(self):
        database, store = self.fresh_store([
            ("INSERT INTO EntityAliases(id,entity_id,alias,kind) VALUES (1,1,'甲省','简称')", ()),
            ("INSERT INTO Duties(id,canonical_name,category) VALUES (1,'掌甲事','综合政务')", ()),
            ("INSERT INTO DutyAssignments(id,event_id,duty_id,timepoint_id,entity_id,action) VALUES (1,1,1,10,1,'assign')", ()),
            ("INSERT INTO DataConflicts(id,entity_id,timepoint_id,conflict_type,summary) VALUES (1,1,10,'date_conflict','日期歧异')", ()),
            ("INSERT INTO Entities(id,title,type,canonical_entity_id) VALUES (4,'甲司别称实体','机构',1)", ()),
        ])
        original = self.snapshot_all_tables(database)
        baseline = store.state()["baseline"]
        before_state = store.state()

        impact = store.delete_entity_preview(1)
        self.assertEqual(impact["entity"]["quotation"], "甲司条原文")
        self.assertEqual(impact["counts"]["Entities"], 1)
        self.assertEqual(impact["counts"]["EntityAliases"], 1)
        self.assertEqual(impact["counts"]["Timepoints"], 2)
        self.assertEqual(impact["counts"]["NormalizedTimes"], 2)
        self.assertEqual(impact["counts"]["Relationships"], 2)
        self.assertEqual(impact["counts"]["DutyAssignments"], 1)
        self.assertEqual(impact["counts"]["DataConflicts"], 1)
        self.assertEqual(impact["counts"]["AtomicOperations"], 1)
        self.assertEqual(impact["counts"]["Citations"], 3)
        self.assertGreaterEqual(impact["updated_records"], 1)
        self.assertEqual(store.state(), before_state)
        self.assertEqual(self.snapshot_all_tables(database), original)

        store.add_group({
            "label": "删除误建机构",
            "reason": "原文为乐工分类",
            "operations": [{
                "action": "delete",
                "target_table": "Entities",
                "target_id": 1,
                "evidence": self.existing_evidence(1002),
            }],
        })
        preview = store.preview()
        self.assertTrue(preview["validation"]["valid"])
        self.assertEqual(preview["patch"]["entities"]["delete"], [1])
        self.assertEqual(self.snapshot_all_tables(database), original)

        with self.assertRaises(REVISION.RevisionError):
            store.delete_entity_preview(1)
        store.undo()
        self.assertEqual(store.delete_entity_preview(1)["counts"], impact["counts"])
        store.redo()
        store.commit("删除误建机构并保留证据")

        with closing(sqlite3.connect(database)) as connection, connection:
            self.assertEqual(
                connection.execute("SELECT id FROM Entities ORDER BY id").fetchall(),
                [(2,), (3,), (4,)],
            )
            self.assertEqual(
                connection.execute("SELECT canonical_entity_id FROM Entities WHERE id=4").fetchone()[0],
                4,
            )
            self.assertEqual(
                connection.execute("SELECT id FROM Timepoints ORDER BY id").fetchall(),
                [(20,), (30,)],
            )
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])
            self.assertEqual(connection.execute("PRAGMA integrity_check").fetchone(), ("ok",))

        store.restore(baseline)
        self.assertEqual(self.snapshot_all_tables(database), original)

    def test_new_points_and_relation_allow_optional_evidence_and_restore(self):
        cases = [
            None,
            [],
            [{"mode": "new", "citation": "", "quotation": "", "note": "仅备注"}],
            [{"mode": "new", "citation": "《测试志》"}],
            [{"mode": "new", "quotation": "乙司隶甲司"}],
        ]
        for evidence in cases:
            with self.subTest(evidence=evidence):
                database, store = self.fresh_store([])
                original = self.snapshot_all_tables(database)
                baseline = store.state()["baseline"]
                operations = [
                    {
                        "action": "insert",
                        "target_table": "Timepoints",
                        "target_id": f"tmp:{key}",
                        "after": {
                            "entity_id": entity,
                            "time": "1005年",
                            "event": "隶属记载",
                            "event_type": "record",
                            "lifecycle_effect": "preserve",
                        },
                    }
                    for key, entity in (("a", 1), ("b", 2))
                ]
                operations.append({
                    "action": "insert",
                    "target_table": "Relationships",
                    "target_id": "tmp:r",
                    "after": {
                        "subject_id": "tmp:a",
                        "object_id": "tmp:b",
                        "relation_type": "上下级机构",
                    },
                })
                payload = {"operations": operations}
                if evidence is not None:
                    payload["evidence"] = evidence
                store.add_group(payload)
                self.assertTrue(store.preview()["validation"]["valid"])
                self.assertEqual(self.snapshot_all_tables(database), original)
                store.commit("补录关系")
                expected = (
                    evidence[0]
                    if evidence and (evidence[0].get("citation") or evidence[0].get("quotation"))
                    else None
                )
                with closing(sqlite3.connect(database)) as connection, connection:
                    citations = connection.execute(
                        "SELECT citation, quotation FROM Citations WHERE id > 1002 ORDER BY id"
                    ).fetchall()
                    self.assertEqual(
                        citations,
                        [(expected.get("citation", ""), expected.get("quotation", ""))] * 3
                        if expected
                        else [],
                    )
                    self.assertEqual(
                        connection.execute("SELECT lifecycle_effect FROM Timepoints WHERE id > 30").fetchall(),
                        [("preserve",), ("preserve",)],
                    )
                    self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])
                store.restore(baseline)
                self.assertEqual(self.snapshot_all_tables(database), original)

    def test_fact_changes_accept_missing_or_partial_evidence(self):
        requests = [
            {"action": "update", "target_table": "Timepoints", "target_id": 10, "after": {"event": "校正"}},
            {"action": "delete", "target_table": "Entities", "target_id": 1},
        ]
        for request in requests:
            for evidence in (
                None,
                [],
                [{"mode": "new", "citation": "仅出处"}],
                [{"mode": "new", "quotation": "仅引文"}],
            ):
                with self.subTest(request=request, evidence=evidence):
                    self.store.add_group({"operations": [dict(request)], "evidence": evidence})
                    self.store.discard()
        with self.assertRaises(REVISION.RevisionError) as raised:
            self.store.add_group({
                "operations": [{
                    "action": "update",
                    "target_table": "Timepoints",
                    "target_id": 10,
                    "after": {"event": "校正"},
                    "evidence": [{"mode": "existing", "citation_id": 999}],
                }]
            })
        self.assertEqual(raised.exception.code, "EVIDENCE_NOT_FOUND")

    def test_draft_database_previews_draft_without_touching_entries(self):
        target = self.root / "draft.db"
        self.assertIsNone(self.store.draft_key())
        self.assertFalse(self.store.write_draft_database(target))
        self.store.add_group({
            "operations": [{
                "action": "update",
                "target_table": "Timepoints",
                "target_id": 10,
                "after": {"event": "草稿改动"},
            }]
        })
        key = self.store.draft_key()
        self.assertIsNotNone(key)
        self.assertTrue(self.store.write_draft_database(target))
        with closing(sqlite3.connect(target)) as connection, connection:
            self.assertEqual(
                connection.execute("SELECT summary FROM Timepoints WHERE id=10").fetchone()[0],
                "草稿改动",
            )
        with closing(sqlite3.connect(self.database)) as connection, connection:
            self.assertNotEqual(
                connection.execute("SELECT summary FROM Timepoints WHERE id=10").fetchone()[0],
                "草稿改动",
            )
        self.store.undo()
        self.assertIsNone(self.store.draft_key())

    def test_delete_timepoint_expands_v2_dependencies_and_restore_recreates_exact_state(self):
        original = self.snapshot_all_tables(self.database)
        baseline = self.store.state()["baseline"]
        self.store.add_group({
            "label": "删除误建时间点",
            "reason": "该事实不见于原文",
            "operations": [{
                "action": "delete",
                "target_table": "Timepoints",
                "target_id": 10,
                "evidence": self.existing_evidence(),
            }],
        })
        preview = self.store.preview()
        self.assertIn(10, preview["patch"]["timepoints"]["delete"])
        self.assertEqual(set(preview["patch"]["relationships"]["delete"]), {100, 101})
        self.assertIn(500, preview["patch"]["atomic_operations"]["delete"])
        self.store.commit("删除误建甲司时间点")
        with closing(sqlite3.connect(self.database)) as connection, connection:
            self.assertIsNone(connection.execute("SELECT id FROM Timepoints WHERE id=10").fetchone())
            self.assertIsNone(connection.execute("SELECT id FROM AtomicOperations WHERE id=500").fetchone())
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])

        restore_preview = self.store.restore_preview(baseline)
        self.assertGreater(restore_preview["operation_count"], 4)
        self.store.restore(baseline)
        self.assertEqual(self.snapshot_all_tables(self.database), original)
        self.assertEqual(self.store.list_commits()["commits"][0]["reverts_hash"], baseline)

    def test_relation_insert_validates_endpoints_and_supports_concurrent_office_to_institution(self):
        with self.assertRaisesRegex(REVISION.RevisionError, "类型不一致"):
            self.store.add_group({
                "reason": "测试非法演变关系",
                "operations": [{
                    "action": "insert",
                    "target_table": "Relationships",
                    "after": {"subject_id": 20, "object_id": 30, "relation_type": "前后演变"},
                }],
            })
        # 兼管允许 官职(30) -> 机构(20)，拒绝 机构(20) -> 官职(30)
        with self.assertRaisesRegex(REVISION.RevisionError, "兼管关系"):
            self.store.add_group({
                "reason": "兼管目标不能是官职",
                "operations": [{
                    "action": "insert",
                    "target_table": "Relationships",
                    "after": {"subject_id": 20, "object_id": 30, "relation_type": "兼管"},
                }],
            })
        self.store.add_group({
            "reason": "翰林学士兼管差遣院类：官职兼管机构",
            "operations": [{
                "action": "insert",
                "target_table": "Relationships",
                "after": {
                    "subject_id": 30,
                    "object_id": 20,
                    "relation_type": "兼管",
                    "change_type": "机构兼管",
                },
                "evidence": [{"mode": "new", "citation": "《测试志》卷三", "quotation": "以甲官兼管乙司"}],
            }],
        })
        preview = self.store.preview()
        self.assertTrue(preview["validation"]["valid"])
        rel_patch = preview["patch"]["relationships"]["upsert"][0]
        self.assertEqual(rel_patch["edge_action"], "attach")
        self.assertEqual(rel_patch["subtype_code"], 13)
        self.assertEqual(rel_patch["change_type"], "机构兼管")
        result = self.store.commit("补录官职兼管机构关系")
        rel_op = next(
            op
            for op in result["commit"]["operations"]
            if op["target_table"] == "Relationships" and not op["automatic"]
        )
        self.assertFalse(rel_op["target_id"].startswith("tmp:"))

    def test_evolution_relation_subtype_maps_to_v2_atomic_operations_and_validates(self):
        evidence = [{"mode": "new", "citation": "《测试志》卷三", "quotation": "甲司后并乙司"}]
        for after, message in (
            ({"subject_id": 11, "object_id": 20, "relation_subtype": "记载"}, "变化类型"),
            (
                {"subject_id": 11, "object_id": 20, "relation_type": "上下级机构", "relation_subtype": "演变·合并"},
                "只有前后演变",
            ),
        ):
            with self.assertRaisesRegex(REVISION.RevisionError, message):
                self.store.add_group({
                    "reason": "测试",
                    "operations": [{
                        "action": "insert",
                        "target_table": "Relationships",
                        "after": after,
                        "evidence": evidence,
                    }],
                })

        self.store.add_group({
            "reason": "补录合并演变",
            "operations": [{
                "action": "insert",
                "target_table": "Relationships",
                "after": {"subject_id": 11, "object_id": 20, "relation_subtype": "演变·合并"},
                "evidence": evidence,
            }],
        })
        preview = self.store.preview()
        inserted_preview = preview["patch"]["relationships"]["upsert"][0]
        self.assertEqual(inserted_preview["relation_subtype"], "演变·合并")
        self.assertEqual(inserted_preview["subtype_code"], 8)
        self.assertEqual(inserted_preview["change_type"], "合成新机构")

        result = self.store.commit("补建演变关系")
        rel_op = next(
            op
            for op in result["commit"]["operations"]
            if op["target_table"] == "Relationships" and not op["automatic"]
        )
        with closing(sqlite3.connect(self.database)) as connection:
            ao = connection.execute(
                "SELECT axis, op, edge_kind, subtype_code, subtype_label FROM AtomicOperations WHERE relation_id=?",
                (int(rel_op["target_id"]),),
            ).fetchone()
        self.assertEqual(ao, ("A", "Transform", "E_T", 8, "合成新机构"))

    def test_staff_relation_quota_and_role_parse_to_v2_columns_and_project_in_preview(self):
        database, store = self.fresh_store([
            (
                "INSERT INTO Relationships(id,subject_tp_id,object_tp_id,relation_type,edge_action,"
                "staff_role,quota_min,quota_max,quota_text,quota_scope) "
                "VALUES (102,10,30,'编制隶属','assign','属官',1,1,'一员','per_office')",
                (),
            ),
        ])
        store.add_group({
            "reason": "复核原文后校正员额区间与人员角色",
            "operations": [{
                "action": "update",
                "target_table": "Relationships",
                "target_id": 102,
                "after": {"staff_quota": "二至四人", "staff_type": "吏"},
                "evidence": [{
                    "mode": "new",
                    "citation": "《测试志》卷五",
                    "quotation": "甲官二至四人，属吏额",
                }],
            }],
        })
        preview = store.preview()
        self.assertTrue(preview["validation"]["valid"])
        changed = next(row for row in preview["patch"]["relationships"]["upsert"] if row["id"] == 102)
        self.assertEqual(changed["quota_min"], 2)
        self.assertEqual(changed["quota_max"], 4)
        self.assertEqual(changed["quota_text"], "二至四人")
        self.assertEqual(changed["staff_quota"], "二至四人")
        self.assertEqual(changed["staff_role"], "吏人")
        self.assertEqual(changed["staff_type"], "吏人")

        store.commit("校正甲官员额区间")
        with closing(sqlite3.connect(database)) as connection:
            row = connection.execute(
                "SELECT staff_role, quota_min, quota_max, quota_text, quota_scope FROM Relationships WHERE id=102"
            ).fetchone()
        self.assertEqual(row, ("吏人", 2, 4, "二至四人", "per_office"))

    def test_official_and_institution_entity_insert_set_canonical_id_and_strip_quotation(self):
        # 1. Insert official with legacy quotation on Entities (no separate evidence) + staffing relation
        self.store.add_group({
            "reason": "原文载甲司整体吏额，库中无对应官职",
            "operations": [
                {
                    "action": "insert",
                    "target_table": "Entities",
                    "target_id": "tmp:official",
                    "after": {"title": "甲司吏", "type": "官职", "quotation": "甲司吏额三十四人"},
                },
                {
                    "action": "insert",
                    "target_table": "Timepoints",
                    "target_id": "tmp:official-point",
                    "after": {
                        "entity_id": "tmp:official",
                        "time": "1004年",
                        "event": "裁定甲司吏额",
                        "event_type": "staffing_change",
                    },
                },
                {
                    "action": "insert",
                    "target_table": "Relationships",
                    "after": {
                        "subject_id": 11,
                        "object_id": "tmp:official-point",
                        "relation_type": "编制隶属",
                        "staff_quota": 34,
                        "staff_type": "吏",
                    },
                },
            ],
        })
        preview = self.store.preview()
        self.assertTrue(preview["validation"]["valid"])
        self.assertEqual([r["title"] for r in preview["patch"]["entities"]["upsert"]], ["甲司吏"])
        commit_hash = self.store.commit("补甲司吏额")["commit"]["hash"]

        with closing(sqlite3.connect(self.database)) as connection:
            ent_id, ent_type, canon_id = connection.execute(
                "SELECT id, type, canonical_entity_id FROM Entities WHERE title='甲司吏'"
            ).fetchone()
            self.assertEqual(ent_type, "官职")
            self.assertEqual(canon_id, ent_id)
            rel_row = connection.execute(
                """
                SELECT r.quota_min, r.quota_max, r.staff_role, t.entity_id
                FROM Relationships r JOIN Timepoints t ON t.id=r.object_tp_id
                WHERE r.subject_tp_id=11 AND r.relation_type='编制隶属'
                """
            ).fetchone()
            self.assertEqual(rel_row, (34, 34, "吏人", ent_id))
            cite = connection.execute(
                "SELECT quotation FROM Citations WHERE target_table='Entities' AND target_id=?",
                (ent_id,),
            ).fetchone()
            self.assertEqual(cite, ("甲司吏额三十四人",))
            # Verify temp ID inside AtomicOperations.source_ids_json & Events.participants_json resolved to integer ent_id
            ao_srcs = json.loads(
                connection.execute(
                    "SELECT source_ids_json FROM AtomicOperations ORDER BY id DESC LIMIT 1"
                ).fetchone()[0]
            )
            self.assertEqual(ao_srcs, [ent_id])
            ev_parts = json.loads(
                connection.execute(
                    "SELECT participants_json FROM Events ORDER BY id DESC LIMIT 1"
                ).fetchone()[0]
            )
            self.assertEqual(ev_parts[0]["entity_id"], ent_id)
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])

        # Also verify delete_commit cleanly reverses auto-created Events, AtomicOperations, Timepoints, Entities
        self.store.delete_commit(commit_hash)
        with closing(sqlite3.connect(self.database)) as connection:
            self.assertIsNone(
                connection.execute("SELECT 1 FROM Entities WHERE title='甲司吏'").fetchone()
            )
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_entity_insert_rejects_duplicates_and_extra_fields(self):
        for after, message in (
            ({"title": "丙统称", "type": "统称"}, "只能新增官职、机构"),
            ({"title": "甲司", "type": "机构"}, "已有同名机构"),
            ({"title": "甲官", "type": "官职"}, "已有同名官职"),
            ({"title": "丁官", "type": "官职", "id": 99}, "不可填写字段"),
            ({"title": " ", "type": "官职"}, "必须填写名称"),
        ):
            with self.assertRaisesRegex(REVISION.RevisionError, message):
                self.store.add_group({
                    "operations": [{
                        "action": "insert",
                        "target_table": "Entities",
                        "after": after,
                    }]
                })

    def test_timepoint_dual_input_normalization_and_undated_bce_fallback(self):
        # Use a bare normalizer returning unresolved so schema_v2.normalize_v2_time fallback is exercised
        bare_store = REVISION.RevisionStore(
            self.database,
            lambda _raw: {"time_type": "unresolved"},
            self.root / "bare_norm.revisions.db",
        )
        bare_store.add_group({
            "operations": [
                {
                    "action": "insert",
                    "target_table": "Timepoints",
                    "target_id": "tmp:undated",
                    "after": {
                        "entity_id": 1,
                        "time": "原文未载",
                        "event": "见存记载",
                        "attr_category": "内廷机构",
                        "prev_id": 10,
                        "succ_id": 11,
                    },
                },
                {
                    "action": "insert",
                    "target_table": "Timepoints",
                    "target_id": "tmp:bce",
                    "after": {
                        "entity_id": 3,
                        "time": "前221年",
                        "event": "秦置",
                        "attr_grade": "正三品",
                        "attr_officer_type": "寄禄官",
                    },
                },
            ],
        })
        preview = bare_store.preview()
        self.assertTrue(preview["validation"]["valid"])
        tp_by_id = {r["id"]: r for r in preview["patch"]["timepoints"]["upsert"]}
        self.assertEqual(tp_by_id["tmp:undated"]["time_type"], "undated")
        self.assertIsNone(tp_by_id["tmp:undated"]["year_start"])
        self.assertEqual(tp_by_id["tmp:undated"]["attr_category"], "内廷机构")
        self.assertEqual(tp_by_id["tmp:bce"]["time_type"], "pre_song")
        self.assertEqual(tp_by_id["tmp:bce"]["year_start"], -221)
        self.assertEqual(tp_by_id["tmp:bce"]["grade"], "正三品")
        self.assertEqual(tp_by_id["tmp:bce"]["office_role"], "寄禄官")

    def test_change_taxonomy_syncs_v2_atomic_operations_and_preserves_manual_update(self):
        database, store = self.fresh_store([
            (
                "INSERT INTO Relationships(id,subject_tp_id,object_tp_id,relation_type,edge_action) "
                "VALUES (102,10,20,'兼管','attest')",
                (),
            ),
        ])
        baseline = store.state()["baseline"]

        with self.assertRaisesRegex(REVISION.RevisionError, "无效的变化细类"):
            store.add_group({
                "operations": [{
                    "action": "update",
                    "target_table": "Timepoints",
                    "target_id": 11,
                    "after": {"change_type": "胡编细类"},
                }]
            })
        with self.assertRaisesRegex(REVISION.RevisionError, "核查状态"):
            store.add_group({
                "operations": [{
                    "action": "update",
                    "target_table": "Timepoints",
                    "target_id": 11,
                    "after": {"change_review_status": "随便"},
                }]
            })

        store.add_group({
            "reason": "拆正 T11 与 R100/R102 变化分类",
            "operations": [
                {
                    "action": "update",
                    "target_table": "Timepoints",
                    "target_id": 11,
                    "after": {"change_type": "划为下属、改为兼领、官职改称"},
                    "evidence": [{"mode": "new", "citation": "《志》", "quotation": "T11分类依据"}],
                },
                {
                    "action": "update",
                    "target_table": "Relationships",
                    "target_id": 100,
                    "after": {"change_type": "分出独立机构"},
                    "evidence": [{"mode": "new", "citation": "《志》", "quotation": "R100分出依据"}],
                },
                {
                    "action": "update",
                    "target_table": "Relationships",
                    "target_id": 102,
                    "after": {"change_type": "多头统属／兼管", "change_review_status": "已归类"},
                },
            ],
        })
        preview = store.preview()
        self.assertTrue(preview["validation"]["valid"])

        # R100 raw V2 columns didn't change, yet manual update record + projected patch + differences MUST exist
        r100_diff = next(
            d
            for d in preview["differences"]
            if d["target_table"] == "Relationships" and d["target_id"] == "100" and not d["automatic"]
        )
        self.assertEqual(r100_diff["before"]["change_type"], "机构改置")
        self.assertEqual(r100_diff["after"]["change_type"], "分出独立机构")

        tp_patch = next(r for r in preview["patch"]["timepoints"]["upsert"] if r["id"] == 11)
        self.assertEqual(tp_patch["change_type"], "划为下属、官职兼领与复专、官职改称")
        self.assertEqual(tp_patch["change_group"], "隶属变化、编制变化")
        self.assertEqual(tp_patch["change_review_status"], "已归类")
        self.assertEqual(tp_patch["event_type"], "rename")

        rel_patches = {row["id"]: row for row in preview["patch"]["relationships"]["upsert"]}
        self.assertEqual(rel_patches[100]["change_group"], "分拆")
        self.assertEqual(rel_patches[100]["change_type"], "分出独立机构")
        self.assertEqual(rel_patches[100]["subtype_code"], 4)
        self.assertEqual(rel_patches[100]["relation_subtype"], "演变·分拆")
        self.assertEqual(rel_patches[100]["change_review_status"], "已归类")
        self.assertEqual(rel_patches[102]["subtype_code"], 13)
        self.assertEqual(rel_patches[102]["edge_action"], "attach")
        self.assertEqual(rel_patches[102]["change_review_status"], "已归类")

        store.commit("修正变化细类")
        with closing(sqlite3.connect(database)) as connection:
            ao_100 = connection.execute(
                "SELECT axis, op, edge_kind, subtype_code, subtype_label, payload_json FROM AtomicOperations WHERE relation_id=100"
            ).fetchone()
            self.assertEqual(ao_100[:5], ("A", "Transform", "E_T", 4, "分出独立机构"))
            self.assertEqual(json.loads(ao_100[5])["review_status"], "已归类")
            # Evidence attached to R100 via manual update even though R100's own V2 columns didn't change
            self.assertEqual(
                connection.execute(
                    "SELECT COUNT(*) FROM Citations WHERE target_table='Relationships' AND target_id=100 AND quotation='R100分出依据'"
                ).fetchone()[0],
                1,
            )

        # 标为“非变化”删除对应 AtomicOperations，且可完整 restore 回基线
        store.add_group({
            "reason": "改标为非变化",
            "operations": [
                {"action": "update", "target_table": "Timepoints", "target_id": 11, "after": {"change_type": "非变化"}},
                {"action": "update", "target_table": "Relationships", "target_id": 100, "after": {"change_type": "非变化"}},
            ],
        })
        preview_nc = store.preview()
        self.assertEqual(
            next(r for r in preview_nc["patch"]["relationships"]["upsert"] if r["id"] == 100)["change_type"],
            "非变化",
        )
        store.commit("标记非变化")
        with closing(sqlite3.connect(database)) as connection:
            self.assertEqual(
                connection.execute("SELECT COUNT(*) FROM AtomicOperations WHERE relation_id=100").fetchone()[0],
                0,
            )
            self.assertEqual(
                connection.execute("SELECT COUNT(*) FROM AtomicOperations WHERE timepoint_id=11").fetchone()[0],
                0,
            )

        store.restore(baseline)
        with closing(sqlite3.connect(database)) as connection:
            self.assertEqual(
                connection.execute(
                    "SELECT subtype_code, subtype_label FROM AtomicOperations WHERE id=500"
                ).fetchone(),
                (3, "机构改置"),
            )

    def _make_zuozang_multi_edge_db(self) -> tuple[Path, REVISION.RevisionStore]:
        """构建真实左藏库多边共享算子拓扑：
        event_id=3246 同时包含：
          - Split AO 4701: [1860] -> [9912, 5171] (relation_id=8092, 覆盖 Rel 8091 与 Rel 8092)
          - Merge AO 4700: [5169, 5170] -> [9912] (relation_id=8090, 覆盖 Rel 8089 与 Rel 8090)
        """
        db = self.root / f"zuozang-{len(list(self.root.iterdir()))}.db"
        conn = sqlite3.connect(db)
        conn.executescript(SCHEMA_V2_SQL)
        conn.executemany(
            "INSERT INTO Entities(id,title,type,canonical_entity_id,inst_category) VALUES (?,?,?,?,?)",
            [
                (1860, "左藏库", "机构", 1860, "中央机构"),
                (9912, "左藏南库(北宋)", "机构", 9912, "中央机构"),
                (5171, "左藏北库", "机构", 5171, "中央机构"),
                (5169, "左藏生色匹帛库", "机构", 5169, "中央机构"),
                (5170, "左藏杂色匹帛库", "机构", 5170, "中央机构"),
            ],
        )
        conn.execute(
            "INSERT INTO Events(id,raw_time,summary,participants_json) VALUES (3246,'1020年','左藏诸库分合','[]')"
        )
        tps = [
            (26560, 1860, 3246, "1020年", "左藏库分南北库", "preserve"),
            (26557, 9912, 3246, "1020年", "置左藏南库", "activate"),
            (26561, 5171, 3246, "1020年", "置左藏北库", "activate"),
            (26558, 5169, 3246, "1020年", "生色库合入南库", "deactivate"),
            (26559, 5170, 3246, "1020年", "杂色库合入南库", "deactivate"),
        ]
        conn.executemany(
            "INSERT INTO Timepoints(id,entity_id,event_id,raw_time,summary,lifecycle_effect) VALUES (?,?,?,?,?,?)",
            tps,
        )
        for tp_id, *_ in tps:
            insert_normalized_time(conn, tp_id, "1020年")
        conn.executemany(
            "INSERT INTO Relationships(id,event_id,subject_tp_id,object_tp_id,relation_type,edge_action) VALUES (?,?,?,?,?,?)",
            [
                (8089, 3246, 26558, 26557, "前后演变", "evolve"),  # 5169 -> 9912
                (8090, 3246, 26559, 26557, "前后演变", "evolve"),  # 5170 -> 9912 (AO 4700.relation_id)
                (8091, 3246, 26560, 26557, "前后演变", "evolve"),  # 1860 -> 9912
                (8092, 3246, 26560, 26561, "前后演变", "evolve"),  # 1860 -> 5171 (AO 4701.relation_id)
            ],
        )
        conn.executemany(
            """
            INSERT INTO AtomicOperations(
                id,event_id,timepoint_id,relation_id,axis,op,edge_kind,
                subtype_code,subtype_label,source_ids_json,target_ids_json,payload_json
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            [
                (
                    4700,
                    3246,
                    26557,
                    8090,
                    "A",
                    "Transform",
                    "E_T",
                    8,
                    "合成新机构",
                    "[5169, 5170]",
                    "[9912]",
                    json.dumps(
                        {
                            "op": "Transform",
                            "domain": "entity",
                            "sources": ["左藏生色匹帛库", "左藏杂色匹帛库"],
                            "target": "左藏南库(北宋)",
                            "target_preexists": False,
                            "is_partial": False,
                            "axis": "A",
                            "edge_kind": "E_T",
                            "subtype_code": 8,
                            "subtype_label": "合成新机构",
                        },
                        ensure_ascii=False,
                    ),
                ),
                (
                    4701,
                    3246,
                    26560,
                    8092,
                    "A",
                    "Transform",
                    "E_T",
                    4,
                    "分出独立机构",
                    "[1860]",
                    "[9912, 5171]",
                    json.dumps(
                        {
                            "op": "Transform",
                            "domain": "entity",
                            "source": "左藏库",
                            "targets": ["左藏南库(北宋)", "左藏北库"],
                            "source_survives": True,
                            "axis": "A",
                            "edge_kind": "E_T",
                            "subtype_code": 4,
                            "subtype_label": "分出独立机构",
                        },
                        ensure_ascii=False,
                    ),
                ),
            ],
        )
        conn.commit()
        conn.close()
        return db, REVISION.RevisionStore(db, normalize_time)

    def test_multi_edge_atomic_op_split_on_1860_and_5169_5170_update_delete_commit_and_restore(self):
        # Case A: Edit Rel 8091 (1860->9912, sibling without relation_id) AND Rel 8090 (5170->9912, owner of AO 4700.relation_id)
        db, store = self._make_zuozang_multi_edge_db()
        original = self.snapshot_all_tables(db)
        baseline = store.state()["baseline"]

        store.add_group({
            "reason": "拆分共享多边算子：单改 1860->9912 为整体拆分为新机构，单改 5170->9912 为并入既有机构",
            "operations": [
                {
                    "action": "update",
                    "target_table": "Relationships",
                    "target_id": 8091,
                    "after": {"change_type": "整体拆分为新机构"},
                },
                {
                    "action": "update",
                    "target_table": "Relationships",
                    "target_id": 8090,
                    "after": {"change_type": "并入既有机构"},
                },
            ],
        })
        preview = store.preview()
        self.assertTrue(preview["validation"]["valid"])
        rel_upserts = {r["id"]: r for r in preview["patch"]["relationships"]["upsert"]}
        self.assertEqual(rel_upserts[8091]["subtype_code"], 5)
        self.assertEqual(rel_upserts[8091]["change_type"], "整体拆分为新机构")
        self.assertEqual(rel_upserts[8090]["subtype_code"], 7)
        self.assertEqual(rel_upserts[8090]["change_type"], "并入既有机构")
        # Untouched siblings (8092 and 8089) must NOT be polluted by the edited edges!
        self.assertNotIn(8092, rel_upserts)
        self.assertNotIn(8089, rel_upserts)

        commit_a = store.commit("单边拆分算子提交")["commit"]["hash"]
        with closing(sqlite3.connect(db)) as conn:
            # AO 4701 detached 9912, keeping [5171] and relation_id=8092
            ao_4701 = conn.execute(
                "SELECT relation_id, source_ids_json, target_ids_json, payload_json FROM AtomicOperations WHERE id=4701"
            ).fetchone()
            self.assertEqual(ao_4701[0], 8092)
            self.assertEqual(json.loads(ao_4701[1]), [1860])
            self.assertEqual(json.loads(ao_4701[2]), [5171])
            self.assertEqual(json.loads(ao_4701[3])["targets"], ["左藏北库"])

            # AO 4700 detached 5170, keeping [5169] and RE-POINTING relation_id from 8090 -> surviving sibling 8089!
            ao_4700 = conn.execute(
                "SELECT relation_id, source_ids_json, target_ids_json, payload_json FROM AtomicOperations WHERE id=4700"
            ).fetchone()
            self.assertEqual(ao_4700[0], 8089)
            self.assertEqual(json.loads(ao_4700[1]), [5169])
            self.assertEqual(json.loads(ao_4700[2]), [9912])
            self.assertEqual(json.loads(ao_4700[3])["sources"], ["左藏生色匹帛库"])

            # Dedicated new AOs exist for 8091 and 8090
            ao_8091 = conn.execute(
                "SELECT subtype_code, subtype_label, source_ids_json, target_ids_json FROM AtomicOperations WHERE relation_id=8091"
            ).fetchone()
            self.assertEqual(ao_8091, (5, "整体拆分为新机构", "[1860]", "[9912]"))
            ao_8090 = conn.execute(
                "SELECT subtype_code, subtype_label, source_ids_json, target_ids_json FROM AtomicOperations WHERE relation_id=8090"
            ).fetchone()
            self.assertEqual(ao_8090, (7, "并入既有机构", "[5170]", "[9912]"))
            self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])

        # delete_commit must invert all multi-edge splits cleanly back to original
        store.delete_commit(commit_a)
        self.assertEqual(self.snapshot_all_tables(db), original)

        # Case B: Delete Rel 8092 (owner of AO 4701.relation_id) -> AO 4701 re-points to 8091; commit + restore!
        store.add_group({
            "reason": "删除 1860->5171 演变边，保留兄弟边 1860->9912 的分拆算子",
            "operations": [{
                "action": "delete",
                "target_table": "Relationships",
                "target_id": 8092,
            }],
        })
        self.assertTrue(store.preview()["validation"]["valid"])
        store.commit("删除多边分拆中的单条边")
        with closing(sqlite3.connect(db)) as conn:
            self.assertIsNone(conn.execute("SELECT 1 FROM Relationships WHERE id=8092").fetchone())
            ao_4701 = conn.execute(
                "SELECT relation_id, target_ids_json FROM AtomicOperations WHERE id=4701"
            ).fetchone()
            self.assertEqual(ao_4701, (8091, "[9912]"))
            self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])

        store.restore(baseline)
        self.assertEqual(self.snapshot_all_tables(db), original)

    def test_external_change_and_rollback_on_injected_check_failure(self):
        self.store.add_group({
            "reason": "准备修改",
            "operations": [{
                "action": "update",
                "target_table": "Timepoints",
                "target_id": 10,
                "after": {"event": "改动"},
                "evidence": self.existing_evidence(),
            }],
        })
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("UPDATE Entities SET identity_note='外部脚本改动' WHERE id=1")
        with self.assertRaisesRegex(REVISION.RevisionError, "外部脚本"):
            self.store.commit("不应成功")

        # Fresh store: verify injected check failure rolls back both DB and sidecar
        db2, store2 = self.fresh_store([])
        head_before = store2.state()["head"]
        store2.add_group({
            "operations": [{
                "action": "update",
                "target_table": "Timepoints",
                "target_id": 10,
                "after": {"event": "不应落库"},
            }]
        })
        orig_check = store2._database_checks
        store2._database_checks = lambda *_, **_kwargs: (_ for _ in ()).throw(
            REVISION.RevisionError("注入提交失败", code="INJECTED_FAILURE")
        )
        try:
            with self.assertRaisesRegex(REVISION.RevisionError, "注入提交失败"):
                store2.commit("不应成功")
        finally:
            store2._database_checks = orig_check
        with closing(sqlite3.connect(db2)) as connection:
            self.assertEqual(
                connection.execute("SELECT summary FROM Timepoints WHERE id=10").fetchone()[0],
                "甲司初置",
            )
        self.assertEqual(store2.state()["head"], head_before)
        self.assertEqual(store2.state()["draft"]["group_count"], 1)


if __name__ == "__main__":
    unittest.main()
