"""Build institution/office record comparisons; source databases are read-only.

Rendering uses a shared contract. Reviewed cases use explicit adapters; other
objects enter an unreviewed queue, never an automatic historical-event merger.
"""

import argparse
import hashlib
import json
from pathlib import Path
import sqlite3
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
DB = ROOT / "data/database/song_bureaucracy_entries_ch1t12.db"
SANSI = HERE.parent / "sansi-first-layer"
sys.path.insert(0, str(ROOT))
from vis.backend.normalize_times import normalize_time


def legacy_display(record):
    """Reconstruct the old evolution lane's marker rule, not its full layout.

    Sources: evolution_model.js eventGlyphType/buildLane/classifyOffAxis and
    evolution_layout.js detailOnly and evolution_renderer.js marker drawing.
    Viewport clipping and chain geometry are
    deliberately not inferred from a single database row.
    """
    event_type = record["event_type"]
    marker = {"establish": "establish", "restore": "establish", "abolish": "abolish"}.get(event_type, "record")
    time = normalize_time(record["time"])
    if event_type == "affiliation_change":
        placement, label = "structure", "主线跳过；归入结构信息带"
        marker = "affiliation_change"
    elif time.time_type == "pre_song":
        placement, label, marker = "detail_only", "宋前信息 · 仅保留详情", "none"
    elif time.time_type in ("undated", "unresolved"):
        placement = "off_axis"
        marker = "record"
        label = {"undated": "时间未明（轴外）", "unresolved": "时间待解析（轴外）"}[time.time_type]
    else:
        placement, label = "lane", "挂载对象的事件标记"
    return dict(marker=marker, placement=placement, label=label, time_kind=time.time_type,
                lifecycle_effect=record.get("lifecycle_effect", "ignore"),
                basis="evolution_model.js / evolution_layout.js / evolution_renderer.js；符号与分流规则示意，未复原视窗及整条存续线")

# These are explicit case judgments, not a keyword classifier for other entities.
CORE = {
    787: ("SS-PREHISTORY", "名称源流", "906 年只记名称源流，不能作为宋代三司机构的设置时间。"),
    788: ("SS-EARLY", "三司统合建制", "沿置说明宋初已有该建制；不把时期记载转成精确设置日期。"),
    789: ("SS-983-SPLIT", "三司统合建制", "三司分为三部各治。三条参与关系共同表达这一次分治。"),
    790: ("SS-993-REUNITE", "三司统合建制", "三司条明确记五月合并；三部条将分治期记至十月，两个来源主张都保留。"),
    791: ("SS-993-RENAME", "三司的名称与组织配置", "总计司条明确说改名。保持此阶段身份连续，不能只据 deactivate 字段画成三司灭亡。"),
    792: ("SS-1003-REUNITE", "三司统合建制", "记录三部重新统合。六月丁亥由三部条补足；同年七月的勾院合并是另一件事。"),
    793: ("SS-1082-END", "三司统合建制及其职事", "原文同时支持罢三司与职事转移。接收方是既存的尚书省户部 E1368。"),
}
LATER = {
    1105: ("L2", "三部勾院", "盐铁、户部二勾院合并；改变的是所属勾院组合。"),
    1106: ("L2", "三部勾院", "三部勾院合为三司勾院；不能将勾院合并当作三司本体合并。"),
    1107: ("L2", "三部勾院", "再次分为盐铁、度支、户部勾院，属于下级机构结构变化。"),
    1108: ("L2", "三部勾院", "三部勾院合为三司都勾院，保留为下级结构事件候选。"),
    1109: ("L2", "三部勾院", "五月分为三部勾院，与同月三部合为三司分别记事；同年同月不足以合并事件。"),
    1110: ("L2", "三部勾院", "十二月二十五日分为三部勾院；三司本体分治是二十四日，不能混成一个日期。"),
    1111: ("L2", "三部勾院", "复并三部勾院为三司都勾院；变化对象是勾院。"),
    1112: ("L2", "三部勾院", "复分为三部勾院；变化对象是勾院。"),
    1113: ("L2", "三部勾院", "七月十六日三部勾院合一，与六月丁亥三部统合分开记录。"),
    1114: ("L2", "三部勾院", "三勾院合为三司都勾院；staffing_change 字段在此对应机构结构，不是官职员额。"),
    1163: ("L2", "征欠司", "三部各置征欠司，是下级机构设置。"),
    1166: ("L2", "征欠司／蠲纳司", "下级机构避讳改名，不能画成三司改名。"),
    1167: ("L2", "蠲纳司／理欠司", "下级机构改名，保留其名称变化，后续核定对应关系段。"),
    1175: ("L2", "三部凭由司", "合置三司都凭由司，合并主体是下级凭由司。"),
    1179: ("L2", "都理欠司、都凭由司", "两个下级机构合并；不能将 merge 字段直接当成三司合并。"),
    1185: ("L2", "勾簿司", "原文的始置指勾簿司；三司只是该记录的挂载对象。"),
    1194: ("L2", "承受御宝凭由司", "在三司设置下级机构；与入内内侍省的前后关系需在第二层进一步核定。"),
    1196: ("L2", "河渠司", "始置的是河渠司。不能在三司主线上标成三司于此年新设。"),
    1202: ("L2", "推勘院", "始置的是掌理三司狱案的推勘院，属于下级机构记录。"),
    1207: ("L3", "推勘官", "复置的是官职／差遣；应检查编制隶属，不能画成三司复置。"),
    1211: ("L3", "三司勾当公事官", "始置的是官职，后续同名专职官的职分差异也需保留。"),
    1214: ("L2", "粮料院", "粮料院一分为三；这是下级机构分合。"),
    1252: ("L2", "帐司勾院磨勘提举司", "始置的是所属机构；对应关系何时起始仍需结合关系与原文核定。"),
    1253: ("L2", "帐司勾院磨勘提举司", "罢废的是帐司勾院磨勘提举司。三司的 preserve 字段也表明此记录不结束三司自身存续。"),
    1263: ("L2", "金耀门书库", "创置的是金耀门书库，保留到下级机构层次。"),
    6453: ("L2", "左藏库与三司的隶属关系", "曾隶三司是关系记载；开始日期未详，不据宋前期直接画精确起点。"),
    6531: ("L2", "祗候库与三司的隶属关系", "先后隶属提供相对顺序；元丰改制前这一时间口径尚须核定。"),
    6548: ("L2", "布库与三司的隶属关系", "建隆元年是原文所记布库设置时间；是否等于隶属三司起点，需另行核定。"),
    6579: ("L2", "都商税院与三司的隶属关系", "先后隶属三司、都提举市易司、太府寺；保留先后次序，不凭空补起讫年。"),
    6598: ("L2", "都提举市易司与三司的隶属关系", "原引文只载先后隶三司、太府寺，未载本记录的精确日期；日期证据待核。"),
    6817: ("L2", "在京粮料院与三司的隶属关系", "先后统辖是一条关系记载，不能转为三司本体变化；关系起讫待核。"),
    7831: ("L2", "西染院与三司的隶属关系", "原文为分隶，可能涉及多重管理；关系性质与时间均待第二层核定。"),
    7911: ("L2", "南、北作坊与三司的隶属关系", "先后隶属的记录涉及两作坊，不能预先当作一条已核定的连续关系段。"),
    7977: ("L2", "作坊物料库与三司的隶属关系", "先后隶属的关系记录，保留元丰前后转属线索；确切起讫待核。"),
    8055: ("L2", "弓弩院与三司的隶属关系", "开宝九年明确用于弓弩院始置；与隶属关系起点是否一致，后续核定。"),
    15149: ("L3", "大将与三司的编制隶属", "大将归三司为衙职，属于机构与官职的关系；不能解释为三司机构自身存废。"),
}
DIRECT = {
    "SS-EARLY": [788], "SS-PREHISTORY": [787],
    "SS-983-SPLIT": [789], "SS-993-REUNITE": [790],
    "SS-993-RENAME": [791, 806, 825], "SS-994-SPLIT": [807],
    "SS-1003-REUNITE": [792], "SS-1082-END": [793],
}
PARTICIPANTS = {
    "SS-983-SPLIT": [794, 798, 802],
    "SS-993-REUNITE": [795, 799, 803],
    "SS-994-SPLIT": [796, 800, 804],
    "SS-1003-REUNITE": [797, 801, 805],
    "SS-1082-END": [2741],
}
RESULT_TEXT = {
    "SS-EARLY": ("宋初", "沿置 · 已有建制", "时期证据；始置时间未详", "保留已存在状态；不画精确设置点。"),
    "SS-983-SPLIT": ("983 · 三月七日", "分为三部各治", "1 条本体记录 ＋ 3 条参与边 → 1 次分治", "第一统合阶段结束；标出盐铁、度支、户部各治。"),
    "SS-993-REUNITE": ("993 · 五月二十一日", "三部又合为三司", "合一边界有来源差异", "第二统合阶段开始，五月至十月的统合状态保留争议标识。"),
    "SS-993-RENAME": ("993 · 十月十六日", "改名总计司", "同一阶段连续；兼有组织调整", "在连续阶段上标名称变化；保留总计度司异称。"),
    "SS-994-SPLIT": ("994 · 十二月二十四日", "总计司再分三部", "从总计司 TP807 补入", "第二统合阶段结束；不能因记录挂在总计司而漏画。"),
    "SS-1003-REUNITE": ("1003 · 六月丁亥", "重合为一司", "三部仍作为分部存在", "第三统合阶段开始；三部独立主司地位结束，不等于实体灭亡。"),
    "SS-1082-END": ("1082 · 五月", "罢三司，职事归户部", "接收方：尚书省户部 E1368", "结束第三统合阶段，并标职事转移；不把三司画成改名户部。"),
    "SS-PREHISTORY": ("906 · 三月", "三司名称源流", "唐代前史；不是宋代设置", "放在前史旁注，不延长宋代机构的存续线。"),
}


def build_sansi():
    case = json.loads((SANSI / "data.json").read_text())
    conn = sqlite3.connect(DB.resolve().as_uri() + "?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    focal = [dict(r) for r in conn.execute("SELECT * FROM Timepoints WHERE entity_id=406 ORDER BY id")]
    assert len(focal) == 43 and {r["id"] for r in focal} == CORE.keys() | LATER.keys()
    records = []
    supplementary_ids = {i for ids in [*DIRECT.values(), *PARTICIPANTS.values()] for i in ids} - CORE.keys()
    supplementary = [dict(conn.execute("SELECT * FROM Timepoints WHERE id=?", (i,)).fetchone()) for i in sorted(supplementary_ids)]
    for r in focal + supplementary:
        tid = r["id"]
        entity = dict(conn.execute("SELECT id,title,type FROM Entities WHERE id=?", (r["entity_id"],)).fetchone())
        r.update(entity=entity, origin="focal" if r["entity_id"] == 406 else "supplement")
        r["citations"] = [dict(v) for v in conn.execute("SELECT * FROM Citations WHERE target_table='Timepoints' AND target_id=? ORDER BY id", (tid,))]
        if tid in CORE or tid in LATER:
            dest, obj, reason = (CORE | LATER)[tid]
            r.update(destinations=[dest], actual_object=obj, reason=reason, role="直接记录")
            r["route_status"] = "后续层次候选；未完成关系段核定" if tid in LATER else "第一层案例判断"
            if tid in LATER and LATER[tid][0]=='L2':
                r['route_status']='已完成第二层初审；可画段、单端点和待核项分别保留'
        else:
            direct = [eid for eid, ids in DIRECT.items() if tid in ids]
            related = [eid for eid, ids in PARTICIPANTS.items() if tid in ids]
            r.update(destinations=direct + related, actual_object=entity["title"], role="补充直接记录" if direct else "参与者对照记录")
            r["reason"] = "与三司记录共同对照，不增加独立事件次数。"
            if tid == 807:
                r["reason"] = "994 年分治记在总计司名下，三司的 43 条时间点没有对应日期的直接记录；补入这次本体变化。"
            elif tid in (806, 825):
                r["reason"] = "总计司名下的改名记录补足身份连续与日期；和 TP791 对应同一次改名。"
            r["route_status"] = "第一层案例补证"
        r["old_glyph"] = {"establish": "▲ 设置", "restore": "▲ 设置／复置", "abolish": "▼ 罢废", "affiliation_change": "本体事件带跳过"}.get(r["event_type"], "○ 一般记录")
        records.append(r)
    results = []
    context = {"id": "SS-PREHISTORY", "evidence": ["Q906"], "assertion": CORE[787][2], "kind": "name_origin_context"}
    for event in case["events"] + [context]:
        eid = event["id"]
        date, title, subtitle, drawing = RESULT_TEXT[eid]
        results.append(dict(event, date_label=date, title=title, subtitle=subtitle, drawing=drawing,
                            direct_ids=DIRECT[eid], participant_ids=PARTICIPANTS.get(eid, []),
                            category="change" if eid not in ("SS-EARLY", "SS-PREHISTORY") else "state" if eid == "SS-EARLY" else "context"))
    for dest, dimension, title, subtitle in (("L2", "institution_structure", "下级机构相关", "33 条 · 第二层候选"), ("L3", "office_staffing", "官职与编制相关", "3 条 · 第三层候选")):
        ids = [tid for tid, item in LATER.items() if item[0] == dest]
        results.append(dict(id=dest, category="later", dimension=dimension, date_label="待后续整理", title=title, subtitle=subtitle,
                            direct_ids=ids, participant_ids=[], evidence=[], source_relationship_ids=[],
                            assertion="完成了记录去向判别；尚未完成第二、三层的事件组织、关系类型与关系段起讫核定。",
                            drawing="保留原记录供后续层次使用；本轮不生成已核定的隶属存续线。"))
        if dest=='L2':
            results[-1].update(date_label='第二层已初审',subtitle='33 条均有去向 · 查看第二层数据',
                assertion='已补查75条候选关系和专条；完成66个对象初审。10段可绘关系、12个单端点及待核项分别保存。',
                drawing='从页首“第二层下属机构”进入同屏审查；每项独立给出关系绘图条件和原文依据。')
    relationship_ids = sorted({rid for event in results for rid in event.get("source_relationship_ids", [])})
    relationships = []
    for rid in relationship_ids:
        r = dict(conn.execute("SELECT * FROM Relationships WHERE id=?", (rid,)).fetchone())
        assert r["subject_id"] in {v["id"] for v in records} and r["object_id"] in {v["id"] for v in records}
        r["citations"] = [dict(v) for v in conn.execute("SELECT * FROM Citations WHERE target_table='Relationships' AND target_id=? ORDER BY id", (rid,))]
        relationships.append(r)
    conn.close()
    assert len([v for v in results if v["category"] == "change"]) == 6
    assert len([v for v in records if v["origin"] == "focal" and v["destinations"][0] == "L2"]) == 33
    assert len([v for v in records if v["origin"] == "focal" and v["destinations"][0] == "L3"]) == 3
    # Evidence snippets are context, never an implicit direct-event membership union.
    source_entries = json.loads((SANSI / "source-entries.json").read_text())
    for q in case["evidence"]:
        entry = next(v for v in source_entries if v["id"] == q["entry_id"])
        source = entry["text"] if q["field"] == "text" else entry["fields"][q["field"]]
        assert q["quotation"] in source, q["id"]
    return dict(schema_version=2, id="E406", focus=dict(id=406, title="三司", type="机构"), status="已整理案例，保留待定项",
                initial_selection=dict(type="record", id=1253),
                scope="三司 E406 的全部 43 条时间点与第一层案例的对照；后两层仅判别记录去向",
                account="43 条 ＝ 5 条本体变化 ＋ 1 条沿置 ＋ 1 条前史 ＋ 36 条后两层相关",
                supplement_note="5 次 ＋ 总计司补入 1 次 ＝ 第一层 6 次变化",
                footer="33条下级相关记录已接入第二层初审页面；3条官职编制记录仍待第三层核定。格子数表示原时间点数。",
                counts=dict(focal=43, focal_changes=5, early_state=1, prehistory=1, later_institutions=33, later_offices=3, supplemented_changes=1, changes=6),
                records=records, results=results, relationships=relationships, evidence=case["evidence"],
                provenance=dict(source_db=str(DB.relative_to(ROOT)), curated_case_sha256=hashlib.sha256((SANSI / "data.json").read_bytes()).hexdigest(),
                                database_access="read_only", mapping_method="explicit case judgments; no automatic record clustering", created_on="2026-09-10"))


def read_object(entity_id):
    conn = sqlite3.connect(DB.resolve().as_uri() + "?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    row = conn.execute("SELECT id,title,type FROM Entities WHERE id=?", (entity_id,)).fetchone()
    if not row:
        raise ValueError(f"Entity E{entity_id} does not exist")
    entity = dict(row)
    records = []
    for row in conn.execute("SELECT * FROM Timepoints WHERE entity_id=? ORDER BY id", (entity_id,)):
        r = dict(row)
        r.update(entity=entity, origin="focal", destinations=["UNREVIEWED"], actual_object="待依据原文判定", role="原始记录",
                 reason="挂载对象与事件类型只提供索引；实际变化对象、事件归并和历史身份尚待判读。",
                 route_status="未判读；不生成已确认事件")
        r["citations"] = [dict(c) for c in conn.execute("SELECT * FROM Citations WHERE target_table='Timepoints' AND target_id=?", (r["id"],))]
        r["old_glyph"] = {"establish": "▲ 设置", "restore": "▲ 设置／复置", "abolish": "▼ 罢废", "affiliation_change": "本体事件带跳过"}.get(r["event_type"], "○ 一般记录")
        records.append(r)
    # Full connected relations are retained separately from reviewed event edges.
    relations = []
    for row in conn.execute("SELECT r.*,a.entity_id source_entity,b.entity_id target_entity,e.title source_title,f.title target_title FROM Relationships r JOIN Timepoints a ON a.id=r.subject_id JOIN Timepoints b ON b.id=r.object_id JOIN Entities e ON e.id=a.entity_id JOIN Entities f ON f.id=b.entity_id WHERE a.entity_id=? OR b.entity_id=? ORDER BY r.id", (entity_id, entity_id)):
        r = dict(row)
        r["citations"] = [dict(c) for c in conn.execute("SELECT * FROM Citations WHERE target_table='Relationships' AND target_id=?", (r["id"],))]
        relations.append(r)
    conn.close()
    return entity, records, relations


def build_unreviewed(entity_id):
    entity, records, relations = read_object(entity_id)
    n = len(records)
    fields = "机构沿革、下级机构、编制与职事" if entity["type"] == "机构" else "官职沿革、品秩、官职性质、员额、编制隶属与职事"
    return dict(schema_version=2, id=f"E{entity_id}", focus=entity, status="原始数据已载入；未判读",
                account=f"{n} 条原始时间点 → {n} 条待判读；已确认事件数未定", supplement_note="",
                footer=f"本对象尚未整理。判读维度：{fields}。原类型、属性、关系与引用均保留；不按同年或同类型自动归并。",
                records=records, relationships=[], raw_relationships=relations, evidence=[],
                results=[dict(id="UNREVIEWED", category="pending", title="待判读", date_label="事件数未定", subtitle=f"{n} 条原记录保留",
                              direct_ids=[r["id"] for r in records], participant_ids=[], evidence=[], source_relationship_ids=[],
                              assertion=f"需核定{fields}；当前还没有经过证据审核的整理结果。", drawing="保留原始数据，不推断精确日期、连续存续或身份延续。")],
                provenance=dict(source_db=str(DB.relative_to(ROOT)), database_access="read_only", mapping_method="unreviewed identity mapping"))


def build_zongji(sansi):
    entity, raw, raw_relations = read_object(410)
    ids = ["SS-993-RENAME", "SS-994-SPLIT"]
    results = [dict(r) for r in sansi["results"] if r["id"] in ids]
    required_ids = {tid for r in results for tid in r["direct_ids"] + r["participant_ids"]}
    records = []
    for original in sansi["records"]:
        if original["id"] not in required_ids:
            continue
        r = dict(original)
        r["origin"] = "focal" if r["entity_id"] == 410 else "supplement"
        r["role"] = "直接记录" if r["entity_id"] == 410 else "关联对照记录"
        if r["id"] == 807:
            r["reason"] = "该记录直接记载总计司再分三部，形成一次分治事件；三条参与边共同保存参与机构。"
        records.append(r)
    for r in results:
        if r["id"] == "SS-994-SPLIT":
            r["subtitle"] = "1 条本体记录 ＋ 3 条参与边 → 1 次分治"
    return dict(schema_version=2, id="E410", focus=entity, status="据三司案例交叉核定",
                account="3 条时间点 → 2 次变化：2 条改名记载归入同一事件，另有 1 次分治",
                supplement_note="三司 TP791 是改名前名称下的对照记录；两条日期精度不同的改名记载共同保留。",
                footer="总计司与三司在明确改名的阶段保持身份连续；数据库的两个实体记录继续保留。",
                records=records, results=results, evidence=[q for q in sansi["evidence"] if any(q["id"] in r["evidence"] for r in results)],
                relationships=[r for r in sansi["relationships"] if any(r["id"] in result.get("source_relationship_ids", []) for result in results)],
                raw_relationships=raw_relations, provenance=sansi["provenance"])


def build_sansi_office():
    case = build_unreviewed(429)
    case.update(status="官职适配示例；按现有引文判读", account="3 条时间点 → 1 次罢废 ＋ 1 条员额／职事配置 ＋ 1 条前史",
                supplement_note="“咸平六年后专设一使”按时期配置保留，不制造精确设置点。",
                footer="本例的研究对象是官职。员额来自原文“专设一使”；品秩未载，不能补造。时期配置与官职罢废分别表达。")
    specs = [
        (828, "OFF-NAME", "context", "唐天复元年闰六月（901）", "三司使名称始见", "名称前史", "名称始见不等于宋代官职设置。", "前史旁注，不补宋代存续线。"),
        (829, "OFF-CONFIG", "configuration", "咸平六年后（1003 后）", "专设一使，总领三部", "员额 1 · 职事配置", "原文为咸平六年后；保留时期精度，不能当作精确设置日。", "员额 1 与总领三部的职事放在同一时期配置中。"),
        (830, "OFF-END", "change", "元丰五年五月（1082）", "罢三司使", "官职罢废", "该罢废直接作用于三司使官职；与三司机构被罢是不同对象的相关事实。", "终止有据的官职存续；与机构变化可关联，不能混作同一对象。"),
    ]
    results = []
    for tid, rid, category, date, title, subtitle, assertion, drawing in specs:
        record = next(r for r in case["records"] if r["id"] == tid)
        record.update(destinations=[rid], actual_object="三司使官职" if tid != 828 else "三司使名称", reason=assertion, route_status="按现有引文判读", role="直接记录")
        result = dict(id=rid, category=category, kind="abolish" if tid == 830 else category,
                      date_label=date, title=title, subtitle=subtitle, assertion=assertion, drawing=drawing,
                      direct_ids=[tid], participant_ids=[], evidence=[], source_relationship_ids=[])
        if tid == 829:
            result["configuration"] = dict(staff_quota=1, grade=None, office_nature="总领三部的官职；财政长官", source="TP829 原文“专设一使”")
        results.append(result)
    case["results"] = results
    return case


def validate_case(case):
    records = {r["id"]: r for r in case["records"]}
    results = {r["id"]: r for r in case["results"]}
    assert len(records) == len(case["records"]) and len(results) == len(case["results"])
    for record in records.values():
        assert record["destinations"] and all(dest in results for dest in record["destinations"])
        for dest in record["destinations"]:
            result = results[dest]
            assert record["id"] in result["direct_ids"] + result["participant_ids"]
    for result in results.values():
        assert all(tid in records for tid in result["direct_ids"] + result["participant_ids"])
        assert all(q in {e["id"] for e in case["evidence"]} for q in result["evidence"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--inline-output", type=Path)
    parser.add_argument("--entity-id", type=int, action="append", default=[], help="Include another institution or office as an unreviewed case")
    parser.add_argument("--output-dir", type=Path, default=HERE, help="Where to save the standalone program and comparison JSON")
    args = parser.parse_args()
    sansi = build_sansi()
    cases = [sansi, build_zongji(sansi), build_sansi_office()]
    for eid in dict.fromkeys(args.entity_id):
        if f"E{eid}" not in {c["id"] for c in cases}:
            cases.append(build_unreviewed(eid))
    for case in cases:
        for record in case["records"]:
            record["legacy_display"] = legacy_display(record)
        validate_case(case)
    data = dict(schema_version=2, cases=cases)
    args.output_dir.mkdir(parents=True, exist_ok=True)
    (args.output_dir / "comparison-data.json").write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    encoded = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    fragment = (HERE / "comparison.template.html").read_text().replace("__COMPARISON_DATA__", encoded)
    assert "__COMPARISON_DATA__" not in fragment
    standalone = '<!doctype html>\n<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>职官与机构 · 记录整理对照</title><style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#fbfaf7}</style></head><body>\n' + fragment + '\n</body></html>\n'
    (args.output_dir / "index.html").write_text(standalone)
    if args.inline_output:
        args.inline_output.parent.mkdir(parents=True, exist_ok=True)
        args.inline_output.write_text(fragment)
    print(json.dumps(dict(cases=[dict(focus=c["focus"], focal_records=sum(r["origin"] == "focal" for r in c["records"])) for c in cases], standalone=str(args.output_dir / "index.html")), ensure_ascii=False))
