/**
 * 单机构沿革图 · 共享核心图元绘制函数与图例注册表（glyphs.js）。
 *
 * 保证主带、从属条带、编制胶囊与底部图例 100% 共享同一套绘制逻辑与注册项。
 */
import { BOUNDED_STYLE, PAL, STOP_CAP } from "./palette.js";

/**
 * 统一绘制「改名」骑缝微徽 + 暖灰虚线界缝（供主带与从属条带共用）。
 */
export function drawRenameSeam(el, sm, { font, compact = false, badgeH = null }) {
  const sx = sm.x;
  const h = sm.h ?? ((sm.y1 ?? 0) - (sm.y0 ?? 0));
  const y0 = sm.y0 ?? sm.y ?? 0;
  const y1 = sm.y1 ?? (y0 + h);
  const isCompact = Boolean(compact || sm.compact || h < 18);
  const badgeW = isCompact ? 14 : 25;
  const bh = badgeH ?? (isCompact ? 10 : 12.4);
  const isFrame = sm.role === "frame";
  const seamStroke = isFrame ? PAL.frameStroke : PAL.bandStroke;
  const seamTop = Math.min(y1 - 1, y0 + bh / 2);
  const nodes = [];
  if (y1 - 1 > seamTop + 1) {
    nodes.push(el("line", {
      class: "rename-seam-line",
      x1: sx,
      y1: seamTop,
      x2: sx,
      y2: y1 - 1,
      stroke: seamStroke,
      "stroke-width": 0.95,
      "stroke-opacity": 0.52,
      "stroke-dasharray": sm.inferred ? "1.8 2.4" : "2.6 2.4",
    }));
  }
  nodes.push(
    el("rect", {
      class: "rename-badge-bg",
      x: sx - badgeW / 2,
      y: y0 - bh / 2,
      width: badgeW,
      height: bh,
      rx: bh / 2,
      ry: bh / 2,
      fill: isFrame ? PAL.frameLight : PAL.renameBg,
      stroke: isFrame ? PAL.frameStroke : PAL.renameStroke,
      "stroke-width": 0.9,
      "stroke-dasharray": sm.inferred ? "2.2 1.6" : null,
    }),
    el("text", {
      class: "rename-badge-text",
      x: sx,
      y: y0 + (isCompact ? 2.7 : 2.9),
      "text-anchor": "middle",
      "font-size": isCompact ? 7.8 : 8.2,
      "font-weight": 600,
      fill: isFrame ? PAL.frameInk : PAL.renameText,
      "font-family": font,
      "pointer-events": "none",
    }, { text: isCompact ? "→" : "改名" }),
  );
  return nodes;
}

/** 统一绘制朱砂罢废止杠。 */
export function drawStopCap(el, { x, y0, y1, width = STOP_CAP.bandWidth, opacity = null, uncertain = false, className = null }) {
  return el("line", {
    ...(className ? { class: className } : {}),
    x1: x,
    y1,
    x2: x,
    y2: y1,
    stroke: PAL.stop,
    "stroke-width": width,
    ...(opacity != null ? { "stroke-opacity": opacity } : {}),
    ...(uncertain ? { "stroke-dasharray": STOP_CAP.boundedDash } : {}),
  });
}

/** 统一绘制方案 B 虚边区间模糊浅窗（start / stop）。 */
export function drawBoundedWindow(el, { kind, x, y, width, height }) {
  const isStop = kind === "stop";
  return el("rect", {
    class: `tv-bounded-window tv-bounded-window-${isStop ? "stop" : "start"}`,
    x,
    y,
    width: Math.max(10, width),
    height: Math.max(2, height),
    fill: isStop ? PAL.stopWinFill : PAL.startWinFill,
    "fill-opacity": isStop ? BOUNDED_STYLE.stopFillOpacity : BOUNDED_STYLE.startFillOpacity,
    stroke: isStop ? PAL.stop : PAL.startOuter,
    "stroke-width": BOUNDED_STYLE.strokeWidth,
    "stroke-dasharray": BOUNDED_STYLE.dash,
    "pointer-events": "none",
  });
}

/** 底部编码图例统一注册表（所有渲染器均按此处 key 注册 `used`）。 */
export const GLYPH_LEGEND_REGISTRY = Object.freeze([
  ["focus_role", "当前焦点"],
  ["peer_role", "参演机构"],
  ["frame_role", "外部上级"],
  ["start", "始置 / 重设"],
  ["abolish", "罢废 / 暂止"],
  ["rename", "改名"],
  ["bend", "进出上级"],
  ["shared", "两上级共同统辖"],
  ["unframed", "隶属时间未定"],
  ["merge", "并入 / 分出流带"],
  ["ov_merge", "合并 / 并入"],
  ["ov_split", "分拆 / 分出"],
  ["reorganize", "改置"],
  ["duty", "职事脉线"],
  ["duty_shared", "职事共掌"],
  ["duty_cont", "原职续连"],
  ["staff", "官员"],
  ["clerk", "吏员"],
  ["staff_cont", "同职续连"],
  ["bounded", "区间模糊"],
  ["possible", "推断存续"],
  ["fuzzy_fade", "未载 / 推定渐淡"],
  ["undated_tray", "年代未载"],
  ["link", "其他关联"],
]);
