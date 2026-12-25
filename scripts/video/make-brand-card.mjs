#!/usr/bin/env node
/**
 * make-brand-card.mjs — 수치 없는 FLOWVIUM 끝 카드(쇼츠·긴 영상)와, 이미 옛 카드가 붙은 상식 편의 바꿔 구운 사본(12/23).
 *   스위치(BRAND_CARD_ONLY=1)를 켜기 전엔 아무 데도 쓰이지 않는다. 원본은 건드리지 않는다.
 *   node scripts/video/make-brand-card.mjs            카드 둘
 *   node scripts/video/make-brand-card.mjs --pool     상식 편 사본(없는 것만)
 *   node scripts/video/make-brand-card.mjs --pool --aisvi   AISVI 광고를 붙인 사본
 */
import { spawnSync } from 'child_process';
import { existsSync, renameSync, rmSync, mkdtempSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { tmpdir } from 'os';
import ffmpegPath from 'ffmpeg-static';
import { ROOT } from '../lib/project-root.mjs';
import { BRAND_CARD, AISVI_SHORT_AD } from '../lib/promo-card.mjs';
import { measure, normalize } from '../lib/loudness.mjs';
import { bedCredit } from '../lib/music-credit.mjs';
import { musicOk, checkSpareVideo, BGM_DIR } from '../lib/spare-music.mjs';
import { listSpares, evergreenDir, BRAND_VIDEO, AISVI_VIDEO } from '../lib/shorts-spare.mjs';
import { SAFE, audioArgs } from '../lib/shorts-layout.mjs';

const T = mkdtempSync(join(tmpdir(), 'brand-card-')); const env = { ...process.env, BRAND_CARD_ONLY: '1' };
const die = (m) => { console.error(`❌ ${m}`); process.exit(1); };
const info = (f) => { const e = String(spawnSync(ffmpegPath, ['-hide_banner', '-i', f], { encoding: 'utf8' }).stderr); const d = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(e); return { sec: d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0, size: /,\s(\d{3,4}x\d{3,4})[,\s]/.exec(e)?.[1], hz: /(\d+) Hz/.exec(e)?.[1] }; };
const run = (args, what) => { const r = spawnSync(process.execPath, args, { cwd: ROOT, env, encoding: 'utf8', timeout: 10 * 60_000 }); if (r.status !== 0) die(`${what}: ${String(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' | ').slice(0, 300)}`); };
const AD = process.argv.includes('--aisvi'), OUTV = AD ? AISVI_VIDEO : BRAND_VIDEO; const card = resolve(ROOT, AD ? AISVI_SHORT_AD : BRAND_CARD);
if (!process.argv.includes('--pool')) {
  const { chromium } = await import('playwright'); const png = join(T, 'panel.png'); const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1080, height: 806 } });
  await p.setContent(`<!doctype html><meta charset="utf-8"><style>*{margin:0;box-sizing:border-box}body{width:1080px;height:806px;background:radial-gradient(120% 90% at 50% 20%,#1d1b3a 0%,#0b0a1a 60%,#05070f 100%);font-family:'Apple SD Gothic Neo',sans-serif;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:${SAFE.top}px ${1080 - SAFE.right}px 0 ${SAFE.left}px;text-align:center}</style>
<div style="font-size:52px;font-weight:800;color:#c4b5fd">오늘 시장, 한눈에</div><div style="font-size:132px;font-weight:900;line-height:1.2;margin-top:18px">하루 5번</div><div style="font-size:92px;font-weight:900;color:#ffd400;line-height:1.2">시장 리포트</div>`);
  await p.screenshot({ path: png }); await b.close();
  const tmp = join(T, 'card.mp4'); env.AISVI_END_PHOTO = png;
  run([resolve(ROOT, 'scripts/video/make-outro-clip.mjs'), '--card', '--brand', 'flowvium', '--out', tmp], '쇼츠 카드');
  const c = info(tmp); if (!(c.sec >= 1.8 && c.sec <= 2.3) || c.size !== '1080x1920' || c.hz !== '44100') die(`쇼츠 카드 규격 ${JSON.stringify(c)}`);
  spawnSync('/bin/cp', [tmp, `${card}.tmp`]); renameSync(`${card}.tmp`, card); console.log('✅', BRAND_CARD, JSON.stringify(c));
  delete env.AISVI_END_PHOTO; run([resolve(ROOT, 'scripts/video/make-brief-ads.mjs'), '--brand', 'flowvium'], '긴 영상 광고'); console.log('✅ brief-ad-flowvium-brand', JSON.stringify(info(resolve(ROOT, 'assets/outro/brief-ad-flowvium-brand.mp4'))));
} else {
  if (!existsSync(card)) die('브랜드 카드부터 만든다'); let n = 0;
  for (const s of listSpares(evergreenDir()).filter((x) => !x.dir.endsWith('.part') && x.meta.promo === 'flowvium' && (AD ? musicOk(x.meta) : x.meta.card !== 'brand') && !existsSync(join(x.dir, OUTV)))) {
    const v = join(s.dir, 'shorts-ko.mp4'), I = info(v), old = info(resolve(ROOT, s.meta.card === 'brand' ? BRAND_CARD : 'assets/outro/flowvium-card.mp4')).sec; const body = I.sec - old;
    // 본편 길이는 메타 seconds 로 확인한다 — 카드 자리를 짐작으로 자르지 않는다.
    if (Math.abs(body - s.meta.seconds) > 0.35) { console.error(`⚠ ${s.meta.id}: 전체 ${I.sec} − 카드 ${old} ≠ 본편 ${s.meta.seconds} — 건너뛴다`); continue; }
    const out = join(T, 'v.mp4'), cut = s.meta.seconds;
    const r = spawnSync(ffmpegPath, ['-v', 'error', '-y', '-i', v, '-i', card, '-filter_complex', `[0:v]trim=0:${cut},setpts=PTS-STARTPTS,fps=30,format=yuv420p,setsar=1[a];[0:a]atrim=0:${cut},asetpts=PTS-STARTPTS[x];[1:v]fps=30,format=yuv420p,setsar=1[b];[1:a]aformat=channel_layouts=mono[y];[a][x][b][y]concat=n=2:v=1:a=1[v][o]`, '-map', '[v]', '-map', '[o]', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', ...audioArgs(), out], { encoding: 'utf8' });
    if (r.status !== 0) { console.error(`⚠ ${s.meta.id}: ${String(r.stderr).slice(0, 160)}`); continue; }
    // 광고 소리는 본편(이미 −14)에 그냥 붙이면 튄다 — 뉴스 쇼츠처럼 붙인 뒤 전체 음량을 다시 맞추고 잰다.
    if (AD) { const lo = join(T, 'l.mp4'); const n = normalize(out, lo, -14, { extraOut: ['-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', ...audioArgs()] }); const m = n.ok ? measure(['-i', lo]) : null; if (!m || Math.abs(m.I + 14) > 1.5) { console.error(`⚠ ${s.meta.id}: 음량 ${n.reason ?? m?.I}`); continue; } renameSync(lo, out); }
    const bad = checkSpareVideo(out, { bodySec: cut, sec: cut + info(card).sec, credit: s.meta.music ? bedCredit(join(BGM_DIR, s.meta.music)) : '', lufs: AD ? -14 : null });
    if (bad.length) { console.error(`⚠ ${s.meta.id}: ${bad.join(' / ')}`); continue; }
    spawnSync('/bin/cp', [out, join(s.dir, `${OUTV}.tmp`)]); renameSync(join(s.dir, `${OUTV}.tmp`), join(s.dir, OUTV)); n++;
  }
  console.log(`✅ 사본 ${n}편`);
}
rmSync(T, { recursive: true, force: true });
