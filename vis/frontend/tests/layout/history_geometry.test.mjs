import test from 'node:test';
import assert from 'node:assert/strict';
import {HISTORY_GEOMETRY as H,historyYearX} from '../../src/layout/history_geometry.js';
test('both historical axes retain original coordinates independent of sidebar width',()=>{
 assert.equal(historyYearX(960),221.63);
 assert.ok(Math.abs(historyYearX(1280)-1546.36)<.001);
 assert.ok(Math.abs(historyYearX(1120)-(221.63+1546.36)/2)<.001);
 assert.ok(historyYearX(1279)<H.endX);
 assert.ok(Math.abs(H.right-H.left-1505.93)<.001);
 assert.equal(H.top,909.73);assert.equal(H.bottom,1024);
});
