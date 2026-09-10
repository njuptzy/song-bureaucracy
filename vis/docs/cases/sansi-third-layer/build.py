"""Build a bounded, evidence-led staffing dossier; SQLite sources are read-only."""
from collections import Counter
from pathlib import Path
import csv
import hashlib
import io
import json
import re
import sqlite3
from rules import (QUOTAS, PERIODS, MODES, ALIASES, CLERKS, SERVICE, WORKERS,
                   POST, TEMP, GENERIC, CONCURRENT_R, NOTES, EXTRA_SOURCES)

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[3]
DB=ROOT/'data/database/song_bureaucracy_entries_ch1t12.db'
DICT=ROOT/'data/database/song_bureaucracy_dictionary_ch1t12.db'

def connect(path):
    c=sqlite3.connect(path.as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
    return c

def digest(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def dump(path,value):path.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n')

def main():
    before={str(p.relative_to(ROOT)):digest(p) for p in (DB,DICT)}
    c,s=connect(DB),connect(DICT)
    entities={r['id']:dict(r) for r in c.execute('select * from Entities')}
    all_entries={r['id']:dict(r) for r in s.execute('select * from chapter1t12')}
    for r in all_entries.values():r['fields']=json.loads(r['fields'] or '{}')
    used={}; evidence=[]
    def quote(eid,field='text',fragment=None):
        e=all_entries[eid]; used[eid]=e
        value=e['text'] if field=='text' else e['fields'].get(field,'')
        if fragment is None:fragment=value
        assert fragment and fragment in value,(eid,field,fragment)
        old=next((q for q in evidence if (q['entry_id'],q['field'],q['quotation'])==(eid,field,fragment)),None)
        if old:return old['id']
        qid=f'Q{len(evidence)+1:04}'
        evidence.append(dict(id=qid,entry_id=eid,title=e['title'],page=e['page'],field=field,quotation=fragment,
                             verification='exact_substring_in_dictionary',source_level='辞典正文／辞典转引；未另核古籍原本'))
        return qid
    def refs(eids):
        result=[]
        for eid in sorted(set(eids)):
            e=all_entries[eid];used[eid]=e
            if e['text']:result.append(quote(eid))
            for field,v in e['fields'].items():
                if not field.startswith('_') and isinstance(v,str) and v:result.append(quote(eid,field))
        return result
    l2=json.loads((HERE.parent/'sansi-second-layer/data.json').read_text())
    seeds={406,410}|{a['source_entity_id'] for a in l2['audits']+l2['supplemented_members']}
    titles={all_entries[i]['title'] for i in range(978,1137)}
    rows=[dict(r) for r in c.execute('''select r.*,a.entity_id sid,b.entity_id oid,
      e.title parent,f.title office,f.type original_office_type,a.time raw_parent_time,b.time raw_office_time
      from Relationships r join Timepoints a on a.id=r.subject_id join Timepoints b on b.id=r.object_id
      join Entities e on e.id=a.entity_id join Entities f on f.id=b.entity_id
      where r.relation_type='编制隶属' order by r.id''')]
    br={}
    for r in c.execute("select * from BuildRecords where target_table='Relationships'"):br.setdefault(r['target_id'],[]).append(dict(r))
    initial=[r for r in rows if r['sid'] in seeds]
    raw=[r for r in rows if r['sid'] in seeds or any(b['source_entry'] in titles for b in br.get(r['id'],[]))]
    assert len(initial)==161 and len(raw)==169
    for r in raw:
        r['citations']=[dict(q) for q in c.execute("select * from Citations where target_table='Relationships' and target_id=?",(r['id'],))]
        r['build_records']=br.get(r['id'],[])
        r['discovery']='institution_seed' if r['sid'] in seeds else 'dictionary_section_backfill'
        for side,tid in [('parent_timepoint',r['subject_id']),('office_timepoint',r['object_id'])]:
            r[side]=dict(c.execute('select * from Timepoints where id=?',(tid,)).fetchone())
            r[side]['citations']=[dict(q) for q in c.execute("select * from Citations where target_table='Timepoints' and target_id=?",(tid,))]

    def quantity(value=None,label=None,ref=None):
        x=dict(kind='unknown',value=None,min=None,max=None,unit='人／员',label='未载',evidence=[] if ref is None else [ref])
        if isinstance(value,int):x.update(kind='exact',value=value,min=value,max=value,label=f'{value} 人')
        elif value=='one_or_two':x.update(kind='range',min=1,max=2,label='1 或 2 员')
        elif value=='each_one':x.update(kind='per_instance',value=1,min=1,max=1,label='三部各 1 人；不另加总额',instance_count=3)
        elif isinstance(value,str) and value.startswith('joint_'):
            n=int(value.split('_')[1]);x.update(kind='joint',value=n,min=n,max=n,label=f'合额 {n} 人；成员分配未明')
        elif value=='over_600':x.update(kind='lower_bound',min=600,max=None,label='600 余人；严格大于600',exclusive_min=True)
        elif value=='over_1000':x.update(kind='lower_bound',min=1000,max=None,label='1000 多人',exclusive_min=True)
        if label:x['label']=label
        return x

    def population(oid):
        return 'worker' if oid in WORKERS else 'clerk' if oid in CLERKS else 'service' if oid in SERVICE else 'official'

    offices={}; configs=[];audits=[]
    def row_key(sid,oid):
        sid=605 if sid==3414 and oid==593 else sid
        sid=409 if sid==538 and oid==466 else sid
        oid=MODES.get(oid,ALIASES.get(oid,oid))
        if oid==3830:oid={3561:3832,3562:3833}[sid]
        # A posting mode and a concurrently managed institution remain linked, not additional heads.
        return f'O-{sid}-{oid}'
    def ensure_row(key,title,parent,pop='official',sid=None,oid=None,scope='related'):
        if key not in offices:offices[key]=dict(id=key,title=title,parent=parent,parent_entity_id=sid,
            population=pop,scope=scope,source_office_ids=[],source_relationship_ids=[],configuration_ids=[],
            evidence=[],notes=[],aggregation='不可直接跨行求和；须先核时期、兼职和共享名额')
        return offices[key]

    for r in raw:
        rid,oid,sid=r['id'],r['oid'],r['sid']
        eids=set(EXTRA_SOURCES.get(oid,[]))
        own_matches=[e['id'] for e in all_entries.values() if e['title']==r['office']]
        if len(own_matches)==1:eids.add(own_matches[0])
        # Match BuildRecords to title AND page. Never import every same-title generic entry.
        for b in r['build_records']:
            matches=[e['id'] for e in all_entries.values() if e['title']==b['source_entry'] and str(e['page'])==str(b['source_page'])]
            eids.update(matches)
        assert eids,('missing source',rid)
        if rid in QUOTAS:eids.add(QUOTAS[rid][1])
        rr=refs(eids)
        key=row_key(sid,oid);canon=MODES.get(oid,ALIASES.get(oid,oid))
        if oid==3830:canon={3561:3832,3562:3833}[sid]
        scope='direct' if sid in (406,410) else 'related'
        if oid in TEMP or oid==594:scope='temporary_context'
        if oid in POST:scope='post_sansi'
        if oid in GENERIC:scope='out_of_scope'
        if oid==472:scope='collective'
        row=ensure_row(key,entities[canon]['title'],r['parent'],population(oid),sid,canon,scope)
        row['source_office_ids'].append(oid);row['source_relationship_ids'].append(rid);row['evidence']+=rr
        note=NOTES.get(oid,'官职或吏职配置保留实际所属机构。员额、品位与任职资格分别依据原文；无定年配置不从机构置废日期补出。')
        if oid in MODES:note='权／权发遣／权管勾是本职位的任用方式，不额外增加一份编制。'+note
        if rid in CONCURRENT_R:note='本官兼领此司事务；此关系不是新增独立员额。'+note
        row['notes'].append(note)
        qv=quantity()
        if rid in QUOTAS:
            value,e,f,t=QUOTAS[rid];qv=quantity(value,ref=quote(e,f,t))
            if rid==759:qv['evidence'].append(quote(1032,'编制与品位'))
        period=PERIODS.get(rid,('原文未单独限定该配置时期',None,'undated'))
        role='appointment_mode' if oid in MODES else 'concurrent_duty' if rid in CONCURRENT_R else 'configuration'
        if oid in GENERIC:role='excluded_generic'
        if oid==472:role='collective_heading'
        if oid in POST:role='post_sansi_context'
        # Rank and nature only come from the focal office's entry, never a neighbour's title.
        own=[e for e in eids if all_entries[e]['title']==r['office']]
        if oid in (492,493,494,495,496):own=[1038]
        if oid in (498,499,500,501,502):own=[1039]
        if oid==465:own=[1032,1029]
        if oid in (433,434):own=[989 if oid==433 else 991,990]
        if oid in (470,471):own=[1026]
        rank=dict(kind='unknown',grade=None,label='未载固定品秩',qualification=[],precedence=[],evidence=[])
        nature=dict(label='未明确标注',kind='unknown',evidence=[])
        for e in own:
            en=all_entries[e];text=en['text'] or ''
            for f,v in en['fields'].items():
                if '品位' in f and isinstance(v,str) and '参'!=v.strip():
                    rank['evidence'].append(quote(e,f))
                    rank['qualification'].append(v)
                    if '本官' in v or '本院' in v:rank.update(kind='personal_rank',label='随所带本官阶；无固定品数')
                    elif any(w in v for w in ('位在','位次','之上','之下','高于','低于')):rank.update(kind='precedence',label='仅载序位／任职资格')
                    else:rank.update(kind='qualification',label='仅载任职资格')
                    if any(w in v for w in ('位在','位次','之上','之下','高于','低于')):rank['precedence'].append(v)
            # Several OCR entries left 品位/qualification in text rather than fields.
            inline=[v.strip() for v in re.split('[。；]',text) if any(w in v for w in ('官品视','位于','位次于','位在','由京','由文臣','由供奉','以京官','以朝官'))]
            if inline:
                rank['evidence'].append(quote(e));rank['qualification']+=inline
                if any('本官' in v for v in inline):rank.update(kind='personal_rank',label='随所带本官阶；无固定品数')
                elif rank['kind']=='unknown':rank.update(kind='qualification',label='仅载序位／任职资格')
                rank['precedence'] += [v for v in inline if any(w in v for w in ('位于','位次于','位在'))]
            if any(w in text[:35] for w in ('差遣名','差遣官','差遗名')):nature=dict(label='差遣',kind='assignment',evidence=[quote(e)])
            elif text.startswith('职事官'):nature=dict(label='职事官',kind='functional_office',evidence=[quote(e)])
            elif text.startswith('兼官'):nature=dict(label='兼官',kind='concurrent',evidence=[quote(e)])
        if population(oid)!='official':nature=dict(kind=population(oid),label={'clerk':'吏职／公人','service':'衙职／役使','worker':'工匠／杂役'}[population(oid)],evidence=rr)
        if oid in (624,6965):rank=dict(kind='unranked',grade=None,label='无品武阶／衙职',qualification=[],precedence=[],evidence=[quote(5008)])
        conf=dict(id=f'C-R{rid}',office_row_id=key,source_office_id=oid,source_relationship_ids=[rid],origin='database_relation_audited',
            role=role,label=r['office'],quota=qv,period=dict(label=period[0],display_year=period[1],shape=period[2],continuous=False,
            calendar='原纪年／旧历月日；公元年仅作年级定位',evidence=rr),
            rank=rank,nature=nature,appointment_mode='权摄／补缺' if oid in MODES else '兼领' if rid in CONCURRENT_R else '未另限定',
            office_history_evidence=[qid for qid in rr if next(q for q in evidence if q['id']==qid)['field'] in ('职源','沿革','职源与沿革','text')],
            evidence=rr,decision=note,render='annotation' if role!='configuration' else 'undated_configuration' if period[1] is None else 'dated_configuration',
            additive=False)
        configs.append(conf);row['configuration_ids'].append(conf['id'])
        audits.append(dict(id=f'A-R{rid}',raw_relationship_id=rid,office_row_id=key,configuration_ids=[conf['id']],
            decision=note,raw_quota=r['staff_quota'],quota_action='保留未载' if r['staff_quota'] is None and qv['value'] is None else
            '撤去无数字依据的确定员额' if r['staff_quota'] is not None and qv['kind']=='unknown' else '按原文核定数值与口径',evidence=rr))

    # Source-derived records are additions in this dossier, NOT writes to Entities or Relationships.
    def add(key,title,parent,pop,eid,field,fragment,value=None,period='时期未明',year=None,note='',role='configuration',related=(),nature=None):
        qr=quote(eid,field,fragment);context_q=quote(eid,field);row=ensure_row(key,title,parent,pop,scope='source_supplement')
        cid=f'C-S{sum(x["origin"]=="source_supplement" for x in configs)+1:03}'
        conf=dict(id=cid,office_row_id=key,source_office_id=None,source_relationship_ids=[],origin='source_supplement',role=role,label=title,
            quota=quantity(value,ref=qr),period=dict(label=period,display_year=year,shape='attestation' if year else 'undated',continuous=False,evidence=[context_q],calendar='原纪年／旧历月日'),
            rank=dict(kind='unknown',grade=None,label='未载固定品秩',qualification=[],precedence=[],evidence=[]),
            nature=dict(kind=pop if pop!='official' else 'unknown',label=nature or {'official':'未明确标注','clerk':'吏职／公人','service':'衙职／役使','worker':'工匠／杂役'}[pop],evidence=[qr]),
            appointment_mode='兼领' if role=='concurrent_duty' else '未另限定',office_history_evidence=[context_q],evidence=list(dict.fromkeys([qr,context_q])),decision=note,
            render='annotation' if role!='configuration' else 'dated_configuration' if year else 'undated_configuration',related_rows=list(related),additive=False)
        configs.append(conf);row['configuration_ids'].append(cid);row['evidence'].append(qr);row['notes'].append(note)
        return conf

    # Quota changes omitted from the original staffing edges.
    for value,year,word in [(2,994,'二人'),(3,1014,'三人')]:
        cf=add('O-408-465','三司度支判官','度支','official',1029,'编制',word,value,
            f'{year}年；编制依#1032明示参盐铁判官',year,'交叉参照补证，非按同级机构类推。')
        cf['evidence'] += [quote(1032,'编制与品位')];cf['quota']['evidence'] += [quote(1032,'编制与品位')]
        cf['rank']=next(x['rank'] for x in configs if x['id']=='C-R759')
        cf['nature']=next(x['nature'] for x in configs if x['id']=='C-R759')
    add('O-551-556','勾覆官','三司都勾院','clerk',1078,'编制','于八年减去勾覆官二员只存一员',1,'熙宁八年（1075）',1075,'补入3→1；复置都勾院为1074，减员在次年。')
    occasional=add('O-406-429','三司使','三司','official',985,'品位','编置一人。偶置二人。淳化四年十月曾置使二员，于次年十二月罢',None,'编制通述；993年另有二使记载',None,'偶置二人与常置一人分开；993二使身份与左右计关系待核。',role='qualified_quota')
    occasional['quota'].update(kind='occasional',value=1,min=1,max=2,label='通常1；偶置2；非同时三员')
    # Supplemental events preserve interruption and appointment mode without invented zero quotas.
    for oid,parent,eid,field,fragment,label,year in [
        (464,'盐铁',1029,'编制',None,'979不置部判官；993改道判官；断档保留',979),
        (453,'盐铁',1011,'职源与沿革',None,'992复置—993十月罢；早期员额未明',992),
        (454,'度支',1011,'职源与沿革',None,'992复置—993十月罢；沿革依本职参盐铁',992),
        (455,'户部',1011,'职源与沿革',None,'992复置—993十月罢；沿革依本职参盐铁',992),
        (592,'三司',1112,'text',None,'罢院后置推勘官；1066罢、1069九月复',1066),
        (601,'三司',1113,'职源与沿革',None,'至和间（1054—1056）罢；1069九月复',None),
        (564,'三司开拆司',1085,'职源与沿革',None,'1075曾罢司，十二月十二日复置',1075),
    ]:
        sid=next(r['sid'] for r in raw if r['oid']==oid)
        add(row_key(sid,oid),entities[oid]['title'],parent,'official',eid,field,fragment,period=label,year=year,
            note='只标官职／机构变动事实，不将未置、罢、罕置统一替换成数字0。',role='history_event')
    add('O-406-592','管勾三司推勘官','三司','official',1112,'text','罢推勘院后，三司置推勘官一员',1,'推勘院罢后；起日未明，至1066罢',note='恢复前的一员配置独立保存，不补罢院精确日。')
    for sid,name,entry in [(413,'主辖支收司',1094),(414,'拘收司',1095),(416,'三司都凭由司',1102)]:
        add(f'S-DUTY-{sid}','判都磨勘司官兼领' if sid!=416 else '都理欠司主判官兼领',name,'official',entry,'编制',None,
            note='机构同名记录对照：兼领事务不新增独立员额。',role='concurrent_duty',related=['O-412-559' if sid!=416 else 'O-415-577'])
    for sid,parent in [(3116,'大通门水磨务'),(3844,'东西退材场')]:
        e,f=(2901,'编制') if sid==3116 else (3296,'职源与沿革')
        add('O-3116-658' if sid==3116 else 'O-3844-3846','监官',parent,'official',e,f,None,
            period='1009年改由西内染院官兼领' if sid==3116 else '1006年省监官，事材场官兼领',year=1009 if sid==3116 else 1006,
            note='改由他官兼领，不能表示机构废除；不自动生成0名额。',role='concurrent_duty')
    # Collective records: keep totals once and point to member rows.
    add('S-JOINT-SERVICE','大将、军将合额','三司衙职','service',1133,'text','熙宁七年三月九日，诏大将、军将以一千五百人为额',
        'joint_1500','熙宁七年（1074）三月九日',1074,'合额只能画一次，各职分配未知。',related=['O-406-623','O-406-624'])
    add('S-JOINT-TUI','三司推官合计','盐铁／度支／户部','official',1038,'编制','三司推官总数为五人',
        'joint_5','978年增两案后',978,'总数是部推官3+两案推官2的汇总，不是另五人。',related=['O-407-492','O-408-493','O-409-494','O-409-495','O-407-496'])
    add('S-JOINT-XUN','三司巡官三名额','盐铁／度支／户部','official',1039,'编制',None,
        'joint_3','太平兴国间',None,'三名额与部称、案称互相对应，不能将五个实体名累加。',related=['O-407-501','O-408-499','O-409-502'])
    add('S-JOINT-993','三司判官六员／推官三员安排','三司','official',1069,'text',None,
        period='993年五月',year=993,note='原文所载阶段性整体安排，与十月改制区分；不拆成每部各六员。',role='history_event')
    # Missing office types and appointment variants, explicitly scoped.
    add('S-RARE-PANGUAN','三司判官（正式官名用法）','三司','official',1023,'职源与沿革','三司分三部之前，有三司判官之名，但罕置',
        period='983年分三部之前',note='罕置非0；另有三部判官通称用法，不能全局合并。')
    for sid,e in [(408,1006),(409,1007)]:
        add(f'S-ZHUBU-{sid}','主簿',entities[sid]['title'],'official',e,'编制','主簿（罕置）',note='补入原始编制边遗漏的罕置官职，人数与具体年月未载。')
    for name,key,e,f,frag,related in [
        ('同勾当三司公事','O-411-557',1076,'编制','资浅者称同勾当三司公事',['O-411-557']),
        ('同提点三司都勾院公事','O-551-558',1078,'编制','资浅者或称同提点三司都勾院公事',['O-551-558']),
        ('管勾都理欠司','O-415-577',1098,'编制','或称管勾官',['O-415-577']),
    ]:add(key,name,'对应主职','official',e,f,frag,note='资序／任用称谓，挂到对应主职，不增一行独立名额。',role='appointment_mode',related=related)
    # Ten named offices; original source's title and quoted variants differ, do not silently rename.
    for name in ['河南','河北','河东','关西','剑南','淮南','江南东','江南西','两浙','广南']:
        add('S-DAO-'+name,name+'道判官','左、右计司（具体分配未全载）','official',1027,'text','十道判官分别为：河南、河北、河东、关西、剑南、淮南、江南东、江南西、两浙、广南道判官',
            period='993年十月16日—994年十二月24日',year=993,note='补入十道职位成员；“各置”不补各一员，引用另见河南东／西，名称对应待核。')
    # Source-derived clerical/workforce quotas: never counted as officials or added to their own totals.
    for key,title,parent,e,f,frag,value,period,year in [
        ('SS','三司吏额','三司',978,'编制','景德元年裁定897人',897,'景德元年（1004）裁定',1004),
        ('SS-EARLY','三司吏额通述','三司',978,'编制','三司吏额一千多人','over_1000','未定年通述',None),
        ('SALT','盐铁吏人','盐铁',1005,'编制','156人',156,'景德元年（1004）定',1004),
        ('DU','度支吏人','度支',1006,'编制','182人',182,'景德元年（1004）后',1004),
        ('HU','户部吏人','户部',1007,'编制','217人',217,'景德元年（1004）',1004),
        ('GOU','三部勾院吏额','三部勾院',978,'编制','三部勾院一百人','joint_100','景德元年（1004）定额列举',1004),
        ('MOKAN','都磨勘司吏额','都磨勘司',978,'编制','都磨勘司三十四人',34,'景德元年（1004）定额列举',1004),
        ('ZHISHOU','主辖支收司吏额','主辖支收司',978,'编制','都主辖支收司二十三人',23,'景德元年（1004）定额列举',1004),
        ('JUSHOU','拘收司吏额','拘收司',978,'编制','拘收司四十人',40,'景德元年（1004）定额列举',1004),
        ('PINGYOU','都由司吏额','原文作“都由司”',978,'编制','都由司四十九人',49,'景德元年（1004）定额列举',1004),
        ('LIQIAN','都理欠司吏额','都理欠司',978,'编制','都理欠司四十六人',46,'景德元年（1004）定额列举',1004),
        ('KAICHAI','开拆司吏额','开拆司',978,'编制','开拆司五十人',50,'景德元年（1004）定额列举',1004),
        ('YUBAO','承受御宝凭由司吏额','承受御宝凭由司',1106,'编制','吏额六人',6,'定额适用时期未载',None),
        ('ZHANG','提举帐勾磨勘司吏额','提举帐勾磨勘司',1125,'编制','六百余人','over_600','1072—1080机构时期；吏额起日未载',None),
    ]:
        add('S-CLERK-'+key,title,parent,'clerk',e,f,frag,value,period,year,'总额与分项分开；原文只列部分子司，不能把列举数硬凑成897或将总分相加。')
    for sid,name,value,frag in [(3711,'南作坊',3741,'南作坊兵校及匠三千七百四十一人'),(3712,'北作坊',4190,'北作坊兵校及匠四千一百九十人')]:
        add(f'S-MONITOR-{sid}','监官',name,'official',3259,'编制','官额有监官',note='补入无编制边的官额；数目未载。')
        add(f'S-WORK-{sid}','兵校及匠',name,'worker',3259,'编制',frag,value,note='兵校与工匠合并口径，不能标成纯工匠人数；不能前移1070改名后的名称。')
    add('S-GARDEN-SUPERVISOR','提举官','四园苑','official',2916,'text','四园苑近已选差官提举，更不隶三司',
        note='转出三司语境的提举官，人数和年月未载；不倒推三司时期各园均设同一官额。',role='post_sansi_context')
    # Left treasury's long mixed-period entry: preserve the rest as contextual facts.
    for key,title,frag,val,period in [
        ('DOOR','门官','门官二',2,'未定年；东西库称谓始于1116，三司期适用未证'),
        ('DET6','拘押官','拘押官六员',6,'嘉定三年以前某期，起日未载'),
        ('DET2','拘押官','嘉定三年四月定为二员',2,'嘉定三年（1210）四月；三司期之外'),
    ]:
        add('S-TREASURY-'+key,title,'左藏库','official',2957,'编制',frag,val,period,note='纳入背景证据，不能投到三司时期时间轴。',role='post_sansi_context')
    add('S-TREASURY-1131','左藏东西库吏役配置原表','左藏库','clerk',2957,'编制','以绍兴元年为例：'+all_entries[2957]['fields']['编制'].split('以绍兴元年为例：')[1],
        period='绍兴元年（1131）',year=1131,note='保留完整原表，各一与共数不同；属于三司期外，不拆为三司官员配置。',role='post_sansi_context')
    add('S-LIANG-NANSONG','诸军、诸司粮料院官额','南宋粮料院','official',3033,'编制','③南宋时为诸军、诸司粮料院，共二院，初设监官，后设干办粮料院公事官，各二员，三员在临安，一员分差建康诸司、诸军粮料院',
        period='南宋',note='各院二员，共四员；临安3与建康1是地域分配，不能另加4。不进入三司期。',role='post_sansi_context')

    # Full bounded source scan: all 三司门 entries + all audited L2 sources + sources for staffing edges.
    section_ids=set(range(978,1137))
    l2_entries=json.loads((HERE.parent/'sansi-second-layer/source-entries.json').read_text())
    for e in l2_entries:used[e['id']]=all_entries[e['id']]
    for eid in section_ids:used[eid]=all_entries[eid]
    source_audits=[]
    for eid,e in sorted(used.items()):
        cfids=[cf['id'] for cf in configs if any(next(q for q in evidence if q['id']==qid)['entry_id']==eid for qid in cf['evidence'])]
        source_audits.append(dict(entry_id=eid,title=e['title'],page=e['page'],configuration_ids=cfids,
            disposition='已关联配置或判读' if cfids else '名称／制度背景／第二层事实；完整原文保留，不生成无依据官职或员额'))
    # Every seed, including institutions with no outgoing staffing evidence, remains visible in coverage.
    inst_audits=[]
    for sid in sorted(seeds):
        rids=[r['id'] for r in raw if r['sid']==sid]
        inst_audits.append(dict(entity_id=sid,title=entities[sid]['title'],raw_relationship_ids=rids,
            status='已有原始编制关系，逐条判读' if rids else '本轮未发现出向编制边；不代表没有官职',
            second_layer_audit=next((a['id'] for a in l2['audits']+l2['supplemented_members'] if a['source_entity_id']==sid),None)))
    for row in offices.values():
        for f in ('source_office_ids','source_relationship_ids','evidence','notes'):row[f]=list(dict.fromkeys(row[f]))
        row['row_kind']='aggregate' if row['id'].startswith(('S-JOINT','S-CLERK')) else 'office_or_staff_role'
        row['second_layer_context']=next((a for a in l2['audits']+l2['supplemented_members'] if a['source_entity_id']==row['parent_entity_id']),None)
    coverage=[]
    for tp,oids,label in [(1207,[592],'1069复推勘官'),(1211,[601],'1041置勾当公事'),(15149,[624,6965],'大将衙职与粮料院任用变更')]:
        coverage.append(dict(raw_timepoint_id=tp,label=label,configuration_ids=[cf['id'] for cf in configs if cf['source_office_id'] in oids]))
    issues=[
      ('identity','判三司事与同判三司事','两条置罢与二人时称同判的通述需并读，不能证明任何日期可简单相加。',[993,994]),
      ('period','三部分治与统一三司','983—1003间子司、部官的“三司”可能是统称；子司编制不能都贴到统一三司。',[978,1004,1011]),
      ('quota','三部凭由司原库3员','“各置主判官”没有各一的数值证据，确定3员撤回；三职位不等于三人。',[1103,1104]),
      ('double_count','三司勾覆与各勾院勾覆','是否同一组名额未明确，分别保留证据并禁止汇总。',[1070,1072,1074,1136]),
      ('dates','左右计判官结束差一日','官职条十二月25，上级机构24，保留原文差异。',[982,1026]),
      ('dates','马步军专勾司合并年','淳化五年与括注995相冲突，未改辞典原文。',[1123,1124]),
      ('period','左藏库混合年代','4→5与东西库分配、南宋吏表不视为同一时点事实。',[2957]),
      ('quota','1004三司吏额总分','897与三部及所列子司分项不能强制配平，列举并非完整分解。',[978,1005,1006,1007]),
      ('names','十道判官名目','十道列表河南、河北与引用中河南东、西的对应待核，具体左右计分配未全载。',[1027]),
      ('context','旧四员的适用区间','1023分司时旧四员不证明1007合司起一直四员。',[3287,3288]),
      ('sources','原文转引与OCR','本轮核对辞典正文及字段，未直接校勘所引古籍；保留差遗、都由司等字样。',[978,1125]),
    ]
    unresolved=[dict(id=f'U{i+1:02}',type=t,title=title,decision=note,evidence=refs(es)) for i,(t,title,note,es) in enumerate(issues)]
    after={str(p.relative_to(ROOT)):digest(p) for p in (DB,DICT)};assert before==after
    counts=dict(seed_institutions=len(seeds),initial_relationships=len(initial),supplemental_relationships=len(raw)-len(initial),
        raw_relationships=len(raw),raw_offices=len({r['oid'] for r in raw}),office_rows=len(offices),configurations=len(configs),
        source_supplements=sum(cf['origin']=='source_supplement' for cf in configs),sources=len(used),evidence=len(evidence),
        undated_configurations=sum(cf['period']['display_year'] is None for cf in configs),unresolved=len(unresolved),
        rows_by_population=dict(Counter(row['population'] for row in offices.values())))
    data=dict(schema_version='1.0',status='bounded_curation_complete_with_explicit_uncertainty',focus='三司第三层：官职与编制配置',
        scope=dict(description='第二层81个机构种子出向编制关系 + 辞典三司门978—1136全文反查 + 所涉机构专条；不声称穷尽全国官制与任职者。',
            excluded='州府通用官职、三司罢废后配置保留作背景，不投入三司主轴。无边、无员额不等于历史不存在。'),
        counts=counts,office_rows=list(offices.values()),configurations=configs,audits=audits,institution_coverage=inst_audits,
        source_coverage=source_audits,original_record_coverage=coverage,unresolved=unresolved,evidence=evidence,
        rendering_contract=dict(row='机构语境下的职位／名额行；权摄挂在主职行；共享吏职按机构分行',
            quota='柱高只编码有数字依据的员额，未知显示问号而不是零。合额、范围、各一、余数需文字与形状共同标识。',
            time='官职置废与配置定年分开。display_year仅作定位；after保留“后”，所有continuous=false，不自动接成长段。',
            attributes='品秩、资格、序位、官职性质随同一配置保存；本官阶不换算职位固定九品。',
            summation='全部additive=false：未完成同时性及名额去重证明前，不提供机构总人数。',
            original_database='不改原始数据库。每条编制边均可返回原值、两端原时间、引用和BuildRecords。'),
        provenance=dict(source_hashes=before,source_hashes_after=after,databases_unchanged=True,method='人工案例规则 + 原文逐字片段验证；无自动历史推断',baseline_commit='7393313'))
    c.close();s.close()
    dump(HERE/'data.json',data);dump(HERE/'raw-records.json',raw);dump(HERE/'source-entries.json',[used[k] for k in sorted(used)])
    out=io.StringIO();w=csv.writer(out,lineterminator="\n");w.writerow(['配置ID','官職行','所屬','職名','人員類型','處理','配置時期','員額類型','員額','品秩','性質','判讀','證據'])
    for cf in configs:
        row=offices[cf['office_row_id']];w.writerow([cf['id'],row['id'],row['parent'],cf['label'],row['population'],cf['role'],cf['period']['label'],cf['quota']['kind'],cf['quota']['label'],cf['rank']['label'],cf['nature']['label'],cf['decision'],' '.join(cf['evidence'])])
    (HERE/'review.csv').write_text('\ufeff'+out.getvalue())
    md=['# 三司第三层逐项对照','',data['scope']['description'],'',f'覆盖 {len(raw)} 条原始编制关系。行数和配置条数不是官员人数。','']
    for row in offices.values():
        md+=['## '+row['parent']+' · '+row['title'],'']
        for cf in configs:
            if cf['office_row_id']==row['id']:md += [f'- **{cf["id"]}** {cf["period"]["label"]}｜{cf["quota"]["label"]}｜{cf["rank"]["label"]}｜{cf["nature"]["label"]}。{cf["decision"]} 证据：'+','.join(cf['evidence'])]
        md+=['']
    (HERE/'review.md').write_text('\n'.join(md).rstrip()+'\n')
    print(json.dumps(counts,ensure_ascii=False,indent=2))

if __name__=='__main__':main()
