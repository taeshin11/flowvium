#!/usr/bin/env node
/**
 * naver-blog-post.mjs — 블로그 글(마크다운)을 **네이버 블로그 'AI주식분석' 카테고리**에 올린다. 2026-10-26 신설.
 *
 * 왜: 사장님 10/26 "taeshin11@naver.com … AI주식분석 메뉴 하나 만들어서 거기다가 flowvium 보고서랑 분석 결과
 *   이런거 계속 하루 한번 올려라" + "이런 전향적 분석은 제목 따로 해서 다른글로 또 올리고".
 *   네이버는 글쓰기 API 가 없다 → 전용 프로필(secrets/naver-profile, naver-login.mjs 로 1회 로그인)로 스마트에디터를 직접 쓴다.
 *   약관상 자동 게재는 제재 위험 — 사장님이 '완전 자동(제재 위험 감수)' 을 골랐다(10/26).
 *
 * 무엇을 올리나
 *   --daily     오늘(KST) 아침 브리핑 reports/blog/<오늘>-morning.md 한 편. 없으면 아무것도 안 올린다(지난 글을 끌어오지 않는다).
 *   --analysis  reports/blog/analysis/*.md 중 아직 안 올린 글(제목이 따로 있는 분석 글).
 *   --file <md> 그 파일 한 편.
 * 같은 글을 두 번 올리지 않는다: reports/blog/.naver-published.json 에 남긴다.
 * --dry-run 은 발행 창에서 카테고리까지 고른 뒤 **발행을 누르지 않고** 화면을 찍고 닫는다.
 * --update 는 이미 올린 글(--file)을 **같은 주소에서** 본문만 바꿔 다시 발행한다(지우고 새로 올리지 않는다 — 주소·공감·댓글 유지).
 *
 * 사용: node scripts/naver-blog-post.mjs (--daily | --analysis | --file <md> [--update]) [--dry-run]
 */
import { chromium } from 'playwright';
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, appendFileSync, rmSync, statSync } from 'fs';
import { execFileSync } from 'child_process';
import { join, basename, resolve } from 'path';
import { ROOT } from './lib/project-root.mjs';
import { mdToHtml, extractTitle, stripFrontComment } from './lib/blog-html.mjs';
import { withBlogAd, adVersionFor } from './lib/ad-line.mjs';  // 2026-10-28 AISVI 광고 새 판 — 본문 끝 면책 위 한 단락(utm_source=naver)
import { checkQuality } from './lib/blog-quality.mjs';
import { kstDate } from './lib/scorecard.mjs';
import { NAVER_CATEGORY as CATEGORY, naverHtml, tagsFor, pickFiles, postedLogNo } from './lib/naver-blog.mjs';
import { prepareCardImages } from './lib/blog-cards.mjs';
import { pickBlogShort, relinkVideo } from './lib/blog-video.mjs';
import { openDb } from './lib/db.mjs';
import { chromeUA } from './lib/studio-ua.mjs';
const shortsRows = () => openDb().prepare('SELECT video_id, topic, published_at FROM shorts_published WHERE retracted_at IS NULL ORDER BY published_at DESC LIMIT 200').all();

const PROFILE = join(ROOT, 'secrets/naver-profile');
const BLOG_JSON = join(ROOT, 'secrets/naver-blog.json');
const DIR = join(ROOT, 'reports/blog');
const LEDGER = join(DIR, '.naver-published.json');
const SHOTS = join(ROOT, 'logs/naver-blog');
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : null; };
const has = (n) => process.argv.includes(`--${n}`);
const DRY = has('dry-run');
const UPDATE = has('update');
// 크론은 시간 초과로 죽인 잡의 출력을 남기지 않는다 — 어디서 멈췄는지 알 수 있게 파일에도 적는다(10/27 07:30 글은 올라갔는데 닫다가 5분 멈춰 실패로 남았다).
const log = (...a) => {
  const line = [new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 19), '[naver-blog]', ...a].join(' ');
  console.log(line);
  try { mkdirSync(SHOTS, { recursive: true }); appendFileSync(join(SHOTS, 'run.log'), line + '\n'); } catch {}
};

const blogId = existsSync(BLOG_JSON) ? JSON.parse(readFileSync(BLOG_JSON, 'utf8')).blogId : null;
if (!blogId) { console.error('❌ 블로그 아이디 없음 — node scripts/naver-login.mjs 로 먼저 로그인'); process.exit(2); }
let ledger = existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, 'utf8')) : {};
if (UPDATE && !arg('file')) { console.error('❌ --update 는 --file 과 같이 쓴다'); process.exit(2); }
const todo = arg('file')
  ? [{ file: resolve(arg('file')), key: arg('file').includes('/analysis/') ? `analysis/${basename(arg('file'))}` : basename(arg('file')) }]
  : pickFiles({
    dir: DIR, today: kstDate(Date.now()), exists: existsSync, ledger, force: DRY,
    daily: has('daily'), wantAnalysis: has('analysis'),
    analysis: existsSync(join(DIR, 'analysis')) ? readdirSync(join(DIR, 'analysis')).filter((n) => n.endsWith('.md')) : [],
  });
if (!todo.length) { log('올릴 새 글이 없다'); process.exit(0); }
// 2026-12-08: 로그아웃이면 하루 30번 헛시도했다(12/7·12/8). 풀린 걸 확인한 뒤로는 24시간에 한 번만 다시 본다.
//   다시 로그인하면(naver-login.mjs) 쿠키가 생겨 다음 확인에서 바로 이어 간다. LOGIN_WAIT_FORCE=1 이면 기다리지 않는다.
const LOGGED_OUT_MARK = join(SHOTS, 'logged-out.json');
try {
  const mark = JSON.parse(readFileSync(LOGGED_OUT_MARK, 'utf8')); const at = Date.parse(mark.at);
  // 표시를 쓴 뒤 쿠키 파일이 바뀌었으면(사람이 다시 로그인) 기다리지 않는다.
  let relogged = false; try { relogged = statSync(join(PROFILE, 'Default', 'Cookies')).mtimeMs > (mark.cookieMtime ?? at); } catch {}
  // 정해진 시각의 자동 실행(--daily)만 기다린다 — 사람이 --file 로 돌리면 바로 해 본다.
  if (has('daily') && process.env.LOGIN_WAIT_FORCE !== '1' && !relogged && Date.now() - at < 24 * 3600e3) {
    console.log(`⏭  네이버 로그아웃 확인 뒤 24시간 대기(${mark.at}) — 다시 로그인하면 바로 이어 간다, 지금 강제: LOGIN_WAIT_FORCE=1`);
    process.exit(0);
  }
} catch {}

mkdirSync(SHOTS, { recursive: true });
// 12/01: 로그인 때(보이는 크롬)와 같은 UA — 헤드리스 표시가 붙으면 다른 기기로 보일 수 있다(lib/studio-ua chromeUA).
const ctx = await chromium.launchPersistentContext(PROFILE, { headless: true, channel: 'chrome', viewport: { width: 1300, height: 1000 }, locale: 'ko-KR', userAgent: chromeUA() });
await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://blog.naver.com' });
let failed = 0;
let loggedOut = false;
try {
  if (!(await ctx.cookies('https://naver.com')).some((c) => c.name === 'NID_AUT')) {
    // 2026-11-19: 종전엔 여기서 던진 오류가 run.log 에 안 남아 11/15~19 닷새 동안 '브라우저 닫음' 만 찍혔다.
    failed += 1;
    log('❌ 로그인이 풀렸다 — node scripts/naver-login.mjs 로 다시 로그인 필요(사람이 한다)');
    loggedOut = true;
    todo.length = 0;
  }
  else { try { rmSync(LOGGED_OUT_MARK, { force: true }); } catch {} }
  for (const { file, key } of todo) {
    const md = readFileSync(file, 'utf8');
    const title = extractTitle(md);
    if (!title) { log(`⚠ 제목이 없어 건너뛴다: ${key}`); continue; }
    if (!key.startsWith('analysis/')) {
      // 하루 브리핑은 Blogger 와 같은 저품질 관문을 거친다. 비교 대상은 네이버에 이미 올린 글.
      const prev = Object.keys(ledger).filter((k) => k !== key && ledger[k]?.url)
        .map((k) => { try { return readFileSync(join(DIR, k), 'utf8'); } catch { return ''; } }).filter(Boolean);
      const q = checkQuality(md, prev);
      if (!q.ok) { log(`⚠ 저품질로 판단해 올리지 않는다: ${key} — ${q.issues.join(' / ')}`); continue; }
    }
    try {
      const logNo = UPDATE ? (/\/(\d{9,})$/.exec(ledger[key]?.url ?? '') ?? [])[1] : null;
      if (UPDATE && !logNo) throw new Error('고칠 글의 주소가 기록에 없다');
      if (!UPDATE && ledger[key]?.url && !DRY) { log(`이미 올린 글이다(${ledger[key].url}) — 고치려면 --update`); continue; }
      // 2026-11-19 사장님: 글마다 그림 3~6장(lib/blog-cards — 글 숫자로 직접 만든 카드 + 우리 증시 쇼츠 썸네일). Blogger 와 같은 그림.
      const vid = pickBlogShort(shortsRows(), { before: ledger[key]?.at ?? new Date().toISOString() })?.video_id ?? null;
      const pics = await prepareCardImages(relinkVideo(stripFrontComment(md), vid), key, { outDir: join(ROOT, 'reports/blog-img') });
      const r = await postOne(ctx, { key, title, html: naverHtml(mdToHtml(withBlogAd(pics.md, { source: 'naver', medium: 'post_body', version: adVersionFor(key) }))), md, tags: tagsFor(key, md), logNo, images: pics.cards.length });
      if (r.url) {
        ledger[key] = { ...ledger[key], url: r.url, title, ...(logNo ? { updatedAt: new Date().toISOString() } : { at: new Date().toISOString() }) };
        writeFileSync(LEDGER, JSON.stringify(ledger, null, 1));
      }
    } catch (e) {
      failed += 1;
      log(`❌ ${key}: ${e.message}`);
    }
  }
} finally {
  // 브라우저 닫기는 30초까지만 기다린다. 넘으면 이 프로필로 뜬 크롬만 끄고 그 사실을 적는다 —
  //   기다리다 크론 시간 초과로 죽으면 올라간 글도 실패로 남고, 남은 크롬은 나중에 정리 잡이 거둬야 했다.
  const t0 = Date.now();
  const closed = await Promise.race([ctx.close().then(() => true), new Promise((r) => setTimeout(() => r(false), 30000))]);
  if (closed) log(`브라우저 닫음 (${((Date.now() - t0) / 1000).toFixed(1)}초)`);
  else {
    let pids = '';
    try { pids = execFileSync('pgrep', ['-f', `--user-data-dir=${PROFILE}`], { encoding: 'utf8' }).trim().split('\n').join(' '); } catch {}
    log(`⚠ 브라우저가 30초 안에 안 닫혔다 — 이 프로필 크롬을 끈다(pid ${pids || '없음'})`);
    for (const pid of pids.split(' ').filter(Boolean)) { try { process.kill(Number(pid), 'SIGKILL'); } catch {} }
  }
}
// 표시는 브라우저를 닫은 **뒤에** 쓴다 — 닫을 때 크롬이 쿠키 파일을 다시 써서, 앞에 쓰면 '다시 로그인했다' 로 잘못 읽힌다.
if (loggedOut) {
  let cookieMtime = null; try { cookieMtime = statSync(join(PROFILE, 'Default', 'Cookies')).mtimeMs; } catch {}
  try { writeFileSync(LOGGED_OUT_MARK, JSON.stringify({ at: new Date().toISOString(), cookieMtime })); } catch (e) { log(`⚠ 로그아웃 표시를 못 씀 — 다음 실행도 브라우저를 연다: ${e.message}`); }
}
process.exit(failed ? 1 : 0);

/** 글 하나를 스마트에디터에 채우고 발행한다. 발행 뒤에는 글 주소를 열어 제목이 보이는지 확인한다. */
async function postOne(ctx, { key, title, html, md, tags, logNo: editNo = null, images = 0 }) {
  const page = await ctx.newPage();
  // '작성 중인 글이 있습니다' 같은 브라우저 대화상자는 이어 쓰지 않는다(취소).
  page.on('dialog', (d) => d.dismiss().catch(() => {}));
  const shot = (n) => page.screenshot({ path: join(SHOTS, `${key.replace(/\W+/g, '_')}-${n}.png`) });
  try {
    await page.goto(editNo ? `https://blog.naver.com/${blogId}/postupdate?logNo=${editNo}` : `https://blog.naver.com/${blogId}/postwrite`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.se-documentTitle', { timeout: 30000 });
    // 임시저장 글 이어쓰기 안내 → 새로 쓴다. 도움말 패널은 닫는다.
    const cancel = page.locator('.se-popup-button-cancel');
    if (await cancel.count()) await cancel.first().click();
    const help = page.locator('.se-help-panel-close-button');
    if (await help.count() && await help.first().isVisible()) await help.first().click();

    if (editNo) {
      // 고치기: 제목은 그대로 두고 본문 전체를 골라 새 본문으로 덮는다.
      const cur = (await page.locator('.se-documentTitle').innerText()).trim();
      if (cur !== title) { await page.locator('.se-documentTitle .se-text-paragraph').first().click(); await page.keyboard.press('Meta+A'); await page.keyboard.insertText(title); }
    } else {
      await page.locator('.se-documentTitle .se-text-paragraph').first().click();
      await page.keyboard.insertText(title);
    }

    // 본문은 실제 붙여넣기로 넣는다. 합성 paste 이벤트는 편집기가 무시한다(10/26 실측: 본문 빈 채로 남음).
    //   헤드리스 크롬의 클립보드는 브라우저 안에만 있다 — 맥의 클립보드는 안 건드린다(pbpaste 전후 같음 확인).
    await page.locator('.se-component:not(.se-documentTitle) .se-text-paragraph').first().click();
    if (editNo) { await page.keyboard.press('Meta+A'); await page.keyboard.press('Meta+A'); await page.keyboard.press('Backspace'); await page.waitForTimeout(500); }
    await page.evaluate(async (h) => {
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([h], { type: 'text/html' }),
        'text/plain': new Blob([h.replace(/<[^>]+>/g, ' ')], { type: 'text/plain' }),
      })]);
    }, html);
    await page.keyboard.press('Meta+V');
    await page.waitForTimeout(3000);

    // 붙여 넣은 본문이 실제로 들어갔는지 — 본문 문장 몇 개가 편집기에 보여야 한다.
    const probes = stripFrontComment(md).split('\n').filter((l) => /^[가-힣A-Za-z]/.test(l) && l.length > 25).slice(0, 3).map((l) => l.slice(0, 18));
    const body = await page.locator('.se-content').innerText();
    const missing = probes.filter((p) => !body.includes(p));
    if (!body.includes(title) || missing.length) { await shot('fill-fail'); throw new Error(`본문이 덜 들어갔다: ${missing.join(' | ') || '제목'}`); }
    // 고치기에서 옛 본문이 남으면 같은 문장이 두 번 나온다.
    const twice = probes.filter((p) => body.split(p).length > 2);
    if (twice.length) { await shot('fill-dup'); throw new Error(`옛 본문이 남았다: ${twice.join(' | ')}`); }
    // 그림이 실제로 편집기에 들어갔는지 센다 — 붙여 넣은 그림이 빠지면 그림 없는 글이 조용히 올라간다.
    const got = await page.locator('.se-content .se-component.se-image, .se-content .se-component.se-imageStrip').count();
    if (got < images) { await shot('image-fail'); throw new Error(`그림이 ${images}장 중 ${got}장만 들어갔다`); }
    log(`${key}: 제목·본문 채움 (${body.length}자 · 그림 ${got}장)`);
    // 편집기는 안쪽 상자가 스크롤된다(전체 화면 찍기로는 첫 화면만 나온다) — 그 상자를 내려가며 찍는다.
    const scroller = () => [...document.querySelectorAll('*')].find((e) => e.scrollHeight > e.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(e).overflowY));
    await page.evaluate(`(${scroller})()?.scrollTo(0, 0)`);
    for (let i = 0, more = true; more && i < 12; i += 1) {
      await shot(`body${i}`);
      more = await page.evaluate((src) => {
        const el = eval(src)();
        if (!el) return false;
        const before = el.scrollTop; el.scrollTop += el.clientHeight - 120; return el.scrollTop > before;
      }, `(${scroller})`);
      await page.waitForTimeout(300);
    }

    await page.locator('button[class*=publish_btn]').first().click();
    const panel = page.locator('[class*=layer_publish]');
    await panel.waitFor({ timeout: 15000 });
    await panel.locator('button[class*=selectbox_button]').first().click();
    await panel.getByText(CATEGORY, { exact: true }).first().click();
    await page.waitForTimeout(500);
    const chosen = (await panel.locator('button[class*=selectbox_button]').first().innerText()).trim();
    if (!chosen.includes(CATEGORY)) { await shot('category-fail'); throw new Error(`카테고리 선택 실패: ${chosen}`); }
    const tagBox = panel.locator('input[placeholder*="태그"]').first();
    for (const t of editNo ? [] : tags) { await tagBox.click(); await page.keyboard.insertText(t); await page.keyboard.press('Enter'); }
    const tagText = await panel.innerText();
    const lostTags = tags.filter((t) => !tagText.includes(t));
    if (lostTags.length) log(`⚠ 태그가 안 붙었다: ${lostTags.join(', ')}`);
    await shot('panel');
    if (DRY) { log(`${key}: 발행 직전까지 확인(--dry-run) — 카테고리 ${chosen}`); return {}; }

    await panel.locator('button[class*=confirm_btn]').first().click();
    // 11/30: 발행을 눌렀는데 글 주소로 안 넘어가고 60초가 지났다 — 무엇이 막았는지(확인 창·인증 등) 화면을 남기고 그대로 실패한다.
    await page.waitForURL((u) => postedLogNo(u.href) != null, { timeout: 60000 })
      .catch(async (e) => { await shot('publish-stuck'); log(`발행 뒤 주소: ${page.url().slice(0, 120)}`); throw e; });
    const logNo = postedLogNo(page.url());
    const url = `https://blog.naver.com/${blogId}/${logNo}`;
    // 되읽기: 글 화면(PostView)에 제목이 실제로 보여야 올라간 것으로 친다.
    await page.goto(`https://blog.naver.com/PostView.naver?blogId=${blogId}&logNo=${logNo}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);
    const seen = await page.locator('body').innerText();
    if (!seen.includes(title.slice(0, 20))) { await shot('verify-fail'); throw new Error(`발행 뒤 글에서 제목을 못 찾았다: ${url}`); }
    await shot('posted');
    log(`✅ ${key} → ${url}`);
    return { url };
  } finally {
    await page.close();
  }
}
