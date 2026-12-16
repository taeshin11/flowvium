#!/usr/bin/env node
/**
 * shorts-skeleton.test.mjs — 쇼츠 대본 '뼈대'와 첫 3초·저장 요소·구독 권유. (2026-11-18 신설)
 *
 * 사장님 11/18 14:3x(Mac mini2 경유, 전 채널 5원칙):
 *   1) 첫 3초 자막 15자 이내, 결론·위기·반전 중 하나로 바로 연다.
 *   2) 대본은 같은 분야 50만+ 영상의 뼈대(구성 순서·길이·전환 시점)로 짠다. 내용·문장·장면 복제 금지. 출처 URL 을 작업 파일에.
 *   3) 첫 3초에 컷 2~3번 이상, 자막은 한 줄씩 짧게.
 *   4) '저장할 이유' — 다시 볼 숫자·체크리스트·단계.
 *   AI 감지 방지: 틀 3~4개를 돌려 쓰고 같은 틀을 연속 3편 넘게 쓰지 않는다.
 * 11/17 3-AI 교차검증(consult-1117) 채택안과 합쳤다:
 *   A 첫 훅 = 시청자 쪽 말 → 사장님 1)이 더 구체적이라 '결론·위기·반전' 으로 바꿔 씀(질문형은 안 씀).
 *   B 1~3초 핵심 숫자 카드 → 3)의 컷 하나로(shorts-layout openingCuts).
 *   C 구독 권유를 고정 문장 대신 편마다 그 사안의 후속 약속으로 → subCtaLine.
 * 뼈대 출처(11/18 Data API · 자동 자막 시점 실측, 최근 120일 경제·증시 쇼츠 50만+ 11편 중 구성이 다른 넷):
 *   flip   Kvvrc6nzbdc 증시각도기TV 704,361회 65초 "금리가 낮으면 경기가 살아날까?" 0~13 통념 뒤집기+반대 사실 · 13~25 진짜 이유 · 25~45 큰 그림 숫자 · 45~64 결론
 *   crisis adnS05irnDw 증시각도기TV 726,438회 86초 "코스피 하방 어디까지" 0~20 위기+짧은 답·무너진 것 · 20~45 최악/버팀 시나리오 숫자 · 45~55 지금 할 일 · 55~86 근본 원인
 *   vs     g1sZdE5hmRA 한국경제TV 773,254회 44초 "삼성전자 VS 하이닉스" 0~10 결론 먼저+주장 · 10~28 양쪽 숫자 비교 · 28~40 핵심 · 40~44 한 줄
 *   twist  zOt7Z_v8AXE 슈카월드 508,788회 71초 "적금 깨고 주식 사도 되나요?" 0~14 놀라운 사실+숫자 · 14~33 내 일로 바꾼 질문 · 33~55 답·반전 · 55~71 처음으로 돌아가 정리
 */
import { SKELETONS, pickSkeleton, skeletonRule, firstCaptionOk, saveItemOk, saveItems, saveMode, subCtaLine } from './shorts-skeleton.mjs';

let fail = 0;
const ok = (m) => console.log(`  ✅ ${m}`);
const bad = (m) => { console.log(`  ❌ ${m}`); fail++; };

// [1] 뼈대 3~4개, 모두 50만+ 출처 URL, 첫 문장 갈래는 결론·위기·반전 중 하나, 장면 넷의 비중 합 1
{
  const okAll = SKELETONS.length >= 3 && SKELETONS.length <= 4 && SKELETONS.every((s) =>
    /^https:\/\/www\.youtube\.com\/shorts\/[\w-]{11}$/.test(s.src) && s.srcViews >= 500000
    && ['결론', '위기', '반전'].includes(s.open) && s.beats.length === 4
    && Math.abs(s.beats.reduce((n, b) => n + b.share, 0) - 1) < 0.011);
  okAll ? ok(`[1] 뼈대 ${SKELETONS.length}개 — 출처 50만+ · 첫 문장 결론/위기/반전 · 장면 4`) : bad('[1] 뼈대 정의');
  new Set(SKELETONS.map((s) => s.id)).size === SKELETONS.length ? ok('[1b] id 가 서로 다르다') : bad('[1b] id 중복');
}

// [2] 같은 틀 연속 금지 — 직전과 다르다(사장님 기준 '연속 3편 초과 금지' 보다 엄격). 시드가 달라지면 고루 돈다.
{
  let prev = null, same = 0; const seen = new Map();
  for (let n = 0; n < 400; n++) {
    const s = pickSkeleton(n, prev ? [prev] : []);
    if (s.id === prev) same++;
    seen.set(s.id, (seen.get(s.id) ?? 0) + 1); prev = s.id;
  }
  same === 0 ? ok('[2] 400편 내내 직전과 같은 뼈대 0') : bad(`[2] 직전과 같은 뼈대 ${same}번`);
  const min = Math.min(...SKELETONS.map((s) => seen.get(s.id) ?? 0));
  min >= 60 ? ok(`[2b] 넷 다 고루 쓰인다(최소 ${min}/400)`) : bad(`[2b] 치우침 ${JSON.stringify([...seen])}`);
  pickSkeleton(7, ['nope']).id ? ok('[2c] 모르는 이력이 와도 고른다') : bad('[2c]');
}

// [3] 프롬프트 규칙: 장면별 역할과 글자 수(합 ≈ 예산), 첫 문장 갈래·15자, 저장 요소, 복제 금지. 출처 URL·채널 이름은 넣지 않는다(내용을 끌고 오지 않게).
{
  const sk = SKELETONS[0];
  const r = skeletonRule(sk, 200);
  const nums = [...r.matchAll(/(\d+)자 안팎/g)].map((m) => Number(m[1]));
  const sum = nums.reduce((a, b) => a + b, 0);
  (nums.length === 4 && Math.abs(sum - 200) <= 8) ? ok(`[3] 장면 4개 글자 수 합 ${sum}(예산 200)`) : bad(`[3] 글자 수 ${JSON.stringify(nums)}`);
  (r.includes(sk.open) && /15자/.test(r)) ? ok('[3b] 첫 문장 갈래·15자 규칙이 들어 있다') : bad('[3b]');
  (/저장/.test(r) && /숫자/.test(r)) ? ok('[3c] 마지막 장면 저장 요소 규칙') : bad('[3c]');
  (!r.includes(sk.src) && !/youtube|슈카|각도기|한국경제/.test(r)) ? ok('[3d] 출처 URL·채널 이름은 프롬프트에 없다(복제 방지)') : bad('[3d] 출처가 프롬프트에 샜다');
  /베끼|복제|그대로 쓰지/.test(r) ? ok('[3e] 내용·문장 복제 금지 문구') : bad('[3e]');
  // 짧은 장면도 저장 요소를 담을 만큼은 준다 — 바닥 15%
  const vs = SKELETONS.find((s) => s.id === 'vs');
  const vn = [...skeletonRule(vs, 200).matchAll(/(\d+)자 안팎/g)].map((m) => Number(m[1]));
  Math.min(...vn) >= 28 ? ok(`[3f] 가장 짧은 장면도 ${Math.min(...vn)}자(바닥 15%)`) : bad(`[3f] ${JSON.stringify(vn)}`);
}

// [4] 첫 3초 자막 15자 이내(띄어쓰기 빼고)
firstCaptionOk('코스피 5000 붕괴') && !firstCaptionOk('국민의힘 윤리위원회가 한동훈 전 대표의 징계를') ? ok('[4] 첫 자막 15자 판정') : bad('[4]');

// [5] 저장 요소 — 다시 볼 숫자가 둘 이상
(saveItemOk('기억할 숫자는 703억달러, 그리고 202%입니다.') && !saveItemOk('앞으로가 주목됩니다.') && !saveItemOk('수출이 202% 늘었습니다.'))
  ? ok('[5] 저장 요소 = 숫자 둘 이상') : bad('[5]');
// [5b] 날짜·차례는 '다시 볼 숫자' 가 아니다 — 11/18 15:10 발행분(bUeDZRSsBh8)이 "기억할 숫자는 17일과 55명" 으로 통과했다
(!saveItemOk('기억할 숫자는 17일과 55명입니다.') && !saveItemOk('2026년 11월 3차 회의') && saveItemOk('기억할 숫자는 55명과 3조 원입니다.'))
  ? ok('[5b] 날짜·차례 숫자는 세지 않는다') : bad('[5b] 날짜를 저장 숫자로 셌다');

// [5c] 숫자가 없는 기사(11/18 16:20 SW5ngOooIqc — CSR 캠페인 소식)는 숫자를 짜낼 수 없다. 세 번 다 '다시 볼 숫자 없음' 으로
//   다시 쓰고 마지막 것을 냈고, 메타는 다른 정규식으로 "18일과·001720(종목코드)" 을 저장 요소라 적었다.
//   → 원문에 진짜 숫자가 둘 미만이면 저장 요소를 '체크리스트(첫째·둘째)' 로 바꾼다(사장님 4원칙: 숫자·체크리스트·단계). 메타도 같은 판정으로.
{
  const src = "▲ 신영증권[001720]은 김대일 대표이사 사장이 '사람 살리는 금융' 릴레이 캠페인에 동참했다고 18일 밝혔다.";
  saveMode(src) === 'checklist' ? ok('[5c] 날짜·종목코드뿐인 기사 → 체크리스트') : bad(`[5c] ${saveMode(src)}`);
  saveMode('ICT 수출 703억달러…증가율 202%') === 'numbers' ? ok('[5d] 숫자 둘 이상 기사 → 숫자') : bad('[5d]');
  !saveItemOk('신영증권[001720]은 18일 동참했습니다.') ? ok('[5e] 0으로 시작하는 코드는 숫자로 세지 않는다') : bad('[5e]');
  const say = '기억할 것 둘. 첫째, 불법사금융 피해는 서민금융진흥원에 알린다. 둘째, 릴레이는 다음 금융사로 이어진다.';
  (saveItemOk(say, 'checklist') && !saveItemOk('앞으로가 주목됩니다.', 'checklist') && saveItems(say, 'checklist').length === 2)
    ? ok(`[5f] 체크리스트 판정 ${JSON.stringify(saveItems(say, 'checklist'))}`) : bad(`[5f] ${JSON.stringify(saveItems(say, 'checklist'))}`);
  JSON.stringify(saveItems('기억할 숫자는 703억달러, 그리고 202%입니다.')) === JSON.stringify(['703억달러', '202%'])
    ? ok('[5g] 메타에 남길 숫자 = 판정이 센 숫자') : bad(`[5g] ${JSON.stringify(saveItems('기억할 숫자는 703억달러, 그리고 202%입니다.'))}`);
  const rc = skeletonRule(SKELETONS[0], 200, { save: 'checklist' });
  (/첫째/.test(rc) && /둘째/.test(rc) && !/기억할 숫자/.test(rc)) ? ok('[5h] 체크리스트 모드 규칙 문구') : bad('[5h]');
  // [5i] 11/18 dry: 모델이 규칙 말('저장할 이유')을 그대로 훅·대사에 썼다("[저장할 핵심 사항] 저장할 이유입니다.") — 두 모드 다 그 말을 쓰지 말라고 한다
  [rc, skeletonRule(SKELETONS[0], 200)].every((r) => /'저장'이라는 말은 (화면|자막)·대사에 쓰지 마라/.test(r) && /기억할/.test(r))
    ? ok('[5i] 규칙 말을 화면에 옮기지 말라는 문구 · 자연스러운 첫마디(기억할 …)') : bad('[5i]');
}

// [6] 구독 권유: 편마다 그 사안 이름이 들어가고, 링크·주소 없음, 연속 두 편이 같은 문장이 아니다
{
  const a = subCtaLine('ICT 수출', 1), b = subCtaLine('ICT 수출', 2);
  (a.includes('ICT 수출') && !/https?:|\.net|\.com|링크/.test(a) && a !== b && /구독/.test(a))
    ? ok(`[6] 구독 권유 "${a}" / "${b}"`) : bad(`[6] ${a} / ${b}`);
  subCtaLine('', 3).length > 5 && !/undefined|null/.test(subCtaLine(null, 3)) ? ok('[6b] 사안 이름이 없어도 문장이 된다') : bad('[6b]');
}


// [7] 2026-12-16: 저장 요소 모드는 **모델이 본 글**로 정한다. 본문 700자로 'numbers' 를 정해 놓고 프롬프트엔 앞 160자만 줬다 —
//   숫자가 160자 뒤에만 있는 기사는 모델이 짚을 숫자가 없어 세 번 다 '저장 요소 없음'으로 접혔다(12/16 10건: gpu×5·한반도×4·하락에×2).
{
  const { promptSourceLines, saveModeForPrompt } = await import('./shorts-skeleton.mjs');
  const head = '엔비디아 새 칩 공개, 국내 업계 촉각';
  const body = '엔비디아가 새 그래픽 칩을 공개하며 국내 반도체 업계와 서버 업체들이 공급망 변화에 촉각을 곤두세우고 있다. 업계는 고객사 주문 흐름과 메모리 수요를 주시하며 대응 방안을 마련하고 있으며, 정부도 관련 지원책을 검토 중이다. 전문가들은 이번 발표가 국내 기업의 투자 계획과 인력 운용에도 영향을 줄 수 있다고 보고 있으며 추가 발표를 기다리고 있다. 회사는 올해 매출이 1,200억달러, 영업이익률이 62%에 이를 것이라고 밝혔다.';
  const lines = promptSourceLines([head, body]);
  const seen = lines.join(' ');
  (body.length > 160 && !/1,200억달러|62%/.test(seen) && saveMode([head, body].join(' ')) === 'numbers')
    ? ok('[7a] 재현: 본문 전체로는 숫자 모드, 모델이 받는 160자엔 그 숫자가 없다') : bad(`[7a] ${seen}`);
  saveModeForPrompt([head, body]) === 'checklist'
    ? ok('[7b] 모델이 본 글로 정하면 체크리스트 — 없는 숫자를 요구하지 않는다') : bad(`[7b] ${saveModeForPrompt([head, body])}`);
  saveModeForPrompt(['코스피 2.5% 하락, 외국인 1조원 순매도']) === 'numbers'
    ? ok('[7c] 보이는 글에 숫자가 둘이면 숫자 모드 그대로') : bad('[7c]');
  saveModeForPrompt([head], { quote: '매출 1,200억달러, 이익률 62%' }) === 'numbers'
    ? ok('[7d] 프롬프트에 실리는 대표 발언의 숫자도 센다') : bad('[7d]');
  (promptSourceLines(Array.from({ length: 20 }, (_, i) => `줄${i}`)).length === 12 && promptSourceLines(['가'.repeat(300)])[0].length === 160)
    ? ok('[7e] 프롬프트와 같은 자르기(12줄·160자)') : bad('[7e]');
  const src = (await import('node:fs')).readFileSync(new URL('../video/make-shorts.mjs', import.meta.url), 'utf8');
  (/SAVE_MODE = saveModeForPrompt\(/.test(src) && /promptSourceLines\(texts/.test(src) && !/saveMode\(\[\.\.\.headlines, \.\.\.bodies\]/.test(src))
    ? ok('[7f] make-shorts 가 프롬프트와 판정에 같은 함수를 쓴다') : bad('[7f] make-shorts 가 아직 본문 전체로 모드를 정한다');
}


// [8] 다시 쓸 때 빠진 것을 짚는다 — 숫자 모드는 모델이 본 숫자만 예로, 아니면 첫째·둘째
{
  const { saveRetryNote } = await import('./shorts-skeleton.mjs');
  const n = saveRetryNote('numbers', ['2.5%', '1조원', '2.5%', '3배', '7명', '9건']);
  (/2\.5%, 1조원, 3배, 7명/.test(n) && !/9건/.test(n) && /기사에 없는 숫자는 쓰지 마라/.test(n))
    ? ok('[8a] 숫자 모드: 본 숫자 중 넷까지(중복 없이)') : bad(`[8a] ${n}`);
  (/첫째/.test(saveRetryNote('checklist', ['1조원', '2%'])) && /첫째/.test(saveRetryNote('numbers', ['1조원'])))
    ? ok('[8b] 체크리스트 모드나 숫자가 하나뿐이면 첫째·둘째') : bad('[8b]');
  !/저장/.test(saveRetryNote('numbers', ['1%', '2%']) + saveRetryNote('checklist'))
    ? ok("[8c] '저장'이라는 말을 쓰지 않는다") : bad('[8c]');
}


// [9] 같은 숫자가 두 줄에 나오면 하나로 센다 — 숫자 모드를 정해 놓고 다시 쓸 때 숫자가 하나뿐이라 체크리스트를 시키는 모순(12/16 neon)
{
  const { saveModeForPrompt, saveRetryNote, promptSourceLines } = await import('./shorts-skeleton.mjs');
  saveModeForPrompt(['엔비디아 5% 급락', '반도체 약세, 엔비디아 5% 하락']) === 'checklist'
    ? ok('[9a] 같은 숫자 둘은 숫자 모드가 아니다') : bad('[9a]');
  void saveRetryNote; void promptSourceLines;
}

console.log(fail ? `\n❌ ${fail}건 실패` : '\n✅ 전부 통과');
process.exit(fail ? 1 : 0);
