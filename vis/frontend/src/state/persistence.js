import { DESIGN_TOKENS } from "../design/tokens.js";
import { normalizeSectionSizes, clampSourceSidebarWidth, SOURCE_SIDEBAR_DEFAULT_WIDTH } from "../layout/panel_layout.js";

/**
 * @module state/persistence
 * 浏览器偏好与缓存的存储边界。存储不可用时返回回退值或失败标记，
 * 不阻断界面；旧键迁移只有在新值写入并读回一致后才删除旧键。
 */

/**
 * 获取浏览器存储；兼容无 window 环境及浏览器拒绝访问的情况。
 * @param {'local'|'session'} [kind='local'] 存储作用域。
 * @param {Window|undefined} [browser=globalThis.window] 浏览器对象，可注入测试替身。
 * @returns {Storage|null} 可访问的存储对象；不存在或访问抛错时返回 null。
 */
export function browserStorage(kind = 'local', browser = globalThis.window) {
  try { return browser?.[kind === 'session' ? 'sessionStorage' : 'localStorage'] ?? null; }
  catch { return null; }
}

/**
 * 读取文本；键不存在、存储不可用或读取抛错时返回调用方的回退值。
 * @template T
 * @param {string} key 存储键。
 * @param {T} [fallback=null] 读取失败时原样返回的值。
 * @param {Storage|null} [storage=browserStorage()] 默认使用 localStorage。
 * @returns {string|T} 已保存的文本或 fallback；空字符串属于有效文本。
 */
export function readText(key, fallback = null, storage = browserStorage()) {
  try { return storage?.getItem(key) ?? fallback; }
  catch { return fallback; }
}
/**
 * 将值转成字符串并写入指定键，覆盖该键的旧内容。
 * @param {string} key 存储键。
 * @param {*} value 待保存的值，使用 String 转换。
 * @param {Storage|null} [storage=browserStorage()] 默认使用 localStorage。
 * @returns {boolean} setItem 未抛错时为 true；不代表已经读回验证。
 */
export function writeText(key, value, storage = browserStorage()) {
  try { if (!storage) return false; storage.setItem(key, String(value)); return true; }
  catch { return false; }
}
/**
 * 删除指定存储键；键原本不存在也视为成功。
 * @param {string} key 待删除的存储键。
 * @param {Storage|null} [storage=browserStorage()] 默认使用 localStorage。
 * @returns {boolean} removeItem 可调用且未抛错时为 true，否则为 false。
 */
export function removeStored(key, storage = browserStorage()) {
  try { if (!storage?.removeItem) return false; storage.removeItem(key); return true; }
  catch { return false; }
}
/**
 * 读取并解析 JSON。只检查 JSON 语法，不验证业务字段或数据版本。
 * @param {string} key 存储键。
 * @param {*} [fallback=null] 键缺失、读取失败或解析失败时的回退值。
 * @param {Storage|null} [storage=browserStorage()] 默认使用 localStorage。
 * @returns {*} JSON 解析结果或 fallback；合法的 JSON null 不触发回退。
 */
export function readJSON(key, fallback = null, storage = browserStorage()) {
  try { const raw = readText(key, null, storage); return raw === null ? fallback : JSON.parse(raw); }
  catch { return fallback; }
}
/**
 * 将值序列化为 JSON 后写入；循环引用等序列化错误不会向调用方抛出。
 * @param {string} key 存储键。
 * @param {*} value 待序列化的值。
 * @param {Storage|null} [storage=browserStorage()] 默认使用 localStorage。
 * @returns {boolean} 序列化及写入成功为 true；结果为 undefined 或失败为 false。
 */
export function writeJSON(key, value, storage = browserStorage()) {
  try { const text = JSON.stringify(value); return text !== undefined && writeText(key, text, storage); }
  catch { return false; }
}

/**
 * 优先读取有效的新键；新键无效时，按给定顺序读取并迁移第一个有效旧键。
 *
 * 迁移会写入新键，并在读回文本与编码文本一致后尝试删除命中的旧键。
 * 写入或验证失败仍返回已解码的旧值，保留旧键；不继续尝试后续旧键。
 * 新键已经有效时不清理旧键。这里的验证是文本读回比较，不是数据库事务。
 *
 * @param {string} key 新的存储键。
 * @param {Object} [options={}] 解码、有效性检查及迁移配置。
 * @param {Array<string|{key: string, decode: function(?string): *}>} [options.legacy=[]]
 *   按优先级排列的旧键，可为某个旧格式提供独立解码器。
 * @param {*} [options.fallback=null] 新旧键均无有效值时返回的值。
 * @param {function(string): *} [options.decode] 新旧文本的默认解码器，默认原样返回。
 * @param {function(*): *} [options.encode=String] 新格式编码器；返回 undefined 时不写入。
 * @param {function(*): boolean} [options.valid] 解码值的校验器，默认排除 null 和 undefined。
 * @param {Storage|null} [storage=browserStorage()] 新旧键使用同一个存储对象。
 * @returns {*} 有效的新值、第一个有效旧值，或 fallback。
 * @example
 * const state = readMigrated('canvas:v2', {
 *   legacy: ['canvas:v1'],
 *   decode: JSON.parse,
 *   encode: JSON.stringify,
 *   valid: value => value !== null && typeof value === 'object',
 *   fallback: {},
 * });
 */
export function readMigrated(key, { legacy = [], fallback = null, decode = value => value,
  encode = String, valid = value => value != null } = {}, storage = browserStorage()) {
  const parse = raw => {
    if (raw == null) return { ok: false };
    try { const value = decode(raw); return { ok: valid(value), value }; }
    catch { return { ok: false }; }
  };
  const current = parse(readText(key, null, storage));
  if (current.ok) return current.value;
  for (const source of legacy) {
    const definition = typeof source === 'string' ? { key: source } : source;
    const raw = readText(definition.key, null, storage);
    const result = definition.decode ? (() => {
      try { const value = definition.decode(raw); return { ok: raw != null && valid(value), value }; }
      catch { return { ok: false }; }
    })() : parse(raw);
    if (!result.ok) continue;
    try {
      const encoded = encode(result.value);
      if (encoded !== undefined && writeText(key, encoded, storage)
        && readText(key, null, storage) === String(encoded)) removeStored(definition.key, storage);
    } catch { /* Migration is optional; do not lose a usable legacy value. */ }
    return result.value;
  }
  return fallback;
}

/**
 * 界面布局与本地缓存偏好读写层：管理左栏宽度、区段高度、原文侧栏折叠态、CBDB 面板状态及节点变化缓存的持久化与旧键迁移。
 */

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

/**
 * @module navigation_data_identity
 * 结构导航缓存的数据身份标识管理模块。
 * 仅允许纯证据补充（不改变层级/编制/演变结构）的合并数据继承原数据身份；
 * 重新加载或修订预览生成的新数据对象会自然拥有新身份，从而使结构导航缓存失效。
 */

// Only explicit evidence-only merges share an identity. Reloads and revision
// previews create new objects and must invalidate structural navigation caches.
const identities = new WeakMap();

/**
 * 获取数据对象对应的结构导航缓存身份引用。
 * @param {object} data - 画布数据对象
 * @returns {object} 用于结构导航缓存键的数据身份对象
 */
export function navigationDataIdentity(data) {
  return identities.get(data) || data;
}

/**
 * 让仅补充原文/证据详情的新数据对象继承原数据对象的导航缓存身份。
 * @param {object} source - 合并前的原始数据对象
 * @param {object} enriched - 补充证据详情后的新数据对象
 * @returns {object} 传入的 `enriched` 数据对象本身
 */
export function inheritNavigationDataIdentity(source, enriched) {
  identities.set(enriched, navigationDataIdentity(source));
  return enriched;
}
