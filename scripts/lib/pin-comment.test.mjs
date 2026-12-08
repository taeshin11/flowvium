#!/usr/bin/env node
/**
 * pin-comment.test.mjs — 업로드 직후 홍보 댓글을 달고 바로 확인하는가. 2026-10-08 신설.
 *
 * 사장님 "aisviagent.com 광고를 쿠팡파트너스 링크 달듯이 댓글에" + "영상 업로드 후 댓글 달렸는지 바로바로 체크하는걸 원칙으로".
 * Mac mini2 공지(사장님 원칙): 공개 직후 시청자 화면에서 ①고정 댓글이 보이는지 ②작성자가 그 채널인지 ③고정됐는지,
 *   링크 댓글은 스팸 필터로 사라질 수 있어 10분 뒤 다시 확인.
 * → 업로드 직후 yt-pin-comment 를 띄운다: 로그인 상태로 달기·고정·되읽기(①②③) 후 10분 뒤 **로그아웃 브라우저**로 다시 본다
 *   (주인 화면에는 걸러진 댓글도 보일 수 있다 — 시청자 화면이 기준).
 */
import { readFileSync } from 'node:fs';
let fail = 0;
const ok = (m) => console.log(`  PASS  ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); fail++; };
const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const pub = src('video-publish.mjs');
(/yt-pin-comment\.mjs/.test(pub) && /--then-verify/.test(pub)) ? ok('[1] 쇼츠 발행 직후 댓글 달기 + 10분 뒤 재확인을 띄운다') : bad('[1] video-publish 가 댓글 단계를 안 띄운다');
const rd = src('video/make-daily-roundup.mjs');
(/yt-pin-comment\.mjs/.test(rd) && /--then-verify/.test(rd) && /'long'/.test(rd)) ? ok('[2] 총정리 롱폼 업로드 직후에도(링크 눌리는 utm 판)') : bad('[2] 총정리에 댓글 단계 없음');
const pc = src('yt-pin-comment.mjs');
(/then-verify/.test(pc) && /chromium\.launch\(/.test(pc) && /@flowvium/.test(pc) && /offsetWidth \|\| b\.offsetHeight/.test(pc)) ? ok('[3] 재확인은 로그아웃 브라우저 · 작성자 @flowvium · 고정 표시가 보이는지') : bad('[3] 재확인 조건 부족');
// 2026-10-13 사장님 지시(Mac mini2 경유, "광고 시간 최소화"): AISVI 광고는 한 줄로만 —
//   "무료 AI 비서 AISVI, aisviagent.com, 가입 없이 바로 무료 체험". 고정댓글·설명란·끝 카드 모두 같은 말. 새 편부터.
const { AD_LINE, withAdLine } = await import('./ad-line.mjs');
const { uploadRequestBody } = await import('./youtube.mjs');
(AD_LINE === '무료 AI 비서 AISVI, aisviagent.com, 가입 없이 바로 무료 체험') ? ok('[4] 광고 한 줄은 지시 그대로') : bad(`[4] AD_LINE ${AD_LINE}`);
// 2026-11-25 사장님(Mac mini2 경유, 플로비움 고정 댓글 화면을 보고): 고정 댓글은 '카톡에서 AISVI 검색' 문구로, aisviagent.com 링크는 뺀다.
//   설명란·끝 카드(AD_LINE)는 그대로 — 바뀐 건 고정 댓글뿐이다.
const { PIN_LINE } = await import('./ad-line.mjs');
(PIN_LINE === "무료 AI 비서 AISVI, 카톡에서 'AISVI' 검색하면 가입 없이 바로 무료 체험") ? ok('[5a] 고정 댓글 문구는 지시 그대로') : bad(`[5a] PIN_LINE ${PIN_LINE}`);
(/import \{[^}]*PIN_LINE[^}]*\} from '\.\/lib\/ad-line\.mjs'/.test(pc) && /commentFor = \(\) => PIN_LINE/.test(pc)) ? ok('[5] 고정댓글(쇼츠·롱폼) = PIN_LINE') : bad('[5] 고정댓글이 PIN_LINE 이 아니다');
const lastLine = (x) => x.trimEnd().split('\n').at(-1);
// 2026-10-28 광고 새 판(lib/ad-line): 설명란 맨 아래는 'AISVI · 한 줄 — 바로 써 보기' + utm 주소(롱폼은 눌리는 자리). 자세한 규칙은 ad-line.test.
const { adText, adVersionFor } = await import('./ad-line.mjs');
const d = uploadRequestBody({ title: 't', description: '본문\n\n※ 투자 권유 아님' }).snippet.description;
const want = adText({ source: 'youtube', medium: 'description', version: adVersionFor('t') });
(d.endsWith(want) && d.startsWith('본문') && /utm_medium=description/.test(lastLine(d))) ? ok('[6] 모든 업로드 설명란 맨 아래 광고 판 + utm 주소(기존 고지 아래)') : bad(`[6] ${JSON.stringify(d)}`);
const ds = uploadRequestBody({ title: 'x #Shorts', description: '본문' }).snippet.description;
(/utm_medium=shorts_description/.test(lastLine(ds))) ? ok('[6b] 쇼츠 설명란은 따로 센다(shorts_description)') : bad(`[6b] ${ds}`);
const o = { source: 'youtube', medium: 'description', version: 'a' };
(withAdLine(d, o) === d) ? ok('[7] 두 번 붙이지 않는다') : bad('[7] 중복');
const lg = withAdLine('가'.repeat(6000), o);
(lg.length <= 5000 && lg.endsWith(adText(o))) ? ok('[8] 5000자 한도 — 본문을 줄이고 광고는 남긴다') : bad(`[8] ${lg.length}`);
const oc = src('video/make-outro-clip.mjs');
const koCopy = /\n  ko: \{[\s\S]*?\n  \},/.exec(oc)?.[0] ?? '';
(/cardLines: AD_LINE\.split\(', '\)/.test(koCopy) && /import \{ AD_LINE[^}]*\} from '\.\.\/lib\/ad-line\.mjs'/.test(oc))
  ? ok('[9] aisvi 2초 카드 화면 글자 = 그 한 줄의 세 토막') : bad('[9] 카드 글자가 세 줄이 아니다');
(/CARD && T\.cardLines \? T\.cardLines\.map/.test(oc) && /CARD && T\.cardLines \? '' : /.test(oc)) ? ok('[10] 카드에는 세 줄 말고 다른 문구(초록 띠·구독 줄·다운로드)가 없다') : bad('[10] 카드에 다른 문구가 남는다');
(/cardSay: '에이스비 에이전트 닷컴, 가입 없이 무료 체험'/.test(koCopy) && /CARD \? \(process\.env\.AISVI_SITE_SPOKEN \|\| T\.cardSay/.test(oc) && !/cardSay[^\n]*구독/.test(koCopy))
  ? ok('[11] 카드 대사 = 공식 카드와 같은 말(구독 줄 없음)') : bad('[11] 카드 대사');
// 2026-10-19 Mac mini2(사장님) 점검: AvHbcWuXvJQ 가 고정 댓글 없이 사흘. 10/16 달기가 시간초과로 실패 →
//   10분 뒤 재확인이 state 에 {verifiedAt, visibleToViewers:false} 를 적었고, 달기 쪽은 'state 에 있으면 끝난 편' 으로 봐
//   다시는 안 골랐다. 재확인의 실패 사진도 shots 가 달기 블록 안에만 있어 ReferenceError 로 죽었다. 다시 거는 정기 쓸기도 없었다.
const { needsPin, MAX_PIN_TRIES } = await import('./pin-state.mjs');
(needsPin(undefined) && needsPin({ verifiedAt: 'x', visibleToViewers: false, pinnedToViewers: false })) ? ok('[12a] 재확인 기록만 있는 편(단 적 없음)은 다시 단다') : bad('[12a]');
(!needsPin({ at: 'x', kind: 'short', verifiedAt: 'y', visibleToViewers: true, pinnedToViewers: true }) && !needsPin({ at: 'x', kind: 'short' })) ? ok('[12b] 달고 고정한 편은 건너뛴다') : bad('[12b]');
(needsPin({ at: 'x', visibleToViewers: false, pinnedToViewers: false }) && needsPin({ at: 'x', visibleToViewers: true, pinnedToViewers: false })) ? ok('[12c] 시청자 화면에서 안 보이거나 고정 표시 없으면 다시') : bad('[12c]');
(!needsPin({ verifiedAt: 'x', failedTries: MAX_PIN_TRIES })) ? ok(`[12d] ${MAX_PIN_TRIES}번 실패하면 멈추고 사람에게 남긴다(매일 같은 실패를 되풀이하지 않는다)`) : bad('[12d]');
(/needsPin\(state\[t\.id\]\)/.test(pc) && !/!state\[t\.id\]\)/.test(pc)) ? ok('[13] 달기 대상 고르기가 needsPin 으로') : bad('[13] 아직 "state 에 있으면 끝" 으로 고른다');
(/^const shots = /m.test(pc)) ? ok('[14] 실패 사진 폴더가 맨 위에 — 재확인 단독(--verify-only·--then-verify)에서도 쓸 수 있다') : bad('[14] shots 가 달기 블록 안에만 있다');
(/failedTries/.test(pc)) ? ok('[15] 달기 실패를 원장에 센다') : bad('[15]');
const cr = src('cron-runner.mjs');
(/label: 'pin-sweep',\s+script: 'scripts\/yt-pin-comment\.mjs --recent 336 --then-verify 600'/.test(cr)) ? ok('[16] 매일 최근 14일 빠진 편을 다시 거는 쓸기') : bad('[16] 다시 거는 정기 쓸기가 없다');
// [17] 2026-10-19: 매일 쓸기와 손 실행(또는 발행 직후 달기·10분 뒤 재확인)이 겹치면 각자 처음 읽은 원장 전체를 덮어써
//   서로의 기록을 지웠다(실측 18:00~18:21 두 실행이 같은 파일). 한 편씩, 쓰기 직전에 다시 읽고 합친다.
{
  const { writeEntry } = await import('./pin-state.mjs');
  const { mkdtempSync, writeFileSync: wf, readFileSync: rf } = await import('node:fs');
  const { join: pj } = await import('node:path'); const { tmpdir: td } = await import('node:os');
  const f = pj(mkdtempSync(pj(td(), 'pin-state-')), 'yt-pinned.json');
  wf(f, JSON.stringify({ a: { at: '1' } }));
  writeEntry(f, 'b', () => ({ at: '2' }));                                   // 다른 실행
  writeEntry(f, 'c', (prev) => ({ ...prev, verifiedAt: '3' }));             // 이 실행 — 처음 읽은 것엔 b 가 없었다
  writeEntry(f, 'b', (prev) => ({ ...prev, visibleToViewers: true }));
  const j = JSON.parse(rf(f, 'utf8'));
  (j.a?.at === '1' && j.b?.at === '2' && j.b?.visibleToViewers === true && j.c?.verifiedAt === '3') ? ok('[17a] 겹친 실행이 서로의 기록을 지우지 않는다') : bad(`[17a] ${JSON.stringify(j)}`);
  (!/writeFileSync\(STATE/.test(pc) && /writeEntry\(STATE/.test(pc)) ? ok('[17b] yt-pin-comment 의 원장 쓰기가 전부 writeEntry') : bad('[17b] 원장 전체를 덮어쓰는 곳이 남았다');
}
// [18] 접힌 댓글에서 링크가 보여야 한다 — 10/19 사장님(차꾸 22편: 링크가 7번째 줄이라 '더보기' 전엔 안 보임).
//   폰 폭 접힌 보기는 첫 ~3줄. 우리 댓글은 한 줄이고 링크가 그 안에 있어야 한다(한 줄 ~70자 넘으면 접힘 줄을 더 먹는다).
//   10/19 22:5x 로그아웃 iPhone 13 폭 실측: 이 한 줄이 2줄로 그려지고 링크는 1번째 줄.
(!/\n/.test(PIN_LINE) && [...PIN_LINE].length <= 70 && !/aisviagent/.test(PIN_LINE) && /AISVI/.test(PIN_LINE))
  ? ok(`[18] 고정 댓글은 한 줄(${[...PIN_LINE].length}자)이고 링크 없이 AISVI 검색 안내 — 접힌 보기에서 보인다`) : bad(`[18] 댓글이 길거나 링크가 남았다: ${JSON.stringify(PIN_LINE)}`);
// [24] 2026-11-25 우리 댓글 찾기는 'AISVI' 로 — 'aisviagent' 로 찾으면 새 문구 댓글을 못 찾아 같은 편에 또 단다(중복 게시).
//   옛 문구도 'AISVI' 를 담고 있어 옛·새 모두 우리 댓글로 잡힌다. 옛 문구(aisviagent)를 찾으면 지우지 않고 '수정'으로 새 문구로 바꾼다.
(/has-text\("AISVI"\)/.test(pc) && !/has-text\("aisviagent"\)/.test(pc) && /\/AISVI\/\.test\(th\.innerText\)/.test(pc))
  ? ok('[24a] 우리 댓글·고정 판정은 AISVI 로 찾는다') : bad('[24a] 아직 aisviagent 로 찾는다 — 새 문구 댓글을 못 찾아 중복으로 단다');
(/const REWRITE = argv\.includes\('--rewrite'\)/.test(pc) && /REWRITE && await mine\.count\(\) && \/aisviagent\/\.test\(await mine\.innerText\(\)\)/.test(pc) && /menuitem', \{ name: '수정' \}/.test(pc))
  ? ok('[24b] --rewrite: 옛 문구 댓글은 ⋮ → 수정으로 새 문구(지우지 않음)') : bad('[24b] --rewrite 없음');
{
  const P = await import('./pin-state.mjs');
  const T = (text) => P.judgeViewer([{ author: '@flowvium', text, pinned: true, moreShown: false, index: 0 }]);
  (T(PIN_LINE).ok && T(AD_LINE).ok) ? ok('[24c] 시청자 화면 판정은 새·옛 문구 모두 우리 댓글로') : bad(`[24c] new=${JSON.stringify(T(PIN_LINE))} old=${JSON.stringify(T(AD_LINE))}`);
}
// [19] 2026-10-20 코드 점검(Claude·ChatGPT REAL): '이미 고정됨' 갈래가 원장 칸을 통째로 바꿔 failedTries 를 지웠다.
//   주인 화면엔 고정돼 보이고 시청자 화면엔 안 보이는(스팸 필터) 편은 매일 '이미 있음' → 칸 초기화 → 10분 뒤 false → 다음날 또.
//   3회 상한이 영영 안 걸린다. 시청자 화면에서 안 보이면 실패 1회로 세고, '이미 있음' 은 그 수를 지우지 않는다.
{
  const P = await import('./pin-state.mjs');
  let e = { at: 't0', verifiedAt: 'v', visibleToViewers: false, pinnedToViewers: false };   // 주인 화면엔 고정, 시청자 화면엔 없음
  for (let day = 0; day < 4 && P.needsPin(e); day++) {
    e = P.alreadyEntry?.(e, `d${day}`, 'short') ?? { at: `d${day}`, kind: 'short', skipped: 'already' };
    e = P.verifiedEntry?.(e, { mine: false, pinned: false }, `v${day}`) ?? { ...e, verifiedAt: `v${day}`, visibleToViewers: false, pinnedToViewers: false };
  }
  (!P.needsPin(e) && e.failedTries === P.MAX_PIN_TRIES) ? ok(`[19a] 시청자에게 안 보이는 편은 ${P.MAX_PIN_TRIES}번 뒤 멈춘다(사람에게)`) : bad(`[19a] 매일 다시 단다: ${JSON.stringify(e)}`);
  const v = P.verifiedEntry?.({ at: 'a', failedTries: 1 }, { mine: true, pinned: true }, 'v');
  (v?.visibleToViewers === true && v?.failedTries === 1) ? ok('[19b] 보이면 실패 수를 안 올린다') : bad(`[19b] ${JSON.stringify(v)}`);
  (/alreadyEntry\(prev, /.test(pc) && /verifiedEntry\(prev, r, /.test(pc)) ? ok('[19c] yt-pin-comment 가 두 함수를 쓴다') : bad('[19c] yt-pin-comment 미연결');
}
// [20]~[24] 2026-10-23 사장님 "댓글다는게 좀 미흡할때가 많네"(Mac mini2 경유): 지난 7일 공개분 로그아웃 점검 ①있다 ②작성자가 채널
//   ③고정 ④'자세히 보기' 없이 핵심 줄이 보인다 ⑤스팸 필터로 사라지지 않았다 + 앞으로는 발행 뒤 15분 안 달기 → 고정 → +10분 재확인 → +24시간 재확인,
//   한 단계라도 실패하면 멈춘다. 실측 구멍: 예약 공개 롱폼(한국 마감판 h_nRYqiJDEg)은 공개 전(비공개)에 달려다 '댓글 칸 없음' 으로 실패했고,
//   매일 쓸기는 쇼츠 원장·총정리만 봐 장 요약 롱폼을 못 골랐다 — 고정 댓글 없이 공개됐다. +24시간 재확인은 없었다.
{
  const P = await import('./pin-state.mjs');
  const th = (o) => ({ author: '@flowvium', text: AD_LINE, pinned: true, moreShown: false, index: 0, ...o });
  const J = (ts) => P.judgeViewer?.(ts) ?? { ok: null, missing: ['judgeViewer 없음'] };
  const j0 = J([th()]);
  (j0.ok === true && j0.missing.length === 0) ? ok('[20a] 다섯 가지 다 맞으면 통과') : bad(`[20a] ${JSON.stringify(j0)}`);
  const j1 = J([{ author: '@viewer', text: '좋아요', pinned: false, moreShown: false, index: 0 }]);
  (j1.ok === false && j1.missing.includes('present')) ? ok('[20b] 우리 댓글이 시청자 화면에 없으면(스팸 필터·안 달림) 실패') : bad(`[20b] ${JSON.stringify(j1)}`);
  const j2 = J([th({ author: '@someone', text: `@flowvium ${AD_LINE}` })]);
  (j2.ok === false && j2.missing.includes('author')) ? ok('[20c] 남이 같은 글을 옮겨 단 것은 우리 댓글이 아니다(작성자 정확히 @flowvium)') : bad(`[20c] ${JSON.stringify(j2)}`);
  const j3 = J([{ author: '@x', text: 'hi', pinned: false, moreShown: false, index: 0 }, th({ pinned: false, index: 1 })]);
  (j3.ok === false && j3.missing.includes('pinned')) ? ok('[20d] 고정 표시가 없으면 실패') : bad(`[20d] ${JSON.stringify(j3)}`);
  const j4 = J([th({ moreShown: true })]);
  (j4.ok === false && j4.missing.includes('fullLine')) ? ok('[20e] \'자세히 보기\' 가 떠 있으면(접혀 핵심 줄이 잘림) 실패') : bad(`[20e] ${JSON.stringify(j4)}`);
  const D = (e, ageMin) => P.dueChecks?.(e, Date.parse('2026-10-23T00:00:00Z') + ageMin * 60e3) ?? ['dueChecks 없음'];
  const at = '2026-10-23T00:00:00Z';
  (D({ at }, 5).length === 0) ? ok('[21a] 단 지 10분 전에는 재확인 안 한다') : bad(`[21a] ${D({ at }, 5)}`);
  (JSON.stringify(D({ at }, 11)) === '["v10"]') ? ok('[21b] 10분 지나면 +10분 재확인') : bad(`[21b] ${D({ at }, 11)}`);
  (D({ at, verifiedAt: '2026-10-23T00:11:00Z' }, 60).length === 0) ? ok('[21c] +10분 재확인을 했으면 24시간까지 쉰다') : bad(`[21c] ${D({ at, verifiedAt: '2026-10-23T00:11:00Z' }, 60)}`);
  (JSON.stringify(D({ at, verifiedAt: '2026-10-23T00:11:00Z' }, 24 * 60 + 1)) === '["v24"]') ? ok('[21d] 24시간 지나면 +24시간 재확인') : bad(`[21d] ${D({ at, verifiedAt: '2026-10-23T00:11:00Z' }, 24 * 60 + 1)}`);
  (D({ at, verifiedAt: '2026-10-23T00:11:00Z', recheck24At: '2026-10-24T00:05:00Z' }, 30 * 60).length === 0) ? ok('[21e] +24시간 재확인은 한 번') : bad('[21e]');
  (D({ at: '2026-10-22T23:00:00Z', verifiedAt: '2026-10-22T23:11:00Z' }, 20).length === 0 && JSON.stringify(D({ at, verifiedAt: '2026-10-22T23:11:00Z' }, 11)) === '["v10"]')
    ? ok('[21f] 다시 단 편은(at 이 재확인보다 뒤) +10분 재확인을 다시') : bad('[21f]');
  (D({ verifiedAt: 'x' }, 60 * 30).length === 0) ? ok('[21g] 단 적 없는 편은 재확인 대상이 아니다(달기 대상)') : bad('[21g]');
  const vf = P.verifiedEntry({ at }, { ok: false, missing: ['fullLine'], present: true, pinned: true }, 'v');
  (vf.failedTries === 1 && P.needsPin(vf) === true) ? ok('[22a] 접힘·작성자 실패도 실패 1회 + 다시 달기 대상') : bad(`[22a] ${JSON.stringify(vf)}`);
  const v24 = P.verifiedEntry({ at, verifiedAt: 'a' }, { ok: true, missing: [], present: true, pinned: true }, 'b', 'v24');
  (v24.recheck24At === 'b' && v24.verifiedAt === 'a' && P.needsPin(v24) === false) ? ok('[22b] +24시간 재확인은 recheck24At 에 따로 적는다') : bad(`[22b] ${JSON.stringify(v24)}`);
  (P.pinHealthy?.({ at, verifiedAt: 'a', visibleToViewers: true, pinnedToViewers: true }) === true && P.pinHealthy?.({ failedTries: 1, lastError: 'x' }) === false
    && P.pinHealthy?.(v24) === true && P.pinHealthy?.(vf) === false) ? ok('[22c] pinHealthy — 정시 점검이 문제 편을 센다') : bad('[22c] pinHealthy');
}
{
  // [23] yt-pin-comment --due: 채널 업로드 목록(API)의 **공개** 편만 단다(예약·비공개 편은 공개 뒤에) · 하루 상한 · 실패하면 멈춘다
  (/'--due'|includes\('--due'\)/.test(pc) && /privacyStatus === 'public'/.test(pc) && /relatedPlaylists/.test(pc)) ? ok('[23a] --due 는 채널 업로드 목록에서 공개된 편을 고른다(쇼츠·롱폼·수동 업로드 모두)') : bad('[23a] --due 없음');
  (/dueChecks\(state\[t\.id\]/.test(pc)) ? ok('[23b] --due 가 +10분·+24시간 재확인을 고른다') : bad('[23b]');
  (/judgeViewer\(/.test(pc) && /moreShown: \[\.\.\.th\.querySelectorAll\('#expander #more'\)\]/.test(pc) && /#author-text/.test(pc)) ? ok('[23c] 재확인이 judgeViewer(작성자 칸·자세히 보기 포함)') : bad('[23c]');
  (/pin-alert\.jsonl/.test(pc) && /멈춘다/.test(pc)) ? ok('[23d] 실패하면 알림 기록을 남기고 멈춘다') : bad('[23d]');
  (/DAY_MAX/.test(pc)) ? ok('[23e] 새로 다는 댓글은 하루 상한') : bad('[23e]');
  (/label: 'pin-watch',\s+script: 'scripts\/yt-pin-comment\.mjs --due'/.test(cr) && /schedules: \['\*\/10 \* \* \* \*'\]/.test(cr.match(/label: 'pin-watch'.*$/m)?.[0] ?? ''))
    ? ok('[23f] pin-watch 10분마다(발행 뒤 15분 안)') : bad('[23f] pin-watch 일정 없음');
  const mb = src('video/make-market-brief.mjs');
  (/if \(UPLOAD === 'public' && !publishAt\)/.test(mb)) ? ok('[24a] 예약 공개 롱폼은 업로드 직후 달지 않는다(공개 전엔 댓글 칸이 없다 — pin-watch 가 공개 뒤에)') : bad('[24a] 예약 편도 바로 단다');
  const tc = src('shorts-today-check.mjs');
  (/pinHealthy/.test(tc)) ? ok('[24b] 정시 점검이 고정 댓글 문제 편을 알린다') : bad('[24b] 정시 점검에 고정 댓글 없음');
}
// [25] 2026-11-25 옛 문구 고쳐 쓰기를 매일(하루 20편, 조회 높은 편부터) — 408편이라 약 3주. 로그아웃이면 손대지 않는다.
{
  const P = await import('./pin-state.mjs');
  const now = Date.parse('2026-11-25T03:00:00Z');
  const st = { a: { at: '2026-11-01T00:00:00Z' }, b: { at: '2026-11-02T00:00:00Z' }, c: { at: '2026-11-03T00:00:00Z', rewrittenAt: '2026-11-24T03:00:00Z' },
    d: { at: '2026-11-04T00:00:00Z', rewrittenAt: '2026-11-25T01:00:00Z' }, e: {}, f: { at: '2026-11-05T00:00:00Z' } };
  const views = { a: 10, b: 500, c: 9999, d: 1, f: 50 };
  const got = P.rewriteTargets?.(st, views, { max: 3, now });
  (JSON.stringify(got) === '["b","f"]') ? ok('[25a] 단 적 있고 안 고친 편, 조회 높은 순, 오늘 고친 1편을 빼고 상한 3까지') : bad(`[25a] ${JSON.stringify(got)}`);
  (JSON.stringify(P.rewriteTargets?.(st, { a: 1 }, { max: 20, now })) === '["a"]') ? ok('[25b] 조회 모르는(비공개·삭제) 편은 뺀다') : bad('[25b]');
  (/const REWRITE_DUE = argv\.includes\('--rewrite-due'\)/.test(pc) && /rewriteTargets\(state/.test(pc)) ? ok('[25c] --rewrite-due 가 원장·조회로 대상을 고른다') : bad('[25c]');
  (/\|\| REWRITE \|\| needsPin/.test(pc)) ? ok('[25d] 이미 고정된 편도 고쳐 쓰기 대상에서 안 빠진다') : bad('[25d] needsPin 거르기가 고쳐 쓸 편을 뺀다');
  // [25e] 2026-11-26: 로그아웃 확인이 고쳐 쓰기에만 걸려 있었다 — 11/23 15:40~11/26 로그아웃 동안 --due 가 10분마다 달기를 시도해
  //   새 편 31편이 failedTries 3(공통 고장인데 편마다 셈)으로 영영 안 골렸다. 달기·고쳐 쓰기 모두 먼저 SID 를 본다.
  (/if \(!\(await ctx\.cookies\('https:\/\/www\.youtube\.com'\)\)\.some\(\(c\) => c\.name === 'SID'\)\)/.test(pc) && !/REWRITE && !\(await ctx\.cookies/.test(pc))
    ? ok('[25e] 로그아웃이면 달기·고쳐 쓰기 모두 안 한다(실패로 안 센다)') : bad('[25e] 로그아웃 확인이 고쳐 쓰기에만 걸려 있다');
  (/if \(!DRY && !REWRITE\) state\[t\.id\] = writeEntry\(STATE, t\.id, \(prev = \{\}\) => \(\{ \.\.\.prev, failedTries/.test(pc)) ? ok('[25f] 고쳐 쓰기 실패는 달기 실패 수(failedTries)를 안 올린다') : bad('[25f]');
  /'pin-rewrite'[^\n]*yt-pin-comment\.mjs --rewrite-due/.test(src('cron-runner.mjs')) ? ok('[25g] cron-runner 매일 pin-rewrite') : bad('[25g] cron-runner 에 pin-rewrite 없음');
}

// [26] 11/26: 09:20 밀린 편 따라잡기(--due --days 5)가 하루 새 댓글 20개를 다 써서 그날 새 쇼츠 8편이 하나도 못 달렸다.
//   새 편(24시간 안)은 첫 48시간 조회가 몰리는 곳이다. 밀린 편은 하루 평균 업로드 수만큼 남겨 두고 쓴다. 상한 20 은 그대로.
{
  const { pinBudgetOk, freshReserve } = await import('./pin-state.mjs');
  const T = (c, m) => (c ? ok(m) : bad(m));
  T(freshReserve(40, 5) === 8, '[26a] 5일 40편 → 하루 8편 남김');
  T(freshReserve(0, 2) === 0 && freshReserve(3, 0) === 0, '[26b] 업로드 없거나 기간 0 → 남김 0');
  T(freshReserve(500, 1) === 20, '[26c] 남김은 상한(20)을 넘지 않는다');
  T(pinBudgetOk({ posted: 11, dayMax: 20, reserve: 8, fresh: false }) === true, '[26d] 밀린 편: 11 < 20-8');
  T(pinBudgetOk({ posted: 12, dayMax: 20, reserve: 8, fresh: false }) === false, '[26e] 밀린 편: 12 → 새 편 몫이라 멈춤');
  T(pinBudgetOk({ posted: 19, dayMax: 20, reserve: 8, fresh: true }) === true, '[26f] 새 편은 20 까지');
  T(pinBudgetOk({ posted: 20, dayMax: 20, reserve: 8, fresh: true }) === false, '[26g] 새 편도 20 이면 멈춤(사장님 상한)');
  const pc = src('yt-pin-comment.mjs');
  T(/pinBudgetOk\(\{ posted: postedToday\(\)/.test(pc) && !/postedToday\(\) >= DAY_MAX\)/.test(pc), '[26h] 달기 상한이 pinBudgetOk 로 간다');
  T(/freshReserve\(recent\.length/.test(pc), '[26i] 남김 수는 그 기간 실제 업로드 수에서');
}

// [27] 11/23: 맥이 불안하던 날 page.goto net::ERR_TIMED_OUT 3번으로 XsThh4wCM8E 가 failedTries 3 → 영영 안 골렸다.
//   네트워크가 안 닿는 건 그 편의 실패가 아니다(로그아웃 [25e] 과 같은 공통 고장) — 세지 않고 물러난다.
{
  const { isNetworkError } = await import('./pin-state.mjs');
  const T = (c, m) => (c ? ok(m) : bad(m));
  T(isNetworkError(new Error('page.goto: net::ERR_TIMED_OUT at https://www.youtube.com/watch?v=x')), '[27a] net::ERR_TIMED_OUT');
  T(isNetworkError('page.goto: net::ERR_INTERNET_DISCONNECTED at ...'), '[27b] net::ERR_INTERNET_DISCONNECTED');
  T(!isNetworkError(new Error('다시 읽었더니 우리 댓글에 고정 표시가 없다')), '[27c] 고정 실패는 편의 실패');
  T(!isNetworkError(new Error('locator.click: Timeout 8000ms exceeded')), '[27d] 화면 요소 시간 초과는 편의 실패');
  const pc = src('yt-pin-comment.mjs');
  T(/if \(isNetworkError\(e\)\)[^\n]*break;/.test(pc), '[27e] 네트워크 고장이면 failedTries 를 안 올리고 멈춘다');
}
// [DHj4] 2026-12-08: 시청자 반영 지연(present/pinned 만 빠짐) 중 already 건너뜀이 at 을 밀어 v24 를 놓치고 실패 3회로 끝나던 버그
{
  const P = await import('./pin-state.mjs');
  const T0 = '2026-12-06T00:00:00.000Z';
  const t0 = Date.parse(T0);
  const iso = (min) => new Date(t0 + min * 60e3).toISOString();

  // T0 에 고정 → +10분 시청자 확인에서 [present, pinned] 빠짐 → 반영 지연으로 대기
  let e = { at: T0, kind: 'short' };
  e = P.verifiedEntry(e, P.judgeViewer([]), iso(10), 'v10');
  (e.at === T0 && (e.failedTries ?? 0) === 0 && P.needsPin(e) === false)
    ? ok('[DHj4-a] +10분 반영 지연(present/pinned)은 실패 안 세고 재고정 대기')
    : bad(`[DHj4-a] ${JSON.stringify(e)}`);

  // +20분, +40분, +60분 '이미 고정' 건너뜀 → at 은 T0 유지, alreadyAt 만 갱신, v10 재발동 없음
  for (const m of [20, 40, 60]) e = P.alreadyEntry(e, iso(m), 'short');
  (e.at === T0 && e.alreadyAt === iso(60) && (e.failedTries ?? 0) === 0 && P.needsPin(e) === false && P.dueChecks(e, t0 + 70 * 60e3).length === 0)
    ? ok('[DHj4-b] already 건너뜀이 at 을 안 옮기고 alreadyAt 만 적는다')
    : bad(`[DHj4-b] ${JSON.stringify(e)}`);

  // +24시간 1분 뒤 dueChecks → ['v24']
  const due24 = P.dueChecks(e, t0 + (24 * 60 + 1) * 60e3);
  (JSON.stringify(due24) === '["v24"]')
    ? ok('[DHj4-c] T0+24h01m 에 v24 재확인이 제때 걸린다')
    : bad(`[DHj4-c] ${JSON.stringify(due24)}`);

  // 갈래 A: v24 통과 → healthy + needsPin false
  const ok24 = P.verifiedEntry(e, P.judgeViewer([{ author: '@flowvium', text: '카톡 AISVI', pinned: true, moreShown: false }]), iso(24 * 60 + 1), 'v24');
  (P.pinHealthy(ok24) === true && P.needsPin(ok24) === false && (ok24.failedTries ?? 0) === 0)
    ? ok('[DHj4-d] v24 에서 보이면 healthy + needsPin false')
    : bad(`[DHj4-d] ${JSON.stringify(ok24)}`);

  // 갈래 B: v24 에서도 빠짐 → 실패 1회 + needsPin true (MAX_PIN_TRIES 상한 유지)
  const fail24 = P.verifiedEntry(e, P.judgeViewer([]), iso(24 * 60 + 1), 'v24');
  (P.needsPin(fail24) === true && fail24.failedTries === 1 && P.pinHealthy(fail24) === false && P.needsPin({ ...fail24, failedTries: P.MAX_PIN_TRIES }) === false)
    ? ok('[DHj4-e] v24 도 빠지면 실패 1회 + 다시 달기 대상(상한 유지)')
    : bad(`[DHj4-e] ${JSON.stringify(fail24)}`);

  // 보조: prev.at 없을 때 alreadyEntry 는 at=now; pinned 만 빠져도 지연 대기; author 는 즉시 재고정
  const freshAlready = P.alreadyEntry(undefined, T0, 'short');
  const pinOnly = P.verifiedEntry({ at: T0, kind: 'short' }, P.judgeViewer([{ author: '@flowvium', text: 'AISVI', pinned: false, moreShown: false }]), iso(10), 'v10');
  const badAuthor = P.verifiedEntry({ at: T0, kind: 'short' }, P.judgeViewer([{ author: '@other', text: 'AISVI', pinned: true, moreShown: false }]), iso(10), 'v10');
  (freshAlready.at === T0 && freshAlready.alreadyAt === T0
    && (pinOnly.failedTries ?? 0) === 0 && P.needsPin(pinOnly) === false
    && badAuthor.failedTries === 1 && P.needsPin(badAuthor) === true)
    ? ok('[DHj4-f] prev.at 없음·pinned 지연·author 즉시 재고정')
    : bad(`[DHj4-f] ${JSON.stringify({ freshAlready, pinOnly, badAuthor })}`);
}

{
  // [28x] v24 뒤에도 안 보이는데 주인 화면은 '이미 고정' — 건너뜀이 시도로 세여 상한에서 멈춘다(무한 건너뜀 금지).
  const P = await import('./pin-state.mjs');
  let e = { at: '2026-12-06T00:00:00Z', verifiedAt: '2026-12-06T00:11:00Z', recheck24At: '2026-12-07T00:05:00Z', visibleToViewers: false, pinnedToViewers: false, viewerMissing: ['present', 'pinned'], failedTries: 1 };
  let n = 0; while (P.needsPin(e) && n < 10) { e = P.alreadyEntry(e, `s${n}`, 'short'); n++; }
  (!P.needsPin(e) && e.failedTries === P.MAX_PIN_TRIES && e.at === '2026-12-06T00:00:00Z') ? ok(`[28x] v24 뒤 '이미 고정' 은 ${n}번 뒤 멈춘다`) : bad(`[28x] ${n}번·${JSON.stringify(e)}`);
}

{
  // [28y] v24 전이라도 작성자·접힘 실패(반영 지연 아님)에 '이미 고정' 이 되풀이되면 시도로 세여 멈춘다.
  const P = await import('./pin-state.mjs');
  let e = { at: '2026-12-06T00:00:00Z', verifiedAt: '2026-12-06T00:11:00Z', visibleToViewers: true, pinnedToViewers: true, viewerMissing: ['author'], failedTries: 1 };
  let n = 0; while (P.needsPin(e) && n < 10) { e = P.alreadyEntry(e, `s${n}`, 'short'); n++; }
  (!P.needsPin(e) && e.failedTries === P.MAX_PIN_TRIES) ? ok(`[28y] v24 전 작성자 실패 + '이미 고정' 도 ${n}번 뒤 멈춘다`) : bad(`[28y] ${n}번·${JSON.stringify(e)}`);
  // [28z] 반영 지연 중 일괄 점검(audit)도 실패로 세지 않는다 — v24 가 정한다.
  const a = P.verifiedEntry({ at: '2026-12-06T00:00:00Z', verifiedAt: 'x', viewerMissing: ['present', 'pinned'] }, { ok: false, missing: ['present', 'pinned'], present: false, pinned: false }, 'y', 'audit');
  ((a.failedTries ?? 0) === 0 && a.auditAt === 'y' && P.needsPin(a) === false) ? ok('[28z] 반영 지연 중 audit 는 시도를 안 쓴다') : bad(`[28z] ${JSON.stringify(a)}`);
}

console.log(fail ? `\n❌ ${fail}건 실패` : '\n✅ 전부 통과');
process.exit(fail ? 1 : 0);
