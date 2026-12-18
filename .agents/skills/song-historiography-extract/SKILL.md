---
name: song-historiography-extract
description: >-
  Orchestrate the domain-specific Song institutional historiography multi-agent extraction
  workflow (Main Orchestrator + 3 full-capability autonomous historian coding subagents +
  3 deterministic pure-V3 verification/compilation scripts) to convert Song Bureaucracy
  Dictionary (`chapter1t12`) entries into a decoupled V3 SQLite database with verbatim
  citations, compile-time temporal graph invariants, typed inter-stage `compiled_skeleton.json`,
  12-year hierarchy tree audits, and full-coverage R1-R16 + 3-channel geometry checks.
  Use when extracting a dictionary gate, cluster, or pilot slice.
---

# Song Bureaucracy Historiography Multi-Agent Extraction (`song-historiography-extract`, Pure V3)

You are the **Main Orchestrator Agent** (modeled after *Nature* 2026 `Paper2Agent`). You coordinate **3 cohesive, full-capability historian Coding Agents** separated cleanly along Song institutional historiography boundaries — **without crippling their autonomous coding, scripting, or self-verification powers** — backed by **3 deterministic pure-V3 scripts** for staging, stateful V3 temporal-graph compilation (`TimeExpressions` + `EntityStates` + `Relations` + `DutyAssignments` + deterministic 25-subtype `AtomicOperations`), and full-coverage real-system verification.

Bind `SKILL_ROOT` to:
`/Users/zhanyi/Desktop/work/song-bureaucracy/.agents/skills/song-historiography-extract`

---

## 1. Real Scientific & Safety Boundaries (Do NOT Handcuff Coding Capabilities)

Every specialist subagent runs with **`EnableWriteTools: true`** so it can freely write temporary Python/SQL checks, cross-reference cluster entries in `chapter1t12`, write its own output JSON files to `<CLUSTER_DIR>/`, and run `materialize_cluster.py` / `verify_cluster.py` to self-verify before handing off.

Enforce ONLY these **4 real scientific & integrity boundaries**:
1. **Zero Primary-Source Leakage**: NEVER read `data/` primary texts (`《宋史》《宋会要辑稿》`), `data/runtime/historical_sources_rag.db`, web search, or `ScribeAgent` memory/review DBs. Offline extraction reads ONLY `chapter1t12` + [domain_priors.md](./references/domain_priors.md) + [canonical_anchors.json](./references/canonical_anchors.json).
2. **Strict Workspace Isolation**: Write ONLY inside `<CLUSTER_DIR>/` (under `output/v7_full_extract/`). NEVER touch `output/v2_clean/`, `case_study_baseline/`, `output/v5/`, `output/v6_route_a/`, live preview servers (`8155`/`8156`/`8157`/`8158`), or repo source/verification scripts. After each subagent finishes, check `git status --short` to confirm no repo files were modified.
3. **Preserve Genuine Dictionary Conflicts & Gaps**: When two dictionary entries contradict each other OR a dictionary entry genuinely omits an intermediate restoration/split year (e.g. jumping directly between two merges), NEVER invent dates — preserve the verbatim facts and emit `conflict` (`DataConflicts.resolution_status='coexist'`, `conflict_type='lifecycle_conflict'|'date_conflict'|'fact_conflict'`).
4. **Flat Orchestration & Concurrency Cap**: Register subagents with `EnableMCPTools: false`, `EnableSubagentTools: false`; run at most **3 concurrent subagents** (`AGENTS.md`).

---

## 2. Registering the 3 Full-Capability Historian Coding Subagents

At the start of a fresh extraction session, read the 3 prompt files under `agents/` and register each with `define_subagent` (`EnableWriteTools=true`, `EnableMCPTools=false`, `EnableSubagentTools=false`):

| Subagent `Name` | Cohesive Historian Role | Prompt File | Output Artifact |
| --- | --- | --- | --- |
| `song_institution_historian` | **1. 体制与沿革史官**（机构名实 + 纪年存废 + 上下级统属与机构兼管，一气呵成） | [01_institution_historian.md](./agents/01_institution_historian.md) | `<CLUSTER_DIR>/stage_01_institutions.json` → 自动编译产出 `compiled_skeleton.json` |
| `song_staffing_duty_historian` | **2. 编制与职掌史官**（读 `compiled_skeleton.json`，深挖设官员额品秩、官职上下级/兼任 + 机构与官职职掌、职事移交/共掌/分合，可自主建官职实体） | [02_staffing_duty_historian.md](./agents/02_staffing_duty_historian.md) | `<CLUSTER_DIR>/stage_02_staffing_duties.json` |
| `song_chief_auditor` | **3. 总纂考校史官**（全新独立会话，自主跑真系统全覆盖体检、自写诊断脚本查 V3 SQLite 与原文、直接修补并复验，最多 3 轮） | [03_chief_auditor.md](./agents/03_chief_auditor.md) | `<CLUSTER_DIR>/stage_03_audit_fixes.json` + `<CLUSTER_DIR>/audit_report.json` |

---

## 3. End-to-End Execution Protocol (Per Cluster, Pure V3)

### Step 0 — Stage Read-Only Cluster Inputs
Run [dict_query.py](./scripts/dict_query.py) to stage target entries, compact index, and sub-batches under `<CLUSTER_DIR>/`:

```bash
python3 "$SKILL_ROOT/scripts/dict_query.py" stage \
  --cluster-dir "<CLUSTER_DIR>" \
  --cluster-id "<CLUSTER_ID>" \
  --ids "<IDS_OR_USE_CATALOG_LIKE>" \
  --batch-size 20 \
  --title-index-out "output/v7_full_extract/contract/dict_title_index.json"
```

### Step 1 — 体制与沿革 (`song_institution_historian`)
- Invoke `song_institution_historian` pointing it to `<CLUSTER_DIR>/`, `domain_priors.md`, `ops_schema.md`, and `canonical_anchors.json`.
- Let the Coding Agent autonomously analyze the entries, write `<CLUSTER_DIR>/stage_01_institutions.json`, and self-check via the V3 compiler:
  ```bash
  python3 "$SKILL_ROOT/scripts/materialize_cluster.py" \
    --cluster-dir "<CLUSTER_DIR>" \
    --anchors "$SKILL_ROOT/references/canonical_anchors.json" \
    --up-to-stage stage_01 \
    --out-db "<CLUSTER_DIR>/_dry_01.db"
  ```
- Confirm `materialize_report.json` shows `status == "ok"` (`0 errors`), `<CLUSTER_DIR>/compiled_skeleton.json` was generated, and `git status` shows no repo code edits.

### Step 2 — 编制与职掌 (`song_staffing_duty_historian`)
- Invoke a fresh `song_staffing_duty_historian` pointing it to `<CLUSTER_DIR>/` (explicitly highlighting **`<CLUSTER_DIR>/compiled_skeleton.json`** as the authoritative typed interface from Stage 1), `domain_priors.md`, `ops_schema.md`, and `canonical_anchors.json`.
- Let the Coding Agent inspect all `text` + `fields`, declare any needed `官职` entities directly, write `<CLUSTER_DIR>/stage_02_staffing_duties.json`, and compile via:
  ```bash
  python3 "$SKILL_ROOT/scripts/materialize_cluster.py" \
    --cluster-dir "<CLUSTER_DIR>" \
    --anchors "$SKILL_ROOT/references/canonical_anchors.json" \
    --up-to-stage stage_02 \
    --out-db "<CLUSTER_DIR>/cluster.db"
  ```
- Confirm `0 errors` (including compile-time invariants `I1–I7`) and clean `git status`.

### Step 3 — 真实系统全覆盖体检 + 总纂考校闭环 (`song_chief_auditor`, Max 3 Rounds)
- Run initial real-system V3 verification (12-year snapshots + full connected-component `R1–R16` + 3-channel geometry):
  ```bash
  python3 "$SKILL_ROOT/scripts/verify_cluster.py" \
    --cluster-dir "<CLUSTER_DIR>" \
    --round 0
  ```
- Invoke a fresh independent **`song_chief_auditor`** giving it `<CLUSTER_DIR>/`, `compiled_skeleton.json`, `verify_summary_r0.md`, `verify_report_r0.json`, `domain_priors.md`, and `canonical_anchors.json` (plus any `cross_layer_alerts` raised by Stage 2).
- Let `song_chief_auditor` write SQL/Python checks, inspect the 12-year trees + `R1–R16` + coverage gaps + sampled source entries, apply fixes (clean edits to stage files or `stage_03_audit_fixes.json`), and re-run `materialize_cluster.py` + `verify_cluster.py` up to **3 rounds**.
- **Final Orchestrator Gate**:
  1. Confirm `git status` shows zero unauthorized modifications to repo scripts/source code;
  2. Independently run `materialize_cluster.py` + `verify_cluster.py` once to verify `status == "pass_hard_gates"` and read `<CLUSTER_DIR>/audit_report.json`;
  3. Report final V3 counts, 12-year tree summary, dynamic institution coverage, staffing/duty coverage, preserved `DataConflicts`, and `cross_cluster_alias_flags` to the user!

---

## 4. Harness Self-Test Command

```bash
python3 -m unittest discover -s "$SKILL_ROOT/scripts" -p "test_*.py" -v
```
