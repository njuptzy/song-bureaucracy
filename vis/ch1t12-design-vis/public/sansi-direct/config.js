// 沿革图配置：页面参数 ?entity=<机构 ID>，按主库实时数据出图，各机构一律用同一套通用规则。
// 各项缺省时的通用做法：不分主带，全部按直属机构排；分期由根机构改名链生成（无改名则整段算一期）；分组按库中层级自动生成。
import { loadInstitutionEvolution } from "./evolution_data_client.js";
import { rootNamePhases } from "./root_history_header.js";
const params = new URLSearchParams(globalThis.location?.search || "");
const entityParam = params.get("entity");
const entityId = entityParam == null ? null : Number(entityParam);
if (entityParam == null) throw new Error("缺少机构 ID（?entity=）");
if (!/^\d+$/.test(entityParam) || !Number.isSafeInteger(entityId) || entityId <= 0) throw new Error("机构 ID 不合法");
const id = `entity-${entityId}`;
function configFromData(data) {
  const meta = data.meta?.case;
  if (!meta) throw new Error("数据缺少机构与时间范围信息");
  // 用户选择的根保持首位；严格改名链中的其他名称共用现有根带规则。
  const rootIds = [...new Set([...(meta.rootIds || []), ...(meta.rootIdentityIds || [])])];
  const roots = rootIds.map(rootId => data.orgs.find(org => org.id === rootId)?.title).filter(Boolean);
  if (!roots.length || !Number.isFinite(meta.start) || !Number.isFinite(meta.end) || meta.end <= meta.start) throw new Error("机构数据范围无效");
  const initialTimes = [...new Set(data.orgs.flatMap(org => org.events || [])
    .filter(event => Number.isFinite(event.moment) && event.moment <= meta.start && event.time && !/未载/.test(event.time))
    .map(event => event.time))];
  const escapePattern = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return { root: roots, namePhases: rootNamePhases(data), startPattern: initialTimes.length ? new RegExp(initialTimes.map(escapePattern).join("|")) : /$^/, range: [meta.start, meta.end], endMoment: meta.end, endNear: meta.end - 0.5, endNote: { text: "展示范围止", detail: "" } };
}
let payload = null;
const raw = await (async () => {
  const notice = globalThis.document?.createElement("p");
  if (notice) { notice.textContent = "正在读取机构沿革与原文…"; notice.style.padding = "24px"; document.getElementById("chart-scroll")?.prepend(notice); }
  const controller = new AbortController();
  const onPageHide = () => controller.abort();
  globalThis.addEventListener?.("pagehide", onPageHide, { once: true });
  try {
    payload = await loadInstitutionEvolution(entityId, { signal: controller.signal });
    if (!payload.data?.meta?.case?.rootIds?.includes(entityId)) throw new Error("返回的机构与选择的机构不一致");
    const generated = configFromData(payload.data);
    notice?.remove();
    return generated;
  } catch (error) {
    if (notice) notice.textContent = `沿革数据加载失败：${error.message}`;
    throw error;
  } finally {
    globalThis.removeEventListener?.("pagehide", onPageHide);
    controller.abort();
  }
})();

const [start, end] = raw.range;
const endMoment = raw.endMoment ?? end - 0.5;
const rootLabel = raw.rootLabel ?? raw.root[0];
const phases = raw.phases?.length ? raw.phases : raw.namePhases?.length ? raw.namePhases : [{ from: start, to: endMoment, name: rootLabel, sub: "" }];
const periods = raw.periods ?? { [phases[0].name]: { inst: "#563905", trunk: "#351704" } };
const periodOf = raw.periodOf ?? Object.fromEntries(phases.map((phase) => [phase.name, Object.keys(periods)[0]]));

const CONFIG = {
  ...raw,
  id,
  hasConfiguredPhases: false,
  inlineData: payload?.data || null,
  inlineEntries: payload?.entries || null,
  page: { title: rootLabel, heading: rootLabel, range: `${start}—${end - 1}`, chartLabel: `${rootLabel}机构设置沿革图`, intro: "", summary: "", category: "", ...raw.page },
  rootLabel,
  endMoment,
  endNear: raw.endNear ?? endMoment - 0.4846,
  endNote: { text: `罢${rootLabel}`, detail: "", ...raw.endNote },
  startLabel: raw.startLabel ?? `${start}年`,
  startPattern: raw.startPattern ?? new RegExp(`^${start}`),
  staffPrefix: raw.staffPrefix ?? rootLabel,
  phases,
  periods,
  periodOf,
  milestones: raw.milestones ?? [],
  cards: raw.cards ?? [],
  staffStrips: raw.staffStrips?.length ? raw.staffStrips : [{ label: "编制", groups: [] }],
  aliases: raw.aliases ?? {},
  // 分组表缺省：只有根机构一条主干，其余由直属版按库中层级自动分组
  bands: raw.bands ?? [{ key: rootLabel, lanes: [...raw.root], trunk: true, items: [] }],
};
export default CONFIG;
