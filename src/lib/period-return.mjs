// 기간 수익률을 달력 날짜로 잰다 (2026-12-01).
// 봉 개수(1주=5봉)로 재면 휴장 주간에 기간이 늘어난다 — 추수감사절 주 5봉 전은 10일 전(11/20 저점)이라
// EWY '1주' 가 +17.4% 로 나왔다(7일 기준 +6.65%). 그리고 날짜를 버리면 원천이 늦어도 모른다 —
// Nasdaq 일봉에 11/27 봉이 늦게 들어와 11/28~12/1 정오 리포트가 11/25 종가로 '1주 -5.5%' 를 썼다.

/** 마지막 봉 날짜(YYYY-MM-DD) 또는 null */
export function lastBarDate(dates) {
  return Array.isArray(dates) && dates.length ? dates[dates.length - 1] : null;
}

/**
 * 마지막 봉 대비 calDays 일 전 이하의 마지막 봉을 기준으로 한 수익률(%, 소수 둘째 자리).
 * closes·dates 는 같은 길이, 오래된 것부터. 기준 봉이 없거나 날짜가 없으면 null.
 */
export function calendarReturn(closes, dates, calDays) {
  if (!Array.isArray(closes) || !Array.isArray(dates) || closes.length < 2 || closes.length !== dates.length) return null;
  const lastMs = Date.parse(`${dates[dates.length - 1]}T00:00:00Z`);
  if (!Number.isFinite(lastMs)) return null;
  const cutoff = lastMs - calDays * 86400000;
  for (let i = dates.length - 2; i >= 0; i--) {
    const ms = Date.parse(`${dates[i]}T00:00:00Z`);
    if (!Number.isFinite(ms)) return null;
    if (ms <= cutoff) {
      const prev = closes[i], last = closes[closes.length - 1];
      if (!(prev > 0) || !Number.isFinite(last)) return null;
      return parseFloat((((last - prev) / prev) * 100).toFixed(2));
    }
  }
  return null;
}

/** 종목별 날짜 배열 → { asOf: 가장 최근 마지막 봉, stale: { ticker: 그보다 늦은 마지막 봉 } } */
export function staleTickers(dateMap) {
  const last = Object.entries(dateMap ?? {}).map(([t, d]) => [t, lastBarDate(d)]).filter(([, d]) => d);
  const asOf = last.reduce((m, [, d]) => (m == null || d > m ? d : m), null);
  const stale = {};
  for (const [t, d] of last) if (d < asOf) stale[t] = d;
  return { asOf, stale };
}
