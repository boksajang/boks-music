"""Score-to-audio alignment for 악보 보기.

YuE2 and ACE Music write the score before they render audio, and the rendered song does not follow it exactly:
measured on two YuE2 songs, one ran a constant 1.46 s from its score and one drifted from -2.3 s to +0.2 s.
This aligns the score's pitch classes (melody notes and chord tones) with the mix's chroma by dynamic time warping
(CPU, about 0.4 s for a 3-minute song) and returns knots mapping score seconds to audio seconds. Checked against the
singing of the separated vocal: within 0.1 s afterwards on both songs.

usage: score_sync.py <audio.wav> <score.json> <out.json>   (ASCII names relative to the work folder)
"""
import json
import sys

import numpy as np
import soundfile as sf
from scipy.ndimage import median_filter
from scipy.signal import stft

FPS = 10
BAND_SECONDS = 12      # the path stays within this distance of the diagonal
KNOT_SECONDS = 2.0


def chroma(x, fs):
    hop = fs // FPS
    f, _, z = stft(x, fs, nperseg=8192, noverlap=8192 - hop, boundary=None)
    a = np.abs(z)
    band = (f > 55) & (f < 2100)
    pc = (np.round(12 * np.log2(f[band] / 440)) + 69) % 12
    c = np.zeros((12, a.shape[1]))
    for k in range(12):
        if (pc == k).any():
            c[k] = np.log1p(100 * a[band][pc == k]).sum(0)
    return c / (np.linalg.norm(c, axis=0) + 1e-9)


def score_chroma(score):
    m = int(np.ceil(score["duration"] * FPS)) + 1
    s = np.zeros((12, m))
    for voice in score["voices"]:
        weight = 1.0 if "ocal" in voice["id"] else 0.8
        for n in voice["notes"]:
            i = int(n["start"] * FPS)
            s[n["pitch"] % 12, i:max(i + 1, int(n["end"] * FPS))] += weight
    for c in score["chords"]:
        for q in c["pitches"]:
            s[q % 12, int(c["start"] * FPS):int(c["end"] * FPS)] += 0.5
    return s / (np.linalg.norm(s, axis=0) + 1e-9), np.linalg.norm(s, axis=0) < 1e-6


def align(audio_chroma, score_chroma_, silent):
    m, na = score_chroma_.shape[1], audio_chroma.shape[1]
    cost = 1 - score_chroma_.T @ audio_chroma
    cost[silent] = 0.5
    inf = 1e18
    acc = np.full((m + 1, na + 1), inf)
    acc[0, 0] = 0
    band = int(BAND_SECONDS * FPS)
    for i in range(1, m + 1):
        centre = int(i * na / m)
        j = np.arange(max(1, centre - band), min(na, centre + band) + 1)
        diagonal = acc[i - 1, j - 1]
        right = np.where(j >= 2, acc[i - 1, np.maximum(j - 2, 0)], inf)
        down = acc[i - 2, j - 1] if i >= 2 else np.full(len(j), inf)
        acc[i, j] = cost[i - 1, j - 1] + np.minimum(np.minimum(diagonal, right), down)
    start = max(1, na - band)
    i, j = m, int(np.argmin(acc[m, start:]) + start)
    path = []
    while i > 0 and j > 0:
        path.append((i - 1, j - 1))
        options = [(acc[i - 1, j - 1], i - 1, j - 1),
                   (acc[i - 1, j - 2] if j >= 2 else inf, i - 1, j - 2),
                   (acc[i - 2, j - 1] if i >= 2 else inf, i - 2, j - 1)]
        _, i, j = min(options)
    return np.array(path[::-1], dtype=float) / FPS


def main():
    audio_name, score_name, out_name = sys.argv[1:4]
    x, fs = sf.read(audio_name, always_2d=True)
    x = x.mean(1)
    with open(score_name, encoding="utf-8") as fh:
        score = json.load(fh)
    s, silent = score_chroma(score)
    if silent.all():
        raise SystemExit("악보에 맞출 음표가 없습니다.")
    path = align(chroma(x, fs), s, silent)
    knots = []
    for t in np.arange(0, score["duration"] + KNOT_SECONDS, KNOT_SECONDS):
        near = path[np.abs(path[:, 0] - t) <= 1.5 * KNOT_SECONDS]
        if len(near):
            knots.append([float(t), float(np.median(near[:, 1] - near[:, 0]))])
    k = np.array(knots)
    k[:, 1] = median_filter(k[:, 1], size=5, mode="nearest")
    audio = np.maximum.accumulate(k[:, 0] + k[:, 1])            # never runs backwards
    result = {"knots": [[round(a, 3), round(b, 3)] for a, b in zip(k[:, 0], audio)],
              "audioSeconds": round(len(x) / fs, 3),
              "maxShift": round(float(np.abs(audio - k[:, 0]).max()), 3)}
    with open(out_name, "w", encoding="utf-8") as fh:
        json.dump(result, fh)
    print(json.dumps({"result": result}))


if __name__ == "__main__":
    main()
