#!/usr/bin/env node
/**
 * refresh-flowvium-card.mjs — 쇼츠 끝 flowvium.net 2초 카드를 오늘 사이트 화면으로 다시 굽는다. (2026-09-30)
 *   카드 위쪽 띠가 **사이트 보고서 화면 캡처**라 날짜·지수가 박힌다 — 고정 파일로 두면 몇 주 뒤엔 옛 숫자가 나간다.
 *   아침보고서 뒤(cron 07:45 KST)에 한 번. 임시 파일로 만들어 재고(길이·규격·밝기) 맞을 때만 바꿔 끼운다 —
 *   렌더 중인 쇼츠가 반쯤 쓴 파일을 붙이지 않게(같은 폴더 안 rename 은 한 번에 바뀐다).
 */
import { spawnSync } from 'child_process';
import { existsSync, renameSync, rmSync } from 'fs';
import { resolve } from 'path';
import ffmpegPath from 'ffmpeg-static';
import { ROOT } from './lib/project-root.mjs';
import { brandCardOnly } from './lib/live-switch.mjs';

const OUT = resolve(ROOT, 'assets/outro/flowvium-card.mp4');
const TMP = resolve(ROOT, 'assets/outro/.flowvium-card.tmp.mp4');
const log = (...a) => console.log(new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 19), '[flowvium-card]', ...a);
// 2026-12-25: 수치 없는 카드만 쓰는 동안엔 이 카드가 아무 데도 안 붙는다. 그런데도 만들다 실패하고 20분마다 되풀이해 목소리 하루 한도를 썼다(12/24 58번).
if (brandCardOnly()) { log('수치 없는 카드만 쓴다 — 만들지 않는다'); process.exit(0); }
rmSync(TMP, { force: true });
// 카드 띠: 추천 기록의 **실제** 최고 적중(앞뒤가 맞는 기록만, lib/best-hit). 없으면 사이트 화면으로.
let HIT = null;
try {
  const { openDb } = await import('./lib/db.mjs');
  const { todaysHit } = await import('./lib/best-hit.mjs');
  // 사장님 9/30 "최소 20% 넘는거로 다 해놔" — 실제 수익 20% 이상 전부를 날마다 하나씩 돌린다(lib/best-hit todaysHit — 롱폼 광고와 같은 건).
  const MIN = Number(process.env.FLOWVIUM_HIT_MIN || 20);
  HIT = todaysHit(openDb(), { min: MIN });
  log(HIT ? `실제 수익 ${MIN}% 이상 ${HIT.of}건 — 오늘은 ${HIT.best.ticker} +${HIT.best.pnl}% (평가 ${HIT.evaluated}건 중)` : `실제 수익 ${MIN}% 이상 기록이 없다 — 사이트 화면으로`);
} catch (e) { log(`추천 기록을 못 읽었다 — 사이트 화면으로: ${String(e?.message ?? e).slice(0, 80)}`); }
const r = spawnSync(process.execPath, [resolve(ROOT, 'scripts/video/make-outro-clip.mjs'), '--card', '--brand', 'flowvium', '--out', TMP],
  { cwd: ROOT, encoding: 'utf8', timeout: 5 * 60_000, killSignal: 'SIGKILL', env: { ...process.env, ...(HIT?.best ? { FLOWVIUM_HIT: JSON.stringify(HIT) } : {}) } });
if (r.status !== 0 || !existsSync(TMP)) { log(`만들지 못했다(exit ${r.status}) — 어제 카드를 그대로 쓴다: ${String(r.stderr || r.stdout).trim().split('\n').slice(-2).join(' | ').slice(0, 200)}`); process.exit(1); }
const info = String(spawnSync(ffmpegPath, ['-hide_banner', '-i', TMP], { encoding: 'utf8' }).stderr);
const d = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(info);
const sec = d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0;
const size = /,\s(\d{3,4})x(\d{3,4})[,\s]/.exec(info);
const hz = /(\d+) Hz/.exec(info)?.[1];
const y = /YAVG=([\d.]+)/.exec(String(spawnSync(ffmpegPath, ['-hide_banner', '-ss', '1', '-i', TMP, '-vf', 'signalstats,metadata=print:key=lavfi.signalstats.YAVG', '-frames:v', '1', '-f', 'null', '-'], { encoding: 'utf8' }).stderr))?.[1];
// 12/10 폰 안전영역(lib/shorts-layout SAFE): 글자 자리 밖(위 0~250·오른쪽 x 930~·아래 1400~)의 가장 밝은 값.
//   바탕 그라디언트·빛 번짐은 ~42, 글자는 150 넘는다(옛 카드 실측) — 80 을 넘으면 글자가 밖에 있다.
const { SAFE } = await import('./lib/shorts-layout.mjs');
//   못 재면(ffmpeg 실패·잰 프레임 0) 검정으로 치지 않고 막는다 — 모르면 통과가 아니다.
const outMax = (crop) => {
  const r = spawnSync(ffmpegPath, ['-hide_banner', '-i', TMP, '-an', '-vf', `fps=10,crop=${crop},signalstats,metadata=print:key=lavfi.signalstats.YMAX`, '-f', 'null', '-'], { encoding: 'utf8' });
  const v = [...String(r.stderr).matchAll(/YMAX=(\d+)/g)].map((m) => Number(m[1]));
  return r.status === 0 && v.length ? Math.max(...v) : Infinity;
};
const outside = { 위: outMax(`1080:${SAFE.top}:0:0`), 오른쪽: outMax(`${1080 - SAFE.right}:${SAFE.bottom - SAFE.top}:${SAFE.right}:${SAFE.top}`), 아래: outMax(`1080:${1920 - SAFE.bottom}:0:${SAFE.bottom}`) };
const bad = [
  ...Object.entries(outside).filter(([, v]) => v > 80).map(([k, v]) => `안전영역 ${k} 밝기 ${v}(글자)`),
  !(sec >= 1.8 && sec <= 2.3) && `길이 ${sec.toFixed(2)}초`,
  !(size && size[1] === '1080' && size[2] === '1920') && `규격 ${size?.[0] ?? '?'}`,
  hz !== '44100' && `음성 ${hz ?? '?'}Hz`,
  !(Number(y) > 10 && Number(y) < 245) && `밝기 ${y ?? '?'}`,
].filter(Boolean);
if (bad.length) { rmSync(TMP, { force: true }); log(`재 보니 안 맞다(${bad.join(' · ')}) — 어제 카드를 그대로 쓴다`); process.exit(1); }
renameSync(TMP, OUT);
log(`✅ 바꿔 끼웠다 — ${sec.toFixed(2)}초 · 1080x1920 · ${hz}Hz · 밝기 ${Number(y).toFixed(0)} · 안전영역 밖 최고 ${Math.max(...Object.values(outside))}`);
// 2026-10-23 롱폼(증시 요약) 끝 광고 가로 긴 버전도 같은 날 같은 적중으로 다시 굽는다(make-brief-ads). 실패해도 쇼츠 카드는 이미 바뀌었다.
{
  const a = spawnSync(process.execPath, [resolve(ROOT, 'scripts/video/make-brief-ads.mjs'), '--brand', 'flowvium'],
    { cwd: ROOT, encoding: 'utf8', timeout: 10 * 60_000, killSignal: 'SIGKILL' });
  log(a.status === 0 ? '✅ 롱폼 광고(가로)도 다시 구웠다' : `⚠ 롱폼 광고(가로) 못 구웠다 — 어제 것을 쓴다: ${String(a.stderr || a.stdout).trim().split('\n').slice(-1)[0]?.slice(0, 160)}`);
}
