/**
 * 机构沿革丝带图分合连线、事件注记、外部终点、悬停卡片、局部缩放与行重排模块。
 */
import "./ribbon_renderer.js";

export function renderOverlaysAndHover({ measureOnly, model, focusKeep, shownStart, undatedList, rootHistoryOrgs, shownRange, viewWidth, zoomedStart, plotLeft, right, ROOT_X, linearScale, width, x, invert, available, warp, zoomed, viewLeft, summaryRows, footerGap, HISTORY_H, phaseTop, headerPhases, rootStripOrgs, phasesInStrip, phaseH, rootSelected, rootStaffRows, ROOT_STRIP_BASE, stripH, ROOT_STRIP_H, NOTES_BELOW, ROOT_STRIP_GEOMETRY, bands, itemByOrg, laneBand, layoutBottom, listCells, font, rowH, left, rightEdge, listHeight, bottom, TOP_TRIM, axisY, height, defs, phaseGradient, hatch, chartFrame, root, hoverDetails, gridLayer, branchLayer, bandLayer, itemLayer, linkLayer, textLayer, overlay, phaseTooltipOf, trunk, titleSpans, familyBottom, familyPath, openAtRoot, bandFill, drawBandTitle, labelRightOf, labelMidOf, linkTargets, jointCount, JOINT_TOOTH, jointTeeth, jointShape, headNotch, drawnHeight, sprouts, mergeOut, absorbs, laneMergeResults, laneMergeCut, memberCenter, rowsY, memberFill, depthOf, enclosingSpan, externalLayer, showDestinations }) {
  // ── 分合关系收集
  const placeOf = (orgId) => {
    const item = itemByOrg.get(orgId);
    // 并入灰带的机构（含整条不画的主带）：连线停在灰带上缘
    if (CTX_COLLAPSED.has(orgId) && CTX_SUMMARY_AT) {
      // 落到灰带里该机构名签所在的那一行
      const { band: host, summary } = CTX_SUMMARY_AT;
      const { top, laneH } = ctxSummaryBox(host, summary);
      const label = summary.labels.find((entry) => entry.org.id === orgId);
      const y = label ? top + CTX_SUMMARY_HEAD + label.lane * laneH + laneH / 2 - 1 : top;
      return { y, h: 0, top: host.y, bottom: host.y + host.h };
    }
    if (item) return { y: item.y + item.h / 2, h: item.h, top: item.band.y, bottom: item.band.y + item.band.h };
    const band = laneBand.get(orgId);
    if (band) return { y: band.y + band.titleH / 2, h: band.titleH * 0.6, top: band.y, bottom: band.y + band.h };
    return null;
  };
  const aliasIds = (title) => (COLLECTIVE_ALIASES[title] || []).map((alias) => model.orgByTitle.get(alias)?.id).filter(Boolean);
  const drawn = new Set();
  const farLinks = [];
  const isKnown = (id) => itemByOrg.has(id) || laneBand.has(id);
  for (const link of model.links) {
    const sources = isKnown(link.source) ? [link.source] : aliasIds(link.sourceTitle);
    const targets = isKnown(link.target) ? [link.target] : aliasIds(link.targetTitle);
    for (const source of sources) for (const target of targets) {
      const a = placeOf(source);
      const b = placeOf(target);
      if (!a || !b || source === target) continue;
      const sameRow = Math.abs(a.y - b.y) < 0.5;
      const key = `${source}:${target}:${link.moment.toFixed(4)}`;
      if (drawn.has(key)) continue;
      drawn.add(key);
      const mx = x(link.moment);
      const bandA = itemByOrg.get(source)?.band || laneBand.get(source);
      const bandB = itemByOrg.get(target)?.band || laneBand.get(target);
      if (bandA?.trunk || bandB?.trunk) continue;
      if (bandA === bandB && (laneBand.has(source) || laneBand.has(target))) continue; // 同一色带内换名，不是分合
      if (bandA === bandB && bandA?.lanes.length) continue; // 主带内的分合由方框表达，不另画线
      farLinks.push({ source, target, x: mx, y0: a.y, y1: b.y, h0: a.h, h1: b.h, moment: link.moment, inferredTime: Boolean(link.inferredTime), sameRow,
        d: `M${mx},${a.y} V${b.y}`,
        title: `${link.time}：${link.sourceTitle} → ${link.targetTitle}` });
    }
  }

  // ▲ 机构变化；◆ 编制变化（颜色取编制的金褐色）
  // 写不全（截成“…”）的注记：悬停时原处改写全文，与悬停补名同一画法（原字体、原颜色，字外一圈纸色描边，不加底框），
  // 截断的原字暂时透明，移开即复原；data-full 记着全文
  const bindFullTextReveal = () => {
    root.selectAll("text[data-full]").style("pointer-events", "all").each(function () {
      const node = this;
      const reveal = () => {
        const full = node.getAttribute("data-full");
        if (!full || node.__reveal) return;
        const local = node.getCTM(), parent = root.node().getCTM();
        if (!local || !parent) return;
        const matrix = parent.inverse().multiply(local);
        const g = root.append("g").attr("class", "overlay-layer full-text-reveal").style("pointer-events", "none")
          .attr("transform", `matrix(${matrix.a} ${matrix.b} ${matrix.c} ${matrix.d} ${matrix.e} ${matrix.f})`);
        const copy = node.cloneNode(false);
        copy.removeAttribute("data-full");
        g.node().appendChild(copy);
        // 原注记的分段着色（年份一色、文字一色）照搬：首段照旧，其余合成一段写全文
        const spans = [...node.querySelectorAll("tspan")];
        const year = /^(\d+ )/.exec(full);
        if (spans.length >= 2 && year) {
          for (const [index, text] of [year[1], full.slice(year[1].length)].entries()) {
            const tspan = spans[index].cloneNode(false);
            tspan.textContent = text;
            copy.appendChild(tspan);
          }
        } else copy.textContent = full;
        d3.select(copy).style("pointer-events", "none").style("opacity", null).style("paint-order", "stroke").style("stroke", "rgba(245, 243, 236, 0.95)")
          .style("stroke-width", "3px").style("stroke-linejoin", "round");
        // 原字只设透明（仍接收鼠标），否则一藏起就触发移开
        node.style.opacity = "0";
        node.__reveal = g;
      };
      const close = () => { node.__reveal?.remove(); node.__reveal = null; node.style.opacity = ""; };
      if (node.closest('[data-entity-id]')) hoverDetails.set(node, { enter: reveal, leave: close });
      else d3.select(node).on("mouseenter.full", reveal).on("mouseleave.full", close);
    });
  };
  // 注记图标：色带的起止、断开表示存续，图标表示是哪一种变化，两者一起读（图例见 EVENT_ICONS）
  const drawNoteMark = (px, mid, kind, note, orgId) => {
    const g = textLayer.append("g").attr("class", "event-note-mark").attr("data-kind", kind).attr("data-staff", kind === "staff" || kind === "staffEnd" ? "true" : "false");
    if (kind === "staff" || kind === "staffEnd") drawEventIcon(g, kind, px, mid);
    else g.append("path").attr("d", `M${px - 3.5},${mid + 3} L${px + 3.5},${mid + 3} L${px},${mid - 3} Z`).attr("fill", NOTE_INK.selfDate);
    if (orgId != null) g.attr("data-entity-id", orgId);
    bindEventLink(g, orgId, noteEvidence(note), note.moment);
    return g;
  };

  const topNotes = [];
  // ── 关键变化注记
  for (const band of bands) {
    const notes = [];
    for (const org of band.lanes) {
      for (const event of org.events) {
        if (!KEY_TYPES.has(event.type) || event.event.startsWith("所属")) continue;
        notes.push({ moment: event.moment, text: event.event, event });
      }
    }
    if (band.lanes.length && !band.trunk) {
      for (const link of model.links) {
        const target = itemByOrg.get(link.target);
        const source = itemByOrg.get(link.source);
        if (target?.band === band && source?.band === band && link.kind === "merge") notes.push({ moment: link.moment, text: "并案", linkKind: link.kind, linkId: link.id });
      }
      // 带内新设的成员：不是由带内已有机构分合而来的，注其设立
      const memberIds = new Set([...band.lanes, ...band.items.map((item) => item.org)].map((org) => org.id));
      for (const item of band.items) {
        for (const span of item.org.intervals) {
          if (model.links.some((link) => link.target === item.org.id && Math.abs(link.moment - span.start) < 0.05)) continue;
          if (item.org.intervals.some((other) => Math.abs(other.end - span.start) < 0.05)) continue;
          if (band.items.some((other) => other.org !== item.org && other.org.intervals.some((o) => Math.abs(o.end - span.start) < 0.05)
            && model.links.some((link) => link.source === other.org.id && link.target === item.org.id))) continue;
          if (isUndatedMember(item.org) || memberIds.size === 0) continue;
          const note = foundingNote(item.org, span);
          if (note) notes.push(note);
        }
      }
    }
    if (SHOW_STAFF) {
      for (const org of [...band.lanes, ...band.items.filter((item) => !item.notes).map((item) => item.org)]) notes.push(...staffNotes(model, org));
    }
    if (band.trunk) { topNotes.push(...notes); continue; }
    const rowTaken = new Map();
    for (const item of band.items) {
      const ordered = [...(item.notes || [])].sort((a, b) => Number(Boolean(a.staff)) - Number(Boolean(b.staff)) || a.moment - b.moment);
      for (const note of ordered) {
        const px = x(note.moment);
        const noteRow = item.noteRow ?? item.row0;
        const ty = band.rowsTop + band.rowOff[noteRow] + 0.8 + band.rowH[noteRow] - (ROW - STRIPE) + 10;
        const mid = ty - TYPE.note * 0.36;
        const w = textWidth(`${Math.floor(note.moment + EPS)} ${note.text}`, TYPE.note) + 10;
        const [left, right] = note.end ? [px - w, px] : [px, px + w];
        const taken = rowTaken.get(noteRow) || [];
        // 注记字不超出本机构色带（连同前后相接的各段）；放不下只留 ▲，原文见悬停
        let tooWide = false;
        if (band.existenceOnly) {
          const span = item.org.intervals.find((entry) => note.moment >= entry.start - 0.05 && note.moment <= entry.end + 0.05);
          let a = span?.start ?? note.moment, b = span?.end ?? note.moment;
          for (let changed = true; changed;) {
            changed = false;
            for (const entry of item.org.intervals) {
              if (Math.abs(entry.end - a) < 0.05 && entry.start < a) { a = entry.start; changed = true; }
              if (Math.abs(entry.start - b) < 0.05 && entry.end > b) { b = entry.end; changed = true; }
            }
          }
          tooWide = note.end ? px - w < x(a) - 2 : px + w > x(b) + 2;
        }
        if (tooWide || taken.some(([a, b]) => left < b + 4 && right > a - 4)) {
          // 注记画时就记下属于哪个机构（▲ 常落在前后两段的分界上，按位置认会认错）
          if (band.existenceOnly && note.onset && !tooWide) drawNoteMark(px, mid, noteKind(note), note, item.org.id).append("title").text(`${item.org.title}：${note.event?.time ?? Math.floor(note.moment + EPS)} ${note.text}`);
          continue;
        }
        taken.push([left, right]);
        rowTaken.set(noteRow, taken);
        drawNoteMark(px, mid, noteKind(note), note, item.org.id);
        // 撤销的注记写在 ▲ 左侧、右对齐，留在色带正下方
        const t = textLayer.append("text").attr("class", "annotation").attr("data-entity-id", item.org.id).attr("x", note.end ? px - 5 : px + 5).attr("y", ty).attr("font-size", TYPE.note)
          .attr("text-anchor", note.end ? "end" : "start");
        t.append("tspan").attr("fill", note.staff ? NOTE_INK.staffDate : NOTE_INK.selfDate).text(`${Math.floor(note.moment + EPS)} `);
        t.append("tspan").attr("fill", note.staff ? NOTE_INK.staff : NOTE_INK.self).text(note.text);
        if (note.full && note.full !== note.text) t.attr("data-full", `${Math.floor(note.moment + EPS)} ${note.full}`);
      }
    }
    const taken = [];
    const seen = new Set();
    const bulges = band.trunk ? band.items.flatMap((item) => item.org.intervals.map((span) => [x(span.start), x(span.end)])) : [];
    const bulgeLeft = bulges.length ? Math.min(...bulges.map(([a]) => a)) : Infinity;
    const bulgeRight = bulges.length ? Math.max(...bulges.map(([, b]) => b)) : -Infinity;
    // ▲ 机构变化先占位，◆ 编制变化填在余下的空处
    for (const note of notes.sort((a, b) => Number(Boolean(a.staff)) - Number(Boolean(b.staff)) || a.moment - b.moment)) {
      if (band.trunk && note.moment >= Math.floor(CONFIG.endMoment)) continue; // final transfer gets its own end-aligned caption
      const year = String(Math.floor(note.moment + EPS));
      if (seen.has(`${Boolean(note.staff)}${year}`)) continue;
      // 写不下全文时取首个分句，仍过长才截断；全文见悬停
      const clause = note.text.split(/[，；、（(]/)[0] || note.text;
      const text = note.text.length <= 10 ? note.text : clause.length <= 10 ? clause : `${clause.slice(0, 9)}…`;
      const px = x(note.moment);
      const w = textWidth(year, TYPE.note) + textWidth(text, TYPE.note) + 12;
      const alignEnd = note.end || px + w > x(CONFIG.endMoment) - 4;
      const left = alignEnd ? px - w : px;
      const underBulge = band.trunk && left < bulgeRight + 4 && left + w > bulgeLeft - 4;
      const noteTop = band.trunk && !underBulge ? band.y + band.titleH + band.stripH + 1 : band.noteTop;
      if (taken.some(([a, b, top]) => top === noteTop && left < b + 6 && left + w > a - 6)) continue;
      taken.push([left, left + w, noteTop]);
      seen.add(`${Boolean(note.staff)}${year}`);
      // ▲ 与年份同一行、上下居中：▲ 顶点正对该年份时刻，文字紧接其右
      const ty = noteTop + 11;
      const mid = ty - TYPE.note * 0.36;
      drawNoteMark(px, mid, noteKind(note), note, band.lanes[0]?.id);
      const t = textLayer.append("text").attr("class", "annotation").attr("x", alignEnd ? left : px + 5).attr("y", ty).attr("font-size", TYPE.note)
        .attr("data-px", px);
      t.append("tspan").attr("fill", note.staff ? NOTE_INK.staffDate : NOTE_INK.selfDate).text(`${year} `);
      t.append("tspan").attr("fill", note.staff ? NOTE_INK.staff : NOTE_INK.self).text(text);
      if (text !== note.text) t.attr("data-full", `${year} ${note.text}`);
    }
  }

  // ── 改隶他司
  const exits = [];
  for (const band of bands) {
    const orgs = [...band.lanes, ...band.items.map((item) => item.org)];
    for (const org of orgs) for (const interval of org.intervals) {
      if (interval.exit?.kind !== "移出" || !interval.exit.to.length) continue;
      // 去向在图内的不写（有连线或同行承接）；中途改隶拆出的分身例外：本机构已另起一行，去向要写明
      if (!org.displayOf && interval.exit.to.every((to) => itemByOrg.has(to.id) || laneBand.has(to.id))) continue;
      exits.push({ band, org, interval, dest: exitText(interval.exit) });
    }
  }
  const AT_REFORM = CONFIG.endNear;
  for (const entry of exits.filter((item) => item.interval.end >= AT_REFORM)) {
    const from = placeOf(entry.org.id);
    if (!from) continue;
    textLayer.append("text").attr("class", "band-label exit-inside").attr("data-entity-id", entry.org.id).attr("x", x(entry.interval.end) - 6).attr("y", from.y + 12 * 0.36)
      // 浅底虚线框（未载）上用深色字
      .attr("text-anchor", "end").attr("font-size", 10).style("fill", isUndatedMember(entry.org) ? COLOR.ink : ON_BAND.dest).text(entry.dest.replace(/^改隶/, "→ "));
  }
  // 中途改隶的下级：细带平头截止，去向就写在本行截止处之后（此后本行空着），不再拉线穿过其他细带
  const inlineExit = (entry) => {
    const item = itemByOrg.get(entry.org.id);
    if (!item) return false;
    const px = x(entry.interval.end);
    // 本行之后的色带：同行的其他机构，以及本机构自己的后续各段（撤后复置的后段与去向注不能相叠）
    const nextStart = Math.min(x(CONFIG.endMoment) - 4, ...[...itemByOrg.values()]
      .filter((other) => other.band === item.band && other.row0 <= item.row1 && other.row1 >= item.row0)
      .flatMap((other) => other.org.intervals.map((interval) => x(interval.start)))
      .filter((start) => start > px + 1));
    const text = `→ ${entry.dest.replace(/^改隶/, "改隶")}`;
    const room = nextStart - px - 8;
    if (room < textWidth("→ 改隶", 10) + 20) {
      // 截止处之后写不下（贴近图右端）：写进色带末端内侧、右对齐
      const inside = `→ ${entry.dest.replace(/^改隶/, "")}`;
      const x0 = x(entry.interval.start);
      if (px - x0 < textWidth(inside, 10) + 12) return false;
      textLayer.append("text").attr("class", "band-label exit-inside").attr("data-entity-id", entry.org.id).attr("x", px - 6).attr("y", item.y + item.stripe / 2 + 10 * 0.36)
        .attr("text-anchor", "end").attr("font-size", 10).style("fill", ON_BAND.dest).text(inside);
      return true;
    }
    const fit = textWidth(text, 10) <= room ? text : `${text.slice(0, Math.max(3, Math.floor(room / 10) - 1))}…`;
    const fullExit = fit === text ? null : text;
    const y = item.y + item.stripe / 2 + 10 * 0.36;
    textLayer.append("text").attr("class", "band-label").attr("data-entity-id", entry.org.id).attr("x", px + 4).attr("y", y).attr("font-size", 10)
      .style("fill", "#866d6d").attr("data-full", fullExit).text(fit);
    return true;
  };
  for (const entry of exits) {
    if (entry.interval.end < AT_REFORM) inlineExit(entry);
  }
  // 已核对案例保持阶段标记；通用机构的根变化按真实日期标出，不依赖模型分期。
  const topLayer = root.append("g").attr("class", "top-event-notes");
  const boundaries = rootEventMarkers({ phases: PHASES, notes: topNotes, start: START, end: END,
    endMoment: CONFIG.endMoment, endText: CONFIG.endNote.text, configured: CONFIG.hasConfiguredPhases })
    // 显示截止不是历史事件；与最后一个真实事件挤在同一图标宽度时，
    // 保留真实事件和原年份坐标，截止范围仍由时间轴右端表达。
    .filter((marker, index, all) => CONFIG.hasConfiguredPhases || !marker.terminal || marker.notes.length
      || index === 0 || x(marker.moment) - x(all[index - 1].moment) >= 10);
  let lastTopCaptionRight = -Infinity;
  for (const [eventIndex, boundary] of boundaries.entries()) {
    const moment = boundary.moment;
    const px = x(moment);
    const py = phasesInStrip ? ROOT_STRIP_GEOMETRY.STRIP_TOP + ROOT_STRIP_GEOMETRY.STRIP_H + staffHeightOf(rootStaffRows) + 8 : phaseTop + phaseH + 12;
    const nextMoment = boundaries[eventIndex + 1]?.moment ?? END;
    const notes = boundary.notes;
    const unique = [...new Map(notes.map((note) => [`${note.moment}:${note.text}`, note])).values()];
    const heading = `${Math.floor(moment + EPS)}年 · ${boundary.text}`;
    const html = `<h3>${escapeHtml(heading)}</h3>${unique.map((note) =>
      `<p>${escapeHtml(note.event?.time || `${Math.floor(note.moment + EPS)}年`)}：${escapeHtml(note.text)}</p>${(note.event?.quotes || []).map((quote) =>
        `<blockquote>${escapeHtml(quote.quotation || "")}</blockquote><p>${escapeHtml(quote.citation || "")}</p>`).join("")}`).join("")}`;
    // 悬停只给简要：每条记载一行（时间、事由），引文只摘一句、出处一行；全文点开后在侧栏看
    const clip = (text, n) => { const chars = Array.from(String(text || "").replace(/\s+/g, "")); return chars.length > n ? `${chars.slice(0, n).join("")}…` : chars.join(""); };
    const hoverHtml = `<h3>${escapeHtml(heading)}</h3>${unique.slice(0, 4).map((note) => {
      const quote = (note.event?.quotes || [])[0];
      return `<div class="tip-note"><span class="muted">${escapeHtml(note.event?.time || `${Math.floor(note.moment + EPS)}年`)}</span> ${escapeHtml(note.text)}</div>`
        + (quote?.quotation ? `<blockquote>${escapeHtml(clip(quote.quotation, 48))}</blockquote>` : "")
        + (quote?.citation ? `<div class="tip-cite">${escapeHtml(clip(quote.citation, 30))}</div>` : "");
    }).join("")}${unique.length > 4 ? `<div class="muted">另有 ${unique.length - 4} 条</div>` : ""}<div class="hint">点击查看全部原文</div>`;
    const open = () => {
      hideTooltip();
      document.getElementById("drawer-body").innerHTML = html;
      document.getElementById("drawer").hidden = false;
    };
    const icon = topLayer.append("g").attr("transform", `translate(${px},${py})`)
      .attr("role", "button").attr("tabindex", 0).attr("aria-label", `${heading}：${unique.map((note) => note.text).join("；")}`)
      .style("cursor", "pointer").on("mouseenter", (event) => showTooltip(event, hoverHtml)).on("mouseleave", hideTooltip)
      .on("click", open).on("keydown", (event) => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); open(); } });
    const staff = false;
    icon.append("rect").attr("x", -5).attr("y", -5).attr("width", 10).attr("height", 10).attr("fill", "transparent");
    icon.append("path").attr("d", staff
      ? "M0,-3.5 L3.5,0 L0,3.5 L-3.5,0 Z"
      : "M-3.5,3 L3.5,3 L0,-3 Z")
      .attr("fill", staff ? NOTE_INK.staffDate : NOTE_INK.selfDate);
    const terminal = boundary.terminal;
    const caption = `${Math.floor(moment + EPS)} ${boundary.text}`;
    const rightRoom = x(nextMoment) - px - 16;
    const leftRoom = Math.min(160, px - lastTopCaptionRight - 16);
    // 右边写不全而左边写得下（或左边更宽）时写在左边，免得贴近图右端的注记被截成“1155…”
    const fullWidth = textWidth(caption, 10);
    const labelOnLeft = terminal || (rightRoom < fullWidth && (leftRoom >= fullWidth || leftRoom > rightRoom) && leftRoom >= 30);
    const room = labelOnLeft ? (CONFIG.hasConfiguredPhases && terminal ? 160 : leftRoom) : rightRoom;
    if (room >= 30) {
      let label = caption;
      while (label.length > 1 && textWidth(label + (label === caption ? "" : "…"), 10) > room) label = label.slice(0, -1);
      const shownLabel = label === caption ? label : `${label}…`;
      icon.append("text").attr("data-full", shownLabel === caption ? null : caption).attr("x", labelOnLeft ? -8 : 8).attr("text-anchor", labelOnLeft ? "end" : "start").attr("y", 3.6).attr("font-size", 10)
        .attr("fill", staff ? NOTE_INK.staff : NOTE_INK.self).text(shownLabel);
      lastTopCaptionRight = labelOnLeft ? px - 8 : px + 8 + textWidth(shownLabel, 10);
    }
  }

  // ── 根机构主带：图顶一条深色粗带，与下级的浅色细条显然不同。同一名称首尾相接的各段连成一段，
  // 改名处留一道细缝并在带内换写新名；撤并处断开，断处写本机构在该时刻的记载（复置已由上面的 ▲ 注明）
  if (rootStripOrgs.length) {
    const stripLayer = root.append("g").attr("class", "root-strip");
    const { STRIP_TOP, STRIP_H } = ROOT_STRIP_GEOMETRY, cy = STRIP_TOP + STRIP_H / 2;
    const runs = [];
    for (const { org, span } of rootStripOrgs.flatMap((org) => org.intervals.filter((entry) => !entry.displayOnly).map((span) => ({ org, span })))
      .sort((a, b) => a.span.start - b.span.start)) {
      const last = runs.at(-1);
      if (last && last.org === org && Math.abs(span.start - last.end) < 0.05) { last.end = Math.max(last.end, span.end); last.endSpan = span; }
      else runs.push({ org, start: span.start, end: span.end, startSpan: span, endSpan: span });
    }
    // ── 根机构外框：与下级家族框同一编码——根机构主带即框顶的标题条，全部下级都在框内。
    // 首尾相接的改名同属一框；撤后复置的另起一框。框线用根机构的深色，比下级框粗
    const frameOf = new Map();
    const frames = [];
    for (const run of runs) {
      const last = frames.at(-1);
      if (last && run.start <= last.end + 0.05) { last.end = Math.max(last.end, run.end); last.runs.push(run); }
      else frames.push({ start: run.start, end: run.end, runs: [run] });
    }
    for (const frame of frames) {
      for (const run of frame.runs) frameOf.set(run, frame);
      const fx0 = Math.max(x(frame.start) - ROOT_FRAME_PAD, Number.isFinite(viewLeft) ? viewLeft : -Infinity);
      const fx1 = x(frame.end) + ROOT_FRAME_PAD;
      stripLayer.append("rect").attr("class", "root-frame").attr("x", fx0).attr("y", STRIP_TOP)
        .attr("width", Math.max(0, fx1 - fx0)).attr("height", bottom - STRIP_TOP)
        .attr("fill", "none").attr("stroke", COLOR.trunk).attr("stroke-width", 1.6).style("pointer-events", "none");
    }
    runs.forEach((run, index) => {
      const next = runs[index + 1];
      const renamedNext = next && next.start <= run.end + 0.05;
      // 外框首尾的标题条铺到框边
      const frame = frameOf.get(run);
      const padLeft = frame && frame.runs[0] === run ? ROOT_FRAME_PAD : 0, padRight = frame && frame.runs.at(-1) === run ? ROOT_FRAME_PAD : 0;
      // 改名处原留 2px 细缝表示改名；分期写进主带时不留缝（改名由阶段分界与下方 ▲ 注记表示，主带只有一种分界细线）
      const gap = phasesInStrip ? 0 : 1;
      const sx0 = Math.max(x(run.start) - padLeft, Number.isFinite(viewLeft) ? viewLeft : -Infinity) + (index > 0 && run.start <= runs[index - 1].end + 0.05 ? gap : 0);
      const sx1 = Math.max(sx0 + 2, x(run.end) + padRight - (renamedNext ? gap : 0));
      const rect = stripLayer.append("rect").attr("x", sx0).attr("y", STRIP_TOP).attr("width", sx1 - sx0).attr("height", STRIP_H).attr("fill", COLOR.trunk)
        .attr("stroke", rootSelected === run.org ? "#a0432e" : null).attr("stroke-width", rootSelected === run.org ? 1.6 : null)
        .attr("data-entity-id", run.org.id).style("cursor", "pointer").on("click", (event) => { event.stopPropagation(); selectOrg(run.org.id); });
      rect.append("title").text(`${run.org.title}：${run.startSpan.startLabel || Math.floor(run.start + EPS)}—${run.endSpan.endLabel || Math.floor(run.end + EPS)}`);
      // 带内写名：写得下全名写全名，只够一字的写首字
      const nameSize = rootSelected === run.org ? Math.max(ROOT_NAME_SIZE, focusFont()) : ROOT_NAME_SIZE;
      const name = run.org.title, nameRoom = sx1 - sx0 - 10;
      const shownName = textWidth(name, nameSize) <= nameRoom ? name : nameRoom >= nameSize + 1 ? name[0] : "";
      if (shownName && !phasesInStrip) stripLayer.append("text").attr("class", "root-strip-name").attr("x", sx0 + 8).attr("y", cy + nameSize * 0.36)
        .attr("font-size", nameSize).attr("letter-spacing", 4).style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", "#f5f1e6").attr("pointer-events", "none").text(shownName);
      if (run.end >= END - 0.05 || renamedNext) return;
      const atEnd = run.org.events.filter((event) => Math.abs(event.moment - run.end) < 0.05 && event.event)
        .sort((a, b) => Number(b.effect === "deactivate") - Number(a.effect === "deactivate"));
      const ending = atEnd[0]?.event || (run.endSpan.exit?.to?.length ? exitText(run.endSpan.exit) : "");
      if (!ending) return;
      const caption = `${Math.floor(run.end + EPS)} ${ending}`;
      const fit = (room) => {
        let label = caption;
        while (label.length > 1 && textWidth(label + (label === caption ? "" : "…"), 10) > room) label = label.slice(0, -1);
        return label === caption ? label : `${label}…`;
      };
      // 断处之后写得下就写在断处右侧；否则写进本段末端内侧、右对齐（浅色字）；都写不下只留悬停
      const rightRoom = (next ? x(next.start) : x(END)) - sx1 - 12;
      const insideRoom = phasesInStrip ? 0 : sx1 - sx0 - 12 - (shownName ? textWidth(shownName, nameSize) + 16 : 0);
      const outside = rightRoom >= Math.min(textWidth(caption, 10), 60);
      const room = outside ? rightRoom : insideRoom;
      if (room < 30) return;
      const shown = fit(room);
      const t = stripLayer.append("text").attr("class", "annotation").attr("data-full", shown === caption ? null : caption).attr("x", outside ? sx1 + 5 : sx1 - 6).attr("y", cy + 3.6)
        .attr("font-size", 10).attr("text-anchor", outside ? "start" : "end").attr("pointer-events", "none");
      t.append("tspan").attr("fill", outside ? NOTE_INK.selfDate : "#f5f1e6").text(shown.slice(0, shown.indexOf(" ") + 1));
      t.append("tspan").attr("fill", outside ? NOTE_INK.self : "#f5f1e6").text(shown.slice(shown.indexOf(" ") + 1));
      rect.select("title").text(`${rect.select("title").text()}\n${caption}`);
    });
    // 分期写进主带：按分期分格，分期之间一道浅色细线；格内写分期名（写不下竖写，再不下只留悬停）。
    if (phasesInStrip) {
      const stripLeft = Math.min(...runs.map((run) => x(run.start))) - ROOT_FRAME_PAD;
      const ink = "#f5f1e6";
      headerPhases.forEach((phase, index) => {
        const px0 = index === 0 ? Math.max(stripLeft, Number.isFinite(viewLeft) ? viewLeft : -Infinity) : x(phase.from);
        const px1 = x(phase.to);
        const w = px1 - px0;
        if (w <= 0) return;
        const g = stripLayer.append("g").attr("class", "strip-phase");
        const tip = phase.modelSuggested
          ? `<h3>${escapeHtml(phase.name)}</h3><div class="muted">模型建议 · ${Math.floor(phase.from + EPS)}—${Math.floor(phase.to + EPS)}</div>`
            + `${phase.summary ? `<p>${escapeHtml(phase.summary)}</p>` : ""}<div class="muted">依据：${escapeHtml(phase.evidenceIds.join("、"))}</div>`
            + `${phase.uncertainties?.length ? `<div class="muted">不确定性：${escapeHtml(phase.uncertainties.join("；"))}</div>` : ""}`
          : `<h3>${escapeHtml(phase.name)}</h3><div class="muted">${Math.floor(phase.from + EPS)}—${Math.floor(phase.to + EPS)}</div>`;
        g.append("rect").attr("x", px0).attr("y", STRIP_TOP).attr("width", w).attr("height", STRIP_H)
          .attr("fill", "transparent").style("pointer-events", "all").style("cursor", "default")
          .on("mouseenter mousemove", (event) => showTooltip(event, tip))
          .on("mouseleave", hideTooltip);
        if (index > 0) g.append("line").attr("x1", px0).attr("x2", px0).attr("y1", STRIP_TOP + 5).attr("y2", STRIP_TOP + STRIP_H - 5)
          .attr("stroke", ink).attr("stroke-opacity", 0.55).attr("stroke-width", 1).style("pointer-events", "none");
        const size = Math.min(ROOT_NAME_SIZE, 18);
        const nameW = textWidth(phase.name, size) + (Array.from(phase.name).length - 1) * 2;
        const status = index === 0 && phase.modelSuggested ? "模型建议" : "";
        if (w > nameW + 14) {
          g.append("text").attr("class", "root-strip-name").attr("x", px0 + 8).attr("y", STRIP_TOP + STRIP_H / 2 + size * 0.36)
            .attr("font-size", size).attr("letter-spacing", 2).style("font-family", LEVEL_FONT_FAMILY)
            .attr("fill", ink).attr("pointer-events", "none").text(phase.name);
          if (status && w > nameW + textWidth(status, 10) + 30) g.append("text").attr("x", px0 + 16 + nameW).attr("y", STRIP_TOP + STRIP_H / 2 + 3.6)
            .attr("font-size", 10).attr("fill", ink).attr("fill-opacity", 0.7).attr("pointer-events", "none").text(status);
        } else {
          // 写不全：横写放得下的前几个字加“…”，一个字都放不下就不写（悬停看全）
          const small = Math.min(size, 13);
          const list = Array.from(phase.name);
          let shown = "";
          for (let n = list.length - 1; n >= 1; n -= 1) {
            const text = `${list.slice(0, n).join("")}…`;
            if (textWidth(text, small) + 8 <= w) { shown = text; break; }
          }
          if (shown) g.append("text").attr("class", "root-strip-name").attr("x", px0 + 4).attr("y", STRIP_TOP + STRIP_H / 2 + small * 0.36)
            .attr("font-size", small).style("font-family", LEVEL_FONT_FAMILY).attr("fill", ink).attr("pointer-events", "none").text(shown);
        }
      });
    }
  }

  // ── 底部时间轴：直接用主项目的历史时间轴原稿，年份比例尺换成本图的 x(year)，与色带逐年对齐。
  // 局部放大时按可见的年份段重画（yearScale 为屏幕上的年份位置）
  const historyHost = svg.append("g").attr("class", "history-host");
  const paintHistory = (yearScale, h0, h1) => {
    if (!HISTORY.svg || EMBED_AXIS) return;   // 嵌入时用原项目的时间线
    historyHost.selectAll("*").remove();
    const H = HISTORY_GEOMETRY;
    const hist = document.importNode(new DOMParser().parseFromString(HISTORY.svg, "image/svg+xml").documentElement, true);
    const x0 = yearScale(h0), x1 = yearScale(h1);
    // 原稿框线：起点左侧、终点右侧的固定留白照搬，中间按可见时段线性映射（数据标签由 bindHierarchyHistory 重排）
    const sx = (xo) => (xo <= H.startX ? x0 - (H.startX - xo) : xo >= H.endX ? x1 + Math.min(8.45, xo - H.endX) : x0 + (xo - H.startX) / (H.endX - H.startX) * (x1 - x0));
    for (const e of hist.querySelectorAll("line,rect,text")) {
      const t = e.getAttribute("transform")?.match(/translate\(([-.\d]+)/);
      const ox = e.tagName === "line" ? Math.max(+e.getAttribute("x1"), +e.getAttribute("x2")) : t ? +t[1] : +(e.getAttribute("x") ?? 999);
      if (ox < 190) { e.style.display = "none"; continue; }   // 与主项目同：去掉左侧行名栏
      for (const attr of ["x1", "x2"]) if (e.hasAttribute(attr)) e.setAttribute(attr, sx(+e.getAttribute(attr)));
      if (e.tagName === "rect" && e.hasAttribute("x")) { const rx = +e.getAttribute("x"), rw = +e.getAttribute("width"); e.setAttribute("x", sx(rx)); e.setAttribute("width", Math.max(0, sx(rx + rw) - sx(rx))); }
      if (e.tagName === "text") {
        const tr = e.getAttribute("transform");
        if (tr) e.setAttribute("transform", tr.replace(/translate\(([-.\d]+)[ ,]([-.\d]+)\)/, (_, tx, ty) => `translate(${sx(+tx)} ${ty})`));
      }
    }
    hist.setAttribute("x", 0);
    hist.setAttribute("y", axisY);
    hist.setAttribute("width", width);
    hist.setAttribute("height", HISTORY_H);
    hist.setAttribute("viewBox", `0 ${H.top} ${width} ${HISTORY_H}`);
    hist.style.overflow = "visible";
    bindHierarchyHistory(hist, { meta: HISTORY.meta, yearScale, YEAR_MIN: Math.ceil(h0), YEAR_MAX: Math.max(Math.ceil(h0), Math.ceil(h1) - 1), TIMELINE_SCALE_END: h1 });
    historyHost.node().appendChild(hist);
    // 年份字与主项目一样逢十年写一个；可见时段越短写得越密，重叠的再往后让，隐去
    const viewSpan = h1 - h0;
    const labelStep = viewSpan > 70 ? 10 : viewSpan > 30 ? 5 : viewSpan > 12 ? 2 : 1;
    for (const t of hist.querySelectorAll("text")) {
      const m = /^(\d+)年$/.exec((t.textContent || "").trim());
      if (m && +m[1] % labelStep !== 0) {
        const y = +(t.getAttribute("transform")?.match(/translate\([-.\d]+[ ,]([-.\d]+)/)?.[1] ?? t.getAttribute("y") ?? 0);
        if (Math.abs(y - 1008.07) < 3) t.style.display = "none";
      }
    }
    const yearTexts = [...hist.querySelectorAll("text")].filter((t) => /^\d+年$/.test((t.textContent || "").trim()) && t.style.display !== "none")
      .map((t) => { try { return { t, box: t.getBBox() }; } catch { return null; } })
      .filter((entry) => entry && entry.box.width > 0).sort((a, b) => a.box.x - b.box.x);
    let lastRight = -Infinity;
    for (const { t, box } of yearTexts) {
      if (box.x < lastRight + 6) t.style.display = "none";
      else lastRight = box.x + box.width;
    }
  };
  if (!EMBED_AXIS) paintHistory(x, START, END);
  // ── 交互
  const cursor = overlay.append("g").style("display", "none");
  cursor.append("line").attr("class", "cursor-line").attr("y1", phaseTop + phaseH).attr("y2", axisY);
  const cursorLabel = cursor.append("text").attr("class", "cursor-label").attr("font-size", 11).attr("y", phaseTop + phaseH + 13);
  svg.on("mousemove.cursor", (event) => {
    const [px, py] = d3.pointer(event, root.node());   // 图层坐标（局部放大后照样对）
    if (px < plotLeft || px > Math.min(x(END), width) || py < phaseTop || py > axisY) { cursor.style("display", "none"); return; }
    cursor.style("display", null).attr("transform", `translate(${px},0)`);
    cursorLabel.attr("x", 5).attr("text-anchor", "start").text(`${Math.floor(invert(px))}年`);
    // 用屏幕边界判断剩余空间，兼容图层局部放大与 iframe 宽度。
    const matrix = cursorLabel.node().getScreenCTM();
    if (matrix) {
      const labelWidth = cursorLabel.node().getComputedTextLength();
      const right = new DOMPoint(5 + labelWidth, 0).matrixTransform(matrix).x;
      const viewportRight = Math.min(svg.node().getBoundingClientRect().right, window.innerWidth);
      if (right > viewportRight - 4) cursorLabel.attr("x", -5).attr("text-anchor", "end");
    }
  }).on("mouseleave.cursor", () => cursor.style("display", "none"));

  const hitOf = (datum, event) => {
    const moment = invert(d3.pointer(event, root.node())[0]);
    if (datum.strip) return { html: stripHtml(datum.strip) };
    if (datum.org) {
      const hit = orgAt([datum.org], moment);
      return hit ? { html: bandHtml(model, hit, moment), org: datum.org } : null;
    }
    const members = datum.band.items.map((item) => orgAt([item.org], moment)).filter(Boolean).map((hit) => hit.org.title);
    return { html: `<h3>〔${escapeHtml(datum.band.label)}〕</h3><div class="muted">${Math.floor(moment)}年在任：</div><div>${escapeHtml(members.join("、") || "无")}</div>` };
  };
  overlay.attr("class", "overlay-layer");   // 悬停时不虚化（演变连线、游标都在这层）
  // 悬停层的连线不接收鼠标：否则鼠标一碰到线就算离开了色带，连线恢复全亮、别处仍淡，强调错乱
  const hoverLinks = overlay.append("g").attr("class", "hover-links").style("pointer-events", "none");
  let appearClass = "appear";
  const LINK_STYLE = {
    faint: { opacity: 0.85, width: 1.4, dash: "4 3", head: 7, half: 3.6, r: 2.6, label: TYPE.small },
    mid: { opacity: 0.45, width: 1.3, dash: "4 3", head: 6, half: 3.2, r: 2.4, label: TYPE.small },
    strong: { opacity: 1, width: 1.8, dash: "4 3", head: 9, half: 4.5, r: 3.2, label: TYPE.note },
    context: { opacity: 0.1, width: 1, dash: "3 2", head: 4, half: 2.4, r: 1.6, label: TYPE.small },
  };
  // 分合的类型：几处并成一处为“合”，一处分成几处为“分”；一对一的见 kindOf 内说明
  const covers = (id, moment) => model.orgById.get(id)?.intervals.some((span) => span.start < moment - 0.05 && span.end > moment + 0.05);
  const sameMoment = (p, q) => Math.abs(p.moment - q.moment) < 0.05;
  const RECORDED_KIND = { rename: "改", reorganize: "改", merge: "合", incorporate: "合", split: "分" };
  const kindOf = (bundle) => {
    const recorded = new Set(bundle.links.map((l) => RECORDED_KIND[model.links.find((other) => other.source === l.source && other.target === l.target && sameMoment(other, l))?.kind]));
    if (recorded.size === 1 && !recorded.has(undefined)) return [...recorded][0];
    const [link] = bundle.links;
    const into = model.links.filter((other) => other.target === link.target && sameMoment(other, link));
    const outOf = model.links.filter((other) => other.source === link.source && sameMoment(other, link));
    const sources = new Set([...bundle.links.map((l) => l.source), ...into.map((l) => l.source)]);
    const targets = new Set([...bundle.links.map((l) => l.target), ...outOf.map((l) => l.target)]);
    if (sources.size > 1 && targets.size > 1) return "改";
    if (sources.size > 1) return "合";
    if (targets.size > 1) return "分";
    const record = model.links.find((other) => other.source === link.source && other.target === link.target && sameMoment(other, link));
    if (record && (["rename", "reorganize"].includes(record.kind) || /改为|改置|改名|更名/.test(record.event || ""))) return "改";
    if (covers(link.target, link.moment)) return "合";
    if (covers(link.source, link.moment)) return "分";
    return "改";
  };
  // 榫卯接头：色带末端的尖头表示“去往别处”（分成几处就几个尖头），开头的凹口表示“接自别处”（几处并入就几个凹口）。
  // 接头的形状由色带本身画出（见 jointShape）；这里只在接头处放一块透明的点击区，点开分合小图
  const drawJoint = (g, { px, y, h, head, bundle, kind }) => {
    const rowH = Math.min(h, 26), top = y - h / 2;
    g.append("rect").attr("class", `band-joint ${head ? "joint-head" : "joint-tail"}`).attr("data-joint-key", bundleKey(bundle))
      .attr("x", head ? px : px - 3).attr("y", top).attr("width", head ? 9 : 12).attr("height", rowH).attr("fill", "transparent")
      .style("pointer-events", "all").style("cursor", "pointer")
      .on("click", (event) => { event.stopPropagation(); toggleLinkCard(bundle, kind, px, y + h / 2, true); })
      .append("title").text("点开看这次分合的前后与原文");
    return 7;
  };
  // 悬停、选中某机构时，它的分合涉及的各段色带框线加深
  const markRelated = (bundle) => {
    const ids = new Set(bundle.links.flatMap((link) => [String(link.source), String(link.target)]));
    root.selectAll(".band[data-entity-id]").filter(function () { return ids.has(this.getAttribute("data-entity-id")); })
      .classed("joint-related", true);
  };
  // 接头所在那一段色带此刻的实际位置（聚焦时行会挪动，连线数据里的 y 是挪动前的）
  const jointAnchorY = (layer, id, px, side) => {
    const matrix = layer.node().getScreenCTM?.();
    if (!matrix) return null;
    const sx = new DOMPoint(px, 0).matrixTransform(matrix).x;
    const shapes = [...root.node().querySelectorAll(`.band[data-entity-id="${id}"] > path.band-shape, .band[data-entity-id="${id}"] > rect`)]
      .map((node) => node.getBoundingClientRect()).filter((r) => r.width && r.height)
      .filter((r) => (side === "out" ? Math.abs(r.right - sx) < 14 : Math.abs(r.left - sx) < 4));
    if (!shapes.length) return null;
    const r = shapes[0];
    const sy = r.height > 60 ? r.top + 14 : (r.top + r.bottom) / 2;
    return new DOMPoint(sx, sy).matrixTransform(matrix.inverse()).y;
  };
  const titleOfOrg = (id) => model.orgById.get(id)?.title || String(id);
  const VERB = { 合: "合入", 分: "分出", 改: "改为" };
  const drawStubs = (layer, bundle, level, kind) => {
    const outer = layer.append("g").attr("class", `${level === "faint" ? "" : appearClass} link-bundle link-stub`).attr("data-level", level);
    const g = outer.append("g").attr("opacity", level === "faint" ? 0.9 : level === "context" ? LINK_STYLE.context.opacity : 1);
    const inferredTime = bundle.links.some((link) => link.inferredTime);
    outer.append("title").text([...new Set(bundle.links.map((link) => link.title))].join("\n") + (inferredTime ? "\n（时间推定，辞典未载）" : ""));
    const px = bundle.x;
    const q = inferredTime ? "?" : "";
    const extentOf = (tx, text, anchor) => {
      const w = textWidth(text, TYPE.small);
      const x0 = anchor === "end" ? tx - w : tx;
      return [x0, x0 + w];
    };
    const tag = (tx, y, text, anchor) => {
      const [x0, x1] = extentOf(tx, text, anchor);
      const clash = [...layer.node().querySelectorAll(".link-stub-tag")].some((node) => {
        const ox = Number(node.getAttribute("x")), oy = Number(node.getAttribute("y")) - TYPE.small * 0.36;
        const [o0, o1] = extentOf(ox, node.textContent, node.getAttribute("text-anchor"));
        return Math.abs(oy - y) < TYPE.small && o0 < x1 + 3 && x0 < o1 + 3;
      });
      if (clash) return null;
      return g.append("text").attr("class", "link-stub-tag").attr("x", tx).attr("y", y + TYPE.small * 0.36)
        .attr("text-anchor", anchor).attr("font-size", TYPE.small).text(text);
    };
    const rowRoom = (y) => {
      const inRow = [...itemByOrg.values()].filter((item) => item.y - 1 <= y && y <= item.y + item.stripe + 1);
      const starts = inRow.flatMap((item) => item.org.intervals.filter((span) => Math.abs(x(span.end) - px) >= 2).map((span) => x(span.start)))
        .filter((sx) => sx > px - 1);
      const ends = inRow.flatMap((item) => item.org.intervals.filter((span) => Math.abs(x(span.end) - px) < 2).map((span) => x(span.start)));
      return { right: Math.min(Infinity, ...starts) - px, left: ends.length ? px - Math.max(...ends) : 0 };
    };
    const out = (link, n, names, short) => {
      let y = link.y0;
      drawJoint(g, { id: link.source, px, y, h: link.h0, n, head: false, bundle, kind });
      y = jointAnchorY(layer, link.source, px, "out") ?? y;
      const room = rowRoom(y);
      for (const text of [`→ ${names}${q}`, short]) {
        const need = textWidth(text, TYPE.small) + 4;
        if (room.right - 12 >= need) { tag(px + 11, y, text, "start"); return; }
      }
    };
    const into = (link, n) => drawJoint(g, { id: link.target, px, y: link.y1, h: link.h1, n, head: true, bundle, kind });
    const namesOf = (ids) => [...new Set(ids.map(titleOfOrg))].join("、");
    if (bundle.kind === "merge") {
      const last = bundle.links[0];
      const sources = new Set([...bundle.links, ...model.links.filter((other) => other.target === last.target && sameMoment(other, last))]
        .map((link) => link.source)).size;
      const seen = new Set();
      for (const link of bundle.links.filter((item) => !item.sameRow)) {
        if (seen.has(link.y0)) continue;
        seen.add(link.y0);
        out(link, 1, titleOfOrg(link.target), (VERB[kind] || kind) + q);
      }
      into(last, Math.max(1, sources));
    } else {
      const first = bundle.links[0];
      const targets = new Set([...bundle.links, ...model.links.filter((other) => other.source === first.source && sameMoment(other, first))]
        .map((link) => link.target));
      out(first, targets.size, namesOf([...targets]), targets.size > 1 ? `${kind === "改" ? "改为" : "分为"}${targets.size}处${q}` : `${VERB[kind] || kind}${q}`);
      const seen = new Set();
      for (const link of bundle.links) { if (!seen.has(link.y1)) { seen.add(link.y1); into(link, 1); } }
    }
  };
  const linkCardLayer = overlay.append("g").attr("class", "link-card-layer");
  let linkCardKey = null;
  const bundleKey = (bundle) => bundle.links.map((link) => `${link.source}:${link.target}:${link.moment.toFixed(3)}`).sort().join("|");
  // 小图展开时，这次分合涉及的各段色带框线加深
  const markJoints = (key, on) => {
    const ids = new Set(key.split("|").flatMap((part) => part.split(":").slice(0, 2)));
    root.selectAll(".band[data-entity-id]").filter(function () { return ids.has(this.getAttribute("data-entity-id")); })
      .classed("joint-active", on);
  };
  const closeLinkCard = () => { if (linkCardKey) markJoints(linkCardKey, false); linkCardLayer.selectAll("*").remove(); linkCardKey = null; };
  const toggleLinkCard = (bundle, kind, px, py, below = false) => {
    const key = bundleKey(bundle);
    const reopen = linkCardKey !== key;
    closeLinkCard();
    if (!reopen) return;
    linkCardKey = key;
    const records = bundle.links.map((link) => model.links.find((other) => other.source === link.source && other.target === link.target && sameMoment(other, link))).filter(Boolean);
    const titleOf = (id) => model.orgById.get(id)?.title || String(id);
    const word = { 合: "合并", 分: "分出", 改: "改置" }[kind] || kind;
    const SIZE = TYPE.small, W = 250, PAD = 8, LINE = SIZE + 5;
    const wrap = (text, max) => {
      const lines = [];
      let line = "";
      for (const ch of [...text]) {
        if (textWidth(line + ch, SIZE) > W - PAD * 2) { lines.push(line); line = ""; if (lines.length === max) break; }
        line += ch;
      }
      if (lines.length < max && line) lines.push(line);
      else if (lines.length === max && lines.length) lines[max - 1] = lines[max - 1].slice(0, -1) + "…";
      return lines;
    };
    markJoints(key, true);
    // 小图：左列是之前的机构、右列是之后的机构（同一时刻同一去向或同一来源的全部算上，含同一行承接的），中间连线
    const first = bundle.links[0];
    const all = model.links.filter((other) => sameMoment(other, first)
      && (bundle.links.some((l) => l.target === other.target) || bundle.links.some((l) => l.source === other.source)));
    const before = [...new Set([...bundle.links, ...all].map((l) => titleOf(l.source)))];
    const after = [...new Set([...bundle.links, ...all].map((l) => titleOf(l.target)))];
    const head = [`${Math.floor(first.moment)}年 · ${word}`];
    const time = records[0]?.time ? [records[0].time] : [];
    const relevant = (text, rawTime) => {
      const key = /([\u4e00-\u9fff]{2}(?:元|[〇一二三四五六七八九十]+)年)/.exec(String(rawTime || "").replace(/^[北南]宋/, ""))?.[1];
      const clauses = (String(text || "").match(/[^。；]+[。；]?/g) || []).map((item) => item.replace(/^[①-⑳\s]+/, "").trim()).filter(Boolean);
      const picked = key ? clauses.filter((item) => item.includes(key)) : [];
      return (picked.length ? picked : clauses).join("");
    };
    const quote = [...new Set(records.map((record) => relevant(record.quotation, record.time)).filter(Boolean))].join("");
    const body = quote ? wrap(`原文：${quote}`, 4) : ["原文：未载"];
    const topLines = [...head.map((t) => ["head", t]), ...time.map((t) => ["muted", t])];
    const BOX_H = SIZE + 8, BOX_GAP = 5, TRUNK = 26;
    const boxW = (list) => Math.min((W - PAD * 2 - TRUNK) / 2, Math.max(...list.map((t) => textWidth(t, SIZE))) + 12);
    const wBefore = boxW(before), wAfter = boxW(after);
    const colH = (list) => list.length * BOX_H + (list.length - 1) * BOX_GAP;
    const diagramH = Math.max(colH(before), colH(after));
    const diagramTop = PAD + topLines.length * LINE + 4;
    const bodyTop = diagramTop + diagramH + 8;
    const h = bodyTop + body.length * LINE + PAD - 4;
    const bx = below ? Math.max(4, Math.min(px - 24, viewWidth - W - 6)) : Math.min(px + 14, viewWidth - W - 6);
    const by = below ? py + 24 : Math.max(4, py - h / 2);
    const card = linkCardLayer.append("g").attr("class", "link-card").style("pointer-events", "all").style("cursor", "pointer")
      .on("click", (event) => { event.stopPropagation(); closeLinkCard(); });
    card.append("path").attr("d", below ? `M${px},${py} V${by}` : `M${px + 4},${py} H${bx}`).attr("stroke", LINK_INK).attr("stroke-width", 0.8).attr("stroke-dasharray", "3 2");
    card.append("rect").attr("x", bx).attr("y", by).attr("width", W).attr("height", h).attr("rx", 3)
      .attr("fill", "#fbf8f1").attr("stroke", LINK_INK).attr("stroke-width", 0.9);
    topLines.forEach(([cls, text], index) => card.append("text").attr("class", `link-card-${cls}`).attr("x", bx + PAD)
      .attr("y", by + PAD + SIZE + index * LINE - 2).attr("font-size", SIZE).text(text));
    const fitName = (text, width) => {
      let name = text;
      while (name.length > 2 && textWidth(name, SIZE) > width - 8) name = `${name.slice(0, -2)}…`;
      return name;
    };
    const column = (list, left, width) => {
      const y0 = by + diagramTop + (diagramH - colH(list)) / 2;
      return list.map((text, index) => {
        const y = y0 + index * (BOX_H + BOX_GAP);
        card.append("rect").attr("class", "link-card-box").attr("x", left).attr("y", y).attr("width", width).attr("height", BOX_H).attr("rx", 2);
        card.append("text").attr("class", "link-card-name").attr("x", left + width / 2).attr("y", y + BOX_H / 2 + SIZE * 0.36)
          .attr("text-anchor", "middle").attr("font-size", SIZE).text(fitName(text, width));
        return y + BOX_H / 2;
      });
    };
    const leftX = bx + PAD, rightX = leftX + wBefore + TRUNK;
    const ysBefore = column(before, leftX, wBefore), ysAfter = column(after, rightX, wAfter);
    const trunkX = leftX + wBefore + TRUNK / 2;
    const ys = [...ysBefore, ...ysAfter];
    const wire = [`M${trunkX},${Math.min(...ys)} V${Math.max(...ys)}`,
      ...ysBefore.map((y) => `M${leftX + wBefore},${y} H${trunkX}`), ...ysAfter.map((y) => `M${trunkX},${y} H${rightX}`)].join(" ");
    card.append("path").attr("class", "link-card-wire").attr("d", wire);
    body.forEach((text, index) => card.append("text").attr("class", "link-card-body").attr("x", bx + PAD)
      .attr("y", by + bodyTop + SIZE + index * LINE - 2).attr("font-size", SIZE).text(text));
  };
  // 分合一律由色带的接头形状与去向文字表示；悬停、选中时只把这次分合涉及的色带框线加深
  const drawBundle = (layer, bundle, level) => {
    const kind = kindOf(bundle);
    drawStubs(layer, bundle, level, kind);
    if (level === "strong") markRelated(bundle);
  };
  // 把连线分束：先按（时刻、目标）并合并的，余下按（时刻、来源）并分出的，再余下的各自一束
  const bundleLinks = (links) => {
    const at = (link) => Math.round(link.x * 2) / 2;
    const groups = d3.group(links, (link) => `${at(link)}>${link.target}`);
    const bundles = [];
    const rest = [];
    for (const group of groups.values()) {
      if (new Set(group.map((link) => link.source)).size > 1) bundles.push({ kind: "merge", x: group[0].x, links: group });
      else rest.push(...group);
    }
    for (const group of d3.group(rest, (link) => `${at(link)}<${link.source}`).values()) {
      bundles.push({ kind: group.length > 1 ? "split" : "merge", x: group[0].x, links: group });
    }
    // 只有同一行承接、没有别处来源或去向的束不画（同行首尾相接本身即表示承接）；分出时同行的去向也不另画
    return bundles.map((bundle) => (bundle.kind === "merge" ? bundle : { ...bundle, links: bundle.links.filter((link) => !link.sameRow) }))
      .filter((bundle) => bundle.links.some((link) => !link.sameRow));
  };
  const shifted = (link) => ({ ...link, y0: link.y0 + rowShift(link.y0), y1: link.y1 + rowShift(link.y1) });
  const farLayer = root.insert("g", () => textLayer.node()).attr("class", "far-links").style("pointer-events", "none");
  for (const bundle of bundleLinks(farLinks)) drawBundle(farLayer, bundle, "faint");
  // 悬停、选中时整套连线改在悬停层重画（相关的加粗、其余仍为底图细线），底图层暂隐，免得同一条线叠画两遍
  const clearHoverLinks = () => {
    hoverLinks.selectAll("*").remove();
    root.selectAll(".band.joint-related").classed("joint-related", false);
    farLayer?.style("display", null);
  };
  // 展开的分合卡片只跟着它那条连线：连线不再加粗（换了选中、取消选中）就收起
  const syncLinkCard = (strongBundles) => {
    if (linkCardKey && !strongBundles.some((bundle) => bundleKey(bundle) === linkCardKey)) closeLinkCard();
  };
  // primary：选中或悬停的机构，其连线（所在的整束）为主；secondary：焦点内其他机构，其连线降为次要
  const showLinksOf = (primary, secondary = []) => {
    clearHoverLinks();
    const touches = (ids) => (link) => ids.includes(link.source) || ids.includes(link.target);
    // 演变链：自选中（或悬停）的机构前后一直追到底，链上的线（含合并、分出后去向此后的变化）都按主要的画
    const linkKey = (link) => `${link.source}:${link.target}:${link.moment.toFixed(3)}`;
    const chain = new Set([...traceLineage(farLinks, primary.filter((id) => id != null)).links].map(linkKey));
    const onChain = (link) => chain.has(linkKey(link));
    const links = farLinks.filter((link) => touches([...primary, ...secondary])(link) || onChain(link));
    // 悬停的机构自己没有演变线：有选中的照常显示选中机构的连线；没有选中的，其余连线照样按淡化画出
    if (!links.length) {
      const focus = [...sideState.focusIds];
      if (focus.length && !focus.every((id) => primary.includes(id))) return showLinksOf(focus, [...(focusKeep || [])]);
      if (![...primary, ...secondary].some((id) => id != null)) return;
    }
    // 其余连线按（重排后的）位置补画，所有演变线始终可见；与焦点无关，随无关的行一起淡化
    farLayer?.style("display", "none");
    for (const bundle of bundleLinks(farLinks.filter((link) => !links.includes(link)).map(shifted))) drawBundle(hoverLinks, bundle, "context");
    const bundles = bundleLinks(links.map(shifted));
    // 次要的先画，主要的压在上面
    const isPrimary = (bundle) => bundle.links.some((link) => touches(primary)(link) || onChain(link));
    for (const bundle of bundles.filter((b) => !isPrimary(b))) drawBundle(hoverLinks, bundle, "mid");
    for (const bundle of bundles.filter(isPrimary)) drawBundle(hoverLinks, bundle, "strong");
    syncLinkCard(bundles.filter(isPrimary));
  };
  // ── 时期着色：分期只着在根机构主带（与顶部表头）上；其余机构一律统一底色，不随根分期变色
  {
    const gradient = defs.append("linearGradient").attr("id", "period-trunk").attr("gradientUnits", "userSpaceOnUse")
      .attr("x1", x(START)).attr("x2", x(END)).attr("y1", 0).attr("y2", 0);
    const span = x(END) - x(START);
    const offset = (px) => Math.max(0, Math.min(1, (px - x(START)) / span));
    PHASES.forEach((phase, index) => {
      const color = periodColor(phase).trunk;
      const a = index === 0 ? x(START) : x(phase.from) + 5;
      const b = index === PHASES.length - 1 ? x(END) : x(phase.to) - 5;
      gradient.append("stop").attr("offset", offset(Math.min(a, (x(phase.from) + x(phase.to)) / 2))).attr("stop-color", color);
      gradient.append("stop").attr("offset", offset(Math.max(b, (x(phase.from) + x(phase.to)) / 2))).attr("stop-color", color);
    });
  }
  const periodFill = new Map([[COLOR.trunk, "url(#period-trunk)"]]);
  root.selectAll("rect, path").each(function () {
    const fill = this.getAttribute("fill");
    if (periodFill.has(fill) && !this.hasAttribute("fill-opacity") && !this.hasAttribute("opacity")) this.setAttribute("fill", periodFill.get(fill));
  });

  // 聚焦某机构：它的演变虚线画出，虚线另一头的机构稍淡显示，其余虚化；null 取消
  // 色带太短而没写名称的：聚焦时补写名称（纸色底）。
  const labelIfHidden = (id, related, atX = null, done = new Set()) => {
    const org = model.orgById.get(id);
    const chart = root.node();
    if (!org) return;
    const safeBox = (node) => { try { return node?.getBBox?.() || null; } catch { return null; } };
    const boxes = [...chart.querySelectorAll(`.band[data-entity-id="${id}"]`)].map(safeBox).filter((box) => box && (box.width || box.height));
    if (!boxes.length) return;
    const names = [...chart.querySelectorAll(`text[data-entity-id="${id}"]:not(.ctx-hidden)`)].filter((t) => t.textContent.includes(org.title)).map(safeBox).filter(Boolean);
    let box;
    if (atX == null) {
      if (names.length) return;
      box = boxes.reduce((p, q) => (q.width > p.width ? q : p));
    } else {
      const gap = (b) => (atX < b.x ? b.x - atX : atX > b.x + b.width ? atX - b.x - b.width : 0);
      box = boxes.reduce((p, q) => (gap(q) < gap(p) ? q : p));
      const near = 150;
      if (names.some((n) => n.x < box.x + box.width + near && n.x + n.width > box.x - near && Math.abs(n.y + n.height / 2 - (box.y + box.height / 2)) < box.height)) return;
    }
    const key = `${id}:${Math.round(box.x)}:${Math.round(box.y)}`;
    if (done.has(key)) return;
    done.add(key);
    const shift = rowShift(box.y + box.height / 2);
    box = { x: box.x, y: box.y + shift, width: box.width, height: box.height };
    const size = isFocusOrg(id) ? focusFont() : 13, lead = 8, width = textWidth(org.title, size) + lead + 2;
    const toggle = safeBox(chart.querySelector(`g.direct-toggles > g[data-entity-id="${id}"]`));
    const after = toggle && Math.abs(toggle.y + toggle.height / 2 - (box.y + box.height / 2)) < box.height && toggle.x >= box.x ? toggle.x + toggle.width : box.x + box.width;
    const right = after + 4;
    const mid0 = box.y + box.height / 2;
    const placed = done.boxes || (done.boxes = [...chart.querySelectorAll("text:not(.ctx-hidden)")]
      .filter((t) => !t.closest(".hover-names, .grid-layer, .top-event-notes"))
      .map((t) => { try { const b = t.getBBox(); const dy = rowShift(b.y + b.height / 2); return { x0: b.x, x1: b.x + b.width, y0: b.y + dy, y1: b.y + b.height + dy }; } catch { return null; } })
      .filter((b) => b && b.x1 > b.x0));
    const rectAt = (left) => (left ? { x0: Math.max(x(START), box.x - 4 - width), x1: box.x - 2 } : { x0: right + 2, x1: right + width });
    const clear = (r) => r.x1 <= x(END) + 2 && r.x0 >= x(START) - 2
      && !placed.some((b) => b.x0 < r.x1 + 3 && b.x1 > r.x0 - 3 && b.y0 < mid0 + size / 2 + 1 && b.y1 > mid0 - size / 2 - 1);
    const inside = (r) => r.x1 <= x(END) + 2 && r.x0 >= x(START) - 2;
    let toLeft = !clear(rectAt(false));
    if (toLeft && !clear(rectAt(true))) toLeft = !inside(rectAt(false)) && inside(rectAt(true));
    placed.push({ ...rectAt(toLeft), y0: mid0 - size / 2 - 1, y1: mid0 + size / 2 + 1 });
    const px = toLeft ? Math.max(x(START), box.x - 4 - width) : right;
    let layer = root.select("g.hover-names");
    if (layer.empty()) layer = root.append("g").attr("class", "overlay-layer hover-names").style("pointer-events", "none");
    else layer.raise();
    const g = layer.append("g").attr("class", `hover-name ${appearClass}`).append("g").attr("opacity", related && !focusKeep ? 0.75 : 1);
    const mid = box.y + box.height / 2;
    const edge = toLeft ? box.x : after;
    const textX = toLeft ? px : px + lead;
    g.append("path").attr("d", `M${edge},${mid} H${toLeft ? px + width - lead + 2 : px + lead - 2}`)
      .attr("stroke", COLOR.ink).attr("stroke-width", 0.8).attr("fill", "none");
    g.append("text").attr("x", textX).attr("y", mid + size * 0.36).attr("font-size", size)
      .style("fill", COLOR.ink).style("font-family", LEVEL_FONT_FAMILY)
      .style("paint-order", "stroke").style("stroke", "rgba(245, 243, 236, 0.95)").style("stroke-width", "3px").style("stroke-linejoin", "round")
      .text(org.title);
  };
  // 悬停或选中某机构时，与它有演变关系、排在它下方的行临时移到它紧下面（动画），取消时移回；
  // rowShift(y) 给出 y 所在行当前的临时位移，连线与补写的名称按移动后的位置画
  let rowShift = () => 0;
  let reorderRows = () => {};
  // 色带内写不下的名称（补在色带外，会压住连线、注记）只在悬停时补；选中后静止的状态不补
  let hovering = false;
  let pendingReorder = false;
  const drawFocusMarks = (id, late) => {
    clearHoverLinks();
    root.select("g.hover-names").selectAll("*").remove();
    appearClass = late ? "appear-late" : "appear";
    const selectedFocus = focusKeep && sideState.focusIds.has(id);
    showLinksOf(selectedFocus ? [...sideState.focusIds] : [id], selectedFocus ? [...focusKeep] : []);
    const done = new Set();
    if (!hovering) return;
    showDestinations(id);
    labelIfHidden(id, false, null, done);
    for (const link of farLinks) {
      if (selectedFocus) continue; // 同一机构已有独立行和名称，短段不再重复补名压住相邻段
      if (!selectedFocus && link.source !== id && link.target !== id) continue;
      labelIfHidden(link.source, link.source !== id, link.x, done);
      labelIfHidden(link.target, link.target !== id, link.x, done);
    }
  };
  const focusWithLinks = (id, { reorder = true } = {}) => {
    // 切换到不重排的官职或已选机构时，也必须取消上一对象的待执行重排。
    clearTimeout(reorderTimer);
    pendingReorder = false;
    externalLayer.selectAll('*').remove();
    clearHoverLinks();
    root.select("g.hover-names").selectAll("*").remove();
    // 要挪行的，连线与名称等挪完再画（见 reorderRows）；不挪的现在就画
    // 聚焦时只有选中的机构决定布局；悬停别的机构不挪行，免得整图跳动、误触
    const keepLayout = sideState.focusIds.size > 1 || (sideState.selected != null && id !== sideState.selected);
    const moving = reorder && !keepLayout ? reorderRows(id) : false;
    if (id == null) { focusOrg(null); return; }
    focusOrg(id, [...(focusKeep || []), ...farLinks.filter((link) => link.source === id || link.target === id)
      .map((link) => (link.source === id ? link.target : link.source))]);
    if (!moving) drawFocusMarks(id, false);
  };
  const pauseHoverReorder = id => {
    if (!pendingReorder) return;
    clearTimeout(reorderTimer);
    pendingReorder = false;
    drawFocusMarks(id, false);
  };
  if (typeof syncHoverReorderHooks === "function") syncHoverReorderHooks((y) => rowShift(y), pauseHoverReorder);
  restSelection = () => { hovering = false; focusWithLinks(sideState.selected); };
  // 存在状态与层级图一致：确定画实色；可能（时间是区间、未到终点）底色变淡并沿完整轮廓画虚线；
  // 推定、弱推定保留实线并整体淡化（55%、20%）。用遮罩按时间分段改深浅，色带内部不出现竖向接缝；
  // 名称在文字层，不受遮罩影响，始终清晰。
  if (!measureOnly) {
    // “可能”的浅底由轮廓模块单独处理，不能再把边线一起遮淡。
    const EXIST_ALPHA = { possible: 1, presumed: 0.55, weak: 0.2 };
    const orgById = new Map([...itemByOrg.values()].map((item) => [String(item.org.id), item.org]));
    // 遮罩范围只取该机构色带自身的外框。
    const maskedByOrg = new Map();
    root.selectAll(".band, .family-frame-head").each(function (datum) {
      const org = datum?.org || orgById.get(this.getAttribute("data-entity-id"));
      if (!org || isUndatedMember(org) || !(org.existence || []).some((segment) => segment.state !== "certain")) return;
      if (!maskedByOrg.has(org.id)) maskedByOrg.set(org.id, { org, nodes: [] });
      maskedByOrg.get(org.id).nodes.push(this);
    });
    for (const { org, nodes } of maskedByOrg.values()) {
      const boxes = nodes.map((node) => { try { return node.getBBox?.(); } catch { return null; } }).filter((box) => box && box.width);
      if (!boxes.length) continue;
      const mx0 = Math.min(...boxes.map((box) => box.x)) - 4;
      const my0 = Math.min(...boxes.map((box) => box.y)) - 4;
      const mw = Math.max(...boxes.map((box) => box.x + box.width)) + 4 - mx0;
      const mh = Math.max(...boxes.map((box) => box.y + box.height)) + 4 - my0;
      for (const fillOnly of [false, true]) {
        const targets = nodes.filter(node => node.classList.contains("family-frame-head") === fillOnly);
        if (!targets.length) continue;
        const id = `existence-mask-${org.id}${fillOnly ? '-fill' : ''}`;
        const mask = defs.append("mask").attr("id", id).attr("maskUnits", "userSpaceOnUse")
          .attr("x", mx0).attr("y", my0).attr("width", mw).attr("height", mh);
        mask.append("rect").attr("x", mx0).attr("y", my0).attr("width", mw).attr("height", mh).attr("fill", "#fff");
        for (const segment of org.existence.filter((item) => item.state !== "certain")) {
          const level = Math.round(255 * (fillOnly && segment.state === "possible" ? 0.35 : EXIST_ALPHA[segment.state]));
          const sx0 = Math.max(mx0, x(segment.start)), sx1 = Math.min(mx0 + mw, x(segment.end));
          if (sx1 <= sx0) continue;
          mask.append("rect").attr("x", sx0).attr("y", my0).attr("width", sx1 - sx0).attr("height", mh)
            .attr("fill", `rgb(${level},${level},${level})`);
        }
        for (const node of targets) node.setAttribute("mask", `url(#${id})`);
      }
    }
  }
  if (!measureOnly) {
    let outlineId = 0;
    // 组框不画“可能”虚线：只有机构自己的框表达时间不确定，组框统一实线，避免与下级虚线框混淆
    root.selectAll(".band").each(function (datum) {
      if (!datum?.org || isUndatedMember(datum.org)) return;
      applyPossibleOutline(this, datum.org.existence, datum.interval, x, defs.node(), `possible-outline-${outlineId++}`);
    });
  }
  root.select(".undated-institution-list").raise();
  root.selectAll(".band")
    .style("cursor", "pointer")
    .on("mouseenter.tip mousemove", () => hideTooltip())
    .on("click", (event, datum) => {
      const hit = hitOf(datum, event);
      if (!hit?.org) return;
      // 选中会同步重绘并拆除旧节点；不能让同次点击再冒泡成“空白取消”。
      event.stopPropagation();
      selectOrg(hit.org.id, { toggle: event.shiftKey });
    });

  // 收展按钮：有收起下级的写“＋N”，已展开的写“－”，点了重画
  const toggles = root.append("g").attr("class", "direct-toggles");
  // badge：色带太短、写不下名称的，按钮做成贴在色带右上角的圆角小角标（深底浅字），不排在色带右边——
  // 排在右边的方块像是又一段时段
  const button = (px, py, text, title, onClick, orgId = null, badge = false) => {
    const activate = (event) => { event.stopPropagation(); event.preventDefault(); onClick(); animateNext = true; draw(lastData); notifyDirectViewState(); };
    const g = toggles.append("g").attr("data-entity-id", orgId).attr("role", "button").attr("tabindex", 0)
      .attr("aria-label", title).style("cursor", "pointer").on("click", activate)
      .on("keydown", (event) => { if (["Enter", " "].includes(event.key)) activate(event); });
    if (badge) {
      const w = textWidth(text, 9) + 6, h = 12;
      g.append("rect").attr("x", px - w / 2).attr("y", py - h / 2).attr("width", w).attr("height", h).attr("rx", h / 2)
        .attr("fill", "#918069");
      g.append("text").attr("x", px).attr("y", py + 3.2).attr("text-anchor", "middle").attr("font-size", 9).attr("fill", "#fbf8f1").text(text);
    } else {
      const w = textWidth(text, 10) + 10, h = 14;
      g.append("rect").attr("x", px).attr("y", py - h / 2).attr("width", w).attr("height", h).attr("rx", h / 2)
        .attr("fill", "#918069");
      g.append("text").attr("x", px + 5).attr("y", py + 3.5).attr("font-size", 10).attr("fill", "#fbf8f1").text(text);
    }
    g.append("title").text(title);
  };
  const ids = new Set([...directState.hidden.keys(), ...directState.expanded, ...directState.autoExpanded]);
  for (const id of ids) {
    const org = model.orgById.get(id);
    if (!org) continue;
    const expanded = isDirectExpanded(directState, id);
    const count = directState.hidden.get(id) || 0;
    if (!expanded && !count) continue;
    const toggle = () => toggleDirectExpansion(directState, id);
    const label = expanded ? "－" : `＋${count}`;
    const tip = expanded ? `收起${org.title}的下级` : `展开${org.title}的 ${count} 个下级`;
    const item = itemByOrg.get(id);
    const lane = laneBand.get(id);
    if (item) {
      const start = item.org.intervals[0].start;
      const tw = textWidth(org.title, fontOfItem(item));
      let runEnd = item.org.intervals[0].end;
      for (const span of item.org.intervals) if (span.start > start && Math.abs(span.start - runEnd) < 0.05) runEnd = span.end;
      const sx0 = Math.max(x(start), viewLeft);
      const labelEnd = labelRightOf.get(id) ?? sx0 + 6 + tw;
      const fits = x(runEnd) - sx0 > labelEnd - sx0 + 6;
      if (fits) button(labelEnd + 6, labelMidOf.get(id) ?? item.y + item.stripe / 2, label, tip, toggle, id);
      else button(x(runEnd) - 1, item.y, label, tip, toggle, id, true);
    } else if (lane && !lane.trunk) {
      button(x(START) + 10 + textWidth(org.title, isFocusOrg(org.id) ? focusFont() : FONT.level2 * (lane.focusZoom || 1)) + 8, lane.y + Math.max(lane.titleH, 18) / 2, label, tip, toggle, id);
    }
  }
  const undated = directState.undatedHidden;
  if (!EMBED && (undated.length || directState.undatedShown)) {
    const text = directState.undatedShown ? "－ 收起时间未载的机构"
      : `＋ 时间未载的 ${undated.length} 个机构：${undated.slice(0, 6).map((org) => org.title).join("、")}${undated.length > 6 ? "……" : ""}`;
    button(Math.max(x(START), Number.isFinite(viewLeft) ? viewLeft : -Infinity), bottom + 16, text, "展开或收起时间未载的机构", () => { directState.showUndated = !directState.showUndated; });
  }
  if (focusKeep) {
    const shown = undated.length || directState.undatedShown;
    button(EMBED ? (plotLeft + width - right) / 2 : Math.max(x(START), Number.isFinite(viewLeft) ? viewLeft : -Infinity),
      EMBED ? bottom + 7 / Math.max(0.1, EMBED_SCALE) : bottom + (shown ? 36 : 16),
      "取消聚焦",
      "取消聚焦，恢复全部机构的强调程度", () => clearSelection());
  }

  if (zoomedStart) branchLayer.selectAll(".parent-ribbon-body, .hierarchy-join").remove();
  // 放大后：起点在时段之前、仍延续到时段内的机构，名称钉在可视区左缘（TimeScape 式），免得整条看不出是谁
  if (Number.isFinite(viewLeft)) {
    const pinned = root.append("g").attr("class", "pinned-labels").style("pointer-events", "none");
    const at = viewRange[0] + 1e-6;
    for (const item of itemByOrg.values()) {
      const span = isUndatedMember(item.org) ? null : item.org.intervals.find((entry) => entry.start < at && entry.end > at + 0.2);
      if (!span) continue;
      const size = fontOfItem(item);
      let runEnd = span.end;
      for (const entry of item.org.intervals) if (entry.start > span.start && Math.abs(entry.start - runEnd) < 0.05) runEnd = entry.end;
      if (x(runEnd) - viewLeft < textWidth(item.org.title, size) + 10) continue;
      const undated = isUndatedMember(item.org);
      pinned.append("text").attr("class", "band-label").attr("x", viewLeft + 4).attr("y", item.y + item.stripe / 2 + size * 0.36)
        .attr("font-size", size).style("font-family", LEVEL_FONT_FAMILY)
        .style("fill", undated ? COLOR.ink : null).text(item.org.title);
    }
    for (const band of bands) for (const org of band.lanes) {
      if (band.trunk || !org.intervals.some((span) => span.start < at && span.end > at + 0.2)) continue;
      pinned.append("text").attr("class", "band-label").attr("x", viewLeft + 4).attr("y", band.y + Math.max(band.titleH, 18) / 2 + FONT.level2 * 0.36)
        .attr("font-size", FONT.level2).style("font-family", LEVEL_FONT_FAMILY).text(org.title);
    }
  }

  // 当前看到的年份与操作提示（随放大更新，见 applyZoom）
  const hint = svg.append("text").attr("class", "zoom-hint").attr("x", plotLeft).attr("y", 13).attr("font-size", 11).attr("fill", "#756156")
    .style("display", EMBED ? "none" : null);

  // 底部时间轴拖选：拖出一段，图就放大到正好显示这段年份；双击还原
  const plotRight = x(END);
  const brushLayer = svg.append("g").attr("class", "history-brush").style("display", TIME_ZOOM ? null : "none");
  const brushRect = brushLayer.append("rect").attr("y", axisY).attr("height", HISTORY_H).attr("fill", "#918069")
    .attr("fill-opacity", 0.16).attr("stroke", "#563905").attr("stroke-width", 0.8).style("display", "none");
  const screenYear = (px) => invert((px - zoom.tx) / zoom.k);
  brushLayer.append("rect").attr("x", plotLeft).attr("y", axisY).attr("width", Math.max(1, plotRight - plotLeft)).attr("height", HISTORY_H)
    .attr("fill", "transparent").style("cursor", "crosshair")
    .on("pointerdown", (event) => {
      if (event.button !== 0) return;
      const [px] = d3.pointer(event, svg.node());
      historyDrag = { start: px, end: px, moved: false };
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* 合成事件无指针 */ }
    })
    .on("pointermove", (event) => {
      if (!historyDrag) return;
      historyDrag.end = Math.max(plotLeft, Math.min(plotRight, d3.pointer(event, svg.node())[0]));
      historyDrag.moved ||= Math.abs(historyDrag.end - historyDrag.start) >= 4;
      if (historyDrag.moved) brushRect.style("display", null).attr("x", Math.min(historyDrag.start, historyDrag.end)).attr("width", Math.abs(historyDrag.end - historyDrag.start));
    })
    .on("pointerup", () => {
      const drag = historyDrag;
      historyDrag = null;
      brushRect.style("display", "none");
      if (drag?.moved) { resetZoom(false); setViewRange([Math.floor(screenYear(Math.min(drag.start, drag.end))), Math.ceil(screenYear(Math.max(drag.start, drag.end)))]); }
    })
    .on("pointercancel", () => { historyDrag = null; brushRect.style("display", "none"); })
    .on("dblclick", () => { resetZoom(false); setViewRange([START, END]); });

  // 每一格都要有名字：画完后逐格查，格里没有本机构名字的（接续段、并入后变粗的段等），在格内补写
  {
    const named = [...textLayer.node().querySelectorAll("text")].map((node) => {
      try { const b = node.getBBox(); return { title: node.textContent, cx: b.x + b.width / 2, cy: b.y + b.height / 2 }; } catch { return null; }
    }).filter(Boolean);
    const labelCells = [];
    for (const group of itemLayer.node().querySelectorAll(".band[data-entity-id]")) {
      const datum = d3.select(group).datum();
      const org = datum?.org;
      if (!org) continue;
      // 同一机构首尾相接的后续各格（只是隶属变化）：名字已写在第一格，这里不补写，悬停时显示
      if (group.dataset.continues) continue;
      for (const rect of group.querySelectorAll(":scope > rect, :scope > path.band-shape")) {
        try { labelCells.push({ org, box: rect.getBBox() }); } catch { /* 隐藏节点无几何 */ }
      }
    }
    // Read every cell before appending labels, so later cells do not force
    // SVG layout again after each earlier label insertion. Preserve DOM order.
    for (const { org, box: b } of labelCells) {
      if (b.width < 6 || b.height < 6) continue;
      if (named.some((n) => n.title.startsWith(org.title) && n.cx > b.x && n.cx < b.x + b.width && n.cy > b.y - 2 && n.cy < b.y + b.height + 2)) continue;
      const item = itemByOrg.get(org.id);
      if (!item) continue;
      // 格里放不下的（窗口窄、拉宽也不够）：用最小字号照写，允许出格，加纸色描边，压在线上也看得清
      const nameH = b.height - (item.staffH || 0);   // 框底的编制行不算
      const fit = fitItemLabel(item, org.title, b.width - 4, nameH - 1)
        || (isFocusOrg(org.id) ? { size: focusFont(), lines: [org.title], overflow: true } : null);
      if (!fit) continue;   // 出格照写只用于焦点内的机构；上下文细带写不下就不写（悬停补出）
      const label = appendLabel(textLayer, { x: b.x + 2, cy: b.y + nameH / 2, fit, family: LEVEL_FONT_FAMILY });
      if (fit.overflow) label.classed("overflow-label", true).style("paint-order", "stroke").style("stroke", "rgba(245, 243, 236, 0.95)")
        .style("stroke-width", "3px").style("stroke-linejoin", "round");
      named.push({ title: org.title, cx: b.x + b.width / 2, cy: b.y + b.height / 2 });
    }
  }
  tagByOrg(root, itemByOrg, x);
  bindFullTextReveal();
  // 上下文细带上不写字、不画注记与收展钮（悬停时仍照常补出名称）；主带名留着作定位
  if (focusKeep) {
    const focusIds = new Set([...focusKeep].map(String));
    const keepIds = new Set([...focusIds, ...bands.filter((band) => !band.virtualNodeId)
      .flatMap((band) => band.lanes.map((org) => String(org.id)))]);
    for (const node of root.node().querySelectorAll("text[data-entity-id], .event-note-mark[data-entity-id], g.direct-toggles > g[data-entity-id], g[data-entity-id] > text")) {
      const id = node.getAttribute("data-entity-id") ?? node.parentNode.getAttribute("data-entity-id");
      if (focusIds.has(String(id))) continue;
      const title = lastModel?.orgById.get(Number(id))?.title;
      const isName = node.matches("text") && title && node.textContent.includes(title);
      const isToggle = node.matches("g.direct-toggles > g, g.direct-toggles > g > text");
      if (node.closest(".external-endpoint-layer")) continue;
      const rowH = (itemByOrg.get(Number(id)) ?? itemByOrg.get(id))?.stripe ?? 0;
      const roomForName = Math.max(CTX_ROW + ALL_ROW_EXTRA, rowH) >= CTX_LABEL_MIN;
      if (keepIds.has(String(id)) ? !(isName || isToggle) : (!roomForName || !(isName || isToggle))) node.classList.add("ctx-hidden");
    }
  }
  // 并入灰带的机构：色带、名称、注记、编制标记都不画（连线照常，停在灰带上缘）
  if (CTX_COLLAPSED.size) {
    for (const node of root.node().querySelectorAll("[data-entity-id]")) {
      if (CTX_COLLAPSED.has(Number(node.getAttribute("data-entity-id"))) && !node.closest(".overlay-layer, .far-links")) node.classList.add("ctx-collapsed");
    }
  }
  for (const band of bands) for (const summary of band.ctxSummaries || []) {
    // 收起的部分：虚线细框、不填底色；首行写“其余 N 个机构”与“＋展开”，其下各机构名签写在始置处、后接存续细线
    const { top, h, laneH } = ctxSummaryBox(band, summary);
    const x0 = x(START) + 2, x1 = x(END) - 2;
    const g = bandLayer.append("g").attr("class", "ctx-summary").style("cursor", "pointer");
    g.append("rect").attr("x", x0).attr("y", top).attr("width", x1 - x0).attr("height", h)
      .attr("fill", "rgba(255, 255, 255, 0.01)").attr("stroke", "#b3a692").attr("stroke-width", 0.6).attr("stroke-dasharray", "3 3");
    const label = `其余 ${summary.orgs.length} 个机构`;
    g.append("text").attr("x", x0 + 8).attr("y", top + 14).attr("font-size", 13).style("font-family", LEVEL_FONT_FAMILY)
      .attr("fill", "#756156").text(label);
    const bx = x0 + 8 + textWidth(label, 13) + 8, bw = textWidth("＋ 展开", 10) + 12;
    g.append("rect").attr("x", bx).attr("y", top + 4).attr("width", bw).attr("height", 13).attr("rx", 6.5).attr("fill", "#918069");
    g.append("text").attr("x", bx + 6).attr("y", top + 13.6).attr("font-size", 10).attr("fill", "#fbf8f1").text("＋ 展开");
    for (const entry of summary.labels) {
      const ly = top + CTX_SUMMARY_HEAD + entry.lane * laneH;
      const mid = ly + laneH / 2 - 1;
      const item = g.append("g").attr("class", "ctx-label").attr("data-entity-id", entry.org.id)
        .on("click", (event) => { event.stopPropagation(); selectOrg(entry.org.id, { toggle: event.shiftKey }); });
      hoverDetails.set(item.node(), { enter: () => item.raise() });
      const nameW = textWidth(entry.org.title, TYPE.note);
      item.append("text").attr("class", "ctx-name").attr("x", Math.min(entry.x0, x(END) - nameW - 4)).attr("y", ly - 1)
        .attr("font-size", TYPE.note).style("font-family", LEVEL_FONT_FAMILY).text(entry.org.title);
      item.append("title").text(`${entry.org.title}：${entry.org.intervals.map((span) => `${span.startLabel || Math.floor(span.start)}—${span.endLabel || Math.floor(span.end)}`).join("；")}`);
      item.append("rect").attr("x", entry.x0).attr("y", ly).attr("width", Math.max(entry.x1 - entry.x0, 4)).attr("height", laneH)
        .attr("fill", "rgba(255, 255, 255, 0.01)");
      for (const span of entry.org.intervals) {
        const a = x(span.start), b = x(span.end);
        if (b - a > 0.5) item.append("line").attr("x1", a).attr("x2", b).attr("y1", mid).attr("y2", mid)
          .attr("stroke", "#ddd5c7").attr("stroke-width", 2).attr("stroke-linecap", "butt");
      }
    }
    g.append("title").text(`与焦点无关的 ${summary.orgs.length} 个机构：${summary.orgs.map((org) => org.title).join("、")}\n点击展开成逐行`);
    g.on("click", (event) => { event.stopPropagation(); directState.ctxExpanded = true; animateNext = true; draw(lastData); });
  }
  // ── 行位：主带各算一块，直属各组按行；相邻行位首尾相接，铺满纵向
  const slotTops = [...new Set(bands.flatMap((band) => band.virtualNodeId
    ? band.items.map((item) => itemByOrg.get(item.org.id)?.y).filter((y) => y != null)
    : [band.y]))].sort((a, b) => a - b);
  const slotHeight = slotTops.map((top, index) => (slotTops[index + 1] ?? bottom) - top);
  const slotOf = (y) => { let lo = 0; for (let i = 0; i < slotTops.length; i += 1) if (slotTops[i] <= y + 0.5) lo = i; return lo; };
  // 跟着行走的元素：色带、名称、注记、收展按钮（跨好几行的大块不动）
  const movers = [];
  const fanMovers = [];
  const collectMovers = (node) => {
    if (node.__ribbon) { fanMovers.push({ node, slot: slotOf(node.__ribbon.args[4]) }); return; }
    if (node.classList.contains("parent-ribbon-body")) return;
    // 图底的“时间未载”“取消聚焦”按钮不属于任何一行，悬停重排时不能跟着末行挪进“其余 N 个机构”框里
    if (node.parentNode?.classList?.contains("direct-toggles") && !node.hasAttribute("data-entity-id")) return;
    let box;
    try { box = node.getBBox(); } catch { return; }
    if (!box.width && !box.height) return;
    // “其余 N 个机构”收起框整块跟着它起头的那一行让位，框里的标题、“＋展开”和名签不拆开挪
    if (node.classList?.contains("ctx-summary")) { movers.push({ node, slot: slotOf(box.y + 1) }); return; }
    const slot = slotOf(box.y + box.height / 2);
    if (box.height > slotHeight[slot] + 6) {
      if (node.tagName === "g" && !node.hasAttribute("data-entity-id") && !node.classList.contains("family-frame")) [...node.children].forEach(collectMovers);
      return;
    }
    movers.push({ node, slot });
  };
  for (const layer of root.node().children) {
    if (layer.matches(".grid-layer, .overlay-layer, .top-event-notes, .far-links")) continue;
    [...layer.children].forEach(collectMovers);
  }
  const fixedFamilySlots = new Set();
  const familyRanges = [];
  for (const frame of root.node().querySelectorAll(".family-frame")) {
    let box;
    try { box = frame.getBBox(); } catch { continue; }
    const slot = slotOf(box.y + box.height / 2);
    if (box.height <= slotHeight[slot] + 6) continue;
    const range = [slotOf(box.y), slotOf(box.y + box.height - 0.5)];
    familyRanges.push(range);
    for (let i = range[0]; i <= range[1]; i++) fixedFamilySlots.add(i);
  }
  // Geometry reads above include family frames; only now invalidate styles.
  for (const { node } of movers) node.classList.add("row-mover");
  let shiftOfSlot = new Map();
  rowShift = (y) => shiftOfSlot.get(slotOf(y)) || 0;
  const applyShift = () => {
    for (const { node, slot } of movers) node.style.transform = shiftOfSlot.get(slot) ? `translate(0px, ${shiftOfSlot.get(slot)}px)` : "";
    const animateFan = svg.node().classList.contains("hover-anim") && typeof d3?.interpolateString === "function";
    for (const { node, slot } of fanMovers) {
      const { build, args } = node.__ribbon;
      const dy = shiftOfSlot.get(slot) || 0;
      const targetD = build(args[0], args[1], args[2], args[3], args[4] + dy, args[5] + dy);
      if (animateFan) {
        const fromD = node.getAttribute("d") || targetD;
        d3.select(node).interrupt("fan-shift").transition("fan-shift").duration(600).ease(d3.easeCubicInOut)
          .attrTween("d", () => d3.interpolateString(fromD, targetD));
      } else {
        node.setAttribute("d", targetD);
      }
    }
    svg.node().classList.toggle("is-reordered", shiftOfSlot.size > 0);
  };
  reorderRows = (id) => {
    clearTimeout(reorderTimer);
    const next = new Map();
    if (id != null) {
      const own = [...root.node().querySelectorAll(`.band[data-entity-id="${id}"]`)]
        .map((node) => { try { const b = node.getBBox(); return (b.width || b.height) ? slotOf(b.y + b.height / 2) : null; } catch { return null; } })
        .filter((slot) => slot != null);
      if (own.length) {
        // 选中的机构在某个组框（上级连同下级的外框）里时，挪来的行接在整个组框之后，不插进别人的组框里
        let anchor = Math.min(...own);
        for (let changed = true; changed;) {
          changed = false;
          for (const [first, last] of familyRanges) if (first <= anchor && anchor < last) { anchor = last; changed = true; }
        }
        const related = new Set();
        for (const link of farLinks) {
          if (link.source !== id && link.target !== id) continue;
          const otherY = link.source === id ? link.y1 : link.y0;
          const slot = slotOf(otherY);
          if (slot > anchor && !own.includes(slot) && !fixedFamilySlots.has(slot)) related.add(slot);
        }
        if (related.size) {
          const last = Math.max(...related);
          const order = [...related].sort((a, b) => a - b);
          for (let slot = anchor + 1; slot <= last; slot += 1) if (!related.has(slot)) order.push(slot);
          let top = slotTops[anchor + 1];
          for (const slot of order) {
            if (top !== slotTops[slot]) next.set(slot, top - slotTops[slot]);
            top += slotHeight[slot];
          }
        }
      }
    }
    // 跨行外框不参与临时单行重排；不能把框内成员或其根部出口单独挪走。
    if ([...next.keys()].some(slot => fixedFamilySlots.has(slot))) next.clear();
    const same = next.size === shiftOfSlot.size && [...next].every(([slot, dy]) => shiftOfSlot.get(slot) === dy);
    if (same) return false;
    // 悬停稍停一会儿才挪，移开稍等才回，免得鼠标划过时整图来回跳；挪完后连线与名称再淡入
    pendingReorder = true;
    reorderTimer = setTimeout(() => {
      pendingReorder = false;
      shiftOfSlot = next;
      applyShift();
      if (id != null) drawFocusMarks(id, true);
    }, next.size ? 200 : 140);
    return true;
  };
  restSelection();   // 重画后旧的高亮已随旧元素清掉：有选中的重新聚焦，没有就复位，免得整图虚化
  // ?hover=机构名：打开时即聚焦该机构（核对与截图用）
  const askedHover = new URLSearchParams(location.search).get("hover");
  if (askedHover && sideState.selected == null && model.orgByTitle.get(askedHover)) (hovering = true, focusWithLinks)(model.orgByTitle.get(askedHover).id);
  disposeHoverIntent = bindHoverIntent(svg.node(), {
    initialId: hovering ? model.orgByTitle.get(askedHover)?.id : null,
    focus: (id, options) => { hovering = true; focusWithLinks(id, options); },
    restore: () => { hideTooltip(); restSelection(); },
    resolveTarget: target => {
      if (!root.node().contains(target)) return null;
      // 关系卡片属于当前聚焦的连线，不能按空白退出，否则无法点击原文。
      if (target.closest?.('.link-kind-pill, .link-card, .staff-toggle, .band-joint, .staff-diamond')) return { keepCurrent: true };
      const owner = target.closest?.('.staff-row, .staff-header, .staff-change, .event-note-mark, text[data-full], .external-endpoint-badge, .band, .ctx-label, .direct-toggles > g[data-entity-id]');
      const rawId = owner?.closest('[data-entity-id]')?.getAttribute('data-entity-id');
      if (rawId == null) return null;
      return { id: Number(rawId), reorder: owner.matches('.band, .ctx-label, .direct-toggles > g'), detail: hoverDetails.get(owner) };
    },
  });
  zoomCtx = { width, axisY, plotLeft, plotRight, x, invert, root, paintHistory, hint };
  applyZoom(true);
  applySideFocus();
  drawStaffToggle(root);
  const rows = new Map();
  for (const item of itemByOrg.values()) rows.set(item.org.id, { y: item.y, y0: item.y - 1, y1: item.y + item.h + NOTE_ROW + 1 });
  for (const band of bands) for (const org of band.lanes) if (!rows.has(org.id)) rows.set(org.id, { y: band.y, y0: band.y - 1, y1: band.y + band.fullH + 1 });
  const rowOf = (y) => [...rows].find(([, row]) => y >= row.y0 && y < row.y1)?.[0] ?? null;
  const body = branchLayer.select(".parent-ribbon-body");
  const fans = new Map();
  branchLayer.selectAll("path.hierarchy-join").each(function () {
    try { const id = this.hasAttribute("data-entity-id") ? Number(this.getAttribute("data-entity-id")) : rowOf(this.getPointAtLength(this.getTotalLength() / 2).y); if (id != null) fans.set(id, this.getAttribute("d")); } catch { /* 空路径 */ }
  });
  renderInfo = { root: root.node(), width, plotLeft, available: plotRight - plotLeft, axisY, rows, rowOf, fans,
    rootBody: body.empty() ? null : { y: +body.attr("y"), height: +body.attr("height") } };
}
