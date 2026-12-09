import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  VERIFY_MAX_TRIES,
  noOhlcDetails,
  verifiedDetails,
  UNVERIFIED_SQL,
} from './verify-queue.mjs';

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE recommendations (
      id INTEGER PRIMARY KEY,
      action TEXT,
      entry_high REAL,
      ticker TEXT,
      generated_at TEXT
    );
    CREATE TABLE recommendation_outcomes (
      recommendation_id INTEGER,
      evaluated_at TEXT,
      outcome TEXT,
      price_at_eval REAL,
      details_json TEXT,
      low_seen REAL
    );
  `);
  return db;
}

function insertRow(db, {
  id,
  action = 'buy',
  entryHigh = 100,
  ticker = 'AAPL',
  generatedAt = '2026-10-01T00:00:00Z',
  evaluatedAt,
  outcome = 'sold',
  priceAtEval = 105,
  detailsJson = null,
  lowSeen = null,
}) {
  db.prepare(
    'INSERT INTO recommendations (id, action, entry_high, ticker, generated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, action, entryHigh, ticker, generatedAt);
  db.prepare(
    'INSERT INTO recommendation_outcomes (recommendation_id, evaluated_at, outcome, price_at_eval, details_json, low_seen) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, evaluatedAt, outcome, priceAtEval, detailsJson, lowSeen);
}

// [1] 3회 포기 행 제외 + 신규 행 최신순 반환
{
  const db = makeDb();
  const stuck = JSON.stringify({ verifyTries: VERIFY_MAX_TRIES });
  insertRow(db, { id: 1, evaluatedAt: '2026-05-01T00:00:00Z', detailsJson: stuck });
  insertRow(db, { id: 2, evaluatedAt: '2026-05-02T00:00:00Z', detailsJson: stuck });
  insertRow(db, { id: 3, evaluatedAt: '2026-05-03T00:00:00Z', detailsJson: stuck });
  insertRow(db, { id: 4, evaluatedAt: '2026-11-10T00:00:00Z', detailsJson: '{}' });
  insertRow(db, { id: 5, evaluatedAt: '2026-12-01T00:00:00Z', detailsJson: null });

  const rows = db.prepare(UNVERIFIED_SQL(80)).all();
  assert.deepEqual(rows.map((r) => r.id), [5, 4]);
  db.close();
  console.log('[1] ok — 3회 포기 행 제외 및 신규 행 최신순 반환');
}

// [2] verifyTries 1 은 tries 0 뒤로 정렬
{
  const db = makeDb();
  insertRow(db, { id: 1, evaluatedAt: '2026-12-08T00:00:00Z', detailsJson: JSON.stringify({ verifyTries: 1 }) });
  insertRow(db, { id: 2, evaluatedAt: '2026-12-01T00:00:00Z', detailsJson: '{}' });
  insertRow(db, { id: 3, evaluatedAt: '2026-12-09T00:00:00Z', detailsJson: JSON.stringify({ verifyTries: 2 }) });
  insertRow(db, { id: 4, evaluatedAt: '2026-11-01T00:00:00Z', detailsJson: null });

  const rows = db.prepare(UNVERIFIED_SQL(80)).all();
  assert.deepEqual(rows.map((r) => r.id), [2, 4, 1, 3]);
  db.close();
  console.log('[2] ok — verifyTries 0 이 1·2보다 우선');
}

// [3] 손상 JSON·NULL 은 예외 없이 tries 0 으로 포함
{
  const db = makeDb();
  insertRow(db, { id: 1, evaluatedAt: '2026-12-01T00:00:00Z', detailsJson: '{broken-json' });
  insertRow(db, { id: 2, evaluatedAt: '2026-12-02T00:00:00Z', detailsJson: null });
  insertRow(db, { id: 3, evaluatedAt: '2026-12-03T00:00:00Z', detailsJson: 'not json at all' });
  insertRow(db, { id: 4, evaluatedAt: '2026-12-04T00:00:00Z', detailsJson: JSON.stringify({ verifyTries: 1 }) });

  const rows = db.prepare(UNVERIFIED_SQL(80)).all();
  assert.deepEqual(rows.map((r) => r.id), [3, 2, 1, 4]);
  db.close();
  console.log('[3] ok — 손상 JSON·NULL 을 tries 0 으로 안전 처리');
}

// [4] noOhlcDetails 증가 동작
{
  const now = '2026-12-09T12:00:00.000Z';
  assert.deepEqual(noOhlcDetails(null, now), {
    verifyTries: 1,
    verifyNoOhlcAt: now,
  });
  assert.deepEqual(noOhlcDetails(undefined, now), {
    verifyTries: 1,
    verifyNoOhlcAt: now,
  });
  assert.deepEqual(noOhlcDetails('invalid', now), {
    verifyTries: 1,
    verifyNoOhlcAt: now,
  });
  assert.deepEqual(noOhlcDetails({ verifyTries: 2, note: 'keep' }, now), {
    verifyTries: 3,
    note: 'keep',
    verifyNoOhlcAt: now,
  });
  console.log('[4] ok — noOhlcDetails null/undefined/기존 카운트 증가');
}

// [5] verifiedDetails 기존 키 유지 및 verified/verifiedAt 기록
{
  const now = '2026-12-09T12:00:00.000Z';
  const res = verifiedDetails(
    { reason: 'target', verifyTries: 1 },
    { verifiedOutcome: 'win', pnlBasis: 'realized', entryUsed: 100, exitUsed: 110 },
    now
  );
  assert.deepEqual(res, {
    reason: 'target',
    verifyTries: 1,
    verifiedOutcome: 'win',
    pnlBasis: 'realized',
    entryUsed: 100,
    exitUsed: 110,
    verified: true,
    verifiedAt: now,
  });
  assert.deepEqual(verifiedDetails(null, { pnlBasis: 'realized' }, now), {
    pnlBasis: 'realized',
    verified: true,
    verifiedAt: now,
  });
  console.log('[5] ok — verifiedDetails 기존 키 유지 및 verified/verifiedAt 설정');
}

// [6] limit 0 은 LIMIT 절 생략
{
  const sql0 = UNVERIFIED_SQL(0);
  assert.equal(/\bLIMIT\b/i.test(sql0), false);
  assert.equal(/\bLIMIT\b/i.test(UNVERIFIED_SQL()), false);
  assert.equal(/\bLIMIT\s+5\b/i.test(UNVERIFIED_SQL(5)), true);

  const db = makeDb();
  for (let i = 1; i <= 5; i++) {
    insertRow(db, { id: i, evaluatedAt: `2026-12-0${i}T00:00:00Z` });
  }
  assert.equal(db.prepare(sql0).all().length, 5);
  assert.equal(db.prepare(UNVERIFIED_SQL(2)).all().length, 2);
  db.close();
  console.log('[6] ok — limit 0 은 LIMIT 절 없이 전체 반환');
}

// [7] REGRESSION: 오래된 80건 OHLC 없음으로 인한 큐 기아 재현 및 해소 검증
{
  const db = makeDb();
  // 오래된 80건(항상 no_ohlc)
  for (let i = 1; i <= 80; i++) {
    const evalIso = new Date(Date.UTC(2026, 4, i)).toISOString();
    insertRow(db, { id: i, ticker: 'NVIDIA', evaluatedAt: evalIso, detailsJson: null });
  }
  // 최신 5건(검증 가능)
  const verifiableIds = new Set();
  for (let j = 0; j < 5; j++) {
    const id = 81 + j;
    verifiableIds.add(id);
    const evalIso = new Date(Date.UTC(2026, 10, 10 + j)).toISOString();
    insertRow(db, { id, ticker: 'AAPL', evaluatedAt: evalIso, detailsJson: null });
  }

  // 기존 SQL(ORDER BY evaluated_at ASC LIMIT 80, tries 미기록)은 3일 내내 5건에 도달 불가
  const OLD_SQL = `
    SELECT r.*, o.evaluated_at AS o_evaluated_at, o.outcome AS o_outcome,
           o.price_at_eval AS o_price_at_eval, o.details_json AS o_details_json
    FROM recommendation_outcomes o
    JOIN recommendations r ON r.id = o.recommendation_id
    WHERE o.low_seen IS NULL
      AND r.action = 'buy'
      AND r.entry_high IS NOT NULL
    ORDER BY o.evaluated_at ASC
    LIMIT 80`;

  const oldVerified = new Set();
  for (let day = 1; day <= 3; day++) {
    const batch = db.prepare(OLD_SQL).all();
    assert.equal(batch.length, 80);
    for (const row of batch) {
      if (verifiableIds.has(row.id)) oldVerified.add(row.id);
    }
  }
  assert.equal(oldVerified.size, 0);

  // 신규 SQL + noOhlcDetails: 3일 이내(1일차) 검증 가능 5건 모두 반환, 3회 실패 행은 큐에서 제외
  const updateNoOhlc = db.prepare(
    'UPDATE recommendation_outcomes SET details_json = ? WHERE recommendation_id = ? AND evaluated_at = ?'
  );
  const updateVerified = db.prepare(
    'UPDATE recommendation_outcomes SET low_seen = 95, details_json = ? WHERE recommendation_id = ? AND evaluated_at = ?'
  );

  const newVerified = new Set();
  for (let day = 1; day <= 3; day++) {
    const batch = db.prepare(UNVERIFIED_SQL(80)).all();
    const now = `2026-12-0${day}T00:00:00.000Z`;
    for (const row of batch) {
      let det = {};
      try { det = JSON.parse(row.o_details_json ?? '{}'); } catch { /* 무시 */ }
      if (verifiableIds.has(row.id)) {
        newVerified.add(row.id);
        updateVerified.run(
          JSON.stringify(verifiedDetails(det, { verifiedOutcome: 'win' }, now)),
          row.id,
          row.o_evaluated_at
        );
      } else {
        updateNoOhlc.run(
          JSON.stringify(noOhlcDetails(det, now)),
          row.id,
          row.o_evaluated_at
        );
      }
    }
  }

  assert.equal(newVerified.size, 5);
  for (const id of verifiableIds) assert.equal(newVerified.has(id), true);
  // 3일 후 75건은 verifyTries=3 으로 제외되고 2회 시도 5건만 남음
  assert.equal(db.prepare(UNVERIFIED_SQL(80)).all().length, 5);
  db.close();
  console.log('[7] ok — REGRESSION 80건 기아 재현 및 해소 확인');
}

console.log('verify-queue: all pass');

// 12/09 최종 채점(7.4) 지적 회귀
import { countsAsNoOhlc } from './verify-queue.mjs';
{
  const db = makeDb();
  const old = new Date(Date.now() - 30 * 3600e3).toISOString();
  const recent = new Date(Date.now() - 2 * 3600e3).toISOString();
  insertRow(db, { id: 1, evaluatedAt: '2026-12-01T00:00:00Z', detailsJson: JSON.stringify({ verified: true }) });   // 이미 검증 — 다시 안 본다
  insertRow(db, { id: 2, evaluatedAt: '2026-12-02T00:00:00Z', detailsJson: JSON.stringify({ verifyTries: 1, verifyNoOhlcAt: recent }) });   // 20시간 안 — 아직
  insertRow(db, { id: 3, evaluatedAt: '2026-12-03T00:00:00Z', detailsJson: JSON.stringify({ verifyTries: 1, verifyNoOhlcAt: old }) });   // 20시간 지남 — 다시
  insertRow(db, { id: 4, evaluatedAt: '2026-12-04T00:00:00Z', detailsJson: null });
  assert.deepEqual(db.prepare(UNVERIFIED_SQL(80)).all().map((r) => r.id), [4, 3]);
  db.close();
  console.log('[8] ok — 검증된 행 제외 · 실패 행은 20시간 뒤에만(같은 날 재실행으로 시도가 안 쌓인다)');
}
{
  assert.equal(countsAsNoOhlc(null), false);   // 429·시간 초과·망 — 세지 않는다
  assert.equal(countsAsNoOhlc({ bars: [], days: 0 }), true);
  assert.equal(countsAsNoOhlc({ bars: [1], days: 1 }), false);
  console.log('[9] ok — 가져오기 실패는 시도로 안 센다');
}
console.log('verify-queue: all pass (+final)');
