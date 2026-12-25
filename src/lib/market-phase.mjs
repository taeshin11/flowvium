// market-phase.mjs — 지금 이 시각 한국장·미국장이 어떤 상태인가. 보고서 프롬프트의 '장 phase' 단일 경로.
// 왜(11/11): generate-report-local 의 getSessionFocus 가 회차 이름마다 장 상황을 상수로 박아 두었다(5/29, 회차 15:50 기준).
//   회차가 14:30·05:30·20:00·22:30 으로 옮겨지고 미국 서머타임이 끝나자 다섯 회차 중 넷이 틀렸다 —
//   14:35 보고서가 장중 숫자를 "당일 종가 확정"이라 썼다. 회차가 아니라 시각에서 계산한다.
// 거래소 휴일은 lib/market-holidays 가 규칙으로 셈한다(12/25 — 두 시장 다 쉬는 날을 "장중"·"개장을 앞둔"이라 썼다).
import { isExchangeHoliday, isUsEarlyClose } from './market-holidays.mjs';

const KR = {
  pre: '개장 전 (전일 종가 기준)',
  open: '장중 (숫자는 확정 종가 아님)',
  closed: '마감 (당일 종가 확정)',
  weekend: '휴장 (직전 거래일 종가)',
  holiday: '휴장 (직전 거래일 종가)',
};
const US = {
  pre: '개장 전 (전일 종가 기준)',
  premarket: '프리마켓 (정규장 개장 전, 전일 종가 기준)',
  open: '장중 (숫자는 확정 종가 아님)',
  closed: '마감 (당일 종가 확정)',
  weekend: '휴장 (직전 거래일 종가)',
  holiday: '휴장 (직전 거래일 종가)',
};

// 그 시간대의 요일(0=일)과 하루 중 분. 미국 서머타임은 Intl 이 안다.
function local(now, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((p) => [p.type, p.value]));
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return { dow, date: `${parts.year}-${parts.month}-${parts.day}`, min: Number(parts.hour) * 60 + Number(parts.minute) };
}

function phase(market, now, timeZone, steps, labels) {
  const { dow, date, min } = local(now, timeZone);
  if (dow === 0 || dow === 6) return { code: 'weekend', label: labels.weekend };
  if (isExchangeHoliday(market, date)) return { code: 'holiday', label: labels.holiday };
  let code = steps[0][1];
  for (const [start, c] of steps) if (min >= (c === 'closed' && market === 'us' && isUsEarlyClose(date) ? 13 * 60 : start)) code = c;
  return { code, label: labels[code] };
}

/** @returns {{ kr: { code: string, label: string }, us: { code: string, label: string } }} */
export function marketPhases(now = new Date()) {
  return {
    // KRX 정규장 09:00~15:30 KST
    kr: phase('kr', now, 'Asia/Seoul', [[0, 'pre'], [9 * 60, 'open'], [15 * 60 + 30, 'closed']], KR),
    // NYSE 정규장 09:30~16:00 ET, 프리마켓 04:00~
    us: phase('us', now, 'America/New_York', [[0, 'pre'], [4 * 60, 'premarket'], [9 * 60 + 30, 'open'], [16 * 60, 'closed']], US),
  };
}

// 지난 회차 탭 이름표. 11/11 눈검증: 회차별 상수 "오후 (아시아장 마감 후)" 가 14:35 회차(한국장 장중)에 붙어 있었다.
//   회차 이름은 두고, 괄호 안은 만든 시각의 주력 시장 상황(회차의 주력 = generate-report-local getSessionFocus.primary).
const SESSION_WORD = { morning: '오전', noon: '점심', afternoon: '오후', evening: '저녁', midnight: '밤' };
const SESSION_PRIMARY = { morning: 'us', noon: 'kr', afternoon: 'kr', evening: 'us', midnight: 'us' };
const MARKET_KO = { kr: '한국장', us: '미국장' };

/** @param {string} session @param {string} generatedAt ISO @returns {string} */
export function sessionTabLabel(session, generatedAt) {
  const word = SESSION_WORD[session];
  const at = new Date(generatedAt);
  if (!word || Number.isNaN(at.getTime())) return word ?? String(session);
  const m = SESSION_PRIMARY[session];
  return `${word} (${MARKET_KO[m]} ${marketPhases(at)[m].label.split(' (')[0]})`;
}

// 프롬프트용. 11/12 실측: 괄호 설명이 든 label 을 값으로 넣자 모델이 괄호째 문장에 옮겼다("장중 (숫자는 확정 종가 아님) KOSPI가").
//   값은 짧은 말(phaseWord), 숫자의 성격과 금지어는 따로 한 문장(phaseNote)으로 준다.
/** @param {{ label: string }} ph */
export const phaseWord = (ph) => ph.label.split(' (')[0];

const NUMBER_KIND = {
  pre: '전일 종가', premarket: '전일 종가(프리마켓 시세 아님)', open: '장중 값이다 — 확정 종가가 아니니 \'마감\'·\'종가\'라고 쓰지 말 것',
  closed: '당일 확정 종가', weekend: '직전 거래일 종가', holiday: '직전 거래일 종가',
};
/** @param {{ kr: { code: string }, us: { code: string } }} p @returns {string} */
export function phaseNote(p) {
  const off = [['kr', '한국'], ['us', '미국']].filter(([m]) => ['weekend', 'holiday'].includes(p[m].code)).map(([, n]) => n);
  return `숫자의 성격: 한국 숫자는 ${NUMBER_KIND[p.kr.code]}. 미국 숫자는 ${NUMBER_KIND[p.us.code]}.`
    + (off.length ? ` ${off.join('·')} 증시는 오늘 쉬는 날이다 — '장중'·'개장을 앞둔'·'마감한'이라고 쓰지 말고, 등락은 직전 거래일의 것이라고 밝힐 것.` : '')
    + ' 장 상황은 자연스러운 말로 쓰고 괄호 설명을 문장에 옮기지 말 것.';
}
