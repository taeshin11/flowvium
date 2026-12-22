#!/usr/bin/env node
/**
 * promo-card.test.mjs — 쇼츠 끝 2초 광고를 aisviagent.com 과 flowvium.net 으로 번갈아. 2026-09-30 신설.
 *   사장님 "광고를 flowvium.net 도 2초카드 만들어서 aisviagent.com 광고와 번갈아가면서 하자".
 * 번갈아 넣는 단위: **네 편씩.** 이미 두 실험이 돈다 — 제목 방식(누적 편수 짝홀)·구독 권유(누적 % 4 < 2).
 *   편마다 바꾸면 제목 실험과 겹쳐(짝수 편 = 늘 같은 광고) 어느 쪽 효과인지 못 가른다.
 *   ⌊n/4⌋ 짝홀로 바꾸면 여덟 편마다 세 실험의 모든 조합이 한 번씩 나온다(2×2×2).
 * 파일이 없으면 다른 광고로 대신한다 — 광고 때문에 회차를 잃지 않는다.
 */
import { promoFor, promoPath, PROMO_FILES, AISVI_SHORT_AD, AISVI_SHORT_ADS } from './promo-card.mjs';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
let fail = 0;
const ok = (m) => console.log(`  PASS  ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); fail++; };
{
  const seq = Array.from({ length: 8 }, (_, n) => promoFor(n));
  // 2026-10-13 구독 권유 A/B 종료(전 편에 붙음, lib/sub-cta) — 독립성은 남은 실험(제목·광고…)끼리만 본다.
  const combos = new Set(Array.from({ length: 8 }, (_, n) => `${n % 2}|${promoFor(n)}`));
  (seq.filter((x) => x === 'aisvi').length === 4 && seq.filter((x) => x === 'flowvium').length === 4 && combos.size === 4)
    ? ok(`[1] 8편 중 4:4 · 제목×광고 조합 4가지가 두 번씩 (${seq.join(',')})`) : bad(`[1] ${seq} combos=${combos.size}`);
}
{
  const root = mkdtempSync(join(tmpdir(), 'promo-test-'));
  mkdirSync(join(root, 'assets/outro'), { recursive: true });
  writeFileSync(join(root, PROMO_FILES.aisvi), 'x');
  const a = promoPath('flowvium', root), b = promoPath('aisvi', root);
  (a.name === 'aisvi' && a.fallback === true && b.name === 'aisvi' && !b.fallback) ? ok('[2] flowvium 카드가 없으면 aisvi 로 대신(대신했다고 표시)') : bad(`[2] ${JSON.stringify([a, b])}`);
  writeFileSync(join(root, PROMO_FILES.flowvium), 'x');
  const c = promoPath('flowvium', root);
  (c.name === 'flowvium' && c.path.endsWith('flowvium-card.mp4')) ? ok('[2b] 있으면 그대로') : bad(`[2b] ${JSON.stringify(c)}`);
  // [2d] 2026-10-28 광고 새 판 — aisvi 는 판 파일(aisvi-card-<판>.mp4)이 있으면 그것, 없으면 옛 카드
  const v0 = promoPath('aisvi', root, { version: 'b' });
  writeFileSync(join(root, 'assets/outro/aisvi-card-b.mp4'), 'x');
  const v1 = promoPath('aisvi', root, { version: 'b' }), v2 = promoPath('flowvium', root, { version: 'b' });
  (v0.path.endsWith('aisvi-card.mp4') && v1.path.endsWith('aisvi-card-b.mp4') && v1.version === 'b' && v2.path.endsWith('flowvium-card.mp4'))
    ? ok('[2d] aisvi 판 파일 → 있으면 그 판, 없으면 옛 카드 · flowvium 은 판 없음') : bad(`[2d] ${JSON.stringify([v0, v1, v2])}`);
  // [2e] 2026-10-31 사장님(Mac mini2 경유): 한국어 AISVI 광고를 카톡 무료체험 v16 짧은 판(2.5초)으로 바꾼다 — 공용 파일 하나(ots-9e 가 자름).
  //   있으면 판(a/b/c)과 상관없이 그것. 판 기호는 그대로 돌려 설명란 utm_content 는 계속 돈다. 없으면 종전 판 카드.
  writeFileSync(join(root, AISVI_SHORT_AD), 'x');
  const k1 = promoPath('aisvi', root, { version: 'b' }), k2 = promoPath('aisvi', root), k3 = promoPath('flowvium', root, { version: 'b' });
  (k1.path.endsWith(AISVI_SHORT_AD) && k1.version === 'b' && k2.path.endsWith(AISVI_SHORT_AD) && k3.path.endsWith('flowvium-card.mp4'))
    ? ok('[2e] 새 AISVI 짧은 광고가 있으면 aisvi 자리는 그것(판 기호는 유지) · flowvium 은 그대로') : bad(`[2e] ${JSON.stringify([k1, k2, k3])}`);
  // [2f] 2026-11-04 사장님(Mac mini2 경유): 한국어 AISVI 광고를 v45 로 전면 교체. 짧은 판(ots-9e)이 오기 전엔 지금 카드(v16) 유지 —
  //   새 판이 들어오면 그날부터 그것. 목록 앞이 새 판.
  const r2 = mkdtempSync(join(tmpdir(), 'promo-v45-'));
  mkdirSync(join(r2, 'assets/outro'), { recursive: true });
  writeFileSync(join(r2, 'assets/outro/aisvi-ad-kakao-v16.mp4'), 'x');
  const n1 = promoPath('aisvi', r2, { version: 'a' });
  writeFileSync(join(r2, 'assets/outro/aisvi-ad-kakao-v45.mp4'), 'x');
  const n2 = promoPath('aisvi', r2, { version: 'a' });
  (AISVI_SHORT_ADS?.[0] === AISVI_SHORT_AD && n1.path.endsWith('aisvi-ad-kakao-v16.mp4') && n2.path.endsWith('aisvi-ad-kakao-v45.mp4') && n2.version === 'a')
    ? ok('[2f] v45 짧은 판이 있으면 그것, 아직 없으면 v16 유지') : bad(`[2f] ${JSON.stringify([n1, n2])}`);
  // [2g] 2026-12-17 사장님(Mac mini2 경유): 쇼츠 끝 AISVI 광고를 IR 의 v21 3초 첫 화면 판으로 교체(크기·위치만 조정, 안전영역 안).
  //   v21 파일이 있으면 그것, 없으면 v45(되돌림). 실제 저장소에서도 v21 을 고른다.
  writeFileSync(join(r2, 'assets/outro/aisvi-ad-v21.mp4'), 'x');
  const n3 = promoPath('aisvi', r2, { version: 'a' });
  (n3.path.endsWith('aisvi-ad-v21.mp4') && n2.path.endsWith('aisvi-ad-kakao-v45.mp4'))
    ? ok('[2g] v21 3초판이 있으면 그것, 없으면 v45') : bad(`[2g] ${JSON.stringify([n3])}`);
  // [2h] 2026-12-23(Mac mini2 경유): 카톡 검색 3초판(1223)이 맨 앞, v21 은 되돌림용으로 바로 뒤.
  writeFileSync(join(r2, 'assets/outro/aisvi-ad-kakao-1223.mp4'), 'x');
  const n4 = promoPath('aisvi', r2, { version: 'a' }); const live = promoPath('aisvi', new URL('../../', import.meta.url).pathname);
  (AISVI_SHORT_AD.endsWith('aisvi-ad-kakao-1223.mp4') && AISVI_SHORT_ADS[1].endsWith('aisvi-ad-v21.mp4') && n4.path.endsWith('aisvi-ad-kakao-1223.mp4') && live.path?.endsWith('aisvi-ad-kakao-1223.mp4'))
    ? ok('[2h] 1223 판이 있으면 그것(저장소 실물도), 없으면 v21') : bad(`[2h] ${JSON.stringify([n4, live, AISVI_SHORT_ADS])}`);
  const d = promoPath('nope', mkdtempSync(join(tmpdir(), 'promo-empty-')));
  (d.path === null) ? ok('[2c] 둘 다 없으면 광고 없이') : bad(`[2c] ${JSON.stringify(d)}`);
}
{
  // [none] 2026-10-17 IG 릴스: 카드 두 장 다 다른 플랫폼용 문구('구독하면…')·남의 서비스 광고라 끝 카드를 아예 뺀다.
  //   종전엔 모르는 이름도 다른 카드로 '대신' 해서 뺄 방법이 없었다.
  const root = mkdtempSync(join(tmpdir(), 'promo-none-'));
  mkdirSync(join(root, 'assets/outro'), { recursive: true });
  writeFileSync(join(root, PROMO_FILES.aisvi), 'x'); writeFileSync(join(root, PROMO_FILES.flowvium), 'x');
  const n = promoPath('none', root);
  n.name === null && n.path === null && n.fallback === false ? ok('[none] none 이면 카드를 안 붙인다(대신하지 않는다)') : bad(`[none] ${JSON.stringify(n)}`);
}
console.log(fail ? `\n❌ ${fail}건 실패` : '\n✅ 전부 통과');
process.exit(fail ? 1 : 0);
