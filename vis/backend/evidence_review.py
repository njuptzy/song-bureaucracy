"""证据与引文大模型核验门面模块（兼容统一重导出入口）。

本模块按职责拆分至以下三个子模块，并在此保留 100% 向后兼容的符号重导出：
- `evidence_locator.py`：异常定义、逐字跨度还原、辞典原文加载及 `Evidence`／`TimelineEvidence` 取证装配；
- `evidence_llm.py`：核验提示词构建、模型 JSON 结构与逐字证据校验、DeepSeek HTTP 调用；
- `evidence_store.py`：SQLite 核验结果缓存读写、内存 LRU 与 `EvidenceReviewService`／`TimelineEvidenceReviewService` 服务编排。
"""

from __future__ import annotations

import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from evidence_llm import (  # noqa: E402
    ASSESSMENT_SCHEMA,
    DEEPSEEK_DEFAULT_MODEL,
    DEEPSEEK_OFFICIAL_URL,
    MAX_RESPONSE_BYTES,
    MODEL_SCHEMA,
    SYSTEM_PROMPT,
    TIMELINE_SYSTEM_PROMPT,
    _NoRedirect,
    _validate_assessment,
    build_review_messages,
    call_evidence_model,
    read_key_from_env_file,
    resolve_llm_config,
    summarize_field_checks,
    validate_model_result,
)
from evidence_locator import (  # noqa: E402
    CITATION_ENTRY_RE,
    MAX_DICTIONARY_CHARS,
    MAX_QUOTATION_CHARS,
    OVERRIDABLE_TIMELINE_FIELDS,
    PUNCTUATION_EQUIVALENTS,
    REVIEW_VERSION,
    TIMELINE_REVIEW_VERSION,
    Evidence,
    EvidenceReviewError,
    TimelineEvidence,
    _citation_entry_title,
    _dictionary_title_by_text,
    _load_dictionary_original,
    _normalized_with_positions,
    _resolve_verbatim_span,
    load_evidence,
    load_timeline_evidence,
)
from evidence_store import (  # noqa: E402
    VERDICT_MARKERS,
    EvidenceReviewCacheStore,
    EvidenceReviewService,
    TimelineEvidenceReviewService,
)

__all__ = [
    "ASSESSMENT_SCHEMA",
    "CITATION_ENTRY_RE",
    "DEEPSEEK_DEFAULT_MODEL",
    "DEEPSEEK_OFFICIAL_URL",
    "Evidence",
    "EvidenceReviewCacheStore",
    "EvidenceReviewError",
    "EvidenceReviewService",
    "MAX_DICTIONARY_CHARS",
    "MAX_QUOTATION_CHARS",
    "MAX_RESPONSE_BYTES",
    "MODEL_SCHEMA",
    "OVERRIDABLE_TIMELINE_FIELDS",
    "PUNCTUATION_EQUIVALENTS",
    "REVIEW_VERSION",
    "SYSTEM_PROMPT",
    "TIMELINE_REVIEW_VERSION",
    "TIMELINE_SYSTEM_PROMPT",
    "TimelineEvidence",
    "TimelineEvidenceReviewService",
    "VERDICT_MARKERS",
    "_NoRedirect",
    "_citation_entry_title",
    "_dictionary_title_by_text",
    "_load_dictionary_original",
    "_normalized_with_positions",
    "_resolve_verbatim_span",
    "_validate_assessment",
    "build_review_messages",
    "call_evidence_model",
    "load_evidence",
    "load_timeline_evidence",
    "read_key_from_env_file",
    "resolve_llm_config",
    "summarize_field_checks",
    "validate_model_result",
]
