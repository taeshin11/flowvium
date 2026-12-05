#!/usr/bin/env node
/**
 * opening-check.test.mjs — 완성 영상의 첫 3초를 잰다(12/05 사장님 "첫 3초에 임팩트" — 0초 화면 관문).
 *   종료코드가 아니라 산출물을 잰다: 0초 소리·0초 움직임·3초 안 컷 수·0초 화면 밝기·0.5초 위 띠 훅 글자.
 *   12/4 쇼츠 5편 실측: 소리 0.13~0.15초 시작, still 편 0~0.5초 움직임 0.00, 컷 1.03·2.03초(2번).
 */
import { spawnSync } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createRequire } from 'module';
import { judgeOpening, measureOpening } from './opening-check.mjs';

let fail = 0;
const ok = (m) => console.log(`  ✅ ${m}`);
const bad = (m) => { console.log(`  ❌ ${m}`); fail++; };
const good = { soundAt: 0.02, motion0: 0.8, cuts: [0.9, 1.8, 2.7], y0: 60, hookMax: 235 };

// [1] 판정 — 하나씩 어긋나면 그 이름이 나온다
{
  judgeOpening(good).length === 0 ? ok('[1] 다 맞으면 문제 없음') : bad(`[1] ${judgeOpening(good)}`);
  const cases = [
    ['소리', { soundAt: 0.14 }], ['소리', { soundAt: null }], ['움직임', { motion0: 0 }],
    ['컷', { cuts: [1.03] }], ['0초 화면', { y0: 5 }], ['훅', { hookMax: 40 }],
  ];
  for (const [name, d] of cases) {
    const p = judgeOpening({ ...good, ...d });
    p.some((x) => x.startsWith(name)) ? ok(`[1] ${JSON.stringify(d)} → ${p.join(' / ')}`) : bad(`[1] ${JSON.stringify(d)} → ${p}`);
  }
  judgeOpening({ ...good, cuts: [0.9, 3.4] }).some((x) => x.startsWith('컷')) ? ok('[1b] 3초 뒤 컷은 안 센다') : bad('[1b]');
}

// [2] 실제 영상 — 앞 0.14초 무음·정지 화면·컷 1번(12/4 같은 편) → 걸림 / 0초 소리·움직임·컷 3번·위 띠 글자 → 통과
{
  const FF = createRequire(import.meta.url)('ffmpeg-static');
  const d = mkdtempSync(join(tmpdir(), 'opchk-'));
  try {
    // 나쁜 편: 회색 정지(1.5초) → 다른 회색(2초), 소리는 0.14초 뒤
    const badMp4 = join(d, 'bad.mp4');
    spawnSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=270x480:r=30:d=1.5', '-f', 'lavfi', '-i', 'color=c=0x303030:s=270x480:r=30:d=2',
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=0.14', '-f', 'lavfi', '-i', 'sine=f=300:r=44100:d=3.36',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v];[2:a][3:a]concat=n=2:v=0:a=1[a]', '-map', '[v]', '-map', '[a]',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', badMp4]);
    const mb = measureOpening(badMp4, { hookFrac: 0.2 });
    const pb = judgeOpening(mb);
    (['소리', '움직임', '컷', '훅'].every((n) => pb.some((x) => x.startsWith(n)))) ? ok(`[2] 나쁜 편 걸림: ${pb.join(' / ')}`) : bad(`[2] ${JSON.stringify(mb)} → ${pb}`);
    // 좋은 편: 움직이는 시험 화면 4토막(0.9초씩 다른 색조) + 위 띠 흰 글자 + 0초부터 소리
    const goodMp4 = join(d, 'good.mp4');
    //   토막마다 밝기가 확 달라야 컷으로 잡힌다(색조만 돌리면 장면 점수가 안 오른다).
    const seg = (f) => `testsrc2=s=270x480:r=30:d=0.9${f}`;
    spawnSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', seg(''), '-f', 'lavfi', '-i', seg(',negate'), '-f', 'lavfi', '-i', seg(',vflip'), '-f', 'lavfi', '-i', seg(',vflip,negate'),
      '-f', 'lavfi', '-i', 'sine=f=300:r=44100:d=3.6',
      '-filter_complex', '[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0,drawbox=x=0:y=0:w=270:h=96:color=black:t=fill,drawbox=x=40:y=30:w=190:h=30:color=white:t=fill[v]',
      '-map', '[v]', '-map', '4:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', goodMp4]);
    const mg = measureOpening(goodMp4, { hookFrac: 0.2 });
    const pg = judgeOpening(mg);
    pg.length === 0 ? ok(`[2b] 좋은 편 통과 ${JSON.stringify(mg)}`) : bad(`[2b] ${JSON.stringify(mg)} → ${pg}`);
  } finally { rmSync(d, { recursive: true, force: true }); }
}

console.log(fail ? `\n❌ ${fail}건 실패` : '\n✅ 전부 통과');
process.exit(fail ? 1 : 0);
