/**
 * vo-lead.mjs — 첫 장면 대사의 앞 무음을 잘라 소리가 0초부터 나게 한다. 2026-12-05 신설.
 *
 * 사장님 "영상들이 첫 3초에 임팩트를 줘야되"(Mac mini2 전달 12/05): 움직임과 소리는 0.0초부터.
 *   실측(12/4 쇼츠 5편): 0~0.05초 −73~−92dB, 말은 0.13~0.15초에 시작 — MeloTTS 가 문장 앞에 약 0.12초 무음을 둔다.
 *   배경음은 사장님 10/17 규칙대로 0.3초 페이드인이라 그 사이를 못 채운다. 그래서 대사 쪽을 당긴다.
 * 첫 장면 하나만 자른다 — 장면 사이 숨은 그대로 둔다. 자른 만큼 자막 시각(alignment)도 당긴다.
 * 말이 −45dB 를 처음 넘는 10ms 창에서 자른다(그 창은 남는다). 12/05 실측: 0.02초를 남겼더니 AAC 인코더 지연(약 0.023초)과 더해
 *   완성본 소리가 0.05초에 시작 — 관문 한계에 딱 걸렸다. 0.5초 넘게는 자르지 않는다(모르면 덜 자른다). 판정 창은 vo-burst 와 같은 10ms RMS.
 */
import { spawnSync } from 'child_process';
import { copyFileSync, existsSync, renameSync } from 'fs';
import { createRequire } from 'module';
import { scanVo } from './vo-burst.mjs';

const FF = createRequire(import.meta.url)('ffmpeg-static');
const QUIET = -45, KEEP = 0, MAX = 0.5;

/** 10ms 창 RMS(dB) → 자를 초. 말(QUIET 위)이 없으면 0. */
export function leadCut(db, { quiet = QUIET, keep = KEEP, max = MAX } = {}) {
  const n = db.findIndex((x) => x > quiet);
  if (n <= 0) return 0;
  const cut = Math.round((n / 100 - keep) * 100) / 100;
  return Math.max(0, Math.min(max, cut));
}

/** 정렬 시각을 cut 만큼 앞으로. 원본은 그대로 두고 새 객체를 돌려준다. */
export function shiftAlignment(alignment, cut) {
  if (!alignment || !cut) return alignment;
  const sh = (a) => (Array.isArray(a) ? a.map((t) => Math.max(0, Math.round((t - cut) * 1e6) / 1e6)) : a);
  return {
    ...alignment,
    character_start_times_seconds: sh(alignment.character_start_times_seconds),
    character_end_times_seconds: sh(alignment.character_end_times_seconds),
  };
}

/**
 * 제자리에서 자른다(원본은 <이름>.lead.wav 로 남긴다).
 * @returns {{cut:number, alignment:object, durationSec:number|null}}
 */
export function trimLead(path, alignment) {
  const { sr, codec, db } = scanVo(path);
  const cut = leadCut(db);
  if (!cut) return { cut: 0, alignment, durationSec: null };
  const orig = path.replace(/(\.\w+)?$/, '.lead$1');
  if (!existsSync(orig)) copyFileSync(path, orig);
  const tmp = `${path}.lead-trim.wav`;
  const r = spawnSync(FF, ['-v', 'error', '-y', '-i', orig, '-af', `atrim=start=${cut},asetpts=PTS-STARTPTS`,
    '-c:a', codec.startsWith('pcm_') ? codec : 'pcm_s16le', '-ar', String(sr), tmp], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`앞 무음 자르기 실패: ${String(r.stderr).slice(-200)}`);
  renameSync(tmp, path);
  return { cut, alignment: shiftAlignment(alignment, cut), durationSec: Math.max(0, db.length / 100 - cut) };
}
