import test from 'node:test';
import assert from 'node:assert/strict';
import { searchNavigationYear } from '../../src/domain/search_navigation.js';
const options = {minYear:960,maxYear:1279,timepoints:[{year_start:1003},{year_start:980},{year_start:986}],isVisible:year=>year===980};
test('搜索定位首次出现，不按输入顺序或当前年份排序',()=>assert.equal(searchNavigationYear({...options,isVisible:()=>true}),980));
test('过滤不存在的快照，不把罢废记载直接当可定位年份',()=>assert.equal(searchNavigationYear({...options,isVisible:year=>year>=1003}),1003));
test('空纪年和范围外年份不参与定位',()=>assert.equal(searchNavigationYear({...options,timepoints:[{year_start:null},{year_start:''},{year_start:900},{year_start:1050},{year_start:1000},{year_start:1300}],isVisible:()=>true}),1000));
test('没有可见历史快照时不捏造定位年份',()=>assert.equal(searchNavigationYear({...options,isVisible:()=>false}),null));
