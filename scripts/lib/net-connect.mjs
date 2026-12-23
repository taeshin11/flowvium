/**
 * net-connect.mjs — 바깥 연결 기다리는 시간과, 보고서 입력이 얼마나 비었는지. 까닭·시험은 net-connect.test.mjs.
 *   불러오기만 하면 이 프로세스 전체에 적용된다(undici fetch 포함). 요청 전체 상한은 부르는 쪽 AbortSignal 이 맡는다.
 */
import net from 'net';

/** 주소 하나에 연결을 기다리는 시간. Node 기본 250ms 는 회선이 잠깐 느려지면 모든 주소를 포기한다. */
export const CONNECT_ATTEMPT_MS = 3000;
net.setDefaultAutoSelectFamilyAttemptTimeout(CONNECT_ATTEMPT_MS);

/** 가져오기 실패의 까닭 한 단어(주소·키는 싣지 않는다). */
export const fetchWhy = (e) => String(e?.cause?.code ?? e?.code ?? e?.name ?? 'unknown');

/** 이름별 결과에서 빈 것. 절반 넘게 비면 fatal — 근거 없는 보고서를 내지 않는다(livePrices 50% 관문과 같은 뜻). */
export function contextGap(byName) {
  const names = Object.keys(byName), missing = names.filter((n) => byName[n] == null);
  return { missing, total: names.length, fatal: missing.length > names.length / 2 };
}
