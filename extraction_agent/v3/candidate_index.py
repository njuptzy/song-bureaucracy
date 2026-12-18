"""Read-only retrieval over admitted Stage 2 declarations, not an identity rule."""

from collections import defaultdict

from . import entity_admission as admission
from .scoped_identity import name, _as_dicts


class CandidateIndex:
    def __init__(self, original, current):
        self._lookup = defaultdict(list)
        self._texts = []
        self._cache = {}
        admitted = admission.prepare_entity_admission(current, {})
        kinds = defaultdict(set)
        for bundle in current:
            for _, row in _as_dicts(bundle["compiled"].get("entities")):
                if row.get("type") in ("机构", "官职"):
                    kinds[name(row.get("title"))].add(row["type"])

        for src, dst, valid in zip(original, current, admitted.bundles, strict=True):
            if src["entry"] != dst["entry"]:
                raise ValueError("检索索引的原始词条与消歧词条不一致")
            entry = src["entry"]
            eid, text = entry["entry_id"], entry["full_text"]
            head = name(entry.get("title"))
            compiled = valid["compiled"]
            declarations = {(name(r["title"]), r["type"], r["quote"])
                            for r in compiled["entities"]}
            originals = dict(_as_dicts(src["compiled"].get("entities")))
            local = {}
            for i, row in _as_dicts(dst["compiled"].get("entities")):
                title, kind, quote = name(row.get("title")), row.get("type"), row.get("quote")
                if (not isinstance(kind, str) or not isinstance(quote, str) or len(quote.strip()) < 4 or quote not in text
                        or kinds[title] != {kind} or (title, kind, quote) not in declarations):
                    continue
                old = name(originals.get(i, {}).get("title"))
                hit = (title, kind, eid, quote)
                local[title] = hit
                self._lookup[title].append(("headword" if title == head else "title", hit))
                if old and old != title:
                    self._lookup[old].append(("original", hit))
                if head in (title, old):
                    self._texts.append((text, hit))

            for fact in admission._facts(compiled, text):
                fields, relation, error = admission._layout(fact)
                if error or not fact.quote or fact.quote not in text or len(fact.quote) < 4:
                    continue
                if fact.kind == "EntityAliases":
                    title = name(fact.data["entity"])
                    if title in local:
                        self._lookup[name(fact.data["alias"])].append(
                            ("alias", (*local[title][:3], fact.quote)))
                elif relation and len(fields) == 2:
                    for key, peer in (fields, fields[::-1]):
                        for value in admission._values(fact.data, key):
                            title = name(value)
                            if title in local:
                                for other in admission._values(fact.data, peer):
                                    self._lookup[name(other)].append(
                                        ("relation", (*local[title][:3], fact.quote)))

    def search(self, term: str, kind: str, *, limit=6) -> list[dict]:
        """Return lexical leads with their own verbatim sources, never merge them."""
        term = name(term)
        if not term or kind not in admission.ENTITY_TYPES or limit <= 0:
            return []
        key = term, kind, limit
        if key not in self._cache:
            found = {}

            def add(via, hit):
                title, declared, eid, quote = hit
                if declared == kind and title not in found and len(found) < limit:
                    found[title] = dict(title=title, type=kind, entry_id=eid, quotation=quote, via=via)

            exact = self._lookup.get(term, ())
            for source in ("headword", "title", "original", "alias", "relation"):
                for via, hit in exact:
                    if via == source:
                        add(via, hit)
            if len(found) < limit:
                for text, hits in self._lookup.items():
                    if term != text and term in text:
                        for via, hit in hits:
                            if via != "relation":
                                add("name_contains", hit)
                    if len(found) >= limit:
                        break
            if len(found) < limit:
                for text, hit in self._texts:
                    start = text.find(term)
                    if start >= 0:
                        excerpt = text[max(0, start - 48):start + len(term) + 48]
                        add("text", (*hit[:3], excerpt))
                    if len(found) >= limit:
                        break
            self._cache[key] = tuple(found.values())
        return [row.copy() for row in self._cache[key]]
