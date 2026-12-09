#!/usr/bin/env node
/**
 * evaluate-recommendations.mjs — 14일 경과 추천 평가 (local SQLite)
 *
 * data/flowvium.db 의 overdue 추천들에 대해:
 *  1. Yahoo OHLC (generated_at ~ now) 가져옴
 *  2. high_seen / low_seen 계산 → entryZone 진입했는지 / target 도달 / stop 발동 판정
 *  3. SPY 같은 기간 return 으로 benchmark
 *  4. recommendation_outcomes 테이블에 결과 저장
 *
 * 사용:
 *   node scripts/evaluate-recommendations.mjs              # overdue 모두 평가
 *   node scripts/evaluate-recommendations.mjs --dry-run    # DB 쓰기 없이 보기만
 *   node scripts/evaluate-recommendations.mjs --limit=10   # 상위 10건만
 */
import { realizedPnlPct, markToMarketPnlPct } from './lib/realized-pnl.mjs';
import { judgeOutcome, barsFromChart, verifiedOutcome } from './lib/judge-outcome.mjs';
import { toYahooTicker } from './lib/ticker-normalize.mjs';
import { fetchSpySeries, spyReturnBetween, spanOf } from './lib/spy-benchmark.mjs';
import { openDb, getOverdueRecommendations, getAllRecommendationsForEval, saveOutcome, getSummary,
         getUnverifiedOutcomes, updateVerifiedOutcome, markVerifyNoOhlc } from './lib/db.mjs';
import { VERIFY_MAX_TRIES, noOhlcDetails, verifiedDetails, countsAsNoOhlc } from './lib/verify-queue.mjs';

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const ALL = args.includes('--all'); // 14d 윈도우 무시 — 조기 baseline 평가용
// 2026-08-20: 체결 미검증 outcome 재평가. saveSellRecommendations 가 OHLC 없이 'sold' 로 마감해
//   low_seen 이 비어 있는 행들이 있다(실측 976건 = 전체의 73%). getOverdueRecommendations 는
//   `o.id IS NULL` 이라 이미 닫힌 행을 못 본다 — 그래서 별도 경로로 집어온다.
const VERIFY = args.includes('--verify');
const limit = parseInt(args.find(a => a.startsWith('--limit='))?.split('=')[1] ?? '0', 10);

async function fetchYahooOHLC(rawTicker, fromIso, toIso) {
  // 2026-09-04: 손익이 안 채워진 55건 중 24건이 BRK.B 였다.
  //   BRK.B → HTTP 404 "symbol may be delisted" / BRK-B → 200. 상장폐지가 아니라 표기 차이다.
  //   우리 티커 풀에는 둘 다 들어 있어 풀 검사로는 안 걸린다 — 가져올 때 바꿔야 한다.
  const ticker = toYahooTicker(rawTicker);
  const p1 = Math.floor(new Date(fromIso).getTime() / 1000);
  const p2 = Math.floor(new Date(toIso).getTime() / 1000);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?period1=${p1}&period2=${p2}&interval=1d`;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(10000),
      headers: { 'user-agent': 'Mozilla/5.0' },
      cache: 'no-store',
    });
    // 12/09: 404(없는·바뀐 티커 — 5월 'NVIDIA' 같은 이름)는 영영 봉이 없다 → 빈 봉으로 돌려 시도로 센다. 429·5xx 는 일시 장애라 null(안 셈).
    if (res.status === 404) return { bars: [], days: 0 };
    if (!res.ok) return null;
    const d = await res.json();
    const result = d?.chart?.result?.[0];
    if (!result) return null;
    // 2026-10-25: 날짜별 봉(시가 포함)으로 — 판정이 추천 시각 뒤의 장만, 체결 가능한 가격만 쓰게(lib/judge-outcome).
    //   종전엔 고가·저가·종가를 따로 걸러 결측일에 날짜가 어긋날 수 있었다.
    const bars = barsFromChart(result);
    return { bars, days: bars.length };
  } catch {
    return null;
  }
}

// judgeOutcome 은 lib/judge-outcome.mjs 로 옮겼다(2026-10-25 — 손절 ×1.02·목표 ×0.98 여유 판정, 추천 전 가격, 진입 하단 손익을 바로잡음).

/**
 * 체결 미검증 outcome 재평가.
 *
 * 왜 필요한가(2026-08-20 실측): 매도추천이 나오면 db.mjs 가 그 종목의 열린 매수추천을 'sold' 로
 * 마감하는데 OHLC 를 안 본다. 그래서 진입가에 실제로 체결됐는지 모른 채 손익이 기록됐고,
 * 게다가 매도엔진의 단일 pnlPct 가 진입가가 다른 여러 건에 그대로 복사됐다
 * (NVDA -0.3% → 진입가 32종 77건. 그런 그룹 84개).
 *
 * 여기서는 같은 judgeOutcome 으로 체결을 판정하고 건별 진입가로 손익을 다시 쓴다.
 * 체결이 없었으면 'not_entered' 로 재분류한다 — 안 산 걸 샀다고 기록하지 않는다.
 */
async function verifyUnverified(limit) {
  const rows = getUnverifiedOutcomes(limit);
  console.log(`체결 미검증 outcome ${rows.length}건 재평가\n`);
  const stat = { verified: 0, reclassified: 0, no_ohlc: 0, skipped: 0 };
  // 2026-12-09: OHLC 없는 행을 그냥 넘기면 오래된 순 LIMIT 80 의 앞자리를 영영 차지했다(5월 이름 티커·하루 안에 판 건 74행)
  //   — 11/07 뒤 검증 0건, 418행 굶음. 시도 수를 남기고 3번이면 큐에서 빠진다(lib/verify-queue · verify-queue.test [7]).
  let gaveUp = 0;
  for (const rec of rows) {
    if (rec.action === 'watch') { stat.skipped++; continue; }
    const ohlc = await fetchYahooOHLC(rec.ticker, rec.generated_at, rec.o_evaluated_at);
    let det0 = {}; try { det0 = JSON.parse(rec.o_details_json ?? '{}'); } catch { /* 손상된 details 는 빈 것으로 */ }
    if (!ohlc || !ohlc.days) {
      if (countsAsNoOhlc(ohlc) && !DRY) {   // 가져오기 실패는 시도로 안 센다 — 장애 3번에 멀쩡한 행이 빠지지 않게
        const next = noOhlcDetails(det0, new Date().toISOString());
        markVerifyNoOhlc({ recommendationId: rec.id, evaluatedAt: rec.o_evaluated_at, details: next });
        if (next.verifyTries >= VERIFY_MAX_TRIES) gaveUp++;
      }
      stat.no_ohlc++; continue;
    }
    const judge = judgeOutcome(rec, ohlc?.bars ?? []);
    // 2026-10-25: 진입가·청산가는 판정이 본 체결 가능 가격(judge.entryPrice·judge.exitPrice) — 진입 하단·손절가로 꾸미지 않는다.
    const entry = judge.entryPrice ?? rec.entry_low ?? rec.price_at_gen;
    let det = {}; try { det = JSON.parse(rec.o_details_json ?? '{}'); } catch { /* 손상된 details 는 무시 */ }
    // 체결됐다면 매도추천이 마감한 그대로 'sold' 로 두되, 손익은 이 건의 진입가 × 실제 청산가로.
    // 체결이 없었으면 judge 의 판정(not_entered 등)을 따른다.
    // 2026-09-03: 종전엔 매도엔진이 'sold' 로 찍어 두면 **손절 판정이 나와도 'sold' 를 유지**했다.
    //   실측 109건이 그렇게 묻혔고, 그 결과 손절률이 9.8% 로 보였다 — 실제로는 23.4% 다.
    //   손익 자체는 맞게 기록돼 있었으므로(평균 -1.51%) 수익률이 부풀려진 건 아니지만,
    //   **위험도가 실제의 절반 이하로 보였다.** 열 번에 한 번 손절하는 시스템과
    //   네 번에 한 번 손절하는 시스템은 독자에게 전혀 다른 물건이다.
    //   보유 중에 손절선을 깼으면 그건 손절이다. 그 뒤에 매도추천이 나왔다는 사실이 그걸 지우지 못한다.
    // 2026-10-26: 추천 뒤 장이 없었으면(judge 'unknown') 체결로 보지 않는다 — lib/judge-outcome verifiedOutcome · judge-outcome.test [12].
    const outcome = verifiedOutcome(judge, rec.o_outcome);
    const exit = det.exitPrice ?? rec.o_price_at_eval ?? judge.lastClose;
    const pnl = realizedPnlPct({ outcome, entry, stop: judge.exitPrice ?? rec.stop_loss, target: judge.exitPrice ?? rec.target, lastClose: judge.lastClose, exit });
    if (!DRY) updateVerifiedOutcome({
      recommendationId: rec.id, evaluatedAt: rec.o_evaluated_at,
      outcome, pnlPct: pnl,
      lowSeen: judge.lowSeen ?? null, highSeen: judge.highSeen ?? null, ohlcDays: ohlc.days ?? 0,
      details: JSON.stringify(verifiedDetails(det, { verifiedOutcome: judge.outcome, pnlBasis: 'realized', entryUsed: entry, exitUsed: exit }, new Date().toISOString())),
    });
    if (outcome !== rec.o_outcome) stat.reclassified++;
    stat.verified++;
    if (stat.verified % 100 === 0) console.log(`  ...${stat.verified}건 검증`);
  }
  console.log(`\n=== 검증 결과 ===`);
  console.log(`  검증 완료 ${stat.verified} · 재분류 ${stat.reclassified} · OHLC 없음 ${stat.no_ohlc} · watch skip ${stat.skipped}`);
  console.log(`  검증 포기(${VERIFY_MAX_TRIES}회 OHLC 없음) 이번에 ${gaveUp}건`);
  return stat;
}

async function main() {
  if (VERIFY) { await verifyUnverified(limit); return; }
  openDb();
  const before = getSummary();
  console.log(`\n=== evaluate-recommendations ${DRY ? '— DRY RUN' : ''} ===\n`);
  console.log(`현재 DB: ${before.recs} 추천 / ${before.overdue} overdue / ${before.outcomes} outcomes\n`);

  let queue = ALL ? getAllRecommendationsForEval() : getOverdueRecommendations();
  if (limit > 0) queue = queue.slice(0, limit);
  if (queue.length === 0) {
    console.log(`💡 ${ALL ? '미평가 추천' : 'overdue 추천'} 0건 — 평가 대상 없음`);
    return;
  }
  if (ALL) console.log(`📡 --all 모드: 14d 윈도우 무시 (${queue.length}건 조기 baseline 평가)\n`);

  // SPY 벤치마크 — 시계열은 한 번만 받고, 수익률은 **추천 건별 보유구간으로** 낸다.
  //   (2026-09-12) 종전에는 배치에서 가장 오래된 추천 기준 한 값을 전 행에 찍었다.
  //   그래서 4.4일 보유한 추천이 126일치 SPY 와 비교됐고(2026-09-08 배치 실측 189행),
  //   alpha = pnl - spy 의 오른쪽이 구간 길이에 좌우됐다. 구간이 다르면 그 차이는 알파가 아니다.
  const nowIso = new Date().toISOString();
  const span = spanOf([...queue.map(r => ({ t: r.generated_at })), { t: nowIso }], 't');
  const spySeries = await fetchSpySeries(span.minMs, span.maxMs).catch((e) => {
    console.log(`⚠️ SPY 시계열 실패 (${e.message}) — 이번 회차 벤치마크는 비워 둔다`);
    return [];
  });
  const spyFor = (genAt) => spyReturnBetween(spySeries, Date.parse(genAt), Date.parse(nowIso));

  // 2026-09-18: 벤치마크를 **그 종목이 속한 시장**에 맞춘다.
  //   종전에는 한국 종목도 SPY 와 비교했다. 9월처럼 미국이 오르고 한국이 빠진 달에는
  //   한국 추천이 실제보다 훨씬 나쁘게 보인다 — 실측: 9월 한국 평균 -3.94% 를
  //   SPY 기준 -4.55%p 로 읽었지만 코스피(-2.2%) 기준으로는 -1.7%p 다. 3배 가까이 과장됐다.
  //   기존 spy_return 은 그대로 채운다(과거 분석과 대조하려면 같은 값이 있어야 한다).
  const kospiSeries = await fetchSpySeries(span.minMs, span.maxMs, { symbol: '^KS11' }).catch((e) => {
    console.log(`⚠️ 코스피 시계열 실패 (${e.message}) — 한국 종목 벤치마크는 비워 둔다`);
    return [];
  });
  const isKR = (t) => /\.(KS|KQ)$/i.test(String(t ?? ''));
  const benchFor = (ticker, genAt) => {
    const series = isKR(ticker) ? kospiSeries : spySeries;
    if (!series.length) return { symbol: null, value: null };
    return {
      symbol: isKR(ticker) ? '^KS11' : 'SPY',
      value: spyReturnBetween(series, Date.parse(genAt), Date.parse(nowIso)),
    };
  };
  console.log(`SPY ${spySeries.length}일 · 코스피 ${kospiSeries.length}일 — 벤치마크는 시장별·추천 건별 보유구간으로 계산\n`);

  let counts = { hit_target: 0, stop_loss: 0, not_entered: 0, still_holding: 0, unknown: 0, skipped_watch: 0 };
  const neClasses = { NE_WINNER_MISSED: 0, NE_UP_DRIFT: 0, NE_NO_FILL: 0 };  // 2026-06-14 NE 세분
  for (const rec of queue) {
    // watch 추천은 "대기" 의미 — outcome 평가에서 제외 (not_entered 통계 오염 방지)
    if (rec.action === 'watch') { counts.skipped_watch++; continue; }
    const ohlc = await fetchYahooOHLC(rec.ticker, rec.generated_at, nowIso);
    const judge = judgeOutcome(rec, ohlc?.bars ?? []);
    counts[judge.outcome]++;
    if (judge.neClass && neClasses[judge.neClass] != null) neClasses[judge.neClass]++;

    const entry = judge.entryPrice ?? rec.entry_low ?? rec.price_at_gen;   // 2026-10-25: 체결 가능 가격(lib/judge-outcome)
    // 2026-08-20: 라벨과 일치하는 실현손익으로 바꾼다. 종전에는 라벨과 무관하게 마지막 종가로만 재서
    //   손절 발동 후 회복한 건이 수익으로 기록됐다(38일 표본 stop_loss 41건 중 17건).
    //   mtm(현재가 기준)은 details 에 함께 남겨 과거 데이터와 대조할 수 있게 한다.
    const pnl = realizedPnlPct({ outcome: judge.outcome, entry, stop: judge.exitPrice ?? rec.stop_loss, target: judge.exitPrice ?? rec.target, lastClose: judge.lastClose });
    const mtm = markToMarketPnlPct({ entry, lastClose: judge.lastClose });

    console.log(`${rec.ticker.padEnd(12)} ${rec.generated_at.slice(0,10)}  ${judge.outcome.padEnd(15)} ${pnl !== null ? `${pnl>0?'+':''}${pnl}%` : '  -  '} (mtm ${mtm !== null ? `${mtm>0?'+':''}${mtm}%` : '-'})  ${judge.detail}`);

    if (!DRY) {
      saveOutcome({
        recommendation_id: rec.id,
        evaluated_at: nowIso,
        price_at_eval: judge.lastClose ?? null,
        outcome: judge.outcome,
        pnl_pct: pnl,
        ohlc_days: ohlc?.days ?? 0,
        high_seen: judge.highSeen ?? null,
        low_seen: judge.lowSeen ?? null,
        spy_return: spyFor(rec.generated_at),
        bench_symbol: benchFor(rec.ticker, rec.generated_at).symbol,
        bench_return: benchFor(rec.ticker, rec.generated_at).value,
        details: { ...judge, pnlBasis: 'realized', mtmPnlPct: mtm },
      });
    }
  }

  console.log(`\n=== 합계 (${queue.length}) ===`);
  console.log(`  ✅ hit_target:     ${counts.hit_target}`);
  console.log(`  ❌ stop_loss:      ${counts.stop_loss}`);
  console.log(`  ⏸  not_entered:    ${counts.not_entered}  [WINNER_MISSED ${neClasses.NE_WINNER_MISSED} (entry 과보수→손실) · UP_DRIFT ${neClasses.NE_UP_DRIFT} · NO_FILL ${neClasses.NE_NO_FILL}]`);
  if (neClasses.NE_WINNER_MISSED >= 3) console.log(`     ⚠️ WINNER_MISSED ${neClasses.NE_WINNER_MISSED}건 — entry zone 너무 보수적(시장가 아래)로 winner 놓침. entry calibration 완화 검토 (buy 룰은 정확).`);
  console.log(`  📊 still_holding:  ${counts.still_holding}`);
  console.log(`  ?  unknown:        ${counts.unknown}`);
  if (counts.skipped_watch) console.log(`  👁  watch(skip):    ${counts.skipped_watch}`);
  if (!DRY) {
    const after = getSummary();
    console.log(`\nDB 갱신: outcomes ${before.outcomes} → ${after.outcomes}`);
  }

  // 만성 NE 자동감지: 5회+ 연속 not_entered ticker 경고
  const db = openDb();
  const chronicNe = db.prepare(`
    SELECT r.ticker, COUNT(*) AS ne_count
    FROM recommendation_outcomes o
    JOIN recommendations r ON r.id = o.recommendation_id
    WHERE o.outcome = 'not_entered' AND r.action = 'buy'
    GROUP BY r.ticker
    HAVING ne_count >= 5
    ORDER BY ne_count DESC
  `).all();
  if (chronicNe.length) {
    console.log('\n🚨 만성 미진입 경고 (buy 5회+ NE):');
    for (const { ticker, ne_count } of chronicNe) {
      console.log(`  ${ticker}: ${ne_count}회 not_entered — entry-calibration strict clamp 또는 ban-list 검토 권장`);
    }
  }
}

main().catch(e => { console.error('FATAL:', e); process.exit(1); });
