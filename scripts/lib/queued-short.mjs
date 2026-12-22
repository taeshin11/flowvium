/**
 * queued-short.mjs — 골라 둔 한 편을 정규 칸 하나 대신 내보내는 예약. 규칙은 queued-short.test.mjs 머리말.
 */
import { readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { ROOT } from './project-root.mjs';
import { listSpares } from './shorts-spare.mjs';
export const QUEUE_FILE = join(ROOT, 'logs/queued-short.json');
/** 지금 나갈 예약 편이 든 폴더, 없으면 null. 가져가거나 때가 지나면 예약을 치운다. */
export function takeQueued(file = QUEUE_FILE, { now = Date.now() } = {}) {
  let q; try { q = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') { console.error(`[예약] 못 읽는 예약을 치운다: ${String(e.message).slice(0, 60)}`); rmSync(file, { force: true }); } return null; }
  if (now < Date.parse(q.from)) return null;
  rmSync(file, { force: true });
  return now <= Date.parse(q.until) && listSpares(q.dir).length ? q.dir : null;
}
