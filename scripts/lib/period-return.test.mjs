// period-return — '1주/4주/13주' 수익률을 달력 날짜로 잰다 (2026-12-01).
// 사건: 추수감사절 주간에 5봉 전이 11/20(10일 전 저점)이라 EWY '1주' +17.4%.
//       Nasdaq 일봉에 11/27 봉이 늦게 들어와 11/28~12/1 정오 리포트가 11/25 종가로 '1주 -5.5%'.
import assert from 'node:assert/strict';
import { calendarReturn, lastBarDate, staleTickers } from '../../src/lib/period-return.mjs';

// EWY 실측 종가(Nasdaq historical, 2026-12-01 조회)
const dates = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-27', '2026-11-30'];
const closes = [136.55, 135.32, 136.73, 134.59, 123.26, 135.72, 130.70, 129.19, 135.86, 144.75];
let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`[${n}] ok — ${name}`); };

t('휴일 주간: 1주 = 7일 전 이하 마지막 봉(11/23) 기준 — 11/20 저점이 아니다', () => {
  assert.equal(calendarReturn(closes, dates, 7), 6.65);
});
t('평범한 주: 11/25 기준 7일 전 이하 = 11/18 → 5봉 계산과 같다', () => {
  assert.equal(calendarReturn(closes.slice(0, 8), dates.slice(0, 8), 7), -5.51);
});
t('기준 봉이 없으면 null (지어내지 않는다)', () => {
  assert.equal(calendarReturn(closes, dates, 28), null);
});
t('날짜가 없거나 길이가 다르면 null', () => {
  assert.equal(calendarReturn(closes, [], 7), null);
  assert.equal(calendarReturn(closes, dates.slice(1), 7), null);
});
t('lastBarDate 는 마지막 봉 날짜', () => {
  assert.equal(lastBarDate(dates), '2026-11-30');
  assert.equal(lastBarDate([]), null);
});
t('staleTickers: 가장 최근 봉보다 늦은 종목만', () => {
  const r = staleTickers({ EWY: ['2026-11-25'], SPY: ['2026-11-30'], GLD: ['2026-11-30'], X: [] });
  assert.deepEqual(r, { asOf: '2026-11-30', stale: { EWY: '2026-11-25' } });
});
console.log('period-return: all pass');
