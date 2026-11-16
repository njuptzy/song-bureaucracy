"""Character-level quotation alignment with offsets into untouched source text."""
from __future__ import annotations

from functools import lru_cache
import re
import unicodedata

try:
    from opencc import OpenCC
except ImportError as exc:
    raise ImportError("Install required dependency: opencc-python-reimplemented") from exc

_CONVERTER = OpenCC("t2s")
MAX_QUERY = 400
MAX_PASSAGE = 1500
_ELLIPSIS = re.compile(r"…+|\.{3,}|⋯+")


@lru_cache(maxsize=16384)
def _convert(character: str) -> str:
    """对单个字符执行繁转简归一化（特判异体字“戸”→“户”），避免词组级误转。

    Args:
        character: 单个待转换字符。

    Returns:
        单字繁转简后的字符串。
    """
    return _CONVERTER.convert("户" if character == "戸" else character)


def normalize(text: str) -> tuple[str, list[int]]:
    """对文本执行 NFKC 兼容分解、单字繁转简并仅保留字母数字与汉字，同时记录每个归一化字符对应的原文字符偏移。

    刻意不使用词组级 OpenCC 转换，兼容分解产生的多字符会映射到同一原文下标。

    Args:
        text: 原始古籍或辞典文本。

    Returns:
        二元组 `(normalized_text, source_offsets)`，分别为归一化字符串与对应的原文字符起始下标列表。
    """
    output, offsets = [], []
    index = 0
    while index < len(text):
        end = index + 1
        while end < len(text) and unicodedata.combining(text[end]):
            end += 1
        for character in unicodedata.normalize("NFKC", text[index:end]):
            for converted in _convert(character):
                if converted.isalnum():
                    output.append(converted)
                    offsets.append(index)
        index = end
    return "".join(output), offsets


def _span(text: str, offsets: list[int], start: int, end: int) -> dict:
    """将归一化序列上的半开区间 `[start, end)` 映射回包含组合附加符号的原文字符起止区间。

    Args:
        text: 原始未归一化文本。
        offsets: `normalize` 返回的原文下标映射列表。
        start: 归一化序列起始下标。
        end: 归一化序列结束下标（不含）。

    Returns:
        含原文 `'start'` 与 `'end'` 下标的区间字典。
    """
    last = offsets[end - 1] + 1
    while last < len(text) and unicodedata.combining(text[last]):
        last += 1
    return {"start": offsets[start], "end": last}


def _align(query: str, target: str) -> dict:
    """执行单位代价半全局 Levenshtein 对齐：完整消费查询串，目标古籍段落首尾允许免费跳过。

    Args:
        query: 归一化后的辞典引文字符串。
        target: 归一化后的古籍候选段落字符串。

    Returns:
        包含匹配起止位置、匹配字数、替换／插入／删除编辑计数及是否精确匹配的字典。
    """
    found = target.find(query)
    if found >= 0:
        return dict(start=found, end=found + len(query), matches=len(query),
                    substitutions=0, insertions=0, deletions=0, exact=True)
    previous = [0] * (len(target) + 1)
    trace = [bytearray(len(target) + 1)]
    for i, qchar in enumerate(query, 1):
        current = [i] + [0] * len(target)
        row = bytearray(len(target) + 1)
        row[0] = 1
        for j, tchar in enumerate(target, 1):
            costs = (previous[j - 1] + (qchar != tchar),
                     previous[j] + 1, current[j - 1] + 1)
            direction = min(range(3), key=costs.__getitem__)
            current[j] = costs[direction]
            row[j] = direction
        trace.append(row)
        previous = current
    # Prefer a consumed target over an equally costly all-deletion alignment.
    end = min(range(len(target) + 1), key=lambda j: (previous[j], j == 0, j))
    i, j = len(query), end
    matches = substitutions = insertions = deletions = 0
    while i:
        direction = trace[i][j]
        if direction == 0:
            matches += query[i - 1] == target[j - 1]
            substitutions += query[i - 1] != target[j - 1]
            i, j = i - 1, j - 1
        elif direction == 1:
            deletions += 1
            i -= 1
        else:
            insertions += 1
            j -= 1
    return dict(start=j, end=end, matches=matches, substitutions=substitutions,
                insertions=insertions, deletions=deletions, exact=False)


def _align_fragments(fragments: list[str], target: str) -> list[dict]:
    """对含显式省略号拆分的多个引文片段执行有序链式半全局对齐（仅在省略号边界处允许免费跳过古籍中间文字）。

    Args:
        fragments: 按顺序排列的非空归一化引文片段列表。
        target: 归一化后的古籍候选段落字符串。

    Returns:
        各引文片段在目标段落上的对齐结果字典列表。
    """
    query = "".join(fragments)
    owners, boundaries = [], set()
    for owner, fragment in enumerate(fragments):
        owners.extend([owner] * len(fragment))
        boundaries.add(len(owners))
    boundaries.discard(len(query))
    previous = [0] * (len(target) + 1)
    trace = [bytearray(len(target) + 1)]
    for i, character in enumerate(query, 1):
        current = [i] + [0] * len(target)
        row = bytearray(len(target) + 1)
        row[0] = 1
        for j, other in enumerate(target, 1):
            costs = (previous[j - 1] + (character != other),
                     previous[j] + 1, current[j - 1] + (i not in boundaries))
            direction = min(range(3), key=costs.__getitem__)
            current[j], row[j] = costs[direction], direction
        trace.append(row)
        previous = current
    j = min(range(len(target) + 1), key=lambda k: (previous[k], k == 0, k))
    i = len(query)
    results = [dict(start=len(target), end=0, matches=0, substitutions=0,
                    insertions=0, deletions=0, exact=False) for _ in fragments]
    while i:
        direction = trace[i][j]
        item = results[owners[i - 1]]
        if direction == 0:
            item["matches"] += query[i - 1] == target[j - 1]
            item["substitutions"] += query[i - 1] != target[j - 1]
            item["start"] = min(item["start"], j - 1)
            item["end"] = max(item["end"], j)
            i, j = i - 1, j - 1
        elif direction == 1:
            item["deletions"] += 1
            i -= 1
        else:
            if i not in boundaries:
                item["insertions"] += 1
                item["start"] = min(item["start"], j - 1)
                item["end"] = max(item["end"], j)
            j -= 1
    for item, fragment in zip(results, fragments):
        item["exact"] = item["matches"] == len(fragment) and not item["insertions"]
    return results


def align_quote(quote: str, passage: str) -> dict:
    """将辞典引文（支持省略号分段）与古籍段落做字符级对齐，返回覆盖率、一致率、启发式得分及原文字符跨度。

    超出最大长度限制的输入会显式标记警告并返回空跨度，绝不静默截断。

    Args:
        quote: 辞典中的原始引文文本。
        passage: 古籍候选段落原始文本。

    Returns:
        JSON 兼容的对齐证据字典（含 `coverage`、`identity`、`score`、`spans`、`query_spans`、`edits`、`warnings`）。
    """
    query, _ = normalize(quote)
    target, target_offsets = normalize(passage)
    result = dict(method="semiglobal", coverage=0.0, identity=0.0, score=0.0,
                  spans=[], query_spans=[], edits={"substitutions": 0,
                  "insertions": 0, "deletions": 0}, warnings=[])
    if not query:
        result["warnings"].append("empty_query")
        return result
    if len(query) > MAX_QUERY or len(target) > MAX_PASSAGE:
        result["warnings"].append("length_limit_exceeded")
        return result
    if len(query) < 8:
        result["warnings"].append("short_query_requires_review")
    if not target:
        result["warnings"].append("empty_passage")
        result["edits"]["deletions"] = len(query)
        return result

    fragments = []
    start = 0
    for separator in list(_ELLIPSIS.finditer(quote)) + [None]:
        end = separator.start() if separator else len(quote)
        fragment, offsets = normalize(quote[start:end])
        if fragment:
            fragments.append((fragment, [p + start for p in offsets]))
        if separator:
            start = separator.end()
    fragmented = len(fragments) > 1
    if fragmented:
        result["method"] = "fragment_chain"
        result["warnings"].append("fragment_chain_requires_review")
    matches = 0
    alignments = (_align_fragments([f[0] for f in fragments], target) if fragmented
                  else [_align(fragments[0][0], target)])
    for (fragment, offsets), alignment in zip(fragments, alignments):
        begin, end = alignment["start"], alignment["end"]
        matches += alignment["matches"]
        for edit in result["edits"]:
            result["edits"][edit] += alignment[edit]
        if alignment["matches"] and end > begin:
            result["spans"].append(_span(passage, target_offsets, begin, end))
            result["query_spans"].append(_span(quote, offsets, 0, len(fragment)))
        if alignment["exact"]:
            if target.find(fragment) != begin or target.find(fragment, begin + 1) >= 0:
                result["warnings"].append("repeated_phrase_requires_review")
            if not fragmented:
                result["method"] = "exact"
    result["coverage"] = matches / len(query)
    columns = matches + sum(result["edits"].values())
    result["identity"] = matches / columns if columns else 0.0
    result["score"] = result["coverage"] * result["identity"]
    result["warnings"] = list(dict.fromkeys(result["warnings"]))
    return result
