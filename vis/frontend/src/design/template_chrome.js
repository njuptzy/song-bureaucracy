/** Permanent shell geometry. Named slots replace artwork text/bounds searches. */
import { canvasSlot, canvasSlots } from './canvas_shell.js';

/**
 * 在紧凑顶栏模式下重排项目主标题与朝代副标题的对齐基线与横向位置。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {{ layout: object, frameLeft: number }} options 顶栏布局配置与主内容区左边界
 */
export function compactTemplateHeader(svg, { layout, frameLeft }) {
  if (!layout.compact || svg.dataset.compactHeader) return;
  const title = canvasSlot(svg, 'project-title'), dynasty = canvasSlot(svg, 'dynasty');
  // Both aliases use the authored hierarchy baseline, shared by every view.
  dynasty?.setAttribute('transform', 'translate(573.56 94.2)');
  const brandTransform = `translate(${frameLeft} ${layout.centerY}) scale(0.72) translate(-184.7 -78)`;
  for (const name of ['project-title', 'dynasty', 'dynasty-rule', 'dynasty-previous', 'dynasty-next']) {
    const node = canvasSlot(svg, name);
    if (node) node.setAttribute('transform', `${brandTransform} ${node.getAttribute('transform') || ''}`.trim());
  }
  const rule = canvasSlot(svg, 'header-rule');
  rule?.setAttribute('y1', layout.ruleY); rule?.setAttribute('y2', layout.ruleY);
  svg.dataset.compactHeader = '1';
}

/**
 * 按主视图左右边界伸缩底部时间轴上下装饰横线。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {{ frameLeft: number, frameRight: number }} bounds 时间轴左右设计坐标
 */
export function arrangeTemplateTimeline(svg, { frameLeft, frameRight }) {
  for (const line of canvasSlots(svg, 'timeline-rule-')) {
    line.setAttribute('x1', frameLeft); line.setAttribute('x2', frameRight);
  }
}

/**
 * 根据右侧栏开合后的右边界与紧凑模式纵向偏移平移时间轴工具图标组。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {{ drop: number, frameRight: number }} position 纵向偏移与右边界坐标
 */
export function moveTemplateTimelineIcons(svg, { drop, frameRight }) {
  const dx = frameRight - 1813.32;
  for (const group of canvasSlots(svg, 'timeline-tool-')) {
    group.setAttribute('transform', `translate(${dx} ${drop})`);
  }
}
