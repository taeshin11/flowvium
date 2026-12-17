#!/usr/bin/env node
/**
 * yahoo-headers.test.mjs — 사이트가 Yahoo 에 보내는 헤더가 실제로 받아들여지는가(살아 있는 Yahoo 에 같은 헤더로 묻는다).
 *
 * 2026-12-17: capital-flows 의 Yahoo spark 가 8/19(로그 시작)부터 매 갱신 429 → 내내 Nasdaq 대체로 돌았다.
 *   같은 순간 'Mozilla/5.0' 은 200. Yahoo 는 Mac 데스크톱 크롬 전체 UA 를 거절한다(chart·spark·getcrumb 모두).
 *   대조군(짧은 UA)도 429 면 진짜 속도 제한이라 판정하지 않고 건너뛴다(77).
 *   거절은 연결 단위 확률이다(옛 UA: 새 연결 6번 중 4번 429, 한 연결 안에선 20번 모두 같은 답) — 그래서 매번 새 연결로 TRIES 번 묻는다.
 */
import { SKIP_CODE } from './test-env.mjs';
import { Agent, fetch as ufetch } from 'undici';
const { YAHOO_HEADERS } = await import('../../src/lib/yahoo-headers.ts');

let fail = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const bad = (m) => { console.log(`  ✗ ${m}`); fail++; };

const URLS = {
  spark: 'https://query1.finance.yahoo.com/v7/finance/spark?symbols=SPY&range=5d&interval=1d',
  chart: 'https://query1.finance.yahoo.com/v8/finance/chart/SPY?interval=1d&range=5d&events=div%7CcapitalGain',
  chart2: 'https://query2.finance.yahoo.com/v8/finance/chart/SPY?interval=1d&range=5d',
};
// 대조군은 사이트 헤더와 다른 것도 둔다 — 사이트 UA 와 같은 대조군 하나뿐이면 그 UA 가 막혀도 '속도 제한'으로 건너뛴다.
const CONTROLS = ['Mozilla/5.0', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'];
const status = async (url, headers) => {
  // 200 이어도 HTML(동의·차단 페이지)일 수 있다 — JSON 일 때만 200 으로 친다.
  try {
    const dispatcher = new Agent({ keepAliveTimeout: 1, pipelining: 0 });   // 새 연결 — 연결마다 판정이 다르다
    try {
      const r = await ufetch(url, { headers, signal: AbortSignal.timeout(8000), dispatcher });
      await r.arrayBuffer();
      return r.status === 200 && !/json/i.test(r.headers.get('content-type') ?? '') ? '200-비JSON' : r.status;
    } finally { await dispatcher.close(); }
  } catch { return null; }
};

const TRIES = 6, MIN_ANSWERS = 3;
let judged = 0;
for (const [name, url] of Object.entries(URLS)) {
  const controls = [];
  for (const ua of CONTROLS) controls.push(await status(url, { 'User-Agent': ua, Accept: 'application/json' }));
  const control = controls.includes(200) ? 200 : controls.join('/');
  if (control !== 200) { console.log(`  - [${name}] 대조군 ${control} — Yahoo 접속 불가·속도 제한, 판정 안 함`); continue; }
  const ours = [];
  for (let i = 0; i < TRIES; i++) ours.push(await status(url, YAHOO_HEADERS));
  // 답이 없는 연결(null: 네트워크 오류·8초 초과)은 거절도 수락도 아니다 — 거절(429·비JSON 등)만 실패로 센다.
  //   12/17 푸시 전 검사(테스트 377개 동시)에서 6번 중 3번이 무응답이라 통과할 헤더가 실패로 찍혔다.
  const answered = ours.filter((x) => x !== null), refused = answered.filter((x) => x !== 200);
  const shown = ours.map((x) => x ?? '무응답').join(' ');
  if (answered.length < MIN_ANSWERS && !refused.length) { console.log(`  - [${name}] 답이 ${answered.length}번뿐(${shown}) — 판정 안 함`); continue; }
  judged++;
  !refused.length ? ok(`[${name}] 사이트 헤더 새 연결 ${answered.length}/${TRIES}번 답 모두 200 (대조군 ${control})`)
    : bad(`[${name}] 사이트 헤더 거절 ${shown} — 대조군은 ${control}. UA: ${YAHOO_HEADERS['User-Agent']}`);
}

if (!judged) { console.log('\n⏭  Yahoo 에 닿지 않아 건너뜀'); process.exit(SKIP_CODE); }
console.log(fail ? `\n❌ ${fail}건 실패` : '\n✅ 전부 통과');
process.exit(fail ? 1 : 0);
