#!/usr/bin/env python3
"""宋代职官设计稿可视化：数据服务、修订工作区与 dist 静态托管入口。

用法:
    python3 vis/backend/server.py [--port 8150] [--entries-db PATH] [--dict-db PATH]

接口:
    GET /data/song-bureaucracy-core.json  返回首屏结构数据
    GET /api/details/entity/{id}          按机构或官职返回原文与引文
    GET /api/details/relation/{id}        按关系返回其构建来源词条原文
    GET /api/institution-evolution/{id}   按机构生成沿革图数据（只读，内存缓存）
    GET /api/data                         兼容旧客户端的完整 JSON
    GET /           dist/index.html（需先 pnpm build）
"""

from __future__ import annotations

import argparse
from contextlib import closing
import gzip
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parents[1]
FRONTEND_DIR = REPO_ROOT / "vis/frontend"

if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from cbdb_offices import CbdbOffices, find_cbdb_database  # noqa: E402
from composite_events import build_composite_events_from_payload  # noqa: E402
from dictionary_entries import (  # noqa: E402
    DICTIONARY_SECTION_RULES,
    SECTION_LEN,
    SUMMARY_LEN,
    _build_record_sources,
    _dictionary_full_original,
    _dictionary_row_payload,
    _ordered_dictionary_sections,
    _parse_dictionary_fields,
    _relationship_source_records,
    build_dictionary_entry_from_db,
    dictionary_sections,
)
from dictionary_verify import (  # noqa: E402
    build_dictionary_verify_payload,
    build_entity_change_judgments,
    search_verify_entities,
)
from evidence_review import (  # noqa: E402
    EvidenceReviewError,
    EvidenceReviewService,
    TimelineEvidenceReviewService,
)
from agent_memory import AgentMemoryStore  # noqa: E402
from revision_agent import DEFAULT_SESSION_STORE  # noqa: E402
from formal_model_api import (  # noqa: E402
    build_duty_detail,
    build_entity_duty_flows,
    list_data_conflicts,
    search_duties,
)
from http_server import (  # noqa: E402
    CONTENT_TYPES,
    BoundedThreadingHTTPServer,
    make_handler_class,
)
from institution_evolution import (  # noqa: E402
    InstitutionEvolutionError,
    InstitutionEvolutionService,
)
from payload_builder import (  # noqa: E402
    CHANGE_RELATION_OPTIONAL_COLUMNS,
    HIERARCHY_RELATION_TYPES,
    PAYLOAD_SCHEMA_VERSION,
    SUPPLEMENT_RELATION_COLUMNS,
    SUPPLEMENT_TIMEPOINT_COLUMNS,
    _build_change_relations,
    _connect,
    _entity_profile,
    _event_relationship_refs,
    _has_table,
    _normalized_time_payload,
    _relationship_columns,
    _table_columns,
    build_entity_details_from_dbs,
    build_entity_dictionary_bundle_from_dbs,
    build_payload_from_dbs,
    build_relation_details_from_dbs,
    soft_deleted_relationship_ids,
)
from phase_summary import PhaseSummaryError, PhaseSummaryService, build_phase_evidence_package  # noqa: E402
from query_planner import QueryPlannerError, QueryPlannerService  # noqa: E402
from revision_store import RevisionError, RevisionStore  # noqa: E402
from v3_revision_store import V3RevisionStore  # noqa: E402
from v3_schema import detect_schema_version  # noqa: E402

DEFAULT_HOST = os.environ.get("SONG_HOST", "127.0.0.1")
DEFAULT_PORT = int(os.environ.get("SONG_PORT", "8150"))
SOURCE_LINKS_DB: Path | None = None
_DEFAULT_V2_DB = REPO_ROOT / "output/v2_clean/full_ch1t12_v2_final/song_bureaucracy_v2.db"
ENTRIES_DB = (
    _DEFAULT_V2_DB
    if _DEFAULT_V2_DB.is_file()
    else REPO_ROOT / "data/database/song_bureaucracy_entries_ch1t12.db"
)
EVIDENCE_REVIEWS_DB = ENTRIES_DB.with_name(f"{ENTRIES_DB.stem}.evidence-reviews.db")
DICT_DB = REPO_ROOT / "data/database/song_bureaucracy_dictionary_ch1t12.db"
# CBDB 宋代官名与任官记录（只读，旁证用）：data/external/cbdb/cbdb_*.sqlite3，缺失时接口返回 enabled=false
CBDB = CbdbOffices(find_cbdb_database(REPO_ROOT))
DICT_TABLE = "chapter1t12"
DIST_DIR = FRONTEND_DIR / "dist"
EVOLUTION_BUILD_SCRIPT = FRONTEND_DIR / "scripts/build_institution_evolution.mjs"
DESIGN_DIR = HERE / "assets"
DESIGN_HIERARCHY_SVG = DESIGN_DIR / "design_hierarchy.svg"
DESIGN_COMPOSITION_SVG = DESIGN_DIR / "design_composition.svg"
DESIGN_TIMELINE_SVG = DESIGN_DIR / "design_timeline_outlined.svg"
DESIGN_FZQING_FONT = FRONTEND_DIR / "src/assets/fz_qingke_ben_yuesong.ttf"
DESIGN_ADOBE_SONG_FONT = DESIGN_DIR / "adobe_song_std_light.otf"

_cache = {}
_cache_lock = threading.Lock()
_revision_store = None
_agent_memory_store = None
_evidence_review_service = None
_evidence_rate_lock = threading.Lock()
_evidence_rate_hits = {}

def get_evidence_review_service() -> EvidenceReviewService:
    """获取或惰性初始化全局时间点／关系引文核验服务单例。

    Returns:
        指向当前结果库、辞典库与核验缓存库的 `EvidenceReviewService` 实例。
    """
    global _evidence_review_service
    if _evidence_review_service is None:
        _evidence_review_service = EvidenceReviewService(
            ENTRIES_DB,
            dictionary_db_path=DICT_DB,
            dictionary_table=DICT_TABLE,
            cache_db_path=EVIDENCE_REVIEWS_DB,
        )
    return _evidence_review_service


_timeline_evidence_review_service = None

def get_timeline_evidence_review_service():
    """获取或惰性初始化全局统一时间线事件（`TimelineEvents`）引文核验服务单例。

    Returns:
        `TimelineEvidenceReviewService` 单例实例。
    """
    global _timeline_evidence_review_service
    if _timeline_evidence_review_service is None:
        _timeline_evidence_review_service = TimelineEvidenceReviewService(ENTRIES_DB,
            dictionary_db_path=DICT_DB, dictionary_table=DICT_TABLE, cache_db_path=EVIDENCE_REVIEWS_DB)
    return _timeline_evidence_review_service


_query_planner_service = None


def get_query_planner_service() -> QueryPlannerService:
    """获取或惰性初始化全局只读 AI 动态查询编译服务单例。"""
    global _query_planner_service
    if _query_planner_service is None:
        _query_planner_service = QueryPlannerService(_connect_current_entries)
    return _query_planner_service


def plan_dynamic_query(payload: dict) -> dict:
    """只读编译自然语言提问为受严格 Schema 约束的动态查询规格 `QuerySpec`。"""
    return get_query_planner_service().plan(payload)


def allow_evidence_request(client_ip: str, cookie: str) -> bool:
    """按客户端 IP 与会话 Cookie 对模型引文核验接口执行每分钟 10 次的滑动窗口限流。

    Args:
        client_ip: 客户端远端 IP 字符串。
        cookie: 请求头中的原始 `Cookie` 字符串。

    Returns:
        未超限允许放行时返回 True，触发限流时返回 False。
    """
    identity = (client_ip, hash(cookie) if cookie else None)
    now = time.monotonic()
    with _evidence_rate_lock:
        hits = [stamp for stamp in _evidence_rate_hits.get(identity, []) if now - stamp < 60]
        if len(hits) >= 10:
            _evidence_rate_hits[identity] = hits
            return False
        hits.append(now)
        _evidence_rate_hits[identity] = hits
        if len(_evidence_rate_hits) > 2048:
            stale = [key for key, values in _evidence_rate_hits.items() if not values or now - values[-1] >= 60]
            for key in stale:
                _evidence_rate_hits.pop(key, None)
        return True


def _database_fingerprint() -> str:
    """基于负载协议版本号以及结果库、辞典库（含各自 `-wal`）的 inode、大小与时间戳构造缓存失效指纹。

    Returns:
        用于校验内存缓存有效性的复合版本指纹字符串。
    """
    parts = [PAYLOAD_SCHEMA_VERSION]
    for path in (ENTRIES_DB, DICT_DB):
        for candidate in (path, Path(f"{path}-wal")):
            try:
                stat = candidate.stat()
                # mtime 和文件大小可能在同尺寸数据库替换、原位更新后保持不变；
                # ctime 与 inode 一并进入指纹，避免实时服务继续发送旧 payload。
                parts.append(
                    f"{candidate.name}:{stat.st_ino}:{stat.st_mtime_ns}:"
                    f"{stat.st_ctime_ns}:{stat.st_size}"
                )
            except FileNotFoundError:
                parts.append(f"{candidate.name}:missing")
    return "|".join(parts)


def build_payload(*, include_details: bool = True, entries_db: Path | None = None) -> dict:
    """从当前配置的正式结果库（或指定预览库）与辞典库组装全量或首屏核心数据负载。

    Args:
        include_details: 是否附带全量引文、辞典原文与溯源详情（首屏 `/api/core` 传 False）。
        entries_db: 可选替代结果库路径（例如草稿预览副本库）；为 None 时读取正式 `ENTRIES_DB`。

    Returns:
        符合前端数据契约的顶层字典负载。
    """
    return build_payload_from_dbs(
        entries_db=entries_db or ENTRIES_DB,
        dict_db=DICT_DB,
        dict_table=DICT_TABLE,
        include_details=include_details,
        source_name=ENTRIES_DB.name,
    )


def build_dictionary_entry(title: str, page: str | None = None) -> dict:
    """按精确词条标题（同名词条再按页码区分）查询当前辞典库中的单条完整原文及扫描页信息。

    Args:
        title: 待查询的辞典词条标题。
        page: 可选页码，用于在同名词条中取出处所指的那一条。

    Returns:
        含词条标题、页码、扫描页码数组、完整分栏与完整原文的字典。
    """
    return build_dictionary_entry_from_db(
        title,
        connect_fn=_connect,
        dict_db=DICT_DB,
        dict_table=DICT_TABLE,
        page=page,
    )


def build_dictionary_verify(
    entity_id: int,
    *,
    include_mentions: bool = True,
    max_mentions: int = 16,
) -> dict:
    """按实体 ID 构建 SVS 多词条空间对读核验载荷（原子沿革清单 + 4 级辞典原文/PDF 页图召回）。"""
    return build_dictionary_verify_payload(
        entity_id,
        connect_fn=lambda path: _connect_current_entries() if path == ENTRIES_DB else _connect(path),
        entries_db=ENTRIES_DB,
        dict_db=DICT_DB,
        dict_table=DICT_TABLE,
        include_mentions=include_mentions,
        max_mentions=max_mentions,
    )


def search_dictionary_verify_entities(
    query: str = "",
    *,
    entity_type: str = "",
    limit: int = 30,
) -> dict:
    """按关键词搜索可进入辞典空间对读核验的机构或官职实体。"""
    return search_verify_entities(
        ENTRIES_DB,
        connect_fn=_connect,
        query=query,
        entity_type=entity_type,
        limit=limit,
    )


def build_change_judgments_for_entity(entity_id: int) -> dict:
    """按实体 ID 读取当前数据库或草稿预览中的原子操作，供左栏时间线展开核查。"""
    return build_entity_change_judgments(
        entity_id,
        connect_fn=lambda _path: _connect_current_entries(),
        entries_db=ENTRIES_DB,
    )


def build_formal_entity_duties(entity_id: int) -> dict:
    """按实体 ID 只读查询规范职事脉线、同体异名与数据冲突提示。"""
    return build_entity_duty_flows(
        ENTRIES_DB,
        entity_id,
        connect_fn=lambda _path: _connect_current_entries(),
    )


def build_formal_duty_detail(duty_id: int) -> dict:
    """按职事 ID 只读查询单条规范职事的跨体流转与分合谱系。"""
    return build_duty_detail(
        ENTRIES_DB,
        duty_id,
        connect_fn=lambda _path: _connect_current_entries(),
    )


def search_formal_duties(query: str = "", *, category: str = "", limit: int = 40) -> dict:
    """按关键词或职能类别只读检索全库规范职事清单。"""
    return search_duties(
        ENTRIES_DB,
        query=query,
        category=category,
        limit=limit,
        connect_fn=lambda _path: _connect_current_entries(),
    )


def list_formal_conflicts(*, entity_id: int | None = None, status: str = "") -> dict:
    """只读查询跨类型关系异常与辞典自相矛盾冲突清单。"""
    return list_data_conflicts(
        ENTRIES_DB,
        entity_id=entity_id,
        status=status,
        connect_fn=lambda _path: _connect_current_entries(),
    )


def build_entity_details(entity_id: int) -> dict:
    """按需构建当前结果库中单个机构或官职实体的完整详情负载。

    Args:
        entity_id: 目标实体整数主键。

    Returns:
        供 `/api/details/entity/<id>` 返回的实体详情字典。
    """
    return build_entity_details_from_dbs(
        entity_id,
        entries_db=ENTRIES_DB,
        dict_db=DICT_DB,
        dict_table=DICT_TABLE,
    )


def build_relation_details(relation_id: int) -> dict:
    """按需构建当前结果库中单条关系的引文列表与辞典构建来源详情。

    Args:
        relation_id: 目标关系整数主键。

    Returns:
        供 `/api/details/relation/<id>` 返回的关系详情字典。
    """
    return build_relation_details_from_dbs(
        relation_id,
        entries_db=ENTRIES_DB,
        dict_db=DICT_DB,
        dict_table=DICT_TABLE,
    )


def build_entity_dictionary_bundle(entity_id: int, *, entries_db: Path | None = None) -> dict:
    """轻量查询沿革图侧栏所需的单个实体本条辞典内容及其 `BuildRecords` 来源词条。

    Args:
        entity_id: 目标实体整数主键。
        entries_db: 可选替代结果库路径；省略时使用正式 `ENTRIES_DB`。

    Returns:
        含实体辞典词条与 `entityDictionarySources` 列表的轻量字典。
    """
    return build_entity_dictionary_bundle_from_dbs(
        entity_id,
        entries_db=entries_db or ENTRIES_DB,
        dict_db=DICT_DB,
        dict_table=DICT_TABLE,
    )


def build_composite_events_payload(focus_entity_id: int, year: int | None, include_details: bool) -> dict:
    """为指定焦点实体构建只读的三泳道复合事件视图数据负载。

    Args:
        focus_entity_id: 焦点机构或官职实体整数 ID。
        year: 可选截面过滤年份；为 None 时不按单年过滤树结构。
        include_details: 是否包含底层引文详情。

    Returns:
        符合三泳道复合事件契约的响应字典。
    """
    payload = build_payload(include_details=include_details)
    return build_composite_events_from_payload(
        payload, focus_entity_id, year, include_details
    )


def get_payload() -> bytes:
    """获取带数据库指纹自动失效缓存的 `/api/data` UTF-8 JSON 字节流。

    Returns:
        编码后的全量数据 JSON 字节串。
    """
    fingerprint = _database_fingerprint()
    with _cache_lock:
        if _cache.get("fingerprint") != fingerprint:
            _cache.clear()
            _cache["fingerprint"] = fingerprint
            print("[server] 数据库已更新，重建 /api/data payload ...", flush=True)
            _cache["data"] = json.dumps(build_payload(), ensure_ascii=False).encode("utf-8")
            print(f"[server] payload 大小 {len(_cache['data']) / 1024 / 1024:.1f} MB", flush=True)
        elif "data" not in _cache:
            _cache["data"] = json.dumps(build_payload(), ensure_ascii=False).encode("utf-8")
        return _cache["data"]


def get_core_payload() -> bytes:
    """获取带数据库指纹自动失效缓存的首屏核心数据（`/api/core`）UTF-8 JSON 字节流。

    Returns:
        编码后的首屏核心数据 JSON 字节串。
    """
    fingerprint = _database_fingerprint()
    with _cache_lock:
        if _cache.get("fingerprint") != fingerprint:
            _cache.clear()
            _cache["fingerprint"] = fingerprint
        if "core" not in _cache:
            print("[server] 构建首屏核心数据 ...", flush=True)
            _cache["core"] = json.dumps(
                build_payload(include_details=False), ensure_ascii=False
            ).encode("utf-8")
            print(f"[server] 核心数据大小 {len(_cache['core']) / 1024 / 1024:.1f} MB", flush=True)
        return _cache["core"]


try:  # Python 3.14+ 标准库
    from compression import zstd as _zstd
    _zstd_compress = lambda body: _zstd.compress(body, 15)
except ImportError:
    try:
        import zstandard as _zstandard
        _zstd_compress = lambda body: _zstandard.ZstdCompressor(level=15).compress(body)
    except ImportError:
        _zstd_compress = None


def get_core_encoded(accept_encoding: str) -> tuple[bytes, str | None]:
    """根据客户端 `Accept-Encoding` 返回按数据版本预压缩一次的首屏核心数据字节流（优先 zstd-15，其次 gzip-9）。

    Args:
        accept_encoding: 请求头中的 `Accept-Encoding` 字符串。

    Returns:
        二元组 `(body_bytes, content_encoding)`；客户端不支持压缩时 `content_encoding` 为 None。
    """
    body = get_core_payload()
    accepted = {item.split(";")[0].strip() for item in (accept_encoding or "").lower().split(",")}
    encoding = "zstd" if _zstd_compress and "zstd" in accepted else "gzip" if "gzip" in accepted else None
    if encoding is None:
        return body, None
    key = f"core.{encoding}"
    with _cache_lock:
        if _cache.get("core") is body and key in _cache:
            return _cache[key], encoding
    compressed = _zstd_compress(body) if encoding == "zstd" else gzip.compress(body, 9, mtime=0)
    with _cache_lock:
        if _cache.get("core") is body:
            _cache[key] = compressed
    return compressed, encoding


def _warm_core_encodings():
    """在后台预构建首屏核心数据的 `zstd` 与 `gzip` 压缩缓存，避免首个真实请求承受压缩耗时。"""
    try:
        for accept in ("zstd", "gzip"):
            get_core_encoded(accept)
        print("[server] 首屏核心数据已预压缩", flush=True)
    except Exception as exc:  # noqa: BLE001
        print(f"[server] 首屏核心数据预压缩失败：{exc}", flush=True)


def get_composite_events_payload(
    focus_entity_id: int,
    year: int | None,
    include_details: bool,
) -> bytes:
    """获取带数据库指纹缓存的指定实体复合事件 JSON 字节流。

    Args:
        focus_entity_id: 焦点实体整数 ID。
        year: 可选截面年份或 None。
        include_details: 是否包含详情字段。

    Returns:
        UTF-8 编码的复合事件 JSON 字节串。
    """
    fingerprint = _database_fingerprint()
    cache_key = (int(focus_entity_id), year, bool(include_details))
    with _cache_lock:
        if _cache.get("fingerprint") != fingerprint:
            _cache.clear()
            _cache["fingerprint"] = fingerprint
        composite_cache = _cache.setdefault("composite_events", {})
        if cache_key not in composite_cache:
            composite_cache[cache_key] = json.dumps(
                build_composite_events_payload(
                    int(focus_entity_id), year, bool(include_details)
                ),
                ensure_ascii=False,
            ).encode("utf-8")
            # Keep recent navigation fast without retaining an unbounded set
            # of focus/year combinations for the lifetime of the service.
            while len(composite_cache) > 96:
                composite_cache.pop(next(iter(composite_cache)))
        return composite_cache[cache_key]


def get_entity_dictionary_bundle(entity_id: int) -> dict:
    """获取带数据库指纹缓存的单个实体轻量辞典包。

    Args:
        entity_id: 目标实体整数主键。

    Returns:
        缓存或新构建的实体轻量辞典字典。
    """
    fingerprint = _database_fingerprint()
    with _cache_lock:
        if _cache.get("fingerprint") != fingerprint:
            _cache.clear()
            _cache["fingerprint"] = fingerprint
        bundles = _cache.setdefault("entity_dict_bundles", {})
        if entity_id in bundles:
            return bundles[entity_id]
    bundle = build_entity_dictionary_bundle(entity_id)
    with _cache_lock:
        if _cache.get("fingerprint") == fingerprint:
            _cache.setdefault("entity_dict_bundles", {})[entity_id] = bundle
    return bundle


_institution_evolution_service = InstitutionEvolutionService(
    script=EVOLUTION_BUILD_SCRIPT,
    entries_db=lambda: ENTRIES_DB,
    fingerprint=lambda: _database_fingerprint(),
    core_payload=lambda: get_core_payload(),
    entity_details=get_entity_dictionary_bundle,
    cache_dir=Path(tempfile.gettempdir()) / "song-institution-evolution-cache",
)


# 草稿预览：有未提交的草稿时，沿革图从“正式库 + 当前草稿”的临时副本生成，加入草稿即可看到，
# 不必先提交；正式库不动。副本按“正式库指纹 + 草稿指纹”缓存，草稿或正式库一变就重建。
_draft_preview_lock = threading.RLock()
_draft_preview = {"key": None, "db": None, "core": None}


def _current_draft_preview():
    """当修订工作区存在未提交草稿时，按“数据库指纹+草稿指纹”生成或复用临时预览结果库及其首屏核心负载。

    Returns:
        有生效草稿时返回含 `key`、`db`、`core` 的字典；无草稿时返回 None。
    """
    store = get_revision_store()
    draft = store.draft_key()
    if draft is None:
        return None
    key = f"{_database_fingerprint()}:{draft}"
    with _draft_preview_lock:
        if _draft_preview["key"] != key:
            folder = Path(tempfile.gettempdir()) / "song-bureaucracy-draft-preview"
            folder.mkdir(exist_ok=True)
            target = folder / f"{ENTRIES_DB.stem}.draft-{draft}.db"
            if not store.write_draft_database(target):
                return None
            core = json.dumps(build_payload(include_details=False, entries_db=target), ensure_ascii=False).encode("utf-8")
            previous = _draft_preview["db"]
            _draft_preview.update(key=key, db=target, core=core)
            if previous and previous != target:
                previous.unlink(missing_ok=True)
        return dict(_draft_preview)


def _connect_current_entries():
    # Keep the preview file available until its SQLite connection is open.
    with _draft_preview_lock:
        preview = _current_draft_preview()
        return _connect(preview["db"] if preview is not None else ENTRIES_DB)


_draft_evolution_service = InstitutionEvolutionService(
    script=EVOLUTION_BUILD_SCRIPT,
    entries_db=lambda: _draft_preview["db"],
    fingerprint=lambda: _draft_preview["key"],
    core_payload=lambda: _draft_preview["core"],
    entity_details=lambda entity_id: build_entity_dictionary_bundle(entity_id, entries_db=_draft_preview["db"]),
)


def get_institution_evolution_payload(entity_id: int) -> bytes:
    """返回指定根机构的沿革图数据包 UTF-8 JSON 字节流（有未提交修订草稿时自动切换至草稿态演化服务）。

    Args:
        entity_id: 根机构实体整数主键。

    Returns:
        沿革图数据包 UTF-8 JSON 字节串。
    """
    if _current_draft_preview() is not None:
        return _draft_evolution_service.get(entity_id)
    return _institution_evolution_service.get(entity_id)


def build_sandbox_institution_evolution_payload(sandbox_db: Path, entity_id: int) -> bytes:
    """在沙盒副本库上构建指定根机构的沿革图数据包 UTF-8 JSON 字节流（零全局缓存污染）。"""
    sandbox_path = Path(sandbox_db)
    core_path = sandbox_path.with_suffix(".core.json")
    if not core_path.exists():
        core_bytes = json.dumps(build_payload(include_details=False, entries_db=sandbox_path), ensure_ascii=False).encode("utf-8")
        tmp_core = sandbox_path.with_suffix(".core.json.tmp")
        tmp_core.write_bytes(core_bytes)
        os.replace(tmp_core, core_path)
    target_root_id = int(entity_id)
    try:
        core_obj = json.loads(core_path.read_bytes())
        inst_ids = {
            int(e["id"])
            for e in (core_obj.get("entities") or [])
            if isinstance(e, dict) and e.get("type") == "机构" and e.get("id") is not None
        }
        if target_root_id not in inst_ids:
            with sqlite3.connect(f"file:{sandbox_path}?mode=ro", uri=True) as conn:
                row = conn.execute(
                    "SELECT canonical_entity_id FROM Entities WHERE id = ?",
                    (target_root_id,),
                ).fetchone()
            if row and row[0] is not None:
                canon_id = int(row[0])
                if canon_id in inst_ids:
                    target_root_id = canon_id
    except (OSError, ValueError, TypeError, sqlite3.Error):
        pass
    node = os.environ.get("SONG_EVOLUTION_NODE") or shutil.which("node")
    if not node or not EVOLUTION_BUILD_SCRIPT.is_file():
        raise InstitutionEvolutionError("沿革数据生成程序不可用", code="generator_unavailable")
    out_path = sandbox_path.with_name(f"{sandbox_path.stem}.evo-{target_root_id}.json")
    args = [
        str(node),
        str(EVOLUTION_BUILD_SCRIPT),
        "--root-id", str(target_root_id),
        "--core", str(core_path),
        "--entries-db", str(sandbox_path),
        "--output", str(out_path),
    ]
    result = subprocess.run(
        args,
        cwd=EVOLUTION_BUILD_SCRIPT.parent.parent,
        capture_output=True,
        text=True,
        timeout=45,
        check=False,
    )
    if result.returncode != 0 or not out_path.is_file():
        err_txt = (result.stderr or result.stdout or "").strip()[:240]
        raise InstitutionEvolutionError(f"沙盒沿革生成失败：{err_txt or result.returncode}", code="sandbox_evolution_failed")
    return out_path.read_bytes()


def get_institution_evolution_encoded(entity_id: int, accept_encoding: str = "") -> tuple[bytes, str | None]:
    """返回支持 `zstd`/`gzip` 预编码缓存的指定根机构沿革图响应体（自动感知草稿态或正式态）。

    Args:
        entity_id: 根机构实体整数主键。
        accept_encoding: 客户端 `Accept-Encoding` 请求头字符串。

    Returns:
        二元组 `(body_bytes, content_encoding)`。
    """
    if _current_draft_preview() is not None:
        return _draft_evolution_service.get_encoded(entity_id, accept_encoding)
    return _institution_evolution_service.get_encoded(entity_id, accept_encoding)


_phase_summary_services = {}
_phase_summary_lock = threading.Lock()


def get_phase_summary_payload(entity_id: int, *, generate=False, force=False, calls=False) -> dict:
    """读取或触发生成指定根机构沿革图的阶段摘要（或模型调用记录），并校验结果库版本未在中途变化。

    Args:
        entity_id: 根机构实体整数主键。
        generate: 缓存未命中时是否调用大模型生成摘要。
        force: 是否忽略已有缓存强制重新生成。
        calls: 为 True 时返回历史模型调用审计记录而非摘要内容。

    Returns:
        含阶段摘要状态（或调用记录）、`rootEntityId` 与 `sourceVersion` 的响应字典。
    """
    package = json.loads(get_phase_evidence_payload(entity_id))
    cache_path = ENTRIES_DB.with_name(f"{ENTRIES_DB.stem}.phase-summaries.db")
    with _phase_summary_lock:
        service = _phase_summary_services.get(str(cache_path))
        if service is None:
            service = PhaseSummaryService(cache_path)
            _phase_summary_services[str(cache_path)] = service
    result = service.calls(package) if calls else service.get(package, generate=generate, force=force)
    if package["sourceVersion"] != _database_fingerprint():
        raise InstitutionEvolutionError("数据已更新，请重试", status=409,
                                        code="source_changed", retryable=True)
    return {**result, "rootEntityId": entity_id, "sourceVersion": package["sourceVersion"]}


def get_phase_evidence_payload(entity_id: int) -> bytes:
    """构建并返回指定根机构沿革图各阶段的完整证据包 UTF-8 JSON 字节流。

    Args:
        entity_id: 根机构实体整数主键。

    Returns:
        UTF-8 编码的阶段证据包 JSON 字节串。
    """
    version = _database_fingerprint()
    bundle = json.loads(get_institution_evolution_payload(entity_id))
    package = build_phase_evidence_package(bundle["data"], bundle["entries"], source_version=version)
    if _database_fingerprint() != version:
        raise InstitutionEvolutionError("数据已更新，请重试", status=409,
                                        code="source_changed", retryable=True)
    return json.dumps(package, ensure_ascii=False, allow_nan=False).encode("utf-8")


def get_entity_details_payload(entity_id: int) -> bytes:
    """获取带数据库指纹缓存的单实体详情（`/api/entity/<id>`）UTF-8 JSON 字节流。

    Args:
        entity_id: 目标实体整数主键。

    Returns:
        UTF-8 编码的实体详情 JSON 字节串。
    """
    fingerprint = _database_fingerprint()
    with _cache_lock:
        if _cache.get("fingerprint") != fingerprint:
            _cache.clear()
            _cache["fingerprint"] = fingerprint
        details = _cache.setdefault("entity_details", {})
        if entity_id not in details:
            details[entity_id] = json.dumps(
                build_entity_details(entity_id), ensure_ascii=False
            ).encode("utf-8")
        return details[entity_id]


def get_relation_details_payload(relation_id: int) -> bytes:
    """获取带数据库指纹缓存的单条关系详情（`/api/relation/<id>`）UTF-8 JSON 字节流。

    Args:
        relation_id: 目标关系整数主键。

    Returns:
        UTF-8 编码的关系详情 JSON 字节串。
    """
    fingerprint = _database_fingerprint()
    with _cache_lock:
        if _cache.get("fingerprint") != fingerprint:
            _cache.clear()
            _cache["fingerprint"] = fingerprint
        details = _cache.setdefault("relation_details", {})
        if relation_id not in details:
            details[relation_id] = json.dumps(
                build_relation_details(relation_id), ensure_ascii=False
            ).encode("utf-8")
        return details[relation_id]


def get_version() -> bytes:
    """构造 `/api/version` 响应字节流，包含当前数据库复合指纹及软删除关系计数。

    Returns:
        UTF-8 编码的版本信息 JSON 字节串。
    """
    details = {"version": _database_fingerprint()}
    # 便于确认审查工具的关系软删除是否写进了本服务正在读取的这个库。
    try:
        entries = _connect(ENTRIES_DB)
        try:
            details["softDeletedRelationships"] = len(soft_deleted_relationship_ids(entries))
        finally:
            entries.close()
    except (sqlite3.Error, SystemExit):
        details["softDeletedRelationships"] = None
    return json.dumps(details, ensure_ascii=False).encode("utf-8")


def get_revision_store() -> RevisionStore:
    """返回全局已初始化的 `RevisionStore` 实例；尚未初始化时抛出 `RuntimeError`。

    Returns:
        当前服务绑定的 `RevisionStore` 单例。
    """
    if _revision_store is None:
        raise RuntimeError("修订工作区尚未初始化")
    return _revision_store


def get_agent_memory_store() -> AgentMemoryStore:
    """返回旁路 SQLite 校订代理会话与长期记忆仓库（惰性初始化并挂载到默认会话表）。"""
    global _agent_memory_store
    if _agent_memory_store is None:
        db_path = ENTRIES_DB.with_name(f"{ENTRIES_DB.stem}.agent-memory.db")
        _agent_memory_store = AgentMemoryStore(db_path)
        DEFAULT_SESSION_STORE.attach_memory_store(_agent_memory_store)
    return _agent_memory_store


class _RuntimeProxy:
    """将当前模块的全局符号字典包装为动态属性访问对象，兼容动态导入与测试打桩。"""

    def __init__(self, namespace: dict):
        """绑定目标模块的全局命名空间字典。

        Args:
            namespace: 模块 `globals()` 字典。
        """
        self._namespace = namespace

    def __getattr__(self, name: str):
        """动态读取绑定模块中的最新全局符号值。

        Args:
            name: 全局属性名称。

        Returns:
            命名空间中对应符号的当前对象。
        """
        try:
            return self._namespace[name]
        except KeyError as exc:
            raise AttributeError(name) from exc


Handler = make_handler_class(_RuntimeProxy(globals()))


def main():
    """解析命令行参数，初始化修订库、沿革图服务并预热缓存后启动有界多线程 HTTP 服务。"""
    global ENTRIES_DB, DICT_DB, DICT_TABLE, EVIDENCE_REVIEWS_DB, SOURCE_LINKS_DB, DIST_DIR
    global _revision_store, _agent_memory_store, _evidence_review_service

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--dist-dir", type=Path, help="仅此实例使用的前端构建目录")
    parser.add_argument("--entries-db", type=Path, default=ENTRIES_DB)
    parser.add_argument("--dict-db", type=Path, default=DICT_DB)
    parser.add_argument("--dict-table", default=DICT_TABLE)
    parser.add_argument(
        "--revisions-db",
        type=Path,
        help="旁路版本库路径；默认由 --entries-db 推导为 *.revisions.db",
    )
    parser.add_argument(
        "--evidence-reviews-db",
        type=Path,
        help="引文核验旁路缓存库；默认由 --entries-db 推导为 *.evidence-reviews.db",
    )
    parser.add_argument("--source-links-db", type=Path, help="预计算古籍关联库（只读）")
    args = parser.parse_args()
    if args.dist_dir is not None:
        DIST_DIR = args.dist_dir.expanduser().resolve()
        if not (DIST_DIR / "index.html").is_file() or not (DIST_DIR / "institution-evolution/evolution.html").is_file():
            parser.error("--dist-dir 缺少主页面或沿革页面")
    SOURCE_LINKS_DB = args.source_links_db.expanduser().resolve() if args.source_links_db else None
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", args.dict_table):
        parser.error("--dict-table 必须是合法的 SQLite 表名")
    ENTRIES_DB = args.entries_db.expanduser().resolve()
    DICT_DB = args.dict_db.expanduser().resolve()
    DICT_TABLE = args.dict_table
    EVIDENCE_REVIEWS_DB = (
        args.evidence_reviews_db.expanduser().resolve()
        if args.evidence_reviews_db
        else ENTRIES_DB.with_name(f"{ENTRIES_DB.stem}.evidence-reviews.db")
    )
    revisions_db = args.revisions_db.expanduser().resolve() if args.revisions_db else None
    with closing(sqlite3.connect(f"file:{ENTRIES_DB}?mode=ro", uri=True)) as _probe_conn:
        _entries_schema_version = detect_schema_version(_probe_conn)
    if _entries_schema_version == 3:
        _revision_store = V3RevisionStore(
            ENTRIES_DB, revisions_db, dict_db=DICT_DB, dict_table=DICT_TABLE
        )
    else:
        _revision_store = RevisionStore(
            ENTRIES_DB, _normalized_time_payload, revisions_db, dict_db=DICT_DB, dict_table=DICT_TABLE
        )
    _agent_memory_store = AgentMemoryStore(ENTRIES_DB.with_name(f"{ENTRIES_DB.stem}.agent-memory.db"))
    DEFAULT_SESSION_STORE.attach_memory_store(_agent_memory_store)
    _evidence_review_service = EvidenceReviewService(
        ENTRIES_DB,
        dictionary_db_path=DICT_DB,
        dictionary_table=DICT_TABLE,
        cache_db_path=EVIDENCE_REVIEWS_DB,
    )
    server = BoundedThreadingHTTPServer((args.host, args.port), Handler)
    print(f"[server] 结构化数据源: {ENTRIES_DB}")
    print(f"[server] 辞典数据源: {DICT_DB}（表 {DICT_TABLE}）")
    print(f"[server] 版本工作区: {_revision_store.revisions_db}")
    print(f"[server] 代理记忆库: {_agent_memory_store.db_path}")
    print(f"[server] 引文核验缓存: {EVIDENCE_REVIEWS_DB}")
    print(f"[server] 古籍关联库（只读）: {SOURCE_LINKS_DB or '未启用'}")
    print(f"[server] 服务地址: http://{args.host}:{args.port}/", flush=True)
    threading.Thread(target=_warm_core_encodings, daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
