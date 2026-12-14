/**
 * 机构演变变化统一分类表（对应《宋代官制可视化》Google Doc「机构演变分类」）。
 * 前后端、批量判定导出与界面筛选共用此表，避免多处硬编码别名。
 */

export const CHANGE_GROUPS = [
  {
    id: 'lifecycle',
    label: '存废变化',
    subtypes: ['始置', '罢废', '复置', '名存实废'],
  },
  {
    id: 'identity',
    label: '改名与改置',
    subtypes: ['改名', '改置'],
  },
  {
    id: 'split',
    label: '分拆',
    subtypes: ['分出独立机构', '整体拆分为新机构'],
  },
  {
    id: 'merge',
    label: '合并',
    subtypes: ['并入既有机构', '合成新机构'],
  },
  {
    id: 'affiliation',
    label: '隶属变化',
    subtypes: ['改隶', '转为独立', '划为下属', '多头统属／兼管'],
  },
  {
    id: 'duty',
    label: '职责与职掌变化',
    subtypes: ['职事转入', '职事转出', '职掌扩大', '职掌收窄'],
  },
  {
    id: 'staffing',
    label: '编制变化',
    subtypes: ['增置职位', '省罢职位', '员额增减', '改为兼领', '官职改称', '职位合并', '职位分拆'],
  },
];

export const CHANGE_SUBTYPES = CHANGE_GROUPS.flatMap(group => group.subtypes);
export const CANONICAL_SUBTYPE_TO_GROUP = Object.fromEntries(
  CHANGE_GROUPS.flatMap(group => group.subtypes.map(subtype => [subtype, group.label])),
);

export const CHANGE_GROUP_ORDER = [
  ...CHANGE_GROUPS.map(group => group.label),
  '待核',
  '非变化',
];

export const REVIEW_STATES = ['已归类', '待核', '未判定', '非变化'];

/**
 * 对齐《09_官制演变建模与视觉编码规范.md》的 4 轴 × 25 项标准演变细类＋正交存续态（供新版原子算子与统计表共用）。
 * - 原地暂罢复设归入 #1 设置（Remove + Add），暂并他司复分归入 #7 并入 + #4 分出；
 * - 新设下属机构由 #1 设置 + #10 划为下属正交组合表达（不再单列跨轴 #06）；
 * - 源死分并入一个或多个既有机构统一归 #7 并入既有机构，源活划转业务统一归 #15 机构职事移交。
 */
export const FORMAL_TAXONOMY_25 = [
  { code: 1, axis: 'A', group: '存废变化', type: '设置' },
  { code: 2, axis: 'A', group: '存废变化', type: '罢废' },
  { code: 3, axis: 'A', group: '改名与改置', type: '机构改置' },
  { code: 4, axis: 'A', group: '分拆', type: '分出独立机构' },
  { code: 5, axis: 'A', group: '分拆', type: '整体拆分为新机构' },
  { code: 6, axis: 'A', group: '编制变化', type: '职位分拆' },
  { code: 7, axis: 'A', group: '合并', type: '并入既有机构' },
  { code: 8, axis: 'A', group: '合并', type: '合成新机构' },
  { code: 9, axis: 'A', group: '编制变化', type: '职位合并' },
  { code: 10, axis: 'B', group: '隶属变化', type: '划为下属' },
  { code: 11, axis: 'B', group: '隶属变化', type: '转为独立' },
  { code: 12, axis: 'B', group: '隶属变化', type: '改隶' },
  { code: 13, axis: 'B', group: '隶属变化', type: '多头统属／兼管' },
  { code: 14, axis: 'C', group: '职责与职掌变化', type: '机构职事增减' },
  { code: 15, axis: 'C', group: '职责与职掌变化', type: '机构职事移交与共掌' },
  { code: 16, axis: 'C', group: '职责与职掌变化', type: '官职职事增减' },
  { code: 17, axis: 'C', group: '职责与职掌变化', type: '官职职事移交与共掌' },
  { code: 18, axis: 'C', group: '编制变化', type: '增置职位' },
  { code: 19, axis: 'C', group: '编制变化', type: '省罢职位' },
  { code: 20, axis: 'C', group: '编制变化', type: '官职兼领与复专' },
  { code: 21, axis: 'C', group: '编制变化', type: '官职归属变更' },
  { code: 22, axis: 'D', group: '改名与改置', type: '机构改名' },
  { code: 23, axis: 'D', group: '编制变化', type: '官职改称' },
  { code: 24, axis: 'D', group: '编制变化', type: '员额增减' },
  { code: 25, axis: 'D', group: '编制变化', type: '官职品级与性质类别变更' },
];
export const FORMAL_TAXONOMY_30 = FORMAL_TAXONOMY_25;
export const FORMAL_TAXONOMY_31 = FORMAL_TAXONOMY_25;

export const ORTHOGONAL_LIFECYCLE_STATES = ['名存实废'];

/** 进入「变化识别」面板的关系类型白名单，排除编制隶属、上下级机构、统称与实例等非演变边。 */
export const CHANGE_RELATION_TYPES = new Set(['前后演变', '兼管', '官职兼任官职']);

/** 主库 Timepoints.event_type 对应的中文标签。 */
export const CHANGE_EVENT_LABELS = {
  establish: '始置',
  restore: '复置',
  abolish: '罢废',
  rename: '改名',
  reorganize: '改置',
  split: '分拆',
  merge: '合并',
  incorporate: '并入',
  affiliation_change: '改隶',
  duty_transfer: '职事移交',
  duty_change: '职掌变化',
  staffing_change: '编制变化',
};

const CANONICAL_MAP = new Map([
  // 1. 存废变化
  ['设置', { group: '存废变化', type: '始置', coarse: false }],
  ['始置', { group: '存废变化', type: '始置', coarse: false }],
  ['establish', { group: '存废变化', type: '始置', coarse: false }],
  ['罢废', { group: '存废变化', type: '罢废', coarse: false }],
  ['abolish', { group: '存废变化', type: '罢废', coarse: false }],
  ['复置', { group: '存废变化', type: '复置', coarse: false }],
  ['restore', { group: '存废变化', type: '复置', coarse: false }],
  ['名存实废', { group: '存废变化', type: '名存实废', coarse: false }],
  ['empty_shell', { group: '存废变化', type: '名存实废', coarse: false }],

  // 2. 改名与改置
  ['改名', { group: '改名与改置', type: '改名', coarse: false }],
  ['改称', { group: '改名与改置', type: '改名', coarse: false }],
  ['演变·改称', { group: '改名与改置', type: '改名', coarse: false }],
  ['rename', { group: '改名与改置', type: '改名', coarse: false }],
  ['改置', { group: '改名与改置', type: '改置', coarse: false }],
  ['演变·改置', { group: '改名与改置', type: '改置', coarse: false }],
  ['改置·前身', { group: '改名与改置', type: '改置', coarse: false }],
  ['改置·后继', { group: '改名与改置', type: '改置', coarse: false }],
  ['reorganize', { group: '改名与改置', type: '未细分', coarse: true }],

  // 3. 分拆
  ['分出独立机构', { group: '分拆', type: '分出独立机构', coarse: false }],
  ['分出独立', { group: '分拆', type: '分出独立机构', coarse: false }],
  ['分拆·分出独立·母体', { group: '分拆', type: '分出独立机构', coarse: false }],
  ['分拆·分出独立·新生', { group: '分拆', type: '分出独立机构', coarse: false }],
  ['分设下属机构', { group: '隶属变化', type: '划为下属', coarse: false }],
  ['分设下属', { group: '隶属变化', type: '划为下属', coarse: false }],
  ['分拆·分设下属·母体', { group: '隶属变化', type: '划为下属', coarse: false }],
  ['分拆·分设下属·新生', { group: '隶属变化', type: '划为下属', coarse: false }],
  ['整体拆分为新机构', { group: '分拆', type: '整体拆分为新机构', coarse: false }],
  ['整体拆分为另一机构', { group: '分拆', type: '整体拆分为新机构', coarse: false }],
  ['一分为几', { group: '分拆', type: '整体拆分为新机构', coarse: false }],
  ['分拆·一分为几·母体', { group: '分拆', type: '整体拆分为新机构', coarse: false }],
  ['分拆·一分为几·新生', { group: '分拆', type: '整体拆分为新机构', coarse: false }],
  ['分拆', { group: '分拆', type: '未细分', coarse: true }],
  ['演变·分拆', { group: '分拆', type: '未细分', coarse: true }],
  ['split', { group: '分拆', type: '未细分', coarse: true }],
  ['分拆·待核·母体', { group: '分拆', type: '未细分', coarse: true }],
  ['分拆·待核·新生', { group: '分拆', type: '未细分', coarse: true }],

  // 4. 合并
  ['并入既有机构', { group: '合并', type: '并入既有机构', coarse: false }],
  ['并入既有', { group: '合并', type: '并入既有机构', coarse: false }],
  ['演变·并入', { group: '合并', type: '并入既有机构', coarse: false }],
  ['合并·并入既有·送出', { group: '合并', type: '并入既有机构', coarse: false }],
  ['合并·并入既有·接收', { group: '合并', type: '并入既有机构', coarse: false }],
  ['并入', { group: '合并', type: '未细分', coarse: true }],
  ['incorporate', { group: '合并', type: '未细分', coarse: true }],
  ['部分并入', { group: '合并', type: '并入既有机构', coarse: false }],
  ['合并·部分并入·送出', { group: '合并', type: '并入既有机构', coarse: false }],
  ['合成新机构', { group: '合并', type: '合成新机构', coarse: false }],
  ['合成另一机构', { group: '合并', type: '合成新机构', coarse: false }],
  ['演变·合并', { group: '合并', type: '合成新机构', coarse: false }],
  ['合并·合成新机构·送出', { group: '合并', type: '合成新机构', coarse: false }],
  ['合并·合成新机构·新生', { group: '合并', type: '合成新机构', coarse: false }],
  ['合并', { group: '合并', type: '未细分', coarse: true }],
  ['merge', { group: '合并', type: '未细分', coarse: true }],
  ['合并·待核·送出', { group: '合并', type: '未细分', coarse: true }],
  ['合并·待核·接收', { group: '合并', type: '未细分', coarse: true }],
  ['合并·待核·新生', { group: '合并', type: '未细分', coarse: true }],

  // 5. 隶属变化
  ['改隶', { group: '隶属变化', type: '改隶', coarse: false }],
  ['隶属·改隶', { group: '隶属变化', type: '改隶', coarse: false }],
  ['affiliation_change', { group: '隶属变化', type: '未细分', coarse: true }],
  ['转为独立', { group: '隶属变化', type: '转为独立', coarse: false }],
  ['隶属·独立', { group: '隶属变化', type: '转为独立', coarse: false }],
  ['划为下属', { group: '隶属变化', type: '划为下属', coarse: false }],
  ['隶属·降为下属', { group: '隶属变化', type: '划为下属', coarse: false }],
  ['多头统属／兼管', { group: '隶属变化', type: '多头统属／兼管', coarse: false }],
  ['多头统属/兼管', { group: '隶属变化', type: '多头统属／兼管', coarse: false }],
  ['多头统属', { group: '隶属变化', type: '多头统属／兼管', coarse: false }],
  ['隶属·多头统属', { group: '隶属变化', type: '多头统属／兼管', coarse: false }],
  ['兼管', { group: '隶属变化', type: '多头统属／兼管', coarse: false }],

  // 6. 职责与职掌变化
  ['职事转入', { group: '职责与职掌变化', type: '职事转入', coarse: false }],
  ['职事·转入', { group: '职责与职掌变化', type: '职事转入', coarse: false }],
  ['职事转出', { group: '职责与职掌变化', type: '职事转出', coarse: false }],
  ['职事·转出', { group: '职责与职掌变化', type: '职事转出', coarse: false }],
  ['职掌扩大', { group: '职责与职掌变化', type: '职掌扩大', coarse: false }],
  ['职事·职掌扩大', { group: '职责与职掌变化', type: '职掌扩大', coarse: false }],
  ['职掌收窄', { group: '职责与职掌变化', type: '职掌收窄', coarse: false }],
  ['职事·职掌收窄', { group: '职责与职掌变化', type: '职掌收窄', coarse: false }],
  ['职事移交', { group: '职责与职掌变化', type: '未细分', coarse: true }],
  ['职掌·移交', { group: '职责与职掌变化', type: '未细分', coarse: true }],
  ['duty_transfer', { group: '职责与职掌变化', type: '未细分', coarse: true }],
  ['职掌变化', { group: '职责与职掌变化', type: '未细分', coarse: true }],
  ['duty_change', { group: '职责与职掌变化', type: '未细分', coarse: true }],

  // 7. 编制变化
  ['增置职位', { group: '编制变化', type: '增置职位', coarse: false }],
  ['编制·增置职位', { group: '编制变化', type: '增置职位', coarse: false }],
  ['省罢职位', { group: '编制变化', type: '省罢职位', coarse: false }],
  ['编制·省罢职位', { group: '编制变化', type: '省罢职位', coarse: false }],
  ['员额增减', { group: '编制变化', type: '员额增减', coarse: false }],
  ['编制·员额增减', { group: '编制变化', type: '员额增减', coarse: false }],
  ['改为兼领', { group: '编制变化', type: '改为兼领', coarse: false }],
  ['编制·改为兼领', { group: '编制变化', type: '改为兼领', coarse: false }],
  ['官职改称', { group: '编制变化', type: '官职改称', coarse: false }],
  ['编制·官职改称', { group: '编制变化', type: '官职改称', coarse: false }],
  ['官职改名', { group: '编制变化', type: '官职改称', coarse: false }],
  ['职位合并', { group: '编制变化', type: '职位合并', coarse: false }],
  ['编制·职位合并', { group: '编制变化', type: '职位合并', coarse: false }],
  ['官职合并', { group: '编制变化', type: '职位合并', coarse: false }],
  ['职位分拆', { group: '编制变化', type: '职位分拆', coarse: false }],
  ['编制·职位分拆', { group: '编制变化', type: '职位分拆', coarse: false }],
  ['官职分拆', { group: '编制变化', type: '职位分拆', coarse: false }],
  ['编制变化', { group: '编制变化', type: '未细分', coarse: true }],
  ['staffing_change', { group: '编制变化', type: '未细分', coarse: true }],

  // 8. 新版 25 细类标准命名（及已移除旧细类兼容回退）向现有 7 大类兼容映射
  ['机构改名', { group: '改名与改置', type: '改名', coarse: false }],
  ['机构改置', { group: '改名与改置', type: '改置', coarse: false }],
  ['职位改置', { group: '编制变化', type: '官职改称', coarse: false }],
  ['职事分掌', { group: '职责与职掌变化', type: '职掌扩大', coarse: false }],
  ['职事合掌', { group: '职责与职掌变化', type: '职掌扩大', coarse: false }],
  ['官职内部上下级改隶', { group: '隶属变化', type: '官职内部上下级改隶', coarse: false }],
  ['机构职事增减', { group: '职责与职掌变化', type: '机构职事增减', coarse: false }],
  ['机构职事移交与共掌', { group: '职责与职掌变化', type: '机构职事移交与共掌', coarse: false }],
  ['官职职事增减', { group: '职责与职掌变化', type: '官职职事增减', coarse: false }],
  ['官职职事移交与共掌', { group: '职责与职掌变化', type: '官职职事移交与共掌', coarse: false }],
  ['官职兼领与复专', { group: '编制变化', type: '改为兼领', coarse: false }],
  ['官职兼领与兼任', { group: '编制变化', type: '改为兼领', coarse: false }],
  ['官职归属变更', { group: '编制变化', type: '官职归属变更', coarse: false }],
  ['定额方式变化', { group: '编制变化', type: '员额增减', coarse: false }],
  ['品级变化', { group: '编制变化', type: '官职品级与性质类别变更', coarse: false }],
  ['制度性质变化', { group: '编制变化', type: '官职品级与性质类别变更', coarse: false }],
  ['机构兼管变化', { group: '隶属变化', type: '多头统属／兼管', coarse: false }],
  ['多头统属变化', { group: '隶属变化', type: '多头统属／兼管', coarse: false }],
  ['品级与性质类别变更', { group: '编制变化', type: '官职品级与性质类别变更', coarse: false }],
  ['官职品级与性质类别变更', { group: '编制变化', type: '官职品级与性质类别变更', coarse: false }],

  // 9. 非变化与待核
  ['非变化', { group: '非变化', type: '非变化', coarse: false }],
  ['类外', { group: '非变化', type: '类外', coarse: false }],
  ['待核', { group: '待核', type: '待核', coarse: true }],
  ['请求或校验失败', { group: '待核', type: '待核', coarse: true }],
]);

/**
 * 将来自模型批量判定、旧关系判定、change_facts.py 或数据库原字段的类别统一映射到标准 7 大类与细类。
 */
export function normalizeChangeType(rawType) {
  const text = String(rawType ?? '').trim();
  if (!text) return { group: '待核', type: '待核', coarse: true };

  const exact = CANONICAL_MAP.get(text);
  if (exact) return { ...exact };

  if (text.startsWith('不是变化·')) {
    return { group: '非变化', type: '非变化', coarse: false };
  }
  if (text.startsWith('待核')) {
    return { group: '待核', type: '待核', coarse: true };
  }
  if (text.startsWith('演变·')) {
    const stripped = text.slice(3);
    const mapped = CANONICAL_MAP.get(stripped);
    if (mapped) return { ...mapped };
  }

  return { group: '待核', type: text, coarse: true };
}

/**
 * 将主库 Timepoints.event_type 映射为标准大类与细类（用于尚未经模型复核的数据库原字段）。
 */
export function normalizeEventType(eventType) {
  const key = String(eventType ?? '').trim();
  const mapped = CANONICAL_MAP.get(key);
  if (mapped) return { ...mapped };
  return { group: '待核', type: CHANGE_EVENT_LABELS[key] || key || '待核', coarse: true };
}

/**
 * 将主库 Relationships 的 (relationType, relationSubtype) 映射为标准大类与细类。
 */
export function normalizeRelationType(relationType, relationSubtype) {
  const sub = String(relationSubtype ?? '').trim();
  if (sub) {
    const mapped = CANONICAL_MAP.get(sub);
    if (mapped) return { ...mapped };
  }
  const rel = String(relationType ?? '').trim();
  if (rel === '兼管') return { group: '隶属变化', type: '多头统属／兼管', coarse: false };
  if (rel === '前后演变') return { group: '待核', type: '前后演变', coarse: true };
  return { group: '待核', type: rel || '待核', coarse: true };
}

/** 标准细类 → 底层 Timepoints.event_type 兼容映射（机构编辑只选细类时自动保持旧列同步）。 */
export const SUBTYPE_TO_EVENT_TYPE = {
  始置: 'establish',
  复置: 'restore',
  罢废: 'abolish',
  名存实废: 'record',
  改名: 'rename',
  改置: 'reorganize',
  分出独立机构: 'split',
  分设下属机构: 'split',
  整体拆分为新机构: 'split',
  并入既有机构: 'incorporate',
  部分并入: 'incorporate',
  合成新机构: 'merge',
  改隶: 'affiliation_change',
  转为独立: 'affiliation_change',
  划为下属: 'affiliation_change',
  '多头统属／兼管': 'affiliation_change',
  职事转入: 'duty_transfer',
  职事转出: 'duty_transfer',
  职掌扩大: 'duty_transfer',
  职掌收窄: 'duty_transfer',
  增置职位: 'staffing_change',
  省罢职位: 'staffing_change',
  员额增减: 'staffing_change',
  改为兼领: 'staffing_change',
  官职改称: 'staffing_change',
  职位合并: 'staffing_change',
  职位分拆: 'staffing_change',
  非变化: 'record',
  类外: 'record',
};

/** 标准细类 → 底层 Relationships.relation_subtype 兼容映射（前后演变用）。 */
export const SUBTYPE_TO_RELATION_SUBTYPE = {
  改名: '演变·改称',
  改置: '演变·改置',
  分出独立机构: '演变·分拆',
  分设下属机构: '演变·分拆',
  整体拆分为新机构: '演变·分拆',
  合成新机构: '演变·合并',
  并入既有机构: '演变·并入',
  部分并入: '演变·并入',
  职事转入: '职掌·移交',
  职事转出: '职掌·移交',
  职掌扩大: '职掌·移交',
  职掌收窄: '职掌·移交',
};

export const TERMINATING_CHANGE_TYPES = new Set([
  '罢废', '改置', '并入既有机构', '合成新机构', '整体拆分为新机构',
]);

export const CONTINUING_CHANGE_TYPES = new Set([
  '分出独立机构',
  '改隶', '转为独立', '划为下属', '多头统属／兼管',
  '职事转入', '职事转出', '职掌扩大', '职掌收窄',
  '增置职位', '省罢职位', '员额增减', '改为兼领', '官职改称', '职位合并', '职位分拆',
]);

/** 按顿号/逗号/分号拆分多值变化细类或大类并去重保序。 */
export function splitChangeTypes(raw) {
  const result = [];
  for (const part of String(raw ?? '').trim().split(/[、，,;；]+/)) {
    const cleaned = part.trim();
    if (cleaned && !result.includes(cleaned)) result.push(cleaned);
  }
  return result;
}

/**
 * 严格解析人工编辑输入的变化细类（单选或顿号多选），派算规范 `change_group`、规范 `change_type` 与建议核查状态。
 * @param {string|string[]|null|undefined} raw
 * @param {{ fallbackGroup?: string }} [options]
 * @returns {{ group: string, type: string, tokens: string[], suggestedStatus: string }}
 */
export function parseEditableChangeTypes(raw, { fallbackGroup = '' } = {}) {
  const rawTokens = Array.isArray(raw)
    ? [...new Set(raw.map(item => String(item ?? '').trim()).filter(Boolean))]
    : splitChangeTypes(raw);
  if (!rawTokens.length) return { group: '', type: '', tokens: [], suggestedStatus: '' };

  const groups = [];
  const types = [];
  let anyPending = false;
  let allNonChange = true;
  const validGroups = new Set(CHANGE_GROUP_ORDER);

  for (const token of rawTokens) {
    let group;
    let type;
    let coarse = false;
    if (Object.hasOwn(CANONICAL_SUBTYPE_TO_GROUP, token)) {
      group = CANONICAL_SUBTYPE_TO_GROUP[token];
      type = token;
    } else if (token === '非变化' || token === '类外') {
      group = '非变化';
      type = token;
    } else if (token === '待核') {
      group = '待核';
      type = '待核';
      coarse = true;
    } else if (token === '未细分') {
      const prevGroups = splitChangeTypes(fallbackGroup).filter(g => validGroups.has(g));
      group = prevGroups[0] || '待核';
      type = '未细分';
      coarse = true;
    } else if (CANONICAL_MAP.has(token)) {
      ({ group, type, coarse } = CANONICAL_MAP.get(token));
    } else {
      throw new Error(`无效的变化细类：${token}`);
    }
    if (!groups.includes(group)) groups.push(group);
    if (!types.includes(type)) types.push(type);
    if (group !== '非变化') allNonChange = false;
    if (group === '待核' || coarse) anyPending = true;
  }

  if (allNonChange) {
    return { group: '非变化', type: types.join('、'), tokens: types, suggestedStatus: '非变化' };
  }
  const effectiveGroups = groups.filter(g => g !== '非变化');
  const effectiveTypes = types.filter(t => t !== '非变化' && t !== '类外');
  const finalGroups = effectiveGroups.length ? effectiveGroups : groups;
  const finalTypes = effectiveTypes.length ? effectiveTypes : types;
  return {
    group: finalGroups.join('、'),
    type: finalTypes.join('、'),
    tokens: finalTypes,
    suggestedStatus: anyPending ? '待核' : '已归类',
  };
}

/** 由变化细类派算所属变化大类（宽松版本，未知项不抛错）。 */
export function deriveChangeGroup(raw, { fallbackGroup = '' } = {}) {
  const tokens = Array.isArray(raw) ? raw : splitChangeTypes(raw);
  if (!tokens.length) return '';
  const groups = [];
  for (const token of tokens) {
    if (token === '未细分') {
      const prev = splitChangeTypes(fallbackGroup)[0] || '待核';
      if (!groups.includes(prev)) groups.push(prev);
      continue;
    }
    const { group } = normalizeChangeType(token);
    if (group && !groups.includes(group)) groups.push(group);
  }
  const effective = groups.filter(g => g !== '非变化');
  return (effective.length ? effective : groups).join('、');
}

/** 由变化细类推导底层兼容 `Timepoints.event_type`；待核/未细分返回 null 表示保持原值。 */
export function inferEventTypeFromChangeTypes(raw) {
  const tokens = Array.isArray(raw) ? raw : splitChangeTypes(raw);
  if (!tokens.length) return 'record';
  const mapped = tokens
    .map(token => SUBTYPE_TO_EVENT_TYPE[normalizeChangeType(token).type] || SUBTYPE_TO_EVENT_TYPE[token])
    .filter(Boolean);
  if (!mapped.length) return null;
  return mapped.find(item => item !== 'record') || 'record';
}

/** 由变化细类推导底层兼容 `Relationships.relation_subtype`（仅前后演变关系）。 */
export function inferRelationSubtypeFromChangeTypes(raw) {
  const tokens = Array.isArray(raw) ? raw : splitChangeTypes(raw);
  for (const token of tokens) {
    const normalized = normalizeChangeType(token).type;
    if (SUBTYPE_TO_RELATION_SUBTYPE[normalized]) return SUBTYPE_TO_RELATION_SUBTYPE[normalized];
    if (SUBTYPE_TO_RELATION_SUBTYPE[token]) return SUBTYPE_TO_RELATION_SUBTYPE[token];
  }
  return null;
}

/** 检测同一记录上是否同时标注了终结性细类与存续性细类（C2 轻量编辑防呆提示）。 */
export function detectChangeTypeConflict(raw) {
  const tokens = (Array.isArray(raw) ? raw : splitChangeTypes(raw)).map(token => normalizeChangeType(token).type);
  const terminating = [...new Set(tokens.filter(t => TERMINATING_CHANGE_TYPES.has(t)))];
  const continuing = [...new Set(tokens.filter(t => CONTINUING_CHANGE_TYPES.has(t)))];
  if (!terminating.length || !continuing.length) return null;
  return {
    terminating,
    continuing,
    message: `提示：「${terminating.join('、')}」含机构终结语义，与「${continuing.join('、')}」并存可能存在语义冲突，请核对原文。`,
  };
}
