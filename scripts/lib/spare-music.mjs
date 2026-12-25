/** spare-music.mjs — 예비 쇼츠가 지금 쓰는 곡으로 만들어졌는지, 다시 만든 편이 온전한지. 근거 spare-music.test.mjs 머리말. */
import { join } from 'path';
import { ROOT } from './project-root.mjs';
import { licensedBeds } from './bgm-beds.mjs';
import { durationOf } from './bgm-mix.mjs';
import { measure } from './loudness.mjs';
import { musicCredit } from './music-credit.mjs';

export const BGM_DIR = join(ROOT, 'assets/bgm');
/** meta.music: 깐 곡 파일 이름, 음악 없이 만들었으면 null. 적혀 있지 않으면 모르는 곡이라 쓰지 않는다. */
export function musicOk(meta, dir = BGM_DIR) {
  if (meta?.music === null) return true;
  return typeof meta?.music === 'string' && licensedBeds(dir).beds.includes(meta.music);
}

/** 완성된 파일을 다시 재어 어긋난 것들을 돌려준다(없으면 []). sec=있어야 할 길이, lufs=null 이면 소리 크기는 안 본다,
 *  bodySec=본편 길이를 주면 그 뒤 끝 카드가 본편보다 2.5dB 넘게 크지 않은지 본다. */
export function checkSpareVideo(file, { sec, credit, lufs = -14, bodySec = null }) {
  const bad = [], d = durationOf(file);
  if (!(Math.abs(d - sec) <= 0.4)) bad.push(`길이 ${d}초(있어야 할 ${sec.toFixed(1)}초)`);
  if (musicCredit(file) !== (credit ?? '')) bad.push('파일에 음악 출처가 없다');
  if (lufs != null) { const m = measure(['-i', file]); if (!(Math.abs(m?.I - lufs) <= 1.5)) bad.push(`소리 크기 ${m?.I}(${lufs} 이어야)`); }
  if (bodySec && sec - bodySec > 0.5) {
    const b = measure(['-t', String(bodySec), '-i', file]), t = measure(['-ss', String(bodySec), '-i', file]);
    if (!Number.isFinite(b?.I)) bad.push('본편 소리를 못 쟀다'); else if (t?.I - b.I > 2.5) bad.push(`끝 카드가 본편보다 ${(t.I - b.I).toFixed(1)}dB 크다`);
  }
  return bad;
}
