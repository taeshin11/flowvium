#!/usr/bin/env node
/** brief-visuals.test.mjs — 사진 없는 장의 화면(12/23). 틀린 종목 그래프 금지 · 글자가 칸을 넘지 않는다. 네트워크 안 씀. */
import { chromium } from 'playwright';
import { nameCandidates, exactStock, nameOk, parseSeries, indexFor, pinLast, parseIntraday, chapterCharts, highlight, factHtml, priceText, moversHtml } from './brief-visuals.mjs';
import { requires } from './test-env.mjs';
await requires({ paths: [chromium.executablePath()] });   // 화면을 그려 칸 넘침을 잰다 — 브라우저 없는 곳(CI)에서는 건너뛴다
let fail = 0; const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };
check(nameCandidates('같은 시각 LS에코에너지는 21.34%, 유니온은 20.04% 올랐습니다.').includes('LS에코에너지'), '[1] 조사를 떼고 이름을 찾는다');
const ac = (name, nationCode = 'KOR') => ({ items: [{ name: `RISE ${name}`, category: 'stock', code: '9', nationCode }, { name, category: 'stock', code: '1', reutersCode: '1', nationCode }] });
check(exactStock('삼성전자', ac('삼성전자')).code === '1' && exactStock('삼성', ac('삼성전자')) === null, '[2] 이름이 똑같을 때만');
check(!nameOk('대상', '수출 규제') && nameOk('대상', '대상 실적') && !nameOk('대신증권', '한국 증시') && nameOk('대신증권', '대신증권') && nameOk('엔비디아', '반도체'), '[3] 두 글자·증권사는 장 제목에 있을 때만');
const rows = Array.from({ length: 9 }, (_, i) => ({ localDate: `2026121${i}`, closePrice: 100 + i }));
check(parseSeries(rows, '2026-12-15').at(-1).d === '20261215', '[4] 다룬 장 뒤의 값은 안 쓴다'); check(parseSeries(rows.slice(0, 3), '2026-12-23') === null && parseSeries(null, '2026-12-23') === null, '[5] 5일 미만·빈 응답은 그래프 없음');
const src = { lookup: async (n) => ({ 삼성전자: { name: '삼성전자', code: 'a', nation: 'KOR' }, SK하이닉스: { name: 'SK하이닉스', code: 'b', nation: 'KOR' }, 대신증권: { name: '대신증권', code: 'c', nation: 'KOR' } })[n] ?? null, series: async () => parseSeries(rows, '2026-12-18') };
const cc = await chapterCharts({ heading: '반도체', sentences: ['코스피가 올랐습니다.', '삼성전자는 2% 올랐습니다.', '대신증권 연구원은 목표가를 유지했습니다.', 'SK하이닉스도 올랐습니다.'] }, src);
check(cc.map((x) => x?.name ?? '-').join() === '-,삼성전자,-,SK하이닉스', `[6] 문장이 말하는 종목 (${cc.map((x) => x?.name ?? '-').join()})`);
const c2 = await chapterCharts({ heading: '삼성전자 실적', sentences: ['비용이 늘 수 있습니다.', 'SK하이닉스 ADR이 4% 내렸습니다.'] }, src);
check(c2.map((x) => x?.name).join() === '삼성전자,삼성전자', `[6b] 장 제목의 종목만 이어 쓴다 · ADR 옆에 국내 주가를 두지 않는다 (${c2.map((x) => x?.name).join()})`);
const c3 = await chapterCharts({ heading: '비트코인', sentences: ['비트코인은 삼성전자의 연구 공개에 힘입어 6% 올랐습니다.', '삼성전자의 실적은 늘었습니다.'] }, src);
check(c3.map((x) => x?.name ?? '-').join() === '-,삼성전자', `[6c] 다른 것이 주어면 까닭으로 나온 종목은 안 그린다 (${c3.map((x) => x?.name ?? '-').join()})`);
check(priceText({ nation: 'HKG' }, 344.6) === 'HK$344.60' && priceText({ nation: 'XXX' }, 5) === '', '[6d] 통화를 모르면 값을 안 쓴다');
const mh = moversHtml([{ name: '나스닥', pct: -1.08 }, { name: '다우', pct: 0 }]); check(/▼ 1\.08%/.test(mh) && /0\.00%/.test(mh) && !/▲/.test(mh), '[6e] 하루 흐름이 없을 때 지수 등락 목록');
check(highlight('공모가 11,500원보다 115.65% 오른 <24,800원>') === '공모가 <b>11,500원</b>보다 <b>115.65%</b> 오른 &lt;<b>24,800원</b>&gt;', '[7] 숫자 강조 · 태그 막기');
check(/<b>1,795\.57대 1<\/b>/.test(highlight('1,795.57대 1의 경쟁률')), '[8] 경쟁률');
const Q = [{ code: 'KOSPI', name: '코스피' }, { code: 'KOSDAQ', name: '코스닥' }];
check(indexFor('코스피는 오르고 코스닥은 내렸다', Q, Q[1]).code === 'KOSPI' && indexFor('뉴욕증시가 내렸다', Q, Q[1]).code === 'KOSDAQ', '[10] 문장이 말한 지수');
check(pinLast(parseSeries(rows, '2026-12-18'), '2026-12-18', 7).at(-1).v === 7 && pinLast(parseSeries(rows, '2026-12-17'), '2026-12-18', 7).at(-1).v !== 7, '[11] 지수판과 같은 값');
const mins = Array.from({ length: 200 }, (_, i) => ({ localDateTime: `20261223${String(900 + i).padStart(4, '0')}00`, currentPrice: 100 + (i % 7) }));
const it = parseIntraday(mins, '2026-12-23', 98.8, -1.2); check(it[0].v > it.at(-1).v && it.at(-1).v === 98.8 && parseIntraday(mins.slice(0, 5), '2026-12-23', 98, -1) === null, '[12] 내린 날 썸네일 선은 내려간다');
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1920, height: 1080 } }); const base = '*{margin:0;box-sizing:border-box}body{width:1920px;height:1080px;font-family:"Apple SD Gothic Neo",sans-serif;position:relative;overflow:hidden}';
const long = '전날 두 종목이 각각 3.61%와 5.21% 급락해 악재가 먼저 반영되자 외국인과 기관의 저가매수세가 한꺼번에 유입되며 장 초반 상승 폭을 크게 키운 것으로 풀이됩니다.';
for (const chart of [null, { name: '유니온머티리얼', nation: 'KOR', pts: parseSeries(rows.map((r) => ({ ...r, closePrice: r.closePrice * 12345 })), '2026-12-18') }, { name: '어플라이드 머티어리얼즈', nation: 'USA', pts: parseSeries(rows, '2026-12-18') }]) {
  await p.setContent(factHtml({ heading: '삼성전자·SK하이닉스', sentence: long, chart, live: true, base, brand: '#4F8FBF' }));
  const bad = await p.evaluate(() => { const o = []; const t = document.querySelector('.s p').getBoundingClientRect(), s = document.querySelector('.s').getBoundingClientRect(); if (t.top < s.top - 1 || t.bottom > s.bottom + 1 || t.right > s.right + 1) o.push(`문장 ${Math.round(t.height)}px`); const c = document.querySelector('.c')?.getBoundingClientRect(); if (c) for (const e of document.querySelectorAll('.cn,.cv,.cd')) { const r = document.createRange(); r.selectNodeContents(e); if (r.getBoundingClientRect().right > c.right - 20) o.push(e.textContent); } return o; });
  check(!bad.length, `[9] ${chart?.name ?? '그래프 없음'} 칸 안에 든다 ${bad.join(' ')}`);
}
await b.close(); // [종가] 12/23 실측: 네이버 일별 '종가' 는 저녁 거래(넥스트레이드) 값으로 계속 바뀐다 — 문장은 180,800원인데 그래프는 181,100원 종가라고 나갔다.
{
  const V = await import('./brief-visuals.mjs'); const T = (c, x) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${x}`); if (!c) process.exitCode = 1; return c; };
  const st = V.exactStock('안랩', { items: [{ code: '053800', name: '안랩', typeCode: 'KOSDAQ', reutersCode: '053800', nationCode: 'KOR', category: 'stock' }] });
  T(V.yahooSymbol?.(st) === '053800.KQ' && V.yahooSymbol?.({ ...st, market: 'KOSPI', code: '005930' }) === '005930.KS' && V.yahooSymbol?.({ code: 'NVDA.O', nation: 'USA' }) === null, '[종가1] 한국 종목은 정규장 종가를 주는 곳(야후) 기호로');
  const day = (d) => Date.parse(`${d}T09:00:00+09:00`) / 1000; const rows = V.yahooDaily?.({ chart: { result: [{ meta: { gmtoffset: 32400 }, timestamp: ['2026-12-21', '2026-12-22', '2026-12-23'].map(day), indicators: { quote: [{ close: [185600, null, 180800] }] } }] } });
  T(JSON.stringify(rows) === JSON.stringify([{ localDate: '20261221', closePrice: 185600 }, { localDate: '20261223', closePrice: 180800 }]), '[종가2] 날짜는 현지, 빈 날은 건너뛴다');
  const real = globalThis.fetch, asked = []; const ts = Array.from({ length: 8 }, (_, i) => day(`2026-12-${16 + i}`));
  globalThis.fetch = async (u) => { asked.push(String(u)); return { ok: true, json: async () => (/yahoo/.test(u) ? { chart: { result: [{ meta: { gmtoffset: 32400 }, timestamp: ts, indicators: { quote: [{ close: [1, 2, 3, 4, 5, 6, 7, 180800] }] } }] } } : ts.map((_, i) => ({ localDate: `202612${16 + i}`, closePrice: 181100 }))) }; };
  const src = V.naverSource({ ua: 'x', lastDay: '2026-12-23', nowMs: Date.parse('2026-12-23T08:20:00Z') }); const p = await src.series({ code: '005930', nation: 'KOR', foreign: false, market: 'KOSPI' }); globalThis.fetch = real;
  T(p?.at(-1)?.v === 180800 && !asked.some((u) => /stock\.naver/.test(u)), '[종가3] 한국 종목 그래프는 정규장 종가로 끝난다');
}
console.log(fail ? `\n${fail} FAIL` : '\nall PASS'); process.exit(fail ? 1 : 0);
