#!/usr/bin/env node
/**
 * shorts-safe-area.test.mjs — 쇼츠 화면 글자가 폰 안전영역 안에 그려지는가(실제 렌더로 잰다).
 *
 * 2026-12-10 사장님(Mac mini2 경유): 폰에서 쇼츠 위 아이콘·아래 채널명·구독·제목·칩·오른쪽 버튼 줄이 글자를 덮는다.
 *   1080×1920 에서 자막·핵심 글자는 y 250~1400, x ≤ 930. 12/10 07:54 예비 편 실측: 시리즈 표지·훅 첫 줄 y 70~235,
 *   출처 x 1054 까지. 식(상수)만 보면 글자 폭·줄 수를 모른다 — 오버레이 HTML 을 실제로 그려 글자 상자를 잰다.
 *   가장 긴 훅(11자 두 줄)·자막(12자 두 줄)·넓은 글자·긴 출처·숫자 카드.
 */
import { requires } from './test-env.mjs';
const { chromium } = await import('playwright');
await requires({ paths: [chromium.executablePath()] });
const L = await import('./shorts-layout.mjs');
const O = await import('./shorts-opening.mjs');
const SAFE = L.SAFE ?? { top: 250, bottom: 1400, right: 930 };
const RULE = { top: 250, bottom: 1400, right: 930, left: 0 };

let fail = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const bad = (m) => { console.log(`  ✗ ${m}`); fail++; };

(SAFE.top >= RULE.top && SAFE.bottom <= RULE.bottom && SAFE.right <= RULE.right)
  ? ok(`[0] SAFE ${JSON.stringify(SAFE)} 가 규칙(y ${RULE.top}~${RULE.bottom}, x ≤ ${RULE.right}) 안`) : bad(`[0] SAFE ${JSON.stringify(SAFE)}`);

const STACK_HTML = `<!doctype html><meta charset="utf-8"><style>*{margin:0;padding:0;box-sizing:border-box}body{width:1080px;height:1920px;display:flex;flex-direction:column;overflow:hidden}
.top{height:806px;flex:none}.body{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:0 150px 520px 90px}
.stack{width:100%;display:flex;flex-direction:column;align-items:center;gap:18px;flex:none}.stack>div{max-width:100%}
${L.FIT_CSS}.stack .fit:not(.wrap){white-space:nowrap}.x{font-size:80px;font-weight:900}</style><div class="top"></div>
<div class="body"><div class="stack" data-safe-top="250" data-safe-bottom="1400">${Array.from({ length: 5 }, (_, i) => `<div class="x fit">줄 ${i + 1} 가나다라마바</div>`).join('')}
<div class="x fit wrap" data-lines="2">외국인 기관 동반 순매수 역대 최대 규모 경신</div></div></div>${L.FIT_JS}`;
const cases = [
  ['넓은 한글 훅·자막 두 줄', L.shortsOverlayHtml({ hook: '삼성전자 반도체 수출 역대 최대 기록 경신했다', caption: '삼성전자하이닉스엘지에너\n외국인순매수역대최대규모', credit: '출처- imnews.imbc.com', series: L.SERIES_LABEL || '플로비움 경제 브리핑' })],
  ['넓은 영문·숫자', L.shortsOverlayHtml({ hook: 'WWWWWWWWWWW MMMMMMMMMMM', caption: 'WWWWWWWWWWWW\nMMMMMMMMMMMM', credit: '출처- biz.chosun.com', series: '플로비움 경제 브리핑' })],
  ['한 줄 훅·자막', L.shortsOverlayHtml({ hook: '반등,', caption: '헌정사 첫 탄핵입니다.', credit: '출처- yna.co.kr', series: '플로비움 경제 브리핑' })],
  ['숫자 카드', O.numberCardHtml({ value: '1,234,567억원', label: '외국인 순매수 규모 역대' })],
  // 12/10 neon: 큐가 없으면 대사 24자가 줄바꿈 없이 온다(make-shorts·make-evergreen-short say.slice(0, 24)) · 긴 이름표 · 끊을 데 없는 낱말
  ['줄바꿈 없는 긴 자막', L.shortsOverlayHtml({ hook: '훅', caption: '오늘 코스피가 장중 내내 하락세를 이어가며 마감했다' })],
  ['끊을 데 없는 자막', L.shortsOverlayHtml({ hook: '훅', caption: 'https://flowvium.net/ko/company/005930.KS' })],
  ['긴 이름표 숫자 카드', O.numberCardHtml({ value: '1,234,567억원', label: '외국인 기관 동반 순매수 역대 최대 규모 경신' })],
  // neon 8.5: 긴 시리즈 이름·긴 출처·띄어쓰기 없는 자막
  ['긴 시리즈·출처', L.shortsOverlayHtml({ hook: '삼성전자 반도체 수출 역대 최대', caption: '자막', series: '가나다라마바사아자차카타파하가나다라마바사아자차카타파하', credit: '출처- commons.wikimedia.org/wiki/File:Very_Long_Attribution_Name_2026' })],
  // 끝 카드처럼 줄이 쌓이는 상자(data-safe-bottom) — 아래 끝이 넘치면 통째로 줄인다
  // make-outro-clip --card 와 같은 짜임: 띠(flex:none 806) + .body(여백) + .stack(글줄, zoom 대상). 5줄 + 접힌 2줄 × 80px 는 594px 칸을 넘는다.
  ['쌓인 상자', STACK_HTML],
];

const b = await chromium.launch();
try {
  const page = await b.newPage({ viewport: { width: 1080, height: 1920 } });
  for (const [name, html] of cases) {
    await page.setContent(html);
    // 글자 노드의 실제 그려진 상자(Range) — 요소 상자가 아니라 글리프가 차지한 자리.
    const boxes = await page.evaluate(() => {
      const out = [];
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        if (!n.textContent.trim() || n.parentElement.closest('script,style')) continue;
        const r = document.createRange(); r.selectNodeContents(n);
        for (const q of r.getClientRects()) {
          out.push({ t: n.textContent.trim().slice(0, 14), cls: n.parentElement.className, top: q.top, bottom: q.bottom, left: q.left, right: q.right,
            fs: parseFloat(getComputedStyle(n.parentElement).fontSize) });
        }
      }
      return out;
    });
    const outs = boxes.filter((x) => x.top < RULE.top || x.bottom > RULE.bottom || x.right > RULE.right || x.left < RULE.left);
    const ext = boxes.length ? `y ${Math.round(Math.min(...boxes.map((x) => x.top)))}~${Math.round(Math.max(...boxes.map((x) => x.bottom)))}, x ${Math.round(Math.min(...boxes.map((x) => x.left)))}~${Math.round(Math.max(...boxes.map((x) => x.right)))}` : '글자 없음';
    (boxes.length && !outs.length)
      ? ok(`[1] ${name}: 글자 ${boxes.length}상자 ${ext}`)
      : bad(`[1] ${name}: 밖 ${outs.map((x) => `「${x.t}」(${x.cls}) y${Math.round(x.top)}~${Math.round(x.bottom)} x${Math.round(x.left)}~${Math.round(x.right)}`).join(' · ') || '글자 없음'}`);
    // 줄인 글씨도 읽혀야 한다 — 자막 48px·훅 60px 아래면 실패(안전영역만 맞추고 못 읽는 글씨는 해법이 아니다).
    const capTops = new Set(boxes.filter((x) => /cap/.test(x.cls)).map((x) => Math.round(x.top)));
    capTops.size <= 2 ? ok(`[2b] ${name}: 자막 ${capTops.size}줄`) : bad(`[2b] ${name}: 자막 ${capTops.size}줄 — 셋째 줄`);
    const tiny = boxes.filter((x) => (/cap/.test(x.cls) && x.fs < 48) || (/h[12]/.test(x.cls) && x.fs < 60));
    !tiny.length ? ok(`[2] ${name}: 글씨 최소 ${Math.min(...boxes.map((x) => x.fs))}px`) : bad(`[2] ${name}: 너무 작게 줄었다 ${tiny.map((x) => `${x.t} ${x.fs}px`).join(', ')}`);
  }
  // [5] 쌓인 상자의 줄이기가 실제로 돌았는가(돌지 않고 통과하면 검사가 빈다) — 줄이기 전 아래 끝이 1400 을 넘어야 하고, 줄인 뒤엔 안.
  await page.setContent(STACK_HTML.replace(L.FIT_JS, ''));
  const before = await page.evaluate(() => Math.max(...[...document.querySelector('.stack').children].map((c) => c.getBoundingClientRect().bottom)));
  await page.setContent(STACK_HTML);
  const after = await page.evaluate(() => ({ z: +(document.querySelector('.stack').style.zoom || 1), bot: Math.max(...[...document.querySelector('.stack').children].map((c) => c.getBoundingClientRect().bottom)) }));
  (before > 1400 && after.z < 1 && after.bot <= 1400)
    ? ok(`[5] 쌓인 상자: 줄이기 전 끝 ${Math.round(before)} → zoom ${after.z.toFixed(2)} 끝 ${Math.round(after.bot)}`) : bad(`[5] before ${Math.round(before)} after ${JSON.stringify(after)}`);
  // [6] 띄어쓰기 없는 자막은 낱말 가운데서 끊지 않고 글씨를 줄인다(한 줄).
  await page.setContent(L.shortsOverlayHtml({ hook: '훅', caption: '삼성전자하이닉스엘지에너지' }));
  const one = await page.evaluate(() => { const e = document.querySelector('.cap'); const r = document.createRange(); r.selectNodeContents(e);
    return { tops: new Set([...r.getClientRects()].filter((q) => q.width > 0).map((q) => Math.round(q.top))).size, fs: parseFloat(getComputedStyle(e).fontSize), right: r.getBoundingClientRect().right }; });
  (one.tops === 1 && one.right <= 930) ? ok(`[6] 띄어쓰기 없는 자막 한 줄 ${one.fs}px, 오른쪽 ${Math.round(one.right)}`) : bad(`[6] ${JSON.stringify(one)}`);
  // 자막 줄 수는 늘지 않는다 — 넘친다고 브라우저가 셋째 줄을 만들면 SAFE.bottom 밖이다.
  await page.setContent(L.shortsOverlayHtml({ hook: '훅', caption: '가나다라마바사아자차카타\n파하가나다라마바사아자차' }));
  const lines = await page.evaluate(() => { const e = document.querySelector('.cap'); return Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight)); });
  lines === 2 ? ok('[3] 자막 두 줄은 두 줄 그대로') : bad(`[3] 자막이 ${lines}줄로 그려졌다`);
} finally { await b.close(); }

// [4] 예비·상시 고르기 — 새 배치로 구운 편이 옛 배치 편보다 먼저(옛 편은 그것밖에 없을 때만).
{
  const { safeFirst } = await import('./shorts-spare.mjs');
  const sp = (id, safe, layout = 'zoom') => ({ dir: `/p/${id}`, meta: { id, layout, motion: 'still', ...(safe ? { safeArea: L.SAFE_VER } : {}) } });
  const a = safeFirst([sp('old1', false, 'classic'), sp('new1', true), sp('old2', false)], { layout: 'zoom', motion: 'still' });
  const b = safeFirst([sp('old1', false)], null);
  (a[0].meta.id === 'new1' && b[0]?.meta.id === 'old1')
    ? ok('[4] 새 배치 편 먼저, 옛 편만 있으면 옛 편') : bad(`[4] ${a.map((x) => x.meta.id)} / ${b.map((x) => x.meta.id)}`);
}

console.log(fail ? `\n❌ ${fail}건 실패` : '\n✅ 전부 통과');
process.exit(fail ? 1 : 0);
