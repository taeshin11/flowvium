#!/usr/bin/env node
/** match-tail.test.mjs — 끝 광고 크기를 본편에 맞춘다. 2026-12-24(광고가 앞말보다 2.9dB 컸다, I1PqaZK0CYo). */
import { mkdtempSync, rmSync, readFileSync } from 'fs';
import { join } from 'path'; import { tmpdir } from 'os'; import { spawnSync } from 'child_process';
import ff from 'ffmpeg-static';
import * as L from './loudness.mjs'; import { audioArgs } from './shorts-layout.mjs';
let fail = 0; const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };
const d = mkdtempSync(join(tmpdir(), 'tail-'));
const mk = (n, db, s, amp = '') => { const f = join(d, n); spawnSync(ff, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=108x192:r=30', '-f', 'lavfi', '-i', `anoisesrc=c=pink:r=44100:a=0.5:seed=3${amp}`, '-t', String(s), '-af', `volume=${db}dB`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', ...audioArgs(), f]); return f; };
try {
  const body = [mk('a.mp4', -10, 4), mk('b.mp4', -10, 4)];
  for (const [n, db] of [['큰 광고', -2], ['작은 광고', -16], ['소리 없는 광고', -200]]) {
    const out = join(d, 'o.mp4'); const r = L.matchTail?.({ body, tail: mk('t.mp4', db, 3), out, workDir: d, extraOut: audioArgs() });
    if (db === -200) { check(r?.ok === false, `[2] ${n}: 못 맞춘다고 말한다 (${r?.reason})`); continue; }
    const after = r?.ok ? L.measure(['-i', out]).I : NaN, want = L.measure(['-i', body[0]]).I;
    check(Math.abs(after - want) < 1, `[1] ${n}: 본편 ${want.toFixed(1)} · 맞춘 뒤 ${after.toFixed(1)} LUFS`);
  }
  check(/matchTail\(\{ body: \[\.\.\.parts\]/.test(readFileSync(new URL('../video/make-shorts.mjs', import.meta.url), 'utf8')), '[3] make-shorts 가 쓴다');
} finally { rmSync(d, { recursive: true, force: true }); }
process.exit(fail ? 1 : 0);
