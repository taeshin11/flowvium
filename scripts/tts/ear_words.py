#!/usr/bin/env python3
"""ear_words.py — 완성된 말소리를 자막을 만든 귀(base)와 다른 귀(small)로 들어, 말과 자막 시각을 따로 잰다. (2026-12-25, lib/spoken-check)

입력: [{"path","say","cues":[{"text","start"}]}]  출력: [{"heard","cues":[{"text","start","heardAt"|null}]}]
자막마다 앞쪽 글자 가운데 받아쓴 말과 짝이 맞는 첫 글자의 시각을 견준다. 짝이 없으면(숫자 표기 차이 등) null.
"""
import difflib
import json
import re
import sys

from faster_whisper import WhisperModel

KEEP = re.compile(r"[0-9A-Za-z가-힣]")
HEAD = 6


def main():
    items = json.load(open(sys.argv[1], encoding="utf-8"))
    model = WhisperModel("small", device="cpu", compute_type="int8")
    out = []
    for it in items:
        segs, _ = model.transcribe(it["path"], language="ko", beam_size=5, word_timestamps=True)
        words = [w for s in segs for w in (s.words or [])]
        chars, times = [], []
        for w in words:
            cs = [c.lower() for c in w.word if KEEP.match(c)]
            for k, c in enumerate(cs):
                chars.append(c)
                times.append(w.start + (w.end - w.start) * k / len(cs))
        # 자막을 이어 붙인 글자열과 맞춘다 — 자막마다 시작 자리를 안다.
        flat, begin = [], []
        for c in it["cues"]:
            begin.append(len(flat))
            flat += [x.lower() for x in c["text"] if KEEP.match(x)]
        begin.append(len(flat))
        match = {}
        for a, b, n in difflib.SequenceMatcher(None, flat, chars, autojunk=False).get_matching_blocks():
            if n >= 2:   # 한 글자짜리 우연한 짝은 버린다
                for k in range(n):
                    match[a + k] = b + k
        cues = []
        for i, c in enumerate(it["cues"]):
            size = max(1, begin[i + 1] - begin[i])
            at = None
            for k in range(begin[i], min(begin[i + 1], begin[i] + HEAD)):
                if k in match:
                    # 짝이 k 번째 글자면 그 글자의 자막 시각(자막 안에서 고르게)과 견주도록 앞당긴다
                    at = times[match[k]] - (c["end"] - c["start"]) * (k - begin[i]) / size
                    break
            cues.append({"text": c["text"], "start": c["start"], "heardAt": at})
        out.append({"heard": "".join(w.word for w in words).strip(), "cues": cues})
    json.dump(out, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False)


if __name__ == "__main__":
    main()
