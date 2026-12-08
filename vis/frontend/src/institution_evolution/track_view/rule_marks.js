import { dutyRole } from "./rule_events.js";

export function placeRuleMarks(tm, { x, segAt, posAt, capsules, showDuty, showStaff, titleHOf }) {
  const lineages = new Map([...tm.lineages.values()].flatMap(lin => lin.members.map(id => [id, lin])));
  const marks = [];
  for (const event of tm.ruleEvents) {
    const { rule, moment, rows, code } = event;
    if ((!showDuty && rule.channel === "duty") || (!showStaff && rule.channel === "staff")) continue;
    const cx = x(moment);
    const anchors = [];
    function locate(id, side, preferredHost) {
      const delta = side === "source" ? -0.000001 : 0.000001;
      const lin = lineages.get(id);
      if (lin) {
        const t = segAt(lin, moment + delta) ? moment + delta : moment - delta;
        if (!segAt(lin,t)) return null;
        const pos = posAt(lin,t);
        return { id, domain:"institution", host:id, label:tm.titleOf(id), y:pos.y + titleHOf(lin)/2, top:pos.y, bottom:pos.y+titleHOf(lin) };
      }
      const choices = capsules.filter(c => c.item.official === id && c.span.start <= moment && moment <= c.span.end);
      const c = choices.find(c=>c.item.org===preferredHost) || choices.find(c=>c.span.start < moment+delta && moment+delta < c.span.end) || choices[0];
      if (!c) return null;
      const y = posAt(c.host, moment+delta).y + c.off;
      return { id, domain:"staff", host:c.item.org, label:c.item.title, y, top:y-5, bottom:y+5 };
    }
    const add = (a, role, op, row) => { if (a && !anchors.some(b=>b.id===a.id && b.role===role && b.host===a.host && b.op===op && b.domain===a.domain)) anchors.push({...a,role,op,row,x:cx}); };
    for (const row of rows) {
      for (const side of ["source","target"]) {
        const ids = row[side+"Ids"] || [];
        const holder = (side === "target" && !dutyRole(row,"source") && row.sourceIds?.[0]) || row.entityId;
        const preferredHost = side === "target" ? row.sourceIds?.[0] : null;
        for (const [i,id] of ids.entries()) {
          if (!dutyRole(row,side)) { add(locate(id,side,preferredHost),side,row.op,row); continue; }
          const owner = locate(holder,side);
          if (!owner) continue;
          const offset = (i - (ids.length-1)/2)*5;
          add({id,domain:"duty",host:holder,label:tm.dutyNames[id] ?? row.payload?.duty ?? String(id), y:owner.y+3+offset, top:owner.top, bottom:owner.bottom},side,row.op,row);
        }
      }
    }
    if (!anchors.length) continue;
    marks.push({...event,anchors,x:cx,y:anchors[0].y});
  }
  return marks;
}

// Local geometry at a dated operation. Its short horizontal span is a symbol,
// not a claim about the starting or ending year of an appointment.
export function drawRuleMark(mark, {el, g, palette:p, font, suppressDutyOverlay = false}) {
  const {x, anchors, rule, code} = mark;
  const nodes = [];
  const stroke = (d,color,width=1.4,extras={}) => nodes.push(el("path",{d,fill:"none",stroke:color,"stroke-width":width,...extras}));
  const dot = (cx,cy,color) => nodes.push(el("circle",{cx,cy,r:2.4,fill:color}));
  const label = (cx,cy,text) => { if (text) nodes.push(el("text",{x:cx,y:cy,"font-size":9,"text-anchor":"middle","font-family":font,fill:p.ink,stroke:p.paper,"stroke-width":2,"paint-order":"stroke"},{text})); };
  const edge = (from,to,color,width,dashed=false) => {
    const a=x-10,b=x+10;
    stroke(`M${a},${from.y} C${x},${from.y} ${x},${to.y} ${b},${to.y}`,color,width, dashed?{"stroke-dasharray":"3 2"}:{});
  };
  const caps = (a,at,start) => {
    if (a.domain === "staff") {
      if (start) {
        nodes.push(
          el("circle",{cx:at,cy:a.y,r:6.0,fill:"#fcfaf5",stroke:"#4e2f4c","stroke-width":1.35}),
          el("circle",{cx:at,cy:a.y,r:4.2,fill:p.staffStroke}),
          el("text",{x:at,y:a.y+2.1,"text-anchor":"middle","font-size":5.5,fill:"#fff","font-family":font,"font-weight":700},{text:"官"}),
        );
      } else {
        nodes.push(
          el("circle",{cx:at,cy:a.y,r:4.6,fill:p.stop}),
          el("path",{d:`M${at-1.9},${a.y-1.9} L${at+1.9},${a.y+1.9} M${at+1.9},${a.y-1.9} L${at-1.9},${a.y+1.9}`,fill:"none",stroke:"#fff","stroke-width":1.25,"stroke-linecap":"round"}),
        );
      }
      return;
    }
    const d = `M${at},${a.top} V${a.bottom}`;
    stroke(d,start?p.startOuter:p.stop,start?1.5:2.2);
    if(start) stroke(`M${at+2.6},${a.top} V${a.bottom}`,p.startInner,1);
  };
  const ss=anchors.filter(a=>a.role==="source"), ts=anchors.filter(a=>a.role==="target");
  const office=anchors.filter(a=>a.domain==="staff"), duties=anchors.filter(a=>a.domain==="duty");
  const drawPairs=(from,to,color,width,dashed=false)=>{ for(const a of from) for(const b of to) edge(a,b,color,width,dashed); };
  const staffShape=(from,to,dashed=false)=>{
    for(const a of from) for(const b of to) {
      if (dashed) {
        const ax = x - 11, bx = x + 11, r = 5.0;
        const fillD = `M${ax},${a.y-r} C${x},${a.y-r} ${x},${b.y-r} ${bx},${b.y-r} L${bx},${b.y+r} C${x},${b.y+r} ${x},${a.y+r} ${ax},${a.y+r} Z`;
        nodes.push(el("path",{d:fillD,fill:p.staffFill,"fill-opacity":0.85,stroke:"none"}));
        stroke(`M${ax},${a.y-r} C${x},${a.y-r} ${x},${b.y-r} ${bx},${b.y-r}`,p.staffStroke,0.95,{"stroke-dasharray":"2.8 2.2"});
        stroke(`M${ax},${a.y+r} C${x},${a.y+r} ${x},${b.y+r} ${bx},${b.y+r}`,p.staffStroke,0.95,{"stroke-dasharray":"2.8 2.2"});
      } else {
        edge(a,b,p.staffStroke,7,false);
        edge(a,b,p.staffFill,5,false);
      }
    }
  };
  const staffSources = ss.filter(a=>a.domain==="staff"), staffTargets = ts.filter(a=>a.domain==="staff");
  const kind = rule.kind;
  if (kind === "establish" || kind === "abolish") {
    if (!suppressDutyOverlay) {
      for (const a of anchors) if (a.domain !== "institution" && a.domain !== "staff") caps(a,x,kind !== "abolish");
    }
  } else if (["office_convert", "staff_split", "staff_merge", "staff_rename"].includes(kind)) {
    staffShape(staffSources,staffTargets,kind === "office_convert");
    if(kind === "office_convert"){ for(const a of staffSources) caps(a,x-11,false); for(const b of staffTargets) caps(b,x+11,true); }
    if(kind === "staff_rename" && staffTargets.length) {
      const cy = staffTargets[0].top;
      nodes.push(el("rect",{x:x-6.5,y:cy-4.6,width:13,height:9.2,rx:4.6,fill:"#fcfaf5",stroke:p.staffStroke,"stroke-width":0.85}));
      nodes.push(el("text",{x,y:cy+2.4,"font-size":7.4,"text-anchor":"middle","font-family":font,fill:p.ink,"pointer-events":"none"},{text:"→"}));
    }
  } else if (kind === "duty_split" || kind === "duty_merge") {
    if (!suppressDutyOverlay) {
      drawPairs(ss.filter(a=>a.domain==="duty"),ts.filter(a=>a.domain==="duty"),p.duty,1.8);
    }
  } else if (["control_unspecified", "dual_parent", "concurrent_control", "staff_concurrent"].includes(kind)) {
    const isInstControl = kind !== "staff_concurrent";
    for(const row of mark.rows){
      const from=anchors.filter(a=>a.role==="source" && a.row===row), to=anchors.filter(a=>a.role==="target" && a.row===row);
      for(const a of from) for(const b of to){
        const color=isInstControl?p.frameStroke:p.staffStroke;
        const dashed=rule.variant!=="multi_parent";
        stroke(`M${x-5},${a.y} H${x} V${b.y} H${x+6}`,color,1.2,dashed?{"stroke-dasharray":"3 2"}:{});
        dot(x-5,a.y,color); dot(x+6,b.y,color);
        if(rule.variant==="multi_parent") stroke(`M${x+1},${b.top+1} h10 v${b.bottom-b.top-2} h-10 Z`, color,0.8);
      }
    }
  } else if (kind === "duty_change" || kind === "office_duty_change") {
    if (!suppressDutyOverlay || kind === "office_duty_change") {
      for(const a of duties) {
        const start=a.op==="Assign";
        stroke(`M${x+(start?0:-14)},${a.y} h14`,p.duty,1.9);
        if(start) dot(x,a.y,p.duty); else caps({...a,top:a.y-3,bottom:a.y+3},x,false);
      }
    }
  } else if (["duty_coordination", "duty_transfer", "duty_shared", "office_duty_coordination", "office_duty_transfer", "office_duty_shared"].includes(kind)) {
    if (!suppressDutyOverlay || kind.startsWith("office_duty_")) {
      if(rule.variant==="transfer") drawPairs(duties.filter(a=>a.op==="Revoke"),duties.filter(a=>a.op==="Assign"),p.duty,2);
      else for(const a of duties) { stroke(`M${x-12},${a.y} h24`,p.duty,1.8); dot(x,a.y,p.duty); }
    }
  } else if (kind === "staff_add" || kind === "staff_remove") {
    // 官职胶囊自身已在 scene.js 渲染左端双环「官」徽与右端朱砂 ✕ 止徽，此处仅保留透明命中热区避免重影
  } else if (kind === "staff_reparent") {
    staffShape(office.filter(a=>a.op==="Revoke"),office.filter(a=>a.op==="Assign"));
  } else if (kind === "staff_quota" || kind === "staff_retype") {
    for(const a of office.slice(-1)){
      const attrs = a.row.payload || {};
      const before = kind === "staff_quota" ? attrs.quota_before : (attrs.grade_before ?? attrs.type_before);
      const after = kind === "staff_quota" ? attrs.quota_after : (attrs.grade_after ?? attrs.type_after);
      for(const [dx,value] of [[-12,before],[12,after]]) if(value!=null){
        const w=Math.max(12,String(value).length*9+4);
        nodes.push(el("rect",{x:x+dx-w/2,y:a.y-6,width:w,height:12,rx:6,fill:p.staffFill,stroke:p.staffStroke}));
        label(x+dx,a.y+3,String(value));
      }
    }
  }
  // Institution changes already have full track geometry; keep the same
  // event identity on a transparent hit target for navigation and comparison.
  if (!nodes.length) nodes.push(el("rect",{x:x-4,y:mark.y-5,width:8,height:10,fill:"transparent"}));
  const title=rule.label;
  return g({class:`tv-rule tv-rule-${rule.kind}`,"data-subtype":code,"data-rule-key":mark.key,"data-event-id":mark.eventId,
    "data-variant":rule.variant,"data-source-ids":ss.map(a=>a.id).join(","),"data-target-ids":ts.map(a=>a.id).join(",")},nodes,
    {title,tip:[...new Set(anchors.map(a=>a.label))].join(" · ")});
}
