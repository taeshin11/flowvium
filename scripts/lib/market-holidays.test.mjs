// 휴장일 — 12/25 보고서 세 편이 두 시장 다 쉬는 날을 "장중"·"개장을 앞둔"이라고 썼다.
import assert from 'node:assert/strict';
import { marketPhases, phaseNote, phaseWord } from '../../src/lib/market-phase.mjs';
import { isExchangeHoliday } from '../../src/lib/market-holidays.mjs';

// [1] 실제로 틀린 시각 셋(한국 시간 10:30·14:30·20:00)과 이어지는 22:30, 다음 날 05:30(미국은 아직 12/25)
for (const [t, kr] of [['2026-12-25T01:30:00Z', '휴장'], ['2026-12-25T05:30:00Z', '휴장'], ['2026-12-25T11:00:00Z', '휴장'], ['2026-12-25T13:30:00Z', '휴장']])
  assert.equal(phaseWord(marketPhases(new Date(t)).kr), kr, `한국 ${t}`);
for (const t of ['2026-12-25T11:00:00Z', '2026-12-25T13:30:00Z', '2026-12-25T20:30:00Z'])
  assert.equal(phaseWord(marketPhases(new Date(t)).us), '휴장', `미국 ${t}`);
assert.match(phaseNote(marketPhases(new Date('2026-12-25T11:00:00Z'))), /미국.*쉬는 날/);
// 하루 앞뒤 평일은 그대로
assert.equal(marketPhases(new Date('2026-12-24T05:30:00Z')).kr.code, 'open');
assert.equal(marketPhases(new Date('2026-12-28T15:00:00Z')).us.code, 'open');
assert.doesNotMatch(phaseNote(marketPhases(new Date('2026-12-24T05:30:00Z'))), /쉬는 날/);

// [2] 실제 거래가 없던 날(지수 일봉 2022~2026 과 대조한 것 중 규칙이 갈리는 날)
const closed = { us: ['2022-06-20', '2023-01-02', '2024-03-29', '2025-04-18', '2026-07-03'],
  kr: ['2022-09-12', '2023-05-29', '2024-02-12', '2024-05-06', '2025-05-06', '2025-10-08', '2025-12-31', '2026-02-17', '2026-05-25', '2026-07-17', '2026-08-17'] };
const open = { us: ['2021-12-31', '2025-01-08', '2026-11-27'], kr: ['2022-12-26', '2024-02-13', '2025-10-10', '2026-12-30'] };
for (const [m, ds] of Object.entries(closed)) for (const d of ds) assert.equal(isExchangeHoliday(m, d), true, `${m} ${d} 는 쉬었다`);
for (const [m, ds] of Object.entries(open)) for (const d of ds) assert.equal(isExchangeHoliday(m, d), false, `${m} ${d} 는 열었다`);
// [3] 미국이 13시에 닫는 날 — 12/25 아침 보고서는 12/24 15:33(현지)에 만들며 "장중"이라 썼다
const us = (t) => marketPhases(new Date(t)).us.code;
assert.equal(us('2026-12-24T17:59:00Z'), 'open'); assert.equal(us('2026-12-24T20:33:00Z'), 'closed');
assert.equal(us('2026-11-27T18:30:00Z'), 'closed'); assert.equal(us('2025-07-03T17:30:00Z'), 'closed');
assert.equal(us('2026-12-23T20:33:00Z'), 'open'); assert.equal(us('2026-07-02T19:00:00Z'), 'open');
assert.equal(us('2027-12-24T15:00:00Z'), 'holiday');   // 성탄절이 토요일이라 24일에 쉰다
console.log('✅ market-holidays');
