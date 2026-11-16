/** URL is navigation intent, never a source of institutional facts. */
export function readCanvasRoute(search = globalThis.window?.location?.search || '') {
  const query = new URLSearchParams(search);
  const value = Number(query.get('entity'));
  return { view: query.get('view'), entityId: value > 0 && Number.isFinite(value) ? value : null };
}

/**
 * 根据目标视图模式与聚焦实体 ID 生成规范化的画布深链 URL。
 * @param {string} href 基准页面 URL
 * @param {{ view: string, entityId?: number|null }} route 目标视图与实体参数
 * @returns {URL} 更新查询参数后的 URL 对象
 */
export function canvasRouteURL(href, { view, entityId }) {
  const url = new URL(href);
  url.searchParams.set('view', view);
  if (entityId != null) url.searchParams.set('entity', String(entityId));
  else url.searchParams.delete('entity');
  url.searchParams.delete('case');
  url.searchParams.delete('org');
  return url;
}

/**
 * 以 `history.replaceState` 无刷新同步浏览器地址栏中的视图与实体参数。
 * @param {{ view: string, entityId?: number|null }} route 目标路由描述
 * @param {Window} [browser=globalThis.window] 浏览器窗口对象
 * @returns {boolean} 是否同步成功
 */
export function replaceCanvasRoute(route, browser = globalThis.window) {
  if (!browser?.location || !browser?.history) return false;
  try {
    const url = canvasRouteURL(browser.location.href, route);
    browser.history.replaceState(browser.history.state, '', url);
    return true;
  } catch { return false; }
}

/**
 * 将 URL 深链参数合并至本地恢复的画布初始状态（沿革深链先落回对应实体的 `hierarchy` 基底态）。
 * @param {object} saved 本地存储恢复的状态
 * @param {{ view?: string, entityId?: number|null }} route 解析出的 URL 路由参数
 * @returns {object} 合并后的初始画布状态
 */
export function initialCanvasRouteState(saved, route) {
  return ['evolution', 'institution-evolution', 'sansi'].includes(route.view)
    ? { ...saved, viewMode: 'hierarchy', ...(route.entityId > 0 ? { selectedId: route.entityId } : {}) }
    : saved;
}
