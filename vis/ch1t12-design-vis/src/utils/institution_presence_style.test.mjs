import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { buildMomentSnapshot } from './snapshot.js';

const source = readFileSync(new URL('../components/DesignTemplateCanvas.vue', import.meta.url), 'utf8');
const styleFunction = source.match(/function stylePossibleInstitutionNode\([^]*?\n\}/)[0];

function element() {
  const classes = new Set();
  return { dataset: {}, classList: {
    toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); },
    contains(name) { return classes.has(name); },
  } };
}

test('宋初虚线机构在 exact 见存时转实线，回查旧年及全貌时样式同步更新', () => {
  const data = {
    entities: [{ id: 1, title: '某院', type: '机构' }],
    timepoints: { 1: [
      { id: 10, time: '宋初', time_type: 'bounded', year_start: 960, year_end: 960,
        event: '沿置', event_type: 'record', lifecycle_effect: 'preserve', succ_id: 11 },
      { id: 11, time: '某年六月', time_type: 'exact', year_start: 980, year_end: 980, month: 6,
        event: '定编制', event_type: 'staffing_change', lifecycle_effect: 'preserve', prev_id: 10, succ_id: 12 },
      { id: 12, time: '某年号初', time_type: 'bounded', year_start: 990, year_end: 992,
        event: '仍掌旧职', event_type: 'record', lifecycle_effect: 'preserve', prev_id: 11 },
    ] },
    hierarchyEdges: [], staffEdges: [], evolutionEdges: [], collectiveInstanceEdges: [],
  };
  const node = element();
  const outlines = [element(), element()];
  const label = { parentElement: { querySelectorAll: () => outlines } };
  const currentSnapshot = { value: null };
  const context = vm.createContext({ currentSnapshot });
  vm.runInContext(styleFunction, context);
  const apply = moment => {
    currentSnapshot.value = moment == null ? null : buildMomentSnapshot(data, moment);
    context.stylePossibleInstitutionNode(node, 1, label);
  };
  const assertDashed = expected => {
    assert.equal(node.classList.contains('is-possible-entity'), expected);
    for (const outline of outlines) assert.equal(outline.classList.contains('possible-existence-outline'), expected);
    assert.equal(node.dataset.existence, expected ? 'possible' : undefined);
  };
  apply(960);
  assertDashed(true);
  apply(980.2); // 六月明确记载生效前。
  assertDashed(true);
  apply(980.8);
  assertDashed(false);
  apply(991); // 后续模糊记载不将已确认的存续降级。
  assertDashed(false);
  apply(970); // 同一节点回查旧年应恢复虚线。
  assertDashed(true);
  apply(null); // 历史全貌不残留年份截面的虚线。
  assertDashed(false);
});
