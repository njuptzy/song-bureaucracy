"""Read-only, on-demand institutional evolution exports using the shared JS adapter."""
from collections import OrderedDict
import gzip
import hashlib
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
    """机构沿革子图数据生成与读取过程中的结构化服务异常。"""
    def __init__(self, message, *, status=503, code="evolution_unavailable", retryable=False):
        """初始化机构沿革异常并记录 HTTP 状态码、错误标识与可重试属性。

        Args:
            message: 中文错误描述。
            status: HTTP 状态码（默认 503）。
            code: 机器可读错误代码（默认 `'evolution_unavailable'`）。
            retryable: 是否允许客户端自动重试（默认 False）。
        """
        super().__init__(message)
        self.status = status
        self.code = code
        self.retryable = retryable


class InstitutionEvolutionService:
    """机构沿革图数据生成与多级缓存服务：追踪数据指纹与本地 JS 依赖图时间戳，协调 Node 构建脚本并提供内存／磁盘／Gzip 缓存。"""
    def __init__(self, *, script, entries_db, fingerprint, core_payload, entity_details,
                 max_entries=64, max_bytes=256 * 1024 * 1024, timeout=90, node=None, cache_dir=None):
        """初始化机构沿革服务及其并发合并条件变量、工作信号量、内存 LRU 与磁盘缓存目录。

        Args:
            script: `build_institution_evolution.mjs` 生成脚本路径。
            entries_db: 返回当前有效结果库路径的无参回调。
            fingerprint: 返回当前业务数据指纹的无参回调。
            core_payload: 返回核心可视化 JSON（字节串或字典）的无参回调。
            entity_details: 按实体 ID 加载或批量加载辞典详情的回调。
            max_entries: 内存缓存最大机构条数（默认 64）。
            max_bytes: 内存缓存最大总字节数（默认 256 MiB）。
            timeout: Node 子进程超时秒数（默认 90）。
            node: 可选指定 Node 可执行文件路径。
            cache_dir: 可选磁盘持久化缓存目录路径。
        """
        self.script = Path(script)
        self.entries_db = entries_db
        self.fingerprint = fingerprint
        self.core_payload = core_payload
        self.entity_details = entity_details
        self.max_entries = max_entries
        self.max_bytes = max_bytes
        self.timeout = timeout
        self.node = node
        self.cache_dir = Path(cache_dir) if cache_dir is not None else None
        self._cache = OrderedDict()
        self._gzip_cache = {}
        self._bytes = 0
        self._pending = set()
        self._condition = threading.Condition()
        self._workers = threading.BoundedSemaphore(2)
        self._code_lock = threading.Lock()
        self._module_imports = {}
        self._core_index_lock = threading.Lock()
        self._core_index = None

    def _source_version(self):
        # Follow the adapter's local module imports, not directories containing
        # databases, reports, test files, or node_modules. Reparse only changed
        # modules; ordinary cache hits require just a stat per dependency.
        """结合当前数据指纹与导出脚本本地相对导入图的 `stat` 元数据计算缓存版本键（仅在文件变更时重扫导入语句）。

        Returns:
            由数据指纹与依赖模块元数据元组组成的不可变版本键。
        """
        local_import = re.compile(r"(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)([\"'])(\.[^\"']+)\1")
        with self._code_lock:
            # The Node adapter also runs the shared Python atomic/V3 evidence readers.
            extra_helpers = [
                Path(__file__).with_name(name).resolve()
                for name in ("evolution_atomic.py", "v3_evolution_evidence.py", "v3_schema.py")
                if Path(__file__).with_name(name).is_file()
            ]
            pending, versions = [self.script.resolve(), *extra_helpers], {}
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

    def _disk_cache_path(self, key):
        """根据版本与机构缓存键计算磁盘 JSON 缓存文件路径。

        Args:
            key: `(source_version, entity_id)` 缓存键元组。

        Returns:
            磁盘缓存文件 `Path`；未启用磁盘缓存时返回 None。
        """
        if self.cache_dir is None:
            return None
        digest = hashlib.sha256(repr(key).encode("utf-8")).hexdigest()
        return self.cache_dir / f"{digest}.json"

    def _store_memory_cache(self, version, key, body):
        # Clear stale generations without touching any database or static export.
        """清理过期数据版本的内存与 Gzip 缓存条目，并将新生成的响应字节串写入有界 LRU 内存缓存。

        Args:
            version: 当前最新源码与数据版本键。
            key: `(version, entity_id)` 缓存键。
            body: UTF-8 编码的沿革响应 JSON 字节串。
        """
        for old_key in list(self._cache):
            if old_key[0] != version:
                self._bytes -= len(self._cache.pop(old_key))
                self._gzip_cache.pop(old_key, None)
        if self.max_entries > 0 and len(body) <= self.max_bytes:
            self._cache[key] = body
            self._bytes += len(body)
            while len(self._cache) > self.max_entries or self._bytes > self.max_bytes:
                evicted_key, evicted = self._cache.popitem(last=False)
                self._bytes -= len(evicted)
                self._gzip_cache.pop(evicted_key, None)

    def _read_disk_cache(self, key):
        """尝试从磁盘缓存读取指定版本键对应的沿革 JSON 字节串并刷新文件访问时间。

        Args:
            key: `(version, entity_id)` 缓存键。

        Returns:
            命中时返回 UTF-8 JSON 字节串，未命中或读取失败返回 None。
        """
        cache_path = self._disk_cache_path(key)
        if cache_path is None or not cache_path.is_file():
            return None
        try:
            body = cache_path.read_bytes()
            os.utime(cache_path, None)
            return body
        except OSError:
            return None

    def _write_disk_cache(self, key, body):
        """以线程隔离临时文件原子替换方式将沿革 JSON 字节串写入磁盘缓存，并按修改时间淘汰超限旧文件。

        Args:
            key: `(version, entity_id)` 缓存键。
            body: 待写入的 UTF-8 JSON 字节串。
        """
        cache_path = self._disk_cache_path(key)
        if cache_path is None or len(body) > self.max_bytes:
            return
        try:
            self.cache_dir.mkdir(parents=True, exist_ok=True)
            tmp_path = self.cache_dir / f".{cache_path.name}.{threading.get_ident()}.tmp"
            tmp_path.write_bytes(body)
            os.replace(tmp_path, cache_path)
            files = sorted(self.cache_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
            for stale in files[max(self.max_entries * 2, 16):]:
                stale.unlink(missing_ok=True)
        except OSError:
            pass

    def get(self, entity_id):
        """获取指定机构的完整沿革图数据包字节串（支持同键并发合并、磁盘缓存回填与构建期间底层数据变更自动重算）。

        Args:
            entity_id: 目标机构实体正整数 ID。

        Returns:
            包含沿革图结构、辞典原文包与阶段证据包的 UTF-8 JSON 字节串。
        """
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
                cached = self._read_disk_cache(key)
                if cached is not None and self._source_version() == version:
                    with self._condition:
                        self._store_memory_cache(version, key, cached)
                    return cached
                with self._workers:
                    body = self._build(entity_id)
                if self._source_version() != version:
                    raise InstitutionEvolutionError("生成期间数据或适配代码已更新，请重新加载沿革图", status=409,
                                                    code="source_changed", retryable=True)
                self._write_disk_cache(key, body)
                with self._condition:
                    self._store_memory_cache(version, key, body)
                return body
            finally:
                with self._condition:
                    self._pending.discard(key)
                    self._condition.notify_all()

    def get_encoded(self, entity_id, accept_encoding=""):
        """获取指定机构的沿革图响应体，并在客户端支持 `gzip` 时返回缓存的 Gzip 压缩字节串。

        Args:
            entity_id: 目标机构实体正整数 ID。
            accept_encoding: HTTP 请求头中的 `Accept-Encoding` 字符串。

        Returns:
            二元组 `(payload_bytes, content_encoding)`，未压缩时 `content_encoding` 为 None。
        """
        body = self.get(entity_id)
        if len(body) < 1024 or "gzip" not in (accept_encoding or "").lower():
            return body, None
        version = self._source_version()
        key = (version, entity_id)
        with self._condition:
            if key in self._cache and self._cache[key] is body and key in self._gzip_cache:
                return self._gzip_cache[key], "gzip"
        compressed = gzip.compress(body, compresslevel=1)
        with self._condition:
            if key in self._cache and self._cache[key] is body:
                self._gzip_cache[key] = compressed
        return compressed, "gzip"

    @staticmethod
    def _decode(payload):
        """将字符串或字节串形式的 JSON 负载解码为 Python 对象，已是对象则原样返回。

        Args:
            payload: JSON 字节串、字符串或已解码对象。

        Returns:
            解码后的 Python 字典或列表。
        """
        return json.loads(payload) if isinstance(payload, (str, bytes, bytearray)) else payload

    def _resolve_core_bytes_and_types(self):
        """解析核心数据集原始字节串，并按字节串身份缓存 `entity_id -> type` 映射以避免每次生成重复反序列化整包。

        Returns:
            二元组 `(core_bytes, entity_types)`，分别为核心 JSON 字节串与实体类型字典。
        """
        raw_core = self.core_payload()
        if isinstance(raw_core, (bytes, bytearray)):
            core_bytes = bytes(raw_core)
            with self._core_index_lock:
                if self._core_index is None or self._core_index[0] != core_bytes:
                    decoded = json.loads(core_bytes)
                    types = {item["id"]: item.get("type") for item in decoded.get("entities", [])}
                    self._core_index = (core_bytes, types)
                return core_bytes, self._core_index[1]
        core = self._decode(raw_core)
        types = {item["id"]: item.get("type") for item in core.get("entities", [])}
        return json.dumps(core, ensure_ascii=False).encode("utf-8"), types

    def _build(self, entity_id):
        """调用 `build_institution_evolution.mjs` 为指定机构生成沿革子图数据，批量挂载关联实体的辞典词条并构建阶段证据包。

        Args:
            entity_id: 目标机构实体正整数 ID。

        Returns:
            二元组 `(json_bytes, source_evidence_sha256)`。
        """
        core_bytes, entity_types = self._resolve_core_bytes_and_types()
        if entity_id not in entity_types:
            raise InstitutionEvolutionError(f"实体不存在：{entity_id}", status=404, code="entity_not_found")
        if entity_types[entity_id] != "机构":
            raise InstitutionEvolutionError("沿革图入口需要机构，请从官职所属机构进入", status=400, code="institution_required")
        node = self.node or os.environ.get("SONG_EVOLUTION_NODE") or shutil.which("node")
        if not node or not self.script.is_file():
            raise InstitutionEvolutionError("沿革数据生成程序不可用", code="generator_unavailable")
        with tempfile.TemporaryDirectory(prefix="song-institution-evolution-") as folder:
            core_path = Path(folder) / "core.json"
            output_path = Path(folder) / "data.json"
            core_path.write_bytes(core_bytes)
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
        """从实体详情响应中提取机构自身词条与引用关联词条（严格保持 `own` 归属区分，不把外部关联词条冒充机构自身正文）。

        Args:
            org: 导出数据中的机构对象字典。
            details: `entity_details` 返回的实体详情字典。

        Returns:
            去重且附带溯源列表的辞典词条字典列表。
        """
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
