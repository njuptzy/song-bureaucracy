/**
 * 机构沿革焦点谱系追踪、交互状态机与横向鱼眼时间轴扭曲调度模块（time_warp.js）
 * 合并原 focus_state.js 与 ribbon_warp.js
 */
import { renderBandsAndStaff, renderOverlaysAndHover } from "./renderer.js";

// ---------------------------------------------------------------------------
// 1. 前后向演变谱系追踪与焦点子图集合求解（原 evolution_focus）
// ---------------------------------------------------------------------------

const SAME_MOMENT = 0.05;

export function traceLineage(links, seeds) {
  const ids = new Set(seeds);
  const onChain = new Set();
  const usable = links.filter((link) => link.source !== link.target && Number.isFinite(link.moment));
  for (const forward of [true, false]) {
    const arrived = new Map(seeds.map((id) => [id, forward ? -Infinity : Infinity]));
    const queue = [...seeds];
    while (queue.length) {
      const id = queue.shift();
      const at = arrived.get(id);
      for (const link of usable) {
        if ((forward ? link.source : link.target) !== id) continue;
        if (forward ? link.moment < at - SAME_MOMENT : link.moment > at + SAME_MOMENT) continue;
        const next = forward ? link.target : link.source;
        onChain.add(link);
        ids.add(next);
        for (const peer of usable) {
          if (Math.abs(peer.moment - link.moment) >= SAME_MOMENT) continue;
          if (forward ? peer.target === link.target : peer.source === link.source) {
            onChain.add(peer);
            ids.add(forward ? peer.source : peer.target);
          }
        }
        const previous = arrived.get(next);
        if (previous === undefined || (forward ? link.moment < previous : link.moment > previous)) {
          arrived.set(next, link.moment);
          queue.push(next);
        }
      }
    }
  }
  return { ids, links: onChain };
}

export function buildDirectFocus({ orgs, links, selectedId, selectedIds, parentOf, visibleIds = [] }) {
  const orgById = new Map(orgs.map((org) => [org.id, org]));
  const candidates = selectedIds == null ? [selectedId]
    : Array.isArray(selectedIds) || selectedIds instanceof Set ? [...selectedIds] : [];
  const seeds = [...new Set(candidates.filter(id => orgById.has(id)))];
  if (!seeds.length) return null;

  const parentById = new Map();
  for (const org of orgById.values()) {
    const parent = parentOf(org);
    if (parent && orgById.has(parent.id)) parentById.set(org.id, parent.id);
  }

  const adjacency = new Map();
  for (const { source, target } of links) {
    if (!orgById.has(source) || !orgById.has(target)) continue;
    if (!adjacency.has(source)) adjacency.set(source, new Set());
    if (!adjacency.has(target)) adjacency.set(target, new Set());
    adjacency.get(source).add(target);
    adjacency.get(target).add(source);
  }
  const relationIds = new Set(seeds);
  let frontier = [...seeds];
  for (let depth = 0; depth < 3 && frontier.length; depth += 1) {
    const next = [];
    for (const id of frontier) {
      for (const neighbor of adjacency.get(id) || []) {
        if (relationIds.has(neighbor)) continue;
        relationIds.add(neighbor);
        next.push(neighbor);
      }
    }
    frontier = next;
  }
  for (const id of traceLineage(links.filter((link) => orgById.has(link.source) && orgById.has(link.target)), seeds).ids) relationIds.add(id);
  const ids = new Set(relationIds);
  for (const id of visibleIds) {
    if (!orgById.has(id)) continue;
    const seen = new Set([id]);
    for (let parent = parentById.get(id); parent != null && !seen.has(parent); parent = parentById.get(parent)) {
      if (relationIds.has(parent)) {
        ids.add(id);
        break;
      }
      seen.add(parent);
    }
  }

  const expandableIds = new Set(ids);
  for (const id of [...ids]) {
    const seen = new Set([id]);
    for (let parent = parentById.get(id); parent != null && !seen.has(parent); parent = parentById.get(parent)) {
      ids.add(parent);
      seen.add(parent);
    }
  }
  return { ids, relationIds, expandableIds };
}

// ---------------------------------------------------------------------------
// 2. 下属分组展开与多机构联合聚焦选择状态（原 evolution_expansion + focus_selection）
// ---------------------------------------------------------------------------

export function isDirectExpanded(state, id) {
  if (state.collapsed.has(id)) return false;
  return state.expanded.has(id) || state.autoExpanded.has(id);
}

export function toggleDirectExpansion(state, id) {
  if (isDirectExpanded(state, id)) {
    state.expanded.delete(id);
    state.collapsed.add(id);
  } else {
    revealDirectExpansion(state, id);
  }
}

export function revealDirectExpansion(state, id) {
  state.collapsed.delete(id);
  state.expanded.add(id);
}

export function updateFocusSelection(state, id, { toggle = false, preserve = false } = {}) {
  const valid = value => Number.isSafeInteger(value) && value > 0;
  const input = Array.isArray(state?.ids) || state?.ids instanceof Set ? [...state.ids] : [];
  const ids = [...new Set(input.filter(valid))];
  const activeId = ids.includes(state?.activeId) ? state.activeId : ids.at(-1) ?? null;
  if (id == null) return { ids: [], activeId: null };
  if (!valid(id)) return { ids, activeId };
  if (toggle) {
    if (!ids.includes(id)) return { ids: [...ids, id], activeId: id };
    const remaining = ids.filter(value => value !== id);
    return { ids: remaining, activeId: activeId === id ? remaining.at(-1) ?? null : activeId };
  }
  if (preserve) return { ids: ids.includes(id) ? ids : [...ids, id], activeId: id };
  return { ids: [id], activeId: id };
}

// ---------------------------------------------------------------------------
// 3. 悬停意图防抖状态机与 DOM 事件绑定（原 hover_intent）
// ---------------------------------------------------------------------------

export function createHoverIntent({
  focus, restore, delay = 100, setTimer = setTimeout, clearTimer = clearTimeout,
  initialId = null,
}) {
  let owner = initialId, detail = null, point = null, timer = null;
  let version = 0, destroyed = false;
  const cancelExit = () => {
    version += 1;
    if (timer != null) clearTimer(timer);
    timer = null;
  };
  const closeDetail = () => {
    const previous = detail;
    detail = null;
    previous?.leave?.();
  };
  const restoreOwner = () => {
    const hadOwner = owner != null;
    owner = null;
    closeDetail();
    if (hadOwner) restore();
  };
  return {
    move(event, target) {
      if (destroyed || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
      const moved = !point || point.x !== event.clientX || point.y !== event.clientY;
      point = { x: event.clientX, y: event.clientY };
      if (!moved || event.buttons || event.pointerType === 'touch') return;
      if (target?.keepCurrent) {
        cancelExit();
        closeDetail();
        return;
      }
      if (target?.id == null) {
        closeDetail();
        if (owner != null && timer == null) {
          const token = ++version;
          timer = setTimer(() => {
            if (destroyed || token !== version) return;
            timer = null;
            restoreOwner();
          }, delay);
        }
        return;
      }
      cancelExit();
      const nextDetail = target.detail || null;
      const changedOwner = owner !== target.id;
      if (changedOwner || detail !== nextDetail) closeDetail();
      if (changedOwner) {
        owner = target.id;
        focus(owner, { reorder: target.reorder !== false });
      }
      if (detail !== nextDetail) {
        detail = nextDetail;
        detail?.enter?.(event);
      } else detail?.move?.(event);
    },
    exit() {
      if (destroyed) return;
      cancelExit();
      point = null;
      restoreOwner();
    },
    destroy() {
      destroyed = true;
      cancelExit();
      closeDetail();
      owner = null;
      point = null;
    },
  };
}

export function bindHoverIntent(surface, { resolveTarget, ...options }) {
  const hover = createHoverIntent(options);
  const move = event => hover.move(event, resolveTarget(event.target));
  const exit = () => hover.exit();
  const viewport = surface.ownerDocument.defaultView;
  surface.addEventListener('pointermove', move);
  surface.addEventListener('pointerleave', exit);
  surface.addEventListener('pointercancel', exit);
  viewport.addEventListener('blur', exit);
  return () => {
    surface.removeEventListener('pointermove', move);
    surface.removeEventListener('pointerleave', exit);
    surface.removeEventListener('pointercancel', exit);
    viewport.removeEventListener('blur', exit);
    hover.destroy();
  };
}


// ── 绘制
// 直属版的收展状态：默认只画三司、三部与三司直属机构；下级、时间未载的收起，点“＋N”展开
const directState = { expanded: new Set(), collapsed: new Set(), autoExpanded: new Set(), showUndated: false, hidden: new Map(), undatedHidden: [], ctxExpanded: false };
let ORIGINAL_BANDS = null;
let lastData = null;
// 直属版两种放大（对应触控板两种手势）：
//   双指上下滑（普通滚轮）——时段缩放，TimeScape 式：只看 viewRange 这段，按比例重排，时间轴随之变细；
//   双指捏合（浏览器里是带 Ctrl 的滚轮）——局部放大：图层整体几何放大（见 zoom），字随之变大，可按住拖动
let viewRange = [globalThis.START ?? 960, globalThis.END ?? 1279];
const MIN_VIEW_SPAN = 3;
let historyDrag = null;
// 局部放大：图层整体以 (tx, ty) 平移、k 倍放大；底部时间轴不随之缩放，按可见年份重排
const zoom = { k: 1, tx: 0, ty: 0 };
let zoomCtx = null;
// 左栏：搜索命中、点选的机构；render 记下 model 与上级关系供左栏用
// staffOpen：选中机构时是否在框内展开编制行，默认不展开（左栏“编制”按钮切换）
const sideState = { query: "", matches: new Set(), selected: null, expandAll: false, staffOpen: false };
sideState.focusIds = new Set();
let lastViewStateSignature = null;
/**
 * 快照提取当前沿革子页面的展开/收起集合、多选聚焦、时间范围与编制开关状态。
 * @returns {object} 可持久化的沿革视图状态对象
 */
function currentDirectViewState() {
  return {
    expanded: [...directState.expanded].sort((a, b) => a - b),
    collapsed: [...directState.collapsed].sort((a, b) => a - b),
    showUndated: directState.showUndated,
    expandAll: sideState.expandAll,
    focusIds: [...sideState.focusIds],
    focusedId: sideState.selected,
  };
}
let viewStateNotifyTimer = 0;
/**
 * 向宿主父窗口上报当前沿革视图交互状态（聚焦/展开变更立即同步，其余轻量防抖）。
 * @param {boolean} [initial=false] 是否为首屏初始化上报
 */
function notifyDirectViewState(initial = false) {
  clearTimeout(viewStateNotifyTimer);
  viewStateNotifyTimer = 0;
  if (!EMBED || !lastModel) return;
  const rootId = lastModel.orgByTitle.get(CONFIG.root[0])?.id;
  if (!Number.isSafeInteger(rootId)) return;
  // Updating the host focus set rebuilds details and starts detail hydration.
  // Let the chart transition finish first; rapid clicks publish only the latest
  // full focus set. Read state at delivery time, never replay a stale selection.
  const wait = initial ? 0 : flipUntil - performance.now();
  if (wait > 0) {
    viewStateNotifyTimer = setTimeout(() => notifyDirectViewState(initial), wait);
    return;
  }
  const state = currentDirectViewState();
  const signature = JSON.stringify(state);
  if (!initial && signature === lastViewStateSignature) return;
  lastViewStateSignature = signature;
  window.parent.postMessage({ type: 'evolution:view-state', rootId, state, initial }, window.location.origin);
}
/**
 * 接收并应用宿主父窗口通过 `postMessage` 下发的沿革视图恢复状态与外部聚焦指令。
 * @param {MessageEvent} event 窗口消息事件
 */
function restoreDirectViewState(event) {
  if (!EMBED || event.source !== window.parent || event.origin !== window.location.origin
    || event.data?.type !== 'evolution:restore-view-state'
    || Number(event.data.rootId) !== lastModel?.orgByTitle.get(CONFIG.root[0])?.id) return;
  const state = event.data.state;
  if (!state || typeof state !== 'object') return;
  clearTimeout(viewStateNotifyTimer);
  viewStateNotifyTimer = 0;
  const ids = values => new Set((Array.isArray(values) ? values : [])
    .filter(id => Number.isSafeInteger(id) && lastModel.orgById.has(id)));
  directState.collapsed = ids(state.collapsed);
  directState.expanded = ids(state.expanded);
  for (const id of directState.collapsed) directState.expanded.delete(id);
  directState.showUndated = state.showUndated === true;
  sideState.expandAll = state.expandAll === true;
  if (Array.isArray(state.focusIds)) {
    sideState.focusIds = ids(state.focusIds);
    sideState.selected = sideState.focusIds.has(state.focusedId) ? state.focusedId : [...sideState.focusIds].at(-1) ?? null;
  }
  lastViewStateSignature = JSON.stringify(currentDirectViewState());
  const button = document.getElementById('side-expand');
  if (button) {
    button.classList.toggle('is-on', sideState.expandAll);
    button.textContent = sideState.expandAll ? '收起' : '展开';
  }
  animateNext = true;
  if (lastData) draw(lastData);
}
// 直属版的常驻聚焦：点选某机构后保持它聚焦，悬停别的机构只是临时看，移开即回到选中的；render 时赋值
/**
 * 重置侧栏默认选中详情视图（由初始化阶段按需绑定）。
 */
let restSelection = () => {};
let lastModel = null;
// 展开、收起下级时的过渡：记下上一次各行的位置，重排后各行从旧位置平滑移到新位置（见 flipFrom）
let renderInfo = null;
let animateNext = false;
let ignoreBlankClickUntil = 0;   // 按下即生效的控件（编制菱形）重绘后，随后落在空白处的点击不算“点空白取消选中”
let directParentOf = null;
let reorderTimer = 0;
/**
 * 销毁旧一轮 SVG 渲染绑定的悬停意图状态机监听器。
 */
let disposeHoverIntent = () => {};
let currentRowShift = () => 0;
let currentPauseHoverReorder = () => {};
function syncHoverReorderHooks(rs, phr) { currentRowShift = rs; currentPauseHoverReorder = phr; }
// ── 聚焦的横向鱼眼：焦点机构各段（相接的连成一段）按“名字两行写得下”所需的宽度拉宽，
// 其余时段等比压窄（至多压到原来的 WARP_FLOOR）；返回分段线性的年份 → 横向比例（0—1），null 为不变形
// 下级与上级起止重合的一端内缩的宽度（见 render 内“层级靠嵌套表达”）；拉宽、排字都要扣掉两端的内缩
const NEST_PAD = 7;
const WARP_FLOOR = 0.25;
const WARP_FLOOR_MIN = 0.1;
const PHASE_MIN = 48;
const WARP_MAX = 60;
let CURRENT_WARP = null;
let lastWarpKey = "null";
// 时间轴起点跟随当前画出的机构（展开、收起随之伸缩）；嵌入时把它告诉原项目，底部时间线同步
let SHOWN_START = null;
let lastCaseMessage = null;
let lastSentStart = null;
/**
 * 为当前聚焦机构集合构建保证各段存续色带均能清晰排下完整标题的局部非线性时间拉伸映射。
 * @param {object} model 沿革基础模型
 * @param {Iterable<number>} ids 聚焦机构 ID 集合
 * @param {[number, number]} range 起止年份范围
 * @param {number} available 可用总像素宽度
 * @returns {{ warp: object|null, fits: boolean }} 非线性时间变形表及是否完全容下标志
 */
function buildFocusWarp(model, ids, range, available) {
  const [r0, r1] = range;
  const d0 = available / (r1 - r0);
  const runs = [];
  for (const id of ids) {
    const org = model.orgById.get(id);
    if (!org) continue;
    for (const span of org.intervals) {
      const last = runs.at(-1);
      if (last && last.org === org && Math.abs(last.b - span.start) < 0.05) last.b = span.end;
      else runs.push({ org, a: span.start, b: span.end });
    }
  }
  const needs = [];
  // 每一格（分格画的各段）至少能用最小字号分两行写下名字
  for (const id of ids) {
    const org = model.orgById.get(id);
    if (!org) continue;
    const parts = splitTwo(org.title);
    // 按一行写下算（行矮时写不了两行）；框内左缩进（起头有演变箭头指入时让到 24）、右内缩 NEST_PAD 再留 4
    const need = textWidth(org.title, focusFont()) + 30 + NEST_PAD;
    for (const span of org.intervals) {
      // 首尾相接的后续各格不写名字（悬停显示），不为它们拉宽；整段的宽度由下面按“连成一段”另算
      if (org.intervals.some((other) => Math.abs(other.end - span.start) < 0.05)) continue;
      const a = Math.max(r0, span.start), b = Math.min(r1, span.end);
      // 原宽够写的也记下：别处拉宽时其余时段要压窄，这些段不能被压到写不下
      if (b - a > 1e-6) needs.push({ a, b, density: Math.min(d0 * WARP_MAX, need / (b - a)) });
    }
  }
  for (const run of runs) {
    const a = Math.max(r0, run.a), b = Math.min(r1, run.b);
    if (b - a < 1e-6) continue;
    const need = textWidth(run.org.title, focusFont()) + 30 + NEST_PAD;
    if ((b - a) * d0 < need) needs.push({ a, b, density: Math.min(d0 * WARP_MAX, need / (b - a)) });
  }
  // 带榫卯接头（尖头、凹口）的段至少留 JOINT_MIN 宽，接头形状画得完整；只为画完形状，不为写名字（名字放不下照旧写在框外）
  const JOINT_MIN = 24;
  const linked = (orgId, moment, side) => model.links.some((link) => link.source !== link.target && Math.abs(link.moment - moment) < 0.05
    && (side === "out" ? link.source === orgId : link.target === orgId));
  for (const id of ids) {
    const org = model.orgById.get(id);
    if (!org) continue;
    for (const span of org.intervals) {
      if (!linked(id, span.end, "out") && !linked(id, span.start, "in")) continue;
      const a = Math.max(r0, span.start), b = Math.min(r1, span.end);
      if (b - a > 1e-6 && (b - a) * d0 < JOINT_MIN) needs.push({ a, b, density: JOINT_MIN / (b - a) });
    }
  }
  // 各分期（如总计司、复置三司使，都只一年上下）至少留出 PHASE_MIN 宽（表头竖写一列加些余地），不被挤成一条缝；
  // 不为横写分期名去抢宽度（总计司期间三部不在，拉得太宽中间只是空白）
  const phaseNeeds = PHASES.flatMap((phase) => {
    const a = Math.max(r0, phase.from), b = Math.min(r1, phase.to);
    return b - a > 1e-6 ? [{ a, b, density: Math.min(d0 * WARP_MAX * 4, PHASE_MIN / (b - a)) }] : [];
  });
  return distribute([...needs, ...phaseNeeds], range, available, d0).warp;
}
/**
 * 将最小像素密度需求分配至各时间切片并归一化为单调递增的 `[0, 1]` 累积比例数组。
 * @param {Array<{ a: number, b: number, density: number }>} needs 区间最小像素密度需求列表
 * @param {[number, number]} range 总起止年份
 * @param {number} available 可用总像素宽度
 * @param {number} d0 均匀线性基准密度
 * @returns {{ warp: { years: number[], fr: number[] }|null, fits: boolean }} 分段线性变形描述
 */
function distribute(needs, [r0, r1], available, d0) {
  if (!needs.some((n) => n.density > d0 + 1e-9)) return { warp: null, fits: true };
  const cuts = [...new Set([r0, r1, ...needs.flatMap((n) => [n.a, n.b])].map((t) => +t.toFixed(6)))].sort((p, q) => p - q);
  const pieces = cuts.slice(0, -1).map((t, i) => ({ a: t, b: cuts[i + 1], need: 0 }));
  for (const piece of pieces) {
    for (const n of needs) if (n.a <= piece.a + 1e-5 && n.b >= piece.b - 1e-5) piece.need = Math.max(piece.need, n.density);
  }
  const len = (piece) => piece.b - piece.a;
  // 注水式分配：各段保底为写得下名字的密度，其余宽度按同一水位 λ 补齐（密度取 max(保底, λ)）；
  // 水位不低于 WARP_FLOOR × 原密度，到了下限仍放不下就整体同比收窄
  const widthAt = (level) => d3.sum(pieces, (p) => Math.max(p.need, level) * len(p));
  // 其余时段先只压到 WARP_FLOOR；放不下再逐步放宽到 WARP_FLOOR_MIN，仍不够才整体同比收窄
  let floor = d0 * WARP_FLOOR;
  while (widthAt(floor) > available && floor > d0 * WARP_FLOOR_MIN + 1e-9) floor = Math.max(d0 * WARP_FLOOR_MIN, floor - d0 * 0.02);
  let level = floor;
  const fits = widthAt(floor) <= available;
  if (fits) {
    let lo = floor, hi = d0 * WARP_MAX;
    for (let i = 0; i < 50; i += 1) { const mid = (lo + hi) / 2; if (widthAt(mid) > available) hi = mid; else lo = mid; }
    level = lo;
  }
  for (const p of pieces) p.density = Math.max(p.need, level);
  const total = d3.sum(pieces, (p) => p.density * len(p));
  const years = [r0];
  const fr = [0];
  let acc = 0;
  for (const p of pieces) { acc += p.density * len(p); years.push(p.b); fr.push(acc / total); }
  return { warp: { years, fr }, fits };
}
/**
 * 按分段线性变形表将浮点年份映射至 `[0, 1]` 归一化横向比例。
 * @param {{ years: number[], fr: number[] }} warp 变形映射表
 * @param {number} m 浮点时刻
 * @returns {number} 归一化横向位置比例
 */
const warpAt = (warp, m) => {
  const { years, fr } = warp;
  if (m <= years[0]) return fr[0] + (m - years[0]) * (fr[1] - fr[0]) / (years[1] - years[0]);
  for (let i = 1; i < years.length; i += 1) if (m <= years[i]) return fr[i - 1] + (m - years[i - 1]) * (fr[i] - fr[i - 1]) / (years[i] - years[i - 1]);
  const n = years.length - 1;
  return fr[n] + (m - years[n]) * (fr[n] - fr[n - 1]) / (years[n] - years[n - 1]);
};
/**
 * 按分段线性变形表将 `[0, 1]` 横向比例反解回对应的浮点年份。
 * @param {{ years: number[], fr: number[] }} warp 变形映射表
 * @param {number} f 归一化横向比例
 * @returns {number} 反解出的浮点时刻
 */
const warpInvert = (warp, f) => {
  const { years, fr } = warp;
  for (let i = 1; i < fr.length; i += 1) if (f <= fr[i]) return years[i - 1] + (f - fr[i - 1]) * (years[i] - years[i - 1]) / ((fr[i] - fr[i - 1]) || 1);
  return years.at(-1);
};

/**
 * 核心单遍沿革图测量或完整 SVG 绘制函数（支持 `measureOnly` 纯几何试算模式以复用预构建模型索引）。
 * @param {object} raw 沿革数据集
 * @param {number|null} [widthOverride=null] 覆盖画布宽度
 * @param {{ measureOnly?: boolean, preparedContext?: object|null, viewportHeight?: number }} [options={}] 纯测量标志、共享上下文与视口高度
 * @returns {object} 渲染几何摘要与交互查找上下文
 */
function render(raw, widthOverride = null, { measureOnly = false, preparedContext = null, viewportHeight = 0 } = {}) {
  const model = preparedContext?.model || prepareBase(raw);
  let focusKeep = null;
  let shownStart = START;
  const undatedList = [];
  // 根机构及其有证据的后继（改名等）：不和下级一样排成行，统一画在图顶的根机构主带里
  let rootHistoryOrgs = [];
  // 所有成员保留在所属虚拟节点内，后设与时间未载者也不另拆分组。
  // 是否从根部连出仍由各机构的宋初存续证据决定。
  // 按层级视图的真实虚拟节点重新排布，构建直属与展开下级机构的存续条带。
  {
    if (!ORIGINAL_BANDS) ORIGINAL_BANDS = BANDS.map((spec) => ({ ...spec }));
    else BANDS.splice(0, BANDS.length, ...ORIGINAL_BANDS.map((spec) => ({ ...spec })));
    const historyIds = new Set((model.rootHistoryIds || []).map(String));
    const primarySpecs = BANDS.filter((spec) => spec.trunk);
    // 已有可见主带的实体不再作为“本机构沿革”成员重复绘制；隐藏的根主带不算。
    const displayedPrimaryIds = new Set(primarySpecs.filter(spec => !spec.trunk)
      .flatMap(spec => (spec.lanes || []).map(title => model.orgByTitle.get(title)?.id)).filter(id => id != null));
    const historyOrgs = model.orgs.filter(org => !displayedPrimaryIds.has(org.id)
      && (historyIds.has(String(org.id)) || TRUNK_TITLES.has(org.title)));
    // 主带只放根机构的各个名称，以及与它们不同时并存的后继；与根机构同期并存的（如总计司下的左、右计司）仍作普通行
    const spansOf = (org) => org.intervals.filter((span) => !span.displayOnly);
    const rootNamed = historyOrgs.filter((org) => TRUNK_TITLES.has(org.title));
    rootHistoryOrgs = historyOrgs.filter((org) => TRUNK_TITLES.has(org.title) || !rootNamed.some((named) =>
      spansOf(named).some((a) => spansOf(org).some((b) => a.start < b.end - EPS && b.start < a.end - EPS))));
    const rootBandIds = new Set(rootHistoryOrgs.map((org) => String(org.id)));
    const primaryTitles = new Set(primarySpecs.flatMap((spec) => spec.lanes));
    // 下级机构也画：每个机构挂在存续最久的上级下；上溯到三部的放回该部带内（与完整版同），
    // 上溯到三司直属机构的随其归组、排在其下
    const parentOf = preparedContext?.parentOf || createDisplayParentResolver(model.orgs);
    lastModel = model;
    directParentOf = parentOf;
    const deptOf = (org) => {
      const seen = new Set();
      for (let node = parentOf(org); node && !seen.has(node.id); node = parentOf(node)) {
        seen.add(node.id);
        if (TRUNK_TITLES.has(node.title)) return null;
        if (primaryTitles.has(node.title)) return node.title;
      }
      return null;
    };
    const fixedTitles = new Set(primarySpecs.flatMap((spec) => (spec.items || []).map(([title]) => title)));
    const allOthers = raw.orgs.map((org) => model.orgById.get(org.id)).filter((org) => org && !primaryTitles.has(org.title) && !rootBandIds.has(String(org.id)));
    // 收展：三部下属看该部是否展开；其余下级看直接上级是否展开（且上级本身画出）；
    // 网址 ?expand=户部,盐铁 打开时先展开这些机构（便于截图核对），只在首次绘制时用
    if (!directState.urlExpandDone) {
      directState.urlExpandDone = true;
      for (const title of (new URLSearchParams(location.search).get("expand") || "").split(/[,，]/).filter(Boolean)) {
        const org = model.orgByTitle.get(title.trim());
        if (org) directState.expanded.add(org.id);
      }
    }
    // 时间未载的机构（不论哪一层，含展开后的下级）一律看“时间未载”摘要是否展开；
    // reachable：不管时间未载与否，按收展状态它是否该出现（上级已展开且上级本身画出）
    const reachMemo = new Map();
    // 点选聚焦三部（盐铁、度支、户部）时临时视作展开：部带里的下级成为焦点行放大显示（只在聚焦期间，不改用户的收展状态）；
    // 其他机构选中不自动展开下级，照旧由“＋N”收展
    directState.autoExpanded = new Set(sideState.focusIds.size === 1 && primaryTitles.has(model.orgById.get(sideState.selected)?.title) ? [sideState.selected] : []);
    const openNow = id => isDirectExpanded(directState, id);
    const reachable = (org, seen = new Set()) => {
      if (reachMemo.has(org.id)) return reachMemo.get(org.id);
      let result;
      const parent = parentOf(org);
      if (!parent || TRUNK_TITLES.has(parent.title) || seen.has(org.id)) result = true;
      else if (primaryTitles.has(parent.title)) result = openNow(parent.id);
      else { seen.add(org.id); result = openNow(parent.id) && isVisible(parent, seen); }
      reachMemo.set(org.id, result);
      return result;
    };
    // 有可定位记载就按现有存在、隶属不确定性绘制；始设和罢废未载不构成折叠理由。
    // 只有自身记载无法定年的机构收进“时间未载”摘要。
    const foldable = isUndatedMember;
    const isVisible = (org, seen = new Set()) => reachable(org, seen) && (!foldable(org) || directState.showUndated);
    const visibleAll = allOthers.filter((org) => isVisible(org));
    const visibleIds = new Set([...visibleAll.map((org) => org.id),
      ...primarySpecs.flatMap((spec) => spec.lanes || []).map((title) => model.orgByTitle.get(title)?.id).filter((id) => id != null)]);
    // 关系端点及定位所需上级临时加入画面，不改用户原有的展开状态。
    // 根机构（顶部主带）是全图的上级：选中它若也按聚焦排版，全部下级都成焦点行、整图缩小。
    // 选中根机构只高亮主带、看详情，不参与聚焦排版
    const rootIds = new Set(rootHistoryOrgs.map((org) => org.id));
    const focusSelected = rootIds.has(sideState.selected) ? null : sideState.selected;
    const focusSeeds = [...sideState.focusIds].filter((id) => !rootIds.has(id));
    const focus = buildDirectFocus({ orgs: model.orgs, links: model.links, selectedId: focusSelected, selectedIds: focusSeeds,
      parentOf, visibleIds });
    focusKeep = focus?.ids ?? null;
    if (focusKeep) {
      const reachableInFocus = (org, seen = new Set()) => {
        if (focusKeep.has(org.id)) return true;
        if (seen.has(org.id) || (foldable(org) && !directState.showUndated)) return false;
        seen.add(org.id);
        const parent = parentOf(org);
        return Boolean(parent && openNow(parent.id) && reachableInFocus(parent, seen));
      };
      const expandedFocus = buildDirectFocus({ orgs: model.orgs, links: model.links, selectedId: focusSelected, selectedIds: focusSeeds,
        parentOf, visibleIds: new Set(model.orgs.filter((org) => reachableInFocus(org)).map((org) => org.id)) });
      focusKeep = expandedFocus.ids;
    }
    // 选中根机构：焦点只有顶部主带本身（主带放大、其余各行作上下文行），不把全部下级都当焦点
    if (!focusKeep && rootIds.has(sideState.selected)) focusKeep = new Set([sideState.selected]);
    // 聚焦只改变强调程度，原来可见的机构始终保留；额外补出关联端点。
    // 聚焦时，某上级下与焦点无关的下级（如聚焦三司盐铁勾院时它的同级盐铁凭由司）不画：
    // 只留焦点、与焦点有分合关系的机构及其上级；直属三司的无关机构仍收进“其余 N 个机构”
    const internal = (org) => { const parent = parentOf(org); return Boolean(parent && !TRUNK_TITLES.has(parent.title)); };
    const shownNow = (org) => (focusKeep ? focusKeep.has(org.id) || (isVisible(org) && !internal(org)) : isVisible(org));
    const others = focusKeep ? allOthers.filter(shownNow) : visibleAll;
    // “＋N”只数按收展收起的下级；时间未载的不算在内（由“时间未载”摘要统一收放）
    directState.hidden = new Map();
    for (const org of allOthers) {
      if (shownNow(org) || foldable(org)) continue;
      const parent = parentOf(org);
      if (parent && !TRUNK_TITLES.has(parent.title)) directState.hidden.set(parent.id, (directState.hidden.get(parent.id) || 0) + 1);
    }
    const relevantUndated = allOthers.filter(foldable);
    directState.undatedHidden = relevantUndated.filter((org) => reachable(org) && !shownNow(org));
    directState.undatedShown = directState.showUndated && relevantUndated.some(shownNow);
    const primary = primarySpecs.map((spec) => ({
      ...spec,
      items: [
        // 三司带内的左、右计司由总计司段另写，直属版向来不放（放了会在三司带下重影）
        ...(spec.trunk ? [] : (spec.items || []).filter(([title]) => { const org = model.orgByTitle.get(title); return org && deptOf(org) === spec.key && shownNow(org); })),
        ...(spec.trunk ? [] : others.filter((org) => !fixedTitles.has(org.title) && deptOf(org) === spec.key).map((org) => [org.title])),
      ],
    }));
    const inPrimary = new Set(primary.flatMap((spec) => spec.items.map(([title]) => title)));
    const orgs = others.filter((org) => !inPrimary.has(org.title));
    const virtualGroups = buildDirectGroups(orgs, model.orgByTitle.get(CONFIG.root[0]).id, {
      isInitial: (org) => songStartAttested(org) && org.intervals.some((span) => span.start <= START + EPS),
      isUndated: isUndatedMember,
      parentOf,
      single: "直属机构",   // 不按类分段，所有直属机构排成一列
    });
    BANDS.splice(0, BANDS.length, ...primary, ...virtualGroups);
    // 无定年机构从时间布局中移出，避免借用区间生成空行、连线或“始见”注记。
    const collectedUndated = new Set();
    for (const spec of BANDS) {
      spec.items = (spec.items || []).filter(entry => {
        const org = entry[2] || model.orgByTitle.get(entry[0]);
        if (!org || !isUndatedMember(org)) return true;
        if (!collectedUndated.has(org.id)) { undatedList.push(org); collectedUndated.add(org.id); }
        return false;
      });
    }

    // 左边没有任何机构存续时不留空白：起点取当前画出的机构里最早的存续起点
    const drawnOrgs = [...rootHistoryOrgs, ...primarySpecs.flatMap((spec) => spec.lanes || []).map((title) => model.orgByTitle.get(title)), ...others];
    const drawnStarts = drawnOrgs.filter(Boolean).flatMap((org) => org.intervals).filter((span) => span.end > span.start + EPS).map((span) => span.start);
    shownStart = drawnStarts.length ? Math.max(START, Math.floor(Math.min(...drawnStarts))) : START;
  }
  SHOWN_START = shownStart;
  const shownRange = [Math.max(viewRange[0], shownStart), viewRange[1]];
  // SVG 内部宽度与窗口一致，避免整体缩放导致文字变小。
  const viewWidth = widthOverride ?? Math.max(1100, Math.floor(document.getElementById("chart-scroll").clientWidth));
  // 时间分配受窗口宽度约束，字号和行高保持可读。
  // 放大到起点之后的时段时，可视区向左铺满（留出左缘钉住的名称）
  const zoomedStart = shownRange[0] > START + 1e-6;
  const plotLeft = EMBED_AXIS ? EMBED_AXIS.left / EMBED_SCALE : zoomedStart ? 36 : 36 + ROOT_FRAME_PAD;
  const right = EMBED_AXIS ? viewWidth - EMBED_AXIS.right / EMBED_SCALE : 24;
  const ROOT_X = EMBED_AXIS ? 2 : 36;
  const linearScale = buildTimeScale(model, viewWidth, right, labelConstraints(model), { linear: true, range: shownRange, left: plotLeft });
  const { width } = linearScale;
  let { x, invert } = linearScale;
  // 聚焦（时段未放大时）：横向鱼眼，焦点各段拉宽到名字写得下
  const available = width - plotLeft - right;
  const warp = focusKeep && viewRange[0] <= START + 1e-6 && viewRange[1] >= END - 1e-6
    ? buildFocusWarp(model, focusKeep, shownRange, available) : null;
  CURRENT_WARP = warp;
  if (warp) {
    x = (moment) => plotLeft + warpAt(warp, moment) * available;
    invert = (px) => Math.max(shownRange[0], Math.min(END, warpInvert(warp, (px - plotLeft) / available)));
  }
  const zoomed = shownRange[0] > START + 1e-6 || viewRange[1] < END - 1e-6;
  const viewLeft = zoomedStart ? plotLeft : -Infinity;   // 时段起点之前的部分裁掉
  const summaryRows = Number(directState.undatedHidden.length > 0 || directState.undatedShown) + Number(focusKeep != null);
  // 嵌入时底下没有自带时间线：只给底部按钮留位，不另留边距
  const footerGap = EMBED_AXIS ? (14 / Math.max(0.1, EMBED_SCALE)) : Math.max(38, 22 * summaryRows + 16);
  const HISTORY_H = EMBED_AXIS ? 0 : 156;   // 原稿时间轴高（事件、帝王、年号、年份四行）；嵌入时用原项目的时间线
  FOCUS_IDS = focusKeep;
  FOCUS_ROW_COUNT = 0;
  FOCUS_NAT = 0;
  CTX_ROWS = [];
  CTX_COLLAPSED = new Set();
  CTX_LANE_COUNT = 0;
  const phaseTop = 20;
  // 自动生成的名称区间用于数据配色，不等于已划分的历史阶段。
  const headerPhases = CONFIG.hasConfiguredPhases ? PHASES : PHASES.filter(phase => phase.modelSuggested);
  // 顶部注记下画根机构自己的主带（深色粗带、带内写名），示其存续、改名、撤并与复置
  const rootStripOrgs = rootHistoryOrgs.length ? rootHistoryOrgs
    : CONFIG.root.map((title) => model.orgByTitle.get(title)).filter(Boolean);
  // 有分期（模型建议或配置）时，不另画分期表头：分期名写进根机构主带里，按分期分格（见“根机构主带”）
  const phasesInStrip = rootStripOrgs.length > 0 && headerPhases.length > 0;
  const phaseH = headerPhases.length && !phasesInStrip ? 58 : 0;
  // 选中根机构时，主带本身高亮，并在主带下展开它的编制行（与其他机构选中时框底展开编制同一画法）
  const rootSelected = rootStripOrgs.find((org) => org.id === sideState.selected) || null;
  const rootStaffRows = rootSelected && sideState.staffOpen ? staffRowsOf(model, rootSelected) : [];
  // 选中时主带作焦点行，与焦点行同倍放大（倍数由 drawNow 按屏高分配，见 FOCUS_ZOOM）
  // 根机构主带是全图外框的标题条，比下级各行显著粗大
  const ROOT_STRIP_BASE = 32;
  const stripH = rootSelected ? Math.round(ROOT_STRIP_BASE * FOCUS_ZOOM) : ROOT_STRIP_BASE;
  const ROOT_STRIP_H = rootStripOrgs.length ? stripH + 10 + staffHeightOf(rootStaffRows) : 0;
  // 分期写进主带时，顶部的 ▲ 时间点改画在主带下方、与分格线对齐：主带上移到顶，下面多留一行写时间点
  const NOTES_BELOW = phasesInStrip ? 14 : 0;
  const ROOT_STRIP_GEOMETRY = { STRIP_TOP: phasesInStrip ? phaseTop + 2 : phaseTop + phaseH + 18, STRIP_H: stripH };
  ROOT_BAND_IDS = new Set(rootStripOrgs.map((org) => org.id));
  const { bands, itemByOrg, laneBand, bottom: layoutBottom } = layout(model, x, phasesInStrip
    ? ROOT_STRIP_GEOMETRY.STRIP_TOP + stripH + staffHeightOf(rootStaffRows) + NOTES_BELOW + 2
    : ROOT_STRIP_GEOMETRY.STRIP_TOP + 8 + ROOT_STRIP_H);
  if (rootSelected) { FOCUS_NAT += ROOT_STRIP_BASE; FOCUS_ROW_COUNT += 1; }
  // 外框底边在最后一行之下留出内边距（见“根机构外框”）
  // 无定年机构紧凑排在图底，沿用机构字号；不画分隔栏或时间长度。
  const listCells = [];
  const font = FONT.level2;
  const rowH = font + 10;
  const left = plotLeft + 12;
  const rightEdge = width - right - 12;
  let px = left, row = 0;
  for (const org of undatedList) {
    const cellW = textWidth(org.title, font) + 24;
    if (px > left && px + cellW > rightEdge) { px = left; row++; }
    listCells.push({ org, x: px, y: layoutBottom + 4 + row * rowH, width: cellW, font, rowH });
    px += cellW;
  }
  const listHeight = listCells.length ? 4 + (row + 1) * rowH : 0;
  const bottom = layoutBottom + listHeight + ROOT_FRAME_PAD;
  // 嵌入时不写顶部操作提示：分期表头（y=20 起）以上的留白裁掉，只留 2
  const TOP_TRIM = EMBED ? 18 : 0;
  // 排版试算只测内容；最终画布覆盖整个可视区。否则捏合放大后仍在
  // 未放大内容的底边裁切，时间轴上方虽有空间，下级与编制却被截掉。
  const axisY = Math.max(bottom + footerGap,
    !measureOnly && EMBED_AXIS ? viewportHeight + TOP_TRIM - HISTORY_H - (EMBED_AXIS ? 0 : 6) : 0);
  const height = axisY + HISTORY_H + (EMBED_AXIS ? 0 : 6);
  if (measureOnly) return { width, height: height - TOP_TRIM, selected: focusKeep != null };
  hideTooltip(); // 重绘删除悬停节点时不会触发 mouseleave。
  clearTimeout(reorderTimer);
  disposeHoverIntent();
  svg.classed("is-reordered", false);
  svg.attr("width", width).attr("height", height - TOP_TRIM).attr("viewBox", `0 ${TOP_TRIM} ${width} ${height - TOP_TRIM}`);
  // 选中根机构时不淡化其余机构（全图都是它的下级）
  svg.classed("is-selected-view", focusKeep != null && !rootSelected);
  svg.selectAll("*").remove();

  const defs = svg.append("defs");
  const phaseGradient = defs.append("linearGradient").attr("id", "phase-fill-r").attr("x1", 0).attr("x2", 0).attr("y1", 0).attr("y2", 1);
  phaseGradient.append("stop").attr("offset", 0).attr("stop-color", "#eceade");
  phaseGradient.append("stop").attr("offset", 1).attr("stop-color", "#e4e1d3");
  const hatch = defs.append("pattern").attr("id", "dual-parent-r").attr("width", 6).attr("height", 6)
    .attr("patternUnits", "userSpaceOnUse").attr("patternTransform", "rotate(45)");
  hatch.append("rect").attr("width", 2).attr("height", 6).attr("fill", GOLD).attr("opacity", 0.9);

  // 图层放进裁到时间轴上方的框里，可整体局部放大；时间轴另放一层，不随之缩放
  const chartFrame = svg.append("g").attr("class", "chart-frame");
  defs.append("clipPath").attr("id", "chart-frame-clip").append("rect").attr("x", 0).attr("y", 0).attr("width", width).attr("height", axisY - 1);
  chartFrame.attr("clip-path", "url(#chart-frame-clip)");
  const root = chartFrame.append("g").attr("class", "chart-zoom");
  const hoverDetails = new WeakMap();
  if (zoomed) {
    // 时段外照比例画出可视区，这里裁掉；左缘从时段起点处裁（三司根部那一束随之隐去）
    const clipX = Number.isFinite(viewLeft) ? viewLeft - 1 : 0;
    defs.append("clipPath").attr("id", "view-clip").append("rect")
      .attr("x", clipX).attr("y", 0).attr("width", width - clipX).attr("height", height);
    root.attr("clip-path", "url(#view-clip)");
  }
  const gridLayer = root.append("g").attr("class", "grid-layer");
  const branchLayer = root.append("g").attr("class", "branch-layer");
  const bandLayer = root.append("g");
  const itemLayer = root.append("g");
  const linkLayer = root.append("g").style("pointer-events", "none");
  const textLayer = root.append("g").style("pointer-events", "none");
  const overlay = root.append("g").style("pointer-events", "none");
  if (listCells.length) {
    // 与机构图使用同一缩放图层，底部标记不附加分隔线。
    const panel = root.append("g").attr("class", "undated-institution-list");
    for (const cell of listCells) {
      const activate = event => { event.stopPropagation(); event.preventDefault(); selectOrg(cell.org.id, { toggle: event.shiftKey }); };
      const group = panel.append("g").attr("role", "button").attr("tabindex", 0)
        .attr("aria-label", cell.org.title).style("cursor", "pointer")
        .on("click", activate).on("keydown", event => { if (["Enter", " "].includes(event.key)) activate(event); });
      group.append("rect").attr("x", cell.x).attr("y", cell.y)
        .attr("width", cell.width).attr("height", cell.rowH).attr("fill", "transparent");
      const cy = cell.y + cell.rowH / 2;
      group.append("text").attr("x", cell.x).attr("y", cy + cell.font * 0.36)
        .attr("font-size", cell.font).style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", "#351704").text(cell.org.title);
    }
  }


  const phaseTooltipOf = (phase) => (phase.modelSuggested ? [
    `模型建议：${phase.name}`, phase.summary, `依据：${phase.evidenceIds.join("、")}`,
    phase.uncertainties?.length ? `不确定性：${phase.uncertainties.join("；")}` : "",
    phaseSummaryState.disclosure || ""
  ].filter(Boolean).join("\n") : phase.name);
  // 分期表头（分期写进根机构主带时不画）
  (phasesInStrip ? [] : headerPhases).forEach((phase, index) => {
    const phaseTooltip = phaseTooltipOf(phase);
    const x0 = index === 0 ? ROOT_X : x(phase.from);
    const x1 = x(phase.to);
    const width = x1 - x0;
    const headingWidth = textWidth(phase.name, 20) + Math.max(0, Array.from(phase.name).length - 1) * 4;
    const verticalChars = Math.max(2, Math.floor((phaseH - 8) / 10));
    const nameChars = Array.from(phase.name);
    const verticalName = nameChars.length > verticalChars ? nameChars.slice(0, verticalChars - 1).join("") + "…" : phase.name;
    // 样式照原项目底部时间线的帝号一行：纸底不填色，上下细线，分期之间短竖线隔开，墨色字
    if (width > headingWidth + 20) {
      gridLayer.append("text").attr("class", "phase-name").attr("x", (x0 + x1) / 2).attr("y", phaseTop + 30)
        .attr("text-anchor", "middle").attr("font-size", 20).attr("letter-spacing", 4).text(phase.name).append("title").text(phaseTooltip);
      if (phase.sub && !(index === 0 && !CONFIG.hasConfiguredPhases && phaseSummaryState.status !== "idle")
        && width > textWidth(phase.sub, 11) + 16) {
        gridLayer.append("text").attr("class", "phase-sub").attr("x", (x0 + x1) / 2).attr("y", phaseTop + 48)
          .attr("text-anchor", "middle").attr("font-size", 11).text(phase.sub);
      }
    } else {
      gridLayer.append("text").attr("class", "phase-name").attr("x", (x0 + x1) / 2).attr("y", phaseTop + 8)
        .attr("font-size", 10).attr("writing-mode", "vertical-rl").text(verticalName).append("title").text(phaseTooltip);   // 窄的分期竖写，字号一律 10（最长五字放得进表头），不随宽窄变
    }
    if (index === 0 && !CONFIG.hasConfiguredPhases && phaseSummaryState.status !== "idle") {
      const label = phaseSummaryState.status === "loading" ? (phaseSummaryState.progressLabel || "等待模型…") : phaseSummaryState.status === "error" ? "阶段重试" : phaseSummaryState.status === "insufficient" ? "阶段证据不足" : "模型建议";
      if (width > textWidth(label, 11) + 16 && width > headingWidth + 20) {
        const status = gridLayer.append("text").attr("class", "phase-sub").attr("x", (x0 + x1) / 2)
          .attr("y", phaseTop + 48).attr("text-anchor", "middle").attr("font-size", 11).text(label);
        status.append("title").text([phaseSummaryState.error || "阶段由模型依据史料提出，仅供核对；悬停阶段名称查看说明与证据 ID。", phaseSummaryState.disclosure || ""].filter(Boolean).join("\n"));
        if (phaseSummaryState.status === "error") status.attr("role", "button").attr("tabindex", 0).style("cursor", "pointer")
          .on("click", event => { event.stopPropagation(); retryPhaseSummary?.(); })
          .on("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); retryPhaseSummary?.(); } });
      }
    }
    if (index > 0) {
      gridLayer.append("line").attr("class", "phase-separator").attr("x1", x0).attr("x2", x0)
        .attr("y1", phaseTop + 10).attr("y2", phaseTop + phaseH - 10);
    }
  });
  for (const y of (headerPhases.length && !phasesInStrip ? [phaseTop, phaseTop + phaseH] : [])) {
    gridLayer.append("line").attr("class", "phase-rule").attr("x1", ROOT_X).attr("x2", x(END)).attr("y1", y).attr("y2", y);
  }

  const renderCtx = { measureOnly, model, focusKeep, shownStart, undatedList, rootHistoryOrgs, shownRange, viewWidth, zoomedStart, plotLeft, right, ROOT_X, linearScale, width, x, invert, available, warp, zoomed, viewLeft, summaryRows, footerGap, HISTORY_H, phaseTop, headerPhases, rootStripOrgs, phasesInStrip, phaseH, rootSelected, rootStaffRows, ROOT_STRIP_BASE, stripH, ROOT_STRIP_H, NOTES_BELOW, ROOT_STRIP_GEOMETRY, bands, itemByOrg, laneBand, layoutBottom, listCells, font, rowH, left, rightEdge, listHeight, bottom, TOP_TRIM, axisY, height, defs, phaseGradient, hatch, chartFrame, root, hoverDetails, gridLayer, branchLayer, bandLayer, itemLayer, linkLayer, textLayer, overlay, phaseTooltipOf };
  Object.assign(renderCtx, renderBandsAndStaff(renderCtx));
  return renderOverlaysAndHover(renderCtx);
}

Object.defineProperties(globalThis, {
  directState: { get: () => directState, configurable: true },
  MIN_VIEW_SPAN: { get: () => MIN_VIEW_SPAN, configurable: true },
  zoom: { get: () => zoom, configurable: true },
  sideState: { get: () => sideState, configurable: true },
  currentDirectViewState: { get: () => currentDirectViewState, configurable: true },
  notifyDirectViewState: { get: () => notifyDirectViewState, configurable: true },
  restoreDirectViewState: { get: () => restoreDirectViewState, configurable: true },
  NEST_PAD: { get: () => NEST_PAD, configurable: true },
  WARP_FLOOR: { get: () => WARP_FLOOR, configurable: true },
  WARP_FLOOR_MIN: { get: () => WARP_FLOOR_MIN, configurable: true },
  PHASE_MIN: { get: () => PHASE_MIN, configurable: true },
  WARP_MAX: { get: () => WARP_MAX, configurable: true },
  buildFocusWarp: { get: () => buildFocusWarp, configurable: true },
  distribute: { get: () => distribute, configurable: true },
  warpAt: { get: () => warpAt, configurable: true },
  warpInvert: { get: () => warpInvert, configurable: true },
  render: { get: () => render, configurable: true },
  ORIGINAL_BANDS: { get: () => ORIGINAL_BANDS, set: (v) => { ORIGINAL_BANDS = v; }, configurable: true },
  lastData: { get: () => lastData, set: (v) => { lastData = v; }, configurable: true },
  viewRange: { get: () => viewRange, set: (v) => { viewRange = v; }, configurable: true },
  historyDrag: { get: () => historyDrag, set: (v) => { historyDrag = v; }, configurable: true },
  zoomCtx: { get: () => zoomCtx, set: (v) => { zoomCtx = v; }, configurable: true },
  lastViewStateSignature: { get: () => lastViewStateSignature, set: (v) => { lastViewStateSignature = v; }, configurable: true },
  viewStateNotifyTimer: { get: () => viewStateNotifyTimer, set: (v) => { viewStateNotifyTimer = v; }, configurable: true },
  restSelection: { get: () => restSelection, set: (v) => { restSelection = v; }, configurable: true },
  lastModel: { get: () => lastModel, set: (v) => { lastModel = v; }, configurable: true },
  renderInfo: { get: () => renderInfo, set: (v) => { renderInfo = v; }, configurable: true },
  animateNext: { get: () => animateNext, set: (v) => { animateNext = v; }, configurable: true },
  ignoreBlankClickUntil: { get: () => ignoreBlankClickUntil, set: (v) => { ignoreBlankClickUntil = v; }, configurable: true },
  directParentOf: { get: () => directParentOf, set: (v) => { directParentOf = v; }, configurable: true },
  reorderTimer: { get: () => reorderTimer, set: (v) => { reorderTimer = v; }, configurable: true },
  disposeHoverIntent: { get: () => disposeHoverIntent, set: (v) => { disposeHoverIntent = v; }, configurable: true },
  rowShift: { get: () => currentRowShift, set: (v) => { currentRowShift = v; }, configurable: true },
  pauseHoverReorder: { get: () => currentPauseHoverReorder, set: (v) => { currentPauseHoverReorder = v; }, configurable: true },
  syncHoverReorderHooks: { get: () => syncHoverReorderHooks, configurable: true },
  CURRENT_WARP: { get: () => CURRENT_WARP, set: (v) => { CURRENT_WARP = v; }, configurable: true },
  lastWarpKey: { get: () => lastWarpKey, set: (v) => { lastWarpKey = v; }, configurable: true },
  SHOWN_START: { get: () => SHOWN_START, set: (v) => { SHOWN_START = v; }, configurable: true },
  lastCaseMessage: { get: () => lastCaseMessage, set: (v) => { lastCaseMessage = v; }, configurable: true },
  lastSentStart: { get: () => lastSentStart, set: (v) => { lastSentStart = v; }, configurable: true }
});

export { directState, MIN_VIEW_SPAN, zoom, sideState, currentDirectViewState, notifyDirectViewState, restoreDirectViewState, NEST_PAD, WARP_FLOOR, WARP_FLOOR_MIN, PHASE_MIN, WARP_MAX, buildFocusWarp, distribute, warpAt, warpInvert, render, ORIGINAL_BANDS, lastData, viewRange, historyDrag, zoomCtx, lastViewStateSignature, viewStateNotifyTimer, restSelection, lastModel, renderInfo, animateNext, ignoreBlankClickUntil, directParentOf, reorderTimer, disposeHoverIntent, CURRENT_WARP, lastWarpKey, SHOWN_START, lastCaseMessage, lastSentStart };
