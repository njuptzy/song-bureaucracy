// Preserve textual quotas and their original units instead of coercing them to NaN.
export function formatStaffQuota(value) {
  if (value == null || (typeof value === 'number' && !Number.isFinite(value))) return null;
  const text = String(value).trim();
  if (!text) return null;
  return /^\d+(?:\.\d+)?(?:\s*[-—–~～至]\s*\d+(?:\.\d+)?)?$/.test(text) ? `${text}员` : text;
}
