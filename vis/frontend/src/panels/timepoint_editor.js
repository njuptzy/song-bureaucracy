import { label as translateLabel, t } from "../text/dict.js";
/**
 * 左栏时间线记载（时间点）行内编辑表单：只负责绘制与收集表单值，
 * 草稿载荷由 domain/relation.js 的 buildTimepointEdit 构建，保存由宿主转交修订工作区。
 */
import {
  CHANGE_REVIEW_STATUS_OPTIONS,
  DUTY_STATE_OPTIONS,
  EVENT_TYPE_LABELS,
  EVENT_TYPE_OPTIONS,
  LIFECYCLE_EFFECT_OPTIONS,
  OFFICER_TIMEPOINT_FIELDS,
  TIMEPOINT_EDIT_FIELDS,
} from "../domain/relation.js";
import {
  CHANGE_GROUPS,
  deriveChangeGroup,
  detectChangeTypeConflict,
  splitChangeTypes,
} from "../../../shared/change_taxonomy.js";

const INK = '#563905', MUTED = '#918069', WARN = '#9a493b';
const FIELD_LABELS = {
  time: '纪年',
  event: '事件',
  event_type: '事件类型',
  change_type: '变化细类',
  change_review_status: '核查状态',
  lifecycle_effect: '存废影响',
  duty_state: '职事状态',
  attr_category: '类别',
  attr_officer_type: '官员类型',
  attr_grade: '品级',
};
const MULTILINE = { event: 2 };
// 机构时间点直接以新分类体系（变化细类 + 核查状态）编辑，不再接入旧 event_type 下拉；
// 官职时间点沿用原字段。
const INSTITUTION_EDITOR_FIELDS = ['time', 'event', 'change_type', 'change_review_status', 'lifecycle_effect', 'duty_state', 'attr_category'];

/**
 * 从时间点记录取出可编辑字段的初始表单值。
 * @param {object} point 时间点记录
 * @param {string} entityType 所属实体类型
 * @returns {object} 表单初值
 */
export function timepointFormValues(point, entityType) {
  const fields = entityType === '机构'
    ? INSTITUTION_EDITOR_FIELDS
    : [
      ...TIMEPOINT_EDIT_FIELDS,
      ...(entityType === '官职' ? OFFICER_TIMEPOINT_FIELDS : []),
    ];
  const readValue = key => {
    if (key === 'time') return point?.time ?? point?.raw_time;
    if (key === 'event') return point?.event ?? point?.summary;
    if (key === 'attr_grade') return point?.attr_grade ?? point?.grade;
    if (key === 'attr_officer_type') return point?.attr_officer_type ?? point?.office_role ?? point?.personnel_track;
    return point?.[key];
  };
  return Object.fromEntries(fields.map(key => [key, String(readValue(key) ?? '')]));
}

/**
 * 绘制一条记载的行内编辑表单。
 * @param {object} options
 * @param {Document} options.document 所属文档
 * @param {{ form: object, reason: string, error: string, saving: boolean, focusKey?: string, legacyEventType?: string, originalChangeGroup?: string }} options.state 编辑态（宿主持有，跨重绘保留）
 * @param {boolean} options.locked 修订工作区锁定或忙碌时禁用
 * @param {() => void} options.onSave 存为草稿
 * @param {() => void} options.onCancel 取消编辑
 * @param {() => void} [options.onDelete] 删除这条记载（宿主负责确认）
 * @returns {HTMLElement} 表单根元素
 */
export function renderTimepointEditor({ document, state, locked = false, onSave, onCancel, onDelete }) {
  const html = (tag, style = '', text = null) => {
    const element = document.createElement(tag);
    if (style) element.setAttribute('style', style);
    if (text != null) element.textContent = text;
    return element;
  };
  const form = html('div', `margin:4px 0 2px;padding:6px 8px 8px;border:1px solid rgba(145,128,105,.6);font-size:12px;line-height:1.5;color:${INK};`);
  form.className = 'timepoint-editor';
  if (locked) {
    form.appendChild(html('p', `margin:0 0 6px;padding:3px 6px;border-left:2px solid ${WARN};background:rgba(154,73,59,.08);color:${WARN};font-size:11.5px;`,
      t('host.timepoint.editor.the_revision_workspace_is_locked_unlock_it_and_refresh_to_make_changes')));
  }
  // 表单在画布上：键盘、指针与点击都不能冒泡触发画布撤回、拖拽或时间线跳年
  for (const type of ['keydown', 'keyup', 'pointerdown', 'mousedown', 'click', 'dblclick', 'wheel']) {
    form.addEventListener(type, event => event.stopPropagation());
  }
  const disabled = locked || state.saving;
  const control = (key, element) => {
    element.disabled = disabled;
    element.dataset.field = key;
    element.setAttribute('style', `box-sizing:border-box;width:100%;min-width:0;font:inherit;color:${INK};background:transparent;border:0;border-bottom:1px solid rgba(145,128,105,.6);padding:1px 2px;resize:vertical;outline:none;`);
    element.addEventListener('focus', () => { state.focusKey = key; });
    return element;
  };
  const row = (labelText, input) => {
    const line = html('label', 'display:grid;grid-template-columns:56px minmax(0,1fr);align-items:baseline;gap:6px;margin-top:4px;');
    line.appendChild(html('span', `color:${MUTED};white-space:nowrap;`, labelText));
    line.appendChild(input);
    return line;
  };

  let statusSelect = null;
  const setStatus = (nextStatus) => {
    if (!('change_review_status' in state.form)) return;
    state.form.change_review_status = nextStatus;
    if (statusSelect) statusSelect.value = nextStatus;
  };

  for (const key of Object.keys(state.form)) {
    if (key === 'change_type') {
      const box = html('div', 'display:flex;flex-direction:column;gap:4px;min-width:0;');
      const chipsWrap = html('div', 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;min-height:20px;');
      const groupHint = html('div', `font-size:11px;color:${MUTED};line-height:1.4;`);
      const conflictHint = html('div', `font-size:11px;color:${WARN};line-height:1.4;display:none;`);
      const picker = control(key, html('select'));

      const renderChangeTypeState = () => {
        const tokens = splitChangeTypes(state.form.change_type);
        chipsWrap.replaceChildren();
        if (!tokens.length) {
          const legacyLabel = state.legacyEventType && state.legacyEventType !== 'record'
            ? t('host.editor.legacy_status', {type: translateLabel(EVENT_TYPE_LABELS[state.legacyEventType] || state.legacyEventType)})
            : '';
          chipsWrap.appendChild(html('span', `font-size:11px;color:${MUTED};`, t('host.editor.no_subtype', {legacy:legacyLabel})));
        } else {
          for (const token of tokens) {
            const chip = html('span', `display:inline-flex;align-items:center;gap:3px;background:${token === '待核' ? WARN : token === '非变化' ? '#918069' : INK};color:#f5f3ec;font-size:11px;line-height:17px;padding:0 5px;border-radius:2px;`);
            chip.appendChild(document.createTextNode(translateLabel(token)));
            const removeBtn = html('button', 'border:0;padding:0 1px;background:none;color:inherit;font:inherit;cursor:pointer;line-height:1;opacity:.85;', '×');
            removeBtn.type = 'button';
            removeBtn.disabled = disabled;
            removeBtn.title = t('host.editor.remove_tag', {type:translateLabel(token)});
            removeBtn.addEventListener('click', (event) => {
              event.preventDefault();
              event.stopPropagation();
              const next = tokens.filter(item => item !== token);
              state.form.change_type = next.join('、');
              if (!next.length) setStatus('');
              else if (next.every(item => item === '非变化' || item === '类外')) setStatus('非变化');
              else if (next.some(item => item === '待核' || item === '未细分')) setStatus('待核');
              else setStatus('已归类');
              renderChangeTypeState();
            });
            chip.appendChild(removeBtn);
            chipsWrap.appendChild(chip);
          }
        }
        const derivedGroup = deriveChangeGroup(tokens, { fallbackGroup: state.originalChangeGroup || '' });
        groupHint.textContent = derivedGroup ? t('host.editor.assigned', {group:translateLabel(derivedGroup)}) : t('host.timepoint.editor.assigned_category_none_general_record');
        const conflict = detectChangeTypeConflict(tokens);
        if (conflict) {
          conflictHint.style.display = 'block';
          conflictHint.textContent = conflict.message;
        } else {
          conflictHint.style.display = 'none';
          conflictHint.textContent = '';
        }
      };

      const placeholder = html('option', '', t('host.timepoint.editor.add_or_change_subtype'));
      placeholder.value = '';
      picker.appendChild(placeholder);
      for (const group of CHANGE_GROUPS) {
        const optgroup = document.createElement('optgroup');
        optgroup.label = translateLabel(group.label);
        for (const subtype of group.subtypes) {
          const opt = html('option', '', translateLabel(subtype));
          opt.value = subtype;
          optgroup.appendChild(opt);
        }
        picker.appendChild(optgroup);
      }
      const specialGroup = document.createElement('optgroup');
      specialGroup.label = t('host.timepoint.editor.status_and_reset');
      for (const [val, label] of [['非变化', t('host.timepoint.editor.no_change_excluded_from_evolution')], ['待核', t('host.timepoint.editor.needs_review_uncertain')], ['__clear__', t('host.timepoint.editor.clear_subtype_general_record')]]) {
        const opt = html('option', '', label);
        opt.value = val;
        specialGroup.appendChild(opt);
      }
      picker.appendChild(specialGroup);
      picker.addEventListener('change', () => {
        const picked = picker.value;
        picker.value = '';
        if (!picked) return;
        if (picked === '__clear__') {
          state.form.change_type = '';
          setStatus('');
        } else if (picked === '非变化' || picked === '待核') {
          state.form.change_type = picked;
          setStatus(picked);
        } else {
          const base = splitChangeTypes(state.form.change_type)
            .filter(item => !['非变化', '类外', '待核', '未细分'].includes(item));
          if (!base.includes(picked)) base.push(picked);
          state.form.change_type = base.join('、');
          setStatus('已归类');
        }
        renderChangeTypeState();
      });

      renderChangeTypeState();
      box.appendChild(chipsWrap);
      box.appendChild(picker);
      box.appendChild(groupHint);
      box.appendChild(conflictHint);

      const line = html('div', 'display:grid;grid-template-columns:56px minmax(0,1fr);align-items:start;gap:6px;margin-top:4px;');
      line.appendChild(html('span', `color:${MUTED};white-space:nowrap;padding-top:2px;`, translateLabel(FIELD_LABELS[key])));
      line.appendChild(box);
      form.appendChild(line);
      continue;
    }

    let input;
    if (key === 'event_type' || key === 'lifecycle_effect' || key === 'duty_state' || key === 'change_review_status') {
      input = control(key, html('select'));
      const options = key === 'event_type' ? EVENT_TYPE_OPTIONS
        : key === 'lifecycle_effect' ? LIFECYCLE_EFFECT_OPTIONS
        : key === 'duty_state' ? DUTY_STATE_OPTIONS
        : CHANGE_REVIEW_STATUS_OPTIONS;
      const current = state.form[key];
      // 库里出现选项外的旧值时原样保留显示，不擅自改写
      for (const option of options.some(item => item.value === current) || !current ? options : [{ value: current, label: t('host.editor.unknown', {value:current}) }, ...options]) {
        const element = html('option', '', translateLabel(option.label));
        element.value = option.value;
        input.appendChild(element);
      }
      input.value = current;
      input.addEventListener('change', () => { state.form[key] = input.value; });
      if (key === 'change_review_status') statusSelect = input;
    } else {
      input = control(key, MULTILINE[key] ? html('textarea') : html('input'));
      if (MULTILINE[key]) input.rows = MULTILINE[key];
      input.value = state.form[key];
      input.addEventListener('input', () => { state.form[key] = input.value; });
    }
    form.appendChild(row(translateLabel(FIELD_LABELS[key] || key), input));
  }
  const reason = control('reason', html('input'));
  reason.value = state.reason;
  reason.placeholder = t('host.timepoint.editor.optional');
  reason.addEventListener('input', () => { state.reason = reason.value; });
  form.appendChild(row(t('host.timepoint.editor.reason'), reason));
  if (state.error) form.appendChild(html('p', 'margin:6px 0 0;color:#8c2f1c;', state.error));
  const actions = html('div', 'display:flex;justify-content:flex-end;align-items:baseline;gap:14px;margin-top:8px;');
  const textAction = (text, onClick, hover = INK) => {
    const button = html('button', `border:0;padding:0;background:none;font:inherit;color:${MUTED};border-bottom:1px dotted ${MUTED};cursor:pointer;`, text);
    button.type = 'button';
    button.disabled = disabled;
    button.addEventListener('mouseenter', () => { button.style.color = hover; button.style.borderBottomStyle = 'solid'; });
    button.addEventListener('mouseleave', () => { button.style.color = MUTED; button.style.borderBottomStyle = 'dotted'; });
    button.addEventListener('click', onClick);
    return button;
  };
  if (onDelete) {
    const remove = textAction(t('host.timepoint.editor.delete_this_record'), () => onDelete(), '#8c2f1c');
    remove.style.marginRight = 'auto';
    actions.appendChild(remove);
  }
  actions.appendChild(textAction(t('host.timepoint.editor.cancel'), () => onCancel?.()));
  actions.appendChild(textAction(state.saving ? t('host.timepoint.editor.saving') : t('host.timepoint.editor.save_draft'), () => onSave?.()));
  form.appendChild(actions);
  form.appendChild(html('p', `margin:4px 0 0;color:${MUTED};font-size:11px;`, locked
    ? t('host.timepoint.editor.the_revision_workspace_is_locked_saving_is_unavailable')
    : t('host.timepoint.editor.to_publish_the_draft_commit_it_under_relationships_drafts_and_recovery_in_the_right_sidebar')));
  if (state.focusKey) {
    const target = form.querySelector(`[data-field="${state.focusKey}"]`);
    if (target) queueMicrotask(() => { if (target.isConnected) target.focus({ preventScroll: true }); });
  }
  return form;
}
