"""Build a read-only, bounded source dossier for the fourth timeline layer."""
from collections import Counter
from pathlib import Path
import csv
import hashlib
import json
import sqlite3

from rules import TOPICS, STATEMENTS, CROSS_REFS, EVENTS, CANDIDATES, UNRESOLVED, ASSIGNMENTS, tm

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
DB = ROOT / 'data/database/song_bureaucracy_entries_ch1t12.db'
DICT = ROOT / 'data/database/song_bureaucracy_dictionary_ch1t12.db'


def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def dump(name, value):
    (HERE / name).write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n')


def connect(p):
    c = sqlite3.connect(p.as_uri() + '?mode=ro', uri=True)
    c.row_factory = sqlite3.Row
    return c


def main():
    before = {str(p.relative_to(ROOT)): digest(p) for p in (DB, DICT)}
    dependencies = [HERE.parent/'sansi-third-layer/source-entries.json',
                    HERE.parent/'sansi-second-layer/source-entries.json',
                    HERE.parent/'record-comparison/comparison-data.json',
                    HERE/'rules.py', HERE/'build.py']
    dependency_hashes = {str(p.relative_to(ROOT)): digest(p) for p in dependencies}
    c, s = connect(DB), connect(DICT)
    entries = {r['id']: dict(r) for r in s.execute('select * from chapter1t12')}
    for e in entries.values():
        e['fields'] = json.loads(e['fields'] or '{}')
    entities = [dict(r) for r in c.execute('select * from Entities')]
    title_index = {}
    for entity in entities:
        title_index.setdefault(entity['title'], []).append(entity)

    # Explicitly bounded source set: retain the earlier layers' source perimeter,
    # then inspect the three recipient articles needed for transfer evidence.
    seed_ids = set(range(978, 1137)) | {1757, 3248, 3302}
    for path in dependencies[:2]:
        seed_ids.update(e['id'] for e in json.loads(path.read_text()))
    seed_ids.update(x[0] for x in STATEMENTS)
    seed_ids.update(x[1] for x in CANDIDATES)
    for event in EVENTS:
        seed_ids.update(i for i, _ in event['refs'])
    sources = [entries[i] for i in sorted(seed_ids)]
    evidence, evidence_index = [], {}

    def quote(eid, field):
        e = entries[eid]
        value = e['text'] if field == 'text' else e['fields'].get(field)
        assert isinstance(value, str) and value.strip(), (eid, field)
        key = (eid, field)
        if key not in evidence_index:
            qid = f'Q4-{eid}-{len(evidence_index)+1:03}'
            evidence_index[key] = qid
            evidence.append(dict(id=qid, entry_id=eid, title=e['title'], page=e['page'],
                                 field=field, quotation=value, start=0, end=len(value),
                                 verification='exact_substring_in_current_dictionary',
                                 source_level='辞典正文及其转引；未另核古籍原本'))
        return evidence_index[key]

    def actor(label):
        matches = title_index.get(label, [])
        # A label may name a historical role or a collective without a unique DB
        # entity. Name-only actors are allowed; no database entity is invented.
        return dict(label=label, entity_candidates=matches,
                    entity_id=matches[0]['id'] if len(matches) == 1 else None,
                    resolution='exact_unique_title' if len(matches) == 1 else 'name_only_or_ambiguous',
                    source_entry_ids=[e['id'] for e in sources if e['title'] == label])

    statements = []
    for eid, field, topic, summary, scope in STATEMENTS:
        qid = quote(eid, field)
        statements.append(dict(id=f'S4-{eid}', entry_id=eid, actor=actor(entries[eid]['title']),
                               topic=topic, summary=summary, scope=scope,
                               kind='responsibility_statement',
                               time=tm('职责通述或混合时期；具体限定保留于原文'),
                               evidence=[qid], render='statement_only',
                               is_change=False, continuous=False,
                               note='摘要是人工概括；不得把整段通述套用到机构全部存续期。'))
    cross_refs = []
    for eid, target in CROSS_REFS.items():
        e = entries[eid]
        field = next(k for k, v in e['fields'].items()
                     if '职掌' in k and isinstance(v, str) and '参' in v)
        target_field = '职掌'
        cross_refs.append(dict(id=f'X4-{eid}', entry_id=eid, target_entry_id=target,
                               actor=actor(e['title']),
                               evidence=[quote(eid, field), quote(target, target_field)],
                               is_change=False, render='cross_reference_note',
                               note='源文明确参见职掌；保留本条主体，不合并不同机构身份、不复制目标全部时间。'))

    events = []
    for rule in EVENTS:
        event = {k: v for k, v in rule.items() if k not in ('refs', 'actors')}
        event['actors'] = [actor(label) for label in rule['actors']]
        event['evidence'] = [quote(i, f) for i, f in rule['refs']]
        event['source_entry_ids'] = list(dict.fromkeys(i for i, _ in rule['refs']))
        event['assignments'] = {
            phase: [dict(actor=actor(label), duty=duty, evidence=event['evidence'],
                         basis=event['basis'], continuous=False)
                    for label, duty in ASSIGNMENTS[event['id']][index]]
            for index, phase in enumerate(('before', 'after'))
        }
        event['unknown_before_assignee'] = not event['assignments']['before']
        # Participants include evidence-named assignees even when the raw DB has
        # no corresponding entity; never omit a former holder from comparison.
        labels = list(dict.fromkeys(rule['actors'] + [a['actor']['label']
                            for phase in event['assignments'].values() for a in phase]))
        event['actors'] = [actor(label) for label in labels]
        event['is_change'] = True
        event['continuous'] = False
        event['focal_effect'] = ('aggregate_transfer' if event['scope'] == 'focal'
                                 else 'local_allocation_only')
        event['transfer'] = None
        event['render_permissions'] = dict(
            change_marker=event['time']['display_year'] is not None,
            before_after_comparison=True,
            directed_arrow=event['kind'] == 'transfer',
            continuous_duty_segment=False,
            temporal_bracket=event['time']['end'] is not None)
        if event['kind'] == 'transfer':
            event['transfer'] = dict(from_actor=event['actors'][0], to_actor=event['actors'][1],
                                     duty_scope=event['label'],
                                     transfers_all_source_duties=False,
                                     basis=event['basis'])
        event['linked_first_layer_event'] = {
            'D993-REGIONS': 'SS-993-RENAME', 'D1003-AUTHORITY': 'SS-1003-REUNITE',
            'D1082-FINANCE': 'SS-1082-END',
        }.get(event['id'])
        events.append(event)

    candidates = []
    for ident, eid, field, disposition, reason, linked in CANDIDATES:
        candidates.append(dict(id=ident, entry_id=eid, title=entries[eid]['title'],
                               disposition=disposition, decision=reason,
                               related_event_id=linked, evidence=[quote(eid, field)],
                               is_change=False, render='review_annotation'))

    source_coverage = []
    units = []
    for e in sources:
        sid = e['id']
        linked = ([x['id'] for x in statements + cross_refs + candidates if x['entry_id'] == sid]
                  + [x['id'] for x in events if sid in x['source_entry_ids']])
        source_coverage.append(dict(entry_id=sid, title=e['title'], record_ids=linked,
                                    disposition='linked_to_reviewed_records' if linked else 'source_context_only',
                                    note=('原文与审查记录可对照' if linked else
                                          '保留在范围索引；名称、编制、背景或未单独选出的叙述，不自动生成职责变化。'),
                                    scope_origin='sansi_dictionary_section' if 978 <= sid <= 1136 else 'cross_reference_or_related_source'))
        # Search index only. A keyword match is never a confirmed duty assertion.
        for field, value in [('text', e['text']), *e['fields'].items()]:
            if field.startswith('_') or not isinstance(value, str) or not value.strip():
                continue
            units.append(dict(id=f'UNIT-{sid}-{len(units)+1}', entry_id=sid, field=field,
                              text=value, reviewed_evidence_id=evidence_index.get((sid, field)),
                              search_hint=any(w in field + value for w in ('职掌', '职能', '掌', '领', '移交')),
                              status='reviewed_source_unit' if (sid, field) in evidence_index else 'context_index_only'))

    old_case = next(x for x in json.loads(dependencies[2].read_text())['cases'] if x['id'] == 'E406')
    raw_points = []
    for old in old_case['records']:
        current = dict(c.execute('select * from Timepoints where id=?', (old['id'],)).fetchone())
        assert all(current[k] == old[k] for k in ('id', 'entity_id', 'time', 'event')), old['id']
        current['citations'] = [dict(x) for x in c.execute(
            "select * from Citations where target_table='Timepoints' and target_id=?", (old['id'],))]
        current['previous_disposition'] = old['destinations']
        current['previous_reason'] = old['reason']
        raw_points.append(current)
    relation = dict(c.execute('select * from Relationships where id=2214').fetchone())
    relation['citations'] = [dict(x) for x in c.execute(
        "select * from Citations where target_table='Relationships' and target_id=2214")]

    legacy_links = {
        788: ['S4-978'], 793: ['D1082-FINANCE'], 2741: ['D1082-FINANCE'],
        791: ['D993-REGIONS'], 806: ['D993-REGIONS'], 825: ['D993-REGIONS'],
        792: ['D1003-AUTHORITY'], 797: ['D1003-AUTHORITY'], 801: ['D1003-AUTHORITY'], 805: ['D1003-AUTHORITY'],
        1194: ['D1019-IMPERIAL-VOUCHERS'], 1196: ['D1051-RIVER-OFFICE'],
        1252: ['D1072-OLD-ACCOUNTS'], 1253: ['N1080'], 1263: ['S4-1130'],
        1202: ['S4-1110'], 1207: ['N1066'], 1211: ['N1054'], 15149: ['N973'],
    }
    coverage = [dict(raw_timepoint_id=r['id'], previous_disposition=r['previous_disposition'],
                     record_ids=legacy_links.get(r['id'], []),
                     disposition='fourth_layer_reference' if r['id'] in legacy_links else 'retain_previous_layer',
                     note='跨层引用同一史实不增加独立改革计数；未列职责内容的设置、改名、隶属不自动转成职责变化。')
                for r in raw_points]
    unresolved = [dict(id=i, title=t, decision=d, source_entry_ids=ids)
                  for i, t, d, ids in UNRESOLVED]
    after = {str(p.relative_to(ROOT)): digest(p) for p in (DB, DICT)}
    assert before == after
    counts = dict(source_entries=len(sources), dictionary_section_entries=159,
                  responsibility_statements=len(statements), explicit_cross_references=len(cross_refs),
                  changes=len(events), dated_changes=sum(e['time']['display_year'] is not None for e in events),
                  undated_changes=sum(e['time']['display_year'] is None for e in events),
                  directed_transfers=sum(e['kind'] == 'transfer' for e in events),
                  reviewed_non_events=len(candidates), evidence=len(evidence),
                  source_units=len(units), original_comparison_timepoints=len(raw_points),
                  unresolved=len(unresolved), events_by_scope=dict(Counter(e['scope'] for e in events)))
    data = dict(schema_version='1.0', focus='三司第四层：职责与分工变化',
                status='bounded_dossier_with_explicit_uncertainty',
                scope=dict(description='三司门978—1136及第二、第三层相关原文范围，补户部、军器监、都水监接收端证据。',
                           completeness='范围索引完整；显式列出的职责断言与候选已审核。不是全国官制或全部原文逐句职责抽取。',
                           legacy_figma='旧Figma第四带15项未单独导出复原；不能把其UI计数当作本次变化数。'),
                topics=[dict(id=k, label=v, analytical_group=True, historical_entity=False) for k, v in TOPICS.items()],
                responsibility_statements=statements, cross_references=cross_refs, changes=events,
                candidate_review=candidates, source_coverage=source_coverage,
                original_record_coverage=coverage, unresolved=unresolved, evidence=evidence, counts=counts,
                rendering_contract=dict(
                    row='按具体职责事项组织，同一职责的承担者附在记录上；topic只是分析分组，不是机构。',
                    time='使用display_year作年级定位，原纪年月日、前后、范围与条件保留；所有continuous=false。',
                    distinction='职责通述不画变化点；有变动词及前后安排才进入changes。新承办单位不等于新业务出现。',
                    scope='主轴区分三司整体、内部、下属机构、官职层级；下属内部改掌不自动改变三司总体职责。',
                    transfer='仅transfer含明确from/to；qualified_transfer须显示互见推定。不得推断全部旧职掌转移。',
                    lifecycle='改名、合分、隶属、员额、品位和任职类别变化不自动生成职责变化。',
                    counting='变化数是本范围的整理条数，不是史实改革总数；同一改革多主体证据归一条，跨层不重复计数。',
                    unresolved='未定年放轴外；待核条目不补连续职责段；没有职责数量总和。'),
                provenance=dict(source_hashes=before, source_hashes_after=after, databases_unchanged=True,
                                dependency_hashes=dependency_hashes, baseline_commit='86d7faabe177f6a1171ccb8c41defdb195c647ab',
                                method='人工显式案例规则；逐字核对当前辞典；不修改源库',
                                source_level='辞典正文与转引，未另核古籍原本'))
    dump('data.json', data)
    dump('source-entries.json', sources)
    dump('source-units.json', units)
    dump('raw-records.json', dict(timepoints=raw_points, relationships=[relation],
                                 note='原比较程序三司案例的全部时间点与1082关系；不是旧Figma15项的等量复刻。'))
    rows = []
    for event in sorted(events, key=lambda x: (x['time']['display_year'] is None,
                                               x['time']['display_year'] or 9999,
                                               (x['time']['calendar'] or [None, None])[1] or 0)):
        rows.append(dict(id=event['id'], category='职责变化', topic=TOPICS[event['topic']],
                         title=event['label'], time=event['time']['label'], before=event['before'],
                         after=event['after'], scope=event['scope'], render=event['render'],
                         basis=event['basis'], decision=event['note'], evidence=','.join(event['evidence'])))
    for stmt in statements:
        rows.append(dict(id=stmt['id'], category='职责记载', topic=TOPICS[stmt['topic']],
                         title=stmt['actor']['label'], time=stmt['time']['label'], before='',
                         after=stmt['summary'], scope=stmt['scope'], render=stmt['render'],
                         basis='explicit_source_statement', decision=stmt['note'], evidence=','.join(stmt['evidence'])))
    for x in cross_refs:
        rows.append(dict(id=x['id'], category='职掌互见', topic='', title=x['actor']['label'],
                         time='不补时间', before='', after=entries[x['target_entry_id']]['title'],
                         scope='cross_reference', render=x['render'], basis='explicit_reference',
                         decision=x['note'], evidence=','.join(x['evidence'])))
    for x in candidates:
        rows.append(dict(id=x['id'], category='不直接画变化点', topic='', title=x['title'], time='见原文',
                         before='', after='', scope=x['disposition'], render=x['render'], basis='manual_review',
                         decision=x['decision'], evidence=','.join(x['evidence'])))
    with (HERE/'review.csv').open('w', newline='') as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]), lineterminator='\n')
        w.writeheader()
        w.writerows(rows)
    text = ['# 三司第四层逐项审查', '',
            '日期为历史纪年。职责记载、局部分工、三司整体职权和跨层背景分开；不可直接累加条数作为改革总数。', '',
            '## 职责与分工变化', '']
    for r in rows:
        text += [f"### {r['id']} · {r['title']}（{r['category']}）", '',
                 f"- 时间：{r['time']}；范围：{r['scope']}；绘图：`{r['render']}`。",
                 f"- 前态：{r['before'] or '本项不主张前态'}。",
                 f"- 后态／内容：{r['after'] or '不生成变化断言'}。",
                 f"- 判断：{r['decision']}",
                 '- 依据：' + '、'.join(f'[{q}](evidence.md#{q.lower()})' for q in r['evidence'].split(',')) + '。', '']
    (HERE/'review.md').write_text('\n'.join(text))
    chronology = ['# 三司第四层：可定位变化清单', '',
                  '同一事件可涉及多个机构／官职；这里列出的时间不授权画持续职责段。', '',
                  '| 时间 | 变化 | 所在层级 | 证据口径 |', '| --- | --- | --- | --- |']
    for r in rows:
        if r['category'] == '职责变化':
            chronology.append(f"| {r['time']} | {r['title']} | {r['scope']} | {r['basis']} |")
    (HERE/'chronology.md').write_text('\n'.join(chronology) + '\n')
    quoted = ['# 三司第四层：逐字证据', '',
              '以下为当前辞典库中的完整来源字段，不是本项目重写的史料。字段内混合时期与OCR异文均保留；不代表每句话都能用于定年。Markdown仅清理行末排版空白，原始字符与定位以data.json及source-entries.json为准。', '']
    for q in evidence:
        quoted += [f"## {q['id']}", '',
                   f"《宋代官制辞典》#{q['entry_id']}《{q['title']}》，第{q['page']}页，字段：{q['field']}。", '',
                   '\n'.join(('> '+line).rstrip() for line in q['quotation'].splitlines()), '']
    (HERE/'evidence.md').write_text('\n'.join(quoted))
    issues = ['# 三司第四层：待核问题', '', '这些问题不妨碍保存有据事实，但会限制图上能作出的判断。', '']
    for u in unresolved:
        issues += [f"## {u['id']} · {u['title']}", '', u['decision'], '',
                   '相关辞典条目：' + ('、'.join('#'+str(i) for i in u['source_entry_ids']) or '全部来源') + '。', '']
    (HERE/'unresolved.md').write_text('\n'.join(issues))
    c.close()
    s.close()
    print(json.dumps(counts, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
