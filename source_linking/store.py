"""Local sidecar storage. Never opens the production dictionary for writing."""
from contextlib import closing
import hashlib
import json
import sqlite3
from pathlib import Path

APPLICATION_ID = 1397509707
SCHEMA = '''
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE documents(id TEXT PRIMARY KEY, book TEXT NOT NULL, chapter INTEGER NOT NULL,
 title TEXT NOT NULL, source TEXT NOT NULL, source_revision TEXT, edition TEXT NOT NULL,
 raw TEXT NOT NULL, sha256 TEXT NOT NULL, UNIQUE(book,chapter));
CREATE TABLE passages(id INTEGER PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id),
 start INTEGER NOT NULL, end INTEGER NOT NULL, raw TEXT NOT NULL, normalized TEXT NOT NULL);
CREATE VIRTUAL TABLE passage_fts USING fts5(grams, tokenize='unicode61');
CREATE TABLE citations(id TEXT PRIMARY KEY, entry_id INTEGER NOT NULL, entry_title TEXT NOT NULL,
 field TEXT NOT NULL, field_text TEXT NOT NULL, payload TEXT NOT NULL);
CREATE TABLE runs(id INTEGER PRIMARY KEY, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 config TEXT NOT NULL, summary TEXT);
CREATE TABLE results(run_id INTEGER NOT NULL REFERENCES runs(id), citation_id TEXT NOT NULL REFERENCES citations(id),
 status TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(run_id,citation_id));
CREATE TABLE decisions(id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL, citation_id TEXT NOT NULL,
 candidate_id TEXT, action TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(run_id,citation_id) REFERENCES results(run_id,citation_id));
CREATE TABLE embeddings(passage_id INTEGER PRIMARY KEY REFERENCES passages(id), vector TEXT NOT NULL);
'''


def digest(text):
    """计算 UTF-8 字符串的 SHA-256 十六进制摘要。

    Args:
        text: 输入文本字符串。

    Returns:
        64 位十六进制哈希字符串。
    """
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def create(path):
    """以独占方式新建原文关联旁路 SQLite 数据库，写入专用 `application_id` 与完整表结构（绝不覆盖已有文件）。

    Args:
        path: 待新建的旁路数据库路径。

    Returns:
        已初始化表结构的 `sqlite3.Connection` 连接。
    """
    path = Path(path).resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    # Reserve atomically: no overwrite or mutation of an existing database.
    with path.open('xb'):
        pass
    conn = sqlite3.connect(path)
    conn.execute('PRAGMA foreign_keys=ON')
    conn.execute(f'PRAGMA application_id={APPLICATION_ID}')
    conn.executescript(SCHEMA)
    conn.row_factory = sqlite3.Row
    return conn


def connect(path, readonly=False):
    """连接已存在的原文关联旁路库并校验专用 `application_id` 签名，防止误读写正式结果库或辞典库。

    Args:
        path: 旁路数据库路径。
        readonly: 是否以只读模式打开（默认 False）。

    Returns:
        通过签名校验的 `sqlite3.Connection` 连接。
    """
    path = Path(path).resolve()
    conn = sqlite3.connect(path.as_uri() + ('?mode=ro' if readonly else '?mode=rw'), uri=True)
    conn.row_factory = sqlite3.Row
    if conn.execute('PRAGMA application_id').fetchone()[0] != APPLICATION_ID:
        conn.close()
        raise ValueError('Not a source_linking sidecar database; refusing access.')
    conn.execute('PRAGMA foreign_keys=ON')
    return conn


def checkpoint(conn, path):
    """在对旁路库执行写操作前，使用 SQLite 在线备份接口生成一致性的 `.latest-rollback.db` 回滚快照。

    Args:
        conn: 当前旁路库 SQLite 连接。
        path: 旁路库主文件路径。

    Returns:
        生成的回滚备份文件 `Path`。
    """
    backup = Path(str(Path(path).resolve()) + '.latest-rollback.db')
    with closing(sqlite3.connect(backup)) as dest:
        conn.backup(dest)
    return backup


def put_meta(conn, key, value):
    """向旁路库 `meta` 表写入或更新 JSON 编码的元数据键值。

    Args:
        conn: 旁路库 SQLite 连接。
        key: 元数据键名。
        value: 可 JSON 序列化的元数据值。
    """
    conn.execute('INSERT OR REPLACE INTO meta VALUES (?,?)', (key,json.dumps(value,ensure_ascii=False)))


def get_meta(conn,key,default=None):
    """从旁路库 `meta` 表读取并反序列化指定键的元数据。

    Args:
        conn: 旁路库 SQLite 连接。
        key: 元数据键名。
        default: 键不存在时返回的默认值（默认 None）。

    Returns:
        反序列化后的元数据值或 `default`。
    """
    row=conn.execute('SELECT value FROM meta WHERE key=?',(key,)).fetchone()
    return json.loads(row[0]) if row else default
