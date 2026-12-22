#!/usr/bin/env python
"""
classify-clip-audio.py — 클립 오디오가 SFX_ONLY / SPEECH / MUSIC / MIXED 중 무엇인가.

왜 (2026-09-24, desktop1 요청): Veo 가 만든 클립에 딸린 오디오 중 사람 말소리·음악이 섞인 것은
  릴스에 쓸 수 없다(우리 나레이션만 들어가야 한다). 12개를 가려 달라는 요청.

■ 말소리 — silero-vad (말소리 전용 모델)
  처음엔 faster-whisper 받아쓰기로 판정했는데 **전부 환각이었다.** 실측:
    s7 'Thanks for watching guys!'   ← whisper 의 대표적 환각
    s4 '2.5mm 3.5mm 4.5mm …'        ← 숫자 세기 반복
    e4 '3. 2. 1.'                   ← 같은 패턴
  silero-vad 로 같은 12개를 재니 11개가 **0초**, s6 만 0.3초였다. 두 신호가 어긋나면
  전용 모델 쪽을 믿는다 — 받아쓰기는 무음에도 글자를 적는 것이 알려진 성질이다.
  받아쓰기는 버리지 않고 **참고로 함께 적는다**(사람이 들어 볼 때 단서가 된다).

■ 음악 — 하모닉/퍼커시브 에너지 비율
  이 12개 실측으로 임계를 잡았다:
    생활음 0.005 0.022 0.036 0.039 0.12 0.16 0.44 0.45 | 음악 0.756 0.795 0.843 0.949
  0.45 와 0.76 사이가 비어 있다. 그 사이(0.50~0.70)는 회색 구간으로 두고 사람에게 넘긴다.

■ 버린 지표 (남겨 둔다 — 다음 사람이 같은 길을 안 가게)
  · 크로마(음정) 안정도: 두 번 고쳐도 음악과 생활음이 겹쳤다(0.91~0.95 대 0.92~0.95).
  · 음절 리듬(3~6Hz 변조): 12개가 전부 0.24~0.33 으로 겹쳤다.
  구분 못 하는 숫자를 근거로 적으면 근거가 있는 척이 된다. 그래서 뺐다.

애매하면 SFX_ONLY(써도 됨) 쪽으로 기울이지 않는다 —
  릴스에 남의 말소리가 섞이는 비용이 8초 더 들어 보는 비용보다 크다.
"""
import sys, json, os, warnings
warnings.filterwarnings('ignore')
import numpy as np
import librosa
import torch

SFX_LO = 0.50
MUSIC_HI = 0.70
SPEECH_MIN_S = 0.5          # 이보다 짧은 '말소리' 는 단정하지 않는다(숨소리·탄성일 수 있다)

def music_features(path):
    y, sr = librosa.load(path, sr=22050, mono=True)
    if y.size == 0:
        return None
    h, p = librosa.effects.hpss(y)
    eh, ep = float(np.sum(h ** 2)), float(np.sum(p ** 2))
    ratio = eh / (eh + ep) if (eh + ep) > 0 else 0.0
    rms = float(np.sqrt(np.mean(y ** 2)))
    return {'harmonic_ratio': round(ratio, 3),
            'rms_db': round(20 * np.log10(rms + 1e-9), 1),
            'duration_s': round(len(y) / sr, 2)}

def speech(path, vad):
    from silero_vad import get_speech_timestamps
    y, _ = librosa.load(path, sr=16000, mono=True)
    ts = get_speech_timestamps(torch.from_numpy(y), vad, sampling_rate=16000, return_seconds=True)
    total = sum(t['end'] - t['start'] for t in ts)
    return [{'start': round(t['start'], 2), 'end': round(t['end'], 2)} for t in ts], round(total, 2)

def transcribe_note(path, model):
    """참고용. 판정에는 쓰지 않는다 — 이 클립들에서는 전부 환각이었다."""
    try:
        segs, _ = model.transcribe(path, vad_filter=False)
        return ' '.join((x.text or '').strip() for x in segs)[:120]
    except Exception:
        return ''

def verdict(speech_s, f):
    if f is None:
        return 'UNCERTAIN', '오디오를 읽지 못했다'
    h = f['harmonic_ratio']
    musicish = h >= MUSIC_HI
    gray = SFX_LO <= h < MUSIC_HI
    has_speech = speech_s >= SPEECH_MIN_S
    maybe_speech = 0 < speech_s < SPEECH_MIN_S
    if has_speech and musicish:
        return 'MIXED', f'말소리 {speech_s}초 + 하모닉 {h}'
    if has_speech:
        return 'SPEECH', f'말소리 {speech_s}초 (silero-vad)'
    if maybe_speech:
        return 'UNCERTAIN', f'말소리 후보 {speech_s}초 — 너무 짧아 단정 못 함, 들어 볼 것 (하모닉 {h})'
    if musicish:
        return 'MUSIC', f'말소리 0초 · 하모닉 {h} (생활음 관측 최대 0.45)'
    if gray:
        return 'UNCERTAIN', f'말소리 0초 · 하모닉 {h} 가 회색 구간({SFX_LO}~{MUSIC_HI}) — 들어 볼 것'
    return 'SFX_ONLY', f'말소리 0초 · 하모닉 {h}'

def main(paths):
    from silero_vad import load_silero_vad
    from faster_whisper import WhisperModel
    vad = load_silero_vad()
    asr = WhisperModel('small', device='cpu', compute_type='int8')
    rows = []
    for p in paths:
        try:
            segs, total = speech(p, vad)
            f = music_features(p)
            v, why = verdict(total, f)
            rows.append({'file': os.path.basename(p), 'verdict': v, 'why': why,
                         'speech_seconds': total, 'speech_segments': segs,
                         'asr_note': transcribe_note(p, asr), 'audio': f})
        except Exception as e:
            rows.append({'file': os.path.basename(p), 'verdict': 'ERROR',
                         'why': f'{type(e).__name__}: {e}'})
    print(json.dumps(rows, ensure_ascii=False, indent=1))

if __name__ == '__main__':
    main(sys.argv[1:])
