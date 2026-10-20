"""Local character/unigram-bigram TF-IDF scores; not support probabilities.

IDF is fitted per citation on its cleaned dictionary context and all distinct
candidate sentences. Scores are comparable within that citation, not globally.
"""
import math
import re
from collections import Counter
from .alignment import normalize


def tfidf_scores(query, texts):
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
    """Bound a postposed reference by prior reference or list boundary.

    Explicit quotation takes precedence. Never silently fall back to the whole
    field if the clicked locator cannot be located.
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
