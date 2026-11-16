import { collapseRuns, joinYearUnder, orderRow, rowYearChanges, runTitle } from '../../layout/row_collapse.js';

/** Folding is presentation state. A run never becomes a historical institution. */
export function createHierarchyRows({ queries, expansion, getSelection, getSnapshot, getIndex, getChangeTimeline }) {
  const { hierarchyEdgesForView } = queries;
  const state = { current: null, cache: null, openRuns: new Set(), openYear: null };
  function buildRowCollapse() {
    const year = getSelection().year;
    const snapshot = getSnapshot();
    if (!getSelection().rowCollapseEnabled || year == null || !snapshot || getSelection().viewMode !== "hierarchy" || getSelection().stepReveal
      || getSelection().visibleEntityIds || !getChangeTimeline()) return null;
    if (state.openYear !== year) {
      state.openRuns.clear();
      state.openYear = year;
    }
    const edges = hierarchyEdgesForView();
    if (state.cache?.year !== year || state.cache.timeline !== getChangeTimeline()
      || state.cache.edges !== edges || state.cache.snapshot !== snapshot) {
      const parents = new Map();
      for (const edge of edges) {
        if (!parents.has(edge.child)) parents.set(edge.child, []);
        parents.get(edge.child).push(edge.parent);
      }
      const { chars, disappeared } = rowYearChanges(getChangeTimeline(), year, {
        renamedFrom: snapshot.renamedFrom || new Map(),
        parentsOf: (id) => parents.get(id) || [],
      });
      state.cache = { year, timeline: getChangeTimeline(), edges, snapshot, chars, disappeared };
    }
    const keep = new Set([...state.cache.chars.keys(), ...expansion.expandedHierarchyPath,
      getSelection().selectedId, getSelection().observedId, expansion.lastExpandedHierarchyId].filter((id) => id != null));
    return { year, chars: state.cache.chars, disappeared: state.cache.disappeared, keep };
  }

  function addRowCollapseGhosts(plan) {
    const snapshot = getSnapshot();
    for (const { id, parentsFrom } of state.current?.disappeared || []) {
      if (!getIndex().entityMap.get(id) || snapshot?.entityIds.has(id)) continue;
      const parents = parentsFrom.filter((parentId) => snapshot?.entityIds.has(parentId));
      if (!parents.length) {
        if (!parentsFrom.length && !plan.rootGhosts.has(id)) plan.rootGhosts.set(id, "撤");
        continue;
      }
      for (const parentId of parents) {
        if (!plan.childGhosts.has(parentId)) plan.childGhosts.set(parentId, []);
        if (!plan.childGhosts.get(parentId).some((item) => item.id === id)) plan.childGhosts.get(parentId).push({ id, tag: "撤" });
      }
    }
  }

  function rowExistenceState(entityId) {
    const snapshot = getSnapshot();
    if (snapshot?.weakPresumedEntityIds?.has(entityId)) return "weak";
    if (snapshot?.presumedEntityIds?.has(entityId)) return "presumed";
    if (snapshot?.possibleEntityIds?.has(entityId)) return "possible";
    return "certain";
  }

  function collapseRowChildren(parentKey, nodes, parentId = null, { force = false } = {}) {
    if (!state.current && !force) return nodes;
    // 先按确定性分段（确定、推定、可能、弱推定，从左到右）；段内无变化的在前、合成一格，
    // 有变化的与路径上的在后，各按归入该上级的先后。当年撤去的虚影排在“确定”段内。
    const stateOf = (node) => (node.isGhost || node.isVirtual ? "certain" : rowExistenceState(node.id));
    const joinOf = (node) => {
      const id = node.isGhost ? node.ghostOf : node.id;
      return typeof id === "number" ? joinYearUnder(getChangeTimeline()?.get(id), parentId, state.current?.year ?? getSelection().year) : -Infinity;
    };
    const isKept = (node) => node.isGhost || node.isVirtual || node.isRun
      || state.current?.keep.has(node.id) || node.id === getSelection().selectedId || node.id === getSelection().observedId
      || Boolean(node.children?.length);
    const ordered = orderRow(nodes, { stateOf, joinOf, isKept });
    // 已点开的段：给其中各机构记下段键，供在段首放“收起”小牌。
    for (const item of collapseRuns(ordered, isKept, { minRun: 1, parentKey: String(parentKey), groupOf: stateOf })) {
      if (item.isRun && state.openRuns.has(item.key)) item.members.forEach((member) => { member.openRunKey = item.key; });
    }
    // 每一行都按变化收起，整行无事也收成一格，点开就地铺回；合并格不跨确定性分段。
    // 无变化的不论几个都合并（一个也成格），只留有变化的与当前路径上的机构单独画出。
    // 点开的段在原合并格的位置留一块窄牌“收起”，铺回的机构紧随其后，点它合回一格。
    const closed = new Set();
    return collapseRuns(ordered, isKept, {
      minRun: 1,
      parentKey: String(parentKey),
      isOpen: (key) => state.openRuns.has(key),
      groupOf: stateOf,
    }).flatMap((item) => {
      const key = item.openRunKey;
      if (item.isRun || !key || !state.openRuns.has(key) || closed.has(key)) return [item];
      closed.add(key);
      return [{
        id: `runclose:${key}`,
        isRun: true,
        isRunClose: true,
        runKey: key,
        title: "收起",
        memberTitles: [],
        memberStates: [stateOf(item)],
        childCount: 0,
        hiddenCount: 0,
        children: [],
      }, item];
    }).map((item) => (item.isRun && !item.isRunClose ? {
      id: `run:${item.key}`,
      isRun: true,
      runKey: item.key,
      title: runTitle(item.members[0].title, item.members.length),
      memberEntityIds: item.members.map((member) => member.id),
      memberTitles: item.members.map((member) => member.title),
      memberStates: item.members.map((member) => rowExistenceState(member.id)),
      childCount: 0,
      hiddenCount: 0,
      children: [],
    } : item));
  }
  return { state, buildRowCollapse, addRowCollapseGhosts, rowExistenceState, collapseRowChildren };
}
