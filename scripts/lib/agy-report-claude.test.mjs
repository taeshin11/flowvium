#!/usr/bin/env node
/**
 * agy-report-claude.test.mjs — agyReport 사슬이 다 못 하면, 부르는 쪽이 허락한 곳(opt.claude)에서 Claude 가 대신 쓴다. 2026-12-18 신설.
 *   12/18 agy 할당량 소진(14시~) 뒤 한국 장 마감 영상이 8번 "대본을 못 받았다"로 실패했다 — 쇼츠 대본(agyTextChain)엔
 *   Claude 대체가 있는데 agyReport(스키마 JSON) 경로엔 없었다(사장님 12/11 "항상 클로드가 fallback").
 *   기본은 끔: 그림을 봐야 하는 호출(face-check 등)에 글만 보는 Claude 가 답하면 안 본 판정이 된다.
 * 진짜 agy·claude 를 부르지 않는다(agyImpl·claudeImpl 주입).
 */
import { readFileSync } from 'fs';
import { agyReport, resetAgyBreaker } from './agy-report.mjs';
let fail = 0;
const ok = (m) => console.log(`  PASS  ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); fail++; };
const agyDead = async () => ({ stdout: '{}' });
const SCHEMA = { type: 'object', properties: { chapters: { type: 'array' } }, required: ['chapters'] };
const quiet = console.error; console.error = () => {};
try {
  { // [1] 사슬 실패 + opt.claude → Claude 의 JSON 을 돌려준다(울타리 벗김)
    resetAgyBreaker(); let asked = '';
    const r = await agyReport('한국 증시 마감 대본을 써라', { label: 'c1', agyImpl: agyDead, schema: SCHEMA, claude: true,
      claudeImpl: (p) => { asked = p; return '```json\n{"chapters":[1,2]}\n```'; } });
    r === '{"chapters":[1,2]}' ? ok('[1] agy 실패 → Claude 가 쓴 JSON') : bad(`[1] ${r}`);
    (asked.includes('한국 증시 마감 대본을 써라') && asked.includes('"chapters"') && /JSON 객체 하나만/.test(asked))
      ? ok('[1b] Claude 프롬프트에 본문·스키마·JSON 계약이 들어간다') : bad(`[1b] ${asked.slice(0, 200)}`);
  }
  { // [2] opt.claude 없으면 부르지 않는다
    resetAgyBreaker(); let called = 0;
    const r = await agyReport('x', { label: 'c2', agyImpl: agyDead, schema: SCHEMA, claudeImpl: () => { called++; return '{"chapters":[]}'; } });
    (r === null && called === 0) ? ok('[2] opt.claude 없으면 Claude 안 부름 → null') : bad(`[2] ${r} called=${called}`);
  }
  { // [3] 스키마 호출인데 산문이 오면 null
    resetAgyBreaker();
    const r = await agyReport('x', { label: 'c3', agyImpl: agyDead, schema: SCHEMA, claude: true, claudeImpl: () => '대본을 작성했습니다.' });
    r === null ? ok('[3] JSON 아닌 답 → null') : bad(`[3] ${r}`);
  }
  { // [4] AGY_CLAUDE_FALLBACK=0 이면 끈다
    resetAgyBreaker(); process.env.AGY_CLAUDE_FALLBACK = '0'; let called = 0;
    const r = await agyReport('x', { label: 'c4', agyImpl: agyDead, schema: SCHEMA, claude: true, claudeImpl: () => { called++; return '{"chapters":[]}'; } });
    (r === null && called === 0) ? ok('[4] AGY_CLAUDE_FALLBACK=0 → null') : bad(`[4] ${r}`);
    delete process.env.AGY_CLAUDE_FALLBACK;
  }
  { // [5] 부르는 쪽 합격 조건은 Claude 답에도 건다
    resetAgyBreaker();
    const r = await agyReport('x', { label: 'c5', agyImpl: agyDead, schema: SCHEMA, claude: true, accept: () => false, claudeImpl: () => '{"chapters":[]}' });
    r === null ? ok('[5] accept 미달 Claude 답 → null') : bad(`[5] ${r}`);
  }
  { // [6] agy 가 되면 Claude 는 안 부른다
    resetAgyBreaker(); let called = 0;
    const r = await agyReport('x', { label: 'c6', agyImpl: async () => ({ stdout: JSON.stringify({ structured_output: { chapters: [9] } }) }), schema: SCHEMA, claude: true,
      claudeImpl: () => { called++; return '{}'; } });
    (r === '{"chapters":[9]}' && called === 0) ? ok('[6] agy 성공 → Claude 안 부름') : bad(`[6] ${r} called=${called}`);
  }
  { // [8] 2026-12-24: 보고서 다섯 회차 연속 실패 — 함께 부른 호출들이 서로를 막지 않고, 한 번에 셋까지만 돈다
    resetAgyBreaker(); let now = 0, peak = 0;
    const slow = async () => { now++; peak = Math.max(peak, now); await new Promise((r) => setTimeout(r, 40)); now--; return '{"chapters":[3]}'; };
    const rs = await Promise.all(Array.from({ length: 7 }, (_, i) => agyReport('x', { label: `c8-${i}`, agyImpl: agyDead, schema: SCHEMA, claude: true, claudeImpl: slow })));
    (rs.every((r) => r === '{"chapters":[3]}') && peak === 3) ? ok('[8] 동시 호출 7건 모두 답 · 한 번에 최대 3') : bad(`[8] ${rs[0]} peak=${peak}`);
  }
  { // [9] 보고서 글쓰기 호출은 Claude 대체를 켠다
    const gen = readFileSync(new URL('../generate-report-local.mjs', import.meta.url), 'utf8');
    /agyReport\(prompt, \{ label, schema, timeoutMs, claude: true/.test(gen) ? ok('[9] 보고서 호출에 claude: true') : bad('[9] 보고서 호출에 claude: true 없음 — agy 가 막히면 회차가 통째로 실패한다');
  }
  { // [7] 대본 쓰는 호출은 Claude 대체를 켠다
    const brief = readFileSync(new URL('../video/make-market-brief.mjs', import.meta.url), 'utf8');
    const expl = readFileSync(new URL('../video/make-weekly-explainer.mjs', import.meta.url), 'utf8');
    (/agyReport\(scriptPrompt, \{[^\n]*claude: true/.test(brief) && /agyReport\(scriptPrompt, \{[^\n]*claude: true/.test(expl))
      ? ok('[7] 장 마감·주간 해설 대본 호출에 claude: true') : bad('[7] 대본 호출에 claude: true 없음');
    // 근거 검증 패스도 글만 본다 — 못 받으면 마감판이 통째로 안 나간다(12/18 대본만 고쳤더니 여기서 멈춤).
    /label: `brief-verify-\$\{ED\}`[^\n]*claude: true/.test(brief) ? ok('[7b] 장 마감 근거 검증에도 claude: true') : bad('[7b] brief-verify 에 claude: true 없음');
  }
} finally { console.error = quiet; }
console.log(fail ? `\n❌ ${fail}건 실패` : '\n✅ 전부 통과');
process.exit(fail ? 1 : 0);
