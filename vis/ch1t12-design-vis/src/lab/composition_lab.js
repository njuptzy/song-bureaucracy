import './composition_lab.css';
import { filterSongData } from '../utils/song_scope.js';
import { buildYearSnapshot, hierarchyEdgesWithoutCollectives } from '../utils/snapshot.js';
import { governanceSeatEntityIds, hierarchyEdgesWithoutSeats } from '../utils/governance_seats.js';
import { buildHierarchyEdgeIndex } from '../utils/hierarchy_layout.js';
import { buildCompositionModel } from '../utils/composition_model.js';
import { TREEMAP_ALGORITHMS, buildQuotaTree, layoutQuotaTreemap, treemapMetrics } from '../utils/composition_treemap.js';

// 与正式编制画板的内容区同比例（约 1334 × 776）。
const WIDTH = 640, HEIGHT = 372;
const $ = (id) => document.getElementById(id);
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

let data = null, entityMap = new Map(), collectiveIds = new Set(), seatIds = new Set();

function snapshotIndex(year) {
  const snapshot = buildYearSnapshot(data, year);
  const edges = hierarchyEdgesWithoutSeats(hierarchyEdgesWithoutCollectives(snapshot.hierarchyEdges, [...collectiveIds]), seatIds);
  const index = buildHierarchyEdgeIndex(edges);
  return { snapshot, index };
}

function findFocus(title, index) {
  const candidates = data.entities.filter((entity) => entity.type === '机构' && entity.title === title.trim());
  return candidates.find((entity) => (index.childrenFor(entity.id) || []).length) || candidates[0] || null;
}

const fmt = (value, digits = 2) => (Number.isFinite(value) ? value.toFixed(digits) : '—');
const pct = (value) => `${Math.round(value * 100)}%`;

function cellTitle(d) {
  const leaf = d.data;
  const lines = [`${leaf.ownerTitle}${leaf.kind === 'staff' && leaf.name === '本司员额' ? ' · 本司员额' : ''}`];
  lines.push(`面积按 ${Math.round(leaf.value * 10) / 10} 人计${leaf.missingCount ? `（其中 ${leaf.missingCount} 条员额未载，按占位值计）` : ''}`);
  for (const item of leaf.staffItems || []) lines.push(`${item.title}${item.quota || '（员额未载）'}`);
  return lines.join('\n');
}

function renderSvg(root) {
  const parts = [];
  const node = (d) => {
    const w = d.x1 - d.x0, h = d.y1 - d.y0;
    if (d.data.kind === 'staff') {
      const cls = `cell${d.data.missingCount ? ' is-missing' : ''}${d.data.approx ? ' is-approx' : ''}`;
      let label = '';
      // 焦点自身的直属编制没有外框，格内写出“某某本司”。
      const quota = `${d.depth === 1 ? `${d.data.ownerTitle}本司 ` : ''}${Math.round(d.data.value)}人${d.data.missingCount ? '?' : ''}`;
      if (w >= quota.length * 6 + 4 && h >= 24) {
        label = `<text class="quota" x="${d.x0 + w / 2}" y="${d.y0 + h / 2 + 5}" text-anchor="middle" dominant-baseline="central" font-size="9">${escape(quota)}</text>`;
      }
      return `<g data-id="${d.data.ownerId}"><rect class="${cls}" x="${d.x0}" y="${d.y0}" width="${Math.max(0, w)}" height="${Math.max(0, h)}"><title>${escape(cellTitle(d))}</title></rect>${label}</g>`;
    }
    const children = (d.children || []).map(node).join('');
    if (d.depth === 0) return children;
    const chars = Math.floor((w - 5) / 9.5);
    const name = chars >= 1 ? (d.data.name.length > chars ? `${d.data.name.slice(0, Math.max(1, chars - 1))}…` : d.data.name) : '';
    // 名称压在框内左上角，不另占标题带，保证面积只由员额决定。
    const title = name && h >= 12 ? `<text class="frame-name" x="${d.x0 + 2.5}" y="${d.y0 + 9.5}" font-size="9.5">${escape(name)}</text>` : '';
    return `<g data-id="${d.data.id}"><rect class="frame depth-${Math.min(d.depth, 5)}" x="${d.x0}" y="${d.y0}" width="${Math.max(0, w)}" height="${Math.max(0, h)}"><title>${escape(`${d.data.name}：共 ${Math.round(d.value)} 人`)}</title></rect>${children}${title}</g>`;
  };
  return `<svg viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img"><defs><pattern id="hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="4" height="4" fill="#f3eee4"/><line x1="0" y1="0" x2="0" y2="4" stroke="#cfc3ad" stroke-width="1.2"/></pattern></defs>${node(root)}</svg>`;
}

function render() {
  if (!data) return;
  const year = Math.max(960, Math.min(1279, Number($('year').value) || 1050));
  const { snapshot, index } = snapshotIndex(year);
  const focus = findFocus($('focus').value, index);
  if (!focus) { $('status').textContent = `找不到机构“${$('focus').value}”`; $('grid').replaceChildren(); return; }
  const titleOf = (id) => entityMap.get(id)?.title || `#${id}`;
  const model = buildCompositionModel({
    focusId: focus.id,
    entityMap,
    childrenFor: (id) => index.childrenFor(id),
    staffFor: (id) => snapshot.staffEdges.filter((edge) => edge.org === id),
    titleOf,
  });
  const tree = buildQuotaTree(model, { missing: $('missing').value });
  if (!tree || !tree.children.length) { $('status').textContent = `${focus.title} 在 ${year} 年没有下级与编制`; $('grid').replaceChildren(); return; }
  let institutions = 0, records = 0, missingRecords = 0, noStaff = 0, knownPeople = 0, totalPeople = 0;
  const count = (n) => {
    if (n.kind === 'institution') institutions += 1;
    if (n.kind === 'staff') {
      totalPeople += n.value;
      if (n.name === '编制未载') noStaff += 1;
      else { records += n.staffItems.length; missingRecords += n.missingCount; knownPeople += n.value - n.missingCount * tree.placeholder; }
    }
    (n.children || []).forEach(count);
  };
  count(tree);
  $('status').textContent = `${focus.title} · ${year} 年：${institutions} 个机构；编制记录 ${records} 条，其中员额未载 ${missingRecords} 条；${noStaff} 个机构无编制记录。已载员额 ${Math.round(knownPeople)} 人，占图中面积 ${pct(knownPeople / (totalPeople || 1))}（未载按 ${fmt(tree.placeholder, 0)} 人计）`;
  $('grid').innerHTML = TREEMAP_ALGORITHMS.map((algorithm) => {
    const root = layoutQuotaTreemap(tree, algorithm.key, { width: WIDTH, height: HEIGHT, titleBand: 0, gap: 1, outer: 0.5 });
    const m = treemapMetrics(root);
    return `<article class="lab-card" data-algorithm="${algorithm.key}"><h2>${escape(algorithm.label)}</h2><p>${escape(algorithm.note)}</p>${renderSvg(root)}
      <div class="lab-metrics"><span><b>平均长宽比</b>${fmt(m.meanAspect)}</span><span><b>最差</b>${fmt(m.worstAspect, 1)}</span><span><b>面积误差</b>${pct(m.areaError)}</span><span><b>阅读顺序与原序一致</b>${pct(m.orderPreserved)}</span><span><b>格子能写字</b>${pct(m.labelFit)}</span><span><b>小到看不见</b>${m.invisible} 格</span></div></article>`;
  }).join('');
  try { localStorage.setItem('composition-lab', JSON.stringify({ focus: $('focus').value, year, missing: $('missing').value })); } catch {}
}

function bindHover() {
  const grid = $('grid');
  let current = null;
  const set = (id) => {
    if (id === current) return;
    grid.querySelectorAll('.is-hover').forEach((el) => el.classList.remove('is-hover'));
    current = id;
    grid.classList.toggle('has-hover', id != null);
    if (id != null) grid.querySelectorAll(`[data-id="${CSS.escape(id)}"]`).forEach((el) => el.classList.add('is-hover'));
  };
  grid.addEventListener('pointerover', (event) => set(event.target.closest('[data-id]')?.dataset.id ?? null));
  grid.addEventListener('pointerleave', () => set(null));
}

async function main() {
  try {
    const saved = JSON.parse(localStorage.getItem('composition-lab') || 'null');
    if (saved) { $('focus').value = saved.focus; $('year').value = saved.year; $('missing').value = saved.missing; }
  } catch {}
  const response = await fetch('/data/song-bureaucracy-core.json', { cache: 'no-store' });
  data = filterSongData(await response.json());
  entityMap = new Map(data.entities.map((entity) => [entity.id, entity]));
  collectiveIds = new Set(data.collectiveEntityIds || []);
  seatIds = governanceSeatEntityIds(data.timepoints);
  const titles = [...new Set(data.entities.filter((entity) => entity.type === '机构').map((entity) => entity.title))];
  $('focus-options').innerHTML = titles.map((title) => `<option value="${escape(title)}"></option>`).join('');
  for (const id of ['focus', 'year', 'missing']) $(id).addEventListener('change', render);
  document.querySelectorAll('.lab-presets button').forEach((button) => button.addEventListener('click', () => {
    $('focus').value = button.dataset.focus; $('year').value = button.dataset.year; render();
  }));
  bindHover();
  render();
}

main().catch((error) => { $('status').textContent = `数据读取失败：${error.message}`; });
