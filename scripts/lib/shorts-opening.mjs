/**
 * shorts-opening.mjs — 첫 장면 0~3초를 세 컷으로. 12/05 부터 0초가 숫자 카드(없으면 당긴 컷)·모든 컷이 움직인다. 근거는 shorts-opening.test.mjs 머리말.
 */
import { mediaFilter, SHORTS, SAFE, FIT_JS } from './shorts-layout.mjs';

// 핵심 숫자로 칠 단위. 날짜·차수·나이·시각(일·차·세·년·월·시)은 넣지 않는다 — 기사 뼈대이지 핵심이 아니다.
const UNIT = '(?:억달러|만달러|조원|억원|만원|천원|달러|원|%|퍼센트|조|억|만|배|선|명|건|대|톤|개국|개)';
const NUM_RE = new RegExp(`(\\d[\\d,.]*)\\s*(${UNIT})(?![가-힣A-Za-z])`, 'g');
const WORD_SPLIT = /[\s…·,'"‘’“”()\[\]]+/;

/** 헤드라인(원문)에서 핵심 숫자 하나 — {value, label}. 없으면 null. label = 숫자 앞 낱말 둘까지. */
export function keyNumber(headlines) {
  for (const h of headlines ?? []) {
    const text = String(h ?? '');
    for (const m of text.matchAll(NUM_RE)) {
      if (text[m.index - 1] === '제') continue;   // '제32차' 같은 차례 수
      const before = text.slice(0, m.index).split(WORD_SPLIT).filter(Boolean);
      // 조사가 붙은 낱말(…에·…서·…가 등)은 이름표에서 뺀다 — "AI 특수에 ICT 수출" → "ICT 수출"
      const words = [];
      for (let i = before.length - 1; i >= 0 && words.length < 2; i--) {
        // 조사로 끝나는 낱말에서 멈춘다. '이·가' 는 뺐다 — '국가'·'물가' 처럼 낱말 끝이 같은 게 많다.
        if (/(에|에서|서|은|는|을|를|의|도|로|으로|와|과)$/.test(before[i])) break;
        words.unshift(before[i]);
      }
      return { value: `${m[1]}${m[2]}`, label: words.join(' ') };
    }
  }
  return null;
}

/** 0~3초 컷 계획. 장면이 3초보다 짧으면 비율로 줄인다. 2.7초부터 원래 사진(base).
 *  2026-12-05 사장님 "영상들이 첫 3초에 임팩트를 줘야되": 0초 화면이 가장 세야 한다 — 숫자가 있으면 숫자 카드,
 *  없으면 바짝 당긴 컷으로 연다(11/18 판은 0~1초가 넓은 사진). 컷은 0.9·1.8·2.7초 — 3초 안에 세 번. */
export function openingCuts({ dur, hasCard }) {
  const k = Math.min(1, (Number(dur) || 0) / 3.1);   // 2.7초 + 꼬리 0.4초가 없으면 줄인다
  const r = (x) => Math.round(x * k * 100) / 100;
  const seq = hasCard ? ['card', 'tight', 'tight2'] : ['tight', 'base', 'tight2'];
  return [
    { from: 0, to: r(0.9), kind: seq[0] },
    { from: r(0.9), to: r(1.8), kind: seq[1] },
    { from: r(1.8), to: r(2.7), kind: seq[2] },
    { from: r(2.7), to: Number(dur) || r(2.7), kind: 'base' },
  ];
}

const T1 = { f: 0.62, y: 0.35 };   // 가운데 약간 위 — 뉴스 사진 인물이 대개 여기
const T2 = { f: 0.75, y: 0 };      // 위쪽을 넓게 — 다른 높이로
/** ffmpeg filter_complex 조각. cardInput 은 카드 PNG 의 입력 번호(없으면 카드 칸을 건너뛴다).
 *  12/05: 세 줄기(원래·당긴·다른 높이) 모두 0초부터 빠르게 민다(motion:'open') — still 갈래도 첫 장면은 움직이며 연다.
 *  motion(push 갈래)이면 원래 사진 줄기만 3초 뒤에도 천천히 더 다가간다 — still·push 차이를 남긴다(구성 다양화). */
export function openingFilter(inLabel, outLabel, { cuts, cardInput = null, motion = false, zoom }) {
  const z = zoom === undefined ? {} : { zoom };   // 장면별 zoom(make-shorts 5b) — 안 주면 mediaFilter 기본(LAYOUT)
  const en = (c) => `enable='between(t,${c.from.toFixed(2)},${c.to.toFixed(2)})'`;
  const parts = [
    `[${inLabel}]split=3[opa][opb][opc]`,
    mediaFilter('opa', 'opbase', { motion: motion ? 'openpush' : 'open', tag: 'a', ...z }),   // push 갈래는 원래 사진이 3초 뒤에도 다가간다
    mediaFilter('opb', 'opt1', { motion: 'open', tight: T1, tag: 'b', ...z }),
    mediaFilter('opc', 'opt2', { motion: 'open', tight: T2, tag: 'c', ...z }),
  ];
  let cur = 'opbase', n = 0;
  const lay = (src, c) => { const nx = `op${++n}`; parts.push(`[${cur}][${src}]overlay=0:0:${en(c)}[${nx}]`); cur = nx; };
  for (const c of cuts) {
    if (c.kind === 'tight') lay('opt1', c);
    else if (c.kind === 'tight2') lay('opt2', c);
    else if (c.kind === 'card' && cardInput != null) lay(`${cardInput}:v`, c);
  }
  parts.push(`[${cur}]null[${outLabel}]`);
  return parts.join(';');
}

const escHtml = (t) => String(t ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
/** 2~3초 컷의 핵심 숫자 카드 — 사진 칸 가운데 어두운 판에 이름표(흰)·숫자(노랑). 바탕은 투명이라 사진 위에 얹힌다. */
export function numberCardHtml({ value, label }) {
  const g = SHORTS;
  const h = Math.round(g.media.height * 0.62);
  const top = g.media.top + Math.round((g.media.height - h) / 2);
  return `<!doctype html><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:${g.W}px;height:${g.H}px;background:transparent}
body{font-family:-apple-system,'Apple SD Gothic Neo',Helvetica,sans-serif;position:relative;overflow:hidden}
.card{position:absolute;left:${SAFE.left}px;right:${g.W - SAFE.right}px;top:${top}px;height:${h}px;background:rgba(0,0,0,.78);border-radius:28px;
  display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:0 30px}
.fit{max-width:100%;white-space:pre}
.fit.wrap{white-space:pre-line;word-break:keep-all;overflow-wrap:normal}
.lb{font-size:64px;font-weight:800;color:#fff;letter-spacing:-.01em;line-height:1.2}
.v{font-size:150px;font-weight:900;color:#ffd400;letter-spacing:-.03em;line-height:1.05;margin-top:12px}
</style><div class="card">${label ? `<div class="lb fit wrap" data-lines="2">${escHtml(label)}</div>` : ''}<div class="v fit">${escHtml(value)}</div></div>${FIT_JS}`;
}

/** 마디 계획(12/19): from~dur 를 maxSec 이하 같은 길이 마디로. 구도는 원래 → 당긴 → 원래 → 다른 높이 를 돈다(이웃 마디는 늘 다르다). */
export const BEAT_MAX_SEC = 2;
export function beatCuts({ from = 0, dur, maxSec = BEAT_MAX_SEC }) {
  const span = (Number(dur) || 0) - from;
  if (span <= 0) return { len: 0, cuts: [] };
  const n = Math.max(1, Math.ceil(span / maxSec - 1e-9)); const len = span / n;
  const seq = ['base', 'tight', 'base', 'tight2'];
  const r = (x) => Math.round(x * 1000) / 1000;
  return { len, cuts: Array.from({ length: n }, (_, k) => ({ from: r(from + k * len), to: r(k === n - 1 ? dur : from + (k + 1) * len), kind: seq[k % 4] })) };
}

/** 마디 필터 — 쓰는 구도만 나눠(split) 마디마다 밀기, 당긴 구도는 그 마디에만 얹는다. */
function beatFilter(inLabel, outLabel, { from = 0, dur, zoom, tag = 'q' }) {
  const z = zoom === undefined ? {} : { zoom };
  const { len, cuts } = beatCuts({ from, dur });
  if (!cuts.length) return mediaFilter(inLabel, outLabel, { motion: false, tag, ...z });
  const m = { beat: { from, len } };
  const kinds = ['base', ...['tight', 'tight2'].filter((k) => cuts.some((c) => c.kind === k))];
  const lab = (k) => `${tag}${k}`;
  const parts = [kinds.length > 1 ? `[${inLabel}]split=${kinds.length}${kinds.map((k) => `[${lab(k)}i]`).join('')}` : `[${inLabel}]null[${lab('base')}i]`];
  for (const k of kinds) parts.push(mediaFilter(`${lab(k)}i`, lab(k), { motion: m, tag: lab(k), ...(k === 'tight' ? { tight: T1 } : k === 'tight2' ? { tight: T2 } : {}), ...z }));
  let cur = lab('base');
  for (const k of kinds.slice(1)) {   // 한 구도의 마디들을 한 번에 얹는다 — 필터 출력은 한 번만 쓸 수 있다
    const on = cuts.filter((c) => c.kind === k).map((c) => `between(t,${c.from.toFixed(3)},${c.to.toFixed(3)})`).join('+');
    const nx = `${tag}o${k}`;
    parts.push(`[${cur}][${lab(k)}]overlay=0:0:enable='${on}'[${nx}]`); cur = nx;
  }
  parts.push(`[${cur}]null[${outLabel}]`);
  return parts.join(';');
}

/**
 * 장면 사진 필터 한 곳(12/19). make-shorts·make-evergreen-short 가 장면마다 이것만 부른다.
 *   opening: 첫 장면(0~2.7초 컷) · still: 정지 사진인가(영상 클립·아웃트로 그림은 false) · dur: 장면 길이.
 *   정지 사진은 2초 이하 마디로 구도를 바꾸며 민다(12/19 사장님 지시 4, lib/shorts-beats.test) — 첫 장면은 2.7초 컷 뒤부터.
 */
export function sceneMediaFilter(inLabel, outLabel, { opening = false, still = true, dur, hasCard = false, cardInput = null, motion = false, zoom } = {}) {
  const z = zoom === undefined ? {} : { zoom };
  if (!opening) return still ? beatFilter(inLabel, outLabel, { from: 0, dur, ...z }) : mediaFilter(inLabel, outLabel, { motion: false, ...z });
  const cuts = openingCuts({ dur, hasCard });
  const open = (i, o) => openingFilter(i, o, { cuts, cardInput, motion: motion && still, ...z });
  if (!still) return open(inLabel, outLabel);
  const F = cuts.at(-1).from;
  if (!(dur - F > 0.05)) return open(inLabel, outLabel);
  return [`[${inLabel}]split=2[scA][scB]`, beatFilter('scA', 'scbeat', { from: F, dur, ...z }), open('scB', 'scopen'),
    `[scbeat][scopen]overlay=0:0:enable='lt(t,${F.toFixed(3)})'[${outLabel}]`].join(';');
}
