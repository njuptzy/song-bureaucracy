"""机构变化：由事实答案按检索表（判据 J1–J12）算出变化类别，并核对引文。

模型或人工只回答事实问题（见 change_facts_prompt.md），类别一律由本模块计算，
不直接标注。判据定义见 doc/变化判定标准答案集.md。

用法（只读，不调用模型）：
    python3 tools/post_extraction/change_facts.py \
        --gold tools/post_extraction/change_facts_gold.json \
        --dictionary-db /absolute/path/song_bureaucracy_dictionary_ch1t12.db
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from pathlib import Path

# 事实层面“不是变化”的几种情况；nature 取其他值时一律按变化处理会出错，所以显式列出。
NON_CHANGE = {"拟议未行", "见存", "首次见载", "一般记载", "迁址", "统称", "内部分工", "无变化"}
# 这些角色不记变化（J3 兼领方、J4 原上级/新上级）。
NO_RECORD_ROLES = {"兼领方", "原上级", "新上级"}
STAFFING_KINDS = {"增置职位", "省罢职位", "员额增减", "改为兼领"}
CHANGE_ROLES = {"送出方", "接收方", "新生方", "母体", "前身", "后继",
                "被取代方", "取代方", "接手方", "移出方", "兼领方"}


def validate_consistency(event: dict) -> None:
    """Reject contradictory facts before they can turn into a classification."""
    if event.get("nature") not in NON_CHANGE:
        return
    participants = event.get("participants") or []
    for p in participants:
        if (p.get("role") in CHANGE_ROLES or p.get("name_change") or p.get("setup_reported")
                or p.get("superior_change") or p.get("staffing")
                or any((p.get("duty") or {}).values())):
            raise ValueError(f"标为{event['nature']}却为「{p.get('name')}」填写了变化事实，请核实是否发生变化")


def _p(event: dict, role: str) -> list[dict]:
    return [p for p in event.get("participants", []) if p.get("role") == role]


def _attribute_changes(p: dict, out: list, *, skip_name: bool = False, skip_duty: bool = False) -> None:
    """名称、隶属、职事、编制四类属性变化（J4、J6、J7、J12）。

    skip_duty：合并、分拆的参与方，事务随机构一起转移，不另记职事变化。
    """
    name = p["name"]
    if skip_duty:
        p = dict(p, duty=None)
    if p.get("name_change") and not skip_name:
        out.append((name, "改名"))
    sup = p.get("superior_change")
    if sup:
        before, after = sup.get("from"), sup.get("to")
        if after == []:
            out.append((name, "隶属·独立"))
        elif before == []:
            out.append((name, "隶属·降为下属"))
        elif after and len(after) > 1:
            out.append((name, "隶属·多头统属"))
        else:
            out.append((name, "隶属·改隶"))
    duty = p.get("duty") or {}
    # J2：机构消失时，事务去向用关系表示，不另记职事转出。
    if duty.get("out_to") and p.get("exists_after") is not False:
        out.append((name, "职事·转出"))
    # 接手方这个角色本身就意味着接收了事务（J7）。
    if duty.get("in_from") or p.get("role") == "接手方":
        out.append((name, "职事·转入"))
    # 扩大／收窄只用于没有明确来源或去向的职掌增减；有来源或去向时已记为转入／转出。
    if duty.get("expand") and not duty.get("in_from") and p.get("role") != "接手方":
        out.append((name, "职事·职掌扩大"))
    if duty.get("narrow") and not duty.get("out_to"):
        out.append((name, "职事·职掌收窄"))
    for item in p.get("staffing") or []:
        kind = item["kind"]
        if kind not in STAFFING_KINDS:
            raise ValueError(f"{name}: 未知编制变化 {kind}")
        out.append((name, f"编制·{kind}"))


def normalize_roles(event: dict, flags: list[str] | None = None) -> dict:
    """事实自相矛盾时，按判据选一种解释继续计算，同时把矛盾记入 flags，供人工核对。

    这些纠正会掩盖答题方的错误，所以不能悄悄进行：凡有 flags 的结果都不算“直接答对”。
    - 本体只改了名却又填“之后不存在”：按 J9 视为改名后仍在；
    - 没有送出方、母体，却填了“新生方”：按普通的新设或复置处理；
    - 分拆中“新生方”此前就在（不是只存空名）：按原有下属独立处理（G18“析出”）；
      没有真正的新生方时，母体只是原上级；
    - 原机构已罢，却把接手的一方填成“兼领方”：按接手方处理（J2 与 J3 的区分）。
    """
    if flags is None:
        flags = []
    parts = [dict(p) for p in event.get("participants", [])]
    roles = {p.get("role") for p in parts}
    for p in parts:
        if p.get("role") == "本体" and p.get("name_change") and p.get("exists_after") is False:
            p["exists_after"] = True
            flags.append(f"{p['name']}：填了改名又填之后不存在，按 J9 视为改名后仍在")
    if "送出方" not in roles and "母体" not in roles:
        for p in parts:
            if p.get("role") == "新生方":
                p["role"] = "本体"
                flags.append(f"{p['name']}：没有来源机构却填新生方，按本体处理")
    if "母体" in roles:
        parent_names = [p["name"] for p in parts if p.get("role") == "母体"]
        for p in parts:
            if p.get("role") == "新生方" and p.get("active_before") and not p.get("empty_shell_before"):
                p["role"] = "本体"
                if not p.get("superior_change"):
                    p["superior_change"] = {"from": parent_names, "to": []}
                flags.append(f"{p['name']}：填新生方但此前就在，按原有下属独立处理")
        if not any(p.get("role") == "新生方" for p in parts):
            for p in parts:
                if p.get("role") == "母体":
                    p["role"] = "原上级"
    if any(p.get("role") == "本体" and p.get("exists_after") is False for p in parts):
        for p in parts:
            if p.get("role") == "兼领方" and (p.get("duty") or {}).get("in_from"):
                p["role"] = "接手方"
                flags.append(f"{p['name']}：原机构已罢却填兼领方，按接手方处理")
    return dict(event, participants=parts)


def decide(event: dict, flags: list[str] | None = None) -> list[tuple[str, str]]:
    """按检索表算出一个事件下各参与方的变化类别；同一参与方可得多条（J6）。

    flags：传入列表时，记录计算中按判据纠正过的事实矛盾（见 normalize_roles）。
    """
    nature = event.get("nature", "变化")
    if nature in NON_CHANGE:
        validate_consistency(event)
        return [(p["name"], f"不是变化·{nature}") for p in event["participants"]
                if p.get("role") not in NO_RECORD_ROLES]
    if nature != "变化":
        raise ValueError(f"{event.get('id')}: 未知 nature {nature}")
    event = normalize_roles(event, flags)

    out: list[tuple[str, str]] = []
    handled: set[str] = set()        # 已按身份类变化处理过的参与方
    initial: set[str] = set()        # 新生、始置、复置：其属性是初始状态（J5）

    senders, receivers, newborn = _p(event, "送出方"), _p(event, "接收方"), _p(event, "新生方")
    parents = _p(event, "母体")

    # 合并（J1）：送出方之后不再单独存在；仍存在的要么部分并入，要么只是改隶。
    if senders:
        sub = event.get("merge_sub") or ("并入既有" if receivers else "合成新机构")
        unknown = any(s.get("exists_after") is None for s in senders)
        for s in senders:
            handled.add(s["name"])
            if s.get("exists_after") is None:
                out.append((s["name"], "待核·合并或改隶"))
            elif s.get("exists_after"):
                # 被“并入”后仍作为下属存在 → 只记改隶；否则是部分并入。
                if not s.get("superior_change"):
                    out.append((s["name"], "合并·部分并入·送出"))
                _attribute_changes(s, out, skip_duty=True)
            else:
                out.append((s["name"], f"合并·{sub}·送出"))
        for r in receivers:
            out.append((r["name"], "待核·合并或改隶" if unknown else f"合并·{sub}·接收"))
            handled.add(r["name"])
            _attribute_changes(r, out, skip_duty=True)
        for n in newborn:
            out.append((n["name"], f"合并·{sub}·新生"))
            handled.add(n["name"])
            initial.add(n["name"])

    # 分拆（含 J11：职事分给此前只存空名的机构，也按新生方处理）。
    elif parents:
        after = [p.get("exists_after") for p in parents]
        if event.get("split_sub"):
            sub = event["split_sub"]
        elif None in after:
            sub = "待核"
        elif not any(after):
            sub = "一分为几"
        else:
            parent_names = {p["name"] for p in parents}
            affiliations = [
                n.get("superiors_after", (n.get("superior_change") or {}).get("to"))
                for n in newborn
            ]
            if affiliations and all(a is not None and set(a) & parent_names for a in affiliations):
                sub = "分设下属"
            elif affiliations and all(a is not None and not set(a) & parent_names for a in affiliations):
                sub = "分出独立"
            else:
                sub = "待核"
        for p in parents:
            out.append((p["name"], f"分拆·{sub}·母体"))
            handled.add(p["name"])
            _attribute_changes(p, out, skip_duty=True)
        for n in newborn:
            out.append((n["name"], f"分拆·{sub}·新生"))
            handled.add(n["name"])
            initial.add(n["name"])

    # 改置：原文写“以甲为乙”且职掌或性质也变了（J9 之外的情况）。
    for p in _p(event, "前身"):
        out.append((p["name"], "改置·前身"))
        handled.add(p["name"])
    for p in _p(event, "后继"):
        out.append((p["name"], "改置·后继"))
        handled.add(p["name"])
        initial.add(p["name"])

    # J8：“为某所代”。被取代方罢废；取代方若同时新设记始置，职事转入照记。
    for p in _p(event, "被取代方"):
        out.append((p["name"], "罢废"))
        handled.add(p["name"])
    for p in _p(event, "取代方"):
        handled.add(p["name"])
        if p.get("existed_before") is False:
            out.append((p["name"], "始置"))
        _attribute_changes(p, out, skip_name=True)

    # 本体：存废（J2、J5）与属性变化。
    for p in _p(event, "本体"):
        name = p["name"]
        if name in handled:
            continue
        existed, active, after = p.get("existed_before"), p.get("active_before"), p.get("exists_after")
        if existed is False and after:
            out.append((name, "始置"))
            continue
        if existed and active is False and after:
            out.append((name, "复置"))
            continue
        if p.get("setup_reported") is True:
            out.append((name, "待核·设置类型"))
            continue
        if active and after is False and event.get("abolish_target") != "官":
            out.append((name, "罢废"))
            continue
        _attribute_changes(p, out)

    # 接手方、移出方只有职事层面的变化。
    for role in ("接手方", "移出方"):
        for p in _p(event, role):
            if p["name"] not in handled:
                _attribute_changes(p, out)
    return out


# ---------------- 规范大类／细类映射（与 vis/shared/change_taxonomy.js 同构） ----------------

CANONICAL_CATEGORY_MAP: dict[str, tuple[str, str]] = {
    "始置": ("存废变化", "始置"),
    "罢废": ("存废变化", "罢废"),
    "复置": ("存废变化", "复置"),
    "名存实废": ("存废变化", "名存实废"),
    "改名": ("改名与改置", "改名"),
    "改置·前身": ("改名与改置", "改置"),
    "改置·后继": ("改名与改置", "改置"),
    "改置": ("改名与改置", "改置"),
    "分拆·分出独立·母体": ("分拆", "分出独立机构"),
    "分拆·分出独立·新生": ("分拆", "分出独立机构"),
    "分拆·分设下属·母体": ("分拆", "分设下属机构"),
    "分拆·分设下属·新生": ("分拆", "分设下属机构"),
    "分拆·一分为几·母体": ("分拆", "整体拆分为新机构"),
    "分拆·一分为几·新生": ("分拆", "整体拆分为新机构"),
    "分拆·待核·母体": ("分拆", "分拆"),
    "分拆·待核·新生": ("分拆", "分拆"),
    "合并·并入既有·送出": ("合并", "并入既有机构"),
    "合并·并入既有·接收": ("合并", "并入既有机构"),
    "合并·部分并入·送出": ("合并", "部分并入"),
    "合并·合成新机构·送出": ("合并", "合成新机构"),
    "合并·合成新机构·新生": ("合并", "合成新机构"),
    "合并·待核·送出": ("合并", "合并"),
    "合并·待核·接收": ("合并", "合并"),
    "合并·待核·新生": ("合并", "合并"),
    "隶属·改隶": ("隶属变化", "改隶"),
    "隶属·独立": ("隶属变化", "转为独立"),
    "隶属·降为下属": ("隶属变化", "划为下属"),
    "隶属·多头统属": ("隶属变化", "多头统属／兼管"),
    "职事·转入": ("职责与职掌变化", "职事转入"),
    "职事·转出": ("职责与职掌变化", "职事转出"),
    "职事·职掌扩大": ("职责与职掌变化", "职掌扩大"),
    "职事·职掌收窄": ("职责与职掌变化", "职掌收窄"),
    "编制·增置职位": ("编制变化", "增置职位"),
    "编制·省罢职位": ("编制变化", "省罢职位"),
    "编制·员额增减": ("编制变化", "员额增减"),
    "编制·改为兼领": ("编制变化", "改为兼领"),
}


def canonical_category(label: str) -> tuple[str, str]:
    """将 decide() 输出的角色细类映射到《机构演变分类》的标准 (大类, 细类)。"""
    text = (label or "").strip()
    if text in CANONICAL_CATEGORY_MAP:
        return CANONICAL_CATEGORY_MAP[text]
    if text.startswith("不是变化·") or text in {"非变化", "类外"}:
        return ("非变化", "类外" if text == "类外" else "非变化")
    if text.startswith("待核"):
        return ("待核", "待核")
    return ("待核", text or "待核")


# ---------------- 引文核对 ----------------

_KEEP = re.compile(r"[㐀-鿿豈-﫿0-9A-Za-z]")


def normalize(text: str) -> str:
    """只保留汉字、数字与字母，用于比对逐字引文（标点、空格、全半角差异不计）。"""
    return "".join(_KEEP.findall(text or ""))


def entry_text(conn: sqlite3.Connection, title: str, page: int | str | None, table: str) -> str | None:
    rows = conn.execute(
        f'SELECT page, text, fields FROM "{table}" WHERE trim(title)=?', (title,)
    ).fetchall()
    if page is not None:
        rows = [r for r in rows if str(r[0]).strip() == str(page)] or rows
    if not rows:
        return None
    parts = []
    for _, text, fields in rows:
        parts.append(text or "")
        if fields:
            parts.extend(str(v) for v in json.loads(fields).values())
    return "".join(parts)


def check_quotes(events: list[dict], conn: sqlite3.Connection, table: str = "chapter1t12") -> list[str]:
    """每条引文须在所注词条的辞典原文中逐字出现（忽略标点）。返回问题列表。"""
    problems = []
    for ev in events:
        for q in ev.get("quotes", []):
            body = entry_text(conn, (q.get("entry") or "").strip("《》 "), q.get("page"), table)
            if body is None:
                problems.append(f"{ev['id']}: 辞典无词条《{q['entry']}》")
            elif normalize(q["text"]) not in normalize(body):
                problems.append(f"{ev['id']}: 引文不在《{q['entry']}》原文中：{q['text'][:40]}")
    return problems


def check_gold(events: list[dict]) -> list[str]:
    """用决策树重算每条标准答案，返回与预期类别不一致的条目。"""
    problems = []
    for ev in events:
        flags: list[str] = []
        got = sorted(decide(ev, flags))
        want = sorted(tuple(x) for x in ev["expected"])
        if got != want:
            problems.append(f"{ev['id']}: 算出 {got}，预期 {want}")
        if flags:  # 标准答案的事实应当自洽
            problems.append(f"{ev['id']}: 事实自相矛盾：{'；'.join(flags)}")
    return problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--gold", type=Path, required=True)
    parser.add_argument("--dictionary-db", type=Path, help="辞典库；给出时同时核对引文")
    parser.add_argument("--dict-table", default="chapter1t12")
    args = parser.parse_args(argv)
    events = json.loads(args.gold.read_text(encoding="utf-8"))["events"]
    problems = check_gold(events)
    if args.dictionary_db:
        conn = sqlite3.connect(f"file:{args.dictionary_db}?mode=ro", uri=True)
        try:
            problems += check_quotes(events, conn, args.dict_table)
        finally:
            conn.close()
    for line in problems:
        print(line)
    print(f"共 {len(events)} 个事件，问题 {len(problems)} 处")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
