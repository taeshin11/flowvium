#!/usr/bin/env node
/**
 * queued-short.test.mjs — 골라 둔 한 편이 정규 칸 **하나를 대신** 나간다(편수는 그대로). 2026-12-23.
 *   파일 logs/queued-short.json {dir, from, until}. 그 시간 안의 첫 쇼츠 회차가 가져가고 파일은 바로 치운다 — 두 번 나가지 않는다.
 *   시간이 지났거나 편이 없으면 정규 회차 그대로.
 */
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { takeQueued } from './queued-short.mjs';
let fail = 0; const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };
const R = mkdtempSync(join(tmpdir(), 'queued-')); const Q = join(R, 'q.json'), dir = join(R, 'v'); const now = Date.parse('2026-12-23T08:20:00Z');
const put = (o) => writeFileSync(Q, JSON.stringify({ dir, from: '2026-12-23T08:10:00Z', until: '2026-12-23T09:00:00Z', ...o }));
try {
  check(takeQueued(Q, { now }) === null, '[1] 없으면 정규 회차');
  put(); check(takeQueued(Q, { now }) === null && !existsSync(Q), '[2] 편이 없으면 정규 회차, 예약은 치운다');
  mkdirSync(join(dir, 'a'), { recursive: true }); writeFileSync(join(dir, 'a', 'shorts-ko.mp4'), 'x'); writeFileSync(join(dir, 'a', 'shorts-ko-meta.json'), '{"keyword":"k"}');
  put(); check(takeQueued(Q, { now: now - 3600e3 }) === null && existsSync(Q), '[3] 아직 이르면 두고 정규 회차');
  check(takeQueued(Q, { now }) === dir && !existsSync(Q), '[4] 시간 안이면 그 편, 예약은 치운다'); check(takeQueued(Q, { now }) === null, '[4] 두 번 안 나간다');
  put(); check(takeQueued(Q, { now: now + 3600e3 }) === null && !existsSync(Q), '[5] 시간이 지났으면 안 쓴다(묵은 숫자)');
  writeFileSync(Q, '{깨짐'); check(takeQueued(Q, { now }) === null, '[6] 깨진 예약은 무시');
} finally { rmSync(R, { recursive: true, force: true }); }
check(/takeQueued\(/.test(readFileSync(new URL('../video-publish.mjs', import.meta.url), 'utf8')), '[7] 발행이 예약을 본다');
console.log(fail ? `\n${fail} FAIL` : '\nall PASS'); process.exit(fail ? 1 : 0);
