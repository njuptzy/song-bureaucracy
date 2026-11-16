/**
 * 视觉回归 HTML 报告生成器：将多视口、双内核并排截图、像素热图与行为断言输出为静态浏览页面。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const percent = value => `${(value * 100).toFixed(3)}%`;
/**
 * 将视觉回归采集与比对结果写入指定目录的 `index.html`。
 * @param {string} folder 输出目录路径
 * @param {object} report 视觉验收结果汇总对象
 * @returns {Promise<void>}
 */
export async function writeVisualReport(folder, report) {
  const pairs = report.pairs.map(p => `<article data-scene="${escape(p.scene)}" data-viewport="${p.viewport}">
    <h2>${escape(report.scenarios.find(s => s.id === p.scene)?.label)} · ${p.viewport}</h2>
    <p>左 Chromium · 右 WebKit；差异像素 ${percent(p.changedRatio)}。像素差包含抗锯齿差异，需人工核对。</p>
    <a href="${p.image}"><img loading="lazy" src="${p.image}" alt="双内核并排截图"></a>
    <details><summary>内核差异热图</summary><img loading="lazy" src="${p.diff}" alt="内核差异"></details></article>`).join('\n');
  const rows = report.captures.map(c => `<tr><td>${escape(c.label)}</td><td>${c.viewport}</td><td>${c.engine}</td>
    <td class="${c.status}">${c.status}</td><td>${c.elapsedMs} ms</td><td><a href="${c.image}">截图</a> ${escape(c.error)}</td></tr>`).join('');
  const comparisons = report.comparisons.map(c => `<li>${escape(c.id)}：${percent(c.changedRatio)} · ${c.classification} · <a href="${c.image}">与基准差异</a></li>`).join('');
  const failures = report.failures.map(f => `<li>${escape(f.id)}：${escape(f.message)}</li>`).join('');
  await fs.writeFile(path.join(folder, 'index.html'), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>前端重构截图验收</title><style>body{max-width:1600px;margin:30px auto;padding:0 24px;color:#302819;background:#faf8f2;font:15px/1.6 system-ui}h1{font-size:26px}h2{font-size:19px}article{margin:30px 0;border-top:1px solid #c8bda9;padding-top:16px}img{width:100%;height:auto;border:1px solid #c8bda9}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:7px;border-bottom:1px solid #ded6c7}.fail{color:#a13725}.pass{color:#397044}a{color:#735223}select{font:inherit;margin:0 14px 0 4px}header{position:sticky;top:0;background:#faf8f2;padding:10px 0;z-index:1}</style>
    <h1>前端重构 · ${report.mode === 'baseline' ? '重构前基准' : '基准对比'}</h1>
    <p>提交 ${escape(report.git.head.slice(0,8))} · ${escape(report.generatedAt)} · ${report.captures.length} 张截图 · ${report.failures.length} 项失败</p>
    <p>正式数据被冻结为只读快照；空草稿、无模型结果和 CBDB 未接入状态是测试固定条件。未执行模型或修订写入。已实现的测试不等于人工视觉验收。</p>
    <p><a href="report.json">机器可读报告（断言、字体、版本、数据指纹、请求拦截）</a></p>
    <header>场景<select id="scene"><option value="">全部</option>${report.scenarios.map(s=>`<option value="${s.id}">${escape(s.label)}</option>`).join('')}</select>
    视口<select id="viewport"><option value="">全部</option>${report.viewports.map(v=>`<option>${v.width}x${v.height}</option>`).join('')}</select></header>
    ${failures ? `<h2>失败</h2><ul>${failures}</ul>` : ''}<details><summary>行为断言与耗时</summary><table><thead><tr><th>场景</th><th>视口</th><th>内核</th><th>结果</th><th>含加载耗时</th><th>证据</th></tr></thead><tbody>${rows}</tbody></table></details>
    ${comparisons ? `<details open><summary>同内核与重构前基准对比</summary><ul>${comparisons}</ul></details>` : ''}${pairs}
    <script>function filter(){document.querySelectorAll('article').forEach(el=>el.hidden=(scene.value&&el.dataset.scene!==scene.value)||(viewport.value&&el.dataset.viewport!==viewport.value))}scene.onchange=filter;viewport.onchange=filter;</script></html>`);
}
