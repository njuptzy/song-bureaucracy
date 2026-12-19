/**
 * 机构沿革图数据库证据读取与关系语义校订模块：对齐 SQLite 正式库/预览库中的时间点、引用及关系子类型，生成可审计的沿革关系分类。
 */
import { adaptRelationData, lifespanEvidence, resolveRelationMoment } from "../src/institution_evolution/relation_graph.js";
// 修正现有沿革数据的证据语义，不改结果库，不重算/缩减图中实体和编制范围。
// node scripts/build_evolution_semantics.mjs --input public/institution-evolution/data.json \
//   --core http://127.0.0.1:8150/data/song-bureaucracy-core.json \
//   --entries-db /absolute/entries.db --output /tmp/institution-evolution-reviewed.json
// --check 仅在内存生成并打印诊断；输出不得覆盖输入，正式替换由调用方完成。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { boundaryTemporalStatus, classifyRelationEvidence, relationTemporalBasis, temporalMoment } from "./lib/evolution_data_semantics.mjs";
import { affiliationMoment } from "../src/domain/snapshot.js";

const ERA_RANGES = JSON.parse(fs.readFileSync(new URL("../../shared/era_ranges.json", import.meta.url), "utf8"));
const INITIAL_ATTEST_TOKENS = ERA_RANGES.initialAttestTokens || [];



/**
 * 通过 JSON 序列化深拷贝纯数据对象。
 * @param {any} value 输入数据
 * @returns {any} 深拷贝副本
 */
const clone = (value) => JSON.parse(JSON.stringify(value));
/**
 * 判断两个有限浮点数是否在 `1e-7` 容差内相等。
 * @param {number} a 数值 A
 * @param {number} b 数值 B
 * @returns {boolean} 是否近似相等
 */
const near = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-7;
/**
 * 计算数据对象 JSON 字符串的 SHA-256 哈希值。
 * @param {any} value 输入数据
 * @returns {string} 十六进制哈希值
 */
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const timeFields = ["raw_time", "year_start", "year_end", "month", "is_leap_month", "day", "end_month", "end_is_leap_month", "end_day", "month_text", "day_text", "end_month_text", "end_day_text", "sort_order", "time_type", "parse_note"];
/**
 * 提取时间点标准纪年属性字典。
 * @param {object|null} point 时间点记录
 * @returns {object} 纪年字段字典
 */
const timeOf = (point) => Object.fromEntries(timeFields.map((key) => [key, point?.[key] ?? (key === "raw_time" ? point?.time || "" : null)]));

const READ_EVIDENCE = String.raw`
import json, sqlite3, sys
from collections import defaultdict
db, request = sys.argv[1], json.load(sys.stdin)
sys.path.insert(0, sys.argv[2])
from evolution_atomic import (
    derive_relation_classification,
    derive_timepoint_classification,
    duty_transfers,
    format_v2_quota,
    index_atomic_operations,
    match_relation_atomic_ops,
    match_timepoint_atomic_ops,
    read_atomic_operations,
    synthetic_undated_institution_timepoint,
)
from formal_model_api import resolve_data_conflicts_from_conn
from v3_schema import detect_schema_version
from v3_evolution_evidence import read_v3_evolution_evidence

con = sqlite3.connect('file:' + db + '?mode=ro', uri=True)
con.row_factory = sqlite3.Row
con.execute('BEGIN')

if detect_schema_version(con) == 3:
    v3_res = read_v3_evolution_evidence(con, request)
    con.rollback()
    con.close()
    print(json.dumps(v3_res, ensure_ascii=False))
    sys.exit(0)

def select_ids(table, ids, column='id', extra=''):
    out = []
    ids = sorted({int(x) for x in ids if isinstance(x, int) or (isinstance(x, str) and x.isdigit())})
    for start in range(0, len(ids), 400):
        part = ids[start:start+400]
        query = 'SELECT * FROM ' + table + ' WHERE ' + column + ' IN (' + ','.join('?' for _ in part) + ')' + extra
        out.extend(dict(r) for r in con.execute(query, part))
    return out

orgs = [int(x) for x in request['orgs']]
officials = [int(x) for x in request['officials']]

rel_cols_probe = {r[1] for r in con.execute('PRAGMA table_info(Relationships)')}
if 'subject_tp_id' not in rel_cols_probe:
    # Legacy V1 formal database compatibility (subject_id / object_id)
    linked = select_ids('Relationships', [x for x in request['links'] if isinstance(x, int)])
    relations = {int(r['id']): r for r in linked}
    for start in range(0, len(orgs), 300):
        part = orgs[start:start+300]
        if not part:
            continue
        marks = ','.join('?' for _ in part)
        query = (
            "SELECT r.* FROM Relationships r "
            "JOIN Timepoints s ON s.id = r.subject_id "
            "JOIN Timepoints o ON o.id = r.object_id "
            "WHERE (r.relation_type = '上下级机构' AND o.entity_id IN (" + marks + ")) "
            "   OR (r.relation_type = '编制隶属' AND s.entity_id IN (" + marks + "))"
        )
        for row in con.execute(query, part + part):
            relations[int(row['id'])] = dict(row)
    visible = set(request['visibleRelations']) - retracted_rids
    relations = {k: v for k, v in relations.items() if k in visible}
    points = select_ids('Timepoints', orgs + officials, 'entity_id')
    point_by_id = {int(r['id']): r for r in points}
    ep_ids = [r[k] for r in relations.values() for k in ('subject_id', 'object_id') if r.get(k) is not None]
    for row in select_ids('Timepoints', ep_ids):
        point_by_id[int(row['id'])] = row
    relations = {
        k: v for k, v in relations.items()
        if v['relation_type'] != '编制隶属' or point_by_id[int(v['object_id'])]['entity_id'] in officials
    }
    citations = {}
    for table, ids, prefix in [('Timepoints', point_by_id, 'T'), ('Relationships', relations, 'R')]:
        for row in select_ids('Citations', ids, 'target_id', " AND target_table='" + table + "'"):
            citations.setdefault(prefix + str(row['target_id']), []).append(row)
    build_records = {}
    if con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='BuildRecords'").fetchone():
        for row in select_ids('BuildRecords', relations, 'target_id', " AND target_table='Relationships'"):
            build_records.setdefault('R' + str(row['target_id']), []).append(row)
    v1_res = {
        'dutyNames': {},
        'unresolvedTransferIds': [],
        'atomicOperations': [],
        'timepoints': sorted(point_by_id.values(), key=lambda r: r['id']),
        'relations': sorted(relations.values(), key=lambda r: r['id']),
        'citations': citations,
        'buildRecords': build_records,
        'dataConflicts': [],
    }
    con.rollback()
    con.close()
    print(json.dumps(v1_res, ensure_ascii=False))
    sys.exit(0)

retracted_rids = set()
retracted_tids = set()
if con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ConflictAdjudications'").fetchone():
    for adj in con.execute("SELECT retract_relation_ids_json, retract_timepoint_ids_json FROM ConflictAdjudications WHERE verdict='retract_erroneous' AND confidence='high'"):
        try:
            for x in json.loads(adj['retract_relation_ids_json'] or '[]'):
                retracted_rids.add(int(x))
        except Exception:
            pass
        try:
            for x in json.loads(adj['retract_timepoint_ids_json'] or '[]'):
                retracted_tids.add(int(x))
        except Exception:
            pass

all_ops = [
    op for op in read_atomic_operations(con)
    if op.get('relationId') not in retracted_rids and op.get('timepointId') not in retracted_tids
]
ops_by_rel, ops_by_tp, ops_by_ev = index_atomic_operations(all_ops)

ent_cols = {r[1] for r in con.execute('PRAGMA table_info(Entities)')}
ent_sel = ', '.join(c if c in ent_cols else f'NULL AS {c}' for c in ('id', 'title', 'type', 'canonical_entity_id', 'inst_category', 'source_entry_id'))
ent_by_id = {}
raw_c = {}
valid_e = set()
for er in con.execute(f'SELECT {ent_sel} FROM Entities'):
    eid = int(er['id'])
    ent_by_id[eid] = dict(er)
    valid_e.add(eid)
    raw_c[eid] = int(er['canonical_entity_id']) if er['canonical_entity_id'] is not None else eid

def resolve_all(mapping):
    out = {}
    for eid in valid_e:
        cur = eid
        seen = {cur}
        while cur in mapping and mapping[cur] != cur and mapping[cur] in valid_e and mapping[cur] not in seen:
            cur = mapping[cur]
            seen.add(cur)
        out[eid] = cur
    return out

initial_c = resolve_all(raw_c)
rel_cols = {r[1] for r in con.execute('PRAGMA table_info(Relationships)')}
ev_col = 'r.event_id' if 'event_id' in rel_cols else 'NULL AS event_id'
rename_pairs = []
for rrow in con.execute(
    f'SELECT r.id AS rid, {ev_col}, r.relation_type, ts.entity_id AS s_eid, to_.entity_id AS o_eid '
    'FROM Relationships r '
    'JOIN Timepoints ts ON r.subject_tp_id = ts.id '
    'JOIN Timepoints to_ ON r.object_tp_id = to_.id '
    "WHERE r.relation_type = '前后演变' AND ts.entity_id != to_.entity_id ORDER BY r.id"
):
    rid, s_eid, o_eid = int(rrow['rid']), int(rrow['s_eid']), int(rrow['o_eid'])
    if rid in retracted_rids:
        continue
    matched = match_relation_atomic_ops(rid, rrow['event_id'], rrow['relation_type'], s_eid, o_eid, ops_by_rel, ops_by_ev, canonical_map=None)
    if not matched and initial_c.get(s_eid, s_eid) != initial_c.get(o_eid, o_eid):
        matched = match_relation_atomic_ops(rid, rrow['event_id'], rrow['relation_type'], s_eid, o_eid, ops_by_rel, ops_by_ev, canonical_map=initial_c)
    _, sc, _, ct, _ = derive_relation_classification(rrow['relation_type'], matched)
    if sc == 22 or ct == '机构改名' or any(o.get('subtypeCode') == 22 or o.get('subtypeLabel') == '机构改名' for o in matched):
        rename_pairs.append((s_eid, o_eid))

final_c = initial_c
changed = bool(rename_pairs)
while changed:
    changed = False
    for s_eid, o_eid in rename_pairs:
        cs, co = final_c.get(s_eid, s_eid), final_c.get(o_eid, o_eid)
        if cs != co:
            continue
        if s_eid == cs and o_eid != cs:
            raw_c[o_eid] = o_eid
        elif o_eid == cs and s_eid != cs:
            raw_c[s_eid] = s_eid
        else:
            raw_c[o_eid] = o_eid
        final_c = resolve_all(raw_c)
        changed = True

canonical_map = {}
aliases_by_canon = {}
for eid, cur in final_c.items():
    canonical_map[eid] = cur
    aliases_by_canon.setdefault(cur, []).append(eid)

def expand_ids(id_list):
    out = []
    seen = set()
    for x in id_list:
        for alias_id in aliases_by_canon.get(x, [x]):
            if alias_id not in seen:
                seen.add(alias_id)
                out.append(alias_id)
    return out

expanded_orgs = expand_ids(orgs)
expanded_officials = expand_ids(officials)

real_link_ids = [x for x in request['links'] if isinstance(x, int) and x < 9_000_000 and x not in retracted_rids]
linked = select_ids('Relationships', real_link_ids)
raw_relations = {
    int(r['id']): r
    for r in linked
    if int(r['id']) not in retracted_rids
    and int(r['subject_tp_id']) not in retracted_tids
    and int(r['object_tp_id']) not in retracted_tids
}
for start in range(0, len(expanded_orgs), 300):
    part = expanded_orgs[start:start+300]
    if not part:
        continue
    marks = ','.join('?' for _ in part)
    query = '''SELECT r.* FROM Relationships r
      JOIN Timepoints s ON s.id = r.subject_tp_id
      JOIN Timepoints o ON o.id = r.object_tp_id
      WHERE (r.relation_type = '上下级机构' AND o.entity_id IN (''' + marks + '''))
         OR (r.relation_type = '编制隶属' AND s.entity_id IN (''' + marks + '))'
    for row in con.execute(query, part + part):
        rid_i = int(row['id'])
        if rid_i in retracted_rids or int(row['subject_tp_id']) in retracted_tids or int(row['object_tp_id']) in retracted_tids:
            continue
        raw_relations[rid_i] = dict(row)

# Pair E_D duty transfers identically to payload_builder
transfers = list(duty_transfers(all_ops, canonical_map))
by_old_endpoints = {}
for tr in transfers:
    by_old_endpoints.setdefault((tr['subject_id'], tr['object_id']), []).append(tr)
unresolved_legacy = set()
for old in request.get('transferStates', []):
    matches = by_old_endpoints.get((old.get('source_timepoint_id'), old.get('target_timepoint_id')), [])
    matches = [tr for tr in matches if old.get('duty_id') in (None, tr['dutyId'])]
    if len(matches) == 1:
        transfers.append(dict(matches[0], id=old['id']))
    elif not any(tr['id'] == old['id'] for tr in matches):
        unresolved_legacy.add(old['id'])

# Gather raw Timepoints for expanded entities + relation endpoints + transfer endpoints
raw_tp_rows = {}
for r in select_ids('Timepoints', expanded_orgs + expanded_officials, 'entity_id'):
    if int(r['id']) in retracted_tids:
        continue
    raw_tp_rows[int(r['id'])] = r
endpoint_tp_ids = [
    int(r[k])
    for r in raw_relations.values()
    for k in ('subject_tp_id', 'object_tp_id')
    if r.get(k) is not None and int(r[k]) not in retracted_tids
] + [
    int(tr[k])
    for tr in transfers
    for k in ('subject_id', 'object_id')
    if tr.get(k) is not None and int(tr[k]) not in retracted_tids
]
for r in select_ids('Timepoints', endpoint_tp_ids):
    if int(r['id']) in retracted_tids:
        continue
    raw_tp_rows[int(r['id'])] = r

has_events_tbl = bool(con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='Events'").fetchone())
events_by_id = {}
if has_events_tbl:
    needed_ev_ids = [r['event_id'] for r in raw_tp_rows.values() if r.get('event_id') is not None]
    for erow in select_ids('Events', needed_ev_ids):
        events_by_id[int(erow['id'])] = erow

point_by_id = {}
for tid, r in raw_tp_rows.items():
    raw_eid = int(r['entity_id'])
    canon_eid = canonical_map.get(raw_eid, raw_eid)
    ent_row = ent_by_id.get(raw_eid)
    canon_row = ent_by_id.get(canon_eid) or ent_row
    title = (ent_row['title'] if ent_row else '') or ''
    inst_cat = (
        (canon_row['inst_category'] if canon_row and canon_row.get('inst_category') else None)
        or (ent_row['inst_category'] if ent_row else None)
        or ''
    )
    ev_id = int(r['event_id']) if r.get('event_id') is not None else None
    ev_row = events_by_id.get(ev_id) if ev_id is not None else None
    raw_time = r.get('raw_time') or (ev_row.get('raw_time') if ev_row else '') or ''
    event_text = r.get('summary') or (ev_row.get('summary') if ev_row else '') or f'{title}记录'
    tp_ops = match_timepoint_atomic_ops(tid, raw_eid, ev_id, ops_by_tp, ops_by_ev, canonical_map)
    ev_type, cg, ct, rev_status = derive_timepoint_classification(tp_ops, r.get('lifecycle_effect'))
    office_role = r.get('office_role') or ''
    point_by_id[tid] = {
        'id': tid,
        'entity_id': canon_eid,
        'event_id': ev_id,
        'time': raw_time,
        'raw_time': raw_time,
        'event': event_text,
        'event_type': ev_type,
        'lifecycle_effect': r.get('lifecycle_effect') or 'attest',
        'attr_category': inst_cat,
        'attr_officer_type': office_role,
        'attr_grade': r.get('grade') or '',
        'attr_nature': office_role,
        'attr_system': r.get('personnel_track') or '',
        'duty_state': r.get('duty_state') or '',
        'change_group': cg,
        'change_type': ct,
        'change_review_status': rev_status,
    }

# Synthesize deterministic 8_000_000 + eid timepoint for 0-TP canonical institutions in orgs
entities_with_tps = {pt['entity_id'] for pt in point_by_id.values()}
for org_id in orgs:
    erow = ent_by_id.get(org_id)
    if erow and erow.get('type') == '机构' and org_id not in entities_with_tps:
        syn = synthetic_undated_institution_timepoint(org_id, erow.get('title') or str(org_id), erow.get('inst_category'))
        point_by_id[syn['id']] = syn

relations = {}
for rid, r in raw_relations.items():
    sub_tp = int(r['subject_tp_id'])
    obj_tp = int(r['object_tp_id'])
    raw_s = raw_tp_rows[sub_tp]['entity_id'] if sub_tp in raw_tp_rows else point_by_id[sub_tp]['entity_id']
    raw_o = raw_tp_rows[obj_tp]['entity_id'] if obj_tp in raw_tp_rows else point_by_id[obj_tp]['entity_id']
    ev_id = int(r['event_id']) if r.get('event_id') is not None else None
    rel_type = r['relation_type']
    matched_ops = match_relation_atomic_ops(rid, ev_id, rel_type, raw_s, raw_o, ops_by_rel, ops_by_ev, canonical_map)
    r_sub, sc, cg, ct, rev_status = derive_relation_classification(rel_type, matched_ops)
    staff_quota, quantity_kind = format_v2_quota(r.get('quota_min'), r.get('quota_max'), r.get('quota_text'))
    first_lbl = next((o.get('subtypeLabel') for o in matched_ops if o.get('subtypeLabel')), '')
    relations[rid] = {
        'id': rid,
        'event_id': ev_id,
        'subject_id': sub_tp,
        'object_id': obj_tp,
        'relation_type': rel_type,
        'relation_subtype': r_sub,
        'edge_action': r.get('edge_action'),
        'control_mode': r.get('control_mode'),
        'staff_quota': staff_quota,
        'staff_type': r.get('staff_role') or '',
        'staff_role': r.get('staff_role'),
        'quota_text': r.get('quota_text'),
        'quantity_kind': quantity_kind,
        'subtype_code': sc,
        'subtype_label': first_lbl,
        'change_group': cg,
        'change_type': ct,
        'change_review_status': rev_status,
        'atomic_operations': matched_ops,
    }

for tr in transfers:
    relations[tr['id']] = dict(
        id=tr['id'],
        subject_id=tr['subject_id'],
        object_id=tr['object_id'],
        relation_type='职掌·移交',
        relation_subtype='职掌·移交',
        change_group='职责与职掌变化',
        change_type=tr['subtypeLabel'],
        change_review_status='auto_v2',
        subtype_code=tr['subtypeCode'],
        subtype_label=tr['subtypeLabel'],
        duty_name=tr['dutyName'],
        duty_id=tr['dutyId'],
        event_id=tr['eventId'],
        staff_quota=None,
        staff_type='',
        atomic_operations=tr['atomicOperations'],
    )

visible = set(request['visibleRelations']) - retracted_rids
relations = {
    k: v for k, v in relations.items()
    if k in visible and (v['relation_type'] != '编制隶属' or point_by_id[v['object_id']]['entity_id'] in officials)
}

org_set = set(orgs)
rel_set = set(relations.keys())
data_conflicts = []
for item in resolve_data_conflicts_from_conn(con, canonical_map=canonical_map):
    if (item['entityId'] in org_set) or bool(set(item['participantEntityIds']) & org_set) or (item['relationId'] in rel_set):
        data_conflicts.append({
            'id': item['id'],
            'entity_id': item['entityId'],
            'timepoint_id': item['timepointId'],
            'relation_id': item['relationId'],
            'conflict_type': item['conflictType'],
            'summary': item['summary'],
            'resolution_status': item['resolutionStatus'],
        })

def format_cite(row):
    did = int(row['dict_entry_id']) if row.get('dict_entry_id') is not None else None
    return {
        'id': int(row['id']),
        'target_table': row.get('target_table'),
        'target_id': int(row['target_id']),
        'dict_entry_id': did,
        'source_doc_id': row.get('source_doc_id'),
        'citation': row.get('citation') or '',
        'quotation': row.get('quotation') or '',
        'note': f'dict_entry_id={did}' if did else '',
        'conflict_flag': 0,
    }

citations = {}
real_tp_ids = [tid for tid in point_by_id if tid < 8_000_000]
real_rel_ids = [rid for rid in relations if rid < 9_000_000]
for table, ids, prefix in [('Timepoints', real_tp_ids, 'T'), ('Relationships', real_rel_ids, 'R')]:
    for row in select_ids('Citations', ids, 'target_id', " AND target_table='" + table + "'"):
        citations.setdefault(prefix + str(row['target_id']), []).append(format_cite(row))

# Fallback via Events citations when direct Citations row is absent
missing_tp_evs = {
    point_by_id[tid]['event_id']
    for tid in real_tp_ids
    if f'T{tid}' not in citations and point_by_id[tid].get('event_id') is not None
}
missing_rel_evs = {
    relations[rid]['event_id']
    for rid in real_rel_ids
    if f'R{rid}' not in citations and relations[rid].get('event_id') is not None
}
fallback_evs = sorted({x for x in (missing_tp_evs | missing_rel_evs) if x is not None})
if fallback_evs:
    ev_cites = defaultdict(list)
    for row in select_ids('Citations', fallback_evs, 'target_id', " AND target_table='Events'"):
        ev_cites[int(row['target_id'])].append(format_cite(row))
    for tid in real_tp_ids:
        ev_id = point_by_id[tid].get('event_id')
        if f'T{tid}' not in citations and ev_id in ev_cites:
            citations[f'T{tid}'] = list(ev_cites[ev_id])
    for rid in real_rel_ids:
        ev_id = relations[rid].get('event_id')
        if f'R{rid}' not in citations and ev_id in ev_cites:
            citations[f'R{rid}'] = list(ev_cites[ev_id])

def permitted(op):
    return op['relationId'] is None or op['relationId'] in visible

matched_rel_op_ids = {op['id'] for r in relations.values() for op in r.get('atomic_operations', ())}
selected = [
    op for op in all_ops
    if permitted(op) and (op['timepointId'] in point_by_id or op['relationId'] in relations or op['id'] in matched_rel_op_ids)
]
selected_ids = {op['id'] for op in selected}
selected_events = {op['eventId'] for op in selected if op['eventId'] is not None}
selected = [op for op in all_ops if permitted(op) and (op['id'] in selected_ids or op['eventId'] in selected_events)]

action_cites = {}
for row in select_ids('Citations', [op['id'] for op in selected], 'target_id', " AND target_table='AtomicOperations'"):
    action_cites.setdefault(int(row['target_id']), []).append(format_cite(row))
for op in selected:
    op['citations'] = action_cites.get(op['id'], [])
for tr in transfers:
    if tr['id'] in relations:
        ordered = {}
        for op in tr['atomicOperations']:
            ordered.update({c['id']: c for c in action_cites.get(op['id'], [])})
        citations['R' + str(tr['id'])] = list(ordered.values())

duty_ids = set()
for op in selected:
    if op['edgeKind'] == 'E_D':
        duty_ids.update(op['targetIds'])
    if op['payload'].get('domain') == 'duty':
        duty_ids.update(op['sourceIds'] + op['targetIds'])
duty_names = {}
if duty_ids and con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='Duties'").fetchone():
    numeric_duty_ids = [did for did in duty_ids if isinstance(did, int)]
    duty_names = {row['id']: row['canonical_name'] for row in select_ids('Duties', numeric_duty_ids)}

org_duties = {}
if orgs and con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='DutyAssignments'").fetchone() and con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='Duties'").fetchone():
    marks = ','.join('?' * len(orgs))
    has_nt = con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='NormalizedTimes'").fetchone() is not None
    sort_expr = "COALESCE(nt.sort_order, 0)" if has_nt else "0"
    nt_join = "LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = da.timepoint_id" if has_nt else ""
    nt_cols = ", COALESCE(nt.time_type, ''), nt.year_start, nt.year_end" if has_nt else ", '', NULL, NULL"
    da_rows = con.execute(
        f"""
        SELECT da.entity_id, da.duty_id, d.canonical_name, COALESCE(d.category, ''),
               COALESCE(da.is_shared, 0), COALESCE(da.scope_note, ''), da.timepoint_id{nt_cols}
        FROM DutyAssignments da
        JOIN Duties d ON d.id = da.duty_id
        {nt_join}
        WHERE da.entity_id IN ({marks}) AND da.action = 'attest'
        ORDER BY COALESCE(da.is_shared, 0) ASC, {sort_expr} ASC, da.id ASC
        """,
        orgs,
    ).fetchall()
    seen_org_duty = set()
    for ent_id, did, cname, cat, is_sh, snote, tp_id, t_type, y_s, y_e in da_rows:
        label = (cname or '').strip()
        if not label:
            continue
        k = (int(ent_id), label)
        if k in seen_org_duty:
            continue
        seen_org_duty.add(k)
        org_duties.setdefault(str(int(ent_id)), []).append({
            'dutyId': int(did),
            'label': label,
            'category': cat,
            'isShared': bool(is_sh),
            'scopeNote': snote,
            'timepointId': tp_id,
            'timeType': t_type or '',
            'yearStart': int(y_s) if y_s is not None else None,
            'yearEnd': int(y_e) if y_e is not None else None,
        })
        if int(did) not in duty_names:
            duty_names[int(did)] = label

result = {
    'dutyNames': duty_names,
    'orgDuties': org_duties,
    'unresolvedTransferIds': sorted(unresolved_legacy),
    'atomicOperations': selected,
    'timepoints': sorted(point_by_id.values(), key=lambda r: r['id']),
    'relations': sorted(relations.values(), key=lambda r: r['id']),
    'citations': citations,
    'buildRecords': {},
    'dataConflicts': data_conflicts,
}
con.rollback()
con.close()
print(json.dumps(result, ensure_ascii=False))
`;

/**
 * 提取核心数据集中所有可见变更关系与三类边状态关联的关系 ID 去重列表。
 * @param {object} core 核心数据集
 * @returns {number[]} 可见关系 ID 数组
 */
function visibleRelationIds(core) {
  return [...new Set([
    ...(core.changeRelations || []).map((row) => row.id),
    ...[...(core.hierarchyEdges || []), ...(core.staffEdges || []), ...(core.evolutionEdges || [])].flatMap((edge) => (edge.states || [{ id: edge.id }]).map((state) => state.id)),
  ])];
}
/**
 * 通过只读 Python/SQLite 查询提取沿革骨架涉及机构、官职与关系的完整时间点及逐字引文证据。
 * @param {string} db SQLite 结果库路径
 * @param {object} direct 沿革骨架数据
 * @param {object} core 核心数据集
 * @returns {object} 数据库原始时间点、关系与引用证据包
 */
export function readDatabaseEvidence(db, direct, core) {
  const request = { orgs: direct.orgs.map((org) => org.id), officials: [...new Set(direct.staff.map((staff) => staff.official))], links: direct.links.map((link) => link.id), visibleRelations: visibleRelationIds(core),
    transferStates: (core.changeRelations || []).filter(r => r.relation_type === "职掌·移交").map(
      ({ id, source_timepoint_id, target_timepoint_id, duty_id }) => ({ id, source_timepoint_id, target_timepoint_id, duty_id })),
  };
  const result = spawnSync("python3", ["-c", READ_EVIDENCE, path.resolve(db), fileURLToPath(new URL("../../backend/", import.meta.url))], { input: JSON.stringify(request), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`只读证据查询失败：${result.stderr || result.error || result.status}`);
  return JSON.parse(result.stdout);
}

/**
 * 结合核心数据集与数据库原始引文证据，为沿革骨架补全关系分类依据、时间落定状态与出口说明。
 * @param {object} original 原始沿革骨架对象
 * @param {object} core 核心数据集
 * @param {object} evidence `readDatabaseEvidence` 返回的证据包
 * @returns {object} 校订补全后的沿革数据副本
 */
export function correctDirectData(original, core, evidence) {
  // 只绑定本条事实与自己的证据；别处改稿或引文返回顺序变化不应重开检核。
  const factVersion = (fields, citations) => createHash("sha256")
    .update(JSON.stringify([fields, citations.map(c =>
      [c.id, c.dict_entry_id, c.source_doc_id, c.citation, c.quotation]).sort((a,b) => a[0] - b[0])]))
    .digest("hex");
  const pointVersion = point => factVersion([point.entity_id, point.event_id, point.time, point.event,
    point.lifecycle_effect, timeOf(point)], point.citations);
  const out = clone(original);
  const corePoints = new Map(Object.entries(core.timepoints || {}).flatMap(([entityId, points]) => points.map((point) => [point.id, { ...point, entity_id: Number(entityId) }])));
  const points = new Map();
  for (const row of evidence.timepoints) {
    const normalized = corePoints.get(row.id);
    if (!normalized) throw new Error(`core 缺少当前库时间点 T${row.id}，拒绝混用不同快照`);
    for (const key of ["time", "event", "event_type", "lifecycle_effect"]) {
      if ((row[key] || "") !== (normalized[key] || "")) throw new Error(`core 与当前库的 T${row.id}.${key} 不一致，请刷新 core`);
    }
    points.set(row.id, { ...row, ...normalized, citations: evidence.citations[`T${row.id}`] || [] });
  }
  const byEntity = new Map();
  for (const point of points.values()) {
    if (!byEntity.has(point.entity_id)) byEntity.set(point.entity_id, []);
    byEntity.get(point.entity_id).push(point);
  }
  out.entityTitles = Object.fromEntries(core.entities.map((entity) => [entity.id, entity.title]));
  out.dutyNames = evidence.dutyNames || {};
  const opsByPoint = new Map();
  out.atomicOperations = (evidence.atomicOperations || []).map((op) => {
    const point = op.timepointId != null ? (points.get(op.timepointId) ?? corePoints.get(op.timepointId)) : null;
    const inlineTime = op.time && typeof op.time === "object" ? op.time : null;
    const timeSource = point || inlineTime;
    const entityId = point?.entity_id ?? (Array.isArray(op.sourceIds) && op.sourceIds.length === 1 ? op.sourceIds[0] : (Array.isArray(op.targetIds) && op.targetIds.length === 1 ? op.targetIds[0] : null));
    // 正向增置职位（#18）与编制隶属区间起点统一取 affiliationMoment（bounded 取下界，如「宋初 960–976」对齐 960），
    // 负向省罢职位（#19）统一取 temporalMoment（bounded 取上界，如「至和年间 1054–1056」对齐 1056），同时保留完整时间精度字段。
    const opMoment = op.subtypeCode === 18 && timeSource?.time_type === "bounded"
      ? affiliationMoment(timeSource)
      : temporalMoment(timeSource);
    const action = {
      ...op,
      entityId,
      time: timeSource?.raw_time || timeSource?.time || "",
      ...(timeSource?.time_type ? { timeType: timeSource.time_type } : {}),
      ...(timeSource?.year_start != null ? { yearStart: timeSource.year_start } : {}),
      ...(timeSource?.year_end != null ? { yearEnd: timeSource.year_end } : {}),
      moment: opMoment,
      evidenceKey: `AO${op.id}`,
    };
    if (op.timepointId != null) {
      if (!opsByPoint.has(op.timepointId)) opsByPoint.set(op.timepointId, []);
      opsByPoint.get(op.timepointId).push(action);
    }
    return action;
  });
  const actionsById = new Map(out.atomicOperations.map(a => [a.id, a]));
  const unresolved = new Set(evidence.unresolvedTransferIds || []);
  out.links = out.links.filter(link => !unresolved.has(link.id));
  const virtualRelationPoint = (row, entityId) => {
    const t = row.time && typeof row.time === "object" ? row.time : {};
    return {
      id: null,
      virtual: true,
      entity_id: entityId,
      event_id: row.event_id ?? null,
      time: t.raw_time || t.time || "",
      raw_time: t.raw_time || t.time || "",
      event: row.summary || "",
      event_type: "",
      lifecycle_effect: "ignore",
      ...t,
      citations: [],
    };
  };
  const relEvidenceKeyOf = (id) => (typeof id === "string" && id.startsWith("DT:") ? id : `R${id}`);
  const relations = new Map();
  for (const row of evidence.relations) {
    const sourcePoint = (row.subject_id != null ? points.get(row.subject_id) : null)
      || (row.time && row.subject_entity_id != null ? virtualRelationPoint(row, row.subject_entity_id) : null);
    const targetPoint = (row.object_id != null ? points.get(row.object_id) : null)
      || (row.time && row.object_entity_id != null ? virtualRelationPoint(row, row.object_entity_id) : null);
    if (!sourcePoint || !targetPoint) throw new Error(`${relEvidenceKeyOf(row.id)} 缺少端点时间点`);
    const basis = relationTemporalBasis(sourcePoint, targetPoint);
    const actions = (row.atomic_operations || []).map(op => actionsById.get(op.id)).filter(Boolean);
    const eventIds = new Set(actions.map(op => op.eventId).filter(id => id != null));
    const codes = new Set(actions.map(op => op.subtypeCode).filter(code => code != null));
    const code = row.subtype_code ?? (codes.size === 1 ? [...codes][0] : null);
    const first = actions.find(op => op.subtypeCode === code);
    const rKey = relEvidenceKeyOf(row.id);
    relations.set(row.id, {
      id: row.id, edgeAction: row.edge_action, relationType: row.relation_type, relationSubtype: row.relation_subtype || null,
      changeGroup: row.change_group || "", changeType: row.change_type || "", changeReviewStatus: row.change_review_status || "",
      source: sourcePoint.entity_id, target: targetPoint.entity_id,
      sourceTitle: out.entityTitles[sourcePoint.entity_id], targetTitle: out.entityTitles[targetPoint.entity_id],
      subjectTimepointId: row.subject_id ?? null, objectTimepointId: row.object_id ?? null,
      sourcePoint, targetPoint, sourceTime: timeOf(sourcePoint), targetTime: timeOf(targetPoint),
      factVersion: factVersion([row.subject_id ?? row.subject_entity_id, row.object_id ?? row.object_entity_id, row.relation_type, row.edge_action,
        row.relation_subtype, row.event_id, code, pointVersion(sourcePoint), pointVersion(targetPoint)],
        evidence.citations[rKey] || []),
      citations: evidence.citations[rKey] || [],
      buildRecords: evidence.buildRecords?.[rKey] || [], evidenceKey: rKey,
      staffQuota: row.staff_quota, staffType: row.staff_type, dutyName: row.duty_name || "",
      atomicOperations: actions,
      atomicOpIds: actions.map((op) => op.id),
      eventId: row.event_id ?? (eventIds.size === 1 ? [...eventIds][0] : null), dutyId: row.duty_id ?? null,
      sourceDaId: row.source_da_id ?? null, targetDaId: row.target_da_id ?? null,
      ...(code ? { subtypeCode: Number(code), subtypeLabel: row.subtype_label || first?.subtypeLabel || "", atomicAxis: first?.axis || "", atomicOp: first?.op || "" } : {}),
      timeBasis: basis,
    });
  }
  out.relationEvidence = Object.fromEntries([...relations].map(([id, relation]) => [relEvidenceKeyOf(id), relation]));
  if (Array.isArray(evidence.dataConflicts) && evidence.dataConflicts.length) {
    out.dataConflicts = evidence.dataConflicts;
  }
  const diagnostics = { counts: {}, relationKindChanges: [], unclassifiedRelations: [], nonExactRelations: [], correctedExits: [], mergedUndatedSpans: [], unresolvedLifecycle: [] };
  for (const link of out.links) {
    const relation = relations.get(link.id);
    if (!relation) throw new Error(`当前库/API 未包含图中 R${link.id}，保留范围的前提已失效，需人工核对`);
    const classification = classifyRelationEvidence(relation);
    link.legacyKind ??= link.kind;
    link.legacyMoment ??= link.moment;
    Object.assign(link, {
      kind: classification.kind, semanticKind: classification.kind, classification,
      source_timepoint_id: relation.subjectTimepointId, target_timepoint_id: relation.objectTimepointId,
      sourceTime: relation.sourceTime, targetTime: relation.targetTime,
      sourceEvent: relation.sourcePoint.event, targetEvent: relation.targetPoint.event,
      sourceMoment: relation.timeBasis.sourceMoment, targetMoment: relation.timeBasis.targetMoment,
      sameTime: relation.timeBasis.sameTime, temporalStatus: relation.timeBasis.status, timeBasis: relation.timeBasis,
      citations: relation.citations, evidenceKey: relation.evidenceKey,
      atomicOperations: relation.atomicOperations, eventId: relation.eventId, dutyId: relation.dutyId,
      ...(relation.dutyName ? { dutyName: relation.dutyName } : {}),
      ...(relation.subtypeCode ? { subtypeCode: relation.subtypeCode, subtypeLabel: relation.subtypeLabel || "", atomicAxis: relation.atomicAxis || "", atomicOp: relation.atomicOp || "" } : {}),
    });
    const resolution = resolveRelationMoment(link, relation, out.orgs);
    link.moment = resolution.status === "resolved" ? resolution.moment : null;
    link.displayMoment = link.moment;
    link.dated = link.moment != null;
    link.dateResolution = resolution;
    if (resolution.status === "resolved") link.time = resolution.time;
    if (link.legacyKind !== link.kind) diagnostics.relationKindChanges.push({ id: link.id, from: link.legacyKind, to: link.kind });
    if (classification.kind === "unclassified") diagnostics.unclassifiedRelations.push(link.id);
    if (link.temporalStatus !== "exact") diagnostics.nonExactRelations.push({ id: link.id, status: link.temporalStatus });
  }
  const hierarchy = [...relations.values()].filter((relation) => relation.relationType === "上下级机构");
  const affiliationRecord = (relation) => ({
    edgeAction: relation.edgeAction, subtypeCode: relation.subtypeCode,
    relationId: relation.id, parent: relation.source, parentTitle: relation.sourceTitle, child: relation.target,
    sourceTime: relation.sourceTime, targetTime: relation.targetTime,
    sourceMoment: relation.timeBasis.sourceMoment, targetMoment: relation.timeBasis.targetMoment,
    sequenceHint: /先隶/.test(relation.targetPoint.time + relation.targetPoint.event) ? "先隶" : /改隶|后隶/.test(relation.targetPoint.time + relation.targetPoint.event) ? "后隶／改隶" : "",
    evidenceKey: relation.evidenceKey,
  });
  const dated = (point) => temporalMoment(point) != null;
  const boundaryEvidence = (entityPoints, moment, effects) => entityPoints.filter((point) => near(temporalMoment(point), moment) && (!effects || effects.includes(point.lifecycle_effect)));
  const eventOf = (event) => {
    const point = points.get(event.id);
    if (!point) throw new Error(`图中事件 T${event.id} 不在当前库范围内`);
    const basis = relationTemporalBasis(point, point);
    const actions = opsByPoint.get(point.id) || [];
    const ids = new Set(actions.map(op => op.eventId).filter(id => id != null));
    return { ...event, atomicOperations: actions, eventId: ids.size === 1 ? [...ids][0] : null, time: point.time, event: point.event, type: point.event_type, effect: point.lifecycle_effect,
      timeType: point.time_type || "", yearStart: point.year_start ?? null, yearEnd: point.year_end ?? null,
      changeGroup: point.change_group || "", changeType: point.change_type || "", changeReviewStatus: point.change_review_status || "",
      factVersion: pointVersion(point),
      quotes: point.citations.map((citation) => ({ ...citation })), citations: point.citations,
      sourceTime: timeOf(point), timeBasis: basis, evidenceIds: [`T${point.id}`, ...point.citations.map((citation) => `C${citation.id}`)] };
  };
  for (const org of out.orgs) {
    const entityPoints = byEntity.get(org.id) || [];
    org.events = (org.events || []).map(eventOf);
    org.undatedEvents = (org.undatedEvents || []).map(eventOf);
    org.outsideRangeEvents = (org.outsideRangeEvents || []).map((event) => (points.has(event.id) ? eventOf(event) : event));
    org.sourceDisplaySpans ??= clone(org.intervals);
    org.intervals = clone(org.sourceDisplaySpans);
    const orgRelations = hierarchy.filter((relation) => relation.target === org.id);
    org.affiliationRecords = orgRelations.map(affiliationRecord);
    org.lifecycleEvidence = entityPoints.filter((point) => ["activate", "deactivate"].includes(point.lifecycle_effect)).map((point) => ({
      timepointId: point.id, effect: point.lifecycle_effect, event: point.event, time: timeOf(point), moment: temporalMoment(point), evidenceKey: `T${point.id}`,
    }));
    for (const span of org.intervals) {
      const memberships = orgRelations.filter((relation) => (span.parents || []).includes(relation.source));
      const allDated = memberships.length && memberships.every((relation) => dated(relation.sourcePoint) && dated(relation.targetPoint));
      const someDated = memberships.some((relation) => dated(relation.sourcePoint) || dated(relation.targetPoint));
      span.displayOnly = Boolean(org.undated || span.attested);
      span.displaySpan = { start: span.start, end: span.end, startLabel: span.startLabel, endLabel: span.endLabel, basis: span.displayOnly ? "parent_envelope" : "snapshot", isHistoricalInterval: false };
      span.affiliationRecords = memberships.map(affiliationRecord);
      span.evidenceRelationIds = memberships.map((relation) => relation.id);
      span.timeBasis = { status: span.displayOnly ? "display_only" : "snapshot", affiliation: { status: allDated ? "dated" : someDated ? "one_sided" : memberships.length ? "undated" : "unattested", relationIds: span.evidenceRelationIds }, isHistoricalInterval: false };
      const starts = boundaryEvidence(entityPoints, span.start);
      const ends = boundaryEvidence(entityPoints, span.end);
      const boundedInfoOf = (pts) => {
        const bp = pts.find((p) => p?.time_type === "bounded" && Number.isFinite(p?.year_start));
        if (!bp) return null;
        const y0 = Number(bp.year_start);
        const y1 = Number.isFinite(bp.year_end) ? Number(bp.year_end) : y0;
        return { t0: y0, t1: y1, rawTime: String(bp.raw_time || bp.time || ""), oneSided: y1 <= y0 };
      };
      span.startAttested = !span.displayOnly && starts.some((point) => point.lifecycle_effect !== "deactivate" && relationTemporalBasis(point, point).status !== "inferred");
      span.startTemporalStatus = boundaryTemporalStatus(starts);
      span.endTemporalStatus = boundaryTemporalStatus(ends);
      span.startBounded = boundedInfoOf(starts);
      span.endBounded = boundedInfoOf(ends);
      span.endAttested = !span.displayOnly && ends.length > 0 && span.endTemporalStatus !== "inferred";
      span.startEvidenceIds = starts.map((point) => `T${point.id}`);
      span.endEvidenceIds = ends.map((point) => `T${point.id}`);
      if (!span.exit) continue;
      const originalKind = span.exit.kind;
      const abolished = boundaryEvidence(entityPoints, span.end, ["deactivate"]);
      const renamed = out.links.find((link) => link.source === org.id && link.semanticKind === "rename" && near(link.moment, span.end));
      const terminalRelation = out.links.find((link) => link.source === org.id && ["merge", "incorporate", "split", "duty_transfer"].includes(link.semanticKind) && near(link.moment, span.end));
      const affiliation = ends.find((point) => point.event_type === "affiliation_change");
      const v3DetachExit = !affiliation && orgRelations.find((rel) =>
        (rel.edgeAction === "detach" || Number(rel.subtypeCode) === 11 || Number(rel.subtypeCode) === 12)
        && near(rel.timeBasis?.targetMoment ?? rel.timeBasis?.sourceMoment, span.end)
      );
      if (renamed) span.exit = { ...span.exit, kind: "改名", semanticKind: "rename", to: [{ id: renamed.target, title: renamed.targetTitle }], evidenceIds: renamed.classification.evidenceIds, reason: renamed.classification.reason, timeBasis: renamed.timeBasis };
      else if (abolished.length && terminalRelation) span.exit = { ...span.exit, kind: "终止", semanticKind: terminalRelation.semanticKind, to: [{ id: terminalRelation.target, title: terminalRelation.targetTitle }], evidenceIds: [...new Set([...abolished.map((point) => `T${point.id}`), ...terminalRelation.classification.evidenceIds])], reason: "本机构自身终止记载与当次关系演变证据对应", timeBasis: terminalRelation.timeBasis };
      else if (abolished.length) {
        const explicitAbolition = abolished.some((point) => point.event_type === "abolish");
        span.exit = { ...span.exit, kind: explicitAbolition ? "撤" : "终止", semanticKind: explicitAbolition ? "abolish" : "lifecycle_end", evidenceIds: abolished.map((point) => `T${point.id}`), reason: "本机构在该时刻有 lifecycle_effect=deactivate 的自身记载；未从显示集合消失反推废止", timeBasis: relationTemporalBasis(abolished[0], abolished[0]) };
      }
      else if (affiliation && !span.displayOnly) span.exit = { ...span.exit, kind: "移出", semanticKind: "affiliation_change", evidenceIds: [`T${affiliation.id}`, ...span.evidenceRelationIds.map((id) => `R${id}`)], reason: "自身记载为改隶，不是机构废止", timeBasis: relationTemporalBasis(affiliation, affiliation) };
      else if (v3DetachExit && !span.displayOnly) span.exit = { ...span.exit, kind: "移出", semanticKind: "affiliation_change", evidenceIds: [`R${v3DetachExit.id}`, ...span.evidenceRelationIds.map((id) => `R${id}`)], reason: "该时刻有显式脱离/改隶关系，不是机构废止", timeBasis: v3DetachExit.timeBasis };
      else span.exit = { ...span.exit, kind: span.displayOnly ? "未定" : "移出", semanticKind: span.displayOnly ? "unknown" : "scope_exit", to: [], evidenceIds: span.evidenceRelationIds.map((id) => `R${id}`), reason: "该段终点来自旧截面显示；未找到同刻自身废止证据", timeBasis: { status: "undated" } };
      span.exit.legacyKind = originalKind;
      if (originalKind !== span.exit.kind) diagnostics.correctedExits.push({ org: org.id, end: span.end, from: originalKind, to: span.exit.semanticKind });
      if (span.exit.semanticKind === "scope_exit") diagnostics.unresolvedLifecycle.push({ org: org.id, displayEnd: span.end });
    }
    // Unknown affiliation dates must not retain a seam at the next parent's founding date.
    // Display parents are only layout membership; actual historical affiliation stays in records.
    if (org.undated && org.intervals.length > 1 && org.intervals.every((span) => span.displayOnly)
      && org.intervals.some((span) => span.timeBasis.affiliation.status === "undated")) {
      const spans = org.intervals;
      const first = spans.reduce((a, b) => a.start <= b.start ? a : b);
      const last = spans.reduce((a, b) => a.end >= b.end ? a : b);
      const records = [...new Map(spans.flatMap((span) => span.affiliationRecords).map((record) => [record.relationId, record])).values()];
      org.intervals = [{ start: first.start, end: last.end, startLabel: "年月未定", endLabel: "年月未定", parents: [], parentTitles: [],
        displayParents: [...new Set(spans.flatMap((span) => span.parents))], displayOnly: true, startAttested: false, endAttested: false,
        displaySpan: { start: first.start, end: last.end, basis: "parent_envelope", isHistoricalInterval: false },
        timeBasis: { status: "display_only", affiliation: { status: "undated", relationIds: records.map((record) => record.relationId) }, isHistoricalInterval: false },
        affiliationRecords: records, evidenceRelationIds: records.map((record) => record.relationId),
        attested: [...new Set(spans.flatMap((span) => span.attested || []))], exit: null,
      }];
      diagnostics.mergedUndatedSpans.push({ org: org.id, before: spans.length, after: 1 });
    }
    const first = [...org.intervals].sort((a, b) => a.start - b.start)[0];
    const last = [...org.intervals].sort((a, b) => a.end - b.end).at(-1);
    org.lifespan = lifespanEvidence(entityPoints);
    // 起点处“有记载”与“始设有证据”分别保留。
    for (const span of org.intervals) {
      span.startRecorded = span.startAttested;
      span.startAttested = span.startAttested && boundaryEvidence(entityPoints, span.start)
        .some(point => org.lifespan.startEvidenceIds.includes(point.id));
      span.endRecorded = span.endAttested;
      span.endAttested = span.endAttested && boundaryEvidence(entityPoints, span.end)
        .some(point => org.lifespan.endEvidenceIds.includes(point.id));
      span.lifespanUncertain = org.lifespan.uncertain;
    }
    org.startAttested = Boolean(first?.startAttested);
    org.endAttested = Boolean(last?.endAttested);
    const attestedDuties = evidence.orgDuties?.[String(org.id)] || evidence.orgDuties?.[org.id] || [];
    if (attestedDuties.length) {
      const mergedDuties = [...(org.duties || [])];
      for (const item of attestedDuties) {
        const tp = item.timepointId != null ? (points.get(item.timepointId) ?? corePoints.get(item.timepointId)) : null;
        const rawTime = String(item.rawTime || tp?.raw_time || tp?.time || "").trim();
        const timeType = String(item.timeType || tp?.time_type || "").trim();
        const yearStart = item.yearStart ?? (tp?.year_start != null ? Number(tp.year_start) : null);
        const yearEnd = item.yearEnd ?? (tp?.year_end != null ? Number(tp.year_end) : yearStart);
        const month = item.month ?? tp?.month ?? null;
        const timeSrc = tp || (timeType || Number.isFinite(yearStart)
          ? { time_type: timeType || "exact", year_start: yearStart, year_end: yearEnd, month, raw_time: rawTime }
          : null);
        const moment = timeSrc
          ? (timeSrc.time_type === "bounded" ? affiliationMoment(timeSrc) : temporalMoment(timeSrc))
          : null;
        const isInitialToken = INITIAL_ATTEST_TOKENS.some((tok) => rawTime.startsWith(tok));
        const isInitialAttest = moment == null
          || !first
          || moment <= first.start + 1e-4
          || (isInitialToken && !Number.isFinite(yearStart));
        const dutyStart = isInitialAttest ? null : moment;
        if (!mergedDuties.some((d) => String(d?.label || d?.text || "").trim() === item.label)) {
          mergedDuties.push({
            dutyId: item.dutyId,
            ...(item.dutyAssignmentId != null ? { dutyAssignmentId: item.dutyAssignmentId } : {}),
            ...(Array.isArray(item.dutyAssignmentIds) && item.dutyAssignmentIds.length ? { dutyAssignmentIds: item.dutyAssignmentIds } : {}),
            ...(item.eventId != null ? { eventId: item.eventId } : {}),
            ...(Array.isArray(item.eventIds) && item.eventIds.length ? { eventIds: item.eventIds } : {}),
            ...(Array.isArray(item.atomicOpIds) && item.atomicOpIds.length ? { atomicOpIds: item.atomicOpIds } : {}),
            label: item.label,
            category: item.category || "",
            isShared: Boolean(item.isShared),
            scopeNote: item.scopeNote || "",
            ...(item.summary ? { summary: item.summary } : {}),
            ...(Array.isArray(item.citations) && item.citations.length ? { citations: item.citations } : {}),
            start: dutyStart,
            end: null,
            ...(rawTime ? { rawTime } : {}),
            ...(timeType ? { timeType } : {}),
            ...(Number.isFinite(yearStart) ? { yearStart } : {}),
            ...(Number.isFinite(yearEnd) ? { yearEnd } : {}),
          });
        }
      }
      org.duties = mergedDuties;
    }
  }
  for (const staff of out.staff) {
    staff.events = (staff.events || []).map(eventOf);
    const matching = [...relations.values()].filter((relation) => relation.relationType === "编制隶属" && relation.source === staff.org && relation.target === staff.official);
    staff.evidenceRelationIds = matching.map((relation) => relation.id);
    staff.evidenceKeys = matching.map((relation) => relation.evidenceKey);
    for (const span of staff.intervals) {
      span.displaySpan = { start: span.start, end: span.end, basis: "snapshot", isHistoricalInterval: false };
      span.evidenceRelationIds = matching.filter((relation) => String(relation.staffQuota ?? "") === String(span.quota ?? "") && (relation.staffType || "") === (span.type || "")).map((relation) => relation.id);
    }
  }
  diagnostics.counts = { orgs: out.orgs.length, staff: out.staff.length, links: out.links.length, relationshipEvidence: relations.size,
    preservedCitations: Object.values(evidence.citations).reduce((n, values) => n + values.length, 0),
    ownAbolitionExits: out.orgs.reduce((n, org) => n + org.intervals.filter((span) => span.exit?.semanticKind === "abolish").length, 0),
  };
  out.meta.semantics = { version: 1, sourceEvidenceSha256: hash(evidence), note: "机构存废、关系记载与显示区间分开；未知日期未推定，所有关系类别附判定证据。", diagnostics };
  return adaptRelationData(out);
}

/**
 * 命令行入口：核验或重新生成静态三司沿革语义数据包。
 */
async function main() {
  const options = {};
  for (let i = 2; i < process.argv.length; i += 1) {
    const key = process.argv[i];
    if (key === "--check") options.check = true;
    else if (["--input", "--core", "--entries-db", "--output"].includes(key)) options[key.slice(2)] = process.argv[++i];
    else throw new Error(`未知参数 ${key}`);
  }
  if (!options.input || !options.core || !options["entries-db"] || (!options.output && !options.check)) throw new Error("需要 --input、--core、--entries-db，以及 --output 临时文件或 --check");
  if (options.output && path.resolve(options.output) === path.resolve(options.input)) throw new Error("输出不得覆盖输入；先生成独立文件审核");
  const direct = JSON.parse(fs.readFileSync(options.input, "utf8"));
  let core;
  if (/^https?:/.test(options.core)) {
    const response = await fetch(options.core);
    if (!response.ok) throw new Error(`core HTTP ${response.status}`);
    core = await response.json();
  } else core = JSON.parse(fs.readFileSync(options.core, "utf8"));
  const evidence = readDatabaseEvidence(options["entries-db"], direct, core);
  const output = correctDirectData(direct, core, evidence);
  if (options.output && !options.check) fs.writeFileSync(options.output, JSON.stringify(output));
  console.log(JSON.stringify(output.meta.semantics.diagnostics, null, 2));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
