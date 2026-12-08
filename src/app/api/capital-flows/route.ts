import { logger, loggedRedisSet} from '@/lib/logger';
import { YAHOO_HEADERS } from '@/lib/yahoo-finance';
import { logRotationSignals, getEffectiveThresholds } from '@/lib/signal-accuracy';
import { calendarReturn, staleTickers, lastBarDate, parseNasdaqClose, appendClose } from '@/lib/period-return.mjs';
/**
 * /api/capital-flows
 *
 * Data source priority:
 *   1. Twelve Data (if TWELVE_DATA_KEY set) — real-time, higher rate limit
 *   2. Yahoo Finance fallback — 15-min delayed
 *
 * Features:
 *   - 1w/4w/13w returns per asset
 *   - Cross-asset rotation detection with start date + momentum (accel/hold/fade)
 *   - Redis 4h cache
 */
import { NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
import { createRedis } from '@/lib/redis';
import type { Redis } from '@upstash/redis';

const CACHE_TTL = 10 * 60 * 60; // 10h — covers 8h cron gap (was 4h → 4h cold window)
// v2 (2026-05-11): rotations1w maxWeeks 변경 시 stale fallback 도 옛 weeksAgo=3 데이터 누출 차단
const STALE_KEY_PREFIX = 'flowvium:capital-flows:stale:v2';
const CDN_HEADERS = { 'Cache-Control': 'public, s-maxage=14400, stale-while-revalidate=600' };

// Module-level memory cache — this route makes ~41 Yahoo API calls on every miss.
// Without Redis, downstream routes (flow-analysis, daily-brief) each trigger a full refetch.
// 15-min TTL matches Yahoo Finance's own delay granularity.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let CAPITAL_MEMORY_CACHE: { data: any; expiresAt: number } | null = null;
const CAPITAL_MEMORY_TTL_MS = 15 * 60 * 1000;

const ASSETS = [
  { id: 'us-stocks',   ticker: 'SPY',   label: 'US Equities',   group: 'equity',      flag: '🇺🇸' },
  { id: 'em-stocks',   ticker: 'EEM',   label: 'EM Equities',   group: 'equity',      flag: '🌏' },
  { id: 'eu-stocks',   ticker: 'VGK',   label: 'EU Equities',   group: 'equity',      flag: '🇪🇺' },
  { id: 'us-tech',     ticker: 'QQQ',   label: 'US Tech',       group: 'equity',      flag: '💻' },
  { id: 'us-bonds-lt', ticker: 'TLT',   label: 'US LT Bonds',   group: 'bonds',       flag: '📊' },
  { id: 'us-bonds-st', ticker: 'SHY',   label: 'US ST Bonds',   group: 'bonds',       flag: '📋' },
  { id: 'hy-bonds',    ticker: 'HYG',   label: 'High Yield',    group: 'bonds',       flag: '📈' },
  { id: 'gold',        ticker: 'GLD',   label: 'Gold',          group: 'alts',        flag: '🥇' },
  { id: 'silver',      ticker: 'SLV',   label: 'Silver',        group: 'alts',        flag: '🪙' },
  { id: 'bitcoin',     ticker: 'BITO',  label: 'Bitcoin',       group: 'alts',        flag: '₿' },
  { id: 'oil',         ticker: 'USO',   label: 'WTI Oil',       group: 'oil',         flag: '🛢️' },
  { id: 'energy',      ticker: 'XLE',   label: 'US Energy',     group: 'energy',      flag: '⚡' },
  { id: 'agri',        ticker: 'DBA',   label: 'Agriculture',   group: 'agri',        flag: '🌾' },
  { id: 'dollar',      ticker: 'UUP',   label: 'USD',           group: 'currency',    flag: '💵' },
  { id: 'yen',         ticker: 'FXY',   label: 'JPY',           group: 'currency',    flag: '💴' },
];

// ── Smart Beta Factor ETFs ────────────────────────────────────────────────────
const FACTORS = [
  { id: 'momentum', ticker: 'MTUM', label: 'Momentum',    flag: '📈', desc: 'Momentum (MTUM)' },
  { id: 'quality',  ticker: 'QUAL', label: 'Quality',     flag: '⭐', desc: 'Quality (QUAL)' },
  { id: 'value',    ticker: 'VLUE', label: 'Value',       flag: '💎', desc: 'Value (VLUE)' },
  { id: 'lowvol',   ticker: 'USMV', label: 'Low Vol',     flag: '🛡️', desc: 'Low Vol (USMV)' },
  { id: 'growth',   ticker: 'IVW',  label: 'Growth',      flag: '🚀', desc: 'Growth (IVW)' },
  { id: 'blend',    ticker: 'IVE',  label: 'Value Blend', flag: '⚖️', desc: 'Value Blend (IVE)' },
];

// ── US Sector ETFs ───────────────────────────────────────────────────────────
const SECTORS = [
  { id: 'tech',        ticker: 'XLK',  label: 'Tech',          flag: '💻' },
  { id: 'financials',  ticker: 'XLF',  label: 'Financials',    flag: '🏦' },
  { id: 'energy',      ticker: 'XLE',  label: 'Energy',        flag: '⚡' },
  { id: 'healthcare',  ticker: 'XLV',  label: 'Healthcare',    flag: '🏥' },
  { id: 'industrials', ticker: 'XLI',  label: 'Industrials',   flag: '🏭' },
  { id: 'materials',   ticker: 'XLB',  label: 'Materials',     flag: '⚗️' },
  { id: 'consdisc',    ticker: 'XLY',  label: 'Cons. Disc.',   flag: '🛍️' },
  { id: 'consstaples', ticker: 'XLP',  label: 'Cons. Staples', flag: '🛒' },
  { id: 'utilities',   ticker: 'XLU',  label: 'Utilities',     flag: '💡' },
  { id: 'realestate',  ticker: 'XLRE', label: 'Real Estate',   flag: '🏠' },
  { id: 'commsvc',     ticker: 'XLC',  label: 'Comm. Svcs',    flag: '📡' },
];

// ── Country ETFs ──────────────────────────────────────────────────────────────
const COUNTRIES = [
  { id: 'us',        ticker: 'SPY',  label: 'US',          flag: '🇺🇸' },
  { id: 'korea',     ticker: 'EWY',  label: 'Korea',       flag: '🇰🇷' },
  { id: 'japan',     ticker: 'EWJ',  label: 'Japan',       flag: '🇯🇵' },
  { id: 'china',     ticker: 'FXI',  label: 'China',       flag: '🇨🇳' },
  { id: 'europe',    ticker: 'VGK',  label: 'Europe',      flag: '🇪🇺' },
  { id: 'uk',        ticker: 'EWU',  label: 'UK',          flag: '🇬🇧' },
  { id: 'india',     ticker: 'INDA', label: 'India',       flag: '🇮🇳' },
  { id: 'brazil',    ticker: 'EWZ',  label: 'Brazil',      flag: '🇧🇷' },
  { id: 'taiwan',    ticker: 'EWT',  label: 'Taiwan',      flag: '🇹🇼' },
  { id: 'australia', ticker: 'EWA',  label: 'Australia',   flag: '🇦🇺' },
  { id: 'germany',   ticker: 'EWG',  label: 'Germany',     flag: '🇩🇪' },
  { id: 'mexico',    ticker: 'EWW',  label: 'Mexico',      flag: '🇲🇽' },
];

// ── Data fetchers ─────────────────────────────────────────────────────────────
// 2026-12-01: 모든 원천이 종가와 함께 봉 날짜(YYYY-MM-DD)를 돌려준다 — 기간 수익률을 달력으로 재고
// (휴장 주간 5봉 ≠ 1주) 원천이 늦은 날(Nasdaq 11/27 봉 지연)을 asOf·staleTickers 로 드러내기 위해.
type Series = { closes: number[]; dates: string[] };
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** 종가·시각 배열에서 null 을 같은 자리끼리 걸러 Series 로 */
function zipSeries(closes: (number | null | undefined)[], stamps: (number | null | undefined)[], toDate: (s: number) => string): Series {
  const out: Series = { closes: [], dates: [] };
  for (let i = 0; i < closes.length; i++) {
    const c = closes[i], s = stamps[i];
    if (c == null || isNaN(c) || s == null) continue;
    out.closes.push(c); out.dates.push(toDate(s));
  }
  return out;
}

// ── Source 0: Nasdaq public historical API (no auth, works from Vercel) ──────
async function fetchPricesNasdaq(ticker: string): Promise<Series> {
  const to = new Date().toISOString().slice(0, 10);
  const fromDate = new Date(Date.now() - 180 * 86400 * 1000).toISOString().slice(0, 10);
  // DESC+reverse: get most-recent 120 rows, then chronological order
  // ASC+limit=120 was wrong — missed the most recent ~6 trading days
  const url = `https://api.nasdaq.com/api/quote/${encodeURIComponent(ticker)}/historical?assetclass=etf&fromdate=${fromDate}&todate=${to}&limit=120&sortColumn=date&sortOrder=DESC&type=Historical`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36' },
    signal: AbortSignal.timeout(8000),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`Nasdaq HTTP ${res.status}`);
  const data = await res.json();
  const rows = (data?.data?.tradesTable?.rows ?? []) as Array<{ close: string; date: string }>;
  const out: Series = { closes: [], dates: [] };
  for (const r of [...rows].reverse()) { // DESC → ASC (oldest first) so pctReturn indexes work correctly
    const v = parseFloat((r.close ?? '').replace(/[$,]/g, ''));
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(r.date ?? '');
    if (isNaN(v) || v <= 0 || !m) continue;
    out.closes.push(v); out.dates.push(`${m[3]}-${m[1]}-${m[2]}`);
  }
  if (out.closes.length < 20) throw new Error(`Nasdaq: insufficient data (${out.closes.length} rows)`);
  return out;
}

// ── Source 1: Twelve Data (real-time, 800 calls/day free) ─────────────────────
async function fetchPricesTwelve(ticker: string, apiKey: string): Promise<Series> {
  const url = `https://api.twelvedata.com/time_series?symbol=${ticker}&interval=1day&outputsize=120&apikey=${apiKey}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(5000), cache: 'no-store' }); // 5s: reduce cold-start waste when Twelve is slow
  if (!res.ok) throw new Error(`Twelve HTTP ${res.status}`);
  const data = await res.json();
  if (data.status === 'error') throw new Error(data.message);
  const values: Array<{ close: string; datetime: string }> = data?.values ?? [];
  const out: Series = { closes: [], dates: [] };
  for (const v of [...values].reverse()) {
    const c = parseFloat(v.close);
    if (isNaN(c) || !/^\d{4}-\d{2}-\d{2}/.test(v.datetime ?? '')) continue;
    out.closes.push(c); out.dates.push(v.datetime.slice(0, 10));
  }
  if (out.closes.length < 20) throw new Error('Twelve: insufficient data');
  return out;
}

// ── Source 2b: Finnhub candle (free 60rpm, FINNHUB_KEY required) ─────────────
async function fetchPricesFinnhub(ticker: string, finnhubKey: string): Promise<Series> {
  const to = Math.floor(Date.now() / 1000);
  const from = to - 130 * 86400; // 130 calendar days → ~90 trading days
  const url = `https://finnhub.io/api/v1/stock/candle?symbol=${encodeURIComponent(ticker)}&resolution=D&from=${from}&to=${to}&token=${finnhubKey}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000), cache: 'no-store' });
  if (!res.ok) throw new Error(`Finnhub HTTP ${res.status}`);
  const data = await res.json();
  if (data.s !== 'ok') throw new Error(`Finnhub status: ${data.s}`);
  const out = zipSeries(data.c ?? [], data.t ?? [], (t) => ymd(t * 1000));
  if (out.closes.length < 20) throw new Error('Finnhub: insufficient data');
  return out;
}

// ── Source 3: Yahoo Finance (15-min delay, no key, primary fallback) ──────────
async function fetchPricesYahoo(ticker: string): Promise<Series> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}?interval=1d&range=120d`;
  const res = await fetch(url, {
    headers: YAHOO_HEADERS,
    signal: AbortSignal.timeout(8000),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
  const data = await res.json();
  const r0 = data?.chart?.result?.[0];
  const out = zipSeries(r0?.indicators?.quote?.[0]?.close ?? [], r0?.timestamp ?? [], (t) => ymd(t * 1000));
  if (out.closes.length < 20) throw new Error('Yahoo: insufficient data');
  return out;
}

// ── Source 2b: Yahoo Finance spark batch (up to 20 symbols per request) ──────
// Returns a map of ticker → closes[]. Missing/failed tickers are omitted.
async function fetchPricesBatchYahoo(tickers: string[]): Promise<Record<string, Series>> {
  if (tickers.length === 0) return {};
  const url = `https://query1.finance.yahoo.com/v7/finance/spark?symbols=${tickers.join(',')}&range=6mo&interval=1d`;
  const res = await fetch(url, {
    headers: YAHOO_HEADERS,
    signal: AbortSignal.timeout(12000),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`Yahoo spark HTTP ${res.status}`);
  const data = await res.json();
  const results: Array<{ symbol: string; response?: Array<{ timestamp?: number[]; indicators?: { quote?: Array<{ close?: (number | null)[] }> } }> }>
    = data?.spark?.result ?? [];
  const out: Record<string, Series> = {};
  for (const r of results) {
    const r0 = r.response?.[0];
    const series = zipSeries(r0?.indicators?.quote?.[0]?.close ?? [], r0?.timestamp ?? [], (t) => ymd(t * 1000));
    if (series.closes.length >= 20) out[r.symbol] = series;
  }
  return out;
}

// ── 마감 종가 보충 (2026-12-08) ── Nasdaq historical 은 그날 봉을 마감 몇 시간 뒤에야 싣는다
//   (12/5 정오 리포트가 12/3 종가로 EWY 1주 +20.13%). quote/info 의 'Closed at' 종가로 마지막 봉을 채운다.
const NASDAQ_INFO_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

async function fetchNasdaqClose(ticker: string) {
  const url = `https://api.nasdaq.com/api/quote/${encodeURIComponent(ticker)}/info?assetclass=etf`;
  const res = await fetch(url, {
    headers: { 'User-Agent': NASDAQ_INFO_UA },
    signal: AbortSignal.timeout(5000),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json: unknown = await res.json();
  return parseNasdaqClose(json);
}

async function topUpLatestClose(
  priceMap: Record<string, number[]>,
  dateMap: Record<string, string[]>,
  tickers: string[],
): Promise<void> {
  let spyClose;
  try {
    spyClose = await fetchNasdaqClose('SPY');
  } catch (e) {
    logger.warn('capital-flows', 'close_topup_failed', { ticker: 'SPY', error: e });
    return;
  }
  if (!spyClose) return;

  // SPY 가 이미 최신이어도 다른 종목은 늦을 수 있다 — 대상 목록으로 가른다(평일엔 대상 0 → 추가 요청 없음).
  const targetDate = spyClose.date;
  const targets = Array.from(new Set(tickers)).filter((ticker) => {
    const last = lastBarDate(dateMap[ticker]);
    return last !== null && last < targetDate && Array.isArray(priceMap[ticker]);
  });
  if (targets.length === 0) return;

  let filled = 0;
  const toFetch: string[] = [];

  for (const ticker of targets) {
    if (ticker === 'SPY') {
      const updated = appendClose({ closes: priceMap[ticker], dates: dateMap[ticker] }, spyClose);
      if (updated.dates.length > dateMap[ticker].length) {
        priceMap[ticker] = updated.closes;
        dateMap[ticker] = updated.dates;
        filled++;
      }
    } else {
      toFetch.push(ticker);
    }
  }

  const BATCH_SIZE = 5;
  for (let i = 0; i < toFetch.length; i += BATCH_SIZE) {
    if (i > 0) await new Promise((r) => setTimeout(r, 200));
    const batch = toFetch.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map(async (ticker) => {
        try {
          const c = await fetchNasdaqClose(ticker);
          if (!c) return;
          const updated = appendClose({ closes: priceMap[ticker], dates: dateMap[ticker] }, c);
          if (updated.dates.length > dateMap[ticker].length) {
            priceMap[ticker] = updated.closes;
            dateMap[ticker] = updated.dates;
            filled++;
          }
        } catch (e) {
          logger.warn('capital-flows', 'close_topup_failed', { ticker, error: e });
        }
      }),
    );
  }

  logger.info('capital-flows', 'close_topup', { date: targetDate, filled, of: targets.length });
}

// ── Batch fetch: split tickers into ≤20 chunks, fetch in parallel ─────────────
async function fetchAllPrices(
  allTickers: string[],
  twelveKey: string | null,
  finnhubKey: string | null,
): Promise<{ priceMap: Record<string, number[]>; dateMap: Record<string, string[]>; sourceCount: Record<string, number> }> {
  const priceMap: Record<string, number[]> = {};
  const dateMap: Record<string, string[]> = {};
  const put = (t: string, s: Series) => { priceMap[t] = s.closes; dateMap[t] = s.dates; };
  const sourceCount: Record<string, number> = {};

  if (twelveKey) {
    // Twelve Data: individual fetches (no batch endpoint)
    await Promise.all(
      allTickers.map(async (ticker) => {
        try {
          put(ticker, await fetchPricesTwelve(ticker, twelveKey));
          sourceCount['twelve'] = (sourceCount['twelve'] ?? 0) + 1;
        } catch (e) {
          logger.warn('capital-flows', 'twelve_failed', { ticker, error: e });
          // leave priceMap[ticker] undefined — checked below
        }
      })
    );

    const twelveSuccess = sourceCount['twelve'] ?? 0;
    if (twelveSuccess > allTickers.length / 2) {
      // Twelve Data mostly succeeded — fill missing slots with individual Yahoo
      const failed = allTickers.filter(t => !(priceMap[t]?.length > 0));
      await Promise.all(failed.map(async t => {
        try { put(t, await fetchPricesYahoo(t)); sourceCount['yahoo'] = (sourceCount['yahoo'] ?? 0) + 1; }
        catch { priceMap[t] = []; sourceCount['failed'] = (sourceCount['failed'] ?? 0) + 1; }
      }));
      return { priceMap, dateMap, sourceCount };
    }

    // Twelve Data mostly failed (rate-limit / key exhausted) — fall through to Yahoo batch.
    // 41 concurrent individual Yahoo calls would trigger rate-block; batch is safer.
    logger.warn('capital-flows', 'twelve_mass_failure_batch_fallback', { success: twelveSuccess, total: allTickers.length });
    // Reset priceMap for Yahoo batch re-population
    for (const t of allTickers) { delete priceMap[t]; delete dateMap[t]; }
    sourceCount['twelve'] = 0;
  }

  // Yahoo v7 spark batch: ≤20 per request, 3 parallel batches for ~41 tickers
  // (runs when no twelve key OR when twelve data mass-failed)
  const BATCH_SIZE = 20;
  const batches: string[][] = [];
  for (let i = 0; i < allTickers.length; i += BATCH_SIZE) {
    batches.push(allTickers.slice(i, i + BATCH_SIZE));
  }

  const batchResults = await Promise.allSettled(
    batches.map((batch) => fetchPricesBatchYahoo(batch))
  );

  const failed: string[] = [];
  for (let i = 0; i < batchResults.length; i++) {
    const r = batchResults[i];
    if (r.status === 'fulfilled') {
      const batchTickers = batches[i];
      for (const ticker of batchTickers) {
        if (r.value[ticker]) {
          put(ticker, r.value[ticker]);
          sourceCount['yahoo'] = (sourceCount['yahoo'] ?? 0) + 1;
        } else {
          failed.push(ticker);
        }
      }
    } else {
      logger.warn('capital-flows', 'batch_failed', { batch: i, error: r.reason });
      failed.push(...batches[i]);
    }
  }

  // Nasdaq public API fallback — no auth, works from Vercel IPs where Yahoo is blocked.
  // 5 concurrent with 200ms delay to stay well within Nasdaq rate limits.
  let stillFailed = [...failed];
  if (stillFailed.length > 0) {
    const CONCURRENT = 5;
    const DELAY_MS = 200;
    for (let i = 0; i < stillFailed.length; i += CONCURRENT) {
      const batch = stillFailed.slice(i, i + CONCURRENT);
      const settled = await Promise.allSettled(
        batch.map(async (ticker) => {
          try { return { ticker, prices: await fetchPricesNasdaq(ticker) }; }
          catch { return null; }
        })
      );
      for (const r of settled) {
        if (r.status === 'fulfilled' && r.value) {
          put(r.value.ticker, r.value.prices);
          sourceCount['nasdaq'] = (sourceCount['nasdaq'] ?? 0) + 1;
        }
      }
      if (i + CONCURRENT < stillFailed.length) {
        await new Promise(res => setTimeout(res, DELAY_MS));
      }
    }
    const prevFailCount = stillFailed.length;
    stillFailed = stillFailed.filter(t => !(priceMap[t]?.length > 0));
    if (stillFailed.length < prevFailCount) {
      logger.info('capital-flows', 'nasdaq_recovered', { recovered: prevFailCount - stillFailed.length, remaining: stillFailed.length });
    }
  }

  // Finnhub fallback for tickers still missing after throttled Yahoo v8
  if (finnhubKey && stillFailed.length > 0) {
    logger.warn('capital-flows', 'yahoo_batch_failed_finnhub_fallback', { failed: stillFailed.length });
    await Promise.all(stillFailed.map(async (ticker) => {
      try {
        put(ticker, await fetchPricesFinnhub(ticker, finnhubKey));
        sourceCount['finnhub'] = (sourceCount['finnhub'] ?? 0) + 1;
      } catch {
        priceMap[ticker] = [];
        sourceCount['failed'] = (sourceCount['failed'] ?? 0) + 1;
      }
    }));
  } else {
    for (const ticker of stillFailed) {
      priceMap[ticker] = [];
      sourceCount['failed'] = (sourceCount['failed'] ?? 0) + 1;
    }
  }

  await topUpLatestClose(priceMap, dateMap, allTickers);
  return { priceMap, dateMap, sourceCount };
}

// ── Analytics ─────────────────────────────────────────────────────────────────

function pctReturn(prices: number[], days: number): number | null {
  if (prices.length < days + 1) return null;
  const last = prices[prices.length - 1];
  const prev = prices[prices.length - 1 - days];
  return parseFloat(((last - prev) / prev * 100).toFixed(2));
}

/** Scan back to find roughly when the group spread first became significant (≥1%/wk).
 *  maxWeeks bounds the lookback — the caller passes the selected timeframe so that
 *  e.g. a "1주 기준" view doesn't report a 13주-전 start. */
function estimateRotationStart(
  priceMap: Record<string, number[]>,
  toGroup: string,
  fromGroup: string,
  assets: typeof ASSETS,
  maxWeeks: number = 12,
): { weeksAgo: number; startDate: string; momentum: 'accelerating' | 'holding' | 'fading' } {
  const toTickers = assets.filter((a) => a.group === toGroup).map((a) => a.ticker);
  const fromTickers = assets.filter((a) => a.group === fromGroup).map((a) => a.ticker);

  const avgGroupReturn = (tickers: string[], daysBack: number, window: number): number => {
    const rets = tickers
      .map((t) => {
        const p = priceMap[t] ?? [];
        const end = p.length - daysBack;
        if (end < window + 1) return null;
        const slice = p.slice(0, end);
        return pctReturn(slice, window);
      })
      .filter((v): v is number => v !== null);
    return rets.length ? rets.reduce((a, b) => a + b, 0) / rets.length : 0;
  };

  // Scan back in 1-week steps (bounded by maxWeeks) to find start of divergence.
  // Default to maxWeeks so a rotation that spans the full window reports the correct age,
  // not "1 week ago" (the old off-by-direction bug).
  let weeksAgo = maxWeeks;
  for (let w = maxWeeks; w >= 1; w--) {
    const toRet = avgGroupReturn(toTickers, w * 5, 5);
    const fromRet = avgGroupReturn(fromTickers, w * 5, 5);
    if (toRet - fromRet < 0.5) {
      weeksAgo = Math.min(w + 1, maxWeeks);
      break;
    }
  }

  // Momentum: compare 1w spread vs 4w average weekly spread
  const spread1w = avgGroupReturn(toTickers, 0, 5) - avgGroupReturn(fromTickers, 0, 5);
  const spread4wPerWeek = (avgGroupReturn(toTickers, 0, 20) - avgGroupReturn(fromTickers, 0, 20)) / 4;
  const momentum: 'accelerating' | 'holding' | 'fading' =
    spread1w > spread4wPerWeek * 1.3 ? 'accelerating' :
    spread1w < spread4wPerWeek * 0.4 ? 'fading' : 'holding';

  const start = new Date();
  start.setDate(start.getDate() - weeksAgo * 7);
  const startDate = start.toISOString().split('T')[0];

  return { weeksAgo, startDate, momentum };
}

// Group IDs are returned to client; client resolves labels via i18n
// Removed GROUP_LABELS (was Korean-only; replaced with stable group IDs)

type RotationEntry = {
  from: string; to: string; magnitude: number;
  weeksAgo: number; startDate: string; momentum: 'accelerating' | 'holding' | 'fading';
};

type AssetResult = { id: string; label: string; flag: string; group: string; ticker: string; ret1w: number | null; ret4w: number | null; ret13w: number | null; sparkline?: number[] };

function buildRotations(
  results: AssetResult[],
  priceMap: Record<string, number[]>,
  retKey: 'ret1w' | 'ret4w' | 'ret13w',
  minSpread: number,
  maxWeeks: number,
): RotationEntry[] {
  const groupPerf: Record<string, number[]> = {};
  for (const r of results) {
    const val = r[retKey];
    if (val == null) continue;
    if (!groupPerf[r.group]) groupPerf[r.group] = [];
    groupPerf[r.group].push(val);
  }
  const groupAvg = Object.entries(groupPerf).map(([group, vals]) => ({
    group,
    avg: parseFloat((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2)),
  })).sort((a, b) => b.avg - a.avg);

  const rotations: RotationEntry[] = [];
  for (let i = 0; i < groupAvg.length; i++) {
    for (let j = i + 1; j < groupAvg.length; j++) {
      const spread = groupAvg[i].avg - groupAvg[j].avg;
      if (spread > minSpread) {
        const timing = estimateRotationStart(priceMap, groupAvg[i].group, groupAvg[j].group, ASSETS, maxWeeks);
        rotations.push({
          from: groupAvg[j].group,
          to: groupAvg[i].group,
          magnitude: parseFloat(spread.toFixed(1)),
          ...timing,
        });
      }
    }
  }
  return rotations.sort((a, b) => b.magnitude - a.magnitude).slice(0, 5);
}

// timeframe → (retKey, rotKey, maxWeeks) 일관 매핑은 src/lib/timeframes.ts 의 TIMEFRAME 단일 소스
// 에서 파생. detectRotation 는 의도적으로 const 그대로 import 함 (런타임 의존 줄이기).
import { TIMEFRAME } from '@/lib/timeframes';

function detectRotation(results: AssetResult[], priceMap: Record<string, number[]>, thresholds = { '1w': 0.5, '4w': 1.5, '13w': 3.0 }) {
  // 2026-07-04 (ChatGPT 리뷰 차용): 이 값들은 *가격수익률* 정렬이지 실측 자금유입이 아님 — "inflow" 명칭이
  //   LLM/사용자에게 순유입으로 오독되는 순환논리의 근원. 정직한 명칭(topReturnLeaders/Laggards)을 1차로,
  //   topInflows/topOutflows 는 하위호환 별칭(deprecated)으로만 유지. 1w 정렬도 추가(최근성).
  const sorted4w = [...results].sort((a, b) => (b.ret4w ?? -999) - (a.ret4w ?? -999));
  const sorted1w = [...results].sort((a, b) => (b.ret1w ?? -999) - (a.ret1w ?? -999));
  const topReturnLeaders4w = sorted4w.slice(0, 5);
  const topReturnLaggards4w = sorted4w.slice(-5).reverse();
  const topReturnLeaders1w = sorted1w.slice(0, 5);
  const topReturnLaggards1w = sorted1w.slice(-5).reverse();
  const topInflows = topReturnLeaders4w;   // deprecated alias (UI 하위호환)
  const topOutflows = topReturnLaggards4w; // deprecated alias

  const groupPerf: Record<string, number[]> = {};
  for (const r of results) {
    if (r.ret4w == null) continue;
    if (!groupPerf[r.group]) groupPerf[r.group] = [];
    groupPerf[r.group].push(r.ret4w);
  }
  const groupAvg = Object.entries(groupPerf).map(([group, vals]) => ({
    group,
    avg4w: parseFloat((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2)),
  })).sort((a, b) => b.avg4w - a.avg4w);

  return {
    topReturnLeaders1w, topReturnLaggards1w, topReturnLeaders4w, topReturnLaggards4w,
    measurement: 'price_return_proxy',
    warning: 'Returns are rotation proxies, not measured fund flows',
    topInflows,   // deprecated: = topReturnLeaders4w
    topOutflows,  // deprecated: = topReturnLaggards4w
    groupAvg,
    // maxWeeks 는 TIMEFRAME 단일 소스에서 파생. 1주 탭에서 "3주 전 시작" 같은 모순 라벨이
    // 다시 발생하지 않도록 retKey/maxWeeks 를 한 객체에서만 읽음.
    rotations1w:  buildRotations(results, priceMap, TIMEFRAME['1w'].retKey,  thresholds['1w'],  TIMEFRAME['1w'].weeks),
    rotations4w:  buildRotations(results, priceMap, TIMEFRAME['4w'].retKey,  thresholds['4w'],  TIMEFRAME['4w'].weeks),
    rotations13w: buildRotations(results, priceMap, TIMEFRAME['13w'].retKey, thresholds['13w'], TIMEFRAME['13w'].weeks),
  };
}

// ── Main handler ──────────────────────────────────────────────────────────────

export async function GET(req: Request) {
  const force = new URL(req.url).searchParams.get('refresh') === '1' || new URL(req.url).searchParams.get('force') === '1';
  const redis = createRedis();
  const twelveKey = process.env.TWELVE_DATA_KEY?.trim() || null;
  const finnhubKey = process.env.FINNHUB_KEY?.trim() || null;
  const dataSource = twelveKey ? 'Twelve Data' : 'Yahoo Finance';
  const cacheKey = `flowvium:capital-flows:v12:${twelveKey ? 'twelve' : 'yahoo'}`;

  // Module-level memory cache — force=1 시 skip
  if (!force && !redis && CAPITAL_MEMORY_CACHE && Date.now() < CAPITAL_MEMORY_CACHE.expiresAt) {
    logger.info('capital-flows', 'memory_cache_hit');
    return NextResponse.json(CAPITAL_MEMORY_CACHE.data, { headers: CDN_HEADERS });
  }

  let staleResult: object | null = null;
  if (redis && !force) {
    try {
      const [fresh, staleSrc, staleUniversal] = await Promise.allSettled([
        redis.get<object>(cacheKey),
        redis.get<object>(`${STALE_KEY_PREFIX}:${twelveKey ? 'twelve' : 'yahoo'}`),
        redis.get<object>(`${STALE_KEY_PREFIX}:any`),
      ]);
      if (fresh.status === 'fulfilled' && fresh.value) {
        return NextResponse.json(fresh.value, { headers: CDN_HEADERS });
      }
      staleResult = (staleSrc.status === 'fulfilled' && staleSrc.value)
        ? staleSrc.value
        : (staleUniversal.status === 'fulfilled' ? staleUniversal.value : null);
      // Stale fallback — staleResult age 검증 (24h 초과면 stale도 무시하고 fresh fetch)
      if (staleResult) {
        const staleAge = (staleResult as { updatedAt?: string }).updatedAt
          ? Date.now() - new Date((staleResult as { updatedAt: string }).updatedAt).getTime()
          : Infinity;
        if (staleAge < 24 * 3600 * 1000) {
          logger.info('capital-flows', 'serving_stale_immediately', { ageHr: (staleAge / 3600000).toFixed(1) });
          return NextResponse.json({ ...(staleResult as object), stale: true }, { headers: CDN_HEADERS });
        }
        logger.warn('capital-flows', 'stale_too_old', { ageHr: (staleAge / 3600000).toFixed(1) });
        staleResult = null; // 강제 fresh fetch
      }
    } catch (e) { logger.warn('capital-flows', 'cache_read_error', { error: e }); }
  }

  const allTickers = Array.from(new Set([
    ...ASSETS.map((a) => a.ticker),
    ...COUNTRIES.map((c) => c.ticker),
    ...FACTORS.map((f) => f.ticker),
    ...SECTORS.map((s) => s.ticker),
  ]));

  const { priceMap, dateMap, sourceCount } = await fetchAllPrices(allTickers, twelveKey, finnhubKey);
  // 기간 수익률: 봉 날짜가 있으면 달력(1주=7일·4주=28일·13주=91일), 없을 때만 봉 개수.
  const periodRet = (t: string, calDays: number, bars: number): number | null => {
    const p = priceMap[t] ?? [], d = dateMap[t] ?? [];
    return d.length && d.length === p.length ? calendarReturn(p, d, calDays) : pctReturn(p, bars);
  };
  const rets = (t: string) => ({ ret1w: periodRet(t, 7, 5), ret4w: periodRet(t, 28, 20), ret13w: periodRet(t, 91, 65) });
  const freshness = staleTickers(dateMap);
  if (Object.keys(freshness.stale).length) logger.warn('capital-flows', 'stale_bars', { asOf: freshness.asOf, stale: freshness.stale });

  // Describe which sources actually provided data
  const sourceSummary = Object.entries(sourceCount)
    .filter(([s]) => s !== 'failed')
    .filter(([, n]) => (n as number) > 0)
    .map(([s, n]) => ({ twelve: 'Twelve Data', yahoo: 'Yahoo Finance', nasdaq: 'Nasdaq', finnhub: 'Finnhub' }[s] ?? s) + ` ×${n}`)
    .join(' + ');

  const results = ASSETS.map((asset) => {
    const prices = priceMap[asset.ticker] ?? [];
    const sparkline = prices.length >= 5 ? prices.slice(-26).map(p => parseFloat(p.toFixed(2))) : undefined;
    return {
      id: asset.id,
      label: asset.label,
      flag: asset.flag,
      group: asset.group,
      ticker: asset.ticker,
      ...rets(asset.ticker),
      sparkline,
    };
  }).filter((r) => r.ret4w != null || r.ret13w != null);

  // Karpathy Loop: 동적 임계값 (정확도 기반 자동 조정)
  const thresholds = redis ? await getEffectiveThresholds(redis) : { '1w': 0.5, '4w': 1.5, '13w': 3.0 };

  const flow = detectRotation(results, priceMap, thresholds);


  function goldSignal(g: number | null, d: number | null): string {
    if (g == null || d == null) return 'mixed';
    return g > d + 2 ? 'gold_preferred' : d > g + 2 ? 'dollar_preferred' : 'mixed';
  }

  const goldVsDollar = {
    // 1w
    goldRet1w:  periodRet('GLD', 7, 5),
    dollarRet1w: periodRet('UUP', 7, 5),
    signal1w: goldSignal(periodRet('GLD', 7, 5), periodRet('UUP', 7, 5)),
    // 4w
    goldRet4w:  periodRet('GLD', 28, 20),
    dollarRet4w: periodRet('UUP', 28, 20),
    signal4w: goldSignal(periodRet('GLD', 28, 20), periodRet('UUP', 28, 20)),
    // 13w
    goldRet13w:  periodRet('GLD', 91, 65),
    dollarRet13w: periodRet('UUP', 91, 65),
    signal13w: goldSignal(periodRet('GLD', 91, 65), periodRet('UUP', 91, 65)),
  };

  // ── Country flows ─────────────────────────────────────────────────────────
  const countryResults = COUNTRIES.map((c) => {
    return {
      id: c.id, label: c.label, flag: c.flag, ticker: c.ticker,
      ...rets(c.ticker),
    };
  }).filter((r) => r.ret4w != null || r.ret13w != null);

  // Build country rotation (top 3 pairs per timeframe)
  function buildCountryRotations(retKey: 'ret1w' | 'ret4w' | 'ret13w', minSpread: number) {
    const sorted = [...countryResults].sort((a, b) => (b[retKey] ?? -999) - (a[retKey] ?? -999));
    const pairs: { from: string; fromFlag: string; fromId: string; to: string; toFlag: string; toId: string; magnitude: number; momentum: 'accelerating' | 'holding' | 'fading' }[] = [];
    for (let i = 0; i < Math.min(sorted.length, 4); i++) {
      for (let j = sorted.length - 1; j >= Math.max(0, sorted.length - 4); j--) {
        if (i >= j) continue;
        const vi = sorted[i][retKey]; const vj = sorted[j][retKey];
        if (vi == null || vj == null) continue;
        const spread = parseFloat((vi - vj).toFixed(1));
        if (spread > minSpread) {
          // Estimate momentum: compare 1w vs 4w per-week
          const spread1w = (sorted[i].ret1w ?? 0) - (sorted[j].ret1w ?? 0);
          const spread4wPerWeek = ((sorted[i].ret4w ?? 0) - (sorted[j].ret4w ?? 0)) / 4;
          const momentum: 'accelerating' | 'holding' | 'fading' =
            spread1w > spread4wPerWeek * 1.3 ? 'accelerating' :
            spread1w < spread4wPerWeek * 0.4 ? 'fading' : 'holding';
          pairs.push({ from: sorted[j].label, fromFlag: sorted[j].flag, fromId: sorted[j].id, to: sorted[i].label, toFlag: sorted[i].flag, toId: sorted[i].id, magnitude: spread, momentum });
        }
      }
    }
    return pairs.sort((a, b) => b.magnitude - a.magnitude).slice(0, 4);
  }

  const countryFlow = {
    countries: countryResults,
    rotations1w:  buildCountryRotations('ret1w',  0.5),
    rotations4w:  buildCountryRotations('ret4w',  1.5),
    rotations13w: buildCountryRotations('ret13w', 3.0),
  };

  // ── Smart Beta factor performance ─────────────────────────────────────────
  const factorPerformance = FACTORS.map(f => {
    return {
      id: f.id, label: f.label, flag: f.flag, ticker: f.ticker, desc: f.desc,
      ...rets(f.ticker),
    };
  }).filter(f => f.ret4w != null || f.ret13w != null);

  // ── US Sector performance ─────────────────────────────────────────────────
  const sectorPerformance = SECTORS.map(s => {
    return {
      id: s.id, label: s.label, flag: s.flag, ticker: s.ticker,
      ...rets(s.ticker),
    };
  }).filter(s => s.ret4w != null || s.ret13w != null);

  const response = {
    assets: results, flow, goldVsDollar, countryFlow, factorPerformance, sectorPerformance,
    dataSource: sourceSummary || dataSource,
    // top-level source: 한 자산이라도 fetch 됐으면 'live', 모두 실패면 'stale'(stale fallback) 또는 'empty'
    source: results.length > 0 ? 'live' : (staleResult ? 'stale' : 'empty'),
    assetCount: results.length,
    // 2026-12-01: 가격 기준일(가장 최근 봉)과 그보다 늦은 종목 — 원천 지연을 숨기지 않는다
    asOf: freshness.asOf,
    staleTickers: freshness.stale,
    periodBasis: 'calendar' as const,
    updatedAt: new Date().toISOString(),
  };

  const hasData = results.length > 0;
  if (redis) {
    try {
      const staleKey = `${STALE_KEY_PREFIX}:${twelveKey ? 'twelve' : 'yahoo'}`;
      await loggedRedisSet(redis, 'api.capital-flows', cacheKey, response, { ex: CACHE_TTL });
      if (hasData) {
        // Write source-specific and universal stale keys — universal survives source changes
        await Promise.all([
          loggedRedisSet(redis, 'api.capital-flows', staleKey, response, {}),
          loggedRedisSet(redis, 'api.capital-flows', `${STALE_KEY_PREFIX}:any`, response, {}),
        ]);
      }
      logger.info('capital-flows', 'cache_saved', { assets: results.length, failedTickers: sourceCount['failed'] ?? 0 });

      // Karpathy Loop: 로테이션 신호 저장 (1W/4W/13W 각각)
      const TICKER_MAP: Record<string, string> = {
        equity: 'SPY', bonds: 'TLT', alts: 'GLD', commodities: 'USO',
        oil: 'USO', energy: 'XLE', agri: 'DBA', currency: 'UUP',
      };
      const signalPromises: Promise<void>[] = [];
      for (const tf of ['1w', '4w', '13w'] as const) {
        const key = TIMEFRAME[tf].rotKey;
        const rots = (flow as Record<string, unknown>)[key] as Array<{ from: string; to: string; magnitude: number }> ?? [];
        if (rots.length) {
          signalPromises.push(logRotationSignals(redis, rots, tf, TICKER_MAP));
        }
      }
      if (signalPromises.length) await Promise.all(signalPromises).catch(() => {});
    } catch (e) { logger.warn('capital-flows', 'cache_write_error', { error: e }); }
  }

  // All price sources failed — serve stale cache to preserve flow-analysis downstream
  if (!hasData && staleResult) {
    logger.info('capital-flows', 'stale_fallback', { note: 'All price sources failed, serving stale' });
    return NextResponse.json({ ...(staleResult as object), stale: true }, { headers: CDN_HEADERS });
  }

  // Module-level memory cache write (no-Redis path)
  if (!redis) {
    CAPITAL_MEMORY_CACHE = { data: response, expiresAt: Date.now() + CAPITAL_MEMORY_TTL_MS };
    logger.info('capital-flows', 'memory_cache_written', { assets: results.length });
  }

  return NextResponse.json(response, { headers: CDN_HEADERS });
}
