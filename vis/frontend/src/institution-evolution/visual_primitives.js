/**
 * 机构沿革顶部名称阶段标注与存疑区间虚线轮廓图元模块
 * 收拢：root_history_header + possible_outline
 */

const EPS = 1e-7;
const SVG = 'http://www.w3.org/2000/svg';

// ---------------------------------------------------------------------------
// 1. 根机构主带历次改名阶段与顶部关键事件标记（原 root_history_header）
// ---------------------------------------------------------------------------

export function rootNamePhases(data) {
  const meta = data?.meta?.case;
  const start = meta?.start, end = meta?.end;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
  const ids = new Set([...(meta.rootIds || []), ...(meta.rootIdentityIds || [])]);
  const names = new Map((data.orgs || []).filter(org => ids.has(org.id)).map(org => [org.id, org.title]));
  const evidence = (data.meta.scope?.rootIdentityEvidence || []).filter(edge =>
    names.has(edge.source) && names.has(edge.target) && Number.isFinite(edge.moment))
    .sort((a, b) => a.moment - b.moment || a.source - b.source || a.target - b.target);
  if (!evidence.length) return [];
  const groups = [];
  for (const edge of evidence) {
    if (!groups.length || Math.abs(groups.at(-1)[0].moment - edge.moment) > EPS) groups.push([]);
    groups.at(-1).push(edge);
  }
  const transitions = [];
  for (const edges of groups) {
    const sources = new Set(edges.map(edge => edge.source)), targets = new Set(edges.map(edge => edge.target));
    const origins = [...sources].filter(id => !targets.has(id)), successors = [...targets].filter(id => !sources.has(id));
    if (origins.length !== 1 || successors.length !== 1) return [];
    transitions.push({ source: origins[0], target: successors[0], moment: edges[0].moment });
  }
  let current = transitions[0].source, from = start;
  const phases = [];
  const append = to => {
    if (to > from + EPS) phases.push({ from, to, name: names.get(current), sub: '名称沿革' });
    from = to;
  };
  for (const edge of transitions) {
    if (edge.source !== current) return [];
    if (edge.moment >= end) break;
    if (edge.moment > start) append(edge.moment);
    current = edge.target;
  }
  append(end);
  return phases;
}

const EVENT_NAMES = { establish: '设置', restore: '复置', abolish: '废止', rename: '改名',
  reorganize: '改置', merge: '合并', split: '分设', incorporate: '并入',
  affiliation_change: '改隶', staffing_change: '编制变化', duty_transfer: '职责移交' };

export function rootEventMarkers({ phases, notes, start, end, endMoment, endText, configured }) {
  const boundaries = [...phases.map(phase => ({ moment: phase.from, text: phase.name })),
    { moment: endMoment, text: endText, terminal: true }];
  if (configured) return boundaries.map((boundary, index) => ({ ...boundary,
    notes: notes.filter(note => note.moment >= boundary.moment - 0.001
      && note.moment < (boundaries[index + 1]?.moment ?? end) - 0.001),
  }));
  const byMoment = new Map();
  const entry = moment => {
    const key = moment.toFixed(6);
    if (!byMoment.has(key)) byMoment.set(key, { moment, labels: [], notes: [], terminal: false });
    return byMoment.get(key);
  };
  for (const note of notes) {
    if (!Number.isFinite(note.moment) || note.moment < start - EPS || note.moment >= end) continue;
    const item = entry(note.moment);
    item.notes.push(note);
    if (!item.labels.length) item.labels.push(EVENT_NAMES[note.event?.type] || '机构变化');
  }
  return [...byMoment.values()].sort((a, b) => a.moment - b.moment)
    .map(({ labels, ...item }) => ({ ...item, text: [...new Set(labels)].join(' · ') }));
}

// ---------------------------------------------------------------------------
// 2. 存续不确定区间（possible / bounded）局部虚线轮廓裁剪（原 possible_outline）
// ---------------------------------------------------------------------------

export function cornerDashArray(lengths) {
  const runs = [];
  for (const length of lengths) {
    if (!(length > 0)) continue;
    if (length < 7) {
      if (runs.length) runs[runs.length - 1] += length;
      else runs.push(length);
      continue;
    }
    const count = Math.max(1, Math.round(length / 7));
    const dash = (length - count * 3) / count;
    if (runs.length) runs[runs.length - 1] += dash / 2;
    else runs.push(dash / 2);
    for (let i = 0; i < count; i++) runs.push(3, i === count - 1 ? dash / 2 : dash);
  }
  return runs.length ? [...runs, 0].join(' ') : '4 3';
}

export function contourEdgeLengths(shape) {
  if (shape.tagName === 'rect') {
    if (Number(shape.getAttribute('rx')) || Number(shape.getAttribute('ry'))) return [];
    const w = Number(shape.getAttribute('width')), h = Number(shape.getAttribute('height'));
    return w > 0 && h > 0 ? [w, h, w, h] : [];
  }
  const d = shape.getAttribute('d') || '';
  if (!/^\s*M[\s\S]*Z\s*$/.test(d) || /[a-df-zA-DF-Z]/.test(d.replace(/[MLHVZ]/g, ''))) return [];
  const tokens = d.match(/[MLHVZ]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g) || [];
  let at = 0, current, first;
  const lengths = [];
  while (at < tokens.length) {
    const command = tokens[at++];
    if (command === 'Z') {
      if (!current || !first || at !== tokens.length) return [];
      lengths.push(Math.hypot(current[0] - first[0], current[1] - first[1]));
      break;
    }
    const n = command === 'M' || command === 'L' ? 2 : command === 'H' || command === 'V' ? 1 : 0;
    if (!n || (command === 'M' && first)) return [];
    const values = tokens.slice(at, at + n).map(Number); at += n;
    if (values.length !== n || !values.every(Number.isFinite)) return [];
    const next = n === 2 ? values : current && (command === 'H' ? [values[0], current[1]] : [current[0], values[0]]);
    if (!next) return [];
    if (current) lengths.push(Math.hypot(next[0] - current[0], next[1] - current[1]));
    else first = next;
    current = next;
  }
  return lengths;
}

function stylePossibleContour(shape, source = shape) {
  const opacity = Number(source.ownerDocument.defaultView?.getComputedStyle(source).fillOpacity
    || source.getAttribute('fill-opacity') || 1);
  shape.setAttribute('class', `${shape.getAttribute('class') || ''} possible-outline`.trim());
  shape.style.setProperty('stroke-dasharray', cornerDashArray(contourEdgeLengths(source)));
  shape.style.setProperty('stroke-dashoffset', '0');
  shape.style.setProperty('fill-opacity', String(opacity * 89 / 255));
}

export function possibleOutlineRanges(existence, interval, box, x) {
  const left = box.x - 2, right = box.x + box.width + 2;
  const spans = existence.filter(part => part.state === 'possible')
    .filter(part => !interval || (part.start < interval.end && part.end > interval.start))
    .map(part => [
      interval && part.start <= interval.start ? left : Math.max(left, x(part.start)),
      interval && part.end >= interval.end ? right : Math.min(right, x(part.end)),
    ]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  const dashed = [];
  for (const span of spans) {
    const last = dashed.at(-1);
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else dashed.push([...span]);
  }
  const solid = [];
  let cursor = left;
  for (const [a, b] of dashed) {
    if (a > cursor) solid.push([cursor, a]);
    cursor = b;
  }
  if (cursor < right) solid.push([cursor, right]);
  return { dashed, solid };
}

export function applyPossibleOutline(surface, existence, interval, x, defs, prefix) {
  if (!existence?.some(part => part.state === 'possible')) return;
  const shapes = ['rect', 'path'].includes(surface.tagName)
    ? [surface] : [...surface.children].filter(node => ['rect', 'path'].includes(node.tagName));
  for (const [index, shape] of shapes.entries()) {
    let box;
    try { box = shape.getBBox(); } catch { continue; }
    if (!box || !box.width || !box.height) continue;
    const { dashed, solid } = possibleOutlineRanges(existence, interval, box, x);
    if (!dashed.length) continue;
    if (!solid.length) {
      stylePossibleContour(shape);
      continue;
    }
    const clone = shape.cloneNode(false);
    clone.removeAttribute('id');
    clone.__data__ = shape.__data__;
    stylePossibleContour(clone, shape);
    const originalClip = shape.getAttribute('clip-path');
    for (const [kind, node, ranges] of [['solid', shape, solid], ['dashed', clone, dashed]]) {
      const id = `${prefix}-${index}-${kind}`;
      const clip = shape.ownerDocument.createElementNS(SVG, 'clipPath');
      clip.setAttribute('id', id);
      clip.setAttribute('clipPathUnits', 'userSpaceOnUse');
      for (const [a, b] of ranges) {
        const rect = shape.ownerDocument.createElementNS(SVG, 'rect');
        for (const [key, value] of Object.entries({ x: a, y: box.y - 2, width: b - a, height: box.height + 4 })) rect.setAttribute(key, value);
        if (originalClip) rect.setAttribute('clip-path', originalClip);
        clip.appendChild(rect);
      }
      defs.appendChild(clip);
      node.setAttribute('clip-path', `url(#${id})`);
    }
    shape.parentNode.insertBefore(clone, shape.nextSibling);
  }
}
