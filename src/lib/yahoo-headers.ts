/** Yahoo Finance 요청 헤더 — 의존성 없는 모듈(테스트가 그대로 불러 실제 Yahoo 에 같은 헤더로 묻는다). */
export const YAHOO_HEADERS = {
  // 2026-12-17: Mac 크롬 전체 UA 는 Yahoo 가 429 로 거절했다(8/19 로그 시작부터 capital-flows spark 매번 실패 → Nasdaq 대체).
  //   짧은 UA 는 chart·spark·getcrumb·quoteSummary·options 모두 200. 확인: scripts/lib/yahoo-headers.test.mjs(살아 있는 Yahoo 대조).
  'User-Agent': 'Mozilla/5.0',
  'Accept': 'application/json',
};
