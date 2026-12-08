// period-return — '1주/4주/13주' 수익률을 달력 날짜로 잰다 (2026-12-01).
// 사건: 추수감사절 주간에 5봉 전이 11/20(10일 전 저점)이라 EWY '1주' +17.4%.
//       Nasdaq 일봉에 11/27 봉이 늦게 들어와 11/28~12/1 정오 리포트가 11/25 종가로 '1주 -5.5%'.
import assert from 'node:assert/strict';
import { calendarReturn, lastBarDate, staleTickers, parseNasdaqClose, appendClose } from '../../src/lib/period-return.mjs';

// EWY 실측 종가(Nasdaq historical, 2026-12-01 조회)
const dates = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-27', '2026-11-30'];
const closes = [136.55, 135.32, 136.73, 134.59, 123.26, 135.72, 130.70, 129.19, 135.86, 144.75];
let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`[${n}] ok — ${name}`); };

t('휴일 주간: 1주 = 7일 전 이하 마지막 봉(11/23) 기준 — 11/20 저점이 아니다', () => {
  assert.equal(calendarReturn(closes, dates, 7), 6.65);
});
t('평범한 주: 11/25 기준 7일 전 이하 = 11/18 → 5봉 계산과 같다', () => {
  assert.equal(calendarReturn(closes.slice(0, 8), dates.slice(0, 8), 7), -5.51);
});
t('기준 봉이 없으면 null (지어내지 않는다)', () => {
  assert.equal(calendarReturn(closes, dates, 28), null);
});
t('날짜가 없거나 길이가 다르면 null', () => {
  assert.equal(calendarReturn(closes, [], 7), null);
  assert.equal(calendarReturn(closes, dates.slice(1), 7), null);
});
t('lastBarDate 는 마지막 봉 날짜', () => {
  assert.equal(lastBarDate(dates), '2026-11-30');
  assert.equal(lastBarDate([]), null);
});
t('staleTickers: 가장 최근 봉보다 늦은 종목만', () => {
  const r = staleTickers({ EWY: ['2026-11-25'], SPY: ['2026-11-30'], GLD: ['2026-11-30'], X: [] });
  assert.deepEqual(r, { asOf: '2026-11-30', stale: { EWY: '2026-11-25' } });
});


t('parseNasdaqClose: EWY 실측 secondaryData 정상 파싱', () => {
  const info = {
    data: {
      primaryData: {
        lastSalePrice: '$144.90',
        lastTradeTimestamp: 'Dec 7, 2026 7:32 PM ET',
      },
      secondaryData: {
        lastSalePrice: '$144.18',
        netChange: '-3.90',
        lastTradeTimestamp: 'Closed at Dec 7, 2026 4:00 PM ET',
      },
    },
  };
  assert.deepEqual(parseNasdaqClose(info), { date: '2026-12-07', close: 144.18 });
});

t('parseNasdaqClose: primaryData 의 시간외 시각은 무시', () => {
  assert.equal(
    parseNasdaqClose({
      data: {
        primaryData: {
          lastSalePrice: '$145.50',
          lastTradeTimestamp: 'Dec 7, 2026 7:32 PM ET',
        },
        secondaryData: null,
      },
    }),
    null,
  );
});

t('parseNasdaqClose: 정규장 중("Closed at" 없음 또는 secondaryData 누락) → null', () => {
  assert.equal(
    parseNasdaqClose({
      data: {
        secondaryData: {
          lastSalePrice: '$144.18',
          lastTradeTimestamp: 'Dec 7, 2026 2:15 PM ET',
        },
      },
    }),
    null,
  );
  assert.equal(parseNasdaqClose({ data: {} }), null);
  assert.equal(parseNasdaqClose(null), null);
});

t('parseNasdaqClose: 쉼표 포함 가격 "$1,234.50" 파싱', () => {
  const info = {
    data: {
      secondaryData: {
        lastSalePrice: '$1,234.50',
        lastTradeTimestamp: 'Closed at Dec 7, 2026 4:00 PM ET',
      },
    },
  };
  assert.deepEqual(parseNasdaqClose(info), { date: '2026-12-07', close: 1234.5 });
});

t('parseNasdaqClose: 비정상 가격(NaN/0/음수/빈값) → null', () => {
  for (const lastSalePrice of ['N/A', '$0.00', '$-3.90', '', null, '$12abc']) {
    assert.equal(
      parseNasdaqClose({
        data: {
          secondaryData: {
            lastSalePrice,
            lastTradeTimestamp: 'Closed at Dec 7, 2026 4:00 PM ET',
          },
        },
      }),
      null,
    );
  }
});

t('appendClose: 최신 날짜만 덧붙이고 입력을 변경하지 않는다', () => {
  const base = {
    dates: ['2026-12-03', '2026-12-04'],
    closes: [147.10, 148.08],
  };
  const next = appendClose(base, { date: '2026-12-07', close: 144.18 });
  assert.notEqual(next, base);
  assert.notEqual(next.dates, base.dates);
  assert.notEqual(next.closes, base.closes);
  assert.deepEqual(base, { dates: ['2026-12-03', '2026-12-04'], closes: [147.10, 148.08] });
  assert.deepEqual(next, {
    dates: ['2026-12-03', '2026-12-04', '2026-12-07'],
    closes: [147.10, 148.08, 144.18],
  });
});

t('appendClose: 같거나 과거 날짜는 입력 그대로 반환', () => {
  const base = {
    dates: ['2026-12-03', '2026-12-04'],
    closes: [147.10, 148.08],
  };
  assert.equal(appendClose(base, { date: '2026-12-04', close: 148.08 }), base);
  assert.equal(appendClose(base, { date: '2026-12-03', close: 147.10 }), base);
  assert.deepEqual(base, { dates: ['2026-12-03', '2026-12-04'], closes: [147.10, 148.08] });
});

t('calendarReturn: EWY 12/04 마감 시계열에 12/07 종가를 붙이면 1주 기준 구간이 이동한다', () => {
  const ewy1204 = {
    dates: ['2026-11-25', '2026-11-27', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'],
    closes: [129.19, 135.86, 144.75, 145.00, 146.20, 147.10, 148.08],
  };
  // 12/04 기준 7일 전 이하 마지막 봉은 11/27(135.86) → (148.08 - 135.86) / 135.86 = +8.99%
  assert.equal(calendarReturn(ewy1204.closes, ewy1204.dates, 7), 8.99);

  const ewy1207 = appendClose(ewy1204, { date: '2026-12-07', close: 144.18 });
  // 12/07 기준 7일 전 이하 마지막 봉은 11/30(144.75) → (144.18 - 144.75) / 144.75 = -0.39%
  assert.equal(calendarReturn(ewy1207.closes, ewy1207.dates, 7), -0.39);
});
t('parseNasdaqClose: 시간외 끝난 뒤 primaryData 의 정규장 종가(4:00 PM ET)는 쓴다', () => {
  assert.deepEqual(parseNasdaqClose({ data: { secondaryData: null, primaryData: { lastSalePrice: '$144.18', lastTradeTimestamp: 'Closed at Dec 7, 2026 4:00 PM ET' } } }), { date: '2026-12-07', close: 144.18 });
});
t('parseNasdaqClose: primaryData 의 시간외 마감(8:00 PM ET)은 종가로 안 쓴다', () => {
  assert.equal(parseNasdaqClose({ data: { secondaryData: null, primaryData: { lastSalePrice: '$146.11', lastTradeTimestamp: 'Closed at Dec 7, 2026 8:00 PM ET' } } }), null);
});
console.log('period-return: all pass');
