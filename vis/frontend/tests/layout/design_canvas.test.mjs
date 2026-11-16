import test from 'node:test';
import assert from 'node:assert/strict';
import {DESIGN_CANVAS,DESIGN_VIEW_BOX,fitDesignCanvas} from '../../src/layout/design_canvas.js';
test('all views fit the same artboard without stretching or cropping',()=>{
 assert.equal(DESIGN_VIEW_BOX,'0 0 1920 1080');
 for(const [w,h] of [[1920,1080],[1280,720],[1600,1000],[2560,1080]]){
  const {scale,offsetX,offsetY}=fitDesignCanvas(w,h);
  assert.ok(offsetX>=0 && offsetY>=0);
  assert.equal(DESIGN_CANVAS.width*scale+2*offsetX,w);
  assert.equal(DESIGN_CANVAS.height*scale+2*offsetY,h);
 }
});
