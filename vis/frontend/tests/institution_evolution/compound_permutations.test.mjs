import test from "node:test";
import assert from "node:assert/strict";
import { cases, fixtureFor } from "../../scripts/fixtures/evolution_rule_cases.mjs";
import { prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";

// Deliberately disjoint subtrees. The same numbered rule can occur in both subtrees.
const pairs = cases.flatMap((a, i) => cases.slice(i).map(b => [a.key, b.key]));
function compound(keys, timing, { shift = 0, flip = false, reverse = false } = {}) {
  const id = n => flip ? 900 - n : n;
  const year = t => t + shift;
  const root = id(1);
  const raw = {
    roots: [root], meta: { range: [year(1000), year(1040)], case: { rootIds: [root], rootIdentityIds: [root] } },
    orgs: [{ id: root, title: "主司", scopeRole: "root", intervals: [{start:year(1000),end:year(1040),parents:[]}], events: [] }],
    entityTitles: { [root]: "主司" }, dutyNames: {}, atomicOperations: [], links: [], staff: [],
  };
  keys.forEach((key, i) => {
    const source = fixtureFor(cases.find(c => c.key === key));
    const offset = 100 * (i + 1);
    const local = n => id(offset + n);
    const eventId = id(timing === "joint" ? 40 : 40 + i);
    const date = t => year(t === 1020 && timing === "staggered" ? t + (i ? 5 : -5) : t);
    const prefix = (flip ? ["北","南"] : ["东","西"])[i];
    const span = s => ({ ...s, start:date(s.start), end:date(s.end) });
    const names = new Map();
    for (const field of ["entityTitles","dutyNames"]) for (const [n,name] of Object.entries(source[field])) {
      raw[field][local(+n)] = prefix + name;
      names.set(name, prefix + name);
    }
    for (const org of source.orgs) raw.orgs.push({
      ...org, id:local(org.id), title:names.get(org.title), scopeRole:"related",
      intervals:org.intervals.map(s => ({ ...span(s), parents: s.parents.length ? s.parents.map(local) : [root] })),
    });
    for (const job of source.staff) raw.staff.push({
      ...job, id:local(job.org) + "-" + local(job.official), official:local(job.official), org:local(job.org),
      title:names.get(job.title), intervals:job.intervals.map(span),
    });
    // No projected links: the compiler must recover transfers and structural edges from these operands.
    const name = value => names.get(value) ?? value;
    for (const [index,op] of source.atomicOperations.entries()) raw.atomicOperations.push({
      ...op, id:local(50+index), timepointId:local(60+index), relationId:null, eventId, moment:date(op.moment),
      entityId:local(op.entityId), sourceIds:op.sourceIds.map(local), targetIds:op.targetIds.map(local),
      payload:Object.fromEntries(Object.entries(op.payload).map(([k,v]) => [k, Array.isArray(v) ? v.map(name) : name(v)])),
    });
  });
  if (reverse) for (const rows of [raw.orgs, raw.atomicOperations, raw.staff]) rows.reverse();
  return { raw, undo:id, shift };
}

const sorted = rows => rows.map(row => JSON.stringify(row)).sort();
function lifetimes(bands, undo, shift) {
  // A change in the children's lane order can split a continuous parent band into more SVG pieces.
  const intervals = [];
  for (const p of bands.flatMap(b => b.meta.pieces).sort((a,b) => a.entityId-b.entityId || a.t0-b.t0)) {
    const prev = intervals.at(-1);
    if (prev?.[0] === undo(p.entityId) && prev[2] === p.t0-shift) prev[2] = p.t1-shift;
    else intervals.push([undo(p.entityId), p.t0-shift, p.t1-shift]);
  }
  return sorted(intervals);
}
function snapshot({raw, undo, shift}, timing) {
  const v = prepareTrackView(raw, { width:1180, channel:"both", includeSubtreeAuthority:true });
  assert.deepEqual(v.issues, []);
  const evidence = new Set(Object.values(v.scene.layers).flat().flatMap(node =>
    JSON.parse(node.attrs["data-operation-keys"] ?? "[]")));
  const source = new Map(raw.atomicOperations.map(op => [op.id, op]));
  assert.deepEqual(sorted(v.coverage.flatMap(e => e.operationIds)), sorted([...source.keys()]));
  for (const event of v.coverage) {
    assert.equal(event.status, "visible");
    assert.ok(evidence.has(event.key));
    for (const op of event.operationIds.map(k => source.get(k))) {
      assert.equal(event.eventId, op.eventId);
      assert.equal(event.moment, op.moment);
      assert.equal(event.code, op.subtypeCode);
    }
  }
  if (timing !== "joint") assert.ok(!v.geo.ribbons.some(rb => rb.kind === "reorg_bundle"));
  const flows = v.geo.ribbons.flatMap(rb => rb.members ?? [rb.tr]);
  const expected = [];
  for (const row of raw.atomicOperations) {
    if ([3,4,5,7,8].includes(row.subtypeCode)) {
      for (const s of row.sourceIds) for (const t of row.targetIds) {
        if (s !== t) expected.push([s,t,row.eventId,row.moment]);
      }
    } else if (row.subtypeCode === 15 && row.op === "Revoke") {
      const to = raw.atomicOperations.find(r => r.eventId === row.eventId && r.op === "Assign"
        && r.targetIds[0] === row.targetIds[0]);
      expected.push([row.sourceIds[0],to.sourceIds[0],row.eventId,row.moment]);
    }
  }
  assert.deepEqual(sorted(flows.map(t => [t.sourceEntity,t.targetEntity,t.eventId,t.moment])), sorted(expected));
  return {
    edges: sorted(flows.map(t => [t.shape, undo(t.sourceEntity), undo(t.targetEntity), t.moment-shift])),
    pieces: lifetimes(v.scene.layers.bands, undo, shift),
    jobs: sorted(v.geo.capsules.map(c => [undo(c.item.org), undo(c.item.official), c.span.start-shift, c.span.end-shift])),
    events: sorted(v.coverage.map(e => [undo(e.eventId), e.code, e.variant, e.moment-shift, sorted(e.operationIds.map(undo))])),
  };
}

for (const [timing, label] of [["joint","同一事件"], ["coincident","同刻不同事件"], ["staggered","异刻不同事件"]]) {
  test("独立子司复合变化：" + label + "不串接参与者，互换顺序、编号与年代后应保持相同语义", () => {
    for (const keys of pairs) {
      const run = options => snapshot(compound(keys, timing, options), timing);
      const base = run({});
      assert.deepEqual(run({ reverse:true }), base, keys.join("+"));
      assert.deepEqual(run({ flip:true, shift:107 }), base, keys.join("+"));
    }
  });
}
