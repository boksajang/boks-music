"""Notes of separated stems: dettato (KobiMusic, Apache-2.0) run on each track on its own.

The stems already say which instrument plays, so dettato's grouper (its weakest step) is left out: the transcriber and the
evidence repairer write the pitched tracks, the drum model the drums. What the app adds: notes where the track is practically
silent are dropped, velocities follow the track's loudness, and a voice or a bass keeps one note at a time.
"""
import json
import sys
from pathlib import Path

import numpy as np

HUB = 'https://huggingface.co/kobimusic'
WHEEL = dict(file='dettato-2.0.1-py3-none-any.whl', size=71547, sha256='389b458f14de715bd8c3850764c80f84338062c20934529bb4e7ae89453cf6ef', url='https://files.pythonhosted.org/packages/61/1c/6d9b409d8ae772a7c9d93a58a56dd9451c768ec6964b71c26acff3be016f/dettato-2.0.1-py3-none-any.whl')
FILES = (
    WHEEL,
    dict(file='dettato/config.json', size=915, sha256='d56621d0485d9372c96a5a49279217bed7848b3a6c0290af44caf9f63facb0ff', url=HUB + '/dettato/resolve/a0d1e354d282c4ed458b83b287065587979b053e/config.json'),
    dict(file='dettato/model.safetensors', size=61227952, sha256='696d22c5341c6e3df1bdb5670cb7945b65aa36f06811dfa5dfe73dc06cd53be5', url=HUB + '/dettato/resolve/a0d1e354d282c4ed458b83b287065587979b053e/model.safetensors'),
    dict(file='dettato-evidence/config.json', size=251, sha256='5052292c6442556ffc86a849842b227f8a78a31580caa69b63057b2462c769cd', url=HUB + '/dettato-evidence/resolve/5633f28ee330a48bc31bdd3f9f98bb1a71206141/config.json'),
    dict(file='dettato-evidence/model.safetensors', size=19731388, sha256='25f06767a6ad72a9d409701b11ae500bd54622b3d7ddde8dd51152a148a3833a', url=HUB + '/dettato-evidence/resolve/5633f28ee330a48bc31bdd3f9f98bb1a71206141/model.safetensors'),
    dict(file='dettato-drums/config.json', size=1539, sha256='99e1e546a015c9527cde1e58d52e0a6f00ba41f375c685604abd54dd4a0b61e2', url=HUB + '/dettato-drums/resolve/97801f2328e32e4c87b12586aa81121f62cacacb/config.json'),
    dict(file='dettato-drums/model.safetensors', size=20195244, sha256='fbdf6243f721dc2e445270671a9361104028d331b6b9d4641ce24102cdef9613', url=HUB + '/dettato-drums/resolve/97801f2328e32e4c87b12586aa81121f62cacacb/model.safetensors'),
)
STAGES = dict(transcriber='dettato', evidence='dettato-evidence', drums='dettato-drums')
DRUMS = ('Drum', 'Percussion')
ONE_VOICE = ('Vocal', 'Lead Vocal', 'Bass')
LONG_SECONDS = 250  # above this the transcriber's buffers stay in host memory (dettato's own limit)
AUDIBLE_DB = -42.0  # a note whose track is this far below the song's level at that moment is residue, not music


def ensure_models(root, progress=lambda label, percent=None: None):
    """Downloads what is missing (about 0.1 GB once), checked; returns the folder."""
    from track_stems import _download
    root = Path(root)
    for item in FILES:
        target = root/item['file']
        target.parent.mkdir(parents=True, exist_ok=True)
        if not (target.is_file() and target.stat().st_size == item['size']):
            _download(item, target, '미디 변환', progress)
    return root


def _read_safetensors(path):
    """The safetensors format: header length, JSON header, raw tensors (no extra package in the Stem runtime)."""
    import torch
    kinds = dict(F64=torch.float64, F32=torch.float32, F16=torch.float16, BF16=torch.bfloat16, I64=torch.int64, I32=torch.int32, I16=torch.int16, I8=torch.int8, U8=torch.uint8, BOOL=torch.bool)
    data = bytearray(Path(path).read_bytes())
    size = int.from_bytes(data[:8], 'little')
    state = {}
    for name, item in json.loads(bytes(data[8:8 + size])).items():
        if name == '__metadata__':
            continue
        start, end = item['data_offsets']
        count = int(np.prod(item['shape'])) if item['shape'] else 1
        state[name] = (torch.frombuffer(data, dtype=kinds[item['dtype']], count=count, offset=8 + size + start).clone().reshape(item['shape']) if end > start else torch.zeros(item['shape'], dtype=kinds[item['dtype']]))
    return state


class Notes:
    """The three models, loaded once."""

    def __init__(self, root, device):
        wheel = str(Path(root)/WHEEL['file'])
        if wheel not in sys.path:
            sys.path.insert(0, wheel)
        from dettato import hub
        folder = lambda stage: Path(root)/STAGES[stage]
        hub.load_config = lambda stage, filename='config.json': json.loads((folder(stage)/filename).read_text(encoding='utf-8'))
        hub.load_state = lambda stage, filename='model.safetensors': _read_safetensors(folder(stage)/filename)
        from dettato.transcriber import Transcriber
        from dettato.evidence import EvidenceRepairer
        self.device = device
        self.transcriber, self.repairer = Transcriber.from_pretrained(device), EvidenceRepairer.from_pretrained(device)
        self.kit = None

    def drums(self, audio):
        """44.1 kHz mono -> [onset, offset, General MIDI drum key, strength 0-1]."""
        if self.kit is None:
            from dettato.drums import DrumTranscriber
            self.kit = DrumTranscriber.from_pretrained(self.device)
        return [[hit['onset'], hit['offset'], hit['pitch'], hit['velocity']] for hit in self.kit.transcribe(audio)]

    def pitched(self, audio):
        """16 kHz mono -> [onset, offset, pitch, confidence 0-1]."""
        from dettato.grouper import retune
        import torch
        shift, ratio = retune.ratio(audio)[2:]
        played = retune.resample(audio, ratio) if shift else audio
        with torch.no_grad():
            maps, buffers = self.transcriber.run(played, hop_frac=.25, batch=2, taps=('hidden',), buf_device='cpu' if len(played) > LONG_SECONDS*16000 and device_is_cuda(self.device) else None)
            notes = self.repairer.from_run(self.transcriber, maps, buffers.pop('hidden'))[0]
        return [[float(on*ratio), float(max(off, on + .03)*ratio), int(pitch), float(score)] for on, off, pitch, score in zip(notes['onset'], notes['offset'], notes['pitch'], notes['score'])]


def device_is_cuda(device):
    return str(device).startswith('cuda')


def one_voice(notes):
    """A singer or a bass plays one note at a time: the best supported line through the notes. Support is confidence times
    the square root of the length; leaps and notes far from the track's middle register cost. Measured on a generated song
    whose score is known (297 sung notes): precision 0.56 -> 0.79 at recall 0.84 -> 0.79, flat around these values."""
    notes = sorted(notes)
    if not notes:
        return []
    order = sorted(range(len(notes)), key=lambda i: notes[i][2])
    weight = np.cumsum([(notes[i][1] - notes[i][0])*notes[i][3] for i in order])
    middle = notes[order[min(int(np.searchsorted(weight, weight[-1]/2)), len(order) - 1)]][2]
    gain = [score*min(off - on, 1)**.5 - .03*max(0, abs(pitch - middle) - 9) for on, off, pitch, score in notes]
    best, before = [], []
    for i, (on, off, pitch, _) in enumerate(notes):
        value, source = 0.0, -1
        for j in range(i - 1, max(-1, i - 40), -1):
            other = notes[j]
            shared = max(0, min(off, other[1]) - on)
            if on - other[0] < .04 or shared > .5*min(off - on, other[1] - other[0]):
                continue
            reached = best[j] - (.03*max(0, abs(pitch - other[2]) - 4) if on - other[1] < 1 else 0)
            if reached > value:
                value, source = reached, j
        best.append(value + gain[i])
        before.append(source)
    line, i = [], int(np.argmax(best))
    while i >= 0:
        line.append(list(notes[i]))
        i = before[i]
    line.reverse()
    for a, b in zip(line, line[1:]):
        a[1] = min(a[1], b[0])
    return [note for note in line if note[1] - note[0] >= .04]


def finish(name, notes, audio, rate, song_level):
    """Drops residue, sets velocities from the loudness of the track, keeps one voice where there is one."""
    hop = rate//100
    frames = len(audio)//hop
    power = (audio[:frames*hop].reshape(frames, hop).astype(np.float64)**2).mean(1) if frames else np.zeros(1)
    total = np.concatenate([[0], np.cumsum(power)])
    def level(on, off):
        a = min(max(int(on*100), 0), len(power) - 1)
        b = min(max(a + 3, int(min(off, on + .3)*100)), len(power))
        return 10*np.log10((total[b] - total[a])/max(1, b - a) + 1e-12)
    rows = [[*note, level(note[0], note[1])] for note in notes]
    rows = [row for row in rows if row[4] > song_level + AUDIBLE_DB]
    if name in DRUMS:
        return [[on, off, pitch, int(np.clip(round(strength*127), 1, 127))] for on, off, pitch, strength, _ in rows]
    levels = {(row[0], row[2]): row[4] for row in rows}
    rows = [row[:4] for row in rows]
    if name in ONE_VOICE:
        rows = one_voice(rows)
    if not rows:
        return []
    values = np.array([levels[(row[0], row[2])] for row in rows])
    low, high = np.percentile(values, 10), np.percentile(values, 95)
    return [[on, off, pitch, int(np.clip(round(56 + 54*(value - low)/max(high - low, 6)), 30, 120))] for (on, off, pitch, _), value in zip(rows, values)]


def transcribe(files, song, root, device, progress=lambda label, percent=None: None, check_cancel=lambda: None):
    """files: [(track name, path)] of one separation, song: the recording they came from
    -> {name: [[onset s, offset s, pitch, velocity 1-127], ...]}."""
    import soundfile as sf
    import soxr
    ensure_models(root, progress)
    check_cancel()
    progress('미디 변환 모델 준비 중')
    def load(path):
        audio, rate = sf.read(str(path), dtype='float32', always_2d=True)
        return audio.mean(1), rate
    song_level = 10*np.log10(float((load(song)[0].astype(np.float64)**2).mean()) + 1e-12)
    models, result = Notes(root, device), {}
    for index, (name, path) in enumerate(files):
        check_cancel()
        progress(f'음표로 옮기는 중 ({index + 1}/{len(files)})', round(95*index/len(files)))
        audio, rate = load(path)
        target = 44100 if name in DRUMS else 16000
        heard = audio if rate == target else soxr.resample(audio, rate, target, quality='HQ').astype(np.float32)
        result[name] = finish(name, models.drums(heard) if name in DRUMS else models.pitched(heard), audio, rate, song_level)
    return result
