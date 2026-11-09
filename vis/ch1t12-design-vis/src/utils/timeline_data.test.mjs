import assert from "node:assert/strict";
import test from "node:test";
import {
  buildTimelineYearTicks,
  formatChineseRegnalYear,
  formatTimelineEmperor,
  formatTimelineHeader,
  formatTimelineRegnalYear,
  formatTimelineSelectionHeader,
  layoutTimelineEraLabels,
  layoutTimelineEmperorLabels,
  normalizeTimelineEras,
  normalizeTimelineEmperorReigns,
  timelineEraForYear,
  timelineEmperorForYear,
} from "./timeline_data.js";

test("时间轴直接使用服务端年号范围，不从文字猜测", () => {
  const eras = normalizeTimelineEras([
    { name: "元丰", start: 1078, end: 1085 },
    { name: "建隆", start: 960, end: 963 },
  ]);
  assert.deepEqual(eras.map(({ name, start, end }) => ({ name, start, end })), [
    { name: "建隆", start: 960, end: 963 },
    { name: "元丰", start: 1078, end: 1085 },
  ]);
  assert.equal(timelineEraForYear(1080, eras)?.name, "元丰");
});

test("交界年沿用服务端表的年末截面顺序", () => {
  const eras = [
    { name: "政和", start: 1111, end: 1118 },
    { name: "重和", start: 1118, end: 1118 },
  ];
  assert.equal(timelineEraForYear(1118, eras)?.name, "重和");
});

test("选中年份按年末截面显示在位皇帝", () => {
  const reigns = [
    { name: "英宗", personal_name: "赵曙", start: 1063, end: 1067 },
    { name: "神宗", personal_name: "赵顼", start: 1067, end: 1085 },
    { name: "钦宗", personal_name: "赵桓", start: 1126, end: 1127 },
    { name: "高宗", personal_name: "赵构", start: 1127, end: 1162 },
  ];
  assert.equal(timelineEmperorForYear(1069, reigns)?.name, "神宗");
  assert.equal(formatTimelineEmperor(1067, reigns), "神宗");
  assert.equal(formatTimelineEmperor(1127, reigns), "高宗");
  assert.equal(formatTimelineEmperor(1200, reigns), "帝王未明");
});

test("年号年次使用元年和规范中文数字", () => {
  assert.equal(formatChineseRegnalYear(1), "元年");
  assert.equal(formatChineseRegnalYear(2), "二年");
  assert.equal(formatChineseRegnalYear(10), "十年");
  assert.equal(formatChineseRegnalYear(11), "十一年");
  assert.equal(formatChineseRegnalYear(20), "二十年");
  assert.equal(formatChineseRegnalYear(32), "三十二年");
});

test("选中年份按完整年号数据生成古代纪年", () => {
  const eras = [
    { name: "熙宁", start: 1068, end: 1077 },
    { name: "元丰", start: 1078, end: 1085 },
    { name: "绍兴", start: 1131, end: 1162 },
  ];
  assert.equal(formatTimelineRegnalYear(1068, eras), "熙宁元年");
  assert.equal(formatTimelineRegnalYear(1069, eras), "熙宁二年");
  assert.equal(formatTimelineRegnalYear(1080, eras), "元丰三年");
  assert.equal(formatTimelineRegnalYear(1162, eras), "绍兴三十二年");
});

test("交界年选择后生效的年号，缺失记录时不猜测", () => {
  const eras = [
    { name: "靖康", start: 1126, end: 1127 },
    { name: "建炎", start: 1127, end: 1130 },
  ];
  assert.equal(formatTimelineRegnalYear(1127, eras), "建炎元年");
  assert.equal(formatTimelineRegnalYear(1200, eras), "年号未明");
});

test("顶部年份标题包含帝号、年号年次和公元年", () => {
  const eras = [
    { name: "熙宁", start: 1068, end: 1077 },
    { name: "靖康", start: 1126, end: 1127 },
    { name: "建炎", start: 1127, end: 1130 },
    { name: "景炎", start: 1276, end: 1278 },
    { name: "祥兴", start: 1278, end: 1279 },
  ];
  const reigns = [
    { name: "神宗", start: 1067, end: 1085 },
    { name: "钦宗", start: 1126, end: 1127 },
    { name: "高宗", start: 1127, end: 1162 },
    { name: "端宗", start: 1276, end: 1278 },
    { name: "帝昺", start: 1278, end: 1279 },
  ];
  assert.equal(formatTimelineHeader(1069, eras, reigns), "神宗 熙宁二年（1069年）");
  assert.equal(formatTimelineHeader(1127, eras, reigns), "高宗 建炎元年（1127年）");
  assert.equal(formatTimelineHeader(1278, eras, reigns), "帝昺 祥兴元年（1278年）");
});

test("顶部年份标题区分单年选择、范围选择与历史全貌", () => {
  const eras = [{ name: "建隆", start: 960, end: 963 }];
  const reigns = [{ name: "太祖", start: 960, end: 976 }];
  const base = { eras, reigns };

  assert.equal(formatTimelineSelectionHeader({
    ...base,
    selectionActive: true,
    range: [960, 960],
    rangeLabel: "公元960年制度截面",
  }), "太祖 建隆元年（960年）");
  assert.equal(formatTimelineSelectionHeader({
    ...base,
    selectionActive: true,
    range: [960, 976],
    rangeLabel: "公元960—976年制度范围",
  }), "公元960—976年制度范围");
  assert.equal(formatTimelineSelectionHeader({
    ...base,
    selectionActive: false,
    range: [960, 1279],
    rangeLabel: "宋代历史全貌（960—1279年）",
  }), "宋代历史全貌（960—1279年）");
});

test("年份刻度以服务端实际范围为边界", () => {
  assert.deepEqual(buildTimelineYearTicks(960, 1279, 10).slice(-3), [1260, 1270, 1279]);
});

test("格宽不足时隐藏年号文字但保留真实时间段", () => {
  const eras = [
    { name: "建隆", start: 960, end: 963 },
    { name: "开宝", start: 968, end: 976 },
  ];
  const layout = layoutTimelineEraLabels(eras, (year) => year * 4, {
    fontSize: 10,
    padding: 2,
  });
  assert.equal(layout[0].labelVisible, false);
  assert.equal(layout[0].labelHiddenReason, "no-room");
  assert.equal(layout[0].spanYears, 3);
  assert.equal(layout[0].startX, 3840);
  assert.equal(layout[0].endX, 3856);
  assert.equal(layout[1].labelVisible, true);
  assert.equal(layout[1].labelX, (3872 + 3908) / 2);
  assert.equal(layout[1].labelText, "开宝");
});

test("长年号放不下完整名称时隐藏，不以省略号挤入时间格", () => {
  const layout = layoutTimelineEraLabels([
    { name: "甲乙丙丁", start: 1, end: 6 },
  ], (year) => year * 4, {
    minYears: 4,
    fontSize: 10,
    padding: 2,
  });
  assert.equal(layout[0].spanYears, 5);
  assert.equal(layout[0].labelVisible, false);
  assert.equal(layout[0].labelText, "");
});

test("乾德起止年份跨度五年时完整显示，不被错误当作短年号", () => {
  const layout = layoutTimelineEraLabels([
    { name: "乾德", start: 963, end: 968 },
    { name: "开宝", start: 968, end: 976 },
  ], (year) => year * 4.14, {
    minYears: 4,
    fontSize: 10,
    padding: 0,
  });
  assert.equal(layout[0].spanYears, 5);
  assert.equal(layout[0].labelVisible, true);
  assert.equal(layout[0].labelText, "乾德");
});

test("景祐起止年份跨度四年时显示文字", () => {
  const layout = layoutTimelineEraLabels([
    { name: "景祐", start: 1034, end: 1038 },
  ], (year) => year * 4.14, { minYears: 4, padding: 0 });
  assert.equal(layout[0].spanYears, 4);
  assert.equal(layout[0].labelVisible, true);
});

test("局部拉宽后雍熙与端拱显示完整名称，压窄后隐藏且日期不变", () => {
  const eras = [
    { name: "雍熙", start: 984, end: 987 },
    { name: "端拱", start: 988, end: 989 },
  ];
  const options = { fontSize: 10, padding: 2 };
  const narrow = layoutTimelineEraLabels(eras, (year) => (year - 984) * 3, options);
  assert.ok(narrow.every((era) => !era.labelVisible));
  const positions = new Map([[984, 0], [986, 30], [988, 140], [990, 220]]);
  const wide = layoutTimelineEraLabels(eras, (year) => positions.get(year), options);
  assert.deepEqual(wide.map((era) => era.labelText), ["雍熙", "端拱"]);
  assert.ok(wide.every((era) => era.labelVisible));
  assert.deepEqual(wide.map(({ start, end }) => ({ start, end })), eras.map(({ start, end }) => ({ start, end })));
  assert.equal(wide[0].labelX, 70); // 使用映射后两端中点，不能用x(986)=30。
  assert.equal(wide[1].startX, 140);
});

test("仅有一年的年号在放大后也能显示", () => {
  const [era] = layoutTimelineEraLabels([{ name: "乾兴", start: 1022, end: 1022 }], (year) => (year - 1022) * 40);
  assert.equal(era.spanYears, 0);
  assert.equal(era.labelVisible, true);
  assert.equal(era.labelText, "乾兴");
});

test("共享交界年按下一年号起点裁剪可用宽度，不借用相邻格", () => {
  const positions = new Map([[1, 0], [5, 18], [6, 100], [9, 150]]);
  const [first, next] = layoutTimelineEraLabels([
    { name: "甲乙", start: 1, end: 5 }, { name: "丙丁", start: 5, end: 8 },
  ], (year) => positions.get(year), { padding: 2 });
  assert.equal(first.slotWidth, 100);
  assert.equal(first.labelSlotWidth, 14);
  assert.equal(first.labelVisible, false);
  assert.equal(next.startX, 18);
  assert.equal(next.labelVisible, true);
});

test("独立沿革页和主项目使用相同的年号显示规则", async () => {
  const standalone = await import("../../public/sansi-direct/main-project/timeline_data.js");
  const eras = [{ name: "端拱", start: 988, end: 989 }, { name: "淳化", start: 990, end: 994 }];
  for (const scale of [3, 20]) {
    const x = (year) => (year - 988) * scale;
    assert.deepEqual(standalone.layoutTimelineEraLabels(eras, x), layoutTimelineEraLabels(eras, x));
  }
});

test("可见年号在自己的时间格内，不与相邻文字相撞", () => {
  const eras = [
    { name: "甲", start: 1, end: 10 },
    { name: "乙", start: 11, end: 20 },
  ];
  const layout = layoutTimelineEraLabels(eras, (year) => year * 10, {
    fontSize: 10,
    padding: 2,
  });
  for (const item of layout) {
    assert.equal(item.labelVisible, true);
    assert.ok(item.labelX - item.labelWidth / 2 >= item.labelSlotStartX);
    assert.ok(item.labelX + item.labelWidth / 2 <= item.labelSlotEndX);
  }
  assert.ok(
    layout[1].labelX - layout[1].labelWidth / 2
      > layout[0].labelX + layout[0].labelWidth / 2,
  );
});

test("年号文字不越过自己的起始竖线", () => {
  const layout = layoutTimelineEraLabels([
    { name: "建隆", start: 960, end: 968 },
  ], (year) => year * 4, {
    minYears: 1,
    fontSize: 10,
    padding: 0,
  });
  assert.ok(layout[0].labelX - layout[0].labelWidth / 2 >= layout[0].startX);
});

test("帝王在位数据按真实起始年排序并保留姓名", () => {
  const reigns = normalizeTimelineEmperorReigns([
    { name: "神宗", personal_name: "赵顼", start: 1067, end: 1085, phase: "北宋" },
    { name: "英宗", personal_name: "赵曙", start: 1063, end: 1067, phase: "北宋" },
  ]);
  assert.deepEqual(reigns.map((reign) => [reign.name, reign.personalName, reign.start]), [
    ["英宗", "赵曙", 1063],
    ["神宗", "赵顼", 1067],
  ]);
});

test("帝王分隔线绑定下一位即位年且短区间不与相邻名称重叠", () => {
  const layout = layoutTimelineEmperorLabels([
    { name: "仁宗", start: 1022, end: 1063 },
    { name: "英宗", start: 1063, end: 1067 },
    { name: "神宗", start: 1067, end: 1085 },
  ], (year) => year * 4, { fontSize: 14.26, padding: 0 });
  assert.equal(layout[0].boundaryYear, 1063);
  assert.equal(layout[0].endX, 1063 * 4);
  assert.equal(layout[1].labelText, "…");
  assert.equal(layout[1].labelX, (1063 * 4 + 1067 * 4) / 2);
  assert.equal(layout[2].boundaryYear, 1086);
  assert.equal(layout[2].labelText, "神宗");
});

test("独立页实际绑定：单年年号随格宽显示，保留样式也不能绕过边界留白", async () => {
  const modules = await Promise.all([
    import("./hierarchy_history.js"),
    import("../../public/sansi-direct/main-project/hierarchy_history.js"),
  ]);
  // 只模拟绑定器使用的 SVG 接口，实际调用两个生产绑定函数。
  class SvgNode {
    constructor(tag) {
      this.tagName = tag; this.children = []; this.attributes = new Map(); this.textContent = "";
      this.style = { setProperty() {} };
      this.classList = { add: name => this.setAttribute("class", name) };
    }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    appendChild(child) { this.children.push(child); child.parentElement = this; return child; }
    querySelectorAll(tag) { return this.children.flatMap(child => [ ...(child.tagName === tag ? [child] : []), ...child.querySelectorAll(tag) ]); }
    querySelector(tag) { return this.querySelectorAll(tag)[0] ?? null; }
  }
  const oldDocument = globalThis.document;
  globalThis.document = { createElementNS: (_ns, tag) => new SvgNode(tag) };
  try {
    for (const scale of [12, 22, 40]) for (const preserveDesignAxis of [false, true]) {
      const results = modules.map(({ bindHierarchyHistory }) => {
        const svg = new SvgNode("svg");
        const triangle = svg.appendChild(new SvgNode("path"));
        triangle.setAttribute("d", "M837.34,1027.81");
        const marker = svg.appendChild(new SvgNode("text"));
        marker.setAttribute("transform", "translate(0 1035.22)"); marker.textContent = "1109年";
        bindHierarchyHistory(svg, {
          meta: { eras: [{ name: "乾兴", start: 1022, end: 1022 }, { name: "天圣", start: 1023, end: 1027 }] },
          yearScale: year => (year - 1022) * scale, YEAR_MIN: 1022, YEAR_MAX: 1027, preserveDesignAxis,
        });
        const labels = svg.querySelectorAll("text").filter(n => n.getAttribute("y") === "982.24")
          .map(n => ({ text: n.textContent, x: n.getAttribute("x") }));
        const boundaries = svg.querySelectorAll("line").filter(n => n.getAttribute("y1") === "973.55")
          .map(n => Number(n.getAttribute("x1")));
        return { labels, boundaries };
      });
      assert.deepEqual(results[1], results[0]);
      assert.equal(results[1].labels.some(n => n.text === "乾兴"), scale >= 24);
      assert.ok(results[1].labels.every(n => !n.text.includes("…")));
      assert.deepEqual(results[1].boundaries, [0, scale]);
    }
  } finally {
    if (oldDocument === undefined) delete globalThis.document;
    else globalThis.document = oldDocument;
  }
});
