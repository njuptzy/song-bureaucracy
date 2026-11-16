/**
 * 机构层级视图主渲染管线：串联领域树生成、D3 几何排布、连接线绘制、节点层挂载、视口裁剪平移与跨年过渡动画。
 */
import { hierarchy } from 'd3';
import { layoutHierarchy } from '../../layout/hierarchy.js';
import { createHierarchyViewport } from './viewport.js';
import { bindHierarchyPan } from './pan_controller.js';
import { appendHierarchyLink } from './renderer_links.js';

/** Remove retired-node positions, while retaining every other navigation ghost and its evidence. */
export function removeWithdrawnGhostPositions(plan) {
  for (const [parentId, ghosts] of plan.childGhosts) {
    const visible = ghosts.filter(({ tag }) => tag !== '撤' && tag !== '已撤');
    if (visible.length) plan.childGhosts.set(parentId, visible); else plan.childGhosts.delete(parentId);
  }
  for (const [id, tag] of plan.rootGhosts) if (tag === '撤' || tag === '已撤') plan.rootGhosts.delete(id);
  return plan;
}

/** Renderer orchestration. Layout receives the same algorithm inputs as the original canvas. */
export function createHierarchyRenderer({ getTemplates, isHidden, readFrame, prepareForest, orderForest,
  compositionGeometry, indicatorGeometry, renderNodes, pan, decorations, beforeRender, onMoveGhostIds }) {
  function render(svg) {
    beforeRender();
    const templates = getTemplates(svg);
    if (isHidden()) { svg.querySelector('.dynamic-tree-viewport')?.remove(); return; }
    if (!templates) return;
    const forest = prepareForest(); if (!forest) return;
    const started = performance.now(), ordered = orderForest(forest);
    svg.__diffOrderStats = ordered.stats && { ...ordered.stats, ms: performance.now() - started };
    onMoveGhostIds(new Set(ordered.edges.map(({ ghost }) => ghost.id)));
    const frame = readFrame();
    const root = hierarchy(ordered.root), compositionGeometries = new Map();
    for (const node of root.descendants()) {
      if (node.data.isVirtual || node.data.isLayoutRoot || node.data.isRun || node.data.isGhost) continue;
      const geometry = compositionGeometry(node.data.id);
      if (geometry) compositionGeometries.set(node.data.id, geometry);
    }
    const indicatorGeometryByNode = new Map(root.descendants().map(node => [node, indicatorGeometry(node)]));
    const { templatePolygonBounds, emperorRect, inlineDetailTemplate } = templates;
    const layout = layoutHierarchy(root, {
      ...frame.layout, compositionGeometries, templatePolygonBounds,
      virtualSize: { width: Number(emperorRect.getAttribute('width')), height: Number(emperorRect.getAttribute('height')) },
      indicatorLayouts: new Map([...indicatorGeometryByNode].map(([node, geometry]) => [node.data.id, geometry?.layout])),
    });
    const { hierarchyNodes, nodeLayout, linksFromNode, compositionFor } = layout;
    const { area } = frame.layout;
    const viewportParts = createHierarchyViewport(svg, area, templatePolygonBounds);
    const { viewport, layer, nodeLabelClipId } = viewportParts;
    bindHierarchyPan({ svg, ...viewportParts, area, pan, ...layout, expandedDetailId: frame.expandedDetailId });
    for (const node of hierarchyNodes) for (const route of linksFromNode(node)) {
      const relation = route.relation ?? route.endpoints ?? null;
      appendHierarchyLink(layer, { ...route, relation, ...frame.readLink(relation),
        rawPoints: route.points, points: route.points.map(point => point.join(',')).join(' ') }, {
        bracketColor: frame.bracketColor,
        onHitArea: (polylines, points, row, time) => decorations.linkHit(layer, polylines, points, row, time),
      });
    }
    const expanded = renderNodes(layer, { templates, hierarchyNodes, nodeLayout, compositionFor, indicatorGeometryByNode, nodeLabelClipId });
    decorations.runRails(layer, hierarchyNodes, nodeLayout);
    decorations.arrowhead(svg); decorations.moveArrows(layer, hierarchyNodes, nodeLayout);
    for (const node of expanded) decorations.inlineCard(svg, layer, inlineDetailTemplate, nodeLayout.get(node), node.data);
    for (const mark of layer.querySelectorAll('.dynamic-tree-node > .rename-mark')) {
      const transform = mark.parentNode.getAttribute('transform'); if (transform) mark.setAttribute('transform', transform);
      layer.appendChild(mark);
    }
    svg.appendChild(viewport);
  }
  return { render };
}
