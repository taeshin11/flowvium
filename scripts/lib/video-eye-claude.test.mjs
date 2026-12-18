#!/usr/bin/env node
/**
 * video-eye-claude.test.mjs — agy 가 못 보면 Claude(sonnet)가 눈검증을 대신한다. 2026-12-18 신설.
 *   12/18 agy 할당량 소진(14시~) 뒤 쇼츠 8편이 전부 '판정 없음'으로 나갔다 — 대본은 Claude 가 대신 썼는데
 *   눈검증 경로에만 대체가 없었다(사장님 12/11 "항상 클로드가 fallback").
 *   Claude 도 그림을 **실제로 열었는지**(stream-json 의 Read 도구 호출) 확인한다 — 안 열고 낸 판정은 검사가 아니다.
 * 진짜 claude 를 부르지 않는다: CLAUDE_BIN 에 가짜 실행파일을 넣는다. agy 는 EYE_BACKEND=api 로 건너뛴다.
 */
import { writeFileSync, mkdtempSync, rmSync, chmodSync } from 'fs';
import { join } from 'path'; import { tmpdir } from 'os';
process.env.EYE_BACKEND = 'api';
const { inspectFrames, parseClaudeEye, eyeHoldReason } = await import('./video-eye.mjs');
import { readFileSync } from 'fs';
const dir = mkdtempSync(join(tmpdir(), 'eye-claude-test-'));
let fails = 0;
const check = (cond, m, info = '') => { console.log(cond ? `  PASS  ${m}` : `  FAIL  ${m} ${info}`); if (!cond) fails++; };

// 가짜 claude: 프롬프트(stdin)에서 frame 이름을 찾아 FAKE_READ 만큼 Read 하고, FAKE_OUT 을 structured_output 으로 낸다.
const fake = join(dir, 'fake-claude.mjs');
writeFileSync(fake, `#!/usr/bin/env node
let s=''; process.stdin.on('data',d=>s+=d).on('end',()=>{
  if(process.env.FAKE_CRASH){process.exit(1)}
  if(process.env.FAKE_LIMIT){console.log(JSON.stringify({type:'result',subtype:'success',is_error:true,result:'Claude AI usage limit reached|1766300000'}));return}
  const names=[...new Set(s.match(/frame\\d+_[\\d.]+s\\.jpg/g)||[])];
  const n=process.env.FAKE_READ==='none'?0:names.length;
  for(const f of names.slice(0,n)) console.log(JSON.stringify({type:'assistant',message:{content:[{type:'tool_use',name:'Read',input:{file_path:process.cwd()+'/'+f}}]}}));
  const out=JSON.parse(process.env.FAKE_OUT||'{"ok":true,"issues":[],"notes":"이상 없음"}');
  console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,num_turns:n+1,result:'',structured_output:out}));
});
`);
chmodSync(fake, 0o755);
process.env.CLAUDE_BIN = fake;

try {
  const f0 = join(dir, 'a.jpg'); writeFileSync(f0, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const f1 = join(dir, 'b.jpg'); writeFileSync(f1, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const frames = [{ at: 0.5, file: f0 }, { at: 1.5, file: f1 }];

  { // [1] parseClaudeEye — 순수 함수
    const names = ['frame0_0.5s.jpg', 'frame1_1.5s.jpg'];
    const read = (f) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: `/x/${f}` } }] } });
    const res = (o) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: o });
    const a = parseClaudeEye([read(names[0]), read(names[1]), res({ ok: true, issues: [], notes: 'n' })].join('\n'), names);
    check(a.v?.ok === true, '[1a] 두 장 다 열고 판정 → 판정을 쓴다', JSON.stringify(a));
    const b = parseClaudeEye([read(names[0]), res({ ok: true, issues: [], notes: 'n' })].join('\n'), names);
    check(!b.v && /안 열고/.test(b.why ?? ''), '[1b] 한 장만 열고 판정 → 버린다', JSON.stringify(b));
    const c = parseClaudeEye([read(names[0]), read(names[1]), JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true })].join('\n'), names);
    check(!c.v && c.why, '[1c] 오류로 끝남 → 버린다', JSON.stringify(c));
    const d = parseClaudeEye([read(names[0]), read(names[1]), res(null)].join('\n'), names);
    check(!d.v && d.why, '[1d] 판정 JSON 없음 → 버린다', JSON.stringify(d));
    const e = parseClaudeEye('', names);
    check(!e.v && e.why, '[1e] 빈 출력 → 버린다', JSON.stringify(e));
  }
  { // [2] agy 못 봄 → Claude 가 봄(이상 없음)
    delete process.env.FAKE_READ; delete process.env.FAKE_OUT;
    const r = await inspectFrames(frames, { timeoutMs: 20000 });
    check(r.checked === true && r.ok === true && /^claude/.test(r.model), '[2] agy 가 못 보면 Claude 가 검사한다(checked=true)', JSON.stringify(r));
  }
  { // [3] Claude 가 결함을 찾으면 막는다
    process.env.FAKE_OUT = JSON.stringify({ ok: false, issues: ['훅 글자가 화면 밖으로 나감'], notes: '잘림' });
    const r = await inspectFrames(frames, { timeoutMs: 20000 });
    check(r.checked === true && r.ok === false && r.issues.length === 1, '[3] Claude 가 찾은 결함은 ok=false 로 넘어간다', JSON.stringify(r));
    delete process.env.FAKE_OUT;
  }
  { // [4] Claude 가 그림을 안 열고 답하면 '검사 못 함'
    process.env.FAKE_READ = 'none';
    const r = await inspectFrames(frames, { timeoutMs: 20000 });
    check(r.checked === false && /안 열고/.test(r.notes), '[4] 그림 안 열고 낸 판정은 검사 못 함', JSON.stringify(r));
    delete process.env.FAKE_READ;
  }
  { // [5] EYE_CLAUDE=0 이면 끈다
    process.env.EYE_CLAUDE = '0';
    const r = await inspectFrames(frames, { timeoutMs: 20000 });
    check(r.checked === false, '[5] EYE_CLAUDE=0 → Claude 대체 안 함', JSON.stringify(r));
    delete process.env.EYE_CLAUDE;
  }
  { // [6] 12/18 mini2: agy·Claude 둘 다 못 봐 '판정 없음'이면 그 편은 내보내지 않는다(예비 다음 편으로)
    check(/판정 없음/.test(eyeHoldReason({ checked: false, ok: true, notes: '검사 못 함 — agy·Claude 로 못 봄' }) ?? ''), '[6a] checked=false → 보류 사유');
    check(eyeHoldReason({ checked: true, ok: true, notes: '' }) === null, '[6b] 검사함·이상 없음 → 보류 안 함');
    check(eyeHoldReason({ checked: true, ok: false, issues: ['x'], notes: '' }) === null, '[6c] 검사함·결함 → 보류 안 함(전처럼 사람 확인)');
    check(/판정 없음/.test(eyeHoldReason(null) ?? ''), '[6d] 눈검증 자체가 오류(null) → 보류 사유');
    const pub = readFileSync(new URL('../video-publish.mjs', import.meta.url), 'utf8');
    check(/eyeHoldReason\(/.test(pub) && /holdAndRunReserve\(eyeHold/.test(pub), '[6e] video-publish 가 판정 없음이면 예비로 넘긴다');
  }
  { // [7] 12/19 사장님(mini2 경유) "한도가 달아서 검사를 못받는 경우 그냥 올려" — 한도로 못 본 것과 검사 오류를 가른다
    const L = parseClaudeEye(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'Claude AI usage limit reached|1766300000' }), ['frame0_0.5s.jpg']);
    check(L.limited === true, '[7a] Claude 사용 한도 답 → limited', JSON.stringify(L));
    const E = parseClaudeEye(JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true }), ['frame0_0.5s.jpg']);
    check(!E.limited, '[7a2] 다른 오류는 한도 아님', JSON.stringify(E));
    // 가짜 agy: models 는 성공, -p 는 종료코드 0 + 할당량 봉투(12/18 실제 모양)
    const fakeAgy = join(dir, 'fake-agy.mjs');
    writeFileSync(fakeAgy, `#!/usr/bin/env node
if (process.argv.includes('models')) { console.log('gemini-4-neon-medium'); process.exit(0); }
console.log(JSON.stringify({ status: 'ERROR', error: 'Individual quota reached for gemini-4-neon-medium. Resets in 40h53m9s' }));
`);
    chmodSync(fakeAgy, 0o755);
    delete process.env.EYE_BACKEND; process.env.AGY_BIN = fakeAgy;
    process.env.FAKE_LIMIT = '1';
    let r = await inspectFrames(frames, { timeoutMs: 20000 });
    check(r.checked === false && r.limited === true && eyeHoldReason(r) === null, '[7b] agy 할당량 + Claude 한도 → 판정 없음(한도), 막지 않는다', JSON.stringify(r));
    check(/할당량 소진/.test(r.notes), '[7b2] agy 할당량 사유가 그대로 남는다(structured_output 없음으로 가리지 않음)', r.notes);
    delete process.env.FAKE_LIMIT; process.env.FAKE_CRASH = '1';
    r = await inspectFrames(frames, { timeoutMs: 20000 });
    check(r.checked === false && !r.limited && eyeHoldReason(r) !== null, '[7c] agy 할당량 + Claude 오류(한도 아님) → 예비로', JSON.stringify(r));
    delete process.env.FAKE_CRASH;
    r = await inspectFrames(frames, { timeoutMs: 20000 });
    check(r.checked === true && /^claude/.test(r.model), '[7d] agy 할당량 + Claude 정상 → Claude 판정', JSON.stringify(r));
    delete process.env.AGY_BIN; process.env.EYE_BACKEND = 'api';
    const pub = readFileSync(new URL('../video-publish.mjs', import.meta.url), 'utf8');
    check(/판정 없음\(한도\)/.test(pub), '[7e] video-publish 로그에 판정 없음(한도) 표시');
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log(fails ? `\n❌ ${fails}건 실패` : '\n✅ 전부 통과');
process.exit(fails ? 1 : 0);
