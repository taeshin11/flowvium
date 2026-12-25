/** kr-day-change.mjs — 한국 종목의 하루 등락(네이버 실시간 시세 한 줄). 근거 scripts/lib/kr-day-change.test.mjs. */
const num = (s) => { const v = parseFloat(String(s ?? '').replace(/,/g, '')); return Number.isFinite(v) ? v : null; };
export function krDayChange(item) {
  const price = num(item?.closePrice), change = num(item?.compareToPreviousClosePrice), pct = num(item?.fluctuationsRatio);
  if (!(price > 0) || change == null || pct == null) return null;
  const prevClose = price - change; if (!(prevClose > 0) || Math.abs(change / prevClose * 100 - pct) > 0.02) return null;
  return { price, prevClose, change, changePct: pct };
}
