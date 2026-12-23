import { FOMC_DECISIONS, shiftDay } from '../lib/fomc-dates.mjs';
import { releases2027 } from '../lib/us-releases.mjs';

export type EventImpact = 'high' | 'medium' | 'low';

export interface EconEvent {
  date: string;
  time?: string;
  title: string;
  titleKo: string;
  category: string;
  impact: EventImpact;
  note?: string;
  noteKo?: string;
}

// 연준 회의는 공식 일정 한 파일에서 만든다(lib/fomc-dates) — 여기 적어 둔 2027 날짜가 공식과 달랐다(2026-12-23).
const FOMC_EVENTS: EconEvent[] = FOMC_DECISIONS.flatMap(({ date, sep }): EconEvent[] => [
  { date: shiftDay(date, -1), time: 'All day', title: 'FOMC Meeting Day 1', titleKo: 'FOMC 1일차', category: 'Fed', impact: 'high' },
  { date, time: '14:00 ET', title: `FOMC Rate Decision${sep ? ' + SEP/Dot Plot' : ''}`, titleKo: `FOMC 금리 결정${sep ? ' + 점도표' : ''}`, category: 'Fed', impact: 'high' },
]);

// 2027 지표 발표는 공식 표에서 만든다(lib/us-releases) — 적어 둔 날짜 11개가 공식과 달랐다(2026-12-23). 자료는 앞 달 것이다.
const MONTHS = ['December', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November'];
const monthly = (id: 'jobs' | 'cpi' | 'ppi' | 'pce' | 'retail', title: string, titleKo: string, category: string, impact: EventImpact): EconEvent[] =>
  releases2027(id).map((date, i) => ({ date, time: '08:30 ET', title: `${MONTHS[i]} ${title}`, titleKo: `${i || 12}월 ${titleKo}`, category, impact }));
const GDP_STAGE = [['Advance', '속보치', 'high'], ['2nd Estimate', '2차 추정치', 'medium'], ['3rd Estimate', '확정치', 'low']] as const;
const EVENTS_2027: EconEvent[] = [
  ...monthly('jobs', 'Jobs Report (NFP)', '고용지표', 'Jobs', 'high'),
  ...monthly('cpi', 'CPI Inflation', 'CPI 소비자물가', 'CPI', 'high'),
  ...monthly('ppi', 'PPI Producer Prices', 'PPI 생산자물가', 'PPI', 'medium'),
  ...monthly('pce', 'PCE Price Index', 'PCE 물가', 'PCE', 'high'),
  ...monthly('retail', 'Retail Sales', '소매판매', 'Retail', 'medium'),
  ...releases2027('gdp').map((date, i): EconEvent => {
    const q = Math.floor(i / 3) || 4, y = i < 3 ? 2026 : 2027, [en, ko, impact] = GDP_STAGE[i % 3];
    return { date, time: '08:30 ET', title: `Q${q} ${y} GDP (${en})`, titleKo: `${y}년 ${q}분기 GDP ${ko}`, category: 'GDP', impact };
  }),
];

// Static fallback economic calendar for major US macro events.
// Annual update: refresh after Fed/BLS/BEA/Census publish official next-year calendars.
export const ECON_EVENTS: EconEvent[] = [
  ...FOMC_EVENTS,
  ...EVENTS_2027,

  { date: '2026-04-30', time: '08:30 ET', title: 'Q1 2026 GDP (Advance)', titleKo: '2026년 1분기 GDP 속보치', category: 'GDP', impact: 'high' },
  { date: '2026-05-28', time: '08:30 ET', title: 'Q1 2026 GDP (2nd Estimate)', titleKo: '2026년 1분기 GDP 2차 추정치', category: 'GDP', impact: 'medium' },
  { date: '2026-06-25', time: '08:30 ET', title: 'Q1 2026 GDP (3rd Estimate)', titleKo: '2026년 1분기 GDP 확정치', category: 'GDP', impact: 'low' },
  { date: '2026-07-30', time: '08:30 ET', title: 'Q2 2026 GDP (Advance)', titleKo: '2026년 2분기 GDP 속보치', category: 'GDP', impact: 'high' },
  { date: '2026-10-29', time: '08:30 ET', title: 'Q3 2026 GDP (Advance)', titleKo: '2026년 3분기 GDP 속보치', category: 'GDP', impact: 'high' },

  { date: '2026-05-01', time: '08:30 ET', title: 'April Jobs Report (NFP)', titleKo: '4월 고용지표 (비농업 고용)', category: 'Jobs', impact: 'high', note: 'First Friday rule; key market mover', noteKo: '첫 금요일 발표, 핵심 시장 변수' },
  { date: '2026-06-05', time: '08:30 ET', title: 'May Jobs Report (NFP)', titleKo: '5월 고용지표', category: 'Jobs', impact: 'high' },
  { date: '2026-07-02', time: '08:30 ET', title: 'June Jobs Report (NFP)', titleKo: '6월 고용지표', category: 'Jobs', impact: 'high' },
  { date: '2026-08-07', time: '08:30 ET', title: 'July Jobs Report (NFP)', titleKo: '7월 고용지표', category: 'Jobs', impact: 'high' },
  { date: '2026-09-04', time: '08:30 ET', title: 'August Jobs Report (NFP)', titleKo: '8월 고용지표', category: 'Jobs', impact: 'high' },
  { date: '2026-10-02', time: '08:30 ET', title: 'September Jobs Report (NFP)', titleKo: '9월 고용지표', category: 'Jobs', impact: 'high' },
  { date: '2026-11-06', time: '08:30 ET', title: 'October Jobs Report (NFP)', titleKo: '10월 고용지표', category: 'Jobs', impact: 'high' },
  { date: '2026-12-04', time: '08:30 ET', title: 'November Jobs Report (NFP)', titleKo: '11월 고용지표', category: 'Jobs', impact: 'high' },

  { date: '2026-05-13', time: '08:30 ET', title: 'April CPI Inflation', titleKo: '4월 CPI 소비자물가', category: 'CPI', impact: 'high' },
  { date: '2026-06-10', time: '08:30 ET', title: 'May CPI Inflation', titleKo: '5월 CPI 소비자물가', category: 'CPI', impact: 'high' },
  { date: '2026-07-15', time: '08:30 ET', title: 'June CPI Inflation', titleKo: '6월 CPI 소비자물가', category: 'CPI', impact: 'high' },
  { date: '2026-08-12', time: '08:30 ET', title: 'July CPI Inflation', titleKo: '7월 CPI 소비자물가', category: 'CPI', impact: 'high' },

  { date: '2026-05-14', time: '08:30 ET', title: 'April PPI Producer Prices', titleKo: '4월 PPI 생산자물가', category: 'PPI', impact: 'medium' },
  { date: '2026-06-11', time: '08:30 ET', title: 'May PPI Producer Prices', titleKo: '5월 PPI 생산자물가', category: 'PPI', impact: 'medium' },
  { date: '2026-07-14', time: '08:30 ET', title: 'June PPI Producer Prices', titleKo: '6월 PPI 생산자물가', category: 'PPI', impact: 'medium' },

  { date: '2026-04-30', time: '08:30 ET', title: 'March PCE Price Index', titleKo: '3월 PCE 물가', category: 'PCE', impact: 'high' },
  { date: '2026-05-29', time: '08:30 ET', title: 'April PCE Price Index', titleKo: '4월 PCE 물가', category: 'PCE', impact: 'high' },
  { date: '2026-06-26', time: '08:30 ET', title: 'May PCE Price Index', titleKo: '5월 PCE 물가', category: 'PCE', impact: 'high' },
  { date: '2026-07-31', time: '08:30 ET', title: 'June PCE Price Index', titleKo: '6월 PCE 물가', category: 'PCE', impact: 'high' },

  { date: '2026-05-01', time: '10:00 ET', title: 'ISM Manufacturing PMI', titleKo: 'ISM 제조업 PMI', category: 'PMI', impact: 'medium' },
  { date: '2026-05-05', time: '10:00 ET', title: 'ISM Services PMI', titleKo: 'ISM 서비스업 PMI', category: 'PMI', impact: 'medium' },
  { date: '2026-06-01', time: '10:00 ET', title: 'ISM Manufacturing PMI', titleKo: 'ISM 제조업 PMI', category: 'PMI', impact: 'medium' },

  { date: '2026-05-15', time: '08:30 ET', title: 'April Retail Sales', titleKo: '4월 소매판매', category: 'Retail', impact: 'medium' },
  { date: '2026-06-16', time: '08:30 ET', title: 'May Retail Sales', titleKo: '5월 소매판매', category: 'Retail', impact: 'medium' },
];

export function getUpcomingEvents(today: Date, limit = 12): EconEvent[] {
  const todayStr = today.toISOString().slice(0, 10);
  return ECON_EVENTS
    .filter(e => e.date >= todayStr)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, limit);
}

export function daysUntil(dateStr: string, today: Date): number {
  const target = new Date(`${dateStr}T00:00:00`);
  const current = new Date(`${today.toISOString().slice(0, 10)}T00:00:00`);
  return Math.ceil((target.getTime() - current.getTime()) / 86400000);
}
