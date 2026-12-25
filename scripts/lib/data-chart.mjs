/**
 * data-chart.mjs — 숫자 쇼츠의 움직이는 그래프(HTML, window.setT(초)). 규칙은 data-short.test.mjs 머리말.
 *   화면 1080×830(영상 y 420~1250). 글자는 폰 안전영역 x 90~930 안. T = 문장 시작 시각들, D = 장면 길이.
 *   문장마다 무언가 움직인다 — 다 그려진 그래프를 세워 두지 않는다.
 */
const RED = '#ff4d4f', BLUE = '#4a90ff', YEL = '#ffd400';
export const COLORS = { RED, BLUE, YEL };
const shell = (body, js, src) => `<!doctype html><html><head><meta charset="utf-8"><style>*{margin:0;box-sizing:border-box}
body{width:1080px;height:830px;background:linear-gradient(170deg,#142544,#0a101c);font-family:'Apple SD Gothic Neo',sans-serif;color:#fff;font-weight:800;overflow:hidden;position:relative}
#flash{position:absolute;inset:0;background:linear-gradient(160deg,#2f6bff,#1740b8);display:none;align-items:center;justify-content:center;flex-direction:column;padding:0 150px 0 90px}
text{font-family:'Apple SD Gothic Neo',sans-serif;font-weight:800}.src{position:absolute;left:90px;bottom:16px;font-size:24px;color:#9fb0cc;font-weight:600}
.num{font-variant-numeric:tabular-nums;white-space:nowrap}</style></head><body>${body}<div class="src">${src}</div><script>
window.C=(x)=>Math.max(0,Math.min(1,x));window.E=(x)=>1-Math.pow(1-C(x),3);window.S=(x)=>{x=C(x);return x*x*(3-2*x)};
window.M=(k)=>{const n=Math.max(1,Math.round(k)),m=Math.floor(n/10),r=n%10;return (m?m+'만':'')+(m&&r?' ':'')+(r?r+'천':'')};window.F=(v,d)=>Number(v).toLocaleString('en-US',{minimumFractionDigits:d||0,maximumFractionDigits:d||0});(()=>{${js}})();window.setT(0);</script></body></html>`;

/** 화면 표본 — n 점으로 줄이되 keep 번호는 남긴다. */
const thin = (vals, keep) => vals.map((v, i) => [i, v]).filter(([i]) => i % 1 === 0 || keep.includes(i));

/**
 * 꺾은선 위를 표시가 걸어간다. stops = [{i, at, label, color}] — at 초에 i 번째 값에 닿는다. 첫 stop 의 at 은 0.
 * counter: 'value'(지금 값) | 'pct'(고점 대비 %). flash = {from,to,big,sub} 그 사이 밝은 큰 숫자. ask = {at,text} 뒤에 뜨는 큰 글.
 */
export function walkHtml({ vals, stops, counter = 'value', unit = '', base = null, flash = null, ask = null, src }) {
  const L = 100, W = 810, T0 = 320, H = 410; const lo = Math.min(...vals), hi = Math.max(...vals);
  const P = thin(vals, stops.map((s) => s.i)).map(([i, v]) => [L + i / (vals.length - 1) * W, T0 + (hi - v) / (hi - lo) * H]);
  return shell(`<div class="num" id="n" style="position:absolute;left:90px;top:24px;font-size:176px;line-height:1;letter-spacing:-6px"></div>
<svg width="1080" height="830" style="position:absolute;inset:0"><defs><clipPath id="c"><rect id="cr" x="0" y="0" height="830" width="0"/></clipPath></defs>
<g clip-path="url(#c)"><polygon points="${L},770 ${P.map((p) => p.map((x) => x.toFixed(1)).join(',')).join(' ')} ${L + W},770" fill="rgba(74,144,255,.24)"/><polyline points="${P.map((p) => p.map((x) => x.toFixed(1)).join(',')).join(' ')}" fill="none" stroke="#8ab8ff" stroke-width="10" stroke-linejoin="round"/></g>
<g id="m"></g><circle id="d" r="19" fill="#fff"/><circle id="r" r="19" fill="none" stroke="#fff" stroke-width="5"/></svg>
${ask ? `<div id="ask" style="position:absolute;right:170px;top:236px;font-size:98px;color:${YEL};opacity:0;text-align:right;line-height:1.12">${ask.text}</div>` : ''}
<div id="flash"><div class="num" style="font-size:330px;line-height:1;letter-spacing:-12px">${flash?.big ?? ''}</div><div style="font-size:92px">${flash?.sub ?? ''}</div></div>`,
  `const P=${JSON.stringify(P.map((p) => p.map((x) => +x.toFixed(1))))},V=${JSON.stringify(vals)},K=${JSON.stringify(stops)},base=${base ?? 'null'},fl=${JSON.stringify(flash && { from: flash.from, to: flash.to })},ask=${JSON.stringify(ask && { at: ask.at })};
const $=(i)=>document.getElementById(i);
window.setT=(t)=>{let k=0;while(k<K.length-1&&t>=K[k+1].at)k++;const a=K[k],b=K[Math.min(k+1,K.length-1)];
 const q=b===a?1:C((t-a.at-(b.wait||0))/(b.at-a.at-(b.wait||0)));const x=a.i+(b.i-a.i)*(q<1?S(q):1);const i=Math.min(V.length-1,Math.floor(x)),j=Math.min(V.length-1,i+1),f=x-i;
 const px=P[i][0]+(P[j][0]-P[i][0])*f,py=P[i][1]+(P[j][1]-P[i][1])*f,v=V[i]+(V[j]-V[i])*f;
 $('cr').setAttribute('width',px);for(const c of['d','r']){$(c).setAttribute('cx',px);$(c).setAttribute('cy',py)}
 const w=(t%1.1)/1.1;$('r').setAttribute('r',19+46*w);$('r').setAttribute('opacity',0.8*(1-w));
 const n=$('n');${counter === 'pct' ? `const p=(v/base-1)*100;n.textContent=(p<-0.5?'-':'')+F(Math.abs(p))+'%';n.style.color='${BLUE}'` : `n.textContent=F(${counter === 'round' ? 'Math.round(v)' : 'Math.floor(v)'})+'${unit}';n.style.color='#fff'`};
 $('m').innerHTML=K.map((s,u)=>{if(!s.label||t<s.at)return'';const X=P[s.i][0],Y=P[s.i][1],an=X<260?'start':X>760?'end':'middle';return '<circle cx="'+X+'" cy="'+Y+'" r="15" fill="'+s.color+'"/><text x="'+X+'" y="'+(s.below?Y+74:Y-(s.up||34))+'" font-size="66" text-anchor="'+an+'" fill="'+s.color+'">'+s.label+'</text>'}).join('');
 if(ask){$('ask').style.opacity=E((t-ask.at)/0.4);$('ask').style.transform='scale('+(1+0.05*Math.sin(Math.max(0,t-ask.at)*3))+')'}
 $('flash').style.display=fl&&t>=fl.from&&t<fl.to?'flex':'none';}`, src);
}

/** 여기서 p% 오르면 어디까지? 기둥이 자라고, 목표선에 못 미친 틈이 남는다. at = {grow:[시작,끝], gap} */
export function reachHtml({ from, to, goal, pctText, gapText, at, src }) {
  const y = (v) => 690 - (v - from * 0.55) / (goal * 1.03 - from * 0.55) * 590;
  return shell(`<svg width="1080" height="830" style="position:absolute;inset:0"><line x1="90" x2="930" y1="${y(goal)}" y2="${y(goal)}" stroke="${YEL}" stroke-width="8" stroke-dasharray="26 18" id="g"/><text x="90" y="${y(goal) + 84}" font-size="76" fill="${YEL}">고점 ${Math.floor(goal).toLocaleString('en-US')}</text>
<rect id="b0" x="560" width="330" y="${y(from)}" height="${690 - y(from)}" fill="#3a4f78"/><rect id="b1" x="560" width="330" fill="${RED}"/><g id="gap"><line x1="725" x2="725" y1="${y(goal) + 8}" y2="${y(to) - 8}" stroke="#fff" stroke-width="7"/><path d="M700 ${y(goal) + 38} L725 ${y(goal) + 6} L750 ${y(goal) + 38}" fill="none" stroke="#fff" stroke-width="7"/></g></svg>
<div style="position:absolute;left:90px;top:300px;width:460px"><div id="p" class="num" style="font-size:170px;color:${RED};line-height:1.05;letter-spacing:-6px"></div><div id="v" class="num" style="font-size:120px;line-height:1.15"></div><div id="k" style="font-size:56px;white-space:nowrap;color:#dfe8fb;margin-top:14px">${gapText}</div></div>
<div class="num" style="position:absolute;left:560px;width:330px;top:704px;text-align:center;font-size:62px">종가 ${Math.floor(from).toLocaleString('en-US')}</div>`,
  `const A=${from},B=${to},pc=${parseInt(pctText, 10)},a=${JSON.stringify(at)},Y=(v)=>690-(v-A*0.55)/(${goal}*1.03-A*0.55)*590,$=(i)=>document.getElementById(i);
window.setT=(t)=>{const q=S((t-a.grow[0])/(a.grow[1]-a.grow[0])),v=A+(B-A)*q;$('b1').setAttribute('y',Y(v));$('b1').setAttribute('height',Math.max(0,Y(A)-Y(v)));
 $('p').textContent='+'+F(pc*q)+'%';$('v').textContent=F(Math.floor(v));const g=E((t-a.gap)/0.5);$('gap').style.opacity=g*(0.65+0.35*Math.sin(t*6));$('k').style.opacity=g;$('g').setAttribute('stroke-dashoffset',-t*40);}`, src);
}

/** 큰 막대들. rows = [{label, value, text:[앞,뒤], digits, color, at:[시작,끝]}] — 숫자가 막대와 같이 센다. note = {at,text} 마지막에 뜨는 말. */
export function barsHtml({ rows, note = null, fine = null, flash = null, max: M = null, src }) {
  // 숫자 글씨는 이름 옆 남는 폭에 맞춘다(한글 0.93em · 숫자 0.56em 어림, 시험이 실제 폭을 잰다)
  const em = (t) => [...t].reduce((n, c) => n + (/[가-힣]/.test(c) ? 0.93 : c === ' ' ? 0.25 : /[,.]/.test(c) ? 0.28 : 0.58), 0); const labPx = (r) => (r.label.length > 9 ? 56 : 68);
  const G = (n) => { const v = Math.round(n), j = Math.floor(v / 10000), k = v % 10000; return j ? `${j}조${k ? ` ${k.toLocaleString('en-US')}억` : ''}` : `${v.toLocaleString('en-US')}억`; };   // eok 행: 억 단위 수를 조·억으로 센다
  const fit = (r, base) => { const shown = `${r.text[0]}${r.end ?? (r.eok ? G(Math.abs(r.value)) : null) ?? Number(r.count ?? Math.abs(r.value)).toLocaleString('en-US')}${r.text[1]}`; return Math.min(base, Math.floor((rows.length === 1 ? 830 : 830 - 24 - em(r.label) * labPx(r)) / em(shown))); };
  const max = M ?? Math.max(...rows.map((r) => Math.max(Math.abs(r.value), r.from ?? 0))); const h = rows.length === 1 ? 210 : rows.length === 3 ? 84 : 150;
  return shell(`<div style="position:absolute;left:90px;top:${rows.length === 1 ? 40 : 34}px;width:840px">${rows.map((r, i) => `<div style="margin-bottom:${rows.length > 1 ? 30 : 0}px"><div style="display:flex;${rows.length === 1 ? 'flex-direction:column;align-items:flex-start' : 'justify-content:space-between;align-items:flex-end'};gap:16px"><span style="font-size:${r.label.length > 9 ? 56 : 68}px;white-space:nowrap;padding-bottom:12px">${r.label}</span><span class="num" id="t${i}" style="font-size:${fit(r, rows.length === 1 ? 180 : rows.length === 3 ? 104 : 136)}px;line-height:1;color:${r.color};letter-spacing:-5px"></span></div><div style="position:relative;height:${h}px;margin-top:10px"><div id="b${i}" style="height:100%;border-radius:14px;background:${r.color}"></div></div></div>`).join('')}</div>
${note ? `<div id="note" style="position:absolute;left:90px;width:840px;top:${rows.length === 1 ? 620 : 660}px;font-size:84px;color:${YEL};text-align:center;white-space:nowrap">${note.text}</div>` : ''}
${fine ? `<div id="k" style="position:absolute;left:90px;width:840px;top:700px;font-size:42px;color:#dfe8fb;text-align:center;white-space:nowrap">${fine.text}</div>` : ''}
<div id="flash"><div class="num" style="font-size:${Math.min(220, Math.floor(860 / em(flash?.big ?? '')))}px;line-height:1;letter-spacing:-8px;white-space:nowrap">${flash?.big ?? ''}</div><div style="font-size:84px;margin-top:16px">${flash?.sub ?? ''}</div></div>`,
  `const G=${G};const R=${JSON.stringify(rows.map((r) => ({ v: Math.abs(r.value) / max * 100, n: r.count ?? Math.abs(r.value), f0: r.from ?? 0, pre: r.text[0], post: r.text[1], at: r.at, dp: r.dp ?? 0, k: r.eok ? 1 : 0, end: r.end ?? null, suf: r.end ? ` ${r.end.split(' ').at(-1)}` : '' })))},no=${JSON.stringify(note && { at: note.at })},fl=${JSON.stringify(flash && { from: flash.from, to: flash.to })},$=(i)=>document.getElementById(i);
window.setT=(t)=>{R.forEach((r,i)=>{const q=S((t-r.at[0])/(r.at[1]-r.at[0]));const v0=r.f0/${max}*100;$('b'+i).style.width=Math.max(1.5,v0+(r.v-v0)*q)+'%';$('t'+i).textContent=r.pre+(r.end?(q>=1?r.end:M(r.n*q)+r.suf):r.k?G(r.n*q):F(r.f0+(r.n-r.f0)*q,r.dp))+r.post;$('t'+i).style.opacity=t>=r.at[0]?1:0;const on=q>=1;$('b'+i).style.filter=on?'brightness('+(1+0.12*Math.sin((t-r.at[1])*4))+')':'none'});
 ${fine ? `$('k').style.opacity=E((t-${fine.at})/0.4);` : ''}if(no){$('note').style.opacity=E((t-no.at)/0.4);$('note').style.transform='scale('+(1+0.04*Math.sin(Math.max(0,t-no.at)*4))+')'}
 $('flash').style.display=fl&&t>=fl.from&&t<fl.to?'flex':'none';}`, src);
}

/** 글자 시각 정렬 → 문장 시작 시각들. */
export function sentenceStarts(alignment) {
  const c = alignment.characters, st = alignment.character_start_times_seconds; const out = [0];
  for (let i = 1; i < c.length; i++) if (/\s/.test(c[i - 1]) && i > 1 && /[.?!]/.test(c[i - 2]) && !/\s/.test(c[i])) out.push(st[i]);
  return out;
}
