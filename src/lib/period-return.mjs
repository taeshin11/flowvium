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

const NASDAQ_MONTHS = {
  Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06',
  Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12',
};
const NASDAQ_CLOSED_RE = /^Closed at ([A-Z][a-z]{2}) (\d{1,2}), (\d{4})/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Nasdaq /info 응답의 data.secondaryData 에서 정규장 마감 종가를 파싱한다.
 * primaryData 는 정규장 마감 시각(4:00·1:00 PM ET)일 때만 쓰며, "Closed at ..." 형식이 아니거나 가격이 유효하지 않으면 null.
 */
export function parseNasdaqClose(info) {
  // 장 마감 뒤(시간외 중)엔 정규장 종가가 secondaryData 에 'Closed at … 4:00 PM ET' 로 있다(12/08 실측).
  //   시간외가 끝난 뒤엔 primaryData 로 옮겨 올 수 있다 — 그때는 시각이 정규장 마감(4:00·조기폐장 1:00 PM ET)일 때만 쓴다.
  //   시간외 가격(예: 'Closed at … 8:00 PM ET')을 종가로 쓰지 않기 위해서다.
  const d = info?.data;
  const isClose = (o) => !!o && typeof o === 'object' && typeof o.lastTradeTimestamp === 'string' && NASDAQ_CLOSED_RE.test(o.lastTradeTimestamp);
  const sec = isClose(d?.secondaryData) ? d.secondaryData
    : (isClose(d?.primaryData) && /\b(4:00|1:00) PM ET\b/.test(d.primaryData.lastTradeTimestamp) ? d.primaryData : null);
  if (!sec) return null;

  const m = NASDAQ_CLOSED_RE.exec(sec.lastTradeTimestamp);
  if (!m) return null;

  const mm = NASDAQ_MONTHS[m[1]];
  if (!mm) return null;

  const day = Number(m[2]);
  const year = Number(m[3]);
  const dd = String(day).padStart(2, '0');
  const date = `${m[3]}-${mm}-${dd}`;
  const check = new Date(`${date}T00:00:00Z`);
  if (
    !Number.isFinite(check.getTime()) ||
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== Number(mm) ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  if (typeof sec.lastSalePrice !== 'string') return null;
  const cleaned = sec.lastSalePrice.trim().replace(/^\$\s*/, '').replace(/,/g, '');
  if (!cleaned) return null;
  const close = Number(cleaned);
  if (!Number.isFinite(close) || close <= 0) return null;

  return { date, close };
}

/**
 * c.date 가 series 의 마지막 봉 날짜보다 최신일 때만 c 를 덧붙인 새 시계열을 반환한다.
 * 그렇지 않으면 입력을 변경하지 않고 그대로 반환한다.
 */
export function appendClose(series, c) {
  if (!series || !Array.isArray(series.closes) || !Array.isArray(series.dates) || series.closes.length !== series.dates.length) {
    return series;
  }
  if (!c || typeof c.date !== 'string' || !ISO_DATE_RE.test(c.date) || !Number.isFinite(c.close) || c.close <= 0) {
    return series;
  }
  const last = lastBarDate(series.dates);
  if (last !== null && c.date <= last) return series;
  return {
    closes: [...series.closes, c.close],
    dates: [...series.dates, c.date],
  };
}
