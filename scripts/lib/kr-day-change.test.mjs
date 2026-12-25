// 12/24: 우리 사이트 SK하이닉스 -1.01%, 네이버·다음 -0.17%. 일별 시세의 전날 값은 밤 8시까지 거래를 합친 가격이라 등락의 기준이 아니다.
//   기준은 거래소가 정한 전날 종가 = 지금 가격 - 전일 대비.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { krDayChange } from '../../src/lib/kr-day-change.mjs';
assert.deepEqual(krDayChange({ closePrice: '1,175,000', compareToPreviousClosePrice: '-2,000', fluctuationsRatio: '-0.17' }), { price: 1175000, prevClose: 1177000, change: -2000, changePct: -0.17 });
assert.deepEqual(krDayChange({ closePrice: '183,900', compareToPreviousClosePrice: '3,100', fluctuationsRatio: '1.71' }), { price: 183900, prevClose: 180800, change: 3100, changePct: 1.71 });
assert.deepEqual(krDayChange({ closePrice: '212,000', compareToPreviousClosePrice: '0', fluctuationsRatio: '0.00' }), { price: 212000, prevClose: 212000, change: 0, changePct: 0 });
assert.equal(krDayChange({ closePrice: '1,000', compareToPreviousClosePrice: '-50', fluctuationsRatio: '5.00' }), null);   // 두 값이 서로 안 맞으면 모르는 것
assert.equal(krDayChange({ closePrice: '', fluctuationsRatio: '1' }), null); assert.equal(krDayChange(undefined), null);
const r = readFileSync(new URL('../../src/app/api/stock-price/[ticker]/route.ts', import.meta.url), 'utf8');
assert.ok(!/last\.close - prev\.close/.test(r), '일별 시세 두 줄로 등락을 셈하지 않는다'); assert.match(r, /krDayChange\(/);
console.log('kr-day-change.test: OK');
