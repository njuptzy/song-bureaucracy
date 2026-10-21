import { classifyExistenceEffect } from "./entity_lifecycle.js";

// 统称的整体设撤落到其下各实例：统称被罢，其下实例同时被罢；统称复置，其下实例同时复置。
// 例如“三司度支诸案 · 元丰改制 · 诸案统罢”，发运案、斛斗案等各自在元丰改制时结束。
//
// 只传递“整体”的设撤，不传递改名、分合、改制等形态变化（那些由各实例自己的记载与演变关系决定）：
// - 罢：事件类型为罢废（abolish）或并入（incorporate，及写明“并入/归入”的合并），且
//   统称自身判为撤销，或文字写明整体罢废（“诸案统罢”“随殿中省罢”“三个留台均罢置”等）；
// - 复：统称自身判为设立，且事件类型为复置（restore），或此前已有一次罢废传下去（“复置，此后不废”
//   常被记成普通设立）——否则实例会停在被罢状态。统称的首次“始置”不传，实例各有自己的设立记载。
// 文字若在“罢”字之后点名了部分实例（“罢去太尉、司徒、司空”），只传给被点名的实例。
// 实例自己在同一年（±1）已有同向的设撤记载时不再重复；实例归入统称晚于该事件时也不传。
//
// 返回 Map<实例 id, 派生时间点[]>。派生时间点沿用原时间点的纪年字段，lifecycle_effect 写明
// activate / deactivate，并以 inheritedFrom 记下来源统称与原时间点；它们不入库，只供截面与时间线使用。

const WHOLE_ABOLISH = /^(?:诸[^，。；、]{0,4}(?:统|皆|俱)?罢|[^，。；]{0,4}(?:统|皆|俱|均|全|尽|悉)罢|随[^，。；]{1,8}罢)/;
const DIRECTIONS = "左右东西南北上下内外前后";

function mentionedAfterAbolish(text, title) {
  const index = text.indexOf("罢");
  const tail = index >= 0 ? text.slice(index + 1) : "";
  if (!tail || !title) return false;
  if (tail.includes(title)) return true;
  // “罢左、右计勾院”“罢左右天厩坊”：成对方位词共用后半名称
  return DIRECTIONS.includes(title[0]) && tail.includes(title.slice(1))
    && new RegExp(`${title[0]}[、，]?[${DIRECTIONS}]?${title.slice(1)}|[${DIRECTIONS}][、，]?${title[0]}${title.slice(1)}`).test(tail);
}

function inheritedEffect(timepoint, collective, classify, abolishedBefore) {
  if (timepoint?.year_start == null) return null;
  const text = String(timepoint.event || "");
  const own = classify(timepoint, collective);
  const ending = timepoint.event_type === "abolish"
    || timepoint.event_type === "incorporate"
    || (timepoint.event_type === "merge" && /并入|并归|归入/.test(text));
  if (ending && (own === "deactivate" || WHOLE_ABOLISH.test(text))) return "deactivate";
  if (own === "activate" && (timepoint.event_type === "restore" || abolishedBefore)) return "activate";
  return null;
}

export function collectiveLifecycleTimepoints(data, classify = classifyExistenceEffect) {
  const result = new Map();
  const entityById = new Map((data?.entities || []).map((entity) => [entity.id, entity]));
  const membersByCollective = new Map();
  for (const edge of data?.collectiveInstanceEdges || []) {
    const starts = (edge.periods || []).map((period) => period?.start).filter(Number.isFinite);
    const since = starts.length ? Math.min(...starts) : null;
    if (!membersByCollective.has(edge.collective)) membersByCollective.set(edge.collective, new Map());
    const members = membersByCollective.get(edge.collective);
    const previous = members.get(edge.instance);
    members.set(edge.instance, previous == null || since == null ? (previous ?? since) : Math.min(previous, since));
  }
  for (const collectiveId of data?.collectiveEntityIds || []) {
    const collective = entityById.get(collectiveId);
    const members = membersByCollective.get(collectiveId);
    if (!collective || !members?.size) continue;
    const ordered = [...(data.timepoints?.[String(collectiveId)] || [])]
      .sort((a, b) => (a.year_start ?? Infinity) - (b.year_start ?? Infinity) || (a.sort_order ?? 0) - (b.sort_order ?? 0));
    let abolishedBefore = false;
    for (const timepoint of ordered) {
      const effect = inheritedEffect(timepoint, collective, classify, abolishedBefore);
      if (!effect) continue;
      if (effect === "deactivate") abolishedBefore = true;
      const text = String(timepoint.event || "");
      const allMembers = [...members];
      const named = effect === "deactivate"
        ? allMembers.filter(([instanceId]) => mentionedAfterAbolish(text, entityById.get(instanceId)?.title))
        : [];
      const eventEnd = timepoint.year_end ?? timepoint.year_start;
      for (const [instanceId, since] of named.length ? named : allMembers) {
        if (since != null && since > eventEnd) continue;
        const instance = entityById.get(instanceId);
        if (!instance) continue;
        const duplicate = (data.timepoints?.[String(instanceId)] || []).some((own) => (
          own.year_start != null
          && Math.abs(own.year_start - timepoint.year_start) <= 1
          && classify(own, instance) === effect
        ));
        if (duplicate) continue;
        if (!result.has(instanceId)) result.set(instanceId, []);
        result.get(instanceId).push({
          ...timepoint,
          id: `${timepoint.id}@${instanceId}`,
          prev_id: null,
          succ_id: null,
          lifecycle_effect: effect,
          inheritedFrom: { collectiveId, timepointId: timepoint.id },
        });
      }
    }
  }
  return result;
}
