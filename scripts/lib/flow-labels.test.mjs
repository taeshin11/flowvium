#!/usr/bin/env node
/**
 * flow-labels.test.mjs — 세계 시장 탭(/api/capital-flows)의 숫자는 ETF **가격 수익률**이다. 이름이 '자금 유입'·'자금 흐름' 이면 틀린 말이다(12/23).
 *   모든 언어: 수익률 이름에 유입·유출을 뜻하는 말이 없고, 각주에 '실제 자금 유입액이 아니다' 가 있다.
 */
import { readFileSync, readdirSync } from 'fs';
let fail = 0; const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };
const DIR = new URL('../../messages/', import.meta.url); const K = ['cfLoading', 'cfRotationTitle', 'cfCountryTitle', 'cfAssetReturnTitle', 'cfTopInflow', 'cfTopOutflow', 'cfIntensityTitle', 'cfInflows', 'cfOutflows', 'cfCascadeDesc', 'cfAiTitle', 'cfAiSubtitle', 'cfAiAnalyzing', 'tabCapital'];
const BAD = /자금|수급|유입|유출|inflow|outflow|capital flow|money flow|fund flow|資金|资金|flujo|flux|Kapitalfl|Zuflü|Abflü|fluxo|entrada|saída|entradas|salidas|приток|отток|поток|تدفق|प्रवाह|aliran|เงินทุน|ไหล|akış|giriş|dòng (tiền|vốn)/i;
const files = readdirSync(DIR).filter((f) => f.endsWith('.json')); check(files.length >= 3, `언어 ${files.length}개`);
const ko = JSON.parse(readFileSync(new URL('ko.json', DIR), 'utf8')), en = JSON.parse(readFileSync(new URL('en.json', DIR), 'utf8'));
for (const f of files) {
  const m = JSON.parse(readFileSync(new URL(f, DIR), 'utf8')); const all = [...K.map((k) => [k, m.intelligence?.[k]]), ['briefCapital', m.home?.briefCapital], ['secretMoneyTrackDesc', m.home?.secretMoneyTrackDesc]];
  const bad = all.filter(([, v]) => !v || BAD.test(v)); check(!bad.length, `${f} ${bad.map(([k, v]) => `${k}=${v}`).join(' / ')}`);
  const tf = all.filter(([k, v]) => /\{tf\}/.test(en.intelligence[k] ?? '') !== /\{tf\}/.test(v ?? '')); check(!tf.length, `${f} {tf} 자리 ${tf.map((x) => x[0]).join(' ')}`);
  if (f !== 'en.json') check(m.intelligence.cfFootnote !== en.intelligence.cfFootnote && /ETF/.test(m.intelligence.cfFootnote), `${f} 각주 번역`);
}
check(/실제 자금 유입액이 아닙니다/.test(ko.intelligence.cfFootnote) && /not actual fund inflows/.test(en.intelligence.cfFootnote), '각주에 실제 유입액이 아님을 밝힌다');
console.log(fail ? `\n${fail} FAIL` : '\nall PASS'); process.exit(fail ? 1 : 0);
