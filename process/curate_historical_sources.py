"""Build a reversible reading edition from archived transcriptions and evidence.

Original HTML, API responses and per-source texts are never overwritten.
Requires opencc; no network or project database access.
"""
import argparse
import bisect
import hashlib
import html
import json
import re
from collections import defaultdict
from functools import lru_cache
from pathlib import Path

from opencc import OpenCC
from download_historical_sources import number

ROOT = Path(__file__).resolve().parents[1]
CC = OpenCC('t2s')
SECTIONS = '帝系|后妃|崇儒|道释|礼|乐|瑞异|方域|蕃夷|兵|食货|刑法|选举|仪制|舆服|运历|职官'


def sha(text):
    return hashlib.sha256(text.encode()).hexdigest()


def load(path):
    return json.loads(path.read_text())


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n')


def plain(text):
    return html.unescape(re.sub('<[^>]+>', '', text)).replace('\n', '').replace('\r', '').strip()


def pua(char):
    return 0xE000 <= ord(char) <= 0xF8FF


@lru_cache(maxsize=None)
def normalize_char(char):
    return ''.join(c for c in CC.convert(char) if c.isalnum() or pua(c))


def normalize(text):
    chars, positions = [], []
    for index, char in enumerate(text):
        for c in normalize_char(char):
            chars.append(c)
            positions.append(index)
    return ''.join(chars), positions


def volume_key(title):
    match = re.match(rf'^(?:又)?({SECTIONS})\s*([\d〇○零一二三四五六七八九十百]+)', CC.convert(title))
    return (match[1], number(match[2])) if match else None


def load_reference(directory):
    expected = load(directory/'采集来源清单.json')['expected_totalFound']
    by_sequence = {}
    for path in sorted(directory.glob('*.json')):
        data = load(path)
        message = data.get('message')
        if not isinstance(message, dict):
            continue
        for item in message.get('docList', []):
            row = item['docInfo']
            seq = int(row['docFilename'].split('_')[1])
            evidence = {'docId': row['docId'], 'docFilename': row['docFilename'],
                        'title': plain(row['docTitleXml']), 'text': plain(row['docContentXml']),
                        'raw_file': str(path), 'source_annotation_status': 'unverified'}
            if seq in by_sequence:
                assert by_sequence[seq]['docId'] == evidence['docId']
                assert by_sequence[seq]['text'] == evidence['text']
            else:
                by_sequence[seq] = evidence
    assert sorted(by_sequence) == list(range(1, expected+1)), 'Reference capture is not complete'
    groups = defaultdict(list)
    for row in by_sequence.values():
        key = volume_key(row['title'])
        if key:
            groups[key].append(row)
    references = {}
    for key, rows in groups.items():
        rows.sort(key=lambda r: r['docFilename'])
        pieces, ends, cursor = [], [], 0
        for row in rows:
            normalized = normalize(row['text'])[0]
            pieces.append(normalized + '|')
            cursor += len(normalized) + 1
            ends.append(cursor)
        references[key] = (''.join(pieces), ends, rows)
    return references, len(by_sequence)


def corroborated_repairs(text, reference, flank=12, kinds=('place_expansion', 'private_use_character')):
    """Require a unique same-volume match with exact context on BOTH sides.

    Simplified/traditional conversion is used only for matching. No global
    private-use-character mapping or whole-transcription rewriting is inferred.
    """
    if not reference:
        return text, []
    haystack, ends, rows = reference
    changes = []
    # First remove independently corroborated expansion artifacts; then try glyphs.
    for kind in kinds:
        norm, positions = normalize(text)
        candidates = re.finditer('本州岛', norm) if kind == 'place_expansion' else (
            re.finditer('[\ue000-\uf8ff]', norm))
        edits = []
        for match in candidates:
            start, end = match.span()
            if start < flank or len(norm) - end < flank:
                continue
            left, right = norm[start-flank:start], norm[end:end+flank]
            matches = []
            cursor = haystack.find(left)
            while cursor >= 0:
                mid = cursor + len(left)
                width = 2 if kind == 'place_expansion' else 1
                replacement = haystack[mid:mid+width]
                valid = replacement == '本州' if kind == 'place_expansion' else (
                    len(replacement) == 1 and not pua(replacement)
                    and (0x3400 <= ord(replacement) <= 0x9FFF or 0x20000 <= ord(replacement) <= 0x323AF))
                if valid and haystack[mid+width:mid+width+len(right)] == right:
                    matches.append((cursor, replacement))
                cursor = haystack.find(left, cursor+1)
            if len(matches) != 1:
                continue
            reference_offset, replacement = matches[0]
            evidence = rows[bisect.bisect_right(ends, reference_offset)]
            a, b = positions[start], positions[end-1]+1
            edits.append((a, b, replacement, evidence, left, right))
        for a, b, replacement, evidence, left, right in reversed(edits):
            changes.append({'kind': kind, 'before': text[a:b], 'after': replacement,
                            'left_context': left, 'right_context': right,
                            'evidence_docId': evidence['docId'], 'evidence_title': evidence['title'],
                            'evidence_raw_file': evidence['raw_file'],
                            'basis': f'两侧各{flank}字唯一对应；跨电子来源校订，未核影印本'})
            text = text[:a] + replacement + text[b:]
    return text, changes


def readable_gaps(text):
    return ''.join(f'〔未释字 U+{ord(c):04X}〕' if pua(c) else c for c in text)


def finish_corroborated_repairs(text, reference):
    """Retry strict anchors after adjacent source artifacts have been repaired.

    Every pass still requires the same independent 12+12 unique match. Each
    accepted edit removes one PUA, so convergence is finite; never derive a
    global codepoint mapping from previously accepted substitutions.
    """
    changes = []
    while True:
        revised, local = corroborated_repairs(
            text, reference, kinds=('private_use_character',))
        if not local:
            return text, changes
        assert sum(map(pua, revised)) < sum(map(pua, text))
        text = revised
        changes.extend(local)


def normalize_known_source_expansion(text, source, reference):
    """Repair the established transcription-specific 本州 -> 本州岛 expansion.

    This is explicitly logged as a source-level normalization, not presented as
    individual 12-character collation. It is scoped to the identified source,
    after the complete independent corpus and sample contexts were reviewed.
    """
    if source['book'] != '宋会要辑稿' or source['source'] != '诗词汇' or not reference:
        return text, []
    haystack = reference[0]
    # A counterexample in the comparison volume invalidates this rule.
    if '本州岛' in haystack:
        return text, []
    changes = []
    for match in re.finditer('本州岛', text):
        changes.append({'kind': 'source_specific_expansion_normalization',
                        'before': '本州岛', 'after': '本州',
                        'context': text[max(0, match.start()-35):match.end()+35],
                        'basis': '同源系统转换错误：已逐处对照的同类变换及跨3卷6条人工复核；对照卷无本州岛',
                        'individual_anchor_match': False,
                        'evidence': '审计/修订候选_句序.json#honshu_conversion_audit'})
    return text.replace('本州岛', '本州'), changes


def revised_document(row, patch):
    body = row['text']
    result = {'docId': row['docId'], 'docFilename': row['docFilename'],
              'source_title_unverified': row['title'], 'text_raw': body,
              'source_annotations_unverified': {'timeInfo': row.get('timeInfo'), 'topic': row.get('topic')},
              'editorial_notes': [], 'historical_time': None, 'variants': []}
    if patch:
        assert sha(body) == patch['source_text_sha256'], row['docId']
        for change in patch['text_replacements']:
            assert body.count(change['old']) == 1, row['docId']
            body = body.replace(change['old'], change['new'])
        assert body == patch['corrected_body']
        result['editorial_notes'] = patch['editorial_notes']
        result['variants'] = patch['variants_preserved']
        result['revision_evidence'] = patch['evidence']
        time = patch['verified_time'].copy()
        # A composite paragraph must not inherit a date belonging to one subevent.
        if time.get('date_for_entire_record', 'not_composite') is None:
            result['date_mentions'] = time.get('mentions', [time])
        else:
            result['historical_time'] = time
    result['text'] = readable_gaps(body)
    result['unresolved_private_use_characters'] = sum(map(pua, body))
    return result


def render_document(row):
    lines = [row['source_title_unverified'].split('/')[0]]
    if row['historical_time']:
        lines.append('【核对纪年】' + row['historical_time']['original'])
        if row['historical_time'].get('uncertainty'):
            lines.append('【纪年说明】' + row['historical_time']['uncertainty'])
    lines.append(row['text'])
    for note in row['editorial_notes']:
        if note.get('original_note'):
            lines.append('【校记】' + note['original_note'])
        elif note.get('display_text'):
            lines.append('【整理说明】' + note['display_text'])
    for variant in row['variants']:
        lines.append('【异文待核】' + variant['reading'] + '；' + variant['comparison'])
    return '\n'.join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, default=ROOT/'data/historical_sources/song_officials')
    args = parser.parse_args()
    base = args.source
    out = base/'修订版'
    out.mkdir(exist_ok=True)
    references, reference_count = load_reference(base/'对校来源/DocuSky全库')
    patches = {r['docId']: r for r in load(base/'审计/修订候选_标注校记.json')['records']}
    paragraph_patches = load(base/'审计/修订候选_句序.json')['changes']
    archive = load(base/'manifest.json')
    chapters, logs, documents = [], [], []
    for source in archive:
        if source['book'] != '宋会要辑稿':
            continue
        text = (base/source['text_path']).read_text()
        before_sha = sha(text)
        assert before_sha == source['text_sha256']
        local = []
        notes = []
        for patch in paragraph_patches:
            if patch['source_file'] != source['text_path']:
                continue
            assert text.count(patch['original_exact']) == 1, patch['id']
            if patch['id'] == '刑法8_阿徐事件':
                raw_row = json.loads((base/'补缺候选/DocuSky/刑法08_卷标冲突候选.jsonl').read_text())
                doc = revised_document(raw_row, patches[raw_row['docId']])
                replacement = CC.convert(doc['text']) + '\n'
                notes = doc['editorial_notes'] + [{'type': '卷页冲突', **patch['volume_conflict']}]
                documents.append({'volume_label': '刑法8_卷页待核', **doc})
            else:
                replacement = patch['proposed_exact']
            text = text.replace(patch['original_exact'], replacement)
            local.append({'kind': 'evidenced_paragraph_revision', 'id': patch['id'],
                          'before': patch['original_exact'], 'after': replacement,
                          'evidence': patch['evidence'], 'limits': patch['limits']})
        text, automatic = corroborated_repairs(text, references.get(volume_key(source['title'])))
        local += automatic
        # The attested source-specific expansion is also checked with shorter
        # exact anchors; rare-glyph substitutions retain the stricter 12+12 rule.
        text, automatic = corroborated_repairs(text, references.get(volume_key(source['title'])),
                                              flank=8, kinds=('place_expansion',))
        local += automatic
        text, normalized = normalize_known_source_expansion(
            text, source, references.get(volume_key(source['title'])))
        local += normalized
        text, additional = finish_corroborated_repairs(
            text, references.get(volume_key(source['title'])))
        local += additional
        for note in notes:
            if note.get('original_note'):
                text += '\n【校记】' + note['original_note'] + '\n'
            elif note.get('display_text'):
                text += '\n【整理说明】' + note['display_text'] + '\n'
        chapter = {'title': source['title'], 'key': source['key'], 'volume_key': volume_key(source['title']),
                   'source_text_path': source['text_path'], 'source_sha256': before_sha,
                   'source_url': source['url'], 'text_path': f'修订版/分卷/{source["key"]}.txt',
                   'revisions': len(local), 'editorial_notes': notes,
                   'unresolved_private_use_characters': sum(map(pua, text)),
                   'unresolved_place_expansions': text.count('本州岛')}
        path = base/chapter['text_path'];path.parent.mkdir(exist_ok=True)
        path.write_text(readable_gaps(text));chapter['sha256'] = sha(path.read_text())
        chapters.append(chapter)
        logs.extend({'chapter': source['key'], **change} for change in local)
    for label in [f'职官{v}' for v in range(55,65)] + ['食货70','兵16','兵29']:
        rows = [json.loads(s) for s in (base/f'补缺候选/DocuSky/{label}.jsonl').read_text().splitlines()]
        revised = []
        for row in rows:
            doc = revised_document(row, patches.get(row['docId']))
            revised.append(doc)
            documents.append({'volume_label': label, **doc})
        text = '\n\n'.join(render_document(r) for r in revised) + '\n'
        path = out/'分卷'/f'{label}.txt';path.write_text(text)
        chapter = {'title': label, 'key': label, 'volume_key': volume_key(label),
                   'source_text_path': f'补缺候选/DocuSky/{label}.txt',
                   'source_sha256': sha((base/f'补缺候选/DocuSky/{label}.txt').read_text()),
                   'text_path': str(path.relative_to(base)), 'sha256': sha(text),
                   'revisions': sum(r['docId'] in patches for r in rows),
                   'unresolved_private_use_characters': sum(r['unresolved_private_use_characters'] for r in revised),
                   'unresolved_place_expansions': text.count('本州岛')}
        chapters.append(chapter)
    assert len(chapters) == 367
    save(out/'分卷索引.json', chapters)
    unresolved = defaultdict(list)
    for chapter in chapters:
        reading = (base/chapter['text_path']).read_text()
        for match in re.finditer(r'〔未释字 U\+([0-9A-F]+)〕', reading):
            unresolved[match[1]].append({
                'chapter': chapter['key'], 'text_path': chapter['text_path'],
                'reading_offset': match.start(),
                'context': reading[max(0, match.start()-40):match.end()+40],
            })
    save(out/'未释字符定位.json', {
        'note': '按码位定位，不代表同一码位对应同一汉字；可能包含组合字形或排版符号。位置为修订TXT的Unicode字符偏移。',
        'occurrences': sum(map(len, unresolved.values())),
        'distinct_codepoints': len(unresolved),
        'codepoints': [{'codepoint': 'U+'+code, 'count': len(items), 'locations': items}
                       for code, items in sorted(unresolved.items(), key=lambda pair: (-len(pair[1]), pair[0]))],
    })
    save(out/'逐项修订记录.json', logs)
    save(out/'人工核对记录.json', list(patches.values()))
    with (out/'记录.jsonl').open('w') as handle:
        for row in documents:
            handle.write(json.dumps(row, ensure_ascii=False)+'\n')
    supplement = [r for r in documents if r['volume_label'] != '刑法8_卷页待核']
    assert len(supplement) == 3358
    (base/'宋会要辑稿_补缺13卷_检索.jsonl').write_text(
        ''.join(json.dumps(r, ensure_ascii=False)+'\n' for r in supplement))
    officials_records = [r for r in supplement if r['volume_label'].startswith('职官')]
    assert len(officials_records) == 2344
    (base/'宋会要辑稿_职官55-64_补缺.jsonl').write_text(
        ''.join(json.dumps(r, ensure_ascii=False)+'\n' for r in officials_records))
    with (out/'corpus.jsonl').open('w') as handle:
        for row in chapters:
            handle.write(json.dumps({**row, 'text': (base/row['text_path']).read_text()}, ensure_ascii=False)+'\n')
    officials = sorted((r for r in chapters if r['volume_key'][0] == '职官'), key=lambda r:r['volume_key'][1])
    assert [r['volume_key'][1] for r in officials] == list(range(1,80))
    header = ('宋会要辑稿·职官1—79卷 修订阅读版\n'
              '原始转录另存；修订有逐项证据。未释字显式标注，纪日异文保留。'
              '校记和修正日期见修订版/记录.jsonl；未完成同版影印逐字校勘。\n')
    merged = header + ''.join(f'\n\n========== 职官第{r["volume_key"][1]}卷 ==========\n'
                              + (base/r['text_path']).read_text() for r in officials)
    (out/'宋会要辑稿_职官79卷.txt').write_text(merged)
    # Refresh the previously delivered reading artifact so it uses the actual revisions.
    (base/'宋会要辑稿_职官79卷_多源汇编.txt').write_text(merged)
    save(base/'宋会要辑稿_职官79卷_来源索引.json',
         [{'volume':r['volume_key'][1], **r} for r in officials])
    summary = {'source_reference_records': reference_count, 'chapters':len(chapters),
               'document_records':len(documents), 'manual_document_revisions':len(patches),
               'revisions_by_kind': {kind:sum(r['kind']==kind for r in logs)
                                     for kind in sorted({r['kind'] for r in logs})},
               'unresolved_private_use_characters':sum(r['unresolved_private_use_characters'] for r in chapters),
               'unresolved_place_expansions':sum(r['unresolved_place_expansions'] for r in chapters),
               'limits':'跨电子来源校订；原始资料保留；未确认的缺字和异文不猜改；刑法8卷页冲突仍保留。'}
    save(out/'修订汇总.json', summary)
    coverage_path = base/'coverage.json'
    if coverage_path.exists():
        coverage = load(coverage_path)
        coverage['curated_edition'] = {'path': '修订版/使用说明.md', **summary}
        save(coverage_path, coverage)
    print(json.dumps(summary, ensure_ascii=False))


if __name__ == '__main__':
    main()
