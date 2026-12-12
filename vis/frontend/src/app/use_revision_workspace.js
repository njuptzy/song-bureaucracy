import { t } from "../text/dict.js";
/**
 * 顶层人工修订工作区与层级拖拽改隶协同组合式模块（Composable）：管理草稿操作、预览应用、正式库提交、反向恢复与连线建边状态。
 */
import { computed, ref, watch } from "vue";
import { revisionDelete, revisionPost, revisionRequest } from "../state/services.js";
import { COMPACT_HEADER_LAYOUT } from "../layout/hierarchy_motion.js";

/**
 * 创建人工修订工作区与层级改隶控制器状态及动作方法集合。
 * @param {object} options 依赖注入项（画布引用、当前画布状态及基础数据加载器钩子）
 * @returns {object} 修订工作区响应式状态与操作函数集合
 */
export function useRevisionWorkspace({
  canvasState,
  canvasRef,
  getData,
  getApplyPreview,
  getRefreshRevision,
  getRefreshData,
  getLoadEntityDetails,
}) {
  const revisionState = ref(null);
  const draftVersion = computed(() => {
    const draft = revisionState.value?.draft;
    return draft?.group_count
      ? `${draft.cursor}:${(draft.groups || []).map((group) => group.group_id).join(",")}`
      : "";
  });
  const revisionPreview = ref(null);
  const revisionDrawer = ref("");
  const revisionError = ref("");
  const revisionBusy = ref(false);
  const editMode = ref(false);
  const selectedFact = ref(null);
  const commits = ref([]);
  const connectionMode = ref(false);
  const connectSource = ref(null);
  const connectTarget = ref(null);

  const hierarchyReparentEnabled = ref(false);
  const hierarchyDragging = ref(false);
  const leftSettings = ref({ visible: true, y: COMPACT_HEADER_LAYOUT.settingsY });
  const hierarchyProposal = ref(null);
  const hierarchyCandidates = ref([]);
  const hierarchyReparentError = ref("");
  let hierarchyPendingDrop = null;

  const hierarchyParentOptions = computed(() =>
    (getData()?.entities || [])
      .filter((entity) => entity.type === "机构" && entity.id !== canvasState.value?.selectedId)
      .map(({ id, title }) => ({ id, title })),
  );

  /**
   * 向修订服务请求已提交的历史修订版本列表。
   */
  async function loadCommits() {
    const payload = await revisionRequest("/api/revisions/commits");
    commits.value = payload.commits || [];
  }

  /**
   * 以互斥忙碌态执行异步修订请求，统一捕获并呈现修订错误。
   * @param {() => Promise<any>} callback 待执行的异步修订操作
   * @returns {Promise<any>} 操作返回结果
   */
  async function runRevisionAction(callback) {
    revisionBusy.value = true;
    revisionError.value = "";
    try {
      return await callback();
    } catch (reason) {
      revisionError.value = reason.message;
      throw reason;
    } finally {
      revisionBusy.value = false;
    }
  }

  /**
   * 清空当前层级拖拽改隶提案、候选关系列表与错误提示。
   */
  function clearHierarchyProposal() {
    hierarchyProposal.value = null;
    hierarchyCandidates.value = [];
    hierarchyReparentError.value = "";
    hierarchyPendingDrop = null;
  }

  /**
   * 加载上下级关系校订提交历史列表。
   */
  async function loadHierarchyHistory() {
    try {
      await loadCommits();
    } catch (error) {
      revisionError.value = error.message;
    }
  }

  /**
   * 切换层级视图拖拽调整上下级关系模式，并在开启时同步修订草稿与历史。
   */
  async function toggleHierarchyReparent() {
    hierarchyReparentEnabled.value = !hierarchyReparentEnabled.value;
    clearHierarchyProposal();
    if (hierarchyReparentEnabled.value) {
      try {
        await getRefreshRevision()();
        await loadCommits();
      } catch (error) {
        revisionError.value = error.message;
      }
    }
  }

  /**
   * 处理画布上报的层级拖拽落点结果，生成改隶提案或待选父关系列表。
   * @param {object} result 拖拽改隶命中结果（含 `proposal`、`candidates`、`error` 等）
   */
  function handleHierarchyReparent(result) {
    const entities = getData()?.entities || [];
    hierarchyProposal.value = result.proposal || null;
    hierarchyCandidates.value = (result.candidates || []).map((candidate) => ({
      ...candidate,
      oldParentTitle:
        entities.find((entity) => entity.id === candidate.oldParentId)?.title || candidate.oldParentId,
    }));
    hierarchyReparentError.value = result.error || "";
    hierarchyPendingDrop = result.error ? result : null;
  }

  /**
   * 在多父机构候选中指定改隶目标父机构。
   * @param {number|string} id 选中的新父机构实体 ID
   */
  function chooseHierarchyParent(id) {
    canvasRef.value?.proposeHierarchyReparent?.(Number(id));
  }

  /**
   * 在多条现存上下级关系候选中指定待修改的关系记录。
   * @param {number|string} id 选中的关系 ID
   */
  function chooseHierarchyRelation(id) {
    const pending = hierarchyPendingDrop;
    if (pending) canvasRef.value?.proposeHierarchyReparent?.(pending.parentId, Number(id), pending.childId);
  }

  /**
   * 提交前重新核验当前年份截面并写入一条层级改隶草稿操作。
   * @param {{ reason: string, quotation: string, citation: string }} payload 校订理由、引文与出处
   */
  async function previewHierarchyReparent({ reason, quotation, citation }) {
    const proposal = hierarchyProposal.value;
    if (!proposal || revisionBusy.value) return;
    const fresh = canvasRef.value?.proposeHierarchyReparent?.(
      proposal.parentId,
      proposal.relationId,
      proposal.childId,
    );
    if (!fresh) return;
    if (JSON.stringify(fresh) !== JSON.stringify(proposal)) {
      hierarchyReparentError.value = t('host.use.revision.workspace.the_snapshot_or_relationship_has_changed_review_the_preview_again');
      return;
    }
    try {
      await runRevisionAction(async () => {
        await getLoadEntityDetails()(proposal.childId);
        const existing = getData()?.citations?.[`R${proposal.relationId}`] || [];
        const evidence =
          quotation?.trim() || citation?.trim()
            ? [{ mode: "new", quotation: quotation?.trim() || "", citation: citation?.trim() || "" }]
            : existing.filter((row) => row.id != null).map((row) => ({ mode: "existing", citation_id: row.id }));
        const result = await revisionPost("/api/revisions/draft/operations", {
          label: `${proposal.childTitle}：${proposal.oldParentTitle} → ${proposal.parentTitle}`,
          reason: reason?.trim() || "",
          operations: [
            {
              action: "update",
              target_table: "Relationships",
              target_id: proposal.relationId,
              after: { subject_id: proposal.subjectTimepointId },
              evidence,
            },
          ],
        });
        await getApplyPreview()(result.preview);
        clearHierarchyProposal();
      });
    } catch {
      /* 显示修订错误，保留表单供核对。 */
    }
  }

  watch(
    () =>
      JSON.stringify([
        canvasState.value?.viewMode,
        canvasState.value?.selectedRange,
        canvasState.value?.intraYearMoment,
      ]),
    clearHierarchyProposal,
  );

  /**
   * 退出关系连线模式并清空已选起点与终点。
   */
  function cancelConnection() {
    connectionMode.value = false;
    connectSource.value = null;
    connectTarget.value = null;
  }

  /**
   * 向修订服务追加草稿操作组，并将返回的预览补丁即时叠加到前端内存数据。
   * @param {object} payload 草稿操作组载荷
   * @param {{ openDrawer?: boolean }} [options] 是否在提交后自动打开工作区抽屉
   */
  async function addOperation(payload, { openDrawer = true } = {}) {
    try {
      await runRevisionAction(async () => {
        const result = await revisionPost("/api/revisions/draft/operations", payload);
        await getApplyPreview()(result.preview);
      });
      if (openDrawer) revisionDrawer.value = "workspace";
      selectedFact.value = null;
    } catch {
      /* error is displayed by runRevisionAction */
    }
  }

  /**
   * 从右侧关系面板保存一条关系增删改草稿操作（不弹出底部工作区抽屉）。
   * @param {object} payload 关系修订操作载荷
   */
  async function addRelationOperation(payload) {
    await addOperation(payload, { openDrawer: false });
  }

  /**
   * 为关系校订面板加载历史提交记录。
   */
  async function loadRelationHistory() {
    try {
      await loadCommits();
    } catch (reason) {
      revisionError.value = reason.message;
    }
  }

  /**
   * 执行修订草稿工作区级操作（撤回 `undo`、重做 `redo` 或放弃全部草稿 `discard`）。
   * @param {'undo'|'redo'|'discard'} action 工作区动作名
   */
  async function workspaceAction(action) {
    if (action === "discard" && !window.confirm(t('host.use.revision.workspace.discard_all_changes_in_this_workspace'))) return;
    try {
      await runRevisionAction(async () => {
        await revisionPost(`/api/revisions/draft/${action}`);
        await getRefreshRevision()();
      });
    } catch {
      /* displayed */
    }
  }

  /**
   * 从当前修订草稿中移除指定的操作组并刷新预览态。
   * @param {string|number} groupId 待移除的草稿操作组 ID
   */
  async function removeGroup(groupId) {
    try {
      await runRevisionAction(async () => {
        await revisionDelete(`/api/revisions/draft/operations/${groupId}`);
        await getRefreshRevision()();
      });
    } catch {
      /* displayed */
    }
  }

  /**
   * 将当前有效修订草稿正式写入结果库，随后重新拉取最新数据与修订历史。
   * @param {string} summary 修订提交说明
   * @param {{ openDrawer?: boolean }} [options] 提交后是否聚焦历史抽屉
   */
  async function commitDraft(summaryInput, { openDrawer = true } = {}) {
    const summary = typeof summaryInput === "string"
      ? summaryInput
      : String(summaryInput?.summary || summaryInput?.reason || "");
    try {
      await runRevisionAction(() => revisionPost("/api/revisions/commit", { summary }));
      revisionPreview.value = null;
      await getRefreshData()(true);
      await Promise.all([getRefreshRevision()(), loadCommits()]);
      if (openDrawer) revisionDrawer.value = "history";
      editMode.value = false;
      selectedFact.value = null;
      cancelConnection();
    } catch {
      /* displayed */
    }
  }

  /**
   * 从关系面板显式提交当前全部有效修订草稿至正式库。
   * @param {string} summary 提交摘要说明
   */
  async function commitRelationDraft(summary) {
    await commitDraft(summary, { openDrawer: false });
  }

  /**
   * 预览并确认将正式库反向恢复至指定历史提交哈希。
   * @param {string} targetHash 目标历史提交哈希
   */
  async function restoreVersion(targetHash) {
    if (!window.confirm(t('host.use.revision.workspace.restoring_creates_a_new_reversal_commit_and_keeps_the_revision_history_continue'))) return;
    try {
      const preview = await runRevisionAction(() =>
        revisionPost("/api/revisions/restore-preview", { target_hash: targetHash }),
      );
      if (!window.confirm(t('host.workspace.confirm_restore', {count:preview.operation_count}))) return;
      await runRevisionAction(() => revisionPost("/api/revisions/restore", { target_hash: targetHash }));
      await getRefreshData()(true);
      await Promise.all([getRefreshRevision()(), loadCommits()]);
    } catch {
      /* displayed */
    }
  }

  return {
    revisionState,
    draftVersion,
    revisionPreview,
    revisionDrawer,
    revisionError,
    revisionBusy,
    editMode,
    selectedFact,
    commits,
    connectionMode,
    connectSource,
    connectTarget,
    hierarchyReparentEnabled,
    hierarchyDragging,
    leftSettings,
    hierarchyProposal,
    hierarchyCandidates,
    hierarchyReparentError,
    hierarchyParentOptions,
    loadCommits,
    clearHierarchyProposal,
    loadHierarchyHistory,
    toggleHierarchyReparent,
    handleHierarchyReparent,
    chooseHierarchyParent,
    chooseHierarchyRelation,
    previewHierarchyReparent,
    addOperation,
    addRelationOperation,
    loadRelationHistory,
    workspaceAction,
    removeGroup,
    commitDraft,
    commitRelationDraft,
    restoreVersion,
  };
}
