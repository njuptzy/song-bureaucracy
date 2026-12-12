/**
 * 《宋史》《宋会要辑稿》等古籍书名卷次识别、可点击原文引用装潢与外部安全链接校验工具。
 */
import { t } from '../text/dict.js';

// Offsets from Python are Unicode code points, not JavaScript UTF-16 indices.
/**
 * 按字符区间掩码将原始引文切分为普通片段与高亮片段（基于 Unicode 码点数组，不拆碎生僻字代理对）。
 * @param {string} raw 原始引文文本
 * @param {Array<{ start: number, end: number }>} [spans=[]] 高亮码点区间数组
 * @returns {Array<{ text: string, highlight: boolean }>} 切分结果
 */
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

/**
 * 在文本中正则匹配《宋史》《宋会要辑稿》等古籍书名及卷次引用位置。
 * @param {string} text 待扫描文本
 * @returns {Array<{ start: number, end: number, text: string, work: string }>} 识别出的古籍引用列表
 */
export function sourceReferences(text) {
  return [...String(text).matchAll(/《(宋史|宋[会會]要(?:[辑輯]稿)?)(?:[·・.][^》]+)?》(?:\s*(?:卷|第|职官志|職官志|职官|職官)?[〇零○一二三四五六七八九十百千两兩\d]+(?:之[〇零○一二三四五六七八九十百千\d]+)?)?/g)]
    .map(match => ({ start: match.index, end: match.index + match[0].length, label: match[0], book: match[1] === '宋史' ? 'songshi' : 'huiyao' }));
}

/**
 * 校验外部原文链接是否使用安全的 `http:` 或 `https:` 协议。
 * @param {string} value 待校验 URL 字符串
 * @returns {string|null} 合法的完整 href 或 `null`
 */
export function safeSourceUrl(value) {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) ? url.href : null; }
  catch { return null; }
}

/**
 * 在 SVG `<tspan>` 文本行中原地包裹可点击跳转古籍原文侧栏的引用热区。
 * @param {Element} element 包含 `<tspan>` 的 SVG 文本容器
 * @param {object} context 引用所属实体或时间点上下文
 * @param {(payload: object) => void} activate 点击激活原文检索回调
 */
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
        link.setAttribute('aria-label', t('app.source.open', { title: ref.label }));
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
/**
 * 在已分段的引文片段序列上叠加识别可点击的古籍卷次链接子分段。
 * @param {Array<{ text: string, highlight?: boolean }>} parts 引文分段数组
 * @returns {Array<object>} 补充古籍链接标记后的分段列表
 */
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
      // 保留片段上的其他标记（如时间线记载引文定位 located/quote）
      result.push({...part, text:text.slice(start,stop), highlighted:part.highlighted,
        reference:references.find(ref => ref.start <= start && ref.end >= stop) || null});
    }
    offset=end;
  }
  return result;
}
