/**
 * 宋代机构沿革统一视觉编码库（evolution_encoding.js）
 *
 * 从《机构演变分类》与《复杂 case》规范示意图抽象出的纯数据驱动视觉语法，
 * 供第 1/2 层（layered_renderer.js）与第 3 层单体详图（renderer.js）共同调用，零机构/年份硬编码：
 *
 * 1. 角色色系（全直边 rx="0"）：
 *    - 主机构 / 根父框：赭褐 `#e0d2bc`（改名阶梯 `#ddceb6` → `#e7dbc6` → `#f1e8d8`），边 `#7a583b`，字 `#3c2410`
 *    - 内嵌子机构 / 叠卡：宣纸白 `#faf6ed`（深层 `#fcfaf4`），边 `#8a5832`，字 `#442812`
 *    - 外部独立机构 / 上级外袖框 / 改置新体：青绿 `#cdd9cb`，边 `#566a52`，字 `#263622`
 *    - 多源合成新机构（>=2 来源合并）：淡缥灰青 `#dde5ea`，边 `#5c707e`，字 `#253642`
 *    - 多头统属（同刻 >=2 上级共辖）：赭褐 × 青绿 45° 斜纹交集带
 * 2. 存续与端面编码：
 *    - 始置 / 复置左端：双竖线（外 `#563418` 2.05px + 内 `+3.4px` 0.85px）
 *    - 起止未载（possible）：保持实底色，仅外轮廓以 `4.2 2.8` 虚线勾边
 *    - 永久废止 / 暂罢右端：齐高朱红竖杠 `#9e3b28`（2.25px）
 *    - 改置结束右端：齐高赭红竖杠 `#924c34`（1.8px）
 *    - 暂罢复置空窗：上下双平行细虚线桥（`#8c735b` 0.9px，`2.4 3.2`）
 *    - 延续至宋末 / 未载罢废：右端统一 SVG 羽化遮罩（同时淡出底色与边线）
 * 3. 结构变化流转：
 *    - 改名：连续条带 + 尖角 `>` 折缝（`#9b3f2b` 1.2px）
 *    - 合并 / 并入 / 分拆 / 改置 / 改隶：实心平滑三次贝塞尔 S 形弯带 + 平行上下边线
 * 4. 规范事件微标（`#9b3f2b`）：○ 始置、◎ 复置、■ 废止、□ 改置、◐ 改名、▼ 并入/合并、▲ 分拆、▶ 改隶、◇ 职事/编制
 */
import { EPS } from "./model.js";

export const NORM = {
  rootFill: "#e0d2bc",
  rootShades: ["#ddceb6", "#e7dbc6", "#f1e8d8"],
  rootStroke: "#7a583b",
  rootText: "#3c2410",

  subFill: "#faf6ed",
  subDeepFill: "#fcfaf4",
  subRenamedFill: "#f1e8d8",
  subBackFill: "#efe6d6",
  subStroke: "#8a5832",
  subText: "#442812",

  extFill: "#cdd9cb",
  extStroke: "#566a52",
  extStartStroke: "#3e5239",
  extText: "#263622",

  synthFill: "#dde5ea",
  synthStroke: "#5c707e",
  synthText: "#253642",

  staffFill: "#ebd3a8",
  staffSubFill: "#f4e5c8",
  staffStroke: "#8a5832",

  startBar: "#563418",
  abolishBar: "#9e3b28",
  reorgBar: "#924c34",
  reorgEdge: "#696044",
  accent: "#9b3f2b",
  gapDash: "#8c735b",

  axisRule: "#563905",
  axisText: "#5f4c3c",
  guideLine: "#8b7965",
  paper: "#f6f3eb",

  yearFont: '"Times New Roman", "Songti SC", "STSong", serif',
};

export const EXT_SLEEVE_PALETTE = {
  bg: NORM.extFill,
  head: NORM.extFill,
  border: NORM.extStroke,
  ink: NORM.extText,
};

const EXIST_FADE = { presumed: 0.62, weak: 0.28 };

/**
 * 向 SVG `<defs>` 注入统一编码所需的羽化遮罩、S 形流转渐变与多头统属斜纹图案。
 */
export function installNormDefs(defs, {
  width,
  height,
  plotLeft,
  plotRight,
  idPrefix = "norm",
} = {}) {
  const safeW = Math.max(100, Number(width) || 1200);
  const safeH = Math.max(100, Number(height) || 800);
  const pLeft = Number.isFinite(plotLeft) ? plotLeft : 0;
  const pRight = Number.isFinite(plotRight) ? plotRight : safeW;

  const fadeGrad = defs.append("linearGradient")
    .attr("id", `${idPrefix}-fade-mask-grad`)
    .attr("x1", "0%").attr("y1", "0%").attr("x2", "100%").attr("y2", "0%");
  fadeGrad.append("stop").attr("offset", "0%").attr("stop-color", "#ffffff").attr("stop-opacity", 1);
  fadeGrad.append("stop").attr("offset", "45%").attr("stop-color", "#ffffff").attr("stop-opacity", 0.58);
  fadeGrad.append("stop").attr("offset", "100%").attr("stop-color", "#ffffff").attr("stop-opacity", 0);

  const fadeW = Math.min(54, Math.max(28, (pRight - pLeft) * 0.05));
  const fadeStart = Math.max(pLeft, pRight - fadeW);
  const rightMask = defs.append("mask")
    .attr("id", `${idPrefix}-right-fade-mask`)
    .attr("maskUnits", "userSpaceOnUse")
    .attr("x", 0).attr("y", 0)
    .attr("width", safeW + 40).attr("height", safeH + 40);
  rightMask.append("rect")
    .attr("x", 0).attr("y", 0)
    .attr("width", fadeStart).attr("height", safeH + 40)
    .attr("fill", "#ffffff");
  rightMask.append("rect")
    .attr("x", fadeStart).attr("y", 0)
    .attr("width", fadeW + 4).attr("height", safeH + 40)
    .attr("fill", `url(#${idPrefix}-fade-mask-grad)`);

  const addGrad = (suffix, c0, c1) => {
    const g = defs.append("linearGradient")
      .attr("id", `${idPrefix}-${suffix}`)
      .attr("x1", "0%").attr("y1", "0%").attr("x2", "100%").attr("y2", "0%");
    g.append("stop").attr("offset", "0%").attr("stop-color", c0);
    g.append("stop").attr("offset", "100%").attr("stop-color", c1);
  };
  addGrad("grad-reorg", "#e2d4bd", "#cfdac9");
  addGrad("grad-merge", "#faf6ed", "#e7dbc6");
  addGrad("grad-split", "#e0d2bc", "#faf6ed");
  addGrad("grad-synth", "#faf6ed", "#dde5ea");

  const dualHatch = defs.append("pattern")
    .attr("id", `${idPrefix}-dual-hatch`)
    .attr("width", 8).attr("height", 8)
    .attr("patternUnits", "userSpaceOnUse")
    .attr("patternTransform", "rotate(45)");
  dualHatch.append("rect").attr("x", 0).attr("y", 0).attr("width", 4).attr("height", 8).attr("fill", NORM.rootFill);
  dualHatch.append("rect").attr("x", 4).attr("y", 0).attr("width", 4).attr("height", 8).attr("fill", NORM.extFill);

  return {
    rightFadeMaskId: `${idPrefix}-right-fade-mask`,
    dualHatchId: `${idPrefix}-dual-hatch`,
    idPrefix,
  };
}

/**
 * 切分某存续区间内的 `possible`（起止未载）与确定像素分段。
 */
export function splitPossiblePixelRanges(existence, span, x, x0, x1) {
  const raw = (existence || [])
    .filter((part) => part.state === "possible" && part.end > span.start + EPS && part.start < span.end - EPS)
    .map((part) => [
      part.start <= span.start + EPS ? x0 : Math.max(x0, x(part.start)),
      part.end >= span.end - EPS ? x1 : Math.min(x1, x(part.end)),
    ])
    .filter(([a, b]) => b > a + 0.5)
    .sort((a, b) => a[0] - b[0]);
  const dashed = [];
  for (const seg of raw) {
    const last = dashed.at(-1);
    if (last && seg[0] <= last[1] + 0.5) last[1] = Math.max(last[1], seg[1]);
    else dashed.push([...seg]);
  }
  const solid = [];
  let cursor = x0;
  for (const [a, b] of dashed) {
    if (a > cursor + 0.5) solid.push([cursor, a]);
    cursor = Math.max(cursor, b);
  }
  if (cursor < x1 - 0.5) solid.push([cursor, x1]);
  return { dashed, solid };
}

/**
 * 判定机构某存续段起点是否有明确始置/复置记载（数据驱动，绝不误对宋初沿置画双竖线）。
 */
export function hasExplicitStartMark(org, span, segIndex = 0) {
  if (segIndex > 0) return true;
  return (org?.events || []).some(
    (ev) => (ev.type === "establish" || ev.type === "restore")
      && Number.isFinite(ev.moment)
      && Math.abs(ev.moment - span.start) <= 0.65,
  );
}

/**
 * 判定机构某存续段右端是否因改置而终结（数据驱动）。
 */
export function endsWithReorganize(org, span) {
  return (org?.events || []).some(
    (ev) => ev.type === "reorganize"
      && Number.isFinite(ev.moment)
      && Math.abs(ev.moment - span.end) <= 0.65,
  );
}

/**
 * 在两段不连续存续空窗间绘制规范「暂罢复置」上下双平行细虚线桥（严禁单根中轴虚线）。
 */
export function drawDisjointBridge(host, x0, x1, y0, y1, {
  stroke = NORM.gapDash,
  opacity = 0.66,
} = {}) {
  if (!(x1 - x0 > 3.5)) return;
  const gx0 = x0 + 2;
  const gx1 = x1 - 2;
  for (const py of [y0, y1]) {
    host.append("line")
      .attr("class", "layered-disjoint-bridge norm-disjoint-bridge")
      .attr("x1", gx0).attr("x2", gx1)
      .attr("y1", py).attr("y2", py)
      .attr("stroke", stroke)
      .attr("stroke-opacity", opacity)
      .attr("stroke-width", 0.9)
      .attr("stroke-dasharray", "2.4 3.2");
  }
}

/**
 * 绘制始置/复置左端规范双竖线（外粗 2.05px + 内细 `+3.4px` 0.85px）。
 */
export function drawStartDoubleBar(host, x0, y0, y1, width, {
  outerStroke = NORM.startBar,
  innerStroke = NORM.subStroke,
} = {}) {
  host.append("line")
    .attr("class", "norm-start-outer")
    .attr("x1", x0).attr("x2", x0)
    .attr("y1", y0 - 0.5).attr("y2", y1 + 0.5)
    .attr("stroke", outerStroke)
    .attr("stroke-width", 2.05);
  if (width >= 7) {
    host.append("line")
      .attr("class", "norm-start-inner")
      .attr("x1", x0 + 3.4).attr("x2", x0 + 3.4)
      .attr("y1", y0 + 0.4).attr("y2", y1 - 0.4)
      .attr("stroke", innerStroke)
      .attr("stroke-width", 0.85);
  }
}

/**
 * 绘制永久废止 / 暂罢右端规范齐高朱红竖杠（`#9e3b28` 2.25px）或改置赭红竖杠（`#924c34` 1.8px）。
 */
export function drawEndCapBar(host, x1, y0, y1, kind = "abolish") {
  const isReorg = kind === "reorganize";
  host.append("line")
    .attr("class", isReorg ? "reorg-end norm-end-bar" : "abolish-end norm-end-bar")
    .attr("x1", x1).attr("x2", x1)
    .attr("y1", y0 - 0.5).attr("y2", y1 + 0.5)
    .attr("stroke", isReorg ? NORM.reorgBar : NORM.abolishBar)
    .attr("stroke-width", isReorg ? 1.8 : 2.25);
}

/**
 * 按统一规范绘制单条机构的真实存续段（strict `rx="0"`，含实底虚边 `possible`、始置双竖线、
 * 暂罢双细虚线桥与废止/改置竖杠）。
 */
export function drawNormBar(host, defs, org, x, y, h, prefix, {
  selected = false,
  fill = NORM.subFill,
  stroke = NORM.subStroke,
  startStroke = NORM.startBar,
  clampLeft = -Infinity,
  clampRight = Infinity,
  isPermanentlyAbolished = false,
  openRight = false,
  omitLeftBorder = false,
} = {}) {
  const realSpans = (org?.intervals || []).filter((span) => !span.displayOnly && span.end > span.start + EPS);
  let firstX0 = Infinity;
  let lastX1 = -Infinity;
  const segments = [];
  const strokeColor = selected ? NORM.abolishBar : stroke;
  const strokeW = selected ? 1.55 : 1.15;

  realSpans.forEach((span, idx) => {
    const rawX0 = x(span.start);
    const rawX1 = x(span.end);
    const x0 = Math.max(clampLeft, rawX0);
    const x1 = Math.min(clampRight, Math.max(x0 + 3, rawX1));
    if (x1 <= x0 + 0.5) return;
    const w = x1 - x0;
    firstX0 = Math.min(firstX0, x0);
    lastX1 = Math.max(lastX1, x1);
    segments.push({ x0, x1, w, span });

    // 1. 实底色条带（strict rx="0"，stroke="none"；仅 presumed/weak 轻淡底色，不洗白 possible）
    const fillRect = host.append("rect")
      .attr("class", "layered-bar-rect norm-fill-rect")
      .attr("x", x0).attr("y", y)
      .attr("width", w).attr("height", h)
      .attr("fill", fill)
      .attr("stroke", "none");

    const fades = (org.existence || []).filter(
      (part) => EXIST_FADE[part.state] != null && part.end > span.start + EPS && part.start < span.end - EPS,
    );
    if (fades.length && defs) {
      const maskId = `${prefix}-fade-${org.id}-${idx}`;
      const mask = defs.append("mask").attr("id", maskId).attr("maskUnits", "userSpaceOnUse")
        .attr("x", x0 - 2).attr("y", y - 2).attr("width", w + 4).attr("height", h + 4);
      mask.append("rect").attr("x", x0 - 2).attr("y", y - 2).attr("width", w + 4).attr("height", h + 4).attr("fill", "#fff");
      for (const part of fades) {
        const fx0 = Math.max(x0 - 2, x(part.start));
        const fx1 = Math.min(x1 + 2, x(part.end));
        if (fx1 <= fx0) continue;
        const level = Math.round(255 * EXIST_FADE[part.state]);
        mask.append("rect").attr("x", fx0).attr("y", y - 2).attr("width", fx1 - fx0).attr("height", h + 4)
          .attr("fill", `rgb(${level},${level},${level})`);
      }
      fillRect.attr("mask", `url(#${maskId})`);
    }

    // 2. 上下边线（确定段实线 / 起年未载段 4.2 2.8 虚线）
    const { dashed, solid } = splitPossiblePixelRanges(org.existence, span, x, x0, x1);
    const possibleAtLeft = dashed.some(([a]) => a <= x0 + 0.8);
    const possibleAtRight = dashed.some(([, b]) => b >= x1 - 0.8);

    for (const [a, b] of solid) {
      host.append("line").attr("x1", a).attr("x2", b).attr("y1", y).attr("y2", y)
        .attr("stroke", strokeColor).attr("stroke-width", strokeW);
      host.append("line").attr("x1", a).attr("x2", b).attr("y1", y + h).attr("y2", y + h)
        .attr("stroke", strokeColor).attr("stroke-width", strokeW);
    }
    for (const [a, b] of dashed) {
      host.append("line").attr("x1", a).attr("x2", b).attr("y1", y).attr("y2", y)
        .attr("stroke", strokeColor).attr("stroke-width", strokeW).attr("stroke-dasharray", "4.2 2.8");
      host.append("line").attr("x1", a).attr("x2", b).attr("y1", y + h).attr("y2", y + h)
        .attr("stroke", strokeColor).attr("stroke-width", strokeW).attr("stroke-dasharray", "4.2 2.8");
    }

    // 3. 左端标记
    if (!(omitLeftBorder && idx === 0)) {
      if (possibleAtLeft) {
        host.append("line").attr("x1", x0).attr("x2", x0).attr("y1", y).attr("y2", y + h)
          .attr("stroke", strokeColor).attr("stroke-width", strokeW).attr("stroke-dasharray", "4.2 2.8");
      } else if (hasExplicitStartMark(org, span, idx)) {
        drawStartDoubleBar(host, x0, y, y + h, w, {
          outerStroke: selected ? NORM.abolishBar : startStroke,
          innerStroke: strokeColor,
        });
      } else {
        host.append("line").attr("x1", x0).attr("x2", x0).attr("y1", y).attr("y2", y + h)
          .attr("stroke", strokeColor).attr("stroke-width", strokeW);
      }
    }

    // 4. 右端标记
    const isLast = idx === realSpans.length - 1;
    if (!isLast || isPermanentlyAbolished) {
      drawEndCapBar(host, x1, y, y + h, "abolish");
    } else if (endsWithReorganize(org, span) && !openRight) {
      drawEndCapBar(host, x1, y, y + h, "reorganize");
    } else if (!openRight) {
      host.append("line").attr("x1", x1).attr("x2", x1).attr("y1", y).attr("y2", y + h)
        .attr("stroke", strokeColor).attr("stroke-width", strokeW)
        .attr("stroke-dasharray", possibleAtRight ? "4.2 2.8" : null);
    }
  });

  // 5. 暂罢复置双细虚线桥
  for (let i = 1; i < segments.length; i += 1) {
    drawDisjointBridge(host, segments[i - 1].x1, segments[i].x0, y, y + h);
  }

  const bestSeg = segments.length
    ? segments.reduce((best, cur) => (cur.w > best.w ? cur : best), segments[0])
    : null;
  return { firstX0, lastX1, segments, bestSeg };
}

/**
 * 绘制规范改名尖角 `>` 折缝（自动覆盖直竖接缝，严禁蓝色圆形徽标）。
 */
export function drawRenameChevron(host, seamX, y0, y1, {
  leftFill = NORM.subFill,
  inferred = false,
  stroke = NORM.accent,
  strokeWidth = 1.2,
} = {}) {
  const h = y1 - y0;
  if (!(h > 3)) return null;
  const cy = (y0 + y1) / 2;
  const halfY = Math.min(4.6, h * 0.28);
  const dx = Math.min(4.6, h * 0.28);
  const g = host.append("g").attr("class", "rename-chevron-seam norm-chevron");
  g.append("path")
    .attr("d", `M${seamX - 0.6},${cy - halfY} L${seamX + dx},${cy} L${seamX - 0.6},${cy + halfY} Z`)
    .attr("fill", leftFill)
    .attr("stroke", "none");
  g.append("path")
    .attr("d", `M${seamX},${y0} L${seamX},${cy - halfY} L${seamX + dx},${cy} L${seamX},${cy + halfY} L${seamX},${y1}`)
    .attr("fill", "none")
    .attr("stroke", stroke)
    .attr("stroke-width", strokeWidth)
    .attr("stroke-dasharray", inferred ? "3 2" : null);
  return g;
}

/**
 * 计算严格等宽同心的「双圆弧 / 圆弧-切线-圆弧」S 形流转几何（纯欧氏几何闭合解，零贝塞尔不对称畸变）：
 * - 对同一偏移组内所有边线共享完全相同的两处圆心 (C1, C2) 与切角 α，每条边仅按自身距组中心的法向距离 d
 *   取半径 R1 = R - s*d、R2 = R + s*d；
 * - 起点 x0 与终点 x1 处严格水平相切，全段垂直带厚与相邻平行带间隙保持 100% 恒定。
 */
export function computeBiArcParams(dx, dy, maxAbsOffset = 0) {
  const safeDx = Math.max(1, dx);
  const D = Math.abs(dy);
  const s = dy >= 0 ? 1 : -1;
  if (D < 0.8) {
    return { straight: true, s, dx: safeDx, D: 0, R: Infinity, alpha: 0, sinA: 0, cosA: 1, L: safeDx };
  }
  const a = safeDx / 2;
  const b = D / 2;
  // 纯双圆弧（L=0）：R = (a^2 + b^2) / (2b)，在 b <= 0.90*a 且 R > maxAbsOffset + 4 时直接成立
  const pureR = (a * a + b * b) / (2 * b);
  if (b <= a * 0.9 && pureR > maxAbsOffset + 4) {
    const sinA = Math.min(1, a / pureR);
    const cosA = Math.max(-1, 1 - b / pureR);
    return { straight: false, s, dx: safeDx, D, R: pureR, alpha: Math.atan2(sinA, cosA), sinA, cosA, L: 0 };
  }
  // 陡落差或极厚平行束：插入一段斜直切线 L，确保两处同心圆弧半径严格大于 maxAbsOffset + 3 且不折返
  const beta = Math.atan2(D, safeDx);
  const alpha = Math.min(Math.PI * 0.44, Math.max(beta + 0.14, Math.PI * 0.25));
  const sinA = Math.sin(alpha);
  const cosA = Math.cos(alpha);
  const denom = Math.max(1e-4, 2 * (1 - cosA));
  let R = (safeDx * sinA - D * cosA) / denom;
  let L = (D * sinA - safeDx * (1 - cosA)) / (1 - cosA);
  if (!(R > maxAbsOffset + 3) || L < 0) {
    // 若束极厚无法共用单圆心，则回退至单条带自身同心双圆弧所需的最小安全半径
    const fallbackR = Math.max(pureR, maxAbsOffset + 4);
    const fSin = Math.min(0.98, a / fallbackR);
    const fCos = Math.sqrt(Math.max(0, 1 - fSin * fSin));
    return { straight: false, s, dx: safeDx, D, R: fallbackR, alpha: Math.asin(fSin), sinA: fSin, cosA: fCos, L: 0, independent: true };
  }
  return { straight: false, s, dx: safeDx, D, R, alpha, sinA, cosA, L };
}

/**
 * 依据 `computeBiArcParams` 生成单条边线从 `(x0, y0)` 到 `(x1, y1)` 的同心圆弧 SVG 路径片段。
 * `reverse = true` 时生成从 `(x1, y1)` 返回 `(x0, y0)` 的反向路径片段，用于闭合实心弯带填充。
 */
export function buildBiArcEdgeSegment(x0, x1, y0, y1, {
  groupCenterY0 = null,
  groupDy = null,
  params = null,
  reverse = false,
  includeMove = true,
} = {}) {
  const dx = x1 - x0;
  const dy = groupDy != null ? groupDy : (y1 - y0);
  const offset = groupCenterY0 != null ? (y0 - groupCenterY0) : 0;
  const p = params || computeBiArcParams(dx, dy, Math.abs(offset));

  if (p.straight || Math.abs(y1 - y0) < 0.8) {
    if (reverse) return includeMove ? `M${x1},${y1} L${x0},${y0}` : `L${x0},${y0}`;
    return includeMove ? `M${x0},${y0} L${x1},${y1}` : `L${x1},${y1}`;
  }

  // 若组参数因束厚退化或本边自身落差与组落差不等，改用本边自身精确双圆弧保证严丝合缝落在 (x1, y1)
  if (p.independent || Math.abs((y1 - y0) - dy) > 0.5) {
    const selfP = computeBiArcParams(dx, y1 - y0, 0);
    if (selfP.straight) {
      if (reverse) return includeMove ? `M${x1},${y1} L${x0},${y0}` : `L${x0},${y0}`;
      return includeMove ? `M${x0},${y0} L${x1},${y1}` : `L${x1},${y1}`;
    }
    const { s, R, sinA, cosA, L } = selfP;
    const p1x = x0 + R * sinA;
    const p1y = y0 + s * R * (1 - cosA);
    const p2x = x1 - R * sinA;
    const p2y = y1 - s * R * (1 - cosA);
    const sw1 = s > 0 ? 1 : 0;
    const sw2 = s > 0 ? 0 : 1;
    if (!reverse) {
      const seg = `A${R},${R} 0 0 ${sw1} ${p1x},${p1y}${L > 0.2 ? ` L${p2x},${p2y}` : ""} A${R},${R} 0 0 ${sw2} ${x1},${y1}`;
      return includeMove ? `M${x0},${y0} ${seg}` : seg;
    }
    const seg = `A${R},${R} 0 0 ${1 - sw2} ${p2x},${p2y}${L > 0.2 ? ` L${p1x},${p1y}` : ""} A${R},${R} 0 0 ${1 - sw1} ${x0},${y0}`;
    return includeMove ? `M${x1},${y1} ${seg}` : seg;
  }

  const { s, R, sinA, cosA, L } = p;
  const r1 = Math.max(2, R - s * offset);
  const r2 = Math.max(2, R + s * offset);
  const p1x = x0 + r1 * sinA;
  const p1y = y0 + s * r1 * (1 - cosA);
  const p2x = x1 - r2 * sinA;
  const p2y = y1 - s * r2 * (1 - cosA);
  const sw1 = s > 0 ? 1 : 0;
  const sw2 = s > 0 ? 0 : 1;
  if (!reverse) {
    const seg = `A${r1},${r1} 0 0 ${sw1} ${p1x},${p1y}${L > 0.2 ? ` L${p2x},${p2y}` : ""} A${r2},${r2} 0 0 ${sw2} ${x1},${y1}`;
    return includeMove ? `M${x0},${y0} ${seg}` : seg;
  }
  const seg = `A${r2},${r2} 0 0 ${1 - sw2} ${p2x},${p2y}${L > 0.2 ? ` L${p1x},${p1y}` : ""} A${r1},${r1} 0 0 ${1 - sw1} ${x0},${y0}`;
  return includeMove ? `M${x1},${y1} ${seg}` : seg;
}

/**
 * 保留供单测与渐进过渡使用的同心控制点偏移公式（向后兼容导出）。
 */
export function concentricBendControlX(sx, tx, dy, offsetFromCenter) {
  const dx = Math.max(1, tx - sx);
  const midX = (sx + tx) / 2;
  if (Math.abs(dy) < 0.5 || Math.abs(offsetFromCenter) < 0.1) return midX;
  const theta = Math.atan2(1.5 * dy, dx);
  const rawShift = -(offsetFromCenter / 1.5) * Math.tan(theta / 2);
  const maxShift = dx * 0.34;
  return midX + Math.max(-maxShift, Math.min(maxShift, rawShift));
}

/**
 * 绘制规范实心等宽同心 S 形流转弯带（合并 / 并入 / 分拆 / 改置 / 改隶共用同一套几何）：
 * - 当左右高度相等时使用严格同心双圆弧（`buildBiArcEdgeSegment`），全段垂直带宽零压扁；
 * - 当左右高度不等（如变宽合流/分流）时使用对称光滑三次贝塞尔过渡。
 */
export function drawFlowRibbon(host, {
  sx,
  sy0,
  sy1,
  tx,
  ty0,
  ty1,
  kind = "merge",
  synthTarget = false,
  inferred = false,
  idPrefix = "norm",
  fill = null,
  stroke = null,
  strokeWidth = 1.18,
  opacity = 1,
  groupCenterY0 = null,
  groupDy = null,
} = {}) {
  const sameHeight = Math.abs((sy1 - sy0) - (ty1 - ty0)) < 0.8;
  const cy0 = (sy0 + sy1) / 2;
  const cy1 = (ty0 + ty1) / 2;
  const refCenter = groupCenterY0 != null ? groupCenterY0 : cy0;
  const refDy = groupDy != null ? groupDy : (cy1 - cy0);

  let fillD;
  let edgeD;
  if (sameHeight && tx > sx + 2) {
    const maxOff = Math.max(Math.abs(sy0 - refCenter), Math.abs(sy1 - refCenter));
    const params = computeBiArcParams(tx - sx, refDy, maxOff);
    const topSeg = buildBiArcEdgeSegment(sx, tx, sy0, ty0, { groupCenterY0: refCenter, groupDy: refDy, params, includeMove: false });
    const botSeg = buildBiArcEdgeSegment(sx, tx, sy1, ty1, { groupCenterY0: refCenter, groupDy: refDy, params, includeMove: false });
    const botRev = buildBiArcEdgeSegment(sx, tx, sy1, ty1, { groupCenterY0: refCenter, groupDy: refDy, params, reverse: true, includeMove: false });
    fillD = `M${sx - 0.6},${sy0} L${sx},${sy0} ${topSeg} L${tx + 0.6},${ty0} L${tx + 0.6},${ty1} L${tx},${ty1} ${botRev} L${sx - 0.6},${sy1} Z`;
    edgeD = `M${sx},${sy0} ${topSeg} M${sx},${sy1} ${botSeg}`;
  } else {
    const midX = (sx + tx) / 2;
    fillD = `M${sx - 0.6},${sy0} C${midX},${sy0} ${midX},${ty0} ${tx + 0.6},${ty0} L${tx + 0.6},${ty1} C${midX},${ty1} ${midX},${sy1} ${sx - 0.6},${sy1} Z`;
    edgeD = `M${sx},${sy0} C${midX},${sy0} ${midX},${ty0} ${tx},${ty0} M${sx},${sy1} C${midX},${sy1} ${midX},${ty1} ${tx},${ty1}`;
  }

  const isReorg = kind === "reorganize";
  const isSplit = kind === "split";
  const isAffil = kind === "affiliation";
  const resolvedFill = fill || (
    isAffil
      ? NORM.subFill
      : isReorg
        ? `url(#${idPrefix}-grad-reorg)`
        : isSplit
          ? `url(#${idPrefix}-grad-split)`
          : synthTarget
            ? `url(#${idPrefix}-grad-synth)`
            : `url(#${idPrefix}-grad-merge)`
  );
  const resolvedStroke = stroke || (
    isReorg
      ? NORM.reorgEdge
      : synthTarget
        ? NORM.synthStroke
        : NORM.subStroke
  );
  const dash = isReorg ? "3.4 2.3" : inferred ? "3.2 2.2" : null;

  const g = host.append("g").attr("class", "layered-internal-ribbon norm-flow-ribbon");
  g.append("path")
    .attr("class", "norm-flow-fill")
    .attr("d", fillD)
    .attr("fill", resolvedFill)
    .attr("fill-opacity", opacity)
    .attr("stroke", "none");
  g.append("path")
    .attr("class", "norm-flow-edge")
    .attr("d", edgeD)
    .attr("fill", "none")
    .attr("stroke", resolvedStroke)
    .attr("stroke-width", strokeWidth)
    .attr("stroke-opacity", isReorg ? opacity * 0.84 : opacity * 0.94)
    .attr("stroke-dasharray", dash);
  return g;
}

/**
 * 绘制上沿平直、下沿在 `[bendX0, bendX1]` 走廊内以同族双圆弧平滑向下展开肩部的上级/承接机构长带
 * （与走廊内全部改隶弯带共享同一套起止横坐标与双圆弧族）。
 */
export function drawExpandingShoulderBand(host, {
  x0,
  x1,
  splitX,
  bendX0 = null,
  bendX1 = null,
  topY,
  preBotY,
  postBotY,
  fill = NORM.extFill,
  stroke = NORM.extStroke,
  dashLeftEnd = x0,
  maskId = null,
  shoulderHalfW = 14,
} = {}) {
  const g = host.append("g").attr("class", "norm-shoulder-band");
  if (maskId) g.attr("mask", `url(#${maskId})`);

  const s0 = bendX0 != null ? Math.max(x0 + 4, bendX0) : Math.max(x0 + 4, splitX - shoulderHalfW);
  const s1 = bendX1 != null ? Math.min(x1 - 4, bendX1) : Math.min(x1 - 4, splitX + shoulderHalfW);

  // 整体实底（strict rx="0"，仅下缘肩部为与走廊弯带同族的平滑双圆弧过渡）
  const flatShoulder = Math.abs(postBotY - preBotY) < 1 || s1 <= s0 + 2;
  const shoulderFwd = flatShoulder ? "" : buildBiArcEdgeSegment(s0, s1, preBotY, postBotY, { includeMove: false });
  const shoulderRev = flatShoulder ? "" : buildBiArcEdgeSegment(s0, s1, preBotY, postBotY, { reverse: true, includeMove: false });
  const fillPath = flatShoulder
    ? `M${x0},${topY} H${x1} V${postBotY} H${x0} Z`
    : `M${x0},${topY} H${x1} V${postBotY} H${s1} ${shoulderRev} H${x0} Z`;
  g.append("path").attr("d", fillPath).attr("fill", fill).attr("stroke", "none");

  // 左侧起年未载三边虚线 + 确定段实线（右端随 mask 柔和羽化，不画右竖线）
  const solidStart = Math.min(s0, Math.max(x0, dashLeftEnd));
  if (solidStart > x0 + 2) {
    g.append("path")
      .attr("d", `M${solidStart},${topY} H${x0} V${preBotY} H${solidStart}`)
      .attr("fill", "none")
      .attr("stroke", stroke)
      .attr("stroke-width", 1.25)
      .attr("stroke-dasharray", "4.2 2.8");
  } else {
    g.append("line")
      .attr("x1", x0).attr("x2", x0).attr("y1", topY).attr("y2", preBotY)
      .attr("stroke", stroke).attr("stroke-width", 1.25);
  }
  g.append("line")
    .attr("x1", solidStart).attr("x2", x1).attr("y1", topY).attr("y2", topY)
    .attr("stroke", stroke).attr("stroke-width", 1.25);

  const botEdge = flatShoulder
    ? `M${solidStart},${postBotY} H${x1}`
    : `M${solidStart},${preBotY} H${s0} ${shoulderFwd} H${x1}`;
  g.append("path")
    .attr("d", botEdge)
    .attr("fill", "none")
    .attr("stroke", stroke)
    .attr("stroke-width", 1.25);

  return g;
}

/**
 * 绘制统一编码规范事件微标（严格对应五类基本变化/合并/隶属/职责/编制规范 SVG）：
 * ○ 始置、◎ 复置、■ 废止、□ 改置、◐ 改名、▼ 并入/合并、▲ 分拆、▶ 改隶、◇ 职事/编制。
 */
export function drawNormEventGlyph(host, kind, cx, cy, { color = NORM.accent } = {}) {
  const g = host.append("g").attr("class", "norm-event-glyph").attr("data-glyph", kind || "event");
  switch (kind) {
    case "establish":
    case "firstSeen":
      g.append("circle").attr("cx", cx).attr("cy", cy).attr("r", 2.6)
        .attr("fill", "none").attr("stroke", color).attr("stroke-width", 1.05);
      break;
    case "restore":
      g.append("circle").attr("cx", cx).attr("cy", cy).attr("r", 2.85)
        .attr("fill", "none").attr("stroke", color).attr("stroke-width", 1.05);
      g.append("circle").attr("cx", cx).attr("cy", cy).attr("r", 1.15)
        .attr("fill", color).attr("stroke", "none");
      break;
    case "abolish":
      g.append("rect").attr("x", cx - 2.25).attr("y", cy - 2.25).attr("width", 4.5).attr("height", 4.5)
        .attr("fill", color).attr("stroke", "none");
      break;
    case "reorganize":
      g.append("rect").attr("x", cx - 2.35).attr("y", cy - 2.35).attr("width", 4.7).attr("height", 4.7)
        .attr("fill", "none").attr("stroke", color).attr("stroke-width", 1.05);
      break;
    case "rename":
      g.append("circle").attr("cx", cx).attr("cy", cy).attr("r", 2.7)
        .attr("fill", "none").attr("stroke", color).attr("stroke-width", 1.05);
      g.append("path").attr("d", `M${cx},${cy - 2.7} A2.7,2.7 0 0 0 ${cx},${cy + 2.7} Z`)
        .attr("fill", color).attr("stroke", "none");
      break;
    case "merge":
    case "incorporate":
      g.append("path").attr("d", `M${cx - 2.7},${cy - 2.1} L${cx + 2.7},${cy - 2.1} L${cx},${cy + 2.6} Z`)
        .attr("fill", color).attr("stroke", "none");
      break;
    case "split":
      g.append("path").attr("d", `M${cx - 2.7},${cy + 2.2} L${cx + 2.7},${cy + 2.2} L${cx},${cy - 2.5} Z`)
        .attr("fill", color).attr("stroke", "none");
      break;
    case "reparent":
    case "affiliation_change":
      g.append("path").attr("d", `M${cx - 2.2},${cy - 2.5} L${cx - 2.2},${cy + 2.5} L${cx + 2.6},${cy} Z`)
        .attr("fill", color).attr("stroke", "none");
      break;
    case "staff":
    case "staffEnd":
    case "duty_transfer":
      g.append("path").attr("d", `M${cx},${cy - 2.8} L${cx + 2.8},${cy} L${cx},${cy + 2.8} L${cx - 2.8},${cy} Z`)
        .attr("fill", kind === "staffEnd" ? color : "none")
        .attr("stroke", color).attr("stroke-width", 1.05);
      break;
    default:
      g.append("circle").attr("cx", cx).attr("cy", cy).attr("r", 2.3)
        .attr("fill", color).attr("stroke", "none");
  }
  return g;
}
