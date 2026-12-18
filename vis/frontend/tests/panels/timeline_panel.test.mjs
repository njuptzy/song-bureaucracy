import { createLeftPanelGeometry } from "../../src/panels/left_panel.js";
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSectionSizes, clampSectionBoundary } from "../../src/layout/panel_layout.js";
import { timelineSpareHeight, renderEntityTimelineContent } from "../../src/panels/timeline_panel.js";
import { groupTimelineRecords } from "../../src/domain/timeline.js";

test('时间线只折叠同一事件或同一出处和纪年的静态记载，保留原记录顺序', () => {
  const point = (id, extra = {}) => ({id, item:{event_type:'record', lifecycle_effect:'attest', ...extra}});
  const ref = {dict_entry_id:3, quotation:'甲辖乙丙。'};
  const events = [point(1, {event_id:7}), point(2, {event_id:8}), point(3, {event_id:7}),
    point(4, {event_id:7, inheritedFrom:{collectiveId:3}}), point(5), point(6), point(7),
    point(8, {raw_time:'宋初'}), point(9, {lifecycle_effect:'activate'}), point(10), point(11)];
  const citations = {T5:[ref], T6:[{...ref,dict_entry_id:4}], T7:[ref], T8:[ref], T9:[ref]};
  const groups = groupTimelineRecords(events, citations);
  assert.deepEqual(groups.map(group => group.map(ev => ev.id)), [[1,3],[2],[4],[5,7],[6],[8],[9],[10],[11]]);
  assert.deepEqual(groupTimelineRecords(events.slice(4)).flat(), events.slice(4));
});

test('同次事件只显示一组，定位、编辑和引文跳转仍各自使用原时间点', () => {
  const node = tag => ({
    tag, children:[], listeners:{}, dataset:{}, style:{}, isConnected:true, setAttribute() {},
    appendChild(child) { this.children.push(child); },
    addEventListener(type, fn) { this.listeners[type] = fn; },
  });
  const mount = {...node('main'), ownerDocument:{createElement:node, createTextNode:text => ({text})}};
  const events = [1,2].map(id => ({id, year:1000, item:{id, event_id:5, event:'甲辖乙丙'}}));
  const actions = [];
  const render = focused => renderEntityTimelineContent({
    mount, bounds:{}, entity:{id:4}, events, selectedRange:[960,1279], focused,
    editor:{onStart:ev => actions.push(['edit', ev.id])},
    onEventActivate:(ev, year) => actions.push(['show', ev.id, year]),
  }).scroll.children[0];
  const list = render(null);
  assert.equal(list.children.length, 1);
  const details = list.children[0].children.find(node => node.tag === 'details');
  assert.equal(details.open, false);
  details.open = true;
  details.listeners.toggle();
  const pointer = {stopPropagation() {}};
  details.children[1].listeners.click(pointer);
  details.children[2].children.find(node => node.tag === 'button').listeners.click(pointer);
  assert.deepEqual(actions, [['show',1,1000], ['edit',2]]);
  assert.equal(render({ids:[2]}).children[0].children.find(node => node.tag === 'details').open, true);
});
test('自动模式：折叠释放空间先可供时间线使用，短列表仍让出全部空白', () => {
  assert.equal(timelineSpareHeight(300, 120), 180);
  assert.equal(timelineSpareHeight(500, 120), 380);
  assert.equal(timelineSpareHeight(500, 800), 0);
});
test('保存的尺寸校验无效输入且保留默认自动状态和手动零偏移', () => {
  assert.deepEqual(normalizeSectionSizes(null), {category:0, filter:0, detail:null});
  assert.deepEqual(normalizeSectionSizes({category:NaN, filter:'100', detail:0}), {category:0, filter:0, detail:0});
  const saved = {category:-20, filter:45, detail:350};
  assert.deepEqual(normalizeSectionSizes(JSON.parse(JSON.stringify(saved))), saved);
});
test('拖动限制在相邻面板最小高度内，不允许跨越', () => {
  assert.equal(clampSectionBoundary(-10, 100, 300), 100);
  assert.equal(clampSectionBoundary(500, 100, 300), 300);
  assert.equal(clampSectionBoundary(220, 100, 300), 220);
  assert.equal(clampSectionBoundary(200, 300, 100), null);
  assert.equal(clampSectionBoundary(NaN, 100, 300), null);
});
test('折叠时拖动后重新展开，分界重新受最小高度约束', () => {
  const state = {
    leftColumnExtra: -80, timelineUnusedHeight: 0, leftColumnCollapsed: false,
    entitySearchListOpen: false, categoryPanelCollapsed: true, settingsPanelCollapsed: true,
    timelinePanelCollapsed: false, detailPanelCollapsed: false,
    leftSectionSizes: { category: 100, filter: -150, detail: -250 },
  };
  const geometry = createLeftPanelGeometry({ state, viewMode: { value: 'hierarchy' },
    headerLayout: () => ({ compact: true, contentShift: -68 }), timelineAbsent: () => false });
  for (const collapsed of [true, false]) {
    state.categoryPanelCollapsed = collapsed; state.settingsPanelCollapsed = collapsed;
    const timeline = geometry.stripTitleY();
    const detail = 459.6 + geometry.detailPanelShift();
    assert.ok(detail - timeline >= 80 - 1e-6);
    assert.ok(detail <= 904);
    if (!collapsed) {
      assert.ok(timeline - geometry.settingsHeadingY() >= 121.6 - 1e-6);
    }
  }
});
