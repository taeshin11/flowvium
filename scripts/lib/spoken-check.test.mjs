#!/usr/bin/env node
/** spoken-check.test.mjs — 예비 편의 목소리를 새로 녹음하면서(12/25) 숫자·이름·빠진 문장과 자막 시각을 완성본에서 따로 확인한다.
 *  자막 시각은 만든 귀(base)로 다시 재면 같은 실수를 되풀이하므로 다른 귀(small)로 잰다. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { judgeSpoken, nameHeard, missingSentences } from './spoken-check.mjs';
const say = '외국인이 삼성전자를 3,392억 원 팔았습니다. 받은 건 개인이었습니다.';
const cues = [{ text: '외국인이 삼성전자를', start: 0, heardAt: 0.05 }, { text: '3,392억 원', start: 1.4, heardAt: null }, { text: '팔았습니다.', start: 2.6, heardAt: 2.7 }, { text: '받은 건', start: 3.6, heardAt: 3.5 }];
const run = (heard, c = cues, names = ['삼성전자']) => judgeSpoken([{ say, names }], [{ heard, cues: c }]).bad;
assert.deepEqual(run('외국인이 삼성전자를 3392억원 팔았습니다. 받은 건 개인이었습니다.'), []);
assert.match(run('외국인이 삼성전자를 3292억원 팔았습니다. 받은 건 개인이었습니다.').join(), /숫자 안 들림 3,392억/);
assert.match(run('외국인이 상선전기를 3392억원 팔았습니다. 받은 건 개인이었습니다.').join(), /이름 안 들림 삼성전자/);
assert.match(run('외국인이 삼성전자를 3392억원 팔았습니다.').join(), /빠진 문장/);
assert.match(run('외국인이 삼성전자를 3392억원 팔았습니다. 받은 건 개인이었습니다.', cues.map((x, i) => (i === 3 ? { ...x, start: 4.4 } : x))).join(), /자막 "받은 건" 늦음 0.90초/);
assert.match(run('외국인이 삼성전자를 3392억원 팔았습니다. 받은 건 개인이었습니다.', cues.map((x) => ({ ...x, start: x.start - 0.4 }))).join(), /전체로/);
assert.match(run('외국인이 삼성전자를 3392억원 팔았습니다. 받은 건 개인이었습니다.', cues.map((x) => ({ ...x, heardAt: null }))).join(), /견줄 수/);
assert.equal(nameHeard('SK하이닉스', '에스케이하이닉스가'), false);
assert.equal(nameHeard('SK하이닉스', 'SK 하이닉스가 올랐다'), true);
assert.deepEqual(missingSentences('배당은 나눠 주는 돈입니다. 끝입니다.', '배당은 나눠주는 돈입니다 끝입니다'), []);
const mk = readFileSync(new URL('../video/make-evergreen-short.mjs', import.meta.url), 'utf8');
assert.match(mk, /checkSpoken\(scenes\)/, '예비 편이 이 확인을 지난다');
console.log('✅ spoken-check 전부 통과');
