import test from 'node:test';
import assert from 'node:assert/strict';
import {historyYearLabels} from '../../src/layout/history_labels.js';
for(const width of [300,600,963,1400])for(const range of [[960,1279],[1000,1050],[1269,1279]])test(`history labels remain separate at ${width}px over ${range}`,()=>{
 const labels=historyYearLabels(range,width);
 assert.equal(labels[0],range[0]);assert.equal(labels.at(-1),range[1]);
 let right=-Infinity;
 for(const y of labels){
  const x=(y-range[0])/(range[1]-range[0])*width;
  const w=(String(y).length*.65+1)*10.03;
  const left=y===range[0]?0:y===range[1]?width-w:x-w/2;
  assert.ok(left>=right+7.99);right=left+w;
 }
});
test('wider axes reveal more labels without changing the year domain',()=>{
 assert.ok(historyYearLabels([960,1279],1400).length>historyYearLabels([960,1279],600).length);
});
