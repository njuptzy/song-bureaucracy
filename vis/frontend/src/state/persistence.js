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
