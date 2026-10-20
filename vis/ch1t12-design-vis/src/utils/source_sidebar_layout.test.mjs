import test from 'node:test';
import assert from 'node:assert/strict';
import {sourceSidebarBounds,sourceMainRight} from './source_sidebar_layout.js';
test('native SVG viewport stays within artboard and reserves only its own width',()=>{
 const open=sourceSidebarBounds(false),closed=sourceSidebarBounds(true);
 assert.equal(open.y,64);assert.equal(open.height,960);
 assert.equal(open.x,1430);assert.equal(closed.x,1810);
 assert.equal(open.x+open.width,closed.x+closed.width);
 assert.equal(closed.width,20);assert.equal(closed.height,64);
 assert.equal(closed.y+closed.height/2,open.y+open.height/2);assert.equal(closed.x-sourceMainRight(false),4);
 assert.ok(sourceMainRight(true)<open.x);
});
test('evolution slot occupies its native evidence region',()=>{
 const bounds=sourceSidebarBounds(false,true);
 assert.equal(bounds.x,1401);assert.equal(bounds.y,133);
 assert.equal(bounds.width,507);assert.equal(bounds.y+bounds.height,1024);
});
