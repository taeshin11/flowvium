/**
 * data-short.mjs — 우리 숫자로 만드는 쇼츠의 이야기(순수 함수). 규칙은 data-short.test.mjs 머리말, 그래프는 lib/data-chart.
 *   scene.chart(T, D) = 문장 시작 시각과 장면 길이를 받아 그래프 HTML 을 낸다 — 말하는 문장에 맞춰 움직인다.
 */
import { walkHtml, reachHtml, barsHtml, COLORS } from './data-chart.mjs';
const { RED, BLUE, YEL } = COLORS;
const EOK = 1e8;
/** 원 → "8,618억" · "1조 2,500억" (부호 없음) */
export function eok(won) {
  const v = Math.round(Math.abs(won) / EOK); const jo = Math.floor(v / 10000), r = v % 10000;
  return jo ? `${jo}조${r ? ` ${r.toLocaleString('en-US')}억` : ''}` : `${v.toLocaleString('en-US')}억`;
}
const md = (iso) => `${Number(iso.slice(5, 7))}월 ${Number(iso.slice(8, 10))}일`;
const pct = (x, d = 1) => `${Math.abs(x).toFixed(d)}%`;
// 받침 있으면 a, 없으면 b
const josa = (w, a, b) => { const c = w.charCodeAt(w.length - 1); return `${w}${c >= 0xac00 && (c - 0xac00) % 28 ? a : b}`; };
/** 숫자 + 로/으로 — 끝자리 읽는 소리로(삼·육·영(십·백)은 으로, ㄹ 받침 일·칠·팔과 받침 없는 이·사·오·구는 로). */
export const numRo = (t) => `${t}${/[036]$/.test(t) ? '으로' : '로'}`;

const N = (x) => Math.floor(x).toLocaleString('en-US');
const span = (T, k, D, f = 0.8) => { const a = T[k] ?? D * 0.5, b = T[k + 1] ?? D; return [a, a + Math.max(0.6, (b - a) * f)]; };   // k 번째 문장 동안

/**
 * 외국인이 판 날 — 거의 다 개인이 받았다. flow = /api/korea-flow, names = 종목코드→한글, prev = 종목코드→전날 종가.
 * 외국인 순매도가 두 종목에 절반 넘게 몰렸고 그 80% 이상을 개인이 샀을 때만. 아니면 null.
 */
export function flowStory(flow, { names, prev }) {
  const two = (flow.topForeignSell ?? []).slice(0, 2);
  if (!(flow.foreignNet < 0) || flow.totalTickers !== 20 || two.length < 2) return null;
  if (!two.every((t) => t.foreignerNetBuy < 0 && t.individualNetBuy > 0 && names[t.ticker] && prev[t.ticker] > 0)) return null;
  // 시청자는 화면의 숫자끼리 빼고 더한다 — 억 단위로 반올림한 뒤에 셈한다(12/23).
  const E8 = (w) => Math.sign(w) * Math.round(Math.abs(w) / EOK);
  const sum = (k) => two.reduce((a, t) => a + E8(t[k]), 0);
  const sold = sum('foreignerNetBuy'), got = sum('individualNetBuy'), inst = sum('institutionNetBuy'), all = E8(flow.foreignNet);
  const took = Math.round(got / -sold * 100), share = Math.round(sold / all * 100); if (share < 50 || took < 80 || took > 100) return null;
  const [a, b] = two.map((t) => ({ ...t, n: names[t.ticker], ch: (t.closePrice / prev[t.ticker] - 1) * 100 }));
  const day = Number(flow.tradingDay.slice(8, 10)); const src = `${md(flow.tradingDay)} · 순매수 수량×종가 · 대형주 20종목 · Flowvium`;
  const move = (t) => `${josa(t.n, '은', '는')} ${pct(t.ch)} ${t.ch < 0 ? '내렸' : '올랐'}`;
  const won = (label, v, color, at) => ({ label, value: Math.abs(v), text: [v < 0 ? '-' : '+', '억'], color, at }); const W = (v) => eok(v * EOK);
  return {
    id: `flow-${flow.tradingDay}`, title: `외국인이 판 ${a.n}, 누가 받았을까?`,
    note: '그래프는 공개된 투자자별 순매수 수량에 종가를 곱해 계산했습니다. 대형주 스무 종목 기준이며 시장 전체 수치가 아닙니다. 특정 종목의 매수·매도를 권하는 내용이 아닙니다.',
    scenes: [
      { hook: '외국인이 던졌다', hookType: '호기심 갭', say: `외국인이 던진 주식, 누가 받았을까요? ${day}일 대형주 20종목에서 외국인이 약 ${W(all)} 원을 순매도했습니다.`,
        chart: (T, D) => barsHtml({ rows: [won('대형주 20종목', all, BLUE, [0, 1.0])], flash: { from: 1.1, to: 2.2, big: `-${W(all)}`, sub: '누가 받았을까?' }, note: { at: T[1] ?? 2.5, text: '외국인 순매도' }, src }) },
      { hook: `두 종목에 ${share}%`, say: `그중 약 ${W(sold)} 원이 ${josa(a.n, '과', '와')} ${b.n}입니다. ${move(a)}고, ${move(b)}습니다.`,
        chart: (T, D) => barsHtml({ rows: [won(a.n, E8(a.foreignerNetBuy), BLUE, [0.1, (T[1] ?? D) * 0.5]), won(b.n, E8(b.foreignerNetBuy), BLUE, [(T[1] ?? D) * 0.5, T[1] ?? D])], note: { at: T[1] ?? D * 0.5, text: `${pct(a.ch)} · ${pct(b.ch)} ${a.ch < 0 && b.ch < 0 ? '하락' : '변동'}` }, src }) },
      { hook: '기관이 받았을까', say: `기관이 받았을까요? 아닙니다. 두 종목을 합치면 기관은 약 ${W(inst)} 원 ${inst > 0 ? '사는 데 그쳤습니다' : '팔았습니다'}.`,
        chart: (T, D) => barsHtml({ rows: [won('외국인', sold, BLUE, [0, 0.8]), won('기관', inst, inst < 0 ? BLUE : RED, span(T, 2, D, 0.6))], src }) },
      { hook: `${took}%를 개인이`, twist: true, endingType: '카타르시스', say: `받은 건 개인이었습니다. 외국인이 판 두 종목의 ${took}%, 약 ${W(got)} 원어치를 개인이 샀습니다.`,
        chart: (T, D) => barsHtml({ rows: [won('외국인', sold, BLUE, [0, 0.7]), won('개인', got, RED, [0.7, (T[1] ?? D * 0.4) + (D - (T[1] ?? D * 0.4)) * 0.55])], note: { at: (T[1] ?? D * 0.4) + (D - (T[1] ?? D * 0.4)) * 0.6, text: `개인이 ${took}% 받았다` }, src }) },
    ],
    sums: [
      { what: '두 종목 합', calc: E8(a.foreignerNetBuy) + E8(b.foreignerNetBuy), n: sold, shown: W(sold), screen: 2 }, { what: '두 종목 비중', calc: Math.round(sold / all * 100), n: share, shown: `${share}%`, where: 'hook' },
      { what: '기관 합', calc: E8(a.institutionNetBuy) + E8(b.institutionNetBuy), n: inst, shown: W(inst), screen: 2 }, { what: '개인 합', calc: E8(a.individualNetBuy) + E8(b.individualNetBuy), n: got, shown: W(got), screen: 3 },
      { what: '개인 비율', calc: Math.round(got / -sold * 100), n: took, shown: `${took}%`, screen: 3 },
    ],
  };
}

/** 고점에서 D% 빠진 지수 — D% 올라서는 제자리가 아니다. closes = [[날짜, 종가]…] 오래된 것부터. 15% 넘게 빠졌고 저점이 오늘이 아닐 때만. */
export function drawdownStory(closes, { name = '코스피' } = {}) {
  const v = closes.map((c) => c[1]); const last = v.length - 1; const iHi = v.indexOf(Math.max(...v));
  const down = (v[last] / v[iHi] - 1) * 100; if (!(down < -15) || last - iHi < 5) return null;
  const after = v.slice(iHi); const iLo = iHi + after.indexOf(Math.min(...after)); if (iLo === last) return null;
  // 시청자는 화면의 숫자끼리 빼고 나눈다 — 보이는 정수로만 셈한다(12/23: 9,114−7,397 은 1,717 인데 1,716 이라고 했다).
  const H = Math.floor(v[iHi]), C = Math.floor(v[last]), L0 = Math.floor(v[iLo]);
  const D0 = Math.round((1 - C / H) * 100), U = Math.round((H / C - 1) * 100), O = Math.round((C / L0 - 1) * 100);
  const same = Math.floor(C * (100 + D0) / 100 + 1e-9), short = H - same;
  const w = v.slice(iHi), hi = v[iHi]; const lo = iLo - iHi, end = last - iHi;
  const src = `${name} 종가 · ${closes[iHi][0].replaceAll('-', '.')}~${closes[last][0].replaceAll('-', '.')} · Flowvium`;
  return {
    id: `drawdown-${closes[last][0]}`, title: `${D0}% 빠진 ${name}, ${D0}% 오르면 제자리일까?`,
    note: '그래프는 공개된 지수 종가로 직접 그렸습니다. 특정 상품의 매수·매도를 권하는 내용이 아닙니다.',
    scenes: [
      { hook: `${name} ${D0}% 하락`, hookType: '인지충돌', say: `${name}가 고점에서 ${D0}% 빠졌습니다. 그럼 ${D0}% 오르면 제자리일까요?`,
        chart: (T, D) => walkHtml({ vals: w, base: hi, counter: 'pct', stops: [{ i: 0, at: 0, label: N(hi), color: YEL }, { i: end, at: 1.15 }], flash: { from: 1.25, to: 2.3, big: `-${D0}%`, sub: `${name} 고점 대비` }, ask: { at: T[1] ?? D * 0.5, text: `+${D0}%면<br>제자리?` }, src }) },
      { hook: `${N(hi)}에서 ${N(v[last])}`, say: `${md(closes[iHi][0])} ${N(hi)}이던 지수는 ${md(closes[iLo][0])} ${N(v[iLo])}까지 떨어졌습니다. 거기서 ${O}% 올라, ${md(closes[last][0])} ${numRo(N(v[last]))} 마쳤습니다.`,
        chart: (T, D) => walkHtml({ vals: w, stops: [{ i: 0, at: 0, label: N(hi), color: YEL }, { i: lo, at: Math.max(1, (T[1] ?? D * 0.6) - 0.3), label: N(v[iLo]), color: BLUE, below: true }, { i: end, at: D - 0.7, label: `+${O}%`, color: RED }], src }) },
      { hook: `${D0}% 오르면?`, say: `여기서 ${D0}% 오르면 ${N(same)}입니다. 고점까지 아직 ${N(short)}포인트가 모자랍니다.`,
        chart: (T, D) => reachHtml({ from: C, to: same, goal: H, pctText: `${D0}`, gapText: `아직 ${N(short)} 모자람`, at: { grow: [0.2, Math.max(1.2, (T[1] ?? D * 0.5) - 0.2)], gap: T[1] ?? D * 0.5 }, src }) },
      { hook: `답은 ${U}%`, twist: true, endingType: '카타르시스', say: `제자리로 가려면 ${U}%가 올라야 합니다. 줄어든 자리에서 다시 시작하기 때문입니다.`,
        chart: (T, D) => barsHtml({ rows: [{ label: '내린 폭', value: D0, text: ['-', '%'], color: BLUE, at: [0, 0.6] }, { label: '올라야 할 폭', value: U, text: ['+', '%'], color: RED, at: [0.6, (T[1] ?? D * 0.5) + (D - (T[1] ?? D * 0.5)) * 0.45] }], note: { at: (T[1] ?? D * 0.5) + (D - (T[1] ?? D * 0.5)) * 0.5, text: `-${D0}% 뒤엔 +${U}%` }, src }) },
    ],
    sums: [
      { what: '내린 폭', calc: Math.round((1 - C / H) * 100), n: D0, shown: `${D0}%`, screen: 3 }, { what: '저점에서 오른 폭', calc: Math.round((C / L0 - 1) * 100), n: O, shown: `${O}%`, screen: 1 },
      { what: '같은 폭 오르면', calc: Math.floor(C * (100 + D0) / 100 + 1e-9), n: same, shown: N(same), screen: 2 }, { what: '모자란 만큼', calc: H - same, n: short, shown: N(short), screen: 2 },
      { what: '되돌릴 폭', calc: Math.round((H / C - 1) * 100), n: U, shown: `${U}%`, screen: 3 },
    ],
  };
}

/** 셈 검사 — 보이는 숫자끼리 맞고, 그 숫자가 실제로 말(또는 훅)에 들어 있어야 한다. 어긋나면 던진다(만들지 않는다). */
export function assertSums(story) {
  const say = story.scenes.map((s) => s.say).join(' '), hook = story.scenes.map((s) => s.hook).join(' ');
  for (const c of story.sums ?? []) {
    if (c.calc !== c.n) throw new Error(`셈이 안 맞는다: ${c.what} ${c.calc} ≠ ${c.n}`);
    const re = new RegExp(`(^|[^\\d,.])${c.shown.replace(/[.%]/g, '\\$&')}`);
    if (!re.test(c.where === 'hook' ? hook : say)) throw new Error(`${c.what} ${c.shown} 이 대본에 없다`);
  }
  return story;
}

/** 종류별 이야기. input 은 make-data-short 가 다른 출처와 맞춰 본 숫자. */
export function buildStory(kind, input) {
  const st = kind === 'flow' ? flowStory(input.flow, input) : kind === 'drawdown' ? drawdownStory(input.closes, input) : undefined;
  if (st !== undefined) return st && assertSums(st);
  throw new Error(`모르는 종류 ${kind}`);
}
