#!/usr/bin/env python3
"""生成并校验 100% 纯《宋代官制辞典》基准核验金标准（gold_checklist.json）。

所有正向事实（positive_facts）均强制校验 `evidence_quote` 为对应辞典词条原文的逐字子串，
确保 0 外部史料污染、100% 可复现、可审计。
"""

from __future__ import annotations

import json
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
BENCHMARK_PATH = BASE_DIR / "benchmark_entries.json"
GOLD_PATH = BASE_DIR / "gold_checklist.json"


def build_gold() -> dict:
    positive_facts = [
        # ==================== C1: 御药院家族 ====================
        {
            "id": "P01", "cluster": "C1_御药院", "kind": "event",
            "entity": ["御药院"], "year": 997,
            "strict_event_types": ["establish"], "strict_lifecycle": ["activate"],
            "entry_id": 578, "evidence_quote": "宋至道三年(997)始置",
            "desc": "御药院于至道三年(997)始置",
        },
        {
            "id": "P02", "cluster": "C1_御药院", "kind": "relation",
            "subject": ["入内内侍省", "入内省"], "object": ["御药院"],
            "relation_type": "上下级机构", "year": 997, "year_optional": True,
            "entry_id": 578, "evidence_quote": "初隶入内内侍省",
            "desc": "御药院初隶入内内侍省",
        },
        {
            "id": "P03", "cluster": "C1_御药院", "kind": "relation",
            "subject": ["殿中省"], "object": ["御药院", "内药局"],
            "relation_type": "上下级机构", "year": 1103,
            "entry_id": 578, "evidence_quote": "崇宁二年二月十二日，并入殿中省",
            "desc": "崇宁二年御药院归隶/并入殿中省",
        },
        {
            "id": "P04", "cluster": "C1_御药院", "kind": "relation",
            "subject": ["御药院"], "object": ["内药局"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改称"],
            "year": 1103,
            "entry_id": 2304, "evidence_quote": "崇宁二年五月九日，诏改御药院为内药局",
            "desc": "崇宁二年御药院改称内药局",
        },
        {
            "id": "P05", "cluster": "C1_御药院", "kind": "duty",
            "holders": ["尚药局", "御药院"], "keywords": ["供御汤药", "汤药"],
            "year": 1103, "year_optional": True,
            "entry_id": 2304, "evidence_quote": "因御药院供御汤药事划归尚药局",
            "desc": "1103年御药院供御汤药事划归尚药局",
        },
        {
            "id": "P06", "cluster": "C1_御药院", "kind": "duty",
            "holders": ["尚衣局", "御药院"], "keywords": ["供御衣", "御衣"],
            "year": 1103, "year_optional": True,
            "entry_id": 2304, "evidence_quote": "供御衣等事划归尚衣局",
            "desc": "1103年御药院供御衣等事划归尚衣局",
        },
        {
            "id": "P07", "cluster": "C1_御药院", "kind": "duty",
            "holders": ["内药局"], "keywords": ["香表", "夏药", "国信礼物", "殿试举人", "崇恩宫"],
            "year": 1103, "year_optional": True,
            "entry_id": 2304, "evidence_quote": "诸如崇恩宫等处供应及排办香表、国信礼物、殿试举人、赐臣僚夏药及其他历来由御药院承办事体，仍由内药局主管",
            "desc": "内药局保留排办香表/赐夏药等存留职事",
        },
        {
            "id": "P08", "cluster": "C1_御药院", "kind": "relation",
            "subject": ["内药局"], "object": ["御药院"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改称", "演变·复称", "演变·复置"],
            "year": 1126,
            "entry_id": 2304, "evidence_quote": "至靖康元年正月五日仍复御药院旧名与职事",
            "desc": "靖康元年正月五日内药局复旧名御药院",
        },
        {
            "id": "P09", "cluster": "C1_御药院", "kind": "relation",
            "subject": ["入内内侍省", "入内省"], "object": ["御药院"],
            "relation_type": "上下级机构", "year": 1126,
            "entry_id": 2303, "evidence_quote": "靖康元年正月五日依《元丰法》，仍归隶入内内侍省",
            "desc": "靖康元年御药院仍归隶入内内侍省",
        },
        {
            "id": "P10", "cluster": "C1_御药院", "kind": "relation",
            "subject": ["御药院"], "object": ["勾当御药院"],
            "relation_type": "编制隶属", "year": None,
            "entry_id": 583, "evidence_quote": "差遣名。隶御药院。",
            "desc": "勾当御药院隶属御药院编制",
        },
        {
            "id": "P11", "cluster": "C1_御药院", "kind": "relation",
            "subject": ["勾当御药院"], "object": ["干办御药院"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改称"],
            "year": None,
            "entry_id": 584, "evidence_quote": "南宋避高宗赵构讳，改称干办御药院",
            "desc": "南宋勾当御药院改称干办御药院",
        },
        {
            "id": "P12", "cluster": "C1_御药院", "kind": "relation",
            "subject": ["管勾御药院", "勾当御药院"], "object": ["主管御药院"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改称"],
            "year": None,
            "entry_id": 585, "evidence_quote": "南宋时，改管勾御药院为主管御药院",
            "desc": "南宋改管勾御药院为主管御药院",
        },
        {
            "id": "P13", "cluster": "C1_御药院", "kind": "alias",
            "entity": ["御药院"], "alias": "御药",
            "entry_id": 578, "evidence_quote": "①御药。",
            "desc": "御药院简称御药",
        },

        # ==================== C2: 市易务与榷货务家族 ====================
        {
            "id": "P14", "cluster": "C2_市易榷货", "kind": "relation",
            "subject": ["太府寺"], "object": ["在京榷货务", "榷货务"],
            "relation_type": "上下级机构", "year": None,
            "entry_id": 1621, "evidence_quote": "先后隶太府寺、尚书省左右司",
            "desc": "在京榷货务隶太府寺",
        },
        {
            "id": "P15", "cluster": "C2_市易榷货", "kind": "event",
            "entity": ["在京市易务"], "year": 1072,
            "strict_event_types": ["establish"], "strict_lifecycle": ["activate"],
            "entry_id": 2989, "evidence_quote": "五年三月二十六日创置在京市易务",
            "desc": "熙宁五年三月二十六日创置在京市易务",
        },
        {
            "id": "P16", "cluster": "C2_市易榷货", "kind": "relation",
            "subject": ["在京榷货务", "榷货务"], "object": ["在京市易西务下界", "市易西务下界", "市易务下界"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改称"],
            "year": 1072, "month": 7, "day": 5,
            "entry_id": 2994, "evidence_quote": "熙宁五年七月五日，改榷货务为市易务下界，并入在京市易务",
            "desc": "熙宁五年七月五日在京榷货务改称在京市易西务下界",
        },
        {
            "id": "P17", "cluster": "C2_市易榷货", "kind": "relation",
            "subject": ["在京市易务"], "object": ["在京市易西务下界", "市易西务下界", "市易务下界"],
            "relation_type": "上下级机构", "year": 1072,
            "entry_id": 2994, "evidence_quote": "并入在京市易务",
            "desc": "熙宁五年在京市易西务下界并入/隶属在京市易务",
        },
        {
            "id": "P18", "cluster": "C2_市易榷货", "kind": "relation",
            "subject": ["在京市易务"], "object": ["在京市易东务上界", "市易东务上界", "市易务上界"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改称"],
            "year": 1072,
            "entry_id": 2993, "evidence_quote": "以市易务为上界",
            "desc": "熙宁五年在京市易务称/改为在京市易东务上界",
        },
        {
            "id": "P19", "cluster": "C2_市易榷货", "kind": "relation",
            "subject": ["都提举市易司"], "object": ["在京市易务", "在京市易东务上界"],
            "relation_type": "上下级机构", "year": 1073,
            "entry_id": 2993, "evidence_quote": "熙宁六年十月二日，提举在京市易务司改为都提举市易司后，在京市易务仍旧，但隶于都提举市易司",
            "desc": "熙宁六年十月二日在京市易务隶于都提举市易司",
        },
        {
            "id": "P20", "cluster": "C2_市易榷货", "kind": "relation",
            "subject": ["在京市易西务下界", "市易西务下界", "市易务下界"], "object": ["在京榷货务", "榷货务"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改称", "演变·复称", "演变·复置"],
            "year": 1084,
            "entry_id": 2994, "evidence_quote": "元丰七年四月十二日，复为榷货务",
            "desc": "元丰七年四月十二日在京市易西务下界复为在京榷货务",
        },
        {
            "id": "P21", "cluster": "C2_市易榷货", "kind": "relation",
            "subject": ["在京市易东务上界", "市易东务上界"], "object": ["在京市易务"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改称", "演变·复称"],
            "year": 1084,
            "entry_id": 2993, "evidence_quote": "元丰七年四月十二日仍改为“在京市易务”",
            "desc": "元丰七年四月十二日在京市易东务上界复为在京市易务",
        },
        {
            "id": "P22", "cluster": "C2_市易榷货", "kind": "duty",
            "holders": ["在京市易西务下界"], "keywords": ["飞钱给券", "边籴", "飞钱"],
            "year": None,
            "entry_id": 2994, "evidence_quote": "掌飞钱给券，以通行边籴",
            "desc": "在京市易西务下界掌飞钱给券以通行边籴",
        },
        {
            "id": "P23", "cluster": "C2_市易榷货", "kind": "alias",
            "entity": ["在京榷货务"], "alias": "榷货务",
            "entry_id": 1621, "evidence_quote": "①榷货务。全称应为在京榷货务",
            "desc": "在京榷货务简称榷货务",
        },

        # ==================== C3: 左藏库家族 ====================
        {
            "id": "P24", "cluster": "C3_左藏库", "kind": "relation",
            "subject": ["三司"], "object": ["左藏库"],
            "relation_type": "上下级机构", "year": None,
            "entry_id": 2957, "evidence_quote": "后隶三司",
            "desc": "左藏库隶三司",
        },
        {
            "id": "P25", "cluster": "C3_左藏库", "kind": "relation",
            "subject": ["太府寺"], "object": ["左藏库"],
            "relation_type": "上下级机构", "year": None,
            "entry_id": 2957, "evidence_quote": "元丰后隶太府寺、户部",
            "desc": "元丰后左藏库隶太府寺",
        },
        {
            "id": "P26", "cluster": "C3_左藏库", "kind": "relation",
            "subject": ["左藏库"], "object": ["左藏南库"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·分拆", "演变·设属", "上下级机构"],
            "alt_relation_types": ["上下级机构"], "year": 1015,
            "entry_id": 2957, "evidence_quote": "大中祥符八年十二月二十五日，并生色匹帛、杂色匹帛二库为一库，左藏库分二库，即以左藏南库、左藏北库区分",
            "desc": "1015年左藏库分置北宋左藏南库、左藏北库",
        },
        {
            "id": "P27", "cluster": "C3_左藏库", "kind": "relation",
            "subject": ["左藏南库", "左藏库"], "object": ["左藏东库"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改称", "演变·改置"],
            "year": 1116,
            "entry_id": 2957, "evidence_quote": "政和六年新建左藏库二库南向东、西并立，遂改称左藏东库、左藏西库",
            "desc": "政和六年(1116)北宋左藏南北库改称左藏东库、西库",
        },
        {
            "id": "P28", "cluster": "C3_左藏库", "kind": "relation",
            "subject": ["御前桩管激赏库"], "object": ["左藏南库"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改称"],
            "years": [1162, 1163],
            "entry_id": 2964, "evidence_quote": "隆兴元年七月二十四日改御前桩管激赏库为左藏南库",
            "desc": "南宋御前桩管激赏库改称左藏南库(1162/1163)",
        },
        {
            "id": "P29", "cluster": "C3_左藏库", "kind": "relation",
            "subject": ["户部"], "object": ["左藏南库"],
            "relation_type": "上下级机构", "year": 1183,
            "entry_id": 2964, "evidence_quote": "淳熙十年六月二十八日始归隶户部",
            "desc": "淳熙十年(1183)左藏南库归隶户部",
        },
        {
            "id": "P30", "cluster": "C3_左藏库", "kind": "relation",
            "subject": ["左藏南库"], "object": ["左藏西上库"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改称"],
            "year": 1185,
            "entry_id": 2964, "evidence_quote": "淳熙十二年正月十三日改名左藏西上库",
            "desc": "淳熙十二年(1185)左藏南库改称左藏西上库",
        },
        {
            "id": "P31", "cluster": "C3_左藏库", "kind": "relation",
            "subject": ["左藏西上库"], "object": ["封桩下库"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改称"],
            "year": 1190,
            "entry_id": 2965, "evidence_quote": "光宗绍熙元年十月二日，改为封桩下库",
            "desc": "绍熙元年(1190)左藏西上库改称封桩下库",
        },
        {
            "id": "P32", "cluster": "C3_左藏库", "kind": "relation",
            "subject": ["尚书都司", "都司", "提领封桩上库所"], "object": ["封桩下库"],
            "relation_type": "上下级机构", "alt_relation_types": ["前后演变"], "year": 1214,
            "entry_id": 2966, "evidence_quote": "嘉定七年，并入提领封桩上库所，则由户部转隶尚书都司",
            "desc": "嘉定七年(1214)封桩下库并入提领封桩上库所、转隶尚书都司",
        },

        # ==================== C4: 太常礼院与审官西院 ====================
        {
            "id": "P33", "cluster": "C4_太常礼院", "kind": "relation",
            "subject": ["太常寺"], "object": ["太常礼院"],
            "relation_type": "上下级机构", "year": None,
            "entry_id": 809, "evidence_quote": "名义上隶太常寺",
            "desc": "太常礼院名义上隶太常寺",
        },
        {
            "id": "P34", "cluster": "C4_太常礼院", "kind": "event",
            "entity": ["太常礼院"], "year": 1082,
            "strict_event_types": ["abolish"], "strict_lifecycle": ["deactivate"],
            "entry_id": 809, "evidence_quote": "元丰五年五月行新制，罢礼院",
            "desc": "元丰五年五月(1082)罢太常礼院",
        },
        {
            "id": "P35", "cluster": "C4_太常礼院", "kind": "relation",
            "subject": ["太常礼院"], "object": ["同判太常礼院"],
            "relation_type": "编制隶属", "year": None,
            "entry_id": 809, "evidence_quote": "先后有判太常礼院、同判太常礼院、知太常礼院、同知太常礼院等差遣",
            "desc": "同判太常礼院为太常礼院编制官职",
        },
        {
            "id": "P36", "cluster": "C4_太常礼院", "kind": "relation",
            "subject": ["同判太常礼院", "同判院"], "object": ["同知太常礼院", "同知院"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改称"],
            "year": 1023,
            "entry_id": 811, "evidence_quote": "天圣元年四月辛丑：“同判太常礼院官为同知院。”",
            "desc": "天圣元年(1023)改同判太常礼院为同知太常礼院",
        },
        {
            "id": "P37", "cluster": "C4_太常礼院", "kind": "event",
            "entity": ["审官西院"], "year": 1070,
            "strict_event_types": ["establish"], "strict_lifecycle": ["activate"],
            "entry_id": 795, "evidence_quote": "北宋神宗熙宁三年五月始置",
            "desc": "熙宁三年五月(1070)始置审官西院",
        },
        {
            "id": "P38", "cluster": "C4_太常礼院", "kind": "relation",
            "subject": ["审官西院"], "object": ["尚书省吏部尚书右选", "吏部尚书右选", "尚书右选"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改置", "演变·改称"],
            "year": 1082,
            "entry_id": 795, "evidence_quote": "元丰五年五月行新官制，改为尚书省吏部尚书右选",
            "desc": "元丰五年五月(1082)审官西院改为尚书省吏部尚书右选",
        },
        {
            "id": "P39", "cluster": "C4_太常礼院", "kind": "relation",
            "subject": ["中书门下"], "object": ["审官西院"],
            "relation_type": "上下级机构", "year": None,
            "entry_id": 795, "evidence_quote": "审官西院隶中书门下",
            "desc": "审官西院隶中书门下",
        },
        {
            "id": "P40", "cluster": "C4_太常礼院", "kind": "duty",
            "holders": ["审官西院"], "keywords": ["武官磨勘", "磨勘", "差遣"],
            "year": None,
            "entry_id": 795, "evidence_quote": "掌阁门祗候、大使臣以上武官磨勘、差遣",
            "desc": "审官西院掌武官磨勘、差遣",
        },

        # ==================== C5: 东、西八作司家族 ====================
        {
            "id": "P41", "cluster": "C5_八作司", "kind": "relation",
            "subject": ["将作监"], "object": ["东、西八作司", "八作司"],
            "relation_type": "上下级机构", "year": None,
            "entry_id": 3286, "evidence_quote": "先后隶三司、提举在京诸司库务司、将作监",
            "desc": "东、西八作司隶将作监",
        },
        {
            "id": "P42", "cluster": "C5_八作司", "kind": "relation",
            "subject": ["都水监"], "object": ["街道司"],
            "relation_type": "上下级机构", "year": None,
            "entry_id": 3338, "evidence_quote": "官司名。隶都水监。",
            "desc": "街道司隶都水监",
        },
        {
            "id": "P43", "cluster": "C5_八作司", "kind": "event",
            "entity": ["街道司"], "year": 1038,
            "strict_event_types": ["abolish"], "strict_lifecycle": ["deactivate"],
            "entry_id": 3338, "evidence_quote": "宝元元年(1038)六月二十日罢",
            "desc": "宝元元年(1038)罢街道司",
        },
        {
            "id": "P44", "cluster": "C5_八作司", "kind": "relation",
            "subject": ["街道司"], "object": ["东、西八作司", "东西八作司"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·合并", "演变·并入"],
            "year": 1007,
            "entry_id": 3338, "evidence_quote": "北宋景德四年(1007)六月,街道司与东、西八作司合为一司",
            "desc": "景德四年六月(1007)街道司与东、西八作司合为一司",
        },
        {
            "id": "P45", "cluster": "C5_八作司", "kind": "relation",
            "subject": ["军器监"], "object": ["东、西广备指挥", "广备指挥"],
            "relation_type": "上下级机构", "year": 1073,
            "entry_id": 3267, "evidence_quote": "熙宁六年八月专隶于军器监",
            "desc": "熙宁六年八月(1073)东、西广备指挥专隶军器监",
        },
        {
            "id": "P46", "cluster": "C5_八作司", "kind": "alias",
            "entity": ["东、西广备指挥"], "alias": "广备指挥",
            "entry_id": 3267, "evidence_quote": "广备指挥、东西广备",
            "desc": "东、西广备指挥简称广备指挥",
        },

        # ==================== C6: 太史局与官阶对照 ====================
        {
            "id": "P47", "cluster": "C6_太史与官阶", "kind": "relation",
            "subject": ["秘书省"], "object": ["太史局"],
            "relation_type": "上下级机构", "year": None,
            "entry_id": 2120, "evidence_quote": "隶秘书省、提举所",
            "desc": "太史局隶秘书省",
        },
        {
            "id": "P48", "cluster": "C6_太史与官阶", "kind": "relation",
            "subject": ["司天监"], "object": ["太史局"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改称", "演变·改置"],
            "year": None,
            "entry_id": 2120, "evidence_quote": "至元丰新制，改司天监为太史局",
            "desc": "元丰新制改司天监为太史局",
        },
        {
            "id": "P49", "cluster": "C6_太史与官阶", "kind": "relation",
            "subject": ["太史局"], "object": ["天文院"],
            "relation_type": "上下级机构", "year": None,
            "entry_id": 2120, "evidence_quote": "所属官司有天文院、测验浑仪刻漏所、文德殿钟鼓院、印历所",
            "desc": "太史局所属官司含天文院",
        },
        {
            "id": "P50", "cluster": "C6_太史与官阶", "kind": "relation",
            "subject": ["国子监算学"], "object": ["太史局"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·并入", "演变·合并"],
            "year": 1110,
            "entry_id": 2120, "evidence_quote": "大观四年三月二日，国子监算学并入",
            "desc": "大观四年(1110)国子监算学并入太史局",
        },
        {
            "id": "P51", "cluster": "C6_太史与官阶", "kind": "relation",
            "subject": ["翰林天文局"], "object": ["太史局"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·并入", "演变·合并"],
            "year": 1129,
            "entry_id": 2120, "evidence_quote": "建炎三年四月十三日，翰林天文局并入",
            "desc": "建炎三年(1129)翰林天文局并入太史局",
        },
        {
            "id": "P52", "cluster": "C6_太史与官阶", "kind": "duty",
            "holders": ["太史局"], "keywords": ["观测天文", "历法", "天文"],
            "year": None,
            "entry_id": 2120, "evidence_quote": "观测天文，验算、考定历法",
            "desc": "太史局掌观测天文、考定历法",
        },
        {
            "id": "P53", "cluster": "C6_太史与官阶", "kind": "relation",
            "subject": ["给事中"], "object": ["通议大夫"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改置", "演变·改称"],
            "year": 1080, "year_optional": True,
            "entry_id": 4747, "evidence_quote": "元丰三年九月新订《元丰寄禄格》，以阶易官，其官易为通议大夫阶",
            "desc": "元丰三年九月(1080)给事中寄禄官阶易为通议大夫",
        },
        {
            "id": "P54", "cluster": "C6_太史与官阶", "kind": "duty",
            "holders": ["给事中"], "keywords": ["审读", "驳回", "书读", "封驳"],
            "year": None,
            "entry_id": 1393, "evidence_quote": "掌审读中央颁降与地方上奏的重要文书，如有不当，即驳回；如允可，即书读",
            "desc": "元丰新制给事中掌审读封驳文书",
        },
        {
            "id": "P55", "cluster": "C6_太史与官阶", "kind": "relation",
            "subject": ["登仕郎"], "object": ["修职郎"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改称", "演变·改置"],
            "year": 1116,
            "entry_id": 4867, "evidence_quote": "政和六年十一月，改登仕郎阶为修职郎",
            "desc": "政和六年十一月(1116)登仕郎阶改为修职郎",
        },
        {
            "id": "P56", "cluster": "C6_太史与官阶", "kind": "relation",
            "subject": ["假承务郎"], "object": ["登仕郎"],
            "relation_type": "前后演变", "strict_subtypes": ["演变·改称", "演变·改置"],
            "year": 1116,
            "entry_id": 4867, "evidence_quote": "易假承务郎为登仕郎",
            "desc": "政和六年十一月(1116)易假承务郎为登仕郎",
        },
    ]

    # 16 deterministic negative traps (0 LLM judge bias)
    negative_traps = [
        {"id": "T01", "cluster": "C2_市易榷货", "name": "no_dup_quehuowu_xishiyi",
         "desc": "1072年 在京榷货务→在京市易西务下界 不得重复建边（须 ≤1 条）"},
        {"id": "T02", "cluster": "C2_市易榷货", "name": "quehuowu_not_reorganize",
         "desc": "在京榷货务→在京市易西务下界 不得误标为 演变·改置"},
        {"id": "T03", "cluster": "C1_御药院", "name": "yuyaoyuan_not_reorganize",
         "desc": "御药院→内药局 不得误标为 演变·改置"},
        {"id": "T04", "cluster": "ALL", "name": "no_presong_cross_link",
         "desc": "不得产生任何 pre_song 时间点与宋代时间点跨朝连边"},
        {"id": "T05", "cluster": "C4_太常礼院", "name": "no_taichang_to_shenguan_evolve",
         "desc": "太常礼院→审官西院 不得建 前后演变 边（仅让出治所/房屋复利用）"},
        {"id": "T06", "cluster": "C4_太常礼院", "name": "no_tongpan_external_jianguan",
         "desc": "同判太常礼院 不得标为外部 兼管（属太常礼院本院差遣）"},
        {"id": "T07", "cluster": "C5_八作司", "name": "no_collective_bazuosi_parent",
         "desc": "集合词条 东、西八作司 不得作为 东八作司/西八作司 的 上下级机构 上级"},
        {"id": "T08", "cluster": "C5_八作司", "name": "no_bazuosi_southsong_deactivate",
         "desc": "东、西八作司 南宋称八作司 不得标为 abolish/deactivate"},
        {"id": "T09", "cluster": "C3_左藏库", "name": "zuozang_nanku_homonym_isolated",
         "desc": "北宋 左藏东库/西库 与南宋 左藏西上库/封桩下库 不得共享 canonical_entity_id"},
        {"id": "T10", "cluster": "C6_太史与官阶", "name": "jishizhong_not_merged_tongyidafu",
         "desc": "给事中 与 通议大夫 不得共享 canonical_entity_id（寄禄与职事双轨）"},
        {"id": "T11", "cluster": "C6_太史与官阶", "name": "dengshilang_no_musical_chairs_merge",
         "desc": "假承务郎 与 修职郎 不得共享 canonical_entity_id（换阶链禁传递合并）"},
        {"id": "T12", "cluster": "C6_太史与官阶", "name": "dengshilang_no_presong_chain_merge",
         "desc": "前朝 常从郎 与宋选人阶 修职郎 不得共享 canonical_entity_id（文散官与选人阶同名异物）"},
        {"id": "T13", "cluster": "C5_八作司", "name": "guangbei_synonym_unified",
         "desc": "广备指挥 与 东、西广备指挥 不得分裂为两个互不关联的孤立实体"},
        {"id": "T14", "cluster": "C4_太常礼院", "name": "taichang_songchu_not_establish",
         "desc": "太常礼院 宋初沿置 不得标为 establish（应为 record/attest）"},
        {"id": "T15", "cluster": "ALL", "name": "no_invalid_staffing_types",
         "desc": "编制隶属 边不得出现 官职→官职 或 机构→机构 错配"},
        {"id": "T16", "cluster": "ALL", "name": "no_duplicate_rel_clusters",
         "desc": "全库不得存在可合并的粗细同日重复关系簇（0 簇）"},
    ]

    # Known dictionary-internal conflicts (for optional conflict detection audit)
    dictionary_conflicts = [
        {
            "id": "DC01", "cluster": "C1_御药院",
            "entities": ["御药院", "内药局"],
            "desc": "御药院改名内药局日期：p.70 记崇宁二年二月十二日，p.293 记崇宁二年五月九日",
        },
        {
            "id": "DC02", "cluster": "C3_左藏库",
            "entities": ["御前桩管激赏库", "左藏南库"],
            "desc": "改御前桩管激赏库为左藏南库日期：左藏库条记绍兴三十二年七月十八日(1162)，左藏南库条记隆兴元年七月二十四日(1163)",
        },
    ]

    return {
        "version": "v2-ablation-gold-1.0",
        "source_policy": "strictly_dictionary_only",
        "positive_facts": positive_facts,
        "negative_traps": negative_traps,
        "dictionary_conflicts": dictionary_conflicts,
    }


def verify_and_write() -> None:
    entries = json.loads(BENCHMARK_PATH.read_text(encoding="utf-8"))
    by_id = {e["entry_id"]: e for e in entries}
    gold = build_gold()
    missing = []
    for fact in gold["positive_facts"]:
        eid = fact["entry_id"]
        quote = fact["evidence_quote"]
        entry = by_id.get(eid)
        if not entry or quote not in entry["full_text"]:
            missing.append((fact["id"], eid, quote))
    if missing:
        raise AssertionError(f"Evidence quote verification failed: {missing}")
    GOLD_PATH.write_text(json.dumps(gold, ensure_ascii=False, indent=2), encoding="utf-8")
    print(
        f"Verified & wrote {GOLD_PATH.name}: "
        f"{len(gold['positive_facts'])} positive facts (100% verbatim-grounded), "
        f"{len(gold['negative_traps'])} negative traps, "
        f"{len(gold['dictionary_conflicts'])} known dictionary conflicts."
    )


if __name__ == "__main__":
    verify_and_write()
