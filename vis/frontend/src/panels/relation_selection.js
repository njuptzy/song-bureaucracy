import { relationBasisPayload as buildRelationEvidence } from '../domain/relation_evidence.js';
import { hierarchyTimeEncoding } from '../domain/hierarchy_time_encoding.js';

/** Relation selection owns no layout: expand and year changes are semantic callbacks. */
export function createRelationSelection({ data, selection, actions }) {
function appendLinkHitArea(layer, polylines, segment, edge, encoding) {
  const hit = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
  hit.setAttribute("class", "dynamic-tree-link-hit");
  hit.setAttribute("points", segment.map((point) => point.join(",")).join(" "));
  hit.setAttribute("fill", "none");
  hit.setAttribute("stroke", "transparent");
  hit.setAttribute("stroke-width", "12");
  hit.setAttribute("pointer-events", "stroke");
  hit.style.cursor = "pointer";
  const parent = data.entities().get(edge.parent);
  const child = data.entities().get(edge.child);
  const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
  title.textContent = `查看依据：${parent?.title || edge.parent} → ${child?.title || edge.child}\n${encoding.description}`;
  hit.setAttribute("role", "button");
  hit.setAttribute("tabindex", "0");
  hit.setAttribute("aria-label", title.textContent);
  hit.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
    selectHierarchyLink(edge);
  });
  hit.appendChild(title);
  const selected = () => polylines.some(polyline => polyline.classList.contains("is-selected-relation"));
  hit.addEventListener("mouseenter", () => {
    if (selected()) return;
    polylines.forEach(polyline => { polyline.style.stroke = "#563905"; polyline.style.strokeWidth = "2px"; });
  });
  hit.addEventListener("mouseleave", () => {
    if (selected()) return;
    polylines.forEach(polyline => { polyline.style.removeProperty("stroke"); polyline.style.removeProperty("stroke-width"); });
  });
  hit.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    selectHierarchyLink(edge);
  });
  layer.appendChild(hit);
}

function hierarchyLinkRelationIds(edge) {
  return (edge.sourceRelationIds?.length ? edge.sourceRelationIds : [edge.id]).filter((id) => id != null);
}

function selectHierarchyLink(edge) {
  const current = selection.link.value;
  const deselect = current?.parentId === edge.parent && current?.childId === edge.child;
  selection.link.value = deselect ? null : { parentId: edge.parent, childId: edge.child };
  selection.relation.value = null;
  const relationIds = hierarchyLinkRelationIds(edge);
  actions.select( deselect ? null : {
    kind: "relation",
    id: relationIds[0],
    entityId: edge.child,
    relatedEntityIds: [edge.parent, edge.viaCollective].filter((id) => id != null),
    item: { evidenceKeys: relationIds.map((id) => `R${id}`), hierarchyLink: true },
  });
  actions.resetScroll();
  actions.refresh();
}

function hierarchyLinkDetailPayload() {
  const link = selection.link.value;
  const edge = (data.snapshot()?.hierarchyEdges || [])
    .find((item) => item.parent === link?.parentId && item.child === link?.childId);
  if (!edge) return null;
  const via = edge.viaCollective != null ? data.entities().get(edge.viaCollective) : null;
  return relationBasisPayload({
    source: data.entities().get(edge.parent),
    target: data.entities().get(edge.child),
    via,
    relationIds: hierarchyLinkRelationIds(edge),
    relationLabel: via ? `上下级机构（经统称“${via.title}”）` : "上下级机构",
    timeEvidence: hierarchyTimeEncoding(edge, data.timepoints(), new Map((data.get().timelineRelations || []).map(row => [String(row.id), row])), data.entities(), data.snapshot()?.moment).description,
  });
}

function stripRelationDetailPayload() {
  const relation = selection.relation.value;
  if (!relation) return null;
  return relationBasisPayload({
    source: data.entities().get(relation.source),
    target: data.entities().get(relation.target),
    relationIds: [relation.id],
    relationLabel: String(relation.display_relation_type || relation.relation_type || "关联"),
  });
}

function selectStripRelation(relation, year) {
  if (!relation) return;
  selection.link.value = null;
  selection.relation.value = relation;
  const keepSelected = selection.entityId.value;
  const ends = [relation.source, relation.target].map((id) => data.entities().get(id)).filter((entity) => entity?.type === "机构");
  const reveal = () => {
    selection.entityId.value = keepSelected;
    if (selection.mode.value === "hierarchy") actions.reveal(ends);
  };
  actions.select( {
    kind: "relation",
    id: relation.id,
    entityId: relation.target,
    relatedEntityIds: [relation.source].filter((id) => id != null),
    item: { evidenceKeys: [relation.evidence_key || `R${relation.id}`] },
  });
  actions.resetScroll();
  const [start, end] = selection.range.value;
  if (Number.isFinite(year) && !(start === year && end === year)) {
    actions.commitRange([year, year], { beforeRender: reveal });
    return;
  }
  reveal();
  actions.refresh();
}

function relationBasisPayload(options) {
  return buildRelationEvidence(options, { data: data.get(), entityMap: data.entities(), timepointRowById: data.timepoints(),
    timepointOwner: data.pointOwner, entityDictionary: data.dictionary, year: data.year() });
}
return {appendLinkHitArea,hierarchyLinkRelationIds,selectHierarchyLink,hierarchyLinkDetailPayload,stripRelationDetailPayload,selectStripRelation,relationBasisPayload};
}
