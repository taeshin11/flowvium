/**
 * index-change.mjs — 지수의 지금 값과 하루 변화(%). 까닭·시험은 index-change.test.mjs.
 *   한국 지수는 네이버(거래소 공식 종가), 나머지는 Yahoo. 바로 앞 거래일 값을 모르면 변화는 null — 더 앞 날과 비교하지 않는다.
 */
const NAVER = { '^KS11': 'KOSPI', '^KQ11': 'KOSDAQ' };
const num = (s) => Number(String(s ?? '').replace(/,/g, ''));

/** 네이버 일별 지수(최근이 앞). */
export function fromNaver(rows) {
  const [a, b] = Array.isArray(rows) ? rows : [];
  const cur = num(a?.closePrice), prev = num(b?.closePrice);
  if (!(cur > 0)) return null;
  return { cur, chgPct: prev > 0 ? (cur / prev - 1) * 100 : null };
}

/** Yahoo chart result. 5일 봉의 마지막이 오늘이면 그 앞 봉, 아니면 마지막 봉이 전일이다. 그 봉이 비었으면 변화를 모른다. */
export function fromYahoo(r) {
  const ts = r?.timestamp ?? [], close = r?.indicators?.quote?.[0]?.close ?? [];
  if (!ts.length) return null;
  const off = r.meta?.gmtoffset ?? 0, dayOf = (sec) => Math.floor((sec + off) / 86400);
  const live = r.meta?.regularMarketPrice, last = close.findLast((c) => c > 0);
  const cur = live > 0 ? live : last;
  if (!(cur > 0)) return null;
  const today = dayOf(r.meta?.regularMarketTime ?? ts.at(-1));
  const i = ts.findLastIndex((t) => dayOf(t) < today);
  const prev = i >= 0 ? close[i] : null;
  return { cur, chgPct: prev > 0 ? (cur / prev - 1) * 100 : null };
}

const getJson = async (url) => {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

/** @returns {Promise<{cur:number, chgPct:number|null}|null>} */
export async function indexChange(sym) {
  if (NAVER[sym]) {
    try { const n = fromNaver(await getJson(`https://m.stock.naver.com/api/index/${NAVER[sym]}/price?pageSize=2&page=1`)); if (n) return n; }
    catch (e) { console.warn(`  [index-change] 네이버 ${NAVER[sym]} 실패(${e?.cause?.code ?? e?.message}) — Yahoo 로`); }
  }
  try { return fromYahoo((await getJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=5d`))?.chart?.result?.[0]); }
  catch (e) { console.warn(`  [index-change] Yahoo ${sym} 실패(${e?.cause?.code ?? e?.message})`); return null; }
}
