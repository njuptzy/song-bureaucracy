/**
 * 界面布局与本地缓存偏好读写层：管理左栏宽度、区段高度、原文侧栏折叠态、CBDB 面板状态及节点变化缓存的持久化与旧键迁移。
 */
import { readText, writeText, readJSON, writeJSON, readMigrated } from './persistence.js';
import { DESIGN_TOKENS } from '../design/tokens.js';
import { normalizeSectionSizes } from '../layout/left_section_resize.js';
import { clampSourceSidebarWidth, SOURCE_SIDEBAR_DEFAULT_WIDTH } from '../layout/source_sidebar_layout.js';

export const PREFERENCE_KEYS = Object.freeze({
  leftColumn: 'song-left-column-extra-v2',
  leftSections: 'song-left-section-sizes-v1',
  sidebarWidth: 'song-source-sidebar-width-v1',
  sidebarCollapsed: 'song-source-sidebar-collapsed-v1',
  cbdbFolded: 'song-cbdb-panel-folded-v1',
  nodeChanges: 'song-bureaucracy:node-change-timeline:v1',
  dismissedPending: 'song-timeline-pending-dismissed:v1',
  paneLayout: 'song-timeline-pane-layout-v1',
});
const left = DESIGN_TOKENS.left;
/**
 * 将左栏额外拓宽像素值裁剪至设计允许的最小与最大边界内。
 * @param {number} value 原始拓宽值
 * @returns {number} 裁剪后的合法拓宽值
 */
const clampLeft = value => Math.max(left.extraMin, Math.min(left.extraMax, value));
/**
 * 读取左栏额外拓宽偏移量（兼容旧版本存储键自动迁移）。
 * @param {Storage} [storage] 存储后端
 * @returns {number} 左栏额外宽度偏移
 */
export function readLeftColumnExtra(storage) {
  return clampLeft(readMigrated(PREFERENCE_KEYS.leftColumn, {
    fallback: left.extraDefault, decode: Number, valid: Number.isFinite,
    legacy: [{ key: 'song-left-column-extra', decode: raw => Number(raw) > 0 ? Number(raw) : left.extraDefault }],
  }, storage));
}
/**
 * 持久化保存左栏额外拓宽偏移量。
 * @param {number} value 待写入的拓宽像素值
 * @param {Storage} [storage] 存储后端
 * @returns {boolean} 是否成功写入
 */
export function writeLeftColumnExtra(value, storage) {
  return Number.isFinite(value) && writeText(PREFERENCE_KEYS.leftColumn, clampLeft(value), storage);
}
/**
 * 读取并规范化左栏各折叠区段（分类、筛选、详情）的自定义尺寸比例。
 * @param {Storage} [storage] 存储后端
 * @returns {object} 规范化后的区段尺寸对象
 */
export const readSectionSizes = storage => normalizeSectionSizes(readJSON(PREFERENCE_KEYS.leftSections, null, storage));
/**
 * 持久化保存左栏各区段的自定义尺寸。
 * @param {object} value 区段尺寸配置
 * @param {Storage} [storage] 存储后端
 * @returns {boolean} 是否成功写入
 */
export const writeSectionSizes = (value, storage) => writeJSON(PREFERENCE_KEYS.leftSections, normalizeSectionSizes(value), storage);
/**
 * 读取右侧古籍原文侧栏宽度并裁剪至合法区间。
 * @param {Storage} [storage] 存储后端
 * @returns {number} 侧栏设计宽度
 */
export function readSourceSidebarWidth(storage) {
  const raw = readText(PREFERENCE_KEYS.sidebarWidth, null, storage);
  return raw === null ? SOURCE_SIDEBAR_DEFAULT_WIDTH : clampSourceSidebarWidth(Number(raw));
}
/**
 * 持久化保存右侧古籍原文侧栏宽度。
 * @param {number} value 侧栏宽度值
 * @param {Storage} [storage] 存储后端
 * @returns {boolean} 是否成功写入
 */
export const writeSourceSidebarWidth = (value, storage) => writeText(PREFERENCE_KEYS.sidebarWidth, clampSourceSidebarWidth(value), storage);
/**
 * 读取右侧古籍原文侧栏是否处于收起状态（默认收起）。
 * @param {Storage} [storage] 存储后端
 * @returns {boolean} 是否收起
 */
export const readSourceSidebarCollapsed = storage => readText(PREFERENCE_KEYS.sidebarCollapsed, null, storage) !== 'false';
/**
 * 持久化保存右侧古籍原文侧栏收起状态。
 * @param {boolean} value 是否收起
 * @param {Storage} [storage] 存储后端
 * @returns {boolean} 是否成功写入
 */
export const writeSourceSidebarCollapsed = (value, storage) => writeText(PREFERENCE_KEYS.sidebarCollapsed, Boolean(value), storage);
/**
 * 读取右栏 CBDB 任官面板折叠状态。
 * @param {Storage} [storage] 存储后端
 * @returns {boolean} 是否折叠
 */
export const readCbdbFolded = storage => readText(PREFERENCE_KEYS.cbdbFolded, null, storage) === 'true';
/**
 * 持久化保存右栏 CBDB 任官面板折叠状态。
 * @param {boolean} value 是否折叠
 * @param {Storage} [storage] 存储后端
 * @returns {boolean} 是否成功写入
 */
export const writeCbdbFolded = (value, storage) => writeText(PREFERENCE_KEYS.cbdbFolded, Boolean(value), storage);
/**
 * 按数据集签名校验并读取本地缓存的全图机构历年变化时间线。
 * @param {string} signature 当前数据集身份签名
 * @param {Storage} [storage] 存储后端
 * @returns {Array|null} 签名匹配时返回变化条目数组，否则返回 `null`
 */
export function readNodeChangeCache(signature, storage) {
  const cached = readMigrated(PREFERENCE_KEYS.nodeChanges, {
    legacy: ['song-bureaucracy:node-change-timeline'], decode: JSON.parse, encode: JSON.stringify,
    valid: value => typeof value?.signature === 'string' && Array.isArray(value.changes),
  }, storage);
  return cached?.signature === signature ? cached.changes : null;
}
/**
 * 将计算完成的全图机构历年变化时间线连同数据签名写入本地存储。
 * @param {string} signature 数据集身份签名
 * @param {Array} changes 序列化后的变化时间线数组
 * @param {Storage} [storage] 存储后端
 * @returns {boolean} 是否成功写入
 */
export const writeNodeChangeCache = (signature, changes, storage) => writeJSON(PREFERENCE_KEYS.nodeChanges, { signature, changes }, storage);
/**
 * 读取用户已忽略的待处理提示项 ID 集合。
 * @param {Storage} [storage] 存储后端
 * @returns {Set<string|number>} 已忽略项集合
 */
export function readDismissedPending(storage) {
  return new Set(readMigrated(PREFERENCE_KEYS.dismissedPending, {
    legacy: ['song-timeline-pending-dismissed'], fallback: [], decode: JSON.parse,
    encode: JSON.stringify, valid: Array.isArray,
  }, storage));
}
/**
 * 持久化保存用户已忽略的待处理提示项集合。
 * @param {Iterable<string|number>} values 待保存的忽略项集合
 * @param {Storage} [storage] 存储后端
 * @returns {boolean} 是否成功写入
 */
export const writeDismissedPending = (values, storage) => writeJSON(PREFERENCE_KEYS.dismissedPending, [...values], storage);
/**
 * 读取工作区多面板分栏布局配置。
 * @param {Storage} [storage] 存储后端
 * @returns {object|null} 面板布局配置对象
 */
export const readPaneLayout = storage => readJSON(PREFERENCE_KEYS.paneLayout, null, storage);
/**
 * 持久化保存工作区多面板分栏布局配置。
 * @param {object} value 面板布局配置对象
 * @param {Storage} [storage] 存储后端
 * @returns {boolean} 是否成功写入
 */
export const writePaneLayout = (value, storage) => writeJSON(PREFERENCE_KEYS.paneLayout, value, storage);
