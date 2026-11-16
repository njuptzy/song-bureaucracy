/**
 * 浏览器端公开 DOM、真实输入事件与持久化导航状态的视觉/交互验收场景矩阵定义。
 */
// Browser scenarios use public DOM, real input events and persisted navigation state.
// Each scenario starts in a fresh context. No application internals or write APIs are called.
const STATE_KEY = 'song-bureaucracy:canvas-state:v1';
const DEFAULT_STATE = {
  viewMode: 'hierarchy', selectedRange: [1080, 1080], timelineSelectionActive: true,
  selectedId: null, observedId: null, compositionFocusId: null, selectedCategory: '中央机构',
  rowCollapseEnabled: true, showVirtualNodes: true, intraYearMoment: null,
  timelineVisibility: { evolution: true, affiliation: true, staff: true, duty: true, undated: false },
  hierarchyExpansion: {
    expandedHierarchyPath: [], collapsedHierarchyIds: [], expandedInstitutionGroupIds: [],
    expandedSubordinateGroupIds: [], lastExpandedHierarchyId: null,
    lastExpandedInstitutionGroupId: null, lastExpandedSubordinateGroupId: null,
    expandedDetailId: null, inlineDetailOfficialId: null,
  },
};

/**
 * 构造浏览器上下文初始化所需的 `localStorage` 键值字典。
 * @param {object} [state={}] 覆盖默认画布状态的字段子集
 * @returns {Record<string, string>} 可写入 `localStorage` 的序列化键值映射
 */
export function initialStorage(state = {}) {
  return {
    [STATE_KEY]: JSON.stringify({ version: 1, state: { ...DEFAULT_STATE, ...state } }),
    'song-left-column-extra-v2': '-80',
    'song-left-section-sizes-v1': JSON.stringify({ category: 0, filter: 0, detail: null }),
    'song-source-sidebar-collapsed-v1': 'true',
    'song-source-sidebar-width-v1': '307.89',
    'song-timeline-pane-layout-v1': JSON.stringify({
      sidebar: 507, undated: 218.49, ai: 216, correction: 300, lanes: null, sidebarCollapsed: false,
    }),
    'song-timeline-pending-dismissed': '[]',
  };
}

async function readState(page) {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null')?.state, STATE_KEY);
}

async function assertState(ctx, expected) {
  await ctx.page.waitForFunction(({ key, fields }) => {
    const state = JSON.parse(localStorage.getItem(key) || 'null')?.state;
    return state && Object.entries(fields).every(([name, value]) =>
      JSON.stringify(state[name]) === JSON.stringify(value));
  }, { key: STATE_KEY, fields: expected });
  const state = await readState(ctx.page);
  for (const [name, value] of Object.entries(expected)) {
    ctx.check(JSON.stringify(state[name]) === JSON.stringify(value), `状态 ${name} 应为 ${JSON.stringify(value)}`);
  }
}

async function assertHierarchy(ctx, year = null) {
  const { page, check } = ctx;
  await page.locator('svg.live-design-svg').waitFor({ state: 'visible' });
  check(await page.locator('.dynamic-tree-node').count() > 0, '层级图应有节点');
  check(await page.locator('.template-message').count() === 0, '层级图不应有加载错误');
  await assertState(ctx, { viewMode: 'hierarchy', ...(year == null ? {} : { selectedRange: [year, year] }) });
  if (year != null) {
    const labels = await page.locator('.timeline-range-handle:visible').allTextContents();
    check(labels.some(text => text.includes(`${year}年`)), `时间轴应显示 ${year} 年`);
  }
}

async function typeSearch(ctx, text) {
  const input = ctx.page.locator('.entity-search-input');
  await ctx.click(input);
  await input.press('ControlOrMeta+A');
  await input.press('Backspace');
  await input.pressSequentially(text, { delay: 25 });
  await ctx.page.locator('#entity-search-options [role="option"]').first().waitFor({ state: 'visible' });
  ctx.check(await input.getAttribute('aria-expanded') === 'true', '搜索结果应展开');
  return input;
}

async function selectEntity(ctx, entity, keyboard = false) {
  const { page, check } = ctx;
  const input = await typeSearch(ctx, entity.title);
  const rows = page.locator('#entity-search-options [role="option"]');
  const index = await rows.evaluateAll((nodes, target) => nodes.findIndex(node =>
    node.firstElementChild?.textContent === target.title
    && node.lastElementChild?.textContent.includes(target.type)), entity);
  check(index >= 0, `搜索结果中应有 ${entity.type}「${entity.title}」`);
  if (keyboard) {
    for (let i = 0; i < index; i += 1) await input.press('ArrowDown');
    await input.press('Enter');
  } else {
    await ctx.click(rows.nth(index));
  }
  await ctx.settle(page);
  await assertState(ctx, { selectedId: entity.id });
  check(await page.locator('.entity-search-input').getAttribute('aria-expanded') === 'false', '选中后搜索结果应关闭');
}

function institutionState(entity, selected = true, year = 1080) {
  const category = entity.category || '中央机构';
  const group = entity.institution_group || entity.central_group || `其他${category}`;
  const groupId = `institution-group:${category}:${group}`;
  return {
    selectedId: selected ? entity.id : null, selectedCategory: category, selectedRange: [year, year],
    hierarchyExpansion: { ...DEFAULT_STATE.hierarchyExpansion,
      expandedHierarchyPath: [entity.id], expandedInstitutionGroupIds: [groupId],
      lastExpandedHierarchyId: entity.id, lastExpandedInstitutionGroupId: groupId },
  };
}

async function selectInstitutionNode(ctx, entity) {
  const node = ctx.page.locator(`.dynamic-tree-node[data-entity-id="${entity.id}"]:visible`).first();
  await node.waitFor({ state: 'visible' });
  const hit = node.locator('.dynamic-tree-node-hit-area').first();
  await ctx.click(await hit.count() ? hit : node);
  await ctx.settle(ctx.page);
  await assertState(ctx, { selectedId: entity.id });
  ctx.check(await ctx.page.locator(`.dynamic-tree-node[data-entity-id="${entity.id}"][aria-pressed="true"]`).count() > 0,
    `层级图应已选中「${entity.title}」`);
}

async function assertSearchOpen(ctx) {
  const input = ctx.page.locator('.entity-search-input');
  ctx.check(await input.evaluate(node => document.activeElement === node), '截图前搜索框必须保持输入焦点');
  ctx.check(await input.getAttribute('aria-expanded') === 'true', '截图前搜索结果必须仍展开');
  ctx.check(await ctx.page.locator('.entity-search-results').isVisible(), '截图前搜索结果容器必须可见');
  ctx.check(await ctx.page.locator('#entity-search-options [role="option"]:visible').count() > 0,
    '截图前必须有可见搜索候选');
}

async function expandInstitutionGroups(ctx) {
  const ids = await ctx.page.locator('.dynamic-tree-node[data-virtual-role="institution-group"]')
    .evaluateAll(nodes => nodes.map(node => node.dataset.layoutId));
  ctx.check(ids.length > 0, '折叠测试应包含制度组');
  for (const id of ids) {
    const expanded = (await readState(ctx.page)).hierarchyExpansion?.expandedInstitutionGroupIds || [];
    if (expanded.includes(id)) continue;
    // Keyboard activation also reaches groups beyond the horizontal viewport.
    const group = ctx.page.locator('.dynamic-tree-node[data-virtual-role="institution-group"]')
      .filter({ has: ctx.page.locator('text') });
    const index = await group.evaluateAll((nodes, target) => nodes.findIndex(node => node.dataset.layoutId === target), id);
    ctx.check(index >= 0, `制度组 ${id} 应仍存在`);
    await group.nth(index).focus();
    await ctx.page.keyboard.press('Enter');
    await ctx.settle(ctx.page);
  }
  const expanded = (await readState(ctx.page)).hierarchyExpansion?.expandedInstitutionGroupIds || [];
  ctx.check(ids.every(id => expanded.includes(id)), '检查自动折叠前应展开所有手动收起的制度组');
}

async function selectYear(ctx, year) {
  const { page, core } = ctx;
  const yearMin = core.meta?.yearMin ?? 960;
  const yearMax = core.meta?.yearMax ?? 1279;
  const point = await page.locator('.timeline-range-brush .overlay').evaluate((node, domain) => {
    const box = node.getBoundingClientRect();
    return { x: box.left + (domain.year - domain.min) / (domain.max + 1 - domain.min) * box.width,
      y: box.top + box.height * 0.75 };
  }, { year, min: yearMin, max: yearMax });
  await page.mouse.click(point.x, point.y);
  await ctx.settle(page);
  await assertHierarchy(ctx, year);
}

async function setSwitch(ctx, selector, stateKey, desired) {
  const control = ctx.page.locator(selector);
  if (await control.getAttribute('aria-checked') !== String(desired)) await ctx.click(control);
  await ctx.settle(ctx.page);
  ctx.check(await control.getAttribute('aria-checked') === String(desired), `${selector} 开关状态错误`);
  await assertState(ctx, { [stateKey]: desired });
}

async function assertRetiredOfficialFallback(ctx, entity) {
  const { page, check } = ctx;
  await assertHierarchy(ctx, 1080);
  check(await page.locator('.coarse-timeline').count() === 0, '已取消的官职四层沿革页不应挂载');
  check(!(await page.locator('iframe.evolution-frame').isVisible()), '官职不应进入机构沿革 iframe');
  await assertState(ctx, { viewMode: 'hierarchy', selectedId: entity.id });
  check(await page.locator('.evolution-view-control').getAttribute('aria-disabled') === 'true', '选中官职时演变视图按钮应标记禁用');
  check((await page.locator('.detail-panel-group').textContent()).includes(entity.title), '左栏详情标题应保留选中官职');
}

async function verifyRetiredOfficialEntry(ctx) {
  await assertRetiredOfficialFallback(ctx, ctx.entities.official);
  await ctx.click(ctx.page.locator('.evolution-view-control'));
  await ctx.settle(ctx.page);
  await assertRetiredOfficialFallback(ctx, ctx.entities.official);
  ctx.check(
    (await ctx.page.locator('.focus-navigation-status').allTextContents()).some(text => text.includes('官职独立演变页已移除')),
    '点击官职演变入口应提示独立演变页已移除',
  );
}

async function assertInstitutionEvolution(ctx, entity) {
  const { page, check } = ctx;
  const frame = page.locator('iframe.evolution-frame');
  await frame.waitFor({ state: 'visible' });
  check((await frame.getAttribute('src')).includes(`entity=${entity.id}`), '机构沿革 iframe 实体错误');
  const url = new URL(page.url());
  check(url.searchParams.get('view') === 'institution-evolution', '机构沿革 URL 视图应为 institution-evolution');
  check(Number(url.searchParams.get('entity')) === entity.id, '机构沿革 URL 实体错误');
  const chart = page.frameLocator('iframe.evolution-frame').locator('#chart');
  await chart.locator('.band[data-entity-id]').first().waitFor({ state: 'visible' });
  check(await chart.locator('.band[data-entity-id]').count() > 0, '机构沿革应已绘出机构带');
  await assertState(ctx, { viewMode: 'hierarchy', selectedId: entity.id });
}

async function openInstitutionEvolution(ctx, entity) {
  await assertState(ctx, { selectedId: entity.id });
  await ctx.click(ctx.page.locator('.evolution-view-control'));
  await ctx.settle(ctx.page);
  await assertInstitutionEvolution(ctx, entity);
}

export const SCENARIOS = [
  {
    id: 'default', label: '默认中央机构截面（1080）',
    run: async ctx => {
      await assertHierarchy(ctx, 1080);
      await assertState(ctx, { selectedCategory: '中央机构', selectedId: null,
        rowCollapseEnabled: true, showVirtualNodes: true });
      ctx.check(await ctx.page.locator('.hierarchy-animation-control').getAttribute('aria-checked') === 'false', '基线动画应关闭');
    },
  },
  {
    id: 'year-1015', label: '1015 年固定截面', state: { selectedRange: [1015, 1015] },
    run: ctx => assertHierarchy(ctx, 1015),
  },
  {
    id: 'year-click-1080', label: '时间轴实际点击：1015 → 1080', state: { selectedRange: [1015, 1015] },
    run: ctx => selectYear(ctx, 1080),
  },
  {
    id: 'secretariat-selected', label: '直接点击秘书省机构节点',
    state: entities => institutionState(entities.secretariat, false),
    run: async ctx => {
      await selectInstitutionNode(ctx, ctx.entities.secretariat);
    },
  },
  {
    id: 'sansi-selected-1015', label: '直接点击三司后切到 1015 年',
    state: entities => institutionState(entities.sansi, false),
    run: async ctx => {
      await selectInstitutionNode(ctx, ctx.entities.sansi);
      await selectYear(ctx, 1015);
      await assertState(ctx, { selectedId: ctx.entities.sansi.id });
    },
  },
  {
    id: 'collapse-off', label: '关闭同级无变化机构折叠',
    run: async ctx => {
      await expandInstitutionGroups(ctx);
      await setSwitch(ctx, '.space-aware-expansion-control', 'rowCollapseEnabled', false);
      const labels = await ctx.page.locator('.row-run-node').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')));
      const counts = labels.map(label => Number(label?.match(/当年无变化的\s+(\d+)\s+个机构/)?.[1]));
      ctx.check(counts.every(count => Number.isFinite(count)), '每个汇总格都应标明成员数');
      ctx.check(counts.every(count => count <= 1), '制度组展开且关闭折叠后不得仍有多机构合并格');
      ctx.check(await ctx.page.locator('.dynamic-tree-node[data-entity-id]').count() > 0, '关闭折叠后应绘制真实机构');
    },
  },
  {
    id: 'virtual-nodes-off', label: '隐藏虚拟节点',
    run: async ctx => {
      await setSwitch(ctx, '.virtual-node-visibility-control', 'showVirtualNodes', false);
      ctx.check(await ctx.page.locator('.dynamic-tree-node[data-virtual-role]').count() === 0, '隐藏后不应绘制虚拟节点');
      ctx.check(await ctx.page.locator('.dynamic-tree-node[data-entity-id]').count() > 0, '隐藏虚拟节点应保留真实机构');
    },
  },
  {
    id: 'left-column-folded', label: '收起左栏',
    run: async ctx => {
      await ctx.click(ctx.page.locator('.left-column-fold[aria-label="收起左栏"]'));
      await ctx.settle(ctx.page);
      ctx.check(await ctx.page.locator('.left-column-fold').getAttribute('aria-label') === '展开左栏', '左栏应已收起');
      ctx.check(!(await ctx.page.locator('.entity-search-input').isVisible()), '收起左栏后搜索框应不可见');
      ctx.check(await ctx.page.locator('.left-column-resizer').count() === 0, '收起左栏后不应有拖宽把手');
    },
  },
  {
    id: 'left-column-widened', label: '真实拖动加宽左栏',
    run: async ctx => {
      const before = await ctx.page.locator('.entity-search-box').evaluate(node => node.getBoundingClientRect().width);
      const points = await ctx.page.locator('svg.live-design-svg').evaluate(svg => {
        const handle = svg.querySelector('.left-column-resizer');
        const x = Number(handle.getAttribute('x')) + Number(handle.getAttribute('width')) / 2;
        const map = designX => { const p = new DOMPoint(designX, 300).matrixTransform(svg.getScreenCTM()); return { x: p.x, y: p.y }; };
        return { from: map(x), to: map(507.5) };
      });
      await ctx.page.mouse.move(points.from.x, points.from.y);
      await ctx.page.mouse.down();
      await ctx.page.mouse.move(points.to.x, points.to.y, { steps: 12 });
      await ctx.page.mouse.up();
      await ctx.settle(ctx.page);
      const extra = await ctx.page.evaluate(() => Number(localStorage.getItem('song-left-column-extra-v2')));
      ctx.check(Math.abs(extra - 40) <= 1, '拖宽后应持久化约 40 的左栏偏移');
      const after = await ctx.page.locator('.entity-search-box').evaluate(node => node.getBoundingClientRect().width);
      ctx.check(after > before, '拖宽后搜索框应跟随加宽');
    },
  },
  {
    id: 'composition', label: '秘书省编制视图',
    state: entities => institutionState(entities.secretariat),
    run: async ctx => {
      await assertState(ctx, { selectedId: ctx.entities.secretariat.id });
      const tab = ctx.page.locator('svg.live-design-svg text').filter({ hasText: /^编制视图$/ });
      ctx.check(await tab.count() === 1, '编制视图入口应唯一');
      await ctx.click(tab);
      await ctx.settle(ctx.page);
      await assertState(ctx, { viewMode: 'composition', compositionFocusId: ctx.entities.secretariat.id });
      ctx.check(await ctx.page.locator('.dynamic-composition-layer .composition-item').count() > 0, '编制视图应有实体布局');
    },
  },
  { id: 'official-evolution', label: '官职旧缓存与演变入口退役回退层级',
    state: entities => ({ viewMode: 'evolution', selectedId: entities.official.id }), run: verifyRetiredOfficialEntry },
  { id: 'sansi-evolution', label: '三司机构沿革 iframe', state: entities => institutionState(entities.sansi),
    run: ctx => openInstitutionEvolution(ctx, ctx.entities.sansi) },
  { id: 'secretariat-evolution', label: '秘书省机构沿革 iframe', state: entities => institutionState(entities.secretariat),
    run: ctx => openInstitutionEvolution(ctx, ctx.entities.secretariat) },
  {
    id: 'search-results', label: '搜索候选与下拉框',
    run: async ctx => {
      await typeSearch(ctx, ctx.entities.secretariat.title.slice(0, 2));
      ctx.check(await ctx.page.locator('#entity-search-options [role="option"]').count() > 0, '搜索应给出候选');
      await assertState(ctx, { selectedId: null, selectedRange: [1080, 1080] });
    },
    finalCheck: assertSearchOpen,
  },
  {
    id: 'search-pointer-selection', label: '实际指针选择搜索候选（独立检查）',
    run: ctx => selectEntity(ctx, ctx.entities.secretariat),
  },
  {
    id: 'search-keyboard', label: '键盘选择搜索候选',
    run: ctx => selectEntity(ctx, ctx.entities.secretariat, true),
  },
  {
    id: 'navigation-undo', label: '撤回界面开关操作',
    run: async ctx => {
      await setSwitch(ctx, '.space-aware-expansion-control', 'rowCollapseEnabled', false);
      const undo = ctx.page.locator('.global-undo-control');
      ctx.check(await undo.getAttribute('aria-disabled') === 'false', '操作后应可撤回');
      await ctx.click(undo);
      await ctx.settle(ctx.page);
      await assertState(ctx, { rowCollapseEnabled: true });
      ctx.check(await ctx.page.locator('.space-aware-expansion-control').getAttribute('aria-checked') === 'true', '撤回应恢复折叠开关');
    },
  },
  {
    id: 'section-fold', label: '折起数据筛选块',
    run: async ctx => {
      await ctx.click(ctx.page.getByRole('button', { name: '折起数据筛选', exact: true }));
      await ctx.settle(ctx.page);
      ctx.check(await ctx.page.getByRole('button', { name: '展开数据筛选', exact: true }).count() === 1, '筛选块应已折起');
      ctx.check(!(await ctx.page.locator('.entity-search-input').isVisible()), '折起筛选块后搜索框应不可见');
      await assertState(ctx, { selectedRange: [1080, 1080] });
    },
  },
  {
    id: 'keyboard-left-column', label: '键盘收起并恢复左栏',
    run: async ctx => {
      await ctx.page.locator('.left-column-fold').focus();
      await ctx.page.keyboard.press('Enter');
      await ctx.settle(ctx.page);
      ctx.check(await ctx.page.locator('.left-column-fold').getAttribute('aria-label') === '展开左栏', 'Enter 应收起左栏');
      await ctx.page.locator('.left-column-fold').focus();
      await ctx.page.keyboard.press('Space');
      await ctx.settle(ctx.page);
      ctx.check(await ctx.page.locator('.entity-search-input').isVisible(), '空格应恢复左栏');
      await assertHierarchy(ctx, 1080);
    },
  },
  {
    id: 'official-url-reload', label: '官职旧 evolution 深链回退与刷新恢复',
    url: entities => `/?view=evolution&entity=${entities.official.id}`,
    state: entities => ({ selectedId: entities.official.id }),
    run: async ctx => {
      await assertRetiredOfficialFallback(ctx, ctx.entities.official);
      const normalized = new URL(ctx.page.url());
      ctx.check(normalized.searchParams.get('view') === 'hierarchy', '旧官职 evolution URL 应归一为 hierarchy');
      ctx.check(Number(normalized.searchParams.get('entity')) === ctx.entities.official.id, '旧官职 evolution URL 应保留实体参数');
      await ctx.page.reload();
      await ctx.settle(ctx.page);
      await assertRetiredOfficialFallback(ctx, ctx.entities.official);
      ctx.check(new URL(ctx.page.url()).search === normalized.search, '刷新后回退后的层级 URL 应保持');
    },
  },
  {
    id: 'institution-url-reload', label: '机构沿革 URL 刷新恢复',
    state: entities => institutionState(entities.sansi),
    run: async ctx => {
      await openInstitutionEvolution(ctx, ctx.entities.sansi);
      const before = new URL(ctx.page.url()).search;
      await ctx.page.reload();
      await ctx.settle(ctx.page);
      await assertInstitutionEvolution(ctx, ctx.entities.sansi);
      ctx.check(new URL(ctx.page.url()).search === before, '刷新后机构沿革 URL 应保持');
    },
  },
];
