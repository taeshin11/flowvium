#!/usr/bin/env node
/**
 * index-change.test.mjs — 지수의 하루 변화는 바로 앞 거래일과만 잰다. 2026-12-23.
 *   왜: 12/23 코스피는 +0.97% 였는데 21:30 보고서가 "1.3% 빠졌다"고 냈다. Yahoo ^KS11 의 12/22 봉이 비어(null) 21일 종가와 비교했다.
 *   아래 숫자는 12/23 에 받은 실측이다. 네트워크는 부르지 않는다.
 */
import { readFileSync } from 'fs';
const m = await import('./index-change.mjs').catch(() => ({}));
let fail = 0; const check = (c, t) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${t}`); if (!c) fail++; };
const near = (a, b) => a != null && Math.abs(a - b) < 0.02;
const day = (d) => Date.parse(`${d}T00:00:00Z`) / 1000;   // 서울 09:00
const y = (rows, live, off = 32400) => ({ meta: { regularMarketPrice: live, regularMarketTime: rows.at(-1)[0] + 6 * 3600, gmtoffset: off }, timestamp: rows.map((r) => r[0]), indicators: { quote: [{ close: rows.map((r) => r[1]) }] } });
const KS = [[day('2026-12-18'), 5150.48], [day('2026-12-21'), 5290.34], [day('2026-12-22'), null], [day('2026-12-23'), 5223.44]];
const naver = [{ localTradedAt: '2026-12-23', closePrice: '5,223.44' }, { localTradedAt: '2026-12-22', closePrice: '5,173.41' }];
const n = m.fromNaver?.(naver);
check(near(n?.chgPct, 0.97) && n?.cur === 5223.44, `[1] 네이버 두 종가 → +0.97% (${n?.chgPct?.toFixed(2)})`);
const g = m.fromYahoo?.(y(KS, 5223.44));
check(g?.cur === 5223.44 && g?.chgPct === null, `[2] 앞 거래일 봉이 비면 변화를 모른다고 한다(-1.3% 로 지어내지 않는다) (${g?.chgPct})`);
const full = KS.map((r) => (r[1] === null ? [r[0], 5173.41] : r));
check(near(m.fromYahoo?.(y(full, 5223.44))?.chgPct, 0.97), '[3] 봉이 다 있으면 야후로도 +0.97%');
check(near(m.fromYahoo?.({ ...y(full.slice(0, 3), 5223.44), meta: { regularMarketPrice: 5223.44, regularMarketTime: day('2026-12-23') + 3600, gmtoffset: 32400 } })?.chgPct, 0.97), '[4] 오늘 봉이 아직 없으면 마지막 봉이 전일');
check(m.fromNaver?.([]) === null && m.fromYahoo?.(null) === null, '[5] 자료가 없으면 null');
const gen = readFileSync(new URL('../generate-report-local.mjs', import.meta.url), 'utf8'), fix = readFileSync(new URL('./narrative-fix.mjs', import.meta.url), 'utf8');
check(/indexChange\(/.test(gen.slice(gen.indexOf('async function buildIndexLevelsBlock'), gen.indexOf('async function buildIndexLevelsBlock') + 1500)) && /indexChange\(/.test(fix), '[6] 보고서와 교정기가 같은 함수를 쓴다');
console.log(fail ? `\n${fail} FAIL` : '\nall PASS'); process.exit(fail ? 1 : 0);
