#!/usr/bin/env node
/**
 * video-publish.mjs — 영상 1편을 **만들고 올린다**. 스케줄러가 부르는 한 줄짜리 진입점.
 *
 * 왜 따로 두는가(2026-08-28): 지금까지 렌더와 업로드를 사람이 각각 손으로 돌렸다.
 *   "왜 자동으로 안 올라왔지" — 자동화가 아예 없었기 때문이다.
 *   렌더만 도는 크론을 만들면 "만들었는데 안 올라간" 상태가 생긴다. 한 단위로 묶는다.
 *
 * 제목·설명은 **이번 편이 실제로 다룬 이슈**에서 만든다. 사람이 매번 쓸 수 없고,
 *   지어내면 미끼가 된다 — 헤드라인에 있는 말만 쓴다.
 *
 * 사용: node scripts/video-publish.mjs [--locale en] [--dry-run] [--privacy public]
 */
import { spawnSync, execSync } from 'node:child_process';
import { buildTitle, buildDescription, buildTags, orderForTitle } from './lib/video-meta.mjs';
// 2026-09-03: .env.local 을 읽지 않고 있었다. 후원 계좌(DONATION_ACCOUNT)가 거기 있는데
//   안 읽으면 설명란에서 그 줄이 **조용히 빠진 채** 발행된다. 조용한 누락이 제일 나쁘다.
import { loadEnvLocal } from './lib/llm-config.mjs';
import { rightsClearOnly, logPictures } from './lib/rights-mode.mjs';
loadEnvLocal();
import { existsSync, statSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { recentFolded, recordFolded, FOLD_TTL_H } from './lib/folded-issues.mjs';
import { resolve, join } from 'node:path';
import { ROOT } from './lib/project-root.mjs';
import { resolveMediaRoot } from './lib/media-root.mjs';
import { envValue } from './lib/footage.mjs';
import { readLog } from './lib/edition-log.mjs';
import { isReportPipelineRunning } from './lib/report-running.mjs';
import { loadavg, cpus, tmpdir } from 'node:os';
import { waitForLoad } from './lib/load-wait.mjs';
import { parseTrial, trialPhase, TRIAL_ENV, recordTrialVideo } from './lib/slot-trial.mjs';

const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const LOCALE = arg('--locale', 'en');
const DRY = argv.includes('--dry-run');
const node = process.execPath;
const t0 = Date.now();
// 2026-09-03: toISOString 은 **UTC** 다. 이 저장소의 다른 로그(cron·report)는 전부 KST 라
//   video.log 만 9시간 어긋나 있었다 — 실제로 내가 "다음 21:00" 이라고 잘못 말한 적이 있다.
//   보는 사람의 시계와 같은 시각을 쓴다.
const log = (...a) => console.log(
  new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 19), '[publish]', ...a);

// 출력을 **그대로 흘려보낸다**(inherit). 모아 뒀다가 끝에 뱉으면 6분짜리 렌더 중에
//   아무것도 안 보여서 멈춘 건지 도는 건지 알 수 없다(2026-08-28).
//   메타데이터는 stdout 이 아니라 편성 기록에서 읽으므로 캡처할 이유도 없다.
// exit 3 = "이번엔 낼 것이 없다". 실패가 아니다 —
//   중복 이슈, 소재 없음, 한국어 이슈 없음일 때 렌더가 스스로 회차를 거른다.
//   2026-09-05: 이 구분을 여기서 안 해서, 09:00 정기 실행이 정상적으로 회차를 걸렀는데도
//   **스택 트레이스를 뱉고 exit 1 로 죽었다**(launchd 가 실패로 기록). 감시기도 헛울린다.
//   거른 것과 고장난 것은 로그에서 한눈에 갈려야 한다.
const NOTHING_TO_PUBLISH = 3;
// 2026-10-20: 업로드에 상한이 없었다 — 소켓 하나가 멎으면 이 프로세스가 락을 쥔 채 영영 살아 있고
//   뒤 슬롯은 '건너뜀 … 겹치지 않는다'(정상처럼 읽힘)로 끝났다(lib/upload-timeout.test). 렌더에는 이미 상한이 있다.
const UPLOAD_TIMEOUT_MS = Number(process.env.VIDEO_UPLOAD_TIMEOUT_MIN || 15) * 60_000;
const run = (args, label, timeoutMs = 0) => {
  const r = spawnSync(node, args, { cwd: ROOT, stdio: 'inherit', ...(timeoutMs ? { timeout: timeoutMs, killSignal: 'SIGKILL' } : {}) });
  if (r.error?.code === 'ETIMEDOUT') throw new Error(`${label} 시간 초과(${Math.round(timeoutMs / 60000)}분)로 끊었다 — 멎은 것. 올라갔는지 스튜디오·shorts-reconcile 로 확인할 것`);
  if (r.error) throw new Error(`${label} 실행 실패: ${r.error.message}`);
  if (r.status === NOTHING_TO_PUBLISH) {
    // 첫 낱말이 '건너뜀' 이어야 한다 — check-stall 이 `[publish] (렌더 시작|시작 가능|건너뜀|끝 ·)`
    //   로 마무리를 찾는다. '건너뛴다' 로 적었더니 마무리로 안 세어 "160분째 마무리 없음" 으로
    //   헛경보가 났다(실측). 감시기의 어휘가 계약이다.
    log(`건너뜀 — ${label} 단계에서 이번 회차는 낼 것이 없다(고장 아님). 다음 슬롯에 다시 시도한다.`);
    process.exit(NOTHING_TO_PUBLISH);
  }
  if (r.status !== 0) throw new Error(`${label} 실패 (exit ${r.status}) — 위 출력을 볼 것`);
};

// 2026-10-19 시험 칸(lib/slot-trial) — `--trial YYYY-MM-DD:YYYY-MM-DD`(한국 날짜). 기간 밖이면 아무것도 안 하고,
//   안이면 **그날 기사 풀의 새 이슈만**·예비 없이 낸다(Mac mini2 사장님 결정: 서로 다른 이슈가 충분한 날만). 낼 것이 없으면 거른다.
const TRIAL_ARG = arg('--trial', null);
const TRIAL = TRIAL_ARG ? parseTrial(TRIAL_ARG) : null;
if (TRIAL_ARG) {
  if (!TRIAL) { console.error(`❌ --trial 기간이 깨졌다: ${TRIAL_ARG}`); process.exit(1); }
  const ph = trialPhase(Date.now(), TRIAL);
  if (ph !== 'active') { log(`건너뜀 — 시험 칸 ${TRIAL_ARG} ${ph === 'before' ? '시작 전' : '끝남'}(고장 아님)`); process.exit(0); }
  Object.assign(process.env, TRIAL_ENV);
  log(`시험 칸 ${TRIAL_ARG} — 그날 기사 풀의 새 이슈만, 예비 안 씀`);
}

let LOAD_SPARE_ONLY = null;   // 부하가 끝내 높으면 사유 문자열 — 렌더 없이 예비만 올린다(아래 1. 렌더)
// 썸네일 관문 미달로 다시 불린 회차(아래 '썸네일 관문') — 렌더 없이, 표지가 미리 통과한 상식 편만. 없으면 이 슬롯은 건너뛴다.
const RESERVE_ONLY = process.env.VIDEO_PUBLISH_RESERVE_ONLY || null;
// ── 0. 기계가 감당할 수 있는가 ──────────────────────────────────────────────
// 왜 필요한가(2026-08-29): 이 기계는 GPU 가 하나고 보고서·임베딩·웹서버가 같이 산다.
//   내가 립싱크를 돌렸을 때 부하가 56 까지 올라 **운영 사이트가 502** 를 냈다.
//   스케줄이 하루 5번 도는데 그때마다 이런 일이 나면 안 된다.
//
// 두 가지를 본다:
//   ① 보고서 파이프라인이 도는가 — 단일 GPU 라 끼어들면 서로 굶는다(report-running.mjs 의 판단을 그대로 쓴다).
//   ② 부하가 이미 높은가 — 코어 수 대비 기준을 넘으면 이번 회차는 건너뛴다.
// 건너뛰는 게 손해처럼 보이지만, 사이트를 내리는 것보다는 한 편 빠지는 게 낫다.
{
  const skipGuard = argv.includes('--force') || !!RESERVE_ONLY;   // 다시 불린 회차는 부모가 이미 기다렸다
  const busy = await isReportPipelineRunning().catch(() => false);
  const cores = cpus().length || 8;
  const load1 = loadavg()[0];
  const limit = Number(arg('--max-load', String(cores * 0.9)));
  // 2026-09-03: 종전엔 여기서 그냥 나갔다. 실측 결과 **건너뛴 11회가 전부 이 사유**였고,
  //   그래서 하루 5편 예약이 실제로는 절반만 나갔다(사용자 "하루에 5번 올라가는 거 맞지?").
  //   렌더는 1.5분인데 다음 슬롯은 몇 시간 뒤다 — 포기할 게 아니라 **기다리는 게 맞다**.
  //   보고서는 30~60분이면 끝난다. 그 안에 비면 그 회차를 살린다.
  const WAIT_MAX_MS = Number(process.env.VIDEO_GPU_WAIT_MIN || 75) * 60_000;

  // 2026-09-06 사용자 "같이는 못해?" — 재보니 **같이 돌 수 있다.**
  //   실측(오후 보고서 생성 중): 부하 1.52 / 한계 10.8 — 14%뿐이다.
  //   27B 는 MPS 를 기다리느라 CPU 는 놀고 있고, 가중치가 메모리 맵이라 RSS 도 3.1GB 다.
  //   48GB 중 쓸 수 있는 게 ~16GB 남아 있어 4B + TTS 를 얹을 자리가 있다.
  //   무조건 기다리던 규칙은 과했다 — 60분 주기에서는 그 대기가 슬롯을 통째로 먹는다.
  //   다만 조건 없이 끼어들진 않는다. 보고서가 도는 동안에는 **더 엄한 잣대**를 쓴다:
  //     · 부하가 코어의 절반 미만이고
  //     · 쓸 수 있는 메모리가 8GB 이상일 때만 같이 돈다.
  //   (2026-08-29 립싱크가 부하 56 을 만들어 사이트가 502 를 낸 적이 있다. 그 선은 지킨다.)
  const SIDE_LOAD = Number(process.env.VIDEO_SIDE_LOAD || cores * 0.5);
  const freeGb = (() => {
    try {
      const vm = execSync('vm_stat', { encoding: 'utf8' });
      const pg = Number((vm.match(/page size of (\d+)/) ?? [])[1] ?? 16384);
      const get = (k) => Number((vm.match(new RegExp(`${k}:\\s+(\\d+)`)) ?? [])[1] ?? 0);
      return (get('Pages free') + get('Pages inactive') + get('Pages speculative')) * pg / 1073741824;
    } catch { return 0; }
  })();
  // 2026-09-06: 이 기준이 **8GB** 였다. 보고서가 도는 동안 이 기계의 여유 메모리는 4~5GB 라
  //   조건이 영원히 성립하지 않았다 — 20·21·22·23시 회차가 연달아 건너뛰어졌다.
  //   숫자를 감으로 낮추지 않고 **보고서가 도는 중에 실제로 렌더를 돌려 쟀다**:
  //     시작 시 여유 12.5GB → 렌더 중 최저 **1.08GB** → 종료 후 회복. 3분 소요, 서버 무사.
  //   영상 레인은 모델을 새로 적재하지 않는다(:8001 에 이미 떠 있는 4B 를 부른다).
  //   실제로 필요한 건 ffmpeg 여유분이다. 측정 최저 1.08GB 에 여유를 두어 3GB 로 잡는다.
  const canShare = busy && load1 < SIDE_LOAD && freeGb >= Number(process.env.VIDEO_SIDE_FREE_GB || 3);
  if (!skipGuard && busy && canShare) {
    log(`보고서와 나란히 진행한다 — 부하 ${load1.toFixed(1)} < ${SIDE_LOAD.toFixed(1)} · 여유 메모리 ${freeGb.toFixed(1)}GB`);
  } else if (!skipGuard && busy) {
    log(`보고서 파이프라인이 도는 중 — 최대 ${Math.round(WAIT_MAX_MS / 60000)}분 기다린다(단일 GPU 경합).`);
    const until = Date.now() + WAIT_MAX_MS;
    let free = false;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 120_000));
      if (!(await isReportPipelineRunning().catch(() => false))) { free = true; break; }
    }
    if (!free) {
      log(`건너뜀 — ${Math.round(WAIT_MAX_MS / 60000)}분을 기다렸는데도 보고서가 안 끝났다. 다음 슬롯에 맡긴다.`);
      process.exit(0);
    }
    log(`보고서 종료 확인 — ${Math.round((WAIT_MAX_MS - (until - Date.now())) / 60000)}분 대기 후 진행한다.`);
  }
  if (!skipGuard && load1 > limit) {
    // 2026-09-28: 종전엔 여기서 바로 나갔다 — 9/27 21:45 회차가 예비가 있는데도 통째로 빠졌다(한 달 3번).
    //   ① 잠깐(기본 15분) 내려가길 기다린다. ② 그래도 높으면 **렌더 없이 예비만** 올린다 — 예비 업로드는 부하와 무관하다.
    const waitMin = Number(process.env.VIDEO_LOAD_WAIT_MIN ?? 15);
    log(`부하 ${load1.toFixed(1)} > 한계 ${limit.toFixed(1)} (코어 ${cores}) — 최대 ${waitMin}분 내려가길 기다린다`);
    const w = await waitForLoad({ limit, waitMs: waitMin * 60_000 });
    if (w.ok) log(`부하 ${w.load.toFixed(1)} — ${Math.round(w.waitedMs / 60000)}분 기다린 뒤 진행한다`);
    else LOAD_SPARE_ONLY = `부하 ${w.load.toFixed(1)} > 한계 ${limit.toFixed(1)} (${waitMin}분 기다림) — 렌더하지 않는다`;
  }
  if (RESERVE_ONLY) LOAD_SPARE_ONLY = RESERVE_ONLY;
  if (!LOAD_SPARE_ONLY) log(`시작 가능 — 부하 ${load1.toFixed(1)} / 한계 ${limit.toFixed(1)} · 보고서 ${busy ? '실행중' : '유휴'}`);
}

// 하루 총량을 먼저 본다. 진입점이 슬롯·백필 둘이라 각자 정상 동작하면서 합계가 넘칠 수 있다
//   — 2026-09-06 에 그렇게 21편이 나갔고 이틀 뒤 채널 조회수가 1/3 로 떨어졌다.
{
  // ⚠ openDb() 는 싱글턴이다 — 여기서 close() 하면 이후 markShortsPublished 가 죽는다.
  //   2026-09-10 09:20 회차가 실제로 그렇게 됐다(업로드 성공, 원장 기록 실패). 검사가 스스로 연다.
  const { checkBudget } = await import('./lib/channel-budget.mjs');
  const budget = checkBudget('publish');
  if (!budget.ok) {
    log(`오늘 몫을 다 썼다 — ${budget.reason}. 올리지 않고 끝낸다`);
    process.exit(3);   // 3 = 올릴 게 없음(재시도 가능). 실패가 아니다.
  }
  log(`오늘 ${budget.used}/${budget.limit}편 — ${budget.allowance}편 남음`);
}

// ── 0.5 한 번에 한 회차 (2026-09-25) ──────────────────────────────────────────
//   정규 회차와 백필이 같은 작업 폴더($TMPDIR/flowvium-shorts — make-shorts 가 시작 때 지운다)와
//   같은 산출물(shorts-ko.mp4)을 쓴다. 9/24 11:10 정규 렌더 중에 11:15:04 백필이 또 렌더를 시작했다 —
//   정규가 1초 뒤 끝나 넘어갔을 뿐이다. 모든 경로(정규·백필·수동)가 여기를 지나므로 여기서 잡는다.
//   정규는 15분까지 기다리고, 백필(VIDEO_LOCK_WAIT_MIN=0)은 바로 물러난다 — 다음 백필이 다시 본다.
{
  const { acquireRunLock } = await import('./lib/run-lock.mjs');
  const waitMin = Number(process.env.VIDEO_LOCK_WAIT_MIN ?? 15);
  // 썸네일 관문 미달로 부모가 다시 부른 회차는 부모가 락을 쥐고 기다린다 — 같은 락을 다시 잡으려 하면 서로 기다린다.
  const heldByParent = RESERVE_ONLY && process.env.VIDEO_PUBLISH_PARENT_PID === String(process.ppid);
  const lock = heldByParent ? { ok: true } : await acquireRunLock(resolve(ROOT, 'logs/video-publish.lock'), {
    waitMs: waitMin * 60_000, pollMs: 10_000, label: process.env.SHORTS_PREFER_PROUD === '1' ? 'backfill' : 'regular' });
  if (!lock.ok) {
    log(`건너뜀 — 다른 회차(${lock.holder?.label ?? '?'} · pid ${lock.holder?.pid ?? '?'})가 아직 돈다(${waitMin}분 기다림). 같은 작업 폴더를 쓰므로 겹치지 않는다`);
    process.exit(NOTHING_TO_PUBLISH);
  }
}

// ── 1. 렌더 ────────────────────────────────────────────────────────────────
// 2026-09-03 (사용자 "그냥 쇼츠만 하자"): 기본 포맷이 세로 쇼츠다.
//   가로 6분짜리는 --format=long 으로 남겨 둔다 — 지운 게 아니라 부르지 않을 뿐이다.
const FORMAT = arg('--format', 'shorts');
const isShorts = FORMAT === 'shorts';
// 2026-09-04 (--use-existing): **이미 만들어 둔 파일을 그대로 올린다.**
//   종전엔 발행할 때마다 렌더를 다시 돌렸다. 그래서 사람이 눈으로 확인한 영상과
//   실제로 올라간 영상이 **다른 것**이었다 — 오늘 아침 확인본의 훅은 "7월 흑자 420억, 이유?" 였는데
//   올라간 것은 "반도체 표적관세" 였다. 확인의 의미가 없다.
//   4B 모델은 같은 프롬프트에도 회차마다 다르게 낸다. 보고 올리려면 그 파일을 올려야 한다.
//   정기 발행은 확인할 사람이 없으므로 종전대로 새로 만든다(기본값).
const USE_EXISTING = argv.includes('--use-existing');
// 2026-09-28: 쇼츠는 **로컬 스테이지**에서 만들고 거기서 올린다. 드라이브는 올린 뒤 보관만(lib/media-stage).
//   9/28 21:45: 렌더 3번이 드라이브 shorts-ko.mp4 쓰기에서 EDEADLK 로 죽고 예비 복사도 같은 오류 — 회차가 통째로 빠졌다.
//   --use-existing 은 사람이 확인한 드라이브 파일을 그대로 올리는 것이라 그대로 둔다.
const STAGE = isShorts && !USE_EXISTING ? mkdtempSync(join(tmpdir(), 'flowvium-stage-')) : null;
if (STAGE) process.on('exit', () => { try { rmSync(STAGE, { recursive: true, force: true }); } catch { /* 임시폴더 */ } });
if (USE_EXISTING) {
  log('--use-existing — 이미 만들어 둔 파일을 그대로 올린다(렌더 생략)');
} else {
  log(`렌더 시작 (locale=${LOCALE} · 포맷 ${FORMAT})`);
  // 2026-09-06 사용자 "올릴수없는게 말이되니? 고쳐서라도 올려야지".
  //   한 이슈가 안 되면(사진 부족·대본 실패) 회차를 버리지 않고 **다른 이슈로 다시 시도**한다.
  //   렌더는 중앙값 3분이라 두세 번 더 해볼 여유가 있다 — 슬롯을 통째로 버리는 것보다 낫다.
  const TRIES = Number(process.env.VIDEO_RENDER_TRIES || 3);
  const tried = [];
  // 2026-12-16: 앞 회차들에서 접힌 이슈도 뺀다(lib/folded-issues, 6시간) — 같은 날 gpu 5번·한반도 4번을 매 회차 다시 시도해 접었다.
  const FOLDED_FILE = resolve(ROOT, 'logs/shorts-folded.json');
  const folded = isShorts ? recentFolded(FOLDED_FILE) : [];
  if (folded.length) log(`앞 회차에서 접힌 이슈 ${folded.length}건은 이번에 시도하지 않는다 (${folded.join(', ')})`);
  let rendered = false;
  // 2026-09-26 사장님 "시간이 지나서 못올린다는게 말이됨? 예비를 계속 뽑아놔야지".
  //   21:45 회차가 렌더 중 1시간 44분 멈춰(Dropbox 락 open) 통째로 안 나갔다. 두 가지를 둔다:
  //   ① 렌더 한 번에 시간 한도(기본 25분 — Omni 생성 10분 + 렌더 12분 여유). 넘으면 죽이고 **다시 시도하지 않는다**
  //      (또 25분을 쓰면 그 시각이 지나간다). ② 실패·한도 초과·낼 것 없음이면 **예비**(scripts/shorts-spare.mjs 가
  //      미리 만들어 둔 것, 6시간 안 · 아직 안 나간 이슈)를 올린다. SHORTS_SPARE=0 으로 끈다.
  const RENDER_TIMEOUT_MS = Number(process.env.VIDEO_RENDER_TIMEOUT_MIN || 25) * 60_000;
  // 2026-09-27 구독 권유 A/B: 누적 편수 % 4 < 2 → 붙인다(제목 방식 짝홀과 2×2). SHORTS_SUB_CTA 가 주어지면 그 값.
  let SUB_CTA_ENV = process.env.SHORTS_SUB_CTA ?? '0';
  // 2026-09-30 끝 광고 카드 — 네 편씩 aisvi/flowvium 번갈아(lib/promo-card). SHORTS_PROMO 가 주어지면 그 값.
  // 2026-09-30 실험 칸(lib/explore-slot) — 여섯 편에 한 편은 적게 다룬 주제로. SHORTS_EXPLORE 가 주어지면 그 값.
  let EXPLORE_ENV = process.env.SHORTS_EXPLORE ?? '0';
  if (isShorts && process.env.SHORTS_EXPLORE == null) {
    try { EXPLORE_ENV = (await import('./lib/explore-slot.mjs')).exploreFor((await import('./lib/db.mjs')).shortsPublishedCount()) ? '1' : '0'; }
    catch { /* 모르면 실험 안 함 */ }
  }
  // 2026-10-02 트렌드 칸 — 여섯 편에 한 편(실험 칸과 안 겹친다). SHORTS_TREND 가 주어지면 그 값.
  let TREND_ENV = process.env.SHORTS_TREND ?? '0';
  if (isShorts && process.env.SHORTS_TREND == null) {
    try { TREND_ENV = (await import('./lib/explore-slot.mjs')).trendFor((await import('./lib/db.mjs')).shortsPublishedCount()) ? '1' : '0'; }
    catch { /* 모르면 안 함 */ }
  }
  // 2026-11-13 구성 갈래(화면 배치·첫 문장·첫 장면 움직임)는 주간 채널 지침(data/channel-guide/flowvium-shorts.json)만 따른다
  //   — 사장님 11/12 "템플릿 복붙 줄이고 편마다 구성 다르게, 제작은 그 파일만". 종전 explore-slot 고정 비율(25/75·50/50·50/50)은
  //   지침이 없거나 깨졌을 때의 기본값으로만 남는다(lib/channel-guide DEFAULT_GUIDE). 바로 앞 편과 셋이 같으면 하나를 바꾼다.
  //   SHORTS_LAYOUT·SHORTS_OPENER·SHORTS_MOTION 이 주어지면 그 값(손 실행·시험).
  let LAYOUT_ENV = process.env.SHORTS_LAYOUT ?? 'classic';
  let OPENER_ENV = process.env.SHORTS_OPENER ?? 'question';
  let MOTION_ENV = process.env.SHORTS_MOTION ?? 'still';
  if (isShorts) {
    try {
      const { loadGuide, pickCombo, armFor } = await import('./lib/channel-guide.mjs');
      const db = await import('./lib/db.mjs');
      // 2026-11-18: 한 이슈 편의 첫 문장은 대본 뼈대(lib/shorts-skeleton, make-shorts 가 고름)가 정한다 — opener 는 브리핑 편에만 쓰인다.
      //   그래서 '앞 편과 같은 구성이면 하나 바꾸기' 는 실제로 화면이 달라지는 배치·움직임으로만 한다(opener 를 바꿔 피한 척하지 않게).
      const guide = loadGuide(), seed = db.shortsPublishedCount();
      const combo = pickCombo(seed, guide, db.lastShortsCombo(), ['layout', 'motion']);
      if (process.env.SHORTS_LAYOUT == null) LAYOUT_ENV = combo.layout;
      if (process.env.SHORTS_OPENER == null) OPENER_ENV = armFor(seed, 'opener', guide);
      if (process.env.SHORTS_MOTION == null) MOTION_ENV = combo.motion;
      log(`구성: ${combo.layout}·${combo.motion} (채널 지침) · 브리핑 첫 문장 ${OPENER_ENV}`);
    } catch (e) { log(`채널 지침을 못 읽음 — 기본 구성: ${String(e?.message ?? e).slice(0, 80)}`); }
  }
  // 2026-11-27 mini2: 11/24 변경(시리즈 표지·돈 훅)을 11/30 까지 편마다 번갈아(lib/series-ab). 손 실행 SHORTS_ARM 이 주어지면 그 값.
  let ARM_ENV = {};
  if (isShorts) {
    try {
      const { seriesArm, armEnv } = await import('./lib/series-ab.mjs');
      const db = await import('./lib/db.mjs');
      ARM_ENV = armEnv(process.env.SHORTS_ARM ?? seriesArm({ lastArm: db.lastShortsArm() }));
      log(`11/24 변경 갈래: ${ARM_ENV.SHORTS_ARM}${ARM_ENV.SHORTS_ARM === 'B' ? ' (표지·돈 훅 끔)' : ''}`);
    } catch (e) { log(`갈래를 못 고름 — 지금 모습(A): ${String(e?.message ?? e).slice(0, 80)}`); }
  }
  // 2026-11-02 기업·증시 칸(45%) — lib/explore-slot marketFor, shorts-market-slot.test. SHORTS_MARKET 이 주어지면 그 값.
  let MARKET_ENV = process.env.SHORTS_MARKET ?? '0';
  if (isShorts && process.env.SHORTS_MARKET == null) {
    try { MARKET_ENV = (await import('./lib/explore-slot.mjs')).marketFor((await import('./lib/db.mjs')).shortsPublishedCount()); }
    catch { /* 모르면 지금 순서 */ }
  }
  let PROMO_ENV = process.env.SHORTS_PROMO ?? 'aisvi';
  if (isShorts && process.env.SHORTS_PROMO == null) {
    try { PROMO_ENV = (await import('./lib/promo-card.mjs')).promoFor((await import('./lib/db.mjs')).shortsPublishedCount()); }
    catch { /* 모르면 기본(aisvi) */ }
  }
  if (isShorts && process.env.SHORTS_SUB_CTA == null) {
    try {
      const { subCtaFor } = await import('./lib/sub-cta.mjs');
      SUB_CTA_ENV = subCtaFor((await import('./lib/db.mjs')).shortsPublishedCount()) ? '1' : '0';
    } catch { /* 모르면 안 붙인다 */ }
  }
  // 2026-10-28 상시 쇼츠 풀(Mac mini2, 사장님 위임 "테크이슈와 같은 규칙, 36시간치") — 뉴스 예비도 없을 때 날짜·가격 없는
  //   주식 상식 한 편(scripts/video/make-evergreen-short.mjs). **렌더가 실패·지연·부하로 못 돌 때만** 쓴다 —
  //   '새 뉴스가 없어 거른' 회차(exit 3 만 세 번)는 정상 건너뜀이라 { evergreen: false } 로 부른다.
  let QUEUED = false;
  const useSpare = async (why, { evergreen = true } = {}) => {
    if (!isShorts || process.env.SHORTS_SPARE === '0') return false;
    try {
      const { pickSpare, promoteSpare, spareDir, pickEvergreen, evergreenDir, coverPassed } = await import('./lib/shorts-spare.mjs');
      const { gateOn } = await import('./lib/thumb-gate.mjs');
      const { musicOk } = await import('./lib/spare-music.mjs');   // 12/25 지금 쓰는 곡으로 만든 편만
      const { recentShortsIssues, normalizeIssueKey } = await import('./lib/db.mjs');
      const pub = recentShortsIssues(24);
      const { lastShortsCombo } = await import('./lib/db.mjs');
      const prev = lastShortsCombo();   // 2026-11-24 예비·상시 편도 앞 편과 다른 구성부터(lib/shorts-spare preferOtherCombo)
      // 썸네일 관문 미달로 다시 불린 회차는 뉴스 예비를 쓰지 않는다 — 그건 올리기 직전에 매겨야 하고, 떨어지면 또 돌아온다.
      const sp = RESERVE_ONLY || QUEUED ? null : pickSpare({ dir: spareDir(), maxAgeH: Number(process.env.SHORTS_SPARE_MAX_AGE_H || 6),
        isPublished: (k) => pub.has(normalizeIssueKey(k)), prev, ok: rightsClearOnly() ? (s) => s.meta.rightsClear === true : undefined });
      if (!sp && evergreen) {
        const ever = recentShortsIssues(24 * 3650);   // 상식 편은 한 번만 — 기한 없이 본다
        // 10/28 저녁 사장님: 점수를 못 받은 썸네일은 안 올린다 → 상식 편은 표지가 미리 통과한 것만(evergreen-fill 표지 점검).
        const ev = pickEvergreen({ dir: evergreenDir(), isPublished: (k) => ever.has(normalizeIssueKey(k)), ok: (s) => musicOk(s.meta) && (!gateOn() || coverPassed(s)), prev });   // 11/02: 관문을 끄면 표지 통과를 안 따진다
        if (ev) {
          const { promoFor } = await import('./lib/promo-card.mjs'); const { shortsPublishedCount } = await import('./lib/db.mjs');
          const done = promoteSpare(ev, STAGE, LOCALE, { promo: promoFor(shortsPublishedCount()) });
          log(`끝 카드: ${done.promo ?? '없음'}`);
          log(`예비로 올린다 — ${why} · 뉴스 예비가 없어 상시 쇼츠 "${ev.meta.title}"`);
          return true;
        }
        log(`상시 쇼츠 풀에 표지 통과한 편이 없다 — ${why}`);
      }
      if (!sp) { log(`예비 없음 — ${why}`); return false; }
      const r = promoteSpare(sp, STAGE, LOCALE);
      log(`끝 카드: ${r.promo ?? '없음'}`);
      log(`예비로 올린다 — ${why} · 예비 "${r.keyword}" (${Math.round((Date.now() - sp.createdAt) / 60000)}분 전에 만든 것)`);
      return true;
    } catch (e) { log(`예비를 못 썼다: ${String(e?.message ?? e).slice(0, 80)}`); return false; }
  };
  // 2026-12-23 골라 둔 편(lib/queued-short)이 있으면 이 칸은 그 편이 대신 나간다 — 편수는 그대로.
  if (isShorts && !RESERVE_ONLY && !DRY) {
    const dir = (await import('./lib/queued-short.mjs')).takeQueued();
    if (dir) { QUEUED = true; process.env.SHORTS_EVERGREEN_DIR = dir; LOAD_SPARE_ONLY = '골라 둔 편이 이 칸을 대신한다'; }
  }
  if (LOAD_SPARE_ONLY) {
    if (await useSpare(LOAD_SPARE_ONLY)) rendered = true;
    else if (RESERVE_ONLY) {
      log(`건너뜀 — ${RESERVE_ONLY} · 표지가 통과한 예비가 없어 이 슬롯은 올리지 않는다(점수 없이 올리지 않는다)`);
      const { appendGateLog } = await import('./lib/thumb-gate.mjs');
      appendGateLog({ event: 'skipped', kind: 'shorts', why: RESERVE_ONLY }, resolve(ROOT, 'logs/thumb-gate.jsonl'));
      process.exit(0);
    }
    else { log(`건너뜀 — ${LOAD_SPARE_ONLY} · 예비도 없다. --force 로 무시할 수 있다.`); process.exit(0); }
  }
  for (let a = 1; a <= TRIES && !rendered; a++) {
    const args = isShorts
      ? [resolve(ROOT, 'scripts/video/make-shorts.mjs'), '--seconds', arg('--seconds', '40')]
      : [resolve(ROOT, 'scripts/video/make-issue-video.mjs'), '--locale', LOCALE];
    const spawnedAt = Date.now();
    const FOLD_NOTE = resolve(ROOT, 'logs/last-fold.json');
    if (isShorts) { try { rmSync(FOLD_NOTE, { force: true }); } catch { /* noop */ } }
    const r = spawnSync(node, args, {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, ...(tried.length || folded.length ? { SHORTS_EXCLUDE: [...new Set([...String(process.env.SHORTS_EXCLUDE || '').split(',').map((x) => x.trim()).filter(Boolean), ...folded, ...tried])].join(',') } : {}), ...(isShorts ? { SHORTS_SUB_CTA: SUB_CTA_ENV, SHORTS_PROMO: PROMO_ENV, SHORTS_EXPLORE: EXPLORE_ENV, SHORTS_TREND: TREND_ENV, SHORTS_LAYOUT: LAYOUT_ENV, SHORTS_OPENER: OPENER_ENV, SHORTS_MOTION: MOTION_ENV, SHORTS_MARKET: MARKET_ENV, SHORTS_BRIEF_OK: a >= TRIES ? '1' : '0', ...ARM_ENV } : {}), ...(STAGE ? { SHORTS_OUT_DIR: STAGE } : {}) },
      timeout: RENDER_TIMEOUT_MS, killSignal: 'SIGKILL',
    });
    if (r.error?.code === 'ETIMEDOUT' || r.signal === 'SIGKILL') {
      const why = `렌더가 ${RENDER_TIMEOUT_MS / 60000}분 한도를 넘어 멈췄다(${a}회차)`;
      if (await useSpare(why)) { rendered = true; break; }
      log(`건너뜀 — ${why}, 예비도 없다. 다음 슬롯에 다시 시도한다.`);
      process.exit(NOTHING_TO_PUBLISH);
    }
    if (r.error) throw new Error(`렌더 실행 실패: ${r.error.message}`);
    if (r.status === 0) { rendered = true; break; }
    // 2026-09-08: 대본을 못 만들면 렌더가 exit 1 로 죽었고, 여기서 **회차를 통째로 버렸다**.
    //   실측: 21:45 회차가 "무소속" 한 낱말 때문에 세 번 실패하고 끝났다.
    //   한 이슈가 안 된다고 그 시각을 잃을 이유가 없다 — 다른 이슈로 다시 해 본다.
    //   마지막 시도까지 실패하면 그때 진짜 실패로 올린다.
    if (r.status !== NOTHING_TO_PUBLISH) {
      if (a >= TRIES) {
        if (await useSpare(`렌더 ${TRIES}번 모두 실패(마지막 exit ${r.status})`)) { rendered = true; break; }
        throw new Error(`렌더 실패 (exit ${r.status}) — 위 출력을 볼 것`);
      }
      log(`렌더 ${a}회차가 exit ${r.status} 로 실패했다 — 다른 이슈로 다시 시도한다 (${a + 1}/${TRIES})`);
    }
    // 이번에 시도한 이슈를 빼고 다시 — 무엇을 시도했는지는 렌더가 파일로 남긴다.
    let last = '';
    // 이번 렌더가 쓴 파일일 때만 믿는다 — 고르기 전에 접히면 앞 회차의 이슈가 남아 있다.
    try { if (statSync(resolve(ROOT, 'logs/last-issue.txt')).mtimeMs >= spawnedAt) last = readFileSync(resolve(ROOT, 'logs/last-issue.txt'), 'utf8').trim(); } catch { /* noop */ }
    if (last && !tried.includes(last)) tried.push(last);
    // 대본 규칙으로 접혔다고 이번 렌더가 알린 이슈만 기억한다(logs/last-fold.json) — 모델 장애·사진 부족은 다음 회차에 다시 해 본다.
    if (isShorts && r.status === NOTHING_TO_PUBLISH) {
      try {
        const note = JSON.parse(readFileSync(FOLD_NOTE, 'utf8'));
        if (note?.keyword && !tried.includes(note.keyword)) tried.push(note.keyword);
        if (note?.keyword && recordFolded(FOLDED_FILE, note.keyword)) { log(`"${note.keyword}" 은 대본 규칙으로 접혔다 — ${FOLD_TTL_H}시간 다시 고르지 않는다`); }
      } catch { /* 이번 렌더가 대본 규칙으로 접힌 게 아니다 */ }
    }
    if (a < TRIES) {
      log(`렌더 ${a}회차가 "${last || '?'}" 로 낼 것을 못 만들었다 — 다른 이슈로 다시 시도한다 (${a + 1}/${TRIES})`);
    }
  }
  if (!rendered && await useSpare(`${TRIES}번 시도했지만 낼 것이 없다(시도: ${tried.join(', ') || '없음'})`, { evergreen: rightsClearOnly() })) rendered = true;   // 권리 분명 모드면 뉴스가 비는 날이 많다 — 상식 편으로 채운다
  if (!rendered) {
    log(`건너뜀 — ${TRIES}번 시도했지만 낼 것이 없다(고장 아님). 시도한 이슈: ${tried.join(', ') || '없음'}`);
    process.exit(NOTHING_TO_PUBLISH);
  }
}
const MEDIA = resolveMediaRoot({
  configured: envValue('MEDIA_ROOT'),
  localFallback: resolve(ROOT, 'reports/video'),
  allowLocal: argv.includes('--local-media'),
});
const SRC_DIR = STAGE ?? MEDIA.root;   // 이번 회차 파일이 있는 곳(쇼츠 = 로컬 스테이지)
const VIDEO = join(SRC_DIR, isShorts ? `shorts-${LOCALE}.mp4` : `issue-${LOCALE}.mp4`);
// 썸네일은 **세로 회차는 세로 것**을 붙인다(2026-09-18).
//   종전에는 쇼츠에 아무것도 안 붙였다. 이유는 "가로(16:9)를 붙이면 쇼츠 선반에서 잘린다" 였는데,
//   답은 안 붙이는 게 아니라 세로로 붙이는 것이었다. 안 붙이면 유튜브가 아무 프레임이나 고르고,
//   어두운 도입부나 광고 끝이 걸린 회차는 검색·채널에서 아무것도 안 보인다
//   (사용자 2026-09-18: "쇼츠가 썸네일 때문에 조회수가 빵인 게 생겼어").
//   make-shorts.mjs 가 shorts-{locale}-thumb.jpg(1080x1920)를 같이 굽는다.
//   ⚠ 옛 가로 회차의 issue-*-thumb.jpg 를 쇼츠에 붙이면 안 된다 — 파일 이름을 나눠 둔 이유다.
const THUMB = join(SRC_DIR, isShorts ? `shorts-${LOCALE}-thumb.jpg` : `issue-${LOCALE}-thumb.jpg`);
if (!existsSync(VIDEO)) throw new Error(`영상이 없다: ${VIDEO}`);
log(`렌더 완료 · ${(statSync(VIDEO).size / 1048576).toFixed(1)}MB`);

// ── 2. 이번 편이 다룬 이슈 → 제목·설명 ──────────────────────────────────────
// 편성 기록의 **마지막 항목**이 방금 만든 편이다. 렌더가 성공했을 때만 기록되므로 믿을 수 있다.
// 쇼츠는 자체 meta.json 을 남긴다(가로 편의 편성 기록과 형식이 다르다).
const last = isShorts
  ? JSON.parse(readFileSync(join(SRC_DIR, `shorts-${LOCALE}-meta.json`), 'utf8'))
  : (readLog(resolve(ROOT, `data/video-editions-${LOCALE}.json`)).slice(-1)[0] ?? { headlines: [], keywords: [] });
const heads = (last.headlines ?? []).filter(Boolean);
if (!heads.length) throw new Error('편성 기록이 비었다 — 어떤 뉴스를 다뤘는지 모른 채 올릴 수 없다');

/** 헤드라인에서 매체 꼬리표·중복을 걷어내고 대표 몇 개를 고른다. */
function pickHeadlines(list, n) {
  const seen = new Set();
  const out = [];
  for (const h of list) {
    const t = String(h).replace(/\s*[-–—|]\s*(Reuters|AP|CBS News|NBC News|NPR|Politico)\s*$/i, '').trim();
    const key = t.toLowerCase().replace(/[^a-z0-9 ]/g, '').slice(0, 40);
    if (!t || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= n) break;
  }
  return out;
}

const top = pickHeadlines(heads, 6);
// 제목·설명·태그는 video-meta.mjs 가 만든다. 종전엔 여기서 영어로 하드코딩돼 있었고
//   ("In this update:" · "Daily US politics" · "#USNews"), 태그는 [A-Za-z0-9'] 로 잘라
//   **한글이 통째로 사라졌다.** 로케일 분기를 호출부에 흩으면 다음에 또 어긋난다.
// 국뽕(사용자 "제목에 국뽕 섞을수있으면 섞어")은 **고르는 문제**로 다룬다 —
//   헤드라인 중 한국 성과를 말하는 것이 있으면 앞세우고, 없으면 순서를 흔들지 않는다.
//   제목 문자열은 언제나 헤드라인 원문에서만 나온다(지어내지 않는다).
const isKoUpload = LOCALE === 'ko';
// 2026-10-18 Mac mini2(사장님 위임): 브리핑은 첫 뉴스(썸네일·첫 장면)가 제목·설명 첫 줄 — 성과 헤드라인을 앞세우지 않는다.
const TITLE_OPTS = { keepFirst: !!last.brief };
const { proud } = orderForTitle(top, isKoUpload, TITLE_OPTS);
// 쇼츠 제목 상한. 유튜브 제목은 100자까지 받지만 **쇼츠 피드는 한두 줄만 보여준다** —
//   2026-09-03 실측: 올라간 제목이 95자였고 시청자에겐 앞 토막만 보였다.
//   " #Shorts"(8자) 자리를 미리 빼고 계산한다.
const SHORTS_TITLE_MAX = Number(process.env.SHORTS_TITLE_MAX || 46);
// 국뽕 앞머리 회전 씨앗. 종전엔 0 고정이라 5편 내내 같은 앞머리가 붙었다 — 그게 더 싸구려로 보인다.
//   편성 대장의 누적 편수를 쓴다(무작위가 아니라 결정론 — 같은 회차는 같은 제목이 나온다).
let seed = 0;
if (isShorts) {
  try { seed = (await import('./lib/db.mjs')).shortsPublishedCount(); }
  catch { /* 대장을 못 읽어도 제목은 나와야 한다 — 앞머리가 안 돌 뿐이다 */ }
}
let title = isShorts
  ? buildTitle(top, isKoUpload, seed, { maxLen: SHORTS_TITLE_MAX - 8, ...TITLE_OPTS })
  : buildTitle(top, isKoUpload);
// ── 궁금증형 제목 (2026-09-25 사장님 "상위 채널 레퍼런스 체크해서 다음 편부터 반영") ──────
//   상위 쇼츠 뉴스 채널은 헤드라인이 아니라 "~한 이유" 꼴로 궁금증을 남긴다. 우리 채널에서도 통하는지는
//   모른다 — 그래서 **편마다 번갈아** 쓰고 실제로 나간 방식을 대장에 적어 같은 날끼리 비교한다.
//   원문에 없는 숫자·동떨어진 문장·작업 보고는 lib/curiosity-title 이 막고, 막히면 헤드라인 제목 그대로다.
//   끄려면 SHORTS_CURIOSITY_TITLE=0.
let titleStyle = null;
if (isShorts && !last.evergreen) {
  const { chooseShortsTitle } = await import('./lib/curiosity-title.mjs');
  // 2026-10-13: 궁금증형은 성적상 '강' 주제에서만(lib/curiosity-title [10g]). 주제를 모르거나 판정을 못 하면 헤드라인.
  let topicStrong = false;
  try {
    const { topicLift, topicTier } = await import('./lib/topic-lift.mjs');
    const { shortsTopicObservations } = await import('./lib/db.mjs');
    topicStrong = !!last.topic && topicTier(topicLift(shortsTopicObservations(), { minSamples: 8 })).get(last.topic) === 'strong';
  } catch (e) { log(`제목: 주제 성적 판정 실패 — 헤드라인으로 (${String(e?.message ?? e).slice(0, 60)})`); }
  const picked = await chooseShortsTitle({
    topicStrong,
    headlineTitle: title,
    headline: orderForTitle(top, isKoUpload, TITLE_OPTS).ordered[0],
    context: (last.bodies ?? []).slice(0, 2),
    seed, isKo: isKoUpload, maxLen: SHORTS_TITLE_MAX - 8,
    disabled: process.env.SHORTS_CURIOSITY_TITLE === '0',
  });
  title = picked.title;
  titleStyle = picked.style;
  if (picked.style === 'curiosity') log(`제목: 궁금증형 — ${title}`);
  else if (picked.fellBack) log(`제목: 궁금증형 차례였지만 선을 못 지켜 헤드라인으로 (${picked.reason})`);
}
// 2026-10-28 상시 쇼츠(예비 풀)는 뉴스가 아니다 — 헤드라인 제목·궁금증형·뉴스 설명(#속보·사진 출처)을 쓰지 않고
//   만들 때 정한 제목을 그대로 쓴다(lib/evergreen-check 가 날짜·가격·권유·길이를 이미 봤다).
if (isShorts && last.evergreen) { title = String(last.title); titleStyle = 'evergreen'; log(`제목: 상시 쇼츠 — ${title}`); }
// 쇼츠는 제목·설명에 #Shorts 가 있어야 유튜브가 쇼츠 선반에 올린다(세로+3분이하 만으로는 놓칠 때가 있다).
if (isShorts && !/#Shorts/i.test(title)) title = `${title} #Shorts`;
if (proud) log('제목: 한국 성과 헤드라인을 앞세웠다');

const SITE = envValue('SITE_URL') || 'flowvium.net';   // 링크는 youtube-upload 가 /go/en 으로 붙인다
const tagWords = last.evergreen && last.tags?.length ? last.tags : buildTags(top, last.keywords, isKoUpload);

// 상시 쇼츠 설명은 만들 때 정한 것 + 후원 줄(계좌는 .env.local 에서 발행 때 읽는다 — 풀 파일에 굽지 않는다).
let desc = last.evergreen && last.description
  ? [String(last.description), ...(await import('./lib/video-meta.mjs')).donationLines(isKoUpload)].join('\n')
  : buildDescription(top, isKoUpload, TITLE_OPTS);

// ── 표기 의무를 설명란까지 보낸다 ──────────────────────────────────────────
// 2026-09-15: make-shorts 가 CC BY 소재의 크레딧을 `<영상>-credits.txt` 에 모아 두는데
//   **여기서 아무도 읽지 않아 설명란에 한 줄도 안 들어가고 있었다.** 파일로 남기는 것은
//   기록이지 표기가 아니다 — 보는 사람에게 닿아야 표기다. CC BY 는 저작자 표시가 조건이라
//   빠지면 라이선스를 벗어난 사용이 된다.
//   지금까지 실제로 새어 나간 적은 없다(크레딧 파일이 생긴 회차가 없었다 — 소재가 전부
//   기사 사진이라 CC 항목이 없었다). 유튜브 CC 영상을 쓰기 시작하면 매 편 생긴다.
const creditsFile = VIDEO.replace(/\.mp4$/i, '-credits.txt');
if (existsSync(creditsFile)) {
  const lines = readFileSync(creditsFile, 'utf8').split('\n').map((x) => x.trim()).filter(Boolean);
  if (lines.length) {
    // 유튜브 설명란은 5,000자다. 크레딧이 본문을 밀어내면 안 되므로 남는 만큼만 넣고,
    //   다 못 넣으면 **넣지 않고 멈춘다** — 일부만 표기하는 건 표기가 아니라 누락이다.
    const block = `\n\n출처 · 라이선스\n${lines.map((l) => `· ${l}`).join('\n')}`;
    if (desc.length + block.length <= 4900) {
      desc += block;
      log(`출처 표기 ${lines.length}건을 설명란에 넣었다`);
    } else {
      log(`❌ 출처 표기 ${lines.length}건이 설명란에 안 들어간다(${desc.length}+${block.length}자) — 발행 중단.`);
      log('   CC BY 는 저작자 표시가 조건이라 표기 없이 올리면 라이선스를 벗어난다.');
      process.exit(5);
    }
  }
}
// 넣기로 한 것이 빠졌으면 말한다. 설명란은 올린 뒤에 확인하기 번거롭다.
if (!String(process.env.DONATION_ACCOUNT ?? '').trim()) {
  log('⚠ DONATION_ACCOUNT 가 비어 있다 — 후원 안내가 빠진 채로 올라간다 (.env.local 확인)');
} else if (!desc.includes(process.env.DONATION_ACCOUNT.trim())) {
  log('⚠ 후원 계좌가 설명란에 들어가지 않았다 — video-meta 확인');
}

// 2026-09-04 마지막 관문: **한국어 채널에 영어 제목을 올리지 않는다.**
//   이슈 단계에서 막았지만 거기서 새면 그대로 나간다 — 실제로 22:09 에
//   "Should Investors Ride the Silver… #Shorts" 가 올라갔다.
//   제목에 한글이 하나도 없으면 발행을 멈춘다. 렌더는 버려도 되지만 채널에 남는 건 못 지운다.
if (isKoUpload && !/[가-힣]/.test(title)) {
  log(`❌ 제목에 한글이 없다 — 발행 중단: ${title.slice(0, 60)}`);
  log('   한국어 채널에 영어 제목이 나가면 시청자에게 안 걸리고 되돌리기도 어렵다.');
  process.exit(3);
}
log(`제목: ${title}`);
if (DRY) { log('--dry-run — 업로드하지 않는다'); process.exit(0); }

// ── 이 편을 올리지 않고 예비로 슬롯을 다시 부른다 ─────────────────────────────
//   10/28 저녁 사장님(Mac mini2 경유): 이 편은 다시 손볼 자리로 옮기고(비공개로 둔다 = 안 올린다)
//   표지가 미리 통과한 상식 편으로 이 슬롯을 다시 부른다. 그것도 없으면 슬롯을 건너뛴다. 편성 대장엔 안 적는다 — 그 뉴스는 다시 고를 수 있다.
//   12/18: 썸네일 관문과 눈검증 '판정 없음'이 같이 쓴다(한 곳에만 두면 다른 쪽이 새로 짠다).
async function holdAndRunReserve(why, entry = {}) {
  const { mkdirSync: mk, readdirSync: ls, renameSync: mv, copyFileSync: cp, rmSync: rm } = await import('node:fs');
  const { appendGateLog } = await import('./lib/thumb-gate.mjs');
  const RW = resolve(ROOT, 'reports/video/rework');
  const dest = join(RW, `${new Date().toISOString().replace(/[:.]/g, '-')}-${String(last.keyword ?? last.id ?? 'x').replace(/[^\w가-힣-]+/g, '_').slice(0, 40)}`);
  mk(dest, { recursive: true });
  for (const f of ls(SRC_DIR).filter((x) => x.startsWith(`shorts-${LOCALE}`))) {
    try { mv(join(SRC_DIR, f), join(dest, f)); } catch { cp(join(SRC_DIR, f), join(dest, f)); rm(join(SRC_DIR, f), { force: true }); }
  }
  for (const d of ls(RW)) { try { if (Date.now() - statSync(join(RW, d)).mtimeMs > 3 * 86400e3) rm(join(RW, d), { recursive: true, force: true }); } catch { /* 비치명 */ } }
  appendGateLog({ event: 'held', kind: 'shorts', title, rework: dest, why, ...entry }, resolve(ROOT, 'logs/thumb-gate.jsonl'));
  log(`[보류] 올리지 않는다 — ${why} · 손볼 자리: ${dest}`);
  if (RESERVE_ONLY) { log(`건너뜀 — 예비 편도 못 넘었다(${why})`); process.exit(0); }
  const r = spawnSync(node, process.argv.slice(1), { cwd: ROOT, stdio: 'inherit',
    env: { ...process.env, VIDEO_PUBLISH_RESERVE_ONLY: why, VIDEO_PUBLISH_PARENT_PID: String(process.pid) } });
  process.exit(r.status ?? 1);
}

// ── 2.5 눈검증 (2026-09-19, 사용자 "영상 다 만들고 gemini한테 눈검증 시켜서 문제없는지 확인해") ──
//
// 왜 다른 모델인가: 만든 쪽이 스스로 보면 자기가 의도한 것을 읽는다. 오늘만 해도 썸네일이
//   새까만 채로 발행됐고(스크린샷·업로드 모두 성공), 광고 배지가 0.2초만 뜨는 것도 며칠 못 봤다.
//   결과를 모르는 눈이 봐야 잡힌다.
//
// **결함 판정으로는 막지 않는다**(12/18부터 판정을 못 낸 편만 예비로 넘긴다 — holdAndRunReserve). 판정이 틀릴 수 있고(표본이 성글면 "안 보인다"고 한다 — 실제로 겪었다),
//   영상 한 편을 잃는 것보다 사람이 보고 내리는 편이 낫다. 로그에 남기고 계속 간다.
//   판정이 쌓이면 그때 막을지 정한다.
let eyeHold = null;   // 12/18 mini2: 판정 없음(agy·Claude 둘 다 못 봄)이면 이 편은 안 올리고 예비로
try {
  const { inspectVideo, eyeWhy, eyeHoldReason } = await import('./lib/video-eye.mjs');
  // 12/20 구성 원칙 게이트(lib/story-arc): "세 가지가 화면에 실제로 보이는가" — 훅·반전·결말 시각 프레임을 더해 묻는다.
  const story = isShorts ? last?.story : null;
  const eye = await inspectVideo(VIDEO, { kind: 'shorts', timeoutMs: 120000, expect: story?.expect ?? [], at: story?.at ?? [] });
  eyeHold = eyeHoldReason(eye);
  if (!eye.checked) log(eye.limited ? `[눈검증] 판정 없음(한도) — 그대로 올린다(12/19 사장님) · ${eye.notes}` : `[눈검증] 판정 없음 — ${eye.notes}`);   // 못 본 것을 '이상 없음' 으로 적지 않는다
  else if (!eye.ok || eye.issues.length) {
    log(`[눈검증] ⚠ ${eye.model} 이 문제를 봤다 (${eye.frames.join('s·')}s)`);
    for (const i of eye.issues) log(`   · ${i}`);
    log('   → 막지 않는다. 사람이 확인할 것.');
  } else log(`[눈검증] ✅ ${eye.model} 이상 없음 (프레임 ${eye.frames.length}장)`);
  // agy(argon) 가 아닌 눈으로 봤으면 왜인지 남긴다 — 10/20 agy 1.4.3 형식 변경을 이 줄이 없어 발행 로그로는 못 봤다.
  if (eye.model) log(`[눈검증] 눈: ${eye.model}${eye.model.startsWith('agy:') ? '' : ` · agy 못 씀: ${eyeWhy().join(' · ') || '이유 없음'}`}`);
  if (THUMB && existsSync(THUMB)) {
    const t = await inspectVideo(THUMB, { kind: 'thumb', frames: 1, durationSec: 1, timeoutMs: 90000 }).catch(() => null);
    if (t?.checked && (!t.ok || t.issues.length)) { log('[눈검증] ⚠ 썸네일:'); for (const i of t.issues) log(`   · ${i}`); }
  }
} catch (e) { log(`[눈검증] 건너뜀(오류): ${String(e?.message).slice(0, 80)}`); eyeHold = `눈검증 오류(${String(e?.message).slice(0, 60)})`; }
if (isShorts && eyeHold) await holdAndRunReserve(eyeHold);

// ── 썸네일 관문 (2026-10-28 사장님, Mac mini2 경유) ─────────────────────────────
//   ChatGPT·agy(argon-medium)·Claude 가 따로 10점 만점, 셋 다 8 이상이면 통과. 7 이하면 지적한 글로 다시 굽고 다시 매긴다(3번·10분).
//   그래도 안 되면 가장 나은 판을 올리고 22:00 보고에 표시(logs/thumb-gate.jsonl). 막지 않는다 — 당일 뉴스는 못 기다린다.
//   제목이 여기서 정해지므로 여기서 한다(lib/shorts-thumb gateShortsThumb). 끄려면 THUMB_GATE=0.
// 2026-12-23 권리 분명 모드 마지막 막이(lib/rights-mode) — 앞 단계가 새도 기사 사진 든 편은 올리지 않는다.
if (rightsClearOnly() && isShorts && !last.evergreen && last.rightsClear !== true) { console.error('❌ 권리 분명 모드인데 그림 출처가 다 확인되지 않았다 — 올리지 않는다'); process.exit(1); }
let THUMB_GATE = null;
const GATE_LOG = resolve(ROOT, 'logs/thumb-gate.jsonl');
if (isShorts && (await import('./lib/thumb-gate.mjs')).gateOn()) {
  const { appendGateLog } = await import('./lib/thumb-gate.mjs');
  const { fileSha } = await import('./lib/shorts-spare.mjs');
  // 10/28 저녁(Mac mini2, 사장님 최종 기준): 쇼츠 피드는 영상 첫 화면을 보여 준다 — 막는 관문은 0.5초 화면(lib/shorts-thumb gateShortsOpening).
  //   맞춤 썸네일(가로 자리)은 두 번째 확인 — 고쳐 굽고 기록하지만 막지 않는다.
  try {
    if (last.evergreen && last.cover?.passed && last.cover.sha === fileSha(VIDEO)) {
      // 상식 편 — 채우기(evergreen-fill 표지 점검)가 같은 제목·같은 영상으로 미리 통과시켰다. 다시 매기지 않는다(밤엔 대기열이 쉰다).
      THUMB_GATE = { passed: true, flagged: null, chatgpt: last.cover.chatgpt, agy: last.cover.agy, claude: last.cover.claude, text: last.cover.text, rounds: 0, pre: last.cover.checkedAt };
      log(`[첫 화면 관문] ✅ 미리 통과(${last.cover.checkedAt}) · ChatGPT ${last.cover.chatgpt} · agy ${last.cover.agy} · Claude ${last.cover.claude}`);
    } else {
      const { gateShortsOpening } = await import('./lib/shorts-thumb.mjs');
      THUMB_GATE = await gateShortsOpening({ video: VIDEO, title, meta: last, log });
      log(`[첫 화면 관문] ${THUMB_GATE.passed ? '✅ 통과' : `⚠ ${THUMB_GATE.flagged}`} · ChatGPT ${THUMB_GATE.chatgpt} · agy ${THUMB_GATE.agy} · Claude ${THUMB_GATE.claude}`);
      appendGateLog({ event: 'gate', kind: 'shorts', cover: 'opening', title, ...THUMB_GATE }, GATE_LOG);
    }
  } catch (e) { THUMB_GATE = { passed: false, flagged: `관문 오류: ${String(e?.message ?? e).slice(0, 100)}` }; log(`[첫 화면 관문] ${THUMB_GATE.flagged}`); }
  if (THUMB_GATE.passed && THUMB && existsSync(THUMB)) {
    try {
      const { gateShortsThumb } = await import('./lib/shorts-thumb.mjs');
      const c = await gateShortsThumb({ thumb: THUMB, srcDir: SRC_DIR, locale: LOCALE, meta: last, title, log, gateOpts: { deadlineMs: 5 * 60_000, maxFixes: 2 } });
      if (c) {
        log(`[맞춤 썸네일] ${c.passed ? '기준 넘음' : `기준 미달(막지 않음 — ${c.flagged})`} · ChatGPT ${c.chatgpt} · agy ${c.agy} · Claude ${c.claude} · "${c.text}"`);
        appendGateLog({ event: 'gate', kind: 'shorts', cover: 'custom', title, ...c }, GATE_LOG);
        THUMB_GATE.custom = { passed: c.passed, chatgpt: c.chatgpt, agy: c.agy, claude: c.claude, text: c.text };
      }
    } catch (e) { log(`[맞춤 썸네일] 건너뜀(막지 않음): ${String(e?.message ?? e).slice(0, 80)}`); }
  }
  if (!THUMB_GATE.passed) {
    // 10/28 저녁 사장님(Mac mini2 경유): 점수를 못 받은 썸네일은 올리지 않는다 — 손볼 자리로 옮기고 예비 편으로 이 슬롯을 다시 부른다.
    await holdAndRunReserve(`썸네일 미달(${THUMB_GATE.flagged})`, { ...(({ log: _l, ...x }) => x)(THUMB_GATE) });
  }
}

// ── 3. 업로드 ──────────────────────────────────────────────────────────────
const upArgs = [resolve(ROOT, 'scripts/youtube-upload.mjs'),
  '--file', VIDEO, '--title', title, '--desc', desc,
  '--tags', tagWords.join(','), '--locale', LOCALE,
  '--privacy', arg('--privacy', 'public')];
if (THUMB && existsSync(THUMB)) upArgs.push('--thumb', THUMB);
// 2026-09-26: 생성 영상(Omni Flash)이 든 편은 유튜브에 '합성 콘텐츠' 로 신고한다 — 사실적인 생성 영상은 알려야 한다.
if (isShorts && last.synthetic) { upArgs.push('--synthetic'); log('합성 콘텐츠 신고(생성 영상 포함)'); }
run(upArgs, '업로드', UPLOAD_TIMEOUT_MS);
if (THUMB_GATE) {
  const { appendGateLog } = await import('./lib/thumb-gate.mjs');
  const { log: _rounds, ...sum } = THUMB_GATE;
  appendGateLog({ event: 'uploaded', kind: 'shorts', title, ...sum }, GATE_LOG);   // 업로드마다 점수 셋(22:00 보고 — scripts/thumb-gate-report)
}

// 편성 대장에 남긴다 — 다음 편이 같은 뉴스를 다시 고르지 않게 한다(2026-09-03 중복 3편 사건).
//   업로드가 성공한 뒤에만 남긴다. 실패한 편을 "다뤘다"고 적으면 그 뉴스를 영영 놓친다.
if (isShorts && last.keyword) {
  try {
    const { markShortsPublished } = await import('./lib/db.mjs');
    // 방금 올린 영상의 id 를 같이 남긴다. 업로더가 logs/last-upload.json 에 적어 둔다 —
    //   여기서는 출력을 흘려보내(inherit) 직접 읽을 수 없기 때문이다.
    //   id 가 없으면 어느 영상이 어느 회차인지 알 수 없어, 잘못 나간 편을 손으로 찾아야 한다.
    let videoId = null;
    try {
      const up = JSON.parse(readFileSync(resolve(ROOT, 'logs/last-upload.json'), 'utf8'));
      // 방금 것인지 확인한다 — 지난 회차의 id 를 이번 회차에 붙이면 추적이 더 나빠진다.
      if (up?.id && Date.now() - Date.parse(up.at) < 30 * 60_000) videoId = up.id;
    } catch { /* 없으면 id 없이 남긴다 */ }
    // 브리핑은 한 편에 뉴스가 넷이다 — 제목만 남기면 나머지가 다음 회차에 또 나온다.
    // 2026-09-10: 올린 파일의 실제 길이를 함께 남긴다 — 유튜브가 보고하는 길이와 대조해
    //   광고 클립 누락·업로드 잘림을 잡는다. 렌더 로그는 "붙인다" 만 찍고 붙었는지는 안 본다.
    let durationSec = null;
    try {
      const ff = (await import('ffmpeg-static')).default;
      const probe = spawnSync(ff, ['-hide_banner', '-i', VIDEO], { encoding: 'utf8' });
      const m = String(probe.stderr).match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
      if (m) durationSec = (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]);
    } catch (e) { log(`⚠ 길이를 못 쟀다 — 대조 검사에서 이 편은 건너뛴다: ${String(e.message).slice(0, 50)}`); }
    markShortsPublished({ issueKey: last.keyword, headline: heads[0], videoId, headlines: heads, durationSec, hooks: last.hooks ?? [], bodies: last.bodies ?? [], topic: last.topic ?? null, titleStyle, subCta: last.subCta ?? null, promo: last.promo ?? null, explore: last.explore ?? null, trend: last.trend ?? null, layout: last.layout ?? null, opener: last.opener ?? null, motion: last.motion ?? null, skeleton: last.skeleton ?? null, arm: last.arm ?? null });
    log(`편성 기록: "${last.keyword}"${videoId ? ` · ${videoId}` : ' (id 못 읽음)'} — 24시간 안에는 다시 안 고른다`);
    if (videoId && Array.isArray(last.pictures)) logPictures({ videoId, kind: 'shorts', pictures: last.pictures });   // logs/picture-rights.jsonl
    if (TRIAL && videoId) {
      try { recordTrialVideo(resolve(ROOT, 'logs/slot-trial.json'), { trial: TRIAL_ARG, videoId }); log(`시험 칸 원장: ${videoId} → logs/slot-trial.json`); }
      catch (e) { log(`⚠ 시험 칸 원장에 못 적었다(발행은 됨) — 판정에서 이 편이 빠진다: ${String(e?.message ?? e).slice(0, 80)}`); }
    }
    // 2026-09-27 사장님 "구독자 올릴수있는건 다 해봐" — 주제 재생목록에 넣는다(채널 페이지 정리). 실패해도 발행은 끝났다.
    if (videoId && last.topic) {
      try {
        const { addToTopicPlaylist } = await import('./lib/yt-playlists.mjs');
        const pl = await addToTopicPlaylist(videoId, last.topic);
        if (pl) log(`재생목록: "${pl.title}" 에 넣었다`);
      } catch (e) { log(`⚠ 재생목록에 못 넣었다(발행은 됨): ${String(e?.message ?? e).slice(0, 80)}`); }
    }
    // 2026-10-02 '관련 동영상' 을 사이트 소개 롱폼으로(쇼츠 화면에서 눌리는 유일한 링크 자리). 스튜디오 화면이라 뒤에서 따로 돈다.
    // 2026-10-18 → **같은 사건·주제의 다른 쇼츠**로(lib/related-pick). 재방문 0.1% 미만·내 영상에서 온 조회 0.4% —
    //   세 모델 합의, Mac mini2(사장님 위임) 결정. 고를 쇼츠가 없으면 종전대로 사이트 롱폼. 사이트 링크는 설명란에 남는다.
    if (videoId && isShorts && process.env.RELATED_VIDEO !== '0') {
      try {
        const { spawn } = await import('node:child_process');
        const { openSync } = await import('node:fs');
        const { openDb } = await import('./lib/db.mjs');
        const { pickRelated, relatedCandidates } = await import('./lib/related-pick.mjs');
        const rel = process.env.RELATED_TO_SHORTS === '0' ? null
          : pickRelated(relatedCandidates(openDb()), { videoId, issueKey: last.keyword, headline: heads[0], topic: last.topic ?? null });
        const out = openSync(resolve(ROOT, 'logs/related-new.log'), 'a');
        const relArgs = rel ? ['--target', rel.id, '--match', rel.match] : [];
        spawn(process.execPath, [resolve(ROOT, 'scripts/yt-related-video.mjs'), '--ids', videoId, ...relArgs], { detached: true, stdio: ['ignore', out, out] }).unref();
        log(rel ? `관련 동영상 → ${rel.why === 'same-issue' ? '같은 사건' : '같은 주제'} 쇼츠 ${rel.id} "${rel.match}" 걸기를 뒤에서 시작했다 → logs/related-new.log`
          : '관련 동영상(같은 주제 쇼츠가 없어 사이트 소개 롱폼) 걸기를 뒤에서 시작했다 → logs/related-new.log');
      } catch (e) { log(`⚠ 관련 동영상 걸기를 못 띄웠다(발행은 됨): ${String(e?.message ?? e).slice(0, 80)}`); }
    }
    // 2026-10-08 사장님: aisviagent.com 홍보 댓글(쿠팡파트너스처럼) + "업로드 후 댓글 달렸는지 바로바로 체크".
    //   달기·고정·되읽기 → 10분 뒤 시청자 화면(로그아웃)에서 재확인. 결과는 logs/pin-comment.log · logs/yt-pinned.json.
    if (videoId && isShorts && process.env.PIN_COMMENT !== '0') {
      try {
        const { spawn } = await import('node:child_process');
        const { openSync } = await import('node:fs');
        const out = openSync(resolve(ROOT, 'logs/pin-comment.log'), 'a');
        spawn(process.execPath, [resolve(ROOT, 'scripts/yt-pin-comment.mjs'), '--ids', videoId, '--kind', 'short', '--then-verify', '600'], { detached: true, stdio: ['ignore', out, out] }).unref();
        log('홍보 댓글(AISVI 카톡 검색) 달기·고정·확인을 뒤에서 시작했다 → logs/pin-comment.log (10분 뒤 시청자 화면 재확인)');
      } catch (e) { log(`⚠ 홍보 댓글 단계를 못 띄웠다(발행은 됨): ${String(e?.message ?? e).slice(0, 80)}`); }
    }
  } catch (e) {
    // 대장 기록 실패가 발행을 되돌릴 이유는 없다. 다만 조용히 넘기면 중복이 다시 난다.
    log(`⚠ 편성 대장 기록 실패 — 다음 편이 같은 뉴스를 고를 수 있다: ${e.message}`);
  }
}
// 올린 파일을 드라이브에 보관한다(미디어는 드라이브에). 발행은 이미 끝났다 — 실패해도 사유만 남긴다.
if (STAGE) {
  const { archiveToMedia } = await import('./lib/media-stage.mjs');
  const files = ['', '-thumb', '-meta', '-credits'].map((x) => `shorts-${LOCALE}${x}${x === '-meta' ? '.json' : x === '-credits' ? '.txt' : x === '-thumb' ? '.jpg' : '.mp4'}`);
  const a = archiveToMedia({ from: STAGE, to: MEDIA.root, files });
  log(a.ok ? `드라이브 보관: ${a.copied.join(', ')}` : `⚠ 드라이브 보관 실패(발행은 됨): ${a.reason}`);
}
log(`끝 · ${((Date.now() - t0) / 60000).toFixed(1)}분`);
