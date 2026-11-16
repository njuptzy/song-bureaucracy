"""Local character/unigram-bigram TF-IDF scores; not support probabilities.

IDF is fitted per citation on its cleaned dictionary context and all distinct
candidate sentences. Scores are comparable within that citation, not globally.
"""
import math
import re
from collections import Counter
from .alignment import normalize


def tfidf_scores(query, texts):
    """基于汉字一元与二元特征计算查询文本与一组候选古籍文本之间的 TF-IDF 余弦相似度。

    Args:
        query: 去除书名出处后的辞典陈述文本。
        texts: 候选古籍段落文本序列。

    Returns:
        与 `texts` 一一对应的 `[0.0, 1.0]` 相似度浮点数列表。
    """
    def features(text):
        normalized, _ = normalize(text)
        chars = ''.join(re.findall(r'[\u3400-\u9fff]', normalized))
        return Counter(list(chars) + [chars[i:i+2] for i in range(len(chars)-1)])
    counts = [features(t) for t in [query, *texts]]
    df = Counter(term for row in counts for term in row)
    vectors = []
    for row in counts:
        v = {term: (1 + math.log(n)) * (1 + math.log((len(counts)+1)/(df[term]+1))) for term, n in row.items()}
        norm = math.sqrt(sum(x*x for x in v.values()))
        vectors.append({k: x/norm for k, x in v.items()} if norm else {})
    return [max(0.0, min(1.0, sum(value * v.get(k, 0) for k, value in vectors[0].items()))) for v in vectors[1:]]


def add_relevance_scores(candidates, context):
    # Exclude bibliographical references, retaining the dictionary statements.
    """为候选古籍段落补充相对于辞典上下文的段落级 TF-IDF 相关性得分与最相关句子区间。

    Args:
        candidates: 候选古籍匹配字典列表。
        context: 辞典中对应的陈述上下文文本。

    Returns:
        附加相关性评分与排序线索后的候选字典列表。
    """
    query = re.sub(r'[（(][^()（）]*《[^()（）]*[)）]', '', context)
    query = re.sub(r'《[^》]*》\s*[\d一二三四五六七八九十百之卷·]+', '', query)
    texts = []
    records = []
    for c in candidates:
        raw = c.get('raw', '')
        paragraphs = [{'start': m.start(), 'end': m.end(), 'text': m[0]} for m in re.finditer(r'[^。！？；\n]+[。！？；]?', raw) if m[0].strip()]
        spans = c.get('related_spans') or c.get('alignment', {}).get('spans') or []
        merged = []
        for span in sorted(spans, key=lambda s: s['start']):
            start, end = max(0, span['start']), min(len(raw), span['end'])
            if end <= start:
                continue
            if merged and start <= merged[-1]['end']:
                merged[-1]['end'] = max(end, merged[-1]['end'])
            else:
                merged.append({'start': start, 'end': end})
        excerpts = [{**s, 'text': raw[s['start']:s['end']]} for s in merged]
        records.append((c, paragraphs, excerpts))
        texts.extend(p['text'] for p in paragraphs + excerpts)
    texts = list(dict.fromkeys(texts))
    scores = dict(zip(texts, tfidf_scores(query, texts)))
    return [{**c, 'paragraph_scores': [{**p, 'score': scores[p['text']]} for p in paragraphs],
             'scored_excerpts': [{**p, 'score': scores[p['text']]} for p in excerpts],
             'relevance_method': 'char_bigram_tfidf_cosine'} for c, paragraphs, excerpts in records]


def citation_context(text, citation, field=""):
    """提取辞典中后置括号出处所对应的前文陈述范围（有明确引文时优先返回引文，定位失败绝不静默退回整段全文）。

    Args:
        text: 辞典字段完整文本。
        citation: 单条解析后的引文定位字典。
        field: 字段名称（可选）。

    Returns:
        与该出处绑定的辞典局部陈述文本；无法可靠定位时返回空字符串。
    """
    if citation.get('quote_raw'):
        return citation['quote_raw']
    locator = citation.get('locator_raw', '')
    position = citation.get('citation_start')
    if not isinstance(position, int) or text[position:position+len(locator)] != locator:
        position = text.find(locator) if locator else -1
    if position < 0:
        return ''
    groups = list(re.finditer(r'[（(][^()（）]*《[^()（）]*[)）]', text))
    containing = next((m for m in groups if m.start() <= position < m.end()), None)
    end = containing.start() if containing else position
    previous = [m.end() for m in groups if m.end() <= end]
    start = previous[-1] if previous else 0
    # List items and newlines are stronger boundaries than a citation block.
    boundaries = list(re.finditer(r'[\n①②③④⑤⑥⑦⑧⑨⑩]', text[start:end]))
    if boundaries:
        start += boundaries[-1].end()
    if not previous and field in ("", "text"):
        # Unstructured introductory text can contain an unrelated headword definition.
        # Named dictionary fields already bound the subject: preserve their sentences.
        prefix = text[start:end].rstrip('。；; \t')
        sentence_end = max(prefix.rfind('。'), prefix.rfind('；'), prefix.rfind(';'))
        if sentence_end >= 0:
            start += sentence_end + 1
    return text[start:end].strip('。；; \t\r\n')
