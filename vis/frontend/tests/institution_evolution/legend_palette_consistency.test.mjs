import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PAL, STOP_CAP, EXISTENCE_ALPHA, BOUNDED_STYLE, SONG_RANGE, applyPaletteCssVars } from "../../src/institution_evolution/track_view/palette.js";
import { GLYPH_LEGEND_REGISTRY, drawRenameSeam, drawStopCap, drawBoundedWindow } from "../../src/institution_evolution/track_view/glyphs.js";
import { buildLegend } from "../../src/institution_evolution/track_view/scene.js";
import { OFFICE_DUTY_SUB_H } from "../../src/institution_evolution/track_view/row_packing.js";

test("scene*.js、rule_marks.js、glyphs.js 与 view.js 零非注释硬编码十六进制色值", () => {
  for (const rel of [
    "../../src/institution_evolution/track_view/scene.js",
    "../../src/institution_evolution/track_view/scene_channels.js",
    "../../src/institution_evolution/track_view/scene_ribbons.js",
    "../../src/institution_evolution/track_view/scene_context.js",
    "../../src/institution_evolution/track_view/scene_overlays.js",
    "../../src/institution_evolution/track_view/rule_marks.js",
    "../../src/institution_evolution/track_view/glyphs.js",
    "../../src/institution_evolution/track_view/view.js",
  ]) {
    const src = readFileSync(new URL(rel, import.meta.url), "utf8");
    const bad = [];
    for (const [i, line] of src.split(/\r?\n/).entries()) {
      const trimmed = line.trim();
      if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue;
      const m = line.match(/#[0-9a-fA-F]{3,6}\b/);
      if (m) bad.push(`${i + 1}: ${m[0]} :: ${trimmed.slice(0, 80)}`);
    }
    assert.deepEqual(bad, [], `${rel} 不得包含硬编码色值`);
  }
});

test("palette.js 导出完整宋韵常量与 CSS 变量映射，SONG_RANGE 来自 era_ranges.json", () => {
  assert.deepEqual(SONG_RANGE, [960, 1279]);
  assert.equal(EXISTENCE_ALPHA.certain, 1.0);
  assert.ok(EXISTENCE_ALPHA.weak < EXISTENCE_ALPHA.presumed && EXISTENCE_ALPHA.presumed < EXISTENCE_ALPHA.certain);
  assert.ok(STOP_CAP.bandWidth > 0 && BOUNDED_STYLE.maxPx > BOUNDED_STYLE.minPx);
  assert.notEqual(PAL.ovSplit, PAL.duty, "分拆概览连线色必须避开职事花青");
  const props = new Map();
  applyPaletteCssVars({ style: { setProperty: (k, v) => props.set(k, v) } });
  assert.equal(props.get("--tv-duty"), PAL.duty);
  assert.equal(props.get("--tv-stop"), PAL.stop);
});

test("GLYPH_LEGEND_REGISTRY 去重且与 buildLegend 渲染项一致，共享图元可用", () => {
  const keys = GLYPH_LEGEND_REGISTRY.map(([k]) => k);
  assert.equal(keys.length, new Set(keys).size, "图例 key 不得重复");
  const labels = GLYPH_LEGEND_REGISTRY.map(([, label]) => label);
  assert.equal(labels.length, new Set(labels).size, "图例中文标签不得重复");

  const tw = (s, fs) => String(s).length * fs;
  const used = new Set(["start", "abolish", "rename", "ov_split", "reorganize", "duty", "staff", "clerk", "bounded"]);
  const nodes = buildLegend(used, { plotLeft: 0, plotRight: 1600, y: 0, textWidth: tw });
  const renderedLabels = nodes.filter((n) => n.tag === "text" && n.text !== "编码图例：").map((n) => n.text);
  assert.ok(renderedLabels.includes("始置 / 重设"));
  assert.ok(renderedLabels.includes("官员"));
  assert.ok(renderedLabels.includes("吏员"));
  assert.equal(renderedLabels.filter((l) => l === "改置").length, 1, "改置图例不得重复");

  const el = (tag, attrs = {}, extra = {}) => ({ tag, attrs, ...extra });
  assert.ok(drawRenameSeam(el, { x: 100, y0: 20, y1: 50, role: "root", inferred: false }, { font: "serif" }).length >= 2);
  assert.equal(drawStopCap(el, { x: 120, y0: 20, y1: 50 }).attrs.stroke, PAL.stop);
  assert.equal(drawBoundedWindow(el, { kind: "stop", x: 100, y: 20, width: 20, height: 10 }).attrs.stroke, PAL.stop);
  assert.ok(OFFICE_DUTY_SUB_H > 0);
});
