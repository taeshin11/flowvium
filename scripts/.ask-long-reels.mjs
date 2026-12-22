import { ask } from './lib/chatgpt.mjs';
import { readFileSync } from 'node:fs';
const q = readFileSync(process.argv[2], 'utf8');
try { console.log(await ask(q, { timeoutMs: 600000, log: (m) => console.error(`[chatgpt] ${m}`) })); }
catch (e) { console.error(`❌ ${e.message}`); process.exit(1); }
