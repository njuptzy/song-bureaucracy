import { resolveHierarchyContext } from '../../domain/hierarchy_navigation.js';

/** Applies change targets to existing hierarchy expansion, without replacing its layout. */
export function createStepExpansion({expansion, getSnapshot, getObservedId, getIndex, getCategory,
  getEdges, focusContext, ghostPlacement, setPanFocus, composition}) {
  const entityCategory = entity => entity.category || "中央机构";
  function stepRelationInstitutions(changes) {
    const endpoints = new Set((changes?.relationChanges || []).flatMap(item => [item.source, item.target]));
    return [...new Set((getSnapshot()?.staffEdges || [])
      .filter(edge => endpoints.has(edge.official)).map(edge => edge.org))];
  }

  function revealObservedGhost() {
    const placement = ghostPlacement(getSnapshot());
    if (!placement) return;
    const entity = getIndex().entityMap.get(placement.id);
    const parent = getIndex().entityMap.get(placement.parent);
    const previousPath = expansion.expandedHierarchyPath;
    const previousGroups = expansion.expandedInstitutionGroupIds;
    if (parent) {
      focusContext(parent, true);
      expansion.expandedHierarchyPath = [...new Set([...expansion.expandedHierarchyPath, parent.id])];
    } else if (entity) {
      focusContext(entity, true);
    }
    expansion.expandedHierarchyPath = [...new Set([...previousPath, ...expansion.expandedHierarchyPath])];
    expansion.expandedInstitutionGroupIds = [...new Set([...previousGroups, ...expansion.expandedInstitutionGroupIds])];
    expansion.collapsedHierarchyIds.delete(`category:${getCategory()}`);
    setPanFocus(`ghost:${placement.id}`);
  }

  function revealStepChanges(changes) {
    const snapshot = getSnapshot();
    if (!snapshot) return;
    // 关系端点也可能是官职、统称、治所或已撤实体，不能将它们当作
    // 当前根机构定位而打开无关制度组。官职由所属机构定位，缺席实体由虚影揭示。
    const canRevealInstitution = (id) => getIndex().entityMap.get(id)?.type === "机构"
      && snapshot.entityIds.has(id)
      && !getIndex().collectiveEntityIds.has(id)
      && !getIndex().seatEntityIds.has(id);
    // 观察的机构此刻已改名：展开、定位都落到新名（同一机构）上。
    const observed = getIndex().entityMap.get(getObservedId());
    const renamedTo = observed && !snapshot.entityIds.has(observed.id)
      ? [...(snapshot.renamedFrom || [])].find(([, from]) => from === observed.id)?.[0]
      : null;
    const anchor = renamedTo != null ? getIndex().entityMap.get(renamedTo) : observed;
    const anchorPresent = anchor && snapshot.entityIds.has(anchor.id);
    const staffChanged = changes.staffAdded.length || changes.staffRemoved.length || changes.staffChanged.length;
    // 每个变化对象都累积展开路径，不只取第一个后继。跨类别仍由完整明细保留。
    const category = getCategory();
    const paths = new Set(expansion.expandedHierarchyPath);
    const groups = new Set(expansion.expandedInstitutionGroupIds);
    const targets = new Set([
      ...(anchorPresent ? [anchor.id] : []), ...changes.appeared,
      ...(changes.renamed || []).map((item) => item.to),
      ...changes.reparented.flatMap((item) => [item.id, ...item.from, ...item.to]),
      ...changes.childrenAdded, ...changes.childrenRemoved,
      ...changes.disappearedFrom.flatMap((item) => item.from.length ? item.from : [item.id]),
      ...(changes.descendantChanges || []).flatMap((item) => [item.id, ...item.from, ...item.to]),
      ...(changes.descendantStaffChanges || []).map((item) => item.org),
      ...(changes.relationChanges || []).flatMap((item) => [item.source, item.target]),
      ...stepRelationInstitutions(changes),
    ]);
    for (const id of targets) {
      const entity = getIndex().entityMap.get(id);
      if (!canRevealInstitution(id)) continue;
      const context = resolveHierarchyContext(id, getEdges(), getIndex().entityMap);
      if (entityCategory(context.root || entity) !== category) continue;
      focusContext(entity, true);
      expansion.expandedHierarchyPath.forEach((item) => paths.add(item));
      expansion.expandedInstitutionGroupIds.forEach((item) => groups.add(item));
    }
    expansion.expandedHierarchyPath = [...paths];
    expansion.expandedInstitutionGroupIds = [...groups];
    expansion.collapsedHierarchyIds.delete(`category:${category}`);
    for (const { from } of [...changes.disappearedFrom, ...(changes.descendantChanges || [])]) {
      for (const parentId of from.filter(canRevealInstitution)) {
        expansion.expandedHierarchyPath = [...new Set([...expansion.expandedHierarchyPath, parentId])];
      }
    }
    // 需要露出的下级：新增的下级、改隶到观察机构名下的机构，以及撤去/移出的下级（以虚影显示）。
    const addedChildren = [
      ...changes.childrenAdded,
      ...changes.reparented.filter((item) => item.to.includes(anchor?.id)).map((item) => item.id),
      ...changes.childrenRemoved,
    ]
      .map((id) => getIndex().entityMap.get(id))
      .filter(Boolean);
    if (anchorPresent) {
      setPanFocus(anchor.id);
      if (addedChildren.length) {
        expansion.expandedHierarchyPath = [...new Set([...expansion.expandedHierarchyPath, anchor.id])];
      }
      if (staffChanged) {
        composition.expandedId = anchor.id;
        composition.field = "duty";
        composition.officialId = null;
        // 书脊多时卡片可横向滚动：滚到第一根有变化的书脊（新增、员额变化或撤去虚影），前留一根作参照。
        const changedOfficials = new Set([
          ...changes.staffAdded.map((item) => item.official),
          ...changes.staffChanged.map((item) => item.official),
          ...changes.staffRemoved.map((item) => item.official),
        ]);
        const firstChanged = composition.displayStaffFor(anchor.id).findIndex((edge) => changedOfficials.has(edge.official));
        composition.scrollOffset = Math.max(0, (firstChanged - 1) * composition.barPitch);
      } else if (composition.expandedId === anchor.id) {
        composition.expandedId = null;
      }
      return;
    }
    if (composition.expandedId === anchor?.id) composition.expandedId = null;
  }
  return { stepRelationInstitutions, revealObservedGhost, revealStepChanges };
}
