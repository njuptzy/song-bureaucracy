/**
 * 纯 V3 实体时间线关系与职事聚合器（含 WeakMap 缓存与共享滚动辅助）。
 *
 * 严格按 V3 解耦 Schema（Relations / DutyAssignments）与共享枚举 `v3_enums.js` 构建，
 * 不依赖旧 V2 `ownPointIds` 排除逻辑。
 */
import { RelationType, formatRelationKey, isDutyTransferId } from "../../../shared/v3_enums.js";

const v3IndexCache = new WeakMap();

function getV3Index(dataset) {
  if (!dataset || typeof dataset !== "object") {
    return { relations: [], duties: [], relsByEntity: new Map(), staffByOrg: new Map(), dutiesByOwner: new Map(), renameAdj: new Map() };
  }
  const rels = dataset.timelineRelations || [];
  const duties = dataset.dutyAssignments || [];
  const cached = v3IndexCache.get(dataset);
  if (cached && cached.relsRef === rels && cached.dutiesRef === duties) return cached;

  const relsByEntity = new Map();
  const staffByOrg = new Map();
  const renameAdj = new Map();
  const pushMap = (map, key, val) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(val);
  };

  for (const rel of rels) {
    if (!rel || rel._revision_status === "deleted" || rel._revision_status === "before") continue;
    const sId = Number(rel.subject_entity_id);
    const oId = Number(rel.object_entity_id);
    if (Number.isSafeInteger(sId) && sId > 0) pushMap(relsByEntity, sId, rel);
    if (Number.isSafeInteger(oId) && oId > 0 && oId !== sId) pushMap(relsByEntity, oId, rel);
    if (rel.relation_type === RelationType.STAFFING && Number.isSafeInteger(sId) && Number.isSafeInteger(oId) && oId > 0) {
      pushMap(staffByOrg, sId, oId);
    }
    if (rel.evolve_kind === "rename" || String(rel.subtype_code || "") === "22" || rel.relation_subtype === "改名") {
      if (Number.isSafeInteger(sId) && sId > 0 && Number.isSafeInteger(oId) && oId > 0) {
        pushMap(renameAdj, sId, oId);
        pushMap(renameAdj, oId, sId);
      }
    }
  }

  const dutiesByOwner = new Map();
  for (const da of duties) {
    if (!da || da._revision_status === "deleted" || da._revision_status === "before") continue;
    const ownerId = Number(da.entity_id);
    if (Number.isSafeInteger(ownerId) && ownerId > 0) pushMap(dutiesByOwner, ownerId, da);
  }

  const idx = { relsRef: rels, dutiesRef: duties, relations: rels, duties, relsByEntity, staffByOrg, dutiesByOwner, renameAdj };
  v3IndexCache.set(dataset, idx);
  return idx;
}

/** 收集同改名谱系的全部实体 ID。 */
export function resolveLineageEntityIds(dataset, entityId, includeRenames = false) {
  const rootId = Number(entityId);
  const out = new Set();
  if (!Number.isSafeInteger(rootId) || rootId <= 0) return out;
  out.add(rootId);
  if (!includeRenames) return out;
  const idx = getV3Index(dataset);
  const queue = [rootId];
  while (queue.length) {
    const cur = queue.shift();
    for (const nxt of idx.renameAdj.get(cur) || []) {
      if (!out.has(nxt)) {
        out.add(nxt);
        queue.push(nxt);
      }
    }
  }
  return out;
}

/**
 * 构建指定实体的纯 V3 关系事件与职事归属事件列表（含直属编制官职 #16/#17 职事）。
 */
export function buildV3TimelineEvents({ dataset, entityMap, entityId, includeRenames = false }) {
  const lineageEntityIds = resolveLineageEntityIds(dataset, entityId, includeRenames);
  if (!lineageEntityIds.size) return { lineageEntityIds, relEvents: [], dutyEvents: [] };
  const idx = getV3Index(dataset);

  const seenRelIds = new Set();
  const relEvents = [];
  for (const eid of lineageEntityIds) {
    for (const rel of idx.relsByEntity.get(eid) || []) {
      const rid = rel.id;
      if (seenRelIds.has(rid)) continue;
      seenRelIds.add(rid);
      const tInfo = rel.time || {};
      const yr = tInfo.year_start != null && tInfo.year_start !== "" && Number.isFinite(Number(tInfo.year_start))
        ? Number(tInfo.year_start) : null;
      const sId = Number(rel.subject_entity_id);
      const oId = Number(rel.object_entity_id);
      const sTitle = entityMap?.get(sId)?.title || `#${sId}`;
      const oTitle = entityMap?.get(oId)?.title || `#${oId}`;
      const quotaSuffix = rel.staff_quota ? `（${rel.staff_quota}员）` : "";
      const relLabel = rel.subtype_label || rel.evolve_kind || rel.relation_type || "关系";
      const text = String(rel.summary || "").trim() || `${sTitle} → ${oTitle}${quotaSuffix}`;
      const relKey = formatRelationKey(rid);
      const normRid = isDutyTransferId(rid) ? rid : Number(rid);
      relEvents.push({
        id: relKey,
        relationId: normRid,
        isV3Relation: true,
        relation: rel,
        year: yr,
        kind: rel.relation_type || "record",
        item: {
          id: relKey,
          relationId: normRid,
          isV3Relation: true,
          raw_time: tInfo.raw_time || tInfo.time || "",
          time: tInfo.time || tInfo.raw_time || "",
          time_type: tInfo.time_type || "",
          year_start: yr,
          year_end: tInfo.year_end != null && tInfo.year_end !== "" && Number.isFinite(Number(tInfo.year_end))
            ? Number(tInfo.year_end) : yr,
          sort_order: tInfo.sort_order ?? null,
          event: text,
          event_type: rel.relation_type || "record",
          change_type: relLabel,
          change_review_status: rel.change_review_status || "",
        },
      });
    }
  }

  // 职事归属作用域严格限定在「本谱系机构 + 其直属编制官职」。
  const dutyOwnerIds = new Set(lineageEntityIds);
  for (const eid of lineageEntityIds) {
    for (const offId of idx.staffByOrg.get(eid) || []) dutyOwnerIds.add(offId);
  }
  const dutyEvents = [];
  const seenDaIds = new Set();
  for (const ownerId of dutyOwnerIds) {
    const ownerEnt = entityMap?.get(ownerId);
    const isOfficeDuty = ownerEnt?.type === "官职";
    const ownerPrefix = isOfficeDuty || !lineageEntityIds.has(ownerId) ? `${ownerEnt?.title || `#${ownerId}`} · ` : "";
    for (const da of idx.dutiesByOwner.get(ownerId) || []) {
      const daId = Number(da.id);
      if (seenDaIds.has(daId)) continue;
      seenDaIds.add(daId);
      const tInfo = da.time || {};
      const yr = tInfo.year_start != null && tInfo.year_start !== "" && Number.isFinite(Number(tInfo.year_start))
        ? Number(tInfo.year_start) : null;
      const actionTag = da.action === "revoke" ? "罢掌" : da.action === "assign" ? "增掌" : "";
      const label = isOfficeDuty ? "官职职事" : "机构职事";
      const text = String(da.summary || "").trim() || `${ownerPrefix}${actionTag}${da.duty_name || ""}`;
      dutyEvents.push({
        id: `DA${daId}`,
        dutyAssignmentId: daId,
        isV3Duty: true,
        dutyAssignment: da,
        year: yr,
        kind: label,
        item: {
          id: `DA${daId}`,
          dutyAssignmentId: daId,
          isV3Duty: true,
          raw_time: tInfo.raw_time || tInfo.time || "",
          time: tInfo.time || tInfo.raw_time || "",
          time_type: tInfo.time_type || "",
          year_start: yr,
          year_end: tInfo.year_end != null && tInfo.year_end !== "" && Number.isFinite(Number(tInfo.year_end))
            ? Number(tInfo.year_end) : yr,
          sort_order: tInfo.sort_order ?? null,
          event: text,
          event_type: label,
          change_type: label,
          change_review_status: "",
        },
      });
    }
  }

  return { lineageEntityIds, relEvents, dutyEvents };
}

/** 统一滚动辅助：仅当目标行位于可视区之外或需要对齐顶部时才滚动容器。 */
export function scrollRowIntoViewIfNeeded(scrollContainer, row, { margin = 8 } = {}) {
  if (!scrollContainer || !row) return;
  let top = 0;
  let cur = row;
  while (cur && cur !== scrollContainer) {
    top += cur.offsetTop || 0;
    cur = cur.offsetParent;
  }
  const viewTop = scrollContainer.scrollTop || 0;
  const viewH = scrollContainer.clientHeight || 0;
  const rowH = row.offsetHeight || 0;
  if (viewH > 0 && top >= viewTop && top + rowH <= viewTop + viewH) return;
  scrollContainer.scrollTop = Math.max(0, top - margin);
}
