import assert from "node:assert/strict";
import test from "node:test";

import { governanceSeatEntityIds, hierarchyEdgesWithoutSeats } from "../../src/domain/governance_seats.js";

test("时间点类别含“治所”的实体识别为治所", () => {
  const ids = governanceSeatEntityIds({
    430: [{ attr_category: "治所" }],
    1988: [{ attr_category: "宰属官治所" }],
    5241: [{ attr_category: "都知治所" }],
    3260: [{ attr_category: "中央布帛监当库" }],
    1017: [{ attr_category: "尚书省官署" }],
    9: [{ attr_category: null }],
  });
  assert.deepEqual([...ids].sort((a, b) => a - b), [430, 1988, 5241]);
});

test("层级边去掉以治所为端点的关系，其余不变", () => {
  const edges = [
    { parent: 406, child: 430 },
    { parent: 406, child: 3260 },
  ];
  assert.deepEqual(hierarchyEdgesWithoutSeats(edges, new Set([430])), [{ parent: 406, child: 3260 }]);
  assert.equal(hierarchyEdgesWithoutSeats(edges, new Set()), edges);
});
