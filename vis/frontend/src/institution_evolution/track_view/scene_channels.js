/**
 * 机构沿革单体详图 · 第 ④ 层子模块：职事脉线与编制胶囊渲染（自 scene.js 机械拆分）。
 */
import { PAL } from "./palette.js";
import { buildDutyVeinFact, buildStaffCapsuleFact } from "./fact_provenance.js";

export function renderVeinsAndCapsules({
  tm, geo, width, x, tw, layers, used, extraDefs, lineages,
  el, g, clip, makeHorizGradientDef, font: FONT,
  fmtMoment, fmtSpan, nextGradId,
}) {
  // ── 4. 职事脉线（带内一律绘花青实线 + 字坐线上不断底；同构复置两段实线之间以花青虚线续连；均带独立悬停高亮与结构化浮窗）
  // fmtMoment / fmtSpan injected from scene.js
  const dutyStatsByKey = new Map();
  const ensureDutyStat = (rawLabel) => {
    const k = String(rawLabel || "").trim();
    if (!k) return null;
    if (!dutyStatsByKey.has(k)) {
      dutyStatsByKey.set(k, { count: 0, minT: Infinity, maxT: -Infinity, orgs: [], orgSet: new Set(), hostLineages: new Set(), hasFlow: false });
    }
    return dutyStatsByKey.get(k);
  };
  for (const v of geo.veins) {
    const st = ensureDutyStat(v.label);
    if (!st) continue;
    st.count += 1;
    if (Number.isFinite(v.t0)) st.minT = Math.min(st.minT, v.t0);
    if (Number.isFinite(v.t1)) st.maxT = Math.max(st.maxT, v.t1);
    const orgName = v.entityId != null ? tm.titleOf(v.entityId) : "";
    if (orgName && !st.orgSet.has(orgName)) { st.orgSet.add(orgName); st.orgs.push(orgName); }
    if (v.lineageId != null) st.hostLineages.add(String(v.lineageId));
  }
  for (const rb of geo.ribbons) {
    if (rb.kind !== "duty" && rb.kind !== "duty_shared") continue;
    const st = ensureDutyStat(rb.tr?.dutyName);
    if (!st) continue;
    st.hasFlow = true;
    for (const eid of [rb.tr.sourceEntity, rb.tr.targetEntity]) {
      const nm = eid != null ? tm.titleOf(eid) : "";
      if (nm && !st.orgSet.has(nm)) { st.orgSet.add(nm); st.orgs.push(nm); }
    }
    for (const lid of [rb.tr.source, rb.tr.target]) {
      if (lid != null) st.hostLineages.add(String(lid));
    }
  }
  const buildDutySummaryLine = (stat) => {
    if (!stat || (stat.count <= 1 && !stat.hasFlow)) return "";
    const spanTxt = Number.isFinite(stat.minT) && Number.isFinite(stat.maxT) ? `（${fmtSpan(stat.minT, stat.maxT)}）` : "";
    const orgTxt = stat.orgs.length ? ` · 涉 ${stat.orgs.slice(0, 4).join("、")}${stat.orgs.length > 4 ? ` 等${stat.orgs.length}司` : ""}` : "";
    return `全图共 ${stat.count} 段${spanTxt}${orgTxt}`;
  };

  for (const vb of geo.veinBridges || []) {
    const lin = lineages.get(vb.lineageId);
    const dutyKey = String(vb.label || "").trim();
    const stat = dutyStatsByKey.get(dutyKey);
    const orgName = vb.entityId != null ? tm.titleOf(vb.entityId) : "";
    const bridgeNodes = [];
    for (const d of vb.paths) {
      bridgeNodes.push(
        el("path", {
          class: "tv-vein-hit",
          d,
          fill: "none",
          stroke: "transparent",
          "stroke-width": 11,
          "stroke-dasharray": "9999 0",
        }),
        el("path", {
          class: "tv-vein-line",
          d,
          fill: "none",
          stroke: PAL.duty,
          "stroke-width": 1.25,
          "stroke-linecap": "round",
          "stroke-dasharray": "4 3",
          "stroke-opacity": 0.72,
        }),
      );
    }
    const gapSpan = fmtSpan(vb.t0, vb.t1);
    const summaryLine = buildDutySummaryLine(stat);
    layers.labels.push(g({
      class: "norm-duty-vein-bridge tv-vein-bridge",
      "data-lineage": vb.lineageId,
      "data-host-lineage": vb.lineageId,
      "data-duty-key": dutyKey || null,
      "data-gather-unit": lin && lin.role !== "root" && lin.role !== "frame" ? String(vb.lineageId) : null,
    }, bridgeNodes, {
      title: vb.label || "职事续连",
      tip: `原职续连 · ${orgName}${gapSpan ? `（跨越 ${gapSpan}）` : ""}`,
      tipLines: summaryLine ? [summaryLine] : [],
      dutyHover: dutyKey ? { keys: [dutyKey] } : null,
    }));
    used.add("duty_cont");
  }
  for (const v of geo.veins) {
    const lin = lineages.get(v.lineageId);
    const isCont = Boolean(v.labelSuppressed);
    const dutyKey = String(v.label || "").trim();
    const stat = dutyStatsByKey.get(dutyKey);
    const orgName = v.entityId != null ? tm.titleOf(v.entityId) : "";
    const spanTxt = fmtSpan(v.t0, v.t1);
    const veinStroke = v.isUndated ? PAL.dutyStrokeSoft : v.broadAttest ? PAL.dutyStrokeMid : PAL.duty;
    const veinSw = v.isUndated ? 1.25 : v.broadAttest ? 1.38 : 1.65;
    const veinBaseOp = v.isUndated ? 0.68 : v.broadAttest ? 0.82 : 1.0;
    const veinOpenLeft = !v.startDot && Number.isFinite(v.x0) && Number.isFinite(v.x1) && (v.x1 - v.x0) >= 24;
    let veinStrokeAttr = veinStroke;
    let veinOpAttr = veinBaseOp < 1 ? veinBaseOp : null;
    if (veinOpenLeft) {
      const vgId = `tv-vein-g-${nextGradId()}`;
      const vFadeW = Math.min(20, Math.max(8, (v.x1 - v.x0) * 0.14));
      const vStops = [
        { offset: 0, color: veinStroke, opacity: 0.08 },
        { offset: Math.min(0.45, vFadeW / (v.x1 - v.x0)), color: veinStroke, opacity: veinBaseOp },
        { offset: 1, color: veinStroke, opacity: veinBaseOp },
      ];
      extraDefs.push(makeHorizGradientDef(vgId, v.x0, v.x1, vStops));
      veinStrokeAttr = `url(#${vgId})`;
      veinOpAttr = null;
      used.add("fuzzy_fade");
    }
    const veinBoundedRanges = [];
    const nodes = [
      el("path", {
        class: "tv-vein-hit",
        d: v.d,
        fill: "none",
        stroke: "transparent",
        "stroke-width": 12,
        "stroke-linecap": "round",
      }),
      el("path", {
        class: "tv-vein-line",
        d: v.d,
        fill: "none",
        stroke: veinStrokeAttr,
        "stroke-width": veinSw,
        "stroke-opacity": veinOpAttr,
        "stroke-linecap": "round",
      }),
    ];
    const veinSpanPx = (Number.isFinite(v.x0) && Number.isFinite(v.x1)) ? Math.max(0, v.x1 - v.x0) : 0;
    if (v.startDot && Number.isFinite(v.x0) && Number.isFinite(v.y0)) {
      if (v.startBounded) {
        const rawW = v.startBounded.oneSided ? 14 : Math.max(12, x(v.startBounded.t1) - v.x0);
        const winW = Math.min(44, Math.max(12, Math.min(veinSpanPx * 0.35, rawW)));
        if (veinSpanPx >= 20) {
          nodes.push(el("rect", {
            class: "tv-bounded-window tv-bounded-window-start",
            x: v.x0 - 4, y: v.y0 - 4.2, width: winW + 4, height: 8.4, rx: 4.2,
            fill: PAL.dutySoftFill, stroke: PAL.duty, "stroke-width": 0.85, "stroke-dasharray": "2.2 1.4",
            "pointer-events": "none",
          }));
        }
        const dotX = veinSpanPx >= 20 ? (v.x0 - 2 + (winW + 2) / 2) : v.x0;
        nodes.push(el("circle", { class: "tv-vein-dot tv-vein-dot-bounded", cx: dotX, cy: v.y0, r: 2.7, fill: PAL.paper, stroke: PAL.duty, "stroke-width": 1.25 }));
        used.add("bounded");
        veinBoundedRanges.push({ ...v.startBounded, label: v.startBounded.rawTime || `${v.startBounded.t0}–${v.startBounded.t1}`, kind: "start" });
      } else {
        nodes.push(el("circle", { class: "tv-vein-dot", cx: v.x0, cy: v.y0, r: 2.5, fill: PAL.duty }));
      }
    }
    if (v.endStop && Number.isFinite(v.x1) && Number.isFinite(v.y1)) {
      if (v.endBounded) {
        const rawW = v.endBounded.oneSided ? 14 : Math.max(12, v.x1 - x(v.endBounded.t0));
        const winW = Math.min(44, Math.max(12, Math.min(veinSpanPx * 0.35, rawW)));
        if (veinSpanPx >= 20) {
          nodes.push(el("rect", {
            class: "tv-bounded-window tv-bounded-window-stop",
            x: v.x1 - winW, y: v.y1 - 4.2, width: winW + 4, height: 8.4, rx: 4.2,
            fill: PAL.stopWinFill, stroke: PAL.stop, "stroke-width": 0.85, "stroke-dasharray": "2.2 1.4",
            "pointer-events": "none",
          }));
        }
        const stopX = veinSpanPx >= 20 ? (v.x1 - winW / 2 + 1) : v.x1;
        nodes.push(el("line", { class: "tv-vein-stop tv-vein-stop-bounded", x1: stopX, y1: v.y1 - 3.6, x2: stopX, y2: v.y1 + 3.6, stroke: PAL.stop, "stroke-width": 1.85, "stroke-dasharray": "2.2 1.4" }));
        used.add("bounded");
        veinBoundedRanges.push({ ...v.endBounded, label: v.endBounded.rawTime || `${v.endBounded.t0}–${v.endBounded.t1}`, kind: "stop" });
      } else {
        nodes.push(el("line", { class: "tv-vein-stop", x1: v.x1, y1: v.y1 - 4.2, x2: v.x1, y2: v.y1 + 4.2, stroke: PAL.stop, "stroke-width": 2.0 }));
      }
    }
    if (v.broadAttest && v.boundedRange) {
      used.add("fuzzy_fade");
      veinBoundedRanges.push({ ...v.boundedRange, label: v.boundedRange.rawTime || `${v.boundedRange.t0}–${v.boundedRange.t1}`, kind: "attest" });
    }
    const labelPlacements = v.labels?.length
      ? v.labels
      : [{ x: v.labelX, y: v.labelY, avail: v.labelAvail, isNested: v.isNested }];
    if (!isCont) {
      for (const lp of labelPlacements) {
        const avail = Math.max(0, lp.avail ?? 0);
        const baseFs = 8.8;
        const minFs = 7.2;
        const fullW = tw(v.label, baseFs);
        const fs = fullW > avail && fullW > 0
          ? Math.max(minFs, Math.floor((baseFs * ((avail - 0.5) / fullW)) * 20) / 20)
          : baseFs;
        const text = clip(v.label, fs, avail, tw);
        if (text && (text === v.label || text.length >= 3)) {
          // 职事名直接坐落于完整贯通的花青脉线正上方，不再用白底遮罩截断线条
          nodes.push(el("text", { class: "tv-vein-label", x: lp.x, y: lp.y - 3.2, "text-anchor": "middle", "font-size": fs, fill: PAL.dutyText, "fill-opacity": v.isUndated ? 0.72 : (v.broadAttest ? 0.86 : null), "font-family": FONT }, { text }));
        }
      }
    }
    const edgeTags = [];
    if (v.startDot) edgeTags.push(v.startBounded ? `始掌·${v.startBounded.rawTime || `${v.startBounded.t0}–${v.startBounded.t1}`}` : "始见/增设");
    if (v.endStop) edgeTags.push(v.endBounded ? `罢掌·${v.endBounded.rawTime || `${v.endBounded.t0}–${v.endBounded.t1}`}` : "撤回/罢废");
    if (v.broadAttest) edgeTags.push(`模糊时期见存${v.rawTime ? `·${v.rawTime}` : ""}`);
    if (v.isUndated) edgeTags.push("职事时间未载");
    if (v.fadeRight) edgeTags.push("续存至图末");
    if (isCont) edgeTags.push("同前延续");
    const tipLines = [];
    const summaryLine = buildDutySummaryLine(stat);
    if (summaryLine) tipLines.push(summaryLine);
    if (v.overflow.length) tipLines.push(`同带另有：${v.overflow.join("、")}`);
    layers.labels.push(g({
      class: `norm-duty-vein tv-vein${v.broadAttest ? " is-duty-bounded-attest" : ""}${v.isUndated ? " is-duty-undated" : ""}`,
      "data-lineage": v.lineageId,
      "data-host-lineage": v.lineageId,
      "data-duty-key": dutyKey || null,
      "data-gather-unit": lin && lin.role !== "root" && lin.role !== "frame" ? String(v.lineageId) : null,
      mask: v.fadeRight ? "url(#tv-right-fade)" : null,
    }, nodes, {
      title: v.label || "职事",
      tip: `${orgName || "机构"}${spanTxt ? ` · ${spanTxt}` : ""}${edgeTags.length ? `（${edgeTags.join(" · ")}）` : ""}`,
      tipLines,
      factInspect: buildDutyVeinFact(tm, v),
      dutyHover: dutyKey ? { keys: [dutyKey] } : null,
      ...(veinBoundedRanges.length ? { boundedHover: veinBoundedRanges } : {}),
    }));
    used.add("duty");
  }

  // ── 5. 编制胶囊（方案 C · 对称圆徽印 + 同机构虚线续连 + 复置窄段瘦身去省略号 + 同机构悬停联动）
  const staffKeyOf = (hostLinId, officialId) => (hostLinId != null ? `${hostLinId}:${officialId}` : String(officialId));
  const staffStatsByKey = new Map();
  const sortedCapsForStat = [...geo.capsules].sort((a, b) => (a.t0 ?? a.span.start ?? 0) - (b.t0 ?? b.span.start ?? 0));
  for (const c of sortedCapsForStat) {
    const sk = staffKeyOf(c.host?.id, c.item.official);
    if (!staffStatsByKey.has(sk)) {
      staffStatsByKey.set(sk, { count: 0, minT: Infinity, maxT: -Infinity, orgs: [], orgSet: new Set(), quotas: [] });
    }
    const st = staffStatsByKey.get(sk);
    st.count += 1;
    const ct0 = c.t0 ?? c.span.start, ct1 = c.t1 ?? c.span.end;
    if (Number.isFinite(ct0)) st.minT = Math.min(st.minT, ct0);
    if (Number.isFinite(ct1)) st.maxT = Math.max(st.maxT, ct1);
    const orgName = c.item.org != null ? tm.titleOf(c.item.org) : "";
    if (orgName && !st.orgSet.has(orgName)) { st.orgSet.add(orgName); st.orgs.push(orgName); }
    const q = c.span.quota;
    if (q != null && q !== "" && st.quotas.at(-1) !== String(q)) st.quotas.push(String(q));
  }
  const buildStaffSummaryLines = (stat) => {
    const lines = [];
    if (stat && stat.count > 1) {
      const totalSpan = Number.isFinite(stat.minT) && Number.isFinite(stat.maxT) ? `（${fmtSpan(stat.minT, stat.maxT)}）` : "";
      lines.push(`本司共 ${stat.count} 段${totalSpan}`);
    }
    if (stat && stat.quotas.length > 1) {
      if (stat.quotas.length <= 4) {
        lines.push(`员额演变：${stat.quotas.map((q) => `${q}员`).join(" → ")}`);
      } else {
        const uniqQuotas = [...new Set(stat.quotas)];
        lines.push(`各段员额：${uniqQuotas.map((q) => `${q}员`).join(" / ")}`);
      }
    }
    return lines;
  };
  for (const sb of geo.staffBridges || []) {
    const staffKey = staffKeyOf(sb.lineageId, sb.official);
    const stat = staffStatsByKey.get(staffKey);
    if (sb.kind === "same_org") {
      const lin = lineages.get(sb.lineageId);
      const orgName = sb.org != null ? tm.titleOf(sb.org) : "";
      const gapSpan = fmtSpan(sb.t0, sb.t1);
      const bridgeNodes = [];
      for (const d of sb.paths) {
        bridgeNodes.push(
          el("path", {
            class: "tv-staff-hit",
            d,
            fill: "none",
            stroke: "transparent",
            "stroke-width": 11,
            "stroke-dasharray": "9999 0",
          }),
          el("path", {
            class: "tv-staff-bridge-line",
            d,
            fill: "none",
            stroke: sb.isClerk ? PAL.clerkStroke : PAL.staffStroke,
            "stroke-width": 1.25,
            "stroke-linecap": "round",
            "stroke-dasharray": "4 3",
            "stroke-opacity": 0.68,
          }),
        );
      }
      layers.labels.push(g({
        class: `tv-staff-bridge tv-staff-bridge-same${sb.isClerk ? " is-clerk" : ""}`,
        "data-lineage": sb.lineageId,
        "data-host-lineage": sb.lineageId,
        "data-staff-key": staffKey,
        "data-gather-unit": lin && lin.role !== "root" && lin.role !== "frame" ? String(sb.lineageId) : null,
      }, bridgeNodes, {
        title: sb.title || "同职续连",
        tip: `同职续连 · ${orgName}${gapSpan ? `（跨越 ${gapSpan}）` : ""}`,
        tipLines: buildStaffSummaryLines(stat),
        entityId: sb.official,
        staff: true,
        staffHover: { keys: [staffKey] },
      }));
      used.add("staff_cont");
    }
  }
  for (const c of geo.capsules) {
    const w = c.strokeWidth ?? 10.2;
    const linecap = c.openStart || c.openEnd ? "butt" : "round";
    const staffKey = staffKeyOf(c.host?.id, c.item.official);
    const stat = staffStatsByKey.get(staffKey);
    const orgName = c.item.org != null ? tm.titleOf(c.item.org) : "";
    const spanTxt = fmtSpan(c.t0 ?? c.span.start, c.t1 ?? c.span.end);
    const hasOneCap = Boolean(c.openStart) !== Boolean(c.openEnd);
    const capX = c.openStart ? c.x1 : c.x0, capY = c.openStart ? c.yEnd : c.y;
    const capEx = c.existence || [];
    const isPurePossibleCap = Boolean(c.isPurePossible);
    const capPresumedRanges = !isPurePossibleCap
      ? capEx.filter((e) => e.state === "presumed" || e.state === "weak").sort((a, b) => a.start - b.start)
      : [];
    const capPossibleRanges = !isPurePossibleCap && !c.bends
      ? capEx.filter((e) => e.state === "possible").sort((a, b) => a.start - b.start)
      : [];
    const isClerk = Boolean(c.isClerk);
    const isInferredClerk = isClerk && Boolean(c.staffRoleInferred);
    const cStroke = isClerk ? PAL.clerkStroke : PAL.staffStroke;
    const cFill = isClerk ? PAL.clerkFill : PAL.staffFill;
    const cText = isClerk ? PAL.clerkText : PAL.staffText;
    const cOuterRing = isClerk ? PAL.clerkOuterRing : PAL.staffOuterRing;
    const cPossibleText = isClerk ? PAL.clerkPossibleText : PAL.staffPossibleText;
    const cBoundedWinFill = isClerk ? PAL.clerkWinFill : PAL.staffWinFill;
    const cBoundedWinStroke = isClerk ? PAL.clerkWinStroke : PAL.staffWinStroke;
    const badgeChar = isClerk ? "吏" : "官";
    const rCap = w / 2 + 0.45;
    const yTop = c.y - rCap;
    const yBot = c.y + rCap;
    const capNodes = [
      el("path", { class: "tv-staff-hit", d: c.d, fill: "none", stroke: "transparent", "stroke-width": Math.max(16, w + 6), "stroke-linecap": "round" }),
      ...(Math.abs(c.x1 - c.x0) < 2 ? [el("circle", { class: "tv-staff-hit", cx: c.x0, cy: c.y, r: 8, fill: "transparent" })] : []),
    ];

    const canUseStraightModel = !c.bends && (c.x1 - c.x0) >= 2;
    let startWinX1 = null;
    let endWinX0 = null;
    let handledRightFade = false;
    let capBodyExistence = null;

    if (canUseStraightModel) {
      const spanPx = c.x1 - c.x0;
      const hasStartWin = !c.openStart && c.startAttested && Boolean(c.startBounded) && spanPx >= 22;
      const hasEndWin = !c.openEnd && c.endAbolished && Boolean(c.endBounded) && spanPx >= 22;
      if (hasStartWin) {
        const rawX1 = c.startBounded.oneSided ? (c.x0 + 16) : x(c.startBounded.t1);
        const maxX1 = c.x1 - (hasEndWin ? 34 : 18);
        if (maxX1 >= c.x0 + 13) {
          startWinX1 = Math.max(c.x0 + 13, Math.min(maxX1, Math.min(c.x0 + 56, rawX1)));
        }
      }
      if (hasEndWin) {
        const rawX0 = c.endBounded.oneSided ? (c.x1 - 16) : x(c.endBounded.t0);
        const minX0 = startWinX1 != null ? (startWinX1 + 16) : (c.x0 + 18);
        if (minX0 <= c.x1 - 13) {
          endWinX0 = Math.min(c.x1 - 13, Math.max(minX0, Math.max(c.x1 - 56, rawX0)));
        }
      }

      const leftUnattested = !c.openStart && !c.startAttested;
      const decayStartT = capPresumedRanges.length ? Math.min(...capPresumedRanges.map((s) => s.start)) : null;
      const decayEndT = capPresumedRanges.length ? Math.max(...capPresumedRanges.map((s) => s.end)) : null;
      const hasTailDecay = Boolean(decayEndT != null && !c.endAbolished && !c.openEnd && x(decayEndT) >= c.x1 - 6);
      const rightOpenFade = !c.openEnd && !c.endAbolished && (hasTailDecay || Boolean(c.fadeRight));
      if (rightOpenFade) handledRightFade = true;

      const leftShape = startWinX1 != null ? "flat" : (c.openStart || leftUnattested) ? "open" : "round";
      const rightShape = endWinX0 != null ? "flat" : (c.openEnd || rightOpenFade) ? "open" : "round";
      const bodyX0 = startWinX1 != null ? startWinX1 : c.openStart ? c.x0 : leftUnattested ? (c.x0 - rCap) : c.x0;
      const bodyX1 = endWinX0 != null ? endWinX0 : c.openEnd ? c.x1 : rightOpenFade ? (c.x1 + rCap) : c.x1;
      const visX0 = leftShape === "round" ? (bodyX0 - rCap) : bodyX0;
      const visX1 = rightShape === "round" ? (bodyX1 + rCap) : bodyX1;
      const visW = Math.max(1, visX1 - visX0);

      // 已由方案 B 起始浅窗覆盖的 possible 区间不再重复淡化
      const residualPossible = capPossibleRanges
        .map((seg) => [Math.max(visX0, x(seg.start)), Math.min(visX1, x(seg.end))])
        .filter(([a, b]) => b - a >= 5);
      const decayX0 = decayStartT != null ? Math.max(visX0, Math.min(visX1, x(decayStartT))) : null;
      const weakSeg = capPresumedRanges.find((s) => s.state === "weak");
      const weakX0 = weakSeg ? Math.max(visX0, Math.min(visX1, x(weakSeg.start))) : null;

      if (isPurePossibleCap || leftUnattested || rightOpenFade || residualPossible.length || capPresumedRanges.length) {
        used.add("fuzzy_fade");
      }
      if (capPresumedRanges.length) {
        capBodyExistence = capPresumedRanges.some((s) => s.state === "presumed") ? "presumed" : "weak";
      } else if (isPurePossibleCap || residualPossible.length) {
        capBodyExistence = "possible";
      }

      const needsGradient = isPurePossibleCap || leftUnattested || rightOpenFade || residualPossible.length > 0 || capPresumedRanges.length > 0;
      let bodyFillAttr = cFill;
      let bodyStrokeAttr = cStroke;

      if (needsGradient && visW > 1) {
        const fadeInW = leftUnattested ? Math.min(24, Math.max(9, visW * 0.15)) : 0;
        const fadeOutW = (c.fadeRight && !hasTailDecay) ? Math.min(26, Math.max(10, visW * 0.18)) : 0;
        const leftRamp = (px) => (fadeInW > 0 ? Math.max(0, Math.min(1, (px - visX0) / fadeInW)) : 1);
        const rightRamp = (px) => (fadeOutW > 0 ? Math.max(0, Math.min(1, (visX1 - px) / fadeOutW)) : 1);

        const stateAlpha = (px) => {
          if (isPurePossibleCap) return { f: 0.78, s: 0.70 };
          if (capPresumedRanges.length && decayX0 != null && px >= decayX0 - 0.5) {
            if (hasTailDecay) {
              const decaySpan = Math.max(1, visX1 - decayX0);
              const t = Math.max(0, Math.min(1, (px - decayX0) / decaySpan));
              const attestedAtLeft = Boolean(c.openStart || c.startAttested);
              const startF = (decayX0 <= visX0 + 2 && !attestedAtLeft) ? 0.62 : 0.98;
              const startS = (decayX0 <= visX0 + 2 && !attestedAtLeft) ? 0.58 : 0.96;
              if (weakSeg) {
                const endF = 0.06, endS = 0.14;
                const midT = (weakX0 != null && weakX0 > decayX0 + 6 && weakX0 < visX1 - 6)
                  ? (weakX0 - decayX0) / decaySpan
                  : 0.52;
                if (t <= midT) {
                  const u = midT > 0 ? t / midT : 1;
                  return { f: startF + (0.48 - startF) * u, s: startS + (0.46 - startS) * u };
                }
                const u = midT < 1 ? (t - midT) / (1 - midT) : 1;
                return { f: 0.48 + (endF - 0.48) * u, s: 0.46 + (endS - 0.46) * u };
              }
              return { f: startF + (0.26 - startF) * t, s: startS + (0.34 - startS) * t };
            }
            const inSeg = capPresumedRanges.find((seg) => px >= x(seg.start) - 0.5 && px <= x(seg.end) + 0.5);
            if (inSeg) return inSeg.state === "weak" ? { f: 0.24, s: 0.28 } : { f: 0.54, s: 0.52 };
          }
          for (const [pa, pb] of residualPossible) {
            if (px >= pa - 0.5 && px <= pb + 0.5) return { f: 0.78, s: 0.70 };
          }
          return { f: 1.0, s: 1.0 };
        };

        const rawPts = [visX0, visX1];
        if (fadeInW > 0) rawPts.push(visX0 + fadeInW);
        if (fadeOutW > 0) rawPts.push(visX1 - fadeOutW);
        for (const [pa, pb] of residualPossible) {
          rawPts.push(pa, Math.max(visX0, pa - 7), Math.min(visX1, pa + 7), Math.max(visX0, pb - 7), pb, Math.min(visX1, pb + 7));
        }
        if (decayX0 != null) rawPts.push(Math.max(visX0, decayX0 - 4), decayX0);
        if (weakX0 != null) rawPts.push(weakX0);
        if (!hasTailDecay) {
          for (const seg of capPresumedRanges) {
            const sa = x(seg.start), sb = x(seg.end);
            rawPts.push(Math.max(visX0, sa - 6), sa, Math.min(visX1, sa + 6), Math.max(visX0, sb - 6), sb, Math.min(visX1, sb + 6));
          }
        }
        const pts = [...new Set(rawPts.map((p) => Math.max(visX0, Math.min(visX1, p))).map((p) => Math.round(p * 10) / 10))].sort((a, b) => a - b);
        const fStops = [];
        const sStops = [];
        for (const px of pts) {
          const off = (px - visX0) / visW;
          const lr = leftRamp(px);
          const rr = rightRamp(px);
          const st = stateAlpha(px);
          fStops.push({ offset: off, color: cFill, opacity: lr * st.f * rr });
          sStops.push({ offset: off, color: cStroke, opacity: lr * st.s * rr });
        }
        const fgId = "tv-cap-fg-" + extraDefs.length;
        extraDefs.push(makeHorizGradientDef(fgId, visX0, visX1, fStops));
        const sgId = "tv-cap-sg-" + extraDefs.length;
        extraDefs.push(makeHorizGradientDef(sgId, visX0, visX1, sStops));
        bodyFillAttr = `url(#${fgId})`;
        bodyStrokeAttr = `url(#${sgId})`;
      }

      const rightArc = rightShape === "round" ? `A${rCap},${rCap} 0 0 1 ${bodyX1},${yBot}` : `L${bodyX1},${yBot}`;
      const leftArc = leftShape === "round" ? `A${rCap},${rCap} 0 0 1 ${bodyX0},${yTop} Z` : "Z";
      const fillD = `M${bodyX0},${yTop} L${bodyX1},${yTop} ${rightArc} L${bodyX0},${yBot} ${leftArc}`;
      let strokeD;
      if (leftShape === "round" && rightShape === "round") {
        strokeD = fillD;
      } else if (leftShape === "round") {
        strokeD = `M${bodyX1},${yTop} L${bodyX0},${yTop} A${rCap},${rCap} 0 0 0 ${bodyX0},${yBot} L${bodyX1},${yBot}`;
      } else if (rightShape === "round") {
        strokeD = `M${bodyX0},${yTop} L${bodyX1},${yTop} A${rCap},${rCap} 0 0 1 ${bodyX1},${yBot} L${bodyX0},${yBot}`;
      } else {
        strokeD = `M${bodyX0},${yTop} L${bodyX1},${yTop} M${bodyX0},${yBot} L${bodyX1},${yBot}`;
      }

      // 1) 主体色带（单条连续填充 + 边线，零蚂蚁虚线、零硬切竖墙）
      capNodes.push(
        el("path", {
          class: `tv-staff-body-fill${isPurePossibleCap ? " tv-staff-faded" : ""}`,
          d: fillD,
          fill: bodyFillAttr,
          stroke: "none",
          "data-existence": capBodyExistence,
        }),
        el("path", {
          class: `tv-staff-border${isPurePossibleCap ? " tv-staff-faded" : ""}`,
          d: strokeD,
          fill: "none",
          stroke: bodyStrokeAttr,
          "stroke-width": 1.05,
          "data-existence": capBodyExistence,
        }),
      );
      // 末次确载点微圆标（仅在底边轻点提示衰减起点，不画打断色带的硬竖线）
      if (hasTailDecay && decayX0 != null && decayX0 > visX0 + 18 && decayX0 < visX1 - 18) {
        capNodes.push(el("circle", {
          class: "tv-staff-decay-anchor",
          cx: decayX0, cy: yBot, r: 1.45,
          fill: cStroke, "fill-opacity": 0.55,
          "pointer-events": "none",
        }));
      }

      // 2) 方案 B · 起始模糊区间浅窗端帽（实段 + 浅梅/浅灰虚边设窗）
      if (startWinX1 != null) {
        const swD = `M${c.x0},${yTop} L${startWinX1},${yTop} L${startWinX1},${yBot} L${c.x0},${yBot} A${rCap},${rCap} 0 0 1 ${c.x0},${yTop} Z`;
        capNodes.push(
          el("path", {
            class: "tv-bounded-window tv-bounded-window-start",
            d: swD,
            fill: cBoundedWinFill,
            stroke: cBoundedWinStroke,
            "stroke-width": 1.0,
            "stroke-dasharray": "2.4 1.6",
          }),
          el("line", {
            x1: startWinX1, y1: yTop, x2: startWinX1, y2: yBot,
            stroke: cStroke, "stroke-width": 0.85, "stroke-opacity": 0.42,
            "pointer-events": "none",
          }),
        );
      }

      // 3) 方案 B · 终止模糊区间浅窗端帽（实段 + 浅朱砂虚边罢窗）
      if (endWinX0 != null) {
        const ewD = `M${endWinX0},${yTop} L${c.x1},${yTop} A${rCap},${rCap} 0 0 1 ${c.x1},${yBot} L${endWinX0},${yBot} Z`;
        capNodes.push(
          el("path", {
            class: "tv-bounded-window tv-bounded-window-stop",
            d: ewD,
            fill: PAL.stopWinFill,
            stroke: PAL.stop,
            "stroke-width": 1.0,
            "stroke-dasharray": "2.4 1.6",
          }),
          el("line", {
            x1: endWinX0, y1: yTop, x2: endWinX0, y2: yBot,
            stroke: PAL.stop, "stroke-width": 0.85, "stroke-opacity": 0.4,
            "pointer-events": "none",
          }),
        );
      }
    } else {
      // 弯折胶囊或极短点锚：延续厚描边几何，并对其中的推定续存段使用连续渐变淡化
      let bStrokeAttr = cStroke;
      let bFillAttr = cFill;
      if (isPurePossibleCap || capPresumedRanges.length) {
        used.add("fuzzy_fade");
        capBodyExistence = capPresumedRanges.length
          ? (capPresumedRanges.some((s) => s.state === "presumed") ? "presumed" : "weak")
          : "possible";
        if (c.x1 - c.x0 > 2 && capPresumedRanges.length) {
          const bx0 = c.x0 - (c.openStart ? 0 : rCap);
          const bx1 = c.x1 + (c.openEnd ? 0 : rCap);
          const d0 = Math.max(bx0, x(capPresumedRanges[0].start));
          const span = Math.max(1, bx1 - bx0);
          const t0 = Math.max(0, Math.min(0.95, (d0 - bx0) / span));
          const endOp = capPresumedRanges.some((s) => s.state === "weak") ? 0.18 : 0.38;
          const sgId = "tv-bcap-sg-" + extraDefs.length;
          extraDefs.push(makeHorizGradientDef(sgId, bx0, bx1, [
            { offset: 0, color: cStroke, opacity: 1 },
            { offset: t0, color: cStroke, opacity: 1 },
            { offset: 1, color: cStroke, opacity: endOp },
          ]));
          const fgId = "tv-bcap-fg-" + extraDefs.length;
          extraDefs.push(makeHorizGradientDef(fgId, bx0, bx1, [
            { offset: 0, color: cFill, opacity: 1 },
            { offset: t0, color: cFill, opacity: 1 },
            { offset: 1, color: cFill, opacity: endOp },
          ]));
          bStrokeAttr = `url(#${sgId})`;
          bFillAttr = `url(#${fgId})`;
        }
      }
      capNodes.push(
        el("path", { class: "tv-staff-border", d: c.d, fill: "none", stroke: bStrokeAttr, "stroke-width": w + 2, "stroke-linecap": linecap, "stroke-opacity": isPurePossibleCap ? 0.72 : null, "data-existence": capBodyExistence }),
        ...(hasOneCap ? [el("circle", { class: "tv-staff-border", cx: capX, cy: capY, r: w / 2 + 1, fill: bStrokeAttr })] : []),
        el("path", { class: "tv-staff-fill", d: c.d, fill: "none", stroke: bFillAttr, "stroke-width": w, "stroke-linecap": linecap, "stroke-opacity": isPurePossibleCap ? 0.8 : null }),
        ...(hasOneCap ? [el("circle", { class: "tv-staff-fill", cx: capX, cy: capY, r: w / 2, fill: bFillAttr })] : []),
      );
    }
    const nodes = capNodes;
    const capBoundedRanges = [];
    // #18 增置起徽：确切用实双环「官/吏」；bounded 区间模糊用方案 B 浅窗居中虚外环「官/吏」
    if (!c.openStart && c.startAttested) {
      if (c.startBounded) {
        used.add("bounded");
        capBoundedRanges.push({ ...c.startBounded, label: c.startBounded.rawTime || `${c.startBounded.t0}–${c.startBounded.t1}`, kind: "start" });
        const startBadgeX = startWinX1 != null
          ? Math.max(c.x0 + 0.5, Math.min(startWinX1 - 6.5, ((c.x0 - rCap * 0.4) + startWinX1) / 2))
          : (c.x0 + 0.5);
        nodes.push(
          el("circle", { class: "tv-staff-start-bounded", cx: startBadgeX, cy: c.y, r: 5.9, fill: PAL.paperCream, stroke: cStroke, "stroke-width": 1.1, "stroke-dasharray": "2.2 1.3" }),
          el("circle", { cx: startBadgeX, cy: c.y, r: 3.9, fill: cStroke, "fill-opacity": 0.92 }),
          el("text", { x: startBadgeX, y: c.y + 2.0, "text-anchor": "middle", "font-size": 5.3, fill: PAL.white, "font-family": FONT, "font-weight": 700 }, { text: badgeChar }),
        );
      } else {
        nodes.push(
          el("circle", { cx: c.x0 + 0.5, cy: c.y, r: 6.1, fill: PAL.paperCream, stroke: cOuterRing, "stroke-width": 1.35, ...(isInferredClerk ? { "stroke-dasharray": "2.2 1.3", class: "tv-staff-role-inferred" } : {}) }),
          el("circle", { cx: c.x0 + 0.5, cy: c.y, r: 4.3, fill: cStroke }),
          el("text", { x: c.x0 + 0.5, y: c.y + 2.2, "text-anchor": "middle", "font-size": 5.6, fill: PAL.white, "font-family": FONT, "font-weight": 700 }, { text: badgeChar }),
        );
      }
    } else if (!c.openStart) {
      // 起年未载 / 既存胶囊：左端自然淡入，内嵌单实心圆「官/吏」身份标（与 #18 双环「官/吏」增置起徽区分）
      const idX = c.x0 + 2.0;
      nodes.push(
        el("circle", { cx: idX, cy: c.y, r: 4.5, fill: cStroke, "fill-opacity": isPurePossibleCap ? 0.78 : 0.92, ...(isInferredClerk ? { stroke: cOuterRing, "stroke-width": 1.0, "stroke-dasharray": "2.0 1.2", class: "tv-staff-role-inferred" } : {}) }),
        el("text", { x: idX, y: c.y + 2.3, "text-anchor": "middle", "font-size": 5.7, fill: PAL.white, "font-family": FONT, "font-weight": 700 }, { text: badgeChar }),
      );
    }
    // #19 省罢止徽：确切用实红圆白 ×；bounded 区间模糊用方案 B 浅朱砂虚边罢窗 + 居中空心红环 ×
    if (!c.openEnd && c.endAbolished) {
      const ex = c.x1 - 0.5;
      const ey = c.yEnd ?? c.y;
      if (c.endBounded) {
        used.add("bounded");
        capBoundedRanges.push({ ...c.endBounded, label: c.endBounded.rawTime || `${c.endBounded.t0}–${c.endBounded.t1}`, kind: "stop" });
        const stopBadgeX = endWinX0 != null
          ? Math.min(c.x1 - 0.5, Math.max(endWinX0 + 6.2, (endWinX0 + (c.x1 + rCap * 0.4)) / 2))
          : ex;
        nodes.push(
          el("circle", { class: "tv-staff-stop-bounded", cx: stopBadgeX, cy: ey, r: 4.7, fill: PAL.paperCream, stroke: PAL.stop, "stroke-width": 1.15 }),
          el("path", { d: `M${stopBadgeX - 1.85},${ey - 1.85} L${stopBadgeX + 1.85},${ey + 1.85} M${stopBadgeX + 1.85},${ey - 1.85} L${stopBadgeX - 1.85},${ey + 1.85}`, fill: "none", stroke: PAL.stop, "stroke-width": 1.25, "stroke-linecap": "round" }),
        );
      } else {
        nodes.push(
          el("circle", { cx: ex, cy: ey, r: 4.5, fill: PAL.stop }),
          el("path", { d: `M${ex - 1.9},${ey - 1.9} L${ex + 1.9},${ey + 1.9} M${ex + 1.9},${ey - 1.9} L${ex - 1.9},${ey + 1.9}`, fill: "none", stroke: PAL.white, "stroke-width": 1.25, "stroke-linecap": "round" }),
        );
      }
    }
    let capAvail = Math.max(0, c.labelAvail ?? (c.x1 - c.x0 - 12));
    let capLabelX = c.labelX ?? ((c.x0 + c.x1) / 2 + 3);
    if (startWinX1 != null || endWinX0 != null) {
      const effL = startWinX1 != null ? (startWinX1 + 4) : (c.x0 + (c.openStart ? 1.5 : (c.startAttested ? 7.4 : 6.4)));
      const effR = endWinX0 != null ? (endWinX0 - 4) : (c.x1 - (c.openEnd ? 1.5 : (c.fadeRight ? 22 : (c.endAbolished ? 7.0 : -1.5))));
      capAvail = Math.max(0, Math.min(capAvail, effR - effL - 1));
      capLabelX = (effL + effR) / 2;
    }
    const quotaSuffix = c.span.quota ? ` ${c.span.quota}员` : "";
    const quotaOnly = c.span.quota ? `${c.span.quota}员` : "";
    const fullCapText = `${c.item.title}${quotaSuffix}`;
    const capBaseFs = Math.min(9, Math.max(7.4, Math.floor((w - 0.6) * 20) / 20));
    const capMinFs = 6.6;
    const fitShort = (txt) => {
      if (!txt || !(capAvail > 4)) return { text: "", fs: capBaseFs };
      const w0 = tw(txt, capBaseFs);
      const fs = w0 > capAvail && w0 > 0
        ? Math.max(capMinFs, Math.floor((capBaseFs * ((capAvail - 0.5) / w0)) * 20) / 20)
        : capBaseFs;
      if (tw(txt, fs) <= capAvail + 1.5) return { text: txt, fs };
      return { text: clip(txt, fs, capAvail, tw), fs };
    };
    let capFs = capBaseFs;
    let label = "";
    if (c.labelCompact) {
      // 方案 C · 同机构虚线串起的窄段：优先干爽显示员额（1员 / 3员）；无员额时保留 2 字简称，避免留空白胶囊
      if (quotaOnly) {
        const fitted = fitShort(quotaOnly);
        label = fitted.text;
        capFs = fitted.fs;
      } else if (capAvail >= 11) {
        const stem = String(c.item.title || "").slice(0, capAvail >= 16 ? 2 : 1);
        const fitted = fitShort(stem);
        label = fitted.text;
        capFs = fitted.fs;
      }
    } else {
      const fullCapW = tw(fullCapText, capBaseFs);
      capFs = fullCapW > capAvail && fullCapW > 0
        ? Math.max(7.2, Math.floor((capBaseFs * ((capAvail - 0.5) / fullCapW)) * 20) / 20)
        : capBaseFs;
      label = clip(fullCapText, capFs, capAvail, tw);
      if (quotaSuffix && label !== fullCapText) {
        const qW = tw(quotaSuffix, capFs);
        const titleBudget = capAvail - qW;
        const clippedTitle = titleBudget > capFs * 2.2 ? clip(c.item.title, capFs, titleBudget, tw) : "";
        if (clippedTitle) label = `${clippedTitle}${quotaSuffix}`;
      }
      // 极窄首段若放不下「官名 + 省略号」，有员额必退回显示「N员」，无员额退回 1-2 字简称，绝不留空壳胶囊
      if (!label && quotaOnly) {
        const fitted = fitShort(quotaOnly);
        label = fitted.text;
        capFs = fitted.fs;
      } else if (!label && capAvail >= 11) {
        const stem = String(c.item.title || "").slice(0, capAvail >= 16 ? 2 : 1);
        const fitted = fitShort(stem);
        label = fitted.text;
        capFs = fitted.fs;
      }
    }
    if (label) nodes.push(el("text", { class: "tv-staff-label", x: capLabelX, y: (c.labelY ?? c.y) + capFs * 0.35, "text-anchor": "middle", "font-size": capFs, fill: isPurePossibleCap ? cPossibleText : cText, "font-family": FONT }, { text: label }));
    const stateTags = [];
    if (isClerk) stateTags.push("吏员");
    if (c.startAttested) stateTags.push(c.startBounded ? `增置·${c.startBounded.rawTime || `${c.startBounded.t0}–${c.startBounded.t1}`}` : "增置");
    if (c.endAbolished) stateTags.push(c.endBounded ? `省罢·${c.endBounded.rawTime || `${c.endBounded.t0}–${c.endBounded.t1}`}` : "省罢");
    if (isPurePossibleCap) stateTags.push("模糊时期见存");
    else if (capPresumedRanges.length) stateTags.push("含推定续存段");
    if (c.fadeRight) stateTags.push("续存至图末");
    if (c.labelCompact) stateTags.push("同职续连");
    const tipLines = buildStaffSummaryLines(stat);
    layers.labels.push(g({
      class: `tv-staff${isClerk ? " is-clerk" : ""}${isPurePossibleCap ? " is-staff-possible" : ""}`,
      "data-entity-id": c.item.official,
      "data-staff-key": staffKey,
      "data-host-lineage": c.host?.id ?? null,
      "data-gather-unit": c.host && c.host.role !== "root" && c.host.role !== "frame" ? String(c.host.id) : null,
      mask: (c.fadeRight && !handledRightFade) ? "url(#tv-right-fade)" : null,
    }, nodes, {
      title: `${c.item.title}${c.span.quota ? ` · ${c.span.quota}员` : ""}`,
      tip: `${orgName || "机构"}${spanTxt ? ` · ${spanTxt}` : ""}${stateTags.length ? `（${stateTags.join(" · ")}）` : ""}`,
      tipLines,
      entityId: c.item.official,
      staff: true,
      factInspect: buildStaffCapsuleFact(tm, c, { part: "body" }),
      staffHover: { keys: [staffKey] },
      ...(capBoundedRanges.length ? { boundedHover: capBoundedRanges } : {}),
    }));
    used.add(isClerk ? "clerk" : "staff");
  }
  return { dutyStatsByKey, buildDutySummaryLine };
}
