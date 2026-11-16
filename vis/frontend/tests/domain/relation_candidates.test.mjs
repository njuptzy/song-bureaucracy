import test from 'node:test';
import assert from 'node:assert/strict';
import { institutionRelationCandidates, timelineRelationCandidates } from '../../src/institution-evolution/relation_candidates.js';
test('institution candidate scope includes all model descendants and staff, not external caches', () => {
 const data={orgs:[{id:1},{id:2,collapsed:true},{id:'split:2',displayOf:2}],staff:[{org:2,official:3}],allOrgs:[{id:99}],allStaff:[{official:100}],externalOrgs:[{id:101}]};
 assert.deepEqual(institutionRelationCandidates(data),[1,2,3]);
});
test('coarse scope comes from model rows and event endpoints including undated records', () => {
 const model={focus:{id:1},lanes:[{rows:[{entityId:2},{entityId:3}]}],records:[{entityId:1,source:{id:1},target:{id:4}},{contract:{entity_id:5,source_entity_id:5,target_entity_id:6}},{inheritedFrom:{id:7}}]};
 assert.deepEqual(timelineRelationCandidates(model),[1,2,3,4,5,6,7]);
});
test('new graph scope replaces previous scope and empty graphs have no candidates', () => {
 assert.deepEqual(institutionRelationCandidates({orgs:[{id:8}],staff:[]}),[8]);
 assert.deepEqual(institutionRelationCandidates(null),[]);
 assert.deepEqual(timelineRelationCandidates({focus:null,lanes:[],records:[]}),[]);
});
