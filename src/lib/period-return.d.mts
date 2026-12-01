export function lastBarDate(dates: string[] | null | undefined): string | null;
export function calendarReturn(closes: number[], dates: string[], calDays: number): number | null;
export function staleTickers(dateMap: Record<string, string[]>): { asOf: string | null; stale: Record<string, string> };
