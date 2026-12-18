"""V1.3 按词条提交候选，恢复时逐一核对已提交的输入。"""
from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3

from extraction_agent.v1_2.writer import append_graph, consolidate_graph
from extraction_agent.graph.citation_spans import spans
from extraction_agent.v3 import pipeline_v3 as graph
from . import VERSION
from .agent import FINAL_REVIEW, FOCUS, PROMPT, run_agent


def _digest(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def _source_pairs(owner, sources, by_id):
    if not isinstance(sources, list):
        raise ValueError("跨条来源须为列表")
    pairs = set()
    for source in sources:
        if not isinstance(source, dict):
            raise ValueError("跨条来源格式错误")
        eid, quote = source.get("entry_id"), source.get("quote")
        if (type(eid) is not int or eid == owner or eid not in by_id
                or not isinstance(quote, str) or len(quote.strip()) < 2
                or quote not in by_id[eid]["full_text"]):
            raise ValueError(f"词条 {owner} 的跨条来源或引文不符")
        entry = by_id[eid]
        if (any(k in source and source[k] != entry.get(k) for k in ("page", "title"))
                or ("spans" in source and source["spans"] != spans(entry["full_text"], quote))):
            raise ValueError("跨条来源的词头、页码或定位不符")
        pairs.add((eid, quote))
    return pairs


def _check_location(entry, quote, citation, offsets):
    page = entry.get("page")
    if not page or str(page).strip() in ("", "None") or citation != f"《宋代官制辞典》第{page}页「{entry['title']}」条":
        raise ValueError("跨条引文页码或词头不符")
    expected = spans(entry["full_text"], quote)
    if not expected or not offsets or json.loads(offsets) != expected:
        raise ValueError("跨条引文定位不符")


def _witnesses(db, eid, quote, table, target):
    # 整理会重编号或合并重复行。按实体、上下级方向及动作核对同句支持的多个事实。
    key = (eid, quote, table)
    if table == "Entities":
        return {(*key, target)}
    if table == "Timepoints":
        row = db.execute("SELECT entity_id,event_id,CASE WHEN event_id IS NULL THEN raw_time END FROM Timepoints WHERE id=?", (target,)).fetchone()
    elif table == "Relationships":
        row = db.execute("""SELECT a.entity_id,b.entity_id,r.relation_type,r.edge_action,
                            a.event_id,CASE WHEN a.event_id IS NULL THEN a.raw_time END,
                            b.event_id,CASE WHEN b.event_id IS NULL THEN b.raw_time END,r.event_id
                            FROM Relationships r JOIN Timepoints a ON a.id=r.subject_tp_id
                            JOIN Timepoints b ON b.id=r.object_tp_id WHERE r.id=?""", (target,)).fetchone()
    elif table == "Events":
        # 写入时已映射到全局事件，保留事件编号及各参与者角色。
        key = (*key, target)
        participants = db.execute("""SELECT json_extract(j.value,'$.entity_id'),
                json_extract(j.value,'$.role') FROM Events e,json_each(e.participants_json) j
                WHERE e.id=?""", (target,))
        return {(*key, *item) for item in participants} or {key}
    elif table == "AtomicOperations":
        row = db.execute("SELECT op,source_ids_json,target_ids_json,event_id FROM AtomicOperations WHERE id=?",
                         (target,)).fetchone()
        if row:
            key = (*key, row[3])
            return {(*key, row[0], side, i) for side in (1, 2) for i in json.loads(row[side])} or {(*key, row[0])}
    else:
        # 别名、职事归属、职事演变不参与重复时间点和重复事件的编号合并。
        return {(*key, target)}
    if row is None:
        raise ValueError("跨条引文缺少事实目标")
    return {(*key, *row)}


def _piece_sources(piece, owner, record, by_id):
    pairs = _source_pairs(owner, record.get("sources", []), by_id)
    targets = []
    for eid, quote, cite, offsets, table, target in piece.execute("""
            SELECT dict_entry_id,quotation,citation,source_spans_json,target_table,target_id
            FROM Citations WHERE dict_entry_id != ?""", (owner,)):
        if (eid, quote) not in pairs:
            raise ValueError(f"词条 {owner} 含未核实的跨条引文")
        _check_location(by_id[eid], quote, cite, offsets)
        targets.append((eid, quote, table, target))
    if {t[:2] for t in targets} != pairs:
        raise ValueError(f"词条 {owner} 的跨条来源未落到事实引文")
    return targets


def _verify_sources(conn, by_id):
    """只接纳已提交词条与它们记录的来源，恢复时也复查整理后的引证。"""
    selected, pairs, expected = {}, set(), set()
    for owner, sources, witnesses in conn.execute("""
            SELECT entry_id,json_extract(record,'$.sources'),json_extract(record,'$.source_witnesses')
            FROM OrderedEntries ORDER BY seq"""):
        selected[owner] = by_id[owner]
        declared = _source_pairs(owner, json.loads(sources or "[]"), by_id)
        keys = {tuple(row) for row in json.loads(witnesses or "[]")}
        if {k[:2] for k in keys} != declared:
            raise ValueError("断点跨条来源与引证清单不符")
        pairs.update(declared)
        expected.update(keys)
    for eid, quote, cite, offsets, table, target in conn.execute("""
            SELECT dict_entry_id,quotation,citation,source_spans_json,target_table,target_id FROM Citations"""):
        if (eid, quote) in pairs:
            _check_location(by_id[eid], quote, cite, offsets)
            expected.difference_update(_witnesses(conn, eid, quote, table, target))
        elif eid not in selected:
            raise ValueError("发现未核实的跨条引文")
    if expected:
        raise ValueError(f"跨条引文丢失或目标改变，共 {len(expected)} 项")
    selected.update({eid: by_id[eid] for eid, _ in sorted(pairs)})
    return selected


class _BatchTransaction:
    """共享整理器内部会多次 commit，统一延至外源引文复核成功再提交。"""
    def __init__(self, conn):
        self.execute = conn.execute
        self.executemany = conn.executemany

    def commit(self):
        pass


def _open_candidate(path, manifest, resume):
    if path.is_symlink() or (path.exists() and path.stat().st_nlink != 1):
        raise ValueError("候选库必须是独立文件")
    if resume:
        uri = path.resolve().as_uri()
        with closing(sqlite3.connect(uri + "?mode=ro", uri=True)) as db:
            meta = dict(db.execute("SELECT key,value FROM SchemaMeta"))
            if (meta.get("pipeline_version") != VERSION
                    or meta.get("schema_version") != graph.schema_v3.SCHEMA_VERSION
                    or meta.get("ordered_manifest") != manifest
                    or meta.get("ordered_state") not in ("building", "review")):
                raise ValueError("候选库版本、输入、顺序或配置不符，请新建运行目录")
            done = list(db.execute("""SELECT seq,entry_id,json_extract(record,'$.entry'),
                                      json_extract(record,'$.sha256') FROM OrderedEntries ORDER BY seq"""))
        conn = sqlite3.connect(uri + "?mode=rw", uri=True)
        conn.execute("PRAGMA foreign_keys=ON")
        return conn, done, meta["ordered_state"]

    # init_v3_db 使用独占创建，不会清空已有库。
    conn = graph.schema_v3.init_v3_db(path, pipeline_version=VERSION)
    try:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute("""CREATE TABLE OrderedEntries(
                seq INTEGER PRIMARY KEY, entry_id INTEGER UNIQUE NOT NULL, record TEXT NOT NULL)""")
            conn.execute("CREATE INDEX idx_lookup_title ON Entities(title)")
            conn.execute("CREATE INDEX idx_lookup_alias ON EntityAliases(alias)")
            conn.executemany("INSERT INTO SchemaMeta VALUES(?,?)",
                             [("ordered_manifest", manifest), ("ordered_state", "building")])
        return conn, [], "building"
    except BaseException:
        conn.close()
        raise


def commit_entry(conn, bundle, by_id, by_title, runner, *, max_rounds=40):
    eid = bundle["entry"]["entry_id"]
    digest = _digest(bundle)
    conn.execute("PRAGMA query_only=ON")
    try:
        piece, record = run_agent(conn, bundle, by_id, by_title, runner, max_rounds=max_rounds)
    finally:
        conn.execute("PRAGMA query_only=OFF")

    def links(decisions):
        return {i: d["target"] for i, d in decisions.items() if d["action"] == "link"}

    with closing(piece), conn:
        targets = _piece_sources(piece, eid, record, by_id)
        conn.execute("BEGIN IMMEDIATE")
        ids = append_graph(conn, piece, entity_links=links(record["entities"]), event_links=links(record["events"]),
                           pending={}, entry_id=eid)
        record = dict(record, entry=eid, sha256=digest)
        witnesses = set()
        for source, quote, table, target in targets:
            witnesses.update(_witnesses(conn, source, quote, table, ids[table][target]))
        record["source_witnesses"] = sorted(witnesses, key=json.dumps)
        conn.execute("INSERT INTO OrderedEntries(entry_id,record) VALUES(?,?)",
                     (eid, json.dumps(record, ensure_ascii=False)))
    return record


def build(db_path, bundles, by_id, by_title, runner, *, ordered_ids=None, resume=False, max_rounds=40):
    ids = list(by_id if ordered_ids is None else ordered_ids)
    if not ids or len(set(ids)) != len(ids) or not set(ids) <= by_id.keys() or max_rounds < 1:
        raise ValueError("词条列表或轮数无效")
    settings = {k: getattr(runner, k, None) for k in ("provider", "model", "temperature", "run_seed")}
    manifest = json.dumps(dict(ids=ids, dictionary=_digest(by_id), settings=settings,
                               max_rounds=max_rounds, agent_prompt=_digest([PROMPT, FOCUS, FINAL_REVIEW])), sort_keys=True)
    path = Path(db_path)
    conn, done, state = _open_candidate(path, manifest, resume)
    with closing(conn):
        if ([(seq, eid) for seq, eid, *_ in done] != list(enumerate(ids[:len(done)], 1))
                or (state == "review" and len(done) != len(ids))):
            raise ValueError("断点与词条顺序不符")
        if resume:
            accepted = _verify_sources(conn, by_id)
        count = 0
        for count, bundle in enumerate(bundles, 1):
            if count > len(ids) or bundle.get("entry") != by_id[ids[count - 1]]:
                raise ValueError(f"第 {count} 条输入或顺序不符")
            eid = ids[count - 1]
            if count <= len(done):
                if done[count - 1][2:] != (eid, _digest(bundle)):
                    raise ValueError(f"词条 {eid} 已提交材料指纹不符，请新建运行目录")
                continue
            commit_entry(conn, bundle, by_id, by_title, runner, max_rounds=max_rounds)
            print(f"[{VERSION} {count}/{len(ids)}] 已提交 {eid}", flush=True)
        if count != len(ids):
            raise ValueError("词条材料不完整")
        if state == "building":
            with conn:
                conn.execute("BEGIN IMMEDIATE")
                consolidate_graph(_BatchTransaction(conn))
                accepted = _verify_sources(conn, by_id)
        report = graph.verify_acceptance(path, accepted)
        graph.require_acceptance(report)
        if state == "building":
            with conn:
                conn.execute("UPDATE SchemaMeta SET value='review' WHERE key='ordered_state'")
    return report
