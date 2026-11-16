import * as d3 from "d3";
import { select } from "d3";
import { svgElement, DESIGN_TOKENS, CATEGORY_NAMES, categoryGlyphBounds } from "../design/tokens.js";
import { canvasSlot } from "../design/canvas_shell.js";
import { svgLocalBounds, svgBoundsInDesign } from "../stage/svg_geometry.js";
import { stackCategoryLabel } from "../text/labels.js";
import { computed, nextTick } from "vue";
import { hierarchyMonthOptions, hierarchyMonthEvents } from "../domain/hierarchy_queries.js";
import { compareStageOptions, momentText } from "../domain/transition_model.js";
import { LEFT_PANEL_FONT } from "./left_panel.js";

/**
 * 画布顶栏视图切换标签（层级视图 / 编制视图 / 沿革视图）状态呈现与事件绑定模块。
 */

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

/**
 * 左栏顶层机构分类导航面板排版与选中交互绑定模块。
 */

/**
 * 采集 SVG 内全部分类导航项并完成标签竖排初始化。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @returns {Array<{ group: Element, category: string, label: Element }>} 分类导航项列表
 */
function categoryItems(svg) {
  return [...svg.querySelectorAll('.shared-category-navigation > .shared-category-item')]
    .map(group => {
      const textElement = group.querySelector('.shared-category-label');
      stackCategoryLabel(textElement);
      return { category: group.dataset.category, textElement, group };
    });
}

/**
 * 按左栏当前宽度、紧凑模式与分列数排布机构分类标题与各分类图标按钮坐标。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {object} layout 左栏偏移、紧凑态与列数参数
 */
export function arrangeCategoryPanel(svg, { shift, compact, extra, folded, compactOffsets, columns }) {
  if (svg.dataset.leftPanelArranged) return;
  svg.dataset.leftPanelArranged = "1";
  const heading = canvasSlot(svg, 'category-heading');
  const point = { x: DESIGN_TOKENS.category.headingX, y: DESIGN_TOKENS.category.headingY };
  heading?.setAttribute('transform', `translate(${point.x} ${point.y + shift + compactOffsets.heading})${compact ? ` scale(${DESIGN_TOKENS.category.headingScale})` : ""}`);
  const rule = canvasSlot(svg, 'category-rule');
  rule?.setAttribute('y1', DESIGN_TOKENS.category.ruleY + shift + compactOffsets.heading);
  rule?.setAttribute('y2', DESIGN_TOKENS.category.ruleY + shift + compactOffsets.heading);
  const pitch = (columns.right + extra - columns.left) / CATEGORY_NAMES.length;
  for (const { group, category } of categoryItems(svg)) {
    const outline = [...group.children].find((child) => child.tagName.toLowerCase() === "polygon");
    const box = compact ? categoryGlyphBounds(category) : null;
    const center = box ? box.x + box.width / 2 : 0;
    const dx = box ? columns.left + pitch * (CATEGORY_NAMES.indexOf(category) + 0.5) - center : 0;
    group.setAttribute("transform", box
      ? `translate(${dx} ${shift + compactOffsets.buttons}) translate(${center} ${box.y}) scale(${Math.min(DESIGN_TOKENS.category.buttonScale, (pitch - 4) / box.width)}) translate(${-center} ${-box.y})`
      : `translate(0 ${shift})`);
    group.style.display = folded ? "none" : "";
  }
}

/**
 * 绑定机构分类按钮的激活态印章高亮、点击与键盘切换事件。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {{ selectedCategory: string, interactive: boolean, onSelect: (category: string) => void }} options 当前分类与选择回调
 */
export function bindCategoryControls(svg, {selectedCategory, interactive, onSelect}) {
  const items = categoryItems(svg);
  const selectionTemplate = items
    .map(({ group }) => [...group.children].find(
      (child) => child.tagName.toLowerCase() === "g"
        && (
          child.classList.contains("shared-category-selection")
        )
    ))
    .find(Boolean)?.cloneNode(true);

  for (const { group } of items) {
    [...group.children]
      .filter((child) => child.tagName.toLowerCase() === "g"
        && (
          child.classList.contains("shared-category-selection")
        ))
      .forEach((child) => child.remove());
  }

  const selectedItem = items.find(
    ({ category }) => category === selectedCategory
  );
  const selectedOutline = selectedItem
    ? [...selectedItem.group.children].find((child) => child.tagName.toLowerCase() === "polygon")
    : null;
  if (selectionTemplate && selectedItem && selectedOutline) {
    const selectionPolygon = selectionTemplate.querySelector("polygon");
    selectionPolygon?.setAttribute("points", selectedOutline.getAttribute("points") || "");
    selectedItem.group.insertBefore(selectionTemplate, selectedItem.group.firstChild);
  }

  d3.select(svg)
    .selectAll('.shared-category-label')
    .each(function () {
      const text = this.parentElement?.dataset.category;
      if (CATEGORY_NAMES.includes(text)
        && !this.closest(".detail-panel-group, .left-panel-summary, .dynamic-tree-viewport")) {
        const category = text;
        const group = this.parentElement;
        const categoryInteractive = interactive;
        if (!categoryInteractive) {
          this.style.cursor = "default";
          d3.select(this).on("click.category", null);
          if (group?.tagName.toLowerCase() === "g") {
            group.style.cursor = "default";
            group.style.pointerEvents = "none";
            d3.select(group).on("click.category", null);
          }
          return;
        }
        const activate = event => { event.stopPropagation(); onSelect(category); };
        this.style.cursor = "pointer";
        d3.select(this).on("click.category", activate);
        if (group?.tagName.toLowerCase() === "g") {
          group.style.cursor = "pointer";
          group.style.pointerEvents = "bounding-box";
          d3.select(group).on("click.category", activate);
        }
      }
    });

}

/**
 * 左栏“数据筛选与显示设置”面板（同级无变化折叠、虚拟节点显隐、过渡动画等开关）SVG 控件构建与状态同步模块。
 */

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

/** Picker contents, positioning and focus; navigation actions remain in temporal navigation. */
export function createTimePickers({monthPicker,comparePicker,compareYearInput,getData,getHost,
  getYear,getStages,getMoment,stagesFor,stageContaining,yearMin,yearMax}) {
  const monthOptions = computed(() => monthPicker.value
    ? hierarchyMonthOptions(getData(), monthPicker.value.year) : []);
  const monthEventOptions = computed(() => monthPicker.value?.month
    ? hierarchyMonthEvents(getData(), monthPicker.value.year, monthPicker.value.month, monthPicker.value.leap) : []);

  const compareYear = computed(() => {
    const year = Number(String(compareYearInput.value).trim());
    return Number.isInteger(year) && year >= yearMin && year <= yearMax ? year : null;
  });
  const compareOptions = computed(() => {
    const year = compareYear.value;
    if (year == null || comparePicker.value == null) return [];
    return compareStageOptions(year, stagesFor(year));
  });
  const compareCurrentText = computed(() => {
    if (comparePicker.value == null) return "";
    const year = getYear();
    if (year == null) return "";
    const stages = getStages();
    if (!stages.length) return `${year}年`; // 无年内变化：年初即年末
    const moment = getMoment();
    const stage = moment == null ? null : stageContaining(stages, moment);
    return momentText(year, moment, stage?.label);
  });

  function openHierarchyMonthPicker(anchorElement) {
    const year = getYear();
    const host = getHost()?.getBoundingClientRect();
    const box = anchorElement?.getBoundingClientRect();
    if (year == null || !host || !box) return;
    closeComparePicker();
    monthPicker.value = {
      year, month: null, leap: false,
      left: Math.max(8, Math.min(host.width - 220, box.left - host.left)),
      top: box.bottom - host.top + 6,
    };
    nextTick(() => getHost()?.querySelector('.month-picker button')?.focus());
  }

  function openComparePicker(anchorElement) {
    monthPicker.value = null;
    const host = getHost()?.getBoundingClientRect();
    const box = anchorElement?.getBoundingClientRect();
    if (!host || !box) return;
    const year = getYear();
    if (!compareYearInput.value && year != null) compareYearInput.value = String(Math.min(yearMax, year + 1));
    comparePicker.value = {
      left: Math.max(8, Math.min(host.width - 220, box.left - host.left)),
      top: box.bottom - host.top + 6,
    };
    nextTick(() => {
      const input = getHost()?.querySelector(".compare-picker input");
      input?.focus();
      input?.select();
    });
  }

  function closeComparePicker() {
    comparePicker.value = null;
  }

  function dismissCanvasPickers(event) {
    if (comparePicker.value && !event.target?.closest?.(".intra-year-compare")) closeComparePicker();
    if (monthPicker.value && !event.target?.closest?.(".hierarchy-month-picker")) monthPicker.value = null;
  }
  return {monthOptions,monthEventOptions,compareYear,compareOptions,compareCurrentText,
    openHierarchyMonthPicker,openComparePicker,closeComparePicker,dismissCanvasPickers};
}

/**
 * 画布顶部中央所选公元年份与宋代庙号年号主标题 SVG 绘制模块。
 */

/**
 * 在主 SVG 顶栏绘制当前所选年份大字标题与年内阶段副标题。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {{ yearLabel: string, stageLabel?: string, layout: object }} options 年份文本、阶段文本与顶栏布局参数
 */
export function drawSelectedYearHeader(svg, { yearLabel, stageLabel, layout }) {
  svg.querySelector(".hierarchy-year-marker")?.remove();
  const yearMarker = svgElement("g", { class: "hierarchy-year-marker" });
  // 原稿标题基线为 94.2，42.86px 字号的可见字框中轴约为 78；
  // 使用固定中轴和与原稿文字一致的 central 基线，避免年号贴到上端。
  const headerCenterY = 78;
  const yearText = svgElement("text", {
    class: "selected-year-heading",
    x: 960,
    y: headerCenterY,
    "text-anchor": "middle",
    "dominant-baseline": "central",
  });
  yearText.style.writingMode = "horizontal-tb";
  yearText.style.textOrientation = "mixed";
  yearText.style.fontSize = "32px";
  yearText.style.fontFamily = LEFT_PANEL_FONT;
  yearText.style.fill = "#563905";
  yearText.textContent = yearLabel;
  if (stageLabel) {
    // 月日继承时间标题的字体、字号和颜色，作为同一行完整纪年居中显示。
    const stageSpan = svgElement("tspan");
    stageSpan.textContent = ` · ${stageLabel}`;
    yearText.appendChild(stageSpan);
  }
  yearMarker.appendChild(yearText);
  svg.appendChild(yearMarker);
  // 以实际字框和右侧控件界定标题空间，长月日整体等比例缩小，不能压住品牌标题。
  {
    const brand = canvasSlot(svg, 'dynasty');
    const controls = svg.querySelector('.space-aware-expansion-control');
    const brandBox = svgBoundsInDesign(brand, svg);
    const controlBox = svgBoundsInDesign(controls, svg);
    const left = brandBox ? (brandBox.x + brandBox.width) + 32 : 690;
    const right = controlBox ? controlBox.x - 20 : 1385;
    if (layout.compact) {
      // 时间以整个画板的水平中点为中心；比较按钮仍跟在时间右侧。
      const compactLeft = brandBox ? (brandBox.x + brandBox.width) + 28 : 420;
      const viewBox = svg.viewBox.baseVal;
      const centerX = viewBox.x + viewBox.width / 2;
      yearText.setAttribute("text-anchor", "middle");
      yearText.setAttribute("x", String(centerX));
      yearText.setAttribute("y", String(layout.centerY));
      yearText.style.fontSize = "24px";
      const maxWidth = Math.max(1, Math.min(330, 2 * (centerX - compactLeft), 2 * (layout.undoX - 16 - centerX)));
      const width = svgLocalBounds(yearText)?.width || 0;
      if (width > maxWidth) yearText.style.fontSize = `${24 * maxWidth / width}px`;
    } else {
      const availableWidth = Math.max(1, right - left);
      const textWidth = svgLocalBounds(yearText)?.width || 0;
      yearText.setAttribute('x', String((left + right) / 2));
      if (textWidth > availableWidth) yearText.style.fontSize = `${32 * availableWidth / textWidth}px`;
    }
  }
}

/**
 * 画布右上角全局浏览状态撤回按钮 SVG 渲染与交互绑定模块。
 */

/**
 * 根据顶栏常规/紧凑布局及历史栈可撤回状态创建或更新撤回按钮。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {{ layout: object, available: boolean, onUndo: () => void }} options 布局参数、是否可撤回及点击回调
 */
export function renderUndoControl(svg, { layout, available, onUndo }) {
  const compact = layout.compact;
  const x = compact ? layout.undoX : 1828;
  const y = compact ? layout.viewRowY : 75;
  const width = compact ? 56 : 39;
  const height = compact ? layout.viewHeight : 36;
  let control = svg.querySelector(".global-undo-control");
  if (!control) {
    control = svgElement("g", { class: "global-undo-control", role: "button" });
    control.appendChild(svgElement("title"));
    control.appendChild(svgElement("rect", { class: "global-undo-surface", rx: 0, fill: "#563905", "fill-opacity": 0, stroke: "none" }));
    control.appendChild(svgElement("path", {
      class: "global-undo-icon", d: "M7 4 L3 8 L7 12 M3 8 H10 A5 5 0 0 1 10 18 H7",
      fill: "none", stroke: "currentColor", "stroke-width": 1.35,
      "stroke-linecap": "round", "stroke-linejoin": "round", "pointer-events": "none",
    }));
    const label = svgElement("text", { class: "global-undo-label", "pointer-events": "none" });
    label.style.fontFamily = "FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif";
    label.style.fontSize = "12px";
    label.style.fontWeight = "400";
    label.textContent = "撤回";
    control.appendChild(label);
  }
  control.setAttribute("transform", `translate(${x} ${y})`);
  const active = available();
  const surface = control.querySelector(".global-undo-surface");
  surface.setAttribute("width", String(width));
  surface.setAttribute("height", String(height));
  const icon = control.querySelector(".global-undo-icon");
  icon.setAttribute("transform", `translate(${compact ? 3 : 10} ${(height - 22) / 2})`);
  const label = control.querySelector("text");
  label.setAttribute("x", "25");
  label.setAttribute("y", String(height / 2 + 4));
  label.style.display = compact ? "" : "none";
  label.style.fill = "currentColor";
  control.querySelector("title").textContent = active ? "撤回上一步界面操作" : "暂无可撤回的界面操作";
  control.setAttribute("tabindex", active ? "0" : "-1");
  control.setAttribute("aria-label", "撤回上一步界面操作");
  control.setAttribute("aria-disabled", String(!active));
  control.style.cursor = active ? "pointer" : "default";
  const paint = highlighted => {
    control.style.color = active ? (highlighted ? "#563905" : "#918069") : "#b7aa91";
    // 与相邻视图标签一致；无历史时仍反馈悬停，但保持禁用文字与点击保护。
    surface.setAttribute("fill-opacity", highlighted ? "0.1" : "0");
  };
  control.style.pointerEvents = "all";
  surface.setAttribute("pointer-events", "all");
  paint(control.matches(":hover") || control.contains(svg.ownerDocument.activeElement));
  const activate = event => {
    event.preventDefault(); event.stopPropagation();
    if (available()) onUndo();
  };
  select(control)
    .on("click.global-undo", activate)
    .on("keydown.global-undo", event => { if (event.key === "Enter" || event.key === " ") activate(event); })
    .on("mouseenter.global-undo focusin.global-undo", () => paint(true))
    .on("mouseleave.global-undo focusout.global-undo", () => paint(false));
  svg.appendChild(control);
}
