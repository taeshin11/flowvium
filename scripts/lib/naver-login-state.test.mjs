#!/usr/bin/env node
/**
 * naver-login-state.test.mjs — 네이버 로그인 쿠키가 '창을 닫아도 남는' 것인지 가린다(12/22).
 *   12/22 10:53 사장님 로그인 → naver-login 이 '로그인 확인' 하고 창을 닫음 → 10:54 게시는 '로그인이 풀렸다'.
 *   프로필 쿠키 파일에 NID_AUT·NID_SES 가 없었다(NID_JST·nid_slevel 만 남음) — '로그인 상태 유지' 를 안 켜면 브라우저 세션 쿠키라 창과 함께 사라진다.
 *   그래서 NID_AUT 가 있어도 expires=-1(세션 쿠키)이면 성공으로 치지 않는다.
 */
import { loginState } from './naver-login-state.mjs';
let fail = 0;
const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };
const future = Date.now() / 1000 + 86400 * 30;
check(loginState([]) === 'none', '[1] 쿠키 없음 → none');
check(loginState([{ name: 'NID_JST', expires: future }]) === 'none', '[2] NID_AUT 없음 → none');
check(loginState([{ name: 'NID_AUT', expires: -1 }, { name: 'NID_SES', expires: -1 }]) === 'session', '[3] NID_AUT 세션 쿠키(창 닫으면 사라짐) → session');
check(loginState([{ name: 'NID_AUT', expires: future }, { name: 'NID_SES', expires: future }]) === 'persistent', '[4] 만료일 있는 NID_AUT → persistent');
check(loginState([{ name: 'NID_AUT', expires: Date.now() / 1000 - 10 }]) === 'none', '[5] 이미 지난 쿠키 → none');
console.log(fail ? `\n${fail} FAIL` : '\nall PASS'); process.exit(fail ? 1 : 0);
