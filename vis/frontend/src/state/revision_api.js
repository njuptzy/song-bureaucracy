/**
 * 向 `/api/revisions/*` 发起无缓存 JSON 请求并在非 2xx 响应时抛出可读异常。
 * @param {string} path 接口路径
 * @param {RequestInit} [options={}] `fetch` 请求选项
 * @returns {Promise<any>} 解析后的 JSON 响应对象
 */
/**
 * 人工修订后端 HTTP 接口轻量请求封装（禁用浏览器缓存并统一提取服务端业务错误信息）。
 */
export async function revisionRequest(path, options = {}) {
  const response = await fetch(path, {
    cache: "no-store",
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const error = new Error(payload?.error || `HTTP ${response.status}`);
    error.code = payload?.code || "HTTP_ERROR";
    error.status = response.status;
    throw error;
  }
  return payload;
}

/**
 * 以 `POST` 方式提交 JSON 修订请求载荷。
 * @param {string} path 接口路径
 * @param {object} [payload={}] 请求体对象
 * @returns {Promise<any>} 响应 JSON
 */
export function revisionPost(path, payload = {}) {
  return revisionRequest(path, { method: "POST", body: JSON.stringify(payload) });
}

/**
 * 以 `DELETE` 方式发起修订资源移除请求。
 * @param {string} path 接口路径
 * @returns {Promise<any>} 响应 JSON
 */
export function revisionDelete(path) {
  return revisionRequest(path, { method: "DELETE" });
}
