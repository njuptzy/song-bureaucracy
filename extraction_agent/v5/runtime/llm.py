"""LLM client factory and strict single-JSON-object response parser."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
from typing import Any, Callable

from dotenv import load_dotenv
from extraction_agent.llm_client import SimpleLLMClient

FENCE_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)```", re.IGNORECASE)


def default_llm_factory(
    *,
    model: str | None = None,
    timeout: int = 240,
    max_retries: int = 3,
) -> Callable[[], SimpleLLMClient]:
    """Create a thread-safe SimpleLLMClient factory reading credentials from env/.env."""
    env_path = Path(__file__).resolve().parents[2] / ".env"
    if env_path.exists():
        load_dotenv(env_path)

    chosen_model = model or os.environ.get("SONG_V5_MODEL") or "gpt-6-sol"

    def _make() -> SimpleLLMClient:
        if os.environ.get("SUB2API_API_KEY"):
            api_key = os.environ["SUB2API_API_KEY"]
            base_url = os.environ.get("SUB2API_URL") or "https://sub2api.zywingspan.com/v1/chat/completions"
        elif os.environ.get("OPENAI_API_KEY"):
            api_key = os.environ["OPENAI_API_KEY"]
            base_url = os.environ.get("OPENAI_BASE_URL") or "https://api.openai.com/v1/chat/completions"
        else:
            raise RuntimeError("未检测到 SUB2API_API_KEY 或 OPENAI_API_KEY 环境变量")
        return SimpleLLMClient(
            model=chosen_model,
            api_key=api_key,
            base_url=base_url,
            timeout=timeout,
            max_retries=max_retries,
        )

    return _make


def parse_json_object(raw: str) -> dict[str, Any]:
    """Extract and parse a single JSON object from an LLM reply, raising ValueError otherwise."""
    if not isinstance(raw, str) or not raw.strip():
        raise ValueError("模型返回为空")
    text = raw.strip()
    fence = FENCE_RE.search(text)
    if fence:
        text = fence.group(1).strip()
    try:
        parsed = json.loads(text)
    except ValueError:
        start = text.find("{")
        end = text.rfind("}")
        if start < 0 or end <= start:
            raise ValueError("回复中未找到完整 JSON 对象")
        parsed = json.loads(text[start : end + 1])
    if not isinstance(parsed, dict):
        raise ValueError("顶层 JSON 必须是对象（dict）")
    return parsed
