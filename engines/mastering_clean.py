"""Mastering clean-up before the loudness stage: AI artifact reduction on the whole mix, de-essing on the vocal.

AI artifact reduction is Boks Breath's (engine/inst/artifact.py, artifact_auto.py by the same author), unchanged in
method: in the band above lo_hz a time-frequency gain map lowers the broad noise floor (haze), smooths bins that
jump from frame to frame (grain, musical noise) and closes a high band that only opens on hits (flap). Hits are
protected and 0 dB cells keep the original samples.

De-essing works on the vocal only (AI vocals carry strong sibilance; cymbals, hats and synth air must stay): the
separated vocal of this very file (the same timeline and level) is where sibilants are found and what is reduced.
Five half-octave bands (3.5 / 5 / 7 / 10 / 14 kHz): each band of the vocal is compared with the vocal's own body
(300-2500 Hz); its usual balance is a 2-second running median, and only what jumps above that by the sensitivity
threshold for at least about 30 ms, while the singer is actually singing, is cut, by at most the band's knob (12 dB
at 100%). Fast attack, 70 ms release. The mix keeps everything else: out = mix + (de-essed vocal - vocal), so the
accompaniment is the original samples and nothing is remixed from stems.

The artifact map then runs over that result in one STFT pass, the same gain on every channel (stereo image kept).

Modes:
  python mastering_clean.py serve            JSON lines on stdin/stdout for the mastering window (cwd = work folder)
  python mastering_clean.py process IN OUT PARAMS.json   whole song (mastering job); progress lines on stdout
Paths are relative to the working folder (ASCII), so no code page can garble them.
"""
from __future__ import annotations

import json
import sys
import time

import numpy as np
import scipy.fft as sfft
import soundfile as sf
from scipy.ndimage import maximum_filter1d, median_filter, minimum_filter1d, uniform_filter1d

EPS = 1e-10


# ------------------------------------------------------------------ STFT (sqrt-Hann, residual overlap-add)
class STFT:
    def __init__(self, nfft: int, hop: int):
        self.nfft, self.hop = nfft, hop
        hann = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(nfft) / nfft)
        self.win = np.sqrt(hann)
        self.norm = hann.sum() / hop
        self.nbins = nfft // 2 + 1

    def n_frames(self, n):
        return -(-n // self.hop) + 1

    def freqs(self, fs):
        return np.arange(self.nbins) * fs / self.nfft

    def _padded(self, x):
        n, k, pad = len(x), self.n_frames(len(x)), self.nfft // 2
        total = (k - 1) * self.hop + self.nfft
        return np.pad(x.astype(np.float64), (pad, total - pad - n)), k

    def _frames(self, xp, a, b):
        v = np.lib.stride_tricks.sliding_window_view(xp, self.nfft)[a * self.hop: (b - 1) * self.hop + 1: self.hop]
        return sfft.rfft(v * self.win, axis=1, workers=-1)

    def iterate(self, x, batch=1024):
        xp, k = self._padded(x)
        for a in range(0, k, batch):
            yield a, self._frames(xp, a, min(k, a + batch))

    def process(self, x, gain_fn, batch=1024):
        """y = x + ISTFT((G - 1) X): where G = 1 the original samples stay bit for bit."""
        n = len(x)
        xp, k = self._padded(x)
        acc = np.zeros_like(xp)
        for a in range(0, k, batch):
            b = min(k, a + batch)
            S = self._frames(xp, a, b)
            G = gain_fn(a, S)
            if G is None:
                continue
            D = (G - 1.0) * S
            if not np.any(D):
                continue
            fr = sfft.irfft(D, n=self.nfft, axis=1, workers=-1) * self.win
            for j in range(self.nfft // self.hop):
                seg = fr[:, j * self.hop:(j + 1) * self.hop].reshape(-1)
                s0 = (a + j) * self.hop
                acc[s0: s0 + len(seg)] += seg
        pad = self.nfft // 2
        return x.astype(np.float64) + acc[pad: pad + n] / self.norm


def _st(fs):
    if fs > 64000:
        return STFT(4096, 1024)
    if fs < 32000:
        return STFT(1024, 256)
    return STFT(2048, 512)


def _smoothstep(x):
    x = np.clip(x, 0.0, 1.0)
    return x * x * (3 - 2 * x)


def _mid(x):
    return (x.mean(1) if x.ndim == 2 else x).astype(np.float64)


# ------------------------------------------------------------------ analysis shared by both processors
class Song:
    """The decoded song and what every analysis reuses: full-band log magnitude of the mid signal."""

    def __init__(self, x: np.ndarray, fs: int, hits: bool = True):
        self.x, self.fs = x, fs
        self.voc: "Song | None" = None                               # the separated vocal, when de-essing is on
        self.st = _st(fs)
        self.f = self.st.freqs(fs)
        m = _mid(x)
        self.nfr = self.st.n_frames(len(m))
        self.L = np.empty((self.nfr, self.st.nbins), np.float32)
        for a, S in self.st.iterate(m):
            self.L[a: a + len(S)] = 20 * np.log10(np.abs(S) + EPS)
        self.full_max = float(self.L.max()) if self.L.size else -200.0
        rise = np.diff(self.L[:, self.f >= 1000], axis=0, prepend=self.L[:1, self.f >= 1000])
        onset = (rise > 6.0).mean(1) > 0.45 if hits else np.zeros(self.nfr, bool)
        self.onset = np.convolve(onset.astype(float), np.ones(5), "same") > 0   # broad hits ±2 frames


def attach_vocal(song: Song, path: str) -> None:
    """The separated vocal of this song, on the song's sample rate, length and channels (separators write 44.1 kHz)."""
    v, fv = read(path)
    if fv != song.fs:
        from math import gcd
        from scipy.signal import resample_poly
        g = gcd(song.fs, fv)
        v = resample_poly(v, song.fs // g, fv // g, axis=0).astype(np.float32)
    x = song.x
    if x.ndim == 1 and v.ndim == 2:
        v = v.mean(1)
    elif x.ndim == 2 and v.ndim == 1:
        v = np.repeat(v[:, None], x.shape[1], 1)
    elif x.ndim == 2 and v.shape[1] != x.shape[1]:
        v = np.repeat(v.mean(1)[:, None], x.shape[1], 1)
    n = len(x)
    v = v[:n] if len(v) >= n else np.concatenate([v, np.zeros((n - len(v),) + v.shape[1:], v.dtype)])
    song.voc = Song(np.ascontiguousarray(v, dtype=np.float32), song.fs, hits=False)


# ------------------------------------------------------------------ AI artifact reduction (Boks Breath)
ART_DEFAULTS = {"haze": 0.5, "grain": 0.5, "flap": 0.5, "lo_hz": 4500.0}


def artifact_map(song: Song, p: dict) -> tuple[int, np.ndarray, float | None]:
    """Gain map (dB) from bin b0 up; returns (b0, G[frames, bins-b0], stable cut-off frequency or None)."""
    haze, grain, flap, lo_hz = (float(p[k]) for k in ("haze", "grain", "flap", "lo_hz"))
    st, f, fs = song.st, song.f, song.fs
    b0 = int(np.searchsorted(f, lo_hz * 0.8))
    nb = st.nbins - b0
    if nb <= 4 or max(haze, grain, flap) <= 1e-3:
        return st.nbins, np.zeros((song.nfr, 0), np.float32), None
    L = song.L[:, b0:]
    fh = f[b0:]
    w = _smoothstep((fh - lo_hz * 0.8) / (lo_hz * 0.45))
    lmax = float(L.max())
    act = L.max(1) > (lmax - 90)
    blk = max(1, int(round(0.5 * fs / st.hop)))
    nbk = -(-song.nfr // blk)
    q = np.full((nbk, nb), np.nan, np.float32)
    for k in range(nbk):
        seg, sa = L[k * blk:(k + 1) * blk], act[k * blk:(k + 1) * blk]
        if sa.sum() >= max(2, blk // 4):
            q[k] = np.percentile(seg[sa], 30, axis=0)
    ok = ~np.isnan(q[:, 0])
    if not ok.any():
        q[:] = L.min()
    elif not ok.all():
        idx = np.arange(nbk)
        for j in range(nb):
            q[:, j] = np.interp(idx, idx[ok], q[ok, j])
    q = minimum_filter1d(q, size=3, axis=0)
    q = median_filter(q, size=(1, max(3, int(round(700.0 / (fh[1] - fh[0]))) | 1)), mode="nearest")
    q = uniform_filter1d(q, size=5, axis=1)
    floor = np.repeat(q, blk, axis=0)[:song.nfr]
    haze_db = -(4.0 + 8.0 * haze) * _smoothstep((16.0 - (L - floor)) / 10.0) * (haze > 0)
    exc = L - median_filter(L, size=(5, 3), mode="nearest")
    grain_db = -np.clip(exc - 1.5, 0.0, 12.0) * (0.85 * grain)
    grain_db[song.onset] = 0.0
    G = (haze_db + grain_db) * w[None, :]
    fc = None
    ref_sel = (fh >= 8000) & (fh < 14000)
    if flap > 0 and act.any() and ref_sel.any():
        ref = np.median(L[:, ref_sel], axis=1)
        hi = uniform_filter1d(L, 9, axis=1) > (ref - 30.0)[:, None]
        has = hi.any(1)
        last = nb - 1 - np.argmax(hi[:, ::-1], axis=1)
        cut = np.where(has, fh[last], fh[0])[act & has]
        if len(cut) > 20:
            base = float(np.percentile(cut, 30))
            if float(np.percentile(cut, 90)) - base > 0.06 * base and base < 0.47 * fs:
                fc = base
                G = G + (-(6.0 + 18.0 * flap) * _smoothstep((fh - fc) / (0.06 * fc)))[None, :]
    G = np.clip(G, -30.0, 0.0)
    G = uniform_filter1d(uniform_filter1d(G, 3, axis=0), 3, axis=1)
    return b0, G.astype(np.float32), fc


def suggest_artifact(song: Song) -> dict:
    """Boks Breath's automatic strengths (artifact_auto.suggest_clean), measured on the song itself."""
    params, source = dict(ART_DEFAULTS), {"haze": "default", "grain": "default", "flap": "default"}
    st, f, fs = song.st, song.f, song.fs
    lo_hz = ART_DEFAULTS["lo_hz"]
    b0 = int(np.searchsorted(f, lo_hz * 0.8))
    if st.nbins - b0 <= 8 or song.nfr < 8:
        return {"params": params, "source": source}
    L, fh = song.L[:, b0:], f[b0:]
    df = float(fh[1] - fh[0])
    w = _smoothstep((fh - lo_hz * 0.8) / (lo_hz * 0.45))
    wb = w > 0.5
    lmax = float(L.max())
    if song.full_max < -100.0 or float(L[:, wb].max()) < song.full_max - 80.0:
        return {"params": params, "source": source}
    act = L.max(1) > (lmax - 90.0)
    ref_sel = (fh >= 8000) & (fh < 14000)
    fc = None
    if act.any() and ref_sel.any():
        ref = np.median(L[:, ref_sel], axis=1)
        hi = uniform_filter1d(L, 9, axis=1) > (ref - 30.0)[:, None]
        has = hi.any(1)
        last = L.shape[1] - 1 - np.argmax(hi[:, ::-1], axis=1)
        cut = np.where(has, fh[last], fh[0])[act & has]
        if len(cut) > 20:
            base = float(np.percentile(cut, 30))
            if float(np.percentile(cut, 90)) - base > 0.06 * base and base < 0.47 * fs:
                fc = base
    if fc is not None and fc < 19000.0:
        roll = _smoothstep((fh - fc) / (0.06 * fc))
        lo_band = (fh >= 0.7 * fc) & (fh < fc)
        ratio, n_act = np.zeros(len(fh)), 0
        for a in range(0, len(L), 4096):
            P = 10 ** (L[a:a + 4096][act[a:a + 4096]].astype(np.float64) / 10)
            ratio += (P / (P[:, lo_band].sum(1, keepdims=True) + 1e-30)).sum(0)
            n_act += len(P)
        if n_act:
            eo = ratio * roll / n_act
            resid = lambda fl: 10 * np.log10(max(float((eo * 10 ** (-(6.0 + 18.0 * fl) * roll / 10.0)).sum()), 1e-30))
            lo, hi_ = 0.0, 1.0
            if resid(lo) <= -28.0:
                v = lo
            elif resid(hi_) >= -28.0:
                v = hi_
            else:
                for _ in range(30):
                    mid = 0.5 * (lo + hi_)
                    lo, hi_ = (mid, hi_) if resid(mid) > -28.0 else (lo, mid)
                v = 0.5 * (lo + hi_)
            params["flap"], source["flap"] = v, "measured"
    if fc is not None:
        w, wb = w * (fh < fc), wb & (fh < fc)
    blk = max(1, int(round(0.5 * fs / st.hop)))
    cf = blk * 12
    cand = [k for k in range(len(L) // cf) if act[k * cf:(k + 1) * cf].mean() >= 0.75]
    if not cand and len(L) >= 4 * blk and act.mean() >= 0.75:
        cand, cf = [0], len(L)
    g_set = set(cand) if len(cand) <= 12 else {cand[i] for i in np.linspace(0, len(cand) - 1, 12).round().astype(int)}
    haze_db, n_cells, n_tail = [], 0, 0
    for k in cand:
        Lc, ac = L[k * cf:(k + 1) * cf], act[k * cf:(k + 1) * cf]
        nbk = -(-len(Lc) // blk)
        q = np.full((nbk, Lc.shape[1]), np.nan, np.float32)
        for b in range(nbk):
            seg, sa = Lc[b * blk:(b + 1) * blk], ac[b * blk:(b + 1) * blk]
            if sa.sum() >= max(2, blk // 4):
                q[b] = np.percentile(seg[sa], 30, axis=0)
        okq = ~np.isnan(q[:, 0])
        if not okq.any():
            continue
        if not okq.all():
            idx = np.arange(nbk)
            for j in range(q.shape[1]):
                q[:, j] = np.interp(idx, idx[okq], q[okq, j])
        q = minimum_filter1d(q, size=3, axis=0)
        q = median_filter(q, size=(1, max(3, int(round(700.0 / df)) | 1)), mode="nearest")
        floor = np.repeat(uniform_filter1d(q, size=5, axis=1), blk, axis=0)[:len(Lc)]
        sh = _smoothstep((16.0 - (Lc - floor)) / 10.0)[ac]
        Pw = 10 ** (Lc[ac].astype(np.float64) / 10) * w[None, :]
        e_h, e_c = float((Pw * sh).sum()), float((Pw * (1.0 - sh)).sum())
        if e_h > 0 and e_c > 0:
            haze_db.append(10 * np.log10(e_h / e_c))
        if k in g_set:
            exc = (Lc - median_filter(Lc, size=(5, 3), mode="nearest"))[:, wb]
            rise = np.diff(Lc, axis=0, prepend=Lc[:1])
            onset = np.convolve(((rise > 6.0).mean(1) > 0.45).astype(float), np.ones(5), "same") > 0
            sel = ac & ~onset
            n_cells += int(sel.sum()) * exc.shape[1]
            n_tail += int((exc[sel] > 6.0).sum())
    clamp = lambda v: float(min(0.85, max(0.15, v)))
    if haze_db and n_cells >= 2000:
        params["haze"], source["haze"] = clamp(0.5 + (float(np.mean(haze_db)) + 9.5) / 16.0), "measured"
        ex = n_tail / n_cells - 0.0151
        params["grain"], source["grain"] = clamp(0.0 if ex <= 0.0024 else (1.0 - 0.0024 / ex) / 0.83), "measured"
    params["flap"] = clamp(params["flap"]) if source["flap"] == "measured" else params["flap"]
    for k in ("haze", "grain", "flap"):
        params[k] = round(float(params[k]), 2)
    return {"params": params, "source": source, "fc": fc}


# ------------------------------------------------------------------ de-essing on the vocal
DEESS_BANDS = (3500.0, 5000.0, 7000.0, 10000.0, 14000.0)
DEESS_DEFAULTS = {"sensitivity": 0.5, "bands": [0.35, 0.55, 0.55, 0.4, 0.25]}
DEESS_MAX_DB = 12.0
DEESS_RATIO = 0.65
# Auto-fit ceiling per band: 3.5 kHz also carries the voice's presence, so it is pressed less.
DEESS_AUTO_CAP = [0.4, 0.55, 0.55, 0.55, 0.55]


def deess_weights(f: np.ndarray) -> np.ndarray:
    """(bands, bins): cos² crossfades between neighbouring band centres in log frequency (they add up to 1 between
    the first and last centre); the first fades out half an octave below 3.5 kHz, the last covers up to Nyquist."""
    lf = np.log2(np.maximum(f, 1.0))
    c = np.log2(np.array(DEESS_BANDS))
    W = np.zeros((len(c), len(f)))
    for i in range(len(c)):
        lo = c[i - 1] if i else c[0] - 0.5
        if i == len(c) - 1:
            up = np.where(lf >= c[i], 1.0, 0.0)
        else:
            u = np.clip((lf - c[i]) / (c[i + 1] - c[i]), 0, 1)
            up = np.where(lf >= c[i], np.cos(u * np.pi / 2) ** 2, 0.0)
        d = np.clip((c[i] - lf) / (c[i] - lo), 0, 1)
        down = np.where(lf < c[i], np.cos(d * np.pi / 2) ** 2, 0.0)
        W[i] = np.where(lf >= c[i], up, down)
    return W


def _vocal_body(voc: Song) -> np.ndarray:
    """The voice's level around each frame (dB): its 300-2500 Hz body, the loudest within ±120 ms. A sibilant sits
    between vowels where the body itself drops out, so it is measured against the vowels around it."""
    if _memo.get("body_key") != id(voc):
        P = 10 ** (voc.L[:, (voc.f >= 300) & (voc.f < 2500)].astype(np.float64) / 10)
        body = 10 * np.log10(P.sum(1) + 1e-20)
        size = max(1, int(round(0.24 * voc.fs / voc.st.hop)) | 1)
        _memo.update(body_key=id(voc), body=maximum_filter1d(body, size=size))
    return _memo["body"]


def _singing(voc: Song) -> np.ndarray:
    """Frames where the singer is singing: the voice within 35 dB of its loudest. Between phrases a separated
    vocal only holds faint bleed (hats, reverb), which must never count as sibilance."""
    body = _vocal_body(voc)
    return body > body.max() - 35.0


def _deess_detect(song: Song, sens: float) -> np.ndarray:
    """Uncapped reduction each band of the vocal would get [frames, bands] (dB, positive) at this sensitivity."""
    voc = song.voc
    st, f, fs = song.st, song.f, song.fs
    W = deess_weights(f) * (f < fs / 2 * 0.999)[None, :]
    if voc is None:
        _memo.update(deess_W=W)
        return np.zeros((song.nfr, len(DEESS_BANDS)))
    key = (id(voc), round(sens, 3))
    if _memo.get("detect_key") == key:
        return _memo["detect"]
    P = 10 ** (voc.L / np.float32(10))
    E = 10 * np.log10((P @ W.T.astype(np.float32)).astype(np.float64) + 1e-20)   # (frames, bands)
    d = E - _vocal_body(voc)[:, None]
    frames_2s = max(3, int(round(2.0 * fs / st.hop)) | 1)
    base = median_filter(d, size=(frames_2s, 1), mode="nearest")
    excess = d - base - (12.0 - 8.0 * sens)                       # 50% → 8 dB above the usual balance
    hold = max(1, int(round(0.03 * fs / st.hop)))                 # ~30 ms: a sibilant, not a click
    excess = maximum_filter1d(minimum_filter1d(excess, size=hold, axis=0), size=hold, axis=0)
    # Audible against the voice itself: a band 30 dB under the vocal's body is no sibilant, whatever its jump.
    loud = (E > (E.max(0, keepdims=True) - 45.0)) & (d > -30.0)
    # Presses 65% of the jump (about 3:1): the sibilant stays a consonant instead of being flattened (2026-12-15).
    raw = np.clip(excess * DEESS_RATIO, 0.0, None) * loud * _singing(voc)[:, None]
    _memo.update(detect_key=key, detect=raw, deess_W=W)
    return raw


def deess_map(song: Song, p: dict) -> tuple[np.ndarray, np.ndarray]:
    """Gain map for the vocal (dB, full band) and per-band reduction of the vocal [frames, bands] in dB (positive)."""
    amounts = np.clip(np.array(p["bands"], np.float64), 0, 1)
    raw = _deess_detect(song, float(p["sensitivity"]))
    red = np.minimum(raw, DEESS_MAX_DB * amounts[None, :])
    rel = np.exp(-song.st.hop / (0.05 * song.fs))                  # 50 ms release, instant attack
    out = np.empty_like(red)
    prev = np.zeros(red.shape[1])
    for t in range(len(red)):
        prev = np.maximum(red[t], prev * rel)
        out[t] = prev
    return (-(out @ _memo["deess_W"])).astype(np.float32), out.astype(np.float32)


def suggest_deess(song: Song, sens: float = DEESS_DEFAULTS["sensitivity"]) -> dict:
    """Knob per band from the song's vocal: how often and how hard that band jumps above the vocal's usual balance.
    A band whose sibilants are rare (under 0.5% of the sounding time) gets a light setting (15%); otherwise its
    limit is the reduction a typical strong sibilant of that band needs (75th percentile), 15% up to DEESS_AUTO_CAP, so the usual
    ones are handled and the rare extreme ones are limited rather than carved out."""
    raw = _deess_detect(song, sens)
    act = _singing(song.voc) if song.voc is not None else np.zeros(song.nfr, bool)
    sounding = max(1, int(act.sum()))
    bands, info = [], []
    for i in range(raw.shape[1]):
        r = raw[act, i]
        hits = r[r > 1.0]
        share = len(hits) / sounding
        need = float(np.percentile(hits, 75)) if len(hits) >= 5 else 0.0
        amount = 0.15 if share < 0.005 else min(DEESS_AUTO_CAP[i], max(0.15, need / DEESS_MAX_DB))
        bands.append(round(amount, 2))
        info.append({"hz": DEESS_BANDS[i], "share": round(share, 4), "needDb": round(need, 1)})
    return {"bands": bands, "sensitivity": sens, "info": info}


# ------------------------------------------------------------------ combined processing
_memo: dict = {}


def gain_map(song: Song, params: dict) -> dict:
    """Both maps; each is reused while its own settings stay the same (a de-ess knob does not redo the artifact map)."""
    clean, deess = params.get("clean") or {}, params.get("deess") or {}
    shape = (song.nfr, song.st.nbins)
    art_p = {**ART_DEFAULTS, **{k: float(clean[k]) for k in ("haze", "grain", "flap") if k in clean},
             "lo_hz": float(clean.get("loHz", ART_DEFAULTS["lo_hz"]))} if clean.get("enabled") else None
    ess_p = {**DEESS_DEFAULTS, **{k: deess[k] for k in ("sensitivity", "bands") if k in deess}} if deess.get("enabled") else None
    if ess_p is not None:
        ess_p = {"sensitivity": float(ess_p["sensitivity"]), "bands": [float(v) for v in ess_p["bands"]]}
    key_a, key_e = (id(song), json.dumps(art_p, sort_keys=True)), (id(song), json.dumps(ess_p, sort_keys=True))
    if _memo.get("a_key") != key_a:
        art, fc = np.zeros(shape, np.float32), None
        if art_p:
            b0, Ga, fc = artifact_map(song, art_p)
            art[:, b0:] = Ga
        _memo.update(a_key=key_a, art=art, fc=fc)
    key_e = (key_e, id(song.voc))
    if _memo.get("e_key") != key_e:
        gv, ess, bands = np.zeros(shape, np.float32), np.zeros(shape, np.float32), np.zeros((song.nfr, len(DEESS_BANDS)), np.float32)
        need = bands
        if ess_p and song.voc is not None:
            gv, bands = deess_map(song, ess_p)
            need = _deess_detect(song, ess_p["sensitivity"])
            ess = mix_effect(song, gv)
        _memo.update(e_key=key_e, gv=gv, ess=ess, bands=bands, need=need)
    art, fc, ess, bands = _memo["art"], _memo["fc"], _memo["ess"], _memo["bands"]
    G = np.clip(art + ess, -30.0, 0.0)
    return {"G": G, "art": art, "gv": _memo["gv"], "ess": ess, "bands": bands, "need": _memo["need"], "fc": fc}


def mix_effect(song: Song, gv: np.ndarray) -> np.ndarray:
    """What lowering the vocal by gv does to the mix (dB): the mix is vocal + the rest, so a cell where the vocal
    holds a share r of the power changes by 1 - (1 - g²)·r. A hat under a sibilant keeps its level."""
    out = np.zeros(gv.shape, np.float32)
    rows = np.flatnonzero((gv < -0.01).any(1))
    for a in range(0, len(rows), 2048):
        r = rows[a:a + 2048]
        share = np.minimum(10 ** ((song.voc.L[r] - song.L[r]) / np.float32(10)), 1.0)
        g2 = 10 ** (gv[r] / np.float32(10))
        out[r] = 10 * np.log10(np.maximum(1.0 - (1.0 - g2) * share, 1e-3))
    return out


def render(song: Song, maps: dict, a: int = 0, end: int | None = None) -> np.ndarray:
    """Samples a..end cleaned: the vocal's sibilants taken out of the mix, then the artifact map. Untouched cells
    keep the original samples bit for bit."""
    end = len(song.x) if end is None else end
    hop, fs = song.st.hop, song.fs
    x = song.x[a:end]
    if song.voc is not None and np.any(maps["gv"] < -0.01):
        v = song.voc.x[a:end]
        x = x + (apply_map(v, fs, maps["gv"], a // hop) - v)
    return apply_map(x, fs, maps["art"], a // hop)


def apply_map(x: np.ndarray, fs: int, G: np.ndarray, frame0: int = 0) -> np.ndarray:
    """Applies G (frames from frame0 on, in song frames) to x; x starts at sample frame0*hop."""
    st = _st(fs)
    if not np.any(G < -0.01):
        return x.astype(np.float32, copy=True)

    def gain(a, S):
        g = np.ones(S.shape)
        lo, hi = frame0 + a, min(frame0 + a + len(S), len(G))
        if hi > max(lo, 0):
            s = max(lo, 0)
            g[s - lo: hi - lo] = 10 ** (G[s:hi].astype(np.float64) / 20.0)
        return g

    chans = [x] if x.ndim == 1 else [x[:, c] for c in range(x.shape[1])]
    out = [st.process(c, gain).astype(np.float32) for c in chans]
    return out[0] if x.ndim == 1 else np.stack(out, 1)


def stats(maps: dict, song: Song) -> dict:
    """Plain figures for the window: how much is reduced and where."""
    act = song.L.max(1) > song.full_max - 60
    def summary(M):
        R = -M[act]
        return {"meanDb": round(float(R.mean()), 2) if R.size else 0.0, "maxDb": round(float(R.max()), 1) if R.size else 0.0}
    bands = maps["bands"][act] if act.any() else maps["bands"]
    hop_s = song.st.hop / song.fs
    # What the ear gets: the energy change above 4 kHz (the cell average above overstates it: quiet cells count too).
    hi = song.f >= 4000
    P = 10 ** (song.L[act][:, hi] / np.float32(10))
    def energy(M):
        g = 10 ** (M[act][:, hi] / np.float32(10))
        base = float(P.sum(dtype=np.float64))
        return round(float(10 * np.log10(max(float((P * g).sum(dtype=np.float64)), 1e-30) / base)), 2) if base > 0 else 0.0
    return {"artifact": {**summary(maps["art"]), "highDb": energy(maps["art"])}, "deess": {**summary(maps["ess"]), "highDb": energy(maps["ess"])},
            "highDb": energy(maps["G"]),
            "deessBands": [{"hz": hz, "activeSeconds": round(float((bands[:, i] > 1.0).sum() * hop_s), 1),
                            "maxDb": round(float(bands[:, i].max()) if bands.size else 0.0, 1)} for i, hz in enumerate(DEESS_BANDS)],
            "fc": None if maps["fc"] is None else round(float(maps["fc"]), 1)}


# ------------------------------------------------------------------ display maps (uint8, log frequency)
SPEC_ROWS, SPEC_FMIN, SPEC_RANGE_DB, TILT = 256, 30.0, 84.0, 4.5
OVERLAY_MAX_DB = 12.0


def _rows(song: Song):
    edges = np.geomspace(SPEC_FMIN, song.fs / 2.0, SPEC_ROWS + 1)
    df = song.f[1] - song.f[0]
    lo = np.clip(np.floor(edges[:-1] / df + 0.5).astype(int), 1, len(song.f) - 1)
    hi = np.maximum(np.clip(np.floor(edges[1:] / df + 0.5).astype(int), 1, len(song.f)), lo + 1)
    return lo, hi, edges


def _cols(song: Song, max_cols=24000):
    return max(1, -(-song.nfr // max_cols))


def spectrum_bytes(song: Song) -> tuple[bytes, dict]:
    lo, hi, edges = _rows(song)
    cf = _cols(song)
    cols = -(-song.nfr // cf)
    P = 10 ** (song.L.astype(np.float64) / 10)
    cs = np.concatenate([np.zeros((len(P), 1)), np.cumsum(P, axis=1)], axis=1)
    rp = (cs[:, hi] - cs[:, lo]) / (hi - lo)[None, :]
    norm = 20 * np.log10(song.st.win.sum() / 2.0)
    tilt = TILT * np.log2(np.sqrt(edges[:-1] * edges[1:]) / 1000.0)
    db = 10 * np.log10(rp + 1e-20) - norm + tilt[None, :]
    D = np.full((cols, SPEC_ROWS), -200.0)
    np.maximum.at(D, np.arange(len(db)) // cf, db)
    top = float(D.max())
    spec = np.clip((D - (top - SPEC_RANGE_DB)) / SPEC_RANGE_DB * 255, 0, 255).astype(np.uint8)
    return np.ascontiguousarray(spec.T).tobytes(), {"rows": SPEC_ROWS, "cols": cols, "secondsPerCol": cf * song.st.hop / song.fs,
                                                     "edgesHz": [round(float(e), 1) for e in edges]}


def bands_bytes(song: Song, bands: np.ndarray) -> bytes:
    """De-ess reduction per band over time [bands, cols], strongest in each column, 255 = 12 dB."""
    cf = _cols(song)
    cols = -(-song.nfr // cf)
    O = np.zeros((cols, bands.shape[1]))
    np.maximum.at(O, np.arange(len(bands)) // cf, bands)
    return np.ascontiguousarray(np.clip(O / DEESS_MAX_DB * 255, 0, 255).astype(np.uint8).T).tobytes()


def overlay_bytes(song: Song, M: np.ndarray) -> bytes:
    lo, hi, _ = _rows(song)
    cf = _cols(song)
    cols = -(-song.nfr // cf)
    R = -M.astype(np.float64)
    cs = np.concatenate([np.zeros((len(R), 1)), np.cumsum(R, axis=1)], axis=1)
    rr = (cs[:, hi] - cs[:, lo]) / (hi - lo)[None, :]
    O = np.zeros((cols, SPEC_ROWS))
    np.maximum.at(O, np.arange(len(rr)) // cf, rr)
    return np.ascontiguousarray(np.clip(O / OVERLAY_MAX_DB * 255, 0, 255).astype(np.uint8).T).tobytes()


# ------------------------------------------------------------------ io
def read(path):
    x, fs = sf.read(path, dtype="float32", always_2d=True)
    if not np.all(np.isfinite(x)):
        raise ValueError("오디오에 숫자가 아닌 샘플이 있습니다.")
    return (x if x.shape[1] > 1 else x[:, 0]), int(fs)


def write(path, x, fs):
    sf.write(path, x, fs, subtype="FLOAT")


def send(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=True) + "\n")
    sys.stdout.flush()


def serve():
    song, cached = None, None
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = json.loads(line)
        rid = req.get("id")
        try:
            t0 = time.perf_counter()
            cmd = req["cmd"]
            if cmd == "open":
                send({"stage": "스펙트럼을 분석하고 있습니다", "progress": 0.2})
                x, fs = read(req["path"])
                song = Song(x, fs)
                _memo.clear()
                if req.get("vocal"):
                    attach_vocal(song, req["vocal"])
                spec, meta = spectrum_bytes(song)
                with open("spectrum.u8", "wb") as fh:
                    fh.write(spec)
                send({"stage": "AI 아티팩트 세기를 맞추고 있습니다", "progress": 0.45})
                auto = suggest_artifact(song)
                result = {**meta, "fs": fs, "duration": len(x) / fs, "channels": 1 if x.ndim == 1 else x.shape[1],
                          "auto": {k: auto["params"][k] for k in ("haze", "grain", "flap")}, "autoSource": auto["source"],
                          "deess": song.voc is not None}
                if song.voc is not None:
                    send({"stage": "보컬의 대역별 치찰음을 재고 있습니다", "progress": 0.75})
                    ess = suggest_deess(song)
                    result.update(autoDeess={"bands": ess["bands"], "sensitivity": ess["sensitivity"]}, deessInfo=ess["info"])
            elif cmd == "analyze":
                cached = gain_map(song, req["params"])
                name = req["name"]
                with open(name + "-art.u8", "wb") as fh:
                    fh.write(overlay_bytes(song, cached["art"]))
                with open(name + "-ess.u8", "wb") as fh:
                    fh.write(overlay_bytes(song, cached["ess"]))
                with open(name + "-bands.u8", "wb") as fh:
                    fh.write(bands_bytes(song, cached["bands"]))
                with open(name + "-need.u8", "wb") as fh:
                    fh.write(bands_bytes(song, cached["need"]))
                result = stats(cached, song)
            elif cmd == "preview":
                if cached is None:
                    cached = gain_map(song, req["params"])
                # Chunks of a continuous preview: starts and lengths on the frame grid and a second of margin on
                # both sides, so consecutive chunks join sample for sample like one rendering of the whole song.
                hop, fs = song.st.hop, song.fs
                start = min(max(0, int(round(float(req["start"]) * fs / hop)) * hop), max(0, len(song.x) - hop))
                end = min(len(song.x), start + max(1, int(round(float(req["length"]) * fs / hop))) * hop)
                margin = int(fs) // hop * hop
                a, z = max(0, start - margin), min(len(song.x), end + margin)
                seg = render(song, cached, a, z)
                write(req["name"] + "-a.wav", song.x[start:end], fs)
                write(req["name"] + "-b.wav", seg[start - a:end - a], fs)
                result = {"start": start / fs, "length": (end - start) / fs}
            elif cmd == "quit":
                send({"id": rid, "ok": True, "result": {}})
                return
            else:
                raise ValueError("알 수 없는 명령입니다: " + cmd)
            result["seconds"] = round(time.perf_counter() - t0, 2)
            send({"id": rid, "ok": True, "result": result})
        except Exception as error:  # report every failure to the window, keep serving
            send({"id": rid, "ok": False, "error": f"{type(error).__name__}: {error}"})


def process(src, dst, params_file):
    with open(params_file, encoding="utf-8") as fh:
        params = json.load(fh)
    send({"progress": 0.05, "stage": "분석"})
    x, fs = read(src)
    song = Song(x, fs)
    deess = params.get("deess") or {}
    if deess.get("enabled"):
        if not params.get("vocal"):
            raise ValueError("디에싱에 쓸 보컬이 없습니다.")
        attach_vocal(song, params["vocal"])
    send({"progress": 0.35})
    clean = params.get("clean") or {}
    if clean.get("enabled") and clean.get("auto"):
        auto = suggest_artifact(song)
        params["clean"] = {**clean, **{k: auto["params"][k] for k in ("haze", "grain", "flap")}, "loHz": clean.get("loHz", 4500)}
    if deess.get("enabled") and deess.get("auto"):
        params["deess"] = {**deess, **{k: v for k, v in suggest_deess(song, float(deess.get("sensitivity", 0.5))).items() if k in ("bands", "sensitivity")}}
    maps = gain_map(song, params)
    send({"progress": 0.55, "stage": "적용"})
    y = render(song, maps)
    peak = float(np.abs(y).max()) if y.size else 0.0
    write(dst, y, fs)
    send({"progress": 1.0, "result": {"params": {k: v for k, v in params.items() if k != "vocal"}, "stats": stats(maps, song), "peak": peak}})


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    if len(sys.argv) >= 2 and sys.argv[1] == "serve":
        serve()
    elif len(sys.argv) == 5 and sys.argv[1] == "process":
        process(sys.argv[2], sys.argv[3], sys.argv[4])
    else:
        sys.stderr.write("usage: mastering_clean.py serve | process IN OUT PARAMS.json\n")
        sys.exit(2)
