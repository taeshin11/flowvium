import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, realpath, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { assertNotCloudPath, decryptFile, loadKey } from './lib/backup-crypt.mjs';

const TAR_TIMEOUT_MS = 30 * 60 * 1000;

function expandHome(p) {
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return join(homedir(), p.slice(2));
  return p;
}

function runTar(args, timeoutMs = TAR_TIMEOUT_MS) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('tar', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    let timedOut = false;

    child.stderr.on('data', (chunk) => {
      if (stderr.length < 4096) {
        stderr += chunk.toString('utf8');
      }
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5000).unref();
    }, timeoutMs);
    timer.unref();

    child.on('error', (err) => {
      clearTimeout(timer);
      rejectPromise(new Error(`tar 실행 오류: ${err.code || err.message}`));
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        rejectPromise(new Error('tar 압축 해제 시간 초과'));
      } else if (code !== 0) {
        rejectPromise(new Error(`tar 종료 오류 (code=${code}, signal=${signal}): ${stderr.trim()}`));
      } else {
        resolvePromise();
      }
    });
  });
}

// 암호화 아카이브 복구 실행 (테스트용 옵션·의존성 주입 지원)
export async function runRestore(opts = {}, deps = {}) {
  const decryptFn = deps.decryptFile ?? decryptFile;
  const loadKeyFn = deps.loadKey ?? loadKey;
  const runTarFn = deps.runTar ?? runTar;
  const logFn = deps.log ?? ((msg) => console.log(msg));
  const logErrFn = deps.logErr ?? ((msg) => console.error(msg));

  const fvbArg = opts.fvbPath;
  const outDirArg = opts.outDir;
  const keyPathRaw = opts.keyPath ?? process.env.FLOWVIUM_BACKUP_KEY;

  if (!fvbArg || !outDirArg) {
    logErrFn('사용법: node scripts/restore-encrypted.mjs <file.fvb> <outDir>');
    return 1;
  }

  if (!keyPathRaw) {
    logErrFn('오류: FLOWVIUM_BACKUP_KEY 환경변수가 필요합니다');
    return 1;
  }

  const fvbPath = resolve(expandHome(fvbArg));
  const outDir = resolve(expandHome(outDirArg));
  const keyPath = resolve(expandHome(keyPathRaw));

  let key;
  let archivePath = null;
  try {
    // 복구 대상 폴더가 클라우드 동기화 폴더 내부인지 검사
    await assertNotCloudPath(outDir, '복구 대상 폴더');

    const srcStat = await stat(fvbPath);
    if (!srcStat.isFile()) {
      throw new Error('입력 경로가 파일이 아닙니다');
    }

    key = await loadKeyFn(keyPath);

    await mkdir(outDir, { recursive: true, mode: 0o700 });
    await assertNotCloudPath(outDir, '복구 대상 폴더');
    await chmod(outDir, 0o700);

    // 기존 restored 폴더가 비어 있지 않거나 디렉터리가 아니면 병합 거부
    const restoredDir = join(outDir, 'restored');
    try {
      const st = await lstat(restoredDir);
      if (!st.isDirectory()) {
        throw new Error('복구 대상 restored 경로가 디렉터리가 아닙니다');
      }
      const existing = await readdir(restoredDir);
      if (existing.length > 0) {
        throw new Error('복구 대상 restored 폴더가 비어 있지 않습니다');
      }
      await chmod(restoredDir, 0o700);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        await mkdir(restoredDir, { mode: 0o700 });
        await chmod(restoredDir, 0o700);
      } else {
        throw err;
      }
    }
    await assertNotCloudPath(restoredDir, '복구 대상 폴더');

    // 복호화 임시 아카이브는 0600 고유 이름으로 생성 후 finally에서 반드시 제거
    archivePath = join(outDir, `.archive-${process.pid}-${randomBytes(6).toString('hex')}.tar.gz`);
    await decryptFn(fvbPath, archivePath, key);
    await chmod(archivePath, 0o600);
    await runTarFn(['-xzf', archivePath, '-C', restoredDir]);
    // GNU tar(리눅스)는 아카이브 '.' 의 권한을 대상 폴더에 덮어쓴다(bsdtar 는 안 함) — 비밀파일이 든 폴더라 다시 0700.
    await chmod(restoredDir, 0o700);
    // 12/07 이전 아카이브는 secrets/ 가 0755 로 들어 있다 — 옮겨 써도 남의 눈에 안 보이게 0700.
    await chmod(join(restoredDir, 'secrets'), 0o700).catch((e) => { if (e?.code !== 'ENOENT') throw e; });

    const entries = (await readdir(restoredDir)).sort();
    logFn(`복구 완료: ${restoredDir}`);
    for (const entry of entries) {
      logFn(`- ${entry}`);
    }
    return 0;
  } catch (err) {
    logErrFn(`복구 실패: ${err.message}`);
    return 1;
  } finally {
    if (key) key.fill(0);
    if (archivePath) {
      await rm(archivePath, { force: true }).catch(() => {});
    }
  }
}

async function main() {
  const [, , fvbArg, outDirArg] = process.argv;
  return runRestore({
    fvbPath: fvbArg,
    outDir: outDirArg,
    keyPath: process.env.FLOWVIUM_BACKUP_KEY,
  });
}

async function isEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    return (await realpath(process.argv[1])) === (await realpath(import.meta.filename));
  } catch {
    return resolve(process.argv[1]) === resolve(import.meta.filename);
  }
}

if (await isEntrypoint()) {
  process.exitCode = await main();
}
