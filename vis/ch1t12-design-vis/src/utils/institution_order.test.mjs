import assert from "node:assert/strict";
import test from "node:test";

import {
  compareInstitutionIdsBySourceOrder,
  compareInstitutionsBySourceOrder,
} from "./institution_order.js";

test("机构按辞典条目出现顺序升序排列", () => {
  const entities = [
    { id: 1, title: "甲司", source_order: 80 },
    { id: 2, title: "乙司", source_order: 12 },
    { id: 3, title: "丙司", source_order: 41 },
  ];
  assert.deepEqual(
    entities.sort(compareInstitutionsBySourceOrder).map((entity) => entity.id),
    [2, 3, 1],
  );
});

test("缺少辞典顺序的机构排在有来源顺序的机构之后", () => {
  const entities = [
    { id: 1, title: "同名司", source_order: null },
    { id: 2, title: "乙司", source_order: 20 },
    { id: 3, title: "同名司" },
  ];
  assert.deepEqual(
    entities.sort(compareInstitutionsBySourceOrder).map((entity) => entity.id),
    [2, 1, 3],
  );
});

test("同序时依次用中文名称和实体 ID 稳定兜底", () => {
  const entities = [
    { id: 9, title: "乙司", source_order: 20 },
    { id: 8, title: "甲司", source_order: 20 },
    { id: 3, title: "甲司", source_order: 20 },
  ];
  assert.deepEqual(
    entities.sort(compareInstitutionsBySourceOrder).map((entity) => entity.id),
    [3, 8, 9],
  );
});

test("实体 ID 比较器与实体比较器使用同一排序规则", () => {
  const entityMap = new Map([
    [1, { id: 1, title: "甲司", source_order: 90 }],
    [2, { id: 2, title: "乙司", source_order: 10 }],
  ]);
  assert.deepEqual(
    [1, 2].sort((first, second) => (
      compareInstitutionIdsBySourceOrder(entityMap, first, second)
    )),
    [2, 1],
  );
});

test("移出成为根机构的实体排到原顶层机构左侧紧挨着", async () => {
  const { placeMovedRootsBesideOrigin } = await import("./institution_order.js");
  // 度支、户部、三司（虚影）、其他、盐铁：三者原在三司下，按虚影顺序（盐铁、度支、户部）排到三司左侧。
  const plan = { childGhosts: new Map([[406, [
    { id: 407, tag: "移出" }, { id: 408, tag: "移出" }, { id: 409, tag: "移出" }, { id: 500, tag: "撤" },
  ]]]) };
  assert.deepEqual(
    placeMovedRootsBesideOrigin([408, 409, 406, 600, 407], plan),
    [407, 408, 409, 406, 600],
  );
});

test("原上级不是根时沿当前上级上溯到根；无移出时顺序不变", async () => {
  const { placeMovedRootsBesideOrigin } = await import("./institution_order.js");
  const plan = { childGhosts: new Map([[20, [{ id: 30, tag: "移出" }]]]) };
  const parentOf = (id) => (id === 20 ? [10] : []);
  assert.deepEqual(placeMovedRootsBesideOrigin([1, 10, 5, 30], plan, parentOf), [1, 30, 10, 5]);
  assert.deepEqual(placeMovedRootsBesideOrigin([1, 2], { childGhosts: new Map() }), [1, 2]);
});
