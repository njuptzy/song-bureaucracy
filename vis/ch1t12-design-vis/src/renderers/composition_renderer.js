const NS = "http://www.w3.org/2000/svg";

function element(parent, name, attrs = {}, text = null) {
  const node = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text != null) node.textContent = text;
  parent.appendChild(node);
  return node;
}

function horizontalText(parent, x, y, text, size = 14) {
  const node = element(parent, "text", { x, y, fill: "#563905" }, text);
  // SVG 原稿有竖排文字规则，此处显式覆盖而不改变其他视图。
  node.style.cssText = `writing-mode:horizontal-tb;text-orientation:mixed;font-size:${size}px;font-family:FZQINGKBYSS-M--GB1-0,FZQingKeBenYueSongS,serif;pointer-events:none`;
  return node;
}

function selectable(node, id, label, onSelect) {
  node.setAttribute("tabindex", "0");
  node.setAttribute("role", "button");
  node.setAttribute("aria-label", label);
  node.style.cursor = "pointer";
  const activate = (event) => { event.stopPropagation(); onSelect(id); };
  node.addEventListener("click", activate);
  node.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault(); activate(event);
    }
  });
}

// 用实际字体测量；放不下整行则不显示，不改变格子、不缩成难以阅读的小字。
function labelLeaf(group, leaf) {
  const { x, y, width, height } = leaf.rect;
  if (width < 16 || height < 24) return;
  const heading = `${leaf.title} · ${leaf.value}人${leaf.partial ? "（仅已知）" : ""}`;
  const title = horizontalText(group, x + 5, y + 19, heading, 15);
  if (title.getComputedTextLength() > width - 10) {
    title.textContent = leaf.title;
    if (title.getComputedTextLength() > width - 10) { title.remove(); return; }
  }
  const capacity = Math.floor((height - 27) / 19);
  if (capacity < 1 || !leaf.staffText) return;
  const measure = horizontalText(group, x + 5, y + 38, "", 13);
  const lines = [];
  let line = "";
  for (const char of Array.from(leaf.staffText)) {
    measure.textContent = line + char;
    if (measure.getComputedTextLength() > width - 10) {
      if (!line) { measure.remove(); return; }
      lines.push(line); line = char;
    } else line += char;
  }
  if (line) lines.push(line);
  measure.remove();
  // 编制文字整段放不下时只保留机构名；完整内容在 title 和详情中。
  if (lines.length > capacity) return;
  lines.forEach((text, i) => horizontalText(group, x + 5, y + 38 + i * 19, text, 13));
}

export function renderProportionalComposition(svg, layout, { bounds, focusTitle, onSelect }) {
  const layer = element(svg, "g", { class: "dynamic-composition-layer" });
  horizontalText(layer, bounds.x, bounds.y + 21,
    `${focusTitle} · 已知员额 ${layout.total} 人 · 面积严格按员额比例，未定量记录不计入`, 15);
  if (!layout.total) horizontalText(layer, layout.rect.x + 16, layout.rect.y + 35,
    "暂无可定量的员额记录", 18);
  const owners = new Map(layout.institutions.map((item) => [item.id, item]));
  for (const leaf of layout.leaves) {
    const path = [];
    const seen = new Set();
    let owner = owners.get(leaf.id);
    while (owner && !seen.has(owner.id)) {
      seen.add(owner.id); path.unshift(owner.title); owner = owners.get(owner.parentId);
    }
    const label = `${path.join(" / ") || leaf.title}：直属已知员额${leaf.value}人${leaf.partial ? "；另有未定量记录" : ""}。${leaf.staffText}`;
    const group = element(layer, "g", { class: "composition-item", "data-entity-id": leaf.id });
    selectable(group, leaf.id, label, onSelect);
    element(group, "title", {}, label);
    element(group, "rect", { ...leaf.rect, fill: "transparent", stroke: "#8a7658", "stroke-width": 0.6 });
    labelLeaf(group, leaf);
  }
  // 边界覆盖绘制，不占布局面积。框线从深到浅，让父机构边界仍可辨认。
  for (const institution of [...layout.institutions].reverse()) {
    element(layer, "rect", {
      ...institution.rect, fill: "none", stroke: "#563905",
      "stroke-width": Math.max(0.8, 2.4 - institution.depth * 0.5),
      "pointer-events": "none",
    });
  }
  if (layout.unquantified.length) {
    const foreign = element(layer, "foreignObject", {
      x: layout.rect.x + layout.rect.width + 16, y: layout.rect.y,
      width: 254, height: layout.rect.height,
    });
    const panel = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    panel.style.cssText = "height:100%;overflow:auto;color:#563905;font:14px/1.6 FZQingKeBenYueSongS,serif;writing-mode:horizontal-tb;box-sizing:border-box;padding:0 8px";
    const heading = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    heading.textContent = `未定量记录（${layout.unquantified.length}）`;
    heading.style.cssText = "font-weight:bold;margin-bottom:8px";
    panel.appendChild(heading);
    for (const item of layout.unquantified) {
      const button = document.createElementNS("http://www.w3.org/1999/xhtml", "button");
      button.type = "button";
      button.textContent = `${item.ownerTitle}：${item.text || item.title || "编制未载"}（${item.reason}）`;
      button.style.cssText = "display:block;width:100%;padding:8px 0;border:0;border-bottom:1px solid #c4b69e;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;white-space:normal";
      button.addEventListener("click", (event) => { event.stopPropagation(); onSelect(item.ownerId); });
      panel.appendChild(button);
    }
    foreign.appendChild(panel);
  }
  return layer;
}
