/**
 * music-credit.mjs — 배경음악 출처 문구. 섞을 때 영상 파일의 comment 에 적고(lib/bgm-mix), 올릴 때 읽어 설명란에 넣는다(lib/youtube).
 *   어느 곡이 깔렸는지가 파일과 함께 다녀서, 예비로 쌓였다 나중에 올라가는 편도 표기가 빠지지 않는다. (2026-12-25)
 */
import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { basename, dirname, join } from 'path';
import ffmpegPath from 'ffmpeg-static';

const MARK = '음악: ';

/** 곡 파일 옆 SOURCES.json 의 credit. 없으면 ''. */
export function bedCredit(bed) {
  try { return String(JSON.parse(readFileSync(join(dirname(bed), 'SOURCES.json'), 'utf8'))?.[basename(bed)]?.credit ?? '').trim(); } catch { return ''; }
}

/** 영상 파일에 적힌 출처 문구. 없으면 ''. 파일을 못 읽으면 던진다 — 모른 채 표기 없이 올리지 않는다. */
export function musicCredit(video) {
  const r = spawnSync(ffmpegPath, ['-v', 'error', '-i', video, '-f', 'ffmetadata', '-'], { encoding: 'utf8', timeout: 60_000 });
  if (r.status !== 0) throw new Error(`음악 출처를 읽지 못했다: ${String(r.stderr ?? r.error).slice(0, 160)}`);
  const c = r.stdout.match(/^comment=((?:\\[\s\S]|[^\n\\])*)$/m)?.[1].replace(/\\([\s\S])/g, '$1') ?? '';
  return c.startsWith(MARK) ? c : '';
}

/** 설명 아래에 한 번만. 자리가 모자라면 본문을 줄인다. room = 뒤에 붙을 것(광고)을 뺀 자리. */
export function withMusicCredit(text, credit, room = 4600) {
  const s = String(text ?? '').trimEnd();
  if (!credit || s.includes(credit)) return s;
  return `${s.slice(0, room - credit.length - 2).trimEnd()}\n\n${credit}`.trimStart();
}
