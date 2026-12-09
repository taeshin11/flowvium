// 2026-12-09 이후 쇼츠 영상을 /watch로 열어도 /shorts 화면으로 리다이렉트되는 경우가 많아
// 댓글 영역이 기본적으로 보이지 않는다.
// /shorts 경로일 때 액션 바의 댓글 버튼을 눌러 댓글 패널을 열어 주는 헬퍼.

const COMMENT_BUTTON_SELECTOR = 'reel-action-bar-view-model button[aria-label^="댓글"]';
const PANEL_THREAD_SELECTOR = 'ytd-engagement-panel-section-list-renderer ytd-comment-thread-renderer';
const SIMPLEBOX_SELECTOR = '#simplebox-placeholder';

const MAX_BUTTON_TRIES = 4;
const BUTTON_RETRY_MS = 1500;
const MAX_PANEL_POLLS = 8;
const PANEL_POLL_MS = 1000;

async function hasVisible(page, selector) {
  const count = await page.locator(selector).filter({ visible: true }).count();
  return count > 0;
}

export async function openComments(
  page,
  { wait = (ms) => page.waitForTimeout(ms), log = () => {} } = {},
) {
  const { pathname } = new URL(page.url());
  if (!pathname.startsWith('/shorts/')) {
    return { mode: 'watch', opened: true };
  }

  const commentButton = page
    .locator(COMMENT_BUTTON_SELECTOR)
    .filter({ visible: true })
    .first();

  let buttonFound = false;
  for (let attempt = 1; attempt <= MAX_BUTTON_TRIES; attempt += 1) {
    const count = await commentButton.count();
    if (count > 0) {
      buttonFound = true;
      break;
    }
    if (attempt < MAX_BUTTON_TRIES) {
      log(
        `[yt-comments-panel] comment button not visible (try ${attempt}/${MAX_BUTTON_TRIES}), retrying in ${BUTTON_RETRY_MS}ms`,
      );
      await wait(BUTTON_RETRY_MS);
    }
  }

  if (!buttonFound) {
    log('[yt-comments-panel] comment button not found on /shorts page');
    return { mode: 'shorts', opened: false };
  }

  await commentButton.click();
  log('[yt-comments-panel] clicked Shorts comment button, polling for panel');

  for (let poll = 1; poll <= MAX_PANEL_POLLS; poll += 1) {
    await wait(PANEL_POLL_MS);
    if (
      (await hasVisible(page, PANEL_THREAD_SELECTOR)) ||
      (await hasVisible(page, SIMPLEBOX_SELECTOR))
    ) {
      log(`[yt-comments-panel] comments panel opened on poll ${poll}/${MAX_PANEL_POLLS}`);
      return { mode: 'shorts', opened: true };
    }
  }

  log('[yt-comments-panel] comments panel did not open before timeout');
  return { mode: 'shorts', opened: false };
}
