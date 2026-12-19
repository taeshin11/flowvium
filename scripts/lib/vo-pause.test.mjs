#!/usr/bin/env node
/**
 * vo-pause.test.mjs — 문장 사이 쉼을 0.18~0.30초로, 불규칙하게(12/19 사장님 지시 1·2 "간격 120–300ms 불규칙 · auto-editor --margin 0.1s", Mac mini2 경유).
 *
 * 왜(12/19 실측, Gemini 감독 메모 판 3쌍): 대사 안 쉼 0.12~0.87초 — 0.5초 넘는 쉼이 6편 중 5편. 쇼츠에서 0.6~0.9초 침묵은 늘어진다.
 * 규칙:
 *   - 말 **사이** 쉼만(첫 말 앞·끝 말 뒤는 그대로 — 앞은 vo-lead 가, 장면 사이 숨은 그대로 둔다).
 *   - 0.35초 넘는 쉼만 줄인다. 새 길이는 0.18~0.30초 사이에서 쉼마다 다르게(같은 입력이면 같은 결과 — 다시 돌려도 같은 편).
 *   - 쉼 한가운데를 들어낸다(앞뒤 숨 끝·말 시작은 남는다). 판정은 vo-lead·vo-burst 와 같은 10ms RMS −45dB.
 *   - 들어낸 만큼 자막 글자 시각을 당긴다 — 소리와 자막이 어긋나면 안 된다.
 * 실제 wav 로 확인한다(ffmpeg 로 말 대신 사인파·쉼은 무음).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { pausePlan, remapTime, tightenPauses } from './vo-pause.mjs';
import { scanVo } from './vo-burst.mjs';

let fail = 0;
const ok = (m) => console.log(`  ✅ ${m}`);
const bad = (m) => { console.log(`  ❌ ${m}`); fail++; };
const FF = createRequire(import.meta.url)('ffmpeg-static');

// [1] 순수 계획 — 10ms 창. 앞 0.2초 무음 · 말 1초 · 쉼 0.8초 · 말 1초 · 쉼 0.25초 · 말 1초 · 뒤 0.5초 무음
{
  const seg = (sec, v) => Array(Math.round(sec * 100)).fill(v);
  const db = [...seg(0.2, -90), ...seg(1, -20), ...seg(0.8, -90), ...seg(1, -20), ...seg(0.25, -90), ...seg(1, -20), ...seg(0.5, -90)];
  const p = pausePlan(db, { seed: 'a' });
  (p.length === 1 && Math.abs(p[0].from - (1.2 + p[0].keep / 2)) < 0.011 && p[0].keep >= 0.18 && p[0].keep <= 0.30 && Math.abs((p[0].to - p[0].from) - (0.8 - p[0].keep)) < 0.011)
    ? ok(`[1] 0.8초 쉼만 ${p[0].keep.toFixed(2)}초로(가운데 ${p[0].from.toFixed(2)}~${p[0].to.toFixed(2)} 들어냄) · 0.25초 쉼·앞뒤 무음은 그대로`) : bad(`[1] ${JSON.stringify(p)}`);
  const many = [...seg(0.1, -20)]; for (let k = 0; k < 8; k++) many.push(...seg(0.6, -90), ...seg(0.5, -20));
  const keeps = pausePlan(many, { seed: 'b' }).map((x) => x.keep);
  (keeps.length === 8 && keeps.every((k) => k >= 0.18 && k <= 0.30) && new Set(keeps.map((k) => k.toFixed(2))).size >= 4)
    ? ok(`[1b] 쉼마다 다른 길이: ${keeps.map((k) => k.toFixed(2)).join(' ')}`) : bad(`[1b] ${keeps}`);
  JSON.stringify(pausePlan(many, { seed: 'b' })) === JSON.stringify(pausePlan(many, { seed: 'b' })) ? ok('[1c] 같은 입력이면 같은 결과') : bad('[1c]');
}
// [2] 시각 옮기기 — 들어낸 구간 뒤는 그만큼 당기고, 구간 안은 구간 시작으로
{
  const cut = [{ from: 1.5, to: 2.0 }, { from: 3.0, to: 3.2 }];
  (remapTime(1.0, cut) === 1.0 && Math.abs(remapTime(2.5, cut) - 2.0) < 1e-9 && Math.abs(remapTime(1.7, cut) - 1.5) < 1e-9 && Math.abs(remapTime(4.0, cut) - 3.3) < 1e-9)
    ? ok('[2] 1.0→1.0 · 1.7→1.5 · 2.5→2.0 · 4.0→3.3') : bad(`[2] ${[1.0, 1.7, 2.5, 4.0].map((t) => remapTime(t, cut))}`);
}
// [3] 실제 wav — 줄어든 길이·남은 쉼·자막 시각
{
  const dir = mkdtempSync(join(tmpdir(), 'vo-pause-'));
  const wav = join(dir, 'v.wav');
  // 0.1 무음 · 1.0 소리 · 0.8 무음 · 1.0 소리 · 0.3 무음
  const r = spawnSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=220:sample_rate=24000:d=3.2', '-af',
    "volume='if(between(t,0.1,1.1)+between(t,1.9,2.9),0.5,0)':eval=frame", '-ac', '1', '-c:a', 'pcm_s16le', wav]);
  if (r.status !== 0) bad(`[3] 시험 wav 못 만듦 ${r.stderr}`);
  const chars = ['가', '나'];
  const align = { characters: chars, character_start_times_seconds: [0.1, 1.9], character_end_times_seconds: [1.1, 2.9] };
  const out = tightenPauses(wav, align, { seed: 's' });
  const after = scanVo(wav).db;
  const runs = []; let c = 0, seen = false;
  for (const v of after) { if (v > -45) { if (seen && c) runs.push(c / 100); c = 0; seen = true; } else if (seen) c++; }
  const mid = runs[0];
  (out.removed > 0.45 && out.removed < 0.65 && mid >= 0.17 && mid <= 0.32 && Math.abs(out.durationSec - (3.2 - out.removed)) < 0.02)
    ? ok(`[3] 0.8초 쉼 → ${mid.toFixed(2)}초 · ${out.removed.toFixed(2)}초 들어냄 · 길이 ${out.durationSec.toFixed(2)}초`) : bad(`[3] removed=${out.removed} mid=${mid} dur=${out.durationSec} runs=${runs}`);
  const s2 = out.alignment.character_start_times_seconds[1];
  Math.abs(s2 - (1.9 - out.removed)) < 0.011 ? ok(`[3b] 둘째 글자 시각 1.90 → ${s2.toFixed(2)}초(들어낸 만큼)`) : bad(`[3b] ${s2}`);
  const first = after.findIndex((v) => v > -45) / 100;
  Math.abs(first - 0.1) < 0.02 ? ok('[3c] 첫 말 앞 무음은 그대로') : bad(`[3c] 첫 말 ${first}`);
  // 다시 돌려도 더 줄지 않는다(이미 0.35초 아래)
  const again = tightenPauses(wav, out.alignment, { seed: 's' });
  again.removed === 0 ? ok('[3d] 두 번 돌려도 그대로') : bad(`[3d] ${again.removed}`);
  rmSync(dir, { recursive: true, force: true });
}
// [4] 연결 — make-shorts·make-evergreen-short 가 TTS 뒤·잡음 관문 앞에서 장면마다 부른다
{
  const { readFileSync } = await import('node:fs');
  for (const f of ['make-shorts', 'make-evergreen-short']) {
    const s = readFileSync(new URL(`../video/${f}.mjs`, import.meta.url), 'utf8');
    const a = s.indexOf('tightenPauses('), b = s.indexOf('assertNoVoBurst(');
    (a > 0 && b > a) ? ok(`[4] ${f}: TTS 뒤·잡음 관문 앞`) : bad(`[4] ${f} 연결 안 됨(${a}, ${b})`);
  }
}
console.log(fail ? `\n❌ ${fail}개 실패` : '\n✅ 모두 통과');
process.exit(fail ? 1 : 0);
