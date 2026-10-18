// 正式编制图：只用明确记载的员额决定面积，标签与边框不得参与几何布局。
import { hierarchy, treemap, treemapBinary } from "d3";
import { parseQuota } from "./composition_treemap.js";

function exactQuota(raw) {
  const text = String(raw ?? "").trim();
  const numeric = text.match(/^(\d+)(?:\s*[员人名])?$/);
  if (numeric) {
    const value = Number(numeric[1]);
    return Number.isSafeInteger(value) ? value : null;
  }
  const chinese = text.match(/^([零〇一二两三四五六七八九十百千万]+)(?:[员人名])?$/);
  if (!chinese) return null;
  if (/^[零〇]+$/.test(chinese[1])) return 0;
  // “二三人”不是明确的三人；不让宽松的旧解析器把相邻数词吞掉。
  if (/[一二两三四五六七八九]{2}/.test(chinese[1])) return null;
  const parsed = parseQuota(`${chinese[1]}员`);
  return parsed && !parsed.approx && Number.isSafeInteger(parsed.value) ? parsed.value : null;
}

/** All rectangles share one area-per-person scale, including each parent's own staff. */
export function layoutProportionalComposition(model, {
  origin = { x: 0, y: 0 }, maxWidth = 800, maxHeight = 500,
} = {}) {
  const rect = {
    x: Number(origin.x) || 0, y: Number(origin.y) || 0,
    width: Math.max(0, Number(maxWidth) || 0),
    height: Math.max(0, Number(maxHeight) || 0),
  };
  const result = { rect, total: 0, institutions: [], leaves: [], unquantified: [] };
  if (!model?.focus) return result;

  function institution(owner, children, parentId = null) {
    const staff = owner.staff || [];
    const knownText = [];
    let value = 0;
    let partial = false;
    const exclude = (item, edge, reason) => {
      partial = true;
      result.unquantified.push({
        ownerId: owner.id, ownerTitle: owner.title,
        officialId: edge?.official ?? null,
        title: item?.title || "", text: item?.text || String(edge?.staff_quota ?? ""),
        reason,
      });
    };
    if (!staff.length) exclude(null, null, "编制未载");
    for (const edge of staff) {
      const item = owner.staffItems?.find((candidate) => candidate.officialId === edge.official);
      const quota = exactQuota(edge.staff_quota);
      if (quota == null) {
        exclude(item, edge, String(edge.staff_quota ?? "").trim() ? "非确数员额" : "员额未明");
      } else if (quota > 0) {
        value += quota;
        knownText.push(item?.text || `${item?.title || "员额"}${edge.staff_quota}`);
      }
    }
    const descendants = children.map((child) => institution(child, child.children || child.columns || [], owner.id));
    const own = value > 0 ? [{
      kind: "staff", id: owner.id, title: owner.title, parentId: owner.id,
      pathKey: owner.pathKey, value, staffText: knownText.join("，"), partial,
    }] : [];
    return {
      kind: "institution", id: owner.id, title: owner.title,
      parentId, pathKey: owner.pathKey,
      partial: partial || descendants.some((child) => child.partial),
      children: [...own, ...descendants],
    };
  }
  const tree = institution({ ...model.focus, ...model.selfColumn }, model.sections || []);
  const root = hierarchy(tree).sum((node) => node.kind === "staff" ? node.value : 0);
  result.total = root.value;
  if (!root.value || !rect.width || !rect.height) return result;
  // Zero nodes carry evidence above, but never receive an invented area or alter tiling.
  root.eachBefore((node) => {
    if (node.children) node.children = node.children.filter((child) => child.value > 0);
  });
  treemap().tile(treemapBinary).size([rect.width, rect.height]).padding(0).round(false)(root);
  root.eachBefore((node) => {
    const entry = {
      ...node.data, value: node.value, depth: node.depth,
      rect: { x: rect.x + node.x0, y: rect.y + node.y0, width: node.x1 - node.x0, height: node.y1 - node.y0 },
    };
    delete entry.children;
    (node.data.kind === "staff" ? result.leaves : result.institutions).push(entry);
  });
  return result;
}
