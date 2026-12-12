import { dutyRole } from "./rule_events.js";
import { sCurve } from "./port_flow.js";

// #20a 只有同一事件中明确省罢/恢复的专官才可作为兼领线落点。
// 多名候选或无配套证据时仍连接机构，不猜测哪一个职位被替代。
function linkConcurrentOffices(marks, capsules) {
  const pending = new Map();
  for (const mark of marks.filter(m => m.code === 20).sort((a,b) => a.moment-b.moment)) {
    for (const b of mark.anchors.filter(a => a.domain === "institution" && a.role === "target")) {
      const start = b.op === "Assign";
      const related = marks.filter(m => m.code === (start ? 19 : 18) && m.moment === mark.moment
        && m.eventId != null && m.eventId === mark.eventId);
      const matches = related.flatMap(m => m.anchors.filter(a => a.domain === "staff" && a.host === b.id
        && a.capsule.span[start ? "end" : "start"] === mark.moment));
      const key = JSON.stringify([b.row.sourceIds, b.id]);
      const prior = pending.get(key);
      pending.delete(key);
      if (matches.length !== 1) continue;
      const [office] = matches;
      b.y = office.y;
      b.dedicated = office.id;
      if (start) {
        pending.set(key,{ b, mark });
      } else if (prior && prior.b.dedicated === office.id && prior.mark.moment < mark.moment
        && !capsules.some(c => c.item.org === b.id && c.item.official === office.id
          && c.span.start < mark.moment && c.span.end > prior.mark.moment)) {
        prior.b.concurrentEnd = { x:mark.x, y:b.y };
        b.restored = true;
      }
    }
  }
}

export function placeRuleMarks(tm, { x, segAt, posAt, capsules, showDuty, showStaff, titleHOf, plotLeft = -Infinity, plotRight = Infinity }) {
  const lineages = new Map([...tm.lineages.values()].flatMap(lin => lin.members.map(id => [id, lin])));
  const marks = [];
  for (const event of tm.ruleEvents) {
    const { rule, moment, rows, code } = event;
    if (code === 15 && event.monthOnly) continue;
    if ((!showDuty && rule.channel === "duty") || (!showStaff && rule.channel === "staff")) continue;
    const cx = x(moment);
    const anchors = [];
    function locate(id, side, preferredHost) {
      const delta = side === "source" ? -1e-4 : 1e-4;
      const lin = lineages.get(id);
      if (lin) {
        const t = segAt(lin, moment + delta) ? moment + delta : moment - delta;
        if (!segAt(lin,t)) return null;
        const pos = posAt(lin,t);
        const top = pos.y + (pos.topExtra || 0);
        return { id, domain:"institution", host:id, label:tm.titleOf(id), y:top + titleHOf(lin)/2, top, bottom:top+titleHOf(lin) };
      }
      const choices = capsules.filter(c => c.item.official === id && c.span.start <= moment && moment <= c.span.end);
      const candidates = choices.filter(c => c.item.org === preferredHost);
      // 编制按机构和官职共同定位。短段折叠后不能借用另一机构的同一官职。
      if ([18,19,21].includes(code) && preferredHost != null && !candidates.length) return null;
      const eligible = candidates.length ? candidates : choices;
      const c = eligible.find(c=>c.span.start < moment+delta && moment+delta < c.span.end) || eligible[0];
      if (!c) return null;
      const t = moment + (moment === c.span.end ? -1e-4 : moment === c.span.start ? 1e-4 : delta);
      const pos = posAt(c.host, t);
      const y = pos.y + (pos.topExtra || 0) + c.off;
      return { id, domain:"staff", host:c.item.org, label:c.item.title, y, top:y-5, bottom:y+5, capsule:c,
        capDrawn: c.ruleKeys?.includes(event.key) };
    }
    // 同事件可有多个父共用一个子节点，不能因子节点去重而吞掉后续行的边。
    const add = (a, role, op, row) => { if (a && !anchors.some(b=>b.row===row && b.id===a.id && b.role===role && b.host===a.host && b.op===op && b.domain===a.domain)) anchors.push({...a,role,op,row,x:cx}); };
    for (const row of rows) {
      for (const side of ["source","target"]) {
        const ids = row[side+"Ids"] || [];
        const holder = (side === "target" && !dutyRole(row,"source") && row.sourceIds?.[0]) || row.entityId;
        const preferredHost = side === "target" ? row.sourceIds?.[0] : null;
        for (const [i,id] of ids.entries()) {
          if (!dutyRole(row,side)) { add(locate(id,side,preferredHost),side,row.op,row); continue; }
          const owner = locate(holder,row.op === "Revoke" ? "source" : side);
          if (!owner) continue;
          const offset = (i - (ids.length-1)/2)*5;
          add({id,domain:"duty",host:holder,owner,label:tm.dutyNames[id] ?? row.payload?.duty ?? String(id), y:owner.y+offset, top:owner.top, bottom:owner.bottom},side,row.op,row);
        }
      }
    }
    if (!anchors.length) continue;
    const mark = {...event,anchors,x:cx,y:anchors[0].y,showStaff};
    if ([6,9,21,23,24].includes(code)) {
      const offices = anchors.filter(a => a.domain === "staff");
      const left = offices.filter(a => code === 21 ? a.op === "Revoke" : a.role === "source");
      const right = offices.filter(a => code === 21 ? a.op === "Assign" : a.role === "target");
      if (code === 24 && right.length) {
        const prior = locate(right[0].id, "source", right[0].host);
        if (prior) left.push(prior);
      }
      if (left.length && right.length && left.every(a => a.capsule.span.end === moment)
          && right.every(a => a.capsule.span.start === moment)) {
        const drop = Math.max(...left.flatMap(a => right.map(b => Math.abs(a.y-b.y))));
        const half = Math.min(Math.max(22, drop * .42), ...[...left,...right].map(a=>(a.capsule.x1-a.capsule.x0)*.3));
        if (half > 0) {
          for (const {capsule:c} of left) {
            c.openEnd = true;
            c.x1 = Math.min(c.x1, cx-half);
          }
          for (const {capsule:c} of right) {
            c.openStart = true;
            c.x0 = Math.max(c.x0, cx+half);
          }
          if (code === 24) {
            // 同一段在前、后两次调额中必须同宽；有界单调映射不越出官职行。
            for (const {capsule:c} of [...left,...right]) {
              const n = Number(c.span.quota);
              if (Number.isFinite(n) && n >= 1) c.strokeWidth = 12 - 4 / n;
            }
          }
          mark.join = {left,right};
        }
      }
    }
    marks.push(mark);
  }
  linkConcurrentOffices(marks, capsules);
  // 职事脉线限于当前持有者的可见区段和下一条同职事操作，不穿越空窗。
  const byHolder = new Map();
  for (const mark of marks) {
    if (![14,15,16,17].includes(mark.code)) continue;
    for (const a of mark.anchors.filter(a => a.domain === "duty")) {
      const key = JSON.stringify([a.host,a.owner.host,a.id]);
      if (!byHolder.has(key)) byHolder.set(key,[]);
      byHolder.get(key).push({mark,a});
    }
  }
  for (const group of byHolder.values()) {
    group.sort((a,b) => a.mark.moment - b.mark.moment);
    for (const [i,{mark,a}] of group.entries()) {
      const {capsule:c} = a.owner;
      const start = a.op === "Assign";
      const side = start ? 1 : -1;
      const lin = c?.host ?? lineages.get(a.host);
      const seg = segAt(lin,mark.moment+side*1e-4);
      const bound = start ? Math.min(plotRight,c?.x1 ?? Infinity,group[i+1]?.mark.x ?? Infinity)
        : Math.max(plotLeft,c?.x0 ?? -Infinity,group[i-1]?.mark.x ?? -Infinity);
      const limit = seg ? x(start ? seg.end : seg.start) : mark.x;
      a.outerX = start ? Math.max(mark.x,Math.min(limit,bound)) : Math.min(mark.x,Math.max(limit,bound));
      a.lineY = a.y + (c ? (showStaff ? 4 : 0) : (a.bottom-a.top)/2-2);
    }
  }
  // 独立事件共享时刻时，微标避让已占用的同一行。真实时刻 x 保留，偏移以引线相连。
  const occupied = [];
  for (const mark of marks) {
    if (![6,9,13,14,15,16,17,18,19,20,21,23,24,25].includes(mark.code)) continue;
    const y0 = Math.min(...mark.anchors.map(a => a.y)) - 7;
    const y1 = Math.max(...mark.anchors.map(a => a.y)) + 7;
    let half = mark.code === 24 || mark.code === 25
      ? 12 + Math.max(mark.code === 24 ? 28 : 12, ...mark.rows.flatMap(row => attrLabels(row, mark.code).map(v => String(v ?? "").length * 9 + 4)))
      : mark.code === 16 || mark.code === 17 || mark.rule.variant === "shared" ? 54
      : mark.code === 20 || mark.rule.kind === "concurrent_control" ? 40 : 16;
    if (!showStaff && (mark.code === 16 || mark.code === 17)) {
      const duties = mark.anchors.filter(a => a.domain === "duty");
      for (const a of mark.anchors.filter(a => a.domain === "staff")) {
        a.caption = [a.label, ...duties.filter(d => d.host === a.id).map(d => d.label)].join("·");
        half = Math.max(half, 18 + a.caption.length * 9);
      }
    }
    const blocks = occupied.filter(b => b.y0 < y1 && b.y1 > y0);
    let left = plotLeft, best = null;
    const consider = right => {
      if (right - left < 2 * half) return;
      const center = Math.max(left + half, Math.min(mark.x, right - half));
      if (best == null || Math.abs(mark.x - center) < Math.abs(mark.x - best)) best = center;
    };
    for (const block of blocks.sort((a,b) => a.x0 - b.x0)) {
      consider(block.x0 - 2);
      left = Math.max(left, block.x1 + 2);
    }
    consider(plotRight);
    const fixed = mark.monthOnly || mark.join || [13,15,16,17,18,19,20].includes(mark.code);
    mark.symbolX = fixed ? mark.x : best ?? mark.x;
    mark.bounds = {x0:mark.symbolX-half, x1:mark.symbolX+half, y0, y1};
    occupied.push(mark.bounds);
  }
  return marks;
}

function attrLabels(row, code) {
  const p = row.payload || {};
  if (code === 24) return [p.quota_before, p.quota_after];
  return ["before", "after"].map(side => [p["grade_" + side], p["role_" + side] ?? p["type_" + side]]
    .filter(v => v != null && v !== "").join("·") || null);
}

// 日期线、职事脉线和实际胶囊开口固定，只有局部文字徽记可另带引线避让。
export function drawRuleMark(mark, {el, g, palette:p, font, suppressDutyOverlay = false}) {
  const {anchors, rule, code} = mark;
  const x = mark.symbolX ?? mark.x;
  const nodes = [];
  const stroke = (d,color,width=1.4,extras={}) => nodes.push(el("path",{d,fill:"none",stroke:color,"stroke-width":width,...extras}));
  const dot = (cx,cy,color) => nodes.push(el("circle",{cx,cy,r:2.4,fill:color}));
  const head = (cx,cy,color,dy=0) => nodes.push(el("path",{
    d:dy ? `M${cx},${cy} l-3,${-5*dy} h6 Z` : `M${cx},${cy} l-5,-3 v6 Z`,
    fill:color,stroke:"none","data-direction":dy ? (dy>0?"down":"up") : "right",
  }));
  const label = (cx,cy,text) => { if (text != null && text !== "") nodes.push(el("text",{x:cx,y:cy,"font-size":9,"text-anchor":"middle","font-family":font,fill:p.ink,stroke:p.paper,"stroke-width":2,"paint-order":"stroke"},{text:String(text)})); };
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
    if (mark.join) {
      if (code === 24) {
        const a = mark.join.left[0].capsule, b = mark.join.right[0].capsule;
        const r0 = (a.strokeWidth ?? 10.2)/2+.5, r1 = (b.strokeWidth ?? 10.2)/2+.5;
        const upper = sCurve(a.x1,a.yEnd-r0,b.x0,b.y-r1);
        const lower = sCurve(b.x0,b.y+r1,a.x1,a.yEnd+r0);
        nodes.push(el("path",{d:`M${a.x1},${a.yEnd-r0} ${upper} V${b.y+r1} ${lower} Z`,fill:p.staffFill}));
        stroke(`M${a.x1},${a.yEnd-r0} ${upper} M${b.x0},${b.y+r1} ${lower}`,p.staffStroke,1);
        return;
      }
      // 先绘所有外缘、再统一填芯，分叉内部不留原胶囊端帽或相互遮挡的边线。
      for (const [color,width] of [[p.staffStroke,12.2],[p.staffFill,10.2]]) {
        for (const {capsule:a} of mark.join.left) for (const {capsule:b} of mark.join.right) {
          stroke(`M${a.x1},${a.yEnd} ${sCurve(a.x1,a.yEnd,b.x0,b.y)}`,color,width);
        }
      }
      return;
    }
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
      const cy = staffTargets[0].top - 2;
      stroke(`M${x},${cy} v13`,p.staffStroke,.9,{"stroke-dasharray":"2 1.5"});
      nodes.push(el("rect",{x:x-12,y:cy-5,width:24,height:10,rx:5,fill:"#fcfaf5",stroke:p.staffStroke,"stroke-width":0.85}));
      nodes.push(el("text",{x,y:cy+2.4,"font-size":7.4,"text-anchor":"middle","font-family":font,fill:p.ink,"pointer-events":"none"},{text:"改称"}));
    }
  } else if (kind === "duty_split" || kind === "duty_merge") {
    if (!suppressDutyOverlay) {
      drawPairs(ss.filter(a=>a.domain==="duty"),ts.filter(a=>a.domain==="duty"),p.duty,1.8);
    }
  } else if (["control_unspecified", "dual_parent", "concurrent_control", "staff_concurrent"].includes(kind)) {
    const isInstControl = kind !== "staff_concurrent";
    const drawn = new Set();
    for(const row of mark.rows){
      const from=anchors.filter(a=>a.role==="source" && a.row===row), to=anchors.filter(a=>a.role==="target" && a.row===row);
      for(const a of from) for(const b of to){
        const pair = JSON.stringify([a.id,a.host,b.id,b.host,row.op]);
        if (drawn.has(pair)) continue;
        drawn.add(pair);
        const color=isInstControl?p.frameStroke:p.staffStroke;
        if (kind === "concurrent_control" || kind === "staff_concurrent") {
          const stop = row.op === "Revoke" || row.op === "Detach";
          const name = isInstControl ? "兼管" : b.domain === "staff" ? "兼任" : "兼领";
          const dir = Math.sign(b.y-a.y);
          const tint = stop ? p.stop : color;
          if (b.restored) {
            label(x+24,b.y+3,"复专官");
            continue;
          }
          if (b.concurrentEnd) {
            const end = b.concurrentEnd;
            const d = end.y === b.y ? `H${end.x}` : sCurve(x,b.y,end.x,end.y);
            stroke(`M${x},${b.y} ${d}`,color,1.4,{"stroke-dasharray":"3 2"});
            if (end.x-x >= 46) label((x+end.x)/2,(end.y+b.y)/2-3,"兼领期");
          }
          const endY = b.y - dir*(b.dedicated ? 2 : 0);
          stroke(`M${x},${a.y} V${endY}`,tint,1.45,isInstControl?{"stroke-dasharray":"3 2"}:{});
          dot(x,a.y,tint);
          if (dir) head(x,endY,tint,dir);
          label(x+19,(a.y+b.y)/2+3,(stop?"解":"")+name);
          continue;
        }
        const dashed=rule.variant!=="multi_parent";
        stroke(`M${x-5},${a.y} H${x} V${b.y} H${x+6}`,color,1.2,dashed?{"stroke-dasharray":"3 2"}:{});
        dot(x-5,a.y,color); dot(x+6,b.y,color);
        if(rule.variant==="multi_parent") stroke(`M${x+1},${b.top+1} h10 v${b.bottom-b.top-2} h-10 Z`, color,0.8);
      }
    }
  } else if ([14,15,16,17].includes(code)) {
    if (!suppressDutyOverlay || kind.startsWith("office_duty_")) {
      const shared = rule.variant === "shared";
      const from = duties.filter(a => a.op === "Revoke");
      const to = duties.filter(a => a.op === "Assign");
      for (const a of duties) {
        const sign = a.op === "Assign" ? 1 : -1;
        const other = sign > 0 ? from : to;
        const transfer = rule.variant === "transfer" && other.some(b => b.id === a.id);
        const distance = Math.abs(a.outerX-x);
        const cx = x + sign*(transfer ? Math.min(13,distance/3) : 0);
        const y = a.lineY;
        const d = sign > 0 ? `M${cx},${y} H${a.outerX}` : `M${a.outerX},${y} H${cx}`;
        stroke(d,p.duty,1.8,shared?{"stroke-dasharray":"3 2"}:{});
        if (transfer && sign > 0) {
          for (const b of other.filter(b => b.id === a.id)) {
            const sx = x-Math.min(13,Math.abs(b.outerX-x)/3);
            stroke(`M${sx},${b.lineY} ${sCurve(sx,b.lineY,cx,y)}`,p.duty,2);
          }
          head(cx+3,y,p.duty);
        } else if (!transfer) {
          if (sign > 0) dot(x,y,p.duty);
          else caps({...a,top:y-3,bottom:y+3},x,false);
        }
        const caption = mark.showStaff || code < 16 ? a.label : a.owner.label + "·" + a.label;
        const half = String(caption).length * 4.5;
        if (distance > half*2 + 23) {
          label(cx+sign*(half+8), y - 2, caption);
        }
      }
      if (shared && duties.length > 1) {
        const top = Math.min(...duties.map(a => a.lineY)), bottom = Math.max(...duties.map(a => a.lineY));
        stroke(`M${x},${top} V${bottom}`,p.duty,1);
        label(x+16,(top+bottom)/2+3,"共掌");
      }
    }
  } else if (kind === "staff_add" || kind === "staff_remove") {
    for (const a of office) if (!a.capDrawn) caps(a,x,kind === "staff_add");
  } else if (kind === "staff_reparent") {
    staffShape(office.filter(a=>a.op==="Revoke"),office.filter(a=>a.op==="Assign"));
  } else if (kind === "staff_quota" || kind === "staff_retype") {
    if (mark.join) staffShape([],[]);
    for(const a of staffTargets){
      const [before, after] = attrLabels(a.row, code);
      for(const [sign,value] of [[-1,before],[1,after]]) if(value!=null){
        if (code === 24 && mark.join && String(value).length <= 2) {
          const c = (sign < 0 ? mark.join.left : mark.join.right)[0].capsule;
          const cx = sign < 0 ? c.x1-8 : c.x0+8;
          const cy = sign < 0 ? c.yEnd : c.y;
          if (c.x1-c.x0 >= 38) {
            nodes.push(el("circle",{cx,cy,r:7,fill:p.staffStroke,stroke:p.paper,"stroke-width":.8}),
              el("text",{x:cx,y:cy+2.3,"text-anchor":"middle","font-size":6.3,"font-family":font,fill:"#fff"},{text:String(value)}));
            continue;
          }
        }
        const w=Math.max(12,String(value).length*9+4);
        const dx=sign*(w/2+7);
        const fill = code === 25 ? (sign < 0 ? "#deede2" : p.staffStroke) : p.staffFill;
        nodes.push(el("rect",{x:x+dx-w/2,y:a.y-6,width:w,height:12,rx:6,fill,stroke:p.staffStroke}));
        nodes.push(el("text",{x:x+dx,y:a.y+3,"text-anchor":"middle","font-size":9,"font-family":font,
          fill:fill===p.staffStroke ? "#fff" : p.ink},{text:String(value)}));
      }
      if (before != null && after != null) {
        stroke(`M${x-5},${a.y} h8`,p.staffStroke);
        head(x+5,a.y,p.staffStroke);
      }
    }
  }
  if (nodes.length && x !== mark.x) {
    nodes.unshift(el("path",{d:`M${mark.x},${mark.y} H${x}`,fill:"none",stroke:p.ink,"stroke-width":0.7,"stroke-dasharray":"1.5 2"}));
  }
  // Institution changes already have full track geometry; keep the same
  // event identity on a transparent hit target for navigation and comparison.
  if (!nodes.length) nodes.push(el("rect",{x:x-4,y:mark.y-5,width:8,height:10,fill:"transparent"}));
  const title=rule.label;
  return g({class:`tv-rule tv-rule-${rule.kind}`,"data-subtype":code,"data-rule-key":mark.key,"data-event-id":mark.eventId,
    "data-variant":rule.variant,"data-source-ids":ss.map(a=>a.id).join(","),"data-target-ids":ts.map(a=>a.id).join(",")},nodes,
    {title,tip:[...new Set(anchors.map(a=>a.label))].join(" · ")});
}
