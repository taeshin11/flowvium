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
