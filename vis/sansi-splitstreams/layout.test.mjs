import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildModel } from './model.mjs';
import { layoutColumns, bandPath } from './layout.mjs';
const source = JSON.parse(fs.readFileSync(new URL('./source.json',import.meta.url)));

for (const scope of ['core','all']) test(`${scope}：每个真实截面的子机构位于父带内，同级不重叠`,()=>{
  const layout=layoutColumns(buildModel(source,{scope}));
  assert.ok(Number.isFinite(layout.width)&&Number.isFinite(layout.height));
  for(const column of layout.columns){
    const siblings=new Map();
    for(const n of column.nodes){
      assert.ok(n.height>=32);
      if(column.byId.has(n.parentId)){
        const p=column.byId.get(n.parentId);
        assert.ok(n.y>=p.y+p.header,`${n.title}侵占父级标题`);
        assert.ok(n.y+n.height<=p.y+p.height,`${n.title}超出父带`);
      }
      if(!siblings.has(n.parentId))siblings.set(n.parentId,[]);
      siblings.get(n.parentId).push(n);
    }
    for(const nodes of siblings.values()){
      nodes.sort((a,b)=>a.y-b.y);
      for(let i=1;i<nodes.length;i++)assert.ok(nodes[i].y>=nodes[i-1].y+nodes[i-1].height+5);
    }
  }
});
test('连接几何保持有限，根改名不生成身份断档',()=>{
  const model=buildModel(source),layout=layoutColumns(model);
  for(let i=0;i<layout.columns.length-1;i++){
    const a=layout.columns[i],b=layout.columns[i+1];
    const rootA=a.byId.get(406),rootB=b.byId.get(406);
    if(!b.isAfterEnd)assert.ok(rootA&&rootB);
    for(const n of a.nodes){const target=b.byId.get(n.id);if(!target)continue;
      assert.doesNotMatch(bandPath(a.x,n.y,n.height,b.x,target.y,target.height),/NaN|Infinity/);
    }
  }
});
