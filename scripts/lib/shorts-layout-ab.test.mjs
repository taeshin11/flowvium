#!/usr/bin/env node
/**
 * shorts-layout-ab.test.mjs — 쇼츠 화면 배분 A/B(classic vs zoom). 2026-10-03 신설.
 *
 * 사장님 지시(Mac mini2 경유): 시청 지속 시간 — 첫 1초·전개·전환·끝맺음·소재를 분석해 바로 적용, 48시간 뒤 비교.
 * 실측(79편): '계속 시청 비율'(스와이프 안 함) 중앙 0.38 — 62% 가 첫 화면에서 넘긴다. log 조회수와 상관 0.60(가장 큼).
 *   첫 화면 얼굴 있음 23편 0.42 vs 없음 16편 0.38(방향은 맞으나 표본 작음).
 *   화면: 사진이 16:9 라 폭 1080 에서 높이 607px — 화면의 1/3, 나머지는 검은 띠. agy 분석도 '꽉 찬 화면' 을 1순위권으로 꼽았다.
 * 제약: 9/21 사장님이 블러 채우기를 빼라 했다(검정 배경 유지). 사진 영역만 키우면 폭에 걸려 검정만 는다.
 * → zoom: 위 띠 560→440, 사진 영역 760→820, 사진을 4:3 까지만 가운데 잘라(폭 70% 이상 유지) 약 1.33배 크게.
 *   지금 모습(classic)과 반반 — 섞은 누적 편수로 고르고 기록해 48h 계속 시청·평균 시청을 비교한다.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
let fail = 0;
const ok = (m) => console.log(`  PASS  ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); fail++; };
const probe = (layout) => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import('${new URL('./shorts-layout.mjs', import.meta.url).href}'); console.log(JSON.stringify({ g: m.SHORTS, f: m.mediaFilter('0:v', 'out'), layout: m.LAYOUT }))`],
    { encoding: 'utf8', env: { ...process.env, SHORTS_LAYOUT: layout } });
  return JSON.parse(r.stdout || '{}');
};
const c = probe('classic'), z = probe('zoom');
// 2026-10-20 두 갈래 모두 자막을 위로(아래 [5]) — classic 560/760 → 460/700, zoom 440/820 → 400/760. 갈래 차이(zoom 이 위 띠 작고 사진 큼)는 그대로.
// 2026-12-10 폰 안전영역(lib/shorts-safe-area.test): 두 갈래 같은 띠 570/592 — 글자는 y 250~1400. 갈래 차이는 zoom 의 '영역 채우기 자르기'.
(c.layout === 'classic' && c.g?.hook?.height === 570 && c.g?.media?.height === 592 && !/crop='max\(iw\*0\.7/.test(c.f)) ? ok('[1] classic = 570/592, 자르기 없음') : bad(`[1] ${JSON.stringify(c).slice(0, 200)}`);
(z.layout === 'zoom' && z.g?.hook?.height === 570 && z.g?.media?.height === 592 && /crop='max\(iw\*0\.7/.test(z.f) && /max\(ih\*0\.7/.test(z.f)) ? ok('[2] zoom = 570/592 + 영역 비율까지 자르기(가로·세로 70% 이상)') : bad(`[2] ${JSON.stringify(z).slice(0, 300)}`);
// [5] 자막이 유튜브 화면 요소에 가리지 않는다 — 2026-10-20 08:5x 로그아웃 iPhone 13 실측(t5liqNAvbMA 0.5·2·6초):
//   자막 둘째 줄(원본 72~81% 지점)이 채널명·구독 버튼 줄(약 77% 지점)에 가렸다. agy·ChatGPT 둘 다 올리자(≤75%, 68~70%).
//   → 자막 두 줄(최대 줄 수, lib/subtitle wrapLines)의 아래 끝을 화면 높이 72% 안에.
for (const [name, x] of [['classic', c], ['zoom', z]]) {
  const cap = x.g?.caption, bottom = cap ? cap.top + cap.padTop + 2 * cap.lineH : Infinity;
  (bottom <= 0.72 * 1920) ? ok(`[5] ${name} 자막 두 줄 끝 ${Math.round(bottom)}px(${(bottom / 19.2).toFixed(1)}%) ≤ 72%`) : bad(`[5] ${name} 자막 끝 ${Math.round(bottom)}px(${(bottom / 19.2).toFixed(1)}%) — 유튜브 채널·구독 줄(~77%)에 가린다`);
}
const { layoutFor } = await import('./explore-slot.mjs');
const { promoFor } = await import('./promo-card.mjs');
// 2026-10-13 구독 권유 A/B 종료(전 편에 붙음, lib/sub-cta) — 독립성은 남은 실험(제목·광고…)끼리만 본다.
const N = 600, L = Array.from({ length: N }, (_, n) => layoutFor(n));
const zr = L.filter((x) => x === 'zoom').length / N;
const share = (f) => { const e = L.map((x, n) => [x === 'zoom', f(n)]).filter(([x]) => x); return e.filter(([, v]) => v).length / e.length; };
const t = share((n) => n % 2 === 0), p = share((n) => promoFor(n) === 'flowvium');
// 2026-11-07 zoom 기본 · classic 대조군 1/4 — 10/03~11/06 쇼츠 122편: 같은 날 중앙 넘김 zoom 0.50 vs classic 0.44, 본 비율 0.480 vs 0.448,
//   평균 시청률 중앙 68 vs 61(첫 문장 question 안에선 classic 71 vs zoom 68 — 엇갈려 대조군을 남긴다). 사장님 11/07 지표 점검,
//   agy·ChatGPT 둘 다 '화면 아래 빈 검정'을 원인 후보로 꼽음(zoom 이 사진 영역을 키운 갈래).
(zr > 0.70 && zr < 0.80 && [t, p].every((v) => v > 0.38 && v < 0.62)) ? ok(`[3] zoom ${(zr * 100).toFixed(0)}%(기본)·classic 대조군 · zoom 안에서 제목 ${(t * 100).toFixed(0)}% · 광고 ${(p * 100).toFixed(0)}% — 다른 실험과 안 겹친다`) : bad(`[3] zr=${zr} t=${t} p=${p}`);
const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
(/SHORTS_LAYOUT: LAYOUT_ENV/.test(src('video-publish.mjs')) && /layout: last\.layout/.test(src('video-publish.mjs'))) ? ok('[4a] 발행이 칸을 정하고 기록') : bad('[4a]');
/layout: LAYOUT/.test(src('video/make-shorts.mjs')) ? ok('[4b] meta.layout') : bad('[4b]');
/ADD COLUMN layout TEXT/.test(src('lib/db.mjs')) && /'shorts_published\.layout'/.test(src('audit-coverage.mjs')) ? ok('[4c] DB 열·감사') : bad('[4c]');
/p\.layout/.test(src('yt-trend-topics.mjs')) ? ok('[4d] 주간 보고에 배분별 성적') : bad('[4d]');
console.log(fail ? `\n❌ ${fail}건 실패` : '\n✅ 전부 통과');
process.exit(fail ? 1 : 0);
