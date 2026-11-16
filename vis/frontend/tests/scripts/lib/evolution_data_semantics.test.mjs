import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyRelationEvidence } from '../../../scripts/lib/evolution_data_semantics.mjs';
const point = (id,time,event,year=1103) => ({id,time,event,time_type:'exact',year_start:year});
const relation = (extra={}) => ({id:5575,sourceTitle:'尚衣库',targetTitle:'祗候库',
  sourcePoint:point(6534,'北宋崇宁二年五月十四日','并入祗候库'),
  targetPoint:point(6535,'北宋崇宁二年五月十四日','尚衣库并入祗候库'),
  quotation:'崇宁二年五月十四日，并尚衣库入祗候库（《宋会要·职官》27之3）。',...extra});
test('并X入Y is supported by the current endpoint events and a named relationship passage',()=>{
  const result=classifyRelationEvidence(relation());
  assert.equal(result.kind,'incorporate');assert.equal(result.status,'evidence_supported');
  assert.deepEqual(result.evidenceIds,['R5575','T6534','T6535']);
});
test('并于 supports an omitted source name, but requires the actual destination',()=>{
  const r=relation({id:5387,sourceTitle:'太府寺',targetTitle:'金部司',
    sourcePoint:point(6348,'南宋建炎三年四月十三日','罢置，职事并入户部金部司',1129),
    targetPoint:point(6349,'南宋建炎三年四月十三日','接收罢置太府寺职事',1129),
    quotation:'南宋建炎三年四月十三日罢，并于户部金部司，绍兴元年五月二十三日复置寺。'});
  assert.equal(classifyRelationEvidence(r).kind,'incorporate');
  r.quotation='南宋建炎三年四月十三日，另局并于礼部司。';
  assert.equal(classifyRelationEvidence(r).kind,'unclassified');
});
test('分X、Y supports splitting when 为 is omitted, not 分隶X、Y',()=>{
  const r=relation({id:6538,sourceTitle:'绫锦院',targetTitle:'西绫锦院',
    sourcePoint:point(7809,'北宋太平兴国二年','分为西绫锦院、东绫锦院',977),
    targetPoint:point(7810,'北宋太平兴国二年','由绫锦院分置',977),
    quotation:'北宋太祖乾德五年十月一日始置。太平兴国二年分西绫锦院、东绫锦院。端拱元年复合为一院。'});
  assert.equal(classifyRelationEvidence(r).kind,'split');
  r.quotation='太平兴国二年，分隶西绫锦院、东绫锦院。';
  assert.equal(classifyRelationEvidence(r).kind,'unclassified');
});
test('historical merge passage does not classify a later record or unrelated dated event',()=>{
  const r=relation({sourcePoint:point(6534,'北宋崇宁三年','记录支给钱帛',1104),
    targetPoint:point(6535,'北宋崇宁三年','记录支给衣服',1104)});
  assert.equal(classifyRelationEvidence(r).kind,'unclassified');
  r.sourcePoint.event='并入祗候库';r.targetPoint.event='尚衣库并入祗候库';
  r.quotation+='崇宁三年，增监官一员。';
  assert.equal(classifyRelationEvidence(r).kind,'unclassified');
});
test('a later institution rename cannot borrow an older split clause',()=>{
  const r=relation({sourceTitle:'绫锦院',targetTitle:'西绫锦院',
    sourcePoint:point(7809,'北宋太平兴国二年','分为西绫锦院、东绫锦院',977),
    targetPoint:point(7810,'北宋端拱元年','改称某院',988),
    quotation:'太平兴国二年分西绫锦院、东绫锦院。端拱元年复合为一院。'});
  assert.equal(classifyRelationEvidence(r).kind,'unclassified');
});

test('宋前期和年月日坐标直接复用既有截面计算模块', async () => {
  const { temporalMoment } = await import('../../../scripts/lib/evolution_data_semantics.mjs');
  const { timepointMoment } = await import('../../../src/domain/snapshot.js');
  assert.equal(temporalMoment, timepointMoment);
  assert.equal(temporalMoment({time:'宋前期',time_type:'bounded',year_start:960,year_end:960}),960);
});
