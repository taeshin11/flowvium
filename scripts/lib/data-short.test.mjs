#!/usr/bin/env node
/**
 * data-short.test.mjs — 우리 숫자로 만드는 쇼츠(2026-12-23). 기사 사진 없이 표·그래프만 쓴다.
 *   대본은 받은 숫자로 틀에 넣어 만든다(모델이 숫자를 지어낼 자리가 없다). 숫자가 이야기와 안 맞으면 그 편을 만들지 않는다.
 *   수급은 대형주 스무 종목 합계다 — '시장 전체' 라고 하지 않는다. 금액은 순매수 수량 × 종가라 '약' 을 붙인다.
 */
import { flowStory, bothSoldStory, bestDaysStory, buildStory, drawdownStory, inflationStory, jobsStory, eok, numRo } from './data-short.mjs';
import { hookLines } from './shorts-layout.mjs';
let fail = 0; const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };
const flow = { tradingDay: '2026-12-22', totalTickers: 20, foreignNet: -861768481400, topForeignSell: [
  { ticker: '005930', foreignerNetBuy: -431113876800, institutionNetBuy: 49260379200, individualNetBuy: 336060936000, closePrice: 177600 },
  { ticker: '000660', foreignerNetBuy: -300238380000, institutionNetBuy: -55262610000, individualNetBuy: 347213880000, closePrice: 1170000 }] };
const names = { '005930': '삼성전자', '000660': 'SK하이닉스' }; const prev = { '005930': 186200, '000660': 1247000 };
const f = flowStory(flow, { names, prev });
const say = f.scenes.map((s) => s.say).join(' ');
check(eok(-431113876800) === '4,311억' && eok(683274816000) === '6,833억' && eok(1.25e12) === '1조 2,500억', '[1] 억 표기');
check(/8,618억/.test(say) && /7,313억/.test(say) && /6,833억/.test(say) && /93%/.test(say), '[2] 합계·두 종목·개인·비율');
check(/4\.6%/.test(say) && /6\.2%/.test(say), '[2] 등락률은 전날 종가로');
check(/대형주 20종목에서 외국인이/.test(f.scenes[0].say) && !/시장 전체|코스피에서/.test(say), '[3] 첫 장면 말에서 범위를 밝힌다');
check(/60억 원 팔았/.test(f.scenes[2].say) && f.scenes[3].twist && /개인이 샀/.test(f.scenes[3].say), '[4] 끝은 개인이 거의 다 받았다');
check(flowStory({ ...flow, foreignNet: 5e11 }, { names, prev }) === null, '[5] 외국인이 산 날이면 안 만든다');
check(flowStory({ ...flow, topForeignSell: flow.topForeignSell.map((x) => ({ ...x, individualNetBuy: 1e10 })) }, { names, prev }) === null, '[5] 개인이 80% 넘게 안 받았으면 안 만든다');
const closes = [['2026-06-01', 8000], ['2026-06-22', 9114.55], ['2026-07-10', 8000], ['2026-08-10', 7200], ['2026-09-01', 7000], ['2026-11-25', 4697.51], ['2026-12-22', 5173.41]];
const d = drawdownStory(closes); const ds = d.scenes.map((s) => s.say).join(' ');
check(/43%/.test(ds) && /76%/.test(ds) && /10%/.test(ds), '[6] 내린 폭 43 · 되돌릴 폭 76 · 저점에서 10');
check(/7,397/.test(ds) && /1,717포인트/.test(ds), '[6] 43% 오르면 7,397 · 1,717 모자람(9,114−7,397)');
check(numRo('4,697') === '4,697로' && numRo('5,173') === '5,173으로' && numRo('4,692') === '4,692로', '[6b] 로/으로');
check(/12월 22일 5,173으로 마쳤/.test(ds) && !/지금/.test(ds), '[6c] 오늘 값이 아니라 그날 종가라고 말한다');
check(/6월 22일/.test(ds) && /11월 25일/.test(ds), '[6] 날짜');
check(drawdownStory([['2026-06-01', 100], ['2026-12-22', 95]]) === null, '[7] 15% 넘게 안 빠졌으면 안 만든다');
{ const L = d.scenes.map((s) => s.say.length), tot = L.reduce((a, b) => a + b, 0), at = (tot - L[3]) / tot; check(at >= 0.6 && at <= 0.8, `[7b] 답(76%)은 60~80% 지점(${(at * 100).toFixed(0)}%)`); }
// 물가: 상승률은 내렸는데 값은? · 일자리: 줄었는데 실업률이 내린 까닭
// 2020-01 부터 다달이. 2022-06 이 가장 높고, 2025-10 은 비어 있다(실제로 공식 값이 없다 — 한 달 밀린 비교를 하면 안 된다).
const cpi = []; for (let y = 2020; y <= 2026; y++) for (let m = 1; m <= 12; m++) { const d = `${y}-${String(m).padStart(2, '0')}`; if (d === '2025-10' || d > '2026-11') continue; const k = (y - 2020) * 12 + m - 1; cpi.push([d, k < 17 ? 257.971 + k * 0.66 : k < 30 ? 271.696 + (k - 17) * 1.9 : 296.311 + (k - 29) * 0.75]); }
const put = (d, v) => { cpi.find((x) => x[0] === d)[1] = v; }; put('2021-06', 271.696); put('2022-06', 296.311); put('2025-11', 324.122); put('2026-10', 337.511); put('2026-11', 336.04);
const inf = inflationStory({ cpi }); const is = inf.scenes.map((s) => s.say).join(' ');
check(/9\.1%에서 3\.7%로/.test(is) && /3\.7%/.test(is) && /130달러/.test(is) && /23%/.test(is) && /133달러/.test(is), `[16] 9.1 → 3.7 · 130달러 · 되돌리려면 23%`);
check(/미국/.test(inf.title) && /미국/.test(inf.scenes[0].hook) && /^미국/.test(inf.scenes[0].say), '[16b] 미국 물가라고 제목·첫 훅·첫 말에 밝힌다(한국 물가로 듣지 않게)');
check(!/조금 내렸/.test(is), '[16c] 숫자 없는 곁말은 뺀다');
check(!/10월/.test(is), '[16] 1년 전 값이 없는 달로는 견주지 않는다');
check(inflationStory({ cpi: cpi.map(([d, v]) => [d, d === '2026-11' ? 360 : v]) }) === null, '[16] 고점의 절반 아래로 안 내렸으면 안 만든다');
check(inflationStory({ cpi: cpi.filter(([d]) => d !== '2025-11') }) === null, '[16] 이번 달의 1년 전 값이 없으면 안 만든다');
const J = { month: '2026-11', prevMonth: '2026-10', payChg: -6, u: 4.0, uPrev: 4.1, unemp: -200, emp: 22, labor: -178 };
const jobs = jobsStory(J); const js = jobs.scenes.map((s) => s.say).join(' ');
check(/6천 개/.test(js) && /4\.1%에서 4\.0%로/.test(js) && /20만 명/.test(js) && /2만 2천 명/.test(js) && /17만 8천 명/.test(js), '[17] 일자리·실업률·나뉜 수');
check(/미국/.test(jobs.title) && /^미국/.test(jobs.scenes[0].say) && /경제활동에서 빠졌/.test(js) && !/밖으로/.test(js), '[17b] 미국 · 경제활동에서 빠졌다');
check(!/포기|단념|구직을 접/.test(js), '[17] 왜 빠졌는지는 자료에 없다 — 짐작하지 않는다');
check(jobsStory({ ...J, payChg: 50 }) === null && jobsStory({ ...J, u: 4.2 }) === null && jobsStory({ ...J, labor: 10, emp: 210 }) === null, '[17] 엇갈리지 않으면 안 만든다');
// [18] 12/24: 외국인도 개인도 팔고 기관이 받은 날. 값은 그날 실제 값(정규장 종가는 야후·다음 일치).
const both = { tradingDay: '2026-12-24', totalTickers: 20, foreignNet: -339200000000, topForeignSell: [
  { ticker: '000660', foreignerNetBuy: -147496575000, institutionNetBuy: 454514675000, individualNetBuy: -300725975000, closePrice: 1178000 },
  { ticker: '005930', foreignerNetBuy: -95714433000, institutionNetBuy: 552612327900, individualNetBuy: -463690977000, closePrice: 183700 }] };
const bIn = { flow: both, names, prev: { '005930': 180800, '000660': 1177000 } };
const bs = buildStory('flow', bIn); const bt = bs?.scenes.map((x) => x.say).join(' ') ?? '';
check(/1조 76억/.test(bt) && /7,644억/.test(bt) && /2,432억/.test(bt) && /1조 71억/.test(bt), '[18] 판 돈 합 · 개인 · 외국인 · 기관');
check(/삼성전자는 1\.6% 올랐고, SK하이닉스는 0\.1% 올랐습니다/.test(bt), '[18] 등락은 정규장 종가로');
check(bothSoldStory({ ...both, topForeignSell: both.topForeignSell.map((x) => ({ ...x, institutionNetBuy: 1e11 })) }, bIn) === null, '[18] 기관이 거의 다 받지 않았으면 안 만든다');
check(bothSoldStory(flow, { names, prev }) === null && buildStory('flow', { flow, names, prev }).id === f.id, '[18] 개인이 받은 날은 앞 이야기 그대로');
check(/못|내렸/.test(bothSoldStory(both, { ...bIn, prev: { '005930': 190000, '000660': 1177000 } }).scenes[2].say), '[18] 내린 종목은 내렸다고 말한다');
// [20] 12/26: 올해 오른 폭이 며칠에 몰렸나. 큰 날 여섯은 실제 등락, 나머지 날은 끝 값(4,214.17 → 5,246.43)이 맞게 고르게 채운 것.
const bigDays = { '2026-03-04': -0.1206, '2026-03-05': 0.0963, '2026-04-01': 0.0844, '2026-06-23': -0.0999, '2026-07-28': -0.1084, '2026-07-31': 0.1791 };
const yearOf = (big) => { const ds = []; for (let t = Date.parse('2026-01-02'); t <= Date.parse('2026-12-24'); t += 864e5) if (![0, 6].includes(new Date(t).getUTCDay())) ds.push(new Date(t).toISOString().slice(0, 10)); const rest = ds.length - Object.keys(big).length, g = (5246.43 / 4214.17 / Object.values(big).reduce((a, r) => a * (1 + r), 1)) ** (1 / rest); let v = 4214.17; return [['2025-12-30', v], ...ds.map((x) => [x, v *= x in big ? 1 + big[x] : g])]; };
const best = bestDaysStory(yearOf(bigDays)); const bd = best?.scenes.map((x) => x.say).join(' ') ?? '';
check(/12월 24일까지 24% 올랐/.test(bd) && /17\.9%/.test(bd) && /9\.6%/.test(bd) && /8\.4%/.test(bd) && /11% 하락/.test(bd), '[20] 24% · 큰 3일 · 빼면 11% 하락');
check(/76% 상승/.test(bd), '[20b] 많이 내린 3일을 뺀 값도 함께 말한다(한쪽만 말하지 않는다)');
check(/3월 5일/.test(bd) && /바로 전날/.test(bd) && /12\.1%/.test(bd), '[20c] 많이 오른 날이 가장 많이 내린 날의 다음 날');
check(!/팔지|들고 있|놓치/.test(bd), '[20d] 어떻게 하라고 말하지 않는다');
check(/그동안 거래일은 \d+일/.test(bd) && !/올해 거래일은/.test(bd), '[20f] 아직 남은 해의 거래일 수를 한 해 전체라고 하지 않는다');
{ const { '2026-03-05': up, ...o } = bigDays; check(bestDaysStory(yearOf({ ...o, '2026-05-21': up })) === null, '[20e] 바로 다음 날이 아니면 안 만든다'); }
check(bestDaysStory(yearOf({ ...bigDays, '2026-07-31': 0.03 })) === null, '[20e] 사흘을 빼도 오른 해면 안 만든다');
check(bestDaysStory(yearOf(bigDays).slice(1)) === null, '[20e] 지난해 마지막 종가가 없으면 안 만든다');
const ALL = [f, d, inf, jobs, ...(bs ? [bs] : []), ...(best ? [best] : [])];
for (const it of ALL) {
  check(it.scenes.length === 4 && it.scenes.every((s) => s.hook.length <= 13), `[8] ${it.id} 장면 넷·훅 한 줄`);
  check(!/사세요|파세요|매수하|매도하세요/.test(it.scenes.map((s) => s.say).join('')) && it.title.length <= 38, `[9] ${it.id} 권유 없음·제목 길이`);
  check(it.scenes.map((s) => s.say).join('').length >= 130, `[10] ${it.id} 분량`);
}
// [15] 12/23 지적: 화면의 9,114−7,397 은 1,717 인데 1,716 이라고 했다(반올림 전 값으로 뺐다) → 시청자가 보는 숫자끼리 맞아야 한다.
{
  const { assertSums } = await import('./data-short.mjs');
  for (const it of ALL) { check(it.sums?.length >= 4, `[15] ${it.id} 셈 ${it.sums?.length}개를 적어 둔다`); let e = ''; try { assertSums(it); } catch (x) { e = x.message; } check(!e, `[15] ${it.id} 보이는 숫자끼리 맞는다 ${e}`); }
  const broke = (it, from, to) => { try { assertSums({ ...it, scenes: it.scenes.map((s) => ({ ...s, say: s.say.replace(from, to) })) }); return false; } catch { return true; } };
  check(broke(d, '1,717', '1,716') && broke(f, '7,313억', '7,314억'), '[15] 틀린 셈이면 만들지 않는다');
  // 여러 값으로: 어떤 종가에서도 맞아야 한다
  let bad = 0; for (let k = 0; k < 400; k++) { const hi = 3000 + ((k * 7919) % 700000) / 100, last = hi * (0.45 + ((k * 104729) % 380) / 1000), lo = last * (0.8 + ((k * 31) % 150) / 1000); const st = drawdownStory([['2026-06-01', hi * 0.9], ['2026-06-22', hi], ['2026-07-01', hi * 0.95], ['2026-08-01', hi * 0.94], ['2026-09-01', hi * 0.93], ['2026-11-25', lo], ['2026-12-22', last]]); if (!st) continue; try { assertSums(st); } catch { bad++; } }
  check(bad === 0, `[15] 임의의 종가 400가지 중 어긋남 ${bad}`);
}
// [11] 12/23 지적: 다 그려진 그래프가 10초씩 서 있었다 → 문장마다 움직인다. 실제로 그려서 0.5초마다 화면이 바뀌는지 잰다.
{
  const { sentenceStarts } = await import('./data-chart.mjs'); const { createHash } = await import('crypto');
  const A = (t) => ({ characters: [...t], character_start_times_seconds: [...t].map((_, i) => i * 0.15) });
  check(JSON.stringify(sentenceStarts(A('가 4.6% 나. 다라? 마')).map((x) => +x.toFixed(2))) === '[0,1.5,2.1]', '[11a] 문장 시작(소수점은 문장 끝이 아니다)');
  let chromium = null; try { ({ chromium } = await import('playwright')); await (await chromium.launch()).close(); } catch { chromium = null; }
  if (!chromium) console.log('  SKIP  [11] 브라우저 없음(CI)');
  else {
    const b = await chromium.launch(); const page = await b.newPage({ viewport: { width: 1080, height: 830 } });
    for (const it of ALL) for (const [i, s] of it.scenes.entries()) {
      const D = s.say.length * 0.15; const T = sentenceStarts(A(s.say)); await page.setContent(s.chart(T, D));
      let prev0 = '', still = 0, worst = 0; for (let t = 0; t < D; t += 0.5) { await page.evaluate((x) => window.setT(x), t); const h = createHash('md5').update(await page.screenshot()).digest('hex'); still = h === prev0 ? still + 0.5 : 0; worst = Math.max(worst, still); prev0 = h; }
      const out = await page.evaluate(() => { const bad = []; for (const e of document.querySelectorAll('text,.num,#note,#ask,#k,.src')) { if (getComputedStyle(e).opacity === '0' || e.closest('#flash') || !e.textContent) continue; const r = document.createRange(); r.selectNodeContents(e); const q = e.tagName === 'text' ? e.getBoundingClientRect() : r.getBoundingClientRect(); if (q.left < 88 || q.right > 932 || q.top < 0 || q.bottom > 830) bad.push(`${e.textContent.slice(0, 14)} ${Math.round(q.left)}~${Math.round(q.right)} ${Math.round(q.bottom)}`); } return bad; });
      // 세는 동안에도 단위가 있다(12/23: 끝은 '17만 8천 명' 인데 도중엔 '78' 이 떴다)
      if (it.id.startsWith('jobs')) { const odd = await page.evaluate((D) => { const out = new Set(); for (let t = 0; t <= D; t += 0.1) { window.setT(t); for (const e of document.querySelectorAll('[id^=t]')) if (+getComputedStyle(e).opacity > 0.05 && !/^[+-]?(\d+만( \d천)?|\d+천) (명|개)$|^\d+\.\d%$/.test(e.textContent)) out.add(e.textContent); } return [...out].slice(0, 4); }, D); check(!odd.length, `[11c] ${it.id} ${i + 1}번 이상한 숫자 ${odd.join(' ')}`); }
      // 큰 숫자와 표시 글이 겹치지 않는다(12/23: '9,114' 가 큰 숫자를 덮었다) — 장면 내내 0.5초마다 본다
      let hit = ''; for (let t = 0; t <= D && !hit; t += 0.5) hit = await page.evaluate((x) => { window.setT(x); const R = [...document.querySelectorAll('text,.num,#note,#ask,#k,.src')].filter((e) => !e.closest('#flash') && e.textContent && +getComputedStyle(e).opacity > 0.05).map((e) => { const r = document.createRange(); r.selectNodeContents(e); const q = e.tagName === 'text' ? e.getBoundingClientRect() : r.getBoundingClientRect(); const f = q.height * 0.16; return { n: e.textContent.slice(0, 12), l: q.left, r: q.right, t: q.top + f, b: q.bottom - f }; }).concat([...document.querySelectorAll('rect[id^=b]')].map((e) => { const q = e.getBoundingClientRect(); return { n: '기둥', l: q.left, r: q.right, t: q.top, b: q.bottom, col: 1 }; })); for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) { const a = R[i], b = R[j]; if (a.col && b.col) continue; if (a.l < b.r - 2 && b.l < a.r - 2 && a.t < b.b && b.t < a.b) return `${x}초 ${a.n} × ${b.n}`; } return ''; }, t);
      check(!hit, `[12b] ${it.id} ${i + 1}번 겹침 ${hit}`);
      if (it === jobs && i === 2) { const w = await page.evaluate((x) => { window.setT(x); return document.body.innerText; }, D); check(/기업 조사/.test(w) && /가구 조사/.test(w), '[17c] 일자리 수와 사람 수는 다른 조사라고 화면에 밝힌다'); }
      if (it === inf && i === 0) { const at = async (x) => page.evaluate((t) => { window.setT(t); return [...document.querySelectorAll('.num,#note,#flash div')].filter((e) => e.offsetParent && +getComputedStyle(e).opacity > 0.5).map((e) => e.textContent).join(' | '); }, x); const a = await at(0), b = await at(1.05), c = await at(2.5); check(/9\.1%/.test(a) && /3\.7%/.test(b) && /싸졌을까/.test(c), `[16d] 0초 9.1% → 1초 3.7% → 2.5초 물음 (${a} / ${b} / ${c})`); }
      const seen = await page.evaluate((x) => { window.setT(x); return document.body.innerText.replace(/\s+/g, ' ') + ' ' + [...document.querySelectorAll('text')].map((e) => e.textContent).join(' '); }, D);
      for (const c of it.sums.filter((c) => c.screen === i)) check(seen.includes(c.shown), `[15b] ${it.id} 화면에 ${c.what} ${c.shown}`);
      check(worst <= 0.5, `[11] ${it.id} ${i + 1}번 장면 멈춘 시간 ${worst}초`); check(!out.length, `[12] ${it.id} ${i + 1}번 글자 안전영역 ${out.join(' / ')}`);
    }
    await b.close();
  }
}
{
  const { officialCloses } = await import('./data-short.mjs');
  const dm = [{ date: '2026-12-24 00:00:00', tradePrice: 1178000, prevClosingPrice: 1177000 }], yh = new Map([['2026-12-23', 1177000], ['2026-12-24', 1178000]]);
  const oc = officialCloses(dm, yh, '2026-12-24'); check(oc?.close === 1178000 && oc?.prev === 1177000, '[19] 두 곳이 같은 정규장 종가만 쓴다');
  check(officialCloses(dm, new Map([['2026-12-23', 1187000], ['2026-12-24', 1175000]]), '2026-12-24') === null, '[19] 시간외가 섞인 종가(네이버 12/24)와 다르면 안 만든다');
}
{
  const { readFileSync } = await import('fs'); const ev = readFileSync(new URL('../video/make-evergreen-short.mjs', import.meta.url), 'utf8');
  check(/item\.data \? mediaFilter\('0:v', 'v0', \{ motion: false, zoom: false \}\)/.test(ev), '[13] 숫자 편은 당긴 컷·밀기 없이');
  check(/item\.data \? \{ name: null, path: null \}/.test(ev), '[14] 숫자 편은 끝 카드 없음');
}
console.log(fail ? `\n${fail} FAIL` : '\nall PASS'); process.exit(fail ? 1 : 0);
