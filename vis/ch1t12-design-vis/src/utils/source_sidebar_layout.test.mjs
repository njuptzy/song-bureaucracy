import test from 'node:test';
import assert from 'node:assert/strict';
import {sourceSidebarBounds,sourceSidebarStyle,sourceMainRight} from './source_sidebar_layout.js';
test('right panel shares artboard scale without shrinking the whole canvas',()=>{
 const open=sourceSidebarStyle(1920,1080,false),closed=sourceSidebarStyle(1920,1080,true);
 assert.equal(open.transform,closed.transform);
 assert.equal(open.top,'64px'); assert.equal(open.height,'960px');
 assert.equal(open.left,'1430px'); assert.equal(closed.left,'1810px');
 assert.ok(sourceMainRight(true)<sourceSidebarBounds(false).x);
 assert.equal(sourceSidebarBounds(true).width,20);
 assert.equal(sourceSidebarBounds(true).x-sourceMainRight(false),4);
});
test('letterboxed canvas keeps right panel aligned with artwork',()=>{
 const style=sourceSidebarStyle(1920,1400,false);
 assert.equal(style.top,'224px');assert.equal(style.transform,'scale(1)');
 const evolution=sourceSidebarBounds(false,true);
 assert.equal(evolution.x,1401);assert.equal(evolution.y,133);
});
