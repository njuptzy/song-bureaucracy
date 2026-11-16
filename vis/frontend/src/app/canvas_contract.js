/**
 * 主画布组件 `BureaucracyCanvas` 的外部 Props 定义与对外自定义事件名契约。
 */
import { SOURCE_SIDEBAR_DEFAULT_WIDTH } from '../layout/source_sidebar_layout.js';

export const CANVAS_PROPS = {
  data: { type: Object, required: true },
  dataVersion: { type: String, default: "" },
  draftVersion: { type: String, default: "" },
  modelResult: { type: Object, default: null },
  initialState: { type: Object, default: null },
  sourcePanelWidth: { type: Number, default: SOURCE_SIDEBAR_DEFAULT_WIDTH },
  sourcePanelOpen: { type: Boolean, default: false },
  revisionPanelActive: { type: Boolean, default: false },
  editMode: { type: Boolean, default: false },
  hierarchyReparentEnabled: { type: Boolean, default: false },
  hierarchyReparentProposal: { type: Object, default: null },
  globalUndoAvailable: { type: Boolean, default: false },
  fixedViewMode: { type: String, default: "" },
};
export const CANVAS_EVENTS = ["state-change", "selection-change", "detail-entity-change", "global-undo", "hierarchy-reparent", "hierarchy-drag-state", "left-settings-layout", "source-reference", "ready-change", "model-context", "relation-entity-ids", "details-request"];
