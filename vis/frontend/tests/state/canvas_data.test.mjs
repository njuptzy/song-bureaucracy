import test from 'node:test';
import assert from 'node:assert/strict';
import { ref, shallowReactive, toRaw } from 'vue';
import { createCanvasData } from '../../src/state/canvas_data.js';
import { inheritNavigationDataIdentity } from '../../src/state/navigation_data_identity.js';
import { applyRevisionPreview } from '../../src/domain/revision_patch.js';

test('数据模型在post watcher之前读取新草稿，并复用证据补载快照',()=>{
  const data={entities:[1,2,3].map(id=>({id,title:`机构${id}`,type:'机构'})),
    timepoints:Object.fromEntries([1,2,3].map(id=>[id,[{id:id*10,time:'960年',year_start:960,year_end:960,time_type:'exact',event:'设置',lifecycle_effect:'activate'}]])),
    hierarchyEdges:[{id:1,parent:1,child:2,periods:[{start:960,end:960,time_type:'exact'}],states:[{id:1,subject_timepoint_id:10,object_timepoint_id:20}]}],staffEdges:[],evolutionEdges:[]};
  const props=shallowReactive({data});
  const model=createCanvasData({getData:()=>toRaw(props.data),yearMin:960,getObservedId:()=>1,
    selection:{active:ref(true),range:ref([960,960]),moment:ref(null),mode:ref('hierarchy')}});
  const original=model.currentSnapshot.value;
  props.data=applyRevisionPreview(data,{patch:{relationships:{upsert:[{id:1,subject_id:30,object_id:20,relation_type:'上下级机构'}],delete:[]}}});
  const draft=model.currentSnapshot.value;
  assert.equal(draft.hierarchyEdges[0].parent,3);assert.notEqual(draft,original);
  props.data=inheritNavigationDataIdentity(props.data,{...props.data,detailUpdateEntityId:2});
  model.rebuild(props.data);
  assert.equal(model.currentSnapshot.value,draft);
  props.data=data;assert.equal(model.currentSnapshot.value.hierarchyEdges[0].parent,1);
});
