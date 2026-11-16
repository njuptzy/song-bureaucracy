"""Deterministic calendar checks for review candidates, never relation dating.

Only explicit era years and Song emperor accession expressions are converted.
The visualization normalizer's fuzzy anchors are deliberately not consumed.
"""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import re
import sys

_PATH = Path(__file__).resolve().parents[2] / 'vis/backend/normalize_times.py'
_SPEC = importlib.util.spec_from_file_location('_relation_calendar_tables', _PATH)
_TABLES = importlib.util.module_from_spec(_SPEC)
sys.modules[_SPEC.name] = _TABLES
_SPEC.loader.exec_module(_TABLES)

# Bare 太和 is ambiguous across dynasties and is not a safe calendar reference.
_ERAS = {k: v for k, v in _TABLES.ERA_YEARS.items() if k != '太和'}
_EMPERORS = {r['name']: r for r in _TABLES.SONG_EMPEROR_REIGNS}
_NUM = _TABLES.NUMBER_CHARS + '0123456789'
_ERA = '|'.join(re.escape(k) for k in sorted(_ERAS, key=len, reverse=True))
_EMPEROR = '|'.join(map(re.escape, _EMPERORS))
_PREFIX = rf'(?:(?:北宋|南宋|宋)(?:代)?)?(?:{_EMPEROR})?'
_ERA_DATE = re.compile(rf'^{_PREFIX}(?P<era>{_ERA})(?P<n>[{_NUM}]+)[年载](?P<tail>[正冬腊闰初{_NUM}月日甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥春夏秋]+)?$')
_ACCESSION = re.compile(rf'^(?P<phase>北宋|南宋|宋)?(?P<name>{_EMPEROR})即位(?:之初|初|年|时)?$')
_RELATIVE = re.compile(r'以前|以后|前后|之前|之后|以来|以降|即位前|即位后|年后|年前|改制|年间|时期|宋初|宋末|朝$|(?:前|后|初|末|中|间)$')


def _calendar_value(raw):
    """利用既有纪年表将明确的帝号即位或年号年次换算为公元年份，模糊或相对纪年保持不换算。

    Args:
        raw: 原始纪年文本。

    Returns:
        二元组 `(year, error)`；无法安全换算时 `year` 为 None，帝号与朝代分期矛盾或年次越界时返回可读 `error`。
    """
    if not isinstance(raw, str):
        return None, None
    raw = re.sub(r'\s+', '', raw)
    match = _ACCESSION.fullmatch(raw)
    if match:
        emperor = _EMPERORS[match['name']]
        if match['phase'] in ('北宋', '南宋') and match['phase'] != emperor['phase']:
            return None, '帝号与南北宋时期不一致'
        return emperor['start'], None
    if _RELATIVE.search(raw):
        return None, None
    match = _ERA_DATE.fullmatch(raw)
    if not match:
        return None, None
    number = int(match['n']) if match['n'].isdigit() else _TABLES.chinese_number(match['n'])
    start, end = _ERAS[match['era']]
    if number is None or number < 1 or start + number - 1 > end:
        return None, f"年号年次超出有效范围：{match['era']}{match['n']}年"
    return start + number - 1, None


def exact_year(raw):
    """仅在原始纪年可无歧义换算为单一公元年份时返回该年份（不推断关系自该年始置）。

    Args:
        raw: 原始纪年文本。

    Returns:
        精确换算出的公元整数年份；存在歧义、越界或无法换算时返回 None。
    """
    return _calendar_value(raw)[0]


def validate_calendar_claim(claim):
    """独立校验模型给出的关系起止或见存时间断言是否符合宋代纪年换算与上下界逻辑（仅核验算术与精度声明，不裁定史实真伪）。

    Args:
        claim: 模型输出的时间断言字典（含 `raw_time`、`precision`、`earliest_year`、`latest_year` 等）。

    Returns:
        可读校验错误消息列表；无算术或契约违规时返回空列表。
    """
    if not isinstance(claim, dict):
        return []
    raw = claim.get('raw_time')
    expected, invalid = _calendar_value(raw)
    if invalid:
        return [invalid]
    errors = []
    if expected is not None:
        for key in ('earliest_year', 'latest_year'):
            value = claim.get(key)
            if value is not None and value != expected:
                errors.append(f'{raw}对应{expected}年，{key}却为{value}')
    elif isinstance(raw, str) and claim.get('precision') == 'exact' and (_RELATIVE.search(raw) or raw in _ERAS or raw in ('宋', '宋代', '北宋', '南宋')):
        errors.append(f'{raw}是相对或模糊纪年，不能以计算锚点标为exact')
    return errors


def calendar_reference(bundle):
    """提取数据包文本中提及的年号与宋代帝号，构造仅供算术换算参考的纪年对照表注入提示词。

    Args:
        bundle: 关系复核输入上下文数据包。

    Returns:
        含年号起止年、帝号即位年及使用边界声明的字典。
    """
    text = json.dumps({k: bundle.get(k, []) for k in ('sources', 'timepoints')}, ensure_ascii=False)
    mentioned_eras = {m.group(0) for m in _TABLES.ERA_PATTERN.finditer(text)}
    return {
        'scope': '仅用于纪年换算，不证明关系在某年成立；不得把朝代/年号范围的起止当作关系起止。即位年与翌年改元须区分。',
        'source': 'vis/backend/normalize_times.py: ERA_YEARS / SONG_EMPEROR_REIGNS',
        'reference_sources': _TABLES.REFERENCE_SOURCES,
        'eras': [{'era': name, 'first_year': years[0], 'last_year': years[1],
                  'formula': '公元年=first_year+年次-1；年次必须在年号范围内'}
                 for name, years in _ERAS.items() if name in mentioned_eras],
        'emperors': [{'name': row['name'], 'phase': row['phase'], 'accession_year': row['start']}
                     for row in _EMPERORS.values() if row['name'] in text],
        'excluded': '宋初、改制前后、年号初末等不提供精确锚点；未知纪年不补数值。',
    }
