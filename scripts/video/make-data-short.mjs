#!/usr/bin/env node
/**
 * make-data-short.mjs — 우리 숫자·그래프로 만드는 쇼츠(2026-12-23). 대본·그래프는 lib/data-short, 음성·자막·합성은 make-evergreen-short 를 쓴다.
 *   올리지 않는다 — --out 폴더에 영상과 메타만 둔다. 숫자는 만들기 전에 다른 출처와 맞춰 보고, 어긋나면 만들지 않는다.
 *   node scripts/video/make-data-short.mjs --kind flow|drawdown --out <폴더>
 */
import { mkdirSync, writeFileSync, rmSync } from 'fs';
import ffmpegPath from 'ffmpeg-static';
import { join, resolve } from 'path';
import { spawnSync } from 'child_process';
import { chromium } from 'playwright';
import { ROOT } from '../lib/project-root.mjs';
import { flowStory, drawdownStory } from '../lib/data-short.mjs';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const kind = arg('--kind'), out = arg('--out') && resolve(arg('--out'));
if (!['flow', 'drawdown'].includes(kind) || !out) { console.error('--kind flow|drawdown --out <폴더>'); process.exit(2); }
const die = (m) => { console.error(`❌ ${m}`); process.exit(3); };
const get = async (u) => { const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20_000) }); if (!r.ok) die(`${new URL(u).host} HTTP ${r.status}`); return r.json(); };
const num = (s) => Number(String(s).replace(/[,+]/g, ''));
const near = (a, b, tol) => Math.abs(a - b) <= Math.abs(b) * tol;

let story, dataCheck;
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
  story = flowStory(flow, { names, prev }); dataCheck = `네이버 투자자별 수량 ${seen.join('·')} 일치`;
} else {
  const pages = await Promise.all([1, 2, 3].map((p) => get(`https://m.stock.naver.com/api/index/KOSPI/price?pageSize=60&page=${p}`)));
  const closes = pages.flat().map((r) => [r.localTradedAt, num(r.closePrice)]).sort((a, b) => a[0].localeCompare(b[0])).slice(-130);
  const y = (await get('https://query1.finance.yahoo.com/v8/finance/chart/%5EKS11?range=1y&interval=1d')).chart.result[0];
  const yc = new Map(y.timestamp.map((t, i) => [new Date(t * 1000 + 9 * 3600e3).toISOString().slice(0, 10), y.indicators.quote[0].close[i]]));
  let n = 0; for (const [d, c] of closes) { const v = yc.get(d); if (v == null) continue; n++; if (!near(c, v, 0.002)) die(`${d} 종가가 다르다: 네이버 ${c} · 야후 ${v.toFixed(2)}`); }
  if (n < closes.length * 0.9) die(`야후와 겹치는 날이 ${n}/${closes.length}일뿐이다`);
  story = drawdownStory(closes); dataCheck = `야후 종가 ${n}일 일치`;
}
if (!story) die('오늘 숫자로는 이 이야기가 안 된다 — 만들지 않는다');
console.log(`숫자 확인: ${dataCheck}`);

mkdirSync(join(out, 'charts'), { recursive: true });
const FPS = 30, MOVE = 12, HOLD = 20;   // 장면 길이는 음성이 정한다 — 움직임 뒤 멈춘 화면을 넉넉히 붙여 두고 합성이 자른다. MOVE = 천천히 다가가는 시간
const b = await chromium.launch();
try {
  const page = await b.newPage({ viewport: { width: 2160, height: 1188 } });
  const shoot = async (html, sec, dir, from) => {   // html 을 sec 초 동안 프레임으로
    await page.setContent(html); let n = from;
    for (let k = 0; k < Math.round(sec * FPS); k++) { await page.evaluate((t) => window.setT(t), k / FPS); await page.screenshot({ path: join(dir, `${String(n++).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 92 }); }
    return n;
  };
  for (const [i, s] of story.scenes.entries()) {
    const base = join(out, 'charts', `${story.id}-${i + 1}`); rmSync(base, { recursive: true, force: true }); mkdirSync(base, { recursive: true });
    let n = 0;
    if (s.cuts) { n = await shoot(s.html, 1.0, base, n); n = await shoot(s.cuts[0], 1.0, base, n); n = await shoot(s.cuts[1], MOVE, base, n); }
    else n = await shoot(s.html, MOVE, base, n);
    await page.setContent(s.html); s.stillFile = `${base}.jpg`; await page.screenshot({ path: s.stillFile, type: 'jpeg', quality: 92 });
    s.mediaFile = `${base}.mp4`;
    const r = spawnSync(ffmpegPath, ['-v', 'error', '-y', '-framerate', String(FPS), '-i', join(base, '%04d.jpg'), '-vf', `scale=1620:-2,tpad=stop_mode=clone:stop_duration=${HOLD}`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', s.mediaFile], { stdio: ['ignore', 'ignore', 'pipe'] });
    if (r.status !== 0) die(`그래프 ${i + 1} 영상 실패: ${String(r.stderr).slice(0, 160)}`);
    rmSync(base, { recursive: true, force: true }); delete s.html; delete s.cuts;
  }
} finally { await b.close(); }
const f = join(out, `${story.id}.json`);
writeFileSync(f, JSON.stringify({ ...story, data: true, dataCheck }, null, 2));
// 우리가 그린 그림이라 워터마크 자르기(TRIM)는 끈다.
const r = spawnSync(process.execPath, [resolve(ROOT, 'scripts/video/make-evergreen-short.mjs'), '--item-file', f], { cwd: ROOT, stdio: 'inherit', timeout: 30 * 60_000,
  env: { ...process.env, SHORTS_EVERGREEN_DIR: out, SHORTS_TRIM_BOTTOM: '0', SHORTS_TRIM_TOP: '0', SHORTS_TRIM_SIDE: '0', SHORTS_LAYOUT: 'classic' } });
process.exit(r.status ?? 1);
