// 宋历相邻两日只有 1 / (26 × 32) 年；仅用浮点误差容限判定相等。
export const MOMENT_EPS = 1e-6;

export const isStructural = tr => tr.shape !== "duty" && tr.shape !== "duty_shared";

/** 参与拓扑端口流与防同行直杠的结构流形状（单一真源）。 */
export const STRUCT_FLOW_SHAPES = Object.freeze(new Set([
  "merge_synth",
  "merge_into",
  "merge_partial",
  "split_whole",
  "split_out",
]));

/** 全量承继主干形状：改置 / 整拆 / 合设（单一真源）。 */
export const PORT_CONTINUATION_SHAPES = Object.freeze(new Set([
  "reorganize",
  "split_whole",
  "merge_synth",
]));

const ABOLISH_EXIT_KINDS = new Set([
  "abolish",
  "remove",
  "deactivate",
  "lifecycle_end",
]);

const OPEN_EXIT_KINDS = new Set([
  "merge",
  "incorporate",
  "split_whole",
  "reorganize",
  "rename",
]);

/** 仅真正的罢废/终止语义返回 true；并入、改置、整拆、改名绝不当作红杠罢废。 */
export function isAbolishExitKind(exitKind) {
  const k = String(exitKind || "").trim().toLowerCase();
  return ABOLISH_EXIT_KINDS.has(k);
}

/**
 * 统一右端帽判定：
 * - "open"：汇入流带、改置、并入、整拆、改名或已标记敞口衔接；
 * - "stop"：仅明确罢废/撤/终止（abolish/remove/deactivate/lifecycle_end）；
 * - "fade"：持续至视窗右缘或止年未载敞口渐淡。
 */
export function endCapOf(exitKind, {
  endOpen = false,
  endReorg = false,
  continuesRight = false,
} = {}) {
  if (endOpen || endReorg) return "open";
  const k = String(exitKind || "").trim().toLowerCase();
  if (OPEN_EXIT_KINDS.has(k)) return "open";
  if (isAbolishExitKind(k)) return "stop";
  if (continuesRight) return "fade";
  return "fade";
}

/**
 * 统一左端帽判定：
 * - "stub"：史前/早期延伸段
 * - "open"：由分拆/合成/改置端口平滑接入
 * - "attested"：有确切或 bounded 始置/复置记载
 * - "uncertain"：起年未载或左侧截断且无确切始置
 * - "plain"：常规左封口
 */
export function startCapOf(firstSeg, {
  hasStub = false,
  startOpen = false,
  startReorg = false,
  startSplitInd = false,
  clippedLeft = false,
} = {}) {
  if (hasStub) return { kind: "stub", hasStartCap: false, uncertainStart: false };
  if (startOpen) return { kind: "open", hasStartCap: false, uncertainStart: false };
  const seg = firstSeg || {};
  const attested = Boolean(startReorg || startSplitInd || seg.restored || (seg.startAttested && !clippedLeft));
  if (attested) return { kind: "attested", hasStartCap: true, uncertainStart: false };
  const uncertain = Boolean(seg.startUncertain || (clippedLeft && !seg.startAttested));
  if (uncertain) return { kind: "uncertain", hasStartCap: false, uncertainStart: true };
  return { kind: "plain", hasStartCap: false, uncertainStart: false };
}
