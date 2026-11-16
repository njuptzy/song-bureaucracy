import test from 'node:test';
import assert from 'node:assert/strict';
import { collectiveDictionaryTitles } from '../../src/domain/collective_dictionary.js';
import { entityOriginalSections } from '../../src/domain/dictionary_entry.js';
test('北作坊只取明确所属统称，不混入相似名或其他实例',()=>{
  const data={entities:[{id:1,title:'南、北作坊'},{id:2,title:'东、西作坊'}],collectiveInstanceEdges:[{collective:1,instance:3},{collective:1,instance:3},{collective:2,instance:4}]};
  assert.deepEqual(collectiveDictionaryTitles(data,3),['南、北作坊']);
});
test('合写条开头未重复北作坊名称仍完整显示隶属句和独立页码',()=>{
  const entry={title:'南、北作坊',page:'404',text:'职局名。并在开封兴国坊。先后隶三司、提举在京诸司库务司。'};
  const blocks=entityOriginalSections({via:{title:'作坊'},sourceEntries:[{title:'作坊',page:'403',text:'分作坊为南作坊、北作坊。'}],collectiveEntries:[entry]},'北作坊');
  assert.ok(blocks.some(b=>b.text===entry.text));
  assert.ok(blocks.some(b=>b.source&&b.text.includes('第404页')&&b.text.includes('南、北作坊')));
});
test('已是主来源的统称条不重复追加',()=>{
  const entry={title:'南、北作坊',page:404,text:'先后隶三司。'};
  assert.equal(entityOriginalSections({entry,collectiveEntries:[entry]},'南、北作坊').filter(b=>b.text===entry.text).length,1);
});
