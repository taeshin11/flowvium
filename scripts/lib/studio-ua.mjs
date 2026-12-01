// Studio 는 'HeadlessChrome' UA 에 '지원되지 않는 브라우저' 페이지를 낸다. 헤드리스 Studio 스크립트는 이 UA 를 쓴다.
export const STUDIO_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

// 2026-12-01: 네이버는 로그인을 보이는 크롬(설치된 버전)으로 하고 게시는 헤드리스로 한다. 게시 쪽 UA 가
//   'HeadlessChrome/…' 이면 다른 브라우저로 보일 수 있다(11/30 첫 발행 뒤 세션이 끊긴 원인 후보 ①).
//   설치된 크롬의 주 버전으로 일반 크롬 UA 를 만든다. 버전을 못 읽으면 STUDIO_UA 로 물러난다.
import { execFileSync } from 'child_process';
const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export function chromeUA(bin = CHROME_BIN) {
  let major = null;
  try { major = /(\d+)\./.exec(execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 10000 }))?.[1] ?? null; } catch { /* 아래로 물러남 */ }
  return major ? STUDIO_UA.replace(/Chrome\/\d+\.0\.0\.0/, `Chrome/${major}.0.0.0`) : STUDIO_UA;
}
