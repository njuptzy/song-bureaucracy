"""Read-only, on-demand institutional evolution exports using the shared JS adapter."""
from collections import OrderedDict
import json
import logging
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading


class InstitutionEvolutionError(RuntimeError):
    def __init__(self, message, *, status=503, code="evolution_unavailable", retryable=False):
        super().__init__(message)
        self.status = status
        self.code = code
        self.retryable = retryable


class InstitutionEvolutionService:
    def __init__(self, *, script, entries_db, fingerprint, core_payload, entity_details,
                 max_entries=8, max_bytes=64 * 1024 * 1024, timeout=90, node=None):
        self.script = Path(script)
        self.entries_db = entries_db
        self.fingerprint = fingerprint
        self.core_payload = core_payload
        self.entity_details = entity_details
        self.max_entries = max_entries
        self.max_bytes = max_bytes
        self.timeout = timeout
        self.node = node
        self._cache = OrderedDict()
        self._bytes = 0
        self._pending = set()
        self._condition = threading.Condition()
        self._workers = threading.BoundedSemaphore(2)
        self._code_lock = threading.Lock()
        self._module_imports = {}

    def _source_version(self):
        # Follow the adapter's local module imports, not directories containing
        # databases, reports, test files, or node_modules. Reparse only changed
        # modules; ordinary cache hits require just a stat per dependency.
        local_import = re.compile(r"(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)([\"'])(\.[^\"']+)\1")
        with self._code_lock:
            pending, versions = [self.script.resolve()], {}
            while pending:
                module = pending.pop()
                if module in versions:
                    continue
                try:
                    stat = module.stat()
                    stamp = (stat.st_ino, stat.st_mtime_ns, stat.st_ctime_ns, stat.st_size)
                except FileNotFoundError:
                    stamp = None
                versions[module] = stamp
                previous = self._module_imports.get(module)
                if previous is not None and previous[0] == stamp:
                    imports = previous[1]
                else:
                    imports = []
                    if stamp is not None:
                        for _, name in local_import.findall(module.read_text(encoding="utf-8")):
                            dependency = (module.parent / name.split("?", 1)[0].split("#", 1)[0]).resolve()
                            if dependency.suffix in (".js", ".mjs", ".cjs"):
                                imports.append(dependency)
                    self._module_imports[module] = (stamp, imports)
                pending.extend(imports)
            self._module_imports = {p: self._module_imports[p] for p in versions}
            code = tuple(sorted((str(p), stamp) for p, stamp in versions.items()))
        return self.fingerprint(), code

    def get(self, entity_id):
        if isinstance(entity_id, bool) or not isinstance(entity_id, int) or entity_id <= 0:
            raise InstitutionEvolutionError("机构 ID 必须为正整数", status=400, code="invalid_entity")
        while True:
            version = self._source_version()
            key = (version, entity_id)
            with self._condition:
                if key in self._cache:
                    self._cache.move_to_end(key)
                    return self._cache[key]
                if key in self._pending:
                    self._condition.wait()
                    continue
                self._pending.add(key)
            try:
                with self._workers:
                    body = self._build(entity_id)
                if self._source_version() != version:
                    raise InstitutionEvolutionError("生成期间数据或适配代码已更新，请重新加载沿革图", status=409,
                                                    code="source_changed", retryable=True)
                with self._condition:
                    # Clear stale generations without touching any database or static export.
                    for old_key in list(self._cache):
                        if old_key[0] != version:
                            self._bytes -= len(self._cache.pop(old_key))
                    if len(body) <= self.max_bytes:
                        self._cache[key] = body
                        self._bytes += len(body)
                        while len(self._cache) > self.max_entries or self._bytes > self.max_bytes:
                            _, evicted = self._cache.popitem(last=False)
                            self._bytes -= len(evicted)
                return body
            finally:
                with self._condition:
                    self._pending.discard(key)
                    self._condition.notify_all()

    @staticmethod
    def _decode(payload):
        return json.loads(payload) if isinstance(payload, (str, bytes, bytearray)) else payload

    def _build(self, entity_id):
        core = self._decode(self.core_payload())
        entity = next((item for item in core.get("entities", []) if item["id"] == entity_id), None)
        if entity is None:
            raise InstitutionEvolutionError(f"实体不存在：{entity_id}", status=404, code="entity_not_found")
        if entity.get("type") != "机构":
            raise InstitutionEvolutionError("沿革图入口需要机构，请从官职所属机构进入", status=400, code="institution_required")
        node = self.node or os.environ.get("SONG_EVOLUTION_NODE") or shutil.which("node")
        if not node or not self.script.is_file():
            raise InstitutionEvolutionError("沿革数据生成程序不可用", code="generator_unavailable")
        with tempfile.TemporaryDirectory(prefix="song-institution-evolution-") as folder:
            core_path = Path(folder) / "core.json"
            output_path = Path(folder) / "data.json"
            core_path.write_text(json.dumps(core, ensure_ascii=False), encoding="utf-8")
            args = [str(node), str(self.script), "--root-id", str(entity_id), "--core", str(core_path),
                    "--entries-db", str(self.entries_db()), "--output", str(output_path)]
            try:
                result = subprocess.run(args, cwd=self.script.parent.parent, capture_output=True,
                                        text=True, timeout=self.timeout, check=False)
            except subprocess.TimeoutExpired as exc:
                raise InstitutionEvolutionError("沿革数据生成超时，请稍后重试", status=504,
                                                code="generation_timeout", retryable=True) from exc
            except OSError as exc:
                raise InstitutionEvolutionError("无法启动沿革数据生成程序", code="generator_unavailable") from exc
            if result.returncode or not output_path.is_file():
                logging.getLogger(__name__).error("Institution evolution generation failed for %s (exit %s): %s", entity_id, result.returncode, result.stderr[-2000:])
                raise InstitutionEvolutionError("沿革数据生成失败，请检查数据适配日志", code="generation_failed")
            try:
                data = json.loads(output_path.read_text(encoding="utf-8"))
            except (OSError, ValueError) as exc:
                raise InstitutionEvolutionError("沿革数据输出不完整", code="invalid_output") from exc
        root_ids = data.get("meta", {}).get("case", {}).get("rootIds", [])
        if root_ids != [entity_id]:
            raise InstitutionEvolutionError("沿革数据根机构不匹配", code="invalid_output")
        entries = {}
        for org in data.get("orgs", []):
            details = self._decode(self.entity_details(org["id"]))
            values = self._dictionary_entries(org, details)
            entries.setdefault(org["title"], []).extend(values)
        return json.dumps({"data": data, "entries": entries}, ensure_ascii=False).encode("utf-8")

    @staticmethod
    def _dictionary_entries(org, details):
        """Preserve matched sources as related entries, never as the entity's own text."""
        values, by_key = [], {}

        def append(title, entry, own, provenance=None):
            item = {"title": title, "page": entry.get("page") or "",
                    "text": entry.get("originalText") or entry.get("text") or entry.get("summary") or "",
                    "fields": {section["label"]: section.get("text", "")
                               for section in entry.get("orderedSections", [])}, "own": own}
            key = json.dumps(item, ensure_ascii=False, sort_keys=True)
            if key not in by_key:
                by_key[key] = item
                values.append(item)
            if provenance is not None:
                records = by_key[key].setdefault("provenance", [])
                if provenance not in records:
                    records.append(provenance)

        for title, entry in (details.get("dictionary") or {}).items():
            append(title, entry, title == org["title"])
        for record in (details.get("entityDictionarySources") or {}).get(str(org["id"]), []):
            if record.get("matchStatus") not in ("exact", "title_unique", "composite_titles"):
                continue
            provenance = {key: record.get(key, "") for key in
                          ("sourceEntry", "sourcePage", "decision", "matchStatus")}
            for entry in record.get("entries", []):
                if entry.get("title"):
                    append(entry["title"], entry, False, provenance)
        return values
