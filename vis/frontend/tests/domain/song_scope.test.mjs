import assert from "node:assert/strict";
import test from "node:test";

import { filterSongData } from "../../src/domain/song_scope.js";

test("主系统只向界面保留宋代时间点及有宋代证据的关系", () => {
  const data = filterSongData({
    entities: [{ id: 1 }, { id: 2 }, { id: 3 }],
    timepoints: {
      1: [{ id: 10, time_type: "pre_song" }],
      2: [{ id: 20, time_type: "exact" }],
      3: [{ id: 30, time_type: "pre_song" }],
    },
    hierarchyEdges: [{
      parent: 1,
      child: 2,
      states: [{ subject_timepoint_id: 10, object_timepoint_id: 20 }],
      periods: [],
    }],
    staffEdges: [],
    collectiveInstanceEdges: [{
      id: 42,
      collective: 1,
      instance: 2,
      states: [{ subject_timepoint_id: 10, object_timepoint_id: 20 }],
      periods: [],
    }],
    evolutionEdges: [
      {
        id: 40,
        source: 1,
        target: 3,
        states: [{ subject_timepoint_id: 10, object_timepoint_id: 30 }],
        periods: [],
      },
      {
        id: 41,
        source: 1,
        target: 2,
        states: [{ subject_timepoint_id: 10, object_timepoint_id: 20 }],
        periods: [],
      },
    ],
    changeRelations: [
      {
        id: 50,
        source: 1,
        target: 3,
        source_timepoint_id: 10,
        target_timepoint_id: 30,
      },
      {
        id: 51,
        source: 1,
        target: 2,
        source_timepoint_id: 10,
        target_timepoint_id: 20,
      },
    ],
  });
  assert.deepEqual(data.entities.map((entity) => entity.id), [1, 2]);
  assert.equal(data.timepoints[1].length, 0);
  assert.deepEqual(data.preSongTimepoints[1].map((item) => item.id), [10]);
  assert.equal(data.hierarchyEdges.length, 1);
  assert.equal(data.collectiveInstanceEdges.length, 1);
  assert.deepEqual(data.evolutionEdges.map((edge) => edge.id), [41]);
  assert.equal(data.evolutionEdges[0].states.length, 1);
  assert.deepEqual(data.changeRelations.map((relation) => relation.id), [51]);
  assert.equal(data.changeRelations[0].source_time_visible, false);
  assert.equal(data.changeRelations[0].target_time_visible, true);
});
