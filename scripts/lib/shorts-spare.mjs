/**
 * shorts-spare.mjs — 예비 쇼츠. 미리 만들어 두고, 정규 렌더가 실패·지연되면 예비를 올린다. (2026-09-26 신설)
 *
 * 사장님: "시간이 지나서 못올린다는게 말이됨? 예비를 계속 뽑아놔야지"
 * 실측: 9/26 21:45 회차가 Dropbox 락 파일 open 에서 1시간 44분 멈춰 통째로 안 나갔다(그 결함은 flow-omni 에서 고쳤다).
 *   어떤 이유로든 렌더가 막히면 그 시각은 비어 버린다 — 예비가 있으면 그 자리를 메운다.
 * 규칙: 6시간 안에 만든 것만(뉴스는 늦으면 가치가 없다) · 그 이슈가 이미 나갔으면 못 쓴다 · 쓴 예비는 지운다.
 * 예비 폴더: <MEDIA_ROOT>/spares/<시각>/ — 안의 파일 이름은 정규 산출물과 같다(SPARE_FILES).
 */
import { existsSync, readdirSync, readFileSync, copyFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { createHash } from 'crypto';
import { tmpdir } from 'os';
import { SAFE_VER } from './shorts-layout.mjs';
import { brandCardOnly } from './live-switch.mjs';

/**
 * 예비 폴더. 2026-09-28: 드라이브(MEDIA_ROOT/spares) → **로컬 임시폴더**. 드라이브 파일은 온라인 전용으로 내려가거나
 *   동기화 중 잠겨 읽기·복사가 실패하거나(9/28 21:45 EDEADLK) 멈춘다 — 예비는 그럴 때 쓰는 것이라 같은 곳에 두면 안 된다.
 *   예비는 6시간짜리 중간물이다(미디어 보관 규칙: 중간물은 임시폴더).
 */
export function spareDir(env = process.env) {
  return env.SHORTS_SPARE_DIR || join(tmpdir(), 'flowvium-spares');
}

// thumbBg(10/28): 썸네일 관문이 같은 사진에 고친 글로 다시 굽는 배경(lib/shorts-thumb).
export const SPARE_FILES = { video: 'shorts-ko.mp4', thumb: 'shorts-ko-thumb.jpg', meta: 'shorts-ko-meta.json', credits: 'shorts-ko-credits.txt', thumbBg: 'shorts-ko-thumb-bg.jpg' };

/** 12/23 브랜드 카드만 쓸 때: 옛 카드가 붙은 편은 바꿔 구운 사본(swap-brand-card)이 있을 때만 쓴다. */
export const BRAND_VIDEO = 'shorts-ko-brand.mp4';
export const AISVI_VIDEO = 'shorts-ko-aisvi.mp4';   // 끝에 AISVI 광고를 붙인 사본 — 네 편씩 번갈아(lib/promo-card promoFor)
const oldCard = (s) => s.meta.promo === 'flowvium' && s.meta.card !== 'brand';
const cardOk = (s) => !brandCardOnly() || !oldCard(s) || existsSync(join(s.dir, BRAND_VIDEO));

/** 영상·메타가 다 있는 예비들(새것 먼저). */
export function listSpares(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    const d = join(dir, name);
    try {
      if (!statSync(d).isDirectory()) continue;
      if (!existsSync(join(d, SPARE_FILES.video)) || !existsSync(join(d, SPARE_FILES.meta))) continue;
      const meta = JSON.parse(readFileSync(join(d, SPARE_FILES.meta), 'utf8'));
      out.push({ dir: d, meta, createdAt: Date.parse(meta.createdAt ?? '') || statSync(d).mtimeMs });
    } catch { /* 깨진 예비는 건너뛴다 */ }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * 앞 편과 구성(배치·움직임)이 다른 후보를 앞으로. 2026-11-24: 예비·상시 편은 구울 때 구성(대개 classic·still)대로 나가
 *   11/21~23 실제 발행 기준 같은 구성이 6쌍 연속 나갔다(채널 지침 '앞 편과 같은 구성 금지'는 정규 렌더에만 걸려 있었다).
 *   다른 게 없으면 같은 것도 그대로 둔다 — 빈 회차가 같은 구성보다 나쁘다. prev = db.lastShortsCombo().
 */
export function preferOtherCombo(list, prev) {
  if (!prev?.layout && !prev?.motion) return list;
  const same = (s) => (s.meta.layout ?? 'classic') === (prev.layout ?? 'classic') && (s.meta.motion ?? 'still') === (prev.motion ?? 'still');
  return [...list.filter((s) => !same(s)), ...list.filter(same)];
}

/** 12/10 폰 안전영역 배치(meta.safeArea = SAFE_VER)로 구운 편을 먼저 — 옛 배치 편은 그것밖에 없을 때만(빈 칸보다는 낫다).
 *  안에서는 앞 편과 다른 구성 먼저(preferOtherCombo) 그대로. */
export function safeFirst(list, prev) {
  const isNew = (s) => s.meta?.safeArea === SAFE_VER;
  return [...preferOtherCombo(list.filter(isNew), prev), ...preferOtherCombo(list.filter((s) => !isNew(s)), prev)];
}

/** 쓸 수 있는 예비 하나(앞 편과 다른 구성 중 가장 새것, 없으면 가장 새것) 또는 null. */
export function pickSpare({ dir, maxAgeH = 6, isPublished = () => false, now = Date.now(), prev = null, ok = () => true }) {
  return safeFirst(listSpares(dir).filter((s) => now - s.createdAt <= maxAgeH * 3600e3 && !isPublished(s.meta.keyword) && ok(s) && cardOk(s)), prev)[0] ?? null;
}

/** 예비 목표(시간). 2026-12-05 사장님(Mac mini2 경유): 모든 채널 120시간(전에는 36시간).
 *  뉴스 예비는 6시간 안 것만(pickSpare maxAgeH) 그대로 — 그 위에 상시 쇼츠 풀을 하루 편수 × 목표 시간만큼 둔다. */
export const RESERVE_TARGET_H = 120;
/** 상시 쇼츠 풀 목표 편수 = 올림(하루 공개 편수 × 목표/24). 하루 편수를 모르면 예전 15, 위로는 80(그림 할당량·디스크). */
/** 지금 바로 올릴 수 있는 상시 편 — 만드는 중(.part)이거나 허락 없는 곡이 든 편은 뺀다.
 *  12/25: 못 쓰는 29편까지 세어 6편을 "예비 137시간"이라 보고했다. */
/** 바로 쓸 수 있는 편을 이만큼 두면 다시 만들기를 쉰다 — 하루 네 칸 × 이틀. */
export const READY_KEEP = Number(process.env.EVERGREEN_KEEP || 8);
export const usableSpares = (list, musicOk) => list.filter((x) => !x.dir.endsWith('.part') && musicOk(x.meta));

export function evergreenTarget(perDay, hours = RESERVE_TARGET_H) {
  const n = Number(perDay);
  if (!(n > 0)) return 15;
  return Math.min(80, Math.ceil(Math.round(n * hours / 24 * 100) / 100));
}

/**
 * 상시 쇼츠 풀(2026-10-28 Mac mini2, 사장님 위임 — "테크이슈와 같은 규칙, 36시간치").
 *   날짜·가격 없는 주식 상식(scripts/video/make-evergreen-short.mjs)이라 기한이 없다. 뉴스 예비가 없을 때만 쓴다.
 *   자리는 저장소 reports/video(로컬·깃 밖) — 임시폴더는 며칠 안 쓰면 macOS 가 비우고, 드라이브는 멈춘다(위 spareDir).
 */
export function evergreenDir(env = process.env) {
  return env.SHORTS_EVERGREEN_DIR || resolve(new URL('../..', import.meta.url).pathname, 'reports/video/evergreen-pool');
}

/** 파일 내용 지문(sha1) — 표지 점검 뒤 썸네일이 바뀌었는지 본다. */
export function fileSha(f) { return createHash('sha1').update(readFileSync(f)).digest('hex'); }

/** 첫 화면이 썸네일 관문(lib/thumb-gate)을 통과했고 그 뒤 영상이 안 바뀌었는가 — 메타 cover {passed, sha(영상)}.
 *  10/28 저녁 사장님(Mac mini2 경유): 점수를 못 받은 썸네일은 안 올린다. 밤(ChatGPT 대기열 쉼)에는 미리 통과한 편만 나갈 수 있다. */
export function coverPassed(spare) {
  const c = spare?.meta?.cover;
  if (!c?.passed || !c.sha) return false;
  // 지문은 영상 — 막는 관문이 영상 첫 화면이다(10/28 저녁, 쇼츠 피드는 첫 화면을 보여 준다).
  try { return fileSha(join(spare.dir, SPARE_FILES.video)) === c.sha; } catch { return false; }
}

/** 표지를 다시 매길 값어치가 있나 — 3번 상한은 점수로 떨어진 판만 센다.
 *  매긴 점수가 모두 기준 이상인데 심판 하나 이상이 못 매겼으면(대기열 한도·크롬 꺼짐) 마지막 확인 3시간 뒤 다시 묻는다.
 *  11/01: pbr·rate-cut 이 agy 7.5·Claude 7 인데 10/30 ChatGPT 대기열 한도로 0/3 → 3번이 차서 영영 안 매겨졌다. */
export function coverRecheckable(c, floor, now = Date.now()) {
  if ((c?.attempts ?? 0) < 3) return true;
  const v = ['chatgpt', 'agy', 'claude'].map((k) => c[k]);
  const nums = v.filter((x) => typeof x === 'number');
  const onlyUnscored = nums.length > 0 && nums.length < v.length && nums.every((x) => x >= floor);
  return onlyUnscored && now - Date.parse(c.checkedAt ?? 0) >= 3 * 3600e3;
}

/** 다시 매길 때 이미 매긴 심판(3번 가운데 값)은 적힌 값을 쓴다 — 다시 굴리지 않는다(11/01). 영상이 바뀌었으면 base 그대로(전부 새로). */
export function reuseScoredJudges(c, videoSha, base) {
  if (!c?.sha || c.sha !== videoSha) return base;
  const out = { ...base };
  for (const k of Object.keys(base)) if (typeof c[k] === 'number') out[k] = async () => ({ score: c[k], weak: '', text: '' });
  return out;
}

/** 풀에서 하나 — 이미 나간 주제 빼고, 먼저 만든 것부터. 만드는 중(<id>.part)은 집지 않는다. ok 로 더 거른다(표지 통과 등). */
export function pickEvergreen({ dir, isPublished = () => false, ok = () => true, prev = null }) {
  return safeFirst(listSpares(dir).filter((s) => !s.dir.endsWith('.part') && !isPublished(s.meta.keyword) && ok(s) && cardOk(s))
    .sort((a, b) => a.createdAt - b.createdAt), prev)[0] ?? null;
}

/** 오래됐거나 이미 나간 예비를 지운다. 지운 개수. */
export function pruneSpares({ dir, maxAgeH = 6, isPublished = () => false, now = Date.now() }) {
  let n = 0;
  for (const s of listSpares(dir)) {
    if (now - s.createdAt > maxAgeH * 3600e3 || isPublished(s.meta.keyword)) { rmSync(s.dir, { recursive: true, force: true }); n++; }
  }
  return n;
}

/** 예비를 정규 산출물 자리(<mediaRoot>/shorts-<locale>.*)로 옮기고 예비 폴더를 지운다. */
export function promoteSpare(spare, mediaRoot, locale = 'ko', { promo = null } = {}) {
  if (!spare) return null;
  const to = (f) => join(mediaRoot, f.replace('shorts-ko', `shorts-${locale}`));
  const aisvi = promo === 'aisvi' && spare.meta.promo === 'flowvium' && existsSync(join(spare.dir, AISVI_VIDEO));
  for (const f of Object.values(SPARE_FILES)) {
    const src = join(spare.dir, f !== SPARE_FILES.video ? f : aisvi ? AISVI_VIDEO : brandCardOnly() && oldCard(spare) ? BRAND_VIDEO : f);
    if (existsSync(src)) copyFileSync(src, to(f));
    else if ((f === SPARE_FILES.credits || f === SPARE_FILES.thumbBg) && existsSync(to(f))) rmSync(to(f));   // 지난 회차 크레딧·배경이 섞이지 않게
  }
  if (aisvi) writeFileSync(to(SPARE_FILES.meta), JSON.stringify({ ...spare.meta, promo: 'aisvi', card: null }, null, 2));   // 실제로 붙은 광고를 기록한다
  rmSync(spare.dir, { recursive: true, force: true });
  return { keyword: spare.meta.keyword, from: spare.dir, promo: aisvi ? 'aisvi' : spare.meta.promo ?? null };
}
