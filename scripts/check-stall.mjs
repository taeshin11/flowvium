#!/usr/bin/env node
/**
 * scripts/check-stall.mjs — 스톨 감지 모니터.
 *
 * 파이프라인이 "멈춤"(stall) 상태인지 주기적으로 감지. cron/verify 가 alive 여도
 * 결과가 갱신 안 되는 silent stall 을 잡는다. (CLAUDE.md 검증 사각지대 철학)
 *
 * 감지 항목:
 *   [1] 최신 보고서 age — 정규 cron 3회/일(≈8h). > STALE_H 시간이면 STALL.
 *   [2] 최신 cron verify-loop 결과 age (reports/verify/) — 보고서 후 자동 verify 미동작 감지.
 *   [3] hung report-gen 프로세스 — generate-report-local 가 HUNG_MIN 분 넘게 실행 = 멈춤 의심.
 *   [4] Karpathy 학습 추세 — 최근 3 보고서 환각 평균이 직전 3 대비 급증(stall/회귀) 시 경고.
 *
 * 사용: node scripts/check-stall.mjs            # 1회 점검 (exit 1 = STALL 있음)
 *       node scripts/check-stall.mjs --watch=300 # 300초 주기 반복 (Ctrl+C 종료)
 *
 * cron/모니터 등록 권장: 30분 주기. exit code 1 = 즉시 알림 대상.
 */
import Database from 'better-sqlite3';
import { readdirSync, statSync, readFileSync, writeFileSync } from 'fs';
import { execSync } from 'child_process';
import { ROOT as _PROJECT_ROOT } from './lib/project-root.mjs';
import { findProcesses } from './lib/platform-ops.mjs';
import { sessionBudgetMin, maxSessionBudgetMin, getPublishTarget } from './lib/report-sessions.mjs';
import { launcherWipesWorktree } from './lib/report-launcher.mjs';
import { checkResourcePressure } from './lib/resource-pressure.mjs';
import { thrashing, lanes, THRASH_MB_PER_SEC } from './lib/memory-health.mjs';
import { findReportProcesses } from './lib/report-running.mjs';
import { DEFAULT_COLD_TIMEOUT_MS as COLD_PROBE_MS, probeWithColdRetry } from './lib/llm-health.mjs';
import { resolveLlm , SAMPLING_DEFAULTS } from './lib/llm-config.mjs';
import { backupStatus } from './lib/backup-health.mjs';
import { findStaleJobs, listProcesses, loadJobPolicy } from './lib/stale-jobs.mjs';
import { dbHealth } from './lib/db-health.mjs';
import { analyzeCorrectors } from './lib/corrector-drift.mjs';
// 발행 예정 시각을 지난 뒤 업로드/전파에 실제로 걸리는 시간의 여유분. 예산(90분)이 아니라 '전파 지연' 몫이다.
const PUBLISH_GRACE_MIN = 10;
import { readLauncherModels } from './lib/report-launcher.mjs';

import { reportViaAgy } from './lib/report-backend.mjs';
const ROOT = _PROJECT_ROOT;
const STALE_H = 11;   // 보고서 최대 허용 age (8h cadence + grace)
const VERIFY_STALE_H = 13;
// 2026-08-20: 종전 상수 20 은 세션 예산(발동→발행)의 옛 사본이었다. 스케줄을 90분 앞당긴 뒤
//   갱신되지 않아, 실측 46분짜리 정상 런을 매번 HUNG 으로 오탐했다(진짜 경보를 가리는 소음).
//   상수를 다시 박지 않고 스케줄과 같은 소스에서 세션별로 유도한다.

function ageHours(iso) { return (Date.now() - new Date(iso).getTime()) / 3600000; }

/** 외부 curl 대신 런타임 내장 fetch. 2026-08-20: curl.exe 하드코딩이 맥에서 매번 'command not found' 였고,
 *  호출부의 catch 가 그걸 삼켜 라이브 probe 가 통째로 skip 되고 있었다(무증상). */
async function fetchText(url, timeoutMs = 10000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  return await r.text();
}

/**
 * 모델 ID 가 실제로 통하는지 '결과'로 확인한다 — 식별자 목록 대조가 아니다.
 * MLX 의 /v1/models 는 서빙 별칭이 아니라 HF 캐시 전체를 나열해(같은 맥의 OCR 팀 모델까지 섞인다)
 * 목록 대조로는 정상 동작 중에도 MISMATCH 가 상시 발화했다.
 * { ok } | { down } (서버 무응답 — down 은 별도 probe 소관) | { error } (서버는 살아있는데 그 ID 를 거부)
 */
async function probeCompletion(url, model, timeoutMs = 20000) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...SAMPLING_DEFAULTS, model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, temperature: 0 }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) { return { down: true, error: String(e.message).slice(0, 80) }; }
  if (res.ok) return { ok: true };
  return { error: `HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 120)}` };
}

// 2026-08-20: 외부 curl 을 내장 fetch 로 바꾸고 모델 검사를 결과 기반(실제 추론 1회)으로 돌리면서 async 가 됐다.
async function checkOnce() {
  const issues = [];
  const info = [];
  const db = new Database(`${ROOT}/data/flowvium.db`, { readonly: true });

  // [1] 최신 보고서 age
  const latest = db.prepare('SELECT generated_at, session FROM reports ORDER BY generated_at DESC LIMIT 1').get();
  if (!latest) { issues.push('보고서 0건 (DB 비어있음)'); }
  else {
    const h = ageHours(latest.generated_at);
    const line = `최신 보고서 ${latest.session} ${latest.generated_at.slice(0, 16)} (${h.toFixed(1)}h 전)`;
    if (h > STALE_H) issues.push(`STALL: ${line} > ${STALE_H}h — cron 멈춤 의심`);
    else info.push(line);
  }

  // [7] 라이브 반영 정합 (2026-07-03 신설): "생성됐지만 발간 차단/업로드 실패" 사각지대 봉쇄 —
  //   07-02 afternoon/evening 이 latin_garble *오탐*으로 pre-publish gate 에 차단됐는데, [1]은 로컬 생성
  //   기준이라 침묵하고 catchup 도 파일 기준이라 미동작, 사이트는 noon 리포트가 밤까지 유지된 사건.
  //   로컬 최신 generated_at 이 라이브 generatedAt 보다 75분+ 새로우면(정시발간 대기 여유 포함) 경보.
  try {
    if (latest) {
      // 2026-08-20: curl.exe 고정이라 맥에선 매번 'command not found' → 라이브 probe 가 통째로 skip 됐다.
      //   외부 바이너리 의존을 없애고 런타임 내장 fetch 를 쓴다(플랫폼 무관).
      const raw = await fetchText('https://flowvium.net/api/investment-strategy?locale=ko', 10000);
      const live = JSON.parse(raw.replace(/^﻿/, ''));
      const liveAt = live?.generatedAt ? new Date(live.generatedAt).getTime() : 0;
      const lagMin = (new Date(latest.generated_at).getTime() - liveAt) / 60000;
      if (!liveAt) issues.push('라이브 미반영: 라이브 리포트 generatedAt 없음 (응답 이상)');
      // 2026-08-20: 종전 임계 75분은 '정시발간 대기 여유'를 상수로 박은 값이었고, 리드타임을 20→90분으로
      //   옮긴 뒤 틀린 값이 됐다. 실제로 정상 대기 중인 런(target 12:00 까지 2556s wait)을 '발간 차단'으로
      //   오탐했다. 여유를 다시 추정하지 않고, 그 세션의 발행 예정 시각을 직접 본다.
      //   발행 시각 전이면 라이브가 아직 옛 보고서인 게 정상이다 — 지나서도 안 올라갔을 때만 결함이다.
      //   getPublishTarget 은 {target, waitMs} 를 준다. target 은 KST 로 9시간 시프트된 프레임이라
      //   Date.now() 와 직접 빼면 안 된다 — 같은 프레임 안에서 계산된 waitMs 를 실제 epoch 에 더한다.
      const genMs = new Date(latest.generated_at).getTime();
      const { waitMs } = getPublishTarget(latest.session, genMs);
      const overdueMin = (Date.now() - (genMs + waitMs)) / 60000;
      if (overdueMin < 0) info.push(`라이브 반영 대기 중 — ${latest.session} 발행 예정까지 ${Math.round(-overdueMin)}분 (정상)`);
      else if (lagMin > 0 && overdueMin > PUBLISH_GRACE_MIN) issues.push(`라이브 미반영: ${latest.session} 발행 예정 시각을 ${Math.round(overdueMin)}분 초과했는데 라이브가 ${Math.round(lagMin)}분 뒤처짐 — 발간 차단(pre-publish gate)/업로드 실패 의심 → logs/report.log "발간 차단" 확인`);
      else if (!Number.isFinite(overdueMin)) issues.push(`라이브 probe 계산 불능: overdue=${overdueMin} (session=${latest.session}) — 판정 못 했으므로 통과로 처리하지 않는다`);
      else info.push(`라이브 반영 정합 ✓ (lag ${Math.round(Math.max(0, lagMin))}분, 발행 ${Math.round(overdueMin)}분 경과)`);
    }
  } catch (e) { info.push(`라이브 반영 probe skip: ${String(e?.message).slice(0, 40)}`); }

  // [4] Karpathy 추세 — 최근 3 vs 직전 3 환각 평균
  // 2026-06-17: harness_* (harness 가 잡은 교정 — 학습용 적재, 사각지대#5) 는 회귀추세에서 제외.
  //   추세는 *verify-escaped*(harness 도 못 잡은) 환각만 측정해야 — harness 가 잡는 건 파이프라인이 처리 중.
  const recent = db.prepare(`
    SELECT (SELECT COUNT(*) FROM hallucination_history WHERE report_id=reports.id AND defect_type NOT LIKE 'harness_%' AND defect_type NOT LIKE '%_sanitized') h
    FROM reports ORDER BY generated_at DESC LIMIT 6
  `).all().map(r => r.h);
  if (recent.length >= 6) {
    // 2026-06-17 (사용자 "alert 언제 고쳐"): 평균 → 중앙값(outlier-robust). 단일 보고서가 환각 15건으로
    //   튀면(예: midnight 52w/ma_halluc 14건) 3개 평균이 5.7 로 왜곡돼 '회귀'를 3사이클 오발. '회귀'는
    //   지속적 악화여야 함 — 중앙값은 2개+ 보고서가 상승해야 움직이므로 단일 outlier 를 무시. (0,15,2)→2,
    //   (6,1,0)→1 ⇒ 무경보. 진짜 회귀(여러 건 상승)는 여전히 포착.
    const med3 = (a) => [...a].sort((x, y) => x - y)[1];
    const cur = med3(recent.slice(0, 3));
    const prev = med3(recent.slice(3, 6));
    const curMean = ((recent[0] + recent[1] + recent[2]) / 3).toFixed(1);
    const line = `Karpathy 환각 최근3 중앙값 ${cur} vs 직전3 ${prev} (평균 ${curMean})`;
    if (cur > prev + 3) issues.push(`회귀 의심: ${line} (중앙값 +${cur - prev})`);
    else info.push(line);
  }
  db.close();

  // [6] model-id-match — 코드 요청 모델명 == vLLM served-model-name 실측 (2026-07-01, spinai6/spinai2 규율 차용).
  //   base+LoRA/커스텀 served-name 에서 코드 model명이 served 목록에 없으면 vLLM '관대수용'으로 우연히 동작하나
  //   strict validation/멀티모델 시 전 요청 404 = 시한폭탄. 매 사이클 실측. 조회실패=SKIP(vLLM down 은 [1]/헬스 별 probe).
  try {
    const envTxt = readFileSync(`${ROOT}/.env.local`, 'utf8');
    const codeModels = new Set();
    const vm = envTxt.match(/^\s*VLLM_MODEL\s*=\s*(.+)\s*$/m);
    if (vm) codeModels.add(vm[1].trim().replace(/^["']|["']$/g, ''));
    // 2026-08-20: run-report.bat 고정 파싱이라 맥에선 죽은 윈도우 유물의 옛 모델(qwen3:8b, C:\\Flowvium 경로)을
    //   읽어 기대집합을 오염시켰다 → MODEL-ID MISMATCH 상시 오경보. 이 플랫폼의 런처만 본다.
    for (const m of readLauncherModels()) codeModels.add(m);
    // 2026-07-01: curl 절대경로 필수 — pm2 spawn 환경은 대화형 셸과 PATH 가 달라 'curl' bare 는 못찾아
    //   catch→조용히 SKIP(프로덕션 no-op = "모니터가 본다≠fix" 함정). SystemRoot 는 항상 env 에 존재.
    // 2026-08-20: 종전에는 /v1/models 목록에 코드의 모델 ID 가 있는지 비교했다. MLX 서버에서 그 엔드포인트는
    //   '서빙 중인 별칭'이 아니라 HuggingFace 캐시 디렉토리 전체를 나열한다 — 같은 맥에 OCR 팀이 받아둔
    //   baidu/Unlimited-OCR 까지 목록에 섞여 나온다. 그래서 정상 동작 중에도 MISMATCH 가 상시 발화했다.
    //   식별자 비교로는 '이 ID 로 실제 추론이 되는가'를 알 수 없다. 결과로 판정한다.
    // 2026-08-31: `r.down` 을 info 로 강등하고 "down 은 별도 probe" 에 미루던 줄이 여기 있었다.
    //   **그 별도 probe 는 이 파일에 없다.** 미룬 곳이 비어 있으면 아무도 안 본다는 뜻이다.
    //   실제 결과: 08-28 10:44 Metal OOM 으로 생성 스레드가 죽은 뒤 이 프로브는 매 20분 타임아웃
    //   (= r.down) 났고, 3일 내내 info 로만 쌓였다. 유일하게 발화한 [1] 은 "최신 보고서 75.3h 전 —
    //   cron 멈춤 의심" 이라 **원인을 cron 으로 잘못 가리켰다.** LLM 이 죽었다고 말한 검사가 하나도 없었다.
    //   이제 issues 로 올린다. 조치 경로도 생겼다(llm-health-check.mjs --repair).
    // 2026-08-31(같은 날 재수정): 위 승격만 넣었더니 이번엔 반대쪽 오경보가 생긴다.
    //   :8000 은 `--prompt-concurrency 1` 이다. 보고서가 도는 동안 이 프로브는 큐 뒤에 서고
    //   20s 안에 절대 못 끝난다 — 무조건 r.down 이다. 보고서는 한 런 ~1시간이고 하루 5회이므로
    //   그대로 두면 매일 십수 번 "LLM DEAD" 를 찍는다. 죽지도 않은 서버를 죽었다고 하는 감시는
    //   3일간 침묵한 감시와 같은 종류의 실패다(사람이 곧 무시하게 된다).
    //   그래서 보고서가 도는 중이면 아예 쏘지 않는다 — 쏴봐야 결과가 정해져 있고, GPU 큐만 늘린다.
    //   판정은 report-running.findReportProcesses 를 그대로 쓴다(이 파일이 이미 [1] 에서 쓰는 것과 동일 근거).
    // 2026-09-23: 보고서가 agy 로 돌면 :8000 은 폴백이라 **내려가 있는 게 정상**이다.
    //   여기서 DEAD 를 찍으면 cron-runner self-heal 이 그걸 보고 28GB 를 다시 올린다 —
    //   오늘 27B 를 내렸는데 되살아난 사슬의 첫 고리가 이 판정이었다.
    //   판단은 report-backend.mjs 한 곳에서만 한다(모르면 null → 종전대로 본다).
    if (reportViaAgy() === true) {
      info.push('보고서 레인(:8000) 프로브 건너뜀 — 보고서는 agy 로 돈다. :8000 은 폴백이라 내려가 있는 게 정상이다');
      throw { __skip: true };
    }
    const genRunning = findReportProcesses();
    if (genRunning.length) {
      info.push(`model-id probe 건너뜀 — 보고서 생성 중(PID ${genRunning.map(p => p.pid).join(',')}). :8000 은 동시처리 1건이라 프로브가 큐에 밀려 반드시 20s 타임아웃 난다(혼잡 ≠ 사망)`);
      throw { __skip: true };
    }
    // 2026-08-31(오후 재수정): 20s 상한이 이 기계의 현실과 안 맞았다. 실측 — 같은 `max_tokens:1`
    //   "ping" 이 1.4s ~ 114.6s 를 오간다(보고서 종료 직후 114.6s → 1.09s → 1.09s).
    //   느려지는 *원인* 은 규명하지 못했다(llm-health.mjs 의 DEFAULT_COLD_TIMEOUT_MS 주석 참조 —
    //   유휴 시간 가설은 후속 측정이 반증했다: 유휴 10·20분에도 1.38s, 느린 구간에도 wired 29.5GB 유지).
    //   원인을 몰라도 판정은 할 수 있다: 느린 서버는 두 번째 질문에 1s 대로 답하고,
    //   죽은 서버는 몇 번을 물어도 안 답한다(08-28~08-31 3일간 그랬다). 그래서 한 번 더 묻는다.
    for (const m of codeModels) {
      const r = await probeCompletion('http://127.0.0.1:8000/v1/chat/completions', m, 20000);
      if (r.ok) { info.push(`model-id ✓ ${m} 로 실제 추론 성공`); continue; }
      if (!r.down) {
        issues.push(`MODEL-ID 거부: '${m}' 로 추론 요청이 실패 — ${r.error} → .env.local 의 VLLM_MODEL/LOCAL_LLM_MODEL 을 서버가 받는 값으로 맞추세요`);
        continue;
      }
      // 2026-09-07: 보고서가 끝나면 :8000 을 **일부러 내려놓는다**(28GB 를 하루 다섯 번만 쓴다).
      //   그런데 모니터가 그걸 죽은 것으로 보고 20분 만에 다시 올렸다 —
      //   실측: 16:00 내려놓음 → 16:20 재기동. 내려놓는 의미가 없었다.
      //   **launchd 에 잡이 올라 있지 않으면 사람이/스크립트가 의도적으로 내린 것**이다.
      //   그때는 결함이 아니다. 다음 보고서의 사전점검이 다시 올린다.
      try {
        const loaded = execSync('launchctl list 2>/dev/null | grep -c com.spinai.flowvium-llm$ || true',
          { encoding: 'utf8', shell: '/bin/bash' }).trim();
        if (loaded === '0') {
          info.push('보고서 레인(:8000) 내려가 있음 — 보고서 사이에는 일부러 내려놓는다(28GB). 다음 회차 사전점검이 올린다');
          continue;
        }
      } catch { /* 확인 못 하면 예전대로 본다 */ }

      // 무응답이다. 여기서 바로 DEAD 를 찍지 않고 한 번 더 길게 묻는다.
      const retry = await probeCompletion('http://127.0.0.1:8000/v1/chat/completions', m, COLD_PROBE_MS);
      if (retry.ok) {
        info.push(`model-id ✓ ${m} — 첫 20s 프로브는 실패했으나 ${COLD_PROBE_MS / 1000}s 재시도로 통과. 느린 것이지 죽은 것이 아니다(원인 미규명 — 같은 ping 이 1.4s~115s 를 오간다)`);
      } else {
        issues.push(`LLM DEAD: :8000 이 20s + ${COLD_PROBE_MS / 1000}s 재시도에도 토큰을 못 냈다 (${retry.error ?? r.error}) — /v1/models 는 200 이어도 생성 스레드는 죽어 있을 수 있다. 조치: node scripts/llm-health-check.mjs --repair`);
      }
    }
  } catch (e) {
    // 의도적 건너뜀은 결함이 아니다 — 위에서 이미 info 로 이유를 남겼다.
    if (!e?.__skip) {
      // 여기도 조용히 삼키면 위와 같은 함정이다. 왜 못 쟀는지는 남긴다.
      issues.push(`LLM 프로브 자체가 실패 — ${String(e?.message ?? e).slice(0, 100)} (모델 기대집합을 못 읽었거나 .env.local 접근 불가)`);
    }
  }

  // ── [6-b] 웹 레인(:8001) — 2026-09-02 신설 ────────────────────────────────────
  //   왜 필요한가(실측): 09-01 05:58 :8001 이 Metal OOM 으로 죽었다
  //   (mlx-web.log: RuntimeError: [METAL] Command buffer execution failed: Insufficient Memory).
  //   그 뒤 37시간 동안 유튜브 자동 게시가 6회 연속 실패했고(대본을 :8001 로 뽑는다)
  //   사이트 번역·챗도 함께 죽어 있었는데, 모니터는 20분마다 돌면서 **아무 말도 하지 않았다.**
  //   [6] 이 :8000 만 보기 때문이다. 레인을 하나 더 띄웠으면 감시도 하나 더 있어야 한다.
  //
  //   보고서 실행 중에도 건너뛰지 않는다 — :8001 은 보고서가 쓰지 않으므로 혼잡하지 않다.
  //   (동시처리도 2 로 :8000 의 1 보다 여유가 있다.)
  try {
    const { url: webUrl } = resolveLlm('web');
    const r = await probeWithColdRetry({ url: webUrl, timeoutMs: 15_000, coldTimeoutMs: COLD_PROBE_MS });
    if (r.ok) {
      info.push(`웹 레인 ✓ ${webUrl} 생성 확인${r.cold ? ' (콜드 재시도로 통과)' : ''}`);
    } else {
      issues.push(`WEB LLM DEAD: ${webUrl} 이 토큰을 못 냈다 [${r.stage}] ${r.detail} — 사이트 번역·챗과 유튜브 대본이 이 레인을 쓴다(09-01 여기가 죽어 37시간 무탐지). 조치: node scripts/llm-health-check.mjs --lane=web --repair`);
    }
  } catch (e) {
    issues.push(`웹 레인 프로브 자체가 실패 — ${String(e?.message ?? e).slice(0, 100)}`);
  }

  // [2] cron verify-loop 결과 age
  try {
    const vdir = `${ROOT}/reports/verify`;
    const files = readdirSync(vdir).filter(f => f.startsWith('verify-') && f.endsWith('.json'));
    if (files.length === 0) info.push('verify-loop 결과 0건');
    else {
      const newest = files.map(f => ({ f, t: statSync(`${vdir}/${f}`).mtimeMs })).sort((a, b) => b.t - a.t)[0];
      const h = (Date.now() - newest.t) / 3600000;
      if (h > VERIFY_STALE_H) issues.push(`STALL: cron verify-loop 최신 ${newest.f} (${h.toFixed(1)}h 전) > ${VERIFY_STALE_H}h`);
      else info.push(`verify-loop 최신 ${h.toFixed(1)}h 전`);
    }
  } catch { info.push('reports/verify/ 없음'); }

  // [3] hung report-gen 프로세스
  //   2026-08-20: Get-CimInstance 고정이라 맥에선 catch 로 조용히 skip — hung 탐지가 통째로 없었다.
  {
    // 2026-08-21: 종전 findProcesses('generate-report-local') 는 문자열 부분매칭이라
    //   명령줄에 이름이 스치기만 한 프로세스(셸·모니터 명령)까지 생성기로 셌다.
    //   실측: 내 백그라운드 대기 셸이 'report-gen 2번째(세션 불명)' 로 집계됐다.
    //   판정을 report-running.findReportProcesses 한 곳으로 모은다.
    const procs = findReportProcesses();
    for (const p of procs) {
      const min = p.ageSec / 60;
      // 프로세스가 스스로 밝힌 세션의 예산을 쓴다. 못 읽으면 가장 너그러운 예산(미탐 > 오탐).
      const sm = p.command.match(/--session=([a-z]+)/);
      // 프로세스는 제작이 끝나도 '정시 발간' 때문에 발행 시각까지 대기한다(logs/report.log
      //   "[정시 발간] target 12:00 KST 까지 2556s wait"). 그래서 제작 예산(발동→발행)만으로 재면
      //   정상 대기 구간이 통째로 HUNG 오탐이 된다 — 실측 83분/90분에서 곧 발화할 참이었다.
      //   기준은 '언제까지 살아 있어야 정상인가' = 발행 예정 시각 + 업로드 여유다.
      const startMs = Date.now() - p.ageSec * 1000;
      let deadlineMin;
      if (sm && sessionBudgetMin(sm[1])) {
        const { waitMs } = getPublishTarget(sm[1], startMs);
        deadlineMin = (waitMs / 60000) + PUBLISH_GRACE_MIN;   // 시작→발행 + 업로드 여유
      } else {
        deadlineMin = maxSessionBudgetMin() + PUBLISH_GRACE_MIN;
      }
      const label = sm ? `${sm[1]} 발행+여유 ${Math.round(deadlineMin)}분` : `상한 ${Math.round(deadlineMin)}분(세션 불명)`;
      if (min > deadlineMin) issues.push(`HUNG: report-gen PID ${p.pid} ${min.toFixed(0)}분 실행 중 (> ${label}) — 발행 시각을 넘겨도 안 끝남, 멈춤 의심`);
      else info.push(`report-gen PID ${p.pid} 실행 중 (${min.toFixed(0)}분 / ${label})`);
    }
    if (procs.length === 0) info.push('report-gen 실행 프로세스 없음');
  }

  // [5] git wipe-risk — 미커밋/미푸시 코드가 cron checkout origin/master 에 wipe 될 위험.
  //     (2026-06-03 데이터손실 사건: fix 후 커밋+푸시 안 하면 다음 cron 이 silent revert.)
  try {
    // 2026-06-17: timeout 추가 — git fetch 네트워크 stall 시 probe 무한 hang 차단.
    const sh = (c, timeout = 0) => { try { return execSync(c, { cwd: _PROJECT_ROOT, encoding: 'utf8', stdio: ['pipe','pipe','ignore'], ...(timeout ? { timeout } : {}) }).trim(); } catch { return ''; } };
    const WIPE = /^(scripts\/|src\/|public\/|messages\/|package\.json|data\/[^/]+\.json)/;
    const tracked = sh('git status --porcelain', 10000).split('\n').filter(Boolean)
      .filter(l => !l.startsWith('??') && WIPE.test(l.slice(3).replace(/^"|"$/g, '')));
    sh('git fetch --quiet origin master', 20000);
    const aheadTouch = sh('git diff --name-only origin/master..HEAD', 10000).split('\n').filter(Boolean).filter(p => WIPE.test(p));
    // 2026-08-20: 종전에는 "다음 cron 이 wipe" 를 무조건 단정했다. 그 checkout 은 윈도우용
    //   run-report.bat 에만 있고, 이 맥의 launchd 는 git 명령이 없는 run-report.sh 만 부른다.
    //   틀린 메커니즘은 사람을 엉뚱한 조치로 보내므로, 런처를 읽어서 실제 위험만 wipe 라 부른다.
    const wipes = launcherWipesWorktree();
    const how = wipes ? '다음 cron 이 이 변경을 되돌린다' : '이 플랫폼 런처는 되돌리지 않는다 — 유실 위험은 미백업뿐';
    const tag = wipes ? 'git wipe-risk' : 'git 미동기화';
    if (tracked.length) issues.push(`${tag} — 미커밋 tracked 변경 ${tracked.length}건 (${how}): ${tracked.map(l=>l.slice(3)).slice(0,5).join(', ')} → commit`);
    else if (aheadTouch.length) issues.push(`${tag} — 커밋했으나 미푸시 ${aheadTouch.length}파일 (${how}) → git push origin master`);
    else info.push('git 동기화 ✓ (origin/master 와 일치)');
  } catch { /* git 미가용 — skip */ }

  // [5-c] 푸시가 **될 수 있는 상태인가** (2026-09-20 신설).
  //   위 [5] 는 "밀리지 않은 것이 있는가" 를 본다. 그건 이미 일어난 일이다.
  //   2026-09-20 에 밀리지 않은 커밋 4개를 발견하고서야 원인을 알았다 — 키체인에 깃허브
  //   자격증명이 아예 없었고, 푸시가 VS Code 의 인증 소켓을 타고 나가고 있었다.
  //   그 소켓이 죽으면 조용히 못 민다. 증상을 기다리지 말고 자격증명을 직접 확인한다.
  try {
    const { parseCredential, credentialVerdict } = await import('./lib/git-credential-health.mjs');
    const { execFileSync } = await import('node:child_process');
    let out = '';
    try {
      out = execFileSync('git', ['credential-osxkeychain', 'get'],
        { input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch { /* 헬퍼 없음 = 자격증명 없음으로 본다 */ }
    const cred = parseCredential(out);
    let apiStatus = null, canPush;
    if (cred.hasPassword) {
      // 토큰 값은 헤더로만 쓴다 — 로그에도 변수에도 남기지 않는다.
      const pw = (out.match(/^password=(.*)$/m) || [])[1] ?? '';
      try {
        const r = await fetch('https://api.github.com/repos/taeshin11/flowvium', {
          headers: { Authorization: `Bearer ${pw}`, Accept: 'application/vnd.github+json', 'User-Agent': 'flowvium-stall' },
          signal: AbortSignal.timeout(15000),
        });
        apiStatus = r.status;
        if (r.ok) canPush = Boolean((await r.json())?.permissions?.push);
      } catch { apiStatus = null; }
    }
    const v = credentialVerdict({ ...cred, apiStatus, canPush });
    if (v.level === 'error') issues.push(v.line);
    else if (v.level === 'unknown') info.push(v.line);
    else info.push(v.line);
  } catch (e) { info.push(`깃 자격증명 점검 불가: ${String(e.message).slice(0, 50)}`); }

  // [7-a] 회차 간 추천 교체율 (2026-09-10 신설).
  //   하루 4~5회차가 각각 다른 포트폴리오를 낸다. 실측 7일 — 직전 회차와 평균 48% 겹치고,
  //   31쌍 중 9건은 25% 이하였다(사실상 전면 교체). 따라가는 사람에게는 따라갈 수 없는 신호다.
  //   갈아엎는 것 자체는 결함이 아니다(새 데이터로 판단이 바뀔 수 있다) — 그래서 고치지 않고 보이게만 한다.
  try {
    const { churnSummary, CHURN_FLOOR } = await import('./lib/portfolio-churn.mjs');
    const cdb2 = (await import('./lib/db.mjs')).openDb();
    const rows = cdb2.prepare(
      `SELECT id, full_json FROM reports WHERE datetime(generated_at) >= datetime('now','-3 days') ORDER BY generated_at`,
    ).all();
    const sessions = rows.map((r) => {
      try { return { id: r.id, tickers: (JSON.parse(r.full_json).portfolio ?? []).map((p) => p.ticker) }; }
      catch { return { id: r.id, tickers: [] }; }
    });
    const c = churnSummary(sessions);
    if (c.pairs >= 3 && c.avg != null) {
      // 2026-09-14: 경보에서 참고로 내렸다. "값을 하는가" 를 실측으로 물었고 답이 나왔다 —
      //   넣은 종목 vs 뺀 종목 5거래일 수익률이 94/185 회차(구간 45~57%)로 동전과 같다.
      //   재촉할 근거가 없다. 숫자는 계속 보여 준다 — 안 보이면 나중에 달라져도 모른다.
      //   (근거: scripts/analyze-churn-value.mjs · scripts/lib/portfolio-churn.mjs 머리말)
      const line = `회차 간 추천 유지율 ${(c.avg * 100).toFixed(0)}% (최근 ${c.pairs}쌍)`;
      if (c.wiped.length >= 2) {
        info.push(`${line} — ${c.wiped.length}건은 ${CHURN_FLOOR * 100}% 이하 교체`
          + `(${c.wiped.slice(-3).map((w) => w.id.slice(5)).join(', ')}). `
          + `갈아엎기의 값어치는 2026-09-14 에 측정했다 — 넣은 것 vs 뺀 것이 동전(94/185)이라 재촉하지 않는다`);
      } else info.push(`${line} ✓`);
    }
  } catch { /* 판단 불가 — skip */ }

  // [5-a] 같은 기기의 다른 세션이 무거운 걸 돌리고 있나 (2026-09-12).
  //   같은 맥미니(48GB)를 쓰는 세션이 오늘만 두 번 메모리 부족으로 강제 종료됐다.
  //   서로 언제 무거운지 모르면 계속 부딪힌다 — 공유 파일 한 줄로 주고받기로 합의했다.
  //   우리 회차 시작·종료는 run-report.sh 가 남기고, 여기서는 **상대 것**을 읽어 알린다.
  //   2026-09-12 추가: 해제 신호만 믿지 않는다. SIGKILL 은 trap 에 안 걸리고(메모리 부족으로
  //   macOS 가 끊을 때 쓰는 신호다), bash 는 foreground 명령이 끝나야 trap 을 돈다 — 둘 다
  //   실측으로 확인했다. 임자 PID 가 죽었으면 남은 키는 '죽은 키' 로 읽고 그렇게 말한다.
  try {
    const { currentLoad } = await import('./lib/peer-load.mjs');
    const { live, stale } = currentLoad({ exclude: ['report'] });
    const fmt = (e) => `${e.key}(${e.ageH != null ? e.ageH.toFixed(1) : '?'}h째${e.detail ? ` · ${e.detail}` : ''})`;
    if (live.length) info.push(`같은 기기 작업 중: ${live.map(fmt).join(' · ')} — 무거운 것을 새로 시작하기 전에 고려할 것`);
    if (stale.length) issues.push(`죽은 부하 키 ${stale.length}건 — ${stale.map(fmt).join(' · ')} · 임자 프로세스가 없다. `
      + `상대가 이걸 보고 기다리고 있을 수 있다 (해제: 그 키를 machine-load-now.json 에서 지운다)`);
    // 우리 키가 죽은 채 남아 있으면 그건 우리가 치울 일이다.
    const ours = currentLoad().stale.filter((e) => e.key === 'report');
    if (ours.length) issues.push(`우리 report 키가 죽은 채 남아 있다 (${ours[0].ageH?.toFixed(1)}h) — 옆 세션이 헛기다린다. 지울 것`);
  } catch { /* 없으면 그만 */ }

  // [5-b] 유튜브 토큰 만료 예고 (2026-09-12 신설).
  //   OAuth 앱이 '테스트' 상태면 갱신 토큰이 7일 뒤 폐기된다. 2026-09-11 19:23 을 마지막으로
  //   업로드가 invalid_grant 로 죽었고 **9시간 뒤에야** 알았다 — 그동안 렌더는 계속 돌았다.
  //   로그의 invalid_grant 는 이번이 5번째였다. 죽은 뒤 아는 것과 죽기 전 아는 것은 다르다.
  //   앱을 프로덕션으로 게시하면 만료가 사라진다 — 그때는 YOUTUBE_APP_PUBLISHED=1 로 끈다.
  //   2026-09-19: **이 경고가 한 번도 울리지 못한 채 오늘 아침 또 죽었다**(invalid_grant 8회).
  //   여기서 `issuedAt = expiry_date - 1시간` 으로 나이를 추정했는데 expiry_date 는 **액세스**
  //   토큰 만료라 매시간 갱신된다 — 나이가 영원히 0.0 일이었다. 검출기를 만들고 입력을 틀렸다.
  //   토큰 파일에 구글이 준 refresh_token_expires_in(갱신 토큰의 남은 초)이 들어 있다. 그걸 쓴다.
  //   블로거도 같은 처지다(같은 테스트 모드 앱) — 자동 발행이 같은 식으로 멈추므로 함께 본다.
  for (const [service, file, envKey] of [
    ['유튜브', 'secrets/youtube-token.json', 'YOUTUBE_APP_PUBLISHED'],
    ['블로거', 'secrets/blogger-token.json', 'BLOGGER_APP_PUBLISHED'],
  ]) {
    try {
      const { tokenVerdict, refreshExpiresAt } = await import('./lib/token-age.mjs');
      const { readFileSync: rf, statSync: st } = await import('node:fs');
      const path = `${_PROJECT_ROOT}/${file}`;
      const tk = JSON.parse(rf(path, 'utf8'));
      const v = tokenVerdict({
        service,
        hasRefreshToken: Boolean(tk.refresh_token),
        // 이 필드가 **없다는 것**이 프로덕션 신호다 — 구글은 테스트 모드 앱에만 준다.
        refreshTokenExpiresIn: tk.refresh_token_expires_in,
        // 파일이 마지막으로 쓰인 때 = 구글이 그 남은 초를 알려준 때.
        refreshExpiresAt: refreshExpiresAt({ writtenAt: st(path).mtimeMs, refreshTokenExpiresIn: tk.refresh_token_expires_in }),
        published: process.env[envKey] === '1',
      });
      if (v.level === 'expired' || v.level === 'warn' || v.level === 'unknown') issues.push(v.line);
      else info.push(v.line);
    } catch (e) { info.push(`${service} 토큰 판정 불가: ${String(e.message).slice(0, 50)}`); }
  }

  // [6-a] 쇼츠 조회수 추세 (2026-09-11 신설).
  //   shorts-health 는 재고 찍기만 한다. 경보는 여기서 올린다 —
  //   종전에는 그 스크립트가 하락 시 종료코드 1 로 끝냈는데, 크론이 그걸 '작업 실패' 로 읽어
  //   20분마다 재시도하며 실패 로그만 쌓였다(실패 4 · skip 8, 정작 경보는 한 번도 안 올라갔다).
  try {
    const { dailyTrend, verdict } = await import('./lib/shorts-health.mjs');
    const hdb = (await import('./lib/db.mjs')).openDb();
    const rows = hdb.prepare(`
      SELECT s.video_id, s.views, s.age_hours, date(p.published_at, '+9 hours') AS day
        FROM shorts_stats s JOIN shorts_published p ON p.video_id = s.video_id
       WHERE p.retracted_at IS NULL
         AND date(p.published_at,'+9 hours') >= date('now','+9 hours','-7 days')`).all();
    const v = verdict(dailyTrend(rows));
    if (v.state === 'down') issues.push(`쇼츠 조회수 — ${v.line}`);
    else if (v.state !== 'unknown') info.push(`쇼츠 조회수 ${v.state === 'up' ? '↑' : '·'} ${v.line}`);
  } catch (e) { info.push(`쇼츠 조회수 판정 불가: ${String(e.message).slice(0, 50)}`); }

  // [6-b] 전향 연구 결과가 읽히고 있는가 (2026-09-10 신설).
  //   eval-shadow-rules 는 주 1회 돌며 shadow 룰의 전향 성적을 낸다. 잘 돌고 있다 —
  //   실제로 trend_pullback 이 n=30 에서 +0.9%p(승격 기준 충족)였다가 n=73 에서 -0.28%p 로
  //   뒤집혔고, 그 덕에 성급한 승격을 막았다. 그런데 **결과가 아무 데도 안 간다**:
  //   콘솔에 찍는 "🎓 승격 후보" 는 크론 로그에 안 남고("완료 (28s)" 만 남는다),
  //   shadow-stats.json 은 아무도 읽지 않는다. 재는데 보지 않으면 재지 않는 것과 같다.
  try {
    const { readFileSync, statSync } = await import('node:fs');
    const f = `${_PROJECT_ROOT}/reports/shadow-stats.json`;
    const j = JSON.parse(readFileSync(f, 'utf8'));
    const ageD = (Date.now() - statSync(f).mtimeMs) / 86400000;
    if (ageD > 9) {
      issues.push(`전향 연구 결과가 ${ageD.toFixed(0)}일째 갱신 안 됨 — eval-shadow-rules 는 주 1회다`);
    } else {
      // 승격 기준은 평가기와 같은 함수(lib/shadow-eval isPromotable — t≥2 · 10일 지속 포함, 2026-09-27).
      //   예전 기준(초과 ≥0.5 또는 승률 ≥58)은 중복 발화·SPY 비교로 부푼 n 에서 우연을 후보로 올렸다.
      const { isPromotable } = await import('./lib/shadow-eval.mjs');
      const promo = (j.rules ?? []).filter(isPromotable);
      if (promo.length) {
        issues.push(`전향 연구 승격 후보 ${promo.length}건 — `
          + `${promo.map((r) => `${r.ruleId}(n=${r.evaluated}, 초과 ${r.avgExcess5}%p t ${r.t5}, 승률 ${r.winRate5}%, 10일 ${r.avgExcess10}%p)`).join(' · ')}`
          + ' → live 룰셋 이관은 사람이 판단한다');
      } else {
        const worst = [...(j.rules ?? [])].sort((a, b) => a.avgExcess5 - b.avgExcess5)[0];
        info.push(`전향 연구 ✓ 승격 후보 없음 (최저 ${worst?.ruleId} ${worst?.avgExcess5}%p n=${worst?.evaluated})`);
      }
    }
  } catch (e) { info.push(`전향 연구 결과 못 읽음: ${String(e.message).slice(0, 50)}`); }

  // [6-c] 매수 추천이 실제로 SPY 를 이기고 있나 (2026-09-12 신설).
  //   이 숫자를 내는 check-prospective-gaps.mjs 는 크론에 없다 — 손으로 부를 때만 돈다.
  //   그래서 벤치마크·분모 두 곳의 측정 결함으로 알파가 -2.17% 로 잘못 나오던 3개월간
  //   아무도 몰랐다(고친 뒤 실측 +0.83%). 파일을 하나 더 만들면 그 파일이 낡으므로
  //   감시가 DB 를 직접 읽는다.
  try {
    const { buyAlpha } = await import('./lib/buy-alpha.mjs');
    const a = buyAlpha({ days: 30 });
    if (a.window.n === 0) {
      info.push(`매수 성과 ${a.line}`);
    } else if (a.verdict === 'behind') {
      issues.push(`매수 추천이 SPY 에 뒤진다 — ${a.line} (승률이 동전과 구별될 만큼 낮다)`);
    } else if (a.window.alpha < 0) {
      // 평균은 마이너스인데 승률은 반반 이상일 수 있다 — 소수의 큰 손실이 끌어내린 모양.
      const t = a.tail?.share != null
        ? ` · 결손의 ${a.tail.share}%가 -10%p 밑 ${a.tail.n}건에서 나왔다`
        : '';
      info.push(`매수 성과 주의: ${a.line}${a.window.beat > a.window.lose ? ' · 이긴 건은 더 많다' : ''}${t}`);
    } else {
      info.push(`매수 성과 ✓ ${a.line}`);
    }
  } catch (e) { info.push(`매수 성과 판정 불가: ${String(e.message).slice(0, 50)}`); }

  // [7-c] 설정 드리프트 — 고쳤는데 프로세스가 옛것을 돌고 있는 상태 (2026-09-10 신설).
  //   cron-runner 는 09-08 부터 떠 있었고 09-09·09-10 에 추가한 작업 셋이 **한 번도 안 돌았다.**
  //   로그에 흔적이 없어 "등록 안 함" 과 구별되지 않았다. 빌드 드리프트와 같은 얼굴이다.
  //   자동 재기동은 하지 않는다 — 돌던 작업을 끊을 수 있어 사람이 시점을 고르는 편이 낫다.
  try {
    const { isStale, processStartedAt, fileMtime } = await import('./lib/config-drift.mjs');
    const WATCH = [
      { name: 'cron-runner', proc: 'cron-runner', file: 'scripts/cron-runner.mjs',
        how: 'launchctl kickstart -k gui/$(id -u)/com.spinai.flowvium-cron' },
    ];
    for (const w of WATCH) {
      const stale = isStale({ startedAt: processStartedAt(w.proc), configMtime: fileMtime(`${_PROJECT_ROOT}/${w.file}`) });
      if (stale === true) {
        issues.push(`설정 드리프트 — ${w.file} 이 ${w.name} 프로세스보다 새롭다. `
          + `추가한 작업이 돌지 않는다(로그에 흔적도 없다) → ${w.how}`);
      } else if (stale === false) info.push(`${w.name} 설정 최신 ✓`);
    }
  } catch (e) {
    // 조용히 삼키면 검사가 있는지 없는지도 모른다 — 실제로 resolve 미import 로 한 번 먹혔다.
    info.push(`설정 드리프트 검사 불가: ${String(e.message).slice(0, 60)}`);
  }

  // [7-b] 빌드 드리프트 — 고쳤는데 사용자에게 안 닿는 상태 (2026-09-10 신설).
  //   웹 레인은 launchd 가 `next start` 로 띄운다 — 프로덕션 빌드를 서빙하고,
  //   flowvium.net 이 이 서버로 터널되므로 그게 곧 사용자 화면이다.
  //   그런데 자동 빌드가 어디에도 없다. src/ 를 고쳐 커밋·푸시까지 해도 손으로 `next build` 를
  //   하지 않으면 라이브는 옛 코드 그대로다. "고쳤다" 와 "닿았다" 사이의 이 틈은 아무 소리도 안 낸다.
  //   빌드는 여기서 돌리지 않는다 — CPU·메모리를 크게 먹어 보고서·쇼츠 렌더와 경합한다.
  try {
    const { driftingFiles, buildStamp } = await import('./lib/build-drift.mjs');
    const drift = driftingFiles();
    if (!buildStamp()) issues.push('빌드 없음 — .next/BUILD_ID 가 없다. 웹 레인이 서빙할 빌드가 없다 → npm run build');
    else if (drift.length) {
      issues.push(`빌드 드리프트 ${drift.length}파일 — 고쳤지만 라이브는 옛 코드다(자동 빌드 없음): `
        + `${drift.slice(0, 4).join(', ')} → 한가할 때 npm run build 후 웹 레인 재기동`);
    } else info.push('빌드 최신 ✓ (src 변경 없음)');
  } catch { /* 판단 불가 — skip */ }

  // [8] 자원 압력 — 메모리·스왑·열 (2026-08-21 신설).
  //     종전 검사 7종에 자원 항목이 하나도 없었다. 이 기기는 27B(31.7GB)+4B(5.2GB)+embed 를
  //     상주시키고(vmmap 실측) llm-local.ts 에 hard freeze 전력이 기록돼 있는데, 고갈을 보는
  //     눈이 없었다. GPU 를 쓰지 않는 소스(vm_stat·sysctl·조절기 로그)만 읽는다 —
  //     감시가 부하를 만들면 그건 감시가 아니다. 임계값은 data/resource-thresholds.json.
  try {
    const { mem, thermal, issues: resIssues } = await checkResourcePressure();
    const memLine = `여유 ${mem.freePct}% · 스왑 ${mem.swapPct}%(${mem.swapUsedMB}/${mem.swapTotalMB}MB) · 압축 ${mem.compressedGB}GB`;
    const thLine = thermal ? ` · 조절기 가동률 ${thermal.dutyPct}%(정지 ${thermal.pauses}회/최근창)` : '';
    if (resIssues.length) for (const i of resIssues) issues.push(`자원 압력 — ${i}`);
    else info.push(`자원 여유 ✓ (${memLine}${thLine})`);
  } catch (e) {
    // 판독 실패를 '이상 없음' 으로 삼키지 않는다 — 오늘 하루 그 패턴에 여러 번 당했다.
    issues.push(`자원 압력 판독 실패: ${String(e?.message).slice(0, 60)} — 감시 사각지대`);
  }

  // [9] 인수인계 백업 신선도 (2026-08-21 신설).
  //     HANDOFF.md 의 복구 절차 전제가 Google Drive 일일 백업인데, 실측 최신 백업이 23일 전이었다
  //     (Windows 기기 해체일에 멈춤 · 맥에 대체 스케줄 없음 · FLOWVIUM_BACKUP_DIR 미설정).
  //     백업은 '있다고 믿는 것' 이 가장 위험하다.
  try {
    const b = await backupStatus();
    // 원격을 '못 읽은' 것(권한 미부여)은 로컬 백업이 신선하고 복원 가능하면 결함이 아니다.
    // 20분마다 🚨 를 띄우면서 본문에 '정상' 이라고 쓰는 건 늑대소년이다 — 진짜 결함이 묻힌다.
    // 유실 위험의 실체는 '복원할 게 있느냐' 이고, 그건 로컬이 답한다. 원격은 이중화일 뿐.
    const localSafe = b.restorable && b.localAgeDays !== null && b.localAgeDays <= b.maxAgeDays;
    const remoteOnly = b.remoteUnknown && b.issues.every((i) => /원격 백업 상태 확인 불가/.test(i));
    if (b.issues.length && !(remoteOnly && localSafe)) {
      for (const i of b.issues) issues.push(`백업 — ${i}`);
    } else if (remoteOnly && localSafe) {
      info.push(`백업 ✓ 로컬 ${b.localNewest} ${b.localAgeDays}일 전 (복원가능 reports ${b.reportRows}행 · ${b.scheduledBy}) · 원격 미확인 — Drive 권한 미부여, 이중화만 결여`);
    } else {
      info.push(`백업 ✓ (원격 ${b.newest} ${b.ageDays}일 전 · 로컬 ${b.localNewest} ${b.localAgeDays}일 전, 복원가능 reports ${b.reportRows}행 · ${b.scheduledBy})`);
    }
  } catch (e) {
    issues.push(`백업 상태 판독 실패: ${String(e?.message).slice(0, 60)} — 감시 사각지대`);
  }

  // [10] 좀비 잡 (2026-08-22 신설).
  //      예약 백업 잡이 00:57 에 `✅ 완료` 를 찍고 5시간 더 살아 있었다 — 스레드풀 4칸과
  //      Drive 데몬을 붙든 채로, 같은 기기에서 보고서가 도는 동안. 위 검사 9종 중
  //      프로세스를 보는 건 [3] 뿐인데 그건 report-gen 전용이라 아무도 못 봤다.
  //      '주기 잡인데 주기보다 오래 산다' 는 원인과 무관하게 같은 신호다.
  try {
    const stale = findStaleJobs(listProcesses(), loadJobPolicy());
    if (stale.length) {
      for (const j of stale) {
        issues.push(`좀비 잡 — ${j.script} PID ${j.pid} 가 ${j.minutes}분째 (상한 ${j.limit}분). `
          + `할 일을 끝내고도 안 죽는 경우가 있다(취소 불가능한 fs 연산이 libuv 스레드풀을 점유). `
          + `확인: sample ${j.pid} 3 | grep uv__fs_work · 조치: kill -9 ${j.pid}`);
      }
    } else {
      info.push('좀비 잡 없음 ✓');
    }
  } catch (e) {
    issues.push(`좀비 잡 검사 실패: ${String(e?.message).slice(0, 60)} — 감시 사각지대`);
  }

  // [11] 라이브 DB 무결성 (2026-08-22 신설).
  //      내가 `git reset --hard` 로 추적 중이던 data/flowvium.db 를 커밋본으로 되돌려
  //      reports 205→48 · buy_candidates 4382→0 이 됐는데 검사 10종 중 아무도 못 봤다.
  //      여기 73행에서 DB 를 *열긴* 하지만 최신 보고서 한 줄만 읽는다.
  //      백업의 복원가능성([9])은 보면서 정작 라이브 DB 자체는 감시 밖이었다.
  //      판정 근거는 백업과의 대조다 — 백업은 git 이 못 건드리는 독립 사본이고
  //      라이브에서 떠간 것이라 정상이면 언제나 live ≥ backup 이다. 임계값을 손으로 안 정한다.
  try {
    const h = await dbHealth(ROOT);
    if (h.quickCheck !== 'ok') {
      issues.push(`DB 무결성 — quick_check=${h.quickCheck}. 파일이 손상됐거나 못 읽는다`);
    } else if (h.regressions.length) {
      const top = h.regressions.slice(0, 3).map((r) => `${r.table} ${r.live}<${r.backup}(-${r.lost})`).join(' · ');
      issues.push(`DB 회귀 — 라이브가 백업보다 적다: ${top}. `
        + `git reset/checkout 이 DB 를 되돌렸거나 데이터가 소실됐다. `
        + `복구: cp ${h.backupPath} data/flowvium.db (웹 재기동 필요)`);
    } else if (h.note) {
      info.push(`DB ✓ quick_check ok · ${h.note}`);
    } else {
      info.push(`DB ✓ quick_check ok (${h.ms}ms) · 백업 대비 회귀 없음 `
        + `(라이브 ${(h.liveBytes / 1048576).toFixed(0)}MB · 백업 ${(h.backupBytes / 1048576).toFixed(0)}MB)`);
    }
  } catch (e) {
    issues.push(`DB 무결성 검사 실패: ${String(e?.message).slice(0, 60)} — 감시 사각지대`);
  }

  // [13] 상시 쇼츠 풀 (2026-10-28 신설, Mac mini2·사장님 위임 "36시간치" → 12/05 120시간치).
  //     뉴스 렌더가 막혔을 때 나가는 날짜·가격 없는 설명 쇼츠(scripts/video/make-evergreen-short.mjs).
  //     하루 10편 기준 36시간 = 15편. 모자라면 밤 채우기(evergreen-fill)가 못 채운 것 — 대본이 바닥났거나 그림이 막혔다.
  try {
    const { evergreenDir, listSpares, evergreenTarget } = await import('./lib/shorts-spare.mjs');
    const n = listSpares(evergreenDir()).filter((x) => !x.dir.endsWith('.part')).length;
    // 12/05 사장님 예비 목표 120h — 하루 공개 편수 × 5일(evergreen-fill --fill-hours 120 과 같은 식).
    let perDay = null;
    try { perDay = (await import('./lib/db.mjs')).openDb().prepare("SELECT COUNT(*) / 7.0 AS r FROM shorts_published WHERE datetime(published_at) >= datetime('now','-7 days')").get().r; } catch { /* 모르면 15 */ }
    const need = Number(process.env.EVERGREEN_POOL_MIN || evergreenTarget(perDay));
    if (n < need) issues.push(`상시 쇼츠 풀 ${n}/${need}편 — 뉴스 렌더가 막히면 ${n}회차만 메운다 (logs/evergreen-fill.log · 대본 data/evergreen-shorts.json)`);
    else info.push(`상시 쇼츠 풀 ✓ ${n}편`);
  } catch (e) {
    issues.push(`상시 쇼츠 풀 판독 실패: ${String(e?.message).slice(0, 60)}`);
  }

  // [14] 로그아웃 공개 화면 기준 마지막 실제 공개 (2026-11-13 사장님 지시 — 48시간 넘으면 비상).
  //     우리 DB(shorts_published)는 '올렸다'이지 '보인다'가 아니다. 채널 RSS 는 로그인 없이 공개 영상만 싣는다.
  //     못 읽으면 ok 가 아니라 이슈 — 확인 못 한 것을 괜찮다고 두지 않는다.
  try {
    const { feedUrl, parseFeed, lastPublic, EMERGENCY_HOURS } = await import('./lib/public-upload.mjs');
    const res = await fetch(feedUrl(process.env.YOUTUBE_CHANNEL_ID ?? ''), { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    const last = res.ok ? lastPublic(parseFeed(await res.text())) : null;
    if (!last) issues.push(`공개 화면 확인 실패 — 채널 RSS HTTP ${res.status}, 공개 영상을 못 읽음`);
    else {
      const age = ageHours(last.published);
      if (age > EMERGENCY_HOURS) issues.push(`🚨 마지막 실제 공개 ${age.toFixed(0)}시간 전(${last.published}) — ${EMERGENCY_HOURS}시간 넘음, 시청자에게 새 영상이 안 보인다`);
      else info.push(`공개 화면 ✓ 마지막 공개 ${age.toFixed(1)}시간 전 (${last.videoId})`);
    }
  } catch (e) {
    issues.push(`공개 화면 확인 실패: ${String(e?.message).slice(0, 60)}`);
  }

  // [12] 교정기 드리프트 (2026-08-22 신설).
  //      이 세션에서 근본원인 7건 중 5건이 같은 형태였다 —
  //      **증상을 고치는 코드가 이미 있었고 그게 원인을 몇 달간 가렸다.**
  //      통화 교정기 주석에는 2026-05-24 날짜가 박혀 있었다(석 달). 교정기가 있으면
  //      증상이 화면에 안 보이니 아무도 생산자를 고치지 않는다. 나는 손으로 찾았다.
  //      신호: **거의 매 보고서마다 발동하는 교정기는 교정 대상이 아니라 버그다.**
  //      임계값은 실측 간극에서 잡았다(92% 넷 = 전부 실제 버그 / 15% 이하 = 정상 산발).
  try {
    const days = 7;
    // 위 `db`(:75)는 :136 에서 이미 닫혔다 — [11] 처럼 자체 연결을 열고 반드시 닫는다.
    const cdb = new Database(`${ROOT}/data/flowvium.db`, { readonly: true });
    let drift = [];
    let totalReports = 0;
    try {
      totalReports = cdb.prepare(
        `SELECT COUNT(*) n FROM reports WHERE datetime(created_at) >= datetime('now','-' || ? || ' days')`,
      ).get(days)?.n ?? 0;
      const rows = cdb.prepare(
        `SELECT defect_type, report_id, llm_value FROM hallucination_history
         WHERE datetime(detected_at) >= datetime('now','-' || ? || ' days')`,
      ).all(days);
      // 최신 2개에서도 발동해야 표면화한다 — 고친 뒤에도 7일 창이 빌 때까지 울면 곧 무시된다.
      //   실측 근거: 통화 하드코딩을 고치자 바로 다음 보고서에서 교정 6→0 이 됐다.
      // 분모와 같은 보고서 집합을 넘긴다 — 따로 세면 경계에서 어긋난다(실측 "31/30보고서").
      const windowReportIds = cdb.prepare(
        `SELECT id FROM reports WHERE datetime(created_at) >= datetime('now','-' || ? || ' days')`,
      ).all(days).map((r) => r.id);
      const recentReportIds = cdb.prepare(
        'SELECT id FROM reports ORDER BY created_at DESC LIMIT 2',
      ).all().map((r) => r.id);
      drift = analyzeCorrectors(rows, { totalReports, reportIds: windowReportIds, recentReportIds }).filter((r) => r.flagged);
    } finally {
      cdb.close();
    }
    if (drift.length) {
      for (const d of drift.slice(0, 3)) {
        issues.push(`교정기 상시발동 — ${d.defectType} ${d.reportsHit}/${d.totalReports}보고서 `
          + `(검출 ${d.detections}, 고유입력 ${(d.diversity * 100).toFixed(0)}%). ${d.hint}. `
          + `교정은 드물어야 한다 — 매번이면 앞단이 틀린 것이다`);
      }
    } else {
      info.push(`교정기 ✓ 상시발동 없음 (최근 ${days}일 보고서 ${totalReports}개 기준)`);
    }
  } catch (e) {
    issues.push(`교정기 드리프트 검사 실패: ${String(e?.message).slice(0, 60)} — 감시 사각지대`);
  }

  // ── 보고서 누락 감시 (2026-09-05 신설) ────────────────────────────────────────
  //   09-04 evening(20:00)이 사전점검 실패로 아예 안 나갔는데 **아무도 몰랐다**.
  //   사람이 다음 날 "보고서 잘 올라가고 있나" 라고 물어서 찾았다.
  //   영상 쪽에는 감시를 붙였는데 보고서에는 없었다 — 정작 이쪽이 본체다.
  //   판정: 예정 시각 + 여유(150분)가 지났는데 그 세션 기록이 없으면 누락이다.
  //   150분: 생성이 50~90분 걸리고 재시도(최대 10분)와 정시 발간 대기를 감안한 값이다.
  try {
    const { openDb: odb } = await import('./lib/db.mjs');
    const PLAN = { morning: [5, 30], noon: [10, 30], afternoon: [14, 30], evening: [20, 0], midnight: [22, 30] };
    const GRACE = Number(process.env.REPORT_GRACE_MIN || 150);
    const now = new Date(Date.now() + 9 * 3600000);            // KST
    const today = now.toISOString().slice(0, 10);
    const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
    const db2 = odb();
    const rows2 = db2.prepare(
      `SELECT session, generated_at FROM reports WHERE datetime(generated_at) >= datetime('now','-2 days')`).all();
    const seen = new Set(rows2.map((r) => {
      const k = new Date(new Date(r.generated_at).getTime() + 9 * 3600000).toISOString().slice(0, 10);
      return `${k}:${r.session}`;
    }));
    const missing = [];
    for (const [ses, [h, m]] of Object.entries(PLAN)) {
      const due = h * 60 + m + GRACE;
      if (nowMin < due) continue;                              // 아직 시간이 안 됐다
      if (!seen.has(`${today}:${ses}`)) missing.push(`${ses}(${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')})`);
    }
    if (missing.length) {
      issues.push(`보고서 누락 ${missing.length}건 — ${missing.join(', ')} 가 예정 시각 +${GRACE}분이 지나도 없다. `
        + `조치: tail -20 logs/report-<세션>.log (사전점검 rc=2 로 중단됐을 수 있다)`);
    } else {
      info.push('보고서 ✓ 오늘 예정 세션 누락 없음');
    }
  } catch (e) {
    issues.push(`보고서 누락 감시 실패: ${String(e?.message).slice(0, 60)} — 감시 사각지대`);
  }

  // ── 쇼츠 발행 실패 감시 (2026-09-04 신설) ──────────────────────────────────────
  //   09:00 정기 발행이 렌더 오류로 죽었는데(받은 파일이 PDF 였다) **한 시간 넘게 아무도 몰랐다.**
  //   사람이 로그를 뒤져서 알았다. 시작만 하고 끝나지 않은 회차를 감시가 잡아야 한다.
  //   판정: 최근 시작 기록이 있는데 그 뒤 '끝 ·' 도 '건너뜀' 도 없으면 실패다.
  try {
    const { readFileSync: rf, existsSync: ex } = await import('fs');
    const { homedir } = await import('os');
    const vlog = `${homedir()}/flowvium_runtime/video.log`;
    if (!ex(vlog)) {
      info.push('쇼츠 발행 로그 없음 — 아직 안 돌았거나 경로가 바뀌었다');
    } else {
      const lines = rf(vlog, 'utf8').split('\n').slice(-400);
      const starts = [];
      for (const l of lines) {
        const m = l.match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) \[publish\] (렌더 시작|시작 가능|건너뜀|끝 ·)/);
        if (m) starts.push({ at: m[1], kind: m[2] });
      }
      // 마지막 '렌더 시작' 뒤에 마무리(끝·건너뜀)가 있었는가
      const lastStart = [...starts].reverse().find((x) => x.kind === '렌더 시작');
      if (lastStart) {
        const after = starts.filter((x) => x.at > lastStart.at && (x.kind === '끝 ·' || x.kind === '건너뜀'));
        const ageMin = (Date.now() - new Date(lastStart.at.replace(' ', 'T') + '+09:00').getTime()) / 60000;
        // 2026-09-09: 이 경보가 **632분째 계속 울렸다.** 어제 21:45 회차가 실패한 뒤
        //   다음 회차가 아직 안 왔을 뿐인데, 마지막 '렌더 시작' 이 영원히 미마감으로 남는다.
        //   이대로 두면 다음 진짜 결함이 이 경보에 묻힌다.
        //   **끝난 일은 한 번만 알린다** — 오래된 것은 정보로 남기고 경보에서 뺀다.
        //   (6시간이면 다음 회차가 최소 두 번은 지났다. 그때까지 못 봤으면 경보가 문제가 아니다.)
        const STALE_MIN = 6 * 60;
        if (!after.length && ageMin > 30 && ageMin <= STALE_MIN) {
          issues.push(`쇼츠 발행 실패 의심 — ${lastStart.at} 렌더 시작 뒤 ${Math.round(ageMin)}분째 마무리 기록이 없다. `
            + `조치: tail -30 ~/flowvium_runtime/video.log`);
        } else if (!after.length && ageMin > STALE_MIN) {
          info.push(`쇼츠 — 마지막 렌더(${lastStart.at})가 마무리 없이 끝났다(${Math.round(ageMin / 60)}시간 전). `
            + '지난 일이라 경보에서 뺀다 — 그 뒤 회차가 정상이면 문제없다');
        } else if (after.length) {
          info.push(`쇼츠 발행 ✓ 마지막 회차 ${lastStart.at} → ${after[after.length - 1].kind.trim()}`);
        }
      }
    }
    // 2026-09-04: 위 검사는 **렌더**가 죽은 것만 잡는다. 오늘은 렌더가 성공하고
    //   **업로드만** 죽었다(invalid_grant) — 네 회차가 그렇게 조용히 날아갔고,
    //   사람이 저녁에 물어봐서 알았다. 업로드 오류를 따로 본다.
    try {
      const { readFileSync: rf2, existsSync: ex2 } = await import('fs');
      const { homedir: hd2 } = await import('os');
      const vlog2 = `${hd2()}/flowvium_runtime/video.log`;
      if (ex2(vlog2)) {
        const tail = rf2(vlog2, 'utf8').split('\n').slice(-300).join('\n');
        const authErr = /invalid_grant|Token has been expired or revoked|업로드 실패/i.test(tail);
        if (authErr) {
          const kind = /invalid_grant|expired or revoked/i.test(tail) ? '유튜브 인증 만료(invalid_grant)' : '업로드 실패';
          issues.push(`${kind} — 렌더는 되는데 업로드가 죽고 있다. 발행이 멈춘 상태다. `
            + `조치: node scripts/youtube-auth.mjs 로 재인증. `
            + `근본: OAuth 앱이 '테스트' 상태면 갱신 토큰이 7일마다 폐기된다 — 프로덕션으로 올려야 한다`);
        }
      }
    } catch { /* 이 검사가 실패해도 위 검사는 남는다 */ }
  } catch (e) {
    issues.push(`쇼츠 발행 감시 실패: ${String(e?.message).slice(0, 60)} — 감시 사각지대`);
  }

  // ── 메모리 스래싱 (2026-09-06 신설) ────────────────────────────────────────
  //   영상 레인에 27B 를 한 번 요청한 것이 28GB 모델을 한 벌 더 적재시켰고,
  //   그때부터 45초에 2,175MB 를 디스크에서 다시 읽었다(정상 4MB).
  //   보고서 두 편과 쇼츠 네 회차가 거기서 죽었는데, **탐지가 없어 세 시간을 헤맸다.**
  //   증상(느린 보고서·건너뛴 슬롯·죽은 LLM)만 보면 원인이 안 보인다 — 이 수치가 묶어 준다.
  try {
    const t = await thrashing({ sampleMs: 10_000 });
    const lane = lanes().map((l) => `:${l.port} ${l.rssGb.toFixed(1)}GB`).join(' · ');
    if (t.thrashing) {
      // **알리는 데 그치지 않고 고친다.** 오늘 이 상태가 세 시간 넘게 이어졌고
      //   그동안 보고서 두 편과 쇼츠 네 회차를 잃었다. 사람이 볼 때까지 기다릴 일이 아니다.
      //   다만 한 시간에 한 번만 — 재기동이 원인이 아닌데 반복하면 그게 더 나쁘다.
      let healed = '';
      const HEAL = `${ROOT}/logs/thrash-heal.json`;
      let last = 0;
      try { last = JSON.parse(readFileSync(HEAL, 'utf8')).at ?? 0; } catch { /* 처음 */ }
      if (Date.now() - last > 60 * 60_000) {
        try {
          // 오염되는 쪽은 늘 **웹/영상 레인**이다 — 다른 모델을 요청받는 곳이 거기다.
          //   보고서 레인은 건드리지 않는다. 거기를 끊으면 진행 중인 보고서가 죽는다.
          execSync(`launchctl kickstart -k gui/$(id -u)/com.spinai.flowvium-llm-web`,
            { stdio: 'ignore', timeout: 60_000 });
          writeFileSync(HEAL, JSON.stringify({ at: Date.now(), mbPerSec: t.mbPerSec }));
          healed = ' → 웹 레인을 재기동했다(1시간에 한 번).';
        } catch (e) { healed = ` → 재기동 실패: ${String(e?.message).slice(0, 40)}`; }
      } else {
        healed = ' → 1시간 안에 이미 재기동했다. 반복되면 사람이 봐야 한다.';
      }
      issues.push(`메모리 스래싱 ${t.mbPerSec.toFixed(0)}MB/s (기준 ${THRASH_MB_PER_SEC}) — `
        + `모델이 메모리에 못 머물고 디스크에서 계속 다시 읽힌다. ${lane}.`
        + healed);
    } else {
      info.push(`디스크 재읽기 ${t.mbPerSec.toFixed(2)}MB/s · ${lane}`);
    }
  } catch (e) {
    info.push(`메모리 점검 건너뜀: ${String(e?.message).slice(0, 50)}`);
  }

  // ── [8] 쇼츠 발행 정체 (2026-09-19 신설) ──────────────────────────────────────
  //   왜: 유튜브 리프레시 토큰이 취소돼 10:15·11:10 두 회차가 업로드에서 죽었다.
  //   렌더도 눈검증도 통과했고 로그엔 `❌ invalid_grant` 한 줄뿐이었다. **아무도 안 알려줬다** —
  //   사용자가 "왜 영상을 안 올리니" 하고 물어서야 알았고 반나절을 날렸다.
  //   launchd 는 exit code 를 남기지만 보는 사람이 없다. 그래서 여기서 본다.
  try {
    const { recentFailures, missedSlots } = await import('./lib/publish-health.mjs');
    const { readFileSync: rf, existsSync: ex } = await import('fs');
    const { homedir } = await import('os');
    const { join: j } = await import('path');

    // 편성 시각은 plist 가 단일 출처다 — 여기에 또 적으면 어긋난다.
    const plist = j(homedir(), 'Library/LaunchAgents/com.spinai.flowvium-video.plist');
    let slots = [];
    if (ex(plist)) {
      const x = rf(plist, 'utf8');
      const block = /<key>StartCalendarInterval<\/key>([\s\S]*?)<\/array>/.exec(x)?.[1] ?? '';
      for (const d of block.matchAll(/<dict>([\s\S]*?)<\/dict>/g)) {
        const h = Number(/<key>Hour<\/key>\s*<integer>(\d+)/.exec(d[1])?.[1]);
        const m = Number(/<key>Minute<\/key>\s*<integer>(\d+)/.exec(d[1])?.[1] ?? 0);
        if (Number.isInteger(h)) slots.push({ h, m: Number.isInteger(m) ? m : 0 });
      }
    }

    const logPath = j(homedir(), 'flowvium_runtime/video.log');
    let tail = '';
    if (ex(logPath)) { const b = rf(logPath, 'utf8'); tail = b.slice(-200000); }
    const f = recentFailures(tail, { hours: 6 });
    if (f.auth) {
      issues.push(`쇼츠 업로드 인증 실패 ${f.auth}건(최근 6h) — 재시도로 안 낫는다. `
        + `\`node scripts/youtube-auth.mjs\` 로 다시 동의받을 것 (${f.lastLine ?? ''})`);
    } else if (f.upload) {
      issues.push(`쇼츠 업로드 실패 ${f.upload}건(최근 6h) — logs 확인 (${f.lastLine ?? ''})`);
    }

    if (slots.length) {
      // 위쪽 db 는 이 시점에 이미 닫혀 있다(실측) — 공용 싱글턴을 쓴다.
      //   ⚠ openDb() 가 연 것은 닫지 않는다(never-close-shared-db).
      const { openDb: odb2 } = await import('./lib/db.mjs');
      const row = odb2().prepare(
        `SELECT published_at FROM shorts_published WHERE retracted_at IS NULL ORDER BY published_at DESC LIMIT 1`,
      ).get();
      const ms = missedSlots({ slots, lastPublishedAt: row?.published_at ? new Date(row.published_at) : null });
      // 한 회차는 지나갈 수 있다(소재 없음·예산 소진). 두 회차부터 사람을 부른다.
      if (ms.missed >= 2) {
        issues.push(`쇼츠 ${ms.missed}회차 연속 미발행(오늘 예정 ${ms.expected}회차) — `
          + `마지막 발행 ${ms.lastAgeMin == null ? '기록 없음' : `${Math.round(ms.lastAgeMin / 60)}시간 전`}`);
      } else {
        info.push(`쇼츠 발행 정상 (오늘 예정 ${ms.expected}회차 중 놓친 것 ${ms.missed})`);
      }
    }
  } catch (e) { info.push(`쇼츠 발행 점검 건너뜀: ${String(e?.message).slice(0, 60)}`); }

  return { issues, info };
}

async function report() {
  const ts = new Date().toISOString().slice(0, 19);
  const { issues, info } = await checkOnce();
  console.log(`\n[stall-check ${ts}]`);
  for (const i of info) console.log('  ✅', i);
  for (const i of issues) console.log('  🚨', i);
  console.log(issues.length === 0 ? '  → 종합: OK (stall 없음)' : `  → 종합: ${issues.length} STALL/회귀 감지`);
  return issues.length;
}

const watchArg = process.argv.find(a => a.startsWith('--watch='));
if (watchArg) {
  const sec = Math.max(60, parseInt(watchArg.split('=')[1], 10) || 300);
  console.log(`스톨 모니터 시작 — ${sec}초 주기 (Ctrl+C 종료)`);
  await report();
  setInterval(report, sec * 1000);
} else {
  process.exit((await report()) > 0 ? 1 : 0);
}
