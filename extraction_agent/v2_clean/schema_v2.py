"""V2 建库入口：版本标识独立，表定义与字段解释共用。"""
import sqlite3
from pathlib import Path

from extraction_agent.graph.schema import (
    schema_sql, init_db, normalize_time as normalize_v2_time,
    populate_normalized_times, parse_quota, UNDATED_RAW_TIMES,
    BCE_YEAR_RE, BARE_AD_YEAR_RE, BOOK_STRIP_RE, LEAD_PAREN_ERA_RE,
    BOUND_AFTER_DATE, BOUND_BEFORE_DATE, CN_DIGIT, CN_UNIT, QUOTA_NUMBER,
    QUOTA_COUNTER, QUOTA_RANGE, QUOTA_SINGLE, QUOTA_BARE_RANGE, QUOTA_BARE_SINGLE,
    INDEFINITE_QUOTA, UNRECORDED_QUOTA, CLASSICAL_NUM_CONNECTOR_RE,
)

SCHEMA_VERSION = "v2.4-25ops"
SCHEMA_V2_SQL = schema_sql(local_identity=False)


def init_v2_db(db_path: Path, *, pipeline_version: str = "songkg-v2.0") -> sqlite3.Connection:
    return init_db(db_path, sql=SCHEMA_V2_SQL, schema_version=SCHEMA_VERSION, pipeline_version=pipeline_version)
