/**
 * naver-login-state.mjs — 네이버 로그인 쿠키 상태. 근거는 naver-login-state.test.mjs 머리말(12/22).
 *   'persistent' 창을 닫아도 남는 로그인(만료일 있는 NID_AUT) · 'session' 창을 닫으면 풀리는 로그인 · 'none' 로그인 아님.
 */
export function loginState(cookies, nowSec = Date.now() / 1000) {
  const aut = (cookies ?? []).filter((c) => c?.name === 'NID_AUT');
  if (aut.some((c) => Number(c.expires) > nowSec)) return 'persistent';
  if (aut.some((c) => Number(c.expires) === -1)) return 'session';
  return 'none';
}
