/**
 * 画布核心数据状态封装：连接实体/关系索引构建、年份截面快照缓存与同年分月阶段切片。
 */
import { computed } from 'vue';
import { buildDataIndexes } from '../domain/data_indexes.js';
import { createYearSnapshotCache } from '../domain/snapshot_cache.js';
import { buildMomentSnapshot } from '../domain/snapshot.js';
import { intraYearStages } from '../domain/intra_year_stages.js';

/** Owns data indexes and bounded snapshot/stage caches for one canvas. */
export function createCanvasData({getData,selection,getObservedId,yearMin}) {
  let index=buildDataIndexes(getData());
  const years=createYearSnapshotCache();
  const stages=new Map();
  function rebuild(data) {index=buildDataIndexes(data);}
  function yearSnapshot(year) {return years.get(getData(),year);}
  function singleSelectedYear() {
    return selection.active.value && selection.range.value[0]===selection.range.value[1]
      ? selection.range.value[0] : null;
  }
  function activeIntraYearMoment() {
    const moment=selection.moment.value;
    return moment!=null && Math.floor(moment)===singleSelectedYear() ? moment : null;
  }
  const currentSnapshot=computed(()=>{
    if (!selection.active.value) return null;
    const moment=activeIntraYearMoment();
    return moment!=null ? buildMomentSnapshot(getData(),moment) : yearSnapshot(selection.range.value[0]);
  });
  function intraYearStagesFor(year) {
    const anchor=index.entityMap.get(getObservedId());
    if (!anchor || anchor.type!=='机构') return [];
    const key=`${year}:${anchor.id}`;
    if (!stages.has(key)) {
      stages.set(key,intraYearStages(getData(),year,anchor.id));
      if (stages.size>64) stages.delete(stages.keys().next().value);
    }
    return stages.get(key);
  }
  function currentIntraYearStages() {
    const year=singleSelectedYear();
    return year==null || selection.mode.value!=='hierarchy' ? [] : intraYearStagesFor(year);
  }
  function currentCanvasYear() {
    return Number.isFinite(Number(selection.range.value[0])) ? Math.round(Number(selection.range.value[0])) : yearMin;
  }
  function invalidate(data) {
    stages.clear();
    const affectedYears=data?.revisionPreview?.affectedYears || [];
    if (!data?.revisionPreview) years.clear();
    else if (affectedYears.length) years.invalidateFrom(Math.min(...affectedYears));
  }
  return {get index(){return index;},rebuild,invalidate,currentSnapshot,yearSnapshot,
    singleSelectedYear,activeIntraYearMoment,intraYearStagesFor,currentIntraYearStages,currentCanvasYear};
}
