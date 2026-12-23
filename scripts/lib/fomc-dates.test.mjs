#!/usr/bin/env node
/**
 * fomc-dates.test.mjs — 연준 회의일은 한 파일(src/lib/fomc-dates.mjs)에서만 온다. 2026-12-23.
 *   왜: 12/10 회의 뒤 /api/fedwatch 에 다음 회의가 없어 금리 전망이 13일 비었고(원인은 'ZQ 수신 실패' 로 적힘),
 *   경제 캘린더와 거시 지표의 2027 날짜는 공식 달력과 달랐다(1월 28~29일로 표시, 실제 26~27일).
 */
import { readFileSync } from 'fs';
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
let fail = 0; const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };
const m = await import('../../src/lib/fomc-dates.mjs').catch(() => ({}));
const { ECON_EVENTS } = await import('../../src/data/econ-calendar.ts');
// 연준 공식 달력 federalreserve.gov/monetarypolicy/fomccalendars.htm (12/23 확인, 12/9 갱신판)
const OFFICIAL_2027 = ['2027-01-27', '2027-03-17', '2027-04-28', '2027-06-09', '2027-07-28', '2027-09-15', '2027-10-27', '2027-11-17'];
const dec = ECON_EVENTS.filter((e) => /FOMC Rate Decision/.test(e.title)).map((e) => e.date);
check(JSON.stringify(dec.filter((d) => d > '2027')) === JSON.stringify(OFFICIAL_2027), `[1] 캘린더의 2027 결정일 = 공식 (${dec.filter((d) => d > '2027').join(' ')})`);
check(['2026-10-28', '2026-12-09'].every((d) => dec.includes(d)) && ECON_EVENTS.some((e) => e.date === '2027-01-26' && /Day 1/.test(e.title)), '[2] 2026 결정일 그대로 · 첫날은 결정일 하루 전');
check(m.fomcKst?.().includes('2026-12-10') && m.fomcKst?.().includes('2027-01-28'), '[3] 금리 전망은 한국 날짜(결정일 다음 날)');
check(m.fomcKst?.().some((d) => d >= new Date().toISOString().slice(0, 10)), '[4] 오늘 뒤에 남은 회의가 있다 — 여기서 실패하면 다음 해 일정을 공식 달력에서 넣을 때');
const fw = read('src/app/api/fedwatch/route.ts'), mi = read('src/app/api/macro-indicators/route.ts');
check(/fomcKst\(\)/.test(fw) && !/const FOMC_DATES = \[/.test(fw), '[5] fedwatch 가 한 파일을 쓴다');
check(/FOMC_DECISIONS/.test(mi) && !/FOMC_DATES_UPCOMING = \[/.test(mi), '[6] macro-indicators 가 한 파일을 쓴다');
check(/no-upcoming-meeting/.test(fw), '[7] 남은 회의가 없으면 그렇게 적는다(ZQ 탓으로 적지 않는다)');
console.log(fail ? `\n${fail} FAIL` : '\nall PASS'); process.exit(fail ? 1 : 0);
