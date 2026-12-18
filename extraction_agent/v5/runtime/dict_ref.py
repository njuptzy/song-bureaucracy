"""Read-only dictionary reference index with structured alias & multi-channel candidate recall."""

from __future__ import annotations

from collections import defaultdict
from contextlib import closing
import json
from pathlib import Path
import re
import sqlite3
from typing import Any

VARIANT_CHAR_MAP = str.maketrans({
    "閤": "阁",
    "𬮤": "阁",
    "账": "帐",
    "句": "勾",
    "牙": "衙",
    "（": "(",
    "）": ")",
})
PUNCT_RE = re.compile(r'[\s"“”‘’\'「」『』《》()\[\]【】、，。；：！？.,;:!?—\-]+')
PAREN_RE = re.compile(r"\([^()]*\)")
ALIAS_FIELD_KEYS = frozenset({
    "简称",
    "别名",
    "别称",
    "省称",
    "简称与别名",
    "省称与别名",
    "简称与旧称",
    "简称与别称",
})
ALIAS_PREFIX_RE = re.compile(r"^(?:简称|省称|别名|别称|亦称|又称|或称|或习称|习称|俗称|正称|通称)")
NUMBERED_ITEM_RE = re.compile(r"[①②③④⑤⑥⑦⑧⑨⑩]\s*([^。，；：《\n]{1,24})")
PLACEHOLDER_STATUSES = frozenset({"placeholder", "placeholder_after_merge", "alias_only"})


def fold_variant_text(text: str) -> str:
    return (text or "").strip().translate(VARIANT_CHAR_MAP)


def strip_parens(text: str) -> str:
    return PAREN_RE.sub("", fold_variant_text(text)).strip()


def norm_lookup_key(text: str) -> str:
    return PUNCT_RE.sub("", strip_parens(text))


def _extract_alias_terms(fields: dict[str, Any]) -> list[str]:
    """Deterministically parse short-name / alias heads from dictionary structured fields."""
    terms: list[str] = []
    seen: set[str] = set()
    for key, val in (fields or {}).items():
        if key not in ALIAS_FIELD_KEYS or not isinstance(val, str) or not val.strip():
            continue
        raw = val.strip()
        chunks: list[str] = []
        for match in NUMBERED_ITEM_RE.finditer(raw):
            chunks.append(match.group(1))
        if not chunks:
            first = re.split(r"[。；：《\n]", raw)[0].strip()
            if 1 < len(first) <= 28:
                chunks.append(first)
        for chunk in chunks:
            for part in re.split(r"[、，或]", chunk):
                cleaned = ALIAS_PREFIX_RE.sub("", part.strip()).strip('“”"\' ')
                cleaned = re.sub(r"(?:等|之称|之名)$", "", cleaned).strip()
                if 1 < len(cleaned) <= 18:
                    folded = fold_variant_text(cleaned)
                    if folded not in seen:
                        seen.add(folded)
                        terms.append(cleaned)
    return terms


def _catalog_leaf(catalog: str | None) -> str:
    parts = [p.strip() for p in (catalog or "").split("/") if p.strip()]
    if len(parts) >= 2:
        return "/".join(parts[-2:])
    return parts[-1] if parts else ""


def _build_content(entry: dict[str, Any], max_chars: int = 500) -> tuple[str, bool]:
    """Build substantive institutional text (text + core non-alias fields) for Stage 2A judgment."""
    parts: list[str] = []
    text = re.sub(r"\s+", " ", (entry.get("text") or "").strip())
    if text:
        parts.append(text)
    fields = entry.get("fields") or {}
    preferred = ("职源与沿革", "职源", "沿革", "职掌", "职能", "编制", "品位", "官品", "品阶")
    used: set[str] = set()
    for key in preferred:
        val = fields.get(key)
        if isinstance(val, str) and val.strip():
            parts.append(f"[{key}]{re.sub(r'\\s+', ' ', val.strip())}")
            used.add(key)
    for key, val in fields.items():
        if key in used or str(key).startswith("_") or key in ALIAS_FIELD_KEYS:
            continue
        if isinstance(val, str) and val.strip():
            parts.append(f"[{key}]{re.sub(r'\\s+', ' ', val.strip())}")
    full = " ".join(parts).strip()
    if len(full) > max_chars:
        return full[:max_chars] + "…", True
    return full, False


def _build_opening(entry: dict[str, Any], max_chars: int = 120) -> str:
    content, _ = _build_content(entry, max_chars=max_chars)
    return content


def is_anchor_entry(entry: dict[str, Any]) -> bool:
    """Return False for empty placeholder / alias-only stub rows in the dictionary."""
    fields = entry.get("fields") or {}
    if fields.get("_placeholder"):
        return False
    if fields.get("__status__") in PLACEHOLDER_STATUSES:
        return False
    text = (entry.get("text") or "").strip()
    non_meta = any(
        not str(k).startswith("_") and isinstance(v, str) and v.strip()
        for k, v in fields.items()
    )
    return bool(text or non_meta)


class DictionaryIndex:
    """In-memory read-only lookup & multi-channel recall index over dictionary entries."""

    def __init__(self, entries: list[dict[str, Any]]):
        self._entries: list[dict[str, Any]] = list(entries)
        self._by_id: dict[int, dict[str, Any]] = {}
        self._anchor_ids: set[int] = set()
        self._by_title: dict[str, list[dict[str, Any]]] = defaultdict(list)
        self._by_norm_title: dict[str, list[dict[str, Any]]] = defaultdict(list)
        self._by_alias: dict[str, list[dict[str, Any]]] = defaultdict(list)
        self._aliases_by_id: dict[int, list[str]] = {}
        self._opening_by_id: dict[int, str] = {}
        self._content_by_id: dict[int, tuple[str, bool]] = {}
        self._by_catalog: dict[str, list[dict[str, Any]]] = defaultdict(list)

        for entry in self._entries:
            eid = int(entry["id"])
            self._by_id[eid] = entry
            title = str(entry.get("title") or "").strip()
            aliases = _extract_alias_terms(entry.get("fields") or {})
            self._aliases_by_id[eid] = aliases
            self._opening_by_id[eid] = _build_opening(entry)
            self._content_by_id[eid] = _build_content(entry)
            if title:
                self._by_title[title].append(entry)
            if not is_anchor_entry(entry):
                continue
            self._anchor_ids.add(eid)
            nt = norm_lookup_key(title)
            if nt:
                self._by_norm_title[nt].append(entry)
            for alias in aliases:
                na = norm_lookup_key(alias)
                if len(na) >= 2:
                    self._by_alias[na].append(entry)
            cat = str(entry.get("catalog") or "").strip()
            if cat:
                self._by_catalog[cat].append(entry)

    @property
    def entries(self) -> list[dict[str, Any]]:
        return list(self._entries)

    def get(self, entry_id: int) -> dict[str, Any] | None:
        return self._by_id.get(int(entry_id))

    def is_valid_anchor(self, entry_id: int) -> bool:
        try:
            return int(entry_id) in self._anchor_ids
        except (TypeError, ValueError):
            return False

    def is_homonym_title(self, title: str) -> bool:
        nt = norm_lookup_key(title)
        return len(self._by_norm_title.get(nt, ())) > 1

    def catalog_leaf(self, entry_id: int) -> str:
        entry = self._by_id.get(int(entry_id))
        return _catalog_leaf(entry.get("catalog") if entry else "")

    def search(self, fragment: str, *, limit: int = 60) -> list[dict[str, Any]]:
        query = fold_variant_text(fragment)
        q_norm = norm_lookup_key(fragment)
        if not query:
            return []
        hits: list[dict[str, Any]] = []
        seen: set[int] = set()

        def add_hit(entry: dict[str, Any], via: str | None = None) -> None:
            eid = int(entry["id"])
            if eid in seen:
                return
            seen.add(eid)
            item: dict[str, Any] = {
                "id": eid,
                "title": str(entry.get("title") or ""),
                "catalog": _catalog_leaf(entry.get("catalog")),
            }
            if via:
                item["alias"] = via
            hits.append(item)

        # 1. Exact title or alias match first
        for entry in self._by_norm_title.get(q_norm, ()):
            add_hit(entry)
        for entry in self._by_alias.get(q_norm, ()):
            add_hit(entry, via=fragment)
        # 2. Substring match on title
        for entry in self._entries:
            if len(hits) >= limit:
                break
            eid = int(entry["id"])
            if eid not in self._anchor_ids:
                continue
            title = str(entry.get("title") or "")
            if query in fold_variant_text(title):
                add_hit(entry)
        return hits[:limit]

    def read(self, entry_id: int | str) -> dict[str, Any] | str:
        try:
            key = int(entry_id)
        except (TypeError, ValueError):
            return "词条编号格式无效"
        entry = self._by_id.get(key)
        if entry is None:
            return "超出当前辞典范围"
        return {
            "id": int(entry["id"]),
            "title": entry.get("title"),
            "catalog": entry.get("catalog"),
            "page": entry.get("page"),
            "text": entry.get("text"),
            "fields": entry.get("fields") or {},
        }

    def exact_definitions(self, titles: list[str], *, max_chars: int = 360) -> list[dict[str, Any]]:
        """Return compact dictionary previews for exact headword matches (read-only context)."""
        out: list[dict[str, Any]] = []
        seen_ids: set[int] = set()
        for title in dict.fromkeys(t.strip() for t in titles if isinstance(t, str) and t.strip()):
            for entry in self._by_title.get(title, ()):
                eid = int(entry["id"])
                if eid in seen_ids:
                    continue
                seen_ids.add(eid)
                text = (entry.get("text") or "").strip()
                out.append({
                    "id": eid,
                    "title": entry.get("title"),
                    "catalog": _catalog_leaf(entry.get("catalog")),
                    "excerpt": text[:max_chars],
                })
        return out

    def recall_candidates(
        self,
        title: str,
        *,
        parent_titles: list[str] | tuple[str, ...] = (),
        entry_id: int | None = None,
        limit: int = 6,
    ) -> list[dict[str, Any]]:
        """Parent-aware multi-channel recall returning substantive entry contents for verification.

        Channels:
        1. Exact headword match (variant-folded & paren-stripped, plus trailing 部/司);
        2. Dictionary structured alias/short-name match (from 简称/别名/别称/省称);
        3. Direct parent-scoped prefix & leading-'都' match (strictly using true parent_titles);
        4. Immediate-neighborhood (|id - entry_id| <= 8) same-catalog title/opening match;
        5. Suffix/containment fallback ONLY when parent-compatible (or no explicit parent).
        """
        raw = (title or "").strip()
        bare = norm_lookup_key(raw)
        if not bare:
            return []

        src_entry = self._by_id.get(int(entry_id)) if entry_id is not None else None
        src_cat = str(src_entry.get("catalog") or "").strip() if src_entry else ""
        explicit_parents = [norm_lookup_key(p) for p in parent_titles if norm_lookup_key(p)]
        scores: dict[int, tuple[int, str]] = {}

        def record(eid: int, score: int, reason: str) -> None:
            if eid not in self._anchor_ids:
                return
            entry = self._by_id[eid]
            bonus = 4 if src_cat and str(entry.get("catalog") or "").strip() == src_cat else 0
            total = score + bonus
            prev = scores.get(eid)
            if prev is None or total > prev[0]:
                scores[eid] = (total, reason)

        # Channel 1: Exact normalized title match (and trailing 部/司 variant)
        for e in self._by_norm_title.get(bare, ()):
            record(int(e["id"]), 100, "词目匹配")
        if bare[-1] in ("部", "司") and len(bare) >= 3:
            for e in self._by_norm_title.get(bare[:-1], ()):
                record(int(e["id"]), 92, "去后缀词目匹配")
            for e in self._by_alias.get(bare[:-1], ()):
                record(int(e["id"]), 86, "去后缀简称匹配")

        # Channel 2: Dictionary structured alias / short-name match
        for e in self._by_alias.get(bare, ()):
            record(int(e["id"]), 90, "辞典简称/别称匹配")

        # Channel 3: Direct parent-scoped prefix & leading-'都' variants (strictly using true parents)
        composed_queries: list[str] = []
        for pn in explicit_parents:
            if not bare.startswith(pn):
                composed_queries.append(pn + bare)
        if bare.startswith("都") and len(bare) >= 4:
            composed_queries.append(bare[1:])
            for pn in explicit_parents:
                composed_queries.append(pn + bare[1:])
        for cq in dict.fromkeys(composed_queries):
            for e in self._by_norm_title.get(cq, ()):
                record(int(e["id"]), 96, "上级+本名匹配")
            for e in self._by_alias.get(cq, ()):
                record(int(e["id"]), 88, "上级+简称匹配")

        # Channel 4: Immediate-neighborhood (|id - entry_id| <= 8) same-catalog match
        # Catches adjacent officer/sub-agency entries (e.g. 1070 主判官 -> 1071 判三司盐铁勾院公事,
        # 982 左计使 -> 989 三司左计使) without pulling distant total-agency entries across the catalog.
        if src_cat and entry_id is not None and len(bare) >= 2:
            for e in self._by_catalog.get(src_cat, ()):
                eid = int(e["id"])
                dist = abs(eid - int(entry_id))
                if dist > 8:
                    continue
                nt = norm_lookup_key(str(e.get("title") or ""))
                opening = norm_lookup_key(self._opening_by_id.get(eid, ""))
                if bare != nt and bare in nt:
                    record(eid, 88 - dist, "紧邻词条词目匹配")
                elif bare in opening[:60]:
                    record(eid, 86 - dist, "紧邻词条首句匹配")

        # Channel 5: Parent-compatible right-anchored suffix / containment fallback
        # When explicit_parents is set, only accept suffix matches whose title ALSO contains one
        # of the true parents (e.g. parent=三司 allows 三司开拆司; parent=盐铁 does NOT pull 三司开拆司!).
        if len(bare) >= 2:
            for nt, entries in self._by_norm_title.items():
                if nt == bare:
                    continue
                if explicit_parents and not any(pn in nt for pn in explicit_parents):
                    continue
                if nt.endswith(bare) and (len(bare) >= 3 or len(nt) - len(bare) <= 4):
                    delta = len(nt) - len(bare)
                    score = max(58, 80 - delta * 3)
                    for e in entries:
                        record(int(e["id"]), score, "后缀词目匹配")
                elif len(bare) >= 4 and bare in nt:
                    for e in entries:
                        record(int(e["id"]), 60, "包含词目匹配")

        ranked = sorted(scores.items(), key=lambda kv: (-kv[1][0], kv[0]))[:limit]
        out: list[dict[str, Any]] = []
        for eid, (_, reason) in ranked:
            entry = self._by_id[eid]
            content, truncated = self._content_by_id.get(eid, ("", False))
            item: dict[str, Any] = {
                "id": eid,
                "title": str(entry.get("title") or ""),
                "catalog": _catalog_leaf(entry.get("catalog")),
                "content": content,
                "match": reason,
            }
            if truncated:
                item["truncated"] = True
            aliases = self._aliases_by_id.get(eid, [])
            if aliases:
                item["aliases"] = aliases[:4]
            out.append(item)
        return out

    @classmethod
    def load_from_sqlite(
        cls,
        db_path: Path,
        *,
        ids: list[int] | None = None,
    ) -> tuple[list[dict[str, Any]], "DictionaryIndex"]:
        """Load target entries (in requested id order) and full read-only reference index."""
        uri = Path(db_path).resolve().as_uri() + "?mode=ro"
        with closing(sqlite3.connect(uri, uri=True)) as conn:
            conn.row_factory = sqlite3.Row
            all_rows: list[dict[str, Any]] = []
            for row in conn.execute("SELECT id, title, page, catalog, text, fields FROM chapter1t12 ORDER BY id"):
                item = dict(row)
                item["id"] = int(item["id"])
                item["fields"] = json.loads(item["fields"] or "{}")
                all_rows.append(item)
        index = cls(all_rows)
        if ids is None:
            return all_rows, index
        selected: list[dict[str, Any]] = []
        for raw_id in dict.fromkeys(ids):
            eid = int(raw_id)
            if eid not in index._by_id:
                raise KeyError(f"辞典库中未找到词条 {eid}")
            selected.append(index._by_id[eid])
        return selected, index
