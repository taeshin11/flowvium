// ChatGPT(9334)에 파일(이미지) 첨부 + 질문 → 답 텍스트 저장. 사용: node .ots54-askf2.mjs prompt.md out.txt img1 img2 ...
// askf 수정판(2026-10-21): 원본은 미리보기 <img>(data: URL)가 뜨자마자(≈2초) 보내서, 서버 업로드
//   (backend-api/files → PUT oaiusercontent → files/process_upload_stream, ≈5초)가 끝나기 전에 전송 → 이미지가 빠졌다.
//   이제 process_upload_stream 200 응답이 파일 수만큼 올 때까지 기다리고, 보낸 conversation 요청 본문의 첨부 수를 확인한다.
import { ensureBrowser, PORT, answerFromTurns, onChatGpt } from './lib/chatgpt.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
const [,, promptFile, outFile, ...files] = process.argv;
const prompt = readFileSync(promptFile, 'utf8');
const BASE = `http://127.0.0.1:${PORT}`; const sleep = (ms) => new Promise(r => setTimeout(r, ms));
await ensureBrowser();
const t = await (await fetch(`${BASE}/json/new?https://chatgpt.com/`, { method: 'PUT' })).json();
const ws = new WebSocket(t.webSocketDebuggerUrl); let id = 0; const pend = new Map();
let uploaded = 0; let started = 0; let sentAttach = null;
ws.onmessage = (m) => { const j = JSON.parse(m.data);
  if (process.env.ASKF_DEBUG && /^Network\.(requestWillBeSent|responseReceived)$/.test(j.method ?? '')) { const u = (j.params.request ?? j.params.response).url; if (/backend-api|oaiusercontent/.test(u)) console.error(j.method.slice(8, 11), j.params.response?.status ?? j.params.request.method, u.slice(0, 110)); }
  if (j.method === 'Network.requestWillBeSent' && /\/backend-api\/files$/.test(j.params.request.url) && j.params.request.method === 'POST') started++;
  if (j.method === 'Network.responseReceived' && /\/backend-api\/files\/process_upload_stream/.test(j.params.response.url) && j.params.response.status === 200) uploaded++;
  if (j.method === 'Network.requestWillBeSent' && /\/backend-api\/(f\/)?conversation$/.test(j.params.request.url) && j.params.request.method === 'POST') {
    const body = j.params.request.postData ?? ''; sentAttach = (body.match(/"attachments"\s*:\s*\[(.*?)\]/s)?.[1].match(/"id"\s*:/g) ?? []).length; }
  if (pend.has(j.id)) { pend.get(j.id)(j); pend.delete(j.id); } };
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
const TURNS_JS = `[...document.querySelectorAll('h4.sr-only, h5.sr-only, h6.sr-only')].map(h=>({label:h.innerText.trim(), text:h.parentElement.innerText}))`;
try {
  let box = false; for (let i = 0; i < 90 && !box; i++) { await sleep(1000); box = await ev(`!!document.querySelector('#prompt-textarea, [contenteditable=true]')`); }
  if (!box) throw new Error('no box');
  if (!(await ev(`fetch('/api/auth/session').then(r=>r.json()).then(j=>j.user?.email??null).catch(()=>null)`))) throw new Error('logged out');
  await send('Network.enable', { maxPostDataSize: 1 << 20 });
  if (files.length) {
    // 입력창이 처음 그려진 뒤 composer 가 한 번 더 렌더되며 input 이 바뀌는 일이 있다(옛 nodeId 로 넣으면 조용히 무시됨).
    // → 매번 살아 있는 요소를 objectId 로 잡아 넣고, 업로드 요청이 시작됐는지 보고 안 됐으면 다시 넣는다.
    await sleep(2000);
    const SEL = `[...document.querySelectorAll('form input[type=file]')].find(i=>i.multiple&&/image/.test(i.accept)&&!i.capture)||document.querySelector('form input[type=file][multiple]')`;
    for (let attempt = 0; attempt < 4 && !(started > 0); attempt++) {
      const o = (await send('Runtime.evaluate', { expression: SEL })).result?.result?.objectId;
      if (!o) { await sleep(2000); continue; }
      await send('DOM.setFileInputFiles', { objectId: o, files });
      for (let i = 0; i < 8 && !(started > 0); i++) await sleep(1000);
      if (!(started > 0)) console.error(`retry attach (${attempt + 1})`);
    }
    if (!(started > 0)) throw new Error('file input ignored the files');
    // 서버 업로드 완료(process_upload_stream 200)까지 기다린다 — 미리보기만 보고 보내면 첨부가 빠진다
    let ok = false;
    for (let i = 0; i < 120 && !ok; i++) { await sleep(1000); const n = await ev(`document.querySelectorAll('[data-composer-attachments] img, form img').length`); ok = uploaded >= files.length && n >= files.length; }
    if (!ok) throw new Error(`upload not finished: uploaded=${uploaded}/${files.length}`);
    console.error(`attached ${uploaded}/${files.length}`);
    await sleep(2000);
  }
  const before = (await ev(TURNS_JS)).length;
  if (!onChatGpt(await ev('location.href'))) throw new Error('tab is not chatgpt.com');
  await ev(`(document.querySelector('#prompt-textarea')||document.querySelector('[contenteditable=true]')).focus()`);
  await send('Input.insertText', { text: prompt });
  await sleep(1000);
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await sleep(3000);
  // Enter가 전송되지 않는 화면이 있다 → 보내기 버튼을 직접 누른다
  if ((await ev(TURNS_JS)).length === before && !(await ev(`!!document.querySelector('[data-testid=stop-button]')`)))
    await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>['보내기','Send prompt','Send'].includes(x.getAttribute('aria-label'))||x.dataset.testid==='send-button'); if(b) b.click();})()`);
  let last = null, same = 0;
  for (const end = Date.now() + 900000; Date.now() < end;) {
    await sleep(2000);
    const turns = await ev(TURNS_JS);
    const busy = await ev(`!!document.querySelector('[data-testid=stop-button], button[aria-label*="중지"], button[aria-label*="Stop"]')`);
    const a = turns.length > before ? answerFromTurns(turns) : null;
    if (a && !busy && a === last) { if (++same >= 3) { writeFileSync(outFile, a); console.log('ok', a.length); break; } } else same = 0;
    last = a;
  }
  if (same < 3) throw new Error('timeout');
  if (files.length && sentAttach !== null && sentAttach < files.length) { console.error(`WARNING: sent request had ${sentAttach}/${files.length} attachments`); process.exitCode = 3; }
  else if (files.length) console.error(`sent attachments: ${sentAttach ?? 'unknown'}`);
} finally { ws.close(); await fetch(`${BASE}/json/close/${t.id}`).catch(() => {}); }
