/**
 * 单机构沿革图 · 宋韵语义调色盘、端帽常量与存在状态透明度单一真源（palette.js）。
 *
 * 严格遵循 IEEE VIS Area-Chroma Law + CVD-Safe 蓝黄拮抗配色：
 * - 大面积容器地板维持极低色度（C* ≤ 4）；
 * - 外部上级框（V_frame）采用汝窑淡石青冷色系，按嵌套层级 L0→L3 递浅；
 * - 四轴功能色：青黛职事 / 雅梅紫编制 / 焦茶始置与改名 / 宋朱砂罢废与警示。
 */
import eraRanges from "../../../../shared/era_ranges.json" with { type: "json" };

export const SONG_RANGE = Object.freeze([
  eraRanges.songBounds?.start ?? 960,
  eraRanges.songBounds?.end ?? 1279,
]);

export const STOP_CAP = Object.freeze({
  bandWidth: 2.15,
  ctxWidth: 1.8,
  ctxThinWidth: 1.4,
  boundedDash: "3.2 1.8",
  startBoundedDash: "3 1.8",
});

export const EXISTENCE_ALPHA = Object.freeze({
  certain: 1.0,
  possible: 0.72,
  presumed: 0.55,
  weak: 0.20,
  tailPresumed: 0.36,
  tailWeak: 0.16,
});

export const BOUNDED_STYLE = Object.freeze({
  dash: "2.6 1.8",
  strokeWidth: 0.95,
  startFillOpacity: 0.72,
  stopFillOpacity: 0.76,
  oneSidedPx: 16,
  minPx: 12,
  maxPx: 64,
});

export const PAL = Object.freeze({
  // 基础纸墨
  white: "#ffffff",
  maskBlack: "#000000",
  maskDim: "#1c1c1c",
  ink: "#2b1c0e",
  muted: "#64594d",
  paper: "#faf8f2",
  paperCream: "#fcfaf5",
  paperWarm: "#fcfbf8",
  paperSoft: "#faf7f0",
  paperPale: "#f8f5ef",
  paperTray: "#f5f2eb",
  paperMid: "#f5f1e8",
  paperDecay: "#f3ede0",
  paperWeak: "#f7f4ec",
  paperGhost: "#fbfaf5",
  borderSoft: "#d5ccc0",
  borderWarm: "#d4cdc0",
  borderMuted: "#b5a998",
  borderStone: "#b5a897",
  borderMid: "#a89984",
  textMuted: "#9c8f7d",
  textMeta: "#7a6b59",

  // 焦点与参演容器
  rootContainer: "#eee9df",
  rootHeader: "#e2d8c5",
  rootHeaderLine: "#c8bba4",
  band: "#ebdcb9",
  bandStroke: "#6b471e",
  changeGroup: "#fdfbf6",
  changeGroupStroke: "#8a7965",
  ribbonWash: "#f5e9d2",
  ribbonStroke: "#8a7965",
  peer: "#fdfbf6",
  peerStroke: "#8a7965",
  nestedContainer: "#e3eae5",
  nestedHeader: "#d3dfd8",
  nestedHeaderLine: "#afc2b7",
  nestedContainerStroke: "#536f62",
  nested: "#fdfbf6",
  nestedStroke: "#8a7965",
  drawerWash: "#e7e2d9",
  bandLight: "#f1eee8",
  bandCompact: "#ebe0cd",
  bandBeige: "#ebe6dc",
  bandParchment: "#f2ead8",
  bandSand: "#f2ebe0",
  bandGradL: "#f2ece0",

  // 概览分束连线（规避与职事花青撞色）
  ovMerge: "#8b6432",
  ovSplit: "#b85d2b",
  ctxThin: "#bdb3a4",

  // 折叠/下钻胶囊
  pillFill: "#e9f3f7",
  pillStroke: "#4d778c",
  pillText: "#1c4a60",
  pillOpenFill: "#d1e5ee",
  pillOpenStroke: "#2b5b73",
  pillOpenText: "#133547",

  // 外部上级框（汝窑淡石青）
  frame: "#dce9f2",
  frameL0: "#c6dae7",
  frameL1: "#dce9f2",
  frameL2: "#edf4f9",
  frameL3: "#f5f9fc",
  frameLight: "#f2f7fa",
  framePale: "#f5f8fb",
  frameBorder: "#d2dfe8",
  frameWash: "#e3ecf2",
  frameMist: "#eef4f8",
  frameStroke: "#466a82",
  frameStrokeSoft: "#7894a8",
  frameInk: "#1a3548",
  frameInkMid: "#214868",
  frameInkDeep: "#233c52",
  frameAccent: "#3a6b94",
  destText: "#256080",

  // 起止、改名、强调色
  startOuter: "#7c4e14",
  startWinFill: "#faf4e8",
  renameBg: "#fff8ed",
  renameStroke: "#9a6528",
  renameText: "#6e4212",
  stop: "#c0392b",
  stopWinFill: "#fdf1ef",
  stopBorderDark: "#964036",
  stopTextDark: "#7a2b24",
  bridge: "#9c6b30",
  grid: "#e8e3d9",
  reorgA: "#f5efe1",
  reorgB: "#d4e5f0",
  reorgStroke: "#486e87",
  selectedStroke: "#1b5d78",
  accent: "#c0392b",
  warnAccent: "#8f3d08",
  warnStroke: "#b85818",

  // 职事（花青）
  duty: "#15687a",
  dutyText: "#0f4e5c",
  dutyShelfFill: "#e9f4f7",
  dutyShelfBorder: "#7eb0be",
  dutySoftFill: "#edf6f8",
  dutyStrokeMid: "#458695",
  dutyStrokeSoft: "#6494a0",

  // 官职（雅梅紫）
  staffFill: "#f4e7ef",
  staffFillSoft: "#f2e5ed",
  staffFillPale: "#f9f3f6",
  staffWinFill: "#fcf7fa",
  staffStroke: "#873c66",
  staffOuterRing: "#4e2f4c",
  staffStrokeSoft: "#b58ca3",
  staffWinStroke: "#a66f8e",
  staffText: "#52203c",
  staffPossibleText: "#6d425a",
  staffAttrPrev: "#deede2",

  // 吏员（青灰石板）
  clerkFill: "#e9eef2",
  clerkStroke: "#5d7282",
  clerkText: "#2f414f",
  clerkOuterRing: "#435664",
  clerkPossibleFill: "#f4f7f9",
  clerkPresumedFill: "#f1f4f7",
  clerkPresumedStroke: "#97aab8",
  clerkWeakFill: "#f7f9fa",
  clerkWeakStroke: "#bcc9d3",
  clerkPossibleText: "#4a5d6b",
  clerkWinFill: "#f6f9fb",
  clerkWinStroke: "#7c92a2",
});

/** 将语义调色盘写入宿主根元素 CSS 变量（`--tv-*`）。 */
export function applyPaletteCssVars(rootEl) {
  if (!rootEl?.style?.setProperty) return;
  for (const [k, v] of Object.entries(PAL)) {
    const cssKey = `--tv-${k.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
    rootEl.style.setProperty(cssKey, v);
  }
}
