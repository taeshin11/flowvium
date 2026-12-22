#!/usr/bin/env node
/**
 * photo-story.test.mjs — 장면 사진 ↔ 장면 뉴스 대조(agy 그림 첨부). 2026-10-20 신설. 근거는 photo-story.mjs 머리말.
 * 평가(10/20, 이 모듈의 프롬프트 그대로, 6장씩 묶어 19번 호출 — 18번 답, 1번 300초 시간초과):
 *   남의 기사 사진 × 다른 헤드라인 54쌍: 판정 51 중 통과 9(18%) — 같은 조건 CLIP 관문은 106/162(65%) 통과.
 *     통과 9 중 2는 명패로 확인된 **같은 인물**(한병도·김민석)이라 실제로는 맞는 사진, 나머지 7은 전부 '마이크 앞 정치인' — 얼굴을 안 쓰니
 *     못 가르는 자리다(사람 바꿔치기는 출처 — 기사 자기 사진·구글 제목 겹침·얼굴 검사의 자막 주어 — 로 막는다).
 *   자기 기사 사진 × 자기 헤드라인 55(젤렌스키 포함): 판정 52 중 뺀 것 1 — 노동부 기사에 민주당 회의 사진(명패·당기) — 사진이 실제로 다른 대상.
 * 실제 게시 쇼츠 19편 68장면 감사(같은 기준, agy + 눈 확인): 오해를 부를 '다른 대상' 사진 0 · 사진 아닌 것 3(연합뉴스 로고·채권지표 표·은행 홍보 그림) ·
 *   느슨한 대체 사진 ~5. agy 는 재사용·느슨한 사진을 wrong 으로 더 세게 부른다 — 빼도 통과 사진으로 채우거나(한 사건) 장면을 뺀다(브리핑).
 */
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
let fail = 0;
const ok = (m) => console.log(`  PASS  ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); fail++; };
const P = await import('./photo-story.mjs');

// [1] 답 읽기 — 모르는 판정·남의 파일 이름은 버린다(= 모름). 통과로 바꾸지 않는다.
{
  const m = P.parseVerdicts('```json\n{"photos":[{"name":"photo1.jpg","verdict":"wrong","why":"다른 인물"},{"name":"photo2.jpg","verdict":"ok"},{"name":"x.jpg","verdict":"match"}]}\n```', ['photo1.jpg', 'photo2.jpg']);
  (m.get('photo1.jpg')?.verdict === 'wrong' && !m.has('photo2.jpg') && !m.has('x.jpg')) ? ok('[1] 판정·이름이 틀린 칸은 모름으로 둔다') : bad(`[1] ${JSON.stringify([...m])}`);
}
// [2] 프롬프트에 장면마다 파일·헤드라인이 다 들어간다
{
  const t = P.photoStoryPrompt([{ name: 'photo1.jpg', headline: 'A 뉴스', say: '가' }, { name: 'photo2.png', headline: 'B 뉴스' }]);
  (/photo1\.jpg: 헤드라인 「A 뉴스」/.test(t) && /photo2\.png: 헤드라인 「B 뉴스」/.test(t) && /not_photo/.test(t)) ? ok('[2] 장면마다 파일·헤드라인') : bad('[2] 프롬프트 누락');
  /얼굴로 누구인지 판단하지 마라/.test(t) ? ok('[2b] 얼굴로 사람을 가리지 않는다(보이는 증거만)') : bad('[2b] 얼굴 추측 금지 문구가 없다');
}
// [3] agy 가 실패하면 verdicts=null + 이유 — 조용히 통과시키지 않는다
{
  const dir = mkdtempSync(join(tmpdir(), 'ps-test-')); const img = join(dir, 'a.jpg'); writeFileSync(img, 'x');
  const r = await P.checkPhotoStory([{ image: img, headline: 'A' }], { run: async () => { throw new Error('timeout 300000ms'); }, bin: () => 'agy', claude: () => ({ why: '시험' }) });
  (r.verdicts === null && /agy 실패/.test(r.why)) ? ok('[3] agy 실패 → 모름 + 이유') : bad(`[3] ${JSON.stringify(r)}`);
  // [4] 그림을 안 열고 답하면(대화 기록 없음) 판정을 쓰지 않는다 — 사장님 10/15 "이미지를 첨부해 판정받을 것"
  const r2 = await P.checkPhotoStory([{ image: img, headline: 'A' }], { run: async () => ({ stdout: JSON.stringify({ conversation_id: 'no-such-conv', response: '{"photos":[{"name":"photo1.jpg","verdict":"match"}]}' }) }), bin: () => 'agy', claude: () => ({ why: '시험' }) });
  (r2.verdicts === null && /열었는지 확인 불가|안 열고/.test(r2.why)) ? ok('[4] 그림을 열었는지 모르면 판정을 버린다') : bad(`[4] ${JSON.stringify(r2)}`);
}
// [6] 엄격 모드(12/23 권리 분명 모드 시험 렌더): 합참의장 취임 편에 다른 정치인, 국고채 편에 에어인디아 여객기가 붙었다.
//   Commons 는 파일 제목에 누구·무엇인지 적혀 있다 — 그걸 검수자에게 주고, 헤드라인의 대상이 아니면 wrong.
//   최근 60번 중 48번이 'agy 가 그림을 안 열고 답함' 으로 대조 없이 지나갔다 → 엄격 모드는 Claude 가 대신 본다(눈검증과 같은 규율).
{
  const dir = mkdtempSync(join(tmpdir(), 'ps-test-')); const img = join(dir, 'a.jpg'); writeFileSync(img, 'x');
  const items = [{ image: img, headline: '김규하 합참의장 취임', title: '이재명 경기도지사.jpg' }];
  const t = P.photoStoryPrompt([{ name: 'p.jpg', headline: 'H', title: 'T.jpg' }], { strict: true });
  (/원본 제목 「T\.jpg」/.test(t) && /다른 사람/.test(t)) ? ok('[6] 엄격: 원본 제목과 그 규칙을 준다') : bad('[6] 원본 제목이 없다');
  !/원본 제목/.test(P.photoStoryPrompt([{ name: 'p.jpg', headline: 'H', title: 'T.jpg' }])) ? ok('[6b] 보통 모드 프롬프트는 그대로') : bad('[6b]');
  const fail1 = async () => { throw new Error('x'); };
  const r = await P.checkPhotoStory(items, { strict: true, run: fail1, bin: () => 'agy', claude: (names) => ({ text: JSON.stringify({ photos: [{ name: names[0], verdict: 'wrong', why: '다른 사람' }] }) }) });
  r.verdicts?.[0]?.verdict === 'wrong' ? ok('[6c] 엄격: agy 가 못 보면 Claude 판정') : bad(`[6c] ${JSON.stringify(r)}`);
  const r2 = await P.checkPhotoStory(items, { strict: true, run: fail1, bin: () => 'agy', claude: () => ({ why: '한도' }) });
  (r2.verdicts === null && /agy 실패.*한도/.test(r2.why)) ? ok('[6d] 둘 다 못 보면 모름 + 두 이유') : bad(`[6d] ${JSON.stringify(r2)}`);
  let used = 0; await P.checkPhotoStory(items, { run: fail1, bin: () => 'agy', claude: () => { used++; return { why: 'x' }; } });
  used === 1 ? ok('[6e] 12/23: 보통 모드도 agy 가 못 보면 Claude 가 본다') : bad('[6e] 보통 모드는 대신 볼 눈이 없다');
  const ms = readFileSync(new URL('../video/make-shorts.mjs', import.meta.url), 'utf8');
  /if \(!okStory\) \{ log/.test(ms) && !/CLIP·얼굴 검사만 거쳤다/.test(ms) ? ok('[6f] 판정 못 받은 사진은 내보내지 않는다(모든 모드)') : bad('[6f] 확인 못 한 사진이 나간다');
}
// [7] 12/23: 못 여는 파일에 '판단이 안 서면 generic' 을 적용해 통과시켰다 — 못 본 파일은 판정에서 빼게 하고, 열기 실패는 안 연 것으로 센다.
{
  /열리지 않은 파일은 photos 에 넣지 마라/.test(P.photoStoryPrompt([{ name: 'a.jpg', headline: 'H' }])) ? ok('[7] 못 연 파일은 판정하지 않는다') : bad('[7] 프롬프트에 없다');
  const { parseClaudeEye } = await import('./video-eye.mjs');
  const J = (x) => JSON.stringify(x);
  const out = [J({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/x/a.jpg' } }] } }),
    J({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'not a valid image' }] } }),
    J({ type: 'result', subtype: 'success', result: '{}' })].join('\n');
  parseClaudeEye(out, ['a.jpg'], { text: true }).why ? ok('[7b] 열기에 실패한 파일은 안 연 것') : bad('[7b] 실패한 열기를 연 것으로 셌다');
  parseClaudeEye(out.replace('"is_error":true', '"is_error":false'), ['a.jpg'], { text: true }).text === '{}' ? ok('[7c] 제대로 연 것은 그대로') : bad('[7c]');
}
// [5] make-shorts 연결 — CLIP·얼굴 검사 뒤, 렌더 전에 남은 사진을 대조하고 wrong·not_photo 를 뺀다. 못 받으면 이유를 남긴다.
{
  const ms = readFileSync(new URL('../video/make-shorts.mjs', import.meta.url), 'utf8');
  (/checkPhotoStory\(/.test(ms) && /DROP\.has\(/.test(ms) && /사진·뉴스 대조 못 함/.test(ms))
    ? ok('[5] make-shorts 가 사진·뉴스 대조를 하고, 못 하면 이유를 남긴다') : bad('[5] make-shorts 미연결');
  const iClip = ms.indexOf('CLIP 검사 건너뜀'); const iPs = ms.indexOf('checkPhotoStory('); const iGate = ms.indexOf('const MIN_REAL = footageFloor');
  (iClip > 0 && iPs > iClip && iPs < iGate) ? ok('[5b] 순서: CLIP → 사진·뉴스 대조 → 실사진 하한') : bad(`[5b] 순서 ${iClip}/${iPs}/${iGate}`);
  (/process\.env\.SHORTS_PHOTO_STORY !== '0'/.test(ms) && /timeoutMs: 180_000/.test(ms)) ? ok('[5c] 기본 켬 · 상한 180초') : bad('[5c] 기본값·상한');
}
console.log(fail ? `\n❌ ${fail}건 실패` : '\n✅ 전부 통과');
process.exit(fail ? 1 : 0);
