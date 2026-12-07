import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const MAGIC = 'FVB1';

const MAGIC_BUF = Buffer.from(MAGIC, 'ascii');
const MAGIC_LEN = MAGIC_BUF.length;
const IV_LEN = 12;
const HEADER_LEN = MAGIC_LEN + IV_LEN;
const TAG_LEN = 16;
const KEY_LEN = 32;
const CHUNK_SIZE = 256 * 1024;

const ARCHIVE_RE = /^flowvium-\d{4}-\d{2}-\d{2}\.tar\.gz\.fvb$/;
const CLOUD_PATH_MARKERS = [
  '/library/cloudstorage',
  '/dropbox',
  'googledrive',
  'google drive',
  'onedrive',
  '/icloud',
  'mobile documents',
  '/box',
];

// 클라우드 동기화 경로 여부 확인 (대소문자 무시, ~/Desktop·~/Documents 포함)
export function isCloudPath(targetPath) {
  if (typeof targetPath !== 'string' || targetPath.length === 0) return false;
  const normalized = targetPath.replace(/\\/g, '/').toLowerCase();
  if (CLOUD_PATH_MARKERS.some((marker) => normalized.includes(marker))) {
    return true;
  }
  const homeNorm = homedir().replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
  for (const sub of ['desktop', 'documents']) {
    const base = `${homeNorm}/${sub}`;
    if (normalized === base || normalized.startsWith(`${base}/`)) {
      return true;
    }
  }
  return false;
}

// 미존재 하위 경로를 포함한 정규 실경로 계산
export async function resolveRealPath(targetPath) {
  const abs = resolve(targetPath);
  let cur = abs;
  const suffix = [];
  while (true) {
    try {
      const real = await realpath(cur);
      return suffix.length > 0 ? join(real, ...suffix.reverse()) : real;
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        const parent = dirname(cur);
        if (parent === cur) return abs;
        suffix.push(basename(cur));
        cur = parent;
        continue;
      }
      throw err;
    }
  }
}

// childPath가 parentDir 내부(또는 동일 경로)인지 판별
export function isPathInside(childPath, parentDir) {
  const rel = relative(parentDir, childPath);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

// 미존재 하위 경로 포함 실경로 기준 클라우드 폴더 차단
export async function assertNotCloudPath(targetPath, label = '경로') {
  const abs = resolve(targetPath);
  if (isCloudPath(abs)) {
    throw new Error(`${label}는 클라우드 동기화 폴더 내에 둘 수 없습니다`);
  }
  const fullReal = await resolveRealPath(abs);
  if (isCloudPath(fullReal)) {
    throw new Error(`${label}는 클라우드 동기화 폴더 내에 둘 수 없습니다`);
  }
  return fullReal;
}

function validateKey(key) {
  if (!(key instanceof Uint8Array) || key.byteLength !== KEY_LEN) {
    throw new Error('유효하지 않은 키입니다 (32바이트 필요)');
  }
  return Buffer.isBuffer(key) ? key : Buffer.from(key.buffer, key.byteOffset, key.byteLength);
}

function uniquePartPath(dst) {
  return `${dst}.part.${process.pid}.${randomBytes(6).toString('hex')}`;
}

async function writeAll(handle, buf) {
  let offset = 0;
  while (offset < buf.length) {
    const { bytesWritten } = await handle.write(buf, offset, buf.length - offset);
    offset += bytesWritten;
  }
}

// 스트리밍 AES-256-GCM 암호화 (MAGIC+IV AAD 인증, 0600 고유 임시파일 후 원자적 rename)
export async function encryptFile(src, dst, key) {
  const keyBuf = validateKey(key);
  const partPath = uniquePartPath(dst);
  let inStream;
  let outHandle;

  try {
    inStream = createReadStream(src, { highWaterMark: CHUNK_SIZE });
    const iv = randomBytes(IV_LEN);
    const header = Buffer.concat([MAGIC_BUF, iv]);
    const cipher = createCipheriv('aes-256-gcm', keyBuf, iv);
    cipher.setAAD(header);

    outHandle = await open(partPath, 'wx', 0o600);
    let bytes = 0;

    await writeAll(outHandle, header);
    bytes += header.length;

    for await (const chunk of inStream) {
      const enc = cipher.update(chunk);
      if (enc.length > 0) {
        await writeAll(outHandle, enc);
        bytes += enc.length;
      }
    }

    const finalChunk = cipher.final();
    if (finalChunk.length > 0) {
      await writeAll(outHandle, finalChunk);
      bytes += finalChunk.length;
    }

    const tag = cipher.getAuthTag();
    await writeAll(outHandle, tag);
    bytes += tag.length;

    await outHandle.sync();
    await outHandle.close();
    outHandle = null;

    await rename(partPath, dst);
    return { bytes };
  } catch (err) {
    if (inStream) inStream.destroy();
    if (outHandle) await outHandle.close().catch(() => {});
    await rm(partPath, { force: true }).catch(() => {});
    const code = typeof err?.code === 'string' ? err.code : '';
    const outErr = new Error(`암호화 실패: ${code || '처리 오류'}`);
    if (code) outErr.code = code;
    throw outErr;
  }
}

// 스트리밍 AES-256-GCM 복호화 (MAGIC+IV AAD 검증, 0600 고유 임시파일, final 성공 후에만 rename)
export async function decryptFile(src, dst, key) {
  const partPath = uniquePartPath(dst);
  let inStream;
  let outHandle;
  let reason = '';

  try {
    let keyBuf;
    try {
      keyBuf = validateKey(key);
    } catch {
      reason = '유효하지 않은 키';
      throw new Error(reason);
    }

    inStream = createReadStream(src, { highWaterMark: CHUNK_SIZE });

    let headerChunks = [];
    let headerLen = 0;
    let decipher = null;
    let tail = Buffer.alloc(0);
    let bytes = 0;

    const processBody = async (data) => {
      if (data.length === 0) return;
      if (tail.length + data.length <= TAG_LEN) {
        tail = tail.length === 0 ? Buffer.from(data) : Buffer.concat([tail, data]);
        return;
      }
      if (data.length >= TAG_LEN) {
        if (tail.length > 0) {
          const dec = decipher.update(tail);
          if (dec.length > 0) {
            await writeAll(outHandle, dec);
            bytes += dec.length;
          }
        }
        const ctLen = data.length - TAG_LEN;
        if (ctLen > 0) {
          const dec = decipher.update(data.subarray(0, ctLen));
          if (dec.length > 0) {
            await writeAll(outHandle, dec);
            bytes += dec.length;
          }
        }
        tail = Buffer.from(data.subarray(ctLen));
      } else {
        const combined = Buffer.concat([tail, data]);
        const ctLen = combined.length - TAG_LEN;
        const dec = decipher.update(combined.subarray(0, ctLen));
        if (dec.length > 0) {
          await writeAll(outHandle, dec);
          bytes += dec.length;
        }
        tail = combined.subarray(ctLen);
      }
    };

    for await (const chunk of inStream) {
      if (!decipher) {
        headerChunks.push(chunk);
        headerLen += chunk.length;
        if (headerLen < HEADER_LEN) continue;

        const combined = headerChunks.length === 1 ? headerChunks[0] : Buffer.concat(headerChunks);
        headerChunks = null;

        const header = combined.subarray(0, HEADER_LEN);
        if (!header.subarray(0, MAGIC_LEN).equals(MAGIC_BUF)) {
          reason = '잘못된 매직 헤더';
          throw new Error(reason);
        }
        const iv = header.subarray(MAGIC_LEN, HEADER_LEN);
        decipher = createDecipheriv('aes-256-gcm', keyBuf, iv);
        decipher.setAAD(header);
        outHandle = await open(partPath, 'wx', 0o600);

        if (combined.length > HEADER_LEN) {
          await processBody(combined.subarray(HEADER_LEN));
        }
      } else {
        await processBody(chunk);
      }
    }

    if (!decipher || tail.length !== TAG_LEN) {
      reason = '파일이 잘렸습니다';
      throw new Error(reason);
    }

    decipher.setAuthTag(tail);
    let finalChunk;
    try {
      finalChunk = decipher.final();
    } catch {
      reason = '인증 실패 (잘못된 키 또는 파일 변조)';
      throw new Error(reason);
    }
    if (finalChunk.length > 0) {
      await writeAll(outHandle, finalChunk);
      bytes += finalChunk.length;
    }

    await outHandle.sync();
    await outHandle.close();
    outHandle = null;

    await rename(partPath, dst);
    return { bytes };
  } catch (err) {
    if (inStream) inStream.destroy();
    if (outHandle) await outHandle.close().catch(() => {});
    await rm(partPath, { force: true }).catch(() => {});
    if (reason) {
      throw new Error(`복호화 실패: ${reason}`);
    }
    const code = typeof err?.code === 'string' ? err.code : '';
    const outErr = new Error(code ? `복호화 실패: I/O 오류 (${code})` : '복호화 실패');
    if (code) outErr.code = code;
    throw outErr;
  }
}

// 키 로드 (권한 0600, 클라우드 경로 금지, 32바이트 원시 또는 64자리 hex 허용)
export async function loadKey(keyPath) {
  if (typeof keyPath !== 'string' || keyPath.length === 0) {
    throw new Error('키 파일 경로가 비어 있습니다');
  }
  const abs = resolve(keyPath);
  if (isCloudPath(abs)) {
    throw new Error('키 파일은 클라우드 동기화 폴더 내에 둘 수 없습니다');
  }
  const real = await realpath(abs);
  if (isCloudPath(real)) {
    throw new Error('키 파일은 클라우드 동기화 폴더 내에 둘 수 없습니다');
  }
  const st = await stat(real);
  if (!st.isFile()) {
    throw new Error('키 경로가 일반 파일이 아닙니다');
  }
  if ((st.mode & 0o077) !== 0) {
    throw new Error('키 파일 권한은 0600이어야 합니다');
  }

  const raw = await readFile(real);
  if (raw.length === KEY_LEN) {
    return raw;
  }
  if (raw.length >= 64 && raw.length <= 66) {
    const text = raw.toString('utf8');
    if (/^[0-9a-fA-F]{64}(?:\r?\n)?$/.test(text)) {
      return Buffer.from(text.slice(0, 64), 'hex');
    }
  }
  throw new Error('키 파일은 32바이트 원시 바이너리 또는 64자리 hex여야 합니다');
}

// 키 파일이 없으면 안전하게 생성 (기존 키는 덮어쓰지 않되 일반파일·0600·길이 검증)
export async function ensureKey(keyPath) {
  if (typeof keyPath !== 'string' || keyPath.length === 0) {
    throw new Error('키 파일 경로가 비어 있습니다');
  }
  const abs = resolve(keyPath);
  await assertNotCloudPath(abs, '키 파일');
  await mkdir(dirname(abs), { recursive: true, mode: 0o700 });

  const key = randomBytes(KEY_LEN);
  try {
    await writeFile(abs, key, { flag: 'wx', mode: 0o600 });
    await chmod(abs, 0o600);
    return { created: true };
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      const lst = await lstat(abs);
      if (!lst.isFile()) {
        throw new Error('기존 키 경로가 일반 파일이 아닙니다');
      }
      if ((lst.mode & 0o777) !== 0o600) {
        throw new Error('기존 키 파일 권한은 0600이어야 합니다');
      }
      const existing = await loadKey(abs);
      existing.fill(0);
      return { created: false };
    }
    throw new Error(`키 파일 생성 실패: ${err?.code || '처리 오류'}`);
  } finally {
    key.fill(0);
  }
}

// 날짜별 암호화 아카이브 파일명 반환
export function archiveName(dateStr) {
  return `flowvium-${dateStr}.tar.gz.fvb`;
}

// 정규 백업 중 최신 keep개를 제외한 삭제 대상 목록 반환
export function retentionToDelete(names, keep) {
  const k = Math.max(0, Math.floor(Number(keep) || 0));
  const matched = names
    .filter((name) => typeof name === 'string' && ARCHIVE_RE.test(name))
    .sort();
  if (k === 0) return matched;
  if (matched.length <= k) return [];
  return matched.slice(0, matched.length - k);
}
