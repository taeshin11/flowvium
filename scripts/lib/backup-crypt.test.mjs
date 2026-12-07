import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBackup } from '../backup-encrypted.mjs';
import { runRestore } from '../restore-encrypted.mjs';
import {
  MAGIC,
  archiveName,
  assertNotCloudPath,
  decryptFile,
  encryptFile,
  ensureKey,
  isCloudPath,
  loadKey,
  retentionToDelete,
} from './backup-crypt.mjs';

async function sha256(filePath) {
  const data = await readFile(filePath);
  return createHash('sha256').update(data).digest('hex');
}

async function exists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function hasPartFiles(dir) {
  const entries = await readdir(dir);
  return entries.some((name) => name.includes('.part'));
}

const workDir = await mkdtemp(join(tmpdir(), 'fvb-crypt-test-'));

try {
  // 1. 3MB 랜덤 파일 암복호화 왕복 일치 및 출력 권한 0600 확인
  const plainPath = join(workDir, 'plain.bin');
  const encPath = join(workDir, 'plain.bin.fvb');
  const decPath = join(workDir, 'plain.dec.bin');
  const secretKeyText = 'SUPER_SECRET_KEY_BYTES_012345678';
  const key = Buffer.from(secretKeyText, 'utf8');
  const keyHex = key.toString('hex');

  assert.equal(MAGIC, 'FVB1');
  assert.equal(key.length, 32);

  await writeFile(plainPath, randomBytes(3 * 1024 * 1024));
  const origHash = await sha256(plainPath);

  const encRes = await encryptFile(plainPath, encPath, key);
  assert.equal(encRes.bytes, 4 + 12 + 3 * 1024 * 1024 + 16);
  assert.equal((await stat(encPath)).mode & 0o777, 0o600);
  assert.equal(await hasPartFiles(workDir), false);

  await decryptFile(encPath, decPath, key);
  assert.equal((await stat(decPath)).mode & 0o777, 0o600);
  assert.equal(await hasPartFiles(workDir), false);
  assert.equal(await sha256(decPath), origHash);

  // 2. 잘못된 키 복호화 실패 및 출력/.part 미생성 확인
  const wrongKeyText = 'WRONG_SECRET_KEY_BYTES_987654321';
  const wrongKey = Buffer.from(wrongKeyText, 'utf8');
  const wrongKeyHex = wrongKey.toString('hex');
  const badKeyOut = join(workDir, 'bad-key.out');

  await assert.rejects(
    () => decryptFile(encPath, badKeyOut, wrongKey),
    (err) => {
      assert.match(err.message, /복호화 실패: 인증 실패/);
      assert.equal(err.code, undefined);
      assert.equal(err.message.includes(wrongKeyText), false);
      assert.equal(err.message.includes(wrongKeyHex), false);
      return true;
    },
  );
  assert.equal(await exists(badKeyOut), false);
  assert.equal(await hasPartFiles(workDir), false);

  // 3. 암호문 1바이트 변조 실패 확인
  const tamperedPath = join(workDir, 'tampered.fvb');
  const tamperedBuf = await readFile(encPath);
  tamperedBuf[16 + 1024] ^= 0x01;
  await writeFile(tamperedPath, tamperedBuf);

  const tamperedOut = join(workDir, 'tampered.out');
  await assert.rejects(
    () => decryptFile(tamperedPath, tamperedOut, key),
    (err) => {
      assert.match(err.message, /복호화 실패: 인증 실패/);
      assert.equal(err.message.includes(secretKeyText), false);
      assert.equal(err.message.includes(keyHex), false);
      return true;
    },
  );
  assert.equal(await exists(tamperedOut), false);
  assert.equal(await hasPartFiles(workDir), false);

  // 4. 헤더 변조 실패 확인 (MAGIC+IV AAD 검증: IV 변조 및 빈 평문 헤더 변조)
  const ivTamperedPath = join(workDir, 'iv-tampered.fvb');
  const ivTamperedBuf = await readFile(encPath);
  ivTamperedBuf[4] ^= 0x01;
  await writeFile(ivTamperedPath, ivTamperedBuf);

  const ivTamperedOut = join(workDir, 'iv-tampered.out');
  await assert.rejects(
    () => decryptFile(ivTamperedPath, ivTamperedOut, key),
    /복호화 실패: 인증 실패/,
  );
  assert.equal(await exists(ivTamperedOut), false);
  assert.equal(await hasPartFiles(workDir), false);

  const emptyPlain = join(workDir, 'empty.bin');
  const emptyEnc = join(workDir, 'empty.bin.fvb');
  const emptyDec = join(workDir, 'empty.dec');
  await writeFile(emptyPlain, Buffer.alloc(0));
  await encryptFile(emptyPlain, emptyEnc, key);
  const emptyDecRes = await decryptFile(emptyEnc, emptyDec, key);
  assert.equal(emptyDecRes.bytes, 0);

  const emptyHeaderTampered = join(workDir, 'empty-hdr-tampered.fvb');
  const emptyBuf = await readFile(emptyEnc);
  emptyBuf[5] ^= 0x80;
  await writeFile(emptyHeaderTampered, emptyBuf);
  await assert.rejects(
    () => decryptFile(emptyHeaderTampered, join(workDir, 'empty-bad.out'), key),
    /복호화 실패: 인증 실패/,
  );

  // 5. 잘린 파일 및 잘못된 매직 헤더 실패 확인
  const truncMidPath = join(workDir, 'trunc-mid.fvb');
  await writeFile(truncMidPath, await readFile(encPath));
  await truncate(truncMidPath, 1024 * 1024);

  const truncMidOut = join(workDir, 'trunc-mid.out');
  await assert.rejects(
    () => decryptFile(truncMidPath, truncMidOut, key),
    /복호화 실패/,   // 중간에서 잘리면 길이로는 모른다 — 태그 인증에서 걸린다
  );
  assert.equal(await exists(truncMidOut), false);

  const truncTinyPath = join(workDir, 'trunc-tiny.fvb');
  await writeFile(truncTinyPath, (await readFile(encPath)).subarray(0, 20));
  const truncTinyOut = join(workDir, 'trunc-tiny.out');
  await assert.rejects(
    () => decryptFile(truncTinyPath, truncTinyOut, key),
    /복호화 실패: 파일이 잘렸습니다/,
  );
  assert.equal(await exists(truncTinyOut), false);

  const badMagicPath = join(workDir, 'bad-magic.fvb');
  const badMagicBuf = await readFile(encPath);
  badMagicBuf[0] = 0x58;
  await writeFile(badMagicPath, badMagicBuf);

  const badMagicOut = join(workDir, 'bad-magic.out');
  await assert.rejects(
    () => decryptFile(badMagicPath, badMagicOut, key),
    (err) => {
      assert.match(err.message, /복호화 실패: 잘못된 매직 헤더/);
      assert.equal(err.message.includes(secretKeyText), false);
      return true;
    },
  );
  assert.equal(await exists(badMagicOut), false);
  assert.equal(await hasPartFiles(workDir), false);

  // 6. I/O 오류 구분 (ENOENT) 및 동시 복호화 .part 충돌 방지 확인
  await assert.rejects(
    () => decryptFile(join(workDir, 'nonexistent.fvb'), join(workDir, 'enoent.out'), key),
    (err) => {
      assert.match(err.message, /복호화 실패: I\/O 오류 \(ENOENT\)/);
      assert.equal(err.code, 'ENOENT');
      return true;
    },
  );

  const concDst = join(workDir, 'concurrent.dec');
  await Promise.all([
    decryptFile(encPath, concDst, key),
    decryptFile(encPath, concDst, key),
    decryptFile(encPath, concDst, key),
  ]);
  assert.equal(await sha256(concDst), origHash);
  assert.equal((await stat(concDst)).mode & 0o777, 0o600);
  assert.equal(await hasPartFiles(workDir), false);

  // 7. loadKey 및 대소문자 무시 클라우드 경로 차단 검증
  const badModeKeyPath = join(workDir, 'mode644.key');
  await writeFile(badModeKeyPath, key, { mode: 0o644 });
  await chmod(badModeKeyPath, 0o644);
  await assert.rejects(
    () => loadKey(badModeKeyPath),
    (err) => {
      assert.equal(err.message.includes(secretKeyText), false);
      assert.equal(err.message.includes(keyHex), false);
      return true;
    },
  );

  const badLenKeyPath = join(workDir, 'badlen.key');
  const badLenSecret = 'TOO_SHORT_SECRET_VALUE';
  await writeFile(badLenKeyPath, badLenSecret, { mode: 0o600 });
  await chmod(badLenKeyPath, 0o600);
  await assert.rejects(
    () => loadKey(badLenKeyPath),
    (err) => {
      assert.equal(err.message.includes(badLenSecret), false);
      return true;
    },
  );

  const dropboxDir = join(workDir, 'Dropbox');
  await mkdir(dropboxDir, { recursive: true });
  const dropboxKeyPath = join(dropboxDir, 'leak.key');
  await writeFile(dropboxKeyPath, key, { mode: 0o600 });
  await chmod(dropboxKeyPath, 0o600);
  await assert.rejects(
    () => loadKey(dropboxKeyPath),
    (err) => {
      assert.equal(err.message.includes(secretKeyText), false);
      assert.equal(err.message.includes(keyHex), false);
      return true;
    },
  );

  assert.equal(isCloudPath('/Users/test/dropbox/a'), true);
  assert.equal(isCloudPath('/Users/test/Google Drive/a'), true);
  assert.equal(isCloudPath('/Users/test/google drive/a'), true);
  assert.equal(isCloudPath('/Users/test/OneDrive - Org/a'), true);
  assert.equal(isCloudPath('/Users/test/onedrive/a'), true);
  assert.equal(isCloudPath('/Users/test/Box/a'), true);
  assert.equal(isCloudPath('/Users/test/box/a'), true);
  assert.equal(isCloudPath('/Users/test/library/cloudstorage/x/a'), true);
  assert.equal(isCloudPath(join(homedir(), 'Desktop', 'a')), true);
  assert.equal(isCloudPath(join(homedir(), 'documents', 'a')), true);
  assert.equal(isCloudPath(join(workDir, 'safe-local', 'a.key')), false);
  await assert.rejects(() => assertNotCloudPath(join(workDir, 'google drive', 'missing', 'k')));
  await assert.rejects(() => assertNotCloudPath(join(workDir, 'OneDrive', 'missing', 'k')));
  await assert.rejects(() => assertNotCloudPath(join(workDir, 'Box', 'missing', 'k')));

  const hexKeyPath = join(workDir, 'hex.key');
  await writeFile(hexKeyPath, `${keyHex}\n`, { mode: 0o600 });
  await chmod(hexKeyPath, 0o600);
  const loadedHex = await loadKey(hexKeyPath);
  assert.equal(loadedHex.equals(key), true);

  // 8. ensureKey 생성 권한 0600, 기존 유효 키 유지, 기존 0644/잘못된 길이/디렉터리 거부
  const ensuredDir = join(workDir, 'keys-nested');
  const ensuredKeyPath = join(ensuredDir, 'backup.key');
  const first = await ensureKey(ensuredKeyPath);
  assert.deepEqual(first, { created: true });

  const keyStat = await stat(ensuredKeyPath);
  assert.equal(keyStat.mode & 0o777, 0o600);
  const firstBytes = await readFile(ensuredKeyPath);
  assert.equal(firstBytes.length, 32);

  const second = await ensureKey(ensuredKeyPath);
  assert.deepEqual(second, { created: false });
  const secondBytes = await readFile(ensuredKeyPath);
  assert.equal(secondBytes.equals(firstBytes), true);

  await assert.rejects(() => ensureKey(badModeKeyPath), /0600/);
  await assert.rejects(() => ensureKey(badLenKeyPath));
  const dirAsKey = join(workDir, 'dir-as-key');
  await mkdir(dirAsKey, { mode: 0o700 });
  await assert.rejects(() => ensureKey(dirAsKey));

  // 9. archiveName, retentionToDelete 및 잘못된 직접 키 비노출 확인
  assert.equal(archiveName('2026-12-07'), 'flowvium-2026-12-07.tar.gz.fvb');

  const sampleNames = [
    'flowvium-2026-12-01.tar.gz.fvb',
    'flowvium-2026-12-05.tar.gz.fvb',
    'flowvium-2026-12-02.tar.gz.fvb',
    'flowvium-2026-12-09.tar.gz.fvb',
    'flowvium-2026-12-03.tar.gz.fvb',
    'flowvium-2026-12-08.tar.gz.fvb',
    'flowvium-2026-12-04.tar.gz.fvb',
    'flowvium-2026-12-06.tar.gz.fvb',
    'flowvium-2026-12-07.tar.gz.fvb',
    'flowvium-2026-12-01.tar.gz.fvb.part',
    '.staging-flowvium-2026-12-10.tar.gz.fvb.123.abcdef',
    'notes.txt',
    '.DS_Store',
    'flowvium-latest.tar.gz.fvb',
  ];
  const toDelete = retentionToDelete(sampleNames, 7);
  assert.deepEqual(toDelete, [
    'flowvium-2026-12-01.tar.gz.fvb',
    'flowvium-2026-12-02.tar.gz.fvb',
  ]);

  const badDirectKeyText = 'DIRECT_INVALID_KEY_40_BYTES_0123456789AB';
  const badDirectKey = Buffer.from(badDirectKeyText, 'utf8');
  const directHandle = await open(join(workDir, 'dummy.in'), 'w');
  await directHandle.close();
  await assert.rejects(
    () => encryptFile(join(workDir, 'dummy.in'), join(workDir, 'dummy.out'), badDirectKey),
    (err) => {
      assert.equal(err.message.includes(badDirectKeyText), false);
      assert.equal(err.message.includes(badDirectKey.toString('hex')), false);
      return true;
    },
  );

  // 10. backup-encrypted 통합 테스트 (중첩 SECRET_FILES, 검증 실패 롤백, 키 격리, 클라우드 tmpdir 거부)
  const intDir = join(workDir, 'integration');
  const rootDir = join(intDir, 'project');
  const localDir = join(intDir, 'local-db');
  const encDir = join(intDir, 'enc-out');
  const keyDir = join(intDir, 'keys');
  const safeTmpDir = join(intDir, 'tmp-safe');
  await Promise.all([
    mkdir(join(rootDir, 'config', 'nested'), { recursive: true }),
    mkdir(join(rootDir, 'reports'), { recursive: true }),
    mkdir(localDir, { recursive: true }),
    mkdir(encDir, { recursive: true }),
    mkdir(keyDir, { recursive: true }),
    mkdir(safeTmpDir, { recursive: true }),
  ]);

  const intKeyPath = join(keyDir, 'backup.key');
  await ensureKey(intKeyPath);
  await writeFile(join(localDir, 'flowvium-2026-12-07.db'), 'SQLITE_DAY7');
  await writeFile(join(localDir, 'flowvium-2026-12-08.db'), 'SQLITE_DAY8');
  await writeFile(join(rootDir, 'config', 'nested', '.env'), 'NESTED_TOKEN=ok\n');
  await writeFile(join(rootDir, 'HANDOFF.md'), '# handoff\n');
  await writeFile(join(rootDir, 'reports', 'summary.txt'), 'ok');
  await writeFile(join(rootDir, 'reports', 'video.mp4'), 'excluded');

  const olderArchivePath = join(encDir, 'flowvium-2026-12-01.tar.gz.fvb');
  await writeFile(olderArchivePath, 'OLDER_VALID_ARCHIVE');

  const backupLogs = [];
  const silentErr = () => {};

  // 10a. 정상 백업 + 중첩 SECRET_FILES 복사 + 누락 비밀파일 경고
  const rcOk = await runBackup(
    {
      encDir,
      keyPath: intKeyPath,
      localDir,
      keep: 7,
      rootDir,
      secretFiles: ['config/nested/.env', 'missing/absent.env'],
      today: '2026-12-07',
      tmpBaseDir: safeTmpDir,
    },
    { log: (m) => backupLogs.push(m), logErr: silentErr },
  );
  assert.equal(rcOk, 0);
  assert.equal(backupLogs.some((m) => m.includes('missing/absent.env')), true);

  const day7ArchivePath = join(encDir, 'flowvium-2026-12-07.tar.gz.fvb');
  assert.equal(await exists(day7ArchivePath), true);
  const day7OrigHash = await sha256(day7ArchivePath);

  // 10b. 검증 실패 (SHA-256 불일치 주입): 새 아카이브 미생성, 스테이징 정리, 기존 오래된 아카이브 보존
  const rcVerifyMismatch = await runBackup(
    {
      encDir,
      keyPath: intKeyPath,
      localDir,
      keep: 1,
      rootDir,
      secretFiles: ['config/nested/.env'],
      today: '2026-12-08',
      tmpBaseDir: safeTmpDir,
    },
    {
      decryptFile: async (_src, dst) => {
        await writeFile(dst, Buffer.from('corrupted-verify-output'), { mode: 0o600 });
        return { bytes: 23 };
      },
      log: () => {},
      logErr: silentErr,
    },
  );
  assert.equal(rcVerifyMismatch, 2);
  assert.equal(await exists(join(encDir, 'flowvium-2026-12-08.tar.gz.fvb')), false);
  assert.equal(await exists(olderArchivePath), true);
  assert.deepEqual((await readdir(encDir)).sort(), [
    'flowvium-2026-12-01.tar.gz.fvb',
    'flowvium-2026-12-07.tar.gz.fvb',
  ]);

  // 10c. 당일 기존 백업이 있는 상태에서 검증 실패 시 기존 당일 백업 미손상 확인
  const rcVerifyThrow = await runBackup(
    {
      encDir,
      keyPath: intKeyPath,
      localDir,
      keep: 7,
      rootDir,
      secretFiles: ['config/nested/.env'],
      today: '2026-12-07',
      tmpBaseDir: safeTmpDir,
    },
    {
      decryptFile: async () => {
        throw new Error('주입된 복호화 실패');
      },
      log: () => {},
      logErr: silentErr,
    },
  );
  assert.equal(rcVerifyThrow, 2);
  assert.equal(await sha256(day7ArchivePath), day7OrigHash);
  assert.deepEqual((await readdir(encDir)).sort(), [
    'flowvium-2026-12-01.tar.gz.fvb',
    'flowvium-2026-12-07.tar.gz.fvb',
  ]);

  // 10d. encDir 내부 키, ROOT 내부 키, 클라우드 tmpdir 거부 확인
  const keyInsideEnc = join(encDir, 'misplaced.key');
  await ensureKey(keyInsideEnc);
  const rcKeyInEnc = await runBackup(
    {
      encDir,
      keyPath: keyInsideEnc,
      localDir,
      keep: 7,
      rootDir,
      secretFiles: [],
      today: '2026-12-08',
      tmpBaseDir: safeTmpDir,
    },
    { log: () => {}, logErr: silentErr },
  );
  assert.equal(rcKeyInEnc, 1);
  assert.equal(await exists(join(encDir, 'flowvium-2026-12-08.tar.gz.fvb')), false);
  await rm(keyInsideEnc, { force: true });

  const keyInsideRoot = join(rootDir, 'misplaced.key');
  await ensureKey(keyInsideRoot);
  const rcKeyInRoot = await runBackup(
    {
      encDir,
      keyPath: keyInsideRoot,
      localDir,
      keep: 7,
      rootDir,
      secretFiles: [],
      today: '2026-12-08',
      tmpBaseDir: safeTmpDir,
    },
    { log: () => {}, logErr: silentErr },
  );
  assert.equal(rcKeyInRoot, 1);
  await rm(keyInsideRoot, { force: true });

  const rcCloudTmp = await runBackup(
    {
      encDir,
      keyPath: intKeyPath,
      localDir,
      keep: 7,
      rootDir,
      secretFiles: [],
      today: '2026-12-08',
      tmpBaseDir: join(intDir, 'OneDrive', 'tmp'),
    },
    { log: () => {}, logErr: silentErr },
  );
  assert.equal(rcCloudTmp, 1);

  // 11. restore-encrypted 통합 테스트 (권한 0700 강화, archive 삭제, 비어있지 않은 restored 거부, 클라우드 outDir 거부)
  const restoreOut = join(intDir, 'restore-out');
  await mkdir(restoreOut, { recursive: true, mode: 0o755 });
  await chmod(restoreOut, 0o755);

  const rcRestoreOk = await runRestore(
    { fvbPath: day7ArchivePath, outDir: restoreOut, keyPath: intKeyPath },
    { log: () => {}, logErr: silentErr },
  );
  assert.equal(rcRestoreOk, 0);
  assert.equal((await stat(restoreOut)).mode & 0o777, 0o700);
  assert.equal((await stat(join(restoreOut, 'restored'))).mode & 0o777, 0o700);
  assert.equal(await exists(join(restoreOut, 'archive.tar.gz')), false);
  assert.deepEqual(await readdir(restoreOut), ['restored']);
  assert.equal(
    await readFile(join(restoreOut, 'restored', 'secrets', 'config', 'nested', '.env'), 'utf8'),
    'NESTED_TOKEN=ok\n',
  );
  assert.equal(await exists(join(restoreOut, 'restored', 'db', 'flowvium-2026-12-07.db')), true);
  assert.equal(await exists(join(restoreOut, 'restored', 'reports', 'summary.txt')), true);
  assert.equal(await exists(join(restoreOut, 'restored', 'reports', 'video.mp4')), false);

  // 11b. 비어 있지 않은 restored 폴더 거부
  const rcNonEmpty = await runRestore(
    { fvbPath: day7ArchivePath, outDir: restoreOut, keyPath: intKeyPath },
    { log: () => {}, logErr: silentErr },
  );
  assert.equal(rcNonEmpty, 1);
  assert.deepEqual(await readdir(restoreOut), ['restored']);

  // 11a2. 아카이브 자체에 맨 위('.')·secrets/ 가 0700 으로 들어 있어야 한다(GNU tar 는 이걸 대상에 입힌다).
  {
    const listTar = join(intDir, 'list.tar.gz');
    await decryptFile(day7ArchivePath, listTar, await loadKey(intKeyPath));
    const { execFileSync } = await import('node:child_process');
    const listing = execFileSync('tar', ['-tvzf', listTar], { encoding: 'utf8' }).split('\n');
    const modeOf = (name) => (listing.find((l) => new RegExp(`\\s(\\./)?${name}/?$`).test(l)) ?? '').slice(0, 10);
    assert.equal(modeOf('\\.'), 'drwx------');
    assert.equal(modeOf('secrets'), 'drwx------');
    assert.equal(await sha256(join(restoreOut, 'restored', 'secrets', 'config', 'nested', '.env')) !== '', true);
    await rm(listTar, { force: true });
  }
  {
    const st = await stat(join(restoreOut, 'restored', 'secrets'));
    assert.equal(st.mode & 0o777, 0o700);
  }

  // 11b2. GNU tar(리눅스)는 아카이브의 '.' 권한(0755)을 대상 폴더에 덮어쓴다 — macOS bsdtar 는 안 그런다.
  //   2026-12-07 CI(ubuntu) 에서 restored 가 0755 로 남아 실패했다(493 !== 448). 풀고 난 뒤에도 0700 이어야 한다.
  const restoreGnuOut = join(intDir, 'restore-gnu');
  const rcGnu = await runRestore(
    { fvbPath: day7ArchivePath, outDir: restoreGnuOut, keyPath: intKeyPath },
    {
      runTar: async (args) => {
        const dest = args[args.indexOf('-C') + 1];
        await writeFile(join(dest, 'x.txt'), 'x');
        await chmod(dest, 0o755);
      },
      log: () => {},
      logErr: silentErr,
    },
  );
  assert.equal(rcGnu, 0);
  assert.equal((await stat(join(restoreGnuOut, 'restored'))).mode & 0o777, 0o700);

  // 11c. tar 실패 시에도 0600 복호화 아카이브 정리 확인
  const restoreFailOut = join(intDir, 'restore-fail');
  let archiveModeSeen = null;
  const rcTarFail = await runRestore(
    { fvbPath: day7ArchivePath, outDir: restoreFailOut, keyPath: intKeyPath },
    {
      runTar: async (args) => {
        archiveModeSeen = (await stat(args[1])).mode & 0o777;
        throw new Error('주입된 tar 실패');
      },
      log: () => {},
      logErr: silentErr,
    },
  );
  assert.equal(rcTarFail, 1);
  assert.equal(archiveModeSeen, 0o600);
  assert.deepEqual(await readdir(restoreFailOut), ['restored']);

  // 11d. 클라우드 outDir 거부 확인
  const cloudOutDir = join(intDir, 'Google Drive', 'restore-blocked');
  const rcCloudOut = await runRestore(
    { fvbPath: day7ArchivePath, outDir: cloudOutDir, keyPath: intKeyPath },
    { log: () => {}, logErr: silentErr },
  );
  assert.equal(rcCloudOut, 1);
  assert.equal(await exists(cloudOutDir), false);

  console.log('모든 backup-crypt 테스트 통과');
} finally {
  await rm(workDir, { recursive: true, force: true });
}
