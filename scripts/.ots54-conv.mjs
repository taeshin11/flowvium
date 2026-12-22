import { ensureBrowser, PORT } from './lib/chatgpt.mjs';
import { writeFileSync } from 'node:fs';
const BASE='http://127.0.0.1:'+PORT; const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
await ensureBrowser();
for (const cid of process.argv.slice(2)) {
const t = await (await fetch(BASE+'/json/new?https://chatgpt.com/c/'+cid, { method: 'PUT' })).json();
const ws = new WebSocket(t.webSocketDebuggerUrl); let id=0; const pend=new Map();
ws.onmessage=(m)=>{const j=JSON.parse(m.data); if(pend.has(j.id)){pend.get(j.id)(j);pend.delete(j.id);}};
await new Promise(r=>ws.onopen=r);
const send=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
const ev=async(e)=>(await send('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true})).result?.result?.value;
await sleep(10000);
const info = await ev(`JSON.stringify({txt:document.querySelector('main')?.innerText.slice(0,300), imgs:[...document.querySelectorAll('main img')].map(i=>[i.naturalWidth,i.naturalHeight,i.src.slice(0,140)])})`);
console.log(cid, info);
const srcs = await ev(`[...document.querySelectorAll('main img')].filter(i=>i.naturalWidth>=512).map(i=>i.src)`) || [];
let n=0; for (const src of [...new Set(srcs)]) { const b64 = await ev(`fetch(${JSON.stringify(src)}).then(r=>r.blob()).then(b=>new Promise(r=>{const f=new FileReader();f.onload=()=>r(f.result.split(',')[1]);f.readAsDataURL(b)}))`); writeFileSync('/private/tmp/claude-501/-Users-spinai-mini-ots/c4129a8a-433f-458e-bf78-d8f9835c028a/scratchpad/ads/conv-'+cid.slice(0,8)+'-'+(n++)+'.png', Buffer.from(b64,'base64')); }
ws.close(); await fetch(BASE+'/json/close/'+t.id);
}
