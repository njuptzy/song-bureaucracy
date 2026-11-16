/**
 * 层级视图父子连线与制度分组括号线绘制模块：支持时间确定性虚实线编码、选中高亮及透明宽点击热区。
 */
import { svgElement } from '../../design/svg.js';
import { hierarchyTimeSegments } from '../../domain/hierarchy_time_encoding.js';

/**
 * 在连线图层绘制单条上下级折线或虚拟分组括号，并为真实历史关系挂载交互命中热区。
 * @param {SVGGElement} layer 连线图层 `<g>`
 * @param {object} link 连线折点、关系端点、编码样式与选中状态
 * @param {{ bracketColor: string, onHitArea?: Function }} options 括号颜色与热区回调
 */
export function appendHierarchyLink(layer, { points, endpoints = null, rawPoints = null, relation = endpoints, style = null, edge, encoding, selected }, { bracketColor, onHitArea }) {
    if (style === "group-bracket") {
      const bracket = svgElement("polyline", {
        class: "dynamic-tree-link virtual-group-bracket", points, fill: "none",
        stroke: bracketColor, "stroke-width": 1, "pointer-events": "none",
      });
      layer.appendChild(bracket);
      return;
    }
    const segments = rawPoints?.length ? hierarchyTimeSegments(rawPoints, encoding?.uncertain) : [{ points: null, dashed: false }];
    const polylines = segments.map(segment => {
      const polyline = layer.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "polyline");
      polyline.setAttribute("class", "cls-26 dynamic-tree-link");
      polyline.setAttribute("points", segment.points ? segment.points.map(point => point.join(",")).join(" ") : points);
      if (endpoints) {
        polyline.dataset.sourceEntityId = String(endpoints.sourceId);
        polyline.dataset.targetEntityId = String(endpoints.targetId);
      }
      if (segment.dashed) {
        polyline.dataset.timePrecision = encoding.effectivePrecision;
        polyline.style.strokeDasharray = encoding.dash;
      }
      polyline.style.pointerEvents = "none";
      if (selected) {
        polyline.classList.add("is-selected-relation");
        polyline.style.stroke = "#563905";
        polyline.style.strokeWidth = "2.4px";
      }
      layer.appendChild(polyline);
      return polyline;
    });
    if (edge && rawPoints?.length >= 2) onHitArea(polylines, rawPoints.slice(-2), edge, encoding);
}
