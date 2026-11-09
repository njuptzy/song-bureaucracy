"""Optional read-query indexes; --apply always creates an online SQLite backup first."""
import argparse
from datetime import datetime
from pathlib import Path
import sqlite3

INDEXES = (
    ('idx_song_timepoints_entity', 'Timepoints', ('entity_id',)),
    ('idx_song_relationships_subject', 'Relationships', ('subject_id',)),
    ('idx_song_relationships_object', 'Relationships', ('object_id',)),
    ('idx_song_citations_target', 'Citations', ('target_table', 'target_id')),
    ('idx_song_build_records_target', 'BuildRecords', ('target_table', 'target_id')),
    ('idx_song_events_entity', 'TimelineEvents', ('entity_id',)),
    ('idx_song_events_source', 'TimelineEvents', ('source_entity_id',)),
    ('idx_song_events_target', 'TimelineEvents', ('target_entity_id',)),
)


def missing_indexes(connection):
    missing = []
    for name, table, columns in INDEXES:
        available = {row[1] for row in connection.execute(f'PRAGMA table_info("{table}")')}
        if not set(columns) <= available:
            continue
        covered = False
        for row in connection.execute(f'PRAGMA index_list("{table}")'):
            existing = tuple(item[2] for item in connection.execute(f'PRAGMA index_info("{row[1]}")'))
            if row[1] == name and existing != columns:
                raise ValueError(f'同名索引定义不一致：{name}')
            if not row[4] and existing[:len(columns)] == columns:
                covered = True
        if not covered:
            missing.append((name, table, columns))
    return missing


def ensure_indexes(path, *, apply=False, backup=None):
    path = Path(path).resolve(strict=True)
    with sqlite3.connect(path.as_uri() + '?mode=ro', uri=True) as source:
        missing = missing_indexes(source)
        if not apply or not missing:
            return {'indexes': [item[0] for item in missing], 'applied': False, 'backup': None}
        backup = Path(backup) if backup else path.with_name(
            path.stem + '.before-query-indexes-' + datetime.now().strftime('%Y%m%d-%H%M%S-%f') + '.db')
        # Never overwrite a recovery point or the live database.
        with backup.open('xb'):
            pass
        with sqlite3.connect(backup) as target:
            source.backup(target)
    with sqlite3.connect(path, timeout=30) as connection:
        connection.execute('BEGIN IMMEDIATE')
        for name, table, columns in missing_indexes(connection):
            names = ','.join('"' + col + '"' for col in columns)
            connection.execute(f'CREATE INDEX "{name}" ON "{table}" ({names})')
        connection.commit()
    return {'indexes': [item[0] for item in missing], 'applied': True, 'backup': str(backup)}


if __name__ == '__main__':
    import json
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('database')
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--backup')
    args = parser.parse_args()
    print(json.dumps(ensure_indexes(args.database, apply=args.apply, backup=args.backup), ensure_ascii=False))
