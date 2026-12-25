#!/usr/bin/env node
/**
 * music-credit.test.mjs — 곡 출처가 영상 파일에 실려 설명란까지 간다. 2026-12-25 신설.
 * 왜: CC BY 곡은 설명란에 출처를 적어야 쓸 수 있다. 만드는 길이 다섯 갈래고 예비로 쌓아 둔 편은 며칠 뒤에 올라가므로,
 *   어느 곡인지를 파일 자체에 적고 모든 업로드가 지나는 lib/youtube 에서 읽어 넣는다.
 */
import { mkdtempSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import FF from 'ffmpeg-static';
import { licensedBeds } from './bgm-beds.mjs';
import { mixBgm } from './bgm-mix.mjs';
import { normalize } from './loudness.mjs';
import { audioArgs } from './shorts-layout.mjs';
let fail = 0;
const t = (name, ok, got) => { console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ` — ${JSON.stringify(got)}`}`); if (!ok) fail++; };
const { musicCredit } = await import('./music-credit.mjs');
const { uploadRequestBody } = await import('./youtube.mjs');

const dir = mkdtempSync(join(tmpdir(), 'music-credit-'));
const CREDIT = '음악: "Inspired" Kevin MacLeod (incompetech.com) · CC BY 4.0 https://creativecommons.org/licenses/by/4.0/ · 음량·길이 조절';
try {
  const bed = join(dir, 'a.wav'), v = join(dir, 'v.mp4'), out = join(dir, 'o.mp4'), fin = join(dir, 'f.mp4');
  spawnSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anoisesrc=d=5:c=pink:a=0.3', bed]);
  copyFileSync(bed, join(dir, 'b.wav'));
  spawnSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=64x64:d=8', '-f', 'lavfi', '-i', 'sine=f=220:d=8,volume=0.5,apulsator=hz=0.7', '-shortest', '-c:v', 'libx264', '-c:a', 'aac', '-ac', '1', v]);
  writeFileSync(join(dir, 'SOURCES.json'), JSON.stringify({ 'a.wav': { source: 'x', license: 'CC BY 4.0', credit: CREDIT }, 'b.wav': { source: 'x', license: 'CC BY 4.0' } }));
  const l = licensedBeds(dir);
  t('[1] 출처 표기가 조건인 곡은 표기 문구가 없으면 안 쓴다', l.beds.join() === 'a.wav' && l.skipped.join() === 'b.wav', l);
  const r = mixBgm({ input: v, bed, output: out, workDir: dir });
  t('[2] 섞은 영상 파일에 문구가 실린다', r.ok && musicCredit(out) === CREDIT, [r, musicCredit(out)]);
  const n = normalize(out, fin, -14, { extraOut: ['-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', ...audioArgs()] });
  t('[3] 최종 음량 단계를 지나도 남는다', n.ok && musicCredit(fin) === CREDIT, [n, musicCredit(fin)]);
  t('[4] 음악 없는 영상은 빈 문구', musicCredit(v) === '', musicCredit(v));
  const d = uploadRequestBody({ title: 'x #Shorts', description: '본문', musicCredit: CREDIT }).snippet.description;
  t('[5] 설명란에 한 번 들어간다', d.startsWith('본문') && d.split('Kevin MacLeod').length === 2, d);
  t('[6] 이미 적혀 있으면 겹치지 않는다', uploadRequestBody({ title: 'x', description: `본문\n${CREDIT}`, musicCredit: CREDIT }).snippet.description.split('Kevin MacLeod').length === 2);
  t('[7] 긴 설명도 5,000자 안에서 문구가 남는다', (() => { const x = uploadRequestBody({ title: 'x', description: '가'.repeat(4990), musicCredit: CREDIT }).snippet.description; return x.includes(CREDIT) && x.length <= 5000; })());
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log(fail ? `\n❌ ${fail}건 실패` : '\n✅ 전부 통과');
process.exit(fail ? 1 : 0);
