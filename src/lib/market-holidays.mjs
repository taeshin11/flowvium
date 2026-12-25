// market-holidays.mjs — 그 날짜에 한국·미국 거래소가 쉬는가. 날짜 목록이 아니라 규칙으로 셈한다(음력은 Intl 의 dangi 달력).
// 왜(2026-12-25): 장 상황을 시각만으로 정해서, 두 시장 다 쉬는 성탄절 보고서 세 편이 "장중"·"개장을 앞둔"이라고 썼다.
// 모르는 것: 임시공휴일·선거일·국가 애도일처럼 그때그때 정하는 휴장, 한국의 늦은 개장(새해 첫 거래일·수능일).
const DAY = 86_400_000;
const utc = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
const iso = (t) => t.toISOString().slice(0, 10);
const plus = (t, n) => new Date(t.getTime() + n * DAY);
const dow = (t) => t.getUTCDay();
const weekend = (t) => dow(t) === 0 || dow(t) === 6;
/** 그 달의 n번째 요일(n<0 이면 뒤에서). */
const nth = (y, m, wd, n) => {
  if (n > 0) { const first = utc(y, m, 1); return plus(first, (wd - dow(first) + 7) % 7 + (n - 1) * 7); }
  const last = utc(y, m + 1, 0); return plus(last, -((dow(last) - wd + 7) % 7));
};
/** 부활절(그레고리력 계산법). */
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
  return utc(y, Math.floor(n / 31), n % 31 + 1);
}

function usYear(y) {
  // 토요일이면 앞 금요일, 일요일이면 뒤 월요일. 새해 첫날이 토요일이면 앞당겨 쉬지 않는다(거래소 규칙 7.2).
  const obs = (t) => (dow(t) === 6 ? plus(t, -1) : dow(t) === 0 ? plus(t, 1) : t);
  const ny = utc(y, 1, 1);
  return new Set([...(dow(ny) === 6 ? [] : [obs(ny)]), nth(y, 1, 1, 3), nth(y, 2, 1, 3), plus(easter(y), -2), nth(y, 5, 1, -1),
    ...(y >= 2022 ? [obs(utc(y, 6, 19))] : []), obs(utc(y, 7, 4)), nth(y, 9, 1, 1), nth(y, 11, 4, 4), obs(utc(y, 12, 25))].map(iso));
}

const DANGI = new Intl.DateTimeFormat('en-u-ca-dangi', { timeZone: 'UTC', month: 'numeric', day: 'numeric' });
/** 음력 m월 d일의 양력 날짜(윤달은 'bis' 가 붙어 걸리지 않는다). */
function lunar(y, m, d) {
  for (let t = utc(y, 1, 15); t.getUTCFullYear() === y; t = plus(t, 1)) {
    const p = Object.fromEntries(DANGI.formatToParts(t).map((x) => [x.type, x.value]));
    if (p.month === String(m) && p.day === String(d)) return t;
  }
  throw new Error(`음력 ${m}/${d} 를 ${y}년에서 못 찾았다`);
}

function krYear(y) {
  const off = new Set(), sub = [];
  const add = (t) => off.add(iso(t));
  const seol = lunar(y, 1, 1), chu = lunar(y, 8, 15);
  for (const c of [seol, chu]) { const days = [-1, 0, 1].map((n) => plus(c, n)); days.forEach(add); sub.push({ days, sundayOnly: true }); }
  // 대체공휴일: 토·일과 겹치면 다음 평일. 설·추석은 일요일만.
  for (const t of [utc(y, 3, 1), utc(y, 5, 5), lunar(y, 4, 8), ...(y >= 2026 ? [utc(y, 7, 17)] : []), utc(y, 8, 15), utc(y, 10, 3), utc(y, 10, 9), utc(y, 12, 25)]) {
    // 같은 날 두 공휴일이 겹쳐도 하루 더 쉰다(2025 어린이날·부처님오신날).
    const since = [iso(lunar(y, 4, 8)), `${y}-12-25`].includes(iso(t)) ? 2023 : 2022;   // 부처님오신날·성탄절 대체휴일은 2023년부터
    if (y >= since) sub.push({ days: [t], sundayOnly: false, clash: off.has(iso(t)) });
    add(t);
  }
  add(utc(y, 1, 1)); add(utc(y, 6, 6));
  for (const { days, sundayOnly, clash } of sub) {
    if (!clash && !days.some((t) => (sundayOnly ? dow(t) === 0 : weekend(t)))) continue;
    let t = plus(days.at(-1), 1);
    while (weekend(t) || off.has(iso(t))) t = plus(t, 1);
    add(t);
  }
  // 거래소만 쉬는 날: 근로자의 날, 연말 마지막 평일.
  add(utc(y, 5, 1));
  let end = utc(y, 12, 31); while (weekend(end)) end = plus(end, -1); add(end);
  return off;
}

/** 미국이 13시에 닫는 날: 7/3·추수감사절 다음 날·12/24(그날이 평일이고 휴장이 아닐 때). 12/25 아침 보고서가 이미 끝난 장을 "장중"이라 썼다. */
export function isUsEarlyClose(date) {
  const y = Number(date.slice(0, 4));
  return [utc(y, 7, 3), plus(nth(y, 11, 4, 4), 1), utc(y, 12, 24)].some((t) => iso(t) === date && !weekend(t)) && !isExchangeHoliday('us', date);
}

const cache = new Map();
/** @param {'kr'|'us'} market @param {string} date 그 시장 현지 날짜 YYYY-MM-DD */
export function isExchangeHoliday(market, date) {
  const y = Number(date.slice(0, 4)), key = `${market}${y}`;
  if (!cache.has(key)) cache.set(key, market === 'us' ? usYear(y) : krYear(y));
  return cache.get(key).has(date);
}
