"""Stage-agnostic TaskRunner: checkpointing, fingerprinting, audit logs, bounded tool/retry loop."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
import threading
import time
from typing import Any, Callable

from extraction_agent.v5.core.models import dump_json, save_json

from .dict_ref import DictionaryIndex
from .llm import parse_json_object

PROMPTS_DIR = Path(__file__).resolve().parents[1] / "prompts"


def load_prompt(name: str) -> str:
    """Load a prompt template from extraction_agent/v5/prompts/."""
    path = PROMPTS_DIR / name
    if not path.exists():
        raise FileNotFoundError(f"未找到提示词文件：{path}")
    return path.read_text(encoding="utf-8").strip()


def compute_v5_code_fingerprint() -> str:
    """Hash all V5 Python modules and prompt templates for deterministic cache invalidation."""
    root = Path(__file__).resolve().parents[1]
    digest = sha256()
    for path in sorted(list(root.rglob("*.py")) + list(root.rglob("*.txt"))):
        if "__pycache__" in path.parts or "tests" in path.parts:
            continue
        digest.update(str(path.relative_to(root)).encode("utf-8"))
        digest.update(b"\0")
        digest.update(path.read_bytes())
        digest.update(b"\0")
    return digest.hexdigest()


class TaskRunner:
    """Executes isolated LLM tasks with per-task resume, bounded retries, and full round logs.

    Intentionally contains ZERO business rules and knows ZERO stage names.
    """

    def __init__(
        self,
        work_dir: Path,
        llm_factory: Callable[[], Any],
        dict_index: DictionaryIndex,
        *,
        manifest: dict[str, Any] | None = None,
        max_workers: int = 6,
    ):
        self.work_dir = Path(work_dir)
        self.tasks_dir = self.work_dir / "tasks"
        self.logs_dir = self.work_dir / "logs"
        self.tasks_dir.mkdir(parents=True, exist_ok=True)
        self.logs_dir.mkdir(parents=True, exist_ok=True)
        self.llm_factory = llm_factory
        self.dict_index = dict_index
        self.max_workers = max(1, int(max_workers))
        self._llm_semaphore = threading.Semaphore(self.max_workers)
        self.common_protocol = load_prompt("common.txt")

        if manifest is not None:
            marker = self.work_dir / "manifest.json"
            if marker.exists():
                existing = json.loads(marker.read_text(encoding="utf-8"))
                if existing != manifest:
                    raise ValueError(
                        f"工作目录 {self.work_dir} 的代码、提示词或输入指纹已变化，请改用新的输出目录"
                    )
            else:
                save_json(marker, manifest, indent=2)

    def _task_cache_path(self, task_id: str) -> Path:
        safe = task_id.replace("/", "_")
        return self.tasks_dir / f"{safe}.json"

    def run_task(
        self,
        task_id: str,
        instruction: str,
        data: dict[str, Any],
        *,
        validator: Callable[[dict[str, Any]], Any],
        max_rounds: int = 6,
        allow_tools: bool = True,
    ) -> dict[str, Any]:
        """Run or resume one isolated task. Returns {'result': ..., 'meta': {...}}."""
        cache_path = self._task_cache_path(task_id)
        if cache_path.exists():
            return json.loads(cache_path.read_text(encoding="utf-8"))

        started = time.monotonic()
        client = self.llm_factory()
        tool_history: list[dict[str, Any]] = []
        feedback = ""
        rounds = 0
        task_log_dir = self.logs_dir / task_id.replace("/", "_")
        task_log_dir.mkdir(parents=True, exist_ok=True)

        while rounds < max_rounds:
            rounds += 1
            parts = [instruction, "", self.common_protocol]
            if not allow_tools:
                parts.append("本任务无需查词，请直接提交最终 JSON 对象。")
            parts.append("【本轮输入】\n" + dump_json(data))
            if tool_history:
                parts.append("【已查辞典结果】\n" + dump_json(tool_history))
            if feedback:
                parts.append("【上一轮校验退回，请修正后重新提交完整 JSON】\n" + feedback)
            prompt = "\n\n".join(parts)

            with self._llm_semaphore:
                raw_reply = client.chat(prompt)
            round_record: dict[str, Any] = {
                "round": rounds,
                "prompt_chars": len(prompt),
                "raw_reply": raw_reply,
            }

            try:
                parsed = parse_json_object(raw_reply)
            except ValueError as err:
                feedback = f"格式错误：{err}"
                round_record["status"] = "parse_error"
                round_record["error"] = str(err)
                save_json(task_log_dir / f"round_{rounds:02d}.json", round_record, indent=2)
                continue

            if allow_tools and set(parsed.keys()) == {"search"}:
                query = str(parsed["search"])
                hits = self.dict_index.search(query)
                tool_history.append({"tool": "search", "query": query, "result": hits})
                feedback = ""
                round_record["status"] = "tool_search"
                round_record["query"] = query
                round_record["hits"] = len(hits)
                save_json(task_log_dir / f"round_{rounds:02d}.json", round_record, indent=2)
                continue

            if allow_tools and set(parsed.keys()) == {"read"}:
                target_id = parsed["read"]
                doc = self.dict_index.read(target_id)
                tool_history.append({"tool": "read", "id": target_id, "result": doc})
                feedback = ""
                round_record["status"] = "tool_read"
                round_record["target_id"] = target_id
                save_json(task_log_dir / f"round_{rounds:02d}.json", round_record, indent=2)
                continue

            try:
                validated = validator(parsed)
            except (ValueError, KeyError, TypeError) as err:
                feedback = str(err)
                round_record["status"] = "validation_error"
                round_record["error"] = feedback
                save_json(task_log_dir / f"round_{rounds:02d}.json", round_record, indent=2)
                continue

            round_record["status"] = "ok"
            save_json(task_log_dir / f"round_{rounds:02d}.json", round_record, indent=2)
            record = {
                "result": validated,
                "meta": {
                    "task_id": task_id,
                    "rounds": rounds,
                    "lookups": len(tool_history),
                    "seconds": round(time.monotonic() - started, 3),
                },
            }
            save_json(cache_path, record)
            print(
                f"[v5] {task_id} ok rounds={rounds} lookups={len(tool_history)} "
                f"seconds={record['meta']['seconds']}",
                flush=True,
            )
            return record

        raise RuntimeError(f"任务 {task_id} 在 {max_rounds} 轮内未通过校验：{feedback}")

    def run_parallel(self, items: list[Any], fn: Callable[[Any], Any]) -> list[Any]:
        """Execute fn across items using bounded ThreadPoolExecutor."""
        if not items:
            return []
        if self.max_workers <= 1 or len(items) == 1:
            return [fn(item) for item in items]
        with ThreadPoolExecutor(max_workers=min(self.max_workers, len(items))) as pool:
            return list(pool.map(fn, items))
