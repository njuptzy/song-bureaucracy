/**
 * 焦点机构前后变化年穷举核查 Web Worker：常驻缓存紧凑事实索引，在后台线程扫描长跨度年份区间内的真实结构与编制变动。
 */
// Keep the dataset and compact facts cache alive between focus navigation queries.
// Exhaustive candidate checks run off the UI thread, including long empty spans.
import { focusChangeSteps } from "../domain/focus_change_navigation.js";

let data = null;
let activeJob = null;

self.onmessage = async (event) => {
  const message = event.data || {};
  const { token, focusId, moment, yearMin, yearMax } = message;
  if (activeJob) {
    activeJob.cancelled = true;
    self.postMessage({ token: activeJob.token, cancelled: true });
    activeJob = null;
  }
  const job = { token, cancelled: false };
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
    activeJob = job;
    const steps = focusChangeSteps(data, focusId, moment, { yearMin, yearMax });
    let batchStart = performance.now();
    while (!job.cancelled) {
      const step = steps.next();
      if (step.done) {
        self.postMessage({ token, summary: step.value });
        break;
      }
      // Yield to incoming queries without discarding already evaluated facts.
      // Only the newest query continues; stale scans cannot block later clicks.
      if (performance.now() - batchStart >= 8) {
        await new Promise(resolve => setTimeout(resolve, 0));
        batchStart = performance.now();
      }
    }
    steps.return();
  } catch (error) {
    if (!job.cancelled) self.postMessage({ token, error: String(error?.message || error) });
  } finally {
    if (activeJob === job) activeJob = null;
  }
};
