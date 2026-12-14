/**
 * 单机构沿革详图 · 25 演变子类声明式端口与厚度约定表（第③/④层共享规则源）。
 *
 * 将《09_官制演变建模与视觉编码规范》的 25 子类显式映射为：
 * - portMode:
 *   - "none": 原地竖切/内嵌扩缩（如新设下属 = #01 设置 + #10 划为下属）/微标事件，不产生跨轨端口流
 *   - "e2e_flow": 源止 ∧ 目起（#03 改置 1→1、#05 整体拆分、#08 合成新机构），占满源/目标对应端口份额
 *   - "reorg_bundle": 多对多改置集束（#03 m>=2, n>=2），左全端口收束至中点腰口再扇出至右全端口
 *   - "split_out": 源续 ∧ 目起（#04 分出独立机构），母体自当前连续实存段起点携带等高预备条，在 Δ_k 敞口无墙析出
 *   - "merge_into": 源止 ∧ 目续（#07 并入既有机构，支持多并一及一废分并入多既有），目标机构在并入存续期携带吸纳条
 *   - "vein_transfer" / "vein_shared": 跨带职事脉线交接（#15），走缝内 Hermite 脉线流
 */

export const MERGE_RESERVE_STEP = 12;

export const PORT_RULES_BY_SHAPE = Object.freeze({
  split_out: Object.freeze({
    code: "04",
    portMode: "split_out",
    srcContinues: true,
    tgtPreexists: false,
    openSourcePort: true,
    openTargetPort: true,
    sourceReserve: "target_port_share",
    targetReserve: "none",
  }),
  split_whole: Object.freeze({
    code: "05",
    portMode: "e2e_flow",
    srcContinues: false,
    tgtPreexists: false,
    openSourcePort: true,
    openTargetPort: true,
    sourceReserve: "none",
    targetReserve: "none",
  }),
  split_join: Object.freeze({
    code: "05",
    portMode: "split_join",
    srcContinues: false,
    tgtPreexists: true,
    openSourcePort: true,
    openTargetPort: true,
    sourceReserve: "none",
    targetReserve: "none",
  }),
  merge_into: Object.freeze({
    code: "07",
    portMode: "merge_into",
    srcContinues: false,
    tgtPreexists: true,
    openSourcePort: true,
    openTargetPort: true,
    sourceReserve: "none",
    targetReserve: "merge_step",
  }),
  merge_synth: Object.freeze({
    code: "08",
    portMode: "e2e_flow",
    srcContinues: false,
    tgtPreexists: false,
    openSourcePort: true,
    openTargetPort: true,
    sourceReserve: "none",
    targetReserve: "none",
  }),
  reorganize: Object.freeze({
    code: "03",
    portMode: "e2e_flow",
    srcContinues: false,
    tgtPreexists: false,
    openSourcePort: true,
    openTargetPort: true,
    sourceReserve: "none",
    targetReserve: "none",
  }),
  duty: Object.freeze({
    code: "15a",
    portMode: "vein_transfer",
    srcContinues: true,
    tgtPreexists: true,
    openSourcePort: false,
    openTargetPort: false,
    sourceReserve: "none",
    targetReserve: "none",
  }),
  duty_shared: Object.freeze({
    code: "15b",
    portMode: "vein_shared",
    srcContinues: true,
    tgtPreexists: true,
    openSourcePort: false,
    openTargetPort: false,
    sourceReserve: "none",
    targetReserve: "none",
  }),
});

/**
 * 结合时刻 t_k 两侧真实生命态（2×2 边界态）与 transition.shape 解析有效端口规则。
 */
export function classifyTransitionPortRule(tr, { srcAliveBefore, srcAliveAfter, tgtAliveBefore, tgtAliveAfter }) {
  if (tr.shape === "duty" || tr.shape === "duty_shared") {
    return PORT_RULES_BY_SHAPE[tr.shape];
  }
  const srcEnds = Boolean(srcAliveBefore && !srcAliveAfter);
  const srcContinues = Boolean(srcAliveBefore && srcAliveAfter);
  const tgtStarts = Boolean(!tgtAliveBefore && tgtAliveAfter);
  const tgtContinues = Boolean(tgtAliveBefore && tgtAliveAfter);

  if (srcContinues && tgtStarts) {
    return PORT_RULES_BY_SHAPE.split_out;
  }
  if (srcEnds && tgtContinues && (tr.shape === "merge_into" || tr.shape === "merge_synth" || tr.shape === "merge_partial")) {
    return PORT_RULES_BY_SHAPE.merge_into;
  }
  if (srcEnds && tgtContinues && (tr.shape === "split_whole" || tr.shape === "split_out")) {
    // 源止分拆指向起年未载而向左延展虚线的目标（如 977 八作司→东/西八作司、980.1 粮料院/在京粮料院→步军粮料院）：
    // 绝不按 #07 并入给目标加厚鼓包，改走等高无增厚端口汇接 split_join
    return PORT_RULES_BY_SHAPE.split_join;
  }
  if (srcContinues && tgtContinues) {
    // 源与目标均续存：不再设轴 A 部分并入，仅职事移交在轴 C 绘制脉线流
    return null;
  }
  if (tr.shape === "reorganize") {
    return PORT_RULES_BY_SHAPE.reorganize;
  }
  if (srcEnds && tgtStarts) {
    return PORT_RULES_BY_SHAPE[tr.shape] || PORT_RULES_BY_SHAPE.split_whole;
  }
  return null;
}
