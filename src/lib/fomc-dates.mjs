/**
 * fomc-dates.mjs — 연준 회의 결정일(미국 날짜). 회의일을 쓰는 곳은 모두 여기서 가져간다.
 * 출처: federalreserve.gov/monetarypolicy/fomccalendars.htm (2026-12-09 갱신판을 12/23 에 확인).
 * 2028 일정이 나오면 여기만 늘린다 — 남은 회의가 없으면 scripts/lib/fomc-dates.test.mjs [4] 가 실패한다.
 * sep: 경제전망·점도표가 같이 나오는 회의.
 */
export const FOMC_DECISIONS = [
  { date: '2026-01-28', sep: false }, { date: '2026-03-18', sep: true }, { date: '2026-04-29', sep: false }, { date: '2026-06-17', sep: true },
  { date: '2026-07-29', sep: false }, { date: '2026-09-16', sep: true }, { date: '2026-10-28', sep: false }, { date: '2026-12-09', sep: true },
  { date: '2027-01-27', sep: false }, { date: '2027-03-17', sep: true }, { date: '2027-04-28', sep: false }, { date: '2027-06-09', sep: true },
  { date: '2027-07-28', sep: false }, { date: '2027-09-15', sep: true }, { date: '2027-10-27', sep: false }, { date: '2027-11-17', sep: true },
];

/** 날짜 문자열에 n일. */
export const shiftDay = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

/** 발표를 한국에서 보는 날(미국 오후 2시 = 한국 다음 날 새벽). */
export const fomcKst = () => FOMC_DECISIONS.map((f) => shiftDay(f.date, 1));

/** 오후 2시(뉴욕)의 UTC 시각 — 서머타임이면 18시, 아니면 19시. */
export function decisionUtcTime(date) {
  const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date(`${date}T18:00:00Z`)));
  return h === 14 ? '18:00:00' : '19:00:00';
}
