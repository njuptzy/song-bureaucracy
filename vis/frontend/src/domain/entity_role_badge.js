/**
 * 实体单字身份徽标（“统 / 机 / 官 / 吏”）判定工具：优先采用结构化人员系统字段，其次参考当年编制属性。
 */
// 详情标题前的类型徽标：统称为“统”，机构为“机”，官职实体再按人员类型分“官”“吏”。
// 库中实体只分机构、官职两类，“都料”“专知官”这类吏额也记为官职；是否为吏看人员类型字段：
// 先看当年截面里以它为官职端的编制（staff_type），再看它当年及以前最近一个时间点的 attr_officer_type，
// 再退到它在各年份的全部编制记载，都没有可判的才作官。字段含“吏、公人、职役、胥”且不含“官”者为吏；“官或公吏”之类仍作官。
const CLERK = /吏|公人|职役|胥/;

/**
 * 从人员系统或编制类型文本中识别“官”或“吏”分类。
 * @param {string} text 属性文本
 * @returns {'官'|'吏'|null} 官吏分类结果
 */
export function personnelKind(text) {
  const value = String(text || "").trim();
  if (!value) return null;
  if (value.includes("官")) return "官";
  return CLERK.test(value) ? "吏" : null;
}

/**
 * 综合多条编制边对同一官职的官吏性质记录（一致时返回对应字，官吏兼见返回 `'兼'`）。
 * @param {Array<object>} edges 编制归属边数组
 * @param {number} entityId 官职实体 ID
 * @returns {'官'|'吏'|'兼'|null} 综合判定单字
 */
function staffVerdict(edges, entityId) {
  const kinds = edges
    .filter((edge) => edge.official === entityId)
    .map((edge) => personnelKind(edge.staff_type))
    .filter(Boolean);
  if (!kinds.length) return null;
  return kinds.every((kind) => kind === "吏") ? "吏" : "官";
}

/**
 * 计算指定实体在界面搜索框与详情标题前展示的单字身份徽标。
 * @param {object|null} entity 实体对象
 * @param {object} [context={}] 当年编制边、全量编制边、时间点与统称集合上下文
 * @returns {string|null} 单字徽标（`'统'|'机'|'官'|'吏'|'兼'`）或 `null`
 */
export function entityRoleLetter(entity, { staffEdges = [], allStaffEdges = [], timepoints = [], year = null, collectiveIds = null } = {}) {
  // 统称（如“三司二十四案”）是一组机构的总称，不是单个机构，徽标作“统”
  if (entity && collectiveIds?.has?.(entity.id)) return "统";
  if (entity?.type === "机构") return "机";
  if (entity?.type !== "官职") return null;
  // 补抽的人员系统是结构化判断，优先于编制人员类型和旧的官吏类别文字
  const systems = timepoints
    .filter((point) => point.attr_system)
    .sort((a, b) => (a.year_start ?? -Infinity) - (b.year_start ?? -Infinity));
  const systemPoint = (Number.isFinite(year) ? systems.filter((point) => (point.year_start ?? -Infinity) <= year) : systems).at(-1) ?? systems[0];
  if (systemPoint) return systemPoint.attr_system === "吏人" ? "吏" : "官";
  const current = staffVerdict(staffEdges, entity.id);
  if (current) return current;
  const dated = timepoints
    .filter((point) => personnelKind(point.attr_officer_type))
    .sort((a, b) => (a.year_start ?? -Infinity) - (b.year_start ?? -Infinity));
  const upToYear = Number.isFinite(year) ? dated.filter((point) => (point.year_start ?? -Infinity) <= year) : dated;
  const point = upToYear.at(-1) ?? dated[0];
  if (point) return personnelKind(point.attr_officer_type);
  return staffVerdict(allStaffEdges, entity.id) || "官";
}
