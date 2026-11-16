import assert from "node:assert/strict";
import test from "node:test";
import { observedGhostPlacementForMoment } from "../../src/domain/observed_ghost.js";
import { timepointMoment } from "../../src/domain/snapshot.js";

const point = (year, month) => ({ time_type: "exact", year_start: year, year_end: year, month });
function fixture() {
  const data = {
    timepoints: { 1: [point(983, 3), point(993, 5), point(993, 10)], 2: [point(992, 1)] },
    hierarchyEdges: [{ parent: 2, child: 1 }, { parent: 3, child: 1 }],
  };
  const [gone, restored, goneAgain] = data.timepoints[1].map(timepointMoment);
  const buildSnapshot = (_, moment) => {
    const present = moment < gone || (moment >= restored && moment < goneAgain);
    return {
      entityIds: new Set([2, 3, ...(present ? [1] : [])]),
      hierarchyEdges: present ? [{ parent: moment < gone ? 2 : 3, child: 1 }] : [],
    };
  };
  return { data, buildSnapshot, gone, restored, goneAgain };
}

test("撤销后跨年持续保留原位置，不提前挪去未来复置位置", () => {
  const { data, buildSnapshot } = fixture();
  assert.deepEqual(observedGhostPlacementForMoment(data, 1, 984, { buildSnapshot }), { id: 1, tag: "已撤", parent: 2 });
});

test("同年设撤的净零年份仍取最近一次撤销前的上级", () => {
  const { data, buildSnapshot, restored, goneAgain } = fixture();
  assert.equal(observedGhostPlacementForMoment(data, 1, restored, { buildSnapshot }), null);
  assert.deepEqual(observedGhostPlacementForMoment(data, 1, goneAgain, { buildSnapshot }), { id: 1, tag: "已撤", parent: 3 });
  assert.deepEqual(observedGhostPlacementForMoment(data, 1, 994, { buildSnapshot }), { id: 1, tag: "已撤", parent: 3 });
});

test("尚未设立使用未来首次存在时的上级，失效上级退回根", () => {
  const data = { timepoints: { 1: [point(993, 5)] }, hierarchyEdges: [{ parent: 2, child: 1 }] };
  const start = timepointMoment(data.timepoints[1][0]);
  for (const parentAlive of [true, false]) {
    const buildSnapshot = (_, moment) => ({
      entityIds: new Set([...(parentAlive || moment >= start ? [2] : []), ...(moment >= start ? [1] : [])]),
      hierarchyEdges: moment >= start ? [{ parent: 2, child: 1 }] : [],
    });
    assert.deepEqual(observedGhostPlacementForMoment(data, 1, 990, { buildSnapshot }), { id: 1, tag: "未设", parent: parentAlive ? 2 : null });
  }
});

test("相关上级时间点引发的撤销也保留撤前位置，不只检查自身生命周期", () => {
  const data = { timepoints: { 1: [point(970)], 2: [point(980, 4)] }, hierarchyEdges: [{ parent: 2, child: 1 }] };
  const gone = timepointMoment(data.timepoints[2][0]);
  const buildSnapshot = (_, moment) => ({
    entityIds: new Set(moment < gone ? [1, 2] : []),
    hierarchyEdges: moment < gone ? [{ parent: 2, child: 1 }] : [],
  });
  assert.deepEqual(observedGhostPlacementForMoment(data, 1, 981, { buildSnapshot }), { id: 1, tag: "已撤", parent: null });
});

test("缓存相关时刻的紧凑事实，重复查询仅获取当前截面", () => {
  const { data, buildSnapshot: original } = fixture();
  let calls = 0;
  const buildSnapshot = (...args) => { calls += 1; return original(...args); };
  observedGhostPlacementForMoment(data, 1, 994, { buildSnapshot });
  const firstCalls = calls;
  observedGhostPlacementForMoment(data, 1, 994, { buildSnapshot });
  assert.equal(calls, firstCalls + 1);
});

test("复用当前截面时不重新构建当前时刻", () => {
  const { data, buildSnapshot: original } = fixture();
  const currentSnapshot = original(data, 994.9999);
  const probes = [];
  const buildSnapshot = (...args) => { probes.push(args[1]); return original(...args); };
  assert.deepEqual(observedGhostPlacementForMoment(data, 1, 994.9999, { buildSnapshot, currentSnapshot }), {
    id: 1, tag: "已撤", parent: 3,
  });
  assert.equal(probes.includes(994.9999), false);
  const calls = probes.length;
  observedGhostPlacementForMoment(data, 1, 994.9999, { buildSnapshot, currentSnapshot });
  assert.equal(probes.length, calls);
});

test("真实快照存废规则：同年复置再撤销仍保留已撤虚影", () => {
  const timepoints = [
    { ...point(970), id: 10, event: "始置", lifecycle_effect: "activate" },
    { ...point(983, 3), id: 11, event: "罢", lifecycle_effect: "deactivate", prev_id: 10 },
    { ...point(993, 5), id: 12, event: "复置", lifecycle_effect: "activate", prev_id: 11 },
    { ...point(993, 10), id: 13, event: "罢", lifecycle_effect: "deactivate", prev_id: 12 },
  ];
  const data = {
    entities: [{ id: 1, title: "测试机构", type: "机构" }],
    timepoints: { 1: timepoints },
    hierarchyEdges: [], staffEdges: [], evolutionEdges: [], collectiveInstanceEdges: [],
  };
  assert.deepEqual(observedGhostPlacementForMoment(data, 1, 969), { id: 1, tag: "未设", parent: null });
  assert.deepEqual(observedGhostPlacementForMoment(data, 1, 984), { id: 1, tag: "已撤", parent: null });
  assert.equal(observedGhostPlacementForMoment(data, 1, timepointMoment(timepoints[2])), null);
  assert.deepEqual(observedGhostPlacementForMoment(data, 1, 994), { id: 1, tag: "已撤", parent: null });
});
