import test from 'node:test';
import assert from 'node:assert/strict';
import {sourceSidebarBounds,sourceMainRight, SOURCE_SIDEBAR_DEFAULT_WIDTH, clampSourceSidebarWidth} from '../../src/layout/source_sidebar_layout.js';
test('native SVG viewport stays within artboard and reserves only its own width',()=>{
 const open=sourceSidebarBounds(false),closed=sourceSidebarBounds(true);
 assert.equal(open.y,64);assert.equal(open.height,960);
 assert.equal(open.width,SOURCE_SIDEBAR_DEFAULT_WIDTH);assert.equal(closed.x,1810);
 assert.equal(open.x+open.width,closed.x+closed.width);
 assert.equal(closed.width,20);assert.equal(closed.height,64);
 assert.equal(closed.y+closed.height/2,open.y+open.height/2);assert.equal(closed.x-sourceMainRight(false),4);
 assert.ok(sourceMainRight(true)<open.x);
});
test('evolution slot occupies its native evidence region',()=>{
 const bounds=sourceSidebarBounds(false,true);
 assert.equal(bounds.x,1908-SOURCE_SIDEBAR_DEFAULT_WIDTH);assert.equal(bounds.y,133);
 assert.equal(bounds.width,SOURCE_SIDEBAR_DEFAULT_WIDTH);assert.equal(bounds.y+bounds.height,1024);
});

test('resizing moves the main boundary while keeping the sidebar right edge fixed',()=>{
 for(const width of [268,307.89,450,600]) {
  const box=sourceSidebarBounds(false,false,width);
  assert.equal(box.width,width);assert.equal(box.x+box.width,1830);
  assert.equal(sourceMainRight(true,width),box.x-18);
  assert.deepEqual(sourceSidebarBounds(true,false,width),sourceSidebarBounds(true));
 }
 assert.equal(clampSourceSidebarWidth(NaN),SOURCE_SIDEBAR_DEFAULT_WIDTH);
 assert.equal(clampSourceSidebarWidth(-100),268);
 assert.equal(clampSourceSidebarWidth(9999),600);
});
