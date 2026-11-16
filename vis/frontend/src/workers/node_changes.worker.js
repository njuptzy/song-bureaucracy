/**
 * 全图机构历年变化时间线计算 Web Worker：在后台线程解析核心数据快照并推算每个机构的逐年变动摘要。
 */
// 后台推算每个机构的逐年变化点，避免在主线程逐年计算截面造成卡顿。
import { computeNodeChangeTimeline } from "../domain/node_change_timeline.js";

self.onmessage = (event) => {
  const { token, payload, yearMin, yearMax } = event.data || {};
  try {
    // 页面传来的是 JSON 文本，在后台解析，避免占用页面主线程。
    const data = typeof payload === "string" ? JSON.parse(payload) : payload;
    const changes = computeNodeChangeTimeline(data, {
      yearMin,
      yearMax,
      onProgress: (progress) => self.postMessage({ token, progress }),
    });
    self.postMessage({ token, done: true, changes });
  } catch (error) {
    self.postMessage({ token, error: String(error?.message || error) });
  }
};
