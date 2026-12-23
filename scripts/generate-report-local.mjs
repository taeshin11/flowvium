/**
 * generate-report-local.mjs — 로컬 AI 보고서 생성 + 업로드 도구
 *
 * 프로덕션 route.ts와 동일한 다단계 구조:
 *   데이터 수집(16+ API) → Wave1 병렬 5 LLM → Wave2 병렬 3 LLM → Critique 1 LLM → 병합
 *
 * 사용법:
 *   node scripts/generate-report-local.mjs [--model=qwen3:8b] [--locale=ko] [--auto-upload]
 *   node scripts/generate-report-local.mjs --upload=latest
 *   node scripts/generate-report-local.mjs --upload=reports/report-YYYY-MM-DD-session-locale.json
 */

import { groundRsiText } from './lib/rsi-ground.mjs';
import { haltedDays, isHalted } from './lib/halted-price.mjs';
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync, appendFileSync } from 'fs';
import { resolve, dirname, basename } from 'path';
import { fileURLToPath } from 'url';
import vm from 'vm';

// 2026-08-20 (맥 이관): undici 기본 headersTimeout/bodyTimeout=300s 가 AbortSignal 보다 먼저 터진다.
//   MLX(Apple Silicon)는 프리필이 느리고 --prompt-concurrency 1 로 요청이 큐에 서므로, 대기 중인
//   요청은 첫 바이트를 못 받은 채 300s 에 'terminated' 로 잘렸다(Wave1 303.9s 실측).
//
// 2026-08-21: 위 설정이 정말 먹는지 실측했다. 결론 — *먹는다*(문서대로).
//   undici 는 setGlobalDispatcher 를 Symbol.for('undici.globalDispatcher.2') 에 쓰고,
//   동시에 Dispatcher1Wrapper 로 Symbol.for('undici.globalDispatcher.1') 에도 반영해서
//   Node 내장 fetch 가 쓰게 한다. A/B 실측(서버 지연 3000ms · bodyTimeout 300ms):
//     내장 global fetch → UND_ERR_BODY_TIMEOUT   npm undici fetch → UND_ERR_BODY_TIMEOUT
//   ※ 처음엔 "안 먹는다" 고 잘못 판단했다. 지연 900ms·타임아웃 300ms 로 쟀는데 통과하길래
//     무효라고 봤다. 실제로는 undici 타이머 해상도가 ~1s 라 300ms 설정이 1009ms 에 발화한다.
//     임계값 아래에서 재서 생긴 착각이었다. 300s 규모에선 해상도가 무의미하다.
//
//   그래도 LLM 호출에는 디스패처를 *명시* 로 넘긴다. 전역 설정은 이 파일 밖(다른 스크립트,
//   라이브러리)에서 조용히 덮이거나 초기화 순서에 얽힐 수 있는데, LLM 호출은 그 사고가 나면
//   바로 발간 결함이 된다. 명시는 그 의존을 없애고, 무엇보다 읽는 사람에게 의도가 보인다.
import { Agent, fetch as undiciFetch, setGlobalDispatcher } from 'undici';
import { fetchWhy, contextGap } from './lib/net-connect.mjs';
import * as SESSIONS from './lib/report-sessions.mjs';
import { limiterFor } from './lib/llm-gate.mjs';
import { buildCascadeUpstreamSet } from './lib/cascade-upstream.mjs';
import { buildInsiderBuyMap } from './lib/insider-count.mjs';
import { enrichStopLoss, nativeCurrencyForTicker as nativeCurrencyForTickerMjs } from './lib/stop-loss-enrich.mjs';
import { getYahooCrumb, invalidateCrumb } from './lib/yahoo-crumb.mjs';
import { diffFragment } from './lib/diff-fragment.mjs';
import { peakRiskAction } from './lib/peak-risk-action.mjs';
import { reconcileReportIndexLevels } from './lib/index-level-check.mjs';
import { canonicalTermGlossary } from './lib/narrative-fix.mjs';
import { sameCompany } from './lib/sec-name-clean.mjs';
import { agyReport, agyReportModel, agyModelUsage } from './lib/agy-report.mjs';
import { verifyChain } from './lib/agy-models.mjs';
import { isEtf, isCashLikeEtf } from './lib/etf-filter.mjs';
import { leveragedPicks } from './lib/etf-leveraged.mjs';
import { lastBarInProgress, computeVolRatio } from './lib/vol-ratio.mjs';
import { reportProvenance } from './lib/model-provenance.mjs';
import { isGeneratedSource } from './lib/report-source.mjs';
setGlobalDispatcher(new Agent({
  headersTimeout: 0,          // 0 = 무제한. 큐 대기 중 헤더 미도착 허용
  bodyTimeout: 0,             // 0 = 무제한. 토큰 간 공백(온도 조절기 정지 포함) 허용
  keepAliveTimeout: 60_000,
  keepAliveMaxTimeout: 600_000,
}));

// LLM 전용 디스패처(위 전역과 같은 값). 토큰 간 공백이 길어질 수 있다 —
//   온도 조절기가 최대 900s 까지 SIGSTOP 하고, 프리필만 수백 초 걸리는 프롬프트가 있다.
//   요청별 상한은 AbortSignal(timeoutMs) 이 계속 담당하므로 무한 대기가 되지는 않는다.
const LLM_DISPATCHER = new Agent({
  headersTimeout: 0,
  bodyTimeout: 0,
  keepAliveTimeout: 60_000,
  keepAliveMaxTimeout: 600_000,
});
import { fetchSeibroShort } from './lib/seibro.mjs';
import { buildKrFlowClaim } from './lib/kr-flow-claim.mjs';
import { loadPriorMacroState } from './lib/prior-macro-state.mjs';
import { canonSector } from './lib/sector-canon.mjs';
import { classifyNarrativeEdit } from './lib/narrative-edit-kind.mjs';
import { correctNarrative, sanitizeReport, fixDuplicateCentralBankEvents, attributePctSubjects, dedupeThesisMacro, fixKrFlowContradiction } from './lib/narrative-fix.mjs';
import { repairLatinBleed } from './lib/latin-repair.mjs';
import { resolveServedModelId, servedModelBasename } from './lib/served-model.mjs';
import { localizeSectorKo } from './lib/sector-label.mjs';
import { reconcileSqueeze, correctScoreMentions } from './lib/squeeze-reconcile.mjs';
import { earningsMissSignal } from './lib/earnings-miss.mjs';
import { reconcileCompanyYoY, isMeasuredYoY } from './lib/yoy-reconcile.mjs';
import { inspectContextSections, formatContextCoverage, describeContextShapes } from './lib/context-coverage.mjs';
import { isTicker } from './lib/ticker.mjs';
import { evaluateBuyRule, evaluateSellRule, adjudicate, hasHardBuyVeto, volumeAbsorptionSignals } from '../src/lib/buy-sell-engine.mjs';
import { HARD_SELL_IDS, finalGateHardVeto } from './lib/funnel-hard-veto.mjs';
import { funnelSummary, krFunnelReason, freshBreadth } from './lib/funnel-breadth.mjs';
import { outlookStance } from '../src/lib/market-outlook.mjs';
// 이름은 sec-name-clean 의 sameCompany(회사 '이름' 비교)와 겹친다 — 이쪽은 **티커**로 본다.
import { sameCompany as sameCompanyByTicker, alreadyHeld } from './lib/same-company.mjs';
import { fetchKrxInvestorFlow } from './lib/krx-investor.mjs';
import { fetchOptionsData } from './lib/yahoo-options.mjs';
import { emptyCards } from './lib/report-cards.mjs';
import { trackRecordVeto, recentTrackFromDb } from './lib/track-record.mjs';
import { hotTopicsFromDb, formatHotTopics, hotTopicsPromptBlock } from './lib/news-topics.mjs';
import { loadFeeds } from './lib/news-feeds.mjs';
import { openDb, saveReport, saveRecommendations, saveSellRecommendations, saveBuyCandidates, saveNewsArchive, saveMacroSnapshot, saveDomainArchives, saveFearGreedArchive, getEntryFeedbackStats, getRecentHallucinationsForPromptInject, getPreviousFearGreedScore, getEvidenceClaims, getLatestFiling, saveShadowHits, recentSellTickers, recommendationHistory } from './lib/db.mjs';
// 2026-09-26: 종목 성적 veto 가 쓰는 종목별 최근 기록 — 한 번만 읽는다. openDb() 는 싱글턴이라 닫지 않는다.
let _buyTrackMap = null;
const buyTrackMap = () => {
  if (_buyTrackMap) return _buyTrackMap;
  try { _buyTrackMap = recentTrackFromDb(openDb()); }
  catch (e) { console.warn(`  [종목 성적] 기록을 못 읽었다 — 이번 회차는 이 veto 없이 간다: ${e.message}`); _buyTrackMap = new Map(); }
  return _buyTrackMap;
};
import { filterConflicts, filterAveragingDown } from './lib/buy-sell-conflict.mjs';

// 2026-07-03 전향연구: stage-2(buildBuyCandidates)에서 발화한 shadow 룰 히트 — reportId 확정 후
//   DB 적재 블록에서 saveShadowHits 로 저장(모듈 상태, 프로세스당 1회 실행이라 안전).
const _shadowHitsPending = [];
// 2026-07-04 (이연 이행): 조건부 진입 감시 — 매수 hard veto 로 무언 탈락하던 고득점 후보를 조건과 함께 노출.
const _conditionalWatchPending = [];
// 2026-10-30: Stage2 거부 집계(시장별 수·거부 종목) — 보고서 KR 판정 이유 한 줄 + 전향 장부(protocol v0.3 A·B). lib/funnel-breadth
let _funnelSummary = null;
function _marketBreadth() {
  try { return JSON.parse(readFileSync(resolve(ROOT, 'data/market-breadth.json'), 'utf8')); } catch { return null; }
}
import Database from 'better-sqlite3';  // 2026-05-28: F19 getRecentQualityFeedback 의 ESM require fail fix.
import { snapshotAllEndpoints } from './lib/snapshot-endpoints.mjs';
import { normalizeAllocations } from './lib/allocation-normalize.mjs';
import { buildKoreaFlowLine, koreaFlowInputs } from './lib/region-flow.mjs';
import { partition as partitionSignalScope, shouldVeto as scopedShouldVeto,
         exposureFactor as regimeExposureFactor } from './lib/signal-scope.mjs';
// 2026-08-20: 매도 거부 임계값 단일 소스. 종전에는 7 이 세 군데에 흩어져 있었고
//   (rotation-veto / reconcile-final / VETO_SCORE alias) 한 곳만 고치면 조용히 어긋났다.
const SELL_VETO_THRESHOLD = 7;
import { SECTOR_FORBID, mismatchedIndustryTerm } from './verify-report.mjs';  // 2026-05-31: sector-keyword strip 단일 source of truth
import { resolveLlm } from './lib/llm-config.mjs';
import { resolveCompanyName } from './lib/company-name.mjs';
import { normalizeCurrencyText } from './lib/currency-format.mjs';
import { computeKrVerdict, overnightTailRisk } from './lib/kr-verdict.mjs';  // 2026-10-15: KR 판정 lib 로 + 전날 밤 SOX 거부권
import { finOnce } from './lib/fin-once.mjs';  // 2026-10-20: 매수 고르기와 심판이 같은 재무를 본다(fin-once.test)
import { marketPhases, phaseWord, phaseNote } from '../src/lib/market-phase.mjs';

const __dir = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dir, '..');
const REPORTS_DIR = resolve(ROOT, 'reports');

// ── .env.local 파싱 ────────────────────────────────────────────────────────────
function loadEnv() {
  const env = {};
  try {
    const raw = readFileSync(resolve(ROOT, '.env.local'), 'utf8');
    for (const line of raw.split('\n')) {
      const m = line.match(/^([^#=]+)=(.*)$/);
      if (m) env[m[1].trim()] = m[2].trim().replace(/^["']|["']$/g, '');
    }
  } catch { console.error('.env.local not found'); process.exit(1); }
  // 2026-06-15: process.env 에도 주입 — callVLLM 등이 process.env.VLLM_URL/VLLM_MODEL 를
  //   직접 읽음(종전 미주입이라 vLLM 미사용→Ollama 404 폴백). 기존 실제 env 는 보존.
  for (const k in env) if (process.env[k] === undefined) process.env[k] = env[k];
  return env;
}

const env = loadEnv();
const args = process.argv.slice(2);
// 2026-08-20: 기본 라벨도 옛 별칭이었다. 실제 서빙 모델명은 callVLLM 이 런타임에 채운다.
const modelArg = args.find(a => a.startsWith('--model='))?.split('=')[1] ?? resolveLlm('report').model;
// 2026-06-15: source 라벨용 — 실제 생성에 쓰인 모델(별칭 아님)을 런타임에 기록.
//   vLLM 이 30B 를 qwen3:8b/flowvium-local 별칭으로도 서빙해서, modelArg(기본 qwen3:8b)로 라벨하면
//   "8b 로 만든 것처럼" 오표기됨. callVLLM 이 /v1/models root 를 해석해 진짜 모델명으로 채움.
let runtimeModel = null;    // 예: 'Qwen3-30B-A3B-Instruct-2507-AWQ'
// 2026-09-23: 보고서 저자 라벨의 근거. runtimeModel 은 callVLLMOnce 안에서만 채워져서,
//   agy 로만 돌린 회차는 null 로 남고 기본 인자(Qwen)가 적혔다 — 한 글자도 안 쓴 모델 이름이.
//   그래서 '누가 몇 번 썼나' 를 센다. 추정하지 않는다.
let agyCallCount = 0;
let localCallCount = 0;
let runtimeBackend = null;  // 'vllm' | 'ollama'
const uploadArg = args.find(a => a.startsWith('--upload='))?.split('=')[1];
const autoUpload = args.includes('--auto-upload');
const localeArg = args.find(a => a.startsWith('--locale='))?.split('=')[1] ?? 'ko';
const SITE = env.NEXT_PUBLIC_SITE_URL?.replace(/\s+/g, '') || 'https://flowvium.net';

// ── 상수 ──────────────────────────────────────────────────────────────────────
const LOCALE_LANG = {
  ko: 'Korean', en: 'English', ja: 'Japanese', 'zh-CN': 'Simplified Chinese', 'zh-TW': 'Traditional Chinese',
  es: 'Spanish', fr: 'French', de: 'German', pt: 'Portuguese', ru: 'Russian',
  ar: 'Arabic', hi: 'Hindi', id: 'Indonesian', th: 'Thai', tr: 'Turkish', vi: 'Vietnamese',
};
const TARGET_LANG = LOCALE_LANG[localeArg] ?? 'Korean';

const CJK_LOCALES = new Set(['ko', 'ja', 'zh-CN', 'zh-TW', 'zh']);

// data/candidate-tickers.json 동적 로드 (build-candidate-tickers.mjs 생성).
// titan(5) + mega(106) + large(287) + ETF(35) + KR(29) = 462 종목 자동 추출.
// 누락 시 hardcoded fallback 사용.
let CANDIDATE_TICKERS;
// 2026-05-30: meta map (ticker → {name, sector, cap, market}) — LLM 환각 sector/name 강제 override 용
//   원인: SK하이닉스 sector="Construction", NAVER sector="Energy" 같은 LLM 환각 직접 노출
let CANDIDATE_META = {};
try {
  const raw = readFileSync(resolve(ROOT, 'data/candidate-tickers.json'), 'utf8');
  const data = JSON.parse(raw);
  if (Array.isArray(data.tickers) && data.tickers.length > 100) {
    CANDIDATE_TICKERS = data.tickers;
    CANDIDATE_META = data.meta ?? {};
    console.log(`[startup] candidate-tickers.json 로드: ${CANDIDATE_TICKERS.length} 종목 (titan ${data.byBand?.titan ?? '?'} / mega ${data.byBand?.mega ?? '?'} / large ${data.byBand?.large ?? '?'} / ETF ${data.byBand?.etf ?? '?'} / KR ${data.byBand?.kr ?? '?'}), meta=${Object.keys(CANDIDATE_META).length}`);
  }
} catch { /* fall through to hardcoded */ }

// 2026-06-03 CPRT→"Cypress Semiconductor" 환각 사건: portfolio name 검증을 ~60개 하드코딩
//   US_NAMES_HARNESS 로만 해서 CPRT(Copart) 같은 비-테크 종목 이름 환각이 통과했음.
//   build-company-names.mjs 가 companies-batch*.ts(~499 실제 프로필명)를 JSON 으로 추출 → 권위 소스.
let COMPANY_NAMES_JSON = {};
try {
  COMPANY_NAMES_JSON = JSON.parse(readFileSync(resolve(ROOT, 'data/company-names.json'), 'utf8'));
  console.log(`[startup] company-names.json 로드: ${Object.keys(COMPANY_NAMES_JSON).length} 실제 회사명 (name 환각 override 권위 소스)`);
} catch { /* build-company-names.mjs 미실행 — US_NAMES_HARNESS 만 사용 */ }

// 2026-06-07: 주력 매출상품/사업개요 (사용자 "뭐로 매출 내는 기업인지 모르겠다 — 보고서에 적어줘").
//   build-company-business.mjs 가 companies-batch products[](name+revenueShare)+description 추출.
//   LLM 생성(환각위험) 아닌 큐레이션 권위 소스. 보고서 portfolio 에 businessSummary 로 주입.
let COMPANY_BUSINESS_JSON = {};
try {
  COMPANY_BUSINESS_JSON = JSON.parse(readFileSync(resolve(ROOT, 'data/company-business.json'), 'utf8'));
  console.log(`[startup] company-business.json 로드: ${Object.keys(COMPANY_BUSINESS_JSON).length} 사업/주력제품`);
} catch { /* build-company-business.mjs 미실행 */ }

// 2026-06-14: company-profiles.json (Yahoo assetProfile summary/sector/industry, build-company-profiles.mjs +
//   enrich-sectors.mjs 수집). KR 포함 700+. company-business 미커버 종목의 사업 grounding 소스 —
//   프롬프트 BUY CANDIDATES 블록에 한줄 주입해 LLM 환각(HPSP="차량") 차단 + businessSummary fallback.
let COMPANY_PROFILES_JSON = {};
try {
  COMPANY_PROFILES_JSON = JSON.parse(readFileSync(resolve(ROOT, 'data/company-profiles.json'), 'utf8'));
  console.log(`[startup] company-profiles.json 로드: ${Object.keys(COMPANY_PROFILES_JSON).length} 사업개요/업종`);
} catch { /* build-company-profiles.mjs 미실행 */ }
/** ticker(suffix 포함/제거 모두) → 사업 한줄(grounding). company-business products 우선, 없으면 profiles summary 1문장. */
function businessOneLiner(ticker) {
  const key = String(ticker || '').replace(/\.(KS|KQ)$/, '');
  const b = COMPANY_BUSINESS_JSON[ticker] || COMPANY_BUSINESS_JSON[key];
  if (b?.products) return String(b.products).slice(0, 100);
  if (b?.desc) return String(b.desc).slice(0, 100);
  const p = COMPANY_PROFILES_JSON[ticker] || COMPANY_PROFILES_JSON[key];
  // 약어 마침표("Co.")로 문장 분리하면 사업 핵심("semiconductor equipment")이 잘려 grounding 무용 →
  //   문장분리 대신 100자 truncate (앞부분에 업종/제품 키워드가 충분히 들어옴).
  if (p?.summary) return String(p.summary).slice(0, 100);
  if (p?.industry) return String(p.industry).slice(0, 60);
  return '';
}

CANDIDATE_TICKERS ??= [
  // Fallback (build-candidate-tickers.mjs 미실행 시)
  // Mag7 + 메가 Tech
  'NVDA','MSFT','AAPL','META','GOOGL','AMZN','TSLA','NFLX','ADBE','CRM',
  // 반도체 / AI infra
  'TSM','ASML','AVGO','AMAT','LRCX','KLAC','AMD','MU','MRVL','QCOM','ARM',
  'SMCI','DELL','ANET','SNPS','CDNS','INTC',
  // SW / Cloud / Security (high momentum)
  'PLTR','SNOW','DDOG','NET','CRWD','PANW','ZS','OKTA','MDB','FTNT',
  // Fintech / Consumer
  'V','MA','COIN','HOOD','SOFI','AFRM','SQ','PYPL',
  // 금융 / 보험
  'JPM','BAC','GS','MS','WFC','C','BLK','SCHW','BRK-B',
  // 헬스케어 (defensive + biotech upside)
  'UNH','LLY','NVO','JNJ','PFE','MRNA','REGN','VRTX','GILD',
  // 산업/방산 (Buffett-style)
  'LMT','RTX','NOC','GE','BA','CAT','DE','HON','UNP',
  // Consumer Disc (Sharpe 5.13 — boost)
  'COST','HD','LOW','MCD','SBUX','NKE','TGT','BKNG',
  // Consumer Staples (defensive)
  'WMT','KO','PEP','PG','MO',
  // Materials (Sharpe 2.79 — boost)
  'FCX','NEM','ALB','LIN','APD','MP',
  // Energy
  'XOM','CVX','COP','EOG','OXY',
  // Utilities (defensive yield)
  'NEE','DUK','SO',
  // Recent IPO / high-signal
  'CRWV','APP',
  // === ETFs / Sector Rotation ===
  // 주요 인덱스
  'SPY','QQQ','VOO','VTI','IWM','DIA',
  // 섹터 ETF (rotation 트리거용)
  'XLK','XLE','XLF','XLV','XLI','XLY','XLP','XLU','XLB','XLRE',
  // 해외 ETF
  'EWY','EWJ','FXI','VGK','INDA','EWT','EWZ','EWA','MCHI','EZA',
  // 자산
  'GLD','SLV','TLT','SHY','USO','UNG','DBA','BITO','VXX',
  // === KR ===
  '005930.KS','000660.KS','373220.KS','005380.KS','035420.KS',
  '035720.KS','207940.KS','051910.KS','005490.KS','000270.KS',
  '003550.KS','068270.KS','105560.KS','028260.KS','012450.KS',
  '009150.KS','032830.KS','015760.KS','006400.KS','017670.KS',
];
const KR_NAMES = {
  '005930.KS':'삼성전자','000660.KS':'SK하이닉스','373220.KS':'LG에너지솔루션',
  '005380.KS':'현대차','035420.KS':'NAVER','035720.KS':'카카오',
  '207940.KS':'삼성바이오로직스','051910.KS':'LG화학','005490.KS':'POSCO홀딩스','000270.KS':'기아',
  '003550.KS':'LG','068270.KS':'셀트리온','105560.KS':'KB금융','028260.KS':'삼성물산',
  '012450.KS':'한화에어로스페이스','009150.KS':'삼성전기','032830.KS':'삼성생명',
  '015760.KS':'한국전력','006400.KS':'삼성SDI','017670.KS':'SK텔레콤',
};
// KR(.KS/.KQ) ticker → 회사명 표시 (KR_NAMES 큐레이션 → candidate meta → ticker). US 는 ticker 유지.
//   2026-06-14 사용자 "KS종목은 이름으로" — riskEvents 노출종목 + supplyChain upstream/downstream 공용.
function krDisplay(t) {
  if (!t || !/\.(KS|KQ)$/.test(t)) return t;
  return KR_NAMES[t] || CANDIDATE_META[t]?.name || t;
}

// 2026-06-17 (사용자 "000660.KS 가 왜 회사이름으로 안 나옴"): 내러티브 자유서술의 KR 티커코드 → 회사명 치환.
//   krDisplay 는 riskEvents/supplyChain 에만 적용됐고 thesis/story/why/분석 등 자유서술은 raw 티커가 노출됐다.
//   (US 티커는 관행상 심볼 유지 — krDisplay 와 동일 정책.) 보고서 전역 string 필드를 훑어 치환.
function krTickerToName(report) {
  let n = 0;
  const fix = (s) => (typeof s === 'string'
    ? s.replace(/\d{6}\.(KS|KQ)\b/g, (m) => { const nm = krDisplay(m); if (nm !== m) n++; return nm; })
    : s);
  for (const f of ['thesis', 'macroAnalysis', 'technicalAnalysis', 'fundamentalAnalysis', 'topOpportunity', 'hedgingSuggestion', 'portfolioRiskNote']) {
    if (report[f]) report[f] = fix(report[f]);
  }
  if (report.marketNarrative && typeof report.marketNarrative === 'object') {
    for (const f of ['why', 'story', 'watch', 'sessionNote']) if (report.marketNarrative[f]) report.marketNarrative[f] = fix(report.marketNarrative[f]);
  }
  return n;
}

// 2026-06-17 ~ 08-23: 지수 절대레벨 처리는 lib/index-level-check.mjs 로 옮겼다.
//   여기 있던 stripFabricatedIndexLevels 는 "^KS11 피드가 절대레벨을 공급 안 하므로 콤마형은
//   100% 환각"이라는 전제로 무조건 지웠다. **그 전제가 틀렸다** — ^KS11 은 regularMarketPrice
//   6912.95 를 준다. 게다가 아래 buildIndexLevelsBlock 이 그 값을 [Index Levels] 로 프롬프트에
//   넣고 "그대로 인용하라"고 시킨다. 즉 인용하라고 시켜 놓고 인용한 값을 지우고 있었다.
//   지금은 실측과 대조한다: 맞으면 유지, 틀리면 실측으로 교정, 실측이 없을 때만 strip.

// 2026-06-14: 자유 텍스트 안의 KR ticker(\d{6}.KS/.KQ)도 회사명으로 — 사용자 "ks종목 이름으로 안나오지?"
//   (whyMatters/summary 등 산문에 ticker 가 박혀 나오던 사각지대. krDisplay 는 단일 토큰 전용이라 누락됐음.)
function krText(str) {
  return typeof str === 'string' ? str.replace(/\b\d{6}\.(KS|KQ)\b/g, (m) => krDisplay(m)) : str;
}
const INDEX_TICKERS = new Set([
  '^KS11','^N225','^GSPC','^DJI','^IXIC','KOSPI','NIKKEI','KOSDAQ','^KQ11',
  'KS','KR','JP','CN','EU','US','UK','KOSPI200','KOSPI100','KOSPI50','KOSDAQ150','KRX300',
  'SPX','NDX','RUT','DAX','FTSE','HSI','N225','SENSEX','VIX',
]);
const YAHOO_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  'Accept': 'application/json',
};

// ── 품질 게이트 ────────────────────────────────────────────────────────────────
const GARBAGE_MIN_LEN = { thesis: 25, macroAnalysis: 30, technicalAnalysis: 15, fundamentalAnalysis: 15 };
function garbageMinLen(base) {
  // CJK 문자는 글자당 정보 밀도가 영어의 2-3배 → 45% 임계값 적용
  return CJK_LOCALES.has(localeArg) ? Math.ceil(base * 0.45) : base;
}
function isGarbage(text, minLen = 15) {
  if (!text || text.trim().length === 0) return false;
  const t = text.trim();
  if (t.length < minLen) return true;
  // 2026-06-23: +체인도 →/| 체인과 동일하게 — 실수치(%·소수·$)를 담은 산문은 substance 이므로
  //   garbage 아님 (v2 가 "원화 약세(+1.8%)…AI 강세(+4.0%)" 식으로 실수치를 산문에 쓰자 오탐 발간차단되던 건).
  if (/^[^\n+]+(\+[^\n+]+){2,}$/.test(t) && t.length < 80 && !/\d+%|\d+\.\d+|\$\d/.test(t)) return true;
  if (t.length < 80 && /^[^\n+]{3,}\+[^\n+]{3,}$/.test(t) && !/\d+%|\d+\.\d+|\$\d/.test(t)) return true;
  // 2026-06-14 (ChatGPT D1 차용): →/|/ 체인이라도 실수치(%·소수·$)를 담으면 substance 있는 thesis →
  //   garbage 아님 (예 "AI 인프라 MSFT→NVDA→AMAT→LRCX — CPI 4.17%…" 오탐으로 발간 차단되던 건).
  if (/^[^\n/|→]+([/|→][^\n/|→]+){2,}$/.test(t) && t.length < 80 && !/\d+%|\d+\.\d+|\$\d/.test(t)) return true;
  const tokens = t.split(/[\s,+|/·→]+/).filter(w => w.length > 1);
  if (tokens.length >= 4) {
    const freq = new Map();
    for (const tok of tokens) freq.set(tok.toLowerCase(), (freq.get(tok.toLowerCase()) ?? 0) + 1);
    const maxFreq = Math.max(...Array.from(freq.values()));
    if (maxFreq / tokens.length > 0.55) return true;
  }
  return false;
}
// ── Harness: 핵심 결함 자동 교정 (src/lib/strategy-schema.ts 와 동일 규칙) ──
const KR_NAMES_HARNESS = {
  '005930.KS': '삼성전자', '000660.KS': 'SK하이닉스', '373220.KS': 'LG에너지솔루션',
  '005380.KS': '현대차', '035420.KS': 'NAVER', '035720.KS': '카카오',
  '207940.KS': '삼성바이오로직스', '051910.KS': 'LG화학',
  '005490.KS': 'POSCO홀딩스', '000270.KS': '기아',
};
function dedupRationale(s) {
  if (!s || !s.includes(' | ')) return s;
  const parts = s.split(' | ').map(x => x.trim());
  const seen = new Set(); const uniq = [];
  for (const p of parts) {
    const k = p.toLowerCase().replace(/[^\w가-힣]+/g, '').slice(0, 60);
    if (k && !seen.has(k)) { seen.add(k); uniq.push(p); }
  }
  return uniq.join(' | ');
}
// 미국·글로벌 주요 ticker→name 매핑 (strategy-schema.ts US_NAMES 와 동기화).
// SMCI↔SMTC↔SNPS, MU↔MCHP 등 LLM 이 비슷한 이름으로 혼동하는 패턴 차단.
const US_NAMES_HARNESS = {
  NVDA: 'NVIDIA', AMD: 'AMD', INTC: 'Intel',
  MU: 'Micron Technology', MCHP: 'Microchip Technology',
  TSM: 'TSMC', ASML: 'ASML Holding', AMAT: 'Applied Materials',
  LRCX: 'Lam Research', KLAC: 'KLA Corporation', AVGO: 'Broadcom',
  QCOM: 'Qualcomm', ARM: 'ARM Holdings',
  SMCI: 'Super Micro Computer', SMTC: 'Semtech Corporation', SNPS: 'Synopsys',
  ON: 'onsemi', MRVL: 'Marvell Technology',
  AAPL: 'Apple', MSFT: 'Microsoft', GOOGL: 'Alphabet', GOOG: 'Alphabet',
  AMZN: 'Amazon', META: 'Meta Platforms', TSLA: 'Tesla', NFLX: 'Netflix',
  ORCL: 'Oracle', CRM: 'Salesforce', ADBE: 'Adobe', NOW: 'ServiceNow',
  PLTR: 'Palantir', CRWV: 'CoreWeave', SNOW: 'Snowflake', NET: 'Cloudflare',
  DDOG: 'Datadog', MDB: 'MongoDB', ZS: 'Zscaler', CRWD: 'CrowdStrike',
  PANW: 'Palo Alto Networks', FTNT: 'Fortinet',
  JPM: 'JPMorgan Chase', GS: 'Goldman Sachs', BLK: 'BlackRock',
  V: 'Visa', MA: 'Mastercard',
  LMT: 'Lockheed Martin', RTX: 'RTX', NOC: 'Northrop Grumman',
  KTOS: 'Kratos Defense',
  XOM: 'Exxon Mobil', CVX: 'Chevron',
  TDS: 'Telephone and Data Systems',
  IONQ: 'IonQ',
  SPY: 'SPDR S&P 500 ETF', QQQ: 'Invesco QQQ', DELL: 'Dell Technologies',
};

// 권위 name 맵: 2026-06-06 순서 flip — company-names.json(SEC 904, build:names 생성)이 *최종 권위*.
//   US_NAMES_HARNESS(레거시 ~60 큐레이션)는 company-names.json 에 *없는* ticker 만 gap-fill.
//   종전 harness override 라 TSM='TSMC' 가 SEC full name 을 덮어 verify-report(company-names.json 정답)와
//   이중 권위 충돌(name-gate→TSMC vs verify→full name). company-names.json 우선으로 단일 권위 통일.
const US_NAME_LOOKUP = { ...US_NAMES_HARNESS, ...COMPANY_NAMES_JSON };

const ACTION_DOWNGRADE_PATTERNS_HARNESS = [
  /매수\s*자제/, /보유\s*권장/, /신규\s*매수\s*자제/, /고점\s*주의/,
  /과매수/, /기초\s*약화/, /조정\s*가능/, /매수\s*대신\s*보유/,
  /watch\b/i, /avoid\s+new\s+buy/i, /trim\b/i, /reduce\s+position/i,
];

// ── Ban list (analyze-recs --export 산출물): 과거 평가에서 stop_loss/avg_pnl 기준 미달
// → action=watch + confidence=low 강제 + critiqueNote 부착.
function loadBanList() {
  try {
    const raw = readFileSync(resolve(ROOT, 'data/ban-list.json'), 'utf8');
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return new Map();
    return new Map(arr.map(b => [b.ticker.toUpperCase(), b]));
  } catch { return new Map(); }
}
const BAN_LIST_HARNESS = loadBanList();

// ── Entry calibration (analyze-recs --export): ticker 별 not_entered 케이스의
// 시장가 - entry_high median gap(%). 5% 초과면 해당 ticker entry 가 만성적으로
// 시장가에 못 미친다는 신호 → validateEntryZones 에서 더 공격적 clamp 적용.
function loadEntryCalibration() {
  try {
    const raw = readFileSync(resolve(ROOT, 'data/entry-calibration.json'), 'utf8');
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return new Map();
    return new Map(arr.map(c => [c.ticker.toUpperCase(), c]));
  } catch { return new Map(); }
}
const ENTRY_CALIBRATION = loadEntryCalibration();


function emptyHarnessAudit() {
  return {
    fixes: {
      krNameMismatch: [], rationaleDedup: [], insiderFilingsType: [],
      sectorAllocSum: null, portfolioAllocSum: null,
      buyLowConfidence: [], stopLossDeep: [], targetBullInverted: [],
      stopLossAboveEntry: [], entryFar50MA: [], companyChangeName: [],
      unrealistic52WRange: [], stopRationaleMismatch: [],
      usNameMismatch: [], targetBullUnrealistic: [],
      actionCritiqueMismatch: [], stopRationaleAligned: [], currencyMismatch: [],
      bannedDowngrade: [],
    },
    schemaErrors: [], appliedAt: new Date().toISOString(), totalFixes: 0,
  };
}
function parseFirstPriceMjs(s) {
  if (!s) return null;
  const m = String(s).replace(/[$₩,\s]/g, '').match(/\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : null;
}
function applyLocalHarness(r, livePrices) {
  const audit = emptyHarnessAudit();
  if (!r || !Array.isArray(r.portfolio)) return audit;

  // 1. KR ticker name mismatch
  for (const p of r.portfolio) {
    const expected = KR_NAMES_HARNESS[p.ticker?.toUpperCase()];
    if (expected && p.name !== expected) {
      audit.fixes.krNameMismatch.push(`${p.ticker}:"${p.name}"→"${expected}"`);
      p.name = expected;
    }
    // 2. action=buy + confidence=low → watch
    if (p.action === 'buy' && p.confidence === 'low') {
      audit.fixes.buyLowConfidence.push(`${p.ticker}:buy+low→watch`);
      p.action = 'watch';
    }
    // 3. rationale 중복
    if (p.rationale) {
      const before = p.rationale;
      p.rationale = dedupRationale(p.rationale);
      if (p.rationale !== before) audit.fixes.rationaleDedup.push(p.ticker);
    }
    // 4. stopLoss 거리 검증 (자동 교정 X — 경고만)
    const e = parseFirstPriceMjs(p.entryZone);
    const s = parseFirstPriceMjs(p.stopLoss);
    if (e && s && e > 0 && (e - s) / e > 0.20) {
      audit.fixes.stopLossDeep.push(`${p.ticker}:${((e-s)/e*100).toFixed(1)}%`);
    }
    // 5. targetBull < target 검증 (경고만)
    const t = parseFirstPriceMjs(p.target);
    const tb = parseFirstPriceMjs(p.targetBull);
    if (t && tb && tb < t) {
      audit.fixes.targetBullInverted.push(`${p.ticker}:bull=${tb}<base=${t}`);
    }
  }

  // 6a. stopLoss > entry 자동 교정 — stop 은 정의상 entry 보다 낮아야 함
  // SMCI $32 entry + $120 stop, NVDA $206 entry + $500 stop 등 LLM hallucination 차단.
  // (1) stop >= entry * 1.05 인 경우 stop = entry * 0.93 으로 강제 재계산
  // (2) action=watch 강등 + critiqueNote 부착 — 진입 보류 신호
  for (const p of r.portfolio) {
    const e = parseFirstPriceMjs(p.entryZone);
    const st = parseFirstPriceMjs(p.stopLoss);
    if (!e || !st || e <= 0) continue;
    if (st < e * 1.05) continue; // 정상 (stop < entry)
    const isKR = /\.(KS|KQ)$/.test(p.ticker ?? '');  // 2026-06-13: .KQ(KOSDAQ) 포함 — ₩.00 데시멀 버그 fix
    const sym = isKR ? '₩' : (p.stopLoss?.match(/^[₩$€]/)?.[0] ?? '$');
    const newStop = e * 0.93;
    const fmt = isKR
      ? (n) => `${sym}${Math.round(n).toLocaleString('en-US')}`
      : (n) => `${sym}${n.toFixed(2)}`;
    audit.fixes.stopLossAboveEntry.push(`${p.ticker}:stop=${st} >= entry=${e} → ${fmt(newStop)}`);
    p.stopLoss = fmt(newStop);
    p.action = 'watch';
    p.critiqueNote = (p.critiqueNote ? p.critiqueNote + ' | ' : '') +
      `stopLoss(${fmt(st)}) > entry(${fmt(e)}) hallucination — entry·0.93 으로 재계산, 진입 보류`;
  }

  // 6b. entry vs rationale 50MA 자동 교정 (ASML $1402 50MA + entry $350 케이스)
  // entry/stop/target 을 livePrice (있으면) 또는 50MA 기반으로 재계산 + action=watch 강등.
  // 50MA-only 재계산은 50MA<실가일 때 도달 불가 zone 을 만들어 buy→실진입 불일치 유발 (2026-05-16 ASML 사건).
  for (const p of r.portfolio) {
    // entryPlan 이 있으면 computePricesFromPlan 이 이미 시장가 기반으로 계산했으므로 skip
    if (p.entryPlan) continue;
    const ma50Match = p.rationale?.match(/50MA[^$₩\d]*([$₩])?([\d,]+\.?\d*)/);
    if (!ma50Match) continue;
    const currencySym = ma50Match[1] ?? '$';
    const ma50 = parseFloat(ma50Match[2].replace(/,/g, ''));
    const e = parseFirstPriceMjs(p.entryZone);
    if (!ma50 || !e || ma50 <= 0) continue;
    const ratio = e / ma50;
    if (ratio > 0.5 && ratio < 2.0) continue;

    const fmt = currencySym === '₩'
      ? (n) => `₩${Math.round(n / 100) * 100}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
      : (n) => `$${n.toFixed(2)}`;
    // 기준가: livePrice 우선 (현재가), 없으면 50MA 폴백
    const livePrice = livePrices?.get(p.ticker)?.price ?? null;
    const anchor = livePrice && livePrice > 0 ? livePrice : ma50;
    const anchorLabel = livePrice && livePrice > 0 ? 'livePrice' : '50MA';
    const newLow = anchor * 0.97, newHigh = anchor * 1.00;
    const newStop = anchor * 0.92, newTarget = anchor * 1.15, newBull = anchor * 1.30;

    audit.fixes.entryFar50MA.push(
      `${p.ticker}:entry=${e}→${fmt(newLow)}-${fmt(newHigh)} (was ${ratio.toFixed(2)}x of 50MA=${ma50}, anchor=${anchorLabel})`,
    );
    p.entryZone = `${fmt(newLow)}-${fmt(newHigh)}`;
    p.stopLoss = fmt(newStop);
    p.target = fmt(newTarget);
    p.targetBull = fmt(newBull);
    p.action = 'watch';
    p.critiqueNote = (p.critiqueNote ? p.critiqueNote + ' | ' : '') +
      `가격 hallucination 의심 — ${anchorLabel}(${fmt(anchor)}) 기반 재계산, 진입 전 재검토 필요`;
  }

  // 6d. 52주 ratio > 10x → split/통화/데이터 오류 의심, watch 강등
  // (5x → 10x 완화: SK하이닉스 같은 정상 8.7x 상승 false positive 방지)
  for (const p of r.portfolio) {
    const m52 = p.rationale?.match(/52주[^$₩\d]*[$₩]?([\d,.]+)\s*-\s*[$₩]?([\d,.]+)/);
    if (!m52) continue;
    const lo = parseFloat(m52[1].replace(/,/g, ''));
    const hi = parseFloat(m52[2].replace(/,/g, ''));
    if (lo <= 0 || !isFinite(hi)) continue;
    const ratio = hi / lo;
    if (ratio < 10) continue;
    audit.fixes.unrealistic52WRange.push(`${p.ticker}:${m52[1]}-${m52[2]} (${ratio.toFixed(1)}x)`);
    p.action = 'watch';
    p.critiqueNote = (p.critiqueNote ? p.critiqueNote + ' | ' : '') +
      `52주 범위 비현실(${ratio.toFixed(1)}x) — split/통화/데이터 오류 의심, 진입 보류`;
  }

  // 6e. stopLossRationale 가격 mismatch 검출만 (자동 교정 X — false positive 위험)
  if (Array.isArray(r.stopLossRationale)) {
    for (const sr of r.stopLossRationale) {
      const p = r.portfolio.find(x => x.ticker === sr.ticker);
      if (!p) continue;
      const stopP = parseFirstPriceMjs(p.stopLoss);
      if (!stopP) continue;
      const matches = sr.rationale?.match(/[$₩][\d,.]+/g) || [];
      const vals = matches.map(m => parseFloat(m.replace(/[$₩,]/g, ''))).filter(v => v > 0);
      const inconsistent = vals.find(v => v < stopP * 0.5 || v > stopP * 2);
      if (!inconsistent) continue;
      audit.fixes.stopRationaleMismatch.push(`${sr.ticker}:portfolio=${stopP} vs rationale=${inconsistent} (참고가격, 검증 필요)`);
    }
  }

  // 6c. companyChanges.name KR_NAMES 매핑 + 문자열-null coerce
  if (Array.isArray(r.companyChanges)) {
    for (const c of r.companyChanges) {
      // 2026-07-01: LLM 이 nullable 산문(nextCheck 등)을 JS null 대신 문자열 "null"/"undefined"/"none" 으로
      //   출력 → ReportPage 의 `c.nextCheck &&` 가드를 통과해 화면에 "다음 확인: null" 렌더(render-audit nan_undef).
      //   문자열-null → 실제 null 로 정규화(가드가 잡아 미표시). 렌더결함은 데이터 verify(0)가 못 잡아 렌더감사가 포착.
      for (const f of ['nextCheck', 'whyMatters', 'keyChange']) {
        if (typeof c[f] === 'string' && /^\s*(null|undefined|none|nan|n\/a|없음)\s*$/i.test(c[f])) c[f] = null;
      }
      const expected = KR_NAMES_HARNESS[c.ticker?.toUpperCase()];
      if (expected && c.name !== expected) {
        audit.fixes.companyChangeName.push(`${c.ticker}:"${c.name}"→"${expected}"`);
        c.name = expected;
      }
    }
  }

  // 6f. US ticker → name 권위 맵 (company-names.json 499 + 큐레이션) — CPRT/SMCI/MU 류 환각 차단
  //   2026-08-22: 표시명을 권위값으로 통일하는 건 그대로 두되 **기록**은 다른 회사일 때만 한다.
  //   종전에는 `"Visa"→"Visa Inc."` 같은 정상 축약형까지 모델 결함으로 적어
  //   harness_usNameMismatch 가 주당 32건 쌓였다(대부분 노이즈). 진짜 결함이 그 안에 묻힌다.
  for (const p of r.portfolio) {
    const expected = US_NAME_LOOKUP[p.ticker?.toUpperCase()];
    if (expected && p.name !== expected) {
      if (!sameCompany(expected, p.name)) audit.fixes.usNameMismatch.push(`${p.ticker}:portfolio "${p.name}"→"${expected}"`);
      p.name = expected;
    }
  }
  if (Array.isArray(r.companyChanges)) {
    for (const c of r.companyChanges) {
      const expected = US_NAME_LOOKUP[c.ticker?.toUpperCase()];
      if (expected && c.name !== expected) {
        if (!sameCompany(expected, c.name)) audit.fixes.usNameMismatch.push(`${c.ticker}:companyChanges "${c.name}"→"${expected}"`);
        c.name = expected;
      }
    }
  }

  // 6g. targetBull 합리성 — entry 대비 2x 초과 또는 target 대비 1.6x 초과 시 축소
  for (const p of r.portfolio) {
    if (!p.targetBull) continue;
    const tb = parseFirstPriceMjs(p.targetBull);
    const t = parseFirstPriceMjs(p.target);
    const e = parseFirstPriceMjs(p.entryZone);
    if (tb == null || t == null || e == null || e <= 0) continue;
    const bullVsEntry = tb / e;
    const bullVsTarget = tb / t;
    if (bullVsEntry <= 2.0 && bullVsTarget <= 1.6) continue;
    const sym = (p.targetBull.match(/^[₩$€]/)?.[0]) ?? '$';
    const newBull = t * 1.2;
    const fmt = sym === '₩'
      ? (n) => `₩${Math.round(n).toLocaleString('en-US')}`
      : (n) => `${sym}${n.toFixed(2)}`;
    audit.fixes.targetBullUnrealistic.push(
      `${p.ticker}:targetBull ${p.targetBull}→${fmt(newBull)} (${bullVsEntry.toFixed(1)}x entry)`,
    );
    p.targetBull = fmt(newBull);
    p.critiqueNote = (p.critiqueNote ? p.critiqueNote + ' | ' : '') +
      `targetBull ${bullVsEntry.toFixed(1)}x of entry — 자동 축소`;
  }

  // 6h. action=buy 인데 critique/risk 에 경고 키워드 → watch 강등
  for (const p of r.portfolio) {
    if (p.action !== 'buy') continue;
    const notes = `${p.critiqueNote ?? ''} ${p.riskNote ?? ''}`;
    const matched = ACTION_DOWNGRADE_PATTERNS_HARNESS.find(re => re.test(notes));
    if (!matched) continue;
    audit.fixes.actionCritiqueMismatch.push(`${p.ticker}:buy→watch (note 매칭)`);
    p.action = 'watch';
  }

  // 6i. stopLossRationale "손절선 ~X" → portfolio.stopLoss 값으로 통일
  // native 통화 기준 + thousand-separator 포맷 통일 (KR: ₩1,805,130 / US: $200.26)
  if (Array.isArray(r.stopLossRationale)) {
    for (const sr of r.stopLossRationale) {
      const p = r.portfolio.find(x => x.ticker === sr.ticker);
      if (!p) continue;
      const stopP = parseFirstPriceMjs(p.stopLoss);
      if (!stopP) continue;
      const m = sr.rationale?.match(/손절선\s*~\s*([$₩€])?([\d,.]+)/);
      if (!m) continue;
      const rationaleStop = parseFloat(m[2].replace(/,/g, ''));
      if (!isFinite(rationaleStop) || rationaleStop === stopP) continue;
      if (Math.abs(rationaleStop - stopP) / stopP < 0.05) continue;
      const native = nativeCurrencyForTickerMjs(sr.ticker);
      const isKR = native === '₩';
      const formatted = isKR
        ? `${native}${Math.round(stopP).toLocaleString()}`
        : `${native}${parseFloat(stopP.toFixed(2))}`;
      sr.rationale = sr.rationale.replace(
        /손절선\s*~\s*[$₩€]?[\d,.]+/,
        `손절선 ~${formatted}`,
      );
      audit.fixes.stopRationaleAligned.push(`${sr.ticker}:${rationaleStop}→${stopP}`);
    }
  }

  // 6j. 통화 일관성 — native 통화와 다른 기호 사용 OR 단위 누락 시 자동 교정
  for (const p of r.portfolio) {
    const native = nativeCurrencyForTickerMjs(p.ticker);
    const isKR = native === '₩';
    const fmt = n => isKR ? `${native}${Math.round(n).toLocaleString()}` : `${native}${parseFloat(n.toFixed(2))}`;
    const fields = [['entryZone', 'entry'], ['stopLoss', 'stop'], ['target', 'target'], ['targetBull', 'targetBull']];
    const mismatches = [];
    for (const [key, label] of fields) {
      const val = p[key];
      if (!val) continue;
      const sym = String(val).match(/[₩$€]/)?.[0];
      // 1) 다른 기호 사용 → 자동 교정 ($ → ₩ for KR)
      if (sym && sym !== native) {
        mismatches.push(`${label}=${sym}→${native}`);
        p[key] = String(val).replace(/[₩$€]/g, native);
      }
      // 2) 단위 누락 (KR ticker 인데 ₩ 없음) → 자동 추가
      else if (!sym && isKR) {
        mismatches.push(`${label}=naked→${native}`);
        // 숫자만 있는 zone: "115000-120000" → "₩115,000-₩120,000"
        p[key] = String(val).replace(/(\d[\d,]*\.?\d*)/g, (_, n) => fmt(parseFloat(n.replace(/,/g, ''))));
      }
    }
    if (mismatches.length > 0) {
      audit.fixes.currencyMismatch.push(`${p.ticker} (native ${native}): ${mismatches.join(', ')}`);
    }
  }

  // 6j-2. stopLossRationale 텍스트의 통화 기호 + "현재 ~X" 가격 교정 (2026-05-24 사건)
  // 사건: KR 종목인데 rationale 에 "현재 $292500 → 손절선 ~$272025.00" 표시 — $ 잘못 사용 +
  // portfolio.stopLoss(₩272,025) 와 rationale 의 "현재" 숫자 mismatch. 6e 는 마킹만, 6i 는
  // "손절선 ~" 만 고침 → "현재 ~" 와 통화 기호 잔존.
  // portfolio 에 없는 orphan stopLossRationale 도 통화 기호 정규화 대상 (005930/000660 사건).
  if (Array.isArray(r.stopLossRationale)) {
    for (const sr of r.stopLossRationale) {
      if (!sr.rationale) continue;
      const native = nativeCurrencyForTickerMjs(sr.ticker);
      const isKR = native === '₩';
      const fmt = n => isKR ? `${native}${Math.round(n).toLocaleString()}` : `${native}${parseFloat(n.toFixed(2))}`;
      let modified = false;
      const before = sr.rationale;
      // (a) 잘못된 통화 기호: KR ticker 인데 $X (200MA/50MA 안의 ₩ 표기는 그대로 유지 —
      //     그 안은 이미 native 기호 ₩ 사용중). 따라서 단순히 "$digit" 패턴만 잡아서 교체.
      if (isKR) {
        const swapped = sr.rationale.replace(/\$(\d)/g, `${native}$1`);
        if (swapped !== sr.rationale) {
          modified = true;
          sr.rationale = swapped;
        }
      }
      // (b) "현재 ~X" 가격을 livePrices 기반으로 재계산 (있을 때만)
      const lp = livePrices?.get(sr.ticker)?.price;
      if (lp && lp > 0) {
        const rxCurrent = /현재\s*[$₩€]?\s*([\d,.]+)/;
        const cm = sr.rationale.match(rxCurrent);
        if (cm) {
          const oldVal = parseFloat(cm[1].replace(/,/g, ''));
          // livePrice 와 50% 이상 차이날 때만 교정 (LLM 이 split-adjusted 가격을 가져왔을 수도 있음)
          if (isFinite(oldVal) && (oldVal < lp * 0.5 || oldVal > lp * 2)) {
            sr.rationale = sr.rationale.replace(rxCurrent, `현재 ${fmt(lp)}`);
            modified = true;
          }
        }
      }
      if (modified) {
        audit.fixes.currencyMismatch.push(`${sr.ticker} stopLossRationale: ${before.slice(0, 60)}... → 통화/현재가 교정`);
      }
    }
  }

  // 6j-3. 통화 표기 정규화 — 값·기호 교정이 모두 끝난 *뒤에* 온다.
  //   2026-08-20 에 이 패스를 6i 직후에 뒀다가 2026-08-21 발간본에 ₩1,299,210.00 · ₩36,130.50
  //   (원화에 소수점) 6건이 다시 나왔다. 함수는 정상이었고 순서가 틀렸다:
  //   6j-2 (a) 가 KR 종목의 "$숫자"를 "₩숫자"로 *기호만* 바꾸는데, 그보다 앞에서 돌면
  //   그 시점 문자열은 아직 "$1,299,210.00" 이라 달러 규칙상 소수 2자리가 정상이라 통과하고,
  //   이후 기호가 ₩ 로 바뀌며 위법 표기가 된다.
  //   서식은 마지막에 — 값 교정의 결과물까지 포함해 맞춘다.
  if (Array.isArray(r.stopLossRationale)) {
    for (const sr of r.stopLossRationale) {
      if (typeof sr.rationale !== 'string') continue;
      const before = sr.rationale;
      sr.rationale = normalizeCurrencyText(before);
      if (sr.rationale !== before) audit.fixes.stopRationaleAligned.push(`${sr.ticker}:표기정규화`);
    }
  }

  // 6k. Ban list 강등 — data/ban-list.json (analyze-recs.mjs --export 산출)
  // 과거 평가에서 2+ stop_loss + 0 hits OR avg_pnl < -10% 인 ticker 는
  // action=watch + confidence=low 로 강등하고 critiqueNote 에 사유 부착.
  for (const p of r.portfolio) {
    const banned = BAN_LIST_HARNESS.get(p.ticker?.toUpperCase());
    if (!banned) continue;
    const wasAction = p.action;
    const wasConf = p.confidence;
    p.action = 'watch';
    p.confidence = 'low';
    p.critiqueNote = (p.critiqueNote ? p.critiqueNote + ' | ' : '') +
      `과거 평가 부진 (${banned.reason}, eval=${banned.evaluated}/hits=${banned.hits}/stops=${banned.stops}/pnl=${banned.avg_pnl}%) — action 강등`;
    audit.fixes.bannedDowngrade.push(`${p.ticker}:${wasAction}/${wasConf}→watch/low (${banned.reason})`);
  }

  // 7. insiderSignals.filings type
  if (Array.isArray(r.insiderSignals)) {
    for (const sig of r.insiderSignals) {
      if (Array.isArray(sig.filings)) {
        const before = JSON.stringify(sig.filings);
        sig.filings = sig.filings[0] ?? 0;
        audit.fixes.insiderFilingsType.push(`${sig.ticker ?? '?'}:array${before}→${sig.filings}`);
      } else if (typeof sig.filings === 'string') {
        const before = sig.filings;
        sig.filings = parseInt(sig.filings, 10) || 0;
        audit.fixes.insiderFilingsType.push(`${sig.ticker ?? '?'}:string"${before}"→${sig.filings}`);
      }
    }
  }

  // 7. sectorAllocation 합산 정규화
  if (Array.isArray(r.sectorAllocation) && r.sectorAllocation.length > 0) {
    const sum = r.sectorAllocation.reduce((a, x) => a + (x.pct ?? 0), 0);
    if (sum > 0 && Math.abs(sum - 100) > 2) {
      const scale = 100 / sum;
      r.sectorAllocation.forEach(x => { x.pct = Math.round((x.pct ?? 0) * scale); });
      const drift = 100 - r.sectorAllocation.reduce((a, x) => a + x.pct, 0);
      if (drift !== 0) r.sectorAllocation[0].pct += drift;
      // 2026-06-14: pct 스케일 후 stance 재계산 — 종전엔 stance 가 스케일 前 pct 로 굳어져 'pct↔stance 불일치'
      //   (불변식 probe 가 cron 산출물에서 1건 포착). 표시 pct 로 일관(canonicalize 와 동일 규칙).
      r.sectorAllocation.forEach(x => { const p = x.pct ?? 0; x.stance = p >= 25 ? 'overweight' : p >= 12 ? 'neutral' : 'underweight'; });
      audit.fixes.sectorAllocSum = { from: sum, to: 100 };
    }
  }

  // 8. portfolio.allocation 합산 정규화
  // 2026-07-03 (afternoon 삼성화재 100% 사건): veto 로 종목이 대량 탈락해 1~2개만 남으면 100 정규화가
  //   몰빵을 만든다(프롬프트 정책 "single ≤25%" 위반 + '현금도 포지션' doctrine 무시). 종목 수가 적으면
  //   개별 25% 캡 → 합계 <100 허용(잔여=현금), portfolioRiskNote 에 명시.
  // 2026-08-20: 심판이 기록한 레짐 배수(_regimeFactor)를 먼저 반영한다. 종전에는 여기서 무조건
  //   100 으로 되돌려, 시장국면에 따른 노출 축소가 통째로 무효화됐다(넣어도 효과가 없던 상태).
  //   축소분은 재분배하지 않고 '현금'으로 명시한다 — 저장소의 '현금도 포지션' 규율과 동일한 처리.
  const pSum = r.portfolio.reduce((a, x) => a + (x.allocation ?? 0), 0);
  const hasRegime = r.portfolio.some(x => typeof x._regimeFactor === 'number' && x._regimeFactor < 1);
  if (hasRegime && pSum > 0) {
    for (const x of r.portfolio) x.allocation = Math.max(0, (x.allocation ?? 0) * (x._regimeFactor ?? 1));
    const scaledSum = r.portfolio.reduce((a, x) => a + x.allocation, 0);
    const investTarget = Math.round(100 * (scaledSum / pSum));   // 축소 비율만큼 투자비중을 낮춘다
    const norm = normalizeAllocations(r.portfolio, {
      regimeCashReserve: 100 - investTarget,
      maxSingle: r.portfolio.length < 4 ? 25 : 0,
    });
    r.portfolio = norm.portfolio;
    if (norm.note) {
      const cashNote = `시장국면(레짐) 감안 노출 축소 — ${norm.note}`;
      r.portfolioRiskNote = r.portfolioRiskNote ? `${cashNote} ${r.portfolioRiskNote}` : cashNote;
    }
    audit.fixes.portfolioAllocSum = { from: pSum, to: norm.to, cashReserve: norm.cashReserve, regime: true };
  } else if (r.portfolio.length > 0 && r.portfolio.length < 4) {
    const norm = normalizeAllocations(r.portfolio, { regimeCashReserve: 0, maxSingle: 25 });
    r.portfolio = norm.portfolio;
    if (norm.cashReserve > 0) {
      const cashNote = `규율상 신규매수 후보 부족(과열/칼받기 veto 대량 탈락) — ${norm.note}`;
      r.portfolioRiskNote = r.portfolioRiskNote ? `${cashNote} ${r.portfolioRiskNote}` : cashNote;
    }
    audit.fixes.portfolioAllocSum = { from: pSum, to: norm.to, cashReserve: norm.cashReserve };
  } else if (pSum > 0 && Math.abs(pSum - 100) > 2) {
    const norm = normalizeAllocations(r.portfolio, { regimeCashReserve: 0 });
    r.portfolio = norm.portfolio;
    audit.fixes.portfolioAllocSum = { from: pSum, to: norm.to };
  }
  for (const x of r.portfolio) delete x._regimeFactor;   // 내부 필드는 발간물에 남기지 않는다

  audit.totalFixes =
    audit.fixes.krNameMismatch.length +
    audit.fixes.rationaleDedup.length +
    audit.fixes.insiderFilingsType.length +
    (audit.fixes.sectorAllocSum ? 1 : 0) +
    (audit.fixes.portfolioAllocSum ? 1 : 0) +
    audit.fixes.buyLowConfidence.length +
    audit.fixes.stopLossDeep.length +
    audit.fixes.targetBullInverted.length +
    audit.fixes.stopLossAboveEntry.length +
    audit.fixes.entryFar50MA.length +
    audit.fixes.companyChangeName.length +
    audit.fixes.unrealistic52WRange.length +
    audit.fixes.stopRationaleMismatch.length +
    audit.fixes.usNameMismatch.length +
    audit.fixes.targetBullUnrealistic.length +
    audit.fixes.actionCritiqueMismatch.length +
    audit.fixes.stopRationaleAligned.length +
    audit.fixes.currencyMismatch.length +
    audit.fixes.bannedDowngrade.length;

  if (audit.totalFixes > 0) {
    console.log(`\n  [harness] ${audit.totalFixes} 결함 자동 교정/검출:`);
    if (audit.fixes.krNameMismatch.length) console.log(`    - KR name: ${audit.fixes.krNameMismatch.join(', ')}`);
    if (audit.fixes.companyChangeName.length) console.log(`    - companyChanges name: ${audit.fixes.companyChangeName.join(', ')}`);
    if (audit.fixes.rationaleDedup.length) console.log(`    - rationale dup: ${audit.fixes.rationaleDedup.join(', ')}`);
    if (audit.fixes.insiderFilingsType.length) console.log(`    - filings type: ${audit.fixes.insiderFilingsType.join(', ')}`);
    if (audit.fixes.sectorAllocSum) console.log(`    - sectorAlloc sum ${audit.fixes.sectorAllocSum.from}→100`);
    if (audit.fixes.portfolioAllocSum) console.log(`    - portfolio alloc sum ${audit.fixes.portfolioAllocSum.from}→100`);
    if (audit.fixes.buyLowConfidence.length) console.log(`    - buy+low: ${audit.fixes.buyLowConfidence.join(', ')}`);
    if (audit.fixes.stopLossDeep.length) console.warn(`    ⚠️  stopLoss deep: ${audit.fixes.stopLossDeep.join(', ')}`);
    if (audit.fixes.stopLossAboveEntry.length) console.warn(`    ⚠️  stop>=entry: ${audit.fixes.stopLossAboveEntry.join(', ')}`);
    if (audit.fixes.entryFar50MA.length) console.warn(`    🔧 entry≠50MA 자동교정 + watch강등: ${audit.fixes.entryFar50MA.join(', ')}`);
    if (audit.fixes.targetBullInverted.length) console.warn(`    ⚠️  bull < base: ${audit.fixes.targetBullInverted.join(', ')}`);
    if (audit.fixes.unrealistic52WRange.length) console.warn(`    🔧 52주 비현실 → watch강등: ${audit.fixes.unrealistic52WRange.join(', ')}`);
    if (audit.fixes.stopRationaleMismatch.length) console.warn(`    🔧 stop 가격 통일: ${audit.fixes.stopRationaleMismatch.join(', ')}`);
    if (audit.fixes.usNameMismatch.length) console.warn(`    🔧 US name: ${audit.fixes.usNameMismatch.join(', ')}`);
    if (audit.fixes.targetBullUnrealistic.length) console.warn(`    🔧 targetBull 축소: ${audit.fixes.targetBullUnrealistic.join(', ')}`);
    if (audit.fixes.actionCritiqueMismatch.length) console.warn(`    🔧 action 강등: ${audit.fixes.actionCritiqueMismatch.join(', ')}`);
    if (audit.fixes.stopRationaleAligned.length) console.warn(`    🔧 stopRationale 정렬: ${audit.fixes.stopRationaleAligned.join(', ')}`);
    if (audit.fixes.currencyMismatch.length) console.warn(`    ⚠️  통화 불일치: ${audit.fixes.currencyMismatch.join(', ')}`);
    if (audit.fixes.bannedDowngrade.length) console.warn(`    🚫 ban-list 강등: ${audit.fixes.bannedDowngrade.join(', ')}`);
  } else {
    console.log(`  [harness] ✅ 결함 없음 — 깨끗한 출력`);
  }
  return audit;
}

function qualityCheck(report) {
  const issues = [];
  const warnings = [];
  if (isGarbage(report.thesis, garbageMinLen(GARBAGE_MIN_LEN.thesis)))
    issues.push(`thesis GARBAGE: "${report.thesis}"`);
  if (isGarbage(report.macroAnalysis, garbageMinLen(GARBAGE_MIN_LEN.macroAnalysis)))
    issues.push(`macroAnalysis GARBAGE: "${report.macroAnalysis?.slice(0, 60)}"`);
  if (isGarbage(report.technicalAnalysis, garbageMinLen(GARBAGE_MIN_LEN.technicalAnalysis)))
    issues.push(`technicalAnalysis GARBAGE: "${report.technicalAnalysis?.slice(0, 60)}"`);
  if (!report.portfolio?.length) issues.push('portfolio EMPTY');
  // 2026-08-21: 종전 `!report.marketNarrative` 는 *존재*만 봤다. JS 에서 !{} 는 false 라
  //   빈 객체가 통과한다. 실제로 오늘 afternoon 보고서가 marketNarrative:{} 로 통과했다
  //   (로그: "❌ marketNarrative" 를 찍고도 "품질 점수: 90/100 ✅ 통과").
  //   같은 파일의 체크리스트는 !!(marketNarrative?.why) 로, 점수 가산은 (?.why || ?.story) 로
  //   이미 *내용*을 본다 — 차단 게이트만 어긋나 있었다. 표시가 ❌ 인데 통과시키면 게이트가 아니라 장식이다.
  //   verify-report 의 narrative_card_empty 는 발간 경로에서 돌지 않으므로 최종 방어선도 없었다.
  if (!report.marketNarrative?.why && !report.marketNarrative?.story) issues.push('marketNarrative MISSING');
  if (!report.regionStances || Object.keys(report.regionStances).length === 0) issues.push('regionStances MISSING');
  // 2026-06-13: shortSqueeze 는 외부 데이터(공매도/스퀴즈) 소스 의존 — 일시 down 시 빈 섹션이 *완벽한*
  //   리포트(포트폴리오·verdict·계약상세 정상, verify 0결함)를 hard-fail 시켜 더 나쁜 옛 리포트가
  //   라이브 잔존하던 사건 fix. 핵심(thesis/portfolio/narrative/regionStances) 아니므로 warning 으로
  //   강등 — 점수 페널티는 받되 발간 차단은 안 함. 소스 복구 시 자동 재출현.
  // 2026-09-18: 빈 이유가 둘이 됐다. 첫 등재만 싣게 바꾼 뒤로는 **새로 잡힌 종목이 없어서** 비는 회차가
  //   대부분이다(과거 기록으로 모의하니 64%). 그걸 "소스 down" 이라고 적으면 멀쩡한 동작을 고장으로 읽는다.
  if (!report.shortSqueeze?.length) {
    warnings.push(report._squeezeNoFresh
      ? 'shortSqueeze 비어 있음 (신규 종목 없음 — 첫 등재만 싣는 규칙, 정상)'
      : 'shortSqueeze MISSING (외부 소스 일시 down — 비차단)');
  }

  // Ticker duplicate check — catches NVDA + NVIDIA both surviving dedup
  if (Array.isArray(report.portfolio) && report.portfolio.length > 0) {
    const tickersSeen = new Map(); // normalizedKey → original ticker
    for (const p of report.portfolio) {
      const raw = p.ticker ?? '';
      const norm = raw.toUpperCase().replace(/[\s.]/g, '');
      if (tickersSeen.has(norm)) {
        issues.push(`ticker DUPLICATE: "${raw}" ≡ "${tickersSeen.get(norm)}" (alias not resolved)`);
      } else {
        // 2026-09-15: 표기 차이(NVDA/NVIDIA)만 보던 검사라 **같은 회사의 다른 종류주**를 놓쳤다.
        //   GOOGL 과 GOOG 은 정규화해도 다른 문자열이라 통과했고, 한 회사에 43% 가 실렸다.
        const twin = [...tickersSeen.values()].find((prev) => sameCompanyByTicker(raw, prev));
        if (twin) issues.push(`same company TWICE: "${raw}" ≡ "${twin}" (다른 종류주 — 한 회사에 두 자리)`);
        tickersSeen.set(norm, raw);
      }
    }
  }

  // Portfolio count warnings (not gate-failures, but score penalties)
  const portLen = report.portfolio?.length ?? 0;
  if (portLen > 0 && portLen < 4) warnings.push(`portfolio COUNT LOW: ${portLen} (생성부실 의심 — 고확신만이면 정상, 12 강제 폐지 2026-06-14)`);
  // 2026-06-23 (사용자: "포트폴리오는 지역무관으로"): US/KR 별 floor 경고 폐지 — 지역 균형 강제 안 함(한쪽 0 정상).

  // Cross-ticker catalyst duplication check
  if (Array.isArray(report.portfolio)) {
    const catalystKeys = new Map(); // normalized key → ticker
    for (const p of report.portfolio) {
      for (const c of (p.catalysts ?? [])) {
        if (!c || typeof c !== 'string') continue;
        const key = c.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 60);
        if (catalystKeys.has(key)) {
          warnings.push(`cross-ticker catalyst DUPLICATE: "${c.slice(0, 50)}" (${p.ticker} ≡ ${catalystKeys.get(key)})`);
        } else {
          catalystKeys.set(key, p.ticker);
        }
      }
    }
  }

  let score = 0;
  if ((report.thesis?.length ?? 0) >= garbageMinLen(GARBAGE_MIN_LEN.thesis))               score += 15;
  if ((report.macroAnalysis?.length ?? 0) >= garbageMinLen(GARBAGE_MIN_LEN.macroAnalysis))  score += 15;
  if ((report.technicalAnalysis?.length ?? 0) >= garbageMinLen(GARBAGE_MIN_LEN.technicalAnalysis)) score += 10;
  if ((report.fundamentalAnalysis?.length ?? 0) >= garbageMinLen(GARBAGE_MIN_LEN.fundamentalAnalysis)) score += 10;
  if (portLen >= 5)       score += 15;
  else if (portLen >= 2)  score += 8;  // partial credit — 2-4 items
  if ((report.riskEvents?.length ?? 0) >= 1)                                                 score += 5;
  if (Object.keys(report.regionStances ?? {}).length >= 2)                                   score += 5;
  if ((report.shortSqueeze?.length ?? 0) >= 1)                                               score += 5;
  if ((report.insiderSignals?.length ?? 0) >= 1)                                             score += 3;
  if ((report.stopLossRationale?.length ?? 0) >= 1)                                          score += 5;
  if (report.marketNarrative?.why || report.marketNarrative?.story)                          score += 5;
  if ((report.companyChanges?.length ?? 0) >= 1)                                             score += 7;
  return { ok: issues.length === 0, issues, warnings, score };
}

// ── Redis 업로드 ────────────────────────────────────────────────────────────────
async function redisPost(body) {
  const url = env.UPSTASH_REDIS_REST_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) { console.error('Upstash env not set'); process.exit(1); }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const d = await res.json();
  return d.result === 'OK';
}
async function redisSet(key, value, exSeconds) {
  const cmd = exSeconds
    ? ['SET', key, JSON.stringify(value), 'EX', String(exSeconds)]
    : ['SET', key, JSON.stringify(value)];
  return redisPost(cmd);
}

// 2026-08-20: 세션 판정을 data/report-sessions.json 단일소스로 이관(scripts/lib/report-sessions.mjs).
//   종전에는 구간(6/11/15/20/23)이 이 함수에 리터럴로 박혀 있어, JSON 을 고쳐도 파이프라인이 안 따라왔고
//   트리거 시각을 앞당기면 세션 라벨이 뒤집혔다(04:40 실행 → 'midnight' 오라벨 → 파일명/Redis 키 오염).
//   스케줄러는 --session=<id> 를 명시한다. 미지정 시 벽시계 역산은 이관 전과 100% 동일(회귀테스트로 고정).
function getSession() {
  return SESSIONS.resolveSession(args, Date.now());
}

/**
 * 2026-05-29: 세션별 시장 focus — 한국 시간대 + 글로벌 장 일정 매칭.
 *   morning  06:50 KST → US 장 마감 직후 (전일 22:00 UTC) → US-focused
 *   afternoon 15:50 KST → KR 장 마감 직후 (15:30 KST) → KR-focused
 *   evening  21:20 KST → US 장 시작 직후 (= 09:35 EST) → US-premarket + 글로벌
 *
 * 보고서에 sessionFocus 메타 + prompt 에 inject — LLM 이 해당 시장 종목 비중 강화.
 */
// 2026-06-05 (b) 세션 가중 context: 8B 가 세션 핵심 신호에 attention 집중하도록 dataPriority 추가.
//   US 세션 = US SEC 신호(13F/Form4/13D-G/N-PORT/options) 우선, KR 세션 = KR 수급/공시/공급망 우선.
//   모델 교체 없이(VRAM 무관) 프롬프트 attention 만 재가중 — 즉시 품질↑, 안전한 변경.
const US_PRIORITY = [
  'Institutional + Insider Signals (US 13F 누적 + Form4 집중매수)',
  '13D/G 대량보유 변동 (액티비스트/대주주)',
  'Unusual Options Flow (스마트머니 방향성)',
  'Short Squeeze Candidates (숏 커버 촉매)',
  'N-PORT 뮤추얼펀드 보유 변화',
];
const KR_PRIORITY = [
  'Korea Flow — 기관·외국인 수급 (당일 순매수 방향)',
  'KR 내부자/공시 신호 + 공급망 변화 (Supply Chain Signals)',
  'Sector Valuations (KR 업종 밸류에이션)',
  'Institutional 신호 (글로벌 13F — KR ADR/대형주 한정)',
];
// 2026-11-11: 장 phase 는 회차 이름이 아니라 *실행 시각*에서 계산한다(lib/market-phase). 회차가 14:30 등으로
//   옮겨지고 서머타임이 끝나 상수 다섯 중 넷이 틀렸다 — 14:35 보고서가 장중 숫자를 '당일 종가 확정'이라 썼다.
//   데이터를 받는 실행 시작 시각 한 번으로 고정한다.
const RUN_PHASES = marketPhases(new Date());
const short = phaseWord;
const PHASE_NOTE = phaseNote(RUN_PHASES);
function getSessionFocus(session) {
  switch (session) {
    case 'morning':
      return {
        primary: 'us',
        secondary: ['global'],
        label: `US ${short(RUN_PHASES.us)}`,
        marketWeight: { us: 60, kr: 20, global: 20 },
        marketPhases: { kr: phaseWord(RUN_PHASES.kr), us: phaseWord(RUN_PHASES.us) },
        dataPriority: US_PRIORITY,
      };
    case 'afternoon':
      return {
        primary: 'kr',
        secondary: ['japan', 'china'],
        label: `KR ${short(RUN_PHASES.kr)} + 아시아`,
        marketWeight: { kr: 50, us: 25, asia: 25 },
        marketPhases: { kr: phaseWord(RUN_PHASES.kr), us: phaseWord(RUN_PHASES.us) },
        dataPriority: KR_PRIORITY,
      };
    case 'evening':
      return {
        primary: 'us',
        secondary: ['premarket', 'global'],
        label: `US ${short(RUN_PHASES.us)}`,
        marketWeight: { us: 70, global: 20, kr: 10 },
        marketPhases: { kr: phaseWord(RUN_PHASES.kr), us: phaseWord(RUN_PHASES.us) },
        dataPriority: US_PRIORITY,
      };
    case 'noon':
      // 12:00 KST = 03:00 UTC → KR 장중 + 아시아 활발, US 마감.
      return {
        primary: 'kr',
        secondary: ['china', 'japan'],
        label: `KR ${short(RUN_PHASES.kr)} + 아시아`,
        marketWeight: { kr: 50, asia: 30, us: 20 },
        marketPhases: { kr: phaseWord(RUN_PHASES.kr), us: phaseWord(RUN_PHASES.us) },
        dataPriority: KR_PRIORITY,
      };
    case 'midnight':
      // 00:00 KST = 15:00 UTC → US 장중(오전), 글로벌. KR 마감.
      return {
        primary: 'us',
        secondary: ['global'],
        label: `US ${short(RUN_PHASES.us)}`,
        marketWeight: { us: 65, global: 20, kr: 15 },
        marketPhases: { kr: phaseWord(RUN_PHASES.kr), us: phaseWord(RUN_PHASES.us) },
        dataPriority: US_PRIORITY,
      };
    default:
      return { primary: 'global', secondary: [], label: '글로벌', marketWeight: {}, marketPhases: { kr: '—', us: '—' }, dataPriority: [...US_PRIORITY, ...KR_PRIORITY] };
  }
}

/**
 * 2026-05-29: 정시 발간 — 보고서 완료 후 target 시간까지 sleep.
 *   morning  → 07:00 KST
 *   afternoon → 16:00 KST
 *   evening  → 21:30 KST
 */
function getPublishTarget(session) {
  // 발간시각(publishKst)·익일 처리 규칙은 scripts/lib/report-sessions.mjs 가 JSON 에서 읽어 계산한다.
  return SESSIONS.getPublishTarget(session, Date.now());
}


// 보고서 KST 날짜 = 발간 target 날짜. midnight(23:40 생성→익일 00:00 발간)은 익일 날짜를 써야
//   파일명/Redis 키가 웹 읽기(00:00~ midnight 조회)와 일치하고 SESSION_RANK 시간순 정렬도 맞다.
function getReportKstDate(session) {
  return SESSIONS.getReportKstDate(session, Date.now());
}

async function sleepUntilPublishTarget(session) {
  const { target, waitMs } = getPublishTarget(session);
  const hhmm = target.toISOString().slice(11, 16);
  // 2026-08-20: 판정을 scripts/lib/report-sessions.mjs 로 옮겼다. 종전에는 "waitMs > 25분이면 수동 실행"
  //   이라는 시간 임계값이 여기 박혀 있었는데, 25분은 리드타임 20분 시절의 상수라 리드타임을 90분으로
  //   올리자 예약 실행이 43분 일찍 끝나면 '수동'으로 오판해 즉시 발간했다(06:17 발간, target 07:00).
  //   시간으로 의도를 추측하지 않고 --session 명시 여부로 가른다.
  const d = SESSIONS.publishWaitDecision({
    session, waitMs, explicit: SESSIONS.isExplicitSession(args),
  });
  if (!d.wait) {
    console.log(`  [정시 발간] target ${hhmm} KST — ${d.reason}`);
    return;
  }
  console.log(`  [정시 발간] target ${hhmm} KST 까지 ${Math.round(waitMs / 1000)}s wait... (${d.reason})`);
  await new Promise(r => setTimeout(r, waitMs));
}

// ── Step 2: 파일 → Redis 업로드 ────────────────────────────────────────────────
async function uploadFromFile(filePath) {
  let resolved = filePath;
  if (filePath === 'latest') {
    if (!existsSync(REPORTS_DIR)) { console.error('reports/ 디렉토리 없음'); process.exit(1); }
    const { statSync } = await import('fs');
    const files = readdirSync(REPORTS_DIR)
      .filter(f => f.endsWith('.json'))
      .map(f => ({ f, mtime: statSync(resolve(REPORTS_DIR, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    if (!files.length) { console.error('reports/ 에 파일 없음'); process.exit(1); }
    resolved = resolve(REPORTS_DIR, files[0].f);
    console.log(`최신 파일: ${basename(resolved)}`);
  } else {
    resolved = resolve(process.cwd(), filePath);
  }

  let report;
  try {
    report = JSON.parse(readFileSync(resolved, 'utf8'));
  } catch (e) { console.error('파일 읽기 실패:', e.message); process.exit(1); }

  console.log('\n=== 품질 게이트 검사 ===');
  const { ok, issues, warnings, score } = qualityCheck(report);
  console.log(`품질 점수: ${score}/100`);
  if (warnings?.length) {
    console.log('⚠️  경고 (업로드는 허용):');
    for (const w of warnings) console.log('   WARN:', w);
  }
  if (issues.length) {
    console.log('❌ 게이트 오류:');
    for (const i of issues) console.log('   ERROR:', i);
  } else {
    console.log('✅ 품질 검사 통과');
  }
  if (!ok) {
    console.error('\n❌ 품질 게이트 실패 — 업로드 중단됨.');
    console.error('   보고서를 직접 수정한 후 다시 시도.');
    process.exit(1);
  }

  // 2026-06-17 (사용자 "fallback 보고서 절대 못올라가게"): source fail-closed 게이트. 정상 발행본은
  //   local-<model>(또는 알려진 cloud provider)만. fallback/missing/deterministic/static/빈값은 업로드 거부 →
  //   Redis 에 fallback 이 '올라가는' 것을 원천 차단(발행 경로). 라우트측 캐싱 차단은 route.ts isFallback 분기.
  const srcStr = String(report.source ?? '');
  if (!/^(local-|gemini|groq|claude|openrouter|qwen|vllm)/i.test(srcStr)) {
    console.error(`\n❌ fallback/비정상 source 보고서 — 발행 차단 (source=${srcStr || '없음'}). Redis 미반영.`);
    process.exit(1);
  }

  const locale = report.locale ?? localeArg;
  const session = report.session ?? getSession();
  const kstNow = new Date(Date.now() + 9 * 3600000);
  const kstDate = getReportKstDate(session);  // midnight 은 발간일(익일) — 웹 읽기 키와 정합
  const sessionKey = `flowvium:investment-strategy:v8:${kstDate}:${session}:${locale}`;
  // 히스토리용 고유 키 (라이브 API와 동일한 방식 — session TTL 만료와 무관)
  const histReportKey = `flowvium:investment-strategy:hist:report:${report.generatedAt}`;
  const staleKeyStr = `flowvium:investment-strategy:stale:v8:${locale}`;

  console.log(`\n=== Redis 업로드 ===`);
  console.log(`session key : ${sessionKey}`);
  console.log(`hist key    : ${histReportKey}`);
  console.log(`stale   key : ${staleKeyStr}`);

  const [ok1, ok2, ok3] = await Promise.all([
    redisSet(sessionKey, report, 86400),          // 1일 — 최신 세션 조회용
    redisSet(histReportKey, report, 90 * 86400),  // 90일 — 히스토리 탭 조회용
    redisSet(staleKeyStr, report, 7 * 86400),
  ]);

  const HIST_KEY = 'flowvium:investment-strategy:history:arr:v1';
  const histMeta = {
    key: histReportKey,  // 고유 키 → 탭 클릭 시 다른 리포트를 덮어쓰지 않음
    generatedAt: report.generatedAt,
    session,
    kstDate: kstNow.toISOString().slice(0, 16).replace('T', ' '),
    stance: report.stance ?? 'neutral',
    thesis: (report.thesis ?? '').slice(0, 80),
    riskLevel: report.riskLevel ?? 'medium',
    source: report.source,
    locale,
  };
  try {
    const url = env.UPSTASH_REDIS_REST_URL;
    const token = env.UPSTASH_REDIS_REST_TOKEN;
    const getRes = await fetch(url, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(['GET', HIST_KEY]),
    });
    const getD = await getRes.json();
    let existing = [];
    try { existing = JSON.parse(typeof getD.result === 'string' ? getD.result : '[]'); } catch {}
    if (!Array.isArray(existing)) existing = [];
    const updated = [histMeta, ...existing.filter(e => e.generatedAt !== report.generatedAt)].slice(0, 30);
    await redisSet(HIST_KEY, updated, 90 * 86400);
    console.log('히스토리 업데이트 완료');
  } catch (e) { console.log('히스토리 업데이트 실패 (non-fatal):', e.message); }

  console.log(`\nsession key : ${ok1 ? '✅' : '❌'}`);
  console.log(`hist key    : ${ok2 ? '✅' : '❌'}`);
  console.log(`stale   key : ${ok3 ? '✅' : '❌'}`);
  console.log(`source: ${report.source}`);
  console.log(`quality score: ${score}/100`);
  await verifyUploadSource(locale);
  console.log(`\n✅ 업로드 완료! ${SITE}/${locale}/report 에서 확인`);
  // 2026-07-05 (사용자 "보고서 만들고 라이브 슬라이드 검증 안해?"): 발간후 라이브 재검을 *업로드 함수 안*으로 —
  //   종전엔 autoUpload 경로만 spawn 해서, 수동 재발간(--upload=파일, patch-narrative 소급교정본 등)은
  //   재검 없이 라이브에 나감(07-05 afternoon 비문 marketNarrative 3시간 노출 사건). 업로드=재검 불가분.
  try {
    const { spawn } = await import('child_process');
    const child = spawn(process.execPath, [resolve(ROOT, 'scripts/visual/post-publish-recheck.mjs'), resolved],
      { detached: true, stdio: 'ignore', windowsHide: true, env: process.env });
    child.unref();
    console.log('  [post-publish-recheck] 백그라운드 라이브 재검 시작 → logs/recheck-status.json');
  } catch (e) { console.warn('  [post-publish-recheck] skip:', e?.message); }
  // 2026-09-30 사장님 "매일매일 아침보고서만 메일로 보내줘" — 아침·한국어만. 수신 동의한 사람에게,
  //   위 라이브 재검이 이 보고서의 사이트 반영을 확인한 뒤에 보낸다(send-morning-mail 이 기다린다). 같은 날 두 번 안 보낸다.
  if (session === 'morning' && locale === 'ko' && process.env.MORNING_MAIL !== '0') {
    try {
      const { spawn } = await import('child_process');
      const { openSync } = await import('fs');
      const out = openSync(resolve(ROOT, 'logs/morning-mail.log'), 'a');
      const child = spawn(process.execPath, [resolve(ROOT, 'scripts/send-morning-mail.mjs'), '--file', resolved],
        { detached: true, stdio: ['ignore', out, out], windowsHide: true, env: process.env });
      child.unref();
      console.log('  [morning-mail] 백그라운드 발송 대기 시작(재검 확인 후) → logs/morning-mail.log');
    } catch (e) { console.warn('  [morning-mail] skip:', e?.message); }
  }
}

// ── 업로드 검증 ────────────────────────────────────────────────────────────────
async function verifyUploadSource(locale) {
  // 2026-06-12: 기본값 vercel.app(사망 배포) → localhost — 자가호스팅 후 매 발간 404 로
  //   업로드 검증이 죽어 있었음 (검증 프로브 자체가 stale 인프라를 가리키던 사각지대).
  const APP_BASE_URL = (env.NEXT_PUBLIC_APP_URL || env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000')
    .replace(/\s+/g, '').replace(/\/+$/, '');
  try {
    const res = await fetch(
      `${APP_BASE_URL}/api/investment-strategy?locale=${encodeURIComponent(locale)}`,
      { method: 'GET', headers: { 'Cache-Control': 'no-store' }, signal: AbortSignal.timeout(15000) }
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const source = data?.source ?? 'missing';
    // 2026-09-23: startsWith('local-') 였다. agy 로 돌린 회차는 source 가 'agy-…' 라서
    //   매번 "Source mismatch" 로 경고했다 — 멀쩡한데 우는 경보는 곧 무시당한다.
    if (isGeneratedSource(source)) {
      console.log(`[UPLOAD VERIFY] ✓ Redis key confirmed, source=${source}`);
    } else {
      console.warn(`[UPLOAD VERIFY] ⚠ Source mismatch: 생성 라벨이 아니다 — got ${source}`);
    }
  } catch (err) {
    console.warn('[UPLOAD VERIFY] ⚠ Could not verify upload: ' + err.message);
  }
}

// ── 클라우드 LLM 폴백 (GROQ / Gemini) 은 자가호스팅 전환 + 키 revoke 로 제거됨 (로컬 vLLM/Ollama 전용).

// ── vLLM / TabbyAPI 호출 (OpenAI-호환 endpoint) ───────────────────────────────
// VLLM_URL 환경변수 (예: http://localhost:5000/v1) 가 설정되면 Ollama 보다 우선.
// VLLM_MODEL 로 모델명 명시 가능 (TabbyAPI 의 경우 모델 디렉터리명).
async function callVLLM(prompt, timeoutMs = 600000, label = '', maxTokens = 2048, schema = null) {
  // 서버가 동시에 N건만 처리한다면 클라이언트도 N건만 보낸다.
  //   초과분을 서버 큐에 밀어넣으면 (a) 헤더만 받은 채 본문을 못 받아 죽거나
  //   (b) 큐 대기시간이 각 요청의 AbortSignal 예산에서 빠져나가 동시 전멸한다.
  //   실측 2026-08-21: 오후 런은 (a)로 narrative/opportunity/regional 3건,
  //   자정 런은 (b)로 4건이 죽었다(Wave1 총 소요 3598.1s / 천장 3600s).
  //   여기서 기다리면 서버 큐에 안 들어가므로 둘 다 발생하지 않는다.
  //   서버가 어차피 직렬이라 총 소요시간은 같다 — 잃는 건 없다.
  if (!process.env.VLLM_URL) return null;
  const { url: gateUrl, concurrency } = resolveLlm('report');
  const slot = limiterFor(gateUrl, concurrency);
  const st = slot.stats();
  if (st.active >= st.width) {
    console.log(`  [llm-gate] ${label || 'llm'} 대기 — 서버 동시처리 ${st.width}건 (진행 ${st.active}, 대기열 ${st.queued})`);
  }
  return slot(() => callVLLMOnce(prompt, timeoutMs, label, maxTokens, schema));
}

async function callVLLMOnce(prompt, timeoutMs = 600000, label = '', maxTokens = 2048, schema = null) {
  const url = process.env.VLLM_URL?.replace(/\s+/g, '').replace(/\\n/g, '').replace(/\/+$/, '');
  if (!url) return null;
  const tag = label ? `[vLLM:${label}]` : '[vLLM]';
  const t0 = Date.now();
  // 2026-08-20: 'flowvium-local' 은 Ollama 시절 별칭 — 현재 서버는 404. 단일 소스에서.
  const model = resolveLlm('report').model;
  try {
    const res = await undiciFetch(`${url}/chat/completions`, {
      dispatcher: LLM_DISPATCHER,   // 전역에 기대지 않는다(상단 주석) — LLM 호출은 명시로 못박는다
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(process.env.VLLM_API_KEY ? { 'Authorization': `Bearer ${process.env.VLLM_API_KEY}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.4,
        max_tokens: maxTokens,
        // 2026-07-06: rep penalty — 챗과 동일(1.05). 이번 세션 KR narrative 필드 degenerate 반복 실증 →
        //   JSON 문자열 필드 내 반복 방지(리포트는 JSON 이라 덜 드러나지만 narrative/thesis 문자열은 장문).
        repetition_penalty: 1.05,
        // 2026-06-15 Ollama→vLLM: schema 주면 json_schema 강제(구조화 출력), 없으면 json_object.
        response_format: schema ? { type: 'json_schema', json_schema: { name: 'out', schema } } : { type: 'json_object' },
        chat_template_kwargs: { enable_thinking: false }, // Qwen3.6 thinking off — max_tokens 보존.
        // 2026-06-28 ★스트리밍 필수: 비스트리밍은 vLLM 이 "전체 생성 완료까지" 응답헤더를 안 보내서,
        //   undici 내부 headersTimeout(기본 300s)이 AbortSignal(timeoutMs)보다 먼저 터져 긴 출력
        //   (portfolio 6144tok ≈ bnb 4bit 28tok/s 220s + 동시부하 큐)이 "fetch failed" 로 죽었음.
        //   stream:true 면 첫 토큰에 헤더 도착 + 토큰간 간격만 bodyTimeout 대상 → 생성속도 무관 근절.
        stream: true,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      console.warn(`  ${tag} HTTP ${res.status}: ${errBody.slice(0, 500)} — Ollama 폴백 [promptChars=${prompt.length}]`);
      return null;
    }
    // SSE 파싱 — choices[0].delta.content 누적. getReader() 로 청크 경계 안전 처리(부분 라인 버퍼링).
    let text = '';
    let servedModel = '';
    let buf = '';
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') continue;
        try {
          const j = JSON.parse(payload);
          if (!servedModel && j.model) servedModel = j.model;
          const delta = j.choices?.[0]?.delta?.content;
          if (delta) text += delta;
        } catch { /* 청크 경계로 잘린 부분 라인 — 다음 청크에서 완성 */ }
      }
    }
    // 실제 서빙 모델명 1회 해석 — 별칭(qwen3:8b/flowvium-local) → /v1/models root 의 basename.
    if (runtimeBackend !== 'vllm') {
      runtimeBackend = 'vllm';
      try {
        const mr = await fetch(`${url}/models`, { signal: AbortSignal.timeout(5000) });
        const mj = await mr.json();
        // 2026-08-20: 종전엔 응답 에코(servedModel)로 find → 실패하면 data[0] 을 집었다.
        //   mlx_lm 은 에코를 요청값과 무관하게 항상 'default_model' 로 주고, /v1/models 에는
        //   적재본이 아니라 HF 캐시 전체가 실린다 → data[0]='baidu/Unlimited-OCR' 을 집은 뒤
        //   mlx 가 root 필드를 안 주니 'default_model' 이 그대로 남았다.
        //   결과: 발간 페이지 /ko/report 에 'local-default_model' 노출 +
        //         db.mjs:37 이 명시한 per-model 결함률 추적이 전 보고서 동일값으로 무력화.
        //   적재본은 *절대경로로 실린 항목*으로만 식별한다(포트별로 다름을 실측 확인).
        runtimeModel = servedModelBasename(
          resolveServedModelId(mj, { servedModel, fallback: servedModel || model }));
      } catch { runtimeModel = servedModelBasename(servedModel || model); }
    }
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`  ${tag} ${elapsed}s → ${text.length}c | prompt ${prompt.length}c`);
    return text;
  } catch (e) {
    // 'TypeError: fetch failed' 는 껍데기다. 진짜 코드는 cause 에 있다
    //   (UND_ERR_BODY_TIMEOUT / UND_ERR_HEADERS_TIMEOUT / ECONNREFUSED ...).
    //   종전엔 e.message 만 찍어서 원인이 몇 달간 안 보였다 — 이 한 줄이 진단을 막았다.
    console.warn(`  ${tag} ${((Date.now() - t0) / 1000).toFixed(1)}s ${describeFetchError(e)} — Ollama 폴백`);
    return null;
  }
}

/** fetch 예외를 cause 체인까지 펼쳐 한 줄로. 원인 코드가 여기 들어 있다. */
function describeFetchError(e) {
  const out = [`${e?.name ?? 'Error'}: ${String(e?.message ?? '').slice(0, 80)}`];
  let c = e?.cause, d = 0;
  while (c && d < 3) { out.push(`← ${c.code ?? c.name ?? '?'}: ${String(c.message ?? '').slice(0, 60)}`); c = c.cause; d++; }
  return out.join(' ');
}

// ── Ollama 호출 with cloud fallback ────────────────────────────────────────────
// 우선순위: vLLM/TabbyAPI (VLLM_URL) → Ollama → GROQ 70B → Gemini 2.0 Flash
// 로컬 우선 + 실패/timeout 자동 cloud 폴백 = 항상 결과 반환 보장.
async function callOllama(prompt, model = modelArg, timeoutMs = 600000, label = '', schema = null, agyOpt = {}) {
  // 2026-05-29: label 별 토큰 차등. portfolio 12 종목 한글 rationale 포함 시 5K+ token 필요.
  // 2026-06-15: portfolio 8192→6144 — prompt(priceData 유니버스)가 ~41-43k tok 로 커서 vLLM
  //   max_model_len(51200, KV 천장 52480) 내에 prompt+output 가 들어가야 함. 6144 면 충분(실측 출력 ~3-4k).
  // 2026-06-16: 서술형 캡 상향 후 stockDetail(종목별 fund/tech 서술 ×N)은 4096 초과 잘림 위험 → 8192.
  const numPredict = /portfolio/i.test(label) ? 6144
    : /stockDetail/i.test(label) ? 8192
    : /(macro|narrative|regional|sellRationale)/i.test(label) ? 4096
    : 2048;

  // 1. vLLM 우선 (VLLM_URL 설정된 경우만) — numPredict·schema 전달(2048 절단/스키마 유실 방지).
  if (process.env.REPORT_VIA_AGY === '1') {
    const t0Agy = Date.now();
    const agyRes = await agyReport(prompt, { label, schema, timeoutMs, ...agyOpt });
    if (agyRes) {
      agyCallCount++;
      console.log(`[agy:${label}] ${((Date.now() - t0Agy) / 1000).toFixed(1)}초`);
      return agyRes;
    }
    // 왜: agy 실패 시 기존 callVLLM 으로 폴백
  }

  const vllmText = await callVLLM(prompt, timeoutMs, label, numPredict, schema);
  if (vllmText) { localCallCount++; return vllmText; }

  // 2. Ollama 로컬 (레거시 폴백 — vLLM 이전 후엔 VLLM_URL 설정 시 미사용)
  const t0 = Date.now();
  const tag = label ? `[LLM:${label}]` : '[LLM]';
  const isQwen3 = model.startsWith('qwen3');
  const body = {
    model,
    messages: [{ role: 'user', content: prompt }],
    stream: false,
    // 2026-06-06: JSON Schema structured output (ChatGPT D1) — schema 주면 Ollama 가 그 구조로 강제.
    //   stockDetail 등 ID-only 출력에 사용 → cross-ticker bleed/형식 환각 차단. 미지정 시 기존 json.
    format: schema ?? 'json',
    options: { temperature: 0.4, num_predict: numPredict },
    ...(isQwen3 ? { think: false } : {}),
  };
  let ollamaText = null;
  try {
    const res = await fetch('http://127.0.0.1:11434/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      console.warn(`  ${tag} HTTP ${res.status}: ${errBody.slice(0, 100)} — cloud 폴백`);
    } else {
      const d = await res.json();
      ollamaText = d.message?.content ?? '';
      const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
      if (ollamaText && ollamaText.length > 50) {
        console.log(`  ${tag} ${elapsed}s → ${ollamaText.length}c | prompt ${prompt.length}c | np=${numPredict}`);
        // 2026-05-29: portfolio / 대형 응답은 디버그 raw 파일 보존 (parse 실패 분석용)
        if (/portfolio|stockDetail/i.test(label)) {
          try {
            const fs = await import('node:fs');
            const ts = new Date().toISOString().replace(/[:.]/g, '-');
            fs.writeFileSync(`logs/llm-raw-${label}-${ts}.txt`, ollamaText);
          } catch {}
        }
        return ollamaText;
      }
      console.warn(`  ${tag} ${elapsed}s empty/short(${ollamaText?.length ?? 0}c) — cloud 폴백`);
    }
  } catch (e) {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    console.warn(`  ${tag} ${elapsed}s ${e.name}: ${e.message?.slice(0, 80)} — cloud 폴백`);
  }

  // 자가호스팅 로컬 전용 — 클라우드(GROQ/Gemini) 폴백 제거됨. 로컬(vLLM/Ollama) 실패 시 빈 문자열
  //   반환 → parser 가 fallback 처리.
  console.error(`  ${tag} 로컬(vLLM/Ollama) 실패 — 빈 문자열 반환 (parser 가 fallback 할 것)`);
  return '';
}

function parseJson(raw, label = '') {
  const tag = label ? `[parse:${label}]` : '[parse]';
  if (!raw) { console.warn(`  ${tag} SKIP — empty input`); return null; }
  const clean = raw.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  const codeBlock = clean.match(/```(?:json)?\s*([\s\S]*?)```/);
  const str = codeBlock ? codeBlock[1] : clean;
  const m = str.match(/\{[\s\S]*\}/);
  if (!m) {
    console.warn(`  ${tag} FAIL — no JSON object found. raw[0:120]: ${clean.slice(0, 120).replace(/\n/g, ' ')}`);
    return null;
  }
  // 1차: 표준 parse
  try {
    return JSON.parse(m[0].replace(/,\s*([}\]])/g, '$1'));
  } catch (e1) {
    // 2차: truncated repair — num_predict 토큰 제한으로 마지막 객체가 잘렸을 때 복구
    // 전략: portfolio 같은 array 가 잘렸으면 마지막 incomplete element 잘라내고 array+object 닫음
    try {
      const repaired = repairTruncatedJson(m[0]);
      if (repaired) {
        const parsed = JSON.parse(repaired);
        console.warn(`  ${tag} REPAIRED — truncated JSON 복구 (orig err: ${e1.message.slice(0, 60)})`);
        return parsed;
      }
    } catch (e2) {
      // repair 도 실패 → 원본 에러 보고
    }
    console.warn(`  ${tag} FAIL — ${e1.message}. raw[0:120]: ${raw.slice(0, 120).replace(/\n/g, ' ')}`);
    return null;
  }
}

/**
 * 토큰 제한으로 잘린 JSON 복구. 마지막 미완성 element 잘라내고 array+object 닫음.
 * 예: '{"stance":"x","portfolio":[{"a":1},{"b":' → '{"stance":"x","portfolio":[{"a":1}]}'
 *
 * 알고리즘:
 * 1) root object 안 array 의 마지막으로 완전히 닫힌 element 위치 찾기
 *    (root depth=1 → array depth=2 → element depth=3 → 다시 2 로 돌아온 i)
 * 2) 그 i+1 까지만 잘라내고 open 인 [, { 모두 close
 */
function repairTruncatedJson(str) {
  let depth = 0, inStr = false, esc = false;
  let lastElemEnd = -1;        // element 가 닫혀서 depth=2 가 된 i
  let lastRootClose = -1;      // root object 가 닫혀서 depth=0 가 된 i
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (esc) { esc = false; continue; }
    if (c === '\\') { esc = true; continue; }
    if (c === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth === 2) lastElemEnd = i;     // array 안 element 닫힘
      if (depth === 0) lastRootClose = i;   // root object 완전 닫힘 → 표준 parse 통과했을 것
    }
  }
  if (lastRootClose >= 0) return str.slice(0, lastRootClose + 1);
  if (lastElemEnd >= 0) {
    let candidate = str.slice(0, lastElemEnd + 1).replace(/,\s*$/, '');
    let openObj = 0, openArr = 0, s = false, e = false;
    for (const c of candidate) {
      if (e) { e = false; continue; }
      if (c === '\\') { e = true; continue; }
      if (c === '"') { s = !s; continue; }
      if (s) continue;
      if (c === '{') openObj++; else if (c === '}') openObj--;
      else if (c === '[') openArr++; else if (c === ']') openArr--;
    }
    while (openArr > 0) { candidate += ']'; openArr--; }
    while (openObj > 0) { candidate += '}'; openObj--; }
    return candidate;
  }
  return null;
}

// ── 라이브 가격 수집 ────────────────────────────────────────────────────────────
async function fetchOnePrice(ticker) {
  try {
    const res = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}?interval=1d&range=5d`,
      { headers: YAHOO_HEADERS, signal: AbortSignal.timeout(ticker.endsWith('.KS') ? 8000 : 4000) }
    );
    if (res.ok) {
      const data = await res.json();
      const meta = data?.chart?.result?.[0]?.meta;
      if (meta) {
        const price = meta.regularMarketPrice;
        const prev = meta.previousClose;
        const change1d = prev ? ((price - prev) / prev) * 100 : null;
        // 2026-05-31: Yahoo meta.fiftyTwoWeekLow 가 액면분할 전 가격일 때 ratio 비정상 (예: 005930.KS 5.7x).
        //   chart events.splits 가 없으면 ratio > 3x 시 시장가 기반 합리적 범위로 fallback.
        let high52w = meta.fiftyTwoWeekHigh ?? price * 1.3;
        let low52w = meta.fiftyTwoWeekLow ?? price * 0.7;
        if (high52w > 0 && low52w > 0 && high52w / low52w > 3) {
          // 액면분할 또는 단위 mismatch 의심 → 시장가 기준 ±30% 추정.
          high52w = price * 1.3;
          low52w = price * 0.7;
        }
        return [ticker, {
          price: Math.round(price * 100) / 100,
          change1d: change1d != null ? Math.round(change1d * 10) / 10 : null,
          high52w,
          low52w,
        }];
      }
    }
  } catch { /* ignore */ }
  return [ticker, null];
}

// Stooq batch — Yahoo v7 quote 401 차단 후 대체 (2026-05-22).
// US: ticker.us / KR: ticker.kr (005930.KS → 005930.kr)
async function fetchStooqBatch(tickers) {
  const stooqs = tickers.map(t => t.endsWith('.KS') ? t.slice(0, -3) + '.kr' : t.replace(/\./g, '-').toLowerCase() + '.us');
  const out = new Map();
  // Stooq batch: 50 ticker per request (URL 길이 한도)
  for (let i = 0; i < stooqs.length; i += 50) {
    const chunk = stooqs.slice(i, i + 50);
    const origChunk = tickers.slice(i, i + 50);
    try {
      const url = `https://stooq.com/q/l/?s=${chunk.join('+')}&f=sd2t2ohlcv&h&e=csv`;
      const res = await fetch(url, { signal: AbortSignal.timeout(10000), cache: 'no-store' });
      if (!res.ok) continue;
      const text = await res.text();
      const lines = text.trim().split('\n').slice(1); // skip header
      for (let j = 0; j < lines.length && j < chunk.length; j++) {
        const cols = lines[j].split(',');
        const close = parseFloat(cols[6]);
        const open = parseFloat(cols[3]);
        if (!close || close <= 0) continue;
        const change1d = open ? Math.round(((close - open) / open) * 1000) / 10 : null;
        out.set(origChunk[j], { price: Math.round(close * 100) / 100, change1d, high52w: close * 1.3, low52w: close * 0.7 });
      }
    } catch { /* chunk failed */ }
  }
  return out;
}

// 2026-06-06: Yahoo v7 quote batch (crumb 인증) — Stooq batch CSV 가 JS/PoW 봇챌린지로 영구 차단됨
//   (NVDA NaN → 보고서 abort 사건). Yahoo v7 401 은 crumb 로 우회. 1요청 ~50심볼 배치 + 실 52w 동반.
async function fetchYahooQuoteBatch(tickers) {
  const out = new Map();
  if (!tickers.length) return out;
  let cr; try { cr = await getYahooCrumb(); } catch { return out; }
  if (!cr) return out; // crumb 획득 실패 → 빈 맵 (호출부 fallback 가 처리)
  const UA = { 'User-Agent': cr.ua, Cookie: cr.cookie };   // crumb 을 발급받은 UA 로 보내야 401 이 안 난다
  for (let i = 0; i < tickers.length; i += 50) {
    const chunk = tickers.slice(i, i + 50);
    const symMap = new Map(chunk.map(t => [t.replace(/\./g, '-'), t])); // BRK.B → BRK-B, 역매핑
    try {
      const url = `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${[...symMap.keys()].map(encodeURIComponent).join(',')}&crumb=${encodeURIComponent(cr.crumb)}`;
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(12000) });
      if (!r.ok) continue;
      const j = await r.json();
      for (const q of j?.quoteResponse?.result ?? []) {
        const price = q.regularMarketPrice;
        if (!price || !isFinite(price)) continue;
        const orig = symMap.get(q.symbol) ?? q.symbol;
        out.set(orig, {
          price: Math.round(price * 100) / 100,
          change1d: q.regularMarketChangePercent != null ? Math.round(q.regularMarketChangePercent * 10) / 10 : null,
          high52w: q.fiftyTwoWeekHigh ?? price * 1.3,   // 실 52w (Stooq 는 close*1.3 가짜였음)
          low52w: q.fiftyTwoWeekLow ?? price * 0.7,
        });
      }
    } catch { /* chunk failed */ }
  }
  return out;
}

async function getLivePrices() {
  const map = new Map();
  // 1) US 종목 — Yahoo v7 quote 배치(crumb). 2026-06-06: Stooq 봇차단 → Yahoo 로 전환.
  const usTickers = CANDIDATE_TICKERS.filter(t => !t.endsWith('.KS') && !t.endsWith('.KQ'));
  const krTickers = CANDIDATE_TICKERS.filter(t => t.endsWith('.KS') || t.endsWith('.KQ'));
  let usMap = await fetchYahooQuoteBatch(usTickers);
  if (usMap.size < usTickers.length * 0.5) {
    // Yahoo v7 실패/부분 → Stooq 잔존분 시도(봇차단이면 빈맵), 둘 다 합산
    const stooqMap = await fetchStooqBatch(usTickers);
    for (const [t, v] of stooqMap) if (!usMap.has(t)) usMap.set(t, v);
  }
  for (const [t, v] of usMap) map.set(t, v);

  // 2) KR ticker — Yahoo v8 chart 개별 (~29개, 동시 8개)
  const krBatch = async (slice) => {
    const results = await Promise.all(slice.map(fetchOnePrice));
    for (const [t, lp] of results) { if (lp) map.set(t, lp); }
  };
  for (let i = 0; i < krTickers.length; i += 8) {
    await krBatch(krTickers.slice(i, i + 8));
  }

  // 3) 누락 US ticker — Yahoo v8 개별 fallback (가드 완화: Stooq 전면 차단 대비)
  const missingUs = usTickers.filter(t => !map.has(t));
  if (missingUs.length > 0) {
    for (let i = 0; i < Math.min(missingUs.length, 100); i += 8) {
      const results = await Promise.all(missingUs.slice(i, i + 8).map(fetchOnePrice));
      for (const [t, lp] of results) { if (lp) map.set(t, lp); }
    }
  }
  const coverage = map.size / CANDIDATE_TICKERS.length;
  console.log(`  [livePrices] ${map.size}/${CANDIDATE_TICKERS.length} 종목 확보 (${(coverage*100).toFixed(1)}%, Yahoo v7 US: ${usMap.size}, KR+fallback: ${map.size - usMap.size})`);

  // 🚨 Fail-loud guard: 가격 source 50% 미만이면 환각 보고서 방지를 위해 abort
  // (Yahoo v7 차단 같은 silent failure 시 보고서 생성 중단)
  const MIN_COVERAGE = 0.50;
  if (coverage < MIN_COVERAGE) {
    console.error(`\n❌ FATAL: livePrices coverage ${(coverage*100).toFixed(1)}% < ${MIN_COVERAGE*100}% — 환각 위험. 보고서 생성 중단.`);
    console.error(`   외부 데이터 source 점검 필요: Stooq batch / Yahoo v8 chart`);
    console.error(`   진단: node scripts/audit-data-sources.mjs`);
    process.exit(2);
  }
  if (coverage < 0.85) {
    console.warn(`  ⚠️  WARN: coverage ${(coverage*100).toFixed(1)}% < 85% — degraded. 추후 source 점검 필요.`);
  }
  return map;
}

function pricesSection(map) {
  if (!map.size) return '';
  return Array.from(map.entries()).map(([t, p]) => {
    const isKR = t.endsWith('.KS') || t.endsWith('.KQ');
    const curr = isKR ? '₩' : '$';
    const name = KR_NAMES[t] ? ` (${KR_NAMES[t]})` : '';
    const priceStr = isKR ? Math.round(p.price).toLocaleString() : p.price.toFixed(2);
    return `${t}${name}: ${curr}${priceStr} (1d ${p.change1d != null ? `${p.change1d >= 0 ? '+' : ''}${p.change1d}%` : 'N/A'})`;
  }).join('\n');
}

// ── Technical analysis (OHLCV 기반 실제 지표) ─────────────────────────────────
async function fetchOHLCV(ticker, range = '3mo') {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}?interval=1d&range=${range}`;
    const res = await fetch(url, { headers: YAHOO_HEADERS, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const data = await res.json();
    const result = data?.chart?.result?.[0];
    if (!result) return null;
    const quote = result.indicators?.quote?.[0] ?? {};
    const closes = (quote.close ?? []).filter(c => c != null && c > 0);
    const volumes = (quote.volume ?? []).filter((_, i) => (quote.close ?? [])[i] != null);
    // 2026-10-16: 마지막 봉이 진행 중인 장이면 거래량 비율에서 뺀다(lib/vol-ratio — 자정판 '거래량 -92~-100%' 왜곡).
    const ts = (result.timestamp ?? []).filter((_, i) => (quote.close ?? [])[i] != null);
    const partialLast = lastBarInProgress({ timestamps: ts, regular: result.meta?.currentTradingPeriod?.regular });
    return { closes, volumes, partialLast };
  } catch { return null; }
}

function computeRSI(closes, period = 14) {
  if (closes.length < period + 1) return null;
  let gains = 0, losses = 0;
  const start = closes.length - period - 1;
  for (let i = start; i < closes.length - 1; i++) {
    const diff = closes[i + 1] - closes[i];
    if (diff > 0) gains += diff; else losses -= diff;
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return 100;
  return Math.round(100 - 100 / (1 + avgGain / avgLoss));
}

function computeSMA(closes, period) {
  if (closes.length < period) return null;
  return closes.slice(-period).reduce((a, b) => a + b, 0) / period;
}

// computeVolRatio 는 lib/vol-ratio.mjs (진행 중 봉 제외 — 2026-10-16).


// Multi-Timeframe Trend Detection

function computeEMA(closes, period) {

  if (!closes || closes.length < period) return null;

  const k = 2 / (period + 1);

  let ema = closes.slice(0, period).reduce((a, b) => a + b, 0) / period;

  for (let i = period; i < closes.length; i++) {

    ema = closes[i] * k + ema * (1 - k);

  }

  return ema;

}

async function fetchOHLCVMulti(ticker, interval) {

  try {

    let range, yahoInterval;

    if (interval === '1h') { range = '5d'; yahoInterval = '1h'; }

    else if (interval === '4h') { range = '5d'; yahoInterval = '1h'; }

    else if (interval === '1d') { range = '3mo'; yahoInterval = '1d'; }

    else if (interval === '1wk') { range = '1y'; yahoInterval = '1wk'; }

    else return null;

    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}?range=${range}&interval=${yahoInterval}&events=history`;

    const res = await fetch(url, { headers: YAHOO_HEADERS, signal: AbortSignal.timeout(8000) });

    if (!res.ok) return null;

    const data = await res.json();

    const result = data?.chart?.result?.[0];

    if (!result) return null;

    const quote = result.indicators?.quote?.[0] ?? {};

    const closes = (quote.close ?? []).filter(c => c != null && c > 0);

    if (interval === '1h') {

      const isKR = /\.(KS|KQ)$/.test(ticker);

      if (isKR && closes.length < 5) return null;

      return closes.length >= 3 ? closes : null;

    }

    if (interval === '4h') {

      if (closes.length < 4) return null;

      const resampled = [];

      for (let i = 3; i < closes.length; i += 4) {

        resampled.push(closes[i]);

      }

      return resampled.length >= 2 ? resampled : null;

    }

    return closes.length >= 5 ? closes : null;

  } catch { return null; }

}

function detectTrendDirection(closes) {

  if (!closes || closes.length < 10) return 'neutral';

  const ema9 = computeEMA(closes, 9);

  const ema21 = closes.length >= 21 ? computeEMA(closes, 21) : null;

  const currentPrice = closes[closes.length - 1];

  let bullishSignals = 0;

  let bearishSignals = 0;

  if (ema9 !== null && ema21 !== null) {

    if (ema9 > ema21) bullishSignals++;

    else if (ema9 < ema21) bearishSignals++;

  }

  if (ema21 !== null) {

    if (currentPrice > ema21) bullishSignals++;

    else if (currentPrice < ema21) bearishSignals++;

  }

  if (closes.length >= 5) {

    const last5 = closes.slice(-5);

    const ascending = last5.every((v, i) => i === 0 || v >= last5[i - 1]);

    const descending = last5.every((v, i) => i === 0 || v <= last5[i - 1]);

    if (ascending) bullishSignals++;

    else if (descending) bearishSignals++;

  }

  if (bullishSignals >= 2) return 'up';

  if (bearishSignals >= 2) return 'down';

  return 'neutral';

}

async function analyzeMultiTimeframeTrend(ticker) {

  try {

    const [r1h, r1d, r1wk] = await Promise.allSettled([

      fetchOHLCVMulti(ticker, '1h'),

      fetchOHLCVMulti(ticker, '1d'),

      fetchOHLCVMulti(ticker, '1wk'),

    ]);

    const closes1h = r1h.status === 'fulfilled' ? r1h.value : null;

    const closes1d = r1d.status === 'fulfilled' ? r1d.value : null;

    const closes1wk = r1wk.status === 'fulfilled' ? r1wk.value : null;

    let closes4h = null;

    if (closes1h && closes1h.length >= 4) {

      closes4h = [];

      for (let i = 3; i < closes1h.length; i += 4) {

        closes4h.push(closes1h[i]);

      }

      if (closes4h.length < 2) closes4h = null;

    }

    const tf1h = detectTrendDirection(closes1h);

    const tf4h = detectTrendDirection(closes4h);

    const tf1d = detectTrendDirection(closes1d);

    const tf1w = detectTrendDirection(closes1wk);

    const tfs = [tf1h, tf4h, tf1d, tf1w];

    let bearishCascade = 0;

    for (const tf of tfs) {

      if (tf === 'down') bearishCascade++;

      else break;

    }

    let bullishCascade = 0;

    for (const tf of tfs) {

      if (tf === 'up') bullishCascade++;

      else break;

    }

    const arrowMap = { up: '↑', down: '↓', neutral: '→' };

    const summaryParts = [

      '1H' + arrowMap[tf1h],

      '4H' + arrowMap[tf4h],

      '1D' + arrowMap[tf1d],

      '1W' + arrowMap[tf1w],

    ].join(' ');

    let emoji = '➡️';

    let label = '혼조';

    if (bearishCascade >= 3) { emoji = '📉'; label = `하향 ${bearishCascade}단계 진행`; }

    else if (bullishCascade >= 3) { emoji = '📈'; label = `상향 ${bullishCascade}단계 확인`; }

    const summary = `${emoji} ${summaryParts} | ${label}`;

    return { tf1h, tf4h, tf1d, tf1w, bearishCascade, bullishCascade, summary };

  } catch {

    return { tf1h: 'neutral', tf4h: 'neutral', tf1d: 'neutral', tf1w: 'neutral', bearishCascade: 0, bullishCascade: 0, summary: '➡️ 1H→ 4H→ 1D→ 1W→ | 분석 실패' };

  }

}

/** 포트폴리오 매수 종목들의 실제 기술 지표를 병렬로 계산 */
async function buildTechnicalData(tickers, livePrices) {
  const results = await Promise.allSettled(
    tickers.map(async ticker => {
      const isKR = /\.(KS|KQ)$/.test(ticker);
      const ohlcv = await fetchOHLCV(ticker, isKR ? '1y' : '6mo');
      if (!ohlcv || ohlcv.closes.length < 21) return [ticker, null];
      // 2026-06-05 FIX: 진짜 split 은 *하루 사이 불연속*(2:1 분할 = 하루 0.5x). 기존 전체 range>3x 는
      //   변동성 큰 정상 종목(삼전 1년 6.3x, 일간 점프 1.14x)을 오판 reject → KR 기술데이터 null →
      //   RSI/MA/지지선 환각(삼전 "RSI 45 $202.92" 사건). 일간 점프 >1.8x 로 실제 split 만 감지.
      let maxJump = 1;
      for (let i = 1; i < ohlcv.closes.length; i++) {
        const a = ohlcv.closes[i], b = ohlcv.closes[i - 1];
        if (a > 0 && b > 0) { const rr = a / b; if (rr > maxJump) maxJump = rr; if (1 / rr > maxJump) maxJump = 1 / rr; }
      }
      if (maxJump > 1.8) {
        console.warn(`  [ohlcv-split] ${ticker} 일간 점프 ${maxJump.toFixed(1)}x — 실제 split/unit mismatch, skip`);
        return [ticker, null];
      }
      const { closes, volumes } = ohlcv;
      const rsi = computeRSI(closes);
      const partialLast = !!ohlcv.partialLast;
      const sma50 = computeSMA(closes, Math.min(50, closes.length));
      const sma200 = computeSMA(closes, 200);
      const volRatio = computeVolRatio(volumes, 20, { partialLast });
      const actual = livePrices.get(ticker)?.price ?? closes[closes.length - 1];
      const curr = isKR ? '₩' : '$';
      const fmtP = n => isKR ? `${curr}${Math.round(n).toLocaleString()}` : `${curr}${n.toFixed(2)}`;

      const parts = [];

      // MA position — include ACTUAL PRICE so LLM can anchor entry to it
      if (sma200 != null) {
        parts.push(`200MA ${actual > sma200 ? '위' : '아래'}(${fmtP(sma200)})`);
      }
      if (sma50 != null) {
        parts.push(`50MA ${actual > sma50 ? '위' : '아래'}(${fmtP(sma50)})`);
      }
      if (rsi != null) parts.push(`RSI ${rsi}`);
      if (volRatio != null) parts.push(`거래량${volRatio >= 0 ? '+' : ''}${volRatio}%`);

      // 52주 고/저가 — 지지/저항 레벨
      if (closes.length >= 50) {
        const lookback = closes.slice(-252); // ~1년
        const hi52 = Math.max(...lookback);
        const lo52 = Math.min(...lookback);
        parts.push(`52주:${fmtP(lo52)}-${fmtP(hi52)}`);
      }

      // 권장 진입 지지선: fundamental entry anchor
      // Priority: SMA200 > SMA50 > 52주저가+20%
      const primarySupport = sma200 ?? sma50;
      if (primarySupport != null) {
        parts.push(`진입지지선:${fmtP(primarySupport)}`);
      }

      // 2026-07-03 (TER 회고): 일간수익률 표준편차 14d(%) — ATR 대용(OHLC 없이 closes 만으로) 변동성.
      //   스톱 플로어 산정용(applyVolatilityStopFloor). 문자열 요약과 별도 숫자 메타로 반환.
      let ccVol14 = null;
      if (closes.length >= 15) {
        const rets = [];
        for (let i = closes.length - 14; i < closes.length; i++) rets.push(closes[i] / closes[i - 1] - 1);
        const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
        ccVol14 = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length) * 100;
      }
      return [ticker, parts.length ? parts.join(', ') : null, ccVol14];
    })
  );
  const map = new Map();
  map.volMeta = new Map();  // ticker → 일간변동성 %(cc-stdev14) — 기존 소비처(문자열 Map)는 무영향
  for (const r of results) {
    if (r.status !== 'fulfilled' || !r.value) continue;
    const [tk, text, vol] = r.value;
    if (text) map.set(tk, text);
    if (vol != null) map.volMeta.set(tk, vol);
  }
  return map;
}

// 2026-07-03 (TER 회고): 스톱 거리 변동성 플로어 — LLM 스톱이 일간변동성 대비 과도하게 타이트하면
//   (TER: 스톱 -3.9% vs 일중 8~13% 변동 → 이틀만에 노이즈 스톱아웃 후 +18% 상승·이후 붕괴 = 휩쏘)
//   결정론 보정. floor = clamp(1.5×ccVol14, 4%, 12%); 스톱거리 < floor×0.75 일 때만 확장(의도적
//   지지선 스톱은 존중). validateEntryZones 는 technicalData 이전에 돌아 여기(최종 후처리)서 적용.
function applyVolatilityStopFloor(portfolio, livePrices, volMeta) {
  if (!volMeta?.size) return 0;
  let n = 0;
  for (const p of (portfolio ?? [])) {
    if (!p?.ticker || !/매수|buy|분할/i.test(String(p.action ?? 'buy'))) continue;
    const price = livePrices.get(p.ticker)?.price;
    const vol = volMeta.get(p.ticker);
    if (!price || vol == null) continue;
    const isKR = /\.(KS|KQ)$/.test(p.ticker);
    const stopNums = String(p.stopLoss ?? '').replace(/[₩$,\s]/g, '').match(/[\d.]+/g)?.map(Number).filter(x => x > 0) ?? [];
    if (!stopNums.length) continue;
    const stop = stopNums[0];
    if (stop >= price) continue;                        // 비정상(validateEntryZones 영역) — 건드리지 않음
    const distPct = (price - stop) / price * 100;
    const floorPct = Math.min(12, Math.max(4, 1.5 * vol));
    if (distPct >= floorPct * 0.75) continue;           // 플로어 근처면 존중
    const newStop = price * (1 - floorPct / 100);
    const fmt = (x) => isKR ? `₩${Math.round(x).toLocaleString('en-US')}` : `$${x.toFixed(2)}`;
    console.log(`  [vol-stop] ${p.ticker} 스톱 ${fmt(stop)}(-${distPct.toFixed(1)}%) → ${fmt(newStop)}(-${floorPct.toFixed(1)}%) — 일간변동성 ${vol.toFixed(1)}% 대비 휩쏘 위험`);
    p.stopLoss = fmt(newStop);
    n++;
  }
  if (n) console.log(`  [후처리] 변동성 스톱 플로어 ${n}개 확장 (휩쏘 스톱아웃 방지 — TER 회고)`);
  return n;
}


/**
 * 지능형 고점/덤핑 위험 탐지 v2 (포트폴리오 매수 포지션).
 * score >= 8 -> 🔴 HIGH / 4-7 -> 🟠 MED / 2-3 -> ⚠️ LOW
 * Returns: { risks: Map, macroGlobalWarning: string|null }
 */
async function detectPeakDumpRisk(portfolioItems, livePrices, ctxRaw, rawEarnings = []) {
  function parseTargetHigh(str) {
    if (!str) return NaN;
    const c = String(str).replace(/[₩$€,\s]/g, "");
    const p = c.split("-").map(Number).filter(n => !isNaN(n) && n > 0);
    return p.length ? Math.max(...p) : NaN;
  }
  function parseEntryLow(str) {
    if (!str) return NaN;
    const c = String(str).replace(/[₩$€,\s]/g, "");
    const p = c.split("-").map(Number).filter(n => !isNaN(n) && n > 0);
    return p.length ? Math.min(...p) : NaN;
  }
  const ind = ctxRaw?.macro?.indicators ?? [];
  const fg = ctxRaw?.fearGreed ?? ctxRaw?.fear_greed;
  const fgScore = fg?.score ?? fg?.fearGreedScore ?? fg?.us?.score ?? null;
  const hySpread = (() => { const v = ind.find(i => /hy_spread|hy_oas|hyoas/i.test(i.id ?? ""))?.actual; return typeof v === "number" ? v : (typeof v === "string" ? parseFloat(v) : null); })();
  const cpi = (() => { const v = ind.find(i => /^cpi|us_cpi/i.test(i.id ?? ""))?.actual; return typeof v === "number" ? v : (typeof v === "string" ? parseFloat(v) : null); })();
  const gdp = (() => { const v = ind.find(i => /^gdp/i.test(i.id ?? ""))?.actual; return typeof v === "number" ? v : (typeof v === "string" ? parseFloat(v) : null); })();
  let macroWeight = 0; const macroSignals = [];
  if (fgScore != null) {
    if (fgScore > 80) { macroWeight += 4; macroSignals.push(`F&G 극단 탐욕(${Math.round(fgScore)})`); }
    else if (fgScore > 75) { macroWeight += 1; macroSignals.push(`F&G 탐욕(${Math.round(fgScore)})`); }
  }
  if (hySpread != null && hySpread > 400) { macroWeight += 2; macroSignals.push(`HY스프레드 ${Math.round(hySpread)}bps`); }
  if (cpi != null && cpi > 4 && gdp != null && gdp < 0) { macroWeight += 2; macroSignals.push("스태그플레이션 경고"); }
  const macroGlobalWarning = macroWeight >= 3 ? `[거시 위험: ${macroSignals.join(", ")}]` : null;
  const NEG_KEYWORDS = /downgrade|miss|recall|lawsuit|fraud|layoff|cut|warning|probe|investigation|하향|적자|리콜|소송|해고/i;
  const cascadeArr = Array.isArray(ctxRaw?.cascade) ? ctxRaw.cascade : [];
  const newsNegMap = new Map();
  for (const article of cascadeArr) {
    const text = String(article.title ?? "") + " " + String(article.summary ?? "");
    if (!NEG_KEYWORDS.test(text)) continue;
    for (const item of portfolioItems) {
      const base = item.ticker.replace(/\.(KS|KQ)$/i, "").toUpperCase();
      const ns = String(item.name ?? "").toUpperCase().slice(0, 6);
      if (text.toUpperCase().includes(base) || (ns.length > 3 && text.toUpperCase().includes(ns)))
        newsNegMap.set(item.ticker, (newsNegMap.get(item.ticker) ?? 0) + 1);
    }
  }
  // 2026-08-21 제거: FUND_NEG_KW + getFinancialsText.
  //   ctxRaw 에 companyFinancials 키가 없다(gatherContext 반환 26종에 미포함·사후 대입도 없음).
  //   → 항상 "" 를 돌려줘 아래 '펀더멘탈 악화' 신호가 한 번도 발화하지 않았다.
  //   배선만 고쳐도 안 된다 — getCompanyFinancials 는 "$81.6B +85.2% YoY opMgn=60.4% …" 같은
  //   순수 수치 문자열이라 그 정규식이 매칭될 문장이 애초에 없다.
  //   의도(어닝미스)를 실측 epsSurprise 로 접지한다 — lib/earnings-miss.mjs.
  const insiderArr = Array.isArray(ctxRaw?.insider) ? ctxRaw.insider : [];
  const risks = new Map();
  const buyItems = portfolioItems.filter(p => p.action === "buy");
  await Promise.allSettled(buyItems.map(async item => {
    const signals = [];
    const pd = livePrices.get(item.ticker);
    const currentPrice = pd?.price;
    if (!currentPrice) return;
    const baseTicker = item.ticker.toUpperCase().replace(/\.(KS|KQ)$/i, "");
    const targetNum = parseTargetHigh(item.target);
    const entryNum  = parseEntryLow(item.entryZone);
    if (!isNaN(targetNum) && targetNum > 0) {
      if (currentPrice >= targetNum) { signals.push({ label: "목표가 초과 → 이익실현 고려", weight: 3 }); }
      else if (!isNaN(entryNum) && entryNum > 0 && targetNum > entryNum) {
        const progress = (currentPrice - entryNum) / (targetNum - entryNum);
        if (progress >= 0.90) signals.push({ label: `목표가 ${Math.round(progress * 100)}% 달성 → 분할매도 검토`, weight: 2 });
        else if (progress >= 0.85) signals.push({ label: `목표가 ${Math.round(progress * 100)}% 달성`, weight: 1 });
      }
    }
    try {
      const isKR = item.ticker.endsWith(".KS");
      const ohlcv = await fetchOHLCV(item.ticker, isKR ? "1y" : "3mo");
      if (ohlcv?.closes?.length >= 15) {
        const rsi = computeRSI(ohlcv.closes);
        if (rsi != null) {
          if (rsi >= 80) signals.push({ label: `RSI ${rsi}(과매수·조정 가능)`, weight: 3 });
          else if (rsi >= 70) signals.push({ label: `RSI ${rsi}(과매수권)`, weight: 2 });
        }
        const volRatio = computeVolRatio(ohlcv.volumes, 20, { partialLast: !!ohlcv.partialLast });
        if (volRatio != null && volRatio >= 50) signals.push({ label: `거래량+${volRatio}%(급등후 차익주의)`, weight: 1 });
      }
    } catch {}
    const mtfResult = await analyzeMultiTimeframeTrend(item.ticker);
    if (mtfResult.bearishCascade === 2) signals.push({ label: '단기 하향 전환(1H·4H 하락)', weight: 1 });
    if (mtfResult.bearishCascade === 3) signals.push({ label: '1H→4H→1D 순차 하향 전환', weight: 3 });
    if (mtfResult.bearishCascade === 4) signals.push({ label: '전 타임프레임 하향 전환(추세 붕괴)', weight: 4 });
    if (mtfResult.bullishCascade >= 3) signals.push({ label: '상향 전환 중 → 위험 상쇄', weight: -2 });
    const sells = insiderArr.filter(i => (i.ticker ?? "").toUpperCase().replace(/\.(KS|KQ)$/i, "") === baseTicker && i.direction === "sell");
    if (sells.length >= 5) {
      const tu = sells.reduce((s, i) => s + (i.transactionValueUsd ?? 0), 0);
      signals.push({ label: `내부자 ${sells.length}건 집중매도 $${Math.round(tu / 1000)}K(경영진 이탈 신호)`, weight: 4 });
    } else if (sells.length >= 2) {
      const tu = sells.reduce((s, i) => s + (i.transactionValueUsd ?? 0), 0);
      signals.push({ label: `내부자 ${sells.length}건 매도 $${Math.round(tu / 1000)}K(내부자 차익실현)`, weight: 3 });
    }
    if (fgScore != null && fgScore > 80) {
      signals.push({ label: `F&G ${Math.round(fgScore)}(극단 탐욕·시장 과열)`, weight: 4 });
    } else if (fgScore != null && fgScore > 75) {
      signals.push({ label: `F&G ${Math.round(fgScore)}(탐욕 구간)`, weight: 1 });
    }
    const negNewsCount = newsNegMap.get(item.ticker) ?? 0;
    if (negNewsCount >= 2) signals.push({ label: `부정뉴스 ${negNewsCount}건(하락 촉매 증가)`, weight: 2 });
    else if (negNewsCount === 1) signals.push({ label: "부정뉴스 1건(리스크 모니터)", weight: 1 });
    // 가이던스는 결정론적 소스가 없다(companyChanges[].guidance 는 LLM 산출이라 리스크 입력으로 쓰지 않는다).
    //   실측으로 말할 수 있는 것만 말한다 — 컨센서스 하회. 크기를 라벨에 실어 독자가 판단하게 한다.
    const missSig = earningsMissSignal(item.ticker, rawEarnings);
    if (missSig) {
      // 원본이 있으면 원본을 보여준다. 퍼센트는 컨센서스가 0 근처일 때 발산해서(상류가 ±999로 자름)
      //   "어닝미스 -999.0%" 같은 문장이 나간다 — 파생값이 불안정하면 원본이 낫다.
      const detail = (missSig.epsActual != null && missSig.epsEstimate != null)
        ? `실적 ${missSig.epsActual} vs 컨센 ${missSig.epsEstimate}`
        : `${missSig.surprisePct.toFixed(1)}%`;
      signals.push({ label: `어닝미스(${missSig.date} 발표, ${detail})`, weight: 2 });
    }
    if (hySpread != null && hySpread > 400) signals.push({ label: `HY스프레드 ${Math.round(hySpread)}bps(신용 리스크 확대)`, weight: 2 });

    // ── SEIBRO 공매도 + KRX 투자자별 (한국 주식) ──────────────────────────────
    if (item.ticker.endsWith('.KS') || item.ticker.endsWith('.KQ')) {
      const stockCode = item.ticker.replace(/\.(KS|KQ)$/i, '');
      try {
        const [seibro, flows] = await Promise.allSettled([
          fetchSeibroShort(stockCode),
          fetchKrxInvestorFlow(stockCode, 5),
        ]);
        const seibroData = seibro.status === 'fulfilled' ? seibro.value : null;
        const flowData = flows.status === 'fulfilled' ? flows.value : [];

        if (seibroData?.shortBalRatio != null && seibroData.shortBalRatio > 5) {
          signals.push({ label: `공매도잔고 ${seibroData.shortBalRatio.toFixed(1)}%(하락 베팅 증가)`, weight: 2 });
        }
        if (flowData.length > 0) {
          const instNetTotal = flowData.reduce((s, f) => s + f.instNetBuy, 0);
          const frgnNetTotal = flowData.reduce((s, f) => s + f.frgnNetBuy, 0);
          if (instNetTotal < -1_000_000_000 && frgnNetTotal < -500_000_000) {
            signals.push({ label: `기관+외국인 5일 순매도 ${((instNetTotal + frgnNetTotal) / 1e8).toFixed(0)}억(수급 이탈)`, weight: 3 });
          } else if (instNetTotal + frgnNetTotal < -500_000_000) {
            signals.push({ label: `기관+외국인 5일 순매도 ${((instNetTotal + frgnNetTotal) / 1e8).toFixed(0)}억`, weight: 1 });
          }
        }
      } catch { /* ignore */ }
    }

    // ── Yahoo Options P/C Ratio (미국 주식) ────────────────────────────────────
    if (!item.ticker.endsWith('.KS') && !item.ticker.endsWith('.KQ')) {
      try {
        const opts = await fetchOptionsData(item.ticker);
        if (opts?.putCallRatio != null && opts.putCallRatio > 1.5) {
          signals.push({ label: `P/C비율 ${opts.putCallRatio.toFixed(2)}(풋옵션 과다·하락 헤지 증가)`, weight: 2 });
        } else if (opts?.putCallRatio != null && opts.putCallRatio > 1.2) {
          signals.push({ label: `P/C비율 ${opts.putCallRatio.toFixed(2)}(풋 비중 높음)`, weight: 1 });
        }
      } catch { /* ignore */ }
    }
    const totalWeight = signals.reduce((s, sg) => s + sg.weight, 0);
    if (totalWeight < 2) return;
    const sorted = [...signals].sort((a, b) => b.weight - a.weight);
    let prefix, topN;
    if (totalWeight >= 8) { prefix = "🔴 덤핑 고위험 — 즉각 손절라인 점검"; topN = 3; }
    else if (totalWeight >= 4) { prefix = "🟠 고점 경고 — 분할매도 검토"; topN = 2; }
    else { prefix = "⚠️ 고점 주의 — 신규 매수 자제"; topN = sorted.length; }
    const summary = sorted.slice(0, topN).map(s => s.label).join(", ");
    risks.set(item.ticker, { summary: `${prefix}: ${summary}`, signals: sorted, totalWeight, mtfSummary: mtfResult ? mtfResult.summary : null });
  }));
  return { risks, macroGlobalWarning };
}

/**
 * 강제 rotation — 최근 5개 보고서 ticker와 5개+ 겹치면 boost-list에서 신규 ticker 강제 추가.
 * "맨날 같은 종목" 문제 해결 (NVDA/TSM/ASML/000660 가 100% 반복되는 현상).
 */
async function enforceRotation(portfolio, livePrices, macroCtx = {}) {
  try {
    const dir = resolve(import.meta.dirname ?? '.', '..', 'reports');
    const files = readdirSync(dir).filter(f => f.endsWith('-ko.json')).sort().slice(-5);
    const recentTickers = new Set();
    for (const f of files) {
      try {
        const r = JSON.parse(readFileSync(resolve(dir, f), 'utf8'));
        for (const p of r.portfolio ?? []) if (p.ticker) recentTickers.add(p.ticker);
      } catch { /* skip */ }
    }
    const currentTickers = new Set(portfolio.map(p => p.ticker));
    const overlap = [...currentTickers].filter(t => recentTickers.has(t)).length;
    if (overlap < 5) return portfolio; // 충분히 새로움

    // boost-list 중 portfolio 에 없는 ticker
    let boostList = [];
    try {
      const raw = readFileSync(resolve(ROOT, 'data/boost-list.json'), 'utf8');
      boostList = JSON.parse(raw).filter(b => livePrices.has(b.ticker) && !currentTickers.has(b.ticker));
    } catch { /* skip */ }

    // 2026-05-27: boost-list 만으로는 다양성 부족 (4 ticker 모두 메가). recent X 인 메가캡
    // 제외 후 CANDIDATE_TICKERS 의 mid-cap pool 에서 random sample.
    // 2026-05-27 수정: random pool 을 boost-list 앞에 prepend — replaceCount=3 이라
    // 처음 3개가 우선 사용됨. boost 메가가 다양성 효과 0 인 문제 해결.
    try {
      const tickerMeta = JSON.parse(readFileSync(resolve(ROOT, 'data/candidate-tickers.json'), 'utf8'));
      // mid/large 중심으로 다양성 — mega/titan/etf 제외 (이미 메가 편향).
      const capOf = (t) => tickerMeta.meta?.[t]?.cap ?? 'unknown';
      const pool = (tickerMeta.tickers ?? []).filter(t =>
        livePrices.has(t) &&
        !currentTickers.has(t) &&
        !recentTickers.has(t) &&
        !boostList.some(b => b.ticker === t) &&
        ['mid', 'large'].includes(capOf(t))
      );
      // 무작위 셔플 후 2개 sampling
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      const sampled = pool.slice(0, 2);
      const sectorOf = Object.fromEntries(Object.entries(tickerMeta.meta ?? {}).map(([t, m]) => [t, m.sector]));
      const poolEntries = sampled.map(t => ({
        ticker: t,
        reason: `BOOST: candidate pool random sample (sector=${sectorOf[t] ?? 'Unknown'})`,
        evaluated: 0, hits: 0, stops: 0, avg_pnl: 0,
        _fromPool: true,
      }));
      // prepend — random pool 이 boost 메가 앞에서 먼저 inject
      boostList = [...poolEntries, ...boostList];
    } catch { /* skip */ }

    if (!boostList.length) return portfolio;

    // 2026-06-12: rotation 투입 사전 매도룰 심사 (TSLA 오전매수→정오매도 whipsaw 사건).
    //   boost/pool 후보가 매도룰 강신호(데드크로스·200MA 이탈·마진악화 등 score≥7) 보유 시
    //   투입 자체를 거부 — 경합심사가 rotation 前에 실행되는 순서 구멍의 원천 봉합.
    try {
      // 2026-06-14 (ChatGPT P1, Task24): rotation 은 main 게이트 *후* 실행돼 boost 투입이 micro veto 를
      //   우회할 수 있었음(insider매도·13F·계약해지). 공용 buildSellEvalCtx + micro 포함으로 봉합.
      const vetoRulesR = (loadSellRules()?.rules ?? []).filter((r) => ['fundamental', 'technical', 'guru', 'micro'].includes(r.category));
      const sigR = await fetchSellSignals(boostList.map((b) => b.ticker));
      boostList = boostList.filter((b) => {
        const sig = sigR.get(b.ticker) ?? {};
        const { hits, total, securityScore, marketScore } = evaluateTickerSellSignals(b.ticker, { price: livePrices.get(b.ticker)?.price ?? null, sector: b.sector, sig, macroCtx, vetoRules: vetoRulesR });
        // 2026-08-20: 거부는 종목 단위 점수로만. 시장 점수는 비중(노출)에 반영된다.
        if (securityScore >= SELL_VETO_THRESHOLD) {
          console.warn(`  [rotation-veto] ${b.ticker} 투입 거부 (종목 매도 score ${securityScore}≥${SELL_VETO_THRESHOLD}, 시장 ${marketScore} 별도: ${hits.map((h) => h.id).join(',')})`);
          return false;
        }
        return true;
      });
      if (!boostList.length) return portfolio;
    } catch (e) { console.warn(`  [rotation-veto] 심사 skip: ${String(e?.message).slice(0, 60)}`); }

    // 가장 약한 종목 1-2개를 boost-list 종목으로 교체
    // 약한 종목 = action=watch + 최근 5보고서 모두 출현 + allocation 작음
    const candidates = portfolio
      .map((p, idx) => ({ p, idx, recentCount: [...recentTickers].filter(t => t === p.ticker).length, watch: p.action === 'watch' }))
      .filter(c => recentTickers.has(c.p.ticker))
      .sort((a, b) => (b.watch ? 1 : 0) - (a.watch ? 1 : 0) || (a.p.allocation ?? 0) - (b.p.allocation ?? 0));
    if (!candidates.length) return portfolio;

    // 2026-05-27: replaceCount 2 → 3 (다양성 우선). random pool 2 + boost 1 strict.
    const replaceCount = Math.min(3, boostList.length, candidates.length);
    const updated = [...portfolio];
    for (let i = 0; i < replaceCount; i++) {
      const oldP = candidates[i].p;
      const boost = boostList[i];
      const pd = livePrices.get(boost.ticker);
      if (!pd?.price) continue;
      const isKR = boost.ticker.endsWith('.KS');
      const fmt = n => isKR ? `₩${Math.round(n).toLocaleString()}` : `$${n.toFixed(2)}`;
      const actual = pd.price;
      console.warn(`  🔄 rotation: ${oldP.ticker} → ${boost.ticker} (boost-list, avg_pnl ${boost.avg_pnl}%)`);
      // boost.reason 이 이미 "BOOST:" prefix 를 포함 — 이중 prefix 방지
      const boostReason = String(boost.reason ?? '').replace(/^\s*BOOST:\s*/i, '').trim();
      // 2026-05-28: catalysts/fundamentalBasis/technicalBasis/riskNote 누락 사건 fix.
      // LLM 추천 종목은 이 필드들 채움 — rotation 신규 종목도 동등 정보 노출.
      const isFromPool = boost._fromPool === true;
      const sectorTag = isFromPool && boost.reason?.match(/sector=([^)]+)\)/)?.[1] || 'Unknown';
      // 2026-06-06: boost/pool 종목 설명을 평이하게 (사용자 "이게 무슨 말이야" — boost-list 전문용어 +
      //   catalysts↔fundamentalBasis 중복). boost = 과거 추천 트랙레코드 우수로 재선정, pool = 섹터 분산 신규.
      const winPct = boost.evaluated ? Math.round((boost.hits ?? 0) / boost.evaluated * 100) : null;
      const baseRationale = isFromPool
        ? `${sectorTag} 섹터 분산 신규 편입 (메가캡 편향 회피)`
        : `과거 추천 성과 우수로 재선정 — 최근 ${boost.evaluated}회 추천 중 ${boost.hits ?? 0}회 목표 도달·${boost.stops ?? 0}회 손절, 평균 +${boost.avg_pnl}%`;
      // 2026-05-29: catalysts 는 ticker/sector/price 포함해 entry 별 unique (cross-ticker dup WARN 회피).
      const baseCatalysts = isFromPool
        ? [
            `${sectorTag} 섹터 노출 확대 — 포트폴리오 분산`,
            `시장가 ${fmt(actual)} 신규 편입 (추가 검증 후 진입 권장)`,
          ]
        : [
            `과거 추천 트랙레코드: ${boost.evaluated}회 중 ${boost.hits ?? 0}회 목표 도달${winPct != null ? `(승률 ${winPct}%)` : ''}`,
            `손절 ${boost.stops ?? 0}회 · 평균 수익 +${boost.avg_pnl}% — 검증된 추천 이력`,
          ];
      updated[candidates[i].idx] = {
        ticker: boost.ticker,
        name: boost.ticker,
        // 2026-05-31: meta canonical sector 직접 사용 (이전 charAt(0).toUpperCase() → "Pharma-biotech"
        //   환각, postProcessPortfolio 이후 실행돼 meta override 못 받음). 없으면 lowercase fallback.
        sector: CANDIDATE_META[boost.ticker]?.sector ?? (isFromPool ? sectorTag.toLowerCase() : 'technology'),
        market: isKR ? 'korea' : 'us',
        rationale: baseRationale,
        allocation: oldP.allocation ?? 10,
        entryZone: `${fmt(actual * 0.98)}-${fmt(actual * 1.01)}`,
        entryRationale: isFromPool ? `시장가 -1% 진입 (rotation 신규)` : `boost-list — 과거 ${boost.evaluated}건 평가, 평균 +${boost.avg_pnl}%`,
        stopLoss: fmt(actual * 0.93),
        target: fmt(actual * 1.10),
        targetBull: fmt(actual * 1.20),
        targetRationale: isFromPool ? '시장가 +10% 보수적 target' : '과거 성과 기반 보수적 target',
        confidence: 'medium',
        action: 'buy',
        catalysts: baseCatalysts,
        // fundamentalBasis: boost 는 트랙레코드가 catalysts 에 이미 있어 중복 금지 → 종목페이지 안내.
        fundamentalBasis: isFromPool
          ? `${sectorTag} 섹터 분산 목적 신규 — 펀더멘털 상세는 종목 페이지 참조`
          : `재추천 종목 — 펀더멘털 상세는 종목 페이지 참조 (과거 추천 트랙레코드 기반 선정)`,
        technicalBasis: `진입 ${fmt(actual)} · 손절 -7% · 1차 목표 +10%`,
        riskNote: isFromPool
          ? `신규 편입 — 펀더멘털 추가 검증 후 진입 권장`
          : `과거 성과 의존 — 펀더멘털 변화 시 재평가 필요(미래 수익 보장 아님)`,
      };
    }
    return updated;
  } catch (e) { console.warn('  ⚠️ enforceRotation 실패:', e.message); return portfolio; }
}

/**
 * 구루 분할 매매 시스템 — Lynch ladder entry + Klarman ladder exit + Druckenmiller trailing.
 * LLM이 entryZone + target 만 정하고, 시스템이 3단계 ladder 자동 생성.
 * "위에서 물리는" 위험 방지: 30/40/30 분할 진입 + 33/33/34 분할 매도.
 */
function buildLadders(portfolioItems, livePrices) {
  return portfolioItems.map(p => {
    const pd = livePrices.get(p.ticker);
    if (!pd?.price) return p;
    const actual = pd.price;
    const isKR = /\.(KS|KQ)$/.test(p.ticker);
    const fmt = n => isKR ? `₩${Math.round(n).toLocaleString()}` : `$${n.toFixed(2)}`;
    const extract = s => (s ?? '').replace(/[₩$,\s]/g, '').match(/[\d.]+/g)?.map(Number).filter(n => n > 0) ?? [];

    const zoneNums = extract(p.entryZone);
    const targetNums = extract(p.target);
    if (zoneNums.length < 1 || targetNums.length < 1) return p;
    const entryMid = (Math.min(...zoneNums) + Math.max(...zoneNums)) / 2;
    const targetVal = Math.max(...targetNums);

    // Entry ladder — Lynch/Druckenmiller 3단계 (시장가 기준 분할)
    // tier1: 시장가 (즉시 진입 30%) / tier2: -3% 풀백 (40%) / tier3: -7% 깊은 풀백 (30%)
    const entryLadder = [
      { price: fmt(actual * 0.995), weight: 30, label: '즉시 진입 (모멘텀 확인)' },
      { price: fmt(actual * 0.97),  weight: 40, label: '-3% 풀백 시 추가' },
      { price: fmt(actual * 0.93),  weight: 30, label: '-7% 깊은 풀백 시 마지막' },
    ];

    // Exit ladder — Klarman 3단계 분할 매도 + trailing stop
    const gain = (targetVal - entryMid) / entryMid;
    const exit1 = entryMid * (1 + gain * 0.35);  // 35% 도달 시 1/3
    const exit2 = entryMid * (1 + gain * 0.70);  // 70% 도달 시 1/3
    const exit3 = targetVal;                       // 100% target 마지막 1/3
    const exitLadder = [
      { price: fmt(exit1), weight: 33, action: '1/3 정리 → stop을 entry로 이동 (breakeven lock)' },
      { price: fmt(exit2), weight: 33, action: '1/3 정리 → stop을 +3%로 이동' },
      { price: fmt(exit3), weight: 34, action: '마지막 1/3 + trailing stop (-5%)' },
    ];

    return { ...p, entryLadder, exitLadder };
  });
}

/**
 * Hybrid: LLM 분석 기반 entry zone 존중 + 환각만 교정.
 *
 * 1) LLM이 entryZone 을 정상 출력했고 livePrice ±30% 이내 → LLM 값 그대로 유지 (분석 존중)
 * 2) LLM이 entryZone 을 안 출력했거나 ±30% 밖 (환각) → entryPlan fallback 계산
 * 3) entryPlan 도 없으면 → validateEntryZones 가 최종 안전망
 */
function computePricesFromPlan(portfolioItems, livePrices) {
  const extractNums = str => (str ?? '').replace(/[₩$,\s]/g, '').match(/[\d.]+/g)?.map(Number).filter(n => n > 0) ?? [];

  return portfolioItems.map(p => {
    const pd = livePrices.get(p.ticker);
    const isKR = /\.(KS|KQ)$/.test(p.ticker);
    const fmt = n => isKR ? `₩${Math.round(n).toLocaleString()}` : `$${n.toFixed(2)}`;
    const actual = pd?.price ?? null;

    // 1) LLM이 entryZone 을 출력했고, livePrice ±30% 이내면 분석 존중
    const zoneNums = extractNums(p.entryZone);
    if (zoneNums.length >= 2 && actual && actual > 0) {
      const hi = Math.max(...zoneNums);
      const lo = Math.min(...zoneNums);
      if (hi > actual * 0.70 && hi < actual * 1.30 && lo > actual * 0.50) {
        return { ...p, _entryAnchor: 'llm-analysis' };
      }
      console.warn(`  ⚠️  ${p.ticker} entry zone 환각: ${p.entryZone} vs actual ${fmt(actual)} — entryPlan fallback`);
    }

    // 2) entryPlan fallback — LLM zone 없거나 환각일 때
    if (!p.entryPlan) return p;
    let base = actual;
    if (!base || base <= 0) {
      const m50 = p.rationale?.match(/50MA[^$₩\d]*[$₩]?([\d,.]+)/);
      const m200 = p.rationale?.match(/200MA[^$₩\d]*[$₩]?([\d,.]+)/);
      base = m50 ? parseFloat(m50[1].replace(/,/g, '')) : m200 ? parseFloat(m200[1].replace(/,/g, '')) : null;
      if (base) console.warn(`  ⚠️  ${p.ticker} livePrice 없음 — rationale 가격(${fmt(base)}) 사용`);
    }
    if (!base || base <= 0) return p;

    const { anchorReason = 'current', discountPct = 0 } = p.entryPlan;
    let anchor = base, anchorLabel = 'current';
    if (anchorReason === '50MA') {
      const m = p.rationale?.match(/50MA[^$₩\d]*[$₩]?([\d,.]+)/);
      if (m) { anchor = parseFloat(m[1].replace(/,/g, '')); anchorLabel = '50MA'; }
    } else if (anchorReason === '200MA') {
      const m = p.rationale?.match(/200MA[^$₩\d]*[$₩]?([\d,.]+)/);
      if (m) { anchor = parseFloat(m[1].replace(/,/g, '')); anchorLabel = '200MA'; }
    } else if (anchorReason === '52w_pullback') {
      const m = p.rationale?.match(/52주[^$₩\d]*[$₩]?[\d,.]+\s*-\s*[$₩]?([\d,.]+)/);
      if (m) { anchor = parseFloat(m[1].replace(/,/g, '')); anchorLabel = '52w_high'; }
    }
    if (!Number.isFinite(anchor) || anchor < base * 0.5 || anchor > base * 1.5) {
      anchor = base; anchorLabel = 'current(fallback)';
    }
    // 2026-05-27: ENTRY_CALIBRATION 활용 — analyze-recs --export 로 산출된 ticker별
    // 만성 NE gap (entry vs actual). gap > 5% 이면 50MA/200MA anchor 무시하고 시장가 사용
    // (만성 NE 의 근본 원인은 entry 가 시장가에 못 미침. MSFT/NVDA/TSM/ASML/MU 11회+ NE 케이스).
    // 2026-05-29: 양쪽 환각 catch — anchor 가 base 보다 위쪽으로 5% 초과 이탈할 때도 calibrate.
    //   NVDA 사건: LLM anchor $350 vs base $214 (+63%) 일 때 기존 코드는 catch 못함.
    const calib = ENTRY_CALIBRATION?.get?.(p.ticker?.toUpperCase());
    const anchorOff = Math.abs(anchor / base - 1) * 100;
    if (calib && typeof calib.medianGap === 'number' && calib.medianGap > 5 && anchorOff > 5) {
      console.log(`  [entry-calib] ${p.ticker}: medianGap ${calib.medianGap.toFixed(1)}% > 5% — anchor ${anchorLabel}(${fmt(anchor)}) gap=${anchorOff.toFixed(0)}% → current(${fmt(base)})`);
      anchor = base;
      anchorLabel = `current(calib-NE-${calib.medianGap.toFixed(1)}%)`;
    }
    // 2026-05-30: anchor 가 current(fallback) 인 경우 disc 를 max 2% 로 cap.
    //   원인: LLM 이 200MA/50MA 보내도 rationale 에 값 없으면 anchor=current.
    //   disc 5% 그대로 적용하면 zone = current*0.93-0.96 = -4~-7% gap → NE 위험 (5/30 morning TSM/TSLA/005930 case).
    //   진짜 50MA/200MA anchor 일 때만 LLM disc 존중.
    const isAnchorFallback = anchorLabel === 'current' || anchorLabel?.startsWith('current(');
    const discCap = isAnchorFallback ? 2 : 5;
    const disc = Math.max(0, Math.min(discCap, Number(discountPct) || 0)) / 100;
    const entryLow = anchor * (1 - disc - 0.02);
    const entryHigh = anchor * (1 - disc + 0.01);

    return {
      ...p,
      entryZone: `${fmt(entryLow)}-${fmt(entryHigh)}`,
      stopLoss: fmt(entryLow * 0.93),
      target: fmt(entryHigh * 1.15),
      targetBull: fmt(entryHigh * 1.30),
      _entryAnchor: anchorLabel + '(plan-fallback)',
    };
  });
}

/**
 * 환각 안전망: LLM 출력이 실가 대비 50% 이상 벗어나면 교정.
 * 분석 기반 ±30% 범위는 LLM 판단을 존중 (기술적/기본적/구루 분석 결과).
 * momentum clamp, per-ticker calibration 등 기계적 보정은 하지 않음.
 */
function validateEntryZones(portfolioItems, livePrices) {
  return portfolioItems.map(p => {
    const pd = livePrices.get(p.ticker);
    if (!pd) return p;
    const actual = pd.price;
    const isKR = /\.(KS|KQ)$/.test(p.ticker);
    const curr = isKR ? '₩' : '$';
    const fmt = n => isKR ? `${curr}${Math.round(n).toLocaleString()}` : `${curr}${n.toFixed(2)}`;
    const extractNums = str => (str ?? '').replace(/[₩$,\s]/g, '').match(/[\d.]+/g)?.map(Number).filter(n => n > 0) ?? [];

    let updated = { ...p };
    const zoneNums = extractNums(p.entryZone);
    const zoneLow = zoneNums.length > 0 ? Math.min(...zoneNums) : 0;
    const zoneHigh = zoneNums.length > 0 ? Math.max(...zoneNums) : 0;
    // 2026-05-29: 환각 cutoff 강화 — 시장가 대비 ±15% 이상 이탈 시 환각으로 판정.
    //   기존 1.50/0.50 은 LLM 의 +60% 환각 (NVDA $350 vs actual $214) 도 통과시켜서 NE 확정 양산.
    //   현재가가 zone 의 -15% 아래도 LLM 이 너무 비싸게 잡은 환각.
    const isHalluc = zoneNums.length > 0 && (
      zoneHigh < actual * 0.85 ||             // zone 이 시장가 -15% 아래 → 너무 싸게 잡음
      zoneNums.every(n => n > actual * 1.15)  // zone 모두 시장가 +15% 위 → 너무 비싸게 잡음 (NE 확정)
    );
    // zone 미출력
    const noZone = !zoneNums.length;
    if (noZone || isHalluc) {
      if (isHalluc) console.warn(`  ⚠️  ${p.ticker} entry 환각: ${p.entryZone} vs actual ${fmt(actual)} (gap ${((zoneLow/actual - 1)*100).toFixed(0)}~${((zoneHigh/actual - 1)*100).toFixed(0)}%) → 시장가 기준 보정`);
      updated.entryZone = isKR
        ? `${fmt(Math.round(actual * 0.97))}-${fmt(Math.round(actual * 1.01))}`
        : `${fmt(parseFloat((actual * 0.97).toFixed(2)))}-${fmt(parseFloat((actual * 1.01).toFixed(2)))}`;
    }
    const stopNums = extractNums(p.stopLoss);
    const stopHalluc = stopNums.length > 0 && (stopNums[0] < actual * 0.70 || stopNums[0] > actual * 1.05);
    if (!stopNums.length || stopHalluc) {
      if (stopHalluc) console.warn(`  ⚠️  ${p.ticker} stop 환각: ${p.stopLoss} → 보정`);
      updated.stopLoss = fmt(isKR ? Math.round(actual * 0.92) : parseFloat((actual * 0.92).toFixed(2)));
    }
    const targetNums = extractNums(p.target);
    const targetHalluc = targetNums.length > 0 && (targetNums[0] < actual * 1.02 || targetNums[0] > actual * 2.0);
    if (!targetNums.length || targetHalluc) {
      if (targetHalluc) console.warn(`  ⚠️  ${p.ticker} target 환각: ${p.target} → 보정`);
      updated.target = fmt(isKR ? Math.round(actual * 1.15) : parseFloat((actual * 1.15).toFixed(2)));
    }

    // targetBull must always be strictly higher than the (possibly corrected) base target
    if (updated.targetBull) {
      const baseTargetNum = Math.max(...extractNums(updated.target).filter(n => n > 0), 0);
      const bullNums = extractNums(updated.targetBull);
      const bullHigh = bullNums.length > 0 ? Math.max(...bullNums) : 0;
      if (bullHigh > 0 && baseTargetNum > 0 && bullHigh <= baseTargetNum) {
        console.warn(`  ⚠️  ${p.ticker} targetBull=${fmt(bullHigh)} ≤ target=${fmt(baseTargetNum)} → bull 목표가 보정`);
        updated.targetBull = fmt(isKR ? Math.round(baseTargetNum * 1.20) : parseFloat((baseTargetNum * 1.20).toFixed(2)));
      }
    }

    return updated;
  });
}

/**
 * Build a per-ticker signal digest from raw context data.
 * Returns Map<ticker, {insider, squeeze, yoy, margin, tech}>
 */
function buildSignalDigest(ctx, technicalData, financialsText) {
  const digest = new Map();

  // Insider cluster map
  const insiderArr = Array.isArray(ctx.insider) ? ctx.insider : [];
  const clusterMap = new Map();
  for (const i of insiderArr) {
    const t = i.ticker; if (!t) continue;
    const c = clusterMap.get(t) ?? { buys: 0, sells: 0, totalUsd: 0 };
    if (i.direction === 'buy') c.buys++; else c.sells++;
    c.totalUsd += i.transactionValueUsd ?? 0;
    clusterMap.set(t, c);
  }

  // Squeeze scores
  const shortsArr = (() => {
    const sd = ctx.short;
    return Array.isArray(sd) ? sd : (sd?.entries ?? []);
  })();
  const squeezeMap = new Map();
  for (const s of shortsArr) {
    if (s.ticker && typeof s.squeezeScore === 'number') squeezeMap.set(s.ticker, s.squeezeScore);
  }

  // Financials text: "NVDA: Q1 FY2027 $81.6B +85.2% YoY opMgn=60.4% ROE=76.3% PE=44.6"
  //   2026-06-05: 라벨이 "Q1 FY2027"(멀티워드)면 기존 (\S+)\s+(\S+) 가 깨져 US fin 이 silent null 이었음
  //   → 라벨 non-greedy + revenue($X.XB) 앵커 + opMgn 은 후행 ROE/PE/netMgn 사이에서도 검색.
  const finMap = new Map();
  for (const part of (financialsText ?? '').split(' | ')) {
    const m = part.match(/^(\S+):\s*(.+?)\s+(\$[\d.]+[BM])\s+([\+\-]?\d+\.?\d*%)\s+YoY(?:.*?opMgn=([\d.]+)%)?(?:.*?ROE=([\d.]+)%)?(?:.*?PE=([\d.]+))?/);
    if (m) finMap.set(m[1], { label: m[2], rev: m[3], yoy: m[4], margin: m[5] ?? null, roe: m[6] ?? null, pe: m[7] ?? null });
  }

  // Combine all tickers
  const allTickers = new Set([
    ...clusterMap.keys(), ...squeezeMap.keys(), ...finMap.keys(), ...technicalData.keys(),
  ]);
  for (const t of allTickers) {
    digest.set(t, {
      insider: clusterMap.get(t) ?? null,
      squeeze: squeezeMap.get(t) ?? null,
      fin: finMap.get(t) ?? null,
      tech: technicalData.get(t) ?? null,
    });
  }
  return digest;
}

/**
 * Post-processing: detect duplicate rationales and replace with unique
 * data-driven descriptions from signalDigest. No LLM call.
 */
function deduplicateRationales(portfolioItems, signalDigest) {
  const rFirst25 = (r) => (r ?? '').replace(/\s+/g, ' ').slice(0, 25);
  const grouped = new Map();
  for (const item of portfolioItems) {
    const key = rFirst25(item.rationale);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(item);
  }

  let fixedCount = 0;
  for (const [, items] of grouped) {
    if (items.length < 2) continue;
    for (const item of items) {
      const t = item.ticker;
      const sig = signalDigest.get(t);
      const parts = [];
      if (sig?.insider && sig.insider.buys >= 3)
        parts.push(`insider ${sig.insider.buys}건 매수 $${Math.round(sig.insider.totalUsd / 1000)}K`);
      if (sig?.fin?.yoy) parts.push(`매출 ${sig.fin.yoy} YoY(${sig.fin.label})`);
      if (sig?.fin?.margin) parts.push(`영업이익률 ${sig.fin.margin}%`);
      if (sig?.squeeze > 0) parts.push(`squeeze ${sig.squeeze}`);  // 2026-06-14 (ChatGPT): 0 은 신호 아닌 '없음' — 제외
      if (sig?.tech) parts.push(sig.tech);
      if (parts.length) {
        item.rationale = parts.slice(0, 3).join(', ');
        fixedCount++;
      }
    }
  }
  if (fixedCount > 0) console.log(`  [후처리] rationale 중복 ${fixedCount}개 → 고유 신호 교체`);
  return portfolioItems;
}

/**
 * Post-processing: expand thesis if too short by appending key macro numbers.
 * Targets ≥80 chars without LLM. Locale-aware labels (EN vs KO).
 */
function expandThesis(thesis, macroData, ctx, locale = 'ko') {
  // 2026-06-16: thesis 가 이제 완결 문장(45-110자)이라 매크로 숫자 꼬리는 카드를 덤프처럼 보이게 함.
  //   숫자는 rich macroAnalysis 에 있으므로, 40자 이상 정상 thesis 면 append 생략(<40 fragment 만 데이터 보강).
  if (!thesis || thesis.length >= 40) return thesis;
  const isEn = !['ko', 'ja', 'zh-CN', 'zh-TW', 'zh'].includes(locale);
  const parts = [];
  const ind = ctx.macro?.indicators ?? [];
  const cpi = ind.find(i => i.id === 'cpi' || i.id === 'us_cpi')?.actual;
  const spread = ind.find(i => i.id === 'hy_spread' || i.id === 'hy_oas' || i.id === 'hyoas')?.actual;
  const vix = ind.find(i => i.id === 'vix')?.actual;
  const gdp = ind.find(i => i.id === 'gdp')?.actual;
  if (cpi != null) parts.push(`CPI ${cpi}%`);
  if (gdp != null) parts.push(`GDP ${gdp}%`);
  if (spread != null) parts.push(isEn ? `HY Spread ${spread}%` : `HY스프레드 ${spread}%`);
  if (vix != null) parts.push(`VIX ${typeof vix === 'number' ? vix.toFixed(1) : vix}`);
  if (macroData?.riskLevel) parts.push(isEn ? `Risk ${macroData.riskLevel}` : `리스크 ${macroData.riskLevel}`);
  if (parts.length) {
    const expanded = `${thesis} — ${parts.join(', ')}`;
    if (expanded.length > thesis.length) {
      console.log(`  [후처리] thesis 확장: ${thesis.length}자 → ${expanded.length}자`);
      return expanded;
    }
  }
  return thesis;
}

/**
 * Post-processing: fill missing regionStances and enrich SHORT LLM-generated theses
 * with actual capital flow data (ret4w, ret1w).
 */
function fillMissingRegionStances(regionStances, ctx) {
  const REGIONS = ['us','korea','japan','china','europe','india','taiwan','brazil','australia','global'];
  const existing = regionStances ?? {};

  const countries = ctx.capital?.countryFlow?.countries ?? [];
  const flowMap = new Map(countries.map(c => [c.id ?? c.label?.toLowerCase(), c]));

  const getFlow = (id) => flowMap.get(id) ?? null;
  const flowSignal = (c) => {
    if (!c || typeof c.ret4w !== 'number') return 'neutral';
    return c.ret4w >= 1 ? 'bullish' : c.ret4w <= -1 ? 'bearish' : 'neutral';
  };
  const buildKeyData = (c) => {
    if (!c) return null;
    const parts = [];
    if (c.ret4w != null) parts.push(`4w ${c.ret4w >= 0 ? '+' : ''}${c.ret4w.toFixed(1)}%`);
    if (c.ret1w != null) parts.push(`1w ${c.ret1w >= 0 ? '+' : ''}${c.ret1w.toFixed(1)}%`);
    return parts.join(', ') || null;
  };

  const filled = { ...existing };
  let addedCount = 0;
  let enrichedCount = 0;
  for (const region of REGIONS) {
    const c = getFlow(region);
    const stance = flowSignal(c);
    const kd = buildKeyData(c);
    if (!filled[region]) {
      filled[region] = {
        stance,
        thesis: kd ? `${stance}: ${kd}` : `[data fallback] ${stance}`,
        keyData: kd ?? '4w flow',
      };
      addedCount++;
    } else {
      const entry = filled[region];
      const thesisLen = (entry.thesis ?? '').length;
      if (thesisLen < 30 && kd) {
        entry.thesis = `${entry.thesis} (${kd})`;
        if (!entry.keyData || entry.keyData.length < 5) entry.keyData = kd;
        enrichedCount++;
      }
    }
  }
  if (addedCount > 0) console.log(`  [후처리] regionStances ${addedCount}개 지역 자동 보완`);
  if (enrichedCount > 0) console.log(`  [후처리] regionStances ${enrichedCount}개 짧은 thesis 데이터 보강`);
  return filled;
}

/**
 * Post-processing: fill null revenueYoY in companyChanges from financials data.
 */
function fillCompanyChangesYoY(companyChanges, signalDigest) {
  // 2026-08-21: 종전엔 `if (c.revenueYoY != null) continue;` — null 일 때만 채우고
  //   LLM 이 쓴 값은 실측과 달라도 그대로 발간했다. 같은 구조의 shortSqueeze.score 는 실제로
  //   지어낸 값이었다(43 vs 실측 55). "이번엔 맞았다"는 검증이 아니다 — 대조 경로를 만든다.
  const { changes, filled, corrected, unverified } = reconcileCompanyYoY(companyChanges, signalDigest);
  if (filled.length) console.log(`  [후처리] companyChanges revenueYoY ${filled.length}개 자동 보완: ${filled.join(', ')}`);
  if (corrected.length) {
    console.log(`  [후처리] companyChanges revenueYoY 실측 불일치 ${corrected.length}건 교정`);
    for (const c of corrected) console.log(`    · ${c}`);
  }
  // 근거가 없어 확인 못 한 값은 조용히 두지 않는다 — 다음에 틀려도 모르는 상태로 돌아간다.
  if (unverified.length) console.warn(`  [후처리] revenueYoY 미검증 ${unverified.length}건: ${unverified.join(', ')}`);
  return changes;
}

/**
 * 2026-06-14: companyChanges 결정론 event 분류 — "숫자는 코드가, LLM은 문장만".
 * audit-section-richness 가 "단순 재무요약 템플릿(eventType/whyMatters 부재)" 으로 fail 하던 섹션.
 *   eventType 은 기존 필드(guidance/revenueYoY/sentiment)에서 코드가 결정론 분류(라벨이라 환각/슬롭 불가).
 *   whyMatters/nextCheck 산문은 LLM 이 작성(prompt 스키마) — 코드는 분류만, LLM 은 문장만.
 *   eventType 우선순위: 가이던스 변경 > 매출 급변 > 센티먼트. heldSet 으로 보유/관찰 맥락 부여.
 */
function classifyEventType(c) {
  const g = String(c.guidance ?? '').toLowerCase();
  if (g === 'raised') return 'guidance_raise';
  if (g === 'lowered') return 'guidance_cut';
  const rev = typeof c.revenueYoY === 'number' ? c.revenueYoY : (c.revenueYoY != null && !isNaN(parseFloat(c.revenueYoY)) ? parseFloat(c.revenueYoY) : null);
  if (rev != null) {
    if (rev >= 25) return 'revenue_surge';
    if (rev >= 10) return 'revenue_growth';
    if (rev <= -10) return 'revenue_decline';
  }
  const s = String(c.sentiment ?? '').toLowerCase();
  if (s === 'positive') return 'positive_development';
  if (s === 'negative') return 'negative_development';
  return 'update';
}
function enrichCompanyChangeEvents(companyChanges, heldSet) {
  let n = 0;
  for (const c of (companyChanges ?? [])) {
    if (!c || typeof c !== 'object') continue;
    // eventType: LLM 이 유효 라벨을 줬으면 존중, 아니면 코드 결정론 분류
    const VALID = new Set(['guidance_raise', 'guidance_cut', 'revenue_surge', 'revenue_growth', 'revenue_decline', 'positive_development', 'negative_development', 'mna', 'litigation', 'product_launch', 'regulatory', 'contract', 'executive_change', 'update']);
    if (!c.eventType || !VALID.has(String(c.eventType))) { c.eventType = classifyEventType(c); n++; }
    // held 맥락 — whyMatters 가 비었을 때만 결정론 fallback(LLM 산문 우선). 보유 여부는 코드가 단정.
    c.held = heldSet?.has(c.ticker) ?? false;
  }
  if (n > 0) console.log(`  [후처리] companyChanges eventType ${n}개 결정론 분류`);
  return companyChanges;
}

/**
 * 2026-06-14: riskEvents 포트폴리오 민감도 결정론 주입 — audit-section-richness 가 "단순 경제일정 나열
 * (노출종목/임계/액션 부재)" 으로 ⚠️ 하던 섹션. 거시 이벤트 → 영향채널(노출 섹터) → 보유 종목 매핑.
 *   "숫자/매핑은 코드가": 이벤트 키워드 → 민감 섹터 → 보유 portfolio.sector 교차 → affectedPortfolio.
 */
//   2026-06-14 (사용자 "예상이 얼마고 예상보다 낮/높을시 영향"): 이벤트 유형별 예상 대비 서프라이즈 영향(방향성).
const RISK_EVENT_EXPOSURE = [
  { re: /금리|FOMC|fed|기준금리|\brate\b|연준|금통위|국채|수익률|treasury|yield/i, sectors: ['semiconductors', 'technology', 'software', 'growth', 'real estate', 'reits', 'utilities'], label: '금리민감(성장·장기듀레이션)',
    high: '예상보다 매파(금리↑/동결 장기화) → 성장·반도체·리츠 압박', low: '예상보다 비둘기(인하 시사) → 성장·반도체 수혜' },
  { re: /CPI|인플레|물가|PCE|소비자물가|inflation/i, sectors: ['consumer', 'retail', 'energy', 'materials', 'consumer discretionary', 'consumer staples'], label: '인플레민감(소비·에너지)',
    high: '예상 상회(인플레 지속) → 금리인하 지연, 성장주 압박', low: '예상 하회(둔화) → 인하 기대, 성장주 수혜' },
  { re: /소비|소매|retail|consumer|판매|sales/i, sectors: ['consumer', 'retail', 'consumer discretionary', 'consumer staples'], label: '소비섹터',
    high: '예상 상회(소비 견조) → 경기소비재 수혜', low: '예상 하회(소비 둔화) → 침체 우려, 소비재 압박' },
  { re: /GDP|성장률|제조업|PMI|생산|industrial|manufactur/i, sectors: ['industrials', 'materials', 'semiconductors', 'energy'], label: '경기민감(시클리컬)',
    high: '예상 상회(경기 견조) → 시클리컬·반도체 수혜', low: '예상 하회(둔화) → 침체 우려, 시클리컬 압박' },
  { re: /BOJ|ECB|중앙은행|환율|달러|\bFX\b|위안|\byen\b|currency/i, sectors: ['technology', 'semiconductors', 'automotive', 'auto manufacturers'], label: '환율·수출',
    high: '달러 강세 → 수출주(반도체·자동차) 환차익 vs 신흥국 부담', low: '달러 약세 → 수출 경쟁력 약화, 원자재 강세' },
  { re: /고용|실업|payroll|NFP|jobs|일자리|employment/i, sectors: [], label: '광범위 위험선호',
    high: '예상 상회(고용 견조) → 견조하나 금리인하 지연 우려', low: '예상 하회(고용 둔화) → 침체 vs 인하 기대 상충' },
];
function fmtEst(v, unit) { return v == null ? null : `${v}${unit === '%' ? '%' : unit ? ' ' + unit : ''}`; }
/**
 * 2026-07-02: stale riskEvents corrector — 미드나잇 리포트(익일 라벨)가 전날 이미 발생한 이벤트를
 * 미래 risk 로 표기하던 결함(verify-report stale_event, Karpathy ≥5회 escalation). detector 만 있고
 * corrector 가 없던 패턴을 sanitizeReport/correctNarrative 급 결정론 후처리로 격상.
 *   drop: date < 보고서일(KST, generatedAt 기준 — verify-report (b) 와 동일 앵커) 인 이벤트.
 *     과거 사실의 "미래 위험" 표기는 재작성보다 제거가 안전(재작성은 LLM 재호출 = 새 환각 표면).
 *   backfill: 잔여 < 3 이면 econCal 미래 이벤트로 결정론 보충 — 이후 enrichRiskEvents 가
 *     노출종목/예상치/서프라이즈를 주입하므로 골격(date/event/impact/watchFor)만 만들면 됨.
 */
function correctStaleRiskEvents(riskEvents, econCalEvents = [], generatedAtIso = new Date().toISOString(), outDropped = null) {
  const repDate = new Date(new Date(generatedAtIso).getTime() + 9 * 3600000).toISOString().slice(0, 10);
  const evs = Array.isArray(riskEvents) ? riskEvents : [];
  const isStale = (e) => e?.date && typeof e.date === 'string' && e.date < repDate;
  const kept = evs.filter(e => !isStale(e));
  const dropped = evs.length - kept.length;
  if (dropped) {
    if (outDropped) outDropped.push(...evs.filter(isStale));  // H1 폐루프 적재용 (호출측이 _sanitized 로 학습루프에)
    console.log(`  [후처리] riskEvents stale ${dropped}개 drop (date < ${repDate} — 과거 이벤트의 미래 risk 표기 차단)`);
  }
  if (kept.length < 3) {
    const have = new Set(kept.map(e => `${e?.date}|${String(e?.event ?? '').slice(0, 24)}`));
    const cal = (Array.isArray(econCalEvents) ? econCalEvents : [])
      .filter(c => c?.date && typeof c.date === 'string' && c.date >= repDate && c.event)
      .sort((a, b) => String(a.date).localeCompare(String(b.date)));
    let filled = 0;
    for (const c of cal) {
      if (kept.length >= 3) break;
      const key = `${c.date}|${String(c.event).slice(0, 24)}`;
      if (have.has(key)) continue;
      have.add(key);
      kept.push({ date: c.date, event: String(c.event), impact: c.impact ?? 'medium', watchFor: '발표 예정 — 예상 대비 서프라이즈 방향 주시' });
      filled++;
    }
    if (filled) console.log(`  [후처리] riskEvents econCal 미래 이벤트 ${filled}개 backfill (stale drop 후 잔여 부족 보충)`);
  }
  return kept;
}
function enrichRiskEvents(riskEvents, portfolio, econCalEvents = []) {
  const holds = (portfolio ?? []).filter(p => p?.ticker);
  const cal = Array.isArray(econCalEvents) ? econCalEvents : [];
  // 노출종목 표시: KR(.KS/.KQ)은 회사명(사용자 "KS종목은 이름으로"), US 는 ticker 유지(NVDA 등 식별가능).
  const nameByTicker = new Map(holds.map(p => [p.ticker, p.name]));
  const displayTk = (t) => (/\.(KS|KQ)$/.test(t) && nameByTicker.get(t)) ? nameByTicker.get(t) : t;
  let n = 0;
  for (const e of (riskEvents ?? [])) {
    if (!e || typeof e !== 'object' || e.affectedPortfolio || e.action) continue;
    const text = `${e.event ?? ''} ${e.watchFor ?? ''}`;
    const prof = RISK_EVENT_EXPOSURE.find(p => p.re.test(text));
    let affected = [];
    if (prof && prof.sectors.length) {
      affected = holds.filter(p => prof.sectors.some(s => String(p.sector ?? '').toLowerCase().includes(s))).map(p => p.ticker);
    }
    if (!affected.length) affected = [...holds].sort((a, b) => (b.allocation ?? 0) - (a.allocation ?? 0)).slice(0, 3).map(p => p.ticker);  // 섹터 미매칭 광범위 이벤트 → 최대 비중 보유
    e.exposureChannel = prof?.label ?? '광범위';
    e.affectedPortfolio = affected.slice(0, 5).map(displayTk);  // KR → 회사명
    e.action = e.impact === 'high' ? '노출 종목 비중·헤지 점검(발표 전)' : e.impact === 'medium' ? '관망 — 발표 후 노출 종목 재평가' : '영향 제한적 — 모니터';
    // 예상치/직전값 — econCal 을 날짜+*유형 일치*로 매칭(같은 날 FOMC 3.75%가 소매판매에 붙는 cross-contamination
    //   방지). estimate(forecast)는 FOMC 등 일부만, prev(직전 실제값, FRED units 변환)는 대부분 가용. 둘 다 독립 부착.
    // 날짜 ±2일 허용(LLM 이벤트 날짜가 FRED 발표일과 근사 — 고용/CPI 등 매칭 누락 보완). 유형 일치라
    //   cross-contamination 안전(employment econCal 은 employment riskEvent 에만). 정확일치 우선 정렬.
    const dayDiff = (a, b) => Math.abs((new Date(a + 'T00:00:00Z') - new Date(b + 'T00:00:00Z')) / 86400000);
    const match = cal
      .filter(c => RISK_EVENT_EXPOSURE.find(p => p.re.test(String(c.event ?? ''))) === prof
        && (c.estimate != null || c.prev != null) && c.date && dayDiff(c.date, e.date) <= 2)
      .sort((a, b) => dayDiff(a.date, e.date) - dayDiff(b.date, e.date))[0];
    if (match) {
      if (match.estimate != null) e.estimate = fmtEst(match.estimate, match.unit);
      if (match.prev != null) e.previous = fmtEst(match.prev, match.unit);
    }
    // 예상 대비 서프라이즈 영향(방향성) — 이벤트 유형 결정론.
    if (prof?.high) { e.surpriseHigh = prof.high; e.surpriseLow = prof.low; }
    n++;
  }
  if (n > 0) console.log(`  [후처리] riskEvents 포트폴리오 민감도 + 예상치/서프라이즈 ${n}개 주입`);
  return riskEvents;
}

/**
 * 2026-06-14: etfStrategy 를 'ETF 추천' → exposure map 으로 격상 — audit ⚠️(무효화조건/사이징 전무 +
 * rationale 중복) 해소. tag(core/satellite)→사이징, action→무효화조건 결정론 파생. rationale 에 역할 부가로 distinct.
 */
function enrichEtfStrategy(etfStrategy) {
  let n = 0;
  for (const e of (etfStrategy ?? [])) {
    if (!e || typeof e !== 'object') continue;
    const tag = String(e.tag ?? '').toLowerCase();
    const act = String(e.action ?? '').toLowerCase();
    if (!e.sizingHint) {
      e.sizingHint = tag === 'core' ? '코어 5–10% 비중' : tag === 'satellite' ? '위성 2–4% 비중' : '전술 1–3% 비중';
    }
    if (!e.invalidation) {
      e.invalidation = (act === 'reduce' || act === 'sell') ? '스탠스 강세 전환 또는 주요 지지선 회복 시 재진입 검토'
        : act === 'hold' ? '주간 종가 200일선 -8% 이탈 시 비중 재평가'
        : '주간 종가 50일선 하회 또는 스탠스 약세 전환 시 분할 축소';  // buy 등
    }
    n++;
  }
  if (n > 0) console.log(`  [후처리] etfStrategy 사이징/무효화조건 ${n}개 주입`);
  return etfStrategy;
}

// 2026-06-14: sectorAllocation 정규화 dedup — 사용자 "semiconductors 하나는 중립·하나는 비중축소" 사건.
//   portfolio.sector 가 두 어휘(Yahoo 'Semiconductors' + 내부 kebab 'semiconductors'/'it-software') 혼재 →
//   case-sensitive Map 이 동일 섹터 중복 생성·모순 stance. 불변식: 섹터는 1회·1 stance. 병합 pct 로 stance 재계산.
const SECTOR_DISPLAY = {
  'semiconductors': 'Semiconductors', 'it software': 'IT/Software', 'ai cloud': 'AI/Cloud',
  'pharma biotech': 'Pharma/Biotech', 'financials': 'Financials', 'industrials': 'Industrials',
  'consumer defensive': 'Consumer Defensive', 'consumer cyclical': 'Consumer Cyclical',
  'electrical equipment': 'Electrical Equipment', 'technology': 'Technology', 'energy': 'Energy',
  'healthcare': 'Healthcare', 'materials': 'Materials', 'utilities': 'Utilities', 'real estate': 'Real Estate',
  'communication services': 'Communication Services', 'other': 'Other', 'unknown': 'Other',
};
function sectorKey(s) { return String(s ?? '').toLowerCase().replace(/[\s_/-]+/g, ' ').trim(); }
function sectorDisplay(s) {
  const k = sectorKey(s);
  return SECTOR_DISPLAY[k] ?? String(s ?? '').replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).trim();
}
function canonicalizeSectorAllocation(rows) {
  const byKey = new Map();
  for (const r of (rows ?? [])) {
    const k = sectorKey(r.sector);
    if (!k) continue;
    const pct = Number(r.pct ?? r.weight ?? 0) || 0;
    const e = byKey.get(k) ?? { display: sectorDisplay(r.sector), pct: 0, reason: r.reason };
    e.pct += pct;
    if (!e.reason && r.reason) e.reason = r.reason;
    byKey.set(k, e);
  }
  const merged = byKey.size;
  const out = [...byKey.values()]
    .map(e => { const pct = Math.round(e.pct);  // stance 는 *표시 pct* 로 계산 — display↔stance 내부정합(11.6→12→neutral 일관)
      return { sector: e.display, pct, stance: pct >= 25 ? 'overweight' : pct >= 12 ? 'neutral' : 'underweight', reason: e.reason ?? `portfolio ${pct}% 노출` }; })
    .sort((a, b) => b.pct - a.pct);
  if ((rows?.length ?? 0) > merged) console.log(`  [후처리] sectorAllocation 정규화 dedup ${rows.length}→${merged} (대소문자/어휘 중복 병합)`);
  return out;
}

/**
 * Post-processing: post-earnings 자체 판단.
 * 최근 7일 내 실적발표가 있는 squeeze 후보는:
 *   - 발표 후 OHLCV 기반 누적 수익률 계산
 *   - ≤ -5%: catalyst 소멸 → 제거
 *   - ≥ +5%: momentum 확인 → timing 업데이트
 *   - 중립:  소강 상태 → timing 업데이트
 * 실적 날짜 없어도 timing에 과거 날짜가 명시된 항목은 제거.
 */
async function enrichSqueezePostEarnings(shortSqueeze, rawEarnings, livePrices, locale = 'ko') {
  if (!Array.isArray(shortSqueeze) || shortSqueeze.length === 0) return shortSqueeze;
  const isEn = !['ko', 'ja', 'zh-CN', 'zh-TW', 'zh'].includes(locale);
  const now = new Date();
  const sevenDaysAgo = new Date(now - 7 * 24 * 3600 * 1000);

  // 최근 7일 내 실적발표 맵 ticker → date
  const recentEarningsMap = new Map();
  for (const e of rawEarnings) {
    if (!e.ticker || !e.date) continue;
    const d = new Date(e.date);
    if (!isNaN(d.getTime()) && d >= sevenDaysAgo && d <= now) {
      recentEarningsMap.set(e.ticker, { date: d, epsActual: e.epsActual, epsSurprise: e.epsSurprise });
    }
  }

  const result = [];
  for (const s of shortSqueeze) {
    const ticker = (s.ticker ?? '').toUpperCase();
    const timing = s.timing ?? '';

    // ─ 1) timing에 과거 절대 날짜가 있으면 제거 ─
    const isoM = timing.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (isoM) {
      const d = new Date(Number(isoM[1]), Number(isoM[2]) - 1, Number(isoM[3]));
      d.setHours(0, 0, 0, 0);
      const today = new Date(); today.setHours(0, 0, 0, 0);
      if (d < today) { console.log(`  [후처리] ${ticker} timing 만료일(${isoM[0]}) → 제거`); continue; }
    }
    const krM = timing.match(/(\d{1,2})월\s*(\d{1,2})일/);
    if (krM) {
      const d = new Date(now.getFullYear(), Number(krM[1]) - 1, Number(krM[2]));
      d.setHours(0, 0, 0, 0);
      const today = new Date(); today.setHours(0, 0, 0, 0);
      if (d < today) { console.log(`  [후처리] ${ticker} timing 만료일(${krM[0]}) → 제거`); continue; }
    }

    // ─ 2) OHLCV로 post-earnings 감지 ─
    // 방법 A: rawEarnings에 최근 실적일이 있으면 그날 이후 수익률 사용
    // 방법 B: 최근 5일 중 단일일 >8% 급등락이 있으면 실적 반응으로 간주 (earnings API 미수록 케이스)
    let postReturn = null;
    let earnInfo = recentEarningsMap.get(ticker);
    try {
      const ohlcv = await fetchOHLCV(s.ticker, '5d');
      if (ohlcv?.closes?.length >= 2) {
        const closes = ohlcv.closes;
        // 2026-06-12: OHLCV 무결성 가드 (KLAC "+1150.1% 급등" 사건 — Yahoo 시계열에 분할이벤트 없는
        //   11배 점프 오염틱). 인접 종가 비율 1.8x 초과 = 데이터 오류 → 이 ticker 의 timing 갱신 skip.
        //   (52w/MA 경로의 split 가드와 동일 원리 — 이 경로만 누락돼 있던 산재 불변식)
        let corrupt = false;
        for (let i = 1; i < closes.length; i++) {
          if (closes[i - 1] > 0 && (closes[i] / closes[i - 1] > 1.8 || closes[i] / closes[i - 1] < 0.55)) { corrupt = true; break; }
        }
        if (corrupt) {
          console.warn(`  [후처리] ${ticker} OHLCV 인접비율 이상(분할/오염틱 의심) → post-earnings 계산 skip`);
          result.push(s); continue;
        }

        if (earnInfo) {
          // 방법 A: 실적일 이후 누적 수익률
          const daysSince = Math.max(1, Math.ceil((now - earnInfo.date) / (24 * 3600 * 1000)));
          const lookback = Math.min(daysSince, closes.length - 1);
          const pre = closes[closes.length - 1 - lookback];
          const cur = closes[closes.length - 1];
          if (pre > 0) postReturn = Math.round((cur / pre - 1) * 1000) / 10;
        } else {
          // 방법 B: 최근 5일 중 단일일 >8% 급등락 감지
          for (let i = 1; i < closes.length; i++) {
            const prev = closes[i - 1], cur = closes[i];
            if (prev > 0) {
              const dayRet = (cur / prev - 1) * 100;
              if (Math.abs(dayRet) >= 5) {
                // 이 날이 사실상 실적일 — 그 이후 수익률 계산
                const pre = closes[i - 1];
                const latest = closes[closes.length - 1];
                postReturn = Math.round((latest / pre - 1) * 1000) / 10;
                earnInfo = { date: new Date(now - (closes.length - 1 - i) * 24 * 3600 * 1000), inferred: true };
                console.log(`  [후처리] ${ticker} 단일일 ${Math.round(dayRet)}% 급등락 감지 → post-earnings 판단`);
                break;
              }
            }
          }
        }
      }
    } catch { /* no ohlcv */ }

    // OHLCV 실패 시 1d change 폴백 (earnInfo 있을 때만)
    if (postReturn == null && earnInfo) {
      const lp = livePrices.get(s.ticker) ?? livePrices.get(ticker);
      postReturn = lp?.change1d ?? null;
    }

    // 실적 이벤트 없으면: 막연한 'XX 섹터 강세' 류 LLM 주장은 제거 — squeeze 근거가 아니고 분류 환각 위험.
    //   2026-06-14: COIN "테크 섹터 강세" 사건 (Coinbase=GICS 금융인데 테크로 오분류). squeeze 섹션은
    //   코드가 검증 가능한 구체 카탈리스트(실적 급등·공매도 수치)만 — LLM 의 섹터 분류 주장은 신뢰 불가.
    if (!earnInfo) {
      const vagueSector = /(섹터|sector)\s*(강세|강도|모멘텀|상승|strength|momentum)/i.test(timing) && !/(공매도|short|%|\d)/i.test(timing);
      if (vagueSector) { console.log(`  [후처리] ${ticker} 막연한 섹터주장 "${timing}" (squeeze 근거 부재·검증 불가) → 제거`); continue; }
      result.push(s); continue;
    }

    // 비현실 수익률 상한 — |60%| 초과는 데이터 오류로 간주 (밈주 극단도 ~40%대)
    if (postReturn != null && Math.abs(postReturn) > 60) {
      console.warn(`  [후처리] ${ticker} post-earnings ${postReturn}% 비현실 → 데이터 오류로 폐기`);
      postReturn = null;
    }
    const retStr = postReturn != null ? `${postReturn >= 0 ? '+' : ''}${postReturn}%` : null;

    if (postReturn != null && postReturn <= -5) {
      console.log(`  [후처리] ${ticker} 실적 후 ${retStr} → catalyst 소멸, 제거`);
      continue;
    }

    const updated = { ...s };
    if (retStr) {
      if (postReturn >= 5) {
        updated.timing = isEn ? `Post-earnings surge ${retStr}` : `실적 후 ${retStr} 급등, squeeze 지속`;
      } else {
        updated.timing = isEn ? `Post-earnings ${retStr}, consolidating` : `실적 후 ${retStr} 소강, 재진입 대기`;
      }
      console.log(`  [후처리] ${ticker} 실적 후 ${retStr} → timing 업데이트`);
    }
    result.push(updated);
  }

  return result;
}

/**
 * Post-processing: rename "key,Data" → "keyData" typo in regionStances objects.
 */
function normalizeRegionStances(regionStances) {
  if (!regionStances) return regionStances;
  let fixed = 0;
  const result = {};
  for (const [region, entry] of Object.entries(regionStances)) {
    if (!entry || typeof entry !== 'object') { result[region] = entry; continue; }
    const normalized = { ...entry };
    if ('key,Data' in normalized) {
      normalized.keyData = normalized['key,Data'];
      delete normalized['key,Data'];
      fixed++;
    }
    result[region] = normalized;
  }
  if (fixed > 0) console.log(`  [후처리] regionStances "key,Data" 오타 ${fixed}개 수정`);
  return result;
}

/**
 * regionStances stance-data 정합성 검증 (2026-05-25 신설).
 *
 * 사건: india "4w -2.4%, 1w +0.8%" 인데 stance="bullish" thesis="경제 성장 기대".
 * 4주 수익률 음수인데 강세 단언은 데이터-thesis 모순.
 *
 * 룰:
 *   4w ≤ -2%  →  stance="bullish" 면 "neutral" 강등 (thesis 에 (...) 데이터 유지)
 *   4w ≥ +5%  →  stance="bearish" 면 "neutral" 승격
 *   (4w 만 우선 — 1w 노이즈 가능, monthly 트렌드가 stance 결정에 더 적절)
 */
function reconcileRegionStanceWithData(regionStances) {
  if (!regionStances) return regionStances;
  let adjusted = 0;
  const out = {};
  for (const [region, entry] of Object.entries(regionStances)) {
    if (!entry || typeof entry !== 'object') { out[region] = entry; continue; }
    const fixed = { ...entry };
    const m = fixed.thesis?.match(/\(\s*4w\s*([+-]?\d+\.?\d*)\s*%/i);
    if (m) {
      const w4 = parseFloat(m[1]);
      if (isFinite(w4)) {
        if (w4 <= -2 && fixed.stance === 'bullish') {
          fixed.stance = 'neutral';
          fixed.thesis = `${fixed.thesis ?? ''} | 데이터-stance 보정 (4w ${w4}%)`.trim();
          adjusted++;
          console.log(`  [후처리] regionStances ${region}: bullish→neutral (4w ${w4}% 음수)`);
        } else if (w4 >= 5 && fixed.stance === 'bearish') {
          fixed.stance = 'neutral';
          fixed.thesis = `${fixed.thesis ?? ''} | 데이터-stance 보정 (4w ${w4}%)`.trim();
          adjusted++;
          console.log(`  [후처리] regionStances ${region}: bearish→neutral (4w ${w4}% 양수)`);
        }
      }
    }
    out[region] = fixed;
  }
  if (adjusted > 0) console.log(`  [후처리] regionStances 정합성 보정: ${adjusted}건`);
  return out;
}

/**
 * Post-processing: append signal data to rationales that are under 80 chars.
 * Fills all portfolio items, not just duplicates.
 */
function enrichRationales(portfolioItems, signalDigest, locale = 'ko') {
  const isEn = !['ko', 'ja', 'zh-CN', 'zh-TW', 'zh'].includes(locale);
  let enriched = 0;
  for (const item of portfolioItems) {
    if ((item.rationale ?? '').length >= 80) continue;
    const sig = signalDigest.get(item.ticker);
    if (!sig) continue;
    const parts = [];
    if (sig.insider && sig.insider.buys >= 2) {
      parts.push(isEn
        ? `insider ${sig.insider.buys}x buy $${Math.round(sig.insider.totalUsd / 1000)}K`
        : `내부자 ${sig.insider.buys}건 매수 $${Math.round(sig.insider.totalUsd / 1000)}K`);
    }
    if (sig.fin?.yoy) parts.push(isEn ? `rev ${sig.fin.yoy} YoY` : `매출 ${sig.fin.yoy} YoY`);
    if (sig.fin?.margin) parts.push(isEn ? `op mgn ${sig.fin.margin}%` : `영업이익률 ${sig.fin.margin}%`);
    if (sig.squeeze > 0) parts.push(`squeeze ${sig.squeeze}`);  // 2026-06-14 (ChatGPT): squeeze 0 = 비신호 제외
    if (sig.tech) parts.push(sig.tech);
    if (parts.length === 0) continue;
    const append = parts.slice(0, 3).join(', ');
    item.rationale = item.rationale ? `${item.rationale} | ${append}` : append;
    enriched++;
  }
  if (enriched > 0) console.log(`  [후처리] rationale 보강: ${enriched}개`);
  return portfolioItems;
}

/**
 * 2026-06-06: 거시 급락 조기경보 composite (사용자 "급락 데이터로 예측 힘들었나").
 *   신용/변동성/금리커브/심리/FX/고용 선행지표를 결정론적 score 화 → LLM riskLevel 보완.
 *   "endpoint alive ≠ 위험 감지" 처럼 데이터는 있는데 composite 가 없던 사각지대 해소.
 */
function computeMacroEarlyWarning(ctxRaw, fx = {}, extras = {}) {
  const ind = ctxRaw?.macro?.indicators ?? [];
  const get = (ids) => ind.find(i => ids.includes(i.id));
  let score = 0; const drivers = [];
  const add = (pts, msg) => { score += pts; drivers.push(msg); };
  // 1. 신용 스프레드 — 확대(전분기 대비) 또는 절대 고위험
  const hy = get(['hy_spread', 'hy_oas']);
  if (hy?.actual != null) {
    if (hy.previous != null && hy.actual > hy.previous + 0.5) add(20, `HY신용 스프레드 확대 ${hy.previous}→${hy.actual}%`);
    if (hy.actual >= 5) add(20, `HY스프레드 ${hy.actual}% 절대고위험`);
    else if (hy.actual >= 4) add(10, `HY스프레드 ${hy.actual}% 경계`);
  }
  const ig = get(['ig_spread', 'ig_oas']);
  if (ig?.actual != null && ig.previous != null && ig.actual > ig.previous + 0.2) add(10, `IG신용 확대 ${ig.previous}→${ig.actual}%`);
  // 2. VIX — 2026-06-12 fix: /api/volatility 응답 필드는 `.vix` (이전 `.score` 는 존재하지 않는
  //   필드 → 6/5 VIX +40% 급등에도 항상 null로 침묵. .score 가 있었어도 0-100 합성점수라 오스케일).
  const vix = get(['vix'])?.actual ?? ctxRaw?.volatility?.vix;
  if (vix != null) { if (vix >= 30) add(25, `VIX ${vix} 패닉`); else if (vix >= 25) add(15, `VIX ${vix} 급등`); else if (vix >= 20) add(8, `VIX ${vix} 경계`); }
  // 2c. VIX 기간구조 + VVIX (2026-06-12 신설) — 스냅샷 백테스트: 6/5 폭락은 쇼크형이라 선행 못함
  //   (6/5 장전까지 contango), 단 6/6~6/11 역전 지속 = "스트레스 진행 중" 확인 신호로 유효.
  const vol = ctxRaw?.volatility;
  if (vol?.vxst != null && vol?.vix != null && vol.vxst > vol.vix) {
    add(12, `VIX 기간구조 역전(VXST ${(+vol.vxst).toFixed(1)}>VIX ${(+vol.vix).toFixed(1)}) — 단기 스트레스 지속`);
  } else if (vol?.regime === 'backwardation') {
    add(12, `VIX 선물 백워데이션 — 스트레스 구간`);
  }
  if (vol?.vvix != null && vol.vvix >= 110) add(8, `VVIX ${Math.round(vol.vvix)} — 변동성의 변동성 고조`);
  // 2b. 지수 모멘텀 (2026-06-12 신설) — capital-flows 주식군 1주 수익률. 6/5~6/10 급락(-4~-12%)에
  //   가격 기반 입력이 전무해 score 0 이던 결함. 폭락 "예측"은 불가해도 "진행 감지"는 필수.
  const eqAssets = (ctxRaw?.capital?.assets ?? []).filter(a => ['us-stocks', 'us-tech', 'em-stocks', 'eu-stocks'].includes(a.id) && typeof a.ret1w === 'number');
  if (eqAssets.length) {
    const worst = eqAssets.reduce((m, a) => (a.ret1w < m.ret1w ? a : m));
    if (worst.ret1w <= -7) add(25, `${worst.label ?? worst.id} 1주 ${worst.ret1w}% 폭락`);
    else if (worst.ret1w <= -4) add(15, `${worst.label ?? worst.id} 1주 ${worst.ret1w}% 급락`);
    else if (worst.ret1w <= -2.5) add(8, `${worst.label ?? worst.id} 1주 ${worst.ret1w}% 하락`);
  }
  // 3. 금리커브 역전 (10-2)
  const y10 = get(['us10y', 'yield_10y', 'dgs10'])?.actual, y2 = get(['us2y', 'yield_2y', 'dgs2'])?.actual;
  if (y10 != null && y2 != null) { const sp = y10 - y2; if (sp < 0) add(18, `장단기금리 역전 ${sp.toFixed(2)}%p`); else if (sp < 0.2) add(8, `금리커브 평탄 ${sp.toFixed(2)}%p`); }
  // 4. 심리 극단 (탐욕 반전 / 공포 capitulation)
    // 2026-08-22: `?? ctxRaw?.fearGreed?.us?.score` 폴백 제거. fearGreed 섹션에 `us` 키가 없다
    //   (실측 14키: dataQuality·…·prevScore·score·source·trend). 1차 경로가 죽어도 이 폴백은
    //   똑같이 undefined 다 — 작동하지 않는 안전망은 코드를 실제보다 견고해 보이게 만든다.
    const fgScore = (ctxRaw?.fearGreed ?? ctxRaw?.fear_greed)?.score ?? null;
  if (fgScore != null) {
    if (fgScore >= 80) add(15, `F&G ${fgScore} 극단탐욕(반전위험)`); else if (fgScore <= 20) add(10, `F&G ${fgScore} 극단공포`);
    // 4b. F&G 급랭 (2026-06-12 신설) — 절대 임계(≤20)만으론 42→27 급랭(4일)을 못 봄. 변화 속도 반영.
    const prev = extras.prevFgScore;
    if (typeof prev === 'number' && prev - fgScore >= 15) add(12, `F&G 급랭 ${prev}→${fgScore} (심리 이탈 가속)`);
  }
  // 5. FX 스트레스 (원화/DXY 급변)
  if (fx.usdkrwChg != null && Math.abs(fx.usdkrwChg) >= 2) add(15, `USD/KRW ${fx.usdkrwChg > 0 ? '+' : ''}${fx.usdkrwChg}% 급변(자본유출 압력)`);
  // 6. 고용 둔화 (jobless claims 상승 surprise) + PMI 위축
  const jc = get(['jobless_claims', 'initial_claims']);
  if (jc?.actual != null && jc.previous != null && jc.actual > jc.previous && jc.surprise === 'miss') add(10, `신규실업수당 증가 ${jc.previous}→${jc.actual}K`);
  const pmi = get(['ism_pmi', 'ism_manufacturing']);
  if (pmi?.actual != null && pmi.actual < 48) add(10, `ISM PMI ${pmi.actual} 위축`);
  score = Math.min(100, score);
  const level = score >= 70 ? 'severe' : score >= 45 ? 'high' : score >= 25 ? 'elevated' : 'low';
  return { score, level, drivers, asOf: new Date().toISOString() };
}

// 2026-06-12: 반등관찰(상승 신호) — 사용자 "위험신호나 상승신호 예측". 결정론 3조건 중 2+ 면 'watch':
//   ① 심리 공포(F&G≤30) ② 최근 급락 흔적(주식군 1주 ≤-4%) ③ VIX 기간구조 정상화(VXST<VIX 인데
//   VIX 는 아직 ≥18 = 스트레스 피크아웃 진행). 매수 단정 아님 — 과매도 반등 "관찰" 신호.
//   (6/9 KOSPI +8.2% 류 반등의 사후 백테스트는 6/7~6/11 머신다운으로 스냅샷 부재 — 보수적 watch 만)
function computeReboundWatch(ctxRaw) {
  const drivers = [];
  const fg = (ctxRaw?.fearGreed ?? ctxRaw?.fear_greed)?.score ?? null;
  if (fg != null && fg <= 30) drivers.push(`F&G ${fg} 공포 구간`);
  const eq = (ctxRaw?.capital?.assets ?? []).filter(a => ['us-stocks', 'us-tech', 'em-stocks', 'eu-stocks'].includes(a.id) && typeof a.ret1w === 'number');
  if (eq.length) {
    const worst = eq.reduce((m, a) => (a.ret1w < m.ret1w ? a : m));
    if (worst.ret1w <= -4) drivers.push(`${worst.label ?? worst.id} 1주 ${worst.ret1w}% 과매도권`);
  }
  const vol = ctxRaw?.volatility;
  if (vol?.vxst != null && vol?.vix != null && vol.vxst < vol.vix && vol.vix >= 18) {
    drivers.push(`VIX 기간구조 정상화(VXST<VIX, VIX ${(+vol.vix).toFixed(1)}) — 스트레스 피크아웃 가능`);
  }
  return { level: drivers.length >= 2 ? 'watch' : 'none', drivers, asOf: new Date().toISOString() };
}

// ── 2026-06-16: 실시간 지수 레벨 블록 (서술형 환각 fix — KOSPI 2,780 등 기억기반 레벨 창작 차단) ─
//   프롬프트가 실제 지수 *레벨*(KOSPI/KOSDAQ/S&P/Nasdaq/VIX)을 가진 적이 없어 3B 모델이 train-memory
//   값(예 KOSPI 2,780)을 인용. 현재 봉(level)+전일대비 %를 라이브 Yahoo 로 fetch → [Index Levels]
//   블록 1줄. 결측 지수는 *그 줄에서 생략*(plumbing 창작 금지). 매크로·내러티브 양 프롬프트에 주입.
async function buildIndexLevelsBlock() {
  const fetchLast2 = async (sym) => {
    try {
      // range=5d 로 최근 봉 2개만 — 일봉(1d). 전일/금일 close 로 % 산출(라이브 우선).
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=5d`;
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(12000) });
      if (!res.ok) return null;
      const r = (await res.json())?.chart?.result?.[0];
      // ★2026-07-08 (noon "등락 0.0% 정체" 사건): 5d 일봉의 마지막 봉은 *오늘 진행중 봉*이라, 그 뒤에
      //   live 를 push 하면 prev=오늘봉 → 장이 열린 날은 전일대비가 항상 ~0.0%. KOSDAQ -3.9% 급락일에
      //   "정체·bullish" 서사가 생성됨(게이트가 차단). prev 는 반드시 *다른 거래일* 봉에서 취한다.
      const rawCloses = r?.indicators?.quote?.[0]?.close ?? [];
      const rawTs = r?.timestamp ?? [];
      const bars = [];
      for (let i = 0; i < rawTs.length; i++) if (rawCloses[i] != null && rawCloses[i] > 0) bars.push({ t: rawTs[i], c: rawCloses[i] });
      if (!bars.length) return null;
      const live = r?.meta?.regularMarketPrice;
      const cur = (live != null && live > 0) ? live : bars[bars.length - 1].c;
      // 마지막 봉이 현 세션(라이브와 같은 거래일)이면 그 이전 봉이 전일 — 거래소 tz(gmtoffset)로 날짜 비교.
      const off = (r?.meta?.gmtoffset ?? 0) * 1000;
      const dayOf = (sec) => Math.floor((sec * 1000 + off) / 86400000);
      const liveDay = r?.meta?.regularMarketTime ? dayOf(r.meta.regularMarketTime) : dayOf(bars[bars.length - 1].t);
      const prevBar = liveDay > dayOf(bars[bars.length - 1].t)
        ? bars[bars.length - 1]                                  // 오늘 봉 미생성(세션 직전) — 마지막 봉이 전일
        : (bars.length >= 2 ? bars[bars.length - 2] : null);     // 마지막 봉=오늘 — 그 이전 봉이 전일
      const chgPct = prevBar ? (cur / prevBar.c - 1) * 100 : null;
      return { cur, chgPct };
    } catch { return null; }
  };
  // 라벨·심볼·소수자리(레벨 표기). 결측은 omit.
  const specs = [
    ['KOSPI', '^KS11', 0], ['KOSDAQ', '^KQ11', 1], ['S&P500', '^GSPC', 0],
    ['Nasdaq', '^IXIC', 0], ['VIX', '^VIX', 1],
  ];
  const results = await Promise.all(specs.map(([, sym]) => fetchLast2(sym)));
  const parts = [];
  const missing = [];   // 2026-06-17: 결측 지수 — silent omit 대신 *명시적 금지*로 환각 차단
  const map = {};  // 2026-06-16: 구조화 등락% — narrative-fix 가 내러티브 지수등락 환각 대조에 사용
  // 2026-08-23: 절대레벨도 함께 돌려준다. 종전엔 등락%만 있어서 후처리가 내러티브의 지수레벨을
  //   실측과 대조할 수 없었고, 그래서 KOSPI 콤마값을 **무조건 지웠다**(맞는 값까지).
  const levels = {};
  for (let i = 0; i < specs.length; i++) {
    const r = results[i];
    const [label, , dec] = specs[i];
    if (!r) { missing.push(label); continue; }  // 결측 지수
    const lvl = r.cur.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
    const chg = r.chgPct != null ? ` (${r.chgPct >= 0 ? '+' : ''}${r.chgPct.toFixed(1)}%)` : '';
    parts.push(`${label} ${lvl}${chg}`);
    if (r.chgPct != null) map[label] = r.chgPct;
    levels[label] = r.cur;
  }
  let text = parts.length ? parts.join(', ') : '';
  // 2026-06-17 (사용자가 글씨 정독해 catch한 "KOSPI 8,864" 환각): ^KS11 등 결측 지수를 그냥 생략하면 3B 가
  //   기억기반 절대값을 창작(8,864). silent omit < 명시적 negative 지시. 결측 지수는 절대 레벨 금지를 못박는다.
  // 2026-07-01 (finance 모델 전환 후 "KOSPI 8,421" 류 재발 — train-anchoring 이 기존 결측-only 지시를 우회):
  //   지수가 available 이어도 모델이 콤마형 절대값을 창작 → sanitizer 가 매번 strip. 전역 리마인더로 상향.
  // 2026-08-27: 표기 규칙을 함께 알린다. 실측(7일 95건 분해)에서 '컨'→'콘' 정규화가 21건으로
  //   단일 최대였는데, 모델은 우리 선호 표기를 들은 적이 없었다. 후처리가 매번 고치고 그걸
  //   결함으로 적재해 프롬프트에 '반복 금지' 로 주입하던 구조 — 지수레벨 사건과 같다.
  //   목록은 정규화기(narrative-fix)와 같은 상수에서 나온다. 여기 따로 박으면 갈린다.
  if (text) text += ` | ${canonicalTermGlossary()}`;
  if (text) text += ` | ※지수 절대레벨은 위 [Index Levels] 수치만 그대로 인용하라. 그 외 콤마형 절대값(N,NNN)을 절대 창작·추정 금지(train-memory 앵커링 환각).`;
  if (missing.length) text += `${text ? ' | ' : ''}⚠️ ${missing.join('/')} 절대 지수레벨 미가용(데이터 없음) — 이 지수들의 *절대 포인트 숫자를 절대 적지 말 것*(콤마형 레벨 금지). 오직 상대지표(전일대비%·200일선 대비%·20일 변화%·고점대비%)로만 서술하라.`;
  return { text, map, levels };
}

// ── 2026-06-12: 종합 판정 엔진 (사용자 "하락 전조·상승 전조·공포 매수·구루 방식·과거 유사상황
//    다 고려해서 관망/매수/중립 결정") — 전부 결정론(LLM 무관). ─────────────────────────────
//
// [1] 과거 유사국면: ^GSPC+^VIX 전체 히스토리(1990~)를 매 발간 라이브 fetch, 현재 지문
//     (VIX·고점대비 낙폭·20일 수익률)과 유사한 과거 시점을 찾아 그 후 1/3/6개월 실측 수익률 산출.
//     하드코딩 사례표 금지(기억 기반 수치 = 환각 위험) — 데이터에서 직접 계산.
async function computeHistoricalAnalog(ctxRaw) {
  const hist = async (sym) => {
    // range=max 는 일봉 무시하고 월봉 반환 (스모크 실측 168개) — period1/period2 명시 필수.
    const p1 = Math.floor(Date.UTC(1990, 0, 1) / 1000), p2 = Math.floor(Date.now() / 1000);
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&period1=${p1}&period2=${p2}`;
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const r = (await res.json())?.chart?.result?.[0];
    if (!r?.timestamp) return null;
    const closes = r.indicators?.quote?.[0]?.close ?? [];
    const out = [];
    for (let i = 0; i < r.timestamp.length; i++) {
      if (closes[i] != null && closes[i] > 0) out.push({ d: new Date(r.timestamp[i] * 1000).toISOString().slice(0, 10), c: closes[i] });
    }
    return out;
  };
  try {
    // 2026-06-14 다요인 확장(사용자 "거시·미시 다 조합"): 가격/변동성 3지문 → 거시 추가(10Y 금리·
    //   수익률곡선 기울기·금리 3개월 모멘텀). ^TNX(10Y)/^IRX(13주)는 Yahoo 장기 이력(1990↑) 보유 →
    //   과거 국면 매칭에 사용 가능. (신용스프레드·F&G 는 장기 이력 부재 → 현재상태 overlay 로만 활용.)
    const [spx, vix, kospi, tnx, irx] = await Promise.all([hist('^GSPC'), hist('^VIX'), hist('^KS11'), hist('^TNX').catch(() => null), hist('^IRX').catch(() => null)]);
    if (!spx?.length || !vix?.length) return null;
    const tnxByDate = new Map((tnx ?? []).map(p => [p.d, p.c]));
    const irxByDate = new Map((irx ?? []).map(p => [p.d, p.c]));
    const haveMacro = tnxByDate.size > 500 && irxByDate.size > 500;
    // 2026-06-13: KR 차원 — breadth 블록 뒤에서 계산(med/curMonth 의존). US 와 동일 깊이(추세+계절성+
    //   유사국면+breadth) 부여 — 사용자 "us랑 kr 왤케 달라? kr 부실". 전부 동적(라이브 Yahoo).
    let kr = null;
    const vixByDate = new Map(vix.map(p => [p.d, p.c]));
    // 시계열 지표: 고점대비 낙폭(252d trailing) + 20일 수익률 + (거시) 10Y 금리·수익률곡선 기울기, VIX 정렬
    const rows = [];
    for (let i = 252; i < spx.length; i++) {
      const v = vixByDate.get(spx[i].d);
      if (v == null) continue;
      let hi = 0; for (let j = i - 252; j <= i; j++) if (spx[j].c > hi) hi = spx[j].c;
      const ty = tnxByDate.get(spx[i].d);            // 10Y 금리 (%)
      const bill = irxByDate.get(spx[i].d);          // 13주 T-bill (%)
      rows.push({
        i, d: spx[i].d, c: spx[i].c, vix: v,
        dd: (spx[i].c / hi - 1) * 100,
        r20: i >= 20 ? (spx[i].c / spx[i - 20].c - 1) * 100 : 0,
        ty: ty != null ? ty : null,
        slope: (ty != null && bill != null) ? (ty - bill) : null,  // 10Y−13wk (수익률곡선 기울기; 음수=역전)
      });
    }
    if (rows.length < 500) return null;
    // 금리 3개월(≈63행) 모멘텀 — 같은 rows 배열에서 lookback
    for (let k = 0; k < rows.length; k++) {
      const prev = rows[k - 63];
      rows[k].tyChg3m = (rows[k].ty != null && prev?.ty != null) ? +(rows[k].ty - prev.ty).toFixed(2) : null;
    }
    const now = rows[rows.length - 1];
    // 현재값은 라이브 우선 (Yahoo 마지막 봉이 전일일 수 있음)
    const liveVix = ctxRaw?.volatility?.vix;
    const fp = {
      vix: liveVix != null ? +liveVix : now.vix, dd: now.dd, r20: now.r20,
      ty: now.ty, slope: now.slope, tyChg3m: now.tyChg3m,
    };
    // ── 다요인 가중 거리 매칭 (hard AND-게이트 → 정규화 가중 유클리드). 거시값 결측 행은 해당 차원 skip.
    //   scale=대략적 표준편차, weight=차원 중요도(가격/변동성 우위, 거시 보조). 임계는 적응형(매칭 8건 목표).
    const DIMS = haveMacro
      ? [['vix', 7, 1.0], ['dd', 6, 1.0], ['r20', 5, 0.9], ['ty', 1.5, 0.7], ['slope', 1.0, 0.7], ['tyChg3m', 1.0, 0.6]]
      : [['vix', 7, 1.0], ['dd', 6, 1.0], ['r20', 5, 0.9]];
    const distOf = (r) => {
      let sumSq = 0, wSq = 0;
      for (const [key, scale, w] of DIMS) {
        if (fp[key] == null || r[key] == null) continue;          // 결측 차원 제외(가중 정규화로 보정)
        const z = ((r[key] - fp[key]) / scale) * w;
        sumSq += z * z; wSq += w * w;
      }
      return wSq > 0 ? Math.sqrt(sumSq / wSq) : Infinity;           // 차원수 무관 비교 위해 weight 정규화
    };
    const buildEpisodes = (thresh) => {
      const eps = []; let lastIdx = -9999;
      for (const r of rows) {
        if (r.i >= rows[rows.length - 1].i - 126) break;          // 최근 6개월 제외(forward 미완성)
        if (r.i - lastIdx < 21) continue;                         // 같은 국면 중복 제거(에피소드화)
        if (distOf(r) > thresh) continue;
        const at = (k) => { const f = spx[r.i + k]; return f ? (f.c / r.c - 1) * 100 : null; };
        const f1 = at(21), f3 = at(63), f6 = at(126);
        if (f3 == null) continue;
        eps.push({ date: r.d, dist: +distOf(r).toFixed(2), fwd1m: f1 != null ? +f1.toFixed(1) : null, fwd3m: +f3.toFixed(1), fwd6m: f6 != null ? +f6.toFixed(1) : null });
        lastIdx = r.i;
      }
      return eps;
    };
    // 적응형 임계: 좁게 시작해 8건 미만이면 단계적 완화 (과적합 방지 + 항상 표본 확보)
    let episodes = [], usedThresh = null;
    for (const th of [0.6, 0.85, 1.1, 1.4]) { episodes = buildEpisodes(th); usedThresh = th; if (episodes.length >= 8) break; }
    episodes.sort((a, b) => a.dist - b.dist);                      // 가까운 국면 우선
    const med = (arr) => { const s = arr.filter(x => x != null).sort((a, b) => a - b); return s.length ? +s[Math.floor(s.length / 2)].toFixed(1) : null; };
    // 2026-06-12 보강(사용자 승인 tier-1): ① 지수 추세 — SPX 200일선 위/아래 (공포매수도 장기추세
    //   위에서 성공률 높음) ② 계절성 — 현재 월의 역사적 1개월 forward 중앙값 (실측, 하드코딩 금지)
    //   ③ 시장 폭 프록시 — RSP(동일가중) vs SPX 20일 상대수익. 좁은 주도(음수) = 취약 신호.
    const last = spx[spx.length - 1];
    let sma200 = null;
    if (spx.length >= 200) { let s = 0; for (let j = spx.length - 200; j < spx.length; j++) s += spx[j].c; sma200 = s / 200; }
    const trend = sma200 ? { above200: last.c > sma200, distPct: +((last.c / sma200 - 1) * 100).toFixed(1) } : null;
    const curMonth = new Date().getUTCMonth();
    const seasonFwd = [];
    for (let i = 0; i + 21 < spx.length; i += 5) {
      if (new Date(spx[i].d).getUTCMonth() === curMonth) seasonFwd.push((spx[i + 21].c / spx[i].c - 1) * 100);
    }
    const seasonality = seasonFwd.length >= 30 ? { month: curMonth + 1, med1m: med(seasonFwd), n: seasonFwd.length } : null;
    let breadth = null;
    try {
      const rsp = await hist('RSP');
      if (rsp?.length > 21) {
        const r20rsp = (rsp[rsp.length - 1].c / rsp[rsp.length - 21].c - 1) * 100;
        const r20spx = (spx[spx.length - 1].c / spx[spx.length - 21].c - 1) * 100;
        breadth = { divergencePp: +(r20rsp - r20spx).toFixed(1) };  // 음수 = 소수 대형주 주도(취약)
      }
    } catch { /* breadth 미산출 — non-fatal */ }
    // ── KR 차원: US 와 동일 깊이 (추세 + 계절성 + 유사국면 + breadth), 전부 동적 ───────────────
    if (kospi?.length > 260) {
      const lastK = kospi[kospi.length - 1];
      let hiK = 0; for (let j = kospi.length - 253; j < kospi.length; j++) if (kospi[j].c > hiK) hiK = kospi[j].c;
      let sK = 0; for (let j = kospi.length - 200; j < kospi.length; j++) sK += kospi[j].c;
      const smaK = sK / 200;
      // KR 계절성 — KOSPI 현재 월 1개월 forward 중앙값 (US seasonality 와 동일 알고리즘, 실측)
      const ksSeasonFwd = [];
      for (let i = 0; i + 21 < kospi.length; i += 5) {
        if (new Date(kospi[i].d).getUTCMonth() === curMonth) ksSeasonFwd.push((kospi[i + 21].c / kospi[i].c - 1) * 100);
      }
      // KR 과거 유사국면 — KOSPI 낙폭(252d)+20일 지문 → 3개월 forward 중앙값·상승확률.
      //   KR 은 VIX 등가 라이브 인덱스 부재 → 낙폭+모멘텀 2지문으로 매칭(US 는 VIX 포함 3지문).
      const ksRows = [];
      for (let i = 252; i < kospi.length; i++) {
        let hi = 0; for (let j = i - 252; j <= i; j++) if (kospi[j].c > hi) hi = kospi[j].c;
        ksRows.push({ i, dd: (kospi[i].c / hi - 1) * 100, r20: i >= 20 ? (kospi[i].c / kospi[i - 20].c - 1) * 100 : 0 });
      }
      const ksNow = ksRows[ksRows.length - 1];
      const ksEp = [];
      let lk = -9999;
      for (const r of ksRows) {
        if (r.i >= ksRows[ksRows.length - 1].i - 126) break;
        if (r.i - lk < 21) continue;
        if (Math.abs(r.dd - ksNow.dd) > 4 || Math.abs(r.r20 - ksNow.r20) > 5) continue;
        const f = kospi[r.i + 63];
        if (!f) continue;
        ksEp.push((f.c / kospi[r.i].c - 1) * 100);
        lk = r.i;
      }
      // KR breadth — KOSDAQ(^KQ11) vs KOSPI 20일 상대수익 (중소형주 상대 강도 — 종목 비율로 잰 시장 폭은 market-breadth).
      let krBreadth = null;
      try {
        const kq = await hist('^KQ11');
        if (kq?.length > 21) {
          const r20kq = (kq[kq.length - 1].c / kq[kq.length - 21].c - 1) * 100;
          const r20ks = (lastK.c / kospi[kospi.length - 21].c - 1) * 100;
          krBreadth = { divergencePp: +(r20kq - r20ks).toFixed(1) };  // 양수 = KOSDAQ(중소형주) 상대 강세
        }
      } catch { /* non-fatal */ }
      // 2026-10-15: 전날 밤 SOX → 다음 KR 장 꼬리위험. 판정 거부권 입력(kr-verdict.test 머리말 — 10/15 KOSPI -8% 날 아침판이 accumulate 였다).
      //   그 밤이 이미 KR 봉에 반영된 회차(장중·장후)면 null.
      let krOvernight = null;
      try { const sx = await hist('^SOX'); if (sx?.length > 300) krOvernight = overnightTailRisk(sx, kospi); } catch { /* non-fatal */ }
      kr = {
        overnight: krOvernight,
        dd: +((lastK.c / hiK - 1) * 100).toFixed(1),
        r20: +((lastK.c / kospi[kospi.length - 21].c - 1) * 100).toFixed(1),
        above200: lastK.c > smaK,
        distPct: +((lastK.c / smaK - 1) * 100).toFixed(1),
        seasonality: ksSeasonFwd.length >= 30 ? { month: curMonth + 1, med1m: med(ksSeasonFwd), n: ksSeasonFwd.length } : null,
        analog: ksEp.length >= 5 ? { matches: ksEp.length, med3m: med(ksEp), posRate3m: Math.round(ksEp.filter(x => x > 0).length / ksEp.length * 100) } : null,
        breadth: krBreadth,
      };
    }
    // 거시 현재상태 overlay — 과거 장기이력 부재(신용스프레드·F&G)는 매칭 차원 아님, 현재 국면 해석용.
    //   computeMacroEarlyWarning 과 동일 ctxRaw 소스. UI/판정이 "지금 거시가 우호/적대인가" 표시.
    const macroContext = {
      ty10: fp.ty != null ? +fp.ty.toFixed(2) : null,              // 10Y 금리 (매칭 차원)
      curveSlopePp: fp.slope != null ? +fp.slope.toFixed(2) : null, // 수익률곡선 기울기 (매칭 차원, 음수=역전)
      rate3moChgPp: fp.tyChg3m != null ? fp.tyChg3m : null,         // 금리 3개월 변화 (매칭 차원)
      fearGreed: (ctxRaw?.fearGreed ?? ctxRaw?.fear_greed)?.score ?? null,  // 현재 overlay (미스 시 null)
        // 2026-08-22: 종전 `ctxRaw?.credit?.hyOasPct ?? ctxRaw?.creditSpread` 는 둘 다 존재하지 않는다.
        //   ctxRaw.credit 은 /api/credit-balance = **신용융자 잔고**(totalBalance·globalGdpRatio·
        //   riskCounts)이지 신용스프레드가 아니고, creditSpread 라는 섹션도 없다(실측 25섹션).
        //   즉 이 값은 개통 이래 항상 null 이었다. 읽는 척하지 않고 없음을 명시한다.
        //   HY OAS 를 쓰려면 FRED BAMLH0A0HYM2 수집이 필요하다 — 새 데이터 통합이라 여기서 안 한다.
        creditSpread: null,   // 미수집 (위 주석 참조)
    };
    const base = {
      fingerprint: {
        vix: +fp.vix.toFixed(1), drawdownPct: +fp.dd.toFixed(1), ret20d: +fp.r20.toFixed(1),
        ...(fp.ty != null ? { ty10: +fp.ty.toFixed(2) } : {}),
        ...(fp.slope != null ? { curveSlopePp: +fp.slope.toFixed(2) } : {}),
        ...(fp.tyChg3m != null ? { rate3moChgPp: fp.tyChg3m } : {}),
      },
      factorsUsed: DIMS.map(d => d[0]),                            // 매칭에 쓴 차원 (거시 포함 여부 투명화)
      matchTightness: usedThresh,                                  // 적응형 임계 (작을수록 정밀 매칭)
      macroContext, trend, seasonality, breadth, kr,
      source: haveMacro
        ? 'yahoo-^GSPC/^VIX/^TNX/^IRX/RSP/^KS11/^KQ11-1990~ (다요인 가중매칭)'
        : 'yahoo-^GSPC/^VIX/RSP/^KS11/^KQ11-1990~ (금리 결측→3지문)',
    };
    if (!episodes.length) return { matches: 0, ...base };
    return {
      matches: episodes.length,
      med1m: med(episodes.map(e => e.fwd1m)),
      med3m: med(episodes.map(e => e.fwd3m)),
      med6m: med(episodes.map(e => e.fwd6m)),
      posRate3m: Math.round(episodes.filter(e => e.fwd3m > 0).length / episodes.length * 100),
      recent: episodes.slice(0, 5),                                // 가장 가까운 유사사례 5건 (거리순, 날짜·실측)
      ...base,
    };
  } catch (e) { console.warn(`  [analog] 과거 유사국면 계산 실패: ${String(e?.message).slice(0, 60)}`); return null; }
}

// [2] 공포 매수 신호 (구루 원칙의 결정론화): F&G 공포 + 낙폭 + VIX 급등 조합 = 역발상 매수 구간.
function computeFearBuy(ctxRaw, analog) {
  const fg = (ctxRaw?.fearGreed ?? ctxRaw?.fear_greed)?.score ?? null;
  const vix = ctxRaw?.volatility?.vix != null ? +ctxRaw.volatility.vix : null;
  const dd = analog?.fingerprint?.drawdownPct ?? null;
  let score = 0; const drivers = []; const gurus = [];
  if (fg != null && fg <= 25) { score += fg <= 10 ? 3 : 2; drivers.push(`F&G ${fg} ${fg <= 10 ? '극단' : ''}공포`); }
  if (dd != null && dd <= -5) { score += dd <= -10 ? 2 : 1; drivers.push(`S&P 고점대비 ${dd.toFixed(1)}% 낙폭`); }
  if (vix != null && vix >= 25) { score += vix >= 35 ? 2 : 1; drivers.push(`VIX ${vix} 급등(프리미엄 과대)`); }
  if (score >= 3) {
    gurus.push('버핏: 남들이 두려워할 때 탐욕스럽게', '템플턴: 비관 극대점이 최적 매수점');
    if (vix != null && vix >= 35) gurus.push('하워드 막스: 사이클 극단에서 역발상');
  }
  return { score, active: score >= 3, drivers, gurus };
}

// [3] 종합 판정: 하락전조(earlyWarning) vs 상승전조(reboundWatch) vs 공포매수 vs 과거 유사국면
//     → 매수 확대 / 분할 매수 / 중립(매수 준비) / 중립 / 관망 / 방어. 사용자 "수익 내는 방향으로
//     더 노력" — 근거가 받쳐주면 중립 디폴트 대신 기회 쪽으로 기우는 룰셋.
function computeMarketVerdict(earlyWarning, reboundWatch, fearBuy, analog, ctxRaw) {
  const fg = (ctxRaw?.fearGreed ?? ctxRaw?.fear_greed)?.score ?? null;
  const reasons = [];
  // 2026-06-13: 사용자 "US, KR 분리" — 각 근거에 region 태그(global/us/kr). reasonRegions 는
  //   reasons 와 1:1 평행 배열(문자열 미변경 → 번역/probe 무영향). ReportPage 가 region 별 그룹 렌더.
  const regions = [];
  const add = (text, region) => { reasons.push(text); regions.push(region); };
  // 유사국면 판단기준 명시(사용자 "판단기준 설명 빈약") — 현재 지문(다요인) + 매칭방법 + 결과를 한 문장에.
  const analogLine = (() => {
    if (!analog?.matches) return null;
    const f = analog.fingerprint ?? {};
    const fp = [`VIX ${f.vix}`, `고점대비 ${f.drawdownPct}%`, f.ret20d != null ? `20일 ${f.ret20d > 0 ? '+' : ''}${f.ret20d}%` : null,
      f.ty10 != null ? `10Y ${f.ty10}%` : null, f.curveSlopePp != null ? `금리커브 ${f.curveSlopePp}p` : null].filter(Boolean).join('·');
    const nf = analog.factorsUsed?.length ?? 3;
    return `과거 유사국면 ${analog.matches}회 — 현재 지문(${fp})을 1990년 이후 전 영업일과 ${nf}요인 가중거리로 비교해 가장 가까운 국면들: 3개월 후 중앙값 ${analog.med3m > 0 ? '+' : ''}${analog.med3m}% · 상승확률 ${analog.posRate3m}%`;
  })();
  let verdict;
  if (earlyWarning.level === 'severe') {
    verdict = 'defensive';
    add(`하락 전조 심각(경보 ${earlyWarning.score}): ${earlyWarning.drivers.slice(0, 3).join(' · ')}`, 'global');
  } else if (earlyWarning.level === 'high') {
    verdict = 'wait';
    add(`하락 전조 고조(경보 ${earlyWarning.score}) — 신규 진입 보류`, 'global');
  } else if (fearBuy.score >= 4) {
    verdict = 'buy_dip';
    add(`공포 매수 구간: ${fearBuy.drivers.join(' · ')}`, 'global');
    for (const g of fearBuy.gurus.slice(0, 2)) add(g, 'global');
  } else if (fearBuy.active && reboundWatch.level === 'watch') {
    verdict = 'accumulate';
    add(`공포 신호(${fearBuy.drivers.join('·')}) + 반등 관찰(${reboundWatch.drivers.length}조건) 동시 충족 — 분할 매수`, 'global');
  } else if (reboundWatch.level === 'watch' && analog?.matches >= 5 && analog.med3m >= 4 && analog.posRate3m >= 65) {
    verdict = 'accumulate';
    add(`상승 전조 관찰(${reboundWatch.drivers.slice(0, 2).join(' · ')}) + 과거 유사국면 우호적`, 'global');
  } else if (earlyWarning.level === 'elevated') {
    verdict = 'wait';
    add(`경보 상승 구간(${earlyWarning.score}) — ${earlyWarning.drivers.slice(0, 2).join(' · ')}`, 'global');
  } else if (analog?.matches >= 5 && analog.med3m >= 4 && fg != null && fg <= 50) {
    verdict = 'neutral_ready';
    add(`심리 비과열(F&G ${fg}) + 과거 유사국면 3개월 기대 양호 — 조정 시 매수 준비`, 'global');
  } else if (analog?.matches >= 5 && analog.med3m <= -2) {
    verdict = 'wait';
    add(`과거 유사국면의 3개월 기대수익 음수 — 보수적 접근`, 'global');
  } else {
    verdict = 'neutral';
    add('하락·상승 전조 모두 뚜렷하지 않음 — 기존 포지션 유지', 'global');
  }
  // 2026-06-12 tier-1 보정(사용자 승인): 지수 추세·시장 폭·안전자산 동시이동으로 한 단계 가감.
  const downgrade = { buy_dip: 'accumulate', accumulate: 'neutral_ready', neutral_ready: 'neutral' };
  if (analog?.trend && !analog.trend.above200 && (verdict === 'buy_dip' || verdict === 'accumulate')) {
    verdict = downgrade[verdict];
    add(`S&P500 200일선 아래(${analog.trend.distPct}%) — 장기 추세 미회복, 매수 강도 한 단계 하향`, 'us');
  } else if (analog?.trend?.above200 && (verdict === 'buy_dip' || verdict === 'accumulate')) {
    add(`S&P500 200일선 위(+${analog.trend.distPct}%) — 장기 추세 유효 (공포매수 성공률 우호 조건)`, 'us');
  }
  if (analog?.breadth?.divergencePp != null) {
    if (analog.breadth.divergencePp <= -1.5) {
      add(`시장 폭 취약: 동일가중(RSP)이 시총가중 대비 20일 ${analog.breadth.divergencePp}%p 열위 — 소수 대형주 주도`, 'us');
      if (verdict === 'neutral_ready') verdict = 'neutral';
    } else if (analog.breadth.divergencePp >= 1.5) {
      add(`시장 폭 양호: 동일가중이 +${analog.breadth.divergencePp}%p 우위 — 광범위 참여`, 'us');
    }
  }
  {
    const assets = ctxRaw?.capital?.assets ?? [];
    const aw = (id) => { const a = assets.find(x => x.id === id); return typeof a?.ret1w === 'number' ? a.ret1w : null; };
    const gold = aw('gold'), tlt = aw('us-bonds-lt');
    const eqW = assets.filter(a => ['us-stocks', 'us-tech', 'em-stocks', 'eu-stocks'].includes(a.id) && typeof a.ret1w === 'number');
    const eqWorst = eqW.length ? Math.min(...eqW.map(a => a.ret1w)) : null;
    if (gold != null && tlt != null && eqWorst != null && gold >= 1 && tlt >= 0.5 && eqWorst <= -1) {
      add(`안전자산 동시 유입(금 +${gold}% · 장기채 +${tlt}% · 주식 ${eqWorst}%) — risk-off 진행 중`, 'global');
      if (verdict in downgrade) verdict = downgrade[verdict];
    }
  }
  if (analog?.seasonality) add(`S&P500 계절성(${analog.seasonality.month}월, 1990~ ${analog.seasonality.n}표본): 1개월 forward 중앙값 ${analog.seasonality.med1m > 0 ? '+' : ''}${analog.seasonality.med1m}%`, 'us');
  if (analogLine) add(analogLine, 'us');
  // 2026-06-13: KR 종합 판단 *별도 박스* (사용자 "아예 다른 박스로, 종합판단도 따로"). KR 신호 +
  //   글로벌 거시 게이트로 독립 stance 산출 — US 판정과 분리. krVerdict.reasons 는 자체 배열.
  const krVerdict = computeKrVerdict(analog?.kr, earlyWarning);
  // 검증체계(2026-06-13): region 누락/desync 자동 포착 — add() 우회 reasons.push() 직접 시 길이 어긋남
  //   → flat fallback 으로 회귀 silent. 여기서 warn. (US 박스 내부 global/us 서브그룹용)
  if (reasons.length !== regions.length) console.warn(`  [verdict] ⚠️ reasons(${reasons.length})≠reasonRegions(${regions.length}) — add() 우회 의심`);
  const badRegion = regions.find(r => !['global', 'us'].includes(r));
  if (badRegion) console.warn(`  [verdict] ⚠️ 미지정 region '${badRegion}' — KR 은 krVerdict 로 분리됨, main 은 global/us 만`);
  return { verdict, reasons, reasonRegions: regions, krVerdict, fearBuy: { score: fearBuy.score, active: fearBuy.active }, analog, asOf: new Date().toISOString(), source: 'deterministic' };
}

// 2026-06-13: KR 독립 종합 판단 (별도 박스). KOSPI 추세/breadth/계절성/유사국면 + 글로벌 거시 게이트.
//   US 와 동일 tier(defensive/wait/neutral/neutral_ready/accumulate/buy_dip), 전부 동적 KOSPI/KOSDAQ 실측.
// 2026-10-15: computeKrVerdict 는 lib/kr-verdict.mjs 로 옮겼다(시험할 수 있게 + 전날 밤 SOX 거부권). kr-verdict.test.mjs.

/**
 * 2026-06-06: whitelist validator (ChatGPT D1) — fundamentalBasis/catalysts/rationale/riskNote 의 모든
 *   %·x 숫자가 grounded(sig 실값/계산/구조필드)인지 검증, whitelist 밖 = 환각 → clause strip.
 *   *발간 직전 최종 게이트*에서 호출(rotation/pool 추가 종목까지 커버). 단일 함수(DRY — 산재 금지).
 */
function validateGroundedNumbers(portfolio, signalDigest, livePrices) {
  // 2026-06-14 (ChatGPT D0-4 차용): MA/RSI 주기 상수(30/50/52/100/200)를 전역 허용하면 fundamentalBasis/
  //   catalysts 의 "내부자 30%"·"50% 성장" 환각이 calibration 으로 통과. 이 함수는 technicalBasis 를
  //   건드리지 않으므로(MA 주기는 거기 속함) 주기 상수 제거 — entry discount/allocation/소비율만 허용.
  const CALIB = new Set([1, 2, 3, 5, 7, 8, 10, 12, 15, 20, 25]);
  let stripped = 0;
  for (const p of (portfolio ?? [])) {
    const sig = signalDigest.get(p.ticker);
    const allow = new Set(CALIB);
    const addN = v => { const n = parseFloat(String(v).replace(/[^\d.-]/g, '')); if (Number.isFinite(n)) allow.add(Math.round(Math.abs(n) * 10) / 10); };
    if (sig?.fin) { addN(sig.fin.yoy); addN(sig.fin.margin); addN(sig.fin.roe); addN(sig.fin.pe); }
    if (sig?.tech) for (const m of String(sig.tech).matchAll(/(\d+\.?\d*)/g)) addN(m[1]);
    if (sig?.insider) { addN(sig.insider.buys); addN(sig.insider.sells); }
    if (sig?.squeeze != null) addN(sig.squeeze);
    addN(p.impliedVol); addN(p.ivSkew); addN(p.allocation);
    const lp = livePrices.get(p.ticker); if (lp) { addN(lp.price); addN(lp.high52w); addN(lp.low52w); }
    const isAllowed = (numTok) => { const n = Math.abs(parseFloat(numTok)); if (!Number.isFinite(n)) return true; for (const a of allow) if (Math.abs(n - a) <= Math.max(0.3, a * 0.02)) return true; return false; };
    const stripClause = (text) => {
      let t = text, changed = false;
      // 2026-06-14 (ChatGPT D0-4): %p(마진/금리 변화폭)·건(내부자/공시 건수) 추가 — 종전 %/x/배만 봐
      //   "+2.1%p 마진개선"·"내부자 5건" 형식 환각이 그대로 통과하던 갭. (%p 를 % 보다 먼저 매칭.)
      for (const m of [...String(text).matchAll(/([+-]?\d+\.?\d*)\s*(?:%p|%|x|배|건)/g)]) {
        // 2026-06-06 FATAL fix: m[1] 가 "+17.13" 처럼 부호 포함 시 기존 .replace('.','\\.') 는 "+" 미escape
        //   → `[^,，·|/]*+17\.13` 의 `*+` = "Nothing to repeat" invalid regex → afternoon 보고서 gen crash.
        //   정규식 특수문자 전체 escape. (rotation avg_pnl "+17.13%" 가 strip 대상이 되며 발생.)
        const esc = m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (!isAllowed(m[1])) { t = t.replace(new RegExp(`[^,，·|/]*${esc}\\s*(?:%p|%|x|배|건)[^,，·|/]*`), ''); changed = true; }
      }
      return changed ? t.replace(/\s*[,，·|]\s*[,，·|]\s*/g, ', ').replace(/^[\s,，·|]+|[\s,，·|]+$/g, '').replace(/\s{2,}/g, ' ') : text;
    };
    for (const f of ['fundamentalBasis', 'rationale', 'riskNote']) {
      if (typeof p[f] === 'string') { const nv = stripClause(p[f]); if (nv !== p[f]) { p[f] = nv; stripped++; } }
    }
    if (Array.isArray(p.catalysts)) { const before = p.catalysts.join('|'); p.catalysts = p.catalysts.map(stripClause).filter(c => c && c.length > 3); if (p.catalysts.join('|') !== before) stripped++; }
  }
  return stripped;
}

/**
 * Post-processing: append key indicator snapshot to macroAnalysis if under 200 chars.
 */
function enrichMacroAnalysis(macroAnalysis, ctxRaw, macroData, locale = 'ko') {
  if (!macroAnalysis || macroAnalysis.length >= 200) return macroAnalysis;
  const isEn = !['ko', 'ja', 'zh-CN', 'zh-TW', 'zh'].includes(locale);
  const ind = ctxRaw.macro?.indicators ?? [];
  const parts = [];
  const fg = ctxRaw.fearGreed ?? ctxRaw.fear_greed;
  const fgScore = fg?.score ?? fg?.fearGreedScore ?? fg?.us?.score;
  const fgLabel = fg?.label ?? fg?.fearGreedLabel ?? fg?.us?.label;
  const cpi = ind.find(i => i.id === 'cpi' || i.id === 'us_cpi')?.actual;
  const fed = ind.find(i => i.id === 'fed_rate' || i.id === 'fomc' || i.id === 'fedfunds')?.actual;
  const hySpread = ind.find(i => i.id === 'hy_spread' || i.id === 'hy_oas' || i.id === 'hyoas')?.actual;
  const vix = ind.find(i => i.id === 'vix')?.actual;
  const riskLevel = macroData?.riskLevel;
  if (isEn) {
    if (fgScore != null) parts.push(`F&G ${fgScore}${fgLabel ? `(${fgLabel})` : ''}`);
    if (cpi != null) parts.push(`CPI ${cpi}%`);
    if (fed != null) parts.push(`Fed ${fed}%`);
    if (hySpread != null) parts.push(`HY ${hySpread}bps`);
    if (vix != null) parts.push(`VIX ${typeof vix === 'number' ? vix.toFixed(1) : vix}`);
    if (riskLevel) parts.push(`risk=${riskLevel}`);
  } else {
    if (fgScore != null) parts.push(`공포탐욕 ${fgScore}${fgLabel ? `(${fgLabel})` : ''}`);
    if (cpi != null) parts.push(`헤드라인 CPI ${cpi}%`);
    if (fed != null) parts.push(`연준금리 ${fed}%`);
    if (hySpread != null) parts.push(`HY ${hySpread}bps`);
    if (vix != null) parts.push(`VIX ${typeof vix === 'number' ? vix.toFixed(1) : vix}`);
    if (riskLevel) parts.push(`리스크=${riskLevel}`);
  }
  if (parts.length === 0) return macroAnalysis;
  const sep = isEn ? ' | Key data: ' : ' | 주요지표: ';
  const expanded = `${macroAnalysis}${sep}${parts.join(', ')}`;
  console.log(`  [후처리] macroAnalysis 보강: ${macroAnalysis.length}자 → ${expanded.length}자`);
  return expanded;
}

// ── API 데이터 수집 ────────────────────────────────────────────────────────────
async function safeFetch(url, timeoutMs = 10000) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) { console.warn(`  [fetch] HTTP ${res.status} — ${url}`); return null; }
    return await res.json();
  } catch (e) { console.warn(`  [fetch] ${fetchWhy(e)} — ${url}`); return null; }   // 12/23: 까닭 없이 null 만 남아 원인을 못 봤다
}
// 종목 재무는 한 실행 안에서 한 번 받은 것을 매수 Stage 3 와 심판(fetchSellSignals)이 같이 쓴다.
//   10/20 오후: Stage 3 는 V 재무를 받았는데 20초 뒤 심판의 재요청이 실패 → 마진 악화를 못 보고 통과(fin-once.test).
const FIN = finOnce(safeFetch);

// 2026-06-05: FX 동적 소스 (Yahoo KRW=X = USD/KRW, DX-Y.NYB = DXY). 하드코딩 금지 — 매 실행 라이브.
//   KR 추천 risk: 원화 급락(USD/KRW 급등)은 KR 주식 약세 신호. 오늘 +2.7% 급등이 KR 급락 동반했는데
//   보고서가 못 봐 KR 매수 추천 → 손실. usdkrwChg = 전일 대비 %.
async function fetchFX() {
  const one = async (sym) => {
    try {
      const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${sym}?interval=1d&range=5d`, {
        headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) return null;
      const m = (await r.json())?.chart?.result?.[0]?.meta;
      const px = m?.regularMarketPrice, prev = m?.chartPreviousClose;
      return px != null ? { px, chg: prev ? ((px - prev) / prev) * 100 : null } : null;
    } catch { return null; }
  };
  const [krw, dxy] = await Promise.all([one('KRW=X'), one('DX-Y.NYB')]);
  return {
    usdkrw: krw?.px ?? null, usdkrwChg: krw?.chg ?? null,
    dxy: dxy?.px ?? null, dxyChg: dxy?.chg ?? null,
  };
}

async function gatherContext() {
  const base = SITE;

  // Named fetch with inline per-API logging
  async function namedFetch(name, url, timeoutMs) {
    const t0 = Date.now();
    const result = await safeFetch(url, timeoutMs);
    const ms = Date.now() - t0;
    if (!result) {
      console.warn(`  [API] ❌ ${name} null (${ms}ms) — ${url}`);
    } else {
      // Summarise key field so we can verify the data looks sensible
      let summary = '';
      if (name === 'fearGreed') summary = `us_score=${result?.byCountry?.find(c=>c.id==='us')?.score ?? result?.score ?? '?'}`;
      else if (name === 'fedwatch') { const nm = result?.meetings?.find(m => new Date(m.date).getTime() > Date.now()) ?? result?.meetings?.[result.meetings.length - 1]; summary = nm ? `차기 ${nm.label} hold=${nm.probHold}% cut=${nm.probCut25}% hike=${nm.probHike ?? 0}% (연말 누적 ${result.totalChangeBps ?? '?'}bp)` : 'n/a'; }
      else if (name === 'macro') summary = `indicators=${result?.indicators?.length ?? '?'}`;
      else if (name === 'insider') summary = `items=${result?.items?.length ?? 0}`;
      else if (name === 'ownershipAlerts') summary = `items=${result?.items?.length ?? result?.length ?? 0}`;
      else if (name === 'newsCascade') summary = `articles=${result?.articles?.length ?? 0}`;
      else if (name === 'shortInterest') summary = `items=${result?.items?.length ?? result?.data?.length ?? '?'}`;
      else if (name === 'nport') summary = `positions=${result?.positions?.length ?? result?.data?.length ?? '?'}`;
      else if (name === 'supplyChainSignals') summary = `signals=${result?.signals?.length ?? 0}`;
      else if (name === 'volatility') summary = `vix=${result?.vix ?? result?.data?.vix ?? '?'}`;
      else if (name === 'capital') summary = `source=${result?.source ?? '?'}`;
      else if (name === 'creditBalance') summary = `entries=${result?.data?.length ?? '?'}`;
      else if (name === 'koreaFlow') summary = `foreignNet=${result?.foreignNet ?? '?'}`;
      else if (name === 'econCal') summary = `events=${result?.events?.length ?? result?.length ?? '?'}`;
      else if (name === 'cot') summary = `tickers=${result?.positions ? Object.keys(result.positions).length : '?'}`;
      else if (name === 'commodity') summary = `items=${result?.curves?.length ?? result?.data?.length ?? '?'}`;
      console.log(`  [API] ✅ ${name} (${ms}ms) ${summary}`);
    }
    return result;
  }

  const [
    capital, fearGreed, fedwatch, macro,
    creditBalance, insider, ownershipAlerts, koreaFlow, fundFlows, ticFlows,
    nport, shortInterest, newsCascade, econCal,
    volatility, cot, commodity, supplyChainSignals, narratives,
    newsGap, optionsFlow, blockTrades,
  ] = await Promise.all([
    namedFetch('capital',           `${base}/api/capital-flows`, 15000),
    namedFetch('fearGreed',         `${base}/api/fear-greed`, 12000),
    namedFetch('fedwatch',          `${base}/api/fedwatch`, 10000),
    namedFetch('macro',             `${base}/api/macro-indicators`, 10000),
    namedFetch('creditBalance',     `${base}/api/credit-balance`, 10000),
    namedFetch('insider',           `${base}/api/insider-trades`, 15000),
    namedFetch('ownershipAlerts',   `${base}/api/ownership-alerts`, 15000),
    namedFetch('koreaFlow',         `${base}/api/korea-flow`, 10000),
    namedFetch('fundFlows',         `${base}/api/fund-flows`, 12000),  // 2026-07-04: ICI 주간 실측 net issuance
    namedFetch('ticFlows',          `${base}/api/tic-flows`, 15000),   // 2026-07-04: TIC 월간 외국인 미국채 보유 실측 (이연 이행)
    namedFetch('nport',             `${base}/api/nport-holdings`, 15000),
    namedFetch('shortInterest',     `${base}/api/short-interest`, 12000),
    namedFetch('newsCascade',       `${base}/api/news-cascade`, 15000),
    // 2026-06-14: 윈도우 30일(라우트 max, 기본 14)로 확대 — 월간 지표(NFP/CPI 다음 발표가 14일 밖)도 직전값(prev) 매칭.
    namedFetch('econCal',           `${base}/api/economic-calendar?country=US&to=${new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10)}`, 9000),
    namedFetch('volatility',        `${base}/api/volatility`, 8000),
    namedFetch('cot',               `${base}/api/cot-positions`, 10000),
    namedFetch('commodity',         `${base}/api/commodity-curve`, 10000),
    // 2026-09-23: 10초 → 30초. 이 엔드포인트는 이 묶음에서 **가장 무겁다** —
    //   4B(localChat)와 SEC 8-K 조회(자체 8초 제한)를 함께 탄다. 캐시가 비고 메모리가
    //   빠듯한 순간 10초를 넘긴다. 실측 로그: `null (10003ms)` / `null (10002ms)` 로 끊기고,
    //   될 때는 533ms·3098ms 다 — 부분 실패가 없고 0 아니면 18건이다.
    //   그 결과 최근 12회차 중 5회차의 supplyChain 이 통째로 비었다(9/22 이후 절반).
    //   LLM 품질 문제로 오해하기 쉬운 자리다. 끊긴 것은 생성이 아니라 **가져오기**였다.
    namedFetch('supplyChainSignals',`${base}/api/supply-chain-signals`, 30000),
    namedFetch('narratives',        `${base}/api/narratives`, 10000),
    namedFetch('newsGap',           `${base}/api/news-gap`, 8000),  // 2026-06-12: 기관활동↔미디어 갭 (매수 stage-1 입력)
    namedFetch('optionsFlow',       `${base}/api/options-flow`, 10000),   // 2026-06-13: UOA vol/OI 파생 (매수·매도 micro 신호)
    namedFetch('blockTrades',       `${base}/api/block-trades`, 15000),   // 2026-06-13: 5분봉 버스트 proxy
  ]);
  // 2026-12-23: 사이트 데이터가 절반 넘게 비면 만들지 않는다(가격만 받고 21/22 가지가 빈 채로 가던 회차) — lib/net-connect.
  const gap = contextGap({ capital, fearGreed, fedwatch, macro, creditBalance, insider, ownershipAlerts, koreaFlow, fundFlows, ticFlows,
    nport, shortInterest, newsCascade, econCal, volatility, cot, commodity, supplyChainSignals, narratives, newsGap, optionsFlow, blockTrades });
  if (gap.fatal) {
    console.error(`\n❌ FATAL: 사이트 데이터 ${gap.missing.length}/${gap.total} 가지가 비었다 — 보고서 생성 중단. (${gap.missing.join(', ')})`);
    process.exit(2);
  }
  // 2026-10-22: 점검 HTML 을 읽은 지표(actual 400 · releaseDate HTML)를 뺀다 — lib/macro-valid.test 머리말.
  if (Array.isArray(macro?.indicators)) {
    const { validMacroIndicators } = await import('./lib/macro-valid.mjs');
    const v = validMacroIndicators(macro.indicators);
    if (v.dropped.length) console.warn(`  ⚠️ [macro] 관측이 아닌 지표 ${v.dropped.length}개 제외: ${v.dropped.join(', ')}`);
    macro.indicators = v.kept;
  }

  // 2026-06-05: FX 동적 수집 (Yahoo KRW=X/DXY — 외부 권위 소스, 하드코딩 아님). KR 추천 risk 핵심.
  const fx = await fetchFX();

  // fear-greed returns { byCountry:[{id:'us',score}], byAsset:[...] }
  const fgByCountry = fearGreed?.byCountry ?? [];
  const fgByAsset = fearGreed?.byAsset ?? fearGreed?.assets ?? [];
  return {
    fx,
    capital,
    fearGreed: fgByCountry.find(c => c.id === 'us') ?? fearGreed,
    fearGreedByCountry: fgByCountry,
    fearGreedAssets: fgByAsset,
    fedWatch: fedwatch,
    macro,
    credit: creditBalance,
    insider: (insider?.items ?? []).filter(it => it && isTicker(it.ticker)),  // 2026-06-18: N/A/null/malformed 티커 제외 (내부자 섹션 'N/A 3건' + topOpportunity 'WOK·N/A·HNRG' 결함 근본수정)
    ownership: ownershipAlerts?.items ?? ownershipAlerts ?? [],
    koreaFlow,
    fundFlows,   // ICI 주간 실측 net issuance — flowEvidence·macro prompt 소비
    ticFlows,    // TIC 월간 외국인 미국채 보유 실측 — macro prompt 배경 블록 전용(지연 커서 claim 미발화)
    nport,
    short: shortInterest,
    cascade: newsCascade?.articles ?? [],
    econCal,
    volatility,
    cot,
    commodity,
    supplyChainSignals: supplyChainSignals?.signals ?? [],
    narratives,
    newsGap: newsGap?.entries ?? [],
    optionsFlow: optionsFlow?.items ?? [],   // 2026-06-13: UOA (call/put 프리미엄 micro 신호)
    blockTrades: blockTrades?.items ?? [],   // 2026-06-13: 거래량 버스트 proxy
  };
}

// ── buildCtxSummary: raw context → prompt-ready text strings ─────────────────
function buildCtxSummary(ctx) {
  // Macro
  let macro = '';
  try {
    const m = ctx.macro;
    if (m) {
      const yc = m.yieldCurve;
      const inds = m.indicators ?? [];
      const cpi = inds.find(i => i.id === 'cpi');
      const gdp = inds.find(i => i.id === 'gdp');
      const spread = yc?.spread10y2y;
      const ig = inds.find(i => i.id === 'ig_spread');
      const hy = inds.find(i => i.id === 'hy_spread');
      const parts = [`YieldCurve=${yc?.inverted ? 'inverted' : 'normal'}(${spread != null ? Math.round(spread * 100) : '?'}bp)`];
      if (cpi?.actual != null) parts.push(`CPI=${cpi.actual}%`);
      if (gdp?.actual != null) {
        parts.push(`GDP=${gdp.actual}%`);
      } else if (gdp?.previous != null) {
        const rel = gdp.releaseDate;
        parts.push(`GDP(prev Q4)=${gdp.previous}%${rel ? `→release ${rel}` : '→pending'}`);
      }
      if (ig?.actual != null) parts.push(`IG_OAS=${ig.actual}%`);
      if (hy?.actual != null) parts.push(`HY_OAS=${hy.actual}%`);
      macro = parts.join(' ');
    }
  } catch { /* ignore */ }
  // 2026-06-05: FX 동적 주입 (Yahoo KRW=X/DXY, 하드코딩 아님) — KR 추천 risk 핵심.
  //   오늘 급락 때 USD/KRW +2.7%(원화 급락)을 보고서가 못 봐 KR 매수 추천 → 손실. 이제 macro 에
  //   FX + KR-risk 플래그 주입(원화 ±1% 급변 시 KR 비중 주의/우호). buildContext 가 ctx.fx 사용.
  try {
    const fx = ctx.fx;
    if (fx?.usdkrw != null) {
      const chg = fx.usdkrwChg;
      let fxStr = `USD/KRW=${Math.round(fx.usdkrw)}${chg != null ? `(${chg > 0 ? '+' : ''}${chg.toFixed(1)}%)` : ''}`;
      if (fx.dxy != null) fxStr += ` DXY=${fx.dxy.toFixed(1)}`;
      if (chg != null && Math.abs(chg) >= 1.0) {
        // 2026-06-18: 1.1% 를 "급락"이라 표기하던 오류 fix(사용자 "이거 급락 맞어?"). 변동폭 tier + 방향 명확화.
        //   chg>0 = USD/KRW 상승 = 원화 약세(고환율). "환율 급락" 오해 없게 'USD/KRW +X%' 병기.
        const mag = Math.abs(chg);
        const word = mag >= 3 ? '급변' : mag >= 1.8 ? '뚜렷한' : '소폭';
        fxStr += chg > 0
          ? ` ⚠️KR-RISK:원화 ${word} 약세(USD/KRW +${chg.toFixed(1)}%)→KR 주식 약세압력, 비중 주의/방어`
          : ` KR-우호:원화 ${word} 강세(USD/KRW ${chg.toFixed(1)}%)→KR 주식 우호`;
      }
      macro = macro ? `${macro} ${fxStr}` : fxStr;
    }
  } catch { /* ignore */ }

  // Sentiment + FedWatch
  let sentiment = '';
  try {
    const fg = ctx.fearGreed;
    if (fg?.score != null) sentiment = `F&G(US)=${Math.round(fg.score)}(${fg.level ?? fg.label ?? ''})`;
    // 2026-06-06: meetings[0] 은 과거 회의일 수 있음(Apr 29 등) → 다음 *미래* 회의 선택. + 연말
    //   누적인하/내재금리(FedWatch 반응) 추가 — 사용자 "fedwatch 반응도 고려되나".
    const meetings = ctx.fedWatch?.meetings ?? [];
    if (meetings.length) {
      const now = Date.now();
      const next = meetings.find(m => new Date(m.date).getTime() > now) ?? meetings[meetings.length - 1];
      const cut = next.probCut25 ?? next.probCut ?? 0;
      // 2026-10-16: 인상 확률도 — 9/17 인상 뒤 선물이 인상을 반영하는데 동결·인하만 적어 '인상' 이 안 보였다(사이트 눈검증).
      sentiment += ` | FedWatch 차기 FOMC(${next.label}): 동결 ${next.probHold ?? '?'}%·인하 ${cut}%·인상 ${next.probHike ?? 0}%`;
      if (ctx.fedWatch?.totalChangeBps != null) sentiment += ` 연말까지 시장 내재 변동 ${ctx.fedWatch.totalChangeBps > 0 ? '+' : ''}${ctx.fedWatch.totalChangeBps}bp(내재금리 ${ctx.fedWatch.yearEndImpliedRate ?? '?'}%, 현재 목표 ${ctx.fedWatch.currentTargetLow ?? '?'}~${ctx.fedWatch.currentTargetHigh ?? '?'}%)`;
    }
  } catch { /* ignore */ }

  // Capital flows
  // 2026-06-06: 섹터 리더십 grounding (사용자 "반도체 주도가 맞어?" — thesis 가 live 섹터 성과 안 봐서
  //   하락 섹터를 강세 주도로 오기재). ret1w 랭킹 + ret1w↔4w 반전(추세 꺾임) 명시 → thesis grounded.
  let sectorLeadership = '';
  try {
    const sp = (ctx.capital?.sectorPerformance ?? []).filter(s => typeof s.ret1w === 'number');
    if (sp.length) {
      const ranked = [...sp].sort((a, b) => b.ret1w - a.ret1w);
      const fmt = s => { const rev = (s.ret4w ?? 0) > 5 && s.ret1w < 0 ? '⚠️추세반전' : ''; return `${s.label} 1w${s.ret1w >= 0 ? '+' : ''}${s.ret1w.toFixed(1)}%/4w${(s.ret4w ?? 0) >= 0 ? '+' : ''}${(s.ret4w ?? 0).toFixed(1)}%${rev}`; };
      sectorLeadership = `주도(1w강): ${ranked.slice(0, 3).map(fmt).join(', ')} | 부진(1w약): ${ranked.slice(-3).reverse().map(fmt).join(', ')}`;
    }
  } catch { /* */ }

  let flows = '';
  try {
    const cap = ctx.capital;
    const assets = cap?.assets ?? [];
    const withDir = assets.filter(a => typeof a.ret4w === 'number' && typeof a.ret1w === 'number').map(a => {
      const isInflow = (a.ret4w ?? 0) >= 0;
      const signal = isInflow
        ? ((a.ret1w ?? 0) < 0 ? 'reversal↕' : (a.ret1w ?? 0) > (a.ret4w ?? 0) * 0.3 ? 'accel↑' : 'hold→')
        : ((a.ret1w ?? 0) > 0 ? 'reversal↕' : 'hold→');
      return { ...a, signal };
    });
    // 2026-07-04 (사용자 "가장 최근상황 위주"): 정렬 기준 4w → *1w* — thesis 가 최근 이동을 우선 보게.
    //   4w 는 맥락으로 병기, accel/reversal 시그널이 최근성(1w vs 4w) 해석을 담당.
    const topInflows = [...withDir].sort((a, b) => (b.ret1w ?? 0) - (a.ret1w ?? 0)).slice(0, 4)
      .map(a => `${a.label ?? a.ticker}:1w${(a.ret1w ?? 0) >= 0 ? '+' : ''}${(a.ret1w ?? 0).toFixed(1)}%/4w${(a.ret4w ?? 0) >= 0 ? '+' : ''}${(a.ret4w ?? 0).toFixed(1)}%(${a.signal})`);
    if (topInflows.length) flows = `Return leaders(가격수익률 proxy — 실측 자금유입 아님, 최근 1w 순): ${topInflows.join(', ')}`;

    const divergent = assets.filter(a =>
      typeof a.ret1w === 'number' && typeof a.ret13w === 'number' &&
      Math.sign(a.ret1w) !== Math.sign(a.ret13w) &&
      Math.abs(a.ret1w) > 1.5 && Math.abs(a.ret13w) > 1.5
    ).slice(0, 3).map(a =>
      `${a.label ?? a.ticker}(1w${(a.ret1w ?? 0) >= 0 ? '+' : ''}${(a.ret1w ?? 0).toFixed(1)}% vs 13w${(a.ret13w ?? 0) >= 0 ? '+' : ''}${(a.ret13w ?? 0).toFixed(1)}%=TREND_REVERSAL)`
    );
    if (divergent.length) flows += ` | TrendReversal: ${divergent.join(', ')}`;

    const rots = cap?.flow?.rotations1w ?? [];
    if (rots.length) {
      flows += ` | Rotation: ${rots.slice(0, 3).map(r => `${r.from}→${r.to}(${(r.magnitude ?? 0).toFixed(1)}%,${r.momentum})`).join(', ')}`;
    }

    // 2026-07-04: 국가도 1w 우선 정렬 + 1w/4w 병기 (상위3 + 하위2 — 유입뿐 아니라 이탈 방향도 보이게).
    const countries = (cap?.countryFlow?.countries ?? []).filter(c => typeof c.ret1w === 'number');
    if (countries.length >= 4) {
      const sorted = [...countries].sort((a, b) => (b.ret1w ?? 0) - (a.ret1w ?? 0));
      const fmtC = (c) => {
        const rev = typeof c.ret13w === 'number' && Math.sign(c.ret1w) !== Math.sign(c.ret13w) ? '↕' : '';
        return `${c.label}:1w${(c.ret1w ?? 0) >= 0 ? '+' : ''}${(c.ret1w ?? 0).toFixed(1)}%/4w${(c.ret4w ?? 0) >= 0 ? '+' : ''}${(c.ret4w ?? 0).toFixed(1)}%${rev}`;
      };
      flows += ` | Countries(최근 1w 순): 강세 ${sorted.slice(0, 3).map(fmtC).join(', ')} / 약세 ${sorted.slice(-2).map(fmtC).join(', ')}`;
    }
    // 2026-12-01: 기준일을 붙인다 — Nasdaq 일봉 지연으로 11/25 종가 수익률이 12/1 리포트에 '1주'로 실렸다.
    //   1w=7일·4w=28일·13w=91일(달력). 기준일이 늦은 종목은 따로 밝힌다.
    if (flows && cap?.asOf) {
      const md = (d) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
      const late = Object.entries(cap.staleTickers ?? {}).map(([t, d]) => `${t} ${md(d)}`);
      flows = `[ETF 수익률 기준: ${md(cap.asOf)} 미국 종가${late.length ? ` · 늦은 종목 ${late.join(', ')}` : ''}] ${flows}`;
    }
  } catch { /* ignore */ }

  // Institutional: 13F + insider
  let institutional = '';
  try {
    const sigs = ctx.signals ?? [];
    const buys = sigs.filter(s => s.action === 'accumulating' || s.action === 'new_position').slice(0, 5)
      .map(s => `${s.ticker}(${s.institution} ${s.estimatedValue ?? ''})`);
    if (buys.length) institutional = `13F buys: ${buys.join(', ')}`;

    const insiderArr = Array.isArray(ctx.insider) ? ctx.insider : [];
    if (insiderArr.length) {
      const recent = insiderArr.filter(i => i.direction === 'buy').slice(0, 3)
        .map(i => `${i.ticker ?? '?'} ${i.officerTitle ?? 'insider'} $${Math.round((i.transactionValueUsd ?? 0) / 1000)}K`);
      if (recent.length) institutional += ` | Insider buys: ${recent.join(', ')}`;

      const clusterMap = new Map();
      for (const i of insiderArr) {
        const t = i.ticker; if (!t) continue;
        const c = clusterMap.get(t) ?? { buys: 0, sells: 0, totalUsd: 0, dates: [] };
        if (i.direction === 'buy') c.buys++; else c.sells++;
        c.totalUsd += i.transactionValueUsd ?? 0;
        const d = i.transactionDate ?? i.filingDate;
        if (d) c.dates.push(d);
        clusterMap.set(t, c);
      }
      const hot = Array.from(clusterMap.entries())
        .filter(([, c]) => c.buys + c.sells >= 5)
        .sort((a, b) => (b[1].buys + b[1].sells) - (a[1].buys + a[1].sells))
        .slice(0, 3)
        .map(([t, c]) => {
          const sorted = [...c.dates].sort();
          const dr = sorted.length > 1 ? `${sorted[0]}~${sorted[sorted.length - 1]}` : (sorted[0] ?? '');
          return `${t}(${c.buys}buy/${c.sells}sell $${Math.round(c.totalUsd / 1000)}K${dr ? ` ${dr}` : ''})`;
        });
      if (hot.length) institutional += ` | 집중매매감지: ${hot.join(', ')}`;
    }
  } catch { /* ignore */ }

  // COT
  let cot = '';
  try {
    const entries = ctx.cot?.entries ?? [];
    if (entries.length) {
      cot = entries.slice(0, 5).map(e => {
        const wk = e.weeklyChange;
        const wkStr = wk != null ? `(${wk > 0 ? '+' : ''}${Math.round(wk / 1000)}k wk)` : '';
        return `${e.id}:${e.sentiment}${e.netPosition > 0 ? '+' : ''}${Math.round(e.netPosition / 1000)}k${wkStr}`;
      }).join(', ');
    }
  } catch { /* ignore */ }

  // Narratives — 구조적 힘 강도(heating/cooling). relatedTickers 모멘텀 + 섹터 ret4w 파생 라이브.
  //   2026-06-05: intelligence narratives 탭 데이터를 보고서 macro 맥락에 주입(사용자 "전부 반영").
  let narratives = '';
  try {
    const ni = ctx.narratives?.intensities ?? [];
    if (ni.length) {
      narratives = [...ni].sort((a, b) => b.intensity - a.intensity).slice(0, 5)
        .map(n => `${n.id}:${n.intensity}${n.direction === 'heating' ? '↑' : n.direction === 'cooling' ? '↓' : ''}`).join(', ');
    }
  } catch { /* ignore */ }

  // Commodity
  let commodity = '';
  try {
    const curves = ctx.commodity?.curves ?? [];
    if (curves.length) {
      commodity = curves.filter(c => Array.isArray(c.curve) && c.curve.length > 0).map(c => {
        const front = c.curve[0]?.price;
        if (!front) return null;
        const slopeStr = Math.abs(c.slope) > 0.1 ? `${c.slope > 0 ? '+' : ''}${c.slope.toFixed(1)}%` : '';
        const name = c.id === 'oil' ? 'WTI' : 'Gold';
        const unit = c.unit ?? '';
        return `${name}=${front.toFixed(front >= 1000 ? 0 : 2)}${unit.includes('oz') ? '/oz' : '/bbl'}(${c.structure}${slopeStr})`;
      }).filter(Boolean).join(', ');
    }
  } catch { /* ignore */ }

  // Shorts
  let shorts = '';
  try {
    const sd = ctx.short;
    const arr = Array.isArray(sd) ? sd : (sd?.entries ?? []);
    const squeeze = arr.filter(s => (s.squeezeScore ?? 0) >= 40).slice(0, 3)
      .map(s => `${s.ticker}(squeeze=${s.squeezeScore})`);
    if (squeeze.length) shorts = squeeze.join(', ');
  } catch { /* ignore */ }

  // News (cascade)
  let news = '';
  try {
    const cascadeArr = Array.isArray(ctx.cascade) ? ctx.cascade : [];
    const isFedArticle = n => /powell|fomc|fed|ecb|lagarde|boj|monetary|rate cut|rate hike/i.test(String(n.title ?? n.summary));
    // Fed articles first (max 2), then sector/company news — prevents Fed from eating all 6 slots
    const fedArticles = cascadeArr.filter(isFedArticle).slice(0, 2);
    const sectorArticles = cascadeArr.filter(n => !isFedArticle(n));
    const mixed = [...fedArticles, ...sectorArticles].slice(0, 6);
    const topNews = mixed.map(n => {
      const sent = n.sentiment === 'bullish' ? '↑' : n.sentiment === 'bearish' ? '↓' : '·';
      const prefix = isFedArticle(n) ? '[연준]' : '';
      const text = ((n.summary || n.title || '')).slice(0, 70);
      const impacts = (n.cascades ?? [])
        .filter(c => (c.magnitude === 'high' || c.magnitude === 'medium') && c.direction !== 'neutral')
        .slice(0, 3).map(c => `${c.asset}${c.direction === 'positive' ? '↑' : '↓'}`).join(',');
      return impacts ? `${sent}${prefix}${text}(${impacts})` : `${sent}${prefix}${text}`;
    });
    if (topNews.length) news = topNews.join(' | ');
  } catch { /* ignore */ }

  // Korea flows
  // 2026-08-20: 종전에는 EWY(달러표시 ETF) 1주 수익률 + 외국인 순매수만 넣었다. 같은 보고서가 이미
  //   갖고 있던 KOSPI 당일 등락은 스탠스 입력에 없었고, 그래서 KOSPI +4.9% 인 날 EWY 1w -0.8% 로
  //   korea=bearish 판정이 나왔다. 그 스탠스가 KR 전 종목 매수 거부로 이어졌다(사용자 "한국 종목이
  //   하나도 안떴는데"). 표시통화 라벨과 함께 lib/region-flow 가 구성한다.
  const koreaFlow = buildKoreaFlowLine(ctx);

  // US 실측 fund flow — ICI 주간 ETF net issuance (2026-07-04)
  let fundFlows = '';
  try {
    const f = ctx.fundFlows;
    if (f?.categories && !f.error) {
      const c = f.categories;
      const fmt = (v) => v == null ? '?' : `${v >= 0 ? '+' : ''}${(v / 1000).toFixed(1)}B`;
      fundFlows = `주말 ${f.asOfWeekEnded}: total ${fmt(c.total)} | 미국주식 ${fmt(c.domesticEquity)} | 해외주식 ${fmt(c.worldEquity)} | 채권 ${fmt(c.bond)} | 원자재 ${fmt(c.commodity)} ($B, 창설/상환 기반 실측 추정)`;
    }
  } catch { /* ignore */ }

  // TIC 월간 — 외국인 미국채 보유 실측 (2026-07-04 이연 이행). 지연 커서 배경 맥락 전용(claim 미발화).
  let ticFlows = '';
  try {
    const t = ctx.ticFlows;
    if (t?.holders?.length && !t.error) {
      const KO = { 'China, Mainland': '중국', 'Korea, South': '한국', Japan: '일본', 'United Kingdom': '영국', Taiwan: '대만', 'Grand Total': '전체' };
      const fmtD = (v) => v == null ? '?' : `${v >= 0 ? '+' : ''}${v.toFixed(1)}B`;
      ticFlows = `${t.asOfMonth} 기준(월간, ~6주 지연): ` + t.holders
        .map((h) => `${KO[h.country] ?? h.country} $${h.latest}B(1m ${fmtD(h.delta1m)}, 3m ${fmtD(h.delta3m)})`)
        .join(' | ');
    }
  } catch { /* ignore */ }

  // Asset-class F&G
  let assetFg = '';
  try {
    const assets = ctx.fearGreedAssets ?? [];
    if (assets.length) assetFg = assets.slice(0, 8).map(a => `${a.id}:${Math.round(a.score)}(${a.level})`).join(', ');
  } catch { /* ignore */ }

  // Bollinger Band 경고
  let bbWarnings = '';
  try {
    const capAssets = ctx.capital?.assets ?? [];
    const countryAssets = ctx.capital?.countryFlow?.countries ?? [];
    const warnings = [];
    for (const a of [...capAssets, ...countryAssets]) {
      if (!a.ticker || !a.sparkline?.length) continue;
      const prices = a.sparkline;
      if (prices.length >= 20) {
        const s20 = prices.slice(-20);
        const m20 = s20.reduce((s, v) => s + v, 0) / 20;
        const sd20 = Math.sqrt(s20.reduce((s, v) => s + (v - m20) ** 2, 0) / 20);
        if (prices[prices.length - 1] > m20 + 2 * sd20)
          warnings.push(`${a.ticker}:20d2σ초과(BB${(m20 + 2 * sd20).toFixed(2)},현재${prices[prices.length - 1].toFixed(2)})`);
      }
      if (prices.length >= 4) {
        const s4 = prices.slice(-4);
        const m4 = s4.reduce((s, v) => s + v, 0) / 4;
        const sd4 = Math.sqrt(s4.reduce((s, v) => s + (v - m4) ** 2, 0) / 4);
        const upper4 = m4 + 4 * sd4;
        if (sd4 > 0 && prices[prices.length - 1] >= upper4)
          warnings.push(`⚠️${a.ticker}:4d4σ극단초과→진입금지`);
      }
    }
    if (warnings.length) bbWarnings = warnings.join(', ');
  } catch { /* ignore */ }

  // Credit balance
  let credit = '';
  try {
    const cr = ctx.credit;
    const snap = cr?.globalSnapshot ?? {};
    const total = snap.totalUsd;
    const gdpPct = snap.avgGdpPct;
    const usEntry = cr?.countries?.find(c => c.id === 'us');
    if (total && gdpPct) {
      const usYoy = usEntry?.yoyChangePct;
      credit = `신용잔고: 글로벌 $${(total / 1e9).toFixed(0)}B, GDP대비${gdpPct.toFixed(1)}%${usYoy != null ? `, US YoY${usYoy.toFixed(1)}%` : ''}`;
    }
  } catch { /* ignore */ }

  // N-PORT
  let nport = '';
  try {
    const np = ctx.nport;
    const byTicker = np?.byTicker ?? [];
    const top = byTicker.filter(t => typeof t.totalValue === 'number' && t.totalValue > 0)
      .sort((a, b) => b.totalValue - a.totalValue).slice(0, 4)
      .map(t => `${t.ticker}($${Math.round(t.totalValue / 1e6)}M)`);
    if (top.length) nport = `N-PORT 기관집계: ${top.join(', ')}`;
  } catch { /* ignore */ }

  // Options flow
  let optionsFlow = '';
  try {
    const opts = Array.isArray(ctx.options) ? ctx.options : [];
    const notable = opts.filter(o => o.unusual || (o.premium ?? 0) > 500000).slice(0, 3);
    if (notable.length)
      optionsFlow = `옵션이상: ${notable.map(o => `${o.ticker}${o.side}(${o.type}$${Math.round((o.premium ?? 0) / 1000)}K)`).join(', ')}`;
  } catch { /* ignore */ }

  // Ownership (13D/G)
  let ownership = '';
  try {
    const ow = Array.isArray(ctx.ownership) ? ctx.ownership : [];
    const recent = ow.slice(0, 3).map(o => `${o.ticker}(${o.filerName} ${o.changePct ?? o.pct}%)`);
    if (recent.length) ownership = `13D/G지분변동: ${recent.join(', ')}`;
  } catch { /* ignore */ }

  // Econ calendar
  // 2026-06-18: datetime 기준 과거(완료)/예정 분리 — 종전엔 date 만 보고 이미 발표된 FOMC(06-17 18:00 UTC)를
  //   "예정"으로 나열 → LLM 이 끝난 이벤트를 "금리 동결 전망"(미래형)으로 서술하던 시점 결함. 과거 이벤트는
  //   "발표완료(+실제값)"로 줘서 결과로 서술하게 한다.
  let econCal = '';
  try {
    const events = ctx.econCal?.events ?? [];
    const nowMs = Date.now();
    const dtMs = (e) => new Date(`${e.date}T${e.time || '23:59:00'}Z`).getTime();
    const high = events.filter(e => e.impact === 'high' || e.impact === 3);
    const past = high.filter(e => dtMs(e) <= nowMs).slice(-3)
      .map(e => `${e.date}:${e.event}=발표완료${e.actual != null ? `(실제 ${e.actual})` : ''}`);
    const upcoming = high.filter(e => dtMs(e) > nowMs).slice(0, 4)
      .map(e => `${e.date}:${e.event}`);
    const segs = [];
    if (past.length) segs.push(`최근발표(이미 발생 — '전망/예정' 아닌 *결과*로 서술): ${past.join(', ')}`);
    if (upcoming.length) segs.push(`예정 고임팩트: ${upcoming.join(', ')}`);
    econCal = segs.join(' | ');
  } catch { /* ignore */ }

  // VIX context
  let vixCtx = '';
  try {
    const v = ctx.volatility;
    if (v?.vix != null) {
      const parts = [`VIX=${v.vix.toFixed(2)}`];
      if (v.regime) parts.push(`regime=${v.regime}`);
      if (v.regimeLabel) parts.push(`(${v.regimeLabel})`);
      vixCtx = parts.join(' ');
    }
    if (!vixCtx) {
      const vixInd = ctx.macro?.indicators?.find(i => i.id === 'vix');
      if (vixInd?.value != null) vixCtx = `VIX=${vixInd.value}`;
    }
  } catch { /* ignore */ }

  // Supply chain signals → prompt text
  let supplyChain = '';
  try {
    const sigs = Array.isArray(ctx.supplyChainSignals) ? ctx.supplyChainSignals : [];
    const positives = sigs.filter(s => s.direction === 'positive' && s.conviction >= 60).slice(0, 5);
    const negatives = sigs.filter(s => s.direction === 'negative' && s.conviction >= 60).slice(0, 3);
    const lines = [];
    for (const s of positives) {
      const down = s.downstreamBeneficiaries?.length ? ` → downstream: ${s.downstreamBeneficiaries.join(',')}` : '';
      lines.push(`[+${s.conviction}] ${s.ticker} ${s.signalType.toUpperCase()}: ${s.headline.slice(0, 80)}${down}`);
    }
    for (const s of negatives) {
      lines.push(`[-${s.conviction}] ${s.ticker} ${s.signalType.toUpperCase()}: ${s.headline.slice(0, 80)}`);
    }
    if (lines.length) supplyChain = lines.join('\n');
  } catch { /* ignore */ }

  return { macro, sentiment, flows, sectorLeadership, cot, narratives, commodity, institutional, shorts, news, koreaFlow, fundFlows, ticFlows, assetFg, bbWarnings, credit, nport, optionsFlow, ownership, econCal, vixCtx, supplyChain };
}

// ── Cascade signals ────────────────────────────────────────────────────────────
// src/data/cascades.ts 의 cascadePatterns 를 runtime 으로 파싱 (TS UI 와 단일 진실 원천 공유).
let _cascadePatternsCache = null;
function loadCascadePatterns() {
  if (_cascadePatternsCache) return _cascadePatternsCache;
  try {
    const src = readFileSync(resolve(ROOT, 'src/data/cascades.ts'), 'utf8');
    const marker = 'export const cascadePatterns';
    const start = src.indexOf(marker);
    if (start < 0) return (_cascadePatternsCache = []);
    const eq = src.indexOf('= [', start);
    if (eq < 0) return (_cascadePatternsCache = []);
    // 매칭 `];` 찾기 — 문자열 안의 [ ] 는 건너뛴다
    let depth = 0, end = -1;
    let i = eq + 2;
    while (i < src.length) {
      const ch = src[i];
      if (ch === '"' || ch === "'" || ch === '`') {
        const q = ch; i++;
        while (i < src.length && src[i] !== q) {
          if (src[i] === '\\') i++;
          i++;
        }
        i++; continue;
      }
      if (ch === '/' && src[i + 1] === '/') {
        while (i < src.length && src[i] !== '\n') i++;
        continue;
      }
      if (ch === '[') depth++;
      else if (ch === ']') { depth--; if (depth === 0) { end = i; break; } }
      i++;
    }
    if (end < 0) return (_cascadePatternsCache = []);
    const arrSrc = src.slice(eq + 2, end + 1);
    _cascadePatternsCache = vm.runInNewContext(arrSrc, {}, { timeout: 1000 });
    return _cascadePatternsCache;
  } catch (e) {
    console.warn(`  ⚠️  cascade-patterns 파싱 실패: ${e.message}`);
    return (_cascadePatternsCache = []);
  }
}

async function getActiveCascadeSignals(prices) {
  const patterns = loadCascadePatterns();
  if (!patterns.length) return '';

  const lines = [];
  for (const p of patterns) {
    const lp = prices.get(p.leaderTicker);
    const ret = lp?.change1d ?? null;

    // sequence 를 role 그룹별로 정리 (leader / first_follower / mid_cap / late_mover)
    const seq = Array.isArray(p.sequence) ? p.sequence : [];
    const firstFollowers = seq.filter(s => s.role === 'first_follower').map(s => s.ticker);
    const midCaps = seq.filter(s => s.role === 'mid_cap').map(s => s.ticker);
    const lateMovers = seq.filter(s => s.role === 'late_mover').map(s => s.ticker);
    const chain = [
      `${p.leaderTicker}(L)`,
      firstFollowers.length ? `→${firstFollowers.join('/')}` : '',
      midCaps.length ? `→${midCaps.join('/')}` : '',
      lateMovers.length ? `→${lateMovers.join('/')}` : '',
    ].filter(Boolean).join('');

    // 최근 historical occurrence 1건 압축
    const occ = Array.isArray(p.historicalOccurrences) ? p.historicalOccurrences : [];
    const latest = occ.length ? occ[occ.length - 1] : null;
    const sample = latest
      ? ` [최근 ${latest.date}: ${latest.leaderMove} → ${(latest.cascadeResult ?? '').slice(0, 80)}]`
      : '';

    const liveTag = ret != null && Math.abs(ret) >= 3
      ? ` 🔥ACTIVE: ${p.leaderTicker} 1d ${ret >= 0 ? '+' : ''}${ret.toFixed(1)}%`
      : '';

    lines.push(`■ ${p.sectorName}: ${chain}${liveTag}${sample}`);
  }
  return lines.join('\n');
}

async function getSectorSummary() {
  try {
    const d = await safeFetch(`${SITE}/api/sector-pe`, 8000);
    if (!d?.sectors) return '';
    return d.sectors.slice(0, 8).map(e => {
      const ytd = e.ytdReturn != null ? (e.ytdReturn * 100).toFixed(1) : 'N/A';
      return `${e.ticker}(${e.name}) P/E=${e.trailingPE?.toFixed(1) ?? 'N/A'} YTD=${ytd}%`;
    }).join(', ');
  } catch { return ''; }
}

/** sector-pe raw 배열 — buy/sell rule 의 sectorPeMap 생성용 (string 변환 전 raw) */
async function getSectorPeRaw() {
  try {
    const d = await safeFetch(`${SITE}/api/sector-pe`, 8000);
    if (!Array.isArray(d?.sectors)) return [];
    return d.sectors.map(e => ({
      sector: e.name ?? e.sector ?? e.ticker ?? '',
      ticker: e.ticker ?? null,
      peAvg: e.trailingPE ?? e.peRatio ?? null,
      peRatio: e.trailingPE ?? e.peRatio ?? null,
    }));
  } catch { return []; }
}

async function getUpcomingEarnings() {
  try {
    // Include past 7 days to capture recently reported earnings (e.g. CRWV Q1)
    const kstNow = Date.now() + 9 * 3600000;
    const from = new Date(kstNow - 7 * 86400000).toISOString().slice(0, 10);
    const to   = new Date(kstNow + 14 * 86400000).toISOString().slice(0, 10);
    const d = await safeFetch(`${SITE}/api/earnings?from=${from}&to=${to}`, 8000);
    const items = (d?.earnings ?? []).slice(0, 12);
    return items.map(e => {
      const surp = e.epsSurprise != null ? ` EPS${e.epsSurprise >= 0 ? '+' : ''}${e.epsSurprise}%` : '';
      return `${e.symbol} ${e.date}${surp}`;
    }).join(', ');
  } catch { return ''; }
}

/** 최근 7일 + 향후 14일 실적 raw 배열 반환 (post-earnings 판단용) */
async function getRawEarnings() {
  try {
    const kstNow = Date.now() + 9 * 3600000;
    const from = new Date(kstNow - 7 * 86400000).toISOString().slice(0, 10);
    const to   = new Date(kstNow + 14 * 86400000).toISOString().slice(0, 10);
    const d = await safeFetch(`${SITE}/api/earnings?from=${from}&to=${to}`, 8000);
    return (d?.earnings ?? []).map(e => ({
      ticker: (e.symbol ?? e.ticker ?? '').toUpperCase(),
      date: e.date,
      epsActual: e.epsActual ?? null,
      // 2026-08-21: epsSurprise 는 컨센서스가 0 근처면 발산해 상류가 ±999 로 자른다(실측 16/431행).
      //   판정은 원본(actual vs estimate)으로 한다 — earnings-miss.mjs 참조.
      epsEstimate: e.epsEstimate ?? null,
      epsSurprise: e.epsSurprise ?? null,
    }));
  } catch { return []; }
}

async function getCompanyFinancials(tickers, livePrices = new Map()) {
  if (!tickers.length) return '';
  const fmtRev = (usd) => usd >= 1e9 ? `$${(usd / 1e9).toFixed(1)}B` : `$${(usd / 1e6).toFixed(0)}M`;
  // 2026-06-05: ROE + PE 추가. 기존엔 매출/마진만 담겨 프롬프트는 "PE/PEG 인용"을 요구하는데
  //   PE 가 데이터에 없어 LLM 이 환각(NVDA "43.0", POSCO·프로텍 둘 다 "26.1" 동일). 이제:
  //   - ROE: latestAnnual.roePct (US/KR 둘 다 실측 제공).
  //   - PE: US 만 price/EPS(diluted) 로 grounded 계산(DART KR 은 EPS 미제공 → PE 생략, netMargin 으로 대체).
  const qual = (roePct, pe) => {
    let s = '';
    if (roePct != null && isFinite(roePct)) s += ` ROE=${roePct.toFixed(1)}%`;
    if (pe != null && isFinite(pe) && pe > 0 && pe < 1000) s += ` PE=${pe.toFixed(1)}`;
    return s;
  };
  const results = await Promise.allSettled(
    // 2026-06-05: slice 8→16 (portfolio 9-12 전체 커버, 기존엔 후순위 KR 종목이 잘림).
    [...new Set(tickers.map(t => (t ?? '').toUpperCase()))].slice(0, 16).map(async ticker => {
      try {
        const price = livePrices.get(ticker)?.price ?? livePrices.get(ticker) ?? null;
        // 2026-06-05 BUG fix: KR(.KS/.KQ) 은 company-financials 404 → 매출이 프롬프트 string 에서 전부
        //   누락돼 companyChanges revenueYoY=null (POSCO/NAVER/LG화학). company-kr(DART) 로 분기.
        const isKR = /\.(KS|KQ)$/.test(ticker);
        if (isKR) {
          const d = await safeFetch(`${SITE}/api/company-kr/${ticker.replace(/\.(KS|KQ)$/, '')}`, 6000);
          const la = d?.latestAnnual;
          if (!d || d.error || !la || !(la.revenueUSD > 0)) return null;
          // YoY: annuals 를 fiscalYear 내림차순 정렬 후 최근 2개 revenueKRW 비교 (DART 는 연간).
          const ann = [...(d.annuals ?? [])].sort((a, b) => String(b.fiscalYear).localeCompare(String(a.fiscalYear)));
          let yoy = '';
          if (ann.length >= 2 && ann[0].revenueKRW > 0 && ann[1].revenueKRW > 0) {
            const pct = (ann[0].revenueKRW - ann[1].revenueKRW) / ann[1].revenueKRW * 100;
            yoy = `${pct > 0 ? '+' : ''}${pct.toFixed(1)}% YoY`;
          }
          const margin = la.operatingMarginPct != null ? ` opMgn=${la.operatingMarginPct.toFixed(1)}%` : '';
          const netMgn = la.netMarginPct != null ? ` netMgn=${la.netMarginPct.toFixed(1)}%` : '';
          // KR: DART 에 EPS 없어 PE 미산출(환각 방지) → ROE/netMargin 으로 수익성 근거 제공.
          // YoY 없으면 signalDigest 정규식(YoY 필수)이 무시 → 0.0% YoY 로 최소 매칭 보장(매출은 전달).
          return `${ticker}: FY${la.fiscalYear} ${fmtRev(la.revenueUSD)} ${yoy || '+0.0% YoY'}${margin}${qual(la.roePct, null)}${netMgn}`;
        }
        const d = await safeFetch(`${SITE}/api/company-financials/${ticker}`, 5000);
        if (!d) return null;
        const q = d.quarterlyRevenue?.[0];
        if (!q) return null;
        const la = d.latestAnnual;
        const yoy = q.yoyPct != null ? `${q.yoyPct > 0 ? '+' : ''}${q.yoyPct.toFixed(1)}% YoY` : '';
        const margin = la?.operatingMarginPct != null ? ` opMgn=${la.operatingMarginPct.toFixed(1)}%` : '';
        // US: PE = 현재가 / EPS(diluted, 연간) — grounded 계산. EPS/가격 없으면 PE 생략(환각 방지).
        const eps = la?.epsDiluted;
        const pe = (price > 0 && eps > 0) ? price / eps : null;
        return `${ticker}: ${q.label} ${fmtRev(q.revenueUSD)} ${yoy}${margin}${qual(la?.roePct, pe)}`;
      } catch { return null; }
    })
  );
  return results.filter(r => r.status === 'fulfilled' && r.value).map(r => r.value).join(' | ');
}

// 2026-06-03: getCompanyFinancials 는 LLM 프롬프트용 *문자열* 반환 → saveDomainArchives 가
//   기대하는 ticker-keyed 객체와 타입 불일치로 finByTicker={} (op_margin/net_income/pe 100% NULL).
//   이 함수가 ticker→원시 응답(latestAnnual 포함) Map 을 별도 반환 → earnings_archive 적재용.
async function getFinancialsMap(tickers) {
  const map = new Map();
  if (!tickers?.length) return map;
  const results = await Promise.allSettled(
    [...new Set(tickers.map(t => (t ?? '').toUpperCase()))].slice(0, 16).map(async ticker => {
      try {
        // KR(.KS/.KQ) 은 company-financials 가 404 → company-kr(DART). DART 응답도 latestAnnual 에
        //   operatingMarginPct + netIncomeUSD 제공하므로 saveDomainArchives 추출 로직 동일하게 동작.
        const isKR = /\.(KS|KQ)$/.test(ticker);
        const url = isKR
          ? `${SITE}/api/company-kr/${ticker.replace(/\.(KS|KQ)$/, '')}`
          : `${SITE}/api/company-financials/${ticker}`;
        const d = await safeFetch(url, 6000);
        return (d && !d.error) ? [ticker, d] : null;
      } catch { return null; }
    })
  );
  for (const r of results) if (r.status === 'fulfilled' && r.value) map.set(r.value[0], r.value[1]);
  return map;
}

// ── ETF 전략 섹션 (2026-06-04 신설) ───────────────────────────────────────────
// ETF 메타는 구조적 참조(정적 허용). 선택은 보고서의 sectorAllocation/regionStances/stance 에
//   grounded(환각 없음), 가격은 livePrices/batch-prices 라이브.
// 2026-06-05: ETF 풀 30→62 확장 — 테마/스타일/배당 카테고리 신설(이전엔 broad/sector/region/
//   commodity/bond 만, FEATURES 가 "193 확장" 주장했으나 미구현이던 문서-코드 불일치 해소).
const ETF_META = {
  // broad
  SPY: { name: 'S&P 500', cat: 'broad' }, QQQ: { name: '나스닥100 (성장)', cat: 'broad' },
  VTI: { name: '미국 전체시장', cat: 'broad' }, IWM: { name: '미국 소형주', cat: 'broad' }, DIA: { name: '다우30', cat: 'broad' },
  // sector (11 GICS + 반도체)
  XLK: { name: '기술 섹터', cat: 'sector' }, XLE: { name: '에너지 섹터', cat: 'sector' }, XLF: { name: '금융 섹터', cat: 'sector' },
  XLV: { name: '헬스케어 섹터', cat: 'sector' }, XLI: { name: '산업재 섹터', cat: 'sector' }, XLY: { name: '경기소비재 섹터', cat: 'sector' },
  XLP: { name: '필수소비재 섹터', cat: 'sector' }, XLU: { name: '유틸리티 섹터', cat: 'sector' }, XLB: { name: '소재 섹터', cat: 'sector' },
  XLRE: { name: '부동산 섹터', cat: 'sector' }, XLC: { name: '커뮤니케이션 섹터', cat: 'sector' }, SMH: { name: '반도체', cat: 'sector' },
  // thematic (테마)
  SOXX: { name: '반도체(iShares)', cat: 'thematic' }, BOTZ: { name: 'AI·로보틱스', cat: 'thematic' }, ARKK: { name: '파괴적 혁신', cat: 'thematic' },
  ICLN: { name: '청정에너지', cat: 'thematic' }, TAN: { name: '태양광', cat: 'thematic' }, IBB: { name: '바이오텍', cat: 'thematic' },
  XBI: { name: '바이오텍(균등)', cat: 'thematic' }, SKYY: { name: '클라우드', cat: 'thematic' }, HACK: { name: '사이버보안', cat: 'thematic' },
  LIT: { name: '리튬·배터리', cat: 'thematic' }, URA: { name: '우라늄·원자력', cat: 'thematic' }, ITA: { name: '방위산업', cat: 'thematic' },
  // style (스타일·팩터)
  VTV: { name: '대형 가치주', cat: 'style' }, VUG: { name: '대형 성장주', cat: 'style' }, MTUM: { name: '모멘텀 팩터', cat: 'style' },
  QUAL: { name: '퀄리티 팩터', cat: 'style' }, USMV: { name: '최소변동성', cat: 'style' }, VYM: { name: '고배당', cat: 'style' },
  // dividend (배당)
  SCHD: { name: '배당성장(슈와브)', cat: 'dividend' }, NOBL: { name: '배당귀족', cat: 'dividend' }, DVY: { name: '고배당(iShares)', cat: 'dividend' },
  // region
  EWY: { name: '한국', cat: 'region' }, EWJ: { name: '일본', cat: 'region' }, FXI: { name: '중국 대형주', cat: 'region' },
  MCHI: { name: '중국 전체', cat: 'region' }, VGK: { name: '유럽', cat: 'region' }, INDA: { name: '인도', cat: 'region' },
  EWT: { name: '대만', cat: 'region' }, EWZ: { name: '브라질', cat: 'region' }, EWA: { name: '호주', cat: 'region' },
  EWG: { name: '독일', cat: 'region' }, EWU: { name: '영국', cat: 'region' }, EEM: { name: '신흥국', cat: 'region' },
  // region leveraged (2026-06-12, 사용자 "KORU 같은것도") — 강세 지역에서만 단기 트레이딩용 제안
  KORU: { name: '한국 3x (단기)', cat: 'region' }, YINN: { name: '중국 3x (단기)', cat: 'region' },
  EDC: { name: '신흥국 3x (단기)', cat: 'region' }, INDL: { name: '인도 2x (단기)', cat: 'region' },
  // commodity (원자재)
  GLD: { name: '금', cat: 'commodity' }, SLV: { name: '은', cat: 'commodity' }, DBC: { name: '원자재 종합', cat: 'commodity' },
  USO: { name: '원유(WTI)', cat: 'commodity' }, PDBC: { name: '원자재(무K-1)', cat: 'commodity' },
  // bond (채권)
  TLT: { name: '미국 장기국채(20년+)', cat: 'bond' }, SHY: { name: '미국 단기국채(1-3년)', cat: 'bond' },
  AGG: { name: '미국 종합채권', cat: 'bond' }, LQD: { name: '투자등급 회사채', cat: 'bond' }, HYG: { name: '하이일드 회사채', cat: 'bond' },
  TIP: { name: '물가연동국채', cat: 'bond' },
  // 2026-06-13: 크립토 현물 ETF (사용자 "etf전략에 코인도 들어가나?") — capital-flows bitcoin 모멘텀 grounded
  IBIT: { name: '비트코인 현물(블랙록)', cat: 'crypto' }, ETHA: { name: '이더리움 현물(블랙록)', cat: 'crypto' },
};
// 테마 ETF — 핫한 섹터/내러티브에 매핑 (hot 신호 시 노출)
const THEMATIC_ETF = {
  semiconductors: ['SOXX', 'SMH'], technology: ['SKYY', 'BOTZ'], 'ai-cloud': ['BOTZ', 'SKYY'],
  energy: ['ICLN', 'URA'], 'clean-energy': ['ICLN', 'TAN'], healthcare: ['IBB', 'XBI'],
  materials: ['LIT'], 'metals & mining': ['LIT'], defense: ['ITA'], financials: [],
};
const SECTOR_ETF = {
  semiconductors: 'XLK', technology: 'XLK', 'ai-cloud': 'XLK', 'information technology': 'XLK',
  energy: 'XLE', financials: 'XLF', healthcare: 'XLV', industrials: 'XLI',
  'consumer discretionary': 'XLY', automotive: 'XLY', 'consumer staples': 'XLP',
  utilities: 'XLU', materials: 'XLB', 'metals & mining': 'XLB', 'real estate': 'XLRE',
  'communication-services': 'XLC', 'communication services': 'XLC', communication: 'XLC',
};
const REGION_ETF = { us: 'SPY', korea: 'EWY', japan: 'EWJ', china: 'FXI', europe: 'VGK', india: 'INDA', taiwan: 'EWT', brazil: 'EWZ', australia: 'EWA' };

async function buildEtfStrategy({ sectorAllocation = [], regionStances = {}, stance = 'neutral', riskLevel = 'medium', livePrices, capitalAssets = [] }) {
  const picks = new Map();
  // action: 'buy'(매수/비중확대) | 'watch'(관망/중립) | 'avoid'(회피/비중축소) | 'hedge'(헤지) — 명확한 신호
  const add = (t, rationale, tag, action) => {
    if (t && ETF_META[t] && !picks.has(t)) { picks.set(t, { ticker: t, ...ETF_META[t], rationale, tag, action }); return true; }
    return false;
  };
  // 1) 코어 (시장 stance)
  if (stance === 'bullish') { add('QQQ', '강세 스탠스 — 성장주 핵심 노출', 'core', 'buy'); add('SPY', '시장 전체 분산 코어', 'core', 'buy'); }
  else if (stance === 'bearish') { add('SPY', '방어적 시장 분산', 'core', 'watch'); }
  else add('SPY', '시장 전체 분산 코어', 'core', 'buy');
  // 2) 섹터 ETF — stance 별(overweight=매수 / neutral=관망). 2026-06-05: 이전엔 overweight 만 추가했는데
  //    보고서가 overweight 를 거의 안 줘서(전부 neutral/underweight) sector ETF 가 0 이던 결함 → broad+region
  //    만 나옴. neutral 까지 포함해 섹터 다양성 노출. underweight 는 노이즈라 생략.
  const seenSector = new Set();
  for (const s of sectorAllocation) {
    const etf = SECTOR_ETF[(s.sector || '').toLowerCase()];
    if (!etf || seenSector.has(etf) || s.stance === 'underweight') continue;
    seenSector.add(etf);
    // 2026-08-21: s.sector 는 LLM 이 준 영문(Financials·Consumer Defensive·industrials 혼재)이라
    //   발간본 ETF 전략에 "Financials 중립 — 섹터 분산 노출" 로 나갔다. 보고서는 ko 로 생성하는 게
    //   단일 진실원이므로 여기서 한국어로 굽는다. 모르는 값은 원값을 남긴다.
    add(etf, `${localizeSectorKo(s.sector)} ${s.stance === 'overweight' ? '비중확대' : '중립'} — 섹터 분산 노출`, 'sector', s.stance === 'overweight' ? 'buy' : 'watch');
  }
  // 섹터 신호가 없으면 코어 섹터(기술/헬스케어)라도 노출 — ETF 다양성 보장
  if (seenSector.size === 0) { add('XLK', '기술 섹터 코어 노출', 'sector', 'watch'); add('XLV', '헬스케어 방어 섹터', 'sector', 'watch'); }
  // 2b) 테마 ETF — 비중확대/중립 섹터에 매핑된 테마 노출 (최대 3)
  let themeN = 0;
  for (const s of sectorAllocation) {
    if (themeN >= 3 || s.stance === 'underweight') continue;
    for (const t of (THEMATIC_ETF[(s.sector || '').toLowerCase()] ?? [])) {
      if (themeN >= 3) break;
      if (add(t, `${localizeSectorKo(s.sector)} 테마 — ${ETF_META[t]?.name ?? t}`, 'thematic', s.stance === 'overweight' ? 'buy' : 'watch')) themeN++;
    }
  }
  // 2c) 스타일·배당 — stance 기반 팩터 슬리브 (강세=성장/모멘텀, 방어=가치/퀄리티/최소변동) + 배당 income
  const defensiveStyle = riskLevel === 'high' || stance === 'bearish';
  if (defensiveStyle) { add('VTV', '가치 팩터 — 방어적 스타일', 'style', 'buy'); add('USMV', '최소변동성 — 하방 방어', 'style', 'watch'); }
  else { add('VUG', '성장 팩터 — 강세 스타일', 'style', 'buy'); add('MTUM', '모멘텀 팩터 — 추세 추종', 'style', 'watch'); }
  add('QUAL', '퀄리티 팩터 — 우량주 분산', 'style', 'watch');
  add('SCHD', defensiveStyle ? '배당성장 — 방어적 income' : '배당성장 — income 분산', 'dividend', defensiveStyle ? 'buy' : 'watch');
  // 3) 국가별 ETF — 강세 우선 정렬 후 최대 5 (전 국가 쏟아내기 방지 — 이전 8개 region 이 sector/bond 밀어냄)
  const KR_REGION_LABEL = { us: '미국', korea: '한국', japan: '일본', china: '중국', taiwan: '대만', india: '인도', brazil: '브라질', australia: '호주', europe: '유럽' };
  const rRank = (st) => (st === 'bullish' ? 0 : st === 'bearish' ? 2 : 1);
  const regionEntries = Object.entries(regionStances)
    .filter(([r]) => REGION_ETF[r] && r !== 'us')
    .sort((a, b) => rRank(a[1]?.stance) - rRank(b[1]?.stance));
  // 강세 지역 → 레버리지 변형 추가 제안 (2026-06-12, 사용자 "KORU 같은것도") — 단기 트레이딩 명시
  const REGION_ETF_LEV = { korea: 'KORU', china: 'YINN', india: 'INDL' };
  for (const [r, v] of regionEntries.slice(0, 5)) {
    const st = v?.stance;
    const label = KR_REGION_LABEL[r] ?? r;
    const action = st === 'bullish' ? 'buy' : st === 'bearish' ? 'avoid' : 'watch';
    const note = st === 'bullish' ? `${label} 강세 — ${(v.thesis || '').slice(0, 24)}`
      : st === 'bearish' ? `${label} 약세 — 비중축소`
      : `${label} 중립 — 관망 ${(v.thesis || '').slice(0, 18)}`;
    add(REGION_ETF[r], note, 'region', action);
    if (st === 'bullish' && REGION_ETF_LEV[r]) {
      add(REGION_ETF_LEV[r], `${label} 강세 레버리지 — ⚠️ 단기 트레이딩 전용(장기보유 가치소멸)`, 'region', 'watch');
    }
  }
  // 4) 분산 자산 — commodity + bond (상시 분산 슬리브, 방어 전용 아님 → 이전엔 고위험/약세일 때만 나옴)
  const defensive = riskLevel === 'high' || stance === 'bearish';
  add('GLD', defensive ? '안전자산 — 금(리스크 헤지)' : '포트폴리오 분산 — 금(주식 무상관)', 'diversifier', defensive ? 'buy' : 'watch');
  add('SLV', '분산 — 은(산업+귀금속 혼합)', 'diversifier', 'watch');
  add(defensive ? 'TLT' : 'SHY', defensive ? '장기국채 — 리스크 헤지' : '단기국채 — 현금성 분산', 'bond', defensive ? 'hedge' : 'watch');
  // 5) 크립토 (2026-06-13, 사용자 "코인도 들어가나?") — capital-flows bitcoin 모멘텀 grounded.
  //    4주 +5%↑=매수 / -8%↓=회피 / 그 외 관망. 고변동 경고 라벨 상시 (레버리지 ETF 라벨 패턴).
  {
    const btc = capitalAssets.find(a => a.id === 'bitcoin');
    const r4 = typeof btc?.ret4w === 'number' ? btc.ret4w : null;
    const action = r4 == null ? 'watch' : r4 >= 5 ? 'buy' : r4 <= -8 ? 'avoid' : 'watch';
    const momTxt = r4 != null ? `4주 ${r4 > 0 ? '+' : ''}${r4}%` : '모멘텀 데이터 없음';
    add('IBIT', `비트코인 ${momTxt} — ⚠️ 고변동 자산, 소액 분산 전용`, 'crypto', action);
    if (r4 != null && r4 >= 5) add('ETHA', `이더리움 — 크립토 모멘텀 동반(${momTxt}) ⚠️ 고변동`, 'crypto', 'watch');
  }
  // 6) 미국 레버리지·인버스(2026-10-28 사장님 "QLD·TQQQ·속셀·속스·프로 뭐 다 넣어야지") — lib/etf-leveraged.
  //    시장 스탠스·반도체 비중대로, 3배는 매수로 내지 않고, 줄마다 단기 경고·작은 비중·손절을 단다.
  for (const x of leveragedPicks({ stance, sectorAllocation })) if (!picks.has(x.ticker)) picks.set(x.ticker, x);
  const list = [...picks.values()].slice(0, 32);  // broad+sector+thematic+style+dividend+region(≤5)+commodity+bond+crypto+leveraged(≤5)
  // 가격: livePrices 우선, 없으면 batch-prices 라이브
  const need = list.map(e => e.ticker).filter(t => !(livePrices?.get(t)?.price));
  let fetched = {};
  if (need.length) {
    try { const d = await safeFetch(`${SITE}/api/batch-prices?tickers=${need.join(',')}`, 8000); fetched = d?.prices ?? {}; } catch { /* */ }
  }
  return list.map(e => {
    const lp = livePrices?.get(e.ticker);
    const px = lp?.price ?? fetched[e.ticker]?.price ?? null;
    const chg = lp?.changePct ?? fetched[e.ticker]?.changePct ?? null;
    return { ticker: e.ticker, name: e.name, category: e.cat, tag: e.tag, action: e.action, rationale: e.rationale, price: px, changePct: chg,
      ...(e.sizingHint ? { sizingHint: e.sizingHint } : {}), ...(e.invalidation ? { invalidation: e.invalidation } : {}) };   // 레버리지 줄은 자기 비중·손절
  });
}

// ── 프롬프트 빌더 (investment-prompts.ts 포팅) ─────────────────────────────────
const TODAY = new Date().toISOString().slice(0, 10);
const li = TARGET_LANG ? `\nWrite ALL text in ${TARGET_LANG} except tickers/numbers/JSON keys.\n` : '';

function buildGroundingFacts(livePriceData) {
  const lines = [
    `[FACTS — MANDATORY]`,
    `System date: ${TODAY}`,
    // 정치 인물 임명/잔류 같은 사실은 [News] 에 명시된 경우만 인용 (prompt 단언 금지)
    `Ticker policy: S&P500 components, major ETFs, top-100 crypto, country ETFs (EWY/EWJ/EWZ/VGK etc.), Korean stocks (.KS)`,
    `BLOCKED: OTC/pink sheets (.OB/.PK), pure inverse/leveraged ETFs (SQQQ/TQQQ) as primary hold`,
  ];
  if (livePriceData) lines.push('', `[Live Prices]`, livePriceData);
  lines.push('[END FACTS]');
  return lines.join('\n');
}

let _doctrineCache; // judgment-doctrine.json 1회 로드 캐시
function loadJudgmentDoctrine() {
  if (_doctrineCache !== undefined) return _doctrineCache;
  try { _doctrineCache = JSON.parse(readFileSync(resolve(ROOT, 'data/judgment-doctrine.json'), 'utf8')); }
  catch { _doctrineCache = null; }
  return _doctrineCache;
}
let _wisdomCache; // investor-wisdom.json (Buffett 서한/Lynch/Soros/Kostolany distill) 1회 로드
function loadInvestorWisdom() {
  if (_wisdomCache !== undefined) return _wisdomCache;
  try { _wisdomCache = JSON.parse(readFileSync(resolve(ROOT, 'data/investor-wisdom.json'), 'utf8')); }
  catch { _wisdomCache = null; }
  return _wisdomCache;
}

function getGuruContext() {
  const lines = [
    '[GURU INVESTMENT FRAMEWORKS]',
    'Buffett: ROE>15%+FCF yield>2×bonds+moat → margin of safety entry',
    'Lynch: PEG<1 (P/E÷growth) → undervalued vs growth',
    'Greenblatt: EBIT/EV>10%+ROIC>25% → Magic Formula',
    'Druckenmiller: earnings momentum+liquidity expansion → concentrated position',
    'Graham: Graham Number = √(22.5 × EPS × BVPS) → buy below',
    'RULE: entryRationale MUST include ≥1 non-technical signal when data available.',
    'BAD: "50일선 지지" GOOD: "100일선+ROE18%FCF수익률8%→안전마진" or "린치PEG0.8→성장대비저평가"',
    '[END GURU FRAMEWORKS]',
  ];
  // 2026-06-17: 사용자 제공 7대 구루 + 철학 doctrine 주입 (정성 판단 보강 — 추격금지/안전마진/손절/추세/휩쏘방지).
  const doc = loadJudgmentDoctrine();
  if (doc?.principles?.length) {
    lines.push('', '[JUDGMENT DOCTRINE — 7대 구루 정성 원칙, entryRationale·종목선택에 반영]');
    for (const p of doc.principles) {
      if (p.theme === 'engine_guard') continue; // 코드 가드는 엔진이 강제 — 프롬프트 생략
      lines.push(`• ${p.id} [${(p.sources || []).slice(0, 3).join('/')}]: ${p.rule}`);
    }
    lines.push('CORE: 자본보존 우선 · 안전마진 있는 가격만(급등 추격 금지) · 손실 작게(손절 엄수, 물타기 금지) · 추세 존중(200MA) · moat/1위 · 방금 매도한 종목 즉시 재매수 금지.');
    lines.push('[END JUDGMENT DOCTRINE]');
  }
  // 2026-06-18: 투자 거장 서한/책 distill 주입 (Buffett 서한+Lynch/Soros/Kostolany). 토큰 절약 위해 rule 축약.
  const wis = loadInvestorWisdom();
  if (wis?.principles?.length) {
    lines.push('', '[GIANTS WISDOM — Buffett서한/Lynch/Soros/Kostolany 핵심, 판단 보강]');
    for (const p of wis.principles) {
      const rule = String(p.rule || '').replace(/\s+/g, ' ').slice(0, 64);
      lines.push(`• [${(p.sources || []).slice(0, 2).join('/')}] ${rule}`);
    }
    lines.push('[END GIANTS WISDOM]');
  }
  return lines.join('\n');
}

// ── 2026-07-04 (ChatGPT 리뷰 차용): flow claim contract — LLM 에게 "flow 가 뚜렷한가/어떤 동사로 부를까"
//   판단을 맡기지 않고, 결정론으로 만든 claim(진짜 flow=KRX 실측 vs 가격 proxy)만 계약으로 전달.
//   억지 언급(뚜렷하지 않은 날)과 "수익률→순유입" 의미 환각을 구조적으로 차단.
function buildFlowNarrativeEvidence(ctxRaw) {
  const claims = [];
  try {
    // 1) KR 진짜 flow — KRX 외국인·기관 순매수 실측. 판단은 kr-flow-claim.mjs 단일 소스.
    //   2026-09-10: 종전 임계는 **합계** |외국인+기관| ≥ 3,000억이었다. 09-09 에 외국인 -5,441억 ·
    //   기관 +6,343억 → 합계 +901억으로 미달해 계약이 아예 안 만들어졌고, 계약 없는 LLM 이
    //   "외국인 자금 유입을 견인했다"(실측은 순매도)를 발간했다. 합계가 작다는 건 수급이 없다는 뜻이
    //   아니라 둘이 반대로 크게 움직였다는 뜻이고, 그날이야말로 계약이 가장 필요하다.
    const krClaim = buildKrFlowClaim(ctxRaw?.koreaFlow);
    if (krClaim) claims.push(krClaim);
    // 1.2) 미국 실측 — ICI 주간 ETF net issuance (창설/상환 기반, 주간 지연). 뚜렷할 때만:
    //   |미국주식| ≥ $3B 또는 채권-미국주식 스프레드 ≥ $8B. '어디서→어디로'를 실측으로 서술 가능.
    const ff = ctxRaw?.fundFlows?.categories;
    if (ff && Number.isFinite(ff.domesticEquity) && Number.isFinite(ff.bond)) {
      const de = ff.domesticEquity, bd = ff.bond, we = Number.isFinite(ff.worldEquity) ? ff.worldEquity : null;
      if (Math.abs(de) >= 3000 || bd - de >= 8000) {
        // 2026-07-04 (사용자 "일반인도 이해하게"): B달러 → 억달러 (4,807M$ = 48억달러 — 감이 오는 단위).
        const fmtB = (v) => `${v >= 0 ? '+' : ''}${Math.round(v / 100)}억달러`;
        claims.push({
          id: 'ici_etf_issuance', kind: 'true_flow', market: 'US',
          text: `ICI 주간 실측(1주 지연, ~${ctxRaw.fundFlows.asOfWeekEnded}): 미국주식 ETF ${fmtB(de)}${we != null ? ` vs 해외주식 ${fmtB(we)}` : ''} · 채권 ${fmtB(bd)} 순창설(새로 설정된 ETF 물량 = 자금 유입)`,
          // thesis 결정론 삽입용 서사형 짧은 문장 — LLM 미이행 시 백스톱이 사용. 평이한국어 + '그래서 무슨 뜻인지'.
          shortText: de < 0 && (bd > 0 || (we ?? 0) > 0)
            ? `실제 돈의 흐름(주간 집계)을 보면 미국주식 ETF에서 약 ${Math.abs(Math.round(de / 100))}억달러가 빠져나와 ${[bd > 0 ? `채권(${fmtB(bd)})` : null, (we ?? 0) > 0 ? `미국 외 주식(${fmtB(we)})` : null].filter(Boolean).join('과 ')}으로 옮겨갔다 — 투자자들이 미국 주식의 위험을 줄이고 있다는 실측 신호다`
            : `실제 돈의 흐름(주간 집계)은 미국주식 ETF ${fmtB(de)}·채권 ${fmtB(bd)} — 새로 들어온 자금 기준의 실측치로, 시장에 돈이 ${de > 0 ? '들어오고' : '나가고'} 있다는 뜻이다`,
          allowedVerbs: ['순창설', '순상환', '자금 유입', '자금 이탈', 'net issuance'], confidence: 'medium',
        });
      }
    }
    // 1.3) 미국 실측 — ETF별 ΔSO (2026-07-04 이연 이행): 일별 해상도 창설/상환. |flow| ≥ $2B 또는
    //   SO 변화 ≥ 3%(+$0.5B) 일 때만 claim. ICI 와 방향 상충 시 둘 다 노출(모델이 최근성 우선 판단).
    const soFlows = (ctxRaw?.etfSoFlows ?? []).filter((e) => e.flowUsd != null);
    if (soFlows.length) {
      const top = soFlows.filter((e) => Math.abs(e.flowUsd) >= 2e9 || (Math.abs(e.dSharesPct) >= 3 && Math.abs(e.flowUsd) >= 5e8)).slice(0, 3);
      if (top.length) {
        const fmtSo = (e) => `${e.ticker} ${e.flowUsd >= 0 ? '+' : ''}${Math.round(e.flowUsd / 1e8)}억달러 ${e.flowUsd >= 0 ? '유입(신규 설정)' : '이탈(환매)'}(${e.days}일)`;
        claims.push({
          id: 'etf_so_delta', kind: 'true_flow', market: 'US',
          text: `ETF별 실측 자금(발행 물량 변화 기준, ~${top[0].asOf}): ${top.map(fmtSo).join(' · ')}`,
          shortText: `ETF 발행 물량 변화로 본 실제 자금은 ${top.slice(0, 2).map(fmtSo).join(', ')} 흐름이다`,
          allowedVerbs: ['창설', '상환', '자금 유입', '자금 이탈'], confidence: 'medium',
        });
      }
    }
    // 1.5) 로테이션 서사(어디서→어디로) — capital-flows rotations1w (가격 proxy 지만 '이동' 형식의 핵심).
    const rots = ctxRaw?.capital?.flow?.rotations1w ?? [];
    if (rots.length) {
      const r0 = rots[0];
      claims.push({
        id: 'rotation_proxy_1w', kind: 'return_proxy',
        text: `${r0.from}→${r0.to} 로테이션(1주 수익률 스프레드 ${(r0.magnitude ?? 0).toFixed(1)}%p — 가격 기준 proxy)`,
        allowedVerbs: ['로테이션', '수익률 우위', '상대강도', '이동 조짐(가격 기준)'],
        forbiddenVerbs: ['순매수', '순유입', '자금 유입액'], confidence: 'medium',
      });
    }
    // 1.7) 섹터간 로테이션 (2026-07-04 사용자 "섹터나 자산간에도 다 들어가있지?"): 11 GICS 섹터 ETF
    //   1w 스프레드 ≥ 5%p 일 때 — 가격 proxy 명시. 섹터 *실측*은 ETF-SO 바스켓의 GICS 11종이 담당(1.3).
    const sectors = (ctxRaw?.capital?.sectorPerformance ?? []).filter((s) => typeof s.ret1w === 'number');
    if (sectors.length >= 4) {
      const sSorted = [...sectors].sort((a, b) => b.ret1w - a.ret1w);
      const sTop = sSorted[0], sBot = sSorted[sSorted.length - 1];
      if (sTop.ret1w - sBot.ret1w >= 5) {
        claims.push({
          id: 'sector_rotation_proxy_1w', kind: 'return_proxy',
          text: `섹터 로테이션(가격 기준): ${sBot.label}(${sBot.ticker} ${sBot.ret1w >= 0 ? '+' : ''}${sBot.ret1w.toFixed(1)}%)→${sTop.label}(${sTop.ticker} ${sTop.ret1w >= 0 ? '+' : ''}${sTop.ret1w.toFixed(1)}%) 1주 스프레드 ${(sTop.ret1w - sBot.ret1w).toFixed(1)}%p`,
          allowedVerbs: ['섹터 로테이션', '수익률 우위', '상대강도'],
          forbiddenVerbs: ['순매수', '순유입', '자금 유입액'], confidence: 'medium',
        });
      }
    }
    // 2) 가격수익률 proxy — 자산군 1w 스프레드 ≥ 3%p 일 때만(뚜렷).
    const assets = (ctxRaw?.capital?.assets ?? []).filter((a) => typeof a.ret1w === 'number');
    if (assets.length >= 2) {
      const sorted = [...assets].sort((a, b) => b.ret1w - a.ret1w);
      const lead = sorted[0], lag = sorted[sorted.length - 1];
      if (lead.ret1w - lag.ret1w >= 3) {
        claims.push({
          id: 'asset_return_rotation_proxy', kind: 'return_proxy',
          text: `${lead.label ?? lead.ticker} 1주 ${lead.ret1w >= 0 ? '+' : ''}${lead.ret1w.toFixed(1)}% vs ${lag.label ?? lag.ticker} ${lag.ret1w >= 0 ? '+' : ''}${lag.ret1w.toFixed(1)}% — 가격수익률 기준 rotation proxy`,
          allowedVerbs: ['수익률 우위', '상대강도', '상대적 강세/부진'],
          forbiddenVerbs: ['순매수', '순유입', '자금 유입', '유입액'], confidence: 'medium',
        });
      }
    }
  } catch { /* 비치명 — evidence 없이 진행 */ }
  const primary = claims.find((c) => c.kind === 'true_flow') ?? claims[0] ?? null;
  // 2026-07-04: 3→4 — 섹터 로테이션 claim 추가로 상한 확장 (KR·ICI·ΔSO·섹터/국가 로테이션 공존 가능).
  return { shouldMention: !!primary, primaryClaim: primary, allClaims: claims.slice(0, 4) };
}

// flow contract 위반 백스톱(결정론) — thesis 는 건드리지 않고 macroAnalysis 에만 개입(히어로 문구 보호).
//   ① claim 이 return_proxy 뿐인데 유입액성 동사가 나오면 수익률 표현으로 교정(좁은 패턴만)
//   ② shouldMention 인데 미언급이면 macroAnalysis 끝에 결정론 문장 append
function enforceFlowNarrativeContract(report, flowEvidence) {
  try {
    const primary = flowEvidence?.primaryClaim;
    const hasTrueFlow = flowEvidence?.allClaims?.some((c) => c.kind === 'true_flow');
    // 2026-07-05: KR 수급 *방향 모순* corrector — 07-05 noon 실증(실측 순매수인데 "외국인 매도세 지속" 발간).
    //   verify (b3++) 검출만 있던 detector-without-corrector 해소. 모순 문장 제거 후 아래 keyToken 미언급
    //   백스톱이 실측 claim 을 결정론 append → 제거+복원이 한 계약 안에서 완결. 학습 적재는 호출부(_sanitized).
    const _krClaim = (flowEvidence?.allClaims ?? []).find((c) => c.id === 'kr_smart_flow');
    // 2026-09-23: 종전엔 `if (_krClaim)` 으로 감싸 **claim 이 있을 때만** 불렀다.
    //   그런데 2026-09-10 에 fixKrFlowContradiction 안에 "claim 이 없으면 regionStances.korea.thesis
    //   로 떨어진다" 는 폴백을 넣었다. 호출부를 안 고쳐서 그 폴백은 만든 날부터 **죽은 코드**였다.
    //   오늘 afternoon 회차가 정확히 그 구멍으로 샜다 — 실측 "외국인 794억 순매도" 인데
    //   thesis 에 "원화 강세가 외국인 자금 유입을 촉진" 을 발간했고, 검출기만 잡아 push 가 막혔다.
    //   (확인: 같은 보고서에 교정기를 claim 없이 직접 부르니 nFix=1 로 고쳐진다.)
    //   함수를 고쳤으면 그 앞의 관문도 같이 봐야 한다. 이제 무조건 부르고, 판단은 함수가 한다.
    {
      const { nFix: nKrDir, log: krDirLog } = fixKrFlowContradiction(report, _krClaim?.text ?? '');
      if (nKrDir) {
        const src = _krClaim ? String(_krClaim.text) : String(report?.regionStances?.korea?.thesis ?? '(regionStances 폴백)');
        console.log(`  [flow-contract] KR 수급 방향모순 교정 ${nKrDir}필드 (${krDirLog.join(',')}) — 실측: ${src.slice(0, 50)}`);
        report._krFlowDirFix = { nFix: nKrDir, log: krDirLog, claim: src.slice(0, 80) };
      }
    }
    const fixVerbs = (s) => typeof s === 'string'
      ? s.replace(/(자금|돈)이?\s*(대규모\s*)?(순)?\s*유입/g, '수익률 우위 흐름').replace(/유입액/g, '상대수익률')
      : s;
    if (!hasTrueFlow) {  // 진짜 flow 근거가 없을 때만 유입성 동사 교정 (KR 실측 있으면 정당한 표현이라 보존)
      for (const k of ['thesis', 'macroAnalysis']) { const before = report[k]; report[k] = fixVerbs(report[k]); if (before !== report[k]) console.log(`  [flow-contract] ${k}: 유입성 동사 → 수익률 표현 교정(proxy-only)`); }
    }
    if (primary && flowEvidence.shouldMention) {
      const joined = `${report.thesis ?? ''} ${report.macroAnalysis ?? ''}`;
      // 2026-07-04: 평이어 전환 후 "사들이며/팔며" 같은 일상어 서술도 언급으로 인정 (regen3 실증 —
      //   thesis 가 KR 수급을 평이어로 이미 서술했는데 macro 에 같은 claim 중복 append 되던 것).
      const keyToken = primary.kind === 'true_flow' ? /(순매수|순매도|사들|팔아치|매수세|매도세|억원어치)/ : /(수익률\s*우위|상대강도|rotation|로테이션)/;
      if (!keyToken.test(joined)) {
        report.macroAnalysis = `${(report.macroAnalysis ?? '').trim()} 자산이동 관점에서는 ${primary.text}.`.trim();
        console.log(`  [flow-contract] 미언급 → macroAnalysis 결정론 append (${primary.id})`);
      }
      // 2026-07-04 (사용자 "여전히 자산흐름이 안 느껴진다"): '어디서→어디로' *이동* 충족 별도 판정 —
      //   afternoon 실증: KR 수급 잔액 한 줄로 keyToken 은 충족됐지만 이동 서사(ICI 미국주식→채권/해외,
      //   로테이션)는 전부 탈락. 이동형 claim 이 있는데 서사에 이동 표현이 없으면 결정론 append.
      const moveClaim = (flowEvidence.allClaims ?? []).find((c) => /→| vs /.test(c.text));
      if (moveClaim) {
        const joined2 = `${report.thesis ?? ''} ${report.macroAnalysis ?? ''}`;
        const hasMove = /→|로테이션|빠져나와[^.]{0,40}(옮겨|이동|들어)/.test(joined2) ||
          (/(상환|이탈|순매도|유출|빠져나)/.test(joined2) && /(창설|유입|순매수|옮겨가|들어오|들어가)/.test(joined2) && /(채권|해외|미국주식|미국 외 주식|ETF)/.test(joined2));
        if (!hasMove) {
          // 2026-07-04 재생성 실증: 프롬프트 강제(★)로도 30B 가 이동 문장을 계속 누락 → *thesis* 에 결정론
          //   합성문장(shortText — 실측 수치 그대로, 환각 불가) append. 사용자 "좀 길게 써도 되" 승인.
          //   길이 가드: 초과 시 macroAnalysis 꼬리 앞 삽입으로 폴백.
          const sent = moveClaim.shortText ?? `돈의 이동: ${moveClaim.text}`;
          if (typeof report.thesis === 'string' && (report.thesis.length + sent.length) <= 340) {
            report.thesis = `${report.thesis.trim().replace(/\.?$/, '.')} ${sent}.`;
            console.log(`  [flow-contract] 이동 서사 미충족 → thesis 결정론 append (${moveClaim.id})`);
          } else {
            const [body2, ...tail2] = String(report.macroAnalysis ?? '').split(' | ');
            report.macroAnalysis = [`${body2.trim()} ${sent}.`, ...tail2].join(' | ');
            console.log(`  [flow-contract] 이동 서사 미충족 → macroAnalysis 결정론 append (thesis 길이 초과, ${moveClaim.id})`);
          }
        }
      }
    }
  } catch (e) { console.warn('  [flow-contract] skip:', e?.message); }
  return report;
}

function buildMacroPrompt(ctx, vix, session, flowEvidence = null) {
  // flow claim contract 블록 — LLM 은 아래 계약된 claim/동사만 사용(판단·명명 재량 제거).
  const fe = flowEvidence;
  const flowContract = fe ? [
    '[Flow Claim Contract — 결정론 계약: 자산이동 서술은 이 계약만 따르라]',
    `shouldMention: ${fe.shouldMention}`,
    ...(fe.primaryClaim ? [
      `primaryClaim(${fe.primaryClaim.kind}): ${fe.primaryClaim.text}`,
      `허용 표현: ${(fe.primaryClaim.allowedVerbs ?? []).join(', ')}`,
      ...(fe.primaryClaim.forbiddenVerbs?.length ? [`금지 표현: ${fe.primaryClaim.forbiddenVerbs.join(', ')} (가격수익률 proxy 를 자금유입으로 부르지 마라)`] : []),
    ] : []),
    // 2026-07-04 (사용자 "자금 흐름 내용없는데"): 수급 한 줄로 끝내지 말고 '어디서→어디로' 이동 서사까지 —
    //   secondary claim(로테이션)이 있으면 함께 녹이도록 계약에 노출.
    ...(fe.allClaims ?? []).slice(1, 3).map((c, i) => `claim${i + 2}(${c.kind}): ${c.text} | 허용 표현: ${(c.allowedVerbs ?? []).join(', ')}`),
    'shouldMention=false 면 자산이동을 언급하지 마라(억지 금지). true 면 primaryClaim 을 thesis 또는 macroAnalysis 에 자연스럽게 녹여라.',
    // 2026-07-04 (사용자 "여전히 자산흐름이 안 느껴진다"): 수급 잔액 나열 ≠ 자산이동. 이동형 claim 강제.
    ...((fe.allClaims ?? []).some((c) => /→| vs /.test(c.text)) ? [
      '★ 위 claim 중 *이동형*(A→B, "X vs Y" 대비 구조)이 있다 — thesis 는 반드시 그 *이동 방향*(어디서 나와 어디로 들어가는지, 예: "미국주식 ETF에서 순상환된 자금이 채권·해외주식으로")을 1개 이상 포함하라. 수급 금액 한 줄(예: "외국인 1.9조 순매수")만으로는 자산이동 서술로 인정되지 않는다.',
    ] : []),
    '- ⚠️ 등락률(%) 인용 시 반드시 그 *대상*(KOSPI/코스닥/EWY/S&P500/종목명)을 명시 — "1주 -12.1%의 약세"처럼 주어 없는 등락 서술 금지.',
  ].join('\n') : '';
  const sc = session === 'morning' ? 'Post US-close' : session === 'afternoon' ? 'Post Asia-close' : session === 'noon' ? 'Asia mid-session (KR 점심)' : session === 'midnight' ? 'Asia pre-open / US after-close' : 'Pre US-open';
  const focus = getSessionFocus(session);
  return [
    `You are a macro strategist. Session: ${sc} ${TODAY}.${li}`,
    `⚠️ 주력시장을 세션 시간대로 *고정하지 말 것* — 입력 데이터에서 *그날 시그널(지수 변동폭·모멘텀·리스크 이벤트·수급)이 가장 강한 시장*을 네가 판단해 macroAnalysis·thesis 를 그 시장 중심으로 *먼저* 리드하라 (KR 이 강하면 KOSPI 외국인/기관 수급·원달러·아시아, US 가 강하면 S&P500/Nasdaq·연준/CPI/빅테크). 단, KR·US *양 시장 모두* 각자의 현재 장 phase(KR: ${focus.marketPhases?.kr ?? '—'} / US: ${focus.marketPhases?.us ?? '—'}) 맥락을 반드시 포함 — 어느 쪽도 생략 금지. 한쪽이 주력이어도 다른 쪽 장 상황(개장 전/장중/마감)은 짧게라도 다뤄라.`,
    PHASE_NOTE,   // 2026-11-13: 숫자 성격(장중/종가)은 값 대신 규칙 한 문장으로 — lib/market-phase phaseNote
    '',
    `[Index Levels] ${ctx.indexLevels || 'No data'}`,
    `[Macro Indicators] ${ctx.macro || 'No data'}`,
    `[Sentiment + FedWatch] ${ctx.sentiment || 'No data'}`,
    `[VIX] ${vix || 'No data'}`,
    `[Credit Balance] ${ctx.credit || 'No data'}`,
    `[Upcoming High-Impact Events] ${ctx.econCal || 'No data'}`,
    `[COT Positioning] ${ctx.cot || 'No data'}`,
    // 2026-07-04 (사용자 "자산이동도 같이 분석해야"): 자산이동 블록 — narrative 에만 가고 thesis(홈 히어로
    //   문구) 입력엔 빠져 있던 갭. fact-check 4581/4582 규칙(수익률≠유입액, 수급 방향 고정)이 그대로 적용됨.
    `[Capital Flow — 자산이동, *최근 1w 우선 정렬* (4w 는 맥락·accel↑/reversal↕=최근성 시그널) — ⚠️가격수익률 proxy, 실측 자금유입 아님] ${ctx.flows || 'No data'}`,
    `[KR Flow — 외국인 수급 실측(일별)] ${ctx.koreaFlow || 'No data'}`,
    `[US Fund Flows — ICI 주간 net issuance 실측(주간 지연) + ETF별 ΔSO 창설/상환 실측(일별)] ${ctx.fundFlows || 'No data'}`,
    `[TIC — 외국인 미국채 보유 실측(월간, ~6주 지연 — 배경 맥락 전용, 최근 이동과 혼동 금지)] ${ctx.ticFlows || 'No data'}`,
    flowContract,
    '- ⚠️ 자산이동 서술은 *가장 최근*(1w·reversal/accel 시그널·외인 당일/최근 순매수) 우선 — 4w 는 배경 맥락으로만. 최근과 4w 방향이 다르면 최근을 따르되 반전임을 명시.',
    `[Macro Narratives — 구조적 힘 강도(↑heating/↓cooling, 관련종목·섹터 모멘텀 파생)] ${ctx.narratives || 'No data'}`,
    `[Sector Leadership — 실 섹터 성과 1w/4w] ${ctx.sectorLeadership || 'No data'}`,
    `[Commodity Curves] ${ctx.commodity || 'No data'}`,
    `[News — 연준발언 우선] ${ctx.news || 'No data'}`,
    // 2026-11-07: 많이 보도된 이슈 — 최근 12건만 보던 [News] 가 11/03 미국 중간선거를 통째로 놓쳤다(lib/news-topics 머리말).
    ...(ctx.hotTopics ? [ctx.hotTopics] : []),
    '',
    '⚠️ FACT-CHECK RULES (2차 검증):',
    '- thesis/macroAnalysis 에 [Macro Indicators] + [News] 에 명시된 사실만 사용.',
    '- 특정 인물 임명/잔류/사임 (예: Powell, Bessent) 같은 정치 인물 발언 금지 — 입력에 없으면 추측 X.',
    '- "파월 잔류", "트럼프 정책" 같은 정치 이벤트는 [News] 에 명시된 경우만 인용.',
    '- 추측/일반화 (예: "AI 인프라 확장") 보다 구체 수치 (예: "CPI 3.78%, NVDA Q1 +73%") 우선.',
    '- ⚠️ 제공된 CPI 수치는 *헤드라인(전체) CPI* 다 — "핵심/근원(core) CPI"라고 칭하지 말 것 (core 는 통상 더 낮은 별도 수치라 헤드라인 값을 core 로 라벨하면 오류). 그냥 "CPI" 또는 "헤드라인 CPI"로.',
    '- ⚠️ [Macro Indicators] 에 "발표완료" 로 표시된 이벤트(FOMC/CPI/NFP 등)는 *이미 발생한 결과*다 — "전망/예상/예정/할 것" 같은 미래형 금지, 발생한 사실로 서술 (예: "연준이 6월 FOMC 에서 3.75% 동결했다"). "예정 고임팩트" 만 미래 이벤트.',
    '- ⚠️ 지수 레벨(KOSPI/KOSDAQ/S&P500/Nasdaq)·VIX 는 [Index Levels] 에 *명시된 값만* 인용. 데이터에 없으면 절대 레벨을 지어내지 말 것(예: 기억 기반 "KOSPI 2,780선" 같은 창작 금지).',
    '- ⚠️ 재무지표 %(매출 YoY·이익률 등)와 주가 등락률(%)을 *혼동 금지* — 예: 매출 +46.8% YoY 를 "주가 46.8% 상승"으로 쓰지 말 것. 종목 % 등락은 입력 데이터에 명시된 값만.',
    '- ⚠️ COT 포지션·수급 수치는 [COT Positioning] 등 입력에 명시된 값만 — 없는 포지션/수급 수치 창작 금지.',
    '- ⚠️ thesis 의 "X 주도/강세" 주장은 [Sector Leadership] 와 일치해야 함 — 1w 부진(약세) 섹터를 "주도/강세"로 쓰지 말 것. ⚠️추세반전 표시 섹터는 "주도"가 아니라 "조정/반전"으로 기술.',
    // 2026-06-16 라이브 noon 전수감사 결함 차단: 수익률→자금유입 둔갑, 수급 방향 역전, 금리커브 bp 창작.
    '- ⚠️ 수익률(return)과 자금유입/순매수규모(flow)는 전혀 다른 수치 — "4주 수익률 18%"를 "외국인 18% 유입/순매수"로 바꿔 쓰지 말 것. 수익률은 "수익률/상승률"로만 인용.',
    '- ⚠️ 외국인/기관 수급 *방향*(순매수·순매도·둔화·이탈)은 [Capital Flow]·[Regional] 입력에 명시된 방향만 — 입력이 "순매수 둔화/순매도"인데 "순매수 지속/5일 연속 순매수"로 쓰지 말 것(방향 역전 금지).',
    // 2026-06-17 (사용자: "순매도 둔화가 리스크" 모순 지적). 수급 valence(가치) 고정.
    '- ⚠️ 수급 valence: 순매도 둔화·순매수 전환/유입 = *긍정*(매도압력 완화 / 매수세 유입 → 지지·안정 요인). 절대 "리스크/위험/제약"으로 쓰지 말 것. 리스크가 되는 것은 *순매수 둔화* 또는 *순매도 확대*. (예: "순매도 둔화가 리스크로 작용" = 모순·금지.)',
    // 2026-06-17 (사용자: "000660.KS 가 왜 회사이름으로 안 나옴"). 후처리도 치환하지만 prompt 에서도 명시.
    '- ⚠️ 한국 종목은 *회사명*으로 표기 — 6자리 티커코드(예: 000660.KS, 005930.KS)를 본문에 그대로 쓰지 말 것. "SK하이닉스", "삼성전자" 처럼 이름으로.',
    '- ⚠️ 금리커브 기울기는 [Macro] 의 "금리커브 N.NNp" 값만 인용 — bp 로 임의 변환하거나 없는 "정상적(40bp)" 같은 값을 창작하지 말 것.',
    '- ⚠️ 한자(漢字) 절대 금지 — 국가·통화 포함 전부 한글(미국/중국/일본/달러/원). 부득이 비한글이면 영어(US, USD)가 한자보다 낫다. "對中"❌→"대중국"✅, "兌"❌.',
    // 2026-07-04 (사용자 "thesis 서술 품질 개선") — noon 실증 결함 3종의 근원 억제.
    '- ⚠️ 서술 품질: ①모든 등락%는 *대상을 같은 절에* 명시 — ETF 수익률(EWY 등 달러표시)은 "EWY(달러 기준) 1주 -12.1%"처럼 지수(KOSPI)와 혼동되지 않게. ②thesis 와 macroAnalysis 에 *같은 문장 재사용 금지* — thesis 는 동인↔긴장의 압축 헤드라인, macroAnalysis 는 국면 해석·수치 전개로 층위를 다르게. ③"시사한다/반영한다" 같은 술어를 한 응답에 2회 이상 반복하지 말고 인과로 연결(…가 …를 누르며, …로 이어져). ④금액은 "1조 9,922억원"처럼 조·억 단위(5자리 억원 나열 금지).',
    '',
    `Write ALL text values in ${TARGET_LANG}. Respond ONLY in pure JSON, no markdown, no explanation:`,
    `{"macroAnalysis":"[${TARGET_LANG} *서술형 단락*, 핵심만 2-3 문장, 180-320자 — 인플레·성장·유동성·신용 국면을 핵심 수치(CPI/금리/곡선/스프레드/VIX/DXY)와 함께 해석하되 국면 해석 + 변곡 포인트 1개만, 군더더기 없이. 단문/항목 나열 금지, 문장으로 연결]",`,
    `"technicalAnalysis":"[${TARGET_LANG} *서술형*, 핵심만 1-2 문장, 110-200자 — VIX·금리곡선·주요지수 모멘텀 수치와 그 단기 추세/리스크를 흐르는 문장으로 서술]",`,
    `"fundamentalAnalysis":"[${TARGET_LANG} *서술형*, 핵심만 2 문장, 150-260자 — earnings surprise·valuation·기관 신호 수치와 그 방향성·함의를 흐르는 문장으로 서술]",`,
    // 2026-07-04 (사용자 "여전히 자산흐름이 안 느껴진다 → 더 길어도 되, 일반인도 이해하게"): 80-150자 예산이
    //   이동 서사를 매번 밀어내던 근원 — 200-400자·3-4문장 + '돈의 이동' 전용 문장 + 평이한국어 강제.
    `"thesis":"[${TARGET_LANG} *설명형 서술*, 4-5 문장, 250-450자. 대상 독자 = 금융 배경지식 없는 일반인 — 뉴스 앵커가 시청자에게 오늘 시장을 설명하듯 쓰라. ★핵심 규칙(설명 방식): 모든 수치 뒤에는 반드시 '그래서 이것이 무슨 뜻인지'를 일상어로 붙여라 — 수치 나열·압축 금지. 나쁜 예(금지): '순매수 1조 9,922억원이 지지력을 시사하나 1주 -12.1%의 약세는 조정 국면을 시사한다' — 압축·전문용어·시사한다체. 좋은 예(⚠️문체 템플릿일 뿐 — [—] 자리는 반드시 오늘 입력 데이터의 실제 수치·방향으로 채워라. 이 예문 문장을 그대로 복사하면 오답): '오늘 [시장]에서는 [주체]가 [—]어치를 [사들이며/팔며] 주가를 [떠받쳤다/눌렀다]. 다만 [환산/비교 기준]으로 보면 [—]% [올라/빠져] 있어, [힘의 비교를 일상어로]. 돈의 흐름을 보면 [빠지는 자산]에서 약 [—]가 빠져나와 [들어가는 자산]으로 옮겨가는 중인데, 이는 투자자들이 [의미]하고 있다는 뜻이다. 요컨대 [일반인용 결론 한 줄].' ★구조 3요소: ①오늘의 핵심 동인(수치+그 의미) ②*돈의 이동* — [Flow Claim Contract] 이동형 claim(A→B)이 있으면 '돈이 어디서 나와 어디로 가는지 + 그것이 투자자 심리로 무슨 뜻인지'를 전용 문장으로(이동형 claim 없으면 생략, shouldMention=false 면 자산이동 언급 금지) ③마지막 문장은 반드시 '요컨대/정리하면'으로 시작하는 일반인용 한 줄 결론. ★용어: 티커·전문용어는 괄호로 짧게 풀기('EWY(미국에 상장된 한국주식 ETF)'), 시사한다/반영한다 반복 금지, 금액은 '1조 9,922억원'·'48억달러' 형식(B달러 금지). ★주력시장은 그날 시그널이 가장 강한 시장(KR/US)을 먼저, 다른 쪽도 한 문장 이상 — 어느 쪽도 생략 금지. 수치·사실은 전부 [입력 데이터]에서만.]",`,
    '"riskLevel":"low|medium|high",',
    `"riskEvents":[{"date":"YYYY-MM-DD","event":"[${TARGET_LANG}]","impact":"high|medium|low","watchFor":"[${TARGET_LANG} ≤60 chars]"}]}`,
    `Include 3-5 riskEvents (BOJ/ECB/Fed/NFP/CPI). Output JSON only, starting with {`,
  ].join('\n');
}

/**
 * 과거 30일 outcome 기반 ticker별 entry feedback — LLM 환각 prevention.
 * "ASML: 13/13 NE, avg entry $1370 vs actual $1497 → entry 9% 올려야 함" 같은 cue.
 */
function getEntryFeedbackBlock() {
  try {
    const stats = getEntryFeedbackStats();
    if (!stats.length) return '';
    // outlier 제거: NE 샘플 < 3 또는 gap > 20% 는 신뢰 불가 → cue 제거
    // "TOO LOW" → "median 통계" 로 톤 약화 (LLM over-correction 방지)
    const lines = stats.map(s => {
      const isKR = (s.ticker ?? '').endsWith('.KS');
      const fmt = n => n == null ? '?' : isKR ? `₩${Math.round(n).toLocaleString()}` : `$${n.toFixed(2)}`;
      const neRate = s.total ? Math.round(s.ne / s.total * 100) : 0;
      let cue = '';
      if (s.avg_ne_entry && s.avg_ne_actual && s.ne >= 3) {
        const gap = parseInt(((s.avg_ne_actual - s.avg_ne_entry) / s.avg_ne_actual * 100).toFixed(0));
        if (gap >= 4 && gap <= 15) cue = ` → past entry median was ${gap}% below actual (consider tighter zone)`;
        // gap > 15 또는 < -15 는 데이터 이상치 → cue 없음 (over-correction 방지)
      }
      const hitInfo = s.hits > 0 ? ` hit=${s.hits}` : '';
      return `  ${(s.ticker ?? '').padEnd(11)} NE=${s.ne}/${s.total} (${neRate}%)${hitInfo}${cue}`;
    });
    return [
      '[PAST PERFORMANCE — last 30d (informational, do NOT over-correct)]',
      ...lines,
      '',
    ].join('\n');
  } catch (e) { console.warn('  ⚠️ entry feedback 생성 실패:', e.message); return ''; }
}

/**
 * 2026-05-29: 매도 outcome + grid search 결과 → buy prompt 에 inject (Karpathy 양방향).
 *   - 매도 룰 type 별 적중률 (tune-sell-rules.mjs 결과)
 *   - target_near / stop_near grid search 최적 임계값
 *   → buy 측에서 target/stop 거리 설정 시 참고.
 */
function getSellLearningBlock() {
  try {
    const spec = JSON.parse(readFileSync(resolve(ROOT, 'data/sell-rules-tuned.json'), 'utf8'));
    if (!spec.gridSearch && (!spec.outcomeStats || Object.keys(spec.outcomeStats).length === 0)) return '';
    const lines = ['[SELL OUTCOME LEARNING — Karpathy cross-feedback to buy strategy]'];
    if (spec.gridSearch?.best) {
      const tn = spec.gridSearch.best.target_near;
      const sn = spec.gridSearch.best.stop_near;
      lines.push(`  Grid-tuned: target_near=${tn} (price/target ≥ ${tn} → sell signal), stop_near=${sn}`);
      lines.push(`  → BUY 측 권장: target 설정 시 +${Math.round((1 / tn - 1) * 100)}% 여유 두면 target_near 매도 신호 사전 잡힘`);
    }
    if (spec.outcomeStats) {
      const top = Object.entries(spec.outcomeStats)
        .filter(([, r]) => r.evaluated >= 3)
        .sort(([, a], [, b]) => (b.precisionPct ?? 0) - (a.precisionPct ?? 0))
        .slice(0, 3);
      if (top.length) {
        lines.push(`  적중률 top 룰: ${top.map(([k, r]) => `${k}(${r.precisionPct}%, n=${r.evaluated})`).join(' | ')}`);
      }
    }
    lines.push('');
    return lines.join('\n');
  } catch { return ''; }
}

function getRecentTickers() {
  try {
    const dir = resolve(import.meta.dirname ?? '.', '..', 'reports');
    // 2026-05-27: 종목 다양성 확보 — 최근 3 → 10 보고서 (5일치). 630 candidate 중 5.1%
    // 만 추천에 사용되던 문제 (메가 10종목 무한 반복) 완화.
    const files = readdirSync(dir).filter(f => f.endsWith('-ko.json')).sort().slice(-10);
    const seen = new Set();
    for (const f of files) {
      const r = JSON.parse(readFileSync(resolve(dir, f), 'utf8'));
      for (const p of r.portfolio ?? []) if (p.ticker) seen.add(p.ticker);
    }
    return [...seen];
  } catch { return []; }
}

/**
 * 2026-05-27 SkillOpt feedback loop: 최근 보고서의 quality_score 추세 + 부족 영역 추출.
 * generate-report-local 매 실행 시 prompt 의 [Quality Feedback] 섹션으로 주입 →
 * LLM 이 과거 약점 인지하여 자체 개선.
 */
function getRecentQualityFeedback() {
  try {
    // 2026-05-28: ESM .mjs 에서 require 미정의 — top-level import 로 변경.
    const db = new Database(resolve(ROOT, 'data/flowvium.db'), { readonly: true });
    const rows = db.prepare(`
      SELECT generated_at, quality_score, session, full_json
      FROM reports
      WHERE quality_score IS NOT NULL
      ORDER BY generated_at DESC LIMIT 5
    `).all();
    db.close();
    if (!rows.length) return '';
    const avg = rows.reduce((s, r) => s + r.quality_score, 0) / rows.length;
    // 가장 자주 누락된 quality check 항목 분석 (recent 5)
    const missingCounts = {};
    for (const r of rows) {
      try {
        const d = JSON.parse(r.full_json);
        if (!d.thesis || d.thesis.length <= 20) missingCounts.thesis = (missingCounts.thesis ?? 0) + 1;
        if (!d.macroAnalysis || d.macroAnalysis.length <= 30) missingCounts.macroAnalysis = (missingCounts.macroAnalysis ?? 0) + 1;
        if (!d.technicalAnalysis || d.technicalAnalysis.length <= 15) missingCounts.technicalAnalysis = (missingCounts.technicalAnalysis ?? 0) + 1;
        if ((d.portfolio?.length ?? 0) < 4) missingCounts.portfolioSize = (missingCounts.portfolioSize ?? 0) + 1;  // 2026-06-14: 12→4 (개수 강제 폐지, 고확신만 — 적은 건 정상, 생성부실만 패널티)
        if ((d.shortSqueeze?.length ?? 0) === 0) missingCounts.shortSqueeze = (missingCounts.shortSqueeze ?? 0) + 1;
        if ((d.insiderSignals?.length ?? 0) === 0) missingCounts.insiderSignals = (missingCounts.insiderSignals ?? 0) + 1;
        if ((d.companyChanges?.length ?? 0) === 0) missingCounts.companyChanges = (missingCounts.companyChanges ?? 0) + 1;
      } catch { /* skip */ }
    }
    const weak = Object.entries(missingCounts).filter(([, c]) => c >= 2).map(([k, c]) => `${k}(${c}/5)`).join(', ');
    const lastScore = rows[0].quality_score;
    const trend = lastScore < avg - 5 ? '하락' : lastScore > avg + 5 ? '상승' : '유지';
    return `[Quality Feedback — 최근 5보고서 평균 ${avg.toFixed(0)}/100, 직전 ${lastScore}, 추세 ${trend}]\n` +
      (weak ? `약점: ${weak} (이 영역 강화 필요)\n` : '강점 유지 중 — 모든 영역 정상\n');
  } catch (e) {
    console.warn('  ⚠️ getRecentQualityFeedback 실패:', e.message);
    return '';
  }
}

/**
 * 2026-05-29: 이전 portfolio 성과 피드백 — DB 의 최근 recommendation_outcomes 집계.
 * "지난 5건 추천 중 hit 2건 / NE 2건 / stop 1건. 만성 NE: MSFT 11회" 형식으로
 * LLM 에게 직접 노출 → 자가 학습 강화 (SkillOpt 의 outcome-aware skill update).
 *
 * 보고서 자체에도 portfolioOutcomes 필드로 추가 — 사용자 가시.
 */
function getPortfolioFeedback() {
  try {
    const db = new Database(resolve(ROOT, 'data/flowvium.db'), { readonly: true });
    // 2026-06-05: 종목 dedupe — 같은 종목이 하루 5세션 추천돼 raw 행으로 승률 내면 5.2x 중복(POSCO 19회)
    //   → "80% 승률"(실제 dedupe 59%) 허수를 LLM 에 주입하던 결함. ticker 별 최신 outcome 1개로 집계.
    const rows = db.prepare(`
      WITH ranked AS (
        SELECT r.ticker, o.outcome, o.pnl_pct, o.evaluated_at,
          ROW_NUMBER() OVER (PARTITION BY r.ticker ORDER BY o.evaluated_at DESC) rn
        FROM recommendation_outcomes o
        JOIN recommendations r ON r.id = o.recommendation_id
        WHERE r.action = 'buy'
          AND r.generated_at >= date('now', '-30 days')
      )
      SELECT ticker, outcome, pnl_pct FROM ranked WHERE rn = 1
      ORDER BY evaluated_at DESC LIMIT 30
    `).all();
    // 만성 NE/stop ticker
    const chronicNE = db.prepare(`
      SELECT r.ticker, COUNT(*) cnt
      FROM recommendation_outcomes o
      JOIN recommendations r ON r.id = o.recommendation_id
      WHERE r.action = 'buy' AND o.outcome = 'not_entered'
      GROUP BY r.ticker HAVING cnt >= 5 ORDER BY cnt DESC LIMIT 5
    `).all();
    db.close();
    if (!rows.length) return { feedback: '', summary: null };

    // 2026-06-12: 'sold'(매도엔진 청산) 집계 누락 fix — 매도엔진 가동(5/29) 후 최신 outcome 이
    //   대부분 sold 인데 hit/stop/NE 만 세서 "hit 0/stop 0" 죽은 피드백을 LLM 에 주입하던 결함.
    const counts = { hit_target: 0, stop_loss: 0, not_entered: 0, still_holding: 0, sold: 0, unknown: 0 };
    const tickerPnl = {};
    let soldPnlSum = 0, soldPnlN = 0, soldWins = 0;
    for (const r of rows) {
      counts[r.outcome] = (counts[r.outcome] ?? 0) + 1;
      if (r.outcome === 'sold' && r.pnl_pct != null) { soldPnlSum += r.pnl_pct; soldPnlN++; if (r.pnl_pct > 0) soldWins++; }
      if (r.pnl_pct != null) {
        if (!tickerPnl[r.ticker]) tickerPnl[r.ticker] = { sum: 0, n: 0 };
        tickerPnl[r.ticker].sum += r.pnl_pct;
        tickerPnl[r.ticker].n++;
      }
    }
    const total = rows.length;
    const closed = counts.hit_target + counts.stop_loss + counts.sold;
    const winRate = closed ? Math.round(((counts.hit_target + soldWins) / closed) * 100) : 0;
    const soldAvg = soldPnlN ? Math.round((soldPnlSum / soldPnlN) * 10) / 10 : null;
    const hitRate = ((counts.hit_target / total) * 100).toFixed(0);
    const neRate = ((counts.not_entered / total) * 100).toFixed(0);
    // 2026-05-29: hero card 용 통계 — top/bottom 3, 평균 PnL, alpha
    const evaluatedRows = rows.filter(r => r.pnl_pct != null);
    const avgPnl = evaluatedRows.length
      ? Math.round((evaluatedRows.reduce((a, r) => a + r.pnl_pct, 0) / evaluatedRows.length) * 10) / 10
      : null;
    const tickerAvg = Object.entries(tickerPnl).map(([t, v]) => ({ ticker: t, avg: Math.round((v.sum / v.n) * 10) / 10, n: v.n }));
    tickerAvg.sort((a, b) => b.avg - a.avg);
    const top3 = tickerAvg.slice(0, 3);
    const bottom3 = tickerAvg.slice(-3).reverse();
    // 시장 대비 알파. 2026-09-18: 벤치마크를 시장에 맞췄다(미국 SPY · 한국 코스피).
    //   종전엔 한국 종목도 SPY 와 비교해 9월 한국이 -4.55%p 로 보였는데, 코스피 기준으로는
    //   +0.75%p(이김)였다. 옛 행(bench_return 없음)은 spy_return 으로 떨어진다.
    const dbA = new Database(resolve(ROOT, 'data/flowvium.db'), { readonly: true });
    const alphaRow = dbA.prepare(`
      SELECT ROUND(AVG(o.pnl_pct - COALESCE(o.bench_return, o.spy_return)), 1) alpha,
             SUM(CASE WHEN o.pnl_pct > COALESCE(o.bench_return, o.spy_return) THEN 1 ELSE 0 END) beat,
             COUNT(*) n
      FROM recommendation_outcomes o JOIN recommendations r ON r.id = o.recommendation_id
      WHERE r.action='buy' AND r.generated_at >= date('now','-30 days') AND COALESCE(o.bench_return, o.spy_return) IS NOT NULL
    `).get();
      // 2026-08-22: 판정 관용(evaluate-recommendations: high >= target*0.98)이 2% 일찍 발동한다.
      //   실측 — hit_target 94건 중 실제 목표가 도달은 31건(33%), 나머지는 98~100% 구간이다.
      //   그 수를 그대로 주입하면 모델이 "목표 94회 달성" 으로 학습한다. 실제는 31회다.
      //   이 저장소는 같은 부류를 이미 한 번 고쳤다(위 5105행 주석: "80% 승률 허수 주입").
      //   관용 폭을 바꾸는 건 성과 측정 정책이라 여기서 정하지 않는다 —
      //   대신 두 수치를 다 말한다. 사실을 가리지 않는 것과 기준을 바꾸는 것은 다르다.
      const strictRow = dbA.prepare(`
        SELECT SUM(CASE WHEN o.high_seen >= r.target THEN 1 ELSE 0 END) strict, COUNT(*) n
        FROM recommendation_outcomes o JOIN recommendations r ON r.id = o.recommendation_id
        WHERE o.outcome='hit_target' AND o.high_seen IS NOT NULL AND r.target IS NOT NULL
          AND r.generated_at >= date('now','-30 days')
      `).get();
    dbA.close();
    const text =
      `[Portfolio Feedback — 최근 30일 ${total}건 buy 추천 평가]\n` +
      `종결 승률 ${winRate}% (${closed}건) | hit ${counts.hit_target}${strictRow?.n ? ` (실제 목표도달 ${strictRow.strict ?? 0}/${strictRow.n} — 나머지는 목표의 98~100% 구간)` : ''} / sold ${counts.sold}${soldAvg != null ? ` (avg ${soldAvg >= 0 ? '+' : ''}${soldAvg}%)` : ''} / stop ${counts.stop_loss} / NE ${counts.not_entered} (${neRate}%) / holding ${counts.still_holding}\n` +
      `평균 PnL ${avgPnl ?? '-'}% / SPY alpha ${alphaRow?.alpha ?? '-'}% / beat ${alphaRow?.beat ?? 0}/${alphaRow?.n ?? 0}\n` +
      (chronicNE.length ? `만성 NE 회피 (entry zone 시장가 위 자제): ${chronicNE.map(c => `${c.ticker}(${c.cnt}회)`).join(', ')}\n` : '');
    const summary = {
      total, ...counts,
      hitRate: parseFloat(hitRate),
      neRate: parseFloat(neRate),
      winRate, closed, soldAvg,  // 2026-06-12: 종결 승률 (engineReview 섹션용)
      avgPnl,
      spyAlpha: alphaRow?.alpha ?? null,
      beatSpy: alphaRow?.beat ?? 0,
      beatSpyTotal: alphaRow?.n ?? 0,
      top3, bottom3,
      chronicNE: chronicNE.map(c => ({ ticker: c.ticker, neCount: c.cnt })),
    };
    return { feedback: text, summary };
  } catch (e) {
    console.warn('  ⚠️ getPortfolioFeedback 실패:', e.message);
    return { feedback: '', summary: null };
  }
}

/**
 * 2026-05-29: 매도 후보 추출 + Karpathy pathway (closed loop).
 * 룰 score / 임계값 = data/sell-rules-tuned.json (tune-sell-rules.mjs 가 주 1회 자동 조정).
 * 하드코딩 X — JSON 변경하면 즉시 반영. 룰 outcome 학습 → 임계값 자가 조정.
 */
function loadSellRules() {
  try {
    return JSON.parse(readFileSync(resolve(ROOT, 'data/sell-rules-tuned.json'), 'utf8'));
  } catch (e) {
    console.warn(`  ⚠️ sell-rules-tuned.json 로드 실패: ${e.message} — sell 룰 비활성`);
    return null;
  }
}

// evaluateSellRule → src/lib/buy-sell-engine.mjs 로 통합(2026-06-19). import 사용.

/**
 * 매도 후보 ticker 별 기술/기본 데이터 fetch (Yahoo OHLCV + company-financials/dart).
 * 후보가 12개 이하라 비용 작음.
 */
async function fetchSellSignals(tickers) {
  const out = new Map();
  if (!tickers.length) return out;
  await Promise.all(tickers.slice(0, 24).map(async ticker => {
    const sig = { rsi: null, sma50: null, sma200: null, volPct: null, opMarginDecline: null, peRatio: null, peg: null, revenueYoY: null };
    try {
      const oh = await fetchOHLCV(ticker, '1y');
      if (oh?.closes?.length) {
        sig.rsi = computeRSI(oh.closes);
        sig.sma50 = computeSMA(oh.closes, 50);
        sig.sma200 = computeSMA(oh.closes, 200);
        if (oh.volumes?.length) sig.volPct = computeVolRatio(oh.volumes, 20, { partialLast: !!oh.partialLast });
      }
    } catch { /* skip */ }
    try {
      const isKR = ticker.endsWith('.KS') || ticker.endsWith('.KQ');
      const url = isKR
        ? `${SITE}/api/company-kr/${ticker.replace(/\.(KS|KQ)$/, '')}`
        : `${SITE}/api/company-financials/${ticker}`;
      const d = await FIN.get(url, 5000);
      if (d) {
        // US: latestAnnual.operatingMarginPct + previousAnnual 비교
        const cur = d.latestAnnual?.operatingMarginPct;
        const prev = d.annuals?.[1]?.operatingMarginPct;
        if (cur != null && prev != null) sig.opMarginDecline = prev - cur;
        sig.peRatio = d.peRatio ?? null;
        // PEG = P/E / growth rate
        const growth = d.revenueYoYPct ?? d.quarterlyRevenue?.[0]?.yoyPct;
        if (sig.peRatio && growth && growth > 0) sig.peg = sig.peRatio / growth;
        if (growth != null && Number.isFinite(growth)) sig.revenueYoY = growth;  // margin-decline veto 의 hyper-growth context
      }
    } catch { /* skip */ }
    out.set(ticker, sig);
  }));
  // 재무를 못 받은 종목은 '신호 없음' 이 아니라 '못 봄' 이다 — 심판 로그에 남긴다.
  const blind = tickers.slice(0, 24).filter((t) => FIN.misses().some((u) => u.endsWith(`/${t.replace(/\.(KS|KQ)$/, '')}`)));
  if (blind.length) console.warn(`  [sell-signals] ⚠️ 재무 못 받음 ${blind.length}/${Math.min(24, tickers.length)}: ${blind.join(',')} — 마진·PEG 신호를 못 봤다`);
  return out;
}

/**
 * 매수 룰 로드 + 매수 후보 평가 함수.
 * 4-stage scoring:
 *   Stage 1 (light): macro/sector/region/insider/squeeze/news/boost-list — 0초 비용
 *   Stage 2 (OHLCV): top 100 score 후보의 RSI/MA/volume fetch
 *   Stage 3 (financials): top 50 의 company-financials fetch → ROE/PE/PEG/Buffett moat
 *   Stage 4: top 30 → buildPortfolioPrompt 에 inject (LLM 이 최종 12 선택)
 */
function loadBuyRules() {
  try {
    return JSON.parse(readFileSync(resolve(ROOT, 'data/buy-rules-tuned.json'), 'utf8'));
  } catch (e) {
    console.warn(`  ⚠️ buy-rules-tuned.json 로드 실패: ${e.message}`);
    return null;
  }
}

// evaluateBuyRule → src/lib/buy-sell-engine.mjs 로 통합(2026-06-19). import 사용.

/**
 * Stage 2: top N 후보의 OHLCV fetch — RSI / 50MA / 200MA / volume.
 */
async function fetchBuyTechSignals(tickers) {
  const out = new Map();
  await Promise.all(tickers.slice(0, 100).map(async ticker => {
    const sig = { rsi: null, sma50: null, sma200: null, volPct: null, high52w: null, low52w: null, high20d: null, consolidationWeeks: null, volSpike20: null, ret20: null, daysSinceSpike: null, holdSinceSpike: null };
    try {
      const oh = await fetchOHLCV(ticker, '1y');
      if (oh?.closes?.length) {
        const closes = oh.closes;
        // 2026-11-26: 가격이 멈춘 종목(거래정지 의심) — 1년 내내 ₩2,294 인 메디콕스가 정량 최상위로 비중 13% 추천됐다(lib/halted-price.test).
        sig.haltedDays = haltedDays(closes);
        sig.halted = isHalted(closes, oh.volumes);
        sig.rsi = computeRSI(closes);
        sig.sma50 = computeSMA(closes, 50);
        sig.sma200 = computeSMA(closes, 200);
        if (oh.volumes?.length) sig.volPct = computeVolRatio(oh.volumes, 20, { partialLast: !!oh.partialLast });
        // 2026-10-01(10/2 자리 바로잡음 — 매도 신호 함수에 붙어 있었다) 전향 후보 volumeAbsorption 용(live 채점 미참여) — 거래량 스파이크·20일 수익률
        if (oh.volumes?.length) Object.assign(sig, volumeAbsorptionSignals(closes, oh.volumes));
        // 52w + 20d high / low
        sig.high52w = Math.max(...closes);
        sig.low52w = Math.min(...closes);
        // 2026-06-25 (ChatGPT 리뷰): 현재봉 제외(-21,-1) — 종전 slice(-20)은 당일 close 포함이라
        //   price_breakout_high(price>high20d)가 영구 불발. 직전 20봉 고가로 = 신고가 돌파 정상 발화.
        sig.high20d = closes.length >= 21 ? Math.max(...closes.slice(-21, -1)) : null;
        // consolidation weeks: 직전 N주 동안 ±5% 박스권
        const last100 = closes.slice(-100);
        if (last100.length >= 20) {
          let consolidatedDays = 0;
          const recentHigh = sig.high20d ?? Math.max(...last100.slice(-20));
          for (let i = last100.length - 1; i >= 0; i--) {
            if (Math.abs(last100[i] - recentHigh) / recentHigh > 0.05) break;
            consolidatedDays++;
          }
          sig.consolidationWeeks = Math.floor(consolidatedDays / 5); // 5 trading days = 1 week
        }
      }
    } catch { /* skip */ }
    out.set(ticker, sig);
  }));
  return out;
}

/**
 * Stage 3: top N 후보의 company-financials fetch — ROE / PE / PEG / op margin.
 */
async function fetchBuyFundSignals(tickers) {
  const out = new Map();
  await Promise.all(tickers.slice(0, 50).map(async ticker => {
    const sig = {};
    try {
      const isKR = ticker.endsWith('.KS') || ticker.endsWith('.KQ');
      const url = isKR
        ? `${SITE}/api/company-kr/${ticker.replace(/\.(KS|KQ)$/, '')}`
        : `${SITE}/api/company-financials/${ticker}`;
      const d = await FIN.get(url, 5000);
      if (d) {
        const cur = d.latestAnnual?.operatingMarginPct;
        const prev = d.annuals?.[1]?.operatingMarginPct;
        if (cur != null && prev != null) sig.opMarginExpand = cur - prev;
        sig.opMargin = cur;
        sig.roe = d.latestAnnual?.roePct ?? null;
        sig.peRatio = d.peRatio ?? null;
        sig.pbRatio = d.pbRatio ?? null;
        sig.revenueGrowth = d.revenueYoYPct ?? d.quarterlyRevenue?.[0]?.yoyPct ?? null;
        if (sig.peRatio && sig.revenueGrowth && sig.revenueGrowth > 0) sig.peg = sig.peRatio / sig.revenueGrowth;
        // Greenblatt: EBIT / EV (earnings yield)
        sig.earningsYield = d.earningsYield ?? null;
        sig.roic = d.roic ?? null;
      }
    } catch { /* skip */ }
    out.set(ticker, sig);
  }));
  return out;
}

// 2026-06-12: 레버리지/인버스 ETF 식별 — 추천은 허용(사용자 "레버리지도 추천해도 되"), 단
//   선물 롤오버/일일 리밸런싱 가치소멸 특성을 발간물 riskNote 에 결정론 경고로 자동 부착.
const LEVERAGED_ETF_SET = new Set(['UVXY', 'UVIX', 'SVXY', 'VIXY', 'TQQQ', 'SQQQ', 'SPXU', 'UPRO', 'SOXL', 'SOXS', 'SDOW', 'UDOW', 'TZA', 'TNA', 'LABU', 'LABD', 'FAS', 'FAZ', 'QLD', 'PSQ', 'SSO', 'SH', 'USD']);
let NAMES_FOR_ETF = {};
try { NAMES_FOR_ETF = JSON.parse(readFileSync(resolve(ROOT, 'data/company-names.json'), 'utf8')); } catch { /* */ }
function isLeveragedEtf(t) {
  return LEVERAGED_ETF_SET.has(t) ||
    /\b(ultra|2x|3x|-1x|inverse|leveraged|daily (bull|bear)|short (vix|s&p|qqq|dow))\b/i.test(NAMES_FOR_ETF[t] ?? '');
}

// 2026-06-13/14 ETF·현금성 ETF 판정은 lib/etf-filter.mjs 로 옮겼다(2026-10-15 — 엔진 장부 대조군이 같은 규칙을 쓰게).

// 2026-06-12: 시장별 쿼터 슬라이스 — 사용자 "KR 350+ 전 종목 다 고려?" 실측: stage-1 신호
//   (insider=SEC Form4·squeeze=US 공매도·뉴스갭=US IB)가 미국 위주라 KR(풀 35%)이 주간 top30 의
//   2%만 진입 — 룰 경쟁에서 구조적 배제. 시장 내 점수순으로 KR 슬롯을 보장해 시장중립 룰
//   (기술/기본 — Stage 2/3, KR 도 Yahoo OHLCV/재무 평가 가능)에서 공정 경쟁시킴. 미달 시 US backfill.
function sliceWithKrQuota(sorted, total, krSlots) {
  const kr = sorted.filter(c => c.market === 'kr').slice(0, krSlots);
  const picked = new Set(kr.map(c => c.ticker));
  const rest = sorted.filter(c => !picked.has(c.ticker)).slice(0, total - kr.length);
  return [...rest, ...kr].sort((a, b) => b.stage1Score - a.stage1Score);
}

async function buildBuyCandidates(livePrices, macroCtx = {}, topN = 30) {
  const ruleSpec = loadBuyRules();
  if (!ruleSpec?.rules?.length) return [];

  // ban-list / boost-list 로드
  const banList = new Set();
  const boostList = new Set();
  try {
    const bl = JSON.parse(readFileSync(resolve(ROOT, 'data/ban-list.json'), 'utf8'));
    for (const t of (Array.isArray(bl) ? bl : bl.tickers ?? [])) banList.add(typeof t === 'string' ? t : t.ticker);
  } catch { /* skip */ }
  try {
    const bl = JSON.parse(readFileSync(resolve(ROOT, 'data/boost-list.json'), 'utf8'));
    for (const t of (Array.isArray(bl) ? bl : [])) boostList.add(t.ticker ?? t);
  } catch { /* skip */ }

  // 메타데이터 (sector / market) 로드
  const tickerMeta = (() => {
    try { return JSON.parse(readFileSync(resolve(ROOT, 'data/candidate-tickers.json'), 'utf8')); }
    catch { return { meta: {} }; }
  })();

  // 2026-06-12(v3, 사용자 "레버리지도 추천해도 되"): 제외 없음 — 전 상품 퍼널 참여.
  //   레버리지/인버스는 발간직전 게이트에서 결정론 경고 라벨만 부착 (isLeveragedEtf, 모듈 스코프).

  // ── Stage 1 (light): 모든 livePrices ticker 에 대해 macro/sector/region/insider/squeeze/news/boost ──
  const allTickers = [...livePrices.keys()];
  console.log(`  [buy-cand Stage 1] ${allTickers.length} ticker 가벼운 score 계산...`);
    const stage1CtxNullCount = { total: 0, fields: {} };
  const stage1Scored = [];
  for (const ticker of allTickers) {
    if (banList.has(ticker)) continue;
    const pd = livePrices.get(ticker);
    if (!pd?.price) continue;
    const isKR = ticker.endsWith('.KS') || ticker.endsWith('.KQ');
    const meta = tickerMeta.meta?.[ticker] ?? {};
    // 2026-06-14: ETF 전부 제외 (사용자 "ETF는 ETF 섹션에서, 종목 추천엔 빼") — US cap'etf' + KR 브랜드.
    //   현금성/금리 ETF(52주<5%)도 포함. ETF 는 etfStrategy 섹션이 US/KR 분리 담당.
    if (isEtf(ticker, meta) || isCashLikeEtf(meta.name, pd.high52w, pd.low52w)) continue;
    const sectorKey = String(meta.sector ?? '').toLowerCase();
    const ctx = {
      ticker, price: pd.price, change1d: pd.change1d, sector: meta.sector,
      high52w: pd.high52w ?? null,  // 2026-06-12: stage-1 모멘텀 룰용 (시장중립 — KR 도 동작)
      market: isKR ? 'kr' : 'us',
      macroRiskLevel: macroCtx.riskLevel,
      vix: macroCtx.vix,
      fgScore: macroCtx.fgScore,
      sectorStance: macroCtx.sectorStanceMap?.get(sectorKey),
      regionStance: macroCtx.regionStanceMap?.get(isKR ? 'kr' : 'us'),
      newsPosRatio: macroCtx.newsSentimentMap?.get(ticker)?.posRatio ?? null,
      newsArticleCount: macroCtx.newsSentimentMap?.get(ticker)?.count ?? 0,
      newsGapScore: macroCtx.newsGapMap?.get(ticker) ?? null,
      optionsCallPrem: macroCtx.uoaMap?.get(ticker)?.callPrem ?? 0,    // 2026-06-13 UOA
      optionsPutPrem: macroCtx.uoaMap?.get(ticker)?.putPrem ?? 0,
      burstUpNotional: macroCtx.burstMap?.get(ticker)?.dir === 'up' ? macroCtx.burstMap.get(ticker).notional : 0,
      contractWin: macroCtx.contractMap?.get(ticker)?.type === 'contract_win' ? macroCtx.contractMap.get(ticker) : null,  // 2026-06-13 공급계약
      backlogYoYPct: macroCtx.backlogMap?.get(ticker)?.rpoYoYPct ?? null,  // 2026-06-13 수주잔고 증가율
      // 2026-06-13: 사전수집 재무 (사용자 "미리 수집") — 전 종목 stage-1 에서 펀더멘털 평가 (top-50
      //   깔때기 제약 제거). financials.json(US SEC + KR DART). revenueYoY/opMargin/roe.
      revenueYoY: macroCtx.finCacheMap?.get(ticker)?.revYoYPct ?? null,
      opMarginPct: macroCtx.finCacheMap?.get(ticker)?.opMarginPct ?? null,
      roePct: macroCtx.finCacheMap?.get(ticker)?.roePct ?? null,
      // 2026-06-14 (ChatGPT D0-5 차용): evaluateBuyRule 은 ctx.roe/opMargin/revenueGrowth 를 읽는데
      //   위 *Pct 이름과 불일치 → stage-1 fundamental 룰(roeAbove/revenueGrowth/buffettMoat)이 silent
      //   미발화였음. alias 로 정합(전 종목 0비용 펀더멘털 평가 목표 달성). opMarginExpand/peg 는
      //   financials.json 에 YoY-pp/peg 미수록 → Stage3 fetchBuyFundSignals 가 계속 담당.
      roe: macroCtx.finCacheMap?.get(ticker)?.roePct ?? null,
      opMargin: macroCtx.finCacheMap?.get(ticker)?.opMarginPct ?? null,
      revenueGrowth: macroCtx.finCacheMap?.get(ticker)?.revYoYPct ?? null,
      insiderFilings: macroCtx.insiderMap?.get(ticker) ?? 0,
      squeezeScore: macroCtx.squeezeMap?.get(ticker) ?? null,
      cascadeUpstream: macroCtx.cascadeUpstreamSet?.has(ticker) ?? false,
      boostListMember: boostList.has(ticker),
      banListMember: banList.has(ticker),
    };
      stage1CtxNullCount.total++;
      for (const [f, v] of Object.entries(ctx)) if (v === null || v === undefined) stage1CtxNullCount.fields[f] = (stage1CtxNullCount.fields[f] ?? 0) + 1;
    let cumScore = 0;
    const reasons = [];
    // 2026-06-13: 사전수집 재무가 있으면 fundamental 룰을 stage-1 에서 평가 (top-50 깔때기 제거).
    //   ctx.revenueYoY/opMargin/roe 가 finCache 에서 채워진 종목만 — 나머지는 종전대로 stage-3.
    const hasFinCache = ctx.revenueYoY != null || ctx.opMarginPct != null || ctx.roePct != null;
    for (const rule of ruleSpec.rules) {
      // Stage 1 = 데이터 없이 평가 가능한 룰 + (사전수집 있으면) fundamental.
      // technical / guru 는 Stage 2/3 에서 OHLCV/financials fetch 후 평가.
      if (['technical', 'guru'].includes(rule.category)) continue;
      if (rule.category === 'fundamental' && !hasFinCache) continue;  // 사전수집 없으면 stage-3 로
      if (rule.category === 'price' && !['price_oversold_gap', 'price_momentum_52w_high'].includes(rule.id)) continue; // 나머지 가격은 Stage 2
      if (rule.category === 'rotation' && !['rotation_defensive'].includes(rule.id)) continue; // 나머지 회전은 Stage 3
      const r = evaluateBuyRule(rule, ctx);
      if (r) { cumScore += rule.score; reasons.push({ ruleId: rule.id, category: rule.category, score: rule.score, reason: r }); }
    }
    if (cumScore <= -50) continue; // ban
    // 2026-08-20: change1d 를 후보에 실어 Stage 2 로 넘긴다. 종전에는 price 만 넘겨서 Stage 2 ctx 에
    //   change1d 가 영구 결측이었고, 이를 요구하는 룰이 DB 4,092행 전체에서 0건 발화했다
    //   (tech_volume_surge=live 룰 사망, shadow_buy_trend_pullback=전향연구 가설 미검증).
    //   Stage 1 은 같은 값을 ctx 에 넣어 이미 쓰고 있었다 — 투영에서만 빠진 데이터 흐름 결함이다.
    if (cumScore > 0) stage1Scored.push({ ticker, sector: meta.sector ?? 'Unknown', market: isKR ? 'kr' : 'us', stage1Score: cumScore, reasons, price: pd.price, change1d: pd.change1d ?? null });
  }
    // 2026-08-22: '평가했는데 조건 미충족' 과 '입력이 없어 평가 불가' 를 구분해 알린다.
    //   실측 배경 — 최근 12개 보고서에서 macro 카테고리 기여도가 0.8% 였고 macro_low_risk 는
    //   0회 발화였다. 원인은 조건이 안 맞아서가 아니라 buyMacroCtx.riskLevel 이 항상 null 이기
    //   때문이다(:6895 주석 — Wave1 macroData 가 아직 없어 fg/vix 만 쓴다). 즉 후보 선정이
    //   거시 분석보다 먼저 돈다. 순서를 바꾸는 건 투자 로직 결정이라 여기서 하지 않는다.
    //   대신 '이 단계에서 평가 불가' 를 조용히 넘기지 않는다 — 안 보이면 아무도 못 고친다.
    if (stage1CtxNullCount.total > 0) {
      const dead = Object.entries(stage1CtxNullCount.fields)
        .filter(([, n]) => n === stage1CtxNullCount.total)
        .map(([f]) => f);
      if (dead.length) {
        console.warn(`  ⚠️  [buy-cand] 전 종목에서 null 인 입력 ${dead.length}종 — 이 입력을 쓰는 룰은 `
          + `이 단계에서 평가 자체가 불가: ${dead.join(', ')}`);
      }
    }

  stage1Scored.sort((a, b) => b.stage1Score - a.stage1Score);
  const stage2Cands = sliceWithKrQuota(stage1Scored, 100, 30); // top 100 → Stage 2 (KR 30 슬롯 보장)

  // ── Stage 2 (OHLCV): top 100 의 기술 + 가격 (52w/MA/20d high) ──
  console.log(`  [buy-cand Stage 2] top ${stage2Cands.length} OHLCV fetch...`);
  const techSignals = await fetchBuyTechSignals(stage2Cands.map(c => c.ticker));

  // 2026-07-03 전향연구(shadow): 후보 룰(data/shadow-rules.json, live 채점 절대 미참여)을 stage-2 풀ctx 로
  //   평가해 발화만 기록 → eval-shadow-rules 가 전향 5/10일 수익률 누적 → edge 검증 후 승격.
  //   후보 발굴이 사후 부검(TER)에만 의존하던 갭의 전향 파이프라인. 실패해도 리포트 무영향(try 격리).
  try {
    _shadowHitsPending.length = 0;
    const shadowSpec = JSON.parse(readFileSync(resolve(ROOT, 'data/shadow-rules.json'), 'utf8'));
    for (const c of stage2Cands) {
      const sctx = { ...c, ...(techSignals.get(c.ticker) ?? {}), vix: macroCtx.vix, fgScore: macroCtx.fgScore };
      for (const r of (shadowSpec.rules ?? [])) {
        const reason = r.side === 'sell' ? evaluateSellRule(r, sctx) : evaluateBuyRule(r, sctx);
        if (reason) _shadowHitsPending.push({ ticker: c.ticker, ruleId: r.id, side: r.side ?? 'buy', price: c.price, reason });
      }
    }
    if (_shadowHitsPending.length) console.log(`  [shadow] 전향연구 룰 발화 ${_shadowHitsPending.length}건 기록 대기 (live 채점 미참여)`);
  } catch (e) { console.warn('  [shadow] skip(비치명):', e?.message); }
  const _sellRulesForFunnel = loadSellRules()?.rules ?? [];
  for (const c of stage2Cands) {
    const sig = techSignals.get(c.ticker) ?? {};
    const ctx = { ...c, ...sig };
    for (const rule of ruleSpec.rules) {
      // 기술 전체 + 가격 중 OHLCV 필요한 것 (price_oversold_gap 은 Stage 1 에서 이미 평가)
      const needsOHLCV = rule.category === 'technical' ||
        (rule.category === 'price' && rule.id !== 'price_oversold_gap') ||
        rule.id === 'rotation_new_high_after_consolidation';
      if (!needsOHLCV) continue;
      // 2026-08-20: 한 룰은 후보당 한 번만 점수에 기여한다. Stage1 허용목록(:5344)과 Stage2 제외목록이
      //   각각 하드코딩돼 어긋나면서 price_momentum_52w_high 가 양쪽에서 채점돼 score 5 가 두 번
      //   더해지고 있었다(DB 4,092행 중 1,267행=31%). 52주 신고가에 안 걸리는 종목이 상대적으로
      //   5점 불리해져 순위가 뒤집혔다. 목록 두 개를 손으로 맞추는 대신 불변식으로 막는다 —
      //   앞으로 단계 구분이 어떻게 바뀌어도 중복 가산이 재발하지 않는다.
      if (c.reasons.some(x => x.ruleId === rule.id)) continue;
      const r = evaluateBuyRule(rule, ctx);
      if (r) { c.stage1Score += rule.score; c.reasons.push({ ruleId: rule.id, category: rule.category, score: rule.score, reason: r }); }
    }
    // 2026-06-23: 매수 hard veto(칼받기/과열) — 공유엔진. score 무관 후보 탈락(구루규율 score→veto 격상).
    //   앵커(과매도/52주저점/극공포) 있는 분할매수는 면제(hasHardBuyVeto 내부 처리). fg 는 macro 에서.
    // 2026-06-25 (ChatGPT 리뷰): Stage2 도 riskOff 전달(종전 누락 → funnel 만 평시 임계). 다른 게이트와 일관.
    const _stage2RiskOff = macroCtx?.riskLevel === 'high' || (macroCtx?.vix ?? 0) >= 25;
    const bVeto = sig.halted ? `가격 ${sig.haltedDays}거래일 멈춤(거래정지 의심) — 살 수 없다`
      : hasHardBuyVeto({ ...ctx, fgScore: ctx.fgScore ?? macroCtx?.fg ?? macroCtx?.fgScore ?? null }, { riskOff: _stage2RiskOff });
    if (bVeto) c._buyVeto = bVeto;
    // 2026-09-26 종목 성적 veto — 최근 30일 이 종목 판단 3건+ 중 수익 34% 미만이면 신규매수 차단.
    //   전향 실측: 그런 종목의 다음 추천 41건 수익 34%·평균 -1.33% (그 밖 62~67%·+1.7%). lib/track-record 머리말.
    else { const tv = trackRecordVeto(buyTrackMap().get(c.ticker)); if (tv) c._buyVeto = tv; }
    // 2026-10-02: 최종 심판의 hard 매도신호(데드크로스·200MA 이탈 등)를 여기서도 본다. 위 매수 veto 는
    //   RSI≤35 를 분할매수 앵커로 면제하지만 심판은 앵커와 무관하게 떨군다 — 어차피 떨어질 종목이
    //   top30 을 차지해 10/02 오후판 KR 9종 전원 탈락, 발간 2종이 됐다. lib/funnel-hard-veto.test.mjs
    if (!c._buyVeto) { const hv = finalGateHardVeto(ctx, _sellRulesForFunnel, evaluateSellRule); if (hv) c._buyVeto = `최종심판 hard(${hv.id}): ${hv.reason}`; }
  }
  const stage2Vetoed = stage2Cands.filter(c => c._buyVeto);
  _funnelSummary = funnelSummary(stage2Cands);
  console.log(`  [buy-funnel] Stage2 거부 — ${Object.entries(_funnelSummary.byMarket).map(([m, b]) => `${m.toUpperCase()} ${b.in}중 추세 ${b.trend}·기타 ${b.other}·남음 ${b.kept}`).join(' / ')}`);
  if (stage2Vetoed.length) console.log(`  [buy-veto] ${stage2Vetoed.length}건 신규매수 차단(칼받기/과열): ${stage2Vetoed.slice(0, 8).map(c => `${c.ticker}(${c._buyVeto.slice(0, 18)})`).join(', ')}`);
  // 2026-07-04 (이연 이행): veto 탈락 고득점 후보 → conditionalEntryWatch (조건 결정론 파생).
  _conditionalWatchPending.length = 0;
  for (const c of [...stage2Vetoed].sort((a, b) => b.stage1Score - a.stage1Score).slice(0, 6)) {
    const v = String(c._buyVeto ?? '');
    const px = c.price ?? null;
    const fmtPx = (mult) => px == null ? null : (c.market === 'kr' ? `₩${Math.round(px * mult).toLocaleString()}` : `$${(px * mult).toFixed(2)}`);
    // veto 사유별 재평가 조건 — 추격/과열=눌림 재검토, 칼받기(추락)=낙폭 안정 확인.
    const condition = /과열|추격|급등|chase/i.test(v)
      ? `단기 과열 해소 대기 — ${fmtPx(0.95) ?? '-3~-5%'}~${fmtPx(0.97) ?? ''} 눌림 시 분할 진입 재검토`
      : /칼받기|추락|낙폭|falling/i.test(v)
        ? '낙폭 안정 확인(1d 반등 + 거래량 정상화) 후 재평가 — 하락 중 진입 금지'
        : /종목 성적 veto/.test(v)
          ? '최근 판단들이 연속으로 졌다 — 30일 안의 성적이 회복될 때까지(수익 34% 이상) 신규 진입 보류'
          : /거래정지/.test(v)
            ? '거래 재개(가격·거래량 움직임) 확인 뒤 재평가'
            : '차단 사유 해소 시 재평가';
    // 2026-08-20: 종전 tickerMeta.meta[ticker].name 은 오염돼 있다 — 발간본 눈검증에서
    //   회사명 자리에 제품명이 찍혔다(EPYC Server CPUs=AMD · Networking ASICs=AVGO · Conductor Etch=LRCX).
    //   권위 소스(data/company-names.json)는 정확한 값을 갖고 있었는데 이 경로만 안 썼다.
    _conditionalWatchPending.push({ ticker: c.ticker, name: resolveCompanyName(c.ticker, { meta: tickerMeta.meta }), market: c.market, score: c.stage1Score, vetoReason: v.slice(0, 80), condition, refPrice: px });
  }
  const stage2Kept = stage2Cands.filter(c => !c._buyVeto);
  stage2Kept.sort((a, b) => b.stage1Score - a.stage1Score);
  const stage3Cands = sliceWithKrQuota(stage2Kept, 50, 15); // KR 15 슬롯 보장

  // ── Stage 3 (financials): top 50 의 기본/구루 + 회전 sector_in (P/E discount 필요) ──
  console.log(`  [buy-cand Stage 3] top ${stage3Cands.length} company-financials fetch...`);
  const fundSignals = await fetchBuyFundSignals(stage3Cands.map(c => c.ticker));
  // 2026-07-04 (이연 이행): KR 후보 종목별 수급강도 (frgn.naver 실측 — 외인/기관 순매매·거래대금 동일 페이지
  //   라 별도 거래대금 파이프 불필요였음). stage-3 KR ≤15종 → 요청 부담 미미. micro_kr_smart_flow 룰 입력.
  let krFlowMap = new Map();
  try {
    const krTickers = stage3Cands.filter(c => c.market === 'kr').map(c => c.ticker);
    if (krTickers.length) {
      const { fetchKrFlowIntensity } = await import('./lib/kr-flow-intensity.mjs');
      krFlowMap = await fetchKrFlowIntensity(krTickers);
      console.log(`  [kr-flow] 수급강도 ${krFlowMap.size}/${krTickers.length}종 (예: ${[...krFlowMap.entries()].slice(0, 2).map(([t, v]) => `${t} ${v.intensityPct}%`).join(', ')})`);
    }
  } catch (e) { console.warn(`  [kr-flow] skip(비치명): ${e.message}`); }
  const sectorPeMap = macroCtx.sectorPeMap ?? new Map();
  for (const c of stage3Cands) {
    const sig = fundSignals.get(c.ticker) ?? {};
    const kf = krFlowMap.get(c.ticker) ?? {};
    const sectorKey = String(c.sector ?? '').toLowerCase();
    const ctx = {
      ...c, ...sig,
      sectorPe: sectorPeMap.get(sectorKey) ?? null,
      sectorStance: macroCtx.sectorStanceMap?.get(sectorKey) ?? null,
      krFlowIntensityPct: kf.intensityPct ?? null,
      krForeignStreak: kf.foreignStreak ?? null,
      krInstStreak: kf.instStreak ?? null,
    };
    if (kf.intensityPct != null) c.krFlow = kf;  // 후속 소비(프롬프트/감사)용 부착
    // 2026-06-13: stage-1 에서 이미 사전수집 재무로 평가된 fundamental 룰은 재평가 금지(이중 가산 방지).
    const alreadyScored = new Set((c.reasons ?? []).map(r => r.ruleId));
    for (const rule of ruleSpec.rules) {
      if (!['fundamental', 'guru'].includes(rule.category) && rule.id !== 'rotation_sector_in' && rule.id !== 'micro_kr_smart_flow') continue;
      if (alreadyScored.has(rule.id)) continue;
      const r = evaluateBuyRule(rule, ctx);
      if (r) { c.stage1Score += rule.score; c.reasons.push({ ruleId: rule.id, category: rule.category, score: rule.score, reason: r }); }
    }
    // 2026-06-18: 사업보고서 본문(filings DB) forensic — 되팔기(상품매출) 비중 과다 시 감점(자체생산·해자 약함).
    //   ingest-filings.mjs 가 적재한 본문. 본문은 buildPortfolioPrompt 에서 사업사실로도 노출(LLM 선정 근거).
    try {
      const fil = getLatestFiling(c.ticker);
      if (fil) {
        c.filing = fil;
        if (fil.resale_ratio != null && fil.resale_ratio >= 0.4) {
          c.stage1Score -= 3;
          c.reasons.push({ ruleId: 'high_resale_mix', category: 'fundamental', score: -3, reason: `되팔기(상품매출) 비중 ${Math.round(fil.resale_ratio * 100)}% — 자체생산↓ 해자 약함` });
        }
      }
    } catch { /* 본문 미적재 종목 skip */ }
  }
  stage3Cands.sort((a, b) => b.stage1Score - a.stage1Score);
  const finalCands = sliceWithKrQuota(stage3Cands, topN, Math.round(topN * 0.3)); // KR ~30% 슬롯 보장
  const krN = finalCands.filter(c => c.market === 'kr').length;
  console.log(`  [buy-cand 최종] top ${finalCands.length} (KR ${krN}): ${finalCands.slice(0, 8).map(c => `${c.ticker}(${c.stage1Score})`).join(' ')}...`);
  return finalCands;
}

// 2026-06-14 (Task29): 가격 2소스 quorum — 무료키 없이(keyless). Yahoo(Tier1, livePrices) 대비 독립 2nd:
//   US=Nasdaq public(api.nasdaq.com), KR=Naver. portfolio ~12종만 cross-check(저볼륨→rate-limit 무관).
//   편차>1.5%→conflicted, 일치→confirmed, 2nd 부재→single_source. audit 필드(priceConfidence) — 단일
//   Yahoo 의존(rate-limit/bad-data) 리스크 surface. 가격 자체는 Tier1 유지(flag 만).
async function fetchSecondSourcePrice(ticker) {
  try {
    if (/\.(KS|KQ)$/.test(ticker)) {
      const code = ticker.replace(/\.(KS|KQ)$/, '');
      const r = await fetch(`https://m.stock.naver.com/api/stock/${code}/integration`, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      const cp = (await r.json())?.dealTrendInfos?.[0]?.closePrice;
      const n = parseFloat(String(cp).replace(/[^\d.]/g, ''));
      return Number.isFinite(n) && n > 0 ? { price: n, source: 'naver' } : null;
    }
    const r = await fetch(`https://api.nasdaq.com/api/quote/${encodeURIComponent(ticker)}/info?assetclass=stocks`, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const ls = (await r.json())?.data?.primaryData?.lastSalePrice;
    const n = parseFloat(String(ls).replace(/[^\d.]/g, ''));
    return Number.isFinite(n) && n > 0 ? { price: n, source: 'nasdaq' } : null;
  } catch { return null; }
}
async function crossCheckPortfolioPrices(portfolio, livePrices) {
  let confirmed = 0, conflicted = 0, single = 0;
  const CONC = 4;
  for (let i = 0; i < portfolio.length; i += CONC) {
    await Promise.all(portfolio.slice(i, i + CONC).map(async (p) => {
      const y = livePrices.get(p.ticker)?.price;
      if (!y) { p.priceConfidence = 'single_source'; single++; return; }
      const sec = await fetchSecondSourcePrice(p.ticker);
      if (!sec) { p.priceConfidence = 'single_source'; p.priceSources = ['yahoo']; single++; return; }
      const devPct = Math.abs(sec.price / y - 1) * 100;
      p.priceSources = ['yahoo', sec.source]; p.priceDevPct = +devPct.toFixed(2);
      if (devPct > 1.5) { p.priceConfidence = 'conflicted'; conflicted++; console.warn(`  [price-quorum] ⚠️ ${p.ticker} Yahoo ${y} vs ${sec.source} ${sec.price} (${devPct.toFixed(1)}% 괴리)`); }
      else { p.priceConfidence = 'confirmed'; confirmed++; }
    }));
  }
  console.log(`  [price-quorum] confirmed ${confirmed} / conflicted ${conflicted} / single ${single} (Yahoo + Nasdaq/Naver keyless 교차검증)`);
}

// 2026-06-14 (ChatGPT 리뷰 D0-4): 작전주 매집 워치리스트를 보고서에 surfacing. data/accumulation-
//   watchlist.json (scan-accumulation 스크리너 산출, KRX 공식 소수계좌 거래집중 교차검증 포함) 을 읽어
//   "관찰 우선(추천 아님)" 형태로 변환. 결정론·읽기전용 — 신선도 가드(36h). 미존재/stale 시 빈 구조.
function buildManipulationWatch() {
  try {
    const raw = JSON.parse(readFileSync(resolve(ROOT, 'data/accumulation-watchlist.json'), 'utf8'));
    const genMs = Date.parse(raw.generatedAt ?? '');
    const ageH = Number.isFinite(genMs) ? (Date.now() - genMs) / 3.6e6 : Infinity;
    const stale = ageH > 36;
    const items = (raw.watchlist ?? []).slice(0, 12).map((w) => ({
      ticker: w.ticker, name: w.name,
      tier: w.tier ?? 'strong',                // 2026-06-14: 'strong'(고확신 매집)|'watch'(관찰 약신호)
      phase: 'pre_pump_accumulation',          // 오르기 前 매집 의심 (급등 후행 아님)
      score: w.score,
      signals: w.lead ?? [],
      official: w.official ?? null,            // KRX 공식 시장경보 매칭 {category,reason,fewAccount,designatedDate} | null
      runup20dPct: w.runup20dPct ?? null,
      runup5dPct: w.runup5dPct ?? null,
      action: 'watch_only',                    // 신규 매수 추천 아님 — 관찰만
      reason: w.official?.fewAccount ? '거래소 소수계좌 거래집중 + 매집 선행조짐 — 관찰 우선(추천 아님)'
        : (w.tier === 'watch' ? '세력매집 동반 약한 선행조짐 — 관찰(낮은 확신)'
          : '가격 급등 前 매집 의심 선행조짐 — 관찰 우선(추천 아님)'),
    }));
    return {
      asOf: raw.generatedAt ?? null,
      universe: raw.universe ?? 'KOSDAQ',
      scanned: raw.scanned ?? null,
      officialFewAccount: raw.officialFewAccount ?? 0,  // 매집∩거래소 소수계좌 교차검증 건수
      strongCount: raw.strongCount ?? items.filter(x => x.tier === 'strong').length,
      watchCount: raw.watchCount ?? items.filter(x => x.tier === 'watch').length,
      stale,                                            // 36h 초과 = 스크리너 재실행 필요
      source: stale ? 'stale' : 'live',
      items,
    };
  } catch {
    return { asOf: null, universe: 'KOSDAQ', scanned: null, officialFewAccount: 0, stale: true, source: 'empty', items: [] };
  }
}

// 2026-06-14 (ChatGPT P1, Task24): 매도룰 평가 ctx 단일 빌더 — buildSellCandidates·buy→sell 게이트·
//   refill·final-overlap 4경로가 동일 ctx 사용해야 같은 종목이 경로마다 다른 판정 받는 것을 방지.
//   종전 refill/final-overlap 은 tech/fund 만 넣어 micro(insider매도·13F이탈·계약해지·풋편중·부정뉴스)
//   hard-veto 를 우회했음. mc=rich macroCtx(insider/inst13f/uoa/contract/news/sector/region maps), sig=tech(fetchSellSignals).
function buildSellEvalCtx(ticker, pos, mc, sig) {
  const isKR = /\.(KS|KQ)$/.test(ticker);
  // 2026-09-10: 종목 섹터도 같은 정규 이름으로 바꿔야 스탠스 조회가 맞는다(안 그러면 14개 중 1개만 맞았다).
  const sectorKey = canonSector(pos?.sector) ?? String(pos?.sector ?? '').toLowerCase();
  const ins = mc?.insider?.get(ticker);
  const i13f = mc?.inst13f?.get(ticker);
  const news = mc?.newsSentimentMap?.get(ticker);
  sig = sig ?? {};
  return {
    price: pos?.price ?? null, market: isKR ? 'kr' : 'us', sector: pos?.sector ?? null,
    stop: pos?.stop ?? null, target: pos?.target ?? null, heldDays: pos?.heldDays ?? null, pnl: pos?.pnl ?? null, change1d: pos?.change1d ?? null,
    rsi: sig.rsi, sma50: sig.sma50, sma200: sig.sma200, volPct: sig.volPct,
    opMarginDecline: sig.opMarginDecline, peRatio: sig.peRatio, peg: sig.peg, revenueYoY: sig.revenueYoY,
    sectorPe: mc?.sectorPeMap?.get(sectorKey) ?? null,
    macroRiskLevel: mc?.riskLevel ?? null, vix: mc?.vix ?? null, fgScore: mc?.fgScore ?? null,
    sectorStance: mc?.sectorStanceMap?.get(sectorKey) ?? null,
    regionStance: mc?.regionStanceMap?.get(isKR ? 'kr' : 'us') ?? null,
    newsNegRatio: news?.negRatio ?? null, newsArticleCount: news?.count ?? 0,
    insiderSells: ins?.sells ?? null, insiderBuys: ins?.buys ?? null,
    insiderSellToBuyRatio: ins ? (ins.sells / Math.max(ins.buys, 1)) : null,
    instReducers: i13f?.reducers ?? null, instAdders: i13f?.adders ?? null, instNetShares: i13f?.netShares ?? null,
    optionsCallPrem: mc?.uoaMap?.get(ticker)?.callPrem ?? 0, optionsPutPrem: mc?.uoaMap?.get(ticker)?.putPrem ?? 0,
    contractLoss: mc?.contractMap?.get(ticker)?.type === 'contract_loss' ? mc.contractMap.get(ticker) : null,
  };
}

// 2026-06-16 (DRY #6): 4 reconcile 경로(rotation-veto·refill·final-overlap·boost veto)가 동일하게
//   재구현하던 "ticker 의 매도신호 평가" 서브로직을 단일 helper 로 추출. 순수 relocation —
//   결정 로직(veto/downgrade/whipsaw/LLM 판정)은 각 호출부에 그대로 남고, 신호평가 계산만 이동.
//   각 site 는 종전과 동일한 hits/total 을 돌려받아 downstream 판정이 byte-identical 유지된다.
//   참고: main 심판 게이트(~7150)는 weightedScore + hard/soft net + buyDiscount 로 분기돼 여기서 제외
//   (의도적 — whipsaw hysteresis / LLM adjudication 경로는 건드리지 않는다).
//   VETO_CATS: rotation-veto/final-overlap 의 ['fundamental','technical','guru','micro'] 와
//   refill 의 VETO_CATS Set 이 동일 — 기본값으로 내장하되, refill 처럼 이미 필터된 rules 를 재사용하려면
//   vetoRules 인자로 주입 가능(같은 rules 면 결과 동일).
const SELL_VETO_CATEGORIES = ['fundamental', 'technical', 'guru', 'micro'];
function evaluateTickerSellSignals(ticker, { price, sector, sig, macroCtx, vetoRules } = {}) {
  const rules = vetoRules ?? (loadSellRules()?.rules ?? []).filter((r) => SELL_VETO_CATEGORIES.includes(r.category));
  const exCtx = buildSellEvalCtx(ticker, { price: price ?? null, sector: sector ?? null }, macroCtx, sig ?? {});
  const hits = [];
  for (const rule of rules) {
    const reason = evaluateSellRule(rule, exCtx);
    if (reason) hits.push({ id: rule.id, category: rule.category, score: rule.score ?? 0, reason, rule });
  }
  const total = hits.reduce((s, h) => s + (h.score ?? 0), 0);
  // 2026-08-20: 시장 단위 신호(지역 스탠스·거시·VIX)와 종목 단위 신호를 분리해서 함께 돌려준다.
  //   종전에는 평탄 합계 total 하나만 있어서, 호출부가 시장 신호까지 섞인 값을 거부 임계값과 비교했다.
  //   그 결과 micro_region_bearish(7) 단독으로 VETO_SCORE(7)에 도달해 한 지역 전체가 매수 금지됐다
  //   (실측: 140860.KQ 는 종목 매도신호가 0인데 지역 7점만으로 탈락).
  //   total 은 기존 로깅/기록 호환을 위해 남긴다.
  const scoped = partitionSignalScope(hits);
  return { hits, total, securityScore: scoped.securityScore, marketScore: scoped.marketScore, scoped, exCtx };
}

async function buildSellCandidates(livePrices, excludeTickers = new Set(), macroCtx = {}) {
  const ruleSpec = loadSellRules();
  if (!ruleSpec?.rules?.length) return { us: [], kr: [], total: 0 };
  // 1단계: DB 에서 후보 추출 (still_holding + recent 30d buy)
  // 2단계: 후보 ticker 의 시그널 fetch (RSI/MA/op margin/PE)
  // 3단계: 룰 매칭 + score
  try {
    const db = new Database(resolve(ROOT, 'data/flowvium.db'), { readonly: true });
    // still_holding 또는 최근 30일 buy 추천 — ticker 별 가장 최근 entry 만
    const rows = db.prepare(`
      SELECT r.ticker, r.market, r.sector, r.target, r.stop_loss,
             r.price_at_gen, r.generated_at, r.name, r.action, r.currency,
             o.outcome, o.pnl_pct, o.evaluated_at
      FROM recommendations r
      LEFT JOIN recommendation_outcomes o ON r.id = o.recommendation_id
      WHERE r.action = 'buy'
        AND r.generated_at >= date('now', '-30 days')
        AND (o.outcome IS NULL OR o.outcome IN ('still_holding', 'not_entered', 'unknown'))
        -- 2026-06-04: 이미 매도추천/청산된 종목 제외 — "매수했던 목록"에서 빠지도록 (재-매도추천 방지)
        AND r.id NOT IN (SELECT recommendation_id FROM recommendation_outcomes WHERE outcome IN ('sold', 'hit_target', 'stop_loss'))
      ORDER BY r.generated_at DESC
    `).all();
    db.close();

    // ticker 별 최신 1건만 (중복 제거)
    const byTicker = new Map();
    for (const r of rows) {
      if (!byTicker.has(r.ticker)) byTicker.set(r.ticker, r);
    }

    // 후보 ticker 의 multi-factor 시그널 fetch (RSI/MA/op margin/PE)
    const candTickers = [...byTicker.keys()].filter(t => livePrices.has(t) && !excludeTickers.has(t));
    macroCtx.signals = await fetchSellSignals(candTickers);
    // 2026-07-04 (이연 이행): KR 보유 종목별 수급강도 — micro_kr_flow_exodus(외인+기관 투매) 매도신호 입력.
    let krSellFlowMap = new Map();
    try {
      const krHeld = candTickers.filter(t => /\.(KS|KQ)$/.test(t));
      if (krHeld.length) {
        const { fetchKrFlowIntensity } = await import('./lib/kr-flow-intensity.mjs');
        krSellFlowMap = await fetchKrFlowIntensity(krHeld);
      }
    } catch { /* 비치명 */ }

    const candidates = [];
    const now = Date.now();
    for (const [ticker, r] of byTicker) {
      if (excludeTickers.has(ticker)) continue; // 이번 cycle 새 추천에 있음
      const pd = livePrices.get(ticker);
      if (!pd?.price) continue;
      const isKR = ticker.endsWith('.KS') || ticker.endsWith('.KQ');
      const price = pd.price;
      const target = r.target;
      const stop = r.stop_loss;
      const heldDays = (now - new Date(r.generated_at).getTime()) / 86400000;
      // 2026-06-14: 보유 1일 미만(직전 리포트 ~몇시간 전 추천) 제외 — 사용자 "매도추천 다 0.0%인데 맞아?".
      //   price_at_gen≈현재가라 P&L 0%·보유 0일 = "방금 산 걸 0%에 팔라"는 무의미 추천. 의미있는 P&L 가진
      //   포지션만 매도 평가. (5회/일 cadence 라 직전세션 추천이 sell 후보로 잡히던 노이즈 제거.)
      if (heldDays < 1) continue;
      const pnl = r.pnl_pct ?? (r.price_at_gen ? ((price - r.price_at_gen) / r.price_at_gen) * 100 : null);

      const sig = macroCtx.signals?.get(ticker) ?? {};
      const sectorKey = (r.sector ?? '').toLowerCase();
      const evalCtx = {
        price, stop, target, heldDays, pnl, sector: r.sector,
        change1d: pd.change1d ?? null,
        // 기술
        rsi: sig.rsi, sma50: sig.sma50, sma200: sig.sma200, volPct: sig.volPct,
        // 기본
        opMarginDecline: sig.opMarginDecline, peRatio: sig.peRatio, peg: sig.peg, revenueYoY: sig.revenueYoY,
        sectorPe: macroCtx.sectorPeMap?.get(sectorKey) ?? null,
        // 거시
        macroRiskLevel: macroCtx.riskLevel ?? null,
        vix: macroCtx.vix ?? null,
        fgScore: macroCtx.fgScore ?? null,
        // 미시 — sector / region stance
        sectorStance: macroCtx.sectorStanceMap?.get(sectorKey) ?? null,
        market: isKR ? 'kr' : 'us',
        regionStance: macroCtx.regionStanceMap?.get(isKR ? 'kr' : 'us') ?? null,
        // 뉴스 sentiment
        newsNegRatio: macroCtx.newsSentimentMap?.get(ticker)?.negRatio ?? null,
        newsArticleCount: macroCtx.newsSentimentMap?.get(ticker)?.count ?? 0,
        // 2026-06-06: 내부자 매도 (매수·매도 대칭) — signalDigest insider {buys,sells}
        insiderSells: macroCtx.insider?.get(ticker)?.sells ?? null,
        insiderBuys: macroCtx.insider?.get(ticker)?.buys ?? null,
        insiderSellToBuyRatio: macroCtx.insider?.get(ticker) ? (macroCtx.insider.get(ticker).sells / Math.max(macroCtx.insider.get(ticker).buys, 1)) : null,
        // 2026-06-06: 13F 기관 수급
        instReducers: macroCtx.inst13f?.get(ticker)?.reducers ?? null,
        instAdders: macroCtx.inst13f?.get(ticker)?.adders ?? null,
        instNetShares: macroCtx.inst13f?.get(ticker)?.netShares ?? null,
        // 2026-06-13: UOA put 편중 (보유 종목 하방 베팅 감지)
        optionsCallPrem: macroCtx.uoaMap?.get(ticker)?.callPrem ?? 0,
        optionsPutPrem: macroCtx.uoaMap?.get(ticker)?.putPrem ?? 0,
        contractLoss: macroCtx.contractMap?.get(ticker)?.type === 'contract_loss' ? macroCtx.contractMap.get(ticker) : null,  // 공급계약 해지
        // 2026-07-04 (이연 이행): KR 수급강도 — micro_kr_flow_exodus 입력 (US 종목은 null → 룰 자동 미발화)
        krFlowIntensityPct: krSellFlowMap.get(ticker)?.intensityPct ?? null,
        krForeignStreak: krSellFlowMap.get(ticker)?.foreignStreak ?? null,
      };
      // 2026-06-06: 누적 점수화 (ChatGPT D3) — 첫 매칭 1개가 아니라 매칭 룰 *전부* 합산.
      //   target_near 단독(7)과 target_near+RSI과매수+내부자매도(20)를 같은 7로 취급하던 비대칭 해소.
      //   buy 후보 경합심사가 누적인데 sell 은 first-match 였던 비대칭도 정렬.
      const sellHits = [];
      for (const rule of ruleSpec.rules) {
        const result = evaluateSellRule(rule, evalCtx);
        if (result) sellHits.push({ ruleId: rule.id, category: rule.category ?? null, score: rule.score ?? 0, urgency: rule.urgency, reason: result });
      }
      if (!sellHits.length) continue;
      // 2026-06-12: 익절류 룰의 무수익 발화 차단 (사용자 "0.0%인데 분할익절하라고?" — 당일 추천
      //   종목이 target 근접만으로 pnl 0% 에 분할익절 카드 발행). 익절 권고는 실수익 ≥2% 또는
      //   보유 1일+ 일 때만 의미 — 미달이면 해당 hit 제거 (다른 신호는 유지).
      const PROFIT_RULES = new Set(['price_target_near', 'rotation_profit']);
      const realizedPnl = pnl != null ? pnl : 0;
      const filteredHits = sellHits.filter(h => !PROFIT_RULES.has(h.ruleId) || realizedPnl >= 2 || heldDays >= 1);
      if (filteredHits.length !== sellHits.length) console.log(`  [sell-cand] ${ticker} 익절 hit 제거 (pnl ${realizedPnl.toFixed(1)}% < 2% & 보유 ${Math.round(heldDays)}일)`);
      if (!filteredHits.length) continue;
      const totalScore = filteredHits.reduce((s, h) => s + h.score, 0);
      const URG_RANK = { high: 3, medium: 2, low: 1 };
      const maxUrgency = filteredHits.reduce((u, h) => (URG_RANK[h.urgency] ?? 0) > (URG_RANK[u] ?? 0) ? h.urgency : u, 'low');
      const primary = [...filteredHits].sort((a, b) => b.score - a.score)[0];

      const fmt = n => isKR ? `₩${Math.round(n).toLocaleString()}` : `$${n.toFixed(2)}`;
      candidates.push({
        ticker, name: r.name ?? ticker, sector: r.sector ?? 'Unknown',
        market: isKR ? 'kr' : 'us',
        score: totalScore,
        ruleId: primary.ruleId,
        category: primary.category,
        urgency: maxUrgency,
        sellHits: filteredHits,  // 양방향 심판/trail 용 — 매칭 룰 전체 보존 (무수익 익절 hit 제외 후)
        reason: filteredHits.map(h => h.reason).join(' | '),
        currentPrice: fmt(price),
        entryPrice: r.price_at_gen ? fmt(r.price_at_gen) : null,
        target: target ? fmt(target) : null,
        stopLoss: stop ? fmt(stop) : null,
        pnlPct: pnl != null ? Math.round(pnl * 10) / 10 : null,
        heldDays: Math.round(heldDays),
        // 2026-06-12: 매수추천일 명시 (사용자 "분할매도 권장 날짜도 적어줘야지 안 그럼 오해함" —
        //   어제 산 종목의 익절인지 오래 보유한 종목의 이탈인지 타임라인이 안 보이던 문제)
        entryDate: r.generated_at ? new Date(new Date(r.generated_at + (String(r.generated_at).endsWith('Z') ? '' : 'Z')).getTime() + 9 * 3600000).toISOString().slice(0, 10) : null,
        outcome: r.outcome ?? 'open',
      });
    }
    // 2026-06-12: 매도권장 시작일 (사용자 "분할익절 이전 권장했던 날짜도") — 같은 종목·같은 유형의
    //   첫 권장일을 DB 에서 조회. 권고가 며칠째 이어지는지 타임라인 명시 (오늘 처음이면 오늘 날짜).
    try {
      // 주의: DB sell_type 은 후단 LLM override(c.sellType)라 ruleId 와 자주 불일치 (PVH:
      //   ruleId=price_target_near 가 stop_breach 로 적재된 실측). 정확 일치 대신 UI sellKind 와
      //   동일한 4그룹(익절/손절/신호악화/매크로)으로 묶어 "같은 성격의 권고가 언제 시작됐나" 매칭.
      const sellKindGroup = (t) => {
        if (!t) return 'macro';
        if (t === 'price_target_near' || t === 'target_near' || t === 'rotation_profit') return 'profit';
        if (t.startsWith('price_stop') || t.startsWith('stop_') || t === 'rotation_loss') return 'stop';
        if (/^(tech_|fund_|guru_)/.test(t) || t === 'dead_cross' || t === 'RSI_overbought'
          || ['micro_news_negative', 'micro_insider_selling', 'micro_13f_distribution'].includes(t)) return 'weak';
        return 'macro';
      };
      const fdb = new Database(resolve(ROOT, 'data/flowvium.db'), { readonly: true });  // 위 db 는 이미 close 됨
      const rowsStmt = fdb.prepare(`SELECT sell_type, generated_at FROM sell_recommendations WHERE ticker = ?`);
      for (const c of candidates) {
        const grp = sellKindGroup(c.ruleId);
        const mins = rowsStmt.all(c.ticker).filter((r) => sellKindGroup(r.sell_type) === grp).map((r) => r.generated_at).sort();
        const mn = mins[0];
        // 선행 행 없음 = 이 보고서가 첫 권고 → 오늘(KST). (TSM 빈 값 실측 — 같은 발간 내 일관성)
        c.firstSellDate = mn
          ? new Date(new Date(mn + (String(mn).endsWith('Z') ? '' : 'Z')).getTime() + 9 * 3600000).toISOString().slice(0, 10)
          : new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
      }
      fdb.close();
    } catch { /* 표시 누락만 — non-fatal */ }
    // 각 후보에 Exit Ladder (Klarman 부분 매도) 자동 생성
    for (const c of candidates) buildExitLadder(c);
    // score desc, then pnl desc
    candidates.sort((a, b) => b.score - a.score || (b.pnlPct ?? 0) - (a.pnlPct ?? 0));
    const us = candidates.filter(c => c.market === 'us').slice(0, 6);
    const kr = candidates.filter(c => c.market === 'kr').slice(0, 6);
    return { us, kr, total: us.length + kr.length };
  } catch (e) {
    console.warn('  ⚠️ buildSellCandidates 실패:', e.message);
    return { us: [], kr: [], total: 0 };
  }
}

// 2026-06-16: cross-session whipsaw 메모리 — 직전 세션들에서 매도 추천된 종목 집합을 persist 된
//   sell_recommendations 에서 읽어온다. 같은 보고서 내 매수↔매도 reconcile 만으론 세션 간 BUY→SELL→BUY
//   flip(예: TSLA 57건/30d, minGap=0d)을 못 막아 — 심판 게이트가 "최근 매도한 종목인가?"를 확인하도록.
//   현재 생성 중인 보고서의 sell 은 아직 적재 전(saveSellRecommendations 는 발간 후)이라 순수 과거만 반영.
//   반환: Map ticker → { lastSoldAt, sessionsAgo }. sessionsAgo = 그 매도 시점 이후 distinct report_id 수.
function getRecentlySoldTickers(db, lookbackHours = 36) {
  try {
    const rows = db.prepare(`
      SELECT ticker, MAX(generated_at) AS lastSoldAt,
             (SELECT COUNT(DISTINCT report_id) FROM sell_recommendations s2
               WHERE s2.generated_at >= s.generated_at) AS sessionsAgo
      FROM sell_recommendations s
      WHERE datetime(generated_at) >= datetime('now', ?)
      GROUP BY ticker
    `).all(`-${lookbackHours} hours`);
    const map = new Map();
    for (const r of rows) map.set(r.ticker, { lastSoldAt: r.lastSoldAt, sessionsAgo: r.sessionsAgo });
    return map;
  } catch (e) {
    console.warn('  ⚠️ getRecentlySoldTickers 실패:', e.message);
    return new Map();
  }
}

// 2026-06-17: 추격(chase) 하드 가드용 — 최근 lookbackHours 내 매수 추천된 종목의 *가장 최근* 진입가 mid.
//   같은 종목을 현저히 높은 진입가에 재추천하면 veto(TER noon 380→afternoon 425 같은날 +12% 추격 사건).
//   반환: Map ticker → { entryLow, entryHigh, mid, generatedAt }.
function getRecentBuyEntries(db, lookbackHours = 48) {
  try {
    const rows = db.prepare(`
      SELECT ticker, entry_low, entry_high, generated_at
      FROM recommendations
      WHERE datetime(generated_at) >= datetime('now', ?)
        AND (action IS NULL OR action = 'buy')
        AND entry_low IS NOT NULL AND entry_high IS NOT NULL
      ORDER BY generated_at DESC
    `).all(`-${lookbackHours} hours`);
    const map = new Map();
    for (const r of rows) {
      if (map.has(r.ticker)) continue;  // 가장 최근 1건만 보존
      const mid = (Number(r.entry_low) + Number(r.entry_high)) / 2;
      if (mid > 0) map.set(r.ticker, { entryLow: r.entry_low, entryHigh: r.entry_high, mid, generatedAt: r.generated_at });
    }
    return map;
  } catch (e) {
    console.warn('  ⚠️ getRecentBuyEntries 실패:', e.message);
    return new Map();
  }
}

/**
 * Exit Ladder — 룰 type 별 부분 매도 패턴 자동 생성. Klarman ladder exit + Druckenmiller trailing.
 *   stop_breach / 200ma_breach / dead_cross    → 즉시 전량 (100%)
 *   stop_near                                  → 50% 즉시 + 50% rebound 시
 *   target_near / rsi_overbought / lynch_peg   → 1/3 즉시 / 1/3 +5% / 1/3 trailing
 *   margin_decline / pe_expansion              → 50% 즉시 + 50% 다음 보고서까지 모니터링
 *   rotation_profit                            → 1/3 즉시 / 1/3 stop=entry / 1/3 trailing -5%
 *   rotation_loss                              → 전량 즉시 (손절)
 *   rotation_neutral / sector_underweight /    → 1/3 즉시 / 2/3 다음 cycle 재평가
 *     region_bearish / news_negative /
 *     vix_spike / fg_extreme / volume_dry      → 1/3 즉시 / 2/3 모니터링
 * 결과: c.sellLadder = [{ pct: 33, price: '$X', label: '즉시', action: 'reduce' }, ...]
 */
function buildExitLadder(c) {
  const price = parsePrice(c.currentPrice);
  if (!price || !isFinite(price)) { c.sellLadder = []; return; }
  const isKR = c.market === 'kr';
  const fmt = n => isKR ? `₩${Math.round(n).toLocaleString()}` : `$${n.toFixed(2)}`;

  const liquidateAll = [{ pct: 100, price: fmt(price), label: '즉시 전량', action: 'liquidate' }];
  const half_now_half_rebound = [
    { pct: 50, price: fmt(price), label: '즉시 50% 정리', action: 'reduce' },
    { pct: 50, price: fmt(price * 1.03), label: '+3% rebound 시 잔량', action: 'reduce' },
  ];
  const third_immediate_third_5pct_third_trail = [
    { pct: 33, price: fmt(price), label: '즉시 1/3 (익절 시작)', action: 'reduce' },
    { pct: 33, price: fmt(price * 1.05), label: '+5% 도달 시 1/3', action: 'reduce' },
    { pct: 34, price: fmt(price * 0.95), label: 'trailing -5% 또는 보유 지속', action: 'trail' },
  ];
  const rotation_profit_ladder = [
    { pct: 33, price: fmt(price), label: '즉시 1/3 정리', action: 'reduce' },
    { pct: 33, price: fmt(parsePrice(c.entryPrice) ?? price * 0.95), label: 'stop을 entry로 이동 (breakeven lock)', action: 'move_stop' },
    { pct: 34, price: fmt(price * 0.95), label: 'trailing -5% 유지', action: 'trail' },
  ];
  const third_now_two_third_monitor = [
    { pct: 33, price: fmt(price), label: '즉시 1/3 정리', action: 'reduce' },
    { pct: 67, price: fmt(price), label: '2/3 다음 cycle 재평가', action: 'monitor' },
  ];

  switch (c.ruleId) {
    case 'price_stop_breach':
    case 'tech_200ma_breach':
    case 'tech_dead_cross':
    case 'rotation_loss':
      c.sellLadder = liquidateAll; break;
    case 'price_stop_near':
    case 'fund_margin_decline':
    case 'fund_pe_expansion':
      c.sellLadder = half_now_half_rebound; break;
    case 'price_target_near':
    case 'tech_rsi_overbought':
    case 'guru_lynch_overvalued':
      c.sellLadder = third_immediate_third_5pct_third_trail; break;
    case 'rotation_profit':
      c.sellLadder = rotation_profit_ladder; break;
    default:
      c.sellLadder = third_now_two_third_monitor; break;
  }
}

function parsePrice(s) {
  if (s == null) return null;
  if (typeof s === 'number') return s;
  const m = String(s).replace(/[$₩€,\s]/g, '').match(/\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : null;
}

// ── Best-of-N 매도 rationale (2026-06-16) — 포트폴리오 best-of-N 과 대칭. N개 draft 생성 후 GROUNDING
//   점수로 최선 선택. grounding = rationale 이 입력의 실제 사실(종목의 pnl 숫자·룰 reason 키워드·heldDays)을
//   인용하는가. 일반론(generic) 패널티. 점수계산 throw / 전부 실패 시 첫 파싱 draft 폴백(기존 단일샷 동작).
//   env SELL_BEST_OF_N (기본 2, 1=기존 단일 draft).
function scoreSellRationaleDraft(data, sellCands) {
  const recs = data?.sellRecommendations;
  if (!Array.isArray(recs) || recs.length === 0) return -1e9;
  const byTicker = new Map();
  for (const c of [...sellCands.us, ...sellCands.kr]) byTicker.set(String(c.ticker).toUpperCase(), c);
  let score = 0;
  const seenRats = [];
  for (const r of recs) {
    const t = r?.ticker ? String(r.ticker).toUpperCase() : null;
    if (!t) { score -= 2; continue; }
    const cand = byTicker.get(t);
    if (!cand) { score -= 2; continue; }  // 존재하지 않는 종목 환각
    const rat = typeof r.rationale === 'string' ? r.rationale.trim() : '';
    if (!rat || rat.length < 10) { score -= 1; continue; }
    score += 0.5;  // 유효 종목 + 비어있지 않은 rationale
    // +grounding: 실제 pnl 숫자 인용
    if (cand.pnlPct != null) {
      const mag = Math.abs(Math.round(cand.pnlPct));
      const re = new RegExp(`\\b${mag}(?:\\.\\d+)?\\s*%`);
      if (re.test(rat)) score += 2;
    }
    // +grounding: held-days 인용
    if (cand.heldDays != null && new RegExp(`\\b${cand.heldDays}\\b`).test(rat)) score += 1;
    // +grounding: 룰 reason 키워드 인용 (reason 의 핵심 단어 ≥4자 중 하나라도 등장)
    const reasonWords = String(cand.reason ?? '').match(/[A-Za-z가-힣]{4,}/g) ?? [];
    if (reasonWords.some(w => rat.includes(w))) score += 1.5;
    // -generic: 근거 없는 일반론 패널티 (입력 사실 미인용 + 상투구)
    if (/(consider|recommend|portfolio|investor|market condition|일반적|전반적|상황을 고려|시장 상황)/i.test(rat)
        && !(cand.pnlPct != null && new RegExp(`\\b${Math.abs(Math.round(cand.pnlPct))}`).test(rat))) {
      score -= 1;
    }
    seenRats.push(rat.slice(0, 50));
  }
  if (seenRats.length) score += 2 * (new Set(seenRats).size / seenRats.length);  // 비중복 가산(복붙 패널티)
  return score;
}

/** 매도 후보 → LLM rationale prompt (짧은 한 줄 reason + 회전 제안). */
function buildSellRationalePrompt(sellCands) {
  const items = [...sellCands.us, ...sellCands.kr].map(c =>
    `- ${c.ticker} (${c.market}, ${c.sector}, 보유 ${c.heldDays}일, ${c.pnlPct != null ? (c.pnlPct >= 0 ? '+' : '') + c.pnlPct + '%' : 'pnl미상'}): score=${c.score}, ${c.reason}. current=${c.currentPrice} entry=${c.entryPrice ?? 'N/A'} target=${c.target ?? 'N/A'} stop=${c.stopLoss ?? 'N/A'}`
  ).join('\n');
  return [
    `You are a portfolio manager generating SELL recommendations in ${TARGET_LANG}.${li}`,
    '',
    'These are past BUY picks that NOW meet sell criteria:',
    items,
    '',
    'For each ticker, write a sell rationale (≤80 chars) explaining WHY now is the sell moment.',
    'sellType = "stop_breach" | "stop_near" | "target_near" | "rotation_profit" | "rotation_loss" | "rotation_neutral".',
    '',
    'Respond pure JSON:',
    '{"sellRecommendations":[{"ticker":"NVDA","sellType":"target_near","rationale":"[≤80 chars]","urgency":"high|medium|low"}]}',
    'urgency: high=stop breach/imminent, medium=target proximity or rotation profit, low=time-based rotation.',
    'Pure JSON only. NO markdown.',
  ].join('\n');
}

// ── 경합심사 LLM 판정 (2026-06-16) — BORDERLINE(netSoft∈[MID,HIGH)) 후보 전용. 순수 수치 게이트가
//   "감점보류(downgrade)" 로 분류한 경계 후보에 한해, 매수 thesis 와 매도신호를 LLM 에 제시해 구조화 판정.
//   HARD CAP: hard-veto / netSoft≥HIGH 는 LLM 도달 前 결정론적으로 처리됨 — LLM 은 경계대만 본다.
//   verdict {action:'keep'|'downgrade'|'veto', reason}. parse/call 실패 시 호출부가 numeric downgrade 폴백.
function buildAdjudicationPrompt(cand) {
  const hitLines = (cand.hits ?? []).map(h => `  - ${h.id} (${h.category}, score ${h.score}): ${h.reason}`).join('\n') || '  (none)';
  return [
    'You are a risk adjudicator resolving a BORDERLINE buy↔sell conflict for ONE stock.',
    'A buy thesis recommended this ticker, but soft sell-signals are also firing (borderline band — not a hard veto).',
    `Ticker: ${cand.ticker}${cand.sector ? ` (${cand.sector})` : ''}`,
    `Buy conviction (stage1Score): ${cand.buyConviction}`,
    `Net soft sell-score: ${cand.netSoft} (borderline band [${cand.MID}, ${cand.HIGH}); buyDiscount already applied: ${cand.buyDiscount})`,
    'Sell-rule hits:',
    hitLines,
    '',
    'Decide whether the buy thesis is strong enough to overcome these soft sell-signals:',
    "  - 'keep'      → buy thesis clearly outweighs soft signals; admit at full weight.",
    "  - 'downgrade' → genuinely mixed; admit but reduce weight & confidence (default if unsure).",
    "  - 'veto'      → soft signals + weak buy thesis; drop this pick.",
    'Respond pure JSON only, no markdown:',
    '{"action":"keep|downgrade|veto","reason":"[≤80 chars, cite the specific signal/conviction]"}',
  ].join('\n');
}

function buildPortfolioPrompt(ctx, sectorPe, earnings, priceData, buyCandidates = []) {
  const recentTickers = getRecentTickers();
  const qualityFeedback = getRecentQualityFeedback();
  const { feedback: portfolioFeedback } = getPortfolioFeedback();
  if (portfolioFeedback) {
    console.log('  [F22/Portfolio Feedback] prompt 에 outcome 통계 inject ✓');
    console.log('    ' + portfolioFeedback.split('\n').slice(0, 2).join(' | '));
  }
  // 2026-05-30: F26/Karpathy closed loop — 최근 7일 환각 list 를 anti-pattern 으로 inject.
  //   verify-report → hallucination_history → 다음 prompt 의 [⚠️ AVOID THESE HALLUCINATIONS]
  //   LLM 가 같은 실수 반복하지 않도록 학습. 후처리 fix 와 별개로 source-level 차단.
  let antiPatternBlock = '';
  try {
    const halluc = getRecentHallucinationsForPromptInject(7, 15);
    if (halluc.length > 0) {
      const lines = halluc.map(h => {
        const tk = h.ticker ? `${h.ticker} ` : '';
        return `  ❌ ${tk}${h.defect_type}: "${(h.llm_value ?? '').slice(0, 80)}" → 정답 "${(h.correct_value ?? '').slice(0, 60)}"`;
      });
      antiPatternBlock = `[⚠️ AVOID — 최근 7일간 발견된 환각 (${halluc.length}건, 반복 금지)]\n${lines.join('\n')}\n→ 위와 같은 패턴 출력 시 후처리에서 reject 됨. 처음부터 정확한 값 사용.`;
      console.log(`  [F26/AntiPattern] 최근 환각 ${halluc.length}건 prompt inject ✓`);
    } else {
      console.log(`  [F26/AntiPattern] ✅ 최근 환각 0건 (학습 효과)`);
    }
  } catch (e) {
    console.warn(`  [F26/AntiPattern] ⚠️ inject 실패: ${String(e).slice(0, 80)}`);
  }
  // 2026-05-29 F24: 세션별 시장 focus inject — 해당 시장 종목 비중 강화
  const session = getSession();
  const focus = getSessionFocus(session);
  const priorityLines = (focus.dataPriority ?? []).map((d, i) => `   ${i + 1}. ${d}`).join('\n');
  const focusBlock = `[Session Focus] ${session.toUpperCase()} (${focus.label})\n` +
    `${PHASE_NOTE}\n` +
    `장 phase — KR: ${focus.marketPhases?.kr ?? '—'} | US: ${focus.marketPhases?.us ?? '—'}\n` +
    `→ 포트폴리오는 *지역 무관* — 시그널(score) 강한 종목을 지역 비율 신경쓰지 말고 확신순으로 선별. US/KR 비율 자유(한쪽 0 가능), 지역 균형 맞추려 약한 종목 padding 금지.\n` +
    // 2026-06-05 (b) 세션 가중: 8B attention 을 세션 핵심 신호에 집중시킴.
    `[Session Data Priority — 아래 신호를 attention 최우선 순으로 가중. 종목 선정·entry·rationale 시 이 순서로 근거 채택, 그 외 블록은 보조 참고]\n` +
    priorityLines;
  // 2026-05-29: Karpathy pathway 작동 검증 — prompt inject 여부 stdout 로 표시.
  if (qualityFeedback) {
    console.log('  [F19/SkillOpt] prompt 에 Quality Feedback inject ✓');
    console.log('    ' + qualityFeedback.split('\n').slice(0, 2).join(' | '));
  } else {
    console.log('  [F19/SkillOpt] ⚠️  qualityFeedback 빈 문자열 — DB 비어있거나 import 실패');
  }
  // 2026-06-15: priceData(전체 ~600종목 유니버스, ~83k char/41-46k tok)는 vLLM 컨텍스트
  //   천장(52480)을 넘겨 portfolio 호출이 HTTP400 → 무한 폴백. 모델은 [Live Prices] 안에서만
  //   선택하므로, 후보+최근+KR대형주+ETF+분산 US 로 축소(매칭 부족 시 전체로 안전 폴백).
  const _keepTickers = new Set([
    ...buyCandidates.map(c => c.ticker), ...recentTickers,
    'SPY','QQQ','VTI','XLK','XLE','XLF','XLV','XLI','XLY','XLP','XLU','XLB','XLRE',
    'NVDA','AAPL','MSFT','GOOGL','AMZN','META','AVGO','TSM','ASML','AMD','LLY','UNH','NVO','REGN','PFE',
    'JPM','V','MA','GS','BLK','LMT','RTX','NOC','KTOS','XOM','CVX','SLB','ALB','CAT','HON','UNP','DE','GE','ETN','COST','HD','SBUX','MCD','NKE',
    '005930.KS','000660.KS','005380.KS','005490.KS','035420.KS','051910.KS','035720.KS','068270.KS','207940.KS','105560.KS','055550.KS','012330.KS','000270.KS','096770.KS','066570.KS','017670.KS','015760.KS','034730.KS','009150.KS','028260.KS','000810.KS','032830.KS','086790.KS','138040.KS','024110.KS','323410.KS','377300.KS','259960.KS','035900.KQ','247540.KQ','086520.KQ','091990.KQ','196170.KQ','328130.KQ','277810.KQ',
  ]);
  const _pdAll = (priceData || '').split('\n');
  const _pdKept = _pdAll.filter(l => _keepTickers.has(l.split(/[ :]/)[0]));
  const pd = _pdKept.length >= 20 ? _pdKept.join('\n') : (priceData || '');
  console.log(`  [portfolio prompt] priceData ${_pdAll.length}→${_pdKept.length} 종목 (vLLM ctx 보호)`);
  return [
    buildGroundingFacts(pd),
    '',
    antiPatternBlock,  // 2026-05-30 F26: Karpathy closed loop — 최근 환각 anti-pattern inject
    qualityFeedback,  // 2026-05-27 SkillOpt: 자체 quality 추세 + 약점 인지
    portfolioFeedback,  // 2026-05-29 F22: 이전 portfolio outcome 통계 자가 학습
    focusBlock,  // 2026-05-29 F24: 세션별 시장 focus (morning=US / afternoon=KR / evening=US-pre)
    qualityFeedback ? '' : null,
    `You are a portfolio manager building an investment strategy. Date: ${TODAY}.${li}`,
    '',
    `[Institutional + Insider Signals]`,
    ctx.institutional || 'No data',
    '집중매매감지 = 5건 이상 내부자 신고 = 강한 확신 신호',
    '',
    `[Sector Valuations] ${sectorPe || 'No data'}`,
    `[Bollinger Band 과매수 경고] ${ctx.bbWarnings || 'None'}`,
    `[Short Squeeze Candidates] ${ctx.shorts || 'None'}`,
    `[Unusual Options Flow] ${ctx.optionsFlow || 'None'}`,
    `[13D/G 대량보유 변동] ${ctx.ownership || 'None'}`,
    `[N-PORT 뮤추얼펀드] ${ctx.nport || 'None'}`,
    `[Upcoming Earnings] ${earnings || 'None'}`,
    `[Supply Chain Signals] ${ctx.supplyChain || 'None'}`,
    '',
    getGuruContext(),
    '',
    '** OBJECTIVE: ALPHA GENERATION — Beat the index (S&P 500). **',
    '** Sector ETF rotation 권장 (sector-tilt 알파): VIX>20 → XLP/XLU/XLV (defensive) / VIX<14 → XLK/XLY (cyclical) **',
    '** Sector ETF (XLK/XLE/XLF/XLV/XLI/XLY/XLP/XLU/XLB/XLRE) 1-2개 포함 권장 (sector rotation, 10-15% each) **',
    '** Passive 인덱스 ETF (SPY/QQQ/VTI) + bonds ≤ 20% total **',
    '** 🎯 EXACTLY 12 stocks REQUIRED: 6 US-market (NYSE/NASDAQ) + 6 KR-market (.KS/.KQ). Session 무관 균등 보장. **',
    '** Each stock 5-12% allocation (sum=100). KR ticker 부족 시 [Live Prices] 의 KOSPI 200 / KOSDAQ 150 large-cap 활용. **',
    '** ⚠️ Tech 합계 ≤ 50% allocation (Tech 집중 회피, sector Sharpe: Consumer Disc 5.13 > Materials 2.79 > Tech 2.17) **',
    '** ⚠️ KR ticker (.KS) — 통화 ₩ (원화) 강제. $ 단위 절대 금지. 한국명: 005490=POSCO홀딩스, 005380=현대차, 035420=NAVER, 000660=SK하이닉스, 051910=LG화학, 005930=삼성전자 **',
    '',
    recentTickers.length ? `[ROTATION — last 10 reports used these tickers (AVOID): ${recentTickers.join(', ')}]` : '',
    '** 🔄 ROTATION RULE (강제 — 종목 다양성):',
    '   - ≥ 3 종목은 위 recent list 에 없는 NEW ticker (반복 메가캡 회피).',
    '   - [Live Prices] 의 mid-cap / large-cap pool 활용 — Healthcare (LLY/UNH/NVO/REGN/PFE), ',
    '     Financials (JPM/V/MA/GS/BLK), Defense (LMT/RTX/NOC/KTOS), Energy (XOM/CVX/SLB/ALB),',
    '     Industrials (CAT/HON/UNP/DE/GE/ETN), Consumer (COST/HD/SBUX/MCD/NKE) 등 600+ candidate 활용.',
    '   - 630 종목 중 매번 같은 10 종목만 추천하면 ALPHA 0 — diversification 필수.',
    ' **',
    '',
    'RULES:',
    '1. HIGH-CONVICTION ONLY — 고확신 종목만 선별. 개수 채우기 금지: 최대 12 (*지역 무관* — US/KR 비율 자유) 이되 *확신 있는 만큼만*,',
    '   부족하면 적게 내라(예: 총 6, 지역 균형 불필요 — 시그널 강한 쪽이 다수여도 됨). 억지로 12 채우지 마라. KR ticker 는 .KS/.KQ. ONLY [Live Prices] 의 종목.',
    '   Sector ETF 는 US 측에 포함 가능 (.KS/.KQ 제외). 신호 약한 종목으로 padding 금지.',
    '   Rank by signal: (1) insider 집중매수/13D, (2) squeeze score, (3) 13F accumulation, (4) options flow, (5) capital-flow momentum',
    '2. "market" field = us/korea/japan/china/europe/india/taiwan/global',
    '3. entryZone/stopLoss/target: SYNTHESIZE from technical + fundamental + guru analysis.',
    '   ⚠️ CRITICAL: Use the ACTUAL prices from [Live Prices] as your anchor. Do NOT use memorized/training prices.',
    '   TECHNICAL (use [COMPUTED_TECH] 진입지지선/200MA/50MA values):',
    '     - 진입지지선:$X in [COMPUTED_TECH] → center entry zone around that price (±2%)',
    '     - RSI>70 (overbought): entry at 200MA or 8-15% pullback from current [Live Prices] price',
    '     - RSI 50-70 (neutral): entry near 50MA support',
    '     - RSI<50 (oversold): entry near current [Live Prices] price (already discounted)',
    '   FUNDAMENTAL (use [Recent Company Financials]):',
    '     - High P/E growth stock (PEG 1.0-1.5): entry at 10-15% below 52주 고점 (margin of safety)',
    '     - Deep value (P/E < sector avg, PEG < 1): entry near current if fundamentals support',
    '   GURU FRAMEWORK (apply matching guru from context):',
    '     - Lynch/PEG: entry when PEG < 1 → current is entry, target = 20-30% above',
    '     - Druckenmiller/momentum: entry ONLY after MA confirmation, not before',
    '     - Marks/contrarian: entry on fear dips, wider entry zone',
    '     - Buffett/value: entry with 20-30% margin of safety vs intrinsic value',
    '   stopLoss: structural invalidation — BELOW key support (200MA or -8% below entry, whichever is tighter).',
    '   target: earnings/catalyst driven — use [Recent Financials] revenue growth to project.',
    '   ⚠️ SANITY CHECK: Your entryZone MUST be within ±30% of the [Live Prices] value. If it is not, you are hallucinating.',
    '   Also output entryPlan for system fallback: {"anchorReason":"current|50MA|200MA|52w_pullback","discountPct":0-5}',
    '4. rationale 100 chars max with real data signals',
    '5. allocation sum = 100, no single position > 25%',
    '6. action: buy=accumulate now, hold=keep, watch=wait for entry',
    '   ⚠️ KR tickers (.KS) — morning session 은 KST 장 미개장. Live Prices = 전일 종가.',
    '   한국 종목은 entry zone 을 더 넓게 (시장가 ±5%) 잡거나 action=watch 로 권장.',
    '7. entryRationale ≤80자: cite WHICH support level / indicator anchors the entry zone',
    '8. targetRationale ≤80자: fundamentals-first',
    '9. CRITICAL — UNIQUE rationale per stock: Each ticker MUST have a DIFFERENT rationale',
    '   citing THAT stock\'s specific primary signal. Do NOT copy-paste the same text.',
    '   Examples of different signals: insider filings count, squeeze score, options flow,',
    '   13F accumulation, earnings beat %, PE vs sector, RSI level, 52w position.',
    '',
    '⚠️ ANTI-COPY RULES FOR rationale (same violation type ruins the report):',
    '- Insider Buying in rationale: ONLY if [Institutional + Insider Signals] explicitly lists filings for THAT ticker.',
    '  Write the actual count (e.g. "insider 23건") — never use "insider buying" without a specific number.',
    '  If the ticker is NOT listed in insider signals, do NOT mention insider buying.',
    '- Short Squeeze in rationale: ONLY if [Short Squeeze Candidates] explicitly lists THAT ticker with a score.',
    '  Write the actual squeeze score (e.g. "squeeze 38") — never mention squeeze without the score.',
    '  If the ticker is NOT in squeeze candidates, do NOT mention squeeze at all.',
    '- If you find yourself writing similar insider/squeeze text for 3+ stocks, you are copy-pasting — stop and rewrite using each stock\'s own fundamental data instead.',
    '',
    '',
    '═══════════════════════════════════════════════════════════════',
    '⚠️ LIVE PRICES (as of TODAY — use THESE numbers, NOT your training data):',
    pd || 'No data',
    '═══════════════════════════════════════════════════════════════',
    getEntryFeedbackBlock(),
    getSellLearningBlock(),
    // 2026-05-29: Stage 1+2+3 룰 score 결과 — LLM 이 final 12 선택할 때 참고
    buyCandidates.length ? [
      '[BUY CANDIDATES — 1,200+ ticker 4-stage scoring 결과 top 30]',
      '(score = cumulative sum of 23 rules: tech/fund/구루/macro/micro/selflearn)',
      '(괄호 뒤 → = 실제 사업/주력제품. rationale 은 이 사업 사실에만 근거할 것. 모르는 종목 추측 금지.)',
      ...buyCandidates.slice(0, 30).map((c, i) => {
        // 사업보고서 본문 우선(자체개발 제품/사업) → 없으면 정적 한줄. + 되팔기 비중 forensic 플래그.
        const fil = c.filing;
        const filBiz = fil?.products ? String(fil.products).replace(/\s+/g, ' ').slice(0, 90) : (fil?.overview ? String(fil.overview).replace(/\s+/g, ' ').slice(0, 90) : '');
        const biz = filBiz || businessOneLiner(c.ticker);
        const resaleFlag = fil?.resale_ratio != null && fil.resale_ratio >= 0.4 ? ` [되팔기 ${Math.round(fil.resale_ratio * 100)}%·자체생산↓]` : '';
        return `  ${(i + 1).toString().padStart(2)}. ${c.ticker.padEnd(11)} score=${c.stage1Score} (${c.market}/${c.sector})${biz ? ` → ${biz}` : ''}${resaleFlag} — ${c.reasons.slice(0, 3).map(r => r.ruleId).join(', ')}`;
      }),
      'GUIDANCE: 위 score 는 정량 룰 결과. LLM 은 이 candidate pool 안에서 *고확신* 종목만 선택 — score 높은 것 우선.',
      '⚠️ 포트폴리오는 *지역 무관* — US/KR 균형 맞출 필요 없음. score 강한 종목이면 한 시장에 쏠려도(예: US 9 + KR 1, 또는 KR 다수) 무방. 확신 있는 후보가 적으면 적게 내라(개수 채우기·억지 추가 금지).',
      '',
    ].join('\n') : '',
    'Your entryZone/stopLoss/target MUST be anchored to the LIVE PRICES above.',
    'Past performance is informational only — do NOT mechanically push entry up. Use technical/fundamental analysis to decide entry zone.',
    'If you write a price that differs >30% from the live price, it is a HALLUCINATION.',
    '',
    `Respond in pure JSON (no markdown). ALL text values MUST be in ${TARGET_LANG}:`,
    '{"stance":"bullish|neutral|bearish",',
    '"portfolio":[{"ticker":"NVDA","name":"NVIDIA","sector":"Technology","market":"us",',
    `"rationale":"[≤100 chars in ${TARGET_LANG}, cite real data signals]","allocation":15,`,
    `"entryZone":"$X-Y","entryRationale":"[≤80 chars in ${TARGET_LANG}, cite support level / guru / margin-of-safety]",`,
    '"entryPlan":{"anchorReason":"50MA","discountPct":2},',
    `"stopLoss":"$Z","target":"$A","targetBull":"$B","targetRationale":"[≤80 chars in ${TARGET_LANG}, fundamentals-first]",`,
    '"confidence":"high","action":"buy"}],',
    `"sectorAllocation":[{"sector":"Technology","pct":25,"stance":"overweight","reason":"[≤40 chars in ${TARGET_LANG}]"}]}`,
    '고확신 portfolio items (최대 12, *지역 무관* — US/KR 비율 자유, 부족하면 적게 — 12 강제 금지), 5 sectorAllocation items. Pure JSON only.',
    '⚠️ entryZone MUST be based on [Live Prices] + analysis. entryPlan is a BACKUP — system uses it only if entryZone is hallucinated.',
    '🚫 rationale/entryRationale/targetRationale 는 해당 종목의 실제 sector 사업에만 근거. 무관한 산업의 "수요/시장/성장" thesis 금지 (예: 자동차주에 "바이오 수요", 반도체주에 "건설 수요"). 모르면 기술적/재무 신호만 인용.',
  ].join('\n');
}

function buildRegionalPrompt(ctx) {
  return [
    `You are a global market strategist. Date: ${TODAY}.${li}`,
    '',
    `[Capital Flows — 1W/4W returns by country/asset]`,
    ctx.flows || 'No data',
    `[Korean Market] ${ctx.koreaFlow || 'No data'}`,
    `[Asset-Class Fear & Greed] ${ctx.assetFg || 'No data'}`,
    '',
    'Provide bullish/neutral/bearish for each country based on flows and F&G.',
    'Respond in pure JSON (no markdown):',
    '{"regionStances":{',
    `"us":{"stance":"bullish","thesis":"[50-90자 서술형 in ${TARGET_LANG} — flows·F&G 수치를 *해석*해 스탠스 근거 서술]","keyData":"SPY 1w, F&G score"},`,
    `"korea":{"stance":"neutral","thesis":"...","keyData":"EWY 1w, F&G"},`,
    '"japan":{"stance":"...","thesis":"...","keyData":"..."},',
    '"china":{"stance":"...","thesis":"...","keyData":"..."},',
    '"europe":{"stance":"...","thesis":"...","keyData":"..."},',
    '"india":{"stance":"...","thesis":"...","keyData":"..."},',
    '"taiwan":{"stance":"...","thesis":"...","keyData":"..."},',
    '"brazil":{"stance":"...","thesis":"...","keyData":"..."},',
    '"australia":{"stance":"...","thesis":"...","keyData":"..."},',
    '"global":{"stance":"...","thesis":"...","keyData":"..."}',
    '}}',
    '## thesis field rule: 각 thesis 는 50-90자 서술형, 핵심만 — flows·F&G 수치를 *해석*해 스탠스 근거를 흐르는 문장으로 서술, 군더더기 없이.',
    'All 10 regions required. Pure JSON only.',
  ].join('\n');
}

function buildOpportunityPrompt(ctx) {
  return [
    `You are a short squeeze and insider trading specialist. Date: ${TODAY}. Write in ${TARGET_LANG}.`,
    '',
    `[Short Squeeze Candidates] ${ctx.shorts || 'None'}`,
    `[Insider + Institutional Signals] ${ctx.institutional || 'None'}`,
    `[Asset F&G] ${ctx.assetFg || 'No data'}`,
    '',
    `⚠️ filings count MUST match exactly what appears in [집중매매감지] — NEVER copy example numbers.`,
    `⚠️ 용어: "short squeeze" 는 *반드시* "공매도 스퀴즈" 또는 "숏 스퀴즈" 로 — 영어 "short" 를 "짧은" 으로, "squeeze" 를 "매수" 로 직역 금지. "짧은 매수 스퀴즈"·"짧은 매수 기회" 같은 표현 절대 금지.`,
    `Respond in pure JSON. ALL text values in ${TARGET_LANG}:`,
    `{"shortSqueeze":[{"ticker":"[TICKER]","score":0,"timing":"[≤40 chars in ${TARGET_LANG}]","risk":"[≤40 chars in ${TARGET_LANG}]"}],`,
    `"insiderSignals":[{"ticker":"[TICKER]","filings":[EXACT_COUNT_FROM_DATA],"dateRange":"[YYYY-MM-DD~YYYY-MM-DD from data]","significance":"[≤40 chars in ${TARGET_LANG}]","pattern":"[≤30 chars in ${TARGET_LANG}]"}],`,
    `"topOpportunity":"[110-190자 서술형 in ${TARGET_LANG}]"}`,
    '## topOpportunity field rules',
    `- topOpportunity: 110-190자 서술형, 핵심만. 최우선 기회를 *왜 지금* 인지 촉매·리스크와 함께 흐르는 문장으로 서술, 군더더기 없이.`,
    'Pure JSON only.',
  ].join('\n');
}

function buildNarrativePrompt(ctx, session, sectorPe, institutional) {
  // 2026-06-17 (사용자 "왜 미국장 시작했는데 한국장 얘기"): midnight=00:00 KST=11:00 EST → 미국장 *장중*
  //   (마감 아님). 기존 '미국장 마감' 오라벨이 LLM 을 KR 중심 내러티브로 유도 + getSessionFocus('US 장중') 와 모순.
  // 2026-11-11: 회차 이름별 상수 → 실행 시각의 장 phase(RUN_PHASES). 상수는 회차 시각이 바뀌자 '마감 직후'로 거짓말했다.
  const sc = `한국장 ${short(RUN_PHASES.kr)} · 미국장 ${short(RUN_PHASES.us)}`;
  const focus = getSessionFocus(session);
  return [
    `You are a market narrative writer. Session: ${sc} ${TODAY}. Write in ${TARGET_LANG}.`,
    // 2026-06-17 (사용자 "미국장 장중인데 KOSPI 로 시작"): US-primary 규칙을 KR 과 대칭으로 명시 추가.
    //   기존엔 KR-primary 만 명시돼 midnight(US 장중)인데 데이터가 KR-heavy 면 LLM 이 KOSPI 로 리드.
    `⚠️ 주력시장을 세션으로 고정하지 말 것 — story·why·watch 를 *그날 시그널(지수 변동폭·수급·리스크)이 가장 강한 시장* 중심으로 리드하라. KR 이 강하면 KOSPI/KOSDAQ 등락·외국인/기관 수급·한국 기업/공시·아시아를 *먼저*, US 가 강하면 S&P500/Nasdaq·미국 빅테크/섹터·연준·매크로를 *먼저*. 단 KR·US 양 시장 모두 각자 장 phase(KR: ${focus.marketPhases?.kr ?? '—'} / US: ${focus.marketPhases?.us ?? '—'}) 맥락을 반드시 포함 — 어느 쪽도 완전 생략 금지(주력 아닌 시장도 한 줄은 다뤄라).`,
    PHASE_NOTE,   // 2026-11-13: 숫자 성격(장중/종가)은 값 대신 규칙 한 문장으로 — lib/market-phase phaseNote
    '',
    `[Index Levels] ${ctx.indexLevels || 'No data'}`,
    `[Capital Flow Story] ${ctx.flows || 'No data'}`,
    `[News Events] ${ctx.news || 'No data'}`,
    ...(ctx.hotTopics ? [ctx.hotTopics] : []),
    `[Supply Chain Signals] ${ctx.supplyChain || 'No data'}`,
    `[Macro Context] ${ctx.macro || 'No data'}`,
    `[Institutional & Insider Signals] ${institutional || 'No data'}`,
    `[Sector Valuations & Returns] ${sectorPe || 'No data'}`,
    `[Short Squeeze & Options Flow] ${ctx.shorts || 'No data'}`,
    '',
    '## Theme extraction rules',
    'From the data above, identify 2-4 specific hot investment themes currently driving markets.',
    'Examples of good themes (name actual sector/tech/industry): "AI 반도체", "광통신", "전력 인프라", "바이오텍", "방산", "에너지", "핀테크", "클라우드".',
    'Do NOT write generic phrases like "테크", "성장주", "위험자산". Must be specific sub-sector or technology.',
    'Derive themes from the actual news/flows/institutional data provided, not from training data.',
    '',
    // 2026-06-17 (사용자 투자인용: "개인 비합리성이 아니라 군중이 같은 시기·같은 방식으로 쏠리는 집단 행동
    //   역학을 이해하는 것이 시장 상회의 열쇠"). 기존 prompt 는 개별 신호만 나열·momentum 추종 유도 →
    //   consensus 쏠림을 명시적 *역발상* 렌즈로 추가. 데이터 그라운딩 유지(쏠림 수치 창작 금지).
    '## 쏠림·역발상 렌즈 (집단 행동 역학 — MANDATORY 고려)',
    '- 핵심 원칙: "군중이 같은 시기에 같은 방향으로 쏠렸는가"가 변곡의 열쇠. 단순 momentum 추종이 아니라 쏠림의 극단을 본다.',
    '- 위 입력에서 컨센서스 과밀 판별: F&G 극단(≥75 탐욕 쏠림 / ≤25 공포 쏠림), 공매도 쏠림(스퀴즈 후보 多 = 숏 과밀), 자본흐름 일방향, 기관·뉴스가 한 내러티브로 수렴.',
    '- 쏠림이 극단이면 *역발상* 으로 해석: 전원 탐욕·롱 과밀 → 반전/되돌림 위험을 story·watch 에 명시 / 전원 공포·숏 과밀 → 스퀴즈·반등 기회를 명시.',
    '- ⚠️ 데이터에 쏠림 근거가 명시될 때만 언급 — F&G 점수·숏 비중 등 *입력값 기반*. 쏠림 수치·방향 창작 금지, 근거 없으면 생략.',
    '',
    '## ⚠️ 수치 그라운딩 (MANDATORY — 위반 시 보고서 환각)',
    '- 지수 레벨(KOSPI/KOSDAQ/S&P500/Nasdaq 등)·VIX 는 [Index Levels] 에 *명시된 값만* 인용. 데이터에 없으면 절대 레벨을 지어내지 말 것(예: 기억 기반 "KOSPI 2,780선 돌파" 같은 레벨 창작 금지).',
    '- 개별 종목 등락률(%)·포지션/수급 수치는 [입력 데이터]에 명시된 값만 인용 — 없으면 수치 없이 서술하거나 생략. COT/수급/% 등락 창작 금지.',
    '- ⚠️ 재무지표 %(매출 YoY·이익률 등)를 *주가 등락률(%)로 혼동 금지* — 예: 매출 +46.8% YoY 를 "주가 46.8% 상승"으로 쓰지 말 것. 둘은 전혀 다른 수치.',
    // 2026-06-16 라이브 noon 전수감사 결함 차단(verify-report.mjs narrative probe 와 짝).
    '- ⚠️ 수익률(return)을 자금유입/순매수규모(flow)로 둔갑 금지 — "4주 수익률 18%"를 "외국인 18% 유입/순매수"로 쓰지 말 것.',
    '- ⚠️ 외국인/기관 수급 *방향*은 입력에 명시된 방향만 — 입력이 "순매수 둔화/순매도"인데 "순매수 지속/연속 순매수"로 역전 금지.',
    '- ⚠️ 한자(漢字) 절대 금지 — 국가·통화도 한글(미국/중국/달러/원). 비한글 불가피시 영어(US)가 한자보다 낫다.',
    '',
    'Respond in pure JSON:',
    `{"why":"[90-160자, 핵심만 1-2 문장 서술형 in ${TARGET_LANG}]","watch":"[≤80 chars in ${TARGET_LANG}]","story":"[180-320자, 핵심만 2-3 문장 서술형 in ${TARGET_LANG}]","hotThemes":["specific theme 1","specific theme 2","specific theme 3"],"sessionNote":"[≤60 chars in ${TARGET_LANG}]"}`,
    '## story field rules',
    '- story: 180-320자, 핵심만 2-3 문장 서술형. 흐름·촉매·긴장을 연결한 시장 내러티브를 흐르는 문장으로 서술, 군더더기 없이. 단문 나열 금지.',
    // [Fix P3] Force 'why' to cite at least one concrete data point (not vague generic text)
    '## why field rules (MANDATORY)',
    '- why: 90-160자, 핵심만 1-2 문장 서술형. 수치를 인용하되 *왜* 그것이 오늘 시장을 움직이는지 흐르는 문장으로 해석, 군더더기 없이.',
    '- why MUST cite at least one specific data point: a named metric, percentage, index level, interest rate, or named market event.',
    '- GOOD why: "S&P500 PER 22x 고평가 → 섹터로테이션, 10Y 국채 4.3% 하락 기대로 성장주 매수"',
    '- BAD why: "전환기의 투자 유입 증가" (too vague — no numbers, no named metrics, no events)',
    '- If no specific data point exists in context, write exactly: N/A',
    '- hotThemes: array of 2-4 strings, each ≤15 chars, in ${TARGET_LANG}, specific sector/technology names only.',
    // 2026-06-12: "미국-이라의 평화협정" 사건 — 뉴스의 약어(US-IR)를 절단된 국가명으로 출력.
    '- Country names: NEVER abbreviate or truncate. Write full names (이란/이라크/사우디아라비아, NOT 이라/IR/사우디아). If unsure of the country, omit it.',
    'Pure JSON only.',
  ].join('\n');
}

function buildRiskMgmtPrompt(portfolio, riskLevel, bbWarnings, vix) {
  const positions = (portfolio ?? []).map(p =>
    `${p.ticker}(${p.allocation}%): entry=${p.entryZone} stop=${p.stopLoss} action=${p.action}`
  ).join('\n');
  return [
    `You are a risk manager. Write in ${TARGET_LANG}.`,
    '',
    `[Portfolio Positions]\n${positions}`,
    `[Overall Risk Level] ${riskLevel || 'medium'}`,
    `[BB Overextension] ${bbWarnings || 'None'}`,
    `[VIX] ${vix || 'No data'}`,
    '',
    'Respond in pure JSON:',
    `{"stopLossRationale":[{"ticker":"NVDA","rationale":"[≤60 chars in ${TARGET_LANG}]"}],"hedgingSuggestion":"[80-140자 서술형 in ${TARGET_LANG}]","portfolioRiskNote":"[100-170자 서술형 in ${TARGET_LANG}]"}`,
    '## narrative field rules',
    // 2026-06-17 (사용자 투자인용 — 집단 쏠림 역학): 포트폴리오가 시장 컨센서스와 같은 방향으로 과밀(전원
    //   인기 테마/쏠린 포지션)이면 그 동기화 자체가 리스크 — risk note 에 반영하도록 명시.
    '- portfolioRiskNote: 100-170자 서술형, 핵심만. 포트폴리오의 집중·상관·거시 리스크 + *컨센서스 쏠림*(보유 종목이 시장 군중과 같은 인기 방향으로 과밀하면 되돌림 시 동반 하락 위험)을 연결해 흐르는 문장으로 서술, 군더더기 없이.',
    '- hedgingSuggestion: 80-140자 서술형, 핵심만. 헤지 수단과 *발동 조건·근거* 를 흐르는 문장으로 서술, 군더더기 없이.',
    'Pure JSON only.',
  ].join('\n');
}

function buildCompanyChangesPrompt(portfolioItems, earnings, institutional, news, financials) {
  const portfolioRef = portfolioItems.map(p => p.ticker).join(', ');
  // 2026-06-02: KR 종목이 companyChanges 에서 누락되던 문제(institutional=US 13F 편향) — KR 명시.
  const krRef = portfolioItems.filter(p => /\.(KS|KQ)$/.test(p.ticker)).map(p => `${p.ticker}(${p.name ?? ''})`).join(', ');
  return [
    `You are a corporate analyst. Date: ${TODAY}. Write keyChange in ${TARGET_LANG}.`,
    '',
    `Portfolio (reference only): ${portfolioRef}`,
    krRef ? `Korean portfolio holdings (MUST cover ≥2 if any DART financials/news exist): ${krRef}` : '',
    '',
    `[Recent Financials] ${financials || 'No data'}`,
    `[Upcoming/Recent Earnings] ${earnings || 'None'}`,
    `[Institutional Changes] ${institutional || 'None'}`,
    `[News & Events] ${news || 'None'}`,
    '',
    'RULES:',
    '- Select ONLY 5-10 companies with the most NOTABLE recent changes from ALL context data above.',
    '- Include ANY company mentioned in context (NOT limited to portfolio tickers) if it has material news.',
    '- KR(.KS/.KQ) 종목도 반드시 포함: institutional(13F)은 US 전용이라 비어있어도, [Recent Financials](DART) + [News & Events] 로 KR 변화를 다뤄라. US 편향 금지.',
    '- "Notable change" means: earnings beat/miss, guidance revision, institutional large buy/sell, M&A, product launch, regulatory event.',
    '- SKIP companies with no material recent update — do NOT pad with tickers that have no news.',
    '- revenueYoY: use actual number from [Recent Financials]. Use null if missing (NEVER invent).',
    '- keyChange: describe the EVENT, not just a financial recitation. ≤60 chars, include actual numbers. (avoid bare "매출 +X%, 영업이익률 Y%" with no event framing.)',
    '- eventType: classify the change — one of: guidance_raise, guidance_cut, revenue_surge, revenue_growth, revenue_decline, mna, litigation, product_launch, regulatory, contract, executive_change, positive_development, negative_development, update.',
    `- whyMatters: ${TARGET_LANG}, 70-120자, 핵심만 — WHY this matters for an investor holding/watching it (thesis impact, what it confirms/threatens). 흐르는 문장으로 서술, 군더더기 없이. NOT a restatement of keyChange.`,
    `- nextCheck: ${TARGET_LANG}, ≤40 chars — the specific NEXT thing to watch (next earnings, guidance update, catalyst). null if genuinely unknown — do NOT invent dates.`,
    '',
    'Respond in pure JSON:',
    `{"companyChanges":[{"ticker":"[ACTUAL_TICKER]","name":"[Company Name]","revenueYoY":null,"latestQuarter":"[Q# FYYYY]","keyChange":"[${TARGET_LANG}: event with data ≤60 chars]","eventType":"[one of the enum]","guidance":"raised|maintained|lowered|unknown","sentiment":"positive|neutral|negative","whyMatters":"[${TARGET_LANG}: portfolio impact ≤70 chars]","nextCheck":"[${TARGET_LANG}: next catalyst ≤40 chars, or null]"}]}`,
    'Pure JSON only.',
  ].join('\n');
}

function buildStockDetailPrompt(buyStocks, institutional, shorts, earnings, sectorPe, news, technicalData = new Map(), financials = '') {
  const stockList = buyStocks.map(s => {
    const tech = technicalData.get(s.ticker);
    const techStr = tech ? ` [COMPUTED_TECH: ${tech}]` : '';
    return `- ${s.ticker}(${s.name}, ${s.sector}): entry=${s.entryZone}, target=${s.target}, rationale="${s.rationale}"${techStr}`;
  }).join('\n');
  return [
    `You are an equity research analyst. Date: ${TODAY}. Write ALL text in ${TARGET_LANG}.`,
    '',
    `Focus ONLY on these BUY-recommended stocks:\n${stockList}`,
    '',
    `[Institutional & Insider Signals] ${institutional || 'None'}`,
    `[Short Squeeze Candidates] ${shorts || 'None'}`,
    `[Upcoming / Recent Earnings] ${earnings || 'None'}`,
    `[Sector Valuations] ${sectorPe || 'No data'}`,
    `[Recent Company Financials (revenue YoY, operating margin)] ${financials || 'None'}`,
    `[Recent News] ${news || 'None'}`,
    '',
    'For EACH stock, provide:',
    '- catalysts: 2-3 SPECIFIC near-term catalysts with numbers — MUST be company events or fundamental data (earnings beat/guidance raise, product launch, institutional 13F buying count, analyst upgrade, M&A announcement, margin expansion). PROHIBITED: RSI, MA levels, volume %, 52-week range, technical chart patterns — these are NOT catalysts.',
    `- fundamentalBasis: 90-150자 서술형, 핵심만 — 재무 수치를 *해석*해 성장·마진·밸류에이션이 thesis 를 어떻게 뒷받침/위협하는지 흐르는 문장으로, 군더더기 없이. use [Recent Company Financials] data ONLY; revenue growth%, operating margin, ROE, PE (제공된 경우만).`,
    `  ⚠️ PE/PEG/ROE 는 [Recent Company Financials] 에 명시된 값만 인용. 없으면 절대 지어내지 말고(메모리 PE 금지) ROE·마진·매출성장으로 근거. KR 은 보통 PE 미제공 → ROE/netMargin 사용.`,
    `  ⚠️ 재무지표 %(매출/이익 YoY·마진)와 주가 등락률(%)을 *혼동 금지* — 예: 매출 +46.8% YoY 를 "주가 46.8% 상승"으로 쓰지 말 것. 주가 % 등락은 입력에 명시된 값만, 없으면 인용하지 말 것.`,
    `- technicalBasis: 70-120자 서술형, 핵심만 — MA/RSI/거래량 값과 그 *단기 추세·리스크*를 흐르는 문장으로 서술, 군더더기 없이. MUST use [COMPUTED_TECH] values verbatim if provided; otherwise estimate MA/RSI/volume`,
    '- riskNote: ≤60 chars — single biggest downside risk',
    '',
    '⚠️ ANTI-COPY RULES (violations will corrupt the report):',
    '- NEVER copy example values — every ticker needs UNIQUE catalysts/riskNote drawn from its own context data',
    '- catalysts must cite THIS ticker\'s actual product/event/financial data (NOT generic sector commentary)',
    '- riskNote must name THIS ticker\'s specific risk (NOT a generic industry risk reused across tickers)',
    '- If two tickers end up with identical catalysts or riskNote, you made an error — revise',
    // [Fix P1] Per-ticker catalyst uniqueness: squeeze score and insider data must be ticker-specific
    '- If Short Squeeze is cited as a catalyst, use the ACTUAL squeeze score from [Short Squeeze Candidates] for THAT specific ticker (NOT a shared fallback value). If the ticker is NOT listed there, do NOT mention squeeze at all.',
    '- If Insider Buying is cited as a catalyst, reference the actual insider count or dollar amount from [Institutional & Insider Signals] for THAT ticker only. If no data exists for that ticker, do NOT include Insider Buying as a catalyst.',
    '- Cross-check all tickers before responding: each ticker must have at least 2 catalysts that differ completely from every other ticker. Same catalyst text across tickers is an error.',
    '',
    'Respond in pure JSON (replace ALL placeholders with real data from context):',
    `{"stockDetails":[{"ticker":"[TICKER_1]","catalysts":["[company-specific event+number]","[second event]","[third]"],"fundamentalBasis":"[YoY%, margin%, ROE; PE만 제공시]","technicalBasis":"[MA status, RSI, vol]","riskNote":"[TICKER_1-unique risk ≤60 chars]"},{"ticker":"[TICKER_2]","catalysts":["[DIFFERENT event for TICKER_2]","..."],"fundamentalBasis":"...","technicalBasis":"...","riskNote":"[TICKER_2-unique risk]"}]}`,
    'Include ALL buy tickers. Pure JSON only.',
  ].join('\n');
}

function buildCritiquePrompt(portfolio, macroAnalysis, bbWarnings, assetFg) {
  const summary = portfolio.map(p =>
    `${p.ticker}(${p.action}) alloc=${p.allocation}% entry=${p.entryZone} target=${p.target} stop=${p.stopLoss ?? 'none'}: ${p.rationale}`
  ).join('\n');
  return [
    `You are a strict risk manager reviewing a portfolio. Write in ${TARGET_LANG}.`,
    '',
    `[Draft Portfolio]\n${summary}`,
    '',
    `[Macro Context] ${macroAnalysis || 'No data'}`,
    `[Overextension Signals] ${bbWarnings || 'None'}`,
    `[Asset Fear&Greed] ${assetFg || 'No data'}`,
    '',
    'For EACH ticker, assign one verdict and a specific correction:',
    'REVISE: fundamental problem — change action buy→watch/hold (overextended, macro headwind, concentration risk)',
    'WARN: target too optimistic, stop too loose, entry zone off, or allocation too high — adjust numbers',
    'OK: position is well-structured and defensible',
    '',
    'Rules: at least 30% of positions should get WARN or REVISE if any have RSI>70, allocation>20%, or target>20% above entry.',
    'Include specific numbers in corrections (e.g., "target too high, suggest $X", "cut alloc to Y%").',
    '',
    'Respond in pure JSON only:',
    `{"critiques":[{"ticker":"NVDA","verdict":"WARN","correction":"[≤80 chars in ${TARGET_LANG} with specific numbers]"}]}`,
  ].join('\n');
}

function applyCritique(portfolio, critiqueRaw) {
  try {
    const m = critiqueRaw.match(/\{[\s\S]*\}/);
    if (!m) return portfolio;
    const parsed = JSON.parse(m[0]);
    const critiques = parsed.critiques ?? [];
    if (!critiques.length) return portfolio;

    // Log all non-OK verdicts for visibility
    const flagged = critiques.filter(c => c.verdict !== 'OK');
    if (flagged.length > 0) {
      for (const f of flagged) console.log(`    ${f.verdict} ${f.ticker}: ${f.correction}`);
    }

    // When multiple entries exist per ticker, pick highest severity (REVISE > WARN > OK)
    const severity = v => v === 'REVISE' ? 2 : v === 'WARN' ? 1 : 0;
    const bestCritique = new Map();
    for (const c of critiques) {
      if (!c.ticker) continue;
      const ex = bestCritique.get(c.ticker);
      if (!ex || severity(c.verdict) > severity(ex.verdict)) bestCritique.set(c.ticker, c);
    }

    const result = portfolio.map(p => {
      const c = bestCritique.get(p.ticker);
      if (!c || c.verdict === 'OK') return p;
      const corr = c.correction ?? '';
      const updated = { ...p, critiqueNote: corr.slice(0, 80) };

      if (c.verdict === 'REVISE') {
        // Check if correction suggests downgrade to watch/hold
        const shouldWatch = /watch|hold|avoid|wait|진입금지|관망|대기|관찰|보류|철회|매수 취소|취소|overextended|overbought|매도|비중 축소|줄이기|오버확장|집중 매매|조정 및 매도|전환/.test(corr.toLowerCase());
        if (shouldWatch) updated.action = 'watch';
      }

      if (c.verdict === 'WARN') {
        // [Fix P4] Parse allocation target from critique notes
        // Pattern A: arrow pattern e.g. '21%->10%' or '26%=>10%'
        const arrowMatch = corr.match(/(\d+)%\s*[-=]?>+\s*(\d+)%/);
        // Pattern B: Korean/English reduction e.g. 'cut alloc to 10%' or '26%로 조정'
        const cutMatch = corr.match(/(?:cut|reduce|lower|낙|줄|조정).{0,20}?(\d+)%/i);
        const allocTarget = arrowMatch ? parseInt(arrowMatch[2], 10) : cutMatch ? parseInt(cutMatch[1], 10) : null;
        if (allocTarget !== null && allocTarget > 0 && allocTarget < p.allocation) {
          console.log(`    allocation adjusted: ticker=${p.ticker} old=${p.allocation}% new=${allocTarget}%`);
          updated.allocation = allocTarget;
        }
      }

      // Parse target price adjustment from critiqueNote (e.g. "₩270,000으로 조정" or "adjust target to $420")
      // Only apply if critique suggests LOWER target (overbought/overvalued) — don't let critique raise target
      {
        const priceMatch = corr.match(/[₩$]([\d,]+)\s*(?:으로|로)?\s*조정|adjust.*?target.*?[₩$]([\d,]+)/i);
        const rawNum = priceMatch?.[1] ?? priceMatch?.[2];
        if (rawNum) {
          const suggested = parseFloat(rawNum.replace(/,/g, ''));
          const existingNums = (updated.target ?? '').replace(/[₩$,\s]/g, '').match(/[\d.]+/g)?.map(Number).filter(n => n > 0) ?? [];
          const existingTarget = existingNums.length ? Math.max(...existingNums) : 0;
          // Only lower the target, never raise it via critique
          if (suggested > 0 && existingTarget > 0 && suggested < existingTarget) {
            const isKRTicker = (updated.ticker ?? '').endsWith('.KS');
            updated.target = isKRTicker ? `₩${Math.round(suggested).toLocaleString()}` : `$${suggested.toFixed(2)}`;
            console.log(`    target adjusted by critique: ${p.ticker} ${existingTarget} → ${suggested}`);
          }
        }
      }

      return updated;
    });

    // [Fix P4] Re-normalize allocations to sum to 100% after critique adjustments
    const adjTotal = result.reduce((s, p) => s + (p.allocation ?? 0), 0);
    if (adjTotal > 0 && Math.abs(adjTotal - 100) > 1) {
      const normalized = result.map(p => ({ ...p, allocation: Math.round((p.allocation ?? 0) / adjTotal * 100) }));
      const diff = 100 - normalized.reduce((s, p) => s + p.allocation, 0);
      if (diff !== 0 && normalized.length) normalized[0].allocation += diff;
      return normalized;
    }
    return result;
  } catch { return portfolio; }
}

// LLM sometimes writes full company name as ticker (NVIDIA instead of NVDA).
const TICKER_ALIASES = new Map([
  ['NVIDIA', 'NVDA'], ['ALPHABET', 'GOOGL'], ['GOOGLE', 'GOOGL'],
  ['METAPLATFORMS', 'META'], ['AMAZON', 'AMZN'], ['APPLE', 'AAPL'],
  ['MICROSOFT', 'MSFT'], ['TESLA', 'TSLA'], ['SAMSUNG', '005930.KS'],
  ['SAMSUNGELECTRONICS', '005930.KS'], ['SKHYNIX', '000660.KS'],
  ['HYUNDAI', '005380.KS'],
]);

// ── 포트폴리오 후처리 ────────────────────────────────────────────────────────────
function postProcessPortfolio(portfolio) {
  if (!Array.isArray(portfolio)) return [];
  const KR_NUM = /^\d{6}$/;
  // 2026-05-29: candidate-tickers 풀에 있는 KR 종목의 .KS/.KQ suffix lookup.
  //   문제: LLM 이 KOSDAQ 종목 (예: 056080 유진로봇) 을 .KS 로 잘못 출력 → 가격 fetch 실패.
  //   해결: 6자리 코드 → 풀에서 .KS / .KQ 둘 다 찾고 실제 존재하는 것 선택.
  const krSuffixMap = new Map();
  for (const t of CANDIDATE_TICKERS) {
    if (typeof t !== 'string') continue;
    const m = t.match(/^(\d{6})\.(KS|KQ)$/);
    if (m) krSuffixMap.set(m[1], t); // 첫 번째 발견된 suffix 사용
  }
  let items = portfolio.map(p => {
    let ticker = (p.ticker ?? '').trim();
    // 6자리 → 풀에서 정확한 suffix 찾기. 없으면 .KS 기본.
    if (KR_NUM.test(ticker)) {
      ticker = krSuffixMap.get(ticker) ?? `${ticker}.KS`;
    }
    // 잘못된 suffix 보정: 053610.KS 인데 풀엔 053610.KQ 만 있으면 .KQ 로 swap
    const krMatch = ticker.match(/^(\d{6})\.(KS|KQ)$/);
    if (krMatch && krSuffixMap.has(krMatch[1]) && krSuffixMap.get(krMatch[1]) !== ticker) {
      const correct = krSuffixMap.get(krMatch[1]);
      console.warn(`  [ticker-suffix] ${ticker} → ${correct} (풀에 ${correct} 만 존재)`);
      ticker = correct;
    }
    // Normalize alias: NVIDIA→NVDA, ALPHABET→GOOGL, etc.
    const aliasKey = ticker.toUpperCase().replace(/[\s.]/g, '');
    ticker = TICKER_ALIASES.get(aliasKey) ?? ticker;
    const action = p.action && ['buy','watch','hold'].includes(p.action) ? p.action : 'buy';
    // 2026-05-30: candidate-tickers meta 강제 override — LLM 환각 차단.
    //   원인: LLM 가 SK하이닉스 sector="Construction", NAVER sector="Energy" 같은 잘못된 매핑.
    //   meta 의 정확한 sector + name 으로 override. KR 종목은 한글 이름 (사용자 가시 표시).
    const meta = CANDIDATE_META[ticker];
    let sector = p.sector;
    let name = p.name;
    if (meta) {
      // sector: meta 우선. LLM 환각 차단.
      // 2026-05-30: case mismatch 도 catch — "It-software" vs "it-software" 같은 차이.
      if (meta.sector && meta.sector !== 'Unknown') {
        const llmLower = (p.sector ?? '').toLowerCase().trim();
        const metaLower = meta.sector.toLowerCase().trim();
        if (p.sector && llmLower !== metaLower) {
          console.warn(`  [sector-fix] ${ticker} sector "${p.sector}" → "${meta.sector}" (meta override, LLM 환각 차단)`);
        }
        sector = meta.sector;  // 항상 meta 사용 (case 통일)
      }
      // name: KR 종목은 한글 이름 (005490.KS → POSCO홀딩스). meta.name 가 ticker 와 같지 않을 때만.
      const isKR = ticker.endsWith('.KS') || ticker.endsWith('.KQ');
      if (isKR && meta.name && meta.name !== ticker) {
        name = meta.name;
      } else if (!isKR && meta.name && !name) {
        name = meta.name;
      }
    }
    // 2026-05-30: rationale 안의 52주/MA 환각 strip — Yahoo OHLCV 5y 섞임/액면분할 unit mismatch 차단.
    let rationale = p.rationale ?? '';
    const week52 = rationale.match(/52주\s*:\s*[₩$]?([\d,.]+)\s*-\s*[₩$]?([\d,.]+)/);
    if (week52) {
      const lo = parseFloat(week52[1].replace(/,/g, ''));
      const hi = parseFloat(week52[2].replace(/,/g, ''));
      if (lo > 0 && isFinite(hi) && hi / lo > 3) {
        // 52주 비정상 → 해당 segment 통째로 strip
        rationale = rationale.replace(/\s*,?\s*52주\s*:[^,|]+/, '').trim();
        console.warn(`  [52w-halluc] ${ticker} 52주 ${lo}-${hi} (${(hi/lo).toFixed(1)}x) — strip`);
      }
    }
    const m50 = rationale.match(/50MA[^₩$\d]*[₩$]?([\d,.]+)/);
    const m200 = rationale.match(/200MA[^₩$\d]*[₩$]?([\d,.]+)/);
    if (m50 && m200) {
      const v50 = parseFloat(m50[1].replace(/,/g, ''));
      const v200 = parseFloat(m200[1].replace(/,/g, ''));
      if (v50 > 0 && v200 > 0 && Math.abs(v50 / v200 - 1) > 0.5) {
        rationale = rationale.replace(/\s*,?\s*200MA[^,|]+/, '').replace(/\s*,?\s*50MA[^,|]+/, '').trim();
        console.warn(`  [ma-halluc] ${ticker} 50MA=${v50} vs 200MA=${v200} (gap>50%) — strip`);
      }
    }
    return { ...p, ticker, action, sector, name, rationale };
  }).filter(p => {
    const k = (p.ticker ?? '').toUpperCase();
    if (!k || INDEX_TICKERS.has(k)) return false;
    // 2026-05-29: 환각 ticker 차단. KR 6자리 코드인데 풀에 없으면 reject.
    //   예: 056100~130.KS 같은 LLM 가 만들어낸 환각 ticker.
    const krM = k.match(/^(\d{6})\.(KS|KQ)$/);
    if (krM && !krSuffixMap.has(krM[1])) {
      console.warn(`  [ticker-halluc] ❌ ${k} reject — candidate-tickers 풀에 없음 (LLM 환각)`);
      return false;
    }
    return true;
  });

  const dedupMap = new Map();
  for (const p of items) {
    const k = p.ticker.toUpperCase();
    const ex = dedupMap.get(k);
    if (!ex || (p.allocation ?? 0) > (ex.allocation ?? 0)) {
      if (ex) console.warn(`  ⚠️  ticker alias dedup: "${ex.ticker}" merged into "${p.ticker}"`);
      dedupMap.set(k, p);
    }
  }
  items = Array.from(dedupMap.values());

  // 2026-09-03 5번째 안전망: **매도 엔진이 긴급 경고한 종목은 사지 않는다.**
  //   사용자 지적("하우멧 폭락했는데 매수엔진 결함 아니냐")으로 조사한 결과,
  //   매도는 08-22 에 "50MA 이탈·RSI 36·손절선 접근"으로 제대로 경고했는데
  //   매수가 08-24·25·31·09-01(×3) 에 같은 종목을 계속 냈다. 같은 보고서가 서로 반대를 말한 셈이다.
  //   전수: 매도 7일 이내 재매수 766건, 그중 긴급도 high 직후가 324건 — 구조적 결함이다.
  //   차익 실현(medium, "목표가 도달")까지 막으면 잘 오른 종목을 영영 못 사므로 high 만 막고
  //   medium 은 경고를 달아 드러낸다.
  try {
    const sellMap = recentSellTickers(Number(process.env.BUY_SELL_CONFLICT_DAYS || 7));
    if (sellMap.size) {
      const { kept, blocked, flagged } = filterConflicts(items, sellMap);
      for (const b of blocked) {
        console.log(`  [매수차단] ${b.ticker} — ${b.at?.slice(0, 10)} 긴급 매도 경고: ${String(b.rationale).slice(0, 60)}`);
      }
      for (const f of flagged) console.log(`  [매수주의] ${f.ticker} — ${f.at?.slice(0, 10)} 매도 경고(${f.urgency}) 있음, 경고 표시하고 유지`);
      // 전부 걸러지면 포트폴리오가 비어 보고서가 망가진다. 그럴 땐 막지 않고 경고만 남긴다.
      if (kept.length) items = kept;
      else console.log('  [매수차단] 전 종목이 걸려 차단을 건너뛴다 — 경고만 남긴다');
    }
  } catch (e) {
    console.log(`  [매수차단] 건너뜀(${String(e?.message).slice(0, 60)}) — 차단 실패가 보고서를 막지는 않는다`);
  }

  // 2026-09-03 사용자: "둘째 날 셋째 날 넷째 날에 봤을 수도 있잖아."
  //   맞는 지적이다. 실측: HWM 은 19번 추천했고 그날 사서 지금 들고 있으면 14번이 손실이었다.
  //   상위 15종목 승률 38.9%. 시스템 자체 평가(+2.27%, SPY +0.52%)와 벌어지는 만큼이
  //   **매도 신호를 안 읽은 독자의 손실**이다.
  //   그런데 보고서에서는 12번째 추천도 첫 추천과 똑같이 "확신 high 매수" 로 보인다.
  //   숨기지 않는다 — 몇 번째인지, 첫 추천가 대비 지금 어디인지를 종목마다 붙인다.
  //   (막지는 않는다. 계속 추천할 근거가 있을 수 있다. 다만 독자가 알고 판단해야 한다.)
  try {
    items = items.map((p) => {
      const h = recommendationHistory(p.ticker, { days: 90 });
      if (!h || h.count < 2) return p;
      const now = Number(p.currentPrice ?? p.price ?? p.price_at_gen);
      const drift = (h.firstEntryMid && now) ? ((now / h.firstEntryMid - 1) * 100) : null;
      return {
        ...p,
        repeatInfo: {
          count: h.count,
          firstAt: h.firstAt,
          firstEntryMid: h.firstEntryMid,
          sinceFirstPct: drift == null ? null : Number(drift.toFixed(1)),
        },
      };
    });
    const repeats = items.filter((p) => p.repeatInfo);
    for (const p of repeats) {
      const r = p.repeatInfo;
      console.log(`  [반복추천] ${p.ticker} ${r.count}회째 · 첫 추천 ${String(r.firstAt).slice(0, 10)} @${r.firstEntryMid?.toFixed?.(1)}`
        + (r.sinceFirstPct == null ? '' : ` · 그때 샀다면 ${r.sinceFirstPct > 0 ? '+' : ''}${r.sinceFirstPct}%`));
    }
  } catch (e) {
    console.log(`  [반복추천] 계산 건너뜀(${String(e?.message).slice(0, 50)})`);
  }

  // 2026-09-04: **미국 티커도 풀과 대조한다.** 종전엔 KR 6자리만 검사했다(CLAUDE.md 4중 안전망).
  //   그래서 회사 이름이 티커로 들어와도 통과했다 — 실측: "TSMC"(→TSM), "NVIDIA"(→NVDA).
  //   둘 다 Yahoo 404 라 가격도 손익도 영영 안 붙는다. 풀에 없으면 낸다는 뜻이 없다.
  try {
    const usPool = new Set(CANDIDATE_TICKERS.filter((t) => !/\.(KS|KQ)$/.test(t)));
    const before = items.length;
    const dropped = [];
    items = items.filter((p) => {
      const t = String(p.ticker ?? '').toUpperCase();
      if (!t || /\.(KS|KQ)$/.test(t)) return true;          // KR 은 위에서 이미 봤다
      if (usPool.has(t)) return true;
      dropped.push(t);
      return false;
    });
    for (const t of dropped) console.log(`  [티커차단] ${t} — 종목 풀에 없다(회사 이름을 티커로 낸 것으로 보인다)`);
    // 전부 걸리면 되돌린다 — 풀이 덜 채워진 상태에서 포트폴리오를 비우면 보고서가 망가진다.
    if (!items.length && before) { console.log('  [티커차단] 전 종목이 걸려 되돌린다'); items = portfolio.slice(0, before); }
  } catch (e) {
    console.log(`  [티커차단] 건너뜀(${String(e?.message).slice(0, 50)})`);
  }

  // 2026-09-04 6번째 안전망: **물타기 차단.**
  //   사용자가 이틀에 걸쳐 짚은 것 — "하우멧 폭락했는데 매수엔진 결함 아니냐" →
  //   "둘째 날 셋째 날에 봤으면 손해잖아". 실측: 005490.KS 는 14일에 37회(하루 2.6회) 추천됐다.
  //   여러 번 밀었는데 첫 추천보다 내려간 종목은 논지가 틀린 것이다. 같은 논지를 반복하지 않는다.
  //   '반복'만으로는 안 막는다(TSM 8회 -0.5% 는 제자리다). '하락'만으로도 안 막는다(첫 추천일 수 있다).
  //   둘이 겹칠 때만 막는다 — 실측 21종목 중 4종목.
  try {
    const AVG_MIN = Number(process.env.AVG_DOWN_MIN_COUNT || 5);
    const AVG_DD = Number(process.env.AVG_DOWN_MAX_DD || -5);
    const { kept, blocked } = filterAveragingDown(
      items,
      (t) => { const h = recommendationHistory(t, { days: 30 }); return h && { count: h.count, firstEntryMid: h.firstEntryMid }; },
      (t) => { const p = items.find((x) => x.ticker === t); return Number(p?.currentPrice ?? p?.price ?? p?.price_at_gen) || null; },
      { minCount: AVG_MIN, maxDrawdownPct: AVG_DD });
    for (const b of blocked) {
      console.log(`  [물타기차단] ${b.ticker} — 30일 ${b.count}회 추천, 첫 진입 ${b.firstEntryMid?.toFixed?.(1)} 대비 ${b.driftPct}%`);
    }
    if (kept.length) items = kept;
    else if (blocked.length) console.log('  [물타기차단] 전 종목이 걸려 차단을 건너뛴다 — 경고만 남긴다');
  } catch (e) {
    console.log(`  [물타기차단] 건너뜀(${String(e?.message).slice(0, 50)})`);
  }

  const total = items.reduce((s, p) => s + (p.allocation ?? 0), 0);
  if (total > 0 && Math.abs(total - 100) > 2) {
    items = items.map(p => ({ ...p, allocation: Math.round((p.allocation ?? 0) / total * 100) }));
    const diff = 100 - items.reduce((s, p) => s + p.allocation, 0);
    if (diff !== 0 && items.length) items[0].allocation += diff;
  }
  return items;
}

// Fix 2: cross-ticker catalyst dedup — if the same catalyst text appears for multiple
// tickers (LLM copy-pasted insider/squeeze data), remove it from all but the first.
function dedupCrossTickerCatalysts(items) {
  const usedCatalysts = new Set();
  let removed = 0;
  const result = items.map(p => ({
    ...p,
    catalysts: (p.catalysts ?? []).filter(c => {
      if (!c || typeof c !== 'string') return false;
      const key = c.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 60);
      if (usedCatalysts.has(key)) { removed++; return false; }
      usedCatalysts.add(key);
      return true;
    }),
  }));
  if (removed > 0) console.warn(`  ⚠️  cross-ticker catalyst dedup: ${removed}개 중복 제거됨`);
  return result;
}

// ── Step 1: 다단계 Ollama 생성 ─────────────────────────────────────────────────
async function refreshAllData() {
  const cronSecret = env.CRON_SECRET?.trim();
  if (!cronSecret) {
    console.log('  ⚠️  CRON_SECRET 없음 — 데이터 갱신 건너뜀 (캐시 그대로 사용)');
    return;
  }
  console.log('  update-all 호출 중...');
  try {
    const res = await fetch(`${SITE}/api/cron/update-all`, {
      headers: { 'Authorization': `Bearer ${cronSecret}`, 'Cache-Control': 'no-store' },
      signal: AbortSignal.timeout(65000),
    });
    if (res.ok) {
      const d = await res.json();
      const ok = d.results?.filter(r => r.ok).length ?? '?';
      const total = d.results?.length ?? '?';
      console.log(`  ✅ update-all 완료 (${ok}/${total} API 갱신)`);
    } else {
      console.log(`  ⚠️  update-all ${res.status} — 캐시 그대로 사용`);
    }
  } catch (e) {
    console.log(`  ⚠️  update-all 타임아웃/실패 (${e.message}) — 캐시 그대로 사용`);
  }
}

// ── Best-of-N 포트폴리오 (2026-06-15) — N개 draft 생성 후 안전/근거 점수로 최선 선택(환각 감소) ──
//   목적: published 환각 감소. priced ticker(실가 있음=NE 아님) + entryZone 실가 ±15% 근접 + rationale 비중복 가산.
//   winner 에 기존 검증 가드(postProcessPortfolio/validateEntryZones/ENTRY_CALIBRATION) 그대로 적용 — 안전 불변.
//   env PORTFOLIO_BEST_OF_N (기본 2, 1=기존 단일 draft 동작). 전부 실패해도 기존 total<4 retry / total<1 exit 가드가 처리.
function parseEntryMid(entryZone) {
  if (entryZone == null) return null;
  const nums = String(entryZone).replace(/,/g, '').match(/\d+(?:\.\d+)?/g);
  if (!nums) return null;
  const vals = nums.map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (!vals.length) return null;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}
function scorePortfolioDraft(data, livePrices) {
  const pf = data?.portfolio;
  if (!Array.isArray(pf) || pf.length === 0) return -1e9;
  let score = 0;
  const rats = [];
  for (const p of pf) {
    const t = p?.ticker;
    if (!t) { score -= 3; continue; }
    const price = livePrices?.get?.(t)?.price;
    if (price && price > 0) {
      score += 2;                              // 실가 있는 유효 종목(NE 위험 낮음)
      const mid = parseEntryMid(p.entryZone);
      if (mid) score += Math.abs(mid / price - 1) <= 0.15 ? 1 : -1; // entryZone 실가 근접/환각
    } else {
      score -= 2;                              // 실가 없음 → 환각/NE 의심
    }
    if (typeof p.rationale === 'string' && p.rationale.trim().length >= 15) {
      score += 0.5;
      rats.push(p.rationale.trim().slice(0, 50));
    }
  }
  if (rats.length) score += 2 * (new Set(rats).size / rats.length); // 비중복 rationale 가산(복붙 패널티)
  score += Math.min(pf.length, 12) * 0.2;      // 유효 후보 多 약가산(강제 아님)
  return score;
}

async function generateViaOllama() {
  const session = getSession();
  console.log(`\n=== 로컬 Ollama 보고서 생성 (${modelArg}) ===`);
  console.log(`locale: ${localeArg} (${TARGET_LANG}), session: ${session}, auto-upload: ${autoUpload}`);

  // ── [0/7] 데이터 최신화 ──────────────────────────────────────────────────────
  console.log('\n[0/7] 데이터 최신화 (update-all)...');
  await refreshAllData();

  // ── [1/7] 데이터 수집 ────────────────────────────────────────────────────────
  console.log('\n[1/7] 컨텍스트 데이터 수집 (16개 API 병렬)...');
  const [ctxRaw, livePrices, sectorPe, sectorPeRaw, earnings] = await Promise.all([
    gatherContext(),
    getLivePrices(),
    getSectorSummary(),
    getSectorPeRaw(),
    getUpcomingEarnings(),
  ]);
  // 2026-08-20: 종전에는 buildCtxSummary 가 buildIndexLevelsBlock 보다 먼저 호출됐다.
  //   그래서 ctx.indexLevelsMap 이 undefined 였고, region-flow 가 스탠스 판정 입력에 넣으려던
  //   KOSPI 당일 등락이 프로덕션에서 한 번도 실행되지 않았다(코드는 있는데 효과 0).
  //   지수 블록을 먼저 가져와서 넘긴다 — 네트워크 호출 1건이라 순서를 앞당겨도 비용 차이가 없다.
  const { text: indexLevels, map: indexLevelsMap, levels: indexLevelsAbs } = await buildIndexLevelsBlock();
  if (indexLevels) console.log(`  [index-levels] ${indexLevels}`);
  const ctx = buildCtxSummary({ ...ctxRaw, indexLevelsMap });
  // 2026-11-07: 최근 48시간 경제 언론이 평소보다 많이 다룬 이슈(lib/news-topics). 실패하면 칸 없이 가되 크게 남긴다.
  let hotTopicsBlock = '';
  try {
    const scanSources = new Set(loadFeeds().filter((f) => f.topicScan).map((f) => f.source));
    const topics = hotTopicsFromDb(openDb(), { scanSources, top: 6 });
    hotTopicsBlock = hotTopicsPromptBlock(formatHotTopics(topics));
    console.log(`  [hot-topics] ${topics.length}개: ${topics.map((t) => `${t.word}(${t.sources}곳)`).join(', ') || '없음'}`);
  } catch (e) {
    console.warn(`  [hot-topics] ⚠️ 못 셌다 — 이번 보고서는 이 칸 없이 간다: ${String(e?.stack ?? e).slice(0, 300)}`);
  }
  {
    // 어떤 입력이 실제로 들어왔는지 남긴다 — 순서가 또 바뀌면 여기서 드러난다.
    const io = koreaFlowInputs({ ...ctxRaw, indexLevelsMap });
    console.log(`  [region-flow 입력] 지수 ${io.index ? '✓' : '✗'} · ETF ${io.etf ? '✓' : '✗'} · 외국인수급 ${io.foreign ? '✓' : '✗'}`);
  }
  const priceData = pricesSection(livePrices);
  const cascadeStr = await getActiveCascadeSignals(livePrices);
  const cascadeBlock = cascadeStr
    ? `\n[CASCADE PATTERNS — must-consider for portfolio selection]\n` +
      `(L=leader, → 표시는 일반적 전파 순서. 🔥ACTIVE 는 1d ≥3% 임펄스 감지)\n${cascadeStr}`
    : '';
  // 2026-06-16: 실시간 지수 레벨 — 프롬프트가 실제 KOSPI/S&P 레벨을 갖게 해 train-memory 환각 차단.
  //   (2026-08-20: buildCtxSummary 보다 먼저 가져오도록 위로 옮겼다 — 아래 참조는 그 결과를 쓴다.)
  const ctxWithCascade = {
    ...ctx,
    flows: ctx.flows + cascadeBlock,
    news: ctx.news + cascadeBlock,
    hotTopics: hotTopicsBlock,
    indexLevels,  // [Index Levels] 블록 — macro·narrative 프롬프트가 인용
    indexLevelsMap,  // 구조화 등락% — narrative-fix 환각 대조
  };

  // ── 데이터 수집 요약 ─────────────────────────────────────────────────────────
  // 2026-08-21: 종전엔 손으로 적은 ctxNullCheck 목록이었다. gatherContext 가 25종을 반환하는데
  //   14종만 검사하고 있었다 — 나머지 11종(blockTrades·credit·fearGreedAssets·fearGreedByCountry·
  //   fundFlows·fx·narratives·newsGap·optionsFlow·supplyChainSignals·ticFlows)은 비어도 로그가 없었다.
  //   목록은 반드시 실제와 갈린다. 객체에서 파생시켜 새 섹션이 자동으로 검사 대상이 되게 한다.
  //   null(수집 실패)과 빈 컬렉션(응답은 왔으나 내용 없음)을 구분한다 — 대응이 다르다.
  const ctxCoverage = inspectContextSections(ctxRaw);
    // 2026-08-22: 섹션의 *실제 키 모양* 을 남긴다. check-context-fields 가 이걸 근거로
    //   '없는 필드를 읽는 코드' 를 잡는다(같은 부류 버그를 이 저장소에서 세 번 만났다).
    //   값은 안 담는다 — 키 이름과 종류만.
    try {
      writeFileSync(resolve(ROOT, 'logs/ctx-shapes.json'),
        JSON.stringify({ at: new Date().toISOString(), shapes: describeContextShapes(ctxRaw) }, null, 2));
    } catch { /* 기록 실패는 보고서와 무관 */ }
  if (ctxCoverage.failed.length || ctxCoverage.empty.length) {
    console.warn(`  ⚠️  컨텍스트 ${formatContextCoverage(ctxCoverage)}`);
  } else {
    console.log(`  ✅ 컨텍스트 ${ctxCoverage.total}종 전부 수신`);
  }
  console.log(`  cascade 기사: ${ctxRaw.cascade?.length ?? 0}개, insider: ${ctxRaw.insider?.length ?? 0}건`);
  console.log(`  macro=${ctx.macro.length}c, sentiment=${ctx.sentiment.length}c, flows=${ctx.flows.length}c`);
  console.log(`  news=${ctx.news.length}c (preview: ${ctx.news.slice(0, 100).replace(/\n/g, ' ')})`);
  console.log(`  institutional=${ctx.institutional.length}c, shorts=${ctx.shorts.length}c`);
  console.log(`  prices=${livePrices.size} tickers, sectorPe=${sectorPe.length}c (raw ${sectorPeRaw.length} 섹터), earnings=${earnings.length}c`);

  // 2026-05-29: 매수 후보 4-stage scoring (Wave 1 portfolio LLM 호출 직전)
  // macro/sector/region 데이터는 ctxRaw 에서 추출. 매도와 동일 macroCtx 재사용.
  console.log('\n[1.5/7] 매수 후보 4-stage scoring (1,200+ ticker)...');
  // 2026-09-10 (사용자 승인): 이 단계는 Wave 1 보다 먼저 돌아 riskLevel·섹터/지역 스탠스가 없었다.
  //   그래서 이를 쓰는 룰 5개(rotation_sector_in · rotation_defensive · macro_low_risk ·
  //   micro_sector_overweight · micro_region_bullish, 점수 비중 19/293)가 한 번도 발화하지 못했다.
  //   순서를 바꾸면 후보 선정 자체가 달라져 추천이 흔들린다 — 대신 **직전 회차 값**을 쓴다.
  //   리스크 레벨·스탠스는 한 회차(3~5시간) 사이에 잘 뒤집히지 않는다. 10시간이 넘으면 안 쓴다.
  const priorMacro = (() => {
    // 예외를 조용히 삼키지 않는다 — 못 읽었으면 왜 못 읽었는지 남긴다.
    try { return loadPriorMacroState(openDb(), { locale: localeArg }); }
    catch (e) { console.warn(`  ⚠️  [buy-cand] 직전 회차 거시 스탠스를 못 읽었다: ${String(e.message).slice(0, 70)}`); return null; }
  })();
  console.log(priorMacro
    ? `  [buy-cand] 거시 스탠스는 ${priorMacro.provenance} — risk=${priorMacro.riskLevel ?? 'N/A'} · 섹터 ${priorMacro.sectorStanceMap.size} · 지역 ${priorMacro.regionStanceMap.size}`
    : '  [buy-cand] 쓸 만한 직전 회차가 없다 — 거시 스탠스 없이 점수를 낸다(종전과 동일)');

  const buyMacroCtx = {
    riskLevel: priorMacro?.riskLevel ?? null, // 직전 회차 값(없으면 null — 종전 동작)
    // 2026-06-12 fix: volatility 응답 필드는 .vix (.score 는 미존재 — earlyWarning 과 동일 오필드 버그.
    //   매수 룰의 ctx.vix 가 항상 null 이라 VIX 조건 룰이 한 번도 발화 못 하던 상태)
    vix: ctxRaw?.volatility?.vix ?? null,
    fgScore: ctxRaw?.fearGreed?.score ?? ctxRaw?.fear_greed?.score ?? null,
    sectorPeMap: new Map((sectorPeRaw ?? []).map(s => [canonSector(s.sector) ?? String(s.sector ?? '').toLowerCase(), s.peAvg ?? s.peRatio])),
    sectorStanceMap: priorMacro?.sectorStanceMap ?? new Map(),
    regionStanceMap: priorMacro?.regionStanceMap ?? new Map(),
    // 근거 문자열에 붙여 '지금 값이 아니라 직전 회차 값' 임을 숨기지 않는다.
    stanceProvenance: priorMacro?.provenance ?? null,
    newsSentimentMap: (() => {
      // 2026-06-12 죽은 신호 복원: ① 기사 스키마에 tickers 필드 부재 ② 필드명도 ctxRaw.news(미존재,
      //   실제는 cascade) — micro_news_positive 가 개통 이래 0 발화. 제목/요약 ↔ 종목명·티커
      //   결정론 매칭으로 복원 (KR 은 한글 종목명 — KR 뉴스 신호맹 부분 해소).
      const m = new Map();
      const articles = ctxRaw?.cascade ?? [];
      if (!articles.length) return m;
      let candMeta = {}; let usNames = {};
      try { candMeta = JSON.parse(readFileSync(resolve(ROOT, 'data/candidate-tickers.json'), 'utf8')); } catch { /* */ }
      try { usNames = JSON.parse(readFileSync(resolve(ROOT, 'data/company-names.json'), 'utf8')); } catch { /* */ }
      const texts = articles.map((a) => ({ text: `${a.title ?? ''} ${a.summary ?? ''}`, sentiment: a.sentiment }));
      for (const t of candMeta.tickers ?? []) {
        const isKR = /\.(KS|KQ)$/.test(t);
        const needles = [];
        const metaName = candMeta.meta?.[t]?.name;
        if (isKR) { if (metaName && metaName.length >= 2 && /[가-힣]/.test(metaName)) needles.push(metaName); }
        else {
          if (t.length >= 3) needles.push(new RegExp(`\\b${t.replace(/[.\-]/g, '\\$&')}\\b`));  // 티커 심볼 (대문자 그대로)
          const full = String(usNames[t] ?? '').replace(/,? (inc|corp|co|plc|ltd|holdings?|group)\.?$/i, '').trim();
          if (full.length >= 5) needles.push(new RegExp(`\\b${full.replace(/[.*+?^${'$'}{}()|[\\]\\\\]/g, '\\$&')}\\b`, 'i'));
        }
        if (!needles.length) continue;
        for (const { text, sentiment } of texts) {
          const hit = needles.some((n) => typeof n === 'string' ? text.includes(n) : n.test(text));
          if (!hit) continue;
          if (!m.has(t)) m.set(t, { pos: 0, neg: 0, count: 0 });
          const s = m.get(t); s.count++;
          if (sentiment === 'positive' || sentiment === 'bullish') s.pos++;
          else if (sentiment === 'negative' || sentiment === 'bearish') s.neg++;
        }
      }
      for (const [, v] of m) {
        v.posRatio = v.count ? v.pos / v.count : 0;
        v.negRatio = v.count ? v.neg / v.count : 0;
      }
      if (m.size) console.log(`  [news-match] 기사↔종목 매칭 ${m.size}종 (뉴스 sentiment 신호 복원)`);
      return m;
    })(),
      // 2026-08-22: 종전엔 `i.filings ?? i.count ?? 1` 이었는데 insider 원소에 그 두 필드가 없다
      //   (실행 시점 모양 실측 20키). 값이 항상 1 이라 micro_insider_buying{filings_gte:3} 이
      //   구조적으로 발화 불가였다. 행 수를 세되 **매수만** 센다 — 라이브 분포가 매도 48:매수 1 이라
      //   전체를 세면 내부자 매도를 매수 신호로 만든다. 방향은 insider-direction 단일 출처를 쓴다.
      insiderMap: buildInsiderBuyMap(ctxRaw?.insider),
    newsGapMap: new Map((ctxRaw?.newsGap ?? []).filter(g => g.ticker && typeof g.gapScore === 'number').map(g => [g.ticker, g.gapScore])),  // 2026-06-12
    // 2026-08-21: 종전 `ctxRaw?.shorts`(복수)는 존재하지 않는 키였다 — 원본은 :3815 `short:`(단수)다.
    //   그래서 이 맵이 영구히 비었고 :5379 squeezeScore 가 항상 null 이라 후보 점수 룰이 침묵 미발화했다.
    //   ctx.short 는 배열이거나 {entries:[...]} 두 형태다(:2514 와 동일 처리).
    squeezeMap: (() => {
      const sd = ctxRaw?.short;
      const arr = Array.isArray(sd) ? sd : (sd?.entries ?? []);
      const m = new Map(arr.filter(s => s?.ticker && typeof s.squeezeScore === 'number').map(s => [s.ticker, s.squeezeScore]));
      if (m.size) console.log(`  [squeeze-map] 실측 스퀴즈 점수 ${m.size}종 로드 (후보 점수 룰에 주입)`);
      else console.warn('  [squeeze-map] 실측 스퀴즈 점수 0종 — 공매도 소스 확인 필요');
      return m;
    })(),
    // 2026-08-22: 죽은 배선 수리. 종전엔 `ctxRaw.cascade`(= news-cascade **기사** 배열, :3882)에서
    //   downstreamBeneficiaries 를 읽었는데 그 스키마엔 그 필드가 없다(실측 12개 키 전수 확인).
    //   그 필드를 만드는 건 /api/supply-chain-signals 이고 ctxRaw 에는 supplyChainSignals 로
    //   따로 담긴다(:3887). *다른 객체* 를 읽고 있었다 → Set 이 언제나 비어
    //   micro_cascade_upstream 룰이 구조적으로 발화 불가였다(최근 12보고서 발화 0회).
    cascadeUpstreamSet: buildCascadeUpstreamSet(ctxRaw),
    // 2026-06-13: 전 종목 사전수집 재무 (사용자 "미리미리 수집") — build-financials-cache 산출.
    //   stage-1 에서 전 종목 펀더멘털(매출YoY/영업이익률/ROE) 평가 → top-50 깔때기 제약 제거.
    finCacheMap: (() => {
      try {
        const fc = JSON.parse(readFileSync(resolve(ROOT, 'data/financials.json'), 'utf8'));
        const m = new Map(Object.entries(fc));
        if (m.size) console.log(`  [fin-cache] 사전수집 재무 ${m.size}종 로드 (전 종목 펀더멘털 stage-1)`);
        return m;
      } catch { return new Map(); }
    })(),
    // 2026-06-13: 수주잔고 (사용자 "전종목 할수있는법") — SEC RPO(ASC606 표준태그) build-backlog 산출.
    //   잔고 레벨 + YoY(증가율 = 향후 매출 가시성). 주문기반 산업만 보유(은행/소매 null=정상).
    backlogMap: (() => {
      try {
        const bl = JSON.parse(readFileSync(resolve(ROOT, 'data/backlog.json'), 'utf8'));
        const m = new Map(Object.entries(bl));
        if (m.size) console.log(`  [backlog] 수주잔고(RPO) ${m.size}종 로드 (종목선정 입력)`);
        return m;
      } catch { return new Map(); }
    })(),
    // 2026-06-13: 공급망 계약 신호 (사용자 "계약 상세가 종목선정에 반영돼야 — US·KR 둘다") — DART(KR)
    //   +SEC 8-K(US) 계약 win/loss 를 ticker별 매핑. 금액(원) 있으면 동봉 → 룰이 규모 가중.
    contractMap: (() => {
      const m = new Map();
      for (const s of (ctxRaw?.supplyChainSignals ?? [])) {
        if (!s.ticker || (s.signalType !== 'contract_win' && s.signalType !== 'contract_loss')) continue;
        const e = m.get(s.ticker);
        const cand = { type: s.signalType, conviction: s.conviction ?? 0, amountWon: s.contractAmountWon ?? null, revenuePct: s.contractRevenuePct ?? null, summary: s.summary ?? '' };
        if (!e || cand.conviction > e.conviction) m.set(s.ticker, cand);
      }
      if (m.size) console.log(`  [contract] 공급망 계약 신호 ${m.size}종 매핑 (종목선정 입력)`);
      return m;
    })(),
    // 2026-06-13: UOA·버스트 micro 신호 (사용자 "옵션플로우/블록트레이드도 보고서 참고되나") —
    //   ticker별 call/put 프리미엄 합산 + 최대 버스트 (둘 다 무료 파생 라이브, 결정론).
    uoaMap: (() => {
      const m = new Map();
      for (const o of (ctxRaw?.optionsFlow ?? [])) {
        if (!o.ticker || !o.premiumUsd) continue;
        const e = m.get(o.ticker) ?? { callPrem: 0, putPrem: 0 };
        if (o.optionType === 'call') e.callPrem += o.premiumUsd; else e.putPrem += o.premiumUsd;
        m.set(o.ticker, e);
      }
      if (m.size) console.log(`  [uoa] 옵션 unusual activity ${m.size}종 매핑`);
      return m;
    })(),
    burstMap: (() => {
      const m = new Map();
      for (const b of (ctxRaw?.blockTrades ?? [])) {
        if (!b.ticker || !b.valueUsd) continue;
        const e = m.get(b.ticker);
        if (!e || b.valueUsd > e.notional) m.set(b.ticker, { notional: b.valueUsd, dir: b.exchange === 'burst-up' ? 'up' : 'down' });
      }
      if (m.size) console.log(`  [burst] 거래량 버스트 ${m.size}종 매핑`);
      return m;
    })(),
  };
  const buyCandidates = await buildBuyCandidates(livePrices, buyMacroCtx, 30);
  // 이 회차의 거시 스탠스가 '지금 값' 인지 '직전 회차 값' 인지 보고서에 남긴다.
  //   로그는 회전되지만 보고서는 남는다 — 나중에 "왜 이 종목이 뽑혔나" 를 되짚을 때 필요하다.
  const buyStanceSource = priorMacro
    ? { source: 'prior_report', reportId: priorMacro.reportId, ageHours: Number(priorMacro.ageHours.toFixed(1)) }
    : { source: 'none', note: '쓸 만한 직전 회차가 없어 거시 스탠스 없이 점수를 냈다' };

  // ── [2/7] Wave 1: 5섹션 병렬 ─────────────────────────────────────────────────
  console.log('\n[2/7] Wave1 — 5개 병렬 Ollama 호출 (macro/portfolio/regional/opportunity/narrative)...');
  const wave1Start = Date.now();
  // 2026-07-04: flow claim contract — 결정론 근거(진짜 flow vs 가격 proxy)를 계산해 프롬프트 계약+최종 백스톱에 사용.
  // ETF ΔSO 실측(일별 창설/상환) 주입 — snapshot-etf-so MAINT 적재분. 스냅샷 <2개면 [] (claim 자동 미발화).
  try {
    const { getEtfSoFlows } = await import('./lib/db.mjs');
    ctxRaw.etfSoFlows = getEtfSoFlows(7);
    // ctx 요약(buildCtxSummary)은 이 시점 이전에 빌드됨 — fundFlows 프롬프트 문자열에 직접 합류.
    const _soLine = ctxRaw.etfSoFlows
      .filter((e) => e.flowUsd != null && Math.abs(e.flowUsd) >= 3e8).slice(0, 5)
      .map((e) => `${e.ticker} ${e.flowUsd >= 0 ? '+' : ''}${(e.flowUsd / 1e9).toFixed(1)}B(${e.dSharesPct >= 0 ? '+' : ''}${e.dSharesPct}% SO/${e.days}d)`)
      .join(' | ');
    if (_soLine) ctxWithCascade.fundFlows = `${ctxWithCascade.fundFlows ?? ''}${ctxWithCascade.fundFlows ? '\n' : ''}ETF별 ΔSO 실측(창설+/상환-): ${_soLine}`;
    if (ctxRaw.etfSoFlows.length) console.log(`  [etf-so] ΔSO 실측 ${ctxRaw.etfSoFlows.length}종 (top: ${ctxRaw.etfSoFlows[0].ticker} ${(ctxRaw.etfSoFlows[0].flowUsd / 1e9).toFixed(1)}B)`);
  } catch (e) { console.warn(`  [etf-so] skip: ${e.message}`); }
  const flowEvidence = buildFlowNarrativeEvidence(ctxRaw);
  if (flowEvidence.primaryClaim) console.log(`  [flow-evidence] ${flowEvidence.primaryClaim.kind}: ${flowEvidence.primaryClaim.text}`);
  else console.log('  [flow-evidence] 뚜렷한 자산이동 근거 없음 — thesis 언급 비강제');
  // 2026-06-15: 포트폴리오 Best-of-N — N개 draft 생성→안전/근거 점수로 최선 선택(환각 감소). N=1=기존 동작.
  const PF_N = Math.max(1, Math.min(4, parseInt(process.env.PORTFOLIO_BEST_OF_N ?? '2', 10) || 1));
  const pfPrompt = buildPortfolioPrompt(ctxWithCascade, sectorPe, earnings, priceData, buyCandidates);
  const wave1 = await Promise.all([
    callOllama(buildMacroPrompt(ctxWithCascade, ctx.vixCtx, session, flowEvidence), modelArg, 3600000, 'macro'),
    ...Array.from({ length: PF_N }, (_, i) => callOllama(pfPrompt, modelArg, 3600000, PF_N > 1 ? `portfolio-${i + 1}/${PF_N}` : 'portfolio')),
    callOllama(buildRegionalPrompt(ctxWithCascade), modelArg, 3600000, 'regional'),
    callOllama(buildOpportunityPrompt(ctxWithCascade), modelArg, 3600000, 'opportunity'),
    callOllama(buildNarrativePrompt(ctxWithCascade, session, sectorPe, ctxWithCascade.institutional), modelArg, 3600000, 'narrative'),
  ]);
  const macroRaw = wave1[0];
  const portfolioDrafts = wave1.slice(1, 1 + PF_N);
  const regionalRaw = wave1[1 + PF_N];
  const opportunityRaw = wave1[2 + PF_N];
  const narrativeRaw = wave1[3 + PF_N];
  console.log(`  Wave1 총 소요: ${((Date.now() - wave1Start) / 1000).toFixed(1)}s`);

  let macroData        = parseJson(macroRaw, 'macro');
  // Best-of-N 선택: 각 draft 파싱+점수 → 최고점. 점수계산 throw 시 첫 유효 draft 폴백(불변: 항상 진행).
  let portfolioData;
  try {
    const scored = portfolioDrafts
      .map((raw, i) => { const d = parseJson(raw, `portfolio${PF_N > 1 ? '-' + (i + 1) : ''}`); return { d, s: d ? scorePortfolioDraft(d, livePrices) : -1e9, i }; })
      .sort((a, b) => b.s - a.s);
    portfolioData = scored[0]?.d ?? null;
    if (PF_N > 1) console.log(`  [portfolio best-of-${PF_N}] picked #${(scored[0]?.i ?? 0) + 1} score=${(scored[0]?.s ?? 0).toFixed(1)} (all: ${scored.map((x) => x.s.toFixed(0)).join(', ')})`);
  } catch (e) {
    console.warn(`  [portfolio best-of-N] 점수계산 실패(${e.message}) — 첫 draft 폴백`);
    portfolioData = parseJson(portfolioDrafts[0], 'portfolio');
  }
  let regionalData     = parseJson(regionalRaw, 'regional');
  const opportunityData = parseJson(opportunityRaw, 'opportunity');
  // 2026-08-21: 재시도에서 재대입한다(아래 retryNeeded 블록). marketNarrative 는 게이트가 차단하는 값이라
  //   일시 실패 한 번에 발간이 통째로 막힌다 — macro/regional 과 같은 등급인데 재시도만 없었다.
  let narrativeData  = parseJson(narrativeRaw, 'narrative');

  // narrative 결과 로그
  if (narrativeData) {
    const themes = Array.isArray(narrativeData.hotThemes) ? narrativeData.hotThemes.join(', ') : '없음';
    console.log(`  [narrative] why="${(narrativeData.why ?? '').slice(0, 60)}" hotThemes=[${themes}]`);
  }

  // Retry failed wave1 calls once
  const retryNeeded = [];
  if (!macroData)     retryNeeded.push('macro');
  if (!regionalData)  retryNeeded.push('regional');
  // 2026-08-21: narrative 추가. 게이트가 :854 `if (!report.marketNarrative) issues.push(...)` 로
  //   *차단* 하는데 재시도가 없었다. 실제로 조절기 장애 때 narrative 만 유실된 채 진행됐다
  //   (로그: opportunity=false(squeeze:0), narrative=false).
  //   opportunity 는 :860 이 warnings(비차단)이라 재시도를 붙이지 않는다 — 없어도 발간되는 섹션에
  //   재시도를 다는 건 증상 덮기다. 게이트 등급이 기준이다(wave1-retry.test.mjs 가 이 불변식을 검사).
  if (!narrativeData) retryNeeded.push('narrative');
  if (retryNeeded.length > 0) {
    console.log(`  parse failed [${retryNeeded.join(', ')}] — retrying...`);
    const retries = await Promise.all([
      !macroData    ? callOllama(buildMacroPrompt(ctxWithCascade, ctx.vixCtx, session, flowEvidence), modelArg, 3600000, 'macro-retry')    : Promise.resolve(null),
      !regionalData ? callOllama(buildRegionalPrompt(ctxWithCascade), modelArg, 3600000, 'regional-retry')                   : Promise.resolve(null),
      !narrativeData ? callOllama(buildNarrativePrompt(ctxWithCascade, session, sectorPe, ctxWithCascade.institutional), modelArg, 3600000, 'narrative-retry') : Promise.resolve(null),
    ]);
    if (!macroData    && retries[0]) macroData    = parseJson(retries[0], 'macro-retry');
    if (!regionalData && retries[1]) regionalData = parseJson(retries[1], 'regional-retry');
    if (!narrativeData && retries[2]) narrativeData = parseJson(retries[2], 'narrative-retry');
  }

  // 2026-07-06 (사용자 "기본적 분석 왜 비어있지?"): macro 파싱은 성공했는데 개별 카드 필드만 누락한 경우
  //   (morning 발간본 fundamentalAnalysis="" → 빈 카드) 그 필드만 표적 재요청. 전체 재생성보다 싸고,
  //   verify 의 narrative_card_empty 게이트에 걸려 발간 차단되기 전에 선제 백필. 실패 시 게이트가 최종 방어.
  if (macroData) {
    for (const { field: f, min } of emptyCards(macroData)) {
      console.log(`  [card-backfill] ${f} 누락/부실 → 표적 재요청`);
      try {
        const sys = `너는 금융 애널리스트다. 아래 거시/시장 데이터로 "${f}" 한 필드만 ${TARGET_LANG} 서술형 2문장(${min}~260자)으로 작성하라. 수치를 지어내지 말고 주어진 데이터만 인용. JSON 만 출력: {"${f}":"..."}`;
        const raw = await callOllama(`${sys}\n\n[데이터]\n${buildMacroPrompt(ctxWithCascade, ctx.vixCtx, session, flowEvidence).slice(0, 3500)}`, modelArg, 720000, `card-${f}`);
        const got = parseJson(raw, `card-${f}`)?.[f];
        if (got && String(got).trim().length >= min) { macroData[f] = String(got).trim(); console.log(`  [card-backfill] ${f} ✓ (${macroData[f].length}자)`); }
      } catch (e) { console.warn(`  [card-backfill] ${f} skip: ${e?.message}`); }
    }
  }

  console.log(`  macro=${!!macroData}(riskLevel:${macroData?.riskLevel ?? 'N/A'}), portfolio=${!!portfolioData}(${portfolioData?.portfolio?.length ?? 0}개), regional=${!!regionalData}(${Object.keys(regionalData?.regionStances ?? {}).length}지역)`);
  console.log(`  opportunity=${!!opportunityData}(squeeze:${opportunityData?.shortSqueeze?.length ?? 0}), narrative=${!!narrativeData}`);

  // Portfolio — 고확신 종목만(개수 강제 X). 2026-06-14 사용자 지시 "12 꽉 채우지 마, 없을수도 많을수도 — 품질만".
  //   종전: US6+KR6 강제 retry + candidate pool 합성 padding('Auto-pad 추가검증 권장' 가짜 종목 주입)으로
  //   매 보고서 12 강제 → 신호 약한 filler 오염. retry 는 *생성부실*(파싱실패/total<4)일 때만, padding 전면 제거.
  const countByMarket = (arr) => {
    const items = arr ?? [];
    const kr = items.filter(p => p.ticker?.endsWith('.KS') || p.ticker?.endsWith('.KQ')).length;
    const us = items.length - kr;
    return { us, kr, total: items.length };
  };
  const pickBetter = (a, b) => {  // 더 많은 *유효* 종목을 낸 쪽(품질 후보 수) 선택
    return countByMarket(b?.portfolio).total > countByMarket(a?.portfolio).total ? b : a;
  };
  let portfolioCounts = countByMarket(portfolioData?.portfolio);
  // 생성부실(total < 4)일 때만 1회 retry — 6+6 채우기용 아님(품질 후보가 적은 건 정상).
  if (portfolioCounts.total < 4) {
    console.log(`  portfolio total ${portfolioCounts.total} (<4) — 생성부실 의심, 1회 retry (개수강제 아님)...`);
    const portfolioRetry = await callOllama(buildPortfolioPrompt(ctxWithCascade, sectorPe, earnings, priceData, buyCandidates), modelArg, 3600000, 'portfolio-retry-1');
    const portfolioRetryData = parseJson(portfolioRetry, 'portfolio-retry-1');
    portfolioData = pickBetter(portfolioData, portfolioRetryData);
    portfolioCounts = countByMarket(portfolioData?.portfolio);
  }
  console.log(`  portfolio 확정: US ${portfolioCounts.us} + KR ${portfolioCounts.kr} = ${portfolioCounts.total} (고확신 기준, 개수 강제 없음)`);
  if (portfolioCounts.total < 1) {
    console.error('❌ Wave1 포트폴리오 생성 실패 (total 0). 종료합니다.');
    process.exit(1);
  }
  // auto-pad 제거 — 합성 종목 금지(사용자 지시). 품질 후보만 그대로 사용.

  // ── [3/7] Wave 2: 3섹션 병렬 ─────────────────────────────────────────────────
  console.log('\n[3/7] Wave2 — 리스크/기업변화/종목상세 병렬 호출...');
  // 현재가와 동떨어진 entryZone/stopLoss/target 보정 (LLM 환각 방지)
  const rawPortfolio = portfolioData.portfolio ?? [];
  const postProcessed = postProcessPortfolio(rawPortfolio);
  // Log alias normalization results
  {
    const before = rawPortfolio.map(p => p.ticker ?? '');
    const after  = postProcessed.map(p => p.ticker ?? '');
    const aliased = before.filter((t, i) => t !== after[i]);
    if (aliased.length) console.log(`  [postProcess] alias 정규화: ${aliased.map((t, i) => `${t}→${after[before.indexOf(t)]}`).join(', ')}`);
    const removed = before.filter(t => !after.includes(t) && !aliased.includes(t));
    if (removed.length) console.log(`  [postProcess] 필터 제거 (인덱스/빈값): ${removed.join(', ')}`);
    console.log(`  [postProcess] 포트폴리오: ${rawPortfolio.length}개 → ${postProcessed.length}개`);
  }
  // Two-pass skeleton-fill: LLM 이 entryPlan 만 출력 → 시스템이 livePrice 로 entry/stop/target 계산 (1차 방어선)
  const planComputed = computePricesFromPlan(postProcessed, livePrices);
  {
    const planned = planComputed.filter(p => p._entryAnchor);
    if (planned.length) {
      console.log(`  [computePricesFromPlan] ${planned.length}/${planComputed.length} 종목 plan 적용: ${planned.map(p => `${p.ticker}(${p._entryAnchor})`).join(', ')}`);
    } else {
      console.log(`  [computePricesFromPlan] entryPlan 없음 — 구버전 path (validateEntryZones 만으로 보정)`);
    }
  }
  // _entryAnchor 메타필드 제거 (보고서에 노출 안 함)
  for (const p of planComputed) delete p._entryAnchor;
  const portfolioItems = validateEntryZones(planComputed, livePrices);
  // Log entryZone clamping results
  {
    const clamped = portfolioItems.filter((p, i) => p.entryZone !== postProcessed[i]?.entryZone);
    if (clamped.length) console.log(`  [validateEntryZones] 보정: ${clamped.map(p => `${p.ticker}(${p.entryZone})`).join(', ')}`);
    else console.log(`  [validateEntryZones] 보정 없음 (${portfolioItems.length}개 그대로)`);
  }
  const buyStocks = portfolioItems
    .filter(p => p.action === 'buy')
    .map(p => ({ ticker: p.ticker, name: p.name ?? p.ticker, sector: p.sector ?? '', rationale: p.rationale ?? '', entryZone: p.entryZone ?? '', target: p.target ?? '' }));
  const watchStocksEarly = portfolioItems.filter(p => p.action === 'watch').map(p => p.ticker);
  if (watchStocksEarly.length) console.log(`  [포트폴리오] watch 종목(초기): ${watchStocksEarly.join(', ')}`);
  console.log(`  buy=${buyStocks.length}개: ${buyStocks.map(s => s.ticker).join(', ')}`);

  const portfolioForFinancials = portfolioItems.map(p => p.ticker);
  // 재무 데이터 + OHLCV 기술 지표 병렬 수집
  const [companyFinancials, technicalData, financialsMap] = await Promise.all([
    getCompanyFinancials(portfolioForFinancials, livePrices),
    buildTechnicalData(buyStocks.map(s => s.ticker), livePrices),
    getFinancialsMap(portfolioForFinancials),  // 2026-06-03: earnings_archive 적재용 ticker-keyed 맵
  ]);
  if (technicalData.size > 0) {
    console.log(`  기술지표 계산 완료: ${[...technicalData.entries()].map(([t, v]) => `${t}(${v})`).join(', ')}`);
  }

  // ── 후처리: 신호 digest 빌드 + rationale 중복 제거 ─────────────────────────
  const signalDigest = buildSignalDigest(ctxRaw, technicalData, companyFinancials);
  const portfolioItemsDeduped = deduplicateRationales(portfolioItems, signalDigest);
  // buyStocks도 deduplicated rationale로 갱신
  const buyStocksDeduped = portfolioItemsDeduped
    .filter(p => p.action === 'buy')
    .map(p => ({ ticker: p.ticker, name: p.name ?? p.ticker, sector: p.sector ?? '', rationale: p.rationale ?? '', entryZone: p.entryZone ?? '', target: p.target ?? '' }));

  // 2026-05-29: 매도 후보 — multi-factor (가격/tech/fund/구루/macro/micro) + Karpathy outcome 학습.
  const excludeForSell = new Set(portfolioItemsDeduped.map(p => p.ticker));
  // sectorPe 도 같은 sectorKey 로 조회된다 — 함께 맞춘다.
  const sectorPeMap = new Map((sectorPeRaw ?? [])
    .map(s => [canonSector(s.sector) ?? String(s.sector ?? '').toLowerCase(), s.peAvg ?? s.peRatio]));
  // 2026-09-10: 조회 키(sectorKey)를 정규 이름으로 바꿨으므로 **매도 쪽 맵도 같은 이름**이어야 한다.
  //   한쪽만 바꾸면 매수는 살고 매도가 죽는다 — 공유하는 ctx 빌더를 통해 같은 키로 찾기 때문이다.
  const sectorStanceMap = new Map((portfolioData?.sectorAllocation ?? [])
    .map(s => [canonSector(s.sector) ?? String(s.sector ?? '').toLowerCase(), s.stance]));
  const regionStanceMap = new Map(Object.entries(regionalData?.regionStances ?? {}).map(([k, v]) => [k === 'korea' ? 'kr' : k, v?.stance]));
  // 2026-06-14 죽은 신호 배선 복원 (ChatGPT 리뷰 §3-2 검증 결과 — sell macroCtx 의 3개 맵이 미존재
  //   필드를 읽어 micro_news_*/micro_13f_distribution/macro_vix_spike 가 silently inert 였음):
  //   ① newsSentimentMap: ctx.news?.articles(미존재) → buyMacroCtx 의 cascade-기반 정상 맵 재사용
  //      (uoaMap/contractMap 과 동일 패턴, 종목↔기사 결정론 매칭 + pos/neg/posRatio/negRatio 포함).
  const newsSentimentMap = buyMacroCtx.newsSentimentMap ?? new Map();
  // 2026-06-06: 내부자 매도 데이터 plumbing — signalDigest insider {buys,sells} → 매도엔진 ctx.
  const insiderDigest = new Map();
  for (const [t, d] of signalDigest) if (d.insider) insiderDigest.set(t, d.insider);
  //   ② inst13f: ctxRaw.signals(미존재) → 실제 기관수급 소스 ctxRaw.ownership(13D/G 지분변동)에서
  //      changePct 부호로 reducers/adders 산출. nport(N-PORT) positionsChange 보강.
  const inst13f = new Map();
  const bump13f = (t, pct, shares) => {
    if (!t) return;
    const d = inst13f.get(t) ?? { reducers: 0, adders: 0, netShares: 0 };
    if (pct < 0) d.reducers++; else if (pct > 0) d.adders++;
    d.netShares += (Number(shares) || 0);
    inst13f.set(t, d);
  };
  for (const o of (Array.isArray(ctxRaw?.ownership) ? ctxRaw.ownership : [])) bump13f(o.ticker, Number(o.changePct ?? o.pct ?? 0), o.sharesChanged ?? 0);
    // 2026-08-22: nport 13F 누적 가지 제거. check-context-fields 가 잡았다 —
    //   ctxRaw.nport 실제 키는 byTicker·funds·fundCount·source·updatedAt 이고 `positions` 는 없다.
    //   폴백 `Array.isArray(ctxRaw?.nport)` 도 객체라 false → 이 루프는 개통 이래 한 번도 안 돌았다.
    //   byTicker 로 연결하지 *않는다*: 원소가 {ticker,totalValueUsd,totalShares,funds} 로
    //   **변화율이 없다**. bump13f 는 변화량 누적기라(pct<0→reducers, netShares+=shares)
    //   절대 보유량을 넣으면 순변화 지표가 오염된다. 없는 신호를 만들어내지 않는다.
    //   nport-holdings 가 delta 를 제공하게 되면 그때 연결할 것.
  const macroCtx = {
    riskLevel: macroData?.riskLevel ?? null,
    //   ③ vix: .score(미존재) → .vix (buy 경로 line 6065 와 동일, earlyWarning 과 같은 오필드 버그였음)
    vix: ctxRaw?.volatility?.vix ?? null,
    fgScore: ctxRaw?.fearGreed?.score ?? ctxRaw?.fear_greed?.score ?? null,
    sectorPeMap, sectorStanceMap, regionStanceMap, newsSentimentMap,
    insider: insiderDigest, inst13f,
    uoaMap: buyMacroCtx.uoaMap,  // 2026-06-13: UOA put 편중 매도 신호 (매수와 동일 소스)
    contractMap: buyMacroCtx.contractMap,  // 2026-06-13: 공급계약 해지 매도 신호
  };
  const sellCands = await buildSellCandidates(livePrices, excludeForSell, macroCtx);
  console.log(`  매도 후보: US ${sellCands.us.length} + KR ${sellCands.kr.length} = ${sellCands.total} (multi-factor)`);

  const wave2Start = Date.now();
  const wave2Calls = [
    callOllama(buildRiskMgmtPrompt(portfolioItemsDeduped, macroData?.riskLevel ?? 'medium', ctx.bbWarnings, ctx.vixCtx), modelArg, 3600000, 'risk'),
    callOllama(buildCompanyChangesPrompt(portfolioItemsDeduped, earnings, ctx.institutional, ctx.news, companyFinancials), modelArg, 3600000, 'companyChanges'),
  ];
  if (buyStocksDeduped.length > 0) {
    wave2Calls.push(callOllama(buildStockDetailPrompt(buyStocksDeduped, ctx.institutional, ctx.shorts, earnings, sectorPe, ctx.news, technicalData, companyFinancials), modelArg, 3600000, 'stockDetail'));
  } else {
    wave2Calls.push(Promise.resolve(null));
  }
  // 매도 후보가 있을 때만 LLM rationale 생성. 2026-06-16: Best-of-N (포트폴리오와 대칭).
  //   N개 draft → GROUNDING 점수로 최선 선택. 점수계산 throw / 전부 실패 시 첫 파싱 draft 폴백(기존 동작).
  const SELL_N = Math.max(1, Math.min(4, parseInt(process.env.SELL_BEST_OF_N ?? '2', 10) || 1));
  if (sellCands.total > 0) {
    const sellPrompt = buildSellRationalePrompt(sellCands);
    const sellBestOfN = (async () => {
      const drafts = await Promise.all(
        Array.from({ length: SELL_N }, (_, i) =>
          callOllama(sellPrompt, modelArg, 960000, SELL_N > 1 ? `sellRationale-${i + 1}/${SELL_N}` : 'sellRationale')),
      );
      if (SELL_N === 1) return drafts[0];
      try {
        const scored = drafts
          .map((raw, i) => { const d = parseJson(raw, `sellRationale-${i + 1}`); return { raw, d, s: d ? scoreSellRationaleDraft(d, sellCands) : -1e9, i }; })
          .sort((a, b) => b.s - a.s);
        const best = scored[0];
        if (best && best.s > -1e9 && best.raw) {
          console.log(`  [sellRationale best-of-${SELL_N}] picked #${best.i + 1} score=${best.s.toFixed(1)} (all: ${scored.map(x => x.s.toFixed(0)).join(', ')})`);
          return best.raw;
        }
      } catch (e) {
        console.warn(`  [sellRationale best-of-N] 점수계산 실패(${e.message}) — 첫 draft 폴백`);
      }
      // 폴백: 첫 번째 파싱 가능한 draft (없으면 첫 raw)
      const firstParsable = drafts.find(r => parseJson(r, 'sellRationale-fallback'));
      return firstParsable ?? drafts[0] ?? null;
    })();
    wave2Calls.push(sellBestOfN);
  } else {
    wave2Calls.push(Promise.resolve(null));
  }

  const [riskRaw, companyChangesRaw, stockDetailRaw, sellRationaleRaw] = await Promise.all(wave2Calls);
  console.log(`  Wave2 총 소요: ${((Date.now() - wave2Start) / 1000).toFixed(1)}s`);
  const riskData = parseJson(riskRaw, 'risk');
  const companyChangesData = parseJson(companyChangesRaw, 'companyChanges');

  // 매도 rationale 머지
  if (sellRationaleRaw) {
    const sd = parseJson(sellRationaleRaw, 'sellRationale');
    const recMap = new Map();
    if (Array.isArray(sd?.sellRecommendations)) {
      for (const r of sd.sellRecommendations) {
        if (r.ticker) recMap.set(r.ticker.toUpperCase(), r);
      }
    }
    // sellType / urgency = sell-rules-tuned.json 의 ruleId / urgency 사용 (하드코딩 X)
    for (const c of [...sellCands.us, ...sellCands.kr]) {
      const llm = recMap.get(c.ticker.toUpperCase());
      c.rationale = llm?.rationale ?? c.reason;
      // 2026-06-12: LLM sellType override 제거 — 분류는 룰엔진의 결정론 사실 ("숫자는 코드가").
      //   실측: PVH ruleId=price_target_near 를 LLM 이 stop_breach 로 오분류 적재 → firstSellDate
      //   kind-group 매칭 실패. LLM 은 rationale 문장만 담당.
      c.sellType = c.ruleId;
      // urgency 는 룰에서 정의된 값 사용 (LLM override 허용)
      if (llm?.urgency) c.urgency = llm.urgency;
    }
    console.log(`  매도 rationale: LLM 매핑 ${recMap.size}개 / 룰 폴백 ${sellCands.total - recMap.size}개`);
  } else {
    for (const c of [...sellCands.us, ...sellCands.kr]) {
      c.rationale = c.reason;
      c.sellType = c.ruleId;
      // urgency 는 buildSellCandidates 에서 이미 룰 메타로 설정됨
    }
  }

  // 2026-06-06: 양방향 경합심사 (사용자 "매도 후보를 매수신호로도 재심사") — 매도 추천을 *매수신호*로
  //   cross-examine. 강한 매수신호(과매도 반등 / 골든크로스 추세유효)가 있으면 매도와 충돌 → 플래그.
  //   리스크관리 우선이라 매도 자체는 취소 안 하되, "전량매도 대신 부분매도/관망" 으로 충돌을 surface.
  //   buy→sell veto(경합심사 게이트)와 합쳐 양방향 합의 완성. sellSideReview 는 trail 에도 적재.
  // 2026-06-14 (ChatGPT D1 차용): adjudicateSellVsBuy 전면 강화.
  //   ① 기존엔 macroCtx.signals(미정의)→sig={}→buyOpp 항상 공백 → 역심판이 사실상 inert 였음.
  //      sell 후보 tech 를 fetchSellSignals 로 실측 + evaluateBuyRule(전체 buy 엔진)으로 buyScore 산출.
  //   ② 3개 하드코딩(RSI/골든크로스/PEG) → 전체 buy-rule 엔진 평가(데이터 가용 룰 발화).
  //   ③ target_near 를 sell/partial_take_profit/trail/hold action ladder 로 분리(매수score vs 매도score).
  const HARD_SELL = new Set(['price_stop_breach', 'tech_dead_cross', 'tech_200ma_breach', 'fund_margin_decline', 'micro_insider_selling', 'micro_supply_contract_loss']);
  const TARGET_NEAR = new Set(['price_target_near']);
  const buyRulesForReview = loadBuyRules()?.rules ?? [];
  let sellSideReview = [];
  const sellListAll = [...sellCands.us, ...sellCands.kr];
  const revSig = sellListAll.length ? await fetchSellSignals(sellListAll.map(c => c.ticker)) : new Map();
  for (const c of sellListAll) {
    const s = revSig.get(c.ticker) ?? {};
    const isKR = /\.(KS|KQ)$/.test(c.ticker);
    const sectorKey = String(c.sector ?? '').toLowerCase();
    // 매수 엔진 재평가 ctx (evaluateBuyRule). fetchSellSignals 필드 → buy-rule 기대명 alias.
    const buyCtx = {
      price: livePrices.get(c.ticker)?.price ?? null,
      rsi: s.rsi, sma50: s.sma50, sma200: s.sma200,
      high52w: livePrices.get(c.ticker)?.high52w ?? null, low52w: livePrices.get(c.ticker)?.low52w ?? null, fgScore: macroCtx?.fg ?? null,
      revenueGrowth: s.revenueYoY ?? null, peg: s.peg ?? null, peRatio: s.peRatio ?? null,
      sectorPe: macroCtx.sectorPeMap?.get(sectorKey) ?? null,
      sectorStance: macroCtx.sectorStanceMap?.get(sectorKey) ?? null,
      regionStance: macroCtx.regionStanceMap?.get(isKR ? 'kr' : 'us') ?? null,
      // 2026-06-14 (ChatGPT P1-3 차용): evaluateBuyRule 은 ctx.insiderFilings / newsPosRatio / newsArticleCount
      //   를 읽음 — 종전 insiderBuys/newsSentiment 는 오필드라 insiderBuy·newsPositive 룰 역심판 미발화.
      insiderFilings: macroCtx.insider?.get(c.ticker)?.buys ?? null,
      newsPosRatio: macroCtx.newsSentimentMap?.get(c.ticker)?.posRatio ?? null,
      newsArticleCount: macroCtx.newsSentimentMap?.get(c.ticker)?.count ?? null,
    };
    const buyHits = [];
    for (const rule of buyRulesForReview) { const r = evaluateBuyRule(rule, buyCtx); if (r) buyHits.push({ id: rule.id, score: rule.score ?? 0, reason: r }); }
    const buyScore = buyHits.reduce((a, h) => a + h.score, 0);
    const sellScore = c.score ?? 0;
    const hits = c.sellHits ?? [];
    const hasHard = hits.some(h => HARD_SELL.has(h.ruleId));
    const targetNearOnly = hits.some(h => TARGET_NEAR.has(h.ruleId)) && !hasHard;
    // 2026-06-19(ChatGPT 지적): held-position action 도 *공유 adjudicate* 로 directional 판정 통일(챗·후보심판과
    //   동일 net 임계 ±5/±12). held 맥락 매핑: hard/회피=전량, 목표근접=net 따라 trail/부분익절, reduce=축소.
    const j = adjudicate(buyScore, sellScore, { hardSell: hasHard, buyVeto: hasHardBuyVeto(buyCtx, { riskOff: macroData?.riskLevel === 'high' || (macroCtx?.vix ?? 0) >= 25 }) });
    let action, size, msg;
    if (hasHard || j.verdict === 'avoid') { action = 'sell'; size = 1.0; msg = `hard-sell/회피 — 전량매도 (심판 ${j.action}, net ${j.net})`; }
    else if (targetNearOnly && j.net >= 5) { action = 'trail'; size = 0.0; msg = `목표가 근접+매수우세(net ${j.net}) — 전량매도 말고 trailing stop`; }
    else if (targetNearOnly && j.net > -5) { action = 'partial_take_profit'; size = 0.33; msg = `목표가 근접+중립(net ${j.net}) — 1/3 부분익절`; }
    else if (targetNearOnly) { action = 'partial_take_profit'; size = 0.5; msg = `목표가 근접+매도우세(net ${j.net}) — 1/2 부분익절`; }
    else if (j.verdict === 'sell') { action = 'sell'; size = 0.5; msg = `매도 우세(net ${j.net}) — 절반 매도`; }
    else if (j.verdict === 'reduce') { action = 'reduce'; size = 0.33; msg = `비중축소(net ${j.net}) — 1/3 축소`; }
    else if (j.verdict === 'buy') { action = 'hold_or_add'; size = 0.0; msg = `매수 우세(net ${j.net}) — 보유/추가`; }
    else { action = 'watch'; size = 0.0; msg = `관망(net ${j.net})`; }
    c.adjudicatedAction = action; c.adjudicatedSize = size; c.buyConflict = msg;
    if (buyHits.length || hasHard || targetNearOnly) {
      sellSideReview.push({ ticker: c.ticker, sellType: c.sellType ?? c.ruleId, sellScore, buyScore, buyHits: buyHits.map(h => h.id), action, size });
      console.log(`  [역심판] ${c.ticker} sell${sellScore}/buy${buyScore} → ${action}${size ? `(${Math.round(size * 100)}%)` : ''}: ${msg}`);
    }
  }
  if (sellSideReview.length) console.log(`  [역심판] 매도 ${sellSideReview.length}건 buy-rule 엔진 재평가 + action ladder 적용`);

  const stockDetailMap = new Map();
  if (stockDetailRaw) {
    const sd = parseJson(stockDetailRaw, 'stockDetail');
    if (Array.isArray(sd?.stockDetails)) {
      for (const d of sd.stockDetails) {
        if (d.ticker) stockDetailMap.set(d.ticker.toUpperCase(), d);
      }
    }
  }
  console.log(`  stockDetail 파싱: ${stockDetailMap.size}개 종목 (${[...stockDetailMap.keys()].join(', ')})`);
  // ── 후처리: catalysts/riskNote 중복 감지 ──────────────────────────────────────
  if (stockDetailMap.size > 1) {
    const riskNotes = new Map(); const catalystSets = new Map();
    for (const [tk, d] of stockDetailMap) {
      if (d.riskNote) { const key = d.riskNote.trim().toLowerCase(); riskNotes.set(key, (riskNotes.get(key) ?? []).concat(tk)); }
      if (Array.isArray(d.catalysts)) { const key = d.catalysts.join('|').toLowerCase(); catalystSets.set(key, (catalystSets.get(key) ?? []).concat(tk)); }
    }
    for (const [note, tks] of riskNotes) if (tks.length > 1) console.warn(`  ⚠️  riskNote 중복 (${tks.join('+')}): "${note.slice(0,50)}"`);
    for (const [cats, tks] of catalystSets) if (tks.length > 1) console.warn(`  ⚠️  catalysts 중복 (${tks.join('+')}): "${cats.slice(0,60)}"`);
  }
  console.log(`  risk=${!!riskData}, companyChanges=${companyChangesData?.companyChanges?.length ?? 0}개, stockDetail=${stockDetailMap.size}개`);

  // ── [4/7] Critique ──────────────────────────────────────────────────────────
  console.log('\n[4/7] Critique — 포트폴리오 자기비판...');
  let refinedPortfolio = portfolioItemsDeduped;
  try {
    const critiqueRaw = await callOllama(buildCritiquePrompt(
      portfolioItemsDeduped,
      macroData?.macroAnalysis ?? '',
      ctx.bbWarnings,
      ctx.assetFg,
    ), modelArg, 3600000, 'critique');
    refinedPortfolio = applyCritique(portfolioItemsDeduped, critiqueRaw);
    // 종목별 critique 결과 상세 로그
    for (const p of refinedPortfolio) {
      const orig = portfolioItemsDeduped.find(o => o.ticker === p.ticker);
      const actionTag = p.action !== orig?.action ? `⚡${orig?.action}→${p.action}` : `=${p.action}`;
      const noteTag = p.critiqueNote ? ` NOTE:"${p.critiqueNote.slice(0, 50)}"` : '';
      console.log(`  [critique] ${p.ticker} ${actionTag}${noteTag}`);
    }
    const actionChanged = refinedPortfolio.filter((p, i) => p.action !== portfolioItemsDeduped[i]?.action).length;
    const flagged = refinedPortfolio.filter(p => p.critiqueNote).length;
    console.log(`  critique 요약: action변경 ${actionChanged}개, WARN/flag ${flagged}개`);
  } catch (e) { console.log(`  critique 실패 (non-fatal): ${e.message}`); }

  // ── [5/7] 병합 ──────────────────────────────────────────────────────────────
  console.log('\n[5/7] 섹션 병합...');
  const mergedPortfolio = refinedPortfolio.map(p => {
    const detail = stockDetailMap.get(p.ticker.toUpperCase());
    if (!detail) return p;
    return {
      ...p,
      catalysts: detail.catalysts?.length ? detail.catalysts : p.catalysts,
      fundamentalBasis: detail.fundamentalBasis || p.fundamentalBasis,
      technicalBasis: detail.technicalBasis || p.technicalBasis,
      riskNote: detail.riskNote || p.riskNote,
    };
  });

  // Log final portfolio before dedup
  console.log(`  [merge] mergedPortfolio: ${mergedPortfolio.length}개 — ${mergedPortfolio.map(p => `${p.ticker}(${p.action})`).join(', ')}`);

  // 2026-05-29 F23: ticker별 fact-check 재호출 — 환각 차단 (큰 prompt 한 번 → 작은 prompt × N)
  // 각 종목 별도 LLM 호출 (작은 prompt) 로 catalysts/fundamentalBasis 검증.
  // 결과 정답 가까운 small-prompt 응답으로 기존 값 교체. cross-ticker swap 차단.
  console.log(`\n  [F23/fact-check] ticker별 fact-check 재호출 시작 (${mergedPortfolio.length}개 병렬)...`);
  try {
    const factCheckResults = await Promise.all(mergedPortfolio.map(async p => {
      const lp = livePrices.get(p.ticker)?.price;
      const sigDigest = signalDigest.get(p.ticker);
      const isKR = p.ticker?.endsWith('.KS') || p.ticker?.endsWith('.KQ');
      const ccy = isKR ? '₩' : '$';
      const factPrompt = [
        `Generate ONLY catalysts (2 short items in ${TARGET_LANG}) and fundamentalBasis (1 short line) for ticker ${p.ticker}.`,
        '',
        `Ticker: ${p.ticker}${p.name && p.name !== p.ticker ? ' (' + p.name + ')' : ''}`,
        `Live price: ${ccy}${lp ?? 'N/A'}`,
        `Sector: ${p.sector ?? 'N/A'}`,
        sigDigest?.insider ? `Insider signals: 매수 ${sigDigest.insider.buys ?? 0}건 / 매도 ${sigDigest.insider.sells ?? 0}건` : '',  // 2026-06-14 (ChatGPT): {buys,sells} 객체 → "[object Object]" 환각 입력 fix
        sigDigest?.squeeze ? `Squeeze score: ${sigDigest.squeeze}` : '',
        sigDigest?.fin?.yoy ? `Last quarter: revenue YoY ${sigDigest.fin.yoy}, opMargin ${sigDigest.fin.margin ?? 'N/A'}%, ROE ${sigDigest.fin.roe ?? 'N/A'}%, PE ${sigDigest.fin.pe ?? 'N/A'}` : '',
        '',
        '⚠️ RULES:',
        '- Catalysts MUST be specific to this ticker — NOT generic sector talk.',
        '- Each catalyst ≤ 60 chars. Cite actual signal (insider count / squeeze score / revenue % YoY).',
        '- fundamentalBasis ≤ 80 chars — Revenue/margin/ROE/PE values from above signals ONLY. PE 가 신호에 없으면 인용 금지(환각 방지).',
        '- NO speculation about future quarters. NO cross-ticker bleed (other ticker numbers).',
        `- ALL text in ${TARGET_LANG}. NO English fallback.`,
        '',
        'Pure JSON only:',
        '{"catalysts":["item1","item2"],"fundamentalBasis":"text"}',
      ].filter(Boolean).join('\n');
      try {
        // 검증 호출 — 사장님 10/15 "agy 검증에는 gemini4 argon medium"(lib/agy-models PREFERRED_VERIFY).
        const resp = await callOllama(factPrompt, modelArg, 240000, `fact-check:${p.ticker}`, null, { chain: verifyChain() });
        const m = resp?.match(/\{[\s\S]*\}/);
        if (!m) return null;
        const parsed = JSON.parse(m[0]);
        if (Array.isArray(parsed.catalysts) && parsed.catalysts.length >= 1 && typeof parsed.fundamentalBasis === 'string') {
          return { ticker: p.ticker, catalysts: parsed.catalysts.slice(0, 3), fundamentalBasis: parsed.fundamentalBasis.slice(0, 120) };
        }
        return null;
      } catch { return null; }
    }));
    let replaced = 0;
    for (let i = 0; i < mergedPortfolio.length; i++) {
      const fc = factCheckResults[i];
      if (!fc) continue;
      // 기존 catalysts/fundamentalBasis 와 다르면 fact-check 값으로 교체
      const oldCat = JSON.stringify(mergedPortfolio[i].catalysts ?? []);
      const newCat = JSON.stringify(fc.catalysts);
      if (oldCat !== newCat) {
        mergedPortfolio[i].catalysts = fc.catalysts;
        replaced++;
      }
      if (mergedPortfolio[i].fundamentalBasis !== fc.fundamentalBasis) {
        mergedPortfolio[i].fundamentalBasis = fc.fundamentalBasis;
      }
    }
    console.log(`  [F23/fact-check] ${replaced}/${mergedPortfolio.length} 종목 catalysts/fundamentalBasis 재생성 적용`);
  } catch (e) {
    console.warn('  [F23/fact-check] 실패 (기존 값 유지):', e.message);
  }

  // 2026-06-06: fundamentalBasis 결정론적 렌더 (ChatGPT 조언 — "숫자는 코드가, LLM은 문장만").
  //   sig.fin(실 재무) 있으면 LLM 출력 대신 코드가 직접 렌더 → 매출/마진/ROE/PE 환각 구조적 차단
  //   (GOOGL "35%" 같은 단일 환각도 막힘). fin 없으면 LLM/strip 값 유지.
  {
    const isKrT = (t) => /\.(KS|KQ)$/.test(t || '');
    const renderFB = (fin, kr) => {
      if (!fin) return null;
      const parts = [];
      if (fin.yoy) parts.push(`매출 ${String(fin.yoy).replace(/^\+?/, '')} YoY`);
      if (fin.margin) parts.push(`영업이익률 ${fin.margin}%`);
      if (fin.roe) parts.push(`ROE ${fin.roe}%`);
      if (fin.pe && !kr) parts.push(`PE ${fin.pe}x`);  // KR 은 DART EPS 부재로 PE 인용 금지
      return parts.length ? `${fin.label ?? '최근 실적'}: ${parts.join(' · ')}` : null;
    };
    let grounded = 0;
    for (const p of mergedPortfolio) {
      const fin = signalDigest.get(p.ticker)?.fin;
      const rendered = renderFB(fin, isKrT(p.ticker));
      if (rendered && rendered !== p.fundamentalBasis) { p.fundamentalBasis = rendered; grounded++; }
    }
    if (grounded) console.log(`  [fundamentalBasis/deterministic] 실재무 기반 렌더 ${grounded}건 (LLM 숫자 환각 차단)`);
  }

  // 2026-06-06: catalysts 결정론적 grounding (ChatGPT D1 — "숫자는 코드가, LLM은 문장만").
  //   숫자 포함 catalyst 는 sig(실 insider/squeeze/fin)에서 코드가 직접 생성. LLM catalyst 는
  //   *숫자 없는 정성적 이벤트*만 보충. → "insider 12.3%" copy-paste·"매출 35%" 환각 원천 차단.
  {
    const hasNum = (s) => /\d+\.?\d*\s*%|\d+\s*배|\$\s*\d|₩\s*\d|\d+\.?\d*x\b|\d+\s*건/.test(String(s || ''));
    // 2026-06-14 (Task28 D7 step3): evidence_claims(993종, SEC XBRL/DART/Form4) 우선 + signalDigest fallback.
    //   숫자 catalyst 는 evidence value_num 으로 코드가 렌더 → LLM 숫자 완전 배제.
    const detCatalysts = (ticker, sig) => {
      const out = [];
      const ev = getEvidenceClaims(ticker) ?? {};
      const finYoy = sig?.fin?.yoy != null ? parseFloat(String(sig.fin.yoy).replace(/[^\d.-]/g, '')) : null;
      const rev = ev.revenueYoYPct?.value_num ?? (Number.isFinite(finYoy) ? finYoy : null);
      if (rev != null && Math.abs(rev) >= 5) out.push(`매출 ${rev >= 0 ? '+' : ''}${rev.toFixed(1)}% YoY ${rev >= 0 ? '성장' : '감소'}`);
      const opm = ev.opMarginPct?.value_num;
      if (opm != null && opm >= 15) out.push(`영업이익률 ${opm.toFixed(0)}%`);
      const ibuy = ev.insiderBuyCount30d?.value_num ?? (sig?.insider?.buys ?? 0);
      if (ibuy >= 2) out.push(`내부자 공개시장 매수 ${ibuy}건`);
      if (typeof sig?.squeeze === 'number' && sig.squeeze >= 60) out.push(`공매도 스퀴즈 점수 ${sig.squeeze}`);
      return out.slice(0, 3);
    };
    let cg = 0;
    for (const p of mergedPortfolio) {
      const det = detCatalysts(p.ticker, signalDigest.get(p.ticker));
      // ChatGPT P0-3: det 없어도 LLM 숫자 catalyst 제거(정성만 유지) — sig-less 종목 숫자 환각 차단.
      const qualitative = (Array.isArray(p.catalysts) ? p.catalysts : []).filter(c => !hasNum(c));
      let merged = [...det, ...qualitative].slice(0, 3);
      if (!merged.length) merged = ['가격·리스크 게이트 통과 기준 편입 (정량 catalyst 미확인)'];
      if (JSON.stringify(merged) !== JSON.stringify(p.catalysts)) { p.catalysts = merged; cg++; }
    }
    if (cg) console.log(`  [catalysts/deterministic] evidence_claims 기반 숫자 catalyst + 정성 LLM 보충, LLM 숫자 제거 ${cg}건`);
  }

  // 2026-06-06: whitelist validator 는 발간 직전 최종 게이트로 이동(아래 writeFileSync 前) — enforceRotation/
  //   pool-fill 이 추가한 종목까지 커버. 여기(중간)서 돌리면 rotation 종목 우회(name-gate/IV 와 동일 패턴).

  let dedupedPortfolio = dedupCrossTickerCatalysts(mergedPortfolio);
  // 2026-05-29: price_at_gen=null (livePrices 못 받은 ticker) 제외 — NE 확정 차단.
  //   원인: 환각 ticker (예: 056100.KS) / 데이터 source 갱신 누락 → 가격 미수신.
  //   entry zone / target / stop 모두 환각 위험. NVDA-class 환각도 validateEntryZones 가 잡지만,
  //   가격 자체가 없으면 calibration 못함.
  {
    const before = dedupedPortfolio.length;
    dedupedPortfolio = dedupedPortfolio.filter(p => {
      const pd = livePrices.get(p.ticker);
      if (pd?.price && Number.isFinite(pd.price) && pd.price > 0) return true;
      console.warn(`  [no-price] ❌ ${p.ticker} reject — livePrices 미수신 (NE 확정 차단)`);
      return false;
    });
    if (before !== dedupedPortfolio.length) console.log(`  [no-price] ${before} → ${dedupedPortfolio.length} (${before - dedupedPortfolio.length} 제거)`);
  }
  let reconciliationLog = null; // 매수↔매도 경합심사 결과 (보고서 JSON + trail 에 보존)
  // 2026-06-05: 매수↔매도 경합심사 게이트 (사용자 "양측 경합심사 기준") — 발간 前 매수 후보를 *매도룰
  //   전체*로 cross-examine. 종목 고유 악화 신호(기본/기술/구루 카테고리)가 임계 score 이상이면
  //   "매도 대상이 매수에 오른 모순"으로 보고 매수 탈락 → 두 엔진 합의. (기아 op margin -3.8%p "사라/팔라").
  //   held-position 룰(가격/회전, ctx.stop/pnl/heldDays 필요)은 fresh buy 에 자연 미발동(포지션관리지 종목불량 아님).
  //   기준(VETO_SCORE=7): 단일 강신호(dead_cross 9·200ma_breach 9·rsi_overbought 7·margin_decline 7)는
  //   solo veto, 약신호(lynch 6·pe_expansion 5)는 누적 ≥7 시 veto. cap 前이라 탈락 슬롯 backfill.
  try {
    // 2026-06-14: 양면 등급제 심판 (사용자 "심판 엔진 논리 빈약"). 일방향 veto(매도score≥7 단일컷) →
    //   ① 매수확신(stage1Score) vs 매도확신을 net 으로 저울질(강한 매수는 soft 매도신호 상쇄)
    //   ② micro 카테고리(옵션 풋편중·부정뉴스) 편입 — 종전 fund/tech/guru 3개만 봐 내부자/수급 사각
    //   ③ 신호크기 가중(RSI 과열도·PE 프리미엄·마진하락폭) ④ 등급제: hard/high→탈락,
    //      mid→감점보류(보유+확신강등+비중축소+경고노트), 약→통과. macro 국면 위험 시 임계 하향(엄격).
    const VETO_CATS = new Set(['fundamental', 'technical', 'guru', 'micro']);
    const vetoRules = (loadSellRules()?.rules ?? []).filter(r => VETO_CATS.has(r.category));
    // hard-sell: 매수확신 무관 즉시 탈락(리스크관리 우선). 나머지 soft 는 매수확신으로 상쇄 가능.
    const HARD_IDS = HARD_SELL_IDS;  // 깔때기 Stage 2 도 같은 목록으로 미리 거른다(lib/funnel-hard-veto)
    const sellSig = await fetchSellSignals(dedupedPortfolio.map(p => p.ticker));
    const buyScoreOf = new Map((buyCandidates ?? []).map(c => [c.ticker, c.stage1Score ?? 0]));
    // 신호크기 가중: 정의 명확한 신호만 magnitude bump(최대 +3). 과추정 방지 위해 보수적.
    const weightedScore = (rule, ex) => {
      let s = rule.score ?? 0;
      const t = rule.condition?.type;
      if (t === 'rsiOverbought' && ex.rsi != null) s += Math.min(3, Math.max(0, (ex.rsi - 75) / 5));
      else if (t === 'peVsSector' && ex.peRatio && ex.sectorPe) s += Math.min(3, Math.max(0, ((ex.peRatio / ex.sectorPe - 1) * 100 - 30) / 20));
      else if (t === 'opMarginDecline' && ex.opMarginDecline != null) s += Math.min(3, Math.max(0, (ex.opMarginDecline - 2) / 2));
      return s;
    };
    // 거시 국면 modifier — 위험 regime 일수록 심판 엄격(임계 하향). earlyWarning 은 이 시점 미산출 →
    //   Wave1 macroData.riskLevel 사용(가용). high → 임계 −1.
    const macroTighten = macroData?.riskLevel === 'high' ? 1 : 0;
    const HIGH = 7 - macroTighten, MID = 4 - macroTighten, VETO_SCORE = HIGH;  // VETO_SCORE: refill 호환 alias
    // 2026-06-16: cross-session whipsaw hysteresis 설정 — 최근 매도한 종목을 재매수하려면 평상시보다 높은
    //   매수확신(stage1Score)을 요구. 못 넘으면 downgrade(비중↓·확신↓·경고노트), 넘으면 진짜 고확신 반전으로
    //   허용하되 whipsawRisk 태그. 이건 hysteresis 이지 hard-block 이 아님 — 정상 반전은 통과시킨다.
    const WHIPSAW_LOOKBACK_HOURS = 72;        // 2026-06-17 36→72 (TER 휩쏘: 06-15 익절→06-16 재매수→06-17 손절. 36h 는 cross-day 반쪽만 커버 → 72h 로 확장, doctrine whipsaw_cooldown 정렬). 이 시간 내 매도된 종목만 hysteresis 대상
    const WHIPSAW_CONVICTION_MARGIN = 10;     // raised bar=base+margin=35. stage1Score 실측범위 24~41 기준 — 35+ 강매수만 full 유지(진짜 반전 통로 확보), 그 미만은 downgrade. (2026-06-16 40→35)
    const WHIPSAW_BASE_CONVICTION = 25;       // 평상시 "적정 매수확신" 기준선 (buyDiscount 기준선과 정합)
    // 2026-06-17: 추격(chase) 하드 가드 설정 — 최근 매수 추천 종목을 현저히 높은 진입가에 재추천하면 veto.
    const CHASE_LOOKBACK_HOURS = 48;   // 이 시간 내 매수 추천 종목 대상
    const CHASE_THRESHOLD = 0.08;      // 직전 진입가 mid 대비 +8% 초과 = 추격 (doctrine margin_of_safety_no_chase)
    let recentlySold = new Map(), recentBuys = new Map();
    try {
      const wdb = new Database(resolve(ROOT, 'data/flowvium.db'), { readonly: true });
      recentlySold = getRecentlySoldTickers(wdb, WHIPSAW_LOOKBACK_HOURS);
      recentBuys = getRecentBuyEntries(wdb, CHASE_LOOKBACK_HOURS);
      wdb.close();
    } catch (e) { console.warn('  ⚠️ whipsaw/chase 메모리 로드 실패:', e.message); }
    const before = dedupedPortfolio.length;
    // 2026-06-16: LLM 경합심사 (BORDERLINE 전용). 순수 수치 게이트가 downgrade 로 분류한 경계 후보(netSoft∈
    //   [MID,HIGH))에 한해 LLM 판정. HARD CAP: hard-veto / netSoft≥HIGH 는 LLM 도달 前 결정론 veto(아래 sync
    //   filter 에서 처리). 호출/파싱 실패 시 기존 numeric downgrade 폴백. env LLM_ADJUDICATION=0 → 순수 수치.
    const LLM_ADJUDICATION = (process.env.LLM_ADJUDICATION ?? '1') !== '0';
    const LLM_ADJ_CAP = 4;                  // latency 바운드 — 보고서당 borderline 0~3건 가정, 최대 4건만 LLM
    const borderlineQueue = [];             // sync filter 가 모은 downgrade-tier 후보 (LLM 판정 대기)
    // 합의 과정 trail (reports/reconciliation/) — veto/감점/통과 + net 점수 보존(연구용).
    const adjudication = { ts: new Date().toISOString(), session, thresholds: { HIGH, MID, macroTighten }, candidates: [], downgraded: [], whipsaw: [], adjudication: [] };
    // borderline downgrade 적용(numeric) — LLM 폴백 시에도 동일 경로 재사용.
    const applyDowngrade = (p, netSoft, hits) => {
      const downConf = p.confidence === 'high' ? 'medium' : 'low';
      const tags = hits.map(h => h.id.replace(/^[a-z]+_/, '')).join('·');
      const caution = `⚠️ 경합심사 감점(매도신호 ${tags}, netSoft ${netSoft}) — 비중 축소·확신 강등`;
      p.confidence = downConf;
      p.allocation = Math.max(3, Math.round((p.allocation ?? 8) * 0.6));
      p.riskNote = p.riskNote ? `${caution}. ${p.riskNote}` : caution;
      p.adjudicationTier = 'downgrade';
      adjudication.downgraded.push({ ticker: p.ticker, netSoft, hits: hits.map(h => h.id) });
    };
    dedupedPortfolio = dedupedPortfolio.filter(p => {
      // 2026-06-17: 추격(chase) 하드 veto — 최근(CHASE_LOOKBACK_HOURS) 매수 추천한 종목을 직전 진입가 mid
      //   대비 +CHASE_THRESHOLD 초과 높은 가격에 재추천하면 즉시 드롭. TER(noon 380-390 → 같은날 afternoon
      //   425-435 = +12% 추격 → 익일 손절) 직접 수정. doctrine no-chase. 눌림목(같거나 낮은 진입)은 통과.
      const prevBuy = recentBuys.get(p.ticker);
      if (prevBuy) {
        const nums = (String(p.entryZone || '').match(/[\d.]+/g) || []).map(Number).filter(n => n > 0);
        const curMid = nums.length >= 2 ? (nums[0] + nums[1]) / 2 : (nums[0] ?? null);
        if (curMid && curMid > prevBuy.mid * (1 + CHASE_THRESHOLD)) {
          const jumpPct = +((curMid / prevBuy.mid - 1) * 100).toFixed(1);
          console.warn(`  [심판/chase] ${p.ticker} veto — 최근 매수 ${prevBuy.entryLow}-${prevBuy.entryHigh}(mid ${prevBuy.mid.toFixed(2)}) 대비 진입가 +${jumpPct}% 추격 (no-chase doctrine, ${CHASE_LOOKBACK_HOURS}h)`);
          adjudication.whipsaw.push({ ticker: p.ticker, action: 'veto-chase', jumpPct, prevMid: +prevBuy.mid.toFixed(2), curMid: +curMid.toFixed(2) });
          return false;
        }
      }
      const sig = sellSig.get(p.ticker) ?? {};
      if (sig.rsi != null) p._realRsi = sig.rsi;  // technicalBasis RSI 라벨 grounding 용 (발간직전 삭제)
      // 2026-06-14 (ChatGPT D0-7/D1 차용): 게이트 exCtx 를 sell 후보와 동일한 rich macroCtx 로 정합.
      //   기존엔 buyMacroCtx 의 옵션/뉴스만 봐 micro_insider_selling(hard)·micro_13f_distribution·계약해지·
      //   sector/region stance 가 게이트에서 silent 미발화. macroCtx 는 insider{buys,sells}/inst13f/
      //   contractMap/sector·regionStanceMap 보유 → 내부자매도가 실제 hard-veto 로 작동.
      const news = macroCtx.newsSentimentMap?.get(p.ticker);
      const ins = macroCtx.insider?.get(p.ticker);
      const i13f = macroCtx.inst13f?.get(p.ticker);
      const isKRt = /\.(KS|KQ)$/.test(p.ticker);
      const sectorKey = String(p.sector ?? '').toLowerCase();
      const exCtx = {
        price: livePrices.get(p.ticker)?.price ?? null, market: isKRt ? 'kr' : 'us', sector: p.sector ?? null,
        rsi: sig.rsi, sma50: sig.sma50, sma200: sig.sma200, volPct: sig.volPct,
        high52w: livePrices.get(p.ticker)?.high52w ?? null, low52w: livePrices.get(p.ticker)?.low52w ?? null,
        opMarginDecline: sig.opMarginDecline, peRatio: sig.peRatio, peg: sig.peg, revenueYoY: sig.revenueYoY,
        sectorPe: macroCtx.sectorPeMap?.get(sectorKey) ?? sectorPeMap.get(sectorKey) ?? null,
        macroRiskLevel: macroData?.riskLevel ?? null, vix: macroCtx.vix, fgScore: macroCtx.fgScore,
        optionsCallPrem: macroCtx.uoaMap?.get(p.ticker)?.callPrem ?? 0, optionsPutPrem: macroCtx.uoaMap?.get(p.ticker)?.putPrem ?? 0,
        newsNegRatio: news?.negRatio ?? null, newsArticleCount: news?.count ?? 0,
        insiderSells: ins?.sells ?? null, insiderBuys: ins?.buys ?? null,
        insiderSellToBuyRatio: ins ? (ins.sells / Math.max(ins.buys, 1)) : null,
        instReducers: i13f?.reducers ?? null, instAdders: i13f?.adders ?? null, instNetShares: i13f?.netShares ?? null,
        contractLoss: macroCtx.contractMap?.get(p.ticker)?.type === 'contract_loss' ? macroCtx.contractMap.get(p.ticker) : null,
        sectorStance: macroCtx.sectorStanceMap?.get(sectorKey) ?? null,
        regionStance: macroCtx.regionStanceMap?.get(isKRt ? 'kr' : 'us') ?? null,
      };
      const hits = [];
      for (const rule of vetoRules) {
        const reason = evaluateSellRule(rule, exCtx);
        if (reason) hits.push({ id: rule.id, category: rule.category, score: +weightedScore(rule, exCtx).toFixed(1), hard: HARD_IDS.has(rule.id), reason });
      }
      // 2026-06-23: 매수 hard veto(칼받기/과열) — LLM 이 funnel 밖에서 독립 픽한 종목까지 최종 차단(C2 완결).
      //   앵커(과매도/52주저점/극공포) 있는 분할매수는 면제. 셀룰 점수와 무관한 매수쪽 규율.
      // 2026-06-23 (시황 원칙 적용): regime risk-off 면 매수 veto 강화(임계↑) — top-down→bottom-up.
      const _regimeRiskOff = macroData?.riskLevel === 'high' || (macroCtx?.vix ?? 0) >= 25;
      const pBuyVeto = hasHardBuyVeto(exCtx, { riskOff: _regimeRiskOff });
      if (pBuyVeto) { console.warn(`  [심판/매수veto] ${p.ticker} 탈락: ${pBuyVeto.slice(0, 60)}`); return false; }
      // 2026-09-26: 종목 성적 veto 도 최종 단계에 — LLM 이 funnel 밖에서 고른 종목도 막는다(두 경로 모두).
      const pTrack = trackRecordVeto(buyTrackMap().get(p.ticker));
      if (pTrack) { console.warn(`  [심판/매수veto] ${p.ticker} 탈락: ${pTrack.slice(0, 60)}`); return false; }
      const buyConviction = buyScoreOf.get(p.ticker) ?? 20;
      const buyDiscount = Math.max(0, Math.min(4, (buyConviction - 25) / 5));        // 강한 매수일수록 soft 매도 상쇄
      const hardHit = hits.find(h => h.hard);
      const softHits = hits.filter(h => !h.hard);
      const softScore = softHits.reduce((s, h) => s + h.score, 0);
      // 2026-08-20: 거부/감점 판정은 종목 단위 신호로만 한다. 시장 단위 신호(지역 스탠스·거시·VIX)는
      //   종전에 같은 합계에 섞여 들어가 단독으로 임계값을 넘겼고, 그러면 한 지역/전 우주가 통째로
      //   매수 금지된다(실측: KR 후보 9개 전원이 micro_region_bearish 7점만으로 탈락, VETO=7).
      //   레짐 문헌의 원칙대로 시장 신호는 '고를지'가 아니라 '얼마나 실을지'로 옮긴다 → regimeFactor.
      const scoped = partitionSignalScope(softHits);
      const softSecurity = scoped.securityScore;
      const netSoft = +(softSecurity - buyDiscount).toFixed(1);
      const regimeFactor = regimeExposureFactor(scoped.marketScore);
      const tier = hardHit ? 'veto' : netSoft >= HIGH ? 'veto' : netSoft >= MID ? 'downgrade' : 'pass';
      if (scoped.marketScore > 0) {
        // 2026-08-20: 여기서 p.allocation 을 직접 줄이면 applyLocalHarness(8688행)의 100 재정규화가
        //   그대로 되돌려 no-op 이 된다(실제로 그렇게 넣었다가 순서를 확인하고 고쳤다).
        //   배수만 기록하고, 정규화 단계가 '레짐 현금'으로 반영한다.
        p._regimeFactor = regimeFactor;
        p.riskNote = `${p.riskNote ?? ''} · 시장국면 감안 비중 ${Math.round(regimeFactor * 100)}%로 축소(${scoped.market.map(h => h.id).join(',')})`.trim();
      }
      adjudication.candidates.push({
        ticker: p.ticker, sector: p.sector ?? null, buyConviction, buyDiscount: +buyDiscount.toFixed(1),
        softScore: +softScore.toFixed(1), softSecurity: +softSecurity.toFixed(1), marketScore: scoped.marketScore,
        regimeFactor: +regimeFactor.toFixed(2), netSoft, hardHit: hardHit?.id ?? null, tier,
        signals: { rsi: sig.rsi, sma50: sig.sma50, sma200: sig.sma200, opMarginDecline: sig.opMarginDecline, peRatio: sig.peRatio, peg: sig.peg, revenueYoY: sig.revenueYoY, price: exCtx.price, putPrem: exCtx.optionsPutPrem, newsNegRatio: exCtx.newsNegRatio },
        hits,
      });
      if (tier === 'veto') {
        console.warn(`  [심판] ${p.ticker} 탈락 (${hardHit ? `hard:${hardHit.id}` : `netSoft ${netSoft}≥${HIGH} 매수확신${buyConviction}`}): ${hits.map(h => h.id).join(',')}`);
        return false;
      }
      // 2026-06-16: cross-session whipsaw hysteresis — hard/HIGH veto 를 통과한 매수 생존자에 한해,
      //   "최근(WHIPSAW_LOOKBACK_HOURS) 매도한 종목"이면 평상시보다 높은 매수확신을 요구. 못 넘으면 downgrade
      //   (비중↓·확신↓·경고노트), 넘으면 진짜 고확신 반전으로 유지하되 whipsawRisk 태그. hard-veto 는 위에서
      //   이미 처리됐으므로 손대지 않음(hard sell 우선). 정상 반전 차단이 아닌 hysteresis.
      const sold = recentlySold.get(p.ticker);
      if (sold) {
        const raisedBar = WHIPSAW_BASE_CONVICTION + WHIPSAW_CONVICTION_MARGIN;
        if (buyConviction < raisedBar) {
          const downConf = p.confidence === 'high' ? 'medium' : 'low';
          const caution = `최근 매도 종목(${sold.sessionsAgo}세션 전) — whipsaw 경계, 확신 부족 시 관망 (매수확신${buyConviction}<${raisedBar})`;
          p.confidence = downConf;
          p.allocation = Math.max(3, Math.round((p.allocation ?? 8) * 0.6));
          p.riskNote = p.riskNote ? `⚠️ ${caution}. ${p.riskNote}` : `⚠️ ${caution}`;
          p.adjudicationTier = p.adjudicationTier ?? 'whipsaw-downgrade';
          p.whipsawRisk = true;
          adjudication.whipsaw.push({ ticker: p.ticker, sessionsAgo: sold.sessionsAgo, buyConviction, raisedBar, action: 'downgraded' });
          console.warn(`  [심판/whipsaw] ${p.ticker} 최근매도(${sold.sessionsAgo}세션전) 재매수 감점 (확신${buyConviction}<${raisedBar} → 비중↓·확신→${downConf})`);
        } else {
          p.whipsawRisk = true;
          const note = `최근 매도 종목(${sold.sessionsAgo}세션 전) 고확신 반전 — whipsaw 경계 (매수확신${buyConviction}≥${raisedBar})`;
          p.riskNote = p.riskNote ? `⚠️ ${note}. ${p.riskNote}` : `⚠️ ${note}`;
          adjudication.whipsaw.push({ ticker: p.ticker, sessionsAgo: sold.sessionsAgo, buyConviction, raisedBar, action: 'kept-high-conviction' });
          console.log(`  [심판/whipsaw] ${p.ticker} 최근매도(${sold.sessionsAgo}세션전)지만 고확신(${buyConviction}≥${raisedBar}) 반전 유지 (whipsawRisk 태그)`);
        }
      }
      if (tier === 'downgrade') {
        // BORDERLINE: LLM 판정 활성 + cap 여유 시 큐에 보류(아래 async 단계에서 keep/downgrade/veto 결정).
        //   hard-veto / netSoft≥HIGH 는 위에서 이미 return false 됐으므로 여기 도달 불가 → LLM 권한 경계대 한정.
        if (LLM_ADJUDICATION && borderlineQueue.length < LLM_ADJ_CAP) {
          borderlineQueue.push({ p, netSoft, hits, buyConviction, buyDiscount });
          return true;   // 일단 보존 — async 판정 후 veto 시 제거. mutation 은 판정 후 적용.
        }
        // LLM 비활성/캡초과 → 기존 numeric downgrade 즉시 적용.
        applyDowngrade(p, netSoft, hits);
        console.log(`  [심판] ${p.ticker} 감점보류 (netSoft ${netSoft}∈[${MID},${HIGH}) 매수확신${buyConviction} → 비중↓·확신→${p.confidence}): ${hits.map(h => h.id).join(',')}`);
        return true;
      }
      if (hits.length) console.log(`  [심판] ${p.ticker} 통과 (netSoft ${netSoft}<${MID} 매수확신${buyConviction} 우위): ${hits.map(h => h.id).join(',')}`);
      return true;
    });
    // 2026-06-16: BORDERLINE LLM 판정 단계 (sync filter 이후). 큐의 경계 후보를 LLM 으로 판정해
    //   keep(감점 면제·full 유지) / downgrade(기존 numeric) / veto(드롭). HARD CAP: 이 큐엔 hard-veto·
    //   netSoft≥HIGH 가 들어올 수 없음(위 filter 가 이미 결정론 veto). 호출/파싱 실패 시 numeric downgrade 폴백.
    if (borderlineQueue.length > 0) {
      const vetoTickers = new Set();
      const verdicts = await Promise.all(borderlineQueue.map(async (q) => {
        try {
          const raw = await callOllama(buildAdjudicationPrompt({ ...q.p, ...q, ticker: q.p.ticker, sector: q.p.sector, MID, HIGH }), modelArg, 480000, `adjudicate:${q.p.ticker}`);
          const parsed = parseJson(raw, `adjudicate-${q.p.ticker}`);
          const act = String(parsed?.action ?? '').toLowerCase();
          if (!['keep', 'downgrade', 'veto'].includes(act)) return { q, action: null, reason: 'parse/unbounded — numeric 폴백' };
          return { q, action: act, reason: String(parsed?.reason ?? '').slice(0, 120) };
        } catch (e) {
          return { q, action: null, reason: `call 실패(${String(e.message).slice(0, 60)}) — numeric 폴백` };
        }
      }));
      for (const v of verdicts) {
        const { p, netSoft, hits } = v.q;
        if (v.action === 'keep') {
          p.adjudicationTier = 'llm-keep';
          adjudication.adjudication.push({ ticker: p.ticker, llmAction: 'keep', reason: v.reason });
          console.log(`  [심판/LLM] ${p.ticker} KEEP (매수 thesis 우위, netSoft ${netSoft}): ${v.reason}`);
        } else if (v.action === 'veto') {
          vetoTickers.add(p.ticker);
          adjudication.adjudication.push({ ticker: p.ticker, llmAction: 'veto', reason: v.reason });
          console.warn(`  [심판/LLM] ${p.ticker} VETO (drop, netSoft ${netSoft}): ${v.reason}`);
        } else {
          // 'downgrade' OR 폴백(action=null) → 기존 numeric downgrade.
          applyDowngrade(p, netSoft, hits);
          adjudication.adjudication.push({ ticker: p.ticker, llmAction: v.action ?? 'downgrade-fallback', reason: v.reason });
          console.log(`  [심판/LLM] ${p.ticker} DOWNGRADE (netSoft ${netSoft} → 비중↓·확신→${p.confidence}): ${v.reason}`);
        }
      }
      if (vetoTickers.size) dedupedPortfolio = dedupedPortfolio.filter(p => !vetoTickers.has(p.ticker));
    }
    adjudication.sellSide = sellSideReview;  // 양방향: 매도 후보의 매수신호 상충 기록
    adjudication.summary = { evaluated: before, passed: dedupedPortfolio.length, vetoed: before - dedupedPortfolio.length, downgraded: adjudication.downgraded.length, sellConflicts: sellSideReview.length, whipsaw: adjudication.whipsaw.length, whipsawDowngraded: adjudication.whipsaw.filter(w => w.action === 'downgraded').length };
    if (before !== dedupedPortfolio.length || adjudication.downgraded.length) console.log(`  [심판] 매수 ${before}→${dedupedPortfolio.length} (탈락 ${before - dedupedPortfolio.length}, 감점보류 ${adjudication.downgraded.length})`);

    // 2026-06-12: 탈락 시장 재충원 (사용자 "kr종목이 없네 의도적인가?" — 17:33 발간 실측: 탈락 6종
    //   전원 KR(RSI 과열) → KR 0 발간). 탈락 자체는 정당하나 차순위 재심 없이 시장 전체가 침묵 소실되는
    //   건 구조 공백(종전 6218 주석의 "backfill"은 미구현이었음). 룰 점수 차순위 buyCandidates 를
    //   같은 veto 게이트로 재심해 시장별 최소 2석 충원. 전원 저촉 시 명시 노트(침묵 금지).
    const MIN_PER_MARKET = 2;
    const isKRt = (t) => /\.(KS|KQ)$/.test(t ?? '');
    // 2026-10-06 사장님 "수익률 제일 높이는 방향으로": 보충 편입을 시장별 실적으로 연다(lib/refill-gate).
    //   실측 KR 보충 76건 평균 −1.87%·손절 58%(KR 정규 +0.90%, t=−3.6) · US 보충은 정규와 같음. 실적이 회복되면 저절로 열린다.
    let _refillStats = null;
    try {
      const { refillStats } = await import('./lib/refill-gate.mjs');
      _refillStats = refillStats(openDb().prepare(`SELECT r.ticker, substr(r.generated_at,1,10) day, r.rationale, o.pnl_pct
        FROM recommendations r JOIN recommendation_outcomes o ON o.recommendation_id = r.id
        WHERE o.outcome IN ('hit_target','sold','stop_loss')`).all());
    } catch (e) { console.warn('  [경합심사/재충원] 보충 실적을 못 읽었다 — 종전대로 보충:', e?.message); }
    const { refillAllowed } = await import('./lib/refill-gate.mjs');
    for (const mkt of ['kr', 'us']) {
      const want = mkt === 'kr';
      const inMkt = dedupedPortfolio.filter(p => isKRt(p.ticker) === want).length;
      // 2026-07-03 (afternoon US 0 사건): 종전 hadCands 는 *심판에 올라온 후보* 기준 — LLM 이 US 를 통째로
      //   누락하면(top30 에 US 21개 있어도) 심판 후보에 US 가 없어 재충원이 조용히 skip(공석 노트도 없이).
      //   시장 공백 판단은 buyCandidates *풀* 기준으로 — 시장 전체 누락이야말로 재충원이 필요한 케이스.
      const hadCands = adjudication.candidates.some(c => isKRt(c.ticker) === want)
        || (buyCandidates ?? []).some(c => isKRt(c.ticker) === want);
      if (inMkt >= MIN_PER_MARKET) continue;
      if (!hadCands) { console.log(`  [경합심사/재충원] ${mkt} 후보 풀 자체 공백 — skip`); continue; }
      const gate = refillAllowed(mkt, _refillStats);
      if (!gate.ok) { console.log(`  [경합심사/재충원] ${gate.reason}`); (adjudication.refillBlocked ??= []).push({ market: mkt, reason: gate.reason }); continue; }
      const have = new Set(dedupedPortfolio.map(p => p.ticker));
      const tried = new Set(adjudication.candidates.map(c => c.ticker));
      // 2026-09-15: 티커 문자열만 보면 **같은 회사의 다른 종류주**가 들어온다.
      //   실측 — GOOGL 25% 가 이미 있는데 GOOG 18% 가 재충원으로 들어가 한 회사에 43% 가 됐다
      //   (게다가 화면에는 "AI/클라우드" 와 "반도체" 라는 다른 종목으로 보였다).
      const heldTickers = dedupedPortfolio.map(p => p.ticker);
      const pool = (buyCandidates ?? []).filter(c => isKRt(c.ticker) === want && !have.has(c.ticker) && !tried.has(c.ticker) && !alreadyHeld(c.ticker, heldTickers) && livePrices.get(c.ticker)?.price).slice(0, 8);
      if (!pool.length) continue;
      const refillSig = await fetchSellSignals(pool.map(c => c.ticker));
      let added = 0;
      for (const cand of pool) {
        if (inMkt + added >= MIN_PER_MARKET) break;
        const sig = refillSig.get(cand.ticker) ?? {};
        // 2026-06-14 (Task24): 공용 ctx — refill 도 insider/13f/contract/news micro 평가(종전 우회 봉합).
        const { hits: rawHits, total, securityScore, marketScore } = evaluateTickerSellSignals(cand.ticker, { price: livePrices.get(cand.ticker)?.price ?? null, sector: cand.sector, sig, macroCtx, vetoRules });
        const hits = rawHits.map((h) => ({ id: h.id, category: h.category, score: h.score, reason: h.reason }));
        // 2026-08-20: 재충원은 '시장 전체가 비는 것'을 막으려고 만든 장치인데, 시장 단위 신호를 종목 점수에
        //   섞어 재던 탓에 정작 그 시장이 나쁠 때 구조적으로 실패했다(전원 탈락 → 공석). 종목 점수로만 판정한다.
        const refillVeto = securityScore >= VETO_SCORE;
        adjudication.candidates.push({ ticker: cand.ticker, sector: cand.sector ?? null, sellScore: total, securityScore, marketScore, verdict: refillVeto ? 'refill-veto' : 'refill-pass', hits, refill: true });
        if (refillVeto) { console.log(`  [경합심사/재충원] ${cand.ticker} 재심 탈락 (종목 score ${securityScore}≥${VETO_SCORE}, 시장 ${marketScore} 별도)`); continue; }
        const actual = livePrices.get(cand.ticker).price;
        const fmt = (n) => want ? `₩${Math.round(n).toLocaleString()}` : `$${n.toFixed(2)}`;
        dedupedPortfolio.push({
          ticker: cand.ticker, name: cand.ticker,
          sector: CANDIDATE_META[cand.ticker]?.sector ?? cand.sector ?? 'Unknown',
          market: want ? 'korea' : 'us',
          rationale: `룰 점수 상위 차순위 재충원 — 상위 후보들이 과열/매도신호로 탈락한 자리, 매도룰 재심 통과(score ${total}<${VETO_SCORE})`,
          allocation: 8,
          entryZone: `${fmt(actual * 0.98)}-${fmt(actual * 1.01)}`,
          entryRationale: '시장가 -2%~+1% 진입 (재충원 신규)',
          stopLoss: fmt(actual * 0.93),
          target: fmt(actual * 1.10),
          targetBull: fmt(actual * 1.20),
          targetRationale: '시장가 +10% 보수적 target',
          confidence: 'medium',
          action: 'buy',
          catalysts: [`룰 기반 점수 ${cand.stage1Score ?? '?'}점 차순위 후보`, `시장가 ${fmt(actual)} 신규 편입 (추가 검증 후 진입 권장)`],
          fundamentalBasis: '재충원 신규 — 펀더멘털 상세는 종목 페이지 참조',
          technicalBasis: `진입 ${fmt(actual)} · 손절 -7% · 1차 목표 +10%`,
          riskNote: '상위 후보 과열 탈락 후 차순위 편입 — 추가 검증 후 진입 권장',
        });
        added++;
        console.log(`  [경합심사/재충원] ${cand.ticker} 편입 (${mkt} ${inMkt}+${added}석, 재심 score ${total})`);
      }
      if (inMkt + added === 0) {
        adjudication.summary[`${mkt}Note`] = `${mkt.toUpperCase()} 전 후보가 매도룰 저촉(과열 등) — 이번 세션 ${mkt.toUpperCase()} 매수 추천 의도적 공석`;
        console.log(`  [경합심사/재충원] ${mkt} 후보 전원 재심 탈락 — 명시적 공석 처리`);
      }
    }
    // trail 영속화 (연구용)
    try {
      const reconDir = resolve(REPORTS_DIR, 'reconciliation');
      if (!existsSync(reconDir)) mkdirSync(reconDir, { recursive: true });
      const tsSafe = adjudication.ts.replace(/[:.]/g, '-');
      writeFileSync(resolve(reconDir, `reconcile-${tsSafe}.json`), JSON.stringify(adjudication, null, 2));
      console.log(`  [경합심사] trail 저장 → reports/reconciliation/reconcile-${tsSafe}.json (${adjudication.candidates.length} 후보)`);
    } catch (e) { console.warn(`  [경합심사] trail 저장 실패: ${e.message}`); }
    // 보고서 JSON 에도 요약 첨부(연구·UI 노출용)
    reconciliationLog = adjudication;
  } catch (e) { console.warn(`  [경합심사] skip: ${e.message}`); }

  // 2026-06-23 (사용자: "포트폴리오는 지역무관으로"): 종전 US6+KR6 별도 cap → *지역 무관* 총 12 cap.
  //   확신순(stage1Score 정렬 유지) slice — 지역 비율 강제 없음(US 0~12, KR 0~12 자유). 약한 종목 padding 안 함.
  {
    const before = dedupedPortfolio.length;
    if (before > 12) {
      dedupedPortfolio = dedupedPortfolio.slice(0, 12);
      const us = dedupedPortfolio.filter(p => !/\.(KS|KQ)$/.test(p.ticker || '')).length;
      console.log(`  [total-cap] portfolio ${before}→12 (지역무관 확신순 cap, 결과 US ${us} + KR ${12 - us})`);
    }
  }
  // 2026-06-05: 최종 권위 name 게이트 (모든 진입 경로 커버) — applyLocalHarness 6f 는 LLM r.portfolio 에만
  //   적용돼, 룰 기반 buy-candidate 펀넬로 들어온 종목(name=ticker)이 우회했음(DOC="DOC" 사건, 정답
  //   "Healthpeak Properties, Inc."가 company-names.json 에 있었는데도 미적용). 발간 직전 전수 재보정.
  {
    const nameFixes = [];
    for (const p of dedupedPortfolio) {
      const tk = p.ticker?.toUpperCase();
      if (!tk) continue;
      const auth = US_NAME_LOOKUP[tk] ?? KR_NAMES_HARNESS[tk];                       // 권위 맵 우선
      const expected = auth ?? (((!p.name || p.name === p.ticker) && CANDIDATE_META[tk]?.name) || null); // 없으면 meta(name=ticker 일 때만)
      if (expected && p.name !== expected) { nameFixes.push(`${p.ticker}:"${p.name}"→"${expected}"`); p.name = expected; }
    }
    if (nameFixes.length) console.log(`  [name-gate] 권위 회사명 재보정 ${nameFixes.length}: ${nameFixes.slice(0, 8).join(', ')}`);
  }
  // 2026-06-05: PE prose 중복(=copy-paste 환각) strip — verify-report [6] 와 동일 기준. 동일 PE 값이
  //   서로 다른 2+종목 fundamentalBasis 에 박히면 환각 확정 → 실제 PE 모르므로 제거(strip-when-uncertain).
  {
    const peRe = /PE\s*([\d.]+)x?/i;
    const counts = {};
    for (const p of dedupedPortfolio) { const m = (p.fundamentalBasis || '').match(peRe); if (m) counts[m[1]] = (counts[m[1]] || 0) + 1; }
    const dup = new Set(Object.entries(counts).filter(([, c]) => c >= 2).map(([v]) => v));
    if (dup.size) {
      let stripped = 0;
      for (const p of dedupedPortfolio) {
        const m = (p.fundamentalBasis || '').match(peRe);
        if (m && dup.has(m[1])) { p.fundamentalBasis = p.fundamentalBasis.replace(/[,，·]?\s*PE\s*[\d.]+x?/i, '').replace(/\s{2,}/g, ' ').trim(); stripped++; }
      }
      if (stripped) console.log(`  [pe-prose] 중복 PE(환각) strip ${stripped}건: 값 ${[...dup].join(',')}`);
    }
  }
  // 2026-06-06: 발간 前 copy-paste 환각 strip (사용자 "하네스가 왜 못 잡나"). verify-report [6b] 는
  //   POST-발간 감지였음 → PRE-발간 strip 으로 이동. 소수%(정수%는 우연중복 흔함)가 2+종목 공유 시
  //   fundamentalBasis+catalysts 에서 해당 clause 제거(strip-when-uncertain). 인사이더 12.3% 4종목 등.
  {
    const pctRe = /(\d+\.\d+)%/g;
    const counts = {};
    for (const p of dedupedPortfolio) {
      const text = (p.fundamentalBasis || '') + ' ' + (Array.isArray(p.catalysts) ? p.catalysts.join(' ') : '');
      for (const v of new Set([...text.matchAll(pctRe)].map(m => m[1]))) if (parseFloat(v) >= 1) counts[v] = (counts[v] || 0) + 1;
    }
    const dup = new Set(Object.entries(counts).filter(([, c]) => c >= 2).map(([v]) => v));
    if (dup.size) {
      let stripped = 0;
      const stripDup = (text) => {
        let t = text;
        for (const v of dup) t = t.replace(new RegExp(`[^,，·|/]*${v.replace('.', '\\.')}%[^,，·|/]*`, 'g'), '');
        return t.replace(/\s*[,，·|]\s*[,，·|]\s*/g, ', ').replace(/^[\s,，·|]+|[\s,，·|]+$/g, '').replace(/\s{2,}/g, ' ');
      };
      for (const p of dedupedPortfolio) {
        const sig = (p.fundamentalBasis || '') + '|' + (Array.isArray(p.catalysts) ? p.catalysts.join('|') : '');
        if (p.fundamentalBasis) p.fundamentalBasis = stripDup(p.fundamentalBasis);
        if (Array.isArray(p.catalysts)) p.catalysts = p.catalysts.map(stripDup).filter(c => c && c.length > 4);
        if (((p.fundamentalBasis || '') + '|' + (Array.isArray(p.catalysts) ? p.catalysts.join('|') : '')) !== sig) stripped++;
      }
      if (stripped) console.log(`  [dup-pct] 종목간 중복 %수치(환각) strip ${stripped}종목: 값 ${[...dup].join(',')}`);
    }
  }
  // 2026-06-06: 매출 YoY grounding (사용자 GOOGL 35% vs 실제 21.8% 사건). "매출/revenue N%" 가
  //   signalDigest 실 fin.yoy 와 >7%p 이탈 시 실값으로 교정(권위 grounding). "수익"(이익/매출 모호)·
  //   "마진" 은 제외해 오교정 방지. fin.yoy 있는 종목만.
  {
    let grounded = 0;
    for (const p of dedupedPortfolio) {
      const real = parseFloat(signalDigest.get(p.ticker)?.fin?.yoy ?? '');
      if (!Number.isFinite(real) || !p.fundamentalBasis) continue;
      // 2026-06-06 fix: 분리자 그룹 [^%]{0,4} 가 greedy 라 숫자 앞부분(" 16.")까지 삼켜 group3 가
      //   "6" 만 매칭→parseFloat 6 이 real 16.6 과 >7 이탈→오교정 prepend "16.16.6%". 분리자에서
      //   숫자·부호 제외([^%\d]) 해 숫자 침범 차단.
      p.fundamentalBasis = p.fundamentalBasis.replace(/(매출|revenue)([^%\d]{0,4})([+-]?\d+\.?\d*)%/gi, (m, lbl, mid, num) => {
        if (Math.abs(parseFloat(num) - real) > 7) { grounded++; return `${lbl}${mid}${real}%`; }
        return m;
      });
    }
    if (grounded) console.log(`  [rev-ground] 매출 YoY 실값 교정 ${grounded}건 (signalDigest fin.yoy 기준)`);
  }
  // 2026-06-06: technicalBasis RSI 라벨 grounding (사용자 "각기업 내용 틀린거 없어" + "숫자는 코드가").
  //   LLM 이 technicalBasis 에 "RSI: Overbought" 를 RSI 실값(59/48=중립) 무시하고 환각(매 보고서 4종목
  //   동일 copy-paste). verify probe[7]은 "RSI N+과매수" 모순만 잡고 숫자없는 "Overbought" 는 통과.
  //   실 RSI(p._realRsi=계산값, 없으면 텍스트 "RSI N" 파싱)로 라벨 결정론적 교정: ≥70 과매수, ≤30 과매도, else 중립.
  {
    let tbg = 0;
    for (const p of dedupedPortfolio) {
      if (typeof p.technicalBasis !== 'string' || !/overbought|oversold|과매수|과매도/i.test(p.technicalBasis)) continue;
      let rsi = (typeof p._realRsi === 'number') ? p._realRsi : null;
      if (rsi == null) { const m = `${p.technicalBasis} ${p.entryRationale || ''} ${p.rationale || ''}`.match(/RSI[:\s]*([0-9]{1,3})/i); if (m) rsi = +m[1]; }
      const en = rsi == null ? 'Neutral' : rsi >= 70 ? 'Overbought' : rsi <= 30 ? 'Oversold' : 'Neutral';
      const ko = en === 'Overbought' ? '과매수' : en === 'Oversold' ? '과매도' : '중립';
      const before = p.technicalBasis;
      p.technicalBasis = p.technicalBasis.replace(/Overbought|Oversold/gi, en).replace(/과매수|과매도/g, ko);
      if (p.technicalBasis !== before) tbg++;
    }
    for (const p of dedupedPortfolio) delete p._realRsi;
    if (tbg) console.log(`  [tech-ground] technicalBasis RSI 라벨 실값 교정 ${tbg}건 (≥70 과매수/≤30 과매도/else 중립)`);
  }
  // 2026-06-07: 주력 매출상품/사업개요 주입 (사용자 "뭐로 매출 내는지 보고서에 적어줘").
  //   company-business.json(큐레이션 products+desc) 1차. 2026-06-14: 미커버 종목(KR 대부분/US 폴백)은
  //   company-profiles.json(Yahoo summary) 로 보강 — businessDesc 공백 방지(사용자 "주력 사업 왜 비어/안나와").
  {
    let biz = 0, fromProfile = 0;
    for (const p of dedupedPortfolio) {
      const key = String(p.ticker || '').replace(/\.(KS|KQ)$/, '');
      const b = COMPANY_BUSINESS_JSON[p.ticker] || COMPANY_BUSINESS_JSON[key];
      const prof = COMPANY_PROFILES_JSON[p.ticker] || COMPANY_PROFILES_JSON[key];
      if (b && (b.products || b.desc)) {
        p.businessSummary = b.products || '';
        p.businessDesc = b.desc || (prof?.summary ? String(prof.summary).split(/(?<=[.。])\s/).slice(0, 2).join(' ').slice(0, 240) : '');
        biz++;
      } else if (prof?.summary) {
        // 큐레이션 미수록 → Yahoo 사업개요 첫 2문장(영문 — ReportPage <T> 가 로케일 번역).
        p.businessDesc = String(prof.summary).split(/(?<=[.。])\s/).slice(0, 2).join(' ').slice(0, 240);
        if (prof.industry) p.businessSummary = String(prof.industry); // 주력 라벨에 업종 표기
        fromProfile++;
      }
    }
    console.log(`  [business] 주력 매출상품 주입: 큐레이션 ${biz} + 프로필 ${fromProfile} = ${biz + fromProfile}/${dedupedPortfolio.length}`);
  }
  // 2026-06-04: 종목별 내재변동성(IV) 주입 (사용자 요청) — US 옵션 IV(atmIv30d). KR 은 옵션 IV 미제공 → null.
  await Promise.all(dedupedPortfolio.map(async (p) => {
    if (!p.ticker || /\.(KS|KQ)$/.test(p.ticker)) { p.impliedVol = null; return; }
    try {
      const iv = await safeFetch(`${SITE}/api/iv/${encodeURIComponent(p.ticker)}`, 8000);
      p.impliedVol = (iv && typeof iv.atmIv30d === 'number') ? Math.round(iv.atmIv30d * 1000) / 10 : null; // %, 1자리
      p.ivSkew = (iv && typeof iv.skew25d === 'number') ? Math.round(iv.skew25d * 1000) / 10 : null;
    } catch { p.impliedVol = null; }
  }));
  console.log(`  [IV] 내재변동성 주입: ${dedupedPortfolio.filter(p => p.impliedVol != null).length}/${dedupedPortfolio.length} (US 옵션 IV)`);
  // 2026-06-14 (Task29): 가격 2소스 quorum cross-check — portfolio 종목만(저볼륨) Yahoo vs Nasdaq/Naver(keyless).
  try { await crossCheckPortfolioPrices(dedupedPortfolio, livePrices); } catch (e) { console.warn('  [price-quorum] skip:', e.message); }
  // Quality pre-flight
  {
    const { ok: qOk, issues: qIssues, warnings: qWarnings, score: qScore } = qualityCheck({ ...{}, portfolio: dedupedPortfolio, regionStances: regionalData?.regionStances ?? {}, shortSqueeze: opportunityData?.shortSqueeze ?? [], marketNarrative: narrativeData ?? {}, thesis: macroData?.thesis ?? '', macroAnalysis: macroData?.macroAnalysis ?? '', technicalAnalysis: macroData?.technicalAnalysis ?? '' });
    console.log(`  [quality pre-flight] score=${qScore}/100, issues=${qIssues.length}, warnings=${qWarnings?.length ?? 0}`);
    for (const w of qWarnings ?? []) console.warn(`    WARN: ${w}`);
    for (const e of qIssues) console.error(`    ERROR: ${e}`);
  }

  const now = new Date().toISOString();
  // 2026-05-30: sectorAllocation fallback — qwen3:8b 가 portfolio 후 sectorAllocation 잊고 종료 빈번.
  // portfolio 의 sector + allocation 합산으로 자동 생성 (LLM 응답에 sectorAllocation 있으면 우선).
  const sectorAllocationFallback = canonicalizeSectorAllocation((() => {
    if (Array.isArray(portfolioData.sectorAllocation) && portfolioData.sectorAllocation.length > 0) {
      return portfolioData.sectorAllocation;  // LLM 제공 — canonicalize 가 dedup/정규화(아래 chokepoint)
    }
    const byCat = new Map();
    for (const p of dedupedPortfolio) {
      const key = (p.sector ?? 'Unknown').trim();
      byCat.set(key, (byCat.get(key) ?? 0) + (p.allocation ?? 0));
    }
    const rows = [...byCat.entries()]
      .map(([sector, pct]) => ({ sector, pct: Math.round(pct), reason: `portfolio ${pct.toFixed(0)}% 노출` }))  // stance 는 canonicalize 가 병합 pct 로 결정
      .sort((a, b) => b.pct - a.pct);
    console.log(`  [sectorAllocation/fallback] LLM 누락 → portfolio.sector 합산 ${rows.length}건 자동 생성`);
    return rows;
  })());
  // 2026-06-12: stance 결정론 게이트 — 6/5~6/10 급락(NASDAQ -7%/KOSPI -12%) 동안 LLM stance 가
  //   bullish 관성 유지("왜 예측 못했어" 사건). 경보가 높으면 LLM 의견과 무관하게 cap:
  //   elevated → bullish 금지(neutral) · high → neutral cap + risk high · severe → bearish + high.
  let prevFgScore = null;
  try { prevFgScore = getPreviousFearGreedScore(); } catch { /* DB 미가용 시 변화율 입력만 생략 */ }
  const earlyWarning = computeMacroEarlyWarning(ctxRaw, ctxRaw?.fx ?? {}, { prevFgScore });
  const reboundWatch = computeReboundWatch(ctxRaw);
  if (reboundWatch.level === 'watch') console.log(`  [rebound-watch] 반등관찰: ${reboundWatch.drivers.join(' | ')}`);
  // 2026-06-12: 종합 판정 (하락전조+상승전조+공포매수+과거 유사국면 → 관망/매수/중립 결정)
  const analogData = await computeHistoricalAnalog(ctxRaw);
  const fearBuySig = computeFearBuy(ctxRaw, analogData);
  const marketVerdict = computeMarketVerdict(earlyWarning, reboundWatch, fearBuySig, analogData, ctxRaw);
  // 2026-10-30 사장님 "한국종목들이 안나오는 이유는?" — 깔때기에서 KR 이 추세 거부로 거의 다 빠지면 KR 판정 이유에 한 줄.
  { const why = krFunnelReason(_funnelSummary, _marketBreadth()); if (why && Array.isArray(marketVerdict.krVerdict?.reasons)) { marketVerdict.krVerdict.reasons.push(why); console.log(`  [verdict-kr] + ${why}`); } }
  console.log(`  [verdict] ${marketVerdict.verdict} — ${marketVerdict.reasons[0] ?? ''}${analogData?.matches ? ` (유사국면 ${analogData.matches}회, 3m 중앙값 ${analogData.med3m}%)` : ''}`);
  // 2026-10-03: 맨 위 시장 전망은 결정론 판정(미국·한국)에서 — LLM stance 는 바로 아래 종합 판단과 40개 중 38개가 어긋났다.
  //   판정이 없을 때만 LLM 값. 아래 조기경보·risk-off 게이트는 그대로 덮는다. lib/market-outlook.test
  if (outlookStance(marketVerdict) && outlookStance(marketVerdict) !== portfolioData.stance) console.log(`  [stance] LLM ${portfolioData.stance} → 종합 판단 기준 ${outlookStance(marketVerdict)}`);
  let gatedStance = outlookStance(marketVerdict) ?? portfolioData.stance ?? 'neutral';
  let gatedRiskLevel = macroData?.riskLevel ?? 'medium';
  if (earlyWarning.level === 'severe') {
    if (gatedStance !== 'bearish' || gatedRiskLevel !== 'high') console.log(`  [stance-gate] earlyWarning severe(${earlyWarning.score}) → stance ${gatedStance}→bearish, risk ${gatedRiskLevel}→high`);
    gatedStance = 'bearish'; gatedRiskLevel = 'high';
  } else if (earlyWarning.level === 'high') {
    if (gatedStance === 'bullish') { console.log(`  [stance-gate] earlyWarning high(${earlyWarning.score}) → stance bullish→neutral`); gatedStance = 'neutral'; }
    if (gatedRiskLevel !== 'high') { console.log(`  [stance-gate] earlyWarning high(${earlyWarning.score}) → risk ${gatedRiskLevel}→high`); gatedRiskLevel = 'high'; }
  } else if (earlyWarning.level === 'elevated' && gatedStance === 'bullish') {
    console.log(`  [stance-gate] earlyWarning elevated(${earlyWarning.score}) → stance bullish→neutral`);
    gatedStance = 'neutral';
    if (gatedRiskLevel === 'low') gatedRiskLevel = 'medium';
  }
  // 2026-06-14 (Task26): insiderSignals 결정론 빌드 — 종전엔 opportunity LLM 이 재생성(buy 집중 위주)이라
  //   데이터가 전부 sell 이면 빈 섹션(사용자 공백) + 룰발화 0. ctxRaw.insider(SEC Form4, edgar-insider.ts 가
  //   이미 P=buy/S=sell 분류, A/M/F 제외)에서 ticker별 집계 → buy/sell 클러스터 직접 렌더. "숫자는 코드가".
  const insiderSignalsGrounded = (() => {
    const arr = Array.isArray(ctxRaw?.insider) ? ctxRaw.insider : [];
    if (!arr.length) return [];
    const byT = new Map();
    for (const it of arr) {
      const t = (it.ticker || '').toUpperCase(); if (!isTicker(t)) continue;  // 2026-06-18: N/A/malformed 티커 방어
      const e = byT.get(t) ?? { ticker: t, buys: 0, sells: 0, buyUsd: 0, sellUsd: 0, dates: [] };
      if (it.direction === 'buy') { e.buys++; e.buyUsd += it.transactionValueUsd || 0; }
      else if (it.direction === 'sell') { e.sells++; e.sellUsd += it.transactionValueUsd || 0; }
      else continue;  // 'other'(A/M/F/G) 제외 (이미 route 에서 걸러지나 방어)
      if (it.transactionDate) e.dates.push(it.transactionDate);
      byT.set(t, e);
    }
    const fmtUsd = (v) => v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}K` : `$${Math.round(v)}`;
    const out = [];
    for (const e of byT.values()) {
      const net = e.buys - e.sells;
      // 2026-06-14 (사용자 "매도 신호가 기회 포착으로 표시 이상"): insiderSignals 는 "기회 신호"(강세) 섹션 →
      //   내부자 *매수 우위*(net>0)만 표시. 매도 우위는 약세/수급경계라 sell·심판 엔진(macroCtx.insider, Task24)
      //   으로만 흐르고 기회 섹션엔 미표시. (매수 기회 없으면 정직하게 공백 — broken empty 아님.)
      if (net <= 0 || e.buys < 1) continue;
      const dates = e.dates.sort();
      const dateRange = dates.length ? (dates[0] === dates.at(-1) ? dates[0] : `${dates[0]}~${dates.at(-1)}`) : '';
      const significance = `내부자 공개시장 매수 ${e.buys}건${e.buyUsd ? ` (${fmtUsd(e.buyUsd)})` : ''} — 내부자 자신감 신호`;
      out.push({ ticker: e.ticker, direction: 'buy', filings: e.buys, dateRange, significance, pattern: `매수 ${e.buys} / 매도 ${e.sells} (순 +${net})`, _net: net });
    }
    out.sort((a, b) => (b._net - a._net) || (b.filings - a.filings));
    for (const o of out) delete o._net;
    return out.slice(0, 8);
  })();
  {
    const llmIns = (opportunityData?.insiderSignals ?? []).filter(s => (s.filings ?? 0) > 0);
    console.log(`  [insiderSignals] 결정론 ${insiderSignalsGrounded.length}건 (Form4 P/S 집계) vs LLM ${llmIns.length}건 → 결정론 우선(grounding)`);
  }
  const finalReport = {
    stance: gatedStance,
    thesis: macroData?.thesis ?? gatedStance,
    portfolio: dedupedPortfolio,
    buySellReconciliation: reconciliationLog,  // 매수↔매도 경합심사 요약 (연구·UI 노출용)
    // 2026-09-10: 후보 점수를 낼 때 쓴 거시 스탠스가 '지금 값' 인지 '직전 회차 값' 인지.
    //   Stage 1 은 Wave 1 보다 먼저 돌아 지금 값을 못 쓴다 — 그 사실을 결과에 남긴다.
    buyStanceSource,
    earlyWarning,  // 거시 급락 조기경보 (결정론적 composite)
    reboundWatch,  // 과매도 반등 관찰 신호 (결정론, 매수 단정 아님 — 2026-06-12)
    marketVerdict, // 종합 판정: 전조+공포매수+과거 유사국면 → 관망/매수/중립 (결정론 — 2026-06-12)
    sectorAllocation: sectorAllocationFallback,
    riskEvents: macroData?.riskEvents ?? [],
    macroAnalysis: macroData?.macroAnalysis ?? '',
    technicalAnalysis: macroData?.technicalAnalysis ?? '',
    fundamentalAnalysis: macroData?.fundamentalAnalysis ?? '',
    riskLevel: gatedRiskLevel,
    regionStances: regionalData?.regionStances ?? {},
    shortSqueeze: opportunityData?.shortSqueeze ?? [],
    insiderSignals: insiderSignalsGrounded.length ? insiderSignalsGrounded : (opportunityData?.insiderSignals ?? []).filter(s => (s.filings ?? 0) > 0),
    topOpportunity: opportunityData?.topOpportunity ?? '',
    stopLossRationale: riskData?.stopLossRationale ?? [],
    hedgingSuggestion: riskData?.hedgingSuggestion ?? '',
    portfolioRiskNote: riskData?.portfolioRiskNote ?? '',
    marketNarrative: narrativeData ?? {},
    // 2026-06-14 (ChatGPT 리뷰 D0-4): 작전주 매집 워치리스트 보고서 surfacing — 그동안 JSON 산출물
    //   (accumulation-watchlist.json)만 있고 보고서/UI 노출 없어 사용자 가치 0 이었음. 스크리너가
    //   거래소 공식 소수계좌 거래집중(KRX) 교차검증한 결과를 그대로 표출. "추천"이 아니라 "관찰 우선".
    manipulationWatch: buildManipulationWatch(),
    companyChanges: companyChangesData?.companyChanges ?? [],
    // S9: 공급망 변화 모니터링 (supply-chain-signals 데이터 직접 주입 — LLM 없이)
    // 2026-05-29: date 필드 추가 (사용자가 "언제 알게 됐는지" 인지 가능).
    // signalType 도 노출 — supply_risk / supply_expansion / demand_shift 등 분류.
    supplyChainChanges: (() => {
      // 2026-06-14: US sec-8k(주요계약)는 conviction 이 dart(82-92)·cascade(70)보다 낮아(66) top-10 컷에서
      //   사라짐 — 사용자 "us 수주계약 왜 없냐". sec-8k 최대 3슬롯 보장 후 나머지 conviction 순으로 채움.
      const pool = (ctxRaw.supplyChainSignals ?? []).filter(s => s.conviction >= 45);
      const us = pool.filter(s => s.source === 'sec-8k').slice(0, 3);
      const other = pool.filter(s => s.source !== 'sec-8k').slice(0, 10 - us.length);
      return [...us, ...other];
    })()
      .map(s => ({
        ticker: s.ticker,
        direction: s.direction ?? 'neutral',
        headline: s.headline,
        source: s.source,
        date: s.date ?? null,
        signalType: s.signalType ?? null,
        conviction: s.conviction,
        downstreamBeneficiaries: (s.downstreamBeneficiaries ?? []).map(krDisplay),  // KR → 회사명
        upstreamRisks: (s.upstreamRisks ?? []).map(krDisplay),                       // KR → 회사명
        // 2026-06-14: upstream/downstream 재진술 whyMatters 는 전용 라인(↗위험/↘수혜)과 중복 → 제거.
        //   그 외 산문은 유지하되 KR ticker 를 회사명으로 치환(사용자 "ks종목 이름으로").
        whyMatters: (s.whyMatters && /^(upstream 리스크|downstream)/i.test(s.whyMatters.trim()))
          ? null
          : krText(s.whyMatters ?? null),
        evidenceUrl: s.evidenceUrl ?? null,
        // 2026-06-13: 계약 상세 (사용자 "여전히 내용 안나오네") — DART 본문 추출 금액·상대방·매출대비%.
        //   이전엔 headline(reportNm)만 실어 UI 가 "단일판매·공급계약체결" 만 표시. summary 는 영향도 문장.
        summary: s.summary ?? null,
        contractAmountWon: s.contractAmountWon ?? null,
        contractCounterparty: s.contractCounterparty ?? null,
        contractRevenuePct: s.contractRevenuePct ?? null,
      })),
    // 2026-05-29 F22: 이전 portfolio outcome 통계 — 사용자 가시 (ReportPage 표시 예정)
    portfolioOutcomes: getPortfolioFeedback().summary,
    // 2026-05-29 F24: 세션별 시장 focus — morning=US/afternoon=KR/evening=US-premarket
    sessionFocus: getSessionFocus(session),
    // 2026-05-29 F25: portfolio market 별 분리 — 미국장 / 한국장 그룹 (ReportPage 별도 섹션)
    portfolioByMarket: {
      us: dedupedPortfolio.filter(p => !p.ticker?.endsWith('.KS') && !p.ticker?.endsWith('.KQ')),
      kr: dedupedPortfolio.filter(p => p.ticker?.endsWith('.KS') || p.ticker?.endsWith('.KQ')),
    },
    // 2026-05-29: 매도 추천 — 과거 buy 추천 중 stop 근접/돌파, target 근접, 보유 14일+ 회전 후보
    sellRecommendations: {
      us: sellCands.us,
      kr: sellCands.kr,
      total: sellCands.total,
    },
    // 2026-05-29: 매수 candidate scoring 메타 — LLM 12 선택 외 score top 30 보존
    buyCandidateScoring: {
      method: '4-stage (light → OHLCV → financials → LLM)',
      ruleCount: 23,
      top30: buyCandidates.slice(0, 30).map(c => ({
        ticker: c.ticker, sector: c.sector, market: c.market,
        score: c.stage1Score, reasons: c.reasons.slice(0, 4).map(r => r.ruleId),
      })),
      // 2026-10-30: Stage2 에서 거부된 종목 전부(최대 100 — 자르면 낮은 점수의 KR 거부가 빠져 H9·H10 이 기운다, ChatGPT·Claude 리뷰)와
      //   시장별 수, 그때의 시장 폭(새것만) — 전향 장부가 '거부 안 했으면'을 잰다.
      funnel: _funnelSummary ? { byMarket: _funnelSummary.byMarket, vetoed: _funnelSummary.vetoed, breadth: freshBreadth(_marketBreadth()) } : null,
    },
    generatedAt: now,
    dataAsOf: now,
    // 실제 생성 모델 라벨 (별칭/기본인자 아님). vLLM 사용 시 해석된 진짜 모델명, 아니면 modelArg.
    // 2026-09-23: 종전엔 `local-${runtimeModel ?? modelArg}` 였다. agy 로만 돈 회차는 runtimeModel 이
    //   null 이라 기본 인자(Qwen)가 그대로 적혔다 — 실측 9/23 noon: agy 18건·로컬 0건인데 'local-Qwen…'.
    //   센 값으로 고른다. 섞인 회차는 한쪽에 달지 않는다(model='mixed').
    // 2026-09-23: agy 가 **사슬**이 됐다(gemini → claude). 어느 모델이 실제로 썼는지는
    //   회차마다 다르다. 설정값(agyReportModel)이 아니라 **센 값**으로 라벨을 만든다 —
    //   오늘 아침 고친 것과 같은 함정이다. 두 모델이 섞이면 많이 쓴 순으로 이어 붙인다.
    ...reportProvenance({ agyCalls: agyCallCount, localCalls: localCallCount,
      agyModel: agyCallCount
        ? ([...agyModelUsage()].sort((a, b) => b[1] - a[1]).map(([m]) => m).join('+') || agyReportModel())
        : null,
      localModel: runtimeModel ?? modelArg }),
    locale: localeArg,
    session,
    schemaVersion: 8,
    buildId: 'local',
  };

  // ── 후처리: 품질 향상 파이프라인 ─────────────────────────────────────────────
  console.log('\n[5.5/7] 후처리 품질 향상...');

  // Fact-check guard: 정치 인물/임명 환각 패턴 자동 제거 (2026-05-23 신설)
  // 입력 데이터에 없는 단언 (예: "Powell 잔류", "Trump 정책") 을 LLM 이 생성 시 제거
  const HALLUCINATION_PATTERNS = [
    /파월\s*이사\s*잔류[^,—]*/g,
    /파월\s*전\s*의장[^,—]*/g,
    /Powell\s+(?:remains?|stays?|retains?)[^,.]*/gi,
    /트럼프\s*(?:정책|관세)\s*우려[^,—]*/g,
    /Trump\s+(?:tariff|policy)\s+concerns?[^,.]*/gi,
    /BoJ\s+intervention[^,.]*/gi,
  ];
  const removeHalluc = (text) => {
    if (!text) return text;
    let cleaned = text;
    for (const re of HALLUCINATION_PATTERNS) {
      cleaned = cleaned.replace(re, '').replace(/\s*,\s*,/g, ',').replace(/^\s*,\s*/, '').replace(/\s*—\s*/, ' — ').trim();
    }
    return cleaned;
  };
  if (finalReport.thesis) finalReport.thesis = removeHalluc(finalReport.thesis);
  if (finalReport.macroAnalysis) finalReport.macroAnalysis = removeHalluc(finalReport.macroAnalysis);

  // 2026-06-18: CPI 라벨 결정론 정정 — 우리 데이터의 CPI 값은 *헤드라인*(CPIAUCSL)인데 LLM 이 '핵심/근원(core)'
  //   으로 오기(프롬프트 규칙으로 안 잡힘 — 실측 재발). core 는 별도 더 낮은 수치라 헤드라인을 core 로 칭하면
  //   사실오류 → 결정론 strip. (값은 유지, 라벨만 정정.)
  const fixCpiLabel = (text) => {
    if (!text) return text;
    return text
      .replace(/핵심\s*소비자물가지수/g, '소비자물가지수')
      .replace(/핵심\s*소비자물가/g, '소비자물가')
      .replace(/(?:핵심|근원)\s*인플레이션\s*\(\s*CPI/g, '인플레이션(CPI')
      .replace(/(?:핵심|근원)\s*(CPI|소비자물가)/g, '$1')
      .replace(/\bcore\s+CPI/gi, 'CPI');
  };
  // 2026-06-18: FOMC 시제 결정론 정정 — 매크로 데이터는 직전 FOMC 완료/다음 FOMC 일자를 정확히 주는데도
  //   LLM 이 *이미 끝난* 회의를 "N월 FOMC 동결 기대/전망/예상"(미래형)으로 오기(프롬프트로 안 잡힘, 실측).
  //   현재(KST) 월 이하의 FOMC 는 발생한 것 → 기대/전망/예상/예정 수식어 strip. 미래 월(예: 7월)은 유지.
  const nowMonthKST = new Date(Date.now() + 9 * 3600000).getUTCMonth() + 1;
  const fixFomcTense = (text) => {
    let s = text || '';
    // (1) 월-인식: 지난 달(보고서 월 이하) FOMC 의 기대/전망/예상/예정 strip (미래 월은 유지).
    s = s.replace(/([0-9]{1,2})월\s*FOMC([^.]{0,30}?)(동결|인상|인하)(?:을|를)?\s*(기대|전망|예상|예정)/g,
      (m, mon, mid, dir) => Number(mon) <= nowMonthKST ? `${mon}월 FOMC${mid}${dir}` : m);
    // (2) 2026-06-18 사용자 2회 지적: "연준의 금리 동결 기대" 처럼 월/FOMC 키워드 없는 표현 잔존.
    //   직전 FOMC 완료(데이터=현재 기준금리 설정/next FOMC 미래)라 연준·금리 맥락의 동결/인상/인하 +
    //   기대/전망/예상/예정 은 *결과*로 — 수식어 strip. (미래 회의도 base case '동결'로 읽혀 무방.)
    s = s.replace(/((?:연준|Fed|기준금리|금리)[^.]{0,20}?(?:동결|인상|인하))(?:을|를)?\s*(?:기대|전망|예상|예정)/g, '$1');
    return s;
  };
  // 2026-06-18: 금리커브 bp 환각 결정론 교정 (verify curve_slope_halluc 6회 반복 — LLM 이 실제 82~87bp 인데
  //   항상 "40bp" 고정 환각). verify-report:(b) 와 동일 정규식 단일 source. 실제 curveSlopePp 와 >25bp 괴리만 교정.
  const _realSlopePp = finalReport.marketVerdict?.analog?.fingerprint?.curveSlopePp ?? finalReport.marketVerdict?.analog?.macroContext?.curveSlopePp;
  const _realBp = _realSlopePp != null ? Math.round(_realSlopePp * 100) : null;
  const fixCurveBp = (text) => {
    if (_realBp == null || !text) return text || '';
    return text.replace(/((?:금리\s*(?:곡선|커브)|수익률\s*곡선|커브)[^0-9%]{0,14})(\d{1,3})(\s*bp)/g,
      (m, pre, num, suf) => Math.abs(parseInt(num, 10) - _realBp) > 25 ? `${pre}${_realBp}${suf}` : m);
  };
  let _curveFix = 0;
  for (const k of ['thesis', 'macroAnalysis', 'technicalAnalysis', 'fundamentalAnalysis']) {
    if (finalReport[k]) {
      const before = finalReport[k];
      finalReport[k] = fixCurveBp(fixFomcTense(fixCpiLabel(finalReport[k])));
      if (/bp/.test(before) && finalReport[k] !== before && /곡선|커브/.test(before)) _curveFix++;
    }
  }
  if (_curveFix) console.warn(`  [curve-bp-fix] 금리커브 bp 환각 ${_curveFix}필드 → 실제 ${_realBp}bp 교정 (curve_slope_halluc 결정론 봉합)`);
  // 2026-06-18: 전역 U+FFFD(�) 스크럽 — vLLM AWQ 모델이 한국어 음절을 byte-fallback 으로 �로 출력(뉴스뿐
  //   아니라 sell/buy rationale 등 보고서 곳곳). 소실된 음절은 복구 불가 → *표시되는 깨짐 제거*가 최선
  //   (�보다 음절 1개 누락이 정직). finalReport 전 문자열 재귀 스크럽. verify placeholder_leak 이 잔존 감지.
  let _fffdN = 0;
  const scrubFffd = (o) => {
    if (typeof o === 'string') { if (o.includes('�')) { _fffdN++; return o.replace(/�/g, ''); } return o; }
    if (Array.isArray(o)) { for (let i = 0; i < o.length; i++) o[i] = scrubFffd(o[i]); return o; }
    if (o && typeof o === 'object') { for (const k of Object.keys(o)) o[k] = scrubFffd(o[k]); return o; }
    return o;
  };
  scrubFffd(finalReport);
  if (_fffdN) console.warn(`[scrub] U+FFFD(�) ${_fffdN}개 필드 정리 (vLLM AWQ byte-fallback 깨짐)`);

  // 미래 분기 + 매출 절대값 hallucination sweep (2026-05-24 사건)
  // LLM 이 "Q1 FY2027 revenue $81.6B +85.2% YoY" 같이 미공시 미래 분기 매출을 추측 →
  // 분기 식별자 (FY2027+) 와 절대 매출 ($X.XB 또는 X억 달러) 함께 있으면 catalyst entry 제거.
  // YoY% 만 있는 catalyst 는 유지 (검증된 macro context 활용 가능).
  // 2026-05-25 강화: 한국어 단위 표현 (816억 달러 = $81.6B) 도 함께 처리.
  const FUTURE_QUARTER_RX = /Q[1-4]\s*FY\s*202[7-9]/i;
  // 한국어 패턴 확장 (2026-05-25): "X억 달러" / "X억 달성" / "매출 X억"
  const REVENUE_ABS_RX = /\$\d+\.?\d*\s*B|\d+\s*억\s*(?:달러|달성)|(?:매출|revenue)\s*\d+\s*억/i;
  // 메가캡 분기 매출 상한 ($B) — LLM 이 절대값 hallucination 한 경우 검출용.
  // 출처: 2025 실적 기준 ±20% margin. 2026-05-25 추가: TSM/ASML/TSMC (semicap).
  const MEGA_CAP_QUARTERLY_REV_CAP = {
    NVDA: 50, MSFT: 80, AAPL: 140, AMZN: 180, GOOGL: 105, GOOG: 105, META: 55,
    TSLA: 35, ORCL: 18, AVGO: 18, CRM: 12, ADBE: 7, NFLX: 12,
    TSM: 30, TSMC: 30, ASML: 10, AMAT: 8, LRCX: 6, KLAC: 4, MU: 10, INTC: 18,
    '005930.KS': 70, '000660.KS': 22, '005380.KS': 35, '051910.KS': 15,
    '005490.KS': 25, '035420.KS': 2, '035720.KS': 2, // 2026-05-26: NAVER/Kakao cap 5→2 (실제 ~$1.5B)
  };
  // 절대 매출 값 추출 — 영어 ($X.XB) + 한국어 (X억 달러 / X억 달성 / 매출 X억) 통합
  const extractRevenueB = (text) => {
    const m1 = text.match(/\$(\d+\.?\d*)\s*B/i);
    if (m1) return parseFloat(m1[1]);
    const m2 = text.match(/(\d+(?:\.\d+)?)\s*억\s*(?:달러|달성)/i);
    if (m2) return parseFloat(m2[1]) / 10; // 억 → B (100M → 0.1B)
    const m3 = text.match(/(?:매출|revenue)\s*(\d+(?:\.\d+)?)\s*억/i);
    if (m3) return parseFloat(m3[1]) / 10;
    return null;
  };
  // 2026-08-21: companyChanges 는 포트폴리오 밖 종목도 담는다 — 프롬프트가 명시적으로 허용한다
  //   ("Include ANY company mentioned in context (NOT limited to portfolio tickers)").
  //   그런데 재무는 portfolioItems 티커만 수집해서(:7115) 그 종목들은 revenueYoY 가 빈 채로 발간됐다
  //   (실측: NVDA·AMD 가 null 이었는데 API 에는 각각 +85.2% / +50.1% 가 있다).
  //   같은 함수를 재사용해 보충한다 — YoY 산식을 여기서 다시 쓰지 않는다(두 곳에 두면 조용히 어긋난다).
  //   위치: hallucination strip 보다 *앞*이어야 한다. strip 이 isMeasuredYoY 로 실측과 대조하는데,
  //   보충이 뒤에 오면 포트폴리오 밖 종목은 그 시점에 실측이 없어 크기만 보고 버려진다.
  {
    const need = [...new Set((finalReport.companyChanges ?? [])
      .map(c => c?.ticker).filter(t => t && !signalDigest.get(t)?.fin))];
    if (need.length) {
      try {
        const extraText = await getCompanyFinancials(need, livePrices);
        const extra = buildSignalDigest(ctxRaw, new Map(), extraText);
        let added = 0;
        for (const [t, v] of extra) {
          if (v?.fin && !signalDigest.get(t)?.fin) { signalDigest.set(t, { ...(signalDigest.get(t) ?? {}), fin: v.fin }); added++; }
        }
        console.log(`  [후처리] companyChanges 재무 보충 — 조회 ${need.length}종 → 확보 ${added}종`);
      } catch (e) {
        // 보충 실패는 발간을 막지 않는다. 다만 침묵하지 않는다 — 빈 revenueYoY 의 이유가 남아야 한다.
        console.warn(`  [후처리] companyChanges 재무 보충 실패(비차단): ${e?.message?.slice(0, 80)}`);
      }
    }
  }
  const futureQuarterStripped = [];
  if (Array.isArray(finalReport.portfolio)) {
    for (const p of finalReport.portfolio) {
      if (!Array.isArray(p.catalysts)) continue;
      const before = p.catalysts.length;
      p.catalysts = p.catalysts.filter(c => {
        if (typeof c !== 'string') return true;
        // (a) 미래 분기 + 절대 매출 조합
        if (FUTURE_QUARTER_RX.test(c) && REVENUE_ABS_RX.test(c)) return false;
        // (b) 메가캡 분기 매출 cap 초과 (영어 $X.XB + 한국어 X억 달러 동시 검사)
        const cap = MEGA_CAP_QUARTERLY_REV_CAP[p.ticker?.toUpperCase()];
        if (cap) {
          const rev = extractRevenueB(c);
          if (rev != null && rev > cap) return false;
        }
        return true;
      });
      if (p.catalysts.length < before) {
        futureQuarterStripped.push(`${p.ticker}: catalysts ${before}→${p.catalysts.length}`);
      }
      // fundamentalBasis 도 같은 검사 — 통째로 strip 보다는 매출 segment 만 잘라냄
      if (typeof p.fundamentalBasis === 'string' && FUTURE_QUARTER_RX.test(p.fundamentalBasis) && REVENUE_ABS_RX.test(p.fundamentalBasis)) {
        const before = p.fundamentalBasis;
        p.fundamentalBasis = p.fundamentalBasis
          .replace(/[^,;|]*Q[1-4]\s*FY\s*202[7-9][^,;|]*/gi, '')
          .replace(/[,;\s]+,/g, ',')
          .replace(/^[,;\s]+|[,;\s]+$/g, '');
        if (p.fundamentalBasis !== before) {
          futureQuarterStripped.push(`${p.ticker}: fundamentalBasis 미래분기 strip`);
        }
      }
      // 2026-05-26: fundamentalBasis 의 매출 절대값 cap 검사 추가
      // TSM 'Q1 FY2026 매출 $92.3B (+69.2%)' 같은 cap 초과 케이스. catalysts 와 동일 룰.
      const fbCap = MEGA_CAP_QUARTERLY_REV_CAP[p.ticker?.toUpperCase()];
      if (fbCap && typeof p.fundamentalBasis === 'string') {
        const rev = extractRevenueB(p.fundamentalBasis);
        if (rev != null && (rev > fbCap || rev < fbCap * 0.5)) {
          const before = p.fundamentalBasis;
          // "Q1 FY2026 매출 $92.3B (+69.2%)" / "Revenue +85.2%" 모두 strip,
          // opMgn / P/E 등 ticker 고유 멀티플은 유지
          p.fundamentalBasis = p.fundamentalBasis
            .replace(/(?:Q[1-4]\s*FY\s*\d{4}\s*)?(?:매출|revenue)\s*(?:\$\d+\.?\d*\s*B|\d+\s*억\s*(?:달러|달성)?)(?:\s*\(\s*\+?-?\d+\.?\d*\s*%\s*\))?\s*,?\s*/gi, '')
            .replace(/[,;\s]+,/g, ',')
            .replace(/^[,;\s]+|[,;\s]+$/g, '');
          if (p.fundamentalBasis !== before) {
            futureQuarterStripped.push(`${p.ticker}: fundamentalBasis 매출 ${rev}B cap ${fbCap}B 범위 밖 strip`);
          }
        }
      }
    }
  }
  // companyChanges 도 같이 — keyChange 안의 매출 절대값 (영어/한국어) + 미래 분기 strip,
  // 그리고 revenueYoY 필드 swap/cap 검증.
  // 2026-05-25 사건: LLM 이 매출 절대값을 revenueYoY 필드에 넣고 (예: NVDA revenueYoY=81.6)
  // 실제 YoY% 를 keyChange 텍스트에 박는 field-swap hallucination. 메가캡 quarterly cap 으로 검출.
  if (Array.isArray(finalReport.companyChanges)) {
    for (const c of finalReport.companyChanges) {
      // (a) 미래 분기 + 매출 절대값 segment strip (영어 + 한국어 변형)
      if (typeof c.keyChange === 'string' && FUTURE_QUARTER_RX.test(c.keyChange) && REVENUE_ABS_RX.test(c.keyChange)) {
        const before = c.keyChange;
        c.keyChange = c.keyChange
          .replace(/Q[1-4]\s*FY\s*202[7-9][^,;]*(?:\$\d+\.?\d*\s*B|\d+\s*억\s*(?:달러|달성)|(?:매출|revenue)\s*\d+\s*억)[^,;]*/gi, '')
          .replace(/[,;\s]+,/g, ',')
          .replace(/^[,;\s]+|[,;\s]+$/g, '');
        if (c.keyChange !== before) {
          futureQuarterStripped.push(`${c.ticker}: keyChange 미래분기 strip`);
        }
      }
      // (b) keyChange 의 매출 절대값이 메가캡 cap 초과 시 그 segment strip
      const cap = MEGA_CAP_QUARTERLY_REV_CAP[c.ticker?.toUpperCase()];
      if (cap && typeof c.keyChange === 'string') {
        const rev = extractRevenueB(c.keyChange);
        if (rev != null && rev > cap) {
          const before = c.keyChange;
          c.keyChange = c.keyChange
            .replace(/(?:매출|revenue)\s*(?:\$\d+\.?\d*\s*B|\d+\s*억\s*(?:달러|달성)?)\s*,?\s*/gi, '')
            .replace(/[,;\s]+,/g, ',')
            .replace(/^[,;\s]+|[,;\s]+$/g, '');
          if (c.keyChange !== before) {
            futureQuarterStripped.push(`${c.ticker}: keyChange 매출 ${rev}B>cap ${cap}B strip`);
          }
        }
      }
      // (c) revenueYoY field swap 검출 — LLM이 매출 절대값을 revenueYoY 에 넣음
      // 메가캡 cap 정의된 ticker 만: revenueYoY 가 cap 보다 큰 숫자면 매출값 오기입 의심 → null
      // 2026-08-21: 아래 두 휴리스틱은 '크기'만 보고 버린다. 그런데 아래 주석이 스스로
      //   "SK하이닉스 198% 같은 실제 가능성 있어"라고 인정한다 — 알면서 실제 값을 버려 왔다.
      //   실측(039200.KQ FY2025 998억/FY2024 340억 = +193.6%, DART)이 그렇게 null 이 됐고,
      //   뒤의 fillCompanyChangesYoY 가 되살려서 결과만 우연히 맞았다. 순서에 기대는 정합성이다.
      //   이제 판정 근거가 있다: 계산된 YoY 와 일치하면 오기입이 아니다. 그때만 건너뛴다.
      const measured = isMeasuredYoY(c.ticker, c.revenueYoY, signalDigest);
      if (measured) {
        // 크기와 무관하게 실측과 같은 값 — 버릴 이유가 없다.
      } else if (cap && typeof c.revenueYoY === 'number' && c.revenueYoY > cap * 0.5) {
        // cap 의 50% 이상이면 매출값일 가능성 — 정상 YoY% 는 보통 -50~+50%
        futureQuarterStripped.push(`${c.ticker}: revenueYoY=${c.revenueYoY} (cap=${cap}B 의 ${(c.revenueYoY/cap*100).toFixed(0)}% — field swap 의심)→null`);
        c.revenueYoY = null;
      } else if (typeof c.revenueYoY === 'number' && c.revenueYoY > 100) {
        // cap 미정의 ticker: 실측으로 확인되지 않은 100% 초과는 오기입으로 본다(모르면 보수적으로).
        futureQuarterStripped.push(`${c.ticker}: revenueYoY ${c.revenueYoY}%→null (>100% 이고 실측 미확인)`);
        c.revenueYoY = null;
      }
    }
  }
  if (futureQuarterStripped.length) {
    console.log(`  [후처리] 미래 분기/매출 hallucination strip: ${futureQuarterStripped.length}건`);
    for (const s of futureQuarterStripped) console.log(`    - ${s}`);
  }

  // F10: Cross-ticker 매출 swap 검출 (2026-05-26 사건)
  // 사건 1: portfolio[TSM].fundamentalBasis = "Revenue +69.2%" + portfolio[005930.KS] = "Revenue +69.2%"
  // 사건 2: portfolio[TSM].fundamentalBasis = "Q1 FY2026 매출 $92.3B (+69.2%)" 같은 한국어 + 괄호 % 형식
  // 동일 % 가 2+ ticker 에 나타나면 LLM 이 한 종목 fundamental 을 다른 ticker 에 swap.
  // 패턴 확장: 영어 "Revenue +X%" + 한국어 "매출 ... (+X%)" + 단순 "(+X%)" 괄호.
  if (Array.isArray(finalReport.portfolio)) {
    const revByPercent = new Map(); // pct → [ticker...]
    const extractRevPct = (text) => {
      // (1) "Revenue +X%" / "매출 +X%"
      let m = text.match(/(?:Revenue|매출)\s*\+?(\d+\.?\d*)\s*%/i);
      if (m) return parseFloat(m[1]);
      // (2) "(+X%)" 괄호 안의 % (매출 다음에 오는 패턴)
      m = text.match(/(?:매출|revenue)[^,;|]*\(\s*\+?(\d+\.?\d*)\s*%\s*\)/i);
      if (m) return parseFloat(m[1]);
      return null;
    };
    for (const p of finalReport.portfolio) {
      if (typeof p.fundamentalBasis !== 'string') continue;
      const pct = extractRevPct(p.fundamentalBasis);
      if (pct == null || !isFinite(pct) || pct < 5) continue;
      if (!revByPercent.has(pct)) revByPercent.set(pct, []);
      revByPercent.get(pct).push(p.ticker);
    }
    const swapStripped = [];
    for (const [pct, tickers] of revByPercent) {
      if (tickers.length < 2) continue;
      for (const t of tickers) {
        const p = finalReport.portfolio.find(x => x.ticker === t);
        if (!p) continue;
        const before = p.fundamentalBasis;
        // 매출 segment + (+X%) 괄호까지 strip. opMgn/PE 는 유지.
        p.fundamentalBasis = p.fundamentalBasis
          .replace(/(?:Q[1-4]\s*FY\s*\d{4}\s*)?(?:Revenue|매출)\s*(?:\$\d+\.?\d*\s*B|\d+\s*억\s*(?:달러|달성)?)?\s*\(?\s*\+?\d+\.?\d*\s*%\s*\)?\s*,?\s*/i, '')
          .replace(/^[,;\s]+|[,;\s]+$/g, '')
          .replace(/,\s*,/g, ',');
        if (p.fundamentalBasis !== before) {
          swapStripped.push(`${t}: ${pct}% (${tickers.length}종목 공유 — cross-swap 의심)`);
        }
      }
    }
    if (swapStripped.length > 0) {
      console.log(`  [후처리] cross-ticker 매출 swap 검출 strip: ${swapStripped.length}건`);
      for (const s of swapStripped) console.log(`    - ${s}`);
    }
  }

  // F11: companyChanges hallucinated ticker 제거 (2026-05-26 사건)
  // 사건: ISPC/AZRS 같은 존재하지 않는 ticker 가 companyChanges 에 나타남.
  // 보수적 룰: ticker 가 (a) CANDIDATE_TICKERS / (b) US_NAMES/KR_NAMES 화이트리스트 /
  //   (c) portfolio.ticker / (d) insiderSignals.ticker / (e) shortSqueeze.ticker /
  //   (f) supplyChainChanges.ticker 중 한 곳이라도 등장하면 유지. 모두 등장 안 하면 제거
  //   (sub-cap 진짜 ticker 의 false positive 회피).
  if (Array.isArray(finalReport.companyChanges)) {
    const relevantTickers = new Set();
    for (const t of CANDIDATE_TICKERS) relevantTickers.add(String(t).toUpperCase());
    for (const t of Object.keys(US_NAMES_HARNESS)) relevantTickers.add(t.toUpperCase());
    for (const t of Object.keys(KR_NAMES_HARNESS)) relevantTickers.add(t.toUpperCase());
    for (const p of finalReport.portfolio ?? []) if (p.ticker) relevantTickers.add(p.ticker.toUpperCase());
    for (const s of finalReport.insiderSignals ?? []) if (s.ticker) relevantTickers.add(s.ticker.toUpperCase());
    for (const s of finalReport.shortSqueeze ?? []) if (s.ticker) relevantTickers.add(s.ticker.toUpperCase());
    for (const s of finalReport.supplyChainChanges ?? []) if (s.ticker) relevantTickers.add(s.ticker.toUpperCase());

    const before = finalReport.companyChanges.length;
    const removed = [];
    finalReport.companyChanges = finalReport.companyChanges.filter(c => {
      const t = c.ticker?.toUpperCase();
      if (!t) return false;
      if (relevantTickers.has(t)) return true;
      removed.push(`${c.ticker} (${c.name ?? '?'})`);
      return false;
    });
    if (removed.length > 0) {
      console.log(`  [후처리] companyChanges hallucinated ticker 제거: ${before}→${finalReport.companyChanges.length} (${removed.length}건)`);
      for (const r of removed) console.log(`    - ${r}`);
    }
  }

  // fundamentalAnalysis self-consistency 검증 (2026-05-25 사건)
  // 사건: NVDA catalysts/fundamentalBasis "85.2%" vs fundamentalAnalysis "73% 증가" 자체 모순.
  // ticker별 YoY% 를 catalysts/fundamentalBasis/companyChanges 에서 추출하여
  // fundamentalAnalysis 안의 단언과 5pp 이상 다르면 강제 치환.
  // companyChanges 가 가장 우선 (revenueYoY 필드 swap 검사 후 정합성 확인됨).
  if (typeof finalReport.fundamentalAnalysis === 'string' && Array.isArray(finalReport.portfolio)) {
    let fa = finalReport.fundamentalAnalysis;
    const before = fa;
    const aligned = [];
    // 다양한 패턴으로 ticker별 YoY% 추출 (우선순위 순)
    const YOY_PATTERNS = [
      /(?:Revenue|매출)\s*\+?(\d+\.?\d*)\s*%/i,      // "Revenue +85.2%" / "매출 85.2%"
      /\+?(\d+\.?\d*)\s*%\s*(?:YoY|증가|상승)/i,      // "+85.2% YoY" / "85.2% 증가"
      /revenue\s*growth\s*\+?(\d+\.?\d*)\s*%/i,      // "revenue growth 85.2%"
      /전년\s*대비\s*(\d+\.?\d*)\s*%/i,              // "전년 대비 85.2%"
    ];
    const extractYoY = (text) => {
      if (!text) return null;
      for (const rx of YOY_PATTERNS) {
        const m = text.match(rx);
        if (m) return parseFloat(m[1]);
      }
      return null;
    };
    for (const p of finalReport.portfolio) {
      const t = p.ticker;
      if (!t) continue;
      // 1) catalysts join 에서 추출
      const catText = (Array.isArray(p.catalysts) ? p.catalysts : []).join(' | ');
      // 2) fundamentalBasis 에서 추출
      const fbText = p.fundamentalBasis ?? '';
      // 3) companyChanges 의 같은 ticker keyChange 에서 추출
      const cc = (Array.isArray(finalReport.companyChanges) ? finalReport.companyChanges : [])
        .find(c => c.ticker === t);
      const ccText = cc?.keyChange ?? '';
      const ccRevYoY = (typeof cc?.revenueYoY === 'number') ? cc.revenueYoY : null;
      const catYoY = ccRevYoY ?? extractYoY(ccText) ?? extractYoY(fbText) ?? extractYoY(catText);
      if (catYoY == null) continue;
      // fundamentalAnalysis 안에서 ticker % 패턴 매치 — 2가지 형식:
      //   (A) "TICKER ... X% (증가/초과/상승/growth/YoY)" — explicit suffix
      //   (B) "TICKER ... +X%" — '+' prefix (suffix 없는 단순 형식, 2026-05-26 NVDA "+73%" 케이스)
      const tickerEscaped = t.replace(/[.]/g, '\\.');
      const rxA = new RegExp(`(${tickerEscaped}[^,;.|]*?)(\\d+\\.?\\d*)(\\s*%\\s*(?:증가|초과|상승|상회|growth|YoY))`, 'gi');
      const rxB = new RegExp(`(${tickerEscaped}[^,;.|]*?\\+)(\\d+\\.?\\d*)(\\s*%(?!\\s*(?:증가|초과|상승|상회|growth|YoY)))`, 'gi');
      for (const rx of [rxA, rxB]) {
        fa = fa.replace(rx, (match, prefix, val, suffix) => {
          const v = parseFloat(val);
          if (!isFinite(v) || Math.abs(v - catYoY) < 5) return match;
          aligned.push(`${t}: ${val}% → ${catYoY}% (catalysts/companyChanges 일치)`);
          return `${prefix}${catYoY}${suffix}`;
        });
      }
    }
    if (fa !== before) {
      finalReport.fundamentalAnalysis = fa;
      console.log(`  [후처리] fundamentalAnalysis self-consistency 보정: ${aligned.length}건`);
      for (const a of aligned) console.log(`    - ${a}`);
    }
  }

  // F8: fundamentalAnalysis 안의 매출 절대값 hallucination strip (2026-05-25 사건)
  // 사건: "NVDA Q1 매출 43억 달러, 기관 신규 매수" — NVDA $4.3B 는 분기 cap (50B) 의 1/10.
  // F7 은 %만 매칭 → 절대값 우회. ticker별 매출 절대값이 cap 의 50%↓ 또는 200%↑ 일 때
  // 비현실 의심 → segment strip.
  if (typeof finalReport.fundamentalAnalysis === 'string') {
    let fa = finalReport.fundamentalAnalysis;
    const before = fa;
    const stripped = [];
    for (const ticker of Object.keys(MEGA_CAP_QUARTERLY_REV_CAP)) {
      const cap = MEGA_CAP_QUARTERLY_REV_CAP[ticker];
      const tickerEscaped = ticker.replace(/[.]/g, '\\.');
      // "TICKER ... 매출 X억 달러" 또는 "TICKER ... revenue $X.XB" 형태
      const rx = new RegExp(`(${tickerEscaped}[^,;.|]*?(?:매출|revenue)\\s*)(\\$\\d+\\.?\\d*\\s*B|\\d+\\s*억(?:\\s*(?:달러|달성))?)([^,;.|]*)`, 'gi');
      fa = fa.replace(rx, (match, prefix, val, suffix) => {
        const rev = extractRevenueB(val);
        if (rev == null) return match;
        // cap 의 50% 미만 또는 200% 초과면 hallucination 의심
        if (rev < cap * 0.5 || rev > cap * 2) {
          stripped.push(`${ticker}: 매출 ${rev}B (cap ${cap}B 범위 밖) strip`);
          // 매출 segment 만 잘라냄, ticker prefix 유지
          return `${prefix.replace(/\s*(?:매출|revenue)\s*$/i, '')}${suffix}`;
        }
        return match;
      });
    }
    if (fa !== before) {
      finalReport.fundamentalAnalysis = fa;
      console.log(`  [후처리] fundamentalAnalysis 매출 절대값 strip: ${stripped.length}건`);
      for (const s of stripped) console.log(`    - ${s}`);
    }
  }

  // Macro fact-check: macroAnalysis 안의 "연준금리 X%" 가 FRED 실값과 0.5%+ 차이 시 강제 치환
  // (2026-05-24 사건: LLM 이 "연준금리 3.625%" hallucination — 실제 5.25-5.50%)
  if (finalReport.macroAnalysis && ctxRaw?.macro?.indicators) {
    const fedActual = ctxRaw.macro.indicators.find(i =>
      i.id === 'fed_rate' || i.id === 'fomc' || i.id === 'fedfunds'
    )?.actual;
    if (typeof fedActual === 'number') {
      const rx = /(연준금리|Fed(?:eral)?\s*(?:Funds\s*)?Rate|연방준비)\s*[:은]?\s*(\d+\.?\d*)\s*%/gi;
      const before = finalReport.macroAnalysis;
      finalReport.macroAnalysis = finalReport.macroAnalysis.replace(rx, (match, label, val) => {
        const v = parseFloat(val);
        if (!isFinite(v) || Math.abs(v - fedActual) < 0.5) return match;
        return `${label} ${fedActual}%`;
      });
      if (finalReport.macroAnalysis !== before) {
        console.log(`  [후처리] macroAnalysis 연준금리 강제 치환 → ${fedActual}%`);
      }
    }
  }

  finalReport.thesis = expandThesis(finalReport.thesis, macroData, ctxRaw, localeArg);
  finalReport.macroAnalysis = enrichMacroAnalysis(finalReport.macroAnalysis, ctxRaw, macroData, localeArg);
  finalReport.regionStances = fillMissingRegionStances(finalReport.regionStances, ctxRaw);
  finalReport.regionStances = normalizeRegionStances(finalReport.regionStances);
  finalReport.regionStances = reconcileRegionStanceWithData(finalReport.regionStances);
  // 2026-06-04: ETF 전략 섹션 — 보고서의 sector/region/stance 에 grounded (환각 없음, 가격 라이브).
  try {
    finalReport.etfStrategy = await buildEtfStrategy({
      sectorAllocation: finalReport.sectorAllocation, regionStances: finalReport.regionStances,
      stance: finalReport.stance, riskLevel: finalReport.riskLevel, livePrices,
      capitalAssets: ctxRaw?.capital?.assets ?? [],
    });
    console.log(`  [ETF] ${finalReport.etfStrategy.length} 추천 (${finalReport.etfStrategy.map(e => e.ticker).join(',')})`);
    // 2026-06-06: ETF 경합심사 (사용자 "etf전략은 매수·매도 엔진이 상의하나?") — ETF 는 종전 stance 만
    //   보고 매도룰 cross-exam 을 안 거쳤음(개별주만 경합심사). ETF 매수 신호도 *기술적* 매도신호
    //   (dead cross·200MA 이탈·RSI 과매수)와 충돌하면 watch 로 강등. 펀더멘털 룰(opMargin/PE)은 ETF
    //   바스켓이라 N/A — 기술 카테고리만 적용. fetchSellSignals(개별주 경합심사와 동일 신호) 재사용.
    try {
      const buyEtfs = (finalReport.etfStrategy || []).filter(e => e.action === 'buy');
      if (buyEtfs.length) {
        const techRules = (loadSellRules()?.rules ?? []).filter(r => r.category === 'technical');
        const etfSig = await fetchSellSignals(buyEtfs.map(e => e.ticker));
        let dg = 0;
        for (const e of buyEtfs) {
          const sig = etfSig.get(e.ticker) ?? {};
          const ctx = { price: livePrices.get(e.ticker)?.price ?? null, rsi: sig.rsi, sma50: sig.sma50, sma200: sig.sma200, volPct: sig.volPct };
          const hit = techRules.map(r => evaluateSellRule(r, ctx)).filter(Boolean);
          if (hit.length) {
            e.action = 'watch';
            e.rationale = `${e.rationale} ⚖️ 기술적 매도신호(${hit[0]}) — 매수→관망 강등`;
            dg++;
          }
        }
        if (dg) console.log(`  [ETF 경합심사] 기술적 매도신호 충돌 ${dg}건 매수→관망`);
      }
    } catch (e) { console.warn('  [ETF 경합심사] skip:', e.message); }
  } catch (e) { finalReport.etfStrategy = []; console.warn('  [ETF] 실패:', e.message); }
  finalReport.etfStrategy = enrichEtfStrategy(finalReport.etfStrategy);  // 사이징/무효화조건(exposure map 격상)
  finalReport.companyChanges = fillCompanyChangesYoY(finalReport.companyChanges, signalDigest);
  // 결정론 event 분류(eventType) + 보유맥락(held) — whyMatters/nextCheck 산문은 LLM(prompt) 작성.
  finalReport.companyChanges = enrichCompanyChangeEvents(
    finalReport.companyChanges,
    new Set((finalReport.portfolio ?? []).map(p => p.ticker)),
  );
  // riskEvents 포트폴리오 민감도(노출종목/액션) + 예상치/서프라이즈 결정론 주입 — 단순 경제일정 나열 탈피.
  // 2026-07-02: stale corrector 를 enrich *앞*에 — 과거 이벤트 drop 후 잔여/backfill 분에만 노출·예상치 주입.
  //   generatedAt 을 여기서 확정(아래 DB 적재 블록의 ?? 와 동일 값 유지) → corrector·verify-report 가 같은 날짜 앵커.
  finalReport.generatedAt = finalReport.generatedAt ?? new Date().toISOString();
  const _staleDroppedEvents = [];  // corrector 가 drop 한 과거 이벤트 — 아래 H1 폐루프에서 _sanitized 학습 적재
  finalReport.riskEvents = correctStaleRiskEvents(finalReport.riskEvents, ctxRaw?.econCal?.events ?? [], finalReport.generatedAt, _staleDroppedEvents);
  finalReport.riskEvents = enrichRiskEvents(finalReport.riskEvents, finalReport.portfolio, ctxRaw?.econCal?.events ?? []);
  finalReport.portfolio = enrichRationales(finalReport.portfolio, signalDigest, localeArg);
  applyVolatilityStopFloor(finalReport.portfolio, livePrices, technicalData.volMeta);  // TER 회고: 휩쏘 스톱 확장
  finalReport.stopLossRationale = enrichStopLoss(finalReport.stopLossRationale, livePrices, technicalData, localeArg);

  // 2026-06-05: KR(.KS/.KQ) 은 DART 가 EPS 미제공 → PE grounded 불가. 8B 가 프롬프트 지시("KR PE 인용
  //   금지")를 무시하고 PE 환각(005930·000660 둘 다 "12.3") → 결정론적 strip(verify-report [6] 검출 +
  //   Karpathy 루프에 더한 방어심층화). PE/PER/P/E 토큰만 제거, ROE/매출 등 grounded 근거는 보존.
  {
    let krPeStripped = 0;
    for (const p of (finalReport.portfolio ?? [])) {
      if (!/\.(KS|KQ)$/.test(p.ticker ?? '')) continue;
      for (const f of ['fundamentalBasis', 'rationale']) {
        if (typeof p[f] !== 'string') continue;
        const before = p[f];
        p[f] = p[f]
          .replace(/[,;·]?\s*(?:P\/?E|PER)\s*[=:]?\s*\d+\.?\d*\s*(?:x|배|%)?/gi, '')
          .replace(/\s{2,}/g, ' ').replace(/^[\s,;·]+|[\s,;·]+$/g, '').trim();
        if (p[f] !== before) krPeStripped++;
      }
    }
    if (krPeStripped > 0) console.log(`  [후처리] KR PE 환각 strip ${krPeStripped}건 (DART EPS 부재 → grounded 불가)`);
  }

  // 2026-06-05: RSI/지지선 환각 결정론적 보정 — LLM 이 technicalBasis/entryRationale 에 실제와 다른
  //   RSI·"과매도"·지지가격을 환각(기아/포스코 잘못된 "과매도 눌림목 매수" 근거 → 손실) → COMPUTED_TECH
  //   (buildTechnicalData)의 실제 RSI/진입지지선으로 강제 교체. verify-report [7] 검출에 더한 발간-전 차단.
  {
    let techFix = 0;
    const parseNum = (s) => { const m = String(s).replace(/[,\s]/g, '').match(/(\d{3,})/); return m ? +m[1] : null; };
    // 2026-06-05: 2소스 RSI grounding (제일 정확) — 발간 시점에 price-history(어제 Yahoo 직접과 ±0 일치
    //   검증된 신뢰 소스)로 RSI 재계산해 검증값 확보. technicalData(buildTechnicalData)와 ±5 초과 불일치면
    //   technicalData 버그 신호로 log. price-history 없으면 strip(틀린 값보다 공백). KR/US 통일.
    const rsiFromCloses = (c) => { if (!c || c.length < 15) return null; let g = 0, l = 0; for (let i = c.length - 14; i < c.length; i++) { const d = c[i] - c[i - 1]; if (d > 0) g += d; else l -= d; } const ag = g / 14, al = l / 14; return al === 0 ? 100 : Math.round(100 - 100 / (1 + ag / al)); };
    const verifiedRsi = new Map();
    await Promise.all((finalReport.portfolio ?? []).map(async p => {
      try {
        const h = await safeFetch(`${SITE}/api/price-history?ticker=${encodeURIComponent(p.ticker)}`, 6000);
        const r2 = rsiFromCloses((h?.points ?? []).map(x => x.close).filter(v => typeof v === 'number'));
        if (r2 != null) {
          verifiedRsi.set((p.ticker ?? '').toUpperCase(), r2);
          const t = technicalData.get(p.ticker) ?? technicalData.get((p.ticker ?? '').toUpperCase());
          const r1 = String(t ?? '').match(/RSI\s*(\d+)/i)?.[1];
          if (r1 && Math.abs(+r1 - r2) > 5) console.warn(`  [rsi-2source] ${p.ticker} technicalData RSI ${r1} ≠ price-history ${r2} — technicalData 의심, price-history 채택`);
        }
      } catch { /* price-history 실패 → verifiedRsi 미설정 → strip */ }
    }));
    for (const p of (finalReport.portfolio ?? [])) {
      const realRsi = verifiedRsi.get((p.ticker ?? '').toUpperCase()) ?? null;   // 2소스 검증값(없으면 strip)
      const ezLow = parseNum((p.entryZone ?? '').split(/[-~]/)[0]);
      for (const f of ['technicalBasis', 'entryRationale', 'rationale']) {
        if (typeof p[f] !== 'string') continue;
        const before = p[f];
        let v = p[f];
        // 2026-11-26: lib/rsi-ground — 실제 과매도(<35)일 때 "RSI 과매도" 가 숫자 없이 남았고, 값 모를 때 지우기는 한글 뒤 \b 로 안 지워졌다.
        v = groundRsiText(v, realRsi);
        // KR 종목에 $ 단위 MA(₩여야 함, technicalData 깨짐 잔재) 제거
        if (/\.(KS|KQ)$/.test(p.ticker ?? '')) v = v.replace(/[,·]?\s*\d+MA[^,;·]*\$[\d,.]+\)?/g, '');
        // 지지가격 환각: entryRationale 의 "N 수준 지지" 가 entryZone 과 >25% 이탈 → 제거
        if (f === 'entryRationale' && ezLow) {
          const supW = parseNum(v.match(/([\d,]{4,})\s*(?:수준|선)?\s*지지/)?.[1] ?? '');
          if (supW && Math.abs(supW / ezLow - 1) > 0.25) {
            v = v.replace(/[,·]?\s*[\d,]{4,}\s*(?:수준|선)?\s*지지/g, '');
          }
        }
        v = v.replace(/\s{2,}/g, ' ').replace(/^[\s,·]+|[\s,·]+$/g, '').trim();
        if (v !== before) { p[f] = v; techFix++; }
      }
    }
    if (techFix > 0) console.log(`  [후처리] RSI/지지선 환각 보정 ${techFix}건 (COMPUTED_TECH 실제값)`);
  }

  // 고점 덤핑 징후 탐지 — riskNote에 경고 주입
  // 2026-08-21: rawEarnings 를 여기서 먼저 가져온다 — 아래 enrichSqueezePostEarnings 가 쓰던 것을
  //   앞당길 뿐이라 추가 호출이 아니다. detectPeakDumpRisk 의 어닝미스 신호가 이 실측을 쓴다.
  const rawEarnings = await getRawEarnings();
  const { risks: peakRisksMap, macroGlobalWarning } = await detectPeakDumpRisk(finalReport.portfolio, livePrices, ctxRaw, rawEarnings);
  if (peakRisksMap.size > 0 || macroGlobalWarning) {
    if (peakRisksMap.size > 0) {
      const summary = [...peakRisksMap.entries()].map(([t, r]) => `${t}(score:${r.totalWeight})`).join(', ');
      console.log(`  [후처리] 덤핑 징후 탐지: ${summary}`);
    }
    if (macroGlobalWarning) console.log(`  [후처리] 거시 경고: ${macroGlobalWarning}`);
    finalReport.portfolio = finalReport.portfolio.map(p => {
      if (p.action !== 'buy') return p;
      const risk = peakRisksMap.get(p.ticker);
      const warnings = [];
      if (risk) {
        warnings.push(risk.summary);
        // mtfSummary는 riskNote 오염 방지를 위해 별도 필드에 저장
      }
      if (macroGlobalWarning) warnings.push(macroGlobalWarning);
      const updated = { ...p };
      // 2026-08-22: 강등 판정을 peak-risk-action.mjs 하나로 모았다. 종전에는 여기(숫자)와
      //   applyLocalHarness 6h(riskNote 산문 정규식) 두 곳으로 갈려 있었고, 6h 가 읽는 산문은
      //   같은 파이프라인의 코드가 쓴 문장이었다(:2200). 코드가 쓴 글을 코드가 되읽어 고치고
      //   그 교정을 모델 결함(harness_actionCritiqueMismatch)으로 적어 왔다 — 최근 7일 27건.
      //   여기서 미리 watch 로 정하면 6h 는 action!=='buy' 라 아예 지나간다.
      const pr = peakRiskAction(risk);
      if (pr) {
        updated.action = pr.action;
        if (pr.note) updated.critiqueNote = (updated.critiqueNote ? updated.critiqueNote + ' | ' : '') + pr.note;
        console.log(`  [후처리] ${p.ticker} ${pr.reason} → buy→${pr.action} 전환`);
      }
      if (!warnings.length) return updated;
      const warning = warnings.join(' | ');
      updated.riskNote = p.riskNote ? `${warning} | ${p.riskNote}` : warning;
      if (risk?.mtfSummary) updated.mtfNote = risk.mtfSummary; // 별도 필드
      return updated;
    });
  }
  const squeezeBefore = finalReport.shortSqueeze.map(s => s.ticker);
  // 2026-08-21: LLM 이 ticker 와 score 를 직접 쓴다(:6280 프롬프트). 실측과 대조하는 곳이 없었다.
  //   실제 사고: morning 보고서가 MRNA score=43 으로 발간됐는데 /api/short-interest 실측은 55 다
  //   (shortFloatPct 15.2 → +20, shortVolPct 57.6 → +15, accumulating → +20).
  //   종목 선택은 맞았기 때문에 더 위험하다 — 맞는 종목에 틀린 숫자가 붙으면 아무도 안 본다.
  //   실측이 있으면 실측으로 덮고, 실측에 없는 티커는 확인 불가라 뺀다. 점수는 여기서 다시 계산하지 않는다
  //   (산식은 api/short-interest 의 calcSqueezeScore 하나뿐이어야 한다).
  {
    const { entries: reconciled, fixes: sqFixes } = reconcileSqueeze(finalReport.shortSqueeze, ctxRaw?.short);
    if (sqFixes.length) {
      console.log(`  [squeeze-실측대조] ${sqFixes.length}건`);
      for (const f of sqFixes) console.log(`    · ${f}`);
    }
    // 산문(topOpportunity)이 인용한 옛 점수도 같이 고친다 — 항목만 고치면 화면에서 숫자가 충돌한다.
    const corrections = [];
    for (const before of finalReport.shortSqueeze) {
      const after = reconciled.find(r => r.ticker === String(before.ticker ?? '').toUpperCase());
      if (after && typeof before.score === 'number' && before.score !== after.score) {
        corrections.push({ ticker: after.ticker, from: before.score, to: after.score });
      }
    }
    finalReport.shortSqueeze = reconciled;
    if (corrections.length && finalReport.topOpportunity) {
      const { text, changed, unresolved } = correctScoreMentions(finalReport.topOpportunity, corrections);
      finalReport.topOpportunity = text;
      for (const c of changed) console.log(`    · ${c}`);
      // 못 고친 인용은 조용히 두지 않는다 — 틀린 근거를 남기느니 문구를 비운다(제거 경로와 같은 관습).
      if (unresolved.length) {
        console.warn(`  [squeeze-실측대조] 산문 미해결 ${unresolved.length}건 → topOpportunity 비움: ${unresolved.join(', ')}`);
        finalReport.topOpportunity = '';
      }
    }
  }
  finalReport.shortSqueeze = await enrichSqueezePostEarnings(finalReport.shortSqueeze, rawEarnings, livePrices, localeArg);

  // 2026-09-18: **첫 등재만 싣는다.** 같은 종목이 매일 다시 실리고 있었다(COIN 226회·MRNA 186회).
  //   5/5~9/17 기록 895건을 등재 시점별로 갈라 이후 20거래일을 재니 —
  //     첫 등재 +27.3%p(이긴비율 85%) · 1~7일차 +4.6%p(52%) · 8~30일 +5.3%p(53%) · 30일 초과 **-11.0%p(11%)**
  //   "스퀴즈 임박" 은 며칠짜리 주장인데 두 달째 같은 말을 하면 그건 예측이 아니다.
  //   오래 빠졌다 다시 잡히면(7일 이상 공백) 새 주장으로 보고 다시 싣는다.
  //   새 종목이 없는 회차에는 이 항목이 빈다 — 없는 주장을 만들어 내는 것보다 낫다.
  try {
    const { keepFreshOnly } = await import('./lib/squeeze-staleness.mjs');
    const sdb = new Database(resolve(ROOT, 'data/flowvium.db'), { readonly: true });
    const hist = sdb.prepare('SELECT captured_at FROM short_squeeze_archive WHERE ticker = ?');
    const historyOf = (t) => hist.all(t).map((r) => Date.parse(r.captured_at)).filter(Number.isFinite);
    const { kept, dropped } = keepFreshOnly(finalReport.shortSqueeze, historyOf);
    sdb.close();
    if (dropped.length) {
      console.log(`  [squeeze] 오래 눌러앉은 ${dropped.length}건 제외: ${dropped.map((d) => `${d.ticker}(${d.days}일)`).join(' · ')}`);
    }
    finalReport.shortSqueeze = kept;
    if (!kept.length) {
      finalReport._squeezeNoFresh = dropped.length > 0;   // 소스가 죽은 것과 구분한다
      console.log('  [squeeze] 이번 회차엔 새로 잡힌 종목이 없다 — 항목을 비운다');
    }
  } catch (e) { console.warn('  ⚠️ squeeze 신규 판정 skip:', e.message); }

  // topOpportunity가 제거된 ticker를 가리키면 비움
  const removedTickers = squeezeBefore.filter(t => !finalReport.shortSqueeze.find(s => s.ticker === t));
  if (removedTickers.some(t => (finalReport.topOpportunity ?? '').includes(t))) {
    const _isEn = !['ko', 'ja', 'zh-CN', 'zh-TW', 'zh'].includes(localeArg);
    finalReport.topOpportunity = finalReport.shortSqueeze[0]
      ? (_isEn ? `${finalReport.shortSqueeze[0].ticker} squeeze opportunity` : `${finalReport.shortSqueeze[0].ticker} squeeze 기회`)
      : '';
  }

  // ── [6/7] 품질 검사 + 저장 ──────────────────────────────────────────────────
  // 최종 포트폴리오 요약 — watch 종목 이유 포함
  const finalBuy   = finalReport.portfolio.filter(p => p.action === 'buy');
  const finalWatch = finalReport.portfolio.filter(p => p.action === 'watch');
  const finalHold  = finalReport.portfolio.filter(p => !['buy', 'watch'].includes(p.action ?? ''));
  console.log(`\n[포트폴리오 최종]`);
  console.log(`  BUY  (${finalBuy.length}): ${finalBuy.map(p => `${p.ticker}(${p.allocation}%)`).join(', ')}`);
  if (finalWatch.length) {
    console.log(`  WATCH(${finalWatch.length}):`);
    for (const p of finalWatch) {
      const reason = p.critiqueNote ?? p.riskNote ?? '이유 없음';
      console.log(`    - ${p.ticker}(${p.allocation}%) → ${reason.slice(0, 80)}`);
    }
  }
  if (finalHold.length) console.log(`  HOLD (${finalHold.length}): ${finalHold.map(p => p.ticker).join(', ')}`);

  console.log('\n[6/7] 품질 게이트 검사...');
  const { ok, issues, score } = qualityCheck(finalReport);
  // 2026-06-17 (사용자 "올리기 前에 미리 문제 해결 못했니"): 발간 前 critical 결함 게이트.
  //   verify-report 가 발간 *직전* 돌지만 결함을 학습루프에만 적재하고 발간은 그대로 진행했음 →
  //   사용자 가시 semantic 결함(valence/회사명·섹터 환각/flow 역전/garble)이 라이브로 나간 뒤 사후 catch.
  //   아래 verify 블록에서 blocklist 결함 감지 시 publishBlockReason 설정 → auto-upload 차단(이전 클린본 유지).
  let publishBlockReason = null;
  // 2026-05-27: SkillOpt 패턴 — quality_score DB persistence (Codex F#3).
  // 매 보고서 score 가 reports.quality_score 컬럼에 적재 → 다음 보고서 prompt 의
  // [Quality Feedback] 섹션에서 활용 (getRecentQualityScores → buildPortfolioPrompt).
  finalReport.qualityScore = score;
  // 항목별 체크 상세 출력
  const checks = [
    ['thesis',            !!(finalReport.thesis?.length > 20)],
    ['macroAnalysis',     !!(finalReport.macroAnalysis?.length > 30)],
    ['technicalAnalysis', !!(finalReport.technicalAnalysis?.length > 15)],
    ['portfolio(≥10)',    (finalReport.portfolio?.length ?? 0) >= 10],
    ['regionStances',     Object.keys(finalReport.regionStances ?? {}).length > 0],
    ['shortSqueeze',      (finalReport.shortSqueeze?.length ?? 0) > 0],
    ['insiderSignals',    (finalReport.insiderSignals?.length ?? 0) > 0],
    ['marketNarrative',   !!(finalReport.marketNarrative?.why)],
    ['hotThemes',         Array.isArray(finalReport.marketNarrative?.hotThemes) && finalReport.marketNarrative.hotThemes.length > 0],
    ['companyChanges',    (finalReport.companyChanges?.length ?? 0) > 0],
    ['stopLossRationale', (finalReport.stopLossRationale?.length ?? 0) > 0],
  ];
  for (const [name, pass] of checks) {
    console.log(`  ${pass ? '✅' : '❌'} ${name}`);
  }
  console.log(`  품질 점수: ${score}/100 ${ok ? '✅ 통과' : '❌ 실패'}`);
  if (issues.length) {
    console.log('  ⚠️  추가 문제:');
    for (const i of issues) console.log(`    - ${i}`);
  }

  // ── Harness: 저장 직전 결함 자동 교정 (route.ts schema 와 동일 규칙) ──
  // audit 결과를 finalReport.harnessAudit 에 보존 — 업로드 후 /admin/logs 추적 가능.
  // livePrices 를 전달해 entryFar50MA 가 시장가 기반으로 재계산할 수 있게 함.
  finalReport.harnessAudit = applyLocalHarness(finalReport, livePrices);
  // 2차 클램프: harness 가 zone 을 덮어쓴 경우 다시 시장가 기준으로 보정 (도달 불가 zone 방지).
  finalReport.portfolio = validateEntryZones(finalReport.portfolio, livePrices);
  // 강제 rotation — 최근 5보고서와 5+ 종목 겹치면 boost-list 종목으로 교체 (투입 전 매도룰 사전심사 포함)
  finalReport.portfolio = await enforceRotation(finalReport.portfolio, livePrices, macroCtx);
  // 구루 분할 매매 ladder 자동 생성 (entry 30/40/30 + exit 33/33/34 + trailing)
  finalReport.portfolio = buildLadders(finalReport.portfolio, livePrices);
  // 2026-05-31: enforceRotation/buildLadders 가 postProcessPortfolio(line 4934) 이후 실행 →
  //   rotation 주입 종목이 meta sector override 를 못 받음 (ALNY "Pharma-biotech" vs meta "pharma-biotech").
  //   verify-report 의 case-sensitive 비교 통과를 위해 최종 저장 직전 sector 를 meta canonical 로 재정규화.
  for (const p of finalReport.portfolio) {
    const m = CANDIDATE_META[p.ticker];
    if (m?.sector && m.sector !== 'Unknown' && p.sector !== m.sector) {
      if (p.sector) console.warn(`  [sector-renorm] ${p.ticker} "${p.sector}" → "${m.sector}" (post-rotation meta override)`);
      p.sector = m.sector;
    }
    // 2026-05-31: sector-keyword mismatch strip (잔여결함 #3). final sector 확정 후,
    //   LLM free-text 필드의 thesis 에서 sector 금지 키워드 포함 clause 제거.
    //   예: NAVER(it services) "건설 수요 증가, 기술적 돌파 | ..." → "건설" clause strip.
    //   verify-report:SECTOR_FORBID 와 단일 source. 기술데이터(' | ' 뒤)는 보존.
    // 2026-06-01: blacklist(forbid) + positive 어휘(mismatchedIndustryTerm) 병행 —
    //   나열 안 한 산업어(바이오 등)도 cross-sector thesis 면 strip. 현대차 "바이오 수요" 사건.
    const sec = (p.sector || '').toLowerCase();
    const forbid = SECTOR_FORBID[sec];
    if (sec) {
      const hasKw = (s) => typeof s === 'string' && ((forbid && forbid.some(kw => s.includes(kw))) || mismatchedIndustryTerm(s, sec) != null);
      // clause 단위 strip — ' | ' 앞 thesis 만 손대고 기술데이터 suffix 는 보존.
      const stripClauses = (str) => {
        const [thesis, ...rest] = str.split(' | ');
        // 2026-06-18: /,\s+/ — 천단위 콤마("495,515") 보존, clause 구분자(", ")만 분할.
        const kept = thesis.split(/,\s+/).filter(c => !hasKw(c));
        let newThesis = kept.join(', ').trim();
        if (!newThesis) newThesis = '기술적 신호 기반 진입';  // thesis 전부 제거되면 fallback
        return [newThesis, ...rest].join(' | ');
      };
      // verify-report 가 검사하는 모든 LLM 텍스트 필드 동일 처리.
      for (const f of ['rationale', 'entryRationale', 'targetRationale', 'fundamentalBasis', 'riskNote']) {
        if (typeof p[f] === 'string' && hasKw(p[f])) {
          const before = p[f];
          p[f] = stripClauses(p[f]);
          if (p[f] !== before) console.warn(`  [sector-kw-strip] ${p.ticker} (${p.sector}) ${f} 금지키워드 clause strip`);
        }
      }
      if (Array.isArray(p.catalysts)) {
        const before = p.catalysts.length;
        p.catalysts = p.catalysts.filter(c => !hasKw(c));
        if (p.catalysts.length !== before) console.warn(`  [sector-kw-strip] ${p.ticker} catalysts ${before}→${p.catalysts.length} (금지키워드 제거)`);
      }
    }
  }
  // 2026-10-25 시장 성적 축소(lib/scorecard applyMarketGate · 근거 lib/scorecard.test.mjs 머리말).
  //   사장님 "이런 전향적 연구 안 하냐" — 다시 잰 성적에서 한국은 6개월 중 5개월 지수 아래·손절 60%. ChatGPT·agy·Claude 셋 다 '한국 손실부터'.
  //   scripts/scorecard.mjs 가 매일 만든 판정(최근 90일 30건+ · 지수 대비 중앙 < 0 · 손절 > 35%)이 '줄임'이면 그 시장 매수를 절반(올림)으로.
  //   빠진 추천은 그림자로 남겨 계속 채점한다(발간 확정 뒤 data/scorecard-shadow.jsonl) — 회복 판정에 쓴다. 성적표가 없거나 48h 넘으면 그대로.
  let _marketGateDropped = [];
  try {
    const scPath = resolve(ROOT, 'data/scorecard.json');
    const sc = existsSync(scPath) ? JSON.parse(readFileSync(scPath, 'utf8')) : null;
    const { applyMarketGate } = await import('./lib/scorecard.mjs');
    const g = applyMarketGate(finalReport.portfolio, sc, { generatedAt: finalReport.generatedAt ?? new Date().toISOString() });
    finalReport.marketGate = g.marketGate;
    if (g.dropped.length) {
      finalReport.portfolio = g.portfolio;
      _marketGateDropped = g.dropped;
      console.log(`  [시장 성적 축소] ${g.dropped.map((d) => d.ticker).join(', ')} 제외(그림자 채점) — ${['us', 'kr'].filter((m) => g.marketGate[m].reduce).map((m) => `${m}: ${g.marketGate[m].reason}`).join(' · ')}`);
    }
  } catch (e) { console.warn(`  [시장 성적 축소] skip: ${e?.message}`); }
  // 2026-05-30 + 2026-06-23: 후처리(harness/validateEntryZones/enforceRotation/buildLadders) 가 portfolio
  //   늘리는 케이스 차단(DB-JSON mismatch fix). 지역무관 총 12 재캡 — saveRecommendations 직전.
  {
    const before = finalReport.portfolio.length;
    if (before > 12) {
      finalReport.portfolio = finalReport.portfolio.slice(0, 12);
      console.log(`  [final-cap] 후처리 후 portfolio ${before}→12 (지역무관 재캡)`);
    }
  }
  // portfolioByMarket 도 cap 후 portfolio 기준으로 재계산
  finalReport.portfolioByMarket = {
    us: finalReport.portfolio.filter(p => !p.ticker?.endsWith('.KS') && !p.ticker?.endsWith('.KQ')),
    kr: finalReport.portfolio.filter(p => p.ticker?.endsWith('.KS') || p.ticker?.endsWith('.KQ')),
  };

  // 2026-06-05: allocation 100 정규화 — *모든 portfolio mutation(cap/rotation/validateEntryZones) 후·
  //   저장 직전* 에 실행해야 cap 이 종목 제거해도 합=100 보장(이전엔 cap 전 실행 → 재깨짐 버그).
  //   LLM 이 합 74 처럼 출력(RULES "sum=100" 위반, verify-report [8] 발견) → 결정론적 스케일.
  {
    // 2026-07-04 (ChatGPT 리뷰 차용): 현금은 "사후 잔여"가 아니라 *정책값* — posture(earlyWarning level)와
    //   적격 종목 수로 target invested 를 먼저 정하고 그 안에서 스케일. thin 은 부실이 아니라 방어 모드로 표현.
    const port = finalReport.portfolio ?? [];
    const sum = port.reduce((s, p) => s + (Number(p.allocation) || 0), 0);
    const n = port.length;
    const posture = finalReport.earlyWarning?.level ?? 'unknown';
    const vetoed = reconciliationLog?.summary?.vetoed ?? 0, evaluated = reconciliationLog?.summary?.evaluated ?? 0;
    const mode = n === 0 ? 'cash_only' : n < 4 ? 'thin_defensive' : n < 7 ? 'selective' : 'normal';
    const postureCap = { low: 100, elevated: 75, high: 55, severe: 35, unknown: 80 }[posture] ?? 80;
    const countCap = n <= 0 ? 0 : n === 1 ? 25 : n === 2 ? 45 : n === 3 ? 60 : n <= 6 ? 80 : 100;
    const target = Math.min(postureCap, countCap);
    finalReport.portfolioConstruction = {
      mode, eligibleCount: n, candidatePoolCount: buyCandidates?.length ?? null,
      vetoRate: evaluated ? +(vetoed / evaluated).toFixed(2) : null,
      postureLevel: posture, targetInvestedPct: target, cashReservePct: 100 - target,
      reason: mode === 'thin_defensive' || mode === 'cash_only' ? '과열/칼받기 veto 후 고확신 후보 부족 — 방어 모드' : null,
    };
    if (n > 0 && mode !== 'normal') {
      // target 으로 비례 스케일 + 단일 캡(방어 모드 20%, selective 25%)
      const maxSingle = mode === 'selective' ? 25 : 20;
      const f = sum > 0 ? target / sum : 0;
      port.forEach((p) => { p.allocation = Math.min(maxSingle, Math.round((Number(p.allocation) || 0) * f)); });
      const invested = port.reduce((s, p) => s + (Number(p.allocation) || 0), 0);
      finalReport.portfolioConstruction.investedPct = invested;
      finalReport.portfolioConstruction.cashReservePct = 100 - invested;
      if (!/현금\s*보유|현금도\s*포지션/.test(String(finalReport.portfolioRiskNote ?? ''))) {
        const cashNote = `방어 모드(${mode}, posture ${posture}): 투자비중 ${invested}%만 권고, 잔여 ${100 - invested}%는 현금 보유(현금도 포지션).`;
        finalReport.portfolioRiskNote = finalReport.portfolioRiskNote ? `${cashNote} ${finalReport.portfolioRiskNote}` : cashNote;
      }
      console.log(`  [후처리] portfolioConstruction=${mode} (posture ${posture}, veto율 ${finalReport.portfolioConstruction.vetoRate ?? '?'}) — 투자 ${invested}% / 현금 ${100 - invested}%, 단일≤${maxSingle}%`);
    } else if (port.length > 0 && sum > 0 && Math.abs(sum - 100) > 1) {
      const f = 100 / sum;
      let acc = 0;
      port.forEach((p, i) => {
        if (i === port.length - 1) p.allocation = Math.max(0, 100 - acc);   // 잔차 흡수 → 정확히 100
        else { p.allocation = Math.round((Number(p.allocation) || 0) * f); acc += p.allocation; }
      });
      console.log(`  [후처리] allocation 정규화 ${sum}% → 100% (${port.length}종목, 저장 직전)`);
    }
  }

  // 2026-06-05: 최종 name 게이트 (writeFileSync 직전 = 절대 마지막) — 중간(dedupedPortfolio 5551)
  //   게이트 후 portfolio 가 6번 재할당(enrichRationales/map/validateEntryZones/enforceRotation/
  //   buildLadders/cap)되고 critique 재머지로 일부 종목(TSLA/TSM)이 LLM 명("TSMC")으로 되돌아오던
  //   사건(2026-06-05 evening). portfolio + companyChanges 둘 다 권위명으로 최종 확정.
  {
    const fixNames = (arr) => {
      let n = 0;
      for (const p of arr ?? []) {
        const tk = p?.ticker?.toUpperCase();
        if (!tk) continue;
        const auth = US_NAME_LOOKUP[tk] ?? KR_NAMES_HARNESS[tk];
        const expected = auth ?? (((!p.name || p.name === p.ticker) && CANDIDATE_META[tk]?.name) || null);
        if (expected && p.name !== expected) { p.name = expected; n++; }
      }
      return n;
    };
    const np = fixNames(finalReport.portfolio);
    const nc = fixNames(finalReport.companyChanges);
    if (np + nc > 0) console.log(`  [name-gate/final] 발간직전 권위명 확정 portfolio ${np} + companyChanges ${nc}`);
  }

  // 2026-06-05: 완전성 게이트 (F23) — buy 종목이 technicalBasis/riskNote 없이 발간되던 사건(TSM).
  //   원인: LLM 이 stockDetail 을 "TSMC" ticker 로 출력 → merge-by-ticker("TSM") miss(이름 TSM↔TSMC
  //   불일치와 동일 뿌리). 빈 필드는 verify [F23] 실패 + UI 공백. grounded 데이터로만 채움(날조 금지):
  //   technicalBasis=signalDigest 실 RSI/MA, riskNote=RSI 과매수/환율/섹터 등 실지표 기반.
  {
    let filled = 0;
    for (const p of finalReport.portfolio ?? []) {
      if (p.action !== 'buy') continue;
      const sig = signalDigest.get(p.ticker);
      if (!p.technicalBasis) {
        p.technicalBasis = sig?.tech || `시장가 기준 보수적 진입 (기술 데이터 제한)`;
        filled++;
      }
      if (!p.riskNote) {
        const rsiM = (sig?.tech || '').match(/RSI\s*(\d+)/);
        const isKr = /\.(KS|KQ)$/.test(p.ticker);
        p.riskNote = (rsiM && +rsiM[1] >= 70) ? `RSI ${rsiM[1]} 과매수 — 단기 되돌림 위험`
          : isKr ? `원화 변동성 + ${p.sector ?? '섹터'} 사이클 노출`
          : `${p.sector ?? '섹터'} 사이클 변동성 + 밸류에이션 부담`;
        filled++;
      }
    }
    if (filled > 0) console.log(`  [completeness-gate] buy 종목 누락 필드 grounded 채움 ${filled}건 (F23)`);
  }

  // 2026-06-06: 최종 IV 주입 — 초기 IV 주입(dedupedPortfolio) 後 enforceRotation/pool-fill 이 추가한
  //   종목(TSLA boost·ULTA pool)이 impliedVol=undefined 였음(유동 옵션주인데 IV 누락, 사용자 지적).
  //   발간 직전 누락분(undefined) 재주입 — 이미 주입된(number/null) 건 skip.
  {
    let n = 0;
    await Promise.all((finalReport.portfolio || []).map(async (p) => {
      if (p.impliedVol !== undefined) return;
      if (!p.ticker || /\.(KS|KQ)$/.test(p.ticker)) { p.impliedVol = null; return; }
      try {
        const iv = await safeFetch(`${SITE}/api/iv/${encodeURIComponent(p.ticker)}`, 8000);
        p.impliedVol = (iv && typeof iv.atmIv30d === 'number') ? Math.round(iv.atmIv30d * 1000) / 10 : null;
        p.ivSkew = (iv && typeof iv.skew25d === 'number') ? Math.round(iv.skew25d * 1000) / 10 : null;
        n++;
      } catch { p.impliedVol = null; }
    }));
    if (n) console.log(`  [IV/final] rotation/pool 추가 종목 IV 재주입 ${n}건`);
  }

  // 2026-06-11: 최종 businessSummary 주입 — [5.5/7] 주입 後 enforceRotation 이 교체 투입한 종목
  //   (BDX/PPL/TSLA 사건: JSON 에 있는데도 발간본 누락)이 빈 채 발간되던 산재-불변식 결함.
  //   name-gate/IV/final 과 같은 발간직전 chokepoint 에서 누락분만 재주입.
  {
    let n = 0;
    for (const p of finalReport.portfolio || []) {
      if (p.businessSummary !== undefined) continue;
      const key = String(p.ticker || '').replace(/\.(KS|KQ)$/, '');
      const b = COMPANY_BUSINESS_JSON[p.ticker] || COMPANY_BUSINESS_JSON[key];
      if (b && (b.products || b.desc)) {
        p.businessSummary = b.products || '';
        p.businessDesc = b.desc || '';
        n++;
      }
    }
    if (n) console.log(`  [business/final] rotation/pool 추가 종목 주력사업 재주입 ${n}건`);
    const noBiz = (finalReport.portfolio || []).filter((p) => !p.businessSummary && !p.businessDesc).map((p) => p.ticker);
    if (noBiz.length) console.warn(`  ⚠️ [business/final] company-business.json 미수록 ${noBiz.length}종: ${noBiz.join(', ')} — build-company-business.mjs CURATED 보강 필요`);
  }

  // 2026-06-12: 레버리지/인버스 ETF 경고 라벨 (추천 허용 + 상품 특성 정직 고지 — 결정론, LLM 무관)
  for (const p of finalReport.portfolio ?? []) {
    if (p.ticker && isLeveragedEtf(p.ticker)) {
      const warn = '⚠️ 레버리지/인버스 ETF — 일일 리밸런싱·선물 롤오버로 장기보유 시 가치소멸, 단기 트레이딩 전용 상품.';
      if (!String(p.riskNote ?? '').includes('레버리지/인버스')) p.riskNote = `${warn} ${p.riskNote ?? ''}`.trim();
      console.log(`  [leveraged-label] ${p.ticker} 경고 라벨 부착`);
    }
  }

  // 2026-06-12: [reconcile/final] 매수∩매도 겹침 최종 게이트 — 경합심사는 rotation 前 실행이라
  //   rotation 투입 종목이 매도룰 cross-exam 을 안 거친 채 양쪽 동시 발간(TSLA buy+tech_dead_cross
  //   sell 사건). 발간직전 겹침을 결정론 재심: 매도 score>=7 → 매수 제거, <7 → 매도 제거(약신호).
  try {
    const sellArr = [...(finalReport.sellRecommendations?.us ?? []), ...(finalReport.sellRecommendations?.kr ?? [])];
    const sellTickers = new Set(sellArr.map((s) => s.ticker));
    const overlap = (finalReport.portfolio ?? []).filter((p) => sellTickers.has(p.ticker)).map((p) => p.ticker);
    if (overlap.length) {
      // 2026-06-14 (ChatGPT P1, Task24): final-overlap 도 micro 포함 전체 매도룰 + 공용 ctx — 종전
      //   fund/tech/guru 만 봐 내부자매도·13F·계약해지·뉴스악재가 최종단계서 우회되던 구멍 봉합.
      const vetoRulesF = (loadSellRules()?.rules ?? []).filter((r) => ['fundamental', 'technical', 'guru', 'micro'].includes(r.category));
      const sigF = await fetchSellSignals(overlap);
      const decisions = [];
      for (const t of overlap) {
        const sig = sigF.get(t) ?? {};
        const pSec = finalReport.portfolio.find((p) => p.ticker === t)?.sector;
        const { hits, total, securityScore, marketScore } = evaluateTickerSellSignals(t, { price: livePrices.get(t)?.price ?? null, sector: pSec, sig, macroCtx, vetoRules: vetoRulesF });
        // 2026-08-20: 거부는 종목 단위 점수로만 (시장 신호 단독 전면금지 방지). 임계값도 단일 상수 참조.
        if (securityScore >= SELL_VETO_THRESHOLD) {
          finalReport.portfolio = finalReport.portfolio.filter((p) => p.ticker !== t);
          decisions.push({ ticker: t, verdict: 'buy-removed', sellScore: total, securityScore, marketScore, hits: hits.map((h) => h.id) });
          console.warn(`  [reconcile/final] ${t} 양쪽 발간 모순 → 매수 제거 (종목 매도 score ${securityScore}≥${SELL_VETO_THRESHOLD}, 시장 ${marketScore} 별도: ${hits.map((h) => h.id).join(',')})`);
        } else {
          for (const side of ['us', 'kr']) {
            if (finalReport.sellRecommendations?.[side]) finalReport.sellRecommendations[side] = finalReport.sellRecommendations[side].filter((s) => s.ticker !== t);
          }
          decisions.push({ ticker: t, verdict: 'sell-removed', sellScore: total, hits: hits.map((x) => x.r.id) });
          console.warn(`  [reconcile/final] ${t} 양쪽 발간 모순 → 매도 제거 (score ${total}<7 약신호, 매수 유지)`);
        }
      }
      if (finalReport.buySellReconciliation) finalReport.buySellReconciliation.finalOverlap = decisions;
    }
  } catch (e) { console.warn(`  [reconcile/final] skip: ${e.message}`); }

  // 2026-06-12: 파생 필드 재파생 — portfolioByMarket 재계산(final-cap)이 reconcile/final 게이트보다
  //   먼저 실행돼, 게이트가 제거한 종목(TSLA)이 파생 필드에 잔존 → UI 가 매수·매도 양쪽 표시한 사건.
  //   모든 portfolio mutation 의 마지막 지점에서 단일 재파생 (산재 불변식 → chokepoint).
  finalReport.portfolioByMarket = {
    us: finalReport.portfolio.filter((p) => !p.ticker?.endsWith('.KS') && !p.ticker?.endsWith('.KQ')),
    kr: finalReport.portfolio.filter((p) => p.ticker?.endsWith('.KS') || p.ticker?.endsWith('.KQ')),
  };

  // 2026-06-12: 반등관찰 신호를 보고서 본문(macroAnalysis)에도 결정론 문장으로 반영 — UI 배너 없이도
  //   사용자가 텍스트에서 확인 가능. LLM 생성 아닌 코드 생성 문장(환각 0).
  if (finalReport.reboundWatch?.level === 'watch' && typeof finalReport.macroAnalysis === 'string') {
    finalReport.macroAnalysis += ` | [반등관찰] ${finalReport.reboundWatch.drivers.join(' · ')} — 과매도 반등 가능성 관찰 구간 (매수 단정 아님)`;
  }

  // 2026-06-06: whitelist validator 최종 게이트 — 모든 portfolio 재할당(rotation/cap) 後 실행해
  //   rotation/pool 추가 종목의 ungrounded 숫자까지 차단(중간 배치 버그 fix).
  {
    const sv = validateGroundedNumbers(finalReport.portfolio, signalDigest, livePrices);
    if (sv) console.log(`  [whitelist-validator/final] ungrounded %·x 숫자 strip ${sv}건 (rotation 포함 전수)`);
  }
  // 2026-06-14 (Task28 D7 step5, ChatGPT P0-4): top-level fundamentalAnalysis 숫자 grounding —
  //   validateGroundedNumbers 는 portfolio 필드만 봐 "기관 매수 28%" 류 top-level 환각이 통과. global
  //   allow-set(macro 지표 + 전 portfolio 실 fin + calib) 외 %/배/건/bp 숫자 strip. macroAnalysis 는
  //   이미 FRED fact-check, technicalAnalysis 는 VIX/yield grounded → fundamentalAnalysis 만 대상(보수적).
  {
    // 2026-06-14: 둥근수(40/50/60/70/100)를 calib 로 전역허용하면 "주가 40% 상승"·"30% 성장" 환각이
    //   통과(ChatGPT calib 거품 경고). ≤25 소규모만 calib, 큰 값은 macro/fin 실값(addN)으로만 허용.
    const allow = new Set([1, 2, 3, 5, 7, 8, 10, 12, 15, 20, 25]);
    const addN = (v) => { const n = parseFloat(String(v).replace(/[^\d.-]/g, '')); if (Number.isFinite(n)) allow.add(Math.round(Math.abs(n) * 10) / 10); };
    for (const i of (ctxRaw?.macro?.indicators ?? [])) addN(i.actual);
    addN(ctxRaw?.fearGreed?.score); addN(ctxRaw?.volatility?.vix);
    for (const p of finalReport.portfolio ?? []) { const f = signalDigest.get(p.ticker)?.fin; if (f) { addN(f.yoy); addN(f.margin); addN(f.roe); addN(f.pe); } }
    const isAllowed = (n) => { const x = Math.abs(parseFloat(n)); if (!Number.isFinite(x)) return true; for (const a of allow) if (Math.abs(x - a) <= Math.max(0.3, a * 0.02)) return true; return false; };
    const fa = finalReport.fundamentalAnalysis;
    if (typeof fa === 'string' && fa) {
      let t = fa;
      for (const m of [...fa.matchAll(/([+-]?\d+\.?\d*)\s*(?:%p|%|배|건|bp)/g)]) {
        if (isAllowed(m[1])) continue;
        const esc = m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        t = t.replace(new RegExp(`[^,，·|]*${esc}\\s*(?:%p|%|배|건|bp)[^,，·|]*`), '');
      }
      t = t.replace(/\s*[,，·|]\s*[,，·|]\s*/g, ', ').replace(/^[\s,，·|]+|[\s,，·|]+$/g, '').replace(/\s{2,}/g, ' ');
      if (t !== fa) { finalReport.fundamentalAnalysis = t; console.log(`  [global-validator] fundamentalAnalysis ungrounded 숫자 strip: "${fa.slice(0, 40)}" → "${t.slice(0, 40)}"`); }
    }
  }

  // 2026-06-23 (사용자: "매수·매도 원칙이 시황 보는 눈에도 적용돼야"): regime 게이트 — 시황 risk-off 면
  //   stance 를 neutral 로 캡(LLM 이 약세장에 'bullish' 못 박게). 개별주 매수 veto 의 매크로 짝 —
  //   시황 read 가 narrative 가 아니라 *deterministic 게이트* 로 작동(과낙관 차단).
  {
    const regimeRiskOff = macroData?.riskLevel === 'high' || (ctxWithCascade?.vix ?? macroCtx?.vix ?? 0) >= 25;
    if (regimeRiskOff && finalReport.stance === 'bullish') {
      finalReport.stance = 'neutral';
      console.log(`  [regime-cap] 시황 risk-off(riskLevel=${macroData?.riskLevel}/VIX=${ctxWithCascade?.vix ?? macroCtx?.vix}) → stance bullish→neutral 캡(약세장 과낙관 차단)`);
    }
  }
  // 2026-06-23 (사각지대 감사 H1, closed loop): sanitize/correctNarrative 가 *조용히* 고치는 LLM 환각
  //   (short squeeze 오역·garble·커브bp·% 자금흐름 등)을 hallucination_history 에 적재하려 교정 전 snapshot.
  //   기존엔 nFix 카운트만 찍고 학습루프 미적재 → 모델이 같은 garble 평생 반복(sanitizer 가 평생 가림).
  const _narrSnap = {
    thesis: finalReport.thesis, macroAnalysis: finalReport.macroAnalysis,
    technicalAnalysis: finalReport.technicalAnalysis, fundamentalAnalysis: finalReport.fundamentalAnalysis,
    topOpportunity: finalReport.topOpportunity,
    'marketNarrative.why': finalReport.marketNarrative?.why,
    'marketNarrative.story': finalReport.marketNarrative?.story,
    'marketNarrative.watch': finalReport.marketNarrative?.watch,
  };
  let narrativeDefectsForLearning = [];
  // 2026-06-16: 내러티브 결정적 corrector (scripts/lib/narrative-fix.mjs — patch-narrative 와 단일 source).
  //   프롬프트 룰로 안 막히는 sticky 기계환각을 실값으로 교정: 커브 bp·오타·라틴·% 자금흐름 +
  //   지수/종목 등락% 실값 대조(환각만 제거, 진짜 등락 보존). 산문 LLM 재작성 없음.
  try {
    const stockChgMap = {};  // 한글명/티커 → 일간등락% (livePrices 기반, 개별종목 등락 환각 대조)
    for (const p of finalReport.portfolio ?? []) {
      const chg = livePrices.get(p.ticker)?.changePct;
      if (chg != null) { stockChgMap[p.ticker] = chg; if (p.koreanName) stockChgMap[p.koreanName] = chg; if (p.name) stockChgMap[p.name] = chg; }
    }
    // 2026-06-19: FedWatch 동결확률 prose 가 "차기 FOMC(날짜)" 를 떨구고 "금리 동결(98%)" 로 압축돼 *어제 끝난
    //   회의* 로 오독되던 사각지대(사용자 지적). 차기 미래 회의 label 을 narrative-fix 에 넘겨 결정론 주입.
    const _fw = ctxWithCascade.fedWatch;
    const _nowMs = Date.now();
    const _nm = _fw?.nextMeeting ?? (_fw?.meetings ?? []).find(m => new Date(m.date).getTime() > _nowMs) ?? null;
    // 2026-07-04: flow contract 백스톱 — proxy-only 인데 유입성 동사 사용 시 교정 + shouldMention 미이행 시
    //   macroAnalysis 결정론 append (thesis 는 불개입 — 히어로 간결성 보호). evidence 는 verify probe 근거로 저장.
    finalReport.flowNarrativeEvidence = flowEvidence;
    // 2026-07-04 (이연 이행): 조건부 진입 감시 — 매수 veto 탈락 후보를 조건과 함께 발간(무언 탈락 사각 제거).
    if (_conditionalWatchPending.length) {
      finalReport.conditionalEntryWatch = [..._conditionalWatchPending];
      console.log(`  [cond-watch] 조건부 진입 감시 ${_conditionalWatchPending.length}종: ${_conditionalWatchPending.map(w => w.ticker).join(', ')}`);
    }
    enforceFlowNarrativeContract(finalReport, flowEvidence);
    // 2026-07-05: KR 수급 방향모순 교정분을 H1 폐루프 적재 — *_sanitized(발간 전 자동교정 관례)라 escalation
    //   게이트는 통과, 다음 prompt anti-pattern inject 로 원천 감소 유도. 임시 마커는 발간 전 제거.
    if (finalReport._krFlowDirFix) {
      narrativeDefectsForLearning.push({
        ticker: 'NARRATIVE', defect_type: 'kr_flow_direction_contradiction_sanitized',
        llm_value: `실측 반대방향 수급 서술 ${finalReport._krFlowDirFix.nFix}필드(${finalReport._krFlowDirFix.log.join(',')})`,
        correct_value: `실측: ${finalReport._krFlowDirFix.claim} — 가격 하락(EWY 등)을 수급 매도로 바꿔 쓰지 말 것`,
        severity: 'high',
      });
      delete finalReport._krFlowDirFix;
    }
    const { nFix, realBp } = correctNarrative(finalReport, { indexMap: ctxWithCascade.indexLevelsMap ?? {}, stockChgMap, fedNextLabel: _nm?.label ?? null });
    if (nFix) console.log(`  [narrative-corrector] 기계환각 교정 ${nFix}필드 (커브bp→${realBp}·오타·라틴·자금흐름%·지수등락 실값대조)`);
    // 2026-07-04 (사용자 "thesis 서술 품질 개선"): ①등락% 주어 귀속 — noon 실증 "1주 -12.1%"(실체 EWY)가
    //   무주어로 KOSPI 급락처럼 읽힘 → capital-flows 실값 유일매치 시 "(EWY·달러 기준)" 주입.
    //   ②thesis↔macroAnalysis 문장 복붙 제거(히어로≠본문 복사) — thesis 보존, macro 쪽 제거.
    try {
      const cap = ctxRaw?.capital ?? {};
      const pctPool = [
        ...(cap.assets ?? []), ...(cap.countryFlow?.countries ?? []),
        ...(cap.sectorPerformance ?? []), ...(cap.factorPerformance ?? []),
      ].filter((e) => e?.ticker && (Number.isFinite(e.ret1w) || Number.isFinite(e.ret4w)))
        .map((e) => ({ ticker: e.ticker, label: e.label, values: [e.ret1w, e.ret4w] }));
      const { nFix: nAttr, log: attrLog } = attributePctSubjects(finalReport, pctPool);
      const { nFix: nDup } = dedupeThesisMacro(finalReport);
      if (nAttr) console.log(`  [thesis-quality] 등락% 주어 귀속 ${nAttr}건: ${attrLog.join(', ')}`);
      if (nDup) console.log(`  [thesis-quality] macroAnalysis 의 thesis 복붙 문장 ${nDup}개 제거`);
      // 2026-07-05: defect_type 에 _sanitized 접미사 — 발간 전 자동교정(attributePctSubjects/dedupe)인데 bare
      //   타입을 써서 verify-report 의 *발간 유출* 검출과 이름이 겹침 → audit "반복환각 ≥5회" escalation 오발
      //   (pct_subject_missing=6 전부 교정분). 2026-07-01 *_sanitized 관례(escalation 제외·추세 가시성 유지) 적용.
      //   유출분(verify-report)은 bare 타입 유지라 진짜 회귀는 여전히 escalate.
      if (nAttr) narrativeDefectsForLearning.push({
        ticker: 'NARRATIVE', defect_type: 'pct_subject_missing_sanitized',
        llm_value: `주어 없는 등락%: ${attrLog.join(', ')}`,
        correct_value: '등락% 인용 시 대상(ETF 티커/지수명/종목명)을 같은 절에 명시 — EWY 등 달러표시 ETF 수익률을 시장 지수처럼 무주어 서술 금지',
        severity: 'medium',
      });
      if (nDup) narrativeDefectsForLearning.push({
        ticker: 'NARRATIVE', defect_type: 'thesis_macro_duplication_sanitized',
        llm_value: `macroAnalysis 문장 ${nDup}개가 thesis 와 사실상 동일(복붙)`,
        correct_value: 'thesis(히어로)와 macroAnalysis 는 같은 사실도 다른 층위로 — thesis 는 동인·긴장 압축, macroAnalysis 는 국면 해석·수치 전개. 문장 재사용 금지',
        severity: 'low',
      });
      // 전용 defect 로 이미 학습 적재 — 아래 garble before→after 루프의 중복 적재 방지(스냅샷 갱신)
      if (nAttr || nDup) { _narrSnap.thesis = finalReport.thesis; _narrSnap.macroAnalysis = finalReport.macroAnalysis; }
    } catch (e) { console.warn(`  [thesis-quality] skip: ${e.message}`); }
    // 2026-06-16 페이지 전수감사: 모든 문자열 필드 garble sanitize(이중부호·orphan원·콘탱고·한자) + BOJ=FOMC 복사 교정
    const { nFix: nSan } = sanitizeReport(finalReport, localeArg);  // localeArg: ja/zh 는 한자 보존, 그 외 한자 차단
    const { nFix: nCB } = fixDuplicateCentralBankEvents(finalReport);
    const nKrName = krTickerToName(finalReport); // 2026-06-17: 내러티브 KR 티커코드 → 회사명 (000660.KS→SK하이닉스)
    // 2026-08-23: 무조건 strip → 실측 대조로 바꿨다. 종전 근거("피드가 절대레벨을 공급 안 함")가
    //   사실이 아니었다 — ^KS11 이 6912.95 를 준다. 같은 파이프라인이 그 값을 프롬프트에 넣고
    //   "그대로 인용하라"고 시켜 놓고, 인용한 값을 후처리가 지우고, 그 삭제를 모델의 환각으로
    //   기록해 다음 프롬프트에 "반복 금지"로 주입했다(주 53건). 맞으면 두고, 틀리면 실측으로 고친다.
    // 발간 게이트(verify-report)가 나중에 같은 기준으로 대조하려면 생성 시점 실측이 보고서에 있어야 한다.
    //   2026-08-24 사고: 후처리만 실측 대조로 바꾸고 게이트는 옛 규칙이라 맞는 값이 환각으로 잡혀
    //   발간이 30시간 막혔다(6회 중 5회). 판정 근거를 보고서에 실어 두 곳이 같은 값을 본다.
    finalReport.indexLevelsAbs = indexLevelsAbs;
    const { fixes: idxFixes } = reconcileReportIndexLevels(finalReport, indexLevelsAbs);
    const nIdx = idxFixes.length;
    if (idxFixes.length) console.log(`  [index-level] 실측 대조 교정 ${idxFixes.length}건: ${idxFixes.slice(0, 3).join(', ')}`);
    if (nSan || nCB || nKrName || nIdx) console.log(`  [sanitize] 전역 문자열 garble ${nSan}건 + 중복중앙은행 ${nCB}건 + KR티커→이름 ${nKrName}건 + 지수레벨 실측대조 ${nIdx}건 교정`);
    // 2026-06-23 (H1 closed loop): snapshot 대비 *실제 바뀐* 필드를 defect 로 변환 — 다음 보고서 prompt
    //   [⚠️ AVOID THESE HALLUCINATIONS] 에 before→after inject → 모델이 garble 자체를 학습(sanitizer 가림 종식).
    const getField = (k) => k.startsWith('marketNarrative.') ? finalReport.marketNarrative?.[k.split('.')[1]] : finalReport[k];
    const _narrSkipped = {};
    for (const [k, before] of Object.entries(_narrSnap)) {
      const after = getField(k);
      if (typeof before === 'string' && before && before !== after) {
        // 2026-08-22: 예전엔 before/after 를 각각 slice(0,80) 했다. 교정은 대개 문장 뒤쪽에서
        //   일어나므로 앞 80자는 서로 같았고, 결과적으로 *멀쩡한 문장*을 가리키며
        //   "이 garble 반복 금지" 를 다음 프롬프트에 주입했다(최근 7일 주입 251회).
        //   실제로 달라진 구간만 담는다 — 그래야 모델이 배울 게 생긴다.
        const d = diffFragment(before, after, { max: 80 });
        // 덧붙이기만 한 변화는 교정이 아니라 보강이다(예: flow-contract 결정론 append).
        //   실측 2026-08-22 저녁: 그걸 "이 garble 반복 금지: 점으로 작용하고 있다." 로 적었다 —
        //   모델에게 고칠 게 없는 걸 가르치는 기록이다.
        // 2026-09-10: 달라졌다고 다 결함이 아니다. 표기 통일(컨탱고→콘탱고)과 실측 대조
        //   (KOSPI 6,900→6,918)까지 "이 garble 반복 금지" 로 주입하고 있었다 —
        //   모니터가 "교정기 상시발동 23/32보고서" 로 잡은 것이 이것이다.
        //   고칠 것 없는 걸 가르치면 프롬프트 자리를 먹고 진짜 결함이 잡음에 묻힌다.
        const kind = d ? classifyNarrativeEdit(d.before, d.after) : 'none';
        if (kind !== 'defect' && kind !== 'none') _narrSkipped[kind] = (_narrSkipped[kind] ?? 0) + 1;
        if (d && d.kind === 'edit' && kind === 'defect') {
          narrativeDefectsForLearning.push({
            ticker: 'NARRATIVE', defect_type: 'narrative_garble_sanitized',
            llm_value: `${k}: "${d.before}"`,
            correct_value: `교정형 "${d.after}" — 이 garble/오역(예 short squeeze→'짧은 매수') 반복 금지`,
            severity: 'low',
          });
        }
      }
    }
    // 조용히 버리지 않는다 — 무엇을 안 배우기로 했는지 남긴다.
    const skipped = Object.entries(_narrSkipped);
    if (skipped.length) {
      console.log(`  [narrative-corrector] 학습 제외 ${skipped.map(([k, n]) => `${k} ${n}건`).join(' · ')}`
        + ' (표기 통일·실측 대조는 모델 잘못이 아니다)');
    }
  } catch (e) { console.warn(`  [narrative-corrector] skip: ${e.message}`); }
  // 2026-07-02: stale riskEvents corrector 의 drop 도 H1 폐루프 적재 — _sanitized(발간 전 자동교정) 관례라
  //   escalation 게이트는 통과하되 byType 추세로 가시화 + 다음 prompt 에 anti-pattern inject(원천 감소 유도).
  for (const e of _staleDroppedEvents) {
    narrativeDefectsForLearning.push({
      ticker: 'EVENT', defect_type: 'stale_event_sanitized',
      llm_value: `${e.event} @${e.date}`,
      correct_value: '보고서일 이후 미래 이벤트만 riskEvents 에 — 이미 발생한 과거 이벤트 금지(corrector 가 drop)',
      severity: 'low',
    });
  }

  // 2026-06-19: 한글 내 로마자 누출(포osi=포지션·인fra=인프라·스queeze=스퀴즈) 자가복구 — sanitizeText 가 못 잡는
  //   *새* latin bleed/garble 을 로컬 vLLM 으로 누출 필드만 재작성. detector(pre-publish gate)만 있고 일반
  //   corrector 가 없어 보고서가 통째 발간 차단되던 사각지대 해소(라이브 stale 방지). 숫자보존·길이·누출감소
  //   검증 통과분만 채택(실패 시 gate 가 계속 차단 — 오염 발행 안 함).
  try {
    const { nFix: nLat, fixed: latFixed, unresolved: latUnres } = await repairLatinBleed(
      finalReport, (p) => callOllama(p, modelArg, 240000, 'latin-repair'), { log: () => {} });
    if (nLat) console.log(`  [latin-repair] 로마자 누출 ${nLat}필드 자가복구: ${latFixed.join(', ')}`);
    if (latUnres.length) console.log(`  [latin-repair] ⚠️ 미해결 ${latUnres.length}필드(gate 가 차단): ${latUnres.join(', ')}`);
  } catch (e) { console.warn(`  [latin-repair] skip: ${e.message}`); }

  // 2026-06-18 (사용자 "왜 이런 사각지대가 아직도 있는지"): sector-keyword strip 을 *절대 마지막*
  //   chokepoint 로 재실행. 기존 strip(8546)은 파이프라인 중간에서 돌지만, 그 後 completeness-gate
  //   (riskNote 빈칸 채움)·leveraged-label·byMarket 재빌드 등이 텍스트를 재주입 → 부적합 키워드가
  //   다시 섞임(000810 삼성화재 riskNote "전력 수요 감소 리스크" 가 strip 우회·발간차단 사건).
  //   추가로 기존 stripClauses 는 ' | ' 첫 clause 만 손대 기술suffix 의 잔여 키워드를 놓쳤음 → 여기선
  //   *모든* ' | ' 세그먼트를 clause 단위로 검사. name-gate/final 과 동일한 "writeFileSync 직전" 패턴.
  {
    let fixed = 0;
    const sanitizeField = (str, sec) => {
      const forbid = SECTOR_FORBID[sec];
      const hasKw = (s) => typeof s === 'string' && ((forbid && forbid.some(kw => s.includes(kw))) || mismatchedIndustryTerm(s, sec) != null);
      // 모든 ' | ' 세그먼트의 모든 clause 를 검사 — 첫 clause 만 보던 구멍 봉합.
      // 2026-06-18: clause 구분자는 ", "(콤마+공백), 천단위 구분자는 ","(공백없음 "495,515").
      //   /,\s*/ 로 split 하면 천단위 콤마까지 쪼개 "₩495, 515" 로 숫자 손상 → /,\s+/ (콤마+공백 1+).
      const cleanedSegs = str.split(' | ').map(seg => {
        const kept = seg.split(/,\s+/).filter(c => !hasKw(c));
        return kept.join(', ').trim();
      }).filter(seg => seg.length > 0);
      let out = cleanedSegs.join(' | ').trim();
      if (!out) out = '기술적 신호 기반 진입';  // 전부 제거되면 fallback (빈칸 → completeness-gate 재오염 방지)
      return out;
    };
    const sanitizeItem = (p) => {
      const sec = (p?.sector || '').toLowerCase();
      if (!sec) return;
      for (const f of ['rationale', 'entryRationale', 'targetRationale', 'fundamentalBasis', 'riskNote', 'technicalBasis', 'critiqueNote']) {
        if (typeof p[f] !== 'string') continue;
        const next = sanitizeField(p[f], sec);
        if (next !== p[f]) { p[f] = next; fixed++; }
      }
      if (Array.isArray(p.catalysts)) {
        const forbid = SECTOR_FORBID[sec];
        const hasKw = (s) => typeof s === 'string' && ((forbid && forbid.some(kw => s.includes(kw))) || mismatchedIndustryTerm(s, sec) != null);
        const before = p.catalysts.length;
        p.catalysts = p.catalysts.filter(c => !hasKw(c));
        if (p.catalysts.length !== before) fixed += before - p.catalysts.length;
      }
    };
    for (const p of finalReport.portfolio ?? []) sanitizeItem(p);
    for (const p of finalReport.portfolioByMarket?.us ?? []) sanitizeItem(p);
    for (const p of finalReport.portfolioByMarket?.kr ?? []) sanitizeItem(p);
    if (fixed > 0) console.log(`  [sector-kw-strip/final] 발간직전 부적합 섹터키워드 ${fixed}건 제거 (strip 우회 재오염 봉합)`);
  }

  // 2026-06-12: 엔진 리뷰 섹션 제거 (사용자 "엔진 리뷰 그냥 넣지 말자 앞으로").
  //   경합심사/rotation-veto/모순 재심 trail 은 콘솔 로그 + buySellReconciliation 필드로 유지.

  if (!existsSync(REPORTS_DIR)) mkdirSync(REPORTS_DIR, { recursive: true });
  const kstDate = getReportKstDate(session);  // midnight 은 발간일(익일)
  const filename = `report-${kstDate}-${session}-${localeArg}.json`;
  const filepath = resolve(REPORTS_DIR, filename);

  // 2026-06-14 (ChatGPT D0-1 차용): **품질 게이트를 DB 적재·학습 루프 이전으로 이동.**
  //   기존엔 qualityCheck ok=false 여도 saveRecommendations/saveSellRecommendations/saveBuyCandidates
  //   /snapshot/verify-report 가 먼저 실행되고 마지막 업로드만 skip → **발간 안 된 불량 보고서가
  //   outcome 평가·tune-rules·hallucination_history 학습 루프에 섞이는 순환오염**. 게이트 실패 시
  //   격리 파일만 남기고 DB 적재·학습·업로드 전부 SKIP (published 만 학습 대상).
  // 2026-06-14 (ChatGPT P0-1 차용): 7624 의 ok 는 *최종 변형 전* 값 — 이후 완전성 fill·whitelist strip·
  //   business/IV 주입·overlap gate 가 보고서를 계속 변형하므로 stale. DB/학습/업로드 직전 **최종 게이트
  //   재계산** → 최종 산출물 기준으로 차단 판정(늦은 변형이 만든 hard issue 도 반영).
  // ── 발간 직전 카드 관문 (2026-09-18) ──────────────────────────────────────
  //   위쪽 card-backfill 은 macroData 를 볼 때 돈다. 그런데 2026-09-18 오후 회차는
  //   **그 백필이 한 번도 안 찍혔는데** 발간본의 fundamentalAnalysis 가 0자였다
  //   (로그 실측: card-backfill 0회 · macro=true). 즉 백필 뒤 어딘가에서 비워졌고,
  //   나는 그 지점을 특정하지 못했다. 그래서 **모든 변형이 끝난 경계**에 관문을 둔다 —
  //   원인이 어디에 있든 여기서는 잡힌다. 사각지대를 쫓는 것보다 경계를 막는 편이 확실하다.
  for (const { field: f, len, min } of emptyCards(finalReport)) {
    console.warn(`  [card-gate] ${f} 가 발간 직전에 비어 있다 (${len}자 < ${min}) — 마지막 재요청`);
    try {
      const ground = [
        finalReport.macroAnalysis && `[거시] ${finalReport.macroAnalysis}`,
        finalReport.technicalAnalysis && `[기술] ${finalReport.technicalAnalysis}`,
        (finalReport.portfolio ?? []).slice(0, 6)
          .map((p) => `${p.name ?? p.ticker}(${p.ticker}) ${String(p.rationale ?? '').slice(0, 120)}`).join('\n'),
      ].filter(Boolean).join('\n');
      const raw = await callOllama(
        `아래 자료만 근거로 "${f}" 한 필드를 ${TARGET_LANG} 서술형 2문장(${min}~260자)으로 써라.`
        + ' 자료에 없는 수치를 지어내지 마라. JSON 만 출력: {"' + f + '":"..."}'
        + `\n\n[자료]\n${ground.slice(0, 3000)}`,
        modelArg, 300000, `card-gate-${f}`);
      const got = parseJson(raw, `card-gate-${f}`)?.[f];
      if (got && String(got).trim().length >= min) {
        finalReport[f] = String(got).trim();
        console.log(`  [card-gate] ${f} ✓ (${finalReport[f].length}자)`);
      } else {
        console.error(`  [card-gate] ${f} 재요청 실패 — 빈 카드로 발간된다. verify 가 결함으로 남긴다`);
      }
    } catch (e) {
      console.error(`  [card-gate] ${f} 재요청 오류: ${String(e?.message).slice(0, 80)}`);
    }
  }

  const finalGate = qualityCheck(finalReport);
  finalReport.qualityScore = finalGate.score;
  if (finalGate.ok !== ok) console.log(`  [최종게이트] 중간 ok=${ok}(score ${score}) → 최종 ok=${finalGate.ok}(score ${finalGate.score}) — 변형 후 재평가`);
  if (!finalGate.ok) {
    const qDir = resolve(REPORTS_DIR, 'quarantine');
    if (!existsSync(qDir)) mkdirSync(qDir, { recursive: true });
    const qPath = resolve(qDir, filename);
    writeFileSync(qPath, JSON.stringify({ ...finalReport, _quarantine: { ts: new Date().toISOString(), issues: finalGate.issues, preGateIssues: issues } }, null, 2), 'utf8');
    console.error(`\n🚫 [발간 차단/최종] 최종 품질 게이트 실패 → DB 적재·학습·업로드 전부 SKIP (순환오염 방지).`);
    console.error(`   최종 issues: ${finalGate.issues.join(' | ')}`);
    console.error(`   격리: reports/quarantine/${filename} (검토용 — 발간·학습 제외)`);
    return;
  }
  writeFileSync(filepath, JSON.stringify(finalReport, null, 2), 'utf8');

  // ── 로컬 SQLite 적재 (data/flowvium.db) — 보고서 + 추천 + 엔드포인트 스냅샷 ──
  // 전향적 추천 평가의 컨텍스트로 사용. 실패해도 보고서 저장 자체는 영향 없음. (품질 ok 일 때만 도달 — 위 게이트.)
  try {
    finalReport.generatedAt = finalReport.generatedAt ?? new Date().toISOString();
    finalReport.session = finalReport.session ?? session;
    finalReport.locale = finalReport.locale ?? localeArg;
    // price_at_gen 적재: portfolio 에 currentPrice 주입 (saveRecommendations 에서 사용)
    for (const p of finalReport.portfolio) {
      if (!p.currentPrice) p.currentPrice = livePrices.get(p.ticker)?.price ?? null;
    }
    const reportId = saveReport(finalReport);
    const recCount = saveRecommendations(finalReport, reportId);
    // 2026-10-25 시장 성적 축소로 뺀 추천 — 발간이 확정된 뒤에만 그림자로 남긴다(lib/scorecard applyMarketGate).
    if (_marketGateDropped.length) {
      try { appendFileSync(resolve(ROOT, 'data/scorecard-shadow.jsonl'), _marketGateDropped.map((d) => JSON.stringify({ ...d, generated_at: finalReport.generatedAt })).join('\n') + '\n'); }
      catch (e) { console.warn('  [시장 성적 축소] 그림자 기록 실패:', e?.message); }
    }
    // 전향연구 shadow 발화 적재 (live 미참여 — eval-shadow-rules 전향평가용)
    try { const nSh = saveShadowHits(reportId, _shadowHitsPending); if (nSh) console.log(`  [shadow] ${nSh}건 적재 (shadow_hits)`); } catch (e) { console.warn('  [shadow] 적재 skip:', e?.message); }
    // 2026-05-29: 매도 추천 적재 — Karpathy pathway 의 source. tune-sell-rules 가 outcome 평가.
    let sellCount = 0;
    try {
      const sellList = [...(finalReport.sellRecommendations?.us ?? []), ...(finalReport.sellRecommendations?.kr ?? [])];
      sellCount = saveSellRecommendations(reportId, finalReport.generatedAt, sellList);
      console.log(`[db] 📤 매도 추천 적재: ${sellCount}건`);
    } catch (e) {
      console.warn(`[db] ⚠️ 매도 추천 적재 실패: ${String(e).slice(0, 100)}`);
    }
    // 2026-06-18: spy_return 자가치유 — closeOutcome('sold') 가 spy_return 미계산 → NULL 누적
    //   (매도 outcome 661행 80% NULL 사건). 발간마다 NULL 행만 idempotent 백필(알파 학습루프 무결성).
    try {
      const { backfillSpyReturn } = await import('./backfill-spy-return.mjs');
      const bf = await backfillSpyReturn({ log: (m) => console.log(`  ${m}`) });
      if (bf.updated > 0) console.log(`[db] 📊 spy_return 백필 ${bf.updated}행 (매도 outcome 벤치마크 자가치유)`);
    } catch (e) {
      console.warn(`[db] ⚠️ spy_return 백필 skip: ${String(e?.message ?? e).slice(0, 80)}`);
    }
    // 2026-05-29: 매수 후보 전량 적재 (LLM 선택 12 외 score top N 까지) — Karpathy source 누락 방지
    let buyCandCount = 0;
    try {
      const selectedTickers = new Set((finalReport.portfolio ?? []).map(p => p.ticker).filter(Boolean));
      buyCandCount = saveBuyCandidates(reportId, finalReport.generatedAt, buyCandidates, selectedTickers);
      console.log(`[db] 🛒 매수 후보 적재: ${buyCandCount}건 (선택=${selectedTickers.size})`);
    } catch (e) {
      console.warn(`[db] ⚠️ 매수 후보 적재 실패: ${String(e).slice(0, 100)}`);
    }
    // 2026-05-29: 뉴스 + macro 시점 스냅샷 적재 (30년 누적 검색 가능)
    let newsCount = 0;
    try {
      newsCount = saveNewsArchive({
        reportId,
        locale: localeArg,
        // 2026-05-30: ctxRaw.cascade (gatherContext line 2665) — 이전엔 newsCascade.articles 참조해서 100% NULL.
        newsArticles: ctxRaw?.cascade ?? ctxRaw?.newsCascade?.articles ?? ctxRaw?.news ?? [],
        supplyChainChanges: finalReport.supplyChainChanges ?? [],
        companyChanges: finalReport.companyChanges ?? [],
      });
      // 2026-06-17: saveMacroSnapshot 는 엔드포인트 스냅샷 저장 *후* 로 이동(line ~8713 이후). 이유: 이 함수의
      //   endpoint_snapshots 폴백(/api/volatility .vix·/api/yield-curve·/api/capital-flows SPY)이 이 보고서의
      //   스냅샷이 아직 안 써진 시점(snapshotAllEndpoints 는 뒤에 실행)에 돌아 항상 빈손 → ctxRaw 가 null 이면
      //   vix/yield/spy 가 null 저장됨(2026-06-17 midnight 사건: 정확도probe 가 our=0 검출). 순서 반대로 하면 폴백 작동.
    } catch (e) {
      console.warn(`[db] ⚠️ news 적재 실패: ${String(e).slice(0, 100)}`);
    }
    // 2026-06-03: 각 archive 를 독립 try/catch 로 격리 — 이전엔 news/macro/domain/fg 가 한 try 라
    //   앞 단계 하나만 throw 해도 saveFearGreedArchive 가 skip 돼 fg_archive 가 5-28 이후 중단됐음.
    try {
      // 숏스퀴즈/실적/insider 시점별 아카이브. companyFinancials=ticker-keyed Map(2026-06-03 문자열 버그 fix).
      saveDomainArchives({
        reportId,
        capturedAt: finalReport.generatedAt,
        shortSqueeze: finalReport.shortSqueeze ?? [],
        companyChanges: finalReport.companyChanges ?? [],
        insiderSignals: finalReport.insiderSignals ?? [],
        companyFinancials: financialsMap,
        livePrices,
      });
    } catch (e) {
      console.warn(`[db] ⚠️ domain archive 적재 실패: ${String(e).slice(0, 100)}`);
    }
    try {
      // F&G 10국가 + asset flow 시점별 아카이브.
      // 2026-06-04: ctxRaw.fearGreed 가 비면(컨텍스트 수집 시 fetch 실패) 조용히 0행 적재돼
      //   fg_archive 적재율 19%로 떨어지던 사각지대 → byCountry 비면 발간 시점 직접 재fetch 폴백.
      let fgResponse = ctxRaw?.fearGreed ?? ctxRaw?.fear_greed;
      let capitalFlowsResponse = ctxRaw?.capital ?? ctxRaw?.capitalFlows;
      const fgEmpty = !(Array.isArray(fgResponse?.byCountry) ? fgResponse.byCountry.length
        : Object.keys(fgResponse?.byCountry ?? {}).length);
      if (fgEmpty) {
        const fresh = await safeFetch(`${SITE}/api/fear-greed`, 12000);
        if (fresh && !fresh.error) { fgResponse = fresh; console.log('[db] fg_archive 폴백 재fetch (ctx 비어있었음)'); }
      }
      if (!(capitalFlowsResponse?.assets?.length)) {
        const freshCap = await safeFetch(`${SITE}/api/capital-flows`, 12000);
        if (freshCap && !freshCap.error) capitalFlowsResponse = freshCap;
      }
      saveFearGreedArchive({ reportId, capturedAt: finalReport.generatedAt, fgResponse, capitalFlowsResponse });
    } catch (e) {
      console.warn(`[db] ⚠️ fear-greed archive 적재 실패: ${String(e).slice(0, 100)}`);
    }
    console.log(`\n[db] 📦 SQLite 적재: report=${reportId} recommendations=${recCount} news=${newsCount}`);
    // 2026-05-29: portfolio ticker 별 company-financials 도 함께 스냅샷
    const portfolioTickers = (finalReport.portfolio ?? []).map(p => p.ticker).filter(Boolean);
    console.log(`[db] 엔드포인트 스냅샷 fetch 시작 (24 + ${portfolioTickers.length} ticker별 실적)...`);
    const snapStart = Date.now();
    const snapResults = await snapshotAllEndpoints(reportId, { portfolioTickers });
    const okCount = snapResults.filter(r => r.ok).length;
    console.log(`[db] ✅ 스냅샷 완료: ${okCount}/${snapResults.length} ok, ${Date.now() - snapStart}ms`);
    // 2026-06-17: macro_snapshot 은 *엔드포인트 스냅샷 저장 후* 적재 — saveMacroSnapshot 의 폴백이 방금 써진
    //   /api/volatility(.vix)·/api/yield-curve·/api/capital-flows(SPY) 를 읽어 ctxRaw 결측 시에도 vix/yield/spy 복구.
    try {
      saveMacroSnapshot({ reportId, capturedAt: finalReport.generatedAt, ctxRaw, macroData });
    } catch (e) {
      console.warn(`[db] ⚠️ macro snapshot 적재 실패: ${String(e).slice(0, 100)}`);
    }
    const failed = snapResults.filter(r => !r.ok).map(r => r.endpoint);
    if (failed.length) console.log(`[db] ⚠️  실패: ${failed.join(', ')}`);

    // 2026-06-12: 보고서 신규 종목 풀페이지 보장 (사용자 "새 종목 잡힐 때마다 풀페이지. KS 도").
    //   프로필: US+KR 전부 — Yahoo assetProfile 이 .KS 도 지원 ("KR 은 DART 커버" 가정은 사업설명
    //   전무로 반증됨, KT&G 사건). 세그먼트(XBRL)는 US 만 (KR 은 DART 파싱 — 차기).
    try {
      const { execFile: efRaw } = await import('child_process');
      const efAsync = (await import('util')).promisify(efRaw);
      const usTickers = portfolioTickers.filter((t) => !/\.(KS|KQ)$/.test(t));
      let profJson = {};
      try { profJson = JSON.parse(readFileSync(resolve(ROOT, 'data/company-profiles.json'), 'utf8')); } catch { /* 미생성 */ }
      const needProfile = portfolioTickers.filter((t) => !profJson[t]);
      const DatabaseCtor = (await import('better-sqlite3')).default;
      const segDb = new DatabaseCtor(resolve(ROOT, 'data/flowvium.db'), { readonly: true });
      const segSet = new Set(segDb.prepare('SELECT ticker FROM company_segments').all().map((r) => r.ticker));
      segDb.close();
      const needSeg = usTickers.filter((t) => !segSet.has(t));
      // 2026-06-18: fullpage 는 saveReport *이후* 실행돼 산출물이 *다음* 보고서용인데, 과거 timeout(profiles
      //   120s + segments 최대 5분)이 *현재 보고서 발행을 블록*해 "발행 안 됨" 체감 + Playwright hang 위험.
      //   → timeout 대폭 단축 + killSignal SIGKILL(Windows 에서 SIGTERM 무시하는 자식 강제종료, 좀비 방지).
      //   bound 초과 시 enrichment 만 포기(non-fatal) — 발행은 지연 없이 진행.
      if (needProfile.length) {
        await efAsync('node', ['scripts/build-company-profiles.mjs', `--tickers=${needProfile.join(',')}`], { timeout: 45000, killSignal: 'SIGKILL', windowsHide: true }).catch((e) => console.warn(`[fullpage] profiles bound 초과/실패(non-fatal): ${String(e?.message).slice(0, 60)}`));
        console.log(`[fullpage] 신규 종목 프로필 수집: ${needProfile.join(', ')}`);
      }
      if (needSeg.length) {
        const segR = await efAsync('node', ['scripts/build-segments-dynamic.mjs', ...needSeg], { timeout: Math.min(120000, Math.max(45000, needSeg.length * 30000)), killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 5 * 1024 * 1024 }).catch((e) => { console.warn(`[fullpage] segments bound 초과/실패(non-fatal): ${String(e?.message).slice(0, 60)}`); return { stdout: '' }; });
        const segOk = ((segR.stdout || '').match(/✓/g) || []).length;
        console.log(`[fullpage] 신규 종목 세그먼트 추출 시도 ${needSeg.length} → 성공 ${segOk} (검증 미통과는 큐레이션/미표시 유지)`);
      }
      if (!needProfile.length && !needSeg.length) console.log('[fullpage] portfolio 전 종목 풀페이지 데이터 보유 ✅');
    } catch (e) {
      console.warn(`[fullpage] ⚠️ 신규 종목 보강 실패 (non-fatal): ${String(e?.message).slice(0, 80)}`);
    }

    // 2026-05-30: Karpathy closed loop — 보고서 발간 직후 verify-report 자동 실행
    //   결함 detect → hallucination_history 적재 → 다음 보고서 prompt 에 anti-pattern inject.
    //   같은 환각 반복 방지 (사용자가 catch 하기 전에 학습).
    try {
      const verifyMod = await import('./verify-report.mjs');
      const { saveHallucinationHistory } = await import('./lib/db.mjs');
      const { defects } = await verifyMod.verifyReport(filepath, { silent: true });
      if (defects.length > 0) {
        const n = saveHallucinationHistory(reportId, defects);
        console.log(`[verify-loop] 🎯 결함 ${defects.length}건 detect → hallucination_history ${n}건 적재 (다음 보고서 prompt 에 inject 예정)`);
        const bySev = defects.reduce((m, d) => { m[d.severity] = (m[d.severity] ?? 0) + 1; return m; }, {});
        console.log(`[verify-loop] 분포: ${Object.entries(bySev).map(([k, v]) => `${k}=${v}`).join(', ')}`);
        // 2026-06-17 발간 前 게이트: 사용자 가시 *semantic* 결함만 차단(숫자 환각은 harness 가 교정·과차단 방지).
        //   valence/flow 역전/return-as-flow/회사명·섹터 환각/라틴·CJK garble = "보고서가 틀린 말을 함" 클래스.
        const PUBLISH_BLOCKING = new Set([
          'flow_valence_contradiction', 'flow_direction_inversion', 'return_as_flow',
          'name_mismatch', 'sector_mismatch', 'sector_keyword_mismatch',
          'latin_garble', 'latin_bleed', 'cjk_bleed',
          // 2026-08-24: 판정 근거가 바뀌었다. '콤마형 지수레벨 = 환각'(피드 미공급 전제)이 아니라
          //   **생성시점 실측과 불일치**일 때만 이 유형이 난다. 확인 불가는 index_value_unverifiable
          //   (low, 비차단) 로 분리했다 — 확인 불가를 차단으로 다루다 발간이 30시간 멈췄다.
          'index_value_fabrication',
        ]);
        const blocking = defects.filter(d => PUBLISH_BLOCKING.has(d.defect_type));
        if (blocking.length > 0) {
          publishBlockReason = `${blocking.length}건 [${[...new Set(blocking.map(d => d.defect_type))].join(', ')}]`;
          console.error(`[pre-publish gate] 🚫 발간 차단 결함 ${publishBlockReason} — 자동 발간 중단(이전 클린본 유지), 학습루프 적재됨`);
        }
      } else {
        console.log(`[verify-loop] ✅ 결함 0건 — 깨끗`);
      }
      // 2026-06-17 (health audit 사각지대 #5): harness 가 *silent 교정*한 LLM 실질오류도 학습루프 적재.
      //   기존: harness 교정→verify 깨끗→0결함→hallucination_history 미적재→다음 prompt anti-pattern 미주입
      //   →모델이 같은 실수 반복(harness 가 평생 같은 걸 고침). harness 가 실제 잡은 *실질* 오류(이름/가격/레벨/
      //   통화/강등 환각)를 defect 로 변환 적재 → 모델이 학습. 기계적 정규화(allocSum 반올림·dedup)는 제외.
      //   defect_type 'harness_*' 접두 → check-stall Karpathy 회귀추세에선 제외(verify-escaped 만 추세 카운트).
      try {
        const hf = finalReport.harnessAudit?.fixes ?? {};
        const TEACH = { krNameMismatch: 'high', usNameMismatch: 'high', companyChangeName: 'high',
          unrealistic52WRange: 'high', targetBullUnrealistic: 'medium', targetBullInverted: 'high',
          stopLossAboveEntry: 'high', currencyMismatch: 'high', bannedDowngrade: 'medium',
          insiderFilingsType: 'medium', actionCritiqueMismatch: 'medium', stopRationaleMismatch: 'low' };
        const harnessDefects = [];
        for (const [cat, sev] of Object.entries(TEACH)) {
          const arr = Array.isArray(hf[cat]) ? hf[cat] : [];
          for (const item of arr.slice(0, 4)) {
            const desc = typeof item === 'string' ? item : JSON.stringify(item).slice(0, 80);
            const tk = (item && typeof item === 'object' && item.ticker) ? String(item.ticker) : 'HARNESS';
            harnessDefects.push({ ticker: tk, defect_type: `harness_${cat}`, llm_value: desc,
              correct_value: `harness 가 자동교정함 — 모델이 ${cat} 패턴 반복하지 말 것`, severity: sev });
          }
        }
        if (harnessDefects.length) {
          saveHallucinationHistory(reportId, harnessDefects);
          console.log(`[verify-loop] 🔧 harness 실질교정 ${harnessDefects.length}건도 학습루프 적재(사각지대#5 — 모델 반복방지)`);
        }
        // 2026-06-23 (H1 closed loop): sanitize/correctNarrative 가 조용히 고친 garble/오역도 학습루프 적재.
        if (Array.isArray(narrativeDefectsForLearning) && narrativeDefectsForLearning.length) {
          saveHallucinationHistory(reportId, narrativeDefectsForLearning.slice(0, 8));
          console.log(`[verify-loop] 🧹 narrative-fix 조용교정 ${narrativeDefectsForLearning.length}건 학습루프 적재(H1 — sanitizer 평생가림 종식)`);
        }
      } catch (e) { console.warn(`[verify-loop] harness 학습적재 실패(비치명): ${String(e).slice(0, 80)}`); }
      // 2026-05-31: cron 후 verify-all 결과 reports/verify-{ts}.json 자동 저장.
      //   사용자: "지금 방법이 최선이니?" — 매 cron 후 종합 dashboard 흔적.
      //   다음 보고서 작성 전 audit-coverage Probe [9] 가 이걸 source 로 학습 추세 추적.
      try {
        const { existsSync, mkdirSync, writeFileSync } = await import('node:fs');
        const verifyDir = resolve(ROOT, 'reports/verify');
        if (!existsSync(verifyDir)) mkdirSync(verifyDir, { recursive: true });
        const verifyResult = {
          reportId,
          generatedAt: finalReport.generatedAt,
          session,
          defectCount: defects.length,
          defects: defects.map(d => ({ ticker: d.ticker, type: d.defect_type, llmValue: d.llm_value, correct: d.correct_value, severity: d.severity })),
        };
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        writeFileSync(resolve(verifyDir, `verify-${ts}.json`), JSON.stringify(verifyResult, null, 2), 'utf8');
        console.log(`[verify-loop] 📋 결과 reports/verify/verify-${ts}.json 저장`);
      } catch (e) {
        console.warn(`[verify-loop] ⚠️ 결과 저장 실패: ${String(e).slice(0, 80)}`);
      }
    } catch (e) {
      console.warn(`[verify-loop] ⚠️ 검증 실패: ${String(e).slice(0, 120)}`);
    }
  } catch (dbErr) {
    console.warn(`[db] ⚠️  SQLite 적재 실패: ${String(dbErr).slice(0, 150)}`);
  }

  console.log(`\n=== 저장 완료 ===`);
  console.log(`파일: reports/${filename}`);
  console.log(`stance: ${finalReport.stance}`);
  console.log(`thesis: ${finalReport.thesis}`);
  console.log(`macro: ${finalReport.macroAnalysis?.slice(0, 80)}`);
  console.log(`portfolio: ${finalReport.portfolio?.map(p => `${p.ticker}(${p.allocation}%)`).join(' ')}`);
  console.log(`sections: portfolio=${finalReport.portfolio?.length}, regionStances=${Object.keys(finalReport.regionStances ?? {}).length}, shortSqueeze=${finalReport.shortSqueeze?.length}, companyChanges=${finalReport.companyChanges?.length}`);

  if (!ok) {
    console.log('\n❌ 품질 불합격 — 자동 업로드 건너뜀.');
    console.log(`   파일을 검토 후: node scripts/generate-report-local.mjs --upload=reports/${filename}`);
    return;
  }

  // 2026-06-17 발간 前 critical 결함 게이트 — 사용자 가시 semantic 결함이면 자동 발간 차단(이전 클린본 유지).
  //   fail-open: publishBlockReason 은 명시적으로 설정될 때만 차단(게이트 로직 throw 시 기본 null=발간 허용).
  if (autoUpload && publishBlockReason) {
    console.error(`\n🚫 발간 차단 (pre-publish gate) — critical 결함 ${publishBlockReason}.`);
    console.error('   이전 세션 클린 보고서 유지. 결함은 hallucination_history 적재 → 다음 보고서 prompt 자동 교정.');
    console.error(`   수동 검토/재발간: node scripts/generate-report-local.mjs --upload=reports/${filename}`);
    return;
  }

  if (autoUpload) {
    console.log('\n--auto-upload 설정됨, 품질 통과 → 업로드 진행...');
    // 2026-05-29: 정시 발간 — target 시간까지 sleep 후 업로드
    await sleepUntilPublishTarget(session);
    await uploadFromFile(filepath);
    // 2026-06-14: 발간 후 자동 시각 캡쳐 (사용자 "발간 후 창 띄워 캡쳐 검증") — reports/preview/latest-<locale>.png.
    //   Claude 가 스팟체크마다 Read 로 육안 검증 → 이상 시 개선·재업로드(C3). best-effort(실패해도 발간 영향 없음).
    try {
      const { spawnSync } = await import('child_process');
      const shot = resolve(ROOT, `reports/preview/latest-${localeArg}.png`);
      const sc = spawnSync(process.execPath, [resolve(ROOT, 'scripts/screenshot-report.mjs'), localeArg, shot], { timeout: 70000, stdio: 'ignore' });
      console.log(existsSync(shot) && !sc.error ? `  [시각 캡쳐] 발간본 → ${shot} (Claude 검증용)` : '  [시각 캡쳐] skip(캡쳐 실패 — 발간엔 영향 없음)');
    } catch (e) { console.warn('  [시각 캡쳐] skip:', e?.message); }
    // 2026-06-16 발행후 라이브 재검(post-publish-recheck)은 2026-07-05 부터 uploadFromFile 내부에서 spawn —
    //   수동 재발간(--upload=)도 빠짐없이 재검되도록 업로드와 불가분으로 이동(여기 중복 spawn 제거).
  } else {
    console.log('\n✅ 생성 완료. 내용 확인 후 업로드:');
    console.log(`   node scripts/generate-report-local.mjs --upload=reports/${filename}`);
    console.log(`   또는 최신 파일: node scripts/generate-report-local.mjs --upload=latest`);
  }
}

// ── Main ─────────────────────────────────────────────────────────────────────
// 2026-05-29: silent failure 차단 — throw 시 exit code 1 (batch 가 [SUCCESS] 오기록 방지).
const onFatal = (e) => {
  console.error('[FATAL]', e?.stack ?? e?.message ?? String(e));
  process.exit(1);
};
// 2026-06-16: main 진입 가드 — 직접 실행(cron)일 때만 main 돌고, import(단위테스트) 시엔 안 돈다.
//   순수 helper(scorePortfolioDraft/scoreSellRationaleDraft/parseEntryMid/buildAdjudicationPrompt)를
//   export 해 검증체계(test-judge.mjs)에서 #3/#5/best-of-N 로직을 단위검증 가능케 함.
const IS_MAIN_MODULE = (() => { try { return resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1] ?? ''); } catch { return false; } })();
if (IS_MAIN_MODULE) {
  // 2026-06-17: 발간 후 process.exit(0) 강제 (좀비 hang fix). 기존엔 generateViaOllama() resolve 후
  //   명시적 종료가 없어, undici(fetch) keep-alive 소켓(vLLM/Yahoo/Upstash 풀)이 event loop 를 살려둬
  //   node 가 종료 안 됨 → wscript→cmd 래퍼가 무한 대기 → 좀비 누적(최대 10h+) + report.log 핸들 점유 →
  //   다음 스케줄 런까지 cascade stall. post-publish-recheck 는 detached+unref 라 독립 생존(영향 없음).
  const done = uploadArg ? uploadFromFile(uploadArg) : generateViaOllama();
  done.then(() => { process.exit(0); }).catch(onFatal);
}
export { scorePortfolioDraft, scoreSellRationaleDraft, parseEntryMid, buildAdjudicationPrompt };
