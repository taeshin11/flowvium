// 12/25 검사 둘이 겹치자 SEC 에 한꺼번에 몰려 429 12건 → 멀쩡한 회사 6곳이 "없음(404)"으로 나갔다.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createSlots, SEC_GAP_MS } from '../../src/lib/sec-slot.mjs';
const ROOT = new URL('../../', import.meta.url).pathname;

// [1] 한꺼번에 30번 불러도 어느 1초에도 10번(SEC 공개 한도)을 넘지 않는다 — 가짜 시계
{
  let now = 0; const at = [];
  const slot = createSlots({ now: () => now, wait: async (ms) => { at.push(now + ms); } });
  await Promise.all(Array.from({ length: 30 }, () => slot().then(() => {})));
  assert.equal(at.length, 29);           // 첫 번째는 기다리지 않는다
  const all = [0, ...at].sort((a, b) => a - b);
  for (const t of all) assert.ok(all.filter((x) => x >= t && x < t + 1000).length < 10, `1초에 ${all.filter((x) => x >= t && x < t + 1000).length}번`);
  now = 60_000; const n = at.length; await slot(); assert.equal(at.length, n);   // 한가하면 안 기다린다
}
// [2] 진짜 시계로도 간격이 지켜진다
{
  const slot = createSlots({}); const t = [];
  await Promise.all([0, 1, 2, 3].map(() => slot().then(() => t.push(Date.now()))));
  for (let i = 1; i < t.length; i++) assert.ok(t[i] - t[i - 1] >= SEC_GAP_MS - 5, `${t[i] - t[i - 1]}ms`);
}
// [3] 사이트에서 SEC 를 부르는 fetch 는 모두 바로 앞에서 차례를 기다린다(새로 생기는 곳도 걸린다)
{
  const files = readdirSync(join(ROOT, 'src'), { recursive: true }).filter((f) => /\.(ts|tsx|mjs)$/.test(f));
  const bad = [];
  for (const f of files) {
    const s = readFileSync(join(ROOT, 'src', f), 'utf8');
    if (!/https:\/\/(www|data|efts)\.sec\.gov/.test(s)) continue;
    // 주소가 바로 적혔거나, 바로 위에서 SEC 주소를 담은 변수로 부르는 곳
    const vars = [...s.matchAll(/const (\w+) = `?'?https:\/\/(?:www|data|efts)\.sec\.gov/g)].map((m) => m[1]);
    for (const m of s.matchAll(/(?<![\w.])(?:fetch|loggedFetch)\(\s*([\s\S]{0,120})/g)) {
      const arg = m[1]; const line = s.slice(0, m.index).split('\n').length;
      const direct = /^[`'"]https:\/\/(www|data|efts)\.sec\.gov/.test(arg);
      // 같은 이름이 다른 주소에도 쓰이면 가장 가까운 선언을 본다
      const v = arg.match(/^(?:'[^']*', '[^']*', )?(\w+)\s*[,)]/)?.[1];
      const near = v && [...s.slice(0, m.index).matchAll(new RegExp(`const ${v} = ([^\\n]{0,60})`, 'g'))].at(-1)?.[1];
      const paced = /Headers: EDGAR_HEADERS|headers: EDGAR_HEADERS/.test(arg);
      if (!(direct || paced || (vars.includes(v) && /sec\.gov/.test(near ?? '')))) continue;
      if (!/await secSlot\(\);[^\n]*\n?[^\n]*$/.test(s.slice(Math.max(0, m.index - 200), m.index))) bad.push(`${f}:${line}`);
    }
  }
  assert.deepEqual(bad, [], `차례를 안 기다리는 SEC 호출: ${bad.join(', ')}`);
}
// [4] 잠시 못 받은 것을 "없는 회사"로 답하지 않는다
{
  const lib = readFileSync(join(ROOT, 'src/lib/sec-financials.ts'), 'utf8');
  const route = readFileSync(join(ROOT, 'src/app/api/company-financials/[ticker]/route.ts'), 'utf8');
  assert.match(lib, /if \(res\.status === 404\) return null;/);
  assert.match(route, /status: 503/);
}
console.log('sec-slot.test: OK');
