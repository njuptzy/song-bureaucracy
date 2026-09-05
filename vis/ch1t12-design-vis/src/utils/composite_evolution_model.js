import { buildYearSnapshot } from "./snapshot.js";

const CHANGE_CATEGORIES = Object.freeze({
  name: "名称变化",
  structure: "机构设置变化",
  staff: "官员设置及职级变化",
  duty: "职责变化",
});

const NAME_PATTERN = /改称|改名|更名|称为|号曰|旧称|别名|简称/;
const DUTY_PATTERN = /职掌|掌管|掌其|掌[^\s，。；、]{1,8}|移交|归.*掌|分掌|兼领|专掌/;
const STRUCTURE_PATTERN = /改隶|改置|始置|初置|复置|罢置|罢废|废置|并入|分置|增置|裁撤|省并/;

function normalizeId(value) {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : value;
}

function finiteYear(value) {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.round(numeric) : null;
}

function firstDefined(source, keys) {
  for (const key of keys) {
    if (source?.[key] !== undefined && source[key] !== null && source[key] !== "") {
      return source[key];
    }
  }
  return null;
}

function eventYear(item) {
  return finiteYear(firstDefined(item, [
    "effectiveYear", "effective_year", "year_start", "yearStart", "year",
  ]));
}

function eventText(item) {
  return String(firstDefined(item, ["event", "text", "summary", "label"]) || "").trim();
}

function eventType(item) {
  return String(firstDefined(item, ["event_type", "eventType", "type"]) || "");
}

function citationKeys(targetTable, targetId) {
  const prefix = targetTable === "Relationships" ? "R" : "T";
  return targetId == null ? [] : [`${prefix}${targetId}`];
}

function citationsFor(data, keys) {
  return [...new Set(keys || [])].flatMap((key) => (
    Array.isArray(data?.citations?.[key]) ? data.citations[key] : []
  ));
}

function relationEndpoint(member, fallback = {}) {
  const source = member || fallback;
  return {
    entityId: normalizeId(firstDefined(source, ["entityId", "entity_id", "entity", "id"])),
    timepointId: normalizeId(firstDefined(source, [
      "timepointId", "timepoint_id", "object_timepoint_id", "subject_timepoint_id",
    ])),
    year: eventYear(source),
    month: firstDefined(source, ["month"]),
    day: firstDefined(source, ["day"]),
    isLeapMonth: Boolean(firstDefined(source, ["isLeapMonth", "is_leap_month"])),
    rawTime: String(firstDefined(source, ["rawTime", "raw_time", "time"]) || ""),
    timeType: String(firstDefined(source, ["timeType", "time_type"]) || ""),
    title: String(firstDefined(source, ["title", "entityTitle"]) || ""),
  };
}

function relationMembers(relation, role) {
  const explicit = role === "source"
    ? firstDefined(relation, ["sourceMembers", "source_members"])
    : firstDefined(relation, ["targetMembers", "target_members"]);
  if (Array.isArray(explicit)) return explicit.map((member) => relationEndpoint(member));
  const endpointTime = role === "source"
    ? firstDefined(relation, ["source_time", "sourceTime"])
    : firstDefined(relation, ["target_time", "targetTime"]);
  const fallback = role === "source"
    ? {
      entityId: firstDefined(relation, ["source", "sourceEntityId", "source_entity_id"]),
      timepointId: firstDefined(relation, ["sourceTimepointId", "source_timepoint_id"]),
      year: firstDefined(relation, ["sourceYear", "source_year"]) ?? eventYear(endpointTime),
      rawTime: firstDefined(endpointTime, ["rawTime", "raw_time", "time"]),
      timeType: firstDefined(endpointTime, ["timeType", "time_type"]),
      month: firstDefined(endpointTime, ["month"]),
      day: firstDefined(endpointTime, ["day"]),
      isLeapMonth: firstDefined(endpointTime, ["isLeapMonth", "is_leap_month"]),
    }
    : {
      entityId: firstDefined(relation, ["target", "targetEntityId", "target_entity_id"]),
      timepointId: firstDefined(relation, ["targetTimepointId", "target_timepoint_id"]),
      year: firstDefined(relation, ["targetYear", "target_year"]) ?? eventYear(endpointTime),
      rawTime: firstDefined(endpointTime, ["rawTime", "raw_time", "time"]),
      timeType: firstDefined(endpointTime, ["timeType", "time_type"]),
      month: firstDefined(endpointTime, ["month"]),
      day: firstDefined(endpointTime, ["day"]),
      isLeapMonth: firstDefined(endpointTime, ["isLeapMonth", "is_leap_month"]),
    };
  const endpoint = relationEndpoint(fallback);
  return endpoint.entityId == null && endpoint.timepointId == null ? [] : [endpoint];
}

function relationType(relation) {
  return String(firstDefined(relation, [
    "displayRelationType", "display_relation_type", "relationSubtype", "relation_subtype",
    "relationType", "relation_type", "type",
  ]) || "前后演变");
}

function classifyCompositeChange({ text = "", relationType: type = "", entityType = "机构", eventType: kind = "" }) {
  const combined = `${type} ${text}`;
  if (NAME_PATTERN.test(combined)) return "name";
  if (DUTY_PATTERN.test(combined) || /duty|responsib/i.test(type)) return "duty";
  if (entityType === "官职" || /编制|官员|职级|staff|rank/i.test(type)) return "staff";
  if (
    /affiliation|structure|hierarchy|改隶|改置|设置|机构|前后演变/i.test(type)
    || STRUCTURE_PATTERN.test(text)
    || ["establish", "restore", "abolish", "affiliation_change"].includes(kind)
  ) return "structure";
  return entityType === "官职" ? "staff" : "record";
}

function normalizeTimepoints(data) {
  const byEntity = new Map();
  const groups = [data?.timepoints || {}, data?.preSongTimepoints || {}];
  for (const group of groups) {
    for (const [entityIdText, values] of Object.entries(group)) {
      const entityId = normalizeId(entityIdText);
      for (const source of values || []) {
        const item = {
          ...source,
          id: normalizeId(source.id),
          entityId: normalizeId(source.entity_id ?? source.entityId ?? entityId),
          year: eventYear(source),
          event: eventText(source),
          eventType: eventType(source),
          citationKeys: citationKeys("Timepoints", source.id),
        };
        if (!byEntity.has(item.entityId)) byEntity.set(item.entityId, []);
        byEntity.get(item.entityId).push(item);
      }
    }
  }
  for (const values of byEntity.values()) {
    values.sort((a, b) => (a.year ?? Number.POSITIVE_INFINITY) - (b.year ?? Number.POSITIVE_INFINITY)
      || String(a.id).localeCompare(String(b.id), "zh", { numeric: true }));
  }
  return byEntity;
}

function normalizeHierarchyEdges(data) {
  return (data?.hierarchyEdges || []).map((edge) => ({
    ...edge,
    id: normalizeId(edge.id),
    parent: normalizeId(edge.parent ?? edge.subject),
    child: normalizeId(edge.child ?? edge.object),
  })).filter((edge) => edge.parent != null && edge.child != null);
}

function hierarchyChangeRecords(edges, timepointsByEntity) {
  const pointById = new Map(
    [...timepointsByEntity.values()].flat().map((point) => [normalizeId(point.id), point]),
  );
  const histories = new Map();
  for (const edge of edges || []) {
    const states = edge.states?.length
      ? edge.states
      : (edge.periods || []).map((period) => ({ effective_year: period.start }));
    for (const state of states) {
      const explicitYear = finiteYear(state.effective_year ?? state.effectiveYear);
      const endpointYears = [state.subject_timepoint_id, state.object_timepoint_id]
        .map((id) => pointById.get(normalizeId(id))?.year)
        .filter((year) => year != null);
      const year = explicitYear ?? (endpointYears.length ? Math.max(...endpointYears) : null);
      if (year == null || edge.child == null || edge.parent == null) continue;
      if (!histories.has(edge.child)) histories.set(edge.child, []);
      histories.get(edge.child).push({
        year,
        parentId: normalizeId(edge.parent),
        relationId: normalizeId(state.id ?? edge.id),
        parentTimepointId: normalizeId(state.subject_timepoint_id),
        childTimepointId: normalizeId(state.object_timepoint_id),
      });
    }
  }
  const changes = [];
  for (const [childId, records] of histories) {
    records.sort((first, second) => first.year - second.year
      || String(first.relationId).localeCompare(String(second.relationId), "zh", { numeric: true }));
    const byYear = new Map();
    for (const record of records) {
      if (!byYear.has(record.year)) byYear.set(record.year, []);
      byYear.get(record.year).push(record);
    }
    let previous = null;
    for (const yearRecords of byYear.values()) {
      if (new Set(yearRecords.map((record) => record.parentId)).size !== 1) {
        previous = null;
        continue;
      }
      const record = yearRecords.at(-1);
      if (previous && record.parentId !== previous.parentId) {
        changes.push({
          key: `reparent:${childId}:${record.year}:${previous.parentId}:${record.parentId}`,
          childId: normalizeId(childId),
          previousParentId: previous.parentId,
          nextParentId: record.parentId,
          year: record.year,
          previousRelationId: previous.relationId,
          relationId: record.relationId,
          parentTimepointId: record.parentTimepointId,
          childTimepointId: record.childTimepointId,
        });
      }
      previous = record;
    }
  }
  return changes;
}

function normalizeStaffEdges(data) {
  return (data?.staffEdges || []).map((edge) => ({
    ...edge,
    id: normalizeId(edge.id),
    org: normalizeId(edge.org ?? edge.institution ?? edge.parent),
    official: normalizeId(edge.official ?? edge.official_id ?? edge.child),
  })).filter((edge) => edge.org != null && edge.official != null);
}

function normalizeChangeRelations(data) {
  return (data?.changeRelations || data?.evolutionEdges || []).map((relation, index) => ({
    ...relation,
    id: normalizeId(relation.id ?? relation.relationId ?? `relation:${index}`),
    type: relationType(relation),
    sourceMembers: relationMembers(relation, "source"),
    targetMembers: relationMembers(relation, "target"),
    text: String(firstDefined(relation, ["eventText", "event_text", "event", "summary", "quotation"]) || "").trim(),
  }));
}

function addChange(changes, nodesById, change) {
  changes.push(change);
  const endpointIds = new Set([
    change.entityId,
    ...(change.sourceIds || []),
    ...(change.targetIds || []),
  ].filter((id) => id != null));
  for (const id of endpointIds) nodesById.get(id)?.changeIds.push(change.id);
}

function sortChanges(changes) {
  return changes.sort((a, b) => (a.year ?? Number.POSITIVE_INFINITY) - (b.year ?? Number.POSITIVE_INFINITY)
    || String(a.id).localeCompare(String(b.id), "zh", { numeric: true }));
}

function eventBand(category) {
  if (category === "staff") return "staff";
  if (category === "duty") return "responsibility";
  if (category === "structure") return "subordinate";
  // 名称变化属于研究机构自身主线；主线由渲染器单独绘制。
  return "main";
}

function endpointPayload(entityMap, id, fallback = {}) {
  const entity = entityMap.get(id);
  return {
    entityId: id,
    title: entity?.title || fallback.title || `#${id}`,
    type: entity?.type || fallback.type || "机构",
  };
}

function buildBandEvents(changes, model) {
  const events = changes.map((change) => {
    const band = eventBand(change.category);
    const sourceEndpoints = (change.sourceIds || []).map((id) => endpointPayload(model.entityMap, id));
    const targetEndpoints = (change.targetIds || []).map((id) => endpointPayload(model.entityMap, id));
    const subjectId = change.entityId ?? sourceEndpoints[0]?.entityId ?? targetEndpoints[0]?.entityId ?? null;
    const transitionTitle = `${sourceEndpoints.map((endpoint) => endpoint.title).join("、") || "来源未定"}`
      + ` → ${targetEndpoints.map((endpoint) => endpoint.title).join("、") || "去向未定"}`;
    const structuredInstitutionChange = change.category === "structure"
      && (sourceEndpoints.length || targetEndpoints.length);
    const relationType = change.relationType || change.categoryLabel || "前后演变";
    const unclassifiedEvolution = /未分类/.test(relationType);
    return {
      id: change.id,
      band,
      laneType: band,
      category: change.category,
      subtype: change.relationType || change.eventType || change.category,
      subject: endpointPayload(model.entityMap, subjectId, { type: band === "staff" ? "官职" : "机构" }),
      sourceEndpoints,
      targetEndpoints,
      yearStart: change.year,
      yearEnd: change.year,
      month: change.month ?? null,
      day: change.day ?? null,
      isLeapMonth: Boolean(change.isLeapMonth),
      eventTime: change.eventTime || "",
      displayTitle: structuredInstitutionChange
        ? transitionTitle
        : change.eventText || change.categoryLabel,
      displaySummary: structuredInstitutionChange
        ? unclassifiedEvolution ? "前后演变" : relationType
        : change.uncertain ? "关系端点未完整确定。" : change.eventText || change.categoryLabel,
      evidenceKeys: [...(change.citationKeys || [])],
      citations: [...(change.citations || [])],
      quotation: change.quotation || "",
      revisionStatus: change.revisionStatus || "",
      revisionId: change.revisionOriginalId || null,
      editableTarget: change.editableTarget || null,
      iconType: change.iconType || "record",
      uncertainty: [
        change.uncertain ? "方向未定" : "",
        unclassifiedEvolution ? "具体类型未定" : "",
      ].filter(Boolean).join("；"),
      sourceChange: change,
    };
  });

  // 编制关系本身是配置证据，不是机构树父子关系。把每条带员额/类型
  // 的有效区间变成编制事件，确保下属机构展开后也能显示自己的官职变化。
  for (const edge of model.staffEdges || []) {
    if (!model.visibleIds.has(edge.org)) continue;
    const official = model.entityMap.get(edge.official);
    if (!official) continue;
    const periods = Array.isArray(edge.periods) && edge.periods.length ? edge.periods : [{}];
    for (const period of periods) {
      const start = period.start ?? null;
      const end = period.end ?? start;
      const quota = edge.staff_quota || "员额未载";
      const staffType = edge.staff_type || "人员类型未定";
      const id = `S${edge.id}:${start ?? "undated"}`;
      if (events.some((event) => event.id === id)) continue;
      events.push({
        id,
        band: "staff",
        laneType: "staff",
        category: "staff",
        subtype: "编制隶属",
        subject: endpointPayload(model.entityMap, edge.official, { type: "官职" }),
        sourceEndpoints: [endpointPayload(model.entityMap, edge.org)],
        targetEndpoints: [endpointPayload(model.entityMap, edge.official, { type: "官职" })],
        yearStart: start,
        yearEnd: end,
        eventTime: period.time_type || "",
        displayTitle: `${official.title || "官职"}编制`,
        displaySummary: `${quota}，${staffType}`,
        evidenceKeys: [`R${edge.id}`],
        citations: [],
        quotation: edge.quotation || "",
        revisionStatus: edge._revision_status || "",
        revisionId: edge._revision_original_id || null,
        editableTarget: {
          table: "Relationships",
          id: edge._revision_original_id ?? edge.states?.[0]?.id ?? edge.id,
          editorType: "staff_relation",
          values: {
            subject_id: edge.states?.[0]?.subject_timepoint_id ?? null,
            object_id: edge.states?.[0]?.object_timepoint_id ?? null,
            relation_type: "编制隶属",
            staff_quota: edge.staff_quota ?? "",
            staff_type: edge.staff_type ?? "",
            quotation: edge.quotation || "",
          },
        },
        uncertainty: start == null ? "年代未定" : "",
        sourceChange: null,
      });
    }
  }
  return events.sort((a, b) => (a.yearStart ?? Number.POSITIVE_INFINITY)
    - (b.yearStart ?? Number.POSITIVE_INFINITY)
    || String(a.id).localeCompare(String(b.id), "zh", { numeric: true }));
}

/**
 * Build a rendering-neutral composite evolution tree around one institution.
 * The model deliberately keeps all relation endpoints and evidence instead of
 * choosing one target for split/merge/uncertain changes.
 */
export function buildCompositeEvolutionModel(data, focusEntityId, options = {}) {
  const entities = (data?.entities || []).map((entity) => ({
    ...entity,
    id: normalizeId(entity.id),
  }));
  const entityMap = new Map(entities.map((entity) => [entity.id, entity]));
  const focusId = normalizeId(focusEntityId);
  const focus = entityMap.get(focusId);
  if (!focus) return null;

  const snapshotYear = finiteYear(options.year);
  const snapshot = snapshotYear == null ? null : buildYearSnapshot(data, snapshotYear);
  const hierarchyEdges = normalizeHierarchyEdges(snapshot
    ? { hierarchyEdges: snapshot.hierarchyEdges }
    : data);
  const staffEdges = normalizeStaffEdges(snapshot
    ? { staffEdges: snapshot.staffEdges }
    : data);
  const timepoints = normalizeTimepoints(data);
  const hierarchyChanges = hierarchyChangeRecords(normalizeHierarchyEdges(data), timepoints);
  const hierarchyChangeByTimepoint = new Map(
    hierarchyChanges
      .filter((change) => change.childTimepointId != null)
      .map((change) => [normalizeId(change.childTimepointId), change]),
  );
  const consumedHierarchyChanges = new Set();
  const childrenByParent = new Map();
  for (const edge of hierarchyEdges) {
    if (!childrenByParent.has(edge.parent)) childrenByParent.set(edge.parent, []);
    if (!childrenByParent.get(edge.parent).some((id) => id === edge.child)) {
      childrenByParent.get(edge.parent).push(edge.child);
    }
  }

  const visibleIds = new Set([focusId]);
  const parentByChild = new Map();
  const queue = [focusId];
  while (queue.length) {
    const parentId = queue.shift();
    for (const childId of childrenByParent.get(parentId) || []) {
      if (visibleIds.has(childId)) continue;
      visibleIds.add(childId);
      parentByChild.set(childId, parentId);
      queue.push(childId);
    }
  }

  const officialByInstitution = new Map();
  const officialIds = new Set();
  for (const edge of staffEdges) {
    if (!visibleIds.has(edge.org)) continue;
    if (!officialByInstitution.has(edge.org)) officialByInstitution.set(edge.org, []);
    if (!officialByInstitution.get(edge.org).includes(edge.official)) {
      officialByInstitution.get(edge.org).push(edge.official);
    }
    officialIds.add(edge.official);
  }
  const allEntityIds = new Set([...visibleIds, ...officialIds]);

  const nodesById = new Map();
  for (const id of allEntityIds) {
    const entity = entityMap.get(id);
    if (!entity) continue;
    const isOfficial = entity.type === "官职";
    // 编制隶属说明机构与官职的配置关系，不是机构树中的父子关系。
    // 官职保留在模型中用于变化统计和独立编制区，但不进入 childIds。
    const parentId = isOfficial ? null : (id === focusId ? null : parentByChild.get(id) ?? null);
    nodesById.set(id, {
      id,
      title: entity.title || "",
      type: entity.type || "机构",
      nodeKind: isOfficial ? "official" : "institution",
      treeVisible: !isOfficial,
      parentId,
      depth: 0,
      childIds: [],
      changeIds: [],
      expanded: id === focusId,
      laneType: isOfficial ? "staff" : (id === focusId ? "main" : "subordinate"),
      parentEntityId: parentId,
      parentRelationType: isOfficial ? "编制隶属" : (parentId == null ? null : "上下级机构"),
      displayTitle: entity.title || "",
      timepoints: timepoints.get(id) || [],
      relations: [],
    });
  }
  for (const node of nodesById.values()) {
    if (node.parentId != null && nodesById.has(node.parentId)) {
      nodesById.get(node.parentId).childIds.push(node.id);
      node.depth = nodesById.get(node.parentId).depth + 1;
    }
  }
  const officialsByInstitution = new Map(
    [...officialByInstitution.entries()].map(([institutionId, ids]) => [
      institutionId,
      ids.map((id) => nodesById.get(id)).filter(Boolean),
    ]),
  );

  const changes = [];
  const relationEntries = normalizeChangeRelations(data);
  const explicitInstitutionTimepointIds = new Set();
  for (const relation of relationEntries) {
    const relationEntityType = relation.sourceMembers.some(
      (member) => entityMap.get(member.entityId)?.type === "官职",
    ) ? "官职" : "机构";
    const category = classifyCompositeChange({
      text: relation.text,
      relationType: relation.type,
      entityType: relationEntityType,
    });
    if (!["name", "structure"].includes(category)) continue;
    [...relation.sourceMembers, ...relation.targetMembers].forEach((member) => {
      if (member.timepointId != null) explicitInstitutionTimepointIds.add(member.timepointId);
    });
  }
  for (const node of nodesById.values()) {
    for (const point of timepoints.get(node.id) || []) {
      if ((point.time_type || point.timeType) === "pre_song") continue;
      if (
        node.type === "机构"
        && ["establish", "restore", "abolish"].includes(point.eventType)
      ) continue;
      const hierarchyChange = hierarchyChangeByTimepoint.get(normalizeId(point.id));
      if (hierarchyChange) consumedHierarchyChanges.add(hierarchyChange.key);
      const category = hierarchyChange ? "structure" : classifyCompositeChange({
        text: point.event, entityType: node.type, eventType: point.eventType,
      });
      if (category === "record") continue;
      if (["name", "structure"].includes(category)
        && explicitInstitutionTimepointIds.has(normalizeId(point.id))) continue;
      const id = `T${point.id}`;
      const institutionIds = node.type === "官职"
        ? [...new Set((staffEdges || [])
          .filter((edge) => edge.official === node.id && visibleIds.has(edge.org))
          .map((edge) => edge.org))]
        : [node.id];
      addChange(changes, nodesById, {
        id,
        kind: "timepoint",
        category,
        categoryLabel: CHANGE_CATEGORIES[category],
        entityId: node.id,
        sourceIds: hierarchyChange
          ? [hierarchyChange.previousParentId]
          : (institutionIds.length ? institutionIds : [node.id]),
        targetIds: hierarchyChange
          ? [hierarchyChange.nextParentId]
          : (node.type === "官职" ? [node.id] : []),
        year: point.year,
        month: point.month ?? null,
        day: point.day ?? null,
        isLeapMonth: Boolean(point.is_leap_month ?? point.isLeapMonth),
        eventTime: point.raw_time ?? point.time ?? "",
        eventText: point.event,
        eventType: point.eventType,
        relationType: hierarchyChange ? "改隶" : null,
        iconType: hierarchyChange ? "affiliation_change" : point.iconType,
        citationKeys: hierarchyChange ? [...new Set([
          ...point.citationKeys,
          `R${hierarchyChange.previousRelationId}`,
          `R${hierarchyChange.relationId}`,
        ])] : point.citationKeys,
        citations: citationsFor(data, point.citationKeys),
        quotation: point.quotation || "",
        revisionStatus: point._revision_status || point.revisionStatus || "",
        revisionOriginalId: point._revision_original_id || point.revisionOriginalId || null,
        editableTarget: {
          table: "Timepoints",
          id: point._revision_original_id ?? point.id,
          editorType: node.type === "官职" ? "staff_timepoint" : "institution_timepoint",
          values: {
            entity_id: point.entityId,
            time: point.time ?? point.raw_time ?? "",
            event: point.event || "",
            event_type: point.event_type || point.eventType || "record",
            lifecycle_effect: point.lifecycle_effect || point.effect || "preserve",
            attr_category: point.attr_category || "",
            attr_officer_type: point.attr_officer_type || "",
            attr_grade: point.attr_grade || "",
            quotation: point.quotation || "",
          },
        },
      });
    }
  }

  for (const change of hierarchyChanges) {
    if (consumedHierarchyChanges.has(change.key)) continue;
    const child = entityMap.get(change.childId);
    addChange(changes, nodesById, {
      id: `H:${change.key}`,
      kind: "hierarchy_change",
      category: "structure",
      categoryLabel: CHANGE_CATEGORIES.structure,
      entityId: change.childId,
      sourceIds: [change.previousParentId],
      targetIds: [change.nextParentId],
      year: change.year,
      eventTime: `${change.year}年`,
      eventText: `${child?.title || `#${change.childId}`}改隶`,
      eventType: "affiliation_change",
      relationType: "改隶",
      iconType: "affiliation_change",
      citationKeys: [...new Set([
        `R${change.previousRelationId}`,
        `R${change.relationId}`,
        change.childTimepointId != null ? `T${change.childTimepointId}` : null,
      ].filter(Boolean))],
      citations: [],
      quotation: "",
      revisionStatus: "",
      revisionOriginalId: null,
      editableTarget: null,
    });
  }

  for (const relation of relationEntries) {
    // 关系端点不能因为不在当前树的展开范围内而被裁掉；渲染层可以
    // 将外部端点作为关系上下文显示，但不得替关系擅自选择一个去向。
    const sourceIds = relation.sourceMembers.map((member) => member.entityId).filter((id) => id != null);
    const targetIds = relation.targetMembers.map((member) => member.entityId).filter((id) => id != null);
    if (!sourceIds.length && !targetIds.length) continue;
    const endpointMembers = [...relation.sourceMembers, ...relation.targetMembers];
    if (endpointMembers.length && endpointMembers.every((member) => member.timeType === "pre_song")) {
      continue;
    }
    const targetMember = relation.targetMembers.find((member) => member.timeType !== "pre_song")
      || relation.sourceMembers.find((member) => member.timeType !== "pre_song")
      || relation.targetMembers[0]
      || relation.sourceMembers[0];
    const category = classifyCompositeChange({
      text: relation.text,
      relationType: relation.type,
      entityType: sourceIds.some((id) => entityMap.get(id)?.type === "官职") ? "官职" : "机构",
    });
    const relationCitationKeys = citationKeys("Relationships", relation.id);
    addChange(changes, nodesById, {
      id: `R${relation.id}`,
      kind: "relation",
      category,
      categoryLabel: CHANGE_CATEGORIES[category],
      entityId: sourceIds.length === 1 && targetIds.length === 1 ? sourceIds[0] : null,
      sourceIds,
      targetIds,
      sourcePoints: relation.sourceMembers,
      targetPoints: relation.targetMembers,
      year: targetMember?.year ?? null,
      month: targetMember?.month ?? null,
      day: targetMember?.day ?? null,
      isLeapMonth: Boolean(targetMember?.isLeapMonth),
      eventTime: targetMember?.rawTime || relation.eventTime || "",
      eventText: relation.text || relation.type,
      relationType: relation.type,
      iconType: category === "structure" ? "affiliation_change" : "record",
      citationKeys: relationCitationKeys,
      citations: citationsFor(data, relationCitationKeys),
      quotation: relation.quotation || "",
      uncertain: sourceIds.length !== 1 || targetIds.length !== 1,
      revisionStatus: relation._revision_status || relation.revisionStatus || "",
      revisionOriginalId: relation._revision_original_id || relation.revisionOriginalId || null,
      editableTarget: {
        table: "Relationships",
        id: relation._revision_original_id ?? relation.id,
        editorType: category === "staff" ? "staff_relation" : "institution_relation",
        values: {
          subject_id: relation.sourceMembers[0]?.timepointId ?? null,
          object_id: relation.targetMembers[0]?.timepointId ?? null,
          relation_type: relation.relation_type || relation.type || "前后演变",
          quotation: relation.quotation || "",
        },
      },
    });
  }

  // 为对象树提供稳定的关系索引；官职只通过编制隶属连接到机构，
  // 不写入机构 childIds，避免在树中伪装成机构下级。
  for (const change of changes) {
    const ids = new Set([
      change.entityId,
      ...(change.sourceIds || []),
      ...(change.targetIds || []),
    ].filter((id) => id != null));
    ids.forEach((id) => nodesById.get(id)?.relations.push(change.id));
  }
  nodesById.forEach((node) => {
    node.relations = [...new Set(node.relations)];
  });

  sortChanges(changes);
  const root = nodesById.get(focusId);
  const hierarchyPath = [];
  let pathId = focusId;
  const seenPath = new Set();
  while (pathId != null && !seenPath.has(pathId)) {
    seenPath.add(pathId);
    hierarchyPath.unshift(endpointPayload(entityMap, pathId));
    pathId = parentByChild.get(pathId) ?? null;
  }
  const model = {
    focusEntityId: focusId,
    focusTitle: focus.title || "",
    entities,
    entityMap,
    visibleIds,
    nodes: [...nodesById.values()],
    treeNodes: [...nodesById.values()].filter((node) => node.treeVisible !== false),
    nodesById,
    root,
    hierarchyPath,
    changes,
    categories: [],
    hierarchyEdges,
    staffEdges,
    officialsByInstitution,
    snapshotYear,
    yearMin: finiteYear(options.yearMin),
    yearMax: finiteYear(options.yearMax),
  };
  const categories = Object.entries(CHANGE_CATEGORIES).map(([key, label]) => ({
    key,
    label,
    count: changes.filter((change) => change.category === key).length,
  }));
  model.categories = categories;
  model.bandEvents = buildBandEvents(changes, model);
  model.bands = {
    main: model.bandEvents.filter((event) => event.band === "main"),
    subordinate: model.bandEvents.filter((event) => event.band === "subordinate"),
    staff: model.bandEvents.filter((event) => event.band === "staff"),
    responsibility: model.bandEvents.filter((event) => event.band === "responsibility"),
    // 兼容旧状态和旧调用方；新渲染不再把它作为“机构主线”。
    institution: model.bandEvents
      .filter((event) => event.band === "subordinate")
      .map((event) => ({ ...event, band: "institution", laneType: "subordinate" })),
    duty: model.bandEvents
      .filter((event) => event.band === "responsibility")
      .map((event) => ({ ...event, band: "duty", laneType: "responsibility" })),
  };
  // 面向渲染器的稳定对象树：机构节点按上下级关系递归，官职节点只
  // 挂在编制分组中，职责作为独立的变化分组而不是伪造实体节点。
  model.objectTree = {
    root: model.root,
    children: model.root
      ? (model.root.childIds || []).map((id) => nodesById.get(id)).filter(Boolean)
      : [],
    staff: model.officialsByInstitution?.get(focusId) || [],
    responsibility: model.bandEvents.filter((event) => event.band === "responsibility"),
  };
  return model;
}

export function visibleCompositeNodes(model, expandedIds = []) {
  if (!model?.nodes) return [];
  const expanded = new Set(expandedIds);
  const visible = [];
  const visit = (node, ancestorVisible = true) => {
    if (!node || !ancestorVisible) return;
    visible.push(node);
    if (!expanded.has(node.id)) return;
    for (const childId of node.childIds || []) visit(model.nodesById?.get(childId), true);
  };
  visit(model.root, true);
  return visible;
}

/** 返回左侧对象树的可见机构、编制官职和职责分组，保持泳道语义。 */
export function visibleEvolutionObjects(model, expandedIds = []) {
  const institutions = visibleCompositeNodes(model, expandedIds).map((node) => ({
    ...node,
    laneType: node.laneType || (node.id === model.focusEntityId ? "main" : "subordinate"),
  }));
  const visibleIds = new Set(institutions.map((node) => node.id));
  const staff = institutions.flatMap((institution) => (
    (model.officialsByInstitution?.get(institution.id) || []).map((official) => ({
      ...official,
      parentEntityId: institution.id,
      parentRelationType: "编制隶属",
      laneType: "staff",
      hierarchyDepth: (institution.depth || 0) + 1,
    }))
  ));
  return {
    institutions,
    staff,
    responsibility: (model?.bandEvents || [])
      .filter((event) => event.band === "responsibility")
      .filter((event) => [event.subject?.entityId, ...(event.sourceEndpoints || []).map((item) => item.entityId), ...(event.targetEndpoints || []).map((item) => item.entityId)]
        .some((id) => visibleIds.has(id))),
  };
}

export { CHANGE_CATEGORIES, classifyCompositeChange };
