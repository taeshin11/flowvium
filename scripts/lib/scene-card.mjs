/**
 * scene-card.mjs — 사진을 못 찾은 장면에 깔 글자 카드. 2026-12-24 신설.
 *
 * 왜: 권리 분명한 그림만 쓰면서 사진 없는 장면이 늘었고, 그 자리에 글자 없는 파란 배경이 깔렸다
 *   (I1PqaZK0CYo 26~35초, 약 9초). 그 장면에서 **말하는 문장**을 크게 적는다 — 말에 없는 내용은 더하지 않는다.
 * 적을 문장이 없으면 null — 호출부는 그 회차를 내지 않는다.
 */
const norm = (s) => String(s ?? '').replace(/[^\p{L}\p{N}]/gu, '');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** 카드에 적을 문장(최대 max). 훅과 같은 문장(위 띠에 이미 있다)과 구독 권유는 뺀다. */
export function cardPoints({ say, hook, cta = null }, { max = 3 } = {}) {
  let t = String(say ?? '').replace(/\s+/g, ' ').trim();
  if (cta) t = t.replace(String(cta).replace(/\s+/g, ' ').trim(), ' ').trim();
  const all = t.split(/(?<=[.!?。])\s+/).map((x) => x.trim()).filter((x) => norm(x));
  const rest = all.filter((x) => norm(x) !== norm(hook));
  return (rest.length ? rest : all).slice(0, max).map((x) => x.replace(/\.$/, ''));
}

/** 소재 자리(w×h) 크기의 카드 HTML. 글자는 칸에 들어갈 때까지 줄인다(fit). 문장이 없으면 null. */
export function sceneCardHtml(points, { w, h }) {
  if (!points?.length) return null;
  return `<!doctype html><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:${w}px;height:${h}px;overflow:hidden}
body{background:linear-gradient(150deg,#0b1428,#16305e 55%,#0b1428);color:#f3f7ff;
  font-family:-apple-system,'Apple SD Gothic Neo',Helvetica,sans-serif;display:flex;align-items:center}
#c{width:100%;padding:0 72px;display:flex;flex-direction:column;gap:.7em;font-size:68px;font-weight:800;line-height:1.36;word-break:keep-all;overflow-wrap:anywhere}
#c div{border-left:.14em solid #ffd400;padding-left:.5em}
</style><div id="c">${points.map((p) => `<div>${esc(p)}</div>`).join('')}</div>
<script>{const c=document.getElementById('c');let f=68;while(c.offsetHeight>${h - 80}&&f>34)c.style.fontSize=(f-=2)+'px';}</script>`;
}
