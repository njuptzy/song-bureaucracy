<template>
  <section class="prov-agent-shell" aria-label="溯源校订代理">
    <!-- 顶部栏 -->
    <header class="prov-header">
      <div class="prov-title-group" :title="llmStatus.configured ? `${llmStatus.model || '已就绪'}${llmStatus.host ? ` · ${llmStatus.host}` : ''}` : '未配置模型'">
        <span class="prov-status" :class="llmStatus.configured ? 'is-ready' : 'is-warn'">
          <span class="prov-dot" aria-hidden="true" />
          <span class="prov-model-name">{{ llmStatus.configured ? (llmStatus.model || '已就绪') : '未配置模型' }}</span>
        </span>
      </div>
      <div class="prov-header-actions">
        <button type="button" class="hairline-btn" :class="{ active: activeDrawer === 'sessions' }" title="历史会话" @click="toggleDrawer('sessions')">
          会话
        </button>
        <button type="button" class="hairline-btn" :class="{ active: activeDrawer === 'memories' }" title="长期校订记忆" @click="toggleDrawer('memories')">
          记忆<span v-if="enabledMemoryCount">({{ enabledMemoryCount }})</span>
        </button>
        <button type="button" class="hairline-btn" :class="{ active: activeDrawer === 'tools' }" title="预定义工具目录" @click="toggleDrawer('tools')">
          工具
        </button>
        <button
          type="button"
          class="hairline-btn"
          :disabled="busy"
          title="开启新会话"
          @click="resetSession"
        >
          新会话
        </button>
        <button
          type="button"
          class="hairline-btn"
          :class="{ 'is-danger-confirm': clearHistorySessionId && clearHistorySessionId === sessionId }"
          :disabled="busy || !sessionId || !timeline.length"
          title="清空当前会话的历史"
          @click="handleClearCurrentHistory"
        >
          {{ clearHistorySessionId && clearHistorySessionId === sessionId ? '确认清空当前会话' : '清空当前会话' }}
        </button>
      </div>
    </header>

    <!-- 可折叠抽屉：1. 持久化历史会话 -->
    <section v-if="activeDrawer === 'sessions'" class="prov-tools-drawer">
      <div class="tools-heading-row">
        <span class="tools-heading">持久化会话历史（{{ savedSessions.length }}）</span>
      </div>
      <p v-if="!savedSessions.length" class="muted drawer-pad">暂无已保存的历史会话。</p>
      <ul v-else class="session-list">
        <li v-for="s in savedSessions" :key="s.session_id" class="session-row" :class="{ 'is-current': s.session_id === sessionId }">
          <button type="button" class="session-pick" :disabled="busy" @click="openSavedSession(s.session_id)">
            <span class="session-title">{{ s.title }}</span>
            <span class="session-meta">
              {{ s.user_turns }}轮<template v-if="s.executed_writes"> · {{ s.executed_writes }}次写入</template>
              <template v-if="s.pending_count"> · 待审{{ s.pending_count }}</template>
            </span>
          </button>
          <button type="button" class="chip-x" title="删除该会话" :disabled="busy" @click="removeSavedSession(s.session_id)">×</button>
        </li>
      </ul>
    </section>

    <!-- 可折叠抽屉：2. 长期校订规范记忆 -->
    <section v-if="activeDrawer === 'memories'" class="prov-tools-drawer">
      <div class="tools-heading">长期校订规范记忆（自动注入每次会话 · {{ enabledMemoryCount }}/{{ memories.length }} 启用）</div>
      <div class="memory-add-row">
        <input
          v-model="newMemoryText"
          type="text"
          class="memory-input"
          placeholder="如：遇到唐代/五代纯前代史料不要改写成宋代"
          @keydown.enter.prevent="submitNewMemory"
        />
        <button type="button" class="hairline-btn" :disabled="!newMemoryText.trim()" @click="submitNewMemory">
          记住
        </button>
      </div>
      <p v-if="!memories.length" class="muted drawer-pad">暂无长期规范记忆，可在上方添加。</p>
      <ul v-else class="memory-list">
        <li v-for="m in memories" :key="m.id" class="memory-row" :class="{ 'is-off': !m.enabled }">
          <label class="memory-check">
            <input type="checkbox" :checked="m.enabled" @change="toggleMemoryEnabled(m)" />
            <span>{{ m.content }}</span>
          </label>
          <button type="button" class="chip-x" title="删除记忆" @click="removeMemory(m.id)">×</button>
        </li>
      </ul>
    </section>

    <!-- 可折叠抽屉：3. 预定义工具目录（READ vs WRITE） -->
    <section v-if="activeDrawer === 'tools'" class="prov-tools-drawer">
      <div class="tools-col">
        <div class="tools-heading">检索与观测工具 · READ（{{ inspectTools.length }}）</div>
        <ul>
          <li v-for="t in inspectTools" :key="t.name">
            <code>{{ t.name }}</code><span>{{ t.label }}</span>
          </li>
        </ul>
      </div>
      <div class="tools-col">
        <div class="tools-heading">草稿校订工具 · WRITE（需人工确认 · {{ proposeTools.length }}）</div>
        <ul>
          <li v-for="t in proposeTools" :key="t.name">
            <code>{{ t.name }}</code><span>{{ t.label }}</span>
          </li>
        </ul>
      </div>
    </section>

    <!-- 错误条 -->
    <div v-if="errorMessage || revisionError" class="prov-alert is-error" role="alert">
      {{ errorMessage || revisionError }}
    </div>

    <!-- 中部：Figure 7 多轮对话流（READ 溯源轨迹 + 推理阐述 + WRITE 校勘签） -->
    <div ref="streamRef" class="prov-stream">
      <!-- 欢迎空态 -->
      <div v-if="!timeline.length" class="prov-welcome">
        <div class="welcome-title">溯源校订工作流</div>
        <p class="welcome-desc">
          描述需要核查或修正的问题，代理将先自动检索数据库与《宋代官制辞典》原文，再以校勘签形式逐条提出修改；每次写操作均须您确认或微调后方写入草稿，并自动复查最新状态。
        </p>
        <div class="welcome-presets">
          <button
            v-for="preset in presetGoals"
            :key="preset.label"
            type="button"
            class="preset-chip"
            :disabled="busy"
            @click="sendMessage(preset)"
          >
            {{ preset.label }}
          </button>
        </div>
      </div>

      <!-- 对话流节点 -->
      <template v-for="item in timeline" :key="item.id">
        <!-- 1. 用户指令 -->
        <div v-if="item.type === 'user'" class="chat-row is-user">
          <div class="user-bubble">
            <div v-if="item.context_chips && item.context_chips.length" class="bubble-chips">
              <span v-for="chip in item.context_chips" :key="chip" class="ctx-tag">{{ chip }}</span>
            </div>
            <div class="bubble-text">{{ item.text }}</div>
          </div>
        </div>

        <article
          v-else-if="item.type === 'read_tool' && item.tool === ANCIENT_ACCESS_TOOL"
          class="ancient-access-card"
          aria-label="查古籍申请"
        >
          <strong>史官申请查古籍</strong>
          <p v-if="item.result?.reason || item.arguments?.reason">{{ item.result?.reason || item.arguments?.reason }}</p>
          <div v-if="pendingAncientRequest && pendingAncientRequest.id === item.id" class="ancient-access-actions">
            <button type="button" class="hairline-btn" :disabled="busy" @click="respondAncientAccess(item, true)">
              同意本次查古籍
            </button>
            <button type="button" class="hairline-btn" :disabled="busy" @click="respondAncientAccess(item, false)">
              本次不查并继续
            </button>
          </div>
          <span v-else-if="item.result?.decision === 'granted'" class="muted">已同意本次查古籍</span>
          <span v-else-if="item.result?.decision === 'declined'" class="muted">已选择本次不查</span>
          <span v-else class="muted">{{ item.running ? '正在整理查证理由…' : '申请已结束' }}</span>
        </article>

        <!-- 2. READ 工具胶囊（Figure 7(b1)：点击展开参数、引文与结果） -->
        <div v-else-if="item.type === 'read_tool'" class="chat-row is-read-tool">
          <button
            type="button"
            class="read-pill"
            :class="{ 'is-open': expandedReadIds.has(item.id), 'is-fail': item.ok === false, 'is-running': item.running }"
            :disabled="item.running"
            @click="toggleReadDetail(item.id)"
          >
            <span v-if="item.running" class="pulse-dot is-inline" aria-hidden="true" />
            <svg v-else class="tool-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.35" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" />
              <path d="M10.5 10.5 14 14" />
            </svg>
            <span class="read-label">{{ item.label }}</span>
            <span class="read-summary">{{ item.running ? '检索中…' : item.summary }}</span>
            <svg v-if="!item.running" class="read-caret" viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
              <path :d="expandedReadIds.has(item.id) ? 'M4 6l4 4 4-4' : 'M6 4l4 4-4 4'" />
            </svg>
          </button>
          <div v-if="!item.running && expandedReadIds.has(item.id)" class="read-inspector">
            <div class="inspector-block">
              <div class="inspector-title">调用参数</div>
              <pre>{{ JSON.stringify(item.arguments || {}, null, 2) }}</pre>
            </div>
            <div v-if="item.quotes && item.quotes.length" class="inspector-block">
              <div class="inspector-title">原文依据</div>
              <blockquote v-for="(q, qi) in item.quotes" :key="qi">{{ q }}</blockquote>
            </div>
            <div class="inspector-block">
              <div class="inspector-title">检索结果</div>
              <pre>{{ formatReadResult(item.result) }}</pre>
            </div>
          </div>
        </div>

        <!-- 3. 代理推理文本 -->
        <div v-else-if="item.type === 'assistant_text'" class="chat-row is-assistant">
          <div class="assistant-bubble md-prose" :class="{ 'is-streaming': item.streaming }">
            <div v-html="renderAssistantMarkdown(item.text)" />
            <span v-if="item.streaming" class="stream-caret" aria-hidden="true" />
          </div>
        </div>

        <!-- 4. WRITE 校勘签 / 诊断状态卡（Figure 7(c) & Figure 7(d)） -->
        <div v-else-if="item.type === 'write_proposal'" class="chat-row is-write-card">
          <article class="write-card" :class="[`st-${item.status}`, { 'is-adjudication': isAdjudicationProposal(item.proposal) }]">
            <header class="write-card-head">
              <div class="write-card-title">
                <svg v-if="isAdjudicationProposal(item.proposal)" class="tool-svg is-adj-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
                  <circle cx="8" cy="8" r="6" />
                  <path d="M8 4.8v3.9" />
                  <circle cx="8" cy="11.3" r="0.65" fill="currentColor" stroke="none" />
                </svg>
                <svg v-else class="tool-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.35" aria-hidden="true">
                  <path d="M11.5 2.5 13.5 4.5 6 12H4v-2l7.5-7.5Z" />
                </svg>
                <strong>{{ isAdjudicationProposal(item.proposal) ? '诊断状态：无法修改数据库' : item.label }}</strong>
              </div>
              <div class="write-card-badges">
                <span v-if="item.human_edited" class="edited-pill">已微调</span>
                <span v-if="item.status === 'executed' && isAdjudicationProposal(item.proposal)" class="status-pill is-adj">
                  已结案 · {{ item.proposal.status_label || adjudicationLabelOf(item.proposal.status) }}
                </span>
                <span v-else-if="item.status === 'executed'" class="status-pill is-exec">已写入草稿</span>
                <span v-else-if="item.status === 'cancelled'" class="status-pill is-cancel">已取消</span>
                <span v-else-if="isAdjudicationProposal(item.proposal)" class="status-pill is-uneditable">信息缺失 · 待确认结案</span>
                <span v-else class="status-pill is-pending">待审核</span>
              </div>
            </header>

            <div class="write-target-line">
              {{ item.proposal?.action_label }}
            </div>

            <!-- 审阅态 0：史料未载结案标记卡片（propose_adjudication） -->
            <div v-if="!editingIds.has(item.id) && isAdjudicationProposal(item.proposal)" class="adjudication-box">
              <div class="adj-outcome-banner">
                <span class="adj-outcome-badge">
                  无法修改 · {{ item.proposal.status_label || adjudicationLabelOf(item.proposal.status) }}
                </span>
                <code class="atomic-id">{{ item.proposal.status || 'unrecorded_in_sources' }}</code>
              </div>
              <div class="adjudication-meta">
                <span>关联检核项：{{ item.proposal.entity_title || `#${item.proposal.entity_id}` }}</span>
                <code class="atomic-id">{{ item.proposal.issue_id }}</code>
              </div>
              <div v-if="Array.isArray(item.proposal.checked_sources) && item.proposal.checked_sources.length" class="adj-sources">
                <strong>已查核史料：</strong>
                <ul>
                  <li v-for="(src, sIdx) in item.proposal.checked_sources" :key="`${item.id}-src-${sIdx}`">{{ src }}</li>
                </ul>
              </div>
            </div>

            <!-- 审阅态 A：新版 propose_revision 多步正交原子事务 -->
            <div v-else-if="!editingIds.has(item.id) && isAtomicOpsProposal(item.proposal)" class="atomic-ops-list">
              <div v-for="(stepObj, sIdx) in item.proposal.ops" :key="`${item.id}-op-${sIdx}`" class="atomic-op-item">
                <div class="atomic-op-head">
                  <span class="atomic-step-num">#{{ stepObj.step || sIdx + 1 }}</span>
                  <span class="atomic-verb" :class="`act-${stepObj.action}`">{{ stepObj.table }}.{{ stepObj.action }}</span>
                  <code v-if="stepObj.id != null" class="atomic-id">{{ stepObj.id }}</code>
                  <span class="atomic-summary">{{ stepObj.summary }}</span>
                </div>
                <div v-if="Array.isArray(stepObj.cascaded_relations) && stepObj.cascaded_relations.length" class="cascade-box">
                  <div class="cascade-title">连带改挂关系（{{ stepObj.cascaded_relations.length }} 条）：</div>
                  <ul>
                    <li v-for="(cr, cIdx) in stepObj.cascaded_relations" :key="`${item.id}-cr-${sIdx}-${cIdx}`">
                      <code>R{{ cr.id }}</code>
                      <span class="cascade-type">[{{ cr.relation_type }}]</span>
                      <span>{{ cr.before_endpoints }}</span>
                      <span class="diff-arrow">→</span>
                      <strong>{{ cr.after_endpoints }}</strong>
                    </li>
                  </ul>
                </div>
                <div v-if="stepDiffRows(stepObj).length" class="write-diff is-nested">
                  <div v-for="row in stepDiffRows(stepObj)" :key="row.field" class="diff-row">
                    <span class="diff-key">{{ row.field }}</span>
                    <template v-if="stepObj.action === 'insert'">
                      <span class="diff-after">{{ row.after }}</span>
                    </template>
                    <template v-else-if="stepObj.action === 'delete'">
                      <span class="diff-before">{{ row.before }}</span>
                    </template>
                    <template v-else>
                      <span class="diff-before">{{ row.before }}</span>
                      <span class="diff-arrow">→</span>
                      <span class="diff-after">{{ row.after }}</span>
                    </template>
                  </div>
                </div>
              </div>
            </div>

            <!-- 审阅态 B：向后兼容旧会话单步 before -> after 对比 -->
            <div v-else-if="!editingIds.has(item.id) && diffRows(item.proposal).length" class="write-diff">
              <div v-for="row in diffRows(item.proposal)" :key="row.field" class="diff-row">
                <span class="diff-key">{{ row.field }}</span>
                <span class="diff-before">{{ row.before }}</span>
                <span class="diff-arrow">→</span>
                <span class="diff-after">{{ row.after }}</span>
              </div>
            </div>

            <!-- 微调态 0：史料未载结案标记卡片参数微调 -->
            <div v-if="item.status === 'pending' && editingIds.has(item.id) && isAdjudicationProposal(item.proposal)" class="write-editor">
              <div class="editor-field">
                <label>结案标题</label>
                <input
                  type="text"
                  :value="item.proposal?.title || ''"
                  @input="updateAdjudicationField(item, 'title', $event.target.value)"
                />
              </div>
              <div class="editor-field">
                <label>结案类型</label>
                <select
                  :value="item.proposal?.status || 'unrecorded_in_sources'"
                  @change="updateAdjudicationField(item, 'status', $event.target.value)"
                >
                  <option value="unrecorded_in_sources">史料未载</option>
                  <option value="intra_year_order_unrecorded">同年先后·月日未载</option>
                  <option value="historical_ambiguity">史料异说并存</option>
                </select>
              </div>
              <div class="editor-field">
                <label>已查核史料（每行一条）</label>
                <textarea
                  rows="3"
                  :value="(item.proposal?.checked_sources || []).join('\n')"
                  @input="updateAdjudicationSources(item, $event.target.value)"
                />
              </div>
              <div class="editor-field">
                <label>核查说明</label>
                <textarea
                  rows="3"
                  :value="item.proposal?.reason || ''"
                  @input="updateMeta(item, 'reason', $event.target.value)"
                />
              </div>
            </div>

            <!-- 微调态 A：新版 propose_revision 逐步原子参数微调 -->
            <div v-else-if="item.status === 'pending' && editingIds.has(item.id) && isAtomicOpsProposal(item.proposal)" class="write-editor">
              <div class="editor-field">
                <label>校订标题</label>
                <input
                  type="text"
                  :value="item.proposal?.title || ''"
                  @input="updateProposalTitle(item, $event.target.value)"
                />
              </div>
              <div v-for="(stepObj, sIdx) in item.proposal.ops" :key="`${item.id}-edit-${sIdx}`" class="atomic-edit-step">
                <div class="atomic-op-head">
                  <span class="atomic-step-num">#{{ stepObj.step || sIdx + 1 }}</span>
                  <span class="atomic-verb" :class="`act-${stepObj.action}`">{{ stepObj.table }}.{{ stepObj.action }}</span>
                  <code v-if="stepObj.id != null" class="atomic-id">{{ stepObj.id }}</code>
                  <span class="atomic-summary">{{ stepObj.summary }}</span>
                </div>
                <template v-if="stepObj.action !== 'delete' && stepObj.values">
                  <div v-for="field in Object.keys(stepObj.values)" :key="field" class="editor-field">
                    <label>{{ field }}</label>
                    <select
                      v-if="field === 'lifecycle_effect'"
                      :value="stepObj.values[field] ?? ''"
                      @change="updateAtomicStepField(item, sIdx, field, $event.target.value)"
                    >
                      <option value="activate">activate（设置/生效）</option>
                      <option value="preserve">preserve（延续不变）</option>
                      <option value="attest">attest（见存记载）</option>
                      <option value="deactivate">deactivate（罢废/终止）</option>
                      <option value="ignore">ignore（忽略）</option>
                    </select>
                    <select
                      v-else-if="field === 'edge_action'"
                      :value="stepObj.values[field] ?? ''"
                      @change="updateAtomicStepField(item, sIdx, field, $event.target.value)"
                    >
                      <option value="evolve">evolve（前后演变）</option>
                      <option value="attach">attach（划属/挂接）</option>
                      <option value="detach">detach（脱离/改隶）</option>
                      <option value="assign">assign（授职/增置）</option>
                      <option value="revoke">revoke（省罢/撤回）</option>
                      <option value="attest">attest（见存）</option>
                    </select>
                    <textarea
                      v-else-if="field === 'quotation' || field === 'event' || field === 'summary'"
                      rows="2"
                      :value="stepObj.values[field] ?? ''"
                      @input="updateAtomicStepField(item, sIdx, field, $event.target.value)"
                    />
                    <input
                      v-else
                      type="text"
                      :value="stepObj.values[field] ?? ''"
                      @input="updateAtomicStepField(item, sIdx, field, $event.target.value)"
                    />
                  </div>
                </template>
              </div>
              <div class="editor-field">
                <label>史料与建模理由</label>
                <textarea
                  rows="3"
                  :value="item.proposal?.reason || ''"
                  @input="updateMeta(item, 'reason', $event.target.value)"
                />
              </div>
            </div>

            <!-- 微调态 B：向后兼容旧会话单步参数微调 -->
            <div v-else-if="item.status === 'pending' && editingIds.has(item.id)" class="write-editor">
              <div v-for="field in editableFieldsOf(item.proposal)" :key="field" class="editor-field">
                <label>{{ field }}</label>
                <select
                  v-if="field === 'lifecycle_effect'"
                  :value="item.proposal.after?.[field] ?? ''"
                  @change="updateField(item, field, $event.target.value)"
                >
                  <option value="activate">activate（设置/生效）</option>
                  <option value="preserve">preserve（延续不变）</option>
                  <option value="attest">attest（见存记载）</option>
                  <option value="deactivate">deactivate（罢废/终止）</option>
                  <option value="ignore">ignore（忽略）</option>
                </select>
                <select
                  v-else-if="field === 'edge_action'"
                  :value="item.proposal.after?.[field] ?? ''"
                  @change="updateField(item, field, $event.target.value)"
                >
                  <option value="evolve">evolve（前后演变）</option>
                  <option value="attach">attach（划属/挂接）</option>
                  <option value="detach">detach（脱离/改隶）</option>
                  <option value="assign">assign（授职/增置）</option>
                  <option value="revoke">revoke（省罢/撤回）</option>
                  <option value="attest">attest（见存）</option>
                </select>
                <input
                  v-else
                  type="text"
                  :value="editableFieldValue(item.proposal, field)"
                  @input="updateField(item, field, $event.target.value)"
                />
              </div>
              <div class="editor-field">
                <label>修改理由</label>
                <textarea
                  rows="2"
                  :value="item.proposal?.reason || ''"
                  @input="updateMeta(item, 'reason', $event.target.value)"
                />
              </div>
              <div class="editor-field">
                <label>规范出处</label>
                <input
                  type="text"
                  :value="item.proposal?.citation || ''"
                  @input="updateMeta(item, 'citation', $event.target.value)"
                />
              </div>
              <div class="editor-field">
                <label>逐字原文引文</label>
                <textarea
                  rows="2"
                  :value="item.proposal?.quotation || ''"
                  @input="updateMeta(item, 'quotation', $event.target.value)"
                />
              </div>
            </div>

            <div v-if="!editingIds.has(item.id) && item.proposal?.reason" class="write-reason">
              <strong>理由：</strong>{{ item.proposal.reason }}
            </div>
            <div v-if="!editingIds.has(item.id) && (item.proposal?.citation || item.proposal?.quotation)" class="write-citation">
              <span v-if="item.proposal.citation">{{ item.proposal.citation }}</span>
              <blockquote v-if="item.proposal.quotation">{{ item.proposal.quotation }}</blockquote>
            </div>

            <!-- 第二道门禁：写前 R1–R16 沙盒预检结果公示 -->
            <div
              v-if="!isAdjudicationProposal(item.proposal) && item.proposal?.preflight?.checked"
              class="preflight-box"
              :class="{ 'is-warn': item.proposal.preflight.status === 'passed_with_warnings' }"
            >
              <div class="preflight-head">
                <strong v-if="item.proposal.preflight.status === 'passed_with_warnings'">
                  ⚠ 写前沙盒预检提示：0 新增错误，将产生 {{ (item.proposal.preflight.new_warnings || []).length }} 项待核提示
                </strong>
                <strong v-else>
                  ✓ 写前 R1–R16 沙盒预检通过（无新增冲突）
                </strong>
                <span class="preflight-delta">
                  错误 {{ item.proposal.preflight.before?.errors ?? 0 }} → {{ item.proposal.preflight.after?.errors ?? 0 }}
                  · 待核 {{ item.proposal.preflight.before?.warnings ?? 0 }} → {{ item.proposal.preflight.after?.warnings ?? 0 }}
                </span>
              </div>
              <div v-if="Array.isArray(item.proposal.preflight.resolved) && item.proposal.preflight.resolved.length" class="preflight-resolved">
                <span>本次消除：</span>{{ item.proposal.preflight.resolved.map((r) => r.title || r.ruleCode).join('；') }}
              </div>
              <ul v-if="Array.isArray(item.proposal.preflight.new_warnings) && item.proposal.preflight.new_warnings.length" class="preflight-list">
                <li v-for="(nw, nwIdx) in item.proposal.preflight.new_warnings" :key="`${item.id}-nw-${nwIdx}`">
                  <strong>[{{ nw.ruleCode }}] {{ nw.title }}</strong>
                  <span v-if="nw.detail"> — {{ nw.detail }}</span>
                </li>
              </ul>
              <details v-if="Array.isArray(item.proposal.preflight.cluster_intervals) && item.proposal.preflight.cluster_intervals.length" class="preflight-topo">
                <summary>查看改后子图存续与隶属结构（{{ item.proposal.preflight.cluster_intervals.length }} 个机构）</summary>
                <ul>
                  <li v-for="org in item.proposal.preflight.cluster_intervals" :key="`${item.id}-topo-${org.id}`">
                    <strong>{{ org.title || `#${org.id}` }}</strong>：
                    <span>{{ (org.intervals && org.intervals.length) ? org.intervals.join('；') : '（无定年存续段）' }}</span>
                  </li>
                </ul>
              </details>
            </div>

            <!-- Figure 7(c)：确认 / 微调 / 取消 -->
            <footer v-if="item.status === 'pending'" class="write-card-actions">
              <button
                type="button"
                class="btn-confirm"
                :disabled="busy || revisionBusy || (!isAdjudicationProposal(item.proposal) && revisionState?.edit_locked)"
                @click="respondWrite(item, 'confirm')"
              >
                {{
                  isAdjudicationProposal(item.proposal)
                    ? `确认标记为「${item.proposal?.status_label || adjudicationLabelOf(item.proposal?.status)}」`
                    : (item.proposal?.preflight?.status === 'passed_with_warnings' ? '知悉提示并写入草稿' : '确认写入草稿')
                }}
              </button>
              <button
                type="button"
                class="btn-edit"
                :disabled="busy"
                @click="toggleEditCard(item.id)"
              >
                {{ editingIds.has(item.id) ? '完成微调' : '微调参数' }}
              </button>
              <button
                type="button"
                class="btn-cancel"
                :disabled="busy"
                @click="respondWrite(item, 'cancel')"
              >
                取消
              </button>
            </footer>
            <div v-if="item.status === 'pending' && revisionState?.edit_locked" class="lock-hint">
              工作区已锁定：{{ revisionState.edit_locked_reason || '请先解锁基线' }}
            </div>
          </article>
        </div>
      </template>

      <!-- Figure 7(d)：动态运行指示器 -->
      <div v-if="busy" class="prov-thinking">
        <span class="pulse-dot" />
        <span>{{ busyLabel }}</span>
      </div>
    </div>

    <!-- 底部固定区：草稿提交栏 + 上下文挂载输入栏 + 历史回滚 -->
    <footer class="prov-footer">
      <div v-if="draftGroupCount > 0" class="draft-strip">
        <span class="draft-strip-text">草稿区待提交：<strong>{{ draftGroupCount }}</strong> 组</span>
        <div class="draft-strip-btns">
          <button type="button" class="btn-commit" :disabled="revisionBusy || busy" @click="commitDraft">
            正式提交
          </button>
          <button type="button" class="hairline-btn" :disabled="revisionBusy || busy || !canUndo" @click="emit('workspace', 'undo')">
            撤销
          </button>
          <button type="button" class="hairline-btn" :disabled="revisionBusy || busy" @click="emit('workspace', 'discard')">
            放弃
          </button>
        </div>
      </div>

      <!-- Figure 7(a1)：挂载当前实体/年份及检核问题上下文（内部提示词默认折叠，点按标签才展开查看） -->
      <div class="composer-chips">
        <span v-if="composerTarget?.id != null" class="attached-chip">
          <span class="chip-label">上下文</span>
          <span>{{ composerTarget.title }} (#{{ composerTarget.id }})</span>
          <span v-if="composerTarget.year != null">· {{ composerTarget.year }}年</span>
          <button v-if="!seededContext" type="button" class="chip-x" title="移除上下文挂载" :disabled="busy" @click="attachEntity = false">×</button>
        </span>
        <button v-else-if="entity && !seededContext" type="button" class="link-btn" :disabled="busy" @click="attachEntity = true">
          + 挂载当前实体「{{ entity.title }}」
        </button>
        <span
          v-if="seededContext"
          class="attached-chip is-issue"
          :class="{ 'is-timeline-seed': seededContext.source === 'timeline' }"
        >
          <button
            type="button"
            class="chip-toggle"
            :title="showSeedContext ? '收起挂载上下文详情' : '点击查看已挂载的上下文详情'"
            @click="showSeedContext = !showSeedContext"
          >
            <span>{{ seededContext.issueBadge || '挂载的核查记录' }}</span>
            <span class="chip-caret">{{ showSeedContext ? '▾' : '▸' }}</span>
          </button>
          <button
            type="button"
            class="chip-verify"
            :disabled="busy"
            title="立即让代理对照辞典核查该条记录是否准确、是否需要修改"
            @click="sendMessage()"
          >
            核查
          </button>
          <button type="button" class="chip-x" title="清除挂载上下文" :disabled="busy" @click="clearSeededContext">×</button>
        </span>
        <label class="composer-ancient-choice" title="允许史官在本轮检索《宋史》与《宋会要辑稿》">
          <input v-model="allowAncient" type="checkbox" :disabled="busy" />
          <span>本次查古籍</span>
        </label>
      </div>
      <div
        v-if="showSeedContext && seededContext?.prompt"
        class="seed-context-preview"
        :class="{ 'is-timeline-seed': seededContext.source === 'timeline' }"
      >
        <pre>{{ seededContext.prompt }}</pre>
      </div>

      <div class="composer-row">
        <textarea
          ref="composerInputRef"
          v-model="inputText"
          class="composer-input"
          rows="2"
          :disabled="busy"
          :placeholder="seededContext?.issueBadge ? (seededContext.source === 'timeline' ? '已挂载左侧时间线记录：可输入问题（如“对不对”“为什么没画出来”），或直接按回车/点「核查」' : '可补充校订要求，或直接按回车/发送核查已挂载的检核问题') : '输入校订目标或追问（Enter 发送，Shift+Enter 换行）'"
          @keydown.enter.exact.prevent="sendMessage()"
        />
        <button
          v-if="busy"
          type="button"
          class="btn-stop"
          @click="abortStream"
        >
          停止
        </button>
        <button
          v-else
          type="button"
          class="btn-send"
          :disabled="!inputText.trim() && !seededContext?.prompt"
          @click="sendMessage()"
        >
          发送
        </button>
      </div>

      <details class="history-drawer" @toggle="onHistoryToggle">
        <summary>已提交修订历史与回滚（{{ revisionCommits.length }}）</summary>
        <p v-if="!revisionCommits.length" class="muted empty-hint">暂无已提交的修订记录。</p>
        <ul v-else class="history-list">
          <li v-for="commit in revisionCommits.slice(0, 10)" :key="commit.commit_hash" class="history-item">
            <div class="history-title">{{ commit.summary || commit.reason || commit.commit_hash.slice(0, 10) }}</div>
            <div class="history-meta">
              <span>{{ (commit.created_at || '').replace('T', ' ').slice(0, 16) }}</span>
              <button type="button" class="link-btn" :disabled="revisionBusy || busy" @click="emit('restore', commit.commit_hash)">
                回滚
              </button>
            </div>
          </li>
        </ul>
      </details>
    </footer>
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  ANCIENT_ACCESS_TOOL,
  buildAncientAccessReply,
  buildRevisionAgentTurn,
  pendingAncientAccessRequest,
  revisionAgentTarget,
} from "../domain/revision_agent_context.js";

const props = defineProps({
  entity: { type: Object, default: null },
  viewMode: { type: String, default: "hierarchy" },
  canvasYear: { type: Number, default: null },
  getViewSnapshot: { type: Function, default: null },
  activeFocus: { type: Object, default: null },
  goalSeed: { type: Object, default: null },
  revisionState: { type: Object, default: null },
  revisionBusy: Boolean,
  revisionError: { type: String, default: "" },
  revisionCommits: { type: Array, default: () => [] },
});

const emit = defineEmits(["executed", "workspace", "commit", "history", "restore"]);

const SESSION_STORAGE_KEY = "song_prov_agent_session_id";
const sessionId = ref(null);
const timeline = ref([]);
const inputText = ref("");
const attachEntity = ref(true);
const allowAncient = ref(false);
const busy = ref(false);
const busyLabel = ref("代理正在规划并调用 READ 工具…");
const errorMessage = ref("");
const activeDrawer = ref("");
const tools = ref([]);
const savedSessions = ref([]);
const memories = ref([]);
const newMemoryText = ref("");
const llmStatus = ref({ configured: false, model: "", host: "" });
const expandedReadIds = ref(new Set());
const editingIds = ref(new Set());
const streamRef = ref(null);
const composerInputRef = ref(null);
const seededContext = ref(null);
const showSeedContext = ref(false);
const clearHistorySessionId = ref(null);
let activeAbortController = null;
let clearConfirmTimer = null;

const enabledMemoryCount = computed(() => memories.value.filter((m) => m.enabled).length);

function persistSessionId(sid) {
  try {
    if (sid) localStorage.setItem(SESSION_STORAGE_KEY, sid);
    else localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    /* ignore storage errors */
  }
}

function toggleDrawer(name) {
  activeDrawer.value = activeDrawer.value === name ? "" : name;
  if (activeDrawer.value === "sessions") loadSessions();
  if (activeDrawer.value === "memories") loadMemories();
}

function abortStream() {
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
}

function clearSeededContext() {
  seededContext.value = null;
  showSeedContext.value = false;
}

const composerTarget = computed(() => revisionAgentTarget({
  seed: seededContext.value,
  entity: props.entity,
  attachEntity: attachEntity.value,
  canvasYear: props.canvasYear,
}));
const pendingAncientRequest = computed(() => sessionId.value ? pendingAncientAccessRequest(timeline.value) : null);

const inspectTools = computed(() => tools.value.filter((item) => item.category === "inspect"));
const proposeTools = computed(() => tools.value.filter((item) => item.category === "propose"));
const draftGroupCount = computed(() => Number(props.revisionState?.draft?.group_count || 0));
const canUndo = computed(() => Number(props.revisionState?.draft?.cursor || 0) > 0);

const presetGoals = computed(() => {
  const entity = props.entity;
  if (!entity?.id) return [];
  const name = entity.title || `实体 #${entity.id}`;
  const isOfficer = entity.type === "官职";
  const yr = props.canvasYear;
  const yrText = yr != null ? `${yr} 年` : "当前截面";
  const preset = (label, prompt) => ({
    label,
    prompt,
    entityId: entity.id,
    entityTitle: name,
    viewMode: props.viewMode,
    year: yr,
  });

  if (props.viewMode === "composition") {
    if (isOfficer) {
      return [
        preset(
          `核查官职「${name}」编制归属`,
          `对照《宋代官制辞典》，核查官职「${name}」在 ${yrText} 的所属机构编制、长贰角色、品级与员额是否准确，有误请提出修订卡片。`,
        ),
        preset(
          `考据「${name}」职责与沿革`,
          `结合《宋代官制辞典》，说明官职「${name}」的主要职掌、任用资格及两宋设废沿革。`,
        ),
        preset(
          `排查「${name}」错连机构边`,
          `检查官职「${name}」是否被误标为机构或错连入上下级机构关系，若有请改为机构→官职的编制隶属。`,
        ),
      ];
    }
    return [
      preset(
        `核查「${name}」设官编制与员额`,
        `对照《宋代官制辞典》，核查「${name}」在 ${yrText} 的在编官职、长贰角色与员额是否完整准确（有无漏挂官职、官职误作机构或员额讹误）。`,
      ),
      preset(
        `解读「${name}」官属分工`,
        `结合《宋代官制辞典》，梳理「${name}」的长贰官属体系与职责分工变迁。`,
      ),
      preset(
        `排查「${name}」撤废后残留编制`,
        `检查「${name}」关联的编制隶属边时间区间与撤编状态是否与机构存续期对齐，有误请提出修正方案。`,
      ),
    ];
  }
  if (props.viewMode === "hierarchy") {
    return [
      preset(
        `核查「${name}」在 ${yrText} 的上下级`,
        `结合当前层级视图截面（${yrText}）与《宋代官制辞典》，核查「${name}」的上下级统属与时间锚点是否准确（有无漏挂上级孤悬顶层、误标兼管或跨级直隶）。`,
      ),
      preset(
        `解读「${name}」制度位置与变迁`,
        `结合《宋代官制辞典》，说明「${name}」在 ${yrText} 前后的上级统属关系与改制背景。`,
      ),
      preset(
        `核查「${name}」存续与下属分机构`,
        `对照《宋代官制辞典》，核查「${name}」的存续起止及直属下级机构是否完整准确，有误请提出修订卡片。`,
      ),
    ];
  }
  return [
    preset(
      `核查「${name}」存续状态`,
      `对照《宋代官制辞典》，核查「${name}」的时间点与存续状态是否准确，有误请逐步提出修改方案。`,
    ),
    preset(
      `清理「${name}」重复/误连边`,
      `检查「${name}」的前后演变与上下级关系，找出重复边或错连端点并逐步修正。`,
    ),
    preset(
      `排查「${name}」重名实体`,
      `检索与「${name}」同义或简称重名的实体，区分历史改名与重复抽取，确属重复抽取的提出归并。`,
    ),
  ];
});

function scrollToBottom() {
  nextTick(() => {
    if (streamRef.value) streamRef.value.scrollTop = streamRef.value.scrollHeight;
  });
}

function formatVal(value) {
  if (value === null || value === undefined || value === "") return "（空）";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function formatReadResult(res) {
  const text = JSON.stringify(res || {}, null, 2);
  return text.length > 1800 ? `${text.slice(0, 1800)}\n…（已截断）` : text;
}

function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatInlineMarkdown(escapedLine) {
  return escapedLine
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

function renderAssistantMarkdown(rawText) {
  const lines = String(rawText ?? "").replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let listItems = [];
  let tableRows = [];

  const flushList = () => {
    if (!listItems.length) return;
    blocks.push(`<ul>${listItems.map((li) => `<li>${li}</li>`).join("")}</ul>`);
    listItems = [];
  };

  const flushTable = () => {
    if (!tableRows.length) return;
    const rows = tableRows.filter((cells) => !cells.every((c) => /^:?-+:?$/.test(c.trim())));
    if (rows.length) {
      const [head, ...body] = rows;
      const thead = `<thead><tr>${head.map((c) => `<th>${formatInlineMarkdown(escapeHtml(c.trim()))}</th>`).join("")}</tr></thead>`;
      const tbody = body.length
        ? `<tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${formatInlineMarkdown(escapeHtml(c.trim()))}</td>`).join("")}</tr>`).join("")}</tbody>`
        : "";
      blocks.push(`<div class="md-table-wrap"><table>${thead}${tbody}</table></div>`);
    }
    tableRows = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      flushTable();
      continue;
    }
    if (line.startsWith("|") && line.endsWith("|") && line.length > 2) {
      flushList();
      const cells = line.slice(1, -1).split("|");
      tableRows.push(cells);
      continue;
    }
    flushTable();
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushList();
      const level = Math.min(4, headingMatch[1].length);
      blocks.push(`<h${level + 2}>${formatInlineMarkdown(escapeHtml(headingMatch[2]))}</h${level + 2}>`);
      continue;
    }
    const bulletMatch = line.match(/^[-*•]\s+(.+)$/) || line.match(/^\d+\.\s+(.+)$/);
    if (bulletMatch) {
      listItems.push(formatInlineMarkdown(escapeHtml(bulletMatch[1])));
      continue;
    }
    flushList();
    blocks.push(`<p>${formatInlineMarkdown(escapeHtml(line))}</p>`);
  }
  flushList();
  flushTable();
  return blocks.join("");
}

function isAdjudicationProposal(prop) {
  return Boolean(prop && (prop.tool === "propose_adjudication" || prop.kind === "adjudication"));
}

function adjudicationLabelOf(status) {
  const labels = {
    unrecorded_in_sources: "史料未载",
    intra_year_order_unrecorded: "同年先后·月日未载",
    historical_ambiguity: "史料异说并存",
  };
  return labels[status] || status || "史料未载";
}

function updateAdjudicationField(card, field, value) {
  if (!card?.proposal) return;
  card.proposal[field] = value;
  if (field === "status") {
    card.proposal.status_label = adjudicationLabelOf(value);
  }
  const t = card.proposal.title || "";
  const sl = card.proposal.status_label || adjudicationLabelOf(card.proposal.status);
  card.proposal.action_label = t ? `${t}（${sl}）` : sl;
  card.proposal.human_edited = true;
  card.human_edited = true;
}

function updateAdjudicationSources(card, text) {
  if (!card?.proposal) return;
  card.proposal.checked_sources = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  card.proposal.human_edited = true;
  card.human_edited = true;
}

function isAtomicOpsProposal(prop) {
  return Array.isArray(prop?.ops) && prop.ops.length > 0;
}

function stepDiffRows(stepObj) {
  if (!stepObj) return [];
  const before = stepObj.before && typeof stepObj.before === "object" ? stepObj.before : {};
  const after = stepObj.values && typeof stepObj.values === "object" ? stepObj.values : {};
  if (stepObj.action === "insert") {
    return Object.keys(after).map((field) => ({
      field,
      before: "—",
      after: formatVal(after[field]),
    }));
  }
  if (stepObj.action === "delete") {
    return Object.keys(before).map((field) => ({
      field,
      before: formatVal(before[field]),
      after: "（删除）",
    }));
  }
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return keys.map((field) => ({
    field,
    before: formatVal(before[field]),
    after: formatVal(after[field]),
  }));
}

function updateProposalTitle(card, value) {
  if (!card?.proposal) return;
  card.proposal.title = value;
  const count = Array.isArray(card.proposal.ops) ? card.proposal.ops.length : 0;
  card.proposal.action_label = count ? `${value}（${count} 步原子操作）` : value;
  card.proposal.human_edited = true;
  card.human_edited = true;
}

function updateAtomicStepField(card, stepIdx, field, rawVal) {
  const stepObj = card?.proposal?.ops?.[stepIdx];
  if (!stepObj || !stepObj.values) return;
  const fkNumericFields = new Set([
    "entity_id",
    "canonical_entity_id",
    "subject_tp_id",
    "object_tp_id",
    "target_id",
    "dict_entry_id",
    "quota_min",
    "quota_max",
  ]);
  let val = rawVal;
  if (fkNumericFields.has(field)) {
    const trimmed = String(rawVal ?? "").trim();
    if (trimmed === "") val = null;
    else if (/^\d+$/.test(trimmed)) val = Number(trimmed);
    else val = trimmed;
  }
  stepObj.values[field] = val;
  card.proposal.human_edited = true;
  card.human_edited = true;
}

function diffRows(prop) {
  if (!prop) return [];
  const before = prop.before && typeof prop.before === "object" ? prop.before : {};
  const after = prop.after && typeof prop.after === "object" ? prop.after : {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return keys.map((field) => ({
    field,
    before: formatVal(before[field]),
    after: formatVal(after[field]),
  }));
}

function editableFieldsOf(prop) {
  if (!prop) return [];
  const action = prop.revision_operation?.action;
  if (action === "delete") return [];
  if (action === "split" && prop.revision_operation?.target_table === "Entities") {
    return ["new_title", "source_new_title", "new_inst_category", "timepoint_ids"];
  }
  const after = prop.after && typeof prop.after === "object" ? prop.after : {};
  return Object.keys(after).filter((k) => !["entity_id", "subject_id", "object_id", "target_title"].includes(k));
}

function editableFieldValue(prop, field) {
  if (!prop) return "";
  if (prop.revision_operation?.action === "split" && prop.revision_operation?.target_table === "Entities") {
    const val = prop.revision_operation?.after?.[field];
    if (Array.isArray(val)) return val.join(", ");
    return val ?? "";
  }
  return prop.after?.[field] ?? "";
}

function updateField(card, field, value) {
  if (card.proposal?.revision_operation?.action === "split" && card.proposal?.revision_operation?.target_table === "Entities") {
    if (!card.proposal.revision_operation.after || typeof card.proposal.revision_operation.after !== "object") {
      card.proposal.revision_operation.after = {};
    }
    if (field === "timepoint_ids") {
      const nums = String(value || "")
        .split(/[\s,，、]+/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isSafeInteger(n) && n > 0);
      card.proposal.revision_operation.after.timepoint_ids = nums;
    } else {
      card.proposal.revision_operation.after[field] = value;
    }
    card.proposal.human_edited = true;
    card.human_edited = true;
    return;
  }
  if (!card.proposal.after || typeof card.proposal.after !== "object") card.proposal.after = {};
  card.proposal.after[field] = value;
  card.proposal.human_edited = true;
  card.human_edited = true;
}

function updateMeta(card, key, value) {
  card.proposal[key] = value;
  card.proposal.human_edited = true;
  card.human_edited = true;
}

function toggleReadDetail(id) {
  const next = new Set(expandedReadIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expandedReadIds.value = next;
}

function toggleEditCard(id) {
  const next = new Set(editingIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  editingIds.value = next;
}

function resetClearConfirm() {
  clearHistorySessionId.value = null;
  if (clearConfirmTimer) {
    clearTimeout(clearConfirmTimer);
    clearConfirmTimer = null;
  }
}

function resetSession() {
  abortStream();
  resetClearConfirm();
  sessionId.value = null;
  persistSessionId(null);
  timeline.value = [];
  expandedReadIds.value = new Set();
  editingIds.value = new Set();
  allowAncient.value = false;
  errorMessage.value = "";
}

async function handleClearCurrentHistory() {
  const sid = sessionId.value;
  if (busy.value || !sid || !timeline.value.length) return;
  if (clearHistorySessionId.value !== sid) {
    resetClearConfirm();
    clearHistorySessionId.value = sid;
    clearConfirmTimer = setTimeout(resetClearConfirm, 3500);
    return;
  }
  resetClearConfirm();
  await removeSavedSession(sid);
}

async function loadTools() {
  try {
    const resp = await fetch("/api/agent/revision/tools", { cache: "no-store" });
    if (!resp.ok) return;
    const data = await resp.json();
    tools.value = Array.isArray(data.tools) ? data.tools : [];
    if (data.llm) llmStatus.value = data.llm;
  } catch {
    /* ignore */
  }
}

async function loadSessions() {
  try {
    const resp = await fetch("/api/agent/revision/sessions", { cache: "no-store" });
    if (!resp.ok) return;
    const data = await resp.json();
    savedSessions.value = Array.isArray(data.sessions) ? data.sessions : [];
  } catch {
    /* ignore */
  }
}

async function fetchSessionSnapshot(sid) {
  try {
    const resp = await fetch(`/api/agent/revision/sessions/${encodeURIComponent(sid)}`, { cache: "no-store" });
    return resp.ok ? await resp.json() : null;
  } catch {
    return null;
  }
}

async function openSavedSession(sid) {
  if (!sid || busy.value) return;
  const priorSessionId = sessionId.value;
  const data = await fetchSessionSnapshot(sid);
  if (!data || busy.value || sessionId.value !== priorSessionId) return;
  resetClearConfirm();
  sessionId.value = data.session_id;
  persistSessionId(data.session_id);
  timeline.value = Array.isArray(data.timeline) ? data.timeline : [];
  expandedReadIds.value = new Set();
  editingIds.value = new Set();
  allowAncient.value = false;
  errorMessage.value = "";
  activeDrawer.value = "";
  scrollToBottom();
}

async function removeSavedSession(sid) {
  if (!sid || busy.value) return;
  busy.value = true;
  busyLabel.value = "正在清空选定会话…";
  errorMessage.value = "";
  try {
    const resp = await fetch(`/api/agent/revision/sessions/${encodeURIComponent(sid)}`, { method: "DELETE" });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.error || `清空会话失败（HTTP ${resp.status}）`);
    }
    if (sessionId.value === sid) {
      resetSession();
      clearSeededContext();
    }
    savedSessions.value = savedSessions.value.filter((session) => session.session_id !== sid);
    await loadSessions();
  } catch (err) {
    errorMessage.value = err?.message || "清空会话失败";
  } finally {
    busy.value = false;
  }
}

async function loadMemories() {
  try {
    const resp = await fetch("/api/agent/revision/memories", { cache: "no-store" });
    if (!resp.ok) return;
    const data = await resp.json();
    memories.value = Array.isArray(data.memories) ? data.memories : [];
  } catch {
    /* ignore */
  }
}

async function submitNewMemory() {
  const txt = newMemoryText.value.trim();
  if (!txt) return;
  try {
    const resp = await fetch("/api/agent/revision/memories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: txt, category: "curation_rule" }),
    });
    if (!resp.ok) return;
    const data = await resp.json();
    memories.value = Array.isArray(data.memories) ? data.memories : memories.value;
    newMemoryText.value = "";
  } catch {
    /* ignore */
  }
}

async function toggleMemoryEnabled(mem) {
  try {
    const resp = await fetch("/api/agent/revision/memories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: mem.id, enabled: !mem.enabled }),
    });
    if (!resp.ok) return;
    const data = await resp.json();
    memories.value = Array.isArray(data.memories) ? data.memories : memories.value;
  } catch {
    /* ignore */
  }
}

async function removeMemory(id) {
  try {
    const resp = await fetch(`/api/agent/revision/memories/${id}`, { method: "DELETE" });
    if (!resp.ok) return;
    const data = await resp.json();
    memories.value = Array.isArray(data.memories) ? data.memories : memories.value;
  } catch {
    /* ignore */
  }
}

async function consumeAgentStream(url, body, onEvent) {
  activeAbortController = new AbortController();
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream, application/json",
    },
    body: JSON.stringify({ ...body, stream: true }),
    signal: activeAbortController.signal,
  });

  const ctype = (resp.headers.get("Content-Type") || "").toLowerCase();
  if (!resp.ok) {
    const errPayload = await resp.json().catch(() => ({}));
    throw new Error(errPayload.error || `代理请求失败（HTTP ${resp.status}）`);
  }
  if (!ctype.includes("text/event-stream") || !resp.body) {
    const payload = await resp.json().catch(() => ({}));
    onEvent({ type: "done", snapshot: payload });
    return;
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  const dispatchFrame = (frame) => {
    const dataLines = frame
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart());
    if (!dataLines.length) return;
    const raw = dataLines.join("\n").trim();
    if (!raw || raw === "[DONE]") return;
    let ev;
    try {
      ev = JSON.parse(raw);
    } catch {
      return;
    }
    if (ev.type === "error") {
      throw new Error(ev.error || "代理流式执行失败");
    }
    onEvent(ev);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    let sepIdx;
    while ((sepIdx = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, sepIdx);
      buffer = buffer.slice(sepIdx + 2);
      dispatchFrame(frame);
    }
  }
  if (buffer.trim()) {
    dispatchFrame(buffer);
  }
}

function applyStreamEvent(ev, { onPreview } = {}) {
  if (!ev || typeof ev !== "object") return;
  if (ev.type === "session" && ev.session_id) {
    sessionId.value = ev.session_id;
    persistSessionId(ev.session_id);
    return;
  }
  if (ev.type === "status" && ev.label) {
    busyLabel.value = ev.label;
    return;
  }
  if (ev.type === "text_start") {
    timeline.value = [
      ...timeline.value,
      { id: ev.id, type: "assistant_text", text: "", streaming: true },
    ];
    scrollToBottom();
    return;
  }
  if (ev.type === "text_delta") {
    const idx = timeline.value.findIndex((item) => item.id === ev.id);
    if (idx === -1) {
      timeline.value = [
        ...timeline.value,
        { id: ev.id, type: "assistant_text", text: ev.delta || "", streaming: true },
      ];
    } else {
      const cur = timeline.value[idx];
      const next = [...timeline.value];
      next[idx] = { ...cur, text: (cur.text || "") + (ev.delta || ""), streaming: true };
      timeline.value = next;
    }
    scrollToBottom();
    return;
  }
  if (ev.type === "text_end") {
    const idx = timeline.value.findIndex((item) => item.id === ev.id);
    if (idx !== -1) {
      const next = [...timeline.value];
      next[idx] = { ...next[idx], text: ev.text ?? next[idx].text, streaming: false };
      timeline.value = next;
    }
    return;
  }
  if (ev.type === "read_tool_start") {
    busyLabel.value = `正在调用：${ev.label || ev.tool}…`;
    timeline.value = [
      ...timeline.value,
      {
        id: ev.id,
        type: "read_tool",
        call_id: ev.call_id,
        tool: ev.tool,
        label: ev.label || ev.tool,
        arguments: ev.arguments || {},
        summary: "检索中…",
        running: true,
        ok: true,
      },
    ];
    scrollToBottom();
    return;
  }
  if (ev.type === "read_tool_done" && ev.item) {
    const idx = timeline.value.findIndex((item) => item.id === ev.item.id);
    if (idx === -1) {
      timeline.value = [...timeline.value, ev.item];
    } else {
      const next = [...timeline.value];
      next[idx] = { ...ev.item, running: false };
      timeline.value = next;
    }
    scrollToBottom();
    return;
  }
  if (ev.type === "write_proposal" && ev.item) {
    timeline.value = [...timeline.value, ev.item];
    scrollToBottom();
    return;
  }
  if (ev.type === "write_executed" && ev.card) {
    const idx = timeline.value.findIndex((item) => item.call_id === ev.call_id || item.id === ev.card.id);
    if (idx !== -1) {
      const next = [...timeline.value];
      next[idx] = ev.card;
      timeline.value = next;
    }
    editingIds.value.delete(ev.card.id);
    if (ev.preview && onPreview) onPreview(ev.preview);
    else if (ev.adjudication && onPreview) onPreview({ __adjudicationOnly: true, adjudication: ev.adjudication });
    busyLabel.value = ev.adjudication
      ? "已标记「史料未载」结案状态，正在刷新检核计数…"
      : "已写入草稿，正在观测最新状态并规划下一步…";
    scrollToBottom();
    return;
  }
  if (ev.type === "write_cancelled" && ev.card) {
    const idx = timeline.value.findIndex((item) => item.call_id === ev.call_id || item.id === ev.card.id);
    if (idx !== -1) {
      const next = [...timeline.value];
      next[idx] = ev.card;
      timeline.value = next;
    }
    scrollToBottom();
    return;
  }
  if (ev.type === "done" && ev.snapshot) {
    const snap = ev.snapshot;
    if (snap.session_id) {
      sessionId.value = snap.session_id;
      persistSessionId(snap.session_id);
    }
    if (Array.isArray(snap.timeline)) timeline.value = snap.timeline;
    if (snap.preview && onPreview) onPreview(snap.preview);
    else if (snap.adjudication && onPreview) onPreview({ __adjudicationOnly: true, adjudication: snap.adjudication });
    scrollToBottom();
  }
}

async function sendMessage(preset = null) {
  if (busy.value) return;
  const text = inputText.value;
  const seed = seededContext.value;
  const attached = attachEntity.value;
  const seedStamp = props.goalSeed?.stamp;
  const entityId = props.entity?.id;
  const turn = buildRevisionAgentTurn({
    text,
    seed,
    preset,
    entity: props.entity,
    attachEntity: attached,
    canvasYear: props.canvasYear,
    viewMode: props.viewMode,
    getViewSnapshot: props.getViewSnapshot,
    allowAncient: allowAncient.value,
  });
  if (!turn) return;

  inputText.value = "";
  allowAncient.value = false;
  clearSeededContext();
  const { message, context, contextChips } = turn;
  await runAgentMessage({ session_id: sessionId.value, message, context }, {
    contextChips,
    restoreComposer() {
      inputText.value = text;
      if (entityId === props.entity?.id && seedStamp === props.goalSeed?.stamp) {
        seededContext.value = seed;
        attachEntity.value = attached;
      }
    },
  });
}

async function respondAncientAccess(item, allow) {
  if (busy.value) return;
  const reply = buildAncientAccessReply({
    sessionId: sessionId.value,
    timeline: timeline.value,
    requestId: item.id,
    allow,
  });
  if (!reply) return;
  allowAncient.value = false;
  await runAgentMessage(reply, {
    label: allow ? "已授权本次查古籍，正在继续核查…" : "正在使用已有证据继续核查…",
  });
}

async function runAgentMessage(payload, {
  label = "正在规划并检索数据库与辞典原文…",
  contextChips,
  restoreComposer,
} = {}) {
  busy.value = true;
  busyLabel.value = label;
  errorMessage.value = "";
  const prevTimeline = timeline.value;
  if (contextChips) {
    timeline.value = [...prevTimeline, {
      id: `local-user-${Date.now()}`,
      type: "user",
      text: payload.message,
      context_chips: contextChips,
    }];
  }
  scrollToBottom();

  let receivedAnyDelta = false;
  let completed = false;
  try {
    await consumeAgentStream("/api/agent/revision/session/message", payload, (ev) => {
      if (ev.type !== "session" && ev.type !== "status") receivedAnyDelta = true;
      if (ev.type === "done" && Array.isArray(ev.snapshot?.timeline)) completed = true;
      applyStreamEvent(ev);
    });
    if (!completed) throw new Error("会话中断，未收到本轮处理结果");
  } catch (err) {
    if (err?.name === "AbortError") {
      timeline.value = timeline.value.map((x) => (x.streaming || x.running ? { ...x, streaming: false, running: false } : x));
      errorMessage.value = "已手动停止本次流式输出";
    } else {
      if (!receivedAnyDelta) {
        timeline.value = prevTimeline;
        restoreComposer?.();
      }
      errorMessage.value = err?.message || "代理会话执行失败";
    }
    if (payload.context.ancient_request_id) {
      // 连接可能在后台收到答复后断开，以会话保存的状态决定能否重试。
      const snapshot = await fetchSessionSnapshot(payload.session_id);
      if (Array.isArray(snapshot?.timeline)) timeline.value = snapshot.timeline;
    }
  } finally {
    activeAbortController = null;
    busy.value = false;
    loadSessions();
  }
}

async function respondWrite(card, decision) {
  if (!sessionId.value || busy.value) return;
  busy.value = true;
  busyLabel.value = decision === "confirm"
    ? "正在写入草稿，并自动观测最新状态…"
    : "已取消该操作，代理正在重新规划…";
  errorMessage.value = "";
  scrollToBottom();

  let previewEmitted = false;
  try {
    await consumeAgentStream(
      "/api/agent/revision/session/respond",
      {
        session_id: sessionId.value,
        call_id: card.call_id,
        decision,
        edited_proposal: decision === "confirm" ? card.proposal : null,
        continue_loop: true,
      },
      (ev) => {
        applyStreamEvent(ev, {
          onPreview(preview) {
            if (!previewEmitted) {
              previewEmitted = true;
              emit("executed", preview);
            }
          },
        });
      },
    );
    editingIds.value.delete(card.id);
  } catch (err) {
    if (err?.name === "AbortError") {
      timeline.value = timeline.value.map((x) => (x.streaming || x.running ? { ...x, streaming: false, running: false } : x));
      errorMessage.value = "已停止后续流式观测";
    } else {
      errorMessage.value = err?.message || "确认操作执行失败";
    }
  } finally {
    activeAbortController = null;
    busy.value = false;
    loadSessions();
  }
}

function commitDraft() {
  const lastUser = [...timeline.value].reverse().find((x) => x.type === "user")?.text || "数据修正";
  const summary = `ScribeAgent 校订提交：${lastUser.slice(0, 32)}`;
  emit("commit", summary);
}

function onHistoryToggle(event) {
  if (event.target?.open) emit("history");
}

watch(
  () => props.goalSeed?.stamp,
  () => {
    const seed = props.goalSeed;
    if (!seed) return;
    if (seed.clear) {
      if (!seed.source || seededContext.value?.source === seed.source) {
        clearSeededContext();
      }
      return;
    }
    if (!seed.prompt) return;
    attachEntity.value = true;
    showSeedContext.value = false;
    seededContext.value = {
      source: seed.source || "checker",
      viewMode: seed.viewMode || props.viewMode,
      viewSnapshot: seed.viewSnapshot || "",
      kind: seed.kind || "issue",
      entityId: seed.entityId ?? null,
      entityTitle: seed.entityTitle || "",
      relatedEntityIds: Array.isArray(seed.relatedEntityIds)
        ? seed.relatedEntityIds.map(Number).filter(Number.isSafeInteger)
        : [],
      year: seed.year ?? null,
      issueId: seed.issueId || "",
      issueBadge: seed.issueBadge || "",
      defaultMessage: seed.defaultMessage || "",
      prompt: seed.prompt,
      seededAt: Date.now(),
    };
    if (seed.autoFocus !== false) {
      nextTick(() => {
        composerInputRef.value?.focus({ preventScroll: true });
      });
    }
  },
  { immediate: true },
);

watch(() => props.entity?.id, (nextId, prevId) => {
  attachEntity.value = true;
  if (nextId != null && prevId != null && String(nextId) !== String(prevId)) {
    const seed = seededContext.value;
    if (!seed) return;
    if (Date.now() - (seed.seededAt || 0) < 150) return;
    const nextNum = Number(nextId);
    const sameSeedEntity = seed.entityId != null && String(seed.entityId) === String(nextId);
    const inRelated = Array.isArray(seed.relatedEntityIds) && seed.relatedEntityIds.includes(nextNum);
    if (!sameSeedEntity && !inRelated) {
      seededContext.value = null;
      showSeedContext.value = false;
    }
  }
});

onMounted(async () => {
  await Promise.all([loadTools(), loadMemories(), loadSessions()]);
  try {
    const savedId = localStorage.getItem(SESSION_STORAGE_KEY);
    if (savedId) await openSavedSession(savedId);
  } catch {
    /* ignore */
  }
});

onBeforeUnmount(() => {
  resetClearConfirm();
});
</script>

<style scoped>
.prov-agent-shell {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  height: 100%;
  font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, "Songti SC", serif;
  font-size: 13px;
  color: #351704;
  background: transparent;
}

.prov-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 0 12px;
  padding: 10px 0 8px;
  border-bottom: 1px solid rgb(145 128 105 / 35%);
  background: transparent;
}

.prov-title-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 auto;
  min-width: 0;
}

.prov-model-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.prov-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: #786657;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.prov-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: #918069;
}

.prov-status.is-ready .prov-dot {
  background: #59704b;
}

.prov-status.is-warn {
  color: #a0432e;
}

.prov-status.is-warn .prov-dot {
  background: #a0432e;
}

.prov-header-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: none;
}

.hairline-btn {
  font: inherit;
  font-size: 12px;
  line-height: 1.4;
  color: #563905;
  background: transparent;
  border: 1px solid #b7aa91;
  border-radius: 0;
  padding: 2px 8px;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.hairline-btn:hover:not(:disabled),
.hairline-btn.active {
  background: #eae4d8;
  border-color: #896137;
}

.hairline-btn.is-danger-confirm {
  color: #8f2c1e;
  border-color: #a0432e;
  background: rgb(160 67 46 / 10%);
}

.hairline-btn.is-danger-confirm:hover:not(:disabled) {
  background: rgb(160 67 46 / 16%);
  border-color: #8f2c1e;
}

.prov-tools-drawer {
  flex: none;
  margin: 0 12px;
  padding: 8px 0;
  border-bottom: 1px solid rgb(145 128 105 / 35%);
  background: rgb(234 228 216 / 28%);
  font-size: 11.5px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 175px;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: #cdbda8 transparent;
}

.tools-heading {
  font-size: 11px;
  color: #786657;
  margin: 0 8px 3px;
}

.tools-heading-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 0 8px 3px;
}

.tools-heading-row .tools-heading {
  margin: 0;
}

.prov-tools-drawer ul {
  margin: 0 8px;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.prov-tools-drawer li {
  display: flex;
  align-items: baseline;
  gap: 6px;
  line-height: 1.45;
  color: #563905;
}

.prov-tools-drawer code {
  font-family: ui-monospace, "SFMono-Regular", Menlo, monospace;
  font-size: 10.5px;
  padding: 0 4px;
  background: rgb(145 128 105 / 14%);
  color: #4a3519;
  flex: none;
}

.prov-alert.is-error {
  flex: none;
  margin: 8px 12px 0;
  padding: 7px 9px;
  border-left: 2.5px solid #a0432e;
  border-top: 1px solid rgb(160 67 46 / 28%);
  border-right: 1px solid rgb(160 67 46 / 28%);
  border-bottom: 1px solid rgb(160 67 46 / 28%);
  background: rgb(160 67 46 / 7%);
  color: #8f2c1e;
  font-size: 12px;
  line-height: 1.5;
}

.prov-stream {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  scrollbar-width: thin;
  scrollbar-color: #cdbda8 transparent;
}

.prov-welcome {
  padding: 12px 12px 14px;
  border-top: 1px solid #b7aa91;
  border-bottom: 1px solid #b7aa91;
  background: rgb(255 252 246 / 46%);
}

.welcome-title {
  font-size: 14.5px;
  color: #563905;
  margin-bottom: 6px;
  letter-spacing: 0.03em;
}

.welcome-desc {
  margin: 0 0 11px;
  font-size: 12.5px;
  line-height: 1.7;
  color: #6c5947;
}

.welcome-presets {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.preset-chip {
  font: inherit;
  text-align: left;
  border: 1px solid rgb(145 128 105 / 45%);
  border-left: 2px solid #896137;
  background: rgb(255 252 246 / 65%);
  color: #563905;
  font-size: 12.5px;
  line-height: 1.45;
  padding: 6px 10px;
  border-radius: 0;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.preset-chip:hover:not(:disabled) {
  background: #eae4d8;
  border-color: #896137;
}

.chat-row {
  display: flex;
  flex-direction: column;
}

.chat-row.is-user {
  align-items: flex-end;
}

.user-bubble {
  max-width: 92%;
  padding: 8px 11px;
  border: 1px solid rgb(137 97 55 / 38%);
  border-right: 2.5px solid #563905;
  background: rgb(86 57 5 / 7%);
  color: #351704;
  line-height: 1.6;
  font-size: 13px;
}

.bubble-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-bottom: 5px;
}

.ctx-tag {
  font-size: 11px;
  padding: 0 5px;
  border: 1px solid rgb(137 97 55 / 35%);
  background: rgb(255 252 246 / 65%);
  color: #786657;
}

.bubble-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.read-pill {
  font: inherit;
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  text-align: left;
  padding: 5px 8px;
  border: 1px solid rgb(145 128 105 / 38%);
  border-left: 2px solid #5d737e;
  border-radius: 0;
  background: rgb(255 252 246 / 54%);
  color: #4b5d67;
  font-size: 12px;
  line-height: 1.4;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.read-pill:hover {
  background: #eae4d8;
}

.read-pill.is-fail {
  border-left-color: #a0432e;
  color: #8f2c1e;
}

.ancient-access-card {
  padding: 8px 10px;
  border: 1px solid rgb(145 128 105 / 38%);
  border-left: 2px solid #896137;
  background: rgb(255 252 246 / 65%);
  font-size: 12px;
  line-height: 1.55;
}

.ancient-access-card p {
  margin: 4px 0;
  overflow-wrap: anywhere;
}

.ancient-access-card .muted {
  display: block;
}

.ancient-access-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 6px;
}

.tool-svg {
  flex: none;
  opacity: 0.85;
}

.read-label {
  color: #351704;
  flex: none;
}

.read-summary {
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #786657;
  font-size: 11.5px;
}

.read-caret {
  flex: none;
  color: #918069;
}

.read-inspector {
  margin-top: -1px;
  padding: 8px 10px;
  border: 1px solid rgb(145 128 105 / 38%);
  border-left: 2px solid #5d737e;
  background: rgb(234 228 216 / 32%);
  font-size: 11.5px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.inspector-title {
  font-size: 11px;
  color: #786657;
  margin-bottom: 3px;
}

.inspector-block pre {
  margin: 0;
  padding: 6px 7px;
  border: 1px solid rgb(145 128 105 / 26%);
  background: rgb(255 252 246 / 70%);
  font-family: ui-monospace, "SFMono-Regular", Menlo, monospace;
  font-size: 10.5px;
  line-height: 1.5;
  color: #402b1d;
  overflow-x: auto;
  max-height: 150px;
  white-space: pre-wrap;
  word-break: break-word;
}

.inspector-block blockquote,
.write-citation blockquote {
  margin: 4px 0 0;
  padding: 5px 8px;
  border-left: 2px solid #b7aa91;
  background: rgb(234 228 216 / 38%);
  font-size: 12px;
  color: #563905;
  line-height: 1.6;
}

.assistant-bubble {
  padding: 8px 10px;
  border-left: 2px solid #b7aa91;
  background: rgb(255 252 246 / 52%);
  color: #351704;
  font-size: 13px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}

.md-prose :deep(p) {
  margin: 0 0 6px;
}

.md-prose :deep(p:last-child),
.md-prose :deep(ul:last-child),
.md-prose :deep(.md-table-wrap:last-child) {
  margin-bottom: 0;
}

.md-prose :deep(h3),
.md-prose :deep(h4),
.md-prose :deep(h5),
.md-prose :deep(h6) {
  margin: 8px 0 4px;
  font-weight: 600;
  font-size: 13px;
  color: #563905;
  line-height: 1.45;
  border-bottom: 1px dotted rgb(145 128 105 / 35%);
  padding-bottom: 2px;
}

.md-prose :deep(h3:first-child),
.md-prose :deep(h4:first-child) {
  margin-top: 0;
}

.md-prose :deep(ul) {
  margin: 0 0 6px;
  padding-left: 16px;
}

.md-prose :deep(li) {
  margin: 2px 0;
}

.md-prose :deep(strong) {
  font-weight: 600;
  color: #351704;
}

.md-prose :deep(code) {
  font-family: ui-monospace, "SFMono-Regular", Menlo, monospace;
  font-size: 11px;
  padding: 0 3px;
  background: rgb(145 128 105 / 14%);
  color: #4a3519;
}

.md-prose :deep(.md-table-wrap) {
  overflow-x: auto;
  margin: 6px 0;
}

.md-prose :deep(table) {
  width: 100%;
  border-collapse: collapse;
  font-size: 11.5px;
  line-height: 1.45;
}

.md-prose :deep(th),
.md-prose :deep(td) {
  padding: 3px 5px;
  border: 1px solid rgb(145 128 105 / 35%);
  text-align: left;
  vertical-align: top;
}

.md-prose :deep(th) {
  background: rgb(234 228 216 / 45%);
  color: #563905;
  font-weight: 600;
}

.write-card {
  border: 1px solid #b7aa91;
  border-left: 3px solid #896137;
  background: rgb(255 252 246 / 78%);
  padding: 10px 11px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.write-card.st-executed {
  border-left-color: #59704b;
  background: rgb(246 249 242 / 78%);
}

.write-card.st-cancelled {
  border-left-color: #b7aa91;
  background: rgb(234 228 216 / 45%);
  opacity: 0.72;
}

.write-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-bottom: 5px;
  border-bottom: 1px dotted rgb(145 128 105 / 42%);
}

.write-card-title {
  display: flex;
  align-items: center;
  gap: 5px;
  color: #563905;
  font-size: 13px;
}

.write-card-title strong {
  font-weight: 600;
}

.write-card-badges {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.status-pill {
  font-size: 11px;
  padding: 1px 6px;
  border: 1px solid transparent;
}

.status-pill.is-pending {
  color: #896137;
  border-color: rgb(137 97 55 / 45%);
  background: rgb(234 228 216 / 45%);
}

.status-pill.is-exec {
  color: #445b38;
  border-color: rgb(89 112 75 / 48%);
  background: rgb(89 112 75 / 12%);
}

.status-pill.is-cancel {
  color: #786657;
  border-color: rgb(145 128 105 / 40%);
  background: transparent;
}

.edited-pill {
  font-size: 10.5px;
  padding: 1px 5px;
  border: 1px solid rgb(137 97 55 / 45%);
  color: #896137;
  background: rgb(255 252 246 / 80%);
}

.write-target-line {
  font-size: 13px;
  color: #351704;
  line-height: 1.5;
}

.write-diff {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  background: rgb(234 228 216 / 32%);
  border: 1px solid rgb(145 128 105 / 30%);
  font-size: 12px;
}

.write-diff.is-nested {
  margin-top: 4px;
  padding: 4px 7px;
  background: rgb(255 252 246 / 65%);
}

.atomic-ops-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.atomic-op-item,
.atomic-edit-step {
  padding: 6px 8px;
  background: rgb(234 228 216 / 30%);
  border: 1px solid rgb(145 128 105 / 32%);
}

.atomic-op-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  font-size: 12px;
  line-height: 1.45;
}

.atomic-step-num {
  font-family: ui-monospace, "SFMono-Regular", Menlo, monospace;
  font-size: 10.5px;
  color: #786657;
}

.atomic-verb {
  font-family: ui-monospace, "SFMono-Regular", Menlo, monospace;
  font-size: 11px;
  font-weight: 600;
  padding: 0 5px;
  border: 1px solid rgb(137 97 55 / 40%);
  background: rgb(255 252 246 / 85%);
  color: #563905;
}

.atomic-verb.act-insert {
  color: #3f5e36;
  border-color: rgb(63 94 54 / 45%);
}

.atomic-verb.act-delete {
  color: #a0432e;
  border-color: rgb(160 67 46 / 45%);
}

.atomic-id {
  font-family: ui-monospace, "SFMono-Regular", Menlo, monospace;
  font-size: 11px;
  color: #6b533b;
  background: rgb(234 228 216 / 55%);
  padding: 0 4px;
}

.atomic-summary {
  color: #351704;
}

.status-pill.is-adj {
  color: #355860;
  border-color: rgb(62 110 120 / 48%);
  background: rgb(62 110 120 / 12%);
}

.status-pill.is-uneditable {
  color: #8b4b1e;
  border-color: rgb(168 96 40 / 45%);
  background: rgb(247 232 214 / 72%);
  font-weight: 600;
}

.write-card.is-adjudication {
  border-color: #93adb3;
  border-left: 3px solid #3e6e78;
  background: rgb(247 251 251 / 88%);
}

.write-card.is-adjudication.st-executed {
  border-left-color: #3e6e78;
  background: rgb(242 248 249 / 86%);
}

.write-card-title .is-adj-icon {
  color: #3e6e78;
}

.adjudication-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 7px 9px;
  background: rgb(62 110 120 / 7%);
  border: 1px solid rgb(62 110 120 / 28%);
  font-size: 12px;
}

.adj-outcome-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.adj-outcome-badge {
  font-size: 11.5px;
  font-weight: 600;
  padding: 2px 7px;
  color: #24474e;
  background: rgb(62 110 120 / 16%);
  border: 1px solid rgb(62 110 120 / 42%);
}

.adjudication-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  color: #351704;
}

.adj-status-tag {
  font-size: 11px;
  font-weight: 600;
  padding: 0 6px;
  color: #2f545c;
  background: rgb(62 110 120 / 15%);
  border: 1px solid rgb(62 110 120 / 35%);
}

.adj-sources {
  color: #4d3826;
  line-height: 1.5;
}

.adj-sources ul {
  margin: 3px 0 0;
  padding-left: 16px;
}

.preflight-box {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  font-size: 11.5px;
  line-height: 1.45;
  color: #2f4d39;
  background: rgb(89 112 75 / 10%);
  border: 1px solid rgb(89 112 75 / 36%);
}

.preflight-box.is-warn {
  color: #6b3f12;
  background: rgb(246 232 204 / 68%);
  border-color: rgb(168 106 42 / 45%);
}

.preflight-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.preflight-delta {
  font-family: ui-monospace, "SFMono-Regular", Menlo, monospace;
  font-size: 11px;
  opacity: 0.9;
}

.preflight-resolved {
  color: #3f5e36;
}

.preflight-list {
  margin: 2px 0 0;
  padding-left: 16px;
}

.cascade-box {
  margin-top: 4px;
  padding: 5px 7px;
  background: rgb(168 96 40 / 8%);
  border: 1px dashed rgb(168 96 40 / 38%);
  font-size: 11.5px;
  color: #5c3214;
}

.cascade-title {
  font-weight: 600;
}

.cascade-type {
  margin: 0 4px;
  color: #786657;
}

.cascade-box ul {
  margin: 2px 0 0;
  padding-left: 16px;
}

.preflight-topo {
  margin-top: 3px;
  border-top: 1px dotted rgb(89 112 75 / 32%);
  padding-top: 4px;
}

.preflight-topo summary {
  cursor: pointer;
  font-weight: 600;
  color: #355860;
}

.preflight-topo ul {
  margin: 4px 0 0;
  padding-left: 16px;
  line-height: 1.5;
}

.diff-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  align-items: baseline;
  line-height: 1.5;
}

.diff-key {
  font-family: ui-monospace, "SFMono-Regular", Menlo, monospace;
  font-size: 11px;
  color: #786657;
}

.diff-before {
  color: #a0432e;
  text-decoration: line-through;
}

.diff-arrow {
  color: #918069;
}

.diff-after {
  color: #3f5e36;
  font-weight: 600;
}

.write-editor {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 8px 9px;
  background: rgb(234 228 216 / 28%);
  border: 1px dashed #896137;
}

.editor-field {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.editor-field label {
  font-size: 11px;
  color: #786657;
}

.editor-field input,
.editor-field select,
.editor-field textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 4px 7px;
  border: 1px solid #b7aa91;
  border-radius: 0;
  background: rgb(255 252 246 / 90%);
  color: #351704;
  font: inherit;
  font-size: 12px;
}

.editor-field input:focus,
.editor-field select:focus,
.editor-field textarea:focus {
  outline: none;
  border-color: #563905;
}

.write-reason {
  font-size: 12.5px;
  line-height: 1.6;
  color: #4d3826;
}

.write-reason strong {
  font-weight: 600;
  color: #563905;
}

.write-citation {
  font-size: 11.5px;
  color: #786657;
}

.write-card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
  padding-top: 6px;
  border-top: 1px dotted rgb(145 128 105 / 35%);
}

.btn-confirm {
  font: inherit;
  background: #563905;
  color: #f9f5ec;
  border: 1px solid #563905;
  border-radius: 0;
  padding: 3px 11px;
  font-size: 12px;
  cursor: pointer;
}

.btn-confirm:hover:not(:disabled) {
  background: #3e2704;
}

.btn-edit {
  font: inherit;
  background: transparent;
  color: #563905;
  border: 1px solid #896137;
  border-radius: 0;
  padding: 3px 9px;
  font-size: 12px;
  cursor: pointer;
}

.btn-edit:hover:not(:disabled) {
  background: #eae4d8;
}

.btn-cancel {
  font: inherit;
  background: transparent;
  color: #a0432e;
  border: 1px solid rgb(160 67 46 / 45%);
  border-radius: 0;
  padding: 3px 9px;
  font-size: 12px;
  cursor: pointer;
}

.btn-cancel:hover:not(:disabled) {
  background: rgb(160 67 46 / 8%);
}

.lock-hint {
  font-size: 11.5px;
  color: #a0432e;
}

.prov-thinking {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-left: 2px solid #896137;
  background: rgb(234 228 216 / 45%);
  color: #563905;
  font-size: 12px;
}

.pulse-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: #896137;
  animation: provPulse 1.1s infinite ease-in-out;
}

.pulse-dot.is-inline {
  width: 5px;
  height: 5px;
  margin: 0 3px;
}

.read-pill.is-running {
  opacity: 0.86;
  cursor: default;
}

.stream-caret {
  display: inline-block;
  width: 6px;
  height: 13px;
  margin-left: 3px;
  vertical-align: text-bottom;
  background: #896137;
  animation: provPulse 0.85s infinite ease-in-out;
}

@keyframes provPulse {
  0%, 100% { opacity: 0.3; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1.15); }
}

.prov-footer {
  flex: none;
  margin: 0 12px;
  padding: 8px 0 10px;
  border-top: 1px solid rgb(145 128 105 / 38%);
  background: transparent;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.draft-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 8px;
  background: rgb(234 228 216 / 65%);
  border: 1px solid #b7aa91;
  border-left: 2.5px solid #a0432e;
  font-size: 12px;
  color: #351704;
}

.draft-strip-btns {
  display: flex;
  gap: 4px;
  flex: none;
}

.btn-commit {
  font: inherit;
  background: #9c3a2b;
  color: #fbf8f2;
  border: 1px solid #9c3a2b;
  border-radius: 0;
  padding: 2px 9px;
  font-size: 12px;
  cursor: pointer;
}

.btn-commit:hover:not(:disabled) {
  background: #7f2d21;
}

.composer-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}

.composer-ancient-choice {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  white-space: nowrap;
  font-size: 11.5px;
  color: #563905;
}

.composer-ancient-choice input {
  margin: 0;
  accent-color: #896137;
}

.attached-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  padding: 2px 7px;
  border: 1px solid #b7aa91;
  background: rgb(255 252 246 / 68%);
  color: #563905;
}

.attached-chip.is-issue {
  border-color: rgb(160 67 46 / 45%);
  border-left: 2px solid #a0432e;
  color: #8f2c1e;
  background: rgb(160 67 46 / 6%);
}

.attached-chip.is-issue.is-timeline-seed {
  border-color: rgb(47 93 124 / 45%);
  border-left: 2px solid #2f5d7c;
  color: #2f5d7c;
  background: rgb(47 93 124 / 6%);
}

.seed-context-preview.is-timeline-seed {
  border-color: rgb(47 93 124 / 32%);
  border-left: 2px solid #2f5d7c;
}

.chip-verify {
  font: inherit;
  font-size: 11px;
  line-height: 1.2;
  padding: 1px 6px;
  border: 1px solid currentcolor;
  border-radius: 2px;
  background: rgb(255 252 246 / 85%);
  color: inherit;
  cursor: pointer;
}

.chip-verify:hover:not(:disabled) {
  background: rgb(255 252 246 / 100%);
  text-decoration: underline;
}

.chip-verify:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.chip-toggle {
  font: inherit;
  border: none;
  background: none;
  color: inherit;
  padding: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}

.chip-caret {
  font-size: 10px;
  opacity: 0.75;
}

.seed-context-preview {
  padding: 6px 8px;
  border: 1px solid rgb(160 67 46 / 32%);
  border-left: 2px solid #a0432e;
  background: rgb(255 252 246 / 75%);
  max-height: 120px;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: #cdbda8 transparent;
}

.seed-context-preview pre {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font: inherit;
  font-size: 11.5px;
  line-height: 1.5;
  color: #563905;
}

.chip-label {
  color: #918069;
  font-size: 11px;
}

.chip-x {
  font: inherit;
  border: none;
  background: none;
  color: #918069;
  cursor: pointer;
  padding: 0 2px;
  line-height: 1;
}

.chip-x:hover {
  color: #351704;
}

.composer-row {
  display: flex;
  gap: 6px;
  align-items: stretch;
}

.composer-input {
  flex: 1 1 auto;
  min-width: 0;
  resize: none;
  padding: 6px 8px;
  border: 1px solid #b7aa91;
  border-radius: 0;
  background: rgb(255 252 246 / 82%);
  color: #351704;
  font: inherit;
  font-size: 12.5px;
  line-height: 1.5;
}

.composer-input::placeholder {
  color: #9b8c79;
}

.composer-input:focus {
  outline: none;
  border-color: #563905;
  background: rgb(255 253 249 / 96%);
}

.btn-send {
  flex: none;
  font: inherit;
  background: #563905;
  color: #f9f5ec;
  border: 1px solid #563905;
  border-radius: 0;
  padding: 0 13px;
  font-size: 12.5px;
  letter-spacing: 0.06em;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.btn-send:hover:not(:disabled) {
  background: #3e2704;
}

.btn-stop {
  flex: none;
  font: inherit;
  background: #9c3a2b;
  color: #f9f5ec;
  border: 1px solid #9c3a2b;
  border-radius: 0;
  padding: 0 13px;
  font-size: 12.5px;
  letter-spacing: 0.06em;
  cursor: pointer;
}

.btn-stop:hover {
  background: #7f2d21;
}

.drawer-pad {
  margin: 0 8px;
}

.session-list,
.memory-list {
  margin: 0 8px;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.session-row,
.memory-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 6px;
  border: 1px solid rgb(145 128 105 / 32%);
  background: rgb(255 252 246 / 65%);
}

.session-row.is-current {
  border-left: 2.5px solid #563905;
  background: rgb(234 228 216 / 65%);
}

.session-pick {
  font: inherit;
  flex: 1 1 auto;
  min-width: 0;
  border: none;
  background: none;
  text-align: left;
  padding: 0;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 1px;
  color: #351704;
}

.session-title {
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-meta {
  font-size: 10.5px;
  color: #918069;
}

.memory-add-row {
  display: flex;
  gap: 5px;
  margin: 0 8px 4px;
}

.memory-input {
  flex: 1 1 auto;
  min-width: 0;
  font: inherit;
  font-size: 11.5px;
  padding: 3px 6px;
  border: 1px solid #b7aa91;
  background: rgb(255 252 246 / 90%);
  color: #351704;
}

.memory-input:focus {
  outline: none;
  border-color: #563905;
}

.memory-row.is-off {
  opacity: 0.55;
}

.memory-check {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  flex: 1 1 auto;
  font-size: 11.5px;
  line-height: 1.45;
  color: #351704;
  cursor: pointer;
}

.memory-check input {
  margin-top: 2px;
  accent-color: #563905;
}

button:disabled {
  opacity: 0.45;
  cursor: default;
}

.history-drawer {
  font-size: 12px;
  color: #786657;
}

.history-drawer summary {
  cursor: pointer;
  color: #786657;
}

.history-drawer summary:hover {
  color: #563905;
}

.history-list {
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 140px;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: #cdbda8 transparent;
}

.history-item {
  padding: 6px 8px;
  background: rgb(255 252 246 / 60%);
  border: 1px solid rgb(145 128 105 / 32%);
}

.history-title {
  font-size: 12px;
  color: #351704;
  line-height: 1.45;
}

.history-meta {
  display: flex;
  justify-content: space-between;
  margin-top: 3px;
  font-size: 11px;
  color: #918069;
}

.link-btn {
  font: inherit;
  border: none;
  background: none;
  color: #896137;
  font-size: 11.5px;
  cursor: pointer;
  padding: 0;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.link-btn:hover:not(:disabled) {
  color: #563905;
}

.muted {
  color: #918069;
  font-size: 11.5px;
}

.empty-hint {
  margin: 5px 0 0;
}
</style>
