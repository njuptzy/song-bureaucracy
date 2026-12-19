/**
 * 机构沿革单体详图 · 第 ④ 层子模块：多下级机构原位 Context 细带层渲染（自 scene.js 机械拆分）。
 */
import { PAL } from "./palette.js";
import { drawRenameSeam } from "./glyphs.js";
import { sCurve as sCurveD } from "./port_flow.js";
import { gatherUnitKeyOf, verticalGeometry } from "./flow_geometry.js";
import { buildRenameSeamFact } from "./fact_provenance.js";

export function renderContextScene({
  tm, geo, plotLeft, plotRight, width, x, tw, layers, used, lineages,
  el, g, clip, font: FONT, selectedIds,
}) {
  // ── 7b. 多下级机构原位 Context 细带层（宋韵叠卡总览、微型拓扑端口微标、原位单簇凹盘、汝窑青外部承接框与泛期网格）
  if (geo.contextLayout && (geo.contextLayout.items.length || geo.contextLayout.clusterTracks?.length || geo.contextLayout.broadChipBlock)) {
    const ctx = geo.contextLayout;
    const isThin = Boolean(ctx.isCompressed ?? ctx.hasSubFocus);

    // ── 7b-0. 叠卡分流总览：右侧青绿外部承接上级框（PAL.frameL1 汝窑淡石青）与等高无缝衔接改隶通道
    // 统一渲染单个无缝延续流带：左端紧贴实条右端 (sx, sy0..sy1)，等高滑入右框内延续条 (barX0..barX1, by0..by1)，零掐腰台阶、零双竖缝。
    const pushSeamlessOutflow = ({ sx, sy0, sy1, barX0, barX1, by0, by1, label, isClusterStack = false }) => {
      const barH = Math.max(8, by1 - by0);
      const barW = Math.max(18, barX1 - barX0);
      const isLevel = Math.abs(sy0 - by0) < 0.8 && Math.abs(sy1 - by1) < 0.8;
      const topCurve = isLevel ? `L${barX0},${by0}` : sCurveD(sx, sy0, barX0, by0);
      const botCurve = isLevel ? `L${sx},${sy1}` : sCurveD(barX0, by1, sx, sy1);
      const r = 2;
      const bridgeFillD = `M${sx},${sy0} ${topCurve} L${barX0},${by1} ${botCurve} Z`;
      const contBarFillD = `M${barX0},${by0} L${barX1 - r},${by0} Q${barX1},${by0} ${barX1},${by0 + r} L${barX1},${by1 - r} Q${barX1},${by1} ${barX1 - r},${by1} L${barX0},${by1} Z`;
      // 连续上下轨道线一路贯通（从源条右端经流桥直接延续到右框内条带右封口，中间零竖缝）
      const topRailD = `M${sx},${sy0} ${topCurve} L${barX1 - r},${by0} Q${barX1},${by0} ${barX1},${by0 + r} L${barX1},${by1 - r} Q${barX1},${by1} ${barX1 - r},${by1} L${barX0},${by1} ${botCurve}`;
      const ribbonChildren = [];
      if (isClusterStack) {
        ribbonChildren.push(
          el("rect", {
            x: barX0 + 2, y: by0 + 4.4, width: Math.max(12, barW - 4), height: barH, rx: 2,
            fill: PAL.bandBeige, stroke: PAL.borderMuted, "stroke-width": 0.7, "pointer-events": "none",
          }),
          el("rect", {
            x: barX0 + 1, y: by0 + 2.2, width: Math.max(14, barW - 2), height: barH, rx: 2,
            fill: PAL.paperTray, stroke: PAL.textMuted, "stroke-width": 0.78, "pointer-events": "none",
          }),
        );
      }
      ribbonChildren.push(
        el("path", { d: bridgeFillD, fill: "url(#tv-ov-bridge-grad)", stroke: "none", "pointer-events": "none" }),
        el("path", { d: contBarFillD, fill: PAL.nested, stroke: "none", "pointer-events": "none" }),
        el("path", { d: topRailD, fill: "none", stroke: PAL.nestedStroke, "stroke-width": 0.92, "pointer-events": "none" }),
      );
      if (label && barH >= 11.5) {
        const fs = Math.min(10.2, Math.max(9.2, barH - 6.5));
        ribbonChildren.push(el("text", {
          x: barX0 + 6, y: by0 + barH / 2 + fs * 0.35,
          "font-size": fs, fill: PAL.ink, "font-family": FONT, "pointer-events": "none",
        }, { text: clip(label, fs, barW - 10, tw) }));
      }
      layers.ribbons.push(g({ class: "tv-ov-flow-ribbon" }, ribbonChildren));
    };

    for (const rf of ctx.receiverFrames || []) {
      const rw = Math.max(48, rf.x1 - rf.x0);
      const rh = Math.max(30, rf.yBot - rf.yTop);
      const boxNodes = [
        el("rect", {
          x: rf.x0, y: rf.yTop, width: rw, height: rh, rx: 3, ry: 3,
          fill: PAL.frameL1, stroke: PAL.frameStroke, "stroke-width": 1.05,
          class: "tv-ov-receiver-box",
        }),
        el("text", {
          x: rf.x0 + 8, y: rf.yTop + (rf.isExpanded ? 15.5 : 12.2),
          "font-size": rf.isExpanded ? 11 : 10.2, "font-weight": 600, fill: PAL.frameInk, "font-family": FONT,
          "pointer-events": "none",
        }, { text: clip(rf.destTitle, rf.isExpanded ? 11 : 10.2, rw - 14, tw) }),
      ];

      const barX0 = rf.x0 + 6;
      const barX1 = rf.x1 - 6;

      if (rf.isExpanded && rf.members?.length) {
        // 展开外部簇：右框内每个成员与左侧实条严格同 y、同高度，彻底水平对齐，零倾斜、零底部空框
        boxNodes.push(el("line", {
          x1: rf.x0 + 6, y1: rf.yTop + 24, x2: rf.x1 - 6, y2: rf.yTop + 24,
          stroke: "rgba(88, 113, 133, 0.22)", "stroke-width": 0.8, "pointer-events": "none",
        }));
        for (const m of rf.members) {
          const by0 = Math.max(rf.yTop + 26, Math.min(rf.yBot - 6 - (m.y1 - m.y0), m.y0));
          const by1 = by0 + (m.y1 - m.y0);
          pushSeamlessOutflow({
            sx: m.srcX,
            sy0: m.y0,
            sy1: m.y1,
            barX0,
            barX1,
            by0,
            by1,
            label: m.label,
            isClusterStack: false,
          });
        }
      } else {
        const s0 = rf.srcY0 ?? (rf.yTop + 16);
        const s1 = rf.srcY1 ?? (rf.yBot - 5);
        const h = Math.max(14, s1 - s0);
        const by0 = Math.max(rf.yTop + 16, Math.min(rf.yBot - (rf.isCluster ? 7 : 5) - h, s0));
        const by1 = by0 + h;
        pushSeamlessOutflow({
          sx: rf.srcX,
          sy0: s0,
          sy1: s1,
          barX0,
          barX1,
          by0,
          by1,
          label: rf.barLabel || `改隶${rf.destTitle}`,
          isClusterStack: Boolean(rf.isCluster),
        });
      }

      layers.bands.push(g({
        class: "band tv-ov-receiver-frame",
        "data-entity-id": rf.destEntityId ?? "",
        "data-cluster-key": rf.clusterKey,
        "data-linked-tracks": (rf.linkedTrackKeys || [rf.clusterKey]).join(","),
      }, boxNodes, {
        entityId: rf.destEntityId,
        external: true,
        linkedTrackKeys: rf.linkedTrackKeys || [rf.clusterKey],
        title: `${rf.destTitle}（外部承接上级 · 真实转入 ${rf.count} 司）`,
        tip: "悬停高亮关联来路与前身 · 单击查看详情 · 双击切入其沿革图",
      }));
      used.add("frame");
    }

    // ── 7b-0. 原位原生 Port-Flow 变化群 / 抽屉内二级跨部演变中槽导览（严禁画封闭填色框冒充历史上级，仅用极轻上下细界与收起胶囊）
    if (ctx.topologyFocusBay) {
      const bay = ctx.topologyFocusBay;
      const w = Math.max(80, bay.x1 - bay.x0);
      const isDrawerSub = Boolean(bay.isDrawerSubFocus);
      const pillText = isDrawerSub
        ? `返回${bay.hostDrawerTitle || "抽屉"}${bay.hostDrawerCount ? `（${bay.hostDrawerCount}司）` : ""} ▴`
        : `收起 ×${bay.count} ▴`;
      const pillW = Math.ceil(tw(pillText, 9.6) + 14);
      const pillH = 15.5;
      const pillX = bay.x1 - pillW - 2;
      const pillY = bay.yTop + (bay.headerH - pillH) / 2;
      layers.bands.push(g({
        class: "tv-ov-topology-bay",
        "data-cluster-key": bay.clusterKey,
      }, [
        el("line", {
          x1: bay.x0, y1: bay.yTop + 0.5, x2: bay.x1, y2: bay.yTop + 0.5,
          stroke: "rgba(92, 67, 38, 0.24)", "stroke-width": 0.85,
        }),
        el("rect", {
          x: bay.x0, y: bay.yTop + 4, width: 2.5, height: 12, rx: 1,
          fill: "rgba(92, 67, 38, 0.52)",
        }),
        el("line", {
          x1: bay.x0, y1: bay.yBot, x2: bay.x1, y2: bay.yBot,
          stroke: "rgba(92, 67, 38, 0.20)", "stroke-width": 0.75, "stroke-dasharray": "2.4 3.4",
        }),
      ]));
      const cleanTitle = String(bay.title || "").replace(/^变化群\s*·\s*/, "");
      const captionText = isDrawerSub
        ? `原位展开 · ${cleanTitle}（共 ${bay.count} 司 · 双击任意条带进入独立聚焦详图）`
        : `展开变化群 · ${cleanTitle}（${bay.memberCount && bay.memberCount > bay.count ? `本群 ${bay.count} 司，含同层过渡共 ${bay.memberCount} 司` : `共 ${bay.count} 司`}）`;
      layers.labels.push(el("text", {
        x: bay.x0 + 8, y: bay.yTop + 14.2,
        "font-size": 9.8, "font-weight": 500, fill: PAL.muted, "font-family": FONT,
        "pointer-events": "none",
      }, { text: clip(captionText, 9.8, w - pillW - 18, tw) }));
      layers.labels.push(g({
        class: "tv-ov-cluster-pill is-open",
        "data-cluster-key": bay.clusterKey,
      }, [
        el("rect", {
          x: pillX, y: pillY, width: pillW, height: pillH, rx: 3, ry: 3,
          fill: PAL.pillOpenFill, stroke: PAL.pillOpenStroke, "stroke-width": 0.85,
        }),
        el("text", {
          x: pillX + pillW / 2, y: pillY + pillH / 2 + 3.2,
          "text-anchor": "middle", "font-size": 9.6, "font-weight": 600, fill: PAL.ink, "font-family": FONT,
          "pointer-events": "none",
        }, { text: pillText }),
      ], isDrawerSub
        ? {
          clearDrawerSubSeed: true,
          title: `返回「${bay.hostDrawerTitle || "部门"}」全部下辖`,
          tip: "单击收起当前跨部流带，回到完整部门抽屉列表",
        }
        : {
          toggleOverviewClusterKey: bay.clusterKey,
          title: `收起「${bay.title}」`,
          tip: "单击合拢本变化群，回到叠卡总览",
        }));
    }

    // ── 7b-1. 叠卡分流总览：展开分组仅用极轻左侧导航括线（严禁画封闭填色框冒充历史统属上级）与折叠态叠卡簇带
    for (const trk of ctx.clusterTracks || []) {
      if (trk.isExpanded) {
        const w = Math.max(40, trk.x1 - trk.x0);
        const pillText = `收起 ×${trk.count} ▴`;
        const pillW = Math.ceil(tw(pillText, 9.6) + 14);
        const pillH = 15.5;
        const pillX = trk.x1 - pillW - 4;
        const pillY = trk.y + (trk.headerH - pillH) / 2;
        const yTopLine = trk.y + 3;
        const yBotLine = trk.y + trk.h - 2;
        const bx = trk.x0 + 1;
        // 严格守住「框套框 = 真实历史统属」铁律：虚拟聚合组展开后绝不画封闭填色底框，
        // 展开成员直接落在真实母机构底板上，仅以左侧极轻导航括线 `[` 与淡点线底界标示分组范围
        layers.bands.push(g({
          class: "tv-ov-cluster-tray",
          "data-cluster-key": trk.key,
        }, [
          el("path", {
            d: `M${bx + 7},${yTopLine} H${bx} V${yBotLine} H${bx + 7}`,
            fill: "none", stroke: "rgba(92, 67, 38, 0.36)", "stroke-width": 1.35, "stroke-linecap": "round",
          }),
          el("line", {
            x1: bx + 9, y1: yBotLine, x2: trk.x1 - 4, y2: yBotLine,
            stroke: "rgba(92, 67, 38, 0.16)", "stroke-width": 0.75, "stroke-dasharray": "2 3.5",
          }),
        ]));
        layers.labels.push(el("text", {
          x: bx + 10, y: trk.y + 15.2,
          "font-size": 9.8, "font-weight": 500, fill: PAL.muted, "font-family": FONT,
          "pointer-events": "none",
        }, { text: clip(`展开分组 · ${trk.title}（${trk.count} 司）`, 9.8, w - pillW - 22, tw) }));
        layers.labels.push(g({
          class: "tv-ov-cluster-pill is-open",
          "data-cluster-key": trk.key,
        }, [
          el("rect", {
            x: pillX, y: pillY, width: pillW, height: pillH, rx: 3, ry: 3,
            fill: PAL.pillOpenFill, stroke: PAL.pillOpenStroke, "stroke-width": 0.85,
          }),
          el("text", {
            x: pillX + pillW / 2, y: pillY + pillH / 2 + 3.2,
            "text-anchor": "middle", "font-size": 9.6, "font-weight": 600, fill: PAL.ink, "font-family": FONT,
            "pointer-events": "none",
          }, { text: pillText }),
        ], {
          toggleOverviewClusterKey: trk.key,
          title: `收起「${trk.title}」`,
          tip: "单击合拢本簇，回到宏观叠卡总览",
        }));
      } else if (trk.isCluster) {
        // 12 方案 §2 & §3.2 严格保真叠卡：
        // 1) 按真实 cardSegs 分段绘制（保留共同断口如总计司期 993.8–995.0、东西八作司 1007.5–1023.4、东西窑务 1007.6–1009.4）；
        // 2) 错峰入场/离场区间画浅虚线包络翼，仅全体共存期画实卡；
        // 3) 叠卡作为聚合容器绝不画个体始置双线与朱砂罢废红帽！
        const h = trk.faceH;
        const isDiv = trk.kind === "cluster_divisions" || trk.kind === "cluster_coupled_short";
        const segs = trk.cardSegs?.length
          ? trk.cardSegs
          : [{ x0: trk.x0, x1: Math.max(trk.x0 + 14, trk.x1), y: trk.y, h, staggerStartX1: null, staggerEndX0: null }];
        const pillText = `×${trk.count} ▸`;
        const pillW = Math.ceil(tw(pillText, 10) + 12);
        const pillH = 15.5;
        const cardNodes = [];
        const mainSeg = segs.reduce((best, cur) => ((cur.x1 - cur.x0) > (best.x1 - best.x0) ? cur : best), segs[0]);

        for (const sg of segs) {
          const sw = Math.max(12, sg.x1 - sg.x0);
          const inset1 = Math.min(2, sw * 0.12);
          const inset2 = Math.min(4, sw * 0.22);
          // 错边纸卡底牌（仅向下微收、绝不向右突出越过真实终止时间）
          if (sw >= 18) {
            cardNodes.push(
              el("rect", {
                x: sg.x0 + inset2, y: sg.y + 4.2, width: Math.max(8, sw - inset2 * 2), height: h, rx: 2.3, ry: 2.3,
                fill: PAL.bandBeige, stroke: PAL.borderMuted, "stroke-width": 0.72,
              }),
            );
          }
          cardNodes.push(
            el("rect", {
              x: sg.x0 + inset1, y: sg.y + 2.1, width: Math.max(8, sw - inset1 * 2), height: h, rx: 2.3, ry: 2.3,
              fill: PAL.paperTray, stroke: PAL.textMuted, "stroke-width": 0.82,
            }),
          );

          // 若存在错峰入场/离场包络（如 陆续增置同属 970→1025）：左/右渐进段画浅暖底与虚线外框，共存核心段画纯白底与实线外框，
          // 交界处绝不画生硬竖墙压断文字，只以底色与上下外框虚实过渡诚实表达“陆续增置 → 全体共存”
          const hasStagger = (sg.staggerStartX1 != null && sg.staggerStartX1 - sg.x0 >= 8)
            || (sg.staggerEndX0 != null && sg.x1 - sg.staggerEndX0 >= 8);
          if (hasStagger) {
            const coreX0 = sg.staggerStartX1 ?? sg.x0;
            const coreX1 = sg.staggerEndX0 ?? sg.x1;
            const y0 = sg.y;
            const y1 = sg.y + h;
            const coreStroke = isDiv ? PAL.bandStroke : PAL.nestedStroke;
            const coreSw = isDiv ? 1.05 : 0.98;
            // 底色拼接（无描边，彻底杜绝中间竖线切字）
            cardNodes.push(
              el("rect", {
                x: sg.x0, y: y0, width: sw, height: h, rx: 2.4, ry: 2.4,
                fill: PAL.paperMid, stroke: "none", class: "tv-ov-card-stagger",
              }),
            );
            if (coreX1 - coreX0 >= 14) {
              cardNodes.push(
                el("rect", {
                  x: coreX0, y: y0 + 0.4, width: coreX1 - coreX0 - 0.4, height: h - 0.8, rx: 1.8, ry: 1.8,
                  fill: isDiv ? PAL.paperSoft : PAL.nested, stroke: "none", class: "tv-ov-card-face",
                }),
              );
            }
            // 左/右错峰段：外框虚线
            if (coreX0 > sg.x0 + 1) {
              cardNodes.push(el("path", {
                d: `M${coreX0},${y0} H${sg.x0 + 2.4} Q${sg.x0},${y0} ${sg.x0},${y0 + 2.4} V${y1 - 2.4} Q${sg.x0},${y1} ${sg.x0 + 2.4},${y1} H${coreX0}`,
                fill: "none", stroke: PAL.nestedStroke, "stroke-width": 0.9, "stroke-dasharray": "3.6 2.4",
              }));
            }
            if (coreX1 < sg.x1 - 1) {
              cardNodes.push(el("path", {
                d: `M${coreX1},${y0} H${sg.x1 - 2.4} Q${sg.x1},${y0} ${sg.x1},${y0 + 2.4} V${y1 - 2.4} Q${sg.x1},${y1} ${sg.x1 - 2.4},${y1} H${coreX1}`,
                fill: "none", stroke: PAL.nestedStroke, "stroke-width": 0.9, "stroke-dasharray": "3.6 2.4",
              }));
            }
            // 全体共存核心段：外框实线（仅画外沿，不画贯穿文字的内竖线）
            if (coreX1 - coreX0 >= 8) {
              const leftClosed = coreX0 <= sg.x0 + 1;
              const rightClosed = coreX1 >= sg.x1 - 1;
              if (leftClosed && rightClosed) {
                cardNodes.push(el("rect", { x: sg.x0, y: y0, width: sw, height: h, rx: 2.4, ry: 2.4, fill: "none", stroke: coreStroke, "stroke-width": coreSw }));
              } else if (!leftClosed && rightClosed) {
                cardNodes.push(el("path", {
                  d: `M${coreX0},${y0} H${sg.x1 - 2.4} Q${sg.x1},${y0} ${sg.x1},${y0 + 2.4} V${y1 - 2.4} Q${sg.x1},${y1} ${sg.x1 - 2.4},${y1} H${coreX0}`,
                  fill: "none", stroke: coreStroke, "stroke-width": coreSw,
                }));
              } else if (leftClosed && !rightClosed) {
                cardNodes.push(el("path", {
                  d: `M${coreX1},${y0} H${sg.x0 + 2.4} Q${sg.x0},${y0} ${sg.x0},${y0 + 2.4} V${y1 - 2.4} Q${sg.x0},${y1} ${sg.x0 + 2.4},${y1} H${coreX1}`,
                  fill: "none", stroke: coreStroke, "stroke-width": coreSw,
                }));
              } else {
                cardNodes.push(
                  el("line", { x1: coreX0, y1: y0, x2: coreX1, y2: y0, stroke: coreStroke, "stroke-width": coreSw }),
                  el("line", { x1: coreX0, y1: y1, x2: coreX1, y2: y1, stroke: coreStroke, "stroke-width": coreSw }),
                );
              }
            }
            used.add("fuzzy_fade");
          } else {
            cardNodes.push(
              el("rect", {
                x: sg.x0, y: sg.y, width: sw, height: h, rx: 2.4, ry: 2.4,
                fill: isDiv ? PAL.paperSoft : PAL.nested,
                stroke: isDiv ? PAL.bandStroke : PAL.nestedStroke,
                "stroke-width": isDiv ? 1.05 : 0.98,
                "stroke-dasharray": trk.uncertainStart ? "4.2 2.4" : null,
                class: "tv-ov-card-face",
              }),
            );
            if (trk.uncertainStart) used.add("possible");
          }
          if (isDiv) {
            cardNodes.push(el("rect", {
              x: sg.x0, y: sg.y, width: 3.0, height: h, rx: 1.2,
              fill: PAL.bandStroke, "pointer-events": "none",
            }));
          }
        }

        // 同组共缺口极简细虚线桥（如 东/西八作司 1007.5–1023.4 暂合、东/西窑务 1007.6–1009.4）
        const cardToggleKey = trk.toggleKey || trk.key;
        for (const gp of trk.cardGapsPx || []) {
          layers.ribbons.push(g({ class: "tv-ov-hiatus-bridge" }, [
            el("line", { x1: gp.x0, y1: gp.yMid, x2: gp.x1, y2: gp.yMid, stroke: PAL.bridge, "stroke-width": 1.1, "stroke-opacity": 0.78, "stroke-dasharray": "3.4 2.8" }),
            el("rect", { x: gp.x0, y: gp.yMid - 5, width: gp.x1 - gp.x0, height: 10, fill: PAL.maskBlack, "fill-opacity": 0 }),
          ], {
            toggleOverviewClusterKey: cardToggleKey,
            title: `${trk.title} · 期间暂合/断档`,
            tip: gp.tip,
          }));
        }

        const mainW = mainSeg.x1 - mainSeg.x0;
        const subSuffix = trk.totalSubChildren > 0 && (isDiv || trk.kind === "cluster_steady") ? ` · 含 ${trk.totalSubChildren} 二级司` : "";
        const labelFull = `${trk.title}${subSuffix}`;
        const pillY = trk.y + (h - pillH) / 2;

        const needInlineW = pillW + Math.min(tw(trk.title, 11), 108) + 22;
        const canPlaceInside = segs.length > 1
          ? mainW >= pillW + 52
          : mainW >= needInlineW;
        if (canPlaceInside) {
          // 常规宽叠卡：胶囊嵌在最宽段右端，标题写在段内左端；若有多段且其他段也够宽，在次段补写简名
          const pillX = mainSeg.x1 - pillW - 6;
          cardNodes.push(
            el("rect", {
              x: pillX, y: pillY, width: pillW, height: pillH, rx: 3.2, ry: 3.2,
              fill: PAL.pillFill, stroke: PAL.pillStroke, "stroke-width": 0.85,
              class: "tv-ov-pill-bg",
            }),
            el("text", {
              x: pillX + pillW / 2, y: pillY + pillH / 2 + 3.4,
              "text-anchor": "middle", "font-size": 9.8, "font-weight": 600, fill: PAL.startOuter, "font-family": FONT,
              "pointer-events": "none",
            }, { text: pillText }),
          );
          const titleLeft = mainSeg.x0 + (isDiv ? 8.5 : 8);
          const titleBudget = Math.max(22, pillX - titleLeft - 7);
          cardNodes.push(el("text", {
            x: titleLeft, y: trk.y + h / 2 + 3.8,
            "font-size": 11, "font-weight": isDiv ? 600 : 500, fill: PAL.ink, "font-family": FONT,
            "pointer-events": "none",
          }, { text: clip(labelFull, 11, titleBudget, tw) }));
          const secTitle = String(trk.title || "").replace(/^变化群\s*·\s*/, "");
          for (const sg of segs) {
            if (sg === mainSeg) continue;
            const sw = sg.x1 - sg.x0;
            if (sw >= 54) {
              const sLeft = sg.x0 + (isDiv ? 8 : 7);
              cardNodes.push(el("text", {
                x: sLeft, y: sg.y + h / 2 + 3.8,
                "font-size": 10.6, "font-weight": isDiv ? 600 : 500, fill: PAL.ink, "font-family": FONT,
                "pointer-events": "none",
              }, { text: clip(secTitle, 10.6, sw - 14, tw) }));
            }
          }
        } else {
          // 真实窄短叠卡（如 左计司、右计司 993.8–995.0 或 粮料院、在京粮料院 960–980.1）：
          // 卡片严守真实起止宽度不拉宽，胶囊与名称顺放在紧邻右侧空闲区内（绝不截断、绝不越界碰撞）
          const freeR = (trk.freeRight ?? (plotRight - 10));
          const rightSpace = freeR - mainSeg.x1 - 6;
          const pillInside = mainW >= pillW + 8;
          const pillX = pillInside ? (mainSeg.x0 + (mainW - pillW) / 2) : (mainSeg.x1 + 5);
          cardNodes.push(
            el("rect", {
              x: pillX, y: pillY, width: pillW, height: pillH, rx: 3.2, ry: 3.2,
              fill: PAL.pillFill, stroke: PAL.pillStroke, "stroke-width": 0.85,
              class: "tv-ov-pill-bg",
            }),
            el("text", {
              x: pillX + pillW / 2, y: pillY + pillH / 2 + 3.4,
              "text-anchor": "middle", "font-size": 9.8, "font-weight": 600, fill: PAL.startOuter, "font-family": FONT,
              "pointer-events": "none",
            }, { text: pillText }),
          );
          const sideLabelX = pillInside ? (mainSeg.x1 + 6) : (pillX + pillW + 6);
          const sideBudget = freeR - sideLabelX - 4;
          if (sideBudget >= 24) {
            cardNodes.push(el("text", {
              x: sideLabelX, y: trk.y + h / 2 + 3.8,
              "font-size": 10.6, "font-weight": isDiv ? 600 : 500, fill: PAL.ink, "font-family": FONT,
              "pointer-events": "none",
            }, { text: clip(labelFull, 10.6, sideBudget, tw) }));
          } else if (rightSpace < 24 && mainSeg.x0 - (trk.freeLeft ?? plotLeft) >= 36) {
            const leftBudget = mainSeg.x0 - (trk.freeLeft ?? plotLeft) - 8;
            cardNodes.push(el("text", {
              x: mainSeg.x0 - 6, y: trk.y + h / 2 + 3.8,
              "text-anchor": "end", "font-size": 10.6, "font-weight": isDiv ? 600 : 500, fill: PAL.ink, "font-family": FONT,
              "pointer-events": "none",
            }, { text: clip(labelFull, 10.6, leftBudget, tw) }));
          }
        }

        const memberListStr = trk.members.slice(0, 8).map((m) => m.shortLabel).join("、") + (trk.members.length > 8 ? " 等" : "");
        const spanHint = segs.map((s) => `${tm.labelOf(s.start)}—${tm.labelOf(s.end)}`).join("，");
        layers.bands.push(g({
          class: "band tv-ov-cluster-card",
          "data-cluster-key": trk.key,
          "data-toggle-key": cardToggleKey,
          "data-lineage": trk.key,
        }, cardNodes, {
          toggleOverviewClusterKey: cardToggleKey,
          title: `${trk.title}（共 ${trk.count} 司 · ${spanHint}）`,
          tip: trk.expandMode === "topology"
            ? `包含：${memberListStr} ｜ 单击原位展开本变化群完整并分拓扑`
            : `包含：${memberListStr} ｜ 单击原位展开本分组全部 ${trk.count} 司`,
        }));
      }
    }

    // ── 7b-2. 展开簇内部竖向分束演变连线（早期直属版 sansi_ribbon.js 风格：竖直落在演变时刻，来源圆点 ●、目标箭头 ▾/▴；合并实线、分拆虚线、改置石青虚线）
    for (const vb of ctx.clusterVerticalBundles || []) {
      const isReorg = vb.kind === "reorg";
      const isSplit = vb.kind === "split";
      const col = isReorg ? PAL.reorgStroke : isSplit ? PAL.ovSplit : PAL.ovMerge;
      const dash = isReorg ? "2.6 2" : isSplit ? "3.2 2.2" : null;
      const layout = verticalGeometry(vb);
      const bNodes = [
        // 透明悬停命中带（便于悬停查看演变详情并高亮整束）
        el("rect", {
          x: vb.px - 6, width: 12, ...layout.hit,
          fill: PAL.maskBlack, "fill-opacity": 0,
        }),
        el("path", {
          d: layout.shaftPath,
          fill: "none",
          stroke: col, "stroke-width": 1.35, "stroke-dasharray": dash,
          class: "tv-ov-vlink-shaft",
        }),
      ];
      for (const [i, d] of vb.dots.entries()) {
        bNodes.push(el("circle", {
          cx: layout.dotXs[i], cy: layout.dots[i], r: d.hollow ? 2.1 : 2.5,
          fill: d.hollow ? PAL.paperTray : col,
          stroke: d.hollow ? col : PAL.paperTray,
          "stroke-width": d.hollow ? 1.15 : 0.85,
          class: "tv-ov-vlink-dot",
        }));
      }
      for (const d of layout.paths) {
        bNodes.push(el("path", {
          d,
          fill: col,
          class: "tv-ov-vlink-arrow",
        }));
      }
      // 悬停时在竖线左侧显现单字「合 / 分 / 改」，默认不占位不压字
      bNodes.push(el("text", {
        x: vb.px - 9, y: layout.tagY,
        "text-anchor": "middle", "font-size": 10.2, "font-weight": 600,
        fill: isReorg ? PAL.frameInk : PAL.bandStroke, "font-family": FONT,
        class: "tv-ov-vlink-tag", "pointer-events": "none",
      }, { text: vb.tag }));

      // 置于 ribbons 层（bands 之上、labels 之下）：圆点与箭头紧贴条带边缘清晰可见，且绝不压盖任何机构文字
      const vbSelected = vb.lineages.some((lid) => {
        const lObj = lineages.get(lid);
        return lObj && lObj.members.some((eid) => selectedIds.has(eid));
      });
      layers.ribbons.push(g({
        class: `tv-ov-vlink-bundle is-${vb.kind}${vbSelected ? " is-vlink-strong" : ""}`,
        "data-cluster-key": vb.clusterKey,
        "data-link-lineages": vb.lineages.join(","),
        "data-link-tracks": (vb.trackKeys || [vb.clusterKey]).join(","),
      }, bNodes, {
        title: vb.title,
        tip: vb.tip,
        vbundle: vb,
      }));
      if (vb.kind === "merge") used.add("ov_merge");
      else if (vb.kind === "split") used.add("ov_split");
      else if (vb.kind === "reorg") used.add("reorganize");
    }

    for (const bundle of ctx.destBundles) {
      if (bundle.targetFrameBox) {
        const tb = bundle.targetFrameBox;
        const yMidSrc = (bundle.yTop + bundle.yBot) / 2;
        const yMidTgt = Math.min(tb.y1 - 6, Math.max(tb.y0 + 18, yMidSrc));
        const halfH = Math.min(8, Math.max(2, (bundle.yBot - bundle.yTop) * 0.32));
        const d = `M${bundle.xRight},${bundle.yTop + 1} ${sCurveD(bundle.xRight, bundle.yTop + 1, tb.x0, yMidTgt - halfH)} L${tb.x0},${yMidTgt + halfH} ${sCurveD(tb.x0, yMidTgt + halfH, bundle.xRight, bundle.yBot - 1)} Z`;
        layers.ribbons.push(el("path", {
          d,
          fill: PAL.frameL1,
          "fill-opacity": 0.34,
          stroke: PAL.frameStroke,
          "stroke-width": 0.75,
          "stroke-opacity": 0.38,
          "stroke-dasharray": "3 2",
          class: "tv-ctx-bundle-stream",
          "data-dest-group": bundle.destKey,
          "pointer-events": "none",
        }));
      } else if (plotRight - ctx.rootRightX >= 72 && Math.abs(ctx.rootRightX - bundle.xRight) <= 18) {
        const tagText = `→ ${bundle.destTitle} ×${bundle.items.length}`;
        const tagY = (bundle.yTop + bundle.yBot) / 2;
        const tagX = ctx.rootRightX + 8;
        const maxTagW = plotRight - tagX - 4;
        const clipped = clip(tagText, 10, maxTagW, tw);
        if (clipped) {
          const sampleId = bundle.items[0]?.entityId ?? null;
          layers.labels.push(g({
            class: "tv-ctx-dest-badge",
            "data-dest-group": bundle.destKey,
            "data-entity-id": sampleId ?? "",
          }, [
            el("line", { x1: bundle.xRight, y1: tagY, x2: tagX - 2, y2: tagY, stroke: PAL.frameStroke, "stroke-width": 0.85, "stroke-opacity": 0.55, "stroke-dasharray": "2.5 2" }),
            el("text", { x: tagX, y: tagY + 3.5, "font-size": 10, fill: PAL.frameInk, "font-family": FONT }, { text: clipped }),
          ], {
            entityId: sampleId,
            title: `改隶${bundle.destTitle}（未展开 ${bundle.items.length} 司）`,
            tip: `${bundle.items.map((it) => it.shortLabel).join("、")} ｜ 单击聚焦展开代表机构`,
          }));
        }
      }
    }

    // ── 6a. 宏观总览顶带：在位直属司局规模折面曲线（Macro Sparkline）＋ 密集变革年份脉冲
    if (ctx.macroSparkline) {
      const sp = ctx.macroSparkline;
      const sum = sp.summary;
      const maxC = Math.max(1, sum.maxCount);
      const hSpan = Math.max(8, sp.botY - sp.topY);
      const yOf = (c) => sp.botY - (c / maxC) * (hSpan - 2);
      const clampX = (t) => Math.max(sp.x0, Math.min(sp.x1, x(t)));
      const stepPts = [];
      for (let i = 0; i < sum.series.length; i += 1) {
        const cur = sum.series[i];
        const px = clampX(cur.t);
        if (i > 0) {
          const prevY = yOf(sum.series[i - 1].count);
          stepPts.push([px, prevY]);
        }
        stepPts.push([px, yOf(cur.count)]);
      }
      if (stepPts.length >= 2) {
        const lineD = stepPts.map(([px, py], i) => `${i === 0 ? "M" : "L"}${px.toFixed(1)},${py.toFixed(1)}`).join(" ");
        const areaD = `M${stepPts[0][0].toFixed(1)},${sp.botY.toFixed(1)} `
          + stepPts.map(([px, py]) => `L${px.toFixed(1)},${py.toFixed(1)}`).join(" ")
          + ` L${stepPts.at(-1)[0].toFixed(1)},${sp.botY.toFixed(1)} Z`;
        const spNodes = [
          el("line", {
            x1: sp.x0, y1: sp.botY, x2: sp.x1, y2: sp.botY,
            stroke: "rgba(92, 67, 38, 0.24)", "stroke-width": 0.75,
          }),
          el("path", {
            d: areaD, fill: "rgba(92, 67, 38, 0.095)", stroke: "none",
          }),
          el("path", {
            d: lineD, fill: "none", stroke: PAL.textMeta, "stroke-width": 1.05,
          }),
        ];
        // 密集变革年份脉冲竖刻（青黛色，提示 980 / 991-997 / 1003 等重组高峰）
        const maxBurst = Math.max(2, ...sum.bursts.map((b) => b.count));
        let lastBurstX = -Infinity;
        for (const b of sum.bursts) {
          const bx = clampX(b.t);
          if (bx - lastBurstX < 5) continue;
          lastBurstX = bx;
          const bh = 3.5 + (b.count / maxBurst) * 4.5;
          spNodes.push(g({ class: "tv-macro-burst" }, [
            el("line", {
              x1: bx, y1: sp.botY - bh, x2: bx, y2: sp.botY + 0.5,
              stroke: PAL.duty, "stroke-width": 1.5, "stroke-linecap": "round",
            }),
            el("circle", { cx: bx, cy: sp.botY - bh, r: 1.4, fill: PAL.duty }),
            el("rect", {
              x: bx - 4, y: sp.topY, width: 8, height: sp.botY - sp.topY + 2,
              fill: "transparent",
            }),
          ], {
            title: `${b.year} 年直属机构变革脉冲（${b.count} 项：${b.kinds}）`,
            tip: `涉及：${b.sample}${b.count > 4 ? " 等" : ""}`,
          }));
        }
        const caption = `在位直属规模：${sum.startCount} → 峰值 ${sum.maxCount} 司（${Math.floor(sum.peakT)}） → ${sum.endCount} 司`;
        if (tw(caption, 8.8) < (sp.x1 - sp.x0) * 0.65) {
          spNodes.push(el("text", {
            x: sp.x1 - 2,
            y: sp.topY + 7.5,
            "text-anchor": "end",
            "font-size": 8.8,
            fill: PAL.muted,
            "font-family": FONT,
            "pointer-events": "none",
          }, { text: caption }));
        }
        layers.labels.push(g({ class: "tv-macro-sparkline" }, spNodes));
      }
    }

    // ── 6b. 4 区结构分区分隔线与淡墨区标（核心分署 / 活跃演替群 / 后期改隶外流 / 常设直属司库）
    for (const sec of ctx.sectionHeaders || []) {
      const labelTxt = `${sec.sectionLabel}（${sec.count}）`;
      const labelW = tw(labelTxt, 9.2);
      const lineY = sec.y + sec.h * 0.55;
      layers.grid.push(el("line", {
        x1: Math.min(sec.x1, sec.x0 + labelW + 8),
        y1: lineY,
        x2: sec.x1,
        y2: lineY,
        stroke: "rgba(92, 67, 38, 0.24)",
        "stroke-width": 0.75,
        "stroke-dasharray": "2.5 2.5",
      }));
      layers.labels.push(el("text", {
        x: sec.x0 + 2,
        y: sec.y + 11.2,
        "font-size": 9.2,
        "font-weight": 600,
        fill: sec.sectionKey === "reaffiliated" ? PAL.frameInk : PAL.bandStroke,
        "font-family": FONT,
        class: "tv-ctx-section-title",
        "pointer-events": "none",
      }, { text: labelTxt }));
    }

    for (const entry of ctx.items) {
      const { item, pieces, h } = entry;
      const isThin = Boolean(entry.isCompressed ?? ctx.isCompressed ?? ctx.hasSubFocus);
      const children = [];
      // 将同轨紧邻的改名分段合并为连续外框（避免在「改名」缝处画死两条实心竖墙，与主带单轨不断裂语义统一）
      const drawRuns = [];
      for (const pc of pieces) {
        const w = pc.x1 - pc.x0;
        const center = (pc.x0 + pc.x1) / 2;
        const hitW = Math.max(w, 7);
        children.push(el("rect", {
          x: center - hitW / 2,
          y: pc.y - 2.2,
          width: hitW,
          height: h + 4.4,
          fill: PAL.maskBlack,
          "fill-opacity": 0,
          class: "tv-ctx-hit",
        }));
        if (pc.monthOnly) {
          children.push(el("circle", {
            cx: center, cy: pc.y + h / 2, r: Math.min(h / 2, 3),
            fill: PAL.nested, stroke: PAL.nestedStroke, "stroke-width": 1.2,
            "data-month": pc.t0, class: "tv-ctx-month",
          }));
          continue;
        }
        const prevRun = drawRuns.at(-1);
        if (prevRun && Math.abs(pc.x0 - prevRun.x1) <= 3 && Math.abs(pc.y - prevRun.y) < 1 && Boolean(pc.uncertain) === Boolean(prevRun.uncertain)) {
          prevRun.x1 = Math.max(prevRun.x1, pc.x1);
          prevRun.t1 = pc.t1;
          prevRun.abolished = prevRun.abolished || Boolean(pc.abolished);
        } else {
          drawRuns.push({
            x0: pc.x0, x1: pc.x1, y: pc.y,
            t0: pc.t0, t1: pc.t1,
            uncertain: Boolean(pc.uncertain),
            abolished: Boolean(pc.abolished),
          });
        }
      }
      for (const run of drawRuns) {
        const w = run.x1 - run.x0;
        const center = (run.x0 + run.x1) / 2;
        if (w < 1) {
          children.push(el("line", {
            x1: center, x2: center, y1: run.y, y2: run.y + h,
            stroke: PAL.nestedStroke, "stroke-width": 1, class: "tv-ctx-narrow",
          }));
          continue;
        }
        children.push(el("rect", {
          x: run.x0,
          y: run.y,
          width: w,
          height: h,
          rx: isThin ? 1 : 1.4,
          fill: isThin ? PAL.ctxThin : (run.uncertain ? PAL.paperSoft : PAL.nested),
          "fill-opacity": isThin ? 0.56 : 1,
          stroke: isThin ? "none" : PAL.nestedStroke,
          "stroke-width": isThin ? null : 0.95,
          "stroke-opacity": !isThin && run.uncertain ? 0.56 : null,
          "data-t0": Number.isFinite(run.t0) ? run.t0.toFixed(4) : null,
          "data-t1": Number.isFinite(run.t1) ? run.t1.toFixed(4) : null,
          class: "tv-ctx-bar",
        }));
        if (!isThin && run.uncertain) used.add("fuzzy_fade");
        if (run.abolished) {
          children.push(el("line", {
            x1: run.x1 - 0.6,
            y1: run.y,
            x2: run.x1 - 0.6,
            y2: run.y + h,
            stroke: PAL.stop,
            "stroke-width": isThin ? 1.4 : 1.8,
            "stroke-opacity": isThin ? 0.5 : 0.9,
            class: "tv-ctx-stop",
          }));
          used.add("abolish");
        }
      }

      // 事件驱动从属机构 #22 改名接缝（由 shape_builder 预计算，不再在渲染层比对字符串猜测）
      if (!isThin && entry.ctxRenameSeams?.length) {
        for (const sm of entry.ctxRenameSeams) {
          const sx = sm.x;
          const rNodes = drawRenameSeam(el, { ...sm, y0: sm.y, y1: sm.y + sm.h }, { font: FONT, compact: false, badgeH: 11.2 });
          const tMoment = sm.t;
          const tLabel = Number.isFinite(tMoment) ? (tm.tickLabelOf || tm.labelOf)(tMoment) : "";
          const smObj = {
            lineageId: sm.lineageId,
            role: sm.role || "sub",
            entityIdBefore: sm.entityIdBefore,
            entityIdAfter: sm.entityIdAfter,
            fromTitle: sm.fromTitle,
            toTitle: sm.toTitle,
            t: tMoment,
            label: tLabel,
            inferred: Boolean(sm.inferred),
            relationIds: sm.relationIds || [],
            atomicOpIds: sm.atomicOpIds || [],
          };
          layers.labels.push(g({
            class: "tv-rename-chevron norm-rename-badge",
            "data-lineage": sm.lineageId ?? null,
          }, rNodes, {
            tip: `${tLabel ? `${tLabel} ` : ""}改名：${sm.fromTitle} → ${sm.toTitle}`,
            factInspect: buildRenameSeamFact(tm, smObj),
            ...(Number.isFinite(sx) && Number.isFinite(tMoment) ? {
              snapMoment: { x: sx, moment: tMoment, label: tLabel },
            } : {}),
          }));
          used.add("rename");
        }
      }

      // 同机构并分断档：清晰琥珀赭黄细虚线桥 + 两端小锚点，直观标示暂并/暂分恢复轨迹
      if (!isThin && entry.hiatusBridges?.length) {
        for (const br of entry.hiatusBridges) {
          const gw = br.x1 - br.x0;
          const bNodes = [
            el("line", { x1: br.x0, y1: br.yMid, x2: br.x1, y2: br.yMid, stroke: PAL.bridge, "stroke-width": 1.25, "stroke-opacity": 0.86, "stroke-dasharray": "3.6 2.6" }),
            el("circle", { cx: br.x0 + 0.5, cy: br.yMid, r: 1.8, fill: PAL.bridge }),
            el("circle", { cx: br.x1 - 0.5, cy: br.yMid, r: 1.8, fill: PAL.bridge }),
            el("rect", { x: br.x0, y: br.yMid - 5, width: gw, height: 10, fill: PAL.maskBlack, "fill-opacity": 0 }),
          ];
          layers.ribbons.push(g({ class: "tv-ov-hiatus-bridge" }, bNodes, {
            entityId: item.entityId,
            title: `${item.shortLabel} · 期间并分`,
            tip: br.tip,
          }));
        }
      }

      // Overview 全景未聚焦态：确保每一条定年下属都写出清晰机构名（改名分段各自写本段名、外流去向用石青字色呼应外框）
      const ctxUnitKey = gatherUnitKeyOf(item.lineageId, entry.hostLinId, tm.rootLineageId);
      let fullInlineShown = false;
      if (!isThin && pieces.length) {
        const widestPc = pieces.reduce((best, cur) => ((cur.x1 - cur.x0) > (best.x1 - best.x0) ? cur : best), pieces[0]);
        const rightmostPc = pieces.reduce((best, cur) => (cur.x1 > best.x1 ? cur : best), pieces[0]);
        const bestW = widestPc.x1 - widestPc.x0;
        const fs = Math.min(10.8, Math.max(9.6, h - 4.4));
        const hasSplitRenames = pieces.length >= 2 && (item.renameMoments?.length || 0) > 0;
        const primaryName = hasSplitRenames ? (widestPc.label || item.shortLabel) : item.label;
        const destSuffix = item.destTitle && !entry.hideInlineDest ? ` →${item.destTitle}` : "";
        const displayTitle = hasSplitRenames && widestPc !== rightmostPc ? primaryName : `${primaryName}${destSuffix}`;
        const rightFlowPad = Math.max(entry.hasInternalOutFlow ? 16 : 5, entry.rightGlyphPad || 0);
        const leftGlyphPad = Math.max(5, entry.leftGlyphPad || 0);
        const rightRoom = (entry.freeRight ?? widestPc.hostRight) - (entry.x1 + rightFlowPad);
        const leftRoom = (entry.x0 - leftGlyphPad) - (entry.freeLeft ?? widestPc.hostLeft);

        const hasDrill = item.foldedCount > 0;
        const pillText = hasDrill ? `展开${item.foldedCount}司 ▾` : "";
        const pillFs = 9.2;
        const pillW = hasDrill ? Math.ceil(tw(pillText, pillFs) + 10) : 0;
        const pillH = Math.min(13.4, Math.max(11.5, h - 2.4));
        const pushOverviewDrillPill = (px, py) => {
          if (!hasDrill) return;
          layers.labels.push(g({
            class: "tv-drill-pill is-ctx-pill",
            "data-lineage": item.lineageId,
            "data-gather-unit": ctxUnitKey,
            "data-drawer-entity-id": item.entityId,
          }, [
            el("rect", {
              x: px, y: py, width: pillW, height: pillH, rx: 2.8, ry: 2.8,
              fill: PAL.pillFill, stroke: PAL.pillStroke, "stroke-width": 0.8,
            }),
            el("text", {
              x: px + pillW / 2, y: py + pillH / 2 + 3.1,
              "text-anchor": "middle", "font-size": pillFs, "font-weight": 600,
              fill: PAL.pillText, "font-family": FONT, "pointer-events": "none",
            }, { text: pillText }),
          ], {
            toggleDrawerEntityId: item.entityId,
            entityId: item.entityId,
            title: `${item.shortLabel}（下辖 ${item.foldedCount} 司）`,
            tip: `单击在原位置像抽屉一样平滑撑开「${item.shortLabel}」的 ${item.foldedCount} 个下辖（不跳转页面）`,
          }));
        };
        const pushInlineLabel = (tx, ty, nameTxt, destTxt, entityId, budgetW, extraCls = "") => {
          const full = `${nameTxt}${destTxt}`;
          if (!destTxt || tw(full, fs) > budgetW) {
            const clipped = clip(full, fs, budgetW, tw);
            if (!clipped) return false;
            layers.labels.push(el("text", {
              x: tx, y: ty, "font-size": fs, fill: PAL.ink, "font-family": FONT,
              class: `tv-label tv-ctx-inline-label${extraCls}`,
              "data-lineage": item.lineageId, "data-gather-unit": ctxUnitKey, "data-entity-id": entityId, "pointer-events": "none",
            }, { text: clipped }));
            return clipped === full;
          }
          layers.labels.push(
            el("text", {
              x: tx, y: ty, "font-size": fs, fill: PAL.ink, "font-family": FONT,
              class: `tv-label tv-ctx-inline-label${extraCls}`,
              "data-lineage": item.lineageId, "data-gather-unit": ctxUnitKey, "data-entity-id": entityId, "pointer-events": "none",
            }, { text: nameTxt }),
            el("text", {
              x: tx + tw(nameTxt, fs) + 2, y: ty, "font-size": fs - 0.4, "font-weight": 600,
              fill: PAL.destText, "font-family": FONT,
              class: "tv-label tv-ctx-dest-inline",
              "data-lineage": item.lineageId, "data-gather-unit": ctxUnitKey, "data-entity-id": entityId, "pointer-events": "none",
            }, { text: destTxt }),
          );
          return true;
        };

        if (bestW >= tw(displayTitle, fs) + pillW + (hasDrill ? 18 : 10) || (bestW >= 48 + pillW && bestW >= rightRoom)) {
          const leftPad = widestPc.startAttested ? 6.5 : 5;
          const textBudget = bestW - leftPad - 4 - (hasDrill ? pillW + 6 : 0);
          const showDestHere = (!hasSplitRenames || widestPc === rightmostPc) ? destSuffix : "";
          fullInlineShown = pushInlineLabel(
            widestPc.x0 + leftPad,
            widestPc.y + h / 2 + fs * 0.35,
            primaryName,
            showDestHere,
            widestPc.entityId,
            textBudget,
          );
          if (hasDrill) {
            pushOverviewDrillPill(widestPc.x1 - pillW - 4, widestPc.y + (h - pillH) / 2);
          }
          // 跨断档（如 993–994 总计司左右两半或改名分段）的其余可见片段亦逐段标出本段名
          const labeledPos = new Set([`${Math.round(widestPc.x0)}@${Math.round(widestPc.y)}`]);
          const sortedPcs = [...pieces].sort((a, b) => a.x0 - b.x0);
          for (let pi = 0; pi < sortedPcs.length; pi += 1) {
            const pc = sortedPcs[pi];
            if (pc === widestPc) continue;
            const posKey = `${Math.round(pc.x0)}@${Math.round(pc.y)}`;
            if (labeledPos.has(posKey)) continue;
            const pcW = pc.x1 - pc.x0;
            const segName = pc.label || item.shortLabel || item.label;
            const segDest = hasSplitRenames && pc === rightmostPc ? destSuffix : "";
            if (pcW >= 24) {
              labeledPos.add(posKey);
              pushInlineLabel(
                pc.x0 + (pc.startAttested ? 6.5 : 5),
                pc.y + h / 2 + fs * 0.35,
                segName,
                segDest,
                pc.entityId,
                pcW - 8,
                " tv-ctx-piece-label",
              );
            } else if (segName) {
              const hasBridgeAfter = (entry.hiatusBridges || []).some((b) => Math.abs(b.x0 - pc.x1) < 3);
              const hasRightStubHere = (entry.topoStubs || []).some((s) => s.placement === "right" && Math.abs(s.x - pc.x1) < 3);
              if (!hasBridgeAfter) {
                const startSideX = pc.x1 + (hasRightStubHere ? 13 : 4.5);
                const nextPc = sortedPcs.slice(pi + 1).find((q) => Math.abs(q.y - pc.y) < 1);
                const rightLim = nextPc ? nextPc.x0 - 8 : ((entry.freeRight ?? pc.hostRight) - 4);
                const gapRight = rightLim - startSideX;
                if (gapRight >= tw(segName, fs) + 4) {
                  labeledPos.add(posKey);
                  layers.labels.push(el("text", {
                    x: startSideX,
                    y: pc.y + h / 2 + fs * 0.35,
                    "font-size": fs - 0.3,
                    fill: PAL.muted,
                    "font-family": FONT,
                    class: "tv-label tv-ctx-piece-label",
                    "data-lineage": item.lineageId,
                    "data-gather-unit": ctxUnitKey,
                    "data-entity-id": pc.entityId,
                    "pointer-events": "none",
                  }, { text: segName }));
                }
              }
            }
          }
        } else if (rightRoom >= 28) {
          const textBudget = Math.max(24, rightRoom - (hasDrill ? pillW + 6 : 0));
          const sideTxt = clip(displayTitle, fs, textBudget, tw);
          if (sideTxt) {
            fullInlineShown = sideTxt === displayTitle;
            layers.labels.push(el("text", {
              x: entry.x1 + rightFlowPad,
              y: entry.y + h / 2 + fs * 0.35,
              "font-size": fs,
              fill: PAL.ink,
              "font-family": FONT,
              class: "tv-label tv-ctx-inline-label",
              "data-lineage": item.lineageId,
              "data-gather-unit": ctxUnitKey,
              "data-entity-id": widestPc.entityId,
              "pointer-events": "none",
            }, { text: sideTxt }));
            if (hasDrill && rightRoom >= tw(sideTxt, fs) + pillW + 6) {
              pushOverviewDrillPill(entry.x1 + 8 + tw(sideTxt, fs), entry.y + (h - pillH) / 2);
            }
          }
        } else if (leftRoom >= 28) {
          const sideTxt = clip(displayTitle, fs, leftRoom, tw);
          if (sideTxt) {
            fullInlineShown = sideTxt === displayTitle;
            layers.labels.push(el("text", {
              x: entry.x0 - 4.5,
              y: entry.y + h / 2 + fs * 0.35,
              "text-anchor": "end",
              "font-size": fs,
              fill: PAL.ink,
              "font-family": FONT,
              class: "tv-label tv-ctx-inline-label",
              "data-lineage": item.lineageId,
              "data-gather-unit": ctxUnitKey,
              "data-entity-id": widestPc.entityId,
              "pointer-events": "none",
            }, { text: sideTxt }));
          }
        }
      }

      if (isThin || !fullInlineShown) {
        const firstPc = pieces[0];
        const baseHover = item.foldedCount > 0 ? `${item.label}［辖${item.foldedCount}司］` : item.label;
        const hoverTitle = item.destTitle ? `${baseHover} → ${item.destTitle}` : baseHover;
        const hoverW = tw(hoverTitle, 11.5);
        const hoverX = Math.max(plotLeft + 4, Math.min(firstPc.x0 + 2, plotRight - hoverW - 8));
        layers.callouts.push(el("text", {
          x: hoverX,
          y: firstPc.y + h / 2 + 4,
          "font-size": 11.5,
          "font-weight": 700,
          fill: PAL.ink,
          "font-family": FONT,
          class: "tv-ctx-hover-label",
          style: "display:none",
          "data-ctx-lineage": item.lineageId,
          "data-gather-unit": ctxUnitKey,
          "pointer-events": "none",
        }, { text: hoverTitle }));
      }

      const isCtxSelected = Boolean(
        selectedIds.has(item.entityId)
        || (item.members || []).some((eid) => selectedIds.has(eid)),
      );
      const isInsideSubDrawer = entry.hostLinId != null && entry.hostLinId !== tm.rootLineageId;
      if (!isThin && isCtxSelected && pieces.length && ctx.clusterTracks?.length) {
        // 12 方案 §5.2：总览态/抽屉内单击先选中查详情，在选中条带右端呈现轻巧「详图 ↗」入口，点此或双击才切入蓝色独立聚焦
        const focusAnchor = pieces.reduce((best, cur) => (cur.x1 > best.x1 ? cur : best), pieces[0]);
        const fpText = "详图 ↗";
        const fpW = Math.ceil(tw(fpText, 9.2) + 10);
        const fpH = Math.min(13.6, Math.max(11.5, h - 2.4));
        const fpX = (focusAnchor.x1 - focusAnchor.x0 >= fpW + 38 && item.foldedCount === 0)
          ? (focusAnchor.x1 - fpW - 4)
          : Math.min(plotRight - fpW - 6, focusAnchor.x1 + 5);
        const fpY = focusAnchor.y + (h - fpH) / 2;
        layers.callouts.push(g({
          class: "tv-ov-focus-pill",
          "data-lineage": item.lineageId,
          "data-gather-unit": ctxUnitKey,
          "data-entity-id": item.entityId,
        }, [
          el("rect", {
            x: fpX, y: fpY, width: fpW, height: fpH, rx: 2.8, ry: 2.8,
            fill: PAL.selectedStroke, stroke: PAL.selectedStroke, "stroke-width": 0.7,
          }),
          el("text", {
            x: fpX + fpW / 2, y: fpY + fpH / 2 + 3.1,
            "text-anchor": "middle", "font-size": 9.2, "font-weight": 600,
            fill: PAL.paperWarm, "font-family": FONT, "pointer-events": "none",
          }, { text: fpText }),
        ], {
          focusSubEntityId: isInsideSubDrawer ? null : item.entityId,
          focusDrawerSubEntityId: isInsideSubDrawer ? item.entityId : null,
          entityId: item.entityId,
          title: `进入「${item.shortLabel}」独立聚焦详图`,
          tip: "在原画布平滑切换至该机构完整单机构沿革与分合流带",
        }));
      }

      const spanSummary = item.firstStart === item.lastEnd && pieces.some(p => p.monthOnly)
        ? `${tm.labelOf(item.firstStart)}（月内起止）`
        : `${tm.labelOf(item.firstStart)}—${tm.labelOf(item.lastEnd)}`;
      const destNote = item.destTitle ? ` · 后期改隶${item.destTitle}` : "";
      const clusterNote = item.clusterSize >= 2
        ? ` · 同簇分合关联（${item.clusterSize} 司：${item.clusterMemberLabels.slice(0, 5).join("、")}${item.clusterSize > 5 ? "等" : ""}）`
        : item.structEvents?.length
          ? ` · 含 ${item.structEvents.length} 处并分/改置演变`
          : "";
      const clickHint = isInsideSubDrawer
        ? "单击原位展开本司跨部演变 · 双击或点「详图 ↗」进蓝色独立聚焦详图"
        : (!isThin && ctx.clusterTracks?.length)
          ? "单击选中查原文并高亮连线 · 双击或点「详图 ↗」进独立聚焦详图"
          : "单击原位切入单体聚焦视图";
      layers.bands.push(g({
        class: `band tv-ctx-item${isThin ? " is-thin-ctx" : " is-overview-ctx"}${isCtxSelected ? " is-selected" : ""}`,
        "data-lineage": item.lineageId,
        "data-gather-unit": ctxUnitKey,
        "data-entity-id": item.entityId,
        "data-dest-group": item.destKey,
        "data-cluster-id": item.clusterId || null,
      }, children, {
        entityId: item.entityId,
        lineageId: item.lineageId,
        gatherUnitKey: ctxUnitKey,
        clusterId: item.clusterId || null,
        contextHostLinId: entry.hostLinId ?? tm.rootLineageId,
        isContext: true,
        isOverviewCardMember: Boolean(!isThin && ctx.clusterTracks?.length && !isInsideSubDrawer),
        title: item.label,
        tip: `${spanSummary}${destNote}${clusterNote} ｜ ${clickHint}`,
        pieces: pieces.map((p) => ({ x0: p.x0, x1: p.x1, entityId: p.entityId, label: p.label, t0: p.t0, t1: p.t1 })),
      }));
    }

    // 母框底部：仅借用母机构泛期（无自身具体起止年月）的紧凑多列虚线名签网格
    if (ctx.broadChipBlock) {
      const blk = ctx.broadChipBlock;
      layers.grid.push(el("line", {
        x1: blk.x0,
        y1: blk.topY + 1,
        x2: blk.x1,
        y2: blk.topY + 1,
        stroke: PAL.bandStroke,
        "stroke-width": 0.7,
        "stroke-opacity": 0.45,
        "stroke-dasharray": "3 2.6",
      }));
      const caption = blk.hasSubFocus
        ? `泛期隶属 · 具体年月未载（${blk.count} 司）：`
        : `泛期隶属 · 具体起止年月未载（共 ${blk.count} 司，不画满宽假色带；单击聚焦核查 / 双击入详图）：`;
      layers.labels.push(el("text", {
        x: blk.x0 + 2,
        y: blk.topY + (blk.hasSubFocus ? 10 : 12.5),
        "font-size": blk.hasSubFocus ? 9.2 : 10,
        fill: PAL.muted,
        "font-family": FONT,
        "pointer-events": "none",
      }, { text: clip(caption, blk.hasSubFocus ? 9.2 : 10, blk.x1 - blk.x0 - 4, tw) }));

      for (const cell of blk.cells) {
        const { item, x: cx, y: cy, w: cw, h: ch, fontSize: cfs } = cell;
        const chipLabel = clip(item.label, cfs, cw - 8, tw);
        layers.bands.push(g({
          class: `band tv-ctx-item tv-ctx-broad-chip${blk.hasSubFocus ? " is-thin-ctx" : " is-overview-ctx"}`,
          "data-lineage": item.lineageId,
          "data-gather-unit": String(item.lineageId),
          "data-entity-id": item.entityId,
        }, [
          el("rect", {
            x: cx,
            y: cy,
            width: cw,
            height: ch,
            rx: 2,
            fill: blk.hasSubFocus ? "rgba(251,250,247,0.52)" : PAL.nested,
            stroke: PAL.borderStone,
            "stroke-width": 0.85,
            "stroke-opacity": blk.hasSubFocus ? 0.45 : 0.85,
            class: "tv-ctx-bar",
          }),
        ], {
          entityId: item.entityId,
          lineageId: item.lineageId,
          gatherUnitKey: String(item.lineageId),
          isContext: true,
          title: item.label,
          tip: "史料仅载泛期隶属（未载具体起止年月） ｜ 单击展开聚焦核查 · 双击进入该机构详图",
          pieces: [{ x0: cx, x1: cx + cw, entityId: item.entityId, label: item.label, t0: item.firstStart, t1: item.lastEnd }],
        }));
        if (chipLabel) {
          layers.labels.push(el("text", {
            x: cx + cw / 2,
            y: cy + ch / 2 + cfs * 0.35,
            "text-anchor": "middle",
            "font-size": cfs,
            fill: blk.hasSubFocus ? PAL.muted : PAL.ink,
            "font-family": FONT,
            class: "tv-label tv-ctx-chip-label",
            "data-lineage": item.lineageId,
            "data-gather-unit": String(item.lineageId),
            "data-entity-id": item.entityId,
            "pointer-events": "none",
          }, { text: chipLabel }));
        }
        used.add("fuzzy_fade");
      }
    }
  }
}
