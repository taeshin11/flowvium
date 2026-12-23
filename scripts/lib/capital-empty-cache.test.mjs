#!/usr/bin/env node
/**
 * capital-empty-cache.test.mjs — 시세를 못 받은 회차가 정상 자료를 지우지 않는다. 2026-12-23.
 *   왜: 20:20 갱신에서 41종목이 전부 실패하자 자산 0개짜리 응답을 10시간 캐시에 덮어써 '세계 시장 수익률' 이 비었다.
 *   강제 갱신(force)은 지난 자료를 읽지도 않아 되돌릴 것도 없었다.
 */
import { readFileSync } from 'fs';
let fail = 0; const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };
const { enoughAssets } = await import('../../src/lib/capital-save.mjs').catch(() => ({}));
check(enoughAssets?.(0, 15) === false && enoughAssets?.(7, 15) === false, '[1] 0/15·7/15 는 저장하지 않는다');
check(enoughAssets?.(15, 15) === true && enoughAssets?.(12, 15) === true, '[2] 15/15·12/15 는 저장한다');
const s = readFileSync(new URL('../../src/app/api/capital-flows/route.ts', import.meta.url), 'utf8');
const save = s.indexOf("cacheKey, response, { ex: CACHE_TTL }"), gate = s.lastIndexOf('if (redis && distReadOk', save);
check(save > 0 && /hasData/.test(s.slice(gate, s.indexOf('{', gate))), '[3] 저장은 자료가 충분할 때만');
check(/if \(!hasData && !staleResult && redis\)/.test(s), '[4] 강제 갱신도 실패하면 지난 자료를 읽어 내보낸다');
console.log(fail ? `\n${fail} FAIL` : '\nall PASS'); process.exit(fail ? 1 : 0);
