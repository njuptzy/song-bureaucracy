/**
 * 从 `R<id>` 格式的证据键中提取数字关系 ID。
 * @param {string} key 证据键字符串
 * @returns {number|null} 关系数字 ID 或 `null`
 */
/**
 * 关系证据原文与端点辞典词条合并组装工具：优先呈现关系自身引文出处，必要时并列两端实体词条供对照。
 */
function relationIdFromKey(key) {
  const match = /^R(\d+)$/.exec(String(key || ""));
  return match ? Number(match[1]) : null;
}

// plain：不加“【来源词条n】”与书名页码标题行，每段正文末尾注一行“——《宋代官制辞典》第n页“某”条”。
/**
 * 汇总指定关系证据键集合关联的原始引用与来源辞典词条正文。
 * @param {object} [data={}] 核心数据集
 * @param {string[]} [evidenceKeys=[]] `R<id>` 证据键数组
 * @param {{ plain?: boolean }} [options={}] 是否输出纯文本格式
 * @returns {object} 关系来源状态、计数与正文内容
 */
export function relationshipSourceOriginal(data = {}, evidenceKeys = [], { plain = false } = {}) {
  const relationIds = [...new Set(
    (evidenceKeys || []).map(relationIdFromKey).filter((id) => id != null),
  )];
  if (!relationIds.length) {
    return {
      status: "unavailable",
      count: 0,
      text: "当前变化没有可追溯的关系记录。",
    };
  }

  const sources = data.relationshipSources || {};
  if (relationIds.some((id) => !Object.prototype.hasOwnProperty.call(sources, String(id)))) {
    return {
      status: "loading",
      count: 0,
      text: "正在读取该关系的来源词条原文…",
    };
  }

  const records = relationIds.flatMap((id) => sources[String(id)] || []);
  const seenEntries = new Set();
  const originals = [];
  const bodies = [];
  records.forEach((record) => {
    (record.entries || []).forEach((entry) => {
      const text = String(entry.originalText || entry.text || "").trim();
      if (!text) return;
      const key = `${entry.id || ""}|${entry.title || ""}|${entry.page || ""}|${text}`;
      if (seenEntries.has(key)) return;
      seenEntries.add(key);
      const page = entry.page == null || entry.page === "" ? "" : `（第${entry.page}页）`;
      originals.push(`《宋代官制辞典》“${entry.title || "未题名词条"}”${page}\n${text}`);
      // 词条另有“别称：”“编制：”等分项时，正文也标“正文：”，免得正文看起来像无标注的附属文字
      const main = String(entry.text || "").trim();
      const labeled = main && text !== main && text.startsWith(main) ? `正文：${text}` : text;
      bodies.push(`${labeled}\n——《宋代官制辞典》${entry.page == null || entry.page === "" ? "" : `第${entry.page}页`}“${entry.title || "未题名词条"}”条`);
    });
  });
  if (originals.length && plain) {
    return { status: "matched", count: bodies.length, text: bodies.join("\n\n") };
  }
  if (originals.length) {
    return {
      status: "matched",
      count: originals.length,
      text: originals.map((text, index) => (
        `【来源词条${index + 1}】\n${text}`
      )).join("\n\n———————— 下一条来源词条 ————————\n\n"),
    };
  }

  const sourceLabels = [...new Set(records.map((record) => {
    const page = record.sourcePage ? `（第${record.sourcePage}页）` : "";
    return `${record.sourceEntry || "未标题来源"}${page}`;
  }))];
  return {
    status: "unmatched",
    count: 0,
    text: sourceLabels.length
      ? `构建记录标注来源为${sourceLabels.join("、")}，但未匹配到可展示的完整辞典词条原文。`
      : "该关系没有 BuildRecords 来源记录，无法展示完整词条原文。",
  };
}

// 端点 id 是实体 id，来源 id 是辞典 id，不能跨表按 id 去重。
/**
 * 按角色去重合并关系直接引用词条与主客体两端实体的辞典词条列表。
 * @param {object} data 核心数据集
 * @param {string[]} evidenceKeys 证据键列表
 * @param {Array<object>} [endpoints=[]] 关系两端实体列表
 * @returns {Array<object>} 合并后的辞典词条数组
 */
export function mergedRelationshipEntries(data, evidenceKeys, endpoints = []) {
  const entries = [];
  function add(entry, role) {
    const title = String(entry.title || '').trim();
    const page = entry.page == null ? '' : String(entry.page).trim();
    const text = String(entry.originalText || entry.text || '').trim();
    const existing = entries.find(row => title && row.title === title
      && (!page || !row.page || row.page === page));
    if (existing) {
      if (!existing.roles.includes(role)) existing.roles.push(role);
      if (!existing.text) existing.text = text;
      if (!existing.page) existing.page = page;
      existing.imagePages = [...new Set([...existing.imagePages,...(entry.imagePages || [])])];
    } else entries.push({title,page,text,imagePages:entry.imagePages || [],roles:[role]});
  }
  for (const key of evidenceKeys || []) {
    const id = relationIdFromKey(key);
    if (id == null) continue;
    for (const source of data.relationshipSources?.[id] || []) {
      for (const entry of source.entries || []) add(entry,'关系来源');
    }
  }
  for (const entry of endpoints) add(entry,'端点');
  return entries;
}
