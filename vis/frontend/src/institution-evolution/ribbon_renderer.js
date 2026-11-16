/**
 * 机构沿革丝带图主色带、家族外框、分合切口及展开编制细带渲染模块。
 */
import "./ribbon_layout.js";

export function renderBandsAndStaff({ measureOnly, model, focusKeep, shownStart, undatedList, rootHistoryOrgs, shownRange, viewWidth, zoomedStart, plotLeft, right, ROOT_X, linearScale, width, x, invert, available, warp, zoomed, viewLeft, summaryRows, footerGap, HISTORY_H, phaseTop, headerPhases, rootStripOrgs, phasesInStrip, phaseH, rootSelected, rootStaffRows, ROOT_STRIP_BASE, stripH, ROOT_STRIP_H, NOTES_BELOW, ROOT_STRIP_GEOMETRY, bands, itemByOrg, laneBand, layoutBottom, listCells, font, rowH, left, rightEdge, listHeight, bottom, TOP_TRIM, axisY, height, defs, phaseGradient, hatch, chartFrame, root, hoverDetails, gridLayer, branchLayer, bandLayer, itemLayer, linkLayer, textLayer, overlay, phaseTooltipOf }) {
  const trunk = bands[0];
  const titleSpans = new Map();

  // 后设的色带平头起笔，设立年份见 ▲ 注记

  // Parent contours come from the active descendant set at each event boundary.
  // Unknown-date spans keep the source data's extent; no dates are inferred here.
  function familyBottom(band, root, moment, base) {
    const active = new Set([root.id]);
    for (let changed = true; changed;) {
      changed = false;
      for (const item of band.items) {
        if (!isUndatedMember(item.org) && !active.has(item.org.id) && item.org.intervals.some((span) =>
          span.start <= moment && moment < span.end && span.parents.some((id) => active.has(id)))) {
          active.add(item.org.id); changed = true;
        }
      }
    }
    const occupied = band.items.filter((item) => active.has(item.org.id) && item.org.id !== root.id);
    // A merged member occupies its incoming pair's center and combined height.
    for (const link of model.links) {
      if (link.moment > moment || !active.has(link.target)) continue;
      const source = itemByOrg.get(link.source);
      const target = itemByOrg.get(link.target);
      // 来源此刻仍存在（只是分出，没有被并掉）的，那一行仍归来源自己，不算进本组框
      const sourceAlive = source?.org.intervals.some((span) => span.start <= moment && moment < span.end);
      if (source?.band === band && target?.band === band && Math.abs(source.row0 - target.row0) === 1 && !sourceAlive) occupied.push(source);
    }
    return Math.max(base, ...occupied.map((item) => item.y + item.h + 3));
  }

  function familyPath(band, root, interval, top, base, ease = {}) {
    // flat：只画上级自己那一行，不往下伸去包下级（聚焦时用，见画组框处）
    const sections = familyTemporalSections(band.items, root.id, interval).map(section => ({
      a: x(section.start), b: x(section.end),
      bottom: ease.flat ? base : familyBottom(band, root, section.start, base),
    }));
    // box：外边框画成一个整的长方形，底边取整段里最深的那一行（不随年份上下折）
    if (ease.box && sections.length) {
      const deepest = Math.max(...sections.map(part => part.bottom));
      for (const part of sections) part.bottom = deepest;
    }
    if (!sections.length) return '';
    // 直属框只包含当时的后裔；转隶边界处收放，不能把全期最深行铺满。
    const left = sections[0].a + (ease.leftInset || 0);
    const right = sections.at(-1).b - (ease.rightInset || 0);
    if (right <= left) return '';
    const visible = sections.filter(part => part.b > left && part.a < right);
    let path = `M${left},${top} H${right} V${visible.at(-1).bottom}`;
    for (let i = visible.length - 1; i >= 0; i -= 1) {
      path += ` H${Math.max(left, visible[i].a)}`;
      if (i > 0) path += ` V${visible[i - 1].bottom}`;
    }
    return path + (ease.openLeft ? '' : ' Z');
  }

  // 宋初即在的框左缘不描竖边
  function openAtRoot(rect, start) {
    if (start == null || start > START + EPS) return;
    const w = +rect.attr("width"), h = +rect.attr("height");
    rect.attr("rx", 0).style("stroke-dasharray", `${2 * w + h} ${h}`);
  }
  // ── 色带本体（第一层：机构自身）
  const bandFill = (band, org) => band.trunk ? COLOR.trunk
    : !band.lanes.length ? COLOR.group
      : org && band.lanes.indexOf(org) > 0 ? COLOR.successor : COLOR.institution;
  for (const band of bands) {
    if (band.trunk || !band.lanes.length) continue;
    for (const org of band.lanes) {
      org.intervals.forEach((interval, index) => {
        const previous = org.intervals[index - 1];
        const x0 = x(interval.start);
        const x1 = Math.max(x0 + 2, x(interval.end));
        const g = bandLayer.append("g").attr("class", "band").attr("data-depth", 1).datum({ org, band, interval });
        const fill = bandFill(band, org);
        let paint = fill;
        // 期末改制时的改隶，去向写在色带右端内侧，末端不渐隐，免得去向文字一起淡掉
        if (interval.exit?.kind === "移出" && interval.end < CONFIG.endNear) {
          const id = `fade-r-${org.id}-${index}`;
          const gradient = defs.append("linearGradient").attr("id", id).attr("x1", 0).attr("x2", 1);
          gradient.append("stop").attr("offset", Math.max(0, 1 - 40 / Math.max(1, x1 - x0))).attr("stop-color", fill);
          gradient.append("stop").attr("offset", 1).attr("stop-color", fill).attr("stop-opacity", 0.05);
          paint = `url(#${id})`;
        }
        const joinedBefore = band.lanes.some((lane) => lane !== org && lane.intervals.some((span) => Math.abs(span.end - interval.start) < EPS));
        const joinedAfter = band.lanes.some((lane) => lane !== org && lane.intervals.some((span) => Math.abs(span.start - interval.end) < EPS));
        g.append("path").attr("class", "family-contour")
          .attr("d", familyPath(band, org, interval, band.y, band.staffRows ? band.y + band.h : band.y + band.titleH + band.stripH, { in: joinedBefore, out: joinedAfter }))
          .attr("fill", paint);
        if (interval.parents.length > 1) {
          g.append("rect").attr("x", x0).attr("y", band.y).attr("width", x1 - x0).attr("height", band.titleH)
            .attr("fill", "url(#dual-parent-r)").attr("opacity", 0.5);
        }
        const continues = previous && Math.abs(previous.end - interval.start) < EPS;
        const before = band.lanes.flatMap((lane) => lane.intervals.map((span) => ({ lane, span })))
          .find(({ lane, span }) => lane !== org && Math.abs(span.end - interval.start) < EPS);
        const beforeEnd = before ? x(before.span.start) + 8 + textWidth(before.lane.title, FONT.level2)
          + 2 * before.lane.title.length : -Infinity;
        const titleX0 = Math.max(x0, beforeEnd + 4);
        if (!continues) drawBandTitle(band, org.title, titleX0, x1);
      });
    }
  }

  function drawBandTitle(band, title, x0, x1) {
    if (band.trunk) return;
    const size = band.lanes.some((org) => isFocusOrg(org.id)) ? focusFont() : FONT.level2 * (band.focusZoom || 1);
    const spans = titleSpans.get(band) || [];
    for (let px = x0 + 8; px < x1 - textWidth(title, size) - 6; px = Infinity) spans.push([px, px + textWidth(title, size)]);
    titleSpans.set(band, spans);
    const y = band.y + band.titleH / 2 + size * 0.36;
    const fontFamily = band.lanes.length ? "FZQingKeBenYueSongS, Songti SC, serif" : null;
    const width = textWidth(title, size);
    // 与下面带内写名称的条件一致（x0+8 起写、右留 6），避免两头都不写
    if (x1 - x0 < width + 14) {
      // 色带太短放不下名称的，写在色带左侧
      const outX = x0 - 36 - 6;
      textLayer.append("text").attr("class", "note").attr("x", outX).attr("y", y).attr("text-anchor", "end")
        .attr("font-size", size).style("fill", NOTE_INK.self)
        .style("font-family", fontFamily).text(title);
      spans.push([outX - textWidth(title, size), outX]);
      return;
    }
    for (let px = x0 + 8; px < x1 - width - 6; px = Infinity) {
      textLayer.append("text").attr("class", "band-label").attr("x", px).attr("y", y).attr("font-size", size)
        .attr("letter-spacing", 2).attr("opacity", px === x0 + 8 ? 1 : 0.7)
        .style("font-family", fontFamily).text(title);
    }
  }

  // 主带内：长官、副贰（第三层）
  if (trunk.stripLanes) {
    let laneTop = trunk.y + trunk.titleH;
    for (const lane of trunk.stripLanes) {
      textLayer.append("text").attr("class", "note").attr("x", LEFT - 22).attr("y", laneTop + 8).attr("text-anchor", "end")
        .attr("font-size", TYPE.small).text(lane.label);
      for (const segment of lane.segments) {
        const x0 = x(segment.start);
        const x1 = Math.max(x0 + 2, x(Math.min(segment.end, CONFIG.endMoment)));
        const y = laneTop + segment.row * 10.5;
        itemLayer.append("rect").attr("class", "band").attr("x", x0).attr("y", y).attr("width", x1 - x0).attr("height", 9)
          .attr("rx", 1.5).attr("fill", STRIP_FILL[lane.label]).datum({ strip: segment });
        drawStaffLabels(textLayer, segment, x, y + 7.2, 8, x1);
      }
      laneTop += lane.rows * 10.5;
    }
  }

  // 各机构带内：自身的长官、副贰、属官（第三层，编制）
  for (const band of bands) {
    if (!band.staffLanes?.length) continue;
    let laneTop = band.y + band.titleH;
    for (const lane of band.staffLanes) {
      // 后设的机构（色带起点在右）：分行名写在色带起点左侧，不留在最左边
      const bandStart = x(band.spans[0]?.start ?? START);
      const labelX = bandStart > LEFT + 40 ? bandStart - 40 : LEFT - 22;
      textLayer.append("text").attr("class", "note").attr("x", labelX).attr("y", laneTop + 6.5).attr("text-anchor", "end")
        .attr("font-size", TYPE.small).style("fill", labelX > LEFT ? NOTE_INK.self : null).text(lane.label);
      for (const segment of lane.segments) {
        const x0 = x(segment.start);
        const x1 = Math.max(x0 + 2, x(Math.min(segment.end, CONFIG.endMoment)));
        const y = laneTop + segment.row * STAFF_ROW;
        itemLayer.append("rect").attr("class", "band").attr("x", x0).attr("y", y).attr("width", x1 - x0).attr("height", STAFF_STRIPE)
          .attr("rx", 1.2).attr("fill", STAFF_FILL[lane.label]).attr("opacity", 0.9).datum({ strip: segment });
        drawStaffLabels(textLayer, segment, x, y + 6, 7, x1);
      }
      laneTop += lane.rows * STAFF_ROW;
    }
  }

  // ── 普通下级仅显示带内名称；实际演变才切开母带形成支带。
  // 各机构首段实际写出的名称右缘（含“（起止未载）”等括注），收展按钮紧跟其后
  const labelRightOf = new Map();
  const labelMidOf = new Map();   // 名称实际写出的竖向中线，收展按钮与之对齐
  const linkTargets = new Set(model.links.map((link) => `${link.target}:${link.moment.toFixed(3)}`));
  // 榫卯接头：色带本身的外形表示分合——有去向的段末端向外伸出尖头（几处去向几个尖），
  // 有来源的段开头向里切出凹口（几处来源几个口）；框线（含选中时的红框）沿整个外形一笔走，不另叠形状。详见连线层的去向文字与分合小图。
  const jointCount = (orgId, moment, side) => new Set(model.links
    .filter((link) => link.source !== link.target && Math.abs(link.moment - moment) < 0.05
      && (side === "out" ? link.source === orgId : link.target === orgId))
    .map((link) => (side === "out" ? link.target : link.source))).size;
  // 尖头与凹口：占满端头整条边，几处就几个；框高在排行时已按处数加高（见 jointMult），每个尖、口约一个标准行高，
  // 去向的尖头和来源的凹口大小一致、拼得上。展开编制的高框只占名称那一段
  const JOINT_TOOTH = { h: 16, d: 7 };
  const jointTeeth = (y0, rowH, n, w) => {
    // 尖、口占满端头整条边（框高已按处数加高，每个约一个标准行高），边上不留直的竖段
    const th = rowH / n;
    const d = Math.min(JOINT_TOOTH.d, th * 0.5, Math.max(0, w - 4));
    const start = y0 + (rowH - th * n) / 2;
    return { th, d, start };
  };
  const jointShape = (x0, x1, y0, y1, inN, outN, headH = y1 - y0, inSizes = null) => {
    const h = y1 - y0, w = x1 - x0, rowH = Math.min(h, headH);
    const out = outN ? jointTeeth(y0, rowH, outN, w) : null;
    const inn = inN ? jointTeeth(y0, rowH, inN, w) : null;
    let d = `M${x0},${y0} H${x1}`;
    if (out) {
      d += ` V${out.start}`;
      for (let i = 0; i < outN; i += 1) d += ` L${x1 + out.d},${out.start + (i + 0.5) * out.th} L${x1},${out.start + (i + 1) * out.th}`;
    }
    d += ` V${y1} H${x0}`;
    if (inn && inSizes?.length) {
      // 各口按给定大小自上而下叠放，余下的左缘保持平直
      const tops = inSizes.reduce((list, size) => [...list, list.at(-1) + size], [y0]);
      const end = Math.min(y1, tops.at(-1));
      // 凹口一律同一深度（不随框宽缩），框窄时只留出 4px 余量
      const dd = Math.min(JOINT_TOOTH.d, Math.max(0, w - 4));
      d += ` V${end}`;
      for (let i = inSizes.length - 1; i >= 0; i -= 1) {
        const a = tops[i], b = Math.min(y1, tops[i + 1]);
        if (b - a < 1) continue;
        d += ` L${x0 + Math.min(dd, (b - a) * 0.5)},${(a + b) / 2} L${x0},${a}`;
      }
    } else if (inn) {
      const end = inn.start + inn.th * inN;
      d += ` V${end}`;
      for (let i = inN - 1; i >= 0; i -= 1) d += ` L${x0 + inn.d},${inn.start + (i + 0.5) * inn.th} L${x0},${inn.start + i * inn.th}`;
    }
    return { d: `${d} Z`, dIn: inn?.d || 0 };
  };
  const headNotch = new Map();
  // 某段框实际画出的高度：聚焦时带尖、口的段按格数定高（与画色带处同一算法），其余为整个占行高度
  const drawnHeight = (item, interval) => {
    const band = item.band;
    const unit = FOCUS_IDS && item.row0 === item.row1 ? band?.jointUnit?.[item.row0] : null;
    const hasTeeth = jointCount(item.org.id, interval.end, "out") > 0 || jointCount(item.org.id, interval.start, "in") > 0;
    if (!(unit > 0) || !hasTeeth) return item.h;
    return Math.min(item.h, jointUnits(model, item.org.id, interval) * unit + (item.staffH || 0));
  };
  const sprouts = new Map();
  // 同一色带内的并入（如秋税案并入两税案）：并入者末段画成收窄的水流弯进目标行
  const mergeOut = new Map();
  const absorbs = new Map();
  for (const link of model.links) {
    const source = itemByOrg.get(link.source);
    const target = itemByOrg.get(link.target);
    if (!source || !target || source.band !== target.band || source.band.existenceOnly || source === target) continue;
    // 同一行前后相接（夏税案→两税案）是延续；只有从别的行并入的才算合并
    if (source.row0 === target.row0) continue;
    // 并成的机构本就占着来源那一行（马步军粮料院占马军、步军两行）：也是延续
    if (source.row0 >= target.row0 && source.row1 <= target.row1) continue;
    // 一分为几（粮料院分为三院、马步军粮料院复分）不是并入：各分支在自己的行上接着走
    const sameMoment = (l) => Math.abs(l.moment - link.moment) < 0.02;
    const fanOut = model.links.filter((l) => l.source === link.source && sameMoment(l) && itemByOrg.get(l.target)?.band === source.band).length;
    const fanIn = model.links.filter((l) => l.target === link.target && sameMoment(l) && itemByOrg.get(l.source)?.band === source.band).length;
    if (fanOut > 1 && fanIn === 1) continue;
    const adjacent = source.row0 === target.row1 + 1 || source.row1 === target.row0 - 1;
    mergeOut.set(`${link.source}:${link.moment.toFixed(3)}`, { target, adjacent });
    // 相邻并入：并入之后目标细带把来源那一行也占上，两条并成一条粗带
    if (adjacent) {
      if (!absorbs.has(link.target)) absorbs.set(link.target, []);
      absorbs.get(link.target).push({ moment: link.moment, row0: source.row0, row1: source.row1 });
    }
  }
  // 带内两股并一股（夏税案、秋税案并为两税案等），合并后的结果段画成一个跨两行的完整方框，
  // 结果机构自己那一行不再另画（否则它的下框正好横穿方框中间，名称压在线上）
  // 结果机构此前已在（修造案并竹木案、衣粮案并仓案）：它那一行的方框画到合并那年为止，之后交给跨两行的方框
  const laneMergeResults = new Set();
  const laneMergeCut = new Map();
  for (const [targetId, entries] of absorbs) {
    const target = itemByOrg.get(targetId);
    if (!target?.band.lanes.length) continue;
    for (const moment of new Set(entries.map((entry) => entry.moment))) {
      const result = target.org.intervals.find((span) => span.start <= moment + EPS && span.end > moment + EPS);
      if (result && result.start >= moment - EPS) laneMergeResults.add(`${targetId}:${result.start.toFixed(3)}`);
      else if (result) laneMergeCut.set(`${targetId}:${result.start.toFixed(3)}`, moment);
    }
  }
  const memberCenter = (item, moment) => {
    const incoming = (absorbs.get(item.org.id) || []).filter((entry) => entry.moment <= moment + EPS);
    const rows = [item, ...incoming.flatMap((entry) => item.band.items.filter((other) => other.row0 === entry.row0 && other.row1 === entry.row1))];
    return (Math.min(...rows.map((row) => row.y)) + Math.max(...rows.map((row) => row.y + row.h))) / 2;
  };
  const rowsY = (band, row0, row1) => ({
    y0: band.rowsTop + band.rowOff[row0] + 0.8,
    y1: band.rowsTop + band.rowOff[row1] + 0.8 + band.rowH[row1] - (ROW - STRIPE),
  });
  // 层级只靠包含（下级写在上级带内）、粗细与字号表示，不另换色；颜色留给时期（见末尾着色）
  const memberFill = () => COLOR.institution;
  // ── 层级靠嵌套表达：主带为第 1 层，带内机构第 2 层，其下级再逐层加深（书脊配色下，层越深底越浅、边越细，见 CSS）；
  // 下级与上级起止重合的一端内缩 NEST_PAD，框套框看得出谁装着谁（只缩重合处，不改年份位置）
  const depthOf = (item, seen = new Set()) => {
    if (seen.has(item.org.id)) return 2;
    seen.add(item.org.id);
    const parentIds = item.org.intervals.flatMap((span) => span.parents);
    const parent = parentIds.map((id) => itemByOrg.get(id)).find((other) => other && other.band === item.band);
    if (parent) return depthOf(parent, seen) + 1;
    return parentIds.some((id) => laneBand.get(id) === item.band && !item.band.trunk) ? 2 : 1;
  };
  // 上级在 [a, b] 时段内所在的那一段（无则 null）
  const enclosingSpan = (item, a, b) => {
    const parents = item.org.intervals.filter((span) => span.start < b && span.end > a).flatMap((span) => span.parents);
    for (const id of parents) {
      const owner = itemByOrg.get(id)?.band === item.band ? itemByOrg.get(id).org : laneBand.get(id) === item.band ? model.orgById.get(id) : null;
      const span = owner?.intervals.find((other) => other.start <= a + EPS && other.end >= b - EPS);
      if (span) return span;
    }
    return null;
  };
  for (const item of itemByOrg.values()) {
    const { org, band } = item;
    if (isUndatedMember(org)) {
      // 无自身定年证据：固定长度点线只标识机构，不把借来的显示区间画成存续色带。
      const label = itemLayer.append("g").attr("class", "band undated-member")
        .attr("data-entity-id", org.id).attr("data-virtual-node", band.virtualNodeId || null)
        .datum({ org, band, item });
      const size = fontOfItem(item);
      const left = Math.max(x(SHOWN_START), Number.isFinite(viewLeft) ? viewLeft : -Infinity) + 6;
      const cy = item.y + item.stripe / 2;
      label.append("line").attr("x1", left).attr("x2", left + 34)
        .attr("y1", cy).attr("y2", cy).attr("stroke", "#756156")
        .attr("stroke-opacity", 0.9).attr("stroke-width", 1).attr("stroke-dasharray", "1 4");
      label.append("text").attr("x", left + 50).attr("y", cy + size * 0.36)
        .attr("font-size", size).style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", COLOR.ink).text(org.title);
      continue;
    }
    let runLabeled = false;   // 相接的各段（只是隶属变化）算一段：开头写不下名字的，在其后第一个写得下的段补写
    org.intervals.forEach((interval, index) => {
      const fill = memberFill(item);
      const previous = org.intervals[index - 1];
      const x0 = x(interval.start);
      const x1 = Math.max(x0 + 2, x(interval.end));
      const y0 = item.y;
      const y1 = item.y + item.stripe;
      // 上级那一行在本行之上、家族框才罩得住本行；上级排在下方的（如后来加挂的上级）不算框内下级
      const parentItem = interval.parents.map((id) => itemByOrg.get(id))
        .find((parent) => parent && parent.band === band && parent.row0 < item.row0);
      const parentLane = interval.parents.map((id) => laneBand.get(id)).find((parent) => parent === band);
      const contained = Boolean(parentItem || parentLane);
      const inset = contained ? 12 : 3;
      // In a family without a separate header band (e.g. 左藏库), let the
      // actual parent's surface contain its descendants as well.
      const descendants = familyDescendants(band.items, org.id, interval);
      const depth = depthOf(item);
      if (descendants.size > 1) {
        const maskId = `family-mask-${org.id}-${index}`;
        // 遮罩四周留出线宽余量，否则组框外沿的半条线被裁掉，框线发虚
        const mpad = 3;
        const mask = defs.append("mask").attr("id", maskId).attr("maskUnits", "userSpaceOnUse")
          .attr("x", x0 - mpad).attr("y", y0 - mpad).attr("width", Math.max(1, x1 - x0) + 2 * mpad).attr("height", band.h + 2 * mpad);
        mask.append("rect").attr("x", x0 - mpad).attr("y", y0 - mpad).attr("width", Math.max(1, x1 - x0) + 2 * mpad).attr("height", band.h + 2 * mpad).attr("fill", "white");
        // Fixed rows can interleave other families. Do not visually absorb them.
        // 只遮掉别家机构实际在场的那几段；同一行在别的年份空着时，不能整行挖空
        for (const section of familyTemporalSections(band.items, org.id, interval)) {
          for (const other of band.items.filter(entry => !section.descendants.has(entry.org.id))) {
            const otherSpan = other.org.intervals.find(span => span.start <= section.start && section.start < span.end);
            if (!otherSpan) continue;
            // 挖空的高度按那段框实际画出的高度（聚焦时带尖、口的框按格数定高，可能比整行矮）
            mask.append("rect").attr("x", x(section.start)).attr("y", other.y - 1)
              .attr("width", x(section.end) - x(section.start)).attr("height", drawnHeight(other, otherSpan) + 2).attr("fill", "black");
          }
        }
        // 有下级的机构：画一个把下级都框进去的家族框（上级本行即框顶的标题条）
        const frameIn = contained ? NEST_PAD : 0;
        const span = contained ? enclosingSpan(item, interval.start, interval.end) : null;
        const fx0 = span && Math.abs(x(span.start) - x0) < 1 ? frameIn : 0, fx1 = span && Math.abs(x(span.end) - x1) < 1 ? frameIn : 0;
        const framePath = familyPath(band, org, interval, y0, y1, {
          frame: true, leftInset: fx0, rightInset: fx1,
        });
        // 聚焦时组框照旧画完整外框（往下伸包住下级），但下伸部分不铺底色：底色只铺在上级自己那一行
        const flat = Boolean(FOCUS_IDS);
        if (flat) {
          const headPath = familyPath(band, org, interval, y0, y1, {
            frame: true, flat: true, leftInset: fx0, rightInset: fx1,
          });
          bandLayer.append("path").attr("class", "contained-family-surface family-frame-head")
            .attr("data-depth", depth).attr("data-entity-id", org.id)
            .attr("d", headPath).attr("fill", contained ? "transparent" : fill).attr("mask", `url(#${maskId})`)
            .style("stroke", "none");
        }
        const framePathDrawn = flat ? familyPath(band, org, interval, y0, y1, {
          frame: true, box: true, leftInset: fx0, rightInset: fx1,
        }) : framePath;
        const frameNode = bandLayer.append("path").attr("class", "contained-family-surface family-contour family-frame")
          .datum({ org, interval })
          .attr("data-depth", depth).attr("data-entity-id", org.id)
          .attr("d", framePathDrawn).attr("fill", contained ? "transparent" : fill).attr("mask", `url(#${maskId})`);
        if (flat) frameNode.style("fill", "none");
      }

      const continues = previous && Math.abs(previous.end - interval.start) < EPS;
      const merge = mergeOut.get(`${org.id}:${interval.end.toFixed(3)}`);
      const mergeTarget = merge && !merge.adjacent ? merge.target : null;
      // 结束方式：相邻并入——平头接进并成的粗带，两带间的缝收拢；隔行并入——收窄流进目标；撤销或延续——平头
      const flowLen = 36;
      const bodyEnd = mergeTarget ? Math.max(x0, x1 - flowLen) : x1;
      const g = itemLayer.append("g").attr("class", contained ? "band contained-member" : "band")
        .attr("data-depth", depth).attr("data-continues", previous && Math.abs(previous.end - interval.start) < 0.05 ? 1 : null).attr("data-virtual-node", band.virtualNodeId || null).attr("data-entity-id", org.id).datum({ org, band, item, interval });
      // 本段内的占行：并入发生后把来源行也占上
      const cuts = [interval.start, ...(absorbs.get(org.id) || []).map((entry) => entry.moment)
        .filter((moment) => moment > interval.start + EPS && moment < interval.end - EPS), interval.end].sort((a, b) => a - b);
      let firstRows = null;
      for (let index = 0; index + 1 < cuts.length; index += 1) {
        const a = cuts[index];
        const b = cuts[index + 1];
        const taken = (absorbs.get(org.id) || []).filter((entry) => entry.moment <= a + EPS);
        const row0 = contained ? item.row0 : Math.min(item.row0, ...taken.map((entry) => entry.row0));
        const row1 = contained ? item.row1 : Math.max(item.row1, ...taken.map((entry) => entry.row1));
        const fullRows = rowsY(band, row0, row1);
        // 框高按本机构自己的级别（与二级同行时不被撑高），并入他行后的粗带仍按所占各行
        let rows = row0 === item.row0 && row1 === item.row1 ? { ...fullRows, y1: Math.min(fullRows.y1, fullRows.y0 + item.h) } : fullRows;
        // 聚焦时按本段自己的尖、口数定框高（几处就几个标准框高，顶端对齐），各尖、口都是一个标准框高，与对面拼得上
        const unit = FOCUS_IDS && row0 === row1 ? band.jointUnit?.[row0] : null;
        const hasTeeth = jointCount(org.id, interval.end, "out") > 0 || jointCount(org.id, interval.start, "in") > 0;
        if (unit > 0 && hasTeeth) {
          const k = jointUnits(model, org.id, interval);
          rows = { ...rows, y1: Math.min(rows.y1, rows.y0 + k * unit + (item.staffH || 0)) };
        }
        firstRows ||= rows;
        const abutsOther = band.existenceOnly && index === 0 && band.items.some((other) =>
          other.org.id !== org.id && other.row0 === item.row0
          && other.org.intervals.some((span) => Math.abs(span.end - interval.start) < EPS));
        // 相邻实体仍共用一行，但留出窄缝，避免被读成同一实体连续存续。
        const boundaryGap = abutsOther ? Math.min(3, (bodyEnd - x0) / 4) : 0;
        const sx0 = index === 0 ? x0 + boundaryGap : x(a);
        const sx1 = index + 2 === cuts.length ? bodyEnd : x(b);
        if (contained && laneMergeResults.has(`${org.id}:${interval.start.toFixed(3)}`)) continue;   // 由下面跨两行的方框画
        const cut = contained ? laneMergeCut.get(`${org.id}:${interval.start.toFixed(3)}`) : undefined;
        let ex1 = cut != null ? Math.min(sx1, x(cut)) : sx1;
        let nx0 = sx0;
        const outer = contained ? enclosingSpan(item, a, b) : null;
        if (outer && Math.abs(x(outer.start) - nx0) < 1) nx0 += NEST_PAD;
        if (outer && Math.abs(x(outer.end) - ex1) < 1) ex1 -= NEST_PAD;
        if (ex1 - nx0 < 0.5) continue;
        const outN = index + 2 === cuts.length && ex1 === sx1 ? jointCount(org.id, interval.end, "out") : 0;
        const inN = index === 0 && !continues ? jointCount(org.id, interval.start, "in") : 0;
        if (outN || inN) {
          // 凹口大小取对面尖头的大小（聚焦时按标准行高换算），按来源的上下顺序叠放
          const sameRow = (source) => itemByOrg.get(source)?.row0 === item.row0 && itemByOrg.get(source)?.band === band;
          const inSizes = inN && unit > 0 ? jointInSizes(model, org.id, interval)
            .sort((p, q) => (sameRow(q.source) - sameRow(p.source)) || ((itemByOrg.get(p.source)?.y ?? 0) - (itemByOrg.get(q.source)?.y ?? 0)))
            .map((item) => item.size * unit) : null;
          const shape = jointShape(nx0, Math.max(nx0 + 1, ex1), rows.y0, rows.y1, inN, outN, rows.y1 - rows.y0 - (item.staffH || 0), inSizes);
          if (index === 0) headNotch.set(`${org.id}:${interval.start.toFixed(3)}`, shape.dIn);
          g.append("path").attr("class", "band-shape").attr("d", shape.d).attr("fill", contained ? "transparent" : fill);
        } else {
          g.append("rect").attr("x", nx0).attr("y", rows.y0).attr("width", Math.max(1, ex1 - nx0)).attr("height", Math.max(0, rows.y1 - rows.y0))
            .attr("fill", contained ? "transparent" : fill).call(openAtRoot, contained || index > 0 ? null : a);
        }
        // 中途并入后变粗的一段（如修造案并竹木案），在粗带起点重写名称
        const reFit = index > 0 ? fitItemLabel(item, org.title, sx1 - sx0 - (contained ? 28 + NEST_PAD : 8), rows.y1 - rows.y0 - 1 - (item.staffH || 0)) : null;
        if (reFit) appendLabel(textLayer, { x: sx0 + (contained ? 24 : 3), cy: contained && !item.staffH ? memberCenter(item, a) : (rows.y0 + rows.y1 - (item.staffH || 0)) / 2, fit: reFit });
      }
      if (merge?.adjacent && !contained) {
        // 两带之间的缝在并入处收拢
        const target = merge.target;
        const gapTop = target.y < y0 ? target.y + target.stripe : y1;
        const gapBottom = target.y < y0 ? y0 : target.y;
        g.append("path").attr("d", `M${x1 - 18},${(gapTop + gapBottom) / 2} L${x1},${gapTop - 0.3} L${x1},${gapBottom + 0.3} Z`)
          .attr("fill", fill);
      }
      if (mergeTarget && !contained) {
        const ty0 = mergeTarget.y + mergeTarget.stripe * 0.2;
        const ty1 = mergeTarget.y + mergeTarget.stripe * 0.8;
        const b = x1 + 4;
        g.append("path")
          .attr("d", `M${bodyEnd},${y0} C${bodyEnd + flowLen * 0.55},${y0} ${b - flowLen * 0.45},${ty0} ${b},${ty0} L${b},${ty1} C${b - flowLen * 0.45},${ty1} ${bodyEnd + flowLen * 0.55},${y1} ${bodyEnd},${y1} Z`)
          .attr("fill", fill);
      }
      const bandSpan = band.spans.find((span) => span.start < interval.start - 0.01 && interval.start < span.end);
      const withLane = band.lanes.some((lane) => lane.intervals.some((span) => Math.abs(span.start - interval.start) < 0.01));
      const undated = isUndatedMember(org);
      if (bandSpan && !withLane && !continues && !linkTargets.has(`${org.id}:${interval.start.toFixed(3)}`)) {
        const key = `${band.key}|${interval.start.toFixed(3)}`;
        if (!sprouts.has(key)) sprouts.set(key, { band, moment: interval.start, x0, items: [] });
        sprouts.get(key).items.push(item);
      }
      const labelText = org.title;
      const family = LEVEL_FONT_FAMILY;
      const staffCut = item.staffH || 0;   // 框内底部是编制行，名称写在上部
      const labelCy = contained && !staffCut ? memberCenter(item, interval.start) : ((firstRows?.y0 ?? y0) + (firstRows?.y1 ?? y1) - staffCut) / 2;
      const labelH = (firstRows ? firstRows.y1 - firstRows.y0 : y1 - y0) - 1 - staffCut;
      if (band.trunk && !continues) {
        const fit = fitItemLabel(item, labelText, x1 - x0 - 8, labelH);
        if (fit) appendLabel(textLayer, { x: (x0 + x1) / 2, cy: labelCy, fit, anchor: "middle", family });
      } else if (!continues || !runLabeled) {
        if (!continues) runLabeled = false;
        // 本机构紧接着的各段（只是隶属变化）连成一段算：本段短而整条够长的，名称照常写在带内（各段分格画的不跨格）
        let runEnd = interval.end;
        for (const span of org.intervals) if (span.start > interval.start && Math.abs(span.start - runEnd) < 0.05) runEnd = span.end;
        const runX = x(runEnd);
        const notch = headNotch.get(`${org.id}:${interval.start.toFixed(3)}`) || 0;
        const startX = x0 + (contained && linkTargets.has(`${org.id}:${interval.start.toFixed(3)}`) ? Math.max(inset, 24) : inset + notch);
        const boxEnd = x1;
        const fit = fitItemLabel(item, labelText, (contained ? boxEnd - NEST_PAD : Math.max(boxEnd, runX)) - startX - 4, labelH);
        if (fit) {
          appendLabel(textLayer, { x: startX, cy: labelCy, fit, family, fill: undated ? COLOR.ink : null }); runLabeled = true;
          if (!labelRightOf.has(org.id)) {
            labelRightOf.set(org.id, startX + d3.max(fit.lines, (line) => textWidth(line, fit.size)));
            labelMidOf.set(org.id, labelCy);
          }
        }
      }
    });
  }

  // ── 编制：选中机构框内底部的编制行；全图在各机构员额变化处标 ◆（悬停看变化）
  const staffLayer = textLayer.append("g").attr("class", "staff-layer");
  const boxesOf = (org) => {
    const item = itemByOrg.get(org.id);
    if (item) {
      const full = rowsY(item.band, item.row0, item.row1);
      const rows = { ...full, y1: Math.min(full.y1, full.y0 + item.h) };
      return { spans: org.intervals, bottom: rows.y1, staffTop: item.staffRows ? rows.y1 - item.staffH + 4 : null, rows: item.staffRows };
    }
    const band = laneBand.get(org.id);
    if (band && !band.trunk) return { spans: org.intervals, bottom: band.y + band.h, staffTop: band.staffRows ? band.y + band.staffOff : null, rows: band.staffRows };
    // 选中的根机构：编制行展开在顶部主带之下
    if (rootSelected === org && rootStaffRows.length) {
      const top = ROOT_STRIP_GEOMETRY.STRIP_TOP + ROOT_STRIP_GEOMETRY.STRIP_H + 4;
      return { spans: org.intervals.filter((span) => !span.displayOnly), bottom: top + staffHeightOf(rootStaffRows), staffTop: top, rows: rootStaffRows };
    }
    return null;
  };
  for (const org of model.orgs) {
    if (!(model.staffByOrg.get(org.id) || []).length) continue;
    const box = boxesOf(org);
    if (!box) continue;
    const inBox = (moment) => box.spans.some((span) => span.start - EPS <= moment && moment < span.end - EPS);
    if (box.rows) {
      // 展开的编制行：职位名与员额写在段内，员额变化处段首标 ◆；吏用虚线框。
      // ◆、■ 统一画在本机构各条带之上（相接的后一段条带从接缝起画，否则会盖住接缝上的标记）
      const markLayer = staffLayer.append("g").attr("class", "staff-row staff-marks").attr("data-entity-id", org.id);
      // 编制格的确定程度与色带同一编码：可能淡化并加虚线上下边，推定、弱推定淡化；格内文字不受影响。
      const STAFF_ALPHA = { possible: 0.35, presumed: 0.55, weak: 0.2 };
      let staffMaskCount = 0;
      const styleStaffExistence = (host, cell, row, cx0, cx1, cy, ch) => {
        const parts = (row.existence || []).filter((part) => part.state !== "certain" && x(part.end) > cx0 && x(part.start) < cx1);
        if (!parts.length || measureOnly) return;
        const id = `staff-existence-${org.id}-${staffMaskCount += 1}`;
        const mask = defs.append("mask").attr("id", id).attr("maskUnits", "userSpaceOnUse")
          .attr("x", cx0 - 2).attr("y", cy - 2).attr("width", cx1 - cx0 + 4).attr("height", ch + 4);
        mask.append("rect").attr("x", cx0 - 2).attr("y", cy - 2).attr("width", cx1 - cx0 + 4).attr("height", ch + 4).attr("fill", "#fff");
        for (const part of parts) {
          const level = Math.round(255 * STAFF_ALPHA[part.state]);
          const px0 = Math.max(cx0 - 2, x(part.start)), px1 = Math.min(cx1 + 2, x(part.end));
          mask.append("rect").attr("x", px0).attr("y", cy - 2).attr("width", Math.max(0, px1 - px0)).attr("height", ch + 4)
            .attr("fill", `rgb(${level},${level},${level})`);
          if (part.state !== "possible") continue;
          const dx0 = Math.max(cx0, x(part.start)), dx1 = Math.min(cx1, x(part.end));
          for (const ly of [cy, cy + ch]) {
            host.append("line").attr("class", "staff-existence-dash").attr("x1", dx0).attr("x2", dx1).attr("y1", ly).attr("y2", ly)
              .attr("stroke", COLOR.ink).attr("stroke-width", 0.8).attr("stroke-dasharray", "3 2").style("pointer-events", "none");
          }
        }
        cell.attr("mask", `url(#${id})`);
      };
      box.rows.forEach((row, index) => {
        const top = box.staffTop + index * STAFF_LINE;
        // 分组小标题（官员、吏员）：写在机构各段的起点，不画条带
        if (row.header) {
          for (const span of box.spans) {
            const a = span.start, b = span.end;
            if (!(b > a) || x(b) - x(a) < 2 * NEST_PAD + 20) continue;
            staffLayer.append("text").attr("class", "staff-header").attr("data-entity-id", org.id)
              .attr("x", x(a) + NEST_PAD + 3).attr("y", top + 9.5).attr("font-size", TYPE.note).attr("font-weight", 700)
              .attr("fill", NOTE_INK.staffDate).text(row.name);
          }
          return;
        }
        for (const segment of row.segments) for (const span of box.spans) {
          // 只标这个官自己的变化：段首“置、复”或员额增减，段尾“罢”，用朱红短竖线加小字；
          // 随机构一同设、罢、复置的不标，色带的起止已经说明。
          const ownStart = segment.startChange && !/^随机构/.test(segment.startChange) ? segment.startChange : null;
          const ownEnd = segment.endChange && !/^随机构/.test(segment.endChange) ? segment.endChange : null;
          const quotaChange = ownStart?.match(/(\S+→\S+员)$/)?.[1] ?? null;
          const startTag = !ownStart ? "" : quotaChange ? "" : /^复置/.test(ownStart) ? "复" : "置";
          const drawStaffMarks = (_row, x0, x1, a, b) => {
            const host = markLayer;
            // 起（置、复）：细竖线顶端一面向右小旗，呼应 ▲ 始置；员额增减：只画细竖线；止（罢）：粗竖杠，呼应机构终止竖杠
            const tick = (tx, moment, text, ids, kind) => {
              const mark = host.append("g").attr("class", "staff-mark").attr("data-mark", kind);
              mark.append("rect").attr("x", tx - 4).attr("y", top - 2).attr("width", 8).attr("height", STAFF_LINE + 1).attr("fill", "transparent");
              if (kind === "end") {
                mark.append("rect").attr("x", tx - 1.6).attr("y", top - 2).attr("width", 3.2).attr("height", STAFF_LINE + 1).attr("fill", ON_BAND.date);
              } else {
                mark.append("line").attr("x1", tx).attr("x2", tx).attr("y1", top - 1).attr("y2", top + STAFF_LINE - 2)
                  .attr("stroke", ON_BAND.date).attr("stroke-width", 1.2);
                if (kind === "start") mark.append("path").attr("d", `M${tx},${top - 2.5} L${tx + 5},${top} L${tx},${top + 2.5} Z`).attr("fill", ON_BAND.date);
              }
              mark.append("title").text(`${Math.floor(moment + EPS)}年 ${text}`);
              bindEventLink(mark, org.id, ids, moment);
            };
            if (ownStart && Math.abs(a - segment.start) < EPS) {
              tick(x0, segment.start, ownStart, { timepointIds: segment.startTimepointIds || [], relationIds: segment.startRelationIds || [] }, quotaChange ? "quota" : "start");
            }
            if (ownEnd && Math.abs(b - segment.end) < EPS) {
              tick(x1, segment.end, ownEnd, { timepointIds: segment.endTimepointIds || [], relationIds: segment.endRelationIds || [] }, "end");
            }
          };
          const segmentIndex = row.segments.indexOf(segment);
          const geometry = staffSegmentGeometry(segment, span, x, NEST_PAD + 2, 2, {
            joinStart: Math.abs((row.segments[segmentIndex - 1]?.end ?? -Infinity) - segment.start) < EPS,
            joinEnd: Math.abs((row.segments[segmentIndex + 1]?.start ?? Infinity) - segment.end) < EPS });
          if (!geometry) {
            // 段窄得画不下（如咸平六年先后两条复置记载之间只隔几个月），变化标记仍画在它的起止处
            const a = Math.max(segment.start, span.start), b = Math.min(segment.end, span.end);
            if (b > a) {
              const mx = Math.min(x(a) + NEST_PAD + 2, x(span.end) - NEST_PAD - 2);
              drawStaffMarks(staffLayer.append("g").attr("class", "staff-row").attr("data-entity-id", org.id), mx, mx, a, b);
            }
            continue;
          }
          const { start: a, end: b, x0, x1 } = geometry;
          const g = staffLayer.append("g").attr("class", "staff-row").attr("data-entity-id", org.id);
          const name = segment.name ?? row.name;
          g.style("pointer-events", "all")
            .on("click.staff", (event) => event.stopPropagation());
          const cell = g.append("rect").attr("x", x0).attr("y", top).attr("width", x1 - x0).attr("height", STAFF_LINE - 3)
            .attr("class", "staff-cell");
          styleStaffExistence(g, cell, row, x0, x1, top, STAFF_LINE - 3);
          const quota = segment.displayQuota ?? (segment.quota == null ? "" : ` ${segment.quota}员`);
          const showEnd = ownEnd && Math.abs(b - segment.end) < EPS;
          const showStart = Math.abs(a - segment.start) < EPS;
          const tagW = (t) => (t ? textWidth(t, 9) + 3 : 0);
          const endW = showEnd ? tagW("罢") + 2 : 0;
          const room = x1 - x0 - 6 - endW;
          const lead = showStart ? startTag : "";
          const trail = showStart && quotaChange ? ` ${quotaChange}` : "";
          const body = trail ? name : `${name}${quota}`;
          // 依次退让：全称加员额 → 只写官名 → 只留变化小字 → 不写
          let text = [body, name, quota.trim()].find((t) => t && tagW(lead) + textWidth(t, 11) + (trail ? tagW(trail) : 0) <= room) ?? "";
          if (!text && row.summary) {   // 合并行写不下就截断加“…”，全文见悬停
            for (let n = name.length - 1; n > 1 && !text; n -= 1) if (tagW(lead) + textWidth(`${name.slice(0, n)}…`, 11) <= room) text = `${name.slice(0, n)}…`;
          }
          const label = g.append("text").attr("class", "staff-text").attr("x", x0 + 3).attr("y", top + 9.5).attr("font-size", 11);
          const fullText = `${name}${quota}`;
          let expandedLabel = null;
          const closeLabel = () => {
            expandedLabel?.remove(); expandedLabel = null;
            label.style("visibility", null);
          };
          const revealLabel = () => {
            // 编制格保留当前行位；机构高亮由统一的指针处理负责。
            pauseHoverReorder(org.id);
            if (text === fullText || expandedLabel) return;
            hideTooltip();
            // 只展开这一行的文字，不改变表示年代的原始编制条带。
            const maxWidth = Math.max(20, width - right - plotLeft - 6);
            const lines = [];
            let line = "";
            for (const char of fullText) {
              if (line && textWidth(line + char, 11) > maxWidth - 6) { lines.push(line); line = ""; }
              line += char;
            }
            if (line) lines.push(line);
            const revealWidth = Math.min(maxWidth, Math.max(...lines.map(value => textWidth(value, 11))) + 6);
            const left = Math.max(plotLeft, Math.min(x0, width - right - revealWidth));
            const revealTop = Math.max(TOP_TRIM, Math.min(top - 1, axisY - lines.length * STAFF_LINE));
            expandedLabel = root.append("g").attr("class", "overlay-layer staff-inline-reveal").style("pointer-events", "none");
            const local = g.node().getCTM(), parent = root.node().getCTM();
            if (local && parent) {
              const matrix = parent.inverse().multiply(local);
              expandedLabel.attr("transform", `matrix(${matrix.a} ${matrix.b} ${matrix.c} ${matrix.d} ${matrix.e} ${matrix.f})`);
            }
            label.style("visibility", "hidden");
            expandedLabel.append("rect").attr("x", left).attr("y", revealTop)
              .attr("width", revealWidth).attr("height", lines.length * STAFF_LINE)
              .attr("fill", "#fffefb");
            const full = expandedLabel.append("text").attr("class", "staff-text").attr("font-size", 11);
            lines.forEach((line, index) => full.append("tspan").attr("x", left + 3)
              .attr("y", revealTop + 10.5 + index * STAFF_LINE).text(line));
          };
          hoverDetails.set(g.node(), { enter: revealLabel, leave: closeLabel });

          // 编制变化：段首“置、复”或员额增减写在官名前后，段尾写“罢”，都用朱红小字
          const fits = (t) => tagW(t) <= room;
          const showLead = lead && fits(lead);
          if (showLead) label.append("tspan").attr("font-size", 9).attr("font-weight", 700).attr("fill", ON_BAND.date).text(lead);
          if (text) label.append("tspan").attr("dx", showLead ? 3 : 0).text(text);
          if (trail && tagW(lead) + textWidth(text, 11) + tagW(trail) <= room) {
            label.append("tspan").attr("font-size", 9).attr("font-weight", 700).attr("fill", ON_BAND.date).text(trail);
          }
          const endInside = showEnd && x1 - x0 > tagW("罢") + 6;
          if (endInside) {
            g.append("text").attr("class", "staff-end-tag").attr("x", x1 - 3).attr("y", top + 9.5).attr("text-anchor", "end")
              .attr("font-size", 9).attr("font-weight", 700).attr("fill", ON_BAND.date).text("罢");
          }
          // 格子太窄写不下的“置、复、罢”：挪到格子外本行空着的地方，起写在格前、罢写在格后；
          // 一边放不下就和另一个并写到另一边（如“复 罢”），都放不下只留竖线，悬停看详情
          const missStart = showStart && lead && !showLead ? lead : "";
          const missEnd = showEnd && !endInside ? "罢" : "";
          if (missStart || missEnd) {
            const prevSeg = row.segments[segmentIndex - 1], nextSeg = row.segments[segmentIndex + 1];
            const leftRoom = (x0 - 4) - Math.max(x(span.start) + NEST_PAD, prevSeg ? x(prevSeg.end) + 4 : -Infinity);
            const rightRoom = Math.min(x(span.end) - NEST_PAD, nextSeg ? x(nextSeg.start) - 4 : Infinity) - (x1 + 4);
            const put = (t, side) => g.append("text").attr("class", "staff-end-tag").attr("x", side === "left" ? x0 - 4 : x1 + 4)
              .attr("y", top + 9.5).attr("text-anchor", side === "left" ? "end" : "start")
              .attr("font-size", 9).attr("font-weight", 700).attr("fill", ON_BAND.date).text(t);
            const both = [missStart, missEnd].filter(Boolean).join(" ");
            const startOk = missStart && tagW(missStart) <= leftRoom, endOk = missEnd && tagW(missEnd) <= rightRoom;
            if ((!missStart || startOk) && (!missEnd || endOk)) {
              if (missStart) put(missStart, "left");
              if (missEnd) put(missEnd, "right");
            } else if (tagW(both) <= rightRoom) put(both, "right");
            else if (tagW(both) <= leftRoom) put(both, "left");
            else if (startOk) put(missStart, "left");
            else if (endOk) put(missEnd, "right");
          }
          // 这个官自己的变化：段首、段尾画朱红短竖线，悬停看是什么变化
          drawStaffMarks(g, x0, x1, a, b);
        }
      });
      markLayer.raise();
      continue;
    }
    // 全图：凡有编制变化（含随机构设置、罢、复置的新增编制）都在框下缘内侧标一条短竖线，同一刻几处变化并成一个；
    // 落在段首、段尾的（随机构设、罢）标在框内侧 2px，不压框线
    const atEdge = (moment) => box.spans.some((span) => Math.abs(span.end - moment) < 0.05);
    const changes = d3.group(staffRowsOf(model, org).flatMap((row) => row.changes)
      .filter((change) => inBox(change.moment) || atEdge(change.moment)), (change) => change.moment.toFixed(2));
    // 聚焦的机构：框底画一条编制细轨，变化处放菱形——实心◆编制自身增减，空心◇随机构设罢复置；
    // 同一刻几项合成一个；轨线两端让开尖头、凹口；悬停看说明，点菱形在框内展开编制行
    if (FOCUS_IDS?.has(org.id)) {
      const item = itemByOrg.get(org.id);
      const spanBottom = (span) => (item ? Math.min(box.bottom, item.y + drawnHeight(item, span)) : box.bottom);
      const railY = (span) => spanBottom(span) - 6;
      const INSET = JOINT_TOOTH.d + 3;
      const rail = staffLayer.append("g").attr("class", "staff-rail").attr("data-entity-id", org.id);
      for (const span of box.spans.filter((item) => !item.displayOnly)) {
        const a = x(span.start) + INSET, b = x(span.end) - INSET;
        if (b - a > 2) rail.append("line").attr("x1", a).attr("x2", b).attr("y1", railY(span)).attr("y2", railY(span))
          .attr("stroke", "#b4b2a9").attr("stroke-width", 0.8).attr("stroke-dasharray", "2 2").style("pointer-events", "none");
      }
      for (const list of changes.values()) {
        const m = list[0].moment;
        const span = box.spans.find((item) => item.start - EPS <= m && m <= item.end + 0.05) || box.spans[0];
        const mx = Math.max(x(span.start) + INSET, Math.min(x(span.end) - INSET, x(m)));
        const my = railY(span);
        const own = list.some((change) => !/^随机构/.test(change.text));
        const g = staffLayer.append("g").attr("class", "staff-change staff-diamond").attr("data-entity-id", org.id)
          .attr("role", "button").attr("tabindex", 0).style("cursor", "pointer").style("pointer-events", "all");
        g.append("rect").attr("x", mx - 6).attr("y", my - 6).attr("width", 12).attr("height", 12).attr("fill", "transparent");
        const shape = g.append("path").attr("d", `M${mx},${my - 4} L${mx + 4},${my} L${mx},${my + 4} L${mx - 4},${my} Z`)
          .attr("fill", own ? NOTE_INK.staffDate : "#fffdf8").attr("stroke", NOTE_INK.staffDate).attr("stroke-width", own ? 0 : 1.1);
        const html = `<h3>${Math.floor(m + EPS)} 年 · ${escapeHtml(org.title)}编制</h3>`
          + list.map((change) => `<div class="tip-note">${/^随机构/.test(change.text) ? "◇" : "◆"} ${escapeHtml(change.text)}</div>`).join("")
          + `<div class="hint">点菱形在框内展开编制行</div>`;
        g.on("mouseenter", (event) => { shape.attr("transform", `translate(${mx},${my}) scale(1.25) translate(${-mx},${-my})`).attr("stroke", "#351704").attr("stroke-width", 1.2); showTooltip(event, html); })
          .on("mousemove", (event) => showTooltip(event, html))
          .on("mouseleave", () => { shape.attr("transform", null).attr("stroke", NOTE_INK.staffDate).attr("stroke-width", own ? 0 : 1.1); hideTooltip(); })
          // 按下即生效：按下后图会重绘、菱形被替换，松开时的点击会落到空白处，故屏蔽随后这一次空白点击
          .on("mousedown", (event) => event.stopPropagation())
          .on("click", (event) => event.stopPropagation())
          .on("pointerdown", (event) => {
            if (event.button !== 0) return;
            event.stopPropagation();
            event.preventDefault();
            hideTooltip();
            ignoreBlankClickUntil = performance.now() + 800;
            if (sideState.selected !== org.id) { sideState.staffOpen = true; document.getElementById("side-staff")?.classList.add("is-on"); selectOrg(org.id); }
            else toggleStaff();
          });
      }
      continue;
    }
    for (const list of changes.values()) {
      const g = staffLayer.append("g").attr("class", "staff-change").attr("data-entity-id", org.id);
      g.append("title").text(`${Math.floor(list[0].moment + EPS)}年 ${org.title}：${list.map((change) => change.text).join("；")}`);
      // 折叠时只示意“这一年编制有变化”，不分置、罢、员额：下边线内侧一条朱红短竖线，具体变化见悬停或展开
      const m = list[0].moment;
      const span = box.spans.find((item) => item.start - EPS <= m && m <= item.end + 0.05);
      const mx = span ? Math.max(x(span.start) + 2, Math.min(x(span.end) - 2, x(m))) : x(m);
      const mark = g.append("g").attr("class", "staff-mark");
      mark.append("rect").attr("x", mx - 3).attr("y", box.bottom - 9).attr("width", 6).attr("height", 9).attr("fill", "transparent");
      mark.append("line").attr("x1", mx).attr("x2", mx).attr("y1", box.bottom - 7).attr("y2", box.bottom - 1.5)
        .attr("stroke", ON_BAND.date).attr("stroke-width", 1.4);
      bindEventLink(g, org.id, { timepointIds: [...new Set(list.flatMap((change) => change.timepointIds || []))],
        relationIds: [...new Set(list.flatMap((change) => change.relationIds || []))] }, list[0].moment);
    }
  }

  // 彻底废置的机构，末端画“机构终止”竖杠（#563905 粗竖线，略高出色带）
  for (const item of itemByOrg.values()) {
    if (isUndatedMember(item.org) || !item.band.virtualNodeId || !permanentlyAbolished(model, item.org)) continue;
    const end = x(Math.max(...item.org.intervals.map((span) => span.end)));
    itemLayer.append("rect").attr("class", "abolish-end").attr("x", end - 2).attr("y", item.y - 1.5)
      .attr("width", 4).attr("height", item.stripe + 3).attr("fill", "#563905")
      .append("title").text(`${item.org.title}：彻底废置`);
  }

  // 内部合并跨行框
  for (const [targetId, entries] of absorbs) {
    const target = itemByOrg.get(targetId);
    const band = target?.band;
    if (!band?.lanes.length) continue;
    for (const moment of [...new Set(entries.map((entry) => entry.moment))]) {
      const incoming = entries.filter((entry) => entry.moment === moment);
      const row0 = Math.min(target.row0, ...incoming.map((entry) => entry.row0));
      const row1 = Math.max(target.row1, ...incoming.map((entry) => entry.row1));
      const sources = band.items.filter((item) => item.row0 >= row0 && item.row1 <= row1
        && item.org.intervals.some((span) => span.start < moment && span.end >= moment - EPS));
      const result = target.org.intervals.find((span) => span.start <= moment + EPS && span.end > moment + EPS);
      if (sources.length !== 2 || !result) continue;
      sources.sort((a, b) => a.y - b.y);
      const join = x(moment), end = x(result.end);
      const top = sources[0].y, bottom = sources[1].y + sources[1].h;
      const center = (top + bottom) / 2;
      itemLayer.append("rect").attr("class", "band merge-result-surface")
        .datum({ org: target.org, band, item: target })
        .attr("x", join - .3).attr("y", top).attr("width", end - join + .3).attr("height", bottom - top)
        .attr("fill", "transparent")
        .attr("stroke", "#918069").attr("stroke-width", 0.8);
      // 结果机构此前已在的（修造案、衣粮案），名称原只写在它原来那一行的开头：在跨两行的方框里再写一次
      const resultFit = result.start < moment - EPS ? fitItemLabel(target, target.org.title, end - join - 16, bottom - top - 2) : null;
      if (resultFit) appendLabel(textLayer, { x: join + 12, cy: center, fit: resultFit });
    }
  }

  const externalLayer = root.append("g").attr("class", "external-endpoint-layer overlay-layer");
  const showDestinations = id => {
    externalLayer.selectAll('*').remove();
    if (id == null) return;
    const item = itemByOrg.get(Number(id));
    if (!item) return;
    const records = (model.externalEndpointGroups?.get(Number(id)) || []).filter(record => record.direction === 'outgoing');
    let destinationOffset = 0;
    for (const record of records) {
      // 终止点与机构终止竖杠使用同一纪年，不能取最长段或视窗裁边。
      const end = Math.max(...item.org.intervals.map(span => span.end));
      if (!Number.isFinite(end) || end < shownRange[0] || end > shownRange[1]) continue;
      const px = x(end) + 8;
      // 年份轴右侧至详情栏之间的留白同样可用；文字绝不向左压回条带。
      const room = width - px - 4;
      if (room < 18) continue;
      const prefix = '去向：';
      const fullLabel = `→ ${record.externalTitle}`;
      // 按实际屏幕缩放控制字号，完整保留名称，空间不足只换行。
      const screenScale = Math.abs(root.node().getScreenCTM()?.a || 1);
      const font = Math.min(10, 14 / screenScale);
      const lineHeight = font * 1.5;
      const lines = [];
      let line = '';
      for (const char of fullLabel) {
        if (line && textWidth(line + char, font) > room) { lines.push(line); line = ''; }
        line += char;
      }
      if (line) lines.push(line);
      const labelWidth = Math.max(...lines.map(line => textWidth(line, font)));
      const py = item.y + rowShift(item.y) + item.stripe / 2 + font * .36 + destinationOffset;
      const labelHeight = lines.length * lineHeight;
      destinationOffset += labelHeight + 5;
      const group = externalLayer.append('g').attr('class', 'external-endpoint-badge')
        .attr('data-entity-id', item.org.id).attr('data-relation-id', record.id)
        .attr('data-external-id', record.externalId).attr('role', 'button').attr('tabindex', 0)
        .attr('aria-label', `${item.org.title}，${fullLabel}，查看关系原文`);
      group.append('rect').attr('class', 'destination-paper')
        .attr('x', px - 2).attr('y', py - font).attr('width', labelWidth + 4).attr('height', labelHeight + 2);
      const text = group.append('text').attr('x', px).attr('y', py).attr('font-size', font)
        .attr('fill', COLOR.ink).style('font-family', LEVEL_FONT_FAMILY);
      lines.forEach((line, index) => text.append('tspan').attr('x', px).attr('dy', index ? lineHeight : 0).text(line));
      const evidence = record.evidence || record.relation;
      const quotes = evidence.citations || record.relation.citations || [];
      const quotation = evidence.quotation || record.relation.quotation || '';
      const html = `<h3>${escapeHtml(record.sourceTitle)} → ${escapeHtml(record.targetTitle)}</h3>`
        + `<div>${escapeHtml(prefix + record.externalTitle)}</div>`
        + `<div>来源纪年：${escapeHtml(record.relation.sourceTime?.raw_time || record.relation.time || '未载')}</div>`
        + `<div>目标纪年：${escapeHtml(record.relation.targetTime?.raw_time || '未载')}</div>`
        + `<blockquote>${escapeHtml(quotation || '引文待加载')}</blockquote>`
        + quotes.map(q => `<div class="muted">${escapeHtml(q.citation || '')}</div>`).join('')
        + '<div class="hint">点击在详情栏核对原文</div>';
      hoverDetails.set(group.node(), {
        enter: event => showTooltip(event, html, 'destination'),
        move: event => showTooltip(event, html, 'destination'),
        leave: hideTooltip,
      });
      const activate = event => {
        event.stopPropagation(); event.preventDefault(); hideTooltip();
        if (EMBED) window.parent.postMessage({ type: 'evolution:external-relation', id: record.id,
          source: record.source, target: record.target }, window.location.origin);
        else openDrawer(model, item.org);
      };
      group.on('click', activate).on('keydown', event => { if (event.key === 'Enter' || event.key === ' ') activate(event); });
    }
    externalLayer.raise();
  };

  return { trunk, titleSpans, familyBottom, familyPath, openAtRoot, bandFill, drawBandTitle, labelRightOf, labelMidOf, linkTargets, jointCount, JOINT_TOOTH, jointTeeth, jointShape, headNotch, drawnHeight, sprouts, mergeOut, absorbs, laneMergeResults, laneMergeCut, memberCenter, rowsY, memberFill, depthOf, enclosingSpan, externalLayer, showDestinations };
}
