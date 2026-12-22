/**
 * rights-mode.mjs — 권리 분명한 그림만 쓰는 스위치와 그림별 기록(2026-12-23). 까닭·규칙은 rights-mode.test.mjs 머리말.
 *   켜기: .env.local 에 RIGHTS_CLEAR_ONLY=1 한 줄. 끄기: 그 줄을 지운다. 다음 렌더부터 듣는다(재기동 없음).
 */
import { readFileSync, appendFileSync } from 'fs';
import { join } from 'path';
import { ROOT } from './project-root.mjs';
import { rightsClear, attributionFree } from './footage.mjs';

const envFile = () => { try { return readFileSync(join(ROOT, '.env.local'), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; } };
/** 직접 준 환경값 → .env.local 순. 오래 떠 있는 부모 프로세스를 다시 띄우지 않아도 바로 바뀐다. */
export function rightsClearOnly({ env = process.env, fileText } = {}) {
  if (env.RIGHTS_CLEAR_ONLY != null && env.RIGHTS_CLEAR_ONLY !== '') return env.RIGHTS_CLEAR_ONLY === '1';
  return /^\s*RIGHTS_CLEAR_ONLY\s*=\s*["']?1["']?\s*$/m.test(fileText ?? envFile());
}

/** 파일마다 라이선스를 확인하는 곳만. Internet Archive·Openverse 는 올린 사람이 적은 말이라 뺀다. */
const CHECKED_SOURCE = /Wikimedia Commons|공공누리/;
export function strictRights(pick) {
  if (!rightsClear(pick) || !CHECKED_SOURCE.test(String(pick.source ?? '')) || !pick.pageUrl) return false;
  if (pick.kind === 'video' || /\.(webm|ogv|mp4)$/i.test(String(pick.title ?? ''))) return false;   // 영상에서 뽑은 화면엔 남의 방송 로고·자막이 있다
  return attributionFree(pick.license) || !!String(pick.author ?? '').trim();   // 표기 의무가 있으면 저자를 알아야 지킨다
}

/** 장면 → 그림별 기록. 재사용 장면은 같은 파일을 낸 장면의 그림으로, 출처를 모르면 clear=false. 그림 없는 장면은 우리 카드. */
export function pictureRows(scenes) {
  const by = new Map(scenes.filter((s) => s.media && s.pick).map((s) => [s.media, s.pick]));
  return scenes.filter((s) => !s.isOutro).map((s, i) => {
    if (!s.media) return { scene: i + 1, card: true, clear: true };
    const p = s.pick ?? by.get(s.media) ?? null;
    return { scene: i + 1, reused: !s.pick && !!p, source: p?.source ?? null, license: p?.license ?? null, author: p?.author ?? null,
      title: String(p?.title ?? '').slice(0, 120) || null, pageUrl: p?.pageUrl ?? null, url: p?.url ?? null, clear: strictRights(p) };
  });
}

/** 올린 편 하나 = 한 줄(logs/picture-rights.jsonl). */
export function logPictures({ videoId, kind, pictures }) {
  appendFileSync(join(ROOT, 'logs/picture-rights.jsonl'), JSON.stringify({ at: new Date().toISOString(), videoId, kind, pictures }) + '\n');
}
