// Literal ranges use JavaScript string offsets. Never normalize the source or
// the requested phrases: whitespace and punctuation are part of the evidence.
export function highlightRanges(value, terms = []) {
  const text = String(value ?? '');
  const phrases = [...new Set((Array.isArray(terms) ? terms : [])
    .filter(term => typeof term === 'string' && /\S/u.test(term)))];
  const ranges = [];
  for (const phrase of phrases) {
    let from = 0;
    while (from < text.length) {
      const start = text.indexOf(phrase, from);
      if (start < 0) break;
      ranges.push({ start, end: start + phrase.length });
      // Overlapping occurrences count too, e.g. two occurrences of "哈哈" in "哈哈哈".
      from = start + 1;
    }
  }
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}

export function highlightSegments(value, terms = []) {
  const text = String(value ?? '');
  const parts = [];
  let cursor = 0;
  for (const { start, end } of highlightRanges(text, terms)) {
    if (start > cursor) parts.push({ text: text.slice(cursor, start), highlighted: false });
    parts.push({ text: text.slice(start, end), highlighted: true });
    cursor = end;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), highlighted: false });
  return parts;
}
