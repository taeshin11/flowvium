/**
 * opening-check.mjs — 완성 영상의 첫 3초를 잰다. 2026-12-05 신설.
 *
 * 사장님 "영상들이 첫 3초에 임팩트를 줘야되"(Mac mini2 전달 12/05):
 *   0초 화면이 가장 센 장면 · 움직임과 소리는 0.0초부터 · 훅(≤15자)은 0.5초 안 · 3초 안 컷 2~3번 · 0초 관문.
 * 만든 쪽(shorts-opening·vo-lead)이 그렇게 만들어도 **산출물을 잰다** — 종료코드는 화면을 모른다.
 *   12/4 쇼츠 5편 실측: 소리 0.13~0.15초 시작, still 편 0~0.2초 움직임 0.00, 컷은 1.03·2.03초.
 * 재는 것(ffmpeg 만, 1~2초):
 *   soundAt  첫 10ms 창 RMS 가 −45dB 를 넘는 시각(1초 안에 없으면 null)
 *   motion0  0~0.2초 프레임 간 차이 평균(YAVG of tblend difference) — 정지 화면은 정확히 0.00(12/4 still 편).
 *            12/05 첫 실제 렌더(밀기 3초 15%)는 0.25 — 문턱 0.05 는 '움직이나'만 가른다(어두운 사진도 걸리지 않게).
 *   cuts     0~3.2초 화면 바뀜(scene>0.04) 시각들 — 같은 사진을 당긴 컷도 잡히는 문턱(12/4 실측 1.03·2.03 검출)
 *   y0       0초 화면 밝기(YAVG) — 검은 화면이면 낮다
 *   hookMax  0.5초 화면 위 띠(hookFrac) 가장 밝은 값 — 훅 글자(흰·노랑)가 있으면 높다
 */
import { spawnSync } from 'child_process';
import { createRequire } from 'module';

const FF = createRequire(import.meta.url)('ffmpeg-static');
export const LIMITS = { soundAt: 0.05, motion0: 0.05, cuts: 2, cutWindow: 3.0, y0: 20, hookMax: 180 };

/** 측정값 → 문제 목록(빈 배열이면 통과). 이름 머리말: 소리·움직임·컷·0초 화면·훅. */
export function judgeOpening(m, L = LIMITS) {
  const p = [];
  if (m.soundAt == null || m.soundAt > L.soundAt) p.push(`소리 ${m.soundAt == null ? '1초 안에 없음' : `${m.soundAt.toFixed(2)}초에 시작`}(≤${L.soundAt})`);
  if (!(m.motion0 > L.motion0)) p.push(`움직임 0~0.2초 ${Number(m.motion0 ?? 0).toFixed(2)}(>${L.motion0})`);
  const n = (m.cuts ?? []).filter((t) => t > 0 && t <= L.cutWindow).length;
  if (n < L.cuts) p.push(`컷 3초 안 ${n}번(≥${L.cuts})`);
  if (!(m.y0 > L.y0)) p.push(`0초 화면 밝기 ${Number(m.y0 ?? 0).toFixed(0)}(>${L.y0})`);
  if (!(m.hookMax >= L.hookMax)) p.push(`훅 0.5초 위 띠 밝기 ${Number(m.hookMax ?? 0).toFixed(0)}(≥${L.hookMax})`);
  return p;
}

const run = (args) => String(spawnSync(FF, ['-hide_banner', ...args, '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 1 << 26 }).stderr ?? '');
const vals = (s, key) => [...s.matchAll(new RegExp(`${key}=(-?[\\d.]+|-inf)`, 'g'))].map((x) => (x[1] === '-inf' ? -120 : Number(x[1])));

/** @param {string} video  @param {{hookFrac:number}} o  hookFrac = 위 띠 높이 / 화면 높이 */
export function measureOpening(video, { hookFrac }) {
  const a = run(['-t', '1', '-i', video, '-vn', '-af', 'asetnsamples=n=441,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level']);
  const db = vals(a, 'lavfi.astats.Overall.RMS_level');
  const i = db.findIndex((x) => x > -45);
  const soundAt = i < 0 ? null : Math.round(i * 0.01 * 100) / 100;
  const mo = vals(run(['-t', '0.23', '-i', video, '-an', '-vf', 'tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG']), 'lavfi.signalstats.YAVG');
  const motion0 = mo.length ? mo.reduce((s, x) => s + x, 0) / mo.length : 0;
  // metadata=print 은 'pts_time:1.03' 처럼 쌍점으로 찍는다(= 가 아니다).
  const cuts = [...run(['-t', '3.2', '-i', video, '-an', '-vf', "select='gt(scene,0.04)',metadata=print:key=lavfi.scene_score"]).matchAll(/pts_time:([\d.]+)/g)]
    .map((x) => Math.round(Number(x[1]) * 100) / 100);
  const y0 = vals(run(['-i', video, '-an', '-frames:v', '1', '-vf', 'signalstats,metadata=print:key=lavfi.signalstats.YAVG']), 'lavfi.signalstats.YAVG')[0] ?? 0;
  const hookMax = vals(run(['-ss', '0.5', '-i', video, '-an', '-frames:v', '1', '-vf', `crop=iw:ih*${hookFrac}:0:0,signalstats,metadata=print:key=lavfi.signalstats.YMAX`]), 'lavfi.signalstats.YMAX')[0] ?? 0;
  return { soundAt, motion0: Math.round(motion0 * 100) / 100, cuts, y0: Math.round(y0), hookMax };
}
