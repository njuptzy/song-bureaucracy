/** The shell owns routing. Views never import their sibling views. */
const bureaucracyCanvas = () => import('../components/BureaucracyCanvas.vue');
export const VIEW_REGISTRY = Object.freeze({
  hierarchy: { family: 'design', load: bureaucracyCanvas },
  composition: { family: 'design', load: bureaucracyCanvas },
  'institution-evolution': { family: 'design', load: bureaucracyCanvas },
  sansi: { family: 'design', load: bureaucracyCanvas },
  timetree: { family: 'design', load: bureaucracyCanvas },
  comparison: { family: 'design', load: bureaucracyCanvas },
});

/**
 * 按视图模式名解析已注册视图配置，未知或退役模式安全回退至 `hierarchy`。
 * @param {string} mode 视图模式标识
 * @param {Record<string, object>} [registry=VIEW_REGISTRY] 视图注册表
 * @returns {object} 匹配的视图描述项
 */
export function registeredView(mode, registry = VIEW_REGISTRY) {
  return registry[mode] || registry.hierarchy;
}

/** Reuse a component for modes sharing a renderer; switching tabs keeps its instance. */
export function createViewComponents(defineComponent, registry = VIEW_REGISTRY) {
  const loaders = new Map();
  return Object.fromEntries(Object.entries(registry).map(([name, route]) => {
    if (!loaders.has(route.load)) loaders.set(route.load, defineComponent(route.load));
    return [name, loaders.get(route.load)];
  }));
}
