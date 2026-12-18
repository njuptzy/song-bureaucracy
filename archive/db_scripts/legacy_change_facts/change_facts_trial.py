"""让模型试答标准答案集：按 change_facts_prompt.md 提问，算出类别后与预期对比。

只读主库与辞典库，结果写到 --output 指定的独立 JSON，不写任何数据库。
模型连接复用 rejudge_event_types.py（密钥读 SUB2API_API_KEY，不记录密钥）。

    python3 tools/post_extraction/change_facts_trial.py \
        --dictionary-db /absolute/path/song_bureaucracy_dictionary_ch1t12.db \
        --output /absolute/path/change-facts-trial.json [--ids G01,G05] [--workers 5]
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))
import change_facts as C  # noqa: E402

PROMPT_MD = TOOLS / "change_facts_prompt.md"
GOLD = TOOLS / "change_facts_gold.json"
NO_RECORD_ROLES = C.NO_RECORD_ROLES


def prompt_template() -> str:
    text = PROMPT_MD.read_text(encoding="utf-8")
    blocks = re.findall(r"```\n(.*?)```", text, flags=re.S)
    return blocks[0]


def entry_sections(conn: sqlite3.Connection, title: str, page) -> str:
    rows = conn.execute('SELECT page, text, fields FROM "chapter1t12" WHERE trim(title)=?', (title,)).fetchall()
    rows = [r for r in rows if str(r[0]).strip() == str(page)] or rows
    parts = []
    for pg, text, fields in rows:
        parts.append(f"《{title}》（第{pg}页）{text}")
        for key, value in (json.loads(fields) if fields else {}).items():
            parts.append(f"【{key}】{value}")
    return "\n".join(parts)


def target(event: dict, entries: sqlite3.Connection | None = None) -> str:
    """目标记录。默认只给机构名和时间；给出主库连接时，附上对应时间点的库内摘要与引文，
    与实际重判全库时模型能看到的信息相同（库内信息本身可能有误）。"""
    names = [p["name"] for p in event["participants"] if p.get("role") not in NO_RECORD_ROLES]
    if entries is None or not event.get("timepoints"):
        return f"{names[0]}｜{event['time']}｜（未提供摘要，请从原文中找出该机构在此时间的记载）"
    lines = []
    for tid in event["timepoints"]:
        row = entries.execute(
            "SELECT e.title, t.time, t.event FROM Timepoints t JOIN Entities e ON e.id=t.entity_id WHERE t.id=?",
            (tid,)).fetchone()
        if row is None:
            continue
        lines.append(f"{row[0]}｜{row[1]}｜{row[2]}")
        for (quote,) in entries.execute(
                "SELECT quotation FROM Citations WHERE target_table='Timepoints' AND target_id=? AND quotation<>''",
                (tid,)):
            lines.append(f"  库内引文：{quote}")
    lines.append("（以上是数据库现有的摘要和引文，可能有误或挂错机构；请以辞典原文为准，必要时纠正）")
    return "\n" + "\n".join(lines)


def build_prompt(event: dict, conn: sqlite3.Connection, template: str,
                 entries: sqlite3.Connection | None = None) -> str:
    seen, texts = set(), []
    for q in event["quotes"]:
        key = (q["entry"], q.get("page"))
        if key not in seen:
            seen.add(key)
            texts.append(entry_sections(conn, q["entry"], q.get("page")))
    head, _, rest = template.partition("【目标记录】")
    rest = rest.split("\n", 1)[1]
    rest = rest.replace("{词条全文，按分栏标注}", "\n\n".join(texts))
    return f"{head}【目标记录】{target(event, entries)}\n{rest}"


def parse(raw: str) -> dict:
    match = re.search(r"\{.*\}", raw, flags=re.S)
    if not match:
        raise ValueError("回答中没有 JSON")
    return json.loads(match.group(0))


def category_bag(pairs) -> Counter:
    return Counter(cat for _, cat in pairs)


def compare(event: dict, answer: dict, conn: sqlite3.Connection) -> dict:
    answer = dict(answer, id=event["id"])
    answer.setdefault("participants", [])
    flags: list[str] = []
    try:
        got = C.decide(answer, flags)
        decide_error = None
    except Exception as error:  # 模型给了未知取值
        got, decide_error = [], str(error)
    want = [tuple(x) for x in event["expected"]]
    quote_problems = C.check_quotes([dict(answer, quotes=answer.get("quotes") or [])], conn)
    nature_ok = answer.get("nature") == event["nature"]
    if event["nature"] != "变化":
        categories_ok = nature_ok  # 不是变化时只看 nature，参与方列不列不影响结论
    else:
        categories_ok = category_bag(got) == category_bag(want)
    return {
        "nature_ok": nature_ok,
        "categories_ok": categories_ok,
        # 直接答对：类别正确，且没有靠决策树纠正事实矛盾
        "direct_ok": categories_ok and not flags,
        "flags": flags,
        # 宽松口径：类别种类相同即可，不计条数（模型把几个同类机构合成一个参与方时条数会少）
        "category_set_ok": set(category_bag(got)) == set(category_bag(want)),
        "got": got, "want": want, "decide_error": decide_error,
        "quote_problems": quote_problems, "no_quotes": not answer.get("quotes"),
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dictionary-db", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--ids", help="逗号分隔的事件 id，默认全部")
    parser.add_argument("--workers", type=int, default=5)
    parser.add_argument("--model")
    parser.add_argument("--entries-db", type=Path, help="主库；给出时在目标记录中附上库内摘要与引文")
    parser.add_argument("--provider", choices=("sub2api", "deepseek"), default="sub2api",
                        help="deepseek 读 DEEPSEEK_API_KEY／DEEPSEEK_BASE_URL／DEEPSEEK_MODEL")
    args = parser.parse_args(argv)

    import rejudge_event_types as R  # 延迟导入：只在真正调用模型时加载
    if args.provider == "deepseek":
        key = R.read_env_key("DEEPSEEK_API_KEY")
        url = R.read_env_key("DEEPSEEK_BASE_URL") or "https://api.deepseek.com/chat/completions"
        model = args.model or R.read_env_key("DEEPSEEK_MODEL") or "deepseek-chat"
    else:
        key = R.read_env_key("SUB2API_API_KEY")
        url = R.DEFAULT_URL
        model = args.model or R.DEFAULT_MODEL
    if not key:
        raise SystemExit(f"缺少 {args.provider} 密钥")

    events = json.loads(GOLD.read_text(encoding="utf-8"))["events"]
    if args.ids:
        wanted = set(args.ids.split(","))
        events = [e for e in events if e["id"] in wanted]
    template = prompt_template()
    db = f"file:{args.dictionary_db}?mode=ro"
    entries = sqlite3.connect(f"file:{args.entries_db}?mode=ro", uri=True) if args.entries_db else None
    with sqlite3.connect(db, uri=True) as conn:
        prompts = {e["id"]: build_prompt(e, conn, template, entries) for e in events}
    if entries is not None:
        entries.close()

    def run(event):
        try:
            raw = R.call_model([{"role": "user", "content": prompts[event["id"]]}],
                               url=url, key=key, model=model)
            return event["id"], raw, None
        except Exception as error:
            return event["id"], None, str(error)

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        raws = {eid: (raw, err) for eid, raw, err in pool.map(run, events)}

    results = []
    with sqlite3.connect(db, uri=True) as conn:
        for event in events:
            raw, err = raws[event["id"]]
            row = {"id": event["id"], "raw": raw, "call_error": err}
            if raw:
                try:
                    row["answer"] = parse(raw)
                    row.update(compare(event, row["answer"], conn))
                except Exception as error:
                    row["parse_error"] = str(error)
            results.append(row)

    ok = [r for r in results if r.get("categories_ok")]
    summary = {
        "model": model, "events": len(results),
        "call_errors": sum(1 for r in results if r["call_error"]),
        "parse_errors": sum(1 for r in results if r.get("parse_error")),
        "nature_ok": sum(1 for r in results if r.get("nature_ok")),
        "categories_ok": len(ok),
        "direct_ok": sum(1 for r in results if r.get("direct_ok")),
        "corrected_ok": sum(1 for r in results if r.get("categories_ok") and r.get("flags")),
        "flagged": sum(1 for r in results if r.get("flags")),
        "category_set_ok": sum(1 for r in results if r.get("category_set_ok")),
        "quote_failures": sum(1 for r in results if r.get("quote_problems")),
    }
    args.output.write_text(json.dumps({"summary": summary, "results": results}, ensure_ascii=False, indent=1),
                           encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False))
    for r in results:
        if not r.get("categories_ok"):
            print(r["id"], "算出", r.get("got"), "预期", r.get("want"), r.get("call_error") or r.get("parse_error") or "")
    return 0


if __name__ == "__main__":
    sys.exit(main())
