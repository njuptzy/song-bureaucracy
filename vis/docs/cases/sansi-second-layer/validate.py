"""Independent integrity and semantic-boundary checks on generated artifacts."""
from pathlib import Path
import hashlib
import json

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[3]


def validate():
    d=json.loads((HERE/'data.json').read_text())
    sources={s['id']:s for s in json.loads((HERE/'source-entries.json').read_text())}
    raw=json.loads((HERE/'raw-records.json').read_text())
    audits={a['source_entity_id']:a for a in d['audits']}
    claims={a['id']:a for a in d['relation_assertions']}
    events={e['id']:e for e in d['events']}
    q={e['id']:e for e in d['evidence']}
    event_ids=set(events)|{e['id'] for e in d['referenced_first_layer_events']}
    assert len(audits)==len(d['audits']) and len(claims)==len(d['relation_assertions'])
    assert len(events)==len(d['events']) and len(q)==len(d['evidence'])
    for path,digest in d['provenance']['source_hashes'].items():
        assert hashlib.sha256((ROOT/path).read_bytes()).hexdigest()==digest,path
    for ref in q.values():
        row=sources[ref['entry_id']]
        text=row['text'] if ref['field']=='text' else row['fields'][ref['field']]
        assert ref['quotation'] in text,ref['id']
    for array in ['audits','relation_assertions','events','supplemented_members','unresolved','identity_links']:
        for obj in d[array]:
            assert obj['evidence'] and set(obj['evidence'])<=set(q),(array,obj)
    assert {r['id'] for r in raw['hierarchy_edges']}=={r for a in audits.values() for r in a['source_relationship_ids']}
    assert {r['target_entity_id'] for r in raw['hierarchy_edges']}==set(audits)
    assert len(d['original_record_coverage'])==33
    assert {r['id'] for r in raw['original_L2_records']}=={r['timepoint_id'] for r in d['original_record_coverage']}
    for r in d['original_record_coverage']:
        assert set(r['event_ids'])<=event_ids
        assert set(r['audit_ids'])<={a['id'] for a in audits.values()}
        assert r['event_ids'] or r['audit_ids']
    for a in claims.values():
        for key in ['start_event_id','end_event_id']:
            assert not a[key] or a[key] in event_ids
        if a['render']=='period_segment':
            assert a['start'] and a['end']
            assert a['start']['boundary_role'] in ['already_attested','relationship_start']
            first,last=a['start'].get('calendar'),a['end'].get('calendar')
            if first and last:assert first[0]<=last[0]
        elif a['render']=='endpoint_only':
            assert (a['start'] is None)!=(a['end'] is None)
        elif a['render']=='undated_record':
            assert a['start'] is None and a['end'] is None
    # Historical pitfalls: these fail if an apparently convenient long line is invented.
    spans=[a for a in claims.values() if a['render']=='period_segment']
    assert not any(588 in a['source_entity_ids'] for a in spans)  # 1082/1084 source gap
    assert not any(551 in a['source_entity_ids'] for a in spans)  # missing intermediate split
    assert not any(any(e in a['source_entity_ids'] for e in [602,603,604]) for a in spans)
    for eid in [407,408,409]:
        pieces=[a for a in spans if a['source_entity_ids']==[eid]]
        assert len(pieces)==2 and pieces[0]['end']['calendar'][0]==983 and pieces[1]['start']['calendar'][0]==1003
        assert pieces[0]['start']['calendar'] is None
    for eid in [413,414,419,420,421,422]:assert audits[eid]['placement']=='nested'
    assert audits[552]['immediate_parent']=='左计司' and audits[553]['immediate_parent']=='右计司'
    for eid in [503,561,575,580,3093,3713,3850]:assert audits[eid]['placement']=='collective'
    assert audits[430]['placement']=='exclude'
    assert not any(a[k] in ['Q1022','Q1025'] for a in claims.values() for k in ['start_event_id','end_event_id'])
    assert events['P996']['time']['is_leap_month']
    assert events['G994']['time']['calendar']==[994,12,25]  # not focal 12/24
    assert events['LRESPLIT']['time']['calendar'] is None and len(events['LRESPLIT']['time']['claims'])==2
    assert events['TEND']['time']['kind']=='relative_undated'
    assert events['J1006']['time']['calendar']==[1006,None,None]
    assert claims['D407-LATE']['start']['calendar']==[1003,6,None]  # no invented numeric day
    assert claims['LR428']['basis']=='cross_reference_inference'
    assert claims['RIVER']['basis']=='entry_continuity_inference'
    report=dict(status='passed',checks=['来源数据库哈希','246片段逐字可定位','75边／66对象覆盖','33候选全覆盖',
        '事件与证据引用完整','离散段与单端点约束','改名不切断隶属','统称／治所排除','层级纠正',
        '关键史料缺口不补长线','闰月／季节／干支日精度保留'],counts=d['counts'],
        historical_status='通过的是数据完整性与已声明语义边界检查，9组史料／身份问题仍显式待核。')
    (HERE/'validation.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
    print('PASS: evidence, coverage, references, temporal precision and semantic guardrails')


if __name__=='__main__':validate()
