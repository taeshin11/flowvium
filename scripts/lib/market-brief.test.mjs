#!/usr/bin/env node
/**
 * market-brief.test.mjs — 매일 시장 요약 롱폼(make-market-brief)의 순수 규칙. 2026-10-22 신설.
 *
 * 왜(사장님 10/22): "그날의 시장 소식 정리를 롱폼으로 — 아침 7시쯤엔 미국 증시 요약, 미국 장 시작 1시간 전엔 한국장·유럽장 요약.
 *   레퍼런스 https://youtu.be/JXM5LHwISVg (오선의 미국 증시, 구독 123만) 를 차용, 썸네일도."
 *   레퍼런스 실측(yt-dlp 10/22): 1920×1080 · 2분 13초 · 챕터 2개(① 전날 증시 요약 ② 오늘 주요 일정) · 하루 만에 조회 13,012.
 *   구성 = 검은 제목 카드 → 종목·이슈마다 사진 + 낭독 자막 → 일정 화면(시각·국가·지표). 썸네일 = 사진 전면 + 빨간 날짜 띠 + 흰 띠에 검은 큰 질문 + 우상단 채널 배지.
 *
 * 이 채널 롱폼의 과거(같은 자리에서 실패한 것 — 되풀이하지 않으려고 적는다):
 *   매일 '뉴스 총정리'(쇼츠 묶음) 조회 4·0·1, 주 1회 이슈 해설 49h 조회 9(쇼츠 중앙 ~1,000). 둘 다 이미 본 쇼츠의 재탕이었다.
 *   이번 것은 재탕이 아니라 **장 전 시각에 맞춘 새 정보**(전날 마감 숫자 + 오늘 일정)라 자리가 다르다 — 그래도 2주 재서 판정한다.
 *
 * 숫자 출처(10/22 실측으로 정했다):
 *   Yahoo 일봉은 마지막 칸이 비고(^KS11 10/21 종가 null) chartPreviousClose 는 '구간 첫날 전' 종가라(^DJI 51,621 ≠ 전날 52,495) 등락률을 틀리게 낸다.
 *   네이버 지수 API(m.stock.naver.com / api.stock.naver.com)는 거래소 종가·등락률·장 상태·거래 시각을 그대로 준다(코스피 10/21 5,735.66 +3.29% = 연합 기사).
 */
let fail = 0;
const ok = (m) => console.log(`  PASS  ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); fail++; };
const M = await import('./market-brief.mjs');

// [1] 미국 장 시작(뉴욕 09:30)의 한국 시각 — 서머타임이면 22:30, 아니면 23:30. 하드코딩한 시각은 11월에 한 시간 틀린다.
{
  const a = M.usOpenKst('2026-10-22'); const b = M.usOpenKst('2026-11-03');
  (a.hhmm === '22:30' && b.hhmm === '23:30') ? ok('[1] 미국 개장 = 22:30(서머타임) / 23:30(해제 뒤)') : bad(`[1] ${a.hhmm} / ${b.hhmm}`);
  const ms = M.usOpenKst('2026-10-22').ms;
  (new Date(ms).toISOString() === '2026-10-22T13:30:00.000Z') ? ok('[1b] 개장 시각 ms') : bad(`[1b] ${new Date(ms).toISOString()}`);
}
// [2] 네이버 지수 응답 → 이름·종가·등락률·상태·거래일(현지)
{
  const q = M.parseNaverIndex('.DJI', { closePrice: '52,856.09', fluctuationsRatio: '0.69', compareToPreviousClosePrice: '360.21', marketStatus: 'CLOSE', localTradedAt: '2026-10-21T16:36:48-04:00' });
  (q.name === '다우' && q.close === 52856.09 && q.pct === 0.69 && q.closed && q.day === '2026-10-21') ? ok('[2] 네이버 지수 읽기') : bad(`[2] ${JSON.stringify(q)}`);
  const n = M.parseNaverIndex('.DJI', { closePrice: '', fluctuationsRatio: 'x' });
  (n === null) ? ok('[2b] 숫자가 없으면 null(0 으로 채우지 않는다)') : bad(`[2b] ${JSON.stringify(n)}`);
}
// [3] 낭독·화면에 쓸 사실 줄 — 기사와 같은 꼴(쉼표 자리·소수 둘째·부호)로 써서 숫자 관문이 같은 수로 견준다
{
  const f = M.factLine({ name: '나스닥', close: 26702.86, pct: 1.05, change: 277.99 });
  (f === '나스닥 26,702.86 (+1.05%, +277.99)') ? ok('[3] 사실 줄 꼴') : bad(`[3] ${f}`);
  (M.factLine({ name: '코스피', close: 5552.74, pct: -3.73, change: -215.27 }) === '코스피 5,552.74 (-3.73%, -215.27)') ? ok('[3b] 하락 부호') : bad('[3b]');
}
// [4] 판(edition)마다 '그날 장' 이 맞는지 — 휴장·지연이면 만들지 않는다(어제 숫자를 오늘 것처럼 읽지 않는다)
{
  const us = [{ code: '.INX', closed: true, day: '2026-10-21' }, { code: '.IXIC', closed: true, day: '2026-10-21' }, { code: '.DJI', closed: true, day: '2026-10-21' }];
  const r1 = M.sessionCheck('us', us, { nowMs: Date.parse('2026-10-21T22:05:00Z') });   // KST 10/22 07:05
  r1.ok ? ok('[4] 미국판: 전날(뉴욕) 마감 셋 다 있음 → 만든다') : bad(`[4] ${r1.why}`);
  const r2 = M.sessionCheck('us', us.map((x) => ({ ...x, day: '2026-10-20' })), { nowMs: Date.parse('2026-10-21T22:05:00Z') });
  (!r2.ok && /2026-10-21/.test(r2.why)) ? ok('[4b] 미국판: 마감일이 어제가 아니면(휴장) 안 만든다') : bad(`[4b] ${JSON.stringify(r2)}`);
  const r3 = M.sessionCheck('us', us.map((x, i) => (i ? x : { ...x, closed: false })), { nowMs: Date.parse('2026-10-21T22:05:00Z') });
  (!r3.ok) ? ok('[4c] 미국판: 아직 장중인 지수가 있으면 안 만든다') : bad('[4c]');
  const kr = [{ code: 'KOSPI', closed: true, day: '2026-10-22' }, { code: 'KOSDAQ', closed: true, day: '2026-10-22' }];
  const r4 = M.sessionCheck('kreu', kr, { nowMs: Date.parse('2026-10-22T10:35:00Z') });   // KST 19:35
  r4.ok ? ok('[4d] 한국·유럽판: 오늘 한국 마감 → 만든다') : bad(`[4d] ${r4.why}`);
  const r5 = M.sessionCheck('kreu', kr.map((x) => ({ ...x, day: '2026-10-21' })), { nowMs: Date.parse('2026-10-22T10:35:00Z') });
  (!r5.ok) ? ok('[4e] 한국·유럽판: 오늘 한국장이 없었으면(휴장) 안 만든다') : bad('[4e]');
}
// [5] 판마다 돌아도 되는 시각 — 러너가 놓친 잡을 아무 때나 소급 실행한다(cron-runner startupCatchup). 시각이 지난 판은 안 만든다.
{
  const at = (iso) => Date.parse(iso);
  (M.inWindow('us', at('2026-10-21T22:05:00Z')).ok && !M.inWindow('us', at('2026-10-22T05:00:00Z')).ok) ? ok('[5] 미국판은 KST 06:30~11:00 에만') : bad('[5]');
  (M.inWindow('kreu', at('2026-10-22T10:35:00Z')).ok && !M.inWindow('kreu', at('2026-10-22T13:31:00Z')).ok) ? ok('[5b] 한국·유럽판은 KST 18:00 ~ 미국 개장 전에만') : bad('[5b]');
}
// [6] 일정 — 이번 판이 다룰 창(지금 ~ 다음 판) 안의 지표만, 한국 시각으로. 중요도 낮음은 뺀다.
{
  const ev = [
    { title: 'Unemployment Claims', country: 'USD', date: '2026-10-22T08:30:00-04:00', impact: 'Medium', forecast: '200K', previous: '199K' },
    { title: 'Natural Gas Storage', country: 'USD', date: '2026-10-22T10:30:00-04:00', impact: 'Low', forecast: '80B', previous: '67B' },
    { title: 'German Flash Manufacturing PMI', country: 'EUR', date: '2026-10-23T03:30:00-04:00', impact: 'Medium', forecast: '53.5', previous: '53.8' },
    { title: 'CPI y/y', country: 'JPY', date: '2026-10-22T19:30:00-04:00', impact: 'High' },
    { title: 'Bank Holiday', country: 'USD', date: '2026-10-22T00:00:00-04:00', impact: 'Holiday' },
  ];
  const rows = M.calendarRows(ev, { fromMs: Date.parse('2026-10-21T22:00:00Z'), toMs: Date.parse('2026-10-22T22:00:00Z') });
  (rows.length === 1 && rows[0].kst === '21:30' && rows[0].country === '미국' && rows[0].title === 'Unemployment Claims')
    ? ok('[6] 창 안 · 미국·유로 · 중간 이상만, 한국 시각') : bad(`[6] ${JSON.stringify(rows)}`);
}
// [7] 기사 고르기 — 판의 장 마감 기사만(같은 사건 종합판·속보판은 하나로)
{
  const rows = [
    { headline: '뉴욕증시, 스페이스X 호실적에 상승…나스닥 1.1%↑', captured_at: '2026-10-21T20:30:03Z' },
    { headline: '뉴욕증시, 스페이스X 실적에 기술주 강세…나스닥 1.1%↑(종합)', captured_at: '2026-10-21T21:25:00Z' },
    { headline: '스페이스X 호실적에 테슬라 합병설까지…증시 살린 \'머스크 마법\'[뉴욕마감]', captured_at: '2026-10-21T21:15:03Z' },
    { headline: '코스피 3.3% 급등한 5,735 마감…코스닥도 1.4%↑', captured_at: '2026-10-21T06:45:00Z' },
    { headline: '경찰, 천장마감재 붕괴로 노인 부상', captured_at: '2026-10-21T21:00:00Z' },
  ];
  const us = M.pickArticles('us', rows);
  (us.length === 2 && us.every((r) => /뉴욕/.test(r.headline)) && us.some((r) => /종합/.test(r.headline)))
    ? ok('[7] 미국판: 뉴욕 마감 기사, 종합판이 속보판을 대신한다') : bad(`[7] ${us.map((r) => r.headline).join(' / ')}`);
  const kr = M.pickArticles('kreu', rows);
  (kr.length === 1 && /코스피/.test(kr[0].headline)) ? ok('[7b] 한국·유럽판: 코스피 마감 기사만(재료 사건 기사 X)') : bad(`[7b] ${kr.map((r) => r.headline).join(' / ')}`);
}
// [8] 제목 — 사장님 10/23 "너무 오선을 따라한 형태다, 차이를 줘야지". 레퍼런스 머리 【미국 증시 요약】 를 버리고
//   그날 가장 크게 움직인 지수 숫자를 맨 앞에(agy·Claude 검토 일치). 날짜는 **다룬 장의 날짜** — 미국판이 10/23(한국 날짜)로
//   10/22 뉴욕 장을 다뤄 헷갈렸다(Claude 검토). 100자 안.
{
  const move = { text: '반도체 -6.7%' };
  const t = M.briefTitle({ edition: 'us', move, hook: 'AI 투자 불안 다시 커지나', day: '2026-10-22' });
  (t === '반도체 -6.7%, AI 투자 불안 다시 커지나 | 10/22(목) 미국 증시 마감') ? ok('[8] 제목 꼴: 숫자 먼저 · 다룬 장 날짜') : bad(`[8] ${t}`);
  (M.briefTitle({ edition: 'krclose', move, hook: 'x'.repeat(200), day: '2026-10-22' }).length <= 100) ? ok('[8b] 100자 안') : bad('[8b]');
  (!/【|】/.test(M.briefTitle({ edition: 'krmid', move, hook: 'a', day: '2026-10-22' })) && / 한국 증시 오전$/.test(M.briefTitle({ edition: 'krmid', move, hook: 'a', day: '2026-10-22' })))
    ? ok('[8c] 레퍼런스 머리(【】) 없음 · 오전판 꼬리') : bad(`[8c] ${M.briefTitle({ edition: 'krmid', move, hook: 'a', day: '2026-10-22' })}`);
}
// [15] 대표 숫자 — 그 판 지수 중 가장 크게 움직인 것, 짧은 이름 + 소수 첫째 자리(썸네일 8자 안).
{
  const qs = [{ code: '.INX', pct: -1.21 }, { code: '.IXIC', pct: -2.6 }, { code: '.DJI', pct: 0.02 }, { code: '.SOX', pct: -6.72 }];
  const m = M.headlineMove(qs);
  (m.text === '반도체 -6.7%' && m.up === false && m.text.length <= 9) ? ok('[15] 가장 크게 움직인 지수 · 짧은 이름(9자 안 — agy 7~9자·Claude 8자 권고)') : bad(`[15] ${JSON.stringify(m)}`);
  const k = M.headlineMove([{ code: 'KOSPI', pct: 3.29 }, { code: 'KOSDAQ', pct: 1.4 }]);
  (k.text === '코스피 +3.3%' && k.up === true) ? ok('[15b] 오름은 + 부호') : bad(`[15b] ${JSON.stringify(k)}`);
  (M.headlineMove([]) === null) ? ok('[15c] 지수 없으면 null') : bad('[15c]');
  // 썸네일 칩은 화살표(ChatGPT 검토: "나스닥 ▼ 2.60%" 꼴 — 칩 색과 화살표가 방향을 같이 말한다)
  (m.chip === '반도체 ▼6.7%' && k.chip === '코스피 ▲3.3%') ? ok('[15d] 썸네일 칩 화살표') : bad(`[15d] ${m.chip} / ${k.chip}`);
}
// [9] 썸네일 날짜 띠 — 레퍼런스 꼴 "26년 10월 22일 (목)"
{
  (M.thumbDate('2026-10-22') === '26년 10월 22일 (목)') ? ok('[9] 썸네일 날짜 띠') : bad(`[9] ${M.thumbDate('2026-10-22')}`);
}
// [10] 예약 공개 — 한국·유럽판은 보고서(20:00~21:30) 전에 만들어 두고 '미국 개장 1시간 전' 에 공개한다.
//   유튜브 API 는 publishAt 이 있으면 privacyStatus 가 private 여야 한다(공개 시각에 public 으로 바뀐다).
{
  const { uploadRequestBody } = await import('./youtube.mjs');
  const b = uploadRequestBody({ title: 't', privacy: 'public', publishAt: '2026-10-22T12:30:00.000Z' });
  (b.status.privacyStatus === 'private' && b.status.publishAt === '2026-10-22T12:30:00.000Z') ? ok('[10] 예약 공개 = private + publishAt') : bad(`[10] ${JSON.stringify(b.status)}`);
  const c = uploadRequestBody({ title: 't', privacy: 'public' });
  (c.status.privacyStatus === 'public' && !('publishAt' in c.status)) ? ok('[10b] 예약 없으면 그대로') : bad(`[10b] ${JSON.stringify(c.status)}`);
}
// [11] 한국 오전판(krmid)·마감판(krclose) — 사장님 10/23 "한국사람들 점심시간이랑 퇴근시간에 많이 볼 수 있도록 한국장 중간과 끝나고도".
//   오전판은 장중 숫자(아직 안 끝난 장)로 만들고 12:00 KST 에, 마감판은 마감 숫자로 18:00 KST 에 공개한다.
//   기사 시각 실측(10/22 news_archive): 오전장 정리 11:30·11:40, 마감 종합 15:45~16:30.
{
  const at = (iso) => Date.parse(iso);
  const open = [{ code: 'KOSPI', closed: false, day: '2026-10-22' }, { code: 'KOSDAQ', closed: false, day: '2026-10-22' }];
  const shut = open.map((x) => ({ ...x, closed: true }));
  const noon = at('2026-10-22T02:35:00Z');   // KST 11:35
  (M.sessionCheck('krmid', open, { nowMs: noon }).ok && !M.sessionCheck('krmid', shut, { nowMs: noon }).ok)
    ? ok('[11] 오전판: 장중이어야 만든다(마감이면 안 만든다)') : bad('[11]');
  (!M.sessionCheck('krmid', open.map((x) => ({ ...x, day: '2026-10-21' })), { nowMs: noon }).ok) ? ok('[11b] 오전판: 오늘 장이 아니면(휴장) 안 만든다') : bad('[11b]');
  const eve = at('2026-10-22T07:40:00Z');    // KST 16:40
  (M.sessionCheck('krclose', shut, { nowMs: eve }).ok && !M.sessionCheck('krclose', open, { nowMs: eve }).ok)
    ? ok('[11c] 마감판: 마감이어야 만든다') : bad('[11c]');
}
// [12] 시각 창 — 오전판 KST 11:20~13:30, 마감판 16:20~19:30. 창 밖 소급 실행은 거른다.
{
  const at = (iso) => Date.parse(iso);
  (M.inWindow('krmid', at('2026-10-22T02:35:00Z')).ok && !M.inWindow('krmid', at('2026-10-22T00:30:00Z')).ok && !M.inWindow('krmid', at('2026-10-22T04:31:00Z')).ok)
    ? ok('[12] 오전판은 KST 11:20~13:30 에만') : bad('[12]');
  (M.inWindow('krclose', at('2026-10-22T07:40:00Z')).ok && !M.inWindow('krclose', at('2026-10-22T06:00:00Z')).ok && !M.inWindow('krclose', at('2026-10-22T10:31:00Z')).ok)
    ? ok('[12b] 마감판은 KST 16:20~19:30 에만') : bad('[12b]');
}
// [13] 공개 시각 — 오전판 12:00, 마감판 18:00, 한국·유럽판 미국 개장 1시간 전, 미국판은 바로.
{
  const t = (e) => { const ms = M.publishTargetMs(e, '2026-10-22'); return ms === null ? null : new Date(ms).toISOString(); };
  (t('krmid') === '2026-10-22T03:00:00.000Z' && t('krclose') === '2026-10-22T09:00:00.000Z' && t('kreu') === '2026-10-22T12:30:00.000Z' && t('us') === null)
    ? ok('[13] 공개 시각 12:00 · 18:00 · 개장 1시간 전 · 미국판 즉시') : bad(`[13] ${['krmid', 'krclose', 'kreu', 'us'].map(t).join(' ')}`);
}
// [14] 기사 — 오전판은 오전장 기사(마감·속보·스팟 X), 마감판은 마감 기사.
{
  const rows = [
    { headline: '코스피, 2% 넘게 내리며 5,600선 공방…삼전 닉스 3%대 하락', captured_at: '2026-10-22T02:30:00Z' },
    { headline: '코스피, 1.1% 하락 출발후 낙폭 축소 시도…코스닥은 0.9%↓', captured_at: '2026-10-22T00:15:00Z' },
    { headline: '[스팟] 코스피 65.55포인트(1.14%) 내린 5670.11 출발', captured_at: '2026-10-22T00:05:00Z' },
    { headline: '코스피, 3.5% 급락한 5,533…메타 호실적에도 AI 의구심 지속(종합)', captured_at: '2026-10-22T07:30:00Z' },
    { headline: '코스피, 낙폭 키워 3.5% 급락 마감…코스닥도 3.6%↓', captured_at: '2026-10-22T06:45:00Z' },
  ];
  const mid = M.pickArticles('krmid', rows.filter((r) => r.captured_at < '2026-10-22T03:00:00Z'));
  (mid.length >= 1 && mid.every((r) => !/마감|\[스팟\]/.test(r.headline)) && mid.some((r) => /공방/.test(r.headline)))
    ? ok('[14] 오전판: 오전장 기사(스팟 X)') : bad(`[14] ${mid.map((r) => r.headline).join(' / ')}`);
  const cl = M.pickArticles('krclose', rows);
  (cl.length >= 1 && cl.every((r) => /마감|종합/.test(r.headline)) && !cl.some((r) => /출발|공방/.test(r.headline)))
    ? ok('[14b] 마감판: 마감 기사만') : bad(`[14b] ${cl.map((r) => r.headline).join(' / ')}`);
  // 10/21 실측: 아침 08:15 "[마켓뷰] 메타 실적발표 앞두고 뉴욕증시 혼조 마감…코스피 향방은" 이 '마감' 낱말로 마감판에 들어왔다.
  //   한국 마감 기사는 장이 끝난 뒤(KST 15:20~)에 나온 것만 — 한국·유럽판도 같다.
  const pre = { headline: '[마켓뷰] 메타 실적발표 앞두고 뉴욕증시 혼조 마감…코스피 향방은', captured_at: '2026-10-20T23:15:03Z' };
  (!M.pickArticles('krclose', [pre]).length && !M.pickArticles('kreu', [pre]).length) ? ok('[14d] 장 마감 전 기사는 마감판·한국·유럽판에서 뺀다') : bad('[14d]');
  / 한국 증시 오전$/.test(M.briefTitle({ edition: 'krmid', hook: 'a', day: '2026-10-22' })) && / 한국 증시 마감$/.test(M.briefTitle({ edition: 'krclose', hook: 'a', day: '2026-10-22' }))
    ? ok('[14c] 제목 꼬리(오전·마감)') : bad('[14c]');
  // 12/23 실측: 장 마감 기사가 넷 있었는데 제목에 '마감'·'(종합)' 이 없어 하나도 안 잡히고, 새로 상장한 회사 기사만 잡혀 회차를 걸렀다(12/07 도 같다).
  const day = (h, t, d = '2026-12-23') => ({ source: '머니투데이', headline: h, captured_at: `${d}T${t}:00Z` });
  const wrapH = ["외국인 14거래일 만에 '사자'…코스피 5220선 반등", "'14일 만의 외국인 귀환' 코스피, 미국 PCE 발표 주목", "미래기금, 수급·투심 방어?…美반도체 하락에도 코스피 '선방'",
    '양대증시 약세 마감…개인 나홀로 지수방어', '코스피 전날 급등분 대부분 반납…美 대중 수출 규제·외국인 매도', '반도체 수출 호조에 코스피 2.7%↑…5300선 문턱', '코스피, 하루 만에 상승분 반납…"외국인 등 연말 수급 상황 관건"'];
  const notH = ['[특징주] 엠디에스코리아, 코스닥 상장 첫날 28% 상승(종합)', '[특징주] 인터엑스, 코스닥 입성 첫날 58% 급등 마감(종합)', '원/달러 환율, 코스피 반등에 소폭 하락…1,338.9원', 'JP모간 "내년 코스피 7200 전망"…목표치 42% 하향',
    '신한증권, 12월 코스피 4,600∼6,100 전망…"증안펀드, 악순환 멈출 계기"', '대만 증시 5% 급락…엔비디아발 반도체 공급망 불안 확산', '이노보테라퓨틱스 코스닥 상장철회…11월 이후 7번째 상장 철회', "나스닥처럼' 코스닥 분리론 재점화…거래소 개편 재부상",
    '국고채 금리 하락 전환…코스피 급락속 위험회피(종합)', '제논, 코스닥 상장 기자간담회 개최', '국민성장펀드 넘어 \'코스닥펀드\'…K딥테크 불씨를 키워라'];
  const miss = wrapH.filter((h) => !M.pickArticles('krclose', [day(h, '07:20')]).length), wrong = notH.filter((h) => M.pickArticles('krclose', [day(h, '07:20')]).length);
  (!miss.length && !wrong.length) ? ok(`[14e] '마감' 이 없어도 그날 시장 전체를 말하는 기사 ${wrapH.length}개는 잡고, 상장·환율·전망·남의 나라 ${notH.length}개는 뺀다`) : bad(`[14e] 놓침: ${miss.join(' / ')} | 잘못 잡음: ${wrong.join(' / ')}`);
  const mix = M.pickArticles('krclose', [day('코스피, 1% 올라 마감', '07:10'), day('[특징주] 조선주, 강세 마감(종합)', '07:30')]);
  (mix.length === 2 && /^코스피/.test(mix[0].headline)) ? ok('[14f] 시장 전체 기사가 업종 기사보다 앞') : bad(`[14f] ${mix.map((r) => r.headline).join(' / ')}`);
}
// [16] 마감판(18:00)은 유럽 지수 숫자도 싣는다(한국·유럽판을 없애며 — ChatGPT·Claude 검토). 필수는 한국 둘뿐(유럽 휴장이어도 만든다).
{
  const E = M.EDITIONS.krclose;
  (E.indices.includes('.GDAXI') && E.required.join() === 'KOSPI,KOSDAQ') ? ok('[16] 마감판: 유럽 지수 포함 · 필수는 코스피·코스닥') : bad(`[16] ${E.indices} / ${E.required}`);
  (M.kstClock('2026-10-23T11:35:00+02:00') === '18:35' && M.kstClock('2026-10-23T11:34:58+09:00') === '11:34' && M.kstClock(null) === '')
    ? ok('[16b] 장중 시각은 한국 시각으로(유럽 현지 시각을 그대로 쓰지 않는다)') : bad(`[16b] ${M.kstClock('2026-10-23T11:35:00+02:00')}`);
}
// [17] 사진은 한 장(章)만 쓴다 — 10/23 시험 렌더 agy 눈검증: 마감 종합 기사의 트레이더 사진이 반도체·국제유가 장에 모두 떴다
//   (세 장이 같은 마감 기사를 인용). 그 장만을 위해 찾은 사진(forCi)이 먼저, 공용 사진은 처음 인용한 장만. 남는 장은 제목 카드.
{
  const trader = { id: 'trader', doc: 0 }; const meta = { id: 'meta', doc: -1, forCi: 1 }; const oil = { id: 'oil', doc: 3 };
  const allowed = new Map([[1, [trader, meta]], [2, [trader]], [3, [trader, oil]]]);
  const got = M.claimPhotos(allowed, [1, 2, 3]);
  const ids = (ci) => (got.get(ci) ?? []).map((x) => x.id).join(',');
  (ids(1) === 'meta,trader' && ids(2) === '' && ids(3) === 'oil') ? ok('[17] 사진 한 장은 한 장(章)만 · 자기 사진 먼저') : bad(`[17] 1=${ids(1)} 2=${ids(2)} 3=${ids(3)}`);
}
// [18] '오늘 체크' 고르기 — 10/23 오전판 시험 렌더: 프랑스 제조업·서비스업 PMI(같은 16:15)를 둘 다 골라 "같은 시각인 …" 으로 읽었다.
//   한국 시청자에겐 미국 지표가 먼저(중요도 High → 미국 → 이른 시각), 같은 시각·같은 나라는 하나만, 실적은 1곳.
{
  const ev = [
    { ms: 1, impact: 'Medium', country: '유로존', title: 'French Flash Manufacturing PMI' },
    { ms: 1, impact: 'Medium', country: '유로존', title: 'French Flash Services PMI' },
    { ms: 2, impact: 'Medium', country: '유로존', title: 'German Flash Manufacturing PMI' },
    { ms: 5, impact: 'Medium', country: '미국', title: 'Flash Manufacturing PMI' },
    { ms: 5, impact: 'Medium', country: '미국', title: 'Flash Services PMI' },
    { ms: 6, impact: 'High', country: '미국', title: 'UoM Consumer Sentiment' },
  ];
  const got = M.pickCalendar(ev, [{ symbol: 'AXP' }, { symbol: 'X' }]);
  const t = got.map((c) => c.title ?? c.symbol).join(' / ');
  (t === 'Flash Manufacturing PMI / UoM Consumer Sentiment / AXP') ? ok('[18] 오늘 체크: High·미국 먼저, 같은 시각 하나, 시각 순 + 실적 1') : bad(`[18] ${t}`);
  const noEarn = M.pickCalendar(ev, []).map((c) => c.title).join(' / ');
  (noEarn.split(' / ').length === 3) ? ok('[18b] 실적 없으면 지표 3개') : bad(`[18b] ${noEarn}`);
}
// [19] 끝 광고 — 사장님 10/23 "롱폼 맨끝에 플로븀, 에이스비 광고 번갈아 … 쇼츠처럼" · "롱폼에서는 광고 설명 긴버젼으로".
//   올린 롱폼 수로 번갈아(0 → aisvi, 1 → flowvium …). 원하는 파일이 없으면 다른 쪽, 둘 다 없으면 없이.
{
  const h = (n) => Array.from({ length: n }, (_, i) => ({ id: `v${i}` })).concat([{ id: null }]);
  const has = () => true;
  (M.briefPromo(h(0), { exists: has }).name === 'aisvi' && M.briefPromo(h(1), { exists: has }).name === 'flowvium' && M.briefPromo(h(2), { exists: has }).name === 'aisvi')
    ? ok('[19] 올린 수로 번갈아(id 없는 기록은 안 센다)') : bad('[19]');
  const onlyAisvi = (p) => /brief-ad-aisvi/.test(p);
  const f = M.briefPromo(h(1), { exists: onlyAisvi });
  (f.name === 'aisvi' && f.fallback && /brief-ad-aisvi\.mp4$/.test(f.path)) ? ok('[19b] 원하는 광고 없으면 다른 쪽') : bad(`[19b] ${JSON.stringify(f)}`);
  (M.briefPromo(h(0), { exists: () => false }).path === null) ? ok('[19c] 둘 다 없으면 광고 없이') : bad('[19c]');
  // [19d] 2026-10-28 AISVI 광고 새 판 — 끝 광고는 2.5초 카드(make-brief-ads --card <판>), aisvi 차례마다 a→b→c. 판 카드가 없으면 옛 긴 광고.
  const noKak = (p) => !M.AISVI_BRIEF_ADS.includes(p);
  const v = [0, 2, 4, 6].map((n) => M.briefPromo(h(n), { exists: noKak }));
  (v.map((x) => x.version).join('') === 'abca' && v.every((x) => /brief-card-aisvi-[abc]\.mp4$/.test(x.path)))
    ? ok('[19d] aisvi 차례마다 판 카드 a→b→c') : bad(`[19d] ${JSON.stringify(v)}`);
  const old = M.briefPromo(h(0), { exists: (p) => !/brief-card/.test(p) && noKak(p) });
  // [19f] 2026-10-31 사장님(Mac mini2 경유): 한국어 AISVI 광고 교체 — 카톡 무료체험 v16 짧은 판(세로 2.5초)을 가로 화면 가운데에 둔 판.
  //   있으면 aisvi 차례는 그것(판 기호는 설명란 utm 용으로 계속 돈다), flowvium 차례는 그대로.
  const kak = [0, 1, 2].map((n) => M.briefPromo(h(n), { exists: has }));
  (kak[0].path === M.AISVI_BRIEF_AD && kak[0].version === 'a' && kak[2].path === M.AISVI_BRIEF_AD && kak[2].version === 'b' && kak[1].name === 'flowvium')
    ? ok('[19f] 새 AISVI 가로 광고가 있으면 aisvi 차례는 그것 · 판 기호 유지') : bad(`[19f] ${JSON.stringify(kak)}`);
  // [19g] 2026-11-04 사장님(Mac mini2 경유): 롱폼 끝은 v45 원본(17.4초)을 가로 가운데에 둔 판. 들어오기 전엔 v16 유지.
  const v16only = M.briefPromo(h(0), { exists: (p) => !/v45/.test(p) });
  const v45 = M.briefPromo(h(0), { exists: has });
  (M.AISVI_BRIEF_ADS?.[0] === M.AISVI_BRIEF_AD && /kakao-v45\.mp4$/.test(v45.path) && /kakao-v16\.mp4$/.test(v16only.path) && v45.version === 'a')
    ? ok('[19g] 롱폼 aisvi 는 v45 판이 있으면 그것, 없으면 v16') : bad(`[19g] ${JSON.stringify([v16only, v45])}`);
  (/brief-ad-aisvi\.mp4$/.test(old.path) && !old.version) ? ok('[19e] 판 카드가 없으면 옛 긴 광고') : bad(`[19e] ${JSON.stringify(old)}`);
}
// [23] 2026-11-07 롱폼 썸네일(사장님 '3자 상의', 노출 클릭률 1.12%). 눈 검증 6장: 둘째 줄이 칩을 되풀이("코스피 ▼6.0%"+"코스피 급락"),
//   날마다 "AI 규제 우려 / 코스피 급락" — 새 편인지 구분이 안 됨. agy·ChatGPT 둘 다 '그날 고유한 사건·주체' 쪽을 시험하자고 함.
{
  // [23a] 판 표시: 마감판도 '마감' 을 적는다(종전엔 오전판만 '오전' — ChatGPT·agy 둘 다 시점 구분이 안 된다고 짚음)
  (M.editionTag?.('krmid') === '오전' && M.editionTag('krclose') === '마감' && M.editionTag('us') === '마감' && M.editionTag('kreu') === '마감')
    ? ok('[23a] 판 표시 오전·마감') : bad(`[23a] ${['krmid', 'krclose', 'us', 'kreu'].map((e) => M.editionTag?.(e)).join(',')}`);
  // [23b] 칸: 반반, 광고 차례(n%2)와 겹치지 않게
  const arms = Array.from({ length: 400 }, (_, n) => M.thumbArmFor?.(n));
  const bShare = arms.filter((a) => a === 'event').length / 400;
  const inAis = arms.filter((a, n) => a === 'event' && n % 2 === 0).length / Math.max(1, arms.filter((a) => a === 'event').length);
  (bShare > 0.45 && bShare < 0.55 && inAis > 0.4 && inAis < 0.6 && arms.every((a) => a === 'event' || a === 'cause')) ? ok(`[23b] event ${Math.round(bShare * 100)}% · 그 안 aisvi 차례 ${Math.round(inAis * 100)}%`) : bad(`[23b] ${bShare} ${inAis}`);
  // [23c] event 칸 글: 이야기 장 이름(그날 고유 주체)이 들어가고, 칩 지수 이름·'급락/급등' 단독을 되풀이하지 않는다. 아니면 null(→ 대조군 글)
  const heads = ['SK하이닉스', '데이터센터 규제', '삼성전자'];
  const okB = M.pickEventLines?.(['데이터센터 규제', '하닉 매도 확산'], { chipName: '코스피', headings: heads });
  (Array.isArray(okB) && okB[0] === '데이터센터 규제') ? ok('[23c] 고유 사건 + 반응') : bad(`[23c] ${JSON.stringify(okB)}`);
  (M.pickEventLines?.(['AI 규제 우려', '코스피 급락'], { chipName: '코스피', headings: heads }) === null) ? ok('[23d] 칩 되풀이·고유 주체 없음 → null') : bad('[23d]');
  (M.pickEventLines?.(['삼성전자', '급락'], { chipName: '코스피', headings: heads }) === null) ? ok('[23e] 급락 단독 줄 → null') : bad('[23e]');
  (M.pickEventLines?.(['삼성전자 3%', '매도 확산'], { chipName: '코스피', headings: heads }) === null) ? ok('[23f] 숫자 든 줄 → null(숫자는 칩에만)') : bad('[23f]');
}
// [20] 마감판 등락률·주가는 장 끝난 뒤 근거에서만 — 10/23 첫 마감판 "삼성E&A는 … 6.5% 급등했습니다": 10시 [특징주] 기사의 장중 숫자
//   (실제 마감 +7.22%, 네이버). 관련 기사는 아침부터 모으므로 장중 숫자가 마감 결과처럼 읽혔다. 금액(억·조)·실적은 장중 기사도 근거가 된다.
{
  const late = '[특징주] 디티에스 상장 첫날 35.14% 오른 2만5천원에 마감. 코스피 5,550.30 (+0.30%) 마감';
  (JSON.stringify(M.staleMoves('삼성E&A는 깜짝 실적에 힘입어 6.5% 급등했습니다.', { lateCorpus: late })) === '["6.5%"]')
    ? ok('[20] 장중 기사에만 있는 등락률을 잡는다') : bad(`[20] ${JSON.stringify(M.staleMoves('삼성E&A는 깜짝 실적에 힘입어 6.5% 급등했습니다.', { lateCorpus: late }))}`);
  (M.staleMoves('디티에스는 공모가 대비 35.14% 오른 2만5천원에 마감했습니다.', { lateCorpus: late }).length === 0) ? ok('[20b] 마감 기사 숫자는 통과') : bad('[20b]');
  (M.staleMoves('3분기 영업이익이 5천6억원을 기록했습니다.', { lateCorpus: late }).length === 0) ? ok('[20c] 금액(억원)은 등락이 아니라 통과') : bad('[20c]');
  (M.staleMoves('주가는 5만9천원에 거래됐습니다.', { lateCorpus: late }).length === 1) ? ok('[20d] 장중 주가(원)도 잡는다') : bad(`[20d] ${JSON.stringify(M.staleMoves('주가는 5만9천원에 거래됐습니다.', { lateCorpus: late }))}`);
  (M.isLateDoc('krclose', '2026-10-23T06:30:00Z') && !M.isLateDoc('krclose', '2026-10-23T01:10:00Z') && M.isLateDoc('us', '2026-10-23T01:10:00Z'))
    ? ok('[20e] 15:20(KST) 뒤 기사만 마감 근거, 기준 없는 판은 전부') : bad('[20e]');
}
// [21] 마감판 썸네일 사진은 장 끝난 뒤 기사의 것만 — 10/23 첫 마감판 썸네일: 오전 기사 사진 속 시세판 "KOSPI 5,363.62 ▼3.07%"
//   (그날 코스피는 +0.30% 마감). 사진 속 숫자는 못 읽으니 사진이 나온 기사 시각으로 거른다. 없으면 사진 없이(짙은 판).
{
  const docs = [{ captured_at: '2026-10-23T01:20:00Z' }, { captured_at: '2026-10-23T06:40:00Z' }];
  const c = [{ file: 'am.jpg', doc: 0 }, { file: 'pm.jpg', doc: 1 }, { file: 'x.jpg', doc: -1 }];
  (M.thumbPhoto('krclose', c, docs)?.file === 'pm.jpg') ? ok('[21] 마감판은 장 끝난 뒤 기사 사진') : bad(`[21] ${JSON.stringify(M.thumbPhoto('krclose', c, docs))}`);
  (M.thumbPhoto('krclose', [c[0], c[2]], docs) === null) ? ok('[21b] 그런 사진이 없으면 사진 없이') : bad('[21b]');
  (M.thumbPhoto('krmid', c, docs)?.file === 'am.jpg') ? ok('[21c] 장중판·미국판은 첫 사진 그대로') : bad('[21c]');
  // [21d] 2026-11-07 눈 검증: 11/6 오전판·마감판 썸네일이 같은 사진(전광판 앞 뒤통수) — 새 편인지 구분이 안 된다(agy 도 결함으로 짚음).
  //   최근 편에 쓴 사진(주소·파일 지문)은 건너뛴다. 다 썼으면 원래 고른 것(사진 없는 판보다 낫다).
  const cu = [{ file: 'a.jpg', url: 'u/a', sha: 'A', doc: 1 }, { file: 'b.jpg', url: 'u/b', sha: 'B', doc: 1 }];
  const used = { urls: new Set(['u/a']), shas: new Set() };
  (M.thumbPhoto('krclose', cu, docs, { avoid: used })?.file === 'b.jpg') ? ok('[21d] 최근 편 사진(주소)은 건너뛴다') : bad(`[21d] ${JSON.stringify(M.thumbPhoto('krclose', cu, docs, { avoid: used }))}`);
  (M.thumbPhoto('krmid', cu, docs, { avoid: { urls: new Set(), shas: new Set(['A']) } })?.file === 'b.jpg') ? ok('[21e] 주소가 달라도 같은 파일(지문)이면 건너뛴다') : bad('[21e]');
  (M.thumbPhoto('krmid', cu, docs, { avoid: { urls: new Set(['u/a', 'u/b']), shas: new Set() } })?.file === 'a.jpg') ? ok('[21f] 다 썼으면 원래 고른 것') : bad('[21f]');
  const hist = [{ thumbPhoto: { url: 'u/x', sha: 'X' } }, {}, { thumbPhoto: { url: 'u/y', sha: 'Y' } }, { thumbPhoto: { url: 'u/z', sha: 'Z' } }, { thumbPhoto: { url: 'u/w', sha: 'W' } }];
  const av = M.recentThumbPhotos?.(hist, 3);
  (av && av.urls.has('u/w') && av.urls.has('u/z') && av.urls.has('u/y') && !av.urls.has('u/x') && av.shas.has('W')) ? ok('[21g] 최근 3편(기록 있는 것)') : bad(`[21g] ${JSON.stringify(av && [...av.urls])}`);
}
// [22] 코스피·코스닥이 엇갈린 날은 제목 숫자에 둘 다 — 10/23 마감판 "코스닥 -1.6%, AI 투자 우려에 코스닥 급락" 은 코스피 +0.30% 상승 마감을
//   빼서 그날 한국 증시 전체가 급락한 것처럼 읽혔다(agy 교차). 칩(썸네일 큰 숫자)은 가장 크게 움직인 것 그대로.
{
  const m = M.headlineMove([{ code: 'KOSPI', pct: 0.3 }, { code: 'KOSDAQ', pct: -1.62 }]);
  (m.text === '코스피 +0.3%·코스닥 -1.6%' && m.chip === '코스닥 ▼1.6%') ? ok('[22] 엇갈리면 제목에 둘 다, 칩은 큰 쪽') : bad(`[22] ${JSON.stringify(m)}`);
  const same = M.headlineMove([{ code: 'KOSPI', pct: -2.05 }, { code: 'KOSDAQ', pct: -3.35 }]);
  (same.text === '코스닥 -3.4%') ? ok('[22b] 같은 쪽이면 큰 쪽 하나') : bad(`[22b] ${same.text}`);
}
console.log(fail ? `\n❌ ${fail}건 실패` : '\n✅ 전부 통과');
process.exit(fail ? 1 : 0);
