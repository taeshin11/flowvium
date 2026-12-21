import { eyePrompt } from './video-eye.mjs';
import { UI_RESERVED_FROM, SHORTS } from './shorts-layout.mjs';

let fail = 0;
function check(name, cond, detail = '') {
  if (cond) {
    console.log(`✅ ${name}`);
  } else {
    fail++;
    console.error(`❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const pct = Math.round((UI_RESERVED_FROM / SHORTS.H) * 100);
const pShorts = eyePrompt({});
const pThumb = eyePrompt({ kind: 'thumb' });
const pAd = eyePrompt({ kind: 'ad' });

check(
  '[1] eyePrompt({}) 에 유튜브 채널명 및 UI 예약 비율 포함',
  pShorts.includes('유튜브 채널명') && pShorts.includes(`${pct}%`),
  `expected 유튜브 채널명 & ${pct}%`
);

check(
  '[2] thumb·ad 프롬프트에는 유튜브 UI 예약 안내 미포함',
  !pThumb.includes('유튜브 채널명') && !pThumb.includes(`${pct}%`) &&
  !pAd.includes('유튜브 채널명') && !pAd.includes(`${pct}%`),
  `thumb/ad 에 예약 영역 문구 포함됨 (pct=${pct}%)`
);

const emptyCheck = '화면이 거의 검거나 비었는가';
check(
  '[3] 빈 화면 검사 문구는 쇼츠·thumb·ad 모두 유지',
  pShorts.includes(emptyCheck) && pThumb.includes(emptyCheck) && pAd.includes(emptyCheck)
);

const pExpect = eyePrompt({ expect: ['상단 훅 문구', '하단 자막 두 줄'] });
check(
  '[4] expect 질문이 주어지면 프롬프트에 포함',
  pExpect.includes('이 화면에는 다음이 보여야 한다: 상단 훅 문구 · 하단 자막 두 줄.')
);

check(
  '[5] 기본 프롬프트에 광고 카드 안내 포함, thumb·ad 에는 없음',
  eyePrompt({}).includes('광고 카드')
    && !eyePrompt({ kind: 'thumb' }).includes('광고 카드')
    && !eyePrompt({ kind: 'ad' }).includes('광고 카드')
);

if (fail === 0) {
  console.log('✅ 전부 통과');
  process.exit(0);
} else {
  console.error(`❌ ${fail}건 실패`);
  process.exit(1);
}
