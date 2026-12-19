/**
 * subtitle.mjs — 나레이션 타임스탬프 → 화면 자막(ASS).
 *
 * 왜 추정하지 않는가: 장면 길이를 글자 수로 나누면 쉼표·마침표에서 최대 0.5초씩 밀린다.
 *   ElevenLabs 는 /with-timestamps 에서 **글자 단위 시작·끝 시각**을 준다. 그걸 그대로 쓴다.
 *   (실측 2026-08-27: 44자 문장, 첫 5자 0 / 0.104 / 0.174 / 0.209 / 0.255초)
 *
 * 왜 ASS 인가: ffmpeg-static 빌드에 libass 가 들어 있고(--enable-libass), 외곽선·그림자·
 *   위치를 스타일로 한 번에 지정할 수 있다. drawtext 로 하면 큐마다 필터를 쌓아야 해서
 *   장면 6개 × 큐 10개 = 필터 60개짜리 명령이 된다.
 */
import { isSentenceEnd } from './sentence-end.mjs';

/** 초 → ASS 시각 H:MM:SS.cc */
export function assTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  const cs = Math.round((s - Math.floor(s)) * 100);
  // 반올림이 100 이 되면 초로 올린다 — 안 하면 "0:00:01.100" 같은 잘못된 시각이 나온다.
  const [ss2, cs2] = cs === 100 ? [ss + 1, 0] : [ss, cs];
  return `${h}:${String(m).padStart(2, '0')}:${String(ss2).padStart(2, '0')}.${String(cs2).padStart(2, '0')}`;
}

/**
 * 단어 경계로 줄바꿈. 방송 자막은 한 줄이 아니라 **두 줄**이다(레퍼런스: YTN 하단 밴드).
 * 한 줄짜리 짧은 큐가 계속 깜빡이면 오히려 안 읽힌다 — 두 줄을 채워 체류 시간을 늘린다.
 * 공백이 없는 한국어는 글자 수로 자른다(단어 경계가 없으니 그 방법밖에 없다).
 */
export function wrapLines(text, maxChars, maxLines = 2) {
  const t = String(text ?? '').trim();
  if (!t) return [];
  if (t.length <= maxChars) return [t];          // 한 줄에 들어가면 쪼개지 않는다

  const words = t.split(/\s+/);
  // 공백 없는 긴 덩어리(한국어)는 단어 경계가 없으니 글자 수로 자른다.
  if (words.length === 1) {
    const out = [];
    for (let k = 0; k < t.length; k += maxChars) out.push(t.slice(k, k + maxChars));
    return out.length > maxLines
      ? [...out.slice(0, maxLines - 1), out.slice(maxLines - 1).join('')]
      : out;
  }

  // 두 줄 길이를 **맞춘다**. 탐욕적으로 채우면 첫 줄만 꽉 차고 둘째 줄이 짧아 가로가 빈다 —
  //   "Carina Walker has been named the new head of"(44) / "Young Adult publishing at"(25).
  //   균형을 맞추면 양쪽이 고르게 차서 한 덩어리로 읽힌다. 방송 자막의 기본이다.
  const target = Math.ceil(t.length / maxLines);
  const lines = [];
  let cur = '', rest = words.slice();
  while (rest.length && lines.length < maxLines - 1) {
    cur = '';
    while (rest.length) {
      const next = cur ? `${cur} ${rest[0]}` : rest[0];
      if (next.length > maxChars) break;
      // 목표 길이를 넘겼는데, 넣는 편이 **더 멀어지면** 넣지 않는다.
      if (cur && Math.abs(next.length - target) > Math.abs(cur.length - target)) break;
      cur = next;
      rest.shift();
    }
    if (!cur) { cur = rest.shift(); }             // 한 단어도 못 넣으면 강제로 하나
    lines.push(cur);
  }
  if (rest.length) lines.push(rest.join(' '));    // 남은 건 마지막 줄에 — 버리지 않는다
  return lines;
}

/**
 * alignment(글자 배열 + 시각 배열) → 자막 큐.
 * @param {{characters:string[],character_start_times_seconds:number[],character_end_times_seconds:number[]}} alignment
 * @param {{maxChars?:number,maxDur?:number,offset?:number}} opts
 * @returns {{start:number,end:number,text:string}[]}
 */
export function cuesFromAlignment(alignment, opts = {}) {
  const { maxChars = 24, maxDur = 3.0, offset = 0, maxLines = 1 } = opts;
  const budget = maxChars * maxLines;   // 큐 하나가 담을 총 글자 수(줄 수 × 줄당 글자)
  // 묶어도 되는지는 합계가 아니라 **실제로 접은 줄마다** 본다. 2026-10-20: 합계 19자(≤24)라 묶인 "유홍준 국립중앙박물관장이 애국지사"가
  //   단어 길이 3·9·4 로는 12자 두 줄이 안 나와 둘째 줄 14자 → 폰에서 유튜브 오른쪽 아이콘에 닿았다(subtitle.test [10]).
  const fits = (text) => {
    if (maxLines <= 1) return text.length <= maxChars;
    const lines = wrapLines(text, maxChars, maxLines);
    return lines.length <= maxLines && lines.every((l) => l.length <= maxChars);
  };
  const ch = alignment?.characters;
  const st = alignment?.character_start_times_seconds;
  const en = alignment?.character_end_times_seconds;
  if (!Array.isArray(ch) || ch.length === 0 || !Array.isArray(st) || !Array.isArray(en)) return [];

  // 1) 단어 토큰. 공백은 버리되 시각은 글자 인덱스에서 그대로 읽는다.
  const tokens = [];
  for (let i = 0; i < ch.length; i++) {
    if (/\s/.test(ch[i])) continue;
    let j = i;
    while (j + 1 < ch.length && !/\s/.test(ch[j + 1])) j++;
    tokens.push({ text: ch.slice(i, j + 1).join(''), from: i, to: j });
    i = j;
  }

  // 2) 한 단어가 maxChars 를 넘으면(공백이 드문 한국어) 글자 단위로 쪼갠다.
  //    이때 조각끼리는 붙여 읽어야 하므로 glue=true — 큐를 합칠 때 공백을 넣지 않는다.
  const parts = [];
  for (const t of tokens) {
    if (t.text.length <= budget) { parts.push({ ...t, glue: false }); continue; }
    for (let k = 0; k < t.text.length; k += budget) {
      const from = t.from + k;
      const to = Math.min(t.to, from + budget - 1);
      parts.push({ text: t.text.slice(k, k + budget), from, to, glue: k > 0 });
    }
  }

  // 3) maxChars / maxDur 안에서 묶는다.
  const cues = [];
  let cur = null;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    // 다음 토큰을 봐야 약어를 가릴 수 있다(위 isSentenceEnd 의 ③). 붙여읽기 조각(glue)은
    // 같은 단어의 뒷부분이므로 "다음 단어" 가 아니다 — 건너뛰고 진짜 다음 토큰을 찾는다.
    let n = i + 1;
    while (n < parts.length && parts[n].glue) n++;
    const nextText = parts[n]?.text;
    const ends = isSentenceEnd(p.text, nextText);
    const sep = cur && !p.glue ? ' ' : '';
    const wouldText = cur ? cur.text + sep + p.text : p.text;
    const wouldDur = cur ? en[p.to] - st[cur.from] : en[p.to] - st[p.from];
    if (cur && fits(wouldText) && wouldDur <= maxDur && !cur.sentenceEnd) {
      cur.text += sep + p.text;
      cur.to = p.to;
      cur.sentenceEnd = ends;
      if (p.glue) { const w = cur.words.at(-1); w.text += p.text; w.to = p.to; } else cur.words.push({ text: p.text, from: p.from, to: p.to });
    } else {
      if (cur) cues.push(cur);
      cur = { text: p.text, from: p.from, to: p.to, sentenceEnd: ends, words: [{ text: p.text, from: p.from, to: p.to }] };
    }
  }
  if (cur) cues.push(cur);

  return cues.map((c) => ({
    start: st[c.from] + offset,
    end: en[c.to] + offset,
    // 여러 줄이면 줄바꿈을 여기서 넣는다 — toAss 가 \n 을 ASS 의 \N 으로 바꾼다.
    text: maxLines > 1 ? wrapLines(c.text, maxChars, maxLines).join('\n') : c.text,
    // 12/19 단어 단위 자막(word-caption.test): 큐 안 낱말과 그 시각. 붙여읽기 조각(glue)은 앞 낱말에 붙인다.
    words: c.words.map((w) => ({ text: w.text, start: st[w.from] + offset, end: en[w.to] + offset })),
  }));
}

/**
 * 큐 하나 → 낱말 강조 상태들(12/19, word-caption.test). 상태마다 {from, to, active}: active = 큐 글에서 **공백 아닌 글자 순번** [a, b)
 *   (화면 글은 숫자 붙여쓰기로 공백만 바뀐다 — 순번은 그대로라 같은 낱말을 짚는다). 첫 상태는 큐 시작부터, 끝 상태는 end(다음 큐 시작·장면 끝)까지.
 *   낱말 시각이 없으면(대사를 그대로 띄우는 예비 큐) 상태 하나·강조 없음.
 */
export function wordStates(cue, { end } = {}) {
  const until = Number.isFinite(end) ? end : cue.end;
  const words = Array.isArray(cue?.words) ? cue.words : [];
  if (!words.length) return [{ from: cue.start, to: until, active: null }];
  const out = []; let off = 0; let from = cue.start;
  words.forEach((w, j) => {
    const len = String(w.text).replace(/\s+/g, '').length;
    const to = j === words.length - 1 ? until : Math.max(from, words[j + 1].start);
    if (to - from > 1e-3) out.push({ from, to, active: [off, off + len] });   // 길이 0 상태(시각이 겹친 낱말)는 건너뛴다
    off += len; from = to;
  });
  if (!out.length) return [{ from: cue.start, to: until, active: null }];
  out.at(-1).to = until;
  return out;
}

/**
 * 문장 끝 판정은 sentence-end.mjs 한 곳에 있다.
 *
 * 왜 여기 없나 (2026-09-02): 같은 판정이 이 파일과 script-budget.mjs 에 따로 있었고
 *   **둘 다 틀렸으며 틀린 방식도 달랐다.** 여기서는 "The U.S." · "Dr." 만 뜨는 조각 자막이
 *   나왔고, 저기서는 "a dividend of 0." 처럼 숫자가 잘렸다. 두 파일 모두 주석에는
 *   "소수점·약어를 오인하지 않는다" 고 적혀 있었는데 그 검사가 어느 쪽에도 없었다.
 *   규칙을 두 곳에 두면 또 어긋난다.
 *
 * (원래 이 규칙을 넣은 이유는 2026-08-27 의 "…she was / real. Lauren — 읽는 사람이 두 번
 *  멈춘다" 였다. 그 목적은 그대로 지킨다 — 진짜 문장 끝은 여전히 끊는다.)
 */

/**
 * 큐 사이의 짧은 빈틈을 앞 큐로 덮는다.
 * 하단 밴드는 항상 떠 있는데 글자만 사라지면 고장난 화면으로 보인다(장면 경계 0.45초).
 * 긴 침묵까지 덮으면 말과 자막이 어긋나므로 maxGap 상한을 둔다.
 */
export function fillGaps(cues, maxGap = 1.5) {
  const list = Array.isArray(cues) ? cues : [];
  return list.map((c, i) => {
    const next = list[i + 1];
    if (!next) return c;
    const gap = next.start - c.end;
    return gap > 0 && gap <= maxGap ? { ...c, end: next.start } : c;
  });
}

/**
 * 밴드 높이에서 역산한 글꼴 확대 상한.
 * 무한정 키우면 두 줄이 띠를 넘는다 — 실측 기준 ASS 줄 높이는 대략 fontSize × 1.2 다.
 */
export function fitScale({ bandTop, marginV, fontSize, lines = 2, playResY = 1080, lineHeight = 1.2 }) {
  const avail = playResY - marginV - bandTop;
  const maxFs = Math.floor(avail / lines / lineHeight);
  return Math.max(1, maxFs / fontSize);
}

/** libass 가 오해할 문자를 무해하게 만든다. `{}` 는 override 태그로 먹히고 개행은 \N 이다. */
function escapeAss(t) {
  return String(t).replace(/\{/g, '(').replace(/\}/g, ')').replace(/\r?\n/g, '\\N');
}

/**
 * 큐 → ASS 파일 본문.
 * 스타일은 뉴스 자막 관습을 따른다: 굵은 흰 글씨 + 검은 외곽선(어떤 배경 위에서도 읽힌다) + 하단 중앙.
 */
export function toAss(cues, opts = {}) {
  const {
    style = 'outline', font = 'Arial', fontSize = 62, playResX = 1920, playResY = 1080,
    marginV = 96, marginLR = 140,
    // 큐마다 글자 크기를 문장 길이에 맞춘다. 줄 균형을 맞춰도 **문장 자체가 짧으면** 가로가 빈다 —
    //   "They worry about the long-term / impact on their community."(34/30자, 상한 46)는
    //   밴드 폭의 70% 만 쓴다. ASS 는 Dialogue 줄의 {\fs..} 인라인 태그로 크기를 덮을 수 있다.
    autoFit = false, maxChars = 0, maxScale = 1.32,
    // 밴드 안에서 **세로 가운데**에 앉힌다. Alignment=2 는 아래정렬이라, 2줄 높이로 만든
    //   밴드에 1줄짜리 큐가 오면 바닥에 붙고 위쪽이 통째로 빈다(2026-08-28 지적).
    //   MarginV 를 키워 1줄을 맞추면 이번엔 2줄이 밴드 위로 삐져나간다 —
    //   줄 수가 바뀌는데 고정 여백으로는 둘 다 못 맞춘다.
    //   \an5(가운데정렬) + \pos 로 **글자 블록의 중심**을 밴드 중심에 두면 줄 수와 무관하다.
    vcenterY = 0,
  } = opts;
  // 두 가지 방식을 코드가 구분한다:
  //   outline — 사진 위에 바로 얹는다. 흰 글자 + 두꺼운 검은 외곽선이라야 어떤 배경에서도 읽힌다.
  //   band    — 하단에 밝은 띠를 깔고 그 안에 어두운 글자를 넣는다(YTN 등 방송 자막).
  //             띠가 있으면 외곽선은 오히려 지저분하므로 0 으로 둔다.
  const S = style === 'band'
    ? { primary: '&H00202020', outlineC: '&H00FFFFFF', back: '&H00FFFFFF', outline: 0, shadow: 0, bold: -1 }
    : { primary: '&H00FFFFFF', outlineC: '&H00101010', back: '&H90000000', outline: 4, shadow: 2, bold: -1 };
  const head = `[Script Info]
ScriptType: v4.00+
WrapStyle: 2
ScaledBorderAndShadow: yes
PlayResX: ${playResX}
PlayResY: ${playResY}

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Sub,${font},${fontSize},${S.primary},${S.primary},${S.outlineC},${S.back},${S.bold},0,0,0,100,100,0,0,1,${S.outline},${S.shadow},2,${marginLR},${marginLR},${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;
  // \pos 는 큐마다 붙어야 한다 — 스타일에는 위치 태그를 넣을 수 없다.
  const posTag = vcenterY > 0 ? `{\\an5\\pos(${Math.round(playResX / 2)},${Math.round(vcenterY)})}` : '';
  const body = (cues ?? []).map((c) => {
    let tag = '';
    if (autoFit && maxChars > 0) {
      const longest = Math.max(...String(c.text).split(/\r?\n/).map((l) => l.length), 1);
      // 상한을 두는 이유: 무한정 키우면 두 줄이 밴드 높이를 넘는다.
      const scale = Math.min(maxScale, Math.max(1, maxChars / longest));
      const fs = Math.round(fontSize * scale);
      if (fs !== fontSize) tag = `{\\fs${fs}}`;
      else tag = `{\\fs${fontSize}}`;   // 테스트·디버깅에서 크기를 항상 읽을 수 있게 명시한다
    }
    return `Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Sub,,0,0,0,,${posTag}${tag}${escapeAss(c.text)}`;
  });
  return [head, ...body, ''].join('\n');
}
