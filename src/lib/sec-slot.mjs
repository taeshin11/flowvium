/** sec-slot.mjs — SEC(미국 공시) 호출이 한꺼번에 몰리지 않게 차례를 준다. SEC 공개 한도는 1초 10번. 근거 scripts/lib/sec-slot.test.mjs. */
export const SEC_GAP_MS = 150;   // 1초 7번 — 따로 도는 수집 스크립트 몫을 남긴다
export function createSlots({ gap = SEC_GAP_MS, now = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let next = -Infinity;
  return async function slot() {
    const t = now(); const at = Math.max(t, next); next = at + gap;
    if (at > t) await wait(at - t);
  };
}
// 라우트마다 따로 묶여도 한 서버에서는 차례표 하나를 같이 쓴다.
export const secSlot = (globalThis.__flowviumSecSlot ??= createSlots());
