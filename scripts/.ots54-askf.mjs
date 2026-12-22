// ChatGPT(9334)에 파일(이미지) 첨부 + 질문 → 답 텍스트 저장. 사용: node .ots54-askf.mjs prompt.md out.txt img1 img2 ...
import { ensureBrowser, PORT, answerFromTurns } from './lib/chatgpt.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
const [,, promptFile, outFile, ...files] = process.argv;
const prompt = readFileSync(promptFile, 'utf8');
const BASE = `http://127.0.0.1:${PORT}`; const sleep = (ms) => new Promise(r => setTimeout(r, ms));
await ensureBrowser();
const t = await (await fetch(`${BASE}/json/new?https://chatgpt.com/`, { method: 'PUT' })).json();
const ws = new WebSocket(t.webSocketDebuggerUrl); let id = 0; const pend = new Map();
ws.onmessage = (m) => { const j = JSON.parse(m.data); if (pend.has(j.id)) { pend.get(j.id)(j); pend.delete(j.id); } };
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
const TURNS_JS = `[...document.querySelectorAll('h4.sr-only, h5.sr-only, h6.sr-only')].map(h=>({label:h.innerText.trim(), text:h.parentElement.innerText}))`;
try {
  let box = false; for (let i = 0; i < 90 && !box; i++) { await sleep(1000); box = await ev(`!!document.querySelector('#prompt-textarea, [contenteditable=true]')`); }
  if (!box) throw new Error('no box');
  if (!(await ev(`fetch('/api/auth/session').then(r=>r.json()).then(j=>j.user?.email??null).catch(()=>null)`))) throw new Error('logged out');
  if (files.length) {
    await send('DOM.enable');
    const doc = await send('DOM.getDocument', { depth: -1, pierce: true });
    const q = await send('DOM.querySelectorAll', { nodeId: doc.result.root.nodeId, selector: 'input[type=file]' });
    const ids = q.result?.nodeIds ?? []; if (!ids.length) throw new Error('no file input');
    // 이미지 허용 input 우선
    let target = ids[0];
    for (const nid of ids) { const a = await send('DOM.getAttributes', { nodeId: nid }); const at = a.result.attributes; const acc = at[at.indexOf('accept') + 1] ?? ''; if (at.includes('multiple') && (!acc || /image/.test(acc))) { target = nid; break; } }
    await send('DOM.setFileInputFiles', { nodeId: target, files });
    for (let i = 0; i < 60; i++) { await sleep(2000); const n = await ev(`document.querySelectorAll('form img, [data-testid*=attachment] img, div[class*=attachment] img').length`); const busy = await ev(`!!document.querySelector('[role=progressbar], circle[stroke-dasharray]')`); if (n >= files.length && !busy) break; }
    await sleep(2000);
  }
  const before = (await ev(TURNS_JS)).length;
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
} finally { ws.close(); await fetch(`${BASE}/json/close/${t.id}`).catch(() => {}); }
