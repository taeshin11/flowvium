#!/usr/bin/env node
/**
 * shorts-beats.test.mjs — 정지 사진이 2초 넘게 그대로 있지 않다(12/19 사장님 지시 4 "정지 그림 zoompan ≤2초", Mac mini2 경유).
 *
 * 왜: 12/19 실측 — 쇼츠 장면 길이 5~20초(최근 16장면 중앙 10.6초). 첫 장면만 0~2.7초에 컷 셋이고,
 *   그 뒤와 2~4번 장면은 사진 한 장이 **움직임 없이** 끝까지(mediaFilter motion:false). 20초 정지 화면도 있었다.
 * 규칙: 정지 사진 장면은 2초 이하 마디로 나눠 마디마다 구도(원래·당긴·다른 높이)를 바꾸고, 마디 안에서도 천천히 다가간다.
 *   영상 클립(이미 움직임)은 건드리지 않는다. 첫 장면 0~2.7초 컷은 그대로.
 * 검사는 실제로 그려서 한다 — 0.1초마다 프레임을 뽑아, 어떤 2초 구간에도 화면 변화가 있는지·마디 안에서도 움직이는지.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { sceneMediaFilter } from './shorts-opening.mjs';

let fail = 0;
const ok = (m) => console.log(`  ✅ ${m}`);
const bad = (m) => { console.log(`  ❌ ${m}`); fail++; };
const FF = createRequire(import.meta.url)('ffmpeg-static');
const dir = mkdtempSync(join(tmpdir(), 'beats-test-'));
const img = join(dir, 'in.png');
spawnSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:d=1', '-frames:v', '1', img]);

/** 장면을 작게 그려 0.1초마다 프레임 차이(평균 절대차)를 돌려준다. */
function diffs(opt, dur) {
  const out = join(dir, `f-${Math.random().toString(36).slice(2)}.gray`);
  const r = spawnSync(FF, ['-v', 'error', '-y', '-loop', '1', '-t', String(dur), '-i', img,
    '-filter_complex', `${sceneMediaFilter('0:v', 'v0', { dur, ...opt })};[v0]fps=10,scale=54:96,format=gray[s]`, '-map', '[s]', '-f', 'rawvideo', out]);
  if (r.status !== 0) throw new Error(String(r.stderr).slice(0, 400));
  const buf = readFileSync(out); const px = 54 * 96; const n = Math.floor(buf.length / px);
  const d = [];
  for (let k = 1; k < n; k++) { let s = 0; for (let p = 0; p < px; p++) s += Math.abs(buf[k * px + p] - buf[(k - 1) * px + p]); d.push(s / px); }
  return d;   // d[k-1] = 프레임 k-1 → k (0.1초 간격)
}
/** 가장 길게 화면이 안 바뀐 시간(초). 0.3 넘는 평균 차이를 '바뀜'으로 본다. */
const longestHold = (d) => { let best = 0, run = 0; for (const x of d) { run = x > 0.3 ? 0 : run + 0.1; best = Math.max(best, run); } return Math.round(best * 10) / 10; };
/** 큰 컷(평균 차이 8 넘음) 횟수. */
const cuts = (d) => d.filter((x) => x > 8).length;

// [1] 2번째 이후 장면(정지 사진 12초) — 2초 넘게 멈춘 데가 없고 컷이 있다
{
  const d = diffs({ opening: false, still: true }, 12);
  const h = longestHold(d), c = cuts(d);
  (h <= 2.0 && c >= 5) ? ok(`[1] 12초 장면 — 최장 정지 ${h}초 · 컷 ${c}번`) : bad(`[1] 12초 장면 — 최장 정지 ${h}초 · 컷 ${c}번 (2초 이하·컷 5번 이상이어야)`);
}
// [2] 첫 장면 10초 — 0~2.7초 컷 뒤에도 2초 넘게 멈추지 않는다
{
  const d = diffs({ opening: true, still: true, motion: false }, 10);
  const h = longestHold(d.slice(27)), c = cuts(d.slice(27));
  (h <= 2.0 && c >= 3) ? ok(`[2] 첫 장면 2.7초 뒤 — 최장 정지 ${h}초 · 컷 ${c}번`) : bad(`[2] 첫 장면 2.7초 뒤 — 최장 정지 ${h}초 · 컷 ${c}번`);
  const early = cuts(d.slice(0, 29));
  early >= 2 ? ok(`[2b] 첫 3초 컷 ${early}번 그대로`) : bad(`[2b] 첫 3초 컷 ${early}번`);
}
// [3] 마디 안에서도 움직인다(컷 사이 프레임 차이가 0 이 아니다)
{
  const d = diffs({ opening: false, still: true }, 6);
  // 12/23: 문턱 0.3 은 그림이 오른쪽 아래로 흐르던 때(photo-zoom.test) 맞춘 값이다. 가운데로 다가가면 변화가 작다 —
  //   실제로 멈춘 그림을 재서(0 에 가깝다) 그보다 뚜렷이 큰 것을 '움직임' 으로 본다.
  const still = diffs({ opening: false, still: false }, 3), floor = Math.max(0.05, Math.max(...still) * 3);
  const moving = d.filter((x) => x > floor && x <= 8).length / d.filter((x) => x <= 8).length;
  console.log(`     멈춘 그림 최대 ${Math.max(...still).toFixed(3)} · 문턱 ${floor.toFixed(3)}`);
  moving > 0.8 ? ok(`[3] 컷 사이 프레임의 ${(moving * 100).toFixed(0)}% 가 움직인다`) : bad(`[3] 컷 사이 움직이는 프레임 ${(moving * 100).toFixed(0)}%`);
}
// [4] 영상 클립은 건드리지 않는다 — 필터에 split·컷이 없다
{
  const f = sceneMediaFilter('0:v', 'v0', { opening: false, still: false, dur: 12 });
  (!/split|enable=/.test(f)) ? ok('[4] 영상 클립 장면은 컷·밀기 없음') : bad(`[4] ${f}`);
}
// [5] 짧은 장면(1.5초)도 깨지지 않는다
{
  try { const d = diffs({ opening: false, still: true }, 1.5); d.length > 5 ? ok(`[5] 1.5초 장면 그려짐(${d.length + 1}프레임)`) : bad(`[5] 프레임 ${d.length}`); }
  catch (e) { bad(`[5] ${e.message}`); }
}
rmSync(dir, { recursive: true, force: true });
console.log(fail ? `\n❌ ${fail}개 실패` : '\n✅ 모두 통과');
process.exit(fail ? 1 : 0);
