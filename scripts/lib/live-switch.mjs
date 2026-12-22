/**
 * live-switch.mjs — .env.local 한 줄로 켜고 끄는 스위치. 직접 준 환경값이 먼저, 없으면 파일을 그때 읽는다
 *   (오래 떠 있는 부모 프로세스를 다시 띄우지 않아도 다음 편부터 바뀐다).
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { ROOT } from './project-root.mjs';
const envFile = () => { try { return readFileSync(join(ROOT, '.env.local'), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; } };
export function switchOn(name, { env = process.env, fileText } = {}) {
  if (env[name] != null && env[name] !== '') return env[name] === '1';
  return new RegExp(`^\\s*${name}\\s*=\\s*["']?1["']?\\s*$`, 'm').test(fileText ?? envFile());
}
/** 끝 카드를 수치 없는 브랜드 카드로만(12/23, 기본 꺼짐 — brand-card.test). */
export const brandCardOnly = (opt) => switchOn('BRAND_CARD_ONLY', opt);
