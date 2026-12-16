#!/usr/bin/env node
/**
 * folded-issues.test.mjs — 낼 것을 못 만든 이슈를 회차를 넘어 기억한다(2026-12-16).
 *   실측: 같은 날 gpu 5번·한반도 4번·하락에 2번을 매 회차 처음부터 다시 시도해 접었다(agy 33회 낭비·16:34 회차 통째로 건너뜀).
 *   video-publish 의 SHORTS_EXCLUDE 는 한 회차(3번 시도) 안에서만 살아 있었다.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recentFolded, recordFolded, FOLD_TTL_H } from './folded-issues.mjs';

let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`[${n}] ok — ${name}`); };
const dir = mkdtempSync(join(tmpdir(), 'folded-'));
const f = join(dir, 'shorts-folded.json');
const H = 3600_000;
const now = Date.parse('2026-12-16T07:00:00Z');
try {
  t('파일이 없으면 빈 목록', () => assert.deepEqual(recentFolded(f, now), []));
  t('기록한 이슈는 다음 회차에 빠진다', () => {
    recordFolded(f, 'gpu', now);
    assert.deepEqual(recentFolded(f, now + 1 * H), ['gpu']);
  });
  t(`${FOLD_TTL_H}시간이 지나면 다시 시도할 수 있다(새 기사가 붙었을 수 있다)`, () => {
    assert.deepEqual(recentFolded(f, now + (FOLD_TTL_H + 0.1) * H), []);
  });
  t('여러 이슈·같은 이슈 다시 기록은 시각만 새로', () => {
    recordFolded(f, '한반도', now + 2 * H);
    recordFolded(f, 'gpu', now + 3 * H);
    assert.deepEqual(recentFolded(f, now + 3 * H).sort(), ['gpu', '한반도']);
    assert.deepEqual(recentFolded(f, now + (FOLD_TTL_H + 2.5) * H), ['gpu']);
  });
  t('빈 키워드는 기록하지 않는다', () => {
    recordFolded(f, '  ', now); recordFolded(f, null, now);
    assert.ok(!Object.keys(JSON.parse(readFileSync(f, 'utf8'))).some((k) => !k.trim()));
  });
  t('깨진 파일은 빈 목록으로 읽고, 기록하면 고쳐 쓴다', () => {
    writeFileSync(f, '{깨짐');
    assert.deepEqual(recentFolded(f, now), []);
    recordFolded(f, 'gpu', now);
    assert.deepEqual(recentFolded(f, now), ['gpu']);
  });
  t('오래된 항목은 기록할 때 지운다(파일이 자라지 않는다)', () => {
    recordFolded(f, 'old', now - 48 * H);
    recordFolded(f, 'new', now);
    assert.ok(!('old' in JSON.parse(readFileSync(f, 'utf8'))));
  });
  t('video-publish 가 회차 시작에 불러오고 접힐 때 기록한다', () => {
    const src = readFileSync(new URL('../video-publish.mjs', import.meta.url), 'utf8');
    assert.match(src, /recentFolded\(/);
    assert.match(src, /recordFolded\(/);
  });
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log(`\n✅ ${n}개 통과`);
