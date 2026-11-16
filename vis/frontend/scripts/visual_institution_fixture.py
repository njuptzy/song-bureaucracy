"""Build a formal-data visual fixture without opening any revision/model store."""
import argparse
import json
from pathlib import Path
import sys
from urllib.request import urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))
from institution_evolution import InstitutionEvolutionService


def main():
    """命令行入口：结合本地核心快照、结果库与运行中服务的实体详情接口，生成单个机构的离线视觉测试沿革 fixture JSON。"""
    parser = argparse.ArgumentParser()
    parser.add_argument("--core", type=Path, required=True)
    parser.add_argument("--entries-db", type=Path, required=True)
    parser.add_argument("--origin", required=True)
    parser.add_argument("--entity", type=int, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if not args.entries_db.is_file():
        raise ValueError("Missing entries database; pass --entries-db")

    def details(entity_id):
        with urlopen(f"{args.origin}/api/details/entity/{entity_id}", timeout=45) as response:
            return json.load(response)

    service = InstitutionEvolutionService(
        script=Path(__file__).with_name("build_institution_evolution.mjs"),
        entries_db=lambda: args.entries_db,
        fingerprint=lambda: "visual-fixture",
        core_payload=args.core.read_bytes,
        entity_details=details,
    )
    args.output.write_bytes(service.get(args.entity))


if __name__ == "__main__":
    main()
