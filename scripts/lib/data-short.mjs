/**
 * data-short.mjs — 우리 숫자로 만드는 쇼츠의 대본·그래프(순수 함수). 규칙은 data-short.test.mjs 머리말.
 *   그림은 2160×1188(소재 영역 1080×594 의 두 배). 첫 장면은 당긴 컷·밀기로 가장자리가 잘린다 — 글자는 가운데 76% 안에만 둔다.
 */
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

const RED = '#ff4d4f', BLUE = '#3b82f6', YEL = '#ffd400', GREY = '#8a94a6';
// 내용만 12초에 6% 천천히 다가간다(출처 줄은 그대로). 다 다가가도 폰 안전영역(x 90~930) 안이다. bright = 첫 3초에 화면이 바뀐 게 보이게 밝은 바탕.
const page = (body, src, js = '', bright = false) => `<!doctype html><html><head><meta charset="utf-8"><style>*{margin:0;box-sizing:border-box}
body{width:2160px;height:1188px;background:${bright ? 'linear-gradient(160deg,#2f6bff,#1740b8)' : 'linear-gradient(160deg,#13203a,#0a101c)'};font-family:'Apple SD Gothic Neo',sans-serif;color:#fff;font-weight:800;overflow:hidden}
.in{position:absolute;left:320px;right:344px;top:70px;bottom:170px;display:flex;flex-direction:column;justify-content:center}
.src{position:absolute;left:300px;right:200px;bottom:64px;font-size:46px;color:${bright ? '#dbe6ff' : GREY};font-weight:600;white-space:nowrap}
.lab{font-size:82px}.num{font-size:112px;font-variant-numeric:tabular-nums}.row{margin:24px 0}.bar{height:112px;border-radius:16px;margin-top:12px}</style></head><body><div class="in">${body}</div><div class="src">${src}</div>
<script>window.E=(x)=>{x=Math.max(0,Math.min(1,x));return 1-Math.pow(1-x,3)};window.setT=(t)=>{document.querySelector('.in').style.transform='scale('+(1+0.06*Math.min(t/12,1))+')';${js}};window.setT(99);</script></body></html>`;

/** 가로 막대 — 한 줄씩 자란다. rows = [{label, value, text, color}] */
export function barsHtml(rows, src, { bright = false } = {}) {
  const max = Math.max(...rows.map((r) => Math.abs(r.value)));
  return page(rows.map((r) => `<div class="row"><div style="display:flex;justify-content:space-between;align-items:baseline"><span class="lab">${r.label}</span><span class="num" style="color:${bright ? '#fff' : r.color}">${r.text}</span></div><div class="bar" data-w="${Math.max(3, Math.abs(r.value) / max * 100).toFixed(1)}" style="background:${bright && r.color === BLUE ? '#fff' : r.color}"></div></div>`).join(''), src,
  `document.querySelectorAll('.row').forEach((r,i)=>{const p=E((t-i*1.1)/0.7);const b=r.querySelector('.bar');b.style.width=(b.dataset.w*p)+'%';r.style.opacity=t>=i*1.1?1:0.18;r.querySelector('.num').style.opacity=p})`, bright);
}
/** 큰 숫자 하나 — 0초부터 숫자가 보인다(첫 화면). */
export const bigHtml = (top, big, sub, color, src, { bright = false } = {}) => page(`<div style="text-align:center"><div style="font-size:92px">${top}</div><div id="b" style="font-size:320px;line-height:1.15;color:${bright ? '#fff' : color};letter-spacing:-8px;white-space:nowrap">${big}</div><div style="font-size:80px;color:${bright ? '#fff' : '#cfd6e4'}">${sub}</div></div>`, src,
  `document.getElementById('b').style.transform='scale('+(0.9+0.1*E(t/0.5))+')'`, bright);
/** 꺾은선 — 왼쪽부터 그려지고 표시 점이 지나갈 때 나타난다. marks = [{i, label, color, below}] */
export function lineHtml(vals, marks, src) {
  const W = 1496, H = 880, padT = 130, padB = 130; const lo = Math.min(...vals), hi = Math.max(...vals);
  const x = (i) => i / (vals.length - 1) * W, y = (v) => padT + (hi - v) / (hi - lo) * (H - padT - padB);
  const pts = vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const m = marks.map(({ i, label, color, below }) => { const px = x(i), py = y(vals[i]); const anchor = px < W * 0.18 ? 'start' : px > W * 0.82 ? 'end' : 'middle';
    return `<g class="mk" data-x="${(px / W).toFixed(3)}"><circle cx="${px}" cy="${py}" r="22" fill="${color}"/><text x="${px}" y="${below ? py + 104 : py - 46}" text-anchor="${anchor}" font-size="92" font-weight="800" fill="${color}">${label}</text></g>`; }).join('');
  return page(`<svg width="${W}" height="${H}" style="overflow:visible"><defs><clipPath id="c"><rect id="cr" x="-20" y="-60" width="${W + 40}" height="${H + 60}"/></clipPath></defs><g clip-path="url(#c)"><polygon points="0,${H - 30} ${pts} ${W},${H - 30}" fill="rgba(59,130,246,.22)"/><polyline points="${pts}" fill="none" stroke="#7fb0ff" stroke-width="12" stroke-linejoin="round"/></g>${m}</svg>`, src,
  `const p=E(t/2.4);document.getElementById('cr').setAttribute('width',20+${W}*p+(p>=1?20:0));document.querySelectorAll('.mk').forEach(g=>g.style.opacity=p>=Number(g.dataset.x)-0.004?1:0)`);
}

/**
 * 외국인이 판 날 — 누가 받았나. flow = /api/korea-flow, names = 종목코드→한글, prev = 종목코드→전날 종가.
 * 외국인 순매도 · 개인 순매수 · 두 종목이 합계의 절반 이상일 때만 이야기가 된다. 아니면 null.
 */
export function flowStory(flow, { names, prev }) {
  const two = (flow.topForeignSell ?? []).slice(0, 2);
  if (!(flow.foreignNet < 0) || flow.totalTickers !== 20 || two.length < 2) return null;
  if (!two.every((t) => t.foreignerNetBuy < 0 && t.individualNetBuy > 0 && names[t.ticker] && prev[t.ticker] > 0)) return null;
  const sold = two.reduce((a, t) => a + t.foreignerNetBuy, 0), got = two.reduce((a, t) => a + t.individualNetBuy, 0);
  if (sold / flow.foreignNet < 0.5) return null;
  const [a, b] = two.map((t) => ({ ...t, n: names[t.ticker], ch: (t.closePrice / prev[t.ticker] - 1) * 100 }));
  const day = Number(flow.tradingDay.slice(8, 10)); const src = `${md(flow.tradingDay)} · 순매수 수량×종가 · 대형주 20종목 · Flowvium`;
  const move = (t) => `${josa(t.n, '은', '는')} ${pct(t.ch)} ${t.ch < 0 ? '내렸' : '올랐'}`;
  const split = (a.institutionNetBuy > 0) !== (b.institutionNetBuy > 0);
  const inst = (t) => `${josa(t.n, '은', '는')} 약 ${eok(t.institutionNetBuy)} 원 ${t.institutionNetBuy > 0 ? '샀' : '팔았'}`;
  return {
    id: `flow-${flow.tradingDay}`, title: `외국인이 판 ${a.n}, 누가 받았을까?`,
    note: '그래프는 공개된 투자자별 순매수 수량에 종가를 곱해 계산했습니다. 대형주 스무 종목 기준이며 시장 전체 수치가 아닙니다. 특정 종목의 매수·매도를 권하는 내용이 아닙니다.',
    scenes: [
      { hook: `외국인 ${eok(flow.foreignNet)} 매도`, hookType: '인지충돌', html: bigHtml('외국인 하루 순매도', `-${eok(flow.foreignNet)}`, '대형주 20종목 합계', BLUE, src),
        cuts: [barsHtml([a, b].map((t) => ({ label: t.n, value: t.foreignerNetBuy, text: `-${eok(t.foreignerNetBuy)}`, color: BLUE })), src, { bright: true }), bigHtml('누가 받았을까?', `-${eok(flow.foreignNet)}`, '대형주 20종목 합계', YEL, src)],
        say: `외국인이 하루에 팔아치웠습니다. ${day}일 대형주 스무 종목에서 빠진 돈이 약 ${eok(flow.foreignNet)} 원입니다.` },
      { hook: `두 종목에 ${Math.round(sold / flow.foreignNet * 100)}%`, html: barsHtml([a, b].map((t) => ({ label: `${t.n} ${t.ch < 0 ? '▼' : '▲'}${pct(t.ch)}`, value: t.foreignerNetBuy, text: `-${eok(t.foreignerNetBuy)}`, color: BLUE })), `외국인 순매도 · ${src}`),
        say: `그중 약 ${eok(sold)} 원이 ${josa(a.n, '과', '와')} ${b.n} 두 종목입니다. ${move(a)}고, ${move(b)}습니다.` },
      { hook: `받은 건 개인 ${eok(got)}`, html: barsHtml([{ label: '외국인', value: sold, text: `-${eok(sold)}`, color: BLUE }, { label: '개인', value: got, text: `+${eok(got)}`, color: RED }], `두 종목 합계 · ${src}`),
        say: `이 물량을 받은 건 개인입니다. 개인은 같은 날 두 종목을 약 ${eok(got)} 원어치 사들였습니다.` },
      { hook: split ? '기관은 갈렸다' : '기관의 선택', twist: split, endingType: '클리프행어', html: barsHtml([a, b].map((t) => ({ label: `기관 · ${t.n}`, value: t.institutionNetBuy, text: `${t.institutionNetBuy > 0 ? '+' : '-'}${eok(t.institutionNetBuy)}`, color: t.institutionNetBuy > 0 ? RED : BLUE })), src),
        say: `기관은 ${split ? '달랐습니다' : '한쪽으로 움직였습니다'}. ${inst(a)}고, ${inst(b)}습니다. 외국인이 언제 다시 사는지, 이 숫자부터 보시면 됩니다.` },
    ],
  };
}

/** 고점에서 얼마나 빠졌고 되돌리려면 얼마가 올라야 하나. closes = [[날짜, 종가]…] 오래된 것부터. 15% 넘게 빠졌을 때만. */
export function drawdownStory(closes, { name = '코스피' } = {}) {
  const v = closes.map((c) => c[1]); const iHi = v.indexOf(Math.max(...v)); const last = v.length - 1;
  const down = (v[last] / v[iHi] - 1) * 100; if (!(down < -15) || last - iHi < 2) return null;
  const after = v.slice(iHi); const iLo = iHi + after.indexOf(Math.min(...after));
  const up = (v[iHi] / v[last] - 1) * 100, off = (v[last] / v[iLo] - 1) * 100;
  const n = (x) => Math.floor(x).toLocaleString('en-US'); const D = Math.round(-down), U = Math.round(up), O = Math.round(off);
  const src = `${name} 종가 · ${closes[0][0].replaceAll('-', '.')}~${closes[last][0].replaceAll('-', '.')} · Flowvium`;
  const marks = [{ i: iHi, label: `${n(v[iHi])}`, color: YEL }, { i: last, label: `${n(v[last])}`, color: '#fff' }];
  const atLow = iLo === last;
  return {
    id: `drawdown-${closes[last][0]}`, title: `${D}% 빠진 ${name}, ${D}% 오르면 제자리일까?`,
    note: '그래프는 공개된 지수 종가로 직접 그렸습니다. 특정 상품의 매수·매도를 권하는 내용이 아닙니다.',
    scenes: [
      { hook: `${name} ${D}% 하락`, hookType: '인지충돌', html: bigHtml(`${name} 고점 대비`, `-${D}%`, `${n(v[iHi])} → ${n(v[last])}`, BLUE, src),
        cuts: [bigHtml('다시', `+${D}%`, '오르면 제자리일까?', RED, src, { bright: true }), lineHtml(v, marks, src)],
        say: `${D}% 빠지면, ${D}% 오르면 될까요? 아닙니다. 지금 ${name}가 바로 그 자리에 있습니다.` },
      { hook: '여기서 여기까지', html: lineHtml(v, marks, src),
        say: `${md(closes[iHi][0])} ${n(v[iHi])}이던 ${name}는 ${md(closes[last][0])} ${numRo(n(v[last]))} 마쳤습니다. 고점에서 ${D}% 내린 겁니다.` },
      { hook: `필요한 건 ${U}%`, twist: true, html: barsHtml([{ label: '내린 폭', value: D, text: `-${D}%`, color: BLUE }, { label: '되돌릴 폭', value: U, text: `+${U}%`, color: RED }], src),
        say: `그런데 고점으로 돌아가려면 ${D}%가 아니라 ${U}%가 올라야 합니다. 줄어든 자리에서 다시 시작하기 때문입니다.` },
      { hook: atLow ? '내릴 땐 빠르다' : `저점에선 ${O}% 반등`, endingType: '미러링', html: lineHtml(v, atLow ? marks : [marks[0], { i: iLo, label: `${n(v[iLo])}`, color: BLUE, below: true }, marks[1]], src),
        say: `${atLow ? '' : `${md(closes[iLo][0])} 저점 ${n(v[iLo])}에서는 ${O}% 올라왔습니다. `}${D}% 빠지면 ${U}%가 올라야 제자리. 손실이 커질수록 되돌리는 폭은 더 커집니다.` },
    ],
  };
}
