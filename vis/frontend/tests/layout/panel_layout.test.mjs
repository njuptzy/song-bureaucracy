import test from "node:test";
import assert from "node:assert/strict";
import { DESIGN_CANVAS, DESIGN_VIEW_BOX, fitDesignCanvas, focusIdsFromCanvas, focusRelationScope, uniqueFocusRelationGroups, sourceSidebarBounds, sourceMainRight, SOURCE_SIDEBAR_DEFAULT_WIDTH, SOURCE_SIDEBAR_MAX_WIDTH, clampSourceSidebarWidth } from "../../src/layout/panel_layout.js";

// ── design_canvas ──
await (async () => {
  test('all views fit the same artboard without stretching or cropping',()=>{
   assert.equal(DESIGN_VIEW_BOX,'0 0 1920 1080');
   for(const [w,h] of [[1920,1080],[1280,720],[1600,1000],[2560,1080]]){
    const {scale,offsetX,offsetY}=fitDesignCanvas(w,h);
    assert.ok(offsetX>=0 && offsetY>=0);
    assert.equal(DESIGN_CANVAS.width*scale+2*offsetX,w);
    assert.equal(DESIGN_CANVAS.height*scale+2*offsetY,h);
   }
  });
})();

// ── multi_focus_panels ──
await (async () => {
  test('explicit cleared focus does not fall back to the retained details entity', () => {
    assert.deepEqual(focusIdsFromCanvas({ institutionEvolutionView: true, selectedId: 9, evolutionViewState: { focusIds: [] } }), []);
    assert.equal(focusIdsFromCanvas({ institutionEvolutionView: false, evolutionViewState: { focusIds: [9] } }), null);
    assert.equal(focusIdsFromCanvas({ institutionEvolutionView: true, evolutionViewState: {} }), null);
    assert.deepEqual(focusIdsFromCanvas({ institutionEvolutionView: true, evolutionViewState: { focusIds: [2, '2', 3, -1, NaN] } }), [2, 3]);
  });

  test('internal and external links classify by both endpoint identities, not titles', () => {
    assert.equal(focusRelationScope({ sourceId: 2, targetId: 3 }, [2, 3]), 'internal');
    assert.equal(focusRelationScope({ sourceId: 2, targetId: 4 }, [2, 3]), 'external');
    assert.equal(focusRelationScope({ sourceId: 2, targetId: null }, [2, 3]), 'unknown');
  });

  test('selected endpoint copies are deduplicated while distinct relationship evidence remains', () => {
    const rows = [{ id: 10, sourceId: 2, targetId: 3 }, { id: 11, sourceId: 2, targetId: 3 }];
    const input = [{ id: 2, rows }, { id: 3, rows: [{ ...rows[0], id: '10' }] }];
    const result = uniqueFocusRelationGroups(input, [2, 3]);
    assert.deepEqual(result.map(g => g.rows.map(r => r.id)), [[10, 11], []]);
    assert.equal(result[0].rows[0].focusScope, 'internal');
    assert.equal(input[0].rows[0].focusScope, undefined);
  });
})();

// ── source_sidebar_layout ──
await (async () => {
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
   for(const width of [268,307.89,450,600,SOURCE_SIDEBAR_MAX_WIDTH]) {
    const box=sourceSidebarBounds(false,false,width);
    assert.equal(box.width,width);assert.equal(box.x+box.width,1830);
    assert.equal(sourceMainRight(true,width),box.x-18);
    assert.deepEqual(sourceSidebarBounds(true,false,width),sourceSidebarBounds(true));
   }
   assert.equal(clampSourceSidebarWidth(NaN),SOURCE_SIDEBAR_DEFAULT_WIDTH);
   assert.equal(clampSourceSidebarWidth(-100),268);
   assert.equal(clampSourceSidebarWidth(9999),SOURCE_SIDEBAR_MAX_WIDTH);
  });
})();
