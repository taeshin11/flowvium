#!/usr/bin/env node
/**
 * shorts-spare.test.mjs — 예비 쇼츠를 미리 만들어 두고, 정규 렌더가 실패·지연되면 예비를 올린다. 2026-09-26 신설.
 * 사장님: "시간이 지나서 못올린다는게 말이됨? 예비를 계속 뽑아놔야지"
 * 실측: 9/26 21:45 회차가 Dropbox 락 파일 open 에서 1시간 44분 멈춰 그 회차가 통째로 안 나갔다.
 * 규칙: 예비는 6시간 안에 만든 것만(뉴스는 늦으면 가치가 없다) · 그 이슈가 이미 나갔으면 못 쓴다 · 쓴 예비는 지운다.
 */
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { listSpares, pickSpare, promoteSpare, SPARE_FILES, evergreenDir, pickEvergreen, coverPassed, fileSha, coverRecheckable, reuseScoredJudges } from './shorts-spare.mjs';

let fail = 0;
const ok = (m) => console.log(`  PASS  ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); fail++; };
const root = mkdtempSync(join(tmpdir(), 'spare-test-'));
const spares = join(root, 'spares');
const mk = (name, hoursAgo, keyword) => {
  const d = join(spares, name); mkdirSync(d, { recursive: true });
  writeFileSync(join(d, SPARE_FILES.video), 'mp4');
  writeFileSync(join(d, SPARE_FILES.thumb), 'jpg');
  writeFileSync(join(d, SPARE_FILES.meta), JSON.stringify({ keyword, headlines: [keyword], createdAt: new Date(Date.now() - hoursAgo * 3600e3).toISOString() }));
  return d;
};
mk('a', 1, '호르무즈');
mk('b', 3, '지뢰사고');
mk('c', 8, '오래된것');
mkdirSync(join(spares, 'broken'), { recursive: true });   // 영상 없는 반쪽
// [1] 목록 — 영상·메타가 다 있는 것만
{
  const l = listSpares(spares);
  (l.length === 3 && l.every((x) => x.meta.keyword)) ? ok('[1] 반쪽(영상 없음)은 예비가 아니다') : bad(`[1] ${l.map((x) => x.dir).join(',')}`);
}
// [2] 고르기 — 6시간 안 · 아직 안 나간 이슈 · 가장 새것
{
  const p = pickSpare({ dir: spares, maxAgeH: 6, isPublished: (k) => k === '호르무즈' });
  (p?.meta.keyword === '지뢰사고') ? ok('[2] 이미 나간 이슈·6시간 넘은 것 빼고 → 지뢰사고') : bad(`[2] ${p?.meta.keyword}`);
  const none = pickSpare({ dir: spares, maxAgeH: 6, isPublished: () => true });
  none === null ? ok('[2b] 쓸 게 없으면 null') : bad('[2b]');
}
// [3] 올리기 — 정규 산출물 이름으로 옮기고 예비 폴더는 지운다
{
  const media = join(root, 'media'); mkdirSync(media);
  const p = pickSpare({ dir: spares, maxAgeH: 6, isPublished: () => false });
  const r = promoteSpare(p, media, 'ko');
  (r && existsSync(join(media, 'shorts-ko.mp4')) && existsSync(join(media, 'shorts-ko-meta.json')) && !existsSync(p.dir)
    && JSON.parse(readFileSync(join(media, 'shorts-ko-meta.json'), 'utf8')).keyword === p.meta.keyword)
    ? ok(`[3] 예비(${p.meta.keyword}) → shorts-ko.* 로 옮기고 예비 폴더 삭제`) : bad(`[3] ${JSON.stringify(r)}`);
}
// [4] 상시 쇼츠 풀(2026-10-28 Mac mini2) — 기한 없음 · 이미 나간 주제 빼고 · 먼저 만든 것부터 · 만드는 중(.part)은 못 집는다
{
  const pool = join(root, 'pool');
  const mkE = (name, daysAgo) => {
    const d = join(pool, name); mkdirSync(d, { recursive: true });
    writeFileSync(join(d, SPARE_FILES.video), 'mp4');
    writeFileSync(join(d, SPARE_FILES.meta), JSON.stringify({ evergreen: true, id: name.replace(/\.part$/, ''), keyword: `주식 상식:${name}`, createdAt: new Date(Date.now() - daysAgo * 86400e3).toISOString() }));
  };
  mkE('per', 30); mkE('volume', 2); mkE('etf', 40); mkE('pbr.part', 50);
  const p = pickEvergreen({ dir: pool, isPublished: (k) => k === '주식 상식:etf' });
  (p?.meta.id === 'per') ? ok('[4] 30일 된 것도 쓴다 · 나간 etf 빼고 · 만드는 중(.part) 빼고 → 가장 먼저 만든 per') : bad(`[4] ${p?.meta.id}`);
  pickEvergreen({ dir: join(root, 'none') }) === null ? ok('[4b] 풀이 없으면 null') : bad('[4b]');
  (evergreenDir({}).endsWith('reports/video/evergreen-pool') && evergreenDir({ SHORTS_EVERGREEN_DIR: '/x' }) === '/x')
    ? ok('[4c] 풀 자리 — 저장소 reports/video(로컬·깃 밖) · 환경변수로 바꿀 수 있다') : bad(`[4c] ${evergreenDir({})}`);
  // [4d] 10/28 저녁 사장님: 점수를 못 받은 썸네일은 안 올린다 → 대신 쓰는 상식 편은 표지가 관문을 통과한 것만(메타 cover.passed + 그 뒤 썸네일이 안 바뀜)
  const pool2 = join(root, 'pool2');
  const mkC = (name, daysAgo, cover) => {
    const d = join(pool2, name); mkdirSync(d, { recursive: true });
    writeFileSync(join(d, SPARE_FILES.video), `mp4-${name}`); writeFileSync(join(d, SPARE_FILES.thumb), `thumb-${name}`);
    writeFileSync(join(d, SPARE_FILES.meta), JSON.stringify({ evergreen: true, id: name, keyword: `주식 상식:${name}`, createdAt: new Date(Date.now() - daysAgo * 86400e3).toISOString(),
      ...(cover ? { cover: { passed: cover.passed, sha: cover.sha ?? fileSha(join(d, SPARE_FILES.video)) } } : {}) }));
    return d;
  };
  mkC('old-unscored', 9); mkC('old-failed', 8, { passed: false });
  const changed = mkC('changed', 7, { passed: true }); writeFileSync(join(changed, SPARE_FILES.video), '다시 구움');   // 10/28 저녁: 막는 관문은 영상 첫 화면 — 지문은 영상
  mkC('good', 1, { passed: true });
  const q = pickEvergreen({ dir: pool2, ok: coverPassed });
  (q?.meta.id === 'good') ? ok('[4d] 표지 통과 + 썸네일 그대로인 편만(안 매김·떨어짐·통과 뒤 바뀜은 뺀다)') : bad(`[4d] ${q?.meta.id}`);
  (pickEvergreen({ dir: pool2 })?.meta.id === 'old-unscored') ? ok('[4e] ok 를 안 주면 종전대로 먼저 만든 것') : bad('[4e]');
}
// [5] 표지 다시 매기기 — 3번 상한은 '점수로 떨어진' 판만 센다. 심판이 못 매겨서(ChatGPT 대기열 한도 등) 떨어진 판은 3시간 뒤 다시.
//   11/01: pbr·rate-cut 이 agy 7.5·Claude 7 인데 10/30 ChatGPT 대기열 한도(.upload-limit)로 0/3 → attempts 3 이 차서 영영 안 매겨졌다.
{
  const now = Date.parse('2026-11-01T02:00:00Z'), old = '2026-10-30T03:11:12Z', fresh = '2026-11-01T01:30:00Z';
  const c = (o) => ({ attempts: 3, checkedAt: old, chatgpt: '못 매김', agy: 7.5, claude: 7, ...o });
  coverRecheckable(c(), 7, now) ? ok('[5a] 못 매김만 남은 판은 3번이 차도 다시') : bad('[5a]');
  !coverRecheckable(c({ checkedAt: fresh }), 7, now) ? ok('[5b] 3시간 안엔 다시 묻지 않는다(대기열 아끼기)') : bad('[5b]');
  !coverRecheckable(c({ agy: 6.5 }), 7, now) ? ok('[5c] 매긴 점수가 기준 아래면 3번으로 끝') : bad('[5c]');
  !coverRecheckable(c({ chatgpt: 6.5 }), 7, now) ? ok('[5d] 셋 다 매겼으면 3번으로 끝') : bad('[5d]');
  coverRecheckable(c({ attempts: 1, agy: 6.5 }), 7, now) ? ok('[5e] 3번 전엔 종전대로 다시') : bad('[5e]');
  !coverRecheckable(c({ chatgpt: '미채점', agy: '못 매김', claude: '못 매김' }), 7, now) ? ok('[5f] 아무도 못 매겼으면 상한대로(고장 반복 막기)') : bad('[5f]');
}
// [6] 다시 매길 때 이미 매긴 심판(3번 가운데 값)은 다시 묻지 않는다 — 11/01 Mac mini2: 다시 굴리기 없음. 영상이 바뀌었으면 전부 새로.
{
  const asked = [];
  const base = { chatgpt: async () => (asked.push('chatgpt'), { score: 8 }), agy: async () => (asked.push('agy'), { score: 5 }), claude: async () => (asked.push('claude'), { score: 5 }) };
  const c = { sha: 'S1', chatgpt: '못 매김', agy: 7.5, claude: 7 };
  const j = reuseScoredJudges(c, 'S1', base);
  const got = [await j.chatgpt({}), await j.agy({}), await j.claude({})].map((r) => r.score);
  (JSON.stringify(got) === '[8,7.5,7]' && asked.join() === 'chatgpt') ? ok('[6a] 못 매긴 심판만 묻고 나머지는 적힌 값') : bad(`[6a] ${got} ${asked}`);
  (reuseScoredJudges(c, 'S2', base) === base) ? ok('[6b] 영상이 바뀌었으면 전부 새로 묻는다') : bad('[6b]');
}
// [7] 2026-11-24 구성 돌림: 예비·상시 편은 구울 때 구성(대개 classic·still)대로 나가 11/21~23 실제 발행 기준
//   같은 구성이 6쌍 연속 나갔다(채널 지침은 '앞 편과 같은 구성 금지'). 고를 때 앞 편과 다른 구성을 먼저 고른다.
//   다른 게 없으면 같은 것이라도 낸다 — 빈 회차가 같은 구성보다 나쁘다.
{
  const r7 = mkdtempSync(join(tmpdir(), 'spare-combo-'));
  const mk7 = (name, hoursAgo, keyword, layout, motion) => {
    const d = join(r7, name); mkdirSync(d, { recursive: true });
    writeFileSync(join(d, SPARE_FILES.video), 'mp4');
    writeFileSync(join(d, SPARE_FILES.meta), JSON.stringify({ keyword, layout, motion, createdAt: new Date(Date.now() - hoursAgo * 3600e3).toISOString() }));
  };
  mk7('n1', 1, '새것', 'classic', 'still');
  mk7('n2', 2, '조금전', 'zoom', 'push');
  const prev = { layout: 'classic', motion: 'still' };
  pickSpare({ dir: r7, prev })?.meta.keyword === '조금전' ? ok('[7a] 뉴스 예비: 앞 편과 다른 구성을 먼저') : bad(`[7a] ${pickSpare({ dir: r7, prev })?.meta.keyword}`);
  pickSpare({ dir: r7 })?.meta.keyword === '새것' ? ok('[7b] prev 없으면 종전대로 가장 새것') : bad('[7b]');
  pickSpare({ dir: r7, prev, isPublished: (k) => k === '조금전' })?.meta.keyword === '새것' ? ok('[7c] 다른 구성이 없으면 같은 구성이라도 낸다') : bad('[7c]');
  pickEvergreen({ dir: r7, prev: { layout: 'zoom', motion: 'push' } })?.meta.keyword === '새것' ? ok('[7d] 상시 편도 같은 규칙') : bad(`[7d] ${pickEvergreen({ dir: r7, prev: { layout: 'zoom', motion: 'push' } })?.meta.keyword}`);
  pickEvergreen({ dir: r7 })?.meta.keyword === '조금전' ? ok('[7e] 상시 편 prev 없으면 종전대로 오래된 것부터') : bad('[7e]');
}
// 12/05 사장님(Mac mini2 경유): 예비 목표 120시간(전에는 36시간). 뉴스 예비는 6시간 규칙 그대로, 그 위에 상시 쇼츠 풀을 하루 편수 × 5일만큼.
{
  const { RESERVE_TARGET_H, evergreenTarget } = await import('./shorts-spare.mjs');
  const a = RESERVE_TARGET_H === 120;
  const b = evergreenTarget(6.86) === 35;          // 하루 6.86편 × 120h/24 = 34.3 → 올림 35
  const c = evergreenTarget(0) === 15 && evergreenTarget(null) === 15;   // 하루 편수를 모르면 예전 15
  const d = evergreenTarget(30) === 80;            // 위 상한(그림 할당량·디스크)
  (a && b && c && d) ? ok(' [12/05] 예비 120h — 풀 목표 = 하루 편수 × 5일(올림), 모르면 15, 상한 80') : bad(`[12/05] ${[a, b, c, d]}`);
}

console.log(fail ? `\n❌ ${fail}건 실패` : '\n✅ 전부 통과');
process.exit(fail ? 1 : 0);
