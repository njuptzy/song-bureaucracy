// 正式编制图的数量口径：只合计明确员额；未载、区间及约数不产生占位人数。
// 返回独立模型，原始编制、原文与层级路径仍保留，供非定量清单查阅。
const DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNITS = { 十: 10, 百: 100, 千: 1000 };

function chineseInteger(text) {
  if ([...text].every((char) => char in DIGITS)) {
    // 连写“二三人”可能是二至三人，不能当作二十三；带〇/零的逐位数字可确认。
    if (text.length > 1 && !/[零〇]/.test(text)) return null;
    return Number([...text].map((char) => DIGITS[char]).join(''));
  }
  if (text.includes('万')) {
    const parts = text.split('万');
    if (parts.length !== 2 || !parts[0]) return null;
    const high = chineseInteger(parts[0]);
    const low = parts[1] ? chineseInteger(parts[1]) : 0;
    return high != null && low != null && low < 10000 ? high * 10000 + low : null;
  }
  let sum = 0;
  let pending = null;
  let previousUnit = Infinity;
  for (const char of text) {
    if (char in DIGITS) {
      const digit = DIGITS[char];
      if (pending !== null && pending !== 0) return null;
      pending = digit;
    } else if (char in UNITS) {
      const unit = UNITS[char];
      if (unit >= previousUnit || pending === 0 || (pending === null && unit !== 10)) return null;
      sum += (pending ?? 1) * unit;
      previousUnit = unit;
      pending = null;
    } else return null;
  }
  return sum + (pending ?? 0);
}

function classify(raw) {
  const text = String(raw ?? '').trim();
  if (!text || /^(?:未知|未载|未詳|未详|不详|不明|员额未载|員額未載|—|-|null)$/i.test(text)) {
    return { kind: 'missing', value: null, reason: '员额未载' };
  }
  const amount = text.replace(/[人名员員]$/, '').trim();
  let value = null;
  if (/^\d+$/.test(amount)) value = Number(amount);
  else if (/^[零〇一二两兩三四五六七八九十百千万]+$/.test(amount)) value = chineseInteger(amount);
  if (Number.isSafeInteger(value) && value >= 0) return { kind: 'exact', value, reason: '' };
  return { kind: 'nonexact', value: null, reason: '区间、约数或其他非确数员额' };
}

// Vue 的 reactive staff edges 是 Proxy，structuredClone 会抛 DataCloneError。
// 模型仅包含可枚举数据；逐字段复制同时保留共享引用，避免修改上游快照。
function cloneModelData(value, seen = new WeakMap()) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value);
  const copy = Array.isArray(value) ? [] : {};
  seen.set(value, copy);
  for (const key of Object.keys(value)) copy[key] = cloneModelData(value[key], seen);
  return copy;
}

function summarize(owner) {
  const records = (owner.staff || []).map((edge, index) => ({
    edge,
    officialId: edge.official,
    title: owner.staffItems?.[index]?.title || '',
    raw: edge.staff_quota,
    ...classify(edge.staff_quota),
  }));
  const exact = records.filter((record) => record.kind === 'exact');
  const noStaff = records.length === 0;
  const exactZero = !noStaff && exact.length === records.length && exact.every((record) => record.value === 0);
  return {
    value: exact.reduce((total, record) => total + record.value, 0),
    knownCount: exact.length,
    missingCount: records.length - exact.length,
    nonExactCount: records.filter((record) => record.kind === 'nonexact').length,
    noStaff,
    exactZero,
    records,
    reasons: noStaff ? ['无编制记录'] : exactZero ? ['明确记载0人'] : [...new Set(records.map((record) => record.reason).filter(Boolean))],
  };
}

export function prepareCompositionQuotas(source) {
  if (!source) return { model: null, totalKnown: 0, unquantified: [] };
  const model = cloneModelData(source);
  const unquantified = [];
  const annotate = (node, path) => {
    node.quotaSummary = summarize(node);
    const summary = node.quotaSummary;
    if (summary.noStaff || summary.missingCount || summary.exactZero) {
      unquantified.push({
        id: node.id, title: node.title, path,
        summary, staffText: node.staffText || '', staffItems: node.staffItems || [],
        records: summary.records, reasons: summary.reasons,
      });
    }
    return summary.value;
  };
  const walk = (node, parentPath) => {
    const path = [...parentPath, node.title];
    const own = annotate(node, path);
    const children = (node.children || node.columns || []).map((child) => walk(child, path));
    node.totalKnown = own + children.reduce((total, child) => total + child.totalKnown, 0);
    node.children = children.filter((child) => child.totalKnown > 0);
    if ('columns' in node) node.columns = node.children;
    return node;
  };
  model.selfColumn ||= { ...model.focus, staff: [], staffItems: [], staffText: '编制未载' };
  const focusPath = [model.focus.title];
  const own = annotate(model.selfColumn, focusPath);
  model.selfColumn.totalKnown = own;
  const sections = (model.sections || []).map((node) => walk(node, focusPath));
  const totalKnown = own + sections.reduce((total, node) => total + node.totalKnown, 0);
  model.sections = sections.filter((node) => node.totalKnown > 0);
  model.totalKnown = totalKnown;
  return { model, totalKnown, unquantified };
}
