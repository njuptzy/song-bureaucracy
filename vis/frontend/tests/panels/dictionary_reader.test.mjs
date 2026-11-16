import test from 'node:test';
import assert from 'node:assert/strict';
import { createDictionaryReader } from '../../src/panels/dictionary_reader.js';
test('concurrent references reuse a read request and disposal prevents late UI publication', async () => {
 let complete,requests=0,updates=0;
 const reader=createDictionaryReader({getData:()=>({}),onEntryLoaded:()=>updates++,fetchEntry:()=>{
  requests++;return new Promise(resolve=>complete=resolve);
 }});
 const a=reader.referencedDictionaryEntry('甲'),b=reader.referencedDictionaryEntry('甲');
 assert.equal(a,b);assert.equal(requests,1);assert.equal(a.status,'loading');
 reader.dispose();complete({ok:true,json:async()=>({title:'甲',text:'原文'})});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(a.status,'loaded');assert.equal(a.entry.text,'原文');assert.equal(updates,0);
});
