#!/usr/bin/env node
/**
 * video-eye-at.test — 12/20 구성 원칙 게이트 "세 가지가 화면에 실제로 보이는가"(lib/story-arc).
 *   고르게 뽑은 8장으로는 훅·반전·결말 시각이 빠질 수 있다 → 그 시각 프레임을 더 뽑아 시간 순으로 섞는다.
 */
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';
import ffmpegPath from 'ffmpeg-static';
import { grabFrames } from './video-eye.mjs';

let fail = 0;
const ok = (m) => console.log(`  PASS  ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); fail++; };
const work = mkdtempSync(join(tmpdir(), 'eye-at-'));
const v = join(work, 'v.mp4');
spawnSync(ffmpegPath, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=320x568:d=10:r=10', '-pix_fmt', 'yuv420p', v]);

const f = grabFrames(v, 4, 10, [1.5, 6.2, 99]);
const ats = f.map((x) => x.at);
(ats.length === 6 && ats.includes(1.5) && ats.includes(6.2) && ats.every((t, i) => !i || t >= ats[i - 1]))
  ? ok(`[1] 지정 시각 프레임을 더해 시간 순(${ats.join('·')}) · 영상 밖 시각(99초)은 버림`) : bad(`[1] ${ats.join(',')}`);
const g = grabFrames(v, 4, 10);
g.length === 4 ? ok('[2] 지정 없으면 예전대로 4장') : bad(`[2] ${g.length}`);

console.log(fail ? `\n❌ ${fail}건 실패` : '\n✅ 전부 통과');
process.exit(fail ? 1 : 0);
