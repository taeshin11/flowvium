export function lastBarDate(dates: string[] | null | undefined): string | null;
export function calendarReturn(closes: number[], dates: string[], calDays: number): number | null;
export function staleTickers(dateMap: Record<string, string[]>): { asOf: string | null; stale: Record<string, string> };

export interface NasdaqClose {
  date: string;
  close: number;
}

export interface PriceSeries {
  closes: number[];
  dates: string[];
}

export function parseNasdaqClose(info: unknown): NasdaqClose | null;
export function appendClose(series: PriceSeries, c: NasdaqClose | null | undefined): PriceSeries;

export interface YahooQuoteMeta {
  regularMarketPrice?: number;
  regularMarketChangePercent?: number;
  regularMarketTime?: number;
  exchangeTimezoneName?: string;
  /** Yahoo 자기 시계열의 마지막 두 봉(배당락 감지용) */
  tail?: PriceSeries;
}

export interface DistributionAdjustment {
  date: string;
  factor: number;
}

export interface DistributionEvent {
  date: string;
  amount: number;
}

export function detectLastBarDistribution(
  series: PriceSeries | null | undefined,
  meta: YahooQuoteMeta | null | undefined,
): DistributionAdjustment | null;

export function distributionFactorsFromEvents(
  series: PriceSeries | null | undefined,
  events: readonly DistributionEvent[] | null | undefined,
): DistributionAdjustment[];

export function applyDistributions(
  series: PriceSeries,
  adjustments: readonly DistributionAdjustment[] | null | undefined,
): PriceSeries;
export function unixToExchangeDate(unixSec: number, timeZone?: string): string | null;
export function yahooTail(stamps: (number | null | undefined)[], closes: (number | null | undefined)[], meta: YahooQuoteMeta | null | undefined): PriceSeries | undefined;
export function isMissingBarArtifact(series: { closes: number[]; dates: string[] }, entry: { date: string; factor: number }): boolean;
/** 두 출처의 기간 수익률이 maxGap(%p) 넘게 다른 기간. 못 견주면 null */
export function returnConflicts(a: PriceSeries | null | undefined, b: PriceSeries | null | undefined, days: number[], maxGap?: number): { days: number; a: number; b: number }[] | null;
