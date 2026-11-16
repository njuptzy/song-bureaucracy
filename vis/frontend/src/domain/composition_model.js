/**
 * 编制视图数据建模工具：完成同官职编制边去重、官吏分类、员额汉数字格式化及机构-下属编制树组装。
 */
// 编制视图（画板 4-02）的数据 join 模型。
// 设计稿语义：焦点机构只作为全图大号标题，不生成重复外框；它的直属机构
// （如尚书省吏部）各自成框，每列描边框 = 一个更下级机构，列内是竖排
// 机构名与按官职类型分轨的编制文本（如“郎中一人，书令史三十五人”）。
// 本模块只做纯数据组装，不碰 DOM、不算坐标（坐标见 composition_layout.js）。
// 各层机构一律按数据原本的顺序排列：先按辞典条目行序（source_order），
// 同一条目内抽出的多个机构再按实体 id（即抽取时在原文中的先后），
// 不按名称或制度次序另排。

/**
 * 提取实体的史料原文出现次序编号（缺省返回 `Infinity`）。
 * @param {object|null} entity 实体对象
 * @returns {number} 原文排序序号
 */
function sourceOrderOf(entity) {
  const value = Number(entity?.source_order);
  return Number.isInteger(value) && value > 0 ? value : Infinity;
}

/**
 * 按史料原文出现次序及实体 ID 升序比较两个实体。
 * @param {object} first 实体 A
 * @param {object} second 实体 B
 * @returns {number} 比较差值
 */
function compareByDataOrder(first, second) {
  const orderA = sourceOrderOf(first);
  const orderB = sourceOrderOf(second);
  if (orderA !== orderB) return orderA < orderB ? -1 : 1;
  return Number(first?.id) - Number(second?.id);
}

// staff_type 中属于"吏"序列的值，排序时排在官序列之后（设计稿先官额后吏额）。
const CLERK_TYPES = new Set(["吏", "公吏"]);

const CN_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];

/**
 * 将员额数值或原文字段格式化为带“人”单位的规范标签（1–10 转为汉字数字）。
 * @param {number|string|null} quota 原始员额值
 * @returns {string} 格式化后的员额文本
 */
export function quotaLabel(quota) {
  if (quota == null || quota === "") return "";
  const num = Number(quota);
  if (Number.isInteger(num) && num >= 1 && num <= 10) return `${CN_DIGITS[num]}人`;
  if (Number.isInteger(num) && num > 10) return `${num}人`;
  const text = String(quota).trim();
  if (!text) return "";
  return /员|人$/.test(text) ? text : `${text}人`;
}

// 原设计稿右下角只定义了四种官职视觉编码。数据库里大量 staff_type 仅写作
// “官”或直接写具体差遣名称，不能擅自把它们归为职事官；无法从原值确认时
// 使用 neutral，仍显示原始文字，但不冒充四类中的任何一类。
/**
 * 根据编制类型字符串归类为职事官、差遣、阶官、吏员或中性未标类。
 * @param {string} [staffType] 编制性质文本
 * @returns {'clerk'|'dispatch'|'rank'|'office'|'neutral'} 官职性质分类标识
 */
export function officialKindOf(staffType) {
  const value = String(staffType || "").trim();
  if (!value) return "neutral";
  if (/胥|吏/.test(value)) return "clerk";
  if (/差遣/.test(value)) return "dispatch";
  if (/阶官|散官|寄禄/.test(value)) return "rank";
  if (/职事官/.test(value)) return "duty";
  return "neutral";
}

// 同一官职可能因多个时间点出现多条编制隶属边：一个官职只占一个槽，
// 优先保留带员额的边（与 BureaucracyCanvas.displayStaffFor 同规则）。
/**
 * 对同一机构下指向同一官职实体的多条编制边去重合并（优先保留信息更完整的记录）。
 * @param {Array<object>} edges 原始编制边数组
 * @param {Map<number, object>} entityMap 实体映射表
 * @returns {Array<object>} 去重后的有效官职编制边
 */
export function dedupeStaffEdges(edges, entityMap) {
  const byOfficial = new Map();
  for (const edge of edges || []) {
    const official = entityMap.get(edge.official);
    if (!official?.title?.trim() || official.type !== "官职") continue;
    const current = byOfficial.get(edge.official);
    if (!current || (!current.staff_quota && edge.staff_quota)) {
      byOfficial.set(edge.official, edge);
    }
  }
  return [...byOfficial.values()];
}

/**
 * 生成编制边排序比较器（官员排在胥吏之前，同类中按史料序与名称排序）。
 * @param {Map<number, object>} entityMap 实体映射表
 * @param {(id: number) => string} titleOf 实体名称读取函数
 * @returns {(a: object, b: object) => number} 排序比较函数
 */
function compareStaffEdges(entityMap, titleOf) {
  return (a, b) => {
    const clerkA = CLERK_TYPES.has(a.staff_type) ? 1 : 0;
    const clerkB = CLERK_TYPES.has(b.staff_type) ? 1 : 0;
    if (clerkA !== clerkB) return clerkA - clerkB;
    const quotaA = Number(a.staff_quota);
    const quotaB = Number(b.staff_quota);
    const numA = Number.isFinite(quotaA) ? quotaA : -1;
    const numB = Number.isFinite(quotaB) ? quotaB : -1;
    if (numA !== numB) return numB - numA;
    return titleOf(a.official).localeCompare(titleOf(b.official), "zh");
  };
}

/**
 * 生成单个机构经去重排序后的编制边、展示项数组与汇总文本。
 * @param {Array<object>} edges 编制边列表
 * @param {Map<number, object>} entityMap 实体映射表
 * @param {(id: number) => string} titleOf 名称查询函数
 * @param {string} [emptyText='编制未载'] 无编制记录时的占位文案
 * @returns {{ staff: Array<object>, items: Array<object>, text: string }} 机构编制汇总结构
 */
export function staffTextOf(edges, entityMap, titleOf, emptyText = "编制未载") {
  const staff = dedupeStaffEdges(edges, entityMap).sort(compareStaffEdges(entityMap, titleOf));
  const items = staff.map((edge) => {
    const quota = quotaLabel(edge.staff_quota);
    return {
      officialId: edge.official,
      title: titleOf(edge.official),
      quota,
      text: `${titleOf(edge.official)}${quota}`,
      kind: officialKindOf(edge.staff_type),
      staffType: edge.staff_type || "",
    };
  });
  return {
    staff,
    items,
    text: items.length ? items.map((item) => item.text).join("，") : emptyText,
  };
}

// focus 机构的编制视图模型：
// - selfColumn：focus 自身的直属编制（有编制才出现，设计稿里紧随大号标题）；
// - sections：焦点的全部直接下级机构（有无下级皆然），每个分节只把直接孩子
//   作为 columns，没有下级时 columns 为空；
// - focusDirectLeaves：保留字段供旧调用方读取，恒为空；
// - column.children：更深后代递归保留在直接父列内部，绝不 DFS 展平为同层列。
// 同一实体只进入第一个命中的层级位置（与 hierarchyLevels 的去重规则一致）。
/**
 * 围绕指定焦点机构递归组装自身与下属机构的完整编制视图领域模型。
 * @param {object} options 焦点机构 ID、实体映射、子机构查询与编制边查询函数
 * @returns {object|null} 编制视图模型对象
 */
export function buildCompositionModel({
  focusId,
  entityMap,
  childrenFor,
  staffFor,
  titleOf,
  emptyStaffText = "编制未载",
}) {
  const focus = entityMap.get(focusId);
  if (!focus) return null;

  const columnOf = (id) => {
    const { staff, items, text } = staffTextOf(
      staffFor(id), entityMap, titleOf, emptyStaffText
    );
    return { id, title: titleOf(id), staff, staffItems: items, staffText: text };
  };

  const childEdgesOf = (id) => {
    const byChild = new Map();
    for (const edge of childrenFor(id) || []) {
      const child = entityMap.get(edge.child);
      if (child?.type !== "机构" || byChild.has(edge.child)) continue;
      byChild.set(edge.child, edge);
    }
    return [...byChild.values()].sort((a, b) => compareByDataOrder(
      entityMap.get(a.child), entityMap.get(b.child),
    ));
  };

  const sections = [];
  const focusDirectLeaves = [];

  const buildInstitutionNode = (edge, depth, parentId, parentPathKey, ancestors) => {
    const id = edge.child;
    if (ancestors.has(id)) return null;
    const pathKey = `${parentPathKey}/${edge.id ?? `${parentId}-${id}`}`;
    const node = {
      ...columnOf(id),
      edgeId: edge.id ?? null,
      depth,
      parentId,
      parentPathKey,
      pathKey,
      children: [],
    };
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(id);
    for (const childEdge of childEdgesOf(id)) {
      const child = buildInstitutionNode(childEdge, depth + 1, id, pathKey, nextAncestors);
      if (child) node.children.push(child);
    }
    return node;
  };

  const focusPathKey = `focus:${focusId}`;
  for (const childEdge of childEdgesOf(focusId)) {
    const node = buildInstitutionNode(
      childEdge, 0, focusId, focusPathKey, new Set([focusId])
    );
    if (!node) continue;
    // 焦点的直接下级一律同级成块，不因数据里有无下级而区别对待。
    sections.push({
      ...node,
      columns: node.children,
    });
  }

  const selfStaff = staffTextOf(staffFor(focusId), entityMap, titleOf, emptyStaffText);
  const selfColumn = selfStaff.staff.length
    ? {
      id: focusId,
      title: focus.title,
      staff: selfStaff.staff,
      staffItems: selfStaff.items,
      staffText: selfStaff.text,
    }
    : null;

  return {
    focus: { id: focusId, title: focus.title },
    selfColumn,
    focusDirectLeaves,
    // 兼容旧调用方读取；语义已改为焦点附属列，不再各自生成机构块。
    looseColumns: focusDirectLeaves,
    sections,
  };
}
