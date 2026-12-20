/**
 * gemini-web-image.mjs — Gemini 웹(Ultra 계정) 이미지 화면의 Nano Banana 3 로 그림 한 장. (2026-12-20 신설)
 *
 * 왜: 12/20 사장님 "사진만들때는 다 나노바나나3로 해". agy generate_image 는 Nano Banana 2 고정이라 멈췄다(lib/agy-image IMAGE_POLICY).
 *   Mac mini2 결정(12/20): 이 맥에서 Ultra 계정 Gemini 웹 경로 OK — 조건
 *   ① 공유 CDP 크롬(9334)에 새 창 — 내가 연 창만 닫는다, 남의 탭·로그인 창은 안 건드린다
 *   ② 화면에서 'Nano Banana 3' 글자를 본 뒤에만 생성, 안 보이면 멈추고 보고
 *   ③ 로그인 안 돼 있으면 비밀번호 넣지 말고 멈춤(사람할일)
 *   ④ 하루 30장 이하 · 장 사이 40초 이상 · 받기에 시간 제한  ⑤ AI 그림 라벨 규칙은 올리는 쪽 그대로
 *
 * 실측(12/20, 시험 3장): gemini.google.com/image 에 "Nano Banana 3로 이미지를 만드세요" 가 뜬다. 1344x756 webp, 24~33초.
 *   창은 visibilityState 'hidden' 으로 보고되지만 그림은 그려졌다(ChatGPT 입력창과 다르다).
 *   캔버스로 그림 읽기는 교차 출처라 막힌다 → 네트워크 응답(rd-gg-dl, image/webp) 본문을 Network.getResponseBody 로 받는다.
 *   비율 지정 칸이 따로 있지만 프롬프트에 비율을 적으면 그대로 나왔다 — 받은 그림의 비율은 checkImage 가 다시 잰다.
 */
import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'fs';
import { dirname, resolve } from 'path';
import { tmpdir } from 'os';
import ffmpegPath from 'ffmpeg-static';
import { ROOT } from './project-root.mjs';
import { IMAGE_POLICY, checkImage } from './agy-image.mjs';

export const LIMITS = Object.freeze({ perDay: 30, gapMs: 40_000, timeoutMs: 150_000 });
const PORT = Number(process.env.GEMINI_WEB_CDP_PORT ?? 9334);
const BASE = `http://127.0.0.1:${PORT}`;
const IMAGE_URL = 'https://gemini.google.com/image';
const DEFAULT_LEDGER = resolve(ROOT, 'logs/gemini-web-image.json');
const DAY_MS = 86400e3; const KST = 9 * 3600e3;
const ASPECT_WORDS = { '16:9': 'Wide 16:9 landscape composition.', '9:16': 'Tall 9:16 portrait composition.', '1:1': 'Square 1:1 composition.', '4:3': '4:3 landscape composition.', '3:4': '3:4 portrait composition.' };
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 화면 글자에 필요한 모델 이름이 그대로 있나 — 'Nano Banana 30'·'3.5' 같은 다른 이름은 아니다. */
export function labelOk(text, required = IMAGE_POLICY.required) {
  const esc = required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`${esc}(?![\\d.])`).test(String(text ?? ''));
}

/** 장부(하루 장수·마지막 시각) → 지금 그려도 되나. 날은 KST 기준. */
export function budget(state, now, limits = LIMITS) {
  const day = new Date(now + KST).toISOString().slice(0, 10);
  const count = state?.day === day ? Number(state.count) || 0 : 0;
  if (count >= limits.perDay) {
    const k = now + KST;
    return { ok: false, day, count, resetAfterMs: (Math.floor(k / DAY_MS) + 1) * DAY_MS - k, reason: `Gemini 웹 그림 하루 ${limits.perDay}장 다 씀` };
  }
  const waitMs = Math.max(0, (Number(state?.lastAt) || 0) + limits.gapMs - now);
  return { ok: true, day, count, waitMs };
}

function readLedger(f) { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } }

/** 공유 크롬에 새 창(newWindow·background)을 열어 Gemini 이미지 화면을 다룬다. 끝나면 그 창만 닫는다. */
async function openCdpPage() {
  let ver;
  try { ver = await (await fetch(`${BASE}/json/version`, { signal: AbortSignal.timeout(5000) })).json(); }
  catch { throw Object.assign(new Error(`공유 크롬(${PORT})이 꺼져 있다 — 띄우지 않고 멈춘다`), { stopped: true }); }
  const bw = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((r, j) => { bw.onopen = r; bw.onerror = j; });
  const res = await new Promise((r) => { bw.onmessage = (m) => r(JSON.parse(m.data)); bw.send(JSON.stringify({ id: 1, method: 'Target.createTarget', params: { url: IMAGE_URL, newWindow: true, background: true } })); });
  bw.close();
  const tid = res.result?.targetId;
  if (!tid) throw new Error(`창을 못 열었다: ${JSON.stringify(res.error ?? res).slice(0, 120)}`);
  const closeTarget = () => fetch(`${BASE}/json/close/${tid}`, { signal: AbortSignal.timeout(5000) }).catch(() => {});
  let t = null;
  for (let i = 0; i < 20 && !t?.webSocketDebuggerUrl; i++) { t = (await (await fetch(`${BASE}/json/list`)).json()).find((x) => x.id === tid); if (!t?.webSocketDebuggerUrl) await realSleep(250); }
  if (!t?.webSocketDebuggerUrl) { await closeTarget(); throw new Error('새 창의 디버거 주소를 못 찾았다'); }
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  let id = 0; const pend = new Map(); const imgs = [];
  ws.onmessage = (m) => {
    const j = JSON.parse(m.data);
    if (j.method === 'Network.responseReceived' && /^image\//.test(j.params.response.mimeType) && /gg-dl/.test(j.params.response.url)) imgs.push({ id: j.params.requestId, type: j.params.response.mimeType, done: false });
    if (j.method === 'Network.loadingFinished') { const r = imgs.find((x) => x.id === j.params.requestId); if (r) r.done = true; }
    if (pend.has(j.id)) { pend.get(j.id)(j); pend.delete(j.id); }
  };
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
  await send('Network.enable', { maxResourceBufferSize: 50e6, maxTotalBufferSize: 200e6 });
  // 화면이 뜰 때까지(입력창) 최대 20초
  for (let i = 0; i < 20 && !(await ev(`!!document.querySelector('[contenteditable=true]')`)); i++) await realSleep(1000);
  let before = new Set(); let mark = 0;
  return {
    text: () => ev('document.body.innerText'),
    url: () => ev('location.href'),
    loggedIn: () => ev(`(()=>{const b=[...document.querySelectorAll('a,button')].some(e=>/^(Sign in|로그인)$/i.test((e.innerText||'').trim()));return !b && /Ultra/.test(document.body.innerText)})()`),
    typePrompt: async (text) => {
      const okBox = await ev(`(()=>{const e=document.querySelector('rich-textarea [contenteditable=true], [contenteditable=true]');if(!e)return false;e.focus();return true})()`);
      if (!okBox) return false;
      await send('Input.insertText', { text });
      return true;
    },
    submit: async () => {
      before = new Set(await ev(`[...document.querySelectorAll('img')].map(i=>i.currentSrc||i.src)`)); mark = imgs.length;
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    },
    waitImage: async (timeoutMs) => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        await realSleep(3000);
        const shown = await ev(`(()=>{const b=new Set(${JSON.stringify([...before])});return [...document.querySelectorAll('img')].some(i=>!b.has(i.currentSrc||i.src)&&i.complete&&i.naturalWidth>=512)})()`);
        const r = imgs.slice(mark).filter((x) => x.done).at(-1);
        if (shown && r) {
          const body = (await send('Network.getResponseBody', { requestId: r.id })).result;
          if (body?.body) return { bytes: Buffer.from(body.body, body.base64Encoded ? 'base64' : 'utf8'), type: r.type };
        }
      }
      return null;
    },
    close: async () => { try { ws.close(); } catch { /* 이미 닫힘 */ } await closeTarget(); },
  };
}

/**
 * 그림 한 장. 결과 모양은 lib/agy-image generateImage 와 같다({ok, path, width, height, yavg, seconds} | {ok:false, reason, stopped?, quotaExhausted?}).
 * @param {{prompt:string, out:string, aspect?:string, timeoutMs?:number, ledgerFile?:string, _open?:Function, _now?:Function, _sleep?:Function}} o
 */
export async function generateImage(o) {
  const { prompt, out, aspect = '16:9', timeoutMs = LIMITS.timeoutMs, ledgerFile = DEFAULT_LEDGER } = o;
  const now = o._now ?? Date.now; const sleep = o._sleep ?? realSleep; const open = o._open ?? openCdpPage;
  if (!prompt || !out) return { ok: false, reason: 'prompt·out 이 필요하다' };
  if (!ASPECT_WORDS[aspect]) return { ok: false, reason: `모르는 비율 ${aspect}` };
  const b = budget(readLedger(ledgerFile), now());
  if (!b.ok) return { ok: false, quotaExhausted: true, resetAfterMs: b.resetAfterMs, reason: b.reason };
  if (b.waitMs > 0) await sleep(b.waitMs);
  const t0 = now();
  let pg;
  try { pg = await open(); } catch (e) { return { ok: false, stopped: !!e.stopped, reason: e.message }; }
  try {
    if (!/gemini\.google\.com\/image/.test(String(await pg.url()))) return { ok: false, stopped: true, reason: `탭이 Gemini 이미지 화면이 아니다(${String(await pg.url()).slice(0, 50)}) — 입력 안 함` };
    if (!(await pg.loggedIn())) return { ok: false, stopped: true, reason: 'Gemini 웹 로그인 안 됨 — Ultra 계정으로 다시 로그인 필요(사람)' };
    if (!labelOk(await pg.text())) return { ok: false, stopped: true, reason: `화면에 '${IMAGE_POLICY.required}' 글자가 없다 — 다른 모델로 만들지 않고 멈춘다` };
    if (!(await pg.typePrompt(`${prompt.trim()} ${ASPECT_WORDS[aspect]}`))) return { ok: false, reason: '입력창을 못 찾았다' };
    await pg.submit();
    // 눌렀으면 한 장 쓴 것이다 — 실패해도 센다(하루 30장 상한을 넘지 않게).
    const L = budget(readLedger(ledgerFile), now());
    mkdirSync(dirname(ledgerFile), { recursive: true });
    writeFileSync(ledgerFile, JSON.stringify({ day: L.day, count: L.count + 1, lastAt: now() }));
    const got = await pg.waitImage(timeoutMs);
    if (!got) return { ok: false, reason: `그림이 ${Math.round(timeoutMs / 1000)}초 안에 안 왔다` };
    const raw = resolve(tmpdir(), `gwi-${process.pid}-${Date.now()}.${(got.type.split('/')[1] || 'img').replace(/\W/g, '')}`);
    writeFileSync(raw, got.bytes);
    try {
      // jpg 로 바꾼 뒤 잰다 — webp(제한 범위)는 검정이 밝기 16 으로 재져 빈 그림 문턱(≤8)을 빠져나갔다(gemini-web-image.test [7]).
      mkdirSync(dirname(resolve(out)), { recursive: true });
      const r = spawnSync(ffmpegPath, ['-v', 'error', '-y', '-i', raw, '-q:v', '2', out], { encoding: 'utf8' });
      if (r.status !== 0 || !existsSync(out)) return { ok: false, reason: `jpg 로 못 바꿨다: ${String(r.stderr).slice(-120)}` };
      const c = checkImage(out, aspect);
      if (!c.ok) { rmSync(out, { force: true }); return c; }
      return { ok: true, path: out, width: c.width, height: c.height, yavg: c.yavg, seconds: Math.round((now() - t0) / 1000), model: IMAGE_POLICY.required };
    } finally { rmSync(raw, { force: true }); }
  } finally { await pg.close(); }
}
