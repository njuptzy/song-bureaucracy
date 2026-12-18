#!/usr/bin/env python3
"""Unit tests for pure V3 decoupled schema, 25-subtype deterministic compiler, payload builder, and snapshot state machine."""

from __future__ import annotations

import json
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import unittest

import sys
REPO_ROOT = Path(__file__).resolve().parents[2]
for p in (REPO_ROOT, REPO_ROOT / "vis/backend"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from vis.backend.formal_model_api import entity_duty_flows_from_conn, resolve_data_conflicts_from_conn  # noqa: E402
from vis.backend.payload_builder import build_entity_details_from_dbs, build_payload_from_dbs, build_relation_details_from_dbs  # noqa: E402
from vis.backend.v3_schema import (  # noqa: E402
    compile_atomic_operations,
    detect_schema_version,
    ensure_time_expression,
    init_v3_db,
)


def _make_dict_db(path: Path) -> None:
    con = sqlite3.connect(str(path))
    con.execute("CREATE TABLE chapter1t12 (id INTEGER PRIMARY KEY, title TEXT, catalog TEXT, page TEXT, text TEXT, fields TEXT)")
    con.executemany(
        "INSERT INTO chapter1t12 VALUES (?, ?, ?, ?, ?, ?)",
        [
            (1, "甲司", "宋代官制辞典/第三编/三司门", "10", "甲司正文", "{}"),
            (2, "乙司", "宋代官制辞典/第四编/户部门", "20", "乙司正文", "{}"),
            (3, "子库", "宋代官制辞典/第五编/太府寺门", "30", "子库正文", "{}"),
            (4, "丙官", "宋代官制辞典/第三编/三司门", "40", "丙官正文", "{}"),
        ],
    )
    con.commit()
    con.close()


class V3DecoupledSchemaTests(unittest.TestCase):
    def test_v3_compiler_payload_formal_api_and_snapshot_detach_revoke(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            dict_db = root / "dict.db"
            _make_dict_db(dict_db)
            v3_db = root / "v3.db"
            con = init_v3_db(v3_db)
            self.assertEqual(detect_schema_version(con), 3)

            # Entities
            e_a = con.execute("INSERT INTO Entities(title, type, inst_category, source_entry_id) VALUES ('甲司', '机构', '中央机构', 1)").lastrowid
            e_b = con.execute("INSERT INTO Entities(title, type, inst_category, source_entry_id) VALUES ('乙司', '机构', '中央机构', 2)").lastrowid
            e_c = con.execute("INSERT INTO Entities(title, type, inst_category, source_entry_id) VALUES ('子库', '机构', '中央机构', 3)").lastrowid
            e_o = con.execute("INSERT INTO Entities(title, type, inst_category, source_entry_id) VALUES ('丙官', '官职', NULL, 4)").lastrowid

            t960, _ = ensure_time_expression(con, "建隆元年")
            t980, _ = ensure_time_expression(con, "太平兴国五年")
            t990, _ = ensure_time_expression(con, "淳化元年")

            # Foundings (only real EntityStates!)
            ev1 = con.execute("INSERT INTO Events(time_id, summary) VALUES (?, '初置')", (t960,)).lastrowid
            for eid in (e_a, e_b, e_c):
                con.execute("INSERT INTO EntityStates(entity_id, time_id, event_id, summary, lifecycle_effect) VALUES (?, ?, ?, '置', 'activate')", (eid, t960, ev1))
            con.execute("INSERT INTO Relations(event_id, time_id, subject_entity_id, object_entity_id, relation_type, edge_action, control_mode, summary) VALUES (?, ?, ?, ?, '上下级机构', 'attach', 'actual', '子库隶甲司')", (ev1, t960, e_a, e_c))

            # Assign office 丙官 to 甲司 at 960, then REVOKE at 980!
            ev_s1 = con.execute("INSERT INTO Events(time_id, summary) VALUES (?, '置丙官')", (t960,)).lastrowid
            con.execute("INSERT INTO EntityStates(entity_id, time_id, event_id, summary, lifecycle_effect) VALUES (?, ?, ?, '置丙官', 'activate')", (e_o, t960, ev_s1))
            con.execute("INSERT INTO Relations(event_id, time_id, subject_entity_id, object_entity_id, relation_type, edge_action, staff_role, quota_min, quota_max, quota_text, quota_scope) VALUES (?, ?, ?, ?, '编制隶属', 'assign', '长官', 1, 1, '一人', 'per_office')", (ev_s1, t960, e_a, e_o))

            ev_s2 = con.execute("INSERT INTO Events(time_id, summary) VALUES (?, '罢丙官')", (t980,)).lastrowid
            con.execute("INSERT INTO Relations(event_id, time_id, subject_entity_id, object_entity_id, relation_type, edge_action, summary) VALUES (?, ?, ?, ?, '编制隶属', 'revoke', '罢丙官')", (ev_s2, t980, e_a, e_o))

            # Reparent 子库 from STILL-SURVIVING 甲司 to 乙司 at 980, then make 子库 INDEPENDENT (#11 detach) at 990!
            ev_h1 = con.execute("INSERT INTO Events(time_id, summary) VALUES (?, '改隶乙司')", (t980,)).lastrowid
            r_det = con.execute("INSERT INTO Relations(event_id, time_id, subject_entity_id, object_entity_id, relation_type, edge_action, summary) VALUES (?, ?, ?, ?, '上下级机构', 'detach', '脱离甲司')", (ev_h1, t980, e_a, e_c)).lastrowid
            con.execute("INSERT INTO Relations(event_id, time_id, subject_entity_id, object_entity_id, relation_type, edge_action, control_mode, summary) VALUES (?, ?, ?, ?, '上下级机构', 'attach', 'actual', '改隶乙司')", (ev_h1, t980, e_b, e_c))

            ev_h2 = con.execute("INSERT INTO Events(time_id, summary) VALUES (?, '子库独立')", (t990,)).lastrowid
            con.execute("INSERT INTO Relations(event_id, time_id, subject_entity_id, object_entity_id, relation_type, edge_action, summary) VALUES (?, ?, ?, ?, '上下级机构', 'detach', '脱离乙司独立')", (ev_h2, t990, e_b, e_c))

            # Dynamic duty transfer #15a purely in DutyAssignments!
            d_id = con.execute("INSERT INTO Duties(canonical_name, category) VALUES ('掌茶税', '财赋')").lastrowid
            ev_d = con.execute("INSERT INTO Events(time_id, summary) VALUES (?, '移交茶税')", (t980,)).lastrowid
            con.execute("INSERT INTO DutyAssignments(event_id, time_id, entity_id, duty_id, action, is_shared) VALUES (?, ?, ?, ?, 'revoke', 0)", (ev_d, t980, e_a, d_id))
            con.execute("INSERT INTO DutyAssignments(event_id, time_id, entity_id, duty_id, action, is_shared) VALUES (?, ?, ?, ?, 'assign', 0)", (ev_d, t980, e_b, d_id))

            # Conflict & citation
            con.execute("INSERT INTO DataConflicts(entity_id, conflict_type, summary) VALUES (?, 'date_conflict', '纪年异说')", (e_a,))
            con.execute("INSERT INTO Citations(target_table, target_id, dict_entry_id, citation, quotation) VALUES ('Relations', ?, 3, '辞典#3', '子库正文')", (r_det,))

            compiled_n = compile_atomic_operations(con)
            con.commit()
            self.assertGreaterEqual(compiled_n, 10)
            codes = {int(r[0]) for r in con.execute("SELECT subtype_code FROM AtomicOperations").fetchall()}
            self.assertTrue({1, 10, 11, 12, 15, 18, 19}.issubset(codes), f"Compiled subtypes: {sorted(codes)}")

            # Formal model API works natively on V3
            flows = entity_duty_flows_from_conn(con, e_a)
            self.assertEqual(len(flows), 1)
            self.assertEqual(flows[0]["canonicalName"], "掌茶税")
            conflicts = resolve_data_conflicts_from_conn(con)
            self.assertEqual(len(conflicts), 1)
            con.close()

            # Payload builder & detail endpoints work natively on V3
            payload = build_payload_from_dbs(entries_db=v3_db, dict_db=dict_db)
            self.assertEqual(payload["schemaVersion"], 3)
            self.assertTrue(any(cr["relation_type"] == "职掌·移交" and cr["duty_name"] == "掌茶税" for cr in payload["changeRelations"]))
            ent_detail = build_entity_details_from_dbs(e_a, entries_db=v3_db, dict_db=dict_db)
            self.assertEqual(ent_detail["entityProfiles"][str(e_a)]["title"], "甲司")
            rel_detail = build_relation_details_from_dbs(r_det, entries_db=v3_db, dict_db=dict_db)
            self.assertEqual(rel_detail["relationId"], r_det)

            # Verify REAL frontend snapshot.js state machine on V3 payload across 970, 985, 995!
            pfile = root / "core.json"
            pfile.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            script = """
import fs from 'node:fs';
import { buildYearSnapshot } from './vis/frontend/src/domain/snapshot.js';
const data = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
const fmt = (y) => {
  const s = buildYearSnapshot(data, y);
  return {
    hier: s.hierarchyEdges.map(e => `${e.parent}->${e.child}`),
    staff: s.staffEdges.map(e => `${e.org}->${e.official}`),
  };
};
console.log(JSON.stringify({ y970: fmt(970), y985: fmt(985), y995: fmt(995) }));
"""
            proc = subprocess.run(
                ["node", "--input-type=module", "-e", script, str(pfile)],
                cwd=str(REPO_ROOT),
                capture_output=True,
                text=True,
                check=True,
            )
            snaps = json.loads(proc.stdout)
            # 970: 子库 under 甲司, 丙官 staffed at 甲司
            self.assertEqual(snaps["y970"]["hier"], [f"{e_a}->{e_c}"])
            self.assertEqual(snaps["y970"]["staff"], [f"{e_a}->{e_o}"])
            # 985: 甲司 STILL ALIVE, yet 子库 is ONLY under 乙司 (NO phantom 甲司->子库!), AND 丙官 is REVOKED!
            self.assertEqual(snaps["y985"]["hier"], [f"{e_b}->{e_c}"])
            self.assertEqual(snaps["y985"]["staff"], [])
            # 995: 子库 detached independently (#11) -> NO parent edge at all!
            self.assertEqual(snaps["y995"]["hier"], [])


if __name__ == "__main__":
    unittest.main()
