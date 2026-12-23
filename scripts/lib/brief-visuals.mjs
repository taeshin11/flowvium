/**
 * brief-visuals.mjs — 증시 요약에서 사진이 없는 장의 화면. 문장(숫자 강조) + 그 문장이 말하는 종목의 1개월 그래프.
 *   왜: 12/23 기사 사진을 안 쓰자 이야기 장 100초가 검은 바탕에 종목 이름만 남았다. 틀린 그림도 빈 화면도 안 된다 — 실제 시세를 그린다.
 *   종목은 네이버 자동완성의 **이름 완전 일치**만. 두 글자 이름(대상·동서…)은 보통말과 겹치고, 증권사는 의견을 낸 곳일 때가 많아 장 제목에 있을 때만.
 */
export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const norm = (s) => String(s).replace(/\s+/g, '').toLowerCase();
const PART = /(에서는|에서|에게|으로|까지|부터|이라며|은|는|이|가|을|를|와|과|의|도|에|로|만)$/;

/** 문장·제목에서 종목 이름일 수 있는 토막(앞에서부터, 겹침 없이). */
export function nameCandidates(text) {
  const out = []; let topic = false;   // 앞에 다른 주어(은·는)가 있으면 '의·에·을' 붙은 이름은 까닭·대상일 뿐이다
  for (const raw of String(text).split(/[\s·,()'"‘’“”…]+/)) {
    const w = raw.replace(/[.?!]+$/, ''); if (!/[가-힣A-Za-z]/.test(w) || /^[\d.,+\-]+/.test(w)) continue;
    if (topic && /(의|에|에서|로|으로|을|를)$/.test(w)) continue; if (/(은|는)$/.test(w)) topic = true;
    for (const x of [w, w.replace(PART, '')]) if (x.length >= 2 && !out.includes(x)) out.push(x);
  }
  return out;
}
/** 자동완성 응답에서 이름이 똑같은 주식 하나. */
export function exactStock(name, json) {
  const hit = (json?.items ?? []).find((i) => i.category === 'stock' && norm(i.name) === norm(name)); if (!hit) return null;
  return { name: hit.name, code: hit.reutersCode ?? hit.code, foreign: hit.nationCode !== 'KOR', nation: hit.nationCode, ...(hit.nationCode === 'KOR' ? { market: hit.typeCode } : {}) };
}
/** 한국 종목의 야후 기호. 네이버 일별 '종가' 는 저녁 거래 값으로 바뀌어 기사(정규장 종가)와 어긋난다(12/23 삼성전자 180,800 vs 181,100). */
export const yahooSymbol = (s) => (s.nation === 'KOR' && /^\d{6}$/.test(s.code) && /^KOS(PI|DAQ)$/.test(s.market) ? `${s.code}.${s.market === 'KOSPI' ? 'KS' : 'KQ'}` : null);
/** 야후 일별 → 네이버 일별과 같은 꼴(현지 날짜). 빈 날은 건너뛴다. */
export function yahooDaily(j) {
  const r = j?.chart?.result?.[0], off = Number(r?.meta?.gmtoffset ?? 0), c = r?.indicators?.quote?.[0]?.close ?? [];
  return (r?.timestamp ?? []).map((t, i) => ({ localDate: new Date((t + off) * 1000).toISOString().slice(0, 10).replace(/-/g, ''), closePrice: c[i] })).filter((x) => Number(x.closePrice) > 0);
}
/** 이 이름으로 그래프를 붙여도 되나. */
export function nameOk(name, heading) {
  const inHead = nameCandidates(heading).some((h) => norm(h) === norm(name));
  return inHead || (name.length >= 3 && !/(증권|투자|자산운용)$/.test(name));
}
const day8 = (ms) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');
export const chartUrl = (kind, code, foreign, nowMs) => `https://api.stock.naver.com/chart/${foreign ? 'foreign' : 'domestic'}/${kind}/${encodeURIComponent(code)}/day?startDateTime=${day8(nowMs - 31 * 864e5)}0000&endDateTime=${day8(nowMs)}2359`;
/** 일별 종가. lastDay 뒤의 줄은 버린다(다룬 장보다 새 값이 섞이지 않게). 5일 미만이면 null(막 상장한 종목). */
export function parseSeries(rows, lastDay) {
  const last = String(lastDay).replace(/-/g, '');
  const s = (Array.isArray(rows) ? rows : []).filter((r) => /^\d{8}$/.test(r?.localDate) && r.localDate <= last && Number(r.closePrice) > 0).map((r) => ({ d: r.localDate, v: Number(r.closePrice) })).sort((a, b) => a.d.localeCompare(b.d));
  return s.length >= 5 ? s : null;
}
/** 문장마다 그릴 종목. 문장에 이름이 있으면 그 종목, 없으면 장 제목의 종목, 그래도 없으면 null.
 *  앞 문장 종목을 이어 쓰지 않는다 — 시험판에서 '비트코인은 6% 급등' 옆에 앤트로픽, '희토류주 급등' 옆에 내리는 AXT 가 떴다. */
export async function chapterCharts(chapter, { lookup, series }) {
  const out = [];
  const find = async (text) => { for (const n of nameCandidates(text)) { if (!nameOk(n, chapter.heading)) continue; const s = await lookup(n); if (!s) continue; const pts = await series(s); if (pts) return { ...s, pts }; } return null; };
  const head = await find(chapter.heading);
  for (const s of chapter.sentences) { out.push(await find(s.replace(/\S+\s*(?:ADR|DR)(?![A-Za-z])\S*/g, ' ')) ?? head); }
  return out;
}
/** 시장 장 문장의 지수: 문장에서 먼저 말한 지수, 없으면 그날 가장 크게 움직인 지수. */
export function indexFor(sentence, quotes, fallback) {
  const at = (q) => String(sentence).replace(/\s+/g, '').indexOf(q.name.replace(/\s+/g, ''));
  return quotes.filter((q) => at(q) >= 0).sort((a, b) => at(a) - at(b))[0] ?? fallback;
}
/** 그래프 끝을 지수판과 같은 값으로 — 몇십 초 차이로 두 화면의 숫자가 달라지지 않게. */
export const pinLast = (pts, day, close) => (pts.at(-1).d === String(day).replace(/-/g, '') ? [...pts.slice(0, -1), { ...pts.at(-1), v: close }] : pts);
// 야후는 긴 크롬 UA 를 429 로 거절한다(yahoo-headers.test) — 짧은 UA 로 묻는다.
const YH = { '.INX': '^GSPC', '.IXIC': '^IXIC', '.DJI': '^DJI', '.SOX': '^SOX' };
/** 야후 5분 값 → 네이버 분 값과 같은 꼴(현지 날짜). 미국 지수는 네이버에 분 단위가 없다. */
export function yahooRows(j) {
  const r = j?.chart?.result?.[0], off = Number(r?.meta?.gmtoffset ?? 0), c = r?.indicators?.quote?.[0]?.close ?? [];
  return (r?.timestamp ?? []).map((t, i) => ({ localDateTime: new Date((t + off) * 1000).toISOString().slice(0, 19).replace(/\D/g, ''), currentPrice: c[i] })).filter((x) => Number(x.currentPrice) > 0);
}
/** 하루 흐름: 전날 종가에서 시작해 지금 값으로 끝난다 — 오른 날은 오르고 내린 날은 내린다. 분 단위 값이 모자라면 null. */
export function parseIntraday(rows, day, close, pct) {
  const d = String(day).replace(/-/g, ''); const v = (Array.isArray(rows) ? rows : []).filter((r) => String(r?.localDateTime).startsWith(d) && Number(r.currentPrice) > 0).map((r) => Number(r.currentPrice));
  if (v.length < 30 || !Number.isFinite(pct)) return null; const step = Math.max(1, Math.floor(v.length / 60));
  return [close / (1 + pct / 100), ...v.filter((_, i) => i % step === 0), close].map((x) => ({ d, v: x }));
}
const UNIT = '(?:%p?|퍼센트|조\\s?\\d[\\d,]*억\\s?원|조원|억원|만원|원|달러|배|대 1|포인트|만\\s?\\d[\\d,]*명|만명|명|bp|위)';
const NUM = new RegExp(`[+\\-]?\\d[\\d,]*(?:\\.\\d+)?\\s?${UNIT}`, 'g');
/** 숫자만 노랑. 색으로 오르내림을 말하지 않는다 — 문장 뜻을 잘못 짚을 수 있다. */
export function highlight(text) {
  let o = '', at = 0; for (const m of String(text).matchAll(NUM)) { o += esc(text.slice(at, m.index)) + `<b>${esc(m[0])}</b>`; at = m.index + m[0].length; } return o + esc(String(text).slice(at));
}
const md = (d) => `${Number(d.slice(4, 6))}/${Number(d.slice(6))}`;
const CUR = { USA: '$', HKG: 'HK$' };
const two = (v) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const priceText = (c, v) => (c.index ? two(v) : c.nation === 'KOR' ? `${Math.round(v).toLocaleString('en-US')}원` : CUR[c.nation] ? CUR[c.nation] + two(v) : '');
/** 썸네일 오른쪽: 하루 흐름을 못 받았을 때 — 이미 받은 지수 등락을 그대로. */
export const moversHtml = (quotes) => quotes.slice(0, 4).map((q) => `<div style="margin-bottom:34px"><div style="font-size:38px;font-weight:800;color:#cbd5e1;white-space:nowrap">${esc(q.name)}</div><div style="font-size:68px;font-weight:900;line-height:1.1;color:${q.pct > 0 ? '#ff4d4f' : q.pct < 0 ? '#5b9bff' : '#fff'}">${q.pct > 0 ? '▲ ' : q.pct < 0 ? '▼ ' : ''}${Math.abs(q.pct).toFixed(2)}%</div></div>`).join('');
/** 선 그래프 SVG. 색은 그 기간 첫날보다 높으면 빨강, 낮으면 파랑(한국 관례). */
export function lineSvg(pts, { w, h, pad = 24, stroke = 7, dot = true } = {}) {
  const v = pts.map((p) => p.v), lo = Math.min(...v), hi = Math.max(...v), k = hi - lo || 1; const X = (i) => pad + (i / (pts.length - 1)) * (w - pad * 2), Y = (x) => pad + (1 - (x - lo) / k) * (h - pad * 2);
  const c = v.at(-1) >= v[0] ? '#ff4d4f' : '#3b82f6', L = pts.map((p, i) => `${X(i).toFixed(1)},${Y(p.v).toFixed(1)}`).join(' ');
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><polygon points="${pad},${h} ${L} ${w - pad},${h}" fill="${c}" opacity=".16"/><polyline points="${L}" fill="none" stroke="${c}" stroke-width="${stroke}" stroke-linejoin="round" stroke-linecap="round"/>${dot ? `<circle cx="${X(pts.length - 1)}" cy="${Y(v.at(-1))}" r="${stroke * 1.9}" fill="#fff"/>` : ''}</svg>`;
}
/** 문장 + 그래프 카드(1920×1080). chart 가 없으면 문장만 넓게. */
export function factHtml({ heading, sentence, chart, live, base, brand }) {
  const c = chart, lastD = c?.pts.at(-1).d;
  return `<!doctype html><meta charset="utf-8"><style>${base}body{background:#0b1220;color:#fff}.top{position:absolute;left:0;right:0;top:0;height:14px;background:${brand}}
.tag{position:absolute;left:110px;top:84px;font-size:46px;font-weight:900;color:#8FB8D8}.s{position:absolute;left:110px;top:190px;height:760px;width:${c ? 820 : 1660}px;display:flex;align-items:center}
.s p{font-size:${c ? 70 : 84}px;font-weight:800;line-height:1.42;word-break:keep-all}.s b{color:#FFD400;font-weight:900;white-space:nowrap}
.c{position:absolute;left:1010px;top:190px;width:800px;height:760px;background:#111c30;border-radius:28px;padding:44px}.cn{font-size:50px;font-weight:900;white-space:nowrap}.cv{font-size:76px;font-weight:900;margin-top:6px;font-variant-numeric:tabular-nums;white-space:nowrap}
.cd{font-size:32px;color:#a9bad2;font-weight:700;margin-top:4px}.g{position:absolute;left:44px;bottom:84px}.x{position:absolute;left:68px;right:68px;bottom:34px;display:flex;justify-content:space-between;font-size:32px;color:#a9bad2;font-weight:700}</style>
<div class="top"></div><div class="tag">${esc(heading)}</div><div class="s"><p>${highlight(sentence)}</p></div>${c ? `<div class="c"><div class="cn">${esc(c.name)}</div><div class="cv">${esc(priceText(c, c.pts.at(-1).v))}</div><div class="cd">${md(lastD)} ${live ? '장중' : '종가'} · 최근 1개월</div><div class="g">${lineSvg(c.pts, { w: 712, h: 400 })}</div><div class="x"><span>${md(c.pts[0].d)}</span><span>${md(lastD)}</span></div></div>` : ''}`;
}
/** 네이버에서 찾고 받아 오는 짝. 실패는 null 로 돌리고 이유를 남긴다 — 그 문장은 글 카드로 간다. */
export function naverSource({ ua, lastDay, nowMs = Date.now(), log = () => {} }) {
  const names = new Map(), ser = new Map(); const get = async (u, agent = ua) => { const r = await fetch(u, { headers: { 'User-Agent': agent }, signal: AbortSignal.timeout(10_000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
  const once = (map, key, fn) => { if (!map.has(key)) map.set(key, fn().catch((e) => { log(`[그래프] ${key} 못 받음 — ${String(e.message).slice(0, 80)}`); return null; })); return map.get(key); };
  return {
    lookup: (n) => once(names, n, async () => exactStock(n, await get(`https://ac.stock.naver.com/ac?q=${encodeURIComponent(n)}&target=stock`))),
    series: (s) => once(ser, s.code, async () => {
      if (s.nation !== 'KOR') return parseSeries(await get(chartUrl('item', s.code, s.foreign, nowMs)), lastDay);
      const y = yahooSymbol(s); if (!y) return null;
      return parseSeries(yahooDaily(await get(`https://query1.finance.yahoo.com/v8/finance/chart/${y}?interval=1d&range=1mo`, 'Mozilla/5.0')), lastDay);
    }),
    intraday: async (q, day) => { const d = String(day).replace(/-/g, ''); try { if (YH[q.code]) return parseIntraday(yahooRows(await get(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(YH[q.code])}?interval=5m&range=5d`, 'Mozilla/5.0')), day, q.close, q.pct); return parseIntraday(await get(`https://api.stock.naver.com/chart/${q.code.startsWith('.') ? 'foreign' : 'domestic'}/index/${q.code}/minute?startDateTime=${d}0000&endDateTime=${d}2359`), day, q.close, q.pct); } catch (e) { log(`[그래프] ${q.name} 하루 흐름 못 받음 — ${String(e.message).slice(0, 80)}`); return null; } },
    index: (code, name) => once(ser, code, async () => { const pts = parseSeries(await get(chartUrl('index', code, code.startsWith('.'), nowMs)), lastDay); return pts ? { name, code, index: true, pts } : null; }),
  };
}
