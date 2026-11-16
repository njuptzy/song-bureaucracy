"""证据核验定位层：异常定义、逐字跨度还原、辞典原文加载与数据库取证装配。

本模块负责只读访问结果库与辞典库，解析规范出处词条名或基于逐字引文反查词条，
组装 `Evidence`（旧时间点）与 `TimelineEvidence`（统一时间线事件）核验输入对象。
"""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import sys
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from normalize_times import normalize_time  # noqa: E402

REVIEW_VERSION = "song-evidence-v5"
TIMELINE_REVIEW_VERSION = "song-timeline-evidence-v6"
MAX_QUOTATION_CHARS = 4096
MAX_DICTIONARY_CHARS = 8192

PUNCTUATION_EQUIVALENTS = str.maketrans({
    "，": ",", "。": ".", "；": ";", "：": ":",
    "（": "(", "）": ")", "“": '"', "”": '"',
    "‘": "'", "’": "'", "—": "-", "–": "-",
})

CITATION_ENTRY_RE = re.compile(r"第\s*(\d+)\s*页\s*[“\"]([^”\"]+)[”\"]\s*条")

OVERRIDABLE_TIMELINE_FIELDS = (
    "entity_id", "lane", "event_type", "time_type", "event_time",
    "relation_type", "source_entity_id", "target_entity_id", "staff_type", "staff_quota",
)


class EvidenceReviewError(Exception):
    """引文与证据大模型核验服务的结构化业务异常（携带 HTTP 状态码、错误代码与可重试标记）。"""

    def __init__(self, message: str, *, code: str, status: int = 400, retryable: bool = False):
        """初始化证据核验异常实例。

        Args:
            message: 面向界面的中文错误提示。
            code: 机器可读错误码。
            status: 对应 HTTP 状态码（默认 400）。
            retryable: 客户端是否可稍后重试（默认 False）。
        """
        super().__init__(message)
        self.message = message
        self.code = code
        self.status = status
        self.retryable = retryable

    def payload(self) -> dict:
        """生成供 API 响应序列化的错误负载字典。

        Returns:
            含 `'error'`、`'code'`、`'retryable'` 键的字典。
        """
        return {"error": self.message, "code": self.code, "retryable": self.retryable}


def _normalized_with_positions(text: str) -> tuple[str, list[int]]:
    """去除空白并统一中西文标点等价形式，同时保留每个归一化字符对应的原文下标。

    Args:
        text: 原始引文或辞典正文字符串。

    Returns:
        二元组 `(normalized_text, positions)`。
    """
    characters = []
    positions = []
    for index, character in enumerate(text):
        if character.isspace():
            continue
        normalized = character.translate(PUNCTUATION_EQUIVALENTS)
        for item in normalized:
            characters.append(item)
            positions.append(index)
    return "".join(characters), positions


def _resolve_verbatim_span(span: str, quotation: str) -> str | None:
    """在允许标点与空白差异的前提下，将模型摘出的短句还原为原文中唯一对应的连续逐字片段。

    Args:
        span: 模型返回的引用片段。
        quotation: 数据库存储的逐字引文或辞典原文。

    Returns:
        原文中唯一命中的逐字子串；未命中或存在多处歧义命中时返回 None。
    """
    if span in quotation:
        return span
    normalized_source, positions = _normalized_with_positions(quotation)
    normalized_span, _ = _normalized_with_positions(span)
    if not normalized_span:
        return None
    start = normalized_source.find(normalized_span)
    if start < 0 or normalized_source.find(normalized_span, start + 1) >= 0:
        return None
    end = start + len(normalized_span) - 1
    return quotation[positions[start]:positions[end] + 1]


@dataclass(frozen=True)
class Evidence:
    """单条时间点及其关联引文、辞典原文的待核验数据包。"""

    timepoint_id: int
    citation_row_id: int
    entity: str
    time: str
    event: str
    event_type: str
    time_type: str
    lifecycle_effect: str
    citation: str
    quotation: str
    dictionary_original: str

    def fingerprint(self) -> str:
        """计算当前时间点字段值、引文与辞典原文的确定性 SHA-256 指纹，作为核验缓存键。

        Returns:
            带 `'sha256:'` 前缀的十六进制指纹字符串。
        """
        canonical = json.dumps(
            {
                "entity": self.entity,
                "time": self.time,
                "event": self.event,
                "event_type": self.event_type,
                "time_type": self.time_type,
                "lifecycle_effect": self.lifecycle_effect,
                "citation_row_id": self.citation_row_id,
                "citation": self.citation,
                "quotation": self.quotation,
                "dictionary_original": self.dictionary_original,
            },
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
        return f"sha256:{hashlib.sha256(canonical).hexdigest()}"


@dataclass(frozen=True)
class TimelineEvidence(Evidence):
    """面向 `TimelineEvents` 多字段结构（含草稿覆盖字段）的待核验证据对象。"""

    fields: dict

    def base_fingerprint(self) -> str:
        """计算不含可变业务字段的基础证据指纹（仅当主体、时间原文、事件原文、引文或辞典原文变化时才改变）。

        Returns:
            带 `'sha256:'` 前缀的基础证据指纹字符串。
        """
        canonical = json.dumps(
            {
                "entity": self.entity,
                "time": self.time,
                "event": self.event,
                "citation_row_id": self.citation_row_id,
                "citation": self.citation,
                "quotation": self.quotation,
                "dictionary_original": self.dictionary_original,
            },
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
        return f"sha256:{hashlib.sha256(canonical).hexdigest()}"

    def fingerprint(self) -> str:
        """计算包含当前全部被核验业务字段值的完整缓存指纹。

        Returns:
            带 `'sha256:'` 前缀的完整版本化指纹字符串。
        """
        payload = {
            "version": TIMELINE_REVIEW_VERSION,
            "base": super().fingerprint(),
            "timeline_event_id": self.timepoint_id,
            "fields": self.fields,
        }
        digest = hashlib.sha256(
            json.dumps(payload, ensure_ascii=False, sort_keys=True).encode("utf-8")
        ).hexdigest()
        return f"sha256:{digest}"


def _load_dictionary_original(
    db_path: Path | None,
    table: str,
    entity: str,
) -> str:
    """从只读辞典数据库加载指定词条标题的正文与结构化字段原文（按安全上限截断）。

    Args:
        db_path: 辞典 SQLite 路径或 None。
        table: 辞典表名。
        entity: 词条标题名称。

    Returns:
        拼接后的辞典词条原文字符串；未找到时返回空字符串。

    Raises:
        EvidenceReviewError: 当辞典表名包含非法标识符字符时抛出。
    """
    if db_path is None or not db_path.exists() or not entity:
        return ""
    if not table.replace("_", "a").isalnum() or table[0].isdigit():
        raise EvidenceReviewError("辞典表配置不合法", code="service_unavailable", status=503)
    with closing(sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            f'SELECT text, fields FROM "{table}" WHERE trim(title) = ? ORDER BY rowid LIMIT 1',
            (entity.strip(),),
        ).fetchone()
    if row is None:
        return ""
    fields = {}
    if row["fields"]:
        try:
            parsed = json.loads(row["fields"])
            if isinstance(parsed, dict):
                fields = parsed
        except (TypeError, ValueError):
            fields = {}
    sections = (
        ("职源与沿革", ("职源与沿革", "职源", "沿革")),
        ("职掌", ("职掌", "职责", "职掌与编制")),
        ("品位", ("品位", "官品", "品阶", "品秩", "位遇", "序位")),
        ("编制", ("编制", "官额", "吏额")),
        ("简称与别名", ("简称与别名", "简称", "别称")),
        ("下级机构", ("下级机构", "所辖机构", "所属机构")),
        ("衙署", ("衙署", "办公地点")),
    )
    parts = []
    head = (row["text"] or "").strip()
    if head:
        parts.append(head)
    for label, keys in sections:
        value = next((
            fields[key].strip() for key in keys
            if isinstance(fields.get(key), str) and fields[key].strip()
        ), "")
        if value:
            parts.append(f"{label}：{value}")
    return "\n".join(parts)[:MAX_DICTIONARY_CHARS]


def _citation_entry_title(citation: str) -> str:
    """从规范出处文本（如`第369页“布库”条`）中提取明确写出的辞典词条标题；未写明时返回空串不猜测。

    Args:
        citation: `Citations.citation` 出处字符串。

    Returns:
        提取出的词条标题字符串或空字符串。
    """
    match = CITATION_ENTRY_RE.search(citation or "")
    return match.group(2).strip() if match else ""


def _dictionary_title_by_text(
    db_path: Path | None,
    table: str,
    quotation: str,
) -> str:
    """当出处未写明词条名时，使用逐字引文前段在辞典库中精确反查所属词条标题（不做模糊近似推断）。

    Args:
        db_path: 辞典 SQLite 路径或 None。
        table: 辞典表名。
        quotation: 逐字引文文本。

    Returns:
        唯一匹配到的首条辞典词条名；不满足长度或未命中时返回空字符串。

    Raises:
        EvidenceReviewError: 当辞典表名不合法时抛出。
    """
    probe = (quotation or "").strip()[:24]
    if db_path is None or not db_path.exists() or len(probe) < 8:
        return ""
    if not table.replace("_", "a").isalnum() or table[0].isdigit():
        raise EvidenceReviewError("辞典表配置不合法", code="service_unavailable", status=503)
    query = (
        'SELECT title FROM "' + table + '" '
        "WHERE instr(text, ?) > 0 OR instr(coalesce(fields, ''), ?) > 0 "
        "ORDER BY rowid LIMIT 1"
    )
    with closing(sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(query, (probe, probe)).fetchone()
    return (row["title"] or "").strip() if row else ""


def load_evidence(
    db_path: Path,
    timepoint_id: int,
    citation_row_id: int,
    *,
    dictionary_db_path: Path | None = None,
    dictionary_table: str = "chapter1t12",
) -> Evidence:
    """从只读结果库与辞典库加载指定时间点与引用行的完整核验输入对象 `Evidence`。

    Args:
        db_path: 结果库 SQLite 路径。
        timepoint_id: 时间点主键 ID。
        citation_row_id: `Citations` 表主键 ID。
        dictionary_db_path: 可选辞典 SQLite 路径。
        dictionary_table: 辞典表名（默认 `'chapter1t12'`）。

    Returns:
        组装完成的 `Evidence` 实例。

    Raises:
        EvidenceReviewError: 当未找到对应引文、引文为空或超出核验长度上限时抛出。
    """
    with closing(sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            """
            SELECT t.id AS timepoint_id, t.time, t.event, t.event_type,
                   t.lifecycle_effect, e.title AS entity,
                   c.id AS citation_row_id, c.citation, c.quotation
            FROM Timepoints t
            JOIN Entities e ON e.id = t.entity_id
            JOIN Citations c ON c.target_table = 'Timepoints' AND c.target_id = t.id
            WHERE t.id = ? AND c.id = ?
            """,
            (timepoint_id, citation_row_id),
        ).fetchone()
    if row is None:
        raise EvidenceReviewError("未找到该时间点对应的引文", code="not_found", status=404)
    quotation = row["quotation"] or ""
    if not quotation:
        raise EvidenceReviewError("该引文没有可审核的逐字原文", code="not_found", status=404)
    if len(quotation) > MAX_QUOTATION_CHARS:
        raise EvidenceReviewError("引文超过当前核验长度上限", code="evidence_too_large", status=422)
    dictionary_original = _load_dictionary_original(
        dictionary_db_path, dictionary_table, row["entity"] or ""
    )
    return Evidence(
        timepoint_id=row["timepoint_id"],
        citation_row_id=row["citation_row_id"],
        entity=row["entity"] or "",
        time=row["time"] or "",
        event=row["event"] or "",
        event_type=row["event_type"] or "record",
        time_type=normalize_time(row["time"] or "").time_type,
        lifecycle_effect=row["lifecycle_effect"] or "ignore",
        citation=row["citation"] or "",
        quotation=quotation,
        dictionary_original=dictionary_original,
    )


def _lookup_entity_brief(conn: sqlite3.Connection, entity_id: object) -> dict | None:
    """在已打开的结果库连接中按实体 ID 查询简要元数据（id、title、type）。

    Args:
        conn: 结果库 SQLite 只读连接。
        entity_id: 实体主键 ID 或 None。

    Returns:
        包含 `id`、`title`、`type` 的字典；未命中时返回 None。
    """
    row = conn.execute("SELECT id, title, type FROM Entities WHERE id=?", (entity_id,)).fetchone()
    return dict(row) if row else None


def load_timeline_evidence(
    db_path: Path,
    target_id: int,
    citation_id: int,
    *,
    dictionary_db_path: Path | None = None,
    dictionary_table: str = "chapter1t12",
    overrides: dict | None = None,
    overridable_fields: tuple[str, ...] = OVERRIDABLE_TIMELINE_FIELDS,
) -> TimelineEvidence:
    """加载指定 `TimelineEvents` 记录与关联引文，合并允许覆盖的前端字段值并组装 `TimelineEvidence`。

    Args:
        db_path: 结果库 SQLite 路径。
        target_id: `TimelineEvents` 主键 ID。
        citation_id: `Citations` 主键 ID。
        dictionary_db_path: 可选辞典 SQLite 路径。
        dictionary_table: 辞典表名（默认 `'chapter1t12'`）。
        overrides: 可选前端当前字段覆盖字典。
        overridable_fields: 允许被前端覆盖的字段白名单元组。

    Returns:
        组装完成的 `TimelineEvidence` 实例。

    Raises:
        EvidenceReviewError: 当事件或引文不存在、引文未关联当前事件或引文长度越界时抛出。
    """
    filtered_overrides = {
        key: value for key, value in (overrides or {}).items()
        if key in overridable_fields
    }
    with closing(sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        event = conn.execute(
            "SELECT * FROM TimelineEvents WHERE id=? AND active=1",
            (target_id,),
        ).fetchone()
        citation = conn.execute("SELECT * FROM Citations WHERE id=?", (citation_id,)).fetchone()
        if not event or not citation:
            raise EvidenceReviewError("未找到事件或引文", code="not_found", status=404)
        linked = (
            citation_id in json.loads(event["event_evidence_ids"])
            or (citation["target_table"] == "TimelineEvents" and citation["target_id"] == target_id)
        )
        if not linked:
            raise EvidenceReviewError("该引文未关联当前事件", code="not_found", status=404)

        def current(key: str):
            """返回优先采用前端覆盖值、否则回退库内记录的当前字段值。"""
            return filtered_overrides[key] if key in filtered_overrides else event[key]

        fields = {key: current(key) for key in ("lane", "event_type", "time_type", "event_time")}
        fields["entity_id"] = _lookup_entity_brief(conn, current("entity_id"))
        if current("relation_type") or current("source_entity_id") or current("target_entity_id"):
            fields.update(
                relation_type=current("relation_type"),
                source_entity_id=_lookup_entity_brief(conn, current("source_entity_id")),
                target_entity_id=_lookup_entity_brief(conn, current("target_entity_id")),
            )
        if current("lane") == "staff" or current("staff_type") is not None or current("staff_quota") is not None:
            fields.update(staff_type=current("staff_type"), staff_quota=current("staff_quota"))

    quotation = citation["quotation"] or ""
    if not quotation or len(quotation) > MAX_QUOTATION_CHARS:
        raise EvidenceReviewError("引文为空或超过核验长度上限", code="evidence_too_large", status=422)
    title = (fields["entity_id"] or {}).get("title", "")
    titles = list(dict.fromkeys(
        item.get("title", "")
        for item in (fields.get("entity_id"), fields.get("source_entity_id"), fields.get("target_entity_id"))
        if item
    ))
    originals = []
    for entry_title in titles:
        original = _load_dictionary_original(dictionary_db_path, dictionary_table, entry_title)
        if original:
            role = "事件主体" if entry_title == title else "关联端点"
            originals.append(f"【{entry_title}词条·{role}】\n{original}")
    # 出处词条：三司一类时间点常引用别的词条（如“布库”条）。先按出处文字解析，
    # 解析不到再用逐字引文反查；它不替代主体词条，只补上引文所属的那一条。
    cited_title = _citation_entry_title(citation["citation"] or "")
    if not cited_title:
        cited_title = _dictionary_title_by_text(dictionary_db_path, dictionary_table, quotation)
    if cited_title and cited_title not in titles:
        cited_original = _load_dictionary_original(dictionary_db_path, dictionary_table, cited_title)
        if cited_original:
            originals.append(f"【{cited_title}词条·引文出处】\n{cited_original}")
    return TimelineEvidence(
        timepoint_id=target_id,
        citation_row_id=citation_id,
        entity=title,
        time=event["raw_time"],
        event=event["description"],
        event_type=event["event_type"],
        time_type=event["time_type"],
        lifecycle_effect="",
        citation=citation["citation"] or "",
        quotation=quotation,
        dictionary_original="\n\n".join(originals),
        fields=fields,
    )
