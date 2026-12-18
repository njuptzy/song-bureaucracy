# 已完成的一次性数据库迁移与修复脚本归档

本目录集中归档**已执行完毕、不再参与日常可视化运行或主抽取流程**的数据库结构迁移、批量回填、旧表剥离和早期实验脚本，仅保留作历史溯源与回滚参考。

## 目录说明

### `migrations/`（原 `vis/backend/migrations/`）
| 脚本 | 用途 | 状态 |
| --- | --- | --- |
| `archive_unused_tables.py` | 剥离 0 引用的 `CitationsArchive`、`QuotationArchive`、`EventTypeJudgments`、`MergeSources` 至独立归档库并 `VACUUM` 主库 | 已完成 |
| `backfill_lifecycle_attest.py` | 将主库带宋代有效纪年且非“非变化”的机构 `preserve` 批量规范为 `attest` | 已完成 |
| `migrate_duty_state.py` | 新增 `Timepoints.duty_state` 列与 `TimepointFacts.fact_type='duty_holder'` 约束并回填单职掌初值 | 已完成 |
| `migrate_institution_changes.py` | 在 `Timepoints`、`Relationships` 上新增 `change_group / change_type / change_review_status` 并同步最新 7×23 分类结果 | 已完成（可幂等重跑） |
| `migrate_lifecycle_attest.py` | 放宽 `Timepoints.lifecycle_effect` 的 `CHECK` 约束加入 `attest` | 已完成 |
| `migrate_relation_subtype.py` | 为 `Relationships` 新增 `relation_subtype` 列 | 已完成 |
| `repair_timeline_evidence_scope.py` | 收窄历史 `TimelineEvents` 引文范围（`vis/tests/test_timeline_contract.py` 保留幂等性回归验证） | 已完成 |
| `build_page_manifest.py` | 一次性 OCR 页码偏移与辞典扫描页图清单生成脚本 | 已完成 |

### `post_extraction/`（原 `tools/post_extraction/`）
| 脚本 | 用途 | 状态 |
| --- | --- | --- |
| `apply_citation_refine.py` | 一次性引文精修写回（目标归档表 `CitationsArchive` 已剥离） | 已完成 |
| `apply_event_type_rejudge.py` | 2026-11-06/11-08 一次性事件重判写回（目标归档表 `EventTypeJudgments` 已剥离） | 已完成 |
| `fill_duty_state.py` | 198 条机构时间点 `duty_state` 与 `duty_holder` GPT 补判及回填 | 已完成 |
| `freeze_institution_change_candidates.py` | 早期机构变化候选冻结脚本（已由 `tools/post_extraction/batch_judge_institution_changes.py` 替代） | 已替代 |

### `legacy_change_facts/`（原 `tools/post_extraction/legacy/`）
早期 7×23 决策树试跑与标准答案集实验文件（`change_facts.py`、`change_facts_trial.py`、`change_facts_prompt.md`、`change_facts_gold.json`）。当前现役分类真源为 `tools/post_extraction/change_taxonomy.py` 与 `vis/shared/change_taxonomy.js`。

### `tests/`
上述归档脚本对应的单元测试，仍可独立运行验证：

```bash
python3 -m unittest discover -s archive/db_scripts/tests -p 'test_*.py'
```
