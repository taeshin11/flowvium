#!/usr/bin/env node
/**
 * gemini_fetch.mjs — 문장마다 Gemini TTS 를 불러 <out-prefix><i>.wav 로 저장한다. tts-korean.synthesizeKoreanGemini 가 자식으로 부른다
 *   (그쪽은 동기 함수다). 키는 환경변수 GEMINI_API_KEY 로만 받는다 — 명령줄에 두면 ps 에 보인다.
 *   한 문장이라도 소리를 못 받으면 종료코드 1 + 이유 한 줄 — 부르는 쪽이 회차 전체를 다른 엔진으로 돌린다.
 *   node scripts/tts/gemini_fetch.mjs <texts.json> <out-prefix>
 */
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { geminiTtsBody, parseGeminiAudio, geminiError, takeSlot, GEMINI_TTS_MODEL, GEMINI_TTS_VOICE } from '../lib/gemini-tts.mjs';
import { isQuotaError, alertLine, appendAlert, stopFlagState, sharedDir } from '../lib/tts-guard.mjs';
import { resolve, dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { noteCall } from '../lib/tts-budget.mjs';
// 분당 한도(10/23 실측 10회, 프로젝트·모델당)를 쇼츠·롱폼·광고가 같이 쓴다 — 호출 기록을 파일 하나로 같이 센다.
const CALLS = process.env.TTS_GUARD_CALLS || resolve(dirname(fileURLToPath(import.meta.url)), '../../logs/gemini-tts-calls.json');

const [textsFile, outPrefix] = process.argv.slice(2);
const key = process.env.GEMINI_API_KEY;
if (!key) { console.error('GEMINI_API_KEY 없음'); process.exit(1); }
const texts = JSON.parse(readFileSync(textsFile, 'utf8'));
// 12/19 감독 메모(lib/gemini-tts GEMINI_DIRECTOR_NOTES). GEMINI_TTS_NOTES=0 이면 대본 글만 — 되듣기에서 떨어진 문장을 다시 부를 때.
const NOTES = process.env.GEMINI_TTS_NOTES !== '0';
const url = `${process.env.GEMINI_TTS_BASE || 'https://generativelanguage.googleapis.com'}/v1beta/models/${GEMINI_TTS_MODEL}:generateContent`;
// 12/22 한도 경보·멈춤 깃발(lib/tts-guard). 깃발이 있으면 Gemini 를 안 부르고 실패 — 부르는 쪽이 회차 전체를 melo 로 읽는다.
const SHARED = sharedDir();
// 드라이브가 꺼져 있으면 공유 깃발이 안 닿으므로 이 맥 안의 깃발(logs/TTS_STOP.flag)도 본다. 공유 폴더가 아예 안 보이면(unknown)
//   멈춤 지시를 확인할 수 없으니 부르지 않는다(12/22 desktop1 제안). 드라이브 앱이 꺼진 동안 보이는 폴더는 마지막 동기 상태라
//   그 뒤에 생긴 깃발은 못 볼 수 있다 — 그럴 땐 이 맥 깃발로 멈춘다.
const LOCAL_STOP = process.env.TTS_LOCAL_STOP || resolve(dirname(fileURLToPath(import.meta.url)), '../../logs/TTS_STOP.flag');
function guardBeforeCall() {
  if (existsSync(LOCAL_STOP)) throw new Error('이 맥 TTS_STOP.flag 있음 — Gemini 건너뜀');
  const st = stopFlagState(SHARED);
  if (st === 'present') throw new Error('공유 TTS_STOP.flag 있음 — Gemini 건너뜀');
  if (st === 'unknown') throw new Error('공유 폴더가 안 보여 TTS_STOP 깃발을 확인 못 함 — Gemini 건너뜀');
}
/** 한도 오류: 경보 한 줄 남기고 이 회차를 바로 끝낸다(다른 문장도 더 부르지 않는다, 기다렸다 다시 부르지 않는다). */
function stopOnQuota(status, j) {
  const e = geminiError(j);
  const code = [status, e?.quotaId].filter(Boolean).join('/');
  const okShared = appendAlert(alertLine({ script: 'gemini_fetch.mjs', code }), SHARED);
  console.error(`  [gemini-tts] 한도 오류 ${code} — 경보 남김(${okShared ? '드라이브' : '이 맥 logs/tts_alerts.txt'}) · 이 회차 Gemini 멈춤`);
  process.exit(1);
}

async function one(text) {
  // 5xx 는 한 번만 다시 부른다(서버 쪽 일시 오류). 4xx 는 다시 부르지 않는다.
  // 429·한도 오류는 다시 부르지 않는다(12/22 mini2 요청) — 경보 남기고 바로 끝(부르는 쪽이 회차 전체를 melo 로).
  for (let t = 0; ; t++) {
    guardBeforeCall();
    await takeSlot(CALLS, { log: (m) => console.error(`  [gemini-tts] ${m}`) });
    noteCall(join(dirname(CALLS), 'tts-calls.log'));   // 하루 한도 셈(lib/tts-budget) — 호출 기록과 같은 폴더(시험은 시험 폴더)
    const r = await fetch(url, { method: 'POST', headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify(geminiTtsBody(text, GEMINI_TTS_VOICE, { notes: NOTES })), signal: AbortSignal.timeout(120_000) });
    const body = await r.text();
    if (r.status >= 500 && t === 0) { console.error(`  [gemini-tts] HTTP ${r.status} — 한 번 더`); continue; }
    let j; try { j = JSON.parse(body); } catch { throw new Error(`HTTP ${r.status} JSON 아님: ${body.slice(0, 60)}`); }
    if (!r.ok && isQuotaError(r.status, j)) stopOnQuota(r.status, j);
    if (!r.ok && !j.error) j.error = { code: r.status, message: body.slice(0, 120) };
    return { wav: parseGeminiAudio(j), tokens: j.usageMetadata?.candidatesTokenCount ?? null };
  }
}

const out = new Array(texts.length);
let next = 0;
async function worker() {
  while (next < texts.length) {
    const i = next++;
    const { wav, tokens } = await one(texts[i]);
    const path = `${outPrefix}${i}.wav`;
    writeFileSync(path, wav);
    out[i] = { path, tokens };
  }
}
try {
  await Promise.all([worker(), worker(), worker()]);
  process.stdout.write(JSON.stringify({ model: GEMINI_TTS_MODEL, voice: GEMINI_TTS_VOICE, out }));
} catch (e) {
  console.error(String(e?.message ?? e).slice(0, 200));
  process.exit(1);
}
