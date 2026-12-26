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

const part = (T, k, D, f) => { const a = T[k] ?? D * 0.4, b = T[k + 1] ?? D; return a + (b - a) * f; };   // k 번째 문장의 f 지점 — 숫자는 말하기 전에 다 올라와 있어야 한다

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
    id: `flow-${flow.tradingDay}`, title: `외국인이 판 ${a.n}, 누가 받았을까?`, names: [a.n, b.n],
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

/** 정규장 종가 — 다음과 야후가 같은 값일 때만. 네이버 종목 '종가' 는 시간외 거래가 섞여 오른 날이 내린 날로 바뀐다(12/24 SK하이닉스). */
export function officialCloses(daum, yahoo, day) {
  const r = daum.find((x) => String(x.date).slice(0, 10) === day); if (!r) return null;
  const before = [...yahoo.keys()].filter((d) => d < day && yahoo.get(d) != null).sort().at(-1);
  return r.tradePrice === yahoo.get(day) && r.prevClosingPrice === yahoo.get(before) ? { close: r.tradePrice, prev: r.prevClosingPrice } : null;
}

/** 외국인도 개인도 판 날 — 기관이 거의 다 받았다. 입력은 flowStory 와 같다. 두 종목 모두 둘이 팔고, 기관이 산 돈이 판 돈의 95~105% 일 때만. */
export function bothSoldStory(flow, { names, prev }) {
  const two = (flow.topForeignSell ?? []).slice(0, 2); if (flow.totalTickers !== 20 || two.length < 2) return null;
  if (!two.every((t) => t.foreignerNetBuy < 0 && t.individualNetBuy < 0 && t.institutionNetBuy > 0 && names[t.ticker] && prev[t.ticker] > 0)) return null;
  const E8 = (w) => Math.round(Math.abs(w) / EOK), sum = (k) => two.reduce((x, t) => x + E8(t[k]), 0);
  const F = sum('foreignerNetBuy'), P = sum('individualNetBuy'), G = sum('institutionNetBuy'), sold = F + P; if (Math.abs(G / sold - 1) > 0.05) return null;
  const [a, b] = two.map((t) => ({ n: names[t.ticker], sold: E8(t.foreignerNetBuy) + E8(t.individualNetBuy), ch: Number(((t.closePrice / prev[t.ticker] - 1) * 100).toFixed(1)) })).sort((x, y) => y.sold - x.sold);
  const W = (v) => eok(v * EOK), day = Number(flow.tradingDay.slice(8, 10)), src = `${md(flow.tradingDay)} · 순매수 수량×종가 · Flowvium`;
  const row = (label, v, sign, color, at) => ({ label, value: v, eok: true, text: [sign, ''], color, at });
  const [hi, lo] = P >= F ? [['개인', P], ['외국인', F]] : [['외국인', F], ['개인', P]];
  const mv = (t, end) => `${josa(t.n, '은', '는')} ${t.ch === 0 ? (end ? '그대로였습니다' : '그대로였고') : `${pct(t.ch)} ${t.ch > 0 ? '올랐' : '내렸'}${end ? '습니다' : '고'}`}`;
  const chRow = (t, at) => ({ label: t.n, value: Math.abs(t.ch), dp: 1, text: [t.ch < 0 ? '-' : t.ch > 0 ? '+' : '', '%'], color: t.ch < 0 ? BLUE : RED, at }); const up = a.ch > 0 && b.ch > 0;
  return {
    id: `flow-${flow.tradingDay}`, title: `외국인도 개인도 판 ${a.n}, 누가 샀을까?`, names: [a.n, b.n],
    note: '금액은 공개된 투자자별 순매수 수량에 종가를 곱해 계산했습니다. 특정 종목의 매수·매도를 권하는 내용이 아닙니다.',
    scenes: [
      { hook: '둘 다 팔았다', hookType: '호기심 갭', say: `외국인도 개인도 팔았습니다. 누가 샀을까요? ${day}일 ${josa(a.n, '과', '와')} ${b.n}에서 둘이 순매도한 돈은 약 ${W(sold)} 원입니다.`,
        chart: (T, D) => barsHtml({ rows: [row('외국인+개인', sold, '-', BLUE, [0, 1.0])], flash: { from: 1.1, to: 2.2, big: `-${W(sold)}`, sub: '누가 샀을까?' }, note: { at: T[2] ?? D * 0.4, text: '두 종목 순매도' }, src }) },
      { hook: `${hi[0]}이 더 팔았다`, say: `더 많이 판 쪽은 ${hi[0]}입니다. ${hi[0]}이 약 ${W(hi[1])} 원, ${lo[0]}이 약 ${W(lo[1])} 원입니다.`,
        chart: (T, D) => barsHtml({ rows: [row(hi[0], hi[1], '-', BLUE, [0.1, part(T, 1, D, 0.2)]), row(lo[0], lo[1], '-', BLUE, [part(T, 1, D, 0.4), part(T, 1, D, 0.65)])], src }) },
      { hook: up ? '그런데 올랐다' : '주가는 어땠을까', say: `${up ? '그런데 주가는 올랐습니다' : '그럼 주가는 어땠을까요'}${up ? '.' : '?'} ${mv(a)}, ${mv(b, true)}.`,
        chart: (T, D) => barsHtml({ rows: [chRow(a, [0.1, (T[1] ?? D * 0.4) + 0.8]), chRow(b, [part(T, 1, D, 0.45), part(T, 1, D, 0.7)])], src: `${md(flow.tradingDay)} 정규장 종가 · 전날보다 · Flowvium` }) },
      { hook: '기관이 샀다', twist: true, endingType: '카타르시스', say: `산 쪽은 기관이었습니다. 기관이 두 종목을 약 ${W(G)} 원 순매수했습니다. 둘이 판 돈과 거의 같습니다.`,
        chart: (T, D) => barsHtml({ rows: [row('외국인+개인', sold, '-', BLUE, [0, 0.8]), row('기관', G, '+', RED, [0.8, part(T, 1, D, 0.4)])], note: { at: T[2] ?? D * 0.7, text: '판 만큼 기관이 샀다' }, src }) },
    ],
    sums: [
      { what: '둘이 판 합', calc: a.sold + b.sold, n: F + P, shown: W(sold), screen: 0 }, { what: '더 판 쪽', calc: sold - lo[1], n: hi[1], shown: W(hi[1]), screen: 1 },
      { what: '덜 판 쪽', calc: sold - hi[1], n: lo[1], shown: W(lo[1]), screen: 1 }, { what: '기관 합', calc: two.reduce((x, t) => x + E8(t.institutionNetBuy), 0), n: G, shown: W(G), screen: 3 },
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

/** 올해 오른 폭은 며칠에 몰렸나 — 가장 많이 오른 3일을 빼면 내린 해가 된다. closes = 지난해 마지막 거래일 종가부터 하루도 빠짐없이.
 *  반대쪽(가장 많이 내린 3일을 뺀 값)도 함께 말한다. 오른 3일 중 하나가 가장 많이 내린 날의 바로 다음 거래일일 때만. */
export function bestDaysStory(closes, { name = '코스피' } = {}) {
  const last = closes.at(-1), y = last[0].slice(0, 4); if (closes[0][0].slice(0, 4) !== String(y - 1) || closes[1]?.[0].slice(0, 4) !== y || closes.length < 100) return null;
  const v = closes.map((c) => c[1]), r1 = (x) => Math.round(x * 10) / 10;
  const days = closes.slice(1).map(([d], i) => ({ d, i, ch: r1((v[i + 1] / v[i] - 1) * 100), m: v[i + 1] / v[i] })); const by = [...days].sort((a, b) => b.m - a.m); const up = by.slice(0, 3), dn = by.slice(-3).reverse();
  const tot = v.at(-1) / v[0], cut = (set) => Math.round((set.reduce((a, x) => a / x.m, tot) - 1) * 100), shownCut = (set) => Math.round(((1 + A / 100) / set.reduce((a, x) => a * (1 + x.ch / 100), 1) - 1) * 100);
  const A = Math.round((tot - 1) * 100), X = cut(up), Y = cut(dn); if (!(A >= 5) || !(X <= -3) || dn[0].ch >= 0) return null;
  const next = up.find((x) => x.i === dn[0].i + 1); if (!next) return null;
  if (Math.abs(shownCut(up) - X) > 1 || Math.abs(shownCut(dn) - Y) > 1) return null;   // 시청자가 화면 숫자로 셈해도 반올림 안에서 맞아야 한다
  const p = (x) => pct(x.ch), src = `${name} 종가 · ${closes[0][0].replaceAll('-', '.')}~${last[0].replaceAll('-', '.')} · Flowvium`;
  const row = (label, n, color, at, dp = 0) => ({ label, value: Math.abs(n), dp, text: [n < 0 ? '-' : '+', '%'], color, at });
  return {
    id: `bestdays-${last[0]}`, title: `올해 ${A}% 오른 ${name}, 딱 3일 빼면?`,
    note: '하루 등락률은 공개된 지수 종가로 직접 계산했습니다. 3일을 뺀 값은 그 3일의 등락만 없었다고 보고 셈한 것입니다. 특정 상품의 매수·매도를 권하는 내용이 아닙니다.',
    scenes: [
      { hook: '딱 3일만 빼면?', hookType: '호기심 갭', say: `올해 ${name}가 ${md(last[0])}까지 ${A}% 올랐습니다. 그런데 가장 많이 오른 3일을 빼면 어떻게 될까요?`,
        chart: (T, D) => walkHtml({ vals: v, stops: [{ i: 0, at: 0, label: '', color: YEL }, { i: v.length - 1, at: D - 0.6 }], flash: { from: 1.1, to: 2.2, big: `+${A}%`, sub: `올해 ${name}` }, ask: { at: T[1] ?? D * 0.5, text: '3일 빼면?' }, src }) },
      { hook: '가장 많이 오른 3일', say: `그동안 거래일은 ${days.length}일입니다. 그중 ${md(up[0].d)}에 ${p(up[0])}, ${md(up[1].d)}에 ${p(up[1])}, ${md(up[2].d)}에 ${p(up[2])} 올랐습니다.`,
        chart: (T, D) => barsHtml({ rows: up.map((x, k) => row(md(x.d), x.ch, RED, k ? [part(T, 1, D, 0.3 * k), part(T, 1, D, 0.3 * k + 0.22)] : [0.1, part(T, 1, D, 0.15)], 1)), src }) },
      { hook: '폭락 바로 다음 날', say: `${md(next.d)}의 바로 전날은 올해 가장 많이 내린 날이었습니다. 하루에 ${p(dn[0])} 떨어졌습니다.`,
        chart: (T, D) => barsHtml({ rows: [row(md(dn[0].d), dn[0].ch, BLUE, [0.1, part(T, 1, D, 0.1)], 1), row(md(next.d), next.ch, RED, [part(T, 1, D, 0.35), part(T, 1, D, 0.7)], 1)], note: { at: part(T, 1, D, 0.7), text: '바로 다음 날' }, src }) },
      { hook: `답은 -${-X}%`, twist: true, endingType: '카타르시스', say: `많이 오른 3일을 빼면 ${A}% 상승이 ${-X}% 하락이 됩니다. 반대로 많이 내린 3일을 빼면 ${Y}% 상승입니다.`,
        chart: (T, D) => barsHtml({ rows: [row('오른 3일 빼면', X, BLUE, [0, 1.2]), row('내린 3일 빼면', Y, RED, [T[1] ?? D * 0.5, part(T, 1, D, 0.7)])], note: { at: part(T, 1, D, 0.7), text: `올해 전체는 +${A}%` }, src }) },
    ],
    sums: [
      { what: '올해 오른 폭', calc: Math.round((v.at(-1) / v[0] - 1) * 100), n: A, shown: `${A}%`, screen: 3 }, { what: '오른 3일 빼면', calc: cut(up), n: X, shown: `${-X}%`, screen: 3 },
      { what: '내린 3일 빼면', calc: cut(dn), n: Y, shown: `${Y}%`, screen: 3 }, { what: '가장 많이 오른 날', calc: r1((up[0].m - 1) * 100), n: up[0].ch, shown: p(up[0]), screen: 1 },
      { what: '가장 많이 내린 날', calc: r1((dn[0].m - 1) * 100), n: dn[0].ch, shown: p(dn[0]), screen: 2 },
    ],
  };
}

/** 천 명 단위 → "17만 8천" · "2만 2천" · "6천" */
export function man(thousands) { const n = Math.abs(Math.round(thousands)); const m = Math.floor(n / 10), r = n % 10; return `${m ? `${m}만` : ''}${m && r ? ' ' : ''}${r ? `${r}천` : ''}` || '0'; }
const ym = (s) => `${Number(s.slice(5, 7))}월`;

/** 물가 상승률이 고점에서 크게 내렸다 = 물건값이 내렸다? cpi = [['YYYY-MM', 지수]…] (계절 조정 안 한 공식 지수, 2020-01 부터).
 *  1년 전 같은 달 값이 있는 달만 견준다 — 2025-10 처럼 빈 달이 있으면 한 달 밀린 비교가 된다. */
export function inflationStory({ cpi }) {
  const at = new Map(cpi), last = cpi.at(-1), prev = cpi.at(-2); const yoy = (d) => { const a = at.get(`${Number(d.slice(0, 4)) - 1}${d.slice(4)}`); return a ? (at.get(d) / a - 1) * 100 : null; };
  if (yoy(last[0]) == null || cpi[0][0] !== '2020-01') return null;
  const peak = cpi.map(([d]) => [d, yoy(d)]).filter((x) => x[1] != null).reduce((a, b) => (b[1] > a[1] ? b : a));
  const r1 = (x) => Math.round(x * 10) / 10; const now = r1(yoy(last[0])), was = r1(peak[1]); if (!(now > 0) || !(now < was / 2)) return null;
  const P = Math.round(last[1] / cpi[0][1] * 100), P2 = Math.round(P * 1.02), back = Math.round((1 - 100 / P) * 100);
  const basket = cpi.map((c) => c[1] / cpi[0][1] * 100); const src = `미국 소비자물가지수(BLS) · 2020.01~${last[0].replace('-', '.')} · Flowvium`; const y = Number(last[0].slice(0, 4));
  return {
    id: `inflation-${last[0]}`, title: '미국 물가 상승률이 내렸다는데, 왜 안 싸질까?', topic: '증시·금리·환율', src,
    note: '그래프는 미국 노동통계국의 소비자물가지수(계절 조정 전)로 직접 계산했습니다. 장바구니 값은 평균 물가를 100달러로 바꿔 본 것으로, 물건마다 다릅니다.',
    scenes: [
      { hook: '미국 물가의 함정', hookType: '인지충돌', say: `미국 물가 상승률이 ${was.toFixed(1)}%에서 ${now.toFixed(1)}%로 내렸습니다. 그럼 물건값도 싸졌을까요?`,
        chart: (T, D) => barsHtml({ rows: [{ label: `미국 물가 상승률 ${peak[0].replace('-', '.')} → ${last[0].replace('-', '.')}`, value: now, from: was, dp: 1, text: ['', '%'], color: BLUE, at: [0, 0.95] }], flash: { from: 1.25, to: 2.2, big: `▼ ${now.toFixed(1)}%`, sub: '미국 물가 둔화' }, note: { at: 2.0, text: '그럼 싸졌을까?' }, src }) },
      { hook: '100달러 장바구니', say: `2020년 1월에 100달러였던 미국 장바구니를, ${y}년 ${ym(last[0])}에 담으면 ${P}달러입니다.`,
        chart: (T, D) => walkHtml({ vals: basket, counter: 'round', unit: '달러', stops: [{ i: 0, at: 0, label: '100달러', color: YEL, up: 110 }, { i: basket.length - 1, at: D - 0.8, label: '', color: RED }], src }) },
      { hook: '2%가 돼도 오른다', say: `상승률이 2%까지 내려가도 1년 뒤엔 ${P2}달러. 0%가 돼야 겨우 ${P}달러 그대로입니다.`,
        chart: (T, D) => barsHtml({ rows: [{ label: '지금', value: P, text: ['', '달러'], color: BLUE, at: [0, 0.8] }, { label: '1년 뒤 (2%)', value: P2, text: ['', '달러'], color: RED, at: [0.8, Math.max(1.8, (T[1] ?? D * 0.6))] }], note: { at: T[1] ?? D * 0.6, text: `0%여도 ${P}달러` }, src }) },
      { hook: `답은 -${back}%`, twist: true, endingType: '카타르시스', say: `상승률이 내린 건 덜 빠르게 오른다는 뜻입니다. 2020년 값으로 돌아가려면 ${back}%가 떨어져야 합니다.`,
        chart: (T, D) => barsHtml({ rows: [{ label: '오른 폭', value: P - 100, text: ['+', '%'], color: RED, at: [0, 0.8] }, { label: '돌아가려면', value: back, text: ['-', '%'], color: BLUE, at: [T[1] ?? D * 0.4, (T[1] ?? D * 0.4) + (D - (T[1] ?? D * 0.4)) * 0.75] }], src }) },
    ],
    sums: [
      { what: '1년 뒤 2%', calc: Math.round(P * 1.02), n: P2, shown: `${P2}달러`, screen: 2 }, { what: '돌아가려면', calc: Math.round((1 - 100 / P) * 100), n: back, shown: `${back}%`, screen: 3 },
      { what: '지금 장바구니', calc: P, n: P, shown: `${P}달러`, screen: 1 }, { what: '이번 상승률', calc: now, n: now, shown: `${now.toFixed(1)}%`, screen: 0 },
    ],
  };
}

/** 일자리는 줄었는데 실업률은 내렸다 — 까닭. 단위 천 명. unemp = 실업자, emp = 일하는 사람, labor = 일하거나 찾는 사람(경제활동인구) 증감. */
export function jobsStory({ month, prevMonth, payChg, u, uPrev, unemp, emp, labor }) {
  if (!(payChg < 0) || !(u < uPrev) || !(unemp < 0) || !(emp > 0) || !(labor < 0) || emp - labor !== -unemp || -labor <= emp) return null;   // 빠진 쪽이 더 클 때만 이 설명이 맞다
  const M = ym(month), src = `미국 노동통계국(BLS) · ${month.replace('-', '.')} · 계절 조정 · Flowvium`; const ppl = (label, v, color, at) => ({ label, value: Math.abs(v), count: Math.abs(v), end: `${man(v)} 명`, text: [v < 0 ? '-' : '+', ''], color, at });
  return {
    id: `jobs-${month}`, title: '미국 일자리는 줄었는데 실업률은 왜 내렸을까?', topic: '증시·금리·환율', src,
    note: '일자리 수는 기업 조사, 실업률과 실업자 수는 가구 조사(미국 노동통계국, 계절 조정)입니다. 두 조사는 대상이 달라 숫자가 다를 수 있습니다.',
    scenes: [
      { hook: '일자리 줄었는데', hookType: '인지충돌', say: `미국 일자리가 ${M}에 ${man(payChg)} 개 줄었습니다. 그런데 실업률은 오히려 내렸습니다. 왜일까요?`,
        chart: (T, D) => barsHtml({ rows: [{ label: `${M} 일자리`, value: Math.abs(payChg), end: `${man(payChg)} 개`, text: ['-', ''], color: BLUE, at: [0, 0.7] }], flash: { from: 1.1, to: 2.2, big: `${u.toFixed(1)}%`, sub: '실업률은 내렸다' }, note: { at: T[1] ?? D * 0.5, text: `실업률은 ▼ ${u.toFixed(1)}%` }, src }) },
      { hook: `실업률 ${u.toFixed(1)}%`, say: `실업률은 ${uPrev.toFixed(1)}%에서 ${u.toFixed(1)}%로 내렸습니다. 실업자는 한 달 새 ${man(unemp)} 명 줄었습니다.`,
        chart: (T, D) => barsHtml({ rows: [{ label: `${ym(prevMonth)} 실업률`, value: uPrev, dp: 1, text: ['', '%'], color: BLUE, at: [0, 0.8] }, { label: `${M} 실업률`, value: u, dp: 1, text: ['', '%'], color: BLUE, at: [0.8, 1.8] }], note: { at: T[1] ?? D * 0.5, text: `실업자 -${man(unemp)} 명` }, src }) },
      { hook: '다 취직했을까?', say: `그럼 다 취직했을까요? 아닙니다. 일하는 사람은 ${man(emp)} 명 늘었을 뿐입니다.`,
        chart: (T, D) => barsHtml({ rows: [ppl('실업자', unemp, BLUE, [0, 0.8]), ppl('일하는 사람', emp, RED, span(T, 2, D, 0.7))], fine: { at: (T[2] ?? D * 0.5) + 0.3, text: '일자리 수는 기업 조사 · 사람 수는 가구 조사' }, src }) },
      { hook: `${man(labor)} 명이 빠졌다`, twist: true, endingType: '카타르시스', say: `나머지 ${man(labor)} 명은 경제활동에서 빠졌습니다. 실업률이 내렸다고 일자리가 좋아진 건 아닙니다.`,
        chart: (T, D) => barsHtml({ rows: [ppl('일하는 사람', emp, RED, [0, 0.6]), ppl('빠진 사람', labor, YEL, [0.6, Math.max(2, (T[1] ?? D * 0.5) - 0.3)])].map((r, i) => (i ? { ...r, text: ['', ''] } : r)), note: { at: T[1] ?? D * 0.5, text: `합치면 ${man(unemp)} 명` }, src }) },
    ],
    sums: [
      { what: '실업자 감소 = 취직 + 빠짐', calc: emp - labor, n: -unemp, shown: `${man(unemp)} 명`, screen: 3 }, { what: '빠진 사람', calc: -unemp - emp, n: -labor, shown: `${man(labor)} 명`, screen: 3 },
      { what: '일하는 사람', calc: -unemp + labor, n: emp, shown: `${man(emp)} 명`, screen: 2 }, { what: '실업률', calc: u, n: u, shown: `${u.toFixed(1)}%`, screen: 1 },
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
  const st = kind === 'flow' ? flowStory(input.flow, input) ?? bothSoldStory(input.flow, input) : kind === 'drawdown' ? drawdownStory(input.closes, input) : kind === 'bestdays' ? bestDaysStory(input.closes, input) : kind === 'inflation' ? inflationStory(input) : kind === 'jobs' ? jobsStory(input) : undefined;
  if (st !== undefined) return st && assertSums(st);
  throw new Error(`모르는 종류 ${kind}`);
}
