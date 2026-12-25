#!/usr/bin/env node
/** heal-pick.test.mjs — 12/24 끝 카드 잡이 하루 58번 실패하며 20분마다 되풀이됐다. 그때마다 목소리 한도를 쓰고, 가장 오래 밀린 잡이라 다른 밀린 잡의 차례도 막았다. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pickHeal, noteRun } from './heal-pick.mjs';
const M = 60_000, f = new Map(), stale = [{ label: 'dart', lateMin: 60 }, { label: 'card', lateMin: 900 }];
assert.equal(pickHeal(stale, f, 0), 'card', '가장 오래 밀린 것부터');
noteRun(f, 'card', false, 0);
assert.equal(pickHeal(stale, f, 10 * M), 'dart', '방금 실패한 것은 쉬고 다음 잡');
assert.equal(pickHeal(stale, f, 20 * M), 'card');
let runs = 0; const g = new Map();
for (let t = 0; t < 24 * 60 * M; t += 20 * M) if (pickHeal([stale[1]], g, t) === 'card') { runs++; noteRun(g, 'card', false, t); }
assert.ok(runs <= 9, `하루 종일 실패해도 ${runs}번`);
noteRun(g, 'card', true); assert.equal(pickHeal([stale[1]], g, 0), 'card', '한 번 되면 처음으로');
assert.equal(pickHeal([], f), null);
const c = readFileSync(new URL('../cron-runner.mjs', import.meta.url), 'utf8');
assert.match(c, /pickHeal\(staleLabels, healFails\)/); assert.match(c, /noteRun\(healFails, label, false\)/); assert.match(c, /noteRun\(healFails, label, true\)/);
console.log(`✅ heal-pick 통과(하루 종일 실패 ${runs}번)`);
