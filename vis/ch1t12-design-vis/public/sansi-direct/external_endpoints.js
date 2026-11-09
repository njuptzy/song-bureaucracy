// Non-temporal entry points to evidence outside the displayed institution scope.
// These records never add a subordinate, infer a date, or classify a succession.
const numericId = value => value !== null && value !== undefined && value !== ''
  && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;

export function buildExternalEndpointGroups(data) {
  const visible = new Map((data.orgs || []).map(org => [numericId(org.id), org]).filter(([id]) => id !== null));
  const external = new Map((data.externalOrgs || []).map(org => [numericId(org.id), org]).filter(([id]) => id !== null));
  const groups = new Map(), seen = new Set();
  for (const relation of data.allLinks || data.links || []) {
    const id = numericId(relation.id), source = numericId(relation.source), target = numericId(relation.target);
    if (id === null || source === null || target === null) continue;
    const sourceVisible = visible.has(source), targetVisible = visible.has(target);
    if (sourceVisible === targetVisible) continue;
    const externalId = sourceVisible ? target : source;
    if (!external.has(externalId)) continue;
    // A relation may expose more than one branch. Remove repeated branches,
    // rather than losing all later endpoints sharing a relation identifier.
    const key = `${id}:${source}:${target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const ownerId = sourceVisible ? source : target;
    const sourceOrg = visible.get(source) || external.get(source);
    const targetOrg = visible.get(target) || external.get(target);
    const sourceTitle = sourceOrg?.title || relation.sourceTitle || '';
    const targetTitle = targetOrg?.title || relation.targetTitle || '';
    const entry = {
      id, source, target, sourceTitle, targetTitle,
      direction: sourceVisible ? 'outgoing' : 'incoming',
      externalId, externalTitle: sourceVisible ? targetTitle : sourceTitle,
      relation,
      evidence: data.relationEvidence?.[relation.evidenceKey || `R${id}`] || relation,
    };
    if (!groups.has(ownerId)) groups.set(ownerId, []);
    groups.get(ownerId).push(entry);
  }
  return groups;
}
