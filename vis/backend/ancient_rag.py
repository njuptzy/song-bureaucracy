"""面向宋代官制考证的一手古籍体例感知混合检索模块（《宋史》+《宋会要辑稿》旁路 RAG）。

核心设计：
1. 体例感知切片：
   - 《宋史》（职官志、食货志、选举志）：按「卷次 → 官署/门目小标题 → 自然段（超长段按句滑窗）」切分；
   - 《宋会要辑稿》（修订版职官全 79 卷、食货全 70 卷、仪制、选举）：先拼接断行，再按「门类·卷次 → 机构小目 → 编年奏诏条」切分。
2. 卷内年号状态机（仅作检索索引元数据，绝不篡改原文一字）：
   - 顺着同卷同小目内的编年顺序追踪当前激活年号与年份，为省去年号主语的《会要》条目（如“八年十二月二十五日…”、“是月…”）自动推导 `year_start / year_end / reign_hint`（标记 `year_inferred=1`）。
3. 简繁与宋代官制异体字归一 + 字符 2/3-gram FTS5 BM25 多路打分：
   - 仅对索引字段做 NFKC、简繁归一与官制常见异体归一（句当↔勾当、疋帛↔匹帛、椿管↔桩管等），`raw_text` 100% 保持原貌；
   - 联合 FTS5 BM25、机构小目精确命中、关键短语覆盖度与目标年份窗口（`year_hint`）重排。
4. 两步查阅与写前引文防伪核验：
   - `search_ancient_sources` 返回高信噪比摘要卡；
   - `read_ancient_passage` 读取完整段落并携带同卷前后相邻编年条；
   - `verify_quote_in_texts` 供 `ScribeAgent` 写前沙盒校验新增古籍 `Citations.quotation` 是否真实出自检索原文，杜绝模型背书捏造伪古文。
"""

from __future__ import annotations

from contextlib import closing
from pathlib import Path
import json
import re
import sqlite3
import unicodedata
from typing import Any

try:
    from opencc import OpenCC  # type: ignore
    _OPENCC_T2S = OpenCC("t2s")
except Exception:  # pragma: no cover - 无 opencc 环境回退内置映射
    _OPENCC_T2S = None


# 两宋年号起止年表：(年号, 起始公历年, 持续年数上限)
SONG_REIGNS: list[tuple[str, int, int]] = [
    ("建中靖国", 1101, 2),
    ("太平兴国", 976, 9),
    ("大中祥符", 1008, 10),
    ("建隆", 960, 4),
    ("乾德", 963, 6),
    ("开宝", 968, 9),
    ("雍熙", 984, 5),
    ("端拱", 988, 3),
    ("淳化", 990, 6),
    ("至道", 995, 4),
    ("咸平", 998, 7),
    ("景德", 1004, 5),
    ("祥符", 1008, 10),
    ("天禧", 1017, 6),
    ("乾兴", 1022, 2),
    ("天圣", 1023, 11),
    ("明道", 1032, 3),
    ("景祐", 1034, 6),
    ("景佑", 1034, 6),
    ("宝元", 1038, 3),
    ("康定", 1040, 2),
    ("庆历", 1041, 9),
    ("皇祐", 1049, 6),
    ("皇佑", 1049, 6),
    ("至和", 1054, 3),
    ("嘉祐", 1056, 9),
    ("嘉佑", 1056, 9),
    ("治平", 1064, 5),
    ("熙宁", 1068, 11),
    ("元丰", 1078, 9),
    ("元祐", 1086, 9),
    ("元佑", 1086, 9),
    ("绍圣", 1094, 5),
    ("元符", 1098, 4),
    ("崇宁", 1102, 6),
    ("大观", 1107, 5),
    ("政和", 1111, 8),
    ("重和", 1118, 2),
    ("宣和", 1119, 8),
    ("靖康", 1126, 2),
    ("建炎", 1127, 5),
    ("绍兴", 1131, 33),
    ("隆兴", 1163, 3),
    ("乾道", 1165, 10),
    ("淳熙", 1174, 17),
    ("绍熙", 1190, 6),
    ("庆元", 1195, 7),
    ("嘉泰", 1201, 5),
    ("开禧", 1205, 4),
    ("嘉定", 1208, 18),
    ("宝庆", 1225, 4),
    ("绍定", 1228, 7),
    ("端平", 1234, 4),
    ("嘉熙", 1237, 5),
    ("淳祐", 1241, 13),
    ("淳佑", 1241, 13),
    ("宝祐", 1253, 7),
    ("宝佑", 1253, 7),
    ("开庆", 1259, 2),
    ("景定", 1260, 6),
    ("咸淳", 1265, 11),
    ("德祐", 1275, 2),
    ("德佑", 1275, 2),
    ("景炎", 1276, 3),
    ("祥兴", 1278, 3),
]

REIGN_INFO: dict[str, tuple[int, int]] = {name: (start, span) for name, start, span in SONG_REIGNS}
_REIGN_ALT = "|".join(re.escape(name) for name, _, _ in SONG_REIGNS)

# 常见繁体与宋代官制高频异体字回退表（即使无 opencc 亦可稳定归一）
_CHAR_VARIANTS = str.maketrans({
    "爲": "为", "為": "为", "竝": "并", "並": "并", "併": "并",
    "戸": "户", "戶": "户", "祐": "佑", "劄": "札", "糴": "籴",
    "緡": "缗", "庫": "库", "藏": "藏", "職": "职", "官": "官",
    "司": "司", "寺": "寺", "監": "监", "院": "院", "局": "局",
    "務": "务", "場": "场", "坊": "坊", "省": "省", "臺": "台",
    "廳": "厅", "禮": "礼", "儀": "仪", "貨": "货", "財": "财",
    "賦": "赋", "錢": "钱", "銀": "银", "絹": "绢", "紬": "绸",
    "綿": "绵", "帛": "帛", "鹽": "盐", "鐵": "铁", "糧": "粮",
    "料": "料", "樞": "枢", "密": "密", "翰": "翰", "學": "学",
    "總": "总", "計": "计", "統": "统", "轄": "辖", "隸": "隶",
    "屬": "属", "置": "置", "廢": "废", "罷": "罢", "復": "复",
    "設": "设", "改": "改", "稱": "称", "號": "号", "員": "员",
    "額": "额", "闕": "阙", "權": "权", "發": "发", "遣": "遣",
    "點": "点", "檢": "检", "提": "提", "舉": "举", "領": "领",
    "勾": "勾", "當": "当", "管": "管", "幹": "干", "辦": "办",
    "應": "应", "樁": "桩", "椿": "桩", "疋": "匹", "帳": "帐",
    "賬": "帐", "勳": "勋", "階": "阶", "祿": "禄", "詔": "诏",
    "敕": "敕", "勅": "敕", "奏": "奏", "議": "议", "豐": "丰",
    "寧": "宁", "慶": "庆", "曆": "历", "歷": "历", "紹": "绍",
    "興": "兴", "乾": "乾", "淳": "淳", "寶": "宝", "開": "开",
    "國": "国", "朝": "朝", "東": "东", "西": "西", "南": "南",
    "北": "北", "內": "内", "外": "外", "諸": "诸", "軍": "军",
    "兵": "兵", "馬": "马", "步": "步", "騎": "骑", "轉": "转",
    "運": "运", "發": "发", "鹽": "盐", "茶": "茶", "礬": "矾",
    "酒": "酒", "醋": "醋", "稅": "税", "商": "商", "買": "买",
    "賣": "卖", "糶": "粜", "倉": "仓", "驛": "驿", "遞": "递",
    "鋪": "铺", "鑄": "铸", "銅": "铜", "鉛": "铅", "錫": "锡",
    "歲": "岁", "閏": "闰", "兩": "两", "貫": "贯", "萬": "万",
    "餘": "余", "舊": "旧", "從": "从", "與": "与", "於": "于",
    "後": "后", "裡": "里", "裏": "里", "專": "专", "貳": "贰",
    "長": "长", "參": "参", "議": "议", "詳": "详", "斷": "断",
    "讞": "谳", "獄": "狱", "刑": "刑", "選": "选", "銓": "铨",
})

_PHRASE_VARIANTS: list[tuple[str, str]] = [
    ("句当", "勾当"),
    ("管句", "管勾"),
    ("勾管", "勾管"),
    ("综计", "总计"),
    ("封椿", "封桩"),
    ("椿管", "桩管"),
]

_CN_DIGIT = {"元": 1, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}

_EXPLICIT_REIGN_RE = re.compile(rf"({_REIGN_ALT})(元年|[一二三四五六七八九十]{{1,3}}年|初|中|末|间)")
_IMPLICIT_YEAR_HEAD_RE = re.compile(
    r"^(?:【[^】]{1,8}】\s*)?(元年|[一二三四五六七八九十]{1,3}年)(?:闰?[正一二三四五六七八九十腊]{1,2}月|[一二三四五六七八九十]{1,3}日|春|夏|秋|冬|初|末|，|、|诏|上|三司|户部|太府)"
)
_SAME_YEAR_CONT_RE = re.compile(
    r"^(?:【[^】]{1,8}】\s*)?(是岁|是年|是月|同月|其年|闰?[正一二三四五六七八九十腊]{1,2}月[一二三四五六七八九十]{0,3}日?|[一二三四五六七八九十]{1,3}日)"
)
_COMPILATION_TAG_RE = re.compile(r"^【([^】]{2,12})】$")
_SENT_END_CHARS = set("。！？；」』】")
_NON_HEADING_PUNCT = set("。，、；：！？「」『』《》（）()[]")


def parse_cn_int(token: str) -> int | None:
    """解析中文年数（如 `元年` -> 1, `二十四年` -> 24, `三十二` -> 32）。"""
    s = token.strip().rstrip("年")
    if not s:
        return None
    if s == "元":
        return 1
    if s.isdigit():
        return int(s)
    if s == "十":
        return 10
    if "十" in s:
        left, right = s.split("十", 1)
        tens = 1 if not left else _CN_DIGIT.get(left, 0)
        ones = 0 if not right else _CN_DIGIT.get(right, 0)
        val = tens * 10 + ones
        return val if val > 0 else None
    if len(s) == 1 and s in _CN_DIGIT:
        return _CN_DIGIT[s]
    return None


def normalize_for_rag(text: str) -> str:
    """对古籍/查询文本做仅用于检索索引的简繁与官制异体归一（不用于展示原文）。"""
    if not text:
        return ""
    s = unicodedata.normalize("NFKC", text)
    # 剥离校勘括号中的废弃异文 `(原字)[改字]` -> `改字`，以便连续词组能被完整检索命中
    s = re.sub(r"[(（][^()（）]{1,8}[)）]\s*\[([^\[\]]{1,8})\]", r"\1", s)
    s = re.sub(r"〔未释字\s*U\+[0-9A-Fa-f]+〕", " ", s)
    if _OPENCC_T2S is not None:
        try:
            s = _OPENCC_T2S.convert(s)
        except Exception:
            pass
    s = s.translate(_CHAR_VARIANTS)
    for src, dst in _PHRASE_VARIANTS:
        if src in s:
            s = s.replace(src, dst)
    return s


def _cjk_runs(norm_text: str) -> list[str]:
    return re.findall(r"[\u4e00-\u9fff0-9]+", norm_text)


def build_ngram_tokens(text: str) -> list[str]:
    """将归一文本切为字符 2-gram 与 3-gram 序列（短词保留单字/双字），供 SQLite FTS5 索引。"""
    norm = normalize_for_rag(text)
    tokens: list[str] = []
    for run in _cjk_runs(norm):
        n = len(run)
        if n == 1:
            tokens.append(run)
            continue
        for i in range(n - 1):
            tokens.append(run[i : i + 2])
        for i in range(n - 2):
            tokens.append(run[i : i + 3])
    return tokens


_PURE_NUM_MARKER_RE = re.compile(r"^[一二三四五六七八九十百千零〇廿卅卌之卷第上下左右篇目0-9]+$")


def _is_topic_heading(line: str) -> bool:
    """识别《宋史·职官志》与《宋会要》中的独立官署/门目小标题行。"""
    s = line.strip()
    if not s or len(s) < 2 or len(s) > 22:
        return False
    if s.startswith("◎") or _COMPILATION_TAG_RE.match(s):
        return False
    if any(ch in _NON_HEADING_PUNCT for ch in s):
        return False
    norm = normalize_for_rag(s).strip()
    if len(norm) < 2 or _PURE_NUM_MARKER_RE.match(norm):
        return False
    # 排除纯纪年短行
    if _EXPLICIT_REIGN_RE.match(norm) or _IMPLICIT_YEAR_HEAD_RE.match(norm) or _SAME_YEAR_CONT_RE.match(norm):
        return False
    if norm.startswith(("诏", "是月", "是岁", "以上", "旧置", "旧制", "国初", "宋初")):
        return False
    return True


def _stitch_huiyao_lines(raw_text: str) -> list[str]:
    """拼接《宋会要辑稿》转录本中被硬换行切断的同一自然段，保留小目与编年条目边界。"""
    raw_lines = [ln.strip() for ln in (raw_text or "").splitlines()]
    stitched: list[str] = []
    buf = ""
    for ln in raw_lines:
        if not ln:
            if buf:
                stitched.append(buf)
                buf = ""
            continue
        if _COMPILATION_TAG_RE.match(ln) or _is_topic_heading(ln):
            if buf:
                stitched.append(buf)
                buf = ""
            stitched.append(ln)
            continue
        if not buf:
            buf = ln
            continue
        # 若上一行已自然收束（句末标点），开启新编年条；否则视为同句断行拼接
        if buf[-1] in _SENT_END_CHARS:
            stitched.append(buf)
            buf = ln
        else:
            buf = buf + ln
    if buf:
        stitched.append(buf)
    return stitched


def _split_long_paragraph(para: str, max_chars: int = 620, overlap_chars: int = 120) -> list[str]:
    """对超长自然段按句号切分并保留适度重叠，绝不改写句内原字。"""
    if len(para) <= max_chars:
        return [para]
    sents = [s for s in re.split(r"(?<=[。！？；])", para) if s]
    if len(sents) <= 1:
        out = []
        step = max(200, max_chars - overlap_chars)
        for i in range(0, len(para), step):
            out.append(para[i : i + max_chars])
            if i + max_chars >= len(para):
                break
        return out
    chunks: list[str] = []
    cur = ""
    for sent in sents:
        if cur and len(cur) + len(sent) > max_chars:
            chunks.append(cur)
            # 取尾部若干整句做上下文重叠
            tail = cur[-overlap_chars:] if len(cur) > overlap_chars else cur
            dot = tail.find("。")
            overlap = tail[dot + 1 :] if 0 <= dot < len(tail) - 1 else tail
            cur = overlap + sent
        else:
            cur += sent
    if cur:
        chunks.append(cur)
    return chunks


class _ChronologyStateMachine:
    """同卷同小目内的两宋年号继承状态机。"""

    def __init__(self) -> None:
        self.reset()

    def reset(self) -> None:
        self.active_reign: str = ""
        self.active_year: int | None = None

    def observe(self, raw_para: str) -> tuple[str, int | None, int | None, int]:
        """返回 `(reign_hint, year_start, year_end, year_inferred)`。"""
        norm = normalize_for_rag(raw_para)
        explicit_years: list[int] = []
        reigns_seen: list[str] = []

        for m in _EXPLICIT_REIGN_RE.finditer(norm):
            r_name, y_tok = m.group(1), m.group(2)
            base, span = REIGN_INFO[r_name]
            reigns_seen.append(r_name)
            if y_tok in ("初", "中", "末", "间"):
                explicit_years.extend([base, base + span - 1])
                self.active_reign = r_name
                self.active_year = base
            else:
                n = parse_cn_int(y_tok)
                if n is not None and 1 <= n <= span + 3:
                    yr = base + n - 1
                    explicit_years.append(yr)
                    self.active_reign = r_name
                    self.active_year = yr

        if explicit_years:
            r_label = "、".join(dict.fromkeys(reigns_seen))[:32]
            return r_label, min(explicit_years), max(explicit_years), 0

        # 段首省年号但有“某年某月…”且当前有激活年号
        if self.active_reign:
            m_imp = _IMPLICIT_YEAR_HEAD_RE.match(norm)
            if m_imp:
                n = parse_cn_int(m_imp.group(1))
                base, span = REIGN_INFO[self.active_reign]
                if n is not None and 1 <= n <= span + 2:
                    yr = base + n - 1
                    self.active_year = yr
                    return self.active_reign, yr, yr, 1
            if self.active_year is not None and _SAME_YEAR_CONT_RE.match(norm):
                return self.active_reign, self.active_year, self.active_year, 1

        return "", None, None, 0


def iter_songshi_passages(songshi_jsonl: Path, sections: set[str]) -> list[dict[str, Any]]:
    """解析《宋史》指定志（如 `{'职官', '食货', '选举'}`）为结构化段落列表。"""
    passages: list[dict[str, Any]] = []
    with songshi_jsonl.open("r", encoding="utf-8") as f:
        for line in f:
            rec = json.loads(line)
            if rec.get("book") != "宋史":
                continue
            sec = str(rec.get("section") or "").strip()
            if sec not in sections:
                continue
            vol = int(rec.get("volume") or 0)
            vol_title = f"卷{vol}·{sec}志"
            raw_text = str(rec.get("text") or "")
            topic = sec
            sub_banner = ""
            chrono = _ChronologyStateMachine()
            seq = 0
            for raw_line in raw_text.splitlines():
                s = raw_line.strip()
                if not s:
                    continue
                if s.startswith("◎"):
                    sub_banner = s.lstrip("◎").strip()
                    chrono.reset()
                    continue
                if _is_topic_heading(s):
                    topic = s
                    chrono.reset()
                    continue
                reign_hint, y0, y1, y_inf = chrono.observe(s)
                for chunk in _split_long_paragraph(s):
                    seq += 1
                    head_topic = topic or sub_banner or sec
                    citation_label = f"《宋史》卷{vol}〈{sub_banner or (sec + '志')}·{head_topic}〉"
                    passages.append({
                        "book_code": f"songshi_{sec}",
                        "book_title": "宋史",
                        "section": sec,
                        "volume_num": vol,
                        "volume_title": vol_title,
                        "seq_in_volume": seq,
                        "topic": head_topic,
                        "compilation_tag": sub_banner,
                        "citation_label": citation_label,
                        "reign_hint": reign_hint,
                        "year_start": y0,
                        "year_end": y1,
                        "year_inferred": y_inf,
                        "raw_text": chunk,
                        "has_unresolved_char": int("〔未释字" in chunk),
                        "has_editorial_note": int("【校记】" in chunk or ")[" in chunk),
                        "source_url": str(rec.get("url") or ""),
                    })
    return passages


def iter_huiyao_passages(huiyao_revised_jsonl: Path, sections: set[str]) -> list[dict[str, Any]]:
    """解析《宋会要辑稿》（2026-10-30 修订版全卷）指定门类为编年结构化段落列表。"""
    passages: list[dict[str, Any]] = []
    with huiyao_revised_jsonl.open("r", encoding="utf-8") as f:
        for line in f:
            rec = json.loads(line)
            vk = rec.get("volume_key") or ["", 0]
            sec = str(vk[0] if vk else "").strip()
            if sec not in sections:
                continue
            vol = int(vk[1]) if len(vk) > 1 and isinstance(vk[1], int) else 0
            vol_title = str(rec.get("title") or f"{sec}{vol}").strip()
            lines = _stitch_huiyao_lines(str(rec.get("text") or ""))
            topic = vol_title
            comp_tag = ""
            chrono = _ChronologyStateMachine()
            seq = 0
            for ln in lines:
                m_comp = _COMPILATION_TAG_RE.match(ln)
                if m_comp:
                    comp_tag = m_comp.group(1)
                    chrono.reset()
                    continue
                if _is_topic_heading(ln):
                    topic = ln
                    chrono.reset()
                    continue
                reign_hint, y0, y1, y_inf = chrono.observe(ln)
                for chunk in _split_long_paragraph(ln):
                    seq += 1
                    citation_label = f"《宋会要辑稿》{vol_title}〈{topic}〉"
                    passages.append({
                        "book_code": f"huiyao_{sec}",
                        "book_title": "宋会要辑稿",
                        "section": sec,
                        "volume_num": vol,
                        "volume_title": vol_title,
                        "seq_in_volume": seq,
                        "topic": topic,
                        "compilation_tag": comp_tag,
                        "citation_label": citation_label,
                        "reign_hint": reign_hint,
                        "year_start": y0,
                        "year_end": y1,
                        "year_inferred": y_inf,
                        "raw_text": chunk,
                        "has_unresolved_char": int("〔未释字" in chunk),
                        "has_editorial_note": int("【校记】" in chunk or ")[" in chunk),
                        "source_url": str(rec.get("source_url") or ""),
                    })
    return passages


def build_ancient_rag_db(
    corpus_root: Path,
    out_db_path: Path,
    *,
    songshi_sections: set[str] | None = None,
    huiyao_sections: set[str] | None = None,
    overwrite: bool = False,
) -> dict[str, Any]:
    """离线构建只读古籍 RAG 旁路 SQLite 索引库（绝不触碰正式结果库或旧 `expanded-1020.db`）。"""
    ss_secs = songshi_sections or {"职官", "食货", "选举"}
    hy_secs = huiyao_sections or {"职官", "食货", "仪制", "选举"}

    songshi_jsonl = corpus_root / "corpus.jsonl"
    huiyao_jsonl = corpus_root / "修订版" / "corpus.jsonl"
    if not songshi_jsonl.exists():
        raise FileNotFoundError(f"未找到宋史语料：{songshi_jsonl}")
    if not huiyao_jsonl.exists():
        raise FileNotFoundError(f"未找到宋会要修订版语料：{huiyao_jsonl}")

    if out_db_path.exists():
        if not overwrite:
            raise FileExistsError(f"目标索引库已存在（传 overwrite=True 方可重建）：{out_db_path}")
        out_db_path.unlink()
    out_db_path.parent.mkdir(parents=True, exist_ok=True)

    all_passages = iter_songshi_passages(songshi_jsonl, ss_secs) + iter_huiyao_passages(huiyao_jsonl, hy_secs)

    conn = sqlite3.connect(str(out_db_path))
    try:
        conn.executescript(
            """
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;

            CREATE TABLE rag_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE rag_passages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                book_code TEXT NOT NULL,
                book_title TEXT NOT NULL,
                section TEXT NOT NULL,
                volume_num INTEGER NOT NULL,
                volume_title TEXT NOT NULL,
                seq_in_volume INTEGER NOT NULL,
                topic TEXT NOT NULL,
                topic_norm TEXT NOT NULL,
                compilation_tag TEXT NOT NULL,
                citation_label TEXT NOT NULL,
                reign_hint TEXT NOT NULL,
                year_start INTEGER,
                year_end INTEGER,
                year_inferred INTEGER NOT NULL DEFAULT 0,
                raw_text TEXT NOT NULL,
                norm_text TEXT NOT NULL,
                has_unresolved_char INTEGER NOT NULL DEFAULT 0,
                has_editorial_note INTEGER NOT NULL DEFAULT 0,
                source_url TEXT NOT NULL
            );

            CREATE INDEX idx_rag_vol_seq ON rag_passages(book_code, volume_title, seq_in_volume);
            CREATE INDEX idx_rag_topic_norm ON rag_passages(topic_norm);
            CREATE INDEX idx_rag_years ON rag_passages(year_start, year_end);

            CREATE VIRTUAL TABLE rag_fts USING fts5(
                topic_grams,
                body_grams,
                content='',
                tokenize='unicode61'
            );
            """
        )

        with conn:
            for p in all_passages:
                topic_norm = normalize_for_rag(p["topic"])
                norm_text = normalize_for_rag(p["raw_text"])
                cur = conn.execute(
                    """
                    INSERT INTO rag_passages (
                        book_code, book_title, section, volume_num, volume_title, seq_in_volume,
                        topic, topic_norm, compilation_tag, citation_label,
                        reign_hint, year_start, year_end, year_inferred,
                        raw_text, norm_text, has_unresolved_char, has_editorial_note, source_url
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        p["book_code"], p["book_title"], p["section"], p["volume_num"],
                        p["volume_title"], p["seq_in_volume"], p["topic"], topic_norm,
                        p["compilation_tag"], p["citation_label"], p["reign_hint"],
                        p["year_start"], p["year_end"], p["year_inferred"],
                        p["raw_text"], norm_text, p["has_unresolved_char"],
                        p["has_editorial_note"], p["source_url"],
                    ),
                )
                pid = cur.lastrowid
                t_grams = " ".join(build_ngram_tokens(f"{p['volume_title']} {p['topic']} {p['reign_hint']}"))
                b_grams = " ".join(build_ngram_tokens(p["raw_text"]))
                conn.execute(
                    "INSERT INTO rag_fts(rowid, topic_grams, body_grams) VALUES (?, ?, ?)",
                    (pid, t_grams, b_grams),
                )

            by_book: dict[str, int] = {}
            dated_cnt = 0
            inferred_cnt = 0
            for p in all_passages:
                by_book[p["book_code"]] = by_book.get(p["book_code"], 0) + 1
                if p["year_start"] is not None:
                    dated_cnt += 1
                if p["year_inferred"]:
                    inferred_cnt += 1
            summary = {
                "total_passages": len(all_passages),
                "dated_passages": dated_cnt,
                "inferred_reign_passages": inferred_cnt,
                "by_book_code": by_book,
            }
            conn.execute(
                "INSERT INTO rag_meta(key, value) VALUES ('summary', ?)",
                (json.dumps(summary, ensure_ascii=False),),
            )
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")
        conn.execute("PRAGMA journal_mode = DELETE;")
        return summary
    finally:
        conn.close()


def _extract_snippet(raw_text: str, query_phrases: list[str], window: int = 240) -> str:
    """围绕最密集命中位置截取逐字原文摘要（绝不改写原文字符）。"""
    if len(raw_text) <= window:
        return raw_text
    norm_raw = normalize_for_rag(raw_text)
    best_pos = 0
    for ph in sorted(query_phrases, key=len, reverse=True):
        if len(ph) < 2:
            continue
        idx = norm_raw.find(ph)
        if idx >= 0:
            # 近似映射回原文字偏移
            ratio = idx / max(1, len(norm_raw))
            best_pos = int(ratio * len(raw_text))
            break
    start = max(0, min(len(raw_text) - window, best_pos - window // 3))
    end = min(len(raw_text), start + window)
    prefix = "…" if start > 0 else ""
    suffix = "…" if end < len(raw_text) else ""
    return f"{prefix}{raw_text[start:end]}{suffix}"


def _normalize_book_filter(book: str) -> set[str] | None:
    b = (book or "").strip().lower()
    if not b or b == "all":
        return None
    mapping = {
        "songshi": {"songshi_职官", "songshi_食货", "songshi_选举"},
        "宋史": {"songshi_职官", "songshi_食货", "songshi_选举"},
        "songshi_zhiguan": {"songshi_职官"},
        "宋史职官志": {"songshi_职官"},
        "职官志": {"songshi_职官"},
        "songshi_shihuo": {"songshi_食货"},
        "宋史食货志": {"songshi_食货"},
        "huiyao": {"huiyao_职官", "huiyao_食货", "huiyao_仪制", "huiyao_选举"},
        "宋会要": {"huiyao_职官", "huiyao_食货", "huiyao_仪制", "huiyao_选举"},
        "宋会要辑稿": {"huiyao_职官", "huiyao_食货", "huiyao_仪制", "huiyao_选举"},
        "huiyao_zhiguan": {"huiyao_职官"},
        "宋会要职官": {"huiyao_职官"},
        "huiyao_shihuo": {"huiyao_食货"},
        "宋会要食货": {"huiyao_食货"},
    }
    if b in mapping:
        return mapping[b]
    if "宋史" in b and "职官" in b:
        return {"songshi_职官"}
    if "宋史" in b and "食货" in b:
        return {"songshi_食货"}
    if "宋史" in b:
        return {"songshi_职官", "songshi_食货", "songshi_选举"}
    if "会要" in b and "职官" in b:
        return {"huiyao_职官"}
    if "会要" in b and "食货" in b:
        return {"huiyao_食货"}
    if "会要" in b:
        return {"huiyao_职官", "huiyao_食货", "huiyao_仪制", "huiyao_选举"}
    return None


def search_ancient_sources(
    db_path: Path,
    query: str,
    *,
    entity_hint: str = "",
    year_hint: int | None = None,
    book: str = "",
    locator: str = "",
    limit: int = 8,
) -> dict[str, Any]:
    """在《宋史》与《宋会要辑稿》旁路索引库中执行多路结构化检索与重排。"""
    q = (query or "").strip()
    eh = (entity_hint or "").strip()
    loc = (locator or "").strip()
    if not q and not eh:
        return {"ok": False, "error": "query 与 entity_hint 不能同时为空", "matches": []}
    if not db_path or not db_path.exists():
        return {"ok": False, "error": f"古籍 RAG 索引库不存在：{db_path}", "matches": []}

    # 自动从查询串中提取显式年号纪年作为辅助 year_hint（若调用方未显式传 year_hint）
    auto_year = year_hint
    if auto_year is None:
        _, y0, y1, _ = _ChronologyStateMachine().observe(f"{q} {loc}")
        if y0 is not None and y1 is not None and y1 - y0 <= 4:
            auto_year = (y0 + y1) // 2

    combined_q = " ".join(x for x in (eh, q, loc) if x)
    norm_q = normalize_for_rag(combined_q)
    # 将纯纪年表达剥离后的“实体与制度动作核心词”，防止常见年号把无关官署挤进前排
    content_only_q = _EXPLICIT_REIGN_RE.sub(" ", norm_q)
    content_only_q = re.sub(r"[一二三四五六七八九十百零〇元正腊闰]+(?:年|月|日)", " ", content_only_q)
    content_phrases = [p for p in _cjk_runs(content_only_q) if len(p) >= 2]
    phrases = [p for p in _cjk_runs(norm_q) if len(p) >= 2]
    norm_eh = normalize_for_rag(eh) if eh else ""
    eh_core = norm_eh[:2] if len(norm_eh) >= 3 else norm_eh
    norm_loc = normalize_for_rag(loc) if loc else ""

    content_grams = list(dict.fromkeys(build_ngram_tokens(f"{eh} {content_only_q}")))[:40]
    grams = list(dict.fromkeys([*content_grams, *build_ngram_tokens(combined_q)]))[:52]
    if not grams:
        return {"ok": True, "query": q, "total_candidates": 0, "matches": []}

    allowed_books = _normalize_book_filter(book)
    cap = max(1, min(int(limit or 8), 15))

    with closing(sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        cand_rows: list[sqlite3.Row] = []
        seen_ids: set[int] = set()

        def _fetch_fts(fts_query: str, lim: int) -> None:
            if not fts_query:
                return
            sql = """
                SELECT p.*, bm25(rag_fts, 2.2, 1.0) AS bm25_raw
                FROM rag_fts
                JOIN rag_passages p ON p.id = rag_fts.rowid
                WHERE rag_fts MATCH ?
            """
            params: list[Any] = [fts_query]
            if allowed_books:
                placeholders = ",".join("?" for _ in allowed_books)
                sql += f" AND p.book_code IN ({placeholders})"
                params.extend(sorted(allowed_books))
            sql += f" ORDER BY bm25_raw ASC LIMIT {int(lim)}"
            for row in conn.execute(sql, params).fetchall():
                if row["id"] not in seen_ids:
                    cand_rows.append(row)
                    seen_ids.add(row["id"])

        # 第一通道：仅用非纪年的实体/制度关键词召回，防止“大中祥符八年”之类年号淹没目标机构段落
        if content_grams:
            _fetch_fts(" OR ".join(f'"{g}"' for g in content_grams), 120)
        # 第二通道：若有 entity_hint，定向拉取正文或小目包含该实体的全部段落（按 BM25 / 卷序）
        if norm_eh and len(norm_eh) >= 2:
            eh_grams = list(dict.fromkeys(build_ngram_tokens(norm_eh)))[:8]
            if eh_grams:
                _fetch_fts(" AND ".join(f'"{g}"' for g in eh_grams), 80)
        # 第三通道：全量词项补充召回
        _fetch_fts(" OR ".join(f'"{g}"' for g in grams), 80)

        # 第四通道：小目精确命中补充
        if norm_eh and len(norm_eh) >= 2:
            extra_sql = "SELECT p.*, -6.0 AS bm25_raw FROM rag_passages p WHERE p.topic_norm LIKE ?"
            extra_params: list[Any] = [f"%{norm_eh}%"]
            if allowed_books:
                placeholders = ",".join("?" for _ in allowed_books)
                extra_sql += f" AND p.book_code IN ({placeholders})"
                extra_params.extend(sorted(allowed_books))
            extra_sql += " ORDER BY p.seq_in_volume ASC LIMIT 30"
            for er in conn.execute(extra_sql, extra_params).fetchall():
                if er["id"] not in seen_ids:
                    cand_rows.append(er)
                    seen_ids.add(er["id"])

        scored: list[tuple[float, sqlite3.Row]] = []
        for r in cand_rows:
            bm25_score = max(0.0, -float(r["bm25_raw"] or 0.0))
            score = bm25_score * 0.65
            p_norm = r["norm_text"]
            t_norm = r["topic_norm"]

            # 1) 非纪年核心短语在正文与小目中的命中加权（显著高于纪年词）
            content_hit = False
            for ph in content_phrases:
                w = min(9.0, len(ph) * 2.0)
                if ph in p_norm:
                    score += w
                    content_hit = True
                if ph in t_norm:
                    score += w * 1.4
                    content_hit = True

            for ph in phrases:
                if ph in content_phrases:
                    continue
                w = min(3.5, len(ph) * 0.7)
                if ph in p_norm:
                    score += w

            # 2) entity_hint 命中机构专目或正文强锚定（未命中目标实体核心字根的无关官署降权）
            eh_matched = False
            if norm_eh:
                if t_norm == norm_eh:
                    score += 20.0
                    eh_matched = True
                elif norm_eh in t_norm or (len(t_norm) >= 2 and t_norm in norm_eh):
                    score += 13.0
                    eh_matched = True
                if norm_eh in p_norm:
                    score += 14.0
                    eh_matched = True
                elif eh_core and len(eh_core) >= 2 and (eh_core in p_norm or eh_core in t_norm):
                    score += 5.0
                    eh_matched = True
                if not eh_matched:
                    score -= 18.0

            # 3) locator 卷次/篇目过滤加权
            if norm_loc:
                v_norm = normalize_for_rag(f"{r['volume_title']} {r['compilation_tag']} {r['topic']}")
                if norm_loc in v_norm:
                    score += 10.0

            # 4) 目标年份窗口加权（仅对命中实体或核心制度词的段落生效，避免无关官署仅凭同年上榜）
            y0, y1 = r["year_start"], r["year_end"]
            if auto_year is not None and y0 is not None and y1 is not None and (eh_matched or content_hit or not norm_eh):
                dist = 0 if (y0 <= auto_year <= y1) else min(abs(auto_year - y0), abs(auto_year - y1))
                if dist == 0:
                    score += 14.0
                elif dist <= 2:
                    score += 8.0
                elif dist <= 6:
                    score += 3.5

            # 5) 门类默认优先级：职官门略高于食货/仪制/选举
            if r["section"] == "职官":
                score += 2.0

            scored.append((score, r))

        scored.sort(key=lambda pair: (-pair[0], pair[1]["id"]))
        matches: list[dict[str, Any]] = []
        for sc, r in scored[:cap]:
            y0, y1 = r["year_start"], r["year_end"]
            year_str = ""
            if y0 is not None and y1 is not None:
                year_str = f"{y0}" if y0 == y1 else f"{y0}–{y1}"
                if r["year_inferred"]:
                    year_str += "（同卷上文年号推算）"
            quality_notes: list[str] = []
            if r["has_unresolved_char"]:
                quality_notes.append("含未释字占位符")
            if r["has_editorial_note"]:
                quality_notes.append("含底本校记")
            matches.append({
                "passage_id": int(r["id"]),
                "citation_label": r["citation_label"],
                "book": r["book_title"],
                "section": r["section"],
                "volume_title": r["volume_title"],
                "topic": r["topic"],
                "compilation_tag": r["compilation_tag"],
                "reign_hint": r["reign_hint"],
                "year_hint": year_str,
                "score": round(sc, 2),
                "snippet": _extract_snippet(r["raw_text"], [norm_eh, *phrases] if norm_eh else phrases),
                "char_length": len(r["raw_text"]),
                "quality_notes": quality_notes,
            })

    return {
        "ok": True,
        "query": q,
        "entity_hint": eh,
        "resolved_year_hint": auto_year,
        "total_candidates": len(scored),
        "matches": matches,
        "usage_hint": "若需引用某条古籍作为修订依据或查看《会要》省年号上下文，请调用 read_ancient_passage(passage_id=...) 阅读完整原文及相邻编年条。",
    }


def read_ancient_passage(
    db_path: Path,
    passage_id: int,
    *,
    neighbor_window: int = 1,
) -> dict[str, Any]:
    """读取单条古籍完整原文，并携带同卷前后 `neighbor_window` 条相邻编年段落。"""
    if not db_path or not db_path.exists():
        return {"ok": False, "error": f"古籍 RAG 索引库不存在：{db_path}"}
    win = max(0, min(int(neighbor_window or 0), 3))
    with closing(sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        target = conn.execute("SELECT * FROM rag_passages WHERE id = ?", (int(passage_id),)).fetchone()
        if target is None:
            return {"ok": False, "error": f"未找到 passage_id={passage_id}"}
        neighbors = conn.execute(
            """
            SELECT id, seq_in_volume, topic, compilation_tag, citation_label,
                   reign_hint, year_start, year_end, year_inferred, raw_text,
                   has_unresolved_char, has_editorial_note
            FROM rag_passages
            WHERE book_code = ? AND volume_title = ?
              AND seq_in_volume BETWEEN ? AND ?
            ORDER BY seq_in_volume ASC
            """,
            (
                target["book_code"],
                target["volume_title"],
                max(1, int(target["seq_in_volume"]) - win),
                int(target["seq_in_volume"]) + win,
            ),
        ).fetchall()

    def _fmt_row(r: sqlite3.Row) -> dict[str, Any]:
        y0, y1 = r["year_start"], r["year_end"]
        y_str = ""
        if y0 is not None and y1 is not None:
            y_str = f"{y0}" if y0 == y1 else f"{y0}–{y1}"
            if r["year_inferred"]:
                y_str += "（同卷上文年号推算）"
        return {
            "passage_id": int(r["id"]),
            "is_target": int(r["id"]) == int(passage_id),
            "seq_in_volume": int(r["seq_in_volume"]),
            "topic": r["topic"],
            "compilation_tag": r["compilation_tag"],
            "citation_label": r["citation_label"],
            "reign_hint": r["reign_hint"],
            "year_hint": y_str,
            "raw_text": r["raw_text"],
            "has_unresolved_char": bool(r["has_unresolved_char"]),
            "has_editorial_note": bool(r["has_editorial_note"]),
        }

    return {
        "ok": True,
        "passage_id": int(target["id"]),
        "citation_label": target["citation_label"],
        "book": target["book_title"],
        "section": target["section"],
        "volume_title": target["volume_title"],
        "topic": target["topic"],
        "raw_text": target["raw_text"],
        "source_url": target["source_url"],
        "context_passages": [_fmt_row(r) for r in neighbors],
        "editorial_disclaimer": "电子转录修订底本（未经同版影印逐字定本核勘）；新增 Citations 时 quotation 须从 raw_text 逐字摘录。",
    }


def _strip_for_quote_verify(s: str) -> str:
    norm = normalize_for_rag(s)
    return "".join(_cjk_runs(norm))


def verify_quote_in_texts(quotation: str, candidate_texts: list[str], *, verbatim: bool = False) -> bool:
    """校验模型拟写入的古籍 `quotation` 是否真实出自本会话已检索到的原文集合（支持 `…`/`...` 节引）。"""
    q = (quotation or "").strip()
    if not q:
        return False
    parts = [p.strip() for p in re.split(r"(?:…+|\.{3,})", q) if p.strip()]
    stripped_parts = parts if verbatim else [_strip_for_quote_verify(p) for p in parts]
    if not stripped_parts or not all(stripped_parts):
        return False
    norm_corpora = candidate_texts if verbatim else [_strip_for_quote_verify(t) for t in candidate_texts if t]
    for corp in norm_corpora:
        pos = 0
        ok = True
        for sp in stripped_parts:
            idx = corp.find(sp, pos)
            if idx < 0:
                ok = False
                break
            pos = idx + len(sp)
        if ok:
            return True
    return False


if __name__ == "__main__":  # pragma: no cover - CLI 构建入口
    import argparse

    parser = argparse.ArgumentParser(description="构建《宋史》+《宋会要辑稿》体例感知古籍 RAG 旁路索引库")
    parser.add_argument(
        "--corpus-root",
        type=Path,
        default=Path("data/historical_sources/song_officials"),
        help="song_officials 语料根目录",
    )
    parser.add_argument(
        "--out-db",
        type=Path,
        default=Path("data/runtime/historical_sources_rag.db"),
        help="输出旁路 SQLite 路径",
    )
    parser.add_argument("--overwrite", action="store_true", help="允许覆盖已存在的旁路 RAG 索引库")
    args = parser.parse_args()
    stats = build_ancient_rag_db(args.corpus_root, args.out_db, overwrite=args.overwrite)
    print(json.dumps(stats, ensure_ascii=False, indent=2))
