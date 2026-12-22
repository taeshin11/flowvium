#!/usr/bin/env node
/**
 * make-data-short.mjs — 우리 숫자·그래프로 만드는 쇼츠(2026-12-23). 대본·그래프는 lib/data-short, 음성·자막·합성은 make-evergreen-short 를 쓴다.
 *   올리지 않는다 — --out 폴더에 영상과 메타만 둔다. 숫자는 만들기 전에 다른 출처와 맞춰 보고, 어긋나면 만들지 않는다.
 *   node scripts/video/make-data-short.mjs --kind flow|drawdown --out <폴더>
 */
import { mkdirSync, writeFileSync, renameSync, rmSync } from 'fs';
import ffmpegPath from 'ffmpeg-static';
import { join, resolve } from 'path';
import { spawnSync } from 'child_process';
import { ROOT } from '../lib/project-root.mjs';
import { buildStory } from '../lib/data-short.mjs';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const kind = arg('--kind'), out = arg('--out') && resolve(arg('--out'));
if (!['flow', 'drawdown'].includes(kind) || !out) { console.error('--kind flow|drawdown --out <폴더>'); process.exit(2); }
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
    prev[t.ticker] = num(tr[1].closePrice); names[t.ticker] = (await get(`https://m.stock.naver.com/api/stock/${t.ticker}/basic`)).stockName; seen.push(t.ticker);
  }
  input = { flow, names, prev }; dataCheck = `네이버 투자자별 수량 ${seen.join('·')} 일치`;
} else {
  const pages = await Promise.all([1, 2, 3].map((p) => get(`https://m.stock.naver.com/api/index/KOSPI/price?pageSize=60&page=${p}`)));
  const closes = pages.flat().map((r) => [r.localTradedAt, num(r.closePrice)]).sort((a, b) => a[0].localeCompare(b[0])).slice(-130);
  const y = (await get('https://query1.finance.yahoo.com/v8/finance/chart/%5EKS11?range=1y&interval=1d')).chart.result[0];
  const yc = new Map(y.timestamp.map((t, i) => [new Date(t * 1000 + 9 * 3600e3).toISOString().slice(0, 10), y.indicators.quote[0].close[i]]));
  let n = 0; for (const [d, c] of closes) { const v = yc.get(d); if (v == null) continue; n++; if (!near(c, v, 0.002)) die(`${d} 종가가 다르다: 네이버 ${c} · 야후 ${v.toFixed(2)}`); }
  if (n < closes.length * 0.9) die(`야후와 겹치는 날이 ${n}/${closes.length}일뿐이다`);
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
