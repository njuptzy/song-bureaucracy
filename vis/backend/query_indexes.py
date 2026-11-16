"""Optional read-query indexes; --apply always creates an online SQLite backup first."""
import argparse
from contextlib import closing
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
    """检查结果库中尚未被现有非部分索引前缀覆盖的读查询加速索引列表（发现同名但列定义冲突时抛错）。

    Args:
        connection: SQLite 数据库连接。

    Returns:
        缺失索引的 `(index_name, table_name, columns)` 三元组列表。
    """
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
    """检查或在实际补建前先通过 SQLite 在线备份创建独占恢复点，再在事务内补齐结果库缺失的查询索引。

    Args:
        path: 目标 SQLite 数据库路径。
        apply: 为 True 时实际写入缺失索引，为 False 时仅只读检查（默认 False）。
        backup: 可选显式指定的备份文件输出路径。

    Returns:
        含缺失或新建索引名称列表、`applied` 布尔标记及备份路径的报告字典。
    """
    path = Path(path).resolve(strict=True)
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)) as source:
        missing = missing_indexes(source)
        if not apply or not missing:
            return {'indexes': [item[0] for item in missing], 'applied': False, 'backup': None}
        backup = Path(backup) if backup else path.with_name(
            path.stem + '.before-query-indexes-' + datetime.now().strftime('%Y%m%d-%H%M%S-%f') + '.db')
        # Never overwrite a recovery point or the live database.
        with backup.open('xb'):
            pass
        with closing(sqlite3.connect(backup)) as target:
            source.backup(target)
    with closing(sqlite3.connect(path, timeout=30)) as connection:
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
