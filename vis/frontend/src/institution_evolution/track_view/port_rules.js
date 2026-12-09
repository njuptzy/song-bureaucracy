/**
 * 单机构沿革详图 · 30 演变子类声明式端口与厚度约定表（第③/④层共享规则源）。
 *
 * 将《09_官制演变建模与视觉编码规范》的 30 子类显式映射为：
 * - portMode:
 *   - "none": 原地竖切/内嵌扩缩/微标事件，不产生跨轨端口流
 *   - "e2e_flow": 源止 ∧ 目起（#03 改置 1→1、#07 整体拆分、#12 多机构合成），占满源/目标对应端口份额
 *   - "reorg_bundle": 多对多改置集束（#03 m>=2, n>=2），左全端口收束至中点腰口再扇出至右全端口
 *   - "split_out": 源续 ∧ 目起（#05 分出独立机构），母体自当前连续实存段起点携带等高预备条，在 Δ_k 敞口无墙析出
 *   - "merge_into": 源止 ∧ 目续（#10 并入既有机构），目标机构在并入存续期携带吸纳条（暂并复置时敞口析回）
 *   - "partial_overlay": 源续 ∧ 目续（#11 部分并入），半透明斜向支流叠印，两端主体平直不断裂、不改厚度
 *   - "vein_transfer" / "vein_shared": 跨带职事/官职脉线交接（#20/#24），走缝内 Hermite 脉线流
 */

export const MERGE_RESERVE_STEP = 12;

export const PORT_RULES_BY_SHAPE = Object.freeze({
  split_out: Object.freeze({
    code: "05",
    portMode: "split_out",
    srcContinues: true,
    tgtPreexists: false,
    openSourcePort: true,
    openTargetPort: true,
    sourceReserve: "target_port_share",
    targetReserve: "none",
  }),
  split_whole: Object.freeze({
    code: "07",
    portMode: "e2e_flow",
    srcContinues: false,
    tgtPreexists: false,
    openSourcePort: true,
    openTargetPort: true,
    sourceReserve: "none",
    targetReserve: "none",
  }),
  merge_into: Object.freeze({
    code: "10",
    portMode: "merge_into",
    srcContinues: false,
    tgtPreexists: true,
    openSourcePort: true,
    openTargetPort: true,
    sourceReserve: "none",
    targetReserve: "merge_step",
  }),
  merge_partial: Object.freeze({
    code: "11",
    portMode: "partial_overlay",
    srcContinues: true,
    tgtPreexists: true,
    openSourcePort: false,
    openTargetPort: false,
    sourceReserve: "none",
    targetReserve: "none",
  }),
  merge_synth: Object.freeze({
    code: "12",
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
    code: "20a",
    portMode: "vein_transfer",
    srcContinues: true,
    tgtPreexists: true,
    openSourcePort: false,
    openTargetPort: false,
    sourceReserve: "none",
    targetReserve: "none",
  }),
  duty_shared: Object.freeze({
    code: "20b",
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
 * 例如数据标为 merge_synth 但目标谱系在 t_k^- 已在位存续时，自动按 merge_into（源止∧目续）路由，杜绝悬崖断层。
 */
export function classifyTransitionPortRule(tr, { srcAliveBefore, srcAliveAfter, tgtAliveBefore, tgtAliveAfter }) {
  if (tr.shape === "duty" || tr.shape === "duty_shared" || tr.shape === "merge_partial") {
    return PORT_RULES_BY_SHAPE[tr.shape];
  }
  const srcEnds = Boolean(srcAliveBefore && !srcAliveAfter);
  const srcContinues = Boolean(srcAliveBefore && srcAliveAfter);
  const tgtStarts = Boolean(!tgtAliveBefore && tgtAliveAfter);
  const tgtContinues = Boolean(tgtAliveBefore && tgtAliveAfter);

  if (srcContinues && tgtStarts) {
    return PORT_RULES_BY_SHAPE.split_out;
  }
  if (srcEnds && tgtContinues && (tr.shape === "merge_into" || tr.shape === "merge_synth")) {
    return PORT_RULES_BY_SHAPE.merge_into;
  }
  if (srcContinues && tgtContinues) {
    return PORT_RULES_BY_SHAPE.merge_partial;
  }
  if (tr.shape === "reorganize") {
    return PORT_RULES_BY_SHAPE.reorganize;
  }
  if (srcEnds && tgtStarts) {
    return PORT_RULES_BY_SHAPE[tr.shape] || PORT_RULES_BY_SHAPE.e2e_flow || PORT_RULES_BY_SHAPE.split_whole;
  }
  return PORT_RULES_BY_SHAPE[tr.shape] || null;
}
