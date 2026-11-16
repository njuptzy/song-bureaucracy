import sys
from pathlib import Path as _Path

_BACKEND_DIR = _Path(__file__).resolve().parents[1] / "backend"
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))
import sqlite3
import tempfile
import unittest
from pathlib import Path

from cbdb_offices import CbdbOffices


def build_fixture(path: Path):
    db = sqlite3.connect(path)
    db.executescript("""
        CREATE TABLE OFFICE_CODES(c_office_id INTEGER, c_dy INTEGER, c_office_chn TEXT, c_office_chn_alt TEXT);
        CREATE TABLE POSTED_TO_OFFICE_DATA(c_personid INTEGER, c_office_id INTEGER, c_posting_id INTEGER, c_firstyear INTEGER, c_lastyear INTEGER, c_source INTEGER, c_pages TEXT, c_notes TEXT);
        CREATE TABLE POSTED_TO_ADDR_DATA(c_posting_id INTEGER, c_office_id INTEGER, c_addr_id INTEGER);
        CREATE TABLE ADDR_CODES(c_addr_id INTEGER, c_name_chn TEXT);
        CREATE TABLE BIOG_MAIN(c_personid INTEGER, c_name_chn TEXT);
        CREATE TABLE TEXT_CODES(c_textid INTEGER, c_title_chn TEXT);
        INSERT INTO OFFICE_CODES VALUES (1, 15, '三司都磨勘司', '三司磨勘司;磨勘'), (2, 15, '主簿', ''), (3, 15, '縣主簿', '主簿;主簿官'), (4, 6, '三司使', '');
        INSERT INTO BIOG_MAIN VALUES (10, '桑埙'), (11, '张三');
        INSERT INTO TEXT_CODES VALUES (7, '宋史'), (8, '未詳');
        INSERT INTO POSTED_TO_OFFICE_DATA VALUES (11, 1, 501, 1001, 1003, 7, '卷1', '注文'), (10, 1, 502, 974, 974, 8, '', NULL), (11, 1, 503, 0, 0, 7, '', NULL);
        INSERT INTO POSTED_TO_ADDR_DATA VALUES (501, 1, 9);
        INSERT INTO ADDR_CODES VALUES (9, '宋朝');
    """)
    db.commit()
    db.close()


class CbdbOfficesTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.path = Path(self.folder.name) / "cbdb_20261017.sqlite3"
        build_fixture(self.path)
        self.cbdb = CbdbOffices(self.path, convert=lambda text: text or "")

    def tearDown(self):
        self.folder.cleanup()

    def test_exact_and_unique_alias(self):
        self.assertEqual(self.cbdb.match("三司都磨勘司")["kind"], "exact")
        self.assertEqual(self.cbdb.match("三司磨勘司")["names"], ["三司都磨勘司"])
        # 两字别名、与正名重名的别名、非宋代官名都不对接
        self.assertIsNone(self.cbdb.match("磨勘"))
        self.assertEqual(self.cbdb.match("主簿")["names"], ["主簿"])
        self.assertIsNone(self.cbdb.match("三司使"))

    def test_payload_sorts_dated_postings_and_hides_unknown_source(self):
        payload = self.cbdb.entity_payload(5, "三司都磨勘司")
        self.assertEqual((payload["total"], payload["dated"], payload["people"]), (3, 2, 2))
        self.assertEqual([item["person"] for item in payload["postings"]], ["桑埙", "张三"])
        self.assertEqual(payload["postings"][0]["source"], "")
        self.assertEqual((payload["firstYear"], payload["lastYear"]), (974, 1003))

    def test_posting_record_lists_raw_fields_with_code_names(self):
        self.assertEqual(self.cbdb.entity_payload(5, "三司都磨勘司")["postings"][1]["postingId"], 501)
        record = self.cbdb.posting_record(501, 1)
        fields = {item["column"]: item for item in record["fields"]}
        self.assertEqual(fields["c_personid"]["meaning"], "张三")
        self.assertEqual(fields["c_source"]["meaning"], "宋史")
        self.assertEqual(fields["c_notes"]["value"], "注文")
        self.assertEqual(record["places"], [{"value": 9, "meaning": "宋朝"}])
        with self.assertRaises(ValueError):
            self.cbdb.posting_record(999, 1)

    def test_titled_office_postings_join_institution(self):
        db = sqlite3.connect(self.path)
        db.executescript("""
            INSERT INTO OFFICE_CODES VALUES (5, 15, '判三司都磨勘司公事', ''), (6, 15, '提舉三司都磨勘司', '');
            INSERT INTO POSTED_TO_OFFICE_DATA VALUES (10, 5, 504, 1010, 1011, 7, '', NULL), (10, 6, 505, 1020, 1020, 7, '', NULL);
        """)
        db.commit()
        db.close()
        payload = CbdbOffices(self.path, convert=lambda text: text or "").entity_payload(5, "三司都磨勘司")
        self.assertEqual(payload["match"]["titled"], ["判三司都磨勘司公事"])
        self.assertEqual([item["office"] for item in payload["postings"]], ["三司都磨勘司", "三司都磨勘司", "判三司都磨勘司公事"])

    def test_hartwell_note_marks_institution_as_office(self):
        db = sqlite3.connect(self.path)
        db.execute("UPDATE POSTED_TO_OFFICE_DATA SET c_notes = 'Hartwell defined the office as X' WHERE c_posting_id = 502")
        db.commit()
        db.close()
        self.assertIn("Hartwell", self.cbdb.posting_record(502, 1)["remark"])
        self.assertIsNone(self.cbdb.posting_record(501, 1)["remark"])
        labels = {item["column"]: item["label"] for item in self.cbdb.posting_record(501, 1)["fields"]}
        self.assertEqual(labels["c_office_id"], "任职处（官名代码）")

    def test_disabled_without_database(self):
        self.assertFalse(CbdbOffices(None).entity_payload(1, "三司使")["enabled"])


if __name__ == "__main__":
    unittest.main()
