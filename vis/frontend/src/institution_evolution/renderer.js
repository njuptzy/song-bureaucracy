/**
 * 机构沿革 SVG 视觉绘制总模块（renderer.js）
 * 合并原 visual_primitives.js（顶部阶段与存疑虚线框）、ribbon_renderer.js（底带与套框）与 ribbon_overlays.js（S 形分合丝带、榫卯接头与注记浮层）
 */
import { t, label as localizeLabel } from "../text/dict.js";
import { bindHierarchyHistory } from "../utils/hierarchy_history.js";
import { HISTORY_GEOMETRY } from "../layout/timeline_layout.js";
import { rootNamePhases } from "./data_loader.js";
import {
  COLOR, CTX_LABEL_MIN, CTX_SUMMARY_HEAD, EVENT_TYPE_ICON, FONT, KEY_TYPES, LEFT,
  LEVEL_FONT_FAMILY, LINK_INK, NEST_PAD, NOTE_INK, NOTE_ROW, ON_BAND,
  ROOT_FRAME_PAD, ROOT_NAME_SIZE, ROW, STAFF_FILL, STAFF_ROW, STAFF_STRIPE,
  STRIPE, STRIP_FILL, TYPE, appendLabel, bandHtml, bindEventLink,
  bindHoverIntent, ctxSummaryBox, d3, drawEventIcon, escapeHtml, exitText,
  fitItemLabel, focusFont, fontOfItem, foundingNote, hideTooltip,
  isDirectExpanded, isFocusOrg, isUndatedMember, noteEvidence, noteKind, noteYearText,
  openDrawer, orgAt, periodColor, permanentlyAbolished, runtime,
  showTooltip, staffNotes, stripHtml, svg, textWidth,
  toggleDirectExpansion, traceLineage,
} from "./model.js";
import {
  STAFF_CHANNEL_LINE, STAFF_LINE, drawStaffLabels, familyDescendants, familyTemporalSections,
  jointInSizes, jointUnits, staffHeightOf, staffRowsOf, staffSegmentGeometry,
} from "./layout.js";
import {
  NORM,
  SCHEME_B,
  drawConcurrentConnector,
  drawDisjointBridge,
  drawDutyVein,
  drawEndCapBar,
  drawFlowRibbon,
  drawNormEventGlyph,
  drawRenameChevron,
  drawStartDoubleBar,
  drawSteppedStaffBar,
  endsWithReorganize,
  ensureDualHatchPattern,
  extractNominalRanges,
  hasExplicitStartMark,
  installNormDefs,
  pickExternalSleevePalette,
  resolveEventChangeTypes,
  resolveLinkChangeType,
  schemeBBottomPad,
} from "./evolution_encoding.js";

export { rootNamePhases };

/**
 * 将 `rootStripOrgs` 的真实存续段合并并按时间并发度分道（纯数据驱动，零机构硬编码）：
 * - 无并发（单线/改名/暂罢复置）保持 1 道；
 * - 存在并行分设/合并（如三司勾院与三部勾院、审官东西院）时，为并发分支分配稳定行道，
 *   独存合体段自动居中对齐，便于上下以平滑 S 形弯带承接。
 */
export function packRootStripRuns(rootStripOrgs = []) {
  const runs = [];
  for (const { org, span } of rootStripOrgs
    .flatMap((org) => (org.intervals || []).filter((entry) => !entry.displayOnly).map((span) => ({ org, span })))
    .sort((a, b) => a.span.start - b.span.start || a.org.id - b.org.id)) {
    const prevSame = [...runs].reverse().find((r) => r.org === org && Math.abs(span.start - r.end) < 0.05);
    if (prevSame) {
      prevSame.end = Math.max(prevSame.end, span.end);
      prevSame.endSpan = span;
    } else {
      runs.push({ org, start: span.start, end: span.end, startSpan: span, endSpan: span, lane: 0 });
    }
  }
  const overlaps = (a, b) => a !== b && a.start < b.end - 0.05 && b.start < a.end - 0.05;
  const hasOverlap = runs.map((run) => runs.some((other) => overlaps(run, other)));
  if (!hasOverlap.some(Boolean)) {
    return { runs, laneCount: 1, laneH: 32, laneGap: 0, totalHeight: 32 };
  }
  const laneByOrg = new Map();
  const laneEnds = [];
  const parallelRuns = runs.filter((_, idx) => hasOverlap[idx]);
  for (const run of parallelRuns) {
    let chosen = laneByOrg.get(run.org.id);
    if (chosen != null && laneEnds[chosen] <= run.start + 0.05) {
      laneEnds[chosen] = Math.max(laneEnds[chosen], run.end);
    } else {
      chosen = laneEnds.findIndex((end) => end <= run.start + 0.05);
      if (chosen < 0) {
        chosen = laneEnds.length;
        laneEnds.push(run.end);
      } else {
        laneEnds[chosen] = Math.max(laneEnds[chosen], run.end);
      }
      if (!laneByOrg.has(run.org.id)) laneByOrg.set(run.org.id, chosen);
    }
    run.lane = chosen;
    run.isParallel = true;
  }
  const laneCount = Math.max(1, laneEnds.length);
  const centerLane = (laneCount - 1) / 2;
  runs.forEach((run, idx) => {
    if (!hasOverlap[idx]) {
      run.lane = centerLane;
      run.isParallel = false;
    }
  });
  const laneH = laneCount >= 4 ? 22 : 26;
  const laneGap = laneCount >= 4 ? 5 : 7;
  const totalHeight = laneCount * laneH + (laneCount - 1) * laneGap;
  return { runs, laneCount, laneH, laneGap, totalHeight };
}

const EPS = 1e-7;
const SVG = 'http://www.w3.org/2000/svg';

// ---------------------------------------------------------------------------
// 1. 根机构主带历次改名阶段与顶部关键事件标记（原 root_history_header）
// ---------------------------------------------------------------------------

// 主带“可能”段保持 100% 古铜暖金实底、仅外轮廓虚线（对齐统一规范，绝不洗白底色）
const ROOT_POSSIBLE_FILL_OPACITY = 1;
// 主带内墨色：与统一规范根机构字色一致
const ROOT_HOLLOW_INK = NORM.rootText;
// 主带推定、弱推定段的浓度：与下级色带存在遮罩（EXIST_ALPHA）同值
// 遵循定稿规范：根机构顶带在宋末前保持清晰实底（不中途洗白淡化），仅在宋初虚边或宋末羽化表达未载
const ROOT_FADE_ALPHA = { presumed: 1, weak: 1 };
const EVENT_NAMES = { establish: '设置', restore: '复置', abolish: '废止', rename: '改名',
  reorganize: '改置', merge: '合并', split: '分设', incorporate: '并入',
  affiliation_change: '改隶', staffing_change: '编制变化', duty_transfer: '职责移交' };

export function rootEventMarkers({ phases, notes, start, end, endMoment, endText, configured }) {
  const boundaries = [...phases.map(phase => ({ moment: phase.from, text: phase.name })),
    { moment: endMoment, text: endText, terminal: true }];
  if (configured) return boundaries.map((boundary, index) => ({ ...boundary,
    notes: notes.filter(note => note.moment >= boundary.moment - 0.001
      && note.moment < (boundaries[index + 1]?.moment ?? end) - 0.001),
  }));
  const byMoment = new Map();
  const entry = moment => {
    const key = moment.toFixed(6);
    if (!byMoment.has(key)) byMoment.set(key, { moment, labels: [], notes: [], terminal: false });
    return byMoment.get(key);
  };
  for (const note of notes) {
    if (!Number.isFinite(note.moment) || note.moment < start - EPS || note.moment >= end) continue;
    const item = entry(note.moment);
    item.notes.push(note);
    if (!item.labels.length) item.labels.push(EVENT_NAMES[note.event?.type] || '机构变化');
  }
  return [...byMoment.values()].sort((a, b) => a.moment - b.moment)
    .map(({ labels, ...item }) => ({ ...item, text: [...new Set(labels)].join(' · ') }));
}

// ---------------------------------------------------------------------------
// 2. 存续不确定区间（possible / bounded）局部虚线轮廓裁剪（原 possible_outline）
// ---------------------------------------------------------------------------

export function cornerDashArray(lengths) {
  const runs = [];
  for (const length of lengths) {
    if (!(length > 0)) continue;
    if (length < 7) {
      if (runs.length) runs[runs.length - 1] += length;
      else runs.push(length);
      continue;
    }
    const count = Math.max(1, Math.round(length / 7));
    const dash = (length - count * 3) / count;
    if (runs.length) runs[runs.length - 1] += dash / 2;
    else runs.push(dash / 2);
    for (let i = 0; i < count; i++) runs.push(3, i === count - 1 ? dash / 2 : dash);
  }
  return runs.length ? [...runs, 0].join(' ') : '4 3';
}

export function contourEdgeLengths(shape) {
  if (shape.tagName === 'rect') {
    if (Number(shape.getAttribute('rx')) || Number(shape.getAttribute('ry'))) return [];
    const w = Number(shape.getAttribute('width')), h = Number(shape.getAttribute('height'));
    return w > 0 && h > 0 ? [w, h, w, h] : [];
  }
  const d = shape.getAttribute('d') || '';
  if (!/^\s*M[\s\S]*Z\s*$/.test(d) || /[a-df-zA-DF-Z]/.test(d.replace(/[MLHVZ]/g, ''))) return [];
  const tokens = d.match(/[MLHVZ]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g) || [];
  let at = 0, current, first;
  const lengths = [];
  while (at < tokens.length) {
    const command = tokens[at++];
    if (command === 'Z') {
      if (!current || !first || at !== tokens.length) return [];
      lengths.push(Math.hypot(current[0] - first[0], current[1] - first[1]));
      break;
    }
    const n = command === 'M' || command === 'L' ? 2 : command === 'H' || command === 'V' ? 1 : 0;
    if (!n || (command === 'M' && first)) return [];
    const values = tokens.slice(at, at + n).map(Number); at += n;
    if (values.length !== n || !values.every(Number.isFinite)) return [];
    const next = n === 2 ? values : current && (command === 'H' ? [values[0], current[1]] : [current[0], values[0]]);
    if (!next) return [];
    if (current) lengths.push(Math.hypot(next[0] - current[0], next[1] - current[1]));
    else first = next;
    current = next;
  }
  return lengths;
}

function stylePossibleContour(shape, source = shape) {
  const opacity = Number(source.ownerDocument.defaultView?.getComputedStyle(source).fillOpacity
    || source.getAttribute('fill-opacity') || 1);
  shape.setAttribute('class', `${shape.getAttribute('class') || ''} possible-outline`.trim());
  shape.style.setProperty('stroke-dasharray', cornerDashArray(contourEdgeLengths(source)));
  shape.style.setProperty('stroke-dashoffset', '0');
  // 严格遵守正交不确定性编码规范：possible 保持原有实底色（绝不洗白底色），仅虚化外轮廓
  shape.style.setProperty('fill-opacity', String(opacity));
}

export function possibleOutlineRanges(existence, interval, box, x) {
  const left = box.x - 2, right = box.x + box.width + 2;
  const spans = existence.filter(part => part.state === 'possible')
    .filter(part => !interval || (part.start < interval.end && part.end > interval.start))
    .map(part => [
      interval && part.start <= interval.start ? left : Math.max(left, x(part.start)),
      interval && part.end >= interval.end ? right : Math.min(right, x(part.end)),
    ]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  const dashed = [];
  for (const span of spans) {
    const last = dashed.at(-1);
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else dashed.push([...span]);
  }
  const solid = [];
  let cursor = left;
  for (const [a, b] of dashed) {
    if (a > cursor) solid.push([cursor, a]);
    cursor = b;
  }
  if (cursor < right) solid.push([cursor, right]);
  return { dashed, solid };
}

export function applyPossibleOutline(surface, existence, interval, x, defs, prefix) {
  if (!existence?.some(part => part.state === 'possible')) return;
  const shapes = ['rect', 'path'].includes(surface.tagName)
    ? [surface] : [...surface.children].filter(node => ['rect', 'path'].includes(node.tagName));
  for (const [index, shape] of shapes.entries()) {
    let box;
    try { box = shape.getBBox(); } catch { continue; }
    if (!box || !box.width || !box.height) continue;
    const { dashed, solid } = possibleOutlineRanges(existence, interval, box, x);
    if (!dashed.length) continue;
    if (!solid.length) {
      stylePossibleContour(shape);
      continue;
    }
    const clone = shape.cloneNode(false);
    clone.removeAttribute('id');
    clone.__data__ = shape.__data__;
    stylePossibleContour(clone, shape);
    const originalClip = shape.getAttribute('clip-path');
    for (const [kind, node, ranges] of [['solid', shape, solid], ['dashed', clone, dashed]]) {
      const id = `${prefix}-${index}-${kind}`;
      const clip = shape.ownerDocument.createElementNS(SVG, 'clipPath');
      clip.setAttribute('id', id);
      clip.setAttribute('clipPathUnits', 'userSpaceOnUse');
      for (const [a, b] of ranges) {
        const rect = shape.ownerDocument.createElementNS(SVG, 'rect');
        for (const [key, value] of Object.entries({ x: a, y: box.y - 2, width: b - a, height: box.height + 4 })) rect.setAttribute(key, value);
        if (originalClip) rect.setAttribute('clip-path', originalClip);
        clip.appendChild(rect);
      }
      defs.appendChild(clip);
      node.setAttribute('clip-path', `url(#${id})`);
    }
    shape.parentNode.insertBefore(clone, shape.nextSibling);
  }
}


export function renderBandsAndStaff({ measureOnly, model, focusKeep, shownStart, undatedList, rootHistoryOrgs, shownRange, viewWidth, zoomedStart, plotLeft, right, ROOT_X, linearScale, width, x, invert, available, warp, zoomed, viewLeft, summaryRows, footerGap, HISTORY_H, phaseTop, headerPhases, rootStripOrgs, phasesInStrip, phaseH, rootSelected, rootStaffRows, ROOT_STRIP_BASE, stripH, ROOT_STRIP_H, NOTES_BELOW, ROOT_STRIP_GEOMETRY, bands, itemByOrg, laneBand, layoutBottom, listCells, font, rowH, left, rightEdge, listHeight, bottom, TOP_TRIM, axisY, height, defs, phaseGradient, hatch, chartFrame, root, hoverDetails, gridLayer, branchLayer, bandLayer, itemLayer, linkLayer, textLayer, overlay, phaseTooltipOf }) {
  const { START, config: CONFIG, FOCUS_IDS, SHOWN_START, EMBED, sideState } = runtime;
  const { selectOrg, toggleStaff } = runtime.actions;
  const pauseHoverReorder = (id) => runtime.pauseHoverReorder(id);
  const rowShift = (y) => runtime.rowShift(y);
  const trunk = bands[0];
  const titleSpans = new Map();
  if (defs) {
    installNormDefs(defs, {
      width,
      height,
      plotLeft,
      plotRight: rightEdge,
      idPrefix: "detail",
    });
  }
  // 数据驱动识别多源合成新机构（>=2 来源在合并/并入时汇入同一目标，使用统一规范淡缥灰青 `#dde5ea`）
  const synthIncomingCount = new Map();
  for (const link of model.links || []) {
    if (link.kind === "merge" || link.kind === "incorporate") {
      synthIncomingCount.set(link.target, (synthIncomingCount.get(link.target) || 0) + 1);
    }
  }
  const synthOrgIds = new Set([...synthIncomingCount.entries()].filter(([, cnt]) => cnt >= 2).map(([id]) => id));

  // 后设的色带平头起笔，设立年份见 ▲ 注记

  // Parent contours come from the active descendant set at each event boundary.
  // Unknown-date spans keep the source data's extent; no dates are inferred here.
  // 方案 B：框套框留白边距（按当前父框下挂后裔最大深度由内而外逐级加宽：内 9px / 中 12px / 外 14px）
  function familyBottom(band, root, moment, base) {
    const active = new Map([[root.id, 0]]);
    for (let changed = true; changed;) {
      changed = false;
      for (const item of band.items) {
        if (!isUndatedMember(item.org) && !active.has(item.org.id)) {
          const hitParentDepths = item.org.intervals
            .filter((span) => span.start <= moment && moment < span.end)
            .flatMap((span) => span.parents.filter((id) => active.has(id)).map((id) => active.get(id)));
          if (hitParentDepths.length) {
            active.set(item.org.id, Math.min(...hitParentDepths) + 1);
            changed = true;
          }
        }
      }
    }
    const occupied = band.items.filter((item) => active.has(item.org.id) && item.org.id !== root.id);
    // A merged member occupies its incoming pair's center and combined height.
    for (const link of model.links) {
      if (link.moment > moment || !active.has(link.target)) continue;
      const source = itemByOrg.get(link.source);
      const target = itemByOrg.get(link.target);
      // 来源此刻仍存在（只是分出，没有被并掉）的，那一行仍归来源自己，不算进本组框
      const sourceAlive = source?.org.intervals.some((span) => span.start <= moment && moment < span.end);
      if (source?.band === band && target?.band === band && Math.abs(source.row0 - target.row0) === 1 && !sourceAlive) occupied.push(source);
    }
    if (!occupied.length) return base;
    const maxRelDepth = Math.max(0, ...[...active.values()]) - 1;
    const pad = typeof schemeBBottomPad === "function"
      ? schemeBBottomPad(Math.max(0, maxRelDepth))
      : (maxRelDepth >= 2 ? 14 : maxRelDepth === 1 ? 12 : 9);
    return Math.max(base, ...occupied.map((item) => item.y + item.h + pad));
  }

  function familyPath(band, root, interval, top, base, ease = {}) {
    // flat：只画上级自己那一行，不往下伸去包下级（聚焦时用，见画组框处）
    const sections = familyTemporalSections(band.items, root.id, interval).map(section => ({
      a: x(section.start), b: x(section.end),
      bottom: ease.flat ? base : familyBottom(band, root, section.start, base),
    }));
    // box：外边框画成一个整的长方形，底边取整段里最深的那一行（不随年份上下折）
    if (ease.box && sections.length) {
      const deepest = Math.max(...sections.map(part => part.bottom));
      for (const part of sections) part.bottom = deepest;
    }
    if (!sections.length) return '';
    // 直属框只包含当时的后裔；转隶边界处收放，不能把全期最深行铺满。
    const left = sections[0].a + (ease.leftInset || 0);
    const right = sections.at(-1).b - (ease.rightInset || 0);
    if (right <= left) return '';
    const visible = sections.filter(part => part.b > left && part.a < right);
    let path = `M${left},${top} H${right} V${visible.at(-1).bottom}`;
    for (let i = visible.length - 1; i >= 0; i -= 1) {
      path += ` H${Math.max(left, visible[i].a)}`;
      if (i > 0) path += ` V${visible[i - 1].bottom}`;
    }
    return path + (ease.openLeft ? '' : ' Z');
  }

  // 宋初即在的框左缘不描竖边
  function openAtRoot(rect, start) {
    if (start == null || start > START + EPS) return;
    const w = +rect.attr("width"), h = +rect.attr("height");
    rect.attr("rx", 0).style("stroke-dasharray", `${2 * w + h} ${h}`);
  }
  // ── 色带本体（第一层：机构自身）
  const bandFill = (band, org) => band.trunk ? COLOR.trunk
    : !band.lanes.length ? COLOR.group
      : org && band.lanes.indexOf(org) > 0 ? COLOR.successor : COLOR.institution;
  for (const band of bands) {
    if (band.trunk || !band.lanes.length) continue;
    for (const org of band.lanes) {
      org.intervals.forEach((interval, index) => {
        const previous = org.intervals[index - 1];
        const x0 = x(interval.start);
        const x1 = Math.max(x0 + 2, x(interval.end));
        const g = bandLayer.append("g").attr("class", "band").attr("data-depth", 1).datum({ org, band, interval });
        const fill = bandFill(band, org);
        let paint = fill;
        // 期末改制时的改隶，去向写在色带右端内侧，末端不渐隐，免得去向文字一起淡掉
        if (interval.exit?.kind === "移出" && interval.end < CONFIG.endNear) {
          const id = `fade-r-${org.id}-${index}`;
          const gradient = defs.append("linearGradient").attr("id", id).attr("x1", 0).attr("x2", 1);
          gradient.append("stop").attr("offset", Math.max(0, 1 - 40 / Math.max(1, x1 - x0))).attr("stop-color", fill);
          gradient.append("stop").attr("offset", 1).attr("stop-color", fill).attr("stop-opacity", 0.05);
          paint = `url(#${id})`;
        }
        const joinedBefore = band.lanes.some((lane) => lane !== org && lane.intervals.some((span) => Math.abs(span.end - interval.start) < EPS));
        const joinedAfter = band.lanes.some((lane) => lane !== org && lane.intervals.some((span) => Math.abs(span.start - interval.end) < EPS));
        g.append("path").attr("class", "family-contour")
          .attr("d", familyPath(band, org, interval, band.y, band.staffRows ? band.y + band.h : band.y + band.titleH + band.stripH, { in: joinedBefore, out: joinedAfter }))
          .attr("fill", paint);
        if (interval.parents.length > 1) {
          // 隶属 C（多头统属／兼管）：双父矿物色对称交集斜纹 + 上下父框各自色相边界
          const palA = pickExternalSleevePalette(interval.parents[0]);
          const palB = pickExternalSleevePalette(interval.parents[1], { usedAdjacentKey: palA.key });
          const dualId = ensureDualHatchPattern(defs, palA.bg, palB.bg, "detail");
          const dualH = band.staffRows ? band.h : band.titleH + band.stripH;
          g.append("rect").attr("class", "dual-parent-intersection")
            .attr("x", x0).attr("y", band.y - 4).attr("width", x1 - x0).attr("height", dualH + 8)
            .attr("fill", `url(#${dualId})`);
          g.append("line").attr("x1", x0).attr("x2", x1).attr("y1", band.y - 4).attr("y2", band.y - 4)
            .attr("stroke", palB.border).attr("stroke-width", 1.2);
          g.append("line").attr("x1", x0).attr("x2", x1).attr("y1", band.y + dualH + 4).attr("y2", band.y + dualH + 4)
            .attr("stroke", palA.border).attr("stroke-width", 1.2);
        }
        const continues = previous && Math.abs(previous.end - interval.start) < EPS;
        const before = band.lanes.flatMap((lane) => lane.intervals.map((span) => ({ lane, span })))
          .find(({ lane, span }) => lane !== org && Math.abs(span.end - interval.start) < EPS);
        const beforeEnd = before ? x(before.span.start) + 8 + textWidth(before.lane.title, FONT.level2)
          + 2 * before.lane.title.length : -Infinity;
        const titleX0 = Math.max(x0, beforeEnd + 4);
        if (!continues) drawBandTitle(band, org.title, titleX0, x1);
      });
    }
  }

  function drawBandTitle(band, title, x0, x1) {
    if (band.trunk) return;
    const size = band.lanes.some((org) => isFocusOrg(org.id)) ? focusFont() : FONT.level2 * (band.focusZoom || 1);
    const spans = titleSpans.get(band) || [];
    for (let px = x0 + 8; px < x1 - textWidth(title, size) - 6; px = Infinity) spans.push([px, px + textWidth(title, size)]);
    titleSpans.set(band, spans);
    const y = band.y + band.titleH / 2 + size * 0.36;
    const fontFamily = band.lanes.length ? "FZQingKeBenYueSongS, Songti SC, serif" : null;
    const width = textWidth(title, size);
    // 与下面带内写名称的条件一致（x0+8 起写、右留 6），避免两头都不写
    if (x1 - x0 < width + 14) {
      // 色带太短放不下名称的，写在色带左侧
      const outX = x0 - 36 - 6;
      textLayer.append("text").attr("class", "note").attr("x", outX).attr("y", y).attr("text-anchor", "end")
        .attr("font-size", size).style("fill", NOTE_INK.self)
        .style("font-family", fontFamily).text(title);
      spans.push([outX - textWidth(title, size), outX]);
      return;
    }
    for (let px = x0 + 8; px < x1 - width - 6; px = Infinity) {
      textLayer.append("text").attr("class", "band-label").attr("x", px).attr("y", y).attr("font-size", size)
        .attr("letter-spacing", 2).attr("opacity", px === x0 + 8 ? 1 : 0.7)
        .style("font-family", fontFamily).text(title);
    }
  }

  // 主带内：长官、副贰（第三层）
  if (trunk.stripLanes) {
    let laneTop = trunk.y + trunk.titleH;
    for (const lane of trunk.stripLanes) {
      textLayer.append("text").attr("class", "note").attr("x", LEFT - 22).attr("y", laneTop + 8).attr("text-anchor", "end")
        .attr("font-size", TYPE.small).text(localizeLabel(lane.label));
      for (const segment of lane.segments) {
        const x0 = x(segment.start);
        const x1 = Math.max(x0 + 2, x(Math.min(segment.end, CONFIG.endMoment)));
        const y = laneTop + segment.row * 10.5;
        itemLayer.append("rect").attr("class", "band").attr("x", x0).attr("y", y).attr("width", x1 - x0).attr("height", 9)
          .attr("rx", 1.5).attr("fill", STRIP_FILL[lane.label]).datum({ strip: segment });
        drawStaffLabels(textLayer, segment, x, y + 7.2, 8, x1);
      }
      laneTop += lane.rows * 10.5;
    }
  }

  // 各机构带内：自身的长官、副贰、属官（第三层，编制）
  for (const band of bands) {
    if (!band.staffLanes?.length) continue;
    let laneTop = band.y + band.titleH;
    for (const lane of band.staffLanes) {
      // 后设的机构（色带起点在右）：分行名写在色带起点左侧，不留在最左边
      const bandStart = x(band.spans[0]?.start ?? START);
      const labelX = bandStart > LEFT + 40 ? bandStart - 40 : LEFT - 22;
      textLayer.append("text").attr("class", "note").attr("x", labelX).attr("y", laneTop + 6.5).attr("text-anchor", "end")
        .attr("font-size", TYPE.small).style("fill", labelX > LEFT ? NOTE_INK.self : null).text(localizeLabel(lane.label));
      for (const segment of lane.segments) {
        const x0 = x(segment.start);
        const x1 = Math.max(x0 + 2, x(Math.min(segment.end, CONFIG.endMoment)));
        const y = laneTop + segment.row * STAFF_ROW;
        itemLayer.append("rect").attr("class", "band").attr("x", x0).attr("y", y).attr("width", x1 - x0).attr("height", STAFF_STRIPE)
          .attr("rx", 1.2).attr("fill", STAFF_FILL[lane.label]).attr("opacity", 0.9).datum({ strip: segment });
        drawStaffLabels(textLayer, segment, x, y + 6, 7, x1);
      }
      laneTop += lane.rows * STAFF_ROW;
    }
  }

  // ── 普通下级仅显示带内名称；实际演变才切开母带形成支带。
  // 各机构首段实际写出的名称右缘（含“（起止未载）”等括注），收展按钮紧跟其后
  const labelRightOf = new Map();
  const labelMidOf = new Map();   // 名称实际写出的竖向中线，收展按钮与之对齐
  const linkTargets = new Set(model.links.map((link) => `${link.target}:${link.moment.toFixed(3)}`));
  // 榫卯接头：色带本身的外形表示分合——有去向的段末端向外伸出尖头（几处去向几个尖），
  // 有来源的段开头向里切出凹口（几处来源几个口）；框线（含选中时的红框）沿整个外形一笔走，不另叠形状。详见连线层的去向文字与分合小图。
  const jointCount = (orgId, moment, side) => new Set(model.links
    .filter((link) => link.source !== link.target && Math.abs(link.moment - moment) < 0.05
      && (side === "out" ? link.source === orgId : link.target === orgId))
    .map((link) => (side === "out" ? link.target : link.source))).size;
  // 尖头与凹口：占满端头整条边，几处就几个；框高在排行时已按处数加高（见 jointMult），每个尖、口约一个标准行高，
  // 去向的尖头和来源的凹口大小一致、拼得上。展开编制的高框只占名称那一段
  const JOINT_TOOTH = { h: 16, d: 7 };
  const jointTeeth = (y0, rowH, n, w) => {
    // 尖、口占满端头整条边（框高已按处数加高，每个约一个标准行高），边上不留直的竖段
    const th = rowH / n;
    const d = Math.min(JOINT_TOOTH.d, th * 0.5, Math.max(0, w - 4));
    const start = y0 + (rowH - th * n) / 2;
    return { th, d, start };
  };
  const jointShape = (x0, x1, y0, y1, inN, outN, headH = y1 - y0, inSizes = null) => {
    const h = y1 - y0, w = x1 - x0, rowH = Math.min(h, headH);
    const out = outN ? jointTeeth(y0, rowH, outN, w) : null;
    const inn = inN ? jointTeeth(y0, rowH, inN, w) : null;
    let d = `M${x0},${y0} H${x1}`;
    if (out) {
      d += ` V${out.start}`;
      for (let i = 0; i < outN; i += 1) d += ` L${x1 + out.d},${out.start + (i + 0.5) * out.th} L${x1},${out.start + (i + 1) * out.th}`;
    }
    d += ` V${y1} H${x0}`;
    if (inn && inSizes?.length) {
      // 各口按给定大小自上而下叠放，余下的左缘保持平直
      const tops = inSizes.reduce((list, size) => [...list, list.at(-1) + size], [y0]);
      const end = Math.min(y1, tops.at(-1));
      // 凹口一律同一深度（不随框宽缩），框窄时只留出 4px 余量
      const dd = Math.min(JOINT_TOOTH.d, Math.max(0, w - 4));
      d += ` V${end}`;
      for (let i = inSizes.length - 1; i >= 0; i -= 1) {
        const a = tops[i], b = Math.min(y1, tops[i + 1]);
        if (b - a < 1) continue;
        d += ` L${x0 + Math.min(dd, (b - a) * 0.5)},${(a + b) / 2} L${x0},${a}`;
      }
    } else if (inn) {
      const end = inn.start + inn.th * inN;
      d += ` V${end}`;
      for (let i = inN - 1; i >= 0; i -= 1) d += ` L${x0 + inn.d},${inn.start + (i + 0.5) * inn.th} L${x0},${inn.start + i * inn.th}`;
    }
    return { d: `${d} Z`, dIn: inn?.d || 0 };
  };
  const headNotch = new Map();
  // 某段框实际画出的高度：聚焦时带尖、口的段按格数定高（与画色带处同一算法），其余为整个占行高度
  const drawnHeight = (item, interval) => {
    const band = item.band;
    const unit = FOCUS_IDS && item.row0 === item.row1 ? band?.jointUnit?.[item.row0] : null;
    const hasTeeth = jointCount(item.org.id, interval.end, "out") > 0 || jointCount(item.org.id, interval.start, "in") > 0;
    if (!(unit > 0) || !hasTeeth) return item.h;
    return Math.min(item.h, jointUnits(model, item.org.id, interval) * unit + (item.staffH || 0));
  };
  const sprouts = new Map();
  // 同一色带内的并入（如秋税案并入两税案）：并入者末段画成收窄的水流弯进目标行
  const mergeOut = new Map();
  const absorbs = new Map();
  for (const link of model.links) {
    const source = itemByOrg.get(link.source);
    const target = itemByOrg.get(link.target);
    if (!source || !target || source.band !== target.band || source.band.existenceOnly || source === target) continue;
    // 同一行前后相接（夏税案→两税案）是延续；只有从别的行并入的才算合并
    if (source.row0 === target.row0) continue;
    // 并成的机构本就占着来源那一行（马步军粮料院占马军、步军两行）：也是延续
    if (source.row0 >= target.row0 && source.row1 <= target.row1) continue;
    // 一分为几（粮料院分为三院、马步军粮料院复分）不是并入：各分支在自己的行上接着走
    const sameMoment = (l) => Math.abs(l.moment - link.moment) < 0.02;
    const fanOut = model.links.filter((l) => l.source === link.source && sameMoment(l) && itemByOrg.get(l.target)?.band === source.band).length;
    const fanIn = model.links.filter((l) => l.target === link.target && sameMoment(l) && itemByOrg.get(l.source)?.band === source.band).length;
    if (fanOut > 1 && fanIn === 1) continue;
    const adjacent = source.row0 === target.row1 + 1 || source.row1 === target.row0 - 1;
    mergeOut.set(`${link.source}:${link.moment.toFixed(3)}`, { target, adjacent });
    // 相邻并入：并入之后目标细带把来源那一行也占上，两条并成一条粗带
    if (adjacent) {
      if (!absorbs.has(link.target)) absorbs.set(link.target, []);
      absorbs.get(link.target).push({ moment: link.moment, row0: source.row0, row1: source.row1 });
    }
  }
  // 带内两股并一股（夏税案、秋税案并为两税案等），合并后的结果段画成一个跨两行的完整方框，
  // 结果机构自己那一行不再另画（否则它的下框正好横穿方框中间，名称压在线上）
  // 结果机构此前已在（修造案并竹木案、衣粮案并仓案）：它那一行的方框画到合并那年为止，之后交给跨两行的方框
  const laneMergeResults = new Set();
  const laneMergeCut = new Map();
  for (const [targetId, entries] of absorbs) {
    const target = itemByOrg.get(targetId);
    if (!target?.band.lanes.length) continue;
    for (const moment of new Set(entries.map((entry) => entry.moment))) {
      const result = target.org.intervals.find((span) => span.start <= moment + EPS && span.end > moment + EPS);
      if (result && result.start >= moment - EPS) laneMergeResults.add(`${targetId}:${result.start.toFixed(3)}`);
      else if (result) laneMergeCut.set(`${targetId}:${result.start.toFixed(3)}`, moment);
    }
  }
  const memberCenter = (item, moment) => {
    const incoming = (absorbs.get(item.org.id) || []).filter((entry) => entry.moment <= moment + EPS);
    const rows = [item, ...incoming.flatMap((entry) => item.band.items.filter((other) => other.row0 === entry.row0 && other.row1 === entry.row1))];
    return (Math.min(...rows.map((row) => row.y)) + Math.max(...rows.map((row) => row.y + row.h))) / 2;
  };
  const rowsY = (band, row0, row1) => ({
    y0: band.rowsTop + band.rowOff[row0] + 0.8,
    y1: band.rowsTop + band.rowOff[row1] + 0.8 + band.rowH[row1] - (ROW - STRIPE),
  });
  // 层级只靠包含（下级写在上级带内）、粗细与字号表示，不另换色；颜色留给时期（见末尾着色）
  const memberFill = () => COLOR.institution;
  // ── 层级靠嵌套表达：主带为第 1 层，带内机构第 2 层，其下级再逐层加深（书脊配色下，层越深底越浅、边越细，见 CSS）；
  // 下级与上级起止重合的一端内缩 NEST_PAD，框套框看得出谁装着谁（只缩重合处，不改年份位置）
  const depthOf = (item, seen = new Set()) => {
    if (seen.has(item.org.id)) return 2;
    seen.add(item.org.id);
    const parentIds = item.org.intervals.flatMap((span) => span.parents);
    const parent = parentIds.map((id) => itemByOrg.get(id)).find((other) => other && other.band === item.band);
    if (parent) return depthOf(parent, seen) + 1;
    return parentIds.some((id) => laneBand.get(id) === item.band && !item.band.trunk) ? 2 : 1;
  };
  // 上级在 [a, b] 时段内所在的那一段（无则 null）
  const enclosingSpan = (item, a, b) => {
    const parents = item.org.intervals.filter((span) => span.start < b && span.end > a).flatMap((span) => span.parents);
    for (const id of parents) {
      const owner = itemByOrg.get(id)?.band === item.band ? itemByOrg.get(id).org : laneBand.get(id) === item.band ? model.orgById.get(id) : null;
      const span = owner?.intervals.find((other) => other.start <= a + EPS && other.end >= b - EPS);
      if (span) return span;
    }
    return null;
  };
  for (const item of itemByOrg.values()) {
    const { org, band } = item;
    if (isUndatedMember(org)) {
      // 无自身定年证据：固定长度点线只标识机构，不把借来的显示区间画成存续色带。
      const label = itemLayer.append("g").attr("class", "band undated-member")
        .attr("data-entity-id", org.id).attr("data-virtual-node", band.virtualNodeId || null)
        .datum({ org, band, item });
      const size = fontOfItem(item);
      const left = Math.max(x(SHOWN_START), Number.isFinite(viewLeft) ? viewLeft : -Infinity) + 6;
      const cy = item.y + item.stripe / 2;
      label.append("line").attr("x1", left).attr("x2", left + 34)
        .attr("y1", cy).attr("y2", cy).attr("stroke", "#756156")
        .attr("stroke-opacity", 0.9).attr("stroke-width", 1).attr("stroke-dasharray", "1 4");
      label.append("text").attr("x", left + 50).attr("y", cy + size * 0.36)
        .attr("font-size", size).style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", COLOR.ink).text(org.title);
      continue;
    }
    let runLabeled = false;   // 相接的各段（只是隶属变化）算一段：开头写不下名字的，在其后第一个写得下的段补写
    org.intervals.forEach((interval, index) => {
      const fill = memberFill(item);
      const previous = org.intervals[index - 1];
      const x0 = x(interval.start);
      const x1 = Math.max(x0 + 2, x(interval.end));
      const y0 = item.y;
      const y1 = item.y + item.stripe;
      // 上级那一行在本行之上、家族框才罩得住本行；上级排在下方的（如后来加挂的上级）不算框内下级
      const parentItem = interval.parents.map((id) => itemByOrg.get(id))
        .find((parent) => parent && parent.band === band && parent.row0 < item.row0);
      const parentLane = interval.parents.map((id) => laneBand.get(id)).find((parent) => parent === band);
      const contained = Boolean(parentItem || parentLane);
      const inset = contained ? 12 : 3;
      // In a family without a separate header band (e.g. 左藏库), let the
      // actual parent's surface contain its descendants as well.
      const descendants = familyDescendants(band.items, org.id, interval);
      const depth = depthOf(item);
      if (descendants.size > 1) {
        const maskId = `family-mask-${org.id}-${index}`;
        // 遮罩四周留出线宽余量，否则组框外沿的半条线被裁掉，框线发虚
        const mpad = 3;
        const mask = defs.append("mask").attr("id", maskId).attr("maskUnits", "userSpaceOnUse")
          .attr("x", x0 - mpad).attr("y", y0 - mpad).attr("width", Math.max(1, x1 - x0) + 2 * mpad).attr("height", band.h + 2 * mpad);
        mask.append("rect").attr("x", x0 - mpad).attr("y", y0 - mpad).attr("width", Math.max(1, x1 - x0) + 2 * mpad).attr("height", band.h + 2 * mpad).attr("fill", "white");
        // Fixed rows can interleave other families. Do not visually absorb them.
        // 只遮掉别家机构实际在场的那几段；同一行在别的年份空着时，不能整行挖空
        for (const section of familyTemporalSections(band.items, org.id, interval)) {
          for (const other of band.items.filter(entry => !section.descendants.has(entry.org.id))) {
            const otherSpan = other.org.intervals.find(span => span.start <= section.start && section.start < span.end);
            if (!otherSpan) continue;
            // 挖空的高度按那段框实际画出的高度（聚焦时带尖、口的框按格数定高，可能比整行矮）
            mask.append("rect").attr("x", x(section.start)).attr("y", other.y - 1)
              .attr("width", x(section.end) - x(section.start)).attr("height", drawnHeight(other, otherSpan) + 2).attr("fill", "black");
          }
        }
        // 有下级的机构：画一个把下级都框进去的家族框（上级本行即框顶的标题条）
        const frameIn = contained ? NEST_PAD : 0;
        const span = contained ? enclosingSpan(item, interval.start, interval.end) : null;
        const fx0 = span && Math.abs(x(span.start) - x0) < 1 ? frameIn : 0, fx1 = span && Math.abs(x(span.end) - x1) < 1 ? frameIn : 0;
        const framePath = familyPath(band, org, interval, y0, y1, {
          frame: true, leftInset: fx0, rightInset: fx1,
        });
        // 聚焦时组框照旧画完整外框（往下伸包住下级），但下伸部分不铺底色：底色只铺在上级自己那一行
        const flat = Boolean(FOCUS_IDS);
        if (flat) {
          const headPath = familyPath(band, org, interval, y0, y1, {
            frame: true, flat: true, leftInset: fx0, rightInset: fx1,
          });
          bandLayer.append("path").attr("class", "contained-family-surface family-frame-head")
            .attr("data-depth", depth).attr("data-entity-id", org.id)
            .attr("d", headPath).attr("fill", contained ? "transparent" : fill).attr("mask", `url(#${maskId})`)
            .style("stroke", "none");
        }
        const framePathDrawn = flat ? familyPath(band, org, interval, y0, y1, {
          frame: true, box: true, leftInset: fx0, rightInset: fx1,
        }) : framePath;
        const frameNode = bandLayer.append("path").attr("class", "contained-family-surface family-contour family-frame")
          .datum({ org, interval })
          .attr("data-depth", depth).attr("data-entity-id", org.id)
          .attr("d", framePathDrawn).attr("fill", contained ? "transparent" : fill).attr("mask", `url(#${maskId})`);
        if (flat) frameNode.style("fill", "none");
      }

      const continues = previous && Math.abs(previous.end - interval.start) < EPS;
      const merge = mergeOut.get(`${org.id}:${interval.end.toFixed(3)}`);
      const mergeTarget = merge && !merge.adjacent ? merge.target : null;
      // 结束方式：相邻并入——平头接进并成的粗带，两带间的缝收拢；隔行并入——收窄流进目标；撤销或延续——平头
      const flowLen = 36;
      const bodyEnd = mergeTarget ? Math.max(x0, x1 - flowLen) : x1;
      const g = itemLayer.append("g").attr("class", `${contained ? "band contained-member" : "band"}${synthOrgIds.has(org.id) ? " is-synth" : ""}`)
        .attr("data-depth", depth).attr("data-continues", previous && Math.abs(previous.end - interval.start) < 0.05 ? 1 : null).attr("data-virtual-node", band.virtualNodeId || null).attr("data-entity-id", org.id).datum({ org, band, item, interval });
      // 本段内的占行：并入发生后把来源行也占上
      const cuts = [interval.start, ...(absorbs.get(org.id) || []).map((entry) => entry.moment)
        .filter((moment) => moment > interval.start + EPS && moment < interval.end - EPS), interval.end].sort((a, b) => a - b);
      let firstRows = null;
      for (let cutIndex = 0; cutIndex + 1 < cuts.length; cutIndex += 1) {
        const a = cuts[cutIndex];
        const b = cuts[cutIndex + 1];
        const taken = (absorbs.get(org.id) || []).filter((entry) => entry.moment <= a + EPS);
        const row0 = contained ? item.row0 : Math.min(item.row0, ...taken.map((entry) => entry.row0));
        const row1 = contained ? item.row1 : Math.max(item.row1, ...taken.map((entry) => entry.row1));
        const fullRows = rowsY(band, row0, row1);
        // 框高按本机构自己的级别（与二级同行时不被撑高），并入他行后的粗带仍按所占各行
        const rows = row0 === item.row0 && row1 === item.row1 ? { ...fullRows, y1: Math.min(fullRows.y1, fullRows.y0 + item.h) } : fullRows;
        firstRows ||= rows;
        const abutsOther = band.existenceOnly && cutIndex === 0 && band.items.some((other) =>
          other.org.id !== org.id && other.row0 === item.row0
          && other.org.intervals.some((span) => Math.abs(span.end - interval.start) < EPS));
        // 非隶属零粘连原则：同轨相邻的无关实体之间保留纯净宣纸底空隙（SCHEME_B.nonAffiliationGap）
        const boundaryGap = abutsOther ? Math.min(SCHEME_B.nonAffiliationGap, (bodyEnd - x0) / 3) : 0;
        const sx0 = cutIndex === 0 ? x0 + boundaryGap : x(a);
        const sx1 = cutIndex + 2 === cuts.length ? bodyEnd : x(b);
        if (contained && laneMergeResults.has(`${org.id}:${interval.start.toFixed(3)}`)) continue;   // 由下面跨两行的方框画
        const cut = contained ? laneMergeCut.get(`${org.id}:${interval.start.toFixed(3)}`) : undefined;
        let ex1 = cut != null ? Math.min(sx1, x(cut)) : sx1;
        let nx0 = sx0;
        const outer = contained ? enclosingSpan(item, a, b) : null;
        if (outer && Math.abs(x(outer.start) - nx0) < 1) nx0 += NEST_PAD;
        if (outer && Math.abs(x(outer.end) - ex1) < 1) ex1 -= NEST_PAD;
        if (ex1 - nx0 < 0.5) continue;
        // 多头统属（同刻 >=2 上级共辖）：绘对称交集双色斜纹与双父各自边框（A ∩ B）
        if ((interval.parents || []).length > 1) {
          const palA = pickExternalSleevePalette(interval.parents[0]);
          const palB = pickExternalSleevePalette(interval.parents[1], { usedAdjacentKey: palA.key });
          const dualId = ensureDualHatchPattern(defs, palA.bg, palB.bg, "detail");
          const pad = 4;
          g.append("rect").attr("class", "dual-parent-intersection")
            .attr("x", nx0 - 2).attr("y", rows.y0 - pad)
            .attr("width", Math.max(4, ex1 - nx0 + 4)).attr("height", Math.max(4, rows.y1 - rows.y0 + pad * 2))
            .attr("fill", `url(#${dualId})`);
          g.append("line").attr("x1", nx0 - 2).attr("x2", ex1 + 2).attr("y1", rows.y0 - pad).attr("y2", rows.y0 - pad)
            .attr("stroke", palB.border).attr("stroke-width", 1.15);
          g.append("line").attr("x1", nx0 - 2).attr("x2", ex1 + 2).attr("y1", rows.y1 + pad).attr("y2", rows.y1 + pad)
            .attr("stroke", palA.border).attr("stroke-width", 1.15);
        }
        // 统一规范：机构条带一律平正直边（strict rx="0"），分合由跨行 S 形弯带表达，彻底取消锯齿榫卯；
        // 延存至宋末未载罢废者右端敞口并套用羽化遮罩，绝不以右竖线封死
        if (cutIndex === 0) headNotch.set(`${org.id}:${interval.start.toFixed(3)}`, 0);
        const continuesRightEdge = index === org.intervals.length - 1
          && cutIndex + 2 === cuts.length
          && interval.end >= CONFIG.endNear
          && !permanentlyAbolished(model, org)
          && !endsWithReorganize(org, interval);
        const segW = Math.max(1, ex1 - nx0);
        const segH = Math.max(0, rows.y1 - rows.y0);
        if (continuesRightEdge && !contained) {
          // 单条右敞口 path 直接挂在 .band 下：同时被 applyPossibleOutline 识别为直属几何图形，并自带右端羽化遮罩且不封右竖边
          g.append("path")
            .attr("d", `M${ex1},${rows.y0} H${nx0} V${rows.y1} H${ex1}`)
            .attr("fill", fill)
            .attr("stroke", NORM.subStroke)
            .attr("stroke-width", 1.1)
            .attr("mask", "url(#detail-right-fade-mask)");
        } else {
          g.append("rect").attr("x", nx0).attr("y", rows.y0).attr("width", segW).attr("height", segH)
            .attr("fill", contained ? "transparent" : fill).call(openAtRoot, contained || cutIndex > 0 ? null : a);
        }
        // 名存实废（空存其名）阶段：覆盖低饱和空壳底色，举职处以细竖虚线过渡（不伪造罢废/复置）
        for (const [na, nb] of extractNominalRanges(org, [{ start: a, end: b }])) {
          const nLeft = Math.max(nx0, x(na));
          const nRight = Math.min(ex1, x(nb));
          if (nRight - nLeft < 1) continue;
          g.append("rect").attr("class", "norm-nominal-segment")
            .attr("x", nLeft).attr("y", rows.y0 + 0.5)
            .attr("width", nRight - nLeft).attr("height", Math.max(1, rows.y1 - rows.y0 - 1))
            .attr("fill", NORM.nominalFill).attr("fill-opacity", 0.84).attr("stroke", "none");
          if (nRight < ex1 - 1.5) {
            g.append("line").attr("class", "norm-nominal-transition")
              .attr("x1", nRight).attr("x2", nRight).attr("y1", rows.y0 + 1).attr("y2", rows.y1 - 1)
              .attr("stroke", NORM.nominalStroke).attr("stroke-width", 0.9).attr("stroke-dasharray", "2.5 2");
          }
        }
        // 中途并入后变粗的一段（如修造案并竹木案），在粗带起点重写名称
        const reFit = cutIndex > 0 ? fitItemLabel(item, org.title, sx1 - sx0 - (contained ? 28 + NEST_PAD : 8), rows.y1 - rows.y0 - 1 - (item.staffH || 0)) : null;
        if (reFit) appendLabel(textLayer, { x: sx0 + (contained ? 24 : 3), cy: contained && !item.staffH ? memberCenter(item, a) : (rows.y0 + rows.y1 - (item.staffH || 0)) / 2, fit: reFit });
      }
      // 统一规范端面标记：始置/复置/改置新体双竖线、暂罢复置双细虚线桥、罢废/改置旧体朱砂齐高竖杠
      const spanY0 = firstRows?.y0 ?? y0;
      const spanY1 = firstRows?.y1 ?? y1;
      const startPossible = (org.existence || []).some((part) => part.state === "possible" && part.start <= interval.start + EPS && part.end > interval.start + EPS);
      const hasDoubleStart = !continues && !startPossible && hasExplicitStartMark(org, interval, index, { incomingLinks: model.links });
      if (hasDoubleStart) {
        drawStartDoubleBar(g, x0, spanY0, spanY1, x1 - x0, {
          outerStroke: synthOrgIds.has(org.id) ? NORM.synthStroke : NORM.startBar,
          innerStroke: synthOrgIds.has(org.id) ? NORM.synthStroke : NORM.subStroke,
        });
      }
      if (index > 0 && previous && interval.start > previous.end + 0.05) {
        const prevX1 = x(previous.end);
        drawEndCapBar(g, prevX1, spanY0, spanY1, "abolish");
        drawDisjointBridge(g, prevX1, x0, spanY0, spanY1);
      }
      if (index === org.intervals.length - 1) {
        if (permanentlyAbolished(model, org)) {
          drawEndCapBar(g, x1, spanY0, spanY1, "abolish");
        } else if (endsWithReorganize(org, interval)) {
          drawEndCapBar(g, x1, spanY0, spanY1, "reorganize");
        }
      }
      if (merge?.adjacent && !contained) {
        // 两带之间的缝在并入处收拢
        const target = merge.target;
        const gapTop = target.y < y0 ? target.y + target.stripe : y1;
        const gapBottom = target.y < y0 ? y0 : target.y;
        g.append("path").attr("d", `M${x1 - 18},${(gapTop + gapBottom) / 2} L${x1},${gapTop - 0.3} L${x1},${gapBottom + 0.3} Z`)
          .attr("fill", fill);
      }
      if (mergeTarget && !contained) {
        const ty0 = mergeTarget.y + mergeTarget.stripe * 0.2;
        const ty1 = mergeTarget.y + mergeTarget.stripe * 0.8;
        const b = x1 + 4;
        g.append("path")
          .attr("d", `M${bodyEnd},${y0} C${bodyEnd + flowLen * 0.55},${y0} ${b - flowLen * 0.45},${ty0} ${b},${ty0} L${b},${ty1} C${b - flowLen * 0.45},${ty1} ${bodyEnd + flowLen * 0.55},${y1} ${bodyEnd},${y1} Z`)
          .attr("fill", fill);
      }
      const bandSpan = band.spans.find((span) => span.start < interval.start - 0.01 && interval.start < span.end);
      const withLane = band.lanes.some((lane) => lane.intervals.some((span) => Math.abs(span.start - interval.start) < 0.01));
      const undated = isUndatedMember(org);
      if (bandSpan && !withLane && !continues && !linkTargets.has(`${org.id}:${interval.start.toFixed(3)}`)) {
        const key = `${band.key}|${interval.start.toFixed(3)}`;
        if (!sprouts.has(key)) sprouts.set(key, { band, moment: interval.start, x0, items: [] });
        sprouts.get(key).items.push(item);
      }
      const labelText = org.title;
      const family = LEVEL_FONT_FAMILY;
      const staffCut = (item.staffH || 0) + (item.dutyH || 0);   // 框内底部是编制行或职事脉线槽，名称写在上部名栏
      const labelCy = contained && !staffCut ? memberCenter(item, interval.start) : ((firstRows?.y0 ?? y0) + (firstRows?.y1 ?? y1) - staffCut) / 2;
      const labelH = (firstRows ? firstRows.y1 - firstRows.y0 : y1 - y0) - 1 - staffCut;
      if (band.trunk && !continues) {
        const fit = fitItemLabel(item, labelText, x1 - x0 - 8, labelH);
        if (fit) appendLabel(textLayer, { x: (x0 + x1) / 2, cy: labelCy, fit, anchor: "middle", family });
      } else if (!continues || !runLabeled) {
        if (!continues) runLabeled = false;
        // 本机构紧接着的各段（只是隶属变化）连成一段算：本段短而整条够长的，名称照常写在带内（各段分格画的不跨格）
        let runEnd = interval.end;
        for (const span of org.intervals) if (span.start > interval.start && Math.abs(span.start - runEnd) < 0.05) runEnd = span.end;
        const runX = x(runEnd);
        const notch = headNotch.get(`${org.id}:${interval.start.toFixed(3)}`) || 0;
        const startInset = hasDoubleStart ? Math.max(inset, 8) : inset;
        const startX = x0 + (contained && linkTargets.has(`${org.id}:${interval.start.toFixed(3)}`) ? Math.max(startInset, 24) : startInset + notch);
        const boxEnd = x1;
        const fit = fitItemLabel(item, labelText, (contained ? boxEnd - NEST_PAD : Math.max(boxEnd, runX)) - startX - 4, labelH);
        if (fit) {
          appendLabel(textLayer, { x: startX, cy: labelCy, fit, family, fill: undated ? COLOR.ink : null }); runLabeled = true;
          if (!labelRightOf.has(org.id)) {
            labelRightOf.set(org.id, startX + d3.max(fit.lines, (line) => textWidth(line, fit.size)));
            labelMidOf.set(org.id, labelCy);
          }
        } else {
          // 窄条带内写不下时，按真实空档落在右外侧或左外侧（必须将紧邻起止的同轨机构计入阻挡，杜绝压字）
          const outSize = Math.max(9.5, Math.min(11.5, fontOfItem(item)));
          const outW = textWidth(labelText, outSize);
          const sameRowRight = Math.min(rightEdge - 4, ...band.items
            .filter((other) => other !== item && other.row0 <= item.row1 && other.row1 >= item.row0)
            .flatMap((other) => other.org.intervals.map((span) => x(span.start)))
            .filter((sx) => sx >= x1 - 2));
          const sameRowLeft = Math.max(plotLeft + 4, ...band.items
            .filter((other) => other !== item && other.row0 <= item.row1 && other.row1 >= item.row0)
            .flatMap((other) => other.org.intervals.map((span) => x(span.end)))
            .filter((ex) => ex <= x0 + 2));
          if (sameRowRight - (x1 + 5) >= outW) {
            appendLabel(textLayer, { x: x1 + 5, cy: labelCy, fit: { size: outSize, lines: [labelText] }, family, fill: NORM.subText });
            runLabeled = true;
          } else if ((x0 - 5) - sameRowLeft >= outW) {
            appendLabel(textLayer, { x: x0 - 5, cy: labelCy, fit: { size: outSize, lines: [labelText] }, anchor: "end", family, fill: NORM.subText });
            runLabeled = true;
          }
        }
      }
    });
  }

  // ── 跨轨改隶暂罢复置（S 形双细虚线桥）：检测同一真实实体（displayOf）跨行分段且存在空窗的暂罢复置
  {
    const piecesByRealId = new Map();
    for (const item of itemByOrg.values()) {
      const realId = item.org.displayOf ?? item.org.id;
      if (!piecesByRealId.has(realId)) piecesByRealId.set(realId, []);
      for (const span of (item.org.intervals || []).filter((s) => !s.displayOnly)) {
        piecesByRealId.get(realId).push({ item, span });
      }
    }
    for (const pieces of piecesByRealId.values()) {
      if (pieces.length < 2) continue;
      pieces.sort((a, b) => a.span.start - b.span.start);
      for (let i = 1; i < pieces.length; i += 1) {
        const prev = pieces[i - 1], cur = pieces[i];
        if (prev.item === cur.item) continue;
        if (cur.span.start <= prev.span.end + 0.05) continue;
        const px1 = x(prev.span.end), nx0 = x(cur.span.start);
        if (nx0 - px1 <= 3.5) continue;
        drawEndCapBar(linkLayer, px1, prev.item.y, prev.item.y + prev.item.stripe, "abolish");
        drawDisjointBridge(linkLayer, px1, nx0, prev.item.y, prev.item.y + prev.item.stripe, {
          targetY0: cur.item.y,
          targetY1: cur.item.y + cur.item.stripe,
        });
        drawStartDoubleBar(linkLayer, nx0, cur.item.y, cur.item.y + cur.item.stripe, x(cur.span.end) - nx0);
      }
    }
  }

  // ── 双视角像素锁定骨架通道（职事版：在机构名栏下方独立脉线槽绘花青蓝脉线 ⇄ 编制版：在机构名栏下方独立编制行绘古金/浅古金平底阶梯）
  const detailChannel = sideState.detailChannel === "staff" ? "staff" : "duty";
  const dutyLayer = textLayer.append("g").attr("class", "duty-vein-layer");
  if (detailChannel === "duty") {
    for (const item of itemByOrg.values()) {
      const org = item.org;
      if (isUndatedMember(org)) continue;
      const dutyEvents = (org.events || []).filter((ev) => {
        const tags = resolveEventChangeTypes(ev);
        return tags.some((tag) => tag === "duty_expand" || tag === "duty_narrow" || tag === "duty_in" || tag === "duty_out");
      });
      if (!dutyEvents.length) continue;
      // 脉线严格落在名栏下方的独立 `dutyH` 槽中，绝不横穿机构名称与 `+N` 按钮
      const veinY = item.dutyH
        ? item.y + item.h - item.dutyH * 0.48
        : item.y + item.h - 3.5;
      const expandPts = [];
      let narrowX = null;
      for (const ev of dutyEvents) {
        if (!Number.isFinite(ev.moment)) continue;
        const tags = resolveEventChangeTypes(ev);
        if (tags.includes("duty_expand")) expandPts.push({ x: x(ev.moment), y: veinY });
        if (tags.includes("duty_narrow")) narrowX = x(ev.moment);
      }
      const firstSpan = org.intervals.find((s) => !s.displayOnly);
      const lastSpan = [...org.intervals].reverse().find((s) => !s.displayOnly);
      if (!firstSpan || !lastSpan) continue;
      const minSafeX = item.dutyH ? x(firstSpan.start) + 4 : Math.max(x(firstSpan.start) + 4, (labelRightOf.get(org.id) ?? 0) + 28);
      const vx0 = minSafeX;
      const vx1 = narrowX != null ? Math.min(x(lastSpan.end) - 4, narrowX) : x(lastSpan.end) - 4;
      if (vx1 > vx0 + 8) {
        const possibleLeft = (org.existence || []).find((p) => p.state === "possible" && p.start <= firstSpan.start + EPS);
        const continuesRight = lastSpan.end >= CONFIG.endNear && !permanentlyAbolished(model, org);
        const vg = drawDutyVein(dutyLayer, {
          x0: vx0,
          y0: veinY,
          x1: vx1,
          startDashedUntil: possibleLeft ? Math.min(vx1, x(possibleLeft.end)) : null,
          expandPoints: expandPts.filter((pt) => pt.x >= vx0 - 1 && pt.x <= vx1 + 1),
          narrowAtX: narrowX,
          strokeWidth: 1.4,
          idPrefix: "detail",
        });
        if (continuesRight) vg.attr("mask", "url(#detail-right-fade-mask)");
      }
    }
  }

  // ── 编制：编制版为所有含编制机构在名栏下方独立分配 18px 编制行（古金官职 + 浅古金吏额平底阶梯与兼领纵线）
  const staffLayer = textLayer.append("g").attr("class", "staff-layer");
  const rootStaffTarget = detailChannel === "staff" ? (rootSelected || rootStripOrgs[0] || null) : rootSelected;
  const boxesOf = (org) => {
    const item = itemByOrg.get(org.id);
    if (item) {
      const full = rowsY(item.band, item.row0, item.row1);
      const rows = { ...full, y1: Math.min(full.y1, full.y0 + item.h) };
      return {
        spans: org.intervals,
        bottom: rows.y1,
        staffTop: item.staffRows ? (item.staffChannelMode ? rows.y0 + item.stripe + 3 : rows.y1 - item.staffH + 4) : null,
        rows: item.staffRows,
        staffChannelMode: Boolean(item.staffChannelMode),
      };
    }
    const band = laneBand.get(org.id);
    if (band && !band.trunk) return { spans: org.intervals, bottom: band.y + band.h, staffTop: band.staffRows ? band.y + band.staffOff : null, rows: band.staffRows, staffChannelMode: false };
    // 根机构（编制版默认或选中展开）：编制行展开在顶部主带之下
    if (rootStaffTarget === org && rootStaffRows.length) {
      const top = ROOT_STRIP_GEOMETRY.STRIP_TOP + ROOT_STRIP_GEOMETRY.STRIP_H + 4;
      const h = detailChannel === "staff" ? rootStaffRows.length * STAFF_CHANNEL_LINE + 4 : staffHeightOf(rootStaffRows);
      return { spans: org.intervals.filter((span) => !span.displayOnly), bottom: top + h, staffTop: top, rows: rootStaffRows, staffChannelMode: detailChannel === "staff" };
    }
    return null;
  };
  for (const org of model.orgs) {
    if (!(model.staffByOrg.get(org.id) || []).length) continue;
    const box = boxesOf(org);
    if (!box) continue;
    const inBox = (moment) => box.spans.some((span) => span.start - EPS <= moment && moment < span.end - EPS);
    // 编制版专用通道：在机构名栏下方独立 `STAFF_CHANNEL_LINE`（18px）槽位逐行绘古金/浅古金平底阶梯，绝不压盖机构名称或 `+N` 按钮
    if (box.rows && box.staffChannelMode && detailChannel === "staff") {
      const sRows = box.rows.filter((r) => !r.header && r.segments?.length);
      sRows.forEach((sRow, sIdx) => {
        const isClerk = sRow.type === "吏" || /吏|匠|兵|役/.test(sRow.name || "");
        const laneTop = box.staffTop + sIdx * STAFF_CHANNEL_LINE;
        const barBaseY = laneTop + STAFF_CHANNEL_LINE - 2.5;
        const mappedSegs = sRow.segments.flatMap((seg) => box.spans
          .filter((sp) => !sp.displayOnly && seg.end > sp.start + EPS && seg.start < sp.end - EPS)
          .map((sp) => {
            const sx0 = x(Math.max(seg.start, sp.start)) + 3;
            const sx1 = x(Math.min(seg.end, sp.end)) - 3;
            const numQ = typeof seg.quota === "number" ? seg.quota : Number(String(seg.quota ?? "").match(/\d+/)?.[0]);
            const isRenameSeg = (sRow.events || []).some((ev) => Math.abs((ev.moment ?? -999) - seg.start) < 0.65 && resolveEventChangeTypes(ev).includes("staff_rename"));
            return sx1 > sx0 + 2 ? {
              x0: sx0,
              x1: sx1,
              numericQuota: Number.isFinite(numQ) ? numQ : null,
              isRename: isRenameSeg,
              label: `${sRow.name}${seg.displayQuota || ""}`,
            } : null;
          }).filter(Boolean));
        if (mappedSegs.length) {
          const lastSegEnd = Math.max(...sRow.segments.map((s) => s.end));
          const continuesRight = lastSegEnd >= CONFIG.endNear && !(sRow.segments.at(-1)?.endChange && !/^随机构/.test(sRow.segments.at(-1).endChange));
          const sg = drawSteppedStaffBar(staffLayer, mappedSegs, {
            baseY: barBaseY,
            minH: 10,
            maxH: 14.5,
            isClerk,
            hasExplicitStart: Boolean(sRow.segments[0]?.startChange && !/^随机构/.test(sRow.segments[0].startChange)),
            hasExplicitEnd: Boolean(sRow.segments.at(-1)?.endChange && !/^随机构/.test(sRow.segments.at(-1).endChange)),
          });
          if (sg && continuesRight) sg.attr("mask", "url(#detail-right-fade-mask)");
        }
      });
      // 编制变化 C（改为兼领）：兼领连线严格约束在编制槽内，绝不穿刺上方无关机构
      for (const ev of org.events || []) {
        if (!Number.isFinite(ev.moment)) continue;
        const tags = resolveEventChangeTypes(ev);
        if (!tags.includes("staff_concurrent") && !/兼领|兼判|兼管/.test(ev.event || "")) continue;
        const cx = x(ev.moment);
        const span = box.spans.find((s) => !s.displayOnly && s.start <= ev.moment + 0.5 && s.end > ev.moment);
        if (!span) continue;
        drawConcurrentConnector(staffLayer, {
          x: cx,
          fromY: box.staffTop + 2,
          toY: Math.min(box.bottom - 5, box.staffTop + Math.max(10, sRows.length * STAFF_CHANNEL_LINE * 0.55)),
          endX: x(span.end) - 4,
          label: "兼领",
        });
      }
      continue;
    }
    if (box.rows) {
      // 展开的编制行：职位名与员额写在段内，员额变化处段首标 ◆；吏用虚线框。
      // ◆、■ 统一画在本机构各条带之上（相接的后一段条带从接缝起画，否则会盖住接缝上的标记）
      const markLayer = staffLayer.append("g").attr("class", "staff-row staff-marks").attr("data-entity-id", org.id);
      // 遵循定稿规范：编制条保持实底色，不洗白透明度（仅 possible 叠虚线上下边）
      const STAFF_ALPHA = { possible: 1, presumed: 1, weak: 1 };
      let staffMaskCount = 0;
      const styleStaffExistence = (host, cell, row, cx0, cx1, cy, ch) => {
        const parts = (row.existence || []).filter((part) => part.state !== "certain" && x(part.end) > cx0 && x(part.start) < cx1);
        if (!parts.length || measureOnly) return;
        const id = `staff-existence-${org.id}-${staffMaskCount += 1}`;
        const mask = defs.append("mask").attr("id", id).attr("maskUnits", "userSpaceOnUse")
          .attr("x", cx0 - 2).attr("y", cy - 2).attr("width", cx1 - cx0 + 4).attr("height", ch + 4);
        mask.append("rect").attr("x", cx0 - 2).attr("y", cy - 2).attr("width", cx1 - cx0 + 4).attr("height", ch + 4).attr("fill", "#fff");
        for (const part of parts) {
          const level = Math.round(255 * STAFF_ALPHA[part.state]);
          const px0 = Math.max(cx0 - 2, x(part.start)), px1 = Math.min(cx1 + 2, x(part.end));
          mask.append("rect").attr("x", px0).attr("y", cy - 2).attr("width", Math.max(0, px1 - px0)).attr("height", ch + 4)
            .attr("fill", `rgb(${level},${level},${level})`);
          if (part.state !== "possible") continue;
          const dx0 = Math.max(cx0, x(part.start)), dx1 = Math.min(cx1, x(part.end));
          for (const ly of [cy, cy + ch]) {
            host.append("line").attr("class", "staff-existence-dash").attr("x1", dx0).attr("x2", dx1).attr("y1", ly).attr("y2", ly)
              .attr("stroke", COLOR.ink).attr("stroke-width", 0.8).attr("stroke-dasharray", "3 2").style("pointer-events", "none");
          }
        }
        cell.attr("mask", `url(#${id})`);
      };
      box.rows.forEach((row, index) => {
        const top = box.staffTop + index * STAFF_LINE;
        // 分组小标题（官员、吏员）：写在机构各段的起点，不画条带
        if (row.header) {
          for (const span of box.spans) {
            const a = span.start, b = span.end;
            if (!(b > a) || x(b) - x(a) < 2 * NEST_PAD + 20) continue;
            staffLayer.append("text").attr("class", "staff-header").attr("data-entity-id", org.id)
              .attr("x", x(a) + NEST_PAD + 3).attr("y", top + 9.5).attr("font-size", TYPE.note).attr("font-weight", 700)
              .attr("fill", NOTE_INK.staffDate).text(localizeLabel(row.name));
          }
          return;
        }
        for (const segment of row.segments) for (const span of box.spans) {
          // 只标这个官自己的变化：段首“置、复”或员额增减，段尾“罢”，用朱红短竖线加小字；
          // 随机构一同设、罢、复置的不标，色带的起止已经说明。
          const ownStart = segment.startChange && !/^随机构/.test(segment.startChange) ? segment.startChange : null;
          const ownEnd = segment.endChange && !/^随机构/.test(segment.endChange) ? segment.endChange : null;
          const quotaChange = ownStart?.match(/(\S+→\S+员)$/)?.[1] ?? null;
          const startTag = !ownStart ? "" : quotaChange ? "" : /^复置/.test(ownStart) ? "复" : "置";
          const drawStaffMarks = (_row, x0, x1, a, b) => {
            const host = markLayer;
            // 起（置、复）：细竖线顶端一面向右小旗，呼应 ▲ 始置；员额增减：只画细竖线；止（罢）：粗竖杠，呼应机构终止竖杠
            const tick = (tx, moment, text, ids, kind) => {
              const mark = host.append("g").attr("class", "staff-mark").attr("data-mark", kind);
              mark.append("rect").attr("x", tx - 4).attr("y", top - 2).attr("width", 8).attr("height", STAFF_LINE + 1).attr("fill", "transparent");
              if (kind === "end") {
                mark.append("rect").attr("x", tx - 1.6).attr("y", top - 2).attr("width", 3.2).attr("height", STAFF_LINE + 1).attr("fill", ON_BAND.date);
              } else {
                mark.append("line").attr("x1", tx).attr("x2", tx).attr("y1", top - 1).attr("y2", top + STAFF_LINE - 2)
                  .attr("stroke", ON_BAND.date).attr("stroke-width", 1.2);
                if (kind === "start") mark.append("path").attr("d", `M${tx},${top - 2.5} L${tx + 5},${top} L${tx},${top + 2.5} Z`).attr("fill", ON_BAND.date);
              }
              mark.append("title").text(t("evolution.chart.yearNote", { year: Math.floor(moment + EPS), note: localizeLabel(text) }));
              bindEventLink(mark, org.id, ids, moment);
            };
            if (ownStart && Math.abs(a - segment.start) < EPS) {
              tick(x0, segment.start, ownStart, { timepointIds: segment.startTimepointIds || [], relationIds: segment.startRelationIds || [] }, quotaChange ? "quota" : "start");
            }
            if (ownEnd && Math.abs(b - segment.end) < EPS) {
              tick(x1, segment.end, ownEnd, { timepointIds: segment.endTimepointIds || [], relationIds: segment.endRelationIds || [] }, "end");
            }
          };
          const segmentIndex = row.segments.indexOf(segment);
          const geometry = staffSegmentGeometry(segment, span, x, NEST_PAD + 2, 2, {
            joinStart: Math.abs((row.segments[segmentIndex - 1]?.end ?? -Infinity) - segment.start) < EPS,
            joinEnd: Math.abs((row.segments[segmentIndex + 1]?.start ?? Infinity) - segment.end) < EPS });
          if (!geometry) {
            // 段窄得画不下（如咸平六年先后两条复置记载之间只隔几个月），变化标记仍画在它的起止处
            const a = Math.max(segment.start, span.start), b = Math.min(segment.end, span.end);
            if (b > a) {
              const mx = Math.min(x(a) + NEST_PAD + 2, x(span.end) - NEST_PAD - 2);
              drawStaffMarks(staffLayer.append("g").attr("class", "staff-row").attr("data-entity-id", org.id), mx, mx, a, b);
            }
            continue;
          }
          const { start: a, end: b, x0, x1 } = geometry;
          const g = staffLayer.append("g").attr("class", "staff-row").attr("data-entity-id", org.id);
          const name = segment.name ?? row.name;
          g.style("pointer-events", "all")
            .on("click.staff", (event) => event.stopPropagation());
          const isClerkRow = row.type === "吏" || /吏|匠|兵|役/.test(row.name || "");
          const cell = g.append("rect").attr("x", x0).attr("y", top).attr("width", x1 - x0).attr("height", STAFF_LINE - 3)
            .attr("class", `staff-cell${isClerkRow ? " is-clerk" : " is-official"}`);
          if (ownStart && !quotaChange && Math.abs(a - segment.start) < EPS) {
            drawStartDoubleBar(g, x0, top, top + STAFF_LINE - 3, x1 - x0, {
              outerStroke: NORM.startBar,
              innerStroke: isClerkRow ? NORM.staffClerkStroke : NORM.staffOfficialStroke,
            });
          }
          if (ownEnd && Math.abs(b - segment.end) < EPS) {
            drawEndCapBar(g, x1, top, top + STAFF_LINE - 3, "abolish");
          }
          styleStaffExistence(g, cell, row, x0, x1, top, STAFF_LINE - 3);
          const quota = segment.displayQuota ?? (segment.quota == null ? "" : " " + t("evolution.chart.quotaCount", { count: segment.quota }));
          const showEnd = ownEnd && Math.abs(b - segment.end) < EPS;
          const showStart = Math.abs(a - segment.start) < EPS;
          const tagW = (t) => (t ? textWidth(t, 9) + 3 : 0);
          const endW = showEnd ? tagW("罢") + 2 : 0;
          const room = x1 - x0 - 6 - endW;
          const lead = showStart ? startTag : "";
          const trail = showStart && quotaChange ? ` ${quotaChange}` : "";
          const body = trail ? name : `${name}${quota}`;
          // 依次退让：全称加员额 → 只写官名 → 只留变化小字 → 不写
          let text = [body, name, quota.trim()].find((t) => t && tagW(lead) + textWidth(t, 11) + (trail ? tagW(trail) : 0) <= room) ?? "";
          if (!text && row.summary) {   // 合并行写不下就截断加“…”，全文见悬停
            for (let n = name.length - 1; n > 1 && !text; n -= 1) if (tagW(lead) + textWidth(`${name.slice(0, n)}…`, 11) <= room) text = `${name.slice(0, n)}…`;
          }
          const label = g.append("text").attr("class", "staff-text").attr("x", x0 + 3).attr("y", top + 9.5).attr("font-size", 11);
          const fullText = `${name}${quota}`;
          let expandedLabel = null;
          const closeLabel = () => {
            expandedLabel?.remove(); expandedLabel = null;
            label.style("visibility", null);
          };
          const revealLabel = () => {
            // 编制格保留当前行位；机构高亮由统一的指针处理负责。
            pauseHoverReorder(org.id);
            if (text === fullText || expandedLabel) return;
            hideTooltip();
            // 只展开这一行的文字，不改变表示年代的原始编制条带。
            const maxWidth = Math.max(20, width - right - plotLeft - 6);
            const lines = [];
            let line = "";
            for (const char of fullText) {
              if (line && textWidth(line + char, 11) > maxWidth - 6) { lines.push(line); line = ""; }
              line += char;
            }
            if (line) lines.push(line);
            const revealWidth = Math.min(maxWidth, Math.max(...lines.map(value => textWidth(value, 11))) + 6);
            const left = Math.max(plotLeft, Math.min(x0, width - right - revealWidth));
            const revealTop = Math.max(TOP_TRIM, Math.min(top - 1, axisY - lines.length * STAFF_LINE));
            expandedLabel = root.append("g").attr("class", "overlay-layer staff-inline-reveal").style("pointer-events", "none");
            const local = g.node().getCTM(), parent = root.node().getCTM();
            if (local && parent) {
              const matrix = parent.inverse().multiply(local);
              expandedLabel.attr("transform", `matrix(${matrix.a} ${matrix.b} ${matrix.c} ${matrix.d} ${matrix.e} ${matrix.f})`);
            }
            label.style("visibility", "hidden");
            expandedLabel.append("rect").attr("x", left).attr("y", revealTop)
              .attr("width", revealWidth).attr("height", lines.length * STAFF_LINE)
              .attr("fill", "#fffefb");
            const full = expandedLabel.append("text").attr("class", "staff-text").attr("font-size", 11);
            lines.forEach((line, index) => full.append("tspan").attr("x", left + 3)
              .attr("y", revealTop + 10.5 + index * STAFF_LINE).text(line));
          };
          hoverDetails.set(g.node(), { enter: revealLabel, leave: closeLabel });

          // 编制变化：段首“置、复”或员额增减写在官名前后，段尾写“罢”，都用朱红小字
          const fits = (t) => tagW(t) <= room;
          const showLead = lead && fits(lead);
          if (showLead) label.append("tspan").attr("font-size", 9).attr("font-weight", 700).attr("fill", ON_BAND.date).text(lead);
          if (text) label.append("tspan").attr("dx", showLead ? 3 : 0).text(text);
          if (trail && tagW(lead) + textWidth(text, 11) + tagW(trail) <= room) {
            label.append("tspan").attr("font-size", 9).attr("font-weight", 700).attr("fill", ON_BAND.date).text(trail);
          }
          const endInside = showEnd && x1 - x0 > tagW("罢") + 6;
          if (endInside) {
            g.append("text").attr("class", "staff-end-tag").attr("x", x1 - 3).attr("y", top + 9.5).attr("text-anchor", "end")
              .attr("font-size", 9).attr("font-weight", 700).attr("fill", ON_BAND.date).text("罢");
          }
          // 格子太窄写不下的“置、复、罢”：挪到格子外本行空着的地方，起写在格前、罢写在格后；
          // 一边放不下就和另一个并写到另一边（如“复 罢”），都放不下只留竖线，悬停看详情
          const missStart = showStart && lead && !showLead ? lead : "";
          const missEnd = showEnd && !endInside ? "罢" : "";
          if (missStart || missEnd) {
            const prevSeg = row.segments[segmentIndex - 1], nextSeg = row.segments[segmentIndex + 1];
            const leftRoom = (x0 - 4) - Math.max(x(span.start) + NEST_PAD, prevSeg ? x(prevSeg.end) + 4 : -Infinity);
            const rightRoom = Math.min(x(span.end) - NEST_PAD, nextSeg ? x(nextSeg.start) - 4 : Infinity) - (x1 + 4);
            const put = (t, side) => g.append("text").attr("class", "staff-end-tag").attr("x", side === "left" ? x0 - 4 : x1 + 4)
              .attr("y", top + 9.5).attr("text-anchor", side === "left" ? "end" : "start")
              .attr("font-size", 9).attr("font-weight", 700).attr("fill", ON_BAND.date).text(t);
            const both = [missStart, missEnd].filter(Boolean).join(" ");
            const startOk = missStart && tagW(missStart) <= leftRoom, endOk = missEnd && tagW(missEnd) <= rightRoom;
            if ((!missStart || startOk) && (!missEnd || endOk)) {
              if (missStart) put(missStart, "left");
              if (missEnd) put(missEnd, "right");
            } else if (tagW(both) <= rightRoom) put(both, "right");
            else if (tagW(both) <= leftRoom) put(both, "left");
            else if (startOk) put(missStart, "left");
            else if (endOk) put(missEnd, "right");
          }
          // 这个官自己的变化：段首、段尾画朱红短竖线，悬停看是什么变化
          drawStaffMarks(g, x0, x1, a, b);
        }
      });
      markLayer.raise();
      continue;
    }
    // 未分配独立编制行时不再强塞压盖机构名栏（编制版已由 layout.js 为全部含编制机构分配独立编制行）
    continue;
  }

  // 彻底废置的机构，末端画规范齐高朱红竖杠（#9e3b28 2.25px）
  for (const item of itemByOrg.values()) {
    if (isUndatedMember(item.org) || !item.band.virtualNodeId || !permanentlyAbolished(model, item.org)) continue;
    const end = x(Math.max(...item.org.intervals.map((span) => span.end)));
    const endBarG = itemLayer.append("g").attr("class", "abolish-end-wrap");
    drawEndCapBar(endBarG, end, item.y, item.y + item.stripe, "abolish");
    endBarG.append("title").text(t("evolution.chart.abolished", { org: item.org.title }));
  }

  // 内部合并跨行框
  for (const [targetId, entries] of absorbs) {
    const target = itemByOrg.get(targetId);
    const band = target?.band;
    if (!band?.lanes.length) continue;
    for (const moment of [...new Set(entries.map((entry) => entry.moment))]) {
      const incoming = entries.filter((entry) => entry.moment === moment);
      const row0 = Math.min(target.row0, ...incoming.map((entry) => entry.row0));
      const row1 = Math.max(target.row1, ...incoming.map((entry) => entry.row1));
      const sources = band.items.filter((item) => item.row0 >= row0 && item.row1 <= row1
        && item.org.intervals.some((span) => span.start < moment && span.end >= moment - EPS));
      const result = target.org.intervals.find((span) => span.start <= moment + EPS && span.end > moment + EPS);
      if (sources.length !== 2 || !result) continue;
      sources.sort((a, b) => a.y - b.y);
      const join = x(moment), end = x(result.end);
      const top = sources[0].y, bottom = sources[1].y + sources[1].h;
      const center = (top + bottom) / 2;
      itemLayer.append("rect").attr("class", "band merge-result-surface")
        .datum({ org: target.org, band, item: target })
        .attr("x", join - .3).attr("y", top).attr("width", end - join + .3).attr("height", bottom - top)
        .attr("fill", "transparent")
        .attr("stroke", NORM.subStroke).attr("stroke-width", 1.15);
      // 结果机构此前已在的（修造案、衣粮案），名称原只写在它原来那一行的开头：在跨两行的方框里再写一次
      const resultFit = result.start < moment - EPS ? fitItemLabel(target, target.org.title, end - join - 16, bottom - top - 2) : null;
      if (resultFit) appendLabel(textLayer, { x: join + 12, cy: center, fit: resultFit });
    }
  }

  const externalLayer = root.append("g").attr("class", "external-endpoint-layer overlay-layer");
  const showDestinations = id => {
    externalLayer.selectAll('*').remove();
    if (id == null) return;
    const item = itemByOrg.get(Number(id));
    if (!item) return;
    const records = (model.externalEndpointGroups?.get(Number(id)) || []).filter(record => record.direction === 'outgoing');
    let destinationOffset = 0;
    for (const record of records) {
      // 终止点与机构终止竖杠使用同一纪年，不能取最长段或视窗裁边。
      const end = Math.max(...item.org.intervals.map(span => span.end));
      if (!Number.isFinite(end) || end < shownRange[0] || end > shownRange[1]) continue;
      const px = x(end) + 8;
      // 年份轴右侧至详情栏之间的留白同样可用；文字绝不向左压回条带。
      const room = width - px - 4;
      if (room < 18) continue;
      const prefix = t("evolution.chart.destination");
      const fullLabel = `→ ${record.externalTitle}`;
      // 按实际屏幕缩放控制字号，完整保留名称，空间不足只换行。
      const screenScale = Math.abs(root.node().getScreenCTM()?.a || 1);
      const font = Math.min(10, 14 / screenScale);
      const lineHeight = font * 1.5;
      const lines = [];
      let line = '';
      for (const char of fullLabel) {
        if (line && textWidth(line + char, font) > room) { lines.push(line); line = ''; }
        line += char;
      }
      if (line) lines.push(line);
      const labelWidth = Math.max(...lines.map(line => textWidth(line, font)));
      const py = item.y + rowShift(item.y) + item.stripe / 2 + font * .36 + destinationOffset;
      const labelHeight = lines.length * lineHeight;
      destinationOffset += labelHeight + 5;
      const group = externalLayer.append('g').attr('class', 'external-endpoint-badge')
        .attr('data-entity-id', item.org.id).attr('data-relation-id', record.id)
        .attr('data-external-id', record.externalId).attr('role', 'button').attr('tabindex', 0)
        .attr('aria-label', t("evolution.chart.sourceAria", { org: item.org.title, destination: fullLabel }));
      group.append('rect').attr('class', 'destination-paper')
        .attr('x', px - 2).attr('y', py - font).attr('width', labelWidth + 4).attr('height', labelHeight + 2);
      const text = group.append('text').attr('x', px).attr('y', py).attr('font-size', font)
        .attr('fill', COLOR.ink).style('font-family', LEVEL_FONT_FAMILY);
      lines.forEach((line, index) => text.append('tspan').attr('x', px).attr('dy', index ? lineHeight : 0).text(line));
      const evidence = record.evidence || record.relation;
      const quotes = evidence.citations || record.relation.citations || [];
      const quotation = evidence.quotation || record.relation.quotation || quotes.map(q => q.quotation).filter(Boolean).join('\n');
      const html = `<h3>${escapeHtml(record.sourceTitle)} → ${escapeHtml(record.targetTitle)}</h3>`
        + `<div>${escapeHtml(prefix + record.externalTitle)}</div>`
        + `<div>${t("evolution.chart.sourceDate")}${escapeHtml(record.relation.sourceTime?.raw_time || record.relation.time || t("evolution.detail.unrecorded"))}</div>`
        + `<div>${t("evolution.chart.targetDate")}${escapeHtml(record.relation.targetTime?.raw_time || t("evolution.detail.unrecorded"))}</div>`
        + `<blockquote>${escapeHtml(quotation || t("evolution.chart.quotePending"))}</blockquote>`
        + quotes.map(q => `<div class="muted">${escapeHtml(q.citation || '')}</div>`).join('')
        + `<div class="hint">${t("evolution.chart.openRelation")}</div>`;
      hoverDetails.set(group.node(), {
        enter: event => showTooltip(event, html, 'destination'),
        move: event => showTooltip(event, html, 'destination'),
        leave: hideTooltip,
      });
      const activate = event => {
        event.stopPropagation(); event.preventDefault(); hideTooltip();
        if (EMBED) window.parent.postMessage({ type: 'evolution:external-relation', id: record.id,
          source: record.source, target: record.target }, window.location.origin);
        else openDrawer(model, item.org);
      };
      group.on('click', activate).on('keydown', event => { if (event.key === 'Enter' || event.key === ' ') activate(event); });
    }
    externalLayer.raise();
  };

  return { trunk, titleSpans, familyBottom, familyPath, openAtRoot, bandFill, drawBandTitle, labelRightOf, labelMidOf, linkTargets, jointCount, JOINT_TOOTH, jointTeeth, jointShape, headNotch, drawnHeight, sprouts, mergeOut, absorbs, laneMergeResults, laneMergeCut, memberCenter, rowsY, memberFill, depthOf, enclosingSpan, externalLayer, showDestinations };
}


export function renderOverlaysAndHover({ measureOnly, model, focusKeep, shownStart, undatedList, rootHistoryOrgs, shownRange, viewWidth, zoomedStart, plotLeft, right, ROOT_X, linearScale, width, x, invert, available, warp, zoomed, viewLeft, summaryRows, footerGap, HISTORY_H, phaseTop, headerPhases, rootStripOrgs, phasesInStrip, phaseH, rootSelected, rootStaffRows, ROOT_STRIP_BASE, stripH, ROOT_STRIP_H, NOTES_BELOW, ROOT_STRIP_GEOMETRY, bands, itemByOrg, laneBand, layoutBottom, listCells, font, rowH, left, rightEdge, listHeight, bottom, TOP_TRIM, axisY, height, defs, phaseGradient, hatch, chartFrame, root, hoverDetails, gridLayer, branchLayer, bandLayer, itemLayer, linkLayer, textLayer, overlay, phaseTooltipOf, trunk, titleSpans, familyBottom, familyPath, openAtRoot, bandFill, drawBandTitle, labelRightOf, labelMidOf, linkTargets, jointCount, JOINT_TOOTH, jointTeeth, jointShape, headNotch, drawnHeight, sprouts, mergeOut, absorbs, laneMergeResults, laneMergeCut, memberCenter, rowsY, memberFill, depthOf, enclosingSpan, externalLayer, showDestinations }) {
  const {
    START, END, config: CONFIG, PHASES, COLLECTIVE_ALIASES, HISTORY,
    EMBED, EMBED_AXIS, EMBED_SCALE, SHOW_STAFF, TIME_ZOOM,
    CTX_ROW, ALL_ROW_EXTRA, CTX_COLLAPSED, CTX_SUMMARY_AT,
    directState, sideState, viewRange, zoom, lastModel,
  } = runtime;
  const {
    tagByOrg, selectOrg, clearSelection, draw, applyZoom, resetZoom,
    setViewRange, drawStaffToggle, applySideFocus, focusOrg, notifyDirectViewState,
  } = runtime.actions;
  // ── 分合关系收集
  const placeOf = (orgId) => {
    const item = itemByOrg.get(orgId);
    // 并入灰带的机构（含整条不画的主带）：连线停在灰带上缘
    if (CTX_COLLAPSED.has(orgId) && CTX_SUMMARY_AT) {
      // 落到灰带里该机构名签所在的那一行
      const { band: host, summary } = CTX_SUMMARY_AT;
      const { top, laneH } = ctxSummaryBox(host, summary);
      const label = summary.labels.find((entry) => entry.org.id === orgId);
      const y = label ? top + CTX_SUMMARY_HEAD + label.lane * laneH + laneH / 2 - 1 : top;
      return { y, h: 0, top: host.y, bottom: host.y + host.h };
    }
    if (item) return { y: item.y + item.h / 2, h: item.h, top: item.band.y, bottom: item.band.y + item.band.h };
    const band = laneBand.get(orgId);
    if (band) return { y: band.y + band.titleH / 2, h: band.titleH * 0.6, top: band.y, bottom: band.y + band.h };
    return null;
  };
  const aliasIds = (title) => (COLLECTIVE_ALIASES[title] || []).map((alias) => model.orgByTitle.get(alias)?.id).filter(Boolean);
  const drawn = new Set();
  const farLinks = [];
  const isKnown = (id) => itemByOrg.has(id) || laneBand.has(id);
  for (const link of model.links) {
    const sources = isKnown(link.source) ? [link.source] : aliasIds(link.sourceTitle);
    const targets = isKnown(link.target) ? [link.target] : aliasIds(link.targetTitle);
    for (const source of sources) for (const target of targets) {
      const a = placeOf(source);
      const b = placeOf(target);
      if (!a || !b || source === target) continue;
      const sameRow = Math.abs(a.y - b.y) < 0.5;
      const key = `${source}:${target}:${link.moment.toFixed(4)}`;
      if (drawn.has(key)) continue;
      drawn.add(key);
      const mx = x(link.moment);
      const bandA = itemByOrg.get(source)?.band || laneBand.get(source);
      const bandB = itemByOrg.get(target)?.band || laneBand.get(target);
      if (bandA?.trunk || bandB?.trunk) continue;
      if (bandA === bandB && (laneBand.has(source) || laneBand.has(target))) continue; // 同一色带内换名，不是分合
      if (bandA === bandB && bandA?.lanes.length) continue; // 主带内的分合由方框表达，不另画线
      farLinks.push({ source, target, x: mx, y0: a.y, y1: b.y, h0: a.h, h1: b.h, moment: link.moment, inferredTime: Boolean(link.inferredTime), sameRow,
        d: `M${mx},${a.y} V${b.y}`,
        title: `${link.time}：${link.sourceTitle} → ${link.targetTitle}` });
    }
  }

  // ▲ 机构变化；◆ 编制变化（颜色取编制的金褐色）
  // 写不全（截成“…”）的注记：悬停时原处改写全文，与悬停补名同一画法（原字体、原颜色，字外一圈纸色描边，不加底框），
  // 截断的原字暂时透明，移开即复原；data-full 记着全文
  const bindFullTextReveal = () => {
    root.selectAll("text[data-full]").style("pointer-events", "all").each(function () {
      const node = this;
      const reveal = () => {
        const full = node.getAttribute("data-full");
        if (!full || node.__reveal) return;
        const local = node.getCTM(), parent = root.node().getCTM();
        if (!local || !parent) return;
        const matrix = parent.inverse().multiply(local);
        const g = root.append("g").attr("class", "overlay-layer full-text-reveal").style("pointer-events", "none")
          .attr("transform", `matrix(${matrix.a} ${matrix.b} ${matrix.c} ${matrix.d} ${matrix.e} ${matrix.f})`);
        const copy = node.cloneNode(false);
        copy.removeAttribute("data-full");
        g.node().appendChild(copy);
        // 原注记的分段着色（年份一色、文字一色）照搬：首段照旧，其余合成一段写全文
        const spans = [...node.querySelectorAll("tspan")];
        const year = /^(\d+ )/.exec(full);
        if (spans.length >= 2 && year) {
          for (const [index, text] of [year[1], full.slice(year[1].length)].entries()) {
            const tspan = spans[index].cloneNode(false);
            tspan.textContent = text;
            copy.appendChild(tspan);
          }
        } else copy.textContent = full;
        d3.select(copy).style("pointer-events", "none").style("opacity", null).style("paint-order", "stroke").style("stroke", "rgba(245, 243, 236, 0.95)")
          .style("stroke-width", "3px").style("stroke-linejoin", "round");
        // 原字只设透明（仍接收鼠标），否则一藏起就触发移开
        node.style.opacity = "0";
        node.__reveal = g;
      };
      const close = () => { node.__reveal?.remove(); node.__reveal = null; node.style.opacity = ""; };
      if (node.closest('[data-entity-id]')) hoverDetails.set(node, { enter: reveal, leave: close });
      else d3.select(node).on("mouseenter.full", reveal).on("mouseleave.full", close);
    });
  };
  // 统一规范微标：○ 始置、◎ 复置、■ 废止、□ 改置、◐ 改名、▼ 并入/合并、▲ 分拆、▶ 改隶、◇ 编制/职事
  const drawNoteMark = (px, mid, kind, note, orgId) => {
    const g = textLayer.append("g").attr("class", "event-note-mark").attr("data-kind", kind).attr("data-staff", kind === "staff" || kind === "staffEnd" ? "true" : "false");
    drawNormEventGlyph(g, kind, px, mid, {
      color: kind === "staff" || kind === "staffEnd" ? NOTE_INK.staffDate : NORM.accent,
    });
    if (orgId != null) g.attr("data-entity-id", orgId);
    bindEventLink(g, orgId, noteEvidence(note), note.moment);
    return g;
  };

  const topNotes = [];
  // ── 关键变化注记
  for (const band of bands) {
    const notes = [];
    for (const org of band.lanes) {
      for (const event of org.events) {
        if (!KEY_TYPES.has(event.type) || event.event.startsWith("所属")) continue;
        notes.push({ moment: event.moment, text: event.event, event });
      }
    }
    if (band.lanes.length && !band.trunk) {
      for (const link of model.links) {
        const target = itemByOrg.get(link.target);
        const source = itemByOrg.get(link.source);
        if (target?.band === band && source?.band === band && link.kind === "merge") notes.push({ moment: link.moment, text: "并案", linkKind: link.kind, linkId: link.id });
      }
      // 带内新设的成员：不是由带内已有机构分合而来的，注其设立
      const memberIds = new Set([...band.lanes, ...band.items.map((item) => item.org)].map((org) => org.id));
      for (const item of band.items) {
        for (const span of item.org.intervals) {
          if (model.links.some((link) => link.target === item.org.id && Math.abs(link.moment - span.start) < 0.05)) continue;
          if (item.org.intervals.some((other) => Math.abs(other.end - span.start) < 0.05)) continue;
          if (band.items.some((other) => other.org !== item.org && other.org.intervals.some((o) => Math.abs(o.end - span.start) < 0.05)
            && model.links.some((link) => link.source === other.org.id && link.target === item.org.id))) continue;
          if (isUndatedMember(item.org) || memberIds.size === 0) continue;
          const note = foundingNote(item.org, span);
          if (note) notes.push(note);
        }
      }
    }
    if (SHOW_STAFF) {
      for (const org of [...band.lanes, ...band.items.filter((item) => !item.notes).map((item) => item.org)]) notes.push(...staffNotes(model, org));
    }
    if (band.trunk) { topNotes.push(...notes); continue; }
    const rowTaken = new Map();
    for (const item of band.items) {
      const ordered = [...(item.notes || [])].sort((a, b) => Number(Boolean(a.staff)) - Number(Boolean(b.staff)) || a.moment - b.moment);
      for (const note of ordered) {
        const px = x(note.moment);
        const noteRow = item.noteRow ?? item.row0;
        const ty = band.rowsTop + band.rowOff[noteRow] + 0.8 + band.rowH[noteRow] - (ROW - STRIPE) + 10;
        const mid = ty - TYPE.note * 0.36;
        const w = textWidth(`${noteYearText(note)} ${note.text}`, TYPE.note) + 10;
        const [left, right] = note.end ? [px - w, px] : [px, px + w];
        const taken = rowTaken.get(noteRow) || [];
        // 注记字不超出本机构色带（连同前后相接的各段）；放不下只留 ▲，原文见悬停
        let tooWide = false;
        if (band.existenceOnly) {
          const span = item.org.intervals.find((entry) => note.moment >= entry.start - 0.05 && note.moment <= entry.end + 0.05);
          let a = span?.start ?? note.moment, b = span?.end ?? note.moment;
          for (let changed = true; changed;) {
            changed = false;
            for (const entry of item.org.intervals) {
              if (Math.abs(entry.end - a) < 0.05 && entry.start < a) { a = entry.start; changed = true; }
              if (Math.abs(entry.start - b) < 0.05 && entry.end > b) { b = entry.end; changed = true; }
            }
          }
          tooWide = note.end ? px - w < x(a) - 2 : px + w > x(b) + 2;
        }
        if (tooWide || taken.some(([a, b]) => left < b + 4 && right > a - 4)) {
          // 注记画时就记下属于哪个机构（▲ 常落在前后两段的分界上，按位置认会认错）
          if (band.existenceOnly && note.onset && !tooWide) drawNoteMark(px, mid, noteKind(note), note, item.org.id).append("title").text(`${item.org.title}：${note.event?.time ?? Math.floor(note.moment + EPS)} ${note.text}`);
          continue;
        }
        taken.push([left, right]);
        rowTaken.set(noteRow, taken);
        drawNoteMark(px, mid, noteKind(note), note, item.org.id);
        // 撤销的注记写在 ▲ 左侧、右对齐，留在色带正下方
        const t = textLayer.append("text").attr("class", "annotation").attr("data-entity-id", item.org.id).attr("x", note.end ? px - 5 : px + 5).attr("y", ty).attr("font-size", TYPE.note)
          .attr("text-anchor", note.end ? "end" : "start");
        t.append("tspan").attr("fill", note.staff ? NOTE_INK.staffDate : NOTE_INK.selfDate).text(`${noteYearText(note)} `);
        t.append("tspan").attr("fill", note.staff ? NOTE_INK.staff : NOTE_INK.self).text(localizeLabel(note.text));
        if (note.full && note.full !== note.text) t.attr("data-full", `${noteYearText(note)} ${note.full}`);
      }
    }
    const taken = [];
    const seen = new Set();
    const bulges = band.trunk ? band.items.flatMap((item) => item.org.intervals.map((span) => [x(span.start), x(span.end)])) : [];
    const bulgeLeft = bulges.length ? Math.min(...bulges.map(([a]) => a)) : Infinity;
    const bulgeRight = bulges.length ? Math.max(...bulges.map(([, b]) => b)) : -Infinity;
    // ▲ 机构变化先占位，◆ 编制变化填在余下的空处
    for (const note of notes.sort((a, b) => Number(Boolean(a.staff)) - Number(Boolean(b.staff)) || a.moment - b.moment)) {
      if (band.trunk && note.moment >= Math.floor(CONFIG.endMoment)) continue; // final transfer gets its own end-aligned caption
      const year = noteYearText(note);
      if (seen.has(`${Boolean(note.staff)}${year}`)) continue;
      // 写不下全文时取首个分句，仍过长才截断；全文见悬停
      const clause = note.text.split(/[，；、（(]/)[0] || note.text;
      const text = note.text.length <= 10 ? note.text : clause.length <= 10 ? clause : `${clause.slice(0, 9)}…`;
      const px = x(note.moment);
      const w = textWidth(year, TYPE.note) + textWidth(text, TYPE.note) + 12;
      const alignEnd = note.end || px + w > x(CONFIG.endMoment) - 4;
      const left = alignEnd ? px - w : px;
      const underBulge = band.trunk && left < bulgeRight + 4 && left + w > bulgeLeft - 4;
      const noteTop = band.trunk && !underBulge ? band.y + band.titleH + band.stripH + 1 : band.noteTop;
      if (taken.some(([a, b, top]) => top === noteTop && left < b + 6 && left + w > a - 6)) continue;
      taken.push([left, left + w, noteTop]);
      seen.add(`${Boolean(note.staff)}${year}`);
      // ▲ 与年份同一行、上下居中：▲ 顶点正对该年份时刻，文字紧接其右
      const ty = noteTop + 11;
      const mid = ty - TYPE.note * 0.36;
      drawNoteMark(px, mid, noteKind(note), note, band.lanes[0]?.id);
      const t = textLayer.append("text").attr("class", "annotation").attr("x", alignEnd ? left : px + 5).attr("y", ty).attr("font-size", TYPE.note)
        .attr("data-px", px);
      t.append("tspan").attr("fill", note.staff ? NOTE_INK.staffDate : NOTE_INK.selfDate).text(`${year} `);
      t.append("tspan").attr("fill", note.staff ? NOTE_INK.staff : NOTE_INK.self).text(text);
      if (text !== note.text) t.attr("data-full", `${year} ${note.text}`);
    }
  }

  // ── 改隶他司
  const exits = [];
  for (const band of bands) {
    const orgs = [...band.lanes, ...band.items.map((item) => item.org)];
    for (const org of orgs) for (const interval of org.intervals) {
      if (interval.exit?.kind !== "移出" || !interval.exit.to.length) continue;
      // 去向在图内的不写（有连线或同行承接）；中途改隶拆出的分身例外：本机构已另起一行，去向要写明
      if (!org.displayOf && interval.exit.to.every((to) => itemByOrg.has(to.id) || laneBand.has(to.id))) continue;
      exits.push({ band, org, interval, dest: exitText(interval.exit) });
    }
  }
  const AT_REFORM = CONFIG.endNear;
  for (const entry of exits.filter((item) => item.interval.end >= AT_REFORM)) {
    const from = placeOf(entry.org.id);
    if (!from) continue;
    textLayer.append("text").attr("class", "band-label exit-inside").attr("data-entity-id", entry.org.id).attr("x", x(entry.interval.end) - 6).attr("y", from.y + 12 * 0.36)
      // 浅底虚线框（未载）上用深色字
      .attr("text-anchor", "end").attr("font-size", 10).style("fill", isUndatedMember(entry.org) ? COLOR.ink : ON_BAND.dest).text(entry.dest.replace(/^改隶/, "→ "));
  }
  // 中途改隶的下级：细带平头截止，去向就写在本行截止处之后（此后本行空着），不再拉线穿过其他细带
  const inlineExit = (entry) => {
    const item = itemByOrg.get(entry.org.id);
    if (!item) return false;
    const px = x(entry.interval.end);
    // 本行之后的色带：同行的其他机构，以及本机构自己的后续各段（撤后复置的后段与去向注不能相叠）
    const nextStart = Math.min(x(CONFIG.endMoment) - 4, ...[...itemByOrg.values()]
      .filter((other) => other.band === item.band && other.row0 <= item.row1 && other.row1 >= item.row0)
      .flatMap((other) => other.org.intervals.map((interval) => x(interval.start)))
      .filter((start) => start > px + 1));
    const text = `→ ${entry.dest.replace(/^改隶/, "改隶")}`;
    const room = nextStart - px - 8;
    if (room < textWidth("→ 改隶", 10) + 20) {
      // 截止处之后写不下（贴近图右端）：写进色带末端内侧、右对齐
      const inside = `→ ${entry.dest.replace(/^改隶/, "")}`;
      const x0 = x(entry.interval.start);
      if (px - x0 < textWidth(inside, 10) + 12) return false;
      textLayer.append("text").attr("class", "band-label exit-inside").attr("data-entity-id", entry.org.id).attr("x", px - 6).attr("y", item.y + item.stripe / 2 + 10 * 0.36)
        .attr("text-anchor", "end").attr("font-size", 10).style("fill", ON_BAND.dest).text(inside);
      return true;
    }
    const fit = textWidth(text, 10) <= room ? text : `${text.slice(0, Math.max(3, Math.floor(room / 10) - 1))}…`;
    const fullExit = fit === text ? null : text;
    const y = item.y + item.stripe / 2 + 10 * 0.36;
    textLayer.append("text").attr("class", "band-label").attr("data-entity-id", entry.org.id).attr("x", px + 4).attr("y", y).attr("font-size", 10)
      .style("fill", "#866d6d").attr("data-full", fullExit).text(fit);
    return true;
  };
  for (const entry of exits) {
    if (entry.interval.end < AT_REFORM) inlineExit(entry);
  }
  // 已核对案例保持阶段标记；通用机构的根变化按真实日期标出，不依赖模型分期。
  const topLayer = root.append("g").attr("class", "top-event-notes");
  const boundaries = rootEventMarkers({ phases: PHASES, notes: topNotes, start: START, end: END,
    endMoment: CONFIG.endMoment, endText: CONFIG.endNote.text, configured: CONFIG.hasConfiguredPhases })
    // 显示截止不是历史事件；与最后一个真实事件挤在同一图标宽度时，
    // 保留真实事件和原年份坐标，截止范围仍由时间轴右端表达。
    .filter((marker, index, all) => CONFIG.hasConfiguredPhases || !marker.terminal || marker.notes.length
      || index === 0 || x(marker.moment) - x(all[index - 1].moment) >= 10);
  let lastTopCaptionRight = -Infinity;
  for (const [eventIndex, boundary] of boundaries.entries()) {
    const moment = boundary.moment;
    const px = x(moment);
    // 有主带时注记排在主带下方
    const py = rootStripOrgs.length ? ROOT_STRIP_GEOMETRY.STRIP_TOP + ROOT_STRIP_GEOMETRY.STRIP_H + staffHeightOf(rootStaffRows) + 8 : phaseTop + phaseH + 12;
    const nextMoment = boundaries[eventIndex + 1]?.moment ?? END;
    const notes = boundary.notes;
    const unique = [...new Map(notes.map((note) => [`${note.moment}:${note.text}`, note])).values()];
    // 原文只给年代区间时写整个区间，不把区间终点当作确切年份
    const yearText = boundary.notes?.length ? noteYearText(boundary.notes[0]) : String(Math.floor(moment + EPS));
    const heading = t("evolution.chart.boundary", { year: yearText, event: localizeLabel(boundary.text) });
    const html = `<h3>${escapeHtml(heading)}</h3>${unique.map((note) =>
      `<p>${escapeHtml(note.event?.time || `${Math.floor(note.moment + EPS)}年`)}：${escapeHtml(localizeLabel(note.text))}</p>${(note.event?.quotes || []).map((quote) =>
        `<blockquote>${escapeHtml(quote.quotation || "")}</blockquote><p>${escapeHtml(quote.citation || "")}</p>`).join("")}`).join("")}`;
    // 悬停只给简要：每条记载一行（时间、事由），引文只摘一句、出处一行；全文点开后在侧栏看
    const clip = (text, n) => { const chars = Array.from(String(text || "").replace(/\s+/g, "")); return chars.length > n ? `${chars.slice(0, n).join("")}…` : chars.join(""); };
    const hoverHtml = `<h3>${escapeHtml(heading)}</h3>${unique.slice(0, 4).map((note) => {
      const quote = (note.event?.quotes || [])[0];
      return `<div class="tip-note"><span class="muted">${escapeHtml(note.event?.time || `${Math.floor(note.moment + EPS)}年`)}</span> ${escapeHtml(localizeLabel(note.text))}</div>`
        + (quote?.quotation ? `<blockquote>${escapeHtml(clip(quote.quotation, 48))}</blockquote>` : "")
        + (quote?.citation ? `<div class="tip-cite">${escapeHtml(clip(quote.citation, 30))}</div>` : "");
    }).join("")}${unique.length > 4 ? `<div class="muted">${t("evolution.chart.more", { count: unique.length - 4 })}</div>` : ""}<div class="hint">${t("evolution.chart.openAllEvidence")}</div>`;
    const open = () => {
      hideTooltip();
      document.getElementById("drawer-body").innerHTML = html;
      document.getElementById("drawer").hidden = false;
    };
    const icon = topLayer.append("g").attr("transform", `translate(${px},${py})`)
      .attr("role", "button").attr("tabindex", 0).attr("aria-label", `${heading}：${unique.map((note) => note.text).join("；")}`)
      .style("cursor", "pointer").on("mouseenter", (event) => showTooltip(event, hoverHtml)).on("mouseleave", hideTooltip)
      .on("click", open).on("keydown", (event) => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); open(); } });
    const staff = false;
    const primaryType = unique[0]?.event?.type;
    const topGlyphKind = EVENT_TYPE_ICON[primaryType] || (boundary.terminal ? "abolish" : "establish");
    icon.append("rect").attr("x", -5).attr("y", -5).attr("width", 10).attr("height", 10).attr("fill", "transparent");
    drawNormEventGlyph(icon, topGlyphKind, 0, 0, { color: staff ? NOTE_INK.staffDate : NORM.accent });
    const terminal = boundary.terminal;
    const caption = `${yearText} ${boundary.text}`;
    const rightRoom = x(nextMoment) - px - 16;
    const leftRoom = Math.min(160, px - lastTopCaptionRight - 16);
    // 右边写不全而左边写得下（或左边更宽）时写在左边，免得贴近图右端的注记被截成“1155…”
    const fullWidth = textWidth(caption, 10);
    const labelOnLeft = terminal || (rightRoom < fullWidth && (leftRoom >= fullWidth || leftRoom > rightRoom) && leftRoom >= 30);
    const room = labelOnLeft ? (CONFIG.hasConfiguredPhases && terminal ? 160 : leftRoom) : rightRoom;
    if (room >= 30) {
      let label = caption;
      while (label.length > 1 && textWidth(label + (label === caption ? "" : "…"), 10) > room) label = label.slice(0, -1);
      const shownLabel = label === caption ? label : `${label}…`;
      icon.append("text").attr("data-full", shownLabel === caption ? null : caption).attr("x", labelOnLeft ? -8 : 8).attr("text-anchor", labelOnLeft ? "end" : "start").attr("y", 3.6).attr("font-size", 10)
        .attr("fill", staff ? NOTE_INK.staff : NOTE_INK.self).text(shownLabel);
      lastTopCaptionRight = labelOnLeft ? px - 8 : px + 8 + textWidth(shownLabel, 10);
    }
  }

  // ── 根机构主带：支持单线改名/暂罢复置与并行分合多道自动排布（纯数据驱动，零硬编码）
  if (rootStripOrgs.length) {
    const stripLayer = root.append("g").attr("class", "root-strip");
    const stripRibbonLayer = stripLayer.append("g").attr("class", "root-strip-ribbons");
    const stripBarLayer = stripLayer.append("g").attr("class", "root-strip-bars");
    const stripSeamLayer = stripLayer.append("g").attr("class", "root-strip-seams");
    // 主带“可能”时段的虚线段裁剪区；段内文字保持深墨清晰
    const hollowClipIds = [];
    const { STRIP_TOP, STRIP_H } = ROOT_STRIP_GEOMETRY;
    const packed = packRootStripRuns(rootStripOrgs);
    const { runs, laneCount } = packed;
    const laneH = laneCount > 1 ? packed.laneH : STRIP_H;
    const laneGap = laneCount > 1 ? packed.laneGap : 0;
    const totalStripH = laneCount > 1 ? packed.totalHeight : STRIP_H;
    const rootStripIds = new Set(rootStripOrgs.map((org) => org.id));
    const rootSynthIds = new Set(
      [...d3.group((model.links || []).filter((l) => l.kind === "merge" || l.kind === "incorporate"), (l) => l.target).entries()]
        .filter(([, arr]) => arr.length >= 2)
        .map(([id]) => id),
    );
    const isRenamePair = (a, b) => {
      if (!a || !b || a.org.id === b.org.id) return false;
      if ((model.links || []).some((l) => l.source === a.org.id && l.target === b.org.id && l.kind === "rename" && Math.abs(l.moment - a.end) < 0.6)) return true;
      if ((model.meta?.scope?.rootIdentityEvidence || []).some((ev) => ev.source === a.org.id && ev.target === b.org.id && Math.abs((ev.moment ?? -999) - a.end) < 0.6)) return true;
      return laneCount === 1 && b.start <= a.end + 0.05 && !(model.links || []).some((l) => l.source === a.org.id && l.target === b.org.id && l.kind !== "rename");
    };

    // ── 根机构赭褐外框（统一规范 `#e0d2bc` 温润纸墨底 + `#7a583b` 1.25px 边，strict rx="0"）：
    // 底色置于 bandLayer（下级色带之后），外框边线保持清晰，框套框一目了然。
    const frameOf = new Map();
    const frames = [];
    for (const run of runs) {
      const last = frames.at(-1);
      if (last && run.start <= last.end + 0.05) { last.end = Math.max(last.end, run.end); last.runs.push(run); }
      else frames.push({ start: run.start, end: run.end, runs: [run] });
    }
    const hasSubordinates = bands.some((band) => !band.trunk && (band.items?.length || band.lanes?.length))
      || rootStaffRows.length > 0 || (undatedList?.length ?? 0) > 0;
    for (const frame of frames) {
      for (const run of frame.runs) frameOf.set(run, frame);
      if (!hasSubordinates) continue;
      const fx0 = Math.max(x(frame.start) - ROOT_FRAME_PAD, Number.isFinite(viewLeft) ? viewLeft : -Infinity);
      const fx1 = x(frame.end) + ROOT_FRAME_PAD;
      const fw = Math.max(0, fx1 - fx0);
      const fh = bottom - STRIP_TOP;
      const frameContinues = frame.end >= CONFIG.endNear && !frame.runs.some((r) => permanentlyAbolished(model, r.org));
      bandLayer.insert("rect", ":first-child")
        .attr("class", "root-frame-bg")
        .attr("x", fx0).attr("y", STRIP_TOP)
        .attr("width", fw).attr("height", fh)
        .attr("fill", NORM.rootFill).attr("fill-opacity", 0.36)
        .attr("mask", frameContinues ? "url(#detail-right-fade-mask)" : null)
        .style("pointer-events", "none");
      stripSeamLayer.append("rect").attr("class", "root-frame").attr("x", fx0).attr("y", STRIP_TOP)
        .attr("width", fw).attr("height", fh)
        .attr("fill", "none").attr("stroke", NORM.rootStroke).attr("stroke-width", 1.25)
        .attr("mask", frameContinues ? "url(#detail-right-fade-mask)" : null)
        .style("pointer-events", "none");
    }

    // 预计算每段主带的真实像素包络
    const runBoxes = runs.map((run, index) => {
      const frame = frameOf.get(run);
      const padLeft = laneCount === 1 && frame && frame.runs[0] === run ? ROOT_FRAME_PAD : 0;
      const padRight = laneCount === 1 && frame && frame.runs.at(-1) === run ? ROOT_FRAME_PAD : 0;
      const sx0 = Math.max(x(run.start) - padLeft, Number.isFinite(viewLeft) ? viewLeft : -Infinity);
      const sx1 = Math.max(sx0 + 2, x(run.end) + padRight);
      const ry0 = STRIP_TOP + run.lane * (laneH + laneGap);
      const ry1 = ry0 + laneH;
      return { run, index, sx0, sx1, ry0, ry1, cy: (ry0 + ry1) / 2, h: laneH };
    });

    // 并行分合多道时，先在底层绘制主带机构间的 S 形流转弯带（分设/合并/改置）
    if (laneCount > 1) {
      const drawnPair = new Set();
      for (const link of model.links || []) {
        if (!rootStripIds.has(link.source) || !rootStripIds.has(link.target) || link.source === link.target) continue;
        const srcBox = runBoxes.find((b) => b.run.org.id === link.source && Math.abs(b.run.end - link.moment) < 0.8);
        const tgtBox = runBoxes.find((b) => b.run.org.id === link.target && Math.abs(b.run.start - link.moment) < 0.8);
        if (!srcBox || !tgtBox || Math.abs(srcBox.cy - tgtBox.cy) < 1) continue;
        const key = `${srcBox.index}->${tgtBox.index}`;
        if (drawnPair.has(key)) continue;
        drawnPair.add(key);
        const halfW = Math.min(18, Math.max(10, Math.abs(tgtBox.cy - srcBox.cy) * 0.35));
        const midX = (srcBox.sx1 + tgtBox.sx0) / 2;
        const rx0 = Math.max(srcBox.sx0 + 2, Math.min(srcBox.sx1, midX - halfW));
        const rx1 = Math.min(tgtBox.sx1 - 2, Math.max(tgtBox.sx0, midX + halfW));
        drawFlowRibbon(stripRibbonLayer, {
          sx: rx0,
          sy0: srcBox.ry0,
          sy1: srcBox.ry1,
          tx: rx1,
          ty0: tgtBox.ry0,
          ty1: tgtBox.ry1,
          kind: link.kind || "merge",
          synthTarget: rootSynthIds.has(link.target),
          inferred: Boolean(link.inferredTime),
          idPrefix: "detail",
          strokeWidth: 1.15,
        });
      }
    }

    const fitRootName = (name, maxW, maxFont) => {
      const steps = [maxFont, 16, 13.5, 11.5, 10].filter((s, idx, arr) => s <= maxFont && arr.indexOf(s) === idx);
      for (const sz of steps) {
        const spacing = sz >= 16 ? 2 : sz >= 13 ? 1 : 0;
        const w = textWidth(name, sz) + Math.max(0, Array.from(name).length - 1) * spacing;
        if (w <= maxW) return { text: name, size: sz, spacing };
      }
      if (maxW < 24) return null;
      const chars = Array.from(name);
      for (let n = chars.length - 1; n >= 2; n -= 1) {
        const cand = `${chars.slice(0, n).join("")}…`;
        if (textWidth(cand, 10) <= maxW) return { text: cand, size: 10, spacing: 0 };
      }
      return null;
    };

    runBoxes.forEach((box) => {
      const { run, index, sx0, sx1, ry0, ry1, cy } = box;
      const prevBox = runBoxes.slice(0, index).reverse().find((b) => Math.abs(b.ry0 - ry0) < 1) || null;
      const nextBox = runBoxes.slice(index + 1).find((b) => Math.abs(b.ry0 - ry0) < 1) || null;
      const prev = prevBox?.run || null;
      const next = nextBox?.run || null;
      const renamedNext = next && isRenamePair(run, next);
      const renamedPrev = prev && isRenamePair(prev, run);
      const isSynthRoot = laneCount > 1 && rootSynthIds.has(run.org.id);
      const runFill = isSynthRoot
        ? NORM.synthFill
        : laneCount > 1 && run.isParallel
          ? NORM.subFill
          : NORM.rootShades[index % NORM.rootShades.length];
      const runStroke = rootSelected === run.org
        ? NORM.abolishBar
        : isSynthRoot
          ? NORM.synthStroke
          : laneCount > 1 && run.isParallel
            ? NORM.subStroke
            : NORM.rootStroke;
      const runInk = isSynthRoot ? NORM.synthText : NORM.rootText;
      const runContinues = !renamedNext && run.end >= CONFIG.endNear && !permanentlyAbolished(model, run.org);

      const rect = stripBarLayer.append("rect").attr("x", sx0).attr("y", ry0).attr("width", sx1 - sx0).attr("height", laneH)
        .attr("fill", runFill)
        .attr("stroke", runStroke)
        .attr("stroke-width", rootSelected === run.org ? 1.6 : 1.2)
        .attr("data-entity-id", run.org.id).style("cursor", "pointer").on("click", (event) => { event.stopPropagation(); selectOrg(run.org.id); });
      const tip = `${run.org.title}：${run.startSpan.startLabel || Math.floor(run.start + EPS)}—${run.endSpan.endLabel || Math.floor(run.end + EPS)}`;
      rect.append("title").text(tip);

      // 存在“可能”的时段：保持实底色，外轮廓虚线
      if (!measureOnly && (run.org.existence || []).some((part) => part.state === "possible")) {
        const prefix = `root-possible-${index}`;
        applyPossibleOutline(rect.node(), run.org.existence, { start: run.start, end: run.end }, x, defs.node(), prefix);
        const node = rect.node();
        const contour = node.classList.contains("possible-outline") ? node : node.nextSibling;
        if (contour?.classList?.contains("possible-outline")) {
          contour.style.setProperty("fill-opacity", String(ROOT_POSSIBLE_FILL_OPACITY));
          if (contour !== node) {
            d3.select(contour).style("cursor", "pointer").on("click", (event) => { event.stopPropagation(); selectOrg(run.org.id); })
              .append("title").text(tip);
            hollowClipIds.push(`${prefix}-0-dashed`);
          } else hollowClipIds.push(null);
        }
      }
      // 推定、弱推定淡化
      const faded = !measureOnly ? (run.org.existence || []).filter((part) => ROOT_FADE_ALPHA[part.state] != null
        && part.end > run.start + EPS && part.start < run.end - EPS) : [];
      if (faded.length) {
        const mx0 = sx0 - 2, mw = sx1 - sx0 + 4, my0 = ry0 - 2, mh = laneH + 4;
        const maskId = `root-fade-${index}`;
        const mask = defs.append("mask").attr("id", maskId).attr("maskUnits", "userSpaceOnUse")
          .attr("x", mx0).attr("y", my0).attr("width", mw).attr("height", mh);
        mask.append("rect").attr("x", mx0).attr("y", my0).attr("width", mw).attr("height", mh).attr("fill", "#fff");
        const clip = defs.append("clipPath").attr("id", `${maskId}-clip`).attr("clipPathUnits", "userSpaceOnUse");
        for (const part of faded) {
          const fx0 = Math.max(mx0, part.start <= run.start + EPS ? mx0 : x(part.start));
          const fx1 = Math.min(mx0 + mw, part.end >= run.end - EPS ? mx0 + mw : x(part.end));
          if (fx1 <= fx0) continue;
          const level = Math.round(255 * ROOT_FADE_ALPHA[part.state]);
          mask.append("rect").attr("x", fx0).attr("y", my0).attr("width", fx1 - fx0).attr("height", mh).attr("fill", `rgb(${level},${level},${level})`);
          clip.append("rect").attr("x", fx0).attr("y", my0).attr("width", fx1 - fx0).attr("height", mh);
        }
        rect.attr("mask", `url(#${maskId})`);
        hollowClipIds.push(`${maskId}-clip`);
      } else if (runContinues) {
        rect.attr("mask", "url(#detail-right-fade-mask)");
      }

      // 规范端面与改名折缝统一绘入顶层 stripSeamLayer，杜绝被后续矩形覆盖
      const runStartPossible = (run.org.existence || []).some((part) => part.state === "possible" && part.start <= run.start + EPS && part.end > run.start + EPS);
      const hasDoubleStart = !renamedPrev && !runStartPossible && hasExplicitStartMark(run.org, run.startSpan, prev && prev.org.id === run.org.id ? 1 : 0, { incomingLinks: model.links });
      // 名存实废（空存其名）阶段：根带低饱和空壳样式，举职处竖虚线过渡
      for (const [na, nb] of extractNominalRanges(run.org, [{ start: run.start, end: run.end }])) {
        const nl = Math.max(sx0, x(na)), nr = Math.min(sx1, x(nb));
        if (nr - nl < 1) continue;
        stripBarLayer.append("rect").attr("class", "norm-nominal-segment")
          .attr("x", nl).attr("y", ry0 + 0.5).attr("width", nr - nl).attr("height", Math.max(1, laneH - 1))
          .attr("fill", NORM.nominalFill).attr("fill-opacity", 0.84).attr("stroke", "none")
          .style("pointer-events", "none");
        if (nr < sx1 - 1.5) {
          stripSeamLayer.append("line").attr("class", "norm-nominal-transition")
            .attr("x1", nr).attr("x2", nr).attr("y1", ry0 + 1).attr("y2", ry1 - 1)
            .attr("stroke", NORM.nominalStroke).attr("stroke-width", 0.9).attr("stroke-dasharray", "2.5 2");
        }
      }
      if (hasDoubleStart) {
        drawStartDoubleBar(stripSeamLayer, sx0, ry0, ry1, sx1 - sx0, {
          outerStroke: isSynthRoot ? NORM.synthStroke : NORM.startBar,
          innerStroke: isSynthRoot ? NORM.synthStroke : NORM.subStroke,
        });
      }
      if (prevBox && !renamedPrev && prevBox.run.org.id === run.org.id && sx0 > prevBox.sx1 + 3.5) {
        drawEndCapBar(stripSeamLayer, prevBox.sx1, ry0, ry1, "abolish");
        drawDisjointBridge(stripSeamLayer, prevBox.sx1, sx0, ry0, ry1);
      }
      if (renamedNext && !phasesInStrip) {
        drawRenameChevron(stripSeamLayer, sx1, ry0, ry1, { leftFill: runFill });
      } else if (!renamedNext && !nextBox && permanentlyAbolished(model, run.org)) {
        drawEndCapBar(stripSeamLayer, sx1, ry0, ry1, "abolish");
      } else if (!renamedNext && endsWithReorganize(run.org, run.endSpan)) {
        drawEndCapBar(stripSeamLayer, sx1, ry0, ry1, "reorganize");
      }

      // 带内写名：按条带宽度自适应字号，保留完整机构名，绝不强截为孤字
      const maxNameSize = laneCount > 1 ? 13 : (rootSelected === run.org ? Math.max(ROOT_NAME_SIZE, focusFont()) : ROOT_NAME_SIZE);
      const padL = renamedPrev ? 10 : hasDoubleStart ? 9 : 8;
      const fitted = !phasesInStrip ? fitRootName(run.org.title, sx1 - sx0 - padL - 6, maxNameSize) : null;
      if (fitted) {
        stripSeamLayer.append("text").attr("class", "root-strip-name")
          .attr("x", laneCount > 1 ? (sx0 + sx1) / 2 : sx0 + padL)
          .attr("y", cy + fitted.size * 0.36)
          .attr("text-anchor", laneCount > 1 ? "middle" : "start")
          .attr("font-size", fitted.size)
          .attr("letter-spacing", fitted.spacing)
          .style("font-family", LEVEL_FONT_FAMILY)
          .attr("fill", runInk)
          .attr("pointer-events", "none")
          .text(fitted.text);
      }
      if (run.end >= END - 0.05 || renamedNext || laneCount > 1) return;
      const atEnd = run.org.events.filter((event) => Math.abs(event.moment - run.end) < 0.05 && event.event)
        .sort((a, b) => Number(b.effect === "deactivate") - Number(a.effect === "deactivate"));
      const ending = atEnd[0]?.event || (run.endSpan.exit?.to?.length ? exitText(run.endSpan.exit) : "");
      if (!ending) return;
      const caption = `${Math.floor(run.end + EPS)} ${ending}`;
      if (atEnd.some((event) => KEY_TYPES.has(event.type) && !event.event.startsWith("所属"))) {
        rect.select("title").text(`${rect.select("title").text()}\n${caption}`);
        return;
      }
      const fit = (room) => {
        let label = caption;
        while (label.length > 1 && textWidth(label + (label === caption ? "" : "…"), 10) > room) label = label.slice(0, -1);
        return label === caption ? label : `${label}…`;
      };
      const rightRoom = (next ? x(next.start) : x(END)) - sx1 - 12;
      const insideRoom = phasesInStrip ? 0 : sx1 - sx0 - 12 - (fitted ? textWidth(fitted.text, fitted.size) + 16 : 0);
      const outside = rightRoom >= Math.min(textWidth(caption, 10), 60);
      const room = outside ? rightRoom : insideRoom;
      if (room < 30) return;
      const shown = fit(room);
      const t = stripSeamLayer.append("text").attr("class", "annotation").attr("data-full", shown === caption ? null : caption).attr("x", outside ? sx1 + 5 : sx1 - 6).attr("y", cy + 3.6)
        .attr("font-size", 10).attr("text-anchor", outside ? "start" : "end").attr("pointer-events", "none");
      t.append("tspan").attr("fill", NORM.accent).text(shown.slice(0, shown.indexOf(" ") + 1));
      t.append("tspan").attr("fill", NORM.rootText).text(shown.slice(shown.indexOf(" ") + 1));
      rect.select("title").text(`${rect.select("title").text()}\n${caption}`);
    });
    // 分期写进主带：按分期分格，分期之间一道细线；格内写深墨分期名
    if (phasesInStrip) {
      const stripLeft = Math.min(...runs.map((run) => x(run.start))) - ROOT_FRAME_PAD;
      const ink = NORM.rootText;
      headerPhases.forEach((phase, index) => {
        const px0 = index === 0 ? Math.max(stripLeft, Number.isFinite(viewLeft) ? viewLeft : -Infinity) : x(phase.from);
        const px1 = x(phase.to);
        const w = px1 - px0;
        if (w <= 0) return;
        const g = stripSeamLayer.append("g").attr("class", "strip-phase");
        const tip = phase.modelSuggested
          ? `<h3>${escapeHtml(phase.name)}</h3><div class="muted">${t("evolution.phase.suggested")} · ${Math.floor(phase.from + EPS)}—${Math.floor(phase.to + EPS)}</div>`
            + `${phase.summary ? `<p>${escapeHtml(phase.summary)}</p>` : ""}<div class="muted">${escapeHtml(t("evolution.phase.evidence", { evidence: phase.evidenceIds.join("、") }))}</div>`
            + `${phase.uncertainties?.length ? `<div class="muted">${escapeHtml(t("evolution.phase.uncertainty", { uncertainty: phase.uncertainties.join("；") }))}</div>` : ""}`
          : `<h3>${escapeHtml(phase.name)}</h3><div class="muted">${Math.floor(phase.from + EPS)}—${Math.floor(phase.to + EPS)}</div>`;
        g.append("rect").attr("x", px0).attr("y", STRIP_TOP).attr("width", w).attr("height", totalStripH)
          .attr("fill", "transparent").style("pointer-events", "all").style("cursor", "default")
          .on("mouseenter mousemove", (event) => showTooltip(event, tip))
          .on("mouseleave", hideTooltip);
        if (index > 0) g.append("line").attr("x1", px0).attr("x2", px0).attr("y1", STRIP_TOP + 4).attr("y2", STRIP_TOP + totalStripH - 4)
          .attr("stroke", NORM.rootStroke).attr("stroke-opacity", 0.55).attr("stroke-width", 1).style("pointer-events", "none");
        const size = Math.min(ROOT_NAME_SIZE, 18);
        const nameW = textWidth(phase.name, size) + (Array.from(phase.name).length - 1) * 2;
        const status = index === 0 && phase.modelSuggested ? t("evolution.phase.suggested") : "";
        if (w > nameW + 14) {
          g.append("text").attr("class", "root-strip-name").attr("x", px0 + 8).attr("y", STRIP_TOP + STRIP_H / 2 + size * 0.36)
            .attr("font-size", size).attr("letter-spacing", 2).style("font-family", LEVEL_FONT_FAMILY)
            .attr("fill", ink).attr("pointer-events", "none").text(phase.name);
          if (status && w > nameW + textWidth(status, 10) + 30) g.append("text").attr("x", px0 + 16 + nameW).attr("y", STRIP_TOP + STRIP_H / 2 + 3.6)
            .attr("font-size", 10).attr("fill", ink).attr("fill-opacity", 0.7).attr("pointer-events", "none").text(status);
        } else {
          // 写不全：横写放得下的前几个字加“…”，一个字都放不下就不写（悬停看全）
          const small = Math.min(size, 13);
          const list = Array.from(phase.name);
          let shown = "";
          for (let n = list.length - 1; n >= 1; n -= 1) {
            const text = `${list.slice(0, n).join("")}…`;
            if (textWidth(text, small) + 8 <= w) { shown = text; break; }
          }
          if (shown) g.append("text").attr("class", "root-strip-name").attr("x", px0 + 4).attr("y", STRIP_TOP + STRIP_H / 2 + small * 0.36)
            .attr("font-size", small).style("font-family", LEVEL_FONT_FAMILY).attr("fill", ink).attr("pointer-events", "none").text(shown);
        }
      });
    }
    // 空心段里的浅色字（名称、带内注记）看不见：同一文字在空心段范围内另叠深字，其余部分仍为浅字
    if (hollowClipIds.length) {
      const light = (node) => node.getAttribute("fill") === "#f5f1e6";
      const texts = stripLayer.selectAll("text").nodes().filter((node) => light(node) || [...node.querySelectorAll("tspan")].some(light));
      for (const clipId of hollowClipIds) for (const node of texts) {
        const copy = node.cloneNode(true);
        copy.classList.add("root-strip-hollow-text");
        for (const part of [copy, ...copy.querySelectorAll("tspan")]) if (light(part)) part.setAttribute("fill", ROOT_HOLLOW_INK);
        // 整条主带都是“可能”时没有分段裁剪，深字整条覆盖
        if (clipId) copy.setAttribute("clip-path", `url(#${clipId})`);
        node.parentNode.insertBefore(copy, node.nextSibling);
      }
    }
  }

  // ── 底部时间轴：直接用主项目的历史时间轴原稿，年份比例尺换成本图的 x(year)，与色带逐年对齐。
  // 局部放大时按可见的年份段重画（yearScale 为屏幕上的年份位置）
  const historyHost = svg.append("g").attr("class", "history-host");
  const paintHistory = (yearScale, h0, h1) => {
    if (!HISTORY.svg || EMBED_AXIS) return;   // 嵌入时用原项目的时间线
    historyHost.selectAll("*").remove();
    const H = HISTORY_GEOMETRY;
    const hist = document.importNode(new DOMParser().parseFromString(HISTORY.svg, "image/svg+xml").documentElement, true);
    const x0 = yearScale(h0), x1 = yearScale(h1);
    // 原稿框线：起点左侧、终点右侧的固定留白照搬，中间按可见时段线性映射（数据标签由 bindHierarchyHistory 重排）
    const sx = (xo) => (xo <= H.startX ? x0 - (H.startX - xo) : xo >= H.endX ? x1 + Math.min(8.45, xo - H.endX) : x0 + (xo - H.startX) / (H.endX - H.startX) * (x1 - x0));
    for (const e of hist.querySelectorAll("line,rect,text")) {
      const t = e.getAttribute("transform")?.match(/translate\(([-.\d]+)/);
      const ox = e.tagName === "line" ? Math.max(+e.getAttribute("x1"), +e.getAttribute("x2")) : t ? +t[1] : +(e.getAttribute("x") ?? 999);
      if (ox < 190) { e.style.display = "none"; continue; }   // 与主项目同：去掉左侧行名栏
      for (const attr of ["x1", "x2"]) if (e.hasAttribute(attr)) e.setAttribute(attr, sx(+e.getAttribute(attr)));
      if (e.tagName === "rect" && e.hasAttribute("x")) { const rx = +e.getAttribute("x"), rw = +e.getAttribute("width"); e.setAttribute("x", sx(rx)); e.setAttribute("width", Math.max(0, sx(rx + rw) - sx(rx))); }
      if (e.tagName === "text") {
        const tr = e.getAttribute("transform");
        if (tr) e.setAttribute("transform", tr.replace(/translate\(([-.\d]+)[ ,]([-.\d]+)\)/, (_, tx, ty) => `translate(${sx(+tx)} ${ty})`));
      }
    }
    hist.setAttribute("x", 0);
    hist.setAttribute("y", axisY);
    hist.setAttribute("width", width);
    hist.setAttribute("height", HISTORY_H);
    hist.setAttribute("viewBox", `0 ${H.top} ${width} ${HISTORY_H}`);
    hist.style.overflow = "visible";
    bindHierarchyHistory(hist, { meta: HISTORY.meta, yearScale, YEAR_MIN: Math.ceil(h0), YEAR_MAX: Math.max(Math.ceil(h0), Math.ceil(h1) - 1), TIMELINE_SCALE_END: h1 });
    historyHost.node().appendChild(hist);
    // 年份字与主项目一样逢十年写一个；可见时段越短写得越密，重叠的再往后让，隐去
    const viewSpan = h1 - h0;
    const labelStep = viewSpan > 70 ? 10 : viewSpan > 30 ? 5 : viewSpan > 12 ? 2 : 1;
    for (const t of hist.querySelectorAll("text")) {
      const m = /^(\d+)年$/.exec((t.textContent || "").trim());
      if (m && +m[1] % labelStep !== 0) {
        const y = +(t.getAttribute("transform")?.match(/translate\([-.\d]+[ ,]([-.\d]+)/)?.[1] ?? t.getAttribute("y") ?? 0);
        if (Math.abs(y - 1008.07) < 3) t.style.display = "none";
      }
    }
    const yearTexts = [...hist.querySelectorAll("text")].filter((t) => /^\d+年$/.test((t.textContent || "").trim()) && t.style.display !== "none")
      .map((t) => { try { return { t, box: t.getBBox() }; } catch { return null; } })
      .filter((entry) => entry && entry.box.width > 0).sort((a, b) => a.box.x - b.box.x);
    let lastRight = -Infinity;
    for (const { t, box } of yearTexts) {
      if (box.x < lastRight + 6) t.style.display = "none";
      else lastRight = box.x + box.width;
    }
  };
  if (!EMBED_AXIS) paintHistory(x, START, END);
  // ── 交互
  const cursor = overlay.append("g").style("display", "none");
  cursor.append("line").attr("class", "cursor-line").attr("y1", phaseTop + phaseH).attr("y2", axisY);
  const cursorLabel = cursor.append("text").attr("class", "cursor-label").attr("font-size", 11).attr("y", phaseTop + phaseH + 13);
  svg.on("mousemove.cursor", (event) => {
    const [px, py] = d3.pointer(event, root.node());   // 图层坐标（局部放大后照样对）
    if (px < plotLeft || px > Math.min(x(END), width) || py < phaseTop || py > axisY) { cursor.style("display", "none"); return; }
    cursor.style("display", null).attr("transform", `translate(${px},0)`);
    cursorLabel.attr("x", 5).attr("text-anchor", "start").text(t("evolution.chart.year", { year: Math.floor(invert(px)) }));
    // 用屏幕边界判断剩余空间，兼容图层局部放大与 iframe 宽度。
    const matrix = cursorLabel.node().getScreenCTM();
    if (matrix) {
      const labelWidth = cursorLabel.node().getComputedTextLength();
      const right = new DOMPoint(5 + labelWidth, 0).matrixTransform(matrix).x;
      const viewportRight = Math.min(svg.node().getBoundingClientRect().right, window.innerWidth);
      if (right > viewportRight - 4) cursorLabel.attr("x", -5).attr("text-anchor", "end");
    }
  }).on("mouseleave.cursor", () => cursor.style("display", "none"));

  const hitOf = (datum, event) => {
    const moment = invert(d3.pointer(event, root.node())[0]);
    if (datum.strip) return { html: stripHtml(datum.strip) };
    if (datum.org) {
      const hit = orgAt([datum.org], moment);
      return hit ? { html: bandHtml(model, hit, moment), org: datum.org } : null;
    }
    const members = datum.band.items.map((item) => orgAt([item.org], moment)).filter(Boolean).map((hit) => hit.org.title);
    return { html: `<h3>〔${escapeHtml(datum.band.label)}〕</h3><div class="muted">${t("evolution.chart.activeAt", { year: Math.floor(moment) })}</div><div>${escapeHtml(members.join("、") || t("evolution.detail.empty"))}</div>` };
  };
  overlay.attr("class", "overlay-layer");   // 悬停时不虚化（演变连线、游标都在这层）
  // 悬停层的连线不接收鼠标：否则鼠标一碰到线就算离开了色带，连线恢复全亮、别处仍淡，强调错乱
  const hoverLinks = overlay.append("g").attr("class", "hover-links").style("pointer-events", "none");
  let appearClass = "appear";
  const LINK_STYLE = {
    faint: { opacity: 0.85, width: 1.4, dash: "4 3", head: 7, half: 3.6, r: 2.6, label: TYPE.small },
    mid: { opacity: 0.45, width: 1.3, dash: "4 3", head: 6, half: 3.2, r: 2.4, label: TYPE.small },
    strong: { opacity: 1, width: 1.8, dash: "4 3", head: 9, half: 4.5, r: 3.2, label: TYPE.note },
    context: { opacity: 0.1, width: 1, dash: "3 2", head: 4, half: 2.4, r: 1.6, label: TYPE.small },
  };
  // 分合的类型：几处并成一处为“合”，一处分成几处为“分”；一对一的见 kindOf 内说明
  const covers = (id, moment) => model.orgById.get(id)?.intervals.some((span) => span.start < moment - 0.05 && span.end > moment + 0.05);
  const sameMoment = (p, q) => Math.abs(p.moment - q.moment) < 0.05;
  const RECORDED_KIND = { rename: "改", reorganize: "改", merge: "合", incorporate: "合", split: "分" };
  const kindOf = (bundle) => {
    const recorded = new Set(bundle.links.map((l) => RECORDED_KIND[model.links.find((other) => other.source === l.source && other.target === l.target && sameMoment(other, l))?.kind]));
    if (recorded.size === 1 && !recorded.has(undefined)) return [...recorded][0];
    const [link] = bundle.links;
    const into = model.links.filter((other) => other.target === link.target && sameMoment(other, link));
    const outOf = model.links.filter((other) => other.source === link.source && sameMoment(other, link));
    const sources = new Set([...bundle.links.map((l) => l.source), ...into.map((l) => l.source)]);
    const targets = new Set([...bundle.links.map((l) => l.target), ...outOf.map((l) => l.target)]);
    if (sources.size > 1 && targets.size > 1) return "改";
    if (sources.size > 1) return "合";
    if (targets.size > 1) return "分";
    const record = model.links.find((other) => other.source === link.source && other.target === link.target && sameMoment(other, link));
    if (record && (["rename", "reorganize"].includes(record.kind) || /改为|改置|改名|更名/.test(record.event || ""))) return "改";
    if (covers(link.target, link.moment)) return "合";
    if (covers(link.source, link.moment)) return "分";
    return "改";
  };
  // 榫卯接头：色带末端的尖头表示“去往别处”（分成几处就几个尖头），开头的凹口表示“接自别处”（几处并入就几个凹口）。
  // 接头的形状由色带本身画出（见 jointShape）；这里只在接头处放一块透明的点击区，点开分合小图
  const drawJoint = (g, { px, y, h, head, bundle, kind }) => {
    const rowH = Math.min(h, 26), top = y - h / 2;
    g.append("rect").attr("class", `band-joint ${head ? "joint-head" : "joint-tail"}`).attr("data-joint-key", bundleKey(bundle))
      .attr("x", head ? px : px - 3).attr("y", top).attr("width", head ? 9 : 12).attr("height", rowH).attr("fill", "transparent")
      .style("pointer-events", "all").style("cursor", "pointer")
      .on("click", (event) => { event.stopPropagation(); toggleLinkCard(bundle, kind, px, y + h / 2, true); })
      .append("title").text(t("evolution.chart.mergeClick"));
    return 7;
  };
  // 悬停、选中某机构时，它的分合涉及的各段色带框线加深
  const markRelated = (bundle) => {
    const ids = new Set(bundle.links.flatMap((link) => [String(link.source), String(link.target)]));
    root.selectAll(".band[data-entity-id]").filter(function () { return ids.has(this.getAttribute("data-entity-id")); })
      .classed("joint-related", true);
  };
  // 接头所在那一段色带此刻的实际位置（聚焦时行会挪动，连线数据里的 y 是挪动前的）
  const jointAnchorY = (layer, id, px, side) => {
    const matrix = layer.node().getScreenCTM?.();
    if (!matrix) return null;
    const sx = new DOMPoint(px, 0).matrixTransform(matrix).x;
    const shapes = [...root.node().querySelectorAll(`.band[data-entity-id="${id}"] > path.band-shape, .band[data-entity-id="${id}"] > rect`)]
      .map((node) => node.getBoundingClientRect()).filter((r) => r.width && r.height)
      .filter((r) => (side === "out" ? Math.abs(r.right - sx) < 14 : Math.abs(r.left - sx) < 4));
    if (!shapes.length) return null;
    const r = shapes[0];
    const sy = r.height > 60 ? r.top + 14 : (r.top + r.bottom) / 2;
    return new DOMPoint(sx, sy).matrixTransform(matrix.inverse()).y;
  };
  const titleOfOrg = (id) => model.orgById.get(id)?.title || String(id);
  const VERB = { 合: "合入", 分: "分出", 改: "改为" };
  const drawStubs = (layer, bundle, level, kind) => {
    const outer = layer.append("g").attr("class", `${level === "faint" ? "" : appearClass} link-bundle link-stub`).attr("data-level", level);
    const g = outer.append("g").attr("opacity", level === "faint" ? 0.9 : level === "context" ? LINK_STYLE.context.opacity : 1);
    const inferredTime = bundle.links.some((link) => link.inferredTime);
    outer.append("title").text([...new Set(bundle.links.map((link) => link.title))].join("\n") + (inferredTime ? "\n" + t("evolution.chart.inferredTime") : ""));
    const px = bundle.x;
    const q = inferredTime ? "?" : "";
    const extentOf = (tx, text, anchor) => {
      const w = textWidth(text, TYPE.small);
      const x0 = anchor === "end" ? tx - w : tx;
      return [x0, x0 + w];
    };
    const tag = (tx, y, text, anchor) => {
      const [x0, x1] = extentOf(tx, text, anchor);
      const clash = [...layer.node().querySelectorAll(".link-stub-tag")].some((node) => {
        const ox = Number(node.getAttribute("x")), oy = Number(node.getAttribute("y")) - TYPE.small * 0.36;
        const [o0, o1] = extentOf(ox, node.textContent, node.getAttribute("text-anchor"));
        return Math.abs(oy - y) < TYPE.small && o0 < x1 + 3 && x0 < o1 + 3;
      });
      if (clash) return null;
      return g.append("text").attr("class", "link-stub-tag").attr("x", tx).attr("y", y + TYPE.small * 0.36)
        .attr("text-anchor", anchor).attr("font-size", TYPE.small).text(text);
    };
    const rowRoom = (y) => {
      const inRow = [...itemByOrg.values()].filter((item) => item.y - 1 <= y && y <= item.y + item.stripe + 1);
      const starts = inRow.flatMap((item) => item.org.intervals.filter((span) => Math.abs(x(span.end) - px) >= 2).map((span) => x(span.start)))
        .filter((sx) => sx > px - 1);
      const ends = inRow.flatMap((item) => item.org.intervals.filter((span) => Math.abs(x(span.end) - px) < 2).map((span) => x(span.start)));
      return { right: Math.min(Infinity, ...starts) - px, left: ends.length ? px - Math.max(...ends) : 0 };
    };
    const out = (link, n, names, short) => {
      let y = link.y0;
      drawJoint(g, { id: link.source, px, y, h: link.h0, n, head: false, bundle, kind });
      y = jointAnchorY(layer, link.source, px, "out") ?? y;
      const room = rowRoom(y);
      for (const text of [`→ ${names}${q}`, short]) {
        const need = textWidth(text, TYPE.small) + 4;
        if (room.right - 12 >= need) { tag(px + 11, y, text, "start"); return; }
      }
    };
    const into = (link, n) => drawJoint(g, { id: link.target, px, y: link.y1, h: link.h1, n, head: true, bundle, kind });
    const namesOf = (ids) => [...new Set(ids.map(titleOfOrg))].join("、");
    // 统一规范：可见的跨行分合/改置一律绘制平滑实心三次贝塞尔 S 形弯带（替代旧锯齿榫卯与盲标），点击展开原分合证据卡
    const ribbonOpacity = level === "context" ? 0.16 : level === "mid" ? 0.52 : 0.92;
    const synthTargets = new Set(
      [...d3.group(model.links || [], (l) => l.target).entries()]
        .filter(([, arr]) => arr.filter((l) => l.kind === "merge" || l.kind === "incorporate").length >= 2)
        .map(([id]) => id),
    );
    const drawnRibbons = new Set();
    for (const link of bundle.links) {
      if (link.sameRow || CTX_COLLAPSED.has(link.source) || CTX_COLLAPSED.has(link.target)) continue;
      if (Math.abs(link.y1 - link.y0) < 2) continue;
      const rKey = `${link.source}->${link.target}:${Math.round(px)}`;
      if (drawnRibbons.has(rKey)) continue;
      drawnRibbons.add(rKey);
      const srcItem = itemByOrg.get(link.source);
      const tgtItem = itemByOrg.get(link.target);
      const srcStart = srcItem?.org?.intervals?.length ? Math.min(...srcItem.org.intervals.map((s) => s.start)) : -Infinity;
      const srcEnd = srcItem?.org?.intervals?.length ? Math.max(...srcItem.org.intervals.map((s) => s.end)) : Infinity;
      const tgtStart = tgtItem?.org?.intervals?.length ? Math.min(...tgtItem.org.intervals.map((s) => s.start)) : -Infinity;
      const tgtEnd = tgtItem?.org?.intervals?.length ? Math.max(...tgtItem.org.intervals.map((s) => s.end)) : Infinity;
      const srcStartX = Number.isFinite(srcStart) ? x(srcStart) : plotLeft + 2;
      const tgtStartX = Number.isFinite(tgtStart) ? x(tgtStart) : px;
      const tgtEndX = Number.isFinite(tgtEnd) ? x(tgtEnd) : rightEdge - 2;
      const rec = model.links.find((other) => other.source === link.source && other.target === link.target && sameMoment(other, link));
      const vk = resolveLinkChangeType(rec || link, model.relationEvidence?.[rec?.evidenceKey]);

      // 职事转入/转出（A1/A2）：在职事版绘花青蓝同源职事脉线与方向箭头
      if (vk === "duty_in" || vk === "duty_out" || rec?.kind === "duty_transfer") {
        if ((sideState.detailChannel || "duty") === "duty") {
          const halfSpan = Math.min(14, Math.max(8, Math.abs(link.y1 - link.y0) * 0.25));
          const sx = Math.max(plotLeft + 2, srcStartX + 1, px - halfSpan);
          const tx = Math.min(rightEdge - 2, tgtEndX - 1, Math.max(sx + 6, px + halfSpan));
          const vg = drawDutyVein(g, {
            x0: sx,
            y0: link.y0,
            x1: tx,
            y1: link.y1,
            arrowEnd: true,
            strokeWidth: level === "strong" ? 1.85 : 1.5,
            idPrefix: "detail",
          });
          vg.style("pointer-events", "all").style("cursor", "pointer")
            .on("click", (event) => {
              event.stopPropagation();
              toggleLinkCard(bundle, kind, px, (link.y0 + link.y1) / 2, true);
            });
        }
        continue;
      }

      // 源条带在分岔时刻之后仍续存（如左藏南库 1183–1280 在 1185 衍生下方短条左藏西上库）：
      // 从源条带朝向目标的外边沿垂直柔和引出细支线接入目标外边沿，绝不穿入源条带文字区或挤成回折怪弧
      const srcContinuesPast = Number.isFinite(srcEnd) && srcEnd > link.moment + 0.6 && srcStart < link.moment - 0.05;
      const tgtStartsNearPx = Number.isFinite(tgtStart) && Math.abs(tgtStart - link.moment) <= 0.65;
      const narrowSpan = (Math.min(rightEdge - 2, tgtEndX) - Math.max(plotLeft + 2, srcStartX)) < 26;
      if ((srcContinuesPast && tgtStartsNearPx) || narrowSpan) {
        const goingDown = link.y1 > link.y0;
        const srcEdgeY = srcItem
          ? (goingDown ? srcItem.y + srcItem.h : srcItem.y)
          : link.y0;
        const tgtEdgeY = tgtItem
          ? (goingDown ? tgtItem.y : tgtItem.y + tgtItem.h)
          : link.y1;
        const ax = Math.max(plotLeft + 2, Math.min(rightEdge - 2, px));
        const bx = Math.max(plotLeft + 2, Math.min(rightEdge - 2, tgtStartsNearPx ? tgtStartX + Math.min(4, Math.max(0, (tgtEndX - tgtStartX) / 2)) : ax));
        const my = (srcEdgeY + tgtEdgeY) / 2;
        const stemD = Math.abs(bx - ax) < 1
          ? `M${ax},${srcEdgeY} V${tgtEdgeY}`
          : `M${ax},${srcEdgeY} C${ax},${my} ${bx},${my} ${bx},${tgtEdgeY}`;
        const stemG = g.append("g").attr("class", "norm-branch-stem").style("pointer-events", "all").style("cursor", "pointer");
        stemG.append("path")
          .attr("d", stemD)
          .attr("fill", "none")
          .attr("stroke", NORM.paper)
          .attr("stroke-width", 3.2)
          .attr("stroke-opacity", 0.88);
        stemG.append("path")
          .attr("d", stemD)
          .attr("fill", "none")
          .attr("stroke", NORM.subStroke)
          .attr("stroke-width", level === "strong" ? 1.45 : 1.15)
          .attr("stroke-opacity", Math.max(0.55, ribbonOpacity))
          .attr("stroke-dasharray", link.inferredTime ? "3.2 2.2" : null);
        // 源外沿小圆点 + 目标外沿小尖头，清晰标明流向而不侵占条内文字
        stemG.append("circle").attr("cx", ax).attr("cy", srcEdgeY).attr("r", 2.0).attr("fill", NORM.subStroke).attr("fill-opacity", Math.max(0.65, ribbonOpacity));
        const dir = goingDown ? 1 : -1;
        stemG.append("path")
          .attr("d", `M${bx - 2.6},${tgtEdgeY - dir * 3.8} L${bx},${tgtEdgeY} L${bx + 2.6},${tgtEdgeY - dir * 3.8} Z`)
          .attr("fill", NORM.subStroke)
          .attr("fill-opacity", Math.max(0.65, ribbonOpacity));
        stemG.on("click", (event) => {
          event.stopPropagation();
          toggleLinkCard(bundle, kind, px, my, true);
        });
        continue;
      }

      const srcH = Math.max(8, Math.min(18, (srcItem?.stripe || link.h0 || 16) * 0.68));
      const tgtH = Math.max(8, Math.min(18, (tgtItem?.stripe || link.h1 || 16) * 0.68));
      const halfSpan = Math.min(14, Math.max(8, Math.abs(link.y1 - link.y0) * 0.25));
      // 严禁弯带向左倒折越过源机构起点，或向右越过目标机构终点
      const sx = Math.max(plotLeft + 2, srcStartX + 1, px - halfSpan);
      const tx = Math.min(rightEdge - 2, tgtEndX - 1, Math.max(sx + 6, px + halfSpan));
      if (tx <= sx + 1) continue;
      const flowKind = vk === "reorganize" || rec?.kind === "reorganize"
        ? "reorganize"
        : vk === "merge_partial"
          ? "merge_partial"
          : vk === "merge_into"
            ? "merge_into"
            : vk === "merge_synth"
              ? "merge_synth"
              : vk === "split_independent"
                ? "split_independent"
                : vk === "split_whole"
                  ? "split_whole"
                  : rec?.kind === "split" || kind === "分"
                    ? "split"
                    : "merge";
      const rg = drawFlowRibbon(g, {
        sx,
        sy0: link.y0 - srcH / 2,
        sy1: link.y0 + srcH / 2,
        tx,
        ty0: link.y1 - tgtH / 2,
        ty1: link.y1 + tgtH / 2,
        kind: flowKind,
        synthTarget: synthTargets.has(link.target) || vk === "merge_synth",
        inferred: Boolean(link.inferredTime),
        idPrefix: "detail",
        strokeWidth: level === "strong" ? 1.35 : 1.08,
        opacity: ribbonOpacity,
      });
      rg.style("pointer-events", "all").style("cursor", "pointer")
        .on("click", (event) => {
          event.stopPropagation();
          toggleLinkCard(bundle, kind, px, (link.y0 + link.y1) / 2, true);
        });
    }
    if (bundle.kind === "merge") {
      const last = bundle.links[0];
      const sources = new Set([...bundle.links, ...model.links.filter((other) => other.target === last.target && sameMoment(other, last))]
        .map((link) => link.source)).size;
      const seen = new Set();
      for (const link of bundle.links.filter((item) => !item.sameRow)) {
        if (seen.has(link.y0)) continue;
        seen.add(link.y0);
        if (CTX_COLLAPSED.has(link.source) || CTX_COLLAPSED.has(link.target)) {
          out(link, 1, titleOfOrg(link.target), (VERB[kind] || kind) + q);
        } else {
          drawJoint(g, { id: link.source, px, y: link.y0, h: link.h0, n: 1, head: false, bundle, kind });
        }
      }
      into(last, Math.max(1, sources));
    } else {
      const first = bundle.links[0];
      const targets = new Set([...bundle.links, ...model.links.filter((other) => other.source === first.source && sameMoment(other, first))]
        .map((link) => link.target));
      if (bundle.links.some((l) => CTX_COLLAPSED.has(l.source) || CTX_COLLAPSED.has(l.target))) {
        out(first, targets.size, namesOf([...targets]), targets.size > 1 ? `${kind === "改" ? "改为" : "分为"}${targets.size}处${q}` : `${VERB[kind] || kind}${q}`);
      } else {
        drawJoint(g, { id: first.source, px, y: first.y0, h: first.h0, n: targets.size, head: false, bundle, kind });
      }
      const seen = new Set();
      for (const link of bundle.links) { if (!seen.has(link.y1)) { seen.add(link.y1); into(link, 1); } }
    }
  };
  const linkCardLayer = overlay.append("g").attr("class", "link-card-layer");
  let linkCardKey = null;
  const bundleKey = (bundle) => bundle.links.map((link) => `${link.source}:${link.target}:${link.moment.toFixed(3)}`).sort().join("|");
  // 小图展开时，这次分合涉及的各段色带框线加深
  const markJoints = (key, on) => {
    const ids = new Set(key.split("|").flatMap((part) => part.split(":").slice(0, 2)));
    root.selectAll(".band[data-entity-id]").filter(function () { return ids.has(this.getAttribute("data-entity-id")); })
      .classed("joint-active", on);
  };
  const closeLinkCard = () => { if (linkCardKey) markJoints(linkCardKey, false); linkCardLayer.selectAll("*").remove(); linkCardKey = null; };
  const toggleLinkCard = (bundle, kind, px, py, below = false) => {
    const key = bundleKey(bundle);
    const reopen = linkCardKey !== key;
    closeLinkCard();
    if (!reopen) return;
    linkCardKey = key;
    const records = bundle.links.map((link) => model.links.find((other) => other.source === link.source && other.target === link.target && sameMoment(other, link))).filter(Boolean);
    const titleOf = (id) => model.orgById.get(id)?.title || String(id);
    const word = { 合: "合并", 分: "分出", 改: "改置" }[kind] || kind;
    const SIZE = TYPE.small, W = 250, PAD = 8, LINE = SIZE + 5;
    const wrap = (text, max) => {
      const lines = [];
      let line = "";
      for (const ch of [...text]) {
        if (textWidth(line + ch, SIZE) > W - PAD * 2) { lines.push(line); line = ""; if (lines.length === max) break; }
        line += ch;
      }
      if (lines.length < max && line) lines.push(line);
      else if (lines.length === max && lines.length) lines[max - 1] = lines[max - 1].slice(0, -1) + "…";
      return lines;
    };
    markJoints(key, true);
    // 小图：左列是之前的机构、右列是之后的机构（同一时刻同一去向或同一来源的全部算上，含同一行承接的），中间连线
    const first = bundle.links[0];
    const all = model.links.filter((other) => sameMoment(other, first)
      && (bundle.links.some((l) => l.target === other.target) || bundle.links.some((l) => l.source === other.source)));
    const before = [...new Set([...bundle.links, ...all].map((l) => titleOf(l.source)))];
    const after = [...new Set([...bundle.links, ...all].map((l) => titleOf(l.target)))];
    const head = [`${Math.floor(first.moment)}年 · ${word}`];
    const time = records[0]?.time ? [records[0].time] : [];
    const relevant = (text, rawTime) => {
      const key = /([\u4e00-\u9fff]{2}(?:元|[〇一二三四五六七八九十]+)年)/.exec(String(rawTime || "").replace(/^[北南]宋/, ""))?.[1];
      const clauses = (String(text || "").match(/[^。；]+[。；]?/g) || []).map((item) => item.replace(/^[①-⑳\s]+/, "").trim()).filter(Boolean);
      const picked = key ? clauses.filter((item) => item.includes(key)) : [];
      return (picked.length ? picked : clauses).join("");
    };
    const quote = [...new Set(records.map((record) => relevant(
      record.quotation || (record.citations || record.quotes || []).map((c) => c.quotation).filter(Boolean).join("；"),
      record.time,
    )).filter(Boolean))].join("");
    const body = quote ? wrap(t("evolution.chart.sourceText", { quote }), 4) : [t("evolution.chart.noSourceText")];
    const topLines = [...head.map((t) => ["head", t]), ...time.map((t) => ["muted", t])];
    const BOX_H = SIZE + 8, BOX_GAP = 5, TRUNK = 26;
    const boxW = (list) => Math.min((W - PAD * 2 - TRUNK) / 2, Math.max(...list.map((t) => textWidth(t, SIZE))) + 12);
    const wBefore = boxW(before), wAfter = boxW(after);
    const colH = (list) => list.length * BOX_H + (list.length - 1) * BOX_GAP;
    const diagramH = Math.max(colH(before), colH(after));
    const diagramTop = PAD + topLines.length * LINE + 4;
    const bodyTop = diagramTop + diagramH + 8;
    const h = bodyTop + body.length * LINE + PAD - 4;
    const bx = below ? Math.max(4, Math.min(px - 24, viewWidth - W - 6)) : Math.min(px + 14, viewWidth - W - 6);
    const by = below ? py + 24 : Math.max(4, py - h / 2);
    const card = linkCardLayer.append("g").attr("class", "link-card").style("pointer-events", "all").style("cursor", "pointer")
      .on("click", (event) => { event.stopPropagation(); closeLinkCard(); });
    card.append("path").attr("d", below ? `M${px},${py} V${by}` : `M${px + 4},${py} H${bx}`).attr("stroke", NORM.rootStroke).attr("stroke-width", 0.85).attr("stroke-dasharray", "3 2");
    card.append("rect").attr("x", bx).attr("y", by).attr("width", W).attr("height", h)
      .attr("fill", NORM.subFill).attr("stroke", NORM.rootStroke).attr("stroke-width", 1.1);
    topLines.forEach(([cls, text], index) => card.append("text").attr("class", `link-card-${cls}`).attr("x", bx + PAD)
      .attr("y", by + PAD + SIZE + index * LINE - 2).attr("font-size", SIZE).text(text));
    const fitName = (text, width) => {
      let name = text;
      while (name.length > 2 && textWidth(name, SIZE) > width - 8) name = `${name.slice(0, -2)}…`;
      return name;
    };
    const column = (list, left, width) => {
      const y0 = by + diagramTop + (diagramH - colH(list)) / 2;
      return list.map((text, index) => {
        const y = y0 + index * (BOX_H + BOX_GAP);
        card.append("rect").attr("class", "link-card-box").attr("x", left).attr("y", y).attr("width", width).attr("height", BOX_H);
        card.append("text").attr("class", "link-card-name").attr("x", left + width / 2).attr("y", y + BOX_H / 2 + SIZE * 0.36)
          .attr("text-anchor", "middle").attr("font-size", SIZE).text(fitName(text, width));
        return y + BOX_H / 2;
      });
    };
    const leftX = bx + PAD, rightX = leftX + wBefore + TRUNK;
    const ysBefore = column(before, leftX, wBefore), ysAfter = column(after, rightX, wAfter);
    const trunkX = leftX + wBefore + TRUNK / 2;
    const ys = [...ysBefore, ...ysAfter];
    const wire = [`M${trunkX},${Math.min(...ys)} V${Math.max(...ys)}`,
      ...ysBefore.map((y) => `M${leftX + wBefore},${y} H${trunkX}`), ...ysAfter.map((y) => `M${trunkX},${y} H${rightX}`)].join(" ");
    card.append("path").attr("class", "link-card-wire").attr("d", wire);
    body.forEach((text, index) => card.append("text").attr("class", "link-card-body").attr("x", bx + PAD)
      .attr("y", by + bodyTop + SIZE + index * LINE - 2).attr("font-size", SIZE).text(text));
  };
  // 分合一律由色带的接头形状与去向文字表示；悬停、选中时只把这次分合涉及的色带框线加深
  const drawBundle = (layer, bundle, level) => {
    const kind = kindOf(bundle);
    drawStubs(layer, bundle, level, kind);
    if (level === "strong") markRelated(bundle);
  };
  // 把连线分束：先按（时刻、目标）并合并的，余下按（时刻、来源）并分出的，再余下的各自一束
  const bundleLinks = (links) => {
    const at = (link) => Math.round(link.x * 2) / 2;
    const groups = d3.group(links, (link) => `${at(link)}>${link.target}`);
    const bundles = [];
    const rest = [];
    for (const group of groups.values()) {
      if (new Set(group.map((link) => link.source)).size > 1) bundles.push({ kind: "merge", x: group[0].x, links: group });
      else rest.push(...group);
    }
    for (const group of d3.group(rest, (link) => `${at(link)}<${link.source}`).values()) {
      bundles.push({ kind: group.length > 1 ? "split" : "merge", x: group[0].x, links: group });
    }
    // 只有同一行承接、没有别处来源或去向的束不画（同行首尾相接本身即表示承接）；分出时同行的去向也不另画
    return bundles.map((bundle) => (bundle.kind === "merge" ? bundle : { ...bundle, links: bundle.links.filter((link) => !link.sameRow) }))
      .filter((bundle) => bundle.links.some((link) => !link.sameRow));
  };
  const shifted = (link) => ({ ...link, y0: link.y0 + rowShift(link.y0), y1: link.y1 + rowShift(link.y1) });
  const farLayer = root.insert("g", () => textLayer.node()).attr("class", "far-links").style("pointer-events", "none");
  for (const bundle of bundleLinks(farLinks)) drawBundle(farLayer, bundle, "faint");
  // 悬停、选中时整套连线改在悬停层重画（相关的加粗、其余仍为底图细线），底图层暂隐，免得同一条线叠画两遍
  const clearHoverLinks = () => {
    hoverLinks.selectAll("*").remove();
    root.selectAll(".band.joint-related").classed("joint-related", false);
    farLayer?.style("display", null);
  };
  // 展开的分合卡片只跟着它那条连线：连线不再加粗（换了选中、取消选中）就收起
  const syncLinkCard = (strongBundles) => {
    if (linkCardKey && !strongBundles.some((bundle) => bundleKey(bundle) === linkCardKey)) closeLinkCard();
  };
  // primary：选中或悬停的机构，其连线（所在的整束）为主；secondary：焦点内其他机构，其连线降为次要
  const showLinksOf = (primary, secondary = []) => {
    clearHoverLinks();
    const touches = (ids) => (link) => ids.includes(link.source) || ids.includes(link.target);
    // 演变链：自选中（或悬停）的机构前后一直追到底，链上的线（含合并、分出后去向此后的变化）都按主要的画
    const linkKey = (link) => `${link.source}:${link.target}:${link.moment.toFixed(3)}`;
    const chain = new Set([...traceLineage(farLinks, primary.filter((id) => id != null)).links].map(linkKey));
    const onChain = (link) => chain.has(linkKey(link));
    const links = farLinks.filter((link) => touches([...primary, ...secondary])(link) || onChain(link));
    // 悬停的机构自己没有演变线：有选中的照常显示选中机构的连线；没有选中的，其余连线照样按淡化画出
    if (!links.length) {
      const focus = [...sideState.focusIds];
      if (focus.length && !focus.every((id) => primary.includes(id))) return showLinksOf(focus, [...(focusKeep || [])]);
      if (![...primary, ...secondary].some((id) => id != null)) return;
    }
    // 其余连线按（重排后的）位置补画，所有演变线始终可见；与焦点无关，随无关的行一起淡化
    farLayer?.style("display", "none");
    for (const bundle of bundleLinks(farLinks.filter((link) => !links.includes(link)).map(shifted))) drawBundle(hoverLinks, bundle, "context");
    const bundles = bundleLinks(links.map(shifted));
    // 次要的先画，主要的压在上面
    const isPrimary = (bundle) => bundle.links.some((link) => touches(primary)(link) || onChain(link));
    for (const bundle of bundles.filter((b) => !isPrimary(b))) drawBundle(hoverLinks, bundle, "mid");
    for (const bundle of bundles.filter(isPrimary)) drawBundle(hoverLinks, bundle, "strong");
    syncLinkCard(bundles.filter(isPrimary));
  };
  // ── 时期着色：分期只着在根机构主带（与顶部表头）上；其余机构一律统一底色，不随根分期变色
  {
    const gradient = defs.append("linearGradient").attr("id", "period-trunk").attr("gradientUnits", "userSpaceOnUse")
      .attr("x1", x(START)).attr("x2", x(END)).attr("y1", 0).attr("y2", 0);
    const span = x(END) - x(START);
    const offset = (px) => Math.max(0, Math.min(1, (px - x(START)) / span));
    PHASES.forEach((phase, index) => {
      const color = periodColor(phase).trunk;
      const a = index === 0 ? x(START) : x(phase.from) + 5;
      const b = index === PHASES.length - 1 ? x(END) : x(phase.to) - 5;
      gradient.append("stop").attr("offset", offset(Math.min(a, (x(phase.from) + x(phase.to)) / 2))).attr("stop-color", color);
      gradient.append("stop").attr("offset", offset(Math.max(b, (x(phase.from) + x(phase.to)) / 2))).attr("stop-color", color);
    });
  }
  const periodFill = new Map([[COLOR.trunk, "url(#period-trunk)"]]);
  root.selectAll("rect, path").each(function () {
    const fill = this.getAttribute("fill");
    if (periodFill.has(fill) && !this.hasAttribute("fill-opacity") && !this.hasAttribute("opacity")) this.setAttribute("fill", periodFill.get(fill));
  });

  // 聚焦某机构：它的演变虚线画出，虚线另一头的机构稍淡显示，其余虚化；null 取消
  // 色带太短而没写名称的：聚焦时补写名称（纸色底）。
  const labelIfHidden = (id, related, atX = null, done = new Set()) => {
    const org = model.orgById.get(id);
    const chart = root.node();
    if (!org) return;
    const safeBox = (node) => { try { return node?.getBBox?.() || null; } catch { return null; } };
    const boxes = [...chart.querySelectorAll(`.band[data-entity-id="${id}"]`)].map(safeBox).filter((box) => box && (box.width || box.height));
    if (!boxes.length) return;
    const names = [...chart.querySelectorAll(`text[data-entity-id="${id}"]:not(.ctx-hidden)`)].filter((t) => t.textContent.includes(org.title)).map(safeBox).filter(Boolean);
    let box;
    if (atX == null) {
      if (names.length) return;
      box = boxes.reduce((p, q) => (q.width > p.width ? q : p));
    } else {
      const gap = (b) => (atX < b.x ? b.x - atX : atX > b.x + b.width ? atX - b.x - b.width : 0);
      box = boxes.reduce((p, q) => (gap(q) < gap(p) ? q : p));
      const near = 150;
      if (names.some((n) => n.x < box.x + box.width + near && n.x + n.width > box.x - near && Math.abs(n.y + n.height / 2 - (box.y + box.height / 2)) < box.height)) return;
    }
    const key = `${id}:${Math.round(box.x)}:${Math.round(box.y)}`;
    if (done.has(key)) return;
    done.add(key);
    const shift = rowShift(box.y + box.height / 2);
    box = { x: box.x, y: box.y + shift, width: box.width, height: box.height };
    const size = isFocusOrg(id) ? focusFont() : 13, lead = 8, width = textWidth(org.title, size) + lead + 2;
    const toggle = safeBox(chart.querySelector(`g.direct-toggles > g[data-entity-id="${id}"]`));
    const after = toggle && Math.abs(toggle.y + toggle.height / 2 - (box.y + box.height / 2)) < box.height && toggle.x >= box.x ? toggle.x + toggle.width : box.x + box.width;
    const right = after + 4;
    const mid0 = box.y + box.height / 2;
    const placed = done.boxes || (done.boxes = [...chart.querySelectorAll("text:not(.ctx-hidden)")]
      .filter((t) => !t.closest(".hover-names, .grid-layer, .top-event-notes"))
      .map((t) => { try { const b = t.getBBox(); const dy = rowShift(b.y + b.height / 2); return { x0: b.x, x1: b.x + b.width, y0: b.y + dy, y1: b.y + b.height + dy }; } catch { return null; } })
      .filter((b) => b && b.x1 > b.x0));
    const rectAt = (left) => (left ? { x0: Math.max(x(START), box.x - 4 - width), x1: box.x - 2 } : { x0: right + 2, x1: right + width });
    const clear = (r) => r.x1 <= x(END) + 2 && r.x0 >= x(START) - 2
      && !placed.some((b) => b.x0 < r.x1 + 3 && b.x1 > r.x0 - 3 && b.y0 < mid0 + size / 2 + 1 && b.y1 > mid0 - size / 2 - 1);
    const inside = (r) => r.x1 <= x(END) + 2 && r.x0 >= x(START) - 2;
    let toLeft = !clear(rectAt(false));
    if (toLeft && !clear(rectAt(true))) toLeft = !inside(rectAt(false)) && inside(rectAt(true));
    placed.push({ ...rectAt(toLeft), y0: mid0 - size / 2 - 1, y1: mid0 + size / 2 + 1 });
    const px = toLeft ? Math.max(x(START), box.x - 4 - width) : right;
    let layer = root.select("g.hover-names");
    if (layer.empty()) layer = root.append("g").attr("class", "overlay-layer hover-names").style("pointer-events", "none");
    else layer.raise();
    const g = layer.append("g").attr("class", `hover-name ${appearClass}`).append("g").attr("opacity", related && !focusKeep ? 0.75 : 1);
    const mid = box.y + box.height / 2;
    const edge = toLeft ? box.x : after;
    const textX = toLeft ? px : px + lead;
    g.append("path").attr("d", `M${edge},${mid} H${toLeft ? px + width - lead + 2 : px + lead - 2}`)
      .attr("stroke", COLOR.ink).attr("stroke-width", 0.8).attr("fill", "none");
    g.append("text").attr("x", textX).attr("y", mid + size * 0.36).attr("font-size", size)
      .style("fill", COLOR.ink).style("font-family", LEVEL_FONT_FAMILY)
      .style("paint-order", "stroke").style("stroke", "rgba(245, 243, 236, 0.95)").style("stroke-width", "3px").style("stroke-linejoin", "round")
      .text(org.title);
  };
  // 悬停或选中某机构时，与它有演变关系、排在它下方的行临时移到它紧下面（动画），取消时移回；
  // rowShift(y) 给出 y 所在行当前的临时位移，连线与补写的名称按移动后的位置画
  let rowShift = () => 0;
  let reorderRows = () => {};
  // 色带内写不下的名称（补在色带外，会压住连线、注记）只在悬停时补；选中后静止的状态不补
  let hovering = false;
  let pendingReorder = false;
  const drawFocusMarks = (id, late) => {
    clearHoverLinks();
    root.select("g.hover-names").selectAll("*").remove();
    appearClass = late ? "appear-late" : "appear";
    const selectedFocus = focusKeep && sideState.focusIds.has(id);
    showLinksOf(selectedFocus ? [...sideState.focusIds] : [id], selectedFocus ? [...focusKeep] : []);
    const done = new Set();
    if (!hovering) return;
    showDestinations(id);
    labelIfHidden(id, false, null, done);
    for (const link of farLinks) {
      if (selectedFocus) continue; // 同一机构已有独立行和名称，短段不再重复补名压住相邻段
      if (!selectedFocus && link.source !== id && link.target !== id) continue;
      labelIfHidden(link.source, link.source !== id, link.x, done);
      labelIfHidden(link.target, link.target !== id, link.x, done);
    }
  };
  const focusWithLinks = (id, { reorder = true } = {}) => {
    // 切换到不重排的官职或已选机构时，也必须取消上一对象的待执行重排。
    clearTimeout(runtime.reorderTimer);
    pendingReorder = false;
    externalLayer.selectAll('*').remove();
    clearHoverLinks();
    root.select("g.hover-names").selectAll("*").remove();
    // 要挪行的，连线与名称等挪完再画（见 reorderRows）；不挪的现在就画
    // 聚焦时只有选中的机构决定布局；悬停别的机构不挪行，免得整图跳动、误触
    const keepLayout = sideState.focusIds.size > 1 || (sideState.selected != null && id !== sideState.selected);
    const moving = reorder && !keepLayout ? reorderRows(id) : false;
    if (id == null) { focusOrg(null); return; }
    focusOrg(id, [...(focusKeep || []), ...farLinks.filter((link) => link.source === id || link.target === id)
      .map((link) => (link.source === id ? link.target : link.source))]);
    if (!moving) drawFocusMarks(id, false);
  };
  const pauseHoverReorder = id => {
    if (!pendingReorder) return;
    clearTimeout(runtime.reorderTimer);
    pendingReorder = false;
    drawFocusMarks(id, false);
  };
  const restSelection = () => { hovering = false; focusWithLinks(sideState.selected); };
  runtime.rowShift = (y) => rowShift(y);
  runtime.pauseHoverReorder = pauseHoverReorder;
  runtime.restSelection = restSelection;
  // 存在状态与层级图一致：确定画实色；可能（时间是区间、未到终点）底色变淡并沿完整轮廓画虚线；
  // 推定、弱推定保留实线并整体淡化（55%、20%）。用遮罩按时间分段改深浅，色带内部不出现竖向接缝；
  // 名称在文字层，不受遮罩影响，始终清晰。
  if (!measureOnly) {
    // 遵循定稿规范：机构条带保持清晰实底（不中途洗白淡化至 20% 透明），未载起止仅用虚线轮廓与宋末右端羽化表达
    const EXIST_ALPHA = { possible: 1, presumed: 1, weak: 1 };
    const orgById = new Map([...itemByOrg.values()].map((item) => [String(item.org.id), item.org]));
    // 遮罩范围只取该机构色带自身的外框。
    const maskedByOrg = new Map();
    root.selectAll(".band, .family-frame-head").each(function (datum) {
      const org = datum?.org || orgById.get(this.getAttribute("data-entity-id"));
      if (!org || isUndatedMember(org) || !(org.existence || []).some((segment) => segment.state !== "certain")) return;
      if (!maskedByOrg.has(org.id)) maskedByOrg.set(org.id, { org, nodes: [] });
      maskedByOrg.get(org.id).nodes.push(this);
    });
    for (const { org, nodes } of maskedByOrg.values()) {
      const boxes = nodes.map((node) => { try { return node.getBBox?.(); } catch { return null; } }).filter((box) => box && box.width);
      if (!boxes.length) continue;
      const mx0 = Math.min(...boxes.map((box) => box.x)) - 4;
      const my0 = Math.min(...boxes.map((box) => box.y)) - 4;
      const mw = Math.max(...boxes.map((box) => box.x + box.width)) + 4 - mx0;
      const mh = Math.max(...boxes.map((box) => box.y + box.height)) + 4 - my0;
      for (const fillOnly of [false, true]) {
        const targets = nodes.filter(node => node.classList.contains("family-frame-head") === fillOnly);
        if (!targets.length) continue;
        const id = `existence-mask-${org.id}${fillOnly ? '-fill' : ''}`;
        const mask = defs.append("mask").attr("id", id).attr("maskUnits", "userSpaceOnUse")
          .attr("x", mx0).attr("y", my0).attr("width", mw).attr("height", mh);
        mask.append("rect").attr("x", mx0).attr("y", my0).attr("width", mw).attr("height", mh).attr("fill", "#fff");
        for (const segment of org.existence.filter((item) => item.state !== "certain")) {
          // 保持 possible 100% 实底色（绝不洗白底色），仅 presumed/weak 轻度淡化
          const level = Math.round(255 * EXIST_ALPHA[segment.state]);
          const sx0 = Math.max(mx0, x(segment.start)), sx1 = Math.min(mx0 + mw, x(segment.end));
          if (sx1 <= sx0) continue;
          mask.append("rect").attr("x", sx0).attr("y", my0).attr("width", sx1 - sx0).attr("height", mh)
            .attr("fill", `rgb(${level},${level},${level})`);
        }
        for (const node of targets) node.setAttribute("mask", `url(#${id})`);
      }
    }
  }
  if (!measureOnly) {
    let outlineId = 0;
    // 组框不画“可能”虚线：只有机构自己的框表达时间不确定，组框统一实线，避免与下级虚线框混淆
    root.selectAll(".band").each(function (datum) {
      if (!datum?.org || isUndatedMember(datum.org)) return;
      applyPossibleOutline(this, datum.org.existence, datum.interval, x, defs.node(), `possible-outline-${outlineId++}`);
    });
  }
  root.select(".undated-institution-list").raise();
  root.selectAll(".band")
    .style("cursor", "pointer")
    .on("mouseenter.tip mousemove", () => hideTooltip())
    .on("click", (event, datum) => {
      const hit = hitOf(datum, event);
      if (!hit?.org) return;
      // 选中会同步重绘并拆除旧节点；不能让同次点击再冒泡成“空白取消”。
      event.stopPropagation();
      selectOrg(hit.org.id, { toggle: event.shiftKey });
    });

  // 收展按钮：有收起下级的写“＋N”，已展开的写“－”，点了重画
  const toggles = root.append("g").attr("class", "direct-toggles");
  // badge：色带太短、写不下名称的，按钮做成贴在色带右上角的圆角小角标（深底浅字），不排在色带右边——
  // 排在右边的方块像是又一段时段
  const button = (px, py, text, title, onClick, orgId = null, badge = false) => {
    const activate = (event) => { event.stopPropagation(); event.preventDefault(); onClick(); runtime.animateNext = true; draw(runtime.lastData); notifyDirectViewState(); };
    const g = toggles.append("g").attr("data-entity-id", orgId).attr("role", "button").attr("tabindex", 0)
      .attr("aria-label", title).style("cursor", "pointer").on("click", activate)
      .on("keydown", (event) => { if (["Enter", " "].includes(event.key)) activate(event); });
    if (badge) {
      const w = textWidth(text, 9) + 6, h = 13;
      g.append("rect").attr("x", px - w / 2).attr("y", py - h / 2).attr("width", w).attr("height", h)
        .attr("fill", NORM.subFill).attr("stroke", NORM.accent).attr("stroke-width", 0.9);
      g.append("text").attr("x", px).attr("y", py + 3.2).attr("text-anchor", "middle").attr("font-size", 9).attr("fill", NORM.accent).text(text);
    } else {
      const w = textWidth(text, 10) + 10, h = 15;
      g.append("rect").attr("x", px).attr("y", py - h / 2).attr("width", w).attr("height", h)
        .attr("fill", NORM.subFill).attr("stroke", NORM.rootStroke).attr("stroke-width", 0.9);
      g.append("text").attr("x", px + 5).attr("y", py + 3.5).attr("font-size", 10).attr("fill", NORM.rootText).text(text);
    }
    g.append("title").text(title);
  };
  const ids = new Set([...directState.hidden.keys(), ...directState.expanded, ...directState.autoExpanded]);
  for (const id of ids) {
    const org = model.orgById.get(id);
    if (!org) continue;
    const expanded = isDirectExpanded(directState, id);
    const count = directState.hidden.get(id) || 0;
    if (!expanded && !count) continue;
    const toggle = () => toggleDirectExpansion(directState, id);
    const label = expanded ? "－" : `＋${count}`;
    const tip = expanded ? t("evolution.chart.collapseChildren", { org: org.title }) : t("evolution.chart.expandChildren", { org: org.title, count });
    const item = itemByOrg.get(id);
    const lane = laneBand.get(id);
    if (item) {
      const start = item.org.intervals[0].start;
      const tw = textWidth(org.title, fontOfItem(item));
      let runEnd = item.org.intervals[0].end;
      for (const span of item.org.intervals) if (span.start > start && Math.abs(span.start - runEnd) < 0.05) runEnd = span.end;
      const sx0 = Math.max(x(start), viewLeft);
      const labelEnd = labelRightOf.get(id) ?? sx0 + 6 + tw;
      const fits = x(runEnd) - sx0 > labelEnd - sx0 + 6;
      if (fits) button(labelEnd + 6, labelMidOf.get(id) ?? item.y + item.stripe / 2, label, tip, toggle, id);
      else button(x(runEnd) - 1, item.y, label, tip, toggle, id, true);
    } else if (lane && !lane.trunk) {
      button(x(START) + 10 + textWidth(org.title, isFocusOrg(org.id) ? focusFont() : FONT.level2 * (lane.focusZoom || 1)) + 8, lane.y + Math.max(lane.titleH, 18) / 2, label, tip, toggle, id);
    }
  }
  const undated = directState.undatedHidden;
  if (!EMBED && (undated.length || directState.undatedShown)) {
    const text = directState.undatedShown ? t("evolution.chart.collapseUndated")
      : t("evolution.chart.expandUndated", { count: undated.length, orgs: undated.slice(0, 6).map((org) => org.title).join("、") + (undated.length > 6 ? "……" : "") });
    button(Math.max(x(START), Number.isFinite(viewLeft) ? viewLeft : -Infinity), bottom + 16, text, t("evolution.chart.undatedToggle"), () => { directState.showUndated = !directState.showUndated; });
  }
  if (focusKeep) {
    const shown = undated.length || directState.undatedShown;
    button(EMBED ? (plotLeft + width - right) / 2 : Math.max(x(START), Number.isFinite(viewLeft) ? viewLeft : -Infinity),
      EMBED ? bottom + 7 / Math.max(0.1, EMBED_SCALE) : bottom + (shown ? 36 : 16),
      t("evolution.chart.cancelFocus"),
      t("evolution.chart.clearFocusTip"), () => clearSelection());
  }

  if (zoomedStart) branchLayer.selectAll(".parent-ribbon-body, .hierarchy-join").remove();
  // 放大后：起点在时段之前、仍延续到时段内的机构，名称钉在可视区左缘（TimeScape 式），免得整条看不出是谁
  if (Number.isFinite(viewLeft)) {
    const pinned = root.append("g").attr("class", "pinned-labels").style("pointer-events", "none");
    const at = viewRange[0] + 1e-6;
    for (const item of itemByOrg.values()) {
      const span = isUndatedMember(item.org) ? null : item.org.intervals.find((entry) => entry.start < at && entry.end > at + 0.2);
      if (!span) continue;
      const size = fontOfItem(item);
      let runEnd = span.end;
      for (const entry of item.org.intervals) if (entry.start > span.start && Math.abs(entry.start - runEnd) < 0.05) runEnd = entry.end;
      if (x(runEnd) - viewLeft < textWidth(item.org.title, size) + 10) continue;
      const undated = isUndatedMember(item.org);
      pinned.append("text").attr("class", "band-label").attr("x", viewLeft + 4).attr("y", item.y + item.stripe / 2 + size * 0.36)
        .attr("font-size", size).style("font-family", LEVEL_FONT_FAMILY)
        .style("fill", undated ? COLOR.ink : null).text(item.org.title);
    }
    for (const band of bands) for (const org of band.lanes) {
      if (band.trunk || !org.intervals.some((span) => span.start < at && span.end > at + 0.2)) continue;
      pinned.append("text").attr("class", "band-label").attr("x", viewLeft + 4).attr("y", band.y + Math.max(band.titleH, 18) / 2 + FONT.level2 * 0.36)
        .attr("font-size", FONT.level2).style("font-family", LEVEL_FONT_FAMILY).text(org.title);
    }
  }

  // 当前看到的年份与操作提示（随放大更新，见 applyZoom）
  const hint = svg.append("text").attr("class", "zoom-hint").attr("x", plotLeft).attr("y", 13).attr("font-size", 11).attr("fill", "#756156")
    .style("display", EMBED ? "none" : null);

  // 底部时间轴拖选：拖出一段，图就放大到正好显示这段年份；双击还原
  const plotRight = x(END);
  const brushLayer = svg.append("g").attr("class", "history-brush").style("display", TIME_ZOOM ? null : "none");
  const brushRect = brushLayer.append("rect").attr("y", axisY).attr("height", HISTORY_H).attr("fill", "#918069")
    .attr("fill-opacity", 0.16).attr("stroke", "#563905").attr("stroke-width", 0.8).style("display", "none");
  const screenYear = (px) => invert((px - zoom.tx) / zoom.k);
  brushLayer.append("rect").attr("x", plotLeft).attr("y", axisY).attr("width", Math.max(1, plotRight - plotLeft)).attr("height", HISTORY_H)
    .attr("fill", "transparent").style("cursor", "crosshair")
    .on("pointerdown", (event) => {
      if (event.button !== 0) return;
      const [px] = d3.pointer(event, svg.node());
      runtime.historyDrag = { start: px, end: px, moved: false };
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* 合成事件无指针 */ }
    })
    .on("pointermove", (event) => {
      if (!runtime.historyDrag) return;
      runtime.historyDrag.end = Math.max(plotLeft, Math.min(plotRight, d3.pointer(event, svg.node())[0]));
      runtime.historyDrag.moved ||= Math.abs(runtime.historyDrag.end - runtime.historyDrag.start) >= 4;
      if (runtime.historyDrag.moved) brushRect.style("display", null).attr("x", Math.min(runtime.historyDrag.start, runtime.historyDrag.end)).attr("width", Math.abs(runtime.historyDrag.end - runtime.historyDrag.start));
    })
    .on("pointerup", () => {
      const drag = runtime.historyDrag;
      runtime.historyDrag = null;
      brushRect.style("display", "none");
      if (drag?.moved) { resetZoom(false); setViewRange([Math.floor(screenYear(Math.min(drag.start, drag.end))), Math.ceil(screenYear(Math.max(drag.start, drag.end)))]); }
    })
    .on("pointercancel", () => { runtime.historyDrag = null; brushRect.style("display", "none"); })
    .on("dblclick", () => { resetZoom(false); setViewRange([START, END]); });

  // 每一格都要有名字：画完后逐格查，格里没有本机构名字的（接续段、并入后变粗的段等），在格内补写
  {
    const named = [...textLayer.node().querySelectorAll("text")].map((node) => {
      try { const b = node.getBBox(); return { title: node.textContent, cx: b.x + b.width / 2, cy: b.y + b.height / 2 }; } catch { return null; }
    }).filter(Boolean);
    const labelCells = [];
    for (const group of itemLayer.node().querySelectorAll(".band[data-entity-id]")) {
      const datum = d3.select(group).datum();
      const org = datum?.org;
      if (!org) continue;
      // 同一机构首尾相接的后续各格（只是隶属变化）：名字已写在第一格，这里不补写，悬停时显示
      if (group.dataset.continues) continue;
      for (const rect of group.querySelectorAll(":scope > rect, :scope > path.band-shape")) {
        try { labelCells.push({ org, box: rect.getBBox() }); } catch { /* 隐藏节点无几何 */ }
      }
    }
    // Read every cell before appending labels, so later cells do not force
    // SVG layout again after each earlier label insertion. Preserve DOM order.
    for (const { org, box: b } of labelCells) {
      if (b.width < 6 || b.height < 6) continue;
      if (named.some((n) => n.title.startsWith(org.title) && n.cx > b.x && n.cx < b.x + b.width && n.cy > b.y - 2 && n.cy < b.y + b.height + 2)) continue;
      const item = itemByOrg.get(org.id);
      if (!item) continue;
      // 格里放不下的（窗口窄、拉宽也不够）：用最小字号照写，允许出格，加纸色描边，压在线上也看得清
      const nameH = b.height - (item.staffH || 0);   // 框底的编制行不算
      const fit = fitItemLabel(item, org.title, b.width - 4, nameH - 1)
        || (isFocusOrg(org.id) ? { size: focusFont(), lines: [org.title], overflow: true } : null);
      if (!fit) continue;   // 出格照写只用于焦点内的机构；上下文细带写不下就不写（悬停补出）
      const label = appendLabel(textLayer, { x: b.x + 2, cy: b.y + nameH / 2, fit, family: LEVEL_FONT_FAMILY });
      if (fit.overflow) label.classed("overflow-label", true).style("paint-order", "stroke").style("stroke", "rgba(245, 243, 236, 0.95)")
        .style("stroke-width", "3px").style("stroke-linejoin", "round");
      named.push({ title: org.title, cx: b.x + b.width / 2, cy: b.y + b.height / 2 });
    }
  }
  tagByOrg(root, itemByOrg, x);
  bindFullTextReveal();
  // 上下文细带上不写字、不画注记与收展钮（悬停时仍照常补出名称）；主带名留着作定位
  if (focusKeep) {
    const focusIds = new Set([...focusKeep].map(String));
    const keepIds = new Set([...focusIds, ...bands.filter((band) => !band.virtualNodeId)
      .flatMap((band) => band.lanes.map((org) => String(org.id)))]);
    for (const node of root.node().querySelectorAll("text[data-entity-id], .event-note-mark[data-entity-id], g.direct-toggles > g[data-entity-id], g[data-entity-id] > text")) {
      const id = node.getAttribute("data-entity-id") ?? node.parentNode.getAttribute("data-entity-id");
      if (focusIds.has(String(id))) continue;
      const title = lastModel?.orgById.get(Number(id))?.title;
      const isName = node.matches("text") && title && node.textContent.includes(title);
      const isToggle = node.matches("g.direct-toggles > g, g.direct-toggles > g > text");
      if (node.closest(".external-endpoint-layer")) continue;
      const rowH = (itemByOrg.get(Number(id)) ?? itemByOrg.get(id))?.stripe ?? 0;
      const roomForName = Math.max(CTX_ROW + ALL_ROW_EXTRA, rowH) >= CTX_LABEL_MIN;
      if (keepIds.has(String(id)) ? !(isName || isToggle) : (!roomForName || !(isName || isToggle))) node.classList.add("ctx-hidden");
    }
  }
  // 并入灰带的机构：色带、名称、注记、编制标记都不画（连线照常，停在灰带上缘）
  if (CTX_COLLAPSED.size) {
    for (const node of root.node().querySelectorAll("[data-entity-id]")) {
      if (CTX_COLLAPSED.has(Number(node.getAttribute("data-entity-id"))) && !node.closest(".overlay-layer, .far-links")) node.classList.add("ctx-collapsed");
    }
  }
  for (const band of bands) for (const summary of band.ctxSummaries || []) {
    // 收起的部分：虚线细框、不填底色；首行写“其余 N 个机构”与“＋展开”，其下各机构名签写在始置处、后接存续细线
    const { top, h, laneH } = ctxSummaryBox(band, summary);
    const x0 = x(START) + 2, x1 = x(END) - 2;
    const g = bandLayer.append("g").attr("class", "ctx-summary").style("cursor", "pointer");
    g.append("rect").attr("x", x0).attr("y", top).attr("width", x1 - x0).attr("height", h)
      .attr("fill", "rgba(255, 255, 255, 0.01)").attr("stroke", "#b3a692").attr("stroke-width", 0.6).attr("stroke-dasharray", "3 3");
    const label = t("evolution.chart.remaining", { count: summary.orgs.length });
    g.append("text").attr("x", x0 + 8).attr("y", top + 14).attr("font-size", 13).style("font-family", LEVEL_FONT_FAMILY)
      .attr("fill", "#756156").text(label);
    const bx = x0 + 8 + textWidth(label, 13) + 8, bw = textWidth(t("evolution.chart.expandSummary"), 10) + 12;
    g.append("rect").attr("x", bx).attr("y", top + 4).attr("width", bw).attr("height", 13).attr("rx", 6.5).attr("fill", "#918069");
    g.append("text").attr("x", bx + 6).attr("y", top + 13.6).attr("font-size", 10).attr("fill", "#fbf8f1").text(t("evolution.chart.expandSummary"));
    for (const entry of summary.labels) {
      const ly = top + CTX_SUMMARY_HEAD + entry.lane * laneH;
      const mid = ly + laneH / 2 - 1;
      const item = g.append("g").attr("class", "ctx-label").attr("data-entity-id", entry.org.id)
        .on("click", (event) => { event.stopPropagation(); selectOrg(entry.org.id, { toggle: event.shiftKey }); });
      hoverDetails.set(item.node(), { enter: () => item.raise() });
      const nameW = textWidth(entry.org.title, TYPE.note);
      item.append("text").attr("class", "ctx-name").attr("x", Math.min(entry.x0, x(END) - nameW - 4)).attr("y", ly - 1)
        .attr("font-size", TYPE.note).style("font-family", LEVEL_FONT_FAMILY).text(entry.org.title);
      item.append("title").text(`${entry.org.title}：${entry.org.intervals.map((span) => `${span.startLabel || Math.floor(span.start)}—${span.endLabel || Math.floor(span.end)}`).join("；")}`);
      item.append("rect").attr("x", entry.x0).attr("y", ly).attr("width", Math.max(entry.x1 - entry.x0, 4)).attr("height", laneH)
        .attr("fill", "rgba(255, 255, 255, 0.01)");
      for (const span of entry.org.intervals) {
        const a = x(span.start), b = x(span.end);
        if (b - a > 0.5) item.append("line").attr("x1", a).attr("x2", b).attr("y1", mid).attr("y2", mid)
          .attr("stroke", "#ddd5c7").attr("stroke-width", 2).attr("stroke-linecap", "butt");
      }
    }
    g.append("title").text(t("evolution.chart.remainingTip", { count: summary.orgs.length, orgs: summary.orgs.map((org) => org.title).join("、") }));
    g.on("click", (event) => { event.stopPropagation(); directState.ctxExpanded = true; runtime.animateNext = true; draw(runtime.lastData); });
  }
  // ── 行位：主带各算一块，直属各组按行；相邻行位首尾相接，铺满纵向
  const slotTops = [...new Set(bands.flatMap((band) => band.virtualNodeId
    ? band.items.map((item) => itemByOrg.get(item.org.id)?.y).filter((y) => y != null)
    : [band.y]))].sort((a, b) => a - b);
  const slotHeight = slotTops.map((top, index) => (slotTops[index + 1] ?? bottom) - top);
  const slotOf = (y) => { let lo = 0; for (let i = 0; i < slotTops.length; i += 1) if (slotTops[i] <= y + 0.5) lo = i; return lo; };
  // 跟着行走的元素：色带、名称、注记、收展按钮（跨好几行的大块不动）
  const movers = [];
  const fanMovers = [];
  const collectMovers = (node) => {
    if (node.__ribbon) { fanMovers.push({ node, slot: slotOf(node.__ribbon.args[4]) }); return; }
    if (node.classList.contains("parent-ribbon-body")) return;
    // 图底的“时间未载”“取消聚焦”按钮不属于任何一行，悬停重排时不能跟着末行挪进“其余 N 个机构”框里
    if (node.parentNode?.classList?.contains("direct-toggles") && !node.hasAttribute("data-entity-id")) return;
    let box;
    try { box = node.getBBox(); } catch { return; }
    if (!box.width && !box.height) return;
    // “其余 N 个机构”收起框整块跟着它起头的那一行让位，框里的标题、“＋展开”和名签不拆开挪
    if (node.classList?.contains("ctx-summary")) { movers.push({ node, slot: slotOf(box.y + 1) }); return; }
    const slot = slotOf(box.y + box.height / 2);
    if (box.height > slotHeight[slot] + 6) {
      if (node.tagName === "g" && !node.hasAttribute("data-entity-id") && !node.classList.contains("family-frame")) [...node.children].forEach(collectMovers);
      return;
    }
    movers.push({ node, slot });
  };
  for (const layer of root.node().children) {
    if (layer.matches(".grid-layer, .overlay-layer, .top-event-notes, .far-links")) continue;
    [...layer.children].forEach(collectMovers);
  }
  const fixedFamilySlots = new Set();
  const familyRanges = [];
  for (const frame of root.node().querySelectorAll(".family-frame")) {
    let box;
    try { box = frame.getBBox(); } catch { continue; }
    const slot = slotOf(box.y + box.height / 2);
    if (box.height <= slotHeight[slot] + 6) continue;
    const range = [slotOf(box.y), slotOf(box.y + box.height - 0.5)];
    familyRanges.push(range);
    for (let i = range[0]; i <= range[1]; i++) fixedFamilySlots.add(i);
  }
  // Geometry reads above include family frames; only now invalidate styles.
  for (const { node } of movers) node.classList.add("row-mover");
  let shiftOfSlot = new Map();
  rowShift = (y) => shiftOfSlot.get(slotOf(y)) || 0;
  const applyShift = () => {
    for (const { node, slot } of movers) node.style.transform = shiftOfSlot.get(slot) ? `translate(0px, ${shiftOfSlot.get(slot)}px)` : "";
    const animateFan = svg.node().classList.contains("hover-anim") && typeof d3?.interpolateString === "function";
    for (const { node, slot } of fanMovers) {
      const { build, args } = node.__ribbon;
      const dy = shiftOfSlot.get(slot) || 0;
      const targetD = build(args[0], args[1], args[2], args[3], args[4] + dy, args[5] + dy);
      if (animateFan) {
        const fromD = node.getAttribute("d") || targetD;
        d3.select(node).interrupt("fan-shift").transition("fan-shift").duration(600).ease(d3.easeCubicInOut)
          .attrTween("d", () => d3.interpolateString(fromD, targetD));
      } else {
        node.setAttribute("d", targetD);
      }
    }
    svg.node().classList.toggle("is-reordered", shiftOfSlot.size > 0);
  };
  // 按《多下级机构聚合与分层展开方案》§1.2 取消悬停纵向重排（保留接口与 movers 几何采集供测试契约兼容）
  reorderRows = () => {
    clearTimeout(runtime.reorderTimer);
    pendingReorder = false;
    return false;
  };
  restSelection();   // 重画后旧的高亮已随旧元素清掉：有选中的重新聚焦，没有就复位，免得整图虚化
  // ?hover=机构名：打开时即聚焦该机构（核对与截图用）
  const askedHover = new URLSearchParams(window.location.search).get("hover");
  if (askedHover && sideState.selected == null && model.orgByTitle.get(askedHover)) (hovering = true, focusWithLinks)(model.orgByTitle.get(askedHover).id);
  runtime.disposeHoverIntent = bindHoverIntent(svg.node(), {
    initialId: hovering ? model.orgByTitle.get(askedHover)?.id : null,
    focus: (id, options) => { hovering = true; focusWithLinks(id, options); },
    restore: () => { hideTooltip(); restSelection(); },
    resolveTarget: target => {
      if (!root.node().contains(target)) return null;
      // 关系卡片属于当前聚焦的连线，不能按空白退出，否则无法点击原文。
      if (target.closest?.('.link-kind-pill, .link-card, .staff-toggle, .band-joint, .staff-diamond')) return { keepCurrent: true };
      const owner = target.closest?.('.staff-row, .staff-header, .staff-change, .event-note-mark, text[data-full], .external-endpoint-badge, .band, .ctx-label, .direct-toggles > g[data-entity-id]');
      const rawId = owner?.closest('[data-entity-id]')?.getAttribute('data-entity-id');
      if (rawId == null) return null;
      return { id: Number(rawId), reorder: false, detail: hoverDetails.get(owner) };
    },
  });
  runtime.zoomCtx = { width, axisY, plotLeft, plotRight, x, invert, root, paintHistory, hint };
  applyZoom(true);
  applySideFocus();
  drawStaffToggle(root);
  const rows = new Map();
  for (const item of itemByOrg.values()) rows.set(item.org.id, { y: item.y, y0: item.y - 1, y1: item.y + item.h + NOTE_ROW + 1 });
  for (const band of bands) for (const org of band.lanes) if (!rows.has(org.id)) rows.set(org.id, { y: band.y, y0: band.y - 1, y1: band.y + band.fullH + 1 });
  const rowOf = (y) => [...rows].find(([, row]) => y >= row.y0 && y < row.y1)?.[0] ?? null;
  const body = branchLayer.select(".parent-ribbon-body");
  const fans = new Map();
  branchLayer.selectAll("path.hierarchy-join").each(function () {
    try { const id = this.hasAttribute("data-entity-id") ? Number(this.getAttribute("data-entity-id")) : rowOf(this.getPointAtLength(this.getTotalLength() / 2).y); if (id != null) fans.set(id, this.getAttribute("d")); } catch { /* 空路径 */ }
  });
  runtime.renderInfo = { root: root.node(), width, plotLeft, available: plotRight - plotLeft, axisY, rows, rowOf, fans,
    rootBody: body.empty() ? null : { y: +body.attr("y"), height: +body.attr("height") } };
}
