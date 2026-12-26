# FlowVium — 기능 명세서

> **⚠️ 유지 의무**: 기능 추가·수정·삭제 시 이 파일을 **같은 커밋**에 반드시 업데이트할 것.  
> 규칙 전문 → `CLAUDE.md` 참조  
> **개별 수치 체크리스트** → `METRICS.md` (데이터 포인트별 상태 추적)  
> 최초 작성: 2026-04-19

---

## 목차

1. [내비게이션](#1-내비게이션)
2. [홈 (/)](#2-홈-)
3. [인텔리전스 (/intelligence)](#3-인텔리전스-intelligence)
4. [자금흐름 탐색기 (/explore)](#4-자금흐름-탐색기-explore)
5. [기업 프로필 (/company/ticker)](#5-기업-프로필-companyticker)
6. [기관 신호 (/signals)](#6-기관-신호-signals)
7. [뉴스 갭 분석기 (/news-gap)](#7-뉴스-갭-분석기-news-gap)
8. [인사이더·수급 (/insider)](#8-인사이더수급-insider)
9. [스크리너 (/screener)](#9-스크리너-screener)
10. [숏 인터레스트 (/short)](#10-숏-인터레스트-short)
11. [시장 히트맵 (/heatmap)](#11-시장-히트맵-heatmap)
12. [리더→미드캡 캐스케이드 (/cascade)](#12-리더미드캡-캐스케이드-cascade)
13. [AI 리포트 (/report)](#13-ai-리포트-report)
13b. [지난 추천 성적 (/track-record)](#13b-지난-추천-성적-track-record)
13c. [한국 증시 마감 기록 (/market-close)](#13c-한국-증시-마감-기록-market-close)
14. [비교 분석 (/compare/slug)](#14-비교-분석-compareslug)
15. [OSINT 인텔리전스 (/osint)](#15-osint-인텔리전스-osint)
16. [어드민 로그 (/admin/logs)](#16-어드민-로그-adminlogs)
17. [공유 UI 컴포넌트](#17-공유-ui-컴포넌트)
18. [백엔드·인프라 기능](#18-백엔드인프라-기능)

---

## 1. 내비게이션

**파일**: `src/components/layout/Navbar.tsx`

- 데스크톱·모바일 반응형 메뉴
- **글로벌 검색 오버레이** (단축키: `Cmd/Ctrl+K`)
  - 전체 모니터링 유니버스 **1,338 종목** 실시간 자동완성 (회사명·티커·섹터·i18n명) — `UNIVERSE_SEARCH` (2026-06-03: allCompanies 637 → 1338 확장)
  - 키보드 네비게이션 (↑↓, Enter) → `/company/[ticker]`
- 종목 카운트 라벨: `UNIVERSE_COUNT`(1,338) — 정적 프로필 수(637)가 아닌 실제 모니터링 풀 표시
- 다국어 언어 전환 (16개 언어)

| 메뉴 레이블 | 경로 |
|------------|------|
| AI 리포트 | `/report` |
| 실적 | `/earnings` |
| 인사이더 | `/insider` |
| 히트맵 | `/heatmap` |
| 스크리너 | `/screener` |
| 숏 인터레스트 | `/short` |
| 탐색기 | `/explore` |
| 캐스케이드 | `/cascade` |
| 기관 신호 | `/signals` |
| 뉴스 갭 | `/news-gap` |
| 인텔리전스 | `/intelligence` |
| OSINT | `/osint` |

---

## 2. 홈 (`/`)

**파일**: `src/components/pages/HomePage.tsx`

### 2-1. Hero + 검색
- 회사 검색 인풋 (`HeroSearch`) — 전체 유니버스 **1,338 종목** (`UNIVERSE_SEARCH`), 라벨 "기업 직접 검색 — 1,338개 기업"
- 자동완성 드롭다운 (회사명·티커·섹터·i18n명) → `/company/[ticker]`
- 빠른 이동 버튼: AI 리포트 / 인텔리전스 / 히트맵 (위성 추적 제거 — 2026-06-06, 가상계좌 제거 — 2026-05-08)
- **히어로 CTA 2버튼 (2026-06-18)**: ① "오늘의 AI 추천 종목 보기"(→/report) ② "유튜브 채널 보기"(→ youtube.com/@flowvium, 새 탭, 인라인 SVG 글리프 — lucide-react 에 브랜드 아이콘 없음). 심판엔진 CTA 는 2026-08-28 제거.

### 2-1b. ~~매수·매도 심판엔진 채팅~~ — **2026-08-28 제거**

사용자 요청으로 기능째 삭제. 삭제 대상: `/[locale]/judge`, `/[locale]/share/[id]`,
`/api/judge-chat`(+`/share`), `src/components/JudgeChat.tsx`, `src/lib/judge-engine.ts`.

**보고서 생성은 영향 없다** — 매수/매도 판정 로직은 2026-06-19 에 `src/lib/buy-sell-engine.mjs`
로 통합됐고 `generate-report-local.mjs` 가 그것을 직접 import 한다. 지운 것은 채팅 UI 계층이다.

홈 히어로 그 자리는 유튜브 채널 버튼이 대신한다.

### 2-2. AI 데일리 브리프 위젯
- 타임프레임 탭: `1w` / `4w` / `13w`
- 섹션별 카드 (접기/펼치기):
  - 📊 Market — 시장 트렌드 요약 (섹터 상승/하락, F&G, VIX 레짐, FOMC 확률)
  - 💰 Capital — 자금흐름 인사이트 (국가별 유입/유출, 10Y-2Y 스프레드, NYSE 마진, IG/HY OAS, CPI)
  - 🏢 Company — 기업 이슈 (13F 기관매수, Form 4 내부자, 숏 스퀴즈)
  - 🔍 Signals — 트레이딩 신호 요약 (KOSPI 외국인, 뉴스 캐스케이드)
- AI 폴백 시 실시간 데이터 기반 컨텍스트 자동 생성 (섹터·VIX·신용 스프레드·CPI 포함)
- 리스크 레벨 배지 (Low / Medium / High)
- 생성 메타데이터 (타임스탬프·소스·캐시 여부)

### 2-2b. 실시간 마켓 스냅샷 스트립 (`MarketSnapshot`)
- **그룹 1 (주식·변동성)**: SPY / QQQ / BTC-USD / ^VIX 실시간 가격 + 등락% (4 pill)
- **그룹 2 (매크로)**: 10Y 국채금리(^TNX) / DXY 달러인덱스 / Gold(GC=F) (3 pill, iter34 추가)
- VIX는 컬러 반전 (상승=위험 → 빨강, 하락=안전 → 초록)
- 10Y: `{price}%` 형식 (suffix=%), DXY: 소수점 1자리, Gold: `$` 정수
- **60초 자동 갱신** (`setInterval` + `AbortController` 클린업) ← iter32
- **BREADTH 배지** — S&P 500 상위 50개 기준 상승/하락 종목 수 (advancers↑ / decliners↓), `/api/market-movers` 재활용 ← iter139
- **US Fear & Greed 지수 pill** (F&G, `levelLabels` 색상) ← iter33
- **F&G 30일 스파크라인** — F&G pill 옆 인라인 SVG 추세선 (44×14px) ← iter61
- **매크로 리스크 신호 배지** — RISK: Risk On / Neutral / Risk Off (IG+HY+UMC+금리) ← iter64
- **경제 국면 배지** — CYCLE: Stagflation / Goldilocks / Overheating / Slowdown / Recession (GDP+CPI) ← iter69
- 마운트 시 `/api/batch-prices?tickers=...` 1건 + `/api/fear-greed` 1건 + `/api/macro-indicators` 1건 병렬 fetch (iter158: 7개 개별→1개 배치 최적화)
- 가격 로드 전 표시 안 함 (null guard)

### 2-2c. 다음 실적 발표 스트립 (`UpcomingEarningsStrip`) ← iter134
- `/api/earnings` 호출, 향후 7일 미발표 실적 chip 최대 10개 가로 스크롤
- Pre / After / During 배지 표시; 클릭 → `/company/{ticker}`

### 2-2d. Top Movers 위젯 (`TopMoversWidget`) ← iter136
- `/api/market-movers` 호출, S&P 500 상위 50개 당일 급등·급락 Top 5 각
- Gainers (녹색) · Losers (빨간) 2열, 각 ticker → `/company/{ticker}` 링크
- Redis 15분 캐시 (flowvium:market-movers:v1)

### 2-3. 통계 바
- 10,000+ 투자자 · 137+ 추적 기업 · 16개 섹터 · $48B+ 흐름

### 2-4. 주요 섹터 그리드 (5열)
- 섹터 카드: 아이콘·이름·기업 수 → `/explore/{sector.id}` (18개 섹터)
- **기업 수 동적 계산 (2026-06-13)**: `sectors.ts` 가 `allCompanies` 에서 `c.sector` 별 count — 하드코딩 drift 제거(explore 필터와 동일 기준). technology(NetEase·MSTR/MARA 등)·automotive(HMC/STLA/LI/LKQ) 카드 추가로 orphan 25종목 노출.

### 2-5. 최신 기관 신호 (Top 5)
- 티커·기업명·기관명·액션 아이콘·추정가치·공시일

### 2-6. 기능 소개 그리드 ("Four Lenses")
- 공급망 맵 → `/explore`
- 기관 흐름 신호 → `/signals`
- 리더→미드캡 캐스케이드 → `/cascade`
- 뉴스 갭 분석 → `/news-gap`
- 기업 비교 → `/compare/nvda-vs-amd`

### 2-7. 미니 캐스케이드 그래프 (`MiniGraph`)
- SVG 애니메이션 네트워크 (7 노드: NVDA·TSM·MSFT·AMD·SMCI·GOOGL·ASML)
- 순차 점등 + 연결선 애니메이션

### 2-8. 이메일 CTA + 법적 고지

### 2-9. 라이브 업데이트 피드 (`/api/latest-updates`, iter155+)

**API**: `GET /api/latest-updates` — 여러 소스 통합, Redis 15분 캐시  
**타입**: `fear` · `flow` · `macro` · `fed` · `news` · `newsgap` · `signal` · `market` · `newsgap`

- **Fear & Greed** (최대 3개): US + 전일 대비 5pt↑↓ 국가 상위 2개
- **Capital Flows** (최대 3개): 1W 등락 상위 자산
- **Macro Indicators** (최대 4개): beat/miss 우선 정렬, 30일 이내 릴리즈
- **FedWatch** (1개): 다음 FOMC 회의 확률
- **News Cascade** (최대 5개): 오늘+3일 내 AI 분석 기사
- **News Gap / 기관 보유** (최대 2개/기업): new/increased/reduced action (iter159 버그수정)
- **Institutional Signals** (최대 10개): 최신 13F (iter159: 30→10 상한 축소)
- **Market Movers** (최대 6개): Redis `market-movers:v1` — S&P 500 상위 3 gainers + 3 losers (iter156)
- **Economic Calendar** (최대 4개): 정적 캘린더 high/medium 이벤트, "Today/Tomorrow/In Nd" 긴급 라벨 (iter157)
- 혼합 정렬: `sortTime` desc + 동일 타입 연속 최대 2개 제한 (`interleaveByTimeWithTypeCap`)
- update-all stage 1에서 사전 워밍 (market-movers·sector-pe 포함, iter156·157)

---

## 3. 인텔리전스 (`/intelligence`)

**파일**: `src/components/pages/IntelligencePage.tsx`  
**탭**: `capital` | `macro` | `flows` | `fear-greed` | `credit` | `narratives` | `news` | `cot`

---

### 탭 1: 자금 흐름 지도 (`capital`)
**컴포넌트**: `CapitalFlowsTab`  
**데이터**: `/api/capital-flows`

- 마감 종가 보충(2026-12-08): Nasdaq 일봉이 마감 뒤 몇 시간 늦게 실리면 quote/info 의 'Closed at … 4:00 PM ET' 종가로 마지막 봉을 채운다(`topUpLatestClose`, lib `period-return` parseNasdaqClose/appendClose). 12/5 정오 EWY 1주 +20.13%(12/3 종가) 재발 방지.
- 타임프레임 셀렉터: `1w` / `4w` / `13w`
  - 2026-12-01: 1w/4w/13w 는 **달력 7·28·91일** 전 이하 마지막 종가 기준(휴장 주간 5봉 ≠ 1주). 응답에 `asOf`(가격 기준일)·`staleTickers`(기준일보다 늦은 종목)·`periodBasis` — 리포트 자금흐름 줄에 기준일을 붙인다
- **자산 클래스별 수익률 테이블**
  - 컬럼: 자산명·플래그·1w·4w·13w 수익률
  - 그룹: equity / bonds / alts / commodities / currency
  - **유입/유출 상위 행 인라인 스파크라인** (26일 가격 추이) ← iter65
- **플로우 강도 패널** (`FlowIntensityPanel`)
  - 뷰 전환: `compare` (자산 비교) / `cascade` (로테이션)
  - 상위 유입 5개 자산 / 상위 유출 5개 자산
  - 그룹 평균 수익률 비교표
- **국가별 ETF 수익률** (12개국)
  - 국가 로테이션 상위 4쌍 (확산폭·모멘텀: accelerating/holding/fading)
- **스마트베타 팩터 성과** (6개 팩터 ETF)
  - MTUM(모멘텀) · QUAL(퀄리티) · VLUE(가치) · USMV(저변동성) · IVW(성장) · IVE(블렌드)
  - 1w/4w/13w 수익률 비교 + ReturnBar 시각화
- **미국 섹터 로테이션** (11개 SPDR 섹터 ETF)
  - XLK/XLF/XLE/XLV/XLI/XLB/XLY/XLP/XLU/XLRE/XLC
  - 최강·최약 섹터 하이라이트 + 전체 ReturnBar 정렬 목록
- **금 vs 달러 신호** (3개 타임프레임)
- **원자재 선물 커브** (`/api/commodity-curve`)
  - WTI 원유: 7개월 선물 커브 (CLx.NYM), 컨탱고/백워데이션 자동 판정
  - Gold: 5개월 선물 커브 (GCx.CMX), slope % 표시
  - 막대 차트로 커브 형태 시각화
- **AI 자금흐름 분석 패널** (`FlowAnalysisPanel`)
  - EXAONE vLLM → GROQ → Qwen 2.5 72B → Claude Haiku → Gemini 폴백
  - 국가별 유입/유출 원인·리스크 분석
  - 핵심 테마(mainTheme) + 주목 포인트(keyWatchpoints)

---

### 탭 2: 매크로 지표 (`macro`)
**컴포넌트**: `MacroIndicatorsTab`  
**데이터**: `/api/macro-indicators` (FRED CSV + FRED API)

- API `source` 필드로 FRED live / static fallback을 구분하고, static fallback 시 `staticAsOf` 기준일 노란 배너와 지표 카드별 스냅샷 배지를 표시.
- **국채 수익률 곡선** (1M~30Y, 9 포인트)
  - 역전 여부 + 10Y-2Y 스프레드
- **Fed Watch 섹션** (`FedWatchSection`)
  - 데이터: `/api/fedwatch` (CME)
  - 현재 기준금리 + 연말 예상금리
  - 월별 인상/동결/인하 확률 바 (Hold · Cut25 · Cut50 · Cut75 · Hike)
- **섹터별 밸류에이션** (`SectorPESection`)
  - 데이터: `/api/sector-pe` (Yahoo Finance v8 no-auth, 4h Redis)
  - 11개 SPDR 섹터 ETF (XLK/XLF/XLE/XLV/XLY/XLP/XLI/XLB/XLRE/XLU/XLC)
  - 가격 · 등락률 · YTD 수익률 · 52주 고저 테이블 (P/E·배당 필드 null — crumb 불가)
- **주요 매크로 이벤트 캘린더** (`EconCalendarSection`, iter35 신설 → iter131 live 업그레이드)
  - **Live 데이터**: `/api/economic-calendar` (Finnhub `/calendar/economic`, Redis 4h) — 실제값·예상치·이전값 표시
  - 정적 fallback: `src/data/econ-calendar.ts` (FOMC/GDP/NFP/CPI/PPI/PCE/PMI/Retail, 2026-2027)
  - LIVE/Static 배지 구분, 새로고침 버튼
  - 오늘부터 14일 범위, high/medium impact 필터, 날짜별 그룹, D-N 카운트다운 chip
  - Impact 3단계 (high=빨강/medium=노랑/low=회색), 발표시간 ET 표시
- **매크로 리스크 신호 카드** (3단계: Risk-On / Neutral / Risk-Off) ← iter59
  - IG OAS(< 1.0%) + HY OAS(< 3.5%) + UMCSENT(> 60) + 금리 정상 → Risk-On
  - 어느 하나 위반 시 Neutral, 임계값 초과(IG>1.5%/HY>5%/UMC<50/금리역전) → Risk-Off
- **매크로 지표 카드** (13개, 접기/펼치기) ← iter58: IG/HY OAS 신용 스프레드 추가
  - CPI · PCE(Core) · NFP · FOMC · GDP · ISM PMI · 소매판매 · PPI · 실업률 · 신규 실업수당 (주간) · 소비자심리지수 · IG OAS · HY OAS
  - 실제치 / 예상치 / 이전치 / Surprise 배지 (beat/miss/inline/pending)
  - **이전값 대비 delta 표시** (색상: 인플레↑ 빨강, 고용↑ 초록 등 방향별) ← iter63
  - **FOMC·GDP static fallback 갱신** — fomc(4.5→3.75, forecast/previous 동기화), gdp Q1(0.5%) ← iter66
  - **CPI static 수정 + PPI 시리즈 교체** ← iter79: static CPI 2.4%→3.3%(Feb→Mar 혼동 수정), PPI PPIACO→WPSFD49207(BLS 최종수요 기준)
  - 매파(hawkish) / 비둘기(dovish) 영향 레이블
  - **캐스케이드 체인**: 자산별 방향·강도·이유 (3~5개 항목)
  - "쉬운 설명" 토글 (Laymen 모드)

---

### 탭 3: 머니 흐름 (`flows`)
**데이터**: `/api/signals` (SEC 13F 기관 포지션) + `/api/capital-flows` (ETF sectorPerformance)

- 스마트 머니 **유입 섹터** 랭킹 (`MoneyFlowRow`) — 탭 진입 시 ETF 실시간 데이터로 자동 갱신 (LIVE 뱃지)
- 스마트 머니 **이탈 섹터** 랭킹 — `deriveSectorFlows()`: ret4w 기반 방향·강도·signal 자동 계산
- 정적 데이터 fallback (capital-flows fetch 전 또는 실패 시)
- 데이터 출처 안내 (매일 새벽 3시 자동 업데이트)

---

### 탭 4: Fear & Greed (`fear-greed`)
**데이터**: `/api/fear-greed` (CNN 방식 + Yahoo Finance)

- **국가별 Fear & Greed** 게이지 카드 (`FearGreedCard`)
  - 반원형 게이지 (0 = 극단적 공포, 100 = 극단적 탐욕)
  - 색상 구간: 극공포(빨강) → 공포 → 중립 → 탐욕 → 극탐욕(초록)
  - **US 한정 30일 스파클라인** (CNN `fear_and_greed_historical` 마지막 30 포인트, 캐시 키 v6) ← iter57
- **자산별 Fear & Greed** 게이지 카드
  - 섹터·자산 클래스별 시장 심리 지수
- 마지막 업데이트 시각 + 데이터 소스 표시

---

### 탭 5: 신용잔고 (`credit`)
**컴포넌트**: `CreditBalanceTab`  
**데이터**: `/api/credit-balance` (KRX MDCSTAT03701 / BOK ECOS / static-estimated fallback)

- **글로벌 스냅샷** (총 신용잔고 $B · GDP 대비 % · YoY 변화)
- **국가 셀렉터** (미국·한국·일본·대만 등)
- **뷰 모드 전환**: `balance` (잔고) / `gdpRatio` (GDP 비율)
- 선택 국가 상세: 현재값·GDP% · YoY 변화 · 장기 차트
- **국가 비교 테이블** (전체 국가 잔고·GDP%·YoY)
- "쉬운 설명" 토글
- ****:  배열 기반 동적 계산 (정적 하드코딩 아님)
- **** (low/medium/high/extreme):  기반 동적 계산 → 게이지 마커와 배지 항상 일치
- ****:  마지막 두 항목 gdpRatio 차이로 동적 계산
- Redis live 오버레이 시 historical 마지막 포인트도 갱신 → 라이브 값 기반 percentile 재계산

---

### 탭 6: 매크로 테마 (`narratives`)
**컴포넌트**: `NarrativesTab`
**데이터**: `/data/macro-narratives` (8개 구조적 테마 정의 — 시간불변, 정적 정당) + `/api/narratives` (라이브 intensity overlay)

- **NarrativeCard** 그리드 (카테고리별)
  - 테마명·카테고리 배지·설명·관련 티커 링크
  - **라이브 intensity 배지** (2026-06-05): 각 테마의 현재 강도(0-100) + direction(heating/cooling/neutral)
    — relatedTickers 평균 모멘텀(stooq 배치) + relatedSectors ret4w(capital-flows) 로 산출, intensity 바 + topMovers
  - `/api/narratives` source=live\|static + liveCount, Redis 4h 캐시; 헤더가 약속만 하고 미구현이던 동적 레이어 구현

---

### 탭 7: 뉴스 Cascade (`news`)
**컴포넌트**: `NewsCascadeTab`  
**데이터**: `/api/news-cascade`

- RSS 피드 헤드라인 (US/글로벌: MarketWatch · Investing.com · WSJ · Seeking Alpha · Yahoo · Reuters)
  + **국가별 네이티브 (2026-06-05)**: 🇰🇷 연합뉴스·한국경제·매일경제 · 🇯🇵 Yahoo Japan · 🇨🇳 SCMP
  — **region 쿼터 선택** (KR 3 / JP 1 / CN 1 / 나머지 US, 총 12) 으로 각 국가 뉴스 보장 (이전 US 영어만)
- AI 분석 기사 카드:
  - 제목·소스·날짜·감성 배지(bullish/bearish/neutral)·중요도 닷
  - 캐스케이드 자산 필 (방향 화살표 ↑↓)
  - 펼치기: 전체 캐스케이드·강도·이유·타임프레임

### 탭 8: CFTC COT 포지션 (`cot`)
**컴포넌트**: `CotTab`  
**데이터**: `/api/cot-positions`

- CFTC Commitments of Traders (COT) Legacy Futures-Only 보고서
- 소스: `https://www.cftc.gov/dea/newcot/FinFutWk.txt` (매주 금요일 발표)
- 7개 시장: E-mini S&P 500 · Nasdaq-100 · 10Y T-Note · 2Y T-Note · EUR/USD · JPY · VIX
- 컬럼: 시장명 · 순포지션(롱−숏) · OI 대비 % · 주간 변화(md 이상) · 방향 바 · 심리 배지(강세/중립/약세)
- 심리 기준: netPctOI > +15% = 강세, < −15% = 약세
- Redis 캐시 4h

---

## 4. 자금흐름 탐색기 (`/explore`)

**파일**: `src/components/pages/ExplorePage.tsx`

### 4-1. 인터랙티브 포스 그래프
- 라이브러리: `react-force-graph-2d`
- 섹터 필터 (Semiconductors · AI-Cloud · EV-Battery · Defense · Pharma-Biotech)
- 시가총액 필터 (Titan / Mega / Large / Mid / Small)
- 회사명·티커 검색

### 4-2. 노드 클릭 사이드 패널
- 티커 배지·섹터 배지·시가총액·역할 배지
- 번역된 회사 설명
- 제품 리스트 + 매출 비중 %
- **매출 파이 차트** (Recharts)
- 연관 기업 (최대 6개, 관계 유형: supplier / customer / partner / competitor)
- 버튼: "프로필 보기" → `/company/[ticker]` / "캐스케이드 보기" → `/cascade`

### 4-3. 기업 카드 그리드 (그래프 하단)
- 아이콘·이름·티커·시가총액 레이블 (1~4열 반응형)

---

## 5. 기업 프로필 (`/company/[ticker]`)

**파일**: `src/components/pages/CompanyPage.tsx`

### 5-0. KR(.KS/.KQ) 종목 페이지 (2026-06-03 — 전면 동적화)
KR 종목은 US 정적 프로필(allCompanies)에 없어 라이브 데이터로만 구성 (정적 하드코딩 금지 원칙):
- **사업 개요**: `/api/company-desc` 동적 생성 (DART grounded + Ollama, 45d 캐시, 환각방지)
- **기업 정보**: DART company.json 라이브 — 영문명·대표·설립일·본사·홈페이지
- **재무 (DART)**: 매출/영업익/순익/ROE/총자산/자본/부채/순이익률/부채비율 + 2년 매출추이 (조/억 표기)
- **90일 주가 차트**(Naver) · **애널리스트 목표가**(KRW) · **관련 종목**(peer)
- **공급망 관계**(2026-06-04): `src/data/kr-supply-chain.ts` 큐레이션 — 주요 KR 종목(삼성/SK하이닉스/현대/기아/POSCO/LG화학·에너지/네이버/카카오 등) 공급사·고객사·파트너·경쟁사. 구조 데이터(공개 사실, 환각 0) — US `company.relationships`와 동일 성격. .KS/US 티커 있으면 /company 링크.
- **사업 부문별 매출**(2026-06-04): 사업보고서 부문 비중(%) 바차트 — 가용 종목 한정. 구조 데이터.
- 한계: 큐레이션이라 주요 ~12종목 커버(나머지는 미표시). DART 미제공 정량 세부(EPS·분기매출)는 미생성.

### 5-0b. US 폴백(미큐레이션) 종목 페이지 보강 (2026-06-12 — "WDAY 부실" 전수조사 후속)
전수조사: US 873 중 329종(38%)이 companies-batch 미수록 → minimal 폴백, 그중 316종은 사업설명도 없었음.
- **기업 프로필 카드**: `data/company-profiles.json` (build-company-profiles.mjs — Yahoo assetProfile 사실 데이터) — 섹터·업종·직원수·웹사이트·사업요약(`<T>` 번역). LLM 생성 아님.
- **실제 회사명 헤더**: ticker 대신 Yahoo longName/company-names.json (이전엔 "WDAY" 그대로 표시)
- **사업 개요 라벨 fix**: US 는 "AI 요약 (SEC 기업정보 기반)" (이전 DART 오표기)
- `/api/company-business/[ticker]` 응답에 `name` + `profile` 필드 추가
- **재무 심화 풀 패리티 (2026-06-12 "전부 풀 페이지")**: 폴백도 8 KPI(매출·영업익·순익·EPS·마진·ROE·ROA·부채비율) + 연간 추이 BarChart + 대차대조표/현금흐름 — SEC XBRL 동일 데이터, 이전엔 2칸만 렌더
- **매출 구성 도넛 (검증형 동적)**: DB company_segments(10-K Σ검증 통과분) 있으면 도넛+테이블+as-of 렌더 — 벌크 sweep 으로 coverage 성장 중. 검증 미통과 종목은 미표시(가짜 % 금지)

### 5-0c. 종목 시그널 통합 카드 (2026-06-13 — "각 1338개 종목 page에 UOA·버스트·공급계약·수주잔고 다 있어야")
전 1338 종목(static + live-only 폴백 양쪽 렌더 경로)에 노출. `/api/company-signals/[ticker]` (전부 무료·결정론, 보고서 엔진과 동일 소스):
- **비정상 옵션 활동 (UOA)**: Redis `flowvium:iv:v1` unusual[] (콜/풋·strike·만기·Vol/OI·프리미엄) 상위 3건
- **거래량 버스트**: Yahoo 5분봉 라이브 — 평균 4배+ & notional $3M+ 최대 이상치 (방향·금액·시각)
- **공급계약 영향도 (US+KR)**: Redis `supply-chain-signals:v1` ticker 필터 — 수주/실주·요약·금액(₩)·매출대비%·일자. 존재가 아닌 **영향도(매출%)** 표기. **2026-06-14: 💡파급분석(whyMatters) 결정론 추가** — contractRevenuePct materiality 기반(초대형/유의미/통상/경미 + 일회성·고객집중 리스크), summary materiality-led 로 반복 prefix 제거(audit ❌→통과). **US 경로 재구축(2026-06-14)**: 종전 EFTS 전문검색 q="ticker" 가 ticker 를 *언급*한 무관 제출자(garbage)를 반환 → SEC submissions API(회사 CIK 별 제출목록, `MONITOR_US_TICKERS` 34개)로 교체. 8-K Item 1.01 중 차입/신용약정(2.03 동반) 제외, 순수 사업계약만. conviction(66)이 dart(82-92)·cascade(70)보다 낮아 묻히던 문제 → 라우트·생성기 양쪽 sec-8k 슬롯 보장(쿼터 4/3). US 엔 KR DART 수주공시 등가물 부재 → 본질적 희소(없으면 빈 게 정직)
- **수주잔고 (US)**: `data/backlog.json` SEC RPO 레벨 + YoY%. KR 은 표준 수주잔고 공시 부재 → 신규 공급계약으로 대체 표기(backlogNote)
- i18n `company.signals*` 16언어

### 5-1. 헤더
- 기업명·티커·역할 배지·번역 설명
- **실시간 주가·일간 변화%·거래량·당일/52주 범위** (`/api/stock-price/[ticker]`, Yahoo Finance v8, 15min 캐시)
  - 장전(PRE)/장후(POST) 마켓 상태 표시
  - 거래량(Vol), 당일 범위(Day), 52주 범위(52W) 표시 (iter122)
- **시가총액 band 분류** (`/api/market-caps?ticker=X`, 정적 band 분류, Yahoo v7 crumb 실패로 live 제거)
- **90일 주가 추이 차트** (`/api/price-history?ticker=X&days=90`, Yahoo Finance v8, 1h 캐시)
  - 90일 수익률(%) + 미니 LineChart (recharts)
- 공유 버튼·비교 링크
- **터미널 뷰 토글** (`SupplyChainMap` ASCII 네트워크)

### 5-2. 메인 컬럼

#### 제품 & 매출
- 수평 바 차트 (제품별)
- 도넛 파이 차트 — **동적 우선 (2026-06-12)**: DB company_segments(10-K 검증형 동적 추출) 있으면 동적 % + "SEC 10-K {asOf} 동적 추출" 배지, 없으면 정적 큐레이션 % + "비중% 큐레이션" 표기
- **매출 세그먼트 테이블** (행 펼치기 지원)
  - 세그먼트명·금액·비중·바·주요 고객

#### 재무 심화 (Bloomberg FI 갭 해소)
**데이터**: `/api/company-financials/[ticker]` (SEC XBRL 무키, 24h 캐시 · 12/25 SEC 호출은 모두 lib/sec-slot 차례를 지난다(1초 7번) · 잠시 못 받으면 503, 없는 회사만 404)

- KPI 그리드 8항목: 매출·영업이익·순이익·EPS / 영업이익률·ROE·ROA·부채비율
- 5개년 매출+순이익 추이 BarChart
- 대차대조표 (자산·부채·자기자본)
- 현금흐름표 (영업·투자·재무)
- 투자·주주환원 (R&D·CapEx·자사주·배당)

#### R&D 파이프라인
- 단계 배지 (Research / Development / Validation / Commercial)
- 프로젝트명·설명·목표일·예산

#### 공급망 관계
- 그룹: Suppliers / Customers / Competitors / Partners
- 연관 기업 카드 + 링크

#### 매크로·시장 맥락
- 섹터 페이즈·핵심 데이터 그리드
- **Tailwinds** (↑ 녹색) / **Headwinds** (↓ 빨강)
- 다음 촉매제 (pill)

#### 공급망 이슈
- 업데이트 카드: 영향도(high/medium/low)·유형 배지 (disruption / expansion / partnership / risk / opportunity)

#### 기관 신호 테이블
- 기관명·액션·가치·분기·공시일

#### 기관 보유 현황 (13F)
- 기관명·변화 유형·보유% · 이전% · 주식수·가치·SEC 링크
- 총 기관 보유 합산 표시

#### 최신 뉴스 + AI 요약 (신규)
- `/api/company-news?ticker=` — Yahoo Finance RSS 최신 8개 헤드라인
- EXAONE AI가 상위 5개 뉴스를 한국어로 2-3문장 요약
- 30분 메모리 캐시 + CDN s-maxage=1440 (ticker별 URL 캐시), 마운트 시 자동 로드

#### AI 분석
- 온디맨드 생성 버튼
- 공급망 투자 분석 텍스트 (vLLM → Gemini)

#### 관련 매크로 테마
- 테마 카드 (인텔리전스 페이지 링크)

### 5-3. 사이드바

| 카드 | 표시 내용 |
|------|----------|
| 기업 정보 | 본사·설립연도·직원수·웹사이트 |
| 뉴스 갭 스코어 | Gap Score · IB 활동 점수 · 미디어 커버리지 점수 |
| 캐스케이드 포지션 | 역할(leader/follower/mid/small) · 다음 티어까지 딜레이 |
| 관련주 추천 | Yahoo v6 추천 5개 · 라이브 주가·등락% · CompanyPage 링크 (`/api/company-recs/[ticker]`) |
| 애널리스트 컨센서스 | 평균·고·저 목표가 · 상승여력 % · Buy/Hold/Sell 분포 바 · 총 애널리스트 수 (`/api/analyst-target/[ticker]`) |
| 섹터 현황 | 섹터명·페이즈·핵심 데이터·테마·촉매제 |

---

## 6. 기관 신호 (`/signals`)

**파일**: `src/components/pages/SignalsPage.tsx`  
**데이터**: `/api/signals`

### 6-1. 헤더
- Live / Cached / Static 상태 배지
- 업데이트 시각·업데이트 종목 수

### 6-2. 필터
- 섹터 드롭다운
- 액션 드롭다운 (accumulating / reducing / new_position / exit)
- 정렬: 날짜 / 가치 / 갭스코어

### 6-3. 분석 카드 (1~3열 반응형)
- **섹터별 활동 차트** (수평 바, Recharts)
  - 매집(녹색) vs 감소(빨강) 카운트
- **상위 기관 랭킹** (2열 배지 목록)

### 6-4. 신호 테이블
- 컬럼: 티커·기업·기관·액션·보유%·주식수 변화·가치·갭스코어·공시일·수급 버튼
- 수급 버튼 → `StockSupplyModal`

---

## 7. 뉴스 갭 분석기 (`/news-gap`)

**파일**: `src/components/pages/NewsGapPage.tsx`  
**데이터**: `/api/signals`, `/data/news-gap`

### 7-1. 헤더
- "Silence IS the Signal" 슬로건
- 데이터 신선도 배지 (Live / Cached / Research)

### 7-2. IB vs 미디어 산포도 (Recharts ScatterChart)
- X축: 미디어 커버리지 (0~100)
- Y축: IB 활동 점수 (0~100)
- 버블 크기: 갭 스코어 · 색상: 금색(갭≥60) / 파랑
- 툴팁: 티커·이름·세 점수

### 7-3. 정렬 컨트롤
- 갭 스코어 순 / IB 활동 순 / 미디어 커버리지 순

### 7-4. AI 뉴스 캐스케이드 섹션 (`NewsCascadeSection`)
- 기사 카드 (2열 그리드):
  - 제목·소스·날짜·감성 배지·중요도
  - 캐스케이드 필 (영향 자산 + ↑↓)
  - 펼치기: 전체 캐스케이드·강도·이유·타임프레임

### 7-5. 갭 카드 (종목별, 접기/펼치기)

**축약 행**: 티커 · 경보 아이콘(갭≥70) · 이름 · 섹터 · 3개 점수 바 · 미리보기

**펼친 상세 (3열)**:
| 열 | 내용 |
|----|------|
| 미디어 보도 | 최근 기사 목록·Google News 링크 |
| 기관 보유 현황 | 기관·포지션·보유%·변화·트렌드·공시일·SEC 링크 |
| 요약 | 기관 활동 수준·미디어 커버리지·갭스코어 |

**섹터 현황 행**: 페이즈·핵심 데이터·테마·관련 ETF·촉매제

---

## 8. 인사이더·수급 (`/insider`)

**파일**: `src/components/pages/InsiderPage.tsx`  
**탭**: `insider` | `ownership` | `nport` | `blocks` | `options` | `korea`

---

### 탭 1: 인사이더 트레이딩 (`insider`)
**데이터**: `/api/insider-trades` (EDGAR Form 4, ~40건)

- 티커 필터 + **클러스터 배지** (3건+ 종목 핫 표시)
- 테이블: 공시일·티커·내부자명·직책·액션(Buy ↑녹/Sell ↓빨)·**매수 사유 추정**(규칙 기반)·주식수·단가·가치·SEC 링크

---

### 탭 2: 대량 보유 알림 (`ownership`)
**데이터**: `/api/ownership-alerts` (EDGAR 13D/13G)

- 테이블: 공시일·티커·발행사·신고자·양식(13D/13G)·보유%·보유주식·SEC 링크
- **Redis-less 메모리 캐시**: Upstash 미설정 환경에서도 EDGAR 10분 윈도우 빈 응답 시 2h 메모리 스냅샷 유지 (warm function instance 범위).

---

### 탭 3: N-PORT 뮤추얼펀드 (`nport`)
**데이터**: `/api/nport-holdings` (EDGAR N-PORT)

- 테이블: 티커·총 가치·펀드 수·상위 펀드 목록 (펀드명+가치)

---

### 탭 4: 블록 트레이드 (`blocks`) ✅ (2026-06-13 무료 전환 — 🔒 해제)
**데이터**: `/api/block-trades` (Yahoo v8 5분봉 거래량 버스트 proxy — 무료, Polygon 대체)

- 탐지: 봉 거래량 ≥ 20봉 평균 4배 AND 명목 ≥ $3M (27 추적 종목, 30분 캐시)
- 테이블: 티커·시간·단가·거래량·명목금액·방향(burst-up/down). "실제 체결 아님" 라벨 명시

---

### 탭 5: 옵션 플로우 (`options`) ✅ (2026-06-13 무료 전환 — 🔒 해제)
**데이터**: `/api/options-flow` (Yahoo 옵션체인 vol/OI 파생 — 무료, Unusual Whales 대체)

- 탐지: 계약 volume ≥ 300 AND vol/OI ≥ 2 (iv-screener 기보유 체인 캐시 재사용 — 추가 fetch 0)
- 테이블: 티커·Call/Put·Strike·만기·Vol·OI·Vol/OI·프리미엄. ~15-20분 지연 라벨 명시

---

### 탭 6: 한국 수급 (`korea`)
**데이터**: `/api/korea-flow` (KRX)

- 거래일·총 종목 수 표시
- 4개 테이블:
  1. 🟢 외국인 상위 순매수
  2. 🔴 외국인 상위 순매도
  3. 🟢 기관 상위 순매수
  4. 🔴 기관 상위 순매도
- 컬럼: 티커·종목명·시장(KOSPI/KOSDAQ)·현재가·등락%·순매수(원화)
- **거래일 폴백**: 당일 데이터 비어 있으면(장 시작 전/주말/공휴일) 최근 7거래일 역방향 스캔, 첫 non-empty 결과 사용. `tradingDay` 필드에 실제 사용한 날짜 반영.
- **KRX 차단 Yahoo fallback**: KRX API 완전 차단 시 Yahoo Finance 20 KOSPI 종목으로 대체. 1d·1w·4w·13w 모든 기간에 fallback 적용. `fallback: true` 배지 표시, 순매수 컬럼 숨김.

#### 한국 내부자 지분공시 (DART) — 2026-06-17 신설
**데이터**: `/api/insider-kr` (시장 피드, `data/insider-kr-feed.json`) + `/api/insider-kr/[ticker]` (종목별, DART live)
- korea 탭 하단 테이블 — US Form 4(`insider` 탭)의 KR 대응. 임원·주요주주 *실제 지분 변동 공시*(기존 korea 탭은 외인/기관 *수급 흐름*만).
- 소스: DART OpenAPI `elestock.json`(임원·주요주주 특정증권 소유상황) + `majorstock.json`(대량보유 5%룰). corp_code 매핑(정적 권위 소스), 12h Redis 캐시.
- 컬럼: 공시일·종목(한글명)·구분(임원/대량보유)·보고자(직위)·방향(매수/매도/변동)·증감수량·지분%·DART 원문링크
- 피드: `scripts/scan-insider-kr.mjs` 가 KR 후보 종목 순회(로컬 라우트 재사용=단일소스), 최근 60일 공시만, 크론 2회/일.
- 정적 폴백 금지: 파일 부재/DART 미제출(ETF) → 빈 배열 + `source` 명시(live/stale/empty/not-applicable).

---

## 9. 스크리너 (`/screener`) ← 타임프레임 1w/4w/13w 추가

**파일**: `src/components/pages/ScreenerPage.tsx`  
**데이터**: 13w=`/api/signals`+`/api/short-interest` | 1w/4w=`/api/insider-trades`

### 9-0. 타임프레임 셀렉터 (1w / 4w / 13w)
- **1w**: Form 4 내부자 거래 최근 7일 (D+2 시차)
- **4w**: Form 4 내부자 거래 최근 28일 (D+2 시차)
- **13w**: 기관 13F 포지션 분기 기준 (현행 유지)
- 각 탭 상단에 데이터 소스 설명 배너 (기준일·시차 명시)

### 9-1. 13w 뷰 (13F 기관 포지션)
- Top Squeeze/신규 편입/언더레이더 카드 (5종목씩)
- 프리셋 버튼 7개 + 수동 필터 + 테이블
  - 🔥 스퀴즈 후보 / 🟢 기관 신규 편입 / 📈 기관 매집 중 / 📉 기관 비중 축소 / 🕵️ 언더레이더
  - 🔮 다수 기관 합의 (9개 기관 중 매집 기관 ≥2개) ← **iter114 추가**
  - 🔱 N-PORT 이중 매집 (13F 매집 + N-PORT 뮤추얼펀드 보유 교차) ← **iter116 추가**

### 9-2. 1w/4w 뷰 (Form 4 내부자 거래)
- 💰 대규모 내부자 매수 배너 (기간 내 총 매수금액 top5)
- 👑 C-Suite 매수 배너 (CEO/CFO/임원 직접 매수 top5)
- 🔁 집중 매수 배너 (복수 내부자가 같은 종목 매수)
- 내부자 거래 테이블: 티커·기업·**현재가**·**1W/4W 기간수익률**·내부자·직책·매수금액·건수·거래일
  - 1W 탭: `/api/batch-prices?period=1w` → Yahoo spark 5거래일 수익률 (iter268)
  - 4W 탭: `/api/batch-prices?period=4w` → Yahoo spark 20거래일 수익률 (iter268)
  - 데이터 부족 시 Bloomberg 스타일 유추 (available oldest close 기준)

### 9-3. 결과 테이블 (컬럼 정렬 지원)
- 컬럼: 티커·기업·섹터·기관·액션·사이즈·숏%·DTC·스퀴즈 스코어(바)·뉴스갭(바)·공시일·**합의**·**N-PORT**
  - **합의** (iter113): 9개 추적 기관 중 매집/감소 기관 수 뱃지 (초록=매집 수, 빨강=감소 수)
  - **N-PORT** (iter116): 뮤추얼펀드·ETF 월간 보유 총액 (cyan 배지, hover=펀드 수 툴팁)
- 결과 카운트 표시

---

## 10. 숏 인터레스트 (`/short`)

**파일**: `src/components/pages/ShortPage.tsx`  
**데이터**: `/api/short-interest`  
**추적 종목 (33개)**: 반도체(NVDA/AMD/ARM/TSM/ASML/MU/AMAT/LRCX/KLAC/SMCI/MRVL), EV(TSLA/ALB/RIVN), 크립토(COIN/MSTR), 바이오(MRNA/REGN/LLY), 방산/AI(KTOS/PLTR/RTX/NOC/LHX/LMT), 원자재(FCX), 테크(DELL/ORCL/MSFT/GOOGL/AAPL/AMZN/META)

### 10-1. 요약 카드 (4열)
- 추적 종목 수
- 스퀴즈 위험 종목 수 (점수 45+)
- 평균 Short Vol % (FINRA 일별)
- 최고 스퀴즈 스코어 + 티커

### 10-2. 필터
- 섹터 드롭다운 · 기관 액션 필터
- 프리셋: 🔥 스퀴즈 후보 / 📊 숏 비율 높은 순

### 10-3. 스퀴즈 트래커 테이블
- 컬럼: 티커·기업·섹터·**Short Vol % (FINRA)**·DTC·MoM 변화·**PER (TTM)**·기관 액션·스퀴즈 스코어(색상 바)
- Short Vol % = FINRA 일별 ShortVolume / TotalVolume (Yahoo v10 crumb 불가로 대체)
- **PER (TTM)** = Finnhub `peBasicExclExtraTTM` — 녹색(<15x) / 주황(>50x) / 기본색(그 외); null 허용
- 스코어 색상: 🔴 위험(≥70) / 🟡 주의(45~70) / 🔵 보통(25~45) / ⚪ 낮음(<25)

---

## 10b. 내재변동성 스크리너 (`/volatility`) — 신규 (2026-05-12)

**파일**: `src/components/pages/VolatilityPage.tsx`, `src/app/[locale]/volatility/page.tsx`
**데이터**: `/api/iv-screener` (집계) · `/api/iv/[ticker]` (개별)
**라이브러리**: `src/lib/options/iv-math.ts` (Brent + Black-76 + 콜-풋 패리티) · `src/lib/options/yahoo-chain.ts` · `src/lib/options/iv-summary.ts`

### 10b-1. 방법론 (Bloomberg-style)
- 콜-풋 패리티로 expiry 별 forward + implied rate 자동 추출 (r, q 가정 X)
- Brent's method 로 Black-76 시장가 → σ 역산 (bid/ask wide 환경에 robust)
- 30d/90d ATM IV: variance-space 시간가중 보간
- 25Δ skew: σ(25Δ put) - σ(25Δ call)
- term slope: 90d - 30d ATM IV
- quality score: spread/OI/lastTradeDate 기반 stale 필터링 후 0-100 점

### 10b-2. 표시 컬럼
- 티커 · 주가 · 30d ATM IV · IV 순위 (데이터셋 내 percentile) · Term Slope · 25Δ Skew · P/C · 품질 점수 · 상세 링크

### 10b-3. 추적 종목 (31개)
NVDA/MSFT/AAPL/META/GOOGL/AMZN/TSLA/AMD/MU/AVGO/ARM/TSM/ASML/AMAT/LRCX/KLAC/JPM/GS/BAC/V/UNH/XOM/CVX/LMT/RTX/NOC/SPY/QQQ/IWM/GLD/TLT

**캐시 채우기 정책 (2026-05-24 강화)**:
- `cron/iv-prewarm` 가 평일 2x/일 (22:30 KST · 03:00 KST) 전 종목 4h TTL 워밍
- `/api/iv-screener` 가 미스 시 무작위 3건 lazy compute (이전 `.slice(0,3)` 였으면 NVDA/MSFT/AAPL 고정으로 MSFT 영구실패가 28종목 영구 빈칸 유발 — 사건 후 무작위 샘플링으로 변경)
- 영구실패 티커는 1h `neg:` 캐시로 격리되어 lazy 슬롯 낭비 방지

### 10b-4. CompanyPage 통합
- 우측 컬럼에 "옵션 내재변동성 (IV)" 카드 표시
- 30d/90d ATM IV, Term Slope, 25Δ Skew, P/C, 품질
- "전체 스크리너 →" 링크로 `/volatility` 이동

---

## 11. 시장 히트맵 (`/heatmap`)

**파일**: `src/components/pages/HeatmapPage.tsx`  
**데이터**: `/api/market-heatmap`

### 11-1. 국가 탭
🇺🇸 S&P 500 · 🇰🇷 Korea · 🇯🇵 Japan · 🇨🇳 China · 🇪🇺 EU · 🇮🇳 India · 🇹🇼 Taiwan

### 11-2. 지수 바 (4열)
- 심볼·종가·등락%

### 11-3. 색상 범례
- 스펙트럼: -3% (진빨강) → 0% (회색) → +3% (진녹색)

### 11-4. Overview 트리맵 — Finviz 스타일 (iter269)
- **섹터 그룹화**: depth=1 섹터 컨테이너 (색상 테두리 + 섹터명 라벨)
- depth=2 종목 박스: 시가총액 기준 크기 · 등락% 기준 색상
- 섹터 면적: totalMarketCap 비례 배분 → 자금 흐름 시각화
- API 변경 없이 HeatmapPage.tsx UI 레이어만 수정

### 11-5. 섹터 상세 트리맵 (2열 그리드)
- 각 섹터: 내부 트리맵 (종목별 박스)
- 박스 크기: 시가총액 비례 · 색상: 등락% 매핑
- 표시: 티커 + 등락%

---

## 12. 리더→미드캡 캐스케이드 (`/cascade`)

**파일**: `src/components/pages/CascadePage.tsx`  
**데이터**: `/data/cascades`

### 12-1. 섹터별 그룹
- 섹터명 + 색상 인디케이터

### 12-2. 패턴 카드 (2열)
- 리더 기업명·티커·**라이브 주가·등락%** (Yahoo Finance `/api/stock-price`, 마운트 시 9개 리더 동시 fetch)
- 섹터 아바타·설명
- 메타: 스텝 수 · 총 딜레이 · 역사적 발생 횟수
- **미니 플로우** (상위 5개사):
  - Leader (파랑) → First Follower → Mid-cap → Small-cap (회색)

---

## 12b. 실적 캘린더 (`/earnings`) — 신규

**파일**: `src/components/pages/EarningsPage.tsx`  
**데이터**: `/api/earnings` (Finnhub 무료 티어 60 req/min)  
**블룸버그 대응**: EE (Earnings Events)  
**노이즈 필터 (2026-06-04)**: Finnhub 캘린더의 커버리지 없는 CEF/마이크로캡(estimate 영구 NULL) 제거 — universe US 티커 OR estimate 보유 OR known 기업명만 유지. 응답에 `coverage{withEstimate,total,estCoverage,droppedNoise}` 메타. 검증: `check-data-quality [G]` 가 estimate 채움률 ≥70% 확인.

### 12b-1. 타임프레임 프리셋
- 오늘 / 이번 주 / 2주 / 1개월

### 12b-2. 요약 카드 (4열)
- 전체 건수 · 발표 완료 · 예상 상회(Beat) · 예상 하회(Miss)

### 12b-3. 필터
- 티커 검색 (NVDA, TSLA 등)
- 정렬: 날짜순 / Surprise 크기순
- 주요 종목만 보기 토글 (S&P 100 + 주요 약 70개 티커 클라이언트 필터, 기본 off)

### 12b-4. 결과 테이블
- 컬럼: 날짜 · 시간(장전/장중/장후 뱃지) · 티커(→ CompanyPage 링크) · 분기
- EPS 예상 / EPS 실제 / EPS Surprise %
- 매출 예상 / 매출 실제 / 매출 Surprise %
- Yahoo Finance 외부 링크
- 색상 규칙: Beat(초록), Miss(빨강)

---

## 13. AI 투자 전략 리포트 (`/report`) ← 전면 재설계

**파일**: `src/components/pages/ReportPage.tsx`  
**데이터**: `/api/investment-strategy` (모든 탭 컨텍스트 종합 → GROQ/Claude Haiku/Gemini AI 포트폴리오 생성)

> **2026-06-22 (사용자 "fallback 보고서 절대 배포하지마")**: `source==='fallback'` 또는 `noData` 응답은 **프론트에서 절대 렌더 안 함** — 실보고서(stale 포함) 없으면 "준비 중" 빈상태 표시(가짜 fallback 리포트 본문·배지 차단). 발행 경로 가드(generate-report-local.mjs source 게이트)와 2중 방어. 같은 날 Navbar 피드백 mailto 링크 제거(cramped 시 세로 줄바꿈 + 불필요).

### 13-1. 투자 스탠스 히어로
- 매수우위(bullish) / 중립(neutral) / 관망·방어(bearish) 뱃지
- 리스크 레벨 (low/medium/high)
- AI 한 줄 투자 전략 (thesis)

### 13-1b. ⚡ 속보 배너 (2026-06-15 신설 — 사용자 "이란 딜 같은 중요 이슈가 메인에 왜 없냐")
- 정기 보고서는 시점 스냅샷이라 cron cycle 사이(최대 ~5h) 발생한 시장급변 속보를 놓침.
- 히어로 *위*에 표출: news-cascade 중 `importance=high` + `pubDate > 보고서 generatedAt`(발간 후) +
  cascade 에 broad-market 자산(S&P/DOW/Oil/Gold/VIX/금리/유가/방산 등) 포함 뉴스 top 2 + cascade 칩.
- 최신 보고서에서만(selectedHistoryId 없음), 12h 이내 뉴스만. 보고서 재생성 불필요 — 클라이언트 필터.
- i18n `report.breakingTitle`/`breakingNote` ×16.

### 13-1c. 많이 보도된 이슈 → 보고서 AI 입력 (2026-11-07 신설 — 사장님 "민주당이 이길 거라는 것도 뉴스 전반을 뒤지면 예측 가능하지 않았을까?")
- 11/03 미국 중간선거 기사(예측시장 75%+, "압승은 증시에 찬물", "韓반도체 영향 주목")가 news_archive 에 다 있었는데 11/03~11/04 보고서 10개가 '선거'를 한 번도 안 씀. [News] 는 '가장 최근 12건 → 6건'뿐이었다.
- `scripts/lib/news-topics.mjs`: `data/news-feeds.json` 의 `topicScan` 10곳 제목을 낱말로 세어 최근 48시간 하루 평균 vs 앞선 14일(출처·날짜당 3건 상한, 3곳 이상, 같은 제목 한 번). 같은 기사에 같이 나오는 말은 한 이슈로 묶음. 상위 6개 + 대표 제목 3개(출처·시각, 첫 기사 요약 앞부분)를 거시·내러티브 프롬프트에 넣는다.
- 쓰는 법(ChatGPT·agy·Claude 상의): 관련 없으면 안 써도 됨 · 기사에 나온 견해만 출처와 · 기사에 없는 원인·폭·확률 금지 · 한 사건으로 단정 금지 · 단정 표현 금지.
- 화면에 새 요소 없음 — 보고서 본문(오늘의 핵심·이야기)에만 반영. 재생: 11/02 22:30~11/04 10:30 KST 모든 보고서 시각에 election/midterm 이 상위 6에 든다.
- 로그 `logs/report.log` 의 `[hot-topics]` 줄.

### 13-0. 🔓 장중 보고서 회원 게이트 (2026-06-13 신설)
- noon/afternoon/evening/midnight 세션 보고서는 비회원에게 stance·종합판단까지만 + 이메일 가입 카드 (morning 은 전체 무료 맛보기)
  - 2026-09-18 "다 잠궈" 로 morning 까지 잠갔다가 **2026-09-24 사장님 "아침 다시 무료로 풀어"** 로 되돌림.
- `/api/member` POST {email} → Redis `flowvium:members:emails` SADD + HMAC 쿠키(fv_member, 1년). 비밀번호/결제 없음
- i18n `report.gate*` 6키 ×16.
- **서버 게이트**(2026-09-18~): 비회원 응답에서 20개 필드(portfolio 등)를 서버가 뺀다. 정책은 `src/lib/report-gate.ts`
  한 곳(FREE_SESSIONS·GATED_FIELDS·gateReport)에서 정하고 세 곳이 공유한다 —
  `/api/investment-strategy`(최신) · `/api/investment-strategy/history`(과거 회차) · `ReportPage`(화면 분기).
  - 2026-09-24: `/history` 에 잠금이 **없어서** 과거 회차 포트폴리오가 비회원에게 새고 있었다 → 같은 함수로 잠금.
  - 2026-09-24: 페이지가 서버의 `gated` 표시 대신 자기 member 판정만 믿어, 보고서가 /api/member 보다 먼저 오면
    지워진 필드를 그리다 죽었다(비회원 6/6 "일시적인 오류") → 서버 표시를 먼저 믿는다.
  - 검증: `scripts/check-report-gate.mjs`(정책 대 응답 본문) · `scripts/check-report-gate-race.mjs`(비회원 N회 렌더)

### 13-0b. 📧 아침보고서 메일 (2026-09-30 신설 — 사장님 "매일매일 아침보고서만 메일로 보내줘")
- 대상: **수신 동의한 사람만**(정보통신망법 §50). 가입 카드에 선택 체크박스(`report.gateMailOptIn`, 기본 해제) ·
  기존 가입자는 `scripts/mail-invite.mjs --send` 로 동의 요청 1회(버튼을 눌러야 active). 예약 도메인(example.com 등)은 제외.
- 기록: Redis `flowvium:mail:subs`(email→{status,token,consentAt,consentSource,invitedAt,unsubAt}) · `flowvium:mail:tokens`(token→email)
  · `flowvium:mail:sent:<KST날짜>`(같은 날 중복 발송 방지, 7일).
- 발송: 아침·ko 보고서 업로드 직후 `uploadFromFile` 이 `scripts/send-morning-mail.mjs` 를 띄운다 → 라이브 재검(recheck-status)
  이 이 보고서 반영을 확인할 때까지 대기(최대 40분) → Resend(`scripts/lib/mailer.mjs`, `RESEND_API_KEY`·`MAIL_FROM`). 로그 `logs/morning-mail.log`.
  끄기: `MORNING_MAIL=0`. 미리보기: `node scripts/send-morning-mail.mjs --dry --no-wait` → `logs/morning-mail-preview.html`.
- 본문(`scripts/lib/report-mail.mjs`): 스탠스·위험 · 요지 2문장 · 오늘 지켜볼 것 · 종목 표(의견·진입·목표·손절) · 다가오는 일정 3 · 전체 보고서 링크
  · 투자 권유 아님 고지 · 수신거부 링크 + List-Unsubscribe 원클릭 헤더(RFC 8058).
- 페이지 `/[locale]/mail?a=confirm|unsubscribe&t=토큰`(noindex) — 바꾸는 건 버튼(POST)만. API `POST /api/mail/confirm` · `POST /api/mail/unsubscribe`
  (원클릭은 `?t=` 로 POST). i18n `mail.*` 9키 × ko/en/ja. 개인정보처리방침 1.4 추가.

### 13-1b. 🚨 거시 급락 조기경보 배너 (2026-06-06 신설)
- `earlyWarning` 결정론적 composite — 신용 OAS(HY/IG 확대·고위험) / VIX 단계 / 금리커브 역전 / F&G 극단 / USD-KRW 급변 / jobless·PMI 위축 → 0-100 위험점수 + level(low/elevated/high/severe) + drivers.
- level high/severe 시 보고서 **최상단 강한 시각 배너**(severe=빨강+animate-pulse+shadow, high=주황) + drivers 나열 + 위험점수. LLM riskLevel 과 독립(결정론적, 환각 무관).
- 16개 언어 i18n (`report.ewTitle/ewSevere/ewHigh/ewScore/ewNote`).

### 13-1c. 📍 종합 판단 카드 (2026-06-12 신설 — 사용자 "관망/매수/중립 결정이 되야")
- `marketVerdict` 결정론 판정: 하락 전조(earlyWarning) + 상승 전조(reboundWatch) + **공포 매수**(F&G≤25·낙폭≥5%·VIX≥25 조합, 버핏/템플턴/막스 원칙) + **과거 유사국면**(^GSPC+^VIX+**^TNX(10Y)+^IRX(13주)**+RSP 1990~ 일봉 라이브 fetch, **다요인 가중거리 매칭** — VIX·낙폭·20일수익률 + **거시(10Y 금리·수익률곡선 기울기·금리 3개월 모멘텀)** 정규화 가중 유클리드, 적응형 임계(8건 목표) → 1/3/6개월 forward 중앙값·상승확률 실측. `macroContext`(F&G·신용스프레드 현재 overlay)·`factorsUsed`·`matchTightness` 투명화. 2026-06-14 다요인 확장) 종합.
- verdict 6단계: buy_dip(공포 매수)/accumulate(분할 매수)/neutral_ready(중립-매수준비)/neutral/wait(관망)/defensive(방어) + 근거 reasons[] 전부 코드 생성 (LLM 무관, 하드코딩 사례표 금지 — 데이터에서 직접 계산).
- **US / KR 별도 박스 + 독립 종합판단 (2026-06-13, 사용자 "다른 박스로 종합판단 따로")**: 🇺🇸 미국·거시 박스(global+us 근거) / 🇰🇷 한국 박스(`krVerdict` — KOSPI 추세+계절성+breadth(KOSDAQ vs KOSPI)+과거유사국면, 글로벌 거시 게이트 적용, US 동일 tier). KR 도 전부 동적(^KS11/^KQ11 라이브). i18n `verdictUsTitle/verdictKrTitle/verdictRegion*` 16언어.
- stance hero 바로 아래 카드, verdict 별 색상. i18n `report.verdictTitle/verdict_*/verdictNote` 16언어.

### 13-1d. 🚨 작전주(펌프&덤프) 의심 — manipulation-risk (2026-06-13 신설)
- `/api/manipulation-risk/[ticker]` 결정론 스코어 0-100: 단기급등(20일)+거래량폭발(5d vs 평소)+저유동성(일거래대금 USD환산)+펀더갭(급등하나 매출역성장/부재) 동시발화 가중. 2개+ 동시발화 미달이면 25 캡(단일신호≠작전주). tier low/elevated/high/severe.
- **사전 포착(phase 'accumulation')**: 급등은 후행 → 거래량 선반영+가격평탄+저유동성 = 매집 의심(급등 前). 'markup'=급등중.
- **거래소 공식 시장경보 매칭(KR, 2026-06-14 신설)**: `surveillance` 필드 — KRX 투자주의/경고/위험(KIND 라이브, `src/lib/market-alerts`). **'소수지점/계좌·단일계좌·매매관여과다'=소수계좌 거래집중 → score≥60 + phase accumulation + 작전주 *선행*(오르기 前) 공식 flag**. 투자경고 score≥70, 투자위험 score≥85(후행 위험). data.krx getJsonData LOGOUT 차단을 KIND investattentwarnrisky.do 로 우회 성공.
- **US 공식 surveillance 매칭(2026-06-14 신설)**: `surveillance` 필드(US 경로) — `src/lib/us-market-alerts`. SEC 거래정지(EDGAR FTS, score≥90)·거래소 halts(LULD/T12/H10, score 45~80)·FINRA Reg SHO 결제실패(FTD, +12). KRX 소수계좌의 US 대응(미국은 계좌집중 공개피드 부재→공개 surveillance 3종 대체). 전부 keyless.
- 전부 동적(Yahoo 일봉+financials.json+Naver 수급+KRX 시장경보). CompanyPage 에 ⚠️ 경고 배너(tier elevated+, phase별 제목). i18n `company.manip*` 16언어.

### 13-1e. 📋 KRX 시장경보 피드 — market-alerts (2026-06-14 신설, 사용자 "소수계좌 거래집중 뚫어봐")
- `/api/market-alerts` — 거래소 공식 투자주의/경고/위험 라이브 목록. KIND investattentwarnrisky.do 크랙(세션쿠키 GET + method=investattentwarnriskySub + forward=invstcautnisu_sub + startDate=endDate). 회사명→6자리 ticker Naver autocomplete 해소.
- 응답 `{alerts[], counts{caution/warning/risk/fewAccount}, source('live'|'cache'|'empty'), asOf}`. 쿼리 `?fewAccount=1`(소수계좌만)·`?category=`·`?ticker=`. Redis 캐시 3h, miss 폴백 `[]`(정적 금지 — 시계열 surveillance). `source` 필드로 라이브/캐시 구분.
- 작전주 매집 스크리너(`scripts/scan-accumulation.mjs`)가 교차검증: 매집 탐지 ∩ 공식 소수계좌 flag = 최고신뢰(score +25, `officialFewAccount` 카운트).
- **보고서 `manipulationWatch` 필드(2026-06-14)**: 매집 워치리스트를 보고서 데이터에 surfacing(`buildManipulationWatch` — accumulation-watchlist.json 읽기, 36h 신선도 가드). 각 item `{ticker, name, tier, phase:'pre_pump_accumulation', score, signals, official(KRX매칭), action:'watch_only', reason}`. "추천 아님 — 관찰 우선".
- **2-tier 분류(`accumulationTier`, 2026-06-14)**: 고정밀 게이트(score≥32)만 쓰니 관찰 목적 종목이 사라진다는 사용자 피드백 → **'strong'(고확신 coFire≥3+score≥32) + 'watch'(세력매집/공식 corroboration + coFire≥2 + score≥14)** 2단계. **5일 급등 가드(runup5d≥15%=markup 진입→제외)** 로 이미 오른 종목 차단. 예: 한글과컴퓨터(flat, score 25)=관찰 복원 / 솔브레인(5d +21.6%)=markup 제외. UI amber '관찰' 배지.
- **UI 노출(2026-06-14)**: `/screener` 에 2개 카드 — 🚨 매집 의심(오르기 前) + ⚠️ 거래소 시장경보(투자주의/경고/위험·소수계좌). 소수계좌 flag red 배지 우선정렬. ReportPage(`manipulationWatch` 섹션, 16-lang). 회사명→/company 링크. `/api/accumulation-watch` 신설(워치리스트 노출, 36h 신선도·source 필드).
- **US 작전주 매집 커버리지(2026-06-17, 사용자 "us종목 파악안됨?")**: 동일 탐지코어를 US 소형주에 적용. `/api/accumulation-watch?market=us` + `/screener` 🇺🇸 카드. 핵심 결정: ① 대형주 candidate 풀(873종)은 ADV 수십억$·coiling 부재로 매집신호 **구조적 0** → Yahoo screener `aggressive_small_caps`로 **US 소형주 유니버스**(`scripts/build-us-smallcap-universe.mjs`, ~309종, 주1회) 별도 구성. ② US 는 Naver수급·KRX경보 corroboration 부재 → `volumeOnlyWatch` tier(거래량추세/변동성수축/종가강도 기술패턴만, coFire≥2+score≥14, 관찰 전용). ③ 유동성 상한 $30M/$100M(소형주). `scripts/scan-accumulation.mjs --us` → `data/accumulation-watchlist-us.json`, 크론 2회/일.

### 13-2. 3단 분석 카드
- 거시경제 분석 (파란색)
- 기술적 분석 (보라색)
- 기본적 분석 (초록색)

### 13-3. AI 추천 포트폴리오 (고확신 종목만, 최대 12 *지역무관*, 룰+LLM ensemble)
- **2026-06-23 지역무관 전환**(사용자 "포트폴리오는 지역무관으로 / KR비중 꼭 50%일 필요 없어"): 종전 US 6 + KR 6 별도 cap → *지역 무관* 총 12 cap(확신순 slice). US/KR 비율 자유(한쪽 0 가능), 지역 균형 맞추려 약한 종목 padding 안 함. buildPortfolio 프롬프트·qualityCheck US/KR floor 경고·UI 배지(primary 표기) 모두 지역무관화. 그날 시그널 강한 시장으로 macro/thesis/narrative 리드(세션 시간대 고정 폐지)하되 KR·US 양 시장 장 phase(전/중/후)는 둘 다 필수 서술.
- **2026-06-14 개수 강제 폐지**(사용자 "12 꽉 채우지 마, 없을수도 많을수도 — 품질만"): 종전 12 강제 retry + candidate pool 합성 padding('Auto-pad 추가검증 권장' 가짜 종목 주입) 제거. 이제 *고확신 종목만* 선별(적으면 적게). retry 는 생성부실(total<4)일 때만, 품질패널티 12→4 floor.
- 31개 룰 multi-factor scoring (`data/buy-rules-tuned.json`) — 8 카테고리 전부 커버
- 4-stage scoring: light (모든 ticker) → OHLCV top 100 → financials top 50 → LLM top 30 중 고확신 선택
- 룰 카테고리: 가격(5) / 기술(4) / 기본(4) / 구루(4) / 거시(3) / 미시(6) / 회전(3) / selflearn(2)
- 종목명, 섹터, 비중(%), 매수 근거
- **주력 사업/매출상품 (확장 최상단, 2026-06-07)** — "무슨 사업으로 매출 내는지" 표시. `data/company-business.json`(build:business 가 companies-batch `products[]`(name+revenueShare)+description 추출, 619 ticker + KR 대형주 CURATED) → 발간직전 `businessSummary`(예: "iPhone 52% · Services 22%")+`businessDesc` 주입. LLM 생성 아닌 큐레이션 권위소스. i18n `report.businessLabel`(주력 사업) 16언어
  - **2026-06-14 grounding 보강**: 큐레이션 미수록 종목(KR 대부분·US 폴백)은 `company-profiles.json`(Yahoo summary) 로 `businessDesc` fallback 주입(공백 방지). 또 `businessOneLiner()` 가 매수후보 프롬프트(BUY CANDIDATES 블록)에 종목별 사업 한줄 주입 → LLM rationale 환각(HPSP="차량"·KODEX="국방") 차단. **제품명/코드(H100·PECVD·GeForce)는 번역 안 함**(`TBizSummary` raw 렌더 — 로컬모델 모지바케 `¶4◇¦��c◆` 방지, 결정론·GPU 0). `<T>` 모지바케 가드(U+FFFD/기호밀집→원문 fallback).
- **종목 티커 클릭 → `/{locale}/company/[ticker]` 기업 프로필 이동** (보라색 링크, 2026-06-03 — 매수·매도 카드 양쪽)
- 🇺🇸 US Market / 🇰🇷 KR Market 시장별 분리 표시
- 클릭 확장: 진입 구간 / 손절가 / 목표가 / Exit Ladder (entry/exit 분할)
- **IV 평이 설명 (손절 칸 아래, 2026-06-05)** — 종전 `IV 45.1% · skew -2.7` 전문용어 배지를 손절 옆 평이한 한 줄로: 📊 내재변동성 N% (안정/보통/변동큼/매우큼) · 하루 ±X% 등락 예상(=IV/√252) · 옵션 skew 심리(상승 기대/하락 대비/중립). 16개 언어 i18n (`report.ivPlain*`/`ivLevel*`/`ivSkew*`)
- 확신도 뱃지 (high/medium/low)
- `buyCandidateScoring.top30` 메타 — score + 매칭 룰 ID 보존 (audit 가능)
- 7 카테고리 31룰 multi-factor: 가격(5) / 기술(4) / 기본(4) / 구루(4) / 거시(3) / 미시(6) / 회전(3) + selflearn(2) (`data/buy-rules-tuned.json`)
- `buy_candidates` DB 적재 — 선택 12 외 score top 30 까지 모두 보존 (Karpathy 학습 source, 룰별 category/score JSON)

### 13-3b. 📤 매도 추천 (US 6 + KR 6, multi-factor + Karpathy 학습, 2026-05-29)
- 7 카테고리 19룰 multi-factor: 가격 / 기술 / 기본 / 구루 / 거시 / 미시 / 회전 (`data/sell-rules-tuned.json`)
- 룰 — stop_breach, dead_cross, 200ma_breach, rsi_overbought, op_margin_decline, lynch_peg, macro_high_risk, sector_underweight, news_negative, rotation_profit/loss/neutral 등
- 매칭 룰 category 메타 보존 (sell_recommendations.matched_rules) — audit-coverage Probe [5] 가 buy/sell 카테고리 대칭 자동 점검
- Exit Ladder 자동 생성 (Klarman 부분 매도): stop_breach=즉시전량 / target_near=1/3/1/3/1/3 trailing / rotation_profit=1/3 + breakeven lock
- urgency 배지 (🔴 high / 🟠 medium / ⚪ low) — JSON 룰 메타에서 직접 (하드코딩 X)
- **유형 배지 (2026-06-12, POSCO 익절 혼란 사건)**: ruleId 결정론 분류 — 🟢 익절 분할(target_near·rotation_profit) / 🔴 손절·방어(stop*·rotation_loss) / 🟠 종목 악화(tech/fund/guru/내부자/13F) / 🔵 시장 환경(macro/sector/region). i18n 4키 × 16언어
- `sell_recommendations` + `sell_outcomes` DB 적재 → `tune-sell-rules.mjs` weekly grid search 학습
- Wave 2 LLM rationale (240s timeout) — 구루 framework + tech/fund/macro 신호 inject
- **per-model 결함률 추적 (2026-06-17)**: `reports.model` 컬럼(실제 모델명 runtimeModel) + `getModelDefectRates(days)` (hallucination_history ⋈ reports.model, harness_* 제외 → 모델별 reports/defects/defectsPerReport). 기존 DB 는 openDb 마이그레이션 ALTER + source 백필. 모델 효과 A/B 측정 기반
- **Judgment Doctrine (2026-06-17, 사용자 19장 학습)**: `data/judgment-doctrine.json` — 7대 구루(PTJ/Kovner/Buffett/Marcus/Klarman/Robertson/Druckenmiller) + 철학(Ellis 10/O'Neil 6속성/Duke 13습관/Velez 인식-반응/Trump 최악수질문) 13원칙 구조화. `getGuruContext()` 가 LLM 포트폴리오 프롬프트에 `[JUDGMENT DOCTRINE]` 블록으로 주입(자본보존/안전마진·추격금지/손절·물타기금지/추세존중200MA/moat·1위/휩쏘방지)
- **Cross-session whipsaw hysteresis (~7307)**: 최근 매도 종목 재매수 시 매수확신 바 25→35 상향, 못 넘으면 비중↓·확신↓. lookback **36h→72h (2026-06-17 TER 휩쏘 사건)** — cross-day BUY→SELL→BUY flip 차단 강화
- **추격(chase) 하드 veto (2026-06-17, 심판 게이트 filter 최상단)**: 최근 48h(CHASE_LOOKBACK_HOURS) 매수 추천 종목을 직전 진입가 mid 대비 +8%(CHASE_THRESHOLD) 초과 높은 가격에 재추천하면 **즉시 드롭**(`getRecentBuyEntries`). TER(noon 380-390 → 같은날 afternoon 425-435 +12% 추격→익일 손절) 차단. 눌림목(같거나 낮은 재진입)은 통과 — no-chase doctrine

### 13-4. 섹터 배분 전략
- 섹터별 비중 바 차트
- 비중확대/중립/비중축소 스탠스
- **2026-06-14 정규화 dedup(불변식)**: portfolio.sector 가 두 어휘(Yahoo 'Semiconductors' + 내부 kebab 'semiconductors'/'it-software') 혼재 → case-sensitive 중복·모순 stance("반도체 중립+비중축소") 발생. `canonicalizeSectorAllocation` 가 case-insensitive 병합 + 병합 pct 로 stance 재계산 → **섹터 1회·1 stance** 보장. display 정규화(Semiconductors/IT·Software/AI·Cloud 등).

### 13-4a. ETF 전략 (2026-06-04 신설)
- 보고서 stance/sectorAllocation/regionStances 에 grounded 한 ETF 추천 (환각 없음)
- 카테고리(8): broad(코어) / sector(11 GICS+반도체) / **thematic(반도체·AI·청정에너지·바이오·우라늄·방위 등)** / **style(가치·성장·모멘텀·퀄리티·최소변동)** / **dividend(배당성장·귀족)** / region(강세지역 ≤5) / commodity(금·은·원유·종합) / bond(장단기·종합·회사채·물가연동)
- 티커 클릭 → `/company/[ticker]`, 라이브 가격·등락% (livePrices/batch-prices)
- `etfStrategy` 필드 (generate-report-local `buildEtfStrategy`). **ETF 풀 67종**(2026-06-05 30→62 테마/스타일/배당, 06-12 국가 ETF 4종, 06-13 크립토 IBIT/ETHA 신설). stance/sectorAllocation/regionStances grounded 선택, 보고서당 ~18개 노출(8 카테고리). **2026-10-28 미국 레버리지·인버스 11종 추가**(사장님 "QLD·TQQQ·속셀·속스·프로 뭐 다 넣어야지", `lib/etf-leveraged`): QLD·TQQQ·PSQ·SQQQ·SSO·UPRO·SH·SPXU·USD·SOXL·SOXS — 강세면 나스닥 2x 매수·3x 관망, 약세면 인버스 1x 헤지·3x 관망, 중립이면 2x·3x 관망, 반도체(보고서엔 반도체 줄이 없어 기술 섹터 신호로 읽는다 — 10/28 20:5x, 최근 60편에 Semiconductors 0번이라 SOXL/SOXS 가 영영 안 나오던 결함) 비중확대/축소면 SOXL/SOXS. 3배는 매수로 내지 않고 줄마다 단기 경고·작은 비중·-10% 손절. 분류 '레버리지·인버스'(칩 이름은 messages, 사이트 빌드 10/28 18:2x 반영). 종목 포트폴리오는 종전대로 ETF 제외

### 13-4a-2. ⚡ 기회 신호 (S4: Opportunity Signals)
- 숏스퀴즈 후보 + 내부자 매수 클러스터 + topOpportunity 한 줄 요약. 없으면 "현재 포착 없음" 빈 상태 유지(섹션 숨김 안 함).
- **테두리 강조 (2026-06-18, 사용자 "기회신호 칸도 잘보이게 테두리 쳐줘")**: `border-2 border-orange-300 shadow-sm` — 위기포착(빨강) 대비 잘 보이는 주황 테두리. 채워진/빈 상태 양쪽 동일.

### 13-4b. 위기 포착 (S4b: Crisis Alerts)
- 🚨 패널: 내부자 매도 집중 / BB 4d4σ 극단 과매수 / 어닝스 미스 / 기관 이탈 / 가이던스 하향 / 매크로 리스크
- 심각도 배지 (긴급/경고/주의)
- 종목·신호·대응·근거 표시
- Wave 2 병렬 AI 호출 (`invest-crisis`, 600 tokens)
- 데이터: `ctx.institutional` (내부자 sell 패턴) + `ctx.bbWarnings` + 어닝스 + 뉴스

### 13-4c. 🏢 기업 변화 이벤트 분석 (companyChanges, 2026-06-14 event 격상)
- 종전 "매출 X%·마진 Y%" 평면 재무요약 템플릿 → **event 분석**으로 격상 (audit-section-richness fail 해소).
- **eventType 배지** (코드 결정론 분류, 환각/슬롭 불가): 가이던스↑↓·매출 급증/성장/감소·M&A·소송·신제품·규제·계약·임원 변동·긍정/부정. i18n 13종 × 16언어.
- **보유 배지(held)**: 포트폴리오 보유 종목 표시 (코드 단정).
- **💡 whyMatters**: 투자자 관점 영향 (≤70자, LLM 산문 — keyChange 재진술 아님).
- **🔍 nextCheck**: 다음 확인 catalyst (≤40자, LLM, 실제 날짜 없으면 null — 환각 금지).
- 원칙 "숫자는 코드가(eventType/held), LLM은 문장만(keyChange/whyMatters/nextCheck)". audit-section-richness 가 whyMatters 고유성까지 검사(boilerplate 차단).

### 13-4d. ⏳ 조건부 진입 감시 (conditionalEntryWatch, 2026-07-04 이연 이행)
- 매수 hard veto(칼받기/과열/추격)로 이번 발간에서 *무언 탈락*하던 고득점 후보(stage-2 vetoed top 6)를 조건과 함께 노출.
- 조건 결정론 파생(LLM 아님): 과열/추격 → "현재가 -3~-5% 눌림 시 분할 진입 재검토"(가격 명시), 칼받기 → "낙폭 안정(1d 반등+거래량 정상화) 후 재평가".
- 필드 `conditionalEntryWatch[{ticker,name,market,score,vetoReason,condition,refPrice}]`. 리스크 관리(S5) 아래 앰버 카드. i18n `report.conditionalWatchTitle/Desc` ×16.

### 13-5. 주요 리스크 이벤트 (2026-06-14 포트폴리오 민감도 + 예상치/서프라이즈 격상)
- 날짜, 이벤트명, 위험도, 주목 포인트
- **📊 예상치(estimate)/직전값(prev)**: economic-calendar estimate/prev 를 **날짜+이벤트 유형 일치**로 매칭(FOMC 3.75%가 소매판매에 붙는 cross-contamination 방지). forward 컨센서스는 FOMC 등 일부만(Finnhub econ-cal=premium 불가), **직전 실제값은 FRED series units 변환으로 정확단위 제공**(2026-06-14): CPI=%YoY, GDP=%연율, 소매=%MoM, NFP=K. 예상 없으면 직전값을 비교 앵커로 표시. 환각 금지(소스값만).
- **🎯 노출종목 KR 회사명**(2026-06-14 사용자 "KS종목은 이름으로"): affectedPortfolio 의 .KS/.KQ 는 회사명 표시(포트폴리오 name 매핑), US 는 ticker 유지.
- **▲예상 상회/▼하회 영향(surprise)**: 이벤트 유형별 방향성 결정론(FOMC 매파→성장·반도체 압박, CPI 상회→인하 지연, 소매 상회→소비재 수혜 등). 사용자 "예상보다 높/낮을시 영향 알려줘야".
- **🎯 포트폴리오 노출(affectedPortfolio)**: 거시 이벤트 키워드 → 민감 섹터 → 보유 종목 결정론 매핑(FOMC→반도체/성장, CPI→소비/에너지 등). exposureChannel 라벨.
- **▶ 액션**: impact 별 결정론(high=노출종목 비중·헤지 점검 / medium=관망·재평가 / low=모니터). "단순 경제일정 나열" 탈피 — audit-section-richness ⚠️ 해소.

### 13-4a-1. ETF 전략 exposure map (2026-06-14)
- 기존 ETF 추천에 **📐 사이징(sizingHint)**(core 5–10% / satellite 2–4% / 전술 1–3%, tag 결정론) + **⛔ 무효화조건(invalidation)**(action 별: buy=50일선 하회·스탠스 약세 전환 시 축소 / reduce=강세 전환 시 재진입 등) 부가 → 'ETF 추천'을 exposure map 으로 격상. audit ⚠️(무효화/사이징 전무) 해소.

### 13-6. KPI 스트립 (5 pills)
- F&G / SPY 수익률(sparkline) / 10Y-2Y / VIX / FOMC
- 각 pill 툴팁

### 13-7. 메타 정보
- AI 소스 배지 (GROQ/Claude Haiku/Gemini/Fallback)
- 신선도 표시
- 면책 고지

### 13-4. 섹션 카드 (2열, 접기/펼치기)
| 섹션 | 아이콘 | 내용 | 드릴다운 링크 |
|------|--------|------|--------------|
| Market | 📊 | 시장 트렌드 요약 + 불릿 | → `/{locale}/heatmap` |
| Capital | 💰 | 자금흐름 인사이트 + 불릿 | → `/{locale}/intelligence?tab=capital` |
| Company | 🏢 | 기업 이슈 + 불릿 | → `/{locale}/signals` |
| Signals | 📡 | 트레이딩 신호 + 불릿 | → `/{locale}/insider` |

### 13-5. AI Outlook 바
- "🔮 AI Outlook" + 아웃룩 텍스트

### 13-6. 금리 커브 + 변동성 카드 (2열 그리드, 동적 로드)
**파일**: `src/components/YieldCurveCard.tsx`  
**데이터**: `/api/yield-curve` (FRED CSV 무키, 1h Redis 캐시; `source: fred\|fred-stale(>7일)\|empty`)

- 현재 · 1주 전 · 1개월 전 · 3개월 전 수익률 곡선 4선 오버레이 (과거 비교 토글)
- 수익률 테이블 (1M~30Y, 9 만기)
- 2s10s · 3m10y 스프레드 배지 (역전 시 빨간 경보)
- 스프레드 시계열 Area 차트 (최근 90일) — 2s10s/3m10y 탭 전환
- TIPS 실질금리 곡선 (5Y~30Y, 5 만기) — 탭 전환
- Breakeven 인플레이션 (5Y, 10Y 일별 시계열 90일)

**`VolatilityCard`** — `/api/volatility` (Yahoo Finance chart → CBOE CDN fallback, 30min 캐시; `source: yahoo\|cboe-fallback\|mixed\|stale\|empty`)
- VIX 기간 구조 바 차트: VXST(9일) / VIX(30일) / VXMT(6개월)
- 콘탱고/백워데이션/험프형 레짐 배지
- 90일 VIX 이력 Area 차트 (20/30 기준선)
- VVIX (VIX의 변동성) 표시

## 13b. 지난 추천 성적 (`/track-record`) — 신규 (2026-10-25)

사장님 "이런 전향적 연구 안 하냐". 매수 추천 전부를 같은 규칙으로 다시 채점해 숨김없이 보인다(ChatGPT·agy·Claude 셋 다 '시장 분리·중앙값·미진입/추적 중 따로·고르지 않은 전체 목록'). 보고서 맨 위 성적 카드는 5/30 사장님 요청으로 뺐으므로 **따로 둔 페이지**이고, 보고서 추천 칸 머리의 '지난 추천 성적 보기 →' 링크와 하단 메뉴 '추천 성적' 링크로 들어온다.
- 데이터: `data/scorecard.json`(gitignore) ← `scripts/scorecard.mjs`(cron `scorecard` 19:25 매일). 서버 컴포넌트가 파일을 읽는다(revalidate 1h). 없으면 "아직 계산된 성적이 없습니다".
- 광고 적중(2026-10-26): 쇼츠 끝 카드·롱폼 끝 광고·소개 썸네일의 "AI 추천 실제 수익 +N%" 은 성적표의 `hits`(끝난 이익 추천, 종목당 최고, 같은 규칙) 중 20% 이상만(`lib/best-hit hitsFromScorecard`). 옛 판정표는 HPSP 6/13 을 +26.8% 로 적었지만 추천대로면 +15.0% 였다. 20% 이상이 없으면 숫자 없이 브랜드만.
- 성적 설명 롱폼(2026-10-26, 사장님 "이거 관련 영상 만들어서 롱폼으로 올려 · flowvium 광고 넣고"): `scripts/video/make-track-record-video.mjs --script <대본 json>` — 사람이 쓰고 ChatGPT·agy·Claude 가 검토한 대본, 미국·한국 숫자는 `data/scorecard.json` 과 대조(다르면 안 만듦), 카드 화면 + 정리 장면은 실제 /ko/track-record 화면, 멜로 음성·자막·배경음·-14 LUFS, 끝 광고 `brief-ad-flowvium.mp4`, 보고서 중엔 안 돎·쇼츠와 같은 렌더 락. 적중 숫자가 없으면 롱폼 광고는 브랜드 판을 가운데로(make-brief-ads).
- 채점(`lib/judge-outcome` · `lib/scorecard`): 추천 뒤 처음 열린 장부터 14일 · 매수 가격대에 닿아야 산 것(진입가 = min(시가, 가격대 상단)) · 손절가·목표가는 실제로 닿았을 때(갭이면 시가) · 안 닿으면 14일째 종가 · 같은 종목 14일 안 재추천은 한 번 · 지수는 같은 날 시가→종가(SPY/코스피).
- 시장별 카드(미국/한국 — 합친 숫자 없음): 끝난 건수 · 전체 중 사지 못함/따라가는 중 · 돈을 번 비율 · 가운데 수익(평균) · 지수와 비교(가운데) · 손절로 끝남 · 목표가 도달 · 가장 나빴던 추천.
- 달별 표(추천한 달) · 최근 끝난 추천 30건 표(손익 상관없이 최신순; 폰에서 미국은 티커, 넓은 화면은 이름).
- 시장 매수 축소 안내: 성적표 판정이 '줄임'이면 그 시장 칸 위에 한 줄(보고서 KR 칸에도 `report.marketReducedKr`).
- i18n: `trackRecord.*`(ko/en/ja), `footer.trackRecord`, `report.trackRecordLink`, `report.marketReducedKr`.

---

## 13c. 한국 증시 마감 기록 (`/market-close`) — 신규 (2026-11-11)

11/11 성장 점검 개선안 A(Claude·agy·ChatGPT 3/3): /report 는 한 주소가 하루 다섯 번 바뀌어 검색에 쌓이는 게 없다 → 날짜마다 주소 하나.
- `/ko/market-close/YYYY-MM-DD` — 마감 지수(네이버 금융) · 장별 문단(마감판 영상 대본의 관문을 지난 문장: 숫자 근거·당위 문장·장중 숫자·agy 대조) · 장마다 그 문장이 기댄 기사 출처 · 본문에 나온 종목 → 종목 페이지(사이트맵과 같은 집합, 긴 이름 우선, 두 글자 이름은 장 제목일 때만) · 앞뒤 날짜 · 보고서 링크. NewsArticle JSON-LD. 서버 렌더(revalidate 1h).
- `/ko/market-close` — 날짜 목록(최신순).
- 본문이 한국어뿐 — 다른 언어판은 noindex + canonical=한국어판, 사이트맵엔 한국어판만.
- 기록: `make-market-brief --edition krclose` 가 대본 확정 뒤 `data/market-close/<날짜>.json`(cron 자동 커밋). 오전판(krmid)은 장중 숫자라 남기지 않는다. 규칙 `src/lib/market-close.mjs`, 읽기 `src/lib/market-close-data.ts`, 테스트 `scripts/lib/market-close.test.mjs`.
- 보고서 지표 줄 아래 '지난 한국 증시 마감 기록 →' 링크.
- 블로그(개선안 E, 11/11): 아침 블로그 글(make-blog-post → 네이버·Blogger 같은 md) 끝에 그날 이전 가장 최근 마감 기록 + 글에 나온 한국 종목 페이지(풀에 있고 한국어 이름을 아는 것) 링크, utm_source=blog·utm_medium=daily-blog. `scripts/lib/blog-site-links.mjs`(+test).
- 아직 없음: 반대 견해 문단(마감판 대본에 없다). 재측정 12/09·12/23(18개+ 페이지, 색인 10+, 7일 검색 클릭 5+).

## 14. 비교 분석 (`/compare/[slug]`)

**파일**: `src/components/pages/ComparePage.tsx`

### 14-1. 티커 셀렉터 (3열)
- 기업 A 검색 / VS 버튼 / 기업 B 검색

### 14-2. 퀵 요약 바 (양사 로드 시)
- 시가총액 티어 · 체인 역할 · 갭 스코어(승자 강조) · IB 활동(승자 강조)

### 14-3. 매출 믹스 차트 (수평 바)
- Top 5 세그먼트 양사 비교 (파랑 vs 청록)

### 14-4. 양사 병렬 컬럼 (`CompanyColumn`)
각 컬럼:
- 헤더 카드 (아바타·이름·섹터·역할·시가총액)
- **라이브 주가·등락률** (Yahoo Finance `/api/stock-price`, USD/KRW/EUR/GBP/JPY 통화 접두사 자동)
- About (설명·설립·직원수·본사)
- 매출 바 (Top 5)
- 뉴스 갭 신호 (갭·IB·미디어 점수 바)
- 기관 신호 Top 3
- 캐스케이드 패턴 Top 3
- 주요 관계사 Top 5

### 14-5. 인기 비교 쌍 (하단 링크)
- NVDA vs AMD · TSLA vs RIVN 등

---

## 15. OSINT 인텔리전스 (`/osint`)

**파일**: `src/components/pages/OSINTPage.tsx`  
**탭**: `social` | `crypto` | `sanctions` | `corporate` | `guide`

---

### 탭 1: 소셜 (`social`) — LIVE 배지
**데이터**: `/api/osint/social`

- 인물 필터 (전체 / Fed Members / 개별 인물 칩)
- 발언 카드:
  - 플래그·이름·역할 · Fed 투표권 배지
  - 제목·요약
  - 감성 배지 (Hawkish / Dovish / Bullish / Bearish / Neutral)
  - 영향도 배지 (HIGH / MEDIUM / LOW)
  - 캐스케이드 체인 필 (해당 시)
  - 소스 아이콘 (X / Newspaper) + 날짜

---

### 탭 2: 크립토 (`crypto`)
**데이터**: `/api/osint/crypto` (Blockchain.info / Etherscan)

**주목 지갑 목록** (사전 로드):
- Satoshi Genesis · Binance Cold · Ethereum Foundation · Vitalik Buterin · US DOJ Seized BTC
- 카드: 체인 배지·레이블·메모·탐색기 링크·주소(모노스페이스)
- 데이터 로드 시: 잔고·TX 수·리스크 (3열 그리드)

**직접 분석 검색**:
- 지갑 주소 입력 + 체인 선택 (Auto / ETH / BTC)
- 결과: 잔고·총수신·총송신·TX 수 (4열)
- 리스크 플래그 필 / ✅ 위험 없음
- 최근 TX 테이블 (해시·시간·금액·방향 ↑↓)

---

### 탭 3: 제재 (`sanctions`)
**데이터**: `/api/osint/sanctions` (OFAC SDN 리스트)

- 총 엔트리 수 + 자동 업데이트 표시
- **그룹 서브탭** (동적): Russia · Iran · DPRK · SDGT · Cyber · China
- 엔트리 테이블: 이름·유형·프로그램·비고
- 직접 검색 → 결과 카드 (이름·프로그램·유형·비고)

---

### 탭 4: 기업 (`corporate`)
**데이터**: `/api/osint/corporate` (OpenCorporates)

- **프리셋 쿼리** (Gazprom · Wagner Group · Alibaba · Huawei)
- 기업 결과 카드: 이름·관할권 플래그·등록번호·유형·설립일·해산일(빨강)·주소·외부 링크
- 직접 검색 + ICIJ Offshore Leaks / OpenCorporates 외부 링크

---

### 탭 5: 가이드 (`guide`)
6가지 OSINT 방법 카드 (아이콘·제목·설명·링크):
1. 주요 인물 발언 추적
2. 블록체인 자금 추적
3. OFAC 제재 명단 검색
4. 기업 구조 추적
5. 실물자산 추적
6. 공개 기록 활용

---

## 15b. 관심 종목 (`/watchlist`) — 신규

**파일**: `src/components/pages/WatchlistPage.tsx`  
**데이터**: localStorage + `/api/stock-price/[ticker]` (Yahoo Finance v8, 15min cache)

- 종목 추가/삭제 (최대 30개, localStorage 저장)
- 실시간 주가·일간 변화율·변화금액 표시
- 시장 상태 배지 (정규장·프리마켓·애프터마켓)
- 5분 자동 갱신 + 수동 갱신 버튼
- 16개 언어 i18n 지원

---

## 16. 어드민 로그 (`/admin/logs`)

**파일**: `src/components/pages/AdminLogsPage.tsx`  
**데이터**: `GET /api/admin/logs` + `GET /api/admin/health` + `GET /api/admin/metrics-health` + `GET /api/admin/metrics-db`

- 구조화 로그 뷰어 (레벨별 색상: debug / info / warn / error)
- 로그 전체 지우기 버튼 (`DELETE /api/admin/logs`)
- 수동 새로고침
- **Deploy & Health 카드** (상단)
- **Metrics DB 카드** — per-metric 최신값·업데이트 시각 테이블 (그룹·상태 필터, 상대 시각 표시, staleness 색상 코딩)
  - 커밋 SHA / 브랜치 / 배포ID / 리전 / env
  - 유료 API 활성 상태 (UW / Polygon / TwelveData / Gemini / AV / vLLM)
  - **트래킹 캐시 키 16개** (populated/missing 카운트)
    - 정적: insider-trades, ownership-alerts, nport-holdings, options-flow, block-trades, korea-flow, short-interest, market-caps, fg:v4:SPY, 13f-signals, latest-updates
    - 동적(날짜/시간 변수): capital-flows:v5(yahoo/twelve), macro-indicators:v4, fedwatch:v1, credit-balance:v2
  - 로그 버퍼 상태 (error/warn 수)
- **Metrics Status 카드** (신규) — 개별 수치별 주기 헬스
  - 30분 크론 `/api/cron/verify-metrics` 가 저장한 스냅샷 표시
  - 요약 4칸: 정상(ok) · Degraded · Error · 전체
  - 그룹 필터 (fear-greed / capital-flows / macro / fedwatch / credit / cache)
  - "Verify now" 버튼 — 크론 주기 기다리지 않고 즉시 재검증
  - 개별 지표 카드 (error 먼저, degraded, ok 순 정렬)
    - 각 행: 지표명 · 값 · 소스 · 상태 아이콘 (✕/⚠/✓)
    - tooltip: lastError / details JSON

---

## 17. 공유 UI 컴포넌트

| 컴포넌트 | 설명 | 트리거 |
|---------|------|--------|
| `StockSupplyModal` | 종목 수급 차트 모달 | 신호/뉴스갭 페이지 "수급" 버튼 |
| `HeroSearch` | 전역 검색 오버레이 | Cmd/Ctrl+K |
| `ShareButtons` | 소셜 공유 버튼 | 각 페이지 헤더 |
| `SupplyChainMap` | ASCII 공급망 네트워크 뷰 | 기업 프로필 "터미널 뷰" 토글 |
| `MiniGraph` | SVG 애니메이션 캐스케이드 그래프 | 홈페이지 |
| `guru-methodologies` | 투자 구루 8명 매수/매도 원칙 DB + AI 프롬프트 주입 유틸 | `/api/investment-strategy` AI 포트폴리오 생성 시 |
| `error.tsx` / `global-error.tsx` | 청크 로드 에러(재배포 후 해시 교체) 세션당 1회 자동 새로고침 복구 + 재시도 UI | 클라이언트 런타임 크래시 / ChunkLoadError |

---

### CompanyPage 섹터 지표 live overlay
-  client-side fetch →  state
- keyData 라벨 매칭 (WTI, 천연가스, 연체율, ISM, 10년물, Fed Funds) → live 값 교체
- live 값 있으면  뱃지 표시 (초록색)

### CascadeDetailPage AI 자동 기록 이벤트
-  fetch →  state
- historicalOccurrences 섹션 아래 날짜 내림차순 표시
- 각 이벤트에  배지

## 18. 백엔드·인프라 기능

### 검색엔진 노출 (2026-11-07 — 사장님 "사이트 방문자수 늘리려면?", ChatGPT·agy·Claude 상의)
- 실측: 방문자 하루 3~10명, 외부 가입 0, 유튜브 설명란 링크 클릭 45일 29회.
- 언어판 주소(hreflang): `src/lib/seo-alternates.mjs` — 사이트 언어(i18n/routing en·ko·ja)만. 종전엔 16개를 알려 13개가 404.
- 종목 페이지 제목·설명: `src/lib/company-seo.mjs`(+`company-seo-data.ts`) — 한국어 화면은 "삼성전자(005930) 주가·실적·주요 거래처". 이름은 종목 풀 → DART 기업코드표 → 큐레이션 순. 문구 `messages/*.json` seo.companyTitle·companyTitleCode·companyDescription.
- 사이트맵 종목: 큐레이션 + 종목 풀 한국 종목 중 이름 아는 것(종전 한국 3개).
- 보고서 설명 `seo.reportDescription`(종전 한국어 화면에 영어).
- 반영 2026-11-08 03:33 KST(빌드 ZiIUX6NX…). 네이버 소유 확인 태그: `.env.local` NEXT_PUBLIC_NAVER_SITE_VERIFICATION → `src/lib/seo.ts` verification.other(모든 페이지 head). 빙(msvalidate.01)·구글 새 속성 코드 2026-11-08 21:31 반영. 구글은 기존 코드도 남겨 둘 다 낸다 — 환경변수 한 칸에 쉼표로 여러 개(`src/lib/seo-verification.mjs`). 기존 값 끝의 줄바꿈도 이때 없어졌다.
- 네이버: 11/08 20:13 소유 확인·사이트맵 제출(Mac mini2).
- 11/11 성장 점검 3/3 상의(Claude·agy·ChatGPT, 그림 첨부) 채택 D·B·A — `reports/growth-2026-11-11.md`. 반영(11/11 16:44): 홈 과장 문구 → 사실 문구(ko·en·ja hero), 보고서의 모델 이름·'캐시됨' 표시 제거, 보고서 회차 이름 noon·midnight 한국어(`investment-strategy/history`), 한국어 종목 화면 제목·경로를 그 언어 회사명으로(`displayName`), `/api/price-history` 를 달력 N일로 자름(`src/lib/price-window.mjs` — '90일'이 105일이던 것, 삼성전자 −1.44%→−23.5%). 남은 일 A(날짜 주소 마감 시황 페이지). 재측정 11/18(D)·12/09·12/23(A·B). 남은 일: 날짜별 대표 보고서 1편/일 주소.
- 11/11 보고서 FOMC 배지: 인하 확률만 보여 시장이 인상 100% 인 날 'Dec 10 0%' 로 본문과 반대로 읽혔다(agy 검수). 가장 유력한 결과(인상·동결·인하, 인하는 25·50·75bp 합)와 확률을 보인다 — `src/lib/fomc-headline.mjs`, 테스트 `scripts/lib/fomc-headline.test.mjs`. 본문의 '12월 인상 100%'는 Yahoo ZQF27 95.82(내재 4.18% vs 실효 3.88%)로 맞음.
- 11/11 보고서 '장 상황'(한국장·미국장 개장 전/장중/마감)을 회차 이름 상수가 아니라 실행 시각으로 계산 — `src/lib/market-phase.mjs`(KRX 09:00~15:30 KST, NYSE 09:30~16:00 ET·프리마켓 04:00, 서머타임은 시간대로). 회차가 14:30·05:30·20:00·22:30 으로 옮겨지고 서머타임이 끝나 다섯 중 넷이 틀렸다(14:35 보고서가 장중 숫자를 '당일 종가 확정'이라 씀, agy 검수). generate-report-local 의 sessionFocus·내러티브 프롬프트, `src/lib/investment-prompts.ts` 두 곳. 거래소 휴일은 모름(평일=개장). 테스트 `scripts/lib/market-phase.test.mjs`.
- 11/13 장 상황을 프롬프트에 짧은 말(장중·마감·개장 전)로 넣고, 숫자의 성격·금지어('마감'·'종가')는 따로 한 문장(`phaseNote`) — 괄호 설명이 든 값을 넣자 모델이 "장중 (숫자는 확정 종가 아님) KOSPI가" 처럼 괄호째 옮겼다(11/12 14:35 실측).
- 11/11 보고서 지난 회차 탭 이름표·시각도 만든 시각에서 — '오후 (아시아장 마감 후)·16:00' 이 14:35 회차(한국장 장중)에 붙어 있었다. `sessionTabLabel`(lib/market-phase) → '오후 (한국장 장중)', 시각은 generatedAt(KST).
- 11/13 '마지막 실제 공개' (사장님 지시): 22:00 보고 첫 줄 = `node scripts/report-first-line.mjs` → "마지막 실제 공개 MM/DD HH:MM · 예비 N시간". 공개 시각은 채널 RSS(로그인 없이 공개 영상만, DB 아님), 48시간 넘거나 못 읽으면 🚨 비상(종료코드 2). check-stall [14] 가 20분마다 같은 기준으로 감시. `scripts/lib/public-upload.mjs`(+test).
- 11/18 쇼츠 5원칙(사장님 11/18 — 전 채널) + 11/17 3-AI 교차검증 채택안: ① 대본 뼈대 넷을 돌려 쓴다 — 최근 120일 경제·증시 쇼츠 50만+ 중 구성이 다른 넷(통념 뒤집기·위기와 버팀선·결론 먼저 비교·놀라운 사실과 반전)의 구성 순서·분량만 프롬프트에(출처 영상 내용·문장 금지), 직전 편과 같은 뼈대 금지, 출처 URL 은 메타 `skeletonSrc`·DB `shorts_published.skeleton` ② 1번 장면 첫 문장 15자 이내 결론·위기·반전(질문형 첫 문장 규칙은 한 이슈 편에서 뺌, 브리핑만 opener) ③ 첫 장면 0~3초 세 컷 — (12/05 바뀜: 아래 '첫 3초 임팩트' 줄) 헤드라인 숫자 카드(없으면 바짝 당긴 컷) → 당긴 컷 → 다른 높이로 당긴 컷, 자막 한 줄씩 ④ 마지막 장면에 저장 요소 — 원문에 날짜·코드 말고 진짜 숫자가 둘 이상이면 "기억할 숫자", 아니면 "기억할 것 둘. 첫째·둘째"(숫자 없는 기사에서 숫자를 짜내지 않게, 판정과 메타 `saveItem`·`saveMode` 가 같은 것을 센다) ⑤ 구독 권유는 그 사안 이름이 든 문장을 편마다 돌림. 어기면 대본 다시 씀. 메타 `firstCaption`·`saveItem`·`openingCard`·`subCtaText` 로 22:00 보고에 편마다 한 줄. `scripts/lib/shorts-skeleton.mjs`(+test 23)·`shorts-opening.mjs`(+test 12).
- 11/13 쇼츠 주간 채널 지침(사장님 11/12 — 반복·대량생산 정책 대비): 매주 월 09:00 KST `scripts/channel-guide.mjs`(cron-runner `channel-guide`)가 지난 주(2~9일 전 공개, 내린 편 제외) 48시간 조회 ÷ 같은 날 또래 중앙값으로 구성 갈래(화면 배치 classic/zoom·첫 문장 anchor/question·첫 장면 움직임 push/still) 비중을 다시 쓴다 → `data/channel-guide/flowvium-shorts.json`(제작이 읽음) + `.md`(지침 1장). 비중은 lift 비례·바닥 20%, 표본 8편 미만이면 반반. 제작은 이 파일만: video-publish 가 편마다 고르고(종전 explore-slot 고정 25/75·50/50·50/50 은 지침이 없을 때 기본값), 바로 앞 편과 셋이 같으면 하나를 바꾼다. 상시 쇼츠도 편마다 배치·움직임을 지침대로(자식 프로세스로 굽는다 — 10/28~11/13 전부 classic·still 이었다). `scripts/lib/channel-guide.mjs`(+test 9).

### API 라우트 전체 목록

Redis 미설정 환경에서는 `@/lib/memory-cache` 모듈 레벨 in-memory cache 가 warm
function instance 내에서 폴백으로 작동 (daily-brief, market-heatmap, short-interest,
ownership-alerts 적용).

| 엔드포인트 | 데이터 소스 | Redis 캐시 TTL |
|-----------|-------------|---------------|
| `/api/daily-brief` | EXAONE vLLM → GROQ → Gemini | 26h |
| `/api/investment-strategy` | 전 탭 컨텍스트 종합 + Yahoo v7 배치 19종목 → GROQ/Qwen/Gemini (v6 키: 일별 1회 갱신; 폴백 5min 캐시) | 12h Redis / 4h mem |
| `/api/signals` | EDGAR 13F (Redis `flowvium:13f-signals:v1`) | 7일 |
| `/api/news-cascade` | RSS 5개 피드 + 통합 AI 체인 (GROQ 8b, skipVllm=true, preferSmallModel); Redis 분산 락(90s) 썬더링 허드 차단; 한자 혼입 0% guard | 기사별 24h (cascade>0만) / 목록 1h~12h |
| `/api/capital-flows` | Twelve Data → Yahoo v7 spark batch → Nasdaq public API (5-concur/200ms) → Finnhub (FINNHUB_KEY); `source: live\|stale\|empty` | 4h |
| `/api/macro-indicators` | FRED CSV + FRED API; `source: fred\|mixed\|static` + `liveCount/staticCount` (일부 indicator 만 live 일 때 mixed) | 25h (일별 키) |
| `/api/fedwatch` | CME FedWatch | 4h |
| `/api/fear-greed` | CNN 방식 + Yahoo Finance | 4h |
| `/api/credit-balance` | per-country live overlay: us=FRED·tw=TWSE 실시간(liveCount 2/7), kr/jp/cn/eu/in=정적(소스 차단·미구현); 정적 entry는 source에 "(static est.)" 마커 + liveData=false (live처럼 보이던 라벨 정직화, 2026-06-05); `source: live\|mixed\|static` + `liveCount/staticCount` | 24h |
| `/api/narratives` | 8개 매크로 테마 라이브 intensity (relatedTickers stooq 모멘텀 + relatedSectors ret4w); `source: live\|static` + liveCount; 정의는 정적(구조적) overlay 만 라이브 | 4h |
| `/api/flow-analysis` | capital-flows + 통합 AI 체인 (vLLM → GROQ → Qwen → Gemini, skipVllm=true로 GROQ 70b부터) | 4h |
| `/api/insider-trades` | EDGAR Form 4; `source: edgar-form4\|edgar-form4-stale\|empty` | 캐시 |
| `/api/insider-kr` | **KR 임원·주요주주 지분공시 시장 피드** (`data/insider-kr-feed.json`, scan-insider-kr.mjs 산출, 최근 60일·408종); `source: live\|stale\|empty` (2026-06-17) | 파일(크론 2x/일) |
| `/api/insider-kr/[ticker]` | **KR 종목별 내부자 지분공시** — DART `elestock.json`(임원·주요주주 특정증권 소유)+`majorstock.json`(대량보유 5%룰); `source: dart-live\|dart-stale\|empty\|not-applicable` (2026-06-17) | 12h Redis |
| `/api/ownership-alerts` | EDGAR 13D/13G; `source: edgar-13dg\|edgar-13dg-stale\|empty` | 캐시 |
| `/api/nport-holdings` | EDGAR N-PORT-P; `source: edgar-nport\|empty` | 캐시 |
| `/api/block-trades` | Polygon (API 키 필요) | 5분 |
| `/api/options-flow` | Unusual Whales (API 키 필요) | 캐시 |
| `/api/iv/[ticker]` | Yahoo v7/finance/options 풀체인 + Bloomberg-style 콜-풋 패리티 + Brent BS 역산; `source: live\|cached\|error` | 4h Redis + 24h stale |
| `/api/iv-screener` | 31 종목 mget 캐시 + 무작위 3 lazy 계산 + 영구실패 1h negative cache; `source: live\|cached\|mixed\|partial\|error` | 4h Redis |
| `/api/cron/iv-prewarm` | iv-screener watchlist 31종목 IV 사전 워밍 (concurrency 4); `source: live\|error` | 4h Redis + 24h stale + 1h neg cache; 평일 13:30 UTC / 18:00 UTC 2x/일 |
| `/api/korea-flow` | KRX → Naver(foreign-only) → Yahoo(price-only) cascade; `source: krx\|naver-fallback\|yahoo-price-only` | 캐시 |
| `/api/short-interest` | EDGAR 13F + FINRA 일간 공매도율; shortRatio(DTC): FINRA monthly 403(Cloudflare) → null 유지 | 캐시 |
| `/api/market-heatmap` | iShares ETF CSV + Stooq(JP/EU) + Yahoo v8(KR/TW/IN/CN/EU-fallback) + CNBC(지수) | 15m Redis; EU 79/80 (98.75%) |
| `/api/market-caps` | 정적 band 분류 (allCompanies); 단일 ticker 시 Yahoo v8 chart 의 live cap; `source: yahoo-live\|static-band` | map 24h CDN; 단일 ticker 4h CDN (장중 변동 반영) |
| `/api/sector-pe` | Yahoo Finance v8 (no auth) | 4h Redis; 11개 SPDR 섹터 ETF; price + changePct + ytdReturn + 52주 범위 |
| `/api/sector-metrics` | Yahoo Finance (CL=F, ^TNX) + FRED CSV (MHHNGSP, DRCCLACBS, DFEDTARU) + Redis ISM 캐시 | 6h Redis |
| `/api/cascade-events` | Redis `flowvium:cascade:events:v1` | Redis (크론 갱신) |
| `/api/cron/log-cascade-events` | Yahoo Finance 10d prices + AI 체인 설명 생성 (주간 크론) | Redis LPUSH, TTL 180일 |
| `/api/price-history?ticker=X&days=N` | Stooq daily CSV | 1h Redis + 30min memory |
| `/api/batch-prices?tickers=A,B,...` | Yahoo Finance v7 quote (최대 120 티커) | 5분 메모리 (티커별) ← iter117 |
| `/api/stock-supply` | (ticker별 on-demand) Yahoo v8 + EDGAR Form 4 + Redis 13F live overlay; `source: live\|price-only\|ownership-only\|static` | 1h Redis (3h→1h: 가격/거래량 신선도) |
| `/api/company-financials/[ticker]` | SEC XBRL | 캐시 |
| `/api/company-signals/[ticker]` | 종목별 시그널 통합 (UOA Redis `flowvium:iv:v1` unusual[] · 거래량 버스트 Yahoo 5분봉 라이브 · 공급계약 Redis `supply-chain-signals:v1` ticker 필터 금액·매출대비% · 수주잔고 `data/backlog.json` SEC RPO; KR 은 표준 수주잔고 부재→계약 flow 대체) — 전 1338 company page 노출 (2026-06-13) | 10min CDN |
| `/api/manipulation-risk/[ticker]` | 작전주(펌프&덤프) 의심 결정론 스코어 0-100 — 급등+거래량폭발+저유동성+펀더갭 동시발화 + 사전 매집(accumulation) + 투자자 수급분산(Naver) + **거래소 공식 시장경보 매칭(KR, surveillance 필드 — 소수계좌 거래집중=선행 flag)**. Yahoo 일봉+financials.json+KIND 시장경보 (2026-06-14) | 10min CDN |
| `/api/market-alerts` | **KR+US 공식 시장경보 병합** 라이브. KR=KIND 투자주의/경고/위험·소수계좌. US=SEC 거래정지(EDGAR FTS)+FINRA Reg SHO threshold(FTD)+Nasdaq/UTP halts(LULD/T12/H10). `?region=KR\|US`·`?fewAccount=1`·`?category=`·`?ticker=`. counts{kr,us}, source{kr,us} (2026-06-14) | KR 3h·US 2h Redis |
| `/api/fund-flows` | **ICI 주간 ETF net issuance 실측**(창설/상환 기반 공식 추정, $M) — total/equity/domestic/world/bond/commodity 5주 시계열. 자산이동 '가격 proxy' 한계 보완(진짜 flow). thesis flow-claim(true_flow US)·macro prompt 소비. `measurement: estimated_net_issuance`, 주간 지연 명시 (2026-07-04) | 12h Redis (stale 10d) |
| `/api/tic-flows` | **TIC 월간 외국인 미국채 보유 실측**($B) — Treasury SLT Table 5 파싱(일본/영국/중국/대만/한국/전체), 1m/3m/12m 델타. 월간·~6주 지연이라 flow claim 미발화, macro prompt [TIC] 배경 블록 전용. `measurement: measured_treasury_holdings_monthly`, 실패 시 stale 45d→502 (2026-07-04, 이연 이행) | 24h Redis (stale 45d) |
| `/api/client-log` | **프런트(브라우저) 에러 수집** — POST: ClientErrorReporter(layout 전역 'use client', error+unhandledrejection, sendBeacon, 세션 10건·60s 디바운스)가 보고. IP 분당 10건 rate-limit·2KB 컷 → Redis ring 500건/7d + logger.warn. GET(CRON_SECRET): `?sinceMin=` 건수+샘플 — cron-runner runMonitor 25분창 소비, 3건+ 결함 surface. 실사용자 렌더 예외 사각 해소 (2026-07-04) | Redis ring 7d |
| `/api/pv` | **방문자 측정(자가호스팅)** — POST: PageViewBeacon(src/hooks/usePageView.ts, layout 전역 'use client', 경로 바뀔 때 sendBeacon {p,r,u}, navigator.webdriver 면 안 보냄). 봇 UA 거름(visits-core.mjs), IP 분당 60건·1KB 컷 → data/visits.db `page_views`(날 KST·경로·로케일·유입 호스트·utm·국가·하루짜리 방문자 해시). 쿠키·IP·쿼리 저장 없음. 요약 `scripts/visits-report.mjs`. Vercel Analytics 가 자가호스팅에서 꺼진 뒤 측정 공백 해소 (2026-09-25) | SQLite(별도 파일) |
| `/api/company-kr/[ticker]` | DART OpenAPI (fnlttSinglAcntAll **연결(CFS)→개별(OFS) 폴백** — 자회사 없는 단일법인(HPSP 등) 복구 2026-06-14 + company.json 기업메타: 영문명/대표/설립일/본사/홈페이지/업종 2026-06-03). ETF/ETN/펀드는 DART 법인 아님 → `notApplicable` 200(404 오탐 제거) | 24h Redis (corp-code 30d) |
| `/api/company-kr/list` | DART CORPCODE.xml + company.json (companies-kr.ts 기반) | 7일 Redis |
| `/api/company-filing/[ticker]` | **사업보고서 본문 섹션** (DART 사업보고서·SEC 10-K) — `filings` DB(SQLite 읽기전용) 에서 사업의 내용/주요제품/매출구성(제품 vs 상품 되팔기)/연구개발/MD&A/리스크 + `resaleRatio`. `ingest-filings.mjs`(run-report.bat 매 사이클, 커서순회 40종/회 + 신규 filing_id 만 다운로드)가 적재. 심판 심층챗 본문 grounding + 보고서 종목선정 forensic (2026-06-18 사용자 "사업보고서 뜰때마다 db에 본문 저장 + US도") | DB(보고서 발행시 갱신) |
| `/api/company-desc/[ticker]` | 사업개요 동적 생성 — DART grounded → 로컬 Ollama(qwen3:8b), 환각방지 프롬프트. **정적 하드코딩 금지**(2026-06-03) | 45일 Redis |
| `/api/company-recs/[ticker]` | Yahoo Finance v6 recommendationsbysymbol + v7 quote | 1h CDN |
| `/api/analyst-target/[ticker]` | Finnhub price-target + recommendation | 24h CDN |
| `/api/translate` | 통합 AI 체인 (vLLM → GROQ 8b → Qwen → Gemini, skipVllm=true, preferSmallModel=true) | 30일 |
| `/api/ai` | vLLM → Gemini | 7일 |
| `/api/osint/social` | 정적 데이터 | 캐시 |
| `/api/osint/crypto` | Blockchain.info / Etherscan | 캐시 |
| `/api/osint/sanctions` | OFAC SDN XML | 캐시 |
| `/api/osint/corporate` | OpenCorporates | 캐시 |
| `/api/admin/logs` | Redis `flowvium:log:recent` | — |
| `/api/admin/health` | Redis probe + env 검사 | — |
| `/api/admin/metrics-health` | Redis `flowvium:metrics-health:v1` | 2h |
| `/api/admin/metrics-db` | Redis hash `flowvium:mdb:v1` — per-metric 최신값 DB | 72h |
| `/api/cron/verify-metrics` | 자기 API 순회 probe → Redis 스냅샷 + metrics-db hash 갱신 | 2h |
| `/api/earnings` | Finnhub 실적 캘린더 (KST 날짜 + 기업명 + 무료 티어 60 req/min) | 2h |
| `/api/economic-calendar` | Finnhub 경제 캘린더 (실제값·예상치·이전값 포함, 정적 fallback) | 4h |
| `/api/market-movers` | Yahoo Finance v7 batch — S&P 500 상위 50개 당일 급등·급락 Top 5 각 | 15m |
| `/api/judge-chat` (GET/POST/DELETE) | 매수·매도 심판엔진 채팅 — LLM(callAI vLLM우선) + 룰/doctrine + 실시간 금융API(종목감지 후 병렬수집) + 최신리포트. AISVI+RAG 모드 시 버핏서한 bge-m3 의미검색(`src/lib/rag.ts`, EMBED_URL `:8100`) 추가. per-user 히스토리 GET list/get·POST·DELETE. SSE 스트리밍(progress: detect→queue→resolve→gather→research→judge). vLLM 전역 세마포어(`llm-gate.ts`). 챗 학습 폐루프(반복결함→프롬프트 주입). 결정론 sanitize+검증로그. IP 시간당 60 레이트리밋(loopback/사설 IP 면제). `src/lib/judge-engine.ts` | 무캐시(force-dynamic) |
| `/api/blog-img/[file]` (GET, 2026-11-19) | 블로그 글(Blogger·네이버)에 넣는 카드 그림을 내준다 — `scripts/lib/blog-cards.mjs` 가 `reports/blog-img/`(git 제외)에 그린 JPEG. 이름은 `[a-z0-9-].jpg` 만(다른 이름은 404), 이름에 내용 해시가 있어 바뀌지 않는다 | 1년 캐시(immutable) |
| `/api/judge-chat/share` (POST/GET) | 심판엔진 대화 링크 공유 — POST 가 대화 스냅샷 생성(Redis), GET 으로 `/share/[id]` 읽기전용 페이지가 조회 | 무캐시(force-dynamic) |

---

---

## 19. 위성 공급망 추적 — 전면 제거됨 (2026-06-06)

**상태**: SAR/Sentinel 기반 공장 활동 추정이 **부정확**하여 기능 전체 제거(2026-06-06). nav 메뉴는
2026-05-27 제거됐고, 잔여 백엔드(크론·`/api/satellite-signals`·`/api/satellite-image`·
`/api/cron/satellite-scan`·`SatellitePage`·`scripts/satellite-factory-scan.mjs`·supply-chain
satellite 소스 주입·i18n 16언어·vercel cron·`npm run scan:satellite`)까지 일괄 삭제.
Copernicus 자격증명(.env.local)은 보존(추후 재활용 대비).

---

## 19b. 가상계좌 (Paper Trading) — 내비게이션에서 제거됨 (2026-05-08)

**상태**: 코드 존재, 내비게이션·홈 Hero에서 제거됨.

### 페이지: 

- **계좌 요약**: 총 자산 / 현금 / 포지션 가치 / 총 수익률 카드
- **보유 포지션 테이블**: ticker · 수량 · 평균단가 · 현재가 · 미실현손익(%) · 손절가 · 목표가 · 진입일
- **거래 내역 테이블**: 날짜 · 종목 · 매수/매도 · 체결가 · 수량 · 거래금액 · 실현손익
- 시드 00,000 가상 매매 (Yahoo Finance 현재가 체결, 수수료 0.1%)
- AI 리포트 생성 시 자동 실행 ()
- Stop-loss / Target 자동 청산 ()

### API: 

| 파라미터 | 설명 |
|---------|------|
|  | 계좌 요약 (현금 + 포지션 + 손익) |
|  | 거래 내역 (최대 200건 저장) |
|  | 일별 자산 스냅샷 (포트폴리오 가치 추이) |
|  | stop-loss / target 자동 청산 체크 (크론용) |
|  + CRON_SECRET | 계좌 초기화 |

---

### 자동화 크론 (Vercel Cron)

| 잡 경로 | 실행 시각 (KST) | 주요 작업 |
|---------|----------------|----------|
| `run-report.bat` (Windows Task Scheduler, 로컬) | **트리거 06:40·11:40·15:40·21:10·23:40 → 발간 07:00·12:00·16:00·21:30·00:00 KST** | AI 보고서 5슬롯 생성(midnight/morning/noon/afternoon/evening) → Ollama 다단계 → 정시 sleep 후 발간. 세션 단일소스 `data/report-sessions.json`, drift는 check-data-quality [J] 가 감지 (2026-06-04 noon/midnight 추가) |
| 시장 쇼크 모니터 (cron-runner 로컬, 2026-06-12) | **매 10분** | `check-market-shock.mjs` 결정론 3채널 — 속보 키워드 임팩트(관세/Fed/전쟁/제재/정책발언, 최근 90분 가중스코어) + VIX 인트라데이 급변 + KOSPI/원화 급변 → score≥4 시 **비정기 보고서 즉시 트리거**(2h 쿨다운 + 보고서 mutex 2중 보호). 트럼프 트윗류는 기사화(수분 lag) 프록시 |
| `cron/update-all` | 07:10 · 16:00 · 21:10 KST | 13개 소스 병렬 워밍 → flow-analysis → daily-brief ×3 → stock-supply pre-warm → news-cascade |
| `cron/update-signals` | 매일 02:00 UTC | EDGAR 13F 파싱 → Redis 저장 → Alpha Vantage 뉴스갭 갱신 → ISR revalidate |
| `cron/update-credit-balance` | 스케줄 | FRED + TWSE 신용잔고 갱신 → ISR revalidate |
| `cron/daily-brief` | 07:15 · 16:05 · 21:15 KST | Redis bust → AI 브리프 재생성 |
| `cron/investment-strategy` | 07:20 · 16:10 · 21:20 KST | force=1 재생성 → stale cache 갱신 |
| `cron/verify-metrics` | 매 30분 | 255+ 지표 21개 검증 그룹 병렬 probe → per-ticker/sector/maturity 세부 커버리지 (F&G · Capital Flows · Macro · Short per-ticker 35개 · Heatmap 섹터 11개 · MarketCaps · SectorPE · YieldCurve 만기별 · FedWatch 회의별 · COT 상품별 · KoreaFlow · Additional · Earnings · Cache · Accuracy · Volatility · Commodity · **Missing: Brief/FlowAnalysis/YC-hist/CompanyNews/StockPrice**) ← iter84 확장 |
| `cron/send-alerts` | 매 4시간 | F&G 극단(≤25/≥75) + VIX 고공포(≥30)/주의(≥25) 시 Discord 웹훅 발송 · 24h 쿨다운 · `DISCORD_WEBHOOK_URL` 미설정 시 무음 스킵 |
| `cron/evaluate-signals` | 일요일 03:00 UTC | 평가 기한 지난 로테이션 신호 Yahoo Finance 수익률 대조 → hit/miss → 타임프레임별 정확도 갱신 |
| `cron/signal-retrospective` | 일요일 03:30 UTC | evaluate-signals 결과 + 정확도 레코드 → AI(callAI cascade) 요약 → Redis 14일 캐시 (`/api/signal-retrospective`) |
| `cron/iv-prewarm` | 평일 22:30 KST (13:30 UTC) · 03:00 KST (18:00 UTC) | iv-screener watchlist 31종목 IV pre-warm (concurrency 4) → 4h Redis + 24h stale + 1h neg-cache (영구실패 티커 격리). 미수행 시 `/volatility` 페이지 2/31 만 표시되는 사건(2026-05-24) 이후 신설 |
| `cron/refresh-ownership-alerts` | 매일 17:00 KST (08:00 UTC) | EDGAR Schedule 13D/13G EFTS pull → Redis 24h 캐시. live request 가 SEC rate-limit/throttle 받으면 prior 캐시로 fallback. 0건 응답 시 prior 유지 (stale 우선) — 2026-05-25 ownership-alerts Vercel empty 사건 이후 신설 |
| `scorecard` (cron-runner 로컬, 2026-10-25) | 매일 19:25 KST | `scripts/scorecard.mjs` — 매수 추천 전부를 같은 규칙(`lib/judge-outcome`)으로 14일 다시 채점 → `data/scorecard.json`(/track-record 화면) + 시장별 매수 축소 판정(`lib/scorecard gateFor`: 최근 90일 끝난 30건+ · 지수 대비 중앙 < 0 · 손절 > 35% → 줄임, 풀림은 최근 30건(그림자 포함) 회복). 보고서 생성기가 판정을 읽어 그 시장 매수를 절반(올림)으로, 뺀 추천은 `data/scorecard-shadow.jsonl` 로 계속 채점. 48h 넘은 성적표는 안 쓴다 |
| `scan-accumulation` (cron-runner 로컬) | 16:00 · 07:00 KST | KOSDAQ 작전주 매집 워치 → `data/accumulation-watchlist.json` (자동 커밋+푸시) |
| `scan-accumulation --us` (cron-runner 로컬, 2026-06-17) | 06:30 · 22:00 KST | US 소형주 작전주 매집(거래량) → `data/accumulation-watchlist-us.json` (자동 커밋+푸시) |
| `build-us-smallcap` (cron-runner 로컬, 2026-06-17) | 월 04:00 KST | Yahoo screener `aggressive_small_caps` → US 소형주 유니버스 `data/us-smallcap-universe.json` (주 1회) |
| `scan-insider-kr` (cron-runner 로컬, 2026-06-17) | 16:30 · 07:30 KST | KR 임원·주요주주 지분공시 피드(DART, 로컬 라우트 순회) → `data/insider-kr-feed.json` (자동 커밋+푸시) |
| `blog-post` (cron-runner 로컬, 2026-09-18) | 07:10 KST (하루 1회) | 발간 직후 보고서를 블로그 글로 정리 → `reports/blog/YYYY-MM-DD-session.md` (제목 후보 + 본문 + flowvium.net·유튜브 안내 + 투자 고지). 문장은 web 레인(:8001)이 존댓말로 고쳐 쓰되 **원문에 없는 숫자나 바뀐 단위가 있으면 버리고 원문 유지**(`scripts/lib/blog-voice.mjs`). **게시는 사람이 한다** — 네이버는 글쓰기 API 를 2020-05, 티스토리는 오픈 API 를 2024-02 종료했고 자동 게재는 약관 위반 |
| `blog-publish` (cron-runner 로컬, 2026-09-18) | 07:15 · 12:45 · 21:45 KST | 아직 안 올린 글을 오래된 것부터 Blogger 에 올린다(회당 최대 3편). 광고(flowvium.net)·투자 고지가 없으면 올리지 않고, **같은 날 시장 브리핑은 한 편만** 올린다. 이미 올린 글은 새로 만들지 않고 수정 |
| 블로그 그림 (2026-11-19, 사장님 — Mac mini2 경유) | 발행마다 | Blogger·네이버 글마다 그림 3~6장: 제목 바로 아래 카드(제목 + 글 첫 표의 숫자 셋) + 소제목마다 1장(표 → 직접 만든 표, 종목 → 진입·손절·목표 표, 목록 → 체크리스트, 문단 → 요약 카드). 내용은 글에 있는 숫자·문장뿐(남의 사진·검색 이미지 안 씀). 영상 썸네일은 우리 쇼츠 — 증시·금리·환율/기업·산업/주식 상식/부동산 주제 최신 편(`lib/blog-video`, 없으면 최근 편), 썸네일 아래에 영상 링크(본문 중간) + 글 끝 링크도 같은 영상. 그림마다 alt·캡션, 가로 1080·장당 500KB 이하. 그림 주소가 그림을 안 주면 그 글은 실패로 남긴다. 네이버는 편집기에 들어간 그림 수를 세어 모자라면 발행하지 않는다. `scripts/lib/blog-cards.mjs`(+test)·`blog-video.mjs`(+test)·`blog-html` 그림 줄 `![alt](https://… "캡션")` |
| `naver-blog-post` (cron-runner 로컬, 2026-10-26) | 07:30 · 12:45 KST | 네이버 블로그(taeshin11) **AI주식분석** 카테고리에 오늘 아침 브리핑 한 편 + 아직 안 올린 분석 글(`reports/blog/analysis/`, 제목 따로)을 올린다. 글쓰기 API 가 없어 전용 프로필 헤드리스로 편집기에 붙여 넣고, 발행 뒤 글 화면에서 제목을 되읽어야 기록한다. 같은 글은 `reports/blog/.naver-published.json` 이 막는다. 로그인이 풀리면 올리지 않고 실패로 남긴다(`node scripts/naver-login.mjs` 로 사람이 다시 로그인). 12/01: 게시 UA 를 로그인 때 크롬과 같게(`lib/studio-ua` chromeUA — 'HeadlessChrome' 표시 제거, 11/30 첫 발행 뒤 세션이 끊긴 원인 후보 ①). 발행 뒤 글 주소로 못 넘어가면 `*-publish-stuck.png` 와 주소를 남긴다 12/08: 로그아웃 확인 뒤 --daily 는 24시간 대기(`logs/naver-blog/logged-out.json`, 다시 로그인하면 즉시 재개, `LOGIN_WAIT_FORCE=1`). |
| `platform-daily` (cron-runner 로컬, 2026-10-15) | 09:35 KST | FlowVium 플랫폼별 일일 기록 → `logs/platform-daily.json`. YouTube: 분석 데이터가 찬 날만(최근 14일 다시 적음) 조회·본 비율·평균 시청%·구독 +/−·1천회당 구독·공유, 노출·CTR 은 API 미제공이라 null(unknown). Blogger: 페이지뷰 누적·7일·30일·하루(누적 차이)·글 수 |
| `forecast-record-kr` / `forecast-record-us` (cron-runner 로컬, 2026-10-15) | KR 08:30·08:50 KST(월~금) · US 21:50·22:20 KST | 전향적 예측 장부 — 장 전에 `data/forecast-ledger.jsonl` 에 고정 기록(덧붙이기만, 같은 날 줄 재기록 없음, 바로 커밋·푸시 = 기록 시각 증거). 지수(KOSPI·KOSDAQ / S&P500·NASDAQ)마다 보고서 지역판단 방향(중립=기권)·판정 원문, 기준선(KR: 전날 밤 SOX 등락 칸의 2005~ 다음 날 하락·-2%이하 비율), 기후값. 장이 열린 뒤엔 적지 않는다. 보고서 실행 중에도 돈다(duringReport) |
| `forecast-score` (cron-runner 로컬, 2026-10-15) | 16:20·07:20 KST | 장 뒤 채점 → `data/forecast-scores.jsonl`(장부는 안 고침), 집계 → `data/forecast-summary.json`: 시장별·ISO 주별 적중률(기권 제외)·Brier·기후값 대비 skill·보정표, 놓친 날(±2% 이상인데 보고서가 그 방향을 말 안 함) 유형(반도체 야간 충격·환율 급변·변동성 급등·미분류)+그날 헤드라인 |
| `engine-ledger-record` (cron-runner 로컬, 2026-10-15) | 매시 :07·:27·:47 | 엔진 결정 장부 — 보고서 회차(ko)가 낸 최종 포트폴리오·매수 후보 상위30(점수·규칙)·심판 결정(veto/pass/downgrade)·매도 추천(발동 규칙)·규칙 파일 해시·KR 판정 (b)/(a)를 발간 직후 `data/engine-ledger.jsonl` 에 덧붙이고 커밋(생성 6시간 지난 회차는 '늦음'으로 안 적음). 첫 실행 때 `data/engine-study.json`(시작 시각·v0 규칙 해시·대조군 표본) 생성. 프로토콜 `docs/prospective-study-protocol.md` |
| `crash-study-score` (cron-runner 로컬, 2026-11-07) | 평일 16:30 KST | 급락장 전향 기록(`data/crash-study-2026-11.json`, 11/09 개장 전 고정 — KOSPI 9/23 7,081→11/06 5,059.69) 채점: 5·20일 뒤 지수·60일 안 -10% 더(예측 셋 모든 날·첫날만·아무 날 Brier·로그), KR 관망 비용, 추세 거부 KR 38종목 순초과 → `data/crash-study-2026-11-score.json`. 확률 재계산 `scripts/crash-analog.mjs`, 설계 `docs/crash-study-2026-11.md` |
| `engine-ledger-score` (cron-runner 로컬, 2026-10-15) | 07:45·16:45 KST | 장부 채점 — 진입 = 기록 시각 뒤 첫 정규장 시가, 1·5·20·60거래일, 기준 SPY/^KS11/^KQ11, 왕복비용 차감, 새 신호(28일 내 같은 종목·역할 없음)만, 날짜 포트폴리오 + Newey-West → `data/engine-summary.json` |
| `market-breadth` (cron-runner 로컬, 2026-10-30) | KST 07:10·16:10 | 시장 폭 — 유니버스(ETF 제외)에서 200일선 아래 또는 데드크로스인 종목 비율, 시장별 → `data/market-breadth.json`(+`.jsonl` 이력). 절반 넘게 가격 실패면 안 씀. 보고서 KR 판정 이유 한 줄과 전향 연구 v0.3 H10(폭 ≥70%)의 국면 표시 |
| 보고서 KR 판정 이유 '한국 0종' 한 줄 (2026-10-30) | 매 회차 | KR 매수 후보의 절반 이상이 Stage2 추세 거부(200일선 아래·데드크로스)로 빠지면 KR 판정 이유 목록에 "한국 매수 후보 N종 중 M종이 … 빠짐 — 한국 전체 X종 중 Y종(Z%)이 같은 상태"(폭은 36시간 안 값만). `buyCandidateScoring.funnel`(시장별 수·거부 종목 60·폭)을 보고서 JSON 에, 장부는 `funnel_veto_trend/other` 역할로 적고 채점은 H9·H10 + `confirm`(10/31~ 확증 구간 따로). `lib/funnel-breadth.mjs`(+test) |
| `tune-buy-rules` / `tune-sell-rules` 동결 (2026-10-30) | 매주 토 19:05·19:20 UTC(그대로) | 전향 연구 v0.3 기간(`data/rule-freeze.json` 10/31~12/26)엔 규칙 점수·임계를 바꾸지 않고 제안만 `frozenProposals`(매수)·`scoreTuning.proposals[].proposed`(매도)에 적는다. 이유: 수익 낸 비율 50% 기준이라 오르는 장엔 거의 모든 규칙이 매주 +1 → 8/20 뒤 내려간 적 없이 11/39 가 상한 10. `lib/rule-freeze.mjs`(+test) |
| `monitor-deep` (cron-runner 로컬, 2026-10-15 재가동) | 00:15·06:15·12:15·18:15 KST | 전 페이지·탭 렌더 감사 + 정확도 probe(우리 F&G·VIX·SPY·10년물 vs CNN·Yahoo) → monitor_runs·render_audit_log·accuracy_probe_log. Windows 6h 태스크가 맥 이식(8/21) 때 지워져 8/19 이후 0회였다 |
| `paper-trade-sync` (cron-runner 로컬, 2026-10-16) | 매시 :12·:32·:52 | 새 보고서 회차(ko) 포트폴리오로 `/api/paper-trading?action=execute`(CRON_SECRET 인증) — 로컬 생성기 이전 뒤 아무도 안 불러 가상매매가 '처리된 리포트 0' 이었다. 상태 logs/paper-trade-sync.json, 처음엔 최근 회차 하나만 |
| `related-remeasure` (launchd 1회, 2026-10-18) | 10/26 21:41 KST (`com.spinai.flowvium-related-remeasure`, StartCalendarInterval) | '관련 동영상 → 같은 사건·주제 쇼츠'(b710c0bc) 7일 재측정 — `scripts/related-remeasure.mjs`: 10/19 14:10 전·후 쇼츠(72h+)의 1천회당 구독(합/합)·본 비율·내 영상 유입·3일 조회, 무작위 재배치 p<0.05 일 때만 좋아짐/나빠짐(n<20 모름, lib/group-compare). 걸기 ✅/실패·쇼츠/사이트 비율. → `logs/related-remeasure.json`(+.log). 결과 파일이 있으면 바로 끝(매년 같은 날 불려도 1회). 보고서 생성 중이면 최대 90분 기다린다. 되돌리지 않는다 — 판정만 |
| `video-trial` (launchd, 2026-10-19) | 매일 22:45 KST (`com.spinai.flowvium-video-trial`, `install-video-schedule.mjs --trial 2026-10-20:2026-10-26 --times 22:45`) | 9번째 쇼츠 칸 7일 시험(Mac mini2 사장님 결정) — `video-publish.mjs --trial`: 기간(한국 날짜) 밖이면 `건너뜀`, 안이면 `lib/slot-trial` TRIAL_ENV(SHORTS_TODAY_ONLY=1 → make-shorts 넓은 풀(지난 며칠 국뽕) 대체 끔, SHORTS_SPARE=0 → 예비 안 씀) — 그날 서로 다른 새 이슈가 없으면 거른다. 나간 편 id → `logs/slot-trial.json`(related-remeasure 는 이 편을 뺀다). 정규 plist 와 따로라 shorts-today-check·video-backfill 편성표에 안 섞인다. 끝난 뒤 제거: `--trial 2026-10-20:2026-10-26 --uninstall` |
| `slot-trial-judge` (launchd 1회 ×2, 2026-10-19) | 10/27 19:10(prelim, 10/20~10/23 만 익음)·10/30 19:10(final) KST (`com.spinai.flowvium-slot-trial-prelim/final`) | `scripts/slot-trial-judge.mjs`: 10/19 과 같은 잣대(channel-performance 72h+) — ① 정규 칸 편당 3일 조회 중앙 시험 전 14일 vs 시험 기간(n<20 모름) ② 하루 합(날 단위, n<5 모름, 0편 날 뺌) ③ 9번째 칸 편 중앙·거른 날. 다 익은 날만(lib/slot-trial matureDays). 관련 동영상 변경(10/19)과 같은 기간이라 섞인다는 단서를 붙인다. → `logs/slot-trial-judge.json`(라벨별)+.log. 되돌리지 않는다 — 판정만 |
| cron-runner 자기 재기동 (2026-10-15) | 5분마다 | 러너 파일·직접 import 한 ./lib 의 내용 해시가 뜰 때와 다르면, 자식 프로세스가 없을 때 종료 → launchd KeepAlive 가 새 코드로 재기동. 잡 표가 뜰 때 한 번만 읽혀 새 잡이 안 돌던 결함(10/15 platform-daily) |
| `shorts-blog` (cron-runner 로컬, 2026-09-18 · **2026-10-22 멈춤**: 7일 조회 2, 블로그는 아침 글 하루 1편만) | ~~12:40 · 21:40 KST (하루 2편)~~ | 올린 쇼츠를 블로그 글로 푼다 — 그 편이 **실제로 말한 대본**(shorts_published.hooks_json)이 알맹이다. 헤드라인만으로는 제목 나열이라 얇은 글이 된다. 하루 전편(9편)을 쓰지 않는 이유는 대량 생성 콘텐츠 강등 위험 |
| `flowvium-card` (cron-runner 로컬, 2026-09-30) | 07:45 KST | 쇼츠 끝 2초 광고를 aisviagent.com · flowvium.net 카드로 **네 편씩 번갈아** 붙인다(`lib/promo-card`, 제목·구독 권유 실험과 2×2×2). flowvium 카드는 띠가 사이트 보고서 화면 캡처라 매일 아침 다시 굽는다(`refresh-flowvium-card`, 길이·규격·밝기 재고 바꿔 끼움). 붙은 카드는 `shorts_published.promo` · **2026-10-31 aisvi 차례는 카톡 무료체험 v16 짧은 판(2.5초, `assets/outro/aisvi-ad-kakao-v16.mp4`, 무음 소리 길만 붙임)** — 있으면 판 a/b/c 카드 대신, 판 기호는 설명란 utm 용으로 계속 돈다. 롱폼 aisvi 차례도 같은 광고를 가로 화면 가운데에(`assets/outro/brief-ad-aisvi-kakao-v16.mp4`, 바탕 #0b1c3f) |
| 썸네일 관문 (2026-10-28, 사장님 — Mac mini2 경유 · **11/02 꺼짐**) | 발행마다 | **11/02 사장님(Mac mini2 경유): FlowVium 은 썸네일 채점을 아예 안 한다 — 다 만든 편은 바로 올린다. 관문은 기본 꺼짐, 다시 켜려면 THUMB_GATE=1(`lib/thumb-gate` gateOn — 발행·롱폼·대본 미리 매기기·상식 편 표지 점검·예비 고르기 모두 이 스위치). 아래는 켰을 때 규칙.** 올리기 직전 ChatGPT·agy(gemini-4-argon-medium, 그림 첨부)·Claude(claude -p, 그림 Read)가 따로 10점 만점(1초 가독·호기심/이득·3~6낱말 큰 대비 글·주인공 크게·제목 보완·채널 안에서 눈에 띔). 둘이 8 이상 + 나머지 하나 7.5 이상 = 통과(10/28 저녁 완화, 점수는 소수 한 자리). ChatGPT 가 못 매기면(야간 미채점 등) 나머지 둘이 8 이상이어도 통과가 아니라 표시하고 더 고치지 않는다. 미달이면 가장 낮은 심판의 글로 다시 굽고 다시 매긴다(최대 3번 · 쇼츠 10분 · 롱폼 8분). 고칠 글은 원문에 없는 숫자·매수/매도 권유·길이 밖이면 버린다(`lib/thumb-gate` safeText). 10/28 저녁 정정(사장님): 점수를 받아야 올린다 — 쇼츠 미달은 `reports/video/rework` 로 옮기고(안 올림, 3일 보관) 표지가 미리 통과한 상식 편(메타 cover {passed, sha})으로 슬롯을 다시 부르고, 없으면 건너뛴다. 밤(ChatGPT 대기열 쉼)엔 낮에 미리 통과한 상식 편만 나간다. 롱폼 미달은 그 회차를 안 올리고 다음 슬롯이 다시 만들어 다시 매긴다(마지막 슬롯까지 못 넘으면 그날 그 판은 빠짐). 쇼츠는 `video-publish`(제목이 거기서 정해짐, `lib/shorts-thumb` gateShortsThumb — 렌더가 배경 `shorts-ko-thumb-bg.jpg`·메타 `thumb` 를 남긴다), 롱폼은 `make-market-brief` 업로드 직전(두 줄·줄마다 2~8자·숫자 없음). 기록 `logs/thumb-gate.jsonl`(gate·uploaded), 22:00 보고 `node scripts/thumb-gate-report.mjs`. ChatGPT 는 Mac mini3 공용 채점 대기열(`~/history/_thumbq` in→out, 9334 크롬은 그쪽만 씀, 한 건 30초 안팎)로 매긴다 — 23:35~02:40 은 대기열이 쉬어 '야간 미채점'이고 그 편은 통과가 아니라 표시. 상시 쇼츠 예외(Mac mini2): 채우기(evergreen-fill)가 풀의 편마다 표지를 한 번 매기고, 심판이 그림이 주제와 안 맞는다(image_ok=false)고 하면 표지 배경을 agy 로 다시 그린다(차트 화면·시세판, 글자·숫자 없이, 9:16 — `evergreen-img/<id>/cover.jpg`) → 다시 굽고 다시 매김. 결과는 메타 `cover`. 뉴스 쇼츠는 실제 사진 그대로. 끄기 THUMB_GATE=0. **기준(11/01 10:3x 사장님, Mac mini2 경유)**: 셋 다(3번 가운데 값) 7.0 이상이면 끝 — '하나라도 ~ 이상'·조회수로 기준 나누기는 없앴다(`lib/thumb-gate` FLOOR=PASS_ONE=7). 10/28~10/31 7.5·8 기준에서 28칸이 6.5~7.5 로 전부 걸려 채널이 사흘 반 비었다. 상식 편 표지 3번 상한은 점수로 떨어진 판만 센다 — 매긴 점수가 모두 7.0 이상인데 심판이 못 매긴 판(대기열 한도 등)은 3시간 뒤 다시, 이미 매긴 심판 값은 영상이 그대로면 다시 묻지 않는다(`lib/shorts-spare` coverRecheckable·reuseScoredJudges). 그 전: 10/28 18:3x 셋 다 7.5 + 하나 8. 그 전 같은 날: 셋 다 8 → 8·8·7.5 → 셋 다 7 + 하나 7.5. **10/29~10/31 (11/01 없앰)**: 잘 되는 채널은 7.0·7.5, 아니면 7.5·8 이었다. 지금 `thumb-bar`(cron 00:13 UTC=09:13 KST)가 날마다 재서 `logs/thumb-bar.json`(+jsonl)에 두 숫자를 적고, 관문 판정마다 기준·두 숫자를 기록(bar). 하루 반 넘게 안 잰 값·못 잰 값은 엄한 쪽. 10/29 첫 측정 51,135 / 54,186 → 기본(7.5·8). 그리고 **심판마다 3번**(매번 새 호출) 매겨 가운데 값(`medianOf`, 둘만 매기면 낮은 쪽, 하나 이하는 못 매김, `THUMB_REPEAT`) — 한 번 점수는 ±2 흔들린다. 실측 agy 7.5·6.5·7 → 7, Claude 7·6·7 → 7, 한 판 87초. ChatGPT 도 3번(가운데 값)·아껴 쓰기 그대로(Mac mini2 확인 — 1번으로 줄이려면 사장님 허락). 대기열에 `.upload-limit` 가 있으면 기다리지도 넣지도 않고 못 매김(=실패), 관문 기록 `chatgptWhy`, 22:02 보고에 'ChatGPT 첨부 한도 N번'. 쇼츠는 피드가 영상 첫 화면(i.ytimg oar2)을 보여 주므로 **막는 관문은 0.5초 첫 화면**(`lib/shorts-thumb` gateShortsOpening, 한 판), 맞춤 썸네일(가로 자리 maxresdefault)은 고치고 기록만. 세 심판 모두 기준 그림 두 장(우리 쇼츠 중 실제로 잘 된 첫 화면=8.5·안 된 첫 화면=5, `assets/thumb-anchors`, ChatGPT 대기열은 `~/history/_thumbq/anchors/FlowVium`)을 먼저 본다. 상식 편 표지 점검도 첫 화면 — 그림 지적이면 첫 장면 그림을 시장 그림으로 다시 그려 편을 다시 굽는다. 통과 표시 지문은 영상(cover.sha). 22:02 보고는 지금 기준으로 다시 판정. **첫 훅(10/28 Mac mini2)**: 세 심판 모두 '첫 화면 훅이 제목을 되풀이'를 가장 큰 약점으로 짚어 — 첫 훅이 제목/첫 헤드라인을 되풀이하면 상식 편 대본은 거부(`lib/evergreen-check`), 뉴스 쇼츠 대본은 다시 쓴다(`make-shorts`, `lib/hook-overlap`). 뉴스 쇼츠는 렌더 중 첫 장면 사진+첫 자막 판으로 정지 화면을 만들어 agy·Claude 로 미리 매기고 미달이면 심판 훅으로 그 판만 다시 그린다(최대 2번·5분, ChatGPT 안 씀). 심판 훅은 **화면에 남은 뉴스**(briefMeta — 사진 없어 뺀 장면의 뉴스 말고)로 매기고, 그 뉴스 낱말이 하나도 없으면 버린다(`sharesStory` — 10/28 20:57 성평등장관 편에 빠진 열차 사고 뉴스 훅 "타지 철길 위 참변" 이 올랐다, 발행 직전 관문이 막아 안 올라감). 상식 편 18편 첫 훅을 주제어+반전으로 고쳐 썼다(풀에 구운 편은 채우기가 대본과 다르면 알아보고 다시 굽는다 — `isStale`, 그림 캐시면 음성만 다시. 훅 줄바꿈 규칙이 바뀌어도 — 메타 `hookLines` 와 지금 규칙(`lib/shorts-layout` hookLines)을 비교). **훅 줄바꿈(10/28 Mac mini2 "공포 / 지수, 바닥 신호일까")**: 쉼표·물음표 뒤가 두 줄에 들어가면 거기서 나누고, 의존명사(수·것·건·데…)로 줄을 열지 않는다(`splitHook`). 첫 대사(=첫 자막)도 제목 낱말 절반 이상을 다시 말하면 거부·다시 쓴다(`restatesTitle`, 상식 편 18편 첫 대사 고쳐 씀). 미리 매기기에서 심판이 그림을 짚으면 **같은 사진**을 가운데로 당긴(줌) 판을 한 번 더 매겨 나으면 첫 장면만 줌으로 굽는다(다른 장면 사진으로 바꾸지 않음). ChatGPT(대기열 파일 첨부 한도, Mac mini3)는 아껴 쓴다: agy·Claude 가 모두 7 이상인 판만 묻고(lazy), 막지 않는 쇼츠 맞춤 썸네일엔 안 쓰고, 상식 편은 바뀌지 않은 영상을 다시 매기지 않는다 — 대략 업로드당 한 번. |
| 롱폼 썸네일 큰 글 A/B (2026-11-07) | 롱폼 발행마다 | `lib/market-brief` thumbArmFor(올린 롱폼 수, 두 편씩 — 광고 차례와 안 겹침): cause = 지금(원인 + 지수 결과, 예 'AI 규제 우려 / 코스피 급락') · event = 그날 고유 사건·주체 + 시장 반응(대본 thumb_lines_event, pickEventLines: 줄마다 2~8자·숫자 없음·칩 지수 이름 되풀이 금지·'급락' 한 낱말 줄 금지·이야기 장 이름 낱말 필수, 못 맞추면 대조군 글). 칩(확인된 지수 숫자)·사진·색·배치는 같음. 11/07 사장님 '3자 상의' — 노출 클릭률 1.12%(28일), 눈 검증 6장: 둘째 줄이 칩 되풀이·날마다 같은 글. agy·ChatGPT 둘 다 이 방향. 같이 고침: 판 표시에 '마감' 도 적음(editionTag), 최근 3편 사진 다시 안 씀. 기록 `logs/market-brief.json` thumbArm·thumbArmWanted·thumbPhoto. 11/21 칸별 노출 클릭률(스튜디오 영상별) 비교. 테스트 `market-brief.test` [21d]~[21g]·[23a]~[23f]. |
| 쇼츠 화면 배분 A/B (2026-10-03 반반 → 11/07 zoom 기본) | 발행마다 | `lib/explore-slot` layoutFor(발행 수 기준). zoom = 위 띠 400·사진 760(4:3 까지 가운데 자르기, 사진 약 1.33배), classic = 460/700. 11/07 사장님 지표 점검: 10/03~11/06 122편 — 같은 날 중앙 넘김 zoom 0.50 vs classic 0.44, 본 비율 0.480 vs 0.448, 평균 시청률 68 vs 61(첫 문장 question 안에선 classic 71 vs zoom 68 로 엇갈림). agy·ChatGPT 모두 '화면 아래 빈 검정'을 꼽음 → zoom 3/4 · classic 대조군 1/4. 기록 `shorts_published.layout`. 11/21 각 갈래 20편+ 로 본 비율·평균 시청률·같은 날 조회 다시 잼. 테스트 `lib/shorts-layout-ab.test` [3]. |
| 쇼츠 폰 안전영역 (2026-12-10 사장님, Mac mini2 경유) | 모든 쇼츠 렌더(뉴스·예비·상시·끝 flowvium 카드) | 폰에서 위 아이콘·아래 채널명·구독·제목·칩·오른쪽 버튼 줄이 글자를 덮는다 → 1080×1920 에서 글자는 y 250~1400, x ≤ 930. 12/10 07:54 예비 편 실측: 시리즈 표지·훅 첫 줄 y 70~235, 출처 x 1054, 끝 카드 'AI 추천 실제 수익' y 190·구독 안내 y 1350~1430. `lib/shorts-layout` SAFE 한 곳에서 띠를 정한다 — 위 띠 570(글자는 250 아래)·사진 592·자막 두 줄 끝 ≤1382(10/20 iPhone 72% 기준과 SAFE 중 엄한 쪽), 글자 상자 x 90~930. 넘치면 글씨를 줄인다(FIT_JS, 최저 60% — 폭은 글자 Range 소수점 폭, 자막·카드 이름표는 두 줄까지 접고 그 줄 수를 넘으면 줄임, 끝 카드처럼 쌓인 상자는 아래 끝이 1400 을 넘으면 통째로 줄임). 두 갈래 같은 띠, zoom 은 사진을 영역 비율까지 잘라 꽉 채움(가로·세로 70% 이상, 위쪽 더 남김). 숫자 카드·끝 flowvium 카드(make-outro-clip --card)도 같은 SAFE. 메타 `safeArea`(SAFE_VER) — 옛 배치로 구운 상시 편은 채우기가 다시 굽고(`lib/evergreen-check` isStale), 예비 고르기는 새 배치 편 먼저(`lib/shorts-spare` safeFirst, 옛 편은 그것밖에 없을 때만). 끝 flowvium 카드는 굽고 바꿔 끼우기 전에 안전영역 밖 밝기를 잰다(`refresh-flowvium-card`: 위·오른쪽·아래 YMAX >80 이면 어제 카드 — 옛 카드 188/34/246, 새 카드 42/34/22). 쇼츠 끝 AISVI 광고 클립 v45(우리만 쓰는 3.13초 사본)는 글자가 x 90~1035 라 12/10 mini2 승인으로 0.84배로 줄여 같은 바탕색(원본 자기 픽셀)에 다시 앉혔다 → 글자 x 102~871·y 404~1248, 글귀·소리·UTM 그대로(소리 복사), 이어붙이기(-c copy) 시험·전체 디코딩 오류 0. 원본은 `assets/outro/aisvi-ad-kakao-v45-orig.mp4`(md5 0d5575d0…), 새 판 md5 b168d65f…. 테스트 `lib/shorts-safe-area.test`(실제 렌더한 글자 상자를 잰다). |
| agy 막히면 Claude 가 대본 (2026-12-13, 사장님 12/11 "항상 클로드가 fallback으로 대기해") | 쇼츠 대본(make-shorts → lib/agy-chain): gemini 사슬이 못 쓰면 claude -p sonnet(도구·MCP 없음, stdin, 세션 저장 안 함, lib/claude-text)이 바로 쓴다. 할당량 소진이면 다음 gemini 를 돌지 않는다. agy 실패 이유를 봉투 error 그대로 로그에("할당량 소진(Resets in …)") — 12/11~13 이틀간 "비어 있음"으로 가려졌다. 번역 시드는 끔(claudeImpl:null). 관문 판정엔 Claude 단독 금지(2계열). 끄기 AGY_CLAUDE_FALLBACK=0. agy-chain.test [6]~[11] |
| 저장 요소 모드는 모델이 본 글로 · 접힌 이슈 6시간 기억 (2026-12-16) | 12/16 "마지막 장면 저장 요소 없음"으로 10번 접힘(gpu×5·한반도×4·하락에×2, 16:34 회차 통째로 건너뜀). ① 숫자/체크리스트 모드를 본문 700자로 정하고 프롬프트엔 160자만 줘서 모델이 못 본 숫자를 요구했다 → 프롬프트 줄(lib/shorts-skeleton promptSourceLines)+대표 발언으로 정한다(saveModeForPrompt). ② 다시 쓸 때 같은 프롬프트였다 → 앞 시도가 빠뜨리면 본 숫자를 예로 짚는다(saveRetryNote). 실패 시 마지막 대사·본 숫자를 로그에. ③ SHORTS_EXCLUDE 가 한 회차 안에서만 살았다 → logs/shorts-folded.json 에 접힌 이슈를 6시간 기억(lib/folded-issues, video-publish). shorts-skeleton.test [7][8] · folded-issues.test |
| ETF 수익률 배당락 조정 (2026-12-16) | 12/15 iShares 분배락(EWY ~$16·EWT 등)을 원시 종가 하락으로 읽어 EWY 1주 -18.57%(실제 -7.96%)·EWT -17.57%(-9.17%). capital-flows 가 Yahoo spark meta(그날 등락률)와 Yahoo 자기 마지막 두 칸(lib/period-return yahooTail)으로 분배를 잡아(detectLastBarDistribution, 0.7≤f≤0.995·앞 봉 1~4일) Redis flowvium:capital-flows:distributions:v1 에 두고 앞 종가를 조정(applyDistributions). 놓친 날은 Yahoo 배당·자본이득 기록으로 하루 한 번·요청당 8종목(distributionFactorsFromEvents). 응답 distributions, 캐시 v13. period-return.test [17]~[29] |
| Yahoo 요청 헤더 (2026-12-17) | 공용 YAHOO_HEADERS 의 Mac 크롬 전체 UA 를 Yahoo 가 새 연결 대부분 429 로 거절(8/19 로그 시작부터 capital-flows spark 매 갱신 실패 → Nasdaq 대체·섹터 봉 하루 늦음, 분배 기록 조회도 429). 짧은 UA('Mozilla/5.0')는 chart·spark·getcrumb·quoteSummary·options 모두 200. 헤더는 의존성 없는 lib/yahoo-headers.ts(yahoo-finance 가 재수출, 10개 라우트). yahoo-headers.test: 새 연결 6번×3주소를 살아 있는 Yahoo 에 묻고, 다른 UA 대조군이 막히면 건너뜀 |
| 쇼츠 끝 AISVI 광고 v21 (2026-12-17 사장님, Mac mini2 경유) | IR 의 v21 3초 첫 화면 판으로 교체(lib/promo-card AISVI_SHORT_ADS 맨 앞, v45·v16 은 되돌림용). 원본(버튼 y≈1600·제목 x>930)을 크기·위치만 0.6배(646×1150, x142·y250, 바탕 원본 노랑 fee601) — 안전영역 밖은 바탕색만(픽셀 대조 최대 차 5). 원본 assets/outro/aisvi-ad-v21-orig.mp4. IR 조건 '끝 광고는 자기 BGM 만' — lib/bgm-mix tailSec: 채널 곡 페이드아웃이 끝 카드 앞에서 끝난다(make-shorts·make-evergreen-short). 실측 끝 3초 채널 곡 −35.8 → −91 dB, 길이 그대로. bgm-mix.test [5a]~[5e]·promo-card.test [2g] |
| 쇼츠 첫 문장 A/B (2026-10-11 → 11/01 반반) | 발행마다 | `lib/explore-slot` openerFor 가 칸을 정한다(발행 수 기준). anchor = 1번 장면 첫 문장을 핵심 사실 단정으로, question = 질문·시청자 이해관계로 열고 바로 핵심 사실. 10/20~10/31 question 3/4·anchor 1/4 → 11/01 사장님 성장 점검(자문 셋 모두 '첫 문장에 핵심 사실')으로 반반: 48시간 본 비율 중앙 question 0.46 vs anchor 0.55(n 30·8), 평균 시청률 65.0 vs 64.5. 기록 `shorts_published.opener`. 11/16 각 40편+ 로 3초 잔존·본 비율·평균 시청률 다시 잼. 테스트 `lib/shorts-opener-ab.test` [1]. |
| 쇼츠 한 편 한 뉴스 + 첫 훅 주어 (2026-11-02 벤치마크) | 발행마다 | 사장님 성장 점검(Mac mini2 경유) 벤치마크 — 경제 쇼츠 상위 5채널(머니올라_KBS·서울경제TV·SBS Biz·이데일리TV·한국경제TV) 최근 90일 상위 10편: 모두 한 편 한 주제, 첫 화면 위쪽 큰 글이 주어(회사·인물·자산)+숫자/질문. 우리 48시간 189편: 뉴스 1개 편 조회 중앙 1,110 vs 묶음 1,033~1,046, 100회 미만 0 vs 6편. 자문 agy(gemini-4-argon-medium)·Claude 2/3 합의 → ① 묶음(브리핑)은 발행의 마지막 시도에만(`SHORTS_BRIEF_OK`, `lib/brief-scenes` briefAllowed — 앞 시도는 exit 3 으로 다른 이슈) ② 첫 훅에 헤드라인 주어가 없으면 대본을 다시 쓴다(`lib/hook-overlap` namesSubject, 3번 뒤엔 막지 않음). 11/09 에 48시간 조회 중앙·100회 미만 비율·본 비율 다시 잼. 테스트 `lib/shorts-single-story.test`·`lib/hook-overlap.test` [9]. **11/21 생성 쪽 고침**: 11/19~20 14편이 세 번 다 '주어 없음'(10)·'제목 되풀이'(7)로 걸렸다. 지난 30일 202편 재측정: 주어 잣대 오탐 33편(이슈 키워드가 '1조달러'·'90만개' 같은 분량이나 '금융상품' 같은 화제어, 한자 약칭 李대통령·韓총리·美 상무부를 못 읽음), 고친 뒤 새로 떨어진 편 0. 주어 후보 = 숫자 없는 이슈 키워드 또는 헤드라인 첫 낱말(한자 약칭 풀어 읽음, 與·野 는 판정 안 함) 중 하나(`leadSubjects`). 대본 프롬프트에 이번 회차 주어 후보와 피할 제목 낱말을 검사와 같은 함수로 넣는다(`firstHookPlan` — 주어 말고 제목 낱말을 안 쓰면 두 검사를 다 통과, 로그 '[대본] 첫 훅 주어 후보'). 같은 날: 언론사 이름(연합뉴스·뉴스1 …)은 이슈 키워드가 될 수 없다(`lib/issue-coherence` isTopicKeyword — dry 에서 '연합뉴스' 이슈가 헤드라인 '- 14:30' 으로 대본까지 갔다). 테스트 `lib/hook-overlap.test` [10]·[11], `lib/issue-coherence.test` ③. |
| agy 모델 (2026-11-23 사장님 — Mac mini2 경유) | 모든 agy 호출 | gemini4 neon 으로 바꿈(argon 대체): `lib/agy-models` PREFERRED_CLASSIFY·VERIFY·EYE·VISION 1순위 `gemini-4-neon-medium`, 다음 칸 argon-medium(neon 이 서버 목록에서 빠질 때). 박힌 이름도 바꿈 — `lib/photo-story` PHOTO_STORY_MODEL, `yt-reply-comments` 분류. 그림 검증은 그대로 그림을 붙여 연다(agy-viewed 로 확인). 테스트 `lib/agy-models.test` [7]. 11/24 재부팅 뒤 실측: neon 이 벤치마크 그림을 열어 읽음(agy-viewed true). |
| 글 사슬 neon 1순위 (2026-11-25) | 쇼츠 대본·보고서 등 agy 글 호출(`AGY_MODEL_CHAIN`) | `lib/agy-models` PREFERRED_TEXT 1순위 `gemini-4-neon-medium`, 다음 flash-high. 11/23 에 이 사슬만 안 바뀌어 대본이 flash-high→medium 180초 시간초과로 '렌더 3번 모두 실패'(17건 중 15건). 같은 이슈 --dry 2+2: neon 2/2(177·206초), flash 1/2(405초, 한 번은 둘 다 시간초과). 테스트 agy-models [7g]. |
| 저장 요소 없는 대본은 안 낸다 (2026-11-25 Mac mini2) | 쇼츠 대본 고르기 `lib/script-attempts` | 세 번 다 '마지막 장면에 저장 요소 없음'(noSave)이면 가장 적게 어긴 시도로 내지 않고 이슈를 접는다(REJECT_RULES, 낙인과 같은 자리) → exit 3 → 다른 이슈, 셋 다 안 되면 회차 건너뜀(사진 부족 때와 같음). 11/25 14:20 hMFC0r8_80c 가 noSave 로 나갔다. 테스트 script-attempts [8a–d]. |
| 상시 쇼츠 풀 채우기: 모자란 구성 쪽으로 (2026-11-26) | `make-evergreen-short` 채우기 · `lib/channel-guide` balanceToPool | 풀이 classic·still 10/11 로 몰려 있었다. 새 편은 갈래(배치·움직임)마다 지침 비중×(풀+1) − 지금 수가 가장 큰 쪽으로 — 몰린 풀이면 zoom·push 부터. 대본 4편 추가(배당락·사이드카와 서킷브레이커·보호예수·72의 법칙) → 22편, 풀 목표 15. agy neon 사실 확인 4회(틀린 곳 고친 뒤 '사실과 다른 문장 없음') + Claude 검토. 테스트 channel-guide balanceToPool 3건. |
| 첫 장면 회색 카드 금지 · 한자 성씨 줄임 (2026-11-26 사장님 화면) | 쇼츠 화면 `lib/face-check` hanjaSurnameIn·coverFirstScene · `make-shorts` | 11/13 __1CTMT_Q28 첫 장면이 사진 없는 카드로 나갔다. ① 얼굴 검사가 「韓총리」「李 "…"」「한 총리」를 그 사람(한성숙·이재명)으로 못 알아봐 맞는 사진을 뺐다 → 제목의 한자 성씨(뒤에 따옴표·직함·끝)와 띄어 쓴 한글 성씨+직함을 같은 사람으로 본다(韓증시·韓日·美·韓 은 나라). 과거 얼굴 검사 제외 127건 재생: 4건이 맞는 사진으로 남고 다른 사람은 0건. ② '절반은 사진' 관문은 넘었는데 빈 자리가 1번이었다 → 채우기 뒤 1번이 비면 다른 장면 사진을 옮기고, 그 사람 사진이 없으면 회차를 거른다(exit 3 → 다른 이슈). 테스트 face-check [9][10]. |
| 가격이 멈춘 종목은 매수 후보에서 뺀다 (2026-11-26) | 보고서 매수 후보 2단계 `lib/halted-price` isHalted · `generate-report-local` | 11/26 정오판이 1년 종가 전부 ₩2,294(52주 2294-2294·RSI 100)인 054180.KQ 메디콕스를 정량 최상위로 비중 13% 추천했다 — verify-report 가 '범위 역전' 으로 잡아 푸시가 막혔다. 끝에서 10거래일 연속 같은 종가, 또는 같은 종가+거래량 0 이 5일이면 '거래정지 의심' 으로 신규매수 차단(조건부 관심: 거래 재개 확인 뒤). 호가 단위로 하루이틀 같은 값은 통과. 테스트 halted-price [1–6]. |
| 채널 프로필 첫 링크를 AISVI 로 (2026-11-26 사장님 수익 지시) | `yt-channel-links.mjs` · `lib/channel-links` planLinkFirst | 3-AI 3/3 안 A. 쇼츠에서 눌리는 곳은 프로필 링크뿐이고 채널 머리엔 첫 링크만 보인다 — AISVI 는 10/28부터 2번째(머리엔 flowvium.net/ko/report). Studio 링크 칸 값을 새 순서로 다시 쓰고 다시 읽어 확인한 뒤 게시(UTM 그대로). youtube-profile 잠금을 고정 댓글 잡과 같이 잡는다. `--dry` 는 읽기만. mini2 슬롯 안에서만. 지표: Polar 결제액(11월 기준선 실수익 \$0). 테스트 channel-links [1–5]. 11/26 21:15 적용: 로그아웃 채널 머리 첫 링크 aisviagent.com 확인. 헤드리스 Studio 는 'HeadlessChrome' UA 를 막으므로 `lib/studio-ua` STUDIO_UA(endscreen·related-video 와 공용, 테스트 studio-ua). 칸은 읽을 때 data-cl 표시로 집고, 게시 버튼이 켜졌는지·오류 알림을 확인한다(테스트 channel-links-wiring). |
| 보고서 RSI 말 맞추기: 숫자 없는 과매도 금지 (2026-11-26) | `lib/rsi-ground` groundRsiText · `generate-report-local` 결정론 보정 | 오후판 URBN 이 'RSI 과매도' 를 숫자 없이 실어 verify-report [7] 에 걸렸다 — 실제 RSI 가 35 미만이면 보정이 숫자를 안 붙였다. 값 모를 때 지우기는 `\b` 가 한글 뒤에서 안 걸려 '과매도' 가 남았다. 이제 검증 RSI 가 있으면 'RSI 28 과매도' 처럼 숫자를 붙이고, 없으면 (?![가-힣]) 로 지운다. 테스트 rsi-ground [1–6]. |
| 쇼츠 고정 시리즈 표지 + 첫 훅 돈 영향 (2026-11-24 리포트2 — 벤치마크 상위 5채널 × 30일 상위 쇼츠, agy·Claude 그림 열람 + ChatGPT 3곳 합의) | 쇼츠 화면·대본 | ① 위 띠 훅 바로 위 가운데에 노란 바탕 "플로비움 경제 브리핑"(`lib/shorts-layout` SERIES_LABEL, 끄기 SHORTS_SERIES=0). 뉴스 쇼츠 장면·첫 3초 컷·상시 쇼츠 세 경로 모두. 10/20 에 뺀 사진 구석 FLOWVIUM 글자와는 다른 것(시리즈 이름). ② 1번 장면 hook 의 제목에 없는 말을 시청자 돈·생활에 달라지는 것으로 — 기사에 그 영향이 있을 때만, 지어내기 금지(`lib/hook-overlap` STAKE_HOOK_RULE, 브리핑·한 뉴스 두 갈래). 48h 뒤 계속 시청 41.9→45%·구독/1천 1.67→1.9 확인. 테스트 `lib/shorts-layout.test`·`lib/hook-overlap.test` [12]. 11/27 48h: 본 비율·구독/1천 목표 넘었지만 3일 조회 중앙값 0.26배(A 9편이 거의 하루치), 구독 상승은 3-AI 3/3 우연 → mini2: 11/30 KST 끝까지 뉴스 쇼츠를 번갈아 A(둘 다 켬)·B(SHORTS_SERIES=0·SHORTS_STAKE=0)(`lib/series-ab`, shorts_published.arm, 테스트 `lib/series-ab.test`). 예비·상시 편은 미리 만들어 갈래 없음(재기에서 뺌). 12/1 에 3일 조회 중앙값 먼저·구독/1천 다음, A 가 B 의 0.6배 미만이면 B 로. |
| 첫 3초 임팩트 + 0초 관문 (2026-12-05 사장님 "영상들이 첫 3초에 임팩트를 줘야되", Mac mini2 경유) | 뉴스 쇼츠(예비 포함) `make-shorts` | 12/4 5편 실측: 0초가 넓은 사진·소리 0.13~0.15초 시작·still 편 0~0.2초 움직임 0·컷 1.03·2.03초. ① 0초 화면이 가장 센 장면 — 헤드라인 숫자 카드(없으면 바짝 당긴 컷), 컷은 0.9·1.8·2.7초(`lib/shorts-opening`) ② 첫 장면 세 줄기 모두 0초부터 빠르게 민다(3초에 15%, still 갈래도) — push 갈래만 3초 뒤에도 천천히 더(still·push 차이 유지, `lib/shorts-layout` motion 'open'·'openpush') ③ 첫 장면 대사 앞 무음을 -45dB 첫 10ms 창에서 바로 자르고 자막 시각도 당김(`lib/vo-lead`) — 배경음 0.3초 페이드인(10/17)은 그대로 ④ 완성본 관문: 소리 ≤0.05초·0~0.2초 움직임 >0.05(정지 화면은 0.00)·3초 안 컷 ≥2·0초 밝기 >20·0.5초 위 띠 훅 글자(YMAX ≥180) — 하나라도 어긋나면 그 회차 안 냄(`lib/opening-check`, 메타 `opening3s`). 훅 ≤15자는 대본 규칙 그대로. 상시 쇼츠(make-evergreen-short)도 같은 첫 장면·앞 무음 자르기·관문(숫자 카드는 없음 — 날짜·가격 금지), 관문 전에 구운 풀 편은 `lib/evergreen-check` isStale·staleRebakes 로 원래 배치·움직임 그대로 다시 굽는다(그림 캐시, 자식 프로세스 — 12/05 22:00 점검에서 다시 굽기가 꺼진 썸네일 관문 고리 안에 있어 11/02 부터 한 편도 안 돌았던 것을 고리 밖으로 뺌; 12/07 `runRebakes` — 굽는 사이 나간 편은 풀에 되살리지 않음(`shouldCommit`), 캐시 없는 편은 굽기 직전 그림 창 다시 확인, 3자 채점 Claude 8.5·Gemini 8.2). 롱폼·이미 구운 뉴스 예비 편(6시간 안에 사라짐)은 아님. 테스트 shorts-opening·vo-lead·opening-check. |
| 예비·상시 쇼츠 구성 돌림 (2026-11-24 Mac mini2) | 쇼츠 발행(video-publish 예비) | 예비·상시 편은 구울 때 구성대로 나가 11/21~23 실제 발행 기준 같은 구성(classic·still)이 6쌍 연속 나갔다 — 앞 편과 같은 구성 금지는 정규 렌더에만 걸려 있었다. 고를 때 앞 편(db.lastShortsCombo)과 배치·움직임이 다른 후보를 먼저, 없으면 같은 것이라도 낸다(`lib/shorts-spare` preferOtherCombo, pickSpare·pickEvergreen 의 prev). 실측: 상시 풀 12편 중 11편이 classic·still 이라 다양성은 풀을 새로 구워야 는다. 테스트 `lib/shorts-spare.test` [7]. |
| 쇼츠 기업·증시 칸 — 수치 보고 기사 안 당김 (2026-12-22 시험) | 발행마다 | 12월 기업·증시 33편 중 지수 등락·유가·금리·순이익 집계 기사 11편은 8편이 400회 미만, 나머지 22편은 2편. 9~11월은 25% 대 16% 로 약함. `lib/explore-slot` marketFirst 가 isFiguresReport 기사를 건너뛴다(지우지는 않음). 12/23 부터 20편·사흘 뒤 400회 미만 10% 이하면 유지, 20% 이상이면 되돌림. 시험 shorts-market-slot.test |
| 쇼츠 기업·증시 칸 (2026-11-02 벤치마크) | 발행마다 | 경제 쇼츠 상위 10편 주제는 모두 대형주 실적·배당·금·수급. 우리는 국내정치 98/189. 자문 ChatGPT·Claude(2/3): 기업·증시 18% → 40~50%, 정치는 그대로 둠. `lib/explore-slot` marketFor 가 칸 45% 를 정하고(발행 `SHORTS_MARKET`), 그 칸은 주제 정렬 뒤 후보 15개 중 첫 기업·증시 이슈(위험 썸네일 제외)를 맨 앞으로(marketFirst). 11/16(약 60편) 주제 비중·주제별 48시간 조회 중앙·1천회당 구독 다시 잼. 테스트 `lib/shorts-market-slot.test`. 배경색(검정→브랜드색) A/B 는 ChatGPT·agy 2/3 이지만 한 번에 하나씩 — 11/09 첫 재측정 뒤에 건다. |
| 쇼츠 주제 배분 — 공방 뒤로 + 11월 일정 낱말 (2026-11-02 주제·흐름 점검) | 발행마다 | 지난 14일 84편: 흐름 맞음 29% · 금융인데 낡음 5% · 분야 밖 64%(대부분 정당 공방). 자문 ChatGPT·agy·Claude 셋 다: 정치 60% → 15~20%(돈과 이어진 것만, 0 으로 끊지는 않음), 실험 30% = 이번 주 일정→시장·내 돈(배당세·연말정산·난방비)·생활 물가. ① 국내정치 중 돈 낱말(세수·예산·연금·부동산·관세·환율…) 없는 공방은 후보 맨 뒤로(`lib/topic-mix` demoteSquabble, 실험 칸 제외) ② 트렌드 칸(1/6)이 스튜디오 트렌드 낱말 + `data/season-terms.json`(낱말·기간, 지나면 저절로 빠짐: 중간선거·수능·엔비디아·광군제·블프·배추·김장·난방비·한파·연말정산·분리과세·배당·주주환원·환율·금값·외국인)을 쓴다. 11/16 재측정(주제 비중·흐름 맞음 %·48시간 조회·구독/1천). 테스트 `lib/topic-mix.test`. |
| 롱폼 최종 화면 (2026-11-02) | 30분마다(cron `yt-endscreen`, :25·:55) | 사장님(Mac mini2 경유): 새 롱폼에 최종 화면 — 템플릿 '동영상 1개(시청자 맞춤), 구독 1개', 끝 20초. Data API 에 최종 화면이 없어 스튜디오 편집기를 헤드리스 `secrets/youtube-profile` 로(YT_PROFILE_LOCK). `logs/market-brief.json` 의 11/02 이후 공개 편 중 올린 지 30분 지난 것(`lib/endscreen-due`), 이미 있으면 안 건드림, 저장 뒤 다시 열어 요소 둘을 확인해야 `logs/endscreen.json` 에 적는다. 편당 최대 3번, 실패 화면 `logs/endscreen-fail-<id>.png`. 11/02 시험: -KlFgcixdmM 에 달고 새 세션에서 확인. 11/16 최종 화면 클릭률 측정(스튜디오). |
| Gemini 목소리 다시 만들기 최소화 (2026-11-03) | 매 편(쇼츠·롱폼 음성) | Mac mini2(구글 청구 확인 — Ultra 크레딧, 그대로 쓰되 한 줄당 한 번): 귀검증이 다른 표기로 고친 약어는 logs/ear-learned-gemini.json 에 기억해 다음 편부터 첫 합성에 그 표기로(7일 DMZ 7번 다시 만듦). 문장 전체 되듣기 다시 부르기 2→1번. 받아쓰기는 로컬 whisper, 그림은 agy 만. 이 키는 FlowVium 전용 — 다른 세션에 빌려주지 않는다 |
| AISVI 광고 새 판 (2026-10-28, 사장님 — IR 세션·Mac mini2 경유) | 발행마다 | aisviagent.com 실제 사람 방문 0(10/24·10/27) → 눌리는 자리에 utm 링크(`aisviagent.com/?utm_source=<youtube\|naver\|blogger>&utm_medium=<자리>&utm_campaign=flowvium&utm_content=<a\|b\|c>`). 판(`lib/ad-line` AD_VERSIONS): a '이번 주 경제 뉴스, 적기만 하면 3줄 요약' · b '궁금한 종목 뉴스, 가입 없이 AI에게 질문' · c '엑셀 매매 기록 정리, 적어서 시키면 AI가 대신'(10/28 저녁 사이트 '원하는 걸 적으면…' 에 맞춤) + '바로 써 보기'. 자리: 모든 유튜브 설명란 맨 아래(롱폼 `description` · 쇼츠 `shorts_description`, `lib/youtube` uploadRequestBody) · 네이버/Blogger 본문 끝 면책 위(`post_body`, `naver-blog-post`·`blog-publish` withBlogAd) · 쇼츠 끝 2.5초 카드 `aisvi-card-<판>.mp4`(make-outro-clip --card --version, 발행 편수로 차례) · 롱폼 끝 2.5초 카드. 카드 소리는 판마다 그 판의 말(AD_SPOKEN_BY — a '경제 뉴스, 에이스비가 세 줄 요약' · b '종목 뉴스, 에이스비한테 물어보세요' · c '매매 기록, 에이스비가 대신 정리', 10/28 사장님: 옛 '지금 바로 써 보세요' 는 이득이 없다), 화면 작은 글씨로 갈 곳(쇼츠 '채널 링크에서' · 롱폼 '설명란 링크'). 고정 댓글은 옛 한 줄(도메인만 — 링크 댓글 스팸 필터). |
| `market-brief-us` · `market-brief-krmid` · `market-brief-krclose` (cron-runner 로컬, 2026-10-22 / 오전·마감판 10-23, 한국·유럽판은 10-23 멈춤 — 마감판과 겹침) | 미국판 KST 07:05·07:25·07:45 / 한국 오전판 12:03·12:18·12:33(점심 보고서 12:00 발간 뒤, 바로 공개) / 한국 마감판 16:40·17:00·17:20(18:00 예약 공개, 유럽 장중 숫자 + 오늘 밤 체크 2~3개 포함) | **매일 시장 요약 롱폼**(가로 2~3분, 레퍼런스 '오선의 미국 증시' 오늘의 요약 차용) — 미국판: 전날 뉴욕 마감 + 오늘 일정, 한국 오전판(점심): 장중 숫자(몇 시 기준) + 오전장 기사, 한국 마감판(퇴근길): 마감 숫자 + 마감 기사(장 마감 15:20 뒤 기사만), 한국·유럽판: 한국 마감 + 유럽 장중 + 오늘 밤 일정. 지수 = 네이버 지수 API(종가·등락률·장 상태, 휴장이면 안 만듦), 이유 = 그날 마감·종목 기사 본문, 일정 = ForexFactory 주간 JSON(미국·유로존 중간 이상) + Nasdaq 실적(시총 300억$+). 대본 관문(근거 없는 숫자·한글 숫자·채널 의견·끝맺음 + agy 검증 패스). 화면: 검은 제목 카드 → 지수판 → 이야기마다 그 장 기사 사진((장,사진) 쌍마다 사진·뉴스 대조, 없으면 제목 카드) → 일정판, 낭독 자막·배경음·-14 LUFS. 썸네일(10-23 레퍼런스와 차별화) = 왼쪽 짙은 판에 그날 가장 크게 움직인 지수 숫자 칩 + 2줄 핵심(노랑·흰), 오른쪽 사진. 제목 = "반도체 -6.7%, {핵심} | 10/22(목) 미국 증시 마감"(다룬 장 날짜). 첫 화면 = 지수판. 끝 = 3초 안내 카드 + 광고(올린 수로 번갈아 — AISVI 는 2026-10-28 부터 2.5초 한 줄 카드 a→b→c `brief-card-aisvi-<판>.mp4`(`make-brief-ads --card`), 설명란 utm 링크도 같은 판 / FLOWVIUM 실제 적중 긴 광고 — `scripts/video/make-brief-ads.mjs`, flowvium 은 매일 07:45 refresh-flowvium-card 가 다시 굽는다). `scripts/video/make-market-brief.mjs`, 규칙 `scripts/lib/market-brief.mjs`, 기록 `logs/market-brief.json` |
| ~~`weekly-explainer`~~ **2026-10-20 중단** — 첫 회 49h 조회 9(같은 나이 쇼츠 중앙 ~1,000) (cron-runner 로컬, 2026-10-12) | 일 17:00 KST (월 17:00 재시도) | **주 1회 4~6분 단일 이슈 해설**(가로 롱폼) — 매일 '뉴스 총정리'(조회 0~4)를 대신한다(사장님 A안). 그 주 쇼츠가 다룬 이슈 중 기사가 4일 이상 이어진 것을 agy 가 묶고 코드가 순위(조회 합·기사 수). 근거는 기사 **본문**(요약 평균 79자라 부족). 관문: 숫자 근거(한글 자릿수 정규화)·한글 숫자·출처 없는 당위 문장 제거 + agy 검증 패스, 4분 미만이면 안 올림. 멜로 음성·기사 사진(CLIP 배너·중복 거름)·장 꼬리표·자막·배경음·-14 LUFS. 올린 뒤 홍보 댓글 + 묶음 쇼츠 '관련 동영상' → 해설. `scripts/video/make-weekly-explainer.mjs`, 기록 `logs/weekly-explainer.json` |
| `pin-sweep` (cron-runner 로컬, 2026-10-19) | 매일 13:00 KST (`0 4 * * *` UTC) | 고정 댓글 다시 걸기 — `yt-pin-comment.mjs --recent 336 --then-verify 600`: 최근 14일 쇼츠 중 `lib/pin-state` needsPin(단 기록 at 없음 · 시청자 화면에서 안 보임/고정 표시 없음)인 편만 달기·고정 → 10분 뒤 로그아웃 화면 재확인. 같은 편 3번 실패하면 멈춘다(failedTries, 사람에게). 10/19 점검: 재확인 기록이 '끝난 편' 으로 오인돼 실패 편(AvHbcWuXvJQ)이 다시 안 걸렸다 |
| `buy-outcomes` · `buy-outcomes-verify` (cron-runner 로컬) | 매일 03:50 · 04:10 KST (`50 18 * * *` · `10 19 * * *` UTC) | 매수 추천 성적 — `evaluate-recommendations.mjs` 가 평가 시점 지난 매수를 판정하고, `--verify --limit=80` 이 매도로 닫힌 건의 체결·손익을 OHLC 로 다시 잰다. 12/09: OHLC 없는 행(5월 이름 티커·하루 안에 판 건)이 오래된 순 80칸 앞을 영영 차지해 11/07 뒤 검증 0건·418행 대기였다 → 시도 수(`verifyTries`)를 남기고 3번이면 큐에서 빠지며, 새 행부터 본다(`lib/verify-queue`, 테스트 `lib/verify-queue.test` [7]). 검증 시각 `verifiedAt` 을 남겨 `lib/outcome-loop.test` [3] 이 평가 생존을 본다 |
| `pin-watch` (cron-runner 로컬, 2026-10-23) | 10분마다 (`*/10 * * * *`, 보고서 중에도) | 고정 댓글 발행 뒤 관리 — `yt-pin-comment.mjs --due`: 채널 업로드 목록(API)의 **공개** 편(쇼츠·롱폼·예약 공개·손 업로드 모두) 중 안 단 편을 달고 고정(하루 새 댓글 20개 상한) → 단 뒤 +10분·+24시간 로그아웃 화면 재확인(`lib/pin-state` judgeViewer: 광고 줄 보임 · 작성자 칸 정확히 @flowvium · 고정 표시 · 접힘(#expander #more) 없음 · 안 보이면 스팸 필터). 실패하면 `logs/pin-alert.jsonl` 에 남기고 멈추며 `shorts-today-check` 가 ❌ 로 알린다. 10/23 사장님 "댓글다는게 좀 미흡할때가 많네": 예약 공개 롱폼(h_nRYqiJDEg)이 공개 전에 달려다 실패해 고정 댓글 없이 공개됐다. `--due --days 7 --all` = 지난 7일 일괄 점검. 12/09 14:2x~ 유튜브가 `/watch?v=<쇼츠>` 를 3번 중 2번 `/shorts` 화면으로 바꿔 댓글이 안 그려졌다(달기·고정은 됐는데 되읽기·재확인이 못 봐 8편 실패 처리). `/shorts` 면 `lib/yt-comments-panel` openComments 가 화면 안 릴의 댓글 버튼으로 창을 열고(이미 열렸으면 안 누름) 목록이 그려질 때까지 기다린다. 휠은 굴리지 않고(다음 영상으로 넘어감), 창을 못 열거나 목록이 덜 불렸거나 다른 영상이면 빠짐 대신 오류로 끝낸다(거짓 실패·중복 게시 방지). 테스트 `lib/yt-comments-panel.test` |
| 고정 댓글 새 문구 (2026-11-25 사장님 — Mac mini2 경유) | 고정 댓글(쇼츠·롱폼) | "무료 AI 비서 AISVI, 카톡에서 'AISVI' 검색하면 가입 없이 바로 무료 체험"(`lib/ad-line` PIN_LINE), aisviagent.com 링크 없음. 설명란·끝 카드(AD_LINE·adText)는 그대로. 우리 댓글 찾기·시청자 화면 판정은 `AISVI` 로(옛·새 문구 모두 잡혀 중복 게시 없음, `lib/pin-state` judgeViewer). 옛 문구 댓글은 `yt-pin-comment.mjs --rewrite --ids <조회 높은 순>` 으로 ⋮ → 수정(지우지 않음·고정 유지), 하루 20편(--max). 매일 `pin-rewrite`(cron-runner, 12:40 KST `40 3 * * *` UTC) 가 `--rewrite-due --max 20` 으로 원장(단 적 있고 안 고친 편)·조회수(API) 높은 순으로 고른다(`lib/pin-state` rewriteTargets). youtube-profile 에 SID 쿠키가 없으면(로그아웃) 손대지 않고 끝낸다. 고쳐 쓰기 실패는 달기 실패 수를 안 올리고 rewriteError 만 남긴 뒤 멈춘다. 11/25 기준 남은 편 408. 테스트 `lib/pin-comment.test` [5]·[18]·[24]. |
| 새 편 몫 남기기 (2026-11-26) | `yt-pin-comment` · `lib/pin-state` freshReserve·pinBudgetOk | 09:20 밀린 편 따라잡기(--due --days 5)가 하루 새 댓글 20개를 다 써서 그날 새 쇼츠 8편이 고정 댓글 없이 나갔다. 하루 상한 20 은 그대로, 24시간 지난 편은 그 기간 하루 평균 업로드 수(올림)만큼 남기고 쓴다. 목록은 새 편 먼저라 밀린 편에서 멈추면 그 뒤는 안 연다. 테스트 pin-comment [26a–i]. 11/27: 네트워크가 안 닿은 실패(net::ERR_*)는 편의 실패로 안 세고 멈춘다(`isNetworkError`, [27a–e]) — 11/23 XsThh4wCM8E 가 ERR_TIMED_OUT 3번으로 영영 빠졌던 것, 기록 되돌리고 09:25 달았다. |
| `yt-reply` (cron-runner 로컬, 2026-10-27) | 하루 한 번 18:23 KST (`23 9 * * *` UTC, 11/09 사장님 '팬 댓글 점검은 하루 한 번'; 종전 매시) | 시청자 댓글 답글 — `yt-reply-comments.mjs`: 최근 7일 시청자 댓글(우리 것·이미 답한 것 제외, 영상당 하루 10·계정 하루 30 — 11/07 사장님 '대댓글로 팬 관리'; 7일 넘은 영상은 질문만, 최근 답글과 거의 같으면 버림, 단골(두 번 이상) 이름으로, 답한 댓글 하트, 질문은 `logs/comment-questions.jsonl` 다음 편 후보; 11/07 고침: agy 분류를 JSON 글로 받아 그동안 비정치 댓글을 한 번도 분류 못 했음) → 국내정치 영상 댓글은 건너뜀 → agy(argon medium)가 분류·1~2줄 초안(스팸·욕설·정치는 건너뛰고 지우지 않음) → `lib/comment-reply` checkReply(링크·쿠팡·구독 부탁·사라/팔라·의료 조언 금지, 종목 질문엔 '투자 권유가 아닙니다') → 전용 프로필로 답글, 작성자 @flowvium 확인 + 공개 목록(API) 재확인. 원장 `logs/comment-replies.json`. 10/27 사장님 규칙(Mac mini2 경유) |
| `evergreen-fill` (cron-runner 로컬, 2026-10-28) | 매시 :05 (`5 * * * *`, 보고서 중엔 기다림 · 그림 할당량이 차면 멈추고, 다음 창은 Mac mini2 まちのナゼ 몫이라 리셋 + 3시간까지 쉼(창 번갈아), `logs/agy-image-reset.json`) | 상시 쇼츠 풀 채우기 — `video/make-evergreen-short.mjs --fill-hours 120`(12/05 사장님 예비 목표 120h: 목표 편수 = 올림(최근 7일 하루 공개 편수 × 5), 모르면 15·상한 80 — `lib/shorts-spare` evergreenTarget): `data/evergreen-shorts.json` 대본(날짜·가격·권유 없는 주식 상식, `lib/evergreen-check` 통과 · agy 사실 감수) → agy 그림(글자·숫자 없는 일러스트) → 쇼츠와 같은 음성·캡션·배경음·음량 → `reports/video/evergreen-pool/<id>/`. `video-publish` 가 렌더 실패·지연·부하로 못 만들고 뉴스 예비도 없을 때만 한 편 꺼낸다(새 뉴스가 없어 거른 회차엔 안 씀). 제목·설명·태그는 메타 그대로(뉴스 문구 없음), 재생목록 '주식 상식 · 40초 쇼츠'. 한 번 나간 주제는 다시 안 만든다. 목표 편수 미만이면 check-stall [13] 경보. 10/28 Mac mini2(사장님 위임) '36시간치' → 12/05 '120시간'(대본 22 → 47편, 새 25편 agy 감수 7곳 반영). 22:00 보고 첫 줄 '예비 Nh / 목표 120h'(`report-first-line`). |
| 사이트 소개 롱폼 · 관련 동영상 (2026-10-02) | 발행마다 | 쇼츠 설명·댓글 링크는 2023-08-31 부터 안 눌린다 → `make-site-tour`(실제 사이트 화면 7장면, 101초) 롱폼 OwRQLZ8DHzU(설명란 utm 링크·챕터) · `yt-related-video` 가 쇼츠 '관련 동영상' 을 그 롱폼으로(스튜디오 화면, 프로필 잠금 `logs/youtube-profile.lock`). 새 쇼츠는 video-publish 가 업로드 뒤 띄운다(`RELATED_VIDEO=0` 끔). 채널 링크 2개(flowvium.net/ko/report·aisviagent.com, utm medium=channel) |

---

### 인프라 규칙

| 항목 | 규칙 |
|------|------|
| Redis 쓰기 | 직접 `redis.set` 금지 → `loggedRedisSet` 헬퍼 사용 |
| 외부 fetch | 가능하면 `loggedFetch` 사용 (자동 REDACT + 타이밍) |
| 로그 | `src/lib/logger.ts` — JSON stdout + Redis 적재 (warn/error, 최대 500건) |
| i18n | next-intl, 16개 언어 (ko·en·ja·zh-CN·zh-TW·es·fr·de·pt·ru·ar·hi·id·th·tr·vi) |
| AI 우선순위 | EXAONE vLLM (로컬 무료) → **GROQ llama-3.3-70b** → GROQ 8b → **Qwen 2.5 72B** (OpenRouter free, OPENROUTER_API_KEY 설정 시) → Gemini 2.0 Flash (유료 최종 폴백). Redis TPD guard로 GROQ 소진 즉시 Qwen/Gemini로 전환. 체인: `src/lib/ai-providers.ts` |
| 유료 API 잠금 | "월 $200 후원 목표 도달 시 오픈" 형식만 사용 |
| 암호화 백업 → Dropbox (2026-12-07 사장님 "할 수 있는 건 최대한", Mac mini2 권고) | 매일 04:50 `com.spinai.flowvium-backup-enc` | `scripts/backup-encrypted.mjs`·`lib/backup-crypt.mjs`(AES-256-GCM, 헤더 AAD, 0600)·`restore-encrypted.mjs`. 로컬 백업을 묶어 암호화 → 올리기 전 복호화 검증 → `~/Dropbox/FlowVium-backup` 7개 유지. 키는 `~/.config/flowvium/backup.key`(클라우드 밖, Dropbox·agy 로 안 감). 왕복 복구 시험: DB·시크릿 바이트 동일, 틀린 키 거부. Drive 창 끔. 코드는 agy neon 작성, 3자 채점 Gemini 7.2→8.6·Claude 8.5. |
| Gemini API 키는 TTS 전용 (2026-12-07 사장님 "이런일 없게 조치해") | 상시 | `lib/video-eye.mjs` 의 API(gemini-2.5-flash) 폴백 삭제 — 눈검증은 agy(로그인 계정)만, 못 보면 checked=false. 키를 쓰는 곳은 `tts/gemini_fetch.mjs`(gemini-3.8-flash-tts) 하나. 시험 `video-eye-no-api.test`(fetch 0회). agy 는 환경변수 키가 있어도 로그인 계정으로 돈다(가짜 키로 확인). 채점 Gemini 8.8·Claude 8.6. |
| 눈검증 Claude 대체 (2026-12-18) | 상시 | agy 할당량 소진(12/18 14시~) 뒤 쇼츠 8편이 전부 '판정 없음'으로 나감 — 대본은 Claude 가 대신 썼는데 눈검증에만 대체가 없었다. `lib/video-eye.mjs`: agy 가 못 보면 claude -p(sonnet, 도구는 Read 하나, MCP·세션 기록 없음)가 같은 프레임을 본다. stream-json 의 Read 호출로 프레임을 **전부 열었는지** 세고, 한 장이라도 안 열었으면 판정을 버린다. 둘 다 못 보면 전처럼 checked=false. EYE_CLAUDE=0 으로 끔. 사용 한도로 못 본 편(agy 할당량·Claude 사용 한도 둘 다)은 그대로 올리고 로그에 '판정 없음(한도)'(12/19 사장님 "한도가 달아서 검사를 못받는 경우 그냥 올려"). 한도가 아닌 이유로 판정을 못 낸 쇼츠(파일·크래시·검사 오류)는 올리지 않고 손볼 자리로 옮긴 뒤 예비 편으로 슬롯을 다시 부른다(Mac mini2 12/18, `eyeHoldReason`·`holdAndRunReserve` — 썸네일 관문과 같은 길). 결함 판정으로는 전처럼 막지 않는다. agy 실패 사유는 봉투의 error 를 옮긴다(전엔 'structured_output 없음'으로 할당량이 가려졌다). 사유 목록은 검사마다 비운다(전엔 앞 편 사유가 쌓였다). 시험 `video-eye-claude.test`. 실측: 12/18 21:54 쇼츠 8장 15초 이상 없음. |
| 정지 사진 2초 마디 (2026-12-19) | 상시 | 사장님 지시 4(Mac mini2 12/19 "정지 그림 zoompan ≤2초"). 실측: 쇼츠 장면 5~20초인데 첫 장면 2.7초 뒤와 2~4번 장면은 사진 한 장이 움직임 없이 끝까지 — 12초 장면 최장 정지 11.9초. `lib/shorts-opening.mjs sceneMediaFilter` 한 곳에서: 정지 사진은 2초 이하 같은 길이 마디로 나눠 구도(원래·당긴·다른 높이)를 돌리고 마디마다 1.0 에서 8% 다가간다. 첫 장면은 0~2.7초 컷 그대로, 그 뒤부터. 영상 클립·아웃트로·글 카드는 그대로. make-shorts·make-evergreen-short 공용. 시험 `shorts-beats.test`(실제로 그려 0.1초마다 화면 차이: 최장 정지 0.3초·12초에 컷 5번·컷 사이 82% 움직임). 렌더 비용 20초 장면 2.3→4.8초, 최대 메모리 520→684MB. |
| Gemini 목소리 감독 메모 (2026-12-19) | 상시 | 사장님 지시 1(Mac mini2 12/19 "AI 목소리 자연스럽게"). `lib/gemini-tts.mjs GEMINI_DIRECTOR_NOTES`: 대본 앞에 구글 형식 **영어** 머리말(# AUDIO PROFILE·## THE SCENE·### DIRECTOR'S NOTES)과 '#### TRANSCRIPT'. 실측(whisper 되들음): 한국어 지시문은 2/2 번 통째로 읽음(일치 0.26), 짧은 영어 앞말도 읽음(0.61), 영어 머리말은 4/4 번 안 읽음(0.91~0.96, 메모 없는 판 0.94~0.97)·같은 대본 3쌍 모두 억양 폭 커짐(음높이 표준편차 +0.5~1.0 반음). [sighs] 등 한숨은 안 씀(9/03 사장님). 되듣기에서 떨어진 문장은 메모 없이 다시 부른다(GEMINI_TTS_NOTES=0). KO_TTS_GEMINI_NOTES=0 으로 전부 끔. 실제 경로 시험: 4문장 1번 호출·자르기·정렬·되듣기 최저 0.93·잡음 관문 통과. 시험 `gemini-tts.test [1]~[1c]`. |
| 단어 단위 자막 (2026-12-19) | 상시 | 사장님 지시 3(Mac mini2 12/19). 큐(12자 한 줄)는 그대로, 큐 안 **지금 말하는 낱말만** 연두(#b6ff3b)·나머지 흰색. 낱말 시각은 whisper 글자 시각(`lib/subtitle.mjs cuesFromAlignment` 의 words, `wordStates`). 화면 글은 숫자 붙여쓰기로 공백만 바뀌므로 공백 아닌 글자 순번으로 짚는다 — 상태마다 글자 배치가 같다. make-shorts `renderSceneOverlays`(첫 화면 미리 다시 그리기도 같은 함수)·make-evergreen-short 공용, 합성은 상태 구간(ovWin)으로. 안전영역은 12/10 부터 지시값과 같다(SAFE y 250–1400·x 90–930). 눈검증 중 찾은 결함도 고침: 띄어 쓴 조사 붙이기가 관형사 '이'를 붙여 "분이라면이 소식이"·"그래서이 숫자가"(자막·TTS 글 둘 다) — '이'는 띄어쓰기로 못 가르므로 붙이지 않는다. 시험 `word-caption.test`·`shorts-layout.test`. |
| 말 사이 쉼·목소리 다듬기 (2026-12-19) | 상시 | 사장님 지시 1·2(Mac mini2 12/19 "간격 120–300ms 불규칙 · highpass 80 → acompressor 2:1 · auto-editor --margin 0.1s"). `lib/vo-pause.mjs`: 말 **사이** 0.35초 넘는 쉼만 0.18~0.30초로, 쉼마다 다르게(같은 편은 같게). 첫 말 앞·끝 말 뒤는 그대로. atrim 으로 표본 단위 정확, 자막 글자 시각도 들어낸 만큼 당긴다. `lib/vo-polish.mjs`: highpass 80Hz → 2:1 압축(문턱 −20dB). 둘 다 TTS 뒤·잡음 관문 앞(관문은 줄인 뒤 파일을 잰다), make-shorts·make-evergreen-short 공용. 실측(Gemini 4파일): 0.39~0.85초 쉼 → 0.21~0.29초, 되들음 일치 0.99~1.00, 잡음 관문 통과, 음량 폭(LRA) 3.2→2.1·2.9→2.2·2.7→1.8·1.5→1.0 LU. 안 넣은 것: 룸톤 −60dB(말 사이에 배경음이 늘 깔려 안 들림)·aecho(사람 청취 전엔 안 켬)·auto-editor(같은 일을 vo-pause 가 자막 시각과 함께 한다). SHORTS_PAUSE=0·SHORTS_POLISH=0 으로 끔. 시험 `vo-pause.test`·`vo-polish.test`. |
| 그림은 Nano Banana 3 만 (2026-12-20) | 상시 | 사장님 "사진만들때는 다 나노바나나3로 해"(Mac mini2 12/20). `lib/agy-image.mjs` `IMAGE_POLICY`: agy generate_image 는 모델을 고를 수 없고 실제로 Nano Banana 2(gemini-3.1-flash-image)라 **agy 그림 생성을 멈춘다**(agy 를 부르지 않고 이유를 돌려준다 — 대신 만들지 않는다). 상시 쇼츠 채우기는 새 그림이 필요한 편을 건너뛰고, 그림이 이미 다 있는 편만 굽는다. Flow 이미지 모델(`lib/flow.mjs` IMAGE_MODEL)도 같은 값 — 드롭다운에 없으면 option_missing 으로 멈춘다. 시험 `agy-image.test [8]`·`flow-model-label.test`. |
| Gemini 웹 Nano Banana 3 그림 (2026-12-20) | 상시 | `lib/gemini-web-image.mjs`: 공유 크롬(9334)에 새 창으로 gemini.google.com/image(Ultra 계정)를 열어 그림 한 장. 화면에 'Nano Banana 3' 글자가 있어야만 입력(없으면 멈춤), 로그인 안 됐으면 멈춤(사람할일), 하루 30장·장 사이 40초(`logs/gemini-web-image.json`), 150초 안에 안 오면 실패, 끝나면 그 창만 닫는다. 받은 webp 를 jpg 로 바꾼 뒤 크기·밝기·비율을 잰다(agy 와 같은 `checkImage`). 상시 쇼츠 그림·표지 다시 그리기가 이 경로를 쓴다. 실측: 1344x756, 장당 24~37초. 시험 `gemini-web-image.test`(10). |
| 쇼츠 구성 원칙 — 훅·결말·반전 (2026-12-20) | 상시 | 사장님 "이거 다 반영해"(Mac mini2 12/20). `lib/story-arc.mjs` `STORY_RULE` 을 한 이슈 쇼츠 대본 프롬프트에 그대로: "첫 3초에는 인지충돌, 비주얼 훅, 호기심 갭 중 하나를 써 줘. 결말은 카타르시스, 클리프행어, 미러링 중 하나로 해 줘. 모든 문제가 해결된 것 같은 지점에 반전을 하나 넣어 줘." — 반전·결말도 기사에 있는 사실로만. 모델은 hookType·twist·endingType 칸으로 답하고, 렌더 로그에 `[구성] 훅:유형 · 결말:유형 · 반전:N초`, meta 에 `story`. 눈검증은 그 세 시각 프레임을 더 뽑아 "세 가지가 화면에 실제로 보이는가"를 묻는다(경고만, 막지 않음). 브리핑 편(뉴스 여럿)은 반전 없이 훅 유형 + 결말(다음 회차 예고 클리프행어 또는 첫 장면 미러링)만(`BRIEF_STORY_RULE`). 상시 쇼츠는 사람이 쓴 대본이라 data 의 `storyFrom`(63) 번째 편부터 hookType·twist·endingType 칸이 있어야 통과(`evergreen-check` — 그 전 63편은 그대로). SHORTS_STORY=0 으로 끔. 시험 `story-arc.test`·`video-eye-at.test`. |
| 눈검증: 아래쪽 비운 자리 안내 (2026-12-20) | 상시 | 쇼츠 아래 72% 아래 검정은 폰에서 유튜브 채널명·제목·구독 버튼이 덮는 자리라 일부러 비운다(12/10 안전영역). 눈검증이 이를 "빈 화면"으로 12/19·12/20 세 번 경고해 `lib/video-eye.mjs` `eyePrompt` 가 쇼츠에만 그 자리를 알려 준다(값은 `lib/shorts-layout.mjs` `UI_RESERVED_FROM` 하나). 썸네일·광고엔 안 넣음, 빈 화면 검사는 그대로. 시험 `video-eye-reserved.test` |
| 썸네일 제목 마디에서 자르기 (2026-12-20) | 상시 | `lib/shorts-thumb.mjs` `cutHead`: 24자 넘는 헤드라인을 낱말에서 자르고 "…" 붙여 "안…" 처럼 뜻이 끊겼다(12/19·12/20 눈검증). 헤드라인의 "…"·".."·"," 마디 중 24자 안에 끝나는(8자 이상·따옴표 짝 맞는) 가장 긴 마디까지만 쓴다. 없을 때만 예전 방식. 최근 60편 기준 "…" 끝 60→31. 시험 `shorts-thumb-cut.test` |
| 그래프 쇼츠 썸네일은 통째로 (2026-12-23) | 상시 | `lib/shorts-thumb.mjs` `whole`: 가로 그래프를 세로 화면에 꽉 채우면 숫자·글자 양끝이 잘렸다("스피 고점 대"). 그래프 편(`item.data`)은 자르지도 어둡게 덮지도 않고 가운데에 둔다. 사진 편은 그대로. 시험 `shorts-thumb-whole.test.mjs` |
| 훅 유형 편마다 돌리기 (2026-12-20) | 상시 | 구성 원칙 첫날 6편 중 5편이 "인지충돌" 훅으로 쏠림. `lib/story-arc.mjs` `pickHook`(뼈대와 같은 편 수로 인지충돌·비주얼 훅·호기심 갭을 돌림) + `storyRule` 이 프롬프트에 이번 편 유형을 붙인다(사장님 문장 그대로, 기사 사실로 안 되면 다른 유형·실제 유형 기록). make-shorts 단일·브리핑 둘 다. 시험 `story-arc.test` [8] |
| 눈검증 결말 프레임·끝 광고 카드 (2026-12-21) | 상시 | 결말 확인 프레임이 마지막 장면 끝에 붙인 구독 권유 문장 위에 떨어져 "결말이 안 보임" 경고가 12/20·12/21 4건. `lib/story-arc.mjs` `storyArc(scenes,{cta})` 가 구독 권유 앞 본문 한가운데(장면 시작+길이×앞 글자 비율×0.6)를 본다(make-shorts 가 cta 넘김). `lib/video-eye.mjs` `eyePrompt` 는 끝 광고 카드가 일부러 붙인 것임을 알려 준다(쇼츠만). 시험 story-arc [9]·video-eye-reserved [5]. 12/23: 결말 질문에 그 시각과 그때 대사를 같이 줘 구독 권유 자막·문장 토막을 결말로 보지 않게 했다([10]) |
| 숫자·그래프 쇼츠 (2026-12-23, 시험) | 손 실행 → 예약 | `scripts/video/make-data-short.mjs --kind flow\|drawdown\|inflation\|jobs --out <폴더>`(12/23 물가 상승률과 물건값·일자리와 실업률 추가 — FRED 와 노동통계국 값을 맞춰 본다). 대본은 받은 숫자를 틀에 넣어 만들고(`lib/data-short`), 네이버 수량·야후 종가와 어긋나면 만들지 않는다. 셈은 화면에 보이는 정수끼리 하고 `assertSums` 가 만들 때마다 다시 맞춘다. 완성 파일의 소리를 받아써 숫자를 하나씩 맞춰 보고(`lib/number-readback`) 어긋나면 새로 녹음, 세 번 어긋나면 버린다. 그래프(`lib/data-chart`)는 y 420~1250 을 채우고 문장 시각에 맞춰 움직인다(`lib/data-draw` 가 음성 뒤에 프레임을 찍는다). 훅·자막 한 줄, 끝 카드 없음. 시험은 실제로 그려서 멈춘 시간·안전영역·글자 겹침을 잰다. `lib/queued-short`: `logs/queued-short.json` {dir, from, until} 이 있으면 그 시간의 정규 칸 하나를 대신 나간다. 시험 data-short.test·queued-short.test |
| 증시 요약 영상 화면 (2026-12-23) | scripts/video/make-market-brief.mjs | 사진이 없는 장은 검은 제목 화면 대신 문장(숫자 강조)과 그 종목의 1개월 그래프. 이름이 똑같은 종목만, 문장이나 장 제목이 말할 때만 그린다. 썸네일은 그날 지수의 하루 흐름, 못 받으면 지수 등락 목록. lib/brief-visuals · 시험 brief-visuals.test |
| 증시 요약 한국 종목 그래프 = 정규장 종가 (2026-12-23) | 상시 | `lib/brief-visuals.mjs` `yahooSymbol`·`yahooDaily`: 네이버 일별 '종가' 는 저녁 거래 값으로 계속 바뀌어 기사와 어긋났다(삼성전자 180,800 vs 181,100). 한국 종목은 야후 일별 종가로 그린다. 못 받으면 글 카드 |
| 한국 마감 기사 고르기 (2026-12-23) | 평일 16:40 | `lib/market-brief.mjs` `KR_WHOLE`: 제목에 '마감'·'(종합)' 이 없어도 시장 이름 + 그날 움직임이면 시장 전체 기사로 본다. 상장·환율·채권·전망·남의 나라 기사는 뺀다. 시장 전체 기사가 업종 기사보다 앞. 12/07·12/23 은 옛 규칙이 시장 기사를 하나도 못 잡았다. 시험 `market-brief.test.mjs` [14e][14f] |
| 세계 시장 수익률 탭 이름 (2026-12-23) | /intelligence?tab=capital | 숫자가 ETF 가격 수익률인데 자금 유입·흐름이라고 적혀 있던 이름 17개를 세 언어에서 고쳤다. 각주에 실제 유입액이 아님을 밝힌다. 시험 flow-labels.test |
| 물가 상승률 '이전' 값 (2026-12-23) | `/api/macro-indicators` | 2025-10 물가지수가 발표되지 않아 '이전' 이 한 달 밀린 비교(4.08%)로 나왔다. 1년 전 같은 달이 있는 달끼리만 견준다(`src/lib/yoy.mjs`) → 9월 3.7%. 시험 yoy.test |
| 사진 밀기 가운데·출처 글자 바탕 (2026-12-23) | 쇼츠 | `lib/shorts-layout` mediaFilter 가 다가갈수록 오른쪽 아래로 흐르던 것(최대 108px)을 프레임마다 가운데에 얹어 고쳤다. 출처 글자 뒤에 어두운 바탕(흰 사진 위 대비 1.3 → 6.7). 시험 photo-zoom.test |
| 쇼츠 하루 4편 (2026-12-23) | 14:10·17:20·19:20·21:45 | launchd `com.spinai.flowvium-video` 칸을 8 → 4 로. 백필·점검은 그 plist 를 읽어 따라간다. 사진 자르기(TRIM)는 권리 분명 모드에서 끈다. 고정 댓글 고쳐 쓰기는 `logs/pause-pin-rewrite` 가 있으면 쉰다. lib 시험은 두 스위치를 끈 값으로 돈다(`run-lib-tests`) |
| 쇼츠 끝 AISVI 광고 교체 (2026-12-23) | 쇼츠 | `lib/promo-card` AISVI_SHORT_ADS 맨 앞이 `aisvi-ad-kakao-1223.mp4`(3초). 파일이 없으면 v21 → v45 → v16. 네 편씩 번갈아·긴 영상 광고는 그대로. 시험 promo-card [2h] |
| 끝 카드 스위치 (2026-12-23 **켜짐**) | 렌더·발행마다 | `.env.local` 에 `BRAND_CARD_ONLY=1` 이면 쇼츠·긴 영상·상식 편·성적표 영상 모두 브랜드 카드만(`assets/outro/flowvium-card-brand.mp4`·`brief-ad-flowvium-brand.mp4`, `scripts/video/make-brand-card.mjs`). 파일이 없으면 카드 없이 간다. 풀에 이미 있는 상식 편은 바꿔 구운 사본(`shorts-ko-brand.mp4`)으로 나간다(`lib/shorts-spare`). AISVI 차례(네 편씩, promoFor)면 `shorts-ko-aisvi.mp4` 사본. 시험 brand-card.test |
| 그림을 연 기록 읽기·확인 안 된 사진 보류 (2026-12-23) | 렌더마다 | agy 1.6.2 가 경로 앞에 다른 칸을 붙여 `lib/agy-viewed` 가 '안 열고 답함' 으로 잘못 세었다(사진·뉴스 대조 60번 중 48번이 버려짐, 눈검증도 Claude 로 넘어감). 인자 JSON 을 통째로 읽는다. `lib/photo-story` 는 agy 가 못 보면 Claude 가 보고, 판정을 못 받은 사진은 뺀다(전에는 통과). 시험 agy-viewed [9]·photo-story [6][7] |
| 권리 분명한 그림만 쓰는 스위치 (2026-12-23 **켜짐**) | 렌더·발행마다 | `.env.local` 의 `RIGHTS_CLEAR_ONLY=1`(재기동 없음). `lib/rights-mode`. 기사·구글 사진을 안 가져온다(쇼츠·예비·시장 요약·주간 해설), 쇼츠는 Commons·공공누리 1유형 중 저자·원본 주소가 있는 사진만(영상 정지 화면 제외), 뉴스와 맞다고 확인된 사진만(`lib/photo-story` 엄격: 원본 제목 규칙, agy 가 못 보면 Claude), 낼 뉴스가 없으면 상식 편, 올리기 직전 마지막 막이. 켜짐과 상관없이 올린 편마다 그림 출처·라이선스·저자·주소를 `logs/picture-rights.jsonl` 에 남긴다. 시험 rights-mode.test·photo-story.test [6] |
| Gemini TTS 한도 경보·멈춤 깃발 (2026-12-22) | 매 TTS 호출 | mini2 요청(사장님 위임). `scripts/tts/gemini_fetch.mjs` 가 부르기 전마다 드라이브 `_shared/TTS_STOP.flag` 를 보고(있으면 Gemini 건너뜀 → 회차 전체 melo), 429·RESOURCE_EXHAUSTED·quota 오류면 `_shared/tts_alerts.txt` 에 "YYYY-MM-DD HH:mm TTS-429 mini1 gemini_fetch.mjs flowvium-tts <코드>" 한 줄을 남기고 다시 부르지 않고 끝낸다(예전의 분당 한도 한 번 기다리기 없앰). 드라이브는 자식 프로세스+시간 제한으로만 만지고, 못 쓰면 `logs/tts_alerts.txt`. 이 맥 안의 `logs/TTS_STOP.flag` 도 본다(드라이브가 꺼져 공유 깃발이 안 닿을 때). 공유 폴더가 아예 안 보이면 멈춤 지시를 확인할 수 없으니 Gemini 를 부르지 않는다(회차는 melo). `lib/tts-guard.mjs`, 시험 tts-guard.test |
| 네이버 로그인 '상태 유지' 확인 (2026-12-22) | 로그인 때 | 12/22 10:53 로그인 뒤 창을 닫자 로그인이 풀려 10:54 게시 실패 — '로그인 상태 유지' 를 안 켜면 로그인 쿠키가 창과 함께 사라진다. `naver-login.mjs` 는 창을 닫아도 남는 로그인일 때만 성공으로 치고, 세션 로그인이면 로그아웃해 로그인 화면으로 되돌리고 창을 열어 둔 채 기다린다. `lib/naver-login-state.mjs`, 시험 naver-login-state.test |
| 장 마감·주간 해설 대본 Claude 대체 (2026-12-18) | 상시 | agy 할당량 소진(12/18) 뒤 한국 장 마감 영상이 8번 "대본을 못 받았다"로 실패 — 쇼츠 대본(agyTextChain)엔 Claude 대체가 있었지만 agyReport(스키마 JSON)엔 없었다. `lib/agy-report.mjs`: 사슬이 다 못 하면 opt.claude 가 켜진 호출만 claude -p(sonnet)로 다시 묻고, 스키마 호출은 JSON 객체를 꺼내 같은 모양으로 돌려준다(작업보고·합격 조건 검사 그대로). 기본은 끔 — 그림을 봐야 하는 호출에 글만 보는 Claude 가 답하면 안 된다. 켠 곳: make-market-brief 대본·근거 검증, make-weekly-explainer 대본(agy 가 막힌 날은 Claude 가 쓴 대본을 Claude 가 검증하므로 숫자·당위·장중 등락 규칙 검사가 같이 돈다). 시험 `agy-report-claude.test`. |
| 보고서 입력 연결 기다리기·절반 비면 멈춤 (2026-12-23) | 보고서마다 | 12/23 저녁 회차가 사이트 데이터 16가지·21가지를 0.5초 만에 못 받았다. Node 는 주소마다 250ms 만 기다리는데(IPv4 2개, IPv6 는 길 없음) 그 순간 연결이 그보다 느렸다. `lib/net-connect.mjs` 가 3초로 늘리고, 실패 까닭을 로그에 남기고(`[fetch] 까닭 — 주소`), 절반 넘게 비면 보고서를 만들지 않는다. 시험 `net-connect.test.mjs` |
| 연준 회의일 한 파일·빈 시세 저장 금지 (2026-12-23) | 상시 | 회의일은 `src/lib/fomc-dates.mjs`(연준 공식 달력, 2027-11 까지)에서만 온다 — 금리 전망·경제 캘린더(화면·API)·거시 지표가 같이 쓴다. 전에는 네 곳이 달랐고 12/10 회의 뒤 금리 전망이 비었다. 일정이 떨어지면 `fomc-dates.test.mjs` 가 실패한다. 수익률 지도는 자산이 절반도 안 온 회차를 저장하지 않고 지난 자료를 낸다(`lib/capital-save.mjs`). 서버의 연결 대기도 3초(`src/instrumentation.ts`) |
| 지수 하루 변화는 바로 앞 거래일과만 (2026-12-23) | 보고서마다 | 12/23 코스피 +0.97% 인 날 보고서가 "1.3% 빠졌다"고 냈다 — Yahoo 가 12/22 봉을 비워 21일과 비교했다. `lib/index-change.mjs`: 한국 지수는 네이버 종가, 그 밖은 Yahoo, 앞 거래일 값이 비면 변화를 적지 않는다. 보고서와 `narrative-fix` 가 같이 쓴다. 시험 `index-change.test.mjs` |
| 2027 지표 발표일 공식 표 (2026-12-23) | 상시 | `src/lib/us-releases.mjs` — 고용·CPI·PPI·PCE·GDP·소매판매 열두 달. 백악관 예산관리국 2027 표와 BEA·Census 일정으로 맞췄다. 경제 캘린더와 거시 지표, 일정 API가 같이 쓴다(일정 API는 FRED가 아직 안 낸 달만 표로 채운다, 2026-12-24)(전에는 캘린더 11개가 공식과 달랐다). ISM 은 공식 일정이 나올 때까지 뺀다. 시험 `us-releases.test.mjs` |
| 사진 없는 장면은 글자 카드 · 끝 광고 크기 맞춤 (2026-12-24) | 쇼츠 렌더마다 | 사진을 못 찾은 장면에 빈 배경 대신 그 장면에서 말하는 문장을 적는다(`lib/scene-card`, 적을 말이 없으면 그 회차를 거른다). 끝 광고는 붙이기 전에 본편 소리 크기에 맞춘다(`lib/loudness` matchTail). 예비 편도 '끝 카드' 줄을 남긴다. 시험 `scene-card.test`·`match-tail.test` |
| 배당락 감지는 바로 앞 거래일 봉이 있을 때만 (2026-12-24) | 수익률 지도·보고서 | 원천이 하루 봉을 빼고 주자 13종목을 배당락으로 잘못 적어 1주·4주 수익률이 부풀었다(대만 -0.5% → +3.8%). 앞 봉과 사이에 평일이 있으면 감지하지 않고 배당 기록으로만 채운다. 이미 잘못 적힌 항목은 봉이 채워지면 스스로 지운다(`isMissingBarArtifact`). 시험 `period-return.test` |
| 수익률을 다른 출처로 대조 (2026-12-24) | 수익률 지도·보고서 | `/api/capital-flows` 가 새로 만들 때 Nasdaq 종가로 1주·4주·13주를 다시 재어 0.5%p 넘게 다른 종목은 뺀다(lib/period-return returnConflicts, 두 출처는 6개월 실측 0.006% 안으로 같다). 배당으로 적힌 것이 Nasdaq 에서 그 전날의 등락이면 지운다. 결과는 응답 `crossCheck`. Nasdaq 이 12초 안에 답하지 않으면 값은 두고 확인된 수에서 뺀다. 시험 period-return.test |
| 배경음악 출처 표기·예비 편 곡 확인 (2026-12-25) | 쇼츠·시장 요약 | 곡은 `assets/bgm/SOURCES.json` 에 적힌 것만. 섞을 때 영상 파일에 출처 문구를 적고(lib/music-credit), 모든 업로드가 지나는 lib/youtube 가 읽어 설명란에 넣는다. 예비 편은 지금 쓰는 곡으로 만든 것만 나가고(lib/spare-music), 아니면 한 시간에 한 편씩 같은 그림·대본으로 다시 만든다. 다시 만든 파일은 길이·출처·소리 크기를 재고, 어긋나면 넣지 않는다. 시험 music-credit·spare-music |
| 휴장일 (2026-12-25) | 보고서·탭 이름 | 장 상황이 거래소 휴일을 안다(lib/market-holidays, 규칙과 음력으로 셈함). 성탄절 보고서들이 쉬는 시장을 "장중"·"개장을 앞둔"이라고 썼다. 미국이 13시에 닫는 날도 안다. 임시공휴일·선거일은 아직 모른다. 지난 회차를 고쳐 올리면 지난 보고서 목록의 첫머리도 바뀐다 |
| 예비 쇼츠 세기 (2026-12-25) | 22:00 보고·멈춤 점검·매시 채우기 | 바로 올릴 수 있는 편만 센다(`usableSpares`). 8편이 있으면 다시 만들기를 쉬고, 4편 아래면 알린다 |
| 한국 종목 하루 등락 (2026-12-25) | 사이트 | `/api/stock-price` 의 한국 종목 등락은 거래소 기준가로 셈한 값을 쓴다(lib/kr-day-change). 전날 밤 8시 가격을 기준으로 셈해 SK하이닉스 -0.17% 가 -1.01% 로 나왔다 |
| 자막 시각 바로잡기 · 반대말 확인 (2026-12-25) | 쇼츠·롱폼 | 자막은 받아쓴 말에서 대본과 같은 글자를 찾아 그 시각에 띄운다(tts/align_common). 낱말 수나 길이 비율로 어림하면 0.7초까지 먼저 떴다. 매수가 매도로, 올랐다가 내렸다로 들리면 그 편은 쓰지 않는다 |
| 그래프 쇼츠: 외국인·개인이 함께 판 날 (2026-12-25) | 쇼츠 | 기관이 거의 다 받은 날의 이야기(lib/data-short bothSoldStory). 등락률은 다음·야후 정규장 종가가 같을 때만 쓴다. 네이버 종목 종가는 시간외 거래가 섞인다 |
| 그래프 쇼츠: 올해 가장 많이 오른 3일 (2026-12-26) | 쇼츠 | `make-data-short --kind bestdays`. 지난해 마지막 종가부터 네이버·야후 날짜와 값이 하루도 빠짐없이 같을 때만. 많이 내린 3일을 뺀 값도 함께 말하고, 오른 날이 가장 많이 내린 날의 바로 다음 거래일일 때만 만든다(lib/data-short bestDaysStory) |
| 예비 편 말·자막 확인, 목소리 한도 나눠 쓰기 (2026-12-25) | 쇼츠 | 예비 편은 합성 전에 다른 귀로 들어 숫자·이름·빠진 문장과 자막 시각(하나 0.6초·전체 0.3초)을 대본과 맞춰 보고 어긋나면 넣지 않는다(lib/spoken-check). 끝 카드는 본편 크기에 맞추고 2.5dB 넘게 크면 막는다. 목소리 하루 한도는 뉴스·시장 요약 몫을 남기고 쓴다(lib/tts-budget). 쇼츠는 그림을 고른 뒤 녹음한다. 계속 실패하는 정기 작업은 다시 돌리는 간격을 20분에서 6시간까지 벌린다(lib/heal-pick). 시험 spoken-check·tts-budget·heal-pick |
| 보고서 글쓰기 Claude 대체 (2026-12-24) | 회차마다 | agy 할당량이 떨어지자 보고서가 14:30~20:20 다섯 번 연속 실패했다. agy 사슬이 다 못 하면 `claude -p`(sonnet)가 대신 쓴다 — 함께 부른 호출이 서로를 막지 않게 따로 띄우고 한 번에 셋까지(`lib/agy-report` claudeSlot · `lib/claude-text` claudeTextAsync). 시험 `agy-report-claude.test` [8][9] |
| 거시 지표는 직전 발표와 견준다 (2026-12-24) | 상시 | `src/lib/macro-change.mjs` — 4월에 손으로 적은 예상치를 컨센서스로 보여 주고 해석까지 만들던 것을 뺐다. 방향·금리 영향·연쇄 영향은 실제 직전 발표값과 비교한 것이다. 생산자물가는 최종수요 12개월 상승률(PPIFID). 시험 `macro-change.test.mjs` |
