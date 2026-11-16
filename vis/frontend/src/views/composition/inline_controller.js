/**
 * @file 层级视图内嵌编制详情卡片控制器模块。
 * 负责维护展开机构卡片的横向滚动偏移，协调内嵌编制几何计算、裁剪视口生成、滚动交互绑定与官职书脊渲染。
 * 所有历史模型与选中状态均经命名只读端口读取，不直接持有或修改业务实体状态。
 */
import * as d3 from 'd3';
import { layoutInlineComposition, INLINE_COMPOSITION, INLINE_TITLE_POLYGON_BOUNDS } from '../../layout/inline_composition.js';
import { bindInlineScroll } from './inline_scroll.js';
import { renderInlineStaff } from './inline_staff.js';

/**
 * 创建层级视图内嵌编制卡片控制器实例；仅维护卡片滚动偏移，其余历史数据与选中状态通过只读端口读取。
 *
 * @param {object} options - 控制器依赖配置
 * @param {object} options.model - 编制模型，提供机构可显示编制列表与当步变化官职集合
 * @param {Function} options.getData - 读取完整数据集的回调
 * @param {Function} options.getIndex - 读取实体索引表的回调
 * @param {Function} options.getSnapshot - 读取当前时间截面快照的回调
 * @param {Function} options.getSelection - 读取展开卡片、选中官职及跳转高亮状态的回调
 * @param {object} options.presentation - 节点标题排版、行变化标记与卡片装饰呈现接口
 * @param {object} options.actions - 宿主交互动作集合（如收起卡片、选中官职）
 * @returns {object} 内嵌编制几何查询、详情卡片渲染方法及滚动偏移读写访问器
 */
export function createInlineCompositionController({ model, getData, getIndex, getSnapshot,
  getSelection, presentation, actions }) {
  let scrollOffset = 0;
  /**
   * 计算指定机构在内嵌编制面板中的几何布局参数（面板宽度、内容总宽、最大滚动量与书脊横坐标）。
   *
   * @param {number} entityId - 目标机构实体编号
   * @returns {object} 内嵌编制面板与官职书脊的几何布局结果
   */
  function inlineCompositionGeometry(entityId) {
    return layoutInlineComposition({ entityId, staff: model.displayStaffFor(entityId),
      changedOfficials: model.stepCompositionOfficials(entityId), ...getSelection(), scrollOffset });
  }
  /**
   * 克隆设计稿模板并在层级树图层中就地渲染展开的机构编制详情卡片。
   *
   * @param {SVGSVGElement} svg - 根 SVG 画布元素（用于挂载裁剪路径定义）
   * @param {SVGGElement} layer - 层级树动态内容图层
   * @param {SVGGElement|null} templateGroup - 设计稿内嵌详情卡片模板组
   * @param {object|null} layout - 机构节点在设计坐标系中的锚点布局位置
   * @param {object|null} entity - 机构实体对象
   * @param {object|null} [nodeData=null] - 层级树节点附加数据（如虚影标识）
   * @returns {void}
   */
  function renderInlineDetailCard(svg, layer, templateGroup, layout, entity, nodeData = null) {

    if (!templateGroup || !layout || !entity) return;
    const card = templateGroup.cloneNode(true);
    card.classList.add("inline-design-detail", "dynamic-tree-node");
    card.dataset.entityId = String(entity.id);
    card.dataset.layoutId = String(entity.id);
    if (getSelection().reparentChildId === entity.id) card.classList.add("hierarchy-drop-preview");
    card.setAttribute("transform", `translate(${layout.x - 763.56} ${layout.y - 196.11})`);

    const titleLabel = card.querySelector('[data-glyph-part="institution-label"]');
    presentation.fitNodeLabel(titleLabel, entity.title, INLINE_TITLE_POLYGON_BOUNDS);

    const geometry = inlineCompositionGeometry(entity.id);
    const officialGroups = [...card.children].filter(
      (element) => element.tagName.toLowerCase() === "g" && element.querySelector('[data-glyph-part="staff-label"]')
    );
    const officialTemplate = card.querySelector('[data-glyph-part="staff-template"]');
    const pageGroup = card.querySelector('[data-glyph-part="duty-group"]');
    const pageTemplate = pageGroup?.cloneNode(true);
    officialGroups.forEach((group) => group.remove());
    pageGroup?.remove();

    // 设计稿中的七栏摘要在机构详情页重复信息且挤压核心编制视图，整体移除。
    const directoryLabel = card.querySelector('[data-glyph-part="directory-label"]');
    directoryLabel?.parentElement?.remove();

    const panelRect = card.querySelector('[data-glyph-part="inline-panel"]');
    if (panelRect) {
      panelRect.setAttribute("y", String(INLINE_COMPOSITION.panelY));
      panelRect.setAttribute("height", String(INLINE_COMPOSITION.panelHeight));
      panelRect.setAttribute("width", String(geometry.panelRight - INLINE_COMPOSITION.panelX));
    }
    const panelBorder = card.querySelector('[data-glyph-part="inline-panel-border"]');
    if (panelBorder) {
      panelBorder.setAttribute("x1", String(geometry.panelRight + 2.42));
      panelBorder.setAttribute("x2", String(geometry.panelRight + 2.42));
      panelBorder.setAttribute("y1", String(INLINE_COMPOSITION.panelY));
      panelBorder.setAttribute("y2", String(INLINE_COMPOSITION.panelY + INLINE_COMPOSITION.panelHeight));
    }
    const panelTrack = card.querySelector('[data-glyph-part="panel-track"]');
    const panelProgress = card.querySelector('[data-glyph-part="panel-progress"]');
    const panelWidth = geometry.panelWidth;

    const clipId = `inline-composition-clip-${String(nodeData?.id ?? entity.id).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    const clipPath = document.createElementNS("http://www.w3.org/2000/svg", "clipPath");
    clipPath.id = clipId;
    clipPath.setAttribute("clipPathUnits", "userSpaceOnUse");
    const clipRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    clipRect.setAttribute("x", String(INLINE_COMPOSITION.panelX));
    clipRect.setAttribute("y", String(INLINE_COMPOSITION.panelY));
    clipRect.setAttribute("width", String(panelWidth));
    clipRect.setAttribute("height", String(INLINE_COMPOSITION.panelHeight));
    clipPath.appendChild(clipRect);
    svg.querySelector("defs")?.appendChild(clipPath);
    const compositionViewport = document.createElementNS("http://www.w3.org/2000/svg", "g");
    compositionViewport.classList.add("inline-composition-scroll-viewport");
    compositionViewport.setAttribute("clip-path", `url(#${clipId})`);
    const compositionContent = document.createElementNS("http://www.w3.org/2000/svg", "g");
    compositionContent.classList.add("inline-composition-scroll-content");
    compositionViewport.appendChild(compositionContent);

    bindInlineScroll({ card, geometry, panelRect, panelTrack, panelProgress,
      compositionContent, compositionViewport,
      onScroll: offset => { if (entity.id === getSelection().expandedDetailId) scrollOffset = offset; },
    });
    renderInlineStaff({ compositionContent, officialTemplate, pageTemplate,
      geometry, entity, entities: getIndex().entityMap, data: getData(), snapshot: getSnapshot(),
      selection: getSelection(), presentation, actions });
    card.appendChild(compositionViewport);

    card.setAttribute("aria-label", `${entity.title}：点击官职翻开详情书页，点击机构书脊收起`);
    d3.select(card)
      .on("click.inline-detail", (event) => event.stopPropagation())
      .on("dblclick.inline-detail", (event) => event.stopPropagation());
    if (titleLabel?.parentElement) {
      titleLabel.parentElement.style.cursor = "zoom-out";
      if (!nodeData?.isGhost) {
        titleLabel.parentElement.setAttribute("tabindex", "0");
        presentation.appendRowChanges(titleLabel.parentElement, INLINE_TITLE_POLYGON_BOUNDS, { id: entity.id, title: entity.title });
      }
      d3.select(titleLabel.parentElement).on("click.inline-detail-close", (event) => {
        event.preventDefault();
        event.stopPropagation();
        actions.closeCard(entity.id);
      });
    }
    presentation.decorateCard(card, titleLabel, entity, nodeData);
    layer.appendChild(card);
  }
  return { inlineCompositionGeometry, renderInlineDetailCard,
    get scrollOffset() { return scrollOffset; }, set scrollOffset(value) { scrollOffset = value; } };
}
