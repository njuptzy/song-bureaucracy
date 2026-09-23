// 后台推算每个机构的逐年变化点，避免在主线程逐年计算截面造成卡顿。
import { computeNodeChangeTimeline } from "../utils/node_change_timeline.js";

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
