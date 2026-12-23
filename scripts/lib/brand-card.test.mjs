#!/usr/bin/env node
/**
 * brand-card.test.mjs — 끝 카드를 브랜드만으로 바꾸는 스위치(BRAND_CARD_ONLY=1, 기본 꺼짐). 2026-12-23.
 *   켜면 쇼츠·긴 영상·상식 편 모두 수치 없는 카드만 나간다. 브랜드 카드 파일이 없으면 다른 카드로 대신하지 않고 카드 없이 간다.
 *   이미 옛 카드가 붙은 편은 바꿔 구운 사본(shorts-ko-brand.mp4)이 있을 때만 나간다.
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { promoPath, PROMO_FILES, BRAND_CARD } from './promo-card.mjs';
import { briefPromo, BRIEF_ADS, BRAND_BRIEF_AD } from './market-brief.mjs';
import { todaysHit } from './best-hit.mjs';
import { pickEvergreen, promoteSpare } from './shorts-spare.mjs';
let fail = 0; const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };
const was = process.env.BRAND_CARD_ONLY; const on = (v) => { process.env.BRAND_CARD_ONLY = v ? '1' : '0'; };
const R = mkdtempSync(join(tmpdir(), 'brand-')); mkdirSync(join(R, 'assets/outro'), { recursive: true });
try {
  writeFileSync(join(R, PROMO_FILES.flowvium), 'old');
  on(false); check(promoPath('flowvium', R).path.endsWith('flowvium-card.mp4'), '[1] 끄면 지금 카드 그대로');
  on(true); check(promoPath('flowvium', R).path === null, '[2] 켰는데 브랜드 카드가 없으면 카드 없이(옛 카드로 대신하지 않는다)');
  check(promoPath('aisvi', R).path === null, '[2] aisvi 카드가 없을 때도 옛 카드로 대신하지 않는다');
  writeFileSync(join(R, BRAND_CARD), 'new'); const p = promoPath('flowvium', R);
  check(p.path.endsWith(BRAND_CARD) && p.name === 'flowvium' && p.card === 'brand', '[3] 켜면 브랜드 카드');
  const h = [{ id: 1 }], ex = (list) => ({ exists: (f) => list.includes(f) });
  check(briefPromo(h, ex([BRIEF_ADS.flowvium, BRAND_BRIEF_AD])).path === BRAND_BRIEF_AD, '[4] 긴 영상도 브랜드 광고');
  check(briefPromo(h, ex([BRIEF_ADS.flowvium])).path === null, '[4] 없으면 광고 없이');
  on(false); check(briefPromo(h, ex([BRIEF_ADS.flowvium, BRAND_BRIEF_AD])).path === BRIEF_ADS.flowvium, '[4] 끄면 긴 영상도 그대로');
  const sc = join(R, 'sc.json'); writeFileSync(sc, JSON.stringify({ generatedAt: new Date().toISOString(), markets: { us: { finished: 3 } }, hits: [{ ticker: 'X', pnl: 30 }] }));
  check(todaysHit(null, { scorecardPath: sc })?.best.pnl === 30, '[5] 끄면 적중 그대로'); on(true); check(todaysHit(null, { scorecardPath: sc }) === null, '[5] 켜면 카드에 넣을 적중이 없다');
  const pool = join(R, 'pool'); const mk = (n, meta, brand) => { mkdirSync(join(pool, n), { recursive: true }); writeFileSync(join(pool, n, 'shorts-ko.mp4'), 'OLD'); writeFileSync(join(pool, n, 'shorts-ko-meta.json'), JSON.stringify({ keyword: n, createdAt: '2026-12-10T00:00:00Z', ...meta })); if (brand) writeFileSync(join(pool, n, 'shorts-ko-brand.mp4'), 'NEW'); };
  mk('a', { promo: 'flowvium' }, false); check(pickEvergreen({ dir: pool }) === null, '[6] 켜면 옛 카드만 있는 편은 안 고른다');
  on(false); check(pickEvergreen({ dir: pool })?.meta.keyword === 'a', '[6] 끄면 그대로 고른다'); on(true);
  mk('b', { promo: 'flowvium' }, true); const s = pickEvergreen({ dir: pool }); const out = join(R, 'out'); mkdirSync(out); promoteSpare(s, out);
  check(s.meta.keyword === 'b' && readFileSync(join(out, 'shorts-ko.mp4'), 'utf8') === 'NEW', '[7] 바꿔 구운 사본이 나간다');
  mk('c', { promo: 'flowvium', card: 'brand' }, false); check(pickEvergreen({ dir: pool })?.meta.keyword === 'c', '[8] 처음부터 브랜드 카드로 만든 편은 그대로');
  on(false); mk('d', { promo: 'flowvium', createdAt: '2026-12-01T00:00:00Z' }, true); promoteSpare(pickEvergreen({ dir: pool }), out); check(readFileSync(join(out, 'shorts-ko.mp4'), 'utf8') === 'OLD', '[9] 끄면 원래 영상');
  // [11] 상식 편이 주로 나가는 동안에도 네 편씩 번갈아(AISVI 차례면 그 광고 사본), 사본이 없으면 브랜드 카드
  on(true); mk('e', { promo: 'flowvium', createdAt: '2026-11-01T00:00:00Z' }, true); writeFileSync(join(pool, 'e', 'shorts-ko-aisvi.mp4'), 'AD'); const e = pickEvergreen({ dir: pool });
  const r = promoteSpare(e, out, 'ko', { promo: 'aisvi' }); check(e.meta.keyword === 'e' && readFileSync(join(out, 'shorts-ko.mp4'), 'utf8') === 'AD' && r.promo === 'aisvi' && JSON.parse(readFileSync(join(out, 'shorts-ko-meta.json'), 'utf8')).promo === 'aisvi', '[11] AISVI 차례면 AISVI 광고, 기록도 aisvi');
  mk('f', { promo: 'flowvium', createdAt: '2026-10-01T00:00:00Z' }, true); promoteSpare(pickEvergreen({ dir: pool }), out, 'ko', { promo: 'aisvi' }); check(readFileSync(join(out, 'shorts-ko.mp4'), 'utf8') === 'NEW', '[11] AISVI 사본이 없으면 브랜드 카드');
} finally { rmSync(R, { recursive: true, force: true }); if (was === undefined) delete process.env.BRAND_CARD_ONLY; else process.env.BRAND_CARD_ONLY = was; }
const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
check(/flowviumBriefAd\(/.test(src('video/make-track-record-video.mjs')), '[10] 성적표 영상도 스위치를 따른다');
check(/card: /.test(src('video/make-evergreen-short.mjs')) && /card: /.test(src('video/make-shorts.mjs')), '[10] 어떤 카드가 붙었는지 메타에 남긴다');
console.log(fail ? `\n${fail} FAIL` : '\nall PASS'); process.exit(fail ? 1 : 0);
