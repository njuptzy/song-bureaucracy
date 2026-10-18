// 横排文字只使用已有格子的空间；测量结果不能反过来改变员额面积。
export function fitHorizontalCompositionText({
  title, staffText, width, height, titleSize, staffSize, padding = 5,
}, measure) {
  const available = Math.max(0, width - padding * 2);
  const titleWidth = measure(String(title || ""), "title");
  const titleBottom = padding + titleSize;
  const result = { showTitle: false, titleWidth, titleY: titleBottom, staffLines: [], staffY: titleBottom + 5 + staffSize, lineHeight: staffSize * 1.4 };
  if (!title || titleWidth > available || titleBottom + padding > height) return result;
  result.showTitle = true;
  const text = String(staffText || "");
  if (!text) return result;
  let line = "";
  const lines = [];
  for (const character of Array.from(text)) {
    if (measure(line + character, "staff") <= available) line += character;
    else {
      if (!line || measure(character, "staff") > available) return result;
      lines.push(line);
      line = character;
    }
  }
  if (line) lines.push(line);
  if (result.staffY + (lines.length - 1) * result.lineHeight + padding <= height) result.staffLines = lines;
  return result;
}
