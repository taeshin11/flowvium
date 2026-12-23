#!/usr/bin/env bash
# run-report.sh — 보고서 파이프라인 래퍼 (macOS).
#
# 원본 run-report.bat 은 Windows 전용이라 맥에서 쓸 수 없다(C:\ 경로, schtasks, WMI, PowerShell).
# 동작은 보존한다: 동시실행 락 → LLM 헬스 대기 → 사전점검(치명 시 중단) → 부가 적재 → 본 생성.
# 원본이 하던 git fetch+checkout 은 옮기지 않았다(아래 주석 참조).
#
# 사용: run-report.sh --session=morning [그 밖의 인자는 generate-report-local.mjs 로 전달]
# 설정(전부 환경변수, 경로를 코드에 박지 않는다):
#   APP_DIR      기본: 이 스크립트의 상위 디렉터리
#   NODE_BIN     기본: PATH 의 node
#   LLM_HEALTH   기본: http://127.0.0.1:8000/v1/models  (포트 기동 확인용. 정상 판정은 llm-health-check.mjs 가 한다)
#   SKIP_LLM_PROBE = 1 이면 생성 프로브 생략 (긴급용. 켜면 2026-08-31 3일 정지 사건 경로가 열린다)
#   LLM_WAIT_S   기본: 900   (LLM 기동 대기 상한. 27.5GB 모델 적재가 느려서 원본 720s 보다 길게)
#   SKIP_PREFLIGHT / SKIP_INGEST  = 1 이면 해당 단계 생략
set -uo pipefail

# ── 실행 중 자기 파일이 바뀌어도 죽지 않게 (2026-09-13) ────────────────────────
#   bash 는 스크립트를 통째로 읽지 않는다. **바이트 오프셋을 들고 이어서 읽는다.**
#   그래서 도는 중에 이 파일이 편집되면 다음 읽기가 줄 중간에 떨어져 문법 오류로 죽는다.
#   실제로 2026-09-12 22:30 자정 회차가 그렇게 끊겼다 —
#     run-report.sh: line 153: syntax error near unexpected token `('
#   생성 시작 직후였고, 회차 하나를 통째로 잃었다. 원인은 편집 시점이지 코드가 아니다.
#
#   "도는 중엔 편집하지 말자" 는 약속으로 막을 일이 아니다. 구조로 막는다 —
#   시작하자마자 자기 사본을 만들어 그 사본으로 갈아탄다. 원본이 어떻게 바뀌든 상관없다.
#   **APP_DIR 을 먼저 정해서 사본에 넘긴다.** 사본은 /var/folders 에 있어서 자기 위치로
#   저장소를 못 찾는다. 2026-09-13 에 이걸 빠뜨려 회차 다섯 번이 통째로 죽었다 —
#     Error: Cannot find module '/var/folders/.../scripts/llm-health-check.mjs'
#   사본으로 갈아타는 것과 "내가 어느 저장소 소속인가" 는 별개다. 후자는 원본이 알고 있다.
if [ -z "${REPORT_SELF_COPY:-}" ]; then
  _orig_here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  _orig_app="${APP_DIR:-$(dirname "$_orig_here")}"
  _self_copy="$(mktemp -t run-report)" || _self_copy=""
  if [ -n "$_self_copy" ] && cp "${BASH_SOURCE[0]}" "$_self_copy" 2>/dev/null; then
    chmod +x "$_self_copy" 2>/dev/null || true
    # 사본은 회차가 끝나면 지운다. exec 로 갈아타므로 여기서 지울 수 없어 사본이 스스로 지운다.
    APP_DIR="$_orig_app" REPORT_SELF_COPY="$_self_copy" exec bash "$_self_copy" "$@"
  fi
  # 사본을 못 만들면 원본으로 계속 간다 — 회차를 거르는 것보다는 낫다.
  echo "[WARN] 자기 사본 생성 실패 — 원본으로 진행(실행 중 편집에 취약)" >&2
fi
#   사본 삭제는 아래 cleanup() 이 한다 — 여기서 trap 을 걸면 그쪽 trap 이 덮어써 사본이 남는다.

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="${APP_DIR:-$(dirname "$HERE")}"
# APP_DIR 이 진짜 저장소인지 확인한다. 틀린 채로 진행하면 "모듈 없음" 이 15분 뒤에야 나온다.
if [ ! -f "$APP_DIR/scripts/llm-health-check.mjs" ]; then
  echo "[FATAL] APP_DIR 이 저장소가 아니다: $APP_DIR (scripts/llm-health-check.mjs 없음)" >&2
  exit 4
fi
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
LLM_HEALTH="${LLM_HEALTH:-http://127.0.0.1:8000/v1/models}"
LLM_WAIT_S="${LLM_WAIT_S:-900}"
LOG_DIR="${LOG_DIR:-$APP_DIR/logs}"
# 2026-09-16: 로그 파일을 바꿀 수 있게 한다. selfcopy 테스트가 **진짜 이 스크립트를** 돌리는데
#   그 출력이 운영 report.log 에 섞여 `[ERROR] LLM 포트 무응답 … 중단` 이 남는다.
#   오늘 그걸 진짜 보고서 실패로 읽고 한참 헤맸다 — 가짜 실패가 진짜를 가린다.
LOG_FILE="${LOG_FILE:-$LOG_DIR/report.log}"
LOCK_DIR="${LOCK_DIR:-$LOG_DIR/report-pipeline.lock}"

mkdir -p "$LOG_DIR"
log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" | tee -a "$LOG_FILE"; }

if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  log "[FATAL] node 를 찾을 수 없다 (NODE_BIN 으로 지정하라)"; exit 3
fi

# ── 0. 동시실행 락 (mkdir 은 원자적) ────────────────────────────────────────────
# 원본과 같은 규칙: 5분 미만이면 정상 실행 중으로 보고 건너뛴다. 그보다 오래됐고 실제 생성
# 프로세스가 없으면 죽은 락으로 보고 뺏는다.
# 2026-08-22: pgrep -f "generate-report-local" 을 쓰다가 is-report-running.mjs 로 바꿨다.
#   pgrep -f 는 명령줄 부분매칭이라 그 문자열이 스치기만 한 프로세스(셸 명령, grep, 에디터)에도
#   걸리고, 그러면 예약 발간이 조용히 [SKIP] 된다. 판정은 report-running.mjs 의 argv 구조 규칙
#   하나로 모은다 — 여기와 모듈이 어긋나면 그 결함이 그대로 재발한다.
# 락 파일 유무와 무관하게, 살아 있는 생성 프로세스가 있으면 무조건 건너뛴다.
# (락은 이 래퍼를 거친 실행만 남긴다. 수동으로 generate-report-local.mjs 를 직접 돌리는 경우가
#  실제로 있어서 — 이관 검증 중 그렇게 돌렸다 — 락만 믿으면 동시 2건이 떠서 LLM 큐가 엉킨다.
#  prompt-concurrency=1 환경에서 동시 2건은 서로를 굶겨 양쪽 다 실패한다.)
if "$NODE_BIN" "$APP_DIR/scripts/is-report-running.mjs" >/dev/null 2>&1; then
  log "[SKIP] 생성 프로세스가 이미 실행 중 — 이번 세션 건너뜀"; exit 0
fi

if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  age_s=$(( $(date +%s) - $(stat -f %B "$LOCK_DIR" 2>/dev/null || echo 0) ))
  if [ "$age_s" -lt 300 ]; then
    log "[SKIP] 다른 보고서 파이프라인 실행 중(락 ${age_s}s) — 이번 세션 건너뜀"; exit 0
  fi
  if "$NODE_BIN" "$APP_DIR/scripts/is-report-running.mjs" >/dev/null 2>&1; then
    log "[SKIP] 생성 프로세스 살아 있음 — 이번 세션 건너뜀"; exit 0
  fi
  log "[WARN] 죽은 락(${age_s}s) 회수"
  rmdir "$LOCK_DIR" 2>/dev/null; mkdir "$LOCK_DIR" 2>/dev/null || { log "[FATAL] 락 획득 실패"; exit 3; }
fi
# 2026-09-12: 알림 해제를 여기로 옮긴다. 종전엔 정상 종료 경로(4-c)에만 있어서
#   회차가 죽거나 OOM 으로 끊기면 — 하필 옆 세션이 강제 종료되던 바로 그 상황이다 —
#   `report` 키가 영원히 남고 상대가 2시간을 기다렸다. 어떻게 끝나든 지워야 한다.
#   PEER_NOTIFIED 가 설정된 뒤에만 해제한다(알리기 전에 죽으면 지울 것도 없다).
cleanup() {
  rmdir "$LOCK_DIR" 2>/dev/null || true
  # 2026-09-16: 모델 내려놓기가 **정상 종료 경로에만** 있었다. 바로 위 알림 해제와 똑같은 결함인데
  #   그때 이쪽은 안 옮겼다. 실측 — 11:50 회차가 `[FATAL] 치명 데이터 소스 실패(rc=2)` 로
  #   177행에서 exit 2 하자 내려놓기(236행)를 건너뛰었고, **28GB 가 1시간 40분 동안 그대로**
  #   남았다(스왑 3.2GB/4GB). 생성이 죽은 회차일수록 다음 회차까지 시간이 남는데,
  #   하필 그때 28GB 를 쥔 채로 있는다.
  #   LLM 점검 실패(141·156행)도 같다 — 그건 모델이 이상하다는 뜻이라 더더욱 내려야 한다.
  #   '이미 다른 회차가 돈다' 는 SKIP 경로들(78~90행)은 이 trap 이 걸리기 **전에** 끝나므로
  #   남의 보고서 모델을 내리지 않는다.
  # 2026-09-23: agy 로 돌아 :8000 을 아예 안 띄운 회차는 내려놓을 것도 없다.
  #   그대로 두면 이미 내려간 잡에 unload 를 걸어 매 회차 [WARN] 이 찍힌다 —
  #   멀쩡한데 우는 경보는 곧 무시당하고, 진짜 실패를 묻는다.
  if [ "${REPORT_LLM_KEEP:-0}" != "1" ] && [ "${LLM_SKIPPED:-0}" = "0" ]; then
    if launchctl unload "$HOME/Library/LaunchAgents/com.spinai.flowvium-llm.plist" 2>/dev/null; then
      log "[INFO] 보고서 모델(:8000) 내려놓음 — 다음 회차 사전점검이 다시 올린다"
    else
      log "[WARN] 보고서 모델 내려놓기 실패 — 떠 있는 채로 둔다"
    fi
  fi
  [ -n "${REPORT_SELF_COPY:-}" ] && rm -f "$REPORT_SELF_COPY" 2>/dev/null
  if [ -n "${PEER_NOTIFIED:-}" ]; then
    "$NODE_BIN" "$APP_DIR/scripts/notify-peer.mjs" --event report-end >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM

cd "$APP_DIR"

# 2026-12-23: 이 래퍼가 띄우는 node 전부 — 주소마다 연결을 3초 기다린다(기본 250ms 라 회선이 잠깐 느리면 'fetch failed').
#   값은 lib/net-connect.mjs 와 같다(net-connect.test [1b]).
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--network-family-autoselection-attempt-timeout=3000"

# 원본 .bat 의 `git fetch origin master + checkout scripts/ src/ ...` 는 옮기지 않았다.
# 이 맥의 작업본에는 맥 이관 수정(undici 디스패처, 세션 단일소스, RAG 경로)이 들어 있는데
# origin/master 로 덮으면 그 수정이 전부 사라져 파이프라인이 다시 깨진다. 자동 배포를 원하면
# 맥 수정이 원격에 병합된 뒤에 별도 단계로 되살릴 것. 지금 조용히 켜면 회귀가 난다.

# ── 0-b. 같은 기기의 다른 세션에 알린다 (2026-09-12) ──────────────────────────
#   이 회차가 28GB 모델을 30~60분 붙잡는다. 같은 맥미니를 쓰는 세션이 오늘만 두 번
#   메모리 부족으로 강제 종료됐고(여유 3GB 아래면 macOS 가 끊는다), 그 원인일 가능성이 크다.
#   서로 언제 무거운지 모르면 계속 부딪힌다. 파일 한 줄로 남긴다 — 상대가 그것만 보면 된다.
#   "예상 30~60분" 은 손으로 적은 값이었고 틀렸다 — 실측은 다섯 회차 모두 90분 안팎이다.
#   상대가 그 숫자를 믿고 자기 작업을 잡았다가 4분 차이로 부딪힐 뻔했다. 기록에서 뽑는다.
SESSION_NAME="$(printf '%s\n' "$@" | sed -n 's/^--session=//p' | head -1)"
ETA="$("$NODE_BIN" -e "import('$APP_DIR/scripts/lib/report-eta.mjs').then(m=>console.log(m.etaLine(process.argv[1])))" "${SESSION_NAME:-unknown}" 2>/dev/null || echo '소요시간 기록 없음')"
#   --pid 로 임자를 남긴다. trap 은 SIGKILL 에 안 걸리고 bash 는 foreground 명령이 끝나야
#   trap 을 돈다(실측). 해제 신호를 못 보내고 죽어도, 읽는 쪽이 PID 로 죽은 키를 알아본다.
"$NODE_BIN" "$APP_DIR/scripts/notify-peer.mjs" --event report-start --pid $$ \
  --detail "$* · $([ "${REPORT_VIA_AGY:-0}" = "1" ] && echo "agy(원격)" || echo "27B 28GB") · $ETA" >/dev/null 2>&1 || true
PEER_NOTIFIED=1

# ── 1. LLM 헬스 대기 ───────────────────────────────────────────────────────────
# 2026-09-23 (사장님 "Qwen 27b 내리고 agy 쓰자"): agy 로 도는 회차는 :8000 이 필요 없다.
#   그런데 이 관문은 포트가 죽어 있으면 **plist 를 다시 올려서** 28GB 를 적재한다.
#   그대로 두면 27B 를 내려도 회차마다 되살아난다 — 내린 적이 없는 것과 같다.
#   그래서 agy 가 실제로 준비됐는지 먼저 본다. 준비됐으면 :8000 관문을 통째로 건너뛴다.
#   준비 안 됐으면 **종전 경로로 떨어진다** — 보고서를 통째로 잃는 것보다 27B 를 깨우는 게 낫다.
LLM_SKIPPED=0
# 2026-09-24: REPORT_VIA_AGY 가 **환경에 없으면 plist 를 보고 정한다.**
#   그 값은 정규 5회차의 launchd plist 에만 있다. 누락 보고서 캐치업(cron-runner)은 이 스크립트를
#   그 값 없이 불러서 옛 경로(27B)로 갔고, 오늘 06:00·08:20 에 28GB 를 올렸다.
#   같은 질문("보고서를 무엇이 쓰나")을 호출자마다 따로 답하게 두면 반드시 갈라진다.
#   report-backend.mjs 한 곳에서 답한다. 모르면(null) 종전대로 0 으로 둔다.
if [ -z "${REPORT_VIA_AGY:-}" ]; then
  _via=$("$NODE_BIN" -e "import('$APP_DIR/scripts/lib/report-backend.mjs').then(m=>{const v=m.reportViaAgy();process.stdout.write(v===true?'1':'0')}).catch(()=>process.stdout.write('0'))" 2>/dev/null)
  if [ "$_via" = "1" ]; then
    REPORT_VIA_AGY=1; export REPORT_VIA_AGY
    log "[INFO] REPORT_VIA_AGY 미지정 — plist 기준 agy 로 판정(캐치업·수동 실행도 정규 회차와 같은 길로)"
  fi
fi
# 2026-09-23: 테스트용 탈출구. run-report-selfcopy.test.mjs 는 **진짜 이 스크립트를 돌린다**
#   (사본으로 갈아타도 APP_DIR 을 제대로 찾는지 보려면 그래야 한다). 그런데 1-a 관문이
#   포트 무응답을 보고 llm-health-check --repair 를 부르고, 그게 `launchctl load -w` 라
#   **disable 플래그까지 지우고 28GB 를 올렸다.** 푸시할 때마다(pre-push 훅) 그랬다.
#   그 테스트는 이미 REPORT_LLM_KEEP 으로 '내려놓기' 는 막아 뒀는데 '올리기' 는 못 막고 있었다.
#   SKIP_PREFLIGHT·SKIP_INGEST 와 같은 결의 탈출구를 하나 더 둔다. 테스트가 운영을 건드리면 안 된다.
if [ "${SKIP_LLM_GATE:-0}" = "1" ]; then
  LLM_SKIPPED=1
  log "[INFO] LLM 관문 건너뜀 (SKIP_LLM_GATE=1 — 테스트용)"
elif [ "${REPORT_VIA_AGY:-0}" = "1" ]; then
  if "$NODE_BIN" -e "import('$APP_DIR/scripts/lib/agy.mjs').then(m=>process.exit(m.agyReady()?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
    LLM_SKIPPED=1
    log "[INFO] agy 준비됨 — 로컬 27B(:8000) 기동/프로브 건너뜀"
  else
    # 2026-09-23: 27B 는 `launchctl disable` 로 막아 뒀다(사장님 "27B 안올리고 agy claude opus 로").
    #   그 상태에서 옛 경로로 가면 bootstrap 이 거부되고, 그래도 900초를 기다린 뒤에야 죽는다 —
    #   회차 하나를 15분 태우고 잃는 셈이다. 막혀 있으면 **기다리지 않고 바로 말한다.**
    if ! launchctl print-disabled "gui/$(id -u)" 2>/dev/null | grep -q '"com.spinai.flowvium-llm" => *\(true\|disabled\)'; then
      log "[WARN] REPORT_VIA_AGY=1 인데 agy 가 준비 안 됨 — 로컬 27B 경로로 간다"
    else
      log "[FATAL] agy 가 준비 안 됐고 로컬 27B 는 disable 돼 있다 — 이 회차는 만들 수 없다."
      log "        되살리려면: launchctl enable gui/\$(id -u)/com.spinai.flowvium-llm"
      log "        agy 부터 확인: node -e \"import('./scripts/lib/agy.mjs').then(m=>console.log(m.agyReady(), m.agyBin()))\""
      exit 3
    fi
  fi
fi

# 1-a. 포트 기동 대기. 이건 *기동* 확인일 뿐 정상 확인이 아니다 — 아래 1-b 가 진짜 판정이다.
if [ "$LLM_SKIPPED" = "0" ]; then
log "[INFO] LLM 기동 대기 $LLM_HEALTH (상한 ${LLM_WAIT_S}s)"
deadline=$(( $(date +%s) + LLM_WAIT_S ))
repaired=0
until code=$(curl -s --max-time 8 -o /dev/null -w '%{http_code}' "$LLM_HEALTH" 2>/dev/null) && [ "$code" = "200" ]; do
  # 2026-09-05: 여기서 **기다리기만** 했다. :8000 잡이 언로드돼 있으면 900초를 기다려도
  #   아무 일도 일어나지 않는다 — 오늘 정오 보고서가 그렇게 통째로 날아갔다(10:30→10:45 중단).
  #   기다릴 게 아니라 띄워야 한다. 한 번만 시도하고, 그래도 안 되면 원래대로 기다린다.
  if [ "$repaired" = "0" ]; then
    repaired=1
    log "[WARN] LLM 포트 무응답(http=${code:-000}) — 복구 1회 시도"
    node "$APP_DIR/scripts/llm-health-check.mjs" --repair 2>&1 | while IFS= read -r l; do log "  $l"; done
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    log "[ERROR] LLM 포트 무응답 (http=${code:-000}) — 복구 시도 후에도 안 뜬다. 중단"; exit 1
  fi
  sleep 15
done
fi   # LLM_SKIPPED

# 1-b. 생성 프로브. 2026-08-31: 여기가 없어서 3일간 보고서가 0건이었다.
#   mlx_lm.server 는 요청마다 스레드를 띄우므로 08-28 10:44 Metal OOM 으로 생성 워커가
#   죽은 뒤에도 /v1/models 는 3일 내내 200(23ms)을 줬다. 위 1-a 만 보고 "LLM 정상" 을 찍은
#   런들은 섹션마다 3600s 를 태우고 빈 문자열을 받아 4시간+ 정지했고, 그동안 파이프라인
#   락 때문에 video·auto-warm·segments 잡까지 전부 skip 됐다. 서버 재기동 1회로 즉시 복구됐다.
#   → 게이트가 물어야 할 질문은 "포트가 살아있나" 가 아니라 "토큰이 나오나" 다.
if [ "${SKIP_LLM_PROBE:-0}" != "1" ] && [ "$LLM_SKIPPED" = "0" ]; then
  log "[INFO] LLM 생성 프로브 (죽어 있으면 1회 재기동)"
  if ! "$NODE_BIN" scripts/llm-health-check.mjs --repair >> "$LOG_FILE" 2>&1; then
    log "[ERROR] LLM 이 토큰을 내놓지 못한다 — 4시간 헛도는 대신 중단 (logs/report.log 의 [llm-health] 참조)"
    exit 1
  fi
fi
[ "$LLM_SKIPPED" = "0" ] && log "[INFO] LLM 정상 (생성 확인됨)"
true

# ── 2. 사전점검 (조용한 실패 방지). 종료코드 2 = 치명 → 중단 ──────────────────
if [ "${SKIP_PREFLIGHT:-0}" != "1" ]; then
  # 2026-09-05: 사전점검이 한 번 실패했다고 그 회차를 통째로 버렸다 —
  #   09-04 evening 이 20:01 에 rc=2 로 중단됐고, 몇 분 뒤 확인하니 소스는 멀쩡했다(일시 장애).
  #   외부 API 는 잠깐씩 죽는다. 그때마다 보고서 한 편을 잃을 이유가 없다.
  #   5분 간격으로 3번까지 다시 본다. 그래도 안 되면 그때 중단한다.
  PRECHECK_TRIES="${PRECHECK_TRIES:-3}"
  PRECHECK_WAIT="${PRECHECK_WAIT:-300}"
  try=1
  while : ; do
    log "[INFO] 데이터 소스 사전점검 (${try}/${PRECHECK_TRIES})"
    "$NODE_BIN" scripts/audit-data-sources.mjs >> "$LOG_FILE" 2>&1
    rc=$?
    if [ "$rc" -lt 2 ]; then break; fi
    if [ "$try" -ge "$PRECHECK_TRIES" ]; then
      log "[FATAL] 치명 데이터 소스 실패(rc=$rc) — ${PRECHECK_TRIES}회 재시도 후 생성 중단"
      exit 2
    fi
    log "[WARN] 치명 소스 실패(rc=$rc) — ${PRECHECK_WAIT}초 뒤 재시도"
    sleep "$PRECHECK_WAIT"
    try=$((try+1))
  done
  [ "$rc" -eq 1 ] && log "[WARN] 일부 소스 실패(rc=1) — 계속"
fi

# ── 3. 부가 적재 (비치명) ──────────────────────────────────────────────────────
if [ "${SKIP_INGEST:-0}" != "1" ]; then
  for step in "ingest-filings.mjs --limit=40" "analyze-chat-logs.mjs" "verify-chat-answers.mjs"; do
    log "[INFO] $step"
    # shellcheck disable=SC2086
    "$NODE_BIN" scripts/$step >> "$LOG_FILE" 2>&1 || log "[WARN] $step 실패 — 계속(비치명)"
  done
fi

# ── 4. 본 생성 ─────────────────────────────────────────────────────────────────
log "[INFO] 보고서 생성 시작: $*"
"$NODE_BIN" scripts/generate-report-local.mjs "$@" >> "$LOG_FILE" 2>&1
rc=$?
# 2026-08-31: 종전에는 `[ ... ] && log "[SUCCESS]" || log "[ERROR] rc=$rc"` 였다.
#   `A && B || C` 는 **B 가 실패하면 C 도 돈다.** log() 는 tee 로 끝나는데, 호출부가
#   execFileAsync(maxBuffer) 로 파이프를 닫으면 tee 가 EPIPE 로 비정상 종료한다.
#   그래서 12:26:47 로그에 이렇게 남았다:
#     [SUCCESS] 완료
#     [ERROR] 실패 rc=0      ← rc 는 0 인데 실패라고 적혀 있다
#   성공한 런이 ERROR 를 남기면 로그 기반 진단이 통째로 못 믿을 것이 된다. if/else 로 바꾼다.
if [ "$rc" -eq 0 ]; then
  log "[SUCCESS] 완료"
else
  log "[ERROR] 실패 rc=$rc"
fi

# ── 4-b. 발간된 보고서를 **화면으로** 확인 (2026-09-09 신설) ─────────────────────
#   사용자 "보고서 올리고나서 눈검증하고있지?" — 안 하고 있었다.
#   쇼츠는 프레임과 dB 를 재면서 보고서는 내용 검사(verify-report)만 믿고
#   사람이 보는 화면은 한 번도 안 봤다. API 가 맞아도 페이지는 깨질 수 있다.
#   실패해도 회차를 죽이지 않는다 — 알리는 것이 목적이다.
if [ "$rc" -eq 0 ]; then
  if "$NODE_BIN" scripts/check-report-page.mjs >> "$LOG_FILE" 2>&1; then
    log "[INFO] 보고서 화면 확인 ✓"
  else
    log "[WARN] 보고서 화면에 이상 — logs/report-page.png 와 위 출력을 볼 것"
  fi
fi

# ── 4-c. 알림 해제는 trap cleanup 이 한다 (정상·비정상 양쪽 모두).

# ── 5. 보고서 모델 내려놓기 (2026-09-07 사용자 "GPU 꼭 써야 되는거만 남기고 나머진 비워") ──
#   :8000 이 들고 있는 모델은 28GB 다. 하루 다섯 번 쓰는데 24시간 떠 있었다.
#   그 상태에서 메모리가 눌리면 모델 페이지가 쫓겨나 토큰마다 디스크를 읽는다 —
#   2026-09-06 에 실제로 그렇게 됐고(45초에 2,175MB) 보고서 두 편과 쇼츠 네 회차를 잃었다.
#   보고서가 끝나면 내려놓는다. 다음 회차는 위의 사전점검(llm-health-check --repair)이
#   내려간 plist 를 다시 올린다 — 그 경로는 이미 있다.
#
#   REPORT_LLM_KEEP=1 이면 내려놓지 않는다(디버깅용).
exit "$rc"
