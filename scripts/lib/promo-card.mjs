/**
 * promo-card.mjs — 쇼츠 끝 2초 광고 고르기(aisvi / flowvium, 네 편씩 번갈아). 근거는 promo-card.test.mjs 머리말.
 */
import { existsSync } from 'fs';
import { join } from 'path';
import { brandCardOnly } from './live-switch.mjs';

export const BRAND_CARD = 'assets/outro/flowvium-card-brand.mp4';   // 12/23 수치 없는 카드(BRAND_CARD_ONLY=1)
export const PROMO_FILES = { aisvi: 'assets/outro/aisvi-card.mp4', flowvium: 'assets/outro/flowvium-card.mp4' };
/** 2026-10-31 사장님(Mac mini2 경유): 한국어 AISVI 광고 교체 — 카톡 무료체험 v16 짧은 판(2.5초, ots-9e 가 자른 공용 파일)에
 *  무음 소리 길을 붙여 본편 규격으로 다시 감싼 것. 있으면 aisvi 자리는 판(a/b/c)과 상관없이 이것(판 기호는 설명란 utm_content 용으로 유지). */
/** 2026-11-04 사장님(Mac mini2 경유): v45(카톡 비서→버스→경제 뉴스→엑셀→「카톡에서 에이스비 검색」)로 전면 교체 — v44 는 휙 잡음이라 안 쓴다.
 *  짧은 판이 오기 전엔 v16 유지 — 앞이 새 판. */
/** 2026-12-17 사장님(Mac mini2 경유): IR 의 v21 3초 첫 화면 판(AISVI_v21_첫화면_3초, 원본 md5 8a65a8a3…)으로 교체 — 원본은 버튼 y≈1600·제목 x>930 이라
 *  크기·위치만 0.6배(646×1150, x142·y250, 바탕은 원본 노랑 fee601)로 맞췄다. 내용·문구·색 그대로, 원본은 aisvi-ad-v21-orig.mp4.
 *  이 구간엔 채널 배경음을 깔지 않는다(IR 조건 — lib/bgm-mix tailSec). v45·v16 은 되돌림용으로 뒤에 남긴다. */
/** 2026-12-23(Mac mini2 경유): 카톡 검색 3초판(md5 d2ae34a2…)으로 교체. v21 은 되돌림용으로 바로 뒤.
 *  재 보니 최종 음량 뒤 앞말보다 약 2dB 크다(v21 은 약 6dB 작았다). */
export const AISVI_SHORT_ADS = ['assets/outro/aisvi-ad-kakao-1223.mp4', 'assets/outro/aisvi-ad-v21.mp4', 'assets/outro/aisvi-ad-kakao-v45.mp4', 'assets/outro/aisvi-ad-kakao-v16.mp4'];
export const AISVI_SHORT_AD = AISVI_SHORT_ADS[0];
export const promoFor = (seed) => (Math.floor(Math.abs(Math.trunc(Number(seed) || 0)) / 4) % 2 === 0 ? 'aisvi' : 'flowvium');

/** 원하는 광고 파일. 없으면 다른 쪽으로 대신한다. @returns {{name:string|null, path:string|null, fallback:boolean}} */
export function promoPath(want, root, { version = null } = {}) {
  if (want === 'none') return { name: null, path: null, fallback: false };   // 2026-10-17 IG 릴스 — 끝 카드를 아예 뺀다
  // 2026-10-28 AISVI 광고 새 판(lib/ad-line) — 판 파일(make-outro-clip --card --version)이 있으면 그 판. 없으면 아래 옛 카드.
  if (want === 'aisvi') {
    for (const rel of AISVI_SHORT_ADS) {
      const p = join(root, rel);
      if (existsSync(p)) return { name: 'aisvi', path: p, fallback: false, version };
    }
  }
  if (want === 'aisvi' && version) {
    const p = join(root, `assets/outro/aisvi-card-${version}.mp4`);
    if (existsSync(p)) return { name: 'aisvi', path: p, fallback: false, version };
  }
  const order = [want, ...Object.keys(PROMO_FILES).filter((k) => k !== want)].filter((k) => PROMO_FILES[k]);
  const brand = brandCardOnly();
  for (const k of order) {
    const own = brand && k === 'flowvium';
    const p = join(root, own ? BRAND_CARD : PROMO_FILES[k]);
    if (existsSync(p)) return { name: k, path: p, fallback: k !== want, ...(own ? { card: 'brand' } : {}) };
  }
  return { name: null, path: null, fallback: false };
}
