import test from "node:test";
import assert from "node:assert/strict";
import { classifyStaffClerk, isClerkStaff, packStaffLanes } from "../../src/institution_evolution/track_view/row_packing.js";
import { GEO } from "../../src/institution_evolution/track_view/layout.js";

test("classifyStaffClerk: 显式 type 字段命中时不标推断，称谓后缀回退标 staffRoleInferred", () => {
  assert.deepEqual(
    classifyStaffClerk({ title: "三司史人", spans: [{ type: "吏员" }] }),
    { isClerk: true, staffRoleInferred: false },
  );
  assert.deepEqual(
    classifyStaffClerk({ title: "三司推官", spans: [{ type: "属官" }] }),
    { isClerk: false, staffRoleInferred: false },
  );
  assert.deepEqual(
    classifyStaffClerk({ title: "三司书手", spans: [{}] }),
    { isClerk: true, staffRoleInferred: true },
  );
  assert.equal(isClerkStaff({ title: "贴司", spans: [] }), true);
  assert.deepEqual(
    classifyStaffClerk({ title: "三司判官", spans: [] }),
    { isClerk: false, staffRoleInferred: false },
  );
});

test("packStaffLanes: #23 官职改称保持同行衔接且 #16 官职职事预留附属子行", () => {
  const hostRuns = [{ start: 960, end: 1082, entityId: 1 }];
  const x = (t) => (t - 960) * 6;
  const oldOff = { org: 1, official: 10, title: "旧称官", spans: [{ start: 960, end: 1000, type: "属官" }] };
  const newOff = { org: 1, official: 11, title: "新称官", spans: [{ start: 1000, end: 1082, type: "属官" }] };
  const other = { org: 1, official: 12, title: "另官", spans: [{ start: 960, end: 1082, type: "属官" }] };
  const tm = {
    ruleEvents: [
      { code: 23, moment: 1000, monthOnly: false, rows: [{ op: "UpdateAttr", sourceIds: [10], targetIds: [11] }] },
      { code: 16, moment: 1010, monthOnly: false, rows: [{ op: "Assign", entityId: 11, sourceIds: [11], targetIds: [501], edgeKind: "E_D", subtypeCode: 16 }] },
    ],
  };
  const layout = packStaffLanes([oldOff, newOff, other], hostRuns, x, { tm, showDuty: true, showStaff: true, G: GEO });
  assert.equal(layout.itemLane.get(oldOff), layout.itemLane.get(newOff), "#23 改称前后必须锁在同一水平行");
  assert.notEqual(layout.itemLane.get(oldOff), layout.itemLane.get(other));
  assert.ok(layout.itemDutySubRows.get(newOff)?.has("501"), "#16 官职职事必须预留专属子行");
  assert.ok(layout.totalH > layout.laneCount * GEO.STAFF_ROW - 1, "有附属子行时总高度必须增高");
});
