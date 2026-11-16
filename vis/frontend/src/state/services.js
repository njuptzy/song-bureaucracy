/**
 * 将后端模型任务状态码映射为中文状态短语。
 * @param {string} status 状态枚举字符串
 * @returns {string} 中文状态文案
 */
/**
 * 后端大模型调用任务（如沿革分期建议）状态轮询、超时取消与 Prompt 消息展示监控器。
 */
export function modelCallStatusText(status) {
  return ({ missing: '尚未调用', pending: '正在分析', ready: '已完成', error: '调用失败',
    cancelled: '已取消', timeout: '调用超时' })[status] || '状态未知';
}

/**
 * 从异常对象或错误响应中提取可读的失败原因文本。
 * @param {any} error 异常或错误载荷
 * @returns {string} 错误说明文本
 */
export function modelCallError(error) {
  if (typeof error === 'string') return error;
  return error?.message || error?.error || '调用状态读取失败';
}

/**
 * 提取单次模型调用记录中的实际发送 Prompt 或待发送预备消息及状态说明。
 * @param {object|null} call 单次调用记录
 * @param {Array<object>} [preparedMessages=[]] 预组装消息列表
 * @returns {{ messages: Array<object>, label: string }} 消息数组与说明标签
 */
export function modelCallPrompt(call, preparedMessages = []) {
  if (call?.messages?.length) return {
    messages: call.messages,
    label: call.requestSent === true ? '本次调用实际发送的 Prompt'
      : call.requestSent === false ? '本次调用已组装但未发送的 Prompt' : '本次调用记录中的 Prompt（发送状态未记录）',
  };
  // A current preview is not evidence of what was sent in a historical call.
  if (call?.historical) return { messages: [], label: '该历史调用未保存 Prompt' };
  return { messages: preparedMessages, label: '当前待发送 Prompt（尚未调用）' };
}

// The monitor only reads automatically. Generation is exclusively an explicit
// action, and changing the institution invalidates every previous response.
/**
 * 创建支持只读状态查询、显式触发生成、定时轮询与中断取消的模型调用监控器。
 * @param {object} [options={}] `fetch` 实现、状态回调、完成回调与轮询/超时毫秒配置
 * @returns {object} 监控器控制接口
 */
export function createModelCallMonitor({ fetcher = globalThis.fetch, onState = () => {},
  onResult = () => {}, pollMs = 3500, readTimeoutMs = 20000, generationTimeoutMs = 135000 } = {}) {
  let current = null, state = null, epoch = 0, timer = null, reading = false;
  const publish = patch => { state = { ...state, ...patch }; onState(state); };
  const alive = token => current && token === epoch && !current.controller.signal.aborted;
  // Ignore transport-only cache flags: POST and subsequent GET describe the
  // same result. Keep all delivered identities so an older read cannot replay it.
  function deliver(ctx, result, envelope = null) {
    if (!ctx.ready || ctx.configured || result?.status !== 'ready') return false;
    if (result.rootEntityId != null && Number(result.rootEntityId) !== ctx.entityId) throw new Error('返回的阶段结果与当前机构不一致');
    if (ctx.sourceVersion != null && result.sourceVersion !== ctx.sourceVersion) return false;
    if (envelope && ['fingerprint', 'promptVersion', 'model'].some(key =>
      envelope[key] != null && result[key] !== envelope[key])) return false;
    const key = JSON.stringify([result.callId ?? null, result.fingerprint ?? null,
      result.promptVersion ?? null, result.model ?? null, result.sourceVersion ?? null,
      result.phases, result.limitations, result.inputDisclosure]);
    if (ctx.delivered.has(key)) return false;
    onResult({ entityId: ctx.entityId, result });
    ctx.delivered.add(key);
    return true;
  }
  function schedule(token) {
    clearTimeout(timer);
    if (alive(token)) timer = setTimeout(() => void refresh(), pollMs);
  }
  async function request(url, options, contextSignal, timeoutMs) {
    const controller = new AbortController();
    const cancel = () => controller.abort(contextSignal.reason);
    contextSignal.addEventListener('abort', cancel, { once: true });
    if (contextSignal.aborted) cancel();
    let rejectAbort;
    const aborted = new Promise((_, reject) => { rejectAbort = () => reject(controller.signal.reason || new Error('已取消')); });
    controller.signal.addEventListener('abort', rejectAbort, { once: true });
    if (controller.signal.aborted) rejectAbort();
    const timeout = setTimeout(() => controller.abort(new Error('请求超时，请刷新状态后重试')), timeoutMs);
    try {
      return await Promise.race([(async () => {
        const response = await fetcher(url, { ...options, cache: 'no-store', signal: controller.signal });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload?.error || `请求失败（${response.status}）`);
        return payload;
      })(), aborted]);
    } finally {
      clearTimeout(timeout);
      contextSignal.removeEventListener('abort', cancel);
      controller.signal.removeEventListener('abort', rejectAbort);
      controller.abort();
    }
  }
  async function refresh() {
    if (!current || reading) return;
    const token = epoch, ctx = current, wasRetrying = state.retrying;
    clearTimeout(timer);
    reading = true;
    publish({ loading: true });
    try {
      const payload = await request(`/api/institution-evolution/${ctx.entityId}/phases/calls`,
        { method: 'GET' }, ctx.controller.signal, readTimeoutMs);
      if (!alive(token)) return;
      if (Number(payload.rootEntityId) !== ctx.entityId) throw new Error('返回的调用记录与当前机构不一致');
      publish({ payload, error: '' });
      // During a force retry the server may still expose its previous cache.
      // Reads started during that request must not race its authoritative result.
      if (payload.status === 'ready' && !wasRetrying && !state.retrying) {
        deliver(ctx, payload.cachedResult, payload);
      }
    } catch (error) {
      if (alive(token)) publish({ error: modelCallError(error) });
    } finally {
      if (alive(token)) { reading = false; publish({ loading: false }); schedule(token); }
    }
  }
  async function retry() {
    if (!current || !current.ready || current.configured || state.loading || state.retrying || state.payload?.status === 'pending') return false;
    const token = epoch, ctx = current;
    publish({ retrying: true, error: '', actionError: '' });
    // Keep polling while the generation request waits, so real provider progress
    // and the sent prompt are visible before the answer arrives.
    schedule(token);
    try {
      const result = await request(`/api/institution-evolution/${ctx.entityId}/phases`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force: true }),
      }, ctx.controller.signal, generationTimeoutMs);
      if (!alive(token)) return false;
      if (result.rootEntityId != null && Number(result.rootEntityId) !== ctx.entityId) throw new Error('返回的阶段结果与当前机构不一致');
      if (result.status !== 'ready') throw new Error('阶段结果尚未就绪，请刷新调用状态');
      deliver(ctx, result);
      return true;
    } catch (error) {
      if (alive(token)) publish({ actionError: modelCallError(error) });
      return false;
    } finally {
      if (alive(token)) { publish({ retrying: false }); void refresh(); }
    }
  }
  function stop() {
    epoch += 1;
    clearTimeout(timer);
    current?.controller.abort();
    current = null;
    reading = false;
  }
  function setContext(context) {
    stop();
    const entityId = Number(context?.entityId);
    state = { payload: null, error: '', actionError: '', loading: false, retrying: false };
    onState(state);
    if (!Number.isSafeInteger(entityId) || entityId <= 0) return;
    // Canvas context.version comes from /api/version; the phases API exposes
    // that same server database fingerprint as sourceVersion.
    current = { entityId, sourceVersion: context.sourceVersion ?? (context.version || undefined), delivered: new Set(), configured: Boolean(context.configured), ready: context.ready !== false, controller: new AbortController() };
    void refresh();
  }
  return { setContext, refresh, retry, stop };
}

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
