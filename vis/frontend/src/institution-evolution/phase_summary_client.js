/**
 * 机构沿革模型辅助历史分期（Phases）读取与应用客户端：校验分期边界连续性并在无手工配置分期时应用缓存分期。
 */
// Phase proposals only: preserve the existing phase-array references and colors.
/**
 * 严格校验后端返回的沿革分期列表是否归属目标机构且完整连续覆盖展示年份范围。
 * @param {object} result 接口响应载荷
 * @param {{ entityId: number, range: [number, number] }} context 目标机构 ID 与展示年份区间
 * @returns {Array<object>} 校验通过的分期对象数组
 */
export function validatePhaseResponse(result, { entityId, range }) {
  if (result?.status !== 'ready' || !Array.isArray(result.phases)) throw new Error('没有返回有效阶段');
  if (result.rootEntityId != null && Number(result.rootEntityId) !== Number(entityId)) throw new Error('阶段所属机构不一致');
  if (!result.phases.length) {
    if (!result.limitations || (Array.isArray(result.limitations) && !result.limitations.length)) throw new Error('没有返回阶段或证据不足说明');
    return [];
  }
  const phases = result.phases.map(p => {
    if (!Number.isFinite(p.from) || !Number.isFinite(p.to) || p.to <= p.from || typeof p.name !== 'string' || !p.name.trim() || [...p.name].length > 30) throw new Error('阶段名称或边界无效');
    if (typeof p.summary !== 'string' || !Array.isArray(p.evidenceIds) || !p.evidenceIds.length || !p.evidenceIds.every(id => typeof id === 'string')) throw new Error('阶段缺少解释或证据');
    return { ...p, sub: '', modelSuggested: true };
  });
  const same = (a,b) => Math.abs(a-b) < 1e-6;
  if (!same(phases[0].from, range[0]) || !same(phases.at(-1).to, range[1]) || phases.some((p,i) => i && !same(phases[i-1].to,p.from))) throw new Error('阶段范围与当前图不一致');
  return phases;
}

// Keep the original unclassified display separately from model suggestions.
// A later valid "insufficient evidence" result must not leave an older proposal
// painted as if it were still the current result.
const phaseFallbacks = new WeakMap();
/**
 * 在模型分期为空或回退时恢复配置对象原有的阶段配色映射。
 * @param {object} config 沿革图运行时配置
 * @param {object} fallback 备份的初始分期映射
 */
function restorePhaseMapping(config, fallback) {
  for (const key of Object.keys(config.periodOf)) delete config.periodOf[key];
  Object.assign(config.periodOf, fallback.periodOf);
}

/**
 * 将校验通过的模型历史分期结果注入沿革图运行时 `CONFIG`（手工预设分期的案例保持不变）。
 * @param {object} config 沿革图运行时配置对象
 * @param {object} result 分期接口响应
 * @param {number} entityId 当前根机构 ID
 * @returns {boolean} 是否实际更新了分期配置
 */
export function applyPhaseResponse(config, result, entityId) {
  if (config.hasConfiguredPhases) return false;
  const phases = validatePhaseResponse(result, {entityId, range: config.range});
  if (!phases.length) {
    const fallback = phaseFallbacks.get(config);
    if (fallback) {
      config.phases.splice(0, config.phases.length, ...fallback.phases);
      restorePhaseMapping(config, fallback);
    }
    return false;
  }
  const colorKey = Object.keys(config.periods)[0];
  if (!colorKey) throw new Error('缺少现有阶段配色');
  if (!phaseFallbacks.has(config)) phaseFallbacks.set(config, {
    phases: [...config.phases], periodOf: { ...config.periodOf },
  });
  restorePhaseMapping(config, phaseFallbacks.get(config));
  for (const phase of phases) config.periodOf[phase.name] = colorKey;
  config.phases.splice(0, config.phases.length, ...phases);
  return true;
}

/**
 * 将后端分期生成任务阶段名转换为简短中文进度文案。
 * @param {{ stage?: string }|null} progress 进度描述对象
 * @returns {string} 中文进度提示
 */
export function phaseProgressLabel(progress) {
  if (['synthesis', 'synthesizing'].includes(progress?.stage)) return '综合阶段…';
  if (progress?.stage === 'validating') return '校验阶段…';
  if (['analyzing', 'summarizing'].includes(progress?.stage)) return '生成阶段建议…';
  if (progress?.stage === 'preparing') return '整理事件摘要…';
  if (['batch', 'evidence'].includes(progress?.stage) && Number.isInteger(progress.total) && progress.total > 0) {
    return `核对证据 ${Math.max(0, Math.min(progress.total, progress.completed || 0))}/${progress.total}`;
  }
  return '等待模型…';
}

/**
 * 读取已缓存的机构历史分期结果，或在显式授权 `allowGeneration` 时轮询等待生成完成。
 * @param {number} entityId 根机构 ID
 * @param {object} [options={}] 生成开关、`fetch` 实现、取消信号与轮询间隔
 * @returns {Promise<object>} 分期响应对象
 */
export async function loadPhaseSummary(entityId, {
  allowGeneration = false, fetcher = globalThis.fetch, signal, onProgress = () => {}, timeoutMs = 135000, pollMs = 3000,
} = {}) {
  const url = `/api/institution-evolution/${entityId}/phases`;
  const controller = new AbortController();
  let done = false, pollTimer, timeoutTimer, abortListener;
  const abortFromParent = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', abortFromParent, { once: true });
  if (signal?.aborted) abortFromParent();
  const abortPromise = new Promise((_, reject) => {
    abortListener = () => reject(controller.signal.reason || new DOMException('已取消', 'AbortError'));
    controller.signal.addEventListener('abort', abortListener, { once: true });
    if (controller.signal.aborted) abortListener();
  });
  timeoutTimer = setTimeout(() => controller.abort(new Error('阶段分析超时，请稍后重试；已有沿革图仍可查看')), timeoutMs);
  async function request(method) {
    const response = await fetcher(url, {method, cache: 'no-store', signal: controller.signal});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    return result;
  }
  function schedulePoll() {
    if (!done && !controller.signal.aborted) pollTimer = setTimeout(poll, pollMs);
  }
  async function poll() {
    try {
      const result = await request('GET');
      if (!done && !controller.signal.aborted && result.status === 'pending') onProgress(result.progress || {stage:'waiting'});
    } catch (_) {
      // POST is authoritative; transient status-fetch errors do not duplicate generation.
    } finally {
      schedulePoll();
    }
  }
  const work = async () => {
    const cached = await request('GET');
    if (controller.signal.aborted) throw controller.signal.reason;
    if (cached.status === 'ready' || !allowGeneration) return cached;
    if (!['missing', 'pending'].includes(cached.status)) throw new Error('阶段服务状态无效');
    onProgress(cached.progress || {stage:'waiting'});
    schedulePoll();
    return request('POST');
  };
  try {
    return await Promise.race([work(), abortPromise]);
  } finally {
    done = true;
    clearTimeout(timeoutTimer);
    clearTimeout(pollTimer);
    signal?.removeEventListener('abort', abortFromParent);
    controller.signal.removeEventListener('abort', abortListener);
    controller.abort(); // Cancel any status request still in flight.
  }
}
