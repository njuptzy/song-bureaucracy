"""Search the entire downloaded corpus; matches are a review queue, NOT facts."""
from collections import defaultdict
import json
from pathlib import Path
import re
from opencc import OpenCC

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT/'data/historical_sources/song_officials'
OUT = ROOT/'data/temporary/shangshu_sources_20261030'


def main():
    scope = json.loads((OUT/'scope.json').read_text())
    cc = OpenCC('t2s')
    alias_map = defaultdict(set)
    for row in scope:
        name = row['title']
        aliases = {name}
        if name.startswith('尚书省') and len(name)>3:
            aliases.add(name[3:])
        if len(name)==3 and name.endswith('司'):
            aliases.add(name[:-1])
        for alias in aliases:
            alias_map[alias].add(row['id'])
    pattern = re.compile('|'.join(re.escape(a) for a in sorted(alias_map,key=len,reverse=True)))
    chapters = json.loads((BASE/'修订版/分卷索引.json').read_text())
    chapters += [r for r in json.loads((BASE/'manifest.json').read_text()) if r['book']=='宋史']
    hits = defaultdict(list)
    catalog = []
    queue = OUT/'全文检索待审.jsonl'
    with queue.open('w') as handle:
        for chapter in chapters:
            path = BASE/chapter['text_path']
            raw = path.read_text()
            # Character conversion is only for searching. Quotation candidates
            # always point back to untouched lines, never to converted text.
            matched_ids = set()
            offset = 0
            for line_no,line in enumerate(raw.splitlines(keepends=True),1):
                search = cc.convert(line)
                entities = sorted({eid for m in pattern.finditer(search) for eid in alias_map[m[0]]})
                if entities:
                    row = {'source_file':str(path.relative_to(ROOT)), 'line':line_no,
                           'offset':offset, 'scope_entity_ids':entities,
                           'text':line.rstrip('\n'), 'status':'关键词命中，尚未语义判断；不是已提取事实'}
                    handle.write(json.dumps(row,ensure_ascii=False)+'\n')
                    for eid in entities:
                        hits[eid].append({'source_file':row['source_file'],'line':line_no})
                    matched_ids.update(entities)
                offset += len(line)
            catalog.append({'source_file':str(path.relative_to(ROOT)), 'title':chapter['title'],
                            'characters':len(raw),'matched_scope_entities':len(matched_ids),
                            'scan':'complete lexical scan; not complete semantic extraction'})
    (OUT/'检索覆盖.json').write_text(json.dumps({
        'source_chapters_scanned':len(chapters),
        'note':'覆盖全部已下载修订会要367章和宋史50章；词面检索不保证召回简称、省称及承上省略。无命中不是无史料。',
        'chapters':catalog,
        'institutions':[{'id':r['id'],'title':r['title'],'matched_lines':len(hits[r['id']]),
                         'locations':hits[r['id']]} for r in scope]},ensure_ascii=False,indent=2)+'\n')
    print(json.dumps({'chapters':len(chapters),'institutions_with_name_hits':sum(bool(v) for v in hits.values()),
                      'entity_line_hits':sum(map(len,hits.values()))},ensure_ascii=False))


if __name__=='__main__':
    main()
