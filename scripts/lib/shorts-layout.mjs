/**
 * shorts-layout.mjs — 세로(9:16) 쇼츠 화면의 기하와 오버레이.
 *
 * 왜 별도인가 (2026-09-03, 사용자가 참고 쇼츠 화면을 보여주며 "그렇게 해"):
 *   기존 make-issue-video 는 1920×1080 가로 뉴스 패키지다. 하단에 밝은 자막 띠 하나가 있고
 *   화면 전체를 소재가 채운다. 쇼츠는 구성이 통째로 다르다:
 *
 *     ┌──────────────┐
 *     │  검은 띠      │  훅 2줄 — 1줄 흰색 / 2줄 노랑 + ✨
 *     ├──────────────┤
 *     │  소재         │  레터박스. 우하단에 「출처- …」
 *     ├──────────────┤
 *     │  검은 띠      │  캡션 — 형광 연두
 *     └──────────────┘
 *
 *   기하가 전부 다르므로 가로 파이프라인에 분기를 심으면 양쪽이 다 복잡해지고,
 *   이번 세션에 방금 고친 것들(컷 배분·자막 분할·소재 적합도)을 흔들 위험이 있다.
 *   **라이브러리는 공유하고 합성만 나눈다** — 음성·소재·자막·인용·업로드 메타는 그대로 쓴다.
 *
 * 색은 사용자 기존 방침을 따른다(썸네일 노랑·빨강 글씨) — 훅 강조는 노랑, 캡션은 형광 연두.
 */
import { switchOn } from './live-switch.mjs';

/** 쇼츠 기본 기하. 유튜브 쇼츠는 1080×1920 이 표준이다. */
/**
 * 화면 배분. 2026-09-03 에 정한 뒤 그대로였다 — 사진이 39%, 검은 띠가 60% 다.
 *   2026-09-10 눈검증: 폰에서 보면 죽은 검정이 화면의 절반을 넘는다. 경쟁 쇼츠는 화면을 꽉 채운다.
 *   하락의 원인은 아니지만(레이아웃은 09-03 이후 불변) 성능의 천장일 수 있다.
 *   비율을 바꾸면 **모든 영상의 생김새가 바뀐다** — 기본값은 그대로 두고 환경변수로 시험한다.
 *     SHORTS_HOOK_H=440 SHORTS_MEDIA_H=1040   (사진 54%)
 */
// 2026-10-03 A/B(lib/shorts-layout-ab.test 머리말): classic = 지금 그대로, zoom = 위 띠 440 · 사진 영역 820 · 4:3 까지 가운데 자르기.
//   video-publish 가 SHORTS_LAYOUT 으로 고른다(반반). 블러 채우기는 쓰지 않는다(9/21 사장님).
export const LAYOUT = process.env.SHORTS_LAYOUT === 'zoom' ? 'zoom' : 'classic';
// 2026-10-20 자막 가림: 로그아웃 iPhone 13 실측 — 자막 둘째 줄(72~81% 지점)이 유튜브 채널명·구독 줄(~77%)에 가렸다.
//   두 갈래 모두 위 띠·사진을 줄여 자막 두 줄 끝을 72% 안으로(classic 560/760 → 460/700, zoom 440/820 → 400/760).
//   근거·검사는 shorts-layout-ab.test.mjs [5]. 갈래 차이(zoom 이 위 띠 작고 사진 60px 큼)는 그대로.
// 2026-12-10 폰 안전영역(사장님, Mac mini2 경유): 폰에서 쇼츠 위 아이콘·아래 채널명·구독·제목·칩·오른쪽 버튼 줄이
//   글자를 덮는다. 1080×1920 기준 글자는 y 250~1400, x 930 안(오른쪽 버튼 줄 ~150px). 실측(12/10 07:54 예비 편 0.5·2초):
//   시리즈 표지·훅 첫 줄이 y 70~235, 출처가 x 1054 까지, 긴 훅·자막은 x 1036 까지 나갈 수 있었다.
//   → 위 띠 글자는 SAFE.top 아래에서 시작, 자막 두 줄 끝은 SAFE.bottom 안, 모든 글자 상자는 SAFE.left~SAFE.right.
//   넘치는 글자는 줄이지 않고 글씨를 줄여 맞춘다(FIT_JS). 두 갈래 모두 같은 띠 — zoom 은 사진을 영역에 꽉 채우는 쪽.
export const SAFE = { top: 250, bottom: 1400, left: 90, right: 930 };
/** 구운 편 메타 safeArea — 이 값이 다른(옛 배치) 상시 편은 다시 굽고(lib/evergreen-check isStale), 예비 고르기에선 뒤로 민다(lib/shorts-spare). */
export const SAFE_VER = '2026-12-10';
const HOOK_H = Number(process.env.SHORTS_HOOK_H || 570);
/** 자막 글자 — 위 여백·크기·줄 높이. 오버레이 CSS 와 가림 검사가 같은 값을 쓴다. */
const CAP_PAD_TOP = 24, CAP_FONT = 76, CAP_LINE = 1.28;
// 자막 두 줄 끝(= 폰에서 유튜브 채널명·제목·구독 버튼이 덮기 시작하는 y)은 SAFE.bottom 과 10/20 iPhone 13 실측 기준(72%, shorts-layout-ab.test [5]) 중 엄한 쪽.
// 그 아래는 일부러 비운 검정이다 — 눈검증 프롬프트도 이 값을 쓴다(lib/video-eye eyePrompt, 12/20).
export const UI_RESERVED_FROM = Math.min(SAFE.bottom - 8, 0.72 * 1920);
const CAP_TOP = Math.floor(UI_RESERVED_FROM - CAP_PAD_TOP - 2 * CAP_FONT * CAP_LINE);
// 짝수로 — 홀수(593)면 zoom 자르기 뒤 scale 이 594 로 올려 pad 가 실패했다(12/10 실제 렌더 'Padded dimensions cannot be smaller').
const MEDIA_H = Number(process.env.SHORTS_MEDIA_H || (CAP_TOP - HOOK_H)) & ~1;
export const SHORTS = {
  W: 1080,
  H: 1920,
  FPS: 30,
  /** 위 검은 띠(훅). 글자는 SAFE.top 아래에만 — 그 위는 폰 위쪽 아이콘 자리다. */
  hook: { top: 0, height: HOOK_H },
  /** 소재 영역. 위·아래 띠 사이. */
  media: { top: HOOK_H, height: MEDIA_H },
  /** 아래 검은 띠(캡션). 남는 만큼. */
  caption: { top: HOOK_H + MEDIA_H, height: 1920 - HOOK_H - MEDIA_H, padTop: CAP_PAD_TOP, lineH: CAP_FONT * CAP_LINE },
};

/** 훅 문구를 두 줄로 나눈다. 뒷줄이 강조(노랑)라 **뒤쪽이 결정적인 말**이어야 한다. */
/**
 * 훅이 **두 줄에 들어가는가.** 안 들어가면 앞에서부터 낱말 단위로 덜어낸다.
 *
 * 2026-09-06: 훅이 "2030년 서울 전역 종부세, 집값 안 꺾이면" 로 나와 화면에
 *   "2030년 서울 전역 종부 / 세," 로 **낱말 한가운데서 줄이 바뀌었다.**
 *   splitHook 은 뒷줄만 한 줄에 맞췄고 **앞줄 길이는 아무도 안 봤다.**
 *   앞에서 덜어내는 이유: 뒤쪽이 강조줄이고 뜻의 중심이다.
 */
export function fitHook(text, maxPerLine = 11) {
  const budget = maxPerLine * 2;
  let words = String(text ?? '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  while (words.length > 1 && words.join(' ').length > budget) words = words.slice(1);
  // 한 낱말인데도 넘치면 그건 자를 수 없다 — splitHook 이 알아서 다룬다.
  return words.join(' ');
}

/** 화면에 실제로 그리는 훅 두 줄 — 오버레이와 상시 쇼츠 메타(hookLines, 줄바꿈 규칙이 바뀌면 다시 굽는다)가 같이 쓴다. */
export const hookLines = (hook) => splitHook(fitHook(tightenNumbers(hook)));

export function splitHook(text, maxPerLine = 11) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return ['', ''];
  const words = t.split(' ');
  if (words.length === 1) {
    // 2026-09-05: 여기서 **낱말 한가운데를 갈랐다.** `Math.max(1, …)` 때문에 짧은 낱말도
    //   반드시 한 글자를 앞줄로 떼어냈다 — 발행된 영상에 "반 / 등," "6 / 680대," 로 떴다(내렸다).
    //   한 줄에 들어가면 통째로 강조줄에 둔다. 앞줄이 비는 편이 낱말이 갈리는 것보다 낫다.
    if (t.length <= maxPerLine) return ['', t];
    // 정말 길면 어쩔 수 없이 자르되, 뒷줄이 한 줄에 들어가게 앞줄로 넘긴다.
    return [t.slice(0, t.length - maxPerLine), t.slice(t.length - maxPerLine)];
  }
  // 2026-10-28: "공포 / 지수, 바닥 신호일까" — 뒤에서 꽉 채우다 낱말 묶음이 갈렸다(Mac mini2).
  //   쉼표·물음표 등 문장부호 뒤가 뜻의 마디다. 두 줄 다 한 줄에 들어가면 맨 뒤 마디에서 나눈다.
  for (let i = words.length - 1; i >= 1; i--) {
    if (!/[,，?!…:·]$/.test(words[i - 1])) continue;
    const h = words.slice(0, i).join(' '), tl = words.slice(i).join(' ');
    if (h.length <= maxPerLine && tl.length <= maxPerLine) return [h, tl];
  }
  // 뒷줄이 한 줄에 들어가도록 뒤에서부터 채운다.
  let tail = [];
  for (let i = words.length - 1; i >= 1; i--) {
    const next = [words[i], ...tail];
    if (next.join(' ').length > maxPerLine) break;
    tail = next;
  }
  if (!tail.length) tail = [words[words.length - 1]];
  let head = words.slice(0, words.length - tail.length);
  // 2026-09-06: 뒷줄을 꽉 채우다 앞줄이 한 글자만 남았다 — "한 / 번 연체 평생", "재기 / 길 넓히겠다".
  //   앞줄이 조각나면 뜻이 끊긴다. 뒷줄에서 한 낱말을 앞으로 올린다(뒷줄이 비지 않는 한).
  while (head.join(' ').length < 2 && tail.length > 1) {
    head = [...head, tail[0]];
    tail = tail.slice(1);
  }
  // 2026-10-28: "늘 오르는 / 건 아니다", "PBR이 낮은 / 데엔 이유가 있다" — 의존명사(수·것·건·데…)는 앞말에 붙어야
  //   뜻이 선다. 뒷줄이 그걸로 시작하면 앞줄로 올린다(앞줄이 넘치지 않고 뒷줄이 비지 않는 한).
  while (tail.length > 1 && DEP_NOUN.test(tail[0]) && [...head, tail[0]].join(' ').length <= maxPerLine) {
    head = [...head, tail[0]];
    tail = tail.slice(1);
  }
  return [head.join(' '), tail.join(' ')];
}
const DEP_NOUN = /^(수|것|건|게|데|줄|뿐|만큼|때문|채)(이|가|은|는|을|를|도|만|에|엔|에는|이다|으로|로)?[,.?!…]?$/;

const esc = (t) => String(t ?? '').replace(/[<>&"]/g, (c) => (
  { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));

/**
 * 오버레이 HTML. Playwright 가 투명 PNG 로 그려 ffmpeg 가 얹는다.
 *
 * 소재를 가운데 띄우고 위아래를 검게 덮는 방식이라, 소재가 세로/가로 어느 쪽이든
 * 잘리지 않고 들어간다 — 참고 쇼츠도 그렇게 되어 있다(레터박스).
 *
 * @param {{hook?:string, caption?:string, credit?:string, brand?:string}} o
 */
/**
 * 화면 글자의 숫자 띄어쓰기를 붙인다.
 *
 * 왜 필요한가 (2026-09-05): 대본 프롬프트가 LLM 에게 "숫자는 한글로 풀어 쓴다(TTS 오독 방지)"
 *   라고 시킨다. 그래서 "6 억 8 천만 원", "15 일", "왜 6 개" 로 나온다.
 *   **음성에는 그 편이 낫지만 자막·훅은 사람이 쓴 글로 보여야 한다.**
 *   실제로 나간 영상에서 "6 억 8 천만 원 재산신고" 로 떠서 티가 났다.
 *   음성 대본은 건드리지 않는다 — 화면 글자에서만 붙인다.
 *
 * 단위만 붙인다. "6 개월 만에" 의 '만에' 처럼 단위가 아닌 낱말의 공백은 지우지 않는다 —
 *   전부 붙이면 "6개월만에" 가 되어 오히려 읽기 나빠진다.
 */
// 2026-09-05: 처음엔 금액·날짜 단위만 넣었는데 대본에 "천무 18 문", "구축함 3 척" 이 남았다.
//   뉴스에서 실제로 쓰는 세는 단위를 넣는다. 단위가 아닌 낱말은 여전히 건드리지 않는다.
const NUM_UNIT = '(?:억원|만원|천원|억|조|만|천|백|십|원|일|월|년|개월|개국|개|명|건|위|배|회|차례|차|초|분|시간|주|'
  + '문|척|대|기|발|곳|병|통|권|벌|마리|톤|층|호|번|세|살|퍼센트|포인트|달러|유로|엔|위안|%|'
  // 2026-09-06: "주류와 간식 70 여 종을" 로 나갔다. '여'(남짓)와 '종' 도 세는 말이다.
  + '여|종|여종|여개|여명|여건|여곳|여차)';
export function tightenNumbers(text) {
  let t = String(text ?? '');
  if (!t) return '';
  // 숫자 뒤 단위: "15 일" → "15일". 반복 적용해 "6 억 8 천만" 을 끝까지 훑는다.
  for (let i = 0; i < 4; i++) t = t.replace(new RegExp(`(\\d)\\s+(${NUM_UNIT})`, 'g'), '$1$2');
  // 단위 뒤에 바로 붙는 '원' 도 붙인다: "8천만 원" → "8천만원". 앞이 숫자일 때만이라
  //   "천 원짜리 한 장" 같은 일반 문장은 건드리지 않는다.
  t = t.replace(/(\d(?:억|조|만|천|백|십)+)\s+원/g, '$1원');
  // "6 천 800 억 원" 은 위 규칙만으로 "6천 800억원" 까지만 붙는다. 한 덩어리 수이므로
  //   천·백·십 뒤에 이어지는 숫자는 마저 붙인다 → "6천800억원".
  //   ⚠ 억·조·만 뒤는 붙이지 않는다 — 우리말은 **만 단위로 띄어 쓴다**("6억 8천만" 이 맞다).
  for (let i = 0; i < 3; i++) t = t.replace(/(\d[천백십])\s+(\d)/g, '$1$2');
  // 차례를 세는 접두사 '제-' 는 뒷말에 붙여 쓴다: "제 32차" → "제32차"(실제 대본에서 나왔다).
  t = t.replace(/(^|[\s(])제\s+(\d)/g, '$1제$2');
  // 2026-09-06: 대본에 "AI 가", "메모리 를", "특파원 이", "로스앤젤레스 에서" 처럼
  //   **조사가 띄어져** 나왔다. 소리내어 읽으면 끊기고 자막도 어색하다. 앞말에 붙인다.
  //   앞이 낱말일 때만 붙인다 — 문장 첫머리의 '이', '그' 같은 관형사는 건드리지 않는다.
  //   ⚠ 앞말이 **이미 조사로 끝났으면** 붙이지 않는다. 한 낱말에 조사가 둘 붙지 않는다 —
  //     "연합뉴스는 이 사실을" 의 '이' 는 관형사인데 "연합뉴스는이" 로 붙어 버렸다(실측).
  //   12/19: '이' 는 붙이지 않는다 — 관형사 '이'(이 소식·이 종목)와 글자가 같아 띄어쓰기로는 못 가른다.
  //     "분이라면 이 소식이"·"그래서 이 숫자가" 가 "분이라면이"·"그래서이" 로 떴다(단어 자막 눈검증). 잘못 붙이면 없는 낱말이 되고, 안 붙이면 띄어쓰기 하나다.
  t = t.replace(
    /([가-힣A-Za-z0-9]+)\s+(가|은|는|을|를|의|에|에서|으로|로|와|과|도|만|까지|부터|보다)(?=[\s.,!?)]|$)/g,
    //   앞말이 이미 조사로 끝났는지 볼 때는 **붙이려는 조사 목록 전체**를 본다.
    //   처음엔 짧은 목록만 봐서 "현재까지 이" 가 "현재까지이" 로 붙었다(실측).
    (m0, w, p) => (/(은|는|이|가|을|를|의|에서|에|으로|로|와|과|도|만|까지|부터|보다)$/.test(w) ? m0 : w + p));
  return t;
}

/**
 * 고정 시리즈 이름(2026-11-24 리포트2 교차검증 3곳 합의). 경제 쇼츠 구독 상위 5채널은 고정 시리즈명
 *   ('딱, 1분이면 부자'·'마켓포커스'·'더블 밸류업')을 화면에 둔다 — 다음 편을 알아보게 하는 표지다.
 *   10/20 에 뺀 사진 왼쪽 위 'FLOWVIUM' 글자(정보 없음, 3/3 CUT)와 달리 훅 바로 위 가운데의 시리즈 이름이다.
 *   끄려면 SHORTS_SERIES=0. 48h 뒤 계속 시청·구독/1천으로 잰다.
 */
export const SERIES_LABEL = process.env.SHORTS_SERIES === '0' ? '' : '플로비움 경제 브리핑';

/** o.oneLine: 숫자 편(12/23) — 훅·자막을 한 줄로 줄여 그래프 자리를 키운다(SHORTS_HOOK_H·SHORTS_MEDIA_H 와 같이). */
export function shortsOverlayHtml(o = {}) {
  const [l1, l2] = hookLines(o.hook);
  const g = SHORTS;
  return `<!doctype html><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:${g.W}px;height:${g.H}px;background:transparent}
body{font-family:-apple-system,'Apple SD Gothic Neo',Helvetica,sans-serif;position:relative;overflow:hidden}
/* 위아래 검은 띠 — 소재를 가운데로 몰고 글자 자리를 만든다 */
.top{position:absolute;left:0;right:0;top:0;height:${g.hook.height}px;background:#000;
  display:flex;flex-direction:column;align-items:center;justify-content:center;padding:${SAFE.top}px ${g.W - SAFE.right}px 0 ${SAFE.left}px;text-align:center}
.bot{position:absolute;left:0;right:0;top:${g.caption.top}px;height:${g.caption.height}px;background:#000;
  display:flex;flex-direction:column;align-items:center;justify-content:flex-start;padding:${g.caption.padTop}px ${g.W - SAFE.right}px 0 ${SAFE.left}px;text-align:center}
.fit{max-width:100%;white-space:pre}
.fit.wrap{white-space:pre-line;word-break:keep-all;overflow-wrap:normal}
/* 훅: 1줄 흰색, 2줄 노랑. 참고 화면과 같은 위계 — 눈이 노란 줄에 먼저 간다. */
.h1{font-size:96px;font-weight:900;color:#fff;line-height:1.16;letter-spacing:-.02em}
.h2{font-size:104px;font-weight:900;color:#ffd400;line-height:1.16;letter-spacing:-.02em;margin-top:6px}
/* 캡션: 흰 바탕에 **지금 말하는 낱말만** 형광 연두(12/19 단어 단위 자막, word-caption.test). 연두는 검은 띠 위에서 가장 잘 읽히는 색이다. */
.cap .on{color:#b6ff3b}
.cap{font-size:${CAP_FONT}px;font-weight:900;color:#fff;line-height:${CAP_LINE};letter-spacing:-.01em;
  text-shadow:0 3px 0 rgba(0,0,0,.55);
  /* 자막 라이브러리가 접어 준 줄바꿈을 그대로 지킨다. 종전엔 호출부가 \n 을 공백으로 바꿔
     브라우저가 다시 흘렸고, 그래서 "…예 / 고를" 처럼 낱말 한가운데서 잘렸다(첫 렌더 실측).
     12/10: 두 줄까지는 접고(.wrap — 큐 없이 대사 24자가 한 줄로 오는 경로가 있다), 그래도 넘치면 글씨를 줄인다 — 셋째 줄은 SAFE.bottom 밖이다. */
  }
/* 출처 — 소재 위 우하단. 참고 화면과 같은 자리다. */
.credit{position:absolute;right:${g.W - SAFE.right}px;max-width:${SAFE.right - SAFE.left}px;top:${g.media.top + g.media.height - 66}px;
  font-size:34px;font-weight:700;color:#fff;background:rgba(0,0,0,.64);padding:4px 12px;border-radius:6px}   /* 밝은 사진 위에서도 읽히게 뒤를 어둡게(12/23) */
.series{font-size:30px;font-weight:800;color:#000;background:#ffd400;padding:5px 16px;border-radius:6px;
  letter-spacing:.02em;margin-bottom:12px}
.brand{position:absolute;left:26px;top:${g.hook.height + 18}px;
  font-size:28px;font-weight:900;letter-spacing:.22em;color:rgba(255,255,255,.85);
  background:rgba(0,0,0,.45);padding:8px 14px}
</style>
<div class="top">${o.series ? `<div class="series fit">${esc(o.series)}</div>` : ''}${o.oneLine ? `<div class="h1 fit" style="font-size:92px">${esc(l1)}${l2 ? ` <span style="color:#ffd400">${esc(l2)}</span>` : ''}</div>` : `<div class="h1 fit">${esc(l1)}</div><div class="h2 fit">${esc(l2)}</div>`}</div>
<div class="bot"><div class="cap fit wrap" data-lines="${o.oneLine ? 1 : 2}">${capHtml(capText(o.caption), o.active)}</div></div>
${o.credit ? `<div class="credit fit">${esc(o.credit)}</div>` : ''}
${o.brand ? `<div class="brand">${esc(o.brand)}</div>` : ''}${FIT_JS}`;
}

/** 자막 글 → HTML. active = 공백 아닌 글자 순번 [a, b) — 그 글자들만 <span class="on">(줄바꿈을 넘으면 줄마다 따로 감싼다). */
function capHtml(text, active) {
  const e = (c) => esc(c);
  if (!Array.isArray(active)) return e(text);
  const [a, b] = active; let n = 0; let open = false; let h = '';
  for (const c of String(text)) {
    if (/\s/.test(c)) { if (open && c === '\n') { h += '</span>\n<span class="on">'; continue; } h += c; continue; }
    if (n === a && !open) { h += '<span class="on">'; open = true; }
    h += e(c); n++;
    if (n === b && open) { h += '</span>'; open = false; }
  }
  if (open) h += '</span>';
  return h.replace(/<span class="on"><\/span>/g, '');
}
/** 자막 줄 — 줄 안 공백은 하나로, 줄 앞뒤 공백·빈 줄은 뺀다(white-space:pre 라 그대로 그려진다). */
const capText = (t) => tightenNumbers(t).split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join('\n');

/**
 * .fit 글자가 제 상자(안전영역 폭)보다 넓으면 글씨를 2px 씩 줄여 맞춘다 — 최저 원래의 60%.
 *   훅 한 줄 11자·자막 한 줄 12자가 상한이지만 글자마다 폭이 달라 상한만으로는 x 930 을 못 지킨다(1036 까지 실측 가능).
 *   Playwright 가 setContent 하며 바로 돈다(스크린샷 전).
 */
export const FIT_CSS = '.fit{max-width:100%;white-space:pre}.fit.wrap{white-space:pre-line;word-break:keep-all;overflow-wrap:normal}';
// 12/10 neon 6.5 지적 반영: 폭은 글자 Range 의 소수점 폭 vs 상자 안쪽 폭(정수 scrollWidth 는 0.5px 넘침을 놓친다),
//   줄 수는 Range 줄 조각의 서로 다른 top 개수(data-lines, 기본 1 — .wrap 은 접히되 그 줄 수를 넘으면 줄인다),
//   .wrap 은 낱말 단위로만 접고 먼저 글씨를 80% 까지 줄인다 — 그래도 넘칠 때만 낱말 가운데를 끊는다(neon 8.5: 띄어쓰기 없는 13자 자막이 '…에 / 너지').
//   [data-safe-bottom]([data-safe-top]) 상자는 자식이 그 위아래를 넘으면 통째로 zoom 을 줄인다(끝 카드처럼 여러 줄이 쌓이는 곳).
//   zoom 은 글줄만 담은 안쪽 상자에 건다 — 여백을 가진 바깥 상자에 걸면 여백도 같이 줄어 가운데가 내려간다(neon 7.5).
export const FIT_JS = `<script>(()=>{
const rr=(e)=>{const r=document.createRange();r.selectNodeContents(e);return r;};
const over=(e)=>{const cs=getComputedStyle(e),b=e.getBoundingClientRect();
  const inner=b.width-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight)-parseFloat(cs.borderLeftWidth)-parseFloat(cs.borderRightWidth);
  const r=rr(e),w=r.getBoundingClientRect().width,tops=new Set([...r.getClientRects()].filter((q)=>q.width>0).map((q)=>Math.round(q.top)));
  return w>inner+0.01||tops.size>(+e.dataset.lines||1);};
for(const e of document.querySelectorAll('.fit')){const f0=parseFloat(getComputedStyle(e).fontSize);let f=f0;
  while(over(e)&&f>f0*0.6){if(e.classList.contains('wrap')&&f<=f0*0.8&&e.style.overflowWrap!=='anywhere'){e.style.overflowWrap='anywhere';continue;}f-=1;e.style.fontSize=f+'px';}}
for(const B of document.querySelectorAll('[data-safe-bottom]')){const lo=+B.dataset.safeBottom,hi=+(B.dataset.safeTop||0);let z=1;
  const rs=()=>[...B.children].map((c)=>c.getBoundingClientRect());
  const out=()=>{const r=rs();return Math.max(...r.map((q)=>q.bottom))>lo||Math.min(...r.map((q)=>q.top))<hi;};
  while(out()&&z>0.6){z-=0.02;B.style.zoom=z;}}
})()</script>`;

/**
 * 소재를 가운데 영역에 맞추는 ffmpeg 필터.
 *
 * 자르지 않는다 — 뉴스 사진은 잘리면 인물·현장이 사라진다.
 *
 * 이전 결정(2026-09-03): 순수 레터박스로 두니 가로로 긴 사진은 영역 절반이 검게 비었다.
 *   그래서 원본을 잃지 않으면서 화면이 비어 보이지 않게 배경을 블러로 채웠다.
 * 뒤집은 이유(2026-09-21): 쇼츠 전체 배경이 이미 검정이다. 소재 양옆을 검정으로 두면
 *   빈 여백처럼 보이지 않고 자연스럽게 가운데 사진 한 장으로 보인다.
 *   사용자 지시에 따라 블러를 빼고 다시 검정 배경을 쓴다.
 */
/**
 * 소재 가장자리를 얼마나 잘라낼지 (0 이면 안 자름).
 *
 * 2026-09-06 사용자 "로고 있으면 좀 로고 안보이는 수준까지 줌인하거나 크롭하면 안되니?".
 *   실측: 연합뉴스 워터마크는 사진 **아래 18% 안**, 오른쪽 구석에 박혀 있다.
 *   아래를 조금 더 잘라 내면 사라진다.
 *
 * ⚠ 이건 "출처 적고 쓴다" 와 성격이 다르다 — 언론사가 박아 둔 표시를 지우는 것이다.
 *   화면에는 우리가 "출처- yna.co.kr" 을 따로 찍으므로 출처 자체는 남는다.
 *   사용자 판단으로 켠 기능이고, 끄려면 SHORTS_TRIM_BOTTOM=0 을 주면 된다.
 *
 * 위쪽·좌우는 조금만 자른다. 뉴스 사진은 인물이 가운데 위쪽에 오는 일이 많아
 * 위를 많이 자르면 얼굴이 날아간다(이 저장소의 "소재를 잘라내지 않는다" 규칙의 취지다).
 */
const KEEP_EDGES = switchOn('RIGHTS_CLEAR_ONLY');   // 12/23 권리 분명 모드: 사진을 자르지 않는다
export const TRIM = {
  bottom: Number(process.env.SHORTS_TRIM_BOTTOM ?? (KEEP_EDGES ? 0 : 0.14)),
  top: Number(process.env.SHORTS_TRIM_TOP ?? (KEEP_EDGES ? 0 : 0.02)),
  side: Number(process.env.SHORTS_TRIM_SIDE ?? (KEEP_EDGES ? 0 : 0.03)),
};

/**
 * @param {{motion?:boolean}} o  motion: 4초 동안 12% 천천히 키운다(첫 장면 A/B, lib/shorts-motion-ab.test). 프레임마다 다시 계산한다.
 */
// 2026-11-18: tag 는 한 필터 그래프에 이 체인을 여러 번 넣을 때 중간 이름이 겹치지 않게(lib/shorts-opening 첫 3초 컷).
//   tight = {f, y}: 같은 사진을 바짝 당긴 컷 — 가운데 폭·높이 f 만 남기고, 세로 위치는 y(0=위, 0.5=가운데).
export function mediaFilter(inLabel, outLabel, { motion = false, zoom: zoomOn = LAYOUT === 'zoom', tag = '', tight = null } = {}) {
  const g = SHORTS;
  const { W } = g;
  const MH = g.media.height;
  // 가장자리를 먼저 덜어 낸다. 워터마크는 대개 구석에 있다.
  //   비율로 자르므로 소재 크기에 상관없이 같은 만큼 덜린다.
  const t = TRIM;
  const keepW = Math.max(0.5, 1 - t.side * 2);
  const keepH = Math.max(0.5, 1 - t.top - t.bottom);
  const trim = (t.bottom || t.top || t.side)
    ? `crop=iw*${keepW.toFixed(4)}:ih*${keepH.toFixed(4)}:iw*${t.side.toFixed(4)}:ih*${t.top.toFixed(4)},`
    : '';
  // zoom: 영역 비율(약 4:3)까지만 가운데를 잘라 사진을 키운다. 폭은 70% 아래로 안 자른다(가장자리 인물 보호).
  // 10/28: 장면별로도 켠다(zoomOn) — 첫 화면 미리 매기기에서 '주인공이 작다'면 같은 사진을 가운데로 당긴다(make-shorts 5b).
  // 12/10: 영역이 사진보다 넓어졌다(약 1080×600) — 좁은 쪽 대신 높이를 잘라 폭을 채운다. 어느 쪽이든 70% 이상은 남기고,
  //   위아래를 자를 땐 위쪽을 더 남긴다(얼굴은 대개 위에 있다).
  const R = (W / MH).toFixed(4);
  const zoom = zoomOn ? `crop='max(iw*0.7\\,min(iw\\,ih*${R}))':'max(ih*0.7\\,min(ih\\,iw/${R}))':'(iw-ow)/2':'(ih-oh)*0.35',` : '';
  const tc = tight ? `crop=iw*${tight.f}:ih*${tight.f}:(iw-ow)/2:(ih-oh)*${tight.y},` : '';
  const M = `mrg${tag}`, M2 = `mrg2${tag}`;
  return [
    // 소재가 잘리지 않게 영역 안에 넣고, 남는 자리는 검정으로 채워 가운데 정렬한다.
    `[${inLabel}]${trim}${tc}${zoom}scale=${W}:${MH}:force_original_aspect_ratio=decrease,pad=${W}:${MH}:(ow-iw)/2:(oh-ih)/2:black[${M}]`,
    // 소재 영역을 화면의 제자리에 앉힌다. 위아래는 오버레이의 검은 띠가 덮는다.
    // 12/05: motion:'open' = 첫 장면 컷용 빠른 밀기(3초에 15% — 0초부터 눈에 보이게). 'openpush' = 같고 3초 뒤 6초에 10% 더(push 갈래).
    //   true = 예전 느린 밀기(4초에 12%).
    // 12/19: motion:{beat:{from,len}} = 마디 밀기 — from 초부터 len 초마다 1.0 에서 다시 시작해 8% 다가간다(lib/shorts-beats.test).
    ...(motion ? [(() => { const e = motion?.beat ? `1+0.08*mod(max(t-${(+motion.beat.from).toFixed(3)}\\,0)\\,${(+motion.beat.len).toFixed(3)})/${(+motion.beat.len).toFixed(3)}`
        : motion === 'open' ? '1+0.15*min(t/3\\,1)'
        : motion === 'openpush' ? '1+0.15*min(t/3\\,1)+0.10*min(max(t-3\\,0)/6\\,1)'   // push 갈래: 3초 뒤에도 천천히 더
        : '1+0.12*min(t/4\\,1)';
      // 12/23 crop 은 처음 크기로 자리를 잡아 다가갈수록 그림이 오른쪽 아래로 흘렀다(최대 108px) — 프레임마다 가운데에 얹는다(photo-zoom.test).
      return `[${M}]split[${M}b][${M}s];[${M}s]scale=w='trunc(${W}*(${e})/2)*2':h='trunc(${MH}*(${e})/2)*2':eval=frame[${M}z];[${M}b][${M}z]overlay=x='(W-w)/2':y='(H-h)/2':eval=frame:shortest=1[${M2}]`; })()] : []),
    `[${motion ? M2 : M}]pad=${W}:${g.H}:0:${g.media.top}:black,fps=${g.FPS},setsar=1[${outLabel}]`,
  ].join(';');
}


/**
 * 이어붙일 조각들이 공유해야 하는 소리 규격. (2026-09-14 신설)
 *
 * 왜 상수로 묶나: 본편 조각은 TTS 가 준 표본율을 그대로 따라갔고, 고정 홍보 클립은 24kHz 로
 *   박혀 있었다. TTS 를 Qwen(24kHz) → Melo(44.1kHz) 로 바꾸자 둘이 어긋났고,
 *   `concat -c copy` 가 **오류 없이** 깨진 소리를 만들었다(exit 0, Duration 도 맞게 나온다).
 *   그 뒤 배경음 단계의 `-shortest` 가 소리가 끊긴 지점에서 영상을 잘라 —
 *   **홍보 클립이 통째로 사라졌다.** 로그에는 "끝에 붙인다" 가 찍힌 채로.
 *
 *   엔진이 또 바뀔 수 있다. 그때마다 같은 일이 나지 않게 규격을 한 군데서 정한다.
 */
export const AUDIO_SPEC = { rate: 44100, channels: 1, bitrate: '160k' };

/**
 * ffmpeg 인자로. 모든 조각이 이걸 쓰면 concat -c copy 가 안전하다.
 *
 * 2026-09-17: 바깥에 넘기는 파일만 규격을 바꿀 수 있게 rate 를 받는다.
 *   일본 채널(맥미니 사무실2)의 본편이 48kHz 라, 그쪽에 줄 광고는 48kHz 로 뽑는다.
 *   **우리 쇼츠에 붙는 조각은 기본값을 그대로 써야 한다** — 기본값이 한 군데라서 안전한 것이다.
 */
export function audioArgs({ rate = AUDIO_SPEC.rate } = {}) {
  return ['-c:a', 'aac', '-b:a', AUDIO_SPEC.bitrate, '-ac', String(AUDIO_SPEC.channels), '-ar', String(rate)];
}
