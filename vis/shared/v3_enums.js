/**
 * 纯 V3 关系类型、边动作与轴名枚举（与 `vis/backend/v3_schema.py` 严格对齐）。
 * 严禁在前端业务模块里散落硬编码中文关系类型字面量。
 */

export const RelationType = Object.freeze({
  HIERARCHY: "上下级机构",
  OFFICE_HIERARCHY: "官职上下级",
  STAFFING: "编制隶属",
  EVOLUTION: "前后演变",
  CONCURRENT_CONTROL: "兼管",
  OFFICE_CONCURRENT: "官职兼任",
  COLLECTIVE_INSTANCE: "统称与实例",
  DUTY_TRANSFER: "职掌·移交",
});

export const HIERARCHY_RELATION_TYPES = Object.freeze([
  RelationType.HIERARCHY,
  RelationType.OFFICE_HIERARCHY,
]);

export const EdgeAction = Object.freeze({
  ATTACH: "attach",
  DETACH: "detach",
  ASSIGN: "assign",
  REVOKE: "revoke",
  EVOLVE: "evolve",
  ATTEST: "attest",
});

export const AXIS_LABELS = Object.freeze({
  A: "A轴·实体演替",
  B: "B轴·层级变动",
  C: "C轴·权责配置",
  D: "D轴·属性变更",
});

export const CitationScope = Object.freeze({
  OWN: "own",
  EVENT: "event",
});

export const DUTY_TRANSFER_ID_PREFIX = "DT:";

export function isDutyTransferId(id) {
  return typeof id === "string" && id.startsWith(DUTY_TRANSFER_ID_PREFIX);
}

export function isRealRelationId(id) {
  if (typeof id === "string" && id.startsWith(DUTY_TRANSFER_ID_PREFIX)) return false;
  const n = Number(id);
  return Number.isSafeInteger(n) && n > 0;
}

export function formatRelationKey(id) {
  if (id == null || id === "") return "";
  if (isDutyTransferId(id)) return id;
  return `R${id}`;
}
