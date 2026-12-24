/**
 * claude-text.mjs — agy 가 막힌 날 Claude(sonnet)가 짧은 글을 대신 쓴다. (2026-12-13)
 *
 * 왜: 사장님 12/11 "항상 클로드가 fallback으로 대기해" — agy 할당량 소진(429)·느림·실패면 리셋을 기다리지 않는다.
 *   12/11 14:10~12/13 07시 agy 할당량 소진으로 뉴스 쇼츠 대본 16회가 전부 실패했다.
 * 규칙: claude -p 는 --model sonnet 만. 도구를 아예 주지 않고(--tools "") MCP 도 띄우지 않는다(--strict-mcp-config),
 *   세션을 디스크에 남기지 않는다. 프롬프트는 stdin 으로(맨 앞 '-'·긴 글에서 인자 해석이 깨지지 않게).
 *   점수·관문 판정에는 쓰지 않는다 — 관문은 서로 다른 AI 계열 둘이 필요하다(Claude 하나로 통과 금지).
 */
import { spawn, spawnSync } from 'child_process';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { join } from 'path';

let _why = null;
export function claudeLastWhy() { return _why; }

export function claudeBin() {
  return [process.env.CLAUDE_BIN, join(homedir(), '.local/bin/claude'), '/usr/local/bin/claude', '/opt/homebrew/bin/claude']
    .find((p) => p && existsSync(p)) || null;
}

export const CLAUDE_TEXT_ARGS = ['-p', '--model', 'sonnet', '--max-turns', '1', '--output-format', 'json',
  '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands'];

const ANSI = /\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;   // CSI·OSC(창 제목)
const one = (s, n = 120) => String(s ?? '').replace(ANSI, '').replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * spawnSync 결과 → { text } 또는 { why }. 순수 함수(agy-chain.test [10]).
 * @param {{status:number|null, signal?:string|null, stdout?:string, stderr?:string, error?:any}} r
 */
export function parseClaudeRun(r, timeoutMs = 0) {
  if (r.error?.code === 'ETIMEDOUT') return { why: `시간초과 ${Math.round(timeoutMs / 1000)}초` };
  if (r.error) return { why: `실행 실패 ${r.error.code ?? ''} ${one(r.error.message, 80)}`.trim() };
  if (r.signal) return { why: `신호 ${r.signal}로 끝남` };
  const raw = String(r.stdout ?? '').replace(ANSI, '').trim();
  let j = null; try { j = JSON.parse(raw); } catch { /* 아래 */ }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { why: `종료코드 ${r.status} ${one(r.stderr) || one(raw)}`.trim() };
  const errs = Array.isArray(j.errors) ? j.errors.map((e) => (typeof e === 'string' ? e : e?.message ?? JSON.stringify(e))).join('; ') : '';
  if (j.is_error || (j.subtype && j.subtype !== 'success')) return { why: `claude 오류: ${one(j.result) || one(errs) || j.subtype || '이유 없음'}` };
  if (r.status !== 0) return { why: `종료코드 ${r.status} ${one(r.stderr) || one(errs)}`.trim() };
  const t = typeof j.result === 'string' ? j.result.trim() : '';
  return t ? { text: t } : { why: 'claude 빈 답' };
}

/** @returns {string|null} */
export function claudeText(prompt, opt = {}) {
  _why = null;
  const exe = claudeBin();   // agy 가 아니라 claude 다 — agy 실행은 lib/agy-run 한 곳에서만(agy-run.test [11])
  if (!exe) { _why = 'claude 실행파일 없음'; return null; }
  const t0 = Number(opt.timeoutMs);   // 0 은 spawnSync 에서 '무한', 소수·무한대는 RangeError
  const timeout = Number.isFinite(t0) && t0 > 0 ? Math.min(Math.ceil(t0), 0x7fffffff) : 240_000;
  const env = { ...process.env }; delete env.CLAUDECODE; delete env.CLAUDE_CODE_ENTRYPOINT;
  let dir = null;
  try {
    dir = mkdtempSync(join(tmpdir(), 'claude-t-'));
    const r = spawnSync(exe, CLAUDE_TEXT_ARGS, { cwd: dir, env, input: String(prompt), encoding: 'utf8', timeout,
      killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 });
    const p = parseClaudeRun(r, timeout);
    if (p.text) return p.text;
    _why = p.why; return null;
  } catch (e) { _why = `예외 ${one(e?.message, 80)}`; return null; }
  finally { if (dir) try { rmSync(dir, { recursive: true, force: true }); } catch { /* 비치명 */ } }
}

/**
 * 기다리는 동안 프로세스를 멈추지 않는 판 — 보고서처럼 여러 호출이 함께 도는 곳용. 2026-12-24.
 *   (claudeText 는 spawnSync 라 한 호출이 끝날 때까지 다른 호출의 시간 제한·연결까지 멈춘다.)
 * @returns {Promise<{ text?: string, why?: string }>}
 */
export function claudeTextAsync(prompt, opt = {}) {
  const exe = claudeBin();
  if (!exe) return Promise.resolve({ why: 'claude 실행파일 없음' });
  const t0 = Number(opt.timeoutMs);
  const timeout = Number.isFinite(t0) && t0 > 0 ? Math.min(Math.ceil(t0), 0x7fffffff) : 240_000;
  const env = { ...process.env }; delete env.CLAUDECODE; delete env.CLAUDE_CODE_ENTRYPOINT;
  const dir = mkdtempSync(join(tmpdir(), 'claude-t-'));
  return new Promise((done) => {
    let stdout = '', stderr = '', timedOut = false, ended = false;
    const end = (r) => {
      if (ended) return; ended = true; clearTimeout(timer);
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* 비치명 */ }
      done(parseClaudeRun(timedOut ? { error: { code: 'ETIMEDOUT' } } : { ...r, stdout, stderr }, timeout));
    };
    const p = spawn(exe, CLAUDE_TEXT_ARGS, { cwd: dir, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { timedOut = true; p.kill('SIGKILL'); }, timeout);
    p.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
    p.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
    p.on('error', (error) => end({ error }));
    p.on('close', (status, signal) => end({ status, signal }));
    p.stdin.on('error', () => { /* 먼저 끝난 프로세스 — 이유는 close 가 준다 */ });
    p.stdin.end(String(prompt));
  });
}
