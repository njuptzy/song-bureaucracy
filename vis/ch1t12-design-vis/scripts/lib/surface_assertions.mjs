/** Browser-side measurements only: tests never feed geometry back into application state. */
export function measureSurface() {
  const root = document.querySelector('svg.live-design-svg');
  const artboard = document.querySelector('.design-stage-artboard');
  const toRect = node => {
    if (!node) return null;
    const b = node.getBoundingClientRect();
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  };
  const artboardBox = toRect(artboard), scale = artboardBox?.width / 1920;
  const normalize = box => box && scale > 0 ? {
    x: (box.x - artboardBox.x) / scale, y: (box.y - artboardBox.y) / scale,
    width: box.width / scale, height: box.height / scale,
  } : null;
  const visible = node => {
    if (!node.getClientRects().length) return false;
    for (let current = node; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    }
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  };
  const legacyNames = new Set(['编码信息', '重大事件', '朝代', '年份']);
  const legacy = [...(root?.querySelectorAll('text') || [])]
    .filter(node => legacyNames.has(node.textContent.replace(/\s/g, '')))
    .map(node => ({ text: node.textContent.replace(/\s/g, ''), visible: visible(node),
      box: normalize(toRect(node)), transform: node.getAttribute('transform') }));
  const rects = Object.fromEntries(Object.entries({
    svg: root, detail: document.querySelector('.detail-panel-body'),
    search: document.querySelector('.entity-search-input'),
    timeline: document.querySelector('.timeline-range-brush .overlay'),
  }).map(([key, node]) => [key, normalize(toRect(node))]));
  const matrix = root?.getScreenCTM();
  return { scale, artboard: artboardBox, rects, legacy,
    rootMatrix: matrix && { a: matrix.a, d: matrix.d, e: matrix.e, f: matrix.f },
    detailText: document.querySelector('.detail-panel-content')?.textContent || '',
    nodeCount: document.querySelectorAll('.dynamic-tree-node').length,
    errors: [...document.querySelectorAll('.template-message')].map(node => node.textContent),
  };
}

export function surfaceFailures(sample) {
  const failures = [];
  if (!(sample.scale > 0 && sample.nodeCount > 0)) failures.push('舞台或机构布局为空');
  if (sample.errors.length) failures.push(`页面错误：${sample.errors.join('；')}`);
  const visibleLegacy = sample.legacy.filter(row => row.visible && row.box?.y >= 890);
  if (visibleLegacy.length) failures.push(`旧图例仍显示：${visibleLegacy.map(row => row.text).join('、')}`);
  if (!sample.detailText.trim()) failures.push('选中机构没有详情正文');
  for (const [key, box] of Object.entries(sample.rects)) {
    if (!box || ![box.x, box.y, box.width, box.height].every(Number.isFinite)
        || box.width <= 0 || box.height <= 0) failures.push(`${key} 没有有效尺寸`);
    else if (box.x < -1 || box.y < -1 || box.x + box.width > 1921 || box.y + box.height > 1081) failures.push(`${key} 超出设计画板`);
  }
  const { detail, timeline } = sample.rects;
  if (detail && timeline && detail.y + detail.height > timeline.y && detail.x + detail.width > timeline.x + 1) {
    failures.push('详情正文侵入时间轴区域');
  }
  return failures;
}

export function surfaceDifference(reference, candidate, tolerance = 1.2) {
  const differences = [];
  for (const key of ['svg', 'detail', 'search', 'timeline']) {
    const a = reference.rects[key], b = candidate.rects[key];
    if (!a || !b) { differences.push(`${key} 缺少矩形`); continue; }
    for (const field of ['x', 'y', 'width', 'height']) {
      if (Math.abs(a[field] - b[field]) > tolerance) differences.push(`${key}.${field}: ${a[field]} → ${b[field]}`);
    }
  }
  return differences;
}
