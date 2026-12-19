// 25 项细类的编号和名称来自共享分类表。kind 描述事件，既不读取观察主体，也不读取坐标。
import { FORMAL_TAXONOMY_25 } from "../../../shared/change_taxonomy.js";

const styles = [
  [1, "establish", "entity"],
  [2, "abolish", "entity"],
  [3, "reorganize", "institution"],
  [4, "split", "institution"],
  [5, "split_whole", "institution"],
  [6, "staff_split", "staff"],
  [7, "merge", "institution"],
  [8, "merge_synth", "institution"],
  [9, "staff_merge", "staff"],
  [10, "attach", "institution"],
  [11, "detach", "institution"],
  [12, "reparent", "institution"],
  [13, "control_unspecified", "institution"],
  [14, "duty_change", "duty"],
  [15, "duty_coordination", "duty"],
  [16, "office_duty_change", "duty"],
  [17, "office_duty_coordination", "duty"],
  [18, "staff_add", "staff"],
  [19, "staff_remove", "staff"],
  [20, "staff_concurrent", "staff"],
  [21, "staff_reparent", "staff"],
  [22, "rename", "institution"],
  [23, "staff_rename", "staff"],
  [24, "staff_quota", "staff"],
  [25, "staff_retype", "staff"],
];
const AXIS_LABELS = Object.freeze({
  A: "实体演替",
  B: "层级变动",
  C: "权责配置",
  D: "属性变更",
});

export const axisLabelOf = (axis) => AXIS_LABELS[axis] || String(axis || "");

const DUTY_CODES = new Set([14, 15, 16, 17]);
const OFFICE_DUTY_CODES = new Set([16, 17]);
const TRUNK_TRANSFORM_CODES = new Set([3, 5, 8]);
const STAFF_OP_CODES = new Set([6, 9, 18, 19, 20, 21, 23, 24, 25]);
const DRAW_LAYER_BY_CHANNEL = Object.freeze({
  entity: "band",
  institution: "band",
  duty: "vein",
  staff: "capsule",
});
const EDGE_KIND_BY_CODE = Object.freeze({
  1: "V_I", 2: "V_I", 3: "E_T", 4: "E_T", 5: "E_T", 6: "E_S", 7: "E_T", 8: "E_T", 9: "E_S",
  10: "E_H", 11: "E_H", 12: "E_H", 13: "E_H",
  14: "E_D", 15: "E_D", 16: "E_D", 17: "E_D",
  18: "E_S", 19: "E_S", 20: "E_S", 21: "E_S",
  22: "attr", 23: "attr", 24: "attr", 25: "attr",
});

const official = new Map(FORMAL_TAXONOMY_25.map(row => [row.code, row]));
export const EVOLUTION_RULES = Object.freeze(Object.fromEntries(styles.map(([code, kind, channel]) => {
  const { type: label, axis } = official.get(code);
  return [code, Object.freeze({
    code,
    label,
    axis,
    axisLabel: axisLabelOf(axis),
    kind,
    channel,
    edgeKind: EDGE_KIND_BY_CODE[code] || "attr",
    isDutyOnly: DUTY_CODES.has(code),
    isTrunkTransform: TRUNK_TRANSFORM_CODES.has(code),
    isShelf: OFFICE_DUTY_CODES.has(code),
    isStaffOp: STAFF_OP_CODES.has(code),
    drawLayer: DRAW_LAYER_BY_CHANNEL[channel] || "callout",
    variant: null,
  })];
})));

export const ruleMetaOf = (code) => EVOLUTION_RULES[Number(code)] || null;
export const isDutyCode = (code) => DUTY_CODES.has(Number(code));
export const isOfficeDutyCode = (code) => OFFICE_DUTY_CODES.has(Number(code));
export const isTrunkTransformCode = (code) => TRUNK_TRANSFORM_CODES.has(Number(code));
export const isStaffOpCode = (code) => STAFF_OP_CODES.has(Number(code));

const byLabel = new Map(FORMAL_TAXONOMY_25.map(row => [row.type, row.code]));
for (const [label, code] of Object.entries({
  始置: 1,
  复置: 1,
  职位改置: 23,
  分设下属机构: 10,
  职事分掌: 14,
  部分并入: 7,
  职事合掌: 14,
  机构兼管: 13,
  多头统属: 13,
  机构职事移交: 15,
  机构同期共掌: 15,
  官职职事移交: 17,
  官职同期共掌: 17,
  官职兼领与兼任: 20,
  定额方式变化: 24,
  品级变化: 25,
  制度性质变化: 25,
  品级与性质类别变更: 25,
})) byLabel.set(label, code);

export function resolveEvolutionRule(record) {
  if (!record) return null;
  const label = record.subtypeLabel ?? record.subtype_label ?? record.changeType ?? record.change_type;
  const rawCode = record.subtypeCode ?? record.subtype_code;
  // 优先按语义标签解析，确保历史记录与新版 1..25 编号均精确命中
  const rule = EVOLUTION_RULES[byLabel.get(label) ?? rawCode];
  if (!rule) return null;
  const p = record.payload || {};
  const variant = String(record.subVariant ?? record.sub_variant ?? p.sub_variant ?? "");
  const op = record.op ?? record.atomicOp ?? p.op;
  const result = (kind, v, nextLabel = rule.label) => ({ ...rule, kind, variant: v, label: nextLabel });
  if (rule.code === 13) {
    const detach = op === "Detach" ? "_detach" : "";
    if (variant.endsWith("a_multi_parent") || label === "多头统属" || p.is_multi_parent) {
      return result("dual_parent", "multi_parent" + detach, op === "Detach" ? "解除多头统属" : "多头统属");
    }
    if (variant.endsWith("b_concurrent") || label === "机构兼管" || p.is_concurrent) {
      return result("concurrent_control", "concurrent" + detach, op === "Detach" ? "解除机构兼管" : "机构兼管");
    }
  }
  if (rule.code === 15 || rule.code === 17) {
    const office = rule.code === 17 ? "office_" : "";
    const subject = rule.code === 17 ? "官职" : "机构";
    if (variant.endsWith("b_shared") || /同期共掌$/.test(label || "") || p.is_shared === true) {
      return result(office + "duty_shared", op === "Revoke" ? "shared_revoke" : "shared", op === "Revoke" ? `解除${subject}同期共掌` : `${subject}同期共掌`);
    }
    if (variant.endsWith("a_transfer") || /职事移交$/.test(label || "") || p.is_transfer || p.is_shared === false) {
      return result(office + "duty_transfer", "transfer", `${subject}职事移交`);
    }
  }
  if ((rule.code === 14 || rule.code === 16) && ["Assign", "Revoke"].includes(op)) {
    const subject = rule.code === 16 ? "官职" : "机构";
    return result(rule.kind, op === "Assign" ? "assign" : "revoke", op === "Assign" ? `${subject}职事赋予` : `${subject}职事撤回`);
  }
  if (rule.code === 24) {
    if (variant.endsWith("b_regime") || label === "定额方式变化" || p.is_quota_regime) return result(rule.kind, "quota_regime", "定额方式变化");
    if (variant.endsWith("a_numeric")) return result(rule.kind, "quota_numeric", "员额增减");
  }
  if (rule.code === 25) {
    if (variant.endsWith("a_grade") || label === "品级变化") return result(rule.kind, "grade", "官职品级变更");
    if (variant.endsWith("b_nature") || label === "制度性质变化") return result(rule.kind, "nature", "官职性质类别变更");
  }
  return rule;
}
