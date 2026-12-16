/**
 * folded-issues.mjs — 쇼츠로 낼 것을 못 만든 이슈를 회차를 넘어 잠시 기억한다(2026-12-16).
 *   12/16 같은 날 gpu 5번·한반도 4번·하락에 2번을 매 회차 처음부터 다시 시도해 접었다.
 *   SHORTS_EXCLUDE 는 한 회차 안에서만 살아 있었다 — 다음 회차가 같은 이슈를 또 골랐다.
 *   몇 시간 지나면 새 기사가 붙어 될 수 있으니 영구 제외는 하지 않는다.
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const FOLD_TTL_H = 6;
const KEEP_H = 24;

function load(file) {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch { return {}; }
}

/** 키워드 정리 — 앞뒤 공백 제거, 쉼표가 든 것은 SHORTS_EXCLUDE(쉼표 구분)를 깨므로 버린다 */
const clean = (k) => { const t = String(k ?? '').trim(); return t && !t.includes(',') ? t : ''; };

/** 지난 FOLD_TTL_H 시간 안에 접힌 이슈 키워드 */
export function recentFolded(file, now = Date.now()) {
  const j = load(file);
  const age = (at) => now - Date.parse(at);   // 미래 시각(음수)은 잘못 적힌 것 — 쓰지 않는다
  return [...new Set(Object.entries(j)
    .filter(([k, at]) => clean(k) && age(at) >= 0 && age(at) < FOLD_TTL_H * 3600_000)
    .map(([k]) => clean(k)))];
}

/** 접힌 이슈를 기록한다(기록했으면 true). KEEP_H 보다 오래된 항목은 지운다. 쓰기는 임시 파일 → rename. */
export function recordFolded(file, keyword, now = Date.now()) {
  const k = clean(keyword);
  if (!k) return false;
  const j = load(file);
  for (const [key, at] of Object.entries(j)) {
    const age = now - Date.parse(at);
    if (!(age >= 0 && age <= KEEP_H * 3600_000) || clean(key) !== key) delete j[key];
  }
  mkdirSync(dirname(file), { recursive: true });
  j[k] = new Date(now).toISOString();
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(j, null, 1));
  renameSync(tmp, file);
  return true;
}
