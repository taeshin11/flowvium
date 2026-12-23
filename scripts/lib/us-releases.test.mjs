#!/usr/bin/env node
/**
 * us-releases.test.mjs — 2027 미국 지표 발표일은 공식 표 한 곳(src/lib/us-releases.mjs)에서만 온다. 2026-12-23.
 *   왜: 캘린더와 거시 지표가 각자 짐작한 날짜를 적어 두었고 공식 표와 달랐다(9월 고용 10/1 → 실제 10/8 등).
 *   아래는 백악관 예산관리국 'Principal Federal Economic Indicators for 2027' 표와 BEA·Census 일정에서 옮긴 값이다.
 */
import { readFileSync } from 'fs';
const { ECON_EVENTS } = await import('../../src/data/econ-calendar.ts');
const m = await import('../../src/lib/us-releases.mjs').catch(() => ({}));
let fail = 0; const check = (c, t) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${t}`); if (!c) fail++; };
const OFFICIAL = { Jobs: [8, 5, 5, 2, 7, 4, 2, 6, 3, 8, 5, 3], CPI: [13, 11, 10, 13, 12, 10, 14, 11, 14, 14, 10, 10], PPI: [14, 12, 12, 14, 13, 11, 15, 10, 10, 15, 12, 15],
  PCE: [28, 25, 31, 29, 27, 25, 29, 25, 30, 28, 24, 22], GDP: [28, 25, 31, 29, 27, 25, 29, 25, 30, 28, 24, 22], Retail: [15, 17, 16, 16, 14, 16, 16, 16, 16, 15, 16, 15] };
for (const [cat, days] of Object.entries(OFFICIAL)) {
  const want = days.map((d, i) => `2027-${String(i + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  const got = ECON_EVENTS.filter((e) => e.category === cat && e.date > '2027').map((e) => e.date).sort();
  const wrong = got.filter((d) => !want.includes(d));
  check(JSON.stringify(got) === JSON.stringify(want), `[1] ${cat} 2027 = 공식 12번 (${got.length}번${wrong.length ? `, 틀림 ${wrong.join(' ')}` : ''})`);
}
check(!ECON_EVENTS.some((e) => e.category === 'PMI' && e.date > '2027'), '[2] ISM 은 2027 공식 일정이 없어 싣지 않는다');
const t = (d) => ECON_EVENTS.find((e) => e.date === d[0] && e.category === d[1])?.titleKo;
check(t(['2027-01-08', 'Jobs']) === '12월 고용지표' && t(['2027-10-08', 'Jobs']) === '9월 고용지표' && t(['2027-01-28', 'GDP']) === '2026년 4분기 GDP 속보치' && t(['2027-06-25', 'GDP']) === '2027년 1분기 GDP 확정치', '[3] 어느 달·분기 자료인지');
const src = readFileSync(new URL('../../src/app/api/macro-indicators/route.ts', import.meta.url), 'utf8');
const block = src.slice(src.indexOf('const RELEASE_SCHEDULE'), src.indexOf('function nextScheduledRelease'));
const keys = ['cpi', 'ppi', 'retail', 'unrate', 'pce', 'gdp', 'nfp'];
check(keys.every((k) => new RegExp(`\\b${k}: \\[[^\\]]*\\.\\.\\.releases2027\\('`).test(block)) && !/'2027-/.test(block.replace(/umcsent: \[[^\]]*\]/, '')), '[4] 거시 지표도 같은 표를 쓴다(손으로 적은 2027 날짜 없음)');
check(m.nextThursday?.('2026-12-23') === '2026-12-24' && m.nextThursday?.('2026-12-24') === '2026-12-31', '[5] 실업수당 청구는 다음 목요일');
// [6] 일정 API: FRED 가 아직 안 낸 달은 공식 표로 채운다(2026-12-24: 1월 고용·물가가 API 에서 통째로 빠졌다). FRED 가 낸 달은 FRED 를 따른다.
{
  const { releaseDatesBetween } = await import('../../src/lib/us-releases.mjs');
  const eq = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m} — ${JSON.stringify(a)}`);
  eq(releaseDatesBetween('jobs', [], '2026-12-24', '2027-01-23'), ['2027-01-08'], '[6] FRED 가 비면 표에서');
  eq(releaseDatesBetween('cpi', ['2027-01-20'], '2027-01-01', '2027-02-28'), ['2027-01-20', '2027-02-11'], '[6] 미뤄진 달은 FRED, 나머지는 표');
  eq(releaseDatesBetween('cpi', ['2027-01-20'], '2027-01-01', '2027-01-15'), [], '[6] 미뤄졌으면 옛 날짜를 내지 않는다');
  eq(releaseDatesBetween('gdp', ['2026-12-23'], '2026-12-20', '2026-12-31'), ['2026-12-23'], '[6] 2026 은 FRED 그대로');
}

console.log(fail ? `\n${fail} FAIL` : '\nall PASS'); process.exit(fail ? 1 : 0);
