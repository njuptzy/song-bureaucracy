import assert from "node:assert/strict";
import test from "node:test";

import { classifyExistenceEffect } from "../../../shared/entity_lifecycle.js";

test("存废影响只读数据库字段，不按 event 文字推断", () => {
  assert.equal(classifyExistenceEffect({ event: "始置礼院", lifecycle_effect: "preserve" }), "preserve");
  assert.equal(classifyExistenceEffect({ event: "行新制，罢礼院", lifecycleEffect: "deactivate" }), "deactivate");
  assert.equal(classifyExistenceEffect({ event: "始置礼院" }), "preserve");
});
