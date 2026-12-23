#!/usr/bin/env node
/**
 * rights-mode.test.mjs — 권리 분명한 그림만 쓰는 스위치(RIGHTS_CLEAR_ONLY=1). 2026-12-23 신설, 기본 꺼짐.
 *   꺼져 있으면 예전과 똑같아야 한다.
 *   켜면: 기사·구글 사진을 아예 안 가져온다(쇼츠·시장 요약·주간 해설) · Commons/공공누리 1유형만, 저자·원본 주소가 있는 것만 ·
 *         기사 사진이 든 예비는 안 쓴다 · 낼 뉴스가 없으면 주식 상식 편 · 올리기 직전에 한 번 더 막는다.
 *   .env.local 을 직접 읽는다 — 오래 떠 있는 cron-runner 가 옛 환경을 물려줘도 바로 듣게(lib/gemini-tts ttsSettings 와 같은 까닭).
 */
import { readFileSync } from 'fs';
import { rightsClearOnly, strictRights, pictureRows } from './rights-mode.mjs';
import { articleImage } from './article-image.mjs';
import { searchGoogleImages } from './google-images.mjs';
import { pickSpare } from './shorts-spare.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
let fail = 0;
const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };

check(rightsClearOnly({ env: {}, fileText: '' }) === false, '[1] 기본은 꺼짐');
check(rightsClearOnly({ env: {}, fileText: 'A=1\nRIGHTS_CLEAR_ONLY=1\n' }) === true, '[1] .env.local 한 줄로 켜진다');
check(rightsClearOnly({ env: { RIGHTS_CLEAR_ONLY: '0' }, fileText: 'RIGHTS_CLEAR_ONLY=1' }) === false, '[1] 직접 준 환경값이 먼저');
check(rightsClearOnly({ env: {}, fileText: '#RIGHTS_CLEAR_ONLY=1' }) === false, '[1] 주석은 안 켠다');

const commons = { license: 'CC BY-SA 4.0', author: 'Kim', source: 'Wikimedia Commons', pageUrl: 'https://commons.wikimedia.org/wiki/File:a.jpg', title: 'a.jpg', url: 'https://u/a.jpg' };
check(strictRights(commons), '[2] Commons CC BY-SA + 저자 + 주소');
check(strictRights({ ...commons, license: 'KOGL Type 1', source: '공공누리/Wikimedia Commons' }), '[2] 공공누리 1유형');
check(!strictRights({ ...commons, license: 'KOGL Type 4' }), '[2] 공공누리 4유형은 안 씀');
check(!strictRights({ ...commons, author: null }), '[2] 저자 모르면 안 씀(표기 의무를 못 지킨다)');
check(strictRights({ ...commons, author: null, license: 'Public domain' }), '[2] PD 는 저자 없어도 됨');
check(!strictRights({ ...commons, pageUrl: null }), '[2] 원본 주소 없으면 안 씀');
check(!strictRights({ ...commons, source: 'Internet Archive' }), '[2] Internet Archive 는 올린 사람이 적은 라이선스라 안 씀');
check(!strictRights({ ...commons, title: '토론 방송.webm' }), '[2] 영상 파일의 정지 화면은 안 씀(남의 방송 화면·로고)');
check(!strictRights({ source: 'yna.co.kr', url: 'https://img.yna.co.kr/x.jpg' }) && !strictRights(null), '[2] 기사 사진·빈 값은 안 씀');

// [3] 기사·구글 사진을 부르지 않는다 / 꺼져 있으면 예전 그대로
const real = globalThis.fetch; let calls = 0; const was = process.env.RIGHTS_CLEAR_ONLY;
globalThis.fetch = async () => { calls++; return { ok: true, text: async () => '<meta property="og:image" content="https://img.x/a.jpg"><title>기사 제목</title>' }; };
process.env.RIGHTS_CLEAR_ONLY = '1';
check(await articleImage('https://news.example/1') === null && calls === 0, '[3] 켜면 기사 페이지를 안 연다');
check((await searchGoogleImages(['x'], { cx: 'x' })).length === 0 && calls === 0, '[3] 켜면 구글 사진을 안 찾는다');
process.env.RIGHTS_CLEAR_ONLY = '0';
check((await articleImage('https://news.example/1'))?.url === 'https://img.x/a.jpg' && calls === 1, '[3] 끄면 기사 사진 그대로');
globalThis.fetch = real; if (was === undefined) delete process.env.RIGHTS_CLEAR_ONLY; else process.env.RIGHTS_CLEAR_ONLY = was;

// [4] 예비: 켜면 rightsClear 표시가 있는 것만
{
  const d = mkdtempSync(join(tmpdir(), 'rights-')); const mk = (n, meta) => { mkdirSync(join(d, n)); writeFileSync(join(d, n, 'shorts-ko.mp4'), 'x'); writeFileSync(join(d, n, 'shorts-ko-meta.json'), JSON.stringify(meta)); };
  mk('old', { keyword: 'a', createdAt: new Date().toISOString() });
  check(pickSpare({ dir: d })?.meta.keyword === 'a', '[4] 끄면 예비 그대로');
  check(pickSpare({ dir: d, ok: (s) => s.meta.rightsClear === true }) === null, '[4] 표시 없는 예비는 안 쓴다');
  mk('new', { keyword: 'b', rightsClear: true, createdAt: new Date().toISOString() });
  check(pickSpare({ dir: d, ok: (s) => s.meta.rightsClear === true })?.meta.keyword === 'b', '[4] 표시 있는 예비는 쓴다');
  rmSync(d, { recursive: true, force: true });
}
// [5] 그림마다 기록: 출처·라이선스·저자·주소, 재사용 장면은 원래 그림의 것
{
  const r = pictureRows([{ media: '/m0', pick: commons }, { media: '/m0', pick: null }, { media: '/m1', pick: { source: 'yna.co.kr', url: 'https://i/y.jpg', pageUrl: 'https://yna/1', title: 't' } }, { media: null }, { media: '/z', pick: null }, { isOutro: true, media: '/o' }]);
  check(r.length === 5, `[5] 끝 카드 빼고 장면마다 한 줄(${r.length})`);
  check(r[0].license === 'CC BY-SA 4.0' && r[0].author === 'Kim' && r[0].pageUrl === commons.pageUrl && r[0].url === commons.url && r[0].clear === true, '[5] 라이선스·저자·주소');
  check(r[1].reused === true && r[1].license === 'CC BY-SA 4.0', '[5] 재사용 장면');
  check(r[2].license === null && r[2].clear === false && r[2].pageUrl === 'https://yna/1', '[5] 기사 사진은 라이선스 없음으로 남는다');
  check(r[3].card === true && r[3].clear === true, '[5] 그림 없는 장면은 우리 카드');
  check(r[4].clear === false, '[5] 출처 모르는 그림은 분명하지 않음');
}
// [6] 배선
const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const ms = src('video/make-shorts.mjs'), vp = src('video-publish.mjs'), sp = src('shorts-spare.mjs'), mb = src('video/make-market-brief.mjs'), we = src('video/make-weekly-explainer.mjs');
check(/LICENSED_ONLY = process\.env\.SHORTS_LICENSED_ONLY === '1' \|\| RIGHTS_ONLY/.test(ms), '[6] 쇼츠 렌더가 스위치를 따른다');
check(/rightsClear: /.test(ms) && /pictures: /.test(ms), '[6] 쇼츠 메타에 권리 표시·그림 목록');
check(/evergreen: rightsClearOnly\(\)/.test(vp), '[6] 낼 뉴스가 없으면 상식 편(켰을 때만)');
check(/picture-rights\.jsonl/.test(vp), '[6] 올린 편마다 그림 기록');
check(/rightsClearOnly\(\) && isShorts && !last\.evergreen && last\.rightsClear !== true/.test(vp), '[6] 올리기 직전 한 번 더 막는다');
check(/rightsClearOnly\(\)/.test(sp), '[6] 예비 만들기도 따른다');
check(/logPictures\(/.test(mb) && /logPictures\(/.test(we), '[6] 긴 영상도 그림을 기록한다');
// [7] 켜면 사진 가장자리를 자르지 않는다(출처 표시가 있는 사진을 그대로)
{
  const { spawnSync } = await import('child_process'); const t = (v) => spawnSync(process.execPath, ['-e', "import('./scripts/lib/shorts-layout.mjs').then((m)=>console.log(JSON.stringify(m.TRIM)))"], { cwd: new URL('../..', import.meta.url).pathname, encoding: 'utf8', env: { ...process.env, RIGHTS_CLEAR_ONLY: v } }).stdout.trim();
  check(t('1') === '{"bottom":0,"top":0,"side":0}' && JSON.parse(t('0')).bottom > 0, `[7] 자르기 켬 ${t('1')} · 끔 ${t('0')}`);
}
// [8] 하루 고정 댓글 고쳐 쓰기를 쉬게 하는 표시 파일
check(/pause-pin-rewrite/.test(src('yt-pin-comment.mjs')), '[8] 고정 댓글 고쳐 쓰기를 멈출 수 있다');
console.log(fail ? `\n${fail} FAIL` : '\nall PASS'); process.exit(fail ? 1 : 0);
