#!/usr/bin/env node
/** tts-budget.test.mjs — 12/25 mini2: 뉴스·시장 요약이 목소리 한도를 먼저 쓰고, 예비 편은 남는 만큼만. 한도는 17:00 KST(태평양 자정)에 풀린다. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path'; import { tmpdir } from 'node:os';
import { noteCall, usedToday, spareAllowed } from './tts-budget.mjs';
const d = mkdtempSync(join(tmpdir(), 'ttsb-')), f = join(d, 'c.log'), K = (s) => Date.parse(`${s}+09:00`);
try {
  assert.equal(usedToday(f), 0);
  noteCall(f, K('2026-12-25T16:50:00')); noteCall(f, K('2026-12-25T17:05:00')); noteCall(f, K('2026-12-26T09:00:00'));
  assert.equal(usedToday(f, K('2026-12-25T16:59:00')), 1); assert.equal(usedToday(f, K('2026-12-26T10:00:00')), 2, '17시 전 것은 세지 않는다');
  assert.equal(spareAllowed({ used: 0, now: K('2026-12-25T17:02:00') }), true, '막 풀린 때');
  assert.equal(spareAllowed({ used: 40, now: K('2026-12-25T18:00:00') }), false, '초저녁에 많이 썼으면 뉴스 몫을 남긴다');
  assert.equal(spareAllowed({ used: 80, now: K('2026-12-26T14:00:00') }), true, '끝날 무렵 남으면 쓴다');
  assert.equal(spareAllowed({ used: 98, now: K('2026-12-26T16:30:00') }), false);
  assert.match(readFileSync(new URL('../tts/gemini_fetch.mjs', import.meta.url), 'utf8'), /noteCall\(join\(dirname\(CALLS\), 'tts-calls\.log'\)\)/);
  assert.match(readFileSync(new URL('../video/make-evergreen-short.mjs', import.meta.url), 'utf8'), /spareAllowed\(/);
} finally { rmSync(d, { recursive: true, force: true }); }
console.log('✅ tts-budget 통과');
