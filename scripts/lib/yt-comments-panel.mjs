// 2026-12-09 14:2x~ 쇼츠를 /watch?v= 로 열어도 3번 중 2번 /shorts 화면이 된다 — 댓글이 버튼을 눌러야 그려진다.
//   /shorts 면 지금 보이는 릴의 '댓글' 버튼으로 창을 열고, 입력 칸만이 아니라 댓글 목록이 그려질 때까지 기다린다
//   (입력 칸이 먼저 뜬다 — 목록 전에 '우리 댓글 없음' 으로 읽으면 중복 게시). 휠은 쓰지 않는다: 쇼츠 화면에서 휠은 다음 영상이다.

const BUTTON = 'reel-action-bar-view-model button[aria-label^="댓글"]:not([disabled]):not([aria-disabled="true"])';
const PANEL_THREAD = 'ytd-engagement-panel-section-list-renderer ytd-comment-thread-renderer';
const PANEL_INPUT = 'ytd-engagement-panel-section-list-renderer #simplebox-placeholder';
// 창이 열렸다는 표지 — 입력 칸은 로그아웃 화면엔 없을 수 있어 댓글 섹션 자체로 본다
const PANEL_COMMENTS = 'ytd-engagement-panel-section-list-renderer ytd-comments';

export const onShorts = (page) => new URL(page.url()).pathname.startsWith('/shorts/');
export const sameVideo = (page, id) => page.url().includes(id);

const visibleCount = (page, sel) => page.locator(sel).filter({ visible: true }).count();

/** 화면 안(뷰포트)에 있는 첫 버튼 — 미리 불러 둔 옆 릴의 버튼은 화면 밖이다 */
async function activeButton(page) {
  const vh = await page.evaluate(() => window.innerHeight);   // 실제 창 높이(viewport: null 인 창도)
  for (const b of await page.locator(BUTTON).filter({ visible: true }).all()) {
    // 그 사이 떨어져 나간 릴(가상 스크롤)은 이 후보가 아닐 뿐이다 — 시간 초과만 건너뛰고 다른 오류는 올린다
    const box = await b.boundingBox({ timeout: 2000 }).catch((e) => { if (e?.name === 'TimeoutError') return null; throw e; });
    if (box && box.y >= 0 && box.y + box.height <= vh) return b;
  }
  return null;
}

/**
 * /shorts 면 댓글 창을 열고 목록이 그려질 때까지 기다린다. /watch 면 아무것도 안 한다.
 * 반환 { mode, opened, threads, count }. threads=false 는 '목록이 끝내 안 그려졌다'(댓글 0개일 수도, 덜 불렸을 수도).
 * count 는 버튼 이름('댓글 3개 보기')의 수 — 수가 없으면 0. 목록이 없는데 count>0 이면 덜 불린 것이다.
 */
export async function openComments(page, { wait = (ms) => page.waitForTimeout(ms), tries = 4, polls = 10 } = {}) {
  if (!onShorts(page)) return { mode: 'watch', opened: true, threads: true, count: null };
  const ready = async () => ({
    panel: (await visibleCount(page, PANEL_COMMENTS)) > 0 || (await visibleCount(page, PANEL_INPUT)) > 0,
    threads: (await visibleCount(page, PANEL_THREAD)) > 0 });
  let st = await ready();
  const btn0 = await activeButton(page);
  let count = commentCount(btn0 ? await btn0.getAttribute('aria-label') : '');
  if (!st.panel && !st.threads) {   // 이미 열려 있으면 누르지 않는다 — 버튼은 열고 닫는 토글이다
    let btn = btn0;
    for (let i = 1; i < tries && !btn; i++) { await wait(1500); btn = await activeButton(page); }
    if (!btn) return { mode: 'shorts', opened: false, threads: false, count };
    if (btn !== btn0) count = commentCount(await btn.getAttribute('aria-label'));   // 다시 찾은 버튼의 수로
    await btn.click();
  }
  for (let i = 0; i < polls; i++) {
    st = await ready();
    if (st.threads) return { mode: 'shorts', opened: true, threads: true, count };
    await wait(1000);
  }
  st = await ready();   // 마지막 기다림 뒤에 그려진 것도 본다
  if (st.threads) return { mode: 'shorts', opened: true, threads: true, count };
  return { mode: 'shorts', opened: st.panel, threads: false, count };
}

/** '댓글 1,234개 보기' → 1234, '1.2천개' → 1200, '3만개' → 30000, 수 없음 → 0 */
export function commentCount(label) {
  const m = /([\d.,]+)\s*(천|만)?\s*개/.exec(label ?? '');
  if (!m) return 0;
  const v = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(v) ? Math.round(v * (m[2] === '만' ? 10000 : m[2] === '천' ? 1000 : 1)) : 0;
}

/** 휠 없이 check() 가 참이 될 때까지 기다린다(쇼츠 창 안의 늦은 렌더용) */
export async function waitUntil(check, { wait, tries = 6, ms = 1500 }) {
  for (let i = 0; i < tries; i++) { if (await check()) return true; await wait(ms); }
  return !!(await check());
}
