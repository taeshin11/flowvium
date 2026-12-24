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

/**
 * 두 출처의 원시 종가로 같은 기간 수익률을 재어 maxGap(%p) 넘게 다른 기간을 돌려준다 — [{ days, a, b }], 같으면 [].
 * 둘 다 가진 마지막 날까지만 견준다(한쪽이 하루 늦어도 거짓 경보가 없다). 한 기간도 못 견주면 null = 확인 못 함.
 * 각자 자기 봉으로 기준일을 찾으므로 틀린 종가뿐 아니라 빠진 기준일 봉도 드러난다.
 * 두 출처(Yahoo·Nasdaq) 종가는 6개월 실측에서 0.006% 안으로 같았다(2026-12-24, 15종목).
 */
export function returnConflicts(a, b, days, maxGap = 0.5) {
  if (!a?.dates?.length || !b?.dates?.length) return null;
  const inB = new Set(b.dates);
  const last = a.dates.findLast((d) => inB.has(d));
  if (!last) return null;
  const upTo = (s) => { const n = s.dates.lastIndexOf(last) + 1; return [s.closes.slice(0, n), s.dates.slice(0, n)]; };
  const [ac, ad] = upTo(a), [bc, bd] = upTo(b);
  const pairs = days.map((n) => ({ days: n, a: calendarReturn(ac, ad, n), b: calendarReturn(bc, bd, n) })).filter((p) => p.a != null && p.b != null);
  return pairs.length ? pairs.filter((p) => Math.abs(p.a - p.b) > maxGap) : null;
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

/** Unix 초(s)를 거래소 현지 달력 날짜(YYYY-MM-DD)로 변환한다. */
export function unixToExchangeDate(unixSec, timeZone) {
  if (typeof unixSec !== 'number' || !Number.isFinite(unixSec) || unixSec <= 0) return null;
  const tz = typeof timeZone === 'string' && timeZone.trim() ? timeZone.trim() : 'America/New_York';
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(unixSec * 1000));
    return ISO_DATE_RE.test(formatted) ? formatted : null;
  } catch {
    return null;
  }
}

/**
 * 적어 둔 배당락 항목이 '빠진 봉' 때문에 생긴 가짜인가. 봉이 빠진 채 견주면 배율이 **빠진 날의 등락**과 같아진다
 *   (12/23 QQQ 0.987019 = 12/22 종가 ÷ 12/21 종가). 봉이 나중에 채워지면 이것으로 가려 지운다. 모르면 false.
 */
export function isMissingBarArtifact(series, entry) {
  const i = series?.dates?.indexOf?.(entry?.date) ?? -1;
  if (i < 2) return false;
  const move = series.closes[i - 1] / series.closes[i - 2];
  return Number.isFinite(move) && Math.abs(move - entry.factor) < 0.0005;
}

/**
 * Yahoo spark meta(당일 등락률·시각)와 원시 일봉 마지막 2개를 비교해 배당락(ex-distribution)을 감지한다.
 * 등락률로 설명되지 않는 0.5%~30% 하락(0.7 ≤ factor ≤ 0.995, 앞 봉 1~4일 전)일 때만 { date, factor } 반환.
 */
export function detectLastBarDistribution(series, meta) {
  if (
    !series ||
    !Array.isArray(series.closes) ||
    !Array.isArray(series.dates) ||
    series.closes.length < 2 ||
    series.closes.length !== series.dates.length ||
    !meta ||
    typeof meta !== 'object'
  ) {
    return null;
  }

  const price = meta.regularMarketPrice;
  const chg = meta.regularMarketChangePercent;
  const mktTime = meta.regularMarketTime;
  if (
    typeof price !== 'number' || !Number.isFinite(price) || price <= 0 ||
    typeof chg !== 'number' || !Number.isFinite(chg) ||
    typeof mktTime !== 'number' || !Number.isFinite(mktTime) || mktTime <= 0
  ) {
    return null;
  }

  const n = series.closes.length;
  const lastDate = series.dates[n - 1];
  const lastClose = series.closes[n - 1];
  const rawPrev = series.closes[n - 2];
  if (
    typeof lastDate !== 'string' || !ISO_DATE_RE.test(lastDate) ||
    typeof lastClose !== 'number' || !Number.isFinite(lastClose) || lastClose <= 0 ||
    typeof rawPrev !== 'number' || !Number.isFinite(rawPrev) || rawPrev <= 0
  ) {
    return null;
  }

  const metaDate = unixToExchangeDate(mktTime, meta.exchangeTimezoneName);
  if (metaDate !== lastDate) return null;
  // 앞 봉이 바로 전 거래일이어야 한다(주말·휴일 포함 4일 이내) — 빠진 봉 사이의 움직임을 분배로 읽지 않는다.
  const gapDays = (Date.parse(`${lastDate}T00:00:00Z`) - Date.parse(`${series.dates[n - 2]}T00:00:00Z`)) / 86400000;
  if (!(gapDays >= 1 && gapDays <= 4)) return null;
  // 사이에 평일이 끼면 그날 봉이 빠졌거나 휴장이다 — 둘을 가르지 않고 읽지 않는다(진짜 분배는 뒤에 배당 기록으로 채워진다).
  //   2026-12-23: Yahoo 가 12/22 봉을 빼고 줘서 이틀 움직임을 하루 등락률과 견줬고, 배당 없는 은(SLV)까지 13종목을 배당락으로 적었다.
  for (let d = Date.parse(`${series.dates[n - 2]}T00:00:00Z`) + 86400000; d < Date.parse(`${lastDate}T00:00:00Z`); d += 86400000) {
    const wd = new Date(d).getUTCDay();
    if (wd !== 0 && wd !== 6) return null;
  }

  if (Math.abs(lastClose - price) / price > 0.005) return null;

  const denom = 1 + chg / 100;
  if (!(denom > 0)) return null;

  const impliedPrev = price / denom;
  const rawFactor = impliedPrev / rawPrev;
  // 0.7 미만은 분할(2:1=0.5·3:2=0.667)일 수 있다 — 분배로 보지 않는다(분할은 원천이 이미 고쳐 싣는다).
  if (!Number.isFinite(rawFactor) || rawFactor < 0.7 || rawFactor > 0.995) return null;

  return { date: lastDate, factor: Number(rawFactor.toFixed(6)) };
}

/**
 * 배당·자본이득 이벤트 목록({ date, amount })에서 시계열 범위 내 조정 계수 목록을 계산한다.
 * 같은 ex-date 의 이벤트는 금액을 합산하고, 0.5 ≤ factor < 1 인 항목만 반환한다.
 */
export function distributionFactorsFromEvents(series, events) {
  if (
    !series ||
    !Array.isArray(series.closes) ||
    !Array.isArray(series.dates) ||
    series.closes.length < 2 ||
    series.closes.length !== series.dates.length ||
    !Array.isArray(events)
  ) {
    return [];
  }

  const firstDate = series.dates[0];
  const lastDate = series.dates[series.dates.length - 1];
  if (typeof firstDate !== 'string' || typeof lastDate !== 'string') return [];

  const byDate = new Map();
  for (const ev of events) {
    if (
      !ev ||
      typeof ev !== 'object' ||
      typeof ev.date !== 'string' ||
      !ISO_DATE_RE.test(ev.date) ||
      typeof ev.amount !== 'number' ||
      !Number.isFinite(ev.amount) ||
      ev.amount <= 0
    ) {
      continue;
    }
    if (ev.date <= firstDate || ev.date > lastDate) continue;
    byDate.set(ev.date, (byDate.get(ev.date) ?? 0) + ev.amount);
  }

  const out = [];
  for (const [date, amount] of [...byDate.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    let rawPrev = null;
    for (let i = series.dates.length - 1; i >= 0; i--) {
      if (series.dates[i] < date) {
        rawPrev = series.closes[i];
        break;
      }
    }
    if (typeof rawPrev !== 'number' || !Number.isFinite(rawPrev) || rawPrev <= 0) continue;
    const rawFactor = 1 - amount / rawPrev;
    if (!Number.isFinite(rawFactor) || rawFactor < 0.5 || rawFactor >= 1) continue;
    const factor = Number(rawFactor.toFixed(6));
    if (factor < 0.5 || factor >= 1) continue;
    out.push({ date, factor });
  }
  return out;
}

/**
 * 배당 조정 계수 목록을 적용한 새 시계열을 반환한다(원본 미변경).
 * 각 { date, factor } 에 대해 barDate < date 인 모든 종가에 factor 를 누적 곱한다.
 * 동일 날짜 중복 시 adjustments 배열에서 먼저 나온 유효 항목을 우선한다.
 */
export function applyDistributions(series, adjustments) {
  if (
    !series ||
    !Array.isArray(series.closes) ||
    !Array.isArray(series.dates) ||
    series.closes.length !== series.dates.length
  ) {
    return series;
  }

  const seen = new Set();
  const valid = [];
  if (Array.isArray(adjustments)) {
    for (const adj of adjustments) {
      if (
        !adj ||
        typeof adj !== 'object' ||
        typeof adj.date !== 'string' ||
        !ISO_DATE_RE.test(adj.date) ||
        typeof adj.factor !== 'number' ||
        !Number.isFinite(adj.factor) ||
        adj.factor <= 0 ||
        adj.factor >= 1
      ) {
        continue;
      }
      if (seen.has(adj.date)) continue;
      seen.add(adj.date);
      valid.push({ date: adj.date, factor: adj.factor });
    }
  }

  const dates = [...series.dates];
  if (valid.length === 0) {
    return { closes: [...series.closes], dates };
  }

  const closes = series.closes.map((c, i) => {
    let mult = 1;
    const d = dates[i];
    for (const adj of valid) {
      if (d < adj.date) mult *= adj.factor;
    }
    return c * mult;
  });
  return { closes, dates };
}

/**
 * 배당락 감지용 Yahoo 마지막 두 봉 — 걸러지기 전 원시 배열(timestamp·close)에서 **바로 붙은** 마지막 두 칸만 본다.
 * 마지막 칸 날짜가 meta 날짜와 같아야 하고, 그 칸 종가가 비었으면(2026-12-16 실측: 12/15 close=null) meta 가격을 쓴다.
 * 바로 앞 칸 종가가 비었으면 undefined — 빈 날을 건너뛰면 그날의 실제 하락까지 분배로 읽는다.
 */
export function yahooTail(stamps, closes, meta) {
  if (!Array.isArray(stamps) || !Array.isArray(closes) || !meta || typeof meta !== 'object') return undefined;
  const n = Math.min(stamps.length, closes.length);
  if (n < 2 || typeof meta.regularMarketTime !== 'number') return undefined;
  const tz = meta.exchangeTimezoneName;
  const metaDate = unixToExchangeDate(meta.regularMarketTime, tz);
  const lastTs = stamps[n - 1], prevTs = stamps[n - 2];
  if (!metaDate || typeof lastTs !== 'number' || typeof prevTs !== 'number') return undefined;
  if (unixToExchangeDate(lastTs, tz) !== metaDate) return undefined;
  const last = closes[n - 1] ?? meta.regularMarketPrice;
  const prev = closes[n - 2];
  const prevDate = unixToExchangeDate(prevTs, tz);
  if (typeof last !== 'number' || !Number.isFinite(last) || typeof prev !== 'number' || !Number.isFinite(prev) || !prevDate) return undefined;
  return { closes: [prev, last], dates: [prevDate, metaDate] };
}
