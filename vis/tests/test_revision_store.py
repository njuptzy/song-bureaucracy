import importlib.util
from contextlib import closing
import sqlite3
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
MODULE_PATH = ROOT / "vis/backend/revision_store.py"
SPEC = importlib.util.spec_from_file_location("revision_store", MODULE_PATH)
REVISION = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(REVISION)


def normalize_time(raw_time: str) -> dict:
    digits = "".join(character for character in raw_time if character.isdigit())
    year = int(digits[:4]) if len(digits) >= 4 else None
    return {
        "raw_time": raw_time,
        "year_start": year,
        "year_end": year,
        "month": None,
        "is_leap_month": 0,
        "day": None,
        "end_month": None,
        "end_is_leap_month": 0,
        "end_day": None,
        "month_text": "",
        "day_text": "",
        "end_month_text": "",
        "end_day_text": "",
        "sort_order": year * 10000 if year is not None else None,
        "time_type": "exact" if year is not None else "unresolved",
        "parse_note": "测试标准化",
    }


def make_database(path: Path) -> None:
    connection = sqlite3.connect(path)
    connection.execute("PRAGMA foreign_keys = ON")
    connection.executescript(
        """
        CREATE TABLE Entities (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            type TEXT,
            quotation TEXT
        );
        CREATE TABLE Timepoints (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entity_id INTEGER NOT NULL,
            time TEXT,
            event TEXT,
            event_type TEXT NOT NULL DEFAULT 'record',
            lifecycle_effect TEXT NOT NULL DEFAULT 'preserve',
            prev_id INTEGER,
            succ_id INTEGER,
            attr_category TEXT,
            attr_officer_type TEXT,
            attr_grade TEXT,
            quotation TEXT,
            FOREIGN KEY(entity_id) REFERENCES Entities(id),
            FOREIGN KEY(prev_id) REFERENCES Timepoints(id),
            FOREIGN KEY(succ_id) REFERENCES Timepoints(id)
        );
        CREATE TABLE Relationships (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            subject_id INTEGER NOT NULL,
            object_id INTEGER NOT NULL,
            relation_type TEXT,
            staff_quota INTEGER,
            staff_type TEXT,
            quotation TEXT,
            FOREIGN KEY(subject_id) REFERENCES Timepoints(id),
            FOREIGN KEY(object_id) REFERENCES Timepoints(id)
        );
        CREATE TABLE Citations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            target_table TEXT NOT NULL,
            target_id INTEGER NOT NULL,
            citation TEXT,
            quotation TEXT,
            note TEXT,
            conflict_flag INTEGER DEFAULT 0
        );
        CREATE TABLE NormalizedTimes (
            timepoint_id INTEGER PRIMARY KEY,
            raw_time TEXT NOT NULL,
            year_start INTEGER,
            year_end INTEGER,
            month INTEGER,
            is_leap_month INTEGER NOT NULL DEFAULT 0,
            day INTEGER,
            end_month INTEGER,
            end_is_leap_month INTEGER NOT NULL DEFAULT 0,
            end_day INTEGER,
            month_text TEXT,
            day_text TEXT,
            end_month_text TEXT,
            end_day_text TEXT,
            sort_order INTEGER,
            time_type TEXT NOT NULL,
            parse_note TEXT,
            FOREIGN KEY(timepoint_id) REFERENCES Timepoints(id)
        );
        CREATE TABLE BuildRecords (
            id INTEGER PRIMARY KEY,
            target_table TEXT NOT NULL,
            target_id INTEGER NOT NULL,
            source_entry TEXT NOT NULL,
            source_page TEXT,
            decision TEXT NOT NULL
        );
        """
    )
    connection.executemany(
        "INSERT INTO Entities(id,title,type,quotation) VALUES (?,?,?,?)",
        [(1, "甲司", "机构", "甲司"), (2, "乙司", "机构", "乙司"), (3, "甲官", "官职", "甲官")],
    )
    connection.executemany(
        """
        INSERT INTO Timepoints(
            id,entity_id,time,event,prev_id,succ_id,attr_category,
            attr_officer_type,attr_grade,quotation
        ) VALUES (?,?,?,?,?,?,?,?,?,?)
        """,
        [
            (10, 1, "1000年", "甲司初置", None, None, "机构", "", "", "甲司初置"),
            (11, 1, "1020年", "甲司后续", 10, None, "机构", "", "", "甲司后续"),
            (20, 2, "1010年", "乙司初置", None, None, "机构", "", "", "乙司初置"),
            (30, 3, "1010年", "甲官设置", None, None, "", "文官", "", "甲官设置"),
        ],
    )
    connection.execute("UPDATE Timepoints SET succ_id=11 WHERE id=10")
    connection.executemany(
        "INSERT INTO NormalizedTimes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        [tuple([row_id, *normalize_time(raw).values()]) for row_id, raw in [(10, "1000年"), (11, "1020年"), (20, "1010年"), (30, "1010年")]],
    )
    connection.executemany(
        "INSERT INTO Relationships VALUES (?,?,?,?,?,?,?)",
        [
            (100, 10, 20, "前后演变", None, None, "甲司改为乙司"),
            (101, 10, 30, "前后演变", None, None, "历史遗留的跨类型关系"),
        ],
    )
    connection.executemany(
        "INSERT INTO Citations VALUES (?,?,?,?,?,?,?)",
        [
            (1000, "Timepoints", 10, "《测试志》卷一", "甲司初置", "", 0),
            (1001, "Relationships", 100, "《测试志》卷一", "甲司改为乙司", "", 0),
        ],
    )
    connection.execute(
        "INSERT INTO BuildRecords VALUES (1,'Entities',1,'#1 甲司','1','测试构造')"
    )
    connection.commit()
    connection.close()


class RevisionStoreTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.database = self.root / "entries.db"
        make_database(self.database)
        self.store = REVISION.RevisionStore(self.database, normalize_time)

    def tearDown(self):
        self.temporary.cleanup()

    @staticmethod
    def existing_evidence(citation_id=1000):
        return [{"mode": "existing", "citation_id": citation_id}]

    def test_empty_preview_skips_full_database_materialization(self):
        with patch.object(self.store, "_materialize", side_effect=AssertionError("full read")):
            preview = self.store.preview()
        self.assertEqual(preview["state"], self.store.state())
        self.assertEqual(preview["differences"], [])
        self.assertEqual(preview["affected_entity_ids"], [])
        self.assertEqual(preview["affected_years"], [])
        self.assertEqual(preview["validation"], {"valid": True, "errors": []})
        self.assertEqual(set(preview["patch"]), {
            "entities", "timepoints", "relationships", "citations",
            "normalized_times", "timeline_events", "timepoint_facts",
        })
        self.assertTrue(all(value == {"upsert": [], "delete": []}
                            for value in preview["patch"].values()))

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
            self.assertEqual(connection.execute("SELECT time FROM Timepoints WHERE id=10").fetchone()[0], "1000年")

        preview = self.store.preview()
        self.assertTrue(preview["validation"]["valid"])
        changed = preview["patch"]["timepoints"]["upsert"]
        self.assertEqual(changed[0]["time"], "1005年")
        self.assertEqual(changed[0]["year_start"], 1005)
        self.assertLess(len(REVISION.canonical_json(preview)), 100_000)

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

    def _add_supplement_tables(self, fact_citation_target=1):
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.executescript(
                """
                CREATE TABLE EntityAliases (id INTEGER PRIMARY KEY, entity_id INTEGER NOT NULL,
                    alias TEXT NOT NULL, kind TEXT NOT NULL, quotation TEXT NOT NULL);
                CREATE TABLE TimepointFacts (id INTEGER PRIMARY KEY, timepoint_id INTEGER NOT NULL,
                    fact_type TEXT NOT NULL, content TEXT NOT NULL, quotation TEXT NOT NULL);
                INSERT INTO EntityAliases VALUES (1, 1, '甲省', '简称', '甲司亦称甲省');
                INSERT INTO TimepointFacts VALUES (1, 10, 'duty', '掌甲事', '甲司掌甲事');
                """
            )
            connection.executemany(
                "INSERT INTO Citations VALUES (?,?,?,?,?,?,?)",
                [
                    (1100, "EntityAliases", 1, "《测试志》卷一", "甲司亦称甲省", "", 0),
                    (1101, "TimepointFacts", fact_citation_target, "《测试志》卷一", "甲司掌甲事", "", 0),
                ],
            )
        # 与真实补抽迁移一致：外部加表后在无草稿时登记新基线。
        store = REVISION.RevisionStore(self.database, normalize_time)
        store.register_schema_baseline("测试：补抽别称与职掌任职表")
        return store

    def _timepoint_time_group(self):
        return {
            "label": "校正甲司纪年",
            "reason": "原时间录入错误",
            "operations": [{
                "action": "update",
                "target_table": "Timepoints",
                "target_id": 10,
                "after": {"time": "1005年"},
                "evidence": self.existing_evidence(),
            }],
        }

    def test_commit_accepts_valid_supplement_table_citations(self):
        store = self._add_supplement_tables()
        store.add_group(self._timepoint_time_group())
        store.commit("校正甲司纪年", origin="manual")
        with closing(sqlite3.connect(self.database)) as connection, connection:
            self.assertEqual(connection.execute("SELECT time FROM Timepoints WHERE id=10").fetchone()[0], "1005年")

    def test_commit_rejects_orphan_supplement_table_citation(self):
        store = self._add_supplement_tables(fact_citation_target=999)
        store.add_group(self._timepoint_time_group())
        with self.assertRaises(REVISION.RevisionError) as raised:
            store.commit("校正甲司纪年", origin="manual")
        self.assertEqual(raised.exception.code, "ORPHAN_CITATION_CHECK_FAILED")
        with closing(sqlite3.connect(self.database)) as connection, connection:
            self.assertEqual(connection.execute("SELECT time FROM Timepoints WHERE id=10").fetchone()[0], "1000年")

    def test_commit_updates_four_tables_and_sidecar_atomically(self):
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
        self.assertGreaterEqual(result["commit"]["operation_count"], 3)
        with closing(sqlite3.connect(self.database)) as connection, connection:
            self.assertEqual(connection.execute("SELECT time FROM Timepoints WHERE id=10").fetchone()[0], "1005年")
            self.assertEqual(connection.execute("SELECT year_start FROM NormalizedTimes WHERE timepoint_id=10").fetchone()[0], 1005)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM Citations WHERE target_table='Timepoints' AND target_id=10").fetchone()[0], 2)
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
            self.assertEqual(connection.execute("SELECT time FROM Timepoints WHERE id=10").fetchone()[0], "1000年")
            self.assertEqual(connection.execute("SELECT year_start FROM NormalizedTimes WHERE timepoint_id=10").fetchone()[0], 1000)
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])
            self.assertEqual(connection.execute("PRAGMA integrity_check").fetchone()[0], "ok")

    def fresh_store(self, setup_sql: list[tuple[str, tuple]]):
        """独立的测试库：先写入额外数据，再建校订存储，避免触发外部改动锁定。"""
        database = self.root / f"extra-{len(list(self.root.iterdir()))}.db"
        make_database(database)
        with closing(sqlite3.connect(database)) as connection, connection:
            for sql, params in setup_sql:
                connection.execute(sql, params)
        return database, REVISION.RevisionStore(database, normalize_time)

    def test_merge_entity_moves_timepoints_links_chain_and_retargets_references(self):
        database, store = self.fresh_store([
            ("INSERT INTO BuildRecords VALUES (2,'Entities',2,'#1 甲司','1','甲司条列乙司')", ()),
            ("INSERT INTO Citations VALUES (1002,'Entities',2,'《测试志》卷二','乙司','',0)", ()),
        ])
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
            self.assertEqual(connection.execute("SELECT entity_id,prev_id FROM Timepoints WHERE id=20").fetchone(), (1, 11))
            self.assertEqual(connection.execute("SELECT succ_id FROM Timepoints WHERE id=11").fetchone()[0], 20)
            self.assertEqual(connection.execute("SELECT target_id FROM BuildRecords WHERE id=2").fetchone()[0], 1)
            self.assertEqual(connection.execute("SELECT target_id FROM Citations WHERE id=1002").fetchone()[0], 1)
            self.assertEqual(connection.execute(
                "SELECT count(*) FROM Citations WHERE target_table='Entities' AND target_id=1 AND quotation='乙司即甲司'"
            ).fetchone()[0], 1)
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])
        # 撤回合并提交后恢复原状。
        store.delete_commit(commit_hash)
        with closing(sqlite3.connect(database)) as connection, connection:
            self.assertEqual(connection.execute("SELECT title FROM Entities WHERE id=2").fetchone()[0], "乙司")
            self.assertEqual(connection.execute("SELECT entity_id,prev_id FROM Timepoints WHERE id=20").fetchone(), (2, None))
            self.assertIsNone(connection.execute("SELECT succ_id FROM Timepoints WHERE id=11").fetchone()[0])
            self.assertEqual(connection.execute("SELECT target_id FROM BuildRecords WHERE id=2").fetchone()[0], 2)

    def test_merge_entity_rejects_self_and_cross_type(self):
        evidence = [{"mode": "new", "citation": "《测试志》", "quotation": "测试"}]
        # 合并到自身；机构并入官职。
        for source, into in ((1, 1), (2, 3)):
            with self.assertRaises(REVISION.RevisionError) as context:
                self.store.add_group({"operations": [{
                    "action": "merge", "target_table": "Entities", "target_id": source,
                    "after": {"into": into}, "evidence": evidence,
                }]})
            self.assertEqual(context.exception.code, "INVALID_MERGE")
        # 实体不支持直接改字段。
        with self.assertRaises(REVISION.RevisionError) as context:
            self.store.add_group({"operations": [{
                "action": "update", "target_table": "Entities", "target_id": 1,
                "after": {"title": "改名"}, "evidence": evidence,
            }]})
        self.assertEqual(context.exception.code, "INVALID_ACTION")

    def test_hierarchy_relation_can_be_deleted(self):
        database, store = self.fresh_store([
            ("INSERT INTO Relationships VALUES (102,20,11,'上下级机构',NULL,NULL,'乙司下辖甲司')", ()),
        ])
        store.add_group({"operations": [{
            "action": "delete", "target_table": "Relationships", "target_id": 102,
            "evidence": [{"mode": "new", "citation": "《测试志》卷四", "quotation": "甲司不隶乙司"}],
        }]})
        store.commit("删除误建的上下级关系")
        with closing(sqlite3.connect(database)) as connection, connection:
            self.assertIsNone(connection.execute("SELECT 1 FROM Relationships WHERE id=102").fetchone())

    def test_deleting_relation_deactivates_its_timeline_event(self):
        from vis.backend.timeline_contract import SCHEMA
        database = self.root / "events.db"
        make_database(database)
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.executescript(SCHEMA)
            for key, relation in (("R100", True), ("R999", False)):
                connection.execute(
                    "INSERT INTO TimelineEvents(source_key,entity_id,event_type,time_type,review_status,"
                    "source_record_ids,event_evidence_ids) VALUES (?,1,'observed','unknown','pending','[]','[]')",
                    (key,),
                )
        store = REVISION.RevisionStore(database, normalize_time)
        store.add_group({"operations": [{
            "action": "delete", "target_table": "Relationships", "target_id": 100,
            "evidence": [{"mode": "new", "citation": "《测试志》卷五", "quotation": "甲司未改为乙司"}],
        }]})
        store.commit("删除误建的演变关系")
        with closing(sqlite3.connect(database)) as connection, connection:
            # 本次删除的 R100 与此前遗留的悬空 R999 都失效。
            self.assertEqual(
                connection.execute("SELECT source_key, active FROM TimelineEvents ORDER BY source_key").fetchall(),
                [("R100", 0), ("R999", 0)],
            )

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

    def test_event_type_and_lifecycle_effect_are_editable_and_validated(self):
        self.store.add_group({
            "reason": "明确区分事件语义与存废影响",
            "operations": [{
                "action": "update",
                "target_table": "Timepoints",
                "target_id": 10,
                "after": {"event_type": "establish", "lifecycle_effect": "activate"},
                "evidence": self.existing_evidence(),
            }],
        })
        changed = self.store.preview()["patch"]["timepoints"]["upsert"][0]
        self.assertEqual(changed["event_type"], "establish")
        self.assertEqual(changed["lifecycle_effect"], "activate")

        self.store.discard()
        with self.assertRaises(REVISION.RevisionError) as error:
            self.store.add_group({
                "reason": "测试非法事件类型",
                "operations": [{
                    "action": "update",
                    "target_table": "Timepoints",
                    "target_id": 10,
                    "after": {"event_type": "unknown"},
                    "evidence": self.existing_evidence(),
                }],
            })
        self.assertEqual(error.exception.code, "DRAFT_VALIDATION_FAILED")

    def test_entity_delete_preview_draft_commit_and_full_restore(self):
        from vis.backend.timeline_contract import SCHEMA
        database = self.root / "delete-entity.db"
        make_database(database)
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.executescript(SCHEMA)
            connection.execute("CREATE TABLE MergeSources (target_table TEXT, source_group TEXT, source_id INTEGER, merged_id INTEGER, action TEXT, PRIMARY KEY(target_table,source_group,source_id))")
            connection.executemany("INSERT INTO MergeSources VALUES (?,?,?,?,?)", [
                ("Entities", "test", 1, 1, "insert"),
                ("Timepoints", "test", 10, 10, "insert"),
                ("Entities", "test", 2, 2, "insert"),
            ])
            connection.execute("INSERT INTO Citations VALUES (1002,'Entities',1,'原文','甲司','',0)")
            connection.execute("INSERT INTO BuildRecords VALUES (2,'Timepoints',10,'#1','1','测试')")
            connection.execute("INSERT INTO BuildRecords VALUES (3,'Entities',2,'#2','2','保留')")
            for key, entity, records, evidence in [
                ("T10", 1, '[]', '[1000]'),
                ("R100", 2, '[]', '[1001]'),
                ("custom", 2, '[{"table":"Timepoints","id":11}]', '[]'),
                ("T20", 2, '[]', '[1000]'),
            ]:
                connection.execute("INSERT INTO TimelineEvents(source_key,entity_id,event_type,time_type,review_status,source_record_ids,event_evidence_ids) VALUES (?,?,'observed','unknown','pending',?,?)", (key,entity,records,evidence))
        store = REVISION.RevisionStore(database, normalize_time)
        def rows():
            with closing(sqlite3.connect(database)) as connection, connection:
                existing = {r[0] for r in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                return {
                    table: connection.execute(f'SELECT rowid,* FROM "{table}" ORDER BY rowid').fetchall()
                    for table in REVISION.SUPPORTED_TABLES if table in existing
                }
        original = rows()
        baseline = store.state()["baseline"]
        before_state = store.state()
        impact = store.delete_entity_preview(1)
        self.assertEqual(impact["counts"], {"Entities": 1, "Timepoints": 2, "Relationships": 2, "Citations": 3, "NormalizedTimes": 2, "TimelineEvents": 3, "TimepointFacts": 0, "BuildRecords": 2, "MergeSources": 2})
        self.assertEqual(store.state(), before_state)
        self.assertEqual(rows(), original)
        store.add_group({"label": "删除误建机构", "reason": "原文为乐工分类", "operations": [{"action": "delete", "target_table": "Entities", "target_id": 1, "evidence": self.existing_evidence(1002)}]})
        preview = store.preview()
        self.assertTrue(preview["validation"]["valid"])
        self.assertEqual(preview["patch"]["entities"]["delete"], [1])
        self.assertEqual(rows(), original)
        with self.assertRaises(REVISION.RevisionError):
            store.delete_entity_preview(1)
        store.undo()
        self.assertEqual(store.delete_entity_preview(1)["counts"], impact["counts"])
        store.redo()
        store.commit("删除误建机构并保留证据")
        with closing(sqlite3.connect(database)) as connection, connection:
            self.assertEqual(connection.execute("SELECT id FROM Entities ORDER BY id").fetchall(), [(2,), (3,)])
            self.assertEqual(connection.execute("SELECT id FROM Timepoints ORDER BY id").fetchall(), [(20,), (30,)])
            self.assertEqual(connection.execute("SELECT source_key,event_evidence_ids FROM TimelineEvents").fetchall(), [("T20", "[]")])
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])
            self.assertEqual(connection.execute("PRAGMA integrity_check").fetchone(), ("ok",))
        store.restore(baseline)
        self.assertEqual(rows(), original)

    def test_entity_delete_new_evidence_and_delete_commit_restore(self):
        payload = {"reason": "这是分类而非机构", "operations": [{
            "action": "delete", "target_table": "Entities", "target_id": 1,
            "evidence": [{"mode": "new", "citation": "原书", "quotation": "甲司", "note": "误建实体"}],
        }]}
        group = self.store.add_group(payload)
        self.store.remove_group(group["group_id"])
        self.assertEqual(self.store.preview()["patch"]["entities"]["delete"], [])
        self.store.add_group(payload)
        commit = self.store.commit("删除误建实体")["commit"]["hash"]
        self.store.delete_commit(commit)
        with closing(sqlite3.connect(self.database)) as connection, connection:
            self.assertEqual(connection.execute("SELECT count(*) FROM Entities").fetchone()[0], 3)
            self.assertEqual(connection.execute("SELECT succ_id FROM Timepoints WHERE id=10").fetchone()[0], 11)
            self.assertEqual(connection.execute("SELECT count(*) FROM Citations").fetchone()[0], 2)
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_new_points_and_relation_allow_optional_evidence_and_restore(self):
        cases = [None, [], [{"mode": "new", "citation": "", "quotation": "", "note": "仅备注"}],
                 [{"mode": "new", "citation": "《测试志》"}],
                 [{"mode": "new", "quotation": "乙司隶甲司"}]]
        for evidence in cases:
            with self.subTest(evidence=evidence):
                database, store = self.fresh_store([])
                def rows():
                    with closing(sqlite3.connect(database)) as connection, connection:
                        return {table: connection.execute(f'SELECT * FROM "{table}" ORDER BY 1').fetchall()
                                for table in ("Entities", "Timepoints", "Relationships", "Citations", "NormalizedTimes", "BuildRecords")}
                original = rows()
                baseline = store.state()["baseline"]
                operations = [{"action": "insert", "target_table": "Timepoints", "target_id": f"tmp:{key}",
                               "after": {"entity_id": entity, "time": "1005年", "event": "隶属记载",
                                         "event_type": "record", "lifecycle_effect": "preserve"}}
                              for key, entity in (("a", 1), ("b", 2))]
                operations.append({"action": "insert", "target_table": "Relationships", "target_id": "tmp:r",
                                   "after": {"subject_id": "tmp:a", "object_id": "tmp:b", "relation_type": "上下级机构"}})
                payload = {"operations": operations}
                if evidence is not None:
                    payload["evidence"] = evidence
                store.add_group(payload)
                self.assertTrue(store.preview()["validation"]["valid"])
                self.assertEqual(rows(), original)
                store.commit("补录关系")
                expected = evidence[0] if evidence and (evidence[0].get("citation") or evidence[0].get("quotation")) else None
                with closing(sqlite3.connect(database)) as connection, connection:
                    citations = connection.execute("SELECT citation,quotation FROM Citations WHERE id>1001").fetchall()
                    self.assertEqual(citations, [(expected.get("citation", ""), expected.get("quotation", ""))] * 3 if expected else [])
                    self.assertEqual(connection.execute("SELECT event_type,lifecycle_effect FROM Timepoints WHERE id>30").fetchall(), [("record", "preserve")] * 2)
                    self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])
                store.restore(baseline)
                self.assertEqual(rows(), original)

    def test_fact_changes_accept_missing_or_partial_evidence(self):
        # 修改、删除都不强制补证据；只填出处或只填引文也照收
        requests = [
            {"action": "update", "target_table": "Timepoints", "target_id": 10, "after": {"event": "校正"}},
            {"action": "delete", "target_table": "Entities", "target_id": 1},
        ]
        for request in requests:
            for evidence in (None, [], [{"mode": "new", "citation": "仅出处"}], [{"mode": "new", "quotation": "仅引文"}]):
                with self.subTest(request=request, evidence=evidence):
                    self.store.add_group({"operations": [dict(request)], "evidence": evidence})
                    self.store.discard()
        # 附了已有证据的，仍须是这条事实自己的证据
        with self.assertRaises(REVISION.RevisionError) as raised:
            self.store.add_group({"operations": [{"action": "update", "target_table": "Timepoints", "target_id": 10,
                                                  "after": {"event": "校正"}, "evidence": [{"mode": "existing", "citation_id": 999}]}]})
        self.assertEqual(raised.exception.code, "EVIDENCE_NOT_FOUND")

    def test_draft_database_previews_draft_without_touching_entries(self):
        # 沿革图预览：草稿套在正式库副本上，正式库不变；没有草稿时不生成
        target = self.root / "draft.db"
        self.assertIsNone(self.store.draft_key())
        self.assertFalse(self.store.write_draft_database(target))
        self.store.add_group({"operations": [
            {"action": "update", "target_table": "Timepoints", "target_id": 10, "after": {"event": "草稿改动"}}]})
        key = self.store.draft_key()
        self.assertIsNotNone(key)
        self.assertTrue(self.store.write_draft_database(target))
        with closing(sqlite3.connect(target)) as connection, connection:
            self.assertEqual(connection.execute("SELECT event FROM Timepoints WHERE id=10").fetchone()[0], "草稿改动")
        with closing(sqlite3.connect(self.database)) as connection, connection:
            self.assertNotEqual(connection.execute("SELECT event FROM Timepoints WHERE id=10").fetchone()[0], "草稿改动")
        self.store.undo()
        self.assertIsNone(self.store.draft_key())

    def test_relationship_changes_do_not_require_evidence(self):
        # 关系的修改与删除不强制补出处、引文
        self.store.add_group({"operations": [
            {"action": "update", "target_table": "Relationships", "target_id": 100, "after": {"subject_id": 10, "object_id": 20}}]})
        self.store.add_group({"operations": [
            {"action": "delete", "target_table": "Relationships", "target_id": 100}]})
        self.assertEqual(self.store.state()["draft"]["group_count"], 2)

    def test_entity_delete_unknown_entity_rejected(self):
        with self.assertRaises(REVISION.RevisionError) as raised:
            self.store.delete_entity_preview(999)
        self.assertEqual(raised.exception.code, "ROW_NOT_FOUND")

    def test_delete_timepoint_expands_dependencies_and_restore_recreates_exact_state(self):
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
        self.store.commit("删除误建甲司时间点")
        with closing(sqlite3.connect(self.database)) as connection, connection:
            self.assertIsNone(connection.execute("SELECT id FROM Timepoints WHERE id=10").fetchone())
            self.assertIsNone(connection.execute("SELECT prev_id FROM Timepoints WHERE id=11").fetchone()[0])
        restore_preview = self.store.restore_preview(baseline)
        self.assertGreater(restore_preview["operation_count"], 4)
        self.store.restore(baseline)
        with closing(sqlite3.connect(self.database)) as connection, connection:
            self.assertEqual(connection.execute("SELECT succ_id FROM Timepoints WHERE id=10").fetchone()[0], 11)
            self.assertEqual(connection.execute("SELECT prev_id FROM Timepoints WHERE id=11").fetchone()[0], 10)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM Relationships WHERE id IN (100,101)").fetchone()[0], 2)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM Citations WHERE id IN (1000,1001)").fetchone()[0], 2)
        self.assertEqual(self.store.list_commits()["commits"][0]["reverts_hash"], baseline)

    def test_relation_insert_requires_same_entity_type_and_can_commit(self):
        with self.assertRaisesRegex(REVISION.RevisionError, "类型不一致"):
            self.store.add_group({
                "reason": "测试非法关系",
                "operations": [{
                    "action": "insert",
                    "target_table": "Relationships",
                    "after": {"subject_id": 20, "object_id": 30},
                    "evidence": [{"mode": "new", "citation": "测试", "quotation": "测试引文"}],
                }],
            })
        self.store.add_group({
            "reason": "补录甲司与乙司的另一条演变证据",
            "operations": [{
                "action": "insert",
                "target_table": "Relationships",
                "after": {"subject_id": 11, "object_id": 20},
                "evidence": [{"mode": "new", "citation": "《测试志》卷三", "quotation": "甲司后改乙司"}],
            }],
        })
        result = self.store.commit("补建演变关系")
        relation_operation = next(
            operation for operation in result["commit"]["operations"]
            if operation["target_table"] == "Relationships" and not operation["automatic"]
        )
        self.assertFalse(relation_operation["target_id"].startswith("tmp:"))

    def test_evolution_relation_subtype_is_optional_but_validated(self):
        # 与 vis/backend/migrate_relation_subtype.py 相同：加列后登记字段基线
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("ALTER TABLE Relationships ADD COLUMN relation_subtype TEXT")
        self.store.register_schema_baseline("Relationships 新增 relation_subtype")
        evidence = [{"mode": "new", "citation": "《测试志》卷三", "quotation": "甲司后改乙司"}]
        for after, message in (
            ({"subject_id": 11, "object_id": 20, "relation_subtype": "记载"}, "变化类型"),
            ({"subject_id": 11, "object_id": 20, "relation_type": "上下级机构", "relation_subtype": "演变·合并"}, "只有前后演变"),
        ):
            with self.assertRaisesRegex(REVISION.RevisionError, message):
                self.store.add_group({"reason": "测试", "operations": [{
                    "action": "insert", "target_table": "Relationships", "after": after, "evidence": evidence}]})
        self.store.add_group({"reason": "补录", "operations": [{
            "action": "insert", "target_table": "Relationships",
            "after": {"subject_id": 11, "object_id": 20, "relation_subtype": "演变·合并"}, "evidence": evidence}]})
        # 不填类型、不附证据也能添加
        self.store.add_group({"reason": "", "operations": [{
            "action": "insert", "target_table": "Relationships",
            "after": {"subject_id": 10, "object_id": 20}, "evidence": []}]})
        result = self.store.commit("补建演变关系")
        relation = next(op for op in result["commit"]["operations"]
                        if op["target_table"] == "Relationships" and not op["automatic"])
        with closing(sqlite3.connect(self.database)) as connection, connection:
            stored = connection.execute("SELECT relation_subtype FROM Relationships WHERE id=?",
                                        (relation["target_id"],)).fetchone()[0]
        self.assertEqual(stored, "演变·合并")

    def test_insert_adjacent_timepoint_rewires_chain_and_creates_evidence(self):
        self.store.add_group({
            "reason": "在两条既有记载之间补录明确时间点",
            "operations": [{
                "action": "insert",
                "target_table": "Timepoints",
                "after": {
                    "entity_id": 1, "time": "1010年", "event": "甲司中间状态",
                    "prev_id": 10, "succ_id": 11, "attr_category": "机构",
                },
                "evidence": [{
                    "mode": "new", "citation": "《测试志》卷四", "quotation": "大中祥符三年甲司仍置",
                }],
            }],
        })
        result = self.store.commit("补录甲司中间时间点")
        operation = next(
            item for item in result["commit"]["operations"]
            if item["target_table"] == "Timepoints" and not item["automatic"]
        )
        inserted_id = int(operation["target_id"])
        with closing(sqlite3.connect(self.database)) as connection, connection:
            self.assertEqual(connection.execute("SELECT succ_id FROM Timepoints WHERE id=10").fetchone()[0], inserted_id)
            self.assertEqual(connection.execute("SELECT prev_id FROM Timepoints WHERE id=11").fetchone()[0], inserted_id)
            self.assertEqual(connection.execute("SELECT prev_id,succ_id FROM Timepoints WHERE id=?", (inserted_id,)).fetchone(), (10, 11))
            self.assertEqual(connection.execute("SELECT year_start FROM NormalizedTimes WHERE timepoint_id=?", (inserted_id,)).fetchone()[0], 1010)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM Citations WHERE target_table='Timepoints' AND target_id=?", (inserted_id,)).fetchone()[0], 1)

    def test_relation_endpoint_update_and_direct_delete(self):
        self.store.add_group({
            "reason": "原文方向与录入方向相反",
            "operations": [{
                "action": "update", "target_table": "Relationships", "target_id": 100,
                "after": {"subject_id": 20, "object_id": 10},
                "evidence": [{"mode": "existing", "citation_id": 1001}],
            }],
        })
        updated = self.store.commit("调整甲乙演变方向")["commit"]
        with closing(sqlite3.connect(self.database)) as connection, connection:
            self.assertEqual(connection.execute("SELECT subject_id,object_id FROM Relationships WHERE id=100").fetchone(), (20, 10))
        self.store.add_group({
            "reason": "复核后确认该演变关系不成立",
            "operations": [{
                "action": "delete", "target_table": "Relationships", "target_id": 100,
                "evidence": [{"mode": "existing", "citation_id": 1001}],
            }],
        })
        self.store.commit("删除错误的甲乙演变关系")
        with closing(sqlite3.connect(self.database)) as connection, connection:
            self.assertIsNone(connection.execute("SELECT id FROM Relationships WHERE id=100").fetchone())
            self.assertIsNone(connection.execute("SELECT id FROM Citations WHERE id=1001").fetchone())
        self.store.restore(updated["hash"], "恢复关系删除前版本")
        with closing(sqlite3.connect(self.database)) as connection, connection:
            self.assertEqual(connection.execute("SELECT subject_id,object_id FROM Relationships WHERE id=100").fetchone(), (20, 10))

    def test_staff_relation_quota_type_and_endpoints_are_editable(self):
        database = self.root / "staff.db"
        make_database(database)
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute(
                "INSERT INTO Relationships VALUES (102,10,30,'编制隶属',1,'官','甲官一员')"
            )
            connection.commit()
        store = REVISION.RevisionStore(database, normalize_time)
        store.add_group({
            "reason": "复核原文后校正员额与人员类型",
            "operations": [{
                "action": "update",
                "target_table": "Relationships",
                "target_id": 102,
                "after": {"staff_quota": 2, "staff_type": "吏"},
                "evidence": [{
                    "mode": "new",
                    "citation": "《测试志》卷五",
                    "quotation": "甲官二员，属吏额",
                }],
            }],
        })
        preview = store.preview()
        self.assertTrue(preview["validation"]["valid"])
        changed = next(row for row in preview["patch"]["relationships"]["upsert"] if row["id"] == 102)
        self.assertEqual(changed["staff_quota"], 2)
        self.assertEqual(changed["staff_type"], "吏")

    def _staff_evidence(self):
        return [{"mode": "new", "citation": "《测试志》卷五", "quotation": "甲司置甲官一员"}]

    def test_staff_relation_can_be_inserted_and_committed(self):
        self.store.add_group({
            "reason": "原文载甲司置甲官一员，补编制隶属",
            "operations": [{
                "action": "insert",
                "target_table": "Relationships",
                "after": {"subject_id": 10, "object_id": 30, "relation_type": "编制隶属",
                          "staff_quota": 1, "staff_type": "官"},
                "evidence": self._staff_evidence(),
            }],
        })
        self.store.commit("补甲司甲官编制")
        with closing(sqlite3.connect(self.database)) as connection, connection:
            row = connection.execute(
                "SELECT id,relation_type,staff_quota,staff_type FROM Relationships "
                "WHERE subject_id=10 AND object_id=30 AND relation_type='编制隶属'"
            ).fetchone()
            citation = connection.execute(
                "SELECT citation,quotation FROM Citations WHERE target_table='Relationships' AND target_id=?",
                (row[0],),
            ).fetchone()
        self.assertEqual(row[1:], ("编制隶属", 1, "官"))
        self.assertEqual(citation, ("《测试志》卷五", "甲司置甲官一员"))

    def _new_official_group(self, title="甲司吏", quota=34):
        evidence = [{"mode": "new", "citation": "《测试志》卷二",
                     "quotation": f"甲司吏额{quota}人"}]
        return {
            "reason": "原文载甲司整体吏额，库中无对应官职",
            "operations": [
                {"action": "insert", "target_table": "Entities", "target_id": "tmp:official",
                 "after": {"title": title, "type": "官职"}, "evidence": evidence},
                {"action": "insert", "target_table": "Timepoints", "target_id": "tmp:official-point",
                 "after": {"entity_id": "tmp:official", "time": "1004年", "event": "裁定甲司吏额",
                           "event_type": "staffing_change"}, "evidence": evidence},
                {"action": "insert", "target_table": "Relationships",
                 "after": {"subject_id": 11, "object_id": "tmp:official-point",
                           "relation_type": "编制隶属", "staff_quota": quota, "staff_type": "吏"},
                 "evidence": evidence},
            ],
        }

    def test_official_entity_can_be_inserted_with_staff_relation_and_committed(self):
        result = self.store.add_group(self._new_official_group())
        patch = result["preview"]["patch"]
        self.assertEqual([row["title"] for row in patch["entities"]["upsert"]], ["甲司吏"])
        self.assertTrue(result["preview"]["validation"]["valid"])
        self.store.commit("补甲司吏额")
        with closing(sqlite3.connect(self.database)) as connection, connection:
            entity_id, entity_type, entity_quotation = connection.execute(
                "SELECT id,type,quotation FROM Entities WHERE title='甲司吏'"
            ).fetchone()
            row = connection.execute(
                "SELECT r.staff_quota,r.staff_type,t.entity_id FROM Relationships r "
                "JOIN Timepoints t ON t.id=r.object_id WHERE r.subject_id=11 AND r.relation_type='编制隶属'"
            ).fetchone()
            citation = connection.execute(
                "SELECT citation,quotation FROM Citations WHERE target_table='Entities' AND target_id=?",
                (entity_id,),
            ).fetchone()
        self.assertEqual((entity_type, entity_quotation), ("官职", "甲司吏额34人"))
        self.assertEqual(row, (34, "吏", entity_id))
        self.assertEqual(citation, ("《测试志》卷二", "甲司吏额34人"))

    def test_preview_rows_of_rewired_neighbors_keep_normalized_time(self):
        preview = self.store.add_group({
            "reason": "在甲司两个时间点之间补记一条",
            "operations": [{
                "action": "insert", "target_table": "Timepoints",
                "after": {"entity_id": 1, "time": "1010年", "event": "甲司补记", "prev_id": 10, "succ_id": 11},
                "evidence": [{"mode": "new", "citation": "《测试志》卷二", "quotation": "甲司补记"}],
            }],
        })["preview"]
        rows = {row["id"]: row for row in preview["patch"]["timepoints"]["upsert"]}
        self.assertEqual(rows[10]["year_start"], 1000)
        self.assertEqual(rows[11]["year_start"], 1020)

    def test_institution_entity_can_be_inserted_with_hierarchy_and_committed(self):
        evidence = [{"mode": "new", "citation": "《测试志》卷三", "quotation": "甲司分左、右曹"}]
        result = self.store.add_group({
            "reason": "原文载甲司分左曹，库中无该机构",
            "operations": [
                {"action": "insert", "target_table": "Entities", "target_id": "tmp:cao",
                 "after": {"title": "甲司左曹", "type": "机构"}, "evidence": evidence},
                {"action": "insert", "target_table": "Timepoints", "target_id": "tmp:cao-point",
                 "after": {"entity_id": "tmp:cao", "time": "1020年", "event": "甲司分置左曹",
                           "event_type": "establish", "lifecycle_effect": "activate"}, "evidence": evidence},
                {"action": "insert", "target_table": "Relationships",
                 "after": {"subject_id": 11, "object_id": "tmp:cao-point", "relation_type": "上下级机构"},
                 "evidence": evidence},
            ],
        })
        self.assertTrue(result["preview"]["validation"]["valid"])
        self.store.commit("补甲司左曹")
        with closing(sqlite3.connect(self.database)) as connection, connection:
            entity_id, entity_type = connection.execute(
                "SELECT id,type FROM Entities WHERE title='甲司左曹'").fetchone()
            row = connection.execute(
                "SELECT t.entity_id FROM Relationships r JOIN Timepoints t ON t.id=r.object_id "
                "WHERE r.subject_id=11 AND r.relation_type='上下级机构'").fetchone()
        self.assertEqual(entity_type, "机构")
        self.assertEqual(row, (entity_id,))

    def test_entity_insert_rejects_institution_duplicates_and_extra_fields(self):
        base = self._new_official_group()
        for after, message in (
            ({"title": "丙统称", "type": "统称"}, "只能新增官职、机构"),
            ({"title": "甲司", "type": "机构"}, "已有同名机构"),
            ({"title": "甲官", "type": "官职"}, "已有同名官职"),
            ({"title": "丁官", "type": "官职", "id": 99}, "不可填写字段"),
            ({"title": " ", "type": "官职"}, "必须填写名称"),
        ):
            request = {**base, "operations": [{**base["operations"][0], "after": after}]}
            with self.assertRaisesRegex(REVISION.RevisionError, message):
                self.store.add_group(request)

    def test_staff_relation_insert_requires_institution_to_official(self):
        with self.assertRaisesRegex(REVISION.RevisionError, "编制关系.*来源必须是机构"):
            self.store.add_group({
                "reason": "方向写反",
                "operations": [{
                    "action": "insert",
                    "target_table": "Relationships",
                    "after": {"subject_id": 30, "object_id": 10, "relation_type": "编制隶属"},
                    "evidence": self._staff_evidence(),
                }],
            })

    def test_unsupported_relation_type_cannot_be_inserted(self):
        with self.assertRaisesRegex(REVISION.RevisionError, "关系类型"):
            self.store.add_group({
                "reason": "暂不支持的类型",
                "operations": [{
                    "action": "insert",
                    "target_table": "Relationships",
                    "after": {"subject_id": 10, "object_id": 20, "relation_type": "统称与实例"},
                    "evidence": self._staff_evidence(),
                }],
            })

    def test_existing_staff_relation_update_can_be_committed(self):
        database = self.root / "staff-commit.db"
        make_database(database)
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute("INSERT INTO Relationships VALUES (102,10,30,'编制隶属',1,'官','甲官一员')")
            connection.commit()
        store = REVISION.RevisionStore(database, normalize_time)
        store.add_group({
            "reason": "复核员额",
            "operations": [{
                "action": "update", "target_table": "Relationships", "target_id": 102,
                "after": {"staff_quota": 2},
                "evidence": self._staff_evidence(),
            }],
        })
        store.commit("校正甲官员额")
        with closing(sqlite3.connect(database)) as connection, connection:
            self.assertEqual(connection.execute("SELECT staff_quota FROM Relationships WHERE id=102").fetchone(), (2,))

    def test_external_change_is_hard_validation_boundary(self):
        # 修改理由与证据都已选填（见 test_fact_changes_accept_missing_or_partial_evidence）；外部改动仍是硬边界。
        self.store.add_group({
            "reason": "准备修改",
            "operations": [{
                "action": "update", "target_table": "Timepoints",
                "target_id": 10, "after": {"event": "改动"},
                "evidence": self.existing_evidence(),
            }],
        })
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("UPDATE Entities SET quotation='外部脚本改动' WHERE id=1")
            connection.commit()
        with self.assertRaisesRegex(REVISION.RevisionError, "外部脚本"):
            self.store.commit("不应成功")
        self.assertEqual(self.store.state()["draft"]["group_count"], 1)

    def test_database_without_normalized_times_keeps_time_normalization_derived_only(self):
        other_database = self.root / "entries-without-normalized.db"
        make_database(other_database)
        with closing(sqlite3.connect(other_database)) as connection, connection:
            connection.execute("DROP TABLE NormalizedTimes")
        store = REVISION.RevisionStore(other_database, normalize_time)
        store.add_group({
            "reason": "兼容无派生表的结果库",
            "operations": [{
                "action": "update", "target_table": "Timepoints", "target_id": 10,
                "after": {"time": "1006年"},
                "evidence": [{"mode": "existing", "citation_id": 1000}],
            }],
        })
        preview = store.preview()
        self.assertEqual(preview["patch"]["normalized_times"]["upsert"], [])
        store.commit("校正无派生表结果库的纪年")
        with closing(sqlite3.connect(other_database)) as connection, connection:
            self.assertEqual(connection.execute("SELECT time FROM Timepoints WHERE id=10").fetchone()[0], "1006年")

    def test_failure_after_business_writes_rolls_back_database_and_head_together(self):
        baseline = self.store.state()["head"]
        with closing(sqlite3.connect(self.database)) as connection, connection:
            old_event = connection.execute("SELECT event FROM Timepoints WHERE id=10").fetchone()[0]
        self.store.add_group({
            "reason": "验证事务回滚",
            "operations": [{
                "action": "update", "target_table": "Timepoints", "target_id": 10,
                "after": {"event": "不应落库"},
                "evidence": self.existing_evidence(),
            }],
        })
        original_check = self.store._database_checks
        self.store._database_checks = lambda *_: (_ for _ in ()).throw(
            REVISION.RevisionError("注入提交失败", code="INJECTED_FAILURE")
        )
        try:
            with self.assertRaisesRegex(REVISION.RevisionError, "注入提交失败"):
                self.store.commit("不应成功")
        finally:
            self.store._database_checks = original_check
        with closing(sqlite3.connect(self.database)) as connection, connection:
            self.assertEqual(connection.execute("SELECT event FROM Timepoints WHERE id=10").fetchone()[0], old_event)
        self.assertEqual(self.store.state()["head"], baseline)
        self.assertEqual(self.store.state()["draft"]["group_count"], 1)

    def test_duty_state_and_timepoint_facts_draft_commit_and_restore(self):
        db = self.root / "duty_entries.db"
        make_database(db)
        with closing(sqlite3.connect(db)) as connection, connection:
            connection.execute(
                "ALTER TABLE Timepoints ADD COLUMN duty_state TEXT "
                "CHECK(duty_state IS NULL OR duty_state IN ('none','full','residual','added'))"
            )
            connection.execute(
                """
                CREATE TABLE TimepointFacts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    timepoint_id INTEGER NOT NULL REFERENCES Timepoints(id),
                    fact_type TEXT NOT NULL CHECK(fact_type IN ('duty','appointment','duty_holder')),
                    content TEXT NOT NULL,
                    holder TEXT,
                    held_office TEXT,
                    ref_entity_id INTEGER REFERENCES Entities(id),
                    raw_time TEXT,
                    quotation TEXT NOT NULL
                )
                """
            )
        store = REVISION.RevisionStore(db, normalize_time, self.root / "duty_entries.revisions.db")
        baseline = store.state()["baseline"]
        store.add_group({
            "reason": "标定名存实废及承担方",
            "operations": [
                {"action": "update", "target_table": "Timepoints", "target_id": 10, "after": {"duty_state": "none"}},
                {"action": "insert", "target_table": "TimepointFacts", "target_id": "tmp:holder",
                 "after": {"timepoint_id": 10, "fact_type": "duty_holder", "content": "甲司职事",
                           "ref_entity_id": 2, "quotation": "宋前期无职事，事归乙司"}},
            ],
        })
        preview = store.preview()
        self.assertTrue(preview["validation"]["valid"])
        self.assertEqual(len(preview["patch"]["timepoint_facts"]["upsert"]), 1)
        store.commit("补录职事状态与承担方")
        with closing(sqlite3.connect(db)) as connection:
            self.assertEqual(connection.execute("SELECT duty_state FROM Timepoints WHERE id=10").fetchone()[0], "none")
            fact_id, ftype, ref_id = connection.execute(
                "SELECT id, fact_type, ref_entity_id FROM TimepointFacts WHERE timepoint_id=10"
            ).fetchone()
            self.assertEqual((ftype, ref_id), ("duty_holder", 2))
        # 支持删除 TimepointFacts 并清空 duty_state
        store.add_group({
            "reason": "清理承担方并恢复空值",
            "operations": [
                {"action": "delete", "target_table": "TimepointFacts", "target_id": fact_id},
                {"action": "update", "target_table": "Timepoints", "target_id": 10, "after": {"duty_state": ""}},
            ],
        })
        store.commit("清空职事状态")
        with closing(sqlite3.connect(db)) as connection:
            self.assertIsNone(connection.execute("SELECT duty_state FROM Timepoints WHERE id=10").fetchone()[0])
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM TimepointFacts").fetchone()[0], 0)
        store.restore(baseline)
        with closing(sqlite3.connect(db)) as connection:
            self.assertIsNone(connection.execute("SELECT duty_state FROM Timepoints WHERE id=10").fetchone()[0])


if __name__ == "__main__":
    unittest.main()
