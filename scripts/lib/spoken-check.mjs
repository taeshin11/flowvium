/**
 * spoken-check.mjs — 완성된 말이 대본과 같은지(숫자·이름·빠진 문장), 자막이 그 말과 같은 때 뜨는지. 근거 spoken-check.test.mjs 머리말.
 */
import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { tmpdir } from 'os';
import { ROOT } from './project-root.mjs';
import { meloPythonPath } from './tts-korean.mjs';
import { sentenceScore, SENTENCE_MIN, editDistance } from './ear-check.mjs';
import { missingNumbers, extraNumbers } from './number-readback.mjs';

export const CAPTION_MAX_SEC = 0.6;      // 자막 하나가 이보다 어긋나면 눈에 띈다
export const CAPTION_MEDIAN_SEC = 0.3;   // 전체가 밀린 경우
const flat = (s) => String(s ?? '').replace(/[^0-9A-Za-z가-힣]/g, '').toLowerCase();
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

/** 이름이 들렸나 — 네 글자마다 한 글자까지 다르게 적힌 것은 같은 말로 본다(받아쓰기 표기 차이). */
export function nameHeard(name, heard) {
  const n = flat(name), h = flat(heard), slack = Math.floor(n.length / 4);
  for (let L = Math.max(1, n.length - slack); L <= n.length + slack; L++) for (let i = 0; i + L <= h.length; i++) if (editDistance(n, h.slice(i, i + L)) <= slack) return true;
  return false;
}

/** 대본 문장마다 받아쓴 말 어딘가에 그 문장이 있나(가장 닮은 자리의 점수). */
export function missingSentences(say, heard) {
  const h = flat(heard);
  return String(say).split(/(?<=[.!?])\s+/).filter((s) => flat(s).length >= 4).filter((s) => {
    const n = flat(s); let best = 0;
    for (let i = 0; i < Math.max(1, h.length); i++) for (const L of [n.length, Math.round(n.length * 0.8), Math.round(n.length * 1.2)]) best = Math.max(best, sentenceScore(n, h.slice(i, i + L)));
    return best < 0.6;
  });
}

const OPPOSITE = [['매수', '매도'], ['올랐', '내렸'], ['상승', '하락'], ['늘었', '줄었'], ['흑자', '적자']];
/** 뜻이 반대로 들린 말 — 대본의 말이 줄고 반대말이 늘었을 때만. */
export function flipped(say, heard) {
  const n = (t, w) => flat(t).split(w).length - 1, out = [];
  for (const p of OPPOSITE) for (const [a, b] of [p, [...p].reverse()]) if (n(heard, a) < n(say, a) && n(heard, b) > n(say, b)) out.push(`${a}→${b}`);
  return out;
}

/** 들은 결과로 어긋난 것들을 돌려준다(없으면 []). items: [{ say, names? }], ears: ear_words.py 출력. */
export function judgeSpoken(items, ears) {
  const bad = [], gaps = []; let seen = 0, total = 0;
  items.forEach((it, i) => {
    const e = ears[i], at = `${i + 1}번`;
    const lost = missingSentences(it.say, e.heard); if (lost.length) bad.push(`${at} 빠진 문장 "${lost[0].slice(0, 24)}"`);
    const sc = sentenceScore(it.say, e.heard); if (sc < SENTENCE_MIN) bad.push(`${at} 대본과 다르게 들림(${sc.toFixed(2)})`);
    const miss = missingNumbers(it.say, e.heard), extra = extraNumbers(it.say, e.heard);
    if (miss.length) bad.push(`${at} 숫자 안 들림 ${miss.join('·')}`); if (extra.length) bad.push(`${at} 숫자 더 들림 ${extra.join('·')}`);
    for (const f of flipped(it.say, e.heard)) bad.push(`${at} 반대말로 들림 ${f}`);
    for (const n of it.names ?? []) if (it.say.includes(n) && !nameHeard(n, e.heard)) bad.push(`${at} 이름 안 들림 ${n}`);
    for (const c of e.cues) { total++; if (c.heardAt == null) continue; seen++; const d = c.start - c.heardAt; gaps.push(d); if (Math.abs(d) > CAPTION_MAX_SEC) bad.push(`${at} 자막 "${c.text.slice(0, 12)}" ${d > 0 ? '늦음' : '이름'} ${Math.abs(d).toFixed(2)}초`); }
  });
  if (seen < total / 2) bad.push(`자막 ${total}개 중 ${seen}개만 견줄 수 있었다`);
  const m = median(gaps); if (Math.abs(m) > CAPTION_MEDIAN_SEC) bad.push(`자막이 전체로 ${m.toFixed(2)}초 밀렸다`);
  return { bad, seen, total, median: m, max: gaps.length ? Math.max(...gaps.map(Math.abs)) : 0 };
}

/** scenes: [{ audio, say, cues:[{text,start,end}], names? }] — 실제로 듣는다. 못 들으면 던진다(확인 못 한 편은 쓰지 않는다). */
export function checkSpoken(scenes) {
  const d = mkdtempSync(join(tmpdir(), 'spoken-'));
  try {
    writeFileSync(join(d, 'in.json'), JSON.stringify(scenes.map((s) => ({ path: s.audio, say: s.say, cues: s.cues.map(({ text, start, end }) => ({ text, start, end })) }))));
    execFileSync(meloPythonPath(), [resolve(ROOT, 'scripts/tts/ear_words.py'), join(d, 'in.json'), join(d, 'out.json')], { timeout: 10 * 60_000, stdio: ['ignore', 'ignore', 'pipe'] });
    const ears = JSON.parse(readFileSync(join(d, 'out.json'), 'utf8'));
    return { ...judgeSpoken(scenes, ears), ears };
  } finally { rmSync(d, { recursive: true, force: true }); }
}
