#!/usr/bin/env node
/**
 * shorts-thumb-whole.test.mjs — 그래프 쇼츠 썸네일은 그림이 통째로 보여야 한다. 2026-12-23 신설.
 *   실물: 코스피 그래프 편 썸네일이 가로 그래프(1080×830)를 세로 화면에 꽉 채워(cover) "스피 고점 대"·"43" 처럼 양끝이 잘렸다.
 *   사진은 잘려도 되지만 그래프는 글자·숫자가 뜻이다 → 그래프 편은 whole.
 * 잰다: 네 귀퉁이에 색을 칠한 1080×830 그림을 실제로 그려, 네 색이 다 보이고 제목·브랜드 글과 안 겹치는가.
 */
import { readFileSync } from 'node:fs';
import { shortsThumbHtml } from './shorts-thumb.mjs';
import { requires } from './test-env.mjs';
let fail = 0;
const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };
const { chromium } = await import('playwright');
await requires({ paths: [chromium.executablePath()] });
const b = await chromium.launch();
try {
  const p = await b.newPage({ viewport: { width: 1080, height: 1920 } });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="830"><rect width="1080" height="830" fill="#0000ff"/>
<rect width="60" height="60" fill="#ff0000"/><rect x="1020" width="60" height="60" fill="#00ff00"/><rect y="770" width="60" height="60" fill="#ff00ff"/><rect x="1020" y="770" width="60" height="60" fill="#00ffff"/></svg>`;
  const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  const seen = async (opt) => {
    await p.setContent(shortsThumbHtml({ dataUrl, head: '미국 일자리는 줄었는데 실업률은 왜…', ...opt })); await p.waitForTimeout(100);
    const shot = (await p.screenshot()).toString('base64');
    const q = await b.newPage();
    const r = await q.evaluate(async (s) => {
      const im = new Image(); im.src = `data:image/png;base64,${s}`; await im.decode();
      const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const x = c.getContext('2d'); x.drawImage(im, 0, 0);
      const d = x.getImageData(0, 0, c.width, c.height).data; const n = { red: 0, green: 0, pink: 0, cyan: 0 };
      for (let i = 0; i < d.length; i += 4) { const [R, G, B] = [d[i] > 200, d[i + 1] > 200, d[i + 2] > 200]; const lo = (v) => v < 40;
        if (R && lo(d[i + 1]) && lo(d[i + 2])) n.red++; else if (G && lo(d[i]) && lo(d[i + 2])) n.green++; else if (R && B && lo(d[i + 1])) n.pink++; else if (G && B && lo(d[i])) n.cyan++; }
      return n;
    }, shot);
    await q.close(); return r;
  };
  const w = await seen({ whole: true });
  check(Object.values(w).every((n) => n > 3000), `[1] whole: 네 귀퉁이가 다 제 색으로 보인다 (${JSON.stringify(w)})`);
  const box = await p.evaluate(() => { const r = (s) => { const x = document.querySelector(s)?.getBoundingClientRect(); return x && { top: x.top, bottom: x.bottom }; }; return { h: r('.h'), pic: r('.pic'), m: r('.m') }; });
  check(box.pic && box.h.bottom <= box.pic.top && box.pic.bottom <= box.m.top, `[2] 세 줄 제목·그림·브랜드 글이 안 겹친다 (${JSON.stringify(box)})`);
  const c = await seen({});
  check(Object.values(c).some((n) => n < 500), '[3] 사진(기본)은 전처럼 화면을 꽉 채운다');
} finally { await b.close(); }
const mk = readFileSync(new URL('../video/make-evergreen-short.mjs', import.meta.url), 'utf8');
check(/shortsThumbHtml\(\{[^}]*whole: !!item\.data/.test(mk) && /thumbMeta = \{[^}]*whole/.test(mk), '[4] 그래프 편을 만들 때 whole 을 쓰고 메타에 남긴다');
console.log(fail ? `\n❌ ${fail}건 실패` : '\n✅ 전부 통과');
process.exit(fail ? 1 : 0);
