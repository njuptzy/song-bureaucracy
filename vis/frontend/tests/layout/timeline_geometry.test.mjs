import test from 'node:test';
import assert from 'node:assert/strict';
import { createTimelineGeometry } from '../../src/layout/timeline_geometry.js';
import { HISTORY_GEOMETRY } from '../../src/layout/history_geometry.js';

test('画稿刻度与运行时间线使用相同端点，折叠侧栏只改变几何范围',()=>{
  const geometry=createTimelineGeometry({yearMin:960,scaleEnd:1280});
  geometry.apply({institutionEvolutionActive:false,sourcePanelOpen:false,sourcePanelWidth:320,mainAreaLeft:480});
  assert.equal(geometry.designX(HISTORY_GEOMETRY.startX),geometry.scale(960));
  assert.equal(geometry.designX(HISTORY_GEOMETRY.endX),geometry.scale(1280));
  const oldStart=geometry.scale(960);const oldEnd=geometry.scale(1280);
  geometry.apply({institutionEvolutionActive:false,sourcePanelOpen:false,sourcePanelWidth:320,mainAreaLeft:100});
  assert.equal(geometry.scale(1280),oldEnd);assert.ok(Math.abs(geometry.scale(960)-(oldStart-380))<1e-9);
});
test('沿革鱼眼与普通轴切换保留逐年对齐，不残留分段域',()=>{
  const geometry=createTimelineGeometry({yearMin:960,scaleEnd:1280});
  const options={institutionEvolutionActive:true,sourcePanelOpen:true,sourcePanelWidth:320,mainAreaLeft:480,range:[960,1083],warp:{years:[960,1082,1083],fr:[0,.6,1]}};
  geometry.apply(options);
  assert.equal(geometry.scale(1082),geometry.state.min+.6*(geometry.state.max-geometry.state.min));
  assert.equal(geometry.scale(1083),geometry.state.max);
  geometry.apply({...options,institutionEvolutionActive:false});
  assert.deepEqual(geometry.scale.domain(),[960,1280]);
  assert.equal(geometry.scale(1280),geometry.state.max);
});
