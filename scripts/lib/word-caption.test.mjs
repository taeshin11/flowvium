#!/usr/bin/env node
/**
 * word-caption.test.mjs — 단어 단위 자막(12/19 사장님 지시 3, Mac mini2 "단어 단위 자막 · 안전영역 y 250–1400·x ≤930").
 *
 * 전: 큐(12자 한 줄, 말 따라 바뀜) 하나가 통째로 같은 색(연두). 지금 말하는 낱말이 어디인지 화면이 알려 주지 않는다.
 * 규칙: 큐는 그대로 두고, 큐 안에서 **지금 말하는 낱말만** 연두(#b6ff3b), 나머지는 흰색. 낱말 시각은 whisper 글자 시각(alignment)에서.
 *   - 화면 글자 배치는 상태마다 같아야 한다(색만 바뀜) — 숫자 붙여쓰기(tightenNumbers)는 공백만 지우므로 공백 아닌 글자 순번으로 짚는다.
 *   - 큐 사이·장면 끝까지 빈틈 없이 이어진다(종전 큐 구간과 합이 같다).
 *   - 안전영역은 12/10 부터 SAFE {top 250, bottom 1400, left 90, right 930} — 지시와 같다(여기서 다시 확인).
 */
import { readFileSync } from 'node:fs';
import { cuesFromAlignment, wordStates } from './subtitle.mjs';
import { shortsOverlayHtml, SAFE } from './shorts-layout.mjs';

let fail = 0;
const ok = (m) => console.log(`  ✅ ${m}`);
const bad = (m) => { console.log(`  ❌ ${m}`); fail++; };

// 글자 0.1초씩인 가짜 정렬
const align = (s) => { const ch = [...s]; return { characters: ch, character_start_times_seconds: ch.map((_, i) => i * 0.1), character_end_times_seconds: ch.map((_, i) => i * 0.1 + 0.09) }; };

// [1] 큐마다 낱말과 시각
{
  const cues = cuesFromAlignment(align('외국인이 오늘 3 조를 팔았습니다.'), { maxChars: 12, maxLines: 1, maxDur: 4 });
  const w = cues[0]?.words ?? [];
  (w.length >= 2 && w[0].text === '외국인이' && Math.abs(w[0].start - 0) < 1e-9 && Math.abs(w[1].start - 0.5) < 1e-9 && w.every((x) => x.end > x.start))
    ? ok(`[1] 낱말 시각: ${w.map((x) => `${x.text}@${x.start.toFixed(1)}`).join(' ')}`) : bad(`[1] ${JSON.stringify(cues)}`);
  const all = cues.flatMap((c) => c.words.map((x) => x.text)).join(' ');
  all === cues.map((c) => c.text).join(' ') ? ok('[1b] 낱말을 이으면 큐 글과 같다') : bad(`[1b] ${all} ≠ ${cues.map((c) => c.text).join(' ')}`);
}
// [2] 상태 구간 — 큐 시작부터 끝(마지막 큐는 장면 끝)까지 빈틈·겹침 없이, 낱말마다 하나
{
  const cues = cuesFromAlignment(align('외국인이 오늘 3 조를 팔았습니다. 증권가는 기회라고 봅니다.'), { maxChars: 12, maxLines: 1, maxDur: 4 });
  const dur = 4.2;
  const st = cues.flatMap((c, k) => wordStates(c, { end: k === cues.length - 1 ? dur : cues[k + 1].start }));
  const gaps = st.slice(1).filter((s, i) => Math.abs(s.from - st[i].to) > 1e-6).length;
  (st[0].from === cues[0].start && Math.abs(st.at(-1).to - dur) < 1e-9 && gaps === 0 && st.length === cues.reduce((n, c) => n + c.words.length, 0) && st.every((s) => s.to > s.from))
    ? ok(`[2] 상태 ${st.length}개 · 빈틈 0 · ${st[0].from}~${st.at(-1).to}초`) : bad(`[2] gaps=${gaps} ${JSON.stringify(st.slice(0, 4))}`);
  const noWords = wordStates({ start: 0, end: 3, text: '대사' }, { end: 3 });
  (noWords.length === 1 && noWords[0].active === null) ? ok('[2b] 낱말 시각 없는 큐는 상태 하나·강조 없음') : bad(`[2b] ${JSON.stringify(noWords)}`);
}
// [3] 그림 — 지금 낱말만 연두 span, 나머지 흰색. 숫자 붙여쓰기 뒤에도 같은 낱말을 짚는다. 글자는 상태마다 같다.
{
  const text = '오늘 3 조를 팔았다';
  const cue = { text, words: [{ text: '오늘' }, { text: '3' }, { text: '조를' }, { text: '팔았다' }] };
  const html = (j) => shortsOverlayHtml({ hook: '훅', caption: text, active: wordStates({ ...cue, start: 0, end: 4, words: cue.words.map((w, i) => ({ ...w, start: i, end: i + 0.9 })) }, { end: 4 })[j].active });
  const on = (h) => (/<span class="on">([^<]*)<\/span>/.exec(h) ?? [])[1];
  const plain = (h) => (/<div class="cap[^>]*>(.*?)<\/div>/s.exec(h) ?? [])[1]?.replace(/<[^>]+>/g, '');
  (on(html(0)) === '오늘' && on(html(2)) === '조를' && on(html(3)) === '팔았다') ? ok(`[3] 강조 낱말: ${on(html(0))} · ${on(html(2))} · ${on(html(3))}`) : bad(`[3] ${on(html(0))}|${on(html(2))}|${on(html(3))}`);
  new Set([0, 1, 2, 3].map((j) => plain(html(j)))).size === 1 ? ok(`[3b] 글자는 상태마다 같다("${plain(html(0))}")`) : bad(`[3b] ${[0, 1, 2, 3].map((j) => plain(html(j))).join(' / ')}`);
  const h0 = shortsOverlayHtml({ hook: '훅', caption: text });
  (!/class="on"/.test(h0) && /\.cap\{[^}]*color:#fff/.test(h0) && /\.cap \.on\{[^}]*color:#b6ff3b/.test(h0)) ? ok('[3c] 바탕 흰색·지금 낱말 연두 · active 없으면 강조 없음') : bad('[3c] 색 규칙');
  const x = shortsOverlayHtml({ hook: '훅', caption: '<b>&', active: [0, 1] });
  (!/<b>/.test(x) && /&lt;/.test(x)) ? ok('[3d] 자막 글은 이스케이프') : bad('[3d]');
}
// [4] 안전영역 — 지시값과 같다
(SAFE.top === 250 && SAFE.bottom === 1400 && SAFE.right <= 930) ? ok(`[4] 안전영역 ${JSON.stringify(SAFE)}`) : bad(`[4] ${JSON.stringify(SAFE)}`);
// [5] 연결 — make-shorts·make-evergreen-short 가 상태마다 오버레이를 그리고 그 구간으로 얹는다(첫 화면 미리 다시 그리기도 같은 함수)
{
  const s = readFileSync(new URL('../video/make-shorts.mjs', import.meta.url), 'utf8');
  const e = readFileSync(new URL('../video/make-evergreen-short.mjs', import.meta.url), 'utf8');
  const uses = (src) => /wordStates\(/.test(src) && /ovWin/.test(src) && /active:/.test(src);
  (uses(s) && (s.match(/renderSceneOverlays\(/g) ?? []).length >= 3) ? ok('[5] make-shorts: 낱말 상태 오버레이·구간 합성·미리 다시 그리기 같은 함수') : bad('[5] make-shorts 연결 안 됨');
  uses(e) ? ok('[5b] make-evergreen-short 도') : bad('[5b] evergreen 연결 안 됨');
}
console.log(fail ? `\n❌ ${fail}개 실패` : '\n✅ 모두 통과');
process.exit(fail ? 1 : 0);
