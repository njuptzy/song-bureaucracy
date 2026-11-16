/**
 * 同级当年无变化机构自动折叠规则引擎：识别可合并的连续兄弟段并统计当年变化汉字徽标。
 */
// 层级视图一行同级机构的收起：当年有变化的机构照常画出（变化种类见悬停提示）；
// 当年无事的连续一段（层级视图中不论几个）合成一格，写“首名等几”，点开就地铺回。
// 变化种类取自逐年比较层级截面所得的节点变化点（node_change_marks.js），与层级图画面一致。

// 单字标注，按此先后排列：置（新置）名（改名）罢 隶（改隶）编（编制增减）下（下级有变）。
export const ROW_CHANGE_CHARS = ["置", "名", "罢", "隶", "编", "下"];
export const ROW_CHANGE_TEXT = {
  置: "新置", 名: "改名", 罢: "罢", 隶: "改隶", 编: "编制有增减", 下: "下级有变化",
};
const KIND_CHAR = {
  appear: "置", disappear: "罢", reparent: "隶",
  childAdded: "下", childRemoved: "下",
  staffAdded: "编", staffRemoved: "编", staffChanged: "编",
};

/**
 * 按预设语义优先级排列节点当年变化单字集合。
 * @param {Set<string>} chars 变化单字集合
 * @returns {string[]} 排序后的变化单字数组
 */
const sortChars = (chars) => ROW_CHANGE_CHARS.filter((char) => chars.has(char));

/**
 * 某年各机构的变化单字。
 * @param {Map<number, Array<{year:number, kinds:string[], parentsFrom?:number[]}>>} timeline 节点变化点
 * @param {number} year
 * @param {object} options
 * @param {Map<number, number>} [options.renamedFrom] 此刻改名状态：新名 → 旧名
 * @param {(id:number) => number[]} options.parentsOf 此刻的上级
 * @returns {{ chars: Map<number, string[]>, disappeared: Array<{id:number, parentsFrom:number[]}> }}
 *   disappeared 为当年罢去（不含改名换下的旧名）的机构及其原上级，供原位留虚影。
 */
export function rowYearChanges(timeline, year, { renamedFrom = new Map(), parentsOf }) {
  const marks = new Map();
  const add = (id, char) => {
    if (!marks.has(id)) marks.set(id, new Set());
    marks.get(id).add(char);
  };
  const renamedOld = new Set(renamedFrom.values());
  const disappeared = [];
  const changedWithParents = [];
  for (const [id, changes] of timeline || []) {
    const change = (changes || []).find((item) => item.year === year);
    if (!change) continue;
    // 改名：旧名消失、新名出现是同一机构，旧名不另记“罢”，新名记“名”。
    if (change.kinds.includes("disappear") && renamedOld.has(id)) continue;
    for (const kind of change.kinds) {
      const char = kind === "appear" && renamedFrom.has(id) ? "名" : KIND_CHAR[kind];
      if (char) add(id, char);
    }
    if (change.kinds.includes("disappear")) {
      disappeared.push({ id, parentsFrom: change.parentsFrom || [] });
      changedWithParents.push(change.parentsFrom || []);
    } else {
      changedWithParents.push(parentsOf(id));
      if (change.kinds.includes("reparent")) changedWithParents.push(change.parentsFrom || []);
    }
  }
  // 任何一级下级有变，沿上级链一路标“下”，变化所在的分支才不会被收起。
  const seen = new Set();
  const stack = changedWithParents.flat();
  while (stack.length) {
    const parent = stack.pop();
    if (parent == null || seen.has(parent)) continue;
    seen.add(parent);
    add(parent, "下");
    stack.push(...parentsOf(parent));
  }
  const chars = new Map([...marks].map(([id, set]) => [id, sortChars(set)]));
  return { chars, disappeared };
}

/**
 * 把一行同级节点中连续的无事段合成一格。
 * @param {Array<{id:any}>} nodes 按原次序排好的同级节点
 * @param {(node) => boolean} isKept 必须单独画出的节点
 * @param {object} [options]
 * @param {number} [options.minRun=3] 少于此数的无事段不合并
 * @param {(key:string) => boolean} [options.isOpen] 已点开的段
 * @param {string} [options.parentKey] 该行所属上级，用于生成段的键
 * @param {(node) => any} [options.groupOf] 所属分段；合并格不跨分段
 * @returns {Array} 原节点与 { isRun:true, key, members } 混排
 */
export function collapseRuns(nodes, isKept, {
  minRun = 3, isOpen = () => false, parentKey = "", groupOf = () => null,
} = {}) {
  const result = [];
  let run = [];
  const flush = () => {
    if (!run.length) return;
    const key = `${parentKey}|${run[0].id}`;
    if (run.length < minRun || isOpen(key)) result.push(...run);
    else result.push({ isRun: true, key, members: run });
    run = [];
  };
  for (const node of nodes) {
    if (run.length && groupOf(node) !== groupOf(run[0])) flush();
    if (isKept(node)) {
      flush();
      result.push(node);
    } else {
      run.push(node);
    }
  }
  flush();
  return result;
}

// 同级排序：先按确定性分段（确定、推定、可能、弱推定，从左到右）；段内无变化的在前（合成一格），
// 单独画出的在后；各自再按归入该上级的先后，同年归入的保持原有次序（辞典页码）。
export const ROW_STATE_ORDER = ["certain", "presumed", "possible", "weak"];

/**
 * 机构此刻连续挂在某上级（或作为无上级的根）名下的起始年：取不晚于 year 的最后一次
 * 新置或改隶且其后上级包含该上级的年份；一直在则为 -Infinity。
 * @param {Array<{year:number, kinds:string[], parentsTo?:number[]}>} changes 该机构的变化点
 * @param {number|null} parentId 上级；null 表示根
 * @param {number} year
 */
export function joinYearUnder(changes, parentId, year) {
  let joined = -Infinity;
  for (const change of changes || []) {
    if (change.year > year) continue;
    if (!change.kinds.includes("appear") && !change.kinds.includes("reparent")) continue;
    const parents = change.parentsTo || [];
    const under = parentId == null ? parents.length === 0 : parents.includes(parentId);
    if (under && change.year > joined) joined = change.year;
  }
  return joined;
}

/** 按确定性分段，段内无变化的在前，再按归入先后排列；排序稳定，平局保持原次序。 */
export function orderRow(nodes, { stateOf, joinOf, isKept = () => false }) {
  const rank = (node) => {
    const index = ROW_STATE_ORDER.indexOf(stateOf(node));
    return index < 0 ? 0 : index;
  };
  return nodes
    .map((node, index) => ({ node, index, rank: rank(node), kept: isKept(node) ? 1 : 0, join: joinOf(node) }))
    .sort((a, b) => a.rank - b.rank || a.kept - b.kept || a.join - b.join || a.index - b.index)
    .map((item) => item.node);
}

const DIGITS = "零一二三四五六七八九";

/** 1–999 的中文计数：4 → 四，18 → 十八，37 → 三十七，105 → 一百零五。 */
export function chineseCount(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n <= 0) return String(value);
  if (n >= 1000) return String(n);
  const hundreds = Math.floor(n / 100);
  const tens = Math.floor((n % 100) / 10);
  const ones = n % 10;
  let text = "";
  if (hundreds) text += `${DIGITS[hundreds]}百`;
  if (tens) text += `${tens === 1 && !hundreds ? "" : DIGITS[tens]}十`;
  else if (hundreds && ones) text += "零";
  if (ones) text += DIGITS[ones];
  return text;
}

/** 合并格的名称：首个机构名加个数，如“内剥马务等四”；只有一个时就写其名。 */
export function runTitle(firstTitle, count) {
  return count > 1 ? `${firstTitle}等${chineseCount(count)}` : firstTitle;
}
