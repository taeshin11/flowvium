#!/usr/bin/env node
/**
 * tts-guard.test.mjs — Gemini TTS 한도 경보·멈춤 깃발(12/22 mini2 요청, 사장님 위임).
 *   1) 429·RESOURCE_EXHAUSTED·quota 오류면 드라이브 _shared/tts_alerts.txt 에 한 줄 남기고 그 회차 Gemini 를 바로 멈춘다(다시 부르지 않음).
 *   2) 부르기 전마다 _shared/TTS_STOP.flag 가 있으면 Gemini 를 건너뛴다(부르는 쪽 tts-korean 이 회차 전체를 melo 로 읽는다).
 *   3) 키 값은 어디에도 남기지 않는다.
 * 운영 드라이브는 건드리지 않는다 — TTS_SHARED_DIR 을 임시 폴더로, 주소는 GEMINI_TTS_BASE 로 이 시험의 가짜 서버로 돌린다.
 */
import assert from 'node:assert/strict';
import { createServer } from 'http';
import { spawn } from 'child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { isQuotaError, alertLine, stopFlagState } from './tts-guard.mjs';

let fail = 0;
const ok = (m) => console.log(`  PASS  ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); fail++; };
const check = (c, m) => (c ? ok(m) : bad(m));
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FETCH = join(ROOT, 'scripts/tts/gemini_fetch.mjs');
const KEY = 'TESTKEY-zz-9f8e7d6c5b4a';

// 가짜 서버: mode 에 따라 429 / 정상 소리
let mode = '429'; let hits = 0;
const server = createServer((req, res) => {
  hits++;
  req.resume(); req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    if (mode === '429') {
      res.statusCode = 429;
      res.end(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota',
        details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel', quotaValue: '10' }] },
          { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '3s' }] } }));
    } else {
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;rate=24000', data: Buffer.alloc(4800).toString('base64') } }] } }] }));
    }
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

function run(shared, work, extra = {}) {
  const tf = join(work, 'texts.json'); writeFileSync(tf, JSON.stringify(['첫 문장이다.', '둘째 문장이다.']));
  return new Promise((r) => {
    const p = spawn(process.execPath, [FETCH, tf, join(work, 'o')], { env: { ...process.env, GEMINI_API_KEY: KEY, GEMINI_TTS_BASE: base, TTS_SHARED_DIR: shared,
      TTS_GUARD_CALLS: join(work, 'calls.json'), TTS_GUARD_SESSION: 'mini1-test', TTS_LOCAL_STOP: join(work, 'TTS_STOP.flag'), ...extra } });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => r({ code, out, err }));
  });
}
const REAL_DAY = new URL('../../logs/tts-calls.log', import.meta.url); const dayBefore = existsSync(REAL_DAY) ? readFileSync(REAL_DAY, 'utf8') : '';
const mk = () => { const w = mkdtempSync(join(tmpdir(), 'ttsguard-')); const s = join(w, '_shared'); mkdirSync(s); return { w, s }; };

// [1] 429 → 경보 한 줄 + 종료코드 1 + 서버를 한 번만 불렀다(기다렸다 다시 부르지 않음)
{
  mode = '429'; hits = 0; const { w, s } = mk();
  const r = await run(s, w);
  const alerts = existsSync(join(s, 'tts_alerts.txt')) ? readFileSync(join(s, 'tts_alerts.txt'), 'utf8') : '';
  check(r.code === 1, `[1] 429 면 종료코드 1 (받은 ${r.code})`);
  check(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} TTS-429 mini1-test gemini_fetch\.mjs flowvium-tts \S+\n$/.test(alerts), `[1] 경보 한 줄 형식 — ${JSON.stringify(alerts)}`);
  check(hits <= 2, `[1] 다시 부르지 않음 — 서버 호출 ${hits}번(동시 2문장이라 최대 2)`);
  check(!alerts.includes(KEY) && !r.err.includes(KEY) && !alerts.includes(KEY.slice(-8)), '[1] 경보·오류 출력에 키 없음');
  check(!readFileSync(join(s, 'tts_alerts.txt')).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), '[1] BOM 없음');
  rmSync(w, { recursive: true, force: true });
}
// [2] 멈춤 깃발 → 서버를 아예 안 부르고 종료코드 1
{
  mode = 'ok'; hits = 0; const { w, s } = mk();
  writeFileSync(join(s, 'TTS_STOP.flag'), '');
  const r = await run(s, w);
  check(r.code === 1 && hits === 0, `[2] 깃발 있으면 안 부름 — 종료 ${r.code}, 호출 ${hits}`);
  check(/TTS_STOP/.test(r.err), '[2] 왜 건너뛰었는지 한 줄');
  rmSync(w, { recursive: true, force: true });
}
// [3] 정상 → 종료 0, 경보 파일 없음
{
  mode = 'ok'; hits = 0; const { w, s } = mk();
  const r = await run(s, w);
  check(r.code === 0 && hits === 2, `[3] 정상 2문장 — 종료 ${r.code}, 호출 ${hits}`);
  check(!existsSync(join(s, 'tts_alerts.txt')), '[3] 정상이면 경보 없음');
  rmSync(w, { recursive: true, force: true });
}
// [4] 오류 분류
check(isQuotaError(429, {}) && isQuotaError(400, { error: { status: 'RESOURCE_EXHAUSTED' } }) && isQuotaError(403, { error: { message: 'Quota exceeded for project' } }), '[4] 429·RESOURCE_EXHAUSTED·quota 는 한도 오류');
check(!isQuotaError(500, { error: { message: 'internal' } }) && !isQuotaError(400, { error: { message: 'bad request' } }), '[4] 그 밖은 아님');
// [5] 경보 줄 모양
check(alertLine({ now: new Date(2026, 11, 22, 9, 5), session: 'mini1', script: 'gemini_fetch.mjs', project: 'flowvium-tts', code: '429/PerDay' }) === '2026-12-22 09:05 TTS-429 mini1 gemini_fetch.mjs flowvium-tts 429/PerDay', '[5] 경보 줄');
// [6] 깃발 상태: 폴더 없으면 unknown(있다/없다로 단정하지 않음)
check(stopFlagState('/nonexistent-dir-xyz/_shared') === 'unknown', '[6] 공유 폴더가 안 보이면 unknown');

// [7] 이 맥 안의 멈춤 깃발(드라이브가 꺼져 있어도 멈출 수 있게) → 안 부름
{
  mode = 'ok'; hits = 0; const { w, s } = mk();
  writeFileSync(join(w, 'TTS_STOP.flag'), '');
  const r = await run(s, w);
  check(r.code === 1 && hits === 0 && /TTS_STOP/.test(r.err), `[7] 이 맥 깃발 있으면 안 부름 — 종료 ${r.code}, 호출 ${hits}`);
  rmSync(w, { recursive: true, force: true });
}
// [8] 공유 폴더가 안 보이면(unknown) 멈춤 깃발을 못 보니 Gemini 를 안 부른다 — 회차는 melo
{
  mode = 'ok'; hits = 0; const { w } = mk();
  const r = await run(join(w, 'no-such-shared'), w);
  check(r.code === 1 && hits === 0, `[8] 공유 폴더 안 보이면 안 부름 — 종료 ${r.code}, 호출 ${hits}`);
  rmSync(w, { recursive: true, force: true });
}
server.close();
// 12/25 시험이 부른 가짜 호출 4건이 진짜 하루 한도 기록에 섞였다
assert.equal(existsSync(REAL_DAY) ? readFileSync(REAL_DAY, 'utf8') : '', dayBefore, '시험이 진짜 한도 기록을 건드렸다');
console.log(fail ? `\n${fail} FAIL` : '\nall PASS');
process.exit(fail ? 1 : 0);
