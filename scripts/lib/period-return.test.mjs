// period-return — '1주/4주/13주' 수익률을 달력 날짜로 잰다 (2026-12-01).
// 사건: 추수감사절 주간에 5봉 전이 11/20(10일 전 저점)이라 EWY '1주' +17.4%.
//       Nasdaq 일봉에 11/27 봉이 늦게 들어와 11/28~12/1 정오 리포트가 11/25 종가로 '1주 -5.5%'.
import assert from 'node:assert/strict';
import { calendarReturn, lastBarDate, staleTickers, parseNasdaqClose, appendClose, detectLastBarDistribution, isMissingBarArtifact, distributionFactorsFromEvents, applyDistributions, yahooTail, returnConflicts } from '../../src/lib/period-return.mjs';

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
// ── 배당락(ex-distribution) 보정 (2026-12-16) ───────────────────────────────
const ewyExDates = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-14', '2026-12-15'];
const ewyExCloses = [144.15, 146.53, 150.86, 142.93, 142.39, 139.47, 119.32];
const ewyExSeries = { closes: ewyExCloses, dates: ewyExDates };
const ewyExTime = Math.floor(Date.parse('2026-12-15T21:00:00Z') / 1000); // 2026-12-15 16:00 America/New_York = 1797368400
const ewyExMeta = {
  regularMarketPrice: 119.32,
  regularMarketChangePercent: -3.297,
  regularMarketTime: ewyExTime,
  exchangeTimezoneName: 'America/New_York',
};

t('EWY 2026-12-15 배당락: 원시 1주 -18.57% → 보정 후 -7.96%', () => {
  // 보정 전 원시 수익률 문서화
  assert.equal(calendarReturn(ewyExCloses, ewyExDates, 7), -18.57);

  const det = detectLastBarDistribution(ewyExSeries, ewyExMeta);
  assert.ok(det);
  assert.equal(det.date, '2026-12-15');
  assert.ok(Math.abs(det.factor - 0.884693) < 1e-4, `expected ~0.884693, got ${det.factor}`);

  const adj = applyDistributions(ewyExSeries, [det]);
  assert.deepEqual(adj.dates, ewyExDates);
  assert.equal(adj.closes[adj.closes.length - 1], 119.32);
  assert.equal(calendarReturn(adj.closes, adj.dates, 7), -7.96);
});

t('detectLastBarDistribution: meta 시각이 마지막 봉보다 하루 뒤면 null', () => {
  const nextDayMeta = { ...ewyExMeta, regularMarketTime: ewyExTime + 86400 };
  assert.equal(detectLastBarDistribution(ewyExSeries, nextDayMeta), null);
});

t('detectLastBarDistribution: 가격 불일치(>0.5%)면 null', () => {
  const mismatchMeta = { ...ewyExMeta, regularMarketPrice: 120.52 };
  assert.equal(detectLastBarDistribution(ewyExSeries, mismatchMeta), null);
});

t('detectLastBarDistribution: 평범한 날(12/14, chg -2.05%)은 null', () => {
  const normalSeries = { closes: ewyExCloses.slice(0, 6), dates: ewyExDates.slice(0, 6) };
  const normalMeta = {
    regularMarketPrice: 139.47,
    regularMarketChangePercent: -2.05,
    regularMarketTime: ewyExTime - 86400,
  };
  assert.equal(detectLastBarDistribution(normalSeries, normalMeta), null);
});

t('detectLastBarDistribution: 상승 갭(factor > 1)은 null', () => {
  const upSeries = { closes: [100, 110], dates: ['2026-12-14', '2026-12-15'] };
  const upMeta = { regularMarketPrice: 110, regularMarketChangePercent: 1.0, regularMarketTime: ewyExTime };
  assert.equal(detectLastBarDistribution(upSeries, upMeta), null);
});

t('detectLastBarDistribution: 액면분할급(factor < 0.5)은 null', () => {
  const splitSeries = { closes: [100, 40], dates: ['2026-12-14', '2026-12-15'] };
  const splitMeta = { regularMarketPrice: 40, regularMarketChangePercent: 0, regularMarketTime: ewyExTime };
  assert.equal(detectLastBarDistribution(splitSeries, splitMeta), null);
});

t('distributionFactorsFromEvents: EWY 2025-12-16 배당 계산 및 범위 밖 무시', () => {
  const toySeries = {
    dates: ['2025-12-12', '2025-12-15', '2025-12-16', '2025-12-17'],
    closes: [101.0, 100.0, 98.5, 99.0],
  };
  const factors = distributionFactorsFromEvents(toySeries, [
    { date: '2025-12-11', amount: 1.0 },   // 첫 봉 이전 → 무시
    { date: '2025-12-12', amount: 1.0 },   // 첫 봉과 같은 날 → 무시
    { date: '2025-12-16', amount: 2.037 }, // 1 - 2.037/100 = 0.97963
    { date: '2025-12-17', amount: 60.0 },  // factor < 0.5 → 무시
    { date: '2025-12-18', amount: 1.5 },   // 마지막 봉 이후 → 무시
  ]);
  assert.deepEqual(factors, [{ date: '2025-12-16', factor: 0.97963 }]);
});

t('applyDistributions: 누적 적용·원본 불변·날짜 중복 시 첫 항목 우선', () => {
  const orig = {
    dates: ['2026-12-01', '2026-12-05', '2026-12-10'],
    closes: [100, 100, 100],
  };
  const out = applyDistributions(orig, [
    { date: '2026-12-05', factor: 0.9 },
    { date: '2026-12-10', factor: 0.8 },
    { date: '2026-12-05', factor: 0.5 }, // 중복 → 무시
    { date: 'invalid', factor: 0.9 },    // 잘못된 날짜 → 무시
    { date: '2026-12-08', factor: 1.2 }, // 잘못된 계수 → 무시
  ]);

  assert.notEqual(out, orig);
  assert.notEqual(out.closes, orig.closes);
  assert.notEqual(out.dates, orig.dates);
  assert.deepEqual(orig.closes, [100, 100, 100]);
  assert.deepEqual(orig.dates, ['2026-12-01', '2026-12-05', '2026-12-10']);

  assert.ok(Math.abs(out.closes[0] - 72) < 1e-9, `expected 72, got ${out.closes[0]}`);
  assert.ok(Math.abs(out.closes[1] - 80) < 1e-9, `expected 80, got ${out.closes[1]}`);
  assert.equal(out.closes[2], 100);
  assert.deepEqual(out.dates, orig.dates);
});
t('detectLastBarDistribution: 3:2 분할급(factor 0.667)도 분배로 보지 않는다', () => {
  const s = { closes: [150, 100], dates: ['2026-12-14', '2026-12-15'] };
  assert.equal(detectLastBarDistribution(s, { regularMarketPrice: 100, regularMarketChangePercent: 0, regularMarketTime: ewyExTime }), null);
});
t('detectLastBarDistribution: 평일 봉이 하나 빠지면(12/21 → 12/23) null, 금 → 월은 그대로 본다', () => {
  const at = (d) => Date.parse(`${d}T21:00:00Z`) / 1000;
  // 2026-12-23 실측 EWY: 12/21 127.41 · (12/22 봉 없음, 124.61) · 12/23 127.34, 등락률 2.191%
  assert.equal(detectLastBarDistribution({ closes: [127.41, 127.34], dates: ['2026-12-21', '2026-12-23'] }, { regularMarketPrice: 127.34, regularMarketChangePercent: 2.191, regularMarketTime: at('2026-12-23') }), null);
  assert.equal(detectLastBarDistribution({ closes: [100, 97], dates: ['2026-12-18', '2026-12-21'] }, { regularMarketPrice: 97, regularMarketChangePercent: 0, regularMarketTime: at('2026-12-21') })?.factor, 0.97);
});
t('isMissingBarArtifact: 빠진 날의 등락과 같은 배율만 가짜(12/23 QQQ), 진짜 분배(12/21 UUP)는 남긴다', () => {
  const q = { dates: ['2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23'], closes: [677.9, 677.99, 669.19, 677.26] };
  assert.equal(isMissingBarArtifact(q, { date: '2026-12-23', factor: 0.987019 }), true);
  const u = { dates: ['2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22'], closes: [30.34, 30.49, 29.69, 29.68] };
  assert.equal(isMissingBarArtifact(u, { date: '2026-12-21', factor: 0.976609 }), false);
  assert.equal(isMissingBarArtifact(u, { date: '2026-12-30', factor: 0.97 }), false);
});
t('detectLastBarDistribution: 앞 봉이 4일 넘게 떨어져 있으면(빠진 봉) null', () => {
  const s = { closes: [142.39, 119.32], dates: ['2026-12-08', '2026-12-15'] };
  assert.equal(detectLastBarDistribution(s, ewyExMeta), null);
});
t('yahooTail: 12/16 실측 — 마지막 칸(12/15) 종가가 null 이면 meta 가격, 바로 앞 칸과 짝', () => {
  const ts = [Date.parse('2026-12-11T14:30:00Z') / 1000, Date.parse('2026-12-14T14:30:00Z') / 1000, Date.parse('2026-12-15T14:30:00Z') / 1000];
  assert.deepEqual(yahooTail(ts, [142.39, 139.47, null], ewyExMeta), { closes: [139.47, 119.32], dates: ['2026-12-14', '2026-12-15'] });
  assert.deepEqual(detectLastBarDistribution(yahooTail(ts, [142.39, 139.47, null], ewyExMeta), ewyExMeta)?.date, '2026-12-15');
});
t('yahooTail: 앞 칸 종가가 비면 undefined(빈 날을 건너뛰지 않는다)', () => {
  const ts = [Date.parse('2026-12-14T14:30:00Z') / 1000, Date.parse('2026-12-15T14:30:00Z') / 1000, Date.parse('2026-12-16T14:30:00Z') / 1000];
  const m16 = { ...ewyExMeta, regularMarketTime: Date.parse('2026-12-16T15:00:00Z') / 1000, regularMarketPrice: 118, regularMarketChangePercent: -1.1 };
  assert.equal(yahooTail(ts, [139.47, null, 118], m16), undefined);
});
t('yahooTail: 마지막 칸 날짜가 meta 날짜와 다르면 undefined', () => {
  const ts = [Date.parse('2026-12-11T14:30:00Z') / 1000, Date.parse('2026-12-14T14:30:00Z') / 1000];
  assert.equal(yahooTail(ts, [142.39, 139.47], ewyExMeta), undefined);
});
// 2026-12-24: 수익률은 다른 출처의 종가로도 잰다. 크게 다르면 그 종목은 싣지 않는다.
{
  const D = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23'];
  const C = [100, 101, 102, 103, 104, 110, 107, 109];
  const full = { closes: C, dates: D };
  const drop = (s, d) => ({ closes: s.closes.filter((_, i) => s.dates[i] !== d), dates: s.dates.filter((x) => x !== d) });
  t('returnConflicts: 같은 종가면 빈 배열, 견줄 자료가 없으면 null(확인 못 함)', () => {
    assert.deepEqual(returnConflicts(full, full, [7]), []);
    assert.equal(returnConflicts(full, null, [7]), null);
    assert.equal(returnConflicts(full, { closes: [1, 2], dates: ['2026-01-02', '2026-01-05'] }, [7]), null);
  });
  t('returnConflicts: 기준일 종가가 틀리거나 기준일 봉이 빠져 다른 날로 재면 잡는다', () => {
    const wrong = { closes: C.map((c, i) => (i === 2 ? 98 : c)), dates: D };
    assert.deepEqual(returnConflicts(wrong, full, [7]).map((x) => x.days), [7]);
    assert.deepEqual(returnConflicts(drop(full, '2026-12-16'), full, [7]).map((x) => x.days), [7]);
  });
  t('returnConflicts: 마지막 종가가 틀려도 잡는다', () => {
    assert.equal(returnConflicts({ closes: [...C.slice(0, -1), 104], dates: D }, full, [7]).length, 1);
  });
  t('returnConflicts: 한쪽이 하루 늦으면 둘 다 있는 마지막 날까지만 견준다', () => {
    assert.deepEqual(returnConflicts(full, drop(full, '2026-12-23'), [7]), []);
  });
  t('returnConflicts: 작은 차이(0.5%p 이내)는 넘긴다', () => {
    assert.deepEqual(returnConflicts({ closes: C.map((c, i) => (i === 7 ? c * 1.002 : c)), dates: D }, full, [7]), []);
  });
}
console.log('period-return: all pass');
