#!/usr/bin/env python3
"""逐条提取的写入辅助（按 prompts/song_bureaucracy_entry_extraction_prompt.md 现行版）。

保证：
  - 四表 + BuildRecords 同事务，一条目一个 EntryWriter；
  - 实体复用必须 title 和 type 都一致；
  - entity()/timepoint()/relationship() 的 quotation 强制必填（辞典原文逐字片段）；
  - 同一实体已有相同 time 的时间点时优先复用（更新属性、追加引用），不重复造节点；
  - 占位节点机制：无时间信息的事实/关系可挂在 time="未知", event="占位" 的首个节点上，
    首个真实时间点复用该节点并清除占位；
  - 修改既有行（prev/succ 链维护、占位复用、属性更新）同样追加 BuildRecords 说明；
  - citation 完全重复（同目标、同出处、同 quotation）时不重复追加。
"""
import sqlite3


class EntryWriter:
    """单辞典词条级事务写入器：封装实体、时间点、关系与引文的幂等写入及 `BuildRecords` 审计留痕。"""
    def __init__(self, db_path: str, source_entry: str, source_page: str):
        """打开目标 SQLite 数据库并启用外键约束，绑定当前来源辞典词条与页码。

        Args:
            db_path: 目标 SQLite 数据库路径。
            source_entry: 来源辞典词条标题。
            source_page: 来源辞典页码字符串。
        """
        self.conn = sqlite3.connect(db_path)
        self.conn.execute("PRAGMA foreign_keys = ON")
        self.source_entry = source_entry
        self.source_page = source_page
        self._done = False

    # ---- 内部 ----

    def _br(self, target_table: str, target_id: int, decision: str) -> None:
        """向 `BuildRecords` 表追加一条数据构建或修改决策审计记录。

        Args:
            target_table: 被操作的目标表名。
            target_id: 被操作记录的主键 ID。
            decision: 写入或修改该记录的依据说明。
        """
        self.conn.execute(
            "INSERT INTO BuildRecords (target_table, target_id, source_entry, source_page, decision)"
            " VALUES (?,?,?,?,?)",
            (target_table, target_id, self.source_entry, self.source_page, decision),
        )

    def _insert(self, sql: str, params: tuple, table: str, decision: str) -> int:
        """执行 INSERT 语句并将新生成的行主键同步记入 `BuildRecords`。

        Args:
            sql: 参数化 INSERT SQL 语句。
            params: SQL 绑定参数元组。
            table: 目标表名。
            decision: 构建审计说明。

        Returns:
            新插入记录的整数主键 ID。
        """
        cur = self.conn.execute(sql, params)
        rid = cur.lastrowid
        self._br(table, rid, decision)
        return rid

    # ---- 实体 ----

    def entity(self, title: str, type_: str, decision: str,
               quotation: str | None = None) -> int:
        """查找或创建实体：仅当 `title` 与 `type` 同时一致时复用既有实体，新建时强制要求辞典逐字引文。

        Args:
            title: 实体标准名称。
            type_: 实体类型（如 `'机构'` 或 `'官职'`）。
            decision: 构建决策说明。
            quotation: 新建实体必填的辞典逐字引文，复用既有实体时可为 None。

        Returns:
            复用或新建的实体主键 ID。
        """
        row = self.conn.execute(
            "SELECT id FROM Entities WHERE title = ? AND type = ?", (title, type_)
        ).fetchone()
        if row:
            return row[0]
        if not quotation:
            raise ValueError(f"新建实体 {title}({type_}) 必须提供 quotation（辞典原文）")
        return self._insert(
            "INSERT INTO Entities (title, type, quotation) VALUES (?,?,?)",
            (title, type_, quotation),
            "Entities",
            decision,
        )

    def find_entity(self, title: str, type_: str | None = None) -> int | None:
        """按名称（及可选类型）只读查询既有实体 ID。

        Args:
            title: 实体名称。
            type_: 可选实体类型过滤条件。

        Returns:
            命中时返回实体整数 ID，未命中返回 None。
        """
        if type_ is None:
            row = self.conn.execute(
                "SELECT id FROM Entities WHERE title = ?", (title,)
            ).fetchone()
        else:
            row = self.conn.execute(
                "SELECT id FROM Entities WHERE title = ? AND type = ?", (title, type_)
            ).fetchone()
        return row[0] if row else None

    # ---- 时间点 ----

    def find_timepoint(self, entity_id: int, time: str) -> int | None:
        """查询指定实体下具有相同原始时间文本的首个时间点 ID。

        Args:
            entity_id: 所属实体 ID。
            time: 原始时间文本。

        Returns:
            命中时返回时间点整数 ID，未命中返回 None。
        """
        row = self.conn.execute(
            "SELECT id FROM Timepoints WHERE entity_id = ? AND time = ?"
            " ORDER BY id LIMIT 1",
            (entity_id, time),
        ).fetchone()
        return row[0] if row else None

    def ensure_placeholder(self, entity_id: int, decision: str) -> int:
        """确保实体拥有可供挂载无时间事实或关系的承载时间点：优先复用已有占位节点或链首节点，完全无节点时创建 `time='未知', event='占位'` 节点。

        Args:
            entity_id: 所属实体 ID。
            decision: 创建占位节点时的构建审计说明。

        Returns:
            复用的既有时间点 ID 或新建占位时间点 ID。
        """
        row = self.conn.execute(
            "SELECT id FROM Timepoints WHERE entity_id = ? AND time = '未知'"
            " AND event = '占位' ORDER BY id LIMIT 1",
            (entity_id,),
        ).fetchone()
        if row:
            return row[0]
        row = self.conn.execute(
            "SELECT id FROM Timepoints WHERE entity_id = ? ORDER BY id LIMIT 1",
            (entity_id,),
        ).fetchone()
        if row:
            return row[0]
        return self._insert(
            "INSERT INTO Timepoints (entity_id, time, event, quotation)"
            " VALUES (?,?,?,?)",
            (entity_id, "未知", "占位", "（无时间信息的承载节点）"),
            "Timepoints",
            decision,
        )

    def timepoint(
        self,
        entity_id: int,
        time: str,
        event: str,
        decision: str,
        quotation: str,
        attr_category: str | None = None,
        attr_officer_type: str | None = None,
        attr_grade: str | None = None,
        chain: str = "tail",
        event_type: str | None = None,
        lifecycle_effect: str | None = None,
    ) -> int:
        """创建或复用时间点：同实体同 `time` 节点优先复用并补属性；仅含占位节点时原地替换为真实时间点；否则按指定链方向插入。

        Args:
            entity_id: 所属实体 ID。
            time: 原始纪年文本。
            event: 事件描述文本。
            decision: 构建审计说明。
            quotation: 必填的辞典原文逐字引文。
            attr_category: 可选机构类别属性。
            attr_officer_type: 可选官员类别属性。
            attr_grade: 可选官品属性。
            chain: 链维护策略，可选 `'tail'`（接链尾）、`'head'`（插链首）或 `'none'`（暂不接链）。
            event_type: 可选事件类型枚举值。
            lifecycle_effect: 可选存废状态影响枚举值。

        Returns:
            复用或新建的时间点主键 ID。
        """
        if not quotation:
            raise ValueError(f"时间点 {time} {event[:20]} 必须提供 quotation（辞典原文）")

        # 相同 time 复用
        row = self.conn.execute(
            "SELECT id, attr_category, attr_officer_type, attr_grade, event_type, lifecycle_effect"
            " FROM Timepoints"
            " WHERE entity_id = ? AND time = ? ORDER BY id LIMIT 1",
            (entity_id, time),
        ).fetchone()
        if row:
            tp_id = row[0]
            updates, params = [], []
            for col, new, old, overwrite in (
                ("attr_category", attr_category, row[1], False),
                ("attr_officer_type", attr_officer_type, row[2], False),
                ("attr_grade", attr_grade, row[3], False),
                ("event_type", event_type, row[4], True),
                ("lifecycle_effect", lifecycle_effect, row[5], True),
            ):
                if new and (not old or (overwrite and new != old)):
                    updates.append(f"{col} = ?")
                    params.append(new)
            if updates:
                params.append(tp_id)
                self.conn.execute(
                    f"UPDATE Timepoints SET {', '.join(updates)} WHERE id = ?", params
                )
                self._br("Timepoints", tp_id,
                         f"复用相同 time={time} 的既有节点，补充属性 "
                         f"{', '.join(u.split(' ')[0] for u in updates)}：{decision}")
            return tp_id

        # 占位复用：实体只有占位节点时写入真实内容
        ph = self.conn.execute(
            "SELECT id FROM Timepoints WHERE entity_id = ? AND time = '未知'"
            " AND event = '占位' ORDER BY id LIMIT 1",
            (entity_id,),
        ).fetchone()
        only_ph = ph and not self.conn.execute(
            "SELECT 1 FROM Timepoints WHERE entity_id = ? AND NOT (time = '未知'"
            " AND event = '占位') LIMIT 1",
            (entity_id,),
        ).fetchone()
        if only_ph:
            tp_id = ph[0]
            self.conn.execute(
                "UPDATE Timepoints SET time=?, event=?, event_type=?, lifecycle_effect=?, quotation=?,"
                " attr_category=?, attr_officer_type=?, attr_grade=? WHERE id=?",
                (time, event, event_type or "record", lifecycle_effect or "preserve", quotation,
                 attr_category, attr_officer_type, attr_grade, tp_id),
            )
            self._br("Timepoints", tp_id,
                     f"复用占位节点写入首个真实时间点（time='未知',event='占位' -> "
                     f"time='{time}'）：{decision}")
            return tp_id

        prev_id = succ_id = None
        if chain == "tail":
            row2 = self.conn.execute(
                "SELECT id FROM Timepoints WHERE entity_id = ? AND succ_id IS NULL"
                " ORDER BY id DESC LIMIT 1",
                (entity_id,),
            ).fetchone()
            prev_id = row2[0] if row2 else None
        elif chain == "head":
            row2 = self.conn.execute(
                "SELECT id FROM Timepoints WHERE entity_id = ? AND prev_id IS NULL"
                " ORDER BY id LIMIT 1",
                (entity_id,),
            ).fetchone()
            succ_id = row2[0] if row2 else None
        tp_id = self._insert(
            "INSERT INTO Timepoints (entity_id, time, event, event_type, lifecycle_effect, prev_id, succ_id,"
            " attr_category, attr_officer_type, attr_grade, quotation)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (entity_id, time, event, event_type or "record", lifecycle_effect or "preserve", prev_id, succ_id,
             attr_category, attr_officer_type, attr_grade, quotation),
            "Timepoints",
            decision,
        )
        if prev_id is not None:
            self.relink(prev_id, succ_id=tp_id,
                        decision=f"接入新时间点 {tp_id}（{time}），succ 指向它")
        if succ_id is not None:
            self.relink(succ_id, prev_id=tp_id,
                        decision=f"链首前插入新时间点 {tp_id}（{time}），prev 指向它")
        return tp_id

    def relink(self, tp_id: int, decision: str,
               prev_id: int | None = ..., succ_id: int | None = ...) -> None:
        """更新既有时间点的前后驱链指针（`prev_id` / `succ_id`），并在指针实际变化时写入 `BuildRecords` 审计记录。

        Args:
            tp_id: 待修改指针的时间点 ID。
            decision: 链指针调整原因说明。
            prev_id: 新的前驱节点 ID；省略（`...`）表示保持原值。
            succ_id: 新的后继节点 ID；省略（`...`）表示保持原值。
        """
        row = self.conn.execute(
            "SELECT prev_id, succ_id FROM Timepoints WHERE id = ?", (tp_id,)
        ).fetchone()
        assert row, f"Timepoints {tp_id} 不存在"
        new_prev = row[0] if prev_id is ... else prev_id
        new_succ = row[1] if succ_id is ... else succ_id
        if new_prev == row[0] and new_succ == row[1]:
            return
        self.conn.execute(
            "UPDATE Timepoints SET prev_id = ?, succ_id = ? WHERE id = ?",
            (new_prev, new_succ, tp_id),
        )
        self._br("Timepoints", tp_id,
                 f"链指针修改 prev {row[0]}->{new_prev}, succ {row[1]}->{new_succ}：{decision}")

    # ---- 关系 ----

    def relationship(
        self,
        subject_tp: int,
        object_tp: int,
        relation_type: str,
        decision: str,
        quotation: str,
        staff_quota=None,
        staff_type=None,
    ) -> int:
        """创建或复用两个时间点间的关系记录：同两端同关系类型已存在时直接复用，新建时强制要求逐字引文。

        Args:
            subject_tp: 主体时间点 ID。
            object_tp: 客体时间点 ID。
            relation_type: 关系类型名称。
            decision: 构建审计说明。
            quotation: 必填的辞典原文逐字引文。
            staff_quota: 可选整数编制员额。
            staff_type: 可选编制类型说明。

        Returns:
            复用或新建的关系主键 ID。
        """
        if not quotation:
            raise ValueError(f"关系 {relation_type} 必须提供 quotation（辞典原文）")
        row = self.conn.execute(
            "SELECT id FROM Relationships WHERE subject_id=? AND object_id=?"
            " AND relation_type=?",
            (subject_tp, object_tp, relation_type),
        ).fetchone()
        if row:
            return row[0]
        return self._insert(
            "INSERT INTO Relationships (subject_id, object_id, relation_type,"
            " staff_quota, staff_type, quotation)"
            " VALUES (?,?,?,?,?,?)",
            (subject_tp, object_tp, relation_type, staff_quota, staff_type, quotation),
            "Relationships",
            decision,
        )

    # ---- 引用 ----

    def citation(
        self,
        target_table: str,
        target_id: int,
        citation: str,
        quotation: str,
        decision: str,
        note: str | None = None,
        conflict_flag: int = 0,
    ) -> int:
        """向 `Citations` 表幂等追加逐字引文记录；目标表、目标 ID、出处与引文完全一致时不重复插入。

        Args:
            target_table: 被引用记录所在表名。
            target_id: 被引用记录主键 ID。
            citation: 规范化出处文本。
            quotation: 逐字原文引文。
            decision: 构建审计说明。
            note: 可选备注信息。
            conflict_flag: 证据冲突标记（默认 0）。

        Returns:
            既有或新插入的引用主键 ID。
        """
        row = self.conn.execute(
            "SELECT id FROM Citations WHERE target_table=? AND target_id=?"
            " AND citation=? AND quotation=?",
            (target_table, target_id, citation, quotation),
        ).fetchone()
        if row:
            return row[0]
        return self._insert(
            "INSERT INTO Citations (target_table, target_id, citation, quotation, note, conflict_flag)"
            " VALUES (?,?,?,?,?,?)",
            (target_table, target_id, citation, quotation, note, conflict_flag),
            "Citations",
            decision,
        )

    # ---- 事务 ----

    def commit(self) -> None:
        """提交当前事务并关闭底层 SQLite 连接。"""
        self.conn.commit()
        self._done = True
        self.conn.close()

    def __del__(self):
        """析构保护：若事务尚未显式提交，自动回滚并关闭连接以防脏事务残留。"""
        if not self._done:
            try:
                self.conn.rollback()
                self.conn.close()
            except Exception:
                pass
