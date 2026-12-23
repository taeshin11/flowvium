/** 자산이 절반 넘게 모였을 때만 저장·응답한다 — 못 받은 회차가 정상 자료를 덮지 않게(scripts/lib/capital-empty-cache.test.mjs). */
export const enoughAssets = (got, total) => got > total / 2;
