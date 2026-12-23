/**
 * us-releases.mjs — 2027 미국 지표 발표일(미국 날짜, 오전 8:30 ET). 발표일을 쓰는 곳은 모두 여기서 가져간다.
 * 출처(2026-12-23 확인): 백악관 예산관리국 whitehouse.gov/wp-content/uploads/2026/10/FY2027-PFEI.pdf,
 *   bea.gov/news/schedule/next-year, census.gov/retail/release_schedule.html — 셋이 서로 맞는다.
 * ISM 은 2027 일정을 아직 안 냈다 — 짐작해서 넣지 않는다. 시험 scripts/lib/us-releases.test.mjs.
 */
// 1월~12월의 발표일
const DAYS_2027 = {
  jobs: [8, 5, 5, 2, 7, 4, 2, 6, 3, 8, 5, 3],
  cpi: [13, 11, 10, 13, 12, 10, 14, 11, 14, 14, 10, 10],
  ppi: [14, 12, 12, 14, 13, 11, 15, 10, 10, 15, 12, 15],
  pce: [28, 25, 31, 29, 27, 25, 29, 25, 30, 28, 24, 22],
  gdp: [28, 25, 31, 29, 27, 25, 29, 25, 30, 28, 24, 22],
  retail: [15, 17, 16, 16, 14, 16, 16, 16, 16, 15, 16, 15],
};
const p2 = (n) => String(n).padStart(2, '0');

/** @param {'jobs'|'cpi'|'ppi'|'pce'|'gdp'|'retail'} id @returns {string[]} */
export const releases2027 = (id) => DAYS_2027[id].map((d, i) => `2027-${p2(i + 1)}-${p2(d)}`);

/** 그날 뒤의 첫 목요일(주간 실업수당 청구). 연휴 주에 하루 당겨지는 것은 모른다. */
export function nextThursday(today) {
  const t = Date.parse(`${today}T00:00:00Z`), add = ((4 - new Date(t).getUTCDay() + 7) % 7) || 7;
  return new Date(t + add * 86400_000).toISOString().slice(0, 10);
}

/**
 * from~to 의 발표일. FRED 가 날짜를 낸 달은 FRED(미뤄진 발표를 안다), 안 낸 달은 공식 표.
 * live 는 from 이 든 달 1일부터 to 가 든 달 말일까지 받아서 넘긴다 — 범위 밖으로 미뤄진 것을 알아야 옛 날짜를 안 낸다.
 * @param {'jobs'|'cpi'|'ppi'|'pce'|'gdp'|'retail'} id @param {string[]} live @param {string} from @param {string} to @returns {string[]}
 */
export function releaseDatesBetween(id, live, from, to) {
  const known = new Set(live.map((d) => d.slice(0, 7)));
  return [...new Set([...live, ...releases2027(id).filter((d) => !known.has(d.slice(0, 7)))])].filter((d) => d >= from && d <= to).sort();
}
