#!/usr/bin/env python3
"""可视化系统的 HTTP 请求路由处理器与有界并发多线程服务器实现。"""

from __future__ import annotations

import gzip
import json
import re
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

_BACKEND_DIR = Path(__file__).resolve().parent
_REPO_ROOT = _BACKEND_DIR.parents[1]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from dictionary_entries import page_image  # noqa: E402
from dictionary_page_ocr import locate_page_highlights  # noqa: E402
from evidence_review import EvidenceReviewError  # noqa: E402
from institution_evolution import InstitutionEvolutionError  # noqa: E402
from phase_summary import PhaseSummaryError  # noqa: E402
from query_planner import QueryPlannerError  # noqa: E402
from revision_agent import (  # noqa: E402
    AgentToolbox,
    DEFAULT_SESSION_STORE,
    RevisionAgentError,
    agent_llm_status,
    execute_approved_proposals,
    list_agent_tools,
    respond_session_write,
    run_revision_agent,
    send_session_message,
)
from revision_store import RevisionError  # noqa: E402
from source_linking.service import lookup as lookup_source_links  # noqa: E402

CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".wasm": "application/wasm",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
}


def make_handler_class(runtime):
    """创建绑定到指定服务运行时对象（支持测试动态打桩）的 `Handler` 请求处理类。

    Args:
        runtime: 提供数据库路径、缓存获取函数与修订存储访问器的运行时命名空间代理。

    Returns:
        继承自 `BaseHTTPRequestHandler` 的 HTTP 请求处理器类。
    """

    class Handler(BaseHTTPRequestHandler):
        """提供可视化静态资源、核心数据负载、沿革图、引文核验、古籍关联与人工修订 REST API 的 HTTP 请求处理器。"""
        server_version = "SongBureaucracyVis/0.1"

        def log_message(self, fmt, *args):  # 安静一点
            """以精简的单行格式向标准错误流输出 HTTP 访问日志。

            Args:
                fmt: `printf` 风格格式字符串。
                *args: 格式化参数。
            """
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

        def _send(
            self,
            code: int,
            body: bytes,
            content_type: str,
            cache_control: str = "no-store",
            content_encoding: str | None = None,
        ):
            """向客户端写出带状态码、内容类型、缓存策略及可选内容编码头的原始字节响应。

            Args:
                code: HTTP 状态码。
                body: 响应体字节串。
                content_type: `Content-Type` 响应头值。
                cache_control: `Cache-Control` 响应头值（默认 `'no-store'`）。
                content_encoding: 可选 `Content-Encoding` 值（如 `'zstd'` 或 `'gzip'`）。
            """
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache_control)
            if content_encoding:
                self.send_header("Content-Encoding", content_encoding)
                self.send_header("Vary", "Accept-Encoding")
            self.end_headers()
            self.wfile.write(body)

        def _send_json(self, code: int, payload):
            """将 Python 对象序列化为 UTF-8 JSON 并以指定 HTTP 状态码发送响应。

            Args:
                code: HTTP 状态码。
                payload: 待序列化的 JSON 载荷对象。
            """
            self._send(
                code,
                json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                "application/json; charset=utf-8",
            )

        def _stream_agent_sse(self, runner):
            """以 Server-Sent Events (`text/event-stream`) 逐事件流式推送 ScribeAgent 思考、工具调用与文本增量。"""
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache, no-transform")
            self.send_header("X-Accel-Buffering", "no")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True

            def _write_event(ev: dict):
                chunk = f"data: {json.dumps(ev, ensure_ascii=False)}\n\n".encode("utf-8")
                self.wfile.write(chunk)
                self.wfile.flush()

            try:
                snapshot = runner(_write_event)
                _write_event({"type": "done", "snapshot": snapshot})
            except RevisionAgentError as exc:
                try:
                    _write_event({"type": "error", "error": str(exc), "code": exc.code, "status": exc.status})
                except OSError:
                    pass
            except RevisionError as exc:
                try:
                    _write_event({"type": "error", "error": str(exc), "code": exc.code, "status": exc.status})
                except OSError:
                    pass
            except (BrokenPipeError, ConnectionResetError):
                return
            except Exception as exc:
                try:
                    _write_event({"type": "error", "error": f"校订代理会话执行失败：{exc}", "code": "agent_failed", "status": 500})
                except OSError:
                    pass

        def _read_json(self) -> dict:
            """读取并校验请求体为不超过 2 MB 的 UTF-8 JSON 对象字典。

            Returns:
                解析后的请求体字典；空请求体返回空字典。
            """
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError as exc:
                raise RevisionError("Content-Length 不合法", code="INVALID_CONTENT_LENGTH") from exc
            if length <= 0:
                return {}
            if length > 2 * 1024 * 1024:
                raise RevisionError("请求体超过 2 MB", code="PAYLOAD_TOO_LARGE", status=413)
            try:
                payload = json.loads(self.rfile.read(length).decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise RevisionError("请求体不是有效 JSON", code="INVALID_JSON") from exc
            if not isinstance(payload, dict):
                raise RevisionError("请求体必须是 JSON 对象", code="INVALID_JSON_OBJECT")
            return payload

        def _revision_call(self, callback):
            """统一包装人工修订接口调用，自动将 `RevisionError` 及未预期异常转换为结构化 JSON 错误响应。

            Args:
                callback: 无参业务处理回调，返回可 JSON 序列化的结果对象。
            """
            try:
                self._send_json(200, callback())
            except RevisionError as exc:
                self._send_json(exc.status, exc.payload())
            except RevisionAgentError as exc:
                self._send_json(exc.status, {"error": str(exc), "code": exc.code})
            except Exception as exc:  # noqa: BLE001
                import traceback
                traceback.print_exc()
                self._send_json(500, {"error": str(exc), "code": "INTERNAL_ERROR"})

        def _evidence_call(self, callback):
            """统一包装引文核验接口调用，自动将 `EvidenceReviewError` 及服务异常转换为标准错误响应。

            Args:
                callback: 无参核验处理回调，返回可 JSON 序列化的结果对象。
            """
            try:
                self._send_json(200, callback())
            except EvidenceReviewError as exc:
                self._send_json(exc.status, exc.payload())
            except Exception:  # noqa: BLE001
                import traceback
                traceback.print_exc()
                self._send_json(500, {
                    "error": "引文核验暂时无法完成",
                    "code": "service_unavailable",
                    "retryable": True,
                })

        def do_GET(self):
            """分发处理全部只读查询与静态资源 GET 请求（含 `/api/core`、沿革图、辞典扫描页、古籍关联、修订预览及 SPA 路由回退）。"""
            request_url = urlparse(self.path)
            path = request_url.path
            query = parse_qs(request_url.query)
            if path == "/api/source-links":
                try:
                    payload = lookup_source_links(runtime.SOURCE_LINKS_DB, query.get("text", [""])[0],
                                                  query.get("book", [""])[0], query.get("locator", [""])[0])
                    self._send_json(200, payload)
                except ValueError as exc:
                    self._send_json(400, {"error": str(exc)})
                except Exception:
                    self._send_json(503, {"error": "古籍关联库暂时不可用"})
                return
            scan_match = re.fullmatch(r"/api/dictionary-page/(\d+)\.png", path)
            if scan_match:
                try:
                    body = page_image(int(scan_match[1]), runtime.REPO_ROOT)
                    self.send_response(200)
                    self.send_header("Content-Type", "image/png")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                except (FileNotFoundError, OSError, RuntimeError) as exc:
                    self._send_json(404, {"error": str(exc)})
                return
            delete_entity_match = re.fullmatch(r"/api/revisions/entities/([0-9]+)/delete-preview", path)
            if delete_entity_match:
                self._revision_call(lambda: runtime.get_revision_store().delete_entity_preview(int(delete_entity_match.group(1))))
                return
            if path == "/api/revisions/state":
                self._revision_call(lambda: runtime.get_revision_store().state())
                return
            if path == "/api/revisions/draft/preview":
                self._revision_call(lambda: runtime.get_revision_store().preview())
                return
            if path == "/api/revisions/commits":
                self._revision_call(lambda: runtime.get_revision_store().list_commits())
                return
            commit_match = re.fullmatch(r"/api/revisions/commits/([0-9a-f]{64})", path)
            if commit_match:
                self._revision_call(lambda: runtime.get_revision_store().get_commit(commit_match.group(1)))
                return
            design_files = {
                "/api/design/hierarchy.svg": runtime.DESIGN_HIERARCHY_SVG,
                "/api/design/composition.svg": runtime.DESIGN_COMPOSITION_SVG,
                "/api/design/timeline.svg": runtime.DESIGN_TIMELINE_SVG,
                "/api/design/fzqing.ttf": runtime.DESIGN_FZQING_FONT,
                "/api/design/adobe-song.otf": runtime.DESIGN_ADOBE_SONG_FONT,
            }
            if path == "/api/agent/revision/tools":
                self._send_json(200, {
                    "tools": list_agent_tools(),
                    "llm": agent_llm_status(),
                })
                return
            if path == "/api/agent/revision/sessions":
                store = runtime.get_agent_memory_store()
                self._send_json(200, {"ok": True, "sessions": store.list_sessions(limit=30)})
                return
            agent_sess_match = re.fullmatch(r"/api/agent/revision/sessions/([A-Za-z0-9_-]{4,64})", path)
            if agent_sess_match:
                runtime.get_agent_memory_store()
                sess = DEFAULT_SESSION_STORE.get(agent_sess_match.group(1))
                if sess is None:
                    self._send_json(404, {"error": "会话不存在", "code": "SESSION_NOT_FOUND"})
                    return
                self._send_json(200, sess.snapshot())
                return
            if path == "/api/agent/revision/memories":
                store = runtime.get_agent_memory_store()
                self._send_json(200, {"ok": True, "memories": store.list_memories()})
                return
            if path == "/api/agent/revision/adjudications":
                store = runtime.get_agent_memory_store()
                raw_eid = query.get("entity_id", [""])[0].strip()
                eid = int(raw_eid) if raw_eid.isdigit() else None
                self._send_json(200, {"ok": True, "adjudications": store.list_adjudications(entity_id=eid)})
                return
            if path in design_files:
                content_type = {
                    ".svg": "image/svg+xml",
                    ".ttf": "font/ttf",
                    ".otf": "font/otf",
                }.get(design_files[path].suffix.lower(), "application/octet-stream")
                cache_control = (
                    "public, max-age=31536000, immutable"
                    if query.get("v")
                    else "public, max-age=300"
                )
                self._send(
                    200,
                    design_files[path].read_bytes(),
                    content_type,
                    cache_control=cache_control,
                )
                return
            calls_match = re.fullmatch(r"/api/institution-evolution/(\d+)/phases/calls", path)
            if calls_match:
                try:
                    self._send_json(200, runtime.get_phase_summary_payload(int(calls_match.group(1)), calls=True))
                except (PhaseSummaryError, InstitutionEvolutionError) as exc:
                    self._send_json(exc.status, {"error": str(exc), "code": exc.code, "retryable": exc.retryable})
                except Exception:
                    self._send_json(500, {"error": "模型调用记录暂时不可用", "code": "call_history_failed", "retryable": True})
                return
            phase_match = re.fullmatch(r"/api/institution-evolution/(\d+)/phases", path)
            if phase_match:
                try:
                    self._send_json(200, runtime.get_phase_summary_payload(int(phase_match.group(1))))
                except (PhaseSummaryError, InstitutionEvolutionError) as exc:
                    self._send_json(exc.status, {"error": str(exc), "code": exc.code, "retryable": exc.retryable})
                except Exception:
                    self._send_json(500, {"error": "阶段摘要暂时不可用", "code": "phase_failed", "retryable": True})
                return
            evolution_match = re.fullmatch(r"/api/institution-evolution/(\d+)(/phase-evidence)?", path)
            if evolution_match:
                try:
                    accept_encoding = self.headers.get("Accept-Encoding", "")
                    if evolution_match.group(2):
                        body = runtime.get_phase_evidence_payload(int(evolution_match.group(1)))
                        encoding = None
                        if len(body) >= 1024 and "gzip" in accept_encoding.lower():
                            body = gzip.compress(body, compresslevel=1)
                            encoding = "gzip"
                    else:
                        body, encoding = runtime.get_institution_evolution_encoded(int(evolution_match.group(1)), accept_encoding)
                    self._send(200, body, "application/json; charset=utf-8",
                               cache_control="no-store", content_encoding=encoding)
                except InstitutionEvolutionError as exc:
                    self._send_json(exc.status, {"error": str(exc), "code": exc.code, "retryable": exc.retryable})
                except Exception:
                    self._send_json(500, {"error": "沿革数据暂时无法生成", "code": "generation_failed", "retryable": True})
                return
            detail_match = re.fullmatch(r"/api/details/entity/(\d+)", path)
            if detail_match:
                try:
                    requested_version = query.get("v", [""])[0]
                    current_version = runtime._database_fingerprint()
                    self._send(
                        200,
                        runtime.get_entity_details_payload(int(detail_match.group(1))),
                        "application/json; charset=utf-8",
                        cache_control=(
                            "public, max-age=31536000, immutable"
                            if requested_version == current_version
                            else "no-store"
                        ),
                    )
                except Exception as exc:  # noqa: BLE001
                    self._send_json(404 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
                return
            cbdb_match = re.fullmatch(r"/api/cbdb/entity/(\d+)", path)
            if cbdb_match:
                try:
                    entity_id = int(cbdb_match.group(1))
                    connection = runtime._connect(runtime.ENTRIES_DB)
                    try:
                        row = connection.execute("SELECT title FROM Entities WHERE id = ?", (entity_id,)).fetchone()
                    finally:
                        connection.close()
                    if row is None:
                        raise ValueError(f"实体不存在: {entity_id}")
                    self._send_json(200, runtime.CBDB.entity_payload(entity_id, row[0]))
                except Exception as exc:  # noqa: BLE001
                    self._send_json(404 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
                return
            cbdb_posting_match = re.fullmatch(r"/api/cbdb/posting/(\d+)/(\d+)", path)
            if cbdb_posting_match:
                try:
                    self._send_json(200, runtime.CBDB.posting_record(int(cbdb_posting_match.group(1)), int(cbdb_posting_match.group(2))))
                except Exception as exc:  # noqa: BLE001
                    self._send_json(404 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
                return
            relation_detail_match = re.fullmatch(r"/api/details/relation/(\d+)", path)
            if relation_detail_match:
                try:
                    requested_version = query.get("v", [""])[0]
                    current_version = runtime._database_fingerprint()
                    self._send(
                        200,
                        runtime.get_relation_details_payload(int(relation_detail_match.group(1))),
                        "application/json; charset=utf-8",
                        cache_control=(
                            "public, max-age=31536000, immutable"
                            if requested_version == current_version
                            else "no-store"
                        ),
                    )
                except Exception as exc:  # noqa: BLE001
                    self._send_json(404 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
                return
            if path == "/api/dictionary/entry":
                try:
                    self._send_json(200, runtime.build_dictionary_entry(
                        query.get("title", [""])[0], query.get("page", [""])[0] or None))
                except Exception as exc:  # noqa: BLE001
                    self._send_json(404 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
                return
            if path == "/api/dictionary/verify/search":
                try:
                    q_text = query.get("q", [""])[0]
                    ent_type = query.get("type", [""])[0]
                    lim_text = query.get("limit", ["30"])[0]
                    limit = int(lim_text) if re.fullmatch(r"\d+", lim_text) else 30
                    self._send_json(
                        200,
                        runtime.search_dictionary_verify_entities(q_text, entity_type=ent_type, limit=limit),
                    )
                except Exception as exc:  # noqa: BLE001
                    self._send_json(400 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
                return
            verify_match = re.fullmatch(r"/api/dictionary/verify/(\d+)", path)
            if verify_match:
                try:
                    include_mentions = query.get("include_mentions", ["1"])[0] not in {"0", "false", "no"}
                    max_text = query.get("max_mentions", ["16"])[0]
                    max_mentions = max(0, min(int(max_text), 40)) if re.fullmatch(r"\d+", max_text) else 16
                    self._send_json(
                        200,
                        runtime.build_dictionary_verify(
                            int(verify_match.group(1)),
                            include_mentions=include_mentions,
                            max_mentions=max_mentions,
                        ),
                    )
                except Exception as exc:  # noqa: BLE001
                    self._send_json(404 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
                return
            judgment_match = re.fullmatch(r"/api/change-judgments/entity/(\d+)", path)
            if judgment_match:
                try:
                    self._send_json(
                        200,
                        runtime.build_change_judgments_for_entity(int(judgment_match.group(1))),
                    )
                except Exception as exc:  # noqa: BLE001
                    self._send_json(404 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
                return
            formal_ent_duties = re.fullmatch(r"/api/formal/entity/(\d+)/duties", path)
            if formal_ent_duties:
                try:
                    self._send_json(200, runtime.build_formal_entity_duties(int(formal_ent_duties.group(1))))
                except Exception as exc:  # noqa: BLE001
                    self._send_json(404 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
                return
            if path == "/api/formal/duties":
                try:
                    q_text = query.get("q", [""])[0]
                    cat_text = query.get("category", [""])[0]
                    lim_text = query.get("limit", ["40"])[0]
                    limit = int(lim_text) if re.fullmatch(r"\d+", lim_text) else 40
                    self._send_json(
                        200,
                        runtime.search_formal_duties(q_text, category=cat_text, limit=limit),
                    )
                except Exception as exc:  # noqa: BLE001
                    self._send_json(400 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
                return
            formal_duty_detail = re.fullmatch(r"/api/formal/duties/(\d+)", path)
            if formal_duty_detail:
                try:
                    self._send_json(200, runtime.build_formal_duty_detail(int(formal_duty_detail.group(1))))
                except Exception as exc:  # noqa: BLE001
                    self._send_json(404 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
                return
            if path == "/api/formal/conflicts":
                try:
                    eid_text = query.get("entity_id", [""])[0]
                    eid = int(eid_text) if re.fullmatch(r"\d+", eid_text) else None
                    st_text = query.get("status", [""])[0]
                    self._send_json(200, runtime.list_formal_conflicts(entity_id=eid, status=st_text))
                except Exception as exc:  # noqa: BLE001
                    self._send_json(400 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
                return
            if path == "/data/song-bureaucracy-core.json":
                try:
                    requested_version = query.get("v", [""])[0]
                    current_version = runtime._database_fingerprint()
                    body, encoding = runtime.get_core_encoded(self.headers.get("Accept-Encoding", ""))
                    self._send(
                        200,
                        body,
                        "application/json; charset=utf-8",
                        cache_control=(
                            "public, max-age=31536000, immutable"
                            if requested_version == current_version
                            else "no-store"
                        ),
                        content_encoding=encoding,
                    )
                except Exception as exc:  # noqa: BLE001
                    import traceback
                    traceback.print_exc()
                    self._send(500, json.dumps({"error": str(exc)}).encode(), "application/json")
                return
            if path in (
                "/api/data",
                "/api/data.json",
                "/data/song-bureaucracy.json",
            ):
                try:
                    requested_version = query.get("v", [""])[0]
                    current_version = runtime._database_fingerprint()
                    cache_control = (
                        "public, max-age=31536000, immutable"
                        if requested_version == current_version
                        else "no-store"
                    )
                    self._send(
                        200,
                        runtime.get_payload(),
                        "application/json; charset=utf-8",
                        cache_control=cache_control,
                    )
                except Exception as exc:  # noqa: BLE001
                    import traceback
                    traceback.print_exc()
                    self._send(500, json.dumps({"error": str(exc)}).encode(), "application/json")
                return
            if path == "/api/version":
                self._send(200, runtime.get_version(), "application/json; charset=utf-8")
                return
            if path == "/api/composite-events":
                try:
                    focus_text = query.get("focus_entity_id", [""])[0]
                    if not focus_text or not re.fullmatch(r"\d+", focus_text):
                        raise ValueError("focus_entity_id 必须是机构或官职 ID")
                    year_text = query.get("year", [""])[0]
                    year = int(year_text) if year_text and re.fullmatch(r"-?\d+", year_text) else None
                    include_details = query.get("include_details", ["0"])[0] in {"1", "true", "yes"}
                    self._send(
                        200,
                        runtime.get_composite_events_payload(int(focus_text), year, include_details),
                        "application/json; charset=utf-8",
                        cache_control="no-store",
                    )
                except Exception as exc:  # noqa: BLE001
                    self._send_json(404 if isinstance(exc, ValueError) else 500, {"error": str(exc)})
                return
            if path == "/api/health":
                self._send(200, b'{"ok":true}', "application/json")
                return
            if path in {"/api/evidence-review", "/api/timeline-evidence-review"}:
                timeline_review = path == "/api/timeline-evidence-review"
                target_field = "timeline_event_id" if timeline_review else "timepoint_id"
                review_service = runtime.get_timeline_evidence_review_service if timeline_review else runtime.get_evidence_review_service
                timepoint_text = query.get(target_field, [""])[0]
                citation_text = query.get("citation_row_id", [""])[0]
                if not re.fullmatch(r"[1-9]\d*", timepoint_text) or not re.fullmatch(r"[1-9]\d*", citation_text):
                    self._send_json(400, {
                        "error": "时间点或引文标识不合法",
                        "code": "invalid_request",
                        "retryable": False,
                    })
                    return
                overrides = None
                if timeline_review and query.get("fields", [""])[0]:
                    try:
                        parsed_fields = json.loads(query.get("fields", [""])[0])
                    except (UnicodeDecodeError, json.JSONDecodeError):
                        parsed_fields = None
                    if isinstance(parsed_fields, dict):
                        overrides = parsed_fields
                try:
                    cached = review_service().cached_review(
                        int(timepoint_text), int(citation_text), overrides
                    )
                except EvidenceReviewError as exc:
                    self._send_json(exc.status, exc.payload())
                    return
                if cached is None:
                    self._send_json(404, {
                        "error": "尚无持久化核验结果",
                        "code": "review_not_found",
                        "retryable": False,
                    })
                    return
                self._send_json(200, cached)
                return

            # 静态文件：dist/
            if path in ("", "/"):
                path = "/index.html"
            safe = Path(*[p for p in path.split("/") if p not in ("", "..")])
            dist = runtime.DIST_DIR.resolve()
            target = (dist / safe).resolve()
            if not target.is_relative_to(dist) or not target.is_file():
                # 缺失的构建资源必须直接 404：不能回退成 index.html。否则浏览器会把
                # HTML 当作脚本执行（还按 assets 规则缓存一年），页面会一直白屏，
                # 而且刷新也救不回来。
                if path.startswith("/assets/"):
                    self._send(
                        404,
                        "构建资源不存在，请刷新页面；若仍失败请重新构建 dist/".encode(),
                        "text/plain; charset=utf-8",
                        cache_control="no-store",
                    )
                    return
                # SPA 回退
                target = (dist / "index.html").resolve()
                if not target.is_relative_to(dist) or not target.is_file():
                    self._send(503, "dist/ 不存在，请先运行 pnpm build".encode(), "text/plain; charset=utf-8")
                    return
            ctype = CONTENT_TYPES.get(target.suffix.lower(), "application/octet-stream")
            cache_control = "no-cache"
            if path.startswith("/assets/"):
                cache_control = "public, max-age=31536000, immutable"
            elif target.name == "index.html":
                # 入口 HTML 每次回源：否则刷新可能拿到引用旧资源的旧入口。
                cache_control = "no-store"
            elif target.name == "favicon.svg":
                cache_control = "public, max-age=86400"
            self._send(200, target.read_bytes(), ctype, cache_control=cache_control)

        def do_POST(self):
            """分发处理阶段摘要生成、扫描页引文定位、引文核验触发以及修订草稿新增、撤回、重做、丢弃、提交与历史版本恢复等 POST 请求。"""
            path = urlparse(self.path).path
            page_hl_match = re.fullmatch(r"/api/dictionary-page/(\d+)/highlights", path)
            if page_hl_match:
                origin = self.headers.get("Origin", "")
                if self.headers.get("Sec-Fetch-Site", "").lower() == "cross-site" or (origin and urlparse(origin).netloc != self.headers.get("Host", "")):
                    self._send_json(403, {"error": "不允许跨站定位扫描页引文", "code": "forbidden"})
                    return
                try:
                    body = self._read_json()
                    raw_quotes = body.get("quotes")
                    if not isinstance(raw_quotes, list):
                        self._send_json(400, {"error": "quotes 必须为字符串数组", "code": "invalid_quotes"})
                        return
                    quotes = [str(q).strip() for q in raw_quotes[:24] if isinstance(q, str) and q.strip()]
                    entry_title = str(body.get("entryTitle") or "").strip()
                    result = locate_page_highlights(
                        int(page_hl_match.group(1)),
                        runtime.REPO_ROOT,
                        quotes,
                        entry_title=entry_title,
                    )
                    self._send_json(200, result)
                except RevisionError as exc:
                    self._send_json(exc.status, exc.payload())
                except FileNotFoundError as exc:
                    self._send_json(404, {"error": str(exc)})
                except Exception as exc:  # noqa: BLE001
                    self._send_json(500, {"error": f"扫描页引文定位失败：{exc}"})
                return
            phase_match = re.fullmatch(r"/api/institution-evolution/(\d+)/phases", path)
            if phase_match:
                origin = self.headers.get("Origin", "")
                if self.headers.get("Sec-Fetch-Site", "").lower() == "cross-site" or (origin and urlparse(origin).netloc != self.headers.get("Host", "")):
                    self._send_json(403, {"error": "不允许跨站生成阶段摘要", "code": "forbidden"})
                    return
                try:
                    body = self._read_json()
                    force = body.get("force", False)
                    if not isinstance(force, bool):
                        self._send_json(400, {"error": "force 必须为布尔值", "code": "invalid_force", "retryable": False})
                        return
                    self._send_json(200, runtime.get_phase_summary_payload(int(phase_match.group(1)), generate=True, force=force))
                except RevisionError as exc:
                    self._send_json(exc.status, exc.payload())
                except (PhaseSummaryError, InstitutionEvolutionError) as exc:
                    self._send_json(exc.status, {"error": str(exc), "code": exc.code, "retryable": exc.retryable})
                except Exception:
                    self._send_json(500, {"error": "阶段生成失败，请重试", "code": "phase_failed", "retryable": True})
                return
            if path == "/api/agent/revision/session/message":
                fetch_site = self.headers.get("Sec-Fetch-Site", "").lower()
                origin = self.headers.get("Origin", "")
                host = self.headers.get("Host", "")
                if fetch_site == "cross-site" or (origin and urlparse(origin).netloc != host):
                    self._send_json(403, {"error": "不允许跨站调用校订代理会话", "code": "forbidden", "retryable": False})
                    return
                content_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
                if content_type != "application/json":
                    self._send_json(415, {"error": "请求必须使用 application/json", "code": "invalid_content_type", "retryable": False})
                    return
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                except ValueError:
                    length = 0
                if length <= 0 or length > 65536:
                    self._send_json(413 if length > 65536 else 400, {"error": "会话请求体不合法", "code": "invalid_request", "retryable": False})
                    return
                try:
                    payload = json.loads(self.rfile.read(length).decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError):
                    self._send_json(400, {"error": "会话请求体不是有效 JSON", "code": "invalid_request", "retryable": False})
                    return
                runtime.get_agent_memory_store()
                want_stream = bool(payload.get("stream")) or "text/event-stream" in (self.headers.get("Accept") or "").lower()
                if want_stream:
                    self._stream_agent_sse(
                        lambda emit_ev: send_session_message(
                            message=payload.get("message", ""),
                            entries_db=runtime.ENTRIES_DB,
                            dict_db=runtime.DICT_DB,
                            dict_table=runtime.DICT_TABLE,
                            session_id=payload.get("session_id"),
                            context=payload.get("context") if isinstance(payload.get("context"), dict) else None,
                            revision_store=runtime.get_revision_store(),
                            source_links_db=runtime.SOURCE_LINKS_DB,
                            evolution_loader=runtime.get_institution_evolution_payload,
                            sandbox_evolution_loader=runtime.build_sandbox_institution_evolution_payload,
                            on_event=emit_ev,
                        )
                    )
                    return
                try:
                    result = send_session_message(
                        message=payload.get("message", ""),
                        entries_db=runtime.ENTRIES_DB,
                        dict_db=runtime.DICT_DB,
                        dict_table=runtime.DICT_TABLE,
                        session_id=payload.get("session_id"),
                        context=payload.get("context") if isinstance(payload.get("context"), dict) else None,
                        revision_store=runtime.get_revision_store(),
                        source_links_db=runtime.SOURCE_LINKS_DB,
                        evolution_loader=runtime.get_institution_evolution_payload,
                        sandbox_evolution_loader=runtime.build_sandbox_institution_evolution_payload,
                    )
                    self._send_json(200, result)
                except RevisionAgentError as exc:
                    self._send_json(exc.status, {"error": str(exc), "code": exc.code, "retryable": exc.status >= 500})
                except Exception as exc:
                    self._send_json(500, {"error": f"校订代理会话执行失败：{exc}", "code": "agent_failed", "retryable": True})
                return
            if path == "/api/agent/revision/session/respond":
                fetch_site = self.headers.get("Sec-Fetch-Site", "").lower()
                origin = self.headers.get("Origin", "")
                host = self.headers.get("Host", "")
                if fetch_site == "cross-site" or (origin and urlparse(origin).netloc != host):
                    self._send_json(403, {"error": "不允许跨站确认校订操作", "code": "forbidden", "retryable": False})
                    return
                content_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
                if content_type != "application/json":
                    self._send_json(415, {"error": "请求必须使用 application/json", "code": "invalid_content_type", "retryable": False})
                    return
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                except ValueError:
                    length = 0
                if length <= 0 or length > 262144:
                    self._send_json(413 if length > 262144 else 400, {"error": "确认请求体不合法", "code": "invalid_request", "retryable": False})
                    return
                try:
                    payload = json.loads(self.rfile.read(length).decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError):
                    self._send_json(400, {"error": "确认请求体不是有效 JSON", "code": "invalid_request", "retryable": False})
                    return
                runtime.get_agent_memory_store()
                want_stream = bool(payload.get("stream")) or "text/event-stream" in (self.headers.get("Accept") or "").lower()
                if want_stream:
                    self._stream_agent_sse(
                        lambda emit_ev: respond_session_write(
                            session_id=str(payload.get("session_id") or ""),
                            call_id=str(payload.get("call_id") or ""),
                            decision=str(payload.get("decision") or ""),
                            entries_db=runtime.ENTRIES_DB,
                            dict_db=runtime.DICT_DB,
                            dict_table=runtime.DICT_TABLE,
                            revision_store=runtime.get_revision_store(),
                            source_links_db=runtime.SOURCE_LINKS_DB,
                            evolution_loader=runtime.get_institution_evolution_payload,
                            sandbox_evolution_loader=runtime.build_sandbox_institution_evolution_payload,
                            edited_proposal=payload.get("edited_proposal") if isinstance(payload.get("edited_proposal"), dict) else None,
                            cancel_reason=str(payload.get("cancel_reason") or ""),
                            continue_loop=payload.get("continue_loop", True) is not False,
                            on_event=emit_ev,
                        )
                    )
                    return
                try:
                    self._revision_call(
                        lambda: respond_session_write(
                            session_id=str(payload.get("session_id") or ""),
                            call_id=str(payload.get("call_id") or ""),
                            decision=str(payload.get("decision") or ""),
                            entries_db=runtime.ENTRIES_DB,
                            dict_db=runtime.DICT_DB,
                            dict_table=runtime.DICT_TABLE,
                            revision_store=runtime.get_revision_store(),
                            source_links_db=runtime.SOURCE_LINKS_DB,
                            evolution_loader=runtime.get_institution_evolution_payload,
                            sandbox_evolution_loader=runtime.build_sandbox_institution_evolution_payload,
                            edited_proposal=payload.get("edited_proposal") if isinstance(payload.get("edited_proposal"), dict) else None,
                            cancel_reason=str(payload.get("cancel_reason") or ""),
                            continue_loop=payload.get("continue_loop", True) is not False,
                        )
                    )
                except RevisionAgentError as exc:
                    self._send_json(exc.status, {"error": str(exc), "code": exc.code, "retryable": exc.status >= 500})
                return
            if path == "/api/agent/revision/memories":
                try:
                    payload = self._read_json()
                    store = runtime.get_agent_memory_store()
                    if payload.get("id") is not None and "enabled" in payload:
                        item = store.toggle_memory(int(payload["id"]), bool(payload["enabled"]))
                        if item is None:
                            self._send_json(404, {"error": "记忆条目不存在", "code": "NOT_FOUND"})
                            return
                        self._send_json(200, {"ok": True, "memory": item, "memories": store.list_memories()})
                    else:
                        item = store.add_memory(
                            str(payload.get("content") or ""),
                            category=str(payload.get("category") or "curation_rule"),
                            source="user",
                        )
                        self._send_json(200, {"ok": True, "memory": item, "memories": store.list_memories()})
                except (RevisionError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc), "code": "INVALID_MEMORY"})
                return
            if path == "/api/agent/revision/adjudications/delete":
                origin = self.headers.get("Origin", "")
                if self.headers.get("Sec-Fetch-Site", "").lower() == "cross-site" or (origin and urlparse(origin).netloc != self.headers.get("Host", "")):
                    self._send_json(403, {"error": "不允许跨站操作检核裁决", "code": "forbidden", "retryable": False})
                    return
                try:
                    payload = self._read_json()
                    issue_id = str(payload.get("issue_id") or "").strip()
                    if not issue_id:
                        self._send_json(400, {"error": "issue_id 不能为空", "code": "INVALID_ADJUDICATION"})
                        return
                    store = runtime.get_agent_memory_store()
                    deleted = store.delete_adjudication(issue_id)
                    self._send_json(200, {"ok": True, "deleted": deleted, "adjudications": store.list_adjudications()})
                except (RevisionError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc), "code": "INVALID_ADJUDICATION"})
                return
            if path == "/api/agent/revision/run":
                fetch_site = self.headers.get("Sec-Fetch-Site", "").lower()
                origin = self.headers.get("Origin", "")
                host = self.headers.get("Host", "")
                if fetch_site == "cross-site" or (origin and urlparse(origin).netloc != host):
                    self._send_json(403, {"error": "不允许跨站调用数据校订代理", "code": "forbidden", "retryable": False})
                    return
                content_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
                if content_type != "application/json":
                    self._send_json(415, {"error": "请求必须使用 application/json", "code": "invalid_content_type", "retryable": False})
                    return
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                except ValueError:
                    length = 0
                if length <= 0 or length > 65536:
                    self._send_json(413 if length > 65536 else 400, {"error": "校订代理请求体不合法", "code": "invalid_request", "retryable": False})
                    return
                try:
                    payload = json.loads(self.rfile.read(length).decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError):
                    self._send_json(400, {"error": "校订代理请求体不是有效 JSON", "code": "invalid_request", "retryable": False})
                    return
                try:
                    result = run_revision_agent(
                        goal=payload.get("goal", ""),
                        entries_db=runtime.ENTRIES_DB,
                        dict_db=runtime.DICT_DB,
                        dict_table=runtime.DICT_TABLE,
                        context=payload.get("context") if isinstance(payload.get("context"), dict) else None,
                        feedback=payload.get("feedback", ""),
                        prior_proposals=payload.get("prior_proposals") if isinstance(payload.get("prior_proposals"), list) else None,
                        max_steps=payload.get("max_steps", 8),
                        revision_store=runtime.get_revision_store(),
                        evolution_loader=runtime.get_institution_evolution_payload,
                        sandbox_evolution_loader=runtime.build_sandbox_institution_evolution_payload,
                    )
                    self._send_json(200, result)
                except RevisionAgentError as exc:
                    self._send_json(exc.status, {"error": str(exc), "code": exc.code, "retryable": exc.status >= 500})
                except Exception as exc:
                    self._send_json(500, {"error": f"校订代理执行失败：{exc}", "code": "agent_failed", "retryable": True})
                return
            if path in {"/api/agent/revision/execute", "/api/agent/revision/apply"}:
                fetch_site = self.headers.get("Sec-Fetch-Site", "").lower()
                origin = self.headers.get("Origin", "")
                host = self.headers.get("Host", "")
                if fetch_site == "cross-site" or (origin and urlparse(origin).netloc != host):
                    self._send_json(403, {"error": "不允许跨站执行修订工具", "code": "forbidden", "retryable": False})
                    return
                content_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
                if content_type != "application/json":
                    self._send_json(415, {"error": "请求必须使用 application/json", "code": "invalid_content_type", "retryable": False})
                    return
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                except ValueError:
                    length = 0
                if length <= 0 or length > 262144:
                    self._send_json(413 if length > 262144 else 400, {"error": "执行提案请求体不合法", "code": "invalid_request", "retryable": False})
                    return
                try:
                    payload = json.loads(self.rfile.read(length).decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError):
                    self._send_json(400, {"error": "执行提案请求体不是有效 JSON", "code": "invalid_request", "retryable": False})
                    return
                try:
                    self._revision_call(
                        lambda: execute_approved_proposals(
                            runtime.get_revision_store(),
                            toolbox=AgentToolbox(
                                runtime.ENTRIES_DB, runtime.DICT_DB, revision_store=runtime.get_revision_store(),
                                evolution_loader=runtime.get_institution_evolution_payload,
                                sandbox_evolution_loader=runtime.build_sandbox_institution_evolution_payload,
                                memory_store=runtime.get_agent_memory_store(),
                            ),
                            proposals=payload.get("proposals") or [],
                            goal=payload.get("goal", ""),
                            label=payload.get("label", ""),
                        )
                    )
                except RevisionAgentError as exc:
                    self._send_json(exc.status, {"error": str(exc), "code": exc.code, "retryable": False})
                return
            if path == "/api/query-plan":
                fetch_site = self.headers.get("Sec-Fetch-Site", "").lower()
                origin = self.headers.get("Origin", "")
                host = self.headers.get("Host", "")
                if fetch_site == "cross-site" or (origin and urlparse(origin).netloc != host):
                    self._send_json(403, {
                        "error": "不允许跨站调用动态查询编译",
                        "code": "forbidden",
                        "retryable": False,
                    })
                    return
                if not runtime.allow_evidence_request(self.client_address[0], self.headers.get("Cookie", "")):
                    self._send_json(429, {
                        "error": "查询解析请求过于频繁，请稍后重试",
                        "code": "busy",
                        "retryable": True,
                    })
                    return
                content_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
                if content_type != "application/json":
                    self._send_json(415, {
                        "error": "请求必须使用 application/json",
                        "code": "invalid_content_type",
                        "retryable": False,
                    })
                    return
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                except ValueError:
                    length = 0
                if length <= 0 or length > 8192:
                    self._send_json(413 if length > 8192 else 400, {
                        "error": "查询编译请求体不合法",
                        "code": "invalid_request",
                        "retryable": False,
                    })
                    return
                try:
                    payload = json.loads(self.rfile.read(length).decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError):
                    self._send_json(400, {
                        "error": "查询编译请求体不是有效 JSON",
                        "code": "invalid_request",
                        "retryable": False,
                    })
                    return
                try:
                    self._send_json(200, runtime.plan_dynamic_query(payload))
                except QueryPlannerError as exc:
                    self._send_json(exc.status, exc.payload())
                except Exception:  # noqa: BLE001
                    import traceback
                    traceback.print_exc()
                    self._send_json(500, {
                        "error": "动态查询编译暂时不可用",
                        "code": "service_unavailable",
                        "retryable": True,
                    })
                return
            if path in {"/api/evidence-review", "/api/timeline-evidence-review"}:
                timeline_review = path == "/api/timeline-evidence-review"
                target_field = "timeline_event_id" if timeline_review else "timepoint_id"
                review_service = runtime.get_timeline_evidence_review_service if timeline_review else runtime.get_evidence_review_service
                fetch_site = self.headers.get("Sec-Fetch-Site", "").lower()
                origin = self.headers.get("Origin", "")
                host = self.headers.get("Host", "")
                if fetch_site == "cross-site" or (origin and urlparse(origin).netloc != host):
                    self._send_json(403, {
                        "error": "不允许跨站调用引文核验",
                        "code": "forbidden",
                        "retryable": False,
                    })
                    return
                if not runtime.allow_evidence_request(self.client_address[0], self.headers.get("Cookie", "")):
                    self._send_json(429, {
                        "error": "引文核验请求过于频繁，请稍后重试",
                        "code": "busy",
                        "retryable": True,
                    })
                    return
                content_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
                if content_type != "application/json":
                    self._send_json(415, {
                        "error": "请求必须使用 application/json",
                        "code": "invalid_content_type",
                        "retryable": False,
                    })
                    return
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                except ValueError:
                    length = 0
                if length <= 0 or length > 8192:
                    self._send_json(413 if length > 8192 else 400, {
                        "error": "引文核验请求体不合法",
                        "code": "invalid_request",
                        "retryable": False,
                    })
                    return
                try:
                    payload = json.loads(self.rfile.read(length).decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError):
                    self._send_json(400, {
                        "error": "引文核验请求体不合法",
                        "code": "invalid_request",
                        "retryable": False,
                    })
                    return
                required_keys = {target_field, "citation_row_id"}
                allowed_keys = required_keys | ({"fields"} if timeline_review else set())
                if (not isinstance(payload, dict) or not required_keys.issubset(payload)
                        or not set(payload).issubset(allowed_keys)):
                    self._send_json(400, {
                        "error": "引文核验请求字段不合法",
                        "code": "invalid_request",
                        "retryable": False,
                    })
                    return
                # fields 是界面上的当前值（可能含未提交修订）：只允许覆盖被核验字段，
                # 引文、词条原文与对象名称仍由服务端从库里读。
                overrides = payload.get("fields") if timeline_review else None
                if overrides is not None and not isinstance(overrides, dict):
                    self._send_json(400, {
                        "error": "字段当前值格式不合法",
                        "code": "invalid_request",
                        "retryable": False,
                    })
                    return
                timepoint_id = payload.get(target_field)
                citation_row_id = payload.get("citation_row_id")
                if (
                    isinstance(timepoint_id, bool) or not isinstance(timepoint_id, int)
                    or isinstance(citation_row_id, bool) or not isinstance(citation_row_id, int)
                    or timepoint_id <= 0 or citation_row_id <= 0
                ):
                    self._send_json(400, {
                        "error": "时间点或引文标识不合法",
                        "code": "invalid_request",
                        "retryable": False,
                    })
                    return
                self._evidence_call(lambda: review_service().review(
                    timepoint_id, citation_row_id, overrides
                ))
                return
            payload_cache = None

            def body():
                nonlocal payload_cache
                if payload_cache is None:
                    payload_cache = self._read_json()
                return payload_cache

            routes = {
                "/api/revisions/draft/operations": lambda: runtime.get_revision_store().add_group(body()),
                "/api/revisions/draft/undo": lambda: runtime.get_revision_store().undo(),
                "/api/revisions/draft/redo": lambda: runtime.get_revision_store().redo(),
                "/api/revisions/draft/discard": lambda: runtime.get_revision_store().discard(),
                "/api/revisions/commit": lambda: runtime.get_revision_store().commit(body().get("summary", ""), origin="manual"),
                "/api/revisions/restore-preview": lambda: runtime.get_revision_store().restore_preview(
                    body().get("target_hash", "")
                ),
                "/api/revisions/restore": lambda: runtime.get_revision_store().restore(
                    body().get("target_hash", ""), body().get("summary")
                ),
                "/api/revisions/normalize-time": lambda: runtime._normalized_time_payload(
                    str(body().get("time", ""))
                ),
            }
            callback = routes.get(path)
            if callback is None:
                self._send_json(404, {"error": "接口不存在", "code": "NOT_FOUND"})
                return
            self._revision_call(callback)

        def do_DELETE(self):
            """处理删除指定 HEAD 提交记录、定点移除单组修订草稿或删除代理会话/记忆的 DELETE 请求。"""
            path = urlparse(self.path).path
            agent_sess_del = re.fullmatch(r"/api/agent/revision/sessions/([A-Za-z0-9_-]{4,64})", path)
            if agent_sess_del:
                origin = self.headers.get("Origin", "")
                if self.headers.get("Sec-Fetch-Site", "").lower() == "cross-site" or (origin and urlparse(origin).netloc != self.headers.get("Host", "")):
                    self._send_json(403, {"error": "不允许跨站删除代理会话", "code": "forbidden", "retryable": False})
                    return
                runtime.get_agent_memory_store()
                try:
                    deleted = DEFAULT_SESSION_STORE.delete(agent_sess_del.group(1))
                except RevisionAgentError as exc:
                    self._send_json(exc.status, {"error": str(exc), "code": exc.code, "retryable": False})
                    return
                self._send_json(200, {"ok": True, "deleted": deleted})
                return
            agent_mem_del = re.fullmatch(r"/api/agent/revision/memories/([0-9]+)", path)
            if agent_mem_del:
                store = runtime.get_agent_memory_store()
                deleted = store.delete_memory(int(agent_mem_del.group(1)))
                self._send_json(200, {"ok": True, "deleted": deleted, "memories": store.list_memories()})
                return
            commit_match = re.fullmatch(r"/api/revisions/commits/([0-9a-f]{64})", path)
            if commit_match:
                self._revision_call(lambda: runtime.get_revision_store().delete_commit(commit_match.group(1)))
                return
            match = re.fullmatch(r"/api/revisions/draft/operations/([A-Za-z0-9:_-]+)", path)
            if not match:
                self._send_json(404, {"error": "接口不存在", "code": "NOT_FOUND"})
                return
            self._revision_call(lambda: runtime.get_revision_store().remove_group(match.group(1)))

    return Handler


class BoundedThreadingHTTPServer(ThreadingHTTPServer):
    """在创建处理线程前执行有界准入，避免慢请求无限堆积线程。"""

    daemon_threads = True

    def __init__(self, *args, max_workers=32, **kwargs):
        """初始化带最大并发工作线程信号量限制的多线程 HTTP 服务器。

        Args:
            *args: 透传给 `ThreadingHTTPServer` 的位置参数。
            max_workers: 最大并发处理线程数（默认 32）。
            **kwargs: 透传给 `ThreadingHTTPServer` 的关键字参数。
        """
        super().__init__(*args, **kwargs)
        self._worker_slots = threading.BoundedSemaphore(max_workers)

    def process_request(self, request, client_address):
        """在派生请求线程前尝试获取工作槽位；超时繁忙时直接返回 503 JSON 响应并关闭套接字。

        Args:
            request: 客户端连接套接字。
            client_address: 客户端地址元组。
        """
        if not self._worker_slots.acquire(timeout=0.25):
            body = json.dumps({
                "error": "服务正忙，请稍后重试",
                "code": "busy",
                "retryable": True,
            }, ensure_ascii=False).encode("utf-8")
            response = (
                b"HTTP/1.1 503 Service Unavailable\r\n"
                b"Content-Type: application/json; charset=utf-8\r\n"
                b"Cache-Control: no-store\r\n"
                + f"Content-Length: {len(body)}\r\n".encode("ascii")
                + b"Connection: close\r\n\r\n"
                + body
            )
            try:
                request.sendall(response)
            finally:
                self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self._worker_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        """在工作线程中执行请求处理，并在结束时确保释放并发信号量槽位。

        Args:
            request: 客户端连接套接字。
            client_address: 客户端地址元组。
        """
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._worker_slots.release()
