/**
 * story-arc.mjs — 쇼츠 구성 원칙: 첫 3초 훅 유형 · 결말 유형 · 해결된 듯한 지점의 반전. (2026-12-20 신설)
 *
 * 왜: 12/20 사장님 "이거 다 반영해"(Mac mini2 경유 — 모든 새 기획 프롬프트에 그대로).
 *   END 에 '훅:유형 · 결말:유형 · 반전:N초' 한 줄, 게이트 질문 "세 가지가 화면에 실제로 보이는가".
 * 뉴스 쇼츠라 반전·결말도 **기사에 있는 사실로만** — 없는 반전을 지어내면 거짓말이다(대본 규칙 '없는 숫자·인용 금지'와 같다).
 * 모델이 고른 유형은 대본 JSON 의 hookType(1번 장면)·twist(반전 장면)·endingType(마지막 장면)으로 받는다.
 *   목록 밖 말이나 빠진 칸은 '없음' — 우리가 채워 넣지 않는다.
 */

export const HOOK_TYPES = Object.freeze(['인지충돌', '비주얼 훅', '호기심 갭']);
export const ENDING_TYPES = Object.freeze(['카타르시스', '클리프행어', '미러링']);

export const STORY_RULE = `
- **구성 원칙(사장님)**: 첫 3초에는 인지충돌, 비주얼 훅, 호기심 갭 중 하나를 써 줘. 결말은 카타르시스, 클리프행어, 미러링 중 하나로 해 줘. 모든 문제가 해결된 것 같은 지점에 반전을 하나 넣어 줘.
  · 인지충돌 = 상식과 부딪히는 사실 · 비주얼 훅 = 첫 화면 사진·숫자 자체가 눈을 끄는 것 · 호기심 갭 = 답을 감춘 질문.
  · 카타르시스 = 시원하게 풀리는 결론 · 클리프행어 = 다음이 궁금하게 남김(다음 발표·결정 날짜 등) · 미러링 = 첫 장면의 말·장면으로 돌아가 닫기.
  · 반전은 2번 장면부터, 이야기가 정리되는 듯한 장면에 — "그런데" 없이 사실로 뒤집는다.
  · ⚠ 반전·결말도 기사에 있는 사실로만. 기사에 반전이 없으면 억지로 만들지 말고 twist 를 빼라.
  · JSON 칸: 1번 장면에 "hookType"(${HOOK_TYPES.join('|')}), 반전 장면에 "twist":true, 마지막 장면에 "endingType"(${ENDING_TYPES.join('|')}).`;

/** 브리핑 편(뉴스 여럿 — 장면마다 다른 뉴스라 반전이 이어지지 않는다, Mac mini2 12/20): 훅 유형 + 결말 둘만. */
export const BRIEF_ENDINGS = Object.freeze(['클리프행어', '미러링']);
export const BRIEF_STORY_RULE = `
- **구성 원칙(사장님)**: 첫 3초에는 인지충돌, 비주얼 훅, 호기심 갭 중 하나를 써 줘. 결말은 클리프행어(다음 회차 예고 — "다음 브리핑에서 이어서 전합니다"처럼, 없는 일정·내용은 지어내지 말 것) 또는 미러링(첫 장면의 말로 돌아가 닫기) 중 하나로 해 줘.
  · JSON 칸: 1번 장면에 "hookType"(${HOOK_TYPES.join('|')}), 마지막 장면에 "endingType"(${BRIEF_ENDINGS.join('|')}).`;

const r1 = (x) => Math.round(x * 10) / 10;

/**
 * 대본 장면(dur 은 TTS 뒤 길이) → 유형·반전 시각·END 한 줄·눈검증 질문과 그 프레임 시각.
 * @param {{hookType?:string, endingType?:string, twist?:boolean, dur?:number, say?:string, isOutro?:boolean}[]} scenes
 * @param {{brief?:boolean, cta?:string|null}} [opt] brief=true 면 반전 없이 훅·결말만(결말은 BRIEF_ENDINGS), cta 는 마지막 장면 끝 구독 권유 문장
 */
export function storyArc(scenes, { brief = false, cta = null } = {}) {
  const talk = (scenes ?? []).filter((s) => !s?.isOutro);
  const hook = HOOK_TYPES.includes(talk[0]?.hookType) ? talk[0].hookType : '없음';
  const ending = (brief ? BRIEF_ENDINGS : ENDING_TYPES).includes(talk.at(-1)?.endingType) ? talk.at(-1).endingType : '없음';
  const starts = []; let t = 0;
  for (const s of talk) { starts.push(t); t += Number(s.dur) || 0; }
  const twistIdx = brief ? -1 : talk.findIndex((s, i) => i > 0 && s.twist === true);   // 1번 장면의 반전은 '해결된 뒤'가 아니다
  const twistSec = twistIdx > 0 ? r1(starts[twistIdx]) : null;
  const line = `훅:${hook} · 결말:${ending}${brief ? '' : ` · 반전:${twistSec == null ? '없음' : `${Math.round(twistSec)}초`}`}`;
  const expect = [
    `첫 3초 훅(${hook})이 화면에 실제로 보이는가`,
    ...(brief ? [] : [`${twistSec == null ? '반전 장면' : `${Math.round(twistSec)}초 무렵 반전`}이 화면에 실제로 보이는가`]),
  ];
  const last = talk.at(-1);
  const lastStart = starts.at(-1) ?? 0;
  const lastSay = typeof last?.say === 'string' ? last.say : '';
  const ctaIdx = typeof cta === 'string' && cta ? lastSay.lastIndexOf(cta) : -1;
  const endSec = ctaIdx >= 0 && lastSay.length > 0   // 구독 권유 앞 본문 한가운데쯤
    ? lastStart + (Number(last?.dur) || 0) * (ctaIdx / lastSay.length) * 0.6
    : t - 2;
  const at = [1.5, brief || twistSec == null ? null : r1(twistSec + 1), r1(Math.max(0, lastStart, endSec))].filter((x) => x != null);
  // 자막은 낱말 몇 개씩만 뜬다 — 그 순간의 대사 전체를 같이 준다. 뒤에 붙는 구독 권유는 결말이 아니다(12/22 경고 셋의 원인).
  const closing = (ctaIdx >= 0 ? lastSay.slice(0, ctaIdx) : lastSay).trim().slice(-160);
  expect.push(`결말(${ending})이 ${at.at(-1)}초 프레임 언저리에 보이는가${closing ? ` — 그때 대사는 「${closing}」이고 자막엔 그 일부만 뜬다. 대사와 화면이 함께 결말 구실을 하면 된다. 그 뒤 구독 권유 자막은 결말이 아니다` : ''}`);
  return { hook, ending, twistIdx, twistSec, line, expect, at };
}

/**
 * 이번 편에 권할 훅 유형 — 편 수로 돌린다(뼈대 돌리기와 같은 seed). 12/20 첫날 6편 중 5편이 '인지충돌'로 쏠렸다:
 *   셋 중 고르라고만 하면 모델은 뉴스에 가장 쉬운 하나만 고른다. 연속 세 편은 세 유형을 다 쓴다.
 */
export function pickHook(seed) {
  const n = HOOK_TYPES.length;
  return HOOK_TYPES[((Math.trunc(Number(seed) || 0) % n) + n) % n];
}

/** 프롬프트 규칙 + 이번 편 훅 유형. 기사 사실로 그 유형이 안 되면 다른 유형을 쓰고 hookType 에 실제 쓴 유형을 적게 한다(지어내기 금지가 먼저). */
export function storyRule(hook, { brief = false } = {}) {
  const base = brief ? BRIEF_STORY_RULE : STORY_RULE;
  if (!HOOK_TYPES.includes(hook)) return base;
  return `${base}
  · 이번 편 첫 3초는 '${hook}' 유형으로 써 줘(편마다 유형을 돌린다 — 같은 유형만 계속 쓰지 않게). 기사 사실로 이 유형이 안 되면 다른 유형을 쓰고 hookType 에 실제로 쓴 유형을 적어라.`;
}
