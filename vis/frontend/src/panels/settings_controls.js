/**
 * 左栏“数据筛选与显示设置”面板（同级无变化折叠、虚拟节点显隐、过渡动画等开关）SVG 控件构建与状态同步模块。
 */
import { select } from 'd3';
import { svgElement } from '../design/svg.js';

const SPECS = {
  collapse: { className: 'space-aware-expansion-control', index: 0, layoutX: 'spaceControlX', icon: 'pages', label: '空间展开', compactLabel: '折叠', syncKey: '__syncSpaceAwareExpansionControl' },
  animation: { className: 'hierarchy-animation-control', index: 1, layoutX: 'animationControlX', icon: 'switch', label: '层级动画', compactLabel: '动画', syncKey: '__syncHierarchyAnimationControl' },
  virtual: { className: 'virtual-node-visibility-control', index: 2, layoutX: 'virtualNodeControlX', icon: 'switch', label: '虚拟节点', compactLabel: '虚拟节点', syncKey: '__syncVirtualNodeVisibilityControl' },
};

/** Accessibility and tooltip copy share the same state computation. */
export function settingsControlState(kind, state) {
  const disabled = kind === 'animation' && state.reducedMotion === true;
  const enabled = Boolean(state[kind]) && !disabled;
  if (kind === 'collapse') return { enabled, disabled,
    aria: enabled ? '关闭折叠：不再合并，全部机构照常画出' : '开启折叠：同级当年无变化的机构合成一格',
    title: enabled ? '折叠已开启：同级当年无变化的机构合成一格，点格展开' : '折叠已关闭：全部机构照常画出' };
  if (kind === 'animation') return { enabled, disabled,
    aria: disabled ? '系统已开启减少动态，层级动画不可用' : enabled ? '关闭层级动画，时间切换立即完成' : '开启层级动画，展示机构退出、移动和新增',
    title: disabled ? '系统减少动态已开启：年份切换将直接完成' : enabled ? '层级动画已开启：依次展示退出、平移和新增' : '层级动画已关闭：年份切换直接完成' };
  return { enabled, disabled,
    aria: enabled ? '隐藏虚拟节点，保留真实机构和上下级关系' : '显示虚拟节点',
    title: enabled ? '虚拟节点已显示：包括类别、制度组和下属分组' : '虚拟节点已隐藏：只显示真实机构及其历史上下级关系' };
}

/**
 * 为单个设置开关项组装边框、勾选框与标题文本子元素。
 * @param {SVGGElement} control 单个设置控件根 `<g>`
 * @param {object} spec 控件配置规格
 * @param {object} layout 控件宽高与字号布局参数
 * @returns {object} 内部子图元引用集合
 */
function appendControlParts(control, spec, layout) {
  const part = (tag, name, attrs) => svgElement(tag, { 'data-control-part': name, ...attrs });
  const outline = part('rect', 'outline', { x: 0, y: 0, width: layout.controlWidth, height: layout.settingsHeight, fill: '#563905', stroke: '#563905' });
  control.appendChild(outline);
  if (spec.icon === 'pages') {
    control.appendChild(part('rect', 'back-page', { x: 12, y: 9, width: 11, height: 16, fill: 'none', stroke: '#563905', 'stroke-width': .9 }));
    control.appendChild(part('rect', 'front-page', { x: 18, y: 12, width: 11, height: 16, fill: 'none', stroke: '#563905', 'stroke-width': .9 }));
  } else {
    control.appendChild(part('rect', 'track', { x: 12, y: 11.5, width: 30, height: 13, rx: 6.5, fill: 'none', stroke: '#563905', 'stroke-width': .9 }));
    control.appendChild(part('circle', 'thumb', { cy: 18, r: 4.5, fill: '#563905' }));
  }
  const label = svgElement('text', { class: 'cls-49', x: spec.icon === 'pages' ? 38 : 51, y: 18, 'dominant-baseline': 'central' });
  label.textContent = spec.label; label.style.fontSize = `${layout.settingsFontSize}px`;
  control.append(label, svgElement('title'));
}

/** UI reads flags; state mutations and historical expansion decisions stay in actions.
 * actions.toggle(kind, svg) must apply the existing store transition synchronously.
 */
export function createSettingsControls({ getLayout, getState, geometry, actions }) {
  function bind(svg, kind) {
    const spec = SPECS[kind], layout = getLayout();
    let control = svg.querySelector(`.${spec.className}`);
    if (!control) {
      control = svgElement('g', { class: spec.className, role: 'switch', tabindex: 0 });
      control.style.cursor = 'pointer';
      control.setAttribute('transform', `translate(${layout[spec.layoutX]} ${geometry.y()}) scale(${layout.settingsScale})`);
      appendControlParts(control, spec, layout); svg.appendChild(control);
    }
    if (layout.compact) {
      const width = geometry.width() / layout.settingsScale;
      control.setAttribute('transform', `translate(${geometry.x(spec.index)} ${geometry.y()}) scale(${layout.settingsScale})`);
      for (const node of control.querySelectorAll('[data-control-part]')) {
        if (node.dataset.controlPart === 'outline') node.setAttribute('width', String(width));
        else node.style.display = 'none';
      }
      const label = control.querySelector('text');
      label.textContent = spec.compactLabel; label.setAttribute('x', String(width / 2)); label.setAttribute('text-anchor', 'middle');
    }
    const sync = () => {
      const state = getState(), presentation = settingsControlState(kind, state);
      const { enabled, disabled, aria, title } = presentation;
      const part = name => control.querySelector(`[data-control-part="${name}"]`);
      control.style.display = state.mode === 'hierarchy' ? '' : 'none';
      control.style.cursor = disabled ? 'not-allowed' : 'pointer';
      control.setAttribute('tabindex', disabled ? '-1' : '0');
      control.setAttribute('aria-checked', String(enabled)); control.setAttribute('aria-label', aria);
      if (kind === 'animation') control.setAttribute('aria-disabled', String(disabled));
      part('outline').setAttribute('fill-opacity', enabled ? '0.12' : '0');
      part('outline').setAttribute('stroke-width', enabled ? '1.35' : '0.8');
      const fillPart = part(spec.icon === 'pages' ? 'front-page' : 'track');
      fillPart.setAttribute('fill', enabled ? '#563905' : 'none'); fillPart.setAttribute('fill-opacity', enabled ? '0.16' : '0');
      if (spec.icon !== 'pages') {
        part('thumb').setAttribute('cx', enabled ? '35.5' : '18.5');
        if (kind === 'animation') part('thumb').setAttribute('fill-opacity', disabled ? '0.38' : '1');
      }
      control.querySelector('title').textContent = title;
    };
    const toggle = event => {
      event.preventDefault(); event.stopPropagation();
      if (settingsControlState(kind, getState()).disabled) return;
      actions.toggle(kind, svg); sync();
    };
    select(control).on(`click.${kind}`, toggle).on(`keydown.${kind}`, event => {
      if (event.key === 'Enter' || event.key === ' ') toggle(event);
    }).on(`mouseenter.${kind}`, () => {
      if (!settingsControlState(kind, getState()).disabled) control.querySelector('[data-control-part="outline"]')?.setAttribute('stroke-width', '1.35');
    }).on(`mouseleave.${kind}`, sync);
    svg[spec.syncKey] = sync; sync();
  }
  return {
    bindSpaceAwareExpansionControl: svg => bind(svg, 'collapse'),
    bindHierarchyAnimationControl: svg => bind(svg, 'animation'),
    bindVirtualNodeVisibilityControl: svg => bind(svg, 'virtual'),
  };
}
