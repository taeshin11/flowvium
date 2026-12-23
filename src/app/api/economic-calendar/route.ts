/**
 * /api/economic-calendar
 *
 * Finnhub 경제 캘린더 (무료 티어) — 정적 데이터 대체용 live API.
 * Finnhub impact: "3"=high / "2"=medium / "1"=low
 *
 * ?from=YYYY-MM-DD  (기본: 오늘)
 * ?to=YYYY-MM-DD    (기본: 오늘+14일)
 * ?country=US       (기본: US — 쉼표 구분 복수 가능)
 *
 * Redis: flowvium:econ-cal:v2:{from}:{to}:{country} — 4h TTL
 */
import { NextResponse } from 'next/server';
import { createRedis } from '@/lib/redis';
import { FOMC_DECISIONS, decisionUtcTime } from '@/lib/fomc-dates.mjs';
import { releaseDatesBetween } from '@/lib/us-releases.mjs';
import type { Redis } from '@upstash/redis';
import { logger, loggedRedisSet } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const CACHE_TTL = 4 * 60 * 60; // 4h
const CDN_HEADERS = { 'Cache-Control': 'public, s-maxage=14400, stale-while-revalidate=1800' };

export interface EconCalEvent {
  date: string;           // YYYY-MM-DD
  time: string | null;    // "08:30:00" UTC
  country: string;        // "US"
  event: string;          // "Nonfarm Payrolls"
  impact: 'high' | 'medium' | 'low';
  actual: number | null;
  estimate: number | null;
  prev: number | null;
  unit: string | null;
}

export interface EconCalResponse {
  events: EconCalEvent[];
  from: string;
  to: string;
  country: string;
  cached: boolean;
  source: 'finnhub' | 'fred-schedule' | 'empty';
  updatedAt: string;
}

// 회의일은 lib/fomc-dates. 손으로 적던 예상·직전 금리는 뺐다(2026-12-23: 12월 예상 3.25 로 적혀 있었고 실제 상단은 4.25).

// FRED DFEDTARU: 실제 금리 상한 (Federal Funds Target Rate Upper) 조회
// 과거 FOMC 회의 결과를 live로 확인 — 하드코딩 actual 대신 사용
async function fetchFredActualRate(): Promise<number | null> {
  const fredKey = process.env.FRED_API_KEY?.trim();
  if (!fredKey) return null;
  try {
    const url = `https://api.stlouisfed.org/fred/series/observations?series_id=DFEDTARU&api_key=${fredKey}&sort_order=desc&limit=1&file_type=json`;
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const d = await res.json() as { observations?: Array<{ value: string }> };
    const val = parseFloat(d?.observations?.[0]?.value ?? '');
    return isNaN(val) ? null : val;
  } catch { return null; }
}

// 2026-06-12: Finnhub 이 economic calendar 를 유료화(키 유효한데 이 endpoint 만 401, earnings 는 정상)
//   → FRED release/dates API(무료, 보유 키)로 주요 지표 발표 *일정* 폴백. actual/estimate 는 없지만
//   "언제 무엇이 나오나"는 결정론 제공 — 빈 캘린더보다 훨씬 낫다. curl 검증: GDP 6/25, 소매판매 6/17.
// 2026-06-14: 각 release 의 *직전 실제값*(prev) 을 FRED series 에서 정확 단위로 조회(units 변환 — 서버계산).
//   forward 컨센서스(estimate)는 무료 소스 부재(Finnhub econ-cal=premium)지만, 직전값+서프라이즈 방향으로
//   "예상 대비" 비교 앵커 제공. unit 라벨로 % YoY / 연율 / MoM / K 명시(오해 방지).
const FRED_RELEASES: Array<{ id: number; key: 'cpi' | 'ppi' | 'jobs' | 'gdp' | 'retail'; event: string; series?: string; units?: string; unit?: string }> = [
  { id: 10, key: 'cpi', event: 'CPI (Consumer Price Index)', series: 'CPIAUCSL', units: 'pc1', unit: '% YoY' },
  { id: 46, key: 'ppi', event: 'PPI (Producer Price Index)', series: 'PPIFID', units: 'pc1', unit: '% YoY' },
  { id: 50, key: 'jobs', event: 'Employment Situation (Nonfarm Payrolls)', series: 'PAYEMS', units: 'chg', unit: 'K' },
  { id: 53, key: 'gdp', event: 'GDP', series: 'A191RL1Q225SBEA', units: 'lin', unit: '% 연율' },
  { id: 9, key: 'retail', event: 'Advance Retail Sales', series: 'RSAFS', units: 'pch', unit: '% MoM' },
];
// FRED series 최신 관측치(직전 실제값) — units 변환(pc1=YoY%, pch=MoM%, chg=증감)으로 헤드라인 단위.
async function fetchFredLatest(series: string, units: string, fredKey: string): Promise<number | null> {
  try {
    const u = `https://api.stlouisfed.org/fred/series/observations?series_id=${series}&api_key=${fredKey}&units=${units}&sort_order=desc&limit=1&file_type=json`;
    const res = await fetch(u, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    const d = await res.json() as { observations?: Array<{ value?: string }> };
    const v = parseFloat(d.observations?.[0]?.value ?? '');
    if (!Number.isFinite(v)) return null;
    return units === 'chg' ? Math.round(v) : Math.round(v * 10) / 10;  // K 는 정수, % 는 소수1
  } catch { return null; }
}
// 그 달들의 발표일(달 1일~말일). 못 받으면 빈 목록 — 부르는 쪽이 공식 표로 채운다.
async function fetchFredReleaseDates(id: number, from: string, to: string, fredKey: string): Promise<string[]> {
  const [y, m] = to.split('-').map(Number);
  const monthEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  try {
    const u = `https://api.stlouisfed.org/fred/release/dates?release_id=${id}&api_key=${fredKey}&file_type=json&include_release_dates_with_no_data=true&realtime_start=${from.slice(0, 7)}-01&realtime_end=${monthEnd}&sort_order=asc&limit=20`;
    const res = await fetch(u, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
    if (!res.ok) { logger.warn('api.economic-calendar', `fred_release_${id}_${res.status}`); return []; }
    const d = await res.json() as { release_dates?: Array<{ date: string }> };
    return (d.release_dates ?? []).map((rd) => rd.date);
  } catch (err) {
    logger.warn('api.economic-calendar', `fred_release_${id}_failed`, { err: err instanceof Error ? err.name : 'unknown' });
    return [];
  }
}
// 2026-12-24: FRED 는 2027 일정을 아직 안 내서 1월 고용·물가가 통째로 빠졌다 → 비는 달은 공식 표(lib/us-releases).
async function fetchReleaseEvents(from: string, to: string): Promise<EconCalEvent[]> {
  const fredKey = process.env.FRED_API_KEY?.trim();
  const perRelease = await Promise.all(FRED_RELEASES.map(async ({ id, key, event, series, units, unit }) => {
    const live = fredKey ? await fetchFredReleaseDates(id, from, to, fredKey) : [];
    const dates = releaseDatesBetween(key, live, from, to);
    if (!dates.length) return [];
    // 직전 실제값 1회 조회(release 당) → 같은 release 의 모든 upcoming 일정에 prev 로 부여
    const prev = (fredKey && series && units) ? await fetchFredLatest(series, units, fredKey) : null;
    return dates.map((date): EconCalEvent => ({ date, time: null, country: 'US', event, impact: 'high', actual: null, estimate: null, prev, unit: unit ?? null }));
  }));
  return perRelease.flat().sort((a, b) => a.date.localeCompare(b.date));
}

function injectFomcEvents(events: EconCalEvent[], from: string, to: string, currentRate: number | null): EconCalEvent[] {
  const today = new Date().toISOString().slice(0, 10);
  const lastDecided = FOMC_DECISIONS.filter((f) => f.date < today).at(-1)?.date;
  const fomc = FOMC_DECISIONS
    .filter(f => f.date >= from && f.date <= to)
    .map(f => ({
      date: f.date,
      time: decisionUtcTime(f.date),
      country: 'US',
      event: 'FOMC Rate Decision (Fed Funds Target)',
      impact: 'high' as const,
      // 지금 금리(FRED)는 마지막으로 끝난 회의의 결과이고, 다음 회의의 직전값이다. 그 밖은 모르므로 비운다.
      actual: f.date === lastDecided ? currentRate : null,
      estimate: null,
      prev: f.date >= today ? currentRate : null,
      unit: '%',
    }));
  if (!fomc.length) return events;
  // Skip injection only for individual FOMC dates already covered by Finnhub (±1 day)
  const coveredDates = new Set(
    fomc.filter(f => events.some(e => {
      const eDatePlus1 = new Date(new Date(e.date).getTime() + 86400000).toISOString().slice(0, 10);
      return (e.date === f.date || eDatePlus1 === f.date) &&
        /interest rate|rate decision|fed funds|fomc/i.test(e.event);
    })).map(f => f.date)
  );
  const toInject = fomc.filter(f => !coveredDates.has(f.date));
  if (!toInject.length) return events;
  return [...events, ...toInject].sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? ''));
}

function mapImpact(raw: string | number | null): EconCalEvent['impact'] {
  if (raw === 'high' || raw === 3) return 'high';
  if (raw === 'medium' || raw === 2) return 'medium';
  // Finnhub returns string labels; numeric fallback for alternate API
  const n = typeof raw === 'number' ? raw : parseInt(String(raw ?? '1'), 10);
  if (n >= 3) return 'high';
  if (n === 2) return 'medium';
  return 'low';
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const kstNow = new Date(Date.now() + 9 * 3600 * 1000);
  const today = kstNow.toISOString().slice(0, 10);
  const defaultTo = new Date(kstNow.getTime() + 14 * 86400000).toISOString().slice(0, 10);

  const from = url.searchParams.get('from') ?? today;
  const to   = url.searchParams.get('to')   ?? defaultTo;
  const country = (url.searchParams.get('country') ?? 'US').toUpperCase();

  const spanDays = Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86400000);
  if (isNaN(spanDays) || spanDays < 0 || spanDays > 30) {
    return NextResponse.json({ error: 'Invalid range. Max 30 days.' }, { status: 400 });
  }

  const apiKey = process.env.FINNHUB_KEY?.trim();
  const redis = createRedis();
  const cacheKey = `flowvium:econ-cal:v2:${from}:${to}:${country}`;

  if (redis) {
    try {
      const cached = await redis.get(cacheKey);
      if (cached) {
        return NextResponse.json({ ...(cached as object), cached: true }, { headers: CDN_HEADERS });
      }
    } catch { /* non-fatal */ }
  }

  // FRED 실제 금리 조회 (FOMC actual 필드에 사용)
  const currentRate = await fetchFredActualRate().catch(() => null);

  if (!apiKey) {
    logger.warn('api.economic-calendar', 'no_finnhub_key');
    const fredEvents = await fetchReleaseEvents(from, to);
    const empty: EconCalResponse = {
      events: injectFomcEvents(fredEvents, from, to, currentRate), from, to, country, cached: false, source: 'empty',
      updatedAt: new Date().toISOString(),
    };
    return NextResponse.json(empty, { headers: CDN_HEADERS });
  }

  try {
    const finnhubUrl =
      `https://finnhub.io/api/v1/calendar/economic?from=${from}&to=${to}&token=${encodeURIComponent(apiKey)}`;
    const res = await fetch(finnhubUrl, {
      signal: AbortSignal.timeout(8000),
      cache: 'no-store',
    });

    if (!res.ok) {
      // 2026-06-12: Finnhub 401(키 만료) 동안 캘린더 전체가 빈 화면이던 결함 — 에러 경로도
      //   FOMC 결정론 일정(+FRED 실금리)은 주입 (no-key 경로와 동일 graceful degradation).
      logger.warn('api.economic-calendar', `finnhub_error_${res.status}`);
      const fredEvents = await fetchReleaseEvents(from, to);
      const empty: EconCalResponse = {
        events: injectFomcEvents(fredEvents, from, to, currentRate), from, to, country, cached: false, source: 'fred-schedule',
        updatedAt: new Date().toISOString(),
      };
      return NextResponse.json(empty, { headers: CDN_HEADERS });
    }

    const raw = await res.json() as {
      economicCalendar?: Array<{
        actual?: number | null;
        country?: string;
        estimate?: number | null;
        event?: string;
        impact?: string | number;
        prev?: number | null;
        time?: string;
        unit?: string;
      }>;
    };

    const countries = country.split(',').map(c => c.trim().toUpperCase());
    const events: EconCalEvent[] = (raw.economicCalendar ?? [])
      .filter(e => countries.includes((e.country ?? '').toUpperCase()))
      .map(e => {
        const dt = e.time ?? '';
        const date = dt.slice(0, 10);
        const time = dt.length >= 19 ? dt.slice(11, 19) : null;
        return {
          date,
          time,
          country: (e.country ?? 'US').toUpperCase(),
          event: e.event ?? '',
          impact: mapImpact(e.impact ?? null),
          actual: e.actual ?? null,
          estimate: e.estimate ?? null,
          prev: e.prev ?? null,
          unit: e.unit ?? null,
        };
      })
      .filter(e => e.date >= from && e.date <= to)
      .sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? ''));

    const payload: EconCalResponse = {
      events: injectFomcEvents(events, from, to, currentRate), from, to, country, cached: false, source: 'finnhub',
      updatedAt: new Date().toISOString(),
    };

    if (redis) {
      await loggedRedisSet(redis, 'api.economic-calendar', cacheKey, payload, { ex: CACHE_TTL });
    }

    return NextResponse.json(payload, { headers: CDN_HEADERS });
  } catch (err) {
    logger.error('api.economic-calendar', 'fetch_failed', { err: String(err) });
    const empty: EconCalResponse = {
      events: [], from, to, country, cached: false, source: 'empty',
      updatedAt: new Date().toISOString(),
    };
    return NextResponse.json(empty, { headers: CDN_HEADERS });
  }
}
