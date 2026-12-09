/**
 * 机构沿革图异步数据加载与阶段摘要客户端模块
 * 收拢：evolution_data_client + phase_summary_client + timeline_bootstrap + rootNamePhases
 */

import { t } from "../text/dict.js";

const PHASE_EPS = 1e-7;

// ---------------------------------------------------------------------------
// 0. 根机构严格改名链阶段提取（供 config.js 与 renderer.js 共享，消除跨层反向依赖）
// ---------------------------------------------------------------------------

/**
 * 根据数据包 `meta.scope.rootIdentityEvidence` 中的严格改名链提取根机构历次名称沿革分段。
 * @param {object} data 机构沿革数据包
 * @returns {Array<{ from: number, to: number, name: string, sub: string }>} 名称阶段数组
 */
export function rootNamePhases(data) {
  const meta = data?.meta?.case;
  const start = meta?.start, end = meta?.end;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
  const ids = new Set([...(meta.rootIds || []), ...(meta.rootIdentityIds || [])]);
  const names = new Map((data.orgs || []).filter(org => ids.has(org.id)).map(org => [org.id, org.title]));
  const evidence = (data.meta.scope?.rootIdentityEvidence || []).filter(edge =>
    names.has(edge.source) && names.has(edge.target) && Number.isFinite(edge.moment))
    .sort((a, b) => a.moment - b.moment || a.source - b.source || a.target - b.target);
  if (!evidence.length) return [];
  const groups = [];
  for (const edge of evidence) {
    if (!groups.length || Math.abs(groups.at(-1)[0].moment - edge.moment) > PHASE_EPS) groups.push([]);
    groups.at(-1).push(edge);
  }
  const transitions = [];
  for (const edges of groups) {
    const sources = new Set(edges.map(edge => edge.source)), targets = new Set(edges.map(edge => edge.target));
    const origins = [...sources].filter(id => !targets.has(id)), successors = [...targets].filter(id => !sources.has(id));
    if (origins.length !== 1 || successors.length !== 1) return [];
    transitions.push({ source: origins[0], target: successors[0], moment: edges[0].moment });
  }
  let current = transitions[0].source, from = start;
  const phases = [];
  const append = to => {
    if (to > from + PHASE_EPS) phases.push({ from, to, name: names.get(current), sub: '名称沿革' });
    from = to;
  };
  for (const edge of transitions) {
    if (edge.source !== current) return [];
    if (edge.moment >= end) break;
    if (edge.moment > start) append(edge.moment);
    current = edge.target;
  }
  append(end);
  return phases;
}

// ---------------------------------------------------------------------------
// 1. 机构沿革动态数据包客户端（/api/institution-evolution/<id>）
// ---------------------------------------------------------------------------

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
  if (!Number.isSafeInteger(entityId) || entityId <= 0) throw new Error(t("evolution.error.invalidID"));
  const controller = new AbortController();
  const abortFromParent = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', abortFromParent, { once: true });
  if (signal?.aborted) abortFromParent();
  let abortListener;
  const aborted = new Promise((_, reject) => {
    abortListener = () => reject(controller.signal.reason || new DOMException(t("evolution.error.abort"), 'AbortError'));
    controller.signal.addEventListener('abort', abortListener, { once: true });
    if (controller.signal.aborted) abortListener();
  });
  const timer = setTimeout(() => controller.abort(new Error(t("evolution.error.fetchTimeout"))), timeoutMs);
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
        throw new Error(t("evolution.error.connection"), { cause: error });
      }
      if (controller.signal.aborted) throw controller.signal.reason;
      let payload;
      try { payload = await response.json(); }
      catch (error) {
        if (controller.signal.aborted) throw controller.signal.reason;
        throw new Error(t("evolution.error.payload"), { cause: error });
      }
      if (controller.signal.aborted) throw controller.signal.reason;
      if (response.ok) return payload;
      // A changed source invalidates an in-flight generation but is safe to read
      // again. Do not repeat ordinary failures or retry indefinitely during edits.
      if (attempt === 0 && response.status === 409 && payload?.code === 'source_changed' && payload?.retryable === true) continue;
      throw new Error(payload?.error || t("evolution.error.http", { status: response.status }));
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

// ---------------------------------------------------------------------------
// 2. 模型辅助历史分期（Phases）读取、校验与应用
// ---------------------------------------------------------------------------

// Phase proposals only: preserve the existing phase-array references and colors.
/**
 * 严格校验后端返回的沿革分期列表是否归属目标机构且完整连续覆盖展示年份范围。
 * @param {object} result 接口响应载荷
 * @param {{ entityId: number, range: [number, number] }} context 目标机构 ID 与展示年份区间
 * @returns {Array<object>} 校验通过的分期对象数组
 */
export function validatePhaseResponse(result, { entityId, range }) {
  if (result?.status !== 'ready' || !Array.isArray(result.phases)) throw new Error(t("evolution.error.phasesMissing"));
  if (result.rootEntityId != null && Number(result.rootEntityId) !== Number(entityId)) throw new Error(t("evolution.error.phaseInstitution"));
  if (!result.phases.length) {
    if (!result.limitations || (Array.isArray(result.limitations) && !result.limitations.length)) throw new Error(t("evolution.error.phaseReason"));
    return [];
  }
  const phases = result.phases.map(p => {
    if (!Number.isFinite(p.from) || !Number.isFinite(p.to) || p.to <= p.from || typeof p.name !== 'string' || !p.name.trim() || [...p.name].length > 30) throw new Error(t("evolution.error.phaseBounds"));
    if (typeof p.summary !== 'string' || !Array.isArray(p.evidenceIds) || !p.evidenceIds.length || !p.evidenceIds.every(id => typeof id === 'string')) throw new Error(t("evolution.error.phaseEvidence"));
    return { ...p, sub: '', modelSuggested: true };
  });
  const same = (a, b) => Math.abs(a - b) < 1e-6;
  if (!same(phases[0].from, range[0]) || !same(phases.at(-1).to, range[1]) || phases.some((p, i) => i && !same(phases[i - 1].to, p.from))) throw new Error(t("evolution.error.phaseRange"));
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
  const phases = validatePhaseResponse(result, { entityId, range: config.range });
  if (!phases.length) {
    const fallback = phaseFallbacks.get(config);
    if (fallback) {
      config.phases.splice(0, config.phases.length, ...fallback.phases);
      restorePhaseMapping(config, fallback);
    }
    return false;
  }
  const colorKey = Object.keys(config.periods)[0];
  if (!colorKey) throw new Error(t("evolution.error.phasePalette"));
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
  if (['synthesis', 'synthesizing'].includes(progress?.stage)) return t("evolution.phase.synthesis");
  if (progress?.stage === 'validating') return t("evolution.phase.validation");
  if (['analyzing', 'summarizing'].includes(progress?.stage)) return t("evolution.phase.generating");
  if (progress?.stage === 'preparing') return t("evolution.phase.preparing");
  if (['batch', 'evidence'].includes(progress?.stage) && Number.isInteger(progress.total) && progress.total > 0) {
    return t("evolution.phase.progress", { done: Math.max(0, Math.min(progress.total, progress.completed || 0)), total: progress.total });
  }
  return t("evolution.phase.waiting");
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
    abortListener = () => reject(controller.signal.reason || new DOMException(t("evolution.error.cancelled"), 'AbortError'));
    controller.signal.addEventListener('abort', abortListener, { once: true });
    if (controller.signal.aborted) abortListener();
  });
  timeoutTimer = setTimeout(() => controller.abort(new Error(t("evolution.error.phaseTimeout"))), timeoutMs);
  async function request(method) {
    const response = await fetcher(url, { method, cache: 'no-store', signal: controller.signal });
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
      if (!done && !controller.signal.aborted && result.status === 'pending') onProgress(result.progress || { stage: 'waiting' });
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
    if (!['missing', 'pending'].includes(cached.status)) throw new Error(t("evolution.error.phaseState"));
    onProgress(cached.progress || { stage: 'waiting' });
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
    controller.abort();
  }
}

// ---------------------------------------------------------------------------
// 3. 页面引导资源并行加载器
// ---------------------------------------------------------------------------

// Independent inputs share one load phase. Embedded views already use the
// parent application's axis and must not wait for an unused duplicate axis.
/**
 * 加载初始化沿革图所需的全部数据包（嵌入宿主模式下跳过冗余共享时间轴请求）。
 * @param {{ config: object, embedded?: boolean, fetcher?: typeof fetch }} options 沿革配置、是否嵌入 iframe 及 `fetch` 实现
 * @returns {Promise<{ data: object, history: { svg: string|null, meta: object|null } }>} 引导加载结果包
 */
export async function loadTimelineBootstrap({ config, embedded = false, fetcher = globalThis.fetch }) {
  const read = async (url, format, options) => {
    const response = await fetcher(url, options);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response[format]();
  };
  const data = config.inlineData != null
    ? Promise.resolve(config.inlineData)
    : read(config.data.orgs, 'json', { cache: 'no-store' });
  const entries = config.inlineEntries != null
    ? Promise.resolve(config.inlineEntries)
    : read(config.data.entries, 'json', { cache: 'no-store' }).catch(() => ({}));
  const historySvg = embedded ? Promise.resolve(null)
    : read('./shared-timeline/hierarchy-history.svg', 'text').catch(() => null);
  const historyMeta = embedded ? Promise.resolve(null)
    : read('./shared-timeline/timeline-meta.json', 'json').catch(() => null);
  const [body, sourceEntries, svg, meta] = await Promise.all([data, entries, historySvg, historyMeta]);
  return { data: { ...body, entries: sourceEntries }, history: { svg, meta } };
}
