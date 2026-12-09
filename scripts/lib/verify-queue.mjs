// 검증 큐 재시도 한도·정렬 SQL·details_json 갱신 유틸(순수 모듈)

export const VERIFY_MAX_TRIES = 3;
// 같은 날 손으로 몇 번 돌려도 시도가 쌓이지 않게 — 실패한 행은 20시간 뒤에 다시 본다
export const VERIFY_RETRY_HOURS = 20;

/** 시도로 셀 실패인가 — 응답은 왔는데 봉이 없을 때만. 가져오기 실패(null: 429·시간 초과·망)는 세지 않는다 */
export function countsAsNoOhlc(ohlc) {
  return !!ohlc && !ohlc.days;
}

function safeObj(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

// OHLC 미조회 시 시도 횟수 +1 및 시각 기록
export function noOhlcDetails(det, nowIso = new Date().toISOString()) {
  const base = safeObj(det);
  const prev = Number(base.verifyTries ?? 0);
  const tries = Number.isFinite(prev) ? prev : 0;
  return {
    ...base,
    verifyTries: tries + 1,
    verifyNoOhlcAt: nowIso,
  };
}

// 체결 검증 성공 시 기존 키 유지 + verified/verifiedAt 기록
export function verifiedDetails(det, extra = {}, nowIso = new Date().toISOString()) {
  const base = safeObj(det);
  const ext = safeObj(extra);
  return {
    ...base,
    ...ext,
    verified: true,
    verifiedAt: nowIso,
  };
}

// 손상 JSON·NULL 에서도 예외 없이 verifyTries 추출
const TRIES_EXPR = `CASE WHEN json_valid(o.details_json) THEN COALESCE(json_extract(o.details_json, '$.verifyTries'), 0) ELSE 0 END`;

export const UNVERIFIED_SQL = (limit = 0) => {
  const lim = Number(limit);
  const limitClause = Number.isFinite(lim) && lim > 0 ? `\n    LIMIT ${Math.floor(lim)}` : '';
  return `
    SELECT r.*, o.evaluated_at AS o_evaluated_at, o.outcome AS o_outcome,
           o.price_at_eval AS o_price_at_eval, o.details_json AS o_details_json
    FROM recommendation_outcomes o
    JOIN recommendations r ON r.id = o.recommendation_id
    WHERE o.low_seen IS NULL
      AND r.action = 'buy'
      AND r.entry_high IS NOT NULL
      AND (${TRIES_EXPR}) < ${VERIFY_MAX_TRIES}
      AND (CASE WHEN json_valid(o.details_json) THEN COALESCE(json_extract(o.details_json, '$.verified'), 0) ELSE 0 END) != 1
      AND ((${TRIES_EXPR}) = 0 OR (CASE WHEN json_valid(o.details_json) THEN COALESCE(json_extract(o.details_json, '$.verifyNoOhlcAt'), '') ELSE '' END)
           < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${VERIFY_RETRY_HOURS} hours'))
    ORDER BY (${TRIES_EXPR}) ASC, o.evaluated_at DESC${limitClause}`;
};
