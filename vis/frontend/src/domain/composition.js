import { timepointMoment } from './snapshot.js';
import { deferredStaffFor } from './deferred_staff.js';

/** Reads current dataset/index snapshots on demand; owns no DOM or navigation. */
export function createCompositionModel({ getData, getIndex, getSnapshot, getStepReveal, getObservedEntityId }) {
  function displayStaffFor(entityId) {
    const byOfficial = new Map();
    for (const edge of (getSnapshot()?.staffEdges || getData().staffEdges || []).filter(edge => edge.org === entityId)) {
      const official = getIndex().entityMap.get(edge.official);
      if (!official?.title?.trim() || official.type !== "官职") continue;
      const current = byOfficial.get(edge.official);
      if (!current || (!current.staff_quota && edge.staff_quota)) {
        byOfficial.set(edge.official, edge);
      }
    }
    // 观察对象及任意层下属机构，本步撤去的编制都保留虚影书脊。
    const changes = getStepReveal()?.changes;
    const removed = [
      ...(entityId === getObservedEntityId() ? changes?.staffRemoved || [] : []),
      ...(changes?.descendantStaffChanges || []).filter((item) => item.org === entityId && item.kind === 'removed')
        .map((item) => ({ official: item.official, quota: item.from })),
    ]
        .filter((item) => !byOfficial.has(item.official) && getIndex().entityMap.get(item.official)?.title?.trim())
        .map((item) => ({ org: entityId, official: item.official, staff_quota: item.quota, ghostRemoved: true }));
    return [...byOfficial.values(), ...deferredStaffForView(entityId), ...removed];
  }

  function stepCompositionOfficials(entityId) {
    if (getStepReveal()?.closedCompositionIds?.includes(entityId)) return new Set();
    const changes = getStepReveal()?.changes;
    const officials = new Set();
    if (!changes) return officials;
    if (entityId === getObservedEntityId()) {
      for (const item of [...changes.staffAdded, ...changes.staffRemoved, ...changes.staffChanged]) officials.add(item.official);
    }
    for (const item of changes.descendantStaffChanges || []) {
      if (item.org === entityId) officials.add(item.official);
    }
    const endpoints = new Set((changes.relationChanges || []).flatMap(item => [item.source, item.target]));
    for (const edge of getSnapshot()?.staffEdges || []) {
      if (edge.org === entityId && endpoints.has(edge.official)) officials.add(edge.official);
    }
    return officials;
  }

  function staffEdgeMomentInfo(edge) {
    let best = null;
    for (const state of edge.states || []) {
      let stateBest = null;
      for (const id of [state.subject_timepoint_id, state.object_timepoint_id]) {
        const timepoint = getIndex().timepointRowById.get(id);
        const moment = timepointMoment(timepoint);
        if (moment != null && (!stateBest || moment > stateBest.moment)) stateBest = { moment, timepoint };
      }
      if (stateBest && (!best || stateBest.moment < best.moment)) best = stateBest;
    }
    return best;
  }

  function deferredStaffForView(entityId) {
    const snapshot = getSnapshot();
    if (!snapshot) return [];
    return deferredStaffFor({
      orgId: entityId,
      year: snapshot.year,
      moment: snapshot.moment,
      edgeMoment: (edge) => staffEdgeMomentInfo(edge)?.moment ?? null,
      currentStaffEdges: snapshot.staffEdges,
      allStaffEdges: getData().staffEdges,
    }).filter((edge) => {
      const official = getIndex().entityMap.get(edge.official);
      return official?.title?.trim() && official.type === "官职";
    }).map((edge) => {
      // 同一年内晚设的写月份（书脊上）与月日（提示里），跨年的写年份。
      const timepoint = staffEdgeMomentInfo(edge)?.timepoint;
      const sameYear = edge.deferredYear === snapshot.year;
      const monthText = timepoint?.month_text || "";
      return {
        ...edge,
        deferredShort: sameYear ? (monthText || "年内") : String(edge.deferredYear),
        deferredSuffix: sameYear ? "始见" : "年始见",
        deferredText: sameYear
          ? `${edge.deferredYear}年${monthText}${timepoint?.day_text || ""}`
          : `${edge.deferredYear}年`,
      };
    });
  }
  return { displayStaffFor, stepCompositionOfficials, staffEdgeMomentInfo, deferredStaffForView };
}
