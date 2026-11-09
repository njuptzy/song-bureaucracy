
// 三司根块与真实出口分开计高：少量出口时仍留得下名称；没有出口时不补造连线。
export function rootFanGeometry({ outlets = [], fallbackTop = 0, minHeight = 0 }) {
  const valid = outlets.filter((outlet) => Number.isFinite(outlet?.y)
    && Number.isFinite(outlet?.h) && outlet.h >= 0);
  const total = valid.reduce((sum, outlet) => sum + outlet.h, 0);
  const height = Math.max(total, Number.isFinite(minHeight) ? Math.max(0, minHeight) : 0);
  const top = valid.length
    ? (Math.min(...valid.map((outlet) => outlet.y)) + Math.max(...valid.map((outlet) => outlet.y + outlet.h))) / 2 - height / 2
    : Number.isFinite(fallbackTop) ? fallbackTop : 0;
  return { top, height, outletTop: top + (height - total) / 2 };
}
