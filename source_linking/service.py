"""Read-only UI access to completed, precomputed source links."""
from contextlib import closing
import json
import re
from .store import connect


def lookup(path, text, book='', locator=''):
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
            result = conn.execute('SELECT payload FROM results WHERE run_id=? AND citation_id=?', (run[0],row['id'])).fetchone()
            payload = json.loads(result[0])
            if not payload.get('candidates') or row['status'] == 'locator_only':
                payload['candidates'] = locator_passages(conn, citation, row['entry_title'])
            items.append({**payload, **citation, 'id':row['id'], 'entry_title':row['entry_title'], 'entry_id':row['entry_id'], 'field':row['field'], 'status':row['status']})
        return {'enabled':True,'items':items,'truncated':len(matches)>30,'run_id':run[0]}


def locator_passages(conn, citation, title):
    """Topic occurrences are browsing aids, never asserted quote/page matches."""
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
            locator_browse=True, topic_found=bool(topic_spans), topic_spans=topic_spans))
    return candidates
