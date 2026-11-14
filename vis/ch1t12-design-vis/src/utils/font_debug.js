// 字体诊断：仅在网址带 ?fontdebug=1 时启用，页面右下角显示实际生效的字体与网页字体加载状态，
// 用于排查不同浏览器（如 Safari）字形不一致；正常访问不加载任何内容。
const CATEGORY = /^(内廷机构|中央机构|路级机构|州县机构|军队机构)$/;

function describe(element) {
  const style = getComputedStyle(element);
  return {
    text: (element.textContent || "").replace(/\s+/g, "").slice(0, 8),
    class: element.getAttribute("class"),
    inlineStyle: element.getAttribute("style"),
    font: style.fontFamily,
    size: style.fontSize,
    weight: style.fontWeight,
    writingMode: style.writingMode,
    parent: element.parentElement?.getAttribute("class"),
    tspans: element.querySelectorAll("tspan").length,
  };
}

function sample(label) {
  const svgNs = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("width", "330");
  svg.setAttribute("height", "100");
  const cases = [
    ["FZ 竖排", "FZQINGKBYSS-M--GB1-0", "tb"],
    ["FZ 横排", "FZQINGKBYSS-M--GB1-0", "horizontal-tb"],
    ["系统宋体", "\"Songti SC\", serif", "horizontal-tb"],
  ];
  cases.forEach(([name, family, mode], index) => {
    const text = document.createElementNS(svgNs, "text");
    text.setAttribute("x", String(20 + index * 110));
    text.setAttribute("y", mode === "tb" ? "8" : "30");
    text.style.fontFamily = family;
    text.style.fontSize = "19px";
    text.style.writingMode = mode;
    text.textContent = label;
    const caption = document.createElementNS(svgNs, "text");
    caption.setAttribute("x", String(40 + index * 110));
    caption.setAttribute("y", "96");
    caption.style.font = "11px sans-serif";
    caption.textContent = name;
    svg.append(text, caption);
  });
  return svg;
}

export function installFontDebug() {
  if (!/[?&]fontdebug=1\b/.test(window.location.search)) return;
  setTimeout(() => {
    const texts = [...document.querySelectorAll("svg text")];
    const report = {
      bundle: [...document.scripts].map((script) => script.src).filter(Boolean),
      userAgent: navigator.userAgent,
      category: texts.filter((t) => CATEGORY.test((t.textContent || "").replace(/\s+/g, ""))).slice(0, 3).map(describe),
      card: texts.filter((t) => /宣徽院|三司|集贤院/.test(t.textContent || "")).slice(0, 2).map(describe),
      fonts: [...document.fonts].map((face) => `${face.family}: ${face.status}`),
      check: ["FZQINGKBYSS-M--GB1-0", "FZQingKeBenYueSongS"].map((family) => `${family}: ${document.fonts.check(`19px "${family}"`)}`),
    };
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;right:8px;bottom:8px;z-index:99999;max-width:560px;max-height:70vh;overflow:auto;"
      + "background:#fff;border:2px solid #a23a26;padding:8px;font:11px/1.4 Menlo,monospace;color:#222;white-space:pre-wrap;";
    box.append(sample("内廷机构"));
    const pre = document.createElement("div");
    pre.textContent = JSON.stringify(report, null, 1);
    box.append(pre);
    document.body.appendChild(box);
  }, 8000);
}
