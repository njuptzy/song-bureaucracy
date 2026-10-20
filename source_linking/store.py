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
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def create(path):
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
    path = Path(path).resolve()
    conn = sqlite3.connect(path.as_uri() + ('?mode=ro' if readonly else '?mode=rw'), uri=True)
    conn.row_factory = sqlite3.Row
    if conn.execute('PRAGMA application_id').fetchone()[0] != APPLICATION_ID:
        conn.close()
        raise ValueError('Not a source_linking sidecar database; refusing access.')
    conn.execute('PRAGMA foreign_keys=ON')
    return conn


def checkpoint(conn, path):
    """Consistent SQLite rollback snapshot before sidecar mutation."""
    backup = Path(str(Path(path).resolve()) + '.latest-rollback.db')
    with closing(sqlite3.connect(backup)) as dest:
        conn.backup(dest)
    return backup


def put_meta(conn, key, value):
    conn.execute('INSERT OR REPLACE INTO meta VALUES (?,?)', (key,json.dumps(value,ensure_ascii=False)))


def get_meta(conn,key,default=None):
    row=conn.execute('SELECT value FROM meta WHERE key=?',(key,)).fetchone()
    return json.loads(row[0]) if row else default
