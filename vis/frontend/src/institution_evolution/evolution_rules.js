// 30 项细类的编号和名称来自共享分类表。kind 描述事件，既不读取观察主体，也不读取坐标。
import { FORMAL_TAXONOMY_30 } from "../../../shared/change_taxonomy.js";

const styles = [
  [1, "establish", "entity"], [2, "abolish", "entity"],
  [3, "reorganize", "institution"], [4, "office_convert", "staff"],
  [5, "split", "institution"], [6, "split_sub", "institution"], [7, "split_whole", "institution"],
  [8, "staff_split", "staff"], [9, "duty_split", "duty"],
  [10, "merge", "institution"], [11, "merge_partial", "institution"], [12, "merge_synth", "institution"],
  [13, "staff_merge", "staff"], [14, "duty_merge", "duty"],
  [15, "attach", "institution"], [16, "detach", "institution"], [17, "reparent", "institution"],
  [18, "control_unspecified", "institution"],
  [19, "duty_change", "duty"], [20, "duty_coordination", "duty"],
  [21, "office_duty_change", "duty"], [22, "office_duty_coordination", "duty"],
  [23, "staff_add", "staff"], [24, "staff_remove", "staff"],
  [25, "staff_concurrent", "staff"], [26, "staff_reparent", "staff"],
  [27, "rename", "institution"], [28, "staff_rename", "staff"],
  [29, "staff_quota", "staff"], [30, "staff_retype", "staff"],
];
const official = new Map(FORMAL_TAXONOMY_30.map(row => [row.code, row]));
export const EVOLUTION_RULES = Object.freeze(Object.fromEntries(styles.map(([code, kind, channel]) => {
  const { type: label, axis } = official.get(code);
  return [code, Object.freeze({ code, label, axis, kind, channel, variant: null })];
})));

const byLabel = new Map(FORMAL_TAXONOMY_30.map(row => [row.type, row.code]));
for (const [label, code] of Object.entries({
  始置: 1, 复置: 1, 机构兼管: 18, 多头统属: 18, 机构职事移交: 20, 机构同期共掌: 20, 官职职事移交: 22, 官职同期共掌: 22,
})) byLabel.set(label, code);

export function resolveEvolutionRule(record) {
  if (!record) return null;
  const label = record.subtypeLabel ?? record.subtype_label ?? record.changeType ?? record.change_type;
  const rawCode = record.subtypeCode ?? record.subtype_code;
  // 优先按语义标签解析，避免旧库历史编号与新版 30 细类编号错位
  const rule = EVOLUTION_RULES[byLabel.get(label) ?? rawCode];
  if (!rule) return null;
  const p = record.payload || {};
  const variant = record.subVariant ?? record.sub_variant ?? p.sub_variant;
  const op = record.op ?? record.atomicOp ?? p.op;
  const result = (kind, v) => ({ ...rule, kind, variant: v });
  if (rule.code === 18) {
    if (variant === "18a_multi_parent" || variant === "19a_multi_parent" || label === "多头统属" || p.is_multi_parent) return result("dual_parent", "multi_parent");
    if (variant === "18b_concurrent" || variant === "19b_concurrent" || label === "机构兼管" || p.is_concurrent) return result("concurrent_control", "concurrent");
  }
  if (rule.code === 20 || rule.code === 22) {
    const office = rule.code === 22 ? "office_" : "";
    if (variant === rule.code + "b_shared" || variant === (rule.code + 1) + "b_shared" || variant === (rule.code + 2) + "b_shared" || /同期共掌$/.test(label || "") || p.is_shared) return result(office + "duty_shared", "shared");
    if (variant === rule.code + "a_transfer" || variant === (rule.code + 1) + "a_transfer" || variant === (rule.code + 2) + "a_transfer" || /职事移交$/.test(label || "") || p.is_transfer) return result(office + "duty_transfer", "transfer");
  }
  if ((rule.code === 19 || rule.code === 21) && ["Assign", "Revoke"].includes(op)) {
    return result(rule.kind, op === "Assign" ? "assign" : "revoke");
  }
  return rule;
}
