from extraction_agent.graph.local_references import bind as _bind
from . import entity_admission


def bind(raw: dict, text: str, ground, issues: list[dict]) -> dict:
    return _bind(raw, text, ground, issues, admission=entity_admission)
