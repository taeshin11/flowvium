#!/usr/bin/env node
/**
 * photo-zoom.test.mjs — 사진 밀기(천천히 다가가기)가 **가운데**로 다가가는가(12/23).
 *   scale(프레임마다) 뒤의 crop 은 처음 크기로 자리를 잡아 왼쪽 위만 남겼다 — 다가갈수록 그림이 오른쪽 아래로 흘렀다(그래프 시험에서 발견).
 *   가운데 흰 점을 둔 그림을 실제로 돌려, 처음과 끝에 점이 어디 있는지 잰다. 출처 글자가 밝은 사진 위에서도 읽히는지도 잰다.
 */
import { spawnSync } from 'child_process'; import { mkdtempSync, rmSync } from 'fs'; import { tmpdir } from 'os'; import { join } from 'path';
import ffmpeg from 'ffmpeg-static';
// 가장자리 자르기를 끄고 잰다 — 위아래를 다르게 자르면 점이 가운데가 아니라서 다가갈 때 움직이는 게 맞다.
for (const k of ['BOTTOM', 'TOP', 'SIDE']) process.env[`SHORTS_TRIM_${k}`] = '0';
const { mediaFilter, SHORTS, shortsOverlayHtml } = await import('./shorts-layout.mjs');
let fail = 0; const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };
const T = mkdtempSync(join(tmpdir(), 'zoom-')); const img = join(T, 'a.png'), { W, H } = SHORTS, MH = SHORTS.media.height;
try {
  spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=0x303030:s=${W * 2}x${MH * 2}`, '-vf', `drawbox=x=${W - 100}:y=${MH - 100}:w=200:h=200:color=white:t=fill`, '-frames:v', '1', img]);
  const spot = (f, t) => {
    const r = spawnSync(ffmpeg, ['-v', 'error', '-loop', '1', '-t', '9', '-i', img, '-filter_complex', f, '-map', '[v]', '-ss', String(t), '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1e8 });
    const b = r.stdout; if (b.length !== W * H) throw new Error(String(r.stderr).slice(0, 200)); let n = 0, x = 0, y = 0; for (let i = 0; i < b.length; i++) if (b[i] > 200) { n++; x += i % W; y += Math.floor(i / W); } return { x: x / n, y: y / n, n };
  };
  for (const [name, motion] of [['느린 밀기', true], ['첫 장면', 'open'], ['첫 장면 push', 'openpush'], ['마디 밀기', { beat: { from: 0, len: 2 } }]]) {
    const f = mediaFilter('0:v', 'v', { motion, zoom: false }); const a = spot(f, 0), b = spot(f, name === '마디 밀기' ? 1.9 : 6);
    check(b.n > a.n * 1.05, `${name}: 다가간다(${a.n}→${b.n})`); check(Math.abs(b.x - a.x) <= 3 && Math.abs(b.y - a.y) <= 3, `${name}: 가운데 그대로 — 가로 ${(b.x - a.x).toFixed(0)} · 세로 ${(b.y - a.y).toFixed(0)}px`);
  }
  let chromium = null; try { ({ chromium } = await import('playwright')); await (await chromium.launch()).close(); } catch { chromium = null; }
  if (!chromium) console.log('  SKIP  출처 글자(브라우저 없음)');
  else for (const bg of ['#ffffff', '#111111']) {
    const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: W, height: H } }); await p.setContent(shortsOverlayHtml({ hook: '훅', caption: '자막', credit: '출처- 공공누리/Wikimedia Commons' }));
    await p.addStyleTag({ content: `html{background:${bg}!important}` }); const q = await p.evaluate(() => { const r = document.querySelector('.credit').getBoundingClientRect(); return { x: Math.floor(r.left), y: Math.floor(r.top), width: Math.ceil(r.width), height: Math.ceil(r.height) }; });
    const f = join(T, 'c.png'); await p.screenshot({ path: f, clip: q }); await b.close();
    const px = spawnSync(ffmpeg, ['-v', 'error', '-i', f, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1e7 }).stdout; const s = [...px].sort((a, c) => a - c); const lum = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    // 글자(가장 밝은 쪽)와 바로 뒤 바탕(중앙값)의 대비 — 4.5 이상(읽을 수 있는 기준)
    const text = s[Math.floor(s.length * 0.985)], back = s[Math.floor(s.length * 0.4)], ratio = (lum(text) + 0.05) / (lum(back) + 0.05); check(ratio >= 4.5, `출처 글자 대비 ${ratio.toFixed(1)} (바탕 ${bg})`);
  }
} finally { rmSync(T, { recursive: true, force: true }); }
console.log(fail ? `\n${fail} FAIL` : '\nall PASS'); process.exit(fail ? 1 : 0);
