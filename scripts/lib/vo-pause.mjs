/**
 * vo-pause.mjs — 말 사이 긴 쉼을 0.18~0.30초로, 쉼마다 다르게 줄인다(12/19 사장님 지시 1·2). 근거·규칙은 vo-pause.test.mjs 머리말.
 */
import { spawnSync } from 'child_process';
import { copyFileSync, existsSync, readFileSync, renameSync } from 'fs';
import { createRequire } from 'module';
import { scanVo } from './vo-burst.mjs';
import { readWav16 } from './gemini-tts.mjs';

const FF = createRequire(import.meta.url)('ffmpeg-static');
export const PAUSE = { quiet: -45, minLong: 0.35, lo: 0.18, hi: 0.30 };

/** 0~1 사이 고정 난수(같은 seed·k 면 같은 값) — FNV-1a. */
function rnd(seed, k) {
  let h = 0x811c9dc5;
  for (const c of `${seed}:${k}`) { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  // 마무리 섞기(murmur3 fmix) — FNV 만으로는 짧은 글("b:0"…"b:7")의 윗자리가 비슷해 길이가 다 같게 나왔다(vo-pause.test [1b]).
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b) >>> 0; h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35) >>> 0; h ^= h >>> 16;
  return (h >>> 0) / 0x100000000;
}

/** 10ms 창 RMS(dB) → 들어낼 구간 [{from, to, keep}](초). 첫 말 앞·끝 말 뒤는 안 본다. */
export function pausePlan(db, { quiet = PAUSE.quiet, minLong = PAUSE.minLong, lo = PAUSE.lo, hi = PAUSE.hi, seed = '' } = {}) {
  const f = db.findIndex((v) => v > quiet);
  let l = db.length - 1; while (l >= 0 && !(db[l] > quiet)) l--;
  if (f < 0 || l <= f) return [];
  const out = []; let s = -1; let k = 0;
  const r2 = (x) => Math.round(x * 100) / 100;
  for (let i = f; i <= l + 1; i++) {
    const q = i <= l && !(db[i] > quiet);
    if (q && s < 0) s = i;
    if (!q && s >= 0) {
      const len = (i - s) / 100;
      if (len > minLong) {
        const keep = r2(lo + (hi - lo) * rnd(seed, k++));
        const from = r2(s / 100 + keep / 2);
        out.push({ from, to: r2(from + len - keep), keep });
      }
      s = -1;
    }
  }
  return out;
}

/** 들어낸 구간들(시간순) 기준으로 원래 시각 → 새 시각. 구간 안 시각은 구간 시작으로. */
export function remapTime(t, removed) {
  let shift = 0;
  for (const r of removed) {
    if (t >= r.to) shift += r.to - r.from;
    else if (t > r.from) return r.from - shift;
    else break;
  }
  return t - shift;
}

/**
 * 제자리에서 줄인다(원본은 <이름>.pause.wav 로 남긴다). seed 는 장면 번호 등 — 같은 편을 다시 돌려도 같게.
 * @returns {{removed:number, alignment:object, durationSec:number, cuts:number}}
 */
export function tightenPauses(path, alignment, { seed = '' } = {}) {
  const { sr, codec, db } = scanVo(path);
  const plan = pausePlan(db, { seed });
  const lenOf = () => { try { const { pcm, rate } = readWav16(readFileSync(path)); return pcm.length / rate; } catch { return db.length / 100; } };
  if (!plan.length) return { removed: 0, alignment, durationSec: lenOf(), cuts: 0 };
  const orig = path.replace(/(\.\w+)?$/, '.pause$1');
  if (!existsSync(orig)) copyFileSync(path, orig);
  const tmp = `${path}.pause-trim.wav`;
  // 남길 조각을 atrim 으로 잘라 잇는다 — 표본 단위로 정확하다(aselect 는 오디오 프레임째 버려 37ms 어긋났다, vo-pause.test [3]).
  const keep = []; let at = 0;
  for (const p of plan) { keep.push([at, p.from]); at = p.to; }
  keep.push([at, null]);
  const fc = keep.map(([a, b], k) => `[0:a]atrim=start=${a.toFixed(3)}${b == null ? '' : `:end=${b.toFixed(3)}`},asetpts=PTS-STARTPTS[k${k}]`).join(';')
    + `;${keep.map((_, k) => `[k${k}]`).join('')}concat=n=${keep.length}:v=0:a=1[o]`;
  const r = spawnSync(FF, ['-v', 'error', '-y', '-i', path, '-filter_complex', fc, '-map', '[o]',
    '-c:a', codec.startsWith('pcm_') ? codec : 'pcm_s16le', '-ar', String(sr), tmp], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`쉼 줄이기 실패: ${String(r.stderr).slice(-200)}`);
  renameSync(tmp, path);
  const mv = (a) => (Array.isArray(a) ? a.map((t) => Math.max(0, Math.round(remapTime(t, plan) * 1e6) / 1e6)) : a);
  const removed = Math.round(plan.reduce((n, p) => n + (p.to - p.from), 0) * 100) / 100;
  return {
    removed, cuts: plan.length, durationSec: lenOf(),
    alignment: alignment ? { ...alignment, character_start_times_seconds: mv(alignment.character_start_times_seconds), character_end_times_seconds: mv(alignment.character_end_times_seconds) } : alignment,
  };
}
