import test from 'node:test';
import assert from 'node:assert/strict';
test('unconfigured institutions reuse normalized start labels and satisfy staff config contract', async () => {
  const oldFetch=globalThis.fetch, oldLocation=globalThis.location;
  globalThis.location={search:'?entity=1'};
  globalThis.fetch=async()=>({ok:true,json:async()=>({data:{meta:{case:{rootIds:[1],start:960,end:1200}},orgs:[{id:1,title:'测试寺',events:[{moment:960,time:'宋前期'},{moment:960,time:'宋初（旧制）'},{moment:1082,time:'元丰新制'}]}]},entries:{}})});
  try {
    const {default:c}=await import('./config.js?generic-fixture');
    assert.deepEqual(c.root,['测试寺']);assert.equal(c.startPattern.test('宋前期'),true);
    assert.equal(c.startPattern.test('宋初（旧制）'),true);assert.equal(c.startPattern.test('元丰新制'),false);
    assert.deepEqual(c.staffStrips[0].groups,[]);assert.equal(c.endNote.text,'展示范围止');
  } finally {globalThis.fetch=oldFetch;if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation;}
});
test('entity entry loads that root and its evidence without a pre-generated case', async()=>{
  const oldFetch=globalThis.fetch, oldLocation=globalThis.location;
  const data={meta:{case:{rootIds:[42],start:960,end:1120}},orgs:[{id:42,title:'测试监',events:[]}]};
  let requested;
  globalThis.location={search:'?entity=42&case=sansi'};
  globalThis.fetch=async url=>{requested=url;return {ok:true,json:async()=>({data,entries:{测试监:[]}})}};
  try {
    const {default:c}=await import('./config.js?entity-fixture');
    assert.equal(requested,'/api/institution-evolution/42');assert.equal(c.rootLabel,'测试监');
    assert.equal(c.inlineData,data);assert.deepEqual(c.range,[960,1120]);
  } finally {globalThis.fetch=oldFetch;if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation;}
});
test('entity mismatch is rejected rather than displaying a different institution', async()=>{
 const oldFetch=globalThis.fetch,oldLocation=globalThis.location;
 globalThis.location={search:'?entity=42'};
 globalThis.fetch=async()=>({ok:true,json:async()=>({data:{meta:{case:{rootIds:[43]}}}})});
 try {await assert.rejects(import('./config.js?wrong-entity-fixture'),/不一致/);}
 finally {globalThis.fetch=oldFetch;if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation;}
});

test('三司等机构与其他机构一样按通用规则出图，不再叠加专属配置', async()=>{
 const oldFetch=globalThis.fetch,oldLocation=globalThis.location;
 const requests=[];
 globalThis.fetch=async url=>{requests.push(url);const id=Number(url.split('/').at(-1));
   return {ok:true,json:async()=>({data:{meta:{case:{rootIds:[id],start:960,end:1250}},
     orgs:[{id,title:id===406?'三司':'太府寺',events:[]}]},entries:{}})};};
 try {
   for(const id of [608, 406]) {
     globalThis.location={search:`?entity=${id}`};
     const {default:c}=await import(`./config.js?live-known-${id}`);
     assert.equal(c.inlineData.meta.case.rootIds[0],id);
     assert.deepEqual(c.range,[960,1250]);
     assert.equal(c.endNote.text,'展示范围止');
     assert.equal(c.primary,undefined);assert.equal(c.hasConfiguredPhases,false);
   }
   assert.deepEqual(requests,['/api/institution-evolution/608','/api/institution-evolution/406']);
 } finally {globalThis.fetch=oldFetch;if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation;}
});

test('没有机构 ID 时不再回退到三司案例', async()=>{
 const oldLocation=globalThis.location;
 globalThis.location={search:'?case=sansi'};
 try {await assert.rejects(import('./config.js?no-entity'),/缺少机构 ID/);}
 finally {if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation;}
});

test('根机构明确改名链保持所有名称，用户选中的机构仍是入口根',async()=>{
 const oldFetch=globalThis.fetch,oldLocation=globalThis.location;
 globalThis.location={search:'?entity=42'};
 globalThis.fetch=async()=>({ok:true,json:async()=>({data:{meta:{case:{rootIds:[42],rootIdentityIds:[43,42,44],start:1000,end:1150}},
   orgs:[{id:42,title:'都堂',events:[]},{id:43,title:'公相厅',events:[]},{id:44,title:'都厅',events:[]}]},entries:{}})});
 try {const {default:c}=await import('./config.js?root-identities');
   assert.deepEqual(c.root,['都堂','公相厅','都厅']);assert.equal(c.rootLabel,'都堂');
   assert.deepEqual(c.bands[0].lanes,c.root);
 }finally{globalThis.fetch=oldFetch;if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation;}
});
