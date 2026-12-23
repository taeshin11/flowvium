#!/usr/bin/env node
/**
 * net-connect.test.mjs — 보고서가 사이트 데이터를 0.5초 만에 못 받는 문제(12/23 저녁 두 번: 16가지·21가지가 null 527~541ms).
 *   Node 는 주소마다 250ms 안에 연결이 안 되면 다음 주소로 넘어간다. 사이트 주소는 IPv4 2개 + 이 맥에서 길이 없는 IPv6 2개라,
 *   IPv4 둘이 250ms 씩 넘기면 마지막 IPv6 가 바로 실패해 500ms 에 전부 포기한다.
 *   [1] 대답 없는 주소 2개에 연결할 때 보고서 설정은 2초 안에 포기하지 않는다
 *   [2] 실패한 이유를 기록할 수 있다   [3] 데이터가 절반 넘게 비면 보고서를 만들지 않는다
 *   운영 사이트는 부르지 않는다(192.0.2.x 는 문서용 주소라 아무도 대답하지 않는다).
 */
import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
const HERE = dirname(fileURLToPath(import.meta.url));
let fail = 0; const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };
const src = readFileSync(resolve(HERE, '../generate-report-local.mjs'), 'utf8');

// 보고서가 실제로 불러오는 연결 설정만 옮겨 자식에서 돌린다
const imp = src.match(/^import .*net-connect\.mjs';$/m)?.[0]?.replace('./lib/', `${HERE}/`) ?? '';
const child = `${imp}
import net from 'net';
const t = Date.now(); const done = (w) => { console.log(w, Date.now() - t); process.exit(0); };
const s = net.connect({ host: 'two.test', port: 443, autoSelectFamily: true, lookup: (h, o, cb) => cb(null, [{ address: '192.0.2.1', family: 4 }, { address: '2001:db8::1', family: 6 }, { address: '192.0.2.2', family: 4 }, { address: '2001:db8::2', family: 6 }]) });
s.on('error', (e) => done('gave-up:' + e.code + ' ' + (e.errors ?? []).map((x) => x.code).join(','))); setTimeout(() => done('still-trying'), 2000);`;
const r = spawnSync(process.execPath, ['--input-type=module', '-e', child], { encoding: 'utf8', timeout: 15000 });
check(/^still-trying/.test(r.stdout), `[1] 느린 연결을 2초는 기다린다 (${(r.stdout || r.stderr).trim().slice(0, 120)})`);

// 보고서 래퍼가 띄우는 다른 프로그램(사전점검·적재·발간 화면 확인)도 같은 시간을 기다린다 — 21:30 화면 확인이 'fetch failed' 로 헛경보
const sh = readFileSync(resolve(HERE, '../run-report.sh'), 'utf8').match(/^export NODE_OPTIONS=.*$/m)?.[0] ?? '';
const w = spawnSync('/bin/bash', ['-c', `set -u; unset NODE_OPTIONS; ${sh || ':'}; "$0" -p "require('net').getDefaultAutoSelectFamilyAttemptTimeout()"`, process.execPath], { encoding: 'utf8', timeout: 15000 });
const m = await import('./net-connect.mjs').catch(() => ({}));
check(Number(w.stdout) === m.CONNECT_ATTEMPT_MS, `[1b] 보고서 래퍼가 띄우는 프로그램도 같은 시간 (${(w.stdout || w.stderr).trim().slice(0, 80)}ms)`);
check(m.fetchWhy?.({ name: 'TypeError', message: 'fetch failed', cause: { code: 'ETIMEDOUT' } }) === 'ETIMEDOUT' && m.fetchWhy?.({ name: 'TimeoutError', message: 'x' }) === 'TimeoutError', '[2] 실패 이유를 짧게 적는다');
check(/fetchWhy\(/.test(src), '[2] 보고서가 그 이유를 기록한다');
const mk = (n, bad) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`a${i}`, i < bad ? null : {}]));
check(m.contextGap?.(mk(22, 21)).fatal === true && m.contextGap?.(mk(22, 16)).fatal === true, '[3] 12/23 저녁 두 회차(21·16가지 빔)는 멈춘다');
check(m.contextGap?.(mk(22, 2)).fatal === false && m.contextGap?.(mk(22, 0)).missing?.length === 0, '[3] 한두 가지가 비면 종전대로 만든다');
check(/contextGap\(/.test(src), '[3] 보고서가 그 판정을 쓴다');
console.log(fail ? `\n${fail} FAIL` : '\nall PASS'); process.exit(fail ? 1 : 0);
