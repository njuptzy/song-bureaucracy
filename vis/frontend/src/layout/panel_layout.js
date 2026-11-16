/**
 * 1920×1080 标准设计画板常量与视口等比居中适配纯函数。
 */
// One artboard and xMidYMid meet mapping for hierarchy, evolution and overlays.
export const DESIGN_CANVAS=Object.freeze({width:1920,height:1080});
export const DESIGN_VIEW_BOX=`0 0 ${DESIGN_CANVAS.width} ${DESIGN_CANVAS.height}`;
/**
 * 计算给定容器宽高下保持 1920×1080 比例的缩放因子与居中留白偏移。
 * @param {number} width 容器像素宽度
 * @param {number} height 容器像素高度
 * @returns {{ scale: number, offsetX: number, offsetY: number }} 缩放比与偏移量
 */
export function fitDesignCanvas(width,height){
 const scale=Math.max(0,Math.min(width/DESIGN_CANVAS.width,height/DESIGN_CANVAS.height));
 return {scale,offsetX:(width-DESIGN_CANVAS.width*scale)/2,offsetY:(height-DESIGN_CANVAS.height*scale)/2};
}

/**
 * 清洗左栏 `category`、`filter`、`detail` 三个区段的自定义高度偏移值。
 * @param {any} value 原始区段尺寸配置
 * @returns {{ category: number, filter: number, detail: number|null }} 规范化后的区段偏移对象
 */
/**
 * 左栏内部折叠区段分隔线拖拽边界裁剪与偏好值消毒纯函数。
 */
export function normalizeSectionSizes(value) {
  const clean = (n, fallback) => typeof n === 'number' && Number.isFinite(n) ? Math.max(-900, Math.min(900, n)) : fallback;
  return { category: clean(value?.category, 0), filter: clean(value?.filter, 0), detail: clean(value?.detail, null) };
}
/**
 * 将分隔线拖拽目标 Y 坐标限制在相邻两区段最小高度决定的上下界之间。
 * @param {number} y 指针目标 Y 坐标
 * @param {number} min 允许上界 Y
 * @param {number} max 允许下界 Y
 * @returns {number|null} 合法边界坐标或区间退化时的 `null`
 */
export function clampSectionBoundary(y, min, max) {
  return max < min || !Number.isFinite(y) ? null : Math.max(min, Math.min(max, y));
}

/**
 * 机构沿革多选聚焦（Shift 多机构选中）在右侧制度与关系面板中的联合展示与跨机构共享关系去重工具。
 */
// null means legacy/single-detail mode; [] is an explicit cleared focus set.
/**
 * 从画布上报的沿革视图状态中提取有效正整数聚焦机构 ID 列表。
 * @param {object|null} state 画布状态对象
 * @returns {number[]|null} 去重聚焦机构 ID 数组或非沿革态下的 `null`
 */
export function focusIdsFromCanvas(state) {
  const isEvolution = state?.institutionEvolutionView ?? state?.sansiView;
  const viewState = state?.evolutionViewState ?? state?.sansiViewState;
  if (!isEvolution || (state?.viewMode && state.viewMode !== 'hierarchy')
    || !Array.isArray(viewState?.focusIds)) return null;
  return [...new Set(viewState.focusIds.map(Number)
    .filter(id => Number.isSafeInteger(id) && id > 0))];
}
/**
 * 判定单条关系在多聚焦机构集合中属于内部互连（`between`）还是与集合外机构关联（`external`）。
 * @param {{ sourceId?: number|null, targetId?: number|null }} relation 关系条目
 * @param {Array<number|string>} ids 当前聚焦机构 ID 列表
 * @returns {'between'|'external'|null} 聚焦关系作用域分类
 */
export function focusRelationScope(relation, ids) {
  const selected = new Set(ids.map(Number));
  const source = relation.sourceId == null ? null : Number(relation.sourceId);
  const target = relation.targetId == null ? null : Number(relation.targetId);
  if (source == null || target == null) return 'unknown';
  if (selected.has(source) && selected.has(target)) return 'internal';
  return 'external';
}
// One stored relationship may occur in each selected endpoint's detail response.
// Show it once, preserving direction and evidence instead of merging by names.
/**
 * 对多聚焦机构关系分组去重（避免两聚焦机构间的同一条关系在列表重复出现两次）并标注作用域。
 * @param {Array<object>} groups 原始关系分组列表
 * @param {Array<number|string>} ids 当前聚焦机构 ID 列表
 * @returns {Array<object>} 去重并补充统计后的关系分组列表
 */
export function uniqueFocusRelationGroups(groups, ids) {
  const seen = new Set();
  return groups.map(group => {
    let duplicateCount = 0;
    const rows = group.rows.filter(row => {
      const key = String(row.id);
      if (seen.has(key)) { duplicateCount++; return false; }
      seen.add(key); return true;
    }).map(row => ({ ...row, focusScope: focusRelationScope(row, ids) }));
    return { ...group, rows, duplicateCount };
  });
}

/**
 * 右侧古籍原文侧栏宽度裁剪与主画布右边界让位坐标纯函数。
 */
// Same native design-unit width as the left sidebar at its default setting.
export const SOURCE_SIDEBAR_DEFAULT_WIDTH = 467.5 - 80 - 79.61;
export const SOURCE_SIDEBAR_MIN_WIDTH = 268;
export const SOURCE_SIDEBAR_MAX_WIDTH = 600;
/**
 * 将右侧栏请求宽度限制在设计最小与最大宽度之间。
 * @param {number} value 请求的设计像素宽度
 * @returns {number} 合法侧栏宽度
 */
export function clampSourceSidebarWidth(value) {
  return Number.isFinite(value) ? Math.min(SOURCE_SIDEBAR_MAX_WIDTH, Math.max(SOURCE_SIDEBAR_MIN_WIDTH, value)) : SOURCE_SIDEBAR_DEFAULT_WIDTH;
}
/**
 * 计算右侧栏在展开或折叠为窄书签态下的 1920×1080 画板矩形坐标。
 * @param {boolean} collapsed 是否处于收起态
 * @param {boolean} [evolution=false] 是否处于沿革布局顶部高度
 * @param {number} [requestedWidth] 展开宽度
 * @returns {{ x: number, y: number, width: number, height: number }} 侧栏设计坐标矩形
 */
export function sourceSidebarBounds(collapsed, evolution = false, requestedWidth = SOURCE_SIDEBAR_DEFAULT_WIDTH) {
  const right = evolution ? 1908 : 1830;
  const top = evolution ? 133 : 64;
  const width = collapsed ? 20 : clampSourceSidebarWidth(requestedWidth);
  const height = collapsed ? 64 : 1024 - top;
  const y = collapsed ? top + (1024 - top - height) / 2 : top;
  return { x: right - width, y, width, height };
}
/**
 * 计算右侧栏开合后左侧主可视化区域可用的右边界 X 坐标。
 * @param {boolean} open 右侧栏是否展开
 * @param {number} width 右侧栏宽度
 * @returns {number} 主区域右边界 X 坐标
 */
export function sourceMainRight(open, width) {
  return sourceSidebarBounds(!open, false, width).x - (open ? 18 : 4);
}
