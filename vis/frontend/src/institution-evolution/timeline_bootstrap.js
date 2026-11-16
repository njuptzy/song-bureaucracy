/**
 * 机构沿革图子页面启动引导加载器：按静态配置或动态机构 API 并行拉取沿革数据、核心年代元数据与辞典词条。
 */
// Independent inputs share one load phase. Embedded views already use the
// parent application's axis and must not wait for an unused duplicate axis.
/**
 * 加载初始化沿革图所需的全部数据包（嵌入宿主模式下跳过冗余的大体积辞典原文请求）。
 * @param {{ config: object, embedded?: boolean, fetcher?: typeof fetch }} options 沿革配置、是否嵌入 iframe 及 `fetch` 实现
 * @returns {Promise<{ data: object, coreMeta: object|null, entries: object }>} 引导加载结果包
 */
export async function loadTimelineBootstrap({ config, embedded = false, fetcher = globalThis.fetch }) {
  const read = async (url, format, options) => {
    const response = await fetcher(url, options);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response[format]();
  };
  const data = config.inlineData != null
    ? Promise.resolve(config.inlineData)
    : read(config.data.orgs, 'json', { cache: 'no-store' });
  const entries = config.inlineEntries != null
    ? Promise.resolve(config.inlineEntries)
    : read(config.data.entries, 'json', { cache: 'no-store' }).catch(() => ({}));
  const historySvg = embedded ? Promise.resolve(null)
    : read('./shared-timeline/hierarchy-history.svg', 'text').catch(() => null);
  const historyMeta = embedded ? Promise.resolve(null)
    : read('./shared-timeline/timeline-meta.json', 'json').catch(() => null);
  const [body, sourceEntries, svg, meta] = await Promise.all([data, entries, historySvg, historyMeta]);
  return { data: { ...body, entries: sourceEntries }, history: { svg, meta } };
}
