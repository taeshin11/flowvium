/**
 * evergreen-check.mjs — 상시 쇼츠(예비 풀) 대본 규칙. (2026-10-28 신설)
 *
 * Mac mini2(사장님 위임) 10/28: "테크이슈와 같은 규칙. 36시간치 상시 쇼츠를 예비로 — 날짜·가격 없는 설명(PER·금리 인하·거래량)."
 *   정규 렌더가 실패하거나 뉴스 파이프라인이 멎었을 때만 나간다. 언제 나갈지 모르니 **언제 봐도 맞는 말**이어야 한다.
 * 막는 것: 날짜·시점 말(오늘·올해·10월…) · 가격·수준(원·달러·포인트·%·억·조) · 사라·팔라 ·
 *   화면에 안 들어가는 길이(훅 11자×2 를 넘으면 shorts-layout fitHook 이 앞을 잘라 버린다 · 쇼츠 제목 38자).
 * 되는 것: 개념 숫자 — 배수(10분의 1)·기간(1년·52주)·눈금(0부터 100).
 */
import { CALL } from './comment-reply.mjs';
import { repeatsTitle, restatesTitle } from './hook-overlap.mjs';
import { hookLines, SAFE_VER } from './shorts-layout.mjs';
import { storyArc, HOOK_TYPES, ENDING_TYPES } from './story-arc.mjs';

const DATE = /\d{4}\s*년|\d{1,2}\s*월(?![가-힣])|\d{1,2}\s*월\s*\d|\d{1,2}\s*일(?=[\s,.]|$)|오늘|어제|내일|올해|작년|내년|요즘|최근|이번\s?주|지난\s?주(?=[\s에의는,.]|$)/;
const PRICE = /\d[\d,.]*\s*(?:만|천|백)?\s*(?:원|달러|엔|위안|포인트|%)|\d[\d,.]*\s*(?:억|조)(?![가-힣])|\d[\d,.]*\s*(?:억|조)\s*(?:원|달러)?\s*(?:규모|짜리|회사)/;
export const HOOK_MAX = 22;      // shorts-layout fitHook(11×2)
export const TITLE_MAX = 38;     // video-publish SHORTS_TITLE_MAX 46 − ' #Shorts'
const SAY_MIN = 12, SAY_MAX = 120;

/** @returns {{ok:boolean, why:string[]}} */
/** 12/20 구성 원칙(Mac mini2): data.storyFrom 번째 편부터 훅·결말·반전 칸이 있어야 한다(그 전 편은 그대로). */
export function storyRequired(data, item) {
  const from = Number.isInteger(data?.storyFrom) ? data.storyFrom : Infinity;
  return (data?.items ?? []).indexOf(item) >= from;
}

export function checkEvergreen(item, { requireStory = false } = {}) {
  const why = [];
  const texts = [['제목', item?.title], ...(item?.scenes ?? []).flatMap((s, i) => [[`${i + 1}훅`, s.hook], [`${i + 1}대사`, s.say]])];
  for (const [k, t] of texts) {
    const s = String(t ?? '');
    if (DATE.test(s)) why.push(`${k} 날짜·시점: ${s.match(DATE)[0]}`);
    if (PRICE.test(s)) why.push(`${k} 가격·수준: ${s.match(PRICE)[0]}`);
    if (CALL.test(s)) why.push(`${k} 사라·팔라: ${s.match(CALL)[0]}`);
  }
  const title = String(item?.title ?? '').trim();
  if (!title || title.length > TITLE_MAX) why.push(`제목 길이 ${title.length}(1~${TITLE_MAX})`);
  const scenes = item?.scenes ?? [];
  if (scenes.length < 2 || scenes.length > 5) why.push(`장면 ${scenes.length}개(2~5)`);
  scenes.forEach((s, i) => {
    const h = String(s.hook ?? '').replace(/\s+/g, ' ').trim();
    const say = String(s.say ?? '').trim();
    if (!h || h.length > HOOK_MAX) why.push(`${i + 1}훅 길이 ${h.length}(1~${HOOK_MAX})`);
    if (say.length < SAY_MIN || say.length > SAY_MAX) why.push(`${i + 1}대사 길이 ${say.length}(${SAY_MIN}~${SAY_MAX})`);
    if (!String(s.image ?? '').trim()) why.push(`${i + 1}그림 설명 없음`);
  });
  // 10/28 첫 화면 관문: 첫 훅이 제목을 되풀이하면 첫 화면이 아무것도 더하지 않는다(세 심판 모두 지적 — lib/hook-overlap).
  if (scenes[0] && repeatsTitle(scenes[0].hook, title)) why.push(`1훅이 제목을 되풀이: "${scenes[0].hook}"`);
  // 첫 대사 = 첫 화면 아래 자막. 이것도 제목을 다시 말하면 첫 화면이 더하는 게 없다(10/28 Mac mini2).
  if (scenes[0] && restatesTitle(scenes[0].say, title)) why.push(`1대사가 제목을 다시 말함: "${scenes[0].say}"`);
  if (requireStory) {
    const a = storyArc(scenes);
    if (a.hook === '없음') why.push(`1장면 훅 유형 없음(hookType: ${HOOK_TYPES.join('|')})`);
    if (a.ending === '없음') why.push(`마지막 장면 결말 유형 없음(endingType: ${ENDING_TYPES.join('|')})`);
    if (a.twistSec == null) why.push('반전 장면 없음(2번 장면부터 twist:true)');
  }
  return { ok: why.length === 0, why };
}

/** 풀에 구운 편이 지금 대본과 다른가 — 훅 전부와 대사 전부(메타 hooks·bodies[0] = 대사를 이은 것)를 본다.
 *  10/28: 첫 훅·첫 대사를 고쳐 썼는데 이미 구운 편은 옛 말 그대로였다. 채우기(make-evergreen-short)가 이걸로 골라 다시 굽는다. */
export function isStale(meta, item) {
  const hooks = item.scenes.map((s) => s.hook);
  const body = item.scenes.map((s) => s.say).join(' ');
  // 10/28: 대본이 같아도 훅 줄바꿈 규칙이 바뀌면 화면이 다르다 — 구운 줄(meta.hookLines)이 지금 규칙과 다르면 다시
  const lines = JSON.stringify(item.scenes.map((s) => hookLines(s.hook)));
  return JSON.stringify(meta?.hooks ?? null) !== JSON.stringify(hooks) || String(meta?.bodies?.[0] ?? '') !== body
    || JSON.stringify(meta?.hookLines ?? null) !== lines
    || !meta?.opening3s   // 12/05 첫 3초(0초 소리·움직임·컷, lib/opening-check) 전에 구운 편은 다시 굽는다
    || meta?.safeArea !== SAFE_VER;   // 12/10 폰 안전영역 전 배치(글자가 y 250 위·x 930 밖)로 구운 편
}

/**
 * 풀에서 다시 구울 편 — 대본·줄바꿈·첫 3초 규칙이 바뀐 편. 표지 관문(썸네일 채점)과 상관없이 고른다
 *   (12/05: 관문 고리 안에 있어서 관문을 끈 11/02 부터 한 편도 다시 굽지 않았다). 12/07 neon 패치(3자 채점 뒤).
 * 그림이 캐시에 있으면 그림 창이 아니어도 된다(음성·합성만). 원래 고른 배치·움직임을 그대로 돌려준다.
 * @returns {{item:object, dir:string, layout:string|undefined, motion:string|undefined}[]}
 */
export function staleRebakes(spares, items, { hasCache, canDraw, musicOk = () => true }) {
  const out = [];
  for (const sp of spares) {
    if (!sp?.meta?.id) continue; // 메타나 id가 없는 풀은 건너뛴다
    const item = items.find((x) => x.id === sp.meta.id);
    if (!item || (!isStale(sp.meta, item) && musicOk(sp.meta))) continue;
    if (!(canDraw || hasCache(item.id))) continue;
    out.push({ item, dir: sp.dir, layout: sp.meta.layout, motion: sp.meta.motion });
  }
  return out;
}

/** 이미 발행된 편을 되살리지 않도록, 자식 커밋(<dest>.part → <dest>) 직전 확인한다. */
export function shouldCommit({ id, isPublishedNow }) {
  return !isPublishedNow(id);
}

/**
 * 다시 구울 편 목록을 자식 프로세스로 순서대로 굽는다.
 * 종료 0=성공, 3=그림 한도 소진(즉시 중단), 그 외=실패(로그 남기고 계속).
 */
export async function runRebakes(list, deps) {
  const {
    spawn,
    exists,
    waitReport = async () => 'ok',
    canDrawNow = () => true,
    hasCache = () => false,
    baseEnv = process.env,
    log = () => {},
  } = deps;

  const done = [];
  const failed = [];
  const skipped = [];
  let quotaHit = false;
  let timedOut = false;

  for (const r of list) {
    const id = r.item.id;
    if (await waitReport() === 'timeout') {
      timedOut = true;
      break;
    }
    if (!exists(r.dir)) { // 그 사이 발행이 가져갔다
      log(`다시 굽기 건너뜀(${id}) — 풀 디렉터리 사라짐`);
      skipped.push(id);
      continue;
    }
    if (!hasCache(id) && !canDrawNow()) { // 캐시 없는 편은 직전 한도를 다시 확인
      log(`다시 굽기 건너뜀(${id}) — 캐시 없고 그림 한도 대기 중`);
      skipped.push(id);
      continue;
    }

    log(`규칙이 바뀌어 다시 굽는다 — ${id} (${r.layout ?? '?'}·${r.motion ?? '?'})`);
    const env = { ...baseEnv };
    if (r.layout) env.SHORTS_LAYOUT = r.layout;
    else delete env.SHORTS_LAYOUT; // 미지정 시 부모 env 누수 차단
    if (r.motion) env.SHORTS_MOTION = r.motion;
    else delete env.SHORTS_MOTION;

    const child = await spawn(id, env);
    if (child.status === 3) {
      quotaHit = true;
      break;
    }
    if (child.status === 0 && !child.error) {
      done.push(id);
      continue;
    }
    const errMsg = child.error?.message ? ` (${child.error.message})` : '';
    log(`  다시 굽기 실패(${id}) — 종료 ${child.status ?? child.signal ?? '?'}${errMsg}, 옛 편은 풀에 그대로`);
    failed.push(id);
  }

  return { quotaHit, timedOut, done, failed, skipped };
}
