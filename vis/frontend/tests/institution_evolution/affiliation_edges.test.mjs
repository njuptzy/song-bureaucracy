import assert from "node:assert/strict";
import test from "node:test";
import { prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";

function buildCase(ids,t,names,reverse,explicit=false) {
  const [old,office,bureau,newOrg] = ids;
  const item = (id,intervals) => ({id,title:names[ids.indexOf(id)],scopeRole:id===office?"root":"related",intervals});
  const orgs = [
    item(old,[{start:t-5,end:t,parents:[]}]),
    item(office,[
      {start:t,end:t+0.02,parents:[],startAttested:true,endTemporalStatus:explicit?"exact":"unattested"},
      {start:t+0.02,end:t+2,parents:[bureau],endAttested:true},
    ]),
    item(bureau,[{start:t+0.02,end:t+1.98,parents:[],startAttested:true}]),
    item(newOrg,[{start:t+2,end:t+6,parents:[]}])
  ];
  const links = [
    {id:60,source:old,target:office,moment:t,kind:"reorganize",subtypeCode:3},
    {id:61,source:office,target:newOrg,moment:t+2,kind:"reorganize",subtypeCode:3},
  ];
  return {orgs:reverse?orgs.reverse():orgs,links:reverse?links.reverse():links,roots:[office],
    meta:{range:[t-5,t+6],case:{rootIds:[office],rootIdentityIds:[office]}}};
}

test("改置两端的隶属证据错位：改名、换编号、换年、换序都不生成改隶或多余折返", () => {
  for (const [ids,year,names] of [
    [[7,9,2,5],1025,["甲署","乙局","丙院","丁署"]],
    [[80,4,345,21],1186,["原司","后设分理院","外部上司","继任司"]],
  ]) for (const reverse of [true,false]) {
    const view = prepareTrackView(buildCase(ids,year,names,reverse),{width:900});
    const run = view.geo.runGeoms.find(g => g.band.lineage.members.includes(ids[1]));
    assert.deepEqual(view.issues,[]);
    assert.deepEqual(run.pieces.map(p => p.seg.container),[null,ids[2],null]);
    assert.deepEqual(run.pieces.map(p => p.unframed),[true,false,true]);
    assert.equal(new Set(run.pieces.map(p => p.y)).size,1);
    assert.equal(view.geo.ribbons.filter(r => r.kind === "reorganize").length,2);
    assert.ok(view.scene.layers.labels.some(n => n.text === names[1]));
    assert.ok(view.scene.layers.bands.some(g => g.children.some(n => n.attrs["data-affiliation"] === "unresolved")));
  }
});

test("有确切边界的独立段不降为隶属未定", () => {
  const raw = buildCase([8,3,5,7],1114,["初","中","上","后"],false,true);
  const view = prepareTrackView(raw,{width:900});
  const run = view.geo.runGeoms.find(g => g.band.lineage.members.includes(3));
  assert.equal(run.pieces[0].unframed,false);
});
