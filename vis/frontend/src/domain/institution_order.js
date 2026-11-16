/**
 * 读取实体有效的正整数 `source_order` 字段值。
 * @param {object|null} entity 实体对象
 * @returns {number|null} 正整数次序或 `null`
 */
/**
 * 机构同级排序规则工具：严格优先遵循辞典/史料原始编排次序（`source_order`），缺省时以实体 ID 兜底。
 */
function validSourceOrder(entity) {
  const value = Number(entity?.source_order);
  return Number.isInteger(value) && value > 0 ? value : null;
}

/**
 * 对数值型或字符串型实体 ID 执行稳定升序比较。
 * @param {number|string} firstId 实体 ID A
 * @param {number|string} secondId 实体 ID B
 * @returns {number} 比较差值
 */
function compareEntityIds(firstId, secondId) {
  const firstNumber = Number(firstId);
  const secondNumber = Number(secondId);
  if (Number.isFinite(firstNumber) && Number.isFinite(secondNumber)) {
    return firstNumber - secondNumber;
  }
  return String(firstId ?? "").localeCompare(String(secondId ?? ""), "zh", { numeric: true });
}

/**
 * 按 `source_order` 升序比较两个机构对象（无 `source_order` 者排后并按 ID 兜底）。
 * @param {object|null} first 机构 A
 * @param {object|null} second 机构 B
 * @returns {number} 比较差值
 */
export function compareInstitutionsBySourceOrder(first, second) {
  const firstOrder = validSourceOrder(first);
  const secondOrder = validSourceOrder(second);
  if (firstOrder !== null || secondOrder !== null) {
    if (firstOrder === null) return 1;
    if (secondOrder === null) return -1;
    if (firstOrder !== secondOrder) return firstOrder - secondOrder;
  }

  const titleOrder = String(first?.title || "").localeCompare(
    String(second?.title || ""),
    "zh",
  );
  return titleOrder || compareEntityIds(first?.id, second?.id);
}

/**
 * 通过实体映射表按史料出现次序比较两个机构 ID。
 * @param {Map<number, object>} entityMap 实体映射表
 * @param {number} firstId 机构 ID A
 * @param {number} secondId 机构 ID B
 * @returns {number} 比较差值
 */
export function compareInstitutionIdsBySourceOrder(entityMap, firstId, secondId) {
  return compareInstitutionsBySourceOrder(entityMap.get(firstId), entityMap.get(secondId));
}

