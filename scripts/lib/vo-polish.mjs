/**
 * vo-polish.mjs — 목소리 다듬기(highpass 80Hz → acompressor 2:1). 12/19 사장님 지시 2. 근거·안 넣은 것은 vo-polish.test.mjs 머리말.
 */
import { spawnSync } from 'child_process';
import { renameSync } from 'fs';
import { createRequire } from 'module';

const FF = createRequire(import.meta.url)('ffmpeg-static');
// 문턱 −20dB·2:1·빠른 공격(10ms)·느슨한 놓기(150ms) — 말끝이 펌핑되지 않게 부드럽게. 음량은 맨 끝 loudnorm −14 가 맞춘다.
export const POLISH_AF = 'highpass=f=80,acompressor=threshold=-20dB:ratio=2:attack=10:release=150:makeup=1';

/** 제자리에서 다듬는다(표본율·형식·길이 그대로). */
export function polishVoice(path) {
  const tmp = `${path}.polish.wav`;
  const r = spawnSync(FF, ['-v', 'error', '-y', '-i', path, '-af', POLISH_AF, '-c:a', 'pcm_s16le', tmp], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`목소리 다듬기 실패: ${String(r.stderr).slice(-200)}`);
  renameSync(tmp, path);
}
