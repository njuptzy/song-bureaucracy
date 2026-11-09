<template>
  <div ref="host" class="coarse-timeline" @keydown.esc="closeOverlays">
    <div class="timeline-stage" :class="{'is-resizing':resizing}" :style="stageStyle">
      <header class="timeline-header">
        <div class="project-title"><span class="project-name">中国古代职官体系</span><span class="project-dash">-</span><span class="project-dynasty">宋朝</span><svg class="dynasty-arrows" viewBox="659.5 74.4 22.4 9" aria-hidden="true"><path opacity=".3" d="M659.98,79.27l6.38,3.79c.3.18.68-.04.68-.38v-7.58c0-.35-.38-.56-.68-.38l-6.38,3.79c-.29.17-.29.6,0,.77Z"/><path d="M681.41,78.5l-6.38-3.79c-.3-.18-.68.04-.68.38v7.58c0,.35.38.56.68.38l6.38-3.79c.29-.17.29-.6,0-.77Z"/></svg></div>
        <svg class="header-year" viewBox="0 0 1721.7 64" aria-label="当前时间"><text x="50%" y="32" text-anchor="middle" dominant-baseline="central">{{ headerYearLabel }}</text></svg>
        <nav class="view-controls" aria-label="视图切换">
          <button class="active">演变视图</button><button :title="'在' + hierarchyJumpYear + '年层级图中定位「' + hierarchyJumpTarget.title + '」'" @click="navigate('hierarchy')">返回层级</button><button @click="navigate('composition')">编制视图</button>
          <button class="undo-control" :disabled="!globalUndoAvailable" aria-label="撤回" @click="$emit('global-undo')">↶</button><span class="control-divider"></span>
          <div class="revision-controls"><button :class="{ active: editMode }" @click="$emit('toggle-edit')"><span class="revision-seal">校</span>{{ editMode ? '退出修改' : '进入修改' }}</button><button @click="$emit('toggle-drawer','workspace')">修改工作区</button><button @click="$emit('toggle-drawer','history')">提交历史</button></div>
        </nav>
      </header>
      <div class="focus-control">
        <button class="focus-button" :aria-expanded="searchOpen" @click="searchOpen=!searchOpen">{{ model.focus?.title || '选择机构' }}演变 </button>

        <section v-if="searchOpen" class="entity-picker"><input v-model="search" autofocus aria-label="检索机构或官职" placeholder="输入机构或官职名称" /><div class="entity-options"><button v-for="entity in matchingEntities" :key="entity.id" @click="chooseEntity(entity.id)">{{ entity.title }}<small>{{ entity.type }} · {{ entity.id }}</small></button><p v-if="!matchingEntities.length">没有匹配对象</p></div></section>
      </div>
      <div class="top-axis"><svg :viewBox="`0 0 ${G.plotWidth} 28`">
        <g v-for="year in fineTicks" :key="`tick-${year}`" :transform="`translate(${(year-timelineWindow[0])/(timelineWindow[1]-timelineWindow[0])*G.domainWidth},0)`"><line :y1="year%axisTicks.majorStep===0?13.81:16.25" y2="22"/></g>
        <g v-for="year in ticks" :key="year" :transform="`translate(${x(year)},0)`"><text  y="10" text-anchor="middle">{{ year }}年</text></g>
        <!-- Match the original bottom axis rules, including the extensions beyond the first/last ticks. -->
        <line class="axis-domain-rule" y1="22" y2="22" :x1="191.96-G.plotLeft" :x2="G.plotWidth-8.45" />
        <g v-if="selectionVisible && selectedTimeRange" class="selected-range"><rect :x="x(selectedTimeRange[0])" y="13" :width="x(selectedTimeRange[1])-x(selectedTimeRange[0])" height="15" fill="#918069" fill-opacity=".15"/><line v-for="year in selectedTimeRange" :key="year" :x1="x(year)" :x2="x(year)" y1="13" y2="28"/></g>
        <g v-else-if="selectionVisible" class="selected-year" :transform="`translate(${x(currentYear)},0)`"><line y1="13" y2="28"/></g>
      </svg></div>
      <div class="scope-heading">{{ model.focus ? `${model.focus.type} · 单体及直接关联` : '当前对象已从数据中移除，可选择其他对象或撤回草稿' }}</div>
      <div class="lanes" :class="{'without-undated':!visibility.undated,'has-record-selection':focusActive}">

        <section v-for="(lane,laneIndex) in renderedLanes" :key="lane.id" class="lane" :data-lane="lane.id" :style="{'--lane-height':`${laneHeights[laneIndex]}px`}">
          <header class="lane-header"><h2>{{ laneTitles[lane.id] }}</h2><div class="legend"><span v-for="item in legends[lane.id]" :key="item[1]" :class="{'legend-doubt':item[0]==='doubt'}"><span class="legend-symbol" :style="{width:`${legendWidths[item[0]]||23.808}px`}"><span v-if="item[0]==='quota'" class="quota-legend"><i></i><i></i></span><TimelineGlyph v-else :name="item[0]" :size="personGlyphs.includes(item[0])?18:23.808" /></span>{{ item[1] }}</span></div>
            <div v-if="lane.id!=='evolution'" class="lane-tools"><span class="lane-count">{{ lane.rows.length }} 行 · ↓</span><button :class="{ active: filters[lane.id] }" :aria-expanded="filterMenu===lane.id" @click="filterMenu=filterMenu===lane.id?'':lane.id;sortMenu=''">筛选 ▾</button><button :class="{ active: !!sorts[lane.id] }" :aria-expanded="sortMenu===lane.id" @click="sortMenu=sortMenu===lane.id?'':lane.id;filterMenu=''">排序 ▾</button>
              <div v-if="filterMenu===lane.id" class="filter-popover"><header>筛选范围<button aria-label="关闭筛选" @click="filterMenu=''">×</button></header><button :class="{chosen:!filters[lane.id]}" @click="filters[lane.id]='';filterMenu=''">{{ !filters[lane.id]?'●':'○' }} 全部记录</button><button :class="{chosen:filters[lane.id]==='undated'}" @click="filters[lane.id]='undated';visibility.undated=true;filterMenu=''">{{ filters[lane.id]==='undated'?'●':'○' }} 仅看时间未定</button><button :class="{chosen:filters[lane.id]==='existing'}" @click="filters[lane.id]='existing';filterMenu=''">{{ filters[lane.id]==='existing'?'●':'○' }} 选中年份存在 · {{ currentYear }} 年</button></div>
              <div v-if="sortMenu===lane.id" class="filter-popover sort-popover"><header>排序方式<button aria-label="关闭排序" @click="sortMenu=''">×</button></header><button v-for="option in sortOptions" :key="option[0]" :class="{chosen:(sorts[lane.id]||'default')===option[0]}" @click="sorts[lane.id]=option[0];sortMenu=''">{{ (sorts[lane.id]||'default')===option[0]?'●':'○' }} {{ option[1] }}</button></div>
            </div>
            <div v-if="visibility.undated" class="lane-undated-header"><span>时间未定</span><span>{{ lane.records.filter(r=>r.date.start==null).length }} 条记录</span></div>
          </header>
          <div class="lane-scroll" :ref="el => laneScrolls[lane.id]=el">
            <EvolutionAxisBand v-if="lane.id==='evolution' && lane.rows.length" :row="lane.rows[0]" :institution="model.focus?.type==='机构'" :width="G.plotWidth" :window="timelineWindow" :x="x" :selected-key="selectedKey" @select="selectRecord" @show-row="showRow" />
            <div v-if="!lane.rows.length" class="lane-empty">{{ filters[lane.id]==='existing' ? `没有可确认在 ${currentYear} 年存在的实体` : filters[lane.id]==='undated' ? '没有时间未定的记录' : '暂无可按明确类型归入本层的记录' }}</div>
            <div v-for="row in lane.rows" :key="row.key" class="lane-row" :style="{height: `${row.height}px`,'--row-baseline':`${row.baseline}px`}" :class="{ 'row-selected': row.records.some(r=>r.key===selectedKey) }">
              <div class="row-name" :class="{'with-personnel':lane.id==='staff'||index.entities.get(String(row.entityId))?.type==='机构'}"><button @click="showRow(row)" :title="row.label"><InstitutionIdentityGlyph v-if="index.entities.get(String(row.entityId))?.type==='机构'"/><span v-if="lane.id==='staff'" class="row-personnel"><TimelineGlyph v-for="kind in [...new Set(row.records.map(r=>r.personnel).filter(Boolean))]" :key="kind" :name="kind" :size="18" /></span><span>{{ row.label }}<small v-if="lane.id==='affiliation'" class="relation-direction">{{ row.records[0]?.source?.id===model.focus?.id ? '下属' : '上级' }}</small></span></button></div>
              <div class="dated-plot" :style="{height:`${row.height}px`}">
                <svg class="row-lines" :viewBox="`0 0 ${G.plotWidth} ${row.height}`"><line v-show="lane.id!=='evolution'" class="row-guide" :x2="G.plotWidth" :y1="row.baseline" :y2="row.baseline" />
                  <line v-for="segment in row.segments" :key="segment.key" v-show="lane.id!=='evolution'" class="duration-segment" :class="{selected:segment.recordKey===selectedKey || segment.endRecordKey===selectedKey,covered:isCovered(segment.recordKey)||isCovered(segment.endRecordKey),edited:segment.record?.edited||segment.endRecord?.edited}" :x1="x(Math.max(timelineWindow[0],segment.start))" :x2="x(Math.min(timelineWindow[1],segment.end))" :y1="row.intervalBaseline" :y2="row.intervalBaseline" @click="selectRecord(row.records.find(r=>r.key===segment.recordKey))"><title>{{ segment.start }}—{{ segment.end }}年 · {{ segment.basis }}</title></line>
                  <circle v-for="mark in row.marks.filter(m=>m.calloutX!=null && m.showAnchor && !row.endpoints.some(e=>e.end===m.record.date.start) && !(m.record.raw.lifecycle_effect==='activate' && row.segments.some(s=>s.start===m.record.date.start)))" :key="`anchor-${mark.record.key}`" v-show="lane.id!=='evolution'" class="callout-anchor" :class="{'duty-anchor':lane.id==='duty'}" :cx="mark.x" :cy="row.baseline" r="1.5" />
                  <g v-for="mark in row.marks" :key="mark.record.key" class="record-leader-group" :class="{selected:mark.record.key===selectedKey,covered:isCovered(mark.record.key),edited:mark.record.edited}"><path v-if="mark.record.date.start !== mark.record.date.end" class="date-span" fill="none" :d="`M ${x(Math.max(timelineWindow[0],mark.record.date.start))} ${mark.y+4} V ${mark.y} H ${x(Math.min(timelineWindow[1],mark.record.date.end))} V ${mark.y+4}`" /><path v-if="mark.leaderPath" class="label-leader" fill="none" :d="mark.leaderPath" /></g>
                </svg>
                <button v-for="endpoint in row.endpoints" :key="endpoint.key" v-show="lane.id!=='evolution'" class="record-mark segment-endpoint" :class="{selected:endpoint.recordKey===selectedKey,covered:isCovered(endpoint.recordKey),edited:endpoint.record?.edited}" :style="{left:`${x(endpoint.end)}px`,top:`${row.baseline}px`}" :title="`${endpoint.end}年 · ${endpoint.basis}`" :aria-label="`${endpoint.end}年 · ${endpoint.basis}`" @click="selectRecord(row.records.find(r=>r.key===endpoint.recordKey))"><TimelineGlyph :name="endpoint.glyph" :size="23.808" /></button>
                <template v-for="mark in row.marks" :key="mark.record.key">
                  <button v-if="lane.id!=='evolution' && mark.showAnchor && (mark.calloutX==null || (mark.record.raw.lifecycle_effect==='activate' && row.segments.some(s=>s.start===mark.record.date.start))) && !(lane.id==='evolution' && row.endpoints.some(e=>e.end===mark.record.date.start))" class="record-mark" :class="{ selected: mark.record.key===selectedKey, covered: isCovered(mark.record.key), edited: mark.record.edited, 'quota-mark': mark.record.quota!=null && mark.record.date.start>=timelineWindow[0], 'transfer-mark':recordGlyph(mark.record)==='transfer' }" :style="{ left:`${mark.x}px`, top:`${mark.y}px` }" :aria-label="recordTitle(mark.record)" :title="recordTitle(mark.record)" @click="selectRecord(mark.record)">
                    <template v-if="lane.id==='staff' && mark.record.quota!=null && mark.record.date.start>=timelineWindow[0]"><span class="quota-bar" :style="{height:`${quotaHeight(mark.record.quota)}px`}"></span><span class="quota-circle" :class="{'quota-start':mark.record.raw.lifecycle_effect==='activate'||row.segments.some(s=>s.recordKey===mark.record.key && s.startKind==='start')}"></span></template>
                    <TimelineGlyph v-else :name="mark.record.date.start<timelineWindow[0]?'range':(lane.id==='evolution'?anchorGlyph(mark.record):lane.id==='duty'&&row.marks.length>1?'duty':row.segments.some(s=>s.recordKey===mark.record.key&&s.startKind==='start')?(lane.id==='affiliation'?'legend-affiliation-start':'start'):recordGlyph(mark.record))" :size="23.808" />
                    <span v-if="mark.record.disputed" class="dispute-marker"><TimelineGlyph name="doubt" :size="8" /></span>

                  </button>
                  <button v-if="mark.calloutX!=null || mark.rowGlyphX!=null" class="record-mark annotation-glyph" :class="{selected:mark.record.key===selectedKey,covered:isCovered(mark.record.key)}" :style="{left:`${mark.rowGlyphX ?? mark.calloutX}px`,top:`${mark.rowGlyphY ?? mark.calloutY}px`}" :title="recordTitle(mark.record)" :aria-label="recordTitle(mark.record)" @click="selectRecord(mark.record)"><TimelineGlyph :name="recordGlyph(mark.record)" :size="lane.id==='evolution'?16:23.808" /></button>
                  <button v-if="!mark.hideLabel && !(lane.id==='evolution' && mark.pinnedEnd)" class="record-label" :class="{ selected: mark.record.key===selectedKey, covered: isCovered(mark.record.key), edited: mark.record.edited, 'staff-label': lane.id==='staff', 'observation-label':mark.compactObservation || mark.changeAnnotation, 'event-label': ['evolution','duty'].includes(lane.id), 'duty-label': lane.id==='duty', inherited: !!mark.record.inheritedFrom }" :style="{left:`${mark.labelX}px`,top:`${mark.labelY}px`,width:`${mark.width}px`}" :title="recordTitle(mark.record)" @click="selectRecord(mark.record)"><template v-if="lane.id==='staff' && mark.record.kind==='relation'"><strong>{{ mark.record.quota ?? mark.record.quotaText }}</strong><small>{{ mark.label }}</small></template><template v-else>{{ mark.label }}</template></button>
                </template>
              </div>
              <div v-if="visibility.undated" class="undated-cell" :style="{paddingTop:`${Math.max(0,row.baseline+(lane.id==='evolution'?16:-16))}px`}"><span class="undated-guide" :style="{top:`${row.baseline}px`}"></span><button v-for="record in row.undated" :key="record.key" class="undated-record" :style="{width:`${undatedWidth(record,lane.id)}px`}" :class="{selected:record.key===selectedKey,covered:isCovered(record.key),edited:record.edited}" :title="recordTitle(record)" @click="selectRecord(record)"><span v-if="lane.id==='staff' && record.quota!=null" class="undated-quota"><span class="quota-bar" :style="{height:`${quotaHeight(record.quota)}px`}"></span><span class="quota-circle"></span><span class="undated-quota-number">{{ record.quota }}</span></span><TimelineGlyph v-else :name="recordGlyph(record)" :size="22" /><span>{{ row.label }}<small v-if="lane.id==='staff' && record.quota==null">{{ record.quotaText || record.personnelText }}</small><small v-else>时间未详</small></span></button></div>
            </div>
          </div>
        </section>
      </div>
      <Teleport to=".application-shell"><div class="resize-controls-layer" :style="{transform:`translate(-50%, -50%) scale(${scale})`}">
      <PaneResizeHandle v-for="(height,i) in laneHeights.slice(0,-1)" :key="`lane:${i}`" :scale="scale" :label="`调整${laneTitles[renderedLanes[i].id]}高度`" :value="height" :min="100" :max="height+laneHeights[i+1]-100" :style="{left:`${G.laneLeft}px`,top:`${G.laneTop+laneHeights.slice(0,i+1).reduce((a,b)=>a+b,0)-7}px`,width:`${G.laneWidth}px`}" @begin="beginResize(`lane:${i}`)" @resize="moveResize(`lane:${i}`,$event)" @finish="savePanes" @cancel="cancelResize" @reset="resetPane(`lane:${i}`)" />
      <PaneResizeHandle v-if="!panes.sidebarCollapsed" axis="x" :scale="scale" label="调整原文栏宽度" :value="panes.sidebar" :min="420" :max="620" :style="{left:`${sidebarLeft-18}px`,top:`${G.laneTop}px`,height:`${1024-G.laneTop}px`}" @begin="beginResize('sidebar')" @resize="moveResize('sidebar',$event)" @finish="savePanes" @cancel="cancelResize" @reset="resetPane('sidebar')" />
      <PaneResizeHandle v-if="visibility.undated" axis="x" :scale="scale" label="调整时间未定栏宽度" :value="panes.undated" :min="ENCODING_MIN_WIDTH" :max="320" :style="{left:`${G.dividerX-7}px`,top:`${G.laneTop}px`,height:`${G.laneHeight}px`}" @begin="beginResize('undated')" @resize="moveResize('undated',$event)" @finish="savePanes" @cancel="cancelResize" @reset="resetPane('undated')" />
      <PaneResizeHandle v-if="!panes.sidebarCollapsed" :scale="scale" label="调整 AI 区域高度" :value="panes.ai" :min="170" :max="400" :style="{left:`${sidebarLeft}px`,top:`${1024-panes.ai-7}px`,width:`${panes.sidebar}px`}" @begin="beginResize('ai')" @resize="moveResize('ai',$event)" @finish="savePanes" @cancel="cancelResize" @reset="resetPane('ai')" />
      <PaneResizeHandle v-if="correctionVisible && !panes.sidebarCollapsed" :scale="scale" label="调整校订区域高度" :value="panes.correction" :min="280" :max="450" :style="{left:`${sidebarLeft}px`,top:`${1024-panes.ai-panes.correction-7}px`,width:`${panes.sidebar}px`}" @begin="beginResize('correction')" @resize="moveResize('correction',$event)" @finish="savePanes" @cancel="cancelResize" @reset="resetPane('correction')" />
      </div></Teleport>
      <svg v-if="selectionVisible && selectedTimeRange" class="year-link range-link" :style="{left:`${G.plotLeft+x(selectedTimeRange[0])}px`,width:`${x(selectedTimeRange[1])-x(selectedTimeRange[0])}px`}" :viewBox="`0 0 ${x(selectedTimeRange[1])-x(selectedTimeRange[0])} 812.73`" aria-label="选中时间范围"><rect width="100%" height="812.73" fill="#918069" fill-opacity=".07"/><line v-for="year in selectedTimeRange" :key="year" :x1="x(year)-x(selectedTimeRange[0])" :x2="x(year)-x(selectedTimeRange[0])" y1="0" y2="812.73" stroke="#351704" stroke-width=".81" stroke-dasharray="2.1 2.1"/></svg>
      <svg v-else-if="selectionVisible" class="year-link" :style="{left:`${G.plotLeft+x(currentYear)}px`}" viewBox="0 0 1 812.73" aria-hidden="true"><line x1="0" x2="0" y1="0" y2="812.73" stroke="#351704" stroke-width=".81" stroke-dasharray="2.1 2.1" stroke-dashoffset="-812.73" /></svg>
      <HistoryTimeline :geometry="G" :range="timelineWindow" :meta="data.meta" :year="currentYear" :selection-active="selectionActive" :selected-range="selectedTimeRange" @year="setYear" @clear="clearYear" />
      <button class="sidebar-toggle" :class="{collapsed:panes.sidebarCollapsed}" :style="{left:`${sidebarLeft+(panes.sidebarCollapsed?-26:panes.sidebar-26)}px`}" :aria-expanded="!panes.sidebarCollapsed" :aria-label="panes.sidebarCollapsed?'展开原文与 AI':'收起右栏'" :title="panes.sidebarCollapsed?'展开原文与 AI':'收起右栏'" aria-controls="timeline-evidence-sidebar" @click="toggleSidebar"><svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="13" rx="1" stroke="currentColor"/><path d="M13 4v12" stroke="currentColor" opacity=".55"/><path :d="panes.sidebarCollapsed?'M9.5 7 6.5 10 9.5 13':'M6.5 7 9.5 10 6.5 13'" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <aside id="timeline-evidence-sidebar" v-show="!panes.sidebarCollapsed" class="evidence-sidebar" :class="{ 'correction-open': editMode || drawer }">
        <section class="original-panel"><HierarchyPanelFrame class="original-border" :notch-end="20+sourceTitle.length*20+12"/><h2 class="panel-title">{{ sourceTitle }}</h2><div class="record-locator-bar"><input class="record-locator" v-model="locatorQuery" aria-label="按编号或关键词定位记录" placeholder="定位记录：V797 / T806 / 关键词" @keydown.enter.prevent="locateRecord" /></div><div class="source-toolbar"><p class="panel-source-meta">《宋代官制辞典》<span v-if="source.page"> · 第 {{ source.page }} 页</span><DictionaryPageButtons :pages="source.imagePages || []" :entry-title="sourceTitle" /></p><nav class="evidence-tabs"><button class="hierarchy-tab-btn" type="button" :title="'在' + hierarchyJumpYear + '年层级图中定位「' + hierarchyJumpTarget.title + '」'" @click="jumpToHierarchyTarget">层级图（{{ hierarchyJumpYear }}年）</button><button v-if="selected" @click="recordDetailsOpen=!recordDetailsOpen">{{ recordDetailsOpen?'收起依据':'依据' }}</button><button v-if="pendingOpen" @click="pendingOpen=false">返回原文</button><button :class="{ active: pendingOpen }" @click="pendingOpen=!pendingOpen">待归类 <b>{{ visiblePending.length }}</b><template v-if="dismissedCount"> +{{ dismissedCount }}</template></button><button class="audit-button" @click="exportAudit">导出分类表</button></nav></div>
          <div v-if="pendingOpen" class="record-browser">
            <form class="record-search" role="search" @submit.prevent>
              <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M10.4 10.4 14 14" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
              <input v-model="recordQuery" type="text" aria-label="搜索当前对象的记录" placeholder="搜索事件、关系、时间或编号…" />
              <button v-if="recordQuery" type="button" class="record-search-clear" aria-label="清空搜索" title="清空搜索" @click="clearRecordQuery">×</button>
            </form>
            <p class="panel-note">{{ recordSearching ? `在当前对象 ${model.records.length} 条记录中匹配 ${recordResults.length} 条` : '仅保留类型不足或无法映射的记录，不使用事件文字猜测。' }}<template v-if="dismissedCount && !recordSearching"><span class="pending-archive">已移出 {{ dismissedCount }} 条（只改本机显示）<button type="button" @click="restoreDismissedPending">全部移回</button></span></template></p>
            <div class="pending-list"><div v-for="record in recordResults" :key="record.key" class="pending-row" :class="{dismissed:isDismissedPending(record)}"><button type="button" class="pending-record" @click="selectRecord(record)"><span>{{ record.key }} · {{ record.date.raw }}<em v-if="recordSearching">{{ recordLaneTitle(record) }}</em><em v-if="record.inheritedFrom" class="inherit">承自 {{ record.inheritedFrom.title }}</em></span><strong>{{ record.description || '未填写事件' }}</strong><small>{{ recordSearching ? (record.reason || recordLaneTitle(record)) : record.reason }}</small></button><button type="button" class="pending-dismiss" :title="isDismissedPending(record) ? '移回待归类清单' : '从待归类清单移出（只改本机显示，不动数据库）'" @click="toggleDismissPending(record)">{{ isDismissedPending(record) ? '移回' : '移出' }}</button></div><p v-if="!recordResults.length" class="panel-note">{{ recordSearching ? '没有匹配的记录，换个关键字试试。' : '当前对象没有待归类记录。' }}</p></div>
          </div>
          <div v-else class="original-scroll" ref="originalScroll"><template v-if="selected && recordDetailsOpen"><header class="record-context"><p>事件时间：{{ currentEventTime(selected) }}</p><details class="source-time"><summary>来源记录时间</summary><p>{{ selected.date.raw || '未载' }}</p></details><details :key="selected.key" class="event-description"><summary>事件说明</summary><p>{{ selected.description }}</p></details><p>事件类型：{{ selected.label }}</p><p class="record-subject">主体实体：<b>{{ subjectEntity ? `${subjectEntity.title}（${subjectEntity.id}）` : '未载' }}</b><template v-if="selected.kind==='relation' && (selected.source || selected.target)"> · 关系两端：{{ selected.source?.title || '对象未载' }} → {{ selected.target?.title || '对象未载' }}</template></p><p class="record-id">记录编号：{{ selected.key }}<template v-if="selected.contract"> · TimelineEvents #{{ selected.contract.id }}<template v-if="selected.contract.source_key">（{{ selected.contract.source_key }}）</template></template><template v-if="sourceRecordLabels.length"> · 来源记录 {{ sourceRecordLabels.join('、') }}</template></p><div class="hierarchy-record-jump"><button type="button" class="hierarchy-record-jump-btn" @click="jumpToHierarchyTarget"><span class="jump-icon">↳</span> 在 {{ hierarchyJumpYear }} 年层级图中定位「{{ hierarchyJumpTarget.title }}」</button></div><p v-if="focusHistory.length || jumpTargets.length" class="focus-jump"><button v-if="focusHistory.length" type="button" class="jump-back" @click="backToPreviousFocus">← 返回 {{ focusHistory[focusHistory.length-1].title }}</button><button v-for="target in jumpTargets" :key="target.id" type="button" @click="jumpToEntity(target.id)">前往 {{ target.title }} 视图 →</button></p>
<p v-if="selected.edited" class="revision-tag">人工修订{{ selected.editedFields && selected.editedFields.length ? `：${selected.editedFields.join('、')}` : '' }}</p><p v-if="selected.inheritedFrom" class="inherit-tag">承自 {{ selected.inheritedFrom.title }}（{{ selected.inheritedFrom.key }} · {{ selected.inheritedFrom.year != null ? selected.inheritedFrom.year + '年' : '年代未详' }}：{{ selected.inheritedFrom.description || '改名' }}）</p><div class="endpoint-page-links" v-if="relationshipEntries.some(e=>e.imagePages?.length) || evidenceEntries.some(e=>e.imagePages.length)"><div v-for="entry in relationshipEntries.filter(e=>e.imagePages?.length)" :key="`${entry.title}:${entry.page}`"><span>{{ entry.title }}</span><DictionaryPageButtons :pages="entry.imagePages" :entry-title="entry.title" /></div><div v-for="entry in evidenceEntries.filter(e=>e.imagePages.length)" :key="`cited:${entry.title}`"><span>{{ entry.title }}<small>引文出处</small></span><DictionaryPageButtons :pages="entry.imagePages" :entry-title="entry.title" /></div></div></header><section class="quotations"><p v-if="!citations.length">{{ selected.raw.quotation || '当前记录没有可展示的逐字引文。' }}</p><MergedEvidenceMatrix v-if="reviewFields.length && citationEntries.length" :field-names="reviewFields" :entries="citationEntries" :timeline-event="selected.contract" :pending="citationPending" :busy="reviewAllBusy" :lifecycle="selected.contract ? lifecyclePoint : null" @review-all="reviewAllCitations" @edit-field="$emit('edit-field',$event)" @locate="locateTimepoint" /><CitationEvidence v-for="citation in citations" :key="`${selected.key}:${citation.id}`" :ref="el=>{if(el)citationRefs[citation.id]=el;}" :show-checks="false" @edit-field="$emit('edit-field',$event)" @state-change="citationStates[`${$event.timelineEventId}:${$event.citationId}`]=$event.state" :citation="citation" :timeline-event="selected.contract" :timepoint-id="citation.reviewTimepointId" :event-text="index.points.get(String(citation.reviewTimepointId))?.event || ''" /></section><template v-if="relationEvidenceKeys.length"><p v-if="relationOriginal.status!=='matched'" class="panel-note">{{ relationOriginal.text }}</p><section v-for="(entry,i) in relationshipEntries" :key="i" class="relation-original"><h3 class="source-title">{{ entry.title }} <DictionaryPageButtons :pages="entry.imagePages" :entry-title="entry.title" /></h3><p class="source-meta">{{ entry.roles.join(' · ') }}<template v-if="entry.page"> · 第 {{ entry.page }} 页</template></p><div class="source-text"><HighlightedText :text="entry.text" :terms="citationTextHighlights" fallback="正在读取词条原文…" /></div></section></template></template>

            <h3 v-if="selected && recordDetailsOpen && !relationEvidenceKeys.length" class="source-title">{{ sourceTitle }}原文</h3><div v-if="!recordDetailsOpen || !relationEvidenceKeys.length" class="source-text"><HighlightedText :text="originalText" :terms="citationTextHighlights" :fallback="!model.focus ? '当前对象已从数据中移除。' : entryLoading ? `正在读取「${entryLoading}」词条…` : '正在读取辞典原文…'" /></div>
            <template v-for="entry in evidenceEntries" :key="entry.title"><h3 class="source-title evidence-title">{{ entry.title }}原文<small>引文出处<template v-if="entry.page"> · 第 {{ entry.page }} 页</template></small><DictionaryPageButtons v-if="entry.imagePages.length" :pages="entry.imagePages" :entry-title="entry.title" /></h3><div class="source-text"><HighlightedText :text="entry.text" :terms="citationTextHighlights" :fallback="entry.missing ? '辞典中没有这一条词条的原文。' : '正在读取词条原文…'" /></div></template>
          </div>
          <footer class="source-footer">向下滚动阅读全文</footer>
        </section>
        <div v-if="editMode || drawer" class="correction-slot" aria-hidden="true"></div>
        <section class="ai-panel"><HierarchyPanelFrame class="ai-border" :notch-end="98"/><h2 class="panel-title">AI 辅助</h2><div class="ai-tools"><button @click="explainSelected">解释所选内容</button><span>/</span><button :disabled="!canReview || reviewBusy" @click="reviewEvidence">{{ reviewBusy?'核验中…':'核对图文' }}</button><span>/</span><button @click="proposeEdit">提出修改</button></div>
          <form class="ai-input" @submit.prevent="sendQuestion"><textarea v-model="aiQuestion" aria-label="AI 问题" placeholder="输入问题，或描述希望修改的内容…"/><div class="ai-input-actions"><span>附带当前原文</span><button type="submit" :disabled="reviewBusy || !aiQuestion.trim()">发送</button></div></form>
          <section v-if="reviewResult || aiMessage" class="ai-result" role="status"><button class="result-close" aria-label="关闭辅助结果" @click="reviewResult=null;aiMessage=''">×</button><template v-if="reviewResult"><p v-for="(section,i) in reviewSections" :key="i"><b>{{ section.label }}</b>{{ section.value }}</p></template><p v-else>{{ aiMessage }}</p></section>
        </section>
      </aside>
      <div class="native-source-sidebar" :style="nativeSourceSidebarStyle"><slot name="source-sidebar" /></div>
    </div>
  </div>
</template>
<script setup>
import { timelineRelationCandidates } from '../../public/sansi-direct/relation_candidates.js';
import {normalizeTimelineEvent} from '../utils/revision_patch.js';
import {DESIGN_CANVAS,fitDesignCanvas} from '../utils/design_canvas.js';
import { sourceSidebarBounds, SOURCE_SIDEBAR_DEFAULT_WIDTH } from '../utils/source_sidebar_layout.js';
import { computed, onMounted, onBeforeUnmount, ref, reactive, watch } from 'vue';
import { layoutTimelineAnnotations, annotationLeaderPaths, layoutLifecycleEndLabels } from '../utils/timeline_annotations.js';
import HighlightedText from './HighlightedText.vue';
import { evidenceHighlightTerms } from '../utils/evidence_highlight.js';
import { evidenceReviewQuotationHighlights } from '../utils/evidence_review.js';
import { allocateLaneHeights } from '../utils/timeline_layout.js';
import TimelineGlyph from './TimelineGlyph.vue';
import InstitutionIdentityGlyph from './InstitutionIdentityGlyph.vue';
import PaneResizeHandle from './PaneResizeHandle.vue';
import {ENCODING_MIN_WIDTH,DEFAULT_LAYOUT,LAYOUT_KEY,readLayout,resizeAdjacent,fitPaneWeights,clamp,sidebarLeftFor,timelinePaneGeometry} from '../utils/resizable_layout.js';
import EvolutionAxisBand from './EvolutionAxisBand.vue';
import HistoryTimeline from './HistoryTimeline.vue';
import DictionaryPageButtons from './DictionaryPageButtons.vue';
import HierarchyPanelFrame from './HierarchyPanelFrame.vue';
import { TIMELINE_GEOMETRY as BASE_GEOMETRY, normalizeWindow, yearPosition, panWindow, zoomWindow, fitWindow, dateInWindow } from '../utils/timeline_viewport.js';
import {adaptiveHistoryTicks} from '../utils/history_labels.js';
import {buildTimelineYearTicks,formatTimelineSelectionHeader} from '../utils/timeline_data.js';
import { buildCoarseTimeline, timelineIndex, recordGlyph, selectionForRecord, searchRecords, findRecordByQuery, findTimelineEventByQuery } from '../utils/coarse_timeline.js';
import { relationshipSourceOriginal, mergedRelationshipEntries } from '../utils/relationship_source.js';
import { dictionaryEntryText, citationEntryTitle } from '../utils/dictionary_entry';
import { buildYearSnapshot } from '../utils/snapshot.js';
import CitationEvidence from './CitationEvidence.vue';
import MergedEvidenceMatrix from './MergedEvidenceMatrix.vue';
import { reviewFieldNames } from '../utils/evidence_merge.js';
import { backingTimepointId } from '../utils/event_timeline.js';
import { uniqueEvidenceCitations, requestEvidenceReview, evidenceReviewSections } from '../utils/evidence_review.js';
const props=defineProps({sourcePanelWidth:{type:Number,default:SOURCE_SIDEBAR_DEFAULT_WIDTH},sourcePanelOpen:{type:Boolean,default:false},data:{type:Object,required:true},initialState:{type:Object,default:null},editMode:Boolean,drawer:{type:String,default:''},globalUndoAvailable:Boolean});
const nativeSourceSidebarStyle = computed(() => {
 const b=sourceSidebarBounds(!props.sourcePanelOpen,true,props.sourcePanelWidth);
 return {position:'absolute',left:`${b.x}px`,top:`${b.y}px`,width:`${b.width}px`,height:`${b.height}px`};
});
const emit=defineEmits(['edit-field','state-change','selection-change','detail-entity-change','global-undo','toggle-edit','toggle-drawer','layout-change','relation-entity-ids']);
const panes=reactive(readLayout(typeof localStorage==='undefined'?null:localStorage));
// 与层级画板同步的细长标题栏：栏底线在 y=64，泳道上沿随之上移 59（168 → 109）；
// 时间轴框上方留出 26px 放“取消选择”，因此泳道只加高 33。
const EVOLUTION_GEOMETRY=Object.freeze({...BASE_GEOMETRY,laneTop:109,laneHeight:760.73});
const G=reactive({...EVOLUTION_GEOMETRY});
const resizing=ref('');let resizeSnapshot=null;
const initialSelection=props.initialState?.selectedEvolutionItem;
const host=ref(null),scale=ref(1),selectedKey=ref(initialSelection?.timeline_event_id?`V${initialSelection.timeline_event_id}`:initialSelection?`${initialSelection.kind==='timepoint'?'T':'R'}${initialSelection.id}`:''),search=ref(''),searchOpen=ref(false),pendingOpen=ref(props.initialState?.pendingOpen===true),filterMenu=ref(''),recordDetailsOpen=ref(props.initialState?.recordDetailsOpen===true),originalScroll=ref(null);
const focusId=ref(props.initialState?.selectedId ?? props.data.entities.find(e=>e.type==='机构')?.id);
const currentYear=ref(props.initialState?.selectedRange?.[0] || 960);
const filters=reactive({}),sorts=reactive({}),sortMenu=ref(''),laneScrolls={};
const recordQuery=ref(''),locatorQuery=ref(''),pendingLocateKey=ref('');
// 跨对象跳转历史：从当前对象跳到关系另一端后，可以一键回来。
const focusHistory=ref([]);
// 同一记录的多条引文共用一张核验矩阵：各条引文的状态在这里汇总。
const citationStates=reactive({});
// 词条原文里要高亮的内容：当前记录的引文，加上核验结果给出的逐字片段。
const citationTextHighlights=computed(()=>{
 const terms=[];
 for(const citation of citations.value || []){
  if(citation.quotation)terms.push(citation.quotation);
  const state=citationStates[citationStateKey(citation)];
  if(state)terms.push(...evidenceReviewQuotationHighlights(state,citation.quotation));
 }
 return evidenceHighlightTerms(terms);
});
// 以「事件 id : 引文 id」为键：同一条引文挂在不同事件上时结论不能串用。
function citationStateKey(citation,timelineEventId=selected.value?.contract?.id){return `${timelineEventId??''}:${citation?.id??''}`;}
const citationRefs={};
const reviewAllBusy=ref(false);
const citationPending=computed(()=>citations.value.filter(citation=>{
 const state=citationStates[citationStateKey(citation)];
 return !state?.verdict || Boolean(state?.partial);
}).length);
// 顺序触发每条引文的核验：服务端每分钟 10 次限额、并发 4 个槽位，串行最稳。
async function reviewAllCitations(){
 if(reviewAllBusy.value||!selected.value)return;
 reviewAllBusy.value=true;
 try{
  for(const citation of citations.value){
   const state=citationStates[citationStateKey(citation)];
   if((state?.verdict&&!state?.partial)||state?.status==='loading')continue;
   const child=citationRefs[citation.id];
   if(!child?.review)continue;
   await child.review();
  }
 }finally{reviewAllBusy.value=false;}
}
// 从待归类清单里移出：只影响本机显示，不写数据库、不写修订草稿。
const PENDING_DISMISS_KEY='song-timeline-pending-dismissed';
function readDismissedPending(){try{const list=JSON.parse(localStorage.getItem(PENDING_DISMISS_KEY)||'[]');return new Set(Array.isArray(list)?list:[]);}catch{return new Set();}}
const dismissedPending=ref(readDismissedPending());
// 引文出处词条：三司的时间点常常引用别的词条（如“布库”条），右栏在主体词条之后一并显示。
const remoteEntries=reactive({}),entryLoading=ref('');
const timelineWindow=ref(normalizeWindow(props.initialState?.timelineWindow));
const selectionActive=ref(props.initialState?.timelineSelectionActive!==false);
const visibility=reactive({evolution:true,affiliation:true,staff:true,duty:true,undated:true,...props.initialState?.timelineVisibility});
const selectedTimeRange=computed(()=>{const d=selected.value?.date;return selectionActive.value && d?.start!=null && d.end>d.start?[Math.max(timelineWindow.value[0],d.start),Math.min(timelineWindow.value[1],d.end)]:null;});
const selectionVisible=computed(()=>selectionActive.value && (selectedTimeRange.value?selectedTimeRange.value[1]>=selectedTimeRange.value[0]:currentYear.value>=timelineWindow.value[0] && currentYear.value<=timelineWindow.value[1]));
const headerYearLabel=computed(()=>selectedTimeRange.value?`${selectedTimeRange.value[0]}—${selectedTimeRange.value[1]}年`:formatTimelineSelectionHeader({selectionActive:selectionActive.value,range:selectedTimeRange.value || [currentYear.value,currentYear.value],rangeLabel:'宋代历史全貌（960—1279年）',eras:props.data.meta?.eras,reigns:props.data.meta?.emperorReigns}));
const sortOptions=[['default','默认（命中优先）'],['name','名称顺序'],['time','时间先后']];
const laneTitles=computed(()=>({evolution:model.value.focus?.type==='官职'?'① 官职自身沿革':'① 机构自身沿革',affiliation:model.value.focus?.type==='官职'?'② 隶属关系':'② 机构隶属',staff:'③ 官职与编制',duty:'④ 职责与分工'}));
const personGlyphs=['assignment','functional','rank','clerk'];
const legendWidths={start:11.904,end:3.968,change:14.71,record:11.904,merge:22.374,split:22.374,range:21.824,doubt:11.904,quota:15.872,assignment:18,functional:18,rank:18,clerk:18,'legend-affiliation':25.792,'legend-affiliation-start':9.92,'legend-affiliation-end':3.968,duty:7.936,transfer:35.314};
const assets=import.meta.glob('../assets/latest-timeline/*.svg',{eager:true,query:'?url',import:'default'});
function asset(name){return assets[`../assets/latest-timeline/${name}.svg`];}
const index=computed(()=>timelineIndex(props.data));
const model=computed(()=>buildCoarseTimeline(props.data,focusId.value,index.value));
watch(model, value => emit('relation-entity-ids', timelineRelationCandidates(value)), { immediate: true });
const selected=computed(()=>model.value.records.find(r=>r.key===selectedKey.value));
// 选中一个时间点或时间段时，落在它覆盖范围内的记录一并高亮；
// 关闭依据面板与校订面板后不再虚化其他记录。
const coveredRecordKeys=computed(()=>{
 if(!selected.value && !selectionVisible.value)return null;
 const span=selectedTimeRange.value || (selectionVisible.value?[currentYear.value,currentYear.value]:null);
 if(!span)return null;
 const [from,to]=span,keys=new Set();
 for(const record of model.value.records){
  const start=record?.date?.start,end=record?.date?.end ?? start;
  if(start==null)continue;
  if(start<=to && end>=from)keys.add(record.key);
 }
 return keys;
});
function isCovered(key){return Boolean(key) && Boolean(coveredRecordKeys.value?.has(key));}
const focusActive=computed(()=>!!selected.value && (recordDetailsOpen.value || correctionVisible.value));
const recordSearching=computed(()=>recordQuery.value.trim().length>0);
const visiblePending=computed(()=>model.value.pending.filter(record=>!dismissedPending.value.has(record.key)));
const dismissedCount=computed(()=>model.value.pending.filter(record=>dismissedPending.value.has(record.key)).length);
const recordResults=computed(()=>recordSearching.value?searchRecords(model.value.records,recordQuery.value):visiblePending.value);
function isDismissedPending(record){return dismissedPending.value.has(record.key);}
function saveDismissedPending(){try{localStorage.setItem(PENDING_DISMISS_KEY,JSON.stringify([...dismissedPending.value]));}catch{}}
function toggleDismissPending(record){const next=new Set(dismissedPending.value);if(next.has(record.key))next.delete(record.key);else next.add(record.key);dismissedPending.value=next;saveDismissedPending();}
function restoreDismissedPending(){dismissedPending.value=new Set();saveDismissedPending();}
function recordLaneTitle(record){return record.auxiliary?'追溯记录':(record.lane?laneTitles[record.lane] || record.lane:'待归类');}
function clearRecordQuery(){recordQuery.value='';}
const matchingEntities=computed(()=>props.data.entities.filter(e=>!search.value || e.title.includes(search.value.trim())).slice(0,150));
const sidebarLeft=computed(()=>sidebarLeftFor(panes));
function toggleSidebar(){panes.sidebarCollapsed=!panes.sidebarCollapsed;savePanes();}
watch(()=>[props.editMode,props.drawer],([editing,drawer])=>{if((editing || drawer) && panes.sidebarCollapsed){panes.sidebarCollapsed=false;savePanes();}});
watch(()=>props.drawer,drawer=>{if(drawer==='workspace' && panes.correction<400)panes.correction=400;});
const correctionVisible=computed(()=>props.editMode || !!props.drawer);
const stageStyle=computed(()=>({'--canvas-width':`${DESIGN_CANVAS.width}px`,'--canvas-height':`${DESIGN_CANVAS.height}px`,transform:`translate(-50%, -50%) scale(${scale.value})`,
 '--plot-left':`${G.plotLeft}px`,'--label-width':`${G.labelWidth}px`,'--lane-width':`${G.laneWidth}px`,'--plot-width':`${G.plotWidth}px`,'--divider':`${G.labelWidth+G.plotWidth}px`,
 '--undated-width':`${panes.undated}px`,'--sidebar-left':`${sidebarLeft.value}px`,'--sidebar-width':`${panes.sidebar}px`,
 '--ai-height':`${panes.ai}px`,'--correction-height':`${panes.correction}px`}));
watch(()=>[panes.sidebar,panes.undated,panes.ai,panes.correction,correctionVisible.value,panes.sidebarCollapsed],()=>{
 Object.assign(G,timelinePaneGeometry(panes,EVOLUTION_GEOMETRY));
 emit('layout-change',{collapsed:panes.sidebarCollapsed,x:sidebarLeft.value,y:1024-panes.ai-panes.correction,width:panes.sidebar,height:panes.correction});
},{immediate:true});
const axisTicks=computed(()=>adaptiveHistoryTicks(timelineWindow.value,G.domainWidth));
const ticks=computed(()=>axisTicks.value.labels);
const fineTicks=computed(()=>axisTicks.value.ticks);
function x(year){return yearPosition(year,timelineWindow.value,G.domainWidth);}
const baseLegends={
  evolution:[['existence','存续'],['start','存续开始'],['end','存续结束'],['change','变更'],['record','见存'],['merge','合入'],['split','分出'],['range','时间范围'],['doubt','时间存疑']],
  affiliation:[['legend-affiliation','隶属存续'],['legend-affiliation-start','隶属开始'],['legend-affiliation-end','隶属结束']],
  staff:[['quota','员额'],['assignment','差遣官'],['functional','职事官'],['rank','阶官'],['clerk','吏']],
  duty:[['duty','职责变更'],['transfer','职责转移']],
};
const maxQuota=computed(()=>Math.max(1,...model.value.records.map(r=>r.quota || 0)));
function quotaHeight(n){return n*Math.min(4,32/maxQuota.value);}
const legends=computed(()=>Object.fromEntries(model.value.lanes.map(lane=>{
  const items=[...baseLegends[lane.id]];
  if(lane.rows.some(row=>row.intervals?.length)){const intervalLabel=lane.rows.flatMap(row=>row.intervals || []).every(s=>s.review==='confirmed')?'存续':'存续待核';const existing=items.find(item=>['existence','legend-affiliation'].includes(item[0]));if(existing){items[items.indexOf(existing)]=[existing[0],intervalLabel];}else items.push(['existence',intervalLabel]);}
  // A point-only record is not a known continuous tenure. Reuse the design's open circle.
  if(lane.id!=='evolution' && lane.records.some(r=>recordGlyph(r)==='record' && r.quota==null))items.push(['record','见存']);
  return [lane.id,items];
})));
function selectionGroupStyle(mark,lane){
  const iconX=mark.calloutX ?? mark.x,iconY=mark.calloutX==null?mark.y:mark.calloutY;
  const iconHalf=recordGlyph(mark.record)==='transfer'?18:12;
  if(mark.hideLabel)return {left:`${iconX-iconHalf-4}px`,top:`${iconY-16}px`,width:`${iconHalf*2+8}px`,height:'32px'};
  let top=iconY-12;
  if(lane==='staff' && mark.calloutX==null){
    const bar=mark.record.quota!=null?quotaHeight(mark.record.quota)+4.5:0;
    top=Math.min(top,iconY-bar);
  }
  const left=Math.min(iconX-iconHalf,mark.labelX)-4;
  const right=Math.max(iconX+iconHalf,mark.labelX+mark.width)+4;
  const bottom=Math.max(iconY+12,mark.labelY+(lane==='staff'&&!mark.changeAnnotation?26:12))+4;
  top=Math.min(top,mark.labelY)-4;
  return {left:`${left}px`,top:`${top}px`,width:`${right-left}px`,height:`${bottom-top}px`};
}
function anchorGlyph(r){if(r.contract)return recordGlyph(r);return r.lane==='duty'?'duty':r.raw.lifecycle_effect==='activate'?'start':r.raw.lifecycle_effect==='deactivate'?'end':'record';}
function visibleDate(r){return dateInWindow(r.date,timelineWindow.value);}
function labelFor(r,lane){
  const date=r.date.start===r.date.end?String(r.date.start):`${r.date.start}—${r.date.end}`;
  // 改名继承来的记录标出原对象，避免把它误读成本对象自己的记载。
  const inherited=r.inheritedFrom?`·承自${r.inheritedFrom.title}`:'';
  if(lane==='staff' && r.kind==='relation')return `${date}年${inherited}`;
  if(lane==='affiliation')return `${date}年·${r.label}${inherited}`;
  if(r.kind==='relation'){
    // 演变关系两端各显示一次，标签要写清方向：本端是来源写“并入 X”，本端是目标写“由 X 并入”。
    const selfId=r.inheritedFrom?.id ?? focusId.value;
    const other=r.source?.id===selfId?r.target:r.source;
    const text=other?.title?(r.source?.id===selfId?`${r.label} ${other.title}`:`由 ${other.title} ${r.label}`):r.label;
    return `${date}·${text}${inherited}`;
  }
  return `${date}·${r.description || r.label}${inherited}`;
}
function undatedWidth(record,lane){
  const label=record.rowLabel || record.label;
  const sub=lane==='staff'?record.quotaText || record.personnelText || '':'时间未详';
  return Math.min(panes.undated-20,36+Math.max(measureLabel(label)*1.1,measureLabel(sub)));
}
function layoutRow(row,lane){
  const undated=row.records.filter(r=>r.date.start==null);
  const dated=filters[lane]==='undated'?[]:row.records.filter(visibleDate).sort((a,b)=>a.date.start-b.date.start || a.id-b.id);
  const levels=[];
  fontReady.value;
  let marks=dated.map(record=>{
    const anchor=Math.max(timelineWindow.value[0],Math.min(timelineWindow.value[1],(record.date.start+record.date.end)/2));
    const px=x(anchor),label=labelFor(record,lane);
    // A derived lifecycle effect retains its endpoint, but shares the original
    // event's annotation only when both records are visible in this same row.
    const origin=record.contract?.source_key?.match(/^E:(T\d+):/);
    const hideLabel=record.hideLabel===true || !!origin && dated.some(other=>other.contract?.source_key===origin[1] && other.date.start===record.date.start && other.date.end===record.date.end && other.description===record.description);
    if(hideLabel)return {record,x:px,label,labelX:px,width:0,level:0,beside:false,hideLabel:true};
    // Staffing labels contain two independently sized lines. Reserve space for
    // the quota text as well as the year, including when the quota is unknown.
    const labelWidth=lane==='staff' && record.kind==='relation'
      ? Math.max(measureLabel(String(record.quota ?? record.quotaText ?? ''),11),measureLabel(label,8.5))
      : measureLabel(label);
    const compactObservation=recordGlyph(record)==='record' && record.quota==null && !record.personnel;
    const changeAnnotation=lane==='staff' && record.kind==='timepoint' && record.quota==null && !['activate','deactivate'].includes(record.raw.lifecycle_effect);
    const width=(compactObservation || changeAnnotation)?Math.min(350,labelWidth+2):Math.min(350,Math.max(lane==='staff'?38:50,labelWidth+10));
    const beside=['evolution','duty'].includes(lane);
    const besideX=px+(recordGlyph(record)==='transfer'?24:8);
    const labelX=beside?(besideX+width>G.plotWidth?Math.max(0,px-width-12):besideX):Math.min(G.plotWidth-width,Math.max(0,px-width/2));
    let level=levels.findIndex(end=>Math.min(px-12,labelX)>end+6);if(level<0)level=levels.length;levels[level]=Math.max(px+12,labelX+width);
    return {record,x:px,label,labelX,width,level,beside,compactObservation,changeAnnotation};
  });
  let undatedLines=0,used=0;
  if(visibility.undated)for(const record of undated){const width=undatedWidth(record,lane);if(!undatedLines || used+width+5>panes.undated-20){undatedLines++;used=width;}else used+=width+5;}
  const barHeight=Math.max(0,...[...dated,...(visibility.undated?undated:[])].map(r=>r.quota!=null?quotaHeight(r.quota)+4.5:0));
  const baseline=lane==='staff'?Math.max(22,barHeight+8):(lane==='evolution'?35.52:18);
  // 存续终点的文字画在轴带上方（由轴带组件渲染），它不参与行内行号分配，
  // 否则每一行都会白白占掉一个行位，同年那组标签之间就会空出空隙。
  const isEndMark=mark=>mark.record.date.start!=null && mark.record.date.start===mark.record.date.end
    && mark.record.date.start>=timelineWindow.value[0] && mark.record.raw.lifecycle_effect==='deactivate';
  const isStartMark=mark=>mark.record.date.start!=null && mark.record.date.start===mark.record.date.end
    && mark.record.date.start>=timelineWindow.value[0] && mark.record.raw.lifecycle_effect==='activate';
  const bandTextMarks=lane==='evolution'?marks.filter(mark=>!mark.hideLabel && isEndMark(mark)):[];
  const rowSource=lane==='evolution'?marks.filter(mark=>mark.hideLabel || !isEndMark(mark)):marks;
  marks=[...layoutTimelineAnnotations(rowSource.filter(mark=>!mark.hideLabel),baseline,lane,G.plotWidth),
    ...rowSource.filter(mark=>mark.hideLabel).map(mark=>({...mark,y:baseline,labelY:baseline,calloutY:baseline,calloutX:null,showAnchor:true})),
    ...bandTextMarks.map(mark=>({...mark,y:baseline,calloutX:null,showAnchor:true,pinnedEnd:true,
      labelX:lane==='staff'?mark.labelX:mark.x+14,
      labelY:lane==='staff'?mark.labelY:baseline-20,calloutY:baseline-14}))].map(mark=>{
    return isStartMark(mark)?{...mark,y:baseline,calloutX:null,showAnchor:true}:mark;
  });
  // 机构演变主线上的图标只表示机构状态：状态记录（E:T…，启用/罢废）画在线上；
  // 事件记录（分出/合入/改名/设置…）不再往线段上叠图标，而是在自己的文字标签旁
  // 画一个小图标并连一条引线，这样每条记录都有图标可认，又不会互相压在一起。
  // 机构演变主线上只画「机构状态」的图形：启用=实心圆点、罢废=实心竖线，与事件类型无关；
  // 同时每条记录自己的事件图标仍旧贴着自己的文字（行内标签旁，或轴带文字左侧）。
  if(lane==='evolution')marks=marks.map(mark=>{
    const status=mark.record.raw?.lifecycle_effect;
    const isStatusRecord=Boolean(mark.record.statusRecord)||/^E:T\d+:/.test(String(mark.record.contract?.source_key||''));
    if(status!=='activate' && status!=='deactivate'){
      return {...mark,hideGlyph:true,calloutX:mark.x,calloutY:(mark.labelY??baseline)+6,showAnchor:true};
    }
    // 有机构状态：线上画状态图形（圆点/竖线）。只有「事件记录」才另外在文字旁贴自己的事件图标；
    // 状态记录（E:T…）的图形已经在线上，别再贴一个同样的图标（否则 1082 罢废会出现两条竖线）。
    const eventGlyph=(mark.hideLabel||isStatusRecord)?{}:status==='deactivate'
      ?{bandGlyphX:mark.x+30}
      :{rowGlyphX:mark.x,rowGlyphY:(mark.labelY??baseline)+6};
    if(status==='deactivate'){
      return {...mark,glyphOverride:'end',calloutX:null,pinnedEnd:true,labelX:mark.x+48,...eventGlyph};
    }
    return {...mark,glyphOverride:'start',calloutX:null,showAnchor:true,...eventGlyph};
  });
  // 存续终点标签排在轴带虚线上方，并按同日同源记录合并重复的状态图标（见 utils/timeline_annotations.js）。
  marks=layoutLifecycleEndLabels(marks,baseline);
  const leaderPaths=annotationLeaderPaths(marks,baseline,lane);
  marks=marks.map((mark,i)=>({...mark,leaderPath:leaderPaths[i]}));
  // 演变主线一列标签各画一条引线时会堆成一束、穿过彼此的图标与文字：
  // 每列只保留最上面那一条引线，其余不画（每条标签左边仍各有自己的事件图标，不会认错）。
  if(lane==='evolution'){
    const topOfColumn=new Map();
    for(const mark of marks){
      if(mark.calloutX==null || mark.bandLabel || mark.hideLabel)continue;
      const key=Math.round(mark.x);
      const current=topOfColumn.get(key);
      if(current==null || mark.labelY<current)topOfColumn.set(key,mark.labelY);
    }
    marks=marks.map(mark=>{
      if(mark.calloutX==null || mark.bandLabel || mark.hideLabel)return mark;
      const key=Math.round(mark.x);
      return Math.round(mark.labelY)===Math.round(topOfColumn.get(key))?mark:{...mark,leaderPath:''};
    });
  }
  const height=Math.max(36,baseline+34,...marks.map(m=>m.labelY+(lane==='staff'?32:20)),undatedLines?baseline+(lane==='evolution'?16:-10)+undatedLines*37:0);
  return {...row,marks,undated,baseline,height,intervalBaseline:baseline,endpoints:filters[lane]==='undated'?[]:(row.intervals || []).filter(s=>!s.endRecordKey).filter(s=>s.end>=timelineWindow.value[0]&&s.end<=timelineWindow.value[1]).map(s=>({...s,glyph:s.endKind==='end'?(lane==='affiliation'?'legend-affiliation-end':'end'):s.evidenceKeys.some(key=>key.startsWith('T')&&index.value.points.get(key.slice(1))?.lifecycle_effect==='deactivate')?(lane==='affiliation'?'legend-affiliation-end':'end'):'record'})).filter((e,i,all)=>all.findIndex(other=>other.end===e.end&&other.glyph===e.glyph)===i && !(e.glyph==='record' && marks.some(m=>m.calloutX!=null && m.record.date.start===e.end))),segments:filters[lane]==='undated'?[]:(row.intervals || []).filter(intervalVisible)};
}
function intervalVisible(s){return s.end>timelineWindow.value[0] && s.start<timelineWindow.value[1];}
const existingEntityIds=computed(()=>buildYearSnapshot(props.data,currentYear.value).entityIds);
const renderedLanes=computed(()=>model.value.lanes.filter(lane=>visibility[lane.id]).map(lane=>{
  let rows=lane.rows.filter(row=>(filters[lane.id]!=='undated' && (row.intervals || []).some(intervalVisible)) || row.records.some(r=>(visibility.undated && r.date.start==null) || (filters[lane.id]!=='undated' && visibleDate(r))));
  if(filters[lane.id]==='existing')rows=rows.filter(row=>existingEntityIds.value.has(Number(row.entityId)));
  if(!sorts[lane.id] || sorts[lane.id]==='default'){
   // 默认把命中的行排在上面：行内存在被选中时间点/段（没有选中时即当前年份）覆盖的记录。
   const covered=coveredRecordKeys.value;
   const hit=row=>covered ? row.records.some(record=>covered.has(record.key)) : false;
   rows=[...rows].sort((a,b)=>{
    const hitA=hit(a),hitB=hit(b);
    if(hitA!==hitB)return hitA?-1:1;
    return Number(a.records.every(r=>r.kind==='timepoint'))-Number(b.records.every(r=>r.kind==='timepoint'));
   });
  }
  if(sorts[lane.id]==='name')rows=[...rows].sort((a,b)=>a.label.localeCompare(b.label,'zh-CN'));
  else if(sorts[lane.id]==='time') rows=[...rows].sort((a,b)=>Math.min(...a.records.map(r=>r.date.start??Infinity))-Math.min(...b.records.map(r=>r.date.start??Infinity)));
  return {...lane,rows:rows.map(row=>layoutRow(row,lane.id))};
}));
const autoLaneHeights=computed(()=>{
 const ids=renderedLanes.value.map(l=>l.id);
 const sizes=allocateLaneHeights(renderedLanes.value.map(lane=>lane.rows.reduce((sum,row)=>sum+row.height,0)),G.laneHeight);
 return fitPaneWeights(ids,Object.fromEntries(ids.map((id,i)=>[id,sizes[i]])),sizes,G.laneHeight);
});
const laneHeights=computed(()=>fitPaneWeights(renderedLanes.value.map(l=>l.id),panes.lanes,autoLaneHeights.value,G.laneHeight));
function beginResize(key){resizing.value=key;resizeSnapshot={...panes,lanes:panes.lanes?{...panes.lanes}:null,sizes:[...laneHeights.value]};}
function moveResize(key,delta){
 if(!resizeSnapshot)return;
 if(key.startsWith('lane:')){const i=Number(key.split(':')[1]);const sizes=resizeAdjacent(resizeSnapshot.sizes,i,delta);panes.lanes={...panes.lanes,...Object.fromEntries(renderedLanes.value.map((l,j)=>[l.id,sizes[j]]))};}
 else if(key==='sidebar')panes.sidebar=clamp(resizeSnapshot.sidebar-delta,420,620);
 else if(key==='undated')panes.undated=clamp(resizeSnapshot.undated-delta,ENCODING_MIN_WIDTH,320);
 else if(key==='ai')panes.ai=clamp(resizeSnapshot.ai-delta,170,Math.min(400,891-(correctionVisible.value?panes.correction:0)-160));
 else if(key==='correction')panes.correction=clamp(resizeSnapshot.correction-delta,280,Math.min(450,891-panes.ai-160));
}
function savePanes(){try{localStorage.setItem(LAYOUT_KEY,JSON.stringify(panes));}catch{}resizing.value='';resizeSnapshot=null;}
function cancelResize(){if(resizeSnapshot){const {sizes,...previous}=resizeSnapshot;Object.assign(panes,previous);}resizing.value='';resizeSnapshot=null;}
function resetPane(key){if(key.startsWith('lane:'))panes.lanes=null;else panes[key]=DEFAULT_LAYOUT[key];savePanes();}

const citationRows=computed(()=>selected.value?[...new Set([...(selected.value.evidenceKeys || [selected.value.key]),...(selected.value.contract?[selected.value.key]:[])])].flatMap(key=>(props.data.citations?.[key] || []).map(c=>({...c,reviewTimepointId:/^T\d+$/.test(key)?Number(key.slice(1)):null}))):[]);
const citations=computed(()=>{
 const event=selected.value?.contract;
 if(!event)return uniqueEvidenceCitations(citationRows.value);
 const ids=new Set(normalizeTimelineEvent(event).event_evidence_ids.map(Number));
 const direct=props.data.citations?.[selected.value.key] || [];
 return uniqueEvidenceCitations([...citationRows.value.filter(c=>ids.has(Number(c.id))),...direct]);
});
const reviewFields=computed(()=>reviewFieldNames(selected.value?.contract || null));
// 机构状态写在来源时间点上（合同事件没有这个字段），在时间线详情里直接可改；存续起止只看它。
const lifecyclePoint=computed(()=>{
 const refs=(selected.value?.contract?.source_record_ids||[]).filter(item=>item?.table==='Timepoints'&&item.id!=null);
 const {id,count}=backingTimepointId(refs);
 // 多个来源时间点时列出编号与所属对象，配合“前往”按钮直接跳到那条时间点记录。
 const points=refs.map(item=>{
  const row=index.value.points.get(String(item.id));
  const entity=index.value.entities.get(String(row?.entity_id));
  return {id:item.id,label:`T${item.id}${entity?.title?`·${entity.title}`:''}${row?.time?`·${row.time}`:''}`};
 });
 if(!id)return {id:null,count,value:null,points};
 const row=index.value.points.get(String(id));
 return {id,count,value:row?.lifecycle_effect||null,points};
});
/** 跳到某条时间点记录：用「定位记录」同一套查找（可跨对象切换并选中）。 */
function locateTimepoint(id){
 if(id==null)return;
 locatorQuery.value=`T${id}`;
 locateRecord();
}
// 选中记录的主体实体（这条记录作用在哪个机构/官职上）。
const subjectEntity=computed(()=>{
 const contract=selected.value?.contract;
 return contract?index.value.entities.get(String(contract.entity_id))||null:null;
});
// 来源记录编号后面补上它自己所属的对象，避免只看到 T1090 这种编号不知道是谁。
const sourceRecordLabels=computed(()=>{
 const sources=selected.value?.contract?.source_record_ids || [];
 return sources.map(item=>{
  const prefix=item.table==='Timepoints'?'T':item.table==='Relationships'?'R':'V';
  const key=`${prefix}${item.id}`;
  if(item.table==='Timepoints'){
   const row=index.value.points.get(String(item.id));
   const title=index.value.entities.get(String(row?.entity_id))?.title;
   return title?`${key}（${title}）`:key;
  }
  if(item.table==='Relationships'){
   const relation=index.value.relationsById?.get(String(item.id));
   const source=index.value.entities.get(String(index.value.points.get(String(relation?.subject_id))?.entity_id));
   const target=index.value.entities.get(String(index.value.points.get(String(relation?.object_id))?.entity_id));
   if(source?.title||target?.title)return `${key}（${source?.title||'对象未载'} → ${target?.title||'对象未载'}）`;
  }
  return key;
 });
});
const citationEntries=computed(()=>citations.value.map(citation=>({citationId:citation.id,citation,state:citationStates[citationStateKey(citation)]})));
const relationEvidenceKeys=computed(()=>selected.value ? [...new Set([...(selected.value.evidenceKeys || []),...(selected.value.kind==='relation'?[`R${selected.value.sourceId ?? selected.value.id}`]:[])])].filter(key=>/^R\d+$/.test(key)) : []);
const relationOriginal=computed(()=>relationshipSourceOriginal(props.data,relationEvidenceKeys.value));
const relationEndpoints=computed(()=>{
 const ids=new Set();
 for(const key of relationEvidenceKeys.value){
  const relation=index.value.relationsById.get(key.slice(1));
  for(const pointId of [relation?.subject_id,relation?.object_id]){const point=index.value.points.get(String(pointId));if(point)ids.add(point.entity_id);}
 }
 for(const entity of [selected.value?.source,selected.value?.target])if(entity)ids.add(entity.id);
 if(selected.value?.counterpartId)ids.add(selected.value.counterpartId);
 if(relationEvidenceKeys.value.length)ids.add(focusId.value);
 return [...ids].map(id=>index.value.entities.get(String(id))).filter(Boolean).map(entity=>({id:entity.id,title:entity.title,page:props.data.dictionary?.[entity.title]?.page,imagePages:props.data.dictionary?.[entity.title]?.imagePages || [],text:dictionaryEntryText(props.data.dictionary?.[entity.title] || {})}));
});
const relationshipEntries=computed(()=>mergedRelationshipEntries(props.data,relationEvidenceKeys.value,relationEndpoints.value));
const sourceTitle=computed(()=>model.value.focus?.title || '');
const source=computed(()=>props.data.dictionary?.[sourceTitle.value] || {});
function entryOriginalText(entry){return [entry?.text || entry?.summary,...[['origin','职源与沿革'],['duty','职掌'],['composition','编制'],['children','下属机构'],['aliases','别称']].map(([k,title])=>entry?.[k]?`${title}：${entry[k]}`:'')].filter(Boolean).filter((v,i,a)=>a.indexOf(v)===i).join('\n\n');}
const originalText=computed(()=>entryOriginalText(source.value));
// 当前记录引文出处里与主体不同的词条，按出现顺序去重；出处没写词条名就不显示。
const evidenceEntryTitles=computed(()=>{
 const focusTitle=sourceTitle.value,out=[];
 for(const citation of citations.value){
  const title=citationEntryTitle(citation.citation);
  if(title && title!==focusTitle && !out.includes(title))out.push(title);
 }
 return out;
});
const evidenceEntries=computed(()=>evidenceEntryTitles.value.map(title=>{
 const entry=props.data.dictionary?.[title] ?? remoteEntries[title];
 return {title,page:entry?.page || '',imagePages:entry?.imagePages || [],text:entry?entryOriginalText(entry):'',missing:title in remoteEntries && remoteEntries[title]===null};
}));
watch(evidenceEntryTitles,(titles)=>{
 for(const title of titles){
  if(props.data.dictionary?.[title] || title in remoteEntries)continue;
  remoteEntries[title]=undefined;
  entryLoading.value=title;
  fetch(`/api/dictionary/entry?title=${encodeURIComponent(title)}`,{cache:'no-store'})
   .then(response=>response.ok?response.json():Promise.reject(new Error(String(response.status))))
   .then(payload=>{remoteEntries[title]=payload;})
   .catch(()=>{remoteEntries[title]=null;})
   .finally(()=>{if(entryLoading.value===title)entryLoading.value='';});
 }
},{immediate:true});
function emitState(mode='evolution',overrides={}){emit('state-change',{...props.initialState,viewMode:mode,selectedId:focusId.value,evolutionEntityIds:[focusId.value],selectedRange:selectedTimeRange.value || [currentYear.value,currentYear.value],timelineWindow:[...timelineWindow.value],timelineVisibility:{...visibility},timelineSelectionActive:selectionActive.value,selectedEvolutionItem:selected.value?{kind:selected.value.kind,id:selected.value.sourceId ?? selected.value.id,timeline_event_id:selected.value.contract?selected.value.id:null}:null,recordDetailsOpen:recordDetailsOpen.value,pendingOpen:pendingOpen.value,...overrides});}
function chooseEntity(id){focusId.value=id;selectedKey.value='';recordDetailsOpen.value=false;searchOpen.value=false;pendingOpen.value=false;for(const el of Object.values(laneScrolls))el?.scrollTo({top:0});emit('selection-change',null);emit('detail-entity-change',id);emitState();}
// 一键跳层级的目标：选中记录时取该记录所在行的对象（关系记录的对端，如三司勾院、三司使），
// 否则取当前焦点。编制行的对端是官职，同时带上这条编制关系的机构，层级图里就地展开该机构编制。
const hierarchyJumpTarget=computed(()=>{
  const record=selected.value;
  const id=record?.counterpartId ?? (record?.contract?.entity_id!=null?Number(record.contract.entity_id):null) ?? focusId.value;
  const entity=index.value?.entities?.get(String(id)) || model.value.focus;
  const institutionId=entity?.type==='官职' && record?.kind==='relation' && record.source?.type==='机构' ? record.source.id : null;
  return {id:entity?.id ?? focusId.value,title:entity?.title || '该机构',institutionId};
});
// 选中记录时 selectRecord 已把 currentYear 同步到记录年份，与顶部年份保持一致。
const hierarchyJumpYear=computed(()=>currentYear.value);
function jumpToHierarchyTarget(){
  const target=hierarchyJumpTarget.value;
  jumpToHierarchy(target.id,hierarchyJumpYear.value,target.institutionId);
}
function jumpToHierarchy(entityId, year, institutionId = null) {
  const targetId = entityId || focusId.value;
  const targetYear = Number.isFinite(Number(year)) ? Math.round(Number(year)) : currentYear.value;
  const targetEntity = index.value?.entities?.get(String(targetId)) || model.value.focus;
  const targetCategory = targetEntity?.category || model.value.focus?.category || '中央机构';
  emitState('hierarchy', {
    selectedId: targetId,
    selectedCategory: targetCategory,
    selectedRange: [targetYear, targetYear],
    timelineSelectionActive: true,
    // 一次性标记：层级画布挂载时据此换算所属机构并展开分支，不写入持久状态。
    hierarchyJump: { entityId: targetId, year: targetYear, institutionId },
  });
}
function navigate(mode){
  if (mode === 'hierarchy') {
    jumpToHierarchyTarget();
    return;
  }
  const focus = model.value.focus;
  const keepYear = buildYearSnapshot(props.data, currentYear.value).entityIds.has(focusId.value);
  emitState(mode, {
    timelineSelectionActive: keepYear,
    selectedCategory: focus?.category || props.initialState?.selectedCategory || '中央机构',
    compositionFocusId: mode === 'composition' && focus?.type === '机构' ? focus.id : null,
  });
}
function currentEventTime(r){return r.date.start==null?'时间未定':`${r.date.start}${r.date.end!==r.date.start?'—'+r.date.end:''}年`;}
function recordTitle(r){return `${r.key} · ${currentEventTime(r)}\n${r.description}\n${r.reason}\n${r.date.basis}${r.inheritedFrom?`\n承自 ${r.inheritedFrom.title}（${r.inheritedFrom.key}${r.inheritedFrom.year!=null?` · ${r.inheritedFrom.year}年`:''}：${r.inheritedFrom.description||'改名'}）`:''}${r.personnelEvidence?.source==='dictionary_definition'?`\n官吏性质待核：${r.personnelEvidence.title}词条，第${r.personnelEvidence.page}页，“${r.personnelEvidence.quotation}”`:''}`;}
function selectRecord(record){if(!record)return;if(selectedKey.value===record.key){recordDetailsOpen.value=false;clearYear();return;}recordDetailsOpen.value=true;selectedKey.value=record.key;if(record.date.start!=null && record.date.start>=960 && record.date.start<=1279){currentYear.value=Math.round((record.date.start+record.date.end)/2);selectionActive.value=true;}else{selectionActive.value=false;}pendingOpen.value=false;emit('selection-change',selectionForRecord(record));emitState();originalScroll.value?.scrollTo({top:0});}
// 关系事件两端涉及的其他对象（排除当前焦点），用于“前往 X 视图”。
const jumpTargets=computed(()=>{
 const focus=focusId.value,out=[];
 const push=entity=>{if(!entity||entity.id==null||entity.id===focus)return;if(out.some(item=>item.id===entity.id))return;out.push({id:entity.id,title:entity.title||`#${entity.id}`});};
 push(selected.value?.source);push(selected.value?.target);
 // 继承来的记录归原对象所有，编辑要回到原对象去改。
 if(selected.value?.ownerEntityId!=null)push(index.value.entities.get(String(selected.value.ownerEntityId)));
 const counterpart=selected.value?.counterpartId!=null?index.value.entities.get(String(selected.value.counterpartId)):null;
 push(counterpart);
 return out;
});
// 对面对象上的同一条记载：关系端点时间点若在该对象下有自己的合同事件，就一并选中它。
function mirrorEventKey(entityId){
 const sources=selected.value?.contract?.source_record_ids||[];
 for(const item of sources){
  if(item?.table!=='Timepoints')continue;
  const row=index.value.points.get(String(item.id));
  if(!row||Number(row.entity_id)!==Number(entityId))continue;
  const event=(props.data?.timelineEvents||[]).find(candidate=>String(candidate.source_key)===`T${item.id}`&&Number(candidate.entity_id)===Number(entityId));
  if(event)return `V${event.id}`;
 }
 return '';
}
function jumpToEntity(entityId){
 if(entityId==null||entityId===focusId.value)return;
 const from=index.value.entities.get(String(focusId.value));
 focusHistory.value=[...focusHistory.value,{id:focusId.value,title:from?.title||'上一对象',key:selectedKey.value||''}];
 const mirror=mirrorEventKey(entityId);
 chooseEntity(entityId);
 pendingLocateKey.value=mirror;
}
function backToPreviousFocus(){
 focusHistory.value=focusHistory.value.filter(item=>index.value.entities.has(String(item.id)));
 const last=focusHistory.value[focusHistory.value.length-1];
 if(!last)return;
 focusHistory.value=focusHistory.value.slice(0,-1);
 chooseEntity(last.id);
 pendingLocateKey.value=last.key||'';
}
function locateRecord(){
 const query=locatorQuery.value.trim();
 if(!query)return;
 locatorQuery.value='';
 const hit=findRecordByQuery(model.value.records,query);
 if(hit){aiMessage.value='';selectRecord(hit);return;}
 // 本对象没有这条记录：在全部契约事件里找，找到就切换对象再选中它。
 const global=findTimelineEventByQuery(props.data?.timelineEvents||[],query);
 if(global && global.entityId!=null && global.entityId!==focusId.value && index.value.entities.get(String(global.entityId))){
  pendingLocateKey.value=global.key;
  aiMessage.value='';
  chooseEntity(global.entityId);
  return;
 }
 if(global && global.entityId===focusId.value){aiMessage.value=`“${query}”在当前对象下未归类，请检查编号`;return;}
 aiMessage.value=`没有找到“${query}”对应的记录（可用编号 V/T/R 或事件关键词，会跨对象查找）`;
}
function showRow(row){if(row.records[0])selectRecord(row.records[0]);}
function setYear(year){selectedKey.value='';emit('selection-change',null);currentYear.value=Math.round(Math.max(960,Math.min(1279,Number(year)||960)));selectionActive.value=true;emitState();}
function clearYear(){selectionActive.value=false;selectedKey.value='';emit('selection-change',null);emitState();}
function setWindow(range){timelineWindow.value=normalizeWindow(range);emitState();}
function fitContent(){setWindow(fitWindow(model.value.records.filter(r=>r.lane && visibility[r.lane]).map(r=>r.date)));}
function toggleLayer(key){if(key!=='undated' && visibility[key] && Object.entries(visibility).filter(([k,v])=>k!=='undated' && v).length===1)return;visibility[key]=!visibility[key];emitState();}
function restoreCanvasState(state){timelineWindow.value=normalizeWindow(state.timelineWindow);Object.assign(visibility,{evolution:true,affiliation:true,staff:true,duty:true,undated:true},state.timelineVisibility);selectionActive.value=state.timelineSelectionActive!==false;recordDetailsOpen.value=state.recordDetailsOpen===true;pendingOpen.value=state.pendingOpen===true;focusId.value=state.selectedId;currentYear.value=state.selectedRange?.[0]||960;selectedKey.value=state.selectedEvolutionItem?.timeline_event_id?`V${state.selectedEvolutionItem.timeline_event_id}`:state.selectedEvolutionItem?`${state.selectedEvolutionItem.kind==='timepoint'?'T':'R'}${state.selectedEvolutionItem.id}`:'';emit('state-change',state);emit('detail-entity-change',focusId.value);}
defineExpose({restoreCanvasState,locateTimepoint});
function closeOverlays(){searchOpen.value=false;filterMenu.value='';sortMenu.value='';pendingOpen.value=false;}
function exportAudit(){if(!model.value.focus)return;const content={schema:'song-timeline-events/v1',entity:model.value.focus,counts:model.value.totals,intervals:model.value.lanes.flatMap(l=>l.rows.flatMap(row=>row.intervals.map(s=>({...s,lane:l.id,row:row.key})))),records:model.value.records.map(r=>({event:r.contract || null,source_table:r.kind==='timepoint'?'Timepoints':'Relationships',source_id:r.sourceId ?? r.id,lane:r.lane,auxiliary:!!r.auxiliary,review_status:r.review,reason:r.reason,date:r.date,personnel:r.personnel,personnel_evidence:r.personnelEvidence,interval_start_evidence:r.intervalStartEvidence,interval_reason:r.intervalReason,raw:r.raw,citations:props.data.citations?.[r.key] || []}))};const url=URL.createObjectURL(new Blob([JSON.stringify(content,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=`${model.value.focus.title}-泳道粗分类.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
const aiQuestion=ref('');
function explainSelected(){aiMessage.value=selected.value?`${selected.value.description}\n${selected.value.reason}\n${selected.value.date.basis}\n当前为待核记录。`:'请先在泳道中选择一条记录。';}
function proposeEdit(){if(!props.editMode)emit('toggle-edit');}
function sendQuestion(){aiMessage.value='自由问答尚未接入。当前可使用“核对图文”进行引文核验，或“提出修改”打开校订窗口。你的问题保留在输入框中。';}
const aiMessage=ref(''),reviewBusy=ref(false),reviewResult=ref(null);let reviewController=null;
const canReview=computed(()=>citations.value.some(c=>(selected.value?.contract || c.reviewTimepointId) && c.id && c.quotation));
const reviewSections=computed(()=>evidenceReviewSections(reviewResult.value));
function reviewEvidence(){recordDetailsOpen.value=true;aiMessage.value='请在原文引文旁点击“引文核验”，逐条查看已有核验结果或发起核验。';}
async function copyRecord(){if(!selected.value)return;try{await navigator.clipboard.writeText(JSON.stringify({key:selected.value.key,lane:selected.value.lane,reason:selected.value.reason,event:selected.value.contract || null,raw:selected.value.raw,citations:citations.value},null,2));aiMessage.value='已复制本条记录、粗分类依据和引用。';}catch{aiMessage.value='剪贴板不可用，可使用上方“导出分类表”。';}}
watch(()=>[selected.value?.key,selected.value?.date.start,selected.value?.date.end],(next,previous)=>{
 if(!next[0] || next[0]!==previous?.[0] || (next[1]===previous[1] && next[2]===previous[2]))return;
 selectionActive.value=next[1]!=null && next[1]>=960 && next[1]<=1279;
 if(selectionActive.value)currentYear.value=Math.round((next[1]+next[2])/2);
 emitState();
});
watch(model,(next,previous)=>{
 // 草稿可以移除当前对象或当前记录；同步清除详情，保留对象 ID 以便撤回草稿后恢复。
 focusHistory.value=focusHistory.value.filter(item=>index.value.entities.has(String(item.id)));
 if(!next.focus){
  selectedKey.value='';
  recordDetailsOpen.value=false;
  pendingOpen.value=false;
  pendingLocateKey.value='';
  emit('selection-change',null);
  emit('detail-entity-change',null);
  emitState('evolution',{selectedId:null,evolutionEntityIds:[],selectedEvolutionItem:null});
  return;
 }
 if(!previous?.focus){
  emit('detail-entity-change',next.focus.id);
  emitState();
 }
 if(selectedKey.value && !next.records.some(record=>record.key===selectedKey.value)){
  selectedKey.value='';
  recordDetailsOpen.value=false;
  emit('selection-change',null);
  emit('detail-entity-change',next.focus.id);
  emitState();
 }
 const key=pendingLocateKey.value;
 if(!key)return;
 pendingLocateKey.value='';
 const hit=model.value.records.find(record=>record.key===key);
 if(hit)selectRecord(hit);
});
watch(selectedKey,()=>{reviewController?.abort();reviewBusy.value=false;reviewResult.value=null;aiMessage.value='';});
const fontReady=ref(false);
let measureContext=null;
function measureLabel(text,fontSize=10){if(typeof document==='undefined')return text.length*fontSize;if(!measureContext)measureContext=document.createElement('canvas').getContext('2d');measureContext.font=`${fontSize}px TimelineFZ`;return measureContext.measureText(text).width;}
let observer;
onMounted(()=>{document.fonts.load('10px TimelineFZ').then(()=>{fontReady.value=true;});observer=new ResizeObserver(()=>{if(!host.value)return;scale.value=fitDesignCanvas(host.value.clientWidth,host.value.clientHeight).scale;});observer.observe(host.value);emit('detail-entity-change',focusId.value);emit('selection-change',selected.value?selectionForRecord(selected.value):null);emitState();});
onBeforeUnmount(()=>{observer?.disconnect();reviewController?.abort();});
</script>
<style scoped src="../styles/coarse-timeline.css"></style>
