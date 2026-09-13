import test from 'node:test';
import assert from 'node:assert/strict';
import { intervalIndex, buildRowIntervals } from './timeline_intervals.js';
const p=(id,y,effect='preserve',entity_id=1)=>({id,entity_id,year_start:y,year_end:y,lifecycle_effect:effect});
const index=ps=>intervalIndex(new Map(ps.map(p=>[String(p.id),p])));
const own=ps=>({records:ps.map(raw=>({key:`T${raw.id}`,kind:'timepoint',entityId:raw.entity_id,raw}))});
const relation=(id,y)=>({key:`R${id}`,kind:'relation',date:{start:y,end:y},raw:{relation_type:'上下级机构'},source:{id:1},target:{id:2}});
test('lifecycle closes on structural effect even if event belongs to duty lane; restore starts a separate segment',()=>{
 const ps=[p(1,960,'activate'),{...p(2,970),event_type:'establish'},p(3,980,'deactivate'),p(4,990,'activate'),p(5,1000,'deactivate')];
 assert.deepEqual(buildRowIntervals(own(ps),'evolution',index(ps)).map(s=>[s.start,s.end]),[[960,980],[990,1000]]);
});
test('isolated observations and unclosed starts do not become arbitrary Song-wide lives',()=>{
 for(const ps of [[p(1,960)],[p(1,960,'activate')]])assert.equal(buildRowIntervals(own(ps),'evolution',index(ps)).length,0);
});
test('unknown boundary blocks a fabricated continuous lifecycle',()=>{
 const ps=[p(1,960,'activate'),p(2,null,'deactivate'),p(3,1000,'deactivate')];
 assert.equal(buildRowIntervals(own(ps),'evolution',index(ps)).length,0);
});
test('relationship stops at endpoint termination and retains evidence',()=>{
 const s=buildRowIntervals({records:[relation(1,970)]},'affiliation',index([p(2,1000,'deactivate',2)]))[0];
 assert.deepEqual([s.start,s.end,s.review],[970,1000,'pending']);assert.deepEqual(s.evidenceKeys,['R1','T2']);
});
test('different relation endpoint dates remain undated; no manufactured interval',()=>{
 const r={...relation(1,970),date:{start:null,end:null}};
 assert.equal(buildRowIntervals({records:[r]},'affiliation',index([p(2,1000,'deactivate')])).length,0);
});
test('successive quota observations create separate candidate states',()=>{
 const rs=[relation(1,970),relation(2,980)].map(r=>({...r,raw:{relation_type:'编制隶属'}}));
 assert.deepEqual(buildRowIntervals({records:rs},'staff',index([p(3,1000,'deactivate')])).map(s=>[s.start,s.end]),[[970,980],[980,1000]]);
});
test('later other parent bounds relation; simultaneous parents remain point-only',()=>{
 const states=new Map([['上下级机构:2',[{start:980,parent:3,key:'R8'}]]]);
 assert.equal(buildRowIntervals({records:[relation(1,970)]},'affiliation',index([]),states)[0].end,980);
 states.get('上下级机构:2')[0].start=970;
 assert.equal(buildRowIntervals({records:[relation(1,970)]},'affiliation',index([p(2,1000,'deactivate')]),states).length,0);
});
test('duty transfers are events, and inactive endpoints cannot restart affiliation',()=>{
 assert.equal(buildRowIntervals({records:[relation(1,970)]},'duty',index([p(2,1000,'deactivate')])).length,0);
 assert.equal(buildRowIntervals({records:[relation(1,970)]},'affiliation',index([p(2,960,'deactivate'),p(3,1000,'deactivate')])).length,0);
});
