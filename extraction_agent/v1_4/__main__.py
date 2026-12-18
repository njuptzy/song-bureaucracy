import argparse
from contextlib import closing
from pathlib import Path

from .agent import make_client, process_entry
from .database import Database


def main():
    parser = argparse.ArgumentParser(description="V1.4 逐条交互抽取，直接写入新图谱库")
    parser.add_argument("--ids", nargs="+", type=int, required=True)
    parser.add_argument("--dictionary", default="data/database/song_bureaucracy_dictionary_ch1t12.db")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    client = make_client()
    with closing(Database(args.dictionary, "chapter1t12", args.output)) as db:
        for entry_id in args.ids:
            first, second = process_entry(db, client, entry_id)
            print(f"{entry_id} 已提交，读 {first} 轮，写 {second} 轮", flush=True)


if __name__ == "__main__":
    main()
