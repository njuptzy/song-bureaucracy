/**
 * 机构沿革编制员额文本格式化工具：为纯数值或数值区间补“员”字单位，保留“各一人 / 合六员”等原文记述原貌。
 */
// Preserve textual quotas and their original units instead of coercing them to NaN.
/**
 * 格式化编制员额字段为界面可读文本（空值或非有限数返回 `null`）。
 * @param {number|string|null|undefined} value 原始员额值
 * @returns {string|null} 格式化后的员额字符串或 `null`
 */
export function formatStaffQuota(value) {
  if (value == null || (typeof value === 'number' && !Number.isFinite(value))) return null;
  const text = String(value).trim();
  if (!text) return null;
  return /^\d+(?:\.\d+)?(?:\s*[-—–~～至]\s*\d+(?:\.\d+)?)?$/.test(text) ? `${text}员` : text;
}
