#!/usr/bin/env node
/**
 * vo-polish.test.mjs — 목소리 다듬기: highpass 80Hz → acompressor 2:1(12/19 사장님 지시 2, Mac mini2 경유).
 *   그 뒤 사슬(배경음 더킹 sidechaincompress · 최종 loudnorm -14)은 이미 있다(lib/bgm-mix · make-shorts 끝).
 *   룸톤 -60dB 는 안 넣는다 — 말 사이에는 늘 배경음(내레이션 −20dB)이 깔려 있어 -60dB 소리는 들리지 않는다.
 *   aecho 는 안 넣는다 — 귀로 확인할 수 없는 울림을 목소리에 더하는 일이라, 사람 청취 비교 전에는 켜지 않는다.
 * 규칙: 80Hz 아래 웅웅거림은 말소리보다 10dB 넘게 더 줄고, 말소리 크기(Gemini 실측 RMS −16dB·봉우리 −1.5dB 근처)에서는 압축이 실제로 걸리며(1.5~6dB),
 *   길이는 표본 하나까지 같다(자막 시각을 안 건드린다). 12/19: 처음 시험음(−31.5dB)은 문턱 아래라 압축이 안 걸린 것을 못 봤다 — 말소리 크기로 잰다.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { polishVoice, POLISH_AF } from './vo-polish.mjs';
import { readWav16 } from './gemini-tts.mjs';

let fail = 0;
const ok = (m) => console.log(`  ✅ ${m}`);
const bad = (m) => { console.log(`  ❌ ${m}`); fail++; };
const FF = createRequire(import.meta.url)('ffmpeg-static');
const dir = mkdtempSync(join(tmpdir(), 'vo-polish-'));
const tone = (f, name, vol) => { const p = join(dir, name); spawnSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=${f}:sample_rate=24000:d=2`, '-af', `volume=${vol}`, '-ac', '1', '-c:a', 'pcm_s16le', p]); return p; };
const rmsDb = (p) => { const { pcm } = readWav16(readFileSync(p)); let s = 0; for (const v of pcm) s += v * v; return 20 * Math.log10(Math.sqrt(s / pcm.length) / 32768); };

(/highpass=f=80/.test(POLISH_AF) && /acompressor=[^,]*ratio=2/.test(POLISH_AF) && POLISH_AF.indexOf('highpass') < POLISH_AF.indexOf('acompressor'))
  ? ok(`[1] 사슬: ${POLISH_AF}`) : bad(`[1] ${POLISH_AF}`);
{
  // 거르기는 문턱 아래(−31.5dB) 시험음으로 — 압축이 끼지 않게
  const lo = tone(40, 'lo.wav', 0.3), mid = tone(1000, 'mid.wav', 0.3);
  const [l0, m0] = [rmsDb(lo), rmsDb(mid)];
  const nLo = readWav16(readFileSync(lo)).pcm.length;
  polishVoice(lo); polishVoice(mid);
  const dLo = rmsDb(lo) - l0, dMid = rmsDb(mid) - m0;
  (dLo <= -10 && Math.abs(dMid) <= 1) ? ok(`[2] 40Hz ${dLo.toFixed(1)}dB · 1kHz ${dMid.toFixed(1)}dB — 웅웅거림만 준다`) : bad(`[2] 40Hz ${dLo.toFixed(1)} · 1kHz ${dMid.toFixed(1)}`);
  readWav16(readFileSync(lo)).pcm.length === nLo ? ok(`[3] 길이 그대로(${nLo} 표본)`) : bad(`[3] ${readWav16(readFileSync(lo)).pcm.length} ≠ ${nLo}`);
  // 압축은 말소리 크기(Gemini 실측 RMS −16dB 근처) 시험음으로
  const loud = tone(1000, 'loud.wav', 2.5); const L0 = rmsDb(loud); polishVoice(loud); const dL = rmsDb(loud) - L0;
  (dL <= -1.5 && dL >= -6) ? ok(`[2b] 말소리 크기(${L0.toFixed(1)}dB)에서 압축이 걸린다: ${dL.toFixed(1)}dB`) : bad(`[2b] ${L0.toFixed(1)} → ${dL.toFixed(1)}dB (−1.5~−6 이어야)`);
}
{
  const { readFileSync: r } = await import('node:fs');
  for (const f of ['make-shorts', 'make-evergreen-short']) {
    const s = r(new URL(`../video/${f}.mjs`, import.meta.url), 'utf8');
    const a = s.indexOf('polishVoice('), b = s.indexOf('assertNoVoBurst(');
    (a > 0 && b > a) ? ok(`[4] ${f}: 잡음 관문 앞에서 다듬는다`) : bad(`[4] ${f} 연결 안 됨`);
  }
}
rmSync(dir, { recursive: true, force: true });
console.log(fail ? `\n❌ ${fail}개 실패` : '\n✅ 모두 통과');
process.exit(fail ? 1 : 0);
