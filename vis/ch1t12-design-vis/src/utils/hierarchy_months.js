import { intraYearFraction, timepointMoment } from './snapshot.js';

const MONTH_NAMES = ['正月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'];
const MONTH_END_OFFSET = 0.5 / (26 * 32);

// 宋代原始月份的月末截面，不转换为公历日期。只在数据确有闰月时提供闰月选项。
export function hierarchyMonthOptions(data, year) {
  const leapMonths = new Set(Object.values(data.timepoints || {}).flat()
    .filter(point => point.time_type === 'exact' && point.year_start === year && point.is_leap_month)
    .map(point => Number(point.month)));
  const months = Array.from({ length: 12 }, (_, index) => index + 1)
    .flatMap(month => [false, ...(leapMonths.has(month) ? [true] : [])].map(leap => ({
      key: `${leap ? 'leap-' : ''}${month}`, month, leap,
      label: `${leap ? '闰' : ''}${MONTH_NAMES[month - 1]}末`,
      moment: year + intraYearFraction(month, leap, 31) + MONTH_END_OFFSET,
    })));
  return [{ key: 'start', label: '年初', moment: year }, ...months,
    { key: 'end', label: '年末', moment: null }];
}

export function hierarchyMonthEvents(data, year, month, leap = false) {
  const moments = new Map();
  for (const point of Object.values(data.timepoints || {}).flat()) {
    if (point.time_type !== 'exact' || point.year_start !== year
      || Number(point.month) !== month || Boolean(point.is_leap_month) !== leap) continue;
    const moment = timepointMoment(point);
    if (!Number.isFinite(moment)) continue;
    const label = point.day_text
      ? `${leap ? '闰' : ''}${MONTH_NAMES[month - 1]}${point.day_text}`
      : point.day ? `${leap ? '闰' : ''}${MONTH_NAMES[month - 1]}${point.day}日`
        : `${leap ? '闰' : ''}${MONTH_NAMES[month - 1]}`;
    if (!moments.has(moment)) moments.set(moment, { key: `event-${moment}`, label, moment, month, leap });
  }
  return [...moments.values()].sort((a, b) => a.moment - b.moment);
}

export function hierarchyMonthLabel(data, year, moment) {
  if (moment == null) return '年末';
  if (moment === year) return '年初';
  const monthLabel = hierarchyMonthOptions(data, year).find(option => option.moment === moment)?.label;
  if (monthLabel) return monthLabel;
  const point = Object.values(data.timepoints || {}).flat().find(point => point.time_type === 'exact'
    && point.year_start === year && timepointMoment(point) === moment);
  return point?.month ? `${point.is_leap_month ? '闰' : ''}${MONTH_NAMES[point.month - 1]}${point.day_text || (point.day ? `${point.day}日` : '')}` : '年内';
}
