import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  chmod,
  copyFile,
  link,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  unlink,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  archiveName,
  assertNotCloudPath,
  decryptFile,
  encryptFile,
  isPathInside,
  loadKey,
  resolveRealPath,
  retentionToDelete,
} from './lib/backup-crypt.mjs';

// 유지보수자가 채울 ROOT 기준 선택적 비밀 파일 목록
export const SECRET_FILES = ['.env.local', '.cf-tunnel-token'];   // 비밀 파일 — 암호화된 묶음 안에만 들어간다

const ROOT = resolve(import.meta.dirname, '..');
const TAR_TIMEOUT_MS = 30 * 60 * 1000;
const EXCLUDED_REPORT_EXTS = new Set(['.mp4', '.wav', '.mov']);

function log(msg) {
  console.log(`[enc-backup ${new Date().toISOString()}] ${msg}`);
}

function logErr(msg) {
  console.error(`[enc-backup ${new Date().toISOString()}] ${msg}`);
}

function expandHome(p) {
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return join(homedir(), p.slice(2));
  return p;
}

async function statOrNull(p) {
  try {
    return await stat(p);
  } catch {
    return null;
  }
}

async function linkOrCopy(src, dst) {
  await mkdir(dirname(dst), { recursive: true });
  try {
    await link(src, dst);
  } catch {
    await copyFile(src, dst);
  }
}

// 디렉터리 재귀 복사/하드링크 (지정 확장자 제외)
async function copyDirFiltered(srcDir, dstDir, excludeExts = null) {
  await mkdir(dstDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirFiltered(srcPath, dstPath, excludeExts);
    } else if (entry.isFile()) {
      if (excludeExts && excludeExts.has(extname(entry.name).toLowerCase())) {
        continue;
      }
      await linkOrCopy(srcPath, dstPath);
    }
  }
}

async function sha256File(filePath) {
  const hash = createHash('sha256');
  const stream = createReadStream(filePath, { highWaterMark: 256 * 1024 });
  for await (const chunk of stream) {
    hash.update(chunk);
  }
  return hash.digest('hex');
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
        rejectPromise(new Error('tar 실행 시간 초과 (30분)'));
      } else if (code !== 0) {
        rejectPromise(new Error(`tar 종료 오류 (code=${code}, signal=${signal}): ${stderr.trim()}`));
      } else {
        resolvePromise();
      }
    });
  });
}

// 암호화 백업 실행 (테스트용 옵션·의존성 주입 지원)
export async function runBackup(opts = {}, deps = {}) {
  const encryptFn = deps.encryptFile ?? encryptFile;
  const decryptFn = deps.decryptFile ?? decryptFile;
  const loadKeyFn = deps.loadKey ?? loadKey;
  const runTarFn = deps.runTar ?? runTar;
  const logFn = deps.log ?? log;
  const logErrFn = deps.logErr ?? logErr;

  const encDirRaw = opts.encDir ?? process.env.FLOWVIUM_ENC_BACKUP_DIR;
  const keyPathRaw = opts.keyPath ?? process.env.FLOWVIUM_BACKUP_KEY;
  const localDirRaw = opts.localDir ?? (process.env.FLOWVIUM_BACKUP_LOCAL_DIR || join(homedir(), 'flowvium_backups'));
  const keepRaw = opts.keep ?? process.env.BACKUP_KEEP ?? '7';
  const rootDir = resolve(opts.rootDir ?? ROOT);
  const secretFiles = opts.secretFiles ?? SECRET_FILES;
  const tmpBaseRaw = opts.tmpBaseDir ?? tmpdir();

  if (!encDirRaw || !keyPathRaw) {
    logErrFn('필수 환경변수 누락: FLOWVIUM_ENC_BACKUP_DIR 및 FLOWVIUM_BACKUP_KEY 필요');
    return 1;
  }

  const keep = typeof keepRaw === 'number' ? keepRaw : Number.parseInt(String(keepRaw), 10);
  if (!Number.isInteger(keep) || keep < 1) {
    logErrFn(`잘못된 BACKUP_KEEP 값: ${keepRaw}`);
    return 1;
  }

  const encDir = resolve(expandHome(encDirRaw));
  const keyPath = resolve(expandHome(keyPathRaw));
  const localDir = resolve(expandHome(localDirRaw));
  const tmpBaseDir = resolve(expandHome(tmpBaseRaw));
  const today = opts.today ?? new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const dbName = `flowvium-${today}.db`;
  const dbSrc = join(localDir, dbName);

  const encDirStat = await statOrNull(encDir);
  if (!encDirStat || !encDirStat.isDirectory()) {
    logErrFn(`암호화 백업 대상 폴더를 찾을 수 없습니다: ${encDir}`);
    return 1;
  }

  let key;
  let workDir;
  let stagingEncPath = null;

  try {
    // 임시 폴더 및 키 경로 보안 검증 (클라우드·encDir·ROOT 격리)
    await assertNotCloudPath(tmpBaseDir, '임시 폴더');
    const realKeyPath = await assertNotCloudPath(keyPath, '키 파일');
    const realEncDir = await resolveRealPath(encDir);
    const realRootDir = await resolveRealPath(rootDir);

    if (isPathInside(realKeyPath, realEncDir)) {
      logErrFn('키 파일은 암호화 백업 폴더(encDir) 내부에 둘 수 없습니다');
      return 1;
    }
    if (isPathInside(realKeyPath, realRootDir)) {
      logErrFn('키 파일은 백업 대상 프로젝트(ROOT) 내부에 둘 수 없습니다');
      return 1;
    }

    const dbStat = await statOrNull(dbSrc);
    if (!dbStat || !dbStat.isFile()) {
      logErrFn(`필수 일일 DB 백업이 없습니다: ${dbSrc}`);
      return 1;
    }

    try {
      key = await loadKeyFn(keyPath);
    } catch (err) {
      logErrFn(`키 로드 실패: ${err.message}`);
      return 1;
    }

    workDir = await mkdtemp(join(tmpBaseDir, 'flowvium-enc-'));
    await chmod(workDir, 0o700);
    await assertNotCloudPath(workDir, '임시 작업 폴더');

    const stagingDir = join(workDir, 'staging');
    await Promise.all([
      mkdir(join(stagingDir, 'db'), { recursive: true }),
      mkdir(join(stagingDir, 'secrets'), { recursive: true }),
      mkdir(join(stagingDir, 'docs'), { recursive: true }),
      mkdir(join(stagingDir, 'research_history'), { recursive: true }),
      mkdir(join(stagingDir, 'reports'), { recursive: true }),
    ]);
    // 아카이브 맨 위('.')와 secrets/ 는 0700 — GNU tar 는 풀 때 이 권한을 대상 폴더에 그대로 입힌다.
    await chmod(stagingDir, 0o700);
    await chmod(join(stagingDir, 'secrets'), 0o700);

    // 1. 필수 DB 복사/하드링크
    await linkOrCopy(dbSrc, join(stagingDir, 'db', dbName));

    // 2. 선택적 비밀 파일 복사 (ROOT 내부 상대 경로만 허용, 중첩 경로 지원)
    for (const rel of secretFiles) {
      const src = resolve(rootDir, rel);
      const safeRel = relative(rootDir, src);
      if (!safeRel || safeRel === '..' || safeRel.startsWith(`..${sep}`) || isAbsolute(safeRel)) {
        logErrFn(`경고: ROOT 외부 비밀 파일 경로 무시됨: ${rel}`);
        continue;
      }
      const st = await statOrNull(src);
      if (!st || !st.isFile()) {
        logFn(`경고: 비밀 파일을 찾을 수 없어 건너뜁니다: ${safeRel}`);
        continue;
      }
      const dst = join(stagingDir, 'secrets', safeRel);
      await mkdir(dirname(dst), { recursive: true, mode: 0o700 });
      await copyFile(src, dst);
      await chmod(dst, 0o600);
    }

    // 3. 문서 및 프로필 복사
    const docItems = [
      [join(rootDir, 'HANDOFF.md'), 'HANDOFF.md'],
      [join(rootDir, 'CLAUDE.md'), 'CLAUDE.md'],
      [join(rootDir, 'data', 'company-profiles.json'), 'company-profiles.json'],
    ];
    for (const [src, name] of docItems) {
      const st = await statOrNull(src);
      if (st && st.isFile()) {
        await linkOrCopy(src, join(stagingDir, 'docs', name));
      }
    }

    // 4. research_history/ 및 reports/ (대용량 미디어 제외) 수집
    const researchSrc = join(rootDir, 'research_history');
    const researchStat = await statOrNull(researchSrc);
    if (researchStat && researchStat.isDirectory()) {
      await copyDirFiltered(researchSrc, join(stagingDir, 'research_history'));
    }

    const reportsSrc = join(rootDir, 'reports');
    const reportsStat = await statOrNull(reportsSrc);
    if (reportsStat && reportsStat.isDirectory()) {
      await copyDirFiltered(reportsSrc, join(stagingDir, 'reports'), EXCLUDED_REPORT_EXTS);
    }

    // 5. tar.gz 생성 및 스테이징 경로로 암호화 (ARCHIVE_RE 미일치)
    const tarPath = join(workDir, 'a.tar.gz');
    logFn(`아카이브 생성 시작 (date=${today})`);
    await runTarFn(['-czf', tarPath, '-C', stagingDir, '.']);
    await chmod(tarPath, 0o600);

    const outName = archiveName(today);
    const dstPath = join(encDir, outName);
    stagingEncPath = join(encDir, `.staging-${outName}.${process.pid}.${randomBytes(6).toString('hex')}`);

    const { bytes } = await encryptFn(tarPath, stagingEncPath, key);
    logFn(`스테이징 암호화 완료: ${outName} (${bytes} bytes)`);

    // 6. 복호화 무결성 검증 (실패 시 스테이징 삭제·기존 백업 보존 후 exit 2)
    const verifyPath = join(workDir, 'verify.tar.gz');
    try {
      const origHash = await sha256File(tarPath);
      await decryptFn(stagingEncPath, verifyPath, key);
      const decHash = await sha256File(verifyPath);
      if (origHash !== decHash) {
        logErrFn(`VERIFY FAIL: SHA-256 불일치 (${outName})`);
        await rm(stagingEncPath, { force: true }).catch(() => {});
        stagingEncPath = null;
        return 2;
      }
      logFn(`VERIFY OK: ${outName} (sha256=${origHash.slice(0, 16)}...)`);
    } catch (err) {
      logErrFn(`VERIFY FAIL: ${err.message}`);
      await rm(stagingEncPath, { force: true }).catch(() => {});
      stagingEncPath = null;
      return 2;
    }

    // 검증 통과 후에만 정규 아카이브 경로로 원자적 교체
    await rename(stagingEncPath, dstPath);
    stagingEncPath = null;

    // 7. 보존 정책 적용 (정규 파일만 삭제)
    const dirEntries = await readdir(encDir);
    const expired = retentionToDelete(dirEntries, keep);
    for (const name of expired) {
      await unlink(join(encDir, name));
      logFn(`만료 백업 삭제: ${name}`);
    }

    logFn(`백업 작업 완료 (보존=${keep}, 삭제=${expired.length})`);
    return 0;
  } catch (err) {
    logErrFn(`백업 실패: ${err.message}`);
    return 1;
  } finally {
    if (key) key.fill(0);
    if (stagingEncPath) {
      await rm(stagingEncPath, { force: true }).catch(() => {});
    }
    if (workDir) {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

async function main() {
  return runBackup();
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
