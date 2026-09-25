// Keep the dataset and compact facts cache alive between focus navigation queries.
// Exhaustive candidate checks run off the UI thread, including long empty spans.
import { focusChangeSummary } from "../utils/focus_change_navigation.js";

let data = null;

self.onmessage = (event) => {
  const message = event.data || {};
  const { token, focusId, moment, yearMin, yearMax } = message;
  try {
    if (message.type === "init" || (Object.hasOwn(message, "payload") && focusId == null)) {
      // Clear old data first: a malformed replacement must not query stale facts.
      data = null;
      const parsed = typeof message.payload === "string" ? JSON.parse(message.payload) : message.payload;
      if (!parsed || typeof parsed !== "object") throw new Error("观察变化数据初始化失败");
      data = parsed;
      self.postMessage({ token, ready: true });
      return;
    }
    if (!data) throw new Error("观察变化数据尚未初始化");
    const summary = focusChangeSummary(data, focusId, moment, { yearMin, yearMax });
    self.postMessage({ token, summary });
  } catch (error) {
    self.postMessage({ token, error: String(error?.message || error) });
  }
};
