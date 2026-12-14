/**
 * 机构沿革单体详图 · 页面渲染：把管线生成的场景写入页面 SVG，并绑定悬停、点击、双击下钻、
 * 原位 Focus ⇄ Context 二维 FLIP 几何过渡与时间轴连续插值动画、底部历史时间轴与游标。
 */
import { t } from "../../text/dict.js";
import { bindHierarchyHistory } from "../../utils/hierarchy_history.js";
import { HISTORY_GEOMETRY } from "../../layout/timeline_layout.js";
import { d3, escapeHtml, hideTooltip, runtime, showTooltip } from "../model.js";
import { GEO } from "./layout.js";
import { defsMarkup } from "./scene.js";
import { warpAt } from "./time_axis.js";
import { buildHoverGatherModel, computeHoverGather } from "./hover_gather.js";

const LAYER_ORDER = ["grid", "bands", "ribbons", "labels", "callouts", "cards", "ruler", "legend"];
const FLIP_DURATION = 620;
const EXIT_GHOST_DURATION = 260;
const RIBBON_DELAY = 260;
const HERO_PULSE_DURATION = 980;
const GATHER_ENTER_MS = 180;
const GATHER_LEAVE_MS = 170;
const GATHER_DURATION = 360;

function appendNode(parent, node) {
  const sel = parent.append(node.tag);
  for (const [key, value] of Object.entries(node.attrs || {})) if (value != null && value !== "") sel.attr(key, value);
  if (node.text != null) sel.text(node.text);
  for (const child of node.children || []) appendNode(sel, child);
  return sel;
}

function isSolidColor(c) {
  return typeof c === "string" && c.trim() && !c.startsWith("url(") && c !== "none" && c !== "transparent";
}

function rectToLocal(rect, invCTM) {
  if (!rect || !invCTM || typeof DOMPoint !== "function") return null;
  if (!(rect.width > 0.2 && rect.height > 0.2)) return null;
  try {
    const p0 = new DOMPoint(rect.left, rect.top).matrixTransform(invCTM);
    const p1 = new DOMPoint(rect.right, rect.bottom).matrixTransform(invCTM);
    const x = Math.min(p0.x, p1.x);
    const y = Math.min(p0.y, p1.y);
    const w = Math.abs(p1.x - p0.x);
    const h = Math.abs(p1.y - p0.y);
    return w > 0.2 && h > 0.2 ? { x, y, w, h } : null;
  } catch {
    return null;
  }
}

function measureBandLocalBox(bandNode) {
  try {
    const shapes = [...bandNode.querySelectorAll(".tv-fill, .tv-ctx-bar, .tv-ov-card-face")];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    let t0 = Infinity, t1 = -Infinity;
    for (const sh of shapes) {
      const b = sh.getBBox();
      if (!(b.width > 0 || b.height > 0)) continue;
      x0 = Math.min(x0, b.x);
      y0 = Math.min(y0, b.y);
      x1 = Math.max(x1, b.x + b.width);
      y1 = Math.max(y1, b.y + b.height);
      const st0 = Number(sh.getAttribute("data-t0"));
      const st1 = Number(sh.getAttribute("data-t1"));
      if (Number.isFinite(st0)) t0 = Math.min(t0, st0);
      if (Number.isFinite(st1)) t1 = Math.max(t1, st1);
    }
    if (!Number.isFinite(x0)) {
      const b = bandNode.getBBox();
      if (!(b.width > 0 || b.height > 0)) return null;
      x0 = b.x; y0 = b.y; x1 = b.x + b.width; y1 = b.y + b.height;
    }
    const w = x1 - x0, h = y1 - y0;
    const fillEl = shapes[0] || null;
    const fill = fillEl?.getAttribute("fill") || null;
    return w > 0.2 && h > 0.2
      ? {
        x: x0, y: y0, w, h,
        t0: Number.isFinite(t0) ? t0 : null,
        t1: Number.isFinite(t1) ? t1 : null,
        fill,
        fillEl,
        isCtx: bandNode.classList.contains("tv-ctx-item"),
      }
      : null;
  } catch {
    return null;
  }
}

function measureTickClientX(node) {
  try {
    const r = node.getBoundingClientRect?.();
    if (r && Number.isFinite(r.left)) return r.left + r.width / 2;
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * 在 drawNow 清空旧 SVG 尺寸样式之前，以真实屏幕坐标（getBoundingClientRect）采集每条谱系的逐段包围盒、
 * 底色与即将退场的元素残影，确保跨缩放倍率（如 0.72 -> 1.0）与跨滚屏切换依然零跳动。
 */
export function capturePendingTrackSnapshot(svgNode) {
  runtime.pendingLiveTrackSnap = null;
  if (!svgNode || runtime.lastTrackPrimaryRootId == null) return null;
  if ((runtime.zoom?.k ?? 1) !== 1) return null;
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return null;
  const prevRoot = svgNode.querySelector?.(".track-view-root");
  if (!prevRoot || typeof prevRoot.getBoundingClientRect !== "function") return null;

  const piecesByLineage = new Map();
  const ghosts = [];
  for (const bandNode of prevRoot.querySelectorAll(".tv-layer-bands > g.band[data-lineage]")) {
    const key = bandNode.getAttribute("data-lineage");
    if (!key) continue;
    const isCtx = bandNode.classList.contains("tv-ctx-item");
    const shapes = [...bandNode.querySelectorAll(".tv-fill, .tv-ctx-bar, .tv-ov-card-face")];
    if (!shapes.length) continue;
    if (!piecesByLineage.has(key)) piecesByLineage.set(key, []);
    const list = piecesByLineage.get(key);
    for (const sh of shapes) {
      let rect;
      try { rect = sh.getBoundingClientRect(); } catch { continue; }
      if (!(rect && rect.width > 0.5 && rect.height > 0.5)) continue;
      const t0 = Number(sh.getAttribute("data-t0"));
      const t1 = Number(sh.getAttribute("data-t1"));
      const fill = sh.getAttribute("fill") || null;
      const stroke = sh.getAttribute("stroke") || null;
      const fillOpacity = sh.getAttribute("fill-opacity") || null;
      const strokeDash = sh.getAttribute("stroke-dasharray") || null;
      const pieceRec = {
        key,
        rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
        t0: Number.isFinite(t0) ? t0 : null,
        t1: Number.isFinite(t1) ? t1 : null,
        fill,
        stroke,
        fillOpacity,
        strokeDash,
        isCtx,
      };
      list.push(pieceRec);
      if (ghosts.length < 72) ghosts.push(pieceRec);
    }
  }
  if (!piecesByLineage.size) return null;

  const ticksByMoment = new Map();
  for (const node of prevRoot.querySelectorAll(".tv-layer-ruler [data-tick-moment], .tv-layer-grid [data-tick-moment]")) {
    const mk = node.getAttribute("data-tick-moment");
    if (!mk || ticksByMoment.has(mk)) continue;
    const cx = measureTickClientX(node);
    if (cx != null) ticksByMoment.set(mk, cx);
  }

  const snap = {
    scopeKey: runtime.lastTrackPrimaryRootId,
    prevRootLineageId: runtime.lastTrackRenderedRootLinId ?? null,
    piecesByLineage,
    ghosts,
    ticksByMoment,
    prevWarp: runtime.liveInterpolatedWarp !== undefined ? runtime.liveInterpolatedWarp : (runtime.prevTrackWarp ?? null),
    prevRange: runtime.prevTrackRange ?? null,
  };
  runtime.pendingLiveTrackSnap = snap;
  return snap;
}

/**
 * 为新帧中某条谱系的一个连续运行段，从旧帧同谱系的所有历史分段中按时间重叠度找到最精确的一对一源块；
 * 若旧块覆盖更长时间区间（如完整三司拆分为多段），按比例切出对应横向区间，杜绝夸张拉伸。
 */
function matchOldPieceInLocal(oldPieces, newBox, invCTM) {
  if (!oldPieces?.length || !invCTM) return null;
  let best = null;
  let bestScore = -Infinity;
  const hasNewT = newBox.t0 != null && newBox.t1 != null && newBox.t1 > newBox.t0;
  for (const op of oldPieces) {
    const local = rectToLocal(op.rect, invCTM);
    if (!local) continue;
    let score = 0;
    if (hasNewT && op.t0 != null && op.t1 != null && op.t1 > op.t0) {
      const ov = Math.min(newBox.t1, op.t1) - Math.max(newBox.t0, op.t0);
      if (ov > 0) {
        const union = Math.max(newBox.t1, op.t1) - Math.min(newBox.t0, op.t0);
        score = 1000 + (ov / Math.max(1e-6, union)) * 100;
      } else {
        const midA = (newBox.t0 + newBox.t1) / 2;
        const midB = (op.t0 + op.t1) / 2;
        score = -Math.abs(midA - midB);
      }
    } else {
      const distX = Math.abs((local.x + local.w / 2) - (newBox.x + newBox.w / 2));
      const distY = Math.abs((local.y + local.h / 2) - (newBox.y + newBox.h / 2));
      score = -(distX + distY * 0.5);
    }
    if (score > bestScore) {
      bestScore = score;
      best = { op, local };
    }
  }
  if (!best) return null;

  // 若旧块跨度远大于新块且包含新块（如三司主带在切入聚焦后按总计司拆段），按时间比例切出横向对应切片，避免横轴 4 倍压缩回弹
  let box = best.local;
  const { op } = best;
  if (hasNewT && op.t0 != null && op.t1 != null && op.t1 > op.t0 + 1e-4) {
    const oldSpan = op.t1 - op.t0;
    const newSpan = newBox.t1 - newBox.t0;
    const ov = Math.min(newBox.t1, op.t1) - Math.max(newBox.t0, op.t0);
    if (ov > newSpan * 0.5 && oldSpan > newSpan * 1.45) {
      const f0 = Math.max(0, Math.min(1, (newBox.t0 - op.t0) / oldSpan));
      const f1 = Math.max(f0 + 0.02, Math.min(1, (newBox.t1 - op.t0) / oldSpan));
      box = {
        x: box.x + f0 * box.w,
        y: box.y,
        w: Math.max(2, (f1 - f0) * box.w),
        h: box.h,
      };
    }
  }
  return { ...box, fill: op.fill, isCtx: op.isCtx };
}

function runTrackFlipTransition({
  rootNode,
  prevSnap,
  view,
  paintHistory,
  EMBED_AXIS,
}) {
  if (!prevSnap || !rootNode || typeof requestAnimationFrame !== "function") return;
  const invCTM = rootNode.getScreenCTM?.()?.inverse?.() || null;
  if (!invCTM) return;

  // ── 阶段 1：纯读取新帧全部目标几何与屏幕坐标变换（严禁读写交错触发布局抖动）
  const newBandEntries = [];
  const matchedOldByNode = new Map();
  const newLineageKeys = new Set();
  const primaryBoxByLineage = new Map();
  const primaryOldByLineage = new Map();

  for (const node of rootNode.querySelectorAll(".tv-layer-bands > g.band[data-lineage]")) {
    const key = node.getAttribute("data-lineage");
    const box = measureBandLocalBox(node);
    if (!key || !box) continue;
    newLineageKeys.add(key);
    const oldMatch = matchOldPieceInLocal(prevSnap.piecesByLineage.get(key), box, invCTM);
    newBandEntries.push({ key, node, box, old: oldMatch });
    if (oldMatch) matchedOldByNode.set(node, oldMatch);
    const prevPrimary = primaryBoxByLineage.get(key);
    if (!prevPrimary || box.w > prevPrimary.w) {
      primaryBoxByLineage.set(key, box);
      if (oldMatch) primaryOldByLineage.set(key, oldMatch);
    }
  }
  if (!newBandEntries.length) return;

  let hasMeaningfulChange = false;
  for (const { box, old } of newBandEntries) {
    if (!old) { hasMeaningfulChange = true; break; }
    if (Math.abs(old.x - box.x) > 0.8 || Math.abs(old.y - box.y) > 0.8
      || Math.abs(old.w - box.w) > 0.8 || Math.abs(old.h - box.h) > 0.8
      || (isSolidColor(old.fill) && isSolidColor(box.fill) && old.fill !== box.fill)) {
      hasMeaningfulChange = true;
      break;
    }
  }
  if (!hasMeaningfulChange) return;

  const tickMoves = [];
  for (const node of rootNode.querySelectorAll(".tv-layer-ruler [data-tick-moment], .tv-layer-grid [data-tick-moment]")) {
    const mk = node.getAttribute("data-tick-moment");
    const oldClientX = mk ? prevSnap.ticksByMoment.get(mk) : null;
    const newClientX = measureTickClientX(node);
    if (oldClientX != null && newClientX != null && Math.abs(oldClientX - newClientX) > 0.8) {
      const pOld = new DOMPoint(oldClientX, 0).matrixTransform(invCTM);
      const pNew = new DOMPoint(newClientX, 0).matrixTransform(invCTM);
      const dx = pOld.x - pNew.x;
      if (Math.abs(dx) > 0.5) tickMoves.push({ node, dx });
    }
  }

  runtime.flipUntil = (typeof performance !== "undefined" ? performance.now() : Date.now()) + FLIP_DURATION + 60;
  const hostSvg = rootNode.ownerSVGElement;
  if (hostSvg) {
    clearTimeout(runtime.flipOverflowTimer);
    hostSvg.style.overflow = "visible";
    runtime.flipOverflowTimer = setTimeout(() => { hostSvg.style.overflow = ""; }, FLIP_DURATION + 80);
  }

  // ── 阶段 0（0–220ms）：退场残影层——让无关同级条带在原屏幕坐标柔和淡出，消除 0ms 瞬灭断层
  const departingGhosts = (prevSnap.ghosts || []).filter((g) => !newLineageKeys.has(g.key));
  if (departingGhosts.length) {
    const ghostLayer = d3.select(rootNode)
      .insert("g", ":first-child")
      .attr("class", "tv-exit-ghosts")
      .style("pointer-events", "none");
    for (const gRec of departingGhosts) {
      const lb = rectToLocal(gRec.rect, invCTM);
      if (!lb) continue;
      ghostLayer.append("rect")
        .attr("x", lb.x)
        .attr("y", lb.y)
        .attr("width", lb.w)
        .attr("height", lb.h)
        .attr("rx", gRec.isCtx ? 1.4 : 0)
        .attr("fill", isSolidColor(gRec.fill) ? gRec.fill : "#ebe0cd")
        .attr("fill-opacity", gRec.fillOpacity ?? (gRec.isCtx ? 0.8 : 0.72))
        .attr("stroke", isSolidColor(gRec.stroke) ? gRec.stroke : "none")
        .attr("stroke-width", isSolidColor(gRec.stroke) ? 0.8 : null)
        .attr("stroke-dasharray", gRec.strokeDash || null);
    }
    ghostLayer
      .style("opacity", 0.9)
      .transition("tv-ghost-exit")
      .duration(EXIT_GHOST_DURATION)
      .ease(d3.easeCubicOut)
      .style("opacity", 0)
      .on("end interrupt", () => ghostLayer.remove());
  }

  // ── 阶段 1（0–500ms）：逐段屏幕空间二维 FLIP 形变 + 底色平滑渐变（如 浅米 #f2ebe0 ⇄ 青绿 #d4e0d5）
  const rootKey = view.tm.rootLineageId != null ? String(view.tm.rootLineageId) : null;
  const rootOld = rootKey ? primaryOldByLineage.get(rootKey) : null;
  const rootNew = rootKey ? primaryBoxByLineage.get(rootKey) : null;
  const heroSwitched = prevSnap.prevRootLineageId != null && rootKey != null && String(prevSnap.prevRootLineageId) !== rootKey;
  const fallbackDy = (rootOld && rootNew)
    ? Math.max(-180, Math.min(180, (rootOld.y + rootOld.h / 2) - (rootNew.y + rootNew.h / 2)))
    : 0;

  for (const { key, node, box, old } of newBandEntries) {
    if (old) {
      const sx = Math.max(0.08, Math.min(8, old.w / Math.max(1, box.w)));
      const sy = Math.max(0.08, Math.min(12, old.h / Math.max(1, box.h)));
      const tx = old.x - sx * box.x;
      const ty = old.y - sy * box.y;
      if (Math.abs(sx - 1) > 0.003 || Math.abs(sy - 1) > 0.003 || Math.abs(tx) > 0.4 || Math.abs(ty) > 0.4) {
        node.classList.add("is-flip-morphing");
        d3.select(node)
          .interrupt("tv-flip")
          .attr("transform", `matrix(${sx.toFixed(5)},0,0,${sy.toFixed(5)},${tx.toFixed(2)},${ty.toFixed(2)})`)
          .transition("tv-flip")
          .duration(FLIP_DURATION)
          .ease(d3.easeCubicInOut)
          .attr("transform", "matrix(1,0,0,1,0,0)")
          .on("end interrupt", () => {
            node.removeAttribute("transform");
            node.classList.remove("is-flip-morphing");
          });
      }
      // 关键感知桥梁：色带角色切换（如米褐/浅米容器 → 青绿外框、纯白条带 → 暖米主角）时平滑渐变底色，绝不 0ms 闪变！
      if (box.fillEl && isSolidColor(old.fill) && isSolidColor(box.fill) && old.fill !== box.fill) {
        const interp = d3.interpolateRgb(old.fill, box.fill);
        d3.select(box.fillEl)
          .interrupt("tv-color")
          .attr("fill", old.fill)
          .transition("tv-color")
          .duration(FLIP_DURATION)
          .ease(d3.easeCubicInOut)
          .attrTween("fill", () => (tNorm) => interp(tNorm))
          .on("end interrupt", () => box.fillEl.setAttribute("fill", box.fill));
      }
      if (old.isCtx !== box.isCtx) {
        d3.select(node)
          .interrupt("tv-fade")
          .style("opacity", 0.68)
          .transition("tv-fade")
          .duration(FLIP_DURATION * 0.75)
          .ease(d3.easeCubicOut)
          .style("opacity", null);
      }
    } else {
      // 新入场的关联伙伴（如跨部勾院）：延后 150ms 柔顺滑入，避免与主角抢焦点
      d3.select(node)
        .interrupt("tv-flip")
        .attr("transform", `translate(0,${(fallbackDy * 0.45).toFixed(1)})`)
        .style("opacity", 0)
        .transition("tv-flip")
        .delay(150)
        .duration(FLIP_DURATION - 150)
        .ease(d3.easeCubicOut)
        .attr("transform", "translate(0,0)")
        .style("opacity", null)
        .on("end interrupt", () => {
          node.removeAttribute("transform");
          node.style.opacity = "";
        });
    }

    // 聚焦确认微光脉冲：当刚切入新主角（如点击户部勾院）时，给主角色带一圈克制的朱砂暖晕提示“你点的就是这条”
    if (heroSwitched && key === rootKey && box.fillEl) {
      const pulseD = box.fillEl.getAttribute("d");
      if (pulseD) {
        const halo = d3.select(node)
          .append("path")
          .attr("class", "tv-hero-focus-halo")
          .attr("d", pulseD)
          .attr("fill", "none")
          .attr("stroke", "#b53d2e")
          .attr("stroke-width", 2.4)
          .attr("stroke-opacity", 0)
          .style("pointer-events", "none");
        halo.transition("tv-hero-in")
          .delay(200)
          .duration(240)
          .ease(d3.easeCubicOut)
          .attr("stroke-opacity", 0.65)
          .transition("tv-hero-out")
          .duration(HERO_PULSE_DURATION - 440)
          .ease(d3.easeCubicIn)
          .attr("stroke-opacity", 0)
          .on("end interrupt", () => halo.remove());
      }
    }
  }

  // 文字与胶囊仅做纯平移（绝不拉伸变形字体），按最近同谱系分段平移到位
  const entriesByKey = new Map();
  for (const e of newBandEntries) {
    if (!entriesByKey.has(e.key)) entriesByKey.set(e.key, []);
    entriesByKey.get(e.key).push(e);
  }
  for (const labelNode of rootNode.querySelectorAll(".tv-layer-labels > *")) {
    const key = labelNode.getAttribute("data-lineage");
    const cands = key ? entriesByKey.get(key) : null;
    let bestEntry = null;
    if (cands?.length) {
      const lx = Number(labelNode.getAttribute("x"));
      if (Number.isFinite(lx) && cands.length > 1) {
        bestEntry = cands.reduce((b, c) => (
          Math.abs((c.box.x + c.box.w / 2) - lx) < Math.abs((b.box.x + b.box.w / 2) - lx) ? c : b
        ), cands[0]);
      } else {
        bestEntry = cands.find((c) => c.old) || cands[0];
      }
    }
    const old = bestEntry?.old || (key ? primaryOldByLineage.get(key) : null);
    const cur = bestEntry?.box || (key ? primaryBoxByLineage.get(key) : null);
    if (old && cur) {
      const dx = Math.max(-280, Math.min(280, (old.x + old.w / 2) - (cur.x + cur.w / 2)));
      const dy = Math.max(-280, Math.min(280, (old.y + old.h / 2) - (cur.y + cur.h / 2)));
      const sel = d3.select(labelNode).interrupt("tv-flip");
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        sel.attr("transform", `translate(${dx.toFixed(1)},${dy.toFixed(1)})`)
          .transition("tv-flip")
          .duration(FLIP_DURATION)
          .ease(d3.easeCubicInOut)
          .attr("transform", "translate(0,0)")
          .on("end interrupt", () => labelNode.removeAttribute("transform"));
      }
      if (old.isCtx) {
        sel.interrupt("tv-fade")
          .style("opacity", 0)
          .transition("tv-fade")
          .delay(180)
          .duration(FLIP_DURATION - 180)
          .ease(d3.easeCubicOut)
          .style("opacity", null);
      }
    } else {
      d3.select(labelNode)
        .interrupt("tv-fade")
        .style("opacity", 0)
        .transition("tv-fade")
        .delay(200)
        .duration(FLIP_DURATION - 200)
        .ease(d3.easeCubicOut)
        .style("opacity", null);
    }
  }

  // ── 阶段 2（260–660ms）：分阶段展流带——待色带基本到位后，Port-Flow 流带柔顺显影串联全局
  for (const extraNode of rootNode.querySelectorAll(".tv-layer-ribbons > *, .tv-layer-callouts > *:not(.tv-ctx-hover-label)")) {
    d3.select(extraNode)
      .interrupt("tv-fade")
      .style("opacity", 0)
      .transition("tv-fade")
      .delay(RIBBON_DELAY)
      .duration(FLIP_DURATION - RIBBON_DELAY + 40)
      .ease(d3.easeCubicOut)
      .style("opacity", null);
  }

  // 顶部标尺刻度与纵向网格虚线横向平滑滑动
  for (const { node, dx } of tickMoves) {
    d3.select(node)
      .interrupt("tv-flip")
      .attr("transform", `translate(${dx.toFixed(2)},0)`)
      .transition("tv-flip")
      .duration(FLIP_DURATION)
      .ease(d3.easeCubicInOut)
      .attr("transform", "translate(0,0)")
      .on("end interrupt", () => node.removeAttribute("transform"));
  }

  // ── 阶段 3：连续插值横向鱼眼 warp，驱动底部帝号时间轴与独立页时间轴同步丝滑伸缩
  const [r0, r1] = view.range;
  const prevWarp = prevSnap.prevWarp;
  const nextWarp = view.warp || null;
  if (r1 > r0 + 1e-6 && (prevWarp || nextWarp)) {
    const yearSet = new Set([r0, r1]);
    for (const y of prevWarp?.years || []) if (y >= r0 && y <= r1) yearSet.add(+y.toFixed(6));
    for (const y of nextWarp?.years || []) if (y >= r0 && y <= r1) yearSet.add(+y.toFixed(6));
    const years = [...yearSet].sort((a, b) => a - b);
    const evalWarp = (w, m) => (w ? warpAt(w, m) : (m - r0) / (r1 - r0));
    const fr0 = years.map((y) => evalWarp(prevWarp, y));
    const fr1 = years.map((y) => evalWarp(nextWarp, y));
    const maxDiff = years.reduce((mx, _, i) => Math.max(mx, Math.abs(fr1[i] - fr0[i])), 0);
    if (maxDiff > 0.002) {
      if (runtime.trackWarpRaf) cancelAnimationFrame(runtime.trackWarpRaf);
      runtime.trackWarpTweenActive = true;
      const avail = Math.max(1, view.plotRight - view.plotLeft);
      const tStart = typeof performance !== "undefined" ? performance.now() : Date.now();
      const step = (now) => {
        const rawT = Math.min(1, Math.max(0, ((now || Date.now()) - tStart) / FLIP_DURATION));
        const e = d3.easeCubicInOut(rawT);
        const blended = rawT >= 1
          ? nextWarp
          : { years, fr: fr0.map((a, i) => a + (fr1[i] - a) * e) };
        runtime.liveInterpolatedWarp = blended;
        if (!EMBED_AXIS) {
          const scaleFn = blended
            ? (m) => view.plotLeft + warpAt(blended, m) * avail
            : (m) => view.plotLeft + ((m - r0) / (r1 - r0)) * avail;
          paintHistory(scaleFn, r0, r1);
        }
        if (runtime.EMBED && typeof window !== "undefined") {
          window.parent.postMessage({ type: "evolution:warp", warp: blended }, "*");
        }
        if (rawT < 1) {
          runtime.trackWarpRaf = requestAnimationFrame(step);
        } else {
          runtime.trackWarpRaf = 0;
          runtime.trackWarpTweenActive = false;
          runtime.liveInterpolatedWarp = undefined;
          runtime.lastWarpKey = JSON.stringify(nextWarp);
        }
      };
      runtime.trackWarpRaf = requestAnimationFrame(step);
    }
  }
}

/**
 * 在 drawNow 完成最终 SVG CSS 宽高缩放后立即触发已挂起的三阶段屏幕空间 FLIP 过渡。
 */
export function flushPendingTrackFlip() {
  const fn = runtime.pendingTrackFlipRunner;
  runtime.pendingTrackFlipRunner = null;
  if (typeof fn === "function") fn();
}

/**
 * @param {object} params svg / view（prepareTrackView 输出）/ width / TOP_TRIM / EMBED_AXIS / HISTORY_H / actions
 */
export function renderTrackView({ svg, view, width, TOP_TRIM = 0, EMBED_AXIS = null, HISTORY_H = 0, flipScopeKey = null, deferFlip = false, actions = {} }) {
  const { scene, height, axisY, plotLeft, plotRight, x, invert, range } = view;
  const svgNode = svg.node?.() || null;
  const effectiveScopeKey = flipScopeKey ?? view.tm.primaryRootId;
  const preCaptured = runtime.pendingLiveTrackSnap && runtime.pendingLiveTrackSnap.scopeKey === effectiveScopeKey
    ? runtime.pendingLiveTrackSnap
    : null;
  runtime.pendingLiveTrackSnap = null;
  const prevSnap = preCaptured || (runtime.lastTrackPrimaryRootId === effectiveScopeKey ? capturePendingTrackSnapshot(svgNode) : null);
  runtime.pendingLiveTrackSnap = null;
  if (runtime.trackWarpRaf) {
    cancelAnimationFrame(runtime.trackWarpRaf);
    runtime.trackWarpRaf = 0;
    runtime.trackWarpTweenActive = false;
  }

  hideTooltip();
  clearTimeout(runtime.reorderTimer);
  runtime.disposeHoverIntent?.();
  svg.classed("is-reordered", false)
    .classed("has-vlink-gather", false)
    .classed("is-gather-transitioning", false)
    .classed("is-selected-view", false)
    .classed("is-subfocus-active", Boolean(view.tm.focusContext?.isCompressed))
    .classed("is-layered-view", true)
    .classed("is-single-entity-view", true)
    .attr("width", width)
    .attr("height", height - TOP_TRIM)
    .attr("viewBox", `0 ${TOP_TRIM} ${width} ${height - TOP_TRIM}`);
  svg.selectAll("*").remove();
  svg.append("defs").html(defsMarkup(plotRight, width, scene.extraDefs));

  const root = svg.append("g").attr("class", "chart-zoom single-entity-root track-view-root");
  const hoverLabelByLin = new Map();
  const gatherModel = buildHoverGatherModel(view.tm, view.geo);
  const vbundleEntries = [];
  const unitNodesByKey = new Map();
  const ribbonEntries = [];
  let gatherEnterTimer = null;
  let gatherLeaveTimer = null;
  let gatherTransitionEndTimer = null;
  let pendingGatherUnit = null;
  let activeGatherPlan = null;

  const clearGatherTimers = () => {
    if (gatherEnterTimer) { clearTimeout(gatherEnterTimer); gatherEnterTimer = null; }
    if (gatherLeaveTimer) { clearTimeout(gatherLeaveTimer); gatherLeaveTimer = null; }
    if (gatherTransitionEndTimer) { clearTimeout(gatherTransitionEndTimer); gatherTransitionEndTimer = null; }
    pendingGatherUnit = null;
  };
  const applyHoverGather = (plan, immediate = false) => {
    const hadMotion = Boolean(activeGatherPlan?.hasMotion);
    activeGatherPlan = plan || null;
    const hasPlan = Boolean(activeGatherPlan);
    const hasMotion = Boolean(activeGatherPlan?.hasMotion);
    if (gatherTransitionEndTimer) { clearTimeout(gatherTransitionEndTimer); gatherTransitionEndTimer = null; }
    if (immediate) {
      svg.classed("is-gather-transitioning", false);
    } else if (hasPlan || hadMotion) {
      svg.classed("is-gather-transitioning", true);
      if (!hasPlan) {
        gatherTransitionEndTimer = setTimeout(() => {
          gatherTransitionEndTimer = null;
          if (!activeGatherPlan) svg.classed("is-gather-transitioning", false);
        }, GATHER_DURATION + 40);
      }
    }
    svg.classed("has-vlink-gather", hasPlan).classed("is-reordered", hasMotion);
    for (const [uk, nodes] of unitNodesByKey) {
      const isAnchor = hasPlan && uk === activeGatherPlan.hoveredUnitKey;
      const isPeer = hasPlan && (activeGatherPlan.relatedUnits.has(uk) || activeGatherPlan.relatedContainers.has(uk));
      const isHostOnly = hasPlan && !activeGatherPlan.relatedUnits.has(uk) && activeGatherPlan.relatedContainers.has(uk);
      const dy = hasMotion ? (activeGatherPlan.shiftByUnit.get(uk) || 0) : 0;
      const tr = Math.abs(dy) > 0.5 ? `translate(0px, ${dy.toFixed(2)}px)` : "";
      for (const elNode of nodes) {
        elNode.classList.toggle("is-gather-anchor", isAnchor);
        elNode.classList.toggle("is-gather-peer", isPeer);
        elNode.classList.toggle("is-gather-host", isHostOnly);
        elNode.style.transform = tr;
      }
    }
    for (const re of ribbonEntries) {
      const dys = re.units.map((uk) => (hasMotion ? (activeGatherPlan.shiftByUnit.get(uk) || 0) : 0));
      const sameShift = dys.length > 0 && dys.every((d) => Math.abs(d - dys[0]) <= 0.5);
      const isPeer = hasPlan && re.units.some((uk) => activeGatherPlan.relatedUnits.has(uk)) && sameShift;
      const isSplit = hasMotion && !sameShift;
      const tr = sameShift && Math.abs(dys[0]) > 0.5 ? `translate(0px, ${dys[0].toFixed(2)}px)` : "";
      re.el.classList.toggle("is-gather-peer", isPeer);
      re.el.classList.toggle("is-gather-split-ribbon", isSplit);
      re.el.style.transform = tr;
    }
    if (immediate && hadMotion) {
      svgNode?.getBoundingClientRect?.();
    }
    const head = 5.4;
    const half = 3.0;
    const dur = immediate ? 0 : GATHER_DURATION;
    for (const vbe of vbundleEntries) {
      const { vb, dotUnits, arrowUnits, allUnits } = vbe;
      const hit = hasPlan && allUnits.has(activeGatherPlan.hoveredUnitKey);
      vbe.el.classList.toggle("is-vlink-strong", hasPlan ? hit : vbe.baseSelected);
      vbe.el.classList.toggle("is-vlink-dim", hasPlan && !hit);
      const dyOf = (uk) => (hasMotion && uk ? (activeGatherPlan.shiftByUnit.get(uk) || 0) : 0);
      const shiftedDots = (vb.dots || []).map((d, i) => ({
        y: d.y + dyOf(dotUnits[i]),
        hasLin: d.lineageId != null,
      }));
      const shiftedArrows = (vb.arrows || []).map((a, i) => ({
        y: a.y + dyOf(arrowUnits[i]),
        dir: a.dir || 1,
      }));
      const anchorYs = [
        ...shiftedDots.filter((d) => d.hasLin).map((d) => d.y),
        ...shiftedArrows.map((a) => a.y),
      ];
      const minY = anchorYs.length ? Math.min(...anchorYs) : vb.minY;
      const maxY = anchorYs.length ? Math.max(...anchorYs) : vb.maxY;
      for (const sd of shiftedDots) {
        if (!sd.hasLin) sd.y = (minY + maxY) / 2;
      }
      const firstArr = shiftedArrows[0];
      const labelY = firstArr ? firstArr.y - firstArr.dir * 6 : (minY + maxY) / 2;
      const applyAttr = (node, attrs) => {
        if (!node) return;
        const selNode = d3.select(node).interrupt("tv-vlink-gather");
        if (dur <= 0) {
          for (const [k, v] of Object.entries(attrs)) selNode.attr(k, v);
        } else {
          const tr = selNode.transition("tv-vlink-gather").duration(dur).ease(d3.easeCubicOut);
          for (const [k, v] of Object.entries(attrs)) tr.attr(k, v);
        }
      };
      applyAttr(vbe.hitRect, { y: minY - 3, height: Math.max(8, maxY - minY + 6) });
      applyAttr(vbe.shaft, { y1: minY, y2: maxY });
      vbe.dots.forEach((dotEl, i) => {
        if (shiftedDots[i]) applyAttr(dotEl, { cy: shiftedDots[i].y });
      });
      vbe.arrows.forEach((arrEl, i) => {
        const sa = shiftedArrows[i];
        if (!sa) return;
        const dPath = `M${vb.px - half},${sa.y - sa.dir * head} L${vb.px},${sa.y} L${vb.px + half},${sa.y - sa.dir * head} Z`;
        applyAttr(arrEl, { d: dPath });
      });
      applyAttr(vbe.tag, { y: labelY + 3.5 });
    }
  };
  const resetHoverGather = (immediate = false) => {
    clearGatherTimers();
    if (activeGatherPlan) applyHoverGather(null, immediate);
  };
  const scheduleHoverGather = (unitKey) => {
    if (gatherLeaveTimer) { clearTimeout(gatherLeaveTimer); gatherLeaveTimer = null; }
    if (!unitKey) return;
    if (activeGatherPlan?.hoveredUnitKey === unitKey || pendingGatherUnit === unitKey) return;
    if (gatherEnterTimer) { clearTimeout(gatherEnterTimer); gatherEnterTimer = null; }
    pendingGatherUnit = unitKey;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const flipRem = Math.max(0, (runtime.flipUntil || 0) - now);
    const delay = Math.max(GATHER_ENTER_MS, flipRem > 0 ? flipRem + 40 : 0);
    gatherEnterTimer = setTimeout(() => {
      gatherEnterTimer = null;
      pendingGatherUnit = null;
      const plan = computeHoverGather(gatherModel, unitKey);
      if (plan) applyHoverGather(plan, false);
      else if (activeGatherPlan) applyHoverGather(null, false);
    }, delay);
  };
  const scheduleHoverClear = () => {
    if (gatherEnterTimer) { clearTimeout(gatherEnterTimer); gatherEnterTimer = null; }
    pendingGatherUnit = null;
    if (!activeGatherPlan) return;
    if (gatherLeaveTimer) clearTimeout(gatherLeaveTimer);
    gatherLeaveTimer = setTimeout(() => {
      gatherLeaveTimer = null;
      applyHoverGather(null, false);
    }, GATHER_LEAVE_MS);
  };
  runtime.disposeHoverIntent = () => clearGatherTimers();

  for (const key of LAYER_ORDER) {
    const layer = root.append("g").attr("class", `tv-layer tv-layer-${key}`);
    for (const node of scene.layers[key]) {
      const sel = appendNode(layer, node);
      const rawDomNode = sel.node();
      if (node.attrs?.["data-ctx-lineage"] != null) {
        hoverLabelByLin.set(String(node.attrs["data-ctx-lineage"]), rawDomNode);
      }
      if (node.attrs?.["data-gather-unit"] != null && rawDomNode) {
        const uk = String(node.attrs["data-gather-unit"]);
        rawDomNode.classList.add("tv-gather-movable");
        if (!unitNodesByKey.has(uk)) unitNodesByKey.set(uk, []);
        unitNodesByKey.get(uk).push(rawDomNode);
      }
      if (node.attrs?.["data-ribbon-units"] != null && rawDomNode) {
        const units = String(node.attrs["data-ribbon-units"]).split(",").filter(Boolean);
        if (units.length) {
          rawDomNode.classList.add("tv-gather-movable");
          ribbonEntries.push({ el: rawDomNode, units });
        }
      }
      const meta = node.meta;
      if (!meta) continue;
      let vbeSelf = null;
      if (meta.vbundle && rawDomNode) {
        const vb = meta.vbundle;
        const dotUnits = (vb.dots || []).map((d) => (d.lineageId != null ? gatherModel.resolveUnitKey(d.lineageId, d.y) : null));
        const arrowUnits = (vb.arrows || []).map((a) => (a.lineageId != null ? gatherModel.resolveUnitKey(a.lineageId, a.y) : null));
        const allUnits = new Set([...dotUnits.filter(Boolean), ...arrowUnits.filter(Boolean)]);
        vbeSelf = {
          el: rawDomNode,
          vb,
          dotUnits,
          arrowUnits,
          allUnits,
          baseSelected: rawDomNode.classList.contains("is-vlink-strong"),
          hitRect: rawDomNode.querySelector("rect"),
          shaft: rawDomNode.querySelector(".tv-ov-vlink-shaft"),
          dots: [...rawDomNode.querySelectorAll(".tv-ov-vlink-dot")],
          arrows: [...rawDomNode.querySelectorAll(".tv-ov-vlink-arrow")],
          tag: rawDomNode.querySelector(".tv-ov-vlink-tag"),
        };
        vbundleEntries.push(vbeSelf);
      }
      const tip = `<h3>${escapeHtml(meta.title || "")}</h3>${meta.tip ? `<div class="muted">${escapeHtml(meta.tip)}</div>` : ""}`;
      const setCtxHover = (on) => {
        if (meta.linkedTrackKeys?.length) {
          const linked = new Set(meta.linkedTrackKeys);
          svg.classed("has-dest-hover", on);
          for (const elNode of root.node().querySelectorAll(".tv-ov-cluster-card[data-cluster-key], .tv-ov-cluster-tray[data-cluster-key]")) {
            elNode.classList.toggle("is-dest-linked", on && linked.has(elNode.getAttribute("data-cluster-key")));
          }
          for (const vbEl of root.node().querySelectorAll(".tv-ov-vlink-bundle[data-link-tracks]")) {
            const trks = (vbEl.getAttribute("data-link-tracks") || "").split(",");
            const hit = on && trks.some((k) => linked.has(k));
            vbEl.classList.toggle("is-vlink-strong", hit);
            vbEl.classList.toggle("is-vlink-dim", on && !hit);
          }
          return;
        }
        if (meta.toggleOverviewClusterKey) {
          const ck = meta.toggleOverviewClusterKey;
          for (const vbEl of root.node().querySelectorAll(".tv-ov-vlink-bundle[data-link-tracks]")) {
            const trks = (vbEl.getAttribute("data-link-tracks") || "").split(",");
            const hit = on && trks.includes(ck);
            vbEl.classList.toggle("is-vlink-strong", hit);
            vbEl.classList.toggle("is-vlink-dim", on && !hit);
          }
          return;
        }
        if (!meta.isContext || meta.lineageId == null) return;
        const linKey = String(meta.lineageId);
        sel.classed("is-ctx-hover", on);
        if (meta.clusterId) {
          svg.classed("has-cluster-hover", on);
          for (const peerEl of root.node().querySelectorAll(`.tv-ctx-item[data-cluster-id="${meta.clusterId}"]`)) {
            peerEl.classList.toggle("is-cluster-peer-hover", on);
          }
        }
        if (!activeGatherPlan) {
          for (const vbe of vbundleEntries) {
            const hit = on && (meta.gatherUnitKey ? vbe.allUnits.has(meta.gatherUnitKey) : vbe.vb.lineages.includes(meta.lineageId));
            vbe.el.classList.toggle("is-vlink-strong", on ? hit : vbe.baseSelected);
            vbe.el.classList.toggle("is-vlink-dim", on && !hit);
          }
        }
        const lbl = hoverLabelByLin.get(linKey);
        if (lbl) {
          lbl.classList.toggle("is-visible", on);
          lbl.style.display = on ? "block" : "none";
        }
      };
      const suppressBandTip = Boolean(meta.pieces);
      sel.on("mouseenter", (event) => {
        setCtxHover(true);
        if (meta.gatherUnitKey) {
          scheduleHoverGather(meta.gatherUnitKey);
        } else if (vbeSelf && activeGatherPlan && vbeSelf.allUnits.has(activeGatherPlan.hoveredUnitKey)) {
          if (gatherLeaveTimer) { clearTimeout(gatherLeaveTimer); gatherLeaveTimer = null; }
        }
        if (suppressBandTip) hideTooltip();
        else showTooltip(event, tip);
      })
        .on("mousemove", (event) => {
          if (!suppressBandTip) showTooltip(event, tip);
        })
        .on("mouseleave", () => {
          setCtxHover(false);
          if (meta.gatherUnitKey || vbeSelf) scheduleHoverClear();
          hideTooltip();
        });
      const entityAt = (event) => {
        if (!meta.pieces) return meta.entityId;
        const [px] = d3.pointer(event, root.node());
        return (meta.pieces.find((p) => px >= p.x0 - 1 && px <= p.x1 + 1) || meta.pieces[0]).entityId;
      };
      if (meta.toggleRootSubordinates) {
        sel.style("cursor", "pointer")
          .on("click", (event) => {
            event.stopPropagation();
            resetHoverGather(true);
            hideTooltip();
            actions.toggleSubordinates?.();
          });
        continue;
      }
      if (meta.clearDrawerSubSeed) {
        sel.style("cursor", "pointer")
          .on("click", (event) => {
            event.stopPropagation();
            resetHoverGather(true);
            hideTooltip();
            actions.clearDrawerSubSeed?.();
          });
        continue;
      }
      if (meta.toggleOverviewClusterKey != null) {
        sel.style("cursor", "pointer")
          .on("click", (event) => {
            event.stopPropagation();
            resetHoverGather(true);
            hideTooltip();
            actions.toggleOverviewCluster?.(meta.toggleOverviewClusterKey);
          });
        continue;
      }
      if (meta.focusDrawerSubEntityId != null) {
        sel.style("cursor", "pointer")
          .on("click", (event) => {
            event.stopPropagation();
            resetHoverGather(true);
            hideTooltip();
            actions.focusDrawerSubItem?.(meta.focusDrawerSubEntityId);
          });
        continue;
      }
      if (meta.focusSubEntityId != null) {
        sel.style("cursor", "pointer")
          .on("click", (event) => {
            event.stopPropagation();
            resetHoverGather(true);
            hideTooltip();
            actions.focusSubCluster?.(meta.focusSubEntityId);
          });
        continue;
      }
      if (meta.toggleDrawerEntityId != null) {
        sel.style("cursor", "pointer")
          .on("click", (event) => {
            event.stopPropagation();
            resetHoverGather(true);
            hideTooltip();
            actions.toggleDrawer?.(meta.toggleDrawerEntityId);
          });
        continue;
      }
      if (meta.entityId != null && !meta.staff) {
        sel.style("cursor", "pointer")
          .on("click", (event) => {
            event.stopPropagation();
            if (event.detail >= 2) return;
            resetHoverGather(true);
            const id = entityAt(event);
            if (meta.external && typeof actions.selectExternalEntity === "function") {
              actions.selectExternalEntity(id);
              return;
            }
            const fc = view.tm.focusContext;
            if (fc?.active) {
              const isSelfTrunkClick = meta.lineageId != null && view.tm.selfTrunkIds?.has(meta.lineageId);
              if (isSelfTrunkClick) {
                actions.selectRootForDetail?.(id);
                return;
              }
              if (fc.subordinatesHidden) {
                actions.selectRootForDetail?.(id);
                return;
              }
              if (meta.isContext) {
                const isInsideSubDrawer = meta.contextHostLinId != null && meta.contextHostLinId !== view.tm.rootLineageId;
                if (isInsideSubDrawer) {
                  if (typeof actions.inspectDrawerSubItem === "function") actions.inspectDrawerSubItem(id);
                  else actions.focusDrawerSubItem?.(id);
                } else if (typeof actions.selectOverviewMember === "function") {
                  actions.selectOverviewMember(id);
                } else {
                  actions.focusSubCluster?.(id);
                }
                return;
              }
              actions.clickInFocusCluster?.(id, meta.lineageId);
              return;
            }
            actions.selectOrg?.(id, { toggle: Boolean(event.shiftKey) });
          })
          .on("dblclick", (event) => {
            event.stopPropagation();
            resetHoverGather(true);
            setCtxHover(false);
            hideTooltip();
            const isSelfTrunkDbl = meta.lineageId != null && view.tm.selfTrunkIds?.has(meta.lineageId);
            if (isSelfTrunkDbl) return;
            const id = entityAt(event);
            if (meta.external) {
              actions.drillToDetail?.(id, null, null);
              return;
            }
            // 画布内部任意下属机构双击一律平滑进入该机构的蓝色外框独立聚焦视图（抽屉展开/合拢由「展开 N 司 ▾」胶囊单击触发）
            const fc = view.tm.focusContext;
            if (fc?.subordinatesHidden) {
              actions.drillToDetail?.(id, null, null);
              return;
            }
            if (fc?.active) {
              const isInsideSubDrawer = meta.contextHostLinId != null && meta.contextHostLinId !== view.tm.rootLineageId;
              if (isInsideSubDrawer) {
                actions.focusDrawerSubItem?.(id);
                return;
              }
              if (meta.isOverviewCardMember) {
                actions.focusSubCluster?.(id);
                return;
              }
              if (fc.overviewTopologyExpansion?.isDrawerSubFocus) {
                actions.focusDrawerSubItem?.(id);
                return;
              }
              actions.focusSubCluster?.(id);
              return;
            }
            actions.drillToDetail?.(id, null, null);
          });
      }
    }
  }

  // ── 底部历史时间轴（独立页）+ 游标
  const historyHost = svg.append("g").attr("class", "history-host");
  const paintHistory = (yearScale, h0, h1) => {
    if (!runtime.HISTORY.svg || EMBED_AXIS) return;
    historyHost.selectAll("*").remove();
    const H = HISTORY_GEOMETRY;
    const hist = document.importNode(new DOMParser().parseFromString(runtime.HISTORY.svg, "image/svg+xml").documentElement, true);
    const x0 = yearScale(h0), x1 = yearScale(h1);
    const sx = (xo) => {
      if (xo <= H.startX) return x0 - (H.startX - xo);
      if (xo >= H.endX) return x1 + Math.min(8.45, xo - H.endX);
      const yr = 960 + ((xo - H.startX) / (H.endX - H.startX)) * 320;
      return yearScale(Math.max(h0, Math.min(h1, yr)));
    };
    for (const e of hist.querySelectorAll("line,rect,text")) {
      const tr = e.getAttribute("transform")?.match(/translate\(([-.\d]+)/);
      const ox = e.tagName === "line" ? Math.max(+e.getAttribute("x1"), +e.getAttribute("x2")) : tr ? +tr[1] : +(e.getAttribute("x") ?? 999);
      if (ox < 190) { e.style.display = "none"; continue; }
      for (const attr of ["x1", "x2"]) if (e.hasAttribute(attr)) e.setAttribute(attr, sx(+e.getAttribute(attr)));
      if (e.tagName === "rect" && e.hasAttribute("x")) {
        const rx = +e.getAttribute("x"), rw = +e.getAttribute("width");
        e.setAttribute("x", sx(rx));
        e.setAttribute("width", Math.max(0, sx(rx + rw) - sx(rx)));
      }
      if (e.tagName === "text") {
        const transform = e.getAttribute("transform");
        if (transform) e.setAttribute("transform", transform.replace(/translate\(([-.\d]+)[ ,]([-.\d]+)\)/, (_, tx, ty) => `translate(${sx(+tx)} ${ty})`));
      }
    }
    hist.setAttribute("x", 0);
    hist.setAttribute("y", axisY);
    hist.setAttribute("width", width);
    hist.setAttribute("height", HISTORY_H);
    hist.setAttribute("viewBox", `0 ${H.top} ${width} ${HISTORY_H}`);
    hist.style.overflow = "visible";
    bindHierarchyHistory(hist, {
      meta: runtime.HISTORY.meta, yearScale,
      YEAR_MIN: Math.ceil(h0), YEAR_MAX: Math.max(Math.ceil(h0), Math.ceil(h1) - 1), TIMELINE_SCALE_END: h1,
    });
    historyHost.node().appendChild(hist);
  };
  if (!EMBED_AXIS) paintHistory(x, range[0], range[1]);

  const overlay = root.append("g").attr("class", "overlay-layer").style("pointer-events", "none");
  const cursor = overlay.append("g").style("display", "none");
  cursor.append("line").attr("class", "cursor-line").attr("y1", GEO.RULER_TOP + 10).attr("y2", axisY);
  const cursorLabel = cursor.append("text").attr("class", "cursor-label").attr("font-size", 11).attr("y", GEO.RULER_TOP + 24);
  const tickLabels = scene.layers.ruler.filter(node => node.tag === "text");
  svg.on("mousemove.cursor", (event) => {
    const [px, py] = d3.pointer(event, root.node());
    if (px < plotLeft || px > plotRight || py < GEO.RULER_TOP || py > axisY) { cursor.style("display", "none"); return; }
    cursor.style("display", null).attr("transform", `translate(${px},0)`);
    const tick = tickLabels.find(node => Math.abs(node.attrs.x - px) <= 4);
    cursorLabel.attr("x", px > plotRight - 64 ? -6 : 6).attr("text-anchor", px > plotRight - 64 ? "end" : "start")
      .text(tick?.text || t("evolution.chart.year", { year: Math.floor(invert(px)) }));
  }).on("mouseleave.cursor", () => {
    cursor.style("display", "none");
    scheduleHoverClear();
  });

  const startFlip = () => runTrackFlipTransition({
    rootNode: root.node(),
    prevSnap,
    view,
    paintHistory,
    EMBED_AXIS,
  });
  if (deferFlip) {
    runtime.pendingTrackFlipRunner = startFlip;
  } else {
    runtime.pendingTrackFlipRunner = null;
    startFlip();
  }

  runtime.lastTrackPrimaryRootId = effectiveScopeKey;
  runtime.lastTrackRenderedRootLinId = view.tm.rootLineageId ?? null;
  runtime.prevTrackWarp = view.warp || null;
  runtime.prevTrackRange = range;
  runtime.prevTrackIsCompressed = Boolean(view.tm.focusContext?.isCompressed);
  runtime.prevTrackHasSubFocus = Boolean(view.tm.focusContext?.hasSubFocus);
  runtime.zoomCtx = { width, axisY, plotLeft, plotRight, x, invert, root, paintHistory, hint: svg.append("text").style("display", "none") };
  runtime.renderInfo = {
    isTrackView: true,
    root: root.node(), width, plotLeft, available: plotRight - plotLeft, axisY,
    rows: new Map(), rowOf: () => null, fans: new Map(), rootBody: null,
  };
  return { height, axisY };
}

function pieceTip(meta, event, root, fallback, fmt) {
  if (!meta.pieces) return fallback;
  const [px] = d3.pointer(event, root.node());
  const piece = meta.pieces.find((p) => px >= p.x0 - 1 && px <= p.x1 + 1) || meta.pieces[0];
  const hint = meta.isContext
    ? "单击原位展开同层分合链 · 点 [展开N司 ▾] 或双击原位撑开内部下辖抽屉"
    : `${meta.external ? "外部上级（双击切入其沿革图） · " : ""}单击查看详情 · 点右上 [展开/收起] 抽屉原位开合`;
  const peerNote = piece.focusBayPeer ? `<div class="muted">史料未单列直属上级 · 随关联焦点原位并置</div>` : "";
  return `<h3>${escapeHtml(meta.title || piece.label)}</h3><div class="muted">${fmt(piece.t0)}—${fmt(piece.t1)}</div>`
    + peerNote
    + `<div class="hint">${hint}</div>`;
}
