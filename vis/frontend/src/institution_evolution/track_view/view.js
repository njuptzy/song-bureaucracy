/**
 * 机构沿革单体详图 · 页面渲染：把管线生成的场景写入页面 SVG，并绑定悬停、点击、双击下钻、
 * 原位 Focus ⇄ Context 二维 FLIP 几何过渡与时间轴连续插值动画、底部历史时间轴与游标。
 */
import { t } from "../../text/dict.js";
import { bindHierarchyHistory } from "../../utils/hierarchy_history.js";
import { HISTORY_GEOMETRY } from "../../layout/timeline_layout.js";
import { d3, escapeHtml, hideTooltip, runtime, showTooltip, textWidth } from "../model.js";
import { GEO } from "./layout.js";
import { defsMarkup } from "./scene.js";
import { PAL, applyPaletteCssVars } from "./palette.js";
import { warpAt } from "./time_axis.js";
import { verticalGeometry } from "./flow_geometry.js";
import { buildHoverGatherModel, computeHoverGather } from "./hover_gather.js";

const LAYER_ORDER = ["grid", "bands", "ribbons", "labels", "callouts", "cards", "ruler", "legend"];
const FLIP_DURATION = 620;
const EXIT_GHOST_DURATION = 260;
const RIBBON_DELAY = 260;
const HERO_PULSE_DURATION = 980;
const GATHER_ENTER_MS = 140;
const GATHER_LEAVE_MS = 150;
const GATHER_DURATION = 360;

function toEntityId(raw) {
  if (raw == null || raw === "" || typeof raw === "boolean") return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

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

  // 先写入旧帧位置，等浏览器能画出首帧再计时。所有图层共用同一帧进度，
  // 避免首次展开或切换聚焦时一次长任务耗尽整个过渡。
  const hostSvg = rootNode.ownerSVGElement;
  if (hostSvg) hostSvg.style.overflow = "visible";
  const tracks = [];
  const animate = (draw, duration = FLIP_DURATION, delay = 0, ease = d3.easeCubicInOut) => {
    draw(0);
    tracks.push({ draw, duration, delay, ease });
  };
  const fadeIn = (node, delay, start = 0, end = FLIP_DURATION) => {
    const opacity = node.style.opacity;
    animate(t => {
      node.style.opacity = t === 1 ? opacity : String(start + (1 - start) * t);
    }, end - delay, delay, d3.easeCubicOut);
  };
  const translate = (node, dx, dy, delay = 0) => {
    animate(t => {
      if (t === 1) node.removeAttribute("transform");
      else node.setAttribute("transform", `translate(${dx * (1 - t)},${dy * (1 - t)})`);
    }, FLIP_DURATION - delay, delay, delay ? d3.easeCubicOut : d3.easeCubicInOut);
  };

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
        .attr("fill", isSolidColor(gRec.fill) ? gRec.fill : PAL.bandCompact)
        .attr("fill-opacity", gRec.fillOpacity ?? (gRec.isCtx ? 0.8 : 0.72))
        .attr("stroke", isSolidColor(gRec.stroke) ? gRec.stroke : "none")
        .attr("stroke-width", isSolidColor(gRec.stroke) ? 0.8 : null)
        .attr("stroke-dasharray", gRec.strokeDash || null);
    }
    animate(t => {
      if (t === 1) ghostLayer.remove();
      else ghostLayer.style("opacity", 0.9 * (1 - t));
    }, EXIT_GHOST_DURATION, 0, d3.easeCubicOut);
  }

  // ── 阶段 1：逐段形变与颜色过渡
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
        animate(t => {
          if (t === 1) {
            node.removeAttribute("transform");
            node.classList.remove("is-flip-morphing");
          } else {
            const u = 1 - t;
            node.setAttribute("transform", `matrix(${t + sx*u},0,0,${t + sy*u},${tx*u},${ty*u})`);
          }
        });
      }
      if (box.fillEl && isSolidColor(old.fill) && isSolidColor(box.fill) && old.fill !== box.fill) {
        const interp = d3.interpolateRgb(old.fill, box.fill);
        animate(t => box.fillEl.setAttribute("fill", t === 1 ? box.fill : interp(t)));
      }
      if (old.isCtx !== box.isCtx) fadeIn(node, 0, 0.68, FLIP_DURATION * 0.75);
    } else {
      translate(node, 0, fallbackDy * 0.45, 150);
      fadeIn(node, 150);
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
          .attr("stroke", PAL.stop)
          .attr("stroke-width", 2.4)
          .attr("stroke-opacity", 0)
          .style("pointer-events", "none");
        animate(t => halo.attr("stroke-opacity", 0.65 * t), 240, 200, d3.easeCubicOut);
        animate(t => {
          if (t === 1) halo.remove();
          else if (t > 0) halo.attr("stroke-opacity", 0.65 * (1 - t));
        }, HERO_PULSE_DURATION - 440, 440, d3.easeCubicIn);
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
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) translate(labelNode, dx, dy);
      if (old.isCtx) fadeIn(labelNode, 180);
    } else {
      fadeIn(labelNode, 200);
    }
  }

  // ── 阶段 2：条带接近就位时显现跨轨流带。
  for (const node of rootNode.querySelectorAll(".tv-layer-ribbons > *, .tv-layer-callouts > *:not(.tv-ctx-hover-label)")) {
    fadeIn(node, RIBBON_DELAY, 0, FLIP_DURATION + 40);
  }
  for (const { node, dx } of tickMoves) translate(node, dx, 0);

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
      runtime.trackWarpTweenActive = true;
      const avail = Math.max(1, view.plotRight - view.plotLeft);
      animate(e => {
        const blended = e === 1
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
        if (e === 1) {
          runtime.trackWarpTweenActive = false;
          runtime.liveInterpolatedWarp = undefined;
          runtime.lastWarpKey = JSON.stringify(nextWarp);
        }
      });
    }
  }

  let lastFrame, elapsed = 0;
  const step = now => {
    // 低于 20fps 时限制单帧进度，正常刷新率仍按原始时长播放。
    if (lastFrame != null) elapsed += Math.min(50, Math.max(0, now - lastFrame));
    lastFrame = now;
    for (let i = tracks.length - 1; i >= 0; i--) {
      const { draw, duration, delay, ease } = tracks[i];
      if (elapsed <= delay) continue;
      const t = Math.min(1, (elapsed - delay) / duration);
      draw(ease(t));
      if (t === 1) tracks.splice(i, 1);
    }
    if (elapsed < FLIP_DURATION + 60) runtime.flipUntil = performance.now() + FLIP_DURATION + 60 - elapsed;
    if (hostSvg && (!tracks.length || elapsed >= FLIP_DURATION)) hostSvg.style.overflow = "";
    runtime.trackFlipRaf = tracks.length ? requestAnimationFrame(step) : 0;
  };
  runtime.flipUntil = performance.now() + FLIP_DURATION + 60;
  runtime.trackFlipRaf = requestAnimationFrame(step);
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
  if (runtime.trackFlipRaf) {
    cancelAnimationFrame(runtime.trackFlipRaf);
    runtime.trackFlipRaf = 0;
    runtime.flipUntil = 0;
    if (runtime.trackWarpTweenActive) runtime.lastWarpKey = "";
    runtime.trackWarpTweenActive = false;
    runtime.liveInterpolatedWarp = undefined;
    if (svgNode) svgNode.style.overflow = "";
  }

  hideTooltip();
  clearTimeout(runtime.reorderTimer);
  runtime.disposeHoverIntent?.();
  svg.classed("is-reordered", false)
    .classed("has-vlink-gather", false)
    .classed("has-duty-hover", false)
    .classed("has-staff-hover", false)
    .classed("is-gather-transitioning", false)
    .classed("is-selected-view", false)
    .classed("is-subfocus-active", Boolean(view.tm.focusContext?.isCompressed))
    .classed("is-layered-view", true)
    .classed("is-single-entity-view", true)
    .attr("width", width)
    .attr("height", height - TOP_TRIM)
    .attr("viewBox", `0 ${TOP_TRIM} ${width} ${height - TOP_TRIM}`);
  svg.selectAll("*").remove();
  applyPaletteCssVars(svg.node());
  svg.append("defs").html(defsMarkup(plotRight, width, scene.extraDefs));

  const root = svg.append("g").attr("class", "chart-zoom single-entity-root track-view-root");
  const hoverLabelByUnit = new Map();
  const gatherModel = buildHoverGatherModel(view.tm, view.geo);
  const vbundleEntries = [];
  const unitNodesByKey = new Map();
  const ribbonEntries = [];
  const bandNodesByLineage = new Map();
  const dutyNodesByKey = new Map();
  const dutyHostLineagesByKey = new Map();
  const staffNodesByKey = new Map();
  const staffHostLineagesByKey = new Map();
  let activeDutyHover = null;
  let activeStaffHover = null;
  let pinnedFactNode = null;
  let pinnedFactMeta = null;
  const factEntries = [];
  let boundedSpotlightLayer = null;
  const tickLabels = scene.layers.ruler.filter(node => node.tag === "text");
  const applyExactMomentPin = (snap) => {
    if (!boundedSpotlightLayer) return;
    boundedSpotlightLayer.selectAll("*").remove();
    if (!snap || !Number.isFinite(snap.x)) return;
    const rulerY = GEO.RULER_TOP + 12;
    const bodyBottom = view.geo?.contentBottom ?? (axisY - 24);
    const cx = Math.max(plotLeft, Math.min(plotRight, snap.x));
    const col = PAL.staffStroke;
    boundedSpotlightLayer.append("line")
      .attr("x1", cx).attr("y1", rulerY + 3).attr("x2", cx).attr("y2", bodyBottom)
      .attr("stroke", col).attr("stroke-width", 0.9).attr("stroke-opacity", 0.42).attr("stroke-dasharray", "2 2.4");
    boundedSpotlightLayer.append("circle")
      .attr("cx", cx).attr("cy", rulerY).attr("r", 3.2)
      .attr("fill", PAL.paperCream).attr("stroke", col).attr("stroke-width", 1.35);
    const pillTxt = String(snap.label || "").trim();
    if (pillTxt) {
      const pillW = Math.max(44, textWidth(pillTxt, 8.8) + 14);
      const px = Math.max(plotLeft + pillW / 2, Math.min(plotRight - pillW / 2, cx));
      boundedSpotlightLayer.append("rect")
        .attr("x", px - pillW / 2).attr("y", rulerY - 17)
        .attr("width", pillW).attr("height", 13).attr("rx", 6.5)
        .attr("fill", PAL.paperCream).attr("stroke", col).attr("stroke-width", 0.95);
      boundedSpotlightLayer.append("text")
        .attr("x", px).attr("y", rulerY - 7.8)
        .attr("text-anchor", "middle").attr("font-size", 8.8).attr("font-weight", 600)
        .attr("fill", col).text(pillTxt);
    }
  };
  const closeUndatedStaffPopover = () => {
    if (typeof document === "undefined") return;
    for (const elNode of document.querySelectorAll(".tv-undated-popover")) elNode.remove();
  };
  closeUndatedStaffPopover();
  const applyBoundedRulerSpotlight = (ranges) => {
    if (!boundedSpotlightLayer) return;
    boundedSpotlightLayer.selectAll("*").remove();
    const list = Array.isArray(ranges) ? ranges : (ranges ? [ranges] : []);
    if (!list.length) return;
    const rulerY = GEO.RULER_TOP + 12;
    const bodyBottom = view.geo?.contentBottom ?? (axisY - 24);
    for (const r of list) {
      if (!Number.isFinite(r?.t0)) continue;
      const t0 = r.t0;
      const t1 = Number.isFinite(r.t1) ? r.t1 : t0;
    const col = r.kind === "stop" ? PAL.stop : r.kind === "start" ? PAL.startOuter : r.kind === "attest" ? PAL.duty : PAL.staffStroke;
      const x0 = Math.max(plotLeft, Math.min(plotRight, x(t0)));
      const x1 = Math.max(plotLeft, Math.min(plotRight, x(t1)));
      const left = Math.min(x0, x1);
      const right = Math.max(x0, x1);
      const spanW = Math.max(6, right - left);
      const cx = (left + right) / 2;
      if (!r.oneSided && right - left >= 3) {
        boundedSpotlightLayer.append("rect")
          .attr("x", left).attr("y", rulerY + 3)
          .attr("width", right - left).attr("height", Math.max(20, bodyBottom - rulerY))
          .attr("fill", col).attr("fill-opacity", 0.055);
        boundedSpotlightLayer.append("line")
          .attr("x1", left).attr("y1", rulerY + 3).attr("x2", left).attr("y2", bodyBottom)
          .attr("stroke", col).attr("stroke-width", 0.8).attr("stroke-opacity", 0.45).attr("stroke-dasharray", "2.4 2.2");
        boundedSpotlightLayer.append("line")
          .attr("x1", right).attr("y1", rulerY + 3).attr("x2", right).attr("y2", bodyBottom)
          .attr("stroke", col).attr("stroke-width", 0.8).attr("stroke-opacity", 0.45).attr("stroke-dasharray", "2.4 2.2");
      } else {
        boundedSpotlightLayer.append("line")
          .attr("x1", cx).attr("y1", rulerY + 3).attr("x2", cx).attr("y2", bodyBottom)
          .attr("stroke", col).attr("stroke-width", 0.9).attr("stroke-opacity", 0.5).attr("stroke-dasharray", "2.4 2.2");
      }
      boundedSpotlightLayer.append("rect")
        .attr("x", r.oneSided ? cx - 3 : left).attr("y", rulerY - 3)
        .attr("width", r.oneSided ? 6 : spanW).attr("height", 6).attr("rx", 2.5)
        .attr("fill", col).attr("fill-opacity", 0.28).attr("stroke", col).attr("stroke-width", 1.0);
      const rangeStr = r.oneSided ? `约 ${t0}` : `${t0}–${t1}`;
      const pillTxt = r.label && r.label !== rangeStr ? `${r.label} (${rangeStr})` : rangeStr;
      const pillW = Math.max(48, textWidth(pillTxt, 8.8) + 14);
      const px = Math.max(plotLeft + pillW / 2, Math.min(plotRight - pillW / 2, cx));
      boundedSpotlightLayer.append("rect")
        .attr("x", px - pillW / 2).attr("y", rulerY - 17)
        .attr("width", pillW).attr("height", 13).attr("rx", 6.5)
        .attr("fill", PAL.paperCream).attr("stroke", col).attr("stroke-width", 0.95);
      boundedSpotlightLayer.append("text")
        .attr("x", px).attr("y", rulerY - 7.8)
        .attr("text-anchor", "middle").attr("font-size", 8.8).attr("font-weight", 600)
        .attr("fill", col).text(pillTxt);
    }
  };
  const addIndexedNode = (map, key, elNode) => {
    if (!key || !elNode) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(elNode);
  };
  const addIndexedSet = (map, key, val) => {
    if (!key || val == null || val === "") return;
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(String(val));
  };
  const applyDutyHover = (keys, anchorEl = null) => {
    const prev = activeDutyHover;
    if (prev) {
      for (const elNode of prev.nodes) elNode.classList.remove("is-duty-match", "is-duty-anchor");
      for (const bNode of prev.hosts) bNode.classList.remove("is-duty-host");
      activeDutyHover = null;
    }
    const cleanKeys = (keys || []).map((k) => String(k || "").trim()).filter(Boolean);
    if (!cleanKeys.length) {
      svg.classed("has-duty-hover", false);
      return;
    }
    if (activeStaffHover) applyStaffHover(null);
    const matchedNodes = new Set();
    const matchedHosts = new Set();
    for (const k of cleanKeys) {
      for (const n of dutyNodesByKey.get(k) || []) matchedNodes.add(n);
      for (const lid of dutyHostLineagesByKey.get(k) || []) {
        for (const b of bandNodesByLineage.get(lid) || []) matchedHosts.add(b);
      }
    }
    if (anchorEl) matchedNodes.add(anchorEl);
    for (const elNode of matchedNodes) {
      elNode.classList.add("is-duty-match");
      if (elNode === anchorEl) elNode.classList.add("is-duty-anchor");
    }
    for (const bNode of matchedHosts) bNode.classList.add("is-duty-host");
    activeDutyHover = { keys: cleanKeys, nodes: matchedNodes, hosts: matchedHosts };
    svg.classed("has-duty-hover", true);
  };
  const applyStaffHover = (keys, anchorEl = null) => {
    const prev = activeStaffHover;
    if (prev) {
      for (const elNode of prev.nodes) elNode.classList.remove("is-staff-match", "is-staff-anchor");
      for (const bNode of prev.hosts) bNode.classList.remove("is-staff-host");
      activeStaffHover = null;
    }
    const cleanKeys = (keys || []).map((k) => String(k || "").trim()).filter(Boolean);
    if (!cleanKeys.length) {
      svg.classed("has-staff-hover", false);
      return;
    }
    if (activeDutyHover) applyDutyHover(null);
    const matchedNodes = new Set();
    const matchedHosts = new Set();
    for (const k of cleanKeys) {
      for (const n of staffNodesByKey.get(k) || []) matchedNodes.add(n);
      for (const lid of staffHostLineagesByKey.get(k) || []) {
        for (const b of bandNodesByLineage.get(lid) || []) matchedHosts.add(b);
      }
    }
    if (anchorEl) matchedNodes.add(anchorEl);
    for (const elNode of matchedNodes) {
      elNode.classList.add("is-staff-match");
      if (elNode === anchorEl) elNode.classList.add("is-staff-anchor");
    }
    for (const bNode of matchedHosts) bNode.classList.add("is-staff-host");
    activeStaffHover = { keys: cleanKeys, nodes: matchedNodes, hosts: matchedHosts };
    svg.classed("has-staff-hover", true);
  };
  const restorePinnedSpotlight = () => {
    if (pinnedFactMeta?.boundedHover) applyBoundedRulerSpotlight(pinnedFactMeta.boundedHover);
    else if (pinnedFactMeta?.snapMoment && Number.isFinite(pinnedFactMeta.snapMoment.x)) applyExactMomentPin(pinnedFactMeta.snapMoment);
    else applyBoundedRulerSpotlight(null);
  };
  const clearPinnedFact = () => {
    if (pinnedFactNode) pinnedFactNode.classList.remove("is-fact-pinned");
    pinnedFactNode = null;
    pinnedFactMeta = null;
    applyBoundedRulerSpotlight(null);
  };
  const pinFactNode = (domNode, meta) => {
    if (pinnedFactNode && pinnedFactNode !== domNode) pinnedFactNode.classList.remove("is-fact-pinned");
    pinnedFactNode = domNode || null;
    pinnedFactMeta = meta || null;
    if (pinnedFactNode) pinnedFactNode.classList.add("is-fact-pinned");
    restorePinnedSpotlight();
  };
  const clearChannelHover = () => {
    if (activeDutyHover) applyDutyHover(null);
    if (activeStaffHover) applyStaffHover(null);
    restorePinnedSpotlight();
  };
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
      const isBundle = re.units.length > 2;
      const isPeer = hasPlan && sameShift && (
        isBundle
          ? re.units.includes(activeGatherPlan.hoveredUnitKey)
          : re.units.every((uk) => activeGatherPlan.relatedUnits.has(uk))
      );
      const isSplit = hasMotion && !sameShift;
      const tr = sameShift && Math.abs(dys[0]) > 0.5 ? `translate(0px, ${dys[0].toFixed(2)}px)` : "";
      re.el.classList.toggle("is-gather-peer", isPeer);
      re.el.classList.toggle("is-gather-split-ribbon", isSplit);
      re.el.style.transform = tr;
    }
    if (immediate && hadMotion) {
      svgNode?.getBoundingClientRect?.();
    }
    const reducedMotion = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    const dur = immediate || reducedMotion ? 0 : GATHER_DURATION;
    for (const vbe of vbundleEntries) {
      const { vb, dotUnits, arrowUnits, allUnits } = vbe;
      const hit = hasPlan && allUnits.has(activeGatherPlan.hoveredUnitKey);
      vbe.el.classList.toggle("is-vlink-strong", hasPlan ? hit : vbe.baseSelected);
      vbe.el.classList.toggle("is-vlink-dim", hasPlan && !hit);
      const dyOf = (uk) => (hasMotion && uk ? (activeGatherPlan.shiftByUnit.get(uk) || 0) : 0);
      const layout = verticalGeometry(vb, dotUnits.map(dyOf), arrowUnits.map(dyOf));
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
      applyAttr(vbe.hitRect, layout.hit);
      applyAttr(vbe.shaft, { d: layout.shaftPath });
      vbe.dots.forEach((node, i) => applyAttr(node, { cx: layout.dotXs[i], cy: layout.dots[i] }));
      vbe.arrows.forEach((node, i) => applyAttr(node, { d: layout.paths[i] }));
      applyAttr(vbe.tag, { y: layout.tagY });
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
    const enterAfterFlip = () => {
      if (runtime.trackFlipRaf) {
        gatherEnterTimer = setTimeout(enterAfterFlip, 50);
        return;
      }
      gatherEnterTimer = null;
      pendingGatherUnit = null;
      const plan = computeHoverGather(gatherModel, unitKey);
      if (plan) applyHoverGather(plan, false);
      else if (activeGatherPlan) applyHoverGather(null, false);
    };
    gatherEnterTimer = setTimeout(enterAfterFlip, delay);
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
        hoverLabelByUnit.set(String(node.attrs["data-gather-unit"] ?? node.attrs["data-ctx-lineage"]), rawDomNode);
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
      if (rawDomNode) {
        if (rawDomNode.classList.contains("tv-band") && node.attrs?.["data-lineage"] != null) {
          addIndexedNode(bandNodesByLineage, String(node.attrs["data-lineage"]), rawDomNode);
        }
        const dutyKeyAttr = node.attrs?.["data-duty-key"];
        const dutyKeysAttr = node.attrs?.["data-duty-keys"];
        const hostLinAttr = node.attrs?.["data-host-lineage"] ?? node.attrs?.["data-lineage"];
        const allDutyKeys = [
          ...(dutyKeyAttr ? [String(dutyKeyAttr).trim()] : []),
          ...(dutyKeysAttr ? String(dutyKeysAttr).split("|").map((s) => s.trim()) : []),
        ].filter(Boolean);
        for (const dk of allDutyKeys) {
          addIndexedNode(dutyNodesByKey, dk, rawDomNode);
          if (hostLinAttr != null) addIndexedSet(dutyHostLineagesByKey, dk, hostLinAttr);
          if (node.attrs?.["data-ribbon-units"]) {
            for (const u of String(node.attrs["data-ribbon-units"]).split(",").filter(Boolean)) {
              addIndexedSet(dutyHostLineagesByKey, dk, u);
            }
          }
        }
        const staffKeyAttr = node.attrs?.["data-staff-key"];
        const staffKeysAttr = node.attrs?.["data-staff-keys"];
        const allStaffKeys = [
          ...(staffKeyAttr ? [String(staffKeyAttr).trim()] : []),
          ...(staffKeysAttr ? String(staffKeysAttr).split(",").map((s) => s.trim()) : []),
        ].filter(Boolean);
        for (const sk of allStaffKeys) {
          addIndexedNode(staffNodesByKey, sk, rawDomNode);
          if (hostLinAttr != null) addIndexedSet(staffHostLineagesByKey, sk, hostLinAttr);
        }
      }
      const meta = node.meta;
      if (!meta) continue;
      let vbeSelf = null;
      if (meta.vbundle && rawDomNode) {
        const vb = meta.vbundle;
        vbeSelf = {
          el: rawDomNode,
          vb,
          ...gatherModel.bundleUnits.get(vb),
          baseSelected: rawDomNode.classList.contains("is-vlink-strong"),
          hitRect: rawDomNode.querySelector("rect"),
          shaft: rawDomNode.querySelector(".tv-ov-vlink-shaft"),
          dots: [...rawDomNode.querySelectorAll(".tv-ov-vlink-dot")],
          arrows: [...rawDomNode.querySelectorAll(".tv-ov-vlink-arrow")],
          tag: rawDomNode.querySelector(".tv-ov-vlink-tag"),
        };
        vbundleEntries.push(vbeSelf);
      }
      const tipLinesHtml = (meta.tipLines || [])
        .filter(Boolean)
        .map((line) => `<div class="tip-note">${escapeHtml(line)}</div>`)
        .join("");
      const tip = `${meta.title ? `<h3>${escapeHtml(meta.title)}</h3>` : ""}${meta.tip ? `<div class="muted">${escapeHtml(meta.tip)}</div>` : ""}${tipLinesHtml}`;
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
        if (!activeGatherPlan) {
          for (const vbe of vbundleEntries) {
            const hit = on && (meta.gatherUnitKey ? vbe.allUnits.has(meta.gatherUnitKey) : vbe.vb.lineages.includes(meta.lineageId));
            vbe.el.classList.toggle("is-vlink-strong", on ? hit : vbe.baseSelected);
            vbe.el.classList.toggle("is-vlink-dim", on && !hit);
          }
        }
        const lbl = hoverLabelByUnit.get(meta.gatherUnitKey ?? linKey);
        if (lbl) {
          lbl.classList.toggle("is-visible", on);
          lbl.style.display = on ? "block" : "none";
        }
      };
      // 机构条带一律不弹遮挡浮窗（悬停靠高亮/虚化/拉近呈现，点击看左栏详情）；职事、编制、微标、连线与按钮保留结构化轻提示
      const suppressBandTip = Boolean(meta.pieces);
      if (meta.factInspect && rawDomNode) {
        factEntries.push({ node: rawDomNode, meta });
        if (runtime.pinnedFact?.factKey && meta.factInspect.factKey === runtime.pinnedFact.factKey) {
          pinFactNode(rawDomNode, meta);
        }
      }
      if (meta.dutyHover?.keys?.length || meta.staffHover?.keys?.length || meta.factInspect) {
        sel.style("cursor", "pointer");
      }
      sel.on("mouseenter", (event) => {
        if (meta.dutyHover?.keys?.length) {
          resetHoverGather(false);
          applyDutyHover(meta.dutyHover.keys, rawDomNode);
        } else if (meta.staffHover?.keys?.length) {
          resetHoverGather(false);
          applyStaffHover(meta.staffHover.keys, rawDomNode);
        } else {
          clearChannelHover();
        }
        if (meta.boundedHover) {
          applyBoundedRulerSpotlight(meta.boundedHover);
        } else if (meta.snapMoment && Number.isFinite(meta.snapMoment.x)) {
          applyExactMomentPin(meta.snapMoment);
        } else {
          applyBoundedRulerSpotlight(null);
        }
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
          if (meta.dutyHover?.keys?.length && activeDutyHover) applyDutyHover(null);
          if (meta.staffHover?.keys?.length && activeStaffHover) applyStaffHover(null);
          if (meta.boundedHover || meta.snapMoment) restorePinnedSpotlight();
          setCtxHover(false);
          if (meta.gatherUnitKey || vbeSelf) scheduleHoverClear();
          hideTooltip();
        });
      const entityAt = (event) => {
        if (!meta.pieces) return meta.entityId;
        const [px] = d3.pointer(event, root.node());
        return (meta.pieces.find((p) => px >= p.x0 - 1 && px <= p.x1 + 1) || meta.pieces[0]).entityId;
      };
      if (meta.undatedStaffTray) {
        sel.style("cursor", "pointer")
          .on("click", (event) => {
            event.stopPropagation();
            hideTooltip();
            if (typeof document === "undefined") return;
            const existing = document.querySelector(".tv-undated-popover");
            if (existing) { existing._dismissAbort?.abort?.(); existing.remove(); return; }
            const pop = document.createElement("div");
            pop.className = "tv-undated-popover";
            const dismissAbort = new AbortController();
            pop._dismissAbort = dismissAbort;
            const closePop = () => { dismissAbort.abort(); pop.remove(); };
            const items = meta.undatedStaffTray || [];
            const head = document.createElement("div");
            head.className = "tv-undated-pop-head";
            const headTitle = document.createElement("span");
            headTitle.textContent = `时间未载官职（共 ${items.length} 职）`;
            const closeBtn = document.createElement("button");
            closeBtn.type = "button";
            closeBtn.className = "tv-undated-pop-close";
            closeBtn.setAttribute("aria-label", "关闭");
            closeBtn.textContent = "×";
            closeBtn.addEventListener("click", closePop);
            head.append(headTitle, closeBtn);
            const list = document.createElement("div");
            list.className = "tv-undated-pop-list";
            items.forEach((it, idx) => {
              const lbl = `${it.title || ""}${it.quota ? ` ${it.quota}员` : ""}`;
              const btn = document.createElement("button");
              btn.type = "button";
              btn.className = "tv-undated-pop-chip";
              btn.setAttribute("data-item-idx", String(idx));
              const eid = toEntityId(it.id);
              if (eid != null) btn.setAttribute("data-entity-id", String(eid));
              btn.title = `${it.orgTitle || "本司"} · ${lbl}（起止年份未载，点击溯源）`;
              btn.textContent = lbl;
              list.appendChild(btn);
            });
            pop.append(head, list);
            document.body.appendChild(pop);
            const vw = window.innerWidth || 1280;
            const vh = window.innerHeight || 800;
            const popRect = pop.getBoundingClientRect();
            const left = Math.max(12, Math.min(vw - popRect.width - 12, event.clientX - popRect.width / 2));
            const top = Math.max(12, Math.min(vh - popRect.height - 12, event.clientY - popRect.height - 12));
            pop.style.left = `${left}px`;
            pop.style.top = `${top}px`;
            pop.addEventListener("click", (ev) => {
              const btn = ev.target?.closest?.(".tv-undated-pop-chip");
              if (!btn) return;
              const idx = Number(btn.getAttribute("data-item-idx"));
              const item = Number.isInteger(idx) ? items[idx] : null;
              if (item?.factInspect && typeof actions.inspectFact === "function") {
                actions.inspectFact(item.factInspect);
                closePop();
                return;
              }
              const eid = toEntityId(btn.getAttribute("data-entity-id"));
              if (eid != null) {
                if (typeof actions.selectExternalEntity === "function") actions.selectExternalEntity(eid);
                else actions.selectOrg?.(eid);
              }
            });
            const dismiss = (ev) => {
              if (!pop.contains(ev.target)) closePop();
            };
            setTimeout(() => document.addEventListener("mousedown", dismiss, { signal: dismissAbort.signal }), 0);
          });
        continue;
      }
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
      if (meta.factInspect && (meta.staff || meta.entityId == null)) {
        sel.style("cursor", "pointer")
          .on("click", (event) => {
            event.stopPropagation();
            resetHoverGather(true);
            hideTooltip();
            pinFactNode(rawDomNode, meta);
            actions.inspectFact?.(meta.factInspect);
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
  boundedSpotlightLayer = root.append("g").attr("class", "tv-bounded-ruler-spotlight").attr("pointer-events", "none");
  restorePinnedSpotlight();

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
  svg.on("mousemove.cursor", (event) => {
    const [px, py] = d3.pointer(event, root.node());
    if (px < plotLeft || px > plotRight || py < GEO.RULER_TOP || py > axisY) { cursor.style("display", "none"); return; }
    cursor.style("display", null).attr("transform", `translate(${px},0)`);
    const tick = tickLabels.find(node => Math.abs(node.attrs.x - px) <= 4);
    cursorLabel.attr("x", px > plotRight - 64 ? -6 : 6).attr("text-anchor", px > plotRight - 64 ? "end" : "start")
      .text(tick?.text || t("evolution.chart.year", { year: Math.floor(invert(px)) }));
  }).on("mouseleave.cursor", () => {
    cursor.style("display", "none");
    clearChannelHover();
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
  // 重绘后若原先锁定的 factKey 已不在新场景中，立即清除锁定并通知宿主收起卡片。
  if (runtime.pinnedFact?.factKey && !pinnedFactNode) {
    runtime.pinnedFact = null;
    clearPinnedFact();
    actions.inspectFact?.(null);
  }
  const highlightFact = (evidence = null, pin = false) => {
    for (const entry of factEntries) entry.node.classList.remove("is-fact-remote-hover");
    if (!evidence) {
      if (pin) {
        runtime.pinnedFact = null;
        clearPinnedFact();
      } else {
        restorePinnedSpotlight();
      }
      return;
    }
    const relSet = new Set((evidence.relationIds || []).filter((v) => v != null && v !== "").map(String));
    const daSet = new Set((evidence.dutyAssignmentIds || []).filter((v) => v != null && v !== "").map(String));
    const stSet = new Set((evidence.timepointIds || evidence.stateIds || []).filter((v) => v != null && v !== "").map(String));
    const targetFactKey = evidence.factKey || "";
    const matched = factEntries.filter(({ meta }) => {
      const f = meta.factInspect;
      if (!f) return false;
      if (targetFactKey && f.factKey === targetFactKey) return true;
      if (daSet.size && (f.dutyAssignmentIds || []).some((id) => daSet.has(String(id)))) return true;
      if (relSet.size && (f.relationIds || []).some((id) => relSet.has(String(id)))) return true;
      if (stSet.size && (f.stateIds || []).some((id) => stSet.has(String(id)))) return true;
      return false;
    });
    if (pin) {
      if (matched.length) {
        runtime.pinnedFact = matched[0].meta?.factInspect || null;
        pinFactNode(matched[0].node, matched[0].meta);
      } else {
        runtime.pinnedFact = null;
        clearPinnedFact();
      }
    } else {
      for (const m of matched) m.node.classList.add("is-fact-remote-hover");
      if (matched[0]?.meta?.boundedHover) applyBoundedRulerSpotlight(matched[0].meta.boundedHover);
      else if (matched[0]?.meta?.snapMoment) applyExactMomentPin(matched[0].meta.snapMoment);
    }
  };
  runtime.renderInfo = {
    isTrackView: true,
    root: root.node(), width, plotLeft, available: plotRight - plotLeft, axisY,
    rows: new Map(), rowOf: () => null, fans: new Map(), rootBody: null,
    clearPinnedFact,
    highlightFact,
  };
  return { height, axisY };
}

function pieceTip(meta, event, root, fallback, fmt) {
  if (!meta.pieces?.length) return fallback;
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
