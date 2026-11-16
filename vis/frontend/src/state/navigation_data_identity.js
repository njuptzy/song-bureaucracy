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
