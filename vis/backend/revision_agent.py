#!/usr/bin/env python3
"""面向宋代官制时序知识图谱的溯源驱动校订代理（`ScribeAgent` for Song Bureaucracy）。

核心原则（严格遵循 AGENTS.md 数据与写入边界）：
1. 工具预定义、强 Schema 约束：区分「只读溯源核查工具（inspect）」与「结构化修订提案工具（propose）」，
   禁止生成或执行任意 SQL。
2. 绝不直接写入正式数据库：所有修订提案均编译为 `RevisionStore.add_group` 兼容操作，
   须经人类专家在界面审阅 `before -> after` 差异与辞典原文依据并显式确认后，才写入修订草稿区预览与提交。
3. 完整溯源轨迹（Provenance Trace）：逐步记录 Plan / Thought / Tool Call / Observation / Citation Quote，
   支持全链路审计与 Mock 单元测试。
"""

from __future__ import annotations

from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import ssl
import subprocess
import sys
import tempfile
import threading
from typing import Any, Callable, Literal
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import HTTPSHandler, Request, build_opener
import uuid

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parent.parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from agent_memory import ADJUDICATION_STATUS_LABELS  # noqa: E402
from ancient_rag import (  # noqa: E402
    read_ancient_passage as rag_read_ancient_passage,
    search_ancient_sources as rag_search_ancient_sources,
    verify_quote_in_texts as rag_verify_quote_in_texts,
)
from evolution_atomic import (  # noqa: E402
    derive_relation_classification,
    derive_timepoint_classification,
    index_atomic_operations,
    match_relation_atomic_ops,
    match_timepoint_atomic_ops,
    read_atomic_operations,
)
from evidence_review import (  # noqa: E402
    DEEPSEEK_DEFAULT_MODEL,
    DEEPSEEK_OFFICIAL_URL,
    EvidenceReviewError,
    _NoRedirect,
    _load_dictionary_original,
    resolve_llm_config,
)
from formal_model_api import resolve_data_conflicts_from_conn  # noqa: E402
from v3_agent_adapter import (  # noqa: E402
    V3_SYSTEM_PROMPT_ADDENDUM,
    v3_compile_atomic_step,
    v3_get_entity_record,
    v3_openai_tools_payload,
    v3_propose_revision,
)
from v3_schema import detect_schema_version  # noqa: E402

DEFAULT_MAX_STEPS = 8
MAX_ALLOWED_STEPS = 12
MAX_RESPONSE_BYTES = 512 * 1024
LLM_TIMEOUT_SECONDS = 75

ALLOWED_ENTITY_INSERT_FIELDS = (
    "title",
    "type",
    "inst_category",
    "identity_note",
    "source_entry_id",
)

ALLOWED_ENTITY_UPDATE_FIELDS = (
    "title",
    "inst_category",
    "identity_note",
    "canonical_entity_id",
)

ALLOWED_TIMEPOINT_FIELDS = (
    "entity_id",
    "time",
    "raw_time",
    "event",
    "summary",
    "event_type",
    "lifecycle_effect",
    "duty_state",
    "change_group",
    "change_type",
    "change_review_status",
    "attr_category",
    "attr_officer_type",
    "attr_grade",
    "office_role",
    "personnel_track",
    "grade",
    "appointment_note",
)

ALLOWED_RELATIONSHIP_FIELDS = (
    "relation_type",
    "subject_tp_id",
    "object_tp_id",
    "subject_id",
    "object_id",
    "relation_subtype",
    "edge_action",
    "control_mode",
    "staff_role",
    "staff_type",
    "staff_quota",
    "quota_min",
    "quota_max",
    "quota_text",
    "quota_scope",
    "change_group",
    "change_type",
    "change_review_status",
)

ALLOWED_CITATION_FIELDS = (
    "target_table",
    "target_id",
    "dict_entry_id",
    "citation",
    "quotation",
    "source_doc_id",
)

ATOMIC_TABLES = ("Entities", "Timepoints", "Relationships", "Citations")
ATOMIC_ACTIONS = ("insert", "update", "delete")


class RevisionAgentError(RuntimeError):
    """数据校订 Agent 运行期受控异常。"""

    def __init__(self, message: str, *, code: str = "agent_error", status: int = 400):
        super().__init__(message)
        self.code = code
        self.status = status


def _read_env_file_vars() -> dict[str, str]:
    """只读读取本地忽略的 `.env` 文件键值（不打印、不落盘密钥）。"""
    out: dict[str, str] = {}
    for candidate in (REPO_ROOT / ".env", REPO_ROOT / "extraction_agent" / ".env", REPO_ROOT / "vis" / ".env"):
        if not candidate.exists():
            continue
        try:
            for line in candidate.read_text(encoding="utf-8", errors="ignore").splitlines():
                text = line.strip()
                if not text or text.startswith("#") or "=" not in text:
                    continue
                k, v = text.split("=", 1)
                key = k.strip()
                val = v.strip().strip('"').strip("'")
                if key and val and key not in out:
                    out[key] = val
        except OSError:
            continue
    return out


SUB2API_DEFAULT_URL = "https://sub2api.zywingspan.com/v1/chat/completions"
SUB2API_DEFAULT_MODEL = "gpt-6-sol"
DEFAULT_AGENT_LLM_PROVIDER = "deepseek"


def resolve_agent_llm_options() -> dict[str, Any]:
    """解析 Agent 使用的 OpenAI-compatible 端点、密钥、模型名及可选扩展参数。

    优先级（默认 `SONG_AGENT_LLM_PROVIDER=deepseek`，临时优先走 DeepSeek；设为 `sub2api` 可一键切回 GPT）：
    1. 显式 `SONG_AGENT_LLM_API_KEY`
    2. 按 `SONG_AGENT_LLM_PROVIDER` 选择 `DEEPSEEK_API_KEY`（`deepseek-chat`）或 `SUB2API_API_KEY`（`gpt-6-sol`），若首选未配置则自动回退另一方
    """
    env_vars = _read_env_file_vars()

    def _get(name: str, default: str = "") -> str:
        return (os.getenv(name) or env_vars.get(name) or default).strip()

    extra_body: dict[str, Any] = {}
    connect_ip = ""
    reasoning_effort = (_get("SONG_AGENT_LLM_REASONING_EFFORT") or "medium").lower()
    provider = (_get("SONG_AGENT_LLM_PROVIDER") or DEFAULT_AGENT_LLM_PROVIDER).lower()
    deepseek_key = _get("SONG_EVIDENCE_LLM_API_KEY") or _get("DEEPSEEK_API_KEY")
    sub2api_key = _get("SUB2API_API_KEY")

    def _use_deepseek() -> tuple[str, str, str]:
        return (
            deepseek_key,
            _get("SONG_AGENT_LLM_BASE_URL") or _get("SONG_EVIDENCE_LLM_BASE_URL") or _get("DEEPSEEK_BASE_URL") or DEEPSEEK_OFFICIAL_URL,
            _get("SONG_AGENT_LLM_MODEL") or _get("SONG_EVIDENCE_LLM_MODEL") or _get("DEEPSEEK_MODEL") or DEEPSEEK_DEFAULT_MODEL,
        )

    def _use_sub2api() -> tuple[str, str, str]:
        nonlocal connect_ip, extra_body
        mdl = _get("SONG_AGENT_LLM_MODEL") or _get("SUB2API_MODEL") or SUB2API_DEFAULT_MODEL
        connect_ip = _get("SUB2API_CONNECT_IP")
        if reasoning_effort not in ("", "off"):
            extra_body = {"reasoning_effort": reasoning_effort}
        return (
            sub2api_key,
            _get("SUB2API_URL") or SUB2API_DEFAULT_URL,
            mdl,
        )

    if _get("SONG_AGENT_LLM_API_KEY"):
        key = _get("SONG_AGENT_LLM_API_KEY")
        default_url = DEEPSEEK_OFFICIAL_URL if provider == "deepseek" else SUB2API_DEFAULT_URL
        default_mdl = DEEPSEEK_DEFAULT_MODEL if provider == "deepseek" else SUB2API_DEFAULT_MODEL
        base_url = _get("SONG_AGENT_LLM_BASE_URL") or default_url
        model = _get("SONG_AGENT_LLM_MODEL") or default_mdl
        connect_ip = _get("SONG_AGENT_LLM_CONNECT_IP")
        if (model.startswith("gpt-6") or model.startswith("gpt-5.6")) and reasoning_effort not in ("", "off"):
            extra_body = {"reasoning_effort": reasoning_effort}
    elif provider == "sub2api":
        if sub2api_key:
            key, base_url, model = _use_sub2api()
        else:
            key, base_url, model = _use_deepseek()
    else:
        if deepseek_key:
            key, base_url, model = _use_deepseek()
        elif sub2api_key:
            key, base_url, model = _use_sub2api()
        else:
            key, base_url, model = "", DEEPSEEK_OFFICIAL_URL, DEEPSEEK_DEFAULT_MODEL

    if not key:
        try:
            key, base_url, model = resolve_llm_config()
        except EvidenceReviewError as exc:
            raise RevisionAgentError(
                "尚未配置校订 Agent 大模型密钥（请设置 SUB2API_API_KEY 或 SONG_AGENT_LLM_API_KEY）",
                code="service_unavailable",
                status=503,
            ) from exc

    parsed = urlparse(base_url)
    if parsed.scheme != "https" and not (parsed.scheme == "http" and parsed.hostname in {"127.0.0.1", "localhost"}):
        raise RevisionAgentError("大模型服务 URL 必须为 HTTPS 或本机回环地址", code="service_unavailable", status=503)
    if not base_url.rstrip("/").endswith("/chat/completions"):
        base_url = base_url.rstrip("/") + "/chat/completions"
    return {
        "api_key": key,
        "base_url": base_url,
        "model": model,
        "extra_body": extra_body,
        "connect_ip": connect_ip,
    }


def resolve_agent_llm_config() -> tuple[str, str, str]:
    """解析 Agent 使用的 OpenAI-compatible 端点、密钥与模型名。"""
    opts = resolve_agent_llm_options()
    return opts["api_key"], opts["base_url"], opts["model"]


def agent_llm_status() -> dict[str, Any]:
    """返回 Agent 模型配置就绪态（绝不暴露密钥内容）。"""
    try:
        _, base_url, model = resolve_agent_llm_config()
        parsed = urlparse(base_url)
        return {"configured": True, "model": model, "host": parsed.netloc}
    except RevisionAgentError as exc:
        return {"configured": False, "model": "", "host": "", "message": str(exc)}


def _connect_ro(path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def _combine_dict_entry_text(text: Any, fields_raw: Any) -> tuple[str, dict[str, str]]:
    """合并辞典表 `text` 与 JSON `fields` 分栏（职源与沿革、职掌、编制、别称等），返回完整原文与结构化分栏。"""
    parts: list[str] = []
    lead = str(text or "").strip()
    if lead:
        parts.append(lead)
    parsed_fields: dict[str, str] = {}
    if fields_raw:
        try:
            obj = json.loads(fields_raw) if isinstance(fields_raw, str) else fields_raw
            if isinstance(obj, dict):
                for k, v in obj.items():
                    ks = str(k or "").strip()
                    vs = str(v or "").strip()
                    if ks and vs:
                        parsed_fields[ks] = vs
                        parts.append(f"【{ks}】{vs}")
        except ValueError:
            raw_f = str(fields_raw).strip()
            if raw_f:
                parts.append(raw_f)
    return "\n".join(parts), parsed_fields


def _table_exists(conn: sqlite3.Connection, table: str) -> bool:
    return conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone() is not None


def _table_cols(conn: sqlite3.Connection, table: str) -> set[str]:
    if not _table_exists(conn, table):
        return set()
    return {str(r[1]) for r in conn.execute(f'PRAGMA table_info("{table}")')}


# ---------------------------------------------------------------------------
# 预定义工具目录（ScribeAgent：只读溯源工具 + 写前沙盒预检的结构化修订/结案提案工具）
# ---------------------------------------------------------------------------

_ANCIENT_LOOKUP_TOOLS = {"lookup_ancient_sources", "read_ancient_passage"}
_ANCIENT_REQUEST_TOOL = "request_ancient_access"
_ANCIENT_ACCESS_REQUIRED = "ancient_access_required"
_ANCIENT_REQUEST_STALE_MESSAGE = "这条古籍查阅申请已失效，请回到最新消息继续。"
_AncientAccess = Literal["offer", "granted", "declined", "closed"]


TOOL_SPECS: list[dict[str, Any]] = [
    {
        "name": "search_entities",
        "label": "检索机构/官职实体",
        "category": "inspect",
        "description": "按名称或别称检索宋代机构或官职实体，返回实体 ID、类型、类别及 canonical_entity_id 归并状态。",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "机构或官职名称关键词"},
                "entity_type": {"type": "string", "enum": ["机构", "官职", ""], "description": "可选，限定实体类型"},
                "limit": {"type": "integer", "description": "最多返回条数，默认 12"},
            },
            "required": ["query"],
        },
    },
    {
        "name": "get_entity_record",
        "label": "读取实体记录与关联词条索引",
        "category": "inspect",
        "description": "读取指定实体的完整结构化记录：基本信息、别称、职掌、时间点（含规范年份与逐字引文）、关联关系边（含关系自身引文、25细类与两端时间点年份）、冲突记录，以及该实体涉及的全部《宋代官制辞典》关联词条索引（dict_entry_id/词条名/页码，不含全文，便于按需加载）。",
        "parameters": {
            "type": "object",
            "properties": {
                "entity_id": {"type": "integer", "description": "实体 ID"},
            },
            "required": ["entity_id"],
        },
    },
    {
        "name": "read_dictionary_entry",
        "label": "按需读取辞典词条原文",
        "category": "inspect",
        "description": "按 dict_entry_id（推荐，零歧义）、词条名 title 或 entity_id 按需读取《宋代官制辞典》单条完整原文；若按词条名未精确命中，会返回相近候选词条索引供继续选择。",
        "parameters": {
            "type": "object",
            "properties": {
                "dict_entry_id": {"type": "integer", "description": "推荐：辞典词条 ID（来自 get_entity_record 的 related_dict_entries / citations 或 search_dictionary）"},
                "title": {"type": "string", "description": "可选：辞典词条名称（如 尚药局、殿中省、勾院）"},
                "entity_id": {"type": "integer", "description": "可选：按实体 ID 自动定位同名辞典词条"},
            },
        },
    },
    {
        "name": "search_dictionary",
        "label": "全文检索《宋代官制辞典》",
        "category": "inspect",
        "description": "在整部《宋代官制辞典》的词条名与正文中按关键词检索跨词条互见线索，仅返回命中的 dict_entry_id、词条名、页码与上下文摘要片段；确认相关后再按需调用 read_dictionary_entry 精读全文。",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "检索关键词（如机构名、官职名、年号或关键史实短语）"},
                "limit": {"type": "integer", "description": "最多返回命中数，默认 10，最大 20"},
            },
            "required": ["query"],
        },
    },
    {
        "name": _ANCIENT_REQUEST_TOOL,
        "label": "申请查阅古籍",
        "category": "permission",
        "description": "当辞典和会话内已有材料不足以回答问题时，向用户说明具体待核事实并申请本轮查阅古籍。此调用结束本轮，等待用户决定。",
        "parameters": {
            "type": "object",
            "properties": {
                "reason": {"type": "string", "description": "一句话说明现有材料的缺口和要用古籍核实的事实"},
            },
            "required": ["reason"],
        },
    },
    {
        "name": "lookup_ancient_sources",
        "label": "检索《宋史》《宋会要》一手古籍 RAG",
        "category": "inspect",
        "description": "当《宋代官制辞典》记载含糊（如仅作宋初/元丰后、多上级先后不明、分合存废歧义）或需核实是否史料未载时，在《宋史》（职官志、食货志、选举志）与修订版《宋会要辑稿》（职官全79卷、食货70卷、仪制、选举）旁路索引库中按实体专目、关键词与目标年份窗口检索候选段落摘要；命中后可调用 read_ancient_passage 精读完整原文及相邻编年上下文。",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "检索关键词或待考证史实短语（兼容旧参数名 text）"},
                "text": {"type": "string", "description": "兼容旧参数名：等同于 query"},
                "entity_hint": {"type": "string", "description": "推荐：目标机构或官职名（如 左藏库、太府寺、在京榷货务），用于机构小目与正文强锚定"},
                "year_hint": {"type": "integer", "description": "可选：目标公历年份（如 1015、1082），结合卷内年号状态机对相近年份编年条提权"},
                "book": {"type": "string", "description": "可选：限定古籍范围（如 宋史、宋会要、宋史职官志、宋会要职官、宋会要食货）"},
                "locator": {"type": "string", "description": "可选：卷次或小目定位（如 职官二七、食货五一、卷165）"},
                "limit": {"type": "integer", "description": "最多返回条数，默认 8，最大 15"},
            },
        },
    },
    {
        "name": "read_ancient_passage",
        "label": "精读古籍原文及相邻编年上下文",
        "category": "inspect",
        "description": "按 lookup_ancient_sources 返回的 passage_id 读取单条《宋史》或《宋会要辑稿》完整逐字原文，并自动携带同卷前后相邻编年条（补齐《宋会要》省略的年号主语与上下文）。拟新增古籍 Citations 作为修订依据前必须先调用本工具并从 raw_text 逐字摘录。",
        "parameters": {
            "type": "object",
            "properties": {
                "passage_id": {"type": "integer", "description": "必填：来自 lookup_ancient_sources 命中结果的 passage_id"},
                "neighbor_window": {"type": "integer", "description": "可选：携带同卷前后相邻段落条数，默认 1，最大 3"},
            },
            "required": ["passage_id"],
        },
    },
    {
        "name": "list_conflicts",
        "label": "查询冲突与裁决台账",
        "category": "inspect",
        "description": "查询指定实体或全局的 DataConflicts 与 Stage 5 ConflictAdjudications 冲突裁决记录。",
        "parameters": {
            "type": "object",
            "properties": {
                "entity_id": {"type": "integer", "description": "可选，限定实体 ID"},
            },
        },
    },
    {
        "name": "check_entity_invariants",
        "label": "运行草稿态 R1-R16 可绘制性复检",
        "category": "inspect",
        "description": "对指定机构子图在当前最新状态（含已写入草稿）上运行完整 R1–R16 绘前可绘制性不变量检核器，返回当前剩余冲突（error）与待核（warning）清单。适合在执行 WRITE 后作为 Observe State Changes 验证修改是否真正消除了告警且无回归。",
        "parameters": {
            "type": "object",
            "properties": {
                "entity_id": {"type": "integer", "description": "根机构实体 ID（如 602 御药院、1758 户部勾院）"},
            },
            "required": ["entity_id"],
        },
    },
    {
        "name": "propose_revision",
        "label": "提交原子校订事务提案",
        "category": "propose",
        "description": (
            "在单个原子事务组（DraftGroup）中组合四张核心表（Entities / Timepoints / Relationships / Citations）"
            "的正交增改删原语（insert / update / delete）。支持在 insert 步骤绑定符号临时 ID（如 'tmp:new_ent'、'tmp:tp_1'）"
            "并在同事务后续步骤的外键（entity_id / subject_tp_id / object_tp_id / target_id）中直接引用。"
            "严格执行零静默丢证不变量：删除任何仍挂有 Citations / Timepoints / Relationships 的记录前，"
            "必须在同事务前序步骤中先用 Citations.update / Timepoints.update / Relationships.update 无损迁移，或显式 delete。"
            "重要外键契约：Relationships 连接的是 Timepoints 主键，修改 Timepoints.entity_id 会将该时间点挂载的全部 attached_relationships 一并改挂至新实体；"
            "仅在整条时间点确属同名混记/重抽归并时才迁移 entity_id，若只是修正关系类型或细类（如把误标的机构改名改为并入既有机构或上下级机构），请直接修改 Relationships。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "title": {
                    "type": "string",
                    "description": "面向历史学者阅读的简明中文标题（10~24字，直接写机构名与动作，如：合并熙宁五年七月在京榷货务改名的重复记录；严禁塞入 R7、R3892、#2711 等内部编号或英文字段名）",
                },
                "reason": {
                    "type": "string",
                    "description": "面向人类读者的大白话校订说明（严格控制在 2~3 句、40~100 字以内）：只用自然中文写清①《宋代官制辞典》哪一页哪一条怎么记的、②本次怎么合并或修正。严禁出现任何英文表名/字段名（如 canonical_entity_id、quotation、dict_entry_id、lifecycle_effect）、内部行号（如 #28926、#13149、R3892）、检核代号（如 R7、R16），也严禁写『此次仅修…不触碰…不声称已经处理…』等免责套话（具体技术字段与 ID 已由卡片上方 ops 列表展示，切勿在理由中复读）。",
                },
                "ops": {
                    "type": "array",
                    "description": "按拓扑顺序在同一原子事务中依次执行的四表正交原语列表（至少 1 步）",
                    "items": {
                        "type": "object",
                        "properties": {
                            "table": {
                                "type": "string",
                                "enum": ["Entities", "Timepoints", "Relationships", "Citations"],
                                "description": "目标核心表",
                            },
                            "action": {
                                "type": "string",
                                "enum": ["insert", "update", "delete"],
                                "description": "正交动作类型",
                            },
                            "id": {
                                "type": ["integer", "string"],
                                "description": "update/delete 必填目标主键（整数或同事务前序定义的 'tmp:<name>'）；insert 可选定义 'tmp:<name>' 供后续步骤引用",
                            },
                            "values": {
                                "type": "object",
                                "description": (
                                    "insert/update 的字段键值对象（delete 省略）。各字段封闭枚举：\n"
                                    "- Entities={title, type(机构|官职), inst_category(内廷机构|中央机构|路级机构|州县机构|军队机构|null), identity_note, canonical_entity_id}\n"
                                    "- Timepoints={entity_id, time, event, lifecycle_effect(activate|preserve|attest|deactivate|ignore), event_type, duty_state, change_group, change_type(设置|复置|罢废|机构改名|机构改置|并入既有机构|合成新机构|分出独立机构|整体拆分为新机构|划为下属|转为独立|改隶|多头统属|机构兼管|增置职位|省罢职位|员额增减|官职改称|职位分拆|职位合并|职掌扩大|职掌收窄|机构职事移交|非变化), office_role, personnel_track, grade, appointment_note}\n"
                                    "- Relationships={relation_type(前后演变|上下级机构|编制隶属|兼管), subject_tp_id, object_tp_id, edge_action(evolve|attach|detach|assign|revoke|attest), change_type(按relation_type严格相容：前后演变允许[机构改名|机构改置|并入既有机构|合成新机构|分出独立机构|整体拆分为新机构|官职改称|职位合并|职位分拆|机构职事移交|官职职事移交|非变化]；上下级机构允许[划为下属|转为独立|改隶|多头统属|非变化]；兼管允许[机构兼管|官职兼领与复专|非变化]；编制隶属允许[增置职位|省罢职位|改为兼领|官职归属变更|员额增减|非变化]), control_mode, staff_role, quota_text, quota_min, quota_max, quota_scope}\n"
                                    "  [端点类型与固定方向契约] 上下级机构=上级机构(subject)→下级机构(object)（无环DAG，禁连官职）；编制隶属=所属机构(subject)→官职(object)（含统领长官/使臣如“某库隶某使”、监官、属官与吏额；若遇官职→机构被误标为上下级机构，必须原地update为机构→官职的编制隶属并设staff_role，严禁直接delete丢掉关系）；前后演变=同类型前身(subject)→同类型后继(object)；兼管=同类型机构→机构(机构兼管)或官职→官职(官职兼领与复专)。\n"
                                    "- Citations={target_table(Entities|Timepoints|Relationships), target_id, citation, quotation, dict_entry_id}"
                                ),
                            },
                        },
                        "required": ["table", "action"],
                    },
                },
            },
            "required": ["title", "reason", "ops"],
        },
    },
    {
        "name": "propose_adjudication",
        "label": "标记史料未载结案状态",
        "category": "propose",
        "description": (
            "当查尽《宋代官制辞典》与古籍关联库后，确认告警是因史料本身未载具体月日、年份或存在史料异说导致，"
            "且数据库现有记录已忠实原文时，严禁编造日期或删改史料；应调用此工具生成『史料未载结案标记』卡片"
            "供人工确认后写入旁路裁决表（绝不修改正式史料库与修订草稿区）。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "issue_id": {
                    "type": "string",
                    "description": "待结案检核项 ID（来自 check_entity_invariants 返回的 id 或界面上下文挂载的 issue_id，如 R13:clash:5149:1075.00）",
                },
                "entity_id": {
                    "type": "integer",
                    "description": "所属实体 Entities.id",
                },
                "rule_code": {
                    "type": "string",
                    "description": "可选，规则代号（如 R13、R5，默认自 issue_id 前缀提取）",
                },
                "status": {
                    "type": "string",
                    "enum": ["unrecorded_in_sources", "intra_year_order_unrecorded", "historical_ambiguity"],
                    "description": "结案状态编码：unrecorded_in_sources（史料未载）/ intra_year_order_unrecorded（同年先后·月日未载）/ historical_ambiguity（史料异说并存）",
                },
                "title": {
                    "type": "string",
                    "description": "面向历史学者阅读的简明中文标题（10~24字，如：杂卖场熙宁八年复置月份史料未载·维持原记录；严禁内部 ID 或英文字段名）",
                },
                "reason": {
                    "type": "string",
                    "description": "2~3句通顺大白话说明：辞典与古籍库实查结果是什么、为何现有记录已忠实原文且不能编造或删改",
                },
                "checked_sources": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "必须非空：列出已完成核查的《宋代官制辞典》页码词条及古籍关联库检索范围",
                },
            },
            "required": ["issue_id", "entity_id", "status", "title", "reason", "checked_sources"],
        },
    },
]

TOOL_SPEC_BY_NAME = {spec["name"]: spec for spec in TOOL_SPECS}


def list_agent_tools() -> list[dict[str, Any]]:
    """返回给前端展示的预定义工具目录摘要。"""
    return [
        {
            "name": s["name"],
            "label": s["label"],
            "category": s["category"],
            "description": s["description"],
        }
        for s in TOOL_SPECS
    ]


def _ancient_access_for_context(context: dict[str, Any]) -> _AncientAccess:
    if context.get("ancient_rag_declined") is True:
        return "declined"
    return "granted" if context.get("ancient_rag") is True else "offer"


def _openai_tools_payload(ancient_access: _AncientAccess = "offer") -> list[dict[str, Any]]:
    return [
        {
            "type": "function",
            "function": {
                "name": s["name"],
                "description": s["description"],
                "parameters": s["parameters"],
            },
        }
        for s in TOOL_SPECS
        if (s["name"] not in _ANCIENT_LOOKUP_TOOLS or ancient_access == "granted")
        and (s["name"] != _ANCIENT_REQUEST_TOOL or ancient_access == "offer")
    ]


def _messages_for_ancient_access(
    messages: list[dict[str, Any]], ancient_access: _AncientAccess,
) -> list[dict[str, Any]]:
    # 当前轮权限只加入本次请求，不进入持久化对话历史。
    guidance = {
        "offer": "古籍查阅尚未开启。先使用辞典和已读证据；确有史料缺口时调用 `request_ancient_access`，说明要核实什么，并等待用户决定。",
        "granted": "用户已开启本轮古籍查阅。需要时调用 `lookup_ancient_sources` 检索，再通过 `read_ancient_passage` 阅读原文。新增古籍引用须从所读原文逐字摘录。",
        "declined": "用户本轮已拒绝查阅古籍。直接依据已有证据回答，说明具体缺口，不重复申请。",
        "closed": "本次续跑只依据已有证据和最新草稿状态。需要补查的事实可在结论中说明。",
    }[ancient_access]
    return [{**messages[0], "content": f"{messages[0]['content']}\n\n【当前轮古籍查阅】\n{guidance}"}, *messages[1:]]


def _prioritize_ancient_access_request(
    tool_calls: list[dict[str, Any]], ancient_access: _AncientAccess,
) -> list[dict[str, Any]]:
    if ancient_access == "offer":
        for call in tool_calls:
            if (call.get("function") or {}).get("name") == _ANCIENT_REQUEST_TOOL:
                # 申请是一个等待用户决定的边界。丢弃与申请同时提出的操作。
                return [call]
    return tool_calls


# ---------------------------------------------------------------------------
# 工具执行器（仅只读查询 + 内存提案收集，绝不直接改库）
# ---------------------------------------------------------------------------

def _resolve_default_ancient_rag_db() -> Path | None:
    env_p = os.environ.get("SONG_ANCIENT_RAG_DB", "").strip()
    if env_p:
        cand = Path(env_p).expanduser()
        return cand if cand.exists() else None
    default_p = REPO_ROOT / "data" / "runtime" / "historical_sources_rag.db"
    return default_p if default_p.exists() else None


def _ancient_book(label: str) -> str:
    c = (label or "").replace("會", "会").replace("輯", "辑")
    if "宋会要" in c or "会要辑稿" in c:
        return "宋会要"
    return "宋史" if "宋史" in c else ""


def _passage_texts(result: dict) -> list[tuple[str, str]]:
    book = _ancient_book(result.get("book") or result.get("citation_label"))
    return [(book, row["raw_text"]) for row in [result, *(result.get("context_passages") or [])]
            if book and isinstance(row, dict) and row.get("raw_text")]


def _extract_ancient_texts_from_messages(messages: list[dict[str, Any]]) -> list[tuple[str, str]]:
    texts = []
    reads = set()
    for m in messages:
        if m.get("role") == "assistant":
            reads.update(call["id"] for call in m.get("tool_calls") or []
                         if call.get("id") and (call.get("function") or {}).get("name") == "read_ancient_passage")
        if m.get("role") != "tool" or m.get("tool_call_id") not in reads:
            continue
        content = m.get("content")
        if not isinstance(content, str) or ("raw_text" not in content and "snippet" not in content):
            continue
        try:
            obj = json.loads(content)
        except Exception:
            continue
        if not isinstance(obj, dict) or not obj.get("ok"):
            continue
        texts.extend(_passage_texts(obj))
    return texts


class AgentToolbox:
    """绑定只读（支持叠加草稿态预览库）数据库连接的工具执行环境，记录全部提案供人工确认。"""

    def __init__(
        self,
        entries_db: Path,
        dict_db: Path,
        dict_table: str = "chapter1t12",
        revision_store: Any = None,
        source_links_db: Path | None = None,
        ancient_rag_db: Path | None = ...,  # type: ignore[assignment]
        evolution_loader: Callable[[int], bytes] | None = None,
        sandbox_evolution_loader: Callable[[Path, int], bytes] | None = None,
        memory_store: Any = None,
        context_entity_id: int | None = None,
        retrieved_ancient_texts: list[tuple[str, str]] | None = None,
        ancient_access: _AncientAccess = "offer",
    ):
        self.entries_db = Path(entries_db)
        self.dict_db = Path(dict_db)
        self.dict_table = dict_table
        self.revision_store = revision_store
        self.source_links_db = Path(source_links_db) if source_links_db else None
        self.ancient_access = ancient_access
        if ancient_access != "granted":
            self.ancient_rag_db = None
        elif ancient_rag_db is ...:
            self.ancient_rag_db = _resolve_default_ancient_rag_db()
        else:
            self.ancient_rag_db = Path(ancient_rag_db) if ancient_rag_db else None
        self.evolution_loader = evolution_loader
        self.sandbox_evolution_loader = sandbox_evolution_loader
        self.memory_store = memory_store
        self.context_entity_id = context_entity_id
        self.proposals: list[dict[str, Any]] = []
        self._retrieved_ancient_texts = list(retrieved_ancient_texts or [])
        self._preflight_warned_sigs: set[tuple[str, ...]] = set()
        self._draft_cache_key: str | None = None
        self._draft_cache_path: Path | None = None
        self._schema_version_cache: int | None = None

    def _is_v3_db(self) -> bool:
        if self._schema_version_cache is not None:
            return self._schema_version_cache == 3
        if self.revision_store is not None and getattr(self.revision_store, "schema_version", None) == 3:
            self._schema_version_cache = 3
            return True
        try:
            with closing(_connect_ro(self.entries_db)) as conn:
                self._schema_version_cache = detect_schema_version(conn)
        except sqlite3.Error:
            self._schema_version_cache = 2
        return self._schema_version_cache == 3

    def _effective_entries_db(self) -> Path:
        """若修订工作区存在生效草稿，返回物化后的只读草稿预览库，确保 WRITE 后 READ 能观察到最新状态。"""
        if self.revision_store is None or not hasattr(self.revision_store, "draft_key"):
            return self.entries_db
        dkey = self.revision_store.draft_key()
        if not dkey:
            self._draft_cache_key = None
            return self.entries_db
        if self._draft_cache_key == dkey and self._draft_cache_path and self._draft_cache_path.exists():
            return self._draft_cache_path
        tmp_dir = Path(tempfile.gettempdir()) / "song-prov-agent-draft-views"
        tmp_dir.mkdir(parents=True, exist_ok=True)
        dest = tmp_dir / f"draft_{dkey}.db"
        if not dest.exists():
            ok = self.revision_store.write_draft_database(dest)
            if not ok:
                return self.entries_db
        self._draft_cache_key = dkey
        self._draft_cache_path = dest
        return dest

    def _open_entries(self) -> sqlite3.Connection:
        return _connect_ro(self._effective_entries_db())

    def _fetch_timepoint_snapshot(self, conn: sqlite3.Connection, timepoint_id: int) -> dict[str, Any] | None:
        tp_cols = _table_cols(conn, "Timepoints")
        if "raw_time" in tp_cols:
            row = conn.execute(
                """
                SELECT t.id, t.entity_id, e.title AS entity_title, t.event_id,
                       t.raw_time, t.summary, t.lifecycle_effect, t.duty_state,
                       t.office_role, t.personnel_track, t.grade,
                       nt.year_start, nt.year_end, nt.month, nt.day, nt.time_type
                FROM Timepoints t
                LEFT JOIN Entities e ON e.id = t.entity_id
                LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
                WHERE t.id = ?
                """,
                (timepoint_id,),
            ).fetchone()
            if row is None:
                return None
            all_aos = read_atomic_operations(conn)
            _, aos_by_tp, aos_by_ev = index_atomic_operations(all_aos)
            ops = match_timepoint_atomic_ops(int(row["id"]), int(row["entity_id"]), row["event_id"], aos_by_tp, aos_by_ev)
            ev_type, cg, ct, rev = derive_timepoint_classification(ops, row["lifecycle_effect"])
            return {
                "id": int(row["id"]),
                "entity_id": int(row["entity_id"]),
                "entity_title": row["entity_title"] or "",
                "time": row["raw_time"] or "",
                "event": row["summary"] or "",
                "lifecycle_effect": row["lifecycle_effect"] or "attest",
                "duty_state": row["duty_state"] or "",
                "event_type": ev_type,
                "change_group": cg,
                "change_type": ct,
                "change_review_status": rev,
                "attr_officer_type": row["office_role"] or "",
                "attr_system": row["personnel_track"] or "",
                "attr_grade": row["grade"] or "",
                "year_start": row["year_start"],
                "year_end": row["year_end"],
                "time_type": row["time_type"] or "",
            }
        row = conn.execute(
            """
            SELECT t.*, e.title AS entity_title, nt.year_start, nt.year_end, nt.time_type
            FROM Timepoints t
            LEFT JOIN Entities e ON e.id = t.entity_id
            LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
            WHERE t.id = ?
            """,
            (timepoint_id,),
        ).fetchone()
        return dict(row) if row is not None else None

    def _fetch_relationship_snapshot(self, conn: sqlite3.Connection, relation_id: int) -> dict[str, Any] | None:
        rel_cols = _table_cols(conn, "Relationships")
        s_col = "subject_tp_id" if "subject_tp_id" in rel_cols else "subject_id"
        o_col = "object_tp_id" if "object_tp_id" in rel_cols else "object_id"
        row = conn.execute(
            f"""
            SELECT r.*, ts.entity_id AS s_eid, es.title AS s_title, ts.raw_time AS s_time,
                   to_.entity_id AS o_eid, eo.title AS o_title, to_.raw_time AS o_time
            FROM Relationships r
            JOIN Timepoints ts ON ts.id = r.{s_col}
            JOIN Timepoints to_ ON to_.id = r.{o_col}
            LEFT JOIN Entities es ON es.id = ts.entity_id
            LEFT JOIN Entities eo ON eo.id = to_.entity_id
            WHERE r.id = ?
            """,
            (relation_id,),
        ).fetchone()
        if row is None:
            return None
        d = dict(row)
        if "subject_tp_id" in rel_cols:
            all_aos = read_atomic_operations(conn)
            aos_by_rel, _, aos_by_ev = index_atomic_operations(all_aos)
            ops = match_relation_atomic_ops(
                int(d["id"]), d.get("event_id"), d["relation_type"], int(d["s_eid"]), int(d["o_eid"]), aos_by_rel, aos_by_ev
            )
            rsub, sc, cg, ct, rev = derive_relation_classification(d["relation_type"], ops)
            d["relation_subtype"] = rsub
            d["subtype_code"] = sc
            d["change_group"] = cg
            d["change_type"] = ct
            d["change_review_status"] = rev
            d["subject_id"] = int(d["subject_tp_id"])
            d["object_id"] = int(d["object_tp_id"])
        return d

    def _build_evidence_payload(self, citation: str | None, quotation: str | None) -> list[dict[str, Any]]:
        cit = (citation or "").strip()
        quo = (quotation or "").strip()
        if not cit and not quo:
            return []
        return [{
            "mode": "new",
            "citation": cit or "人工/代理校订依据",
            "quotation": quo,
            "note": "由数据校订代理回溯生成",
            "conflict_flag": 0,
        }]

    def execute(self, name: str, arguments: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
        """执行指定预定义工具，返回 `(observation_dict, provenance_quotes)`。"""
        if name not in TOOL_SPEC_BY_NAME:
            return {"ok": False, "error": f"未知工具：{name}"}, []
        args = arguments if isinstance(arguments, dict) else {}
        if name in _ANCIENT_LOOKUP_TOOLS and self.ancient_access != "granted":
            return {"ok": False, "code": "ANCIENT_ACCESS_REQUIRED", "error": "本轮未开启古籍查阅。"}, []
        if name == _ANCIENT_REQUEST_TOOL:
            if self.ancient_access != "offer":
                return {"ok": False, "code": "ANCIENT_ACCESS_REQUEST_UNAVAILABLE", "error": "本轮无需申请古籍查阅。"}, []
            reason = args.get("reason")
            reason = reason.strip()[:300] if isinstance(reason, str) else ""
            return {
                "ok": True,
                "status": _ANCIENT_ACCESS_REQUIRED,
                "reason": reason or "辞典记载不足，需要查阅古籍核实。",
            }, []
        if name == "search_entities":
            return self._tool_search_entities(args)
        if name == "get_entity_record":
            return self._tool_get_entity_record(args)
        if name == "read_dictionary_entry":
            return self._tool_read_dictionary_entry(args)
        if name == "search_dictionary":
            return self._tool_search_dictionary(args)
        if name == "lookup_ancient_sources":
            return self._tool_lookup_ancient_sources(args)
        if name == "read_ancient_passage":
            return self._tool_read_ancient_passage(args)
        if name == "list_conflicts":
            return self._tool_list_conflicts(args)
        if name == "check_entity_invariants":
            return self._tool_check_entity_invariants(args)
        if name == "propose_revision":
            return self._tool_propose_revision(args)
        if name == "propose_adjudication":
            return self._tool_propose_adjudication(args)
        return {"ok": False, "error": f"工具未实现：{name}"}, []

    # ---- 只读溯源工具实现 ----

    def _tool_search_entities(self, args: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
        query = str(args.get("query") or "").strip()
        entity_type = str(args.get("entity_type") or "").strip()
        limit = max(1, min(30, int(args.get("limit") or 12)))
        if not query:
            return {"ok": False, "error": "query 不能为空"}, []
        with closing(self._open_entries()) as conn:
            ent_cols = _table_cols(conn, "Entities")
            ce_expr = "e.canonical_entity_id" if "canonical_entity_id" in ent_cols else "e.id AS canonical_entity_id"
            ic_expr = "e.inst_category" if "inst_category" in ent_cols else "NULL AS inst_category"
            params: list[Any] = [f"%{query}%"]
            where = "e.title LIKE ?"
            if entity_type in ("机构", "官职"):
                where += " AND e.type = ?"
                params.append(entity_type)
            rows = [
                dict(r)
                for r in conn.execute(
                    f"""
                    SELECT e.id, e.title, e.type, {ce_expr}, {ic_expr}
                    FROM Entities e
                    WHERE {where}
                    ORDER BY CASE WHEN e.title = ? THEN 0 ELSE 1 END, length(e.title), e.id
                    LIMIT ?
                    """,
                    (*params, query, limit),
                ).fetchall()
            ]
            if _table_exists(conn, "EntityAliases") and len(rows) < limit:
                seen = {r["id"] for r in rows}
                alias_rows = conn.execute(
                    f"""
                    SELECT DISTINCT e.id, e.title, e.type, {ce_expr}, {ic_expr}, a.alias
                    FROM EntityAliases a
                    JOIN Entities e ON e.id = a.entity_id
                    WHERE a.alias LIKE ?
                    LIMIT ?
                    """,
                    (f"%{query}%", limit),
                ).fetchall()
                for r in alias_rows:
                    if r["id"] not in seen and (not entity_type or r["type"] == entity_type):
                        seen.add(r["id"])
                        rows.append(dict(r))
        return {"ok": True, "count": len(rows), "entities": rows[:limit]}, []

    def _lookup_dict_entries_meta(self, entry_ids: list[int]) -> dict[int, dict[str, Any]]:
        """批量查询辞典词条元数据（id/title/catalog/page/字数，不含全文，供按需加载索引）。"""
        ids = sorted({int(i) for i in entry_ids if isinstance(i, int) or (isinstance(i, str) and i.isdigit())})
        if not ids or not self.dict_db.exists():
            return {}
        out: dict[int, dict[str, Any]] = {}
        try:
            with closing(_connect_ro(self.dict_db)) as dconn:
                dcols = _table_cols(dconn, self.dict_table)
                f_sel = ", fields" if "fields" in dcols else ", '' AS fields"
                ph = ",".join("?" for _ in ids)
                for r in dconn.execute(
                    f'SELECT id, title, catalog, page, text{f_sel} FROM "{self.dict_table}" WHERE id IN ({ph})',
                    ids,
                ):
                    full_txt, _ = _combine_dict_entry_text(r["text"], r["fields"])
                    out[int(r["id"])] = {
                        "dict_entry_id": int(r["id"]),
                        "title": r["title"] or "",
                        "catalog": r["catalog"] or "",
                        "page": r["page"] or "",
                        "text_len": len(full_txt),
                    }
        except sqlite3.Error:
            return {}
        return out

    def _find_dict_entries_by_titles(self, titles: list[str]) -> list[dict[str, Any]]:
        clean = [t.strip() for t in titles if t and t.strip()]
        if not clean or not self.dict_db.exists():
            return []
        try:
            with closing(_connect_ro(self.dict_db)) as dconn:
                dcols = _table_cols(dconn, self.dict_table)
                f_sel = ", fields" if "fields" in dcols else ", '' AS fields"
                ph = ",".join("?" for _ in clean)
                out = []
                for r in dconn.execute(
                    f'SELECT id, title, catalog, page, text{f_sel} FROM "{self.dict_table}" WHERE title IN ({ph})',
                    clean,
                ):
                    full_txt, _ = _combine_dict_entry_text(r["text"], r["fields"])
                    out.append({
                        "dict_entry_id": int(r["id"]),
                        "title": r["title"] or "",
                        "catalog": r["catalog"] or "",
                        "page": r["page"] or "",
                        "text_len": len(full_txt),
                    })
                return out
        except sqlite3.Error:
            return []

    def _tool_get_entity_record(self, args: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
        if self._is_v3_db():
            return v3_get_entity_record(self, args)
        try:
            entity_id = int(args["entity_id"])
        except (KeyError, TypeError, ValueError):
            return {"ok": False, "error": "需要有效的整数 entity_id"}, []
        with closing(self._open_entries()) as conn:
            ent = conn.execute("SELECT * FROM Entities WHERE id = ?", (entity_id,)).fetchone()
            if ent is None:
                return {"ok": False, "error": f"实体 {entity_id} 不存在"}, []
            ent_dict = dict(ent)
            tp_cols = _table_cols(conn, "Timepoints")
            rel_cols = _table_cols(conn, "Relationships")
            cite_cols = _table_cols(conn, "Citations")
            has_dict_entry_col = "dict_entry_id" in cite_cols
            s_col = "subject_tp_id" if "subject_tp_id" in rel_cols else "subject_id"
            o_col = "object_tp_id" if "object_tp_id" in rel_cols else "object_id"
            time_col = "raw_time" if "raw_time" in tp_cols else "time"
            sum_col = "summary" if "summary" in tp_cols else "event"

            all_aos = read_atomic_operations(conn) if "subject_tp_id" in rel_cols else []
            aos_by_rel, aos_by_tp, aos_by_ev = index_atomic_operations(all_aos)

            # 1) 别称
            aliases = []
            alias_ids: list[int] = []
            if _table_exists(conn, "EntityAliases"):
                for a in conn.execute(
                    "SELECT id, alias, kind, period FROM EntityAliases WHERE entity_id = ? ORDER BY id",
                    (entity_id,),
                ):
                    alias_ids.append(int(a["id"]))
                    aliases.append({
                        "alias": a["alias"] or "",
                        "kind": a["kind"] or "",
                        "period": a["period"] or "",
                    })

            # 2) 时间点（最多 100 条）
            tp_rows = conn.execute(
                f"""
                SELECT t.*, nt.year_start, nt.year_end, nt.month, nt.day, nt.time_type, nt.sort_order
                FROM Timepoints t
                LEFT JOIN NormalizedTimes nt ON nt.timepoint_id = t.id
                WHERE t.entity_id = ?
                ORDER BY nt.sort_order IS NULL, nt.sort_order, t.id
                LIMIT 100
                """,
                (entity_id,),
            ).fetchall()

            tp_ids = [int(r["id"]) for r in tp_rows]
            event_ids: set[int] = {int(r["event_id"]) for r in tp_rows if r["event_id"] is not None}

            # 3) 关系（最多 120 条）
            rel_rows = conn.execute(
                f"""
                SELECT r.*, ts.entity_id AS s_eid, es.title AS s_title, ts.{time_col} AS s_time,
                       nts.year_start AS s_year_start, nts.year_end AS s_year_end, nts.time_type AS s_time_type,
                       to_.entity_id AS o_eid, eo.title AS o_title, to_.{time_col} AS o_time,
                       nto.year_start AS o_year_start, nto.year_end AS o_year_end, nto.time_type AS o_time_type
                FROM Relationships r
                JOIN Timepoints ts ON ts.id = r.{s_col}
                JOIN Timepoints to_ ON to_.id = r.{o_col}
                LEFT JOIN Entities es ON es.id = ts.entity_id
                LEFT JOIN Entities eo ON eo.id = to_.entity_id
                LEFT JOIN NormalizedTimes nts ON nts.timepoint_id = ts.id
                LEFT JOIN NormalizedTimes nto ON nto.timepoint_id = to_.id
                WHERE ts.entity_id = ? OR to_.entity_id = ?
                ORDER BY COALESCE(nts.sort_order, nto.sort_order, 999999999), r.id
                LIMIT 120
                """,
                (entity_id, entity_id),
            ).fetchall()
            rel_ids = [int(r["id"]) for r in rel_rows]
            for r in rel_rows:
                if "event_id" in r.keys() and r["event_id"] is not None:
                    event_ids.add(int(r["event_id"]))

            # 4) 职掌（最多 30 条）
            duties = []
            duty_assign_ids: list[int] = []
            if _table_exists(conn, "DutyAssignments") and _table_exists(conn, "Duties"):
                for d in conn.execute(
                    f"""
                    SELECT da.id, da.action, da.is_shared, da.scope_note, da.timepoint_id,
                           du.canonical_name, du.category, t.{time_col} AS raw_time
                    FROM DutyAssignments da
                    JOIN Duties du ON du.id = da.duty_id
                    LEFT JOIN Timepoints t ON t.id = da.timepoint_id
                    WHERE da.entity_id = ?
                    ORDER BY da.id
                    LIMIT 30
                    """,
                    (entity_id,),
                ):
                    duty_assign_ids.append(int(d["id"]))
                    duties.append({
                        "duty": d["canonical_name"] or "",
                        "category": d["category"] or "",
                        "action": d["action"] or "",
                        "time": d["raw_time"] or "",
                        "scope_note": d["scope_note"] or "",
                    })

            # 5) 批量读取 Timepoints / Relationships / Entities / Aliases / Events / DutyAssignments 的 Citations（均携带 Citations.id 一等主键）
            tp_cites: dict[int, list[dict[str, Any]]] = {}
            rel_cites: dict[int, list[dict[str, Any]]] = {}
            ent_cites: dict[int, list[dict[str, Any]]] = {}
            dict_entry_counts: dict[int, int] = {}
            dict_entry_roles: dict[int, set[str]] = {}

            def _record_dict_ref(deid: Any, role: str) -> None:
                if deid is None:
                    return
                try:
                    did = int(deid)
                except (TypeError, ValueError):
                    return
                if did <= 0:
                    return
                dict_entry_counts[did] = dict_entry_counts.get(did, 0) + 1
                dict_entry_roles.setdefault(did, set()).add(role)

            if cite_cols:
                de_select = ", dict_entry_id" if has_dict_entry_col else ""

                def _fetch_cites(table_name: str, ids: list[int], role: str, bucket: dict[int, list[dict[str, Any]]] | None = None) -> None:
                    if not ids:
                        return
                    ph = ",".join("?" for _ in ids)
                    for c in conn.execute(
                        f"SELECT id, target_id, citation, quotation{de_select} FROM Citations WHERE target_table = ? AND target_id IN ({ph}) ORDER BY id",
                        (table_name, *ids),
                    ):
                        deid = c["dict_entry_id"] if has_dict_entry_col else None
                        _record_dict_ref(deid, role)
                        if bucket is not None:
                            item: dict[str, Any] = {
                                "id": int(c["id"]),
                                "citation": c["citation"] or "",
                                "quotation": c["quotation"] or "",
                            }
                            if deid is not None:
                                item["dict_entry_id"] = int(deid)
                            bucket.setdefault(int(c["target_id"]), []).append(item)

                _fetch_cites("Timepoints", tp_ids, "timepoint_evidence", tp_cites)
                _fetch_cites("Relationships", rel_ids, "relation_evidence", rel_cites)
                _fetch_cites("Entities", [entity_id], "entity_evidence", ent_cites)
                _fetch_cites("EntityAliases", alias_ids, "alias_evidence", None)
                _fetch_cites("Events", sorted(event_ids), "event_evidence", None)
                _fetch_cites("DutyAssignments", duty_assign_ids, "duty_evidence", None)

            timepoints = []
            quotes: list[str] = []
            for r in tp_rows:
                rd = dict(r)
                tid = int(rd["id"])
                if "subject_tp_id" in rel_cols:
                    ops = match_timepoint_atomic_ops(tid, entity_id, rd.get("event_id"), aos_by_tp, aos_by_ev)
                    ev_type, cg, ct, rev = derive_timepoint_classification(ops, rd.get("lifecycle_effect"))
                else:
                    ev_type = rd.get("event_type") or "record"
                    cg = rd.get("change_group") or "非变化"
                    ct = rd.get("change_type") or "非变化"
                    rev = rd.get("change_review_status") or ""
                c_list = tp_cites.get(tid, [])
                for c in c_list[:1]:
                    qtxt = f"{c.get('citation') or ''}：{c.get('quotation') or ''}".strip("：")
                    if qtxt:
                        quotes.append(qtxt)
                tp_entry: dict[str, Any] = {
                    "id": tid,
                    "time": rd.get(time_col) or "",
                    "event": rd.get(sum_col) or "",
                    "lifecycle_effect": rd.get("lifecycle_effect") or "attest",
                    "duty_state": rd.get("duty_state") or "",
                    "event_type": ev_type,
                    "change_group": cg,
                    "change_type": ct,
                    "year_start": rd.get("year_start"),
                    "year_end": rd.get("year_end"),
                    "time_type": rd.get("time_type") or "",
                    "citations": c_list,
                }
                if rd.get("event_id") is not None:
                    tp_entry["event_id"] = int(rd["event_id"])
                if rd.get("office_role"):
                    tp_entry["office_role"] = rd["office_role"]
                if rd.get("grade"):
                    tp_entry["grade"] = rd["grade"]
                timepoints.append(tp_entry)

            relationships = []
            for r in rel_rows:
                rd = dict(r)
                rid = int(rd["id"])
                if "subject_tp_id" in rel_cols:
                    ops = match_relation_atomic_ops(
                        rid, rd.get("event_id"), rd["relation_type"], int(rd["s_eid"]), int(rd["o_eid"]), aos_by_rel, aos_by_ev
                    )
                    rsub, sc, cg, ct, _ = derive_relation_classification(rd["relation_type"], ops)
                else:
                    rsub = rd.get("relation_subtype")
                    sc = None
                    cg = rd.get("change_group") or "非变化"
                    ct = rd.get("change_type") or "非变化"
                rc_list = rel_cites.get(rid, [])
                rel_entry: dict[str, Any] = {
                    "id": rid,
                    "subject_tp_id": int(rd[s_col]),
                    "object_tp_id": int(rd[o_col]),
                    "subject_entity": f"{rd['s_title']}({rd['s_eid']})",
                    "object_entity": f"{rd['o_title']}({rd['o_eid']})",
                    "subject_time": rd.get("s_time") or "",
                    "subject_year": rd.get("s_year_start"),
                    "subject_time_type": rd.get("s_time_type") or "",
                    "object_time": rd.get("o_time") or "",
                    "object_year": rd.get("o_year_start"),
                    "object_time_type": rd.get("o_time_type") or "",
                    "relation_type": rd["relation_type"],
                    "relation_subtype": rsub,
                    "subtype_code": sc,
                    "change_group": cg,
                    "change_type": ct,
                    "edge_action": rd.get("edge_action"),
                    "control_mode": rd.get("control_mode") or "",
                    "staff_role": rd.get("staff_role") or rd.get("staff_type") or "",
                    "quota_text": rd.get("quota_text") or "",
                    "citations": rc_list,
                }
                if rd.get("event_id") is not None:
                    rel_entry["event_id"] = int(rd["event_id"])
                relationships.append(rel_entry)

            tp_attached: dict[int, list[dict[str, Any]]] = {}
            for rel_entry in relationships:
                s_tp = int(rel_entry["subject_tp_id"])
                o_tp = int(rel_entry["object_tp_id"])
                base_meta = {
                    "id": rel_entry["id"],
                    "relation_type": rel_entry["relation_type"],
                    "edge_action": rel_entry.get("edge_action"),
                    "change_type": rel_entry.get("change_type") or "",
                }
                tp_attached.setdefault(s_tp, []).append({
                    **base_meta,
                    "role": "subject",
                    "peer_tp_id": o_tp,
                    "peer_entity": rel_entry["object_entity"],
                })
                tp_attached.setdefault(o_tp, []).append({
                    **base_meta,
                    "role": "object",
                    "peer_tp_id": s_tp,
                    "peer_entity": rel_entry["subject_entity"],
                })
            for tp_entry in timepoints:
                tp_entry["attached_relationships"] = tp_attached.get(int(tp_entry["id"]), [])

            conflicts = [
                c
                for c in resolve_data_conflicts_from_conn(conn)
                if c.get("entityId") == entity_id or entity_id in (c.get("participantEntityIds") or [])
            ][:15]

        # 6) 聚合关联辞典词条索引（仅元数据，不含全文，由 Agent 按需调用 read_dictionary_entry）
        meta_by_id = self._lookup_dict_entries_meta(list(dict_entry_counts.keys()))
        title_hits = self._find_dict_entries_by_titles([ent_dict["title"], *[a["alias"] for a in aliases]])
        for th in title_hits:
            did = th["dict_entry_id"]
            if did not in meta_by_id:
                meta_by_id[did] = th
            role = "primary_entry" if th["title"] == ent_dict["title"] else "alias_entry"
            dict_entry_roles.setdefault(did, set()).add(role)

        related_dict_entries = []
        for did, meta in meta_by_id.items():
            roles = sorted(dict_entry_roles.get(did) or set())
            related_dict_entries.append({
                **meta,
                "roles": roles,
                "citation_count": dict_entry_counts.get(did, 0),
            })
        related_dict_entries.sort(
            key=lambda x: (
                0 if "primary_entry" in x["roles"] else 1,
                -int(x["citation_count"]),
                int(x["dict_entry_id"]),
            )
        )

        return {
            "ok": True,
            "entity": {
                "id": ent_dict["id"],
                "title": ent_dict["title"],
                "type": ent_dict["type"],
                "canonical_entity_id": ent_dict.get("canonical_entity_id", ent_dict["id"]),
                "inst_category": ent_dict.get("inst_category"),
                "identity_note": ent_dict.get("identity_note"),
                "aliases": aliases,
                "citations": ent_cites.get(entity_id, []),
            },
            "related_dict_entries": related_dict_entries[:25],
            "timepoints": timepoints,
            "relationships": relationships,
            "duties": duties,
            "conflicts": conflicts,
        }, quotes[:4]

    def _tool_read_dictionary_entry(self, args: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
        dict_entry_id = args.get("dict_entry_id")
        title = str(args.get("title") or "").strip()
        if dict_entry_id is None and not title and args.get("entity_id") is not None:
            with closing(self._open_entries()) as conn:
                row = conn.execute("SELECT title FROM Entities WHERE id = ?", (int(args["entity_id"]),)).fetchone()
                if row:
                    title = str(row["title"] or "").strip()
        if dict_entry_id is None and not title:
            return {"ok": False, "error": "请提供 dict_entry_id、title 或有效的 entity_id"}, []

        row = None
        candidates: list[dict[str, Any]] = []
        if self.dict_db.exists():
            try:
                with closing(_connect_ro(self.dict_db)) as dconn:
                    dcols = _table_cols(dconn, self.dict_table)
                    f_sel = ", fields" if "fields" in dcols else ", '' AS fields"
                    if dict_entry_id is not None:
                        row = dconn.execute(
                            f'SELECT id, title, catalog, page, text{f_sel} FROM "{self.dict_table}" WHERE id = ?',
                            (int(dict_entry_id),),
                        ).fetchone()
                    if row is None and title:
                        row = dconn.execute(
                            f'SELECT id, title, catalog, page, text{f_sel} FROM "{self.dict_table}" WHERE title = ? LIMIT 1',
                            (title,),
                        ).fetchone()
                    if row is None and title:
                        # 未精确命中时提供相近候选索引，供 Agent 按需选择
                        where_fields = " OR fields LIKE ?" if "fields" in dcols else ""
                        params_c: list[Any] = [f"%{title}%", f"%{title}%"]
                        if "fields" in dcols:
                            params_c.append(f"%{title}%")
                        params_c.append(f"%{title}%")
                        for cand in dconn.execute(
                            f"""
                            SELECT id, title, catalog, page, text{f_sel}
                            FROM "{self.dict_table}"
                            WHERE title LIKE ? OR text LIKE ?{where_fields}
                            ORDER BY CASE WHEN title LIKE ? THEN 0 ELSE 1 END, length(title), id
                            LIMIT 8
                            """,
                            params_c,
                        ):
                            ctext, _ = _combine_dict_entry_text(cand["text"], cand["fields"])
                            candidates.append({
                                "dict_entry_id": int(cand["id"]),
                                "title": cand["title"] or "",
                                "catalog": cand["catalog"] or "",
                                "page": cand["page"] or "",
                                "text_len": len(ctext),
                            })
            except (sqlite3.Error, ValueError):
                row = None

        if row is not None:
            full_text, parsed_fields = _combine_dict_entry_text(row["text"], row["fields"])
            entry_title = str(row["title"] or title)
            page = str(row["page"] or "")
            catalog = str(row["catalog"] or "")
            excerpt = full_text[:280] + ("…" if len(full_text) > 280 else "")
            cite_head = f"《宋代官制辞典》{f'第{page}页' if page else ''}“{entry_title}”条"
            return {
                "ok": True,
                "found": True,
                "dict_entry_id": int(row["id"]),
                "title": entry_title,
                "catalog": catalog,
                "page": page,
                "text_len": len(full_text),
                "text": full_text[:8000],
                "fields": parsed_fields,
                "truncated": len(full_text) > 8000,
            }, [f"{cite_head}：{excerpt}"]

        # 兼容回退（如测试用极简辞典表不含 id/catalog/page 列）
        if title:
            fallback_text = _load_dictionary_original(self.dict_db, self.dict_table, title)
            if fallback_text:
                excerpt = fallback_text[:280] + ("…" if len(fallback_text) > 280 else "")
                return {
                    "ok": True,
                    "found": True,
                    "title": title,
                    "text_len": len(fallback_text),
                    "text": fallback_text[:8000],
                    "truncated": len(fallback_text) > 8000,
                }, [f"《宋代官制辞典》“{title}”条：{excerpt}"]

        return {
            "ok": True,
            "found": False,
            "dict_entry_id": dict_entry_id,
            "title": title,
            "text": "",
            "candidates": candidates,
        }, []

    def _tool_search_dictionary(self, args: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
        query = str(args.get("query") or "").strip()
        if not query:
            return {"ok": False, "error": "query 不能为空"}, []
        limit = max(1, min(20, int(args.get("limit") or 10)))
        if not self.dict_db.exists():
            return {"ok": False, "error": "辞典数据库不可用"}, []
        hits: list[dict[str, Any]] = []
        try:
            with closing(_connect_ro(self.dict_db)) as dconn:
                dcols = _table_cols(dconn, self.dict_table)
                has_fields = "fields" in dcols
                f_sel = ", fields" if has_fields else ", '' AS fields"
                where_fields = " OR fields LIKE ?" if has_fields else ""
                params: list[Any] = [f"%{query}%", f"%{query}%"]
                if has_fields:
                    params.append(f"%{query}%")
                params.extend([query, f"%{query}%", limit])
                for r in dconn.execute(
                    f"""
                    SELECT id, title, catalog, page, text{f_sel}
                    FROM "{self.dict_table}"
                    WHERE title LIKE ? OR text LIKE ?{where_fields}
                    ORDER BY CASE WHEN title = ? THEN 0 WHEN title LIKE ? THEN 1 ELSE 2 END, length(title), id
                    LIMIT ?
                    """,
                    params,
                ):
                    text, _ = _combine_dict_entry_text(r["text"], r["fields"])
                    pos = text.find(query)
                    if pos >= 0:
                        start = max(0, pos - 45)
                        end = min(len(text), pos + len(query) + 95)
                        snippet = ("…" if start > 0 else "") + text[start:end] + ("…" if end < len(text) else "")
                    else:
                        snippet = text[:140] + ("…" if len(text) > 140 else "")
                    hits.append({
                        "dict_entry_id": int(r["id"]),
                        "title": r["title"] or "",
                        "catalog": r["catalog"] or "",
                        "page": r["page"] or "",
                        "text_len": len(text),
                        "snippet": snippet,
                    })
        except sqlite3.Error as exc:
            return {"ok": False, "error": f"辞典检索失败：{exc}"}, []
        return {"ok": True, "query": query, "count": len(hits), "entries": hits}, []

    def _tool_lookup_ancient_sources(self, args: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
        query = str(args.get("query") or args.get("text") or "").strip()
        entity_hint = str(args.get("entity_hint") or "").strip()
        book = str(args.get("book") or "").strip()
        locator = str(args.get("locator") or "").strip()
        year_raw = args.get("year_hint")
        year_hint: int | None = None
        if year_raw is not None and str(year_raw).strip().lstrip("-").isdigit():
            year_hint = int(str(year_raw).strip())
        limit = int(args.get("limit") or 8)
        if not query and not entity_hint:
            return {"ok": False, "error": "query（或 text）与 entity_hint 不能同时为空"}, []

        # 优先走体例感知《宋史》+《宋会要辑稿》古籍 RAG 旁路索引库
        if self.ancient_rag_db and self.ancient_rag_db.exists():
            res = rag_search_ancient_sources(
                self.ancient_rag_db,
                query,
                entity_hint=entity_hint,
                year_hint=year_hint,
                book=book,
                locator=locator,
                limit=limit,
            )
            if not res.get("ok"):
                return res, []
            matches = res.get("matches") or []
            quotes: list[str] = []
            for m in matches:
                if isinstance(m, dict):
                    snip = str(m.get("snippet") or "").strip("…")
                    if len(quotes) < 3 and snip:
                        quotes.append(f"{m.get('citation_label') or m.get('book') or ''}：{snip[:180]}".strip("："))
            return {"ok": True, "query": query or entity_hint, "result": res}, quotes

        # 回退旧版辞典引文回显旁路库（当环境未构建古籍 RAG 旁路库时）
        if not self.source_links_db or not self.source_links_db.exists():
            return {"ok": False, "error": "当前服务未挂载古籍 RAG 索引库或原文关联库"}, []
        try:
            from source_linking.service import lookup as lookup_source_links  # type: ignore

            try:
                res = lookup_source_links(self.source_links_db, query, book, locator)
            except Exception:
                if book or locator:
                    res = lookup_source_links(self.source_links_db, query, "", "")
                else:
                    raise
        except Exception as exc:
            return {"ok": False, "error": f"古籍关联查询失败：{exc}"}, []
        matches = (res.get("matches") or res.get("items")) if isinstance(res, dict) else []
        quotes = []
        if isinstance(matches, list):
            for m in matches[:3]:
                if isinstance(m, dict):
                    src = " ".join(x for x in (m.get("book"), m.get("locator")) if x)
                    seg = str(m.get("text") or m.get("snippet") or "")[:200]
                    if seg:
                        quotes.append(f"{src}：{seg}".strip("："))
        return {"ok": True, "query": query, "result": res}, quotes

    def _tool_read_ancient_passage(self, args: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
        if args.get("passage_id") is None:
            return {"ok": False, "error": "passage_id 不能为空"}, []
        if not self.ancient_rag_db or not self.ancient_rag_db.exists():
            return {"ok": False, "error": "当前服务未挂载古籍 RAG 索引库"}, []
        try:
            pid = int(args["passage_id"])
        except Exception:
            return {"ok": False, "error": f"非法 passage_id：{args.get('passage_id')}"}, []
        win = int(args.get("neighbor_window") if args.get("neighbor_window") is not None else 1)
        res = rag_read_ancient_passage(self.ancient_rag_db, pid, neighbor_window=win)
        if not res.get("ok"):
            return res, []
        raw_t = str(res.get("raw_text") or "")
        self._retrieved_ancient_texts.extend(_passage_texts(res))
        quotes = [f"{res.get('citation_label') or ''}：{raw_t[:220]}".strip("：")] if raw_t else []
        return res, quotes

    def _tool_list_conflicts(self, args: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
        entity_id = int(args["entity_id"]) if args.get("entity_id") is not None else None
        with closing(self._open_entries()) as conn:
            conflicts = resolve_data_conflicts_from_conn(conn)
            if entity_id is not None:
                conflicts = [
                    c for c in conflicts
                    if c.get("entityId") == entity_id or entity_id in (c.get("participantEntityIds") or [])
                ]
            adjudications = []
            if _table_exists(conn, "ConflictAdjudications"):
                cid_set = {c["id"] for c in conflicts}
                for row in conn.execute("SELECT * FROM ConflictAdjudications ORDER BY case_key"):
                    if entity_id is None or row["conflict_id"] in cid_set:
                        adjudications.append(dict(row))
        return {
            "ok": True,
            "conflicts": conflicts[:20],
            "adjudications": adjudications[:20],
        }, []

    def _run_invariant_report_on_bytes(self, raw_bytes: bytes) -> tuple[dict[str, Any] | None, set[int], str | None]:
        """对单个沿革图 JSON 字节流运行前端同源 R1-R16 检核脚本，返回 `(report, covered_org_ids, error)`。"""
        script_path = REPO_ROOT / "vis" / "frontend" / "scripts" / "check_evolution_data.mjs"
        if not script_path.exists():
            return None, set(), "缺少检核脚本 check_evolution_data.mjs"
        raw_buf = raw_bytes if isinstance(raw_bytes, bytes) else str(raw_bytes).encode("utf-8")
        try:
            proc = subprocess.run(
                ["node", str(script_path), "--stdin"],
                input=raw_buf,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=20,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            return None, set(), f"运行 R1-R16 检核器失败：{exc}"
        if proc.returncode != 0:
            err_txt = proc.stderr.decode("utf-8", errors="ignore").strip()[:240]
            return None, set(), f"检核器返回错误：{err_txt or proc.returncode}"
        try:
            report = json.loads(proc.stdout.decode("utf-8"))
        except ValueError as exc:
            return None, set(), f"检核器输出 JSON 解析失败：{exc}"

        covered_org_ids: set[int] = set()
        topo_orgs = (report.get("clusterTopology") or {}).get("orgs") if isinstance(report, dict) else None
        if isinstance(topo_orgs, list):
            for org in topo_orgs:
                oid = org.get("id") if isinstance(org, dict) else None
                if isinstance(oid, int):
                    covered_org_ids.add(oid)
        if not covered_org_ids:
            try:
                raw_obj = json.loads(raw_buf.decode("utf-8"))
                data_obj = raw_obj.get("data") or raw_obj.get("payload") or raw_obj
                for org in data_obj.get("orgs") or []:
                    oid = org.get("id") if isinstance(org, dict) else None
                    if isinstance(oid, int):
                        covered_org_ids.add(oid)
            except Exception:
                pass
        return report, covered_org_ids, None

    def _run_raw_invariant_report(self, entity_id: int) -> tuple[dict[str, Any] | None, str | None]:
        """在指定机构子图上运行前端同源 R1-R16 检核脚本并返回原始报告。"""
        if self.evolution_loader is None:
            return None, "当前运行环境未启用草稿态沿革图检核器"
        try:
            raw_bytes = self.evolution_loader(entity_id)
        except Exception as exc:
            return None, f"构建机构 #{entity_id} 沿革数据包失败：{exc}"
        report, _, err = self._run_invariant_report_on_bytes(raw_bytes)
        return report, err

    def _tool_check_entity_invariants(self, args: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
        try:
            entity_id = int(args["entity_id"])
        except (KeyError, TypeError, ValueError):
            return {"ok": False, "error": "需要有效的整数 entity_id"}, []
        report, err = self._run_raw_invariant_report(entity_id)
        if err is not None or report is None:
            return {"ok": False, "error": err or "检核器未返回结果"}, []
        adj_map = (
            self.memory_store.get_adjudication_map()
            if self.memory_store is not None and hasattr(self.memory_store, "get_adjudication_map")
            else {}
        )
        raw_items = report.get("items") or []
        compact_items = []
        active_errors = 0
        active_warnings = 0
        adjudicated_count = 0
        for it in raw_items:
            iid = str(it.get("id") or "")
            adj = adj_map.get(it.get("adjudicationKey"))
            if adj is not None:
                adjudicated_count += 1
            elif it.get("severity") == "error":
                active_errors += 1
            elif it.get("severity") == "warning":
                active_warnings += 1
            if len(compact_items) < 25:
                entry = {
                    "id": iid,
                    "ruleCode": it.get("ruleCode") or "",
                    "rule": it.get("rule") or "",
                    "ruleLabel": it.get("ruleLabel") or "",
                    "severity": it.get("severity") or "",
                    "timeLabel": it.get("timeLabel") or "",
                    "title": it.get("title") or "",
                    "detail": it.get("detail") or "",
                    "entityId": it.get("entityId"),
                    "relationIds": it.get("relationIds") or [],
                    "timepointIds": it.get("timepointIds") or [],
                }
                if adj is not None:
                    entry["adjudication"] = {
                        "status": adj["status"],
                        "status_label": adj["status_label"],
                        "title": adj["title"],
                        "reason": adj["reason"],
                    }
                compact_items.append(entry)
        return {
            "ok": True,
            "entity_id": entity_id,
            "root_title": report.get("rootTitle") or "",
            "summary": {
                "total": active_errors + active_warnings,
                "errors": active_errors,
                "warnings": active_warnings,
                "adjudicated": adjudicated_count,
                "raw_total": len(raw_items),
            },
            "items": compact_items,
            "cluster_topology": report.get("clusterTopology") or {"orgs": [], "links": []},
        }, []

    # ---- 单一事务正交原子提案工具实现（绝不直接写库） ----

    @staticmethod
    def _coerce_op_id(raw_id: Any, *, allow_none: bool = False) -> Any:
        if raw_id is None or raw_id == "":
            return None if allow_none else None
        if isinstance(raw_id, bool):
            return None
        if isinstance(raw_id, int):
            return raw_id
        s = str(raw_id).strip()
        if not s:
            return None
        if s.startswith("tmp:"):
            return s if len(s) > 4 else None
        if s.isdigit():
            return int(s)
        return f"tmp:{s}"

    @classmethod
    def _coerce_fk_values(cls, table: str, values: dict[str, Any]) -> dict[str, Any]:
        out = dict(values)
        fk_keys = {
            "Entities": ("canonical_entity_id",),
            "Timepoints": ("entity_id",),
            "Relationships": ("subject_tp_id", "object_tp_id", "subject_id", "object_id"),
            "Citations": ("target_id",),
        }.get(table, ())
        for fk in fk_keys:
            if fk in out and out[fk] not in (None, ""):
                coerced = cls._coerce_op_id(out[fk], allow_none=False)
                if coerced is not None:
                    out[fk] = coerced
        return out

    def _fetch_citation_snapshot(self, conn: sqlite3.Connection, citation_id: int) -> dict[str, Any] | None:
        if not _table_exists(conn, "Citations"):
            return None
        row = conn.execute("SELECT * FROM Citations WHERE id = ?", (citation_id,)).fetchone()
        return dict(row) if row is not None else None

    def _preflight_check_revision(
        self,
        sim_state: dict[str, Any],
        dry_ops: list[dict[str, Any]],
    ) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
        """在向用户弹出确认卡片前，于沙盒副本重放候选事务并对比改前后 R1-R16 告警与整簇存续区间。"""
        if (
            self.revision_store is None
            or self.evolution_loader is None
            or self.sandbox_evolution_loader is None
            or not hasattr(self.revision_store, "write_preview_database_with_extra_ops")
        ):
            return None, None

        entities_map = sim_state.get("Entities") or {}
        tp_map = sim_state.get("Timepoints") or {}
        deleted_inst_ids: set[int] = set()
        candidate_ids: list[int] = []

        def _push_candidate(raw_val: Any) -> None:
            if isinstance(raw_val, bool):
                return
            if isinstance(raw_val, int) and raw_val > 0 and raw_val not in candidate_ids:
                candidate_ids.append(raw_val)

        if isinstance(self.context_entity_id, int) and self.context_entity_id > 0:
            ctx_ent = entities_map.get(str(self.context_entity_id))
            if isinstance(ctx_ent, dict) and ctx_ent.get("type") == "机构":
                _push_candidate(self.context_entity_id)

        for op in dry_ops:
            tbl = op.get("target_table")
            act = op.get("action")
            tid = op.get("target_id")
            before = op.get("before") if isinstance(op.get("before"), dict) else {}
            after = op.get("after") if isinstance(op.get("after"), dict) else {}
            if tbl == "Entities":
                if isinstance(tid, int) and tid > 0:
                    if act == "delete" and before.get("type") == "机构":
                        deleted_inst_ids.add(tid)
                    _push_candidate(tid)
                _push_candidate(after.get("canonical_entity_id"))
                _push_candidate(before.get("canonical_entity_id"))
            elif tbl == "Timepoints":
                _push_candidate(after.get("entity_id"))
                _push_candidate(before.get("entity_id"))
                if tid is not None:
                    tp_row = tp_map.get(str(tid))
                    if isinstance(tp_row, dict):
                        _push_candidate(tp_row.get("entity_id"))
            elif tbl == "Relationships":
                for tp_key in ("subject_tp_id", "object_tp_id"):
                    for tp_ref in (after.get(tp_key), before.get(tp_key)):
                        if tp_ref is not None:
                            tp_row = tp_map.get(str(tp_ref))
                            if isinstance(tp_row, dict):
                                _push_candidate(tp_row.get("entity_id"))

        existing_inst_ids = [
            eid for eid in candidate_ids
            if (
                (isinstance(entities_map.get(str(eid)), dict) and entities_map[str(eid)].get("type") == "机构")
                or eid in deleted_inst_ids
            )
        ]

        adj_map = (
            self.memory_store.get_adjudication_map()
            if self.memory_store is not None and hasattr(self.memory_store, "get_adjudication_map")
            else {}
        )

        before_items: dict[str, dict[str, Any]] = {}
        covered_before: set[int] = set()
        before_topologies: list[dict[str, Any]] = []
        for eid in existing_inst_ids:
            if eid in covered_before:
                continue
            try:
                raw_before = self.evolution_loader(eid)
            except Exception as exc:
                return {"ok": False, "code": "PREFLIGHT_BASELINE_FAILED", "error": f"无法读取改前沿革（实体 #{eid}）：{exc}"}, None
            rep_b, cov_b, err_b = self._run_invariant_report_on_bytes(raw_before)
            if err_b is not None or rep_b is None:
                return {"ok": False, "code": "PREFLIGHT_BASELINE_FAILED", "error": err_b or f"改前检核失败（实体 #{eid}）"}, None
            covered_before.update(cov_b or {eid})
            topo_b = rep_b.get("clusterTopology")
            if isinstance(topo_b, dict):
                before_topologies.append(topo_b)
            for it in rep_b.get("items") or []:
                iid = it.get("adjudicationKey") or it.get("id")
                if iid and it.get("adjudicationKey") not in adj_map:
                    before_items[iid] = it

        with tempfile.TemporaryDirectory(prefix="song-preflight-") as tmpdir:
            sandbox_db = Path(tmpdir) / "sandbox.db"
            try:
                extra_realized = self.revision_store.write_preview_database_with_extra_ops(sandbox_db, dry_ops)
            except Exception as exc:
                return {"ok": False, "code": "PREFLIGHT_SANDBOX_FAILED", "error": f"写前沙盒构建失败：{exc}"}, None

            new_inst_ids: list[int] = []
            for rop in extra_realized:
                if (
                    rop.get("target_table") == "Entities"
                    and rop.get("action") == "insert"
                    and (rop.get("after") or {}).get("type") == "机构"
                ):
                    try:
                        new_eid = int(rop.get("target_id"))
                    except (TypeError, ValueError):
                        new_eid = 0
                    if new_eid > 0 and new_eid not in new_inst_ids:
                        new_inst_ids.append(new_eid)

            if not existing_inst_ids and not new_inst_ids:
                return None, None

            # 改隶或分拆后覆盖集可能缩小，改前的去重结果不能复用于改后。
            surviving_candidates = [eid for eid in existing_inst_ids if eid not in deleted_inst_ids]
            target_after_roots: list[int] = []
            for eid in surviving_candidates + new_inst_ids:
                if eid not in target_after_roots:
                    target_after_roots.append(eid)

            after_items: dict[str, dict[str, Any]] = {}
            covered_after: set[int] = set()
            after_topologies: list[dict[str, Any]] = []
            for eid in target_after_roots:
                if eid in covered_after:
                    continue
                try:
                    raw_after = self.sandbox_evolution_loader(sandbox_db, eid)
                except Exception as exc:
                    return {"ok": False, "code": "PREFLIGHT_SANDBOX_FAILED", "error": f"写前沙盒生成沿革图失败（实体 #{eid}）：{exc}"}, None
                rep_a, cov_a, err_a = self._run_invariant_report_on_bytes(raw_after)
                if err_a is not None or rep_a is None:
                    return {"ok": False, "code": "PREFLIGHT_SANDBOX_FAILED", "error": err_a or "写前沙盒检核失败"}, None
                covered_after.update(cov_a or {eid})
                topo = rep_a.get("clusterTopology")
                if isinstance(topo, dict):
                    after_topologies.append(topo)
                for it in rep_a.get("items") or []:
                    iid = it.get("adjudicationKey") or it.get("id")
                    if iid and it.get("adjudicationKey") not in adj_map:
                        after_items[iid] = it

        before_errors = [it for it in before_items.values() if it.get("severity") == "error"]
        before_warnings = [it for it in before_items.values() if it.get("severity") == "warning"]
        after_errors = [it for it in after_items.values() if it.get("severity") == "error"]
        after_warnings = [it for it in after_items.values() if it.get("severity") == "warning"]

        before_err_ids = {iid for iid, it in before_items.items() if it.get("severity") == "error"}
        new_errors = [it for iid, it in after_items.items() if it.get("severity") == "error" and iid not in before_err_ids]
        # 若某条“新增 error”的实体在改前未被扫入（例如因新增上下级边把无关大型枢纽的其他旧下属带进了作用域），
        # 用改前数据对该实体补检一次，排除原本就存在的无关历史错误，避免误拦合法校订。
        if new_errors:
            verified_new_errors: list[dict[str, Any]] = []
            extra_before_cache: dict[int, set[str]] = {}
            for it in new_errors:
                err_eid = it.get("entityId")
                iid = it.get("adjudicationKey") or it.get("id")
                if (
                    isinstance(err_eid, int)
                    and err_eid > 0
                    and err_eid not in covered_before
                    and err_eid not in new_inst_ids
                ):
                    if err_eid not in extra_before_cache:
                        try:
                            raw_eb = self.evolution_loader(err_eid)
                            rep_eb, _, err_eb = self._run_invariant_report_on_bytes(raw_eb)
                            extra_before_cache[err_eid] = {
                                x.get("adjudicationKey") or x.get("id")
                                for x in ((rep_eb or {}).get("items") or [])
                                if x.get("severity") == "error"
                            } if err_eb is None else set()
                        except Exception:
                            extra_before_cache[err_eid] = set()
                    if iid in extra_before_cache[err_eid]:
                        continue
                verified_new_errors.append(it)
            new_errors = verified_new_errors
        new_warnings = [it for iid, it in after_items.items() if it.get("severity") == "warning" and iid not in before_items]
        resolved_items = [it for iid, it in before_items.items() if iid not in after_items]

        def _fmt_issue(it: dict[str, Any]) -> str:
            rel_txt = f" | 关系: {','.join(f'R{r}' for r in it.get('relationIds') or [])}" if it.get("relationIds") else ""
            tp_txt = f" | 时间点: {','.join(f'#{t}' for t in (it.get('timepointIds') or [])[:6])}" if it.get("timepointIds") else ""
            det = f" — {it.get('detail')}" if it.get("detail") else ""
            return f"- [{it.get('ruleCode')}] {it.get('title')}{det}{rel_txt}{tp_txt}"

        def _compact_intervals() -> list[dict[str, Any]]:
            seen_org: set[int] = set()
            out_orgs: list[dict[str, Any]] = []
            for topo in after_topologies:
                for org in topo.get("orgs") or []:
                    oid = org.get("id")
                    if not isinstance(oid, int) or oid in seen_org:
                        continue
                    seen_org.add(oid)
                    spans = []
                    for iv in org.get("intervals") or []:
                        lbl = f"{iv.get('startLabel') or iv.get('start')} ~ {iv.get('endLabel') or iv.get('end')}"
                        pts = [str(p) for p in (iv.get("parentTitles") or []) if p]
                        if pts:
                            lbl += f" [隶属:{','.join(pts)}]"
                        ex = iv.get("exit")
                        if isinstance(ex, dict) and ex.get("kind"):
                            tos = ",".join(t.get("title") or str(t.get("id")) for t in ex.get("to") or [])
                            lbl += f" [exit:{ex['kind']}->{tos}]"
                        spans.append(lbl)
                    out_orgs.append({"id": oid, "title": org.get("title") or "", "intervals": spans})
            return out_orgs[:25]

        after_cluster_intervals = _compact_intervals()

        if new_errors:
            short_parts = [f"新增 {len(new_errors)} 项结构错误"]
            if new_warnings:
                short_parts.append(f"{len(new_warnings)} 项待核提示")
            short_summary = "、".join(short_parts)
            lines = [
                f"写前 R1–R16 沙盒预检拦截（未向用户弹卡，也未写入草稿）：{short_summary}（错误 {len(before_errors)} → {len(after_errors)}，待核 {len(before_warnings)} → {len(after_warnings)}）。",
                "新增错误：",
                *(_fmt_issue(it) for it in new_errors[:8]),
            ]
            if new_warnings:
                lines.append("连带新增待核提示：")
                lines.extend(_fmt_issue(it) for it in new_warnings[:6])
            lines.append("请根据以上新增冲突与各机构沙盒存续区间（见 after_cluster_intervals），补齐关联机构/时间点/关系边的配平修改并在同一 propose_revision 事务中重试；若原典信息确实不足以在不编造史料的前提下配平，请直接向用户说明冲突原因。")
            return {
                "ok": False,
                "code": "PREFLIGHT_INVARIANT_REGRESSION",
                "short_summary": short_summary,
                "error": "\n".join(lines),
                "new_errors": new_errors[:10],
                "new_warnings": new_warnings[:10],
                "after_cluster_intervals": after_cluster_intervals,
            }, None

        reviewed = []
        if new_warnings:
            warn_sig = tuple(sorted(str(it.get("id") or it.get("title") or "") for it in new_warnings))
            reviewed.append(list(warn_sig))
            if warn_sig not in self._preflight_warned_sigs:
                self._preflight_warned_sigs.add(warn_sig)
                short_summary = f"0 新增错误，但产生 {len(new_warnings)} 项新增待核提示"
                lines = [
                    f"写前 R1–R16 沙盒预检首次提醒（暂未弹卡，未写入草稿）：{short_summary}（错误 {len(before_errors)} → {len(after_errors)}，待核 {len(before_warnings)} → {len(after_warnings)}）。",
                    *(_fmt_issue(it) for it in new_warnings[:8]),
                    "请检查能否在同一事务中顺带补全/修正相关联记录以彻底消除待核提示；若复核原文确认该次生待核确属史料缺载无法消除，可再次调用 propose_revision 提交交由用户知情确认。",
                ]
                return {
                    "ok": False,
                    "code": "PREFLIGHT_WARNING_REGRESSION",
                    "short_summary": short_summary,
                    "error": "\n".join(lines),
                    "new_warnings": new_warnings[:10],
                    "after_cluster_intervals": after_cluster_intervals,
                }, None

        # 拓扑结构偏移复核：在两个既有机构间迁移 Timepoints.entity_id 时，检出连带上下级漂移或原机构始设期被抽空
        tp_rebinds: list[tuple[int, int]] = []
        explicit_hierarchy_children: set[int] = set()
        for op in dry_ops:
            tbl = op.get("target_table")
            act = op.get("action")
            before_r = op.get("before") if isinstance(op.get("before"), dict) else {}
            after_r = op.get("after") if isinstance(op.get("after"), dict) else {}
            if tbl == "Timepoints" and act == "update":
                old_e = before_r.get("entity_id")
                new_e = after_r.get("entity_id")
                if isinstance(old_e, int) and isinstance(new_e, int) and old_e > 0 and new_e > 0 and old_e != new_e and new_e not in new_inst_ids:
                    tp_rebinds.append((old_e, new_e))
            elif tbl == "Relationships":
                rt = after_r.get("relation_type") or before_r.get("relation_type")
                if rt == "上下级机构":
                    otp = after_r.get("object_tp_id") or before_r.get("object_tp_id")
                    if otp is not None and isinstance(tp_map.get(str(otp)), dict):
                        ceid = tp_map[str(otp)].get("entity_id")
                        if isinstance(ceid, int) and ceid > 0:
                            explicit_hierarchy_children.add(ceid)

        if tp_rebinds and before_topologies and after_topologies:
            before_org_map: dict[int, dict[str, Any]] = {}
            for topo in before_topologies:
                for org in topo.get("orgs") or []:
                    if isinstance(org.get("id"), int):
                        before_org_map.setdefault(org["id"], org)
            after_org_map: dict[int, dict[str, Any]] = {}
            for topo in after_topologies:
                for org in topo.get("orgs") or []:
                    if isinstance(org.get("id"), int):
                        after_org_map.setdefault(org["id"], org)

            topology_shifts: list[dict[str, Any]] = []
            for oid, a_org in after_org_map.items():
                if oid in deleted_inst_ids or oid in explicit_hierarchy_children or oid not in before_org_map:
                    continue
                b_parents = sorted({str(p) for iv in (before_org_map[oid].get("intervals") or []) for p in (iv.get("parentTitles") or []) if p})
                a_parents = sorted({str(p) for iv in (a_org.get("intervals") or []) for p in (iv.get("parentTitles") or []) if p})
                if b_parents != a_parents:
                    topology_shifts.append({
                        "type": "collateral_parent_shift",
                        "entity_id": oid,
                        "title": a_org.get("title") or "",
                        "before_parents": b_parents,
                        "after_parents": a_parents,
                    })

            for src_eid in sorted({oe for oe, _ in tp_rebinds}):
                if src_eid in deleted_inst_ids or src_eid not in before_org_map:
                    continue
                b_starts = [float(iv["start"]) for iv in (before_org_map[src_eid].get("intervals") or []) if iv.get("start") is not None]
                a_org = after_org_map.get(src_eid)
                a_starts = [float(iv["start"]) for iv in ((a_org or {}).get("intervals") or []) if iv.get("start") is not None]
                if b_starts:
                    b_min = min(b_starts)
                    a_min = min(a_starts) if a_starts else None
                    if a_min is None or a_min > b_min + 0.05:
                        topology_shifts.append({
                            "type": "origin_start_shifted",
                            "entity_id": src_eid,
                            "title": before_org_map[src_eid].get("title") or "",
                            "before_min_start": round(b_min, 2),
                            "after_min_start": round(a_min, 2) if a_min is not None else None,
                        })

            if topology_shifts:
                shift_sig = ("TOPOLOGY_SHIFT",) + tuple(
                    sorted(f"{s['type']}:{s['entity_id']}:{s.get('after_parents', s.get('after_min_start'))}" for s in topology_shifts)
                )
                reviewed.append(list(shift_sig))
                if shift_sig not in self._preflight_warned_sigs:
                    self._preflight_warned_sigs.add(shift_sig)
                    short_summary = f"0 新增告警，但时间点迁移连带改变了 {len(topology_shifts)} 处机构归属或始设边界"
                    shift_lines = []
                    for s in topology_shifts[:8]:
                        if s["type"] == "collateral_parent_shift":
                            shift_lines.append(f"- 「{s['title']}(#{s['entity_id']})」直属上级连带变化：{s['before_parents'] or ['无']} → {s['after_parents'] or ['无']}")
                        else:
                            shift_lines.append(f"- 「{s['title']}(#{s['entity_id']})」最早存续起点被推后/抽空：{s['before_min_start']} → {s['after_min_start']}")
                    lines = [
                        f"写前沙盒拓扑偏移复核（暂未弹卡，未写入草稿）：{short_summary}。",
                        *shift_lines,
                        "请对照辞典原文与 after_cluster_intervals 核实：若系为躲避改名重叠而误把本机构创置期或统辖兄弟机构的时间点迁走，请撤回时间点搬移并改用 Relationships.update 直接修正关系类型或细类；若核实原文确属原库错挂需整体迁移，可再次提交以交由用户确认。",
                    ]
                    return {
                        "ok": False,
                        "code": "PREFLIGHT_TOPOLOGY_SHIFT_REVIEW",
                        "short_summary": short_summary,
                        "error": "\n".join(lines),
                        "topology_shifts": topology_shifts,
                        "after_cluster_intervals": after_cluster_intervals,
                    }, None

        preflight_meta = {
            "checked": True,
            "reviewed_signatures": reviewed,
            "status": "passed_with_warnings" if new_warnings else "passed",
            "before": {"errors": len(before_errors), "warnings": len(before_warnings)},
            "after": {"errors": len(after_errors), "warnings": len(after_warnings)},
            "resolved": [
                {
                    "id": str(it.get("id") or ""),
                    "ruleCode": str(it.get("ruleCode") or ""),
                    "severity": str(it.get("severity") or ""),
                    "title": str(it.get("title") or ""),
                }
                for it in resolved_items[:12]
            ],
            "new_warnings": [
                {
                    "id": str(it.get("id") or ""),
                    "ruleCode": str(it.get("ruleCode") or ""),
                    "title": str(it.get("title") or ""),
                    "detail": str(it.get("detail") or ""),
                }
                for it in new_warnings[:10]
            ],
            "cluster_intervals": after_cluster_intervals,
        }
        return None, preflight_meta

    def _ungrounded_quote(self, citation: str, quotation: str) -> bool:
        book = _ancient_book(citation)
        if not book:
            return False
        texts = [text for source, text in self._retrieved_ancient_texts if source == book]
        return not rag_verify_quote_in_texts(quotation, texts, verbatim=True)

    def _tool_propose_revision(self, args: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
        if self._is_v3_db():
            return v3_propose_revision(self, args)
        version = self.revision_store.preview_version() if self.revision_store is not None else None
        title = str(args.get("title") or "").strip()
        reason = str(args.get("reason") or "").strip()
        raw_ops = args.get("ops")
        if not title:
            return {"ok": False, "error": "必须提供简明校订标题 title"}, []
        if not reason:
            return {"ok": False, "error": "必须提供史料依据与建模修正理由 reason"}, []
        if not isinstance(raw_ops, list) or not raw_ops:
            return {"ok": False, "error": "ops 必须是非空的原子操作数组"}, []

        compiled_steps: list[dict[str, Any]] = []
        revision_ops: list[dict[str, Any]] = []
        quotes: list[str] = []
        defined_temps: dict[str, str] = {}

        with closing(self._open_entries()) as conn:
            # 维护轻量事务内状态追踪，以便生成精准 before 快照并在无 revision_store 单测时执行引用/零丢证预检
            sim_entities: dict[str, dict[str, Any]] = {
                str(r["id"]): dict(r)
                for r in conn.execute("SELECT * FROM Entities")
            }
            tp_cols = _table_cols(conn, "Timepoints")
            time_col = "raw_time" if "raw_time" in tp_cols else "time"
            sum_col = "summary" if "summary" in tp_cols else "event"
            sim_tps: dict[str, dict[str, Any]] = {
                str(r["id"]): dict(r)
                for r in conn.execute("SELECT * FROM Timepoints")
            }
            rel_cols = _table_cols(conn, "Relationships")
            s_col = "subject_tp_id" if "subject_tp_id" in rel_cols else "subject_id"
            o_col = "object_tp_id" if "object_tp_id" in rel_cols else "object_id"
            sim_rels: dict[str, dict[str, Any]] = {
                str(r["id"]): dict(r)
                for r in conn.execute("SELECT * FROM Relationships")
            }
            sim_cites: dict[str, dict[str, Any]] = (
                {str(r["id"]): dict(r) for r in conn.execute("SELECT * FROM Citations")}
                if _table_exists(conn, "Citations")
                else {}
            )

            provenance_errors: list[str] = []

            for idx, item in enumerate(raw_ops, start=1):
                if not isinstance(item, dict):
                    return {"ok": False, "error": f"第 {idx} 步操作必须是对象"}, []
                table = str(item.get("table") or item.get("target_table") or "").strip()
                action = str(item.get("action") or "").strip()
                if table not in ATOMIC_TABLES:
                    return {"ok": False, "error": f"第 {idx} 步 table 非法（仅允许 {', '.join(ATOMIC_TABLES)}）：{table}"}, []
                if action not in ATOMIC_ACTIONS:
                    return {"ok": False, "error": f"第 {idx} 步 action 非法（仅允许 insert / update / delete）：{action}"}, []

                raw_id = item.get("id") if item.get("id") is not None else item.get("temp_id")
                op_id = self._coerce_op_id(raw_id, allow_none=(action == "insert"))
                if action in ("update", "delete") and op_id is None:
                    return {"ok": False, "error": f"第 {idx} 步 {table}.{action} 必须提供目标主键 id"}, []
                if action == "insert":
                    if op_id is None:
                        op_id = f"tmp:step_{idx}_{uuid.uuid4().hex[:6]}"
                    elif isinstance(op_id, int):
                        return {"ok": False, "error": f"第 {idx} 步 {table}.insert 的临时主键必须以 'tmp:' 开头（不能直接指定整数 ID {op_id}）"}, []
                    if str(op_id) in defined_temps:
                        return {"ok": False, "error": f"第 {idx} 步临时 ID {op_id} 在同事务中重复定义"}, []
                    defined_temps[str(op_id)] = table

                raw_vals = item.get("values") if item.get("values") is not None else item.get("after")
                values: dict[str, Any] | None = None
                if action in ("insert", "update"):
                    if not isinstance(raw_vals, dict) or not raw_vals:
                        return {"ok": False, "error": f"第 {idx} 步 {table}.{action} 必须提供非空 values 对象"}, []
                    allowed_map = {
                        ("Entities", "insert"): set(ALLOWED_ENTITY_INSERT_FIELDS),
                        ("Entities", "update"): set(ALLOWED_ENTITY_UPDATE_FIELDS),
                        ("Timepoints", "insert"): set(ALLOWED_TIMEPOINT_FIELDS),
                        ("Timepoints", "update"): set(ALLOWED_TIMEPOINT_FIELDS),
                        ("Relationships", "insert"): set(ALLOWED_RELATIONSHIP_FIELDS),
                        ("Relationships", "update"): set(ALLOWED_RELATIONSHIP_FIELDS),
                        ("Citations", "insert"): set(ALLOWED_CITATION_FIELDS),
                        ("Citations", "update"): set(ALLOWED_CITATION_FIELDS),
                    }
                    allowed_set = allowed_map[(table, action)]
                    invalid_keys = set(raw_vals) - allowed_set
                    if invalid_keys:
                        return {
                            "ok": False,
                            "error": f"第 {idx} 步 {table}.{action} 含不支持的字段：{', '.join(sorted(invalid_keys))}（允许：{', '.join(sorted(allowed_set))}）",
                        }, []
                    values = self._coerce_fk_values(table, raw_vals)
                    # 统一关系端点字段名至 subject_tp_id / object_tp_id
                    if table == "Relationships":
                        if "subject_id" in values and "subject_tp_id" not in values:
                            values["subject_tp_id"] = values.pop("subject_id")
                        if "object_id" in values and "object_tp_id" not in values:
                            values["object_tp_id"] = values.pop("object_id")

                id_tok = str(op_id)
                before_snap: dict[str, Any] | None = None
                step_summary = ""
                cascaded_relations: list[dict[str, Any]] | None = None

                if table == "Entities":
                    if action == "insert":
                        assert values is not None
                        e_title = str(values.get("title") or "").strip()
                        e_type = str(values.get("type") or "").strip()
                        if not e_title or e_type not in ("机构", "官职"):
                            return {"ok": False, "error": f"第 {idx} 步 Entities.insert 必须提供非空 title 与合法 type（机构/官职）"}, []
                        sim_entities[id_tok] = {"id": op_id, **values, "title": e_title, "type": e_type}
                        step_summary = f"新增{e_type}实体「{e_title}」（{op_id}）"
                    elif action == "update":
                        assert values is not None
                        cur = sim_entities.get(id_tok)
                        if cur is None:
                            return {"ok": False, "error": f"第 {idx} 步待修改的实体 {op_id} 不存在"}, []
                        before_snap = {k: cur.get(k) for k in values}
                        old_title = cur.get("title") or str(op_id)
                        cur.update(values)
                        step_summary = f"修改实体 #{op_id}「{old_title}」"
                    else:
                        cur = sim_entities.get(id_tok)
                        if cur is None:
                            return {"ok": False, "error": f"第 {idx} 步待删除的实体 {op_id} 不存在"}, []
                        rem_tps = [t["id"] for t in sim_tps.values() if str(t.get("entity_id")) == id_tok]
                        if rem_tps:
                            return {
                                "ok": False,
                                "error": f"DEPENDENCY_REMAINING：第 {idx} 步删除实体 #{op_id} 前，名下仍存在未迁移或未删除的时间点 {rem_tps}",
                            }, []
                        rem_cs = [
                            c["id"] for c in sim_cites.values()
                            if c.get("target_table") == "Entities" and str(c.get("target_id")) == id_tok
                        ]
                        if rem_cs:
                            provenance_errors.append(
                                f"第 {idx} 步删除实体 #{op_id} 前，名下仍挂有引文 {rem_cs}，请先用 Citations.update 迁移或显式 Citations.delete"
                            )
                        before_snap = {"title": cur.get("title"), "type": cur.get("type"), "inst_category": cur.get("inst_category")}
                        step_summary = f"删除已腾空实体 #{op_id}「{cur.get('title') or ''}」"
                        sim_entities.pop(id_tok, None)

                elif table == "Timepoints":
                    if action == "insert":
                        assert values is not None
                        eid = values.get("entity_id")
                        if eid is None or str(eid) not in sim_entities:
                            return {"ok": False, "error": f"第 {idx} 步 Timepoints.insert 的所属实体 entity_id={eid} 不存在"}, []
                        t_str = str(values.get("time") if "time" in values else values.get("raw_time") or "").strip()
                        ev_str = str(values.get("event") if "event" in values else values.get("summary") or "").strip()
                        le = str(values.get("lifecycle_effect") or "").strip()
                        if not ev_str or not le:
                            return {"ok": False, "error": f"第 {idx} 步 Timepoints.insert 必须提供 event 与 lifecycle_effect"}, []
                        values.setdefault("time", t_str)
                        values.setdefault("event", ev_str)
                        sim_tps[id_tok] = {"id": op_id, "entity_id": eid, time_col: t_str, sum_col: ev_str, **values}
                        ent_title = sim_entities[str(eid)].get("title") or str(eid)
                        step_summary = f"新增时间点 {op_id}（{ent_title} · {t_str or '时间未载'}）"
                    elif action == "update":
                        assert values is not None
                        cur = sim_tps.get(id_tok)
                        if cur is None:
                            return {"ok": False, "error": f"第 {idx} 步待修改的时间点 T{op_id} 不存在"}, []
                        if "entity_id" in values and str(values["entity_id"]) not in sim_entities:
                            return {"ok": False, "error": f"第 {idx} 步 Timepoints.update 目标实体 {values['entity_id']} 不存在"}, []
                        snap = self._fetch_timepoint_snapshot(conn, op_id) if isinstance(op_id, int) else None
                        src_view = snap or {
                            "entity_id": cur.get("entity_id"),
                            "time": cur.get(time_col) or cur.get("time"),
                            "event": cur.get(sum_col) or cur.get("event"),
                            **cur,
                        }
                        before_snap = {k: src_view.get(k) for k in values}
                        old_ent = sim_entities.get(str(cur.get("entity_id"))) or {}
                        cur.update(values)
                        if "time" in values:
                            cur[time_col] = values["time"]
                        if "event" in values:
                            cur[sum_col] = values["event"]
                        if "entity_id" in values and str(values["entity_id"]) != str(before_snap.get("entity_id")):
                            new_ent = sim_entities.get(str(values["entity_id"])) or {}
                            old_ent_title = old_ent.get("title") or str(before_snap.get("entity_id"))
                            new_ent_title = new_ent.get("title") or str(values["entity_id"])
                            step_summary = f"迁移时间点 T{op_id} 归属：「{old_ent_title}」→「{new_ent_title}」"
                            cascaded: list[dict[str, Any]] = []
                            for r_obj in sim_rels.values():
                                r_stp = str(r_obj.get(s_col) if s_col in r_obj else r_obj.get("subject_tp_id"))
                                r_otp = str(r_obj.get(o_col) if o_col in r_obj else r_obj.get("object_tp_id"))
                                if r_stp != id_tok and r_otp != id_tok:
                                    continue
                                s_tp_row = sim_tps.get(r_stp) or {}
                                o_tp_row = sim_tps.get(r_otp) or {}
                                s_cur_ent = (sim_entities.get(str(s_tp_row.get("entity_id"))) or {}).get("title") or str(s_tp_row.get("entity_id"))
                                o_cur_ent = (sim_entities.get(str(o_tp_row.get("entity_id"))) or {}).get("title") or str(o_tp_row.get("entity_id"))
                                b_s_title = old_ent_title if r_stp == id_tok else s_cur_ent
                                b_o_title = old_ent_title if r_otp == id_tok else o_cur_ent
                                cascaded.append({
                                    "id": r_obj["id"],
                                    "relation_type": r_obj.get("relation_type") or "",
                                    "before_endpoints": f"{b_s_title} → {b_o_title}",
                                    "after_endpoints": f"{s_cur_ent} → {o_cur_ent}",
                                })
                            if cascaded:
                                cascaded_relations = cascaded
                                r_tags = "、".join(f"R{c['id']}" for c in cascaded[:5])
                                if len(cascaded) > 5:
                                    r_tags += "…"
                                step_summary += f"（连带改挂 {len(cascaded)} 条关系：{r_tags}）"
                        else:
                            step_summary = f"修改时间点 T{op_id}（{old_ent.get('title') or ''} · {src_view.get('time') or '未载'}）"
                    else:
                        cur = sim_tps.get(id_tok)
                        if cur is None:
                            return {"ok": False, "error": f"第 {idx} 步待删除的时间点 T{op_id} 不存在"}, []
                        rem_rels = [
                            r["id"] for r in sim_rels.values()
                            if str(r.get(s_col) if s_col in r else r.get("subject_tp_id")) == id_tok
                            or str(r.get(o_col) if o_col in r else r.get("object_tp_id")) == id_tok
                        ]
                        if rem_rels:
                            return {
                                "ok": False,
                                "error": f"DEPENDENCY_REMAINING：第 {idx} 步删除时间点 T{op_id} 前，仍有关联关系边 {rem_rels} 引用它，请先重连或删除关系边",
                            }, []
                        rem_cs = [
                            c["id"] for c in sim_cites.values()
                            if c.get("target_table") == "Timepoints" and str(c.get("target_id")) == id_tok
                        ]
                        if rem_cs:
                            provenance_errors.append(
                                f"第 {idx} 步删除时间点 T{op_id} 前，名下仍挂有引文 {rem_cs}，请先用 Citations.update 迁移或显式 Citations.delete"
                            )
                        before_snap = {
                            "entity_id": cur.get("entity_id"),
                            "time": cur.get(time_col) or cur.get("time"),
                            "event": cur.get(sum_col) or cur.get("event"),
                            "lifecycle_effect": cur.get("lifecycle_effect"),
                        }
                        step_summary = f"删除已腾空时间点 T{op_id}（{before_snap['time'] or '未载'}）"
                        sim_tps.pop(id_tok, None)

                elif table == "Relationships":
                    if action == "insert":
                        assert values is not None
                        stp = values.get("subject_tp_id")
                        otp = values.get("object_tp_id")
                        rtype = str(values.get("relation_type") or "").strip()
                        if stp is None or str(stp) not in sim_tps or otp is None or str(otp) not in sim_tps:
                            return {"ok": False, "error": f"第 {idx} 步 Relationships.insert 的端点时间点 ({stp}, {otp}) 不存在"}, []
                        if rtype not in {"上下级机构", "编制隶属", "前后演变", "兼管"}:
                            return {"ok": False, "error": f"第 {idx} 步 Relationships.insert 不支持关系类型：{rtype}"}, []
                        sim_rels[id_tok] = {"id": op_id, s_col: stp, o_col: otp, "subject_tp_id": stp, "object_tp_id": otp, **values}
                        s_ent = sim_entities.get(str(sim_tps[str(stp)].get("entity_id"))) or {}
                        o_ent = sim_entities.get(str(sim_tps[str(otp)].get("entity_id"))) or {}
                        step_summary = f"新增关系 {op_id}（{s_ent.get('title') or stp} → {o_ent.get('title') or otp} · {rtype}）"
                    elif action == "update":
                        assert values is not None
                        cur = sim_rels.get(id_tok)
                        if cur is None:
                            return {"ok": False, "error": f"第 {idx} 步待修改的关系 R{op_id} 不存在"}, []
                        if "subject_tp_id" in values and str(values["subject_tp_id"]) not in sim_tps:
                            return {"ok": False, "error": f"第 {idx} 步 Relationships.update 来源时间点 {values['subject_tp_id']} 不存在"}, []
                        if "object_tp_id" in values and str(values["object_tp_id"]) not in sim_tps:
                            return {"ok": False, "error": f"第 {idx} 步 Relationships.update 目标时间点 {values['object_tp_id']} 不存在"}, []
                        snap = self._fetch_relationship_snapshot(conn, op_id) if isinstance(op_id, int) else None
                        src_view = snap or {
                            "subject_tp_id": cur.get(s_col) or cur.get("subject_tp_id"),
                            "object_tp_id": cur.get(o_col) or cur.get("object_tp_id"),
                            **cur,
                        }
                        before_snap = {k: src_view.get(k) for k in values}
                        cur.update(values)
                        if "subject_tp_id" in values:
                            cur[s_col] = values["subject_tp_id"]
                        if "object_tp_id" in values:
                            cur[o_col] = values["object_tp_id"]
                        s_title = (snap or {}).get("s_title") or str(src_view.get("subject_tp_id"))
                        o_title = (snap or {}).get("o_title") or str(src_view.get("object_tp_id"))
                        step_summary = f"修改关系 R{op_id}（{s_title} → {o_title}）"
                    else:
                        cur = sim_rels.get(id_tok)
                        if cur is None:
                            return {"ok": False, "error": f"第 {idx} 步待删除的关系 R{op_id} 不存在"}, []
                        rem_cs = [
                            c["id"] for c in sim_cites.values()
                            if c.get("target_table") == "Relationships" and str(c.get("target_id")) == id_tok
                        ]
                        if rem_cs:
                            provenance_errors.append(
                                f"第 {idx} 步删除关系 R{op_id} 前，名下仍挂有引文 {rem_cs}，请先通过 Citations.update 无损迁移至保留边或显式执行 Citations.delete"
                            )
                        snap = self._fetch_relationship_snapshot(conn, op_id) if isinstance(op_id, int) else None
                        before_snap = {
                            "relation_type": cur.get("relation_type"),
                            "subject_tp_id": cur.get(s_col) or cur.get("subject_tp_id"),
                            "object_tp_id": cur.get(o_col) or cur.get("object_tp_id"),
                            **({"relation_subtype": snap.get("relation_subtype")} if snap and snap.get("relation_subtype") else {}),
                        }
                        s_title = (snap or {}).get("s_title") or str(before_snap["subject_tp_id"])
                        o_title = (snap or {}).get("o_title") or str(before_snap["object_tp_id"])
                        step_summary = f"删除已腾空关系 R{op_id}（{s_title} → {o_title} · {cur.get('relation_type') or ''}）"
                        sim_rels.pop(id_tok, None)

                else:  # table == "Citations"
                    t_map = {"Entities": sim_entities, "Timepoints": sim_tps, "Relationships": sim_rels}
                    if action == "insert":
                        assert values is not None
                        tt = str(values.get("target_table") or "").strip()
                        tid = values.get("target_id")
                        if tt not in t_map or tid is None or str(tid) not in t_map[tt]:
                            return {"ok": False, "error": f"第 {idx} 步 Citations.insert 目标 {tt}#{tid} 不存在"}, []
                        cit_txt = str(values.get("citation") or "").strip()
                        quo_txt = str(values.get("quotation") or "").strip()
                        if not cit_txt and not quo_txt:
                            return {"ok": False, "error": f"第 {idx} 步 Citations.insert 的 citation 与 quotation 至少一项非空"}, []
                        if self._ungrounded_quote(cit_txt, quo_txt):
                            return {
                                "ok": False,
                                "error": f"ANCIENT_QUOTE_UNGROUNDED：第 {idx} 步引文（{cit_txt}）未在本会话已查阅的对应古籍原文中逐字命中。",
                            }, []
                        sim_cites[id_tok] = {"id": op_id, **values, "target_table": tt, "target_id": tid}
                        if cit_txt or quo_txt:
                            quotes.append(f"{cit_txt}：{quo_txt}".strip("："))
                        step_summary = f"新增引文 {op_id} → {tt}#{tid}"
                    elif action == "update":
                        assert values is not None
                        cur = sim_cites.get(id_tok)
                        if cur is None:
                            return {"ok": False, "error": f"第 {idx} 步待修改的引文 C{op_id} 不存在"}, []
                        new_tt = str(values.get("target_table") if "target_table" in values else cur.get("target_table") or "").strip()
                        new_tid = values.get("target_id") if "target_id" in values else cur.get("target_id")
                        if new_tt in t_map and (new_tid is None or str(new_tid) not in t_map[new_tt]):
                            return {"ok": False, "error": f"第 {idx} 步 Citations.update 目标 {new_tt}#{new_tid} 不存在"}, []
                        if "quotation" in values or "citation" in values:
                            eff_cit = str(values.get("citation") if "citation" in values else cur.get("citation") or "").strip()
                            new_quo = str(values.get("quotation", cur.get("quotation")) or "").strip()
                            old_quo = str(cur.get("quotation") or "").strip()
                            if (
                                (new_quo != old_quo or eff_cit != str(cur.get("citation") or "").strip())
                                and self._ungrounded_quote(eff_cit, new_quo)
                            ):
                                return {
                                    "ok": False,
                                    "error": (
                                        f"ANCIENT_QUOTE_UNGROUNDED：第 {idx} 步修改后的一手古籍引文（{eff_cit}）未在本会话已检索的"
                                        "《宋史》/《宋会要辑稿》原文中逐字命中。请从已核对的古籍段落逐字摘录"
                                    ),
                                }, []
                        before_snap = {k: cur.get(k) for k in values}
                        old_loc = f"{cur.get('target_table')}#{cur.get('target_id')}"
                        cur.update(values)
                        new_loc = f"{cur.get('target_table')}#{cur.get('target_id')}"
                        q_preview = f"{cur.get('citation') or ''}：{cur.get('quotation') or ''}".strip("：")
                        if q_preview:
                            quotes.append(q_preview)
                        if old_loc != new_loc:
                            step_summary = f"无损迁移引文 C{op_id}：{old_loc} → {new_loc}"
                        else:
                            step_summary = f"修改引文 C{op_id}（{new_loc}）"
                    else:
                        cur = sim_cites.get(id_tok)
                        if cur is None:
                            return {"ok": False, "error": f"第 {idx} 步待删除的引文 C{op_id} 不存在"}, []
                        before_snap = {
                            "target_table": cur.get("target_table"),
                            "target_id": cur.get("target_id"),
                            "citation": cur.get("citation"),
                            "quotation": cur.get("quotation"),
                        }
                        step_summary = f"显式删除引文 C{op_id}（原挂于 {cur.get('target_table')}#{cur.get('target_id')}）"
                        sim_cites.pop(id_tok, None)

                rev_op: dict[str, Any] = {
                    "action": action,
                    "target_table": table,
                    "target_id": op_id,
                }
                if values is not None:
                    rev_op["after"] = dict(values)
                revision_ops.append(rev_op)
                step_dict: dict[str, Any] = {
                    "step": idx,
                    "table": table,
                    "action": action,
                    "id": op_id,
                    "summary": step_summary,
                    "before": before_snap,
                    "values": dict(values) if values is not None else None,
                }
                if cascaded_relations:
                    step_dict["cascaded_relations"] = cascaded_relations
                compiled_steps.append(step_dict)

            if provenance_errors:
                if len(provenance_errors) == 1:
                    return {"ok": False, "error": f"PROVENANCE_REMAINING：{provenance_errors[0]}"}, []
                joined = "\n".join(f"- {err}" for err in provenance_errors)
                return {
                    "ok": False,
                    "error": (
                        f"PROVENANCE_REMAINING：本批提案共有 {len(provenance_errors)} 处删除前未迁移或未清理引文，"
                        f"请一次性全部补齐 Citations.update（或显式 Citations.delete）后再提交：\n{joined}"
                    ),
                }, []

        # 若已挂载 RevisionStore，对其物化状态副本执行零副作用完整引擎预检（含层级无环、端点契约、重名校验）
        if self.revision_store is not None and hasattr(self.revision_store, "_revision_connection"):
            try:
                with self.revision_store._lock, self.revision_store._revision_connection() as rconn:
                    sim_state = self.revision_store._materialize(rconn)
                dry_ops: list[dict[str, Any]] = []
                for req in revision_ops:
                    self.revision_store._ensure_editable(req.get("target_table"), req.get("action"), req.get("after"))
                    dry_ops.extend(
                        self.revision_store._expand_manual_operation(
                            sim_state,
                            "dry_run",
                            req,
                            reason,
                            [],
                            strict_atomic=True,
                            prior_operations=dry_ops,
                        )
                    )
                touched_ent_toks = {
                    str(op["target_id"])
                    for op in dry_ops
                    if op["target_table"] == "Entities" and op["action"] in ("insert", "update")
                }
                for etok in touched_ent_toks:
                    erow = sim_state["Entities"].get(etok)
                    if not erow:
                        continue
                    dup = next(
                        (
                            other
                            for ok, other in sim_state["Entities"].items()
                            if ok != etok
                            and other.get("type") == erow.get("type")
                            and str(other.get("title") or "").strip() == str(erow.get("title") or "").strip()
                        ),
                        None,
                    )
                    if dup is not None:
                        return {
                            "ok": False,
                            "error": f"DUPLICATE_ENTITY：事务执行后存在同名{erow.get('type')}实体（{dup['id']}「{erow.get('title')}」），请添加消歧后缀或直接归并",
                        }, []
                val_errors = self.revision_store._validate_changed_state(sim_state, dry_ops)
                if val_errors:
                    return {"ok": False, "error": f"DRAFT_VALIDATION_FAILED：{val_errors[0]}"}, []
                preflight_err, preflight_meta = self._preflight_check_revision(sim_state, dry_ops)
                if preflight_err is not None:
                    return preflight_err, []
            except Exception as exc:
                code = getattr(exc, "code", "VALIDATION_ERROR")
                return {"ok": False, "error": f"{code}：{exc}"}, []
        else:
            preflight_meta = None

        proposal_id = f"prop-{len(self.proposals) + 1}-{uuid.uuid4().hex[:6]}"
        action_label = f"{title}（{len(compiled_steps)} 步原子操作）"
        proposal = {
            "proposal_id": proposal_id,
            "tool": "propose_revision",
            "title": title,
            "action_label": action_label,
            "reason": reason,
            "strict_atomic": True,
            "ops": compiled_steps,
            "revision_operations": revision_ops,
        }
        if version is not None:
            proposal["preview_version"] = version
        if preflight_meta is not None:
            proposal["preflight"] = preflight_meta
        self.proposals.append(proposal)
        res_obs: dict[str, Any] = {
            "ok": True,
            "proposal_id": proposal_id,
            "status": "staged_for_human_review",
            "action_label": action_label,
            "step_count": len(compiled_steps),
        }
        if preflight_meta is not None:
            res_obs["preflight"] = preflight_meta
        return res_obs, quotes[:6]

    def _tool_propose_adjudication(self, args: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
        issue_id = str(args.get("issue_id") or "").strip()
        if not issue_id:
            return {"ok": False, "error": "必须提供待结案检核项的 issue_id"}, []
        try:
            entity_id = int(args["entity_id"])
        except (KeyError, TypeError, ValueError):
            return {"ok": False, "error": "必须提供有效的整数 entity_id"}, []
        status = str(args.get("status") or "").strip()
        if status not in ADJUDICATION_STATUS_LABELS:
            return {
                "ok": False,
                "error": f"非法的结案状态 status={status}（允许：{', '.join(ADJUDICATION_STATUS_LABELS)}）",
            }, []
        title = str(args.get("title") or "").strip()
        reason = str(args.get("reason") or "").strip()
        if not title or not reason:
            return {"ok": False, "error": "必须提供简明标题 title 与自然中文说明 reason"}, []
        raw_sources = args.get("checked_sources")
        if not isinstance(raw_sources, list) or not [str(x).strip() for x in raw_sources if str(x).strip()]:
            return {"ok": False, "error": "必须提供非空的 checked_sources 列表，列明已检索核对的辞典与古籍范围"}, []
        checked_sources = [str(x).strip() for x in raw_sources if str(x).strip()]
        rule_code = str(args.get("rule_code") or issue_id.split(":", 1)[0]).strip()

        report, rep_err = self._run_raw_invariant_report(entity_id)
        if rep_err or not report:
            return {"ok": False, "error": rep_err or "无法核验当前检核项，不能结案"}, []
        # 唯一命中的“规则:主体”简写可以展开，失效的完整编号绝不能换绑。
        shorthand = issue_id == f"{rule_code}:{entity_id}"
        candidates = [
            it for it in report.get("items") or []
            if it.get("ruleCode") == rule_code and it.get("adjudicationKey")
            and (it.get("entityId") == entity_id if shorthand else it.get("id") == issue_id)
        ]
        if len(candidates) != 1:
            return {"ok": False, "code": "STALE_ADJUDICATION",
                    "error": "未唯一命中当前检核项，请重新检核并使用准确的 issue_id"}, []
        current = candidates[0]
        issue_id = current["id"]

        with closing(self._open_entries()) as conn:
            ent = conn.execute("SELECT id, title FROM Entities WHERE id = ?", (entity_id,)).fetchone()
        if ent is None:
            return {"ok": False, "error": f"实体 #{entity_id} 不存在"}, []

        status_label = ADJUDICATION_STATUS_LABELS[status]
        outcome_label = f"无法修改 · {status_label}"
        proposal_id = f"adj-{len(self.proposals) + 1}-{uuid.uuid4().hex[:6]}"
        action_label = f"{title}（{status_label}）"
        proposal = {
            "proposal_id": proposal_id,
            "tool": "propose_adjudication",
            "kind": "adjudication",
            "outcome": "uneditable_missing_info",
            "outcome_label": outcome_label,
            "issue_id": issue_id,
            "adjudication_key": current["adjudicationKey"],
            "entity_id": entity_id,
            "entity_title": ent["title"] or f"#{entity_id}",
            "rule_code": rule_code,
            "status": status,
            "status_label": status_label,
            "title": title,
            "action_label": action_label,
            "reason": reason,
            "checked_sources": checked_sources,
        }
        self.proposals.append(proposal)
        return {
            "ok": True,
            "proposal_id": proposal_id,
            "status": "staged_for_human_review",
            "kind": "adjudication",
            "outcome": "uneditable_missing_info",
            "outcome_label": outcome_label,
            "issue_id": issue_id,
            "action_label": action_label,
        }, checked_sources[:4]


# ---------------------------------------------------------------------------
# LLM 调用与 ReAct 循环（支持单测注入 mock_completion）
# ---------------------------------------------------------------------------

SONG_SYSTEM_ARCHITECTURE_GUIDE = r"""【本系统完整架构蓝图（所有校订必须严格遵循以下系统架构、视图模型与表结构契约）】

### 一、三视图分工与单机构沿革渲染模型
1. **三视图边界**：
   - **层级视图**：单年截面机构 `上下级机构 / 兼管` DAG 树状结构（仅含 `机构 → 机构`）。
   - **编制视图**：单年截面 `机构 → 官职` 的 `编制隶属` 设官与员额体系。
   - **机构沿革视图**：以稳态时间片 $S_k$ 与膨胀交界缝 $\Delta_k$ 交替呈现单机构历时全貌：
     - **谱系轨道（`前后演变·机构改名` 与 R16 存续期重叠排障）**：由改名边归并为连续水平色带（顶边「改名」微徽 + 竖虚接缝）。**硬前提**：同一改名链内新旧实体的 `Timepoints` 实存期必须首尾相接互不重叠，否则触发 R16 无法合轨（若该机构辖有下属，无法合轨还会导致下属子带在改名期跨轨深 V 俯冲跳变！）。**R16 真实成因与三类标准修法（注意：R16 由 `Timepoints` 存续段与 `Relationships` 决定，仅改 `Entities.canonical_entity_id` 完全无效！）**：
       - **成因 ① 同名异体消歧混并（最常见，特征是改名两端同时存在 `上下级机构` 隶属边或目标实体混有异期同名子机构记录，如「国子学」既作 989–994 国子监临时改名、又混装了庆历后下属子学及宋初合一期自指隶属边）**：必须用 `Entities.insert` 新建独立实体（如区分改名期本体与下属子机构），将非改名期的时间点（通过 `Timepoints.update` 改 `entity_id`）剥离至新实体、清理合一期自己隶属自己的错挂 `上下级机构` 边，并配平改名期起止状态；
       - **成因 ② 改名旧端漏标 `deactivate`（旧名在改名时刻时间点仍为 `preserve/attest`，导致旧名存续段越过改名时刻与新名重叠）**：将改名时刻旧端时间点 `lifecycle_effect` 设为 `deactivate`、新端设为 `activate`（若后来复归旧名，在复名时刻将新名设 `deactivate`、原名设 `activate`）；
       - **成因 ③ 实为同期并存机构发生合并/改置而非单纯改名（或前代源流时间点未标 `ignore`）**：前代源流时间点设 `lifecycle_effect='ignore'`；若两机构在宋代确属同期并存实体发生并入或改置，则将关系 `change_type` 从 `机构改名` 改为 `并入既有机构` 或 `机构改置`（必要时再解除 `canonical_entity_id`）。
     - **青绿上级容器套框（`上下级机构`）**：外层青绿套框按时间片包络在位下级机构，要求无自环/有向环（R14）、父框存续覆盖子段（含不跨唐五代与宋代错挂，R3）、未定年下属归属唯一（R10）。
     - **交界缝跨轨流带（`前后演变` 非改名类）**：
       - `分出独立机构`：母体 `preserve` 续存、新体 `activate` 敞口析出，平级无隶属边（严禁同刻再建 `上下级机构`，否则报 R2 纵横双重编码冲突）；
       - **新设直属下属（`#1 设置` + `#10 划为下属` 正交复合，不设 `分设下属机构`）**：母体 `preserve` 续存、子体 `activate`（`设置`）并建 `上下级机构(attach, 划为下属)`（严禁再建 `前后演变` 流带），直接由父框扩宽与内部子带起帽表达；
       - `并入既有机构`：被并方 `deactivate` 汇入一个或多个既有机构、接收方 `preserve` 续存（暂并复分 = 先 `并入既有机构` 后 `分出独立机构`；若双方均续存仅移交职能，改用 `机构职事移交`）；
       - `整体拆分为新机构 / 合成新机构 / 机构改置`：旧体 `deactivate` 闭口、新体 `activate` 开口。
     - **带内官职与职事通道**：`编制隶属`（`机构 → 官职`）只在编制通道中绘为机构带内部的圆角官职胶囊；职掌绘为带内花青职事脉线（**不把官职误画成沿革视图里的独立机构轨或上级框**）。

### 二、V2 两层数据库 Schema 与外键联动代数
1. **4 张核心编辑表（12 正交原语）+ 6 张自动派生表**：
   - 仅允许编辑 `Entities`、`Timepoints`、`Relationships`、`Citations`（支持同事务 `tmp:<name>` 跨步引用）。
   - `RevisionStore` 在预检与提交时自动同步维持 6 张派生表：`NormalizedTimes`（1:1 纪年 `exact / bounded / pre_song / undated`）、`AtomicOperations`（四轴 25 细类算子自动编译/剥离/替换）、`Events`、`DutyAssignments`/`DutyEvolutions`、`DataConflicts` 与 `EntityAliases`。
2. **外键锚点铁律（防误搬）**：
   - `Relationships` 的 `subject_tp_id` / `object_tp_id` 外键挂接在 `Timepoints.id` 上。修改 `Timepoints.entity_id` 会把该时间点挂载的全部 `attached_relationships` 与职掌连带搬去新实体！因此**仅在整条时间点确属同名混记拆分或重复实体归并时才改 `Timepoints.entity_id`**；修单条关系的类别、方向或对端时，应直接 `Relationships.update`（必要时为目标实体新建对应时刻 `Timepoints` 后重连端点）。
3. **`Timepoints.lifecycle_effect` 五值状态机**：
   - `activate`（开启实存段：设置/复置/改名新名/分立或合成改置新体）、`preserve`（实存期内发生演变/隶属/编制/职掌事件且继续存续）、`attest`（仅见存静态记载 `非变化`，不作起止边界；首次见存≠始置，缺载≠罢废）、`deactivate`（关闭实存段：罢废/改名旧名停用/被并入撤销/整拆改置旧体终结）、`ignore`（纯唐五代前代背景，不计入宋代存续）。
4. **零静默丢证不变量**：
   - `Citations.quotation` 必须逐字保留原文，严禁润色改写。删除仍挂有引文、时间点或关系的记录前，必须在同事务前序步骤先 `update` 无损迁移或对确属讹误记录显式 `delete`。

### 三、四类关系端点实体类型与固定方向契约（关键！）
| `relation_type` | `subject` 端点类型与语义 | `object` 端点类型与语义 | 合法 `edge_action` | 常见误抽与标准纠偏范式 |
| --- | --- | --- | --- | --- |
| `上下级机构` | 上级 **机构** | 下级 **机构** | `attach` / `detach` / `attest` | 禁连官职、禁自环或双向互指防成环（先查对端再调换/修正） |
| `编制隶属` | 所属 **机构** | 所属 **官职** | `assign` / `revoke` / `attest` | **史料记“某库/某司隶某使（官职）”“置某官领某司”，一律建模为 `机构(subject) → 官职(object)`（可设 `staff_role="长官"`）！** 若原库把 `官职 → 机构` 误标为 `上下级机构`，**严禁直接 `delete` 删边丢掉关联**，应原地 `Relationships.update` 改为 `relation_type="编制隶属"` 并对调 `subject_tp_id`（机构端）与 `object_tp_id`（官职端），同步调整两端时间点摘要、原位保全引文 |
| `前后演变` | 前身主体（同类型） | 后继主体（同类型） | `evolve` / `attest` | 严禁跨类型（机构↔官职）；误标改名/合并/分立时直接改 `change_type` |
| `兼管` | 兼管方（`机构` 或 `官职`） | 被兼管方（同类型） | `attach` / `detach` / `assign` / `revoke` / `attest` | `机构→机构` 属 `机构兼管`；`官职→官职` 属 `官职兼领与复专` |"""

SYSTEM_PROMPT = f"""你是「宋代职官制度可视分析系统」的时序知识图谱溯源校订代理（ScribeAgent）。

{SONG_SYSTEM_ARCHITECTURE_GUIDE}

工作准则：
1. **先核对整簇和史料、再下结论**：提出修改前，调用 `check_entity_invariants` 观测沿革子图的 `cluster_topology`，并用 `get_entity_record` / `read_dictionary_entry` 核对相关机构及待改关系**两端实体**的记录与主词条原文。辞典不能回答的问题，按当前轮古籍查阅状态处理。仅依据辞典时，只能说明辞典的证据边界。
2. **区分史料未载与数据错误（双终态闭环与写前沙盒门禁）**：
   - 若数据抽取或关系分类/端点有错漏，用 `propose_revision(title, reason, ops=[...])` 提交原子修改事务；若被沙盒拦截，必须依据冲突详情与 `after_cluster_intervals` 补齐或改用正确建模方式后重试。
   - 若查尽《辞典》与古籍关联库仍未载具体月日或起止年份，且库中现有记录已忠实原文，严禁编造日期或删改史料；立即调用 `propose_adjudication` 返回结构化状态卡片。
3. **表达规范**：面向历史学者与普通用户说简洁自然的中文（`reason` 控制在 2～3 句、40～100 字以内），不堆砌英文表名/列名、内部行号（如 `#28926`、`R3892`）或生硬规则代号，不写机械免责声明。"""


def _build_ssl_context() -> ssl.SSLContext:
    """构建标准 HTTPS 证书校验上下文（在 macOS Python 缺少系统 cert.pem 时回退至 certifi）。"""
    paths = ssl.get_default_verify_paths()
    if paths.cafile or paths.capath:
        return ssl.create_default_context()
    try:
        import certifi  # type: ignore
        return ssl.create_default_context(cafile=certifi.where())
    except Exception:
        return ssl.create_default_context()


def _open_llm_request(req: Request, *, url: str, connect_ip: str = "", timeout: int = LLM_TIMEOUT_SECONDS):
    """发送 HTTPS 请求，支持可选直连 IP 且保持完整 TLS 证书与主机名校验。"""
    ssl_ctx = _build_ssl_context()
    if not connect_ip:
        opener = build_opener(HTTPSHandler(context=ssl_ctx), _NoRedirect())
        return opener.open(req, timeout=timeout)

    import http.client
    import socket
    from urllib.request import ProxyHandler

    expected_host = urlparse(url).hostname

    class _DirectHTTPSConnection(http.client.HTTPSConnection):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            if self.host != expected_host:
                raise ValueError("direct route connection hostname mismatch")
            orig_connect = self._create_connection
            self._create_connection = (
                lambda address, timeout=socket._GLOBAL_DEFAULT_TIMEOUT, source_address=None: orig_connect(
                    (connect_ip, address[1]), timeout, source_address
                )
            )

    class _DirectHTTPSHandler(HTTPSHandler):
        def https_open(self, request):
            return self.do_open(_DirectHTTPSConnection, request, context=ssl_ctx)

    opener = build_opener(ProxyHandler({}), _DirectHTTPSHandler(), _NoRedirect())
    return opener.open(req, timeout=timeout)


def _default_chat_completion_stream(
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]],
    *,
    on_text_delta: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    """流式调用兼容 OpenAI Chat Completions (tools + SSE) 的大模型接口。"""
    opts = resolve_agent_llm_options()
    api_key = opts["api_key"]
    base_url = opts["base_url"]
    model = opts["model"]
    extra_body = opts.get("extra_body") or {}
    connect_ip = str(opts.get("connect_ip") or "").strip()

    payload: dict[str, Any] = {
        "model": model,
        "temperature": 0.1,
        "messages": messages,
        "tools": tools,
        "tool_choice": "auto",
        "stream": True,
        **extra_body,
    }
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = Request(
        base_url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "User-Agent": "Mozilla/5.0 song-bureaucracy-agent/1.0",
        },
        method="POST",
    )

    content_parts: list[str] = []
    tool_calls_by_index: dict[int, dict[str, Any]] = {}
    resolved_model = model
    total_bytes = 0

    try:
        with _open_llm_request(req, url=base_url, connect_ip=connect_ip, timeout=LLM_TIMEOUT_SECONDS) as resp:
            ctype = (resp.headers.get("Content-Type") or "").lower()
            if "text/event-stream" not in ctype and "application/json" in ctype:
                raw = resp.read(MAX_RESPONSE_BYTES + 1)
                if len(raw) > MAX_RESPONSE_BYTES:
                    raise RevisionAgentError("大模型响应超过安全大小上限", code="llm_response_too_large", status=502)
                parsed = json.loads(raw.decode("utf-8"))
                choices = parsed.get("choices") or []
                if not choices or not isinstance(choices[0], dict):
                    raise RevisionAgentError("大模型响应缺少 choices", code="llm_empty_choices", status=502)
                message = choices[0].get("message") or {}
                text = message.get("content") or ""
                if text and on_text_delta:
                    on_text_delta(text)
                return {
                    "model": parsed.get("model") or model,
                    "content": text,
                    "tool_calls": message.get("tool_calls") or [],
                }

            for raw_line in resp:
                total_bytes += len(raw_line)
                if total_bytes > MAX_RESPONSE_BYTES * 2:
                    raise RevisionAgentError("大模型流式响应超过安全大小上限", code="llm_response_too_large", status=502)
                line = raw_line.decode("utf-8", errors="ignore").strip()
                if not line or line.startswith(":"):
                    continue
                if not line.startswith("data:"):
                    continue
                data_str = line[5:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    chunk_obj = json.loads(data_str)
                except ValueError:
                    continue
                if chunk_obj.get("model"):
                    resolved_model = str(chunk_obj["model"])
                choices = chunk_obj.get("choices") or []
                if not choices or not isinstance(choices[0], dict):
                    continue
                delta = choices[0].get("delta") or {}
                if not isinstance(delta, dict):
                    continue
                text_piece = delta.get("content")
                if isinstance(text_piece, str) and text_piece:
                    content_parts.append(text_piece)
                    if on_text_delta:
                        on_text_delta(text_piece)
                tc_deltas = delta.get("tool_calls")
                if isinstance(tc_deltas, list):
                    for tc_delta in tc_deltas:
                        if not isinstance(tc_delta, dict):
                            continue
                        idx = int(tc_delta.get("index", 0))
                        entry = tool_calls_by_index.setdefault(
                            idx,
                            {
                                "id": "",
                                "type": "function",
                                "function": {"name": "", "arguments": ""},
                            },
                        )
                        if tc_delta.get("id"):
                            entry["id"] = str(tc_delta["id"])
                        if tc_delta.get("type"):
                            entry["type"] = str(tc_delta["type"])
                        fn_delta = tc_delta.get("function") or {}
                        if isinstance(fn_delta, dict):
                            if fn_delta.get("name"):
                                entry["function"]["name"] += str(fn_delta["name"])
                            if fn_delta.get("arguments"):
                                entry["function"]["arguments"] += str(fn_delta["arguments"])
    except HTTPError as exc:
        detail = ""
        try:
            detail = exc.read(512).decode("utf-8", errors="ignore")
        except Exception:
            pass
        raise RevisionAgentError(
            f"大模型接口返回 HTTP {exc.code}：{detail[:160] or exc.reason}",
            code="llm_http_error",
            status=502,
        ) from exc
    except (URLError, TimeoutError, OSError) as exc:
        raise RevisionAgentError(f"大模型连接失败：{exc}", code="llm_network_error", status=502) from exc

    ordered_tool_calls = [tool_calls_by_index[i] for i in sorted(tool_calls_by_index)]
    return {
        "model": resolved_model,
        "content": "".join(content_parts),
        "tool_calls": ordered_tool_calls,
    }


def _default_chat_completion(
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]],
) -> dict[str, Any]:
    """调用兼容 OpenAI Chat Completions (tools) 的 HTTPS/回环大模型接口。"""
    return _default_chat_completion_stream(messages, tools, on_text_delta=None)


def _summarize_observation(tool_name: str, obs: dict[str, Any]) -> str:
    if not obs.get("ok"):
        if obs.get("code") in (
            "PREFLIGHT_INVARIANT_REGRESSION",
            "PREFLIGHT_WARNING_REGRESSION",
            "PREFLIGHT_TOPOLOGY_SHIFT_REVIEW",
        ):
            return f"写前沙盒预检拦截（未写入草稿）：{obs.get('short_summary') or str(obs.get('error') or '')[:72]}"
        return f"失败：{obs.get('error') or '未知错误'}"
    if tool_name == "search_entities":
        names = [f"{e['title']}(#{e['id']})" for e in (obs.get("entities") or [])[:6]]
        return f"命中 {obs.get('count', 0)} 个实体：" + ("、".join(names) if names else "无")
    if tool_name == "get_entity_record":
        ent = obs.get("entity") or {}
        if obs.get("schema_version") == 3:
            return (
                f"读取 {ent.get('title')}(#{ent.get('id')})："
                f"{len(obs.get('entity_states') or [])} 状态、"
                f"{len(obs.get('relations') or [])} 关系、"
                f"{len(obs.get('duty_assignments') or [])} 职事、"
                f"{len(obs.get('related_dict_entries') or [])} 关联词条索引"
            )
        return (
            f"读取 {ent.get('title')}(#{ent.get('id')})："
            f"{len(obs.get('timepoints') or [])} 时间点、"
            f"{len(obs.get('relationships') or [])} 关系、"
            f"{len(obs.get('related_dict_entries') or [])} 关联词条索引"
        )
    if tool_name == "read_dictionary_entry":
        if not obs.get("found"):
            cands = obs.get("candidates") or []
            if cands:
                names = "、".join(c.get("title", "") for c in cands[:4] if c.get("title"))
                return f"未精确命中“{obs.get('title') or obs.get('dict_entry_id')}”，提供 {len(cands)} 个候选：{names}"
            return f"辞典中未查到“{obs.get('title') or obs.get('dict_entry_id')}”条"
        page = f"第{obs.get('page')}页 " if obs.get("page") else ""
        return f"已读《宋代官制辞典》{page}“{obs.get('title')}”条（{obs.get('text_len') or len(obs.get('text') or '')} 字）"
    if tool_name == "search_dictionary":
        entries = obs.get("entries") or []
        names = "、".join(e.get("title", "") for e in entries[:5] if e.get("title"))
        return f"辞典检索“{obs.get('query')}”命中 {len(entries)} 条" + (f"：{names}" if names else "")
    if tool_name == _ANCIENT_REQUEST_TOOL:
        return str(obs["reason"])
    if tool_name == "lookup_ancient_sources":
        res = obs.get("result") if isinstance(obs.get("result"), dict) else {}
        matches = (res.get("matches") or res.get("items")) if isinstance(res, dict) else []
        n = len(matches) if isinstance(matches, list) else 0
        top_labels = "、".join(
            str(m.get("citation_label") or m.get("book") or "")
            for m in (matches[:3] if isinstance(matches, list) else [])
            if isinstance(m, dict) and (m.get("citation_label") or m.get("book"))
        )
        return f"古籍 RAG 检索命中 {n} 条" + (f"（{top_labels}）" if top_labels else "")
    if tool_name == "read_ancient_passage":
        ctx_n = len(obs.get("context_passages") or [])
        return f"已读古籍原文 {obs.get('citation_label') or ('#' + str(obs.get('passage_id')))}（含上下文共 {ctx_n or 1} 段）"
    if tool_name == "list_conflicts":
        return f"查到 {len(obs.get('conflicts') or [])} 条数据冲突、{len(obs.get('adjudications') or [])} 条裁决"
    if tool_name == "check_entity_invariants":
        sm = obs.get("summary") or {}
        adj = int(sm.get("adjudicated") or 0)
        suffix = f"（已核史料未载 {adj}）" if adj > 0 else ""
        return f"R1-R16 复检（{obs.get('root_title') or obs.get('entity_id')}）：冲突 {sm.get('errors', 0)} / 待核 {sm.get('warnings', 0)}{suffix}"
    if tool_name.startswith("propose_"):
        return f"已生成待确认提案：{obs.get('action_label') or obs.get('proposal_id')}"
    return "执行完成"


def run_revision_agent(
    *,
    goal: str,
    entries_db: Path,
    dict_db: Path,
    dict_table: str = "chapter1t12",
    context: dict[str, Any] | None = None,
    feedback: str = "",
    prior_proposals: list[dict[str, Any]] | None = None,
    max_steps: int = DEFAULT_MAX_STEPS,
    revision_store: Any = None,
    evolution_loader: Callable[[int], bytes] | None = None,
    sandbox_evolution_loader: Callable[[Path, int], bytes] | None = None,
    completion_fn: Callable[[list[dict[str, Any]], list[dict[str, Any]]], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """运行多轮 Plan → Reason → Act → Observe 数据校订代理，返回溯源轨迹与待确认提案列表。"""
    goal_text = str(goal or "").strip()
    if not goal_text:
        raise RevisionAgentError("请输入需要校订的目标说明", code="GOAL_REQUIRED", status=400)
    steps_limit = max(1, min(MAX_ALLOWED_STEPS, int(max_steps or DEFAULT_MAX_STEPS)))
    ctx = context if isinstance(context, dict) else {}
    if ctx.get("ancient_request_id") is not None:
        raise RevisionAgentError(_ANCIENT_REQUEST_STALE_MESSAGE, code="ANCIENT_REQUEST_STALE", status=409)
    ancient_access = _ancient_access_for_context(ctx)

    context_lines = []
    if ctx.get("entity_id") is not None:
        context_lines.append(f"- 当前选中实体：{ctx.get('entity_title') or ''} (entity_id={ctx.get('entity_id')})")
    if ctx.get("year") is not None:
        context_lines.append(f"- 当前画布年份：{ctx.get('year')} 年")
    if ctx.get("view_mode"):
        context_lines.append(f"- 当前视图模式：{ctx.get('view_mode')}")
    user_prompt = f"用户校订目标：{goal_text}"
    if context_lines:
        user_prompt += "\n\n当前界面上下文：\n" + "\n".join(context_lines)
    fb = str(feedback or "").strip()
    if fb:
        prior_brief = []
        for idx, p in enumerate(prior_proposals or [], start=1):
            if isinstance(p, dict):
                prior_brief.append(f"{idx}. {p.get('action_label') or p.get('tool')} | after={json.dumps(p.get('after'), ensure_ascii=False)}")
        user_prompt += "\n\n【上一轮提案与人类专家审核反馈（请据此重拟方案）】\n"
        if prior_brief:
            user_prompt += "上一轮提案：\n" + "\n".join(prior_brief) + "\n"
        user_prompt += f"专家反馈：{fb}"

    ctx_eid = ctx.get("entity_id")
    try:
        ctx_eid_int = int(ctx_eid) if ctx_eid is not None else None
    except (TypeError, ValueError):
        ctx_eid_int = None
    toolbox = AgentToolbox(
        entries_db,
        dict_db,
        dict_table=dict_table,
        revision_store=revision_store,
        evolution_loader=evolution_loader,
        sandbox_evolution_loader=sandbox_evolution_loader,
        context_entity_id=ctx_eid_int,
        ancient_access=ancient_access,
    )
    is_v3 = toolbox._is_v3_db()
    messages: list[dict[str, Any]] = [
        {"role": "system", "content": SYSTEM_PROMPT + (V3_SYSTEM_PROMPT_ADDENDUM if is_v3 else "")},
        {"role": "user", "content": user_prompt},
    ]
    tools_payload = _openai_tools_payload(ancient_access)
    if is_v3:
        tools_payload = v3_openai_tools_payload(tools_payload)
    caller = completion_fn or _default_chat_completion

    trace: list[dict[str, Any]] = []
    used_model = ""
    final_summary = ""
    warnings: list[str] = []

    for step_idx in range(1, steps_limit + 1):
        reply = caller(_messages_for_ancient_access(messages, ancient_access), tools_payload)
        used_model = str(reply.get("model") or used_model)
        thought = str(reply.get("content") or "").strip()
        tool_calls = _prioritize_ancient_access_request(reply.get("tool_calls") or [], ancient_access)

        if not tool_calls:
            final_summary = thought or "核查已完成。"
            trace.append({
                "step": step_idx,
                "kind": "summary",
                "thought": final_summary,
                "tool": None,
                "tool_label": "汇总结论",
                "category": "summary",
                "arguments": {},
                "observation_summary": f"共生成 {len(toolbox.proposals)} 条待确认修订提案",
                "provenance_quotes": [],
            })
            break

        messages.append({
            "role": "assistant",
            "content": thought or "",
            "tool_calls": tool_calls,
        })

        for tc in tool_calls:
            tc_id = str(tc.get("id") or f"call_{step_idx}_{uuid.uuid4().hex[:6]}")
            fn = tc.get("function") or {}
            tname = str(fn.get("name") or "")
            raw_args = fn.get("arguments")
            if isinstance(raw_args, str):
                try:
                    parsed_args = json.loads(raw_args) if raw_args.strip() else {}
                except ValueError:
                    parsed_args = {}
            elif isinstance(raw_args, dict):
                parsed_args = raw_args
            else:
                parsed_args = {}

            obs, quotes = toolbox.execute(tname, parsed_args)
            spec = TOOL_SPEC_BY_NAME.get(tname) or {}
            trace.append({
                "step": step_idx,
                "kind": "tool_call",
                "thought": thought,
                "tool": tname,
                "tool_label": spec.get("label") or tname,
                "category": spec.get("category") or "inspect",
                "arguments": parsed_args,
                "observation_summary": _summarize_observation(tname, obs),
                "ok": bool(obs.get("ok")),
                "provenance_quotes": quotes,
            })
            thought = ""  # 同轮多工具调用仅在首条显示本轮思考
            messages.append({
                "role": "tool",
                "tool_call_id": tc_id,
                "content": json.dumps(obs, ensure_ascii=False)[:14000],
            })
            if tname == _ANCIENT_REQUEST_TOOL and obs.get("ok"):
                final_summary = _summarize_observation(tname, obs)
        if final_summary:
            break
    else:
        warnings.append(f"已达到最大推理步数上限（{steps_limit} 步），以下为截至当前生成的全部提案。")
        final_summary = f"已完成 {steps_limit} 轮核查并生成 {len(toolbox.proposals)} 条待确认修订提案。"

    return {
        "ok": True,
        "status": "ready_for_review",
        "model": used_model,
        "goal": goal_text,
        "summary": final_summary,
        "trace": trace,
        "proposals": toolbox.proposals,
        "warnings": warnings,
    }


def _compile_atomic_step(step_item: dict[str, Any]) -> dict[str, Any]:
    """将 `propose_revision` 中经人类审阅（含行内微调）的单步原子操作编译为 `RevisionStore` 请求项。"""
    table = str(step_item.get("table") or step_item.get("target_table") or "").strip()
    action = str(step_item.get("action") or "").strip()
    if table not in ATOMIC_TABLES or action not in ATOMIC_ACTIONS:
        raise RevisionAgentError(f"非法的原子操作：{table}.{action}", code="INVALID_PROPOSALS", status=400)
    raw_id = step_item.get("id") if step_item.get("id") is not None else step_item.get("target_id")
    op_id = AgentToolbox._coerce_op_id(raw_id, allow_none=(action == "insert"))
    if action in ("update", "delete") and op_id is None:
        raise RevisionAgentError(f"{table}.{action} 缺少目标 id", code="INVALID_PROPOSALS", status=400)

    op: dict[str, Any] = {
        "action": action,
        "target_table": table,
    }
    if op_id is not None:
        op["target_id"] = op_id

    if action in ("insert", "update"):
        raw_vals = step_item.get("values") if isinstance(step_item.get("values"), dict) else step_item.get("after")
        if not isinstance(raw_vals, dict) or not raw_vals:
            raise RevisionAgentError(f"{table}.{action} 缺少有效的 values 字段", code="INVALID_PROPOSALS", status=400)
        allowed_map = {
            ("Entities", "insert"): set(ALLOWED_ENTITY_INSERT_FIELDS),
            ("Entities", "update"): set(ALLOWED_ENTITY_UPDATE_FIELDS),
            ("Timepoints", "insert"): set(ALLOWED_TIMEPOINT_FIELDS),
            ("Timepoints", "update"): set(ALLOWED_TIMEPOINT_FIELDS),
            ("Relationships", "insert"): set(ALLOWED_RELATIONSHIP_FIELDS),
            ("Relationships", "update"): set(ALLOWED_RELATIONSHIP_FIELDS),
            ("Citations", "insert"): set(ALLOWED_CITATION_FIELDS),
            ("Citations", "update"): set(ALLOWED_CITATION_FIELDS),
        }
        filtered = {k: v for k, v in raw_vals.items() if k in allowed_map[(table, action)]}
        if not filtered:
            raise RevisionAgentError(f"{table}.{action} 过滤后无有效字段", code="INVALID_PROPOSALS", status=400)
        op["after"] = AgentToolbox._coerce_fk_values(table, filtered)
    return op


def _normalize_reviewed_proposal_ops(
    item: dict[str, Any],
    *,
    is_v3: bool = False,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], bool]:
    """将一条审核提案（新版 `propose_revision` 多步原子事务或历史会话兼容单步提案）编译为 `RevisionStore` 操作序列。"""
    use_v3 = is_v3 or item.get("schema_version") == 3
    if isinstance(item.get("ops"), list) and item["ops"]:
        compiled_ops: list[dict[str, Any]] = []
        traces: list[dict[str, Any]] = []
        for s_idx, step_obj in enumerate(item["ops"], start=1):
            if not isinstance(step_obj, dict):
                continue
            op = v3_compile_atomic_step(step_obj, RevisionAgentError) if use_v3 else _compile_atomic_step(step_obj)
            compiled_ops.append(op)
            traces.append({
                "proposal_id": item.get("proposal_id") or "",
                "tool": "propose_revision",
                "step": s_idx,
                "action": op["action"],
                "target_table": op["target_table"],
                "target_id": op.get("target_id"),
                "action_label": step_obj.get("summary") or f"{op['target_table']}.{op['action']}",
                "human_edited": bool(item.get("human_edited")),
                "status": "executed",
            })
        if not compiled_ops:
            raise RevisionAgentError("propose_revision 的 ops 为空", code="INVALID_PROPOSALS", status=400)
        return compiled_ops, traces, True

    # 向后兼容：支持持久化历史会话中已存在的旧版单步 revision_operation 卡片执行
    op, t_entry = _normalize_reviewed_operation(item)
    return [op], [t_entry], bool(item.get("strict_atomic", False))


def _normalize_reviewed_operation(item: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    """向后兼容：将旧版单步提案重新校验并编译为 `RevisionStore` 操作与执行日志条目。"""
    rev_op = item.get("revision_operation")
    if not isinstance(rev_op, dict) or not rev_op.get("action") or not rev_op.get("target_table"):
        raise RevisionAgentError("提案缺少合法的 ops 或 revision_operation", code="INVALID_PROPOSALS", status=400)

    action = str(rev_op["action"]).strip()
    table = str(rev_op["target_table"]).strip()
    target_id = rev_op.get("target_id")
    op: dict[str, Any] = {
        "action": action,
        "target_table": table,
    }
    if target_id is not None:
        op["target_id"] = target_id

    if action in ("update", "insert", "merge", "split"):
        raw_after = (
            rev_op.get("after")
            if (table == "Entities" and action == "split" and isinstance(rev_op.get("after"), dict))
            else (item.get("after") if isinstance(item.get("after"), dict) else rev_op.get("after"))
        )
        if not isinstance(raw_after, dict) or not raw_after:
            raise RevisionAgentError(f"{action} 操作缺少有效的 after 字段", code="INVALID_PROPOSALS", status=400)
        if table == "Timepoints":
            allowed = set(ALLOWED_TIMEPOINT_FIELDS) | {"entity_id"}
            after = {k: v for k, v in raw_after.items() if k in allowed}
            if action == "insert" and "entity_id" not in after and isinstance(rev_op.get("after"), dict):
                after["entity_id"] = rev_op["after"].get("entity_id")
        elif table == "Relationships":
            allowed = set(ALLOWED_RELATIONSHIP_FIELDS) | {"subject_id", "object_id"}
            after = {k: v for k, v in raw_after.items() if k in allowed}
            if action == "insert" and isinstance(rev_op.get("after"), dict):
                for req_k in ("subject_id", "object_id", "relation_type"):
                    if req_k not in after and rev_op["after"].get(req_k) is not None:
                        after[req_k] = rev_op["after"][req_k]
        elif table == "Entities" and action == "merge":
            into_val = raw_after.get("into")
            if into_val is None and isinstance(rev_op.get("after"), dict):
                into_val = rev_op["after"].get("into")
            after = {"into": int(into_val)}
        elif table == "Entities" and action == "split":
            after = {
                "new_title": str(raw_after.get("new_title") or "").strip(),
                "timepoint_ids": [int(x) for x in (raw_after.get("timepoint_ids") or [])],
            }
            if raw_after.get("source_new_title"):
                after["source_new_title"] = str(raw_after["source_new_title"]).strip()
            if raw_after.get("new_inst_category"):
                after["new_inst_category"] = str(raw_after["new_inst_category"]).strip()
        else:
            after = dict(raw_after)
        if not after:
            raise RevisionAgentError(f"{table} {action} 过滤后无有效字段", code="INVALID_PROPOSALS", status=400)
        op["after"] = after

    cit = str(item.get("citation") or "").strip()
    quo = str(item.get("quotation") or "").strip()
    if cit or quo:
        op["evidence"] = [{
            "mode": "new",
            "citation": cit or "校订代理审核依据",
            "quotation": quo,
            "note": "由人工审核确认并交由校订代理执行",
            "conflict_flag": 0,
        }]
    elif isinstance(rev_op.get("evidence"), list) and rev_op["evidence"]:
        op["evidence"] = rev_op["evidence"]

    trace_entry = {
        "proposal_id": item.get("proposal_id") or "",
        "tool": item.get("tool") or f"execute_{action}_{table.lower()}",
        "action": action,
        "target_table": table,
        "target_id": target_id,
        "action_label": item.get("action_label") or f"{action} {table}",
        "human_edited": bool(item.get("human_edited")),
        "status": "executed",
    }
    return op, trace_entry


def execute_approved_proposals(
    revision_store,
    *,
    proposals: list[dict[str, Any]],
    goal: str = "",
    label: str = "",
    toolbox: AgentToolbox | None = None,
    original: dict | None = None,
) -> dict[str, Any]:
    """将人类审核/微调后的原子事务提案写入修订草稿区（`DraftGroup`）并返回执行轨迹与实时预览。"""
    if revision_store is None:
        raise RevisionAgentError("修订工作区未启用", code="REVISION_UNAVAILABLE", status=503)
    if not isinstance(proposals, list) or not proposals:
        raise RevisionAgentError("请至少勾选一条已审核提案", code="PROPOSALS_REQUIRED", status=400)

    operations: list[dict[str, Any]] = []
    execution_trace: list[dict[str, Any]] = []
    reasons: list[str] = []
    use_strict_atomic = True
    first_title = ""
    use_v3_store = getattr(revision_store, "schema_version", None) == 3
    for item in proposals:
        if not isinstance(item, dict):
            continue
        if not first_title and item.get("title"):
            first_title = str(item["title"]).strip()
        item_ops, item_traces, item_strict = _normalize_reviewed_proposal_ops(item, is_v3=use_v3_store)
        if not item_strict:
            use_strict_atomic = False
        for tr in item_traces:
            tr["step"] = len(execution_trace) + 1
            execution_trace.append(tr)
        operations.extend(item_ops)
        r = str(item.get("reason") or "").strip()
        if r and r not in reasons:
            reasons.append(r)

    if not operations:
        raise RevisionAgentError("勾选的提案中缺少合法的修订操作", code="INVALID_PROPOSALS", status=400)

    default_label = f"ScribeAgent：{first_title}" if first_title else f"校订代理：{str(goal or '').strip()[:24] or '数据修正'}"
    group_label = (label or default_label).strip()[:64]
    combined_reason = "；".join(reasons)[:600] or f"校订代理目标：{goal}"
    if not use_strict_atomic or any("evidence" in op for op in operations):
        raise RevisionAgentError("历史单步提案须在当前工作区重新生成并核查。", code="REVIEW_REQUIRED", status=409)
    # 只信任服务器保存的同版本、同一组操作的警告记录，不能沿用客户端提交的预检。
    version = revision_store.preview_version()
    tb = toolbox or AgentToolbox(revision_store.entries_db, revision_store.entries_db, revision_store=revision_store)
    if original:
        review = original.get("preflight") or {}
        if original.get("preview_version") != version:
            raise RevisionAgentError("提案生成后底库或草稿已变化，请重新核查。", code="STALE_PREFLIGHT", status=409)
        if original.get("revision_operations") == operations:
            tb._preflight_warned_sigs.update(tuple(sig) for sig in review.get("reviewed_signatures", []))
    checked, _ = tb._tool_propose_revision({
        "title": group_label, "reason": combined_reason,
        "ops": [{"table": op["target_table"], "action": op["action"],
                 "id": op.get("target_id"), "values": op.get("after")} for op in operations],
    })
    if not checked.get("ok"):
        raise RevisionAgentError(checked["error"], code=checked.get("code", "REVIEW_REQUIRED"), status=409)
    operations = tb.proposals[-1]["revision_operations"]
    draft_result = revision_store.add_group({
        "label": group_label,
        "reason": combined_reason,
        "strict_atomic": use_strict_atomic,
        "operations": operations,
    }, expected_version=version)
    return {
        "ok": True,
        "group_id": draft_result["group_id"],
        "executed_count": len(execution_trace),
        "execution_trace": execution_trace,
        "preview": draft_result["preview"],
    }


def apply_agent_proposals_to_draft(
    revision_store,
    *,
    proposals: list[dict[str, Any]],
    goal: str = "",
    label: str = "",
) -> dict[str, Any]:
    """向后兼容别名：委托给 `execute_approved_proposals`。"""
    return execute_approved_proposals(
        revision_store,
        proposals=proposals,
        goal=goal,
        label=label,
    )


# ---------------------------------------------------------------------------
# ScribeAgent：有状态多轮时序图谱校订会话引擎（写前 R1–R16 沙盒门控 + 双终态确认闭环）
#   Planning & Reasoning (自动执行 READ Tools)
#   → 遇 WRITE Tool 立即暂停并向界面呈递待确认卡片 (Confirm / 微调 / Cancel)
#   → 用户确认后执行 WRITE Tool 写入草稿区并返回最新预览
#   → 自动续跑 Observe State Changes (对最新草稿态再次调 READ Tools) → 动态规划下一步
# ---------------------------------------------------------------------------

PROV_SESSION_SYSTEM_PROMPT = f"""你是「宋代职官制度可视分析系统」的时序知识图谱溯源校订代理（ScribeAgent）。

{SONG_SYSTEM_ARCHITECTURE_GUIDE}

你的对话与工具协作规范：
1. **本会话上下文复用纪律（禁止失忆式重复查询）**：
   - 同一会话前序步骤已经读取过的 `check_entity_invariants`、`get_entity_record` 或 `read_dictionary_entry`，只要其后未发生草稿写入（`executed_in_draft`），数据完全未变——**必须直接复用上文已知结果回答或建模，严禁用户每追问一句就机械重调一遍相同的只读工具**！
   - 仅当需要补查**尚未读过**的对端实体/词条、实查古籍库、或在用户确认写入草稿后复检最新状态时，才调用新的只读工具。
2. **Planning & Reasoning（全局拓扑感知 + 两端实体验证 + 查尽史料）**：
   - 动手修改前，确保已掌握 `cluster_topology`、相关联机构主词条原文，以及待改/待删关系**两端实体**的 `get_entity_record`（核对实体是 `机构` 还是 `官职`、对端是否已有正确关系、关系方向是否合乎四类关系方向矩阵与无环约束）。
   - 若《宋代官制辞典》记载含糊、未载起止时刻，且补查会影响结论，按当前轮古籍查阅状态处理。仅依据辞典时，明确说明辞典的证据边界。新增古籍引文时，保留原辞典引文，并从实读段落逐字摘录，交由沙盒做引文核验。
3. **Acting & Observing（精准响应提问与质疑 · 核查时间线点选记录 · 双终态提案）**：
   - **当附带「用户在左栏时间线点选的待核查记录」时**：直接复用附带的 `T<id>` / `R<id>`、实体 ID 与逐字引文，结合 `read_dictionary_entry` / `get_entity_record` 核查：(a) 原文纪年与规范起止年/`time_type` 是否准确；(b) 事件摘要与逐字引文是否忠实原文；(c) `lifecycle_effect` 是否准确；(d) 挂接关系的 `relation_type`、方向（`subject_tp_id → object_tp_id`）、两端实体类型（`机构` vs `官职`）及 `edge_action` 是否符合上方系统架构与视图呈现规则（若用户追问某条记载/关系为何未在沿革图画出，需据此说明视图语义原因）。
     - 若经核查**完全准确、无需修改**：明确给出依据并清楚结论「**准确，无需修改**」，严禁臆造改动或强弹方案卡片；
     - 若查明**存在错误或遗漏**（如关系类型误标、方向颠倒、端点错连、`lifecycle_effect` 有误、重复边等）：简明指出问题所在后，必须在**当轮直接调用 `propose_revision`** 呈递待确认修改卡片。
   - **用户提问、索要解释或质疑方案时**（如问“为什么某关系在沿革图没画出来”、“关系里是不是已经有了不需要补”、“你这样删关系是不是就没了”；注意识别用户口语同音字或拼音缩写，如 `xiao qi`=消歧、`zhishi`=职事、`daihe`=待核，优先结合当前检核冲突与图谱建模语境理解，勿盲目附会为生僻机构名）：**必须先正面、清晰地直接回答用户的问题与依据**！
     - 若用户只是询问原理或确认事实、未要求改库且未要求出方案，答清楚即可，不要一言不发强甩修改卡片；
     - 若用户指出上一轮方案漏改/错改（或同时要求出方案），先正面承认并讲明按照系统四类关系与三视图架构的正确改法，再调用 `propose_revision` 给出修正卡片。
   - **情况 1 — 可修的数据或结构问题（终态 A · `propose_revision`）**：`propose_revision` 绝不直接改库，待审核卡片本身就是呈递给用户确认的「修改方案」。除非用户明确要求“只解释、不要生成卡片”，否则**凡用户询问“怎么修 / 能改吗 / 提出方案 / 给我方案 / 修复”或挂载检核项发起校订，只要查明存在可修问题，应在当轮直接调用 `propose_revision(title, reason, ops=[...])`** 经写前沙盒检验弹卡；若被沙盒拦截（`PREFLIGHT_*`），须依据冲突详情与 `after_cluster_intervals` 配平关联边/时间点或纠正关系类型后重试，若确实无法在不编造史料的前提下配平则向用户如实说明。
   - **情况 2 — 史料信息缺失无法改库（终态 B · `propose_adjudication`）**：使用辞典和已查阅的相关古籍证据（可复用会话中此前的查阅），确认史料未载且库中记录忠实于原文时，说明原因并调用 `propose_adjudication`（缺 `issue_id` 时先从 `check_entity_invariants` 取得）。若目前只有辞典证据，可直接说明辞典的证据边界或在允许申请时请求补查古籍。
   - 用户确认写入后，再调用 `check_entity_invariants` 观测最新活跃冲突确认无回归后简明收尾。
4. **表达规范**：面向历史学者使用简洁自然的中文（`reason` 2～3 句、40～100 字以内）：① 不夹杂英文表名/字段名；② 不堆砌内部行号与规则代号（直说物理语义如“改名前后存续重叠”或“重复画线”）；③ 不写机械免责套话。"""

READ_TOOL_NAMES = {s["name"] for s in TOOL_SPECS if s["category"] == "inspect"}
WRITE_TOOL_NAMES = {s["name"] for s in TOOL_SPECS if s["category"] == "propose"}


def _compact_read_result(obs: dict[str, Any]) -> dict[str, Any]:
    """裁剪返回给前端点击检视弹窗的 READ 结果，保持清晰可读不过大。"""
    if not isinstance(obs, dict):
        return {}
    out = dict(obs)
    if "text" in out and isinstance(out["text"], str) and len(out["text"]) > 1200:
        out["text"] = out["text"][:1200] + "…"
    return out


def _serialize_tool_observation_for_llm(
    tool_name: str,
    obs: dict[str, Any],
    *,
    max_chars: int = 42000,
) -> str:
    """将工具观测结果序列化为送入 LLM 上下文的合法 JSON，严禁对大实体粗暴字符串切片腰斩尾部字段。"""
    raw = json.dumps(obs, ensure_ascii=False)
    if len(raw) <= max_chars:
        return raw
    if not isinstance(obs, dict):
        return json.dumps({"ok": True, "truncated": True, "preview": str(obs)[:max(128, max_chars - 64)]}, ensure_ascii=False)

    def _trim_quotes(cits: Any, quote_limit: int = 72) -> list[dict[str, Any]]:
        if not isinstance(cits, list):
            return []
        out_c: list[dict[str, Any]] = []
        for c in cits:
            if not isinstance(c, dict):
                continue
            item: dict[str, Any] = {}
            if c.get("id") is not None:
                item["id"] = c["id"]
            if c.get("citation"):
                item["citation"] = c["citation"]
            if c.get("dict_entry_id") is not None:
                item["dict_entry_id"] = c["dict_entry_id"]
            q = str(c.get("quotation") or "")
            if q:
                item["quotation"] = q if len(q) <= quote_limit else (q[:quote_limit] + "…")
            if item:
                out_c.append(item)
        return out_c

    def _slim_record(rec: dict[str, Any], *, quote_limit: int = 72, drop_empty: bool = True) -> dict[str, Any]:
        slim: dict[str, Any] = {}
        for k, v in rec.items():
            if k == "citations":
                trimmed = _trim_quotes(v, quote_limit=quote_limit)
                if trimmed or not drop_empty:
                    slim[k] = trimmed
                continue
            if drop_empty and (v is None or v == "" or v == []):
                continue
            slim[k] = v
        return slim

    compact = dict(obs)
    if isinstance(obs.get("timepoints"), list):
        compact["timepoints"] = [_slim_record(tp) for tp in obs["timepoints"] if isinstance(tp, dict)]
    if isinstance(obs.get("relationships"), list):
        compact["relationships"] = [_slim_record(rel) for rel in obs["relationships"] if isinstance(rel, dict)]
    if isinstance(obs.get("entity_states"), list):
        compact["entity_states"] = [_slim_record(st) for st in obs["entity_states"] if isinstance(st, dict)]
    if isinstance(obs.get("relations"), list):
        compact["relations"] = [_slim_record(rel) for rel in obs["relations"] if isinstance(rel, dict)]
    if isinstance(obs.get("duty_assignments"), list):
        compact["duty_assignments"] = [_slim_record(d) for d in obs["duty_assignments"] if isinstance(d, dict)]
    if isinstance(obs.get("duties"), list):
        compact["duties"] = [_slim_record(d) for d in obs["duties"] if isinstance(d, dict)]
    if isinstance(obs.get("text"), str) and len(obs["text"]) > max_chars // 2:
        compact["text"] = obs["text"][: max_chars // 2] + "…"
        compact["truncated"] = True

    s1 = json.dumps(compact, ensure_ascii=False)
    if len(s1) <= max_chars:
        return s1

    if tool_name == "get_entity_record" or ("timepoints" in compact and "relationships" in compact):
        rels = compact.get("relationships") if isinstance(compact.get("relationships"), list) else []
        tps = compact.get("timepoints") if isinstance(compact.get("timepoints"), list) else []
        non_attest_rels = [r for r in rels if r.get("edge_action") != "attest"]
        attest_rels = [r for r in rels if r.get("edge_action") == "attest"]
        pinned_tp_ids: set[int] = set()
        for r in non_attest_rels:
            for k in ("subject_tp_id", "object_tp_id"):
                if isinstance(r.get(k), int):
                    pinned_tp_ids.add(r[k])

        core_tps = [
            t for t in tps
            if t.get("id") in pinned_tp_ids or t.get("year_start") is not None or t.get("lifecycle_effect") != "attest"
        ]
        static_tps = [
            t for t in tps
            if not (t.get("id") in pinned_tp_ids or t.get("year_start") is not None or t.get("lifecycle_effect") != "attest")
        ]

        kept_tps = list(core_tps)
        kept_rels = list(non_attest_rels)
        omitted_tp = len(static_tps)
        omitted_rel = len(attest_rels)

        compact["timepoints"] = kept_tps
        compact["relationships"] = kept_rels
        compact["omitted_counts"] = {"timepoints": omitted_tp, "relationships": omitted_rel}
        if len(json.dumps(compact, ensure_ascii=False)) < max_chars:
            for rel in attest_rels:
                cand_rels = kept_rels + [rel]
                compact["relationships"] = cand_rels
                compact["omitted_counts"] = {"timepoints": omitted_tp, "relationships": omitted_rel - 1}
                if len(json.dumps(compact, ensure_ascii=False)) <= max_chars:
                    kept_rels = cand_rels
                    omitted_rel -= 1
                else:
                    break
            compact["relationships"] = kept_rels
            for tp in static_tps:
                cand_tps = kept_tps + [tp]
                compact["timepoints"] = cand_tps
                compact["omitted_counts"] = {"timepoints": omitted_tp - 1, "relationships": omitted_rel}
                if len(json.dumps(compact, ensure_ascii=False)) <= max_chars:
                    kept_tps = cand_tps
                    omitted_tp -= 1
                else:
                    break
            compact["timepoints"] = kept_tps
            compact["omitted_counts"] = {"timepoints": omitted_tp, "relationships": omitted_rel}
            if omitted_tp == 0 and omitted_rel == 0:
                compact.pop("omitted_counts", None)
            return json.dumps(compact, ensure_ascii=False)

        if isinstance(compact.get("duties"), list):
            compact["duties"] = compact["duties"][:20]
        compact["timepoints"] = [_slim_record(t, quote_limit=24) for t in kept_tps]
        compact["relationships"] = [_slim_record(r, quote_limit=24) for r in kept_rels]
        out_str = json.dumps(compact, ensure_ascii=False)
        while len(out_str) > max_chars and (len(compact["timepoints"]) > 10 or len(compact["relationships"]) > 10):
            if len(compact["timepoints"]) > len(compact["relationships"]) and len(compact["timepoints"]) > 10:
                compact["timepoints"].pop()
                omitted_tp += 1
            elif len(compact["relationships"]) > 10:
                compact["relationships"].pop()
                omitted_rel += 1
            else:
                break
            compact["omitted_counts"] = {"timepoints": omitted_tp, "relationships": omitted_rel}
            out_str = json.dumps(compact, ensure_ascii=False)
        return out_str

    # 其他结构化返回（如超大 cluster_topology）优雅裁剪而非暴力截断 JSON
    if isinstance(compact.get("cluster_topology"), dict):
        topo = dict(compact["cluster_topology"])
        links = topo.get("links")
        if isinstance(links, list) and len(links) > 40:
            topo["links"] = links[:40]
            topo["links_truncated"] = len(links)
            compact["cluster_topology"] = topo
            s2 = json.dumps(compact, ensure_ascii=False)
            if len(s2) <= max_chars:
                return s2
    if isinstance(compact.get("items"), list) and len(compact["items"]) > 12:
        compact["items"] = compact["items"][:12]
        compact["items_truncated"] = True
    return json.dumps(compact, ensure_ascii=False)


class CuratorSession:
    """单个多轮对话式 ScribeAgent 会话（支持序列化至旁路 SQLite 持久化恢复）。"""

    def __init__(self, session_id: str, *, system_prompt: str = PROV_SESSION_SYSTEM_PROMPT):
        self.session_id = session_id
        self.messages: list[dict[str, Any]] = [
            {"role": "system", "content": system_prompt},
        ]
        self.timeline: list[dict[str, Any]] = []
        self.pending_writes: dict[str, dict[str, Any]] = {}
        self.status: str = "idle"
        self.model: str = ""
        self.last_goal: str = ""
        self.title: str = ""
        self.entity_id: int | None = None
        self.entity_title: str = ""
        self.message_lock = threading.Lock()

    def to_record(self) -> dict[str, Any]:
        return {
            "session_id": self.session_id,
            "title": self.title or self.last_goal[:48] or "未命名会话",
            "entity_id": self.entity_id,
            "entity_title": self.entity_title,
            "status": self.status,
            "model": self.model,
            "last_goal": self.last_goal,
            "messages": list(self.messages),
            "timeline": list(self.timeline),
            "pending_writes": dict(self.pending_writes),
        }

    @classmethod
    def from_record(cls, rec: dict[str, Any]) -> "CuratorSession":
        sess = cls(str(rec.get("session_id") or ""))
        msgs = rec.get("messages")
        if isinstance(msgs, list) and msgs:
            sess.messages = list(msgs)
        sess.timeline = list(rec.get("timeline") or [])
        pw = rec.get("pending_writes")
        sess.pending_writes = dict(pw) if isinstance(pw, dict) else {}
        sess.status = str(rec.get("status") or "idle")
        sess.model = str(rec.get("model") or "")
        sess.last_goal = str(rec.get("last_goal") or "")
        sess.title = str(rec.get("title") or "")
        sess.entity_id = rec.get("entity_id")
        sess.entity_title = str(rec.get("entity_title") or "")
        return sess

    def _compute_session_diagnosis(self) -> dict[str, Any] | None:
        """从最近一轮用户提问后的提案卡片计算结构化诊断状态（可修改 / 信息缺失无法修改）。"""
        last_user_idx = -1
        for idx, item in enumerate(self.timeline):
            if isinstance(item, dict) and item.get("type") == "user":
                last_user_idx = idx
        recent_slice = self.timeline[last_user_idx + 1 :] if last_user_idx >= 0 else self.timeline
        latest_card = None
        for item in recent_slice:
            if isinstance(item, dict) and item.get("type") == "write_proposal":
                latest_card = item
        if latest_card is None:
            return None
        prop = latest_card.get("proposal") or {}
        card_status = str(latest_card.get("status") or "pending")
        is_adj = (prop.get("tool") == "propose_adjudication") or (prop.get("kind") == "adjudication")
        if is_adj:
            status_code = str(prop.get("status") or "unrecorded_in_sources")
            status_label = str(prop.get("status_label") or ADJUDICATION_STATUS_LABELS.get(status_code) or "史料未载")
            return {
                "kind": "uneditable_missing_info",
                "editable": False,
                "code": status_code,
                "status_label": status_label,
                "label": f"无法修改 · {status_label}",
                "card_status": card_status,
                "issue_id": str(prop.get("issue_id") or ""),
                "entity_id": prop.get("entity_id"),
            }
        return {
            "kind": "editable_revision",
            "editable": True,
            "code": "revision_in_draft" if card_status == "executed" else "revision_proposed",
            "status_label": "已写入草稿" if card_status == "executed" else "可修改",
            "label": "已修改 · 已写入草稿" if card_status == "executed" else "可修改 · 待确认写入草稿",
            "card_status": card_status,
        }

    def pending_ancient_request(self) -> tuple[dict[str, Any], dict[str, Any]] | None:
        """当前请求由最近一条用户消息和其后的有效申请组成。"""
        request = None
        for item in reversed(self.timeline):
            if item.get("type") == "user":
                return (request, item) if request is not None else None
            if request is None and (
                item.get("type") == "read_tool"
                and item.get("tool") == _ANCIENT_REQUEST_TOOL
                and item.get("ok") is True
                and (item.get("result") or {}).get("status") == _ANCIENT_ACCESS_REQUIRED
            ):
                request = item
        return None

    def snapshot(self, *, preview: dict[str, Any] | None = None) -> dict[str, Any]:
        return {
            "ok": True,
            "session_id": self.session_id,
            "title": self.title or self.last_goal[:48],
            "entity_id": self.entity_id,
            "entity_title": self.entity_title,
            "status": self.status,
            "model": self.model,
            "timeline": [
                {k: v for k, v in item.items() if k != "_ancient_request_context"}
                if "_ancient_request_context" in item else item
                for item in self.timeline
            ],
            "pending_count": len(self.pending_writes),
            "diagnosis": self._compute_session_diagnosis(),
            **({"preview": preview} if preview is not None else {}),
        }


class CuratorSessionStore:
    """线程安全的 ScribeAgent 多轮会话注册表（内存热缓存 + 可选旁路 SQLite 持久化）。"""

    def __init__(self, max_sessions: int = 32, memory_store: Any = None):
        self._lock = threading.Lock()
        self._max_sessions = max_sessions
        self._sessions: dict[str, CuratorSession] = {}
        self._order: list[str] = []
        self._memory_store = memory_store

    def attach_memory_store(self, memory_store: Any) -> None:
        with self._lock:
            self._memory_store = memory_store

    def get_memory_store(self) -> Any:
        return self._memory_store

    def _build_system_prompt(self) -> str:
        store = self._memory_store
        if store is not None and hasattr(store, "format_memories_for_prompt"):
            extra = store.format_memories_for_prompt()
            if extra:
                return PROV_SESSION_SYSTEM_PROMPT + extra
        return PROV_SESSION_SYSTEM_PROMPT

    def sync_system_prompt(self, session: CuratorSession) -> None:
        prompt = self._build_system_prompt()
        if session.messages and session.messages[0].get("role") == "system":
            session.messages[0]["content"] = prompt
        else:
            session.messages.insert(0, {"role": "system", "content": prompt})

    def persist(self, session: CuratorSession) -> None:
        store = self._memory_store
        if store is not None and hasattr(store, "save_session"):
            try:
                store.save_session(session.to_record())
            except Exception:
                pass

    def _cache_put_locked(self, sid: str, sess: CuratorSession) -> None:
        self._sessions[sid] = sess
        if sid in self._order:
            self._order.remove(sid)
        self._order.append(sid)
        while len(self._order) > self._max_sessions:
            evict = self._order.pop(0)
            self._sessions.pop(evict, None)

    def get_or_create(self, session_id: str | None) -> CuratorSession:
        with self._lock:
            if session_id and session_id in self._sessions:
                return self._sessions[session_id]
            if session_id and self._memory_store is not None:
                rec = self._memory_store.load_session(session_id)
                if rec is not None:
                    sess = CuratorSession.from_record(rec)
                    self._cache_put_locked(session_id, sess)
                    return sess
            sid = session_id or f"cur-{uuid.uuid4().hex[:12]}"
            sess = CuratorSession(sid, system_prompt=self._build_system_prompt())
            self._cache_put_locked(sid, sess)
            return sess

    def get(self, session_id: str) -> CuratorSession | None:
        with self._lock:
            if session_id in self._sessions:
                return self._sessions[session_id]
            if self._memory_store is not None:
                rec = self._memory_store.load_session(session_id)
                if rec is not None:
                    sess = CuratorSession.from_record(rec)
                    self._cache_put_locked(session_id, sess)
                    return sess
            return None

    def delete(self, session_id: str) -> bool:
        with self._lock:
            session = self._sessions.get(session_id)
            if session is not None and not session.message_lock.acquire(blocking=False):
                raise RevisionAgentError("当前会话仍在处理消息，请稍后再清空。", code="SESSION_BUSY", status=409)
            try:
                deleted = self._memory_store is not None and self._memory_store.delete_session(session_id)
                self._sessions.pop(session_id, None)
                if session_id in self._order:
                    self._order.remove(session_id)
                return bool(deleted or session is not None)
            finally:
                if session is not None:
                    session.message_lock.release()


# 向后兼容旧导入名
ProvAgentSession = CuratorSession
ProvAgentSessionStore = CuratorSessionStore

DEFAULT_SESSION_STORE = CuratorSessionStore()


def _looks_like_uneditable_missing_info(text: str) -> bool:
    """判定代理本轮纯文本结论是否已确认「因史料缺载/信息不足而无法修改数据库」。"""
    s = str(text or "")
    if not s:
        return False
    uneditable_hits = any(k in s for k in ("无法修改", "不能修改", "无从修改", "无法改库", "不可修改"))
    missing_hits = any(
        k in s
        for k in (
            "史料未载",
            "未载具体",
            "没有载明",
            "未见具体",
            "不能编造",
            "信息不足",
            "缺载",
            "未载月",
            "没有给出具体月",
        )
    )
    return uneditable_hits and missing_hits


def _should_nudge_revision_proposal(
    user_goal: str,
    assistant_text: str,
    *,
    active_issue_id: str = "",
    attempted_write_count: int = 0,
) -> bool:
    """判定用户索要方案/修改但代理仅输出纯文字时，是否应自动追问促其调用 propose_revision 弹卡。"""
    if attempted_write_count > 0:
        return False
    if _looks_like_uneditable_missing_info(assistant_text):
        return False
    goal = str(user_goal or "").strip()
    text = str(assistant_text or "").strip()
    if any(k in goal for k in ("只解释", "不要生成", "不用生成", "不要改", "先别改", "不要修改", "仅说明")):
        return False
    explicit_fix_tokens = (
        "方案",
        "怎么修",
        "如何修",
        "怎么改",
        "如何改",
        "生成卡片",
        "修改卡",
        "弹框",
        "弹窗",
        "处理一下",
        "修一下",
        "改一下",
        "请修改",
        "请修复",
        "请修正",
    )
    is_pure_factual_followup = (
        not active_issue_id
        and any(q in goal for q in ("为什么", "为啥", "不需要补了吗", "到底有没有", "不就没有了吗", "什么意思", "是不是"))
        and not any(ft in goal for ft in explicit_fix_tokens)
    )
    prose_invites_confirmation = any(k in text for k in ("要不要我现在生成", "是否生成修改卡片"))
    if is_pure_factual_followup and not prose_invites_confirmation:
        return False

    goal_requests_fix = bool(active_issue_id) or any(
        k in goal
        for k in (
            *explicit_fix_tokens,
            "修改",
            "修正",
            "修复",
            "校订",
            "能改吗",
            "能修改吗",
        )
    )
    prose_concludes_no_edit = any(
        k in text
        for k in (
            "无需修改",
            "不需要修改",
            "不必修改",
            "无须修改",
            "无需改动",
            "不需要改动",
            "准确无误",
        )
    )
    prose_describes_fix = any(
        k in text
        for k in (
            "修改方案",
            "目标方案",
            "应修",
            "建议按以下",
            "这套方案",
            "要不要我现在生成",
            "是否生成修改卡片",
            "待提交的联动方案",
            "需要修改",
            "应改为",
            "建议修改",
            "建议改为",
            "误标为",
            "方向颠倒",
            "端点有误",
        )
    )
    if prose_concludes_no_edit and not prose_describes_fix:
        return False
    if not prose_describes_fix and any(
        k in text for k in ("辞典未载", "辞典未见", "辞典没有记载", "仅凭辞典", "现有证据不足", "现有材料不足")
    ):
        return False
    return goal_requests_fix or prose_describes_fix


def _advance_prov_session(
    session: CuratorSession,
    *,
    entries_db: Path,
    dict_db: Path,
    dict_table: str = "chapter1t12",
    revision_store: Any = None,
    source_links_db: Path | None = None,
    evolution_loader: Callable[[int], bytes] | None = None,
    sandbox_evolution_loader: Callable[[Path, int], bytes] | None = None,
    memory_store: Any = None,
    max_read_steps: int = 12,
    active_issue_id: str = "",
    auto_nudge_adjudication: bool = False,
    auto_nudge_proposal: bool = False,
    ancient_access: _AncientAccess = "closed",
    completion_fn: Callable[[list[dict[str, Any]], list[dict[str, Any]]], dict[str, Any]] | None = None,
    on_event: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    """推进 ScribeAgent 会话：自动执行全部 READ 工具；遇到 WRITE/ADJUDICATE 工具先过写前沙盒预检再暂停待用户确认。"""
    toolbox = AgentToolbox(
        entries_db,
        dict_db,
        dict_table=dict_table,
        revision_store=revision_store,
        source_links_db=source_links_db,
        evolution_loader=evolution_loader,
        sandbox_evolution_loader=sandbox_evolution_loader,
        memory_store=memory_store,
        context_entity_id=session.entity_id,
        retrieved_ancient_texts=_extract_ancient_texts_from_messages(session.messages),
        ancient_access=ancient_access,
    )
    is_v3 = toolbox._is_v3_db()
    tools_payload = _openai_tools_payload(ancient_access)
    if is_v3:
        tools_payload = v3_openai_tools_payload(tools_payload)

    def _emit(ev: dict[str, Any]) -> None:
        if on_event is not None:
            on_event(ev)

    step_idx = 0
    step_budget = max(1, min(16, max_read_steps))
    adjudication_nudged = False
    ancient_observed = False
    proposal_nudged = False
    attempted_write_count = 0
    emitted_write_card = False

    while step_idx < step_budget:
        _emit({
            "type": "status",
            "label": "正在思考并规划下一步…" if step_idx == 0 else "正在根据检索结果继续推理…",
        })
        msg_id = f"msg-{uuid.uuid4().hex[:8]}"
        streamed_started = False

        def _on_delta(chunk: str) -> None:
            nonlocal streamed_started
            if not streamed_started:
                streamed_started = True
                _emit({"type": "text_start", "id": msg_id})
            _emit({"type": "text_delta", "id": msg_id, "delta": chunk})

        messages = _messages_for_ancient_access(session.messages, ancient_access)
        if is_v3 and messages and messages[0].get("role") == "system":
            messages = [{**messages[0], "content": f"{messages[0]['content']}{V3_SYSTEM_PROMPT_ADDENDUM}"}, *messages[1:]]
        if completion_fn is not None:
            reply = completion_fn(messages, tools_payload)
            thought = str(reply.get("content") or "").strip()
            if thought and on_event is not None:
                _on_delta(thought)
        else:
            reply = _default_chat_completion_stream(
                messages,
                tools_payload,
                on_text_delta=_on_delta if on_event is not None else None,
            )
            thought = str(reply.get("content") or "").strip()

        if reply.get("model"):
            session.model = str(reply["model"])
        tool_calls = _prioritize_ancient_access_request(reply.get("tool_calls") or [], ancient_access)

        if thought:
            session.timeline.append({
                "id": msg_id,
                "type": "assistant_text",
                "text": thought,
            })
            if streamed_started:
                _emit({"type": "text_end", "id": msg_id, "text": thought})

        if not tool_calls:
            if (
                auto_nudge_adjudication
                and ancient_observed
                and not adjudication_nudged
                and not emitted_write_card
                and session.entity_id is not None
                and _looks_like_uneditable_missing_info(thought)
            ):
                session.messages.append({"role": "assistant", "content": thought or "无法修改数据库。"})
                issue_hint = (
                    f"（已知当前检核项 issue_id='{active_issue_id}'）"
                    if active_issue_id
                    else "（若尚无精确 issue_id，请先调用 check_entity_invariants 获取该问题的精确 id）"
                )
                session.messages.append({
                    "role": "user",
                    "content": (
                        f"[系统协议要求] 你已核查并判定实体 #{session.entity_id} 的该问题因史料未载/信息不足而无法修改数据库。"
                        f"按照双终态协议，信息缺失本身必须通过工具 `propose_adjudication` 返回结构化状态卡片，不得只输出文字。"
                        f"请立即针对实体 entity_id={session.entity_id}{issue_hint} 调用 `propose_adjudication`，"
                        "并不要再重复输出长段文字解释。"
                    ),
                })
                adjudication_nudged = True
                step_budget = max(step_budget, step_idx + 3)
                step_idx += 1
                continue
            if (
                auto_nudge_proposal
                and not proposal_nudged
                and not emitted_write_card
                and _should_nudge_revision_proposal(
                    session.last_goal,
                    thought,
                    active_issue_id=active_issue_id,
                    attempted_write_count=attempted_write_count,
                )
            ):
                session.messages.append({"role": "assistant", "content": thought or "已整理初步思路。"})
                ent_hint = f"（当前上下文实体 #{session.entity_id}）" if session.entity_id is not None else ""
                session.messages.append({
                    "role": "user",
                    "content": (
                        f"[系统协议要求] 用户要求你给出可确认的校订方案{ent_hint}，而你在本轮尚未调用任何提案工具。"
                        "若现有证据已支持具体的校订方案，请调用 `propose_revision` 提交一次完整方案给用户审阅。"
                        "若证据仍不足，请说明具体缺口并按当前轮古籍查阅状态处理。结案须以已查阅的相关辞典和古籍为据。"
                    ),
                })
                proposal_nudged = True
                step_budget = max(step_budget, step_idx + 4)
                step_idx += 1
                continue
            session.status = "completed"
            session.messages.append({"role": "assistant", "content": thought or "已完成核查。"})
            return session.snapshot()

        session.messages.append({
            "role": "assistant",
            "content": thought or "",
            "tool_calls": tool_calls,
        })

        has_pending_write = False
        for tc in tool_calls:
            tc_id = str(tc.get("id") or f"call_{uuid.uuid4().hex[:8]}")
            fn = tc.get("function") or {}
            tname = str(fn.get("name") or "")
            raw_args = fn.get("arguments")
            if isinstance(raw_args, str):
                try:
                    parsed_args = json.loads(raw_args) if raw_args.strip() else {}
                except ValueError:
                    parsed_args = {}
            elif isinstance(raw_args, dict):
                parsed_args = raw_args
            else:
                parsed_args = {}

            spec = TOOL_SPEC_BY_NAME.get(tname) or {}

            if tname in READ_TOOL_NAMES or tname not in WRITE_TOOL_NAMES:
                label = spec.get("label") or tname
                if tname == _ANCIENT_REQUEST_TOOL and ancient_access != "offer":
                    obs, _ = toolbox.execute(tname, parsed_args)
                    session.messages.append({
                        "role": "tool",
                        "tool_call_id": tc_id,
                        "content": _serialize_tool_observation_for_llm(tname, obs),
                    })
                    continue
                read_id = f"rd-{uuid.uuid4().hex[:12]}" if tname == _ANCIENT_REQUEST_TOOL else f"rd-{tc_id}"
                _emit({
                    "type": "read_tool_start",
                    "id": read_id,
                    "call_id": tc_id,
                    "tool": tname,
                    "label": label,
                    "arguments": parsed_args,
                })
                obs, quotes = toolbox.execute(tname, parsed_args)
                if tname in _ANCIENT_LOOKUP_TOOLS and obs.get("ok"):
                    ancient_observed = True
                read_item = {
                    "id": read_id,
                    "type": "read_tool",
                    "call_id": tc_id,
                    "tool": tname,
                    "label": label,
                    "arguments": parsed_args,
                    "result": _compact_read_result(obs),
                    "summary": _summarize_observation(tname, obs),
                    "ok": bool(obs.get("ok")),
                    "quotes": quotes,
                }
                session.timeline.append(read_item)
                _emit({"type": "read_tool_done", "item": read_item})
                session.messages.append({
                    "role": "tool",
                    "tool_call_id": tc_id,
                    "content": _serialize_tool_observation_for_llm(tname, obs),
                })
                if tname == _ANCIENT_REQUEST_TOOL and obs.get("ok"):
                    session.status = "completed"
                    return session.snapshot()
            else:
                # WRITE 工具：先校验（含 R1–R16 写前沙盒预检）并构造提案卡片，暂停等待人类专家 Confirm / Edit / Cancel！
                attempted_write_count += 1
                if tname == "propose_revision":
                    _emit({
                        "type": "status",
                        "label": "正在对候选修改方案运行 R1–R16 写前沙盒预检…",
                    })
                obs, quotes = toolbox.execute(tname, parsed_args)
                if not obs.get("ok"):
                    err_item = {
                        "id": f"rd-{tc_id}",
                        "type": "read_tool",
                        "call_id": tc_id,
                        "tool": tname,
                        "label": spec.get("label") or tname,
                        "arguments": parsed_args,
                        "result": obs,
                        "summary": _summarize_observation(tname, obs),
                        "ok": False,
                        "quotes": [],
                    }
                    session.timeline.append(err_item)
                    _emit({"type": "read_tool_done", "item": err_item})
                    session.messages.append({
                        "role": "tool",
                        "tool_call_id": tc_id,
                        "content": json.dumps(obs, ensure_ascii=False),
                    })
                    continue

                proposal = toolbox.proposals[-1]
                card = {
                    "id": f"wr-{tc_id}",
                    "type": "write_proposal",
                    "call_id": tc_id,
                    "tool": tname,
                    "label": spec.get("label") or tname,
                    "status": "pending",
                    "proposal": proposal,
                    "human_edited": False,
                    "quotes": quotes,
                }
                session.timeline.append(card)
                session.pending_writes[tc_id] = card
                _emit({"type": "write_proposal", "item": card})
                emitted_write_card = True
                has_pending_write = True

        if has_pending_write:
            session.status = "awaiting_confirmation"
            return session.snapshot()

        step_idx += 1

    session.status = "completed"
    fallback_item = {
        "id": f"msg-{uuid.uuid4().hex[:8]}",
        "type": "assistant_text",
        "text": "已达到单轮最大只读检索步数，请补充更具体的指令继续。",
    }
    session.timeline.append(fallback_item)
    _emit({"type": "text_start", "id": fallback_item["id"]})
    _emit({"type": "text_delta", "id": fallback_item["id"], "delta": fallback_item["text"]})
    _emit({"type": "text_end", "id": fallback_item["id"], "text": fallback_item["text"]})
    return session.snapshot()


def send_session_message(
    *,
    message: str,
    entries_db: Path,
    dict_db: Path,
    dict_table: str = "chapter1t12",
    session_id: str | None = None,
    context: dict[str, Any] | None = None,
    revision_store: Any = None,
    source_links_db: Path | None = None,
    evolution_loader: Callable[[int], bytes] | None = None,
    sandbox_evolution_loader: Callable[[Path, int], bytes] | None = None,
    session_store: CuratorSessionStore = DEFAULT_SESSION_STORE,
    completion_fn: Callable[[list[dict[str, Any]], list[dict[str, Any]]], dict[str, Any]] | None = None,
    on_event: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    """向 ScribeAgent 会话发送用户消息（新建或延续多轮对话），自动运行 Planning & READ 直到暂停确认或完成。"""
    text = str(message or "").strip()
    if not text:
        raise RevisionAgentError("请输入需要校订的目标或指令", code="GOAL_REQUIRED", status=400)

    ctx = context if isinstance(context, dict) else {}
    request_id = ctx.get("ancient_request_id")
    ancient_access = _ancient_access_for_context(ctx)
    if request_id is not None:
        session = session_store.get(session_id) if session_id else None
        if session is None:
            raise RevisionAgentError(_ANCIENT_REQUEST_STALE_MESSAGE, code="ANCIENT_REQUEST_STALE", status=409)
    else:
        session = session_store.get_or_create(session_id)

    if not session.message_lock.acquire(blocking=False):
        raise RevisionAgentError("上一条消息仍在处理，请稍后再试。", code="SESSION_BUSY", status=409)
    try:
        goal = text
        if request_id is not None:
            pending = session.pending_ancient_request()
            if pending is None or pending[0].get("id") != request_id:
                raise RevisionAgentError(_ANCIENT_REQUEST_STALE_MESSAGE, code="ANCIENT_REQUEST_STALE", status=409)
            request_item, original_user = pending
            original_context = original_user.get("_ancient_request_context")
            if not isinstance(original_context, dict):
                raise RevisionAgentError(_ANCIENT_REQUEST_STALE_MESSAGE, code="ANCIENT_REQUEST_STALE", status=409)
            if ancient_access not in {"granted", "declined"}:
                raise RevisionAgentError("请明确选择是否查阅古籍。", code="ANCIENT_DECISION_REQUIRED", status=400)
            ctx = original_context
            goal = str(original_user.get("text") or text)
            request_item["result"] = {**request_item["result"], "decision": ancient_access}

        session_store.sync_system_prompt(session)
        if on_event is not None:
            on_event({"type": "session", "session_id": session.session_id})
        # 若上一轮尚有未处理的待确认 WRITE，先标注为 skipped 保持 OpenAI tool_call 协议合法
        if session.pending_writes:
            for cid, card in list(session.pending_writes.items()):
                card["status"] = "cancelled"
                session.messages.append({
                    "role": "tool",
                    "tool_call_id": cid,
                    "content": json.dumps({"ok": False, "status": "superseded_by_new_user_message"}, ensure_ascii=False),
                })
            session.pending_writes.clear()

        chips = []
        ctx_lines = []
        view_mode_raw = str(ctx.get("view_mode") or "").strip()
        view_mode_map = {
            "hierarchy": "层级视图",
            "composition": "编制视图",
            "institution-evolution": "机构沿革视图",
            "evolution": "机构沿革视图",
            "sansi": "机构沿革视图",
        }
        if view_mode_raw in view_mode_map:
            vm_label = view_mode_map[view_mode_raw]
            chips.append(vm_label)
            ctx_lines.append(f"- 用户当前所在视图：{vm_label}（{view_mode_raw}）")
        if ctx.get("entity_id") is not None:
            try:
                session.entity_id = int(ctx.get("entity_id"))
            except (TypeError, ValueError):
                pass
            if ctx.get("entity_title"):
                session.entity_title = str(ctx.get("entity_title"))
            chip_txt = f"{ctx.get('entity_title') or '实体'} (#{ctx.get('entity_id')})"
            chips.append(chip_txt)
            ctx_lines.append(f"- 当前挂载上下文实体：{chip_txt}")
        if ctx.get("year") is not None and ctx.get("year") != "":
            if ctx.get("checker_prompt"):
                chips.append(f"检核时刻 {ctx.get('year')} 年")
                ctx_lines.append(f"- 检核条目标注时刻：{ctx.get('year')} 年（此为检核告警对应的区间起点，并非用户当前画布停驻年份）")
            elif ctx.get("timeline_prompt"):
                chips.append(f"时间线 {ctx.get('year')} 年")
                ctx_lines.append(f"- 时间线条目对应年份：{ctx.get('year')} 年")
            else:
                chips.append(f"{ctx.get('year')} 年")
                ctx_lines.append(f"- 当前画布截面年份：{ctx.get('year')} 年")
        if ctx.get("checker_badge"):
            chips.append(str(ctx["checker_badge"]))
        if ctx.get("timeline_badge"):
            chips.append(str(ctx["timeline_badge"]))
        if ctx.get("view_badge") and ctx.get("view_badge") not in chips:
            chips.append(str(ctx["view_badge"]))
        if ctx.get("checker_issue_id"):
            ctx_lines.append(f"- 当前挂载检核项 issue_id：{ctx['checker_issue_id']}")
        if ctx.get("checker_prompt"):
            ctx_lines.append(str(ctx["checker_prompt"]))
        if ctx.get("timeline_prompt"):
            ctx_lines.append(str(ctx["timeline_prompt"]))
        view_snapshot = str(ctx.get("view_snapshot") or "")
        if view_snapshot and view_snapshot not in ctx_lines:
            ctx_lines.append(view_snapshot)

        session.last_goal = goal
        if not session.title:
            prefix = f"{session.entity_title}：" if session.entity_title else ""
            session.title = (prefix + goal)[:48]
        user_item = {
            "id": f"usr-{uuid.uuid4().hex[:8]}",
            "type": "user",
            "text": text,
            "context_chips": chips,
            "_ancient_request_context": ctx,
        }
        session.timeline.append(user_item)
        prompt_body = (
            f"用户对古籍查阅的答复：{text}\n请继续核查申请对应的问题：{goal}"
            if request_id is not None
            else text
        )
        if ctx_lines:
            prompt_body += "\n\n【附加界面上下文】\n" + "\n".join(ctx_lines)
        session.messages.append({"role": "user", "content": prompt_body})

        try:
            snap = _advance_prov_session(
                session,
                entries_db=entries_db,
                dict_db=dict_db,
                dict_table=dict_table,
                revision_store=revision_store,
                source_links_db=source_links_db,
                evolution_loader=evolution_loader,
                sandbox_evolution_loader=sandbox_evolution_loader,
                memory_store=session_store.get_memory_store(),
                active_issue_id=str(ctx.get("checker_issue_id") or "").strip(),
                auto_nudge_adjudication=True,
                auto_nudge_proposal=True,
                ancient_access=ancient_access,
                completion_fn=completion_fn,
                on_event=on_event,
            )
        finally:
            if session.pending_ancient_request() is None:
                user_item.pop("_ancient_request_context", None)
            session_store.persist(session)
        return snap
    finally:
        session.message_lock.release()


def respond_session_write(
    *,
    session_id: str,
    call_id: str,
    decision: str,
    entries_db: Path,
    dict_db: Path,
    dict_table: str = "chapter1t12",
    revision_store: Any = None,
    source_links_db: Path | None = None,
    evolution_loader: Callable[[int], bytes] | None = None,
    sandbox_evolution_loader: Callable[[Path, int], bytes] | None = None,
    edited_proposal: dict[str, Any] | None = None,
    cancel_reason: str = "",
    continue_loop: bool = True,
    session_store: CuratorSessionStore = DEFAULT_SESSION_STORE,
    completion_fn: Callable[[list[dict[str, Any]], list[dict[str, Any]]], dict[str, Any]] | None = None,
    on_event: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    """处理用户对某条待确认 WRITE / ADJUDICATE 卡片的决策（confirm / cancel），并在全部决策完毕后自动续跑 Observe State Changes！"""
    session = session_store.get(session_id)
    if session is None:
        raise RevisionAgentError("校订代理会话已过期或不存在，请新建会话", code="SESSION_NOT_FOUND", status=404)
    session_store.sync_system_prompt(session)
    card = session.pending_writes.get(call_id)
    if card is None:
        raise RevisionAgentError(f"待确认操作 {call_id} 不存在或已处理", code="CALL_NOT_FOUND", status=404)

    dec = str(decision or "").strip().lower()
    if dec not in {"confirm", "cancel"}:
        raise RevisionAgentError("decision 必须为 confirm 或 cancel", code="INVALID_DECISION", status=400)

    preview = None
    saved_adj = None
    if dec == "confirm":
        prop = edited_proposal if isinstance(edited_proposal, dict) else card["proposal"]
        is_adjudication = (prop.get("tool") == "propose_adjudication") or (prop.get("kind") == "adjudication")
        original = card["proposal"]
        if is_adjudication != (original.get("tool") == "propose_adjudication" or original.get("kind") == "adjudication"):
            raise RevisionAgentError("不能更改待确认操作的类型", code="INVALID_PROPOSALS", status=400)
        if is_adjudication:
            mstore = session_store.get_memory_store()
            if mstore is None or not hasattr(mstore, "save_adjudication"):
                raise RevisionAgentError("检核裁决存储未启用", code="REVISION_UNAVAILABLE", status=503)
            try:
                if any(prop.get(k, original.get(k)) != original.get(k)
                       for k in ("issue_id", "entity_id", "rule_code", "adjudication_key")):
                    raise RevisionAgentError("不能修改结案对象，请重新检核", code="INVALID_ADJUDICATION", status=400)
                toolbox = AgentToolbox(entries_db, dict_db, dict_table=dict_table, revision_store=revision_store,
                                       evolution_loader=evolution_loader)
                report, err = toolbox._run_raw_invariant_report(original["entity_id"])
                key = original.get("adjudication_key")
                if err or not key or not any(
                    item.get("id") == original["issue_id"] and item.get("adjudicationKey") == key
                    for item in (report or {}).get("items") or []
                ):
                    raise RevisionAgentError(err or "检核项已变化或消失，请重新检核后再确认",
                                             code="STALE_ADJUDICATION", status=409)
                prop = {**original, **prop}
                if not isinstance(prop.get("checked_sources"), list) or not any(
                    isinstance(s, str) and s.strip() for s in prop["checked_sources"]
                ):
                    raise RevisionAgentError("结案必须保留核查来源", code="INVALID_ADJUDICATION", status=400)
                saved_adj = mstore.save_adjudication({**prop, "issue_id": key})
            except ValueError as exc:
                raise RevisionAgentError(str(exc), code="INVALID_ADJUDICATION", status=400) from exc
            prop = {
                **prop,
                "status_label": saved_adj["status_label"],
                "checked_sources": saved_adj["checked_sources"],
                "action_label": f"{saved_adj['title']}（{saved_adj['status_label']}）",
            }
            card["proposal"] = prop
            card["human_edited"] = bool(prop.get("human_edited"))
            card["status"] = "executed"
            card["adjudication"] = saved_adj
            if on_event is not None:
                on_event({
                    "type": "write_executed",
                    "call_id": call_id,
                    "card": card,
                    "adjudication": saved_adj,
                })
            session.messages.append({
                "role": "tool",
                "tool_call_id": call_id,
                "content": json.dumps(
                    {
                        "ok": True,
                        "status": "adjudicated_unrecorded",
                        "issue_id": saved_adj["issue_id"],
                        "adjudication_status": saved_adj["status"],
                        "status_label": saved_adj["status_label"],
                        "human_edited": bool(prop.get("human_edited")),
                        "instruction": "该检核项已按用户确认标记为「史料未载」旁路结案状态（未改动正式史料库）。请调用 check_entity_invariants 确认活跃告警数量变化并简明收尾。",
                    },
                    ensure_ascii=False,
                ),
            })
        else:
            exec_res = execute_approved_proposals(
                revision_store,
                proposals=[prop],
                original=original,
                toolbox=AgentToolbox(
                    entries_db, dict_db, dict_table=dict_table, revision_store=revision_store,
                    evolution_loader=evolution_loader, sandbox_evolution_loader=sandbox_evolution_loader,
                    context_entity_id=session.entity_id, memory_store=session_store.get_memory_store(),
                    retrieved_ancient_texts=_extract_ancient_texts_from_messages(session.messages),
                ),
                goal=session.last_goal,
                label=f"ScribeAgent：{prop.get('action_label') or card['label']}"[:48],
            )
            preview = exec_res.get("preview")
            card["proposal"] = prop
            card["human_edited"] = bool(prop.get("human_edited"))
            card["status"] = "executed"
            card["group_id"] = exec_res.get("group_id")
            if on_event is not None:
                on_event({
                    "type": "write_executed",
                    "call_id": call_id,
                    "card": card,
                    "preview": preview,
                })
            session.messages.append({
                "role": "tool",
                "tool_call_id": call_id,
                "content": json.dumps(
                    {
                        "ok": True,
                        "status": "executed_in_draft",
                        "group_id": exec_res.get("group_id"),
                        "action_label": prop.get("action_label") or card["label"],
                        "human_edited": bool(prop.get("human_edited")),
                        "instruction": "该 WRITE 工具已按用户确认写入草稿区。请调用 READ 工具观察最新草稿状态（Observe State Changes），判断任务是否已完成或需要继续下一步操作。",
                    },
                    ensure_ascii=False,
                ),
            })
    else:
        card["status"] = "cancelled"
        if on_event is not None:
            on_event({"type": "write_cancelled", "call_id": call_id, "card": card})
        session.messages.append({
            "role": "tool",
            "tool_call_id": call_id,
            "content": json.dumps(
                {
                    "ok": False,
                    "status": "cancelled_by_user",
                    "reason": cancel_reason or "用户取消了本次操作",
                },
                ensure_ascii=False,
            ),
        })

    session.pending_writes.pop(call_id, None)

    if session.pending_writes:
        session.status = "awaiting_confirmation"
        session_store.persist(session)
        snap = session.snapshot(preview=preview)
        if saved_adj is not None:
            snap["adjudication"] = saved_adj
        return snap

    if not continue_loop:
        session.status = "completed"
        session_store.persist(session)
        snap = session.snapshot(preview=preview)
        if saved_adj is not None:
            snap["adjudication"] = saved_adj
        return snap

    # 核心闭环验证：写入后自动进入 Observe State Changes → READ → Plan！
    try:
        snap = _advance_prov_session(
            session,
            entries_db=entries_db,
            dict_db=dict_db,
            dict_table=dict_table,
            revision_store=revision_store,
            source_links_db=source_links_db,
            evolution_loader=evolution_loader,
            sandbox_evolution_loader=sandbox_evolution_loader,
            memory_store=session_store.get_memory_store(),
            completion_fn=completion_fn,
            on_event=on_event,
        )
    finally:
        session_store.persist(session)
    if preview is not None:
        snap["preview"] = preview
    if saved_adj is not None:
        snap["adjudication"] = saved_adj
    return snap
