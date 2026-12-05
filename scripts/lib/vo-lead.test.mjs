#!/usr/bin/env node
/**
 * vo-lead.test.mjs — 첫 장면 대사 앞 무음을 0.02초만 남기고 자른다(12/05 사장님 "첫 3초 임팩트" — 소리는 0.0초부터).
 *   실측(12/4 쇼츠 5편): 0~0.05초 −73~−92dB, 0.1~0.15초에야 말 시작(Melo 앞 무음 약 0.12초).
 *   자른 만큼 자막 시각(alignment)도 당긴다 — 안 당기면 자막이 말보다 늦게 뜬다.
 */
import { spawnSync } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createRequire } from 'module';
import { leadCut, shiftAlignment, trimLead } from './vo-lead.mjs';
import { scanVo } from './vo-burst.mjs';

let fail = 0;
const ok = (m) => console.log(`  ✅ ${m}`);
const bad = (m) => { console.log(`  ❌ ${m}`); fail++; };

// [1] 앞 무음 창 수 → 자를 초. 말이 처음 −45dB 를 넘는 창에서 자른다(12/05: 0.02초 남기면 AAC 지연과 더해 0.05초).
{
  const db = [-90, -88, -80, -70, -60, -55, -50, -47, -46, -40, -20, -15, -12];   // 9창 무음 뒤 말
  const c = leadCut(db);
  Math.abs(c - 0.09) < 1e-9 ? ok(`[1] 무음 9창(0.09초) → ${c}초 자름`) : bad(`[1] ${c}`);
  leadCut([-20, -15]) === 0 ? ok('[1b] 처음부터 말이면 안 자른다') : bad(`[1b] ${leadCut([-20, -15])}`);
  leadCut(Array(200).fill(-90).concat([-10])) === 0.5 ? ok('[1c] 0.5초 넘게는 안 자른다(모르면 덜 자른다)') : bad(`[1c] ${leadCut(Array(200).fill(-90).concat([-10]))}`);
  leadCut(Array(30).fill(-90)) === 0 ? ok('[1d] 말이 없는 파일은 안 건드린다') : bad('[1d]');
}

// [2] 자막 시각 당기기 — 0 아래로는 안 간다
{
  const al = { characters: ['가', '나'], character_start_times_seconds: [0.05, 0.3], character_end_times_seconds: [0.3, 0.6] };
  const s = shiftAlignment(al, 0.1);
  (s.character_start_times_seconds[0] === 0 && Math.abs(s.character_start_times_seconds[1] - 0.2) < 1e-9 && Math.abs(s.character_end_times_seconds[1] - 0.5) < 1e-9 && al.character_start_times_seconds[1] === 0.3)
    ? ok('[2] 시각을 당기고 0 에서 멈춤 · 원본 안 바꿈') : bad(`[2] ${JSON.stringify(s)}`);
  shiftAlignment(null, 0.1) === null ? ok('[2b] 정렬 없으면 그대로') : bad('[2b]');
}

// [3] 실제 wav — 0.12초 무음 + 톤. 자른 뒤 첫 큰 소리 창이 0.03초 안, 길이도 그만큼 줄었다.
{
  const FF = createRequire(import.meta.url)('ffmpeg-static');
  const d = mkdtempSync(join(tmpdir(), 'volead-'));
  try {
    const p = join(d, 'a.wav');
    spawnSync(FF, ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=0.12', '-f', 'lavfi', '-i', 'sine=f=300:r=44100:d=0.8',
      '-filter_complex', '[0][1]concat=n=2:v=0:a=1', '-c:a', 'pcm_s16le', '-y', p]);
    const al = { characters: ['가'], character_start_times_seconds: [0.12], character_end_times_seconds: [0.9] };
    const r = trimLead(p, al);
    const db = scanVo(p).db;
    const first = db.findIndex((x) => x > -45);
    (r.cut > 0.1 && r.cut < 0.13 && first >= 0 && first <= 1 && Math.abs(r.alignment.character_start_times_seconds[0] - (0.12 - r.cut)) < 1e-9 && Math.abs(r.durationSec - (0.92 - r.cut)) < 0.02)
      ? ok(`[3] ${r.cut.toFixed(2)}초 자름 · 첫 소리 ${first * 10}ms · 길이 ${r.durationSec.toFixed(2)}초`) : bad(`[3] ${JSON.stringify({ cut: r.cut, first, dur: r.durationSec })}`);
  } finally { rmSync(d, { recursive: true, force: true }); }
}

console.log(fail ? `\n❌ ${fail}건 실패` : '\n✅ 전부 통과');
process.exit(fail ? 1 : 0);
