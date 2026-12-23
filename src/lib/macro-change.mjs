/**
 * macro-change.mjs — 거시 지표를 실제 직전 발표값과 견준다. 2026-12-24. 시험 scripts/lib/macro-change.test.mjs.
 * 시장 예상치는 받아 올 무료 원천이 없어 내지 않는다(손으로 적은 4월 값이 8개월 동안 '컨센서스'로 나갔다).
 */
// 오르면 좋은가(경기·물가 안정 쪽에서). 금리 결정은 어느 쪽도 아니다.
const UP_IS_BETTER = { cpi: false, pce: false, ppi: false, nfp: true, gdp: true, ism: true, retail: true, umcsent: true, unrate: false, iclaims: false, ig_spread: false, hy_spread: false };
// 오르면 금리를 올릴 이유가 되는가. 신용 스프레드는 뺀다.
const UP_IS_HAWKISH = { cpi: true, pce: true, ppi: true, fomc: true, nfp: true, gdp: true, ism: true, retail: true, umcsent: true, unrate: false, iclaims: false };
// 매일 나오는 스프레드는 하루 흔들림을 변화로 치지 않는다 — 보고서 조기경보와 같은 폭.
const SAME_WITHIN = { ig_spread: 0.2, hy_spread: 0.5 };
const KO = { hawkish: '매파적 (금리 인상 쪽)', dovish: '비둘기파적 (금리 인하 쪽)', neutral: '중립' };

/**
 * @param {string} id @param {number|null|undefined} actual @param {number|null|undefined} previous
 * @returns {{direction:'up'|'down'|'same'|'unknown', better:boolean|null, rateImpact:'hawkish'|'dovish'|'neutral', rateImpactKo:string}}
 */
export function macroChange(id, actual, previous) {
  /** @type {'up'|'down'|'same'|'unknown'} */
  let direction = 'unknown';
  if (Number.isFinite(actual) && Number.isFinite(previous)) {
    const d = Number(actual) - Number(previous), tol = SAME_WITHIN[id] ?? Math.max(0.05, Math.abs(Number(previous)) * 0.02);
    direction = Math.abs(d) < tol ? 'same' : d > 0 ? 'up' : 'down';
  }
  const moved = direction === 'up' || direction === 'down', up = direction === 'up';
  const better = moved && id in UP_IS_BETTER ? up === UP_IS_BETTER[id] : null;
  /** @type {'hawkish'|'dovish'|'neutral'} */
  const rateImpact = moved && id in UP_IS_HAWKISH ? (up === UP_IS_HAWKISH[id] ? 'hawkish' : 'dovish') : 'neutral';
  return { direction, better, rateImpact, rateImpactKo: KO[rateImpact] };
}

/** 예정 목록의 이름 — 'GDP 성장률 (2026 Q3)' 의 분기는 지난 발표의 것이라 뗀다. @param {string} name */
export const upcomingName = (name) => name.replace(/\s*\(\d{4} Q[1-4]\)$/, '');

/** 지난 날짜는 '다음 발표'가 아니다. @param {string|undefined} date @param {string} today @returns {string|undefined} */
export const futureOnly = (date, today) => (date && date >= today ? date : undefined);
