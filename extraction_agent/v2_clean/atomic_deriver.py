"""V2 原子操作推导的兼容入口。"""
from extraction_agent.graph.contract import atomic_spec_error, quarantine_relations, terminated_sources
from extraction_agent.graph.atomic_deriver import (
    PUNCT_RE, CLAUSE_SPLIT_RE, BOOK_IN_TIME_RE, LEADING_ERA_PAREN_RE,
    clean_raw_time_text, reconcile_event_deactivations, reconcile_event_activations,
    strict_ground_quote, find_verbatim_clause_for_term, SUBTYPE_LABELS,
    OP_TO_AXIS, ATTRIBUTE_KEYS, clean_actor_name, _transform_code,
    transform_projection, duty_identity_parts, derive_event_atomic_subtypes,
    atomic_operation_record, operation_relations, unshared_operation_relations,
    quarantine_operation, rewrite_linked_operation, reconcile_subordination_merges,
    deduplicate_citations, cleanup_empty_events,
    recompute_canonical_entities as recompute_v2_canonical_entities,
    enforce_guardrails as enforce_v2_guardrails,
    deduplicate_relationships as deduplicate_v2_relationships,
)
