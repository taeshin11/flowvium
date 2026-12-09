/**
 * scripts/lib/db.mjs — 로컬 SQLite 헬퍼.
 *
 * data/flowvium.db (git ignore) 에 다음을 저장:
 *   reports               — 전체 보고서 JSON
 *   endpoint_snapshots    — 보고서 작성 시점의 18+ 엔드포인트 응답
 *   recommendations       — portfolio entry 별 정형 데이터
 *   recommendation_outcomes — 14일 후 평가 결과
 *
 * 모든 mjs 스크립트가 이 라이브러리로 공통 인터페이스 사용.
 * Vercel build 에는 들어가지 않음 (devDependency + scripts/ 외부 import 없음).
 */
import { implausibleReason } from './realized-pnl.mjs';
import Database from 'better-sqlite3';
import { mkdirSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { insiderDirection } from './insider-direction.mjs';
import { isTicker } from './ticker.mjs';
import { REALIZED, sqlIn } from './outcome-classes.mjs';
import { UNVERIFIED_SQL } from './verify-queue.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../..');
export const DATA_DIR = resolve(ROOT, 'data');
export const DB_PATH = resolve(DATA_DIR, 'flowvium.db');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS reports (
  id            TEXT PRIMARY KEY,        -- 'YYYY-MM-DD:session:locale'
  generated_at  TEXT NOT NULL,
  kst_date      TEXT NOT NULL,
  session       TEXT NOT NULL,            -- morning/afternoon/evening
  locale        TEXT NOT NULL,
  source        TEXT NOT NULL,            -- 'local-qwen3:8b', 'gemini', 'fallback'
  stance        TEXT,
  risk_level    TEXT,
  thesis        TEXT,
  quality_score INTEGER,
  full_json     TEXT NOT NULL,            -- 보고서 전체 JSON
  audit_json    TEXT,                     -- harnessAudit JSON
  model         TEXT,                     -- 2026-06-17: 실제 생성 모델(runtimeModel, 예 Qwen3-30B-A3B). per-model 결함률 추적(source 는 'local-' prefix·stale 별칭 섞여 부정확).
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_reports_generated_at ON reports(generated_at);
CREATE INDEX IF NOT EXISTS idx_reports_session ON reports(session, locale);

CREATE TABLE IF NOT EXISTS endpoint_snapshots (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id     TEXT NOT NULL,
  endpoint      TEXT NOT NULL,            -- '/api/fear-greed' 형태
  captured_at   TEXT NOT NULL,
  http_status   INTEGER,
  source        TEXT,                     -- response.source / response.dataSource
  ok            INTEGER NOT NULL,         -- 0/1
  response_json TEXT NOT NULL,
  duration_ms   INTEGER,
  FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_snap_report   ON endpoint_snapshots(report_id);
CREATE INDEX IF NOT EXISTS idx_snap_endpoint ON endpoint_snapshots(endpoint, captured_at);

CREATE TABLE IF NOT EXISTS recommendations (
  id              TEXT PRIMARY KEY,       -- 'YYYY-MM-DD:session:ticker'
  report_id       TEXT NOT NULL,
  generated_at    TEXT NOT NULL,
  ticker          TEXT NOT NULL,
  name            TEXT,
  market          TEXT,                   -- us / korea / global / japan / ...
  sector          TEXT,
  action          TEXT,                   -- buy / watch / hold
  confidence      TEXT,
  allocation      REAL,
  entry_low       REAL,
  entry_high      REAL,
  target          REAL,
  target_bull     REAL,
  stop_loss       REAL,
  price_at_gen    REAL,
  currency        TEXT,                   -- $ / ₩ / €
  rationale       TEXT,
  evaluate_after  TEXT NOT NULL,          -- generatedAt + 14d
  FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_rec_ticker     ON recommendations(ticker);
CREATE INDEX IF NOT EXISTS idx_rec_eval_after ON recommendations(evaluate_after);

CREATE TABLE IF NOT EXISTS recommendation_outcomes (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  recommendation_id TEXT NOT NULL,
  evaluated_at      TEXT NOT NULL,
  price_at_eval     REAL,
  outcome           TEXT NOT NULL,        -- hit_target/stop_loss/not_entered/still_holding
  pnl_pct           REAL,
  ohlc_days         INTEGER,
  high_seen         REAL,
  low_seen          REAL,
  spy_return        REAL,
  bench_symbol      TEXT,          -- 2026-09-18: 시장에 맞춘 벤치마크(미국 SPY · 한국 ^KS11)
  bench_return      REAL,
  quality_score     INTEGER,
  details_json      TEXT,
  FOREIGN KEY (recommendation_id) REFERENCES recommendations(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS uniq_outcome_rec_eval ON recommendation_outcomes(recommendation_id, evaluated_at);
CREATE INDEX IF NOT EXISTS idx_outcome_evaluated ON recommendation_outcomes(evaluated_at);

-- 2026-07-03: 전향 연구(shadow) 룰 발화 로그 — live 채점 미참여 후보 룰(data/shadow-rules.json)이
--   리포트 stage-2 시점에 어떤 종목에서 발화했는지 기록. eval-shadow-rules.mjs 가 전향 5/10일
--   수익률을 누적해 승격 판단(사후 부검 의존 → 가설 선행 검증 전환, TER 회고).
CREATE TABLE IF NOT EXISTS shadow_hits (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id     TEXT NOT NULL,
  generated_at  TEXT NOT NULL,
  ticker        TEXT NOT NULL,
  rule_id       TEXT NOT NULL,
  side          TEXT NOT NULL,             -- buy / sell (가설 방향)
  price_at_hit  REAL,
  reason        TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uniq_shadow_hit ON shadow_hits(report_id, ticker, rule_id);
CREATE INDEX IF NOT EXISTS idx_shadow_generated ON shadow_hits(generated_at);

-- 2026-07-04 (이연 이행): ETF shares-outstanding 일일 스냅샷 — ΔSO×가격 = 창설/상환 실측 추정(달러).
-- ICI(주간·시장 전체)와 달리 *ETF별·일별* 자금이동. snapshot-etf-so.mjs 가 US 마감 후 적재.
CREATE TABLE IF NOT EXISTS etf_so_snapshots (
  ticker        TEXT NOT NULL,
  date          TEXT NOT NULL,             -- KST YYYY-MM-DD (US 마감 직후)
  shares_out    INTEGER NOT NULL,
  price         REAL,
  PRIMARY KEY (ticker, date)
);

-- 2026-05-29: 뉴스 장기 아카이브 (30년 누적 — point-in-time 검색 가능)
-- 매 보고서 cycle 마다 news-cascade + supplyChainChanges + companyChanges 헤드라인 저장.
-- report_id 로 endpoint_snapshots / recommendations / outcomes 와 join → 그 시점의
-- 시장심리/macro/추천/실제 가격 반응 종합 컨텍스트 검색 가능.
CREATE TABLE IF NOT EXISTS news_archive (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  external_id   TEXT,                     -- 원본 article id (dedup key)
  source        TEXT NOT NULL,            -- news-cascade / supply-chain / company-change / cascade-event
  ticker        TEXT,                     -- 대표 ticker (null = macro/global)
  tickers_json  TEXT,                     -- 관련 ticker 배열 ['NVDA','TSM']
  headline      TEXT NOT NULL,
  summary       TEXT,
  pub_date      TEXT,                     -- 원본 게시일 (RSS pubDate)
  captured_at   TEXT NOT NULL,
  sentiment     TEXT,                     -- bullish/bearish/neutral
  importance    TEXT,                     -- high/medium/low
  signal_type   TEXT,                     -- supply_risk/contract_win/earnings 등
  direction     TEXT,                     -- positive/negative/neutral
  link          TEXT,
  cascades_json TEXT,                     -- LLM cascade 분석 (영향 받는 ticker)
  raw_json      TEXT,                     -- 전체 원본 (자료 보존)
  report_id     TEXT,                     -- 어느 보고서 cycle 에서 발견 (join key)
  locale        TEXT,
  FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_news_ticker     ON news_archive(ticker, pub_date);
CREATE INDEX IF NOT EXISTS idx_news_pub_date   ON news_archive(pub_date);
CREATE INDEX IF NOT EXISTS idx_news_source     ON news_archive(source);
CREATE INDEX IF NOT EXISTS idx_news_sentiment  ON news_archive(sentiment, importance);
CREATE INDEX IF NOT EXISTS idx_news_report     ON news_archive(report_id);
CREATE UNIQUE INDEX IF NOT EXISTS uniq_news_ext_src ON news_archive(external_id, source) WHERE external_id IS NOT NULL;

-- FTS5 full-text search (검색용 — "Powell rate cut" 같은 자연어 query)
CREATE VIRTUAL TABLE IF NOT EXISTS news_archive_fts USING fts5(
  headline, summary, ticker, sentiment, signal_type,
  content=news_archive, content_rowid=id,
  tokenize='unicode61'
);
CREATE TRIGGER IF NOT EXISTS news_archive_ai AFTER INSERT ON news_archive BEGIN
  INSERT INTO news_archive_fts(rowid, headline, summary, ticker, sentiment, signal_type)
  VALUES (new.id, new.headline, new.summary, new.ticker, new.sentiment, new.signal_type);
END;
CREATE TRIGGER IF NOT EXISTS news_archive_ad AFTER DELETE ON news_archive BEGIN
  INSERT INTO news_archive_fts(news_archive_fts, rowid, headline, summary, ticker, sentiment, signal_type)
  VALUES ('delete', old.id, old.headline, old.summary, old.ticker, old.sentiment, old.signal_type);
END;

-- 뉴스 후 가격 반응 (전향적 평가 cron 이 1d/5d/30d 후 채움)
CREATE TABLE IF NOT EXISTS news_price_reactions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  news_id         INTEGER NOT NULL,
  ticker          TEXT NOT NULL,
  pub_date        TEXT NOT NULL,
  pnl_1d          REAL,
  pnl_5d          REAL,
  pnl_30d         REAL,
  high_5d         REAL,
  low_5d          REAL,
  spy_return_5d   REAL,
  alpha_5d        REAL,
  evaluated_at    TEXT NOT NULL,
  FOREIGN KEY (news_id) REFERENCES news_archive(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS uniq_news_react ON news_price_reactions(news_id, ticker);
CREATE INDEX IF NOT EXISTS idx_react_ticker ON news_price_reactions(ticker, pub_date);

-- 시점 핵심 macro 압축 (endpoint_snapshots JSON 무거워 query 느림 → 핵심 column 분리)
CREATE TABLE IF NOT EXISTS macro_snapshots (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id    TEXT NOT NULL,
  captured_at  TEXT NOT NULL,
  fg_score     INTEGER,                   -- Fear & Greed
  fg_label     TEXT,
  vix          REAL,
  cpi          REAL,
  fed_rate     REAL,
  yield_10y    REAL,
  yield_2y     REAL,
  yield_spread REAL,
  hy_oas       REAL,
  ig_oas       REAL,
  gdp_growth   REAL,
  spy_close    REAL,
  qqq_close    REAL,
  risk_level   TEXT,
  FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS uniq_macro_report ON macro_snapshots(report_id);
CREATE INDEX IF NOT EXISTS idx_macro_captured ON macro_snapshots(captured_at);

-- 2026-05-29: 숏 스퀴즈 아카이브 (시점 별 검색 + 추세 추적)
CREATE TABLE IF NOT EXISTS short_squeeze_archive (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id     TEXT NOT NULL,
  captured_at   TEXT NOT NULL,
  ticker        TEXT NOT NULL,
  score         INTEGER,                  -- squeeze score 0-100
  short_ratio   REAL,                     -- days to cover
  short_pct     REAL,                     -- short interest / float %
  timing        TEXT,                     -- LLM 분석 timing
  risk          TEXT,                     -- LLM 분석 risk
  rationale     TEXT,
  FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_squeeze_ticker ON short_squeeze_archive(ticker, captured_at);
CREATE INDEX IF NOT EXISTS idx_squeeze_score ON short_squeeze_archive(score DESC);

-- 2026-09-15: 종목 섹터 — 회사의 상태이지 회차 산출물이 아니다.
--   종전에는 candidate-tickers.json 의 meta 를 썼는데 그게 **정규식 긁기**로 만들어져 있었다.
--   티커 뒤 3000자에서 첫 name·sector 를 집는 방식이라 내부 제품 배열이나 다음 회사 항목을
--   집어 왔다. 실측 — 이름은 872종 중 700종(80%)이 어긋났고, 섹터는
--   META·GOOG·AMZN·MSFT 가 전부 'semiconductors' 였다.
--   섹터는 분산·회전룰·튜너 섹터분석에 쓰인다. 저 상태면 포트폴리오는 분산됐다고 믿는데 아니다.
--   야후 assetProfile 이 정확한 값을 준다(GOOGL=Communication Services, AMZN=Consumer Cyclical).
CREATE TABLE IF NOT EXISTS ticker_sectors (
  ticker       TEXT PRIMARY KEY,
  sector       TEXT,                    -- 야후 assetProfile.sector (GICS 계열)
  industry     TEXT,
  name         TEXT,                    -- 야후 price.longName. company-names.json 에 없는 466종을 메운다
  updated_at   TEXT NOT NULL,
  attempted_at TEXT,
  fail_streak  INTEGER DEFAULT 0,
  last_error   TEXT
);
CREATE INDEX IF NOT EXISTS idx_ticker_sectors_attempted ON ticker_sectors(attempted_at);

-- 2026-09-13: 공매도 잔고 — 종목 풀 전체. 회차 산출물이 아니라 **종목의 상태**다.
--   종전에는 /api/short-interest 의 TRACKED_TICKERS 33종이 전부였다(코드에 박힌 목록).
--   1,338종 풀 중 33종만 재고 있으니 "숏스퀴즈를 찾는다" 는 말이 성립하지 않았다 —
--   매수룰 micro_squeeze_score 는 개통 이래 0건 발화했고, 그 33종 중 임계(50)를 넘는 건
--   MRNA·COIN 둘뿐인데 둘 다 후보 30위 안에 든 적이 없다.
--   공매도 잔고는 FINRA 결제일 기준 월 2회 갱신이라 분 단위로 받을 이유가 없다.
--   백그라운드가 돌아가며 채우고, API 는 여기서 읽는다.
CREATE TABLE IF NOT EXISTS short_interest (
  ticker          TEXT PRIMARY KEY,
  updated_at      TEXT NOT NULL,          -- 마지막으로 값을 받아 온 시각
  short_pct_float REAL,                   -- Yahoo defaultKeyStatistics.shortPercentOfFloat × 100
  short_ratio     REAL,                   -- days to cover
  source          TEXT,                   -- 'yahoo' 등
  fail_streak     INTEGER DEFAULT 0,      -- 연속 실패. 죽은 티커가 큐를 영원히 차지하지 않게
  last_error      TEXT,
  attempted_at    TEXT                    -- 성공·실패 무관하게 시도한 시각(순환 큐의 기준)
);
CREATE INDEX IF NOT EXISTS idx_short_interest_attempted ON short_interest(attempted_at);
CREATE INDEX IF NOT EXISTS idx_short_interest_pct ON short_interest(short_pct_float DESC);

-- 2026-05-29: 기업 실적 아카이브 (분기별 매출/이익 추적)
CREATE TABLE IF NOT EXISTS earnings_archive (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id       TEXT,
  captured_at     TEXT NOT NULL,
  ticker          TEXT NOT NULL,
  quarter         TEXT,                   -- 'Q1 FY2027' / '2026-Q1'
  revenue         REAL,                   -- 매출 (USD billions)
  revenue_yoy     REAL,                   -- YoY %
  op_margin       REAL,                   -- 영업이익률 %
  net_income      REAL,
  pe_ratio        REAL,
  guidance        TEXT,                   -- raised/lowered/maintained
  sentiment       TEXT,                   -- positive/negative/neutral
  source          TEXT,                   -- 'company-financials' / 'company-kr' / 'companyChanges'
  raw_json        TEXT,
  FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_earnings_ticker ON earnings_archive(ticker, captured_at);
CREATE INDEX IF NOT EXISTS idx_earnings_quarter ON earnings_archive(ticker, quarter);

-- 2026-05-29: insider trades 아카이브 (집중 매수/매도 추적)
CREATE TABLE IF NOT EXISTS insider_archive (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id       TEXT,
  captured_at     TEXT NOT NULL,
  ticker          TEXT NOT NULL,
  filings_count   INTEGER,                -- 집중 신고 건수
  date_range      TEXT,
  significance    TEXT,
  pattern         TEXT,
  direction       TEXT,                   -- buy/sell/mixed
  raw_json        TEXT,
  FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_insider_ticker ON insider_archive(ticker, captured_at);

-- 2026-05-29: Fear & Greed 국가별 시점 아카이브 (10국가 × 매 cycle)
CREATE TABLE IF NOT EXISTS fg_archive (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id     TEXT,
  captured_at   TEXT NOT NULL,
  country       TEXT NOT NULL,           -- us/korea/japan/china/europe/uk/india/brazil/australia/global
  score         INTEGER NOT NULL,        -- 0-100
  prev_score    INTEGER,
  delta         INTEGER,                  -- score - prev_score
  level         TEXT,                    -- extreme_fear/fear/neutral/greed/extreme_greed
  trend         TEXT,                    -- up/down/neutral
  driver        TEXT,                    -- 핵심 driver 텍스트
  source        TEXT,                    -- cnn/composite/yahoo
  data_quality  TEXT,
  FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_fg_country  ON fg_archive(country, captured_at);
CREATE INDEX IF NOT EXISTS idx_fg_score    ON fg_archive(score);
CREATE INDEX IF NOT EXISTS idx_fg_captured ON fg_archive(captured_at);

-- 2026-05-29: 자산 별 자금 흐름 (4w/1w return 등 — capital-flows + fear-greed asset)
CREATE TABLE IF NOT EXISTS asset_flow_archive (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id     TEXT,
  captured_at   TEXT NOT NULL,
  asset         TEXT NOT NULL,           -- SPY / QQQ / GLD / TLT / BTC 등
  return_4w     REAL,
  return_1w     REAL,
  return_1d     REAL,
  trend         TEXT,
  source        TEXT,
  FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_flow_asset ON asset_flow_archive(asset, captured_at);

-- 2026-05-29: 매도 추천 적재 + Karpathy pathway (closed loop) outcome 평가용.
--   sell_recommendations 가 매 보고서 cycle 마다 적재 → tune-sell-rules.mjs 가
--   주 1회 outcome 평가 → 룰 임계값 자동 조정 → 다음 cycle prompt 에 inject.
CREATE TABLE IF NOT EXISTS sell_recommendations (
  id              TEXT PRIMARY KEY,         -- 'YYYY-MM-DD:session:ticker'
  report_id       TEXT NOT NULL,
  generated_at    TEXT NOT NULL,
  ticker          TEXT NOT NULL,
  market          TEXT,                     -- us / kr
  sector          TEXT,
  sell_type       TEXT,                     -- stop_breach / stop_near / target_near / rotation_profit / rotation_loss / rotation_neutral
  urgency         TEXT,                     -- high / medium / low
  score           INTEGER,
  current_price   REAL,
  entry_price     REAL,
  target          REAL,
  stop_loss       REAL,
  pnl_pct         REAL,
  held_days       INTEGER,
  rationale       TEXT,
  evaluate_after  TEXT NOT NULL,            -- generated_at + 14d
  FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_sell_ticker     ON sell_recommendations(ticker);
CREATE INDEX IF NOT EXISTS idx_sell_eval_after ON sell_recommendations(evaluate_after);
CREATE INDEX IF NOT EXISTS idx_sell_sell_type  ON sell_recommendations(sell_type);

CREATE TABLE IF NOT EXISTS sell_outcomes (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  sell_rec_id       TEXT NOT NULL,
  evaluated_at      TEXT NOT NULL,
  price_at_eval     REAL,
  -- avoided_loss = 매도 후 가격 하락분 (매도 시점 대비)
  -- missed_gain  = 매도 후 가격 상승분 (성급한 매도 = missed opportunity)
  price_delta_pct   REAL,                   -- (eval_price - sell_price) / sell_price * 100
  outcome           TEXT NOT NULL,          -- correct_sell (가격 하락) / premature (가격 상승) / neutral
  ohlc_days         INTEGER,                -- 평가 기간 (보통 14d)
  high_seen         REAL,                   -- 평가 기간 내 최고가
  low_seen          REAL,                   -- 평가 기간 내 최저가
  FOREIGN KEY (sell_rec_id) REFERENCES sell_recommendations(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS uniq_sellout_rec_eval ON sell_outcomes(sell_rec_id, evaluated_at);
CREATE INDEX IF NOT EXISTS idx_sellout_evaluated ON sell_outcomes(evaluated_at);

-- 2026-05-29: 매수 candidate scoring 적재 — top 30 + 룰별 score breakdown.
--   사후 분석 (어떤 룰 카테고리가 hit 에 기여했는지) + buy-rules-tuned outcome 학습 source.
CREATE TABLE IF NOT EXISTS buy_candidates (
  id              TEXT PRIMARY KEY,         -- 'YYYY-MM-DD:session:ticker'
  report_id       TEXT NOT NULL,
  generated_at    TEXT NOT NULL,
  ticker          TEXT NOT NULL,
  market          TEXT,                     -- us / kr
  sector          TEXT,
  rank            INTEGER,                  -- 1~30
  total_score     INTEGER NOT NULL,
  selected        INTEGER NOT NULL,         -- 0/1: 최종 12 portfolio 에 포함됐는지
  matched_rules   TEXT,                     -- JSON array [{ ruleId, category, score, reason }]
  category_scores TEXT,                     -- JSON object { price: 5, tech: 10, fund: 4, ... }
  FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_buycand_ticker  ON buy_candidates(ticker);
CREATE INDEX IF NOT EXISTS idx_buycand_report  ON buy_candidates(report_id);
CREATE INDEX IF NOT EXISTS idx_buycand_score   ON buy_candidates(total_score DESC);

-- 2026-05-30: Karpathy pathway closed loop — 발견된 LLM 환각 영구 기록.
--   verify-report 가 결함 발견 → 여기 적재 → 다음 보고서 prompt 에 anti-pattern inject.
--   목적: 같은 환각 (예: SK하이닉스 sector="Construction") 이 반복되지 않도록 LLM 학습.
CREATE TABLE IF NOT EXISTS hallucination_history (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id       TEXT NOT NULL,
  detected_at     TEXT NOT NULL,
  ticker          TEXT,                       -- 결함 ticker (있으면)
  defect_type     TEXT NOT NULL,              -- sector_mismatch / 52w_halluc / ma_halluc / nesp / price_halluc / identity_translation / ticker_halluc
  llm_value       TEXT,                       -- LLM 가 출력한 잘못된 값
  correct_value   TEXT,                       -- meta 또는 sanity check 의 정답
  severity        TEXT NOT NULL,              -- low / medium / high
  injected_count  INTEGER NOT NULL DEFAULT 0, -- 다음 prompt 에 몇 번 inject 됐는지 (학습 추적)
  details_json    TEXT,
  FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_halluc_ticker     ON hallucination_history(ticker);
CREATE INDEX IF NOT EXISTS idx_halluc_type       ON hallucination_history(defect_type);
CREATE INDEX IF NOT EXISTS idx_halluc_detected   ON hallucination_history(detected_at DESC);

-- 2026-06-07: 회사 제품/세그먼트별 매출 *동적* 추출 (SEC 10-K). 사용자 "정적 stale — 사업보고 따라
--   동적으로". build-segments-dynamic.mjs(cron 주기 refresh) 가 적재. as_of=filing date, Σ≈total 검증
--   통과분만(틀린데이터 0). company-business API 가 동적 우선 읽기, 정적(company-business.json) fallback.
CREATE TABLE IF NOT EXISTS company_segments (
  ticker        TEXT PRIMARY KEY,
  segments_json TEXT NOT NULL,        -- [{ name, amount, pct }] (pct desc)
  total         REAL,                 -- 검증된 total revenue (millions)
  as_of         TEXT,                 -- 10-K filing date
  source        TEXT,                 -- '10-K/regex' | '10-K/exaone'
  fetched_at    TEXT NOT NULL         -- 추출 시각 (staleness 추적)
);
CREATE INDEX IF NOT EXISTS idx_segments_fetched ON company_segments(fetched_at);

-- 2026-06-14 (Task28 D7): evidence warehouse — 정량 claim 의 point-in-time 출처 저장소.
--   원칙 "숫자는 DB 가 쓰고 LLM 은 evidenceId 만 고른다". catalyst/fundamentalBasis 렌더러가 이 테이블의
--   value_num 으로 문장 생성 → LLM numeric 환각 통로 제거. SEC EDGAR(XBRL)/OpenDART 가 1차 source.
--   D7 단계: ①스키마(now) ②수집 collector ③렌더러 consume ④Ollama schema 강제.
-- 쇼츠로 이미 내보낸 이슈. 같은 뉴스가 하루에 여러 번 나가는 것을 막는다.
-- 2026-09-03: 실측 — 07:38 / 09:42 / 10:02 세 편이 **전부 같은 헤드라인**이었다.
--   make-shorts 가 매번 issues[0](그날 1위)를 골랐고, 24시간 기사 풀은 몇 시간으로 안 바뀌기 때문.
--   사용자 요구는 "하루 5편이면 그날 큰 뉴스 5개". 중복 쇼츠는 유튜브가 노출도 눌러 유입에 직접 손해다.
--   기록을 파일이 아니라 DB 에 두는 이유: cron 이 매 실행마다
--   git checkout origin/master -- data/*.json 을 돌려 JSON 대장은 되돌아간다(CLAUDE.md).
CREATE TABLE IF NOT EXISTS shorts_published (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_key    TEXT NOT NULL,            -- topDistinctIssues 의 keyword (정규화해 저장)
  headline     TEXT,                     -- 대표 헤드라인 (사람이 로그에서 알아보기 위함)
  video_id     TEXT,                     -- 업로드 성공 시 유튜브 id
  published_at TEXT NOT NULL             -- ISO. 하루 단위 조회에 쓴다
);
CREATE INDEX IF NOT EXISTS idx_shorts_pub_at ON shorts_published(published_at);
CREATE INDEX IF NOT EXISTS idx_shorts_pub_key ON shorts_published(issue_key);

CREATE TABLE IF NOT EXISTS evidence_claims (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ticker       TEXT NOT NULL,
  claim_id     TEXT NOT NULL,            -- 'revenueYoYPct' | 'opMarginPct' | 'roePct' | 'peRatio' |
                                         --   'insiderBuyCount30d' | 'insiderSellCount30d' | 'inst13fQoqPct' | ...
  value_num    REAL,                     -- 정량값 (렌더러가 fmtPct 등으로 문장화)
  value_text   TEXT,                     -- 비정량(기간/통화표기 등)
  unit         TEXT,                     -- '%' | '%p' | 'x' | 'USD' | 'count' | ...
  period       TEXT,                     -- '2026Q1' | 'FY2025' | '30d' 등
  as_of        TEXT,                     -- 데이터 기준 시점(filing date 등)
  source       TEXT NOT NULL,            -- 'sec-xbrl' | 'opendart' | 'yahoo' | 'edgar-form4' | '13f'
  source_ref   TEXT,                     -- accession/rcept_no/url
  confidence   TEXT,                     -- 'confirmed' | 'single_source' | 'derived'
  evidence_hash TEXT,                    -- 원자료 해시 (변경 감지)
  fetched_at   TEXT NOT NULL,
  UNIQUE(ticker, claim_id, period, source)
);
CREATE INDEX IF NOT EXISTS idx_evidence_ticker ON evidence_claims(ticker, claim_id);
CREATE INDEX IF NOT EXISTS idx_evidence_fetched ON evidence_claims(fetched_at);

-- 내부자 거래 point-in-time (Form4 transaction code 보존 — P/S/F/M/A 분리 집계용).
CREATE TABLE IF NOT EXISTS insider_transactions (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  ticker           TEXT NOT NULL,
  filed_at         TEXT,
  transaction_date TEXT,
  insider_name     TEXT,
  transaction_code TEXT,                 -- P/S/A/M/F/G/D (edgar-insider TransactionCode)
  direction        TEXT,                 -- buy/sell/other (codeToDirection)
  shares           REAL,
  price            REAL,
  value_usd        REAL,
  source_accession TEXT,
  fetched_at       TEXT NOT NULL,
  UNIQUE(ticker, source_accession, transaction_date, transaction_code, shares)
);
CREATE INDEX IF NOT EXISTS idx_insider_tx_ticker ON insider_transactions(ticker, transaction_date);

-- ── 모니터 관측 누적 (2026-06-16: A=렌더감사 + B=정확도probe 를 append-only 적재 → 전향적 연구) ──────
--   기존 모니터는 logs/*.json 덮어쓰기라 이력 휘발 → 시간축 결함률/정확도 drift 연구 불가. 이 3테이블이
--   매 deep-monitor 사이클의 관측을 타임스탬프와 함께 누적해 코호트 연구(전향적) 가능하게 한다.
CREATE TABLE IF NOT EXISTS monitor_runs (
  run_id        TEXT PRIMARY KEY,          -- ISO ts (실행 식별자)
  observed_at   TEXT NOT NULL,
  base          TEXT,                       -- 감사 대상 (flowvium.net)
  auth_state    TEXT,                       -- member/anon/auth오류
  pages_audited INTEGER NOT NULL DEFAULT 0,
  total_flags   INTEGER NOT NULL DEFAULT 0,
  high_flags    INTEGER NOT NULL DEFAULT 0,
  probes_run    INTEGER NOT NULL DEFAULT 0,
  probes_error  INTEGER NOT NULL DEFAULT 0, -- tolerance 초과 metric 수
  duration_ms   INTEGER,
  ok            INTEGER NOT NULL DEFAULT 1  -- 0=실행 자체 오류
);
CREATE TABLE IF NOT EXISTS render_audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id      TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  page        TEXT NOT NULL,               -- '/ko/report' 등 (탭은 ?tab= 포함)
  tab         TEXT,                         -- 클릭탭명 (있으면)
  detector    TEXT NOT NULL,               -- double_sign / won_label / garbled_contango / ...
  severity    TEXT NOT NULL,               -- low/medium/high
  count       INTEGER NOT NULL DEFAULT 1,
  sample      TEXT,                         -- 대표 스니펫(맥락 24자)
  FOREIGN KEY (run_id) REFERENCES monitor_runs(run_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_render_audit_page ON render_audit_log(page, observed_at);
CREATE INDEX IF NOT EXISTS idx_render_audit_det ON render_audit_log(detector, observed_at);
CREATE TABLE IF NOT EXISTS accuracy_probe_log (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id       TEXT NOT NULL,
  observed_at  TEXT NOT NULL,
  metric       TEXT NOT NULL,              -- fg.us / yield.10y / vix / price.<TICKER>
  our_value    REAL,
  source_value REAL,
  source_name  TEXT,                       -- CNN / FRED:DGS10 / Yahoo:^VIX
  delta        REAL,                       -- our - source
  tolerance    REAL,
  verdict      TEXT NOT NULL,              -- ok/degraded/error/na
  detail       TEXT,
  FOREIGN KEY (run_id) REFERENCES monitor_runs(run_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_accuracy_metric ON accuracy_probe_log(metric, observed_at);

-- 2026-06-18: 사업보고서 본문(DART 사업보고서 / SEC 10-K) 섹션 저장소. 보고서가 새로 뜰 때마다
--   ingest-filings.mjs 가 본문을 받아 섹션 파싱해 적재(사용자 "사업보고서는 뜰때마다 db에 본문 받아 저장").
--   목적: 재무 숫자만이 아니라 사업의 내용·제품매출 vs 상품매출(되팔기)·연구개발·전망까지 매수선정/심층챗 근거.
--   filing_id = DART rcept_no 또는 SEC accessionNumber (UNIQUE 로 재수집 시 덮어쓰기/skip).
CREATE TABLE IF NOT EXISTS filings (
  ticker       TEXT NOT NULL,
  market       TEXT NOT NULL,            -- kr / us
  filing_id    TEXT NOT NULL,            -- DART rcept_no | SEC accessionNumber
  form         TEXT,                     -- 사업보고서 | 분기보고서 | 10-K | 10-Q | 20-F
  report_nm    TEXT,
  filed_date   TEXT,                     -- YYYYMMDD(DART) | YYYY-MM-DD(SEC)
  overview     TEXT,                     -- 사업의 개요 / Item 1 Business
  products     TEXT,                     -- 주요 제품·서비스
  sales_mix    TEXT,                     -- 매출 및 수주상황 (제품/상품 split)
  rnd          TEXT,                     -- 연구개발활동
  risk         TEXT,                     -- (SEC) Item 1A Risk Factors
  mdna         TEXT,                     -- (SEC) Item 7 MD&A
  resale_ratio REAL,                     -- 상품매출/(제품+상품) — 파싱 가능 시(되팔기 비중)
  source       TEXT NOT NULL,            -- dart | sec
  fetched_at   TEXT NOT NULL,
  PRIMARY KEY (ticker, filing_id)
);
CREATE INDEX IF NOT EXISTS idx_filings_ticker  ON filings(ticker, filed_date DESC);
CREATE INDEX IF NOT EXISTS idx_filings_fetched ON filings(fetched_at);
`;

let _dbInstance = null;

export function openDb() {
  // 2026-09-10: 종전에는 인스턴스가 있으면 상태를 안 보고 그대로 돌려줬다. 그런데 스크립트
  //   20여 곳이 끝에서 db.close() 를 부르고, 그중 하나라도 프로세스 도중에 닫으면 이후 호출이
  //   전부 "The database connection is not open" 으로 죽는다. 09:20 쇼츠 회차가 그렇게 됐다 —
  //   업로드는 성공했는데 편성 대장 기록이 실패해 원장이 0편으로 남았고, 상한 계산과 중복
  //   방지가 함께 망가졌다. 호출부를 하나씩 고치면 다음에 추가되는 곳을 못 막는다.
  //   싱글턴을 쥔 쪽이 닫힌 상태를 감지해 다시 연다.
  if (_dbInstance?.open) return _dbInstance;
  _dbInstance = null;
  mkdirSync(DATA_DIR, { recursive: true });
  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  // 2026-06-17: 기존 DB(reports 테이블 선존재)에 model 컬럼 추가 — CREATE TABLE IF NOT EXISTS 는 컬럼 추가 못 함.
  //   idempotent: 없을 때만 ALTER. source('local-<model>')에서 baseline 백필 → 과거 행도 모델 귀속(전환 시 비교 기준).
  try {
    const cols = db.prepare('PRAGMA table_info(reports)').all().map((c) => c.name);
    if (!cols.includes('model')) {
      db.exec('ALTER TABLE reports ADD COLUMN model TEXT');
      db.exec("UPDATE reports SET model = REPLACE(source, 'local-', '') WHERE model IS NULL AND source LIKE 'local-%'");
    }
  } catch (e) { console.warn('[db] reports.model 마이그레이션 skip:', e.message); }
  // 2026-09-18: 벤치마크를 시장에 맞춘다. 종전에는 한국 종목도 SPY 와 비교했다 —
  //   9월처럼 미국이 오르고 한국이 빠진 달에는 한국 추천이 실제보다 훨씬 나쁘게 보인다
  //   (실측: 9월 한국 -3.94% 를 SPY 기준 -4.55%p 로 읽었지만 코스피 기준으로는 -1.7%p).
  //   기존 spy_return 은 그대로 둔다(과거 분석과의 대조용). 새 칼럼에 시장에 맞춘 값을 쓴다.
  try {
    const cols = db.prepare('PRAGMA table_info(recommendation_outcomes)').all().map((c) => c.name);
    if (!cols.includes('bench_symbol')) db.exec('ALTER TABLE recommendation_outcomes ADD COLUMN bench_symbol TEXT');
    if (!cols.includes('bench_return')) db.exec('ALTER TABLE recommendation_outcomes ADD COLUMN bench_return REAL');
  } catch (e) { console.warn('[db] recommendation_outcomes.bench 마이그레이션 skip:', e.message); }
  _dbInstance = db;
  return db;
}

export function closeDb() {
  if (_dbInstance) { _dbInstance.close(); _dbInstance = null; }
}

// ── company_segments (동적 제품/세그먼트 매출, 2026-06-07) ──────────────────────────
export function saveSegments(ticker, { segments, total, asOf, source, fetchedAt }) {
  const db = openDb();
  db.prepare(`INSERT INTO company_segments (ticker, segments_json, total, as_of, source, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(ticker) DO UPDATE SET segments_json=excluded.segments_json, total=excluded.total,
      as_of=excluded.as_of, source=excluded.source, fetched_at=excluded.fetched_at`)
    .run(ticker.toUpperCase(), JSON.stringify(segments), total ?? null, asOf ?? null, source ?? null, fetchedAt ?? new Date().toISOString());
}
export function getSegments(ticker) {
  const db = openDb();
  const r = db.prepare('SELECT * FROM company_segments WHERE ticker = ?').get(ticker.toUpperCase());
  if (!r) return null;
  try { return { ticker: r.ticker, segments: JSON.parse(r.segments_json), total: r.total, asOf: r.as_of, source: r.source, fetchedAt: r.fetched_at }; }
  catch { return null; }
}
// ── filings (사업보고서 본문 섹션, 2026-06-18) ──────────────────────────────────
export function saveFiling(f) {
  const db = openDb();
  db.prepare(`INSERT INTO filings (ticker, market, filing_id, form, report_nm, filed_date, overview, products, sales_mix, rnd, risk, mdna, resale_ratio, source, fetched_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(ticker, filing_id) DO UPDATE SET form=excluded.form, report_nm=excluded.report_nm, filed_date=excluded.filed_date,
      overview=excluded.overview, products=excluded.products, sales_mix=excluded.sales_mix, rnd=excluded.rnd, risk=excluded.risk,
      mdna=excluded.mdna, resale_ratio=excluded.resale_ratio, source=excluded.source, fetched_at=excluded.fetched_at`)
    .run(String(f.ticker).toUpperCase(), f.market, f.filingId, f.form ?? null, f.reportNm ?? null, f.filedDate ?? null,
      f.overview ?? null, f.products ?? null, f.salesMix ?? null, f.rnd ?? null, f.risk ?? null, f.mdna ?? null,
      f.resaleRatio ?? null, f.source, f.fetchedAt ?? new Date().toISOString());
}
/** ticker 의 최신 보고서 1건(filed_date desc). */
export function getLatestFiling(ticker) {
  const db = openDb();
  return db.prepare('SELECT * FROM filings WHERE ticker = ? ORDER BY filed_date DESC LIMIT 1').get(String(ticker).toUpperCase()) ?? null;
}
/** 이미 저장된 filing_id 인지(재수집 skip 판단). */
export function hasFiling(ticker, filingId) {
  const db = openDb();
  return !!db.prepare('SELECT 1 FROM filings WHERE ticker = ? AND filing_id = ?').get(String(ticker).toUpperCase(), filingId);
}

// 2026-06-14 (Task28 D7): evidence_claims 적재/조회. UNIQUE(ticker,claim_id,period,source) upsert.
export function saveEvidenceClaim({ ticker, claimId, valueNum = null, valueText = null, unit = null, period = null, asOf = null, source, sourceRef = null, confidence = null, evidenceHash = null, fetchedAt = null }) {
  const db = openDb();
  db.prepare(`INSERT INTO evidence_claims (ticker, claim_id, value_num, value_text, unit, period, as_of, source, source_ref, confidence, evidence_hash, fetched_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(ticker, claim_id, period, source) DO UPDATE SET value_num=excluded.value_num, value_text=excluded.value_text,
      unit=excluded.unit, as_of=excluded.as_of, source_ref=excluded.source_ref, confidence=excluded.confidence,
      evidence_hash=excluded.evidence_hash, fetched_at=excluded.fetched_at`)
    .run(String(ticker).toUpperCase(), claimId, valueNum, valueText, unit, period, asOf, source, sourceRef, confidence, evidenceHash, fetchedAt ?? new Date().toISOString());
}
// ticker 의 claim_id → 최신(fetched_at desc) row 맵. 렌더러가 value_num 으로 문장 생성.
export function getEvidenceClaims(ticker) {
  const db = openDb();
  const rows = db.prepare('SELECT claim_id, value_num, value_text, unit, period, as_of, source, confidence FROM evidence_claims WHERE ticker = ? ORDER BY fetched_at DESC').all(String(ticker).toUpperCase());
  const out = {};
  for (const r of rows) if (!(r.claim_id in out)) out[r.claim_id] = r;  // claim_id 당 최신 1개
  return out;
}

// 전 종목 동적 세그먼트 커버리지/신선도 통계 (모니터 [R] probe 용 — "1300+ 다 동적검토").
export function getSegmentCoverageStats() {
  const db = openDb();
  const rows = db.prepare('SELECT source, fetched_at FROM company_segments').all();
  const now = Date.now();
  const ages = rows.map(r => (now - new Date(r.fetched_at).getTime()) / 86400000).filter(a => Number.isFinite(a));
  const bySource = {};
  for (const r of rows) { const s = (r.source || '?').replace('10-K/', ''); bySource[s] = (bySource[s] || 0) + 1; }
  return {
    covered: rows.length,
    stale: ages.filter(a => a > 35).length,        // 35일+ 미갱신
    bySource,
    oldestDays: ages.length ? Math.round(Math.max(...ages)) : 0,
  };
}

// refresh 우선순위: 미보유 또는 가장 오래된 fetched_at (cron rotating refresh 용)
/**
 * 이미 세그먼트를 보유한 종목 집합. 2026-08-20: 회전 선택(segment-rotation)이
 * '보유 제외'를 판단할 때 쓴다. 종전에는 getSegmentTickersToRefresh 를 여러 번 불러
 * 역산했는데, 같은 질의를 반복하고 의도도 안 드러났다.
 */
export function getSegmentedTickers() {
  const db = openDb();
  return new Set(db.prepare('SELECT ticker FROM company_segments').all().map(r => String(r.ticker).toUpperCase()));
}

export function getSegmentTickersToRefresh(candidateTickers, n = 5, maxAgeDays = 30) {
  const db = openDb();
  const cutoff = new Date(Date.now() - maxAgeDays * 86400000).toISOString();
  const have = new Map(db.prepare('SELECT ticker, fetched_at FROM company_segments').all().map(r => [r.ticker, r.fetched_at]));
  const us = candidateTickers.filter(t => !/\.(KS|KQ)$/.test(t)).map(t => t.toUpperCase());
  const missing = us.filter(t => !have.has(t));
  const stale = us.filter(t => have.has(t) && have.get(t) < cutoff).sort((a, b) => (have.get(a) || '').localeCompare(have.get(b) || ''));
  return [...missing, ...stale].slice(0, n);
}

// ── helpers ───────────────────────────────────────────────────────────────────
function parsePrice(s) {
  if (s == null) return null;
  const m = String(s).replace(/[$₩€,\s]/g, '').match(/\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : null;
}
function parseZone(s) {
  if (!s) return [null, null];
  const m = String(s).match(/([₩$€]?[\d,]+\.?\d*)\s*[-~]\s*([₩$€]?[\d,]+\.?\d*)/);
  if (!m) { const p = parsePrice(s); return [p, p]; }
  return [parsePrice(m[1]), parsePrice(m[2])];
}
function detectCurrency(...sources) {
  for (const s of sources) {
    if (!s) continue;
    const m = String(s).match(/[$₩€]/);
    if (m) return m[0];
  }
  return null;
}
/**
 * 보고서 id = 발간일:세션:언어.
 *
 * 2026-09-08: **자정 회차가 매일 전날 행을 덮어쓰고 있었다.**
 *   midnight 세션은 전날 22:30 에 시작해 자정을 넘겨 끝난다.
 *   생성 시각이 23:33(KST)이면 여기서 날짜를 그날로 잡아 `2026-09-07:midnight` 이 되는데,
 *   그건 **전날 밤에 만든 회차의 id** 다. ON CONFLICT 로 조용히 덮였다.
 *   실측: `2026-09-07:midnight` 행의 created 는 09-06, generated 는 09-07 밤 —
 *   서로 다른 두 회차가 한 행에 겹쳐 있었다. 하루에 한 편씩 기록이 사라진 셈이다.
 *
 *   파일 이름은 getReportKstDate() 를 써서 `report-2026-09-08-midnight-ko.json` 으로 맞았다.
 *   **파일과 DB 가 다른 규칙을 쓰고 있었다.** 같은 규칙을 여기에도 적용한다.
 *   (report-sessions.mjs 를 import 하지 않는다 — db.mjs 는 그쪽이 import 하는 하위 모듈이다.)
 */
function inferReportId(report) {
  const gen = report.generatedAt ?? new Date().toISOString();
  const kstMs = new Date(gen).getTime() + 9 * 3600000;
  const session = report.session ?? (() => {
    const h = new Date(kstMs).getUTCHours();
    return h < 16 ? 'morning' : h < 22 ? 'afternoon' : 'evening';
  })();
  // 발간 시각이 00:00 인 세션(midnight)은 22시 이후에 만들어지면 **다음 날** 것이다.
  const rolled = session === 'midnight' && new Date(kstMs).getUTCHours() >= 22
    ? kstMs + 24 * 3600000 : kstMs;
  const kst = new Date(rolled).toISOString().slice(0, 10);
  const locale = report.locale ?? 'ko';
  return `${kst}:${session}:${locale}`;
}

// ── public API ────────────────────────────────────────────────────────────────

/** 보고서 저장 (또는 갱신). 같은 (date, session, locale) 은 upsert. */
export function saveReport(report) {
  const db = openDb();
  const id = inferReportId(report);
  const gen = report.generatedAt ?? new Date().toISOString();
  const kst = new Date(new Date(gen).getTime() + 9*3600000).toISOString().slice(0, 10);
  const session = report.session ?? id.split(':')[1];
  const locale = report.locale ?? id.split(':')[2];

  db.prepare(`
    INSERT INTO reports (id, generated_at, kst_date, session, locale, source, stance, risk_level, thesis, quality_score, full_json, audit_json, model)
    VALUES (@id, @generated_at, @kst_date, @session, @locale, @source, @stance, @risk_level, @thesis, @quality_score, @full_json, @audit_json, @model)
    ON CONFLICT(id) DO UPDATE SET
      generated_at = excluded.generated_at,
      source       = excluded.source,
      stance       = excluded.stance,
      risk_level   = excluded.risk_level,
      thesis       = excluded.thesis,
      quality_score= excluded.quality_score,
      full_json    = excluded.full_json,
      audit_json   = excluded.audit_json,
      model        = excluded.model
  `).run({
    id,
    generated_at: gen,
    kst_date: kst,
    session,
    locale,
    source: report.source ?? 'unknown',
    stance: report.stance ?? null,
    risk_level: report.riskLevel ?? null,
    thesis: (report.thesis ?? '').slice(0, 500),
    quality_score: typeof report.qualityScore === 'number' ? report.qualityScore : null,
    full_json: JSON.stringify(report),
    audit_json: report.harnessAudit ? JSON.stringify(report.harnessAudit) : null,
    // 2026-06-17: 실제 모델 — report.model(runtimeModel) 우선, 없으면 source 에서 'local-' 떼서 폴백.
    model: report.model ?? (report.source ? String(report.source).replace(/^local-/, '') : null),
  });
  return id;
}

/** 엔드포인트 응답 스냅샷 한 건 저장. response 객체 그대로 받음. */
export function saveSnapshot({ reportId, endpoint, status, response, capturedAt, durationMs }) {
  const db = openDb();
  let sourceField = typeof response === 'object' && response !== null
    ? (response.source ?? response.dataSource ?? null) : null;
  // 2026-06-15: source 가 객체({kr,us} 등 — market-alerts 신설 엔드포인트)면 better-sqlite3 가
  //   .run() 위치인자의 객체를 *named-params 묶음*으로 오해 → 익명 ? 값이 줄어 "Too few parameter
  //   values" throw. 그 결과 snapshotAllEndpoints 가 죽고 뒤따르는 verify-loop(Karpathy 폐루프)이
  //   ~24h 스킵됐다. bindable primitive(string|null) 로 강제 — 모든 객체-source 엔드포인트 방어.
  if (sourceField !== null && typeof sourceField !== 'string') sourceField = JSON.stringify(sourceField);
  // 2026-06-05: 대용량 응답(news-gap 821KB 등)을 보고서마다 full 저장하면 DB 비대화 →
  //   64KB 초과 시 메타(source/count/keys/size)만 보존. 시계열 추적은 유지, 본문은 trim.
  let respJson = JSON.stringify(response ?? null);
  if (respJson.length > 65536) {
    respJson = JSON.stringify({
      _truncated: true,
      _sizeBytes: respJson.length,
      source: sourceField,
      count: response?.count ?? response?.entries?.length ?? response?.intensities?.length
        ?? (Array.isArray(response) ? response.length : null),
      keys: (response && typeof response === 'object' && !Array.isArray(response))
        ? Object.keys(response).slice(0, 25) : null,
      updatedAt: response?.updatedAt ?? null,
    });
  }
  db.prepare(`
    INSERT INTO endpoint_snapshots
      (report_id, endpoint, captured_at, http_status, source, ok, response_json, duration_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    reportId, endpoint, capturedAt ?? new Date().toISOString(),
    status ?? null, sourceField,
    response && (status === 200 || status === undefined) ? 1 : 0,
    respJson,
    durationMs ?? null,
  );
}

/**
 * 2026-05-29: news_archive 적재. 매 보고서 cycle 마다 news/supply/companyChange 헤드라인 저장.
 * external_id+source dedup — 같은 article 여러 보고서에 등장해도 1 row.
 *
 * 입력 형식 (병합):
 *   newsArticles: [{ id, ticker, title, summary, sentiment, importance, pubDate, source, link, cascades }]
 *   supplyChainChanges: [{ ticker, headline, direction, signalType, source, date, downstreamBeneficiaries }]
 *   companyChanges: [{ ticker, name, keyChange, sentiment, latestQuarter }]
 */
export function saveNewsArchive({ reportId, locale, newsArticles = [], supplyChainChanges = [], companyChanges = [] }) {
  const db = openDb();
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO news_archive
      (external_id, source, ticker, tickers_json, headline, summary, pub_date,
       captured_at, sentiment, importance, signal_type, direction, link, cascades_json, raw_json, report_id, locale)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  let inserted = 0;
  const txn = db.transaction(() => {
    // 1) news-cascade articles
    for (const a of newsArticles) {
      const tickers = Array.from(new Set((a.cascades ?? []).map(c => c.asset).filter(Boolean)));
      const r = stmt.run(
        a.id ?? null, 'news-cascade',
        tickers[0] ?? null, JSON.stringify(tickers),
        a.title ?? a.headline ?? '', a.summary ?? '',
        a.pubDate ?? null, now,
        a.sentiment ?? null, a.importance ?? null, null, null,
        a.link ?? null,
        JSON.stringify(a.cascades ?? []),
        JSON.stringify(a),
        reportId, locale ?? 'en',
      );
      if (r.changes > 0) inserted++;
    }
    // 2) supplyChainChanges (2026-05-29 매핑 보강 — summary/sign 채움)
    for (const s of supplyChainChanges) {
      const tickers = [s.ticker, ...(s.downstreamBeneficiaries ?? [])].filter(Boolean);
      const extId = `supply:${s.ticker}:${(s.headline ?? '').slice(0, 60)}`;
      const summary = s.downstreamBeneficiaries?.length
        ? `↘ 수혜: ${s.downstreamBeneficiaries.join(', ')}`
        : (s.signalType ? `signal=${s.signalType}` : null);
      const r = stmt.run(
        extId, 'supply-chain',
        s.ticker ?? null, JSON.stringify(tickers),
        s.headline ?? '', summary,
        s.date ?? null, now,
        s.direction === 'positive' ? 'bullish' : s.direction === 'negative' ? 'bearish' : 'neutral',
        s.conviction >= 75 ? 'high' : s.conviction >= 50 ? 'medium' : 'low',
        s.signalType ?? null, s.direction ?? null,
        s.evidenceUrl ?? null, null,
        JSON.stringify(s),
        reportId, locale ?? 'en',
      );
      if (r.changes > 0) inserted++;
    }
    // 3) companyChanges (2026-05-29 매핑 보강 — summary=keyChange, signal=earnings, importance/direction)
    for (const c of companyChanges) {
      const extId = `company:${c.ticker}:${(c.keyChange ?? '').slice(0, 60)}`;
      const direction = c.sentiment === 'positive' ? 'positive'
        : c.sentiment === 'negative' ? 'negative' : 'neutral';
      const importance = c.guidance === 'raised' ? 'high'
        : c.guidance === 'lowered' ? 'high'
        : c.guidance === 'maintained' ? 'medium' : 'low';
      const r = stmt.run(
        extId, 'company-change',
        c.ticker ?? null, JSON.stringify([c.ticker]),
        c.keyChange ?? '', c.latestQuarter ? `Quarter: ${c.latestQuarter}, guidance=${c.guidance ?? '?'}` : null,
        null, now,
        c.sentiment ?? 'neutral', importance,
        'earnings', direction,
        null,
        JSON.stringify(c),
        JSON.stringify(c),
        reportId, locale ?? 'en',
      );
      if (r.changes > 0) inserted++;
    }
  });
  txn();
  return inserted;
}

/**
 * 2026-05-29: 매 보고서 cycle 의 핵심 macro 시점 스냅샷 압축 저장.
 * endpoint_snapshots 의 JSON 무거워 query 느림 → fg/vix/cpi/금리/yield 등 핵심 column.
 */
export function saveMacroSnapshot({ reportId, capturedAt, ctxRaw, macroData }) {
  const db = openDb();
  const ind = ctxRaw?.macro?.indicators ?? [];
  const findInd = id => ind.find(i => i.id === id || i.id === id.replace('_','-'))?.actual ?? null;
  // 2026-05-29: endpoint_snapshots 직접 query — ctxRaw 누락 시 보강
  let snapVix = null, snapYields = null, snapFlows = null;
  if (reportId) {
    try {
      const volRow = db.prepare(`SELECT response_json FROM endpoint_snapshots WHERE report_id=? AND endpoint='/api/volatility'`).get(reportId);
      // 2026-06-06: /api/volatility 응답은 .score(VIX) — 종전 .vix 만 읽어 항상 null(snapshot VIX 미저장 버그).
      if (volRow) { const vj = JSON.parse(volRow.response_json); snapVix = vj?.score ?? vj?.vix ?? null; }
      const ycRow = db.prepare(`SELECT response_json FROM endpoint_snapshots WHERE report_id=? AND endpoint='/api/yield-curve'`).get(reportId);
      if (ycRow) snapYields = JSON.parse(ycRow.response_json);
      const cfRow = db.prepare(`SELECT response_json FROM endpoint_snapshots WHERE report_id=? AND endpoint='/api/capital-flows'`).get(reportId);
      if (cfRow) snapFlows = JSON.parse(cfRow.response_json);
    } catch { /* skip */ }
  }
  const todayYields = snapYields?.today ?? [];
  const findYield = lbl => todayYields.find(y => y.label === lbl)?.value ?? null;
  const fg = ctxRaw?.fearGreed ?? ctxRaw?.fear_greed;
  // 2026-05-29: byCountry array 처리 — us 찾아서 score 추출 (기존 fg.score 단일 형식 우회)
  const fgUs = (() => {
    if (!fg) return null;
    if (typeof fg.score === 'number') return fg; // 단일 형식
    if (Array.isArray(fg.byCountry)) return fg.byCountry.find(c => c.id === 'us') ?? null;
    if (fg.byCountry?.us) return fg.byCountry.us;
    return null;
  })();
  const yc = ctxRaw?.yieldCurve ?? ctxRaw?.yield_curve;
  const yields = yc?.today ?? {};
  // 2026-06-06: VIX/yield_spread snapshot 저장 갭 fix — VIX 는 ctxRaw.volatility.score(live) 우선,
  //   yield_spread 는 endpoint spread 필드 없으면 10Y-2Y 직접 계산(early-warning trend 추적용).
  const vixVal = findInd('vix') ?? ctxRaw?.volatility?.score ?? snapVix;
  const y10v = findYield('10Y') ?? yields?.['10Y'] ?? yields?.['10y'] ?? null;
  const y2v = findYield('2Y') ?? yields?.['2Y'] ?? yields?.['2y'] ?? null;
  const spreadVal = snapYields?.spread2s10sCurrent ?? snapYields?.spread2s10s ?? yc?.spread10y2y
    ?? ((y10v != null && y2v != null) ? Math.round((y10v - y2v) * 100) / 100 : null);
  db.prepare(`
    INSERT OR REPLACE INTO macro_snapshots
      (report_id, captured_at, fg_score, fg_label, vix, cpi, fed_rate,
       yield_10y, yield_2y, yield_spread, hy_oas, ig_oas, gdp_growth,
       spy_close, qqq_close, risk_level)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    reportId, capturedAt ?? new Date().toISOString(),
    fgUs?.score ?? null,
    fgUs?.level ?? fgUs?.label ?? null,
    // 2026-06-06: VIX = live volatility.score 우선 (위 vixVal 변수)
    vixVal,
    findInd('cpi') ?? findInd('us_cpi'),
    // 2026-05-29 Codex 진단: macro-indicators route 의 실제 id 는 'fomc' / 'ig_spread'
    findInd('fed_rate') ?? findInd('fomc') ?? findInd('fedfunds'),
    y10v,
    y2v,
    spreadVal,
    findInd('hy_oas') ?? findInd('hy_spread'),
    findInd('ig_oas') ?? findInd('ig_spread'),
    findInd('gdp') ?? findInd('gdp_growth'),
    snapFlows?.assets?.find(a => a.ticker === 'SPY')?.sparkline?.at(-1) ?? ctxRaw?.capital?.spy?.close ?? null,
    snapFlows?.assets?.find(a => a.ticker === 'QQQ')?.sparkline?.at(-1) ?? ctxRaw?.capital?.qqq?.close ?? null,
    macroData?.riskLevel ?? null,
  );
}

/**
 * 2026-05-29: Fear & Greed 국가별 + asset flow 적재.
 * /api/fear-greed 응답 (byCountry 배열) 그대로 받아서 10국가 × row 적재.
 */
export function saveFearGreedArchive({ reportId, capturedAt, fgResponse, capitalFlowsResponse }) {
  const db = openDb();
  const now = capturedAt ?? new Date().toISOString();
  const txn = db.transaction(() => {
    // byCountry array
    const byCountry = Array.isArray(fgResponse?.byCountry) ? fgResponse.byCountry
      : (fgResponse?.byCountry ? Object.values(fgResponse.byCountry) : []);
    const fgStmt = db.prepare(`
      INSERT INTO fg_archive
        (report_id, captured_at, country, score, prev_score, delta, level, trend, driver, source, data_quality)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const c of byCountry) {
      if (!c?.id || typeof c.score !== 'number') continue;
      const delta = (typeof c.prevScore === 'number') ? c.score - c.prevScore : null;
      fgStmt.run(reportId, now, c.id, c.score, c.prevScore ?? null, delta,
        c.level ?? null, c.trend ?? null,
        (c.driver ?? '').slice(0, 200), c.source ?? null, c.dataQuality ?? null);
    }
    // asset flow (fear-greed.byAsset + capital-flows.assets)
    const flowStmt = db.prepare(`
      INSERT INTO asset_flow_archive
        (report_id, captured_at, asset, return_4w, return_1w, return_1d, trend, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const byAsset = Array.isArray(fgResponse?.byAsset) ? fgResponse.byAsset
      : (fgResponse?.byAsset ? Object.values(fgResponse.byAsset) : []);
    for (const a of byAsset) {
      if (!a?.id) continue;
      flowStmt.run(reportId, now, a.id,
        a.return4w ?? null, a.return1w ?? null, a.return1d ?? null,
        a.trend ?? null, 'fear-greed');
    }
    const flowAssets = Array.isArray(capitalFlowsResponse?.assets) ? capitalFlowsResponse.assets : [];
    for (const a of flowAssets) {
      const sym = a.symbol ?? a.ticker ?? a.id;
      if (!sym) continue;
      // 2026-05-29: capital-flows 응답 형식 ret4w/ret1w/ret13w (camelCase 단축)
      // 2026-05-30: ret1d 가 응답에 없음 → sparkline 마지막 2값으로 계산. 이전 100% NULL fix.
      let ret1d = a.ret1d ?? a.return1d ?? a.return_1d ?? null;
      if (ret1d == null && Array.isArray(a.sparkline) && a.sparkline.length >= 2) {
        const last = Number(a.sparkline[a.sparkline.length - 1]);
        const prev = Number(a.sparkline[a.sparkline.length - 2]);
        if (Number.isFinite(last) && Number.isFinite(prev) && prev !== 0) {
          ret1d = Math.round((last / prev - 1) * 10000) / 100; // 2 decimal pct
        }
      }
      flowStmt.run(reportId, now, sym,
        a.ret4w ?? a.return4w ?? a.return_4w ?? null,
        a.ret1w ?? a.return1w ?? a.return_1w ?? null,
        ret1d,
        a.trend ?? null, 'capital-flows');
    }
  });
  txn();
}

/**
 * 2026-05-29: 숏 스퀴즈 + 기업 실적 + insider 아카이브 적재.
 * 매 보고서 cycle 마다 호출 — point-in-time 추세 추적 가능.
 */
export function saveDomainArchives({ reportId, capturedAt, shortSqueeze = [], companyChanges = [], insiderSignals = [], companyFinancials = null, livePrices = null }) {
  // 2026-06-03: livePrices(Map 또는 obj, ticker→{price}|price) → priceByTicker (P/E 계산용).
  const priceByTicker = {};
  if (livePrices) {
    const entries = livePrices instanceof Map ? livePrices.entries() : Object.entries(livePrices);
    for (const [k, v] of entries) {
      const p = (v && typeof v === 'object') ? (v.price ?? v.close ?? null) : v;
      if (p != null) priceByTicker[(k ?? '').toUpperCase()] = Number(p);
    }
  }
  const db = openDb();
  const now = capturedAt ?? new Date().toISOString();
  // 2026-05-29 Codex 진단: short-interest endpoint_snapshots 에서 shortFloatPct/shortRatio
  // ticker 별 조회 → shortSqueeze entry 와 join (보고서 안에 필드 없는 결함 해결)
  let shortByTicker = {};
  if (reportId) {
    try {
      const siRow = db.prepare(`SELECT response_json FROM endpoint_snapshots WHERE report_id=? AND endpoint='/api/short-interest'`).get(reportId);
      if (siRow) {
        const entries = JSON.parse(siRow.response_json)?.entries ?? [];
        for (const e of entries) {
          if (e.ticker) shortByTicker[e.ticker.toUpperCase()] = e;
        }
      }
    } catch { /* skip */ }
  }
  // company-financials snapshots 도 ticker 별 매핑
  // 2026-05-30: caller 가 companyFinancials 직접 전달 시 우선 사용 — endpoint_snapshots 시점 의존성 제거.
  //   원인: saveDomainArchives 호출 시점에 snapshotAllEndpoints 가 아직 안 됐을 가능성 (실제로 그랬음)
  let finByTicker = {};
  if (companyFinancials && typeof companyFinancials === 'object') {
    // 형식: { NVDA: {...}, TSLA: {...} } 또는 Map
    if (companyFinancials instanceof Map) {
      for (const [k, v] of companyFinancials) finByTicker[(k ?? '').toUpperCase()] = v;
    } else {
      for (const [k, v] of Object.entries(companyFinancials)) finByTicker[(k ?? '').toUpperCase()] = v;
    }
  } else if (reportId) {
    try {
      const finRows = db.prepare(`SELECT endpoint, response_json FROM endpoint_snapshots WHERE report_id=? AND endpoint LIKE '/api/company-financials/%'`).all(reportId);
      for (const f of finRows) {
        const ticker = f.endpoint.split('/').pop()?.toUpperCase();
        if (ticker) {
          try { finByTicker[ticker] = JSON.parse(f.response_json); } catch {}
        }
      }
    } catch { /* skip */ }
  }
  const skippedTickers = [];
  const txn = db.transaction(() => {
    // 숏 스퀴즈 — short-interest snapshot join 으로 short_ratio/short_pct 채움
    const sqStmt = db.prepare(`
      INSERT INTO short_squeeze_archive
        (report_id, captured_at, ticker, score, short_ratio, short_pct, timing, risk, rationale)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const s of shortSqueeze) {
      // 2026-08-21: 무검증이라 '[TICKER]'(프롬프트 템플릿)가 2행 저장돼 있었다.
      //   티커가 아니면 아카이브에 넣지 않는다 — 조용히 버리지 않고 남긴다.
      if (!isTicker(s.ticker)) { skippedTickers.push(`squeeze:${s.ticker ?? '(빈값)'}`); continue; }
      const tkUp = (s.ticker ?? '').toUpperCase();
      const siEntry = shortByTicker[tkUp];
      // 2026-06-05: rationale 100% NULL fix — LLM squeeze 항목엔 rationale 필드가 없고 timing/risk
      //   텍스트만 있음 → score+timing+risk 로 합성. (siEntry/명시 rationale 우선.)
      const synthRationale = [s.score != null ? `squeeze ${s.score}` : null, s.timing, s.risk].filter(Boolean).join(' · ') || null;
      const rationale = s.rationale ?? siEntry?.rationale ?? synthRationale;
      sqStmt.run(reportId, now, s.ticker ?? '', s.score ?? null,
        s.shortRatio ?? siEntry?.shortRatio ?? null,
        s.shortPct ?? siEntry?.shortFloatPct ?? siEntry?.shortPct ?? null,
        s.timing ?? null, s.risk ?? null, rationale);
    }
    // 기업 실적 (companyChanges + company-financials snapshot 결합)
    const erStmt = db.prepare(`
      INSERT INTO earnings_archive
        (report_id, captured_at, ticker, quarter, revenue, revenue_yoy, op_margin,
         net_income, pe_ratio, guidance, sentiment, source, raw_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const c of companyChanges) {
      // 2026-05-29: keyChange 다양한 패턴 — \$X.XB / X억 달러 / X조 원 / +Y% YoY / Y% 증가
      const k = c.keyChange ?? '';
      let rev = null;
      const m1 = k.match(/\$(\d+\.?\d*)\s*B/i);
      if (m1) rev = parseFloat(m1[1]);
      else {
        const m2 = k.match(/(\d+(?:\.\d+)?)\s*억\s*달러/);  // X억 달러 = X/10 B
        if (m2) rev = parseFloat(m2[1]) / 10;
      }
      // 2026-06-04: keyChange regex 실패 시 company-financials/DART 의 revenueUSD 폴백
      //   (US+KR 둘 다 latestAnnual.revenueUSD 제공 — 이전엔 regex 만 써서 revenue 거의 NULL).
      {
        const finRev = finByTicker[(c.ticker ?? '').toUpperCase()]?.latestAnnual?.revenueUSD;
        if (rev == null && finRev != null) rev = Math.round((finRev / 1e9) * 100) / 100;
      }
      let yoy = c.revenueYoY ?? null;
      // 2026-06-15: LLM 이 revenueYoY 를 "46.8%"/"-4.9%" 문자열로 출력 → REAL 컬럼에 문자열 적재 방지(coerce).
      //   audit-coverage [4a] range check 우회 + ReportPage .toFixed 크래시의 데이터단 근본원인.
      if (typeof yoy === 'string') { const p = parseFloat(yoy.replace(/[^0-9.+-]/g, '')); yoy = Number.isFinite(p) ? p : null; }
      if (yoy == null) {
        const ym = k.match(/[+\-]?(\d+\.?\d*)\s*%\s*(?:YoY|증가|성장|상승)/i)
              ?? k.match(/전년\s*대비\s*[+\-]?(\d+\.?\d*)\s*%/);
        if (ym) yoy = parseFloat(ym[1]);
      }
      // 2026-06-05: YoY sanity — LLM 이 매출 raw USD($81.6B=81600000000)를 revenueYoY 필드에 잘못
      //   넣는 환각([4a] 4행 catch). |yoy|>500% 면 reject → finData annuals 차분으로 재계산.
      if (yoy != null && Math.abs(yoy) > 500) yoy = null;
      if (yoy == null) {
        const fd = finByTicker[(c.ticker ?? '').toUpperCase()];
        const q0 = fd?.quarterlyRevenue?.[0]?.yoyPct;
        if (q0 != null && Math.abs(q0) <= 500) yoy = Math.round(q0 * 10) / 10;
        else if (Array.isArray(fd?.annuals) && fd.annuals.length >= 2) {
          const a = [...fd.annuals].sort((x, y) => String(y.fiscalYear).localeCompare(String(x.fiscalYear)));
          if (a[0]?.revenueKRW > 0 && a[1]?.revenueKRW > 0) {
            const pct = (a[0].revenueKRW - a[1].revenueKRW) / a[1].revenueKRW * 100;
            if (Math.abs(pct) <= 500) yoy = Math.round(pct * 10) / 10;
          }
        }
      }
      // 2026-05-29 Codex 진단: op_margin 추출 — keyChange regex + company-financials snapshot
      let opMargin = null;
      const om = k.match(/(?:operating\s+margin|opMgn|운영\s*마진|영업이익률)\s*[:=]?\s*(\d+\.?\d*)\s*%/i)
            ?? k.match(/(\d+\.?\d*)\s*%\s*(?:operating\s+margin|opMgn|운영\s*마진|영업이익률)/i);
      if (om) opMargin = parseFloat(om[1]);
      // company-financials snapshot 의 latestAnnual.operatingMarginPct 로 보강
      const finData = finByTicker[(c.ticker ?? '').toUpperCase()];
      if (opMargin == null && finData?.latestAnnual?.operatingMarginPct != null) {
        opMargin = finData.latestAnnual.operatingMarginPct;
      }
      // 2026-06-17: op_margin sanity clamp [-100,100] (지주사 등 비현실값 → null). 두 적재경로 동일 가드.
      if (opMargin != null && (opMargin < -100 || opMargin > 100)) opMargin = null;
      // 2026-06-03 fix: 필드명 오류 — company-financials 는 netIncomeUSD(원시 USD) 제공.
      //   archive 는 USD billions 저장 → /1e9. (이전 finData.latestAnnual.netIncome=undefined → 100% NULL)
      const netUSD = finData?.latestAnnual?.netIncomeUSD;
      const netIncome = netUSD != null ? Math.round((netUSD / 1e9) * 100) / 100 : null;
      // P/E: company-financials 엔 P/E 없음 → 라이브 price ÷ 연간 EPS(diluted) 로 계산. price 없으면 null.
      const price = priceByTicker[(c.ticker ?? '').toUpperCase()];
      const eps = finData?.latestAnnual?.epsDiluted;
      const peRatio = (price != null && eps != null && eps > 0) ? Math.round((price / eps) * 10) / 10 : null;
      erStmt.run(reportId, now, c.ticker ?? '', c.latestQuarter ?? null,
        rev, yoy, opMargin, netIncome, peRatio,
        c.guidance ?? null, c.sentiment ?? null, 'companyChanges',
        JSON.stringify(c));
    }
    // 2026-06-05: companyChanges(보통 5건)만 적재하면 그 cycle 의 companyChanges 가 KR-heavy 일 때
    //   US portfolio 종목이 financials snapshot 이 있는데도 earnings_archive 에서 누락(채움률 ~24%
    //   원인). finByTicker(전 portfolio financials)를 전부 적재 — companyChanges 중복 ticker 는 skip.
    //   US: rev/opMgn/netInc/PE(price÷EPS) 전부, KR: rev/opMgn/netInc (PE 는 DART EPS 부재로 null=구조적).
    const archivedTickers = new Set(companyChanges.map(c => (c.ticker ?? '').toUpperCase()));
    for (const [tkUp, finData] of Object.entries(finByTicker)) {
      if (!tkUp || archivedTickers.has(tkUp)) continue;
      const la = finData?.latestAnnual;
      if (!la || la.revenueUSD == null) continue;   // 재무 없으면 skip (ETF 등)
      const rev = Math.round((la.revenueUSD / 1e9) * 100) / 100;
      let yoy = finData.quarterlyRevenue?.[0]?.yoyPct ?? null;
      if (yoy == null && Array.isArray(finData.annuals) && finData.annuals.length >= 2) {
        const a = [...finData.annuals].sort((x, y) => String(y.fiscalYear).localeCompare(String(x.fiscalYear)));
        if (a[0]?.revenueKRW > 0 && a[1]?.revenueKRW > 0) {
          yoy = Math.round(((a[0].revenueKRW - a[1].revenueKRW) / a[1].revenueKRW * 100) * 10) / 10;
        }
      }
      if (yoy != null && Math.abs(yoy) > 500) yoy = null;   // 2026-06-05: 극단값(prior 미미) reject
      // 2026-06-17: op_margin sanity clamp [-100,100] (build-financials-cache 와 동일 가드). 지주사(SK스퀘어
      //   402340.KS op_margin=623%)는 매출 대비 지분법이익 과대로 비현실값 → null. archive 적재층 방어.
      let opMargin = la.operatingMarginPct ?? null;
      if (opMargin != null && (opMargin < -100 || opMargin > 100)) opMargin = null;
      const netIncome = la.netIncomeUSD != null ? Math.round((la.netIncomeUSD / 1e9) * 100) / 100 : null;
      const price = priceByTicker[tkUp];
      const eps = la.epsDiluted;
      const peRatio = (price != null && eps != null && eps > 0) ? Math.round((price / eps) * 10) / 10 : null;
      const quarter = la.fy ? `FY${la.fy}` : (la.fiscalYear ? `FY${la.fiscalYear}` : null);
      erStmt.run(reportId, now, tkUp, quarter, rev, yoy, opMargin, netIncome, peRatio,
        null, null, 'portfolio-financials', JSON.stringify({ ticker: tkUp, latestAnnual: la }));
      archivedTickers.add(tkUp);
    }
    // insider trades
    const inStmt = db.prepare(`
      INSERT INTO insider_archive
        (report_id, captured_at, ticker, filings_count, date_range, significance, pattern, direction, raw_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const i of insiderSignals) {
      // 2026-08-21: 'N/A' 가 1행 저장돼 있었다. 같은 가드를 적용한다.
      if (!isTicker(i.ticker)) { skippedTickers.push(`insider:${i.ticker ?? '(빈값)'}`); continue; }
      inStmt.run(reportId, now, i.ticker ?? '', i.filings ?? null,
        i.dateRange ?? null, i.significance ?? null, i.pattern ?? null,
        // 2026-08-21: 종전 `/매도|sell/i.test(i.pattern)` 은 부분 문자열 매칭이라
        //   "매수 5 / 매도 0" 처럼 *언제나* '매도' 를 포함하는 패턴을 전부 sell 로 만들었다.
        //   실측 241행 중 193행이 뒤집혀 저장돼 있었다. 원본 direction 이 권위다.
        insiderDirection(i),
        JSON.stringify(i));
    }
  });
  txn();
  // 버린 행은 침묵하지 않는다 — 무엇이 왜 아카이브에 안 들어갔는지 남는다.
  if (skippedTickers.length) console.warn(`  [archive] 티커 형식 아님 ${skippedTickers.length}건 스킵: ${skippedTickers.join(', ')}`);
}

/**
 * 2026-05-29: 검색 helper — FTS5 query + 시점 context auto-join.
 * 예: searchNewsContext('Powell rate cut') →
 *   각 뉴스 + 그 시점 fg/vix/cpi/yield + 그 보고서의 추천 + 가격 반응 (5d) 한 row 로 반환.
 */
export function searchNewsContext(query, limit = 20) {
  const db = openDb();
  return db.prepare(`
    SELECT
      n.id, n.headline, n.summary, n.ticker, n.tickers_json,
      n.pub_date, n.sentiment, n.importance, n.signal_type, n.source,
      r.id AS report_id, r.session, r.stance, r.thesis, r.quality_score,
      m.fg_score, m.fg_label, m.vix, m.cpi, m.fed_rate,
      m.yield_10y, m.yield_2y, m.yield_spread, m.risk_level,
      pr.pnl_1d, pr.pnl_5d, pr.pnl_30d, pr.alpha_5d
    FROM news_archive_fts fts
    JOIN news_archive n ON n.id = fts.rowid
    LEFT JOIN reports r ON r.id = n.report_id
    LEFT JOIN macro_snapshots m ON m.report_id = n.report_id
    LEFT JOIN news_price_reactions pr ON pr.news_id = n.id AND pr.ticker = n.ticker
    WHERE news_archive_fts MATCH ?
    ORDER BY n.pub_date DESC NULLS LAST
    LIMIT ?
  `).all(query, limit);
}

/** portfolio entry → recommendation row 변환 + 저장. report.id 필요. */
export function saveRecommendations(report, reportId) {
  if (!Array.isArray(report.portfolio)) return 0;
  const db = openDb();
  const gen = report.generatedAt ?? new Date().toISOString();
  const kst = new Date(new Date(gen).getTime() + 9*3600000).toISOString().slice(0, 10);
  const session = reportId.split(':')[1];
  const evalAfter = new Date(new Date(gen).getTime() + 14*86400000).toISOString();

  const stmt = db.prepare(`
    INSERT INTO recommendations
      (id, report_id, generated_at, ticker, name, market, sector,
       action, confidence, allocation,
       entry_low, entry_high, target, target_bull, stop_loss,
       price_at_gen, currency, rationale, evaluate_after)
    VALUES
      (@id, @report_id, @generated_at, @ticker, @name, @market, @sector,
       @action, @confidence, @allocation,
       @entry_low, @entry_high, @target, @target_bull, @stop_loss,
       @price_at_gen, @currency, @rationale, @evaluate_after)
    ON CONFLICT(id) DO UPDATE SET
      action       = excluded.action,
      confidence   = excluded.confidence,
      allocation   = excluded.allocation,
      entry_low    = excluded.entry_low,
      entry_high   = excluded.entry_high,
      target       = excluded.target,
      target_bull  = excluded.target_bull,
      stop_loss    = excluded.stop_loss,
      price_at_gen = excluded.price_at_gen,
      rationale    = excluded.rationale,
      evaluate_after = excluded.evaluate_after
  `);

  const tx = db.transaction((entries) => {
    for (const p of entries) {
      if (!p?.ticker || p.action === 'hold') continue;
      const [lo, hi] = parseZone(p.entryZone);
      stmt.run({
        id: `${kst}:${session}:${p.ticker}`,
        report_id: reportId,
        generated_at: gen,
        ticker: p.ticker,
        name: p.name ?? null,
        // 2026-06-12: market 은 ticker 가 결정 (LLM 출력 'korea'/'ks'/'global' 표기 분산으로 연구통계 왜곡)
        market: /\.(KS|KQ)$/i.test(p.ticker ?? '') ? 'kr' : 'us',
        sector: p.sector ?? null,
        action: p.action ?? 'watch',
        confidence: p.confidence ?? null,
        allocation: typeof p.allocation === 'number' ? p.allocation : null,
        entry_low: lo, entry_high: hi,
        target: parsePrice(p.target),
        target_bull: parsePrice(p.targetBull),
        stop_loss: parsePrice(p.stopLoss),
        price_at_gen: typeof p.currentPrice === 'number' ? p.currentPrice : null,
        currency: detectCurrency(p.entryZone, p.stopLoss, p.target),
        rationale: (p.rationale ?? '').slice(0, 500),
        evaluate_after: evalAfter,
      });
    }
  });
  tx(report.portfolio);
  return report.portfolio.length;
}

/** Outcome 한 건 기록 (recommendation 평가 결과). */
/**
 * 2026-06-05: outcome 성과 기반 품질점수(0-100) — *per-outcome* 실제 품질.
 *   추천이 시장(SPY) 대비 얼마나 잘했나 = alpha + 결과(target hit/stop) 보정.
 *   기존엔 보고서 전체 quality_score 만 복사(추천별 변별 0) → outcome 학습이 무의미했음.
 *   alpha 1%p = 2점, hit_target +15, stop_loss −15, sold/expired 중립. 50 중심 clamp.
 */
export function computeOutcomeQuality({ pnl_pct, spy_return, bench_return, outcome }) {
  if (pnl_pct == null) return null;
  // 시장에 맞춘 값이 있으면 그걸 쓴다(한국은 코스피). 없으면 예전대로 SPY.
  const alpha = pnl_pct - (bench_return ?? spy_return ?? 0);
  let score = 50 + alpha * 2;
  if (outcome === 'hit_target') score += 15;
  else if (outcome === 'stop_loss') score -= 15;
  return Math.max(0, Math.min(100, Math.round(score)));
}

export function saveOutcome(rec) {
  const db = openDb();
  // 2026-10-02: 그 기간 실제로 불가능한 손익은 저장하지 않는다(라벨은 남기고 손익만 거둔다 — enforce-outcome-invariants 원칙).
  //   손절가가 진입가 위·청산가가 기간 가격 범위 밖 → 269/1,732건이 평균·알파·광고 카드에 섞여 있었다(lib/outcome-plausible.test).
  if (rec.pnl_pct != null) {
    const r = db.prepare(`SELECT entry_low, price_at_gen, stop_loss FROM recommendations WHERE id = ?`).get(rec.recommendation_id);
    const why = implausibleReason({ outcome: rec.outcome, entry: r?.entry_low ?? r?.price_at_gen, stop: r?.stop_loss,
      pnl: rec.pnl_pct, lowSeen: rec.low_seen, highSeen: rec.high_seen });
    if (why) rec = { ...rec, pnl_pct: null, quality_score: null, details: { ...(rec.details ?? {}), implausible: why } };
  }
  // 2026-06-05: per-outcome 품질을 성과(alpha)로 산출 — caller 값 > 성과계산 > 보고서점수 순.
  //   (이전엔 보고서 전체 score 만 복사해 추천별 변별이 없었고, 그마저 join 실패로 100% NULL.)
  let qs = rec.quality_score ?? computeOutcomeQuality(rec);
  if (qs == null) {
    const row = db.prepare(`SELECT r2.quality_score FROM recommendations r1 JOIN reports r2 ON r2.id=r1.report_id WHERE r1.id=?`).get(rec.recommendation_id);
    qs = row?.quality_score ?? null;
  }
  db.prepare(`
    INSERT INTO recommendation_outcomes
      (recommendation_id, evaluated_at, price_at_eval, outcome, pnl_pct,
       ohlc_days, high_seen, low_seen, spy_return, bench_symbol, bench_return, quality_score, details_json)
    VALUES
      (@recommendation_id, @evaluated_at, @price_at_eval, @outcome, @pnl_pct,
       @ohlc_days, @high_seen, @low_seen, @spy_return, @bench_symbol, @bench_return, @quality_score, @details_json)
    ON CONFLICT(recommendation_id, evaluated_at) DO UPDATE SET
      price_at_eval = excluded.price_at_eval,
      outcome       = excluded.outcome,
      pnl_pct       = excluded.pnl_pct,
      ohlc_days     = excluded.ohlc_days,
      high_seen     = excluded.high_seen,
      low_seen      = excluded.low_seen,
      spy_return    = excluded.spy_return,
      bench_symbol  = excluded.bench_symbol,
      bench_return  = excluded.bench_return,
      quality_score = excluded.quality_score,
      details_json  = excluded.details_json
  `).run({
    recommendation_id: rec.recommendation_id,
    evaluated_at: rec.evaluated_at ?? new Date().toISOString(),
    price_at_eval: rec.price_at_eval ?? null,
    outcome: rec.outcome,
    pnl_pct: rec.pnl_pct ?? null,
    ohlc_days: rec.ohlc_days ?? null,
    high_seen: rec.high_seen ?? null,
    low_seen: rec.low_seen ?? null,
    spy_return: rec.spy_return ?? null,
    bench_symbol: rec.bench_symbol ?? null,
    bench_return: rec.bench_return ?? null,
    quality_score: qs,
    details_json: rec.details ? JSON.stringify(rec.details) : null,
  });
}

/**
 * 2026-05-30: 과거 outcome row 의 NULL quality_score 일괄 backfill.
 *   recommendation_outcomes ↔ recommendations ↔ reports JOIN 으로 채움.
 *   cleanup-hallucinations.mjs 와 비슷한 retroactive helper.
 */
export function backfillOutcomeQualityScore() {
  const db = openDb();
  const r = db.prepare(`
    UPDATE recommendation_outcomes
    SET quality_score = (
      SELECT r2.quality_score
      FROM recommendations r1 JOIN reports r2 ON r2.id = r1.report_id
      WHERE r1.id = recommendation_outcomes.recommendation_id
    )
    WHERE quality_score IS NULL
  `).run();
  return r.changes;
}

/**
 * 2026-05-30: Karpathy pathway closed loop — 환각 적재 helper.
 *   verify-report.mjs 가 호출. 같은 (ticker, defect_type, llm_value) 조합은 OR IGNORE.
 *   배열로 한꺼번에 받음.
 */
export function saveHallucinationHistory(reportId, defects = []) {
  if (!Array.isArray(defects) || defects.length === 0) return 0;
  const db = openDb();
  const detectedAt = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO hallucination_history
      (report_id, detected_at, ticker, defect_type, llm_value, correct_value, severity, details_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  let n = 0;
  const txn = db.transaction(() => {
    for (const d of defects) {
      if (!d?.defect_type) continue;
      stmt.run(
        reportId, detectedAt,
        d.ticker ?? null, d.defect_type,
        d.llm_value ?? null, d.correct_value ?? null,
        d.severity ?? 'medium',
        d.details ? JSON.stringify(d.details) : null,
      );
      n++;
    }
  });
  txn();
  return n;
}

/**
 * 다음 보고서 prompt 에 anti-pattern inject 용. 최근 7일 환각 list 반환.
 *   같은 (ticker, defect_type, llm_value) 조합 중복 제거.
 *   injected_count 증가 (학습 추적용).
 */
export function getRecentHallucinationsForPromptInject(days = 7, maxItems = 15) {
  const db = openDb();
  const rows = db.prepare(`
    SELECT id, ticker, defect_type, llm_value, correct_value, severity, COUNT(*) repeat_count
    FROM hallucination_history
    WHERE datetime(detected_at) >= datetime('now', '-' || ? || ' days')
      -- 2026-06-17: harness_* 는 하네스가 결정론적으로 자동수정하므로 모델에 재학습시킬 필요 없음.
      --   inject 예산(15슬롯)을 실제 escape 한 환각에 집중시키기 위해 제외 (check-stall 트렌드도 동일 제외).
      AND defect_type NOT LIKE 'harness_%'
      -- 2026-08-22: cascade_* 는 *다른 표면*(뉴스 cascade 분석)의 결함이다. 보고서 프롬프트에
      --   넣으면 두 가지가 잘못된다: ① 보고서 모델에게 상관없는 걸 가르친다
      --   ② 15슬롯 예산을 최신순으로 채우므로 보고서 관련 환각을 밀어낸다.
      --   실제로 수확 직후 20건이 한꺼번에 들어와 예산을 통째로 먹을 뻔했다.
      --   적재는 유지한다 — 추세·모니터용이고, 주입은 해당 표면의 프롬프트가 따로 한다.
      AND defect_type NOT LIKE 'cascade_%'
    GROUP BY ticker, defect_type, llm_value
    ORDER BY MAX(detected_at) DESC, repeat_count DESC
    LIMIT ?
  `).all(days, maxItems);
  // injected_count 증가 (해당 group 의 모든 row)
  for (const r of rows) {
    db.prepare(`
      UPDATE hallucination_history
      SET injected_count = injected_count + 1
      WHERE COALESCE(ticker,'') = COALESCE(?,'') AND defect_type = ? AND COALESCE(llm_value,'') = COALESCE(?,'')
        AND datetime(detected_at) >= datetime('now', '-' || ? || ' days')
    `).run(r.ticker, r.defect_type, r.llm_value, days);
  }
  return rows;
}

/**
 * 2026-07-03: shadow 룰 발화 저장 — 전향 연구 파이프라인 (eval-shadow-rules 가 소비).
 *   hits: [{ticker, ruleId, side, price, reason}]
 */
// ── ETF SO 스냅샷 (2026-07-04) ─────────────────────────────────────────────────
export function saveEtfSoSnapshots(rows) {
  if (!Array.isArray(rows) || !rows.length) return 0;
  const db = openDb();
  const stmt = db.prepare(`INSERT OR REPLACE INTO etf_so_snapshots (ticker, date, shares_out, price) VALUES (?, ?, ?, ?)`);
  let n = 0;
  db.transaction(() => {
    for (const r of rows) {
      if (!r?.ticker || !r?.date || !Number.isFinite(r.sharesOut)) continue;
      stmt.run(r.ticker, r.date, Math.round(r.sharesOut), Number.isFinite(r.price) ? r.price : null);
      n++;
    }
  })();
  return n;
}

// ETF별 창설/상환 추정: 최신 스냅샷 대비 lookback 내 가장 오래된 스냅샷과의 ΔSO × 현재가.
// 반환 [{ticker, days, dSharesPct, flowUsd, price, asOf}] — 스냅샷 2개 미만 ETF 는 제외.
export function getEtfSoFlows(lookbackDays = 7) {
  const db = openDb();
  const tickers = db.prepare(`SELECT DISTINCT ticker FROM etf_so_snapshots`).all().map((r) => r.ticker);
  const out = [];
  for (const tk of tickers) {
    const latest = db.prepare(`SELECT date, shares_out, price FROM etf_so_snapshots WHERE ticker=? ORDER BY date DESC LIMIT 1`).get(tk);
    if (!latest) continue;
    const base = db.prepare(`SELECT date, shares_out FROM etf_so_snapshots WHERE ticker=? AND date < ? AND date >= date(?, '-' || ? || ' days') ORDER BY date ASC LIMIT 1`)
      .get(tk, latest.date, latest.date, lookbackDays);
    if (!base || !base.shares_out) continue;
    const dShares = latest.shares_out - base.shares_out;
    out.push({
      ticker: tk,
      days: Math.round((new Date(latest.date) - new Date(base.date)) / 86400000),
      dSharesPct: +(dShares / base.shares_out * 100).toFixed(2),
      flowUsd: latest.price != null ? Math.round(dShares * latest.price) : null,
      price: latest.price,
      asOf: latest.date,
    });
  }
  return out.sort((a, b) => Math.abs(b.flowUsd ?? 0) - Math.abs(a.flowUsd ?? 0));
}

export function saveShadowHits(reportId, hits) {
  if (!Array.isArray(hits) || !hits.length) return 0;
  const db = openDb();
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO shadow_hits (report_id, generated_at, ticker, rule_id, side, price_at_hit, reason)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const now = new Date().toISOString();
  let n = 0;
  const txn = db.transaction(() => {
    for (const h of hits) {
      if (!h?.ticker || !h?.ruleId) continue;
      stmt.run(reportId, now, h.ticker, h.ruleId, h.side ?? 'buy', h.price ?? null, (h.reason ?? '').slice(0, 200));
      n++;
    }
  });
  txn();
  return n;
}

/**
 * 2026-06-17: per-model 결함률 — hallucination_history ⋈ reports.model. "모델 효과" 측정용(CLAUDE.md 약속 이행).
 *   harness_* 제외(결정론 자동수정이라 모델 품질과 무관). days 내 모델별 보고서수·escape결함수·결함/보고서.
 *   단일 모델 프로덕션이어도 지금부터 baseline 누적 → 2번째 모델 도입 시 즉시 A/B 비교 가능.
 */
export function getModelDefectRates(days = 30) {
  const db = openDb();
  try {
    const reports = db.prepare(`
      SELECT COALESCE(model, 'unknown') model, COUNT(*) reports
      FROM reports WHERE datetime(generated_at) >= datetime('now', '-' || ? || ' days') GROUP BY model
    `).all(days);
    const defects = db.prepare(`
      SELECT COALESCE(r.model, 'unknown') model, COUNT(*) defects
      FROM hallucination_history h JOIN reports r ON h.report_id = r.id
      WHERE datetime(h.detected_at) >= datetime('now', '-' || ? || ' days') AND h.defect_type NOT LIKE 'harness_%'
      GROUP BY r.model
    `).all(days);
    const dMap = new Map(defects.map((d) => [d.model, d.defects]));
    return reports
      .map((r) => ({ model: r.model, reports: r.reports, defects: dMap.get(r.model) ?? 0,
        defectsPerReport: +((dMap.get(r.model) ?? 0) / Math.max(r.reports, 1)).toFixed(2) }))
      .sort((a, b) => b.reports - a.reports);
  } catch (e) { console.warn('getModelDefectRates 실패:', e.message); return []; }
}

/**
 * 2026-05-29: 매도 추천 적재 — Karpathy pathway closed loop 의 source.
 * tune-sell-rules.mjs 가 sell_outcomes 평가 후 룰 임계값 자동 조정.
 */
export function saveSellRecommendations(reportId, generatedAt, sellRecs = []) {
  const db = openDb();
  const parseAmount = (s) => {
    if (s == null) return null;
    if (typeof s === 'number') return s;
    const m = String(s).replace(/[$₩€,\s]/g, '').match(/\d+(\.\d+)?/);
    return m ? parseFloat(m[0]) : null;
  };
  const insert = db.prepare(`
    INSERT INTO sell_recommendations
      (id, report_id, generated_at, ticker, market, sector, sell_type, urgency, score,
       current_price, entry_price, target, stop_loss, pnl_pct, held_days, rationale, evaluate_after)
    VALUES (@id, @report_id, @generated_at, @ticker, @market, @sector, @sell_type, @urgency, @score,
            @current_price, @entry_price, @target, @stop_loss, @pnl_pct, @held_days, @rationale, @evaluate_after)
    ON CONFLICT(id) DO UPDATE SET
      sell_type = excluded.sell_type,
      urgency = excluded.urgency,
      score = excluded.score,
      rationale = excluded.rationale,
      current_price = excluded.current_price,
      pnl_pct = excluded.pnl_pct,
      held_days = excluded.held_days
  `);
  const evalAfter = new Date(new Date(generatedAt).getTime() + 14 * 86400000).toISOString();
  const sessionTag = reportId.split(':').slice(0, 2).join(':');
  // 2026-06-04: 매도추천 나간 종목 = 보유 종료 → 해당 매수추천의 outcome 을 'sold' 로 마감.
  //   (이전엔 안 닫아서 still_holding 으로 남아 매 보고서 재-매도추천 + "매수했던 목록" 과다 누적)
  // 종목당 *모든* open 매수추천 (여러 보고서가 같은 ticker 매수추천 → 전부 닫아야 보유목록서 빠짐)
  // 2026-09-04: **매도 시각보다 앞선 매수만** 마감한다.
  //   종전에는 시각을 보지 않아, 매도추천 뒤에 새로 나온 매수추천까지 그 매도로 닫혔다.
  //   실측 — 005380.KS 06-03 추천이 05-29 매도로 닫혀 청산이 추천보다 5.2일 앞섰다.
  //   사지도 않은 것을 그 전에 판 기록이 되고, OHLC 구간이 음수라 Yahoo 가 HTTP 400 을 준다.
  //   그 결과 손익이 영영 안 채워진다(실측 126건).
  //   그리고 **하루는 지나야** 손익을 낼 수 있다 — 같은 날 마감은 거래일이 0이라 계산할 값이 없다.
  //   그런 건은 닫지 않고 다음 회차로 넘긴다. 잘못 닫는 것보다 열어 두는 편이 낫다.
  const findAllOpenBuy = db.prepare(`
    SELECT r.id FROM recommendations r
    WHERE r.ticker = ? AND r.action = 'buy'
      AND datetime(r.generated_at) <= datetime(?, '-1 day')
      AND r.id NOT IN (SELECT recommendation_id FROM recommendation_outcomes WHERE outcome IN ('sold','hit_target','stop_loss'))
  `);
  // 2026-06-05: 'sold' 마감에도 quality_score 배선(이전 누락 → 100% NULL 원인 中 하나).
  const closeOutcome = db.prepare(`
    INSERT INTO recommendation_outcomes (recommendation_id, evaluated_at, price_at_eval, outcome, pnl_pct, quality_score, details_json)
    VALUES (?, ?, ?, 'sold', ?, ?, ?)
    ON CONFLICT(recommendation_id, evaluated_at) DO UPDATE SET outcome='sold', pnl_pct=excluded.pnl_pct, quality_score=excluded.quality_score
  `);
  let n = 0;
  const txn = db.transaction((rows) => {
    for (const c of rows) {
      if (!c?.ticker) continue;
      // 보유 종료 마감 — 해당 ticker 의 모든 open 매수추천을 'sold' 로
      // 2026-08-20: 종전에는 매도추천 객체의 pnlPct 하나를 이 종목의 열린 매수추천 전부에 복사했다.
      //   진입가가 서로 다른데 같은 손익이 들어갔다(실측: NVDA -0.3% → 진입가 32종 77건, 그런 그룹 84개).
      //   게다가 여기서는 OHLC 를 조회하지 않으므로 그 진입가에 실제로 체결됐는지도 알 수 없다
      //   (sold 976건 전부 low_seen NULL). 그래서 손익 통계가 측정이 아니라 추정이었다.
      //
      //   마감 자체는 유지한다 — 안 닫으면 still_holding 으로 남아 매 보고서가 재-매도추천을 낸다.
      //   다만 '검증 전에는 손익을 주장하지 않는다': pnl 은 NULL 로 두고 미검증으로 표시한다.
      //   evaluate-recommendations 가 OHLC 로 체결을 확인한 뒤 건별 진입가로 채운다.
      try {
        for (const open of findAllOpenBuy.all(c.ticker, generatedAt)) {
          closeOutcome.run(open.id, generatedAt, parseAmount(c.currentPrice), null, null,
            JSON.stringify({
              closedBy: 'sell-recommendation', reportId,
              sellType: c.sellType ?? c.ruleId ?? null,
              verified: false,                                   // ← 평가기가 이걸 보고 집어간다
              exitPrice: parseAmount(c.currentPrice) ?? null,    // 청산가(검증 시 손익 계산에 쓴다)
              sellEnginePnlPct: c.pnlPct ?? null,                // 참고용 — 매도엔진의 값. 통계엔 안 쓴다
            }));
        }
      } catch { /* non-fatal */ }
      insert.run({
        id: `${sessionTag}:${c.ticker}`,
        report_id: reportId,
        generated_at: generatedAt,
        ticker: c.ticker,
        market: c.market ?? null,
        sector: c.sector ?? null,
        sell_type: c.sellType ?? c.ruleId ?? null,
        urgency: c.urgency ?? null,
        score: c.score ?? null,
        current_price: parseAmount(c.currentPrice),
        entry_price: parseAmount(c.entryPrice),
        target: parseAmount(c.target),
        stop_loss: parseAmount(c.stopLoss),
        pnl_pct: c.pnlPct ?? null,
        held_days: c.heldDays ?? null,
        rationale: c.rationale ?? c.reason ?? null,
        evaluate_after: evalAfter,
      });
      n++;
    }
  });
  txn(sellRecs);
  return n;
}

/**
 * 2026-05-29: 매수 candidate scoring 적재 — top 30 + 룰별 score breakdown.
 * 사후 분석 (어떤 카테고리가 hit 에 기여) + tune-buy-rules.mjs 가 활용.
 */
export function saveBuyCandidates(reportId, generatedAt, candidates = [], selectedTickers = new Set()) {
  const db = openDb();
  const insert = db.prepare(`
    INSERT INTO buy_candidates
      (id, report_id, generated_at, ticker, market, sector, rank, total_score, selected, matched_rules, category_scores)
    VALUES (@id, @report_id, @generated_at, @ticker, @market, @sector, @rank, @total_score, @selected, @matched_rules, @category_scores)
    ON CONFLICT(id) DO UPDATE SET
      rank = excluded.rank,
      total_score = excluded.total_score,
      selected = excluded.selected,
      matched_rules = excluded.matched_rules,
      category_scores = excluded.category_scores
  `);
  const sessionTag = reportId.split(':').slice(0, 2).join(':');
  let n = 0;
  const txn = db.transaction((rows) => {
    rows.forEach((c, idx) => {
      if (!c?.ticker) return;
      const categoryScores = {};
      const matchedRules = (c.reasons ?? []).map(r => ({
        ruleId: r.ruleId, score: r.score, reason: r.reason,
        category: r.category ?? null,
      }));
      // category 별 score 합산 — reasons 에 category 가 없으면 ruleId prefix 로 추측
      for (const m of matchedRules) {
        const cat = m.category ?? (m.ruleId?.split('_')[0]) ?? 'unknown';
        categoryScores[cat] = (categoryScores[cat] ?? 0) + (m.score ?? 0);
      }
      insert.run({
        id: `${sessionTag}:${c.ticker}`,
        report_id: reportId,
        generated_at: generatedAt,
        ticker: c.ticker,
        market: c.market ?? null,
        sector: c.sector ?? null,
        rank: idx + 1,
        total_score: c.stage1Score ?? 0,
        selected: selectedTickers.has(c.ticker) ? 1 : 0,
        matched_rules: JSON.stringify(matchedRules),
        category_scores: JSON.stringify(categoryScores),
      });
      n++;
    });
  });
  txn(candidates);
  return n;
}

/** 매도 outcome 한 건 저장 (tune-sell-rules.mjs 가 사용). */
export function saveSellOutcome(row) {
  const db = openDb();
  db.prepare(`
    INSERT INTO sell_outcomes
      (sell_rec_id, evaluated_at, price_at_eval, price_delta_pct, outcome, ohlc_days, high_seen, low_seen)
    VALUES (@sell_rec_id, @evaluated_at, @price_at_eval, @price_delta_pct, @outcome, @ohlc_days, @high_seen, @low_seen)
    ON CONFLICT(sell_rec_id, evaluated_at) DO UPDATE SET
      price_at_eval = excluded.price_at_eval,
      price_delta_pct = excluded.price_delta_pct,
      outcome = excluded.outcome,
      high_seen = excluded.high_seen,
      low_seen = excluded.low_seen
  `).run({
    sell_rec_id: row.sell_rec_id,
    evaluated_at: row.evaluated_at ?? new Date().toISOString(),
    price_at_eval: row.price_at_eval ?? null,
    price_delta_pct: row.price_delta_pct ?? null,
    outcome: row.outcome,
    ohlc_days: row.ohlc_days ?? null,
    high_seen: row.high_seen ?? null,
    low_seen: row.low_seen ?? null,
  });
}

/** 평가 대기 (overdue) 추천 목록 — 14일 경과 + outcome 아직 없는 것. */
export function getOverdueRecommendations(asOf = new Date().toISOString()) {
  const db = openDb();
  return db.prepare(`
    SELECT r.*
    FROM recommendations r
    LEFT JOIN recommendation_outcomes o ON o.recommendation_id = r.id
    WHERE r.evaluate_after <= ?
      AND o.id IS NULL
    ORDER BY r.evaluate_after ASC
  `).all(asOf);
}

/**
 * 체결이 검증되지 않은 outcome + 그 추천. 2026-08-20 신설.
 *
 * saveSellRecommendations 는 매도추천이 나오면 매수추천을 'sold' 로 마감하는데
 * OHLC 를 조회하지 않는다 — 그래서 진입가에 실제로 체결됐는지 알 수 없다(low_seen NULL).
 * getOverdueRecommendations 는 `o.id IS NULL` 이라 이미 닫힌 행을 영원히 건너뛴다.
 * 그 결과 전체의 73%(976건)가 검증 없이 손익을 갖고 있었다.
 *
 * 여기서는 '손익을 주장하는데 근거(low_seen)가 없는' 행을 골라 평가기에 넘긴다.
 * 평가기가 OHLC 로 체결 여부를 판정하고 건별 진입가로 손익을 다시 쓴다.
 */
export function getUnverifiedOutcomes(limit = 0) {
  const db = openDb();
  return db.prepare(UNVERIFIED_SQL(limit)).all();
}

// OHLC 없음 시도 결과만 details_json 에 기록
export function markVerifyNoOhlc({ recommendationId, evaluatedAt, details }) {
  const db = openDb();
  const detailsJson = typeof details === 'string' ? details : JSON.stringify(details ?? {});
  return db.prepare(`
    UPDATE recommendation_outcomes
    SET details_json = @details
    WHERE recommendation_id = @id AND evaluated_at = @at
  `).run({ id: recommendationId, at: evaluatedAt, details: detailsJson });
}

/** 검증된 결과로 기존 outcome 을 갱신한다(재평가). */
export function updateVerifiedOutcome({ recommendationId, evaluatedAt, outcome, pnlPct, lowSeen, highSeen, ohlcDays, details }) {
  const db = openDb();
  return db.prepare(`
    UPDATE recommendation_outcomes
       SET outcome = @outcome, pnl_pct = @pnl, low_seen = @low, high_seen = @high,
           ohlc_days = @days, details_json = @details
     WHERE recommendation_id = @id AND evaluated_at = @at`).run({
    id: recommendationId, at: evaluatedAt, outcome, pnl: pnlPct ?? null,
    low: lowSeen ?? null, high: highSeen ?? null, days: ohlcDays ?? null,
    details: details ?? null,
  }).changes;
}

/** 전체 추천 (14d 윈도우 무시) — 조기 baseline 측정용. */
export function getAllRecommendationsForEval() {
  const db = openDb();
  return db.prepare(`
    SELECT r.*
    FROM recommendations r
    LEFT JOIN recommendation_outcomes o ON o.recommendation_id = r.id
    WHERE o.id IS NULL
    ORDER BY r.generated_at ASC
  `).all();
}

/** ticker 별 outcome 통계 — Phase 1 컬링/가중치 결정용. */
export function getTickerStats() {
  const db = openDb();
  return db.prepare(`
    SELECT r.ticker,
           COUNT(o.id)                                                   AS evaluated,
           SUM(CASE WHEN o.outcome='hit_target'    THEN 1 ELSE 0 END)    AS hits,
           SUM(CASE WHEN o.outcome='stop_loss'     THEN 1 ELSE 0 END)    AS stops,
           SUM(CASE WHEN o.outcome='not_entered'   THEN 1 ELSE 0 END)    AS skipped,
           SUM(CASE WHEN o.outcome='still_holding' THEN 1 ELSE 0 END)    AS holding,
           ROUND(AVG(o.pnl_pct), 2)                                      AS avg_pnl,
           ROUND(AVG(CASE WHEN o.outcome ${sqlIn(REALIZED)}
                          THEN o.pnl_pct END), 2)                        AS realized_pnl,
           MIN(r.generated_at)                                            AS first_seen,
           MAX(r.generated_at)                                            AS last_seen,
           COUNT(DISTINCT r.id)                                           AS total_recs
    FROM recommendations r
    LEFT JOIN recommendation_outcomes o ON o.recommendation_id = r.id
    GROUP BY r.ticker
    HAVING total_recs > 0
    ORDER BY evaluated DESC, hits DESC
  `).all();
}

/**
 * Ticker 별 NE / hit 패턴 + entry 부족분 — 환각 prevention prompt feedback 용.
 * "이 ticker는 entry 너무 낮게 잡음, X% 올려야 함" 같은 cue 를 LLM 에 주입.
 */
// 2026-06-12: earlyWarning F&G 급랭(변화율) 입력 — 12h~7d 전 US F&G 직전값.
//   6/5~6/10 급락 때 F&G 42→27 (절대 임계 ≤20 미달로 침묵) — 변화 속도가 신호였음.
export function getPreviousFearGreedScore(hoursMin = 12, daysMax = 7) {
  const db = openDb();
  const row = db.prepare(`
    SELECT score FROM fg_archive
    WHERE country='us'
      AND datetime(captured_at) <= datetime('now', '-' || ? || ' hours')
      AND datetime(captured_at) >= datetime('now', '-' || ? || ' days')
    ORDER BY captured_at DESC LIMIT 1
  `).get(hoursMin, daysMax);
  return row?.score ?? null;
}

export function getEntryFeedbackStats() {
  const db = openDb();
  return db.prepare(`
    SELECT r.ticker,
      COUNT(*) AS total,
      SUM(CASE WHEN o.outcome='hit_target' THEN 1 ELSE 0 END) AS hits,
      SUM(CASE WHEN o.outcome='not_entered' THEN 1 ELSE 0 END) AS ne,
      SUM(CASE WHEN o.outcome='stop_loss' THEN 1 ELSE 0 END) AS stops,
      ROUND(AVG(CASE WHEN o.outcome='not_entered' THEN r.entry_high END), 2) AS avg_ne_entry,
      ROUND(AVG(CASE WHEN o.outcome='not_entered' THEN o.price_at_eval END), 2) AS avg_ne_actual,
      ROUND(AVG(CASE WHEN o.outcome='hit_target' THEN r.entry_high END), 2) AS avg_hit_entry
    FROM recommendations r
    JOIN recommendation_outcomes o ON o.recommendation_id = r.id
    WHERE r.action = 'buy'
      AND datetime(o.evaluated_at) >= datetime('now', '-30 days')
    GROUP BY r.ticker
    HAVING total >= 3
    ORDER BY ne DESC
    LIMIT 20
  `).all();
}

/** 요약 통계. */
export function getSummary() {
  const db = openDb();
  const reports     = db.prepare('SELECT COUNT(*) as n FROM reports').get().n;
  const snapshots   = db.prepare('SELECT COUNT(*) as n FROM endpoint_snapshots').get().n;
  const recs        = db.prepare('SELECT COUNT(*) as n FROM recommendations').get().n;
  const outcomes    = db.prepare('SELECT COUNT(*) as n FROM recommendation_outcomes').get().n;
  const pending     = db.prepare("SELECT COUNT(*) as n FROM recommendations r LEFT JOIN recommendation_outcomes o ON o.recommendation_id = r.id WHERE r.evaluate_after > datetime('now') AND o.id IS NULL").get().n;
  const overdue     = db.prepare("SELECT COUNT(*) as n FROM recommendations r LEFT JOIN recommendation_outcomes o ON o.recommendation_id = r.id WHERE r.evaluate_after <= datetime('now') AND o.id IS NULL").get().n;
  const byOutcome   = db.prepare("SELECT outcome, COUNT(*) as n FROM recommendation_outcomes GROUP BY outcome").all();
  const byEndpoint  = db.prepare("SELECT endpoint, COUNT(*) as n FROM endpoint_snapshots GROUP BY endpoint ORDER BY n DESC").all();
  return { reports, snapshots, recs, outcomes, pending, overdue, byOutcome, byEndpoint };
}

// ── 모니터 관측 적재 (2026-06-16: monitor-deep.mjs 가 호출). 한 run = run_id 1개 + 플래그/probe N행. ──
//   전향적 연구용 append-only. summary 와 detail 을 1 트랜잭션으로 적재.
export function saveMonitorObservation({ runId, observedAt, base, authState, renderFlags = [], probes = [], durationMs = null, ok = true }) {
  const db = openDb();
  const ts = observedAt ?? new Date().toISOString();
  const highFlags = renderFlags.filter((f) => f.severity === 'high').length;
  const totalFlags = renderFlags.reduce((a, f) => a + (f.severity === 'low' ? 0 : 1), 0);
  const probesError = probes.filter((p) => p.verdict === 'error').length;
  const tx = db.transaction(() => {
    db.prepare(`INSERT OR REPLACE INTO monitor_runs
      (run_id, observed_at, base, auth_state, pages_audited, total_flags, high_flags, probes_run, probes_error, duration_ms, ok)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(runId, ts, base ?? null, authState ?? null,
        new Set(renderFlags.map((f) => f.page)).size, totalFlags, highFlags, probes.length, probesError, durationMs, ok ? 1 : 0);
    const ins = db.prepare(`INSERT INTO render_audit_log (run_id, observed_at, page, tab, detector, severity, count, sample)
      VALUES (?,?,?,?,?,?,?,?)`);
    for (const f of renderFlags) ins.run(runId, ts, f.page, f.tab ?? null, f.detector, f.severity, f.count ?? 1, (f.sample ?? '').slice(0, 200));
    const insP = db.prepare(`INSERT INTO accuracy_probe_log (run_id, observed_at, metric, our_value, source_value, source_name, delta, tolerance, verdict, detail)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    for (const p of probes) insP.run(runId, ts, p.metric, p.our ?? null, p.source ?? null, p.sourceName ?? null, p.delta ?? null, p.tolerance ?? null, p.verdict, (p.detail ?? '').slice(0, 200));
  });
  tx();
  return { runId, totalFlags, highFlags, probesError };
}

// 최신 deep-monitor run 요약 (session-spotcheck 가 surface). 없으면 null.
export function getLatestMonitorRun() {
  const db = openDb();
  return db.prepare('SELECT * FROM monitor_runs ORDER BY observed_at DESC LIMIT 1').get() ?? null;
}

// ── 쇼츠 중복 편성 방지 (2026-09-03) ─────────────────────────────────────────────

/** 이슈 키를 비교 가능한 형태로 — 공백·기호를 걷어내고 소문자로. */
export function normalizeIssueKey(k) {
  return String(k ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** 최근 `hours` 시간 안에 이미 쇼츠로 나간 이슈 키 집합. */
/**
 * 영상 성적을 적어 둔다(2026-09-06 사용자 "조회수 안나오는 주제들은 하지마").
 *
 * 지금까지 발행만 기록하고 성적은 한 번도 되읽지 않았다 — 그러면 "어떤 주제가 낫다" 는 말이
 * 전부 짐작이 된다. 조회수는 시간이 지나며 오르므로 **볼 때마다 한 줄씩** 쌓아 둔다.
 */
/**
 * subs_gained 컬럼 보장. 2026-09-18 신설.
 *   왜 필요한가(실측): 소재별로 **조회수는 거의 안 갈리는데 구독은 크게 갈린다**.
 *   정치갈등 상위편이 1,000뷰당 5.4명인데, 98편 중 57편은 1,000회를 넘겨도 구독 0명이다.
 *   조회수만 보고 편성하면 구독을 만드는 소재를 밀어내게 된다.
 *   구독은 한 번 얻으면 남는 자산이라 사이트 유입 관점에서도 조회수보다 낫다.
 */
function ensureSubsColumn(db) {
  const cols = db.prepare('PRAGMA table_info(shorts_stats)').all().map((c) => c.name);
  if (!cols.includes('subs_gained')) db.exec('ALTER TABLE shorts_stats ADD COLUMN subs_gained INTEGER');
}

// 2026-09-26: 첫 순간 안 넘기고 본 비율(engagedViews/views)·평균 시청% — 쇼츠 조회수와 상관 0.56(실측).
function ensureEngagedColumns(db) {
  const cols = db.prepare('PRAGMA table_info(shorts_stats)').all().map((c) => c.name);
  if (!cols.includes('engaged_ratio')) db.exec('ALTER TABLE shorts_stats ADD COLUMN engaged_ratio REAL');
  if (!cols.includes('avg_view_pct')) db.exec('ALTER TABLE shorts_stats ADD COLUMN avg_view_pct REAL');
}

export function recordShortsStats(rows) {
  const db = openDb();
  ensureStatsTable(db);
  ensureSubsColumn(db);
  ensureEngagedColumns(db);
  const ins = db.prepare(
    `INSERT OR REPLACE INTO shorts_stats (video_id, checked_at, views, likes, age_hours, title, privacy, subs_gained, engaged_ratio, avg_view_pct)
     VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const now = new Date().toISOString();
  const tx = db.transaction((list) => {
    for (const r of list) ins.run(r.id, now, r.views, r.likes, r.ageHours, r.title ?? null, r.privacy ?? null,
      Number.isFinite(r.subs) ? r.subs : null,
      Number.isFinite(r.engagedRatio) ? r.engagedRatio : null, Number.isFinite(r.avgViewPct) ? r.avgViewPct : null);
  });
  tx(rows ?? []);
  return (rows ?? []).length;
}

function ensureStatsTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS shorts_stats (
    video_id TEXT NOT NULL, checked_at TEXT NOT NULL,
    views INTEGER, likes INTEGER, age_hours REAL,
    PRIMARY KEY (video_id, checked_at))`);
  // 제목을 같이 둔다. 갈래는 제목만 있으면 알 수 있으므로 **편성 원장에 기대지 않는다** —
  //   원장이 생기기 전에 올린 편들(전남대 산학연 3편 등)이 성적 판단에서 빠지고 있었다.
  const cols = db.prepare('PRAGMA table_info(shorts_stats)').all().map((c) => c.name);
  if (!cols.includes('title')) db.exec('ALTER TABLE shorts_stats ADD COLUMN title TEXT');
  if (!cols.includes('privacy')) db.exec('ALTER TABLE shorts_stats ADD COLUMN privacy TEXT');
}

/**
 * 발행분의 최신 성적. 조회수는 노출이 비슷해 잘 안 갈리고(실측 1157~1574),
 * **좋아요율**이 25배까지 갈린다(0.08%~1.97%). 판단은 반응률로 한다.
 *
 * 영상마다 **가장 최근 관측만** 쓴다 — 같은 영상을 여러 번 재면 중복으로 세어진다.
 * 너무 어린 영상은 뺀다(쇼츠는 몇 시간 뒤에야 노출이 붙는다 — 6.8시간짜리가 10회였다).
 */
export function shortsPerformance({ minAgeHours = 8 } = {}) {
  const db = openDb();
  ensureStatsTable(db);
  ensureSubsColumn(db);
  // 원장(shorts_published)에 기대지 않는다 — 그게 생기기 전 편들이 통째로 빠졌다.
  //   공개 상태인 것만 본다(내린 편은 성적을 볼 이유가 없다).
  return db.prepare(`
    SELECT s.video_id, s.title AS headline, s.views, s.likes, s.age_hours, s.subs_gained AS subs
      FROM (SELECT video_id, MAX(checked_at) AS mx FROM shorts_stats GROUP BY video_id) t
      JOIN shorts_stats s ON s.video_id = t.video_id AND s.checked_at = t.mx
     WHERE s.age_hours >= ? AND s.views > 0 AND s.title IS NOT NULL
       AND (s.privacy IS NULL OR s.privacy = 'public')`).all(minAgeHours);
}


/**
 * 최근에 낸 **기사 제목**들. 키워드만으로는 같은 사건이 다른 키워드로 다시 나간다
 * (2026-09-05: 12:00 "아파트" 로 낸 기사가 16:00 "홍지선" 으로 다시 1순위가 됐다).
 */
/**
 * 잘못 나가서 **내린** 편을 표시한다.
 *
 * 2026-09-05: 오늘 세 편을 비공개로 돌렸는데 원장에는 발행으로 남아 있었다.
 *   그래서 백필이 "7편 냈다" 고 세어 메울 필요가 없다고 판단했다 — 실제 공개는 4편이었다.
 *   낸 것과 남아 있는 것은 다르다.
 */
export function markShortsRetracted(videoId, reason = null) {
  const db = openDb();
  ensureRetractedColumn(db);
  return db.prepare(
    'UPDATE shorts_published SET retracted_at = ?, retract_reason = ? WHERE video_id = ?',
  ).run(new Date().toISOString(), reason ? String(reason).slice(0, 300) : null, videoId).changes;
}

/** 옛 DB 에도 열을 붙인다. 마이그레이션을 따로 돌리게 하면 잊는다. */
function ensureRetractedColumn(db) {
  const cols = db.prepare('PRAGMA table_info(shorts_published)').all().map((c) => c.name);
  if (!cols.includes('retracted_at')) db.exec('ALTER TABLE shorts_published ADD COLUMN retracted_at TEXT');
  if (!cols.includes('retract_reason')) db.exec('ALTER TABLE shorts_published ADD COLUMN retract_reason TEXT');
}

/** 오늘(KST) **살아 있는** 발행 편수. 내린 것은 세지 않는다. */
export function shortsLiveCountSince(sinceIso) {
  const db = openDb();
  ensureRetractedColumn(db);
  return db.prepare(
    `SELECT COUNT(*) n FROM shorts_published
      WHERE datetime(published_at) >= datetime(?) AND retracted_at IS NULL`,
  ).get(sinceIso).n;
}

/**
 * 브리핑은 한 편에 뉴스가 넷인데 **제목 한 줄만** 남겼다.
 *   그래서 어제 16:00 편의 두 번째 장면이던 "李대통령 프랑스 국빈방문" 이
 *   오늘 09:00 에 제목으로 다시 나갔다(0Sx7P7FhWtY, 내렸다).
 *   중복 검사가 못 보는 것은 없는 것과 같다 — 그 편이 다룬 **모든** 헤드라인을 남긴다.
 */
function ensureHeadlinesColumn(db) {
  const cols = db.prepare('PRAGMA table_info(shorts_published)').all().map((c) => c.name);
  if (!cols.includes('headlines_json')) {
    db.exec('ALTER TABLE shorts_published ADD COLUMN headlines_json TEXT');
  }
}

/**
 * hooks_json 컬럼 보장. 2026-09-18 신설.
 *   이 편이 **실제로 뭐라고 말했는지**(대본 훅)를 남긴다. 헤드라인만으로는 블로그 글이
 *   "제목 나열" 이 되고, 그건 검색에서 얇은 글로 강등되는 바로 그 모양이다.
 *   훅은 우리가 직접 쓴 문장이라 글의 알맹이가 된다. meta.json 은 회차마다 덮어써서 남지 않는다.
 */
function ensureHooksColumn(db) {
  const cols = db.prepare('PRAGMA table_info(shorts_published)').all().map((c) => c.name);
  if (!cols.includes('hooks_json')) db.exec('ALTER TABLE shorts_published ADD COLUMN hooks_json TEXT');
}

/**
 * bodies_json 컬럼 보장. (2026-09-20 신설)
 *
 * 왜: 쇼츠를 글로 풀 때 **재료가 훅밖에 없었다.** 훅은 화면에 띄우는 12자짜리 문구라
 *   그걸 문단으로 펴 봐야 알맹이가 200~300자다. 그래서 쇼츠 블로그 글이 품질 관문
 *   (최소 500자·정형구 50%)을 **한 번도 통과하지 못했다** — 2026-09-18 에 기능을 만든 뒤
 *   지금까지 게시된 쇼츠 글이 0편이다.
 *   make-shorts 는 대본을 쓸 때 기사 본문을 이미 읽는다. 그걸 버리지 말고 남긴다.
 *   지어내서 늘리는 게 아니라 **있는 원문을 더 주는** 것이다.
 */
function ensureBodiesColumn(db) {
  const cols = db.prepare('PRAGMA table_info(shorts_published)').all().map((c) => c.name);
  if (!cols.includes('bodies_json')) db.exec('ALTER TABLE shorts_published ADD COLUMN bodies_json TEXT');
}

/** duration_sec 컬럼 보장(기존 DB 는 없다). idempotent. */
function ensureDurationColumn(db) {
  const cols = db.prepare('PRAGMA table_info(shorts_published)').all().map((c) => c.name);
  if (!cols.includes('duration_sec')) db.exec('ALTER TABLE shorts_published ADD COLUMN duration_sec REAL');
}

export function recentShortsHeadlines(hours = 24) {
  const db = openDb();
  ensureHeadlinesColumn(db);
  const rows = db.prepare(
    `SELECT headline, headlines_json FROM shorts_published
      WHERE datetime(published_at) >= datetime('now', ?)`,
  ).all(`-${Number(hours)} hours`);
  const out = [];
  for (const r of rows) {
    if (r.headline) out.push(r.headline);
    if (!r.headlines_json) continue;
    try { for (const h of JSON.parse(r.headlines_json)) if (h) out.push(h); } catch { /* 깨졌으면 넘어간다 */ }
  }
  return [...new Set(out)];
}

export function recentShortsIssues(hours = 24) {
  const db = openDb();
  const rows = db.prepare(
    `SELECT issue_key FROM shorts_published
      WHERE datetime(published_at) >= datetime('now', ?)`,
  ).all(`-${Number(hours)} hours`);
  return new Set(rows.map((r) => r.issue_key));
}

/**
 * topic 컬럼 보장. (2026-09-24 신설 — 사장님 "다음 주제를 정할 때는 조회수 분석해서 해라")
 * 쇼츠마다 **주제 한 줄**(topic-classify 의 고정 목록 중 하나)을 남긴다. 편성 때 주제별 조회수 성적을
 *   내려면 과거 편의 주제가 있어야 한다. 정규식 categoryOf 는 헤드라인의 46% 를 '기타' 로 못 나눠
 *   성적이 아무 신호도 못 냈다 — 그래서 고를 때 쓴 **같은 분류**를 발행 기록에 붙인다.
 */
// 2026-09-25: 제목 방식(curiosity | headline). 궁금증 제목이 우리 채널에서 통하는지 재려면
//   어느 편이 어떤 제목으로 나갔는지가 있어야 한다. 차례가 아니라 **실제로 나간 방식**을 적는다.
function ensureTitleStyleColumn(db) {
  const cols = db.prepare('PRAGMA table_info(shorts_published)').all().map((c) => c.name);
  if (!cols.includes('title_style')) db.exec('ALTER TABLE shorts_published ADD COLUMN title_style TEXT');
}

function ensureTopicColumn(db) {
  const cols = db.prepare('PRAGMA table_info(shorts_published)').all().map((c) => c.name);
  if (!cols.includes('topic')) db.exec('ALTER TABLE shorts_published ADD COLUMN topic TEXT');
}

/** 주제 성적 계산용 — shorts_stats 관측 + 그 영상의 topic. 내린 영상은 뺀다. */
export function shortsTopicObservations() {
  const db = openDb();
  ensureTopicColumn(db);
  // 2026-09-25 (테크이슈 세션 공지 5항): 새 DB 에선 shorts_stats 표·retracted_at 열이 아직 없어
  //   "no such column: p.retracted_at" 로 조회수 성적 반영이 통째로 빠졌다. 읽기 전에 만든다(없을 때만).
  ensureStatsTable(db);
  ensureRetractedColumn(db);
  ensureEngagedColumns(db);   // 2026-10-09: 주제별 계속 시청(topic-lift topicStay)도 같은 관측으로
  return db.prepare(
    `SELECT s.video_id, s.views, s.age_hours, s.engaged_ratio, s.subs_gained, s.checked_at, p.published_at, p.topic
       FROM shorts_stats s JOIN shorts_published p ON p.video_id = s.video_id
      WHERE p.retracted_at IS NULL`,
  ).all();
}

/** 발행 뒤 주제를 붙인다(분류가 발행보다 늦게 끝나거나, 과거 편을 소급할 때). */
export function setShortsTopic(videoId, topic) {
  const db = openDb();
  ensureTopicColumn(db);
  return db.prepare('UPDATE shorts_published SET topic = ? WHERE video_id = ?').run(topic ?? null, videoId).changes;
}

/** 편성 확정 기록. 렌더가 끝난 뒤에만 부른다 — 실패한 편을 "다뤘다"고 남기면 그 뉴스를 영영 놓친다. */
export function markShortsPublished({ issueKey, headline, videoId = null, headlines = [], durationSec = null, hooks = [], bodies = [], topic = null, titleStyle = null, subCta = null, promo = null, explore = null, trend = null, layout = null, opener = null, motion = null, skeleton = null, arm = null }) {
  const db = openDb();
  ensureTitleStyleColumn(db);
  ensureArmColumn(db);
  // 2026-09-27 구독 권유 A/B — 실제로 붙었는가(1/0). 구독 전환을 나눠 잰다.
  if (!db.prepare('PRAGMA table_info(shorts_published)').all().some((c) => c.name === 'sub_cta')) db.exec('ALTER TABLE shorts_published ADD COLUMN sub_cta INTEGER');
  // 2026-09-30 끝 광고 카드(aisvi|flowvium) — 네 편씩 번갈아(lib/promo-card). 조회·구독을 광고별로 나눠 잰다.
  if (!db.prepare('PRAGMA table_info(shorts_published)').all().some((c) => c.name === 'promo')) db.exec('ALTER TABLE shorts_published ADD COLUMN promo TEXT');
  // 2026-09-30 실험 칸(여섯 편에 한 편, 적게 다룬 주제) — lib/explore-slot.
  if (!db.prepare('PRAGMA table_info(shorts_published)').all().some((c) => c.name === 'explore')) db.exec('ALTER TABLE shorts_published ADD COLUMN explore INTEGER');
  // 2026-10-02 트렌드 칸(스튜디오 트렌드 주제어) — lib/explore-slot trendFor.
  if (!db.prepare('PRAGMA table_info(shorts_published)').all().some((c) => c.name === 'trend')) db.exec('ALTER TABLE shorts_published ADD COLUMN trend INTEGER');
  // 2026-10-03 화면 배분 A/B(classic|zoom) — lib/shorts-layout.
  if (!db.prepare('PRAGMA table_info(shorts_published)').all().some((c) => c.name === 'layout')) db.exec('ALTER TABLE shorts_published ADD COLUMN layout TEXT');
  // 2026-10-11 첫 문장 A/B(anchor|question) — lib/explore-slot openerFor.
  if (!db.prepare('PRAGMA table_info(shorts_published)').all().some((c) => c.name === 'opener')) db.exec('ALTER TABLE shorts_published ADD COLUMN opener TEXT');
  // 2026-10-17 첫 장면 움직임 A/B(push|still) — lib/explore-slot motionFor.
  if (!db.prepare('PRAGMA table_info(shorts_published)').all().some((c) => c.name === 'motion')) db.exec('ALTER TABLE shorts_published ADD COLUMN motion TEXT');
  ensureSkeletonColumn(db);
  ensureHeadlinesColumn(db);
  ensureHooksColumn(db);
  ensureBodiesColumn(db);
  ensureTopicColumn(db);
  // 2026-09-10: 올린 파일의 실제 길이를 남긴다. 유튜브가 보고하는 길이와 대조해
  //   광고 클립 누락·업로드 잘림을 잡는다(로그는 "붙인다" 만 찍고 붙었는지는 안 본다).
  ensureDurationColumn(db);
  // 브리핑은 한 편에 뉴스가 넷이다. **전부 남긴다** — 제목만 남기면 나머지 셋이 다음에 또 나온다.
  const all = [...new Set([headline, ...(headlines ?? [])].filter(Boolean).map((h) => String(h).slice(0, 300)))];
  const hookList = (hooks ?? []).map((h) => String(h ?? '').trim()).filter(Boolean).slice(0, 8);
  // 기사 본문. 글로 풀 때의 재료다 — 훅만으로는 알맹이가 300자를 못 넘는다(위 주석 참고).
  const bodyList = (bodies ?? []).map((b) => String(b ?? '').trim()).filter(Boolean).slice(0, 8);
  db.prepare(
    `INSERT INTO shorts_published (issue_key, headline, video_id, published_at, headlines_json, duration_sec, hooks_json, bodies_json, topic, title_style, sub_cta, promo, explore, trend, layout, opener, motion, skeleton, arm)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(normalizeIssueKey(issueKey), String(headline ?? '').slice(0, 300), videoId,
    new Date().toISOString(), all.length > 1 ? JSON.stringify(all) : null,
    Number.isFinite(durationSec) ? durationSec : null,
    hookList.length ? JSON.stringify(hookList) : null,
    bodyList.length ? JSON.stringify(bodyList) : null,
    topic ? String(topic) : null,
    titleStyle === 'curiosity' || titleStyle === 'headline' ? titleStyle : null,
    subCta === true ? 1 : subCta === false ? 0 : null,
    promo === 'aisvi' || promo === 'flowvium' ? promo : null,
    explore === true ? 1 : explore === false ? 0 : null,
    trend === true ? 1 : trend === false ? 0 : null,
    layout === 'zoom' || layout === 'classic' ? layout : null,
    opener === 'question' || opener === 'anchor' ? opener : null,
    motion === 'push' || motion === 'still' ? motion : null,
    skeleton ? String(skeleton).slice(0, 20) : null,
    arm === 'A' || arm === 'B' ? arm : null);
}

// 2026-11-18 대본 뼈대(lib/shorts-skeleton) — 같은 틀 연속을 피하고 뼈대별 성적을 잰다.
function ensureSkeletonColumn(db) {
  if (!db.prepare('PRAGMA table_info(shorts_published)').all().some((c) => c.name === 'skeleton')) db.exec('ALTER TABLE shorts_published ADD COLUMN skeleton TEXT');
}
/** 최근 쇼츠의 뼈대 id(최신이 앞, 기록 없는 편은 건너뜀). */
export function recentShortsSkeletons(n = 3) {
  const db = openDb();
  ensureSkeletonColumn(db);
  return db.prepare('SELECT skeleton FROM shorts_published WHERE skeleton IS NOT NULL ORDER BY published_at DESC LIMIT ?').all(n).map((r) => r.skeleton);
}

/** 최근 days 일에 낸 쇼츠의 주제별 편수(내린 편 제외). 실험 칸이 '적게 다룬 주제' 를 고를 때 쓴다(2026-09-30). */
export function recentTopicCounts(days = 14) {
  const rows = openDb().prepare(`SELECT topic, COUNT(*) n FROM shorts_published
    WHERE topic IS NOT NULL AND retracted_at IS NULL AND datetime(published_at) >= datetime('now', ?) GROUP BY topic`).all(`-${Number(days)} days`);
  return new Map(rows.map((r) => [r.topic, r.n]));
}

/**
 * 후속 편 판정용 — 최근 `hours` 시간 편 + 최신 조회수 + 그날(KST) 조회 중앙값. (2026-09-27, lib/followup)
 * @returns {{issue_key:string, published_at:string, headline:string, views:number, dayMedian:number}[]}
 */
export function recentEpisodesForFollowup(hours = 72) {
  const db = openDb();
  ensureStatsTable(db);
  ensureRetractedColumn(db);
  const rows = db.prepare(`
    SELECT p.issue_key, p.published_at, p.headline,
           (SELECT s.views FROM shorts_stats s WHERE s.video_id = p.video_id ORDER BY s.checked_at DESC LIMIT 1) views
      FROM shorts_published p
     WHERE p.retracted_at IS NULL AND datetime(p.published_at) >= datetime('now', ?)`).all(`-${Number(hours)} hours`);
  const day = (iso) => new Date(Date.parse(iso) + 9 * 3600e3).toISOString().slice(0, 10);
  const byDay = new Map();
  for (const r of rows) if (Number.isFinite(r.views)) { const d = day(r.published_at); (byDay.get(d) ?? byDay.set(d, []).get(d)).push(r.views); }
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
  return rows.map((r) => ({ ...r, views: r.views ?? 0, dayMedian: med(byDay.get(day(r.published_at)) ?? []) ?? Infinity }));
}

/** 지금까지 낸 쇼츠 편수. 국뽕 앞머리를 편마다 돌리는 씨앗으로 쓴다(무작위 아닌 결정론). */
// 2026-11-27 11/24 변경 A/B 갈래(lib/series-ab) — 뉴스 쇼츠만 A|B, 예비·상시 편은 비운다.
function ensureArmColumn(db) {
  if (!db.prepare('PRAGMA table_info(shorts_published)').all().some((c) => c.name === 'arm')) db.exec('ALTER TABLE shorts_published ADD COLUMN arm TEXT');
}
/** 갈래가 적힌 바로 앞 쇼츠의 갈래(A|B). 없으면 null. */
export function lastShortsArm() {
  const db = openDb(); ensureArmColumn(db);
  return db.prepare("SELECT arm FROM shorts_published WHERE arm IN ('A','B') AND video_id IS NOT NULL ORDER BY published_at DESC LIMIT 1").get()?.arm ?? null;
}
/** 바로 앞 쇼츠의 구성(lib/channel-guide pickCombo 의 prev). 없으면 null. 2026-11-13. */
export function lastShortsCombo() {
  const r = openDb().prepare('SELECT layout, opener, motion FROM shorts_published ORDER BY published_at DESC LIMIT 1').get();
  return r ? { layout: r.layout ?? null, opener: r.opener ?? null, motion: r.motion ?? null } : null;
}

export function shortsPublishedCount() {
  const db = openDb();
  return db.prepare('SELECT COUNT(*) AS n FROM shorts_published').get()?.n ?? 0;
}

// ── 매수·매도 엔진 모순 차단 (2026-09-03) ───────────────────────────────────────
// 사용자: "너가 추천했던 하우멧 에어로스페이스 폭락했는데 매수엔진의 결함아니냐?"
//
// 실측한 것: 매도 엔진은 제대로 경고했다.
//   HWM 08-22 매도 high — "50MA 이탈, RSI 36 약세 전환, 손절선 접근" (당시 273달러)
//   그 뒤 8/31 244.95 까지 하락. **경고는 맞았다.**
//   그런데 매수 엔진이 08-24, 08-25, 08-31, 09-01(×3) 에 같은 종목을 계속 샀다.
//   같은 보고서가 "긴급 매도"와 "확신 high 매수"를 동시에 말한 셈이다.
//
// 전수 조사: 매도 추천 7일 안에 같은 종목을 다시 매수 추천한 것이 **766건**,
//   그중 **324건이 긴급도 high 매도 직후**였다(매도 추천 총 517건 대비).
//   한두 번의 사고가 아니라 두 엔진이 서로를 안 보는 구조적 결함이다.

/** 최근 `days` 일 안에 매도 추천이 나온 종목 → { ticker: {urgency, at, rationale} } */
export function recentSellTickers(days = 7) {
  const db = openDb();
  const rows = db.prepare(
    `SELECT ticker, urgency, generated_at, rationale FROM sell_recommendations
      WHERE julianday('now') - julianday(generated_at) <= ?
      ORDER BY generated_at DESC`).all(Number(days));
  const out = new Map();
  for (const r of rows) {
    // 같은 종목이 여러 번이면 가장 최근 것 하나만 본다(rows 가 최신순이므로 첫 것).
    if (!out.has(r.ticker)) out.set(r.ticker, { urgency: r.urgency, at: r.generated_at, rationale: r.rationale });
  }
  return out;
}

/**
 * 종목별 추천 이력. **오늘 처음 보는 독자에게 맥락을 주기 위한 것**이다.
 *
 * 사용자(2026-09-03): "둘째 날 셋째 날 넷째 날에 봤을 수도 있잖아."
 *   실측: HWM 은 19번 추천됐고, 그날 사서 지금까지 들고 있으면 14번이 손실이었다.
 *   상위 15종목으로 넓히면 승률 38.9%(354승 556패).
 *   시스템 자체 평가는 +2.27% (SPY +0.52%) 로 나쁘지 않은데, 그건 매도 신호까지 따랐을 때다.
 *   매수 목록만 보는 독자에게는 그 차이가 통째로 손실이 된다.
 *   그런데 보고서는 12번째 추천도 첫 추천과 똑같이 "확신 high 매수" 로 보인다.
 *   숨기지 말고 **몇 번째인지, 첫 추천가 대비 지금 어디인지**를 같이 보여준다.
 */
export function recommendationHistory(ticker, { days = 90 } = {}) {
  const db = openDb();
  const rows = db.prepare(
    `SELECT generated_at, price_at_gen, entry_low, entry_high FROM recommendations
      WHERE ticker = ? AND julianday('now') - julianday(generated_at) <= ?
      ORDER BY generated_at`).all(String(ticker), Number(days));
  if (!rows.length) return null;
  const first = rows[0];
  const firstMid = (Number(first.entry_low) + Number(first.entry_high)) / 2 || Number(first.price_at_gen) || null;
  return {
    count: rows.length,
    firstAt: first.generated_at,
    firstPrice: Number(first.price_at_gen) || null,
    firstEntryMid: firstMid,
    // 마지막 추천 이후 며칠 지났는지 — 매일 같은 것을 미는 중인지 드러난다.
    lastAt: rows[rows.length - 1].generated_at,
  };
}


// ── 공매도 잔고 (2026-09-13) ────────────────────────────────────────────────────

/**
 * 다음에 받아올 티커들 — **한 번도 안 받은 것 먼저, 그다음 오래된 순.**
 * 연속 실패가 쌓인 티커는 뒤로 민다(상장폐지·표기 차이로 영원히 실패하는 것들).
 *
 * @param {string[]} universe 대상 종목 전체
 * @param {{limit?:number, staleHours?:number, maxFailStreak?:number}} opt
 */
export function pickShortInterestQueue(universe, { limit = 150, staleHours = 72, maxFailStreak = 5 } = {}) {
  const db = openDb();
  const known = new Map(
    db.prepare(`SELECT ticker, attempted_at, fail_streak FROM short_interest`).all()
      .map((r) => [r.ticker, r]),
  );
  const cutoff = Date.now() - staleHours * 3600e3;
  const scored = [];
  for (const t of universe) {
    const k = known.get(t);
    if (!k) { scored.push({ ticker: t, at: 0, fail: 0 }); continue; }   // 한 번도 안 받음 = 가장 급함
    const at = Date.parse(k.attempted_at ?? '') || 0;
    if (at > cutoff) continue;                                          // 아직 신선함
    if ((k.fail_streak ?? 0) >= maxFailStreak) continue;                // 계속 실패하는 건 빼 둔다
    scored.push({ ticker: t, at, fail: k.fail_streak ?? 0 });
  }
  scored.sort((a, b) => (a.fail - b.fail) || (a.at - b.at));
  return scored.slice(0, limit).map((x) => x.ticker);
}

/** 받아온 값을 기록한다. 실패도 기록한다 — 조용히 다시 큐 앞으로 오지 않게. */
export function saveShortInterest({ ticker, shortPctFloat = null, shortRatio = null, source = 'yahoo', error = null }) {
  const db = openDb();
  const now = new Date().toISOString();
  if (error) {
    db.prepare(`
      INSERT INTO short_interest (ticker, updated_at, attempted_at, fail_streak, last_error)
      VALUES (?, ?, ?, 1, ?)
      ON CONFLICT(ticker) DO UPDATE SET
        attempted_at = excluded.attempted_at,
        fail_streak  = short_interest.fail_streak + 1,
        last_error   = excluded.last_error
    `).run(ticker, now, now, String(error).slice(0, 200));
    return { ok: false };
  }
  db.prepare(`
    INSERT INTO short_interest (ticker, updated_at, attempted_at, short_pct_float, short_ratio, source, fail_streak, last_error)
    VALUES (?, ?, ?, ?, ?, ?, 0, NULL)
    ON CONFLICT(ticker) DO UPDATE SET
      updated_at      = excluded.updated_at,
      attempted_at    = excluded.attempted_at,
      short_pct_float = excluded.short_pct_float,
      short_ratio     = excluded.short_ratio,
      source          = excluded.source,
      fail_streak     = 0,
      last_error      = NULL
  `).run(ticker, now, now, shortPctFloat, shortRatio, source);
  return { ok: true };
}

/** 값이 있는 종목들. 공매도 비중 높은 순. */
export function getShortInterest({ minPctFloat = 0, limit = 2000 } = {}) {
  return openDb().prepare(`
    SELECT ticker, short_pct_float AS shortPctFloat, short_ratio AS shortRatio, updated_at AS updatedAt
    FROM short_interest
    WHERE short_pct_float IS NOT NULL AND short_pct_float >= ?
    ORDER BY short_pct_float DESC LIMIT ?
  `).all(minPctFloat, limit);
}

/** 적재 상태 한 줄 — 감시가 "몇 종이 채워졌나" 를 보게. */
export function shortInterestCoverage() {
  const r = openDb().prepare(`
    SELECT COUNT(*) attempted,
           SUM(CASE WHEN short_pct_float IS NOT NULL THEN 1 ELSE 0 END) withData,
           SUM(CASE WHEN fail_streak >= 5 THEN 1 ELSE 0 END) givenUp,
           MAX(updated_at) newest, MIN(attempted_at) oldestAttempt
    FROM short_interest
  `).get();
  return r;
}


// ── 종목 섹터 (2026-09-15) ─────────────────────────────────────────────────────

/** 다음에 받아올 티커들. 공매도 적재와 같은 순환 방식 — 미수집 먼저, 그다음 오래된 순. */
export function pickSectorQueue(universe, { limit = 200, staleDays = 90, maxFailStreak = 4 } = {}) {
  const db = openDb();
  const known = new Map(
    db.prepare(`SELECT ticker, attempted_at, fail_streak FROM ticker_sectors`).all().map((r) => [r.ticker, r]),
  );
  const cutoff = Date.now() - staleDays * 86400e3;   // 섹터는 거의 안 바뀐다 — 자주 받을 이유가 없다
  const out = [];
  for (const t of universe) {
    const k = known.get(t);
    if (!k) { out.push({ ticker: t, at: 0, fail: 0 }); continue; }
    const at = Date.parse(k.attempted_at ?? '') || 0;
    if (at > cutoff) continue;
    if ((k.fail_streak ?? 0) >= maxFailStreak) continue;
    out.push({ ticker: t, at, fail: k.fail_streak ?? 0 });
  }
  out.sort((a, b) => (a.fail - b.fail) || (a.at - b.at));
  return out.slice(0, limit).map((x) => x.ticker);
}

/** 받아온 섹터를 기록한다. 실패도 기록한다. */
export function saveTickerSector({ ticker, sector = null, industry = null, name = null, error = null }) {
  const db = openDb();
  const now = new Date().toISOString();
  if (error) {
    db.prepare(`
      INSERT INTO ticker_sectors (ticker, updated_at, attempted_at, fail_streak, last_error)
      VALUES (?, ?, ?, 1, ?)
      ON CONFLICT(ticker) DO UPDATE SET
        attempted_at = excluded.attempted_at,
        fail_streak  = ticker_sectors.fail_streak + 1,
        last_error   = excluded.last_error
    `).run(ticker, now, now, String(error).slice(0, 200));
    return { ok: false };
  }
  db.prepare(`
    INSERT INTO ticker_sectors (ticker, updated_at, attempted_at, sector, industry, name, fail_streak, last_error)
    VALUES (?, ?, ?, ?, ?, ?, 0, NULL)
    ON CONFLICT(ticker) DO UPDATE SET
      updated_at = excluded.updated_at, attempted_at = excluded.attempted_at,
      sector = excluded.sector, industry = excluded.industry,
      name = COALESCE(excluded.name, ticker_sectors.name),
      fail_streak = 0, last_error = NULL
  `).run(ticker, now, now, sector, industry, name);
  return { ok: true };
}

/** 티커 → 섹터. 값이 있는 것만. */
export function getTickerSectors() {
  return Object.fromEntries(
    openDb().prepare(`SELECT ticker, sector, industry, name FROM ticker_sectors WHERE sector IS NOT NULL OR name IS NOT NULL`)
      .all().map((r) => [r.ticker, { sector: r.sector, industry: r.industry, name: r.name }]),
  );
}

/** 적재 상태 한 줄. */
export function sectorCoverage() {
  return openDb().prepare(`
    SELECT COUNT(*) attempted,
           SUM(CASE WHEN sector IS NOT NULL THEN 1 ELSE 0 END) withData,
           SUM(CASE WHEN fail_streak >= 4 THEN 1 ELSE 0 END) givenUp
    FROM ticker_sectors
  `).get();
}
