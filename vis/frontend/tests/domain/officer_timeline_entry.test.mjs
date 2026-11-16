import { createCanvasNavigation } from '../../src/app/canvas_navigation.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const canvas = readFileSync(new URL('../../src/components/BureaucracyCanvas.vue', import.meta.url), 'utf8');
import { replaceCanvasRoute } from '../../src/state/route.js';
import { resolveInitialEvolutionState } from '../../src/app/use_application_data.js';
function enter(type, locked = false) {
  const state = {
    viewModeLocked: { value: locked }, viewMode: { value: 'composition' },
    evolutionEntryEntity: () => ({ id: 42, type }), evolutionEntryNotice: { value: '' },
    selectedId: { value: 1 }, institutionEvolutionOn: { value: true }, evolutionWarp: {}, evolutionHost: { state: { warp: {} } },
    enterInstitutionEvolutionView: (id, source) => { state.institutionEntry = [id, source]; },
  };
  createCanvasNavigation({selection:state,evolution:state,hierarchy:{},composition:{},
    institutionEvolution:{institutionEvolutionOn:state.institutionEvolutionOn,state:state.evolutionHost.state},
    evolutionEntryEntity:state.evolutionEntryEntity,
    enterInstitutionEvolutionView:state.enterInstitutionEvolutionView}).enterEvolutionView();
  return state;
}
test('官职入口不再切入已取消的四层演变页，保留焦点、关闭机构沿革并给出提示', () => {
  const state = enter('官职');
  assert.equal(state.viewMode.value, 'composition');
  assert.equal(state.selectedId.value, 42);
  assert.equal(state.institutionEvolutionOn.value, false);
  assert.match(state.evolutionEntryNotice.value, /官职独立演变页已移除/);
  assert.equal(state.institutionEntry, undefined);
});
test('机构仍走沿革 iframe；锁定模式禁止官职切换', () => {
  assert.deepEqual(enter('机构').institutionEntry, [42, 'composition']);
  const locked = enter('官职', true);
  assert.equal(locked.viewMode.value, 'composition');
  assert.equal(locked.selectedId.value, 1);
  assert.equal(locked.evolutionEntryNotice.value, '');
});
test('timeline 换对象、返回层级及撤回同步地址，不保留旧机构参数', () => {
  const window = { location: { href: 'http://localhost/?view=institution-evolution&entity=1&case=old&org=1' },
    history: { state: null, replaceState(_state, _title, url) { window.location.href = String(url); } } };
  const handler = state => replaceCanvasRoute({
    view: state.institutionEvolutionView ? 'institution-evolution' : state.viewMode,
    entityId: state.institutionEvolutionView ? state.institutionEvolutionEntityId : state.selectedId,
  }, window);
  handler({ viewMode: 'evolution', selectedId: 42, institutionEvolutionView: false }, { viewMode: 'hierarchy' });
  assert.equal(window.location.href, 'http://localhost/?view=evolution&entity=42');
  handler({ viewMode: 'evolution', selectedId: 43 }, { viewMode: 'evolution' });
  assert.equal(new URL(window.location.href).searchParams.get('entity'), '43');
  handler({ viewMode: 'hierarchy', selectedId: 2 }, { viewMode: 'evolution' });
  assert.equal(new URL(window.location.href).searchParams.get('view'), 'hierarchy');
  handler({ viewMode: 'hierarchy', institutionEvolutionView: true, institutionEvolutionEntityId: 1 }, { viewMode: 'evolution' });
  assert.equal(window.location.href, 'http://localhost/?view=institution-evolution&entity=1');
});
test('旧官职深链回退到层级并保留选中实体，机构沿革不受影响', () => {
  for (const type of ['官职', '机构']) {
    const original = { viewMode: 'hierarchy', selectedId: 42, institutionEvolutionView: true };
    const state = resolveInitialEvolutionState(original, {view: 'evolution', entityId: 42}, [{id:42,type}]);
    assert.equal(state.viewMode, 'hierarchy');
    if (type === '官职') {
      assert.equal(state.institutionEvolutionView, false);
      assert.equal(state.selectedId, 42);
    } else assert.equal(state, original);
  }
});
