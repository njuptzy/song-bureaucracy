/**
 * 基于职掌引文措辞的编制角色层级推断工具：从“掌总领/贰之/分案/吏额”等史料短语推断长官、副贰、属官与吏员大致排布次序并保留匹配引文。
 */

// 官职角色的证据规则：总览（TimeScape）与主界面左栏统计共用，保证“官 / 吏 / 官吏未定”口径一致。

/**
 * 扫描职掌与编制引文中的制度措辞模式，返回推断角色类别、置信度及命中的原句证据。
 * @param {string[]} texts 待分析的引文与职掌文本列表
 * @param {boolean} [institutional=false] 是否按机构级职能措辞匹配
 * @returns {{ role: string, confidence: number, match: string|null }} 角色推断结果
 */
export function evidenceRole(texts, institutional = false) {
  // These are evidence phrases, never a list of favoured entity names. Keep the
  // matching quotation so the UI can explain an approximate display priority.
  const rules = institutional ? [
    ["head", 0.95, /(?:^|[。；])(?:本[司省寺监局院]?[，。]?|其)?(?:总领|总掌|统管|总辖|统领)(?:天下|全国|诸|各)/],
    ["specialist", 0.65, /(?:^|[。；])(?:本[司省寺监局院]?[，。]?|其)?(?:专掌|专管|专司)/],
  ] : [
    ["chief_clerk", 0.85, /吏人中地位最高|吏(?:员|人)之首|吏首|吏长/],
    ["deputy", 0.8, /副长官|副贰|佐贰|贰官/],
    ["head", 0.95, /^(?:最高|正)?长官$|(?:为|任|系|是)[^，。；]{0,12}(?:最高|正)?长官|(?:^|[，。；])(?:总领|总掌|统领|总辖)/],
    ["specialist", 0.65, /技术官|专掌|专管|专司/],
  ];
  for (const [role, score, pattern] of rules) {
    const evidence = texts.find(text => pattern.test(text));
    if (evidence) return { role, score, roleEvidence: evidence };
  }
  const clerk = texts.find(text => /(?:吏员|公吏|胥吏|人吏|书吏|吏额|^吏$)/.test(text));
  if (!institutional && clerk) return { role: "clerk", score: 0.5, roleEvidence: clerk };
  const officer = texts.find(text => /(?:职事官|差遣官|^官$)/.test(text));
  if (!institutional && officer) return { role: "officer", score: 0.5, roleEvidence: officer };
  return { role: "unknown", score: 0.5, roleEvidence: "" };
}

/**
 * 将细分角色归并为主官署（`office`）、吏员（`clerk`）或未知（`unknown`）大类。
 * @param {string} role 细分角色名
 * @returns {'clerk'|'unknown'|'office'} 角色大类标识
 */
export const roleType = role => role === "clerk" || role === "chief_clerk" ? "clerk" : role === "unknown" ? "unknown" : "office";
