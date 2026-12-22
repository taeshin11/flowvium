// ChatGPT(9334)에 참고 이미지 첨부 + 이미지 생성 → 파일 저장. 사용: node .ots54-imgf.mjs prompt.md out.png ref1 ...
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
  await ev(`(document.querySelector('#prompt-textarea')||document.querySelector('[contenteditable=true]')).focus()`);
  await send('Input.insertText', { text: prompt });
  await sleep(600);
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await sleep(10000); const startImgs = await ev(`[...document.querySelectorAll('main img')].map(i=>i.src)`); const before = Date.now(); let src = null, stable = 0, last = '';
  while (Date.now() - before < 420000) {
    await sleep(5000);
    const s = await ev(`(()=>{const imgs=[...document.querySelectorAll('main img')].filter(i=>i.naturalWidth>=512 && !i.closest('form') && /^blob:|oaiusercontent|backend-api|estuary/.test(i.src) && !${JSON.stringify(startImgs)}.includes(i.src));return imgs.length?imgs.at(-1).src:null})()`);
    const busy = await ev(`!!document.querySelector('[data-testid=stop-button]')`);
    if (s && !busy) { if (s === last) stable++; else stable = 0; last = s; if (stable >= 2) { src = s; break; } }
  }
  if (!src) { const txt = await ev(`document.querySelector('main').innerText.slice(-1500)`); throw new Error('no image: ' + txt); }
  const b64 = await ev(`fetch(${JSON.stringify(src)}).then(r=>r.blob()).then(b=>new Promise(r=>{const f=new FileReader();f.onload=()=>r(f.result.split(',')[1]);f.readAsDataURL(b)}))`);
  writeFileSync(outFile, Buffer.from(b64, 'base64')); console.log('saved', outFile);
} finally { ws.close(); await fetch(`${BASE}/json/close/${t.id}`).catch(() => {}); }
