import test from 'node:test';
import assert from 'node:assert/strict';
import { settingsControlState } from '../../src/panels/settings_controls.js';
import { viewTabPresentation } from '../../src/panels/header_controls.js';
test('reduced motion disables animation only, retaining independent collapse and virtual flags', () => {
  const state={collapse:true,animation:true,virtual:false,reducedMotion:true};
  assert.equal(settingsControlState('animation',state).disabled,true);
  assert.equal(settingsControlState('animation',state).enabled,false);
  assert.equal(settingsControlState('collapse',state).enabled,true);
  assert.equal(settingsControlState('virtual',state).disabled,false);
  assert.match(settingsControlState('animation',state).aria,/系统/);
});
test('institution evolution is presented as evolution and hierarchy return includes the actual target', () => {
  const state={mode:'hierarchy',institutionEvolutionActive:true,locked:false,evolutionTip:'在1082年层级图中定位「测试机构」'};
  assert.equal(viewTabPresentation('evolution',state).active,true);
  assert.equal(viewTabPresentation('hierarchy',state).active,false);
  assert.equal(viewTabPresentation('hierarchy',state).canActivate,true);
  assert.equal(viewTabPresentation('hierarchy',state).aria,state.evolutionTip);
});
test('locked views cannot navigate and officer selection disables evolution tab while retaining return year', () => {
  for(const mode of ['hierarchy','composition','evolution']) assert.equal(viewTabPresentation(mode,{mode:'hierarchy',locked:true}).canActivate,false);
  assert.equal(viewTabPresentation('hierarchy',{mode:'evolution',returnYear:1080}).label,'返回层级（1080年）');
  assert.match(viewTabPresentation('composition',{mode:'hierarchy',compositionTitle:'测试机构'}).aria,/测试机构/);
  const officialTab = viewTabPresentation('evolution', { mode: 'hierarchy', institutionEvolutionActive: false, officialSelected: true });
  assert.equal(officialTab.canActivate, false);
  assert.equal(officialTab.disabled, true);
  assert.match(officialTab.aria, /官职独立演变页已移除/);
  assert.equal(viewTabPresentation('evolution', { mode: 'hierarchy', institutionEvolutionActive: false, officialSelected: false }).canActivate, true);
});
