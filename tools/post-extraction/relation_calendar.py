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
    """Return (year, error); absent year means no safe conversion available."""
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
    """Safe year only; does not infer that the relation begins in this year."""
    return _calendar_value(raw)[0]


def validate_calendar_claim(claim):
    """Return human-readable errors; unknown expressions remain unconverted.

    Supports one-sided observation bounds, but never equates an 'after' phrase
    with the anchor year. This only verifies arithmetic, not evidence support.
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
    """Return relevant table rows for the prompt, separate from source evidence."""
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
