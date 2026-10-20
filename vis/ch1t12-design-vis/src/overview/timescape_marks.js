// Cluster only the drawn glyphs; preserve every event for inspection. A selected
// event anchors its cluster at its own year, never at a nearby event's year.
export function clusterTimescapeMarkers(events, { yearToX, selectedId = null, minGap = 14 }) {
  const ordered=events.filter(e=>Number.isFinite(e.year)).slice().sort((a,b)=>Number(b.id===selectedId)-Number(a.id===selectedId)||a.year-b.year);
  const clusters=[];
  for(const event of ordered){
    const x=yearToX(event.year);
    if(!Number.isFinite(x))continue;
    const cluster=clusters.find(c=>Math.abs(c.x-x)<minGap);
    if(cluster)cluster.events.push(event);else clusters.push({anchor:event,x,events:[event]});
  }
  return clusters.sort((a,b)=>a.x-b.x);
}
