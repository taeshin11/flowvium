// 예비를 셀 때 못 쓰는 편은 뺀다 — 12/25 에 6편을 "예비 137시간"이라 보고했다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { usableSpares } from './shorts-spare.mjs';
const list = [{ dir: 'a', meta: { music: 'ok.mp3' } }, { dir: 'b', meta: { music: 'old.mp3' } }, { dir: 'c', meta: {} }, { dir: 'd.part', meta: { music: 'ok.mp3' } }];
assert.deepEqual(usableSpares(list, (m) => m.music === 'ok.mp3').map((x) => x.dir), ['a']);
// 세는 곳마다 이 함수를 쓴다
for (const f of ['report-first-line.mjs', 'check-stall.mjs', 'video/make-evergreen-short.mjs'])
  assert.match(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'), /usableSpares\(listSpares\(/, f);
console.log('✅ usable-spares');
