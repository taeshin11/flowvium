/**
 * video-eye.mjs — 만든 영상을 **다른 눈으로** 확인한다. (2026-09-19 신설)
 *
 * 사용자 요청: "영상 다 만들고 gemini한테 눈검증 시켜서 문제없는지 확인해."
 *
 * 왜 다른 모델인가: 만든 쪽이 스스로 보면 자기가 의도한 것을 읽는다. 오늘만 해도
 *   썸네일이 새까만 채로 발행됐고(스크린샷·업로드 모두 성공했다), 광고에서 시연이
 *   통째로 빠진 것도 며칠 못 봤다. **결과를 모르는 눈**이 봐야 잡힌다.
 *
 * 모델: agy(로그인 계정)가 먼저. 2026-12-07 부터 Gemini API 키 경로는 없다 — 키는 TTS 전용이다
 *   (video-eye-no-api.test). 2026-12-18: agy 가 못 보면 Claude(sonnet)가 대신 본다(video-eye-claude.test) —
 *   12/18 agy 할당량 소진 뒤 쇼츠 8편이 전부 '판정 없음'으로 나갔다(사장님 12/11 "항상 클로드가 fallback").
 *   둘 다 못 보면 checked=false 로 남긴다.
 *
 * 판정은 **구조화해서** 받는다. 자유 서술로 받으면 "괜찮아 보입니다" 같은 답이 와서
 *   자동 차단에 쓸 수 없다.
 */
import { defaultEyeModel } from './agy-models.mjs';
import { viewedImages } from './agy-viewed.mjs';
import { spawnSync } from 'child_process';
import { runAgySync } from './agy-run.mjs';   // agy 는 이것으로만 띄운다(10/16, agy-run.test)
import { writeFileSync, existsSync, mkdtempSync, copyFileSync, rmSync } from 'fs';
import { claudeBin } from './claude-text.mjs';
import { whyFromEnvelope } from './agy.mjs';
import { tmpdir } from 'os';
import { join } from 'path';
import ffmpegPath from 'ffmpeg-static';
import { loadEnvLocal } from './llm-config.mjs';
import { UI_RESERVED_FROM } from './shorts-layout.mjs';

loadEnvLocal?.();

/**
 * 영상에서 고르게 뽑는다. 첫 프레임은 검은 경우가 많아 살짝 뒤에서 시작한다.
 *
 * 장수는 길이에 맞춘다(초당 약 1장, 4~8장). 2026-09-19 실측: 6초 광고를 4장으로 봤더니
 *   0.75·2.25·3.75·5.25초가 뽑혀 2.9초의 '전송 완료' 장면을 통째로 건너뛰었고,
 *   검수 모델이 "전송 완료가 안 보인다" 고 옳게 답했다 — **검수가 틀린 게 아니라 표본이 성글었다.**
 */
export function grabFrames(video, n = 0, durationSec = null, extraAt = []) {
  if (!existsSync(video)) throw new Error(`파일이 없다: ${video}`);
  // 이미지(썸네일)는 시간축이 없다 — 뽑지 말고 그대로 쓴다.
  if (/\.(jpe?g|png|webp)$/i.test(video)) return [{ at: 0, file: video }];
  let dur = durationSec;
  if (!dur) {
    const p = spawnSync(ffmpegPath, ['-i', video], { encoding: 'utf8' });
    const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(p.stderr ?? '');
    dur = m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 10;
  }
  const count = n > 0 ? n : Math.max(4, Math.min(8, Math.round(dur)));
  const dir = mkdtempSync(join(tmpdir(), 'eye-'));
  const out = [];
  // 12/20: 고른 간격 + 지정 시각(구성 원칙의 훅·반전·결말 — lib/story-arc, video-eye-at.test). 영상 밖 시각은 버린다.
  const times = [...Array.from({ length: count }, (_, i) => Math.max(0.3, (dur * (i + 0.5)) / count)),
    ...(extraAt ?? []).map(Number).filter((t) => Number.isFinite(t) && t >= 0 && t < dur)].sort((a, b) => a - b);
  for (let i = 0; i < times.length; i += 1) {
    const t = times[i];
    const f = join(dir, `f${i}.jpg`);
    const r = spawnSync(ffmpegPath, ['-v', 'error', '-y', '-ss', String(t.toFixed(2)), '-i', video,
      '-frames:v', '1', '-vf', 'scale=540:-2', '-q:v', '4', f], { encoding: 'utf8' });
    if (r.status === 0 && existsSync(f)) out.push({ at: Number(t.toFixed(2)), file: f });
  }
  if (!out.length) throw new Error('프레임을 못 뽑았다');
  return out;
}

// ── Antigravity CLI(agy) 경로 ────────────────────────────────────────────────
//
// 2026-09-19: 사용자 Ultra 계정으로 `agy` 로그인이 되면서 **gemini-3.1-pro-high** 를 쓸 수 있게 됐다.
//   무료 API 키로는 3 Pro 가 429(할당량 0)라 2.5-flash 를 쓰고 있었다.
//
// 권한: agy 는 코딩 에이전트라 이미지를 읽을 때도 셸을 쓴다. 이 기계에서는 보고서·쇼츠가 돌고
//   있으므로 통째로 허용할 수 없다. 그래서
//     · --sandbox 로 터미널을 제한하고
//     · **프레임만 들어 있는 임시 폴더를 작업 디렉터리로 준다** — 건드릴 것이 프레임뿐이다.
//   그래도 자율 에이전트를 부르는 일이므로, 실패하면 조용히 API 경로로 내려간다.
// agy 실행 파일을 **절대 경로로** 찾는다.
//   2026-09-19: spawnSync 가 물려받는 PATH 에 ~/.local/bin 이 없어 agy 를 못 찾고 조용히
//   무료 API 로 떨어졌다. 로그에는 모델 이름만 찍혀서, 보지 않으면 모른다.
//   설치 경로는 install.sh 가 쓰는 ~/.local/bin 이 기본이고, AGY_BIN 으로 덮을 수 있다.
// 왜 agy 를 못 썼는지 남긴다. 조용히 떨어지면 값싼 모델로 검사한 줄 모른다(2026-09-19 실제로 그랬다).
const EYE_WHY = [];
export const eyeWhy = () => EYE_WHY.slice();
// 2026-12-19 사장님(mini2 경유) "한도가 달아서 검사를 못받는 경우 그냥 올려": 못 본 까닭이 **사용 한도**인지 따로 센다.
//   agy 할당량(12/18 'Individual quota reached … Resets in')·Claude 사용 한도. 둘 다 한도로 못 봤을 때만 limited.
export const LIMIT_RE = /usage limit|rate.?limit|limit reached|quota|RESOURCE_EXHAUSTED|\b429\b|할당량/i;
const LIMITED = { agy: false, claude: false };

function agyBin() {
  const cands = [process.env.AGY_BIN, join(process.env.HOME ?? '', '.local/bin/agy'), '/usr/local/bin/agy'];
  for (const c of cands) if (c && existsSync(c)) return c;
  const w = spawnSync('which', ['agy'], { encoding: 'utf8' });
  return w.status === 0 ? (w.stdout ?? '').trim() : null;
}

function agyAvailable() {
  const bin = agyBin();
  if (!bin) return false;
  const r = runAgySync(bin, ['models'], { timeoutMs: 60000 });
  return r.status === 0 && !/sign in/i.test(`${r.stdout ?? ''}${r.stderr ?? ''}`);
}

function agyInspect(frames, prompt, model, timeoutMs) {
  // 프레임을 임시 폴더로 옮기고 거기서 돌린다(작업 디렉터리 격리).
  const dir = mkdtempSync(join(tmpdir(), 'agy-eye-'));
  const names = frames.map((f, i) => {
    const n = `frame${i}_${f.at}s.jpg`;
    copyFileSync(f.file, join(dir, n));
    return n;
  });
  const schema = join(dir, 'schema.json');
  writeFileSync(schema, JSON.stringify({
    type: 'object',
    properties: { ok: { type: 'boolean' }, issues: { type: 'array', items: { type: 'string' } }, notes: { type: 'string' } },
    required: ['ok', 'issues', 'notes'],
  }));
  const full = `${prompt}\n\n볼 파일(시간 순): ${names.join(', ')}`;
  const bin = agyBin();
  if (!bin) return null;
  // --add-dir 로 **작업 공간에 넣어야** 본다. cwd 만 주면 "파일을 찾을 수 없음" 이라고 답한다(실측).
  const r = runAgySync(bin, ['-p', full, '--model', model, '--sandbox', '--dangerously-skip-permissions',
    '--add-dir', dir, '--json-schema', join(dir, 'schema.json'), '--output-format', 'json'],
  { cwd: dir, timeoutMs: timeoutMs, maxBuffer: 8 * 1024 * 1024 });
  if (r.status !== 0 || !r.stdout) {
    if (LIMIT_RE.test(`${r.stdout ?? ''}${r.stderr ?? ''}`)) LIMITED.agy = true;
    EYE_WHY.push(`agy 실행 실패(status ${r.status}${r.error ? ` ${r.error.message}` : ''}${LIMITED.agy ? ' · 사용 한도' : ''})`); return null;
  }
  try {
    const j = JSON.parse(r.stdout.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim());
    const d = j.structured_output;
    // 12/19: agy 는 실패해도 종료코드 0 에 {"status":"ERROR","error":…} 를 낸다 — 'structured_output 없음' 으로 가리지 말고
    //   진짜 사유(12/18 할당량 소진)를 옮긴다(agyText 는 12/13 에 같은 이유로 고쳤다 — lib/agy whyFromEnvelope).
    if (!d) { const w = whyFromEnvelope(j); if (LIMIT_RE.test(w)) LIMITED.agy = true; EYE_WHY.push(`agy: ${w}`); return null; }
    // 그림을 열지 않고 낸 판정은 '검사함' 이 아니다(사장님 10/15 "글 설명만으로 판정 금지", lib/agy-viewed).
    //   null 을 돌려 아래 API 경로(그림을 inline_data 로 붙인다)로 넘긴다.
    const seen = viewedImages(j.conversation_id, names);
    if (!seen || seen.missing.length) {
      EYE_WHY.push(seen ? `agy 가 그림을 안 열고 답함(${seen.missing.length}/${names.length}장)` : 'agy 가 그림을 열었는지 확인 불가(대화 기록 없음)');
      return null;
    }
    return { ok: d.ok !== false, checked: true, issues: Array.isArray(d.issues) ? d.issues.map(String) : [],
      readable: true, notes: String(d.notes ?? ''), model: `agy:${model}` };
  } catch (e) { EYE_WHY.push(`agy 응답 파싱 실패: ${String(e.message).slice(0, 50)}`); return null; }
}

// ── Claude(sonnet) 대체 경로 (2026-12-18) ─────────────────────────────────────
//   claude -p 는 --model sonnet 만. 도구는 Read 하나(--tools Read), MCP·세션 기록 없음, 프레임만 든 임시 폴더에서.
//   그림을 **실제로 열었는지**는 stream-json 의 Read 도구 호출로 센다 — 한 장이라도 안 열었으면 판정을 버린다
//   (agy 쪽 viewedImages 와 같은 규율, 사장님 10/15 "글 설명만으로 판정 금지").
const EYE_SCHEMA = JSON.stringify({ type: 'object',
  properties: { ok: { type: 'boolean' }, issues: { type: 'array', items: { type: 'string' } }, notes: { type: 'string' } },
  required: ['ok', 'issues', 'notes'] });
export const EYE_CLAUDE_ARGS = ['-p', '--model', 'sonnet', '--tools', 'Read', '--allowedTools', 'Read', '--strict-mcp-config',
  '--no-session-persistence', '--disable-slash-commands', '--max-turns', '24', '--output-format', 'stream-json', '--verbose',
  '--json-schema', EYE_SCHEMA];

/**
 * claude stream-json 출력 → { v } 또는 { why }. 순수 함수(video-eye-claude.test [1]).
 * @param {string} stdout  한 줄에 JSON 하나
 * @param {string[]} names 열어야 할 프레임 파일 이름
 */
export function parseClaudeEye(stdout, names, { text = false } = {}) {
  const opened = new Set(); const byId = new Map();
  let fin = null;
  for (const line of String(stdout ?? '').split('\n')) {
    let j = null; try { j = JSON.parse(line); } catch { continue; }
    if (j?.type === 'assistant') {
      for (const c of j.message?.content ?? []) {
        if (c?.type === 'tool_use' && c.name === 'Read' && c.input?.file_path) { const f = String(c.input.file_path).split('/').pop(); opened.add(f); byId.set(c.id, f); }
      }
    } else if (j?.type === 'user') {   // 열기에 실패한 파일은 안 연 것이다(다시 열어 성공하면 그 뒤에 더해진다)
      const cs = Array.isArray(j.message?.content) ? j.message.content : [];
      for (const c of cs) if (c?.type === 'tool_result' && c.is_error && byId.has(c.tool_use_id)) opened.delete(byId.get(c.tool_use_id));
    } else if (j?.type === 'result') fin = j;
  }
  if (!fin) return { why: '결과 줄 없음' };   // 한도 문구가 stderr 로만 올 때는 claudeInspect 가 본다
  if (fin.is_error || fin.subtype !== 'success') {
    const text = typeof fin.result === 'string' ? fin.result : '';
    if (LIMIT_RE.test(text)) return { why: `사용 한도(${text.replace(/\s+/g, ' ').slice(0, 60)})`, limited: true };
    return { why: `오류로 끝남(${fin.subtype ?? 'is_error'}${text ? ` · ${text.replace(/\s+/g, ' ').slice(0, 60)}` : ''})` };
  }
  const missing = names.filter((n) => !opened.has(n));
  if (missing.length) return { why: `그림을 안 열고 답함(${missing.length}/${names.length}장)` };
  if (text) return { text: String(fin.result ?? '') };   // 사진·뉴스 대조(lib/photo-story)는 답 글을 직접 읽는다
  const v = fin.structured_output;
  if (!v || typeof v !== 'object' || typeof v.ok !== 'boolean') return { why: '판정 JSON 없음' };
  return { v };
}

/** 폴더 안 그림을 모두 열어 보고 답한 글 → { text } 또는 { why }. 한 장이라도 안 열었으면 버린다. */
export function claudeLook(dir, names, prompt, timeoutMs = 300_000) {
  const exe = claudeBin(); if (!exe) return { why: 'claude 실행파일 없음' };
  const env = { ...process.env }; delete env.CLAUDECODE; delete env.CLAUDE_CODE_ENTRYPOINT;
  const args = EYE_CLAUDE_ARGS.slice(0, EYE_CLAUDE_ARGS.indexOf('--json-schema'));
  const r = spawnSync(exe, args, { cwd: dir, env, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024,
    input: `${prompt}\n\n볼 파일(**모두 Read 로 열어라**): ${names.join(', ')}` });
  if (r.error) return { why: `claude 실행 실패(${r.error.code ?? r.error.message})` };
  const p = parseClaudeEye(r.stdout, names, { text: true });
  return p.why ? { why: `claude: ${p.why}` } : p;
}

function claudeInspect(frames, prompt, timeoutMs) {
  if (process.env.EYE_CLAUDE === '0') { EYE_WHY.push('EYE_CLAUDE=0 — Claude 대체 끔'); return null; }
  const exe = claudeBin();
  if (!exe) { EYE_WHY.push('claude 실행파일 없음'); return null; }
  const dir = mkdtempSync(join(tmpdir(), 'claude-eye-'));
  try {
    const names = frames.map((f, i) => {
      const n = `frame${i}_${f.at}s.jpg`;
      copyFileSync(f.file, join(dir, n));
      return n;
    });
    const env = { ...process.env }; delete env.CLAUDECODE; delete env.CLAUDE_CODE_ENTRYPOINT;
    const r = spawnSync(exe, EYE_CLAUDE_ARGS, { cwd: dir, env, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL',
      maxBuffer: 16 * 1024 * 1024, input: `${prompt}\n\n볼 파일(시간 순, **모두 Read 로 열어라**): ${names.join(', ')}` });
    if (r.error) { EYE_WHY.push(`claude 실행 실패(${r.error.code ?? r.error.message})`); return null; }
    const p = parseClaudeEye(r.stdout, names);
    if (p.why) {
      if (p.limited || (!r.stdout?.trim() && LIMIT_RE.test(r.stderr ?? ''))) LIMITED.claude = true;
      EYE_WHY.push(`claude: ${p.why}${r.status ? ` · 종료코드 ${r.status}` : ''}${LIMITED.claude && !p.limited ? ' · 사용 한도' : ''}`); return null;
    }
    return { ok: p.v.ok !== false, checked: true, issues: Array.isArray(p.v.issues) ? p.v.issues.map(String) : [],
      readable: true, notes: String(p.v.notes ?? ''), model: 'claude:sonnet' };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const SCHEMA_HINT = `아래 JSON 하나만 출력하라(설명·코드펜스 금지):
{"ok":true|false,"issues":["..."],"readable":true|false,"notes":"한 줄"}
issues 에는 **눈에 보이는 결함만** 적어라. 없으면 빈 배열.`;

/** 눈검증 프롬프트(검사 종류·보여야 할 것). 시험에서 직접 본다(video-eye-reserved.test). */
export function eyePrompt(opt = {}) {
  const what = opt.kind === 'ad' ? '세로 광고 영상' : opt.kind === 'thumb' ? '쇼츠 썸네일' : '세로 뉴스 쇼츠';
  const expect = (opt.expect ?? []).length
    ? `\n이 화면에는 다음이 보여야 한다: ${opt.expect.join(' · ')}. 안 보이면 issues 에 적어라.` : '';
  // 12/20: 쇼츠 아래쪽 비운 검정(폰 유튜브 글자 자리)을 '빈 화면'으로 3번 경고했다 — 잣대에 그 자리를 알려 준다. 썸네일·광고엔 유튜브 글자가 안 덮인다.
  const uiReserved = opt.kind !== 'thumb' && opt.kind !== 'ad'
    ? `\n화면 아래 ${Math.round(UI_RESERVED_FROM / 1920 * 100)}% 지점 아래의 검은 자리는 폰에서 유튜브 채널명·제목·구독 버튼이 덮는 곳이라 일부러 비워 둔 것이다 — 비었다고 적지 마라. 그 위(훅 띠·사진·자막)가 비면 적어라.\n영상 맨 끝 몇 초의 광고 카드(우리 앱·사이트 광고 화면)는 일부러 붙인 끝 카드다 — 뉴스와 무관하다고 적지 말고, 결말은 그 앞 장면에서 판단하라.` : '';
  return `너는 영상 품질 검수자다. 아래는 ${what}에서 시간 순으로 뽑은 프레임이다.
다음을 확인하라 — 글자가 잘리거나 화면 밖으로 나갔는가 · 글자가 서로 겹쳤는가 ·
화면이 거의 검거나 비었는가 · 글자가 너무 작아 안 읽히는가 · 깨진 문자(□ � 등)가 있는가 ·
사진과 글자가 겹쳐 안 읽히는가.${expect}${uiReserved}
**우리가 얹은 글자만** 본다 — 검은 띠 위의 훅(흰색·노랑), 아래 띠의 형광 연두 캡션, 배지·브랜드·주소.
사진이나 영상 **안에 원래 박혀 있던 글자**(방송사 자막, 기사 사진 속 문구, 화면 속 이메일 본문)는
**잘려 보여도 정상이다** — 우리가 소재를 띠 크기에 맞춰 잘라 쓰기 때문이다. 그걸 문제로 적지 마라.
2026-09-19 실측: 사진 속 방송 자막이 잘린 것을 우리 자막이 잘렸다고 보고한 오탐이 있었다.
우리 캡션인지 아닌지 헷갈리면 **색으로 가른다** — 우리 캡션은 형광 연두(#b6ff3b), 훅은 흰색/노랑이다.
그 색이 아니면 소재 안의 글자다.
"보기 좋다/나쁘다" 같은 취향도 적지 마라. 눈에 보이는 결함만 적어라.
${SCHEMA_HINT}`;
}

/**
 * 프레임들을 보고 판정한다.
 * @param {{at:number,file:string}[]} frames
 * @param {{kind?:string, expect?:string[], model?:string, timeoutMs?:number}} opt
 * @returns {Promise<{ok:boolean, issues:string[], readable:boolean, notes:string, model:string, raw?:string}>}
 */
export async function inspectFrames(frames, opt = {}) {
  // checked=false 는 "검사를 못 했다" 는 뜻이다. ok=true 와 뜻이 다르다 —
  //   구분하지 않으면 과부하(503)로 못 본 것이 "이상 없음" 으로 보고된다(2026-09-19 실제로 그랬다).
  // 2026-12-07: Gemini API 키 경로를 없앴다 — 눈검증은 agy 만 쓴다(키가 없어도 돈다).
  // 12/19: 사유는 이번 검사 것만 — 모듈 배열이 쌓여 앞 편(·썸네일) 사유가 다음 편 notes 에 붙었다(video-eye-claude.test [7b]).
  EYE_WHY.length = 0; LIMITED.agy = false; LIMITED.claude = false;
  const prompt = eyePrompt(opt);

  // Ultra 계정이 붙어 있으면 3 Pro 로 본다. 실패하면 조용히 API(2.5-flash)로 내려간다.
  if (process.env.EYE_BACKEND === 'api') EYE_WHY.push('EYE_BACKEND=api 지정 — API 경로는 12/07 에 없앴다, agy 안 씀');
  else if (!agyAvailable()) EYE_WHY.push('agy 없음/미로그인');
  if (process.env.EYE_BACKEND !== 'api' && agyAvailable()) {
    const viaAgy = agyInspect(frames, prompt, defaultEyeModel(), opt.timeoutMs ?? 300000);
    if (viaAgy) return viaAgy;
  }
  // 2026-12-07 사장님 지시: Gemini API 키로 TTS 아닌 모델을 부르지 않는다(키는 TTS 전용, 그 밖은 agy).
  //   예전엔 agy 가 못 보면 API(2.5-flash)로 내려갔다 — 9/19~11/28 16번.
  // 2026-12-18: agy 가 못 보면 Claude(sonnet)가 본다. Claude 도 못 보면 '검사 못 함'.
  const viaClaude = claudeInspect(frames, prompt, opt.timeoutMs ?? 300000);
  if (viaClaude) return viaClaude;
  const limited = LIMITED.agy && LIMITED.claude;
  return { ok: true, checked: false, limited, issues: [], readable: true, model: 'none', notes: `검사 못 함${limited ? '(한도)' : ''} — agy·Claude 로 못 봄${EYE_WHY.length ? ` · ${EYE_WHY.join(' · ')}` : ''}` };
}

/**
 * 발행을 멈출 사유 — 눈검증이 **판정을 못 냈을 때만**(agy·Claude 둘 다 못 봄, 또는 검사 자체가 오류로 null).
 *   2026-12-18 Mac mini2: 그런 편은 내보내지 말고 예비 다음 편으로(예비 124h). 결함을 본 판정(ok=false)은 전처럼 막지 않는다.
 * @returns {string|null}
 */
export function eyeHoldReason(eye) {
  if (eye && eye.checked !== false) return null;
  if (eye?.limited) return null;   // 12/19 사장님: 사용 한도로 못 본 편은 그냥 올린다(로그에 '판정 없음(한도)')
  return `눈검증 판정 없음(${String(eye?.notes ?? '검사 오류').replace(/\s+/g, ' ').slice(0, 80)})`;
}

/** 영상 하나를 통째로 검사한다. */
export async function inspectVideo(video, opt = {}) {
  const frames = grabFrames(video, opt.frames ?? 0, opt.durationSec, opt.at ?? []);
  const res = await inspectFrames(frames, opt);
  return { ...res, frames: frames.map((f) => f.at) };
}
