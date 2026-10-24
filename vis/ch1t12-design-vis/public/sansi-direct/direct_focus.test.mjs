import test from "node:test";
import assert from "node:assert/strict";
import { buildDirectFocus } from "./direct_focus.js";

const span = (start, end, ...parents) => ({ start, end, parents });
const org = (id, ...intervals) => ({ id, intervals });
const sorted = (set) => [...set].sort((a, b) => a - b);
const focus = (orgs, selectedId, extra = {}) => buildDirectFocus({ orgs, selectedId, links: [], ...extra });

test("先后隶属两处的机构保留两条历史上级路径，不选最长父节点", () => {
  const orgs = [org(1, span(960, 1000, 2), span(1000, 1082, 3)), org(2, span(960, 1000, 4)), org(3, span(1000, 1082, 5)), org(4), org(5)];
  const result = focus(orgs, 1, { parentOf: () => orgs[2] });
  assert.deepEqual(sorted(result.ids), [1, 2, 3, 4, 5]);
  assert.deepEqual(sorted(result.expandableIds), [1]);
});

test("同一时段多个上级均可进入焦点上下文", () => {
  const orgs = [org(1, span(960, 1082, 2, 3)), org(2), org(3)];
  assert.deepEqual(sorted(focus(orgs, 1).ids), [1, 2, 3]);
});

test("不把互不重叠的历史关系拼成祖先链，接壤年份也不算同时成立", () => {
  for (const parentStart of [1000, 1010]) {
    const orgs = [org(1, span(960, 1000, 2)), org(2, span(parentStart, 1082, 3)), org(3)];
    assert.deepEqual(sorted(focus(orgs, 1).ids), [1, 2]);
    assert.deepEqual(sorted(focus(orgs, 3, { visibleIds: [1, 2, 3] }).expandableIds), [2, 3]);
  }
});

test("二次到达同一机构但时段不同，仍可找到后期的真实上级", () => {
  const orgs = [org(1, span(960, 980, 2), span(1000, 1020, 2)), org(2, span(960, 980, 3), span(1000, 1020, 4)), org(3), org(4)];
  assert.deepEqual(sorted(focus(orgs, 1).ids), [1, 2, 3, 4]);
});

test("有环或重复关系时终止遍历，不反复添加节点", () => {
  const orgs = [org(1, span(960, 1082, 2, 2)), org(2, span(960, 1082, 3)), org(3, span(960, 1082, 1, 2))];
  assert.deepEqual(sorted(focus(orgs, 1).ids), [1, 2, 3]);
});

test("未定年隶属只建立直接关联，不将绘图跨度当作多级共时关系", () => {
  const orgs = [{ ...org(1, span(960, 1082, 2)), undated: true }, org(2, span(960, 1082, 3)), org(3)];
  assert.deepEqual(sorted(focus(orgs, 1).ids), [1, 2]);
  assert.deepEqual(sorted(focus(orgs, 3, { visibleIds: [1, 2] }).expandableIds), [2, 3]);
});

test("显式显示区间和单端定年的关系不拿来拼接历史祖先链", () => {
  for (const uncertainty of [
    { displayOnly: true },
    { timeBasis: { status: "display_only" } },
    { timeBasis: { affiliation: { status: "one_sided" } } },
    { timeBasis: { affiliation: { status: "undated" } } },
  ]) {
    const orgs = [org(1, { ...span(960, 1082, 2), ...uncertainty }), org(2, span(960, 1082, 3)), org(3)];
    assert.deepEqual(sorted(focus(orgs, 1).ids), [1, 2]);
  }
});

test("未知先后隶属从实际关系记录取直接上级，不使用displayParents", () => {
  const records = [{ parent: 2, child: 1 }, { parent: 3, child: 1 }, { parent: 5, child: 6 }];
  for (const onOrg of [true, false]) {
    const child = org(1, { ...span(960, 1082), displayOnly: true, displayParents: [4], ...(!onOrg ? { affiliationRecords: records } : {}) });
    if (onOrg) child.affiliationRecords = records;
    const orgs = [child, org(2, span(960, 1082, 5)), org(3), org(4), org(5)];
    assert.deepEqual(sorted(focus(orgs, 1).ids), [1, 2, 3]);
  }
});

test("显式空隶属不会使用布局父项制造关系；缺少时态字段的旧调用仍可用", () => {
  const root = { id: 2 };
  assert.deepEqual(sorted(focus([org(1), root], 1, { parentOf: () => root }).ids), [1]);
  assert.deepEqual(sorted(focus([{ id: 1 }, root], 1, { parentOf: (node) => node.id === 1 ? root : null }).ids), [1, 2]);
  assert.deepEqual(sorted(focus([{ id: 1 }, root, { id: 3 }], 1, { parentsOf: (node) => node.id === 1 ? [2, 3] : [] }).ids), [1, 2, 3]);
});

test("展开的真实下级加入焦点，无关可见上下文与原展开集合不被改写", () => {
  const orgs = [org(1), org(2, span(960, 1082, 1)), org(3), org(4, span(960, 1082, 1))];
  const visibleIds = new Set([1, 2, 3]);
  const result = focus(orgs, 1, { visibleIds });
  assert.deepEqual(sorted(result.ids), [1, 2]);
  assert.deepEqual(sorted(result.expandableIds), [1, 2]);
  assert.deepEqual(sorted(visibleIds), [1, 2, 3]);
});

test("演变关系仍按三跳遍历，与层级上下文分开，不漏已显示端点", () => {
  const orgs = [org(1), org(2, span(960, 1082, 1)), org(3), org(4), org(5), org(6)];
  const links = [1, 2, 3, 4, 5].map((source) => ({ source, target: source + 1 }));
  const result = focus(orgs, 1, { links, visibleIds: [1, 2] });
  assert.deepEqual(sorted(result.relationIds), [1, 2, 3, 4]);
  assert.deepEqual(sorted(result.ids), [1, 2, 3, 4]);
  assert.equal(focus(orgs, 999), null);
});
