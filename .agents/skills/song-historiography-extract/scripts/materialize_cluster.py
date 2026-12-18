#!/usr/bin/env python3
"""Pure V3 stateful temporal-graph compiler for `song-historiography-extract`.

Replaces stateless V2 row-dumping with a clean V3 decoupled compiler:
1. Decoupled V3 Schema (`vis.backend.v3_schema`):
   - `TimeExpressions` holds normalized Song calendar expressions shared across all fact tables.
   - `EntityStates` stores ONLY an entity's own lifecycle transitions & intrinsic attributes;
     `collective`, `hierarchy`, `staff` (org side), and `duty` edges NEVER pollute `EntityStates`.
   - `Relations` links `(subject_entity_id, object_entity_id, time_id)` directly with explicit
     `edge_action` and `evolve_kind`.
   - `DutyAssignments` + `DutyEvolutions` are the sole relational source of truth for `E_D`.
   - `AtomicOperations` (4 axes, 25 subtypes) is 100% deterministically compiled in `finalize()`.
2. Compile-Time Temporal Graph Invariants (`validate_graph_invariants`):
   Rejects provably illegal V3 graph states at Stage 1 / Stage 2 compile time with exact
   `stage | file[idx]` error pointers:
   - I1: Axis A termination (`deactivate`) vs same-moment Axis C `#15` `ev_duty_transfer`
   - I2: Axis B parent-child oversight mislabeled as `#15b` `is_shared` peer co-duty
   - I3: `bounded`/`range` `EntityStates(attest/preserve)` overhanging exact final abolition
   - I4: Duplicate exact `上下级机构(detach)` on the same `(parent, child)` without intervening `attach`
   - I5: Same-moment `activate` vs `deactivate` lifecycle clash (`R13`)
   - I6: Mutual hierarchy cycle (`A↔B`) or same-moment bidirectional evolution deadlock (`R14/R15`)
   - I7: Undocumented exact post-abolition activity (`EntityStates`/`Relations`/`DutyAssignments`)
         after exact final abolition unless documented via `DataConflicts(conflict_type='lifecycle_conflict')`
3. Typed Inter-Stage Interface (`compiled_skeleton.json`):
   Automatically emits a compiled institution/office skeleton manifest after every successful
   compilation so Stage 2 (`song_staffing_duty_historian`) and Stage 3 (`song_chief_auditor`)
   read authoritative lifespans, terminating moments, active parent timelines, and exact
   month-level `raw_time` strings instead of manually guessing across hundreds of raw ops.
"""

from __future__ import annotations

import argparse
from collections import defaultdict
import json
from pathlib import Path
import sqlite3
import sys
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[4]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from vis.backend.institution_categories import classify_institution  # noqa: E402
from vis.backend.v3_schema import (  # noqa: E402
    PRODUCTION_V3_DDL,
    SUBTYPE_CODE_TO_EVOLVE_KIND,
    V3_CORE_TABLES,
    compile_atomic_operations,
    ensure_time_expression,
    init_v3_db,
    parse_raw_time,
)

DEFAULT_DICT_DB = Path(
    "/Users/zhanyi/.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_dictionary_ch1t12.db"
)

VALID_INST_CATS = {"内廷机构", "中央机构", "路级机构", "州县机构", "军队机构"}
VALID_DUTY_CATS = {"财赋", "综合政务", "军政", "礼乐", "文书机要", "宫禁供奉", "司法监察", "铨选", "营造"}
VALID_ALIAS_KINDS = {"简称", "全称", "别称", "旧称"}
VALID_STAFF_ROLES = {"长官", "副贰", "属官", "吏人", "兵匠"}
VALID_OFFICE_ROLES = {"职事官", "差遣", "寄禄官", "职名", "勋爵", "吏役"}
VALID_TRACKS = {"文官", "武官", "内侍", "吏人", "技术官", "女官", "宗室", "僧道"}
VALID_QUOTA_SCOPES = {"per_office", "institution_total", "per_sub_unit", "indeterminate", "unrecorded"}
VALID_CONTROL_MODES = {"actual", "nominal", "dual"}
VALID_CONFLICT_TYPES = {"date_conflict", "lifecycle_conflict", "fact_conflict"}
VALID_DUTY_STATES = {"full", "residual", "none", "added"}
VALID_ATTR_KINDS = {"quota", "grade", "duty_state", "office_role", "personnel_track", "nature"}

INST_TRANSFORM_CODES = {3, 4, 5, 7, 8}
OFFICE_TRANSFORM_CODES = {6, 9}

STAGE_ORDER = [
    ("stage_01", "stage_01_institutions*.json"),
    ("stage_02", "stage_02_staffing_duties*.json"),
    ("stage_03", "stage_03_audit_fixes*.json"),
]

QuotePair = tuple[int, str]


def load_dict_blobs(dict_db: Path = DEFAULT_DICT_DB) -> tuple[dict[int, dict[str, Any]], dict[int, str]]:
    con = sqlite3.connect(f"file:{dict_db}?mode=ro", uri=True)
    try:
        rows = con.execute("SELECT id, title, catalog, page, text, fields FROM chapter1t12").fetchall()
    finally:
        con.close()
    by_id: dict[int, dict[str, Any]] = {}
    blobs: dict[int, str] = {}
    for eid, title, catalog, page, text, fields_raw in rows:
        fields: dict[str, Any] = {}
        if fields_raw:
            try:
                parsed = json.loads(fields_raw)
                if isinstance(parsed, dict):
                    fields = parsed
            except Exception:
                fields = {"_raw": str(fields_raw)}
        entry = {
            "id": int(eid),
            "title": str(title or "").strip(),
            "catalog": str(catalog or "").strip(),
            "page": str(page or "").strip(),
            "text": str(text or ""),
            "fields": fields,
        }
        by_id[int(eid)] = entry
        parts = [entry["title"], entry["text"]]
        for k, v in fields.items():
            parts.append(f"{k}{v}")
            parts.append(str(v))
        blobs[int(eid)] = "\n".join(parts)
    return by_id, blobs


def validate_quotes(
    raw_quotes: Any,
    entry_blobs: dict[int, str],
    dict_entries: dict[int, dict[str, Any]],
    *,
    op_desc: str,
    allowed_entry_ids: set[int] | None = None,
) -> list[QuotePair]:
    if not isinstance(raw_quotes, list) or not raw_quotes:
        raise ValueError(f"{op_desc}: 缺少 quotes（每条事实必须提供至少 1 条逐字引文 [dict_entry_id, quote_text]）")
    out: list[QuotePair] = []
    for item in raw_quotes:
        if not isinstance(item, (list, tuple)) or len(item) != 2:
            raise ValueError(f"{op_desc}: quotes 元素必须是 [dict_entry_id, quote_text]，实际为 {item!r}")
        try:
            did = int(item[0])
        except (TypeError, ValueError) as exc:
            raise ValueError(f"{op_desc}: dict_entry_id 必须是整数，实际为 {item[0]!r}") from exc
        q = str(item[1] or "").strip()
        if did not in entry_blobs:
            raise ValueError(f"{op_desc}: dict_entry_id={did} 不存在于辞典库")
        if allowed_entry_ids is not None and did not in allowed_entry_ids:
            title = dict_entries[did]["title"]
            raise ValueError(f"{op_desc}: 越界引文！词条 #{did}《{title}》不在本批授权词条范围内（禁止顺手抽取批外词条）")
        if not q:
            raise ValueError(f"{op_desc}: 引文为空 (dict_entry_id={did})")
        if q not in entry_blobs[did]:
            title = dict_entries[did]["title"]
            raise ValueError(f"{op_desc}: 逐字校验失败！引文不是词条 #{did}《{title}》原文的连续子串: {q!r}")
        out.append((did, q))
    return out


class ClusterCompilerV3:
    """Pure V3 stateful temporal-graph compiler with provenance-tracked compile-time invariants."""

    def __init__(
        self,
        out_db: Path,
        dict_entries: dict[int, dict[str, Any]],
        entry_blobs: dict[int, str],
        *,
        allowed_entry_ids: set[int] | None = None,
        pipeline_tag: str = "song_historiography_extract_v3",
    ):
        self.out_db = Path(out_db)
        self.dict_entries = dict_entries
        self.entry_blobs = entry_blobs
        self.allowed_entry_ids = allowed_entry_ids
        self.pipeline_tag = pipeline_tag
        self.conn = init_v3_db(self.out_db, pipeline_tag=pipeline_tag)

        self.entities: dict[str, int] = {}
        self.id_to_primary_key: dict[int, str] = {}
        self.entity_meta: dict[str, dict[str, Any]] = {}
        self.title_type_to_key: dict[tuple[str, str], str] = {}
        self.duties: dict[str, int] = {}
        self.pending_canon: list[tuple[str, str]] = []
        self.anchors_by_key: dict[str, dict[str, Any]] = {}

        # Per-row source provenance for precise compile-time error reporting
        self.state_origin: dict[int, str] = {}
        self.rel_origin: dict[int, str] = {}
        self.da_origin: dict[int, str] = {}
        self.ev_origin: dict[int, str] = {}

    def load_anchors(self, anchors_path: Path | None) -> None:
        if not anchors_path or not anchors_path.is_file():
            return
        data = json.loads(anchors_path.read_text(encoding="utf-8"))
        for item in data.get("anchors") or []:
            key = str(item.get("key") or "").strip()
            if key:
                self.anchors_by_key[key] = item

    def _cite(self, table: str, target_id: int, quotes: list[QuotePair]) -> None:
        seen: set[QuotePair] = set()
        for did, q in quotes:
            if (did, q) in seen:
                continue
            seen.add((did, q))
            e = self.dict_entries[did]
            cit = f"《中国历代官制大辞典·宋代卷》#{did}《{e['title']}》(p.{e.get('page') or '?'})"
            self.conn.execute(
                "INSERT INTO Citations(target_table, target_id, dict_entry_id, citation, quotation, source_doc_id) VALUES (?, ?, ?, ?, ?, NULL)",
                (table, target_id, did, cit, q),
            )

    def _time(self, raw_time: str | None) -> int:
        rt = (raw_time or "").strip() or "原文未载"
        tid, _ = ensure_time_expression(self.conn, rt, allow_unresolved=False)
        return tid

    def register_entity(
        self,
        key: str,
        title: str,
        entity_type: str = "机构",
        *,
        dict_id: int | None = None,
        inst_category: str | None = None,
        canonical_of: str | None = None,
        note: str | None = None,
        quotes: list[QuotePair] | None = None,
    ) -> int:
        key = str(key).strip()
        title = str(title).strip()
        if entity_type not in ("机构", "官职"):
            raise ValueError(f"entity({key}): entity_type 只能为 '机构' 或 '官职'，实际为 {entity_type!r}")
        if not key or not title:
            raise ValueError(f"entity 缺少 key 或 title: key={key!r}, title={title!r}")

        if key in self.entities:
            eid = self.entities[key]
            if quotes:
                self._cite("Entities", eid, quotes)
            return eid

        if (title, entity_type) in self.title_type_to_key:
            existing_key = self.title_type_to_key[(title, entity_type)]
            eid = self.entities[existing_key]
            self.entities[key] = eid
            self.entity_meta[key] = self.entity_meta[existing_key]
            if quotes:
                self._cite("Entities", eid, quotes)
            return eid

        cat: str | None = None
        if entity_type == "机构":
            if inst_category is not None:
                if inst_category not in VALID_INST_CATS:
                    raise ValueError(f"entity({key}): 非法 inst_category={inst_category!r}，允许值为 {sorted(VALID_INST_CATS)}")
                cat = inst_category
            else:
                e = self.dict_entries.get(int(dict_id)) if dict_id is not None else None
                catalogs = [str(e["catalog"])] if (e and e.get("catalog")) else []
                cat, _ = classify_institution([], catalogs, title=title)
                if cat not in VALID_INST_CATS:
                    cat = "中央机构"
        else:
            if inst_category is not None:
                raise ValueError(f"entity({key}): 官职实体的 inst_category 必须为 null，不能填 {inst_category!r}")

        cur = self.conn.execute(
            """INSERT INTO Entities(title, type, canonical_entity_id, inst_category, identity_note, source_entry_id)
               VALUES (?, ?, NULL, ?, ?, ?)""",
            (title, entity_type, cat, note, int(dict_id) if dict_id is not None else None),
        )
        eid = int(cur.lastrowid)
        self.entities[key] = eid
        self.id_to_primary_key[eid] = key
        self.entity_meta[key] = {"id": eid, "title": title, "type": entity_type, "inst_category": cat}
        self.title_type_to_key[(title, entity_type)] = key
        if canonical_of:
            self.pending_canon.append((key, str(canonical_of)))
        if quotes:
            self._cite("Entities", eid, quotes)
        return eid

    def _require(self, key: str, role: str, *, expect_type: str | None = None) -> int:
        key = str(key).strip()
        if key not in self.entities and key in self.anchors_by_key:
            a = self.anchors_by_key[key]
            did = a.get("source_entry_id")
            q_list: list[QuotePair] = []
            if did and int(did) in self.dict_entries:
                q_list = [(int(did), self.dict_entries[int(did)]["title"])]
            self.register_entity(
                key,
                str(a["title"]),
                str(a.get("type") or "机构"),
                dict_id=int(did) if did is not None else None,
                inst_category=a.get("inst_category"),
                note=a.get("note") or "全库标准锚点引用",
                quotes=q_list or None,
            )
        if key not in self.entities:
            prefer_office = expect_type == "官职" or "office" in role.lower()
            candidates: list[str] = []
            if prefer_office and (key, "官职") in self.title_type_to_key:
                candidates = [self.title_type_to_key[(key, "官职")]]
            elif not prefer_office and (key, "机构") in self.title_type_to_key:
                candidates = [self.title_type_to_key[(key, "机构")]]
            else:
                candidates = [k for (t, _), k in self.title_type_to_key.items() if t == key]
            if len(candidates) == 1:
                canon_k = candidates[0]
                self.entities[key] = self.entities[canon_k]
                self.entity_meta[key] = self.entity_meta[canon_k]
            else:
                raise ValueError(f"未知实体 key={key!r}（作为 {role} 引用，须先声明或命中 canonical_anchors）")
        if expect_type is not None:
            actual = self.entity_meta[key]["type"]
            if actual != expect_type:
                title = self.entity_meta[key]["title"]
                raise ValueError(
                    f"名实类型违规：{role} 引用了实体 {key}《{title}》，其类型为 '{actual}'，但该关系要求 '{expect_type}'"
                )
        return self.entities[key]

    def _event(self, time_id: int, summary: str, parts: list[dict[str, Any]], quotes: list[QuotePair], *, origin: str) -> int:
        cur = self.conn.execute(
            "INSERT INTO Events(time_id, summary, participants_json) VALUES (?, ?, ?)",
            (time_id, summary, json.dumps(parts, ensure_ascii=False)),
        )
        ev_id = int(cur.lastrowid)
        self.ev_origin[ev_id] = origin
        self._cite("Events", ev_id, quotes)
        return ev_id

    def _state(
        self,
        ekey: str,
        time_id: int,
        summary: str,
        lifecycle_effect: str,
        *,
        event_id: int | None = None,
        duty_state: str | None = None,
        office_role: str | None = None,
        personnel_track: str | None = None,
        grade: str | None = None,
        appointment_note: str | None = None,
        attr_update_kind: str | None = None,
        attr_payload: dict[str, Any] | None = None,
        quotes: list[QuotePair] | None = None,
        expect_type: str | None = None,
        origin: str = "",
    ) -> int:
        eid = self._require(ekey, "state", expect_type=expect_type)
        ds = duty_state if duty_state in VALID_DUTY_STATES else None
        if duty_state is not None and ds is None:
            raise ValueError(f"非法 duty_state={duty_state!r}，允许值为 {sorted(VALID_DUTY_STATES)}")
        orole = office_role if office_role in VALID_OFFICE_ROLES else None
        if office_role is not None and orole is None:
            raise ValueError(f"非法 office_role={office_role!r}，允许值为 {sorted(VALID_OFFICE_ROLES)}")
        track = personnel_track if personnel_track in VALID_TRACKS else None
        if personnel_track is not None and track is None:
            raise ValueError(f"非法 personnel_track={personnel_track!r}，允许值为 {sorted(VALID_TRACKS)}")
        akind = attr_update_kind if attr_update_kind in VALID_ATTR_KINDS else None
        if attr_update_kind is not None and akind is None:
            raise ValueError(f"非法 attr_update_kind={attr_update_kind!r}，允许值为 {sorted(VALID_ATTR_KINDS)}")

        cur = self.conn.execute(
            """INSERT INTO EntityStates(
                entity_id, time_id, event_id, summary, lifecycle_effect,
                duty_state, office_role, personnel_track, grade, appointment_note,
                attr_update_kind, attr_payload_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                eid, time_id, event_id, summary, lifecycle_effect,
                ds, orole, track, grade, appointment_note,
                akind, json.dumps(attr_payload or {}, ensure_ascii=False),
            ),
        )
        st_id = int(cur.lastrowid)
        self.state_origin[st_id] = origin
        if quotes:
            self._cite("EntityStates", st_id, quotes)
        return st_id

    def _rel(
        self,
        subj_id: int,
        obj_id: int,
        time_id: int,
        rel_type: str,
        edge_action: str,
        *,
        event_id: int | None = None,
        evolve_kind: str | None = None,
        control_mode: str | None = None,
        staff_role: str | None = None,
        quota_min: int | None = None,
        quota_max: int | None = None,
        quota_text: str | None = None,
        quota_scope: str | None = None,
        is_quota_update: bool = False,
        summary: str = "",
        quotes: list[QuotePair] | None = None,
        origin: str = "",
    ) -> int:
        if subj_id == obj_id:
            raise ValueError(f"{origin}: 关系不允许自环 ({rel_type}, entity_id={subj_id})")
        cm = control_mode if control_mode in VALID_CONTROL_MODES else None
        sr = staff_role if staff_role in VALID_STAFF_ROLES else None
        qs = quota_scope if quota_scope in VALID_QUOTA_SCOPES else None
        qmin = int(quota_min) if quota_min is not None and int(quota_min) >= 0 else None
        qmax = int(quota_max) if quota_max is not None and int(quota_max) >= 0 else None
        cur = self.conn.execute(
            """INSERT INTO Relations(
                event_id, time_id, subject_entity_id, object_entity_id,
                relation_type, edge_action, evolve_kind, control_mode,
                staff_role, quota_min, quota_max, quota_text, quota_scope,
                is_quota_update, summary
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                event_id, time_id, subj_id, obj_id,
                rel_type, edge_action, evolve_kind, cm,
                sr, qmin, qmax, quota_text, qs,
                int(bool(is_quota_update)), summary,
            ),
        )
        rid = int(cur.lastrowid)
        self.rel_origin[rid] = origin
        if quotes:
            self._cite("Relations", rid, quotes)
        return rid

    def _ensure_duty(self, name: str, category: str, description: str | None = None) -> int:
        name = str(name).strip()
        if not name:
            raise ValueError("duty_name 不能为空")
        if category not in VALID_DUTY_CATS:
            raise ValueError(f"非法 duty category={category!r}，允许值为 {sorted(VALID_DUTY_CATS)}")
        if name in self.duties:
            return self.duties[name]
        cur = self.conn.execute(
            "INSERT INTO Duties(canonical_name, category, description, parent_duty_id) VALUES (?, ?, ?, NULL)",
            (name, category, description),
        )
        did = int(cur.lastrowid)
        self.duties[name] = did
        return did

    def _duty_assign(
        self,
        *,
        event_id: int | None,
        time_id: int,
        entity_id: int,
        duty_id: int,
        action: str,
        is_shared: bool,
        scope_note: str | None,
        summary: str,
        quotes: list[QuotePair],
        origin: str,
    ) -> int:
        cur = self.conn.execute(
            """INSERT INTO DutyAssignments(
                event_id, time_id, entity_id, duty_id, action, is_shared, scope_note, summary
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (event_id, time_id, entity_id, duty_id, action, int(bool(is_shared)), scope_note, summary),
        )
        da_id = int(cur.lastrowid)
        self.da_origin[da_id] = origin
        self._cite("DutyAssignments", da_id, quotes)
        return da_id

    def apply_op(self, item: dict[str, Any], *, op_label: str = "op") -> None:
        if not isinstance(item, dict) or "op" not in item:
            raise ValueError(f"{op_label}: 必须是含 'op' 字段的 JSON 对象")
        op = str(item["op"]).strip()

        quotes = validate_quotes(
            item.get("quotes"),
            self.entry_blobs,
            self.dict_entries,
            op_desc=f"{op_label}({op})",
            allowed_entry_ids=self.allowed_entry_ids,
        )

        # ---- 1. Entity, Alias & Collective ----
        if op == "entity":
            raw_key = item.get("key")
            raw_title = item.get("title") or item.get("name")
            if not raw_key or not raw_title:
                raise ValueError(f"{op_label}(entity): 必须提供非空 'key' 与 'title'")
            etype = str(item.get("entity_type") or "机构").strip()
            self.register_entity(
                str(raw_key),
                str(raw_title),
                etype,
                dict_id=item.get("dict_id"),
                inst_category=item.get("inst_category"),
                canonical_of=item.get("canonical_of"),
                note=item.get("note") or item.get("summary"),
                quotes=quotes,
            )
            return

        if op == "alias":
            eid = self._require(item["key"], f"{op_label}(alias).key")
            al = str(item.get("alias") or "").strip()
            if not al:
                raise ValueError(f"{op_label}(alias): alias 不能为空")
            kind = str(item.get("kind") or "别称").strip()
            if kind not in VALID_ALIAS_KINDS:
                raise ValueError(f"{op_label}(alias): 非法 kind={kind!r}，允许值为 {sorted(VALID_ALIAS_KINDS)}")
            existing = self.conn.execute(
                "SELECT id FROM EntityAliases WHERE entity_id = ? AND alias = ?", (eid, al)
            ).fetchone()
            if existing:
                aid = int(existing[0])
            else:
                cur = self.conn.execute(
                    "INSERT INTO EntityAliases(entity_id, alias, kind, period) VALUES (?, ?, ?, ?)",
                    (eid, al, kind, item.get("period")),
                )
                aid = int(cur.lastrowid)
            self._cite("EntityAliases", aid, quotes)
            return

        if op == "collective":
            # V3 decoupled semantics: pure Relations row — NEVER touches member's EntityStates!
            cid = self._require(item["coll"], f"{op_label}(collective).coll")
            mid = self._require(item["member"], f"{op_label}(collective).member")
            tid = self._time(item.get("raw_time"))
            sm = str(item.get("summary") or "统称与实例")
            self._rel(cid, mid, tid, "统称与实例", "attest", summary=sm, quotes=quotes, origin=op_label)
            return

        # ---- 2. Pure Entity Lifecycle & Evolution (Axis A + D) ----
        if op == "attest":
            tid = self._time(item.get("raw_time"))
            self._state(
                item["key"], tid, str(item.get("summary") or "见存"), "attest",
                duty_state=item.get("duty_state"),
                office_role=item.get("office_role"),
                personnel_track=item.get("personnel_track"),
                grade=item.get("grade"),
                appointment_note=item.get("appointment_note"),
                quotes=quotes,
                origin=op_label,
            )
            return

        if op == "ev_add":
            tid = self._time(item.get("raw_time"))
            sm = str(item.get("summary") or "设置")
            eid = self._require(item["key"], f"{op_label}(ev_add).key")
            parent_key = item.get("parent")
            parts = [{"entity_id": eid, "role": "added"}]
            pid: int | None = None
            if parent_key:
                pid = self._require(parent_key, "ev_add.parent", expect_type="机构")
                self._require(item["key"], "ev_add.child", expect_type="机构")
                parts.append({"entity_id": pid, "role": "parent"})
            ev_id = self._event(tid, sm, parts, quotes, origin=op_label)
            self._state(
                item["key"], tid, sm, "activate", event_id=ev_id,
                duty_state=item.get("duty_state"), quotes=quotes, origin=op_label,
            )
            if pid is not None:
                self._rel(
                    pid, eid, tid, "上下级机构", "attach", event_id=ev_id,
                    control_mode=item.get("control_mode") or "actual", summary=sm, quotes=quotes, origin=op_label,
                )
            return

        if op == "ev_remove":
            tid = self._time(item.get("raw_time"))
            sm = str(item.get("summary") or "罢废")
            eid = self._require(item["key"], f"{op_label}(ev_remove).key")
            dp = item.get("detach_parent")
            parts = [{"entity_id": eid, "role": "removed"}]
            pid: int | None = None
            if dp:
                pid = self._require(dp, "ev_remove.detach_parent", expect_type="机构")
                self._require(item["key"], "ev_remove.child", expect_type="机构")
                parts.append({"entity_id": pid, "role": "former_parent"})
            ev_id = self._event(tid, sm, parts, quotes, origin=op_label)
            self._state(item["key"], tid, sm, "deactivate", event_id=ev_id, quotes=quotes, origin=op_label)
            if pid is not None:
                # V3 decoupled: pure Relations detach edge — NEVER pollutes parent's EntityStates!
                self._rel(pid, eid, tid, "上下级机构", "detach", event_id=ev_id, summary=sm, quotes=quotes, origin=op_label)
            return

        if op == "ev_rename":
            tid = self._time(item.get("raw_time"))
            ok, nk = item["old_key"], item["new_key"]
            oid = self._require(ok, "ev_rename.old_key")
            nid = self._require(nk, "ev_rename.new_key")
            if oid == nid:
                raise ValueError(f"{op_label}: ev_rename old_key 与 new_key 指向同一实体 ({ok})")
            otype = self.entity_meta[ok]["type"]
            if otype != self.entity_meta[nk]["type"]:
                raise ValueError(f"{op_label}(ev_rename): old_key 与 new_key 实体类型不一致 ({otype} vs {self.entity_meta[nk]['type']})")
            sm = str(item.get("summary") or ("官职改称" if otype == "官职" else "机构改名"))
            ev_id = self._event(
                tid, sm, [{"entity_id": oid, "role": "renamed_from"}, {"entity_id": nid, "role": "renamed_to"}],
                quotes, origin=op_label,
            )
            self._state(ok, tid, sm, "deactivate", event_id=ev_id, quotes=quotes, origin=op_label)
            self._state(nk, tid, sm, "activate", event_id=ev_id, quotes=quotes, origin=op_label)
            self._rel(oid, nid, tid, "前后演变", "evolve", event_id=ev_id, evolve_kind="rename", summary=sm, quotes=quotes, origin=op_label)
            dop = item.get("detach_old_parent")
            anp = item.get("attach_new_parent")
            if dop:
                dp_id = self._require(dop, "ev_rename.detach_old_parent", expect_type="机构")
                self._rel(dp_id, oid, tid, "上下级机构", "detach", event_id=ev_id, summary=sm, quotes=quotes, origin=op_label)
            if anp:
                ap_id = self._require(anp, "ev_rename.attach_new_parent", expect_type="机构")
                self._rel(ap_id, nid, tid, "上下级机构", "attach", event_id=ev_id, control_mode="actual", summary=sm, quotes=quotes, origin=op_label)
            return

        if op == "ev_transform":
            tid = self._time(item.get("raw_time"))
            srcs = list(item.get("sources") or [])
            tgts = list(item.get("targets") or [])
            if not srcs or not tgts:
                raise ValueError(f"{op_label}: ev_transform 必须提供非空 sources 与 targets")
            src_ids = [self._require(k, "ev_transform.source") for k in srcs]
            tgt_ids = [self._require(k, "ev_transform.target") for k in tgts]
            first_type = self.entity_meta[srcs[0]]["type"]
            code = int(item.get("subtype_code") or (6 if first_type == "官职" else 3))
            allowed_codes = OFFICE_TRANSFORM_CODES if first_type == "官职" else INST_TRANSFORM_CODES
            if code not in allowed_codes:
                raise ValueError(f"{op_label}: {first_type} 的 ev_transform subtype_code 必须为 {sorted(allowed_codes)}，实际为 {code}")
            ekind = SUBTYPE_CODE_TO_EVOLVE_KIND[code]
            sm = str(item.get("summary") or ekind)
            source_survives = bool(item.get("source_survives", code == 4))
            target_preexists = bool(item.get("target_preexists", code == 7))
            parts = [{"entity_id": sid, "role": "source"} for sid in src_ids] + [{"entity_id": tid_e, "role": "target"} for tid_e in tgt_ids]
            ev_id = self._event(tid, sm, parts, quotes, origin=op_label)
            for sk in srcs:
                self._state(sk, tid, sm, "preserve" if source_survives else "deactivate", event_id=ev_id, quotes=quotes, origin=op_label)
            for tk in tgts:
                self._state(tk, tid, sm, "preserve" if target_preexists else "activate", event_id=ev_id, quotes=quotes, origin=op_label)
            for sk in srcs:
                for tk in tgts:
                    if self.entities[sk] == self.entities[tk]:
                        continue
                    self._rel(
                        self.entities[sk], self.entities[tk], tid, "前后演变", "evolve",
                        event_id=ev_id, evolve_kind=ekind, summary=sm, quotes=quotes, origin=op_label,
                    )
            for ck, pk in (item.get("detach_parents") or {}).items():
                if not pk or ck == pk:
                    continue
                pid = self._require(pk, "ev_transform.detach_parent", expect_type="机构")
                cid = self._require(ck, "ev_transform.detach_child", expect_type="机构")
                self._rel(pid, cid, tid, "上下级机构", "detach", event_id=ev_id, summary=sm, quotes=quotes, origin=op_label)
            for ck, pk in (item.get("attach_parents") or {}).items():
                if not pk or ck == pk:
                    continue
                pid = self._require(pk, "ev_transform.attach_parent", expect_type="机构")
                cid = self._require(ck, "ev_transform.attach_child", expect_type="机构")
                self._rel(pid, cid, tid, "上下级机构", "attach", event_id=ev_id, control_mode="actual", summary=sm, quotes=quotes, origin=op_label)
            return

        if op == "ev_update_attr":
            tid = self._time(item.get("raw_time"))
            eid = self._require(item["key"], "ev_update_attr.key")
            raw_ak = str(item.get("attr_kind") or "duty_state").strip()
            akind = raw_ak if raw_ak in VALID_ATTR_KINDS else ("quota" if int(item.get("subtype_code") or 25) == 24 else "nature")
            sm = str(item.get("summary") or ("员额增减" if akind == "quota" else "品级与性质变更"))
            ev_id = self._event(tid, sm, [{"entity_id": eid, "role": "updated"}], quotes, origin=op_label)
            payload = {k: item[k] for k in ("attr_kind", "old_value", "new_value", "duty_state", "grade", "office_role", "personnel_track") if k in item}
            self._state(
                item["key"], tid, sm, "preserve", event_id=ev_id,
                duty_state=item.get("duty_state"),
                office_role=item.get("office_role"),
                personnel_track=item.get("personnel_track"),
                grade=item.get("grade"),
                appointment_note=item.get("appointment_note"),
                attr_update_kind=akind,
                attr_payload=payload,
                quotes=quotes,
                origin=op_label,
            )
            return

        # ---- 3. Hierarchy & Jurisdiction (Axis B — pure Relations, ZERO EntityStates pollution!) ----
        if op == "hierarchy":
            pid = self._require(item["parent"], f"{op_label}(hierarchy).parent", expect_type="机构")
            cid = self._require(item["child"], f"{op_label}(hierarchy).child", expect_type="机构")
            tid = self._time(item.get("raw_time"))
            sm = str(item.get("summary") or "上下级隶属")
            self._rel(
                pid, cid, tid, "上下级机构", "attest",
                control_mode=item.get("control_mode") or "actual", summary=sm, quotes=quotes, origin=op_label,
            )
            return

        if op == "ev_hierarchy":
            tid = self._time(item.get("raw_time"))
            sm = str(item.get("summary") or "隶属变动")
            children = list(item.get("children") or [])
            if not children:
                raise ValueError(f"{op_label}: ev_hierarchy children 不能为空")
            old_p = item.get("old_parent")
            new_p = item.get("new_parent")
            if not old_p and not new_p:
                raise ValueError(f"{op_label}: ev_hierarchy 必须提供 old_parent 或 new_parent")
            cm = item.get("control_mode") or "actual"
            c_ids = [self._require(ck, "ev_hierarchy.child", expect_type="机构") for ck in children]
            old_pid = self._require(old_p, "ev_hierarchy.old_parent", expect_type="机构") if old_p else None
            new_pid = self._require(new_p, "ev_hierarchy.new_parent", expect_type="机构") if new_p else None
            parts = [{"entity_id": cid, "role": "child"} for cid in c_ids]
            if old_pid is not None:
                parts.append({"entity_id": old_pid, "role": "old_parent"})
            if new_pid is not None:
                parts.append({"entity_id": new_pid, "role": "new_parent"})
            ev_id = self._event(tid, sm, parts, quotes, origin=op_label)
            for cid in c_ids:
                if old_pid is not None and cid != old_pid:
                    self._rel(
                        old_pid, cid, tid, "上下级机构", "detach", event_id=ev_id,
                        control_mode=cm if (new_pid is None and cm == "dual") else None,
                        summary=sm, quotes=quotes, origin=op_label,
                    )
                if new_pid is not None and cid != new_pid:
                    self._rel(
                        new_pid, cid, tid, "上下级机构", "attach", event_id=ev_id,
                        control_mode=cm, summary=sm, quotes=quotes, origin=op_label,
                    )
            return

        if op == "concurrent":
            hid = self._require(item["holder"], f"{op_label}(concurrent).holder")
            tid_ent = self._require(item["target"], f"{op_label}(concurrent).target", expect_type="机构")
            t_id = self._time(item.get("raw_time"))
            sm = str(item.get("summary") or "兼管/兼领")
            self._rel(hid, tid_ent, t_id, "兼管", "attest", summary=sm, quotes=quotes, origin=op_label)
            return

        if op == "ev_concurrent":
            hid = self._require(item["holder"], "ev_concurrent.holder")
            tid_ent = self._require(item["target"], "ev_concurrent.target", expect_type="机构")
            t_id = self._time(item.get("raw_time"))
            sm = str(item.get("summary") or "兼领/兼管")
            act = "revoke" if item.get("action") == "revoke" else "assign"
            htype = self.entity_meta[item["holder"]]["type"]
            edge_act = ("attach" if act == "assign" else "detach") if htype == "机构" else act
            ev_id = self._event(t_id, sm, [{"entity_id": hid, "role": "holder"}, {"entity_id": tid_ent, "role": "target"}], quotes, origin=op_label)
            self._rel(hid, tid_ent, t_id, "兼管", edge_act, event_id=ev_id, summary=sm, quotes=quotes, origin=op_label)
            return

        # ---- 4. Staffing, Offices, Ranks & Quotas (Axis C Staffing + Axis D) ----
        if op == "staff":
            oid = self._require(item["org"], "staff.org", expect_type="机构")
            off_id = self._require(item["office"], "staff.office", expect_type="官职")
            t_id = self._time(item.get("raw_time"))
            sm = str(item.get("summary") or "编制隶属")
            self._rel(
                oid, off_id, t_id, "编制隶属", "attest",
                staff_role=item.get("staff_role"),
                quota_min=item.get("quota_min"),
                quota_max=item.get("quota_max"),
                quota_text=item.get("quota_text"),
                quota_scope=item.get("quota_scope"),
                summary=sm, quotes=quotes, origin=op_label,
            )
            # Only create an EntityState on the office if intrinsic office attributes are recorded
            if any(item.get(k) for k in ("office_role", "personnel_track", "grade", "appointment_note")):
                self._state(
                    item["office"], t_id, sm, "attest",
                    office_role=item.get("office_role"),
                    personnel_track=item.get("personnel_track"),
                    grade=item.get("grade"),
                    appointment_note=item.get("appointment_note"),
                    quotes=quotes, expect_type="官职", origin=op_label,
                )
            return

        if op == "office_hierarchy":
            sid = self._require(item["superior"], "office_hierarchy.superior", expect_type="官职")
            cid = self._require(item["subordinate"], "office_hierarchy.subordinate", expect_type="官职")
            t_id = self._time(item.get("raw_time"))
            sm = str(item.get("summary") or "官职上下级")
            self._rel(sid, cid, t_id, "官职上下级", "attest", summary=sm, quotes=quotes, origin=op_label)
            return

        if op == "office_concurrent":
            hid = self._require(item["holder"], "office_concurrent.holder", expect_type="官职")
            tid_ent = self._require(item["target"], "office_concurrent.target", expect_type="官职")
            t_id = self._time(item.get("raw_time"))
            sm = str(item.get("summary") or "官职兼任")
            self._rel(hid, tid_ent, t_id, "官职兼任", "attest", summary=sm, quotes=quotes, origin=op_label)
            return

        if op == "ev_office_concurrent":
            hid = self._require(item["holder"], "ev_office_concurrent.holder", expect_type="官职")
            tid_ent = self._require(item["target"], "ev_office_concurrent.target", expect_type="官职")
            t_id = self._time(item.get("raw_time"))
            sm = str(item.get("summary") or "官职兼任变动")
            act = "revoke" if item.get("action") == "revoke" else "assign"
            ev_id = self._event(t_id, sm, [{"entity_id": hid, "role": "holder"}, {"entity_id": tid_ent, "role": "target"}], quotes, origin=op_label)
            self._rel(hid, tid_ent, t_id, "官职兼任", act, event_id=ev_id, summary=sm, quotes=quotes, origin=op_label)
            return

        if op == "ev_staff":
            oid = self._require(item["org"], "ev_staff.org", expect_type="机构")
            off_id = self._require(item["office"], "ev_staff.office", expect_type="官职")
            t_id = self._time(item.get("raw_time"))
            sm = str(item.get("summary") or "编制变动")
            act = "revoke" if item.get("action") == "revoke" else "assign"
            is_q = bool(item.get("is_quota_update"))
            ev_id = self._event(t_id, sm, [{"entity_id": oid, "role": "org"}, {"entity_id": off_id, "role": "office"}], quotes, origin=op_label)
            # V3 decoupled: NEVER pollute `org`'s EntityStates when adding/revoking an office!
            self._rel(
                oid, off_id, t_id, "编制隶属", act, event_id=ev_id,
                staff_role=item.get("staff_role"),
                quota_min=item.get("quota_min"),
                quota_max=item.get("quota_max"),
                quota_text=item.get("quota_text"),
                quota_scope=item.get("quota_scope"),
                is_quota_update=is_q,
                summary=sm, quotes=quotes, origin=op_label,
            )
            off_eff = "preserve" if is_q else ("activate" if act == "assign" else "deactivate")
            self._state(
                item["office"], t_id, sm, off_eff, event_id=ev_id,
                office_role=item.get("office_role"),
                personnel_track=item.get("personnel_track"),
                grade=item.get("grade"),
                appointment_note=item.get("appointment_note"),
                quotes=quotes, expect_type="官职", origin=op_label,
            )
            return

        if op == "ev_staff_transfer":
            old_oid = self._require(item["old_org"], "ev_staff_transfer.old_org", expect_type="机构")
            new_oid = self._require(item["new_org"], "ev_staff_transfer.new_org", expect_type="机构")
            off_id = self._require(item["office"], "ev_staff_transfer.office", expect_type="官职")
            t_id = self._time(item.get("raw_time"))
            sm = str(item.get("summary") or "官职归属变更")
            ev_id = self._event(
                t_id, sm,
                [{"entity_id": old_oid, "role": "old_org"}, {"entity_id": new_oid, "role": "new_org"}, {"entity_id": off_id, "role": "office"}],
                quotes, origin=op_label,
            )
            self._rel(old_oid, off_id, t_id, "编制隶属", "revoke", event_id=ev_id, summary=sm, quotes=quotes, origin=op_label)
            self._rel(
                new_oid, off_id, t_id, "编制隶属", "assign", event_id=ev_id,
                staff_role=item.get("staff_role"),
                quota_min=item.get("quota_min"),
                quota_max=item.get("quota_max"),
                quota_text=item.get("quota_text"),
                quota_scope=item.get("quota_scope"),
                summary=sm, quotes=quotes, origin=op_label,
            )
            return

        # ---- 5. Duties & Powers (Axis C — pure DutyAssignments / DutyEvolutions, ZERO EntityStates pollution!) ----
        if op == "duty":
            t_id = self._time(item.get("raw_time"))
            sm = str(item.get("summary") or item.get("duty_name") or "职掌")
            did = self._ensure_duty(item["duty_name"], item.get("category") or "综合政务", sm)
            eid = self._require(item["key"], "duty.key")
            self._duty_assign(
                event_id=None, time_id=t_id, entity_id=eid, duty_id=did,
                action="attest", is_shared=bool(item.get("is_shared")),
                scope_note=item.get("scope_note"), summary=sm, quotes=quotes, origin=op_label,
            )
            return

        if op == "ev_duty_assign":
            t_id = self._time(item.get("raw_time"))
            sm = str(item.get("summary") or item.get("duty_name") or "职事增减")
            eid = self._require(item["key"], "ev_duty_assign.key")
            act = "revoke" if item.get("action") == "revoke" else "assign"
            did = self._ensure_duty(item["duty_name"], item.get("category") or "综合政务", sm)
            ev_id = self._event(t_id, sm, [{"entity_id": eid, "role": "holder"}], quotes, origin=op_label)
            self._duty_assign(
                event_id=ev_id, time_id=t_id, entity_id=eid, duty_id=did,
                action=act, is_shared=bool(item.get("is_shared")),
                scope_note=item.get("scope_note"), summary=sm, quotes=quotes, origin=op_label,
            )
            return

        if op == "ev_duty_transfer":
            t_id = self._time(item.get("raw_time"))
            sm = str(item.get("summary") or item.get("duty_name") or "职事移交")
            fkeys = list(item.get("from_keys") or [])
            tkeys = list(item.get("to_keys") or [])
            if not fkeys or not tkeys:
                raise ValueError(f"{op_label}: ev_duty_transfer 必须提供非空 from_keys 与 to_keys")
            is_shared = bool(item.get("is_shared"))
            did = self._ensure_duty(item["duty_name"], item.get("category") or "综合政务", sm)
            f_ids = [self._require(k, "ev_duty_transfer.from") for k in fkeys]
            t_ids = [self._require(k, "ev_duty_transfer.to") for k in tkeys]
            parts = [{"entity_id": i, "role": "duty_giver"} for i in f_ids] + [{"entity_id": i, "role": "duty_receiver"} for i in t_ids]
            ev_id = self._event(t_id, sm, parts, quotes, origin=op_label)
            for fid in f_ids:
                self._duty_assign(
                    event_id=ev_id, time_id=t_id, entity_id=fid, duty_id=did,
                    action="attest" if is_shared else "revoke", is_shared=is_shared,
                    scope_note=item.get("scope_note"), summary=sm, quotes=quotes, origin=op_label,
                )
            for tid_e in t_ids:
                self._duty_assign(
                    event_id=ev_id, time_id=t_id, entity_id=tid_e, duty_id=did,
                    action="assign", is_shared=is_shared,
                    scope_note=item.get("scope_note"), summary=sm, quotes=quotes, origin=op_label,
                )
            return

        if op == "ev_duty_evolve":
            t_id = self._time(item.get("raw_time"))
            op_type = str(item.get("op_type") or "").strip()
            if op_type not in ("split", "merge"):
                raise ValueError(f"{op_label}(ev_duty_evolve): op_type 必须为 'split' 或 'merge'")
            sm = str(item.get("summary") or f"职事{op_type}")
            cat = item.get("category") or "综合政务"
            src_names = list(item.get("source_duties") or [])
            tgt_names = list(item.get("target_duties") or [])
            if not src_names or not tgt_names:
                raise ValueError(f"{op_label}(ev_duty_evolve): 必须提供非空 source_duties 与 target_duties")
            s_dids = [self._ensure_duty(n, cat, sm) for n in src_names]
            t_dids = [self._ensure_duty(n, cat, sm) for n in tgt_names]
            ek = item.get("entity_key")
            eid = self._require(ek, "ev_duty_evolve.entity_key") if ek else None
            parts = [{"entity_id": eid, "role": "holder"}] if eid is not None else []
            ev_id = self._event(t_id, sm, parts, quotes, origin=op_label)
            for sd in s_dids:
                for td in t_dids:
                    if sd == td:
                        continue
                    cur = self.conn.execute(
                        "INSERT INTO DutyEvolutions(event_id, time_id, entity_id, source_duty_id, target_duty_id, op_type, summary) VALUES (?, ?, ?, ?, ?, ?, ?)",
                        (ev_id, t_id, eid, sd, td, op_type, sm),
                    )
                    self._cite("DutyEvolutions", int(cur.lastrowid), quotes)
            return

        # ---- 6. Epistemic Conflict Recording ----
        if op == "conflict":
            ctype = item.get("conflict_type") if item.get("conflict_type") in VALID_CONFLICT_TYPES else "fact_conflict"
            ek = item.get("entity_key")
            eid = self._require(ek, f"{op_label}(conflict).entity_key") if ek else None
            sm = str(item.get("summary") or "史料异说")
            srcs = [
                {
                    "dict_entry_id": did,
                    "citation": f"《中国历代官制大辞典·宋代卷》#{did}《{self.dict_entries[did]['title']}》(p.{self.dict_entries[did].get('page') or '?'})",
                    "quotation": q,
                }
                for did, q in quotes
            ]
            self.conn.execute(
                "INSERT INTO DataConflicts(entity_id, conflict_type, summary, sources_json, resolution_status) VALUES (?, ?, ?, ?, 'coexist')",
                (eid, ctype, sm, json.dumps(srcs, ensure_ascii=False)),
            )
            return

        raise ValueError(f"{op_label}: 不支持的 op 类型 {op!r}")

    def validate_graph_invariants(self) -> tuple[list[str], list[str]]:
        """Run compile-time temporal graph invariants on the V3 database.

        Returns `(hard_errors, warnings)` with exact `stage | file[idx]` provenance pointers.
        """
        hard_errors: list[str] = []
        warnings: list[str] = []

        ent_info = {
            int(r[0]): {"title": str(r[1]), "type": str(r[2])}
            for r in self.conn.execute("SELECT id, title, type FROM Entities").fetchall()
        }
        documented_lifecycle_conflicts = {
            int(r[0])
            for r in self.conn.execute(
                "SELECT DISTINCT entity_id FROM DataConflicts WHERE conflict_type = 'lifecycle_conflict' AND entity_id IS NOT NULL"
            ).fetchall()
        }

        # Precompute institution lifespans & exact deactivation moments
        deact_moments: dict[int, set[tuple[int, int, int]]] = defaultdict(set)
        final_deact_year: dict[int, int] = {}
        final_deact_origin: dict[int, str] = {}

        for eid, info in ent_info.items():
            if info["type"] != "机构":
                continue
            rows = self.conn.execute(
                """SELECT es.id, es.lifecycle_effect, te.raw_time, te.time_type,
                          te.year_start, te.year_end, te.month, te.is_leap_month, es.summary
                   FROM EntityStates es
                   JOIN TimeExpressions te ON te.id = es.time_id
                   WHERE es.entity_id = ?
                   ORDER BY COALESCE(te.sort_order, 999999999), es.id""",
                (eid,),
            ).fetchall()

            acts_by_moment: dict[tuple[int, int, int], list[int]] = defaultdict(list)
            deacts_by_moment: dict[tuple[int, int, int], list[int]] = defaultdict(list)
            exact_deacts: list[tuple[int, int, int, int]] = []
            exact_acts: list[tuple[int, int, int, int]] = []

            for st_id, eff, rt, ttype, ys, ye, mo, lp, sm in rows:
                st_id = int(st_id)
                if ttype == "exact" and ys is not None:
                    mk = (int(ys), int(mo or 0), int(lp or 0))
                    if eff == "activate":
                        acts_by_moment[mk].append(st_id)
                        exact_acts.append((int(ys), int(mo or 0), int(lp or 0), st_id))
                    elif eff == "deactivate":
                        deacts_by_moment[mk].append(st_id)
                        deact_moments[eid].add(mk)
                        exact_deacts.append((int(ys), int(mo or 0), int(lp or 0), st_id))

            # I5: Same-moment activate vs deactivate clash (R13)
            for mk, act_ids in acts_by_moment.items():
                if mk in deacts_by_moment:
                    d_ids = deacts_by_moment[mk]
                    loc = self.state_origin.get(d_ids[0]) or self.state_origin.get(act_ids[0]) or "?"
                    when = f"{mk[0]}.{mk[1]}" if mk[1] else str(mk[0])
                    hard_errors.append(
                        f"[I5/R13 同刻设废互斥] {loc}: 机构「{info['title']}」在 {when} 同时存在 activate 与 deactivate"
                    )

            # Determine ALL dead intervals (exact deactivate -> next exact/bounded activate, or +inf)
            dead_intervals: list[tuple[tuple[int, int, int], tuple[int, int, int] | None, str]] = []
            ordered_events = sorted(
                [(int(ys), int(mo or 0), int(lp or 0), eff, int(st_id)) for st_id, eff, _, ttype, ys, _, mo, lp, _ in rows if ttype == "exact" and ys is not None and eff in ("activate", "deactivate")],
                key=lambda x: (x[0], x[1], x[2], 0 if x[3] == "deactivate" else 1),
            )
            cur_dead: tuple[tuple[int, int, int], str] | None = None
            for ys_i, mo_i, lp_i, eff_i, sid_i in ordered_events:
                if eff_i == "deactivate":
                    if cur_dead is None:
                        cur_dead = ((ys_i, mo_i, lp_i), self.state_origin.get(sid_i, "?"))
                elif eff_i == "activate" and cur_dead is not None:
                    dead_intervals.append((cur_dead[0], (ys_i, mo_i, lp_i), cur_dead[1]))
                    cur_dead = None
            if cur_dead is not None:
                has_later_bounded_act = any(
                    eff == "activate" and ttype in ("bounded", "range") and ys is not None and int(ys) >= cur_dead[0][0]
                    for _, eff, _, ttype, ys, _, _, _, _ in rows
                )
                if not has_later_bounded_act:
                    dead_intervals.append((cur_dead[0], None, cur_dead[1]))
                    final_deact_year[eid] = cur_dead[0][0]
                    final_deact_origin[eid] = cur_dead[1]

            if eid in final_deact_year:
                last_dy = final_deact_year[eid]
                # I3: Bounded / range attest or preserve overhanging exact final abolition (R11)
                for st_id, eff, rt, ttype, ys, ye, mo, lp, sm in rows:
                    if eff in ("attest", "preserve") and ttype in ("bounded", "range") and ye is not None and int(ye) > last_dy:
                        loc = self.state_origin.get(int(st_id), "?")
                        hard_errors.append(
                            f"[I3/R11 宽泛区间跨过罢废年] {loc}: 机构「{info['title']}」已于 {last_dy} 明确罢废（{final_deact_origin[eid]}），"
                            f"但写入了宽泛区间「{rt}」({ys}–{ye})（请改用罢废前时段或 '原文未载'）"
                        )

            # I7a: Exact EntityStates(attest/preserve) strictly inside ANY dead interval (unless lifecycle_conflict documented)
            if dead_intervals and eid not in documented_lifecycle_conflicts:
                for st_id, eff, rt, ttype, ys, ye, mo, lp, sm in rows:
                    if eff in ("attest", "preserve") and ttype == "exact" and ys is not None:
                        mk = (int(ys), int(mo or 0), int(lp or 0))
                        for d_start, d_end, _ in dead_intervals:
                            if mk[0] > d_start[0] and (d_end is None or mk < d_end):
                                loc = self.state_origin.get(int(st_id), "?")
                                hard_errors.append(
                                    f"[I7/R11 罢废后无复置活动] {loc}: 机构「{info['title']}」于 {d_start[0]} 罢废且此后无复置，"
                                    f"但 {ys}（「{rt}」）仍有 {eff}；若属辞典真缺载请补记 conflict(conflict_type='lifecycle_conflict')"
                                )
                                break

            # Non-blocking R9 warning: same year mixing year-only and month-exact dynamic events
            yr_has_coarse: dict[int, list[str]] = defaultdict(list)
            yr_has_month: dict[int, list[str]] = defaultdict(list)
            for st_id, eff, rt, ttype, ys, ye, mo, lp, sm in rows:
                if ttype == "exact" and ys is not None and eff in ("activate", "deactivate", "preserve"):
                    if mo is None:
                        yr_has_coarse[int(ys)].append(rt)
                    else:
                        yr_has_month[int(ys)].append(rt)
            for yr in sorted(set(yr_has_coarse) & set(yr_has_month)):
                warnings.append(
                    f"[R9 粒度混用提示] 机构「{info['title']}」在 {yr} 年同时存在粗粒度 {sorted(set(yr_has_coarse[yr]))} 与精确月日 {sorted(set(yr_has_month[yr]))}，请核对是否属同一次事件"
                )

        # I1: Axis A termination (`deactivate`) vs same-moment Axis C `#15` ev_duty_transfer
        da_ev_groups: dict[tuple[int, int], list[tuple[int, int, str, int, str, int | None, int | None, int]]] = defaultdict(list)
        for da_id, ev_id, eid, did, act, is_sh, ttype, ys, mo, lp, rt in self.conn.execute(
            """SELECT da.id, da.event_id, da.entity_id, da.duty_id, da.action, da.is_shared,
                      te.time_type, te.year_start, te.month, te.is_leap_month, te.raw_time
               FROM DutyAssignments da
               JOIN TimeExpressions te ON te.id = da.time_id
               WHERE da.event_id IS NOT NULL"""
        ).fetchall():
            da_ev_groups[(int(ev_id), int(did))].append(
                (int(da_id), int(eid), str(act), int(is_sh), str(ttype), ys, mo, int(lp or 0))
            )

        # Collect Axis B supervisory pairs (`上下级机构` + `兼管`) for I2
        hier_pairs = {
            (int(r[0]), int(r[1]))
            for r in self.conn.execute(
                "SELECT DISTINCT subject_entity_id, object_entity_id FROM Relations WHERE relation_type IN ('上下级机构', '兼管')"
            ).fetchall()
        }

        for (ev_id, did), grp in da_ev_groups.items():
            distinct_eids = sorted({g[1] for g in grp})
            if len(distinct_eids) < 2:
                continue
            is_shared = any(g[3] == 1 for g in grp)
            origin = self.ev_origin.get(ev_id) or self.da_origin.get(grp[0][0], "?")

            # I1: #15 transfer/shared touching an entity deactivated at the exact same moment
            for da_id, eid, act, _, ttype, ys, mo, lp in grp:
                if ent_info.get(eid, {}).get("type") != "机构":
                    continue
                if ttype == "exact" and ys is not None:
                    mk = (int(ys), int(mo or 0), int(lp))
                    if mk in deact_moments.get(eid, set()):
                        when = f"{mk[0]}.{mk[1]}" if mk[1] else str(mk[0])
                        hard_errors.append(
                            f"[I1/R1 整并终止重抽 #15] {origin}: 机构「{ent_info[eid]['title']}」在 {when} 已终止(deactivate)，"
                            f"同刻禁止再抽 ev_duty_transfer(#15)；请删除该 #15，直接在新机构上用 duty / ev_duty_assign 记职掌"
                        )
                        break

            # I2: #15b is_shared co-duty between parent and subordinate
            if is_shared:
                flagged = False
                for a in distinct_eids:
                    for b in distinct_eids:
                        if a != b and (a, b) in hier_pairs:
                            hard_errors.append(
                                f"[I2 上下级统筹误标 #15b 共掌] {origin}: 「{ent_info[a]['title']}」是「{ent_info[b]['title']}」的上级机构，"
                                f"上下级统筹监管属轴 B 统属，禁止标为 #15b 同级共掌"
                            )
                            flagged = True
                            break
                    if flagged:
                        break

        # I4: Duplicate exact `上下级机构(detach)` on same (parent, child) without intervening attach
        hier_hist: dict[tuple[int, int], list[tuple[int, str, str]]] = defaultdict(list)
        for rid, pid, cid, act, rt in self.conn.execute(
            """SELECT r.id, r.subject_entity_id, r.object_entity_id, r.edge_action, te.raw_time
               FROM Relations r
               JOIN TimeExpressions te ON te.id = r.time_id
               WHERE r.relation_type = '上下级机构' AND te.time_type = 'exact' AND te.year_start IS NOT NULL
               ORDER BY te.sort_order, r.id"""
        ).fetchall():
            hier_hist[(int(pid), int(cid))].append((int(rid), str(act), str(rt)))

        for (pid, cid), seq in hier_hist.items():
            detached_at: str | None = None
            for rid, act, rt in seq:
                if act == "attach":
                    detached_at = None
                elif act == "detach":
                    if detached_at is not None:
                        loc = self.rel_origin.get(rid, "?")
                        hard_errors.append(
                            f"[I4/R8 重复脱离旧上级] {loc}: 「{ent_info[cid]['title']}」已于「{detached_at}」脱离「{ent_info[pid]['title']}」，"
                            f"未再重新挂入却又在「{rt}」再次 detach"
                        )
                    else:
                        detached_at = rt

        # I6a: Hierarchy mutual cycle (A -> B and B -> A both positive in 上下级机构)
        pos_hier = {
            (int(r[0]), int(r[1])): int(r[2])
            for r in self.conn.execute(
                "SELECT subject_entity_id, object_entity_id, MIN(id) FROM Relations WHERE relation_type = '上下级机构' AND edge_action IN ('attach', 'attest') GROUP BY 1, 2"
            ).fetchall()
        }
        seen_cycle: set[tuple[int, int]] = set()
        for (a, b), rid in pos_hier.items():
            if (b, a) in pos_hier:
                pair = (min(a, b), max(a, b))
                if pair not in seen_cycle:
                    seen_cycle.add(pair)
                    loc = self.rel_origin.get(rid, "?")
                    hard_errors.append(
                        f"[I6/R14 上下级循环套框] {loc}: 「{ent_info[a]['title']}」与「{ent_info[b]['title']}」互为上下级"
                    )

        # I6b: Same-moment bidirectional evolution deadlock (A -> B and B -> A at same exact moment)
        evo_by_moment: dict[tuple[int, int, int], list[tuple[int, int, int]]] = defaultdict(list)
        for rid, sid, oid, ys, mo, lp in self.conn.execute(
            """SELECT r.id, r.subject_entity_id, r.object_entity_id, te.year_start, COALESCE(te.month, 0), COALESCE(te.is_leap_month, 0)
               FROM Relations r
               JOIN TimeExpressions te ON te.id = r.time_id
               WHERE r.relation_type = '前后演变' AND te.time_type = 'exact' AND te.year_start IS NOT NULL"""
        ).fetchall():
            evo_by_moment[(int(ys), int(mo), int(lp))].append((int(rid), int(sid), int(oid)))
        for mk, edges in evo_by_moment.items():
            pair_map = {(s, o): rid for rid, s, o in edges}
            seen_bidi: set[tuple[int, int]] = set()
            for (s, o), rid in pair_map.items():
                if (o, s) in pair_map:
                    pair = (min(s, o), max(s, o))
                    if pair not in seen_bidi:
                        seen_bidi.add(pair)
                        loc = self.rel_origin.get(rid, "?")
                        hard_errors.append(
                            f"[I6/R15 同刻双向演变死锁] {loc}: 「{ent_info[s]['title']}」与「{ent_info[o]['title']}」在 {mk[0]} 年双向互指演变"
                        )

        # I7b: Exact post-abolition Relations (attach/assign/attest on 上下级机构/编制隶属) & DutyAssignments (assign/attest)
        for rid, sid, oid, rtype, act, ys, rt in self.conn.execute(
            """SELECT r.id, r.subject_entity_id, r.object_entity_id, r.relation_type, r.edge_action, te.year_start, te.raw_time
               FROM Relations r
               JOIN TimeExpressions te ON te.id = r.time_id
               WHERE r.relation_type IN ('上下级机构', '编制隶属')
                 AND r.edge_action IN ('attach', 'assign', 'attest')
                 AND te.time_type = 'exact' AND te.year_start IS NOT NULL"""
        ).fetchall():
            ys_i = int(ys)
            loc = self.rel_origin.get(int(rid), "?")
            for eid, role_label in ((int(sid), "主体"), (int(oid), "客体")):
                if eid in final_deact_year and eid not in documented_lifecycle_conflicts and ys_i > final_deact_year[eid]:
                    hard_errors.append(
                        f"[I7/R11 罢废后挂载关系] {loc}: {role_label}机构「{ent_info[eid]['title']}」已于 {final_deact_year[eid]} 罢废，"
                        f"但 {ys_i}（「{rt}」）仍写入 {rtype}({act})；若属辞典真缺载请补记 conflict(conflict_type='lifecycle_conflict')"
                    )

        for da_id, eid, act, ys, rt in self.conn.execute(
            """SELECT da.id, da.entity_id, da.action, te.year_start, te.raw_time
               FROM DutyAssignments da
               JOIN TimeExpressions te ON te.id = da.time_id
               WHERE da.action IN ('assign', 'attest')
                 AND te.time_type = 'exact' AND te.year_start IS NOT NULL"""
        ).fetchall():
            eid_i, ys_i = int(eid), int(ys)
            if eid_i in final_deact_year and eid_i not in documented_lifecycle_conflicts and ys_i > final_deact_year[eid_i]:
                loc = self.da_origin.get(int(da_id), "?")
                hard_errors.append(
                    f"[I7/R11 罢废后挂职掌] {loc}: 机构「{ent_info[eid_i]['title']}」已于 {final_deact_year[eid_i]} 罢废，"
                    f"但 {ys_i}（「{rt}」）仍写入职掌({act})；若属辞典真缺载请补记 conflict(conflict_type='lifecycle_conflict')"
                )

        return hard_errors, warnings

    def export_compiled_skeleton(self) -> dict[str, Any]:
        """Emit typed inter-stage state manifest for Stage 2 & Stage 3."""
        insts: list[dict[str, Any]] = []
        offices: list[dict[str, Any]] = []

        for eid, title, etype, cat, src_entry in self.conn.execute(
            "SELECT id, title, type, inst_category, source_entry_id FROM Entities ORDER BY id"
        ).fetchall():
            eid = int(eid)
            key = self.id_to_primary_key.get(eid, f"entity_{eid}")
            if etype == "官职":
                offices.append({"key": key, "entity_id": eid, "title": str(title), "source_entry_id": src_entry})
                continue

            states = self.conn.execute(
                """SELECT es.id, es.lifecycle_effect, te.raw_time, te.time_type, te.year_start, te.year_end,
                          te.month, te.is_leap_month, es.summary, es.event_id
                   FROM EntityStates es
                   JOIN TimeExpressions te ON te.id = es.time_id
                   WHERE es.entity_id = ?
                   ORDER BY COALESCE(te.sort_order, 999999999), es.id""",
                (eid,),
            ).fetchall()

            exact_acts = [r for r in states if r[1] == "activate" and r[3] == "exact" and r[4] is not None]
            exact_deacts = [r for r in states if r[1] == "deactivate" and r[3] == "exact" and r[4] is not None]
            exact_founding = exact_acts[0][2] if exact_acts else None
            exact_abolition = None
            if exact_deacts:
                last_d = exact_deacts[-1]
                has_later_act = any(
                    r[1] == "activate" and r[4] is not None and (int(r[4]), int(r[6] or 0), int(r[7] or 0)) > (int(last_d[4]), int(last_d[6] or 0), int(last_d[7] or 0))
                    for r in states
                )
                if not has_later_act:
                    exact_abolition = {"raw_time": last_d[2], "year": int(last_d[4]), "month": last_d[6]}

            terminating_moments = [
                {
                    "raw_time": r[2],
                    "year": int(r[4]) if r[4] is not None else None,
                    "month": r[6],
                    "is_leap_month": bool(r[7]),
                    "summary": r[8],
                }
                for r in states
                if r[1] == "deactivate"
            ]

            parents_timeline = [
                {
                    "parent_key": self.id_to_primary_key.get(int(r[0]), f"entity_{r[0]}"),
                    "parent_title": str(r[1]),
                    "edge_action": str(r[2]),
                    "control_mode": r[3],
                    "raw_time": str(r[4]),
                    "year_start": r[5],
                    "month": r[6],
                }
                for r in self.conn.execute(
                    """SELECT r.subject_entity_id, ep.title, r.edge_action, r.control_mode,
                              te.raw_time, te.year_start, te.month
                       FROM Relations r
                       JOIN Entities ep ON ep.id = r.subject_entity_id
                       JOIN TimeExpressions te ON te.id = r.time_id
                       WHERE r.relation_type = '上下级机构' AND r.object_entity_id = ?
                       ORDER BY COALESCE(te.sort_order, 999999999), r.id""",
                    (eid,),
                ).fetchall()
            ]

            canonical_raw_times = sorted({
                str(r[2]) for r in states if r[3] == "exact" and r[4] is not None
            } | {
                p["raw_time"] for p in parents_timeline if p["year_start"] is not None
            })

            conflicts = [
                {"conflict_type": str(r[0]), "summary": str(r[1])}
                for r in self.conn.execute(
                    "SELECT conflict_type, summary FROM DataConflicts WHERE entity_id = ? ORDER BY id", (eid,)
                ).fetchall()
            ]

            insts.append({
                "key": key,
                "entity_id": eid,
                "title": str(title),
                "inst_category": cat,
                "source_entry_id": src_entry,
                "exact_founding": exact_founding,
                "exact_abolition": exact_abolition,
                "terminating_moments": terminating_moments,
                "parents_timeline": parents_timeline,
                "canonical_raw_times": canonical_raw_times,
                "documented_conflicts": conflicts,
            })

        return {
            "schema_version": 3,
            "institution_count": len(insts),
            "office_count": len(offices),
            "institutions": insts,
            "offices": offices,
        }

    def finalize(self) -> tuple[dict[str, Any], list[str], list[str], dict[str, Any]]:
        for ck, canon_k in self.pending_canon:
            if ck in self.entities and canon_k in self.entities and self.entities[ck] != self.entities[canon_k]:
                self.conn.execute(
                    "UPDATE Entities SET canonical_entity_id = ? WHERE id = ?",
                    (self.entities[canon_k], self.entities[ck]),
                )

        # Deterministic 25-subtype AtomicOperations compilation (SOLE compiler!)
        compile_atomic_operations(self.conn)
        self.conn.commit()

        fk = self.conn.execute("PRAGMA foreign_key_check").fetchall()
        if fk:
            raise RuntimeError(f"Foreign key violation: {fk[:5]}")

        inv_errors, inv_warnings = self.validate_graph_invariants()
        skeleton = self.export_compiled_skeleton()

        stats: dict[str, Any] = {"schema_version": 3}
        for tbl in V3_CORE_TABLES:
            stats[tbl] = int(self.conn.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0])
        cited_all = {int(r[0]) for r in self.conn.execute("SELECT DISTINCT dict_entry_id FROM Citations").fetchall()}
        stats["covered_dict_entries"] = len(cited_all)
        if self.allowed_entry_ids is not None:
            stats["covered_target_entries"] = len(cited_all & self.allowed_entry_ids)
            stats["missing_target_entries"] = sorted(self.allowed_entry_ids - cited_all)
        stats["duplicate_titles"] = [
            list(r) for r in self.conn.execute("SELECT title, type, COUNT(*) c FROM Entities GROUP BY 1,2 HAVING c > 1").fetchall()
        ]
        self.conn.close()
        return stats, inv_errors, inv_warnings, skeleton


def _extract_ops(path: Path) -> list[dict[str, Any]]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(raw, list):
        return raw
    if isinstance(raw, dict):
        if isinstance(raw.get("ops"), list):
            return raw["ops"]
        if isinstance(raw.get("operations"), list):
            return raw["operations"]
    raise ValueError(f"{path.name}: JSON 必须是数组或含 'ops' 数组的对象")


def materialize_cluster_dir(
    cluster_dir: Path,
    *,
    out_db: Path,
    anchors_path: Path | None = None,
    dict_db: Path = DEFAULT_DICT_DB,
    up_to_stage: str | None = None,
    skeleton_out: Path | None = None,
) -> dict[str, Any]:
    dict_entries, entry_blobs = load_dict_blobs(dict_db)
    meta_path = cluster_dir / "cluster_meta.json"
    allowed_ids: set[int] | None = None
    if meta_path.is_file():
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        if isinstance(meta.get("entry_ids"), list) and meta["entry_ids"]:
            allowed_ids = {int(x) for x in meta["entry_ids"]}

    compiler = ClusterCompilerV3(out_db, dict_entries, entry_blobs, allowed_entry_ids=allowed_ids)
    compiler.load_anchors(anchors_path)
    errors: list[str] = []
    stage_counts: dict[str, int] = {}

    for stage_name, pattern in STAGE_ORDER:
        files = sorted(cluster_dir.glob(pattern))
        count = 0
        loaded: list[tuple[Path, list[dict[str, Any]]]] = []
        for f in files:
            try:
                loaded.append((f, _extract_ops(f)))
            except Exception as exc:
                errors.append(f"{f.name}: {exc}")
        for f, ops in loaded:
            for idx, op_obj in enumerate(ops):
                if isinstance(op_obj, dict) and op_obj.get("op") == "entity":
                    try:
                        compiler.apply_op(op_obj, op_label=f"{stage_name} | {f.name}[{idx}]")
                        count += 1
                    except Exception as exc:
                        errors.append(f"{stage_name} | {f.name}[{idx}]: {exc}")
        for f, ops in loaded:
            for idx, op_obj in enumerate(ops):
                if isinstance(op_obj, dict) and op_obj.get("op") == "entity":
                    continue
                try:
                    compiler.apply_op(op_obj, op_label=f"{stage_name} | {f.name}[{idx}]")
                    count += 1
                except Exception as exc:
                    errors.append(f"{stage_name} | {f.name}[{idx}]: {exc}")
        stage_counts[stage_name] = count
        if up_to_stage and stage_name == up_to_stage:
            break

    if errors:
        try:
            compiler.conn.close()
        except Exception:
            pass
        return {
            "status": "error",
            "schema_version": 3,
            "error_count": len(errors),
            "errors": errors,
            "warnings": [],
            "stage_counts": stage_counts,
        }

    stats, inv_errors, inv_warnings, skeleton = compiler.finalize()
    if inv_errors:
        return {
            "status": "error",
            "schema_version": 3,
            "error_count": len(inv_errors),
            "errors": inv_errors,
            "warnings": inv_warnings,
            "stage_counts": stage_counts,
            "stats": stats,
            "out_db": str(out_db),
        }

    skel_path = skeleton_out if skeleton_out is not None else (cluster_dir / "compiled_skeleton.json")
    skel_path.write_text(json.dumps(skeleton, ensure_ascii=False, indent=2), encoding="utf-8")

    return {
        "status": "ok",
        "schema_version": 3,
        "error_count": 0,
        "errors": [],
        "warnings": inv_warnings,
        "stage_counts": stage_counts,
        "stats": stats,
        "out_db": str(out_db),
        "compiled_skeleton": str(skel_path),
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Compile historian stage JSONs into pure V3 decoupled SQLite.")
    ap.add_argument("--cluster-dir", required=True)
    ap.add_argument("--out-db", default="")
    ap.add_argument("--anchors", default="")
    ap.add_argument("--dict-db", default=str(DEFAULT_DICT_DB))
    ap.add_argument("--up-to-stage", default="", help="Optional dry-run stopping after stage_01 | stage_02 | stage_03.")
    ap.add_argument("--skeleton-out", default="", help="Optional path for compiled_skeleton.json.")
    args = ap.parse_args()

    cdir = Path(args.cluster_dir)
    out_db = Path(args.out_db) if args.out_db else (cdir / "cluster.db")
    anchors = Path(args.anchors) if args.anchors else None
    skel_out = Path(args.skeleton_out) if args.skeleton_out else None
    report = materialize_cluster_dir(
        cdir,
        out_db=out_db,
        anchors_path=anchors,
        dict_db=Path(args.dict_db),
        up_to_stage=args.up_to_stage or None,
        skeleton_out=skel_out,
    )
    (cdir / "materialize_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if report["status"] != "ok":
        sys.exit(1)


if __name__ == "__main__":
    main()
