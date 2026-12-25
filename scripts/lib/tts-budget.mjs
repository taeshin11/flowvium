/** tts-budget.mjs — 목소리 하루 한도(태평양 자정에 풀림, 100회)를 뉴스·시장 요약이 먼저 쓰게 한다. 근거 tts-budget.test.mjs. */
import { appendFileSync, readFileSync } from 'fs';
import { join } from 'path';
import { ROOT } from './project-root.mjs';
export const DAY_LIMIT = 100;
export const DAY_FILE = join(ROOT, 'logs/tts-calls.log');   // 호출마다 시각 한 줄
export const NEWS_PER_DAY = Number(process.env.TTS_NEWS_RESERVE || 60);   // 하루치 시장 요약 3편 + 뉴스 쇼츠 — 남은 시간만큼 남겨 둔다
const la = (t) => new Date(t).toLocaleString('sv-SE', { timeZone: 'America/Los_Angeles' });
export function noteCall(file = DAY_FILE, now = Date.now()) { try { appendFileSync(file, `${new Date(now).toISOString()}\n`); } catch { /* 기록 실패가 녹음을 막지 않는다 */ } }
export function usedToday(file = DAY_FILE, now = Date.now()) {
  let t; try { t = readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return 0; throw e; }
  const day = la(now).slice(0, 10); return t.split('\n').filter((x) => x && la(x).slice(0, 10) === day).length;
}
/** 예비 편을 지금 새로 녹음해도 되나. need = 이 편이 쓸 호출 수(다시 부르기 포함). */
export function spareAllowed({ used, now = Date.now(), need = 4 }) {
  const [h, m] = la(now).slice(11, 16).split(':').map(Number); const left = 1 - (h * 60 + m) / 1440;
  return used + need + NEWS_PER_DAY * left <= DAY_LIMIT;
}
