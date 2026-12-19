export const ANCIENT_ACCESS_TOOL = "request_ancient_access";

export function revisionAgentTarget({ seed, preset, entity, attachEntity, canvasYear } = {}) {
  const scope = preset || seed;
  if (!scope && !attachEntity) return null;

  const id = Number(scope ? scope.entityId : entity?.id);
  const validId = Number.isSafeInteger(id) && id > 0 ? id : null;
  const title = scope?.entityTitle || (validId === Number(entity?.id) ? entity?.title : "") || "实体";
  return { id: validId, title, year: (scope ? scope.year : canvasYear) ?? null };
}

export function buildRevisionAgentTurn({
  text,
  seed,
  preset,
  entity,
  attachEntity,
  viewMode,
  canvasYear,
  getViewSnapshot,
  allowAncient = false,
} = {}) {
  const activeSeed = preset ? null : seed;
  const message = String(preset?.prompt ?? text ?? "").trim()
    || activeSeed?.defaultMessage
    || (activeSeed?.issueBadge ? `请核查并修正：${activeSeed.issueBadge}` : "");
  if (!message) return null;

  const target = revisionAgentTarget({ seed: activeSeed, preset, entity, attachEntity, canvasYear });
  const scope = preset || activeSeed;
  const context = {};
  const contextChips = [];
  if (target?.id != null) {
    context.entity_id = target.id;
    context.entity_title = target.title;
    contextChips.push(`${target.title} (#${target.id})`);
  }
  if (target?.year != null) {
    context.year = target.year;
    contextChips.push(`${target.year}年`);
  }
  const targetView = scope?.viewMode || viewMode;
  if (target && targetView) context.view_mode = targetView;

  if (activeSeed) {
    const seedKind = ["timeline", "canvas_view"].includes(activeSeed.source) ? "timeline" : "checker";
    if (activeSeed.issueBadge) {
      context[`${seedKind}_badge`] = activeSeed.issueBadge;
      contextChips.push(activeSeed.issueBadge);
    }
    if (activeSeed.prompt) context[`${seedKind}_prompt`] = activeSeed.prompt;
    if (activeSeed.factKey) context.fact_key = activeSeed.factKey;
    if (seedKind === "checker" && activeSeed.issueId) context.checker_issue_id = activeSeed.issueId;
  }

  let snapshot = String(scope?.viewSnapshot || "").trim();
  // 历史条目的年份与画布停驻年份不同，回调仅在截面一致时提供实时快照。
  if (!snapshot && target?.id != null && targetView === viewMode && (!activeSeed || target.year != null)) {
    snapshot = String(getViewSnapshot?.(target.id, target.year) || "").trim();
  }
  if (snapshot) context.view_snapshot = snapshot;
  if (allowAncient === true) context.ancient_rag = true;
  return { message, context, contextChips };
}

export function pendingAncientAccessRequest(timeline) {
  let request = null;
  for (let i = timeline.length - 1; i >= 0; i -= 1) {
    const item = timeline[i];
    if (item.type === "user") return request?.result.decision ? null : request;
    if (!request
      && item.type === "read_tool"
      && item.tool === ANCIENT_ACCESS_TOOL
      && !item.running
      && item.ok === true
      && item.result?.status === "ancient_access_required") {
      request = item;
    }
  }
  return null;
}

export function buildAncientAccessReply({ sessionId, timeline, requestId, allow }) {
  if (typeof allow !== "boolean" || !sessionId || !requestId) return null;
  if (pendingAncientAccessRequest(timeline)?.id !== requestId) return null;
  return {
    session_id: sessionId,
    message: allow ? "同意查古籍，继续核查刚才的问题。" : "本次不查古籍，请继续处理刚才的问题。",
    context: {
      ancient_request_id: requestId,
      ...(allow ? { ancient_rag: true } : { ancient_rag_declined: true }),
    },
  };
}
