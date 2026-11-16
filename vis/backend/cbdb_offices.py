"""CBDB（中国历代人物传记资料库）宋代官名对接与任官记录，只读。

对接规则（只做字面匹配，不做推断）：
1. 实体名与 CBDB 宋代官名（繁转简）全同；
2. 否则与某个宋代官名的别名全同，且该别名不少于 3 字、只对应一个官名、不与任何正名重名。
返回该官名下的任官记录（人名、起止年、出处），按起始年份排序。
"""
from __future__ import annotations

from collections import defaultdict
from contextlib import closing
from pathlib import Path
import sqlite3
import threading

SONG_DYNASTY = 15
SONG_YEARS = (960, 1279)
MAX_POSTINGS = 300

# CBDB 收录 Hartwell 宋代任官数据时，未记职衔的以机构名充当官名，并在注中写明
HARTWELL_NOTE = "Hartwell defined the office as"
# 机构的明确职衔：只认这两种字面组合
TITLED_PATTERNS = ("判{}公事", "同判{}公事")

# POSTED_TO_OFFICE_DATA 各字段的中文说明，以及编码字段对应的代码表（表名、键、中文名列）
POSTING_FIELDS = [
    ("c_personid", "人物", ("BIOG_MAIN", "c_personid", "c_name_chn")),
    ("c_office_id", "任职处（官名代码）", ("OFFICE_CODES", "c_office_id", "c_office_chn")),
    ("c_posting_id", "任官记录号", None),
    ("c_sequence", "序次", None),
    ("c_firstyear", "始年", None),
    ("c_fy_nh_code", "始年年号", ("NIAN_HAO", "c_nianhao_id", "c_nianhao_chn")),
    ("c_fy_nh_year", "始年年号年数", None),
    ("c_fy_range", "始年范围", ("YEAR_RANGE_CODES", "c_range_code", "c_range_chn")),
    ("c_fy_intercalary", "始年闰月", None),
    ("c_fy_month", "始年月", None),
    ("c_fy_day", "始年日", None),
    ("c_fy_day_gz", "始年日干支", ("GANZHI_CODES", "c_ganzhi_code", "c_ganzhi_chn")),
    ("c_lastyear", "终年", None),
    ("c_ly_nh_code", "终年年号", ("NIAN_HAO", "c_nianhao_id", "c_nianhao_chn")),
    ("c_ly_nh_year", "终年年号年数", None),
    ("c_ly_range", "终年范围", ("YEAR_RANGE_CODES", "c_range_code", "c_range_chn")),
    ("c_ly_intercalary", "终年闰月", None),
    ("c_ly_month", "终年月", None),
    ("c_ly_day", "终年日", None),
    ("c_ly_day_gz", "终年日干支", ("GANZHI_CODES", "c_ganzhi_code", "c_ganzhi_chn")),
    ("c_appt_code", "任命方式", ("APPOINTMENT_CODES", "c_appt_code", "c_appt_desc_chn")),
    ("c_assume_office_code", "到任情况", ("ASSUME_OFFICE_CODES", "c_assume_office_code", "c_assume_office_desc_chn")),
    ("c_inst_code", "机构", None),
    ("c_inst_name_code", "机构名", ("SOCIAL_INSTITUTION_NAME_CODES", "c_inst_name_code", "c_inst_name_hz")),
    ("c_office_category_id", "官职类别", ("OFFICE_CATEGORIES", "c_office_category_id", "c_category_desc_chn")),
    ("c_dy", "朝代", ("DYNASTIES", "c_dy", "c_dynasty_chn")),
    ("c_source", "出处", ("TEXT_CODES", "c_textid", "c_title_chn")),
    ("c_pages", "卷页", None),
    ("c_notes", "注", None),
    ("c_created_by", "录入者", None),
    ("c_created_date", "录入日期", None),
    ("c_modified_by", "修改者", None),
    ("c_modified_date", "修改日期", None),
]


def _converter():
    """构建繁体转简体转换函数（优先使用 OpenCC `t2s`，未安装时平滑退回恒等函数）。

    Returns:
        接收字符串并返回转换后字符串的可调用对象。
    """
    try:
        import opencc  # 繁转简；未安装时退回原文比对
        convert = opencc.OpenCC("t2s").convert
        return lambda text: convert(text or "")
    except Exception:  # noqa: BLE001
        return lambda text: text or ""


def find_cbdb_database(root: Path) -> Path | None:
    """在仓库 `data/external/cbdb/` 目录下按文件名排序查找最新的 CBDB SQLite 数据库文件。

    Args:
        root: 仓库根目录路径。

    Returns:
        最新 `cbdb_*.sqlite3` 文件路径；未找到时返回 None。
    """
    folder = root / "data/external/cbdb"
    candidates = sorted(folder.glob("cbdb_*.sqlite3")) if folder.exists() else []
    return candidates[-1] if candidates else None


class CbdbOffices:
    """中国历代人物传记资料库（CBDB）宋代官职匹配与任官记录只读查询服务。"""
    def __init__(self, path: Path | None, convert=None):
        """初始化 CBDB 官职查询器并配置惰性名称索引与线程锁。

        Args:
            path: CBDB SQLite 文件路径或 None。
            convert: 可选自定义繁转简函数。
        """
        self.path = path
        self.convert = convert or _converter()
        self._index = None
        self._lock = threading.Lock()

    @property
    def enabled(self) -> bool:
        """判断本地 CBDB 数据库文件是否已配置且实际存在。

        Returns:
            CBDB 可用时返回 True，否则返回 False。
        """
        return bool(self.path and Path(self.path).exists())

    def _connect(self):
        """以 URI 只读模式打开 CBDB SQLite 数据库连接，并在退出上下文时自动关闭句柄。

        Returns:
            包装了 `sqlite3.Row` 只读连接的 `closing` 上下文管理器。
        """
        connection = sqlite3.connect(f"file:{self.path}?mode=ro", uri=True)
        connection.row_factory = sqlite3.Row
        return closing(connection)

    def index(self):
        """惰性构建并缓存宋代（`c_dy=15`）官职简体正名与别名到 `c_office_id` 的映射索引。

        Returns:
            三元组 `(by_name, alternates, names)`，分别为正名索引、别名索引与原始简体名映射。
        """
        with self._lock:
            if self._index is None:
                by_name, alternates, names = defaultdict(set), defaultdict(set), {}
                with self._connect() as connection:
                    rows = connection.execute(
                        "SELECT c_office_id, c_office_chn, coalesce(c_office_chn_alt, '') AS alt FROM OFFICE_CODES WHERE c_dy = ?",
                        (SONG_DYNASTY,),
                    ).fetchall()
                for row in rows:
                    name = self.convert((row["c_office_chn"] or "").strip())
                    if not name:
                        continue
                    names[row["c_office_id"]] = name
                    by_name[name].add(row["c_office_id"])
                    for alias in str(row["alt"]).replace("；", ";").split(";"):
                        alias = self.convert(alias.strip())
                        if len(alias) >= 3 and alias != name:
                            alternates[alias].add(row["c_office_id"])
                unique_alternates = {
                    alias: ids for alias, ids in alternates.items()
                    if len({names[i] for i in ids}) == 1 and alias not in by_name
                }
                self._index = (dict(by_name), unique_alternates, names)
            return self._index

    def match(self, title: str):
        """按实体名称匹配 CBDB 宋代官职（优先精确正名匹配，其次不少于三字的别名匹配）。

        Args:
            title: 辞典官职或机构实体名称。

        Returns:
            命中时返回含 `'kind'`、`'officeIds'`、`'names'` 的匹配字典，未命中返回 None。
        """
        by_name, alternates, names = self.index()
        name = (title or "").strip()
        if name in by_name:
            ids = by_name[name]
            return {"kind": "exact", "officeIds": sorted(ids), "names": sorted({names[i] for i in ids})}
        if name in alternates:
            ids = alternates[name]
            return {"kind": "alias", "officeIds": sorted(ids), "names": sorted({names[i] for i in ids})}
        return None

    def entity_payload(self, entity_id: int, title: str) -> dict:
        """查询指定实体对应的 CBDB 官职匹配信息、历年任官统计及任官人物明细列表（自动并入“判／同判+该名+公事”关联职衔）。

        Args:
            entity_id: 结果库实体 ID。
            title: 实体名称。

        Returns:
            可直接序列化返回前端 CBDB 面板的响应字典。
        """
        if not self.enabled:
            return {"enabled": False, "entityId": entity_id}
        matched = self.match(title)
        if not matched:
            return {"enabled": True, "entityId": entity_id, "title": title, "match": None}
        # 并入“判／同判 + 该名 + 公事”的明确职衔（CBDB 中常与以机构名代官名的记录分列）
        by_name = self.index()[0]
        titled = sorted({pattern.format(name) for name in matched["names"] for pattern in TITLED_PATTERNS} & by_name.keys())
        office_ids = sorted(set(matched["officeIds"]).union(*(by_name[name] for name in titled)))
        placeholders = ",".join("?" * len(office_ids))
        with self._connect() as connection:
            rows = connection.execute(
                f"""SELECT p.c_personid, p.c_posting_id, p.c_office_id, b.c_name_chn, p.c_firstyear, p.c_lastyear, p.c_pages,
                           t.c_title_chn AS source, o.c_office_chn AS office
                    FROM POSTED_TO_OFFICE_DATA p
                    JOIN BIOG_MAIN b ON b.c_personid = p.c_personid
                    JOIN OFFICE_CODES o ON o.c_office_id = p.c_office_id
                    LEFT JOIN TEXT_CODES t ON t.c_textid = p.c_source
                    WHERE p.c_office_id IN ({placeholders})""",
                office_ids,
            ).fetchall()
        postings = []
        for row in rows:
            first = row["c_firstyear"] if row["c_firstyear"] and row["c_firstyear"] > 0 else None
            last = row["c_lastyear"] if row["c_lastyear"] and row["c_lastyear"] > 0 else None
            years = [year for year in (first, last) if year]
            source = self.convert((row["source"] or "").strip())
            postings.append({
                "personId": row["c_personid"],
                "postingId": row["c_posting_id"],
                "officeId": row["c_office_id"],
                "person": self.convert(row["c_name_chn"] or ""),
                "first": first,
                "last": last,
                "office": self.convert(row["office"] or ""),
                "source": "" if source in {"", "未知", "未詳"} else source,
                "pages": (row["c_pages"] or "").strip(),
                "outsideSong": bool(years) and (max(years) < SONG_YEARS[0] or min(years) > SONG_YEARS[1]),
            })
        postings.sort(key=lambda item: (item["first"] or item["last"] or 99999, item["person"]))
        dated = [item for item in postings if item["first"] or item["last"]]
        song_years = [year for item in dated if not item["outsideSong"] for year in (item["first"], item["last"]) if year]
        return {
            "enabled": True,
            "entityId": entity_id,
            "title": title,
            "match": {"kind": matched["kind"], "names": matched["names"], "titled": titled},
            "total": len(postings),
            "people": len({item["personId"] for item in postings}),
            "dated": len(dated),
            "firstYear": min(song_years) if song_years else None,
            "lastYear": max(song_years) if song_years else None,
            "postings": dated[:MAX_POSTINGS],
            "truncated": len(dated) > MAX_POSTINGS,
            "source": "CBDB 中国历代人物传记资料库（" + Path(self.path).stem.replace("cbdb_", "") + " 版）",
        }

    def posting_record(self, posting_id: int, office_id: int) -> dict:
        """读取单条 CBDB 任官记录在 `POSTED_TO_OFFICE_DATA` 中的原始非空字段（保留原字形不做繁简转换，并附挂代码表释义）。

        Args:
            posting_id: CBDB 任官记录 ID（`c_posting_id`）。
            office_id: CBDB 官职代码 ID（`c_office_id`）。

        Returns:
            包含任官记录主键与非空字段释义列表的字典。
        """
        if not self.enabled:
            return {"enabled": False}
        with self._connect() as connection:
            row = connection.execute(
                "SELECT * FROM POSTED_TO_OFFICE_DATA WHERE c_posting_id = ? AND c_office_id = ?", (posting_id, office_id)
            ).fetchone()
            if row is None:
                raise ValueError(f"CBDB 无此任官记录: {posting_id}/{office_id}")
            fields = []
            for column, label, code in POSTING_FIELDS:
                value = row[column] if column in row.keys() else None
                if value is None or str(value).strip() in {"", "0"}:
                    continue
                meaning = None
                if code:
                    table, key, name = code
                    found = connection.execute(f"SELECT {name} FROM {table} WHERE {key} = ?", (value,)).fetchone()
                    meaning = (found[0] or "").strip() if found else None
                fields.append({"column": column, "label": label, "value": value, "meaning": meaning or None})
            places = [
                {"value": item[0], "meaning": item[1]}
                for item in connection.execute(
                    """SELECT a.c_addr_id, c.c_name_chn FROM POSTED_TO_ADDR_DATA a
                       LEFT JOIN ADDR_CODES c ON c.c_addr_id = a.c_addr_id
                       WHERE a.c_posting_id = ? AND a.c_office_id = ?""", (posting_id, office_id)
                )
            ]
        notes = str(row["c_notes"] or "") if "c_notes" in row.keys() else ""
        return {
            "enabled": True,
            "table": "POSTED_TO_OFFICE_DATA",
            "remark": "CBDB 未记具体职衔，按 Hartwell 数据以机构名代官名（见本条注）。" if HARTWELL_NOTE in notes else None,
            "fields": fields,
            "places": places,
            "source": "CBDB 中国历代人物传记资料库（" + Path(self.path).stem.replace("cbdb_", "") + " 版）",
        }
