// evergreen-check.test.mjs — 상시 쇼츠(예비 풀) 대본 규칙(10/28 Mac mini2 경유). node scripts/lib/evergreen-check.test.mjs
import { SAFE_VER } from './shorts-layout.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT } from './project-root.mjs';
import { checkEvergreen } from './evergreen-check.mjs';

const ok = {
  id: 't', title: 'PER 낮으면 싼 주식일까',
  scenes: [
    { hook: '싸 보여도 함정일 수 있다', say: '이익에 비해 주가가 싸 보이는 회사, 다 같은 할인은 아닙니다.', image: 'a magnifying glass' },   // 10/28: 첫 훅은 제목을 되풀이하지 않는다
    { hook: '주가를 이익으로 나눈 값', say: 'PER은 주가를 주당순이익으로 나눈 값입니다.', image: 'a balance scale' },
  ],
};
const withScene = (s) => ({ ...ok, scenes: [ok.scenes[0], { ...ok.scenes[1], ...s }] });

// [1] 깨끗한 대본은 통과
assert.deepEqual(checkEvergreen(ok), { ok: true, why: [] });
// 10/28 첫 화면 관문: 첫 훅이 제목을 되풀이하면 안 된다(lib/hook-overlap — 세 심판 모두 지적)
{
  const bad = { ...ok, title: 'PER 낮으면 싼 주식? 꼭 그렇지 않은 이유', scenes: [{ ...ok.scenes[0], hook: 'PER 낮으면 싼 주식일까' }, ...ok.scenes.slice(1)] };
  const r = checkEvergreen(bad);
  assert.equal(r.ok, false); assert.ok(r.why.some((w) => /제목을 되풀이/.test(w)), r.why.join(' · '));
}
// 10/28 Mac mini2: 첫 대사(첫 자막)도 제목을 다시 말하면 안 된다
{
  const bad = { ...ok, title: 'PER 낮으면 싼 주식? 꼭 그렇지 않은 이유', scenes: [{ ...ok.scenes[0], say: 'PER이 낮으면 무조건 싼 주식일까요?' }, ...ok.scenes.slice(1)] };
  const r = checkEvergreen(bad);
  assert.equal(r.ok, false); assert.ok(r.why.some((w) => /1대사가 제목을 다시 말함/.test(w)), r.why.join(' · '));
}
// [2] 날짜 — 언제 봐도 맞아야 한다
for (const say of ['10월 금리 결정이 나왔습니다.', '2026년 들어 많이 올랐습니다.', '오늘 코스피가 올랐습니다.', '지난주 외국인이 샀습니다.', '올해 실적이 좋습니다.'])
  assert.equal(checkEvergreen(withScene({ say })).ok, false, say);
// [3] 가격·수준 — 날마다 바뀐다
for (const say of ['주가가 5만 원입니다.', '같은 1달러를 팔아도 매출이 커집니다.', '코스피 2500포인트가 기준입니다.', '금리가 3.5%입니다.', '시가총액 400조 회사입니다.'])
  assert.equal(checkEvergreen(withScene({ say })).ok, false, say);
// [4] 개념 숫자는 된다 — 배수·기간·비율·지수 눈금
for (const say of ['열 주로 쪼개면 주가도 10분의 1이 됩니다.', '지난 1년 동안 가장 높은 주가입니다.', '0부터 100으로 나타낸 숫자입니다.', '52주 신고가라고 합니다.'])
  assert.equal(checkEvergreen(withScene({ say })).ok, true, say);
// [5] 사라·팔라 금지
assert.equal(checkEvergreen(withScene({ say: '그래서 지금 사세요.' })).ok, false);
assert.equal(checkEvergreen(withScene({ say: '이런 종목은 매수 추천합니다.' })).ok, false);
// [6] 화면에 들어가는 길이 — 훅은 두 줄(11자×2)을 넘으면 앞이 잘려 나간다(shorts-layout fitHook)
assert.equal(checkEvergreen(withScene({ hook: '이 훅은 두 줄 스물두 글자를 훌쩍 넘겨서 앞이 잘린다' })).ok, false);
assert.equal(checkEvergreen(withScene({ say: '짧다' })).ok, false);
assert.equal(checkEvergreen({ ...ok, title: '제목이 너무 길어서 쇼츠 피드에서는 앞부분만 보이고 뒤쪽 절반은 시청자에게 잘려서 보이지 않는다' }).ok, false);
assert.equal(checkEvergreen({ ...ok, scenes: [ok.scenes[0]] }).ok, false, '장면 하나');
// [7] 그림 설명이 없으면 못 만든다
assert.equal(checkEvergreen(withScene({ image: '' })).ok, false);
// [8] 제목에도 같은 규칙
assert.equal(checkEvergreen({ ...ok, title: '오늘 코스피 급등 이유' }).ok, false);

// [9] 실제 풀 대본 전부 통과, id 겹침 없음
const data = JSON.parse(readFileSync(resolve(ROOT, 'data/evergreen-shorts.json'), 'utf8'));
const ids = new Set();
for (const it of data.items) {
  const r = checkEvergreen(it);
  assert.equal(r.ok, true, `${it.id}: ${r.why.join(' · ')}`);
  assert.ok(!ids.has(it.id), `id 겹침 ${it.id}`);
  ids.add(it.id);
}
assert.ok(data.items.length >= 15, `36시간치(15편) 이상: ${data.items.length}`);

// 10/28: 대본(첫 훅·대사)을 고치면 풀에 이미 구운 편은 옛 말 그대로 남는다 — 채우기가 알아보고 다시 굽게 한다
{
  const { isStale } = await import('./evergreen-check.mjs');
  const { hookLines: hl } = await import('./shorts-layout.mjs');
  const item = { id: 'x', title: 'T', scenes: [{ hook: '새 훅', say: '새 첫 대사입니다.' }, { hook: 'h2', say: '둘째 대사입니다.' }] };
  const lines = item.scenes.map((x) => hl(x.hook));
  const op = { soundAt: 0.02, motion0: 0.3, cuts: [0.9, 1.8, 2.7], y0: 50, hookMax: 240 };
  assert.equal(isStale({ hooks: ['새 훅', 'h2'], hookLines: lines, bodies: ['새 첫 대사입니다. 둘째 대사입니다.'], opening3s: op, safeArea: SAFE_VER }, item), false);
  assert.equal(isStale({ hooks: ['새 훅', 'h2'], hookLines: lines, bodies: ['새 첫 대사입니다. 둘째 대사입니다.'], opening3s: op }, item), true, '12/10 안전영역 전 배치로 구운 편');
  // 12/05 첫 3초(lib/opening-check) 전에 구운 편은 다시 굽는다 — 그림은 캐시라 음성·합성만.
  assert.equal(isStale({ hooks: ['새 훅', 'h2'], hookLines: lines, bodies: ['새 첫 대사입니다. 둘째 대사입니다.'], safeArea: SAFE_VER }, item), true, '첫 3초 전 편');
  assert.equal(isStale({ hooks: ['옛 훅', 'h2'], hookLines: lines, bodies: ['새 첫 대사입니다. 둘째 대사입니다.'], opening3s: op, safeArea: SAFE_VER }, item), true, '훅이 다르다');
  assert.equal(isStale({ hooks: ['새 훅', 'h2'], hookLines: lines, bodies: ['옛 첫 대사입니다. 둘째 대사입니다.'], opening3s: op, safeArea: SAFE_VER }, item), true, '대사가 다르다');
  assert.equal(isStale({}, item), true, '메타에 없으면 다시');
  // 10/28 Mac mini2 "공포 / 지수, 바닥 신호일까": 대본이 같아도 훅 줄바꿈 규칙이 바뀌면 화면이 다르다 — 구운 줄을 메타에 두고 비교
  const { hookLines } = await import('./shorts-layout.mjs');
  const fg = { id: 'fg', title: 'T', scenes: [{ hook: '공포 지수, 바닥 신호일까', say: '첫 대사입니다.' }] };
  const base = { hooks: ['공포 지수, 바닥 신호일까'], bodies: ['첫 대사입니다.'] };
  assert.equal(isStale({ ...base, hookLines: [['공포', '지수, 바닥 신호일까']], opening3s: op, safeArea: SAFE_VER }, fg), true, '옛 줄바꿈으로 구운 편');
  assert.equal(isStale({ ...base, hookLines: fg.scenes.map((x) => hookLines(x.hook)), opening3s: op, safeArea: SAFE_VER }, fg), false, '지금 규칙대로 구운 편');
  assert.equal(isStale({ ...base, opening3s: op, safeArea: SAFE_VER }, fg), true, '줄 기록이 없으면 한 번 다시');
}
// 12/05 22:00 보고 점검: 풀 36편 중 15편이 첫 3초 전 그대로 — 다시 굽기가 표지 점검 고리 안에 있어
//   썸네일 관문을 끈 11/02 부터 그 고리가 첫 줄에서 break → 낡은 편을 한 번도 다시 굽지 않았다.
//   다시 굽기는 관문과 상관없이 돌아야 하고, 그 편이 원래 고른 배치·움직임을 그대로 쓴다(풀 균형 유지).
{
  const { staleRebakes } = await import('./evergreen-check.mjs');
  assert.equal(typeof staleRebakes, 'function', 'staleRebakes 가 있다');
  const { hookLines } = await import('./shorts-layout.mjs');
  const it = (id) => ({ id, title: 'T', scenes: [{ hook: '훅 하나', say: '첫 대사입니다.' }] });
  const fresh = (id, extra = {}) => ({ id, hooks: ['훅 하나'], bodies: ['첫 대사입니다.'], hookLines: [hookLines('훅 하나')], opening3s: { soundAt: 0.03 }, safeArea: SAFE_VER, ...extra });
  const items = [it('a'), it('b'), it('c')];
  const spares = [
    { dir: '/p/a', meta: fresh('a') },
    { dir: '/p/b', meta: { ...fresh('b'), opening3s: undefined, layout: 'zoom', motion: 'push' } },
    { dir: '/p/c', meta: { ...fresh('c'), opening3s: undefined, layout: 'classic', motion: 'still' } },
    { dir: '/p/x', meta: { id: 'gone' } },   // 대본에서 빠진 편은 건드리지 않는다
  ];
  const r1 = staleRebakes(spares, items, { hasCache: (id) => id === 'b', canDraw: false });
  assert.deepEqual(r1.map((x) => [x.item.id, x.layout, x.motion]), [['b', 'zoom', 'push']], '그림 창 밖이면 캐시 있는 편만');
  const r2 = staleRebakes(spares, items, { hasCache: () => false, canDraw: true });
  assert.deepEqual(r2.map((x) => x.item.id), ['b', 'c'], '그림 창이면 낡은 편 전부');
  const src = (await import('fs')).readFileSync(new URL('../video/make-evergreen-short.mjs', import.meta.url), 'utf8');
  const iCall = src.indexOf('runRebakes(rebakes');
  const iGate = src.indexOf('gateOn()) break');
  assert.ok(iCall > 0 && iCall < iGate, '다시 굽기가 표지 관문 고리보다 먼저, 그 밖에서 돈다');
  assert.ok(!/isStale\(sp\.meta/.test(src), '표지 고리 안의 옛 다시 굽기는 없앴다');
  assert.ok(/shouldCommit\(/.test(src), '굽는 사이 나간 편은 풀에 되살리지 않는다');
}
// --- runRebakes / shouldCommit / staleRebakes 동작 검증 ---
{
  const { default: assert } = await import('node:assert/strict');
  const { staleRebakes, runRebakes, shouldCommit } = await import('./evergreen-check.mjs');

  const mkItem = (id) => ({ id, scenes: [{ hook: '새 훅', say: '새 대사' }] });
  const mkEntry = (id, { layout, motion } = {}) => ({
    item: mkItem(id),
    dir: `/pool/${id}`,
    layout,
    motion,
  });

  // 1. 한도 소진(status 3) 시 즉시 중단하고 이후 편은 실행하지 않는다
  {
    const spawned = [];
    const res = await runRebakes([mkEntry('a'), mkEntry('b'), mkEntry('c')], {
      spawn: (id) => { spawned.push(id); return { status: id === 'b' ? 3 : 0 }; },
      exists: () => true,
      waitReport: async () => 'ok',
      canDrawNow: () => true,
      hasCache: () => false,
      baseEnv: {},
      log: () => {},
    });
    assert.equal(res.quotaHit, true);
    assert.equal(res.timedOut, false);
    assert.deepEqual(spawned, ['a', 'b']);
    assert.deepEqual(res.done, ['a']);
    assert.deepEqual(res.failed, []);
    assert.deepEqual(res.skipped, []);
  }

  // 2. 실패해도 다음 편을 계속 진행하고 child.error.message를 기록한다
  {
    const spawned = [];
    const logs = [];
    const res = await runRebakes([mkEntry('a'), mkEntry('b'), mkEntry('c')], {
      spawn: (id) => {
        spawned.push(id);
        if (id === 'a') return { status: 1 };
        if (id === 'b') return { status: null, signal: 'SIGTERM', error: new Error('ETIMEDOUT') };
        return { status: 0 };
      },
      exists: () => true,
      waitReport: async () => 'ok',
      canDrawNow: () => true,
      hasCache: () => false,
      baseEnv: {},
      log: (m) => logs.push(m),
    });
    assert.equal(res.quotaHit, false);
    assert.equal(res.timedOut, false);
    assert.deepEqual(spawned, ['a', 'b', 'c']);
    assert.deepEqual(res.failed, ['a', 'b']);
    assert.deepEqual(res.done, ['c']);
    assert.ok(logs.some((m) => m.includes('ETIMEDOUT')));
  }

  // 3. 풀 디렉터리가 사라진 편은 건너뛴다
  {
    const spawned = [];
    const res = await runRebakes([mkEntry('gone'), mkEntry('keep')], {
      spawn: (id) => { spawned.push(id); return { status: 0 }; },
      exists: (dir) => dir !== '/pool/gone',
      waitReport: async () => 'ok',
      canDrawNow: () => true,
      hasCache: () => true,
      baseEnv: {},
      log: () => {},
    });
    assert.deepEqual(spawned, ['keep']);
    assert.deepEqual(res.skipped, ['gone']);
    assert.deepEqual(res.done, ['keep']);
  }

  // 4. canDrawNow가 false면 캐시 없는 편은 건너뛰되 캐시 있는 편은 계속 굽는다
  {
    const spawned = [];
    const logs = [];
    let drawCalls = 0;
    const res = await runRebakes([mkEntry('u1'), mkEntry('u2'), mkEntry('c1')], {
      spawn: (id) => { spawned.push(id); return { status: 0 }; },
      exists: () => true,
      waitReport: async () => 'ok',
      canDrawNow: () => (++drawCalls === 1), // u1 직전만 true, u2 직전은 false
      hasCache: (id) => id === 'c1',
      baseEnv: {},
      log: (m) => logs.push(m),
    });
    assert.deepEqual(spawned, ['u1', 'c1']);
    assert.deepEqual(res.skipped, ['u2']);
    assert.deepEqual(res.done, ['u1', 'c1']);
    assert.ok(logs.some((m) => m.includes('u2')));
  }

  // 5. layout/motion이 undefined이면 baseEnv의 기존 키를 명시 삭제한다
  {
    const baseEnv = { PATH: '/usr/bin', SHORTS_LAYOUT: 'old-l', SHORTS_MOTION: 'old-m' };
    const seen = {};
    await runRebakes([
      mkEntry('none', { layout: undefined, motion: undefined }),
      mkEntry('both', { layout: 'split', motion: 'pan' }),
    ], {
      spawn: (id, env) => { seen[id] = env; return { status: 0 }; },
      exists: () => true,
      waitReport: async () => 'ok',
      canDrawNow: () => true,
      hasCache: () => true,
      baseEnv,
      log: () => {},
    });
    assert.equal('SHORTS_LAYOUT' in seen.none, false);
    assert.equal('SHORTS_MOTION' in seen.none, false);
    assert.equal(seen.none.PATH, '/usr/bin');
    assert.equal(seen.both.SHORTS_LAYOUT, 'split');
    assert.equal(seen.both.SHORTS_MOTION, 'pan');
    assert.equal(baseEnv.SHORTS_LAYOUT, 'old-l'); // 원본 baseEnv 보존
  }

  // 6. waitReport가 timeout을 돌려주면 즉시 중단한다
  {
    const spawned = [];
    let waitCalls = 0;
    const res = await runRebakes([mkEntry('a'), mkEntry('b')], {
      spawn: (id) => { spawned.push(id); return { status: 0 }; },
      exists: () => true,
      waitReport: async () => (++waitCalls === 1 ? 'ok' : 'timeout'),
      canDrawNow: () => true,
      hasCache: () => true,
      baseEnv: {},
      log: () => {},
    });
    assert.equal(res.timedOut, true);
    assert.equal(res.quotaHit, false);
    assert.deepEqual(spawned, ['a']);
    assert.deepEqual(res.done, ['a']);
  }

  // 7. shouldCommit은 이미 발행된 편에 대해 false를 반환한다
  assert.equal(shouldCommit({ id: 'pub-1', isPublishedNow: (id) => id === 'pub-1' }), false);
  assert.equal(shouldCommit({ id: 'new-1', isPublishedNow: (id) => id === 'pub-1' }), true);

  // 8. staleRebakes는 meta 또는 meta.id가 없는 풀을 건너뛴다
  {
    const items = [
      mkItem('real'),
      { id: undefined, scenes: [{ hook: 'h', say: 's' }] },
    ];
    const spares = [
      { dir: '/pool/no-meta' },
      { dir: '/pool/null-meta', meta: null },
      { dir: '/pool/no-id', meta: { layout: 'x' } },
      { dir: '/pool/real', meta: { id: 'real', hooks: ['옛 훅'], bodies: ['옛 대사'], layout: 'split', motion: 'zoom' } },
    ];
    const picked = staleRebakes(spares, items, { hasCache: () => true, canDraw: true });
    assert.deepEqual(picked.map((x) => x.item.id), ['real']);
    assert.equal(picked[0].layout, 'split');
    assert.equal(picked[0].motion, 'zoom');
  }
}
// 12/20 구성 원칙(Mac mini2): 지금부터 새로 쓰는 편은 훅·결말·반전 칸이 있어야 한다 — data 의 storyFrom 번째 편부터. 그 전 편은 그대로.
{
  const { storyRequired } = await import('./evergreen-check.mjs');
  const noStory = checkEvergreen(ok, { requireStory: true });
  assert.equal(noStory.ok, false);
  assert.ok(noStory.why.some((w) => /훅 유형/.test(w)) && noStory.why.some((w) => /결말/.test(w)) && noStory.why.some((w) => /반전/.test(w)), noStory.why.join(' / '));
  const withStory = { ...ok, scenes: [{ ...ok.scenes[0], hookType: '인지충돌' }, { ...ok.scenes[1], twist: true, endingType: '미러링' }] };
  assert.deepEqual(checkEvergreen(withStory, { requireStory: true }), { ok: true, why: [] });
  assert.equal(checkEvergreen(ok).ok, true);   // 기존 편(칸 없음)은 그대로 통과
  assert.ok(Number.isInteger(data.storyFrom) && data.storyFrom === data.items.length - (data.items.slice(data.storyFrom).length), 'data.storyFrom 정수');
  assert.equal(storyRequired(data, data.items[0]), data.storyFrom <= 0);
  assert.equal(storyRequired({ storyFrom: 1, items: [ok, withStory] }, withStory), true);
  assert.equal(storyRequired({ storyFrom: 1, items: [ok, withStory] }, ok), false);
  for (const it of data.items) if (storyRequired(data, it)) assert.deepEqual(checkEvergreen(it, { requireStory: true }).why, [], it.id);
}
console.log(`evergreen-check.test: ✅ ${data.items.length}편 포함 전부 통과`);
