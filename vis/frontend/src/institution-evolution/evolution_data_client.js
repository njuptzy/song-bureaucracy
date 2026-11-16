/**
 * 机构沿革动态数据包（`/api/institution-evolution/<id>`）前端异步加载客户端（支持超时控制与父级 `AbortSignal` 级联取消）。
 */
// One deadline covers the initial response, JSON body and the one safe retry.
// This client only reads institution data; it never starts phase/model jobs.
/**
 * 请求指定机构 ID 的完整沿革数据包并校验返回结构。
 * @param {number} entityId 正整数机构实体 ID
 * @param {{ fetcher?: typeof fetch, signal?: AbortSignal, timeoutMs?: number }} [options={}] 请求器、取消信号与超时毫秒数
 * @returns {Promise<object>} 机构沿革数据包对象
 */
export async function loadInstitutionEvolution(entityId, {
  fetcher = globalThis.fetch, signal, timeoutMs = 120000,
} = {}) {
  if (!Number.isSafeInteger(entityId) || entityId <= 0) throw new Error('机构 ID 不合法');
  const controller = new AbortController();
  const abortFromParent = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', abortFromParent, { once: true });
  if (signal?.aborted) abortFromParent();
  let abortListener;
  const aborted = new Promise((_, reject) => {
    abortListener = () => reject(controller.signal.reason || new DOMException('已取消读取机构沿革', 'AbortError'));
    controller.signal.addEventListener('abort', abortListener, { once: true });
    if (controller.signal.aborted) abortListener();
  });
  const timer = setTimeout(() => controller.abort(new Error('读取机构沿革超时，请重新进入沿革图重试')), timeoutMs);
  const work = async () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (controller.signal.aborted) throw controller.signal.reason;
      let response;
      try {
        response = await fetcher(`/api/institution-evolution/${entityId}`, {
          method: 'GET', cache: 'no-store', signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted) throw controller.signal.reason;
        throw new Error('沿革数据连接失败，请检查服务后重新进入沿革图', { cause: error });
      }
      if (controller.signal.aborted) throw controller.signal.reason;
      let payload;
      try { payload = await response.json(); }
      catch (error) {
        if (controller.signal.aborted) throw controller.signal.reason;
        throw new Error('沿革数据返回格式无效，请重新进入沿革图重试', { cause: error });
      }
      if (controller.signal.aborted) throw controller.signal.reason;
      if (response.ok) return payload;
      // A changed source invalidates an in-flight generation but is safe to read
      // again. Do not repeat ordinary failures or retry indefinitely during edits.
      if (attempt === 0 && response.status === 409 && payload?.code === 'source_changed' && payload?.retryable === true) continue;
      throw new Error(payload?.error || `沿革数据读取失败（HTTP ${response.status}），请重新进入沿革图重试`);
    }
  };
  try { return await Promise.race([work(), aborted]); }
  finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abortFromParent);
    controller.signal.removeEventListener('abort', abortListener);
    controller.abort();
  }
}
