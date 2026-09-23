"""Local per-record read markers; never writes the historical source databases."""

from __future__ import annotations

import hashlib
import re
import sqlite3
from contextlib import closing
from pathlib import Path

KEY_RE = re.compile(r"^[RTV][1-9]\d*$")
DEFAULT_STATE = Path(__file__).resolve().parent / ".local/reviewed.sqlite"


class ReviewStore:
    def __init__(self, source: Path, state_path: Path = DEFAULT_STATE):
        self.dataset = hashlib.sha256(str(source.resolve()).encode()).hexdigest()[:16]
        self.state_path = state_path

    def _connect(self):
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.state_path, timeout=10)
        connection.execute("""CREATE TABLE IF NOT EXISTS ReviewedRecords (
            dataset TEXT NOT NULL, record_key TEXT NOT NULL,
            checked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (dataset, record_key)
        )""")
        connection.commit()
        return connection

    def keys(self) -> list[str]:
        with closing(self._connect()) as connection:
            return [row[0] for row in connection.execute(
                "SELECT record_key FROM ReviewedRecords WHERE dataset=? ORDER BY record_key",
                (self.dataset,),
            )]

    def set_checked(self, key: str, checked: bool) -> None:
        if not isinstance(key, str) or not KEY_RE.fullmatch(key):
            raise ValueError("记录编号格式无效")
        if type(checked) is not bool:
            raise ValueError("勾选值必须是布尔值")
        with closing(self._connect()) as connection:
            with connection:
                if checked:
                    connection.execute("""INSERT INTO ReviewedRecords(dataset,record_key)
                        VALUES (?,?) ON CONFLICT(dataset,record_key) DO NOTHING""", (self.dataset, key))
                else:
                    connection.execute("DELETE FROM ReviewedRecords WHERE dataset=? AND record_key=?",
                                       (self.dataset, key))
