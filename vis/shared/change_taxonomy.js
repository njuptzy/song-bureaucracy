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
    subtypes: ['分出独立机构', '分设下属机构', '整体拆分为另一机构'],
  },
  {
    id: 'merge',
    label: '合并',
    subtypes: ['并入既有机构', '部分并入', '合成另一机构'],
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
    subtypes: ['增置职位', '省罢职位', '员额增减'],
  },
];

export const CHANGE_GROUP_ORDER = [
  ...CHANGE_GROUPS.map(group => group.label),
  '待核',
  '非变化',
];

export const REVIEW_STATES = ['已归类', '待核', '未判定', '非变化'];

/** 进入「变化识别」面板的关系类型白名单，排除编制隶属、上下级机构、统称与实例等非演变边。 */
export const CHANGE_RELATION_TYPES = new Set(['前后演变', '兼管']);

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
  ['分设下属机构', { group: '分拆', type: '分设下属机构', coarse: false }],
  ['分设下属', { group: '分拆', type: '分设下属机构', coarse: false }],
  ['分拆·分设下属·母体', { group: '分拆', type: '分设下属机构', coarse: false }],
  ['分拆·分设下属·新生', { group: '分拆', type: '分设下属机构', coarse: false }],
  ['整体拆分为另一机构', { group: '分拆', type: '整体拆分为另一机构', coarse: false }],
  ['整体拆分为新机构', { group: '分拆', type: '整体拆分为另一机构', coarse: false }],
  ['一分为几', { group: '分拆', type: '整体拆分为另一机构', coarse: false }],
  ['分拆·一分为几·母体', { group: '分拆', type: '整体拆分为另一机构', coarse: false }],
  ['分拆·一分为几·新生', { group: '分拆', type: '整体拆分为另一机构', coarse: false }],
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
  ['部分并入', { group: '合并', type: '部分并入', coarse: false }],
  ['合并·部分并入·送出', { group: '合并', type: '部分并入', coarse: false }],
  ['合成另一机构', { group: '合并', type: '合成另一机构', coarse: false }],
  ['合成新机构', { group: '合并', type: '合成另一机构', coarse: false }],
  ['演变·合并', { group: '合并', type: '合成另一机构', coarse: false }],
  ['合并·合成新机构·送出', { group: '合并', type: '合成另一机构', coarse: false }],
  ['合并·合成新机构·新生', { group: '合并', type: '合成另一机构', coarse: false }],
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
  ['改为兼领', { group: '编制变化', type: '省罢职位', coarse: false }],
  ['编制·改为兼领', { group: '编制变化', type: '省罢职位', coarse: false }],
  ['编制变化', { group: '编制变化', type: '未细分', coarse: true }],
  ['staffing_change', { group: '编制变化', type: '未细分', coarse: true }],

  // 8. 非变化与待核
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
