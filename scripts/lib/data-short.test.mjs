#!/usr/bin/env node
/**
 * data-short.test.mjs — 우리 숫자로 만드는 쇼츠(2026-12-23). 기사 사진 없이 표·그래프만 쓴다.
 *   대본은 받은 숫자로 틀에 넣어 만든다(모델이 숫자를 지어낼 자리가 없다). 숫자가 이야기와 안 맞으면 그 편을 만들지 않는다.
 *   수급은 대형주 스무 종목 합계다 — '시장 전체' 라고 하지 않는다. 금액은 순매수 수량 × 종가라 '약' 을 붙인다.
 */
import { flowStory, drawdownStory, eok, numRo } from './data-short.mjs';
import { hookLines } from './shorts-layout.mjs';
let fail = 0; const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };
const flow = { tradingDay: '2026-12-22', totalTickers: 20, foreignNet: -861768481400, topForeignSell: [
  { ticker: '005930', foreignerNetBuy: -431113876800, institutionNetBuy: 49260379200, individualNetBuy: 336060936000, closePrice: 177600 },
  { ticker: '000660', foreignerNetBuy: -300238380000, institutionNetBuy: -55262610000, individualNetBuy: 347213880000, closePrice: 1170000 }] };
const names = { '005930': '삼성전자', '000660': 'SK하이닉스' }; const prev = { '005930': 186200, '000660': 1247000 };
const f = flowStory(flow, { names, prev });
const say = f.scenes.map((s) => s.say).join(' ');
check(eok(-431113876800) === '4,311억' && eok(683274816000) === '6,833억' && eok(1.25e12) === '1조 2,500억', '[1] 억 표기');
check(/8,618억/.test(say) && /7,314억/.test(say) && /6,833억/.test(say), '[2] 합계·두 종목·개인');
check(/4\.6%/.test(say) && /6\.2%/.test(say), '[2] 등락률은 전날 종가로');
check(/대형주 스무 종목/.test(say) && !/시장 전체|코스피에서/.test(say), '[3] 범위를 부풀리지 않는다');
check(/493억/.test(say) && /553억/.test(say) && f.scenes.at(-1).twist !== false, '[4] 기관이 갈린 것이 반전');
check(flowStory({ ...flow, foreignNet: 5e11 }, { names, prev }) === null, '[5] 외국인이 산 날이면 이 이야기를 안 만든다');
check(flowStory({ ...flow, topForeignSell: flow.topForeignSell.map((x) => ({ ...x, individualNetBuy: -1e10 })) }, { names, prev }) === null, '[5] 개인이 안 받았으면 안 만든다');
const closes = [['2026-06-01', 8000], ['2026-06-22', 9114.55], ['2026-09-01', 7000], ['2026-11-25', 4697.51], ['2026-12-22', 5173.41]];
const d = drawdownStory(closes); const ds = d.scenes.map((s) => s.say).join(' ');
check(/43%/.test(ds) && /76%/.test(ds) && /10%/.test(ds), '[6] 내린 폭 43 · 되돌릴 폭 76 · 저점에서 10');
check(/5,173으로/.test(ds) && numRo('4,697') === '4,697로' && numRo('4,700') === '4,700으로' && numRo('4,692') === '4,692로', '[6b] 숫자 읽는 소리에 맞는 로/으로');
check(/6월 22일/.test(ds) && /12월 22일/.test(ds) && /11월 25일/.test(ds), '[6] 날짜');
check(drawdownStory([['2026-06-01', 100], ['2026-12-22', 95]]) === null, '[7] 15% 넘게 안 빠졌으면 안 만든다');
for (const it of [f, d]) {
  check(it.scenes.length === 4 && it.scenes.every((s) => s.html.includes('</html>') && hookLines(s.hook).every((l) => l.length <= 11)), `[8] ${it.id} 장면 넷·그림·훅 두 줄 안`);
  check(!/사세요|파세요|매수하|매도하세요/.test(it.scenes.map((s) => s.say).join('')) && it.title.length <= 38, `[9] ${it.id} 권유 없음·제목 길이`);
  check(it.scenes.map((s) => s.say).join('').length >= 150, `[10] ${it.id} 분량`);
}
// [11] 12/23 첫 시험: 사진용 당긴 컷이 그래프 이름·숫자를 잘랐다 → 그래프는 스스로 움직이고(막대가 자라고 선이 그려진다) 자르지 않는다.
for (const it of [f, d]) {
  check(it.scenes.every((s) => /window\.setT/.test(s.html)), `[11] ${it.id} 그래프마다 시간 함수`);
  check(it.scenes[0].cuts?.length === 2, `[12] ${it.id} 첫 장면은 다른 화면 둘로 두 번 바뀐다(첫 3초)`);
}
{
  const { readFileSync } = await import('fs');
  const ev = readFileSync(new URL('../video/make-evergreen-short.mjs', import.meta.url), 'utf8');
  check(/item\.data \? mediaFilter\('0:v', 'v0', \{ motion: false, zoom: false \}\)/.test(ev), '[13] 숫자 편은 당긴 컷·밀기 없이 그대로 얹는다(밀기는 그래프 안에서 — 출처 줄이 잘리지 않게)');
}
console.log(fail ? `\n${fail} FAIL` : '\nall PASS'); process.exit(fail ? 1 : 0);
