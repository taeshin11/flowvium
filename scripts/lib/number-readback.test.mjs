#!/usr/bin/env node
/**
 * number-readback.test.mjs — 완성 영상의 소리를 받아써서 대본의 숫자가 **하나도 빠짐없이 순서대로** 들리는지 본다(12/23).
 *   문장 점수(0.7↑)만으로는 숫자 하나가 틀려도 통과한다. 표기가 달라도(9,114 · 9114 · 구천백십사 · 8천618억) 같은 읽기면 같다.
 */
import { readNumber, missingNumbers, extraNumbers } from './number-readback.mjs';
let fail = 0; const check = (c, m) => { console.log(`  ${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++; };
check(readNumber('9,114') === '구천백십사' && readNumber('43') === '사십삼' && readNumber('10') === '십' && readNumber('7,397') === '칠천삼백구십칠' && readNumber('4.6') === '사점육' && readNumber('20') === '이십' && readNumber('10,000') === '만', '[1] 숫자 읽기');
const say = '6월 22일 9,114이던 지수는 4,697까지. 43% 오르면 7,397입니다.';
check(missingNumbers(say, '6월 22일 9114이던 지수는 4697까지 43% 오르면 7397입니다').length === 0, '[2] 쉼표 없이 적어도 같다');
check(missingNumbers(say, '유월 이십이일 구천백십사이던 지수는 사천육백구십칠까지 사십삼 퍼센트 오르면 칠천 삼백 구십칠입니다').length === 0, '[2] 한글로 적어도 같다');
check(missingNumbers('약 8,618억 원', '약 8천618억 원').length === 0, '[2] 섞어 적어도 같다');
check(JSON.stringify(missingNumbers(say, '6월 22일 9114이던 지수는 4697까지 43% 오르면 7,387입니다')) === '["7,397"]', '[3] 한 자리만 틀려도 잡는다');
check(missingNumbers('43% 빠지고 43% 오르면', '43% 빠지고 오르면').length === 1, '[4] 같은 숫자가 두 번이면 두 번 들려야 한다');
check(missingNumbers('4,697에서 9,114', '9114에서 4697').length === 1, '[5] 순서가 바뀌면 잡는다');
check(missingNumbers('10% 올라', '110% 올라').length === 1 && missingNumbers('6% 내려', '16% 내려').length === 1, '[6] 더 큰 수의 일부로 들린 것은 아니다');
check(extraNumbers('76%가 올라야', '76, 7%가 올라야').join() === '7' && extraNumbers(say, '6월 22일 9114이던 지수는 4697까지 43% 오르면 7397입니다').length === 0, '[7] 대본에 없는 숫자가 더 들려도 잡는다(12/23: 칠십육 칠 퍼센트)');
console.log(fail ? `\n${fail} FAIL` : '\nall PASS'); process.exit(fail ? 1 : 0);
