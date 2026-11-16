"""证据核验存储与服务层：SQLite 持久化缓存、内存 LRU、并发同键合并与核验服务编排。

本模块管理 `EvidenceReviews` 旁路缓存库读写、字段级增量核验结果复用，
并提供 `EvidenceReviewService`（时间点）与 `TimelineEvidenceReviewService`（时间线事件）两个服务类。
"""

from __future__ import annotations

import json
import os
import sqlite3
import sys
import threading
import time
from collections import OrderedDict
from contextlib import closing
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from evidence_llm import (  # noqa: E402
    DEEPSEEK_DEFAULT_MODEL,
    call_evidence_model,
    read_key_from_env_file,
    resolve_llm_config,
    summarize_field_checks,
)
from evidence_locator import (  # noqa: E402
    OVERRIDABLE_TIMELINE_FIELDS,
    REVIEW_VERSION,
    TIMELINE_REVIEW_VERSION,
    Evidence,
    EvidenceReviewError,
    TimelineEvidence,
    load_evidence,
    load_timeline_evidence,
)

VERDICT_MARKERS = {
    "supported": "green",
    "not_supported": "amber",
    "contradicted": "red",
    "irrelevant": "critical",
}


class EvidenceReviewCacheStore:
    """负责管理 `EvidenceReviews` SQLite WAL 持久化缓存表的独立存储组件。"""

    def __init__(self, cache_db_path: Path):
        """绑定核验缓存 SQLite 路径并初始化表结构。

        Args:
            cache_db_path: 缓存数据库文件路径。
        """
        self.cache_db_path = cache_db_path
        self.initialize()

    def initialize(self) -> None:
        """初始化 WAL 模式的持久化核验结果缓存库与 `EvidenceReviews` 表。"""
        self.cache_db_path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.cache_db_path, timeout=5)) as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("""
                CREATE TABLE IF NOT EXISTS EvidenceReviews(
                    fingerprint TEXT NOT NULL,
                    review_version TEXT NOT NULL,
                    model TEXT NOT NULL,
                    result_json TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    PRIMARY KEY(fingerprint, review_version, model)
                )
            """)
            conn.commit()

    def get(self, cache_key: tuple[str, str, str]) -> dict | None:
        """按 `(fingerprint, review_version, model)` 三元组查询持久化 SQLite 缓存中的核验结果。

        Args:
            cache_key: `(证据指纹, 核验协议版本, 模型名)` 三元组。

        Returns:
            命中且 JSON 合法时返回结果字典，否则返回 None。
        """
        with closing(sqlite3.connect(self.cache_db_path, timeout=5)) as conn:
            row = conn.execute(
                """
                SELECT result_json FROM EvidenceReviews
                WHERE fingerprint = ? AND review_version = ? AND model = ?
                """,
                cache_key,
            ).fetchone()
        if not row:
            return None
        try:
            value = json.loads(row[0])
        except (TypeError, json.JSONDecodeError):
            return None
        return value if isinstance(value, dict) else None

    def put(self, cache_key: tuple[str, str, str], response: dict) -> None:
        """将通过校验的模型核验结果持久化写入 `EvidenceReviews` 缓存表。

        Args:
            cache_key: `(证据指纹, 核验协议版本, 模型名)` 三元组。
            response: 待缓存的核验响应字典。
        """
        with closing(sqlite3.connect(self.cache_db_path, timeout=5)) as conn:
            conn.execute(
                """
                INSERT INTO EvidenceReviews(
                    fingerprint, review_version, model, result_json, created_at
                ) VALUES(?, ?, ?, ?, ?)
                ON CONFLICT(fingerprint, review_version, model) DO UPDATE SET
                    result_json = excluded.result_json,
                    created_at = excluded.created_at
                """,
                (*cache_key, json.dumps(response, ensure_ascii=False), int(time.time())),
            )
            conn.commit()

    def recent_results(self, model_name: str, limit: int = 200) -> list[dict]:
        """按创建时间倒序读取指定模型最近的持久化核验记录，供字段级增量复用比对。

        Args:
            model_name: 大模型名称标识。
            limit: 最多读取的历史记录条数（默认 200）。

        Returns:
            反序列化后的历史核验响应字典列表。
        """
        try:
            with closing(sqlite3.connect(self.cache_db_path, timeout=5)) as conn:
                rows = conn.execute(
                    "SELECT result_json FROM EvidenceReviews WHERE model = ? "
                    "ORDER BY created_at DESC LIMIT ?",
                    (model_name, limit),
                ).fetchall()
        except sqlite3.Error:
            return []
        results = []
        for (payload,) in rows:
            try:
                parsed = json.loads(payload)
            except (TypeError, ValueError):
                continue
            if isinstance(parsed, dict):
                results.append(parsed)
        return results


class EvidenceReviewService:
    """时间点证据核验服务：管理内存 LRU 缓存、SQLite 持久化缓存、同键并发合并（singleflight）与 DeepSeek 模型调用。"""

    def __init__(
        self,
        db_path: Path,
        *,
        dictionary_db_path: Path | None = None,
        dictionary_table: str = "chapter1t12",
        cache_db_path: Path | None = None,
        cache_size: int = 4096,
        ttl_seconds: int = 86400,
    ):
        """初始化证据核验服务及其内存／持久化双层缓存结构。

        Args:
            db_path: 结果库 SQLite 路径。
            dictionary_db_path: 可选辞典库 SQLite 路径。
            dictionary_table: 辞典表名（默认 `'chapter1t12'`）。
            cache_db_path: 可选核验缓存 SQLite 路径。
            cache_size: 内存 LRU 最大缓存条数（默认 4096）。
            ttl_seconds: 内存缓存有效秒数（默认 86400）。
        """
        self.db_path = db_path
        self.dictionary_db_path = dictionary_db_path
        self.dictionary_table = dictionary_table
        self.cache_db_path = cache_db_path or db_path.with_name(
            f"{db_path.stem}.evidence-reviews.db"
        )
        self.cache_size = cache_size
        self.ttl_seconds = ttl_seconds
        self._cache = OrderedDict()
        self._lock = threading.Lock()
        self._llm_slots = threading.BoundedSemaphore(4)
        self._flights = {}
        self._store = EvidenceReviewCacheStore(self.cache_db_path)

    def _initialize_persistent_cache(self) -> None:
        """重新确保底层 SQLite 持久化核验结果缓存表已就绪。"""
        self._store.initialize()

    def _model_name(self) -> str:
        """读取当前配置的证据核验大模型名称。

        Returns:
            模型标识字符串。
        """
        return os.getenv("SONG_EVIDENCE_LLM_MODEL", DEEPSEEK_DEFAULT_MODEL).strip()

    def _persistent_result(self, cache_key: tuple[str, str, str]) -> dict | None:
        """查询底层持久化 SQLite 缓存中的核验结果。

        Args:
            cache_key: `(证据指纹, 核验协议版本, 模型名)` 三元组。

        Returns:
            命中时返回结果字典，否则返回 None。
        """
        return self._store.get(cache_key)

    def _store_persistent_result(self, cache_key: tuple[str, str, str], response: dict) -> None:
        """将核验结果写入底层持久化 SQLite 缓存。

        Args:
            cache_key: `(证据指纹, 核验协议版本, 模型名)` 三元组。
            response: 待缓存的核验响应字典。
        """
        self._store.put(cache_key, response)

    def _remember_unlocked(self, cache_key: tuple[str, str, str], response: dict) -> None:
        """在已持有内部锁的前提下更新内存 LRU 缓存并淘汰超限旧条目。

        Args:
            cache_key: 缓存三元组键。
            response: 核验响应字典。
        """
        self._cache[cache_key] = (time.monotonic(), response)
        self._cache.move_to_end(cache_key)
        while len(self._cache) > self.cache_size:
            self._cache.popitem(last=False)

    def _load(self, target_id, citation_id, overrides=None):
        """加载指定目标记录与引文行的待核验证据对象（子类可重写以支持 `TimelineEvents` 与草稿覆盖值）。

        Args:
            target_id: 时间点（或时间线事件）主键 ID。
            citation_id: `Citations` 行主键 ID。
            overrides: 可选界面未提交字段覆盖字典（基类忽略）。

        Returns:
            `Evidence`（或子类 `TimelineEvidence`）实例。
        """
        del overrides
        return load_evidence(
            self.db_path,
            target_id,
            citation_id,
            dictionary_db_path=self.dictionary_db_path,
            dictionary_table=self.dictionary_table,
        )

    def _recent_results(self, limit: int = 200) -> list[dict]:
        """按创建时间倒序读取当前模型最近的持久化核验记录，供字段级增量复用比对。

        Args:
            limit: 最多读取的历史记录条数（默认 200）。

        Returns:
            反序列化后的历史核验响应字典列表。
        """
        return self._store.recent_results(self._model_name(), limit=limit)

    def _reusable_checks(self, evidence: TimelineEvidence) -> tuple[dict, list[str]] | None:
        """在同一事件与同一引文基础指纹不变的前提下，从最近核验记录中提取未改动字段的既有结论。

        Args:
            evidence: 含 `fields` 与 `base_fingerprint()` 的 `TimelineEvidence` 实例。

        Returns:
            若存在可复用字段则返回 `(reused_checks, pending_fields)` 二元组，否则返回 None。
        """
        base = evidence.base_fingerprint()
        for previous in self._recent_results():
            if previous.get("review_version") != TIMELINE_REVIEW_VERSION:
                continue
            if previous.get("base_fingerprint") != base:
                continue
            if previous.get("timeline_event_id") != evidence.timepoint_id:
                continue
            if previous.get("citation_row_id") != evidence.citation_row_id:
                continue
            previous_checks = previous.get("checks") or {}
            previous_fields = previous.get("reviewed_fields") or {}
            reused, pending = {}, []
            for key, value in evidence.fields.items():
                if key in previous_checks and previous_fields.get(key) == value:
                    reused[key] = previous_checks[key]
                else:
                    pending.append(key)
            return (reused, pending) if reused and pending else None
        return None

    def cached_review(self, timepoint_id: int, citation_row_id: int, overrides=None) -> dict | None:
        """只读查询指定时间点与引文是否已有可用核验缓存；若仅部分字段发生修改则返回未改字段的复用结果并标出待重核字段。

        Args:
            timepoint_id: 时间点（或时间线事件）ID。
            citation_row_id: 引用行 ID。
            overrides: 可选界面覆盖字段值。

        Returns:
            命中完整或部分可复用缓存时返回响应字典，完全无缓存时返回 None。
        """
        evidence = self._load(timepoint_id, citation_row_id, overrides)
        cache_key = (evidence.fingerprint(), REVIEW_VERSION, self._model_name())
        with self._lock:
            cached = self._cache.get(cache_key)
            if cached:
                self._cache.move_to_end(cache_key)
                return dict(cached[1], cached=True)
        persisted = self._persistent_result(cache_key)
        if not persisted and hasattr(evidence, "fields"):
            reuse = self._reusable_checks(evidence)
            if reuse:
                reused_checks, pending_fields = reuse
                partial = {
                    "checks": reused_checks,
                    "dictionary_quotations": [],
                    "field_errors": {key: "字段已更新，需重新核验" for key in pending_fields},
                    "marker": "amber",
                    "timeline_event_id": timepoint_id,
                    "citation_row_id": citation_row_id,
                    "evidence_fingerprint": evidence.fingerprint(),
                    "review_version": TIMELINE_REVIEW_VERSION,
                    "reviewed_fields": evidence.fields,
                    "reused_fields": sorted(reused_checks),
                    "partial": True,
                }
                partial.update(summarize_field_checks(reused_checks))
                return dict(partial, cached=True)
        if not persisted:
            return None
        with self._lock:
            self._remember_unlocked(cache_key, persisted)
        return dict(persisted, cached=True)

    @staticmethod
    def _key_from_env_file() -> str:
        """从 `SONG_EVIDENCE_LLM_ENV_FILE` 指定的本地环境文件中安全读取 `DEEPSEEK_API_KEY`。

        Returns:
            解析出的 API 密钥字符串；未配置或未找到时返回空字符串。
        """
        return read_key_from_env_file()

    def _config(self) -> tuple[str, str, str]:
        """读取并校验证据核验所需的 API 密钥、安全 HTTPS（或本机回环）端点 URL 与模型名。

        Returns:
            三元组 `(api_key, base_url, model_name)`。

        Raises:
            EvidenceReviewError: 当缺少密钥或 URL 非 HTTPS／非本机回环地址时抛出。
        """
        return resolve_llm_config(env_file_reader=self._key_from_env_file)

    def _call_model(self, evidence: Evidence, key: str, base_url: str, model: str, check_fields=None) -> dict:
        """构造核验提示词并调用大模型接口，对响应 JSON 执行严格的逐字引文与字段结构校验。

        Args:
            evidence: 待核验证据实例。
            key: API 密钥。
            base_url: 模型服务 URL。
            model: 模型名称。
            check_fields: 可选仅需核验的增量字段列表。

        Returns:
            通过校验的模型核验结果字典。
        """
        return call_evidence_model(evidence, key, base_url, model, check_fields=check_fields)

    def review(self, timepoint_id: int, citation_row_id: int, overrides=None) -> dict:
        """执行或复用单条时间点引文核验：支持双层缓存命中、增量字段补核及并发同键请求合并等待。

        Args:
            timepoint_id: 时间点（或时间线事件）主键 ID。
            citation_row_id: `Citations` 行主键 ID。
            overrides: 可选界面当前编辑字段覆盖字典。

        Returns:
            完整的引文核验结果响应字典。

        Raises:
            EvidenceReviewError: 当服务并发满载、等待同键请求超时或模型调用失败时抛出。
        """
        evidence = self._load(timepoint_id, citation_row_id, overrides)
        key, base_url, model = self._config()
        fingerprint = evidence.fingerprint()
        cache_key = (fingerprint, REVIEW_VERSION, model)
        now = time.monotonic()
        with self._lock:
            cached = self._cache.get(cache_key)
            if cached and now - cached[0] <= self.ttl_seconds:
                self._cache.move_to_end(cache_key)
                return dict(cached[1], cached=True)
            if cached:
                self._cache.pop(cache_key, None)
            persisted = self._persistent_result(cache_key)
            if persisted:
                self._remember_unlocked(cache_key, persisted)
                return dict(persisted, cached=True)
            flight = self._flights.get(cache_key)
            owner = flight is None
            if owner:
                flight = threading.Event()
                self._flights[cache_key] = flight
        if not owner:
            if not flight.wait(timeout=26):
                raise EvidenceReviewError("引文核验服务正忙，请稍后重试", code="busy", status=429, retryable=True)
            with self._lock:
                cached = self._cache.get(cache_key)
                if cached:
                    self._cache.move_to_end(cache_key)
                    return dict(cached[1], cached=True)
            raise EvidenceReviewError("引文核验暂时无法完成", code="service_unavailable", status=503, retryable=True)
        if not self._llm_slots.acquire(blocking=False):
            with self._lock:
                self._flights.pop(cache_key, None)
                flight.set()
            raise EvidenceReviewError("引文核验服务正忙，请稍后重试", code="busy", status=429, retryable=True)
        reuse = self._reusable_checks(evidence) if hasattr(evidence, "fields") else None
        reused_checks, pending_fields = reuse if reuse else ({}, None)
        try:
            result = self._call_model(evidence, key, base_url, model, check_fields=pending_fields)
        except Exception:
            with self._lock:
                self._flights.pop(cache_key, None)
                flight.set()
            raise
        finally:
            self._llm_slots.release()
        if reused_checks:
            merged = {**reused_checks, **(result.get("checks") or {})}
            result = {**result, "checks": merged, **summarize_field_checks(merged)}
        response = {
            **result,
            "marker": VERDICT_MARKERS[result["verdict"]],
            "timepoint_id": timepoint_id,
            "citation_row_id": citation_row_id,
            "evidence_fingerprint": fingerprint,
            "review_version": REVIEW_VERSION,
            "cached": False,
        }
        if hasattr(evidence, "fields"):
            response.pop("timepoint_id", None)
            response.update(
                timeline_event_id=timepoint_id,
                reviewed_fields=evidence.fields,
                base_fingerprint=evidence.base_fingerprint(),
                reused_fields=sorted(reused_checks),
                review_version=TIMELINE_REVIEW_VERSION,
            )
        self._store_persistent_result(cache_key, response)
        with self._lock:
            self._remember_unlocked(cache_key, response)
            self._flights.pop(cache_key, None)
            flight.set()
        return dict(response)


class TimelineEvidenceReviewService(EvidenceReviewService):
    """支持 `TimelineEvents` 表及前端未提交修订字段覆盖值的多字段增量证据核验服务。"""

    OVERRIDABLE_FIELDS = OVERRIDABLE_TIMELINE_FIELDS

    def _load(self, target_id, citation_id, overrides=None) -> TimelineEvidence:
        """加载指定 `TimelineEvents` 记录与关联引文，合并允许覆盖的前端字段值并组装 `TimelineEvidence`。

        Args:
            target_id: `TimelineEvents` 主键 ID。
            citation_id: `Citations` 主键 ID。
            overrides: 可选前端当前字段覆盖字典。

        Returns:
            组装完成的 `TimelineEvidence` 实例。
        """
        return load_timeline_evidence(
            self.db_path,
            target_id,
            citation_id,
            dictionary_db_path=self.dictionary_db_path,
            dictionary_table=self.dictionary_table,
            overrides=overrides,
            overridable_fields=self.OVERRIDABLE_FIELDS,
        )
