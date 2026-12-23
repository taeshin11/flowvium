/**
 * number-readback.mjs — 대본의 숫자가 소리에서 그대로 들리나. 규칙은 number-readback.test.mjs 머리말.
 */
const D = ['', '일', '이', '삼', '사', '오', '육', '칠', '팔', '구'], U = ['', '십', '백', '천'], B = ['', '만', '억', '조'];
const four = (n) => { let o = ''; for (let i = 3; i >= 0; i--) { const d = Math.floor(n / 10 ** i) % 10; if (d) o += (d === 1 && i ? '' : D[d]) + U[i]; } return o; };
/** "9,114" → 구천백십사 · "4.6" → 사점육 */
export function readNumber(t) {
  const [a, f] = String(t).replace(/,/g, '').split('.'); let n = Number(a), o = '';
  if (!n) o = '영'; else for (let i = 0; n > 0; i++, n = Math.floor(n / 10000)) { const g = n % 10000; if (g) o = (g === 1 && i === 1 ? '' : four(g)) + B[i] + o; }
  return f ? `${o}점${[...f].map((c) => D[+c] || '영').join('')}` : o;
}
const NUM = /\d[\d,]*(?:\.\d+)?/g;
const S = '[일이삼사오육칠팔구십백천만억조영점]';
function runs(text) {   // 숫자 표기는 먼저 읽기로 바꿔 '|' 로 가둔다 — '내렸지만 2020' 의 '만' 이 붙지 않게
  const s = String(text).replace(/유월/g, '6월').replace(/시월/g, '10월').replace(/스무\s*종목/g, '20종목').replace(COMPOUND, (m) => `|${canon(m.replace(/,$/, ''))}|`);
  return s.split('|').flatMap((p) => p.match(new RegExp(`${S}+`, 'g')) ?? []);
}
// 묶인 수(2만 2천 · 8,618억 · 17만 8천)는 한 덩이다. 읽기로 바꾸면 22,000 과 같아진다.
const COMPOUND = /\d[\d,]*(?:\.\d+)?(?:\s?[천만억조](?:\s?\d[\d,]*\s?[천만억조])*)?/g;
const canon = (t) => t.replace(NUM, (m) => readNumber(m.replace(/,$/, ''))).replace(/\s/g, '').replace(/^일(?=[천만]$)/, '');
const phrases = (t) => [...String(t).matchAll(COMPOUND)].map((m) => ({ raw: m[0].replace(/,$/, '').trim(), read: canon(m[0].replace(/,$/, '')) }));
/** 대본(say)의 숫자 중 받아쓴 글(heard)에서 순서대로 찾지 못한 것. */
export function missingNumbers(say, heard) {
  const got = runs(heard); let k = 0; const miss = [];
  for (const { raw, read: want } of phrases(say)) {
    // 받아쓴 한글 수 뒤에 조사 '이'·단위 '일' 이 붙어 한 덩이가 될 수 있다(구천백십사+이던, 이십이+일).
    const same = (g) => g === want || (g.startsWith(want) && /^[이일조]$/.test(g.slice(want.length)));
    // 띄어 적은 한글 수(칠천 삼백 구십칠)는 이어진 덩이 넷까지 붙여 본다.
    let hit = -1; for (let i = k; i < got.length && hit < 0; i++) for (let n = 1; n <= 4 && i + n <= got.length; n++) if (same(got.slice(i, i + n).join(''))) { hit = i + n; break; }
    if (hit < 0) miss.push(raw); else k = hit;
  }
  return miss;
}
/** 받아쓴 글에 **숫자로** 적혔는데 대본에 없는 것(더 읽은 숫자). 한글로만 적힌 짧은 수는 조사와 헷갈려 보지 않는다. */
export function extraNumbers(say, heard) {
  const left = phrases(say).map((x) => x.read);
  return phrases(heard).filter((x) => { const i = left.indexOf(x.read); if (i >= 0) { left.splice(i, 1); return false; } return true; }).map((x) => x.raw.replace(/,(?=\d{3})/g, ''));
}
