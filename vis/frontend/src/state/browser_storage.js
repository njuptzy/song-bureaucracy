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
