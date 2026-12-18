"""Run a frozen batch. Each checkpoint belongs to one code and source fingerprint."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
import time

from .pipeline.agents import Session, client, dump, extract
from .pipeline.fusion import collect, resolve, owners, decide, conflicts, reconcile


def save(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_text(dump(value))
    temp.replace(path)


def run(entries, root, workers=6, factory=client, references=None):
    from .pipeline.materialize import materialize

    start = time.monotonic()
    root.mkdir(parents=True, exist_ok=True)
    code = b"".join(p.read_bytes() for p in sorted(Path(__file__).parent.rglob("*.py")))
    code += (Path(__file__).resolve().parents[1] / "v1_4/events.py").read_bytes()
    manifest = dict(code=sha256(code).hexdigest(), inputs=sha256(dump(entries).encode()).hexdigest(),
                    references=sha256(dump(references).encode()).hexdigest(),
                    ids=[e["id"] for e in entries], model="gpt-6-sol", workers=workers)
    marker = root / "manifest.json"
    if marker.exists() and json.loads(marker.read_text()) != manifest:
        raise ValueError("输入或代码改变，请使用独立实验目录")
    save(marker, manifest)
    if (root / "summary.json").exists():
        return json.loads((root / "summary.json").read_text())
    stats = {}

    def job(name, fn):
        cache = root / (name + ".json")
        if not cache.exists():
            result = Session(factory(), entries, name, references).run(fn)
            save(cache, result)
        row = json.loads(cache.read_text())
        result = row.pop("result")
        stats[name] = row
        print(name, row, flush=True)
        return result

    with ThreadPoolExecutor(max_workers=workers) as pool:
        def read(e):
            return e["id"], job(f"read_{e['id']}", lambda ask: extract(e, entries, ask))

        parts = dict(pool.map(read, entries))
        local, candidates = collect(parts)
        graph = job("identity", lambda ask: resolve(local, candidates, ask))
        entities = graph["entities"].copy()
        facts = dict(enumerate(graph["facts"]))
        pending = list(graph["pending"])
        history = []
        next_id = len(facts)

        def combine(groups, stage, notes=()):
            nonlocal next_id

            def work(ids):
                name = f"{stage}_{ids[0]}"
                result = job(name, lambda ask: decide(ids, facts, entities, ask, notes))
                return name, ids, result

            # Workers see the same snapshot. Only the coordinator allocates IDs.
            results = list(pool.map(work, groups))
            for name, ids, result in results:
                for i in ids:
                    del facts[i]
                facts.update({int(k): v for k, v in result["rows"].items()})
                entities.update(result["created"])
                for edit in result["edits"]:
                    if edit["operation"]["tool"] == "add":
                        edit["new_id"] = next_id
                        facts[next_id] = edit["after"]
                        next_id += 1
                pending.extend(result["pending"])
                history.extend(dict(job=name, **edit) for edit in result["edits"])

        cross = [ids for ids in owners(facts).values()
                 if len({facts[i]["evidence"][0]["id"] for i in ids}) > 1]
        combine(cross, "synthesis")
        for iteration in range(3):
            ordered = [facts[i] for i in sorted(facts)]
            save(root / f"graph_{iteration}.json",
                 dict(entities=entities, facts=ordered, ids=sorted(facts), pending=pending))
            db = root / f"graph_{iteration}.db"
            if not db.exists():
                tmp = root / f"graph_{iteration}_{time.time_ns()}.db"
                errors = materialize(tmp, entries, entities, ordered)
                if any(errors.values()):
                    raise ValueError(errors)
                tmp.rename(db)
            issues = list(conflicts(facts, before_grouping=True))
            if not (issues or pending) or iteration == 2 or not facts:
                break
            # Resolve cross-owner decisions on the joined batch after the parallel phase.
            notes = dict(pending=pending, conflicts=issues)
            pending = []
            before = facts.copy()
            combine([sorted(facts)], f"review{iteration + 1}", notes)
            if before == facts:
                save(root / f"graph_{iteration}.json",
                     dict(entities=entities, facts=ordered, ids=sorted(facts), pending=pending))
                break
        if any(f["kind"] == "上下级机构" for f in facts.values()) or sum(f.get("action", "attest") != "attest" or f.get("event_type") not in (None, "record")
               for f in facts.values()) >= 2:
            result = job("events", lambda ask: reconcile(facts, entities, ask, pending))
            entities.update(result["created"])
            facts = {int(k): v for k, v in result["rows"].items()}
            pending = result["pending"]
            used = {f[k] for f in facts.values() for k in ("a", "b") if k in f}
            entities = {k: v for k, v in entities.items() if k in used}
            history.extend(dict(job="events", **edit) for edit in result["edits"])
            issues = list(conflicts(facts))
            ordered = [facts[i] for i in sorted(facts)]
            save(root / "final.json", dict(entities=entities, facts=ordered, ids=sorted(facts), pending=pending))
            db = root / "final.db"
            if not db.exists():
                tmp = root / f"final_{time.time_ns()}.db"
                materialize(tmp, entries, entities, ordered)
                tmp.rename(db)
    save(root / "edits.json", history)
    summary = dict(database=db.name, candidates=len(candidates), final=len(facts),
                   unresolved=issues, pending=pending, jobs=stats,
                   elapsed=round(time.monotonic() - start, 2))
    save(root / "summary.json", summary)
    return summary


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--ids", nargs="+", type=int, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--dictionary", type=Path, default=Path("data/database/song_bureaucracy_dictionary_ch1t12.db"))
    opts = parser.parse_args()
    entries = []
    with closing(sqlite3.connect(opts.dictionary.resolve().as_uri()+"?mode=ro", uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        for eid in dict.fromkeys(opts.ids):
            row = dict(conn.execute("SELECT id,title,page,catalog,text,fields FROM chapter1t12 WHERE id=?", (eid,)).fetchone())
            row.update(id=eid, fields=json.loads(row["fields"] or "{}"))
            entries.append(row)
        references = []
        for r in conn.execute("SELECT id,title,page,text,fields FROM chapter1t12 ORDER BY id"):
            references.append(dict(r) | {"fields": json.loads(r["fields"] or "{}")})
    result = run(entries, opts.output, opts.workers, references=references)
    print(result["database"], result["final"], result["elapsed"])


if __name__ == "__main__":
    main()
