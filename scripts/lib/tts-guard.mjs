/**
 * tts-guard.mjs — Gemini TTS 한도 경보·멈춤 깃발(12/22 mini2 요청, 사장님 위임). 규칙·시험은 tts-guard.test.mjs.
 *   - 한도 오류(429·RESOURCE_EXHAUSTED·quota)면 드라이브 _shared/tts_alerts.txt 에 한 줄 남기고 그 회차 Gemini 를 멈춘다.
 *   - 부르기 전마다 _shared/TTS_STOP.flag 가 있으면 Gemini 를 건너뛴다.
 * 드라이브 폴더 읽기·쓰기는 멈출 수 있어서(클라우드 폴더 동기 읽기 1시간 44분 멈춤 사례) 자식 프로세스 + 시간 제한으로만 한다.
 * 키 값은 여기로 넘기지 않는다.
 */
import { spawnSync } from 'child_process';
import { readdirSync, appendFileSync, mkdirSync } from 'fs';
import { homedir } from 'os';
import { join, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const TTS_PROJECT = 'flowvium-tts';
export const TTS_SESSION = process.env.TTS_GUARD_SESSION || 'mini1';

/** 공유 폴더. TTS_SHARED_DIR 이 먼저(시험), 없으면 이 맥의 구글 드라이브 '내 드라이브/_shared'. 못 찾으면 null. */
export function sharedDir(env = process.env) {
  if (env.TTS_SHARED_DIR) return env.TTS_SHARED_DIR;
  const cs = join(homedir(), 'Library/CloudStorage');
  let gd = null;
  try { gd = readdirSync(cs).find((n) => n.startsWith('GoogleDrive-')) ?? null; } catch { return null; }
  return gd ? join(cs, gd, '내 드라이브', '_shared') : null;
}

/** 한도 오류인가: HTTP 429, error.status RESOURCE_EXHAUSTED, 또는 메시지에 quota. */
export function isQuotaError(status, json) {
  const e = json?.error ?? {};
  return status === 429 || e.code === 429 || /RESOURCE_EXHAUSTED/i.test(String(e.status ?? '')) || /quota/i.test(String(e.message ?? ''));
}

const p2 = (n) => String(n).padStart(2, '0');
/** "YYYY-MM-DD HH:mm TTS-429 <session> <script> <project> <error code>" — 이 맥 시각(KST). */
export function alertLine({ now = new Date(), session = TTS_SESSION, script, project = TTS_PROJECT, code }) {
  const ts = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())} ${p2(now.getHours())}:${p2(now.getMinutes())}`;
  return `${ts} TTS-429 ${session} ${script} ${project} ${String(code ?? 'unknown').replace(/\s+/g, '_')}`;
}

/** 멈춤 깃발: 'present' | 'absent' | 'unknown'(폴더가 안 보이거나 시간 초과 — 있다/없다로 단정하지 않는다). */
export function stopFlagState(dir = sharedDir(), { timeoutMs = 10_000 } = {}) {
  if (!dir) return 'unknown';
  const r = spawnSync('/bin/sh', ['-c', '[ -d "$1" ] || exit 2; [ -e "$1/TTS_STOP.flag" ] && exit 0; exit 1', 'sh', dir], { timeout: timeoutMs, stdio: 'ignore' });
  return r.status === 0 ? 'present' : r.status === 1 ? 'absent' : 'unknown';
}

/** 경보 한 줄을 공유 파일에 붙인다(UTF-8, BOM 없음). 못 쓰면 logs/tts_alerts.txt 에 남기고 false. */
export function appendAlert(line, dir = sharedDir(), { timeoutMs = 20_000 } = {}) {
  let okShared = false;
  if (dir) {
    const r = spawnSync('/bin/sh', ['-c', '[ -d "$1" ] || exit 2; printf "%s\\n" "$2" >> "$1/tts_alerts.txt"', 'sh', dir, line], { timeout: timeoutMs, stdio: 'ignore' });
    okShared = r.status === 0;
  }
  if (!okShared) {
    const local = join(ROOT, 'logs/tts_alerts.txt');
    try { mkdirSync(dirname(local), { recursive: true }); appendFileSync(local, `${line} (드라이브에 못 씀)\n`, 'utf8'); } catch { /* 아래 stderr 로 남긴다 */ }
  }
  return okShared;
}
