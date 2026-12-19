import test from "node:test";
import assert from "node:assert/strict";
import {
  ANCIENT_ACCESS_TOOL,
  buildAncientAccessReply,
  buildRevisionAgentTurn,
  pendingAncientAccessRequest,
} from "../../src/domain/revision_agent_context.js";

const canvas = {
  entity: { id: 1860, title: "左藏库" },
  canvasYear: 1082,
  viewMode: "hierarchy",
};

test("手输通用问题不会带入画布实体、年份或快照", () => {
  const turn = buildRevisionAgentTurn({
    ...canvas,
    text: "三司有哪些职掌？",
    getViewSnapshot: () => assert.fail("通用问题不读取画布快照"),
  });
  assert.equal(turn.message, "三司有哪些职掌？");
  assert.deepEqual(turn.context, {});
});

test("显式挂载带入当前实体和截面，古籍开关只作用于构造的这一轮", () => {
  const turn = buildRevisionAgentTurn({
    ...canvas,
    text: "核查它的上级",
    attachEntity: true,
    allowAncient: true,
    getViewSnapshot(id, year) {
      assert.equal(id, 1860);
      assert.equal(year, 1082);
      return "当前截面直属上级机构";
    },
  });
  assert.deepEqual(turn.context, {
    entity_id: 1860,
    entity_title: "左藏库",
    year: 1082,
    view_mode: "hierarchy",
    view_snapshot: "当前截面直属上级机构",
    ancient_rag: true,
  });
  assert.deepEqual(buildRevisionAgentTurn({ ...canvas, text: "再查三司" }).context, {});
  assert.deepEqual(buildRevisionAgentTurn({ ...canvas, text: "再查三司", allowAncient: "true" }).context, {});
});

test("实体预设按预设实体和年份发送，绕开之前的时间线挂载", () => {
  const turn = buildRevisionAgentTurn({
    ...canvas,
    seed: { source: "timeline", entityId: 320, year: 1130, prompt: "先前选中的时间线" },
    preset: {
      prompt: "核查三司上级",
      entityId: 159,
      entityTitle: "三司",
      year: 1080,
      viewMode: "hierarchy",
    },
    getViewSnapshot(id, year) {
      assert.equal(id, 159);
      assert.equal(year, 1080);
      return "三司截面";
    },
  });
  assert.deepEqual(turn.context, {
    entity_id: 159,
    entity_title: "三司",
    year: 1080,
    view_mode: "hierarchy",
    view_snapshot: "三司截面",
  });
});

test("画布关系核查保留发起时的目标、年份和快照", () => {
  const turn = buildRevisionAgentTurn({
    ...canvas,
    seed: {
      source: "canvas_view",
      viewMode: "composition",
      entityId: 159,
      entityTitle: "三司",
      year: 1080,
      issueBadge: "编制视图 · R52",
      defaultMessage: "核查关系 R52",
      prompt: "R52 的类型、方向与引文",
      viewSnapshot: "1080 年三司编制截面",
    },
    getViewSnapshot: () => assert.fail("已有快照不读取改变后的画布"),
  });
  assert.equal(turn.message, "核查关系 R52");
  assert.deepEqual(turn.context, {
    entity_id: 159,
    entity_title: "三司",
    year: 1080,
    view_mode: "composition",
    timeline_badge: "编制视图 · R52",
    timeline_prompt: "R52 的类型、方向与引文",
    view_snapshot: "1080 年三司编制截面",
  });
});

test("时间线未载年份时不填入画布年份，检核保留自己的时间和问题编号", () => {
  const timelineTurn = buildRevisionAgentTurn({
    ...canvas,
    text: "所以当时是什么归属？",
    seed: { source: "timeline", entityId: 159, prompt: "无纪年记载" },
    getViewSnapshot: () => assert.fail("无纪年事件不读取当前年份快照"),
  });
  assert.equal(timelineTurn.context.entity_id, 159);
  assert.equal(timelineTurn.context.entity_title, "实体");
  assert.equal(timelineTurn.context.year, undefined);
  assert.equal(timelineTurn.context.timeline_prompt, "无纪年记载");
  const checkerTurn = buildRevisionAgentTurn({
    ...canvas,
    seed: {
      source: "checker",
      entityId: 159,
      entityTitle: "三司",
      year: 1079,
      issueId: "R1:159:1079",
      issueBadge: "冲突 · R1",
      prompt: "R1 检核记录",
    },
    getViewSnapshot(id, year) {
      assert.equal(id, 159);
      assert.equal(year, 1079);
      return "";
    },
  });
  assert.equal(checkerTurn.context.year, 1079);
  assert.equal(checkerTurn.context.checker_issue_id, "R1:159:1079");
  assert.equal(checkerTurn.context.checker_prompt, "R1 检核记录");
  assert.equal(checkerTurn.context.view_snapshot, undefined);
});

function request(id, status = "ancient_access_required") {
  return { id, type: "read_tool", tool: ANCIENT_ACCESS_TOOL, ok: true, result: { status } };
}

test("从历史会话恢复时仅能回答当前轮最新的古籍申请", () => {
  const recentRequest = request("rx3");
  const timeline = [
    { type: "user", text: "上一个问题" },
    request("rx1"),
    { type: "user", text: "核查左藏库在 1082 年的上级" },
    request("rx2"),
    recentRequest,
    { type: "assistant_text", text: "等待查古籍授权" },
  ];
  const restore = JSON.parse(JSON.stringify(timeline));
  assert.deepEqual(pendingAncientAccessRequest(restore), recentRequest);
  assert.equal(buildAncientAccessReply({ sessionId: "original", timeline: restore, requestId: "rx2", allow: true }), null);
  assert.equal(
    pendingAncientAccessRequest([...restore, { type: "user", text: "继续问另一个机构" }]),
    null,
  );
  const decided = { ...recentRequest, result: { ...recentRequest.result, decision: "granted" } };
  assert.equal(pendingAncientAccessRequest(restore.map((item) => item.id === "rx3" ? decided : item)), null);
});

test("同意和拒绝都绑定原申请，答复不会传入当前画布目标或快照", () => {
  const timeline = [{ type: "user", text: "之前的问题" }, request("rx1")];
  const context = { sessionId: "original", timeline, requestId: "rx1", ...canvas };
  const accepted = buildAncientAccessReply({ ...context, allow: true });
  const declined = buildAncientAccessReply({ ...context, allow: false });
  assert.equal(accepted.session_id, "original");
  assert.equal(declined.session_id, "original");
  assert.deepEqual(accepted.context, { ancient_request_id: "rx1", ancient_rag: true });
  assert.deepEqual(declined.context, { ancient_request_id: "rx1", ancient_rag_declined: true });
  assert.equal(buildAncientAccessReply(context), null);
});

test("沿革图元卡片发起的史官核查完整传递 fact_key、徽标、提示词与年份", () => {
  const turn = buildRevisionAgentTurn({
    ...canvas,
    seed: {
      source: "canvas_view",
      viewMode: "institution-evolution",
      entityId: 1,
      entityTitle: "三司",
      year: 993,
      factKey: "duty:DT:287:9:9:10",
      issueBadge: "沿革图元 · 机构同期共掌 · 分掌十道财赋",
      defaultMessage: "请结合《宋代官制辞典》，核查沿革图元「机构同期共掌 · 分掌十道财赋」",
      prompt: "【沿革图元核查上下文】\n- factKey：duty:DT:287:9:9:10",
      viewSnapshot: "",
    },
    getViewSnapshot: () => "",
  });
  assert.equal(turn.context.entity_id, 1);
  assert.equal(turn.context.year, 993);
  assert.equal(turn.context.fact_key, "duty:DT:287:9:9:10");
  assert.equal(turn.context.timeline_badge, "沿革图元 · 机构同期共掌 · 分掌十道财赋");
  assert.ok(turn.context.timeline_prompt.includes("DT:287:9:9:10"));
  assert.ok(turn.message.includes("分掌十道财赋"));
});
