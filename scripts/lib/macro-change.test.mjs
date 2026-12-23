#!/usr/bin/env node
/**
 * macro-change.test.mjs — 거시 지표의 방향은 실제 직전 발표값과만 견준다. 2026-12-24.
 * 왜: '컨센서스'가 2026-04 에 손으로 적은 고정값이었다(CPI 2.5·고용 140K·금리 3.625). 그걸로 예상상회/하회와 해석을 만들어
 *   금리를 올렸는데 '비둘기파 → 채권 상승', 소매판매 0% 를 '예상 -1.3% 상회'라고 내보냈다. 예상치를 받아 올 무료 원천이 없으니 내지 않는다.
 */
import { readFileSync } from 'fs';
let fail = 0; const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const m = await import('../../src/lib/macro-change.mjs').catch(() => ({}));
const ch = (...a) => m.macroChange?.(...a) ?? {};
// [1] 2026-12-23 실제 값
for (const [id, a, p, dir, impact] of [
  ['fomc', 4.125, 3.875, 'up', 'hawkish'], ['fomc', 3.625, 3.875, 'down', 'dovish'],
  ['cpi', 3.73, 3.72, 'same', 'neutral'], ['pce', 3.41, 3.32, 'up', 'hawkish'], ['ppi', 5.71, 6.30, 'down', 'dovish'],
  ['nfp', -6, 144, 'down', 'dovish'], ['gdp', 4.3, 2.2, 'up', 'hawkish'], ['retail', 0, 0.3, 'down', 'dovish'],
  ['unrate', 4, 4.1, 'down', 'hawkish'], ['iclaims', 181, 195, 'down', 'hawkish'], ['umcsent', 51.5, 48, 'up', 'hawkish'],
  ['hy_spread', 3.57, 3.65, 'same', 'neutral'], ['hy_spread', 4.3, 3.65, 'up', 'neutral'],
]) { const r = ch(id, a, p); check(r.direction === dir && r.rateImpact === impact, `[1] ${id} ${p}→${a} = ${dir}·${impact} (받은 ${r.direction}·${r.rateImpact})`); }
// [2] 직전값이 없으면 모름 — 방향도 해석도 내지 않는다
{ const r = ch('cpi', 3.7, null); check(r.direction === 'unknown' && r.rateImpact === 'neutral' && r.better === null, '[2] 직전값 없음 = 모름'); }
// [3] 좋아짐/나빠짐
check(ch('unrate', 4, 4.1).better === true && ch('pce', 3.41, 3.32).better === false && ch('cpi', 3.73, 3.72).better === null && ch('fomc', 4.125, 3.875).better === null, '[3] 좋아짐·나빠짐(금리 결정은 어느 쪽도 아님)');
// [4] 손으로 적은 예상치가 어디에도 없다
const route = read('src/app/api/macro-indicators/route.ts');
check(!/forecast|consensus|\best\.|surprise/i.test(route.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')), '[4] 라우트에 예상치·서프라이즈 없음');
for (const p of ['src/components/intelligence/MacroIndicatorsTab.tsx', 'src/lib/daily-brief.ts', 'src/app/api/latest-updates/route.ts', 'src/lib/macro-label.ts', 'scripts/lib/macro-label.mjs'])
  check(!/miConsensus|miEstimate|\.surprise\b|ind\.forecast/.test(read(p)), `[4] ${p}`);
// [5] 생산자물가 = 최종수요, 계절조정 전(노동통계국이 '12개월' 로 발표하는 값). PPIACO=전체 상품, WPSFD49207=최종수요 중 완제품만.
for (const p of ['src/app/api/macro-indicators/route.ts', 'src/app/api/economic-calendar/route.ts', 'src/app/api/cron/verify-metrics/route.ts'])
  { const s = read(p); check(/PPIFID/.test(s) && !/'PPIACO'|'WPSFD49207'|id=WPSFD49207/.test(s), `[5] ${p} 는 PPIFID`); }
// [6] 화면: 한국어면 한국어 이름, 예정 목록의 GDP 에 지난 분기를 붙이지 않는다, 지난 날짜를 '다음 발표'로 내지 않는다
{
  const tab = read('src/components/intelligence/MacroIndicatorsTab.tsx');
  check(!/\{ind\.name\}/.test(tab) && /nameKo/.test(tab), '[6] 이름은 언어에 맞게');
  const n = m.upcomingName;
  check(n?.('GDP 성장률 (2026 Q3)') === 'GDP 성장률' && n?.('PCE Price Index (Core)') === 'PCE Price Index (Core)', '[6] 예정 목록은 지난 분기 표시를 뗀다');
  const f = m.futureOnly;
  check(f?.('2026-12-22', '2026-12-24') === undefined && f?.('2026-12-24', '2026-12-24') === '2026-12-24' && f?.('', '2026-12-24') === undefined, '[6] 지난 날짜는 다음 발표가 아니다');
}
console.log(fail ? `\n${fail} FAIL` : '\nall PASS'); process.exit(fail ? 1 : 0);
