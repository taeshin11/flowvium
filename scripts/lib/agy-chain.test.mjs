#!/usr/bin/env node
/**
 * agy-chain.test.mjs — 짧은 글(번역 등)도 사슬을 돈다. 2026-09-23 신설.
 *
 * 오늘의 사고: 27B 를 내린 뒤 번역 시드를 돌렸더니 **한 건도 못 넣었다.**
 *     ↩ agy 실패 → 로컬 27B 로 (structured_output.text 비어 있음)
 *     ✗ tyChg3m — fetch failed
 *   agyText 는 **한 모델만** 부르고, 실패하면 로컬로 떨어지게 돼 있었다.
 *   보고서는 사슬(agyReport)로 옮겼는데 짧은 글 경로는 그대로였다 —
 *   같은 규율을 한 경로에만 적용한 것이다.
 */
import { agyTextChain, AGY_TEXT_CHAIN } from './agy-chain.mjs';
let fail = 0;
const ok = (m) => console.log(`  PASS  ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); fail++; };

// [1] 사슬은 **gemini 모델들**이고, 보고서 사슬과 같은 목록이다 (2026-09-25 사장님 "gemini 쓰면되지")
//   종전 원칙은 "계열이 다르면 같은 이유로 같이 안 죽는다" 였다. 실측은 반대였다 —
//   claude-opus 37회 · gpt-oss 4회가 할당량 소진(429)으로 떨어졌고 gemini 는 0회.
//   다른 계열이 **예비가 아니라 매번 ~155초를 버리는 칸**이었다. 두 사슬을 따로 적어 둔 것도
//   어긋날 자리라 한 곳(agy-report 의 AGY_MODEL_CHAIN)에서 가져온다.
{
  const { AGY_MODEL_CHAIN } = await import('./agy-report.mjs');
  const allGemini = AGY_TEXT_CHAIN.every((m) => /^gemini-/.test(m));
  const distinct = new Set(AGY_TEXT_CHAIN).size === AGY_TEXT_CHAIN.length;
  (AGY_TEXT_CHAIN.length >= 2 && allGemini && distinct && JSON.stringify(AGY_TEXT_CHAIN) === JSON.stringify(AGY_MODEL_CHAIN))
    ? ok(`[1] ${AGY_TEXT_CHAIN.join(' → ')} (보고서 사슬과 같다)`) : bad(`[1] text=${JSON.stringify(AGY_TEXT_CHAIN)} report=${JSON.stringify(AGY_MODEL_CHAIN)}`);
}

// [2] 1차가 빈 답을 내면 2차로 간다 — 오늘 실제로 난 모양이다
{
  const seen = [];
  const out = agyTextChain('번역해라', { impl: (p, o) => { seen.push(o.model); return o.model === AGY_TEXT_CHAIN[0] ? null : '결과'; } });
  out === '결과' && seen.length === 2 ? ok(`[2] 1차 빈답 → 2차(${seen[1]})`) : bad(`[2] out=${out} seen=${JSON.stringify(seen)}`);
}

// [3] 공백만 온 것도 실패로 본다 — '' 를 성공으로 세면 빈 번역이 사전에 박힌다
{
  const seen = [];
  const out = agyTextChain('x', { impl: (p, o) => { seen.push(o.model); return o.model === AGY_TEXT_CHAIN[0] ? '   ' : '결과'; } });
  out === '결과' ? ok('[3] 공백 답은 실패로 본다') : bad(`[3] ${JSON.stringify(out)}`);
}

// [4] 1차가 성공하면 더 부르지 않는다 — 번역은 하루 수백 건이라 한 번이 비싸다
{
  let n = 0;
  agyTextChain('x', { impl: () => { n++; return '결과'; } });
  n === 1 ? ok('[4] 1차 성공이면 한 번만') : bad(`[4] ${n}회`);
}

// [5] ★ 전부 실패하면 **null 을 돌려준다.** 로컬로 떨어뜨리지 않는다 —
//     27B 는 내렸고, 4B 는 금융 용어를 틀려서 이 잡이 존재하는 이유다.
//     못 하면 못 했다고 하고 다음 회차에 다시 한다. 틀린 번역을 사전에 박는 것이 더 나쁘다.
{
  const seen = [];
  const out = agyTextChain('x', { impl: (p, o) => { seen.push(o.model); return null; }, claudeImpl: () => null });
  out === null && seen.length === AGY_TEXT_CHAIN.length
    ? ok(`[5] 전부 실패 → null (${seen.length}단 다 시도)`) : bad(`[5] out=${out} seen=${seen.length}`);
}

// [6] 2026-12-13 사장님 12/11 "항상 클로드가 fallback으로 대기해" — agy 가 전부 막히면 Claude(sonnet)가 바로 쓴다.
//     12/11 14:10~12/13 07시 agy 할당량 소진으로 뉴스 쇼츠 대본이 16회 전부 실패, 상시 풀만 나갔다.
{
  const calls = []; const notes = [];
  const out = agyTextChain('대본', { impl: () => null, lastWhy: () => '응답 없음',
    claudeImpl: (p) => { calls.push(p); return '클로드 대본'; }, onClaude: (why) => notes.push(why) });
  (out === '클로드 대본' && calls.length === 1 && calls[0] === '대본' && notes.length === 1)
    ? ok('[6] agy 전부 실패 → Claude 가 쓴다') : bad(`[6] out=${out} calls=${calls.length} notes=${notes.length}`);
}

// [7] 할당량 소진은 계정 단위라 다음 gemini 모델도 같은 이유로 죽는다 — 더 돌지 않고 바로 Claude 로(1회 ~3초 × 사슬 낭비 없이).
{
  const seen = []; const notes = [];
  const out = agyTextChain('대본', { impl: (p, o) => { seen.push(o.model); return null; },
    lastWhy: () => '할당량 소진(Resets in 9h18m59s)', claudeImpl: () => '클로드', onClaude: (why) => notes.push(why) });
  (out === '클로드' && seen.length === 1 && /할당량/.test(notes[0] ?? ''))
    ? ok('[7] 할당량 소진이면 agy 1회 뒤 바로 Claude') : bad(`[7] out=${out} seen=${seen.length} notes=${JSON.stringify(notes)}`);
}

// [8] 끄는 손잡이 — AGY_CLAUDE_FALLBACK=0 이면 예전처럼 null(부르는 쪽이 회차를 거른다).
{
  process.env.AGY_CLAUDE_FALLBACK = '0';
  let called = 0;
  const out = agyTextChain('x', { impl: () => null, lastWhy: () => '응답 없음', claudeImpl: () => { called++; return 'y'; } });
  delete process.env.AGY_CLAUDE_FALLBACK;
  (out === null && called === 0) ? ok('[8] AGY_CLAUDE_FALLBACK=0 이면 Claude 안 부름') : bad(`[8] out=${out} called=${called}`);
}

// [9] 로그에 진짜 이유 — agy 는 실패해도 종료코드 0 에 {"status":"ERROR","error":"…"} 를 낸다. "비어 있음"으로 뭉개면 원인이 가려진다.
{
  const { whyFromEnvelope } = await import('./agy.mjs');
  const q = whyFromEnvelope({ status: 'ERROR', response: '', error: 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 9h18m59s.' });
  const m = whyFromEnvelope({ status: 'ERROR', error: 'invalid model selection (--model "x")\nAvailable models:\n  Gemini 4 Neon (High)' });
  const e = whyFromEnvelope({ status: 'SUCCESS', structured_output: {} });
  (/할당량 소진/.test(q) && /9h18m59s/.test(q) && /invalid model selection/.test(m) && !/Available/.test(m) && /비어 있음/.test(e))
    ? ok(`[9] 이유: ${q} · ${m}`) : bad(`[9] q=${q} m=${m} e=${e}`);
}

// [10] Claude 실행 결과 읽기 — 이유를 뭉개지 않는다(neon 6점 지적: 빈 result·subtype 실패·ANSI·종료코드·신호)
{
  const { parseClaudeRun, CLAUDE_TEXT_ARGS } = await import('./claude-text.mjs');
  const { whyFromEnvelope } = await import('./agy.mjs');
  const cases = [
    [{ status: 0, stdout: '\x1b[0m{"type":"result","subtype":"success","is_error":false,"result":"대본"}' }, (p) => p.text === '대본'],
    [{ status: 1, stdout: '{"is_error":true,"result":"","errors":["Credit balance is too low"]}' }, (p) => /Credit balance/.test(p.why)],
    [{ status: 0, stdout: '{"subtype":"error_max_turns","is_error":false,"num_turns":1}' }, (p) => /error_max_turns/.test(p.why)],
    [{ status: 1, stdout: '{"is_error":false,"result":"partial"}', stderr: '' }, (p) => !p.text && /종료코드 1/.test(p.why)],
    [{ status: 1, stdout: 'Error: Not logged in', stderr: '' }, (p) => /Not logged in/.test(p.why)],
    [{ status: null, signal: 'SIGKILL', stdout: '' }, (p) => /SIGKILL/.test(p.why)],
    [{ status: null, error: { code: 'ENOENT', message: 'spawn x ENOENT' } }, (p) => /ENOENT/.test(p.why)],
  ];
  const badc = cases.map(([r, f], i) => (f(parseClaudeRun(r, 1000)) ? null : `${i}:${JSON.stringify(parseClaudeRun(r, 1000))}`)).filter(Boolean);
  const argsOk = CLAUDE_TEXT_ARGS.includes('--tools') && CLAUDE_TEXT_ARGS[CLAUDE_TEXT_ARGS.indexOf('--tools') + 1] === ''
    && CLAUDE_TEXT_ARGS.includes('--strict-mcp-config') && CLAUDE_TEXT_ARGS.includes('--no-session-persistence')
    && CLAUDE_TEXT_ARGS[CLAUDE_TEXT_ARGS.indexOf('--model') + 1] === 'sonnet';
  const r1 = whyFromEnvelope({ status: 'ERROR', error: 'Individual quota reached. Resets in 1d 2h 30m.' });
  const r2 = whyFromEnvelope({ status: 'ERROR', error: 'Individual quota reached. Resets in 9h 18m 59s.' });
  (!badc.length && argsOk && /1d 2h 30m\)/.test(r1) && /9h 18m 59s\)/.test(r2))
    ? ok(`[10] Claude 결과 ${cases.length}가지·도구 없음·리셋 시각(${r1})`) : bad(`[10] ${badc.join(' | ')} args=${argsOk} r1=${r1} r2=${r2}`);
}

// [11] neon 8점 지적 — 숫자 아닌 JSON·OSC·객체 errors·풀어 쓴 단위·lastWhy 예외가 좋은 답을 버리지 않는다
{
  const { parseClaudeRun } = await import('./claude-text.mjs');
  const { whyFromEnvelope } = await import('./agy.mjs');
  const a = parseClaudeRun({ status: 1, stdout: '"Invalid API key"', stderr: '' });
  const b = parseClaudeRun({ status: 0, stdout: '\x1b]0;claude\x07{"type":"result","subtype":"success","is_error":false,"result":"대본"}' });
  const c = parseClaudeRun({ status: 1, stdout: '{"is_error":true,"result":"","errors":[{"message":"overloaded"}]}' });
  const d = whyFromEnvelope({ status: 'ERROR', error: 'Individual quota reached. Resets in 2 hours 30 minutes.' });
  const e = agyTextChain('p', { impl: () => '대본', lastWhy: () => { throw new Error('x'); }, claudeImpl: () => 'no' });
  (/Invalid API key/.test(a.why) && b.text === '대본' && /overloaded/.test(c.why) && /2 hours 30 minutes\)/.test(d) && e === '대본')
    ? ok('[11] 이상한 출력 다섯 가지') : bad(`[11] a=${a.why} b=${JSON.stringify(b)} c=${c.why} d=${d} e=${e}`);
}

console.log(fail ? `\n  ❌ ${fail}건 실패` : '\n  ✅ 전부 통과');
process.exit(fail ? 1 : 0);
