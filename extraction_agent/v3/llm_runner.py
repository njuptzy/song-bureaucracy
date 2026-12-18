#!/usr/bin/env python3
"""线程安全、带精确 Token/耗时计量与落盘缓存的 OpenAI 兼容 LLM 调用器。

特点：
1. 密钥仅从本地 `.env` 或环境变量读取，绝不打印或写入缓存。
2. V3 使用独立的缓存目录，按服务、模型、温度、种子和消息内容区分请求。
"""

from __future__ import annotations

import hashlib
import http.client
import json
import os
import random
import re
import socket
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import certifi

REPO_ROOT = Path(__file__).resolve().parents[2]
CACHE_ROOT = REPO_ROOT / "output" / "v3" / "cache"


def _load_env() -> dict[str, str]:
    env: dict[str, str] = {}
    for path in (REPO_ROOT / "extraction_agent" / ".env", REPO_ROOT / ".env"):
        if not path.exists():
            continue
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env.setdefault(k.strip(), v.strip().strip('"').strip("'"))
    for k, v in os.environ.items():
        env[k] = v
    return env


def resolve_provider(provider: str) -> dict[str, Any]:
    """Return endpoint url, model name, api_key, and extra request kwargs."""
    env = _load_env()
    if provider == "deepseek":
        return {
            "provider": "deepseek",
            "url": env.get("DEEPSEEK_BASE_URL", "https://api.deepseek.com/chat/completions"),
            "model": env.get("DEEPSEEK_MODEL", "deepseek-chat"),
            "api_key": env.get("DEEPSEEK_API_KEY", ""),
            "extra_body": {"response_format": {"type": "json_object"}},
            "max_tokens": 8192,
            # DeepSeek official pricing reference (USD / 1M tokens, cache miss / hit / output)
            "price_in_per_1m": 0.28,
            "price_cache_hit_per_1m": 0.028,
            "price_out_per_1m": 0.42,
        }
    if provider == "gpt6sol":
        return {
            "provider": "gpt6sol",
            "url": env.get("SUB2API_URL") or "https://sub2api.zywingspan.com/v1/chat/completions",
            "connect_ip": env.get("SUB2API_CONNECT_IP", "").strip(),
            "model": "gpt-6-sol",
            "api_key": env.get("SUB2API_API_KEY", ""),
            "extra_body": {"reasoning_effort": "none"},
            "max_tokens": 16384,
            "price_in_per_1m": 1.25,
            "price_cache_hit_per_1m": 0.125,
            "price_out_per_1m": 5.00,
        }
    if provider == "sub2api":
        return {
            "provider": "sub2api",
            "url": env.get("SUB2API_URL") or "https://sub2api.zywingspan.com/v1/chat/completions",
            "connect_ip": env.get("SUB2API_CONNECT_IP", "").strip(),
            "model": "gpt-5.6-sol",
            "api_key": env.get("SUB2API_API_KEY", ""),
            "extra_body": {"reasoning_effort": "none"},
            "max_tokens": 16384,
            "price_in_per_1m": 1.25,
            "price_cache_hit_per_1m": 0.125,
            "price_out_per_1m": 5.00,
        }
    if provider == "luna":
        effort = (env.get("SUB2API_LUNA_EFFORT") or "none").strip()
        return {
            "provider": "luna",
            "url": env.get("SUB2API_URL") or "https://sub2api.zywingspan.com/v1/chat/completions",
            "connect_ip": env.get("SUB2API_CONNECT_IP", "").strip(),
            "model": "gpt-5.6-luna",
            "api_key": env.get("SUB2API_API_KEY", ""),
            "extra_body": {
                "reasoning_effort": effort,
                "response_format": {"type": "json_object"},
            },
            "max_tokens": 16384,
            "price_in_per_1m": 1.25,
            "price_cache_hit_per_1m": 0.125,
            "price_out_per_1m": 5.00,
        }
    raise ValueError(f"Unsupported provider: {provider}")


@dataclass
class UsageMeter:
    provider: str
    model: str
    prompt_tokens: int = 0
    completion_tokens: int = 0
    cached_tokens: int = 0
    api_calls: int = 0
    cache_hits: int = 0
    retries: int = 0
    llm_latency_sec: float = 0.0
    wall_sec: float = 0.0
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def record(
        self,
        *,
        prompt_tokens: int,
        completion_tokens: int,
        cached_tokens: int,
        latency_sec: float,
        from_cache: bool,
        retries: int = 0,
    ) -> None:
        with self._lock:
            self.prompt_tokens += int(prompt_tokens or 0)
            self.completion_tokens += int(completion_tokens or 0)
            self.cached_tokens += int(cached_tokens or 0)
            self.api_calls += 1
            if from_cache:
                self.cache_hits += 1
            self.retries += retries
            self.llm_latency_sec += float(latency_sec or 0.0)

    def to_dict(self, *, num_entries: int = 25, full_scale_entries: int = 4936) -> dict[str, Any]:
        cfg = resolve_provider(self.provider)
        uncached_in = max(0, self.prompt_tokens - self.cached_tokens)
        est_usd = (
            uncached_in / 1e6 * cfg["price_in_per_1m"]
            + self.cached_tokens / 1e6 * cfg["price_cache_hit_per_1m"]
            + self.completion_tokens / 1e6 * cfg["price_out_per_1m"]
        )
        scale = full_scale_entries / max(1, num_entries)
        return {
            "provider": self.provider,
            "model": self.model,
            "api_calls": self.api_calls,
            "cache_hits": self.cache_hits,
            "retries": self.retries,
            "prompt_tokens": self.prompt_tokens,
            "cached_tokens": self.cached_tokens,
            "completion_tokens": self.completion_tokens,
            "total_tokens": self.prompt_tokens + self.completion_tokens,
            "llm_latency_sum_sec": round(self.llm_latency_sec, 2),
            "wall_sec": round(self.wall_sec, 2),
            "est_benchmark_usd": round(est_usd, 4),
            "est_full_4936_usd": round(est_usd * scale, 2),
            "est_full_4936_tokens_m": round((self.prompt_tokens + self.completion_tokens) * scale / 1e6, 2),
        }


def extract_json_object(raw: str) -> dict[str, Any]:
    """Parse JSON object from model output, tolerating markdown code fences, leading text, or trailing commas."""
    text = (raw or "").strip()
    if not text:
        raise ValueError("Empty LLM response")
    # Strip markdown fences
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)\s*```", text)
    if fence:
        text = fence.group(1).strip()

    def _try_load(candidate: str) -> dict[str, Any] | None:
        for attempt_str in (candidate, re.sub(r",\s*([}\]])", r"\1", candidate)):
            try:
                obj = json.loads(attempt_str)
                if isinstance(obj, dict):
                    return obj
            except json.JSONDecodeError:
                continue
        return None

    if (loaded := _try_load(text)) is not None:
        return loaded
    # Fallback: outermost { ... }
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        if (loaded := _try_load(text[start : end + 1])) is not None:
            return loaded
        # Raise original JSONDecodeError for retry diagnostics
        obj = json.loads(text[start : end + 1])
        if isinstance(obj, dict):
            return obj
    raise ValueError(f"Could not parse JSON object from output: {text[:240]!r}")


def _parse_reply(content: str, tag: str) -> dict:
    """V1.3 may receive adjacent independent read calls. Never salvage a partial batch."""
    if not tag.startswith("v1_3_agent_"):
        return extract_json_object(content)
    rest = content.strip()
    if not rest:
        raise ValueError("Empty LLM response")
    fence = re.fullmatch(r"```(?:json)?\s*([\s\S]*?)\s*```", rest)
    if fence:
        rest = fence.group(1).strip()
    decoder = json.JSONDecoder()
    calls = []
    while rest and len(calls) < 8:
        obj, end = decoder.raw_decode(rest)
        rest = rest[end:].lstrip()
        if not calls and not rest and isinstance(obj, dict):
            return obj
        if (not isinstance(obj, dict) or set(obj) != {"tool", "args"}
                or obj["tool"] not in ("read_entry", "search_dictionary", "search_graph",
                                       "get_entity", "get_event", "citations")
                or not isinstance(obj["args"], dict)):
            raise ValueError("连续 JSON 仅支持完整只读请求")
        calls.append(obj)
    if rest or len(calls) < 2:
        raise ValueError("无效只读批次")
    return {"tools": calls}


def _open_with_route(
    req: urllib.request.Request,
    *,
    url: str,
    ssl_ctx: ssl.SSLContext,
    connect_ip: str = "",
    timeout: int = 120,
):
    """支持可选直连 IP（如 bigdata IPv6 路由），保持完整 TLS 主机名校验。"""
    if not connect_ip:
        return urllib.request.urlopen(req, timeout=timeout, context=ssl_ctx)
    expected_host = urllib.parse.urlsplit(url).hostname
    if urllib.parse.urlsplit(req.full_url).hostname != expected_host:
        raise ValueError("direct route hostname mismatch")

    class DirectHTTPSConnection(http.client.HTTPSConnection):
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

    class DirectHTTPSHandler(urllib.request.HTTPSHandler):
        def https_open(self, request):
            return self.do_open(DirectHTTPSConnection, request, context=ssl_ctx)

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), DirectHTTPSHandler())
    return opener.open(req, timeout=timeout)


class LLMRunner:
    def __init__(
        self,
        provider: str = "deepseek",
        *,
        temperature: float = 0.0,
        run_seed: str = "s0",
        use_cache: bool = True,
        timeout: int = 120,
    ) -> None:
        self.cfg = resolve_provider(provider)
        if not self.cfg["api_key"]:
            raise RuntimeError(f"API key missing for provider={provider}")
        self.provider = provider
        self.model = self.cfg["model"]
        self.temperature = temperature
        self.run_seed = run_seed
        self.use_cache = use_cache
        self.timeout = timeout
        self.non_stream = False
        self.ssl_ctx = ssl.create_default_context(cafile=certifi.where())
        self.meter = UsageMeter(provider=provider, model=self.model)
        self.cache_dir = CACHE_ROOT / f"{provider}_{self.model.replace('/', '_')}"
        self.cache_dir.mkdir(parents=True, exist_ok=True)

    def _cache_path(self, tag: str, messages: list[dict[str, str]]) -> Path:
        key_payload = json.dumps(
            {
                "provider": self.provider,
                "model": self.model,
                "temperature": self.temperature,
                "run_seed": self.run_seed,
                "messages": messages,
            },
            ensure_ascii=False,
            sort_keys=True,
        )
        digest = hashlib.sha256(key_payload.encode("utf-8")).hexdigest()[:24]
        safe_tag = re.sub(r"[^A-Za-z0-9_\-\u4e00-\u9fff]+", "_", tag)[:48]
        return self.cache_dir / f"{safe_tag}_{digest}.json"

    def call_json(
        self,
        messages: list[dict[str, str]],
        *,
        tag: str = "call",
        max_tokens: int | None = None,
        attempts: int = 7,
    ) -> dict[str, Any]:
        cpath = self._cache_path(tag, messages)
        if self.use_cache and cpath.exists():
            cached = json.loads(cpath.read_text(encoding="utf-8"))
            self.meter.record(
                prompt_tokens=cached.get("prompt_tokens", 0),
                completion_tokens=cached.get("completion_tokens", 0),
                cached_tokens=cached.get("cached_tokens", 0),
                latency_sec=cached.get("latency_sec", 0.0),
                from_cache=True,
            )
            return cached["parsed"]

        started = time.monotonic()
        last_err: Exception | None = None
        cur_messages = list(messages)
        cur_temp = self.temperature
        connect_ip = str(self.cfg.get("connect_ip") or "").strip()
        for attempt in range(attempts):
            extra_body = dict(self.cfg["extra_body"])
            if attempt >= 2 and extra_body.get("reasoning_effort") == "none":
                extra_body["reasoning_effort"] = "low"
            use_stream = not self.non_stream and (self.provider != "luna" or attempt == 0)
            payload: dict[str, Any] = {
                "model": self.model,
                "messages": cur_messages,
                "temperature": cur_temp,
                "max_tokens": max_tokens or self.cfg["max_tokens"],
                **({"stream": True, "stream_options": {"include_usage": True}} if use_stream else {}),
                **extra_body,
            }
            body_bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            t0 = time.time()
            req = urllib.request.Request(
                self.cfg["url"],
                data=body_bytes,
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {self.cfg['api_key']}",
                    "User-Agent": "Mozilla/5.0 song-bureaucracy-v3/1.0",
                },
                method="POST",
            )
            try:
                chunks: list[str] = []
                non_sse_lines: list[str] = []
                usage: dict[str, Any] = {}
                finish_reason: str | None = None
                with _open_with_route(
                    req,
                    url=self.cfg["url"],
                    ssl_ctx=self.ssl_ctx,
                    connect_ip=connect_ip,
                    timeout=self.timeout,
                ) as resp:
                    for raw_line in resp:
                        line = raw_line.decode("utf-8", errors="ignore").strip()
                        if not line:
                            continue
                        if not line.startswith("data:"):
                            non_sse_lines.append(line)
                            continue
                        data_str = line[5:].strip()
                        if data_str == "[DONE]":
                            break
                        ev = json.loads(data_str)
                        if ev.get("usage"):
                            usage = ev["usage"]
                        choices = ev.get("choices") or []
                        if choices:
                            delta = choices[0].get("delta") or choices[0].get("message") or {}
                            if delta.get("content"):
                                chunks.append(delta["content"])
                            if choices[0].get("finish_reason"):
                                finish_reason = choices[0]["finish_reason"]
                if not chunks and non_sse_lines:
                    full_obj = json.loads("\n".join(non_sse_lines))
                    if full_obj.get("usage"):
                        usage = full_obj["usage"]
                    c0 = (full_obj.get("choices") or [{}])[0]
                    finish_reason = c0.get("finish_reason")
                    msg_content = (c0.get("message") or {}).get("content") or ""
                    if msg_content:
                        chunks.append(msg_content)
                dt = time.time() - t0
                content = "".join(chunks)
                if finish_reason == "length":
                    cur_messages = list(messages) + [
                        {
                            "role": "user",
                            "content": "注意：上次输出超长被截断。请务必输出紧凑无缩进的完整合法 JSON，缩短非核心摘要，只保留关键沿革/隶属/主官与核心职掌。",
                        }
                    ]
                    cur_temp = max(self.temperature, 0.15)
                    raise ValueError(f"Output truncated (finish_reason=length, chars={len(content or '')})")
                try:
                    parsed = _parse_reply(content, tag)
                except (json.JSONDecodeError, ValueError) as parse_exc:
                    if str(parse_exc) != "Empty LLM response":
                        cur_messages = list(messages) + [
                            {
                                "role": "user",
                                "content": (
                                    f"注意：上次输出未能解析为合法 JSON（错误：{str(parse_exc)[:120]}）。"
                                    "常见原因是字符串内出现未转义英文双引号、非法反斜杠或尾随逗号。"
                                    "请严格输出唯一且完整的合法 JSON 对象（JSON 字符串内若有英文双引号须转义，中文引文保留原文全角引号，切勿改写引文文字），不要输出额外解释。"
                                ),
                            }
                        ]
                        cur_temp = max(self.temperature, 0.2)
                    raise parse_exc
                pt = int(usage.get("prompt_tokens") or 0)
                ct = int(usage.get("completion_tokens") or 0)
                if pt == 0 and ct == 0:
                    # Fallback char-based estimate only if proxy omitted stream usage
                    pt = sum(len(m.get("content", "")) for m in cur_messages) // 2
                    ct = len(content) // 2
                cached_tok = int(
                    usage.get("prompt_cache_hit_tokens")
                    or (usage.get("prompt_tokens_details") or {}).get("cached_tokens")
                    or 0
                )
                self.meter.record(
                    prompt_tokens=pt,
                    completion_tokens=ct,
                    cached_tokens=cached_tok,
                    latency_sec=dt,
                    from_cache=False,
                    retries=attempt,
                )
                if self.use_cache:
                    cpath.write_text(
                        json.dumps(
                            {
                                "tag": tag,
                                "model": self.model,
                                "temperature": self.temperature,
                                "run_seed": self.run_seed,
                                "prompt_tokens": pt,
                                "completion_tokens": ct,
                                "cached_tokens": cached_tok,
                                "latency_sec": round(dt, 3),
                                "elapsed_sec": round(time.monotonic() - started, 3),
                                "attempts": attempt + 1,
                                "stream": use_stream,
                                "parsed": parsed,
                            },
                            ensure_ascii=False,
                            indent=2,
                        ),
                        encoding="utf-8",
                    )
                return parsed
            except Exception as exc:
                last_err = exc
                if attempt + 1 >= attempts:
                    break
                wait = min(30.0, 2.5 * (1.8 ** attempt)) + random.uniform(0.5, 2.5)
                if (isinstance(exc, urllib.error.HTTPError) and exc.code == 429) or str(exc) == "Empty LLM response":
                    ra = exc.headers.get("Retry-After") if isinstance(exc, urllib.error.HTTPError) and exc.headers else None
                    if ra and ra.isdigit():
                        wait = max(wait, float(ra) + 1.0)
                    else:
                        wait = max(wait, min(45.0, 5.0 * (attempt + 1)))
                time.sleep(wait)
        raise RuntimeError(f"LLM call failed after {attempts} attempts (tag={tag}): {last_err}")
