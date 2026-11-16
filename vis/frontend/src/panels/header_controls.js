/**
 * 画布顶栏视图切换标签（层级视图 / 编制视图 / 沿革视图）状态呈现与事件绑定模块。
 */
import { select } from 'd3';
import { svgElement } from '../design/svg.js';
import { canvasSlot } from '../design/canvas_shell.js';
import { svgLocalBounds } from '../stage/svg_geometry.js';

/**
 * 计算单个顶栏视图标签在当前选中实体类型与视图状态下的激活态、返回态及禁用提示文案。
 * @param {'hierarchy'|'composition'|'evolution'} mode 标签对应的视图标识
 * @param {object} state 当前视图模式、沿革激活态与选中实体信息
 * @returns {object} 标签视觉状态、ARIA 属性与悬停提示描述
 */
export function viewTabPresentation(mode, state) {
  const returning = mode === 'hierarchy' && state.mode === 'evolution';
  const active = state.institutionEvolutionActive ? mode === 'evolution' : mode === state.mode;
  const officialBlocked = mode === 'evolution' && !active && state.officialSelected === true;
  const canActivate = !state.locked && !officialBlocked && (mode === 'evolution' ? !active : mode === 'hierarchy'
    ? ['composition', 'evolution'].includes(state.mode) || state.institutionEvolutionActive : state.mode === 'hierarchy');
  return {
    active, canActivate, disabled: officialBlocked,
    label: mode === 'hierarchy' ? (returning ? `返回层级（${state.returnYear}年）` : '层级视图') : mode === 'composition' ? '编制视图' : '演变视图',
    aria: mode === 'evolution' ? (active ? '当前为演变视图' : officialBlocked ? '官职独立演变页已移除，请在详情和编制视图中查看' : '查看选中机构的沿革')
      : mode === 'composition' ? (state.compositionTitle ? `进入${state.compositionTitle}的编制视图` : '编制视图：进入当前选中机构的编制')
      : returning ? `返回层级（${state.returnYear}年）` : state.evolutionTip || '层级视图',
  };
}

/** Header knows view labels/actions, never selection or history mutation details. */
export function createHeaderControls({ getLayout, getState, actions, measureLabel = svgLocalBounds }) {
  const setText = (element, text) => { if (element) element.textContent = String(text ?? ''); };
  function ensureEvolutionViewControl(svg) {
    const layout = getLayout(), state = getState(), info = viewTabPresentation('evolution', state);
    let control = svg.querySelector('.evolution-view-control');
    if (!control) {
      control = svgElement('g', { class: 'evolution-view-control' });
      const surface = svgElement('rect', { x: layout.evolutionViewX, y: layout.viewRowY, width: layout.viewWidth,
        height: layout.viewHeight, rx: 2.7, fill: '#a5a68d', 'fill-opacity': 0, stroke: '#563905', 'stroke-width': .78, 'stroke-opacity': .42 });
      const label = canvasSlot(svg, 'view-hierarchy-label')?.cloneNode(true) || svgElement('text', { class: 'cls-49' });
      // A cloned glyph is no longer the hierarchy slot or its registered control.
      label.removeAttribute('data-slot'); label.removeAttribute('data-view-mode');
      label.setAttribute('text-anchor', 'middle');
      if (layout.viewFontSize) label.style.fontSize = `${layout.viewFontSize}px`;
      setText(label, '演变视图'); control.append(surface, label); svg.appendChild(control);
    }
    if (state.locked) { control.style.display = 'none'; return; }
    control.style.display = '';
    const surface = control.querySelector('rect'), label = control.querySelector('text');
    surface.setAttribute('x', String(layout.evolutionViewX));
    label.setAttribute('transform', `translate(${layout.evolutionViewLabelX} ${layout.viewLabelY})`);
    surface.setAttribute('fill-opacity', info.active ? '0.30' : '0');
    surface.setAttribute('stroke-opacity', info.active ? '0.8' : '0.42');
    label.style.fontWeight = '400';
    label.style.opacity = info.disabled ? '0.45' : '';
    if (layout.compact) {
      surface.setAttribute('height', String(layout.viewHeight)); surface.setAttribute('y', String(layout.viewRowY)); surface.setAttribute('stroke-opacity', '0');
      label.style.fill = state.institutionEvolutionActive ? '#fbf8f1' : '#918069';
      surface.setAttribute('fill', state.institutionEvolutionActive ? '#563905' : '#a5a68d');
      if (state.institutionEvolutionActive) surface.setAttribute('fill-opacity', '0.86');
    }
    control.setAttribute('role', 'button'); control.setAttribute('tabindex', info.active || info.disabled ? '-1' : '0');
    if (info.disabled) control.setAttribute('aria-disabled', 'true');
    else control.removeAttribute('aria-disabled');
    control.setAttribute('aria-label', info.aria); control.style.cursor = info.active || info.disabled ? 'default' : 'pointer';
    const activate = event => { event.preventDefault(); event.stopPropagation(); if (!info.active) actions.activateView('evolution'); };
    select(control).on('click.evolution-view', info.active ? null : activate).on('keydown.evolution-view', info.active ? null : event => {
      if (event.key === 'Enter' || event.key === ' ') activate(event);
    });
  }

  function styleCompactViewTabs(svg) {
    const layout = getLayout(), state = getState();
    if (!layout.compact) return;
    for (const mode of ['hierarchy', 'composition']) {
      const rect = canvasSlot(svg, `view-${mode}-tab`); if (!rect) continue;
      const active = mode === state.mode && !state.institutionEvolutionActive;
      for (const [key,value] of Object.entries({ x: layout[`${mode}ViewX`], y: layout.viewRowY, width: layout.viewWidth, height: layout.viewHeight, rx: 0, ry: 0 })) rect.setAttribute(key,value);
      rect.style.fill = active ? '#563905' : 'transparent'; rect.style.fillOpacity = active ? '0.86' : '0'; rect.style.stroke = 'none';
    }
    svg.querySelector('.compact-view-tab-dividers')?.remove();
    const dividers = svgElement('g', { class: 'compact-view-tab-dividers', 'pointer-events': 'none' });
    for (const x of [layout.hierarchyViewX,layout.compositionViewX]) dividers.appendChild(svgElement('line', { x1: x, x2: x, y1: 27, y2: 45, stroke: '#563905', 'stroke-opacity': .3, 'stroke-width': .8 }));
    svg.appendChild(dividers); svg.querySelector('.evolution-view-control rect')?.setAttribute('rx',0);
  }

  function bindViewLabels(svg) {
    svg.querySelectorAll('.view-mode-hit-area').forEach(node => node.remove());
    const layout = getLayout(), state = getState();
    for (const mode of ['hierarchy','composition']) {
      const label = canvasSlot(svg, `view-${mode}-label`); if (!label) continue;
      const info = viewTabPresentation(mode,state);
      label.setAttribute('text-anchor','middle'); label.setAttribute('transform',`translate(${layout[`${mode}ViewLabelX`]} ${layout.viewLabelY})`);
      if (layout.compact) { label.style.fontSize=`${layout.viewFontSize}px`; label.style.fill=info.active?'#fbf8f1':'#918069'; }
      if (mode === 'hierarchy') setText(label,info.label);
      label.style.cursor=info.canActivate?'pointer':'default'; label.style.fontWeight='400'; label.setAttribute('aria-label',info.aria);
      const activate = event => { event.stopPropagation(); if(info.canActivate) actions.activateView(mode); };
      select(label).on('click.view-mode',info.canActivate?activate:null);
      const bounds=measureLabel(label);
      if (info.canActivate && bounds && label.parentNode) {
        const hit=svgElement('rect',{class:'view-mode-hit-area',x:bounds.x-12,y:bounds.y-8,width:bounds.width+24,height:bounds.height+16,fill:'transparent','pointer-events':'all'});
        hit.style.cursor='pointer'; const transform=label.getAttribute('transform'); if(transform)hit.setAttribute('transform',transform);
        if(mode==='hierarchy' && state.evolutionTip){const title=svgElement('title');title.textContent=state.evolutionTip;hit.appendChild(title);}
        label.parentNode.insertBefore(hit,label);select(hit).on('click.view-mode',activate);
      }
    }
  }

  function bindCompactViewTabHover(svg) {
    svg.querySelector('.compact-view-tab-hover')?.remove(); svg.querySelectorAll('.compact-view-tab-shade').forEach(n=>n.remove());
    const layout=getLayout(),state=getState(); if(!layout.compact)return;
    const layer=svgElement('g',{class:'compact-view-tab-hover'});
    for(const mode of ['evolution','hierarchy','composition']) {
      const label=mode==='evolution'?svg.querySelector('.evolution-view-control text'):canvasSlot(svg,`view-${mode}-label`);
      const info=viewTabPresentation(mode,state);if(!label||info.active||!info.canActivate)continue;
      const shade=svgElement('rect',{class:'compact-view-tab-shade',x:layout[`${mode}ViewX`],y:layout.viewRowY,width:layout.viewWidth,height:layout.viewHeight,fill:'#563905','fill-opacity':0,'pointer-events':'none'});
      const sensor=svgElement('rect',{x:layout[`${mode}ViewX`],y:layout.viewRowY,width:layout.viewWidth,height:layout.viewHeight,fill:'transparent',cursor:'pointer'});
      const restingFill=label.style.fill;
      sensor.addEventListener('mouseenter',()=>{shade.setAttribute('fill-opacity','0.1');label.style.fill='#563905';});
      sensor.addEventListener('mouseleave',()=>{shade.setAttribute('fill-opacity','0');label.style.fill=restingFill;});
      sensor.addEventListener('click',event=>{event.stopPropagation();actions.activateView(mode);});
      label.parentNode?.insertBefore(shade,label);layer.appendChild(sensor);
    }
    svg.appendChild(layer);
  }

  return { ensureEvolutionViewControl, styleCompactViewTabs, bindViewLabels, bindCompactViewTabHover };
}
