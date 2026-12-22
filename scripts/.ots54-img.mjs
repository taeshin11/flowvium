// ChatGPT(9334)에 이미지 생성을 요청하고 결과 이미지를 파일로 저장
import { ensureBrowser, PORT } from './lib/chatgpt.mjs';
import { writeFileSync } from 'node:fs';
const [,, promptFile, outFile] = process.argv;
const prompt = (await import('node:fs')).readFileSync(promptFile, 'utf8');
const BASE = `http://127.0.0.1:${PORT}`; const sleep = (ms) => new Promise(r => setTimeout(r, ms));
await ensureBrowser();
const t = await (await fetch(`${BASE}/json/new?https://chatgpt.com/`, { method: 'PUT' })).json();
const ws = new WebSocket(t.webSocketDebuggerUrl); let id = 0; const pend = new Map();
ws.onmessage = (m) => { const j = JSON.parse(m.data); if (pend.has(j.id)) { pend.get(j.id)(j); pend.delete(j.id); } };
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
try {
  let box = false; for (let i = 0; i < 90 && !box; i++) { await sleep(1000); box = await ev(`!!document.querySelector('#prompt-textarea, [contenteditable=true]')`); }
  if (!box) throw new Error('no box: ' + await ev(`location.href + ' | ' + document.body.innerText.slice(0,400)`));
  const email = await ev(`fetch('/api/auth/session').then(r=>r.json()).then(j=>j.user?.email??null).catch(()=>null)`);
  if (!email) throw new Error('logged out');
  await ev(`(document.querySelector('#prompt-textarea')||document.querySelector('[contenteditable=true]')).focus()`);
  await send('Input.insertText', { text: prompt });
  await sleep(600);
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  const before = Date.now(); let src = null, stable = 0, last = '';
  while (Date.now() - before < 420000) {
    await sleep(5000);
    const s = await ev(`(()=>{const imgs=[...document.querySelectorAll('main img')].filter(i=>i.naturalWidth>=512 && /^blob:|oaiusercontent|backend-api|estuary/.test(i.src));return imgs.length?imgs.at(-1).src:null})()`);
    const busy = await ev(`!!document.querySelector('[data-testid=stop-button]')`);
    if (s && !busy) { if (s === last) stable++; else stable = 0; last = s; if (stable >= 2) { src = s; break; } }
  }
  if (!src) { const txt = await ev(`document.querySelector('main').innerText.slice(-1500)`); throw new Error('no image: ' + txt); }
  const b64 = await ev(`fetch(${JSON.stringify(src)}).then(r=>r.blob()).then(b=>new Promise(r=>{const f=new FileReader();f.onload=()=>r(f.result.split(',')[1]);f.readAsDataURL(b)}))`);
  writeFileSync(outFile, Buffer.from(b64, 'base64')); console.log('saved', outFile);
} finally { ws.close(); await fetch(`${BASE}/json/close/${t.id}`).catch(() => {}); }
