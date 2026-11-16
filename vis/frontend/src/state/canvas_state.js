/**
 * 画布浏览状态本地持久化消毒与读写工具：清洗视图模式、年份范围、选中实体及层级展开路径，防止脏缓存破坏状态契约。
 */
import { readJSON, writeJSON } from './persistence.js';
import {normalizeWindow} from '../layout/timeline_viewport.js';
export const CANVAS_STATE_STORAGE_KEY = "song-bureaucracy:canvas-state:v1";

const CANVAS_STATE_VERSION = 1;
const VIEW_MODES = new Set(["hierarchy", "composition"]);

/**
 * 校验并返回有限数值，非法值返回 `null`。
 * @param {any} value 待校验值
 * @returns {number|null} 有限数值或 `null`
 */
function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * 校验并返回合法的数值型实体/关系 ID。
 * @param {any} value 待校验值
 * @returns {number|null} 数值 ID 或 `null`
 */
function finiteId(value) {
  const number = finiteNumber(value);
  return number == null ? null : number;
}

// 层级树节点既有实体 id（数字），也有虚拟分类/分组 id（字符串）。
/**
 * 规范化层级树节点 ID（支持长度受限的虚拟节点字符串 ID 或数值实体 ID）。
 * @param {any} value 原始节点标识
 * @returns {string|number|null} 合法节点 ID 或 `null`
 */
function nodeId(value) {
  if (typeof value === "string") {
    const text = value.trim();
    return text && text.length <= 200 ? text : null;
  }
  return finiteId(value);
}

/**
 * 去重、过滤并截断节点 ID 数组。
 * @param {any} value 原始数组
 * @param {number} [limit=500] 最大保留元素数
 * @returns {Array<string|number>} 清洗后的节点 ID 列表
 */
function nodeIdList(value, limit = 500) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(nodeId).filter((id) => id != null))].slice(0, limit);
}

const HIERARCHY_ID_LIST_KEYS = [
  "expandedHierarchyPath",
  "collapsedHierarchyIds",
  "expandedInstitutionGroupIds",
  "expandedSubordinateGroupIds",
];
const HIERARCHY_ID_KEYS = [
  "lastExpandedHierarchyId",
  "lastExpandedInstitutionGroupId",
  "lastExpandedSubordinateGroupId",
  "expandedDetailId",
  "inlineDetailOfficialId",
];

/**
 * 清洗并白名单校验层级视图展开状态子对象。
 * @param {any} value 原始展开状态
 * @returns {object|null} 合法的展开状态对象或 `null`
 */
export function sanitizeHierarchyExpansion(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const state = {};
  for (const key of HIERARCHY_ID_LIST_KEYS) state[key] = nodeIdList(value[key]);
  for (const key of HIERARCHY_ID_KEYS) state[key] = nodeId(value[key]);
  return state;
}

/**
 * 清洗画布整体持久化状态（将已退役的 `'evolution'` 模式安全归一为 `'hierarchy'`）。
 * @param {any} value 原始持久化状态对象
 * @returns {object|null} 清洗后的画布状态对象
 */
export function sanitizeCanvasState(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;

  const state = {};
  if (VIEW_MODES.has(value.viewMode)) state.viewMode = value.viewMode;
  if (value.viewMode === "evolution") state.viewMode = "hierarchy";

  if (Array.isArray(value.selectedRange) && value.selectedRange.length >= 2) {
    const start = finiteNumber(value.selectedRange[0]);
    const end = finiteNumber(value.selectedRange[1]);
    if (start != null && end != null) {
      state.selectedRange = [Math.min(start, end), Math.max(start, end)];
    }
  }

  // 月内时刻只属于单年快照，不能跨年或从字符串猜测。
  if (value.intraYearMoment === null) {
    state.intraYearMoment = null;
  } else {
    const moment = finiteNumber(value.intraYearMoment);
    if (moment != null
      && state.selectedRange?.[0] === state.selectedRange?.[1]
      && Math.floor(moment) === state.selectedRange?.[0]) {
      state.intraYearMoment = moment;
    }
  }

  if (Array.isArray(value.timelineWindow) && value.timelineWindow.length===2 && value.timelineWindow.every(Number.isFinite)) {
    state.timelineWindow=normalizeWindow(value.timelineWindow);
  }
  if (value.timelineVisibility && typeof value.timelineVisibility==='object') {
    state.timelineVisibility={};
    for(const key of ['evolution','affiliation','staff','duty','undated']) {
      if(typeof value.timelineVisibility[key]==='boolean')state.timelineVisibility[key]=value.timelineVisibility[key];
    }
    if(['evolution','affiliation','staff','duty'].every(key=>state.timelineVisibility[key]===false))state.timelineVisibility.evolution=true;
  }
  if (typeof value.timelineSelectionActive === "boolean") {
    state.timelineSelectionActive = value.timelineSelectionActive;
  }
  // 右栏面板是“当前页面”的一部分：刷新后保持在依据/待归类页。
  for (const key of ["recordDetailsOpen", "pendingOpen"]) {
    if (typeof value[key] === "boolean") state[key] = value[key];
  }

  for (const key of ["selectedId", "compositionFocusId", "observedId"]) {
    if (value[key] === null) {
      state[key] = null;
      continue;
    }
    const id = finiteId(value[key]);
    if (id != null) state[key] = id;
  }

  if (typeof value.selectedCategory === "string" && value.selectedCategory.trim()) {
    state.selectedCategory = value.selectedCategory.trim();
  }
  if (typeof value.spaceAwareExpansion === "boolean") {
    state.spaceAwareExpansion = value.spaceAwareExpansion;
  }
  if (typeof value.rowCollapseEnabled === "boolean") {
    state.rowCollapseEnabled = value.rowCollapseEnabled;
  }
  if (typeof value.showVirtualNodes === "boolean") {
    state.showVirtualNodes = value.showVirtualNodes;
  }
  const hierarchyExpansion = sanitizeHierarchyExpansion(value.hierarchyExpansion);
  if (hierarchyExpansion) state.hierarchyExpansion = hierarchyExpansion;
  return Object.keys(state).length ? state : null;
}

/**
 * 从存储后端读取当前版本号匹配的画布持久化状态。
 * @param {Storage} [storage] 存储接口
 * @returns {object|null} 恢复的状态对象或 `null`
 */
export function readCanvasState(storage) {
  const payload = readJSON(CANVAS_STATE_STORAGE_KEY, null, storage);
  return payload?.version === CANVAS_STATE_VERSION ? sanitizeCanvasState(payload.state) : null;
}

/**
 * 清洗并将当前画布导航状态写入存储后端。
 * @param {object} value 待保存的画布状态
 * @param {Storage} [storage] 存储接口
 * @returns {boolean} 是否成功保存
 */
export function writeCanvasState(value, storage) {
  const state = sanitizeCanvasState(value);
  return Boolean(state) && writeJSON(CANVAS_STATE_STORAGE_KEY, { version: CANVAS_STATE_VERSION, state }, storage);
}
