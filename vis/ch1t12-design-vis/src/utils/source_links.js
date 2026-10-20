// Offsets from Python are Unicode code points, not JavaScript UTF-16 indices.
export function evidenceSegments(raw, spans = []) {
  const chars = Array.from(raw || '');
  const mask = new Uint8Array(chars.length);
  for (const { start, end } of spans) {
    if (!Number.isInteger(start) || !Number.isInteger(end)) continue;
    for (let i = Math.max(0, start); i < Math.min(chars.length, end); i++) mask[i] = 1;
  }
  const result = [];
  chars.forEach((char, i) => {
    const highlighted = Boolean(mask[i]);
    if (result.at(-1)?.highlighted === highlighted) result.at(-1).text += char;
    else result.push({ text: char, highlighted });
  });
  return result;
}

export function sourceReferences(text) {
  return [...String(text).matchAll(/《(宋史|宋[会會]要(?:[辑輯]稿)?)(?:[·・.][^》]+)?》(?:\s*(?:卷|第|职官志|職官志|职官|職官)?[〇零○一二三四五六七八九十百千两兩\d]+(?:之[〇零○一二三四五六七八九十百千\d]+)?)?/g)]
    .map(match => ({ start: match.index, end: match.index + match[0].length, label: match[0], book: match[1] === '宋史' ? 'songshi' : 'huiyao' }));
}

export function safeSourceUrl(value) {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) ? url.href : null; }
  catch { return null; }
}

export function decorateSourceReferences(element, context, activate) {
  const nodes = [...element.children].filter(node => node.tagName.toLowerCase() === 'tspan');
  const texts = nodes.map(node => [...node.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(''));
  const refs = sourceReferences(texts.join(''));
  let offset = 0;
  nodes.forEach((node, index) => {
    const text = texts[index];
    const matches = refs.filter(ref => ref.start < offset + text.length && ref.end > offset);
    if (matches.length) {
      node.replaceChildren();
      let cursor = 0;
      for (const ref of matches) {
        const start = Math.max(0, ref.start - offset), end = Math.min(text.length, ref.end - offset);
        node.append(document.createTextNode(text.slice(cursor, start)));
        const link = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
        link.textContent = text.slice(start, end);
        link.classList.add('source-citation-link');
        link.setAttribute('role', 'button');
        link.setAttribute('tabindex', '0');
        link.setAttribute('aria-label', `查看${ref.label}古籍原文`);
        const run = event => { event.preventDefault(); event.stopPropagation(); activate({ ...ref, text: context, trigger: link }); };
        link.addEventListener('click', run);
        link.addEventListener('keydown', event => { if (['Enter', ' '].includes(event.key)) run(event); });
        node.append(link);
        cursor = end;
      }
      node.append(document.createTextNode(text.slice(cursor)));
    }
    offset += text.length;
  });
}

// Keep the existing highlight spans while making references clickable in HTML.
export function linkedEvidenceSegments(parts) {
  const text = parts.map(part => part.text).join('');
  const references = sourceReferences(text);
  const result = [];
  let offset = 0;
  for (const part of parts) {
    const end = offset + part.text.length;
    const cuts = new Set([offset, end]);
    for (const ref of references) {
      if (ref.start > offset && ref.start < end) cuts.add(ref.start);
      if (ref.end > offset && ref.end < end) cuts.add(ref.end);
    }
    const sorted = [...cuts].sort((a,b) => a-b);
    for (let i=0; i<sorted.length-1; i++) {
      const start=sorted[i], stop=sorted[i+1];
      result.push({text:text.slice(start,stop), highlighted:part.highlighted,
        reference:references.find(ref => ref.start <= start && ref.end >= stop) || null});
    }
    offset=end;
  }
  return result;
}
