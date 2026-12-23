/**
 * yoy.mjs — 1년 전 **같은 달**과 견준 상승률. 규칙은 scripts/lib/yoy.test.mjs.
 *   공식 지수에는 빈 달이 있다(2025-10). '13칸 앞' 이나 '바로 앞 칸' 으로 견주면 한 달 밀린 값이 나온다 — 달 이름으로만 찾는다.
 * @param {{date:string, value:number}[]} rows 오래된 것부터
 * @returns {{value:number, previous:number|null, previousDate:string|null, date:string}|null}
 *   previous = 견줄 수 있는 가장 가까운 앞 달의 상승률(바로 앞 달이 아닐 수 있다 — previousDate 를 볼 것)
 */
export function yoyPair(rows) {
  const at = new Map((rows ?? []).map((r) => [r.date.slice(0, 7), r.value]));
  const yoy = (d) => { const a = at.get(`${Number(d.slice(0, 4)) - 1}${d.slice(4)}`); return a ? Math.round((at.get(d) / a - 1) * 1e4) / 100 : null; };
  const months = [...at.keys()].sort(); const last = months.at(-1); if (!last) return null;
  const value = yoy(last); if (value == null) return null;
  const prev = months.slice(0, -1).reverse().find((m) => yoy(m) != null) ?? null;
  return { value, previous: prev ? yoy(prev) : null, previousDate: prev, date: rows.at(-1).date };
}
