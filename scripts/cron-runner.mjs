#!/usr/bin/env node
/**
 * scripts/cron-runner.mjs — 자가호스팅 크론 러너 (Vercel cron 대체).
 *
 * 2026-06-02: Vercel fair-use 차단 → 자가호스팅 이전. vercel.json 의 crons 26개를
 *   node-cron 으로 로컬에서 동일 스케줄로 실행 (http://localhost:PORT/api/cron/* 호출).
 *   단일 프로세스. next start 와 함께 상시 구동.
 *
 * 사용: PORT=3000 node scripts/cron-runner.mjs
 *   (vercel.json 의 schedule 을 그대로 읽어 동기화 — cron 추가/변경 시 자동 반영)
 *
 * 스케줄 기준 시각: 로컬 머신 타임존 (Vercel 은 UTC 였음 — KST 머신이면 9시간 시프트됨).
 *   → CRON_TZ 환경변수로 'Etc/UTC' 지정 시 기존 Vercel UTC 스케줄 그대로 유지.
 */
import cron from 'node-cron';
import { isOverdue } from './lib/cron-slot.mjs';
import { pickHeal, noteRun } from './lib/heal-pick.mjs';
const healFails = new Map();   // 계속 실패하는 잡은 다시 돌리는 간격을 벌린다(lib/heal-pick)
import { readFileSync, existsSync, writeFileSync, statSync, readdirSync } from 'fs';
import { resolve } from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { resolveLauncher } from './lib/report-launcher.mjs';   // 2026-08-20: cmd /c run-report.bat 고정 → 맥에서 ENOENT.
import { resolveLlm } from './lib/llm-config.mjs';
import { isReportPipelineRunning as isReportRunningShared } from './lib/report-running.mjs';
import { shouldDeferUnscheduled } from './lib/report-sessions.mjs';
import { reportViaAgy } from './lib/report-backend.mjs';
import { listenerUptimeMs } from './lib/service-uptime.mjs';
import { localImports, codeHash, shouldReload } from './lib/runner-reload.mjs';
//   쇼크 긴급보고서와 누락 backfill 두 안전망이 동시에 무증상 사망 상태였다.

// 2026-06-11: execSync → 비동기 execFile. execSync 는 이벤트 루프를 최대 170~300초 블로킹해
//   node-cron "missed execution" (보고서 cron 누락) 유발 + 자식이 hang 하면 러너 전체가 멈춤.
//   execFile 은 shell(cmd.exe) 미경유 → cmd 창 팝업도 원천 제거. timeout 시 SIGTERM kill 유지.
const execFileAsync = promisify(execFile);

// 2026-06-04: .env.local 로드 — pm2(plain node)는 next 와 달리 .env.local 자동 로드 안 함.
//   CRON_SECRET 미로드 → Authorization 헤더 없이 호출 → web route(CRON_SECRET 보유)가 401 →
//   모든 authed cron(news-cascade 다국어 번역 warm 등) silent 실패(HTTP 401).
try {
  const envPath = resolve(process.cwd(), '.env.local');
  if (existsSync(envPath)) {
    for (const line of readFileSync(envPath, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
} catch { /* non-fatal */ }

const PORT = process.env.PORT || 3000;
const BASE = `http://localhost:${PORT}`;
// ⚠ 여기 적는 모든 schedules 는 **UTC** 다. KST 로 적으면 9시간 어긋난다 —
//   2026-09-10 에 shorts-health/reconcile/verify 를 KST 로 적어 전부 엉뚱한 시각에 걸렸다.
//   KST 시각에서 9를 빼면 UTC 다(빼서 음수면 전날 +24).
const TZ = process.env.CRON_TZ || 'Etc/UTC'; // Vercel cron 은 UTC 기준이었음 → 동일 유지
const SECRET = process.env.CRON_SECRET || ''; // 있으면 Authorization 헤더로 전달

const vercelJson = JSON.parse(readFileSync(resolve(process.cwd(), 'vercel.json'), 'utf8'));
const crons = vercelJson.crons || [];

function log(...a) { console.log(`[cron-runner ${new Date().toISOString().slice(0, 19)}]`, ...a); }

// 2026-06-17 (전수조사 #5): HTTP 크론 실패 표면화. 기존 runJob 은 non-200/error/200-error-body 를 log 만
//   → send-alerts/verify-metrics/daily-brief 등이 silent 실패해도 무알림이던 사각지대. 실패를 모듈 배열에
//   기록하고 runMonitor 가 최근(<25m) 실패를 monitor-status.defects 로 surface → 스팟체크에 노출.
const cronFailures = []; // { ts, path, detail }
function recordCronFailure(path, detail) {
  cronFailures.push({ ts: Date.now(), path, detail });
  while (cronFailures.length > 50) cronFailures.shift();
}

// 2026-07-10 escalation: "모니터가 본다 ≠ fix" — [K] market-heatmap US 빈값이 20분 주기로
//   하루종일(60+사이클) 감지만 되고 방치된 사건. 같은 결함이 ESCALATE_CYCLES 연속 지속되면
//   🚨🚨 escalation 로그 + logs/escalations.json 적재(지속 중 REALERT_CYCLES 마다 재알림) —
//   스팟체크가 "새 결함"과 "방치된 만성 결함"을 구분해 개입 우선순위를 얻는다.
//   (프로세스 재시작 시 streak 리셋 — 재시작 후 2h 내 재에스컬레이션되므로 허용.)
const ESCALATE_CYCLES = 6; // 20분 주기 × 6 = ~2h
const REALERT_CYCLES = 18; // 지속 중 재알림 간격 ~6h
const defectStreaks = new Map(); // defectKey → { n, firstTs }

// 2026-07-02: HTTP 크론 마지막 성공 기록 — 시작시 catchup(놓친 슬롯 자기치유)의 판정 근거.
//   컷오버/재부팅으로 슬롯을 놓치면 Redis 캐시가 TTL 만료로 조용히 죽던 클래스(signal-retrospective
//   콜드캐시 + /api/signals 빈배열, 2026-07-02 같은 날 2건)의 영구 봉쇄.
const lastRunPath = resolve(process.cwd(), 'logs/cron-last-run.json');
let _lastRun = {};
try { _lastRun = JSON.parse(readFileSync(lastRunPath, 'utf8')); } catch { /* 최초 */ }
function recordRun(path) {
  _lastRun[path] = Date.now();
  try { writeFileSync(lastRunPath, JSON.stringify(_lastRun, null, 1)); } catch { /* 비치명 */ }
}

async function runJob(path) {
  const t0 = Date.now();
  try {
    const res = await fetch(`${BASE}${path}`, {
      headers: SECRET ? { Authorization: `Bearer ${SECRET}` } : {},
      signal: AbortSignal.timeout(120000),
    });
    let fail = '';
    if (res.status >= 400) fail = `HTTP ${res.status}`;
    else {
      // HTTP 200 이어도 body 가 {"error":...} 면 silent 실패 (CLAUDE.md DART 404 사건 클래스)
      // 2026-06-17: verify-metrics 는 *헬스 리포터* — payload 가 정상적으로 nested "error" status 를 담는다
      //   (overallStatus=error = "지표 결함 발견", cron 실행 실패 아님). nested "error" 를 cron 실패로 오분류해
      //   매 사이클 false [cron] 경보. → meta-monitor 엔드포인트는 *top-level* error 필드만 실패로 판정.
      //   지표 결함 자체는 verify-metrics 가 overallStatus 로 이미 surface(대시보드/B1 메타검증).
      try {
        const txt = (await res.text()).slice(0, 2000);
        const isMetaMonitor = /\/verify-metrics/.test(path);
        let parsed = null; try { parsed = JSON.parse(txt); } catch {}
        const topLevelError = parsed && typeof parsed === 'object' && typeof parsed.error === 'string';
        if (isMetaMonitor) {
          if (topLevelError) fail = `endpoint error: ${String(parsed.error).slice(0, 60)}`; // 실제 실패(401 등)만
        } else if (/"error"\s*:/.test(txt)) {
          fail = `200 error-body: ${txt.replace(/\s+/g, ' ').slice(0, 80)}`;
        }
      } catch {}
    }
    log(`${path} → HTTP ${res.status} (${Date.now() - t0}ms)${fail ? ' ⚠️ ' + fail : ''}`);
    if (fail) recordCronFailure(path, fail); else recordRun(path);
  } catch (e) {
    const detail = String(e?.message || e);
    log(`${path} → ERROR ${detail} (${Date.now() - t0}ms)`);
    recordCronFailure(path, detail);
  }
}

// 2026-06-11: 보고서 파이프라인 실행 감지 — run-report.bat 의 mutex lock 디렉토리 기준.
//   age>=90min 은 stale(hang 잔존)로 간주해 false (영구 skip 방지). 비용 0 (fs stat).
// 2026-08-21: 판단을 scripts/lib/report-running.mjs 로 모았다. 종전엔 락 파일만 봤는데,
//   락은 래퍼(run-report.sh)만 만든다 — 수동으로 생성기를 직접 돌리면 락이 없어
//   "안 돈다" 고 답했고, 그 상태로 segments-refresh 가 GPU 에 끼어들었다.
//   래퍼는 이미 pgrep 으로 그걸 막고 있었다(run-report.sh:41). 같은 규칙을 여기서도 쓴다.
async function isReportPipelineRunning() {
  return isReportRunningShared(process.cwd());
}

let scheduled = 0;
for (const c of crons) {
  if (!c.path || !c.schedule) continue;
  if (!cron.validate(c.schedule)) { log(`⚠️ invalid schedule "${c.schedule}" for ${c.path} — skip`); continue; }
  cron.schedule(c.schedule, () => runJob(c.path), { timezone: TZ });
  scheduled++;
}
log(`스케줄 등록 ${scheduled}/${crons.length} (TZ=${TZ}, BASE=${BASE}). Ctrl+C 종료.`);

// 2026-06-05: 자동 모니터 (촘촘히) — 수동 의존 제거. */20분 check-stall + check-data-quality 실행,
//   execSync timeout 으로 hang 방지, 결과를 logs/monitor-status.json 에 기록(가시) + 결함 시 로그 강조.
let monitorRunning = false;
// 2026-08-20: 'qwen3:8b' 는 Ollama 시절 별칭이라 현재 mlx 서버가 404 로 거부한다. 단일 소스에서 가져온다.
const LOCAL_MODEL_NAME = resolveLlm('report').model;  // gpu-watchdog 언로드 대상
const warmLast = new Map();  // 2026-06-12: auto-warm per-locale 쿨다운 (중복 트리거 방지)
const WARM_COOLDOWN_MS = 45 * 60 * 1000;  // 번역 1 locale 완주가 20분+ 걸릴 수 있어 모니터 주기(20분)보다 길게
async function runMonitor() {
  if (monitorRunning) { log('[auto-monitor] 이전 사이클 진행 중 — skip (중복 실행 방지)'); return; }
  monitorRunning = true;
  try {
  // 2026-06-12: 배포 재시작 직후 프로브 오탐 가드 — 웹 uptime < 3분이면 endpoint 프로브만 skip.
  //   사건: verdict 빌드 배포 순간 모니터가 닿아 14 엔드포인트 DEAD(HTTP 500) 대량 오탐.
  //
  // 2026-08-21: 종전엔 uptime 을 `pm2 jlist` 로 얻었다. 이 기기의 웹은 launchd 가 띄우고
  //   pm2 는 설치조차 안 되어 있다 — 20분마다 "pm2 uptime 조회 실패(가드 미적용)" 만 찍히고
  //   가드는 한 번도 발동한 적이 없었다. 오탐 방지 장치가 조용히 꺼져 있었던 것이다.
  //   프로세스 매니저 이름을 박으면 다음 이식에서 또 어긋나므로, 모니터가 실제로 찌르는
  //   포트(PORT)의 리스닝 프로세스에서 읽는다 — 측정 대상과 측정 방법이 같아진다.
  const webUptime = await listenerUptimeMs(PORT);
  const deployWindow = webUptime != null && webUptime < 180000;
  if (webUptime == null) log(`[auto-monitor] :${PORT} 리스너 없음 — 웹이 안 떠 있다(가드 미적용)`);
  const result = { ts: new Date().toISOString(), checks: {}, defects: [] };
  // 2026-06-13: 배포창에도 모니터 깜깜 금지 (사용자 스팟체크 stale 발견) — endpoint 프로브(웹 의존,
  //   재시작 중 오탐)만 skip 하고 GPU/lock/wipe(웹 독립) 체크는 항상 실행 + status 갱신.
  if (deployWindow) {
    result.checks.deploy = 'web 재시작 직후 — endpoint 프로브 skip(오탐 방지), GPU/lock 만 점검';
    log('[auto-monitor] 배포창(uptime<3분) — endpoint 프로브 skip, GPU/lock 만 점검');
  }
  for (const [key, script] of (deployWindow ? [] : [['stall', 'scripts/check-stall.mjs'], ['dataQuality', 'scripts/check-data-quality.mjs']])) {
    try {
      // 2026-09-08: 이 제한이 **검사가 필요한 순간에 검사를 죽이고 있었다.**
      //   check-stall 은 :8000 · :8001 을 각각 첫 프로브 + 콜드 재시도(기본 180s)로 잰다.
      //   한 레인만 아파도 20+180+15+180 = 395s 라 170s 제한을 넘는다.
      //   그래서 로그에 `stall=TIMEOUT(hang)` 만 남고 **무엇이 아픈지는 영영 안 나온다.**
      //   실측: 09-08 오후 :8001 이 죽어 쇼츠 세 회차(12:30·12:45·13:45)가 조용히 멈췄는데
      //   모니터는 20분마다 돌면서 아무 말도 하지 않았다 — 매번 타임아웃났기 때문이다.
      //   검사에 필요한 시간을 준다. 진짜로 걸리면 그때 hang 으로 잡히면 된다.
      await execFileAsync('node', [script], { timeout: 420000, windowsHide: true, maxBuffer: 10 * 1024 * 1024 });
      result.checks[key] = 'OK';
    } catch (e) {
      const out = (e.stdout?.toString() || '') + (e.stderr?.toString() || '');
      result.checks[key] = e.signal === 'SIGTERM' ? 'TIMEOUT(hang)' : 'DEFECT';
      for (const l of out.split('\n')) if (l.includes('🚨')) result.defects.push(l.replace(/.*🚨\s*/, '').trim());
    }
  }

  // ── 웹 레인 자가치유 (2026-09-02 신설) ────────────────────────────────────────
  //   왜 탐지만으로 부족한가: 08-28 사건의 교훈이 "탐지는 됐고 아무도 조치하지 않았다" 였다.
  //   09-01 :8001 이 죽었을 때는 **탐지조차 없어서** 37시간을 몰랐다. 이제 check-stall 이
  //   `WEB LLM DEAD` 를 올린다. 그런데 거기서 멈추면 20분마다 같은 줄을 찍기만 하고
  //   사람이 볼 때까지 유튜브·사이트 번역이 계속 죽어 있다 — 08-28 과 같은 결말이다.
  //
  //   :8001 은 자동 재기동해도 안전하다:
  //     · 보고서가 쓰지 않는 레인이라 긴 작업을 죽일 위험이 없다
  //     · llm-health-check 가 이미 영상 렌더 중(make-issue-video)이면 재기동을 거부한다
  //       (내가 손으로 영상 도는 중에 :8001 을 죽여 한 편 날린 적이 있다 — 그 가드가 이걸 막는다)
  //     · 재기동은 실측 2초다
  //   다만 무한정 반복하지는 않는다. 계속 죽으면 그건 재기동으로 풀 문제가 아니므로
  //   사람이 봐야 한다 — 쿨다운을 둬서 자동조치가 결함을 가리지 않게 한다.
  const WEB_HEAL_COOLDOWN_MS = 60 * 60 * 1000;
  if (result.defects.some((d) => /WEB LLM DEAD/.test(d))) {
    const since = Date.now() - (_lastRun.webLaneHeal ?? 0);
    if (since < WEB_HEAL_COOLDOWN_MS) {
      log(`[auto-monitor/self-heal] 웹 레인 재기동 보류 — ${Math.round(since / 60000)}분 전에 이미 시도했다. 반복 사망은 재기동으로 풀 문제가 아니다(사람이 볼 것)`);
    } else {
      _lastRun.webLaneHeal = Date.now();
      log('[auto-monitor/self-heal] 웹 레인(:8001) 재기동 시도 — 사이트 번역·챗·유튜브 대본이 이 레인을 쓴다');
      try {
        const { stdout } = await execFileAsync('node', ['scripts/llm-health-check.mjs', '--lane=web', '--repair'],
          { timeout: 5 * 60 * 1000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
        log(`[auto-monitor/self-heal] ${(stdout.trim().split('\n').at(-1) ?? '완료').replace(/^\[llm-health\]\s*/, '')}`);
      } catch (e) {
        const out = ((e.stdout?.toString() || '') + (e.stderr?.toString() || '')).trim().split('\n').at(-1) ?? '';
        log(`[auto-monitor/self-heal] 웹 레인 재기동 실패 — ${out.replace(/^\[llm-health\]\s*/, '').slice(0, 140)}`);
      }
    }
  }

  // ── 보고서 레인 자가치유 (2026-09-05 신설) ───────────────────────────────────
  //   위 웹 레인 치유를 만들 때 **보고서 레인(:8000)은 빼놓았다.** 그래서 오늘 그 잡이
  //   08:00 에 언로드된 뒤 4시간 반 동안 아무도 살리지 않았고, 10:30 정오 보고서가
  //   포트를 900초 기다리다 죽었다. 탐지는 있었는데 조치가 없던 08-28 과 같은 모양이다.
  //
  //   :8000 은 재기동이 더 조심스럽다 — 보고서가 이 레인으로 90분짜리 작업을 돈다.
  //   그래서 llm-health-check 안의 가드에 맡긴다: 다른 생성이 진행 중이면 재기동을 거부하고,
  //   연결 자체가 거부될 때(=아무도 안 듣고 있을 때)만 미기동으로 보고 되살린다.
  // 2026-09-23: 보고서가 agy 로 돌면 :8000 은 **폴백**일 뿐이라 상시 떠 있을 이유가 없다.
  //   그런데 이 self-heal 은 "보고서 생성이 이 레인을 쓴다" 를 전제로 되살린다 —
  //   오늘 27B 를 내렸는데 되살아난 경로 중 하나가 여기다. run-report.sh 만 고치고 놓쳤다.
  //   판단은 report-backend.mjs 한 곳에서만 한다. 모르면(null) 종전대로 되살린다 —
  //   모르면서 안 올렸다가 보고서를 통째로 잃는 것보다 28GB 를 잠깐 쥐는 게 싸다.
  const REPORT_HEAL_COOLDOWN_MS = 60 * 60 * 1000;
  const _viaAgy = reportViaAgy();
  if (_viaAgy === true && result.defects.some((d) => /LLM DEAD/.test(d) && !/WEB LLM DEAD/.test(d))) {
    log('[auto-monitor/self-heal] 보고서 레인(:8000) 재기동 안 함 — 보고서는 agy 로 돈다(폴백은 run-report.sh 가 필요할 때 올린다)');
  } else if (result.defects.some((d) => /LLM DEAD/.test(d) && !/WEB LLM DEAD/.test(d))) {
    const since = Date.now() - (_lastRun.reportLaneHeal ?? 0);
    if (since < REPORT_HEAL_COOLDOWN_MS) {
      log(`[auto-monitor/self-heal] 보고서 레인 재기동 보류 — ${Math.round(since / 60000)}분 전에 이미 시도했다(사람이 볼 것)`);
    } else {
      _lastRun.reportLaneHeal = Date.now();
      log('[auto-monitor/self-heal] 보고서 레인(:8000) 재기동 시도 — 보고서 생성이 이 레인을 쓴다');
      try {
        const { stdout } = await execFileAsync('node', ['scripts/llm-health-check.mjs', '--repair'],
          { timeout: 10 * 60 * 1000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
        log(`[auto-monitor/self-heal] ${(stdout.trim().split('\n').at(-1) ?? '완료').replace(/^\[llm-health\]\s*/, '')}`);
      } catch (e) {
        const out = ((e.stdout?.toString() || '') + (e.stderr?.toString() || '')).trim().split('\n').at(-1) ?? '';
        log(`[auto-monitor/self-heal] 보고서 레인 재기동 실패 — ${out.replace(/^\[llm-health\]\s*/, '').slice(0, 140)}`);
      }
    }
  }
  
  // 2026-08-22: 상류 소스 헬스(Yahoo/SEC/FRED/CNN)를 주기 감시로 옮겼다.
  //   종전에는 pre-push 의 verify-all 에서만 돌았고, 그 자리에서 exit 2 로 push 를 막았다.
  //   바깥 세상 상태는 코드 diff 와 무관한데 발간 시간대마다 경합으로 push 가 막혔다(실측 2회).
  //   verify-all 은 계속 돌리되 차단하지 않고(live:true), 무인 구간은 여기서 본다.
  //   20분마다는 돌리지 않는다 — 외부 API 를 하루 72회 두드리면 429 를 자초한다(이번에 겪었다).
  const SOURCE_HEALTH_MS = 3 * 60 * 60 * 1000;
  if (!deployWindow && Date.now() - (_lastRun.sourceHealth ?? 0) > SOURCE_HEALTH_MS) {
    try {
      await execFileAsync('node', ['scripts/audit-data-sources.mjs'], { timeout: 120000, windowsHide: true, maxBuffer: 10 * 1024 * 1024 });
      result.checks.sourceHealth = 'OK';
    } catch (e) {
      const out = (e.stdout?.toString() || '') + (e.stderr?.toString() || '');
      // exit 1 = 개별 소스 degradation. Stooq 는 봇차단으로 **영구 404** 라 exit 1 이 상시 난다 —
      //   그걸 DEFECT 로 적으면 신호가 늘 빨갛고, 상시 빨간 신호는 아무도 안 본다
      //   (이 저장소가 verify.yml 을 workflow_dispatch 로 내린 것과 같은 이유).
      //   스크립트의 자체 등급을 그대로 따른다: exit 2 = 핵심 소스 전멸만 DEFECT.
      result.checks.sourceHealth = e.signal === 'SIGTERM' ? 'TIMEOUT(hang)'
        : e.code === 2 ? 'DEFECT' : 'DEGRADED';
      // 핵심 소스 전멸(exit 2)만 결함으로 올린다 — 개별 소스 degradation 은 표에만 남긴다.
      if (e.code === 2) result.defects.push(`상류 소스 장애: ${out.split('\n').filter((l) => l.includes('❌')).slice(0, 3).join(' | ').slice(0, 200)}`);
    }
    recordRun('sourceHealth');
  }
  // 2026-09-03 좀비 브라우저 수거 (사용자 "좀비 프로세스 … 끄고. 컴퓨터 다운되지 않게 조치하고").
  //   youtube-studio / flow-clip 이 띄운 크롬은 스크립트가 끝나도 남는다. 실측으로 46분 된 것이
  //   프로세스 9개 · 0.88GB 를 물고 있었고, 48GB 기계의 여유 메모리가 0.19GB 까지 떨어져 있었다.
  //   판정은 나이가 아니라 **디버깅 포트에 붙은 클라이언트 유무**다 — 붙어 있으면 남의 작업이라
  //   그대로 둔다(같은 기계에서 다른 세션이 돌 수 있다. 실측으로 있었다).
  try {
    const { stdout } = await execFileAsync('node', ['scripts/reap-zombies.mjs', '--confirm'], { timeout: 60000, windowsHide: true });
    const reaped = (stdout.match(/✂/g) || []).length;
    if (reaped) {
      result.checks.zombieReap = `${reaped}건 수거`;
      log(`[reap] 주인 없는 자동화 브라우저 ${reaped}건 수거`);
    }
  } catch (e) {
    // 수거 실패가 모니터를 멈출 이유는 없다. 다만 조용히 넘기면 메모리가 다시 찬다.
    result.checks.zombieReap = `실패(${String(e?.message ?? '').slice(0, 40)})`;
  }

  // 2026-09-03 디스크 정리 (사용자 "이미 만들어서 올린 것들은 … 다 정리해서 용량 확보도 해야 되고").
  //   중간물은 손대지 않으면 계속 쌓인다 — 실측으로 playwright 잔재만 550MB, 검증 스크린샷 3일치 초과
  //   529개 115MB 였다. 완성 영상(--keep-videos)은 건드리지 않는다: 유튜브에서 내린 편은
  //   로컬 사본이 유일본이라 사람이 정할 일이다. 롱폼 자산(anchor·brand·broll·cards)도 보존한다.
  //   하루 한 번이면 충분하다 — 20분마다 디스크를 훑을 이유가 없다.
  const DISK_REAP_MS = 24 * 60 * 60 * 1000;
  if (Date.now() - (_lastRun.diskReap ?? 0) > DISK_REAP_MS) {
    try {
      const { stdout } = await execFileAsync('node', ['scripts/reap-disk.mjs', '--keep-videos', '--confirm'], { timeout: 180000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
      const m = stdout.match(/✅ ([\d.]+)GB 회수/);
      if (m && Number(m[1]) > 0.01) { result.checks.diskReap = `${m[1]}GB 회수`; log(`[reap-disk] ${m[1]}GB 회수`); }
    } catch (e) {
      result.checks.diskReap = `실패(${String(e?.message ?? '').slice(0, 40)})`;
    }
    recordRun('diskReap');
  }

  // 2026-06-12 GPU 열 감시 (사용자 "GPU 96%/82°C — 컴퓨터 꺼지지 않게 조치 철저히"; 6/7 hard
  //   freeze 기여 의심): 83°C+ 결함 표면화, 87°C+ 이고 보고서 파이프라인이 아니면 ollama 모델
  //   강제 언로드(load shed). 웹측 semaphore(llm-local)와 이중 방어.
  try {
    const { stdout } = await execFileAsync('nvidia-smi', ['--query-gpu=temperature.gpu,utilization.gpu', '--format=csv,noheader,nounits'], { timeout: 10000, windowsHide: true });
    const [temp, util] = stdout.trim().split(',').map((s) => parseInt(s.trim(), 10));
    result.checks.gpu = `${temp}C/${util}%`;
    if (temp >= 83) {
      result.defects.push(`[GPU] ${temp}°C util ${util}% — 과열 주의 (freeze 위험)`);
      if (temp >= 87 && !(await isReportPipelineRunning())) {
        try {
          await execFileAsync('ollama', ['stop', LOCAL_MODEL_NAME], { timeout: 30000, windowsHide: true });
          result.defects.push(`[GPU] ${temp}°C 비상 — ollama ${LOCAL_MODEL_NAME} 강제 언로드 (load shed)`);
          log(`[gpu-watchdog] 🚨 ${temp}°C — ollama ${LOCAL_MODEL_NAME} 언로드 실행`);
        } catch { log('[gpu-watchdog] ollama stop 실패'); }
      }
    }
  } catch { /* nvidia-smi 부재/실패 — skip */ }

  // 2026-06-17 (사용자 "fallback 보고서 사전검열·배포 전 삭제 + 모니터가 왜 못잡냐"): 매 사이클(20분)
  //   fallback purge — route.ts 원천차단(hist 키·배열 미기록)의 2차 안전망. Redis 세션/stale/hist 키 SCAN
  //   → fallback source 면 즉시 삭제. 기존엔 deep 모니터(6h throttle)에서만 돌아 morning 06:40 실패 후
  //   07:20 fallback 이 ~30분+ 노출됐다(사용자 발견). 이제 20분마다 청소 + 발견 시 결함 표면화.
  try {
    let out = '';
    try { const r = await execFileAsync('node', ['scripts/purge-fallback-report.mjs'], { timeout: 60000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }); out = r.stdout || ''; }
    catch (e) { out = (e.stdout?.toString() || '') + (e.stderr?.toString() || ''); }
    const pline = out.trim().split('\n').pop() || '';
    result.checks.fallbackPurge = /PURGE-FALLBACK ALERT/.test(pline) ? 'PURGED' : 'clean';
    if (/PURGE-FALLBACK ALERT/.test(pline)) result.defects.push(`[fallback] 배포된 fallback 삭제: ${pline.replace(/^.*ALERT:\s*/, '').slice(0, 90)}`);
  } catch { result.checks.fallbackPurge = 'err'; }

  // 2026-07-04: 프런트(브라우저) 에러 수집 소비 — ClientErrorReporter→/api/client-log 링버퍼의 최근 25분
  //   건수. 실사용자 렌더 예외/unhandledrejection 이 서버 로그 사각이던 갭. 3건+ 이면 결함 surface.
  try {
    const r = await fetch(`${BASE}/api/client-log?sinceMin=25`, { headers: SECRET ? { Authorization: `Bearer ${SECRET}` } : {}, signal: AbortSignal.timeout(8000) });
    if (r.ok) {
      const j = await r.json();
      result.checks.clientErrors = j.count ?? 0;
      if ((j.count ?? 0) >= 3) {
        const s = (j.samples ?? [])[0];
        result.defects.push(`[프런트] 브라우저 에러 ${j.count}건/25분${s ? `: ${String(s.message).slice(0, 60)} @${s.url}` : ''}`);
      }
    }
  } catch { /* 비치명 */ }

  // 2026-06-17 (전수조사 #5): 최근 25분 내 HTTP 크론 실패 surface (runJob 이 기록).
  try {
    const recent = cronFailures.filter((f) => Date.now() - f.ts < 25 * 60 * 1000);
    result.checks.cronFails = recent.length;
    if (recent.length) {
      const uniq = [...new Set(recent.map((f) => `${f.path}(${f.detail.slice(0, 40)})`))];
      result.defects.push(`[cron] HTTP 크론 실패 ${recent.length}건: ${uniq.slice(0, 3).join(' | ').slice(0, 140)}`);
    }
  } catch { /* */ }

  // 2026-06-17 (전수조사 #6): 유지보수 잡 freshness — 잡이 silent 미실행되면 어떤 모니터도 안 봤다
  //   (financials=보고서 펀더멘털, accumulation=한컴 06-14 고착 전력 등). git committer-date 는
  //   runMaintenance 가 '데이터 변경 시에만' 커밋해 잘 안 바뀌는 산출물은 오탐 → 잡 실행 자체를 기록하는
  //   heartbeat(logs/maintenance-heartbeat.json, runMaintenance 가 매 실행 갱신)로 검사. 기대주기 초과 시 결함.
  try {
    // 2026-07-02: MAINT_JOBS 단일소스에서 파생 — 등록/모니터/catchup 이 같은 기대주기 공유(drift 방지).
    const HB_MAX = Object.fromEntries(MAINT_JOBS.map((j) => [j.label, j.maxAgeH]));
    let hb = {};
    try { hb = JSON.parse(readFileSync(resolve(process.cwd(), 'logs/maintenance-heartbeat.json'), 'utf8')); } catch { /* 아직 없음 */ }
    const stale = [];
    const staleLabels = [];
    // 2026-09-20: 나이(maxAgeH)만 보던 것을 **슬롯 기준**으로 바꾼다.
    //   실측 — blog-post 가 예정 시각(22:10 UTC = 07:10 KST)에 불린 기록이 한 번도 없다.
    //   node-cron 이 틱을 흘리기 때문이다(로그에 missed execution 1,055건). 그물은 있었지만
    //   maxAgeH 가 30h 라 **아침 글이 다음 날 오후에** 나왔다. 그물이 너무 성겼다.
    //   슬롯으로 보면 07:10 을 흘려도 다음 사이클(20분)에 잡힌다.
    //   스케줄을 못 읽으면 isOverdue 가 null 을 주고, 그때만 옛 방식으로 떨어진다.
    for (const j of MAINT_JOBS) {
      const label = j.label, maxH = HB_MAX[label];
      const ts = hb[label] ? new Date(hb[label]).getTime() : 0;
      const ageH = ts ? (Date.now() - ts) / 3600000 : Infinity;
      const due = isOverdue({ schedules: j.schedules, lastRunAt: ts });
      if (due.overdue === true) {
        stale.push(`${label} 슬롯 ${Math.round(due.lateMin)}분 지남${ts ? '' : '·무기록'}`);
        staleLabels.push({ label, lateMin: due.lateMin });
      } else if (due.overdue === null && ageH > maxH) {
        stale.push(`${label} ${ts ? ageH.toFixed(0) + 'h' : '무기록'}>${maxH}h`);
        staleLabels.push({ label, lateMin: ageH * 60 });
      }
    }
    result.checks.artifactFresh = stale.length ? `stale ${stale.length}` : 'ok';
    if (stale.length) result.defects.push(`[maint] 잡 미실행 의심: ${stale.join(', ').slice(0, 140)}`);
    // 2026-07-04 self-heal: "모니터가 본다 ≠ fix" — stale 잡을 즉석 소급(사이클당 1개, 폭주 방지).
    //   runMaintenance 가 report lock 시 자연 skip → 다음 사이클(20분) 재시도 = 재시도 루프 자동 확보.
    //   (scan-accumulation 슬롯이 리포트 종료창과 겹쳐 4연속 skip·44h stale 인데 감지만 하던 사각지대.)
    if (staleLabels.length) {
      // 2026-09-20: 종전에는 **목록 첫 번째**를 골랐다. 슬롯 기준으로 바꾸니 자주 도는 잡이
      //   먼저 걸리는 일이 생기고, 그러면 하루 한 번짜리(blog-post)는 영영 차례가 안 온다.
      //   가장 오래 굶은 것부터 먹인다 — 사이클당 하나라는 제한은 그대로다(폭주 방지).
      const pick = pickHeal(staleLabels, healFails);
      const j = MAINT_JOBS.find((x) => x.label === pick);
      if (j) {
        log(`[auto-monitor/self-heal] stale 잡 즉석 소급: ${j.label}`);
        void runMaintenance(j.label, j.script, j.timeoutMs, j.commitPaths, j);
      }
    }
  } catch { /* */ }

  // [발행후재검] 2026-06-19: post-publish-recheck verdict 를 *주기* 모니터에 통합. 이전엔 session-spotcheck(수동)
  //   에만 surface 돼, 그걸 안 돌리면 라이브 슬라이드 재검 alert 를 놓쳤다(사용자 "왜 이런 사각지대가 생겼지").
  //   이제 매 20분 모니터가 recheck verdict 를 자동 노출 — "프로세스가 돈다"가 아니라 *결과*를 본다.
  try {
    const rc = JSON.parse(readFileSync(resolve(process.cwd(), 'logs/recheck-status.json'), 'utf8'));
    const ageH = rc.ts ? (Date.now() - new Date(rc.ts).getTime()) / 3600000 : Infinity;
    result.checks.publishRecheck = rc.verdict === 'alert' ? `ALERT(${ageH.toFixed(1)}h)` : `${rc.verdict ?? 'n/a'}(${ageH.toFixed(1)}h)`;
    if (rc.verdict === 'alert' && ageH < 12) {
      const det = (rc.pageAudit || '').replace(/^PAGE-AUDIT\s*/i, '').slice(0, 80);
      result.defects.push(`[발행후재검] 라이브 슬라이드 ALERT${rc.liveConfirmed ? '' : '(라이브미반영)'}: ${det || `결함 ${rc.defectCount ?? '?'}`}`);
    }
  } catch { /* recheck 아직 없음 — 비치명 */ }

  // (escalation) 지속 결함 추적 — 감지 상태의 '나이'를 가시화 (상단 defectStreaks 주석 참조)
  try {
    const nowKeys = new Set(result.defects.map((d) => d.slice(0, 70)));
    for (const k of [...defectStreaks.keys()]) if (!nowKeys.has(k)) defectStreaks.delete(k);
    const escalations = [];
    for (const k of nowKeys) {
      const s = defectStreaks.get(k) ?? { n: 0, firstTs: Date.now() };
      s.n += 1; defectStreaks.set(k, s);
      if (s.n === ESCALATE_CYCLES || (s.n > ESCALATE_CYCLES && (s.n - ESCALATE_CYCLES) % REALERT_CYCLES === 0)) {
        escalations.push({ ts: new Date().toISOString(), cycles: s.n, sinceH: +(((Date.now() - s.firstTs) / 3600000).toFixed(1)), defect: k });
      }
    }
    if (defectStreaks.size) result.checks.persistentDefects = Math.max(...[...defectStreaks.values()].map((s) => s.n));
    if (escalations.length) {
      for (const e of escalations) log(`🚨🚨 [escalation] 결함 ${e.cycles}사이클(${e.sinceH}h) 지속 — 감지만으론 fix 아님, 개입 필요: ${e.defect}`);
      const p = resolve(process.cwd(), 'logs/escalations.json');
      let prev = []; try { prev = JSON.parse(readFileSync(p, 'utf8')); } catch { /* */ }
      writeFileSync(p, JSON.stringify([...prev, ...escalations].slice(-50), null, 2));
    }
  } catch { /* 비치명 */ }

  try { writeFileSync(resolve(process.cwd(), 'logs/monitor-status.json'), JSON.stringify(result, null, 2)); } catch { /* */ }
  log(`[auto-monitor] stall=${result.checks.stall} dq=${result.checks.dataQuality} gpu=${result.checks.gpu ?? 'n/a'} fbPurge=${result.checks.fallbackPurge ?? 'n/a'} cronFails=${result.checks.cronFails ?? 0} artifact=${result.checks.artifactFresh ?? 'n/a'} recheck=${result.checks.publishRecheck ?? 'n/a'}${result.defects.length ? ' 🚨 ' + result.defects.slice(0, 4).join(' | ') : ' ✅'}`);

  // 2026-06-06 cold-cache self-heal: 자가호스팅이라 cloud 번역 warm-cron(401) 부재 → 뉴스 새로고침
  //   후 비-ko locale 이 cold 로 남아 모니터마다 [B] 결함 재발(수동 warm 반복). 감지 시 자동 warm
  //   fetch 로 self-heal. 단일 ollama GPU → 직렬 warm(순차 fetch). "최선의 방법을 자동화" 요청 반영.
  const coldLocales = [...new Set(result.defects
    .map(d => d.match(/뉴스 번역\s+([a-zA-Z-]+)\s+\d+\/\d+/)?.[1])
    .filter(Boolean))];
  // 2026-06-11: 보고서 파이프라인 실행 중엔 warm skip — 단일 6GB GPU 에서 번역(exaone 모델 스왑)과
  //   Wave1(qwen3 5병렬)이 경합하면 Ollama 연결 드롭("fetch failed", 6/11 afternoon Wave1 전멸 사건)
  //   + GPU 83°C 지속(6/7 hard freeze 기여 의심). 보고서가 GPU 우선권.
  if (coldLocales.length && await isReportPipelineRunning()) {
    log(`[auto-warm] skip — 보고서 파이프라인 실행 중 (GPU 경합 방지): ${coldLocales.join(',')}`);
  } else if (coldLocales.length) {
    (async () => {
      for (const loc of coldLocales) {
        // 2026-06-12: per-locale 쿨다운 — 번역이 모니터 주기(20분) 내 못 끝나면 다음 사이클이
        //   같은 locale 을 중복 트리거해 큐 누적(GPU 27분+ 고부하 사건). 45분 내 재트리거 금지.
        if (Date.now() - (warmLast.get(loc) ?? 0) < WARM_COOLDOWN_MS) { log(`[auto-warm] ${loc} 쿨다운 중 — 중복 트리거 skip`); continue; }
        warmLast.set(loc, Date.now());
        try {
          // 2026-06-14: wait=1 필수 — 없으면 background fire-and-forget 경로라 번역이 캐시에 persist
          //   안 돼 cold-cache 무수렴(모니터 상시 flag). wait=1 = sync 경로(번역+translatedKey 캐시 저장 확실).
          const res = await fetch(`${BASE}/api/news-cascade?locale=${loc}&wait=1`, { signal: AbortSignal.timeout(150000) });
          const j = await res.json().catch(() => ({}));
          log(`[auto-warm] ${loc} 번역 warm (sync) — source=${j.source ?? '?'} translated=${j.translated ?? '?'}`);
        } catch { log(`[auto-warm] ${loc} warm 실패`); }
      }
    })();
  }
  } finally { monitorRunning = false; }
}
cron.schedule('*/20 * * * *', runMonitor, { timezone: TZ });
log('자동 모니터 등록: */20분 (check-stall + check-data-quality, hang-protected, → logs/monitor-status.json)');

// 2026-06-07: 동적 제품/세그먼트 매출 주기 refresh (사용자 "모니터링시 업데이트 + db + 로그").
//   2시간마다 미보유/오래된 US ticker 6개 rotating → SEC 10-K 추출 → DB company_segments 적재
//   (cron checkout wipe 안전). 정적 stale 문제 점진 해소. hang 방지 timeout 300s.
let segmentRefreshRunning = false;
async function runSegmentRefresh() {
  if (segmentRefreshRunning) { log('[segments-refresh] 이전 실행 진행 중 — skip (중복 실행 방지)'); return; }
  if (await isReportPipelineRunning()) { log('[segments-refresh] skip — 보고서 파이프라인 실행 중 (GPU 경합 방지)'); return; }
  segmentRefreshRunning = true;
  try {
    const { stdout } = await execFileAsync('node', ['scripts/build-segments-dynamic.mjs', '--refresh=4'], { timeout: 300000, windowsHide: true, maxBuffer: 10 * 1024 * 1024 });
    const m = stdout.match(/✓ (\d+) \/ ✗ (\d+)/);
    log(`[segments-refresh] ${m ? `✓${m[1]} ✗${m[2]}` : 'done'} (DB company_segments)`);
    // 2026-08-21: 종전엔 요약만 남겼다. 그래서 로그에 ✓0 ✗4 가 매시간 찍히는데 *왜* 인지
    //   알 방법이 없었다(사유는 stdout 에 티커별로 이미 있는데 버려졌다).
    //   실패가 있을 때만 사유를 같이 남긴다 — 다음 발생 때 수동 재현 없이 바로 읽힌다.
    if (m && Number(m[2]) > 0) {
      const reasons = stdout.split('\n').filter((l) => l.includes('✗ ')).slice(0, 4)
        .map((l) => l.trim()).join(' | ');
      if (reasons) log(`[segments-refresh] 실패사유: ${reasons}`);
    }
  } catch (e) { log(`[segments-refresh] 실패: ${e.signal === 'SIGTERM' ? 'timeout' : String(e.message).slice(0, 60)}`); }
  finally { segmentRefreshRunning = false; }
}
// 2026-06-17 (사용자 "전부 20분마다로 통일"): 매시→*/20분. 6 ticker rotating 빈도 3배 → 순회 약 2일.
//   isReportPipelineRunning/segmentRefreshRunning 가드로 GPU 경합·중복 방지.
// 2026-08-20: */20분은 백필 작업에 과했다. 실측 — 종목당 약 90초라 6종목이면 20분 중 9분을 계속 돈다.
//   게다가 회전이 실패 종목에 갇혀 15회 연속 ✓0 ✗6 이었다(segment-rotation 으로 해결).
//   남은 종목 대부분은 10-K 표 형식이 달라 결정론 파싱에서 실패한다(no-region 10 · no-total-row 11) —
//   서두를 이유가 없는 점진 백필이므로 매시로 낮춘다. 백오프가 걸리면 대상 0으로 헛돌지 않는다.
// 2026-09-23: 매시간 등록을 **끈다.** 27B 를 내리면서 소비처를 훑다가 성적을 처음 재 봤다 —
//   로그 전체 기준 실행 472회 · 성공 10 · 실패 1,910 (수율 0.5%). 마지막 성공은 2026-09-14 로 9일 전이다.
//   실패 사유도 LLM 이 아니다: no-region · no-total-row · sum-mismatch 가 대부분으로,
//   SEC 파일 파싱이 LLM 에 닿기 전에 깨진다(llm-rows-0 는 소수). agy 로 옮겨도 안 낫는다.
//   그런데 이 잡은 매시간 27B 를 깨워 idle 시간대 최대 소비자였다(seed-translation-memory 머리말이
//   "segments-refresh 와 상시 경합" 이라고 적어 둔 그 잡이다).
//   스크립트는 남긴다 — 손으로 돌릴 수 있고, 파서를 고치면 되살리면 된다. 지금은 GPU 만 태운다.
//   되살리려면 이 주석을 풀어라: cron.schedule('7 * * * *', runSegmentRefresh, { timezone: TZ });
log('segments-refresh 등록 안 함 — 수율 0.5%(472회 중 10건, 마지막 성공 2026-09-14). 파서부터 고칠 것');

// 2026-06-12: 사라진 유지보수 작업 복원 — 이전 Windows Task Scheduler 의 DART-CorpCodes(02:00)/
//   DART-Prefetch(03:00)/Tune-Rules(일 04:00) 가 머신 재구성 중 소멸돼 silent 미시행 상태였음
//   (백엔드 census 중 발견). 자가호스팅 일원화 원칙대로 cron-runner 에 재배선.
function writeHeartbeat(label) {
  try {
    const hbP = resolve(process.cwd(), 'logs/maintenance-heartbeat.json');
    let hb = {}; try { hb = JSON.parse(readFileSync(hbP, 'utf8')); } catch { /* 최초 */ }
    hb[label] = new Date().toISOString();
    writeFileSync(hbP, JSON.stringify(hb, null, 2));
  } catch { /* heartbeat 실패 비치명 */ }
}

async function runMaintenance(label, script, timeoutMs, commitPaths = [], opts = {}) {
  // 2026-10-15: duringReport — 가볍고(시세 몇 개·파일 한 줄) 시각이 생명인 잡. 장 전 예측 기록은 보고서와 겹쳐
  //   건너뛰면 그날 기록이 통째로 없다(10/15 08:40 에 보고서가 돌았다). 무거운 일이 아니라 보고서와 다투지 않는다.
  if (!opts.duringReport && await isReportPipelineRunning()) {
    log(`[${label}] skip — 보고서 파이프라인 실행 중`);
    // 2026-09-28: 보고서 중 건너뛰는 게 **맞는 동작**인 잡(reportSkipIsRun)은 건너뜀도 '돌았다' 로 남긴다 —
    //   shorts-spare 가 보고서마다 "잡 미실행 의심" 거짓 경보를 냈다(lib/cron-skip-heartbeat.test 머리말).
    if (opts.reportSkipIsRun) writeHeartbeat(label);
    return;
  }
  // 2026-08-22: 소요시간을 기록한다. check-stall [10] 의 좀비 판정 임계값(기본 100분 등)이
  //   지금은 내가 손으로 정한 값인데, 그걸 실측 분포에서 유도하려고 로그를 뒤져 보니
  //   '시작' 마커가 3건뿐이고 '완료' 가 35건이라 **소요시간을 계산할 데이터가 아예 없었다.**
  //   없는 유도를 지어내는 대신 데이터를 남기기 시작한다 — 며칠 쌓이면 그때 유도한다.
  const startedAt = Date.now();
  try {
    const { stdout: jobOut } = await execFileAsync('node', script.split(' '), { timeout: timeoutMs, windowsHide: true, maxBuffer: 20 * 1024 * 1024 }); // script 문자열에 인자(예: '--apply') 허용
    const elapsedS = ((Date.now() - startedAt) / 1000).toFixed(1);
    // 2026-12-08: 정상 종료여도 '이번 회차 건너뜀'(⏭) 이면 그 이유를 남긴다 — 12/7 한국 마감판이 세 번 다 0 종료로
    //   '완료' 만 찍히고 아무것도 안 만들어졌는데, 왜 건너뛰었는지 기록이 없어 원인을 못 짚었다.
    const skipLine = String(jobOut ?? '').split('\n').reverse().find((l) => l.includes('⏭'));
    log(`[${label}] 완료 (${elapsedS}s)${skipLine ? ` — ${skipLine.trim().slice(0, 160)}` : ''}`);
    try {
      const durP = resolve(process.cwd(), 'logs/maintenance-durations.json');
      let dur = {}; try { dur = JSON.parse(readFileSync(durP, 'utf8')); } catch { /* 최초 */ }
      const arr = Array.isArray(dur[label]) ? dur[label] : [];
      arr.push({ at: new Date().toISOString(), s: Number(elapsedS) });
      dur[label] = arr.slice(-50);   // 잡당 최근 50회 — 분포를 보기엔 충분하고 파일은 작게
      writeFileSync(durP, JSON.stringify(dur, null, 2));
    } catch { /* 기록 실패 비치명 */ }
    // 2026-06-17 (전수조사 #6): 잡 실행 heartbeat — 데이터 변경 여부와 무관하게 '돌았다'를 기록.
    //   runMonitor 의 freshness 검사가 이 타임스탬프로 silent 미실행을 감지.
    writeHeartbeat(label); noteRun(healFails, label, true);
    // 2026-06-13: 산출물이 tracked 파일이면 자동 커밋+푸시 — 매일 02:05 갱신분이 미커밋으로 남아
    //   wipe-risk 경보 + run-report checkout revert 위험이 반복되던 것 (수동 커밋 toil 제거).
    // 2026-10-15: 아직 없는 산출물은 빼고 add 한다 — 하나라도 없으면 git add 가 통째로 실패해 나머지도 커밋 못 했다
    //   (forecast-score 첫 실행: 채점할 줄이 없어 scores 파일이 없었고 summary 까지 못 올렸다).
    const present = commitPaths.filter((p) => existsSync(resolve(process.cwd(), p)));
    if (present.length) {
      try {
        const { stdout: st } = await execFileAsync('git', ['status', '--porcelain', '--', ...present], { timeout: 15000, windowsHide: true });
        if (st.trim()) {
          await execFileAsync('git', ['add', ...present], { timeout: 15000, windowsHide: true });
          await execFileAsync('git', ['commit', '-m', `chore(${label}): cron 산출 데이터 자동 커밋`], { timeout: 15000, windowsHide: true });
          // 2026-06-15: --no-verify — 자동생성 *데이터* 커밋이라 pre-push hook(npm run verify, 수분+코드용 게이트)
          //   을 돌리면 안 됨(60s 타임아웃 초과/무관한 fail 로 cron 푸시 차단). 코드 게이트는 사람 push 에만.
          await execFileAsync('git', ['push', '--no-verify', 'origin', 'master'], { timeout: 60000, windowsHide: true });
          log(`[${label}] 산출물 자동 커밋+푸시 (${commitPaths.join(',')})`);
        }
      } catch (e) { log(`[${label}] 자동 커밋 실패(수동 필요): ${String(e?.message).slice(0, 60)}`); }
    }
  } catch (e) { noteRun(healFails, label, false); log(`[${label}] 실패: ${e.signal === 'SIGTERM' ? 'timeout' : String(e.message).slice(0, 80)}`); }
}
// 2026-07-02: 유지보수 잡 테이블화 — 스케줄 등록·모니터 freshness(HB_MAX)·시작시 catchup 3소비처가
//   같은 정의를 공유(중복 나열 drift 방지). maxAgeH = runMonitor 기대주기(초과=미실행 의심/catchup 대상).
//   각 항목 이력·사유는 git blame 참조(2026-06-12~17 신설분).
const MAINT_JOBS = [
  // 2026-08-22: 런타임 로그의 LLM 결함을 hallucination_history 로 옮긴다.
  //   news-cascade 의 asset 검증기가 실제 환각을 잡는데(unknown_kr_code 등) 그 발견이
  //   logger.warn 에서 끝나 추세로 안 쌓였다 — CLAUDE.md 규칙 2의 마지막 칸이 비어 있었다.
  //   요청 경로에서 SQLite 를 열면 보고서 생성과 락을 다투므로 수확만 주기로 돌린다.
  //   로그는 500개 캡(Redis)이라 주기가 길면 유실된다 — 실측으로 500건이 덮는 시간이
  //   **41.8분**(12건/분)이었다. 매시간은 부족해서 20분 간격으로 당겼다(실측 대비 2배 여유).
  //   그래도 유실되면 harvest 가 로그로 알린다(detectLogGap) — 조용한 유실은 '결함 없음' 과
  //   구분되지 않는다. 커밋할 산출물은 없다(DB 는 gitignore 대상).
  { label: 'harvest-log-defects',  script: 'scripts/harvest-log-defects.mjs',        timeoutMs: 60000,   commitPaths: [],                                     schedules: ['5,25,45 * * * *'],             maxAgeH: 2 },
  { label: 'dart-corpcodes',       script: 'scripts/fetch-dart-corp-codes.mjs',      timeoutMs: 300000,  commitPaths: ['data/dart-corp-codes.json'],          schedules: ['5 17 * * *'],                 maxAgeH: 30 },
  // 2026-07-04: 슬롯 0분→20분 — 07:00/16:00 KST 정각이 morning/afternoon 리포트 종료창(~xx:00:06)과 겹쳐
  //   lock skip 4연속(44h stale, 모니터는 감지만 하던 사각지대). 리포트 종료 후 여유 확보.
  { label: 'scan-accumulation',    script: 'scripts/scan-accumulation.mjs',          timeoutMs: 600000,  commitPaths: ['data/accumulation-watchlist.json'],   schedules: ['20 7 * * *', '20 22 * * *'],  maxAgeH: 20 },
  { label: 'build-us-smallcap',    script: 'scripts/build-us-smallcap-universe.mjs', timeoutMs: 600000,  commitPaths: ['data/us-smallcap-universe.json'],     schedules: ['0 19 * * 1'],                 maxAgeH: 8 * 24 },
  { label: 'scan-accumulation-us', script: 'scripts/scan-accumulation.mjs --us',     timeoutMs: 900000,  commitPaths: ['data/accumulation-watchlist-us.json'], schedules: ['30 21 * * *', '0 13 * * *'],  maxAgeH: 20 },
  { label: 'scan-insider-kr',      script: 'scripts/scan-insider-kr.mjs',            timeoutMs: 900000,  commitPaths: ['data/insider-kr-feed.json'],          schedules: ['30 7 * * *', '30 22 * * *'],  maxAgeH: 20 },
  { label: 'dart-prefetch',        script: 'scripts/prefetch-dart-financials.mjs',   timeoutMs: 900000,  commitPaths: [],                                     schedules: ['5 18 * * *'],                 maxAgeH: 30 },
  // 2026-09-18 사용자 "보고서 쓴 후에 이거를 정리해서 네이버 블로그에서도 써주면 좋겠네".
  //   발간 직후에 블로그용 글을 만들어 둔다(제목 후보 + 본문 + 사이트·유튜브 안내 + 투자 고지).
  //   **올리는 것은 사람이 한다** — 네이버는 2020-05 글쓰기 API 를 종료했고(광고성 글 대량 게재 차단),
  //   남은 자동 게시 수단은 브라우저 자동화뿐인데 그건 계정이 제재될 수 있는 방식이다.
  //   2026-09-18 사용자 "하루 3번만 올리자" → 같은 날 "그럼 네이버 블로그에 하루한번 아침에만 올려".
  //   아침 보고서(07:00 KST) 직후 한 번만 만든다 — 07:10 KST = 22:10 UTC. 크론은 UTC 로 적는다.
  //   하루 한 편이면 --session morning 으로 고정해도 되지만, 그날 아침 회차가 밀리면 빈손이 된다.
  //   최신 ko 보고서를 집게 두어 회차가 밀려도 그날 글은 나오게 한다.
  //   2026-09-19: 고쳐쓰기를 agy 로 넘기면서 예산을 300→600 초로 올린다. 실측 225초(7블록,
  //   블록당 24초) 로 옛 예산의 75% 를 썼다 — agy 는 네트워크 서비스라 느린 날이 있고,
  //   시간 초과로 죽으면 그날 아침 글이 통째로 없다. 로컬 4B 시절(15초)의 예산이었다.
  { label: 'blog-post',            script: 'scripts/make-blog-post.mjs',             timeoutMs: 600000,  commitPaths: ['reports/blog'],                       schedules: ['10 22 * * *'],                maxAgeH: 30 },
  //   만든 글을 Blogger 에 올린다(정식 API). 만들기 5분 뒤에 둔다 — 같은 잡으로 묶으면
  //   글 만들기가 느려졌을 때 게시까지 통째로 시간 초과가 된다.
  //   네이버가 아니라 Blogger 인 이유: 네이버는 자동 게재가 약관 위반이고 글쓰기 API 도 없다.
  //   중복 게시는 reports/blog/.published.json 이 막는다(이미 올린 글이면 수정만 한다).
  { label: 'blog-publish',         script: 'scripts/blog-publish.mjs',               timeoutMs: 300000,  commitPaths: ['reports/blog'],                       schedules: ['15 22 * * *', '45 3 * * *', '45 12 * * *'], maxAgeH: 30 },
  // 2026-10-26 네이버 블로그 'AI주식분석' 카테고리(사장님 "하루 한번 올려라" · 분석 글은 제목 따로). 글쓰기 API 가 없어
  //   전용 프로필(secrets/naver-profile) 헤드리스로 편집기를 쓴다 — 사장님이 '완전 자동(제재 위험 감수)' 을 골랐다.
  //   07:30 KST 는 아침 글(07:10) 뒤. 12:45 는 아침 글이 늦게 나온 날의 그물 — 같은 글은 .naver-published.json 이 막는다.
  { label: 'naver-blog-post',      script: 'scripts/naver-blog-post.mjs --daily --analysis', timeoutMs: 300000, commitPaths: ['reports/blog'],              schedules: ['30 22 * * *', '45 3 * * *'], maxAgeH: 30 },
  // 2026-10-15 플랫폼별 일일 기록(사장님 10/14 "구독 전환율·시청률·노출수·조회수 다 챙겨라") — YouTube 분석(찬 날)·Blogger 페이지뷰 → logs/platform-daily.json
  // 2026-10-15 전향적 예측 장부(사장님 "전향적연구하라 … 왜 오늘같은 일을 예측못했는지") — 장 전에 고정 기록, 장 뒤 채점.
  //   기록: KR 08:30·08:50 KST(월~금) · US 21:50·22:20 KST. 두 번 거는 건 한 번 놓쳐도 장 전에 남기려고 — 같은 날 줄은 다시 안 쓴다.
  //   채점: 16:20·07:20 KST. 커밋 시각이 '장 전에 적었다' 는 증거라 산출물을 바로 커밋·푸시한다.
  { label: 'forecast-record-kr',   script: 'scripts/forecast-record.mjs --market kr', timeoutMs: 120000, commitPaths: ['data/forecast-ledger.jsonl'], schedules: ['30,50 23 * * 0-4'], maxAgeH: 80, duringReport: true },
  { label: 'forecast-record-us',   script: 'scripts/forecast-record.mjs --market us', timeoutMs: 120000, commitPaths: ['data/forecast-ledger.jsonl'], schedules: ['50 12 * * 1-5', '20 13 * * 1-5'], maxAgeH: 80, duringReport: true },
  { label: 'forecast-score',       script: 'scripts/forecast-score.mjs',             timeoutMs: 180000,  commitPaths: ['data/forecast-scores.jsonl', 'data/forecast-summary.json'], schedules: ['20 7 * * *', '20 22 * * *'], maxAgeH: 30, duringReport: true },
  // 2026-10-15 사장님 "예측력 전향적 연구 — 종목선정·매수·매도·심판 엔진": 회차 결정을 발간 직후 장부에 고정(커밋 시각 = 증거),
  //   채점은 하루 두 번(미국 마감 뒤·한국 마감 뒤). 프로토콜 docs/prospective-study-protocol.md.
  { label: 'engine-ledger-record', script: 'scripts/engine-ledger-record.mjs',      timeoutMs: 60000,   commitPaths: ['data/engine-ledger.jsonl', 'data/engine-study.json'], schedules: ['7,27,47 * * * *'], maxAgeH: 2, duringReport: true },
  // 2026-10-30: 시장 폭(200일선 아래·데드크로스 비율, 시장별) — 보고서 KR 판정 이유 한 줄 + 전향 연구 v0.3 B 가설 국면. KST 07:10(미국 장 뒤)·16:10(한국 장 뒤).
  { label: 'market-breadth',       script: 'scripts/market-breadth.mjs',            timeoutMs: 900000,  commitPaths: ['data/market-breadth.json', 'data/market-breadth.jsonl'], schedules: ['10 22 * * *', '10 7 * * *'], maxAgeH: 30 },
  // 2026-11-07 사장님 '이번 급락장 기반으로 전향적연구 해' — 개장 전 고정한 급락 예측(data/crash-study-2026-11.json)을 만기마다 채점. 만기 전은 pending.
  { label: 'crash-study-score',    script: 'scripts/crash-study-score.mjs',           timeoutMs: 300000,  commitPaths: ['data/crash-study-2026-11-score.json'], schedules: ['30 7 * * 1-5'], maxAgeH: 80 },  // UTC — KST 16:30 평일
  { label: 'engine-ledger-score',  script: 'scripts/engine-ledger-score.mjs',       timeoutMs: 600000,  commitPaths: ['data/engine-summary.json'], schedules: ['45 22 * * *', '45 7 * * *'], maxAgeH: 30 },
  // 2026-10-16: 보고서 → 가상매매(/paper-trading). 로컬 생성기로 옮긴 뒤 부르는 곳이 없어 '처리된 리포트 0' 이었다.
  { label: 'paper-trade-sync',     script: 'scripts/paper-trade-sync.mjs',            timeoutMs: 180000,  commitPaths: [], schedules: ['12,32,52 * * * *'], maxAgeH: 2, duringReport: true },
  // 2026-10-15: 정확도 probe(우리 값 vs CNN·Yahoo 공식 소스 → accuracy_probe_log) + 전 페이지 렌더 감사가 8/19 이후 0회.
  //   원인: Windows 작업 스케줄러 6h 태스크(run-monitor-deep.bat)가 돌렸는데, 8/21 맥 이식 때 '죽은 Windows 런처'로
  //   지우면서(128b1e1b) 맥 쪽 일정을 안 만들었다. session-spotcheck 의 6h spawn 경로도 맥에선 아무도 안 부른다.
  //   보고서 시각(05:30·10:30·14:30·20:00·22:30 KST)을 피해 6시간마다. 렌더 감사가 7~13분(실측) — 보고서 중엔 안 돈다.
  { label: 'monitor-deep',         script: 'scripts/monitor-deep.mjs --base=https://flowvium.net', timeoutMs: 1200000, commitPaths: [], schedules: ['15 3,9,15,21 * * *'], maxAgeH: 8 },
  { label: 'platform-daily',       script: 'scripts/platform-daily.mjs',             timeoutMs: 180000,  commitPaths: [],                                     schedules: ['35 0 * * *'],                maxAgeH: 30 },
  //   쇼츠를 글로 푼다. 2026-09-18 사용자 "쇼츠영상 올릴 때에도 계속 같이 올리고 그거 주제로".
  //   **하루 전편(9편)을 쓰지 않는다** — 구글이 2024년부터 대량 생성 콘텐츠를 강등하고,
  //   자동 생성 뉴스 요약 9편/일이 정확히 그 모양이다. 하루 2편(회당 1편)으로 나눠 올린다.
  //   대본(hooks)이 남은 편만 쓴다. 헤드라인만으로는 제목 나열이라 얇은 글이 된다.
  //   2026-09-19: agy 전환으로 실측 91초(3블록). 예산은 blog-post 와 같은 이유로 올린다.
  //   2026-10-22 쉼(Mac mini2 — 블로그 담당 결정): 글 72→90편 늘어도 누적 조회 20→22·7일 2(logs/platform-daily.json).
  //   블로그는 하루 1편(blog-post 아침 글)만 남기고 쇼츠 글은 멈춘다. 10/29 재측정에서 7일 조회 10 미만이면 중단을 사장님께 올린다.
  //   되살리려면 아래 줄의 주석을 푼다. 기존 글은 그대로 둔다.
  // { label: 'shorts-blog',          script: 'scripts/make-shorts-blog.mjs --max-items 5',  timeoutMs: 480000,  commitPaths: ['reports/blog'],                       schedules: ['40 3 * * *', '40 12 * * *'],  maxAgeH: 20 },
  // 2026-09-25 사장님 "우리가 놓친 요소가 없는지 항상 확인해야되. 너무 빨리 팔지는 않았는지도".
  //   청산 품질(손절·목표·매도엔진 매도 뒤 20거래일)을 손으로 돌릴 때만 봤다 — 마지막이 일주일 전이었다.
  //   매주 일요일 04:40 KST(토 19:40 UTC): 토요일 tune-sell-rules 뒤, 아침 보고서 준비(05:30~) 전.
  // 2026-09-26 사장님 "시간이 지나서 못올린다는게 말이됨? 예비를 계속 뽑아놔야지".
  //   21:45 쇼츠가 렌더 중 멈춰 통째로 안 나갔다. 매시 30분에 예비가 없으면 2순위 이슈로 한 편 만들어 둔다.
  //   정규 회차(:10 :15 :20 :45)·백필(:00 :15 :20 :40)과 엇갈리는 분. 보고서 중·다른 렌더 중이면 스스로 쉰다.
  // 2026-09-27 사장님 "구독자 올릴수있는건 다 해봐" — 매일 게시물(이미지) 한 편: 최근 24시간 조회 최고 쇼츠.
  //   이미지 게시물은 쇼츠 피드에서 비구독자에게도 추천된다(공식). API 가 없어 브라우저(전용 프로필)로.
  //   19:10 KST(10:10 UTC) — 쇼츠 회차(18:20·21:45)와 엇갈림. 하루 한 번(logs/yt-posts.json).
  // 2026-10-19 Mac mini2(사장님) 점검: 고정 댓글 없는 편이 있었다(AvHbcWuXvJQ — 10/16 달기 시간초과, 다시 거는 길 없음).
  //   매일 13:00 KST(04:00 UTC — 정오 보고서 뒤·14:10 첫 쇼츠 전) 최근 14일 발행분 중 lib/pin-state needsPin 인 편만 다시 달고 10분 뒤 시청자 화면 재확인.
  //   같은 편 3번 실패하면 멈춘다(사람에게). 프로필 잠금을 기다린다(관련 동영상·게시물과 같은 프로필).
  { label: 'pin-sweep',            script: 'scripts/yt-pin-comment.mjs --recent 336 --then-verify 600', timeoutMs: 2400000, commitPaths: [],                    schedules: ['0 4 * * *'],                  maxAgeH: 30 },
  // 2026-10-23 사장님 "댓글다는게 좀 미흡할때가 많네"(Mac mini2 경유): 발행 뒤 15분 안 달기 → 고정 → +10분·+24시간 로그아웃 재확인.
  //   발행 경로마다 붙인 달기(video-publish 등)는 그대로 두고, 이 잡이 채널 업로드 목록의 **공개** 편을 10분마다 본다 —
  //   예약 공개 롱폼(한국 마감판)은 공개 전엔 댓글 칸이 없어 업로드 직후 달기가 실패했고 다시 고르는 길이 없었다.
  //   할 일 없으면 API 3단위만 쓰고 끝(창 없음). 실패하면 logs/pin-alert.jsonl 에 남기고 멈춘다 → 정시 점검(shorts-today-check)이 알린다.
  //   보고서 중에도 돈다 — 창 없는 브라우저 하나·몇 편이라 가볍고, 늦으면 '15분 안' 을 못 지킨다.
  // 2026-10-27 사장님(Mac mini2 경유): 시청자 댓글엔 늦어도 24시간·매시 보면 1시간 안에 1~2줄 답글. 규칙은 lib/comment-reply.
  //   정치·욕설·스팸은 건너뛴다(지우지 않는다). 영상당 하루 5·계정 하루 20. 할 일 없으면 조용히 끝난다.
  // 2026-11-09 사장님(Mac mini2 경유): 팬 댓글 점검은 하루 한 번 — 매시 → 18:23 KST(09:23 UTC). 최근 7일 댓글을 보니 하루 한 번이라도 빠지는 댓글은 없다.
  { label: 'yt-reply',             script: 'scripts/yt-reply-comments.mjs',          timeoutMs: 900000,  commitPaths: [], duringReport: true,                  schedules: ['23 9 * * *'],                 maxAgeH: 30 },
  // 2026-11-02 사장님(Mac mini2 경유): 새 롱폼(11/02~)에 최종 화면(시청자 맞춤 동영상 + 구독) — Data API 에 없어 스튜디오 헤드리스(youtube-profile 잠금).
  //   올린 지 30분 지난 공개 편만, 편당 최대 3번. 할 일 없으면 브라우저를 안 띄운다. 11/16 클릭률 측정. 근거 lib/endscreen-due.test.
  { label: 'yt-endscreen',         script: 'scripts/yt-endscreen.mjs',               timeoutMs: 900000,  commitPaths: [],                                     schedules: ['25,55 * * * *'],              maxAgeH: 2 },
  { label: 'pin-watch',            script: 'scripts/yt-pin-comment.mjs --due',      timeoutMs: 1500000, commitPaths: [], duringReport: true,                  schedules: ['*/10 * * * *'],               maxAgeH: 2 },
  // 2026-11-25 사장님: 고정 댓글 옛 문구(aisviagent)를 '카톡에서 AISVI 검색' 문구로 — 지우지 않고 수정, 조회 높은 편부터 하루 20편. 12:40 KST(보고서·pin-sweep 13:00 앞).
  { label: 'pin-rewrite',          script: 'scripts/yt-pin-comment.mjs --rewrite-due --max 20', timeoutMs: 2400000, commitPaths: [], schedules: ['40 3 * * *'], maxAgeH: 30 },
  // 2026-10-29 사장님(Mac mini2 경유): 썸네일 관문 기준을 채널 성적으로 — 지난 7일 조회 > 그 전 7일이면 7.0·7.5, 아니면 7.5·8.
  //   날마다 다시 잰다(logs/thumb-bar.json, 기록 thumb-bar.jsonl). 09:13 KST = 00:13 UTC — 보고서 시간 밖, API 몇 단위.
  { label: 'thumb-bar',            script: 'scripts/thumb-bar.mjs',                   timeoutMs: 120000,  commitPaths: [],                                     schedules: ['13 0 * * *'],                 maxAgeH: 30 },
  { label: 'yt-post',              script: 'scripts/youtube-post.mjs',                timeoutMs: 600000,  commitPaths: [],                                     schedules: ['10 10 * * *'],                maxAgeH: 30 },
  //   2026-09-28: :30 → :50. 보고서 트리거(05:30·10:30·14:30·22:30)와 같은 분이라 '보고서 중이면 쉰다' 검사를 먼저 통과해
  //   보고서와 나란히 렌더했다(9/28 22:30 실패). :50 이면 :30 보고서는 이미 돌고 있어 쉰다(lib/spare-schedule.test).
  //   2026-09-30: 쇼츠 끝 flowvium.net 2초 카드를 오늘 사이트 화면으로 다시 굽는다(아침보고서 뒤 07:45 KST = 22:45 UTC).
  //   카드 띠가 보고서 화면 캡처라 날짜가 박힌다 — 고정으로 두면 옛 숫자가 나간다.
  { label: 'flowvium-card',        script: 'scripts/refresh-flowvium-card.mjs',       timeoutMs: 360000,  commitPaths: [],                                     schedules: ['45 22 * * *'],                maxAgeH: 30 },
  // 2026-10-02 사장님 지시: 주 1회(월 09:20 KST) 스튜디오 트렌드 탭 → 주제어(logs/yt-trends.json) + 칸별 48h 성적 보고
  { label: 'yt-trend-topics',      script: 'scripts/yt-trend-topics.mjs',             timeoutMs: 360000,  commitPaths: [],                                     schedules: ['20 0 * * 1' ],                maxAgeH: 170 },
  // 2026-10-06 사장님 "숏폼 묶어 롱폼" → 시험판 확인 뒤 "고": 하루치 쇼츠를 묶은 가로 롱폼 '뉴스 총정리'(22:10 KST, 마지막 쇼츠 21:45 뒤·22:30 보고서 전). 4편 미만이면 안 만든다.
  // 2026-10-12 사장님 결정(Mac mini2 경유, "수익이 제일 높을 만한 방향으로" → A안): 매일 총정리를 내린다 — 조회 10/7 4 · 10/9 0 · 10/10 1.
  //   대신 **주 1회 4~6분 단일 이슈 해설**(그 주 쇼츠 여러 편이 다룬 이슈, 기사 본문 근거). 근거·관문은 lib/weekly-explainer.test.mjs.
  //   일요일 17:00 KST(08:00 UTC) — 16:20·18:20 쇼츠 사이. 일요일이 실패·보고서로 건너뛰면 월요일 같은 시각이 다시 시도한다
  //   (스크립트가 '이번 주 이미 올림' 이면 아무것도 안 한다 — logs/weekly-explainer.json).
  // { label: 'daily-roundup',     script: 'scripts/video/make-daily-roundup.mjs --upload public', timeoutMs: 900000, commitPaths: [], schedules: ['10 13 * * *'], maxAgeH: 30 },
  // 2026-10-20 중단(데이터로 결정, 사장님 지시로 48h 재측정): 첫 회 vGz0L2eoOF0(10/18 17:00, 공개) 49h 조회 **9** —
  //   같은 날 같은 나이(44~52h) 쇼츠 8편 조회 222~1,133(중앙 ~1,000). 매일 총정리(4·0·1)를 내린 것과 같은 모양이다. 다시 켜려면 아래 주석을 푼다.
  // { label: 'weekly-explainer',     script: 'scripts/video/make-weekly-explainer.mjs --upload public', timeoutMs: 3600000, commitPaths: [],                                  schedules: ['0 8 * * 0', '0 8 * * 1'],     maxAgeH: 8 * 24 },
  // 2026-10-22 사장님: 매일 시장 요약 롱폼(레퍼런스 오선의 미국 증시 '오늘의 요약'). 근거·규칙 lib/market-brief.test.mjs.
  //   미국판: 아침 보고서가 07:00 에 끝난 뒤 KST 07:05·07:25·07:45 (UTC 22시). 휴장(뉴욕 마감일 ≠ 어제)·창 밖(06:30~11:00)이면 스크립트가 거른다.
  //   한국·유럽판: 저녁 보고서(20:00~21:30) 전 KST 19:35 에 만들어 '미국 개장 1시간 전'(서머타임 21:30 / 해제 뒤 22:30) 예약 공개.
  //     놓치면 보고서 뒤 21:35·21:55 에 다시(그때는 바로 공개). 같은 날 같은 판은 한 번만(logs/market-brief.json).
  //   쇼츠와 같은 렌더 락(logs/video-publish.lock)을 최대 20분 기다린다.
  { label: 'market-brief-us',      script: 'scripts/video/make-market-brief.mjs --edition us --upload public',   timeoutMs: 2400000, commitPaths: [], schedules: ['5,25,45 22 * * *'],             maxAgeH: 30 },
  // 2026-10-23 한국·유럽판 중단 — 18:00 마감판과 한국 마감이 겹친다(사장님 "왜 이게 고쳐지지 않는건지").
  //   유럽만 남기면 이유를 댈 기사가 없다(10/21 16~21시 유럽 증시 기사 0건). agy·Claude 검토 일치: 하루 3편(07·12·18시).
  //   오늘 밤 미국 일정은 18:00 마감판 일정 장이 맡는다. 다시 켜려면 아래 주석을 푼다.
  // { label: 'market-brief-kreu',    script: 'scripts/video/make-market-brief.mjs --edition kreu --upload public', timeoutMs: 2400000, commitPaths: [], schedules: ['35 10 * * *', '35,55 12 * * *'], maxAgeH: 30 },
  // 2026-10-23 사장님 "한국사람들 점심시간이랑 퇴근시간에 많이 볼 수 있도록 한국장 중간과 끝나고도 롱폼 정리".
  //   오전판: 오전장 정리 기사가 11:30 께 나온다(10/22 실측). 그런데 점심 보고서(10:30 시작)가 12:00 정시 발간까지 기다리며
  //     파이프라인을 쥐고 있어 그 전에는 렌더가 비켜선다(report-running) — 10/23 확인. 그래서 KST 12:03·12:18·12:33 에 만들어 바로 공개.
  //   마감판: 마감 종합 기사가 15:45~16:30 에 나온다 → KST 16:40·17:00·17:20 에 만들어 18:00(퇴근길) 예약 공개.
  //   창(오전판 11:20~13:30, 마감판 16:20~19:30)·장 상태(오전판 = 장중, 마감판 = 마감)·휴장은 스크립트가 거른다.
  { label: 'market-brief-krmid',   script: 'scripts/video/make-market-brief.mjs --edition krmid --upload public',   timeoutMs: 2400000, commitPaths: [], schedules: ['3,18,33 3 * * *'],              maxAgeH: 30 },
  { label: 'market-brief-krclose', script: 'scripts/video/make-market-brief.mjs --edition krclose --upload public', timeoutMs: 2400000, commitPaths: ['data/market-close'], schedules: ['40 7 * * *', '0,20 8 * * *'], maxAgeH: 30 },
  // 2026-10-28 상시 쇼츠 풀(Mac mini2·사장님 위임 "36시간치") — 나간 만큼 밤에 채운다. 매시 :05 — agy 그림 할당량이 몇 시간 창이라(10/28 실측 창당 약 12장, 리셋 약 3시간) 소진되면 리셋 시각을 logs/agy-image-reset.json 에 남기고, 그 전 실행은 바로 끝난다. 창은 번갈아 — 이쪽 창이 소진되면 그다음 창은 まちのナゼ 몫이라 리셋 + 3시간 뒤에 잡는다(Mac mini2 합의). 풀이 차 있어도 바로 끝난다. 보고서가 돌면 스스로 기다린다.
  // 2026-11-13 쇼츠 주간 채널 지침(사장님 11/12 "편마다 구성 다르게, 11/16 월부터 매주 지침 1장, 제작은 그 파일만") — 월 09:00 KST.
  //   지난 주 48h 성적 → data/channel-guide/flowvium-shorts.{json,md}. video-publish·상시 쇼츠가 읽는다(lib/channel-guide).
  { label: 'channel-guide',        script: 'scripts/channel-guide.mjs',               timeoutMs: 120000,  commitPaths: ['data/channel-guide'],                 schedules: ['0 0 * * 1'],                 maxAgeH: 192 },
  { label: 'evergreen-fill',       script: 'scripts/video/make-evergreen-short.mjs --fill-hours 120', timeoutMs: 10800000, commitPaths: [], schedules: ['5 * * * *'], maxAgeH: 30 },
  { label: 'shorts-spare',         script: 'scripts/shorts-spare.mjs',                timeoutMs: 1800000, commitPaths: [], reportSkipIsRun: true,                                     schedules: ['50 * * * *'],                 maxAgeH: 24 },
  { label: 'exit-quality',         script: 'scripts/analyze-exit-quality.mjs',       timeoutMs: 900000,  commitPaths: [],                                     schedules: ['40 19 * * 6'],                maxAgeH: 9 * 24 },
  { label: 'sell-outcomes',        script: 'scripts/evaluate-sell-outcomes.mjs',     timeoutMs: 600000,  commitPaths: [],                                     schedules: ['35 18 * * *'],                maxAgeH: 30 },
  // 2026-08-20: 매수 추천 결과 평가가 스케줄에 없어서 사람이 손으로 돌릴 때만 실행됐다.
  //   실증: 평가시점이 지난 추천 220건 적체 · 월별로 보면 2026-06 은 'sold' 708건뿐이고
  //   이 스크립트가 쓰는 종류(hit_target/stop_loss/not_entered/still_holding)가 0건이었다.
  //   'sold' 는 보고서 파이프라인(saveSellRecommendations)이 따로 써서 겉보기엔 쌓이는 듯 보였다.
  //   이 루프가 tune-buy-rules/tune-sell-rules 학습과 수익률 통계의 입력이라 멈추면 판단 근거가 썩는다.
  { label: 'buy-outcomes',         script: 'scripts/evaluate-recommendations.mjs',   timeoutMs: 900000,  commitPaths: [],                                     schedules: ['50 18 * * *'],                maxAgeH: 30 },
  // 2026-10-25 공개 성적표 + 시장 성적 축소 판정(scripts/scorecard.mjs · 근거 lib/scorecard.test.mjs 머리말).
  //   모든 매수 추천을 같은 규칙으로 14일 다시 채점 → data/scorecard.json(gitignore). /track-record 화면과 보고서 생성기(시장 축소)가 읽는다.
  //   보고서 생성기는 48시간 넘은 성적표는 안 쓴다 — 멈추면 축소가 저절로 풀린다(막히지 않는다). 시세 300여 종목 · 1~2분.
  { label: 'scorecard',            script: 'scripts/scorecard.mjs',                  timeoutMs: 900000,  commitPaths: [],                                     schedules: ['25 10 * * *'],                maxAgeH: 30 },
  // 2026-09-07: buy-outcomes 는 매일 도는데 **--verify 는 아무 데서도 안 돌았다.**
  //   그래서 매도추천이 닫은 건들이 손익 없이 쌓였다(실측 41건, 최근 7일 sold 의 30%).
  //   더 나쁜 건 손절이 'sold' 로 묻히는 것이다 — 앞선 실측에서 109건이 그렇게 묻혀
  //   손절률이 9.8% 로 보였다(실제 23.4%). 위험도가 절반 이하로 보인다.
  //   한 번 돌려 보니 41건 → 12건으로 줄었다. 밀린 것이지 고장이 아니었다.
  //   평가(18:50) 직후에 검증을 돌린다. 건수를 제한해 Yahoo 를 몰아치지 않는다.
  { label: 'buy-outcomes-verify',  script: 'scripts/evaluate-recommendations.mjs --verify --limit=80', timeoutMs: 900000, commitPaths: [],           schedules: ['10 19 * * *'],                maxAgeH: 30 },
  // ⚠ maxAgeH 는 "이만큼 안 돌았으면 놓친 것" 기준이다. 주기보다 조금만 길게 잡아야
  //   놓친 직후 소급된다(auto-monitor 가 20분마다 stale 잡 1개를 즉석 실행).
  //   2026-09-12: node-cron 이 실행을 827번 놓쳤다(최근 이틀 68번) — 단일 프로세스라 한 작업이
  //   오래 물면 그 사이 스케줄이 밀린다. 그날 shorts-health 가 08:30 에 그렇게 날아갔다.
  //   느슨하면(주기 6h 에 maxAgeH 14) 놓친 뒤 8시간을 더 기다린다.
  // 2026-09-09: 조회수가 09-08 부터 1/3 로 떨어졌는데 사흘 뒤 사용자가 물어서야 알았다.
  //   shorts_stats 수집은 자동이었지만 판정이 없었다. 나이 맞춘 중앙값을 매일 재고,
  //   하락이면 종료코드 1 로 경보를 올린다. 마지막 편이 8시간을 넘긴 뒤에 돈다.
  // 2026-09-10: 원장 기록은 try/catch 안이라 실패해도 발행이 계속된다(업로드를 되돌릴 이유는 없다).
  //   그런데 로그의 "⚠ 편성 대장 기록 실패" 를 아무도 안 봤고, 원장이 0편으로 남자 중복 방지가
  //   꺼져 같은 뉴스가 56분 간격으로 두 번 나갔다. 실패는 나되 **누적되지는 않게** 한다.
  //   유튜브를 기준으로 원장을 맞춘다. 슬롯 묶음이 끝난 직후마다 본다(호출 1건, 싸다).
  { label: 'shorts-reconcile',     script: 'scripts/shorts-reconcile.mjs --hours 24 --yes', timeoutMs: 120000, commitPaths: [],           schedules: ['50 1 * * *', '50 5 * * *', '50 10 * * *', '55 13 * * *'], maxAgeH: 7 },  // UTC — KST 10:50·14:50·19:50·22:55
  // 2026-09-10: 올라간 영상이 만든 영상과 같은지 아무도 안 봤다. 렌더 로그는 "광고를 붙인다" 를
  //   찍지만 붙었는지는 확인하지 않는다. 길이·공개상태·제목중복을 하루 두 번 대조한다.
  //   내리거나 지우지 않는다 — 알리기만 한다.
  { label: 'shorts-verify',        script: 'scripts/shorts-verify-published.mjs --hours 24', timeoutMs: 120000, commitPaths: [], schedules: ['20 4 * * *', '20 14 * * *'], maxAgeH: 13 },  // UTC — KST 13:20·23:20
  { label: 'shorts-health',        script: 'scripts/shorts-health.mjs',              timeoutMs: 120000,  commitPaths: [],                                     schedules: ['30 23 * * *'],                maxAgeH: 26 },  // 23:30 UTC = 08:30 KST
  { label: 'tune-sell-rules',      script: 'scripts/tune-sell-rules.mjs --apply',    timeoutMs: 600000,  commitPaths: ['data/sell-rules-tuned.json'],         schedules: ['5 19 * * 6'],                 maxAgeH: 9 * 24 },
  { label: 'tune-buy-rules',       script: 'scripts/tune-buy-rules.mjs --apply',     timeoutMs: 600000,  commitPaths: ['data/buy-rules-tuned.json'],          schedules: ['20 19 * * 6'],                maxAgeH: 9 * 24 },
  { label: 'build-backlog',        script: 'scripts/build-backlog.mjs',              timeoutMs: 1200000, commitPaths: ['data/backlog.json'],                  schedules: ['5 20 * * 6'],                 maxAgeH: 9 * 24 },
  { label: 'build-financials',     script: 'scripts/build-financials-cache.mjs',     timeoutMs: 1500000, commitPaths: ['data/financials.json'],               schedules: ['35 19 * * *'],                maxAgeH: 30 },
  // 2026-07-03: 전향연구 평가 — shadow 룰(live 미참여 후보)의 전향 5/10일 성적 주간 집계(TER 회고 후속).
  // 2026-09-13: 공매도 잔고 순환 적재. FINRA 결제일 기준 월 2회 갱신이라 하루 한 번이면 넉넉하고,
  //   한 회차 150종이면 715종 풀이 5일에 한 바퀴 돈다. 08:40 UTC = 17:40 KST —
  //   보고서 다섯 회차(13:30·20:30·01:30·05:30·11:00 UTC)와 옆 세션 새벽 배치(15:20~20:15 UTC) 사이.
  // 2026-09-15: 종목 섹터·이름 순환 적재. 섹터는 거의 안 바뀌어 90일 주기라 한 회차 200종이면 넉넉하다.
  //   09:20 UTC = 18:20 KST — 보고서 다섯 회차와 공매도 적재(08:40 UTC) 사이.
  { label: 'ticker-sectors',      script: 'scripts/ingest-ticker-sectors.mjs --limit=200', timeoutMs: 900000, commitPaths: [],          schedules: ['20 9 * * *'],                 maxAgeH: 30 },
  { label: 'short-interest',       script: 'scripts/ingest-short-interest.mjs --limit=150', timeoutMs: 900000, commitPaths: [],           schedules: ['40 8 * * *'],                 maxAgeH: 30 },
  { label: 'eval-shadow-rules',    script: 'scripts/eval-shadow-rules.mjs',          timeoutMs: 600000,  commitPaths: [],                                     schedules: ['50 19 * * 6'],                maxAgeH: 9 * 24 },
  // 2026-07-04: 전 종목(1,338) 회사페이지 *렌더* 전수검증 주간 — API 전수(audit-company-*)와 별개로
  //   실제 화면 렌더(NaN/에러/스켈레톤/가격 미렌더)를 detector 로 회귀 감시(사용자 "모든 회사 페이지 캡쳐검증").
  { label: 'audit-company-render', script: 'scripts/visual/audit-company-render.mjs', timeoutMs: 1800000, commitPaths: [],                                    schedules: ['40 20 * * 6'],                maxAgeH: 9 * 24 },
  // 2026-07-04 (이연 이행): ETF SO 일일 스냅샷 — US 마감(20:00 UTC) 직후. ΔSO×가격=창설/상환 실측(ETF별·일별).
  { label: 'snapshot-etf-so',      script: 'scripts/snapshot-etf-so.mjs',            timeoutMs: 120000,  commitPaths: [],                                     schedules: ['15 20 * * 1-5'],              maxAgeH: 4 * 24 },
];
for (const j of MAINT_JOBS) for (const s of j.schedules) {
  cron.schedule(s, () => runMaintenance(j.label, j.script, j.timeoutMs, j.commitPaths, j), { timezone: TZ });
}
log(`유지보수 cron 등록: ${MAINT_JOBS.length} 잡 (DART/매집/내부자/튜닝/backlog/재무 — MAINT_JOBS 단일소스)`);

// ── 2026-07-02 시작시 catchup (놓친 슬롯 자기치유) ────────────────────────────────
//   컷오버·재부팅·러너 다운 동안 지나간 슬롯은 종전 *영구 미실행*: HTTP 크론은 Redis TTL 만료로 콜드캐시
//   (signal-retrospective 14일 키 사망 + /api/signals 빈배열 — 2026-07-02 같은 날 2건 실증), 유지보수 잡은
//   모니터가 flag 만 하고 다음 슬롯(주간이면 최대 1주)까지 방치. 시작 3분 후(웹 기동 대기) 1회 소급 실행.
//   설계: HTTP=cron-last-run.json 의 마지막 성공이 주기(일간 36h/주간 8일) 초과 시. 유지보수=heartbeat 나이
//   > maxAgeH. 전부 순차(await) — LLM/GPU 크론(investment-strategy 등) 동시 폭주 방지. 보고서 파이프라인
//   실행 중이면 중단(다음 재시작이 재시도). 발신성 크론(send-alerts=메일)은 소급 금지(과거 알림 소급발송 방지).
const CATCHUP_EXCLUDE = /send-alerts/;
async function startupCatchup() {
  // HTTP 크론: path 별 최단 주기(같은 path 다중 슬롯=일간) — dow 필드가 '*' 아니면 주간으로 간주.
  const periods = new Map();
  for (const c of crons) {
    if (!c.path || !c.schedule || CATCHUP_EXCLUDE.test(c.path)) continue;
    const dow = String(c.schedule).trim().split(/\s+/)[4];
    const periodMs = (dow && dow !== '*') ? 8 * 86400000 : 36 * 3600000;
    if (!periods.has(c.path) || periodMs < periods.get(c.path)) periods.set(c.path, periodMs);
  }
  let ran = 0;
  for (const [path, periodMs] of periods) {
    if (Date.now() - (_lastRun[path] ?? 0) < periodMs) continue;
    if (await isReportPipelineRunning()) { log('[catchup-cron] 보고서 파이프라인 실행 중 — 잔여 소급 중단(다음 재시작 재시도)'); return; }
    const ago = _lastRun[path] ? `${Math.round((Date.now() - _lastRun[path]) / 3600000)}h 전` : '기록 없음';
    log(`[catchup-cron] ${path} — 마지막 성공 ${ago} > 주기, 소급 실행`);
    await runJob(path); ran++;
  }
  // 유지보수 잡: heartbeat 나이 기준 (runMaintenance 가 성공 시 갱신).
  let hb = {};
  try { hb = JSON.parse(readFileSync(resolve(process.cwd(), 'logs/maintenance-heartbeat.json'), 'utf8')); } catch { /* 최초 */ }
  for (const j of MAINT_JOBS) {
    const ts = hb[j.label] ? new Date(hb[j.label]).getTime() : 0;
    if (ts && (Date.now() - ts) / 3600000 <= j.maxAgeH) continue;
    if (await isReportPipelineRunning()) { log('[catchup-maint] 보고서 파이프라인 실행 중 — 잔여 소급 중단'); return; }
    log(`[catchup-maint] ${j.label} — heartbeat ${ts ? Math.round((Date.now() - ts) / 3600000) + 'h 전' : '무기록'} > ${j.maxAgeH}h, 소급 실행`);
    await runMaintenance(j.label, j.script, j.timeoutMs, j.commitPaths, j); ran++;
  }
  log(`[catchup] 시작시 소급 완료 — ${ran}개 실행`);
}
setTimeout(() => { startupCatchup().catch((e) => log(`[catchup] 실패: ${String(e?.message).slice(0, 80)}`)); }, 180000);

// 2026-06-12: 시장 쇼크 즉시 감지 (사용자 "트럼프 트윗/기사 영향 즉각 고려") — 10분마다
//   check-market-shock(속보 키워드/VIX 인트라데이/KOSPI·원화 — 전부 결정론). 임계 초과 시
//   비정기 보고서 트리거 → earlyWarning/stance 가 신선 데이터로 즉각 재발간. 과발간 방지:
//   2시간 쿨다운 + 보고서 lock 시 skip (run-report.bat 자체 mutex 가 동시성 2중 보호).
let lastShockTrigger = 0;
const SHOCK_COOLDOWN_MS = 2 * 60 * 60 * 1000;
async function runShockCheck() {
  try {
    const { stdout } = await execFileAsync('node', ['scripts/check-market-shock.mjs'], { timeout: 90000, windowsHide: true, maxBuffer: 1024 * 1024 });
    const r = JSON.parse(stdout.trim().split('\n').at(-1));
    if (!r.shock) return;
    log(`[shock] 🚨 시장 쇼크 감지 (score ${r.score}): ${r.signals.join(' | ')}`);
    if (Date.now() - lastShockTrigger < SHOCK_COOLDOWN_MS) { log('[shock] 쿨다운 중 — 보고서 트리거 skip'); return; }
    if (await isReportPipelineRunning()) { log('[shock] 보고서 이미 실행 중 — skip'); return; }
    // 2026-08-26: 정기 실행 직전이면 비켜준다. 이 안전망들은 20분마다 돌아 항상 :20 에 뜨는데
    //   정기 트리거는 :30 이라, 락을 잡으면 정기 실행이 [SKIP] 된다(실측 3일간 3회).
    //   08-26 은 연쇄였다 — shock 이 midnight 를 굶기자 catchup 이 그 부재를 메우려다 morning 을 굶겼다.
    const defer = shouldDeferUnscheduled();
    if (defer.defer) { log(`[shock] 비켜감 — ${defer.reason}`); return; }
    lastShockTrigger = Date.now();
    // 2026-08-31: autoUpload 가 없어서 생성만 하고 발행을 안 했다. 실측 —
    //   12:20 쇼크(KOSPI -3.9% · 이란) → 12:25 DB 저장(quality 93) → 라이브는 그대로.
    //   12:41 모니터: "🚨 라이브 미반영 … 라이브가 83분 뒤처짐".
    //   report.log 끝줄이 원인이었다: "✅ 생성 완료. 내용 확인 후 업로드: --upload=latest".
    //   정기 실행(launchd plist)은 --session=… --auto-upload 를 준다. 비정기만 빠져 있었다.
    //   "신선 데이터로 즉각 재발간" 이 이 잡의 존재 이유인데 발행을 안 하면 아무 의미가 없다.
    const launcher = resolveLauncher({ autoUpload: true });
    log(`[shock] 비정기 보고서 트리거 → ${launcher.path.split('/').pop()} (발행까지)`);
    (({ cmd, args }) => execFileAsync(cmd, args, { timeout: 45 * 60 * 1000, windowsHide: true, maxBuffer: 20 * 1024 * 1024 }))(launcher)
      .then(() => log('[shock] 비정기 보고서 완료'))
      .catch((e) => log(`[shock] 비정기 보고서 실패: ${String(e.message).slice(0, 60)}`));
  } catch (e) { log(`[shock] 점검 실패: ${String(e.message).slice(0, 60)}`); }
}
// 2026-06-17 (사용자 "전부 20분마다로 통일"): */10→*/20분.
// ── 뉴스 상시 폴링 (2026-08-20) ───────────────────────────────────────────────
//   실측: news_archive 1,364건 기준 발행→수집 지연 중앙값 125분 · p90 287분.
//   수집 시각이 보고서 세션(05:30·10:30·14:30·20:00·22:30)에 정확히 몰려 있었고
//   p90 이 세션 간격(≈4.8h)과 같았다 — 수집이 보고서 생성에만 붙어 있었기 때문이다.
//   사용자 질문("속보까지 제일 빨리 볼 방법")의 답은 소스 추가 이전에 주기 분리다.
//   폴러는 LLM 을 안 쓰므로(결정론적 적재만) 보고서와 GPU 를 다투지 않는다 → 5분 주기 안전.
//   보고서 실행 중에도 돌린다: GPU 미사용이라 skip 할 이유가 없고, 오히려 그때가 뉴스가 필요한 때다.
async function runNewsPoll() {
  try {
    const { stdout } = await execFileAsync('node', ['scripts/poll-news.mjs', '--quiet'],
      { timeout: 180000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    const line = stdout.trim().split('\n').filter(Boolean).at(-1) ?? '';
    const m = stdout.match(/신규 (\d+)건/);
    if (m && Number(m[1]) > 0) log(`[news-poll] ${line}`);
  } catch (e) { log(`[news-poll] 실패: ${String(e.message).slice(0, 100)}`); }
}
// ── 확정 번역 사전 채우기 (2026-08-20) ───────────────────────────────────────
//   웹 레인(4B)이 금융 용어를 틀린다는 게 실측으로 확인됐다. 가드가 거부하면 원문(영문)이
//   그대로 노출되는데, 종전에는 거기서 끝이라 같은 문자열이 영원히 영문으로 남았다
//   (홈에서 "Pharma / Biotech", "Industrial conglomerates, machinery…" 가 그 상태였다).
//   거부는 translation_backlog 에 쌓이고, 여기서 27B 가 채워 translation_memory 로 승격시킨다.
//   보고서 실행 중엔 건너뛴다 — 27B 는 보고서가 우선이다. 실패분은 다음 회차에 재시도된다.
async function runTranslationSeed() {
  try {
    if (await isReportPipelineRunning()) return;   // 보고서가 27B 를 쓰는 중 — 양보
    const { stdout } = await execFileAsync('node',
      ['scripts/seed-translation-memory.mjs', '--locales=ko', '--limit=12'],
      { timeout: 20 * 60 * 1000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    const m = stdout.match(/등록 (\d+) · 건너뜀 (\d+) · 실패 (\d+)/);
    if (m && Number(m[1]) > 0) log(`[translate-seed] 확정 ${m[1]}건 (건너뜀 ${m[2]} · 실패 ${m[3]})`);
  } catch (e) { log(`[translate-seed] 실패: ${String(e.message).slice(0, 100)}`); }
}
cron.schedule('25 * * * *', runTranslationSeed, { timezone: TZ });
log('번역 사전 채우기 등록: 매시 25분 (거부 대기열 → 27B → 사전, 보고서 중엔 양보)');

cron.schedule('*/5 * * * *', runNewsPoll, { timezone: TZ });
log('뉴스 상시 폴러 등록: */5분 (LLM 미사용 — 보고서와 GPU 무경합)');

cron.schedule('*/20 * * * *', runShockCheck, { timezone: TZ });
log('시장 쇼크 모니터 등록: */20분 (속보 키워드 + VIX 인트라데이 + KOSPI/원화 → 임계시 비정기 발간, 2h 쿨다운)');

// 2026-06-18: 누락 보고서 자동 캐치업 — 예약 세션(Task Scheduler)이 hang/강제종료(267014)로 미발행되면
//   최신 보고서가 stale 해짐(과거: 야간 evening/midnight 실패 시 무알림·무복구 → 사람이 아침에 발견하던 사각지대).
//   20분마다 최신 ko 보고서 mtime 점검 → STALE_H 초과면 run-report.bat 으로 backfill. shock 와 동일하게
//   2h 쿨다운 + lock guard 로 과발간/중복 방지. (헤드리스 — 세션 없어도 자동 복구.)
let lastCatchupTrigger = 0;
const CATCHUP_STALE_MS = 5 * 60 * 60 * 1000;   // 5h+ = 정규 세션(최대 5.5h 간격) 1회 누락으로 간주
async function runCatchupCheck() {
  try {
    let newest = 0, newestSession = null;
    try {
      for (const f of readdirSync('reports')) {
        const mm = f.match(/^report-\d{4}-\d{2}-\d{2}-(\w+)-ko\.json$/);
        if (!mm) continue;
        const m = statSync(`reports/${f}`).mtimeMs;
        if (m > newest) { newest = m; newestSession = mm[1]; }
      }
    } catch { /* reports dir 접근 실패 */ }
    const ageMs = newest ? Date.now() - newest : Infinity;
    if (ageMs < CATCHUP_STALE_MS) return;
    // 2026-07-02: session-aware 가드 — 최신 리포트의 세션이 *현재 세션*이면 이미 발간된 것(누락 아님) → skip.
    //   미드나잇(23~06시)은 아침(06:40)까지 7h 단일블록이라 자연히 5h+ 경과하나, 그건 미발간이 아니라 정상 경과.
    //   이 가드 없이는 매 새벽 05시경 catchup 이 미드나잇을 '누락'으로 오판해 중복 재발간(2026-07-02 사건).
    const kstH = new Date(Date.now() + 9 * 3600000).getUTCHours();
    const curSession = kstH < 6 ? 'midnight' : kstH < 11 ? 'morning' : kstH < 15 ? 'noon' : kstH < 20 ? 'afternoon' : kstH < 23 ? 'evening' : 'midnight';
    if (newestSession === curSession) { log(`[catchup] 현재 세션(${curSession}) 이미 발간됨 — 정상 경과 ${(ageMs / 3600000).toFixed(1)}h, skip(중복 방지)`); return; }
    if (Date.now() - lastCatchupTrigger < SHOCK_COOLDOWN_MS) { log('[catchup] 쿨다운 중 — skip'); return; }
    if (await isReportPipelineRunning()) { log('[catchup] 보고서 이미 실행 중 — skip'); return; }
    // 2026-08-26: 정기 실행 직전이면 비켜준다. 이 안전망들은 20분마다 돌아 항상 :20 에 뜨는데
    //   정기 트리거는 :30 이라, 락을 잡으면 정기 실행이 [SKIP] 된다(실측 3일간 3회).
    //   08-26 은 연쇄였다 — shock 이 midnight 를 굶기자 catchup 이 그 부재를 메우려다 morning 을 굶겼다.
    const defer = shouldDeferUnscheduled();
    if (defer.defer) { log(`[catchup] 비켜감 — ${defer.reason}`); return; }
    lastCatchupTrigger = Date.now();
    // 2026-08-31: 이쪽이 더 나빴다. 이 잡의 존재 이유가 "라이브의 공백을 메우는 것" 인데
    //   autoUpload 가 없어 발행을 안 했다 — 08-28~08-31 3일 정지 동안 catchup 이 돌았어도
    //   라이브는 그대로였다. 메우라고 만든 것이 메우지 않고 있었다.
    const launcher = resolveLauncher({ autoUpload: true });
    log(`[catchup] 🚨 최신 보고서 ${(ageMs / 3600000).toFixed(1)}h stale — 누락 backfill 트리거 → ${launcher.path.split('/').pop()} (발행까지)`);
    (({ cmd, args }) => execFileAsync(cmd, args, { timeout: 45 * 60 * 1000, windowsHide: true, maxBuffer: 20 * 1024 * 1024 }))(launcher)
      .then(() => log('[catchup] backfill 완료'))
      .catch((e) => log(`[catchup] backfill 실패: ${String(e.message).slice(0, 60)}`));
  } catch (e) { log(`[catchup] 점검 실패: ${String(e.message).slice(0, 60)}`); }
}
cron.schedule('*/20 * * * *', runCatchupCheck, { timezone: TZ });
log('누락 보고서 캐치업 모니터 등록: */20분 (최신 ko 보고서 5h+ stale 시 backfill, 2h 쿨다운+lock)');

// 2026-10-15: 자기 코드가 바뀌면 내려간다 → launchd KeepAlive 가 새 코드로 올린다. 잡 표는 뜰 때 한 번 읽혀서,
//   10/15 에 넣은 platform-daily 가 10/12 부터 떠 있던 러너에서 한 번도 안 돌았다(lib/runner-reload.test 머리말).
//   자식 프로세스(돌던 잡·backfill)가 있으면 기다린다 — 끝난 뒤 다음 점검에서 내려간다.
{
  const self = resolve(process.cwd(), 'scripts/cron-runner.mjs');
  const files = () => { try { return [self, ...localImports(readFileSync(self, 'utf8')).map((p) => resolve(process.cwd(), 'scripts', p))]; } catch { return [self]; } };
  const read = (p) => readFileSync(p, 'utf8');
  const boot = codeHash(files(), read);
  setInterval(async () => {
    const now = codeHash(files(), read);
    if (!now || now === boot) return;
    let children = 1;
    try { const { stdout } = await execFileAsync('pgrep', ['-P', String(process.pid)]); children = stdout.trim().split('\n').filter(Boolean).length; }
    catch (e) { children = e.code === 1 ? 0 : 1; }   // pgrep 은 하나도 없으면 1 로 끝난다. 다른 오류면 모른다 → 기다린다
    if (shouldReload({ boot, now, children })) { log('[reload] 러너 코드가 바뀌었다 — 내려간다(launchd 가 새 코드로 다시 올린다)'); process.exit(0); }
    log(`[reload] 러너 코드가 바뀌었지만 자식 ${children}개가 돌고 있다 — 다음 점검에서`);
  }, 5 * 60 * 1000).unref();
  log(`러너 코드 해시 ${boot?.slice(0, 8) ?? 'unknown'} — 5분마다 비교, 바뀌면 자식이 없을 때 재기동`);
}

// keep alive
process.stdin.resume();
