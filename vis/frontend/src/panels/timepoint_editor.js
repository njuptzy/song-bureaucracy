/**
 * 左栏时间线记载（时间点）行内编辑表单：只负责绘制与收集表单值，
 * 草稿载荷由 domain/relation.js 的 buildTimepointEdit 构建，保存由宿主转交修订工作区。
 */
import {
  EVENT_TYPE_OPTIONS, LIFECYCLE_EFFECT_OPTIONS, DUTY_STATE_OPTIONS,
  TIMEPOINT_EDIT_FIELDS, INSTITUTION_TIMEPOINT_FIELDS, OFFICER_TIMEPOINT_FIELDS,
} from "../domain/relation.js";

const INK = '#563905', MUTED = '#918069';
const FIELD_LABELS = {
  time: '纪年', event: '事件', event_type: '事件类型', lifecycle_effect: '存废影响', duty_state: '职事状态',
  attr_category: '类别', attr_officer_type: '官员类型', attr_grade: '品级',
};
const MULTILINE = { event: 2 };

/**
 * 从时间点记录取出可编辑字段的初始表单值。
 * @param {object} point 时间点记录
 * @param {string} entityType 所属实体类型
 * @returns {object} 表单初值
 */
export function timepointFormValues(point, entityType) {
  const fields = [
    ...TIMEPOINT_EDIT_FIELDS,
    ...(entityType === '机构' ? INSTITUTION_TIMEPOINT_FIELDS : []),
    ...(entityType === '官职' ? OFFICER_TIMEPOINT_FIELDS : []),
  ];
  return Object.fromEntries(fields.map(key => [key, String((key === 'time' ? point?.time ?? point?.raw_time : point?.[key]) ?? '')]));
}

/**
 * 绘制一条记载的行内编辑表单。
 * @param {object} options
 * @param {Document} options.document 所属文档
 * @param {{ form: object, reason: string, error: string, saving: boolean, focusKey?: string }} options.state 编辑态（宿主持有，跨重绘保留）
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
  for (const key of Object.keys(state.form)) {
    let input;
    if (key === 'event_type' || key === 'lifecycle_effect' || key === 'duty_state') {
      input = control(key, html('select'));
      const options = key === 'event_type' ? EVENT_TYPE_OPTIONS : key === 'lifecycle_effect' ? LIFECYCLE_EFFECT_OPTIONS : DUTY_STATE_OPTIONS;
      const current = state.form[key];
      // 库里出现选项外的旧值时原样保留显示，不擅自改写
      for (const option of options.some(item => item.value === current) || !current ? options : [{ value: current, label: `${current}（未识别）` }, ...options]) {
        const element = html('option', '', option.label);
        element.value = option.value;
        input.appendChild(element);
      }
      input.value = current;
      input.addEventListener('change', () => { state.form[key] = input.value; });
    } else {
      input = control(key, MULTILINE[key] ? html('textarea') : html('input'));
      if (MULTILINE[key]) input.rows = MULTILINE[key];
      input.value = state.form[key];
      input.addEventListener('input', () => { state.form[key] = input.value; });
    }
    form.appendChild(row(FIELD_LABELS[key] || key, input));
  }
  const reason = control('reason', html('input'));
  reason.value = state.reason;
  reason.placeholder = '选填';
  reason.addEventListener('input', () => { state.reason = reason.value; });
  form.appendChild(row('理由', reason));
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
    const remove = textAction('删除这条记载', () => onDelete(), '#8c2f1c');
    remove.style.marginRight = 'auto';
    actions.appendChild(remove);
  }
  actions.appendChild(textAction('取消', () => onCancel?.()));
  actions.appendChild(textAction(state.saving ? '保存中…' : '存为草稿', () => onSave?.()));
  form.appendChild(actions);
  form.appendChild(html('p', `margin:4px 0 0;color:${MUTED};font-size:11px;`, locked
    ? '修订工作区当前锁定，暂不能保存。'
    : '存为草稿不写主库；在右栏“关系 · 草稿与恢复”里提交后才写入。'));
  if (state.focusKey) {
    const target = form.querySelector(`[data-field="${state.focusKey}"]`);
    if (target) queueMicrotask(() => { if (target.isConnected) target.focus({ preventScroll: true }); });
  }
  return form;
}
