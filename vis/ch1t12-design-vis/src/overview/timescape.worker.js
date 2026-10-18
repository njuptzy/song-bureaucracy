import { buildTimescapeModel } from './timescape_model.js';
self.onmessage = async ({ data }) => {
  try {
    const model = await buildTimescapeModel(data, { onProgress: (progress) => self.postMessage({ type: 'progress', progress }), yieldControl: () => Promise.resolve() });
    self.postMessage({ type: 'ready', model });
  } catch (error) { self.postMessage({ type: 'error', message: error?.message || String(error) }); }
};
