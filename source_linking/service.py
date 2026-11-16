"""Read-only UI access to completed, precomputed source links."""
from contextlib import closing
import json
import re
from .store import connect
from .relevance import add_relevance_scores, citation_context


def lookup(path, text, book='', locator=''):
    """面向可视化后端提供只读古籍原文关联查询接口：根据辞典文本、书名与定位串返回匹配的古籍候选段落及辅助浏览片段。

    Args:
        path: 原文关联旁路库路径；为 None 时返回未启用空响应。
        text: 辞典原文或局部证据文本。
        book: 可选古籍过滤标识（`''`、`'songshi'` 或 `'huiyao'`）。
        locator: 可选卷次定位字符串。

    Returns:
        含 `'enabled'`、`'items'` 匹配条目列表与 `'truncated'` 标记的响应字典。
    """
    if len(text) > 30000 or len(locator) > 300 or book not in ('', 'songshi', 'huiyao'):
        raise ValueError('Invalid source-link request')
    if path is None:
        return {'enabled': False, 'items': [], 'truncated': False}
    compact = lambda value: re.sub(r'\s+', '', value or '')
    context = compact(text)
    if not context:
        return {'enabled': True, 'items': [], 'truncated': False}
    with closing(connect(path, readonly=True)) as conn:
        run = conn.execute('SELECT id FROM runs WHERE summary IS NOT NULL ORDER BY id DESC LIMIT 1').fetchone()
        if not run:
            return {'enabled': True, 'items': [], 'truncated': False}
        matches = []
        for row in conn.execute('SELECT c.*,r.status FROM citations c JOIN results r ON r.citation_id=c.id WHERE r.run_id=?', (run[0],)):
            citation = json.loads(row['payload'])
            if book and citation['book'] != book and not (book == 'huiyao' and citation['book'].startswith('huiyao_')):
                continue
            quote = compact(citation.get('quote_raw'))
            reference = compact(citation.get('locator_raw'))
            # Quoted entries require the actual quote in the clicked context;
            # a shared chapter reference alone must not pull unrelated quotations.
            if quote:
                matched = quote in context
            else:
                matched = bool(reference and reference in context)
            if not matched:
                continue
            clicked = compact(locator)
            if clicked and reference and clicked not in reference and reference not in clicked:
                continue
            matches.append((row, citation))
        # Prefer the dictionary field being displayed, avoiding unrelated entries
        # that happen to cite the same chapter. Preserve ambiguous quote-only hits.
        exact_context = [(r,c) for r,c in matches if compact(r['field_text']) in context]
        if exact_context:
            matches = exact_context
        unique = {}
        for row, citation in matches:
            key = (row['entry_id'], citation.get('locator_raw'), citation.get('quote_raw'))
            unique.setdefault(key, (row, citation))
        matches = list(unique.values())
        items = []
        for row, citation in matches[:30]:
            matching_text = citation_context(row['field_text'], citation, row['field'])
            result = conn.execute('SELECT payload FROM results WHERE run_id=? AND citation_id=?', (run[0],row['id'])).fetchone()
            payload = json.loads(result[0])
            if not payload.get('candidates') or row['status'] == 'locator_only':
                payload['candidates'] = locator_passages(conn, citation, row['entry_title'], matching_text)
            payload['candidates'] = [verified_reading(c, matching_text, row['entry_title']) for c in payload.get('candidates', [])]
            payload['candidates'] = add_relevance_scores(payload['candidates'], matching_text)
            items.append({**payload, **citation, 'id':row['id'], 'entry_title':row['entry_title'], 'entry_id':row['entry_id'], 'field':row['field'], 'matching_text':matching_text, 'status':row['status']})
        return {'enabled':True,'items':items,'truncated':len(matches)>30,'run_id':run[0]}


def locator_passages(conn, citation, title, context=""):
    """针对仅有卷次出处而无逐字引文的条目，在目标古籍卷内查找词目名称出现位置以提供辅助浏览段落（不冒充逐字引文命中）。

    Args:
        conn: 旁路库只读 SQLite 连接。
        citation: 引文定位字典。
        title: 辞典词条标题。
        context: 辞典中与该出处对应的上下文陈述文本。

    Returns:
        标注为辅助浏览性质的古籍段落候选字典列表。
    """
    from .alignment import normalize
    from .store import digest
    doc = conn.execute('SELECT * FROM documents WHERE book=? AND chapter=?',
                       (citation['book'], citation.get('chapter'))).fetchone()
    if not doc:
        return []
    raw = doc['raw']
    topic_text = re.sub(r'[(（][^()（）]*[)）](?=\[)', lambda m: ' ' * len(m[0]), raw)
    normalized, offsets = normalize(topic_text)
    needle, _ = normalize(title)
    # Drop explicitly rejected editorial readings solely for topic discovery.
    occurrences = [m.start() for m in re.finditer(re.escape(needle), normalized)] if needle else []
    # Prefer the dedicated entry heading over incidental cross-references.
    headings = list(re.finditer(r'(?m)^' + re.escape(title) + r'$', raw))
    starts = [headings[0].start()] if headings else []
    for position in occurrences:
        absolute = offsets[position]
        if any(abs(absolute - old) < 600 for old in starts):
            continue
        starts.append(absolute)
        if len(starts) >= 3: break
    if not starts:
        # This is explicitly chapter browsing, no fabricated local match.
        starts = [0]
    candidates = []
    for position in starts:
        # A dedicated entry should start at its heading, not the previous entry.
        is_heading = bool(headings and position == headings[0].start())
        start = position if is_heading else max(0, position - 180)
        end = min(len(raw), start + 1200)
        if is_heading:
            # Imported section banners delimit the following entry. Preserve source
            # wording inside this range, including editorial notes.
            boundary = re.search(r'(?m)^.*宋会要辑稿[^\n]*$', raw[position + len(title):end])
            if boundary:
                end = position + len(title) + boundary.start()

        topic_spans = [
            {'start': offsets[i] - start, 'end': offsets[i + len(needle) - 1] + 1 - start}
            for i in occurrences
            if offsets[i] >= start and offsets[i + len(needle) - 1] < end
        ]
        candidates.append(dict(candidate_id=digest(doc['id']+str(start)),
            document_id=doc['id'], book=doc['book'], chapter=doc['chapter'],
            title=doc['title'], source=doc['source'], source_revision=doc['source_revision'],
            edition=doc['edition'], raw=raw[start:end], passage_start=start,
            chapter_match=True, alignment={'spans':[]},
            locator_browse=True, topic_found=bool(topic_spans), topic_spans=topic_spans,
            related_spans=related_sentence_spans(raw[start:end], context, title)))
    return candidates


# These are navigational suggestions, not quotation alignment or factual verification.
_RELATED_STOP = frozenset("之其以于於为為而及与與在有无無也者所乃则則仍并並等各凡年月日一二三四五六七八九十千员員人")


def related_sentence_spans(raw, context, title):
    """在不改动古籍原文偏移与校勘记的前提下，标出段落中与辞典陈述共享实质制度词汇的起止句区间。

    评分前剔除书名出处与词条标题本身，防止仅因标题重现而把整段标为证据支撑。

    Args:
        raw: 古籍候选段落原始文本。
        context: 辞典局部陈述文本。
        title: 当前辞典词条标题。

    Returns:
        含原文 `'start'` 与 `'end'` 偏移的相关句子区间字典列表。
    """
    from .alignment import normalize

    def content(text):
        text = re.sub(r"[（(][^()（）]*《[^()（）]*[)）]", "", text)
        text = re.sub(r"《[^》]*》[^。；\n]*", "", text)
        text = re.sub(r"[(（][^()（）]*[)）](?=\[)", "", text)
        normalized, _ = normalize(text)
        needle, _ = normalize(title)
        return normalized.replace(needle, "") if needle else normalized

    query = content(context)
    query_chars = set(query) - _RELATED_STOP
    if len(query_chars) < 3:
        return []
    query_pairs = {query[i:i + 2] for i in range(len(query) - 1)
                   if not (set(query[i:i + 2]) & _RELATED_STOP)}
    scored = []
    # Newlines and sentence punctuation bound readable excerpts. Split unusually
    # long enumeration sentences further, rather than lighting up a whole page.
    for sentence in re.finditer(r"[^。！？；\n]+[。！？；]?", raw):
        parts = (list(re.finditer(r"[^，,：:]+[，,：:]?", sentence[0]))
                 if len(sentence[0]) > 160 else [None])
        for part in parts:
            start = sentence.start() + (part.start() if part else 0)
            end = sentence.start() + (part.end() if part else len(sentence[0]))
            while start < end and raw[start].isspace():
                start += 1
            segment = content(raw[start:end])
            chars = set(segment) - _RELATED_STOP
            shared = chars & query_chars
            pairs = {segment[i:i + 2] for i in range(len(segment) - 1)} & query_pairs
            # At least three distinct content characters; title-only hits and
            # generic dates/staff counts cannot qualify. Three specific shared
            # characters support paraphrases such as 軍/馬/藥; administrative
            # vocabulary alone requires a contiguous three-character phrase.
            if (end - start <= 240 and len(shared) >= 3
                    and (len(shared - set("官监掌司设局诸令诏")) >= 3
                         or any(segment[i:i + 3] in query
                                and not (set(segment[i:i + 3]) & _RELATED_STOP)
                                for i in range(len(segment) - 2)))):
                scored.append((len(shared) + 2 * len(pairs), start, end))
    selected, budget = [], 600
    for _, start, end in sorted(scored, key=lambda item: (-item[0], item[1])):
        if end - start <= budget:
            selected.append({'start': start, 'end': end})
            budget -= end - start
        if len(selected) >= 4:
            break
    return sorted(selected, key=lambda span: span['start'])


def verified_reading(candidate, context, title):
    """在不修改底层存储语料的前提下，对已人工核对过板本的特定古籍讹误句提供校勘后展示文本与原文本对照。

    依据爱如生书库核校记录（2026-10-20），仅替换已核实的导语错讹句，其余文字保持原貌。

    Args:
        candidate: 古籍候选段落字典。
        context: 辞典对应陈述文本。
        title: 当前辞典词条标题。

    Returns:
        若命中已核校条目则返回附带 `original_raw` 与更新跨度的新字典，否则原样返回 `candidate`。
    """
    old = '在宣义坊，掌糖、蜜、药物供马，以京朝官、二班三人监管二班三人：疑当作「三班二人」。。'
    new = '在宣义坊，掌糖、蜜、药物供马，以京朝官二班三人监管。'
    raw = candidate.get('raw', '')
    if candidate.get('book') != 'huiyao_shihuo' or candidate.get('chapter') != 52 or old not in raw:
        return candidate
    from .alignment import normalize
    corrected = raw.replace(old, new, 1)
    normalized, offsets = normalize(corrected)
    needle, _ = normalize(title)
    topic_spans = [{'start': offsets[m.start()], 'end': offsets[m.end()-1]+1}
                   for m in re.finditer(re.escape(needle), normalized)] if needle else []
    return {**candidate, 'raw': corrected, 'original_raw': raw,
            'alignment': {'spans': []}, 'topic_spans': topic_spans,
            'related_spans': related_sentence_spans(corrected, context, title),
            'reading_note': '首句已据爱如生录文核对（阅读器22031页）：二班三人；简体及标点为展示整理。其余段落沿用原来源。',
            'verification_source': 'http://dh.ersjk.com/spring/front/jumpread',
            'verification_date': '2026-10-20'}
