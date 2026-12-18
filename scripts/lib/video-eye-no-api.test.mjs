#!/usr/bin/env node
/**
 * video-eye-no-api.test.mjs — 눈검증은 Gemini API 키로 TTS 아닌 모델을 부르지 않는다. 2026-12-07 신설.
 * 사장님 지시("이런일 없게 조치해"): API 키로 TTS 아닌 모델을 쓰다 과금이 나고 TTS 가 5일 멈췄다.
 *   API 프로젝트의 TTS 아닌 모델은 한도 0 으로 막힌다. agy 가 못 보면 API 로 내려가지 말고 '검사 못 함'으로 남긴다.
 * agy 를 건너뛰게(EYE_BACKEND=api) 하고 가짜 키를 넣어, fetch 가 한 번도 불리지 않는지 본다.
 */
import { writeFileSync, mkdtempSync, rmSync } from 'fs';
import { join } from 'path'; import { tmpdir } from 'os';
process.env.EYE_BACKEND = 'api';
process.env.EYE_CLAUDE = '0';   // 12/18 Claude 대체가 생겼다 — 이 시험은 'API 를 안 부른다'만 본다(Claude 대체는 video-eye-claude.test)
process.env.GEMINI_API_KEY = 'AIzaFAKEKEYFORTEST0000000000000000000000';   // import 전에 — 모듈 로드 때 읽어도 잡히게
const calls = [];
globalThis.fetch = async (url) => { calls.push(String(url).replace(/key=[^&]*/, 'key=***')); return new Response('{}', { status: 200 }); };
const { inspectFrames } = await import('./video-eye.mjs');
const dir = mkdtempSync(join(tmpdir(), 'eye-'));
let fails = 0;
try {
  const f = join(dir, 'a.jpg'); writeFileSync(f, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const r = await inspectFrames([{ at: 0, file: f }], { timeoutMs: 2000 });
  const t1 = calls.length === 0;
  console.log(t1 ? '  PASS  Gemini API 를 부르지 않는다' : `  FAIL  API 호출 ${calls.length}번: ${calls[0]}`); if (!t1) fails++;
  const t2 = r.checked === false;
  console.log(t2 ? '  PASS  agy 가 못 보면 checked=false(검사 못 함)' : `  FAIL  checked=${r.checked} model=${r.model}`); if (!t2) fails++;
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log(fails ? `\n❌ ${fails}건 실패` : '\n✅ 전부 통과');
process.exit(fails ? 1 : 0);
