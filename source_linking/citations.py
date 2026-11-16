"""Conservative extraction of explicit Songshi / Huiyao citation occurrences.

Offsets are Python character offsets, end-exclusive, into the untouched input.
Only directly adjacent quoted text is treated as a quotation, never paraphrase.
"""
import re

_NUM = r'[0-9〇零○一二三四五六七八九十百千两兩]+'
_TOKEN = re.compile(r'《([^《》]+)》|同前[书書]|同上')
_SUFFIX = re.compile(r'\s*(?:(?:[·・.]?\s*(?:职官志|職官志|职官|職官|食货|食貨|仪制|儀制|礼|禮|兵|方域|后妃|後妃))\s*)?(?:(?:卷|第)?' + _NUM + r'(?:卷)?(?:\s*之\s*' + _NUM + r')?(?:\s*[—－–\-至]\s*' + _NUM + r')?|[上下中])?')


def chinese_number(value):
    """将阿拉伯数字、逐位汉字数字（如“一六二”）或十百千位值汉字数字解析为整数。

    Args:
        value: 数字字符串。

    Returns:
        解析成功返回整数；空串或含无法识别字符时返回 None。
    """
    value = value.strip()
    if value.isascii() and value.isdigit():
        return int(value)
    digits = dict(zip('〇零○一二三四五六七八九两兩', [0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 2, 2]))
    if not value:
        return None
    if all(c in digits for c in value):
        return int(''.join(str(digits[c]) for c in value))
    result, current = 0, 0
    for char in value:
        if char in digits:
            current = digits[char]
        elif char in '十百千':
            result += (current or 1) * {'十': 10, '百': 100, '千': 1000}[char]
            current = 0
        else:
            return None
    return result + current


def _quote_spans(text):
    """扫描文本中成对引号（中英文弯引号与直角引号）的最外层闭合区间，避免把引文内部提及的书名误判为新出处。

    Args:
        text: 辞典字段全文。

    Returns:
        最外层引号闭合区间 `(start, end)` 二元组列表。
    """
    pairs = {'“': '”', '‘': '’', '「': '」', '『': '』'}
    stack, spans = [], []
    for index, char in enumerate(text):
        if char in pairs:
            stack.append((char, index))
        elif stack and char == pairs[stack[-1][0]]:
            _, start = stack.pop()
            if not stack:
                spans.append((start, index + 1))
    return spans


def _locator(book, locator):
    # Strip locator-only whitespace before interpreting categories; regex
    # backtracking must not turn '· 职官志' into a different category.
    """解析《宋史》或《宋会要辑稿》书名后的卷次／门类定位串，映射为语料库卷号与定位范围类别。

    Args:
        book: 目标古籍标识（`'songshi'` 或 `'huiyao'`）。
        locator: 书名号之后的原始卷次或门类文本。

    Returns:
        三元组 `(chapter_or_book_info, scope, warnings)`，根据古籍类型返回解析后的卷号／门类及告警列表。
    """
    locator = re.sub(r'\s+', '', locator)
    warnings = []
    if re.search(_NUM + r'\s*[—－–\-至]\s*' + _NUM, locator):
        return None, 'unknown', ['locator_range_requires_review']
    if book == 'songshi':
        match = re.search(r'职官志[》\s]*(' + _NUM + ')', locator)
        if match:
            chapter = chinese_number(match[1])
            if 1 <= chapter <= 12:
                return chapter + 160, 'chapter', warnings
            return None, 'unknown', ['invalid_zhiguanzhi_number']
        match = re.search(r'卷\s*(' + _NUM + ')', locator)
        if match:
            chapter = chinese_number(match[1])
            return chapter, 'chapter' if 161 <= chapter <= 172 else 'out_of_corpus', warnings
        if re.search(r'[·・.]\s*(?!职官志)[^》]+|[^》]*传', locator):
            return None, 'out_of_corpus', warnings
    else:
        if book in ("huiyao_yizhi", "huiyao_shihuo"):
            category = "仪制" if book == "huiyao_yizhi" else "食货"
            match = re.search(category + r"[》\s]*(?:卷)?(" + _NUM + ")", locator)
            return (chinese_number(match[1]), "chapter", warnings) if match else (None, "unknown", ["unresolved_locator"])
        match = re.search(r'职官[》\s]*(?:卷)?(' + _NUM + ')', locator)
        if match:
            chapter = chinese_number(match[1])
            # Corpus availability (including known missing 55–64) is checked downstream.
            return chapter, 'chapter', warnings
        if re.search(r'[·・.]\s*(?!职官)[^》]+|》\s*(?:食货|食貨|礼|禮|兵|方域|后妃|後妃)', locator):
            return None, 'out_of_corpus', warnings
    return None, 'unknown', ['unresolved_locator']


def extract_citations(text: str) -> list[dict]:
    """从辞典文本中提取全部显式《宋史》《宋会要辑稿》引文出处及可安全消歧的“同上”继承引用。

    定位范围（`locator_scope`）描述辞典所指的古籍章节属性，不依赖本地语料文件是否已收录；不带书名号的裸书名不予解析。

    Args:
        text: 辞典词条正文或字段字符串。

    Returns:
        结构化引文记录字典列表（含书名、卷次、引文原文、起止偏移及告警）。
    """
    spans = _quote_spans(text)
    records = []
    previous = None
    consumed_until = 0
    for token in _TOKEN.finditer(text):
        if token.start() < consumed_until:
            continue
        # A title mentioned inside quoted evidence is not a new attribution.
        if any(start < token.start() < end for start, end in spans):
            continue
        title = token.group(1)
        inherited = title is None
        if inherited:
            if previous is None:
                continue
            book, inherited_title = previous
            title = inherited_title
        elif re.fullmatch(r'宋史(?:[·・.][^》]+)?', title.strip()):
            book = 'songshi'
        elif re.fullmatch(r'宋(?:会|會)要(?:辑稿|輯稿)?(?:[·・.][^》]+)?', title.strip()):
            book = 'huiyao'
        else:
            previous = None
            continue
        suffix = _SUFFIX.match(text, token.end())
        end = suffix.end() if suffix else token.end()
        # Whitespace is excluded from the locator interval.
        while end > token.end() and text[end - 1].isspace():
            end -= 1
        # A directly attached 《小目》 belongs to the locator, e.g.
        # 《宋史·职官志》三《尚书省》： rather than a new book.
        heading = re.match(r'《([^《》]+)》', text[end:])
        if heading and not heading[1].startswith(('宋史', '宋会要', '宋會要')):
            end += heading.end()
        consumed_until = end
        raw = text[token.start():end]
        normalized_title = title.replace('職官', '职官').replace('傳', '传')
        parsed = ('《' + normalized_title + '》' + text[token.end():end]).replace('職官', '职官')
        parsed = parsed.replace('儀制', '仪制').replace('食貨', '食货')
        if book.startswith('huiyao'):
            if '仪制' in parsed: book = 'huiyao_yizhi'
            elif '食货' in parsed: book = 'huiyao_shihuo'
        chapter, scope, warnings = _locator(book, parsed)
        if inherited:
            warnings.append('inherited_book_within_field')
        quote = None
        for start, stop in spans:
            if start >= end and re.fullmatch(r'\s*[：:,，]?\s*(?:云|曰|载|載|记|記)?\s*[：:]?\s*', text[end:start]):
                quote = (start + 1, stop - 1)
                break
            if stop <= token.start() and re.fullmatch(r'\s*[（(]\s*(?:见|見|参|參)?\s*', text[stop:token.start()]):
                quote = (start + 1, stop - 1)
        if quote is None:
            warnings.append('no_direct_quote')
        records.append(dict(book=book, locator_raw=raw, citation_start=token.start(),
                            citation_end=end, quote_start=quote[0] if quote else None,
                            quote_end=quote[1] if quote else None,
                            quote_raw=text[quote[0]:quote[1]] if quote else None,
                            chapter=chapter, locator_scope=scope, warnings=warnings))
        previous = (book, title)
    return records
