/** heal-pick.mjs — 밀린 잡 가운데 지금 다시 돌릴 하나. 계속 실패하는 잡은 간격을 벌리고 그 자리를 다음 잡에 준다. 근거 heal-pick.test.mjs. */
const STEP = 20 * 60_000, MAX = 6 * 3600_000;
export const waitMs = (n) => (n > 0 ? Math.min(MAX, STEP * 2 ** (n - 1)) : 0);
/** stale: [{label, lateMin}], fails: Map(label → {n, at}). 가장 오래 밀린 것부터, 쉬는 중인 것은 건너뛴다. 없으면 null. */
export function pickHeal(stale, fails, now = Date.now()) {
  return [...stale].sort((a, b) => b.lateMin - a.lateMin).find(({ label }) => { const f = fails.get(label); return !f || now - f.at >= waitMs(f.n); })?.label ?? null;
}
export function noteRun(fails, label, ok, now = Date.now()) { if (ok) fails.delete(label); else fails.set(label, { n: (fails.get(label)?.n ?? 0) + 1, at: now }); }
