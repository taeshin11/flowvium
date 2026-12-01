// 11/30 09:37 네이버 로그인(보이는 크롬 158) → 09:43 헤드리스 게시에서 세션이 끊겼다.
//   후보 ①: 게시 쪽 UA 가 'HeadlessChrome/…' 라 로그인 때와 다른 브라우저로 보인다. 게시도 로그인 때 크롬과 같은 UA 를 쓴다.
import { readFileSync } from 'fs';
import { execFileSync } from 'child_process';
import assert from 'assert';
let fail = 0;
const t = (n, f) => { try { f(); console.log('ok ', n); } catch (e) { fail++; console.log('FAIL', n, '—', e.message); } };
const src = readFileSync('scripts/naver-blog-post.mjs', 'utf8');
t('[1] 게시 컨텍스트가 chromeUA() 를 쓴다', () => assert.ok(/launchPersistentContext\(PROFILE, \{[^\n]*userAgent:\s*chromeUA\(\)/.test(src), 'naver-blog-post 의 launchPersistentContext 에 userAgent: chromeUA() 가 없다'));
const { chromeUA } = await import('./studio-ua.mjs').catch(() => ({}));
t('[2] chromeUA 가 있다', () => assert.equal(typeof chromeUA, 'function'));
if (typeof chromeUA === 'function') {
  const ua = chromeUA();
  t('[3] Headless 가 없다', () => assert.ok(!/Headless/i.test(ua), ua));
  let installed = null;
  try { installed = /(\d+)\./.exec(execFileSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--version'], { encoding: 'utf8', timeout: 10000 }))?.[1]; } catch {}
  t('[4] 설치된 크롬과 주 버전이 같다', () => { if (!installed) return; assert.ok(ua.includes(`Chrome/${installed}.0.0.0`), `${ua} vs ${installed}`); });
  t('[5] 크롬 경로가 없으면 STUDIO_UA 로 물러난다', () => assert.ok(/Chrome\/\d+/.test(chromeUA('/nonexistent/chrome'))));
}
process.exit(fail ? 1 : 0);
