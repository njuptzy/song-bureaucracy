import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInlineDetailValues } from '../../src/domain/detail_values.js';
const base = () => ({ entity: {id:1,title:'甲机构'}, data: {timepoints:{}},
 resolvedDictionary: {entry:null,via:false,sourceEntries:[],decisions:[],unmatchedSources:[]},
 timepoints:[], snapshotPresent:true, year:1080, timepointActive:()=>true,
 staff:[],children:[],titleOf:id=>`机构${id}`,quotaText:edge=>`编制${edge.official}` });

test('extracted events remain explicitly labelled and cannot become source duty text', () => {
 const input=base();input.timepoints=[{time:'元丰三年',event:'置甲机构'}];
 const result=buildInlineDetailValues(input);
 assert.match(result.origin,/无辞典原文.*抽取的事件摘要/);
 assert.equal(result.duty,'原文未载明确职掌。');
 assert.equal(result.source,'当前实体未匹配到辞典词条。');
});
test('future detail records do not overwrite an earlier snapshot and original wording is retained', () => {
 const input=base();input.resolvedDictionary.entry={title:'甲机构',duty:'掌原文职事。',origin:'原书沿革。'};
 input.data.timepoints[1]=[{id:1,year_start:1070,detail_duty:'较早职掌。'}, {id:2,year_start:1090,detail_duty:'后期职掌。'}];
 assert.equal(buildInlineDetailValues(input).duty,'较早职掌。');
 input.year=1060;
 assert.equal(buildInlineDetailValues(input).duty,'掌原文职事。');
 assert.equal(buildInlineDetailValues(input).origin,'原书沿革。');
});
