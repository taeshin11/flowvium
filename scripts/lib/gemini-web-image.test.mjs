#!/usr/bin/env node
/**
 * gemini-web-image.test — Gemini 웹 Nano Banana 3 그림(12/20 사장님 "사진만들때는 다 나노바나나3로 해").
 * Mac mini2 조건을 시험으로 지킨다: 'Nano Banana 3' 글자 없으면 멈춤 · 로그인 아니면 멈춤 · 하루 30장 · 장 사이 40초 · 받기 시간 제한.
 * 브라우저는 가짜 페이지(_open)로 — 실제 크롬은 건드리지 않는다.
 */
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';
import ffmpegPath from 'ffmpeg-static';
import { generateImage, budget, labelOk, LIMITS } from './gemini-web-image.mjs';

let fail = 0;
const ok = (m) => console.log(`  PASS  ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); fail++; };
const work = mkdtempSync(join(tmpdir(), 'gwi-test-'));

function webp(w, h, color = '0x3366aa', noise = true) {
  const f = join(work, `src-${w}x${h}-${color}-${noise}.webp`);   // Gemini 웹은 webp 를 준다 — 검정 webp 는 그대로 재면 16(제한 범위)이라 빈 그림을 못 잡았다
  spawnSync(ffmpegPath, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=${w}x${h}`, ...(noise ? ['-vf', 'noise=alls=30:allf=t'] : []), '-frames:v', '1', f]);
  return readFileSync(f);
}

/** 가짜 Gemini 페이지. */
function fakePage({ text = '이미지를 설명하세요 Nano Banana 3로 이미지를 만드세요 Ultra', loggedIn = true, img = webp(1344, 756), url = 'https://gemini.google.com/image' } = {}) {
  const seen = { typed: null, submitted: 0, closed: 0 };
  const open = async () => ({
    text: async () => text,
    url: async () => url,
    loggedIn: async () => loggedIn,
    typePrompt: async (t) => { seen.typed = t; return true; },
    submit: async () => { seen.submitted++; },
    waitImage: async () => (img ? { bytes: img, type: 'image/webp' } : null),
    close: async () => { seen.closed++; },
  });
  return { open, seen };
}

const T0 = Date.parse('2026-12-20T09:00:00Z');   // KST 18:00
const ledger = (n) => join(work, `ledger-${n}.json`);

// [1] 정상: 글자 확인 → 입력 → 받은 그림을 jpg 로 · 장부에 1장
{
  const f = fakePage(); const out = join(work, 'o1.jpg');
  const r = await generateImage({ prompt: 'calm desk', out, aspect: '16:9', _open: f.open, _now: () => T0, _sleep: async () => {}, ledgerFile: ledger(1) });
  const L = JSON.parse(readFileSync(ledger(1), 'utf8'));
  (r.ok && existsSync(out) && r.width === 1344 && r.height === 756 && f.seen.submitted === 1 && f.seen.closed === 1 && L.count === 1 && /16:9/.test(f.seen.typed) && /calm desk/.test(f.seen.typed))
    ? ok('[1] Nano Banana 3 글자 확인 뒤 생성 · jpg 저장 · 창 닫음 · 장부 1장') : bad(`[1] ${JSON.stringify(r)} ${JSON.stringify(f.seen)}`);
}

// [2] 글자가 없으면 입력하지 않고 멈춘다(다른 모델로 대신 만들지 않는다)
{
  const f = fakePage({ text: '이미지를 설명하세요 Nano Banana 2로 이미지를 만드세요' });
  const r = await generateImage({ prompt: 'x', out: join(work, 'o2.jpg'), _open: f.open, _now: () => T0, _sleep: async () => {}, ledgerFile: ledger(2) });
  (!r.ok && r.stopped && f.seen.typed === null && f.seen.submitted === 0 && f.seen.closed === 1 && /Nano Banana 3/.test(r.reason))
    ? ok('[2] Nano Banana 3 글자 없음 → 입력 안 함 · 멈춤') : bad(`[2] ${JSON.stringify(r)} ${JSON.stringify(f.seen)}`);
}

// [3] 로그인 아니면 멈춤 — 비밀번호 입력 없이 사람할일
{
  const f = fakePage({ loggedIn: false });
  const r = await generateImage({ prompt: 'x', out: join(work, 'o3.jpg'), _open: f.open, _now: () => T0, _sleep: async () => {}, ledgerFile: ledger(3) });
  (!r.ok && r.stopped && f.seen.submitted === 0 && /로그인/.test(r.reason) && /사람/.test(r.reason))
    ? ok('[3] 로그아웃 → 멈춤 · 사람할일') : bad(`[3] ${JSON.stringify(r)}`);
}

// [4] 하루 30장이면 부르지 않고 할당량으로(다음 KST 자정까지)
{
  writeFileSync(ledger(4), JSON.stringify({ day: '2026-12-20', count: LIMITS.perDay, lastAt: T0 - 3600e3 }));
  let opened = false;
  const r = await generateImage({ prompt: 'x', out: join(work, 'o4.jpg'), _open: async () => { opened = true; }, _now: () => T0, _sleep: async () => {}, ledgerFile: ledger(4) });
  (!r.ok && r.quotaExhausted && !opened && r.resetAfterMs === 6 * 3600e3)
    ? ok('[4] 하루 30장 → 창 안 엶 · 할당량(KST 자정까지 6시간)') : bad(`[4] ${JSON.stringify(r)} opened=${opened}`);
}

// [5] 장 사이 40초 — 모자란 만큼 기다린다 · 날이 바뀌면 장수는 0부터
{
  const b1 = budget({ day: '2026-12-20', count: 3, lastAt: T0 - 10_000 }, T0);
  const b2 = budget({ day: '2026-12-19', count: 30, lastAt: T0 - 10_000 }, T0);
  (b1.ok && b1.waitMs === 30_000 && b2.ok && b2.count === 0 && b2.waitMs === 30_000)
    ? ok('[5] 40초 간격 대기 30초 · 날 바뀌면 0장') : bad(`[5] ${JSON.stringify([b1, b2])}`);
  let slept = 0;
  writeFileSync(ledger(5), JSON.stringify({ day: '2026-12-20', count: 1, lastAt: T0 - 15_000 }));
  await generateImage({ prompt: 'x', out: join(work, 'o5.jpg'), _open: fakePage().open, _now: () => T0, _sleep: async (ms) => { slept += ms; }, ledgerFile: ledger(5) });
  slept === 25_000 ? ok('[5b] 생성 전에 25초 쉼') : bad(`[5b] slept=${slept}`);
}

// [6] 그림이 안 오면(시간 초과) 실패 · 장부는 센다(눌렀으니 썼다)
{
  const f = fakePage({ img: null });
  const r = await generateImage({ prompt: 'x', out: join(work, 'o6.jpg'), _open: f.open, _now: () => T0, _sleep: async () => {}, ledgerFile: ledger(6) });
  const L = JSON.parse(readFileSync(ledger(6), 'utf8'));
  (!r.ok && !r.stopped && L.count === 1 && f.seen.closed === 1) ? ok('[6] 그림 안 옴 → 실패 · 장부 1장 · 창 닫음') : bad(`[6] ${JSON.stringify(r)} ${JSON.stringify(L)}`);
}

// [7] 비율이 틀리거나 빈 그림이면 실패(agy 와 같은 잣대)
{
  const r1 = await generateImage({ prompt: 'x', out: join(work, 'o7.jpg'), _open: fakePage({ img: webp(1024, 1024) }).open, _now: () => T0, _sleep: async () => {}, ledgerFile: ledger(7) });
  const r2 = await generateImage({ prompt: 'x', out: join(work, 'o7b.jpg'), _open: fakePage({ img: webp(1344, 756, 'black', false) }).open, _now: () => T0 + 60e3, _sleep: async () => {}, ledgerFile: ledger(7) });
  (!r1.ok && /비율/.test(r1.reason) && !r2.ok && /빈 그림/.test(r2.reason)) ? ok('[7] 비율 틀림·빈 그림 → 실패') : bad(`[7] ${JSON.stringify([r1, r2])}`);
}

// [8] 글자 판정: 정확히 'Nano Banana 3' (3.5·30 같은 다른 이름은 아니다)
{
  const v = [labelOk('Nano Banana 3로 이미지를'), labelOk('Nano Banana 3 '), !labelOk('Nano Banana 2'), !labelOk('Nano Banana 30'), !labelOk('Nano Banana 3.5')];
  v.every(Boolean) ? ok('[8] 글자 판정') : bad(`[8] ${v}`);
}

// [9] 탭이 이미지 화면이 아니면 입력하지 않는다
{
  const f = fakePage({ url: 'https://accounts.google.com/signin' });
  const r = await generateImage({ prompt: 'x', out: join(work, 'o9.jpg'), _open: f.open, _now: () => T0, _sleep: async () => {}, ledgerFile: ledger(9) });
  (!r.ok && r.stopped && f.seen.typed === null) ? ok('[9] 다른 화면 → 입력 안 함') : bad(`[9] ${JSON.stringify(r)}`);
}

console.log(fail ? `\n❌ ${fail}건 실패` : '\n✅ 전부 통과');
process.exit(fail ? 1 : 0);
