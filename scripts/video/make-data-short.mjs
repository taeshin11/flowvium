#!/usr/bin/env node
/**
 * make-data-short.mjs — 우리 숫자·그래프로 만드는 쇼츠(2026-12-23). 대본·그래프는 lib/data-short, 음성·자막·합성은 make-evergreen-short 를 쓴다.
 *   올리지 않는다 — --out 폴더에 영상과 메타만 둔다. 숫자는 만들기 전에 다른 출처와 맞춰 보고, 어긋나면 만들지 않는다.
 *   node scripts/video/make-data-short.mjs --kind flow|drawdown|inflation|jobs|bestdays --out <폴더>
 */
import { mkdirSync, writeFileSync, renameSync, rmSync } from 'fs';
import ffmpegPath from 'ffmpeg-static';
import { join, resolve } from 'path';
import { spawnSync } from 'child_process';
import { ROOT } from '../lib/project-root.mjs';
import { buildStory, officialCloses } from '../lib/data-short.mjs';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const kind = arg('--kind'), out = arg('--out') && resolve(arg('--out'));
const KINDS = ['flow', 'drawdown', 'inflation', 'jobs', 'bestdays'];
if (!KINDS.includes(kind) || !out) { console.error(`--kind ${KINDS.join('|')} --out <폴더>`); process.exit(2); }
const die = (m) => { console.error(`❌ ${m}`); process.exit(3); };
const get = async (u) => { const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20_000) }); if (!r.ok) die(`${new URL(u).host} HTTP ${r.status}`); return r.json(); };
const num = (s) => Number(String(s).replace(/[,+]/g, ''));
const near = (a, b, tol) => Math.abs(a - b) <= Math.abs(b) * tol;

let input, dataCheck;
if (kind === 'flow') {
  const flow = await get(`${process.env.FLOWVIUM_BASE || 'http://localhost:3000'}/api/korea-flow`);
  const names = {}, prev = {}, seen = [];
  for (const t of (flow.topForeignSell ?? []).slice(0, 2)) {
    const tr = await get(`https://m.stock.naver.com/api/stock/${t.ticker}/trend?pageSize=2`);
    if (tr[0].bizdate !== flow.tradingDay.replaceAll('-', '')) die(`${t.ticker} 날짜가 다르다: 우리 ${flow.tradingDay} · 네이버 ${tr[0].bizdate}`);
    const close = num(tr[0].closePrice);
    for (const [k, q] of [['foreignerNetBuy', 'foreignerPureBuyQuant'], ['institutionNetBuy', 'organPureBuyQuant'], ['individualNetBuy', 'individualPureBuyQuant']])
      if (!near(t[k], num(tr[0][q]) * close, 0.01)) die(`${t.ticker} ${k} 가 네이버 수량×종가와 1% 넘게 다르다`);
    const dm = await fetch(`https://finance.daum.net/api/quote/A${t.ticker}/days?symbolCode=A${t.ticker}&page=1&perPage=5`, { headers: { 'user-agent': 'Mozilla/5.0', referer: `https://finance.daum.net/quotes/A${t.ticker}` }, signal: AbortSignal.timeout(20_000) }); if (!dm.ok) die(`finance.daum.net HTTP ${dm.status}`);
    const yr = (await get(`https://query1.finance.yahoo.com/v8/finance/chart/${t.ticker}.KS?range=1mo&interval=1d`)).chart.result[0];
    const oc = officialCloses((await dm.json()).data, new Map(yr.timestamp.map((x, i) => [new Date(x * 1000 + 9 * 3600e3).toISOString().slice(0, 10), yr.indicators.quote[0].close[i]])), flow.tradingDay); if (!oc) die(`${t.ticker} 정규장 종가가 다음·야후에서 다르다`);
    t.closePrice = oc.close; prev[t.ticker] = oc.prev; names[t.ticker] = (await get(`https://m.stock.naver.com/api/stock/${t.ticker}/basic`)).stockName; seen.push(t.ticker);
  }
  input = { flow, names, prev }; dataCheck = `네이버 투자자별 수량 ${seen.join('·')} · 정규장 종가 다음·야후 일치`;
} else if (kind === 'inflation' || kind === 'jobs') {
  // 두 공식 창구(FRED·미국 노동통계국)의 같은 계열을 맞춰 본다. 둘 다 원자료는 노동통계국이라, 옮겨 적기·시점 어긋남을 잡는 것이다.
  const { loadEnvLocal } = await import('../lib/llm-config.mjs'); loadEnvLocal(); const key = String(process.env.FRED_API_KEY ?? '').trim(); if (!key) die('FRED 키 없음');
  const fred = async (id, start) => (await get(`https://api.stlouisfed.org/fred/series/observations?series_id=${id}&api_key=${key}&file_type=json&observation_start=${start}`)).observations.filter((o) => o.value !== '.').map((o) => [o.date.slice(0, 7), Number(o.value)]);
  const y = new Date().getUTCFullYear(); const bls = async (ids, from) => { const r = await fetch('https://api.bls.gov/publicAPI/v1/timeseries/data/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seriesid: ids, startyear: String(from), endyear: String(y) }), signal: AbortSignal.timeout(30_000) }); const j = await r.json(); if (j.status !== 'REQUEST_SUCCEEDED') die(`BLS ${j.status}`); return Object.fromEntries(j.Results.series.map((s) => [s.seriesID, new Map(s.data.filter((d) => /^M(0\d|1[0-2])$/.test(d.period)).map((d) => [`${d.year}-${d.period.slice(1)}`, Number(d.value)]))])); };
  const same = (id, a, b) => { let n = 0; for (const [m, v] of a) { const w = b.get(m); if (w == null || Number.isNaN(w)) continue; n++; if (Math.abs(v - w) > 1e-6) die(`${id} ${m} 가 다르다: FRED ${v} · BLS ${w}`); } if (!b.has(a.at(-1)[0])) die(`${id} 최신 달(${a.at(-1)[0]})이 BLS 에 없다`); return n; };
  if (kind === 'inflation') { const cpi = await fred('CPIAUCNS', '2020-01-01'); const n = same('CPIAUCNS', cpi, (await bls(['CUUR0000SA0'], 2020)).CUUR0000SA0); input = { cpi }; dataCheck = `노동통계국 물가지수 ${n}달 일치`; }
  else {
    const S = { PAYEMS: 'CES0000000001', UNRATE: 'LNS14000000', UNEMPLOY: 'LNS13000000', CE16OV: 'LNS12000000', CLF16OV: 'LNS11000000' }; const B = await bls(Object.values(S), y - 1), F = {}; let n = 0;
    for (const [f, b] of Object.entries(S)) { F[f] = await fred(f, `${y - 1}-01-01`); n += same(f, F[f], B[b]); }
    const month = F.PAYEMS.at(-1)[0], prevMonth = F.PAYEMS.at(-2)[0]; if (!Object.values(F).every((x) => x.at(-1)[0] === month && x.at(-2)[0] === prevMonth)) die('계열마다 최신 달이 다르다');
    const ch = (k) => Math.round(F[k].at(-1)[1] - F[k].at(-2)[1]); input = { month, prevMonth, payChg: ch('PAYEMS'), u: F.UNRATE.at(-1)[1], uPrev: F.UNRATE.at(-2)[1], unemp: ch('UNEMPLOY'), emp: ch('CE16OV'), labor: ch('CLF16OV') }; dataCheck = `노동통계국 다섯 계열 ${n}개 값 일치`;
  }
} else {
  const whole = kind === 'bestdays';   // 한 해 전부: 하루라도 빠지면 이틀 치가 하루 등락으로 붙으므로 두 곳의 날짜가 똑같아야 한다
  const pages = await Promise.all((whole ? [1, 2, 3, 4, 5] : [1, 2, 3]).map((p) => get(`https://m.stock.naver.com/api/index/KOSPI/price?pageSize=60&page=${p}`)));
  let closes = pages.flat().map((r) => [r.localTradedAt.slice(0, 10), num(r.closePrice)]).sort((a, b) => a[0].localeCompare(b[0]));
  if (whole) { const y0 = closes.at(-1)[0].slice(0, 4), k = closes.findIndex((c) => c[0].slice(0, 4) === y0); if (k < 1) die('지난해 마지막 종가가 없다'); closes = closes.slice(k - 1); } else closes = closes.slice(-130);
  const y = (await get('https://query1.finance.yahoo.com/v8/finance/chart/%5EKS11?range=2y&interval=1d')).chart.result[0];
  const yc = new Map(y.timestamp.map((t, i) => [new Date(t * 1000 + 9 * 3600e3).toISOString().slice(0, 10), y.indicators.quote[0].close[i]]));
  let n = 0; for (const [d, c] of closes) { const v = yc.get(d); if (v == null) { if (whole) die(`${d} 종가가 야후에 없다`); continue; } n++; if (!near(c, v, 0.002)) die(`${d} 종가가 다르다: 네이버 ${c} · 야후 ${v.toFixed(2)}`); }
  if (n < closes.length * 0.9) die(`야후와 겹치는 날이 ${n}/${closes.length}일뿐이다`);
  if (whole) { const have = new Set(closes.map((c) => c[0])), odd = [...yc].filter(([d, v]) => v != null && d > closes[0][0] && d < closes.at(-1)[0] && !have.has(d)); if (odd.length) die(`${odd[0][0]} 이 네이버에 없다`); }
  input = { closes }; dataCheck = `야후 종가 ${n}일 일치`;
}
const story = buildStory(kind, input);
if (!story) die('오늘 숫자로는 이 이야기가 안 된다 — 만들지 않는다');
console.log(`숫자 확인: ${dataCheck}`);

mkdirSync(out, { recursive: true }); rmSync(join(out, `${story.id}.rejected`), { recursive: true, force: true });
const f = join(out, `${story.id}.json`), raw = join(out, `${story.id}-input.json`);
writeFileSync(raw, JSON.stringify({ kind, input }));
writeFileSync(f, JSON.stringify({ ...story, scenes: story.scenes.map(({ chart, ...x }) => x), data: true, dataCheck }, null, 2));
// 그래프 자리 y 420~1250(12/23 지적: 아래 3분의 1이 검고 그래프가 작았다). 우리 그림이라 워터마크 자르기는 끈다.
const say = story.scenes.map((x) => x.say).join(' '), done = join(out, story.id);
const { transcribeKo } = await import('../lib/tts-korean.mjs'); const { missingNumbers, extraNumbers } = await import('../lib/number-readback.mjs');
// 완성된 파일의 소리를 받아써 숫자를 하나씩 맞춰 본다. 음성은 부를 때마다 조금씩 달라서(12/23: 한 번은 '칠십육 칠 퍼센트') 어긋나면 새로 녹음한다 — 세 번까지, 그래도 어긋나면 쓰지 않는다.
let bad = [];
for (let take = 1; take <= 3; take++) {
  const r = spawnSync(process.execPath, [resolve(ROOT, 'scripts/video/make-evergreen-short.mjs'), '--item-file', f, '--draw', resolve(ROOT, 'scripts/lib/data-draw.mjs')], { cwd: ROOT, stdio: 'inherit', timeout: 30 * 60_000,
    env: { ...process.env, DATA_SHORT_INPUT: raw, SHORTS_EVERGREEN_DIR: out, SHORTS_HOOK_H: '420', SHORTS_MEDIA_H: '830', SHORTS_TRIM_BOTTOM: '0', SHORTS_TRIM_TOP: '0', SHORTS_TRIM_SIDE: '0', SHORTS_LAYOUT: 'classic' } });
  if (r.status !== 0) process.exit(r.status ?? 1);
  const wav = join(out, `${story.id}.wav`);
  const x = spawnSync(ffmpegPath, ['-v', 'error', '-y', '-i', join(done, 'shorts-ko.mp4'), '-vn', '-ac', '1', '-ar', '16000', wav], { encoding: 'utf8' }); if (x.status !== 0) die(`소리를 못 뽑았다: ${x.stderr}`);
  const heard = transcribeKo([wav])[0]; bad = [...missingNumbers(say, heard).map((n) => `${n} 안 들림`), ...extraNumbers(say, heard).map((n) => `${n} 더 들림`)];
  console.log(`[숫자 되듣기 ${take}] ${heard}`);
  if (!bad.length) { console.log(`[숫자 되듣기 ${take}] ✅ 숫자 ${(say.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).length}개 모두 그대로 들렸다`); process.exit(0); }
  console.log(`[숫자 되듣기 ${take}] ⚠ ${bad.join(' · ')}`); rmSync(`${done}.rejected`, { recursive: true, force: true }); renameSync(done, `${done}.rejected`);
}
die(`세 번 녹음해도 숫자가 대본과 다르게 들린다: ${bad.join(' · ')}`);
