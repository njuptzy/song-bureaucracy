#!/usr/bin/env python3
"""《宋代官制辞典》扫描页引文逐句划线定位模块。

优先使用 macOS Apple Vision 本地行/字级 OCR（编译一次原生二进制、按页懒识别并持久化缓存），
在双栏排版的扫描页上精准定位逐字引文的跨行起止坐标；若本机无 Vision 或个别页未命中行级对齐，
则优雅回退至已有 `data/ocr-results/MinerU_*.json` 段落坐标。
"""

from __future__ import annotations

from difflib import SequenceMatcher
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading
from typing import Callable

from dictionary_entries import MANIFEST, page_image_path

OCR_SCHEMA_VERSION = 1

# 用于把全角数字/字母、常见标点及 OCR 形近符号归一（仅用于对齐，绝不修改原文）
_PUNCT_WS_RE = re.compile(
    r"[\s，。、；：！？“”‘’\"'（）()《》〈〉「」『』\[\]【】—…·\-.,;:!?①-⑳⑴-⒇•·]+"
)
_FRAGMENT_SPLIT_RE = re.compile(r"……|…|\.{3}|[。；;\n]")
_MIN_FRAGMENT_LEN = 4

# 仅折叠极少数绝对等价的排版符号（如 〇/○/0 与常见简繁异体，绝不盲目替换专名）
_CHAR_FOLD = str.maketrans({
    "○": "0",
    "〇": "0",
    "０": "0",
    "１": "1",
    "２": "2",
    "３": "3",
    "４": "4",
    "５": "5",
    "６": "6",
    "７": "7",
    "８": "8",
    "９": "9",
    "與": "与",
    "為": "为",
    "於": "于",
    "後": "后",
    "復": "复",
    "禮": "礼",
    "職": "职",
    "監": "监",
    "書": "书",
    "錄": "录",
    "長": "长",
    "編": "编",
    "會": "会",
    "臺": "台",
    "國": "国",
    "學": "学",
    "師": "师",
    "帥": "帅",
    "節": "节",
    "軍": "军",
    "衛": "卫",
    "務": "务",
    "庫": "库",
    "倉": "仓",
    "場": "场",
    "歷": "历",
    "曆": "历",
    "舊": "旧",
    "廢": "废",
    "罷": "罢",
    "置": "置",
    "改": "改",
    "併": "并",
    "並": "并",
    "屬": "属",
    "隸": "隶",
    "兼": "兼",
    "領": "领",
    "總": "总",
    "統": "统",
    "諸": "诸",
    "員": "员",
    "額": "额",
    "萬": "万",
    "無": "无",
    "從": "从",
    "遷": "迁",
    "轉": "转",
    "運": "运",
    "鹽": "盐",
    "鐵": "铁",
    "度": "度",
    "戶": "户",
    "開": "开",
    "寶": "宝",
    "興": "兴",
    "慶": "庆",
    "熙": "熙",
    "寧": "宁",
    "豐": "丰",
    "紹": "绍",
    "聖": "圣",
    "乾": "乾",
    "淳": "淳",
    "嘉": "嘉",
    "祐": "祐",
    "佑": "祐",
    "咸": "咸",
    "廟": "庙",
    "宮": "宫",
    "闈": "闱",
    "齋": "斋",
    "樂": "乐",
    "醫": "医",
    "藥": "药",
    "樞": "枢",
    "審": "审",
    "駁": "驳",
    "諫": "谏",
    "議": "议",
    "詳": "详",
    "參": "参",
    "見": "见",
})

_BINARY_LOCK = threading.Lock()
_COMPILED_BIN: Path | None = None
_PAGE_LOCKS_GUARD = threading.Lock()
_PAGE_LOCKS: dict[int, threading.Lock] = {}
_MEM_CACHE_LOCK = threading.Lock()
_MEM_CACHE: dict[tuple[int, str], dict] = {}
_MINERU_CACHE_LOCK = threading.Lock()
_MINERU_INDEX: dict[str, dict] = {}


def _page_lock(page: int) -> threading.Lock:
    with _PAGE_LOCKS_GUARD:
        lock = _PAGE_LOCKS.get(page)
        if lock is None:
            lock = threading.Lock()
            _PAGE_LOCKS[page] = lock
        return lock


def _normalize_char(ch: str) -> str:
    if not ch or _PUNCT_WS_RE.fullmatch(ch):
        return ""
    return ch.translate(_CHAR_FOLD).lower()


def normalize_for_match(text: str) -> str:
    """去除空白与标点并做轻量字符归一，返回用于对齐的紧凑字符串。"""
    if not text:
        return ""
    cleaned = _PUNCT_WS_RE.sub("", str(text))
    return cleaned.translate(_CHAR_FOLD).lower()


def _ocr_cache_dir(repo: Path) -> Path:
    """定位持久化 OCR 行坐标缓存目录（位于 `.gitignore` 忽略目录内，不污染仓库或正式库）。"""
    env_dir = os.environ.get("SONG_PAGE_OCR_CACHE_DIR", "").strip()
    if env_dir:
        d = Path(env_dir)
    else:
        preferred = repo / "data/runtime/dictionary_page_ocr"
        try:
            preferred.mkdir(parents=True, exist_ok=True)
            d = preferred
        except OSError:
            d = Path(tempfile.gettempdir()) / "song-dictionary-page-ocr"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _ensure_vision_binary(cache_dir: Path) -> Path | None:
    """按需将 `vision_page_ocr.swift` 编译为本机原生可执行文件并缓存，失败时返回 None。"""
    global _COMPILED_BIN
    with _BINARY_LOCK:
        if _COMPILED_BIN and _COMPILED_BIN.is_file() and os.access(_COMPILED_BIN, os.X_OK):
            return _COMPILED_BIN
        swift_src = Path(__file__).with_name("vision_page_ocr.swift")
        if not swift_src.is_file():
            return None
        swiftc = shutil.which("swiftc") or ("/usr/bin/swiftc" if os.access("/usr/bin/swiftc", os.X_OK) else None)
        if not swiftc:
            return None
        src_hash = hashlib.sha256(swift_src.read_bytes()).hexdigest()[:12]
        bin_path = cache_dir / f"vision_page_ocr_{src_hash}"
        if bin_path.is_file() and os.access(bin_path, os.X_OK):
            _COMPILED_BIN = bin_path
            return bin_path
        tmp_bin = cache_dir / f"vision_page_ocr_{src_hash}.tmp.{os.getpid()}"
        try:
            subprocess.run(
                [swiftc, "-O", str(swift_src), "-o", str(tmp_bin)],
                check=True,
                timeout=60,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
            )
            os.replace(tmp_bin, bin_path)
            _COMPILED_BIN = bin_path
            return bin_path
        except Exception:
            if tmp_bin.exists():
                try:
                    tmp_bin.unlink()
                except OSError:
                    pass
            return None


def _run_vision_ocr(image_path: Path, cache_dir: Path) -> dict | None:
    """对单页 PNG 运行 Apple Vision OCR，返回 `{ version, width, height, lines }`。"""
    binary = _ensure_vision_binary(cache_dir)
    if binary is None:
        return None
    try:
        out = subprocess.check_output(
            [str(binary), str(image_path)],
            timeout=30,
            stderr=subprocess.PIPE,
            text=True,
        )
        parsed = json.loads(out)
        if isinstance(parsed, dict) and isinstance(parsed.get("lines"), list):
            return parsed
    except Exception:
        return None
    return None


def get_page_ocr(
    page: int,
    repo: Path,
    *,
    ocr_runner: Callable[[Path, Path], dict | None] | None = None,
) -> tuple[dict | None, bool]:
    """按页懒加载并持久化缓存 Apple Vision 行/字级 OCR 结果，返回 `(ocr_data, from_cache)`。"""
    img_path = page_image_path(page, repo)
    sig = f"{img_path.name}:{img_path.stat().st_size}"
    mem_key = (int(page), sig)
    with _MEM_CACHE_LOCK:
        hit = _MEM_CACHE.get(mem_key)
        if hit is not None:
            return hit, True

    cache_dir = _ocr_cache_dir(repo)
    cache_file = cache_dir / f"page_{int(page):04d}_v{OCR_SCHEMA_VERSION}.json"
    with _page_lock(int(page)):
        with _MEM_CACHE_LOCK:
            hit = _MEM_CACHE.get(mem_key)
            if hit is not None:
                return hit, True
        if cache_file.is_file():
            try:
                cached = json.loads(cache_file.read_text(encoding="utf-8"))
                if (
                    isinstance(cached, dict)
                    and cached.get("version") == OCR_SCHEMA_VERSION
                    and cached.get("imageSig") == sig
                    and isinstance(cached.get("lines"), list)
                ):
                    with _MEM_CACHE_LOCK:
                        _MEM_CACHE[mem_key] = cached
                    return cached, True
            except Exception:
                pass
        runner = ocr_runner or _run_vision_ocr
        result = runner(img_path, cache_dir)
        if result is None:
            return None, False
        result = {**result, "version": OCR_SCHEMA_VERSION, "page": int(page), "imageSig": sig}
        tmp = cache_file.with_suffix(f".tmp.{os.getpid()}")
        try:
            tmp.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, cache_file)
        except OSError:
            if tmp.exists():
                try:
                    tmp.unlink()
                except OSError:
                    pass
        with _MEM_CACHE_LOCK:
            _MEM_CACHE[mem_key] = result
        return result, False


def _sort_two_column_lines(lines: list[dict]) -> list[dict]:
    """按《宋代官制辞典》双栏版式排列行序：先左栏自上而下，再右栏自上而下，过滤页眉页脚。"""
    body: list[dict] = []
    for line in lines:
        bbox = line.get("bbox") or []
        if len(bbox) != 4:
            continue
        x, y, w, h = (float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3]))
        # 过滤天头页眉（如卷编名、页码）和地脚页脚
        if y < 0.055 or y + h > 0.965:
            continue
        if not str(line.get("text") or "").strip():
            continue
        body.append(line)

    # 判断分栏：绝大多数正文行落在左栏（x < 0.46 且 x+w < 0.56）或右栏（x >= 0.46）
    left_col: list[dict] = []
    right_col: list[dict] = []
    for line in body:
        x, y, w, h = [float(v) for v in line["bbox"]]
        cx = x + w * 0.5
        if x < 0.46 and cx < 0.50:
            left_col.append(line)
        else:
            right_col.append(line)

    left_col.sort(key=lambda l: (round(float(l["bbox"][1]), 3), float(l["bbox"][0])))
    right_col.sort(key=lambda l: (round(float(l["bbox"][1]), 3), float(l["bbox"][0])))
    return left_col + right_col


def _build_char_stream(sorted_lines: list[dict]) -> tuple[str, list[tuple[int, int]]]:
    """把排序后的行列表展平为归一字符串，并保留每个归一字符到 `(line_idx, char_idx)` 的精确映射。"""
    chars: list[str] = []
    mapping: list[tuple[int, int]] = []
    for li, line in enumerate(sorted_lines):
        text = str(line.get("text") or "")
        for ci, ch in enumerate(text):
            norm = _normalize_char(ch)
            if not norm:
                continue
            for nch in norm:
                chars.append(nch)
                mapping.append((li, ci))
    return "".join(chars), mapping


def _find_entry_window(stream: str, entry_title: str) -> tuple[int, int] | None:
    """若同页包含目标词条标题，返回该词条大致起止字符区间，用于短引文消歧。"""
    norm_title = normalize_for_match(entry_title)
    if len(norm_title) < 2:
        return None
    pos = stream.find(norm_title)
    if pos < 0:
        return None
    return (pos, len(stream))


def _all_occurrences(haystack: str, needle: str) -> list[int]:
    starts: list[int] = []
    at = 0
    while True:
        idx = haystack.find(needle, at)
        if idx < 0:
            break
        starts.append(idx)
        at = idx + 1
    return starts


def _pick_best_span(
    starts: list[int],
    length: int,
    entry_window: tuple[int, int] | None,
) -> tuple[int, int] | None:
    if not starts:
        return None
    if entry_window is not None and len(starts) > 1:
        lo, hi = entry_window
        inside = [s for s in starts if lo <= s <= hi]
        if inside:
            return (inside[0], inside[0] + length)
    return (starts[0], starts[0] + length)


def _fuzzy_locate_span(
    stream: str,
    needle: str,
    entry_window: tuple[int, int] | None = None,
    min_ratio: float = 0.78,
) -> tuple[int, int] | None:
    """利用 3-gram 锚点 + SequenceMatcher 在 OCR 偶发 1–2 个错字时稳健定位引文起止区间。"""
    nlen = len(needle)
    if nlen < 6 or len(stream) < 6:
        return None
    gram_size = 3
    hits: dict[int, int] = {}
    step = 1 if nlen <= 40 else 2
    for i in range(0, nlen - gram_size + 1, step):
        gram = needle[i:i + gram_size]
        for pos in _all_occurrences(stream, gram):
            est_start = pos - i
            bucket = est_start // 4
            hits[bucket] = hits.get(bucket, 0) + 1
    if not hits:
        return None

    top_buckets = sorted(hits.items(), key=lambda kv: -kv[1])[:6]
    best_score = 0.0
    best_span: tuple[int, int] | None = None
    margin = max(6, min(18, nlen // 4))
    for bucket, _count in top_buckets:
        est = bucket * 4
        w_start = max(0, est - margin)
        w_end = min(len(stream), est + nlen + margin)
        window = stream[w_start:w_end]
        sm = SequenceMatcher(None, needle, window, autojunk=False)
        blocks = [b for b in sm.get_matching_blocks() if b.size > 0]
        if not blocks:
            continue
        matched_chars = sum(b.size for b in blocks)
        ratio = matched_chars / nlen
        if ratio < min_ratio:
            continue
        span_start = w_start + blocks[0].b
        span_end = w_start + blocks[-1].b + blocks[-1].size
        # 避免匹配跨越远超原句长度的碎片
        if (span_end - span_start) > int(nlen * 1.45) + 12:
            continue
        bonus = 0.03 if (entry_window and entry_window[0] <= span_start <= entry_window[1]) else 0.0
        score = ratio + bonus
        if score > best_score:
            best_score = score
            best_span = (span_start, span_end)
    return best_span


def _spans_to_line_boxes(
    sorted_lines: list[dict],
    mapping: list[tuple[int, int]],
    spans: list[tuple[int, int]],
    quote_index: int,
) -> list[dict]:
    """将归一字符区间列表还原为按行合并的归一化边界框 `{ x, y, w, h, quoteIndex, kind }`。"""
    per_line_chars: dict[int, list[int]] = {}
    for start, end in spans:
        for idx in range(max(0, start), min(len(mapping), end)):
            li, ci = mapping[idx]
            per_line_chars.setdefault(li, []).append(ci)

    boxes: list[dict] = []
    for li in sorted(per_line_chars.keys()):
        line = sorted_lines[li]
        bbox = line.get("bbox") or []
        if len(bbox) != 4:
            continue
        lx, ly, lw, lh = [float(v) for v in bbox]
        text = str(line.get("text") or "")
        char_boxes = line.get("chars") or []
        c_indices = sorted(set(per_line_chars[li]))
        if not c_indices:
            continue
        c_min, c_max = c_indices[0], c_indices[-1]
        if len(char_boxes) == len(text) and c_max < len(char_boxes):
            xs0 = [float(char_boxes[ci][0]) for ci in c_indices]
            xs1 = [float(char_boxes[ci][1]) for ci in c_indices]
            x0 = max(lx, min(xs0))
            x1 = min(lx + lw, max(xs1))
        else:
            total = max(1, len(text))
            x0 = lx + lw * (c_min / total)
            x1 = lx + lw * ((c_max + 1) / total)
        if x1 <= x0:
            x0, x1 = lx, lx + lw
        boxes.append({
            "x": round(max(0.0, x0), 4),
            "y": round(max(0.0, ly), 4),
            "w": round(min(1.0, x1 - x0), 4),
            "h": round(min(1.0, lh), 4),
            "quoteIndex": quote_index,
            "kind": "line",
        })
    return boxes


def locate_quotes_in_ocr(
    ocr_data: dict,
    quotes: list[str],
    *,
    entry_title: str = "",
) -> list[dict]:
    """在单页 Vision OCR 数据中按三层对齐策略定位多条引文，返回合并去重后的行级高亮框列表。"""
    raw_lines = ocr_data.get("lines") or []
    if not raw_lines or not quotes:
        return []
    sorted_lines = _sort_two_column_lines(raw_lines)
    if not sorted_lines:
        return []
    stream, mapping = _build_char_stream(sorted_lines)
    if not stream:
        return []
    entry_window = _find_entry_window(stream, entry_title) if entry_title else None

    all_boxes: list[dict] = []
    for q_idx, raw_quote in enumerate(quotes):
        quote = str(raw_quote or "").strip()
        if not quote:
            continue
        norm_quote = normalize_for_match(quote)
        if len(norm_quote) < _MIN_FRAGMENT_LEN:
            continue

        spans: list[tuple[int, int]] = []
        # 1. 整句精确对齐
        exact_starts = _all_occurrences(stream, norm_quote)
        if exact_starts:
            chosen = _pick_best_span(exact_starts, len(norm_quote), entry_window)
            if chosen:
                spans.append(chosen)
        else:
            # 2. 按省略号/句读分段顺序精确对齐（兼容带……删节的长引文）
            parts = [
                normalize_for_match(p)
                for p in _FRAGMENT_SPLIT_RE.split(quote)
            ]
            parts = [p for p in parts if len(p) >= _MIN_FRAGMENT_LEN]
            if len(parts) > 1:
                cursor = entry_window[0] if entry_window else 0
                found_parts: list[tuple[int, int]] = []
                for part in parts:
                    pos = stream.find(part, cursor)
                    if pos < 0:
                        pos = stream.find(part)
                    if pos >= 0:
                        found_parts.append((pos, pos + len(part)))
                        cursor = pos + len(part)
                # 至少命中半数以上分段（或累计命中 >= 10 字）才采纳，防止碎片误划
                if found_parts and (len(found_parts) >= max(1, (len(parts) + 1) // 2) or sum(e - s for s, e in found_parts) >= 10):
                    spans.extend(found_parts)
            # 3. 容错窗口模糊对齐（处理古籍 OCR 偶发 1-2 个错字）
            if not spans:
                fuzzy = _fuzzy_locate_span(stream, norm_quote, entry_window=entry_window)
                if fuzzy:
                    spans.append(fuzzy)

        if spans:
            all_boxes.extend(_spans_to_line_boxes(sorted_lines, mapping, spans, q_idx))

    # 合并同一行重叠框，保持整洁
    return _dedupe_boxes(all_boxes)


def _dedupe_boxes(boxes: list[dict]) -> list[dict]:
    if len(boxes) <= 1:
        return boxes
    ordered = sorted(boxes, key=lambda b: (b["kind"], round(b["y"], 3), b["x"]))
    merged: list[dict] = []
    for box in ordered:
        if merged:
            prev = merged[-1]
            same_row = (
                prev["kind"] == box["kind"]
                and abs(prev["y"] - box["y"]) <= max(prev["h"], box["h"]) * 0.45
                and box["x"] <= prev["x"] + prev["w"] + 0.015
            )
            if same_row:
                nx0 = min(prev["x"], box["x"])
                ny0 = min(prev["y"], box["y"])
                nx1 = max(prev["x"] + prev["w"], box["x"] + box["w"])
                ny1 = max(prev["y"] + prev["h"], box["y"] + box["h"])
                prev["x"] = round(nx0, 4)
                prev["y"] = round(ny0, 4)
                prev["w"] = round(nx1 - nx0, 4)
                prev["h"] = round(ny1 - ny0, 4)
                continue
        merged.append(dict(box))
    return merged


def _mineru_json_for_pdf(repo: Path, pdf_file: str) -> Path | None:
    """将 `dictionary_pages.json` 中的 PDF 文件名映射到 `data/ocr-results/MinerU_*.json`。"""
    ocr_dir = repo / "data/ocr-results"
    if not ocr_dir.is_dir():
        return None
    stem = Path(pdf_file).stem
    if "08-10" in stem or "第八至十编" in stem:
        candidates = sorted(ocr_dir.glob("MinerU_*482_615*.json"))
    else:
        candidates = sorted(ocr_dir.glob(f"MinerU_{stem}*.json"))
    return candidates[-1] if candidates else None


def _locate_mineru_fallback(page: int, repo: Path, quotes: list[str]) -> list[dict]:
    """当本机 Vision 不可用或未命中行级对齐时，回退用已有 MinerU OCR 段落坐标标出所在栏段。"""
    locator = MANIFEST.get("pages", {}).get(str(page))
    if not locator:
        return []
    pdf_file = locator.get("file") or ""
    page_idx = int(locator.get("index") or 0) - 1
    json_path = _mineru_json_for_pdf(repo, pdf_file)
    if json_path is None or page_idx < 0:
        return []

    cache_key = str(json_path)
    with _MINERU_CACHE_LOCK:
        doc = _MINERU_INDEX.get(cache_key)
        if doc is None:
            try:
                doc = json.loads(json_path.read_text(encoding="utf-8"))
                _MINERU_INDEX[cache_key] = doc
            except Exception:
                return []

    pages = doc.get("pdf_info") if isinstance(doc, dict) else None
    if not isinstance(pages, list) or page_idx >= len(pages):
        return []
    pg = pages[page_idx]
    psize = pg.get("page_size") or []
    if len(psize) != 2 or not psize[0] or not psize[1]:
        return []
    pw, ph = float(psize[0]), float(psize[1])

    blocks = pg.get("para_blocks") or []
    boxes: list[dict] = []
    for q_idx, raw_quote in enumerate(quotes):
        norm_q = normalize_for_match(raw_quote)
        if len(norm_q) < _MIN_FRAGMENT_LEN:
            continue
        frags = [normalize_for_match(p) for p in _FRAGMENT_SPLIT_RE.split(str(raw_quote))]
        frags = [f for f in frags if len(f) >= _MIN_FRAGMENT_LEN]
        for b in blocks:
            bbox = b.get("bbox") or []
            if len(bbox) != 4:
                continue
            btxt = "".join(
                str(s.get("content") or "")
                for line in (b.get("lines") or [])
                for s in (line.get("spans") or [])
            )
            norm_b = normalize_for_match(btxt)
            if not norm_b:
                continue
            if norm_q in norm_b or any(f in norm_b for f in frags):
                x0, y0, x1, y1 = [float(v) for v in bbox]
                boxes.append({
                    "x": round(max(0.0, x0 / pw), 4),
                    "y": round(max(0.0, y0 / ph), 4),
                    "w": round(min(1.0, (x1 - x0) / pw), 4),
                    "h": round(min(1.0, (y1 - y0) / ph), 4),
                    "quoteIndex": q_idx,
                    "kind": "paragraph",
                })
                break
    return _dedupe_boxes(boxes)


def locate_page_highlights(
    page: int,
    repo: Path,
    quotes: list[str],
    *,
    entry_title: str = "",
    ocr_runner: Callable[[Path, Path], dict | None] | None = None,
) -> dict:
    """对外主入口：返回指定页上多条引文的归一化高亮框列表（优先 Apple Vision 行级，必要时回退 MinerU 段落级）。"""
    clean_quotes = [str(q or "").strip() for q in (quotes or []) if str(q or "").strip()]
    if not clean_quotes:
        return {"page": int(page), "source": "none", "cached": True, "boxes": []}

    ocr_data, from_cache = get_page_ocr(int(page), repo, ocr_runner=ocr_runner)
    if ocr_data is not None:
        boxes = locate_quotes_in_ocr(ocr_data, clean_quotes, entry_title=entry_title)
        if boxes:
            return {
                "page": int(page),
                "source": "vision",
                "cached": from_cache,
                "boxes": boxes,
            }

    fallback_boxes = _locate_mineru_fallback(int(page), repo, clean_quotes)
    return {
        "page": int(page),
        "source": "mineru_paragraph" if fallback_boxes else ("vision" if ocr_data is not None else "unavailable"),
        "cached": from_cache,
        "boxes": fallback_boxes,
    }
