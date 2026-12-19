/**
 * 机构沿革单体详图 · 第 ④ 层子模块：跨谱系 Flow 流带渲染（自 scene.js 机械拆分）。
 */
import { PAL } from "./palette.js";
import { sCurve as sCurveD } from "./port_flow.js";
import { ribbonUnits } from "./flow_geometry.js";
import { buildRibbonFact } from "./fact_provenance.js";

export function renderRibbons({
  tm, geo, width, x, layers, used,
  el, g, font: FONT,
  ribbonBodyFillOf, ribbonEdgeStrokeOf, dutyStatsByKey, buildDutySummaryLine,
}) {
  // ── 6. 跨谱系 Flow 流带（严格对齐 fig05 视觉编码：#10 上下双向实色同体并入、#05 实色敞口析出、#07/#12 实色端对端拆合、#11 部分并入）
  const seenPortInnerEdges = new Set();
  for (const rb of geo.ribbons) {
    const rbUnits = ribbonUnits(rb).join(",") || null;
    if (rb.kind === "port_flow") {
      const { xs, xe, sTop, sBot, tTop, tBot, flowSubtype } = rb;
      const bodyFill = ribbonBodyFillOf(rb);
      const topD = sCurveD(xs, sTop, xe, tTop);
      const botD = sCurveD(xs, sBot, xe, tBot);
      const fillPath = `M${xs - 0.6},${sTop} L${xs},${sTop} ${topD} L${xe + 0.6},${tTop} L${xe + 0.6},${tBot} L${xe},${tBot} ${sCurveD(xe, tBot, xs, sBot)} L${xs - 0.6},${sBot} Z`;
      const srcName = rb.tr.sourceEntity != null ? tm.titleOf(rb.tr.sourceEntity) : "";
      const tgtName = rb.tr.targetEntity != null ? tm.titleOf(rb.tr.targetEntity) : "";
      const tipText = rb.tr.text
        ? `${rb.tr.label} ${srcName && tgtName ? `${srcName} → ${tgtName}：` : ""}${rb.tr.text}`
        : `${rb.tr.label} ${srcName} → ${tgtName}`;
      const rbNodes = [el("path", { d: fillPath, fill: bodyFill, stroke: "none" })];
      const pushPortEdge = (sy, ty, segD, fadeL, fadeR) => {
        const isInner = Boolean(fadeL || fadeR);
        if (isInner) {
          const ek = `${xs.toFixed(1)},${sy.toFixed(1)}->${xe.toFixed(1)},${ty.toFixed(1)}`;
          if (seenPortInnerEdges.has(ek)) return;
          seenPortInnerEdges.add(ek);
        }
        rbNodes.push(el("path", {
          class: isInner ? "tv-ribbon-edge tv-ribbon-inner-edge" : "tv-ribbon-edge",
          d: `M${xs},${sy} ${segD}`,
          fill: "none",
          stroke: ribbonEdgeStrokeOf(xs, xe, fadeL, fadeR),
          "stroke-width": isInner ? 0.88 : 0.96,
          "stroke-linecap": "round",
        }));
      };
      pushPortEdge(sTop, tTop, topD, Boolean(rb.sTopInternal), Boolean(rb.tTopInternal));
      pushPortEdge(sBot, tBot, botD, Boolean(rb.sBotInternal), Boolean(rb.tBotInternal));
      layers.ribbons.push(g({ class: `tv-ribbon tv-port-flow tv-${flowSubtype || "flow"}`, "data-ribbon-units": rbUnits }, rbNodes, { tip: tipText, factInspect: buildRibbonFact(tm, rb) }));
      used.add("merge");
    } else if (rb.kind === "merge_fusion") {
      const { xs, xe, cuspX, sTop, sBot, yOld, yNew, fromBelow = true } = rb;
      const bodyFill = ribbonBodyFillOf(rb);
      let topD, botD, fillPath, topEnd, botEnd;
      if (fromBelow) {
        topEnd = [cuspX, yOld];
        botEnd = [xe, yNew];
        topD = sCurveD(xs, sTop, cuspX, yOld);
        botD = sCurveD(xs, sBot, xe, yNew);
        const coverY = Math.min(yOld, yNew) - 1.5;
        fillPath = `M${xs - 0.8},${sTop} L${xs},${sTop} ${topD} L${cuspX},${coverY} L${xe + 0.8},${coverY} L${xe + 0.8},${yNew} L${xe},${yNew} ${sCurveD(xe, yNew, xs, sBot)} L${xs - 0.8},${sBot} Z`;
      } else {
        topEnd = [xe, yNew];
        botEnd = [cuspX, yOld];
        topD = sCurveD(xs, sTop, xe, yNew);
        botD = sCurveD(xs, sBot, cuspX, yOld);
        const coverY = Math.max(yOld, yNew) + 1.5;
        fillPath = `M${xs - 0.8},${sTop} L${xs},${sTop} ${topD} L${xe + 0.8},${yNew} L${xe + 0.8},${coverY} L${cuspX},${coverY} L${cuspX},${yOld} ${sCurveD(cuspX, yOld, xs, sBot)} L${xs - 0.8},${sBot} Z`;
      }
      void topEnd; void botEnd;
      layers.ribbons.push(g({ class: "tv-ribbon tv-merge_into tv-merge-fusion", "data-ribbon-units": rbUnits }, [
        el("path", { d: fillPath, fill: bodyFill, stroke: "none" }),
        el("path", { d: `M${xs},${sTop} ${topD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": 1.05 }),
        el("path", { d: `M${xs},${sBot} ${botD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": 1.05 }),
      ], { tip: `${rb.tr.label} ${tm.titleOf(rb.tr.sourceEntity)} → ${tm.titleOf(rb.tr.targetEntity)}（并入加厚）${rb.tr.text ? `：${rb.tr.text}` : ""}` }));
      used.add("merge");
    } else if (rb.kind === "split_fusion") {
      const { xs, xe, cuspX, yOld, yNew, tTop, tBot, toBelow = true } = rb;
      const bodyFill = ribbonBodyFillOf(rb);
      const topStart = rb.pTop || (toBelow ? [cuspX, yOld] : [xs, yNew]);
      const botStart = rb.pBot || (toBelow ? [xs, yNew] : [cuspX, yOld]);
      const topD = sCurveD(topStart[0], topStart[1], xe, tTop);
      const botD = sCurveD(botStart[0], botStart[1], xe, tBot);
      const coverY = rb.coverY ?? (toBelow ? (Math.min(yOld, yNew) - 1.5) : (Math.max(yOld, yNew) + 1.5));
      const fillPath = toBelow
        ? `M${botStart[0] - 0.8},${botStart[1]} L${botStart[0]},${botStart[1]} L${botStart[0]},${coverY} L${topStart[0]},${coverY} L${topStart[0]},${topStart[1]} ${topD} L${xe + 0.8},${tTop} L${xe + 0.8},${tBot} L${xe},${tBot} ${sCurveD(xe, tBot, botStart[0], botStart[1])} Z`
        : `M${topStart[0] - 0.8},${topStart[1]} L${topStart[0]},${topStart[1]} L${topStart[0]},${coverY} L${botStart[0]},${coverY} L${botStart[0]},${botStart[1]} ${botD} L${xe + 0.8},${tBot} L${xe + 0.8},${tTop} L${xe},${tTop} ${sCurveD(xe, tTop, topStart[0], topStart[1])} Z`;
      layers.ribbons.push(g({ class: "tv-ribbon tv-split_out tv-split-fusion", "data-ribbon-units": rbUnits }, [
        el("path", { d: fillPath, fill: bodyFill, stroke: "none" }),
        el("path", { d: `M${topStart[0]},${topStart[1]} ${topD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": 1.05 }),
        el("path", { d: `M${botStart[0]},${botStart[1]} ${botD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": 1.05 }),
      ], { tip: `${rb.tr.label} ${rb.tr.text || `${tm.titleOf(rb.tr.sourceEntity)} → ${tm.titleOf(rb.tr.targetEntity)}`}` }));
      used.add("merge");
    } else if (rb.kind === "merge_into" || rb.kind === "merge_partial") {
      const { xs, xe, sTop, sBot, yEdge, fromBelow } = rb;
      const mouth = Math.min(22, Math.max(12, (xe - xs) * 0.58));
      const landL = rb.landL ?? (xe - mouth);
      const landR = rb.landR ?? xe;
      const yL = rb.yEdgeL ?? yEdge;
      const yR = rb.yEdgeR ?? yEdge;
      const landTop = fromBelow ? landL : landR;
      const landBot = fromBelow ? landR : landL;
      const yTop = fromBelow ? yL : yR;
      const yBot = fromBelow ? yR : yL;
      const topD = sCurveD(xs, sTop, landTop, yTop);
      const botD = sCurveD(xs, sBot, landBot, yBot);
      const isPartial = rb.kind === "merge_partial";
      const bodyFill = ribbonBodyFillOf(rb);
      const inset = fromBelow ? -1.5 : 1.5;
      const samples = rb.edgeSamples || [[landL, yL], [landR, yR]];
      const orderedSamples = fromBelow ? samples : [...samples].reverse();
      const capPoly = orderedSamples.map(([px, py]) => `L${px},${py + inset}`).join(" ");
      const fill = isPartial
        ? `M${xs},${sTop} ${topD} L${landBot},${yBot} ${sCurveD(landBot, yBot, xs, sBot)} Z`
        : `M${xs - 0.8},${sTop} L${xs},${sTop} ${topD} ${capPoly} L${landBot},${yBot} ${sCurveD(landBot, yBot, xs, sBot)} L${xs - 0.8},${sBot} Z`;
      layers.ribbons.push(g({ class: `tv-ribbon tv-${rb.kind}`, "data-ribbon-units": rbUnits }, [
        el("path", { d: fill, fill: isPartial ? (fromBelow ? "url(#tv-flow-up)" : "url(#tv-flow-down)") : bodyFill, stroke: "none" }),
        el("path", { d: `M${xs},${sTop} ${topD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": isPartial ? 0.95 : 1.05, "stroke-dasharray": isPartial ? "3 2" : null }),
        el("path", { d: `M${xs},${sBot} ${botD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": isPartial ? 0.95 : 1.05, "stroke-dasharray": isPartial ? "3 2" : null }),
      ], { tip: `${rb.tr.label} ${tm.titleOf(rb.tr.sourceEntity)} → ${tm.titleOf(rb.tr.targetEntity)}${rb.tr.text ? `：${rb.tr.text}` : ""}` }));
      used.add("merge");
    } else if (rb.kind === "split_out") {
      const { xs, xe, tTop, tBot, yEdge, toBelow } = rb;
      const mouth = Math.min(22, Math.max(12, (xe - xs) * 0.58));
      const depL = rb.depL ?? xs;
      const depR = rb.depR ?? (xs + mouth);
      const yL = rb.yEdgeL ?? yEdge;
      const yR = rb.yEdgeR ?? yEdge;
      const depTop = toBelow ? depR : depL;
      const depBot = toBelow ? depL : depR;
      const yTop = toBelow ? yR : yL;
      const yBot = toBelow ? yL : yR;
      const topD = sCurveD(depTop, yTop, xe, tTop);
      const botD = sCurveD(depBot, yBot, xe, tBot);
      const flowFill = toBelow ? "url(#tv-flow-down)" : "url(#tv-flow-up)";
      const samples = rb.edgeSamples || [[depL, yL], [depR, yR]];
      const orderedSamples = toBelow ? samples : [...samples].reverse();
      const capPoly = orderedSamples.map(([px, py], i) => `${i === 0 ? "M" : "L"}${px},${py}`).join(" ");
      const fill = `${capPoly} L${depTop},${yTop} ${topD} L${xe},${tTop} L${xe},${tBot} ${sCurveD(xe, tBot, depBot, yBot)} Z`;
      layers.ribbons.push(g({ class: "tv-ribbon tv-split_out", "data-ribbon-units": rbUnits }, [
        el("path", { d: fill, fill: flowFill, stroke: "none" }),
        el("path", { d: `M${depTop},${yTop} ${topD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": 1.05 }),
        el("path", { d: `M${depBot},${yBot} ${botD}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": 1.05 }),
      ], { tip: `${rb.tr.label} ${tm.titleOf(rb.tr.sourceEntity)} → ${tm.titleOf(rb.tr.targetEntity)}${rb.tr.text ? `：${rb.tr.text}` : ""}` }));
      used.add("merge");
    } else if (rb.kind === "merge_synth" || rb.kind === "split_whole") {
      const { xs, xe, sTop, sBot, tTop, tBot } = rb;
      const upper = sCurveD(xs, sTop, xe, tTop);
      const lower = sCurveD(xe, tBot, xs, sBot);
      const fillPath = `M${xs - 0.8},${sTop} L${xs},${sTop} ${upper} L${xe + 0.8},${tTop} L${xe + 0.8},${tBot} L${xe},${tBot} ${lower} L${xs - 0.8},${sBot} Z`;
      layers.ribbons.push(g({ class: `tv-ribbon tv-${rb.kind}`, "data-ribbon-units": rbUnits }, [
        el("path", { d: fillPath, fill: ribbonBodyFillOf(rb), stroke: "none" }),
        el("path", { d: `M${xs},${sTop} ${upper} M${xe},${tBot} ${lower}`, fill: "none", stroke: PAL.ribbonStroke, "stroke-width": 1.05 }),
      ], { tip: `${rb.tr.label} ${tm.titleOf(rb.tr.sourceEntity)} → ${tm.titleOf(rb.tr.targetEntity)}` }));
      used.add("merge");
    } else if (rb.kind === "reorg_bundle") {
      const nodes = [];
      for (const st of [...rb.incoming, ...rb.outgoing]) {
        const up = sCurveD(st.xs, st.sTop, st.xe, st.tTop);
        const lo = sCurveD(st.xe, st.tBot, st.xs, st.sBot);
        nodes.push(
          el("path", { d: `M${st.xs},${st.sTop} ${up} L${st.xe},${st.tBot} ${lo} Z`, fill: "url(#tv-reorg-grad)", "fill-opacity": 0.86, stroke: "none" }),
          el("path", { d: `M${st.xs},${st.sTop} ${up}`, fill: "none", stroke: PAL.reorgStroke, "stroke-width": 0.9, "stroke-dasharray": "2.8 2.0" }),
          el("path", { d: `M${st.xs},${st.sBot} ${sCurveD(st.xs, st.sBot, st.xe, st.tBot)}`, fill: "none", stroke: PAL.reorgStroke, "stroke-width": 0.9, "stroke-dasharray": "2.8 2.0" }),
        );
      }
      const w = rb.waist;
      nodes.push(
        el("rect", {
          x: w.x, y: w.y, width: w.w, height: w.h, rx: 4.5, ry: 4.5,
          fill: PAL.paperGhost, stroke: PAL.reorgStroke, "stroke-width": 1.05, "stroke-dasharray": "2.8 1.8",
        }),
        el("text", { x: w.cx, y: w.cy - 2.5, "text-anchor": "middle", "font-size": 8.4, fill: PAL.frameInk, "font-family": FONT, "pointer-events": "none" }, { text: "改" }),
        el("text", { x: w.cx, y: w.cy + 8.5, "text-anchor": "middle", "font-size": 8.4, fill: PAL.frameInk, "font-family": FONT, "pointer-events": "none" }, { text: "置" }),
      );
      const srcStr = (rb.tr.sourceNames || []).join("、");
      const tgtStr = (rb.tr.targetNames || []).join("、");
      layers.ribbons.push(g({ class: "tv-ribbon tv-reorganize tv-reorg-bundle", "data-ribbon-units": rbUnits }, nodes, {
        tip: `${rb.tr.label} 整体改置：${srcStr} → ${tgtStr}`,
      }));
      used.add("reorganize");
    } else if (rb.kind === "reorganize") {
      const { xs, xe, sTop, sBot, tTop, tBot } = rb;
      layers.ribbons.push(g({ class: "tv-ribbon tv-reorganize", "data-ribbon-units": rbUnits }, [
        el("path", { d: `M${xs},${sTop} ${sCurveD(xs, sTop, xe, tTop)} L${xe},${tBot} ${sCurveD(xe, tBot, xs, sBot)} Z`, fill: "url(#tv-reorg-grad)", stroke: "none" }),
        el("path", { d: `M${xs},${sTop} ${sCurveD(xs, sTop, xe, tTop)}`, fill: "none", stroke: PAL.reorgStroke, "stroke-width": 0.95, "stroke-dasharray": "3 2.2" }),
        el("path", { d: `M${xs},${sBot} ${sCurveD(xs, sBot, xe, tBot)}`, fill: "none", stroke: PAL.reorgStroke, "stroke-width": 0.95, "stroke-dasharray": "3 2.2" }),
      ], { tip: `${rb.tr.label} 改置：${tm.titleOf(rb.tr.sourceEntity)} → ${tm.titleOf(rb.tr.targetEntity)}` }));
      used.add("reorganize");
    } else {
      const d = `M${rb.xs},${rb.sy} ${sCurveD(rb.xs, rb.sy, rb.xe, rb.ty)}`;
      const isDuty = rb.kind === "duty" || rb.kind === "duty_shared";
      const color = isDuty ? PAL.duty : PAL.bridge;
      const dutyKey = isDuty ? String(rb.tr?.dutyName || "").trim() : "";
      const children = [
        ...(isDuty ? [el("path", {
          class: "tv-duty-hit",
          d,
          fill: "none",
          stroke: "transparent",
          "stroke-width": 11,
          "stroke-linecap": "round",
        })] : []),
        el("path", {
          class: isDuty ? "tv-duty-line" : null,
          d,
          fill: "none",
          stroke: color,
          "stroke-width": isDuty ? 1.5 : 1.0,
          "stroke-linecap": isDuty ? "round" : null,
          "stroke-dasharray": rb.kind === "duty_shared" ? "3.2 2.2" : (!isDuty ? "3 2.4" : null),
          "marker-end": isDuty && rb.isVeinFlow ? null : (isDuty ? "url(#tv-arrow-duty)" : "url(#tv-arrow)"),
        }),
      ];
      if (isDuty && rb.isVeinFlow) {
        const u = Number.isFinite(rb.arrowU) ? rb.arrowU : 0.5;
        const v = 1 - u;
        const dx = rb.xe - rb.xs;
        const cx = rb.xs + u * dx;
        const cy = v * v * v * rb.sy + 3 * v * v * u * rb.sy + 3 * v * u * u * rb.ty + u * u * u * rb.ty;
        const dy = 6 * v * u * (rb.ty - rb.sy);
        const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
        children.push(el("polygon", {
          class: "tv-duty-arrow",
          points: "-3.6,-2.7 3.8,0 -3.6,2.7",
          fill: color,
          transform: `translate(${cx.toFixed(2)},${cy.toFixed(2)}) rotate(${deg.toFixed(1)})`,
        }));
      }
      const srcName = tm.titleOf(rb.tr.sourceEntity);
      const tgtName = tm.titleOf(rb.tr.targetEntity);
      const dutyStat = dutyKey ? dutyStatsByKey.get(dutyKey) : null;
      const summaryLine = buildDutySummaryLine(dutyStat);
      const kindTitle = rb.kind === "duty_shared" ? "职事共掌" : "职事移交";
      layers.ribbons.push(g({
        class: `tv-connector tv-${rb.kind}`,
        "data-ribbon-units": rbUnits,
        "data-duty-key": dutyKey || null,
      }, children, isDuty ? {
        title: dutyKey ? `${kindTitle} · ${dutyKey}` : kindTitle,
        tip: `${rb.tr.label} · ${srcName} → ${tgtName}${rb.tr.text ? `：${rb.tr.text}` : ""}`,
        tipLines: summaryLine ? [summaryLine] : [],
        dutyHover: dutyKey ? { keys: [dutyKey] } : null,
      } : {
        tip: `${rb.tr.label} ${srcName} → ${tgtName}${rb.tr.text ? `：${rb.tr.text}` : ""}`,
      }));
      used.add(isDuty ? "duty" : "link");
    }
  }
}
