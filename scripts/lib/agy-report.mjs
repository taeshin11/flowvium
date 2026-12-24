import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { join } from 'path';
import { runAgy, NO_SHELL_P } from './agy-run.mjs';
import { claudeTextAsync } from './claude-text.mjs';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { fileURLToPath } from 'url';

import { defaultTextModel, pickAvailable, PREFERRED_TEXT, forgetAgyModels } from './agy-models.mjs';


// 왜: 보고서에 저자를 적으려면 **실제로 넘긴 모델명**이 필요하다. 기본값을 두 군데 적어 두면
//   한쪽만 바뀌어 라벨이 조용히 틀어진다(2026-09-23 실측 고장이 정확히 그 모양이었다).
export function agyReportModel() {
  return defaultTextModel();
}

/**
 * 모델 사슬 — 앞에서 실패하면 뒤로 간다. (2026-09-23, 사장님 "27B를 내릴수 있도록 claude opus 4.6 써")
 *
 * 왜 두 개인가: 27B 를 폴백으로 남겨 둔 이유는 agy 가 실제로 실패하기 때문이다
 *   (오늘 실측 — noon 2건 · afternoon 1건, 그중 macro 는 로컬에서 698.9초를 먹었다).
 *   agy 안에 **계열이 다른** 모델이 있으니 거기서 한 번 더 시도하면 로컬까지 내려갈 일이 거의 없다.
 *   같은 계열을 두 번 부르면 같은 이유로 같이 실패한다 — 그래서 gemini 다음은 claude 다.
 */
export const AGY_MODEL_CHAIN = (process.env.AGY_MODEL_CHAIN
  ? process.env.AGY_MODEL_CHAIN.split(',').map((x) => x.trim()).filter(Boolean)
  : [
    // 2026-09-24: 1차를 다시 gemini 로 (사장님 "ㅇㅋ").
    //   9/23 에 claude-opus 를 1차로 올렸었다 — 한가한 시간대 실측에서 claude 16~23초 / gemini 32~51초로
    //   claude 가 빨랐다. 그런데 **실전 누적 실패가 claude-opus 39회 · gemini 4회**였다.
    //   사유 로그를 넣고 보니 opus 쪽은 서비스가 `Eligibility check failed: UNAVAILABLE (code 503)` 을 냈다.
    //   한가할 때 몇 번 잰 속도보다 회차 안에서 실제로 받아 주는 쪽이 1차다.
    //   opus 는 2차로 남긴다 — 살아 있을 때는 여전히 좋은 답을 낸다. 차단기가 죽어 있을 땐 건너뛴다.
    // 2026-10-13: 이름은 lib/agy-models 한 곳에서 — 서버 목록에서 3.1 pro·3.7 flash 가 사라져 사슬이 통째로 죽었다.
    //   지금 받는 이름만 앞에서 셋. (AGY_MODEL_CHAIN 을 주면 사람이 정한 것이라 거르지 않는다.)
    ...pickAvailable([process.env.AGY_TEXT_MODEL, process.env.AGY_FALLBACK_MODEL, process.env.AGY_LAST_MODEL, ...PREFERRED_TEXT].filter(Boolean)).slice(0, 3),
    // 2026-09-25: 2·3차도 gemini 로 (사장님 "gemini 쓰면되지").
    //   "계열이 다르면 같이 안 죽는다" 는 원칙으로 claude-opus·gpt-oss 를 뒀는데, 실측은 반대였다 —
    //   opus 37회 · gpt-oss 4회가 할당량 소진(429, "Resets in 26h…")으로 떨어졌고 gemini 는 0회.
    //   예비가 아니라 매번 ~155초를 버리는 칸이었다. flash 는 같은 한국어 요약에 11~13초,
    //   숫자를 그대로 옮겼다(3.8·3.7 각 2회). pro-low 는 2회 중 1회 작업 보고를 내서 뺐다.
    // 3차: 27B 를 내렸으니 한 단이 더 필요하다.
  ]);

/** 모델별 성공 횟수. 보고서 저자 라벨이 이 값으로 정해진다(오늘 아침 고친 그 칸). */
const USED = new Map();

/**
 * 차단기 (2026-09-24).
 *
 * 실측: 1차 claude-opus 가 midnight 회차에서 23번 떨어졌고 한 번에 ~150초씩 먹었다
 *   (오늘 오전엔 "1+1" 에 218초, 빈 응답). 떨어질 때마다 **다음 호출이 또 1차부터** 시작해서
 *   같은 세금을 다시 냈다 — 회차 하나에 한 시간 가까이 버렸다.
 * 순서는 사장님이 정한 것이라 바꾸지 않는다. 연속 BREAK_AFTER 번 실패하면 BREAK_MS 동안 건너뛴다.
 * 한 번 성공하면 즉시 풀린다 — 일시 장애 한 번으로 1차가 영영 밀려나면 안 된다.
 * 프로세스 안에서만 기억한다. 회차마다 새로 판단하는 게 맞다(어제 죽은 모델이 오늘은 살아 있을 수 있다).
 */
const BREAK_AFTER = 2;
const BREAK_MS = 30 * 60 * 1000;
const BREAKER = new Map();   // model → { streak, until }
export function resetAgyBreaker() { BREAKER.clear(); }

/**
 * 할당량 소진 기록 (2026-09-25). **프로세스 사이에서 나눈다.**
 *
 * 실측: claude-opus 37회 · gpt-oss 4회가 `Individual quota reached … Resets in 26h28m49s` 로 떨어졌다.
 *   한 번 떨어지는 데 ~155초(agy 가 안에서 재시도한다). 위 차단기는 프로세스 안에서만 기억해서
 *   보고서·쇼츠·블로그 프로세스마다 같은 세금을 다시 냈다. 이건 "어제 죽은 게 오늘 살아 있을 수도"
 *   같은 추측이 아니라 **서버가 리셋 시각을 알려 준다** — 그때까지는 부르지 않는다.
 * 파일은 logs/ 아래(런타임 산출물, 저장소에 안 들어간다). AGY_QUOTA_FILE 로 바꿀 수 있다(테스트용).
 */
const quotaFile = () => process.env.AGY_QUOTA_FILE
  || fileURLToPath(new URL('../../logs/agy-quota.json', import.meta.url));
function readQuota() {
  try { return JSON.parse(readFileSync(quotaFile(), 'utf8')) ?? {}; } catch { return {}; }
}
/** 이 모델이 지금 할당량 소진 상태면 리셋 시각(ms), 아니면 0. */
function quotaUntil(model, now = Date.now()) {
  const t = Date.parse(readQuota()[model] ?? '');
  return Number.isFinite(t) && t > now ? t : 0;
}
function markQuota(model, resetMs) {
  const q = readQuota();
  q[model] = new Date(Date.now() + resetMs).toISOString();
  try { mkdirSync(path.dirname(quotaFile()), { recursive: true }); writeFileSync(quotaFile(), JSON.stringify(q, null, 2)); }
  catch (e) { console.error(`[agy] 할당량 기록 실패(비치명): ${e.message}`); }
}
/** agy 오류 문구에서 "Resets in 26h28m49s" 를 ms 로. 없으면 null. */
export function parseQuotaReset(text) {
  const s = String(text ?? '');
  if (!/quota reached|RESOURCE_EXHAUSTED/i.test(s) && !/^Resets in/i.test(s.trim())) return null;
  const m = /Resets in\s+(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?/i.exec(s);
  if (!m || !(m[1] || m[2] || m[3])) return null;
  return ((+(m[1] ?? 0)) * 3600 + (+(m[2] ?? 0)) * 60 + (+(m[3] ?? 0))) * 1000;
}
export function agyModelUsage() { return new Map(USED); }
export function resetAgyModelUsage() { USED.clear(); }

/**
 * -p 인자에 **직접** 들어가는 금지. 프롬프트 파일 안에만 두면 안 된다 —
 *   실측 2026-09-23: claude-opus 는 그 파일을 읽으려고 RunCommand(cat)를 먼저 써서
 *   권한 거부로 7.4초 만에 턴이 통째로 취소됐다(response 0자, denied_actions=[RunCommand]).
 *   **금지를 읽기 전에 금지를 어긴 것**이다.
 */
//   (NO_SHELL_P 는 agy-run.mjs 에 있다 — 모든 -p 경로가 같은 문장을 쓴다.)

/**
 * 출력 계약을 **글로** 박는다. `--json-schema` 만 믿으면 안 된다 —
 *   실측: gemini 는 지켰지만 claude-opus 는 산문으로 답하고 스키마와 다른 키를 썼다.
 */
const JSON_ONLY = [
  ' 설명·머리말 없이 **JSON 객체 하나만** 출력해라. 다른 텍스트를 덧붙이지 마라.',
  // 2026-09-23 실측: claude-opus 가 첫 필드에 작업 보고를 넣었다 —
  //   why="Task complete: read prompt.md, generated the requested JSON market report".
  //   그대로 두면 보고서 본문에 실린다. 무엇을 하지 말아야 하는지 못박는다.
  ' ⚠ 작업 보고를 쓰지 마라. 어떤 필드에도 "완료", "Task complete", "생성했습니다", 파일 이름 같은',
  ' **과정에 대한 말**을 넣지 마라. 모든 필드는 독자가 읽을 **결과물 자체**여야 한다.',
].join('');

const HANGUL = /[\uAC00-\uD7A3]/g;
/** 라틴 **산문** — 낱말 여러 개가 띄어쓰기로 이어진 덩어리. 티커('TSM')나 키('action')는 아니다. */
const LATIN_PROSE = /[A-Za-z][A-Za-z']*(?:[ ,][A-Za-z][A-Za-z']*){4,}/;

/**
 * 내용이 아니라 **과정**을 썼는가. (2026-09-23)
 *
 * 실측으로 두 모양을 봤다 — 둘 다 claude-opus 가 낸 것이고, 그대로 두면 보고서 본문에 실린다:
 *   why="Task complete: read prompt.md, generated the requested JSON market report"
 *   why="Provided the requested single-sentence market summary as a JSON object."
 * 둘째는 배선 이름이 없어서 첫 판정(파일명 노출)을 통과했다.
 *
 * 문구 목록으로 막지 않는다 — 다음엔 또 다른 말로 온다. 두 가지 **구조**를 본다:
 *   (1) 내가 넣은 배선 이름(prompt.md 등)이 결과물에 나타난다 — 시장 서술에 나올 수 없는 말이다.
 *   (2) **한국어로 물었는데 라틴 산문만 왔다** — 요청 언어와 답의 언어가 다르면 내용이 아니다.
 * 숫자·불리언·티커만 있는 결과(fact-check 의 {ok:true} 같은)는 산문이 아니므로 통과시킨다.
 * 판정 기준은 요청 언어다 — 영어로 물었으면 영어 답을 막지 않는다.
 */
export function isMetaReply(out, prompt = '') {
  const text = String(out ?? '');
  if (/prompt\.md|ask\.md|schema\.json/i.test(text)) return true;
  const askedKo = (String(prompt ?? '').match(HANGUL) ?? []).length >= 10;
  if (!askedKo) return false;
  const gotKo = (text.match(HANGUL) ?? []).length;
  return gotKo === 0 && LATIN_PROSE.test(text);
}

// 왜: 환경변수 REPORT_VIA_AGY=1 일 때 agy를 통해 프롬프트를 처리하기 위함
async function attemptOnce(prompt, { label, schema, timeoutMs, agyImpl, model } = {}) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-report-'));

  try {
    // 2026-09-23: 프롬프트를 **되도록 -p 로 직접** 준다.
    //   종전엔 무조건 prompt.md 에 쓰고 "그 파일을 읽고 수행해라" 라고 시켰는데, claude-opus 는
    //   그것을 **작업**으로 받아 첫 필드에 완료 보고를 썼다(실측:
    //   why="Task complete: read prompt.md, generated the requested JSON market report").
    //   같은 내용을 -p 로 직접 주니 정상적인 시장 서술이 나왔다 — 읽을 파일이 없으면 보고할 작업도 없다.
    //   ARG_MAX 는 1,048,576 이고 이 저장소의 최대 보고서 프롬프트는 12,588자다. 파일이 필요 없었다.
    //   그래도 상한은 둔다 — 언젠가 프롬프트가 커지면 argv 가 터지는데, 그건 조용히 실패한다.
    const INLINE_MAX = 200_000;
    const inline = String(prompt ?? '').length <= INLINE_MAX;
    const promptPath = path.join(tmpDir, 'prompt.md');
    if (!inline) {
      await fs.writeFile(promptPath, NO_SHELL_P + '\n' + prompt, 'utf8');
    }

    const args = [
      '--sandbox', // 왜: dangerously-skip-permissions 금지, 샌드박스에서 안전하게 실행
      // ⚠ 이것이 없으면 agy 가 산문으로 답한다. JSON 봉투(structured_output/response)를 받으려면 필수다.
      '--output-format', 'json',
      '--model', model,
      '--add-dir', tmpDir
    ];

    if (schema) {
      const schemaPath = path.join(tmpDir, 'schema.json');
      await fs.writeFile(schemaPath, JSON.stringify(schema, null, 2), 'utf8');
      args.push('--json-schema', schemaPath);
      // 왜: 파일로 저장한 프롬프트를 지시사항으로 전달
      args.push('-p', NO_SHELL_P + (inline ? prompt : '같은 폴더의 prompt.md 를 read_file 로 읽고 그 지시를 수행해라.') + JSON_ONLY);
    } else {
      // 왜: 스키마가 없으면 단일 JSON 객체 생성을 명시
      args.push('-p', NO_SHELL_P + (inline ? prompt : '같은 폴더의 prompt.md 를 read_file 로 읽고 그 지시를 수행해라.') + JSON_ONLY);
    }

    const ac = new AbortController();
    const timeoutId = timeoutMs ? setTimeout(() => ac.abort(), timeoutMs) : null;

    let stdout = '', stderr = '';
    try {
      if (agyImpl) {
        // 왜: 테스트 시 실제 agy 프로세스를 실행하지 않고 주입된 함수로 대체
        const res = await agyImpl(args, { signal: ac.signal });
        stdout = res.stdout;
        stderr = res.stderr || '';
      } else {
        // ⚠ PATH 로 부르지 않는다. 크론·launchd 환경에는 ~/.local/bin 이 없어서 조용히 못 찾는다
        //   (scripts/lib/agy.mjs 머리말에 같은 함정이 적혀 있다). 절대경로를 쓴다.
        const { agyBin } = await import('./agy.mjs');
        const bin = agyBin();
        if (!bin) { console.error(`[agy:${label}] agy 실행파일을 못 찾았다`); return null; }
        // 2026-10-16: agy 는 lib/agy-run 으로만 띄운다 — 답을 내고도 안 끝나는 agy 1.3.6(agy-run.test 머리말).
        const res = await runAgy(bin, args, {
          signal: ac.signal,
          maxBuffer: 20 * 1024 * 1024 // 20MB
        });
        stdout = res.stdout;
        stderr = res.stderr || '';
      }
    } catch (err) {
      if (timeoutId) clearTimeout(timeoutId);
      if (err.name === 'AbortError') {
        console.error(`[agy:${label}] 시간 초과 (${timeoutMs}ms)`);
      } else {
        console.error(`[agy:${label}] 실행 실패: ${err.message}`);
        if (err.stderr) console.error(`[agy:${label}] stderr: ${err.stderr}`);
        // 2026-10-13: 서버 목록에서 이름이 빠지면 다음 프로세스가 목록을 새로 읽게 캐시를 버린다.
        if (/not recognized as a known model/.test(String(err.stderr ?? ''))) forgetAgyModels();
        const reset = parseQuotaReset(err.stderr);
        if (reset) {
          markQuota(model, reset);
          console.error(`[agy:${label}] ${model} 할당량 소진 — ${new Date(Date.now() + reset).toISOString()} 까지 모든 프로세스가 건너뛴다`);
        }
      }
      return null;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }

    // 왜: stdout에 ANSI 코드나 불필요한 텍스트가 섞일 수 있으므로 첫 '{'부터 마지막 '}'까지만 추출
    const firstBrace = stdout.indexOf('{');
    const lastBrace = stdout.lastIndexOf('}');

    if (firstBrace === -1 || lastBrace === -1 || lastBrace < firstBrace) {
      console.error(`[agy:${label}] 출력에서 JSON 중괄호를 찾을 수 없습니다.\nStderr: ${stderr}`);
      return null;
    }

    const jsonStr = stdout.slice(firstBrace, lastBrace + 1);
    let parsed;
    try {
      parsed = JSON.parse(jsonStr);
    } catch (err) {
      console.error(`[agy:${label}] JSON 파싱 실패: ${err.message}`);
      return null;
    }

    // 왜: 스키마 구조에 따라 structured_output 또는 response 필드로 반환됨
    if (parsed.structured_output !== undefined) {
      let so = parsed.structured_output;
      // 이중 포장을 한 겹 벗긴다 (2026-09-25 실측: pro-high·flash 모두 한 칸짜리 스키마에
      //   {"summary":"{\"summary\": \"…\"}"} 를 냈다). 필드가 **하나**이고 그 값이 같은 키를 가진
      //   JSON 일 때만 — 여러 필드의 답은 건드리지 않는다.
      if (so && typeof so === 'object' && !Array.isArray(so)) {
        const keys = Object.keys(so);
        if (keys.length === 1 && typeof so[keys[0]] === 'string' && /^\s*\{/.test(so[keys[0]])) {
          try {
            const inner = JSON.parse(so[keys[0]]);
            if (inner && typeof inner === 'object' && keys[0] in inner) so = inner;
          } catch { /* JSON 이 아니면 원래 값이 답이다 */ }
        }
      }
      return typeof so === 'string' ? so : JSON.stringify(so);
    }

    if (parsed.response !== undefined) {
      const resp = parsed.response;
      if (typeof resp === 'string') {
        // 왜: response 문자열이 마크다운 json 블록으로 감싸져 있을 수 있으므로 본체만 추출
        const mdMatch = resp.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
        if (mdMatch) {
          return mdMatch[1].trim();
        }
        return resp.trim();
      }
      return JSON.stringify(resp);
    }

    // 2026-09-23: 여기가 **조용한 실패 경로**였다. structured_output 도 response 도 없으면
    //   아무 말 없이 null 을 돌려줬고, 부르는 쪽은 그냥 로컬로 떨어졌다.
    //   실제로 afternoon 회차의 macro 가 이 길로 빠져 27B 에서 698.9초를 먹었는데
    //   로그 어디에도 이유가 없어서 회차가 끝난 뒤에야 알았다. 왜 못 받았는지 남긴다.
    const dump = join(os.tmpdir(), `agy-report-fail-${label ?? 'x'}-${Date.now()}.json`);
    try { await fs.writeFile(dump, stdout ?? '', 'utf8'); } catch { /* 비치명 */ }
    console.error(`[agy:${label}] 봉투에 본문이 없다(키 ${Object.keys(parsed ?? {}).join(',') || '없음'}`
      + ` · status=${parsed?.status ?? '?'} · turns=${parsed?.num_turns ?? '?'}) — 원문 ${dump}`);
    return null;

  } finally {
    // 왜: 사용 후 임시 폴더 삭제
    try {
      await fs.rm(tmpDir, { recursive: true, force: true });
    } catch (e) {
      // 무시
    }
  }
}

/**
 * 사슬을 돈다. 앞 모델이 못 내놓으면 다음 모델에 같은 것을 묻는다.
 * 성공한 모델을 센다 — 부르는 쪽이 저자 라벨을 만들 때 쓴다.
 */
export async function agyReport(prompt, opt = {}) {
  // opt.chain: 작업마다 맞는 모델이 다르다(분류는 짧은 답 — topic-classify.test [7]). 없으면 공용 사슬.
  const chain = opt.model ? [opt.model] : (opt.chain?.length ? opt.chain : AGY_MODEL_CHAIN);
  const now = opt.now ?? Date.now;
  for (let i = 0; i < chain.length; i++) {
    const model = chain[i];
    const qUntil = quotaUntil(model, now());
    if (qUntil) {
      // 할당량 소진은 사슬 끝이라도 건너뛴다 — 불러 봐야 ~155초 뒤에 같은 429 다.
      console.error(`[agy:${opt.label}] ${model} 할당량 소진 중(${new Date(qUntil).toISOString()} 리셋) — 건너뛴다`);
      continue;
    }
    const b = BREAKER.get(model);
    // 사슬의 마지막 모델은 건너뛰지 않는다 — 건너뛰면 시도도 안 하고 null 이 된다.
    if (!opt.model && i < chain.length - 1 && b && b.until > now()) {
      if (!b.noted) {
        console.error(`[agy:${opt.label}] ${model} 차단 중(연속 ${b.streak}회 실패) — ${Math.ceil((b.until - now()) / 60000)}분간 ${chain[i + 1]} 부터 간다`);
        b.noted = true;
      }
      continue;
    }
    const t0 = Date.now();
    let why = '응답 없음';
    const out = await attemptOnce(prompt, { ...opt, model });
    if (out && isMetaReply(out, prompt)) {
      // 내용 대신 과정을 썼다. 성공으로 세면 그 문장이 보고서 본문에 실린다.
      why = `작업보고: ${String(out).replace(/\s+/g, ' ').slice(0, 90)}`;
    } else if (out && opt.accept && !opt.accept(out)) {
      // 2026-09-25: 부르는 쪽의 합격 조건. isMetaReply 는 5낱말 이상의 라틴 산문만 잡아서
      //   "Task completed" 같은 짧은 작업 보고가 성공으로 세졌다(궁금증 제목에서 6편 중 2편).
      //   판정 문턱을 모두에게 낮추면 짧은 영어 값을 돌려주는 다른 호출이 막힌다 —
      //   무엇이 쓸 만한 답인지는 부르는 쪽이 안다. 못 미치면 다음 모델에 묻는다.
      //   모델 고장이 아니라 이 호출만의 조건이라 차단기(streak)는 올리지 않는다.
      const why2 = `합격 조건 미달: ${String(out).replace(/\s+/g, ' ').slice(0, 90)}`;
      console.error(`[agy:${opt.label}] ${model} ${why2}${i < chain.length - 1 ? ` → ${chain[i + 1]}` : ' — 사슬 끝'}`);
      continue;
    } else if (out) {
      USED.set(model, (USED.get(model) ?? 0) + 1);
      BREAKER.delete(model);   // 한 번 성공하면 풀린다
      return out;
    }
    {
      const st = BREAKER.get(model) ?? { streak: 0, until: 0 };
      st.streak += 1;
      if (st.streak >= BREAK_AFTER) { st.until = now() + BREAK_MS; st.noted = false; }
      BREAKER.set(model, st);
    }
    // 2026-09-24: 종전엔 "실패 → 다음 모델" 만 찍고 **왜인지 안 남겼다.**
    //   그래서 밤 회차에서 claude-opus 가 34번 떨어졌는데(evening 11 · midnight 23)
    //   로그만으로는 원인을 알 수 없었다. 고르는 근거가 없으면 감으로 되돌리게 된다.
    //   사유와 걸린 시간을 남긴다 — 집계해서 판단할 수 있게.
    if (i < chain.length - 1) {
      console.error(`[agy:${opt.label}] ${model} 실패(${((Date.now() - t0) / 1000).toFixed(1)}초 · ${why}) → ${chain[i + 1]}`);
    } else {
      console.error(`[agy:${opt.label}] ${model} 실패(${((Date.now() - t0) / 1000).toFixed(1)}초 · ${why}) — 사슬 끝`);
    }
  }
  return opt.claude ? claudeFallback(prompt, opt) : null;
}

/** 답에서 JSON 객체 하나를 꺼낸다(```json 울타리·앞뒤 말 허용). 못 꺼내면 null. */
function jsonObjectOf(text) {
  const t = String(text ?? '');
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fence ? fence[1] : t;
  const a = body.indexOf('{'); const b = body.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { const o = JSON.parse(body.slice(a, b + 1)); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; }
}

/**
 * 2026-12-18: agy 사슬이 다 못 하면 Claude(sonnet)가 대신 쓴다 — **부르는 쪽이 opt.claude 로 허락한 곳만**.
 *   12/18 agy 할당량 소진 뒤 장 마감 영상이 8번 "대본을 못 받았다"로 실패했다(쇼츠 대본 agyTextChain 엔 대체가 있었다).
 *   기본은 끔: 그림을 봐야 하는 호출에 글만 보는 Claude 가 답하면 안 본 판정이 된다. AGY_CLAUDE_FALLBACK=0 이면 끔.
 *   스키마 호출은 JSON 객체를 꺼내 문자열로 돌려준다(agy 경로와 같은 모양). (agy-report-claude.test)
 */
const CLAUDE_MAX = 3;   // 한 번에 띄우는 claude 수(메모리) — 보고서는 다섯~열 건을 함께 부른다
let claudeNow = 0; const claudeWait = [];
async function claudeSlot(fn) {
  if (claudeNow >= CLAUDE_MAX) await new Promise((go) => claudeWait.push(go)); else claudeNow++;
  try { return await fn(); } finally { const next = claudeWait.shift(); if (next) next(); else claudeNow--; }
}

async function claudeFallback(prompt, opt) {
  if (process.env.AGY_CLAUDE_FALLBACK === '0') return null;
  console.error(`[agy:${opt.label}] agy 사슬 실패 → Claude sonnet 이 대신 쓴다`);
  const p = opt.schema
    ? `${prompt}\n\n[출력 형식]${JSON_ONLY}\n아래 JSON 스키마를 따른다:\n${JSON.stringify(opt.schema)}`
    : prompt;
  let out = null, why = '답 없음';
  try {
    out = await claudeSlot(async () => {
      if (opt.claudeImpl) return opt.claudeImpl(p, { timeoutMs: opt.timeoutMs });
      const r = await claudeTextAsync(p, { timeoutMs: opt.timeoutMs });
      if (r.why) why = r.why;
      return r.text ?? null;
    });
  } catch (e) { why = `예외 ${String(e?.message ?? e).slice(0, 80)}`; }
  if (typeof out !== 'string' || !out.trim()) { console.error(`[agy:${opt.label}] Claude 도 실패: ${why}`); return null; }
  let res = out.trim();
  if (opt.schema) {
    const o = jsonObjectOf(res);
    if (!o) { console.error(`[agy:${opt.label}] Claude 답이 JSON 이 아니다: ${res.replace(/\s+/g, ' ').slice(0, 80)}`); return null; }
    res = JSON.stringify(o);
  }
  if (isMetaReply(res, prompt)) { console.error(`[agy:${opt.label}] Claude 답이 작업보고다`); return null; }
  if (opt.accept && !opt.accept(res)) { console.error(`[agy:${opt.label}] Claude 답 합격 조건 미달`); return null; }
  USED.set('claude-sonnet', (USED.get('claude-sonnet') ?? 0) + 1);
  return res;
}
