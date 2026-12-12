// Synthetic V2 records: every view of an event shares the same operands and evidence.
import { FORMAL_TAXONOMY_25 } from "../../../shared/change_taxonomy.js";

const A = 1, B = 2, C = 3, O = 11, P = 12, Q = 13, D = 21;
const titles = { 1: "甲司", 2: "乙司", 3: "丙司", 11: "甲官", 12: "乙官", 13: "丙官", 21: "点检" };
export const titleOf = id => titles[id];
const taxonomy = new Map(FORMAL_TAXONOMY_25.map(row => [row.code, row]));
const action = (op, edgeKind, sourceIds, targetIds, payload) => ({ op, edgeKind, sourceIds, targetIds, payload });
const transform = (from, to) => action("Transform", "E_T", from, to, { sources: from.map(titleOf), targets: to.map(titleOf) });
const rename = (s, t) => action("UpdateAttr", "E_T", [s], [t], { attr_key: "name", source: titles[s], target: titles[t] });
const hierarchy = (op, p, c, extra) => action(op, "E_H", [p], [c], { parent: titles[p], child: titles[c], ...extra });
const duty = (op, holder, shared = false) => action(op, "E_D", [holder], [D], { holder: titles[holder], duty: titles[D], is_shared: shared });
const staff = (op, i, o, mode = "编制隶属") => action(op, "E_S", [i], [o], {
  inst: titles[i], office: titles[o], relation_type: mode, is_concurrent: mode !== "编制隶属",
});

const old = [1000, 1020], fresh = [1020, 1040], full = [1000, 1040];
const oneOffice = [[O, A, full]], twoOffices = [...oneOffice, [P, B, full]];
const item = (key, roots, ops, spans = {}, options = {}) => ({ key, code: parseInt(key, 10), roots, ops, spans, ...options });
export const cases = [
  item("01", [A], [action("Add", null, [], [A], { target: titles[A] })], { [A]: [fresh] }),
  item("02", [A], [action("Remove", null, [A], [], { target: titles[A] })], { [A]: [old] }),
  item("03", [A,B], [transform([A],[B])], { [A]: [old], [B]: [fresh] }),
  item("04", [A,B], [transform([A],[A,B])], { [B]: [fresh] }),
  item("05", [A,B,C], [transform([A],[B,C])], { [A]: [old], [B]: [fresh], [C]: [fresh] }),
  item("06", [A], [transform([O],[P,Q])], {}, { offices: [[O,A,old],[P,A,fresh],[Q,A,fresh]] }),
  item("07", [A,B], [transform([A,B],[B])], { [A]: [old] }),
  item("08", [A,B,C], [transform([A,B],[C])], { [A]: [old], [B]: [old], [C]: [fresh] }),
  item("09", [A], [transform([O,P],[Q])], {}, { offices: [[O,A,old],[P,A,old],[Q,A,fresh]] }),
  item("10", [A,B], [hierarchy("Attach",A,B)], { [B]: [old,[1020,1040,A]] }),
  item("11", [A,B], [hierarchy("Detach",A,B)], { [B]: [[1000,1020,A],fresh] }),
  item("12", [C,A,B], [hierarchy("Detach",A,C),hierarchy("Attach",B,C)], { [C]: [[1000,1020,A],[1020,1040,B]] }),
  item("13a", [C,A,B], [hierarchy("Attach",A,C,{is_multi_parent:true}),hierarchy("Attach",B,C,{is_multi_parent:true})],
    { [C]: [old,[1020,1040,A,B]] }, { label:"多头统属", subVariant:"13a_multi_parent" }),
  item("13b", [A,B], [hierarchy("Attach",A,B,{is_concurrent:true})], {}, { label:"机构兼管", subVariant:"13b_concurrent" }),
  item("14+", [A], [duty("Assign",A)]),
  item("14−", [A], [duty("Revoke",A)]),
  item("15a", [A,B], [duty("Revoke",A),duty("Assign",B)], {}, { label:"机构职事移交", subVariant:"15a_transfer" }),
  item("15b", [A,B], [duty("Assign",A,true),duty("Assign",B,true)], {}, { label:"机构同期共掌", subVariant:"15b_shared" }),
  item("16+", [A], [duty("Assign",O)], {}, { offices: oneOffice }),
  item("16−", [A], [duty("Revoke",O)], {}, { offices: oneOffice }),
  item("17a", [A,B], [duty("Revoke",O),duty("Assign",P)], {}, { offices: twoOffices, label:"官职职事移交", subVariant:"17a_transfer" }),
  item("17b", [A,B], [duty("Assign",O,true),duty("Assign",P,true)], {}, { offices: twoOffices, label:"官职同期共掌", subVariant:"17b_shared" }),
  item("18", [A], [staff("Assign",A,O)], {}, { offices:[[O,A,fresh]] }),
  item("19", [A], [staff("Revoke",A,O)], {}, { offices:[[O,A,old]] }),
  item("20a", [A,B], [staff("Assign",O,B,"兼管")], {}, { offices: oneOffice, subVariant:"20a_concurrent" }),
  item("20b", [A,B], [staff("Assign",O,P,"官职兼任")], {}, { offices: twoOffices, label:"官职兼任", subVariant:"20b_concurrent_office" }),
  item("21", [A,B], [staff("Revoke",A,O),staff("Assign",B,O)], {}, { offices:[[O,A,old],[O,B,fresh]] }),
  item("22", [A,B], [rename(A,B)], { [A]: [old], [B]: [fresh] }),
  item("23", [A], [rename(O,P)], {}, { offices:[[O,A,old],[P,A,fresh]] }),
  item("24", [A], [action("UpdateAttr","E_S",[A],[O],{
    attr_key:"quota",inst:titles[A],office:titles[O],quota_before:"一员",quota_after:"三员",
  })], {}, { offices:[[O,A,old,1],[O,A,fresh,3]] }),
  item("25", [A], [action("UpdateAttr",null,[O],[O],{
    attr_key:"grade/type",target:titles[O],grade_before:"正七品",grade_after:"从六品",
  })], {}, { offices: oneOffice }),
];

// Window bounds describe a crop, not an establishment or abolition.
const asSpan = ([start,end,...parents]) => ({ start, end, parents,
  startAttested: start > full[0], endAttested: end < full[1] });
export function fixtureFor(testCase, focus = testCase.roots[0]) {
  const { code, roots, ops, spans, offices = [], subVariant } = testCase;
  const label = testCase.label || taxonomy.get(code).type;
  const eventId = code * 100 + 1;
  const atomics = ops.map(({ op, edgeKind, sourceIds, targetIds, payload, moment = 1020, subtypeCode = code }, i) => {
    const { axis, type } = taxonomy.get(subtypeCode);
    const variant = subtypeCode === code ? subVariant : null;
    return {
      id: eventId * 10 + i, eventId: eventId + ops.findIndex(other => (other.moment ?? 1020) === moment),
      timepointId: eventId + i, relationId: null,
      moment, time: "模拟纪年", subtypeCode, subtypeLabel: subtypeCode === code ? label : type, axis, op,
      edgeKind, sourceIds: [...sourceIds], targetIds: [...targetIds],
      entityId: sourceIds[0] ?? targetIds[0],
      payload: { ...structuredClone(payload), op, edge_kind: edgeKind, ...(variant ? { sub_variant: variant } : {}) },
    };
  });
  const links = [];
  for (const row of atomics) {
    if (!["E_T", "E_H"].includes(row.edgeKind)) continue;
    for (const source of row.sourceIds) for (const target of row.targetIds) {
      if (source === target || !roots.includes(source) || !roots.includes(target)) continue;
      const id = 9000 + links.length;
      row.relationId ??= id;
      links.push({ id, source, target, eventId: row.eventId, subtypeCode: code, subtypeLabel: label, moment: row.moment, atomicOperations:[row] });
    }
  }
  if (subVariant === "15a_transfer") links.push({
    id: 9900, eventId, source: A, target: B, subtypeCode: code, subtypeLabel: label,
    semanticKind: "duty_transfer", moment: 1020, dutyId: D, dutyName: titles[D], atomicOperations: atomics,
  });
  const staffItems = new Map();
  for (const [official,org,interval,quota] of offices) {
    const id = org + "-" + official;
    if (!staffItems.has(id)) staffItems.set(id, { id, official, org, title: titles[official], intervals: [] });
    const span = asSpan(interval);
    staffItems.get(id).intervals.push({ ...span, quota,
      startLabel: [18,20].includes(code) && span.startAttested ? "模拟增置" : "显示范围",
      endLabel: [19,20].includes(code) && span.endAttested ? "模拟省罢" : "显示范围" });
  }
  const orgs = roots.map(id => ({ id, title: titles[id], scopeRole: id === focus ? "root" : "related",
    intervals: (spans[id] || [full]).map(asSpan), events: [] }));
  if (code === 2) orgs[0].intervals[0].exit = { semanticKind: "abolish" };
  const entities = new Set([...roots, ...offices.map(([official]) => official)]);
  return {
    meta: { case: { rootIds: [focus], rootIdentityIds: [focus] }, range: [...full] }, roots: [focus], orgs, links,
    entityTitles: Object.fromEntries([...entities].map(id => [id,titles[id]])),
    dutyNames: atomics.some(row => row.edgeKind === "E_D") ? { [D]: titles[D] } : {},
    staff: [...staffItems.values()], atomicOperations: atomics, externalParents: [],
  };
}

// The atlas includes sequences in addition to the individual operations exercised by cases.
// Supply the corresponding records to the ordinary renderer; no positions are encoded here.
const quota = (moment, before, after) => ({
  ...action("UpdateAttr", "E_S", [A], [O], {
    attr_key:"quota", inst:titles[A], office:titles[O], quota_before:before, quota_after:after,
  }), moment,
});
export const galleryCases = cases.map(example => {
  switch (example.key) {
    case "20a": return {
      ...example, label:"官职兼领机构及恢复专官",
      ops: [
        { ...staff("Revoke",B,P), moment:1014, subtypeCode:19 },
        { ...staff("Assign",O,B,"兼管"), moment:1014 },
        { ...staff("Revoke",O,B,"兼管"), moment:1026 },
        { ...staff("Assign",B,P), moment:1026, subtypeCode:18 },
      ],
      offices: [...oneOffice, [P,B,[1000,1014]], [P,B,[1026,1040]]],
    };
    case "20b": return { ...example, roots:[A], offices:[...oneOffice,[P,A,full]] };
    case "24": return {
      ...example, ops:[quota(1014,"二员","四员"), quota(1026,"四员","一员")],
      offices:[[O,A,[1000,1014],2],[O,A,[1014,1026],4],[O,A,[1026,1040],1]],
    };
    case "25": return {
      ...example, offices:[...oneOffice,[P,A,full]],
      ops:[
        action("UpdateAttr",null,[O],[O],{attr_key:"grade/type", target:titles[O],grade_before:"五品",grade_after:"三品"}),
        action("UpdateAttr",null,[P],[P],{attr_key:"grade/type", target:titles[P],type_before:"寄禄官",type_after:"职事官"}),
      ],
    };
    default: return example;
  }
});
