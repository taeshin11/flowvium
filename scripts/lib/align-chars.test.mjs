/**
 * align-chars.test.mjs — 자막 글자 시각(scripts/tts/align_common.py char_times). 2026-10-27 신설.
 *
 * 사장님 "롱폼이 자막이랑 싱크가 안 맞는다 소리랑". 문장 첫머리는 맞는데(실측 0.3초 이내) 문장 **안**에서 어긋났다.
 * char_times 는 whisper 낱말 k 개를 글자 수로 k 등분한 칸에 하나씩 얹었다 — 낱말마다 글자 수가 같다고 본 셈이다.
 * 숫자는 화면엔 짧고(5,652.23 = 8자) 읽으면 길다(오천육백오십이 점 이삼 = 10음절) — 숫자 많은 시장 영상에서 뒤 낱말이 밀렸다.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../tts');
const run = (text, words, total) => {
  const r = spawnSync('python3', ['-c', `import sys, json; sys.path.insert(0, ${JSON.stringify(dir)}); from align_common import char_times
a = json.loads(sys.stdin.read()); st, en, note = char_times(a[0], [tuple(w) for w in a[1]] if a[1] else None, a[2]); print(json.dumps([st, en, note]))`],
  { input: JSON.stringify([text, words, total]), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
};
const startOf = (text, st, word) => st[text.indexOf(word)];
const near = (got, want, tol, what) => assert.ok(Math.abs(got - want) <= tol, `${what}: ${got.toFixed(2)}초, 실제 ${want}초 (±${tol})`);

// 실제로 말한 시각(낱말마다 읽는 길이가 다르다)
const text = '낮 12시 17분 기준 코스피는 3.34% 오른 5,652.23을 기록했습니다.';
const spoken = [['낮', 0.0, 0.2], ['12시', 0.25, 0.85], ['17분', 0.9, 1.5], ['기준', 1.55, 1.9], ['코스피는', 1.95, 2.5],
  ['3.34%', 2.55, 3.9], ['오른', 3.95, 4.3], ['5,652.23을', 4.35, 6.4], ['기록했습니다.', 6.45, 7.4]];

// [1] 낱말 수가 같으면 낱말마다 제 시각 — 숫자 뒤 낱말이 밀리지 않는다
{
  const [st] = run(text, spoken, 7.6);
  near(startOf(text, st, '5,652'), 4.35, 0.1, '[1] 5,652.23 시작');
  near(startOf(text, st, '오른'), 3.95, 0.1, '[1] 오른 시작');
  near(startOf(text, st, '기록'), 6.45, 0.1, '[1] 기록했습니다 시작');
}

// [2] whisper 가 낱말을 다르게 끊어도(숫자를 한글로 적고 조사를 떼어) 크게 어긋나지 않는다
{
  const split = [['낮', 0.0, 0.2], ['열두시', 0.25, 0.85], ['십칠분', 0.9, 1.5], ['기준', 1.55, 1.9], ['코스피는', 1.95, 2.5],
    ['삼점삼사', 2.55, 3.3], ['퍼센트', 3.3, 3.9], ['오른', 3.95, 4.3], ['오천육백오십이점이삼', 4.35, 6.2], ['을', 6.2, 6.4], ['기록했습니다.', 6.45, 7.4]];
  const [st] = run(text, split, 7.6);
  near(startOf(text, st, '5,652'), 4.35, 0.3, '[2] 5,652.23 시작');
  near(startOf(text, st, '기록'), 6.45, 0.3, '[2] 기록했습니다 시작');
}

// [3] 시각은 앞으로만 간다, 전체 길이를 넘지 않는다
{
  const [st, en] = run(text, spoken, 7.6);
  for (let i = 1; i < st.length; i++) assert.ok(st[i] >= st[i - 1] - 1e-9, `[3] 시작 시각이 뒤로 감 @${i}`);
  assert.ok(Math.max(...en) <= 7.6 + 1e-9);
}

// [4] whisper 실패 → 균등분배(이전과 같음)
{
  const [st, , note] = run('가나다라', null, 4);
  assert.deepEqual(st, [0, 1, 2, 3]);
  assert.match(note, /균등분배/);
}
// [5] 12/25 실제 녹음: 낱말 수는 15 = 15 로 같은데 한 곳은 갈라지고(SK / 하이닉스에서) 한 곳은 붙어(1조76억) 그 사이 낱말이 모두 한 칸씩 밀렸다(0.7초 이름)
{
  const t = '외국인도 개인도 팔았습니다. 누가 샀을까요? 24일 삼성전자와 SK하이닉스에서 둘이 순매도한 돈은 약 1조 76억 원입니다.';
  const w = [['외국인도', 0, 0.5], ['개인도', 0.5, 0.8], ['팔았습니다.', 0.8, 1.32], ['누가', 1.68, 1.86], ['샀을까요?', 1.86, 2.32], ['24일', 3.02, 3.88], ['삼성전자와', 3.88, 4.94], ['SK', 4.94, 5.28],
    ['하인익스에서', 5.28, 6.22], ['둘이', 6.22, 6.96], ['순매도한', 6.96, 7.52], ['돈은', 7.52, 8.06], ['약', 8.06, 8.22], ['1조76억', 8.22, 9.84], ['원입니다.', 9.84, 10.1]];
  const [st] = run(t, w, 10.5);
  for (const [k, at] of [['누가', 1.68], ['24일', 3.02], ['둘이', 6.22], ['순매도한', 6.96], ['돈은', 7.52], ['약 ', 8.06], ['1조', 8.22], ['76억', 9.0], ['원입', 9.84]]) near(startOf(t, st, k), at, k === '76억' ? 0.3 : 0.1, `[5] ${k}`);
}
//   76억은 한 낱말로 붙어 들려 그 안의 자리는 읽는 길이로 어림한다
// [6] 12/25 실제 녹음: 낱말 수가 다를 때 쉼 뒤에 시작하는 낱말이 쉼 앞(앞 낱말의 끝)에 붙었다
{
  const t = '산 건 기관이었습니다. 기관이 두 종목을 약 1조 71억 원 순매수했습니다. 둘이 판 돈과 거의 같습니다.';
  const w = [['상건', 0, 0.78], ['기관이었습니다.', 0.78, 1.58], ['기관이', 2.16, 2.64], ['두', 2.64, 3.02], ['종목을', 3.02, 3.62], ['약', 3.62, 3.82], ['1조', 3.82, 4.4], ['71억', 4.4, 5.16], ['원', 5.16, 5.32],
    ['순매소했습니다.', 5.32, 6.04], ['둘이', 6.8, 7.04], ['판동과', 7.04, 7.52], ['거의', 7.52, 7.84], ['갔습니다.', 7.84, 8.26]];
  const [st] = run(t, w, 8.4);
  for (const [k, at] of [['기관이 ', 2.16], ['약 ', 3.62], ['순매수', 5.32], ['둘이', 6.8], ['거의', 7.52]]) near(startOf(t, st, k), at, 0.1, `[6] ${k}`);
}
console.log('align-chars ok');
