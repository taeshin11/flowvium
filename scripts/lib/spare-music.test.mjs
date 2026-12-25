#!/usr/bin/env node
/** spare-music.test.mjs — 지금 쓰는 곡으로 만든 예비만 낸다. 2026-12-25: 곡을 바꿨는데 미리 만들어 둔 36편은 옛 곡이었고, 그날 한 편이 나갈 뻔했다. */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import FF from 'ffmpeg-static';
import { musicOk, checkSpareVideo } from './spare-music.mjs';
import { staleRebakes } from './evergreen-check.mjs';
import { SAFE_VER, hookLines } from './shorts-layout.mjs';
const d = mkdtempSync(join(tmpdir(), 'spare-music-'));
try {
  writeFileSync(join(d, 'new.mp3'), ''); writeFileSync(join(d, 'SOURCES.json'), JSON.stringify({ 'new.mp3': { source: 's', license: 'CC BY 4.0', credit: '음악: x' } }));
  assert.equal(musicOk({ music: 'new.mp3' }, d), true, '지금 곡');
  assert.equal(musicOk({ music: null }, d), true, '음악 없는 편');
  assert.equal(musicOk({ music: 'old.mp3' }, d), false, '뺀 곡');
  assert.equal(musicOk({}, d), false, '무슨 곡인지 적혀 있지 않은 편');
  const item = { id: 'a', scenes: [{ hook: '훅 하나', say: '첫 대사입니다.' }] };
  const meta = { id: 'a', hooks: ['훅 하나'], bodies: ['첫 대사입니다.'], hookLines: [hookLines('훅 하나')], opening3s: {}, safeArea: SAFE_VER, music: 'old.mp3' };
  const o = { hasCache: () => true, canDraw: false };
  assert.equal(staleRebakes([{ dir: 'x', meta }], [item], { ...o, musicOk: (m) => musicOk(m, d) }).length, 1, '옛 곡이면 다시 만든다');
  assert.equal(staleRebakes([{ dir: 'x', meta: { ...meta, music: 'new.mp3' } }], [item], { ...o, musicOk: (m) => musicOk(m, d) }).length, 0, '새 곡이면 그대로');
  const mk = (f, a, extra = []) => spawnSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=64x64:d=6', '-f', 'lavfi', '-i', a, '-shortest', '-c:v', 'libx264', '-c:a', 'aac', ...extra, join(d, f)]);
  mk('ok.mp4', 'sine=f=440:d=6,volume=5dB', ['-metadata', 'comment=음악: x']); mk('quiet.mp4', 'sine=f=440:d=6,volume=-20dB');
  const lv = checkSpareVideo(join(d, 'ok.mp4'), { sec: 6, credit: '음악: x', lufs: null });
  assert.deepEqual(lv, [], '맞으면 문제 없음');
  assert.equal(checkSpareVideo(join(d, 'quiet.mp4'), { sec: 6, credit: '음악: x', lufs: -14 }).length, 2, '출처 없음 + 작은 소리');
  assert.equal(checkSpareVideo(join(d, 'ok.mp4'), { sec: 9, credit: '음악: x', lufs: null }).length, 1, '길이가 다르다');
  // 끝 카드가 본편보다 크게 튀면 잡는다(12/25 실측: 예비 편의 끝 카드가 3.7dB 컸다)
  const join2 = (f, db) => spawnSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=64x64:d=6', '-f', 'lavfi', '-i', 'sine=f=440:d=4,volume=0dB', '-f', 'lavfi', '-i', `sine=f=440:d=2,volume=${db}dB`, '-filter_complex', '[1:a][2:a]concat=n=2:v=0:a=1[a]', '-map', '0:v', '-map', '[a]', '-c:v', 'libx264', '-c:a', 'aac', '-metadata', 'comment=음악: x', join(d, f)]);
  join2('even.mp4', 1); join2('loud.mp4', 6);
  const J = { sec: 6, credit: '음악: x', lufs: null, bodySec: 4 };
  assert.deepEqual(checkSpareVideo(join(d, 'even.mp4'), J), []);
  assert.match(checkSpareVideo(join(d, 'loud.mp4'), J).join(), /끝 카드가 본편보다/);
  const pub = readFileSync(new URL('../video-publish.mjs', import.meta.url), 'utf8'), mkr = readFileSync(new URL('../video/make-evergreen-short.mjs', import.meta.url), 'utf8');
  assert.match(pub, /pickEvergreen\(\{[^\n]*musicOk\(s\.meta\)/, '발행이 곡을 본다');
  assert.match(mkr, /staleRebakes\([^\n]*musicOk/, '채우기가 옛 곡 편을 다시 만든다');
  assert.match(mkr, /music: musicBed/, '만든 편에 곡을 적는다');
} finally { rmSync(d, { recursive: true, force: true }); }
console.log('✅ spare-music 전부 통과');
