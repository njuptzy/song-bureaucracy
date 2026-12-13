/**
 * 修订草稿预览前端内存热补丁合成器：将 `/api/revisions/*` 返回的表级增删改补丁无损叠加到前端核心数据模型上，保证草稿态与正式态一致可验。
 */
function idKey(value) {
  return String(value);
}

function relSubjectId(row = {}) {
  return row?.subject_tp_id ?? row?.subject_id ?? row?.source_timepoint_id ?? null;
}

function relObjectId(row = {}) {
  return row?.object_tp_id ?? row?.object_id ?? row?.target_timepoint_id ?? null;
}

function tpTimeText(row = {}) {
  return row?.raw_time ?? row?.time ?? null;
}

function normalizePatchedTimepoint(row = {}, extra = {}) {
  const rawTime = row.raw_time ?? row.time ?? "";
  const time = row.time ?? row.raw_time ?? "";
  const summary = row.summary ?? row.event ?? "";
  const event = row.event ?? row.summary ?? "";
  return {
    ...row,
    raw_time: rawTime,
    time,
    summary,
    event,
    ...(row.attr_grade === undefined && row.grade != null ? { attr_grade: row.grade } : {}),
    ...(row.attr_officer_type === undefined && (row.office_role || row.personnel_track)
      ? { attr_officer_type: row.office_role || row.personnel_track }
      : {}),
    ...extra,
  };
}

/**
 * 提取时间点行中的标准化历法纪年字段子集。
 * @param {object} [row={}] 时间点记录
 * @returns {object} 纪年字段对象
 */
function normalizedTime(row = {}) {
  const keys = [
    "raw_time", "year_start", "year_end", "month", "is_leap_month", "day",
    "end_month", "end_is_leap_month", "end_day", "month_text", "day_text",
    "end_month_text", "end_day_text", "sort_order", "time_type", "parse_note",
  ];
  const normalized = Object.fromEntries(keys.map((key) => [key, row[key] ?? null]));
  normalized.raw_time = tpTimeText(row);
  return normalized;
}

/**
 * 构建数据集中全部宋代与宋前时间点的 `id -> { entityId, bucket, row }` 索引。
 * @param {object} data 核心数据集
 * @returns {Map<string, object>} 时间点定位索引
 */
function timepointIndex(data) {
  const index = new Map();
  for (const bucketName of ["timepoints", "preSongTimepoints"]) {
    for (const [entityId, rows] of Object.entries(data?.[bucketName] || {})) {
      for (const row of rows || []) index.set(idKey(row.id), { row, entityId, bucketName });
    }
  }
  return index;
}

/**
 * 结合两端时间点索引补全原始关系行的主体/客体实体 ID 与纪年摘要。
 * @param {object} row 关系表记录
 * @param {Map<string, object>} points 时间点索引
 * @param {string} [revisionStatus=''] 修订状态标签
 * @returns {object} 富化后的关系对象
 */
function relationPayload(row, points, revisionStatus = "") {
  const subId = relSubjectId(row);
  const objId = relObjectId(row);
  const sourceEntry = points.get(idKey(subId));
  const targetEntry = points.get(idKey(objId));
  const sourcePoint = sourceEntry?.row;
  const targetPoint = targetEntry?.row;
  return {
    ...row,
    subject_tp_id: subId,
    object_tp_id: objId,
    subject_id: subId,
    object_id: objId,
    staff_quota: row.staff_quota ?? row.quota_text ?? null,
    staff_type: row.staff_type ?? row.staff_role ?? null,
    source: sourcePoint?.entity_id ?? sourcePoint?.entityId
      ?? (sourceEntry?.entityId != null ? Number(sourceEntry.entityId) : null),
    target: targetPoint?.entity_id ?? targetPoint?.entityId
      ?? (targetEntry?.entityId != null ? Number(targetEntry.entityId) : null),
    source_timepoint_id: subId,
    target_timepoint_id: objId,
    source_time: normalizedTime(sourcePoint),
    target_time: normalizedTime(targetPoint),
    display_relation_type: row.relation_type === "前后演变" && !row.relation_subtype
      ? "前后演变（未分类）"
      : row.relation_subtype || row.relation_type,
    classification_status: row.relation_type === "前后演变" && !row.relation_subtype ? "unclassified" : "classified",
    evidence_key: `R${row.id}`,
    _revision_status: revisionStatus || row._revision_status || "",
  };
}

/**
 * 判断关系记录是否属于前后演变关系。
 * @param {object} [row={}] 关系记录
 * @returns {boolean} 是否为演变关系
 */
function isEvolutionRelation(row = {}) {
  return row.relation_type === "前后演变" || String(row.relation_type || "").startsWith("演变·");
}

/**
 * 根据两端时间点生成关系的基础起止时期对象。
 * @param {object} row 关系记录
 * @param {Map<string, object>} points 时间点索引
 * @returns {Array<object>} 时期描述对象列表
 */
function relationPeriod(row, points) {
  const subId = relSubjectId(row);
  const objId = relObjectId(row);
  const sourcePoint = points.get(idKey(subId))?.row;
  const targetPoint = points.get(idKey(objId))?.row;
  const start = sourcePoint?.year_start ?? targetPoint?.year_start ?? null;
  const end = targetPoint?.year_end ?? targetPoint?.year_start
    ?? sourcePoint?.year_end ?? sourcePoint?.year_start ?? null;
  if (start == null || end == null) return [];
  return [{
    start: Math.min(Number(start), Number(end)),
    end: Math.max(Number(start), Number(end)),
    time_type: sourcePoint?.time_type || targetPoint?.time_type || "",
  }];
}

/**
 * 将“编制隶属”关系行转换为前端快照与编制视图使用的 `staffEdge` 结构。
 * @param {object} row 关系记录
 * @param {Map<string, object>} points 时间点索引
 * @param {string} [revisionStatus=''] 修订标记
 * @returns {object} 编制归属边对象
 */
function staffEdge(row, points, revisionStatus = "") {
  const subId = relSubjectId(row);
  const objId = relObjectId(row);
  const sourceEntry = points.get(idKey(subId));
  const targetEntry = points.get(idKey(objId));
  const sourcePoint = sourceEntry?.row;
  const targetPoint = targetEntry?.row;
  return {
    id: row.id,
    org: sourcePoint?.entity_id ?? sourcePoint?.entityId
      ?? (sourceEntry?.entityId != null ? Number(sourceEntry.entityId) : null),
    official: targetPoint?.entity_id ?? targetPoint?.entityId
      ?? (targetEntry?.entityId != null ? Number(targetEntry.entityId) : null),
    staff_quota: row.staff_quota ?? row.quota_text ?? "",
    quota_text: row.quota_text ?? (row.staff_quota != null && row.staff_quota !== "" ? String(row.staff_quota) : ""),
    quota_min: row.quota_min ?? null,
    quota_max: row.quota_max ?? null,
    quota_scope: row.quota_scope ?? null,
    staff_role: row.staff_role ?? row.staff_type ?? "",
    staff_type: row.staff_type ?? row.staff_role ?? "",
    ...(row.edge_action !== undefined ? { edge_action: row.edge_action } : {}),
    periods: relationPeriod(row, points),
    states: [{
      id: row.id,
      subject_timepoint_id: subId,
      object_timepoint_id: objId,
    }],
    _revision_status: revisionStatus || row._revision_status || "",
    _revision_original_id: row._revision_original_id,
  };
}

/**
 * 将“前后演变”关系行转换为前端使用的 `evolutionEdge` 结构（完整保留 V2 变化细类与编号）。
 * @param {object} row 关系记录
 * @param {Map<string, object>} points 时间点索引
 * @param {string} [revisionStatus=''] 修订标记
 * @returns {object} 前后演变边对象
 */
function evolutionEdge(row, points, revisionStatus = "") {
  const subId = relSubjectId(row);
  const objId = relObjectId(row);
  const sourceEntry = points.get(idKey(subId));
  const targetEntry = points.get(idKey(objId));
  const sourcePoint = sourceEntry?.row;
  const targetPoint = targetEntry?.row;
  const computedPeriods = relationPeriod(row, points);
  return {
    id: row.id,
    source: sourcePoint?.entity_id ?? sourcePoint?.entityId
      ?? (sourceEntry?.entityId != null ? Number(sourceEntry.entityId) : row.source ?? null),
    target: targetPoint?.entity_id ?? targetPoint?.entityId
      ?? (targetEntry?.entityId != null ? Number(targetEntry.entityId) : row.target ?? null),
    ...(row.relation_subtype !== undefined ? { relation_subtype: row.relation_subtype } : {}),
    ...(row.subtype_code !== undefined ? { subtype_code: row.subtype_code } : {}),
    ...(row.change_group !== undefined ? { change_group: row.change_group } : {}),
    ...(row.change_type !== undefined ? { change_type: row.change_type } : {}),
    ...(row.change_review_status !== undefined ? { change_review_status: row.change_review_status } : {}),
    ...(row.edge_action !== undefined ? { edge_action: row.edge_action } : {}),
    ...(row.event_id !== undefined ? { event_id: row.event_id } : {}),
    periods: computedPeriods.length ? computedPeriods : row.periods || [],
    states: [{
      id: row.id,
      subject_timepoint_id: subId,
      object_timepoint_id: objId,
    }],
    _revision_status: revisionStatus || row._revision_status || "",
    ...(row._revision_original_id !== undefined ? { _revision_original_id: row._revision_original_id } : {}),
  };
}

/**
 * 按服务端 `periods_for` 离散端点语义生成上下级关系的时期数组（绝不把两端之间的空白期强行连成连续存续区间）。
 * @param {object} row 关系记录
 * @param {Map<string, object>} points 时间点索引
 * @returns {Array<object>} 离散时期列表
 */
function hierarchyPeriods(row, points) {
  const subId = relSubjectId(row);
  const objId = relObjectId(row);
  const periods = [];
  for (const id of [subId, objId]) {
    const point = points.get(idKey(id))?.row;
    if (point?.year_start == null || point?.year_end == null) continue;
    const period = { start: point.year_start, end: point.year_end, time_type: point.time_type || "" };
    if (!periods.some(item => item.start === period.start && item.end === period.end && item.time_type === period.time_type)) periods.push(period);
  }
  return periods;
}

/**
 * 将“上下级机构”关系行转换为前端层级树使用的 `hierarchyEdge` 结构。
 * @param {object} row 关系记录
 * @param {Map<string, object>} points 时间点索引
 * @param {string} [revisionStatus=''] 修订标记
 * @returns {object} 机构层级边对象
 */
function hierarchyEdge(row, points, revisionStatus = "") {
  const subId = relSubjectId(row);
  const objId = relObjectId(row);
  const relation = relationPayload(row, points, revisionStatus);
  return {
    id: row.id,
    parent: relation.source,
    child: relation.target,
    ...(row.edge_action !== undefined ? { edge_action: row.edge_action } : {}),
    periods: hierarchyPeriods(row, points),
    states: [{
      id: row.id,
      subject_timepoint_id: subId,
      object_timepoint_id: objId,
      ...(row.edge_action !== undefined ? { edge_action: row.edge_action } : {}),
    }],
    _revision_status: relation._revision_status,
  };
}

/**
 * 提取预览差异列表中指定目标表的非自动联动手工修改映射。
 * @param {Array<object>} differences 预览差异数组
 * @param {string} table 数据库表名
 * @returns {Map<string, object>} 主键到差异项的映射
 */
function manualDifferenceMap(differences, table) {
  return new Map(
    (differences || [])
      .filter((item) => item.target_table === table && !item.automatic)
      .map((item) => [idKey(item.target_id), item]),
  );
}

/**
 * 从 `timepoints` 与 `preSongTimepoints` 分桶中移除指定时间点 ID。
 * @param {object} buckets 时间点双桶对象
 * @param {number|string} rowId 待删除时间点 ID
 */
function removeRowFromBuckets(buckets, rowId) {
  const key = idKey(rowId);
  for (const bucketName of ["timepoints", "preSongTimepoints"]) {
    for (const [entityId, rows] of Object.entries(buckets[bucketName])) {
      if (!(rows || []).some((row) => idKey(row.id) === key)) continue;
      buckets[bucketName][entityId] = rows.filter((row) => idKey(row.id) !== key);
    }
  }
}

/**
 * 按时间类型将新增或修改的时间点行放入对应实体的宋代或宋前分桶。
 * @param {object} buckets 时间点双桶对象
 * @param {object} row 时间点记录
 */
function putTimepoint(buckets, row) {
  const entityId = idKey(row.entity_id ?? row.entityId);
  const bucketName = row.time_type === "pre_song" ? "preSongTimepoints" : "timepoints";
  const current = buckets[bucketName][entityId] || [];
  buckets[bucketName][entityId] = [...current, row];
}

/**
 * 将草稿预览中的时间点增删改补丁应用到核心数据分桶。
 * @param {object} data 核心数据集
 * @param {object} preview 修订预览载荷
 * @returns {{ timepoints: object, preSongTimepoints: object }} 更新后的时间点双桶
 */
function applyTimepointPatch(data, preview) {
  const patch = preview?.patch?.timepoints || { upsert: [], delete: [] };
  const buckets = {
    timepoints: { ...(data.timepoints || {}) },
    preSongTimepoints: { ...(data.preSongTimepoints || {}) },
  };
  const original = timepointIndex(data);
  const manual = manualDifferenceMap(preview?.differences, "Timepoints");

  for (const rowId of patch.delete || []) removeRowFromBuckets(buckets, rowId);
  for (const row of patch.upsert || []) {
    removeRowFromBuckets(buckets, row.id);
    const difference = manual.get(idKey(row.id));
    const status = difference?.action === "insert" ? "added"
      : difference?.action === "update" ? "modified" : "";
    putTimepoint(buckets, normalizePatchedTimepoint(row, { _revision_status: status }));
  }

  for (const difference of preview?.differences || []) {
    if (difference.target_table !== "Timepoints" || !difference.before) continue;
    if (difference.action === "delete") {
      putTimepoint(buckets, normalizePatchedTimepoint(difference.before, {
        id: `deleted:${difference.target_id}`,
        _revision_original_id: difference.target_id,
        _revision_status: "deleted",
      }));
    } else if (difference.action === "update" && !difference.automatic) {
      const before = difference.before;
      const after = difference.after || {};
      if ((tpTimeText(before) ?? "") !== (tpTimeText(after) ?? "")) {
        putTimepoint(buckets, normalizePatchedTimepoint({
          ...(original.get(idKey(difference.target_id))?.row || {}),
          ...before,
        }, {
          id: `before:${difference.target_id}`,
          prev_id: null,
          succ_id: null,
          _revision_original_id: difference.target_id,
          _revision_status: "before",
        }));
      }
    }
  }
  return buckets;
}

/**
 * 将草稿预览中的关系增删改补丁同步更新至 `timelineRelations` 及三类派生边列表。
 * @param {object} data 核心数据集
 * @param {object} preview 修订预览载荷
 * @param {Map<string, object>} points 更新后的时间点索引
 * @returns {object} 更新后的关系与边集合
 */
function applyRelationPatch(data, preview, points) {
  const patch = preview?.patch?.relationships || { upsert: [], delete: [] };
  const deleted = new Set((patch.delete || []).map(idKey));
  const upserts = new Map((patch.upsert || []).map((row) => [idKey(row.id), row]));
  const manual = manualDifferenceMap(preview?.differences, "Relationships");
  const patchedPoints = new Set([
    ...(preview?.patch?.timepoints?.upsert || []).map(row => idKey(row.id)),
    ...(preview?.patch?.timepoints?.delete || []).map(idKey),
  ]);
  const hierarchyEdges = (data.hierarchyEdges || []).flatMap((edge) => {
    const states = edge.states || [];
    if (!states.length) {
      return deleted.has(idKey(edge.id)) || upserts.has(idKey(edge.id)) ? [] : [edge];
    }
    const retained = states.filter((state) => {
      const key = idKey(state.id ?? edge.id);
      return !deleted.has(key) && !upserts.has(key);
    });
    if (!retained.length) return [];
    if (retained.length === states.length && !states.some(state =>
      patchedPoints.has(idKey(state.subject_timepoint_id)) || patchedPoints.has(idKey(state.object_timepoint_id)))) return [edge];
    const periods = retained.flatMap((state) => hierarchyPeriods({
      subject_tp_id: state.subject_timepoint_id,
      object_tp_id: state.object_timepoint_id,
    }, points));
    return [{
      ...edge,
      id: deleted.has(idKey(edge.id)) || upserts.has(idKey(edge.id)) ? retained[0].id : edge.id,
      states: retained,
      periods: periods.length ? periods : (retained.length === states.length ? edge.periods || [] : []),
    }];
  });
  const changeRelations = (data.changeRelations || [])
    .filter((row) => !deleted.has(idKey(row.id)) && !upserts.has(idKey(row.id)))
    .map((row) => relationPayload({
      ...row,
      subject_id: relSubjectId(row),
      object_id: relObjectId(row),
    }, points, row._revision_status || ""));
  const evolutionEdges = (data.evolutionEdges || [])
    .filter((row) => !deleted.has(idKey(row.id)) && !upserts.has(idKey(row.id)))
    .map((row) => {
      const state = row.states?.[0] || {};
      return evolutionEdge({
        ...row,
        subject_id: state.subject_timepoint_id ?? relSubjectId(row),
        object_id: state.object_timepoint_id ?? relObjectId(row),
      }, points, row._revision_status || "");
    });
  const staffEdges = (data.staffEdges || [])
    .filter((row) => {
      const relationIds = new Set([
        row.id,
        ...(row.states || []).map((state) => state.id),
      ].map(idKey));
      return ![...relationIds].some((id) => deleted.has(id) || upserts.has(id));
    })
    .map((row) => {
      const periods = (row.states || []).flatMap((state) => relationPeriod({
        subject_tp_id: state.subject_timepoint_id,
        object_tp_id: state.object_timepoint_id,
      }, points));
      return {
        ...row,
        periods: periods.filter((period, index) => periods.findIndex((candidate) => (
          candidate.start === period.start && candidate.end === period.end
          && candidate.time_type === period.time_type
        )) === index),
      };
    });

  for (const row of upserts.values()) {
    const difference = manual.get(idKey(row.id));
    const status = difference?.action === "insert" ? "added"
      : difference?.action === "update" ? "modified" : "";
    if (isEvolutionRelation(row) || row.relation_type === "兼管") {
      changeRelations.push(relationPayload(row, points, status));
      if (isEvolutionRelation(row)) {
        evolutionEdges.push(evolutionEdge(row, points, status));
      }
    } else if (row.relation_type === "编制隶属") {
      staffEdges.push(staffEdge(row, points, status));
    } else if (row.relation_type === "上下级机构" && row.edge_action !== "detach") {
      hierarchyEdges.push(hierarchyEdge(row, points, status));
    }
  }
  for (const difference of preview?.differences || []) {
    if (difference.target_table !== "Relationships" || !difference.before) continue;
    if (!difference.automatic && difference.action === "update") {
      const before = {
        ...difference.before,
        id: `before:${difference.target_id}`,
        _revision_original_id: difference.target_id,
      };
      if (isEvolutionRelation(before) || before.relation_type === "兼管") {
        changeRelations.push(relationPayload(before, points, "before"));
        if (isEvolutionRelation(before)) {
          evolutionEdges.push(evolutionEdge(before, points, "before"));
        }
      } else if (before.relation_type === "编制隶属") {
        staffEdges.push(staffEdge(before, points, "before"));
      }
    } else if (difference.action === "delete") {
      const before = {
        ...difference.before,
        id: `deleted:${difference.target_id}`,
        _revision_original_id: difference.target_id,
      };
      if (isEvolutionRelation(before) || before.relation_type === "兼管") {
        changeRelations.push(relationPayload(before, points, "deleted"));
        if (isEvolutionRelation(before)) {
          evolutionEdges.push(evolutionEdge(before, points, "deleted"));
        }
      } else if (before.relation_type === "编制隶属") {
        staffEdges.push(staffEdge(before, points, "deleted"));
      }
    }
  }
  return { changeRelations, evolutionEdges, staffEdges, hierarchyEdges };
}

/**
 * 根据引用目标表生成前缀引用键。
 * @param {{ target_table: string, target_id: number|string }} row 引用表记录
 * @returns {string} 引用索引键
 */
function citationKey(row) {
  const prefix = row.target_table === "Entities" ? "E"
    : row.target_table === "Events" || row.target_table === "TimelineEvents" ? "V"
    : row.target_table === "Timepoints" ? "T"
    : row.target_table === "AtomicOperations" ? "A"
    : "R";
  return `${prefix}${row.target_id}`;
}

/**
 * 将草稿预览中的引用表增删改补丁叠加至 `data.citations`。
 * @param {object} data 核心数据集
 * @param {object} preview 修订预览载荷
 * @returns {Record<string, Array<object>>} 更新后的引用字典
 */
function applyCitationPatch(data, preview) {
  const patch = preview?.patch?.citations || { upsert: [], delete: [] };
  const result = { ...(data.citations || {}) };
  const deleted = new Set((patch.delete || []).map(idKey));
  for (const [key, rows] of Object.entries(result)) {
    if ((rows || []).some((row) => deleted.has(idKey(row.id)))) {
      result[key] = rows.filter((row) => !deleted.has(idKey(row.id)));
    }
  }
  for (const row of patch.upsert || []) {
    for (const [key, rows] of Object.entries(result)) {
      if ((rows || []).some((item) => idKey(item.id) === idKey(row.id))) {
        result[key] = rows.filter((item) => idKey(item.id) !== idKey(row.id));
      }
    }
    const key = citationKey(row);
    result[key] = [...(result[key] || []), { ...row }];
  }
  return result;
}

// 正式库的关系详情和实体详情分别补全来源、引文。每次重投影都按当前草稿
// 整组替换两者（含空数组），避免正式库的事件兜底引文和新直引并存。
export function applyEvidencePatch(data, preview) {
  const citations = applyCitationPatch(data, preview);
  const relationshipSources = { ...data.relationshipSources };
  for (const [id, rows] of Object.entries(preview.relationshipCitations || {})) {
    citations[`R${id}`] = rows;
  }

  // 旧预览可能缺少来源快照。即使实体详情尚未加载，也要从 before 找到迁出或
  // 删除引文的原关系，不能让已缓存或晚到的原文冒充当前草稿的依据。
  if (preview.patch.citations?.upsert?.length || preview.patch.citations?.delete?.length) {
    const events = new Set();
    const invalidate = row => {
      if (row?.target_table === "Relationships") relationshipSources[row.target_id] = [];
      if (row?.target_table === "Events") events.add(idKey(row.target_id));
    };
    for (const row of preview.patch.citations?.upsert || []) invalidate(row);
    for (const diff of preview.differences || []) {
      if (diff.target_table === "Citations") invalidate(diff.before);
    }
    for (const [key, rows] of Object.entries(citations)) {
      if (key.startsWith("R") && rows !== data.citations?.[key]) relationshipSources[key.slice(1)] = [];
    }
    if (events.size) {
      for (const row of data.timelineRelations || []) {
        if (events.has(idKey(row.event_id))) relationshipSources[row.id] = [];
      }
    }
  }
  for (const row of preview.patch.relationships?.upsert || []) relationshipSources[row.id] = [];
  for (const id of preview.patch.relationships?.delete || []) relationshipSources[id] = [];
  Object.assign(relationshipSources, preview.relationshipSources);
  return { citations, relationshipSources };
}

/** Apply only the server-provided revision delta; untouched data keeps identity. */
function applyEntityPatch(data, preview) {
  const patch = preview?.patch?.entities;
  if (!patch?.upsert?.length && !patch?.delete?.length) return data.entities;
  const removed = new Set((patch.delete || []).map(idKey));
  const manual = manualDifferenceMap(preview?.differences, "Entities");
  const rows = new Map((data.entities || [])
    .filter((row) => !removed.has(idKey(row.id))).map((row) => [idKey(row.id), row]));
  for (const row of patch.upsert || []) {
    const existing = rows.get(idKey(row.id));
    const diff = manual.get(idKey(row.id));
    const status = diff?.action === "insert" || !existing ? "added" : (existing._revision_status || "modified");
    rows.set(idKey(row.id), { ...(existing || {}), ...row, _revision_status: status });
  }
  return [...rows.values()];
}

function normalizeAtomicOperation(row) {
  const parseList = (v) => {
    if (Array.isArray(v)) return v;
    if (typeof v === "string") {
      try {
        const parsed = JSON.parse(v);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return [];
  };
  const parseObj = (v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
    if (typeof v === "string") {
      try {
        const parsed = JSON.parse(v);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      } catch {
        return {};
      }
    }
    return {};
  };
  return {
    ...row,
    eventId: row.eventId ?? row.event_id ?? null,
    timepointId: row.timepointId ?? row.timepoint_id ?? null,
    relationId: row.relationId ?? row.relation_id ?? null,
    subtypeCode: row.subtypeCode ?? row.subtype_code ?? null,
    subtypeLabel: row.subtypeLabel ?? row.subtype_label ?? null,
    edgeKind: row.edgeKind ?? row.edge_kind ?? null,
    sourceIds: row.sourceIds ?? parseList(row.source_ids_json),
    targetIds: row.targetIds ?? parseList(row.target_ids_json),
    payload: row.payload ?? parseObj(row.payload_json),
  };
}

/**
 * 将后端修订草稿预览补丁（实体、时间点、关系、算子、事件、引用）完整合成为新的前端内存数据集副本。
 * @param {object} data 原始正式核心数据集
 * @param {object|null} preview 修订草稿预览对象
 * @returns {object} 叠加草稿后的新数据集对象
 */
export function applyRevisionPreview(data, preview) {
  if (!data || !preview?.patch) return data;
  const buckets = applyTimepointPatch(data, preview);
  const withTimepoints = { ...data, ...buckets };
  const points = timepointIndex(withTimepoints);
  const relationPatch = preview.patch.relationships || { upsert: [], delete: [] };
  const removedRelations = new Set((relationPatch.delete || []).map(idKey));
  const rawRelations = new Map((data.timelineRelations || [])
    .filter(row => !removedRelations.has(idKey(row.id))).map(row => [idKey(row.id), row]));
  for (const row of relationPatch.upsert || []) {
    const subId = relSubjectId(row);
    const objId = relObjectId(row);
    rawRelations.set(idKey(row.id), {
      ...row,
      subject_tp_id: subId,
      object_tp_id: objId,
      subject_id: subId,
      object_id: objId,
      staff_quota: row.staff_quota ?? row.quota_text ?? null,
      staff_type: row.staff_type ?? row.staff_role ?? null,
    });
  }

  const aoPatch = preview.patch.atomic_operations;
  let atomicOperationsOut = undefined;
  if (Array.isArray(data.atomicOperations) || aoPatch?.upsert?.length || aoPatch?.delete?.length) {
    const aoRows = new Map((data.atomicOperations || []).map(row => [idKey(row.id), row]));
    for (const id of aoPatch?.delete || []) aoRows.delete(idKey(id));
    for (const row of aoPatch?.upsert || []) aoRows.set(idKey(row.id), normalizeAtomicOperation(row));
    atomicOperationsOut = [...aoRows.values()];
  }

  const legacyEventPatch = preview.patch.timeline_events;
  let timelineEventsOut = undefined;
  if (Array.isArray(data.timelineEvents) || legacyEventPatch?.upsert?.length) {
    const eventRows = new Map((data.timelineEvents || []).map(row => [idKey(row.id), row]));
    for (const id of legacyEventPatch?.delete || []) eventRows.delete(idKey(id));
    for (const row of legacyEventPatch?.upsert || []) eventRows.set(idKey(row.id), normalizeTimelineEvent(row));
    timelineEventsOut = [...eventRows.values()];
  }

  return {
    ...withTimepoints,
    entities: applyEntityPatch(data, preview),
    ...(atomicOperationsOut !== undefined ? { atomicOperations: atomicOperationsOut } : {}),
    ...(timelineEventsOut !== undefined ? { timelineEvents: timelineEventsOut } : {}),
    ...applyRelationPatch(data, preview, points),
    timelineRelations: [...rawRelations.values()],
    ...applyEvidencePatch(data, preview),
    revisionPreview: {
      differences: preview.differences || [],
      affectedEntityIds: preview.affected_entity_ids || [],
      affectedYears: preview.affected_years || [],
    },
  };
}

/** SQLite preview rows must have the same JSON field types as API event rows. */
export function normalizeTimelineEvent(row) {
  const result = { ...row };
  for (const key of ["event_evidence_ids", "source_record_ids"]) {
    let value = result[key];
    if (typeof value === "string") {
      try { value = JSON.parse(value); } catch { value = []; }
    }
    result[key] = Array.isArray(value) ? value : [];
  }
  let overrides = result.field_overrides;
  if (typeof overrides === "string") {
    try { overrides = JSON.parse(overrides); } catch { overrides = {}; }
  }
  result.field_overrides = overrides && typeof overrides === "object" && !Array.isArray(overrides) ? overrides : {};
  return result;
}

/** Use the reviewed reasons verbatim when no separate commit description is entered. */
export function revisionCommitSummary(summary, draft) {
  const explicit = String(summary ?? "").trim();
  if (explicit) return explicit;
  return (draft?.groups || []).filter(group => group.position <= draft.cursor)
    .map(group => String(group.reason || group.label || "").trim()).filter(Boolean).join("；");
}
