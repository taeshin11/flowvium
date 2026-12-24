#!/usr/bin/env node
/** scene-card.test.mjs — 사진 없는 장면에 빈 배경 대신 말하는 문장을 적는다. 2026-12-24(I1PqaZK0CYo 26~35초 빈 파란 배경). */
import { existsSync, readFileSync } from 'fs';
import { chromium } from 'playwright';
import { cardPoints, sceneCardHtml } from './scene-card.mjs';
let fail = 0; const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };
const cta = '방지법, 이어지는 소식도 바로 정리해 드립니다. 구독해 두세요.';
const say = `기억할 것 둘. 첫째, 한은을 이전 대상에서 제외하자는 법안입니다. 둘째, 국힘은 즉각 전면 재검토를 요구합니다. ${cta}`;
const p = cardPoints({ say, hook: '기억할 것 둘', cta });
check(p.length === 2 && /^첫째/.test(p[0]) && /^둘째/.test(p[1]), `[1] 훅과 같은 말·구독 권유를 뺀 두 문장 (${p.join(' / ')})`);
check(cardPoints({ say: '금리가 3.75%에서 4.0%로 올랐습니다.', hook: '금리' })[0] === '금리가 3.75%에서 4.0%로 올랐습니다', '[2] 소수점에서 문장을 끊지 않는다');
check(cardPoints({ say: '한 줄뿐', hook: '한 줄뿐' }).length === 1, '[3] 훅과 같은 말뿐이면 그거라도 적는다');
check(sceneCardHtml(cardPoints({ say: '', hook: 'x' }), { w: 1080, h: 600 }) === null, '[4] 적을 말이 없으면 null(호출부가 거른다)');
check(!sceneCardHtml(['<b>&'], { w: 9, h: 9 }).includes('<b>&'), '[5] 글자를 그대로 적는다');
const ms = readFileSync(new URL('../video/make-shorts.mjs', import.meta.url), 'utf8');
check(!/\.media \?\? `\$\{WORK\}\/card\.png`\);\n\s+const isVid/.test(ms) && /sceneCardHtml\(cardPoints\(/.test(ms), '[7] 장면에 글자 없는 배경을 쓰지 않는다');
if (!existsSync(chromium.executablePath())) { console.log('  SKIP  [6] 브라우저 없음(CI) — 칸 넘침은 맥에서 잰다'); process.exit(fail ? 1 : 0); }
const b = await chromium.launch(); const pg = await b.newPage({ viewport: { width: 1080, height: 600 } });
for (const [n, pts] of [['짧은', p], ['긴', Array(3).fill('정부가 추진하는 공공기관 지방 이전 대상에서 한국은행을 빼자는 법안을 두고 여야가 서로 다른 주장을 이어가고 있습니다')]]) {
  await pg.setContent(sceneCardHtml(pts, { w: 1080, h: 600 }));
  const r = await pg.evaluate(() => { const c = document.getElementById('c'); return { h: c.offsetHeight, w: c.scrollWidth, f: getComputedStyle(c).fontSize }; });
  check(r.h <= 600 && r.w <= 1080, `[6] ${n} 글이 칸 안에 든다 (${r.h}px · 글자 ${r.f})`);
}
await b.close();
process.exit(fail ? 1 : 0);
