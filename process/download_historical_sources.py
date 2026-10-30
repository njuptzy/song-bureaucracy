"""Download public historical transcriptions, with raw responses and coverage metadata.

No structured project database is modified. Requires requests and beautifulsoup4.
Run from the repository root; re-running verifies and reuses saved successful pages.
"""
import argparse
import hashlib
import json
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urljoin
from urllib.robotparser import RobotFileParser

import requests
from bs4 import BeautifulSoup

UA = "SongBureaucracyResearch/1.0 (public historical text archival)"
ROOT = Path(__file__).resolve().parents[1]
DIGITS = {c: i for i, c in enumerate("〇一二三四五六七八九")}
DIGITS.update({"○": 0, "零": 0})


def number(label):
    label = re.sub(r"[\s\"职官職]", "", label)
    if label.isdigit():
        return int(label)
    if "十" in label:
        a, b = label.split("十")
        return (DIGITS[a] if a else 1) * 10 + (DIGITS[b] if b else 0)
    return int("".join(str(DIGITS[c]) for c in label))


def sha(data):
    return hashlib.sha256(data).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "data/historical_sources/song_officials")
    parser.add_argument("--delay", type=float, default=1.0)
    parser.add_argument("--supplements", action="store_true", help="Include selection, finance, military and geography chapters")
    args = parser.parse_args()
    out = args.output
    out.mkdir(parents=True, exist_ok=True)
    session = requests.Session()
    session.headers["User-Agent"] = UA
    robots = {}
    last_request = {}

    def fetch(url):
        origin = "/".join(url.split("/")[:3])
        if origin not in robots:
            rr = session.get(origin + "/robots.txt", timeout=40)
            rr.raise_for_status()
            rp = RobotFileParser()
            rp.parse(rr.text.lstrip("\ufeff").splitlines())
            robots[origin] = rp
            (out / ("robots_" + url.split("/")[2] + ".txt")).write_text(rr.text, encoding="utf-8")
        if not robots[origin].can_fetch(UA, url):
            raise RuntimeError("robots.txt disallows " + url)
        delay = max(args.delay, robots[origin].crawl_delay(UA) or 0)
        time.sleep(max(0, last_request.get(origin, 0) + delay - time.monotonic()))
        for attempt in range(3):
            last_request[origin] = time.monotonic()
            r = session.get(url, timeout=45)
            if r.status_code in (429, 503):
                wait = r.headers.get("Retry-After", "10")
                time.sleep(min(60, int(wait) if wait.isdigit() else 10))
                continue
            r.raise_for_status()
            r.encoding = "utf-8"
            return r
        raise RuntimeError("rate limited: " + url)

    index_url = "https://www.shicihui.com/book/songhuiyaojigao"
    index = fetch(index_url)
    (out / "huiyao_directory.html").write_bytes(index.content)
    soup = BeautifulSoup(index.text, "html.parser")
    jobs = []
    seen = set()
    prefixes = ("职官", "選舉", "选举", "食货", "食貨", "兵", "方域") if args.supplements else ("职官",)
    for a in soup.select('a[href^="/book/songhuiyaojigao/"]'):
        title = a.get_text(strip=True)
        url = urljoin(index_url, a["href"])
        if title.startswith(prefixes) and url not in seen:
            core = title.startswith("职官")
            key = f"职官{number(title):02d}" if core else re.sub(r'[\s"/]', "", title)
            jobs.append({"book": "宋会要辑稿", "title": title, "key": key,
                         "section": "职官" if core else "补充", "volume": number(title) if core else None,
                         "url": url, "source": "诗词汇", "parser": "shicihui"})
            seen.add(url)
    songshi = [(i, "职官") for i in range(161, 173)]
    if args.supplements:
        songshi += [(i, "选举") for i in range(155, 161)]
        songshi += [(i, "食货") for i in range(173, 187)]
        songshi += [(i, "兵") for i in range(187, 199)]
        songshi += [(i, "地理") for i in range(85, 91)]
    for vol, section in songshi:
        jobs.append({"book": "宋史", "title": f"卷{vol}·{section}", "key": f"卷{vol:03d}",
                     "section": section, "volume": vol, "source": "维基文库",
                     "url": f"https://zh.wikisource.org/wiki/宋史/卷{vol}", "parser": "wikisource"})
    records = []
    for i, job in enumerate(jobs, 1):
        directory = out / job["book"]
        directory.mkdir(exist_ok=True)
        raw = directory / (job["key"] + ".html")
        txt = directory / (job["key"] + ".txt")
        meta = directory / (job["key"] + ".json")
        record = dict(job)
        try:
            if meta.exists() and raw.exists() and txt.exists():
                saved = json.loads(meta.read_text(encoding="utf-8"))
                if saved.get("status") == "downloaded" and saved["text_sha256"] == sha(txt.read_bytes()) and saved["raw_sha256"] == sha(raw.read_bytes()):
                    records.append(saved)
                    continue
            r = fetch(job["url"])
            page = BeautifulSoup(r.text, "html.parser")
            content = page.select_one("#chapter-text" if job["parser"] == "shicihui" else "#mw-content-text .mw-parser-output")
            if content is None:
                raise ValueError("正文 selector 未找到")
            if job["parser"] == "wikisource":
                for node in content.select("script,style,.mw-editsection,.ws-header,.noprint,.navbox,.catlinks"):
                    node.decompose()
            text = content.get_text("\n", strip=True)
            if len(text) < 500:
                raise ValueError(f"正文过短: {len(text)}")
            raw.write_bytes(r.content)
            txt.write_text(text + "\n", encoding="utf-8")
            revision = re.search(r'"wgRevisionId":(\d+)', r.text)
            record.update(status="downloaded", characters=len(text), retrieved_at=datetime.now(timezone.utc).isoformat(),
                          raw_path=str(raw.relative_to(out)), text_path=str(txt.relative_to(out)),
                          raw_sha256=sha(raw.read_bytes()), text_sha256=sha(txt.read_bytes()),
                          revision_id=int(revision[1]) if revision else None,
                          quality="网络转录，未逐字对照影印本；下载成功不代表原书完整或文字无误")
            meta.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception as error:
            record.update(status="failed", error=str(error))
        records.append(record)
        (out / "manifest.json").write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[{i}/{len(jobs)}] {job['book']} {job['title']} {record['status']} {record.get('characters', record.get('error'))}", flush=True)
    (out / "manifest.json").write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")
    with (out / "corpus.jsonl").open("w", encoding="utf-8") as handle:
        for record in records:
            if record["status"] == "downloaded":
                handle.write(json.dumps({**record, "text": (out / record["text_path"]).read_text(encoding="utf-8")}, ensure_ascii=False) + "\n")
    for book in ("宋史", "宋会要辑稿"):
        entries = [r for r in records if r["book"] == book and r["status"] == "downloaded"]
        with (out / f"{book}_合并.txt").open("w", encoding="utf-8") as handle:
            for record in entries:
                handle.write(f"\n\n===== {record['title']} =====\n来源：{record['url']}\n\n")
                handle.write((out / record["text_path"]).read_text(encoding="utf-8"))
    present = {r["volume"] for r in records if r["book"] == "宋会要辑稿" and r["section"] == "职官" and r["status"] == "downloaded"}
    coverage = {"huiyao_expected_zhiguan_volumes": 79, "huiyao_downloaded_zhiguan_volumes": sorted(present),
                "huiyao_missing_zhiguan_volumes": sorted(set(range(1, 80)) - present),
                "failed": [r for r in records if r["status"] == "failed"],
                "downloaded_pages": sum(r["status"] == "downloaded" for r in records),
                "characters": sum(r.get("characters", 0) for r in records)}
    (out / "coverage.json").write_text(json.dumps(coverage, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(coverage, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
