// Independent inputs share one load phase. Embedded views already use the
// parent application's axis and must not wait for an unused duplicate axis.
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
    : read('./main-project/hierarchy-history.svg', 'text').catch(() => null);
  const historyMeta = embedded ? Promise.resolve(null)
    : read('./main-project/timeline-meta.json', 'json').catch(() => null);
  const [body, sourceEntries, svg, meta] = await Promise.all([data, entries, historySvg, historyMeta]);
  return { data: { ...body, entries: sourceEntries }, history: { svg, meta } };
}
