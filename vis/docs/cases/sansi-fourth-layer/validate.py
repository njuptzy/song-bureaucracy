"""Validate source identity, provenance and consequential rendering boundaries."""
from pathlib import Path
import hashlib
import json
import sqlite3

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]


def main():
    d = json.loads((HERE/'data.json').read_text())
    ss = {e['id']: e for e in json.loads((HERE/'source-entries.json').read_text())}
    qs = {q['id']: q for q in d['evidence']}
    events = {e['id']: e for e in d['changes']}
    candidates = {e['id']: e for e in d['candidate_review']}
    records = d['responsibility_statements'] + d['cross_references'] + d['changes'] + d['candidate_review']
    ids = {r['id'] for r in records}
    checks = []

    def check(label, result):
        assert result, label
        checks.append(label)

    check('记录ID与证据ID唯一', len(ids) == len(records) and len(qs) == len(d['evidence']))
    check('三司门159条来源范围完整', set(range(978, 1137)) <= set(ss))
    check('202条来源均有覆盖索引', {r['entry_id'] for r in d['source_coverage']} == set(ss) and len(ss) == 202)
    conn = sqlite3.connect((ROOT/'data/database/song_bureaucracy_dictionary_ch1t12.db').as_uri()+'?mode=ro', uri=True)
    conn.row_factory = sqlite3.Row
    for eid, source in ss.items():
        current = dict(conn.execute('select * from chapter1t12 where id=?', (eid,)).fetchone())
        current['fields'] = json.loads(current['fields'] or '{}')
        assert current == source, ('source_drift', eid)
    conn.close()
    check('来源快照逐字段与当前辞典一致', True)
    for q in qs.values():
        e = ss[q['entry_id']]
        value = e['text'] if q['field'] == 'text' else e['fields'][q['field']]
        assert q['quotation'] and value[q['start']:q['end']] == q['quotation'], q['id']
    for record in records:
        assert record['evidence'] and set(record['evidence']) <= set(qs), record['id']
    check('所有断言及判断均可逐字回到证据', True)
    check('职责通述和职掌互见不伪装为变化', all(not r['is_change'] for r in d['responsibility_statements']+d['cross_references']))
    for event in events.values():
        t = event['time']
        assert not event['continuous'] and not t['continuous'] and t['gregorian_date'] is None
        if t['display_year'] is None:
            assert t['calendar'] is None and event['render'] == 'undated_change'
            assert not event['render_permissions']['change_marker']
        else:
            assert t['calendar'][0] == t['display_year']
            if t['calendar'][1] is not None:
                assert 1 <= t['calendar'][1] <= 12
            if t['calendar'][2] is not None:
                assert 1 <= t['calendar'][2] <= 30
        assert not event['render_permissions']['continuous_duty_segment']
        for assignments in event['assignments'].values():
            for assignment in assignments:
                assert assignment['duty'] and assignment['actor']['label']
                assert set(assignment['evidence']) <= set(qs) and not assignment['continuous']
        if event['render_permissions']['directed_arrow']:
            assert event['kind'] == 'transfer' and event['transfer']
            assert event['assignments']['before'] and event['assignments']['after']
            assert not event['transfer']['transfers_all_source_duties']
    check('时间精度保留且不补连续职责线', True)
    check('箭头有前后承担者且不转移全部职掌', True)
    check('三司总体与局部职责分层', all(e['focal_effect']=='local_allocation_only' for e in events.values() if e['scope']!='focal'))
    check('1051新设与胄案撤权没有伪造成同日转移',
          events['D1051-RIVER-OFFICE']['transfer'] is None and
          not events['D1051-RIVER-OFFICE']['assignments']['before'] and
          candidates['N1051']['render'] == 'review_annotation')
    check('1058河渠承接保留互见判断', events['D1058-WATER-TRANSFER']['render']=='qualified_transfer' and
          events['D1058-WATER-TRANSFER']['basis']=='cross_reference')
    check('量具出售不等于制造职移交', events['D1009-MEASURE-SALES']['transfer'] is None and
          events['D1009-MEASURE-SALES']['unknown_before_assignee'] and
          [a['actor']['label'] for a in events['D1009-MEASURE-SALES']['assignments']['after']] == ['商税院'])
    check('1077仅为锁钥职责', events['D1077-KEYS']['topic']=='keys' and
          events['D1077-KEYS']['transfer']['to_actor']['label']=='布库监门官' and
          events['D1077-KEYS']['time']['calendar']==[1077,3,None])
    check('1003各部签署同属一次分工调整', len([e for e in events.values() if e['id']=='D1003-AUTHORITY'])==1 and
          events['D1003-AUTHORITY']['time']['calendar']==[1003,6,None] and
          len(events['D1003-AUTHORITY']['source_entry_ids'])==10)
    check('993通签保留月范围不补撤权日', events['D993-SIGN']['time']['end']==[993,10,None] and
          events['D993-SIGN']['render_permissions']['temporal_bracket'])
    check('1072清帐不拿帐册形成期定年', events['D1072-OLD-ACCOUNTS']['time']['calendar']==[1072,11,None] and
          candidates['N-1031']['disposition']=='workload_dates')
    check('1082接收方不是三司户部分部', events['D1082-FINANCE']['transfer']['to_actor']['label']=='尚书省户部' and
          events['D1082-FINANCE']['transfer']['to_actor']['entity_id']==1368)
    check('都盐案合并保持未定年', events['DU-SALT']['time']['display_year'] is None)
    check('大将任职类别及机构合分罢废不直接当职责消失', all(not candidates[k]['is_change'] for k in ['N973','N1001','N1066','N1080','N1084']))
    first = {e['id'] for e in json.loads((HERE.parent/'sansi-first-layer/data.json').read_text())['events']}
    check('跨层事件引用可解析', all(e['linked_first_layer_event'] is None or e['linked_first_layer_event'] in first for e in events.values()))
    raw = json.loads((HERE/'raw-records.json').read_text())
    coverage = d['original_record_coverage']
    check('原比较案例59条记录全部有处理去向', len(coverage)==59 and
          {r['raw_timepoint_id'] for r in coverage}=={r['id'] for r in raw['timepoints']} and
          all(set(r['record_ids']) <= ids for r in coverage))
    for path, h in d['provenance']['source_hashes'].items():
        assert hashlib.sha256((ROOT/path).read_bytes()).hexdigest() == h, path
    check('正式数据库未变', d['provenance']['source_hashes']==d['provenance']['source_hashes_after'])
    for path, h in d['provenance']['dependency_hashes'].items():
        assert hashlib.sha256((ROOT/path).read_bytes()).hexdigest() == h, path
    check('规则及前层输入版本可复现', True)
    result = dict(status='pass', checks=len(checks), passed=checks, counts=d['counts'])
    (HERE/'validation.json').write_text(json.dumps(result, ensure_ascii=False, indent=2)+'\n')
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
