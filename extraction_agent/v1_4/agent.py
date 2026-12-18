"""V1.4 reuses V1's prompts, action parser and interactive tool calls."""
from copy import deepcopy
from pathlib import Path
import os
import sys

from dotenv import load_dotenv

# The original agent uses script-relative imports. Do not import its executable entry point.
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
try:
    from agent_state import AgentState, load_json_string
    from llm_client import SimpleLLMClient
finally:
    sys.path.remove(str(ROOT))

READ = ("search_dictionary", "add_atomic_fact", "remove_atomic_fact", "update_atomic_fact")
WRITE_BATCH = 9
WRITE = ("get_entity", "create_entity", "create_timepoint", "update_timepoint_attr",
         "create_timepoints_relationship", "upsert_entity_timepoint", "upsert_relationship",
         "create_fact", "append_citation")


def make_client():
    load_dotenv(ROOT / ".env")
    return SimpleLLMClient(model="gpt-6-sol", api_key=os.environ["SUB2API_API_KEY"],
                           base_url=os.environ.get("SUB2API_URL") or "https://sub2api.zywingspan.com/v1/chat/completions",
                           max_retries=4)


class ToolError(Exception):
    pass


class State(AgentState):
    write_results = None

    def validate_action_batch(self, calls, tools):
        if "upsert_entity_timepoint" in tools:
            if len(calls) > WRITE_BATCH:
                return f"本轮最多 {WRITE_BATCH} 次工具调用，请分批。"
            for call in calls:
                if not isinstance(call, dict) or not isinstance(call.get("parameters"), dict):
                    return "每个工具调用须提供 parameters 对象"
                params = call["parameters"]
                if call.get("tool") == "create_timepoint" and str(params.get("entity_id")) not in self._loaded_entity_ids():
                    return "create_timepoint 只能使用本轮开始前已加载的实体 ID"
                successor = params.get("succ_timepoint_id")
                if successor is not None and str(successor) not in self._loaded_timepoint_ids():
                    return "只能引用本轮开始前已加载的后继时间点 ID"
            # V1 uses this key only to enable its four-call cap. Keep its ID checks
            # on the entire list, including dependencies across relation groups.
            tools = {k: v for k, v in tools.items() if k != "upsert_entity_timepoint"}
        return super().validate_action_batch(calls, tools)

    def call_tool(self, call, tools):
        result = super().call_tool(call, tools)
        if self.write_results is not None and isinstance(call, dict) and call.get("tool") != "get_entity":
            name = call.get("tool")
            if name in ("upsert_relationship", "create_timepoints_relationship"):
                params = call.get("parameters", {})
                if name == "upsert_relationship":
                    pair = (params.get("subject_title"), params.get("object_title"))
                else:
                    pair = tuple(self.db.get_entity_by_id(tp["entity_id"])["title"] if tp else None
                                 for tp in (self.db.get_timepoint_by_id(params.get(key))
                                            for key in ("timepoint_id_1", "timepoint_id_2")))
                key = (params.get("relation_type"), *pair)
                if "\n失败" in result[0]:
                    self.pending_edges.add(key)
                else:
                    self.pending_edges.discard(key)
            self.write_results.append("\n失败" in result[0])
        return result

    def _record_build(self, table, target_id, quotation, action):
        # The graph writer attaches citations to each real target itself.
        return None

    def build_prompt_input_to_facts(self):
        prompt = super().build_prompt_input_to_facts()
        prompt = prompt.replace("；其中的别称另作别称事实保存。", "。").replace("任职方式、别称、制度时间点", "任职方式、制度时间点")
        return "\n".join(line for line in prompt.splitlines()
                         if not line.startswith(("   - 纯简称/别名也提取", "- 别称：保留名称"))) + (
            '\n不提取别称事实。仅当全文只有别称、没有任何制度事实时返回 {"action":"Alias Only"}。')

    def parse_cot(self, response, tools):
        if "add_atomic_fact" in tools and not self.atomic_facts.facts:
            try:
                result = load_json_string(response)
            except (ValueError, TypeError):
                result = None
            if isinstance(result, dict) and result.get("action") == "Alias Only":
                return True
        return super().parse_cot(response, tools)

    def build_prompt_facts_to_data(self):
        original = super().build_prompt_facts_to_data()
        original = original.replace("；别称用create_alias，不能跳过或挂首个时间点", "").replace("事实或别称上", "事实上")
        original = "\n".join(line for line in original.splitlines() if "create_alias" not in line)
        start = original.index("每轮只从「原子事实」")
        end = original.index("2. 关系两端就绪后", start)
        workflow = f"""每轮按原子事实顺序，尽量合并 6–{WRITE_BATCH} 次工具调用，最多 {WRITE_BATCH} 次。
1. 同一 action 数组可以连续完成多组关系。优先用 upsert_entity_timepoint 写端点，
   再按名称和纪年 upsert_relationship。复用已有端点。需新 ID 时等下一轮，修正失败项后继续。
   维护待写端点与待写关系列表，全部事实处理完再结束。只返回一个 JSON 对象。
"""
        return original[:start] + workflow + original[end:] + """
当前直接写入图谱。工具沿用上述名称和参数。跳过纯别称，不写别称或变通为时间点。create_entity、时间点、关系和职事都要附对应的连续逐字 quotation，
保留原字、标点和纪年。字段名和分隔符仅用于展示，quotation 只摘字段内容。event_type 用于生成事件，lifecycle_effect 单独提供。
明确建立、解除上下级关系时 relation_subtype 可填 attach、detach，编制对应 assign、revoke。静态记载不填动作。
以下为已查询的辞典原文，供逐字核对引文。
""" + self.loaded_dict_entries.get_merged_text()

    def atomic_tool(self, name):
        fn = getattr(self, "tool_" + name)

        def invoke(**params):
            before = deepcopy(self.loaded_data_items)
            try:
                with self.db.entry_transaction(citation=params.get("citation")):
                    result, out = fn(**params)
                    if isinstance(result, dict) and "error" in result:
                        raise ToolError(result["error"])
                    return result, out
            except Exception:
                self.loaded_data_items = before
                raise
        return invoke


def stage(state, client, *, writing=False, limit=40):
    tools = ({k: state.atomic_tool(k) for k in WRITE} if writing
             else {k: getattr(state, "tool_" + k) for k in READ})
    prompt = state.build_prompt_facts_to_data if writing else state.build_prompt_input_to_facts
    failed_write = False
    state.pending_edges = set()
    stalled = 0
    for n in range(1, limit + 1):
        state.write_results = [] if writing else None
        done = state.parse_cot(client.chat(prompt()), tools)
        if writing and (not done or failed_write or state.pending_edges):
            stalled = stalled + 1 if all(state.write_results) else 0
            if stalled >= 5:
                raise RuntimeError("连续五轮未成功写入，回滚该词条")
        if state.write_results:
            failed_write = any(state.write_results)
        if writing and done and (failed_write or state.pending_edges):
            state.cot.add_item({"role": "system", "type": "Error",
                                "content": f"写入失败，请核对反馈并修正后再结束。失败关系 {list(state.pending_edges)}"})
            continue
        if done:
            setattr(state, "finished_update" if writing else "finished_facts", True)
            return n
    raise RuntimeError(f"阶段 {2 if writing else 1} 超过 {limit} 轮")


def extract(db, client, key):
    state = State(db, "\n".join(db.get_dictionary_index()))
    state.prepare_new_round()
    state.append_input_entry(key)
    rounds = stage(state, client)
    return state, rounds


def process_entry(db, client, entry_id):
    with db.entry_transaction():
        entry = db.start_entry(entry_id)
        state, first = extract(db, client, f"{entry['title']}-{entry['page']}")
        if not state.atomic_facts.facts:
            return first, 0
        state.prepare_for_update()
        second = stage(state, client, writing=True, limit=100)
    return first, second
