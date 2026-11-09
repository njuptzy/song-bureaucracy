import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const canvas = readFileSync(new URL('../components/DesignTemplateCanvas.vue', import.meta.url), 'utf8');
const app = readFileSync(new URL('../App.vue', import.meta.url), 'utf8');
const entry = canvas.slice(canvas.indexOf('function enterEvolutionView('), canvas.indexOf('function evolutionSelectedYear('));
function enter(type, locked = false) {
  const state = {
    viewModeLocked: { value: locked }, viewMode: { value: 'composition' },
    evolutionEntryEntity: () => ({ id: 42, type }), evolutionEntryNotice: { value: '' },
    selectedId: { value: 1 }, sansiOn: { value: true }, sansiWarp: {},
    evolutionMode: { value: 'compare' }, evolutionEntityIds: { value: [1, 2] },
    selectedEvolutionItem: { value: { id: 9 } },
    setEvolutionEntryContext: (id, source) => { state.context = [id, source]; },
    enterSansiView: (id, source) => { state.institutionEntry = [id, source]; },
  };
  runInNewContext(entry + '\nenterEvolutionView();', state);
  return state;
}
test('官职从编制进入 timeline，保留焦点且清除机构沿革与旧事件选择', () => {
  const state = enter('官职');
  assert.equal(state.viewMode.value, 'evolution');
  assert.equal(state.selectedId.value, 42);
  assert.equal(state.sansiOn.value, false);
  assert.equal(state.selectedEvolutionItem.value, null);
  assert.deepEqual([...state.evolutionEntityIds.value], [42]);
  assert.deepEqual(state.context, [42, 'composition']);
  assert.equal(state.institutionEntry, undefined);
});
test('机构仍走沿革 iframe；锁定模式禁止官职切换', () => {
  assert.deepEqual(enter('机构').institutionEntry, [42, 'composition']);
  assert.equal(enter('官职', true).viewMode.value, 'composition');
});
test('timeline 换对象、返回层级及撤回同步地址，不保留旧机构参数', () => {
  let handler;
  const window = { location: { href: 'http://localhost/?view=sansi&entity=1&case=old&org=1' },
    history: { state: null, replaceState(_state, _title, url) { window.location.href = String(url); } } };
  const start = app.indexOf('watch(canvasState, (state, previous) =>');
  const end = app.indexOf('const sansiFocusIds', start);
  runInNewContext(app.slice(start, end), { watch: (_ref, callback) => { handler = callback; }, canvasState: {}, URL, window });
  handler({ viewMode: 'evolution', selectedId: 42, sansiView: false }, { viewMode: 'hierarchy' });
  assert.equal(window.location.href, 'http://localhost/?view=evolution&entity=42');
  handler({ viewMode: 'evolution', selectedId: 43 }, { viewMode: 'evolution' });
  assert.equal(new URL(window.location.href).searchParams.get('entity'), '43');
  handler({ viewMode: 'hierarchy', selectedId: 2 }, { viewMode: 'evolution' });
  assert.equal(new URL(window.location.href).searchParams.get('view'), 'hierarchy');
  handler({ viewMode: 'hierarchy', sansiView: true, sansiEntityId: 1 }, { viewMode: 'evolution' });
  assert.equal(window.location.href, 'http://localhost/?view=sansi&entity=1');
});
test('刷新官职深链恢复 timeline，机构不误入官职入口', () => {
  const start = app.indexOf('    if (!baseData.value && routeView === "evolution")');
  const end = app.indexOf('    baseData.value =', start);
  for (const type of ['官职', '机构']) {
    const canvasState = { value: { viewMode: 'hierarchy', selectedId: 42, sansiView: true } };
    runInNewContext(app.slice(start, end), { baseData: { value: null }, routeView: 'evolution', routeEntity: 42,
      canvasState, loaded: { entities: [{ id: 42, type }] } });
    assert.equal(canvasState.value.viewMode, type === '官职' ? 'evolution' : 'hierarchy');
    if (type === '官职') assert.equal(canvasState.value.sansiView, false);
  }
});
