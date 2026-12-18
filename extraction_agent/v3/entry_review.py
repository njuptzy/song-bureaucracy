from extraction_agent.graph.entry_review import apply_review as _apply_review
from . import local_references


def apply_review(raw: dict, review: dict, full_text: str, ground) -> tuple[dict, dict]:
    return _apply_review(raw, review, full_text, ground, bind=local_references.bind)
