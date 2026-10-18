// TimeScape 的渐进内容层级适配到宋代制度事件；数值是本系统参数，非论文原始阈值。
export const TIMESCAPE_SEMANTICS = Object.freeze({
  summaryZoom: 2,
  markersZoom: 4,
  textZoom: 6,
  fontSize: 13,
  summaryCharacters: 36,
  briefCharacters: 22,
  summaryWidth: 330,
  annotationWidth: 560,
});

export function timescapeSemanticStage(zoom = 1) {
  if (zoom >= TIMESCAPE_SEMANTICS.textZoom) return "events";
  if (zoom >= TIMESCAPE_SEMANTICS.markersZoom) return "eventLine";
  if (zoom >= TIMESCAPE_SEMANTICS.summaryZoom) return "description";
  return "name";
}

// 摘要只是已有事件文字的前缀，不拼接不同事件、不把模型生成内容当史料。
export function timescapeExcerpt(text, maximum) {
  const chars = [...String(text ?? "")];
  return chars.length <= maximum ? chars.join("") : `${chars.slice(0, maximum).join("")}…`;
}

export function timescapeEventText(event) {
  return String(event.text || event.title || "");
}

export function timescapeEventPriority(event, selectedEventId = null) {
  if (selectedEventId != null && String(event.id) === String(selectedEventId)) return 3;
  return ["record", "一般记载", "记载"].includes(event.kind) ? 0 : 1;
}

export function timescapeExactEvents(events, from, to) {
  return (events || []).filter(event => event.timeType === "exact"
    && event.year != null && Number.isFinite(Number(event.year))
    && Number(event.year) >= from && Number(event.year) < to);
}
