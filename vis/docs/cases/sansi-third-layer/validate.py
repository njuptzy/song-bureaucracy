"""Evidence, coverage, and semantic invariants; does not open a writable database."""
from pathlib import Path
import hashlib
import json
import sqlite3

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[3]

def main():
    d=json.loads((HERE/'data.json').read_text());raw=json.loads((HERE/'raw-records.json').read_text())
    sources={e['id']:e for e in json.loads((HERE/'source-entries.json').read_text())}
    evidence={q['id']:q for q in d['evidence']}; configs={c['id']:c for c in d['configurations']};rows={r['id']:r for r in d['office_rows']}
    checks=[]
    def check(label,value):
        assert value,label
        checks.append(label)
    check('配置ID唯一',len(configs)==len(d['configurations']))
    check('169条原关系完整且恰好一次审查',{a['raw_relationship_id'] for a in d['audits']}=={r['id'] for r in raw} and len(d['audits'])==len(raw)==169)
    check('三司门159条全文覆盖',set(range(978,1137))<=set(sources))
    check('81机构种子含无边对象',len(d['institution_coverage'])==81)
    for q in evidence.values():
        e=sources[q['entry_id']];text=e['text'] if q['field']=='text' else e['fields'][q['field']]
        assert q['quotation'] and q['quotation'] in text,q['id']
    check('全部引用逐字存在于辞典快照',True)
    for cf in configs.values():
        assert cf['office_row_id'] in rows
        assert all(q in evidence for q in cf['evidence'])
        for attr in ('quota','period','rank','nature'):assert all(q in evidence for q in cf[attr]['evidence'])
        q=cf['quota']
        if q['kind']=='unknown':assert q['value'] is None and q['min'] is None and q['max'] is None
        else:assert q['evidence'] and (q['min'] is not None or q['value'] is not None)
        assert cf['rank']['grade'] is None # This case has no verified post-fixed numeric grade.
        assert not cf['period']['continuous'] and not cf['additive']
    check('未知非零；数值有据；不发明品数或连续区间',True)
    check('权摄不新增名额',all(c['quota']['value'] is None and c['render']=='annotation' for c in configs.values() if c['role']=='appointment_mode'))
    check('原库凭由司3不冒充确定人数',configs['C-R962']['quota']['kind']=='unknown')
    check('巡官部称案称同一行',configs['C-R778']['office_row_id']==configs['C-R784']['office_row_id'] and configs['C-R782']['office_row_id']==configs['C-R786']['office_row_id'])
    check('通称八作官按东司西司去重',configs['C-R6750']['office_row_id']==configs['C-R6754']['office_row_id'] and configs['C-R6751']['office_row_id']==configs['C-R6756']['office_row_id'])
    check('户部判官1014后三员归回本职',configs['C-R853']['office_row_id']==configs['C-R762']['office_row_id'] and configs['C-R853']['quota']['value']==3)
    check('都勾院1075减至一员有补证',any(c['office_row_id']=='O-551-556' and c['period']['display_year']==1075 and c['quota']['value']==1 for c in configs.values()))
    check('大将军将1500合额只记一次',sum(c['quota']['value']==1500 for c in configs.values())==1)
    check('布库1077钥匙事件不变成配置起日',configs['C-R5585']['period']['display_year'] is None and configs['C-R5586']['period']['display_year'] is None)
    check('合司旧四员不倒推1007',configs['C-R6752']['period']['display_year']==1023)
    check('工匠与吏职不归官员',rows['O-3096-3118']['population']=='worker' and rows['O-551-556']['population']=='clerk')
    check('三条原第三层时间点全路由',{r['raw_timepoint_id'] for r in d['original_record_coverage']}=={1207,1211,15149} and all(r['configuration_ids'] for r in d['original_record_coverage']))
    for relpath,h in d['provenance']['source_hashes'].items():
        assert hashlib.sha256((ROOT/relpath).read_bytes()).hexdigest()==h,relpath
    check('正式数据库文件未变',d['provenance']['source_hashes']==d['provenance']['source_hashes_after'])
    # Verify snapshots against CURRENT dictionary fields, not only generated copies.
    con=sqlite3.connect((ROOT/'data/database/song_bureaucracy_dictionary_ch1t12.db').as_uri()+'?mode=ro',uri=True)
    con.row_factory=sqlite3.Row
    for eid,e in sources.items():
        live=dict(con.execute('select * from chapter1t12 where id=?',(eid,)).fetchone())
        live['fields']=json.loads(live['fields'] or '{}');assert live==e
    con.close();check('辞典快照与当前只读源逐条一致',True)
    result=dict(status='pass',checks=len(checks),passed=checks,counts=d['counts'])
    (HERE/'validation.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
    print(json.dumps(result,ensure_ascii=False,indent=2))

if __name__=='__main__':main()
