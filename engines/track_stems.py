"""Multi-track separation into twelve tracks, and the vocal that lyric timing and de-essing read.

Two pinned BS-RoFormer models, shared by setup and inference:
  MVSep Mega 53 (53 instruments, MIT): only the heads used here are loaded.
  BS-RoFormer Strings (MIT): bowed strings, where the 53-instrument model is weakest.

Order: the vocal and the drums are read from the song, then strings, bass and the other instruments each from what is left
of the song, and the vocal is split into lead and backing. Reading every instrument from the song itself lost much of what
sounds under a voice. Measured on interludes of six songs with the song's own voice laid over them (the interlude's tracks
are the answer): 21 of 23 instrument tracks come closer, by 2-4 dB SDR as a rule, and the highs stay. Drums are read from
the song because they suffer when the vocal leaves first. A track nobody plays is dropped; `Other` is the song minus the tracks that are kept, so the tracks
always add up to the song.
"""
import hashlib
from pathlib import Path
import shutil
import time
import urllib.request

SR = 44100
BANDS = (2,)*24 + (4,)*12 + (12,)*8 + (24,)*8 + (48,)*8 + (128, 129)
INSTRUMENTS = ('accordion', 'acoustic-guitar', 'back-vocal', 'banjo', 'bass', 'bassoon', 'bells', 'bowed_strings', 'brass', 'cello', 'clarinet', 'congas',
    'digital-piano', 'dobro', 'double-bass', 'drums', 'electric-guitar', 'flute', 'french-horn', 'glockenspiel', 'guitar', 'harmonica', 'harp', 'harpsichord',
    'hh', 'keys', 'kick', 'lead-vocal', 'mandolin', 'marimba', 'oboe', 'organ', 'percussion', 'piano', 'saxophone', 'sitar', 'snare', 'strings', 'synth',
    'tambourine', 'timpani', 'toms', 'triangle', 'trombone', 'trumpet', 'tuba', 'ukulele', 'viola', 'violin', 'vocal', 'wind', 'wind-chimes', 'woodwind')
# Chunks are whole STFT hops, so a chunk comes back as long as it went in.
MEGA = dict(file='mvsep_mega_model_bs_roformer_53_stems_v1.ckpt', size=1368919887, sha256='c62820893bbf86d4e734f966bd142d9157cfc8bb8e79e9d8f9ea553f3ff3519f',
    url='https://github.com/ZFTurbo/Music-Source-Separation-Training/releases/download/v1.0.21/mvsep_mega_model_bs_roformer_53_stems_v1.ckpt',
    heads=INSTRUMENTS, dim=256, mlp=2, hop_length=512, chunk=512*1722, overlap=2)
STRINGS = dict(file='bs_roformer_strings_viperx_v1.ckpt', size=319749535, sha256='9a692394a25edfd652f287a614ece5b3452d60956e7634f60664daab4be4da77',
    url='https://huggingface.co/Jotapemj/bs-roformer-strings/resolve/acef3d0b4af442b269bd818c3e311f1833988843/bs_roformer_strings_viperx_v1.ckpt',
    heads=('strings',), dim=512, mlp=4, hop_length=441, chunk=441*800, overlap=4)
MODEL = MEGA['file']
# The six-track model of earlier versions; nothing uses it any more.
RETIRED = ('BS-Rofo-SW-Fixed.ckpt', 'BS-Rofo-SW-Fixed.yaml')
# Head of the 53-instrument model -> name of the track ("(Name)" in the file name drives stemLabel).
FROM_SONG = (('vocal', 'Vocals'), ('drums', 'Drums'), ('percussion', 'Percussion'))
FROM_REST = (('guitar', 'Guitar'), ('keys', 'Keys'),
    ('brass', 'Brass'), ('woodwind', 'Woodwind'), ('synth', 'Synth'))
TRACKS = ('Vocals', 'Lead Vocal', 'Backing Vocal', 'Drums', 'Percussion', 'Bass', 'Guitar', 'Keys', 'Strings', 'Brass', 'Woodwind', 'Synth', 'Other')
# A track counts as played when it comes this close to the song's level for about six seconds in all. Measured: instruments
# nobody plays stay under -50 dB, apart from a two-second blip; the quietest ones really heard were around -25 dB.
SILENT_DB, PLAYED_WINDOWS = -35.0, 3


def _digest(path):
    state = hashlib.sha256()
    with path.open('rb') as stream:
        while block := stream.read(4*1024*1024):
            state.update(block)
    return state.hexdigest()


def _download(model, dest, label, progress):
    partial = dest.with_suffix(dest.suffix + '.partial')
    free = shutil.disk_usage(dest.parent).free
    if free < model['size'] + 512*1024*1024:
        raise RuntimeError(f"저장 공간이 부족해 {label} 모델을 받지 못했습니다. {model['size']/2**30 + .5:.1f} GB 이상 비운 뒤 다시 시도하세요.")
    try:
        state, total, shown = hashlib.sha256(), 0, -1
        request = urllib.request.Request(model['url'], headers={'User-Agent': 'python-urllib'})
        with urllib.request.urlopen(request, timeout=90) as response, partial.open('wb') as output:
            while block := response.read(1024*1024):
                total += len(block)
                if total > model['size']:
                    break
                output.write(block)
                state.update(block)
                percent = total*100//model['size']
                if percent != shown:
                    shown = percent
                    progress(f'{label} 모델 다운로드 중 (처음 한 번)', percent)
        if total != model['size'] or state.hexdigest() != model['sha256']:
            raise RuntimeError(f'{label} 모델 무결성 검사에 실패했습니다. 다시 시도하세요.')
        partial.replace(dest)
    except OSError as exc:
        raise RuntimeError(f'{label} 모델을 내려받지 못했습니다. 인터넷 연결을 확인하고 다시 시도하세요. ({exc})') from exc
    finally:
        partial.unlink(missing_ok=True)


def ensure_models(root, progress=lambda message, percent=None: None, vocal_only=False):
    """The models on disk, checked; missing ones are downloaded. The vocal alone needs no strings model."""
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    for model, label in ((MEGA, '보컬·악기 분리'), (STRINGS, '현악기 분리')):
        if model is STRINGS and vocal_only:
            continue
        dest = root/model['file']
        if not (dest.is_file() and dest.stat().st_size == model['size'] and _digest(dest) == model['sha256']):
            _download(model, dest, label, progress)
    for name in RETIRED:
        try:
            (root/name).unlink(missing_ok=True)
        except OSError:
            pass  # still open in another process: the next run removes it
    return root


def wav_subtype(subtype):
    """The source's sample format if a WAV file can hold it, else 16-bit PCM (MP3, OGG and other compressed sources)."""
    import soundfile
    return subtype if subtype and soundfile.check_format('WAV', subtype) and subtype.startswith(('PCM_', 'FLOAT', 'DOUBLE')) else 'PCM_16'


def source_subtype(path):
    import soundfile
    try:
        return wav_subtype(soundfile.info(str(path)).subtype)
    except Exception:
        return 'PCM_16'


def load_audio(path):
    import librosa
    import numpy as np
    x, _ = librosa.load(str(path), sr=SR, mono=False)
    x = np.atleast_2d(np.asarray(x, dtype=np.float32))
    return np.repeat(x, 2, axis=0) if x.shape[0] == 1 else x[:2]


def load_network(root, model, heads, device):
    """The model with only the heads asked for: memory and time follow the tracks in use."""
    import re
    import torch
    from audio_separator.separator.uvr_lib_v5.roformer.bs_roformer import BSRoformer
    with (Path(root)/model['file']).open('rb') as stream:
        state = torch.load(stream, map_location='cpu', weights_only=True)
    state = state.get('state_dict', state.get('state', state))
    wanted = {model['heads'].index(head): position for position, head in enumerate(heads)}
    weights = {}
    for key, value in state.items():
        match = re.match(r'mask_estimators\.(\d+)\.(.*)', key)
        if not match:
            weights[key] = value.float()
        elif int(match[1]) in wanted:
            weights[f'mask_estimators.{wanted[int(match[1])]}.{match[2]}'] = value.float()
    network = BSRoformer(dim=model['dim'], depth=12, stereo=True, num_stems=len(heads), time_transformer_depth=1, freq_transformer_depth=1,
        linear_transformer_depth=0, freqs_per_bands=BANDS, dim_head=64, heads=8, flash_attn=True, dim_freqs_in=1025, stft_n_fft=2048,
        stft_hop_length=model['hop_length'], stft_win_length=2048, stft_normalized=False, mask_estimator_depth=2,
        mlp_expansion_factor=model['mlp'])
    network.load_state_dict(weights, strict=True)
    return network.to(device).eval()


def infer(network, model, audio, device, sink, tick):
    """Overlap-add over the song; `sink(block)` gets [heads, 2, samples] in order, from the first sample to the last."""
    import numpy as np
    import torch
    chunk, hop = model['chunk'], model['chunk']//model['overlap']
    length, lead = audio.shape[1], chunk - hop
    window = torch.hann_window(chunk, periodic=False) + 1e-3
    total = weight = None
    # Every sample lies in the same number of chunks: the first chunks start before the song.
    for start in range(-lead, length, hop):
        piece = np.zeros((2, chunk), dtype=np.float32)
        a, b = max(0, start), min(length, start + chunk)
        piece[:, a - start:b - start] = audio[:, a:b]
        with torch.inference_mode(), torch.autocast(device, dtype=torch.float16, enabled=device == 'cuda'):
            result = network(torch.from_numpy(piece)[None].to(device)).float().cpu()[0]
        if result.ndim == 2:
            result = result[None]
        if total is None:
            total, weight = torch.zeros_like(result), torch.zeros(chunk)
        total += result*window
        weight += window
        ready = (total[..., :hop]/weight[:hop]).numpy()
        skip, keep = max(0, -start), min(hop, length - start)
        if keep > skip:
            sink(ready[..., skip:keep])
        total = torch.cat((total[..., hop:], torch.zeros_like(total[..., :hop])), dim=-1)
        weight = torch.cat((weight[hop:], torch.zeros(hop)))
        tick(min(1.0, max(0, start + chunk)/length))


class TrackFile:
    """A track on its way to disk as 32-bit float, with the level of every two seconds."""
    def __init__(self, folder, name):
        import soundfile
        self.name, self.path = name, Path(folder)/f'.{name}.part.wav'
        self.file = soundfile.SoundFile(str(self.path), 'w', SR, 2, 'FLOAT', format='WAV')
        self.levels, self.energy, self.count = [], 0.0, 0

    def write(self, block):
        import numpy as np
        self.file.write(block.T)
        # Two-second windows, whatever the block size.
        power = (block.astype(np.float64)**2).mean(axis=0)
        while power.size:
            take = min(power.size, 2*SR - self.count)
            self.energy += float(power[:take].sum())
            self.count += take
            power = power[take:]
            if self.count == 2*SR:
                self.levels.append(self.energy/self.count)
                self.energy, self.count = 0.0, 0

    def close(self):
        if self.count:
            self.levels.append(self.energy/(2*SR))
            self.energy, self.count = 0.0, 0
        self.file.close()

    def played(self, level):
        # Short recordings have few windows: a tenth of them is enough.
        needed = max(1, min(PLAYED_WINDOWS, len(self.levels)//10))
        return sum(power > level*10**(SILENT_DB/10) for power in self.levels) >= needed


def _finish(path, blocks, subtype):
    """Writes the final WAV. Samples beyond full scale (a part can be louder than the song) keep the float format."""
    import numpy as np
    import soundfile
    peak = 0.0
    for block in blocks():
        peak = max(peak, float(np.abs(block).max(initial=0.0)))
    with soundfile.SoundFile(str(path), 'w', SR, 2, 'FLOAT' if peak > 1.0 else subtype, format='WAV') as output:
        for block in blocks():
            output.write(block)
    return str(path)


def separate(audio_path, output, model_root, device, progress, check_cancel, vocal_only=False):
    """Returns (files, silent track names). Files are named "stem_(Name).wav"."""
    import gc
    import numpy as np
    import soundfile
    import torch
    output = Path(output)
    model_root = ensure_models(model_root, progress, vocal_only)
    check_cancel()
    progress('음원 읽는 중')
    audio, subtype = load_audio(audio_path), source_subtype(audio_path)
    length = audio.shape[1]
    if not length:
        raise RuntimeError('음원에 소리가 없습니다.')
    parts, arrays = {}, {}

    def run(model, heads, source, label, span, keep=()):
        network = load_network(model_root, model, [head for head, _ in heads], device)
        files = [TrackFile(output, name) for _, name in heads]
        for name in keep:
            arrays[name] = np.zeros((2, length), dtype=np.float32)
        at, last = 0, 0.0

        def sink(block):
            nonlocal at
            for file, samples in zip(files, block):
                file.write(samples)
                if file.name in keep:
                    arrays[file.name][:, at:at + samples.shape[1]] = samples
            at += block.shape[2]

        def tick(done):
            nonlocal last
            check_cancel()
            if time.monotonic() - last > .5 or done == 1.0:
                last = time.monotonic()
                progress(label, round(span[0] + (span[1] - span[0])*done))
        try:
            infer(network, model, source, device, sink, tick)
        finally:
            for file in files:
                file.close()
            del network
            gc.collect()
            if device == 'cuda':
                torch.cuda.empty_cache()
        parts.update({file.name: file for file in files})

    try:
        if vocal_only:
            run(MEGA, (('vocal', 'Vocals'),), audio, '보컬 분리 중', (0, 98))
            return [_finish(output/'stem_(Vocals).wav', lambda: soundfile.blocks(str(parts['Vocals'].path), SR*10, dtype='float32', always_2d=True), subtype)], []
        level = float((audio.astype(np.float64)**2).mean()) + 1e-12
        played = lambda name: parts[name].played(level)
        run(MEGA, FROM_SONG, audio, '보컬·드럼 분리 중 (1/5)', (0, 17), keep=('Vocals',))
        vocal = arrays.pop('Vocals')
        # A part nobody plays stays in: what the next heads read and what `Other` holds stay consistent.
        rest = audio - vocal if played('Vocals') else audio
        run(STRINGS, (('strings', 'Strings'),), rest, '현악기 분리 중 (2/5)', (17, 50), keep=('Strings',))
        strings = arrays.pop('Strings')
        if played('Strings'):
            rest = rest - strings
        del strings
        # A synth bass is both a bass and a synth to the model: read together, the whole line lands in both tracks.
        run(MEGA, (('bass', 'Bass'),), rest, '베이스 분리 중 (3/5)', (50, 64), keep=('Bass',))
        bass = arrays.pop('Bass')
        if played('Bass'):
            rest = rest - bass
        del bass
        run(MEGA, FROM_REST, rest, '악기 분리 중 (4/5)', (64, 80))
        del rest
        kept = [name for name in parts if played(name)]
        if 'Vocals' in kept:
            run(MEGA, (('back-vocal', 'Backing Vocal'),), vocal, '리드·백 보컬 분리 중 (5/5)', (80, 94))
            if played('Backing Vocal'):
                kept[kept.index('Vocals'):kept.index('Vocals') + 1] = ['Lead Vocal', 'Backing Vocal']
        del vocal
        progress('트랙 저장 중', 95)
        if not kept:
            raise RuntimeError('따로 나눌 수 있는 악기를 찾지 못했습니다.')
        # Lead = vocal - backing, other = song - everything kept: nothing of the song is lost or counted twice.
        raw = lambda name: soundfile.blocks(str(parts[name].path), SR*10, dtype='float32', always_2d=True)

        def blocks(name):
            if name == 'Lead Vocal':
                for whole, backing in zip(raw('Vocals'), raw('Backing Vocal')):
                    yield whole - backing
            elif name == 'Other':
                streams = [raw('Vocals' if item == 'Lead Vocal' else item) for item in kept if item != 'Backing Vocal']
                for index, row in enumerate(zip(*streams)):
                    yield audio[:, index*SR*10:(index + 1)*SR*10].T - sum(row)
            else:
                yield from raw(name)
        files = []
        for name in TRACKS:
            if name == 'Other' or name in kept:
                check_cancel()
                files.append(_finish(output/f'stem_({name}).wav', lambda name=name: blocks(name), subtype))
        silent = [name for name in parts if name not in kept and name != 'Vocals'] + (['Vocals'] if 'Vocals' not in kept and 'Lead Vocal' not in kept else [])
        return files, [name for name in TRACKS if name in silent]
    finally:
        for file in list(output.glob('.*.part.wav')):
            file.unlink(missing_ok=True)
