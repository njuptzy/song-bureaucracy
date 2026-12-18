"""V1.2: parallel read-only extraction with ordered delivery and per-entry recovery."""
from __future__ import annotations

from collections import deque
from concurrent.futures import ThreadPoolExecutor
from copy import copy
import hashlib
from itertools import islice
import json
from pathlib import Path

from extraction_agent.v3 import pipeline_v3 as stage


def _digest(value):
    data = json.dumps(value, sort_keys=True, ensure_ascii=False).encode()
    return hashlib.sha256(data).hexdigest()


def _read_one(entry, by_title, runner, cfg, cache_dir):
    prepared = stage._prepare_stage1(entry, by_title, cfg, runner)
    _, meta = prepared
    eid, fingerprint = int(entry["entry_id"]), meta["input_sha256"]
    target = cache_dir / f"{eid}-{fingerprint}.json"
    if target.exists():
        try:
            saved = json.loads(target.read_bytes())
            bundle = saved["bundle"]
            if saved["sha256"] == _digest(bundle):
                stage.validate_stage1_bundles([bundle], [entry], expected_fingerprints={eid: fingerprint})
                return bundle
        except (KeyError, ValueError, TypeError, OverflowError):
            # Truncated or malformed checkpoint. Only this entry needs recovery.
            pass

    bundle = stage._extract_one(entry, by_title, cfg, runner, prepared=prepared)
    stage.validate_stage1_bundles([bundle], [entry], expected_fingerprints={eid: fingerprint})
    stage._write_stage1_silver(target, [{"bundle": bundle, "sha256": _digest(bundle)}])
    return bundle


def read_ordered(entries, by_title, runner, cache_dir: Path, *, workers=4):
    """Yield complete bundles in input order. Close this iterator if the writer aborts."""
    if type(workers) is not int or workers < 1:
        raise ValueError("workers must be a positive integer")
    ids = {int(entry["entry_id"]) for entry in entries}
    if len(ids) != len(entries):
        raise ValueError("Duplicate entry_ids")
    cfg = stage.V3Config(max_workers=workers, provider=runner.provider,
                         temperature=runner.temperature, run_seed=runner.run_seed)
    # Keep the shared usage meter but isolate the V1.2 requests from the V3 cache.
    options = getattr(runner, "cfg", {})
    profile = _digest({k: options.get(k) for k in ("url", "extra_body", "max_tokens")})
    cache_dir = Path(cache_dir) / profile
    cache_dir.mkdir(parents=True, exist_ok=True)
    if isinstance(runner, stage.LLMRunner):
        runner = copy(runner)
        runner.cache_dir = cache_dir / "requests"
        runner.cache_dir.mkdir(exist_ok=True)

    it = iter(entries)
    pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="v1_2_reader")
    pending = deque()
    try:
        def submit(entry):
            pending.append(pool.submit(_read_one, entry, by_title, runner, cfg, cache_dir))

        for entry in islice(it, workers):
            submit(entry)
        while pending:
            bundle = pending.popleft().result()
            # Refill before yielding so the next read can overlap the serial commit.
            following = next(it, None)
            if following is not None:
                submit(following)
            yield bundle
    finally:
        pool.shutdown(wait=True, cancel_futures=True)
