"""Four orthogonal, zero-fallback V5 stages (no stage imports another stage)."""

from .s1_extract import run_stage1
from .s2_resolve import run_stage2
from .s3_align import run_stage3
from .s4_materialize import run_stage4

__all__ = ["run_stage1", "run_stage2", "run_stage3", "run_stage4"]
