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
PARSER_VERSION = 3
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


def title_key(text):
    return re.sub(r'[\s"·/]', '', text)


def clean_huiyao_trailing_heading(text, current_title):
    """Remove a different chapter's heading appended by the transcription site.

    Interior headings, same-chapter headings, and historical wording are retained.
    The original response remains in the raw HTML archive.
    """
    lines = text.rstrip().splitlines()
    if not lines:
        return text, None
    section = r"(?:帝系|后妃|崇儒|道释|礼|乐|瑞异|方域|蕃夷|兵|食货|刑法|选举|仪制|舆服|运历|职官)"
    match = re.search(
        rf"{section}\s+宋会要辑稿\s*(?P<title>(?:又)?{section}\s*[〇○零一二三四五六七八九十百]+)(?:\s+.*)?$",
        lines[-1].strip(),
    )
    if match and title_key(match['title']) != title_key(current_title):
        prefix = lines[-1].strip()[:match.start()].rstrip()
        return '\n'.join(lines[:-1] + ([prefix] if prefix else [])).rstrip(), match[0]
    return text, None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "data/historical_sources/song_officials")
    parser.add_argument("--delay", type=float, default=1.0)
    parser.add_argument("--supplements", action="store_true", help="Include selection, finance, military and geography chapters")
    parser.add_argument("--all-huiyao", action="store_true", help="Archive every available Huiyao chapter, with a separate officials subset")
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
        if (args.all_huiyao or title.startswith(prefixes)) and url not in seen:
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
                     "url": f"https://zh.wikisource.org/wiki/宋史/卷{vol:03d}", "parser": "wikisource"})
    records = []
    for i, job in enumerate(jobs, 1):
        directory = out / job["book"]
        directory.mkdir(exist_ok=True)
        raw = directory / (job["key"] + ".html")
        txt = directory / (job["key"] + ".txt")
        meta = directory / (job["key"] + ".json")
        record = dict(job)
        saved = {}
        try:
            if meta.exists() and raw.exists() and txt.exists():
                saved = json.loads(meta.read_text(encoding="utf-8"))
                if saved.get("status") == "downloaded" and saved.get("url") == job["url"] and saved.get("parser_version") == PARSER_VERSION and saved["text_sha256"] == sha(txt.read_bytes()) and saved["raw_sha256"] == sha(raw.read_bytes()):
                    records.append(saved)
                    continue
            if saved.get("status") == "downloaded" and saved.get("url") == job["url"] and raw.exists() and saved.get("raw_sha256") == sha(raw.read_bytes()):
                html_bytes = raw.read_bytes()
            else:
                html_bytes = fetch(job["url"]).content
            html_text = html_bytes.decode("utf-8")
            page = BeautifulSoup(html_text, "html.parser")
            heading = page.select_one("#chapter-title" if job["parser"] == "shicihui" else "#firstHeading")
            expected_title = job["title"] if job["parser"] == "shicihui" else f"宋史/卷{job['volume']:03d}"
            if heading is None or title_key(expected_title) not in title_key(heading.get_text()):
                raise ValueError("网页标题与请求章节不符")
            content = page.select_one("#chapter-text" if job["parser"] == "shicihui" else "#mw-content-text .mw-parser-output")
            if content is None:
                raise ValueError("正文 selector 未找到")
            if job["parser"] == "wikisource":
                for node in content.select("script,style,.mw-editsection,.ws-header,.noprint,.navbox,.catlinks,.licenseContainer,.licensetpl"):
                    node.decompose()
                for node in content.select("p,h1,h2,h3,h4,li,tr"):
                    node.append("\n\n")
            text = re.sub(r"\n[ \t]*\n(?:[ \t]*\n)+", "\n\n", content.get_text("", strip=False)).strip()
            removed_heading = None
            if job["parser"] == "shicihui":
                text, removed_heading = clean_huiyao_trailing_heading(text, job["title"])
            if not text:
                raise ValueError("正文为空")
            raw.write_bytes(html_bytes)
            txt.write_text(text + "\n", encoding="utf-8")
            revision = re.search(r'"wgRevisionId":(\d+)', html_text)
            record.update(status="downloaded", parser_version=PARSER_VERSION, characters=len(text),
                          removed_trailing_heading=removed_heading,
                          warnings=["正文少于500字，可能残缺，需核对底本"] if len(text) < 500 else [],
                          retrieved_at=saved.get("retrieved_at", datetime.now(timezone.utc).isoformat()),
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
        with (out / f"{book}_职官专集.txt").open("w", encoding="utf-8") as handle:
            for record in entries:
                if record["section"] == "职官":
                    handle.write(f"\n\n===== {record['title']} =====\n来源：{record['url']}\n\n")
                    handle.write((out / record["text_path"]).read_text(encoding="utf-8"))
    present = {r["volume"] for r in records if r["book"] == "宋会要辑稿" and r["section"] == "职官" and r["status"] == "downloaded"}
    coverage = {"huiyao_expected_zhiguan_volumes": 79, "huiyao_downloaded_zhiguan_volumes": sorted(present),
                "huiyao_missing_zhiguan_volumes": sorted(set(range(1, 80)) - present),
                "failed": [r for r in records if r["status"] == "failed"],
                "downloaded_pages": sum(r["status"] == "downloaded" for r in records),
                "characters": sum(r.get("characters", 0) for r in records)}
    coverage["huiyao_section_coverage"] = {}
    for section, expected in {"职官": 79, "选举": 34, "食货": 70, "兵": 29, "方域": 21}.items():
        found = set()
        for record in records:
            if record["book"] == "宋会要辑稿" and record["status"] == "downloaded" and record["title"].startswith(section):
                found.add(number(record["title"][len(section):]))
        coverage["huiyao_section_coverage"][section] = {"expected": expected, "downloaded": sorted(found), "missing": sorted(set(range(1, expected + 1)) - found)}
    coverage["songshi_section_coverage"] = {}
    for section in sorted({j["section"] for j in jobs if j["book"] == "宋史"}):
        expected = {j["volume"] for j in jobs if j["book"] == "宋史" and j["section"] == section}
        found = {r["volume"] for r in records if r["book"] == "宋史" and r["section"] == section and r["status"] == "downloaded"}
        coverage["songshi_section_coverage"][section] = {"expected": sorted(expected), "downloaded": sorted(found), "missing": sorted(expected - found)}
    hashes = {}
    duplicates = []
    for record in records:
        if record["status"] == "downloaded":
            key = record["text_sha256"]
            if key in hashes:
                duplicates.append([hashes[key], record["url"]])
            hashes[key] = record["url"]
    coverage["duplicate_text_warnings"] = duplicates
    coverage["short_text_warnings"] = [{"title": r["title"], "url": r["url"], "characters": r["characters"]}
                                       for r in records if r.get("warnings")]
    coverage["quality_boundary"] = "已校验请求标题、非空正文、散列和已列分卷覆盖；未逐字对照影印本，网站目录及单卷正文仍可能缺失。除上述会要五门外，其他门类尚未校验原书卷数。"
    (out / "coverage.json").write_text(json.dumps(coverage, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(coverage, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
