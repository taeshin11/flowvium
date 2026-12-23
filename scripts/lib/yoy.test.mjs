#!/usr/bin/env node
/**
 * yoy.test.mjs — 물가 '이전' 값이 한 달 밀린 비교였다(12/23). 2025년 10월 물가지수는 발표되지 않았는데,
 *   1년 전 칸의 '바로 앞 칸' 을 써서 2026-10 을 2025-09 와 견줘 4.08% 라고 보여 줬다. 실제로 견줄 수 있는 앞 달은 9월(3.7%)이다.
 */
import { readFileSync } from 'fs'; import { yoyPair } from '../../src/lib/yoy.mjs';
let fail = 0; const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };
const R = [['2025-08', 323.36], ['2025-09', 324.37], ['2025-11', 325.06], ['2025-12', 326.03], ['2026-01', 327], ['2026-08', 335], ['2026-09', 336.298], ['2026-10', 337.476], ['2026-11', 337.196]].map(([d, value]) => ({ date: `${d}-01`, value }));
const r = yoyPair(R); check(r.value === 3.73 && r.date === '2026-11-01', `[1] 이번 달 ${r.value}`);
check(r.previous === 3.68 && r.previousDate === '2026-09', `[2] 1년 전 값이 없는 10월은 건너뛴다 → 9월 ${r.previous}`);
check(yoyPair(R.filter((x) => x.date !== '2025-11-01')) === null, '[3] 이번 달의 1년 전 값이 없으면 없음(다른 달로 대신하지 않는다)');
check(yoyPair([]) === null, '[4] 빈 자료');
const src = readFileSync(new URL('../../src/app/api/macro-indicators/route.ts', import.meta.url), 'utf8');
check(/yoyPair\(/.test(src) && !/rows\[rows\.length - 1[34]\]/.test(src), '[5] 사이트가 이 계산을 쓴다');
console.log(fail ? `\n${fail} FAIL` : '\nall PASS'); process.exit(fail ? 1 : 0);
