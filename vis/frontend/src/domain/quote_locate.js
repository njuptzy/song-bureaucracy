/**
 * 时间线记载引文在左栏词条原文中的逐字定位：取记载自身引文，按原字符查找所在位置，供详情栏高亮与滚动。
 * 只做查找、不改写原文；空白（换行、空格）不参与比对，但高亮区间仍落在原文原字符上。
 */
import { highlightRanges } from "../text/labels.js";

const EDGE_PUNCTUATION = /^[\s，。；、：！？“”‘’「」『』（）()…—·]+|[\s，。；、：！？“”‘’「」『』（）()…—·]+$/gu;
const MIN_FRAGMENT = 4;

/**
 * 汇总时间线记载的逐字引文（按出现顺序去重）；没有引用表记录时退回记载自带的 `quotation` 字段。
 * @param {object} data 核心数据集（草稿态时为草稿预览数据）
 * @param {string[]} keys 证据键，如 `T123`、`R45`
 * @param {string} [fallback=''] 记载自带的引文
 * @returns {string[]} 去重后的引文原文
 */
export function recordQuotations(data, keys = [], fallback = "", extraQuotes = []) {
  const values = (keys || []).flatMap((key) => (data?.citations?.[key] || []).map((item) => item?.quotation));
  const own = values.map((value) => String(value || "").trim()).filter(Boolean);
  const extras = (extraQuotes || []).map((item) => String(item?.text || item?.quotation || "").trim()).filter(Boolean);
  const list = own.length ? [...own, ...extras] : [...extras, String(fallback || "").trim()].filter(Boolean);
  return [...new Set(list)];
}

/**
 * 按引文汇总其出处所指的辞典词条名（取出处中“某”条的词头），用于本词条原文中找不到时读入出处词条。
 * @param {object} data 核心数据集
 * @param {string[]} keys 证据键
 * @returns {Map<string, string[]>} 引文 → 出处词条名
 */
export function quotationSourceTitles(data, keys = []) {
  const result = new Map();
  for (const [quotation, sources] of quotationSources(data, keys)) {
    result.set(quotation, [...new Set(sources.map((source) => source.title))]);
  }
  return result;
}

/**
 * 辞典同名词条（如殿中省、光禄寺两条“太官令”）按“词条名@页码”区分；没有页码时只用词条名。
 * @param {string} title 词条名
 * @param {string|number} [page] 页码
 * @returns {string} 词条键
 */
export function dictionarySourceKey(title, page = "") {
  const p = String(page ?? "").trim();
  return p ? `${title}@${p}` : String(title || "");
}

/**
 * 按引文汇总其出处所指的辞典词条（词条名与页码，页码取出处中的“第某页”），同名词条靠页码区分。
 * @param {object} data 核心数据集
 * @param {string[]} keys 证据键
 * @returns {Map<string, {title: string, page: string}[]>} 引文 → 出处词条
 */
export function quotationSources(data, keys = [], extraQuotes = []) {
  const result = new Map();
  const add = (quotationText, citationText) => {
    const quotation = String(quotationText || "").trim();
    const citation = String(citationText || "");
    const title = (
      /[“"「]([^”"」\n]{1,40})[”"」]\s*条/u.exec(citation)?.[1]
      || /#\d+\s*《([^》\n]{1,40})》/u.exec(citation)?.[1]
    )?.trim();
    if (!quotation || !title) return;
    const page = /第\s*(\d+)\s*页/u.exec(citation)?.[1]
      || /(\d+)\s*页/u.exec(citation)?.[1]
      || /\(p\.(\d+)\)/i.exec(citation)?.[1]
      || "";
    const sources = result.get(quotation) || [];
    if (!sources.some((source) => source.title === title && source.page === page)) sources.push({ title, page });
    result.set(quotation, sources);
  };
  for (const item of (keys || []).flatMap((key) => data?.citations?.[key] || [])) {
    add(item?.quotation, item?.citation);
  }
  for (const item of extraQuotes || []) {
    add(item?.text || item?.quotation, item?.source || item?.citation);
  }
  return result;
}

/** 去掉空白后的文本及其到原文下标的映射。 */
function compact(text) {
  const chars = [], index = [];
  for (let i = 0; i < text.length; i += 1) {
    if (/\s/u.test(text[i])) continue;
    chars.push(text[i]); index.push(i);
  }
  return { text: chars.join(""), index };
}

/** 在原文中逐字查找一段文字（忽略空白），返回原文下标区间或 null。 */
function findVerbatim(source, phrase, from = 0) {
  const needle = compact(phrase).text;
  if (!needle) return null;
  const at = source.text.indexOf(needle, from);
  if (at < 0) return null;
  return { start: source.index[at], end: source.index[at + needle.length - 1] + 1, next: at + needle.length };
}

/**
 * 把引文拆成可逐字查找的片段：整句优先，其次按省略号、句读切分（去掉首尾标点，过短的片段不单独匹配）。
 * @param {string} quotation 引文
 * @returns {string[]} 片段
 */
function quotationFragments(quotation) {
  return String(quotation || "").split(/……|…|\.{3}|[。；;\n]/u)
    .map((part) => part.replace(EDGE_PUNCTUATION, ""))
    .filter((part) => compact(part).text.length >= MIN_FRAGMENT);
}

/**
 * 在若干段原文中逐字定位多条引文。
 * 每条引文先整句查找；整句找不到时按片段查找（片段之间要求顺序出现），仍找不到的列入 missing。
 * @param {string[]} texts 各段原文
 * @param {string[]} quotations 引文列表
 * @returns {{ ranges: Array<Array<{start:number,end:number,quote:number}>>, found: number[], partial: number[], missing: number[] }}
 *   ranges 按原文段落分组；found/partial/missing 为引文序号
 */
export function locateQuotations(texts = [], quotations = []) {
  const sources = texts.map((text) => compact(String(text ?? "")));
  const ranges = texts.map(() => []);
  const found = [], partial = [], missing = [];
  quotations.forEach((quotation, quote) => {
    for (let s = 0; s < sources.length; s += 1) {
      const hit = findVerbatim(sources[s], quotation.replace(EDGE_PUNCTUATION, ""));
      if (hit) { ranges[s].push({ start: hit.start, end: hit.end, quote }); found.push(quote); return; }
    }
    const fragments = quotationFragments(quotation);
    if (fragments.length) {
      for (let s = 0; s < sources.length; s += 1) {
        const hits = [];
        let from = 0;
        for (const fragment of fragments) {
          const hit = findVerbatim(sources[s], fragment, from);
          if (!hit) continue;
          hits.push({ start: hit.start, end: hit.end, quote });
          from = hit.next;
        }
        if (hits.length) { ranges[s].push(...hits); found.push(quote); partial.push(quote); return; }
      }
    }
    missing.push(quote);
  });
  return { ranges, found, partial, missing };
}

/**
 * 叠加“名称高亮”与“所选记载引文定位”两层标记，切分为连续片段。
 * @param {string} value 原文
 * @param {string[]} terms 名称高亮词
 * @param {Array<{start:number,end:number,quote:number}>} quoteRanges 引文区间
 * @returns {Array<{ text: string, highlighted: boolean, located?: boolean, quote?: number }>} 片段
 */
export function layeredSegments(value, terms = [], quoteRanges = []) {
  const text = String(value ?? "");
  const named = new Uint8Array(text.length);
  for (const { start, end } of highlightRanges(text, terms)) named.fill(1, start, end);
  const quoteAt = new Int32Array(text.length).fill(-1);
  for (const { start, end, quote } of quoteRanges || []) {
    for (let i = Math.max(0, start); i < Math.min(text.length, end); i += 1) if (quoteAt[i] < 0) quoteAt[i] = quote;
  }
  const parts = [];
  for (let i = 0; i < text.length; i += 1) {
    const highlighted = Boolean(named[i]), quote = quoteAt[i];
    const last = parts.at(-1);
    if (last && last.highlighted === highlighted && (last.quote ?? -1) === quote) { last.text += text[i]; continue; }
    parts.push(quote >= 0 ? { text: text[i], highlighted, located: true, quote } : { text: text[i], highlighted });
  }
  return parts;
}
