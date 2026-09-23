import assert from "node:assert/strict";
import test from "node:test";

import {
  buildSubordinateGroupNodes,
  subordinateGroupFor,
  subordinateGroupId,
} from "./subordinate_groups.js";

test("三司下级机构不再分入虚拟分组", () => {
  assert.equal(subordinateGroupFor("三司", "盐铁"), null);
  assert.equal(subordinateGroupFor("三司", "布库"), null);
  assert.equal(subordinateGroupFor("尚书省", "户部"), null);
});

test("三司不生成虚拟分组节点，下级机构直接挂在三司下", () => {
  const entityMap = new Map([
    [406, { id: 406, title: "三司" }],
    [407, { id: 407, title: "盐铁" }],
    [3260, { id: 3260, title: "布库" }],
  ]);
  assert.equal(buildSubordinateGroupNodes({
    parent: entityMap.get(406),
    childIds: [407, 3260],
    entityMap,
    expandedGroupIds: [],
    treeForChild: (id) => ({ id }),
  }), null);
});

test("分组 id 格式保持稳定，兼容已保存的展开状态", () => {
  assert.equal(subordinateGroupId(406, "库藏与粮料"), "subordinate-group:406:库藏与粮料");
});
