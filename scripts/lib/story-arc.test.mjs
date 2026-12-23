#!/usr/bin/env node
/**
 * story-arc.test — 12/20 사장님 "이거 다 반영해"(Mac mini2 경유, 릴스 구성 원칙):
 *   "첫 3초에는 인지충돌, 비주얼 훅, 호기심 갭 중 하나를 써 줘. 결말은 카타르시스, 클리프행어, 미러링 중 하나로 해 줘.
 *    모든 문제가 해결된 것 같은 지점에 반전을 하나 넣어 줘."
 *   END 한 줄 '훅:유형 · 결말:유형 · 반전:N초', 게이트 질문 "세 가지가 화면에 실제로 보이는가".
 */
import { STORY_RULE, BRIEF_STORY_RULE, HOOK_TYPES, ENDING_TYPES, storyArc, pickHook, storyRule } from './story-arc.mjs';
import { readFileSync } from 'fs';

let fail = 0;
const ok = (m) => console.log(`  PASS  ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); fail++; };

// [1] 프롬프트에 사장님 문장이 그대로 · 사실만 쓰라는 단서 · 출력 칸 이름
{
  const need = ['첫 3초에는 인지충돌, 비주얼 훅, 호기심 갭 중 하나를 써 줘.', '결말은 카타르시스, 클리프행어, 미러링 중 하나로 해 줘.',
    '모든 문제가 해결된 것 같은 지점에 반전을 하나 넣어 줘.', '"hookType"', '"endingType"', '"twist"'];
  const miss = need.filter((x) => !STORY_RULE.includes(x));
  (!miss.length && /기사에 있는 사실/.test(STORY_RULE)) ? ok('[1] 사장님 문장 그대로 · 사실만 · 칸 이름') : bad(`[1] 빠짐 ${miss.join(' / ')}`);
}

// [2] 장면 길이로 반전 시각(그 장면 시작) · 한 줄 형식
{
  const scenes = [{ hookType: '호기심 갭', dur: 8.2 }, { dur: 8.2 }, { twist: true, dur: 8.7 }, { endingType: '클리프행어', dur: 13.2 }];
  const a = storyArc(scenes);
  (a.hook === '호기심 갭' && a.ending === '클리프행어' && a.twistIdx === 2 && a.twistSec === 16.4 && a.line === '훅:호기심 갭 · 결말:클리프행어 · 반전:16초')
    ? ok(`[2] ${a.line}`) : bad(`[2] ${JSON.stringify(a)}`);
}

// [3] 목록 밖 유형·빠진 칸은 '없음' — 지어 채우지 않는다. 반전이 1번 장면이면 반전이 아니다(해결된 뒤가 아니다)
{
  const a = storyArc([{ hookType: '충격', twist: true, dur: 5 }, { dur: 5 }]);
  (a.hook === '없음' && a.ending === '없음' && a.twistSec === null && a.line === '훅:없음 · 결말:없음 · 반전:없음')
    ? ok('[3] 모르는 유형·빠진 칸 → 없음') : bad(`[3] ${JSON.stringify(a)}`);
}

// [4] 끝 카드(isOutro)는 결말이 아니다 — 마지막 '말하는' 장면에서 결말을 읽는다
{
  const a = storyArc([{ hookType: '인지충돌', dur: 6 }, { twist: true, dur: 6 }, { endingType: '미러링', dur: 6 }, { isOutro: true, dur: 3 }]);
  (a.ending === '미러링' && a.twistSec === 6) ? ok('[4] 끝 카드 건너뛰고 결말') : bad(`[4] ${JSON.stringify(a)}`);
}

// [5] 눈검증 질문: 세 가지가 화면에 실제로 보이는가 + 그 시각의 프레임
{
  const a = storyArc([{ hookType: '비주얼 훅', dur: 7 }, { dur: 7 }, { twist: true, dur: 7 }, { endingType: '카타르시스', dur: 9 }]);
  (a.expect.length === 3 && a.expect.every((x) => /보이는가/.test(x)) && /비주얼 훅/.test(a.expect[0]) && /14초/.test(a.expect[1]) && /카타르시스/.test(a.expect[2])
    && JSON.stringify(a.at) === JSON.stringify([1.5, 15, 28]))
    ? ok('[5] 눈검증 질문 3개 · 프레임 시각 1.5·15·28초') : bad(`[5] ${JSON.stringify(a)}`);
}

// [6] 유형 목록은 사장님이 준 셋씩
(HOOK_TYPES.join() === '인지충돌,비주얼 훅,호기심 갭' && ENDING_TYPES.join() === '카타르시스,클리프행어,미러링') ? ok('[6] 유형 목록') : bad('[6]');

// [7] 브리핑 편(뉴스 여럿, Mac mini2 12/20): 반전 없이 훅 유형 + 결말(클리프행어=다음 회차 예고 · 미러링)만
{
  const a = storyArc([{ hookType: '인지충돌', dur: 6 }, { twist: true, dur: 6 }, { endingType: '클리프행어', dur: 6 }], { brief: true });
  const c = storyArc([{ hookType: '인지충돌', dur: 6 }, { endingType: '카타르시스', dur: 6 }], { brief: true });
  (a.line === '훅:인지충돌 · 결말:클리프행어' && a.twistSec === null && a.expect.length === 2 && a.at.length === 2 && c.ending === '없음'
    && !/반전/.test(BRIEF_STORY_RULE) && /다음 회차/.test(BRIEF_STORY_RULE) && /미러링/.test(BRIEF_STORY_RULE) && /인지충돌, 비주얼 훅, 호기심 갭/.test(BRIEF_STORY_RULE))
    ? ok(`[7] 브리핑: ${a.line} · 카타르시스는 브리핑 결말 아님`) : bad(`[7] ${JSON.stringify([a, c])}`);
}


// [8] 훅 유형 돌리기(12/20 첫날 6편 중 5편 '인지충돌' 쏠림): 연속 세 편은 세 유형을 다 쓰고, 프롬프트에 이번 편 유형 · 사장님 문장은 그대로
{
  const three = [0, 1, 2].map((k) => pickHook(100 + k));
  const r = storyRule(pickHook(7)), b = storyRule(pickHook(7), { brief: true });
  const src = readFileSync(new URL('../video/make-shorts.mjs', import.meta.url), 'utf8');
  (new Set(three).size === 3 && three.every((h) => HOOK_TYPES.includes(h))
    && r.includes(`이번 편 첫 3초는 '${pickHook(7)}'`) && r.includes('첫 3초에는 인지충돌, 비주얼 훅, 호기심 갭 중 하나를 써 줘.') && r.includes('"twist"')
    && b.includes(`'${pickHook(7)}'`) && !/반전을 하나/.test(b) && /storyRule\(/.test(src))
    ? ok(`[8] 훅 돌리기 ${three.join('→')} · 대본 만들기에 연결`) : bad(`[8] ${three} / ${r.slice(-200)}`);
}

// [9] 구독 권유(cta)가 마지막 장면 끝에 붙으면 결말 프레임이 cta 앞 본문 한가운데에 떨어짐
{
  const CTA = '다음 소식도 짧게 정리합니다. 구독해 두세요.';
  const lastSay = '다'.repeat(30) + ' ' + CTA;
  const scenes = [
    { hookType: '인지충돌', say: '가'.repeat(40), dur: 8 },
    { twist: true, say: '나'.repeat(40), dur: 8 },
    { endingType: '미러링', say: lastSay, dur: 10 },
  ];
  const withCta = storyArc(scenes, { cta: CTA });
  const noCta = storyArc(scenes);
  const want = Math.round((16 + 10 * (lastSay.indexOf(CTA) / lastSay.length) * 0.6) * 10) / 10;
  const endWith = withCta.at.at(-1), endNo = noCta.at.at(-1);
  (endWith === want && endWith >= 16 && endWith < 24 && endNo === 24)
    ? ok(`[9] cta 결말 프레임 ${endWith}초 (미지정 ${endNo}초)`)
    : bad(`[9] withCta=${endWith} (기대 ${want}), noCta=${endNo}`);
}

// [10] 12/22 결말 경고 셋 중 둘은 구독 권유 자막을, 하나는 문장 끝 토막("전합니다.")을 결말로 봤다 — 어느 순간·무슨 말인지 알려 준다.
{
  const a = storyArc([{ hookType: '인지충돌', dur: 10, say: '첫 장면.' }, { dur: 10, say: '가운데.' }, { dur: 10, endingType: '미러링', say: '다시 처음으로 돌아갑니다. 구독해 두세요.' }], { cta: '구독해 두세요.' });
  const e = a.expect.at(-1), t = a.at.at(-1);
  (e.includes(`${t}초`) && e.includes('다시 처음으로 돌아갑니다.') && !/「[^」]*구독해 두세요/.test(e) && /구독 권유 자막은 결말이 아니다/.test(e) && /보이는가/.test(e))
    ? ok('[10] 결말은 그 시각의 프레임과 그때 대사로 판단') : bad(`[10] ${e}`);
}
console.log(fail ? `\n❌ ${fail}건 실패` : '\n✅ 전부 통과');
process.exit(fail ? 1 : 0);
