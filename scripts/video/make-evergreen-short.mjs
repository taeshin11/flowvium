#!/usr/bin/env node
/**
 * make-evergreen-short.mjs — 상시 쇼츠(날짜·가격 없는 주식 상식) 한 편을 만들어 예비 풀에 넣는다. (2026-10-28 신설)
 *
 * Mac mini2(사장님 위임) 10/28: "쇼츠는 테크이슈와 같은 규칙 — 36시간치 상시 쇼츠를 예비로.
 *   PER·금리 인하·거래량 같은 날짜·가격 없는 설명. 정규 렌더가 실패하거나 뉴스 파이프라인이 멎었을 때만."
 *   뉴스 예비(lib/shorts-spare)는 6시간이면 버린다 — 늦은 뉴스는 가치가 없어서. 이건 언제 나가도 맞는 말이라 기한이 없다.
 * 대본: data/evergreen-shorts.json(사람이 쓰고 agy 가 감수) → lib/evergreen-check 를 못 넘으면 안 만든다.
 * 그림: 12/20부터 Gemini 웹 Nano Banana 3(lib/gemini-web-image — 사장님 "사진만들때는 다 나노바나나3로 해"; 그 전엔 agy).
 *   뉴스가 아니라 개념 그림이라 쓸 수 있다(lib/agy-image 머리말:
 *   뉴스 장면엔 숫자를 지어 그려 못 쓴다). 그래도 글자·숫자 없는 그림만 달라고 하고, 만든 뒤 눈으로 본다.
 *   그림은 풀과 따로 캐시한다 — 풀의 편은 나가면 지워지지만 다시 만들 때 그림을 또 그리지 않게.
 * 합성: make-shorts 와 같은 라이브러리·같은 순서(음성 → 잡음 관문 → 캡션 오버레이 → 장면 → 끝 카드 → 배경음 → 최종 음량).
 *   뉴스 고르기·기사 사진·브리핑은 없다.
 * 풀: reports/video/evergreen-pool/<id>/ (shorts-ko.mp4·-thumb.jpg·-meta.json) — video-publish 의 useSpare 가 뉴스 예비가 없을 때 꺼낸다.
 *
 * 사용: node scripts/video/make-evergreen-short.mjs --id per        # 한 편
 *       node scripts/video/make-evergreen-short.mjs --fill 15       # 풀이 15편이 될 때까지(이미 나간 주제·풀에 있는 주제는 건너뜀)
 *       node scripts/video/make-evergreen-short.mjs --fill-hours 120  # 12/05: 하루 공개 편수 × 120h 만큼(lib/shorts-spare evergreenTarget)
 */
import { chromium } from 'playwright';
import ffmpegPath from 'ffmpeg-static';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync, renameSync, appendFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { ROOT } from '../lib/project-root.mjs';
import { ffmpegOpts } from '../lib/ffmpeg-timeout.mjs';
import { loadEnvLocal } from '../lib/llm-config.mjs';
import { matchTail, measure as measureLoudness, normalize as normalizeLoudness } from '../lib/loudness.mjs';
import { mixBgm, cardTailSec, durationOf } from '../lib/bgm-mix.mjs';
import { bedCredit } from '../lib/music-credit.mjs';
import { musicOk, checkSpareVideo, BGM_DIR } from '../lib/spare-music.mjs';
import { licensedBeds } from '../lib/bgm-beds.mjs';
import { cuesFromAlignment, fillGaps, wordStates } from '../lib/subtitle.mjs';
import { synthesizeKoreanAuto } from '../lib/tts-korean.mjs';
import { SHORTS as G, mediaFilter, shortsOverlayHtml, audioArgs, LAYOUT, hookLines, SERIES_LABEL, SAFE_VER } from '../lib/shorts-layout.mjs';
import { checkEvergreen, storyRequired } from '../lib/evergreen-check.mjs';
import { storyArc } from '../lib/story-arc.mjs';
import { evergreenDir, listSpares, usableSpares, READY_KEEP } from '../lib/shorts-spare.mjs';
import { generateImage } from '../lib/gemini-web-image.mjs';   // 12/20 그림은 Nano Banana 3(Gemini 웹) — agy 는 NB2 라 멈춤(lib/agy-image IMAGE_POLICY)
import { cutHead, shortsThumbHtml, dataUrlOf, THUMB_BG, gateShortsThumb, gateShortsOpening } from '../lib/shorts-thumb.mjs';
import { isReportPipelineRunning } from '../lib/report-running.mjs';

loadEnvLocal();
const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
// 로그는 화면과 logs/evergreen-fill.log 둘 다 — 크론(cron-runner)은 잡 출력을 버린다(10/28: 정기 실행이 무엇을 했는지 아무 데도 없었다).
const log = (...a) => {
  const line = [new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 19), '[evergreen]', ...a].join(' ');
  console.log(line);
  try { appendFileSync(resolve(ROOT, 'logs/evergreen-fill.log'), `${line}\n`); } catch { /* 기록 실패는 렌더를 막지 않는다 */ }
};
const DATA = JSON.parse(readFileSync(resolve(ROOT, 'data/evergreen-shorts.json'), 'utf8'));
const POOL = evergreenDir();
const IMG_CACHE = resolve(ROOT, 'reports/video/evergreen-img');
const KEY_PREFIX = '주식 상식:';
// 2026-11-13 첫 장면 움직임 — 채널 지침(lib/channel-guide)이 편마다 고른다(--fill 이 SHORTS_LAYOUT·SHORTS_MOTION 을 주고 자식으로 굽는다).
const MOTION = process.env.SHORTS_MOTION === 'push' ? 'push' : 'still';
const RESET_FILE = resolve(ROOT, 'logs/agy-image-reset.json');

/** 이미 나간 상시 쇼츠 id — 같은 설명을 두 번 올리지 않는다. 대장은 키를 정규화해 적는다(db normalizeIssueKey: '주식상식per'). */
function publishedIds({ recentShortsIssues, normalizeIssueKey }) {
  const pub = recentShortsIssues(24 * 3650);
  return new Set(DATA.items.map((x) => x.id).filter((id) => pub.has(normalizeIssueKey(`${KEY_PREFIX}${id}`))));
}

export async function render(item, { drawCharts = null } = {}) {
  // 2026-12-23 숫자 편(item.data — make-data-short 가 --item-file 로 준다): 날짜·수치가 있는 게 당연하고 그림도 이미 그려 왔다.
  const chk = item.data ? { ok: true, why: [] } : checkEvergreen(item, { requireStory: storyRequired(DATA, item) });   // 12/20 storyFrom 번째 편부터 훅·결말·반전 칸(lib/evergreen-check)
  if (!chk.ok) { log(`❌ ${item.id} 대본 규칙: ${chk.why.join(' · ')}`); return false; }
  const WORK = join(tmpdir(), 'flowvium-evergreen', item.id);
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  const scenes = item.scenes.map((s) => ({ ...s }));

  // ── 그림 ── 캐시가 있으면 그대로(같은 대본이면 같은 그림)
  const imgDir = join(IMG_CACHE, item.id);
  mkdirSync(imgDir, { recursive: true });
  for (let i = 0; i < scenes.length; i++) {
    if (item.data) continue;   // 그래프는 음성 길이를 안 뒤에 그린다(아래)
    const f = join(imgDir, `s${i}.jpg`);
    if (!existsSync(f)) {
      let r = null;
      for (let a = 1; a <= 2 && !r?.ok; a++) {
        r = await generateImage({ prompt: `${DATA.style}. Scene: ${scenes[i].image}.`, out: f, aspect: '16:9' });
        if (!r.ok) log(`  그림 ${i + 1} 실패(${a}/2): ${r.reason}`);
        // 10/28 실측: 할당량이 차면(429, 몇 시간 뒤 리셋) 남은 편이 전부 그림 단계에서 실패한다 — 16편 × 2번을 헛돌았다.
        //   리셋 전엔 될 수 없으니 채우기를 멈추고 다음 실행(evergreen-fill)에 맡긴다.
        if (r.quotaExhausted) throw Object.assign(new Error(r.reason), { quota: true, resetAfterMs: r.resetAfterMs });
        // 12/20 멈춤(로그인 안 됨·'Nano Banana 3' 글자 없음·크롬 꺼짐 — lib/gemini-web-image) — 다시 해도 안 된다. 헛돌지 않게 멈춘다.
        if (r.stopped) throw Object.assign(new Error(r.reason), { stopped: true });
      }
      if (!r?.ok) { log(`❌ ${item.id} 그림 ${i + 1} 을 못 만들었다 — 이 편은 거른다(빈 화면으로 내지 않는다)`); return false; }
      log(`  그림 ${i + 1} ${r.width}x${r.height} 밝기 ${r.yavg.toFixed(0)} · ${r.seconds}초`);
    }
    scenes[i].media = f;
  }

  // ── 음성 ── make-shorts 3절과 같다(멜로 + 숫자·약어 한글화 + 귀검증)
  const out = synthesizeKoreanAuto(scenes.map((s) => s.say), { outPrefix: `${WORK}/q`, log });
  scenes.forEach((s, i) => { s.audio = out[i].path; s.alignment = out[i].alignment; s.dur = out[i].durationSec; });
  // 12/19: 말 사이 긴 쉼을 0.18~0.30초로(make-shorts 와 같다, lib/vo-pause.test). 잡음 관문은 줄인 뒤 파일을 잰다.
  if (process.env.SHORTS_PAUSE !== '0') {
    const { tightenPauses } = await import('../lib/vo-pause.mjs');
    let total = 0;
    scenes.forEach((s, i) => { const r = tightenPauses(s.audio, s.alignment, { seed: `${s.say?.slice(0, 20)}:${i}` }); if (r.removed) { s.alignment = r.alignment; s.dur = r.durationSec; total += r.removed; } });
    log(`[음성] 긴 쉼 줄임 ${total.toFixed(2)}초`);
  }
  if (process.env.SHORTS_POLISH !== '0') { const { polishVoice } = await import('../lib/vo-polish.mjs'); for (const s of scenes) polishVoice(s.audio); }   // 12/19 highpass 80·2:1(lib/vo-polish.test)
  const { assertNoVoBurst } = await import('../lib/vo-burst.mjs');
  const bad = assertNoVoBurst(scenes.map((s) => ({ path: s.audio, alignment: s.alignment })));
  if (bad.length) { log(`❌ ${item.id} 대사 잡음 관문: ${bad.map((b) => b.path.split('/').pop()).join(', ')}`); return false; }
  // 12/05 사장님 "첫 3초에 임팩트" — 첫 장면 대사 앞 무음을 잘라 소리 0초 시작(make-shorts 4c 와 같다, lib/vo-lead).
  {
    const { trimLead } = await import('../lib/vo-lead.mjs');
    const r = trimLead(scenes[0].audio, scenes[0].alignment);
    if (r.cut) { scenes[0].alignment = r.alignment; if (r.durationSec) scenes[0].dur = r.durationSec; }
  }
  const totalSec = scenes.reduce((n, s) => n + s.dur, 0);
  const STORY = item.data || storyRequired(DATA, item) ? storyArc(scenes) : null;   // 12/20 구성 원칙(새로 쓴 편만) — 눈검증이 그 시각을 본다
  if (STORY) log(`[구성] ${STORY.line}`);
  log(`  음성 ${totalSec.toFixed(1)}초 (${scenes.map((s) => s.dur.toFixed(1)).join('·')})`);

  if (item.data) await drawCharts(scenes);   // 문장 시각에 맞춘 그래프 영상 → scenes[i].media·stillFile(make-data-short)

  // ── 캡션 오버레이 ── make-shorts 5절과 같은 값(12자·2줄·4초)
  let thumbMeta = null;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: G.W, height: G.H } });
    for (let i = 0; i < scenes.length; i++) {
      const cues = fillGaps(cuesFromAlignment(scenes[i].alignment, { maxChars: item.data ? 13 : 12, maxLines: item.data ? 1 : 2, maxDur: 4.0 }), 1.2);
      scenes[i].cues = cues.length ? cues : [{ start: 0, end: scenes[i].dur, text: scenes[i].say.slice(0, 24) }];
      // 12/19 단어 단위 자막(lib/word-caption.test): 큐 안 낱말마다 한 장 — 지금 말하는 낱말만 연두. 구간은 ovWin(마지막 큐는 장면 끝까지).
      scenes[i].ov = []; scenes[i].ovWin = [];
      for (let k = 0; k < scenes[i].cues.length; k++) {
        const c = scenes[i].cues[k];
        const states = wordStates(c, { end: k === scenes[i].cues.length - 1 ? scenes[i].dur : c.end });
        for (let j = 0; j < states.length; j++) {
          await page.setContent(shortsOverlayHtml({ hook: scenes[i].hook, caption: c.text, active: states[j].active, series: SERIES_LABEL, oneLine: !!item.data }));
          const f = `${WORK}/ov${i}_${k}_${j}.png`;
          await page.screenshot({ path: f, omitBackground: true });
          scenes[i].ov.push(f); scenes[i].ovWin.push([states[j].from, states[j].to]);
        }
      }
    }
    // 세로 썸네일 — 첫 그림 + 제목(make-shorts 와 같은 꼴, lib/shorts-thumb). 제목은 lib/evergreen-check 가 38자 안으로 묶었다.
    //   배경을 남긴다 — 썸네일 관문(video-publish)이 같은 그림에 고친 글로 다시 굽는다.
    const head = cutHead(item.title);
    thumbMeta = { head, source: item.title, ...(item.data ? { whole: true } : {}) };
    const thumbStill = scenes[0].stillFile ?? scenes[0].media;
    copyFileSync(thumbStill, `${WORK}/${THUMB_BG}`);
    await page.setViewportSize({ width: 1080, height: 1920 });
    await page.setContent(shortsThumbHtml({ dataUrl: dataUrlOf(thumbStill), head, whole: !!item.data }));
    await page.screenshot({ path: `${WORK}/thumb.png` });
  } finally { await browser.close(); }

  // 말과 자막 확인(12/25, lib/spoken-check) — 숫자·이름·빠진 문장·자막 시각이 어긋나면 이 편은 넣지 않는다. 합성(오래 걸림) 전에 본다.
  {
    const { checkSpoken } = await import('../lib/spoken-check.mjs');
    if (item.names) scenes.forEach((s) => { s.names = item.names; });
    const c = checkSpoken(scenes);
    if (c.bad.length) { log(`❌ ${item.id} 말·자막 확인 — ${c.bad.join(' / ')} · 들린 말: ${c.ears.map((e) => e.heard).join(' ').slice(0, 300)}`); return false; }
    log(`  말·자막 확인 ✅ 숫자·문장 일치 · 자막 ${c.seen}/${c.total}개 견줌, 가운데 ${c.median.toFixed(2)}초 · 가장 큰 차이 ${c.max.toFixed(2)}초`);
  }

  // ── 장면 합성 ── make-shorts 6절과 같다(정지 그림 + 큐 오버레이 + 소리)
  const parts = [];
  for (let i = 0; i < scenes.length; i++) {
    const { dur } = scenes[i];
    // 12/05: 첫 장면은 뉴스 쇼츠와 같은 첫 3초(0초 당긴 컷 → 원래 → 다른 높이, 0.9·1.8·2.7초 컷, 모두 0초부터 밀기 — lib/shorts-opening).
    //   상식 편엔 기사 숫자가 없어(날짜·가격 금지) 숫자 카드는 없다.
    //   12/19: 정지 그림은 2초 이하 마디로 구도를 바꾸며 민다(lib/shorts-beats.test) — 첫 장면은 2.7초 컷 뒤부터.
    const { sceneMediaFilter } = await import('../lib/shorts-opening.mjs');
    // 숫자 편(12/23): 그래프가 스스로 움직인다 — 당긴 컷·밀기는 이름·숫자·출처를 자른다.
    let chain = item.data ? mediaFilter('0:v', 'v0', { motion: false, zoom: false }) : sceneMediaFilter('0:v', 'v0', { opening: i === 0, still: true, dur, hasCard: false, motion: MOTION === 'push' });
    scenes[i].ovWin.forEach(([a, b], k) => {
      const from = Math.max(0, a).toFixed(2);
      const to = Math.min(dur, b).toFixed(2);
      chain += `;[v${k}][${k + 1}:v]overlay=0:0:enable='between(t,${from},${to})'[v${k + 1}]`;
    });
    const part = `${WORK}/p${i}.mp4`;
    const r = spawnSync(ffmpegPath, ['-v', 'error', ...(item.data ? [] : ['-loop', '1']), '-t', String(dur), '-i', scenes[i].media,
      ...scenes[i].ov.flatMap((f) => ['-i', f]), '-i', scenes[i].audio,
      '-filter_complex', chain, '-map', `[v${scenes[i].ovWin.length}]`, '-map', `${1 + scenes[i].ov.length}:a`,
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', ...audioArgs(), '-r', String(G.FPS), '-t', String(dur), '-y', part],
      ffmpegOpts({ stdio: ['ignore', 'ignore', 'pipe'] }));
    if (r.status !== 0) { log(`❌ ${item.id} 장면 ${i + 1} 합성 실패: ${String(r.stderr).slice(0, 200)}`); return false; }
    parts.push(part);
  }
  // 끝 카드 — 이 풀은 사이트(flowvium.net) 카드로 고정. 설명 영상 다음에 '전체 분석' 으로 이어진다.
  const pick = item.data ? { name: null, path: null } : (await import('../lib/promo-card.mjs')).promoPath('flowvium', ROOT);
  let cardSec = 0;   // 끝 카드 구간엔 채널 배경음을 깔지 않는다(make-shorts 와 같은 규칙)
  if (pick.path && existsSync(pick.path)) {
    const ct = cardTailSec(pick.path); cardSec = ct.sec; if (ct.reason) log(`  ⚠ ${ct.reason}`);
    let clip = pick.path;
    if (cardSec) {   // 끝 카드가 본편 말소리보다 튀지 않게(make-shorts 와 같다, lib/loudness matchTail)
      const m = matchTail({ body: [...parts], tail: pick.path, out: `${WORK}/promo-level.mp4`, workDir: WORK, extraOut: audioArgs() });
      if (m.ok) clip = `${WORK}/promo-level.mp4`; else log(`  ⚠ 끝 카드 크기를 못 맞췄다: ${m.reason}`);
    }
    parts.push(clip);
  }
  const OUT = `${WORK}/shorts-ko.mp4`;
  writeFileSync(`${WORK}/list.txt`, parts.map((p) => `file '${p}'`).join('\n'));
  // 소리 규격이 어긋나도 copy 이어붙이기는 exit 0 이다(make-shorts 2026-09-14) — 처음부터 소리만 다시 인코딩한다.
  const cat = spawnSync(ffmpegPath, ['-v', 'error', '-f', 'concat', '-safe', '0', '-i', `${WORK}/list.txt`, '-c:v', 'copy', ...audioArgs(), '-y', OUT],
    ffmpegOpts({ stdio: ['ignore', 'ignore', 'pipe'] }));
  if (cat.status !== 0) { log(`❌ ${item.id} 이어붙이기 실패: ${String(cat.stderr).slice(0, 200)}`); return false; }

  // 배경음 — make-shorts 와 같은 규칙(출처 있는 곡만, 내레이션보다 20dB 아래). 곡은 id 로 고른다(편마다 고정).
  const bgmDir = resolve(ROOT, 'assets/bgm');
  const { beds } = licensedBeds(bgmDir);
  let musicBed = null;   // 깐 곡 — 메타에 적어 두고, 곡을 바꾸면 이 편을 다시 만든다(lib/spare-music)
  if (beds.length) {
    const bed = beds[[...item.id].reduce((n, c) => n + c.charCodeAt(0), 0) % beds.length];
    const r = mixBgm({ input: OUT, bed: join(bgmDir, bed), output: `${WORK}/with-bgm.mp4`, workDir: WORK, tailSec: cardSec });
    if (r.ok) { copyFileSync(`${WORK}/with-bgm.mp4`, OUT); musicBed = bed; }
    log(r.ok ? `  음악 ${bed} (${r.gap.toFixed(1)}dB 아래)` : `  ⚠ 배경음 없이: ${r.reason}`);
  }
  {
    const target = Number(process.env.SHORTS_LUFS ?? -14);
    const r = normalizeLoudness(OUT, `${WORK}/final-loud.mp4`, target, { extraOut: ['-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', ...audioArgs()] });
    const after = r.ok ? measureLoudness(['-i', `${WORK}/final-loud.mp4`]) : null;
    if (r.ok && after && Math.abs(after.I - target) <= 1.5) { copyFileSync(`${WORK}/final-loud.mp4`, OUT); log(`  음량 ${after.I.toFixed(1)} LUFS`); }
    else log(`  ⚠ 음량 맞추기 실패 — 원래 크기: ${r.reason ?? after?.I}`);
  }
  spawnSync(ffmpegPath, ['-v', 'error', '-y', '-i', `${WORK}/thumb.png`, '-q:v', '3', `${WORK}/shorts-ko-thumb.jpg`], ffmpegOpts({ timeoutMs: 30000 }));
  // 첫 3초 관문(12/05, lib/opening-check) — 어긋나면 풀에 넣지 않는다.
  let opening3s = null;
  {
    const { measureOpening, judgeOpening } = await import('../lib/opening-check.mjs');
    opening3s = measureOpening(OUT, { hookFrac: G.hook.height / G.H });
    const p = judgeOpening(opening3s);
    if (p.length) { log(`❌ ${item.id} 첫 3초 관문 — ${p.join(' / ')}`); return false; }
    log(`  첫 3초: 소리 ${opening3s.soundAt}초 · 움직임 ${opening3s.motion0} · 컷 ${opening3s.cuts.join('·')}초`);
  }

  {
    const p = checkSpareVideo(OUT, { bodySec: totalSec, sec: totalSec + (pick.path ? durationOf(pick.path) : 0), credit: musicBed ? bedCredit(join(BGM_DIR, musicBed)) : '' });
    if (p.length) { log(`❌ ${item.id} 완성본 확인 — ${p.join(' / ')}`); return false; }
  }

  // ── 메타 ── video-publish 가 읽는다. 뉴스 설명·태그(#속보·출처 표기)를 붙이지 않게 제목·설명·태그를 여기서 정한다.
  const desc = [
    item.title, '',
    ...item.scenes.map((s) => s.say), '',
    item.note ?? '그림은 AI로 만든 일러스트입니다. 특정 종목의 매수·매도를 권하는 내용이 아닙니다.', '',
    '#주식공부 #주식상식 #경제상식 #재테크 #Flowvium',
  ].join('\n');
  const meta = {
    evergreen: true, id: item.id, title: item.title, description: desc,
    tags: ['주식공부', '주식상식', '경제상식', '재테크', '주식 기초', 'Flowvium', ...item.title.split(/[\s,?]+/).filter((w) => w.length >= 2).slice(0, 4)],
    headlines: [item.title], hooks: scenes.map((s) => s.hook), hookLines: scenes.map((s) => hookLines(s.hook)), bodies: [scenes.map((s) => s.say).join(' ')],
    keyword: `${item.data ? '숫자:' : KEY_PREFIX}${item.id}`, topic: item.data ? '증시·금리·환율' : '주식 상식', ...(item.data ? { dataShort: true, dataCheck: item.dataCheck, rightsClear: true, pictures: item.scenes.map((_, i) => ({ scene: i + 1, card: true, source: 'Flowvium 그래프', clear: true })) } : {}), brief: false, synthetic: false, subCta: false,
    thumb: thumbMeta,   // 썸네일 글·원문 — 썸네일 관문(video-publish)
    promo: pick.path ? 'flowvium' : null, card: pick.card ?? null, explore: false, layout: LAYOUT, opener: null, motion: MOTION, trend: false,
    story: STORY, music: musicBed,
    seconds: Number(totalSec.toFixed(1)), createdAt: new Date().toISOString(),
    opening3s,   // 12/05 첫 3초 관문 잰 값
    safeArea: SAFE_VER,   // 12/10 폰 안전영역 배치로 구웠다
  };
  writeFileSync(`${WORK}/shorts-ko-meta.json`, JSON.stringify(meta, null, 2));

  // 풀에 넣는다 — 다 만든 뒤 한 번에 옮긴다(반쯤 쓴 폴더를 발행이 집지 않게).
  const dest = join(POOL, item.id);
  const stage = `${dest}.part`;
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  for (const f of ['shorts-ko.mp4', 'shorts-ko-thumb.jpg', 'shorts-ko-meta.json', THUMB_BG]) if (existsSync(join(WORK, f))) copyFileSync(join(WORK, f), join(stage, f));
  // 12/07 굽는 사이(수 분) 발행이 이 편을 가져가 냈으면 풀에 되살리지 않는다 — 대장을 새로 읽는다(3자 채점 지적).
  const { shouldCommit } = await import('../lib/evergreen-check.mjs');
  if (!shouldCommit({ id: item.id, isPublishedNow: (id) => publishedIds(DBMOD).has(id) })) {
    rmSync(stage, { recursive: true, force: true }); rmSync(WORK, { recursive: true, force: true });
    log(`${item.id} 는 굽는 사이 나갔다 — 풀에 넣지 않는다`);
    return false;
  }
  rmSync(dest, { recursive: true, force: true });
  renameSync(stage, dest);
  rmSync(WORK, { recursive: true, force: true });
  log(`✅ ${item.id} → ${dest} · ${totalSec.toFixed(1)}초 + 끝 카드`);
  return true;
}

/**
 * 표지 점검(2026-10-28 Mac mini2 — 썸네일 관문의 상시 쇼츠 예외): 풀에 든 편의 썸네일을 관문(lib/thumb-gate)으로 한 번 매기고,
 *   심판이 그림이 주제와 안 맞는다(image_ok=false)고 하면 표지 배경을 agy 로 다시 그린다 — 뉴스 사진이 아니라 우리가 만든 그림이라
 *   바꿔도 낚시가 아니다. 주식 시장이 바로 읽히는 그림(차트 화면·시세판), 글자·숫자 없이. 첫 실측: PER 편 집 그림을 두 심판 모두 지적.
 *   뉴스 쇼츠는 실제 사진 그대로(video-publish 관문은 글만 고친다). 점검 결과는 메타 cover 에 남겨 한 번만 한다.
 */
const coverScene = (item) => `a large glowing stock market chart on a trading screen with candlesticks, a stock ticker board glowing behind it, mood: ${item.scenes[0].image}. The screens show only abstract shapes and lines — absolutely no text, letters, numbers or symbols anywhere`;
// 10/28 저녁 사장님: 점수를 못 받은 쇼츠는 안 올린다 — 이 점검을 통과한 편(메타 cover {passed, sha(영상)})만 발행이 대신 쓴다(lib/shorts-spare coverPassed).
//   막는 것은 영상 첫 화면(쇼츠 피드가 보여 주는 것 — lib/shorts-thumb gateShortsOpening, 기준 그림 두 장과 함께). 맞춤 썸네일은 고치고 기록만.
//   심판이 첫 화면 그림이 주제와 안 맞는다(image_ok=false)고 하면 첫 장면 그림을 시장 그림으로 다시 그리고 편을 통째로 다시 굽는다(그림 창일 때만).
//   밤(23:35~02:40)은 ChatGPT 대기열이 쉬어 매겨도 통과 못 하니 건너뛴다 — 밤 슬롯은 낮에 미리 통과한 편으로 나간다. 3번 해도 안 되면 손볼 것(22:02 보고).
async function coverCheck(dir, { canDraw = true } = {}) {
  const { coverPassed, fileSha, coverRecheckable, reuseScoredJudges } = await import('../lib/shorts-spare.mjs');
  const { inNightBan } = await import('../lib/thumb-gate.mjs');
  const mp = join(dir, 'shorts-ko-meta.json');
  let meta = JSON.parse(readFileSync(mp, 'utf8'));
  const c = meta.cover ?? {};
  if (coverPassed({ dir, meta })) return false;
  const tries = c.attempts ?? 0;
  const { currentBar } = await import('../lib/thumb-gate.mjs');
  const FLOOR = currentBar().floor;   // 11/01 사장님: 셋 다 7.0
  if (!coverRecheckable(c, FLOOR) || (c.needsDraw && !canDraw) || inNightBan()) return false;
  const item = DATA.items.find((x) => x.id === meta.id);
  const video = join(dir, 'shorts-ko.mp4');
  if (!item || !existsSync(video)) return false;
  // 같은 영상을 다시 매기지 않는다(10/28 Mac mini3 — ChatGPT 첨부 한도). 단 **점수로 떨어진 경우만** — 심판이 못 매겨서(대기열 쉼·시간초과)
  //   떨어진 편은 다음 실행에 다시 매긴다. 10/28 18:05 실행: 대기열 첨부 한도로 rate-cut·per 가 'ChatGPT 못 매김' 이었다.
  const realFail = ['chatgpt', 'agy', 'claude'].some((k) => typeof c[k] === 'number' && c[k] < FLOOR)
    || ['chatgpt', 'agy', 'claude'].every((k) => typeof c[k] === 'number');
  if (c.checkedAt && !c.needsDraw && realFail && c.sha === fileSha(video)) return false;
  log(`표지 점검 ${meta.id} (${tries + 1}번째)`);
  const { defaultJudges } = await import('../lib/thumb-gate.mjs');
  let g = await gateShortsOpening({ video, title: meta.title, meta, log, gateOpts: { judges: reuseScoredJudges(c, fileSha(video), defaultJudges()) } });
  let redrawn = false, needsDraw = false;
  if (!g.passed && g.imageBad > 0) {
    if (!canDraw) needsDraw = true;
    else {
      const f0 = join(IMG_CACHE, meta.id, 's0.jpg');
      if (existsSync(f0)) renameSync(f0, join(IMG_CACHE, meta.id, `s0-was-${tries + 1}.jpg`));   // 떨어진 그림은 남겨 둔다(되돌릴 수 있게)
      const again = { ...item, scenes: item.scenes.map((sc, i) => (i === 0 ? { ...sc, image: coverScene(item) } : sc)) };
      log(`  첫 장면 그림을 시장 그림으로 다시 그려 편을 다시 굽는다(심판 ${g.imageBad}명이 그림 지적)`);
      if (!(await render(again))) { log('  다시 굽기 실패 — 다음 실행에 다시'); return false; }
      meta = JSON.parse(readFileSync(mp, 'utf8'));
      g = await gateShortsOpening({ video, title: meta.title, meta, log });
      redrawn = true;
    }
  }
  // 두 번째 확인 — 맞춤 썸네일(가로 자리). 글을 고쳐 굽고 기록하지만 막지 않는다.
  let custom = null;
  const thumb = join(dir, 'shorts-ko-thumb.jpg');
  if (existsSync(thumb) && existsSync(join(dir, THUMB_BG))) {
    try { custom = await gateShortsThumb({ thumb, srcDir: dir, meta, title: meta.title, log, gateOpts: { deadlineMs: 5 * 60_000, maxFixes: 2 } }); if (custom) meta.thumb = { ...meta.thumb, head: custom.text }; }
    catch (e) { log(`  맞춤 썸네일 확인 건너뜀: ${String(e?.message ?? e).slice(0, 80)}`); }
  }
  meta.cover = { checkedAt: new Date().toISOString(), attempts: needsDraw ? tries : tries + 1, needsDraw, redrawn, passed: !!g.passed,
    sha: fileSha(video), chatgpt: g.chatgpt, agy: g.agy, claude: g.claude, flagged: g.flagged ?? null, text: g.text,
    custom: custom ? { passed: custom.passed, chatgpt: custom.chatgpt, agy: custom.agy, claude: custom.claude, text: custom.text } : null };
  writeFileSync(`${mp}.tmp`, JSON.stringify(meta, null, 2)); renameSync(`${mp}.tmp`, mp);
  log(`  첫 화면 ${g.passed ? '✅ 통과' : `⚠ ${g.flagged}`} · ChatGPT ${g.chatgpt} · agy ${g.agy} · Claude ${g.claude}${redrawn ? ' · 첫 장면 다시 그림' : ''}${needsDraw ? ' · 다음 그림 창에 첫 장면을 다시 그린다' : ''}`);
  return true;
}

mkdirSync(POOL, { recursive: true });
// 대장을 못 읽으면 멈춘다 — '나간 것 없음'으로 넘기면 이미 올린 설명을 또 만든다.
const DBMOD = await import('../lib/db.mjs');
const done = publishedIds(DBMOD);
const inPool = new Set(listSpares(POOL).filter((s) => !s.dir.endsWith('.part')).map((s) => s.meta.id));
// 그림 할당량이 바닥났을 때 — 다음 실행 시각을 남긴다(--fill 과 --id 자식이 같이 쓴다).
//   매시 도는 채우기가 그 전엔 그림을 부르지 않는다. 10/28 Mac mini2 합의: 창(약 12장)을 번갈아 쓴다 — 이쪽 다음 리셋 창은
//   まちのナゼ(실제 예비 부족) 몫이라 **리셋 + 한 창(EVERGREEN_YIELD_H, 기본 3시간)** 뒤에 다시 잡는다. 리셋 시각을 모르면 1시간 + 한 창.
const onQuota = (e) => {
  const yieldMs = Number(process.env.EVERGREEN_YIELD_H ?? 3) * 3600e3;
  const at = new Date(Date.now() + (e.resetAfterMs ?? 3600e3) + yieldMs + 60e3).toISOString();
  writeFileSync(RESET_FILE, JSON.stringify({ resetAt: at, reason: e.message }));
  log(`그림 할당량 소진 — 여기서 멈춘다(${e.message}). ${at.slice(11, 16)}Z 뒤 첫 실행이 이어서 채운다`);
};
const ID = arg('--id', null);
if (arg('--item-file', null)) {   // 숫자 편(make-data-short): 이야기를 만든 모듈이 그래프도 그린다
  const m = await import(arg('--draw')); process.exit((await render(JSON.parse(readFileSync(arg('--item-file'), 'utf8')), { drawCharts: m.drawCharts })) ? 0 : 1);
}
// 2026-12-05 사장님(Mac mini2 경유) 예비 목표 120h: --fill-hours H 면 목표 편수를 하루 공개 편수(최근 7일)로 계산한다
//   (report-first-line 과 같은 식 — lib/shorts-spare evergreenTarget). --fill N 은 그대로 고정 편수.
let FILL = Number(arg('--fill', 0));
const FILL_HOURS = Number(arg('--fill-hours', 0));
if (FILL_HOURS > 0) {
  const { evergreenTarget } = await import('../lib/shorts-spare.mjs');
  const { openDb } = await import('../lib/db.mjs');
  let perDay = null;
  try { perDay = openDb().prepare("SELECT COUNT(*) / 7.0 AS r FROM shorts_published WHERE datetime(published_at) >= datetime('now','-7 days')").get().r; } catch { /* 모르면 15 */ }
  FILL = evergreenTarget(perDay, FILL_HOURS);
  log(`목표 ${FILL_HOURS}시간 — 하루 ${perDay == null ? '?' : perDay.toFixed(2)}편 기준 ${FILL}편`);
}
if (ID) {
  const item = DATA.items.find((x) => x.id === ID);
  if (!item) { console.error(`없는 id: ${ID}`); process.exit(2); }
  if (done.has(ID) && !argv.includes('--force')) { log(`${ID} 는 이미 나갔다 — 다시 만들지 않는다(--force)`); process.exit(0); }
  // 할당량이면 종료코드 3 — --fill 부모가 그 자리에서 멈춘다.
  try { process.exit((await render(item)) ? 0 : 1); }
  catch (e) { if (e.stopped) { log(`멈춤 — ${e.message}`); process.exit(3); } if (!e.quota) throw e; onQuota(e); process.exit(3); }
}
if (FILL > 0) {
  // 한 번에 하나만 — 10/28 오전 크론 따라잡기(재기동마다)·매시 실행·손 실행이 겹쳐 네다섯 개가 같은 그림 할당량을 나눠 쓰고
  //   같은 작업 폴더(tmp/flowvium-evergreen/<id>)를 함께 썼다. 앞 실행이 돌고 있으면 이번 것은 그냥 끝난다.
  const lk = await (await import('../lib/run-lock.mjs')).acquireRunLock(resolve(ROOT, 'logs/evergreen-fill.lock'), { label: 'evergreen-fill' });
  if (!lk.ok) process.exit(0);
  // 그림 창(리셋 전이면 그림을 부르지 않는다). 표지 점검(채점)은 그림이 필요 없으니 매시 돈다 — 밤 슬롯 전에 통과한 편을 늘려 둔다.
  let canDraw = true;
  try { canDraw = !(Date.now() < Date.parse(JSON.parse(readFileSync(RESET_FILE, 'utf8')).resetAt)); } catch { /* 기록 없음 = 막힌 적 없음 */ }
  let have = inPool.size;
  if (canDraw) log(`풀 ${have}편 · 목표 ${FILL}편 · 이미 나간 주제 ${done.size}개`);
  // 표지 점검 먼저 — 한 편에 그림 0~1장이라 새 편(4장)보다 싸고, 이미 풀에 있는 편이 곧 나간다.

  let quotaHit = false;
  // 12/05 다시 굽기는 표지 관문과 따로 — 관문 고리 안에 있어서 관문을 끈 11/02 부터 낡은 편(대본·줄바꿈·첫 3초 규칙이
  //   바뀐 편)을 한 번도 다시 굽지 않았다(12/05 22:00 풀 36편 중 15편이 첫 3초 전). 자식으로 굽고 그 편이 원래 고른
  //   배치·움직임을 넘긴다(LAYOUT 은 프로세스마다 한 번 정해진다). 새 편이 다 나기 전엔 옛 편이 풀에 그대로 남는다.
  const { staleRebakes, runRebakes } = await import('../lib/evergreen-check.mjs');
  const hasCache = (id) => { const it = DATA.items.find((x) => x.id === id); return !!it && it.scenes.every((_, i) => existsSync(join(IMG_CACHE, id, `s${i}.jpg`))); };
  const canDrawNow = () => {
    if (!existsSync(RESET_FILE)) return true;
    try { return !(Date.now() < Date.parse(JSON.parse(readFileSync(RESET_FILE, 'utf8')).resetAt)); }
    catch { return true; }
  };
  const waitReport = async () => {
    for (let w = 0; await isReportPipelineRunning().catch(() => false); w++) {
      if (w >= 24) { log('보고서가 2시간 넘게 돈다 — 여기서 멈추고 다음 실행에 맡긴다'); return 'timeout'; }
      if (w === 0) log('보고서 생성 중 — 끝날 때까지 기다린다');
      await new Promise((res) => setTimeout(res, 300_000));
    }
    return 'ok';
  };
  const scriptPath = fileURLToPath(import.meta.url);
  // 한 시간에 한 편 — 목소리 하루 한도(100회)를 뉴스·시장 요약과 나눠 쓴다. 규칙이 바뀌면 수십 편이 한꺼번에 낡는다.
  const REBAKES_PER_RUN = Number(process.env.EVERGREEN_REBAKES || 1);
  const rebakes = staleRebakes(listSpares(POOL).filter((x) => !x.dir.endsWith('.part')), DATA.items, { hasCache, canDraw: canDrawNow(), musicOk });
  // 상식 편은 조회가 낮다(대부분 130회 이하) — 빈 칸을 막을 만큼(하루 네 칸 × 이틀)만 새로 만들고, 목소리는 뉴스·시장 요약·그래프 편이 먼저 쓴다(12/25).
  const ready = usableSpares(listSpares(POOL), musicOk).length;
  if (rebakes.length && ready >= READY_KEEP) { log(`바로 쓸 수 있는 편 ${ready}편 — 충분해서 다시 만들기는 쉰다(남은 ${rebakes.length}편)`); rebakes.length = 0; }
  if (rebakes.length) log(`다시 만들 편 ${rebakes.length}편 — 이번엔 ${Math.min(REBAKES_PER_RUN, rebakes.length)}편`);
  const { usedToday, spareAllowed } = await import('../lib/tts-budget.mjs'); const used = usedToday();
  const room = spareAllowed({ used }); if (rebakes.length && !room) log(`목소리를 오늘 ${used}번 썼다 — 뉴스·시장 요약 몫을 남기고 다음 차례에`);
  const rebakeRes = await runRebakes(rebakes.slice(0, room ? REBAKES_PER_RUN : 0), {
    spawn: (id, env) => spawnSync(process.execPath, [scriptPath, '--id', id], { stdio: 'inherit', timeout: 2 * 3600e3, env }),
    exists: existsSync,
    waitReport,
    canDrawNow,
    hasCache,
    baseEnv: { ...process.env, KO_TTS_NO_FALLBACK: '1' },
    log,
  });
  // 끝에 AISVI 광고를 붙인 사본도 새 편에서 다시 만든다(네 편씩 번갈아 쓴다).
  if (rebakeRes.done.length) { const a = spawnSync(process.execPath, [resolve(ROOT, 'scripts/video/make-brand-card.mjs'), '--pool', '--aisvi'], { cwd: ROOT, encoding: 'utf8', timeout: 20 * 60_000 }); log(`광고 사본: ${String(a.stdout + a.stderr).trim().split('\n').slice(-3).join(' | ').slice(0, 300)}`); }
  if (rebakeRes.timedOut) process.exit(0);
  if (rebakeRes.quotaHit) quotaHit = true;
  for (const sp of listSpares(POOL).filter((x) => !x.dir.endsWith('.part'))) {
    if (quotaHit) break;
    if (!(await import('../lib/thumb-gate.mjs')).gateOn()) break;   // 11/02: 관문 꺼짐 — 표지 점검 안 함
    for (let w = 0; await isReportPipelineRunning().catch(() => false); w++) {
      if (w >= 24) { log('보고서가 2시간 넘게 돈다 — 여기서 멈추고 다음 실행에 맡긴다'); process.exit(0); }
      if (w === 0) log('보고서 생성 중 — 끝날 때까지 기다린다');
      await new Promise((r) => setTimeout(r, 300_000));
    }
    try {
      await coverCheck(sp.dir, { canDraw });
    }
    catch (e) {
      if (e.quota) { onQuota(e); quotaHit = true; break; }
      log(`  표지 점검 실패(${sp.meta.id}) — 건너뜀: ${String(e?.message ?? e).slice(0, 100)}`);   // 발행이 그 편을 막 가져갔을 수 있다
    }
  }
  const { loadGuide, pickCombo, balanceToPool } = await import('../lib/channel-guide.mjs');
  const guide = loadGuide();
  let prevCombo = (() => { const last = listSpares(POOL).filter((x) => !x.dir.endsWith('.part'))[0]?.meta; return last ? { layout: last.layout, motion: last.motion } : null; })();
  for (const item of DATA.items) {
    if (have >= FILL || quotaHit) break;
    if (inPool.has(item.id) || done.has(item.id)) continue;
    if (!canDraw && !hasCache(item.id)) continue;   // 그림 창이 닫혀도 그림이 이미 다 있는 편은 굽는다(새 그림을 안 부른다)
    // 보고서 중엔 무거운 일을 하지 않는다(그림·음성·합성) — 끝날 때까지 기다리고, 2시간 넘으면 다음 실행에 맡긴다.
    for (let w = 0; await isReportPipelineRunning().catch(() => false); w++) {
      if (w >= 24) { log('보고서가 2시간 넘게 돈다 — 여기서 멈추고 다음 실행에 맡긴다'); process.exit(0); }
      if (w === 0) log('보고서 생성 중 — 끝날 때까지 기다린다');
      await new Promise((r) => setTimeout(r, 300_000));
    }
    // 2026-11-13 편마다 채널 지침(data/channel-guide)대로 화면 배치·첫 장면 움직임을 고르고, 자식 프로세스로 굽는다 —
    //   배치(LAYOUT)는 lib/shorts-layout 이 읽을 때 정해지는 값이라 한 프로세스 안에서는 편마다 못 바꾼다(10/28~11/13 전부 classic·still).
    //   바로 앞에 만든 편과 같으면 하나를 바꾼다. 할당량이면 자식이 3 으로 끝나고 여기서 멈춘다.
    // 2026-11-26: 풀이 한쪽(classic·still 10/11)으로 몰려 있으면 모자란 쪽으로 채운다(lib/channel-guide balanceToPool).
    const poolMetas = listSpares(POOL).filter((x) => !x.dir.endsWith('.part')).map((x) => x.meta);
    const combo = balanceToPool(pickCombo(DATA.items.indexOf(item), guide, prevCombo, ['layout', 'motion']), poolMetas, guide, ['layout', 'motion']);
    log(`구성: ${combo.layout}·${combo.motion} (채널 지침) — ${item.id}`);
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--id', item.id],
      { stdio: 'inherit', timeout: 2 * 3600e3, env: { ...process.env, SHORTS_LAYOUT: combo.layout, SHORTS_MOTION: combo.motion } });
    if (child.status === 0) { have++; prevCombo = combo; }
    else if (child.status === 3) { quotaHit = true; break; }
    else log(`  굽기 실패(${item.id}) — 종료 ${child.status ?? child.signal}, 다음 대본으로`);
  }
  if (!canDraw) process.exit(0);   // 그림 창이 아니면 조용히(매시 돈다) — 표지 점검 줄은 위에서 남겼다
  const left = DATA.items.filter((x) => !done.has(x.id) && !existsSync(join(POOL, x.id))).length;   // 아직 안 만든 대본
  log(`풀 ${have}편${have >= FILL ? '' : left ? ` — 목표보다 ${FILL - have}편 모자란다(안 만든 대본 ${left}편 — 다음 실행이 이어서)` : ` — 목표보다 ${FILL - have}편 모자란다(대본이 바닥났다: data/evergreen-shorts.json 에 더 써야 한다)`}`);
  process.exit(0);
}
console.error('사용: --id <id> | --fill <편수>');
process.exit(2);
