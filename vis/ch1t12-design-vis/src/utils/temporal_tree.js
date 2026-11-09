// 时序树（temporal tree）布局：把逐时段的层级截面连成一棵随时间演化的树，再分两步定出纵向位置。
//   第一步 排序：Dobler & Nöllenburg (EuroVis 2024) 的中位数启发式——逐时段按相邻时段中关联节点的位置
//            重排兄弟次序，前后来回扫，取交叉最少的一组；下级始终连成一段（嵌套不破）。
//   第二步 定位：Dobler et al. (PacificVis 2026) 的弯折最小化——次序不动，用线性规划求每条带的纵坐标，
//            使带子上下摆动的加权总量最小；子带须在上级带内，兄弟之间至少留出最小缝。
// 本模块只处理抽象的节点与时段，不涉及绘制；线性规划交给外部求解器（HiGHS），这里只生成模型文本并读回结果。

const EPS = 1e-9;

// root：层级树的根，节点为 { id, children, group }；steps：时段数；
// isActive(node, s)：该机构在第 s 时段是否在任；headOf(node, { active, hasChildren })：本机构自身占的厚度；
// links：跨节点的前后关系（分合、改置），{ source, target, step } 表示 source 在第 step 时段之后接到 target；
// gap：兄弟之间的最小缝；border：子带与上级边缘之间的边（缺省同 gap，加宽可让“被包住”与“并排”分得开）；groupGap：不同分组之间的缝；slack：上级带额外留出的余量（占下级厚度之和的比例），
// 余量是弯折最小化可调的空间（论文中的 ε）；maxSlack 限定每层余量的上限，免得外层带底部空出一大块。
export function buildTemporalTree({ root, steps, isActive, headOf, links = [], gap = 1.4, border = gap, groupGap = 4, slack = 0.18, maxSlack = Infinity }) {
  const ancestors = new Map();
  const nodeById = new Map();
  const walk = (node, chain) => {
    nodeById.set(node.id, node);
    ancestors.set(node.id, new Set(chain));
    for (const child of node.children) walk(child, [...chain, node.id]);
  };
  walk(root, []);
  const stepList = [];
  for (let s = 0; s < steps; s += 1) {
    const nodes = new Map();
    const visit = (node, depth, parent) => {
      const active = Boolean(isActive(node, s));
      const children = node.children.map((child) => visit(child, depth + 1, node.id)).filter(Boolean);
      if (!active && !children.length) return null;
      const head = headOf(node, { active, hasChildren: children.length > 0 });
      nodes.set(node.id, { id: node.id, node, depth, parent, active, head, children: children.map((child) => child.id) });
      return nodes.get(node.id);
    };
    const top = visit(root, 0, null);
    stepList.push({ nodes, root: top ? top.id : null });
  }
  const tt = { steps: stepList, nodeById, ancestors, gap, border, groupGap, slack, maxSlack, edges: [] };
  for (const step of stepList) {
    // 自下而上算厚度：本机构自身 + 各下级 + 缝 + 余量
    const alphaOf = (id) => {
      const rec = step.nodes.get(id);
      if (rec.alpha != null) return rec.alpha;
      if (!rec.children.length) { rec.alpha = rec.head; return rec.alpha; }
      const inner = rec.children.reduce((sum, child) => sum + alphaOf(child), 0);
      rec.alpha = rec.head + inner + minimumGaps(tt, rec, rec.children) + Math.min(slack * inner, maxSlack);
      return rec.alpha;
    };
    if (step.root != null) alphaOf(step.root);
  }
  // 前后关系：同一节点前后两时段都在，连一条；跨节点的分合、改置另连
  for (let s = 0; s + 1 < steps; s += 1) {
    const here = stepList[s].nodes;
    const next = stepList[s + 1].nodes;
    const seen = new Set();
    const list = [];
    const add = (u, v, kind) => {
      const key = `${u}>${v}`;
      if (seen.has(key) || !here.has(u) || !next.has(v)) return;
      seen.add(key);
      list.push({ u, v, kind });
    };
    for (const id of here.keys()) add(id, id, "same");
    for (const link of links) if (link.step === s && link.source !== link.target) add(link.source, link.target, "link");
    tt.edges.push(list);
  }
  return tt;
}

const gapBetween = (tt, a, b) => (tt.nodeById.get(a).group !== tt.nodeById.get(b).group ? tt.groupGap : tt.gap);

function minimumGaps(tt, rec, children) {
  if (!children.length) return 0;
  let total = 2 * tt.border;
  for (let index = 1; index < children.length; index += 1) total += gapBetween(tt, children[index - 1], children[index]);
  return total;
}

// 前后关系所量的位置：有下级的量本机构自身那一层的中线，无下级的量整条带的中线
export const anchorOffset = (rec) => (rec.children.length && rec.head > 0 ? rec.head / 2 : rec.alpha / 2);

// 按当前次序紧凑堆叠（余量放在上级带底部），给排序启发式估计位置用
export function stackStep(tt, s) {
  const step = tt.steps[s];
  const top = new Map();
  const place = (id, y) => {
    const rec = step.nodes.get(id);
    top.set(id, y);
    let cursor = y + rec.head + tt.border;
    rec.children.forEach((child, index) => {
      if (index > 0) cursor += gapBetween(tt, rec.children[index - 1], child);
      place(child, cursor);
      cursor += step.nodes.get(child).alpha;
    });
  };
  if (step.root != null) place(step.root, 0);
  return top;
}

const anchorsOf = (tt, s, top) => {
  const result = new Map();
  for (const [id, y] of top) result.set(id, y + anchorOffset(tt.steps[s].nodes.get(id)));
  return result;
};

const related = (tt, a, b) => a === b || tt.ancestors.get(a).has(b) || tt.ancestors.get(b).has(a);

// 交叉数：相邻两时段之间，两条前后关系的上下次序颠倒即算一次；共用端点或端点互为上下级的不算
export function countCrossings(tt, anchors) {
  let total = 0;
  tt.edges.forEach((list, s) => {
    const a = anchors[s];
    const b = anchors[s + 1];
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const e = list[i];
        const f = list[j];
        if (related(tt, e.u, f.u) || related(tt, e.v, f.v)) continue;
        if ((a.get(e.u) - a.get(f.u)) * (b.get(e.v) - b.get(f.v)) < -EPS) total += 1;
      }
    }
  });
  return total;
}

const median = (values) => {
  const sorted = values.slice().sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

// 中位数启发式。canReorder(parentNode, group)：该上级之下、该分组之内的次序能否调整；
// 分组之间的先后始终不动，只在同组且连续的一段兄弟内重排。返回 { crossings, initial }，次序直接写回各时段的 children。
export function minimizeCrossings(tt, { canReorder = () => true, rounds = 4 } = {}) {
  const S = tt.steps.length;
  const tops = tt.steps.map((_, s) => stackStep(tt, s));
  const anchors = tops.map((top, s) => anchorsOf(tt, s, top));
  const snapshot = () => tt.steps.map((step) => new Map([...step.nodes].map(([id, rec]) => [id, rec.children.slice()])));
  const restore = (orders) => tt.steps.forEach((step, s) => {
    for (const [id, rec] of step.nodes) rec.children = orders[s].get(id).slice();
    tops[s] = stackStep(tt, s);
    anchors[s] = anchorsOf(tt, s, tops[s]);
  });
  const initial = countCrossings(tt, anchors);
  let best = { crossings: initial, orders: snapshot() };
  if (S < 2) return { crossings: initial, initial };
  const inSubtree = (id, root) => id === root || tt.ancestors.get(id).has(root);
  const reorder = (s, ref) => {
    const step = tt.steps[s];
    const edges = ref < s ? tt.edges[ref] : tt.edges[s];
    const keyOf = (child) => {
      const values = [];
      for (const edge of edges) {
        const mine = ref < s ? edge.v : edge.u;
        const other = ref < s ? edge.u : edge.v;
        if (inSubtree(mine, child)) values.push(anchors[ref].get(other));
      }
      return values.length ? median(values) : anchors[s].get(child);
    };
    const queue = step.root != null ? [step.root] : [];
    while (queue.length) {
      const rec = step.nodes.get(queue.shift());
      const children = rec.children;
      let start = 0;
      while (start < children.length) {
        const group = tt.nodeById.get(children[start]).group;
        let end = start + 1;
        while (end < children.length && tt.nodeById.get(children[end]).group === group) end += 1;
        if (end - start > 1 && canReorder(rec.node, group)) {
          const block = children.slice(start, end).map((id, index) => ({ id, index, key: keyOf(id) }));
          block.sort((x, y) => x.key - y.key || x.index - y.index);
          block.forEach((item, offset) => { children[start + offset] = item.id; });
        }
        start = end;
      }
      queue.push(...children);
    }
    tops[s] = stackStep(tt, s);
    anchors[s] = anchorsOf(tt, s, tops[s]);
  };
  for (let round = 0; round < rounds; round += 1) {
    for (let s = 1; s < S; s += 1) reorder(s, s - 1);
    for (let s = S - 2; s >= 0; s -= 1) reorder(s, s + 1);
    const crossings = countCrossings(tt, anchors);
    if (crossings < best.crossings) best = { crossings, orders: snapshot() };
  }
  restore(best.orders);
  return { crossings: best.crossings, initial };
}

// 弯折最小化的线性规划（CPLEX LP 文本）。根节点不固定，随下级增减上下对称伸缩（变量下界 0，绘制时整体平移）。变量 t{s}_{k}：第 s 时段节点 k 的上沿；w{e}：一条前后关系的摆动量。
// weighted 为真时按两端厚度加权（论文 W-OBJ），粗带优先拉直。
export function buildWiggleProgram(tt, { weighted = true } = {}) {
  const index = new Map([...tt.nodeById.keys()].map((id, k) => [id, k]));
  const name = (s, id) => `t${s}_${index.get(id)}`;
  const num = (value) => (Math.abs(value) < 1e-9 ? "0" : value.toFixed(5));
  const rows = [];
  tt.steps.forEach((step, s) => {
    for (const rec of step.nodes.values()) {
      const kids = rec.children.map((id) => step.nodes.get(id));
      if (!kids.length) continue;
      rows.push(`${name(s, kids[0].id)} - ${name(s, rec.id)} >= ${num(rec.head + tt.border)}`);
      for (let k = 1; k < kids.length; k += 1) {
        rows.push(`${name(s, kids[k].id)} - ${name(s, kids[k - 1].id)} >= ${num(kids[k - 1].alpha + gapBetween(tt, kids[k - 1].id, kids[k].id))}`);
      }
      const last = kids.at(-1);
      rows.push(`${name(s, rec.id)} - ${name(s, last.id)} >= ${num(last.alpha + tt.border - rec.alpha)}`);
    }
  });
  const objective = [];
  const wiggles = [];
  tt.edges.forEach((list, s) => {
    for (const edge of list) {
      const u = tt.steps[s].nodes.get(edge.u);
      const v = tt.steps[s + 1].nodes.get(edge.v);
      const w = `w${wiggles.length}`;
      const delta = anchorOffset(u) - anchorOffset(v);
      rows.push(`${w} - ${name(s, edge.u)} + ${name(s + 1, edge.v)} >= ${num(delta)}`);
      rows.push(`${w} + ${name(s, edge.u)} - ${name(s + 1, edge.v)} >= ${num(-delta)}`);
      objective.push(`${num(weighted ? u.alpha + v.alpha : 1)} ${w}`);
      wiggles.push({ s, edge, w });
    }
  });
  const wrap = (terms) => terms.reduce((lines, term) => {
    if (!lines.length || lines.at(-1).length > 200) lines.push(term); else lines[lines.length - 1] += ` + ${term}`;
    return lines;
  }, []).join("\n + ");
  const text = [
    "Minimize",
    ` obj: ${objective.length ? wrap(objective) : "0 " + name(0, tt.steps[0].root)}`,
    "Subject To",
    ...rows.map((row, k) => ` c${k}: ${row}`),
    "End",
  ].join("\n");
  return { text, name, wiggles };
}

// 可伸缩厚度的弯折最小化：上级厚度不再固定为“刚好装下下级”，而是变量（不小于装下下级所需），
// 目标是每条带的上沿、下沿都尽量水平，另对上级多留的厚度计一点代价（spaceCost），免得图被撑大。
// 上级可以预先留出空位接住将要新设的下级，其余带子就不必让位移动——带子因此接近水平。
// 变量 t{s}_{k}、b{s}_{k}：第 s 时段节点 k 的上沿、下沿；u{e}、d{e}：一条前后关系上沿、下沿的摆动量。
export function buildFlexibleProgram(tt, { spaceCost = 1, linkWeight = 0.5 } = {}) {
  const index = new Map([...tt.nodeById.keys()].map((id, k) => [id, k]));
  const top = (s, id) => `t${s}_${index.get(id)}`;
  const bottom = (s, id) => `b${s}_${index.get(id)}`;
  const num = (value) => (Math.abs(value) < 1e-9 ? "0" : value.toFixed(5));
  const rows = [];
  const objective = [];
  tt.steps.forEach((step, s) => {
    for (const rec of step.nodes.values()) {
      const kids = rec.children.map((id) => step.nodes.get(id));
      if (!kids.length) { rows.push(`${bottom(s, rec.id)} - ${top(s, rec.id)} = ${num(rec.alpha)}`); continue; }
      rows.push(`${top(s, kids[0].id)} - ${top(s, rec.id)} >= ${num(rec.head + tt.border)}`);
      for (let k = 1; k < kids.length; k += 1) {
        rows.push(`${top(s, kids[k].id)} - ${bottom(s, kids[k - 1].id)} >= ${num(gapBetween(tt, kids[k - 1].id, kids[k].id))}`);
      }
      rows.push(`${bottom(s, rec.id)} - ${bottom(s, kids.at(-1).id)} >= ${num(tt.border)}`);
      objective.push(`${num(spaceCost)} ${bottom(s, rec.id)}`, `-${num(spaceCost)} ${top(s, rec.id)}`);
    }
  });
  let e = 0;
  tt.edges.forEach((list, s) => {
    for (const edge of list) {
      const weight = edge.kind === "same" ? 1 : linkWeight;
      for (const [side, ref] of [["u", top], ["d", bottom]]) {
        const w = `${side}${e}`;
        rows.push(`${w} - ${ref(s, edge.u)} + ${ref(s + 1, edge.v)} >= 0`);
        rows.push(`${w} + ${ref(s, edge.u)} - ${ref(s + 1, edge.v)} >= 0`);
        objective.push(`${num(weight)} ${w}`);
      }
      e += 1;
    }
  });
  const text = [
    "Minimize",
    ` obj: ${objective.join(" + ").replace(/\+ -/g, "- ").replace(/(.{200}[^ ]*) /g, "$1\n ")}`,
    "Subject To",
    ...rows.map((row, k) => ` c${k}: ${row}`),
    "End",
  ].join("\n");
  return { text, top, bottom };
}

// 解线性规划，返回每一时段各节点的上沿 Map 数组；flexible 时同时把解出的厚度写回各节点的 alpha。
// 求解失败时退回紧凑堆叠。
export function solveWiggles(tt, highs, { flexible = false, ...options } = {}) {
  const program = flexible ? buildFlexibleProgram(tt, options) : buildWiggleProgram(tt, options);
  const result = highs.solve(program.text, { output_flag: false });
  if (result.Status !== "Optimal") {
    return { tops: tt.steps.map((_, s) => stackStep(tt, s)), status: result.Status, wiggle: null };
  }
  const value = (key) => result.Columns[key]?.Primal ?? 0;
  const topName = flexible ? program.top : program.name;
  const tops = tt.steps.map((step, s) => new Map([...step.nodes.keys()].map((id) => [id, value(topName(s, id))])));
  if (flexible) tt.steps.forEach((step, s) => { for (const rec of step.nodes.values()) rec.alpha = value(program.bottom(s, rec.id)) - tops[s].get(rec.id); });
  return { tops, status: result.Status, wiggle: result.ObjectiveValue };
}

// 摆动总量（未加权，与论文同口径），用来对比优化前后
export function totalWiggle(tt, tops) {
  let total = 0;
  tt.edges.forEach((list, s) => {
    for (const edge of list) {
      const u = tt.steps[s].nodes.get(edge.u);
      const v = tt.steps[s + 1].nodes.get(edge.v);
      total += Math.abs(tops[s].get(edge.u) + anchorOffset(u) - tops[s + 1].get(edge.v) - anchorOffset(v));
    }
  });
  return total;
}
