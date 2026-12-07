#!/usr/bin/env node
/**
 * youtube-scopes.test.mjs — 수익(estimatedRevenue)을 읽으려면 yt-analytics-monetary.readonly 가 있어야 한다. 2026-12-07 신설.
 * 12/07 사장님이 '사람할일'을 했다고 했는데도 수익 조회는 "Insufficient permission" 이었다 —
 *   토큰이 요청한 권한 목록(SCOPES)에 그 범위가 아예 없어, 다시 로그인해도 받을 수가 없었다.
 */
import { SCOPES, authUrl, credentialsPresent } from './youtube.mjs';
const need = 'https://www.googleapis.com/auth/yt-analytics-monetary.readonly';
let fails = 0;
const t1 = SCOPES.includes(need) && SCOPES.includes('https://www.googleapis.com/auth/yt-analytics.readonly') && new Set(SCOPES).size === SCOPES.length;
console.log(t1 ? '  PASS  SCOPES 에 수익 읽기 범위가 있다(분석 범위 유지·중복 없음)' : `  FAIL  SCOPES 에 ${need} 가 없거나 분석 범위 빠짐/중복`); if (!t1) fails++;
// 재인증 화면이 실제로 그 범위를 요청하는지 — 동의 URL 을 만들어 본다(네트워크 안 씀, 값은 찍지 않는다).
if (credentialsPresent()) {
  const u = new URL(authUrl());
  const t2 = (u.searchParams.get('scope') ?? '').split(' ').includes(need);
  console.log(t2 ? '  PASS  동의 URL 이 수익 읽기 범위를 요청한다' : '  FAIL  동의 URL 에 수익 읽기 범위가 없다'); if (!t2) fails++;
} else console.log('  SKIP  OAuth 클라이언트 파일 없음 — 동의 URL 검사 생략');
console.log(fails ? `\n❌ ${fails}건 실패` : '\n✅ 전부 통과');
process.exitCode = fails ? 1 : 0;
