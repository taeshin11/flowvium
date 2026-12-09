// yt-comments-panel — 쇼츠 화면 댓글 창 열기(2026-12-09). 네트워크·Playwright 없이 가짜 page 로.
import assert from 'node:assert/strict';
import { openComments, commentCount, waitUntil } from './yt-comments-panel.mjs';

// btns: [{ y, label, appearOnTry }] · panel: { inputOnPoll, threadsOnPoll } (클릭 뒤 폴 횟수 기준) · open: 처음부터 열림
function fakePage({ url = 'https://www.youtube.com/shorts/abc', btns = [{ y: 1100, label: '댓글 2개 보기' }], panel = { inputOnPoll: 1, threadsOnPoll: 1 }, open = false, throwOn = null, noInput = false } = {}) {
  const st = { locatorCalls: 0, clicks: [], btnLooks: 0, polls: 0, clicked: open };
  const btnObj = (b) => ({ boundingBox: async () => ({ y: b.y, height: 48 }), getAttribute: async () => b.label, click: async () => { st.clicks.push(b.y); st.clicked = true; } });
  const loc = (sel) => ({
    filter() { return this; },
    async all() { st.btnLooks++; return btns.filter((b) => (b.appearOnTry ?? 1) <= st.btnLooks).map(btnObj); },
    async count() {
      if (throwOn) throw throwOn;
      if (!st.clicked) return 0;
      if (sel.includes('ytd-comment-thread-renderer')) { st.polls++; return st.polls >= panel.threadsOnPoll ? 1 : 0; }
      if (noInput && sel.includes('simplebox')) return 0;
      return st.polls + 1 >= panel.inputOnPoll ? 1 : 0;
    },
  });
  return { st, url: () => url, viewportSize: () => ({ width: 1280, height: 1400 }), locator: (sel) => { st.locatorCalls++; return loc(sel); } };
}
let n = 0; const waits = [];
const t = async (name, fn) => { waits.length = 0; await fn(); console.log(`[${++n}] ok — ${name}`); };
const wait = async (ms) => { waits.push(ms); };

await t('쇼츠: 버튼 누르고 목록이 2번째 폴에 그려진다 → opened·threads, 수 2', async () => {
  const p = fakePage({ panel: { inputOnPoll: 1, threadsOnPoll: 2 } });
  assert.deepEqual(await openComments(p, { wait }), { mode: 'shorts', opened: true, threads: true, count: 2 });
  assert.equal(p.st.clicks.length, 1);
});
await t('쇼츠: 버튼이 세 번째에 보인다 → 1500ms 두 번 기다린 뒤 누른다', async () => {
  const p = fakePage({ btns: [{ y: 1100, label: '댓글 1개 보기', appearOnTry: 3 }] });
  const r = await openComments(p, { wait });
  assert.equal(r.opened, true); assert.equal(p.st.clicks.length, 1);
  assert.deepEqual(waits.slice(0, 2), [1500, 1500]);
});
await t('쇼츠: 버튼이 끝내 없다 → opened false, 누르지 않고 던지지 않는다', async () => {
  const p = fakePage({ btns: [] });
  assert.deepEqual(await openComments(p, { wait }), { mode: 'shorts', opened: false, threads: false, count: 0 });
  assert.equal(p.st.clicks.length, 0);
});
await t('쇼츠: 입력 칸은 떴는데 목록이 끝내 없다 → threads false (count 로 덜 불림을 가린다)', async () => {
  const p = fakePage({ panel: { inputOnPoll: 1, threadsOnPoll: Infinity } });
  const r = await openComments(p, { wait, polls: 5 });
  assert.deepEqual(r, { mode: 'shorts', opened: true, threads: false, count: 2 });
});
await t('쇼츠: 창이 이미 열려 있으면 누르지 않는다(토글이라 닫힌다)', async () => {
  const p = fakePage({ open: true });
  const r = await openComments(p, { wait });
  assert.equal(r.opened, true); assert.equal(p.st.clicks.length, 0);
});
await t('쇼츠: 화면 밖(미리 불린 옆 릴) 버튼은 건너뛰고 화면 안 버튼을 누른다', async () => {
  const p = fakePage({ btns: [{ y: -900, label: '댓글 9개 보기' }, { y: 1100, label: '댓글 1개 보기' }, { y: 2500, label: '댓글 5개 보기' }] });
  const r = await openComments(p, { wait });
  assert.deepEqual(p.st.clicks, [1100]); assert.equal(r.count, 1);
});
await t('watch 화면 → 아무것도 안 한다', async () => {
  const p = fakePage({ url: 'https://www.youtube.com/watch?v=abc' });
  assert.deepEqual(await openComments(p, { wait }), { mode: 'watch', opened: true, threads: true, count: null });
  assert.equal(p.st.locatorCalls, 0);
});
await t('page 오류(Target closed)는 삼키지 않는다', async () => {
  const e = new Error('Target closed');
  await assert.rejects(() => openComments(fakePage({ throwOn: e, open: true }), { wait }), (x) => x === e);
});
await t('쇼츠: 버튼을 다시 찾았으면 그 버튼의 수를 쓴다(덜 불림 가드가 0 으로 꺼지지 않게)', async () => {
  const p = fakePage({ btns: [{ y: 1100, label: '댓글 4개 보기', appearOnTry: 2 }], panel: { inputOnPoll: 1, threadsOnPoll: Infinity } });
  const r = await openComments(p, { wait, polls: 3 });
  assert.deepEqual(r, { mode: 'shorts', opened: true, threads: false, count: 4 });
});
await t('쇼츠: 로그아웃이라 입력 칸이 없어도 댓글 섹션이 보이면 열린 것', async () => {
  const p = fakePage({ noInput: true, panel: { inputOnPoll: 1, threadsOnPoll: Infinity } });
  const r = await openComments(p, { wait, polls: 3 });
  assert.equal(r.opened, true); assert.equal(r.threads, false);
});
await t('commentCount: 쉼표·없음·천·만', async () => {
  assert.equal(commentCount('댓글 1,234개 보기'), 1234);
  assert.equal(commentCount('댓글 1.2천개 보기'), 1200);
  assert.equal(commentCount('댓글 3만개 보기'), 30000);
  assert.equal(commentCount('댓글'), 0);
  assert.equal(commentCount(null), 0);
});
await t('waitUntil: 세 번째에 참 → true, 끝내 거짓 → false', async () => {
  let k = 0;
  assert.equal(await waitUntil(async () => ++k >= 3, { wait, tries: 6, ms: 10 }), true);
  assert.equal(await waitUntil(async () => false, { wait, tries: 2, ms: 10 }), false);
});
console.log('yt-comments-panel: all pass');
